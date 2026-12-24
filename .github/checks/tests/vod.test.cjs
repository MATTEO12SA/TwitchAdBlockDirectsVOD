'use strict';

// VOD module: Twitch's VAST pre-roll and mid-roll request for archives and highlights gets an empty answer.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { vodSource, addonSource, makeAdUrl, isMutant } = require('./helpers.cjs');
function realm(href = 'https://www.twitch.tv/videos/123456789', framed = false) {
    const calls = [];
    function Xhr() {}
    Xhr.prototype.open = function (...args) { calls.push({ receiver: this, args }); };
    const nativeOpen = Xhr.prototype.open;
    const window = { location: new URL(href) };
    window.self = window;
    window.top = framed ? {} : window;
    const logs = [];
    const context = vm.createContext({ window, URL, XMLHttpRequest: Xhr, console: { log: (...args) => logs.push(args) } });
    return { context, window, Xhr, calls, logs, nativeOpen, run: code => vm.runInContext(code, context) };
}

test('VOD module differs from the tested add-on only by its documented changes', { skip: isMutant && 'copie cassée exprès' }, () => {
    const guard = "    const window = typeof unsafeWindow === 'undefined' ? globalThis.window : unsafeWindow;\n" +
        "    const XMLHttpRequest = window.XMLHttpRequest || globalThis.XMLHttpRequest;\n" +
        "    const URL = window.URL || globalThis.URL;\n" +
        "    // Keep the scope of the validated companion's @match rules.\n" +
        "    if (window.location.origin !== 'https://www.twitch.tv' && window.location.origin !== 'https://twitch.tv') return;\n\n";
    assert.ok(vodSource.includes(guard));
    // Each pair is [add-on text, module text]; every one must apply exactly once.
    const changes = [
        // 39.2.2: a blocked top getter must leave the page alone.
        ['    if (window.top !== window.self) return;', '    try { if (window.top !== window.self) return; } catch { return; }'],
        // 37.0.7: mid-roll placement.
        ["params.get('bp') !== 'preroll'", "!['preroll', 'midroll'].includes(params.get('bp'))"],
        // 37.0.8: the request must name the displayed Twitch page instead of a /videos/<id> page.
        ["    function getVodId(url) {\n",
            "    // Twitch page hosting the player: a VOD page, or a channel page replaying a VOD.\n" +
            "    function getTwitchPagePath(url) {\n"],
        ["        return url.pathname.match(/^\\/videos\\/(\\d+)\\/?$/)?.[1] ?? null;\n",
            "        return url.pathname.replace(/\\/$/, '') || '/';\n"],
        ["            const vodId = getVodId(page);\n            if (!vodId) return false;\n",
            "            const pagePath = getTwitchPagePath(page);\n            if (!pagePath) return false;\n"],
        ["            if (getVodId(new URL(params.get('u'))) !== vodId) return false;\n",
            "            if (getTwitchPagePath(new URL(params.get('u'))) !== pagePath) return false;\n"],
        // 37.0.8: highlights carry the same request with another content type.
        // Then uploaded videos and premieres: Twitch's page writes the video's type there as it is.
        ["                details?.v === 'ARCHIVE' && Array.isArray(slots)",
            "                // Twitch puts the video's own type here, unfiltered: every kind of recording asks for the same ad.\n" +
            "                ['ARCHIVE', 'HIGHLIGHT', 'UPLOAD', 'PREMIERE_UPLOAD', 'PAST_PREMIERE'].includes(details?.v) &&\n                Array.isArray(slots)"],
        // 38.0.3: one tagged console line per blocked request. The interception itself is untouched.
        ["    const originalOpen = XMLHttpRequest.prototype.open;\n",
            "    // One console line per blocked request, with the same tag as the live engine.\n" +
            "    let blockedRequests = 0;\n" +
            "    function reportBlocked(url) {\n" +
            "        try {\n" +
            "            const placement = new URL(url, window.location.href).searchParams.get('bp') === 'midroll' ? 'mid-roll' : 'pré-roll';\n" +
            "            console.log('%cTAB40 · MATTEO12SA%c %s', 'background:#9146FF;color:#fff;font-weight:bold;padding:1px 6px;border-radius:3px',\n" +
            "                'color:#22a06b', 'Pub VOD bloquée (' + placement + '), demande n° ' + (++blockedRequests));\n" +
            "        } catch {}\n" +
            "    }\n\n" +
            "    const originalOpen = XMLHttpRequest.prototype.open;\n"],
        ["        args[1] = noAdUrl;\n", "        args[1] = noAdUrl;\n        reportBlocked(url);\n"]
    ];
    let expected = addonSource;
    for (const [original, candidate] of changes) {
        assert.equal(expected.split(original).length, 2, 'add-on text must occur once: ' + original);
        expected = expected.replace(original, () => candidate);
        assert.equal(vodSource.split(candidate).length, 2, 'module text must occur once: ' + candidate);
    }
    assert.equal(vodSource.replace(guard, '').trim(), expected.trim());
});

