'use strict';
// 40.0.23: the page's own live token, asked so that Twitch opens the stream without an ad. The real fetch hook runs here
// against an imitated Twitch, which records what the page really sends.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { legacySource } = require('./helpers.cjs');

const source = [...legacySource.matchAll(/^    (?:async )?function \w+\([^\n]*\) \{\n[\s\S]*?^    \}$/gm)]
    .map(m => m[0]).join('\n');
const grab = name => source.match(new RegExp('^    (?:async )?function ' + name + '\\([\\s\\S]*?^    \\}$', 'm'))[0];
const script = new vm.Script(source + '\ndeclareOptions(globalThis);');
const gql = 'https://gql.twitch.tv/gql';
const headers = { 'X-Device-Id': 'device', 'Device-ID': 'device', Authorization: 'OAuth fixture', 'Client-Integrity': 'integrity' };
const live = (login = 'test', more = {}) => ({ operationName: 'PlaybackAccessToken',
    variables: { isLive: true, login, isVod: false, vodID: '', playerType: 'site', platform: 'web', ...more } });
const token = (value = {}) => ({ data: { streamPlaybackAccessToken: { signature: 'fixture',
    value: JSON.stringify({ authorization: { forbidden: false }, ...value }) } } });
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });

function page({ answer = () => json(token()), origin = 'https://www.twitch.tv', nested = false, options = {} } = {}) {
    const sent = [], lines = [], worker = [], timers = [];
    const scope = vm.createContext({ Response, Request, Headers, URL, location: { href: origin + '/test', origin }, _isNested: nested, playerBufferState: {},
        GQLDeviceID: null, ClientVersion: null, ClientSession: null, ClientIntegrityHeader: null, AuthorizationHeader: undefined,
        setTimeout: (run, ms) => { timers.push({ run, ms }); return timers.length; },
        clearTimeout: id => { if (id) timers[id - 1] = null; } });
    scope.window = scope;
    scope.fetch = async (url, init) => {
        const request = new Request(url, init), body = await request.text(), operations = [JSON.parse(body)].flat();
        const row = { body, types: operations.map(op => op.variables?.playerType), device: ['x-device-id', 'device-id'].some(name => request.headers.has(name)),
            authorization: request.headers.get('authorization'), integrity: request.headers.get('client-integrity') };
        sent.push(row);
        return answer(row);
    };
    script.runInContext(scope);
    Object.assign(scope, { vaftLog: text => lines.push(text), postTwitchWorkerMessage: (...message) => worker.push(message) }, options);
    scope.hookFetch();
    return { scope, sent, lines, worker, timers,
        ask: (body, init = {}) => scope.fetch(gql, { method: 'POST', headers, body: JSON.stringify(body), ...init }),
        asked: () => sent.map(row => row.types.join() + (row.device ? '+device' : '')),
        refused: () => lines.filter(text => text.startsWith('Lancement sans pré-roll impossible')) };
}

// The refusal is noted from a copy of the usual answer, which the player never waits for.
const noted = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };

test('a live channel is asked once as embed, without the device ID and still signed in', async () => {
    const p = page(), response = await p.ask(live());
    assert.deepEqual(p.asked(), ['embed']);
    assert.deepEqual([p.sent[0].authorization, p.sent[0].integrity], ['OAuth fixture', 'integrity']);
    assert.equal((await response.json()).data.streamPlaybackAccessToken.signature, 'fixture', 'the player can still read the answer');
    assert.ok(p.worker.some(([key, value]) => key === 'UpdateDeviceId' && value === 'device'), 'the engine still learns the device ID');
    assert.ok(p.timers.length && p.timers.every(timer => timer === null), 'no timer left');
    assert.deepEqual(p.refused(), []);
});

test('a Request object gives the same result and can still carry the usual request', async () => {
    for (const refuse of [false, true]) {
        const p = page({ answer: row => refuse && row.types[0] === 'embed' ? json({}, 403) : json(token()) });
        const response = await p.scope.fetch(new Request(gql, { method: 'POST', headers, body: JSON.stringify(live()) }));
        assert.equal(response.status, 200);
        assert.deepEqual(p.asked(), refuse ? ['embed', 'popout+device'] : ['embed']);
    }
});

