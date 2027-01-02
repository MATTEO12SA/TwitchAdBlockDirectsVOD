'use strict';

// The whole script as a script manager runs it (GM_xmlhttpRequest granted): the page part, the worker it builds and every
// message between them, against the fake Twitch of the browser tests. One virtual clock: no browser, no network, no real
// delay. The other Node files call each function alone, with its answers written by hand. Here, a wire cut between two
// of them shows. The browser files keep what only a browser has: its own Worker, video element and storage.
const vm = require('node:vm');
const { source } = require('./helpers.cjs');
const { CHANNEL, USHER, WEAVER, VOD_WEAVER, fakeTwitch } = require('./fake-twitch.cjs');
const script = new vm.Script(source);

// Twitch's own part of the worker: one list for each 'poll', then every segment the player does not have yet. As an HLS
// player, it starts three segments before the end of its first list. A new load forgets the answers still on their way.
const twitchWorker = `
let list = null, last = null, turn = 0;
self.addEventListener('message', async event => {
    const ask = event.data;
    if (ask?.funcName === 'load') { list = last = null; turn++; }
    if (ask?.funcName !== 'poll') return;
    const mine = turn;
    if (!list) {
        const variants = (await (await fetch(ask.master)).text()).split('\\n').filter(line => line.startsWith('https://'));
        if (mine !== turn) return;
        list = variants.find(line => line.includes(ask.variant)) || variants[0];
    }
    const from = list, text = await (await fetch(from)).text(), first = Number(text.match(/MEDIA-SEQUENCE:(\\d+)/)?.[1]);
    if (mine !== turn) return;
    const urls = text.split('\\n').filter(line => line.startsWith('https://')), got = [];
    if (last === null && urls.length) last = first + urls.length - 4;
    for (const [k, url] of urls.entries()) {
        if (first + k <= last) continue;
        last = first + k;
        const response = await fetch(url);
        got.push({ n: last, url, list: from, type: response.headers.get('content-type') });
    }
    if (mine === turn) postMessage({ fixture: got });
});`;

function virtualClock(start) {
    let now = start, count = 0;
    const timers = new Map();
    class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
    const add = (run, ms, args, every) => { timers.set(++count, { at: now + Math.max(0, Number(ms) || 0), run, args, every }); return count; };
    const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(setImmediate); };
    return {
        Date: Clock, now: () => now, settle,
        setTimeout: (run, ms, ...args) => add(run, ms, args),
        setInterval: (run, ms, ...args) => add(run, ms, args, ms),
        clear: id => { timers.delete(id); },
        async run(ms) {
            const end = now + ms;
            for (;;) {
                let id = 0;
                for (const [n, t] of timers) if (t.at <= end && (!id || t.at < timers.get(id).at)) id = n;
                if (!id) break;
                const timer = timers.get(id);
                now = Math.max(now, timer.at);
                if (timer.every) timer.at = now + timer.every; else timers.delete(id);
                timer.run(...timer.args);
                await settle();
            }
            now = end;
            await settle();
        }
    };
}