test('with a privileged userscript, intercept the page XHR, not the manager XHR', () => {
    const r = realm();
    class PageURL extends URL {}
    class PageXHR { open(...args) { this.args = args; } }
    r.context.unsafeWindow = Object.assign(r.window,{XMLHttpRequest:PageXHR,URL:PageURL});
    r.run(vodSource);
    const page = new PageXHR();
    page.open('GET',new PageURL(makeAdUrl()));
    assert.match(page.args[1],/^data:application\/xml/);
    assert.equal(r.Xhr.prototype.open,r.nativeOpen);
});

for (const placement of ['preroll', 'midroll']) {
test(`matched ${placement} becomes an empty VAST, while this and open arguments are preserved`, () => {
    const r = realm(); r.run(vodSource);
    const xhr = new r.Xhr();
    xhr.open('GET', makeAdUrl({ bp: placement }), false, 'fictional-user', 'fictional-password');
    const call = r.calls[0];
    assert.equal(call.receiver, xhr);
    assert.equal(call.args[0], 'GET');
    assert.deepEqual(call.args.slice(2), [false, 'fictional-user', 'fictional-password']);
    const local = new URL(call.args[1]);
    assert.equal(local.protocol, 'data:');
    assert.equal(decodeURIComponent(call.args[1].split(',')[1]), '<VAST version="3.0"></VAST>');
});
}

const passthroughCases = [
    ['POST', 'POST', makeAdUrl()],
    ['another domain', 'GET', makeAdUrl().replace('edge.ads.twitch.tv', 'other.example')],
    ['HTTP', 'GET', makeAdUrl().replace('https:', 'http:')],
    ['other endpoint', 'GET', makeAdUrl().replace('/2018-01-01/3p/ads?', '/ads?')],
    ['credentials in URL', 'GET', makeAdUrl().replace('https://', 'https://fictional:password@')],
    ['another format', 'GET', makeAdUrl({ rt: 'json' })],
    ['unsupported placement', 'GET', makeAdUrl({ bp: 'postroll' })],
    ['unknown placement', 'GET', makeAdUrl({ bp: 'unknown' })],
    ['missing placement', 'GET', makeAdUrl().replace('bp=preroll&', '')],
    ['duplicate placement', 'GET', makeAdUrl() + '&bp=midroll'],
    ['other publisher', 'GET', makeAdUrl({ pbid: 'other' })],
    ['another VOD', 'GET', makeAdUrl({ u: 'https://www.twitch.tv/videos/987654321' })],
    ['live playback URL', 'GET', makeAdUrl({ u: 'https://www.twitch.tv/fixture_channel' })],
    ['foreign page URL', 'GET', makeAdUrl({ u: 'https://other.example/videos/123456789' })],
    ['invalid page URL', 'GET', makeAdUrl({ u: 'invalid' })],
    ['live content', 'GET', makeAdUrl({ pj: JSON.stringify({ delivery_type: 'csai', adunit: 'web_csai', v: 'LIVE' }) })],
    ['unvalidated content type', 'GET', makeAdUrl({ pj: JSON.stringify({ delivery_type: 'csai', adunit: 'web_csai', v: 'WATCH_PARTY' }) })],
    ['missing content type', 'GET', makeAdUrl({ pj: JSON.stringify({ delivery_type: 'csai', adunit: 'web_csai' }) })],
    ['unknown insertion type', 'GET', makeAdUrl({ pj: JSON.stringify({ delivery_type: 'unknown', adunit: 'web_csai', v: 'ARCHIVE' }) })],
    ['malformed JSON', 'GET', makeAdUrl({ pj: '{' })],
    ['missing JSON object', 'GET', makeAdUrl({ pj: 'null' })],
    ['oversized metadata', 'GET', makeAdUrl({ pj: ' '.repeat(8193) })],
    ['banner slot', 'GET', makeAdUrl({ slots: JSON.stringify([{ id: 'homepage', mt: 'd' }]) })],
    ['multiple slots', 'GET', makeAdUrl({ slots: JSON.stringify([{ id: 'twitch-player-ui', mt: 'v' }, { id: 'other', mt: 'v' }]) })],
    ['malformed slots', 'GET', makeAdUrl({ slots: '[' })],
    ['duplicate field', 'GET', makeAdUrl() + '&rt=json'],
    ['missing field', 'GET', makeAdUrl().replace('pbid=twitch&', '')]
];
// The placement is one value among the others: these cases run once, with a pre-roll (mid-roll acceptance is above).
for (const [name, method, url] of passthroughCases) {
    test(`leaves ${name} untouched`, () => {
        const r = realm(); r.run(vodSource);
        const xhr = new r.Xhr(); xhr.open(method, url);
        assert.equal(r.calls[0].receiver, xhr);
        assert.deepEqual(r.calls[0].args, [method, url]);
    });
}