test('the request written in the page itself changes too and goes out untouched after a refusal', async () => {
    const operation = { ...live(), operationName: 'PlaybackAccessToken_Template', query: 'query PlaybackAccessToken_Template { fixture }' };
    const p = page();
    await p.ask(operation);
    assert.deepEqual(p.asked(), ['embed']);
    assert.equal(JSON.parse(p.sent[0].body).query, operation.query);
    const refused = page({ answer: row => row.types[0] === 'embed' ? json({ errors: [{ message: 'server error' }] }) : json(token()) });
    await refused.ask(operation);
    assert.deepEqual(refused.asked(), ['embed', 'site+device']);
    assert.equal(refused.sent[1].body, JSON.stringify(operation));
});

test('any refusal sends the usual request, then that channel alone stops trying', async () => {
    const refusals = {
        'HTTP 403': () => json({}, 403),
        'HTTP 500': () => json({}, 500),
        'GraphQL error': () => json({ errors: [{ message: 'server error' }], data: { streamPlaybackAccessToken: null } }),
        'forbidden token': () => json(token({ authorization: { forbidden: true } })),
        'no signature': () => json({ data: { streamPlaybackAccessToken: { value: '{}' } } }),
        'unreadable token': () => json({ data: { streamPlaybackAccessToken: { signature: 'fixture', value: '{' } } }),
        'unexpected list': () => json([]),
        'web page': () => new Response('<html>'),
        'network error': () => { throw new TypeError('network'); }
    };
    for (const [name, refuse] of Object.entries(refusals)) {
        const p = page({ answer: row => row.types[0] === 'embed' ? refuse() : json(token()) });
        assert.equal((await p.ask(live())).status, 200, name);
        await noted();
        await p.ask(live());
        await p.ask(live('other'));
        await noted();
        assert.deepEqual(p.asked(), ['embed', 'popout+device', 'popout+device', 'embed', 'popout+device'], name);
        assert.equal(p.refused().length, 2, name);
    }
});

test('a failure of both requests is not a refusal: the next try asks without the ad again', async () => {
    let down = true;
    const lost = page({ answer: () => { if (down) throw new TypeError('network'); return json(token()); } });
    await assert.rejects(lost.ask(live()), { message: 'network' });
    await noted();
    down = false;
    await lost.ask(live());
    assert.deepEqual(lost.asked(), ['embed', 'popout+device', 'embed'], 'connection back');
    const failed = { errors: [{ message: 'test' }], data: { streamPlaybackAccessToken: null } };
    const failures = {
        'HTTP 503 twice': [() => json(token(), 503), () => json(token(), 503)],
        'an error in the usual answer': [() => json({}, 503), () => json(failed)],
        'an error in both answers': [() => json(failed), () => json(failed)],
        'an unreadable usual answer': [() => json(failed), () => new Response('<html>')]
    };
    for (const [name, [first, usual]] of Object.entries(failures)) {
        let broken = true;
        const p = page({ answer: row => !broken ? json(token()) : row.types[0] === 'embed' ? first() : usual() });
        const response = await p.ask(live()), expected = usual();
        await noted();
        assert.deepEqual([response.status, await response.text()], [expected.status, await expected.text()], name + ': the player gets the real answer');
        broken = false;
        await p.ask(live());
        await noted();
        assert.deepEqual(p.asked(), ['embed', 'popout+device', 'embed'], name);
        assert.deepEqual(p.refused(), [], name);
    }
    assert.deepEqual(lost.refused(), []);
});

test('the usual answer goes to the player before the script has read its copy', async () => {
    let end;
    const slow = () => new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode(JSON.stringify(token())));
        end = () => controller.close();
    } }));
    const p = page({ answer: row => row.types[0] === 'embed' ? json({}, 403) : slow() });
    const response = await Promise.race([p.ask(live()), noted()]);
    assert.ok(response, 'the player waits for the copy');
    assert.deepEqual(p.refused(), [], 'copy still open');
    end();
    assert.equal((await response.json()).data.streamPlaybackAccessToken.signature, 'fixture');
    await noted();
    assert.equal(p.refused().length, 1);
});

