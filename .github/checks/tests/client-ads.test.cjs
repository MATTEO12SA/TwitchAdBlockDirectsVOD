'use strict';

// Client-side ads module: Twitch's ad manager is declined, and a pause-ad fetch gets Twitch's "no ad" 204.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { clientAdsSource } = require('./helpers.cjs');
// player: whether the page has Twitch's player box (the "manager not found" warning is shown only then).
function clientAdsRealm({ href = 'https://www.twitch.tv/fixture_channel', framed = false, storage = {}, player = false } = {}) {
    const timers = [];
    const logs = [];
    const fetchCalls = [];
    const page = { player };
    const window = { location: new URL(href) };
    window.self = window;
    window.top = framed ? {} : window;
    const pageFetch = function (...args) { fetchCalls.push({ receiver: this, args }); return Promise.resolve('network'); };
    window.fetch = pageFetch;
    const context = vm.createContext({
        window, URL, Request, Response, localStorage: { getItem: key => (key in storage ? storage[key] : null) },
        document: { querySelector: selector => (selector === '.video-player' && page.player ? {} : null) },
        console: { log: (...args) => logs.push(args[3]) },
        setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }
    });
    const run = code => vm.runInContext(code, context);
    // Runs the pending tick of the module's search loop and returns the delay of the next one.
    const tick = () => { const next = timers.shift(); assert.ok(next, 'a tick is pending'); next.fn(); return timers[0]?.ms; };
    // 38.0.9: where the decline stands, as the missed-ad alarm reads it.
    const state = () => window[Symbol.for('MATTEO12SA.vaft.displayAdsState')]?.state;
    return { window, pageFetch, fetchCalls, logs, timers, run, tick, state, page };
}
// A webpack registry as Twitch's bundle exposes it, with made-up modules: 381494 holds the manager class and needs
// module 12; 500 only names startProcessingRequests (a component that calls it), like Twitch's.
function fakeWebpack(modules) {
    const cache = {};
    const req = id => {
        if (!cache[id]) {
            cache[id] = { exports: {} };
            modules[id](cache[id], cache[id].exports, req);
        }
        return cache[id].exports;
    };
    req.m = modules;
    const queue = [];
    const takeOver = () => { queue.push = entry => { entry[2](req); return queue.length; }; };
    return { req, queue, takeOver, ran: () => Object.keys(cache) };
}
function managerModules({ needs = '12' } = {}) {
    return {
        '12': (e, t, n) => { t.helper = 1; },
        '500': (e, t, n) => { t.Comp = () => 'startProcessingRequests'; },
        '381494': new Function('e', 't', 'n', `n(${needs});
            class F { static startProcessingRequests() {} static decline(reason, options) { F.calls.push([reason, JSON.stringify(options)]); if (F.takes) F.declineReason = reason; } }
            F.calls = []; F.takes = true; F.declineReason = null; t.F = F;`)
    };
}

test('client-side ads: a pause-ad fetch gets an empty 204 without a request, other fetches pass through', async () => {
    const r = clientAdsRealm();
    r.run(clientAdsSource);
    const pause = 'https://edge.ads.twitch.tv/ads?dur=0&afmt=PAUSE_ADS&bp=midroll&pbid=twitch';
    for (const input of [pause, new URL(pause), new Request(pause)]) {
        const response = await r.window.fetch(input);
        assert.equal(response.status, 204);
        assert.equal(await response.text(), '');
    }
    assert.equal(r.fetchCalls.length, 0);
    assert.deepEqual(r.logs, ['Pub à la pause bloquée, demande n° 1', 'Pub à la pause bloquée, demande n° 2', 'Pub à la pause bloquée, demande n° 3']);
    const untouched = [
        ['https://edge.ads.twitch.tv/ads?afmt=PAUSE_ADS', { method: 'POST' }],
        [new Request(pause, { method: 'POST' })],
        ['https://edge.ads.twitch.tv/ads?afmt=VIDEO_ADS'],
        ['https://edge.ads.twitch.tv/ads?afmt=PAUSE_ADS&afmt=PAUSE_ADS'],
        ['https://edge.ads.twitch.tv/ads/format?afmt=PAUSE_ADS'],
        ['https://edge.ads.twitch.tv/2018-01-01/3p/ads?afmt=PAUSE_ADS'],
        ['https://example.test/ads?afmt=PAUSE_ADS'],
        ['https://user:pw@edge.ads.twitch.tv/ads?afmt=PAUSE_ADS'],
        ['https://gql.twitch.tv/gql', { method: 'POST', body: '{}' }],
        [{ toString() { throw new Error('left to the page fetch'); } }]
    ];
    for (const args of untouched) {
        assert.equal(await r.window.fetch.apply(r.window, args), 'network');
        const call = r.fetchCalls.at(-1);
        assert.equal(call.receiver, r.window);
        assert.deepEqual(call.args, args);
    }
    assert.equal(r.fetchCalls.length, untouched.length);
    assert.equal(r.window.fetch.toString(), 'function fetch() { [native code] }');
});