for (const href of ['https://www.twitch.tv/fixture_channel', 'https://www.twitch.tv/', 'https://www.twitch.tv/videos/987654321']) {
    test(`does not intercept the captured VOD request on ${new URL(href).pathname}`, () => {
        const r = realm(href); r.run(vodSource);
        new r.Xhr().open('GET', makeAdUrl());
        assert.equal(r.calls[0].args[1], makeAdUrl());
    });
}

// 38.0.3: console output.
test('a blocked VOD request prints one tagged line, an untouched request prints nothing', () => {
    const r = realm(); r.run(vodSource);
    new r.Xhr().open('GET', makeAdUrl({ rt: 'json' }));
    assert.equal(r.logs.length, 0);
    new r.Xhr().open('GET', makeAdUrl());
    new r.Xhr().open('GET', makeAdUrl({ bp: 'midroll' }));
    assert.deepEqual(r.logs.map(args => [args[0], args[3]]), [
        ['%cTAB40 · MATTEO12SA%c %s', 'Pub VOD bloquée (pré-roll), demande n° 1'],
        ['%cTAB40 · MATTEO12SA%c %s', 'Pub VOD bloquée (mid-roll), demande n° 2']
    ]);
});

test('a console that cannot log never prevents the VOD interception', () => {
    const r = realm();
    r.context.console = { log() { throw new Error('console unavailable'); } };
    r.run(vodSource);
    new r.Xhr().open('GET', makeAdUrl());
    assert.ok(r.calls[0].args[1].startsWith('data:'));
});

// 37.0.8: shapes observed on Twitch on 12 November 2026 that 37.0.7 let through.
const channelPage = 'https://www.twitch.tv/fixture_channel';
const withContent = v => JSON.stringify({ delivery_type: 'csai', adunit: 'web_csai', v });
for (const placement of ['preroll', 'midroll']) {
    for (const content of ['HIGHLIGHT', 'UPLOAD', 'PREMIERE_UPLOAD', 'PAST_PREMIERE']) {
        test(`${placement}: ${content} is handled like an archive`, () => {
            const r = realm(); r.run(vodSource);
            new r.Xhr().open('GET', makeAdUrl({ bp: placement, pj: withContent(content) }));
            assert.ok(r.calls[0].args[1].startsWith('data:'));
        });
    }

    for (const content of ['ARCHIVE', 'HIGHLIGHT']) {
        test(`${placement}: ${content} replayed on a channel page is handled`, () => {
            const r = realm(channelPage); r.run(vodSource);
            new r.Xhr().open('GET', makeAdUrl({ bp: placement, u: channelPage, pj: withContent(content) }));
            assert.ok(r.calls[0].args[1].startsWith('data:'));
        });
    }

    test(`${placement}: live content on a channel page is left untouched`, () => {
        const r = realm(channelPage); r.run(vodSource);
        const url = makeAdUrl({ bp: placement, u: channelPage, pj: withContent('LIVE') });
        new r.Xhr().open('GET', url);
        assert.equal(r.calls[0].args[1], url);
    });

    test(`${placement}: a request naming another channel page is left untouched`, () => {
        const r = realm(channelPage); r.run(vodSource);
        const url = makeAdUrl({ bp: placement, u: 'https://www.twitch.tv/another_channel' });
        new r.Xhr().open('GET', url);
        assert.equal(r.calls[0].args[1], url);
    });
}