test('without an answer after 2.5 s the usual request goes out and the late answer is dropped', async () => {
    let late;
    const p = page({ answer: row => row.types[0] === 'embed' ? new Promise(resolve => { late = resolve; }) : json(token({ from: 'usual' })) });
    const waiting = p.ask(live());
    for (let i = 0; i < 100 && !late; i++) await new Promise(setImmediate);
    assert.ok(late, 'asked without the opening ad first');
    const timer = p.timers.find(Boolean);
    assert.equal(timer.ms, 2500);
    timer.run();
    const response = await waiting;
    late(json(token({ from: 'late' })));
    assert.equal(JSON.parse((await response.json()).data.streamPlaybackAccessToken.value).from, 'usual');
    assert.deepEqual(p.asked(), ['embed', 'popout+device']);
});

test('a request cancelled by Twitch stays cancelled', async () => {
    const controller = new AbortController();
    const p = page({ answer: () => { controller.abort(); throw controller.signal.reason; } });
    await assert.rejects(p.ask(live(), { signal: controller.signal }), { name: 'AbortError' });
    assert.deepEqual(p.asked(), ['embed']);
    assert.deepEqual(p.refused(), []);
});

test('VOD, mini player, mixed batches and other operations keep the usual request', async () => {
    const vod = { operationName: 'PlaybackAccessToken', variables: { isLive: false, login: '', isVod: true, vodID: '123', playerType: 'site' } };
    const other = { operationName: 'OtherOperation', variables: {} };
    for (const [body, expected] of [[vod, 'site'], [live('test', { vodID: '123' }), 'site'], [live('test', { isVod: true }), 'site'],
        [live('test', { isLive: undefined }), 'popout'], [live(''), 'popout'], [other, ''],
        [[live(), other], 'popout,'], [[live(), vod], 'popout,site'],
        [[live(), live('test', { playerType: 'picture-by-picture' })], 'popout,picture-by-picture']]) {
        const p = page();
        await p.ask(body);
        assert.deepEqual(p.asked(), [expected + '+device'], JSON.stringify(body));
    }
});

test('a batch of live channels keeps its order and needs one answer for each', async () => {
    const both = [live('first'), live('second')];
    const p = page({ answer: () => json([token(), token()]) });
    await p.ask(both);
    assert.deepEqual(p.asked(), ['embed,embed']);
    assert.deepEqual(JSON.parse(p.sent[0].body).map(op => op.variables.login), ['first', 'second']);
    const short = page({ answer: row => row.types[0] === 'embed' ? json([token()]) : json([token(), token()]) });
    await short.ask(both);
    assert.deepEqual(short.asked(), ['embed,embed', 'popout,popout+device']);
});

test('switched off, with another chosen player type, embedded or on another host: the usual request', async () => {
    for (const [name, options, expected] of [
        ['switched off', { options: { OpeningWithoutAd: false } }, 'popout'],
        ['chosen player type', { options: { ForceAccessTokenPlayerType: 'site' } }, 'site'],
        ['nested frame', { nested: true }, 'popout'],
        ['mobile site', { origin: 'https://m.twitch.tv' }, 'popout'],
        ['embedded player', { origin: 'https://player.twitch.tv' }, 'popout']]) {
        const p = page(options);
        await p.ask(live());
        assert.deepEqual(p.asked(), [expected + '+device'], name);
    }
});