test('dependency calls compare literal identifiers including dollars and module numbers in e-notation', () => {
    for (const name of ['$', 'a$$', '$m$', '_r']) {
        const r = clientAdsRealm();
        const modules = managerModules();
        const factory = modules['381494'].toString();
        const body = factory.slice(factory.indexOf('{')+1, factory.lastIndexOf('}'));
        const unrelated = 'if(false){other(999);obj.' + name + '(999);pre' + name + '(999);}';
        modules['381494'] = new Function('e','t',name,unrelated+body.replace('n(12)', () => name+'( 381e3 )'));
        const pack = fakeWebpack(modules);
        pack.takeOver();
        r.window.webpackChunktwitch_twilight = pack.queue;
        r.run(clientAdsSource);
        assert.deepEqual(pack.ran(),[],name);
        pack.req.m['381000'] = modules['12'];
        r.tick();
        assert.equal(pack.req('381494').F.declineReason,'player_size',name);
    }
});

test('guarded frames skip the page modules when top is inaccessible', () => {
    const { vodSource,alarmSource } = require('./helpers.cjs');
    for (const script of [clientAdsSource,vodSource,alarmSource]) {
        const r = clientAdsRealm();
        Object.defineProperty(r.window,'top',{get(){throw Error('unavailable');}});
        r.run(script);
        assert.equal(r.window.fetch,r.pageFetch);
        assert.equal(r.timers.length,0);
    }
});

test('client-side ads: the manager is declined once its dependencies are there, and again if Twitch resets it', () => {
    const r = clientAdsRealm();
    const pack = fakeWebpack(managerModules());
    r.window.webpackChunktwitch_twilight = pack.queue;
    r.run(clientAdsSource);
    // Before webpack owns the array, the probe entry is taken back out.
    assert.equal(pack.queue.length, 0);
    assert.equal(r.timers[0].ms, 500);
    pack.takeOver();
    delete pack.req.m['12'];
    // The manager's module needs module 12, which is not registered yet: it is not run (it would throw half-way).
    assert.equal(r.tick(), 500);
    assert.deepEqual(pack.ran(), []);
    pack.req.m['12'] = managerModules()['12'];
    assert.equal(r.tick(), 5000);
    const F = pack.req('381494').F;
    assert.deepEqual(F.calls, [['player_size', '{"sendEvent":false}']]);
    assert.equal(F.declineReason, 'player_size');
    assert.ok(!pack.ran().includes('500'), 'a module without both names is never run');
    assert.deepEqual(r.logs, ['Pubs fixes refusées à la source (dont la pub à la pause)']);
    assert.equal(r.state(), 'refusées');
    // Checked every 5 s: nothing while it holds, declined again (journal only) after a reset.
    r.tick(); assert.equal(F.calls.length, 1);
    F.declineReason = null;
    assert.equal(r.tick(), 5000);
    assert.equal(F.calls.length, 2);
    assert.equal(r.logs.length, 1);
});

test('a late display-ad confirmation is checked once and a later reset is handled', () => {
    const r = clientAdsRealm();
    const pack = fakeWebpack(managerModules());
    pack.takeOver();
    r.window.webpackChunkpage = pack.queue;
    const F = pack.req('381494').F;
    F.takes = false;
    r.run(clientAdsSource);
    assert.deepEqual(r.logs, []);
    assert.equal(r.state(), 'refus en attente');
    F.declineReason = 'player_size';
    r.tick();
    assert.equal(r.state(), 'refusées');
    assert.equal(F.calls.length, 1);
    F.declineReason = null;
    F.takes = true;
    r.tick();
    assert.equal(F.calls.length, 2);
    assert.equal(r.state(), 'refusées');
    assert.equal(r.logs.length, 1);
});

test('a replacement registry gets a new chance after a failed or successful decline', () => {
    for (const takes of [false, true]) {
        const r = clientAdsRealm();
        const old = fakeWebpack(managerModules());
        old.takeOver();
        r.window.webpackChunkpage = old.queue;
        const F = old.req('381494').F;
        F.takes = takes;
        r.run(clientAdsSource);
        r.tick();
        const next = fakeWebpack(managerModules());
        next.takeOver();
        r.window.webpackChunkpage = next.queue;
        r.tick();
        r.tick();
        assert.equal(F.calls.length, 1);
        assert.equal(next.req('381494').F.calls.length, 1);
        assert.equal(r.state(), 'refusées');
    }
});

test('replacing a registry during loading releases its stale dependency list', () => {
    const r = clientAdsRealm();
    const old = fakeWebpack(managerModules({ needs: '99' }));
    old.takeOver();
    r.window.webpackChunkpage = old.queue;
    r.run(clientAdsSource);
    const next = fakeWebpack(managerModules());
    next.takeOver();
    r.window.webpackChunkpage = next.queue;
    r.tick();
    assert.deepEqual(old.ran(), []);
    assert.equal(r.state(), 'refusées');
});