test('page and request may differ by a trailing slash, a query string or the www prefix', () => {
    const r = realm('https://www.twitch.tv/videos/123456789/?filter=archives&sort=time'); r.run(vodSource);
    new r.Xhr().open('GET', makeAdUrl({ u: 'https://twitch.tv/videos/123456789?t=1h' }));
    assert.ok(r.calls[0].args[1].startsWith('data:'));
});

for (const href of ['http://www.twitch.tv/videos/123456789', 'https://clips.twitch.tv/videos/123456789', 'https://player.twitch.tv/videos/123456789']) {
    test(`does not install VOD hooks at ${new URL(href).origin}`, () => {
        const r = realm(href); r.run(vodSource);
        assert.equal(r.Xhr.prototype.open, r.nativeOpen);
    });
}

test('does not install VOD hooks in an iframe', () => {
    const r = realm(undefined, true); r.run(vodSource);
    assert.equal(r.Xhr.prototype.open, r.nativeOpen);
});

for (const placement of ['preroll', 'midroll']) {
test(`${placement}: SPA navigation reads the current VOD on each call`, () => {
    const r = realm(); r.run(vodSource);
    const url = makeAdUrl({ bp: placement });
    const xhr = new r.Xhr(); xhr.open('GET', url);
    r.window.location = new URL('https://www.twitch.tv/fixture_channel');
    xhr.open('GET', url);
    r.window.location = new URL('https://www.twitch.tv/videos/123456789');
    xhr.open('GET', url);
    assert.deepEqual(r.calls.map(c => c.args[1].startsWith('data:')), [true, false, true]);
});
}

test('legacy companion loaded first still owns the guard and must be disabled for mid-roll support', () => {
    const r = realm(); r.run(addonSource); r.run(vodSource);
    const url = makeAdUrl({ bp: 'midroll' });
    new r.Xhr().open('GET', url);
    assert.equal(r.calls[0].args[1], url);
});

test('candidate loaded first keeps mid-roll support when the legacy companion starts later', () => {
    const r = realm(); r.run(vodSource); r.run(addonSource);
    new r.Xhr().open('GET', makeAdUrl({ bp: 'midroll' }));
    assert.ok(r.calls[0].args[1].startsWith('data:'));
});

test('the VOD module alone leaves page fetch untouched (pause ads belong to the client-side ads module)', () => {
    const r = realm();
    const fetch = () => {};
    r.window.fetch = fetch;
    r.run(vodSource);
    assert.equal(r.window.fetch, fetch);
});

for (const [label, first, second] of [
    ['old add-on then integrated module', addonSource, vodSource],
    ['integrated module then old add-on', vodSource, addonSource],
    ['integrated module twice', vodSource, vodSource]
]) {
    test(`only one XHR wrapper with ${label}`, () => {
        const r = realm(); r.run(first);
        const installed = r.Xhr.prototype.open;
        r.run(second);
        assert.equal(r.Xhr.prototype.open, installed);
        new r.Xhr().open('GET', makeAdUrl());
        assert.equal(r.calls.length, 1);
        assert.ok(r.calls[0].args[1].startsWith('data:'));
    });
}

test('pass-through preserves native arity and unusual arguments', () => {
    const r = realm(); r.run(vodSource);
    new r.Xhr().open('GET');
    assert.deepEqual(r.calls[0].args, ['GET']);
    const unusual = { toString() { throw new Error('should be left to native XHR'); } };
    new r.Xhr().open('GET', unusual);
    assert.equal(r.calls[1].args[1], unusual);
});