// One visit to a channel. The viewer's player asks for a list every 2 s, plays what it downloads and stops when it has
// no picture left. A blank segment has no picture. deaf: a stopped player no longer asks for a list (40.0.0).
async function visit({ storage = {}, manager = true, master = USHER, login = false, variant = '-chunked.', preRoll = null, setup = null, page: own = {} } = {}) {
    const time = virtualClock(Date.UTC(2026, 10, 29, 12, 0, 0) + 1004 * 2000), began = time.now();
    const twitch = fakeTwitch(), blobs = new Map([['blob:https://www.twitch.tv/player', twitchWorker]]);
    const seen = { lines: [], asked: [], messages: [], got: [], reloads: [], pageReloads: 0, stalled: 0, errors: [] };
    if (preRoll) twitch.startPreRoll(preRoll);
    setup?.(twitch.state);
    const message = data => Object.assign(new Event('message'), { data });
    // A browser function refuses to run on an object that is not its own ("Illegal invocation", 37.0.3 to 37.0.5).
    const native = (scope, name, run) => scope[name] = function (...args) {
        if (this !== undefined && this !== scope && this !== vm.runInContext('globalThis', scope)) throw new TypeError(name + ': Illegal invocation');
        return run(...args);
    };
    const network = async (who, input, init) => {
        const request = new Request(input, init), headers = Object.fromEntries(request.headers);
        const body = request.body ? await request.text() : null;
        // Twitch's token is a JSON text, which the script reads. The fake Twitch only knows a session's name: {"name":"backup-site"}.
        const address = new URL(request.url), token = address.searchParams.get('token');
        if (token?.startsWith('{"name":')) address.searchParams.set('token', JSON.parse(token).name);
        const url = address.href;
        seen.asked.push({ who, url, headers, body, at: time.now() - began });
        // Twitch's clock follows the virtual one, not the number of requests.
        // Use the same absolute route prefixes as fakeTwitch.handle, ignoring playlist names in query parameters.
        const media = url.startsWith(WEAVER) || url.startsWith(VOD_WEAVER);
        const backup = address.pathname.includes('/backup-');
        if (seen.hang?.(url, body)) return new Promise((resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal.reason)));
        // (outside a pre-roll or a held break, the fake Twitch adds one segment at each answer.)
        if (media) twitch.state.seq = 1000 + Math.floor((time.now() - began) / 2000) - (preRoll || (twitch.state.heldBreak && backup) ? 0 : 1);
        return new Promise((resolve, reject) => twitch.handle({
            request: () => ({ url: () => url, isNavigationRequest: () => false, postData: () => body, headers: () => headers }),
            fulfill: async answer => resolve({ ...answer, body: answer.body.replace(/"value":"(backup-[^"]+)"/, (_, name) => '"value":' + JSON.stringify(JSON.stringify({ name }))) }), abort: async () => reject(new TypeError('Failed to fetch'))
        }));
    };
    const answer = ({ status, contentType, body }) => new Response(status === 204 ? null : body, { status, headers: { 'content-type': contentType } });
    const common = scope => {
        for (const [name, run] of [['setTimeout', time.setTimeout], ['setInterval', time.setInterval], ['clearTimeout', time.clear], ['clearInterval', time.clear]]) native(scope, name, run);
        return scope;
    };
    const globals = () => ({ Date: time.Date, URL: class extends URL {}, URLSearchParams, Blob, Request, Response, Headers, AbortController, AbortSignal, Event, CustomEvent, EventTarget, atob, btoa, structuredClone, queueMicrotask, WeakRef, TextDecoder, TextEncoder });

    class Worker extends EventTarget {
        constructor(address) {
            super();
            const inbox = this.inbox = new EventTarget(), scope = this.scope = common(vm.createContext({ ...globals(), console: page.console, location: { href: String(address), origin: 'https://www.twitch.tv' } }));
            scope.self = scope;
            scope.addEventListener = inbox.addEventListener.bind(inbox);
            native(scope, 'postMessage', data => { const copy = structuredClone(data); queueMicrotask(() => { seen.messages.push({ ...copy, at: time.now() - began }); this.dispatchEvent(message(copy)); }); });
            native(scope, 'fetch', async (input, init) => answer(await network('worker', input, init)));
            const code = blobs.get(String(address));
            this.ready = Promise.resolve(typeof code === 'string' ? code : code.text()).then(text => { vm.runInContext(text, scope); });
        }
        postMessage(data) { const copy = structuredClone(data); this.ready.then(() => this.inbox.dispatchEvent(message(copy))); }
        terminate() {}
    }
    Worker.toString = () => 'function Worker() { [native code] }';

    const player = seen.player = { time: 0, end: 0, paused: false, loading: false, asking: true, deaf: false, frozen: false, frames: 0, latency: 2.5, content: 'live', hidden: false, playing: () => !player.paused && !player.loading && player.end - player.time > 0.05 };
    class HTMLVideoElement extends EventTarget {
        dataset = {}; style = { setProperty() {}, removeProperty() {} }; isConnected = true; ended = false; seeking = false; muted = false; volume = 1; videoWidth = 1280; seekable = { length: 0 };
        get readyState() { return player.loading ? 0 : player.end - player.time > 0.05 ? 4 : player.end ? 2 : 0; }
        get networkState() { return this.readyState < 3 ? 2 : 1; }
        get paused() { return player.paused; }
        get currentTime() { return player.time; }
        set currentTime(value) { (seen.moves ??= []).push(value - player.time); player.time = value; }
        get buffered() { return { length: player.end ? 1 : 0, start: () => 0, end: () => player.end }; }
        getVideoPlaybackQuality() { return { totalVideoFrames: player.frames, droppedVideoFrames: 0 }; }
        async play() { if (player.paused) { player.paused = false; this.dispatchEvent(new Event('play')); } }
        pause() { if (!player.paused) { player.paused = true; this.dispatchEvent(new Event('pause')); } }
    }
    const video = new HTMLVideoElement();
    const element = (more = {}) => {
        const children = [];
        return { isConnected: true, dataset: {}, style: { setProperty() {}, removeProperty() {} }, textContent: '', children,
            appendChild(child) { children.push(child); return child; }, remove() {}, getAttribute: () => null, setAttribute() {}, addEventListener() {},
            querySelector(selector) { return selector === 'p' ? this.text ??= element() : children.find(child => '.' + child.className === selector) || null; },
            querySelectorAll: () => [], getElementsByTagName: name => name === 'video' ? [video] : [], ...more };
    };
    const box = element(), root = element();
    class Document extends EventTarget {
        readyState = 'complete'; baseURI = 'https://www.twitch.tv/' + CHANNEL; pictureInPictureElement = null; head = element(); body = element(); documentElement = element();
        get hidden() { return player.hidden; }
        querySelector(selector) { return selector === '#root' ? root : selector === '.video-player' ? box : selector.includes('content-gate') && player.error ? element({ textContent: player.error }) : null; }
        querySelectorAll() { return []; }
        getElementsByTagName(name) { return name === 'video' ? [video] : []; }
        getElementById() { return null; }
        createElement() { return element(); }
    }
    const store = map => ({ getItem: key => map.has(key) ? map.get(key) : null, setItem: (key, value) => { map.set(key, String(value)); }, removeItem: key => { map.delete(key); } });
    const bus = new EventTarget(), saved = new Map(Object.entries({ matteo12sa_debug: '1', ...storage }));
    const location = { href: 'https://www.twitch.tv/' + CHANNEL, origin: 'https://www.twitch.tv', hostname: 'www.twitch.tv', pathname: '/' + CHANNEL, search: '', reload() { seen.pageReloads++; } };
    const print = (...args) => { seen.lines.push(String(args[3] ?? args[0])); };
    const page = common(vm.createContext({ ...globals(), ...own, HTMLVideoElement, Document, Worker, document: new Document(), location,
        console: { log: print, error: print, warn: print }, localStorage: store(saved), sessionStorage: store(new Map()),
        navigator: { onLine: true, platform: 'Win32', maxTouchPoints: 0, connection: { downlink: 10, effectiveType: '4g' } },
        performance: { timeOrigin: began, now: () => time.now() - began, getEntriesByType: () => [] }, PerformanceObserver: class { observe() {} },
        addEventListener: bus.addEventListener.bind(bus), removeEventListener: bus.removeEventListener.bind(bus), dispatchEvent: bus.dispatchEvent.bind(bus),
        XMLHttpRequest: class { open(method, address) { this.address = address; } overrideMimeType() {} send() { this.responseText = blobs.get(String(this.address)) || ''; } }
    }));
    Object.assign(page.document, { location });
    page.window = page.self = page.top = page;
    page.URL.createObjectURL = blob => { const address = 'blob:https://www.twitch.tv/' + blobs.size; blobs.set(address, blob); return address; };
    page.URL.revokeObjectURL = address => { blobs.delete(address); };
    native(page, 'fetch', async (input, init) => answer(await network('page', input, init)));
    if (manager) page.GM_xmlhttpRequest = ask => {
        network('manager', ask.url, { method: ask.method, headers: ask.headers, body: ask.data })
            .then(({ status, body }) => ask.onload({ status, responseText: body }), () => ask.onerror());
    };
    script.runInContext(page);

    // Twitch's page: its own requests, its player, then its worker.
    const signIn = (name = 'page') => vm.runInContext('fetch', page)('https://gql.twitch.tv/gql', { method: 'POST', body: '{"operationName":"Fixture"}',
        headers: { Authorization: 'OAuth ' + name + '-login', 'X-Device-Id': name + '-device', 'Client-Integrity': name + '-integrity', 'Client-Session-Id': name + '-session', 'Client-Version': name + '-version' } });
    if (login) await signIn();
    seen.asked.length = 0;
    const core = { get paused() { return player.paused; }, state: { path: master, quality: { group: 'chunked' }, autoQualityMode: true,
        get position() { return player.time; }, get bufferedPosition() { return player.end; }, get muted() { return video.muted; }, get volume() { return video.volume; } } };
    const mediaPlayer = { core, getHTMLVideoElement: () => video, getBufferDuration: () => player.end - player.time, getLiveLatency: () => player.latency, isLiveLowLatency: () => true,
        isPaused: () => player.paused, play: () => video.play(), pause: () => video.pause(), isAutoQualityMode: () => true, getState: () => player.paused ? 'Idle' : player.playing() ? 'Playing' : 'Buffering' };
    const reload = options => {
        seen.reloads.push({ at: time.now() - began, full: options.isNewMediaPlayerInstance && options.refreshAccessToken });
        Object.assign(player, { loading: true, time: 0, end: 0, asking: true, deaf: false, frozen: false, error: '' });
        core.worker.postMessage({ funcName: 'load' });
        // The first list is asked long before the first picture, and the delay behind the live is known later still: the
        // end of the break can fall in between (40.0.2 reloaded twice).
        // A new instance starts muted, without a word from Twitch (39.7.0).
        time.setTimeout(ask, 400);
        time.setTimeout(() => { player.loading = false; if (options.isNewMediaPlayerInstance) video.muted = true; }, 1500);
        const { latency } = player;
        player.latency = undefined;
        time.setTimeout(() => { player.latency = latency; }, 4000);
    };
    root.__reactContainer$fixture = { child: { stateNode: { setPlayerActive() {}, props: { mediaPlayerInstance: mediaPlayer } },
        sibling: { stateNode: { setSrc: reload, setInitialPlaybackSettings() {}, props: { get content() { return { type: player.content }; } } } } } };
    const worker = seen.worker = core.worker = vm.runInContext("new Worker('blob:https://www.twitch.tv/player')", page);
    worker.addEventListener('message', ({ data }) => {
        for (const part of data.fixture || []) {
            const kind = part.type === 'video/mp2t' ? part.url.includes('/ad-') ? 'ad' : 'live' : 'blank';
            seen.got.push({ n: part.n, kind, url: part.url, list: part.list, at: time.now() - began });
            if (kind !== 'blank') player.end = Math.max(player.end, player.time) + 2;
        }
    });
    const ask = () => {
        if (player.deaf && player.end && !player.playing()) player.asking = false;
        if (player.asking && !player.paused) worker.postMessage({ funcName: 'poll', master, variant });
    };
    time.setInterval(ask, 2000);
    time.setInterval(() => {
        if (player.playing()) { player.time = Math.min(player.end, player.time + 0.1); if (!player.frozen) player.frames += 6; }
        else if (player.end && !player.paused) seen.stalled += 100;
    }, 100);
    ask();
    await time.settle();
    // An ad break: from `delay` segments ahead, `length` segments of 2 s, then Twitch keeps the finished ads listed (December 2026).
    const breakIn = (delay, length, backups) => { const first = 1003 + Math.floor((time.now() - began) / 2000) + delay; twitch.state.heldBreak = { ads: [[first, length]], hold: 12, backups }; return first; };
    return Object.assign(seen, { twitch, page, player, video, core, saved, signIn, run: time.run, now: () => time.now() - began, breakIn,
        option: name => vm.runInContext(name, worker.scope), has: pattern => seen.lines.some(line => pattern.test(line)) });
}

module.exports = { visit, CHANNEL, USHER };