// 40.1.0: Twitch fills its page while the video starts. Its answers wait for the picture, so that the page can start the player.
function clicked({ age = 0, path = '/test', hidden = false, options = {}, answer } = {}) {
    const listeners = new Set(), state = { openingClick: { path, at: Date.now() - age } };
    const p = page({ answer, options: { playerBufferState: state, isPageHidden: () => hidden, ...options,
        document: { addEventListener: (type, run, capture) => { if (type === 'playing' && capture) listeners.add(run); }, removeEventListener: (type, run) => listeners.delete(run) } } });
    p.scope.location.pathname = '/Test';
    const got = [], other = name => p.ask({ operationName: name, variables: {} }).then(async response => { got.push(name + ' ' + (await response.json()).data.name); }, error => got.push(name + ' ' + error.message));
    return { ...p, state, got, other, listeners, playing: (clientWidth = 900) => { for (const run of [...listeners]) run({ target: { clientWidth } }); },
        // The timers left, by delay. run: the first one of that delay.
        left: () => p.timers.filter(Boolean).map(timer => timer.ms), run: ms => { const i = p.timers.findIndex(timer => timer?.ms === ms); const { run } = p.timers[i]; p.timers[i] = null; run(); } };
}
const named = row => row.types[0] ? json(token()) : json({ data: { name: JSON.parse(row.body).operationName } });

test('after a click on a live channel, the other answers wait for the picture, then go to the page one by one', async () => {
    const p = clicked({ answer: named });
    p.other('before');
    await p.ask(live());
    await noted();
    assert.deepEqual(p.got, ['before before'], 'an answer received before the token is not held');
    for (const name of ['title', 'chat', 'panels']) p.other(name);
    await noted();
    assert.deepEqual(p.got, ['before before']);
    assert.equal(p.sent.length, 5, 'every request leaves at once');
    p.playing(120);
    await noted();
    assert.equal(p.got.length, 1, 'a small preview is not the live');
    p.playing();
    p.playing();
    await noted();
    assert.deepEqual(p.got.slice(1), ['title title']);
    assert.deepEqual(p.left(), [75]);
    p.other('late');
    p.run(75);
    await noted();
    assert.deepEqual(p.got.slice(1), ['title title', 'chat chat']);
    for (const name of ['panels panels', 'late late']) { p.run(75); await noted(); assert.equal(p.got.at(-1), name); }
    p.run(75);
    assert.deepEqual(p.left(), []);
    // The same click never holds twice: a new token in the visit (a reload, another quality) leaves the page alone.
    await p.ask(live());
    p.other('after');
    await noted();
    assert.equal(p.got.at(-1), 'after after');
    assert.equal(p.listeners.size, 0);
});

test('no picture: all the answers go 900 ms later, and a failed one is told right away', async () => {
    const p = clicked({ answer: row => { if (row.body.includes('broken')) throw Error('fixture'); return named(row); } });
    await p.ask(live());
    await noted();
    const names = ['title', 'chat', 'panels'];
    for (const name of [...names, 'broken']) p.other(name);
    await noted();
    assert.deepEqual(p.got, ['broken fixture']);
    assert.deepEqual(p.left(), [900]);
    p.run(900);
    for (const _ of names) { assert.deepEqual(p.left(), [0]); p.run(0); }
    await noted();
    assert.deepEqual(p.left(), []);
    assert.deepEqual(p.got.slice(1), names.map(name => name + ' ' + name));
});

test('the picture moves with many answers waiting: they go without a pause until eight are left', async () => {
    const p = clicked({ answer: named });
    await p.ask(live());
    await noted();
    for (let i = 0; i < 12; i++) p.other('n' + i);
    await noted();
    p.playing();
    for (const ms of [0, 0, 0, 75, 75]) { assert.deepEqual(p.left(), [ms]); p.run(ms); }
});

test('a content warning never waits, a channel without one does', async () => {
    for (const [name, labels, waits] of [['a warning', [{ id: 'MatureGame' }], false], ['none', [], true]]) {
        const p = clicked({ answer: row => row.types[0] ? json(token()) : json({ data: { name: JSON.parse(row.body).operationName, contentClassificationLabels: labels } }) });
        await p.ask(live());
        await noted();
        for (const op of ['chat', 'ContentClassificationContext']) p.other(op);
        await noted();
        await noted();
        assert.deepEqual(p.got, waits ? [] : ['ContentClassificationContext ContentClassificationContext'], name);
        p.playing();
        await noted();
        while (p.left().length) { p.run(p.left()[0]); await noted(); }
        assert.equal(p.got.length, 2, name + ': nothing is lost');
    }
});

