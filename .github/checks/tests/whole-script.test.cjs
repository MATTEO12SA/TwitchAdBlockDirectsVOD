'use strict';

// What a viewer sees, from the page to the player's worker and back, with the script run whole (whole-script.cjs). Each
// visit takes a tenth of a second for a minute of video. Asked by the history: 40.0.0 froze the live minutes after its
// release with every other check green, because no Node test crossed from the worker to the page.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { visit, USHER } = require('./whole-script.cjs');
const { WEAVER, VOD_WEAVER } = require('./fake-twitch.cjs');

test('only the simulated playlist routes can move the media clock', async () => {
    const v = await visit();
    const fetch = v.page.fetch;
    for (const url of ['https://other.invalid/?next=' + WEAVER, 'https://other.invalid/' + VOD_WEAVER, new URL('/other', WEAVER).href]) {
        v.twitch.state.seq = 12345;
        assert.equal((await fetch(url)).status, 404);
        assert.equal(v.twitch.state.seq, 12345, url);
    }
    for (const url of [WEAVER + 'main-chunked.m3u8', VOD_WEAVER + 'fixture-vod.m3u8']) {
        v.twitch.state.seq = 12345;
        assert.equal((await fetch(url)).status, 200);
        assert.notEqual(v.twitch.state.seq, 12345, url);
    }
});

test('a query parameter cannot turn the main playlist into a backup during a break', async () => {
    const v = await visit();
    v.breakIn(3, 5, true);
    const fetch = v.page.fetch, main = WEAVER + 'main-chunked.m3u8';
    await fetch(main);
    const seq = v.twitch.state.seq;
    await fetch(main + '?hint=/backup-site');
    assert.equal(v.twitch.state.seq, seq);
    await fetch(WEAVER + 'backup-site-chunked.m3u8');
    assert.equal(v.twitch.state.seq, seq);
});

const story = v => '\n' + v.got.map(part => part.n + part.kind[0]).join(' ') + '\nstopped ' + v.stalled + ' ms, reloads ' + JSON.stringify(v.reloads) + '\n' +
    v.lines.filter(line => !line.startsWith('Live table')).join('\n');
const numbers = v => v.got.map(part => part.n);
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const tokens = v => v.asked.filter(ask => ask.url.startsWith('https://gql.twitch.tv/')).map(ask => {
    const { playerType, platform } = JSON.parse(ask.body).variables || {};
    return { who: ask.who, type: playerType, platform, login: ask.headers.authorization || '', headers: ask.headers };
});
// Whatever happens: no ad picture, a player that plays at the end with its sound, and nothing the viewer owns in a
// request sent as an unknown viewer.
function assertWatchable(v) {
    assert.deepEqual(v.got.filter(part => part.kind === 'ad'), [], story(v));
    assert.equal(v.player.playing(), true, story(v));
    assert.equal(v.video.muted, false, 'sound lost' + story(v));
    assert.deepEqual(v.twitch.state.unknown, []);
    for (const ask of v.asked) if (!ask.headers.authorization) assert.doesNotMatch(JSON.stringify(ask), /page-(?:login|device|integrity|session)/, 'the viewer named in an anonymous request');
}
const banner = v => v.page.document.querySelector('.video-player').querySelector('.tas-adblock-overlay')?.text.textContent;

test('a mid-roll as viewers get it, through the script manager: no ad, no stop, no reload, and no one named', async () => {
    const v = await visit({ login: true });
    await v.run(10000);
    v.breakIn(4, 8, false);
    await v.run(10000);
    assert.equal(banner(v), 'Pub bloquée');
    await v.run(40000);
    assertWatchable(v);
    assert.deepEqual(numbers(v), range(1001, 1033), story(v));
    assert.ok(v.got.every(part => part.kind === 'live') && v.stalled === 0 && !v.reloads.length, story(v));
    assert.equal(banner(v), '');
    // The mobile session belongs to the manager from its token to its last list. The page never asks for it.
    const mobile = v.asked.filter(ask => /mobile_feed/.test(ask.url + ask.body));
    assert.ok(mobile.length > 8 && mobile.every(ask => ask.who === 'manager'), JSON.stringify(mobile.map(ask => ask.who)));
});

test('40.0.0: every backup has the ad and the stopped player asks for nothing more. The live comes back: one restart, not two', async () => {
    const v = await visit();
    await v.run(10000);
    v.player.deaf = true;
    v.breakIn(4, 12, true);
    await v.run(34000);
    assert.deepEqual(v.reloads, [], 'restarted into the ad' + story(v));
    // Twitch lists two live segments again at 44 s.
    await v.run(46000);
    assertWatchable(v);
    assert.equal(v.reloads.length, 1, story(v));
    assert.ok(v.reloads[0].full && v.reloads[0].at <= 52000, story(v));
    assert.deepEqual(numbers(v).slice(-20), range(1029, 1048), story(v));
});