test('client-side ads: a decline by Twitch is kept, a decline that does not take is not retried', () => {
    const turbo = clientAdsRealm();
    const pack = fakeWebpack(managerModules());
    pack.takeOver();
    turbo.window.webpackChunktwitch_twilight = pack.queue;
    pack.req('381494').F.declineReason = 'turbo';
    turbo.run(clientAdsSource);
    turbo.tick();
    assert.deepEqual(pack.req('381494').F.calls, []);
    assert.equal(pack.req('381494').F.declineReason, 'turbo');
    assert.equal(turbo.state(), 'refusées');

    const stuck = clientAdsRealm();
    const other = fakeWebpack(managerModules());
    other.takeOver();
    stuck.window.webpackChunktwitch_twilight = other.queue;
    other.req('381494').F.takes = false;
    stuck.run(clientAdsSource);
    stuck.tick(); stuck.tick();
    assert.equal(other.req('381494').F.calls.length, 1);
    // 38.0.9: shown in orange, once: Twitch changed something and display ads can come back.
    assert.deepEqual(stuck.logs, ['Le refus des pubs fixes ne prend plus (Twitch a changé) : des pubs fixes peuvent passer (la pub à la pause reste bloquée)']);
    assert.equal(stuck.state(), 'refus sans effet');
});

test('client-side ads: an extension registry that throws does not stop the search, the delay slows down after 2 min', () => {
    const r = clientAdsRealm();
    r.window.webpackChunkbroken = { push() { throw new Error('wrapped push'); } };
    // A registry whose push runs the callback without a usable require is tried once, not on every attempt.
    let oddPushes = 0;
    r.window.webpackChunkodd = { push(entry) { oddPushes++; entry[2](() => {}); } };
    const pack = fakeWebpack(managerModules({ needs: '77' }));
    pack.takeOver();
    r.window.webpackChunktwitch_twilight = pack.queue;
    r.run(clientAdsSource);
    let delay;
    for (let i = 0; i < 239; i++) delay = r.tick();
    assert.equal(delay, 10000, 'every 10 s after 240 attempts');
    assert.deepEqual(pack.ran(), []);
    assert.equal(oddPushes, 1);
    // No player on this page (a directory page, say): the miss stays in the detailed journal.
    assert.deepEqual(r.logs, []);
    assert.equal(r.state(), 'gestionnaire introuvable');
    pack.req.m['77'] = (e, t, n) => {};
    assert.equal(r.tick(), 5000);
    assert.equal(pack.req('381494').F.declineReason, 'player_size');
    assert.equal(r.state(), 'refusées');

    // With a player on the page, 2 min without the manager is shown: Twitch probably changed it.
    const withPlayer = clientAdsRealm({ player: true });
    withPlayer.window.webpackChunktwitch_twilight = fakeWebpack(managerModules({ needs: '77' })).queue;
    withPlayer.run(clientAdsSource);
    for (let i = 0; i < 239; i++) withPlayer.tick();
    assert.deepEqual(withPlayer.logs, ['Le gestionnaire de pubs de Twitch reste introuvable : des pubs fixes peuvent passer (la pub à la pause reste bloquée)']);
    withPlayer.tick(); withPlayer.tick();
    assert.equal(withPlayer.logs.length, 1, 'once');
    // A player opened later (after 2 min on a directory page): shown then, once.
    const later = clientAdsRealm();
    later.window.webpackChunktwitch_twilight = fakeWebpack(managerModules({ needs: '77' })).queue;
    later.run(clientAdsSource);
    for (let i = 0; i < 241; i++) later.tick();
    assert.deepEqual(later.logs, []);
    later.page.player = true;
    later.tick(); later.tick();
    assert.equal(later.logs.length, 1);
});

test('client-side ads: opt-out, other origins, frames and a second copy install nothing more', () => {
    for (const options of [{ storage: { matteo12sa_blockDisplayAds: 'false' } }, { href: 'https://player.twitch.tv/?channel=x' }, { framed: true }]) {
        const r = clientAdsRealm(options);
        r.run(clientAdsSource);
        assert.equal(r.window.fetch, r.pageFetch);
        assert.equal(r.timers.length, 0);
    }
    const optedOut = clientAdsRealm({ storage: { matteo12sa_blockDisplayAds: 'false' } });
    optedOut.run(clientAdsSource);
    assert.equal(optedOut.state(), 'désactivé par le réglage');
    const twice = clientAdsRealm();
    twice.run(clientAdsSource);
    const installed = twice.window.fetch;
    twice.run(clientAdsSource);
    assert.equal(twice.window.fetch, installed);
    assert.equal(twice.timers.length, 1);
});
