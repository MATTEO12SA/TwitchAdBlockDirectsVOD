'use strict';
// 40.0.23: the page's own live token, asked so that Twitch opens the stream without an ad. The real fetch hook runs here
// against an imitated Twitch, which records what the page really sends.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { legacySource } = require('./helpers.cjs');

const source = [...legacySource.matchAll(/^    (?:async )?function \w+\([^\n]*\) \{\n[\s\S]*?^    \}$/gm)]
    .map(m => m[0]).join('\n');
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

test('the answer with the title goes first, whatever its place', async () => {
    const p = clicked({ answer: named });
    await p.ask(live());
    await noted();
    for (const name of ['chat', 'panels', 'StreamMetadata', 'badges']) p.other(name);
    await noted();
    p.playing();
    await noted();
    assert.deepEqual(p.got, ['StreamMetadata StreamMetadata']);
    p.run(75);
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