test('an HEVC player whose backups are all in the ad moves to AVC, then gets its own format back', async () => {
    const v = await visit({ variant: '-1440p60.', setup: state => { state.enhanced = true; } });
    await v.run(10000);
    v.breakIn(4, 8, true);
    await v.run(50000);
    assertWatchable(v);
    const formats = v.got.map(part => /-1440p60\./.test(part.list) ? 'hevc' : 'avc');
    assert.deepEqual(formats.filter((format, i) => format !== formats[i - 1]), ['hevc', 'avc', 'hevc'], story(v));
    assert.ok(v.got.every((part, i) => part.kind !== 'blank' || formats[i] === 'avc'), 'blank AVC video for an HEVC decoder' + story(v));
    assert.equal(v.reloads.length, 2, story(v));
});

test('a pre-roll: the first list already has the live when one session is clean, and never an ad when none is', async () => {
    for (const [sessionMs, wait] of [[{ mobile_feed: 0 }, 0], [{ autoplay: 0 }, 0], [{}, 14000]]) {
        const v = await visit({ preRoll: { sessionMs } });
        await v.run(40000);
        assertWatchable(v);
        assert.equal(v.got[0].at, wait, story(v));
        assert.ok(v.got.every(part => part.kind === 'live'), story(v));
        if (!wait) assert.ok(!v.reloads.length && v.stalled === 0, story(v));
    }
});

test('Twitch refuses the unknown viewer: the page identity is used for that type only, and remembered', async () => {
    for (const refusal of [403, 'forbidden']) {
        const v = await visit({ setup: state => { state.fail.anonymous = refusal; } });
        await v.signIn();
        v.asked.length = 0;
        await v.run(10000);
        const asked = tokens(v);
        assert.deepEqual(asked.map(t => t.who + ' ' + t.type + ' ' + t.login), ['manager mobile_feed ', 'page mobile_feed ', 'page mobile_feed OAuth page-login',
            'page site ', 'page site OAuth page-login']);
        const { headers } = asked.at(-1);
        assert.deepEqual([headers['x-device-id'], headers['client-integrity'], headers['client-session-id'], headers['client-version']],
            ['page-device', 'page-integrity', 'page-session', 'page-version']);
        v.breakIn(4, 8, false);
        await v.run(50000);
        assertWatchable(v);
        assert.ok(v.stalled === 0 && !v.reloads.length, story(v));
        assert.deepEqual(tokens(v).slice(5).map(t => t.who + ' ' + t.type + ' ' + t.login), ['manager mobile_feed ', 'page mobile_feed OAuth page-login']);
    }
});

test('Twitch\'s video worker reports an error: a playing picture is left alone, a stopped one is replaced, but not offline', async () => {
    for (const state of ['playing', 'stopped', 'offline']) {
        const v = await visit();
        const fail = () => v.worker.dispatchEvent(Object.assign(new Event('error'), { message: 'RuntimeError: index out of bounds' }));
        await v.run(10000);
        if (state !== 'playing') Object.assign(v.player, { end: v.player.time, asking: false });
        v.page.navigator.onLine = state !== 'offline';
        fail();
        await v.run(20000);
        if (state === 'offline') {
            assert.deepEqual(v.reloads, []);
            v.page.navigator.onLine = true;
            fail();
            await v.run(20000);
        }
        assertWatchable(v);
        assert.deepEqual(v.reloads.map(reload => reload.full), state === 'playing' ? [] : [true], state + story(v));
    }
});

test('after a break the sound goes on with a frozen picture: a pause and play, then one reload. Nothing in a hidden tab', async () => {
    for (const hidden of [false, true]) {
        const v = await visit();
        await v.run(10000);
        v.breakIn(4, 6, false);
        await v.run(20000);
        Object.assign(v.player, { frozen: true, hidden });
        await v.run(30000);
        assertWatchable(v);
        assert.equal(v.reloads.length, hidden ? 0 : 1, story(v));
    }
});

// 40.1.0: hls.js, Twitch's second player, reads its playlists from the page. Turned on by hand on the real site, it showed
// the ad under 40.0.27. Twitch sends its switches in one object that a script of the page writes in window.__eppoConfig.
test('Twitch turns on another player: its two switches stay off, and nothing else in that object changes', async () => {
    const flag = (value, more) => ({ key: 'x', enabled: true, variationType: 'STRING', allocations: [{ key: 'a', splits: [{ variationKey: value, shards: [] }] }], ...more });
    const config = value => ({ createdAt: 'x', environment: { name: 'Production' }, flags: { hlsjs_playback_adapter: flag(value), 'web-ivs-playback': flag(value === 'control' ? 'false' : 'true'), 'pause-ads-trigger': flag('treatment') } });
    const line = /^Nouveau lecteur de Twitch laissé éteint \((?:hlsjs_playback_adapter|web-ivs-playback)\)/;
    for (const [value, lines] of [['treatment', 2], ['control', 0]]) {
        const v = await visit(), sent = config(value), before = structuredClone(sent);
        v.page.__eppoConfig = sent;
        assert.equal(v.page.__eppoConfig, sent, 'the page reads another object');
        before.flags.hlsjs_playback_adapter.enabled = before.flags['web-ivs-playback'].enabled = false;
        assert.deepEqual(sent, before);
        assert.equal(v.lines.filter(text => line.test(text)).length, lines, v.lines.join('\n'));
        // The file of today has no hls.js switch. A page can also send nothing, or an object that cannot be changed.
        for (const odd of [{ flags: {} }, {}, null, undefined, Object.freeze({ flags: Object.freeze({ hlsjs_playback_adapter: Object.freeze(flag('treatment')) }) })]) {
            v.page.__eppoConfig = odd;
            assert.equal(v.page.__eppoConfig, odd);
        }
        await v.run(6000);
        assertWatchable(v);
    }
    // The object already there when a script manager runs the script late.
    const late = config('treatment');
    const early = await visit({ page: { __eppoConfig: late } });
    assert.deepEqual([late.flags.hlsjs_playback_adapter.enabled, late.flags['web-ivs-playback'].enabled, late.flags['pause-ads-trigger'].enabled], [false, false, true]);
    assert.equal(early.page.__eppoConfig, late);
    const free = await visit({ storage: { matteo12sa_usualPlayer: 'false' } }), untouched = config('treatment');
    free.page.__eppoConfig = untouched;
    assert.deepEqual(untouched, config('treatment'), 'the setting switched off');
});