test('an answer still being read when the picture moves is not kept', async () => {
    let give;
    const slow = { clone: () => ({ text: () => new Promise(resolve => { give = resolve; }) }), json: async () => ({ data: { name: 'late' } }) };
    const p = clicked({ answer: row => row.types[0] ? json(token()) : slow });
    await p.ask(live());
    await noted();
    p.other('ContentClassificationContext');
    await noted();
    p.playing();
    await noted();
    while (p.left().length) { p.run(p.left()[0]); await noted(); }
    give('"contentClassificationLabels":[]');
    await noted();
    assert.deepEqual(p.got, ['ContentClassificationContext late']);
});

test('the answer with the title never waits, even while the others do', async () => {
    const p = clicked({ answer: named });
    await p.ask(live());
    await noted();
    for (const name of ['chat', 'panels', 'StreamMetadata', 'badges']) p.other(name);
    await noted();
    assert.deepEqual(p.got, ['StreamMetadata StreamMetadata'], 'before the picture');
    p.playing();
    await noted();
    assert.equal(p.got.at(-1), 'chat chat', 'then the order they came in');
});

test('the page left during the start: the next page never waits, and what was held goes at once', async () => {
    for (const moving of [false, true]) {
        const p = clicked({ answer: named });
        await p.ask(live());
        await noted();
        for (const name of ['title', 'chat', 'panels']) p.other(name);
        await noted();
        if (moving) p.playing();
        p.scope.location.pathname = '/directory';
        p.other('cards');
        await noted();
        assert.equal(p.got.at(-1), 'cards cards');
        p.run(moving ? 75 : 900);
        while (p.left().length) { assert.deepEqual(p.left(), [0]); p.run(0); }
        await noted();
        assert.equal(p.got.length, 4);
    }
});

test('answers are held only for a recent click on that live channel, in a visible tab', async () => {
    const vod = { operationName: 'PlaybackAccessToken', variables: { isLive: false, login: '', isVod: true, vodID: '42', playerType: 'site', platform: 'web' } };
    for (const [name, setup, asked, held] of [['the click', {}, live(), true], ['an old click', { age: 5000 }, live(), false], ['a token fetched ahead', { path: '/other' }, live(), false],
        ['a hidden tab', { hidden: true }, live(), false], ['a recording', {}, vod, false], ['the setting switched off', { options: { VideoFirst: false } }, live(), false]]) {
        const p = clicked({ answer: named, ...setup });
        await p.ask(asked);
        await noted();
        p.other('title');
        await noted();
        assert.deepEqual(p.got, held ? [] : ['title title'], name);
        assert.equal(!!p.state.openingClick.videoFirst, held, name + ': the click is used only when the page is held');
    }
    const none = clicked({ answer: named });
    none.state.openingClick = null;
    await none.ask(live());
    await none.other('title');
    assert.deepEqual(none.got, ['title title']);
});

// 40.1.0: Twitch's player starts on the segment still being encoded. Too little video in it, and the first picture stays still.
const listUrl = 'https://fixture.invalid/live.m3u8', segment = n => 'https://fixture.invalid/' + n + '.ts', RATE = 1000;
const liveList = ({ seconds = '2.000', ahead = [13, 14], first = 11 } = {}) => '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:' + first + '\n' +
    [first, first + 1].map(n => '#EXT-X-PROGRAM-DATE-TIME:2026-12-30T00:00:' + n + '.000Z\n#EXTINF:' + seconds + ',live\n' + segment(n) + '\n').join('') +
    ahead.map(n => '#EXT-X-TWITCH-PREFETCH:' + segment(n) + '\n').join('');
// ready: the seconds of video Twitch already has in the segment being encoded.
const smallUrl = 'https://fixture.invalid/small.m3u8', smallList = liveList().replaceAll('.ts', '-small.ts');
function starting({ list = liveList(), ready = 0.4, whole = true, master, probe, served, quality } = {}) {
    const asked = [], messages = [], timers = [];
    let signal, more;
    const scope = vm.createContext({ Response, Request, Headers, URL, AbortController, ReadableStream, Blob, Uint8Array, atob, Date, Promise, Number, Error, clearTimeout,
        setTimeout: (run, ms) => { if (ms === 3000) timers.push(run); else { const timer = setTimeout(run, ms); return ms > 9999 ? timer.unref() : timer; } },
        WholeStart: whole, StripVodAds: false, MobileManager: false, AdSegmentCache: new Map(), StreamInfos: {}, serveLiveTable: {}, vaftLog() {},
        postMessage: m => messages.push(m.key + ' ' + m.length), hasAdTags: text => text.includes('stitched'), removeClientAdSlotMarkers: text => text, processPlaylist: async (url, text) => served ?? text,
        fetch: async (url, options) => {
            asked.push(url);
            if (url === listUrl) return new Response(list);
            if (url === smallUrl) return new Response(smallList);
            if (url !== segment(13) || signal) return new Response('network');
            signal = options.signal;
            if (probe) return probe(signal);
            return new Response(new ReadableStream({ start(sink) {
                more = (byte, count) => { if (!signal.aborted) sink.enqueue(new Uint8Array(count).fill(byte)); };
                more(1, ready * RATE / 2);
                more(2, ready * RATE / 2);
                starting.end = () => sink.close();
                signal.addEventListener('abort', () => sink.error(signal.reason));
            } }));
        } });
    const stream = { EncodingsM3U8: master ?? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=' + RATE * 8 + ',RESOLUTION=1x1\n' + listUrl + '\n#EXT-X-STREAM-INF:BANDWIDTH=80,RESOLUTION=1x1\n' + smallUrl + '\n' };
    scope.StreamInfosByUrl = { [listUrl]: stream, [smallUrl]: stream };
    vm.runInContext(grab('hookWorkerFetch') + '\nhookWorkerFetch();', scope);
    scope.hookWorkerFetch.quality = quality;
    return { asked, messages, timers, list, scope, ask: async (url = listUrl, options) => (await scope.fetch(url, options)), text: async () => (await scope.fetch(listUrl)).text(), signal: () => signal, more: (...a) => more(...a), end: () => starting.end() };
}

test('a live opened just after a segment began: the last complete segment is given first, once', async () => {
    const p = starting({ ready: 0.4 });
    assert.equal(await p.text(), liveList().replace(/#EXT-X-PROGRAM-DATE-TIME:[^\n]*\n#EXTINF:[^\n]*\n(\S*\/12\.ts)\n(#EXT-X-TWITCH-PREFETCH:\S*\/13\.ts\n)#EXT.*\n$/, '#EXT-X-TWITCH-PREFETCH:$1\n$2'));
    assert.deepEqual(p.messages, ['WholeStart 2']);
    assert.equal(p.signal().aborted, true, 'the short segment is not received twice');
    assert.equal(await (await p.ask(segment(13))).text(), 'network');
    assert.equal(await p.text(), liveList(), 'the next playlists are Twitch\'s');
    assert.deepEqual(p.asked, [listUrl, segment(13), segment(13), listUrl]);
});

test('enough video in the segment being encoded: same playlist, and the player gets the answer already begun', async () => {
    const p = starting({ ready: 1.2 });
    assert.equal(await p.text(), liveList());
    assert.deepEqual(p.messages, []);
    const answer = await p.ask(segment(13), { method: 'GET', headers: {}, signal: new AbortController().signal });// as Twitch's player asks
    p.more(3, 5);
    p.end();
    const bytes = new Uint8Array(await answer.arrayBuffer());
    assert.deepEqual([bytes.length, bytes[0], bytes[600], bytes.at(-1)], [1205, 1, 2, 3]);
    assert.deepEqual(p.asked, [listUrl, segment(13)], 'one request in all');
    assert.equal(await (await p.ask(segment(13))).text(), 'network', 'given once');
});

test('the answer already begun stops with the player\'s request, and when nobody asks for it', async () => {
    const p = starting({ ready: 1.2 }), quit = new AbortController();
    await p.text();
    const answer = await p.ask(segment(13), { signal: quit.signal });
    quit.abort();
    await assert.rejects(Promise.race([answer.arrayBuffer(), new Promise(resolve => setTimeout(resolve, 300))]), { name: 'AbortError' });
    assert.equal(p.signal().aborted, true);
    const unused = starting({ ready: 1.2 });
    await unused.text();
    assert.equal(unused.signal().aborted, false);
    unused.timers[0]();
    assert.equal(unused.signal().aborted, true);
    assert.equal(await (await unused.ask(segment(13))).text(), 'network');
    const headers = starting({ ready: 1.2 });
    await headers.text();
    await headers.ask(segment(13), { headers: { Range: 'bytes=0-1' } });
    assert.deepEqual(headers.asked, [listUrl, segment(13), segment(13)], 'a part of the segment is asked from Twitch');
});

test('a first playlist with an ad, changed by the engine or of another shape is never touched, and asks for nothing', async () => {
    for (const [name, setup] of [['switched off', { whole: false }], ['an ad', { list: liveList().replace(':6\n', ':6\n#stitched\n') }], ['a break before the last segment', { list: liveList().replace('/11.ts\n', '/11.ts\n#EXT-X-DISCONTINUITY\n') }], ['long segments', { list: liveList({ seconds: '6.000' }) }],
        ['one segment ahead', { list: liveList({ ahead: [13] }) }], ['none ahead', { list: liveList({ ahead: [] }) }], ['unknown bitrate', { master: '#EXTM3U\n' }]]) {
        const p = starting(setup);
        assert.equal(await p.text(), p.list, name);
        assert.deepEqual([p.asked, p.messages], [[listUrl], []], name);
    }
    const engine = liveList({ first: 21, ahead: [23, 24] }), changed = starting({ served: engine });
    assert.equal(await changed.text(), engine);
    assert.deepEqual(changed.asked, [listUrl]);
});

test('almost a second of video is enough: the rest arrives before it is missed', async () => {
    const p = starting({ ready: 0.9 });
    assert.equal(await p.text(), liveList());
    assert.deepEqual(p.messages, []);
});

test('a saved quality: the playlist Twitch asks for first and drops is not studied, the chosen one is', async () => {
    for (const quality of [true, RATE * 8]) {
        const p = starting({ quality });
        assert.equal(await (await p.ask(smallUrl)).text(), smallList);
        assert.deepEqual([p.asked, p.messages], [[smallUrl], []], 'no wait for it');
        assert.notEqual(await p.text(), liveList());
        assert.deepEqual([p.asked, p.messages], [[smallUrl, listUrl, segment(13)], ['WholeStart 2']]);
    }
    const other = starting({ quality: true });
    other.scope.StreamInfosByUrl[listUrl] = { ...other.scope.StreamInfosByUrl[listUrl] };
    await other.ask(smallUrl);
    assert.equal(await other.text(), liveList(), 'another channel: its first playlist is the one Twitch drops');
    const unknown = starting();
    unknown.scope.StreamInfosByUrl = {};
    assert.equal(await unknown.text(), liveList(), 'a playlist the engine does not follow');
    const known = starting({ quality: RATE * 8 });
    assert.notEqual(await known.text(), liveList(), 'the chosen one comes first');
});

test('another quality chosen while the video plays: Twitch\'s playlist, untouched', async () => {
    const p = starting({ quality: true });
    await p.ask(smallUrl);
    await p.ask(segment('13-small'));
    assert.equal(await p.text(), liveList());
    assert.deepEqual([p.asked, p.messages], [[smallUrl, segment('13-small'), listUrl], []]);
});

test('a slow connection: the video still arriving is kept, never thrown away for another segment', async () => {
    const p = starting({ ready: 0.02 }), answer = p.text();
    let left = 60;
    const steady = setInterval(() => { if (left-- && p.more) p.more(7, 5); else clearInterval(steady); }, 10);
    assert.equal(await answer, liveList());
    assert.deepEqual(p.messages, []);
    clearInterval(steady);
    const video = await p.ask(segment(13));
    p.end();
    assert.ok((await video.arrayBuffer()).byteLength < RATE);
    assert.deepEqual(p.asked, [listUrl, segment(13)]);
});

test('the segment being encoded refused, lost or silent: Twitch\'s playlist, after 0.3 s at most', async () => {
    for (const probe of [async () => new Response('', { status: 404 }), async () => { throw new TypeError('fixture'); }, () => new Promise(() => {})]) {
        const p = starting({ probe });
        assert.equal(await Promise.race([p.text(), new Promise(resolve => setTimeout(resolve, 2000, 'late'))]), liveList());
        assert.deepEqual(p.messages, []);
        assert.equal(p.signal().aborted, true);
    }
});

// The page's half: once, skip to the start of the next segment when one second of it is there.
function skipping({ end = 2, length = 2, worker = 'w', paused = false, width = 900, low } = {}) {
    const timers = [], listeners = new Set(), video = { clientWidth: width, isConnected: true, paused, ended: false, seeking: false, currentTime: 0.05, buffered: { length: 1, start: () => 0.05, end: () => video.last }, last: end };
    const scope = vm.createContext({ setTimeout: (run, ms) => timers.push({ run, ms }), clearTimeout: id => { if (id) timers[id - 1] = null; }, document: { addEventListener: (type, run) => listeners.add(run), removeEventListener: (type, run) => listeners.delete(run) },
        getPlayerAndState: () => ({ player: { core: { worker }, getHTMLVideoElement: () => video, isLiveLowLatency: () => low } }) });
    vm.runInContext(grab('skipToLiveStart') + '\nskipToLiveStart("w", ' + length + ');', scope);
    return { video, listeners, scope, play: () => { for (const run of [...listeners]) run({ target: video }); },
        step: () => { const i = timers.findIndex(t => t && t.ms < 8000); if (i < 0) return 0; const { run, ms } = timers[i]; timers[i] = null; run(); return ms; }, late: () => timers.find(t => t?.ms === 8000)?.run() };
}

test('a complete segment given first: one skip to the first pictures of the next one, with one second ahead', () => {
    const p = skipping({ end: 3.5 });
    p.play();
    assert.equal(p.video.currentTime, 0.05, 'the player is still starting');
    p.video.last = 3.1;
    assert.equal(p.step(), 150);
    assert.equal(p.video.currentTime, 0.05, 'less than one second of the next segment');
    Object.assign(p.video, { currentTime: 0.3, last: 3.2 });
    assert.equal(p.step(), 40);
    assert.equal(p.video.currentTime.toFixed(2), '2.13');
    assert.equal(p.step(), 0);
    p.video.last = 9;
    p.play();
    assert.equal(p.video.currentTime.toFixed(2), '2.13', 'once');
    const short = skipping({ end: 4, length: 1.5 });
    short.play();
    short.step();
    assert.equal(short.video.currentTime.toFixed(2), '1.63', 'a shorter segment');
    const twice = skipping();
    vm.runInContext('skipToLiveStart("w", 2)', twice.scope);
    assert.equal(twice.listeners.size, 1, 'asked twice before the picture: one skip');
});

test('no skip for a pause, another player, a preview, a viewer who moved, or a segment that never comes', () => {
    for (const [name, setup] of [['a pause', { paused: true }], ['another player', { worker: 'other' }], ['a preview', { width: 120 }], ['low latency switched off', { low: false }]]) {
        const p = skipping({ end: 5, ...setup });
        p.play();
        while (p.step());
        assert.equal(p.video.currentTime, 0.05, name);
    }
    for (const at of [1.7, 0]) {
        const moved = skipping({ end: 2 });
        moved.play();
        Object.assign(moved.video, { currentTime: at, last: 5 });
        moved.step();
        assert.equal(moved.video.currentTime, at);
    }
    const never = skipping({ end: 2 });
    never.play();
    let tries = 0;
    while (never.step()) tries++;
    assert.equal(tries, 30);
    assert.equal(never.video.currentTime, 0.05);
    const late = skipping({ end: 5 });
    late.late();
    assert.equal(late.listeners.size, 0);
});