test('the engine knows at each start if a quality is saved, then which one Twitch asks for', async () => {
    for (const [saved, expected] of [[null, false], ['{"default":"auto"}', false], ['{"default":"1440p60"}', true], ['{', true]]) {
        const v = await visit({ storage: saved ? { 'video-quality': saved } : {} });
        v.core.worker.postMessage({ funcName: 'load' });
        await v.run(50);
        assert.equal(v.option('hookWorkerFetch.quality'), expected, saved);
        v.core.worker.postMessage({ funcName: 'setQuality', args: [{ name: '720p60', bitrate: 3322199 }, false] });
        await v.run(50);
        assert.equal(v.option('hookWorkerFetch.quality'), 3322199);
    }
});

test('the engine gave a complete segment first: the page skips to the start of the next one', async () => {
    const v = await visit();
    await v.run(3000);
    Object.assign(v.player, { time: 0.1, end: 4 });
    v.video.clientWidth = 900;
    v.moves = [];
    v.core.worker.dispatchEvent(Object.assign(new Event('message'), { data: { key: 'WholeStart', length: 2 } }));
    v.page.document.dispatchEvent(Object.defineProperty(new Event('playing'), 'target', { value: v.video }));
    await v.run(400);
    assert.equal(v.moves.length, 1);
    assert.ok(Math.abs(v.moves[0] - 1.9) < 0.15, String(v.moves));
});

test('each switch reaches the worker, and changes nothing else', async () => {
    const options = ['RemoveClientAdSlotMarkers', 'KeepBackupSessions', 'WholeStart', 'UntrackedReload', 'StripVodAds', 'NativeAdEnd', 'BackupAsOwnViewer', 'AccountBackup',
        'OpeningArchive', 'BreakArchive', 'MobileManager', 'FullQualityFirst', 'PreferLowQualityBackup', 'WarmBackupTypes', 'BackupPlayerTypes', 'ForceAccessTokenPlayerType'];
    const read = async storage => {
        const v = await visit({ storage });
        return Object.fromEntries(options.map(name => [name, JSON.stringify(v.option(name))]));
    };
    const usual = await read({});
    assert.deepEqual(usual, { ...Object.fromEntries(options.map(name => [name, 'true'])), WarmBackupTypes: '["mobile_feed","site"]',
        BackupPlayerTypes: '["mobile_feed","site","popout","mobile_web","embed"]', ForceAccessTokenPlayerType: '"popout"' });
    for (const [key, changed] of Object.entries({
        matteo12sa_blockShrinkAds: { RemoveClientAdSlotMarkers: 'false' }, matteo12sa_keepBackupSessions: { KeepBackupSessions: 'false' },
        matteo12sa_wholeStart: { WholeStart: 'false' }, lowLatencyModeEnabled: { WholeStart: 'false' },
        matteo12sa_untrackedReload: { UntrackedReload: 'false' }, matteo12sa_stripVodAds: { StripVodAds: 'false' }, matteo12sa_nativeAdEnd: { NativeAdEnd: 'false' },
        matteo12sa_accountBackup: { AccountBackup: 'false' }, matteo12sa_archiveStart: { OpeningArchive: 'false' }, matteo12sa_archiveMidroll: { BreakArchive: 'false' },
        matteo12sa_fullQualityFirst: { FullQualityFirst: 'false' }, twitchAdSolutions_preferLowQualityBackup: { PreferLowQualityBackup: 'false' },
        matteo12sa_warmBackups: { WarmBackupTypes: '[]' },
        matteo12sa_mobileFeedBackup: { WarmBackupTypes: '["site"]', BackupPlayerTypes: '["site","popout","mobile_web","embed"]' },
        matteo12sa_backupAsOwnViewer: { BackupAsOwnViewer: 'false', OpeningArchive: 'false', BreakArchive: 'false', MobileManager: 'false' }
    })) assert.deepEqual(await read({ [key]: 'false' }), { ...usual, ...changed }, key);
});
