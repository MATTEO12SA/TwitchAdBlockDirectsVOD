'use strict';

// 38.5.0, "zero 360p": since December 2026 Twitch decides the ad when a session is created, for the viewer who asks. A
// backup asked with the page's identity got that viewer's ad on every full-quality type, and the break went to the 360p
// backup. End to end in a real browser against the fake Twitch (fake-twitch.cjs), worker side:
// - the backup tokens are asked as a viewer of their own, each backup master a playback session of its own (the idea of
//   scamorza/TwitchAdBlock 2.3.0, MIT licence), and with the page's identity again when Twitch refuses that;
// - mobile_feed, asked as the Android app, comes first;
// - the backups are opened ahead outside a break, never read before it (scamorza's rule: Twitch stitches a break into
//   the sessions it serves), and dropped at its end;
// - the 360p backup stays behind full quality, so the player leaves 360p on the first poll a full-quality type is clean.
// Each test that names what 38.4.0 did failed on 38.4.0; each switch brings 38.4.0 back.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { source: script, loadChromium, testBrowsers } = require('./helpers.cjs');
const { USHER, openFakeTwitch, segments, allLive } = require('./fake-twitch.cjs');
const chromium = loadChromium();

// The page's identity, as Twitch's own GraphQL requests carry it: the script reads it from them.
const PAGE = { 'Client-ID': 'fixture', Authorization: 'OAuth fixture-viewer', 'Client-Integrity': 'fixture-integrity', 'Client-Session-Id': 'fixture-session',
    'X-Device-Id': 'fixturepagedevice', 'Client-Version': 'fixture-version' };
const showIdentity = fake => fake.page.evaluate(headers => fetch('https://gql.twitch.tv/gql', { method: 'POST', headers,
    body: JSON.stringify({ operationName: 'FixtureQuery', variables: {} }) }).catch(() => {}), PAGE);
// The backup access-token requests (the page's own GraphQL request has no player type), with their platform and headers.
const backupTokens = state => state.gql.map((type, i) => ({ type, platform: state.gqlPlatforms[i], headers: state.gqlHeaders[i] })).filter(r => r.type);
const FULL_QUALITY = ['mobile_feed', 'site', 'popout', 'mobile_web', 'embed'];
// 40.0.0: the backup type the engine gives the player, as it tells the page (the table's window mixes the streams, so no
// served body equals what the player gets).
const activeType = async fake => (await fake.messages(0)).filter(m => m.key === 'UpdateAdBlockBanner' && m.activeBackupPlayerType).at(-1)?.activeBackupPlayerType;
// Polls like the player (at most ms) until the engine gives a backup's live video and names the type it uses. The table
// answers each poll at once and reads the backups on its own, so the first poll of a break may still hold blank video.
async function backupGiven(fake, ms = 6000) {
    const end = Date.now() + ms;
    let got, type;
    do {
        got = await fake.poll();
        type = await activeType(fake);
        if (type && segments(got.text || '').at(-1)?.includes('/live-')) return { got, type };
        await fake.pause(300);
    } while (Date.now() < end);
    assert.fail('no backup live video: ' + type + '\n' + got?.text + '\n' + fake.consoleLines.join('\n'));
}
// The engine's line once the backups are opened ahead (the table says it never reads their playlists).
const kept = list => new RegExp('Backups kept ready(?: \\([^)]*\\))?: ' + list + '$');
// The backup media playlists the fake has served so far (a master alone is not a read).
const backupReads = state => Object.keys(state.served).filter(url => url.includes('/backup-'));

// Polls like the player until a console line written after `from` matches (the checks outside a break run on a poll).
async function pollUntilLine(fake, pattern, from, ms = 6000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (fake.consoleLines.slice(from).some(l => pattern.test(l))) return;
        await fake.poll();
        await fake.pause(150);
    }
    assert.fail('console line ' + pattern + ' expected; console since then:\n' + fake.consoleLines.slice(from).join('\n'));
}

for (const [name, executablePath] of testBrowsers({ firstOnly: true })) {
    test(`${name}: zero 360p (38.5.0)`, { timeout: 300000 }, async t => {
        const browser = await chromium.launch({ executablePath, headless: true });
        t.after(() => browser.close());
        // The page shows its identity, then the player polls once; unless warm is false, the backups opened ahead at that
        // poll are ready before the test goes on (a script without them waits 3 s for nothing: the tests check what they
        // need). setup: changes to the fake before that first poll.
        const open = async ({ storage = {}, setup = null, warm = true } = {}) => {
            const fake = await openFakeTwitch(browser, script, { storage: { matteo12sa_debug: '1', ...storage } });
            await showIdentity(fake);
            if (setup) setup(fake.twitch.state);
            assert.equal((await fake.poll()).key, 'fixture-playlist');
            // 39.6.0: the backups are opened ahead from a poll 1.8 s after the first (the first requests are the player's).
            if (warm) {
                await fake.pause(1900);
                assert.equal((await fake.poll()).key, 'fixture-playlist');
                await fake.waitForLine(/Backups kept ready(?: \([^)]*\))?: /, 3000);
            }
            return fake;
        };

        await t.test('backup tokens are asked as a viewer of its own, mobile_feed first as the Android app, each backup master a playback session of its own', async () => {
            const fake = await open();
            try {
                const state = fake.twitch.state;
                state.backupAds = true;
                state.backupAdsTypes = ['site', 'popout', 'mobile_web', 'embed'];
                state.mainAds = true;
                const { type } = await backupGiven(fake);
                assert.equal(type, 'mobile_feed', 'full quality, from mobile_feed');
                await fake.expectLine(/^Pub bloquée(?: \([^)]+\))?, flux de secours : mobile_feed en \d+p$/);
                const tokens = backupTokens(state);
                assert.equal(tokens[0]?.type, 'mobile_feed', 'mobile_feed asked first: ' + tokens.map(r => r.type).join());
                for (const { type, platform, headers } of tokens) {
                    for (const header of ['authorization', 'client-integrity', 'client-session-id']) {
                        assert.equal(headers[header], undefined, type + ': no ' + header + ' of the page');
                    }
                    assert.ok(/^[a-z0-9]{32}$/.test(headers['x-device-id']), type + ': a device ID of its own: ' + headers['x-device-id']);
                    assert.equal(headers['client-version'], PAGE['Client-Version'], type + ': the client version');
                    assert.equal(platform, type === 'mobile_feed' || type === 'autoplay' ? 'android' : 'web', type + ' asked as ' + platform);
                }
                assert.equal(new Set(tokens.map(r => r.headers['x-device-id'])).size, 1, 'one device ID for every backup');
                const masters = state.usher.filter(u => u.backup);
                assert.ok(masters.length > 0, 'backup masters were asked');
                for (const u of masters) {
                    assert.ok(/^[0-9a-f]{32}$/.test(u.session) && u.session !== 'fixturepagesession', 'a playback session of its own: ' + u.session);
                    assert.ok(u.p && u.p !== '4242', 'a p of its own: ' + u.p);
                }
                assert.equal(new Set(masters.map(u => u.session)).size, masters.length, 'each backup master its own session');
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        for (const refusal of [403, 'forbidden']) {
            const what = refusal === 'forbidden' ? 'a token that may not watch (a stream for subscribers only)' : 'HTTP ' + refusal;
            await t.test(`a backup token refused to a viewer of its own (${what}) is asked again with the page's identity, for that type`, async () => {
                const fake = await open({ setup: state => { state.fail.anonymous = refusal; } });
                try {
                    const state = fake.twitch.state;
                    state.mainAds = true;
                    const during = await fake.poll();
                    assert.ok(allLive(during.text), 'a clean backup reaches the player:\n' + during.text);
                    await fake.expectLine(/Backup token \(mobile_feed\) refused to a viewer of its own/);
                    // Each type: asked as a viewer of its own once, then with the page's identity.
                    const tokens = backupTokens(state);
                    for (const type of new Set(tokens.map(r => r.type))) {
                        const auths = tokens.filter(r => r.type === type).map(r => r.headers['authorization'] || '');
                        assert.equal(auths[0], '', type + ': asked as a viewer of its own first');
                        assert.ok(auths.slice(1).length > 0 && auths.slice(1).every(a => a === PAGE.Authorization), type + ' then with the page\'s identity: ' + auths.join(', '));
                    }
                    assert.deepEqual(fake.pageErrors, []);
                } finally { await fake.close(); }
            });
        }

        await t.test('switched off (matteo12sa_backupAsOwnViewer = false): the page\'s identity and playback session, as in 38.4.0', async () => {
            const fake = await open({ storage: { matteo12sa_backupAsOwnViewer: 'false' } });
            try {
                const state = fake.twitch.state;
                state.mainAds = true;
                assert.ok(allLive((await fake.poll()).text), 'a clean backup reaches the player');
                const tokens = backupTokens(state);
                assert.ok(tokens.length > 0 && tokens.every(r => r.headers['authorization'] === PAGE.Authorization && r.headers['x-device-id'] === PAGE['X-Device-Id']),
                    'with the page\'s identity: ' + tokens.map(r => r.type + ' ' + r.headers['authorization']).join(', '));
                const masters = state.usher.filter(u => u.backup);
                assert.ok(masters.length > 0 && masters.every(u => u.session === 'fixturepagesession' && u.p === '4242'), 'the page\'s session: ' + masters.map(u => u.session).join(', '));
            } finally { await fake.close(); }
        });

        await t.test('switched off (matteo12sa_mobileFeedBackup = false): mobile_feed is never asked, and with every web type carrying the ad the break goes to 360p', async () => {
            const fake = await open({ storage: { matteo12sa_mobileFeedBackup: 'false' } });
            try {
                const state = fake.twitch.state;
                state.backupAds = true;
                state.backupAdsTypes = ['site', 'popout', 'mobile_web', 'embed'];
                state.mainAds = true;
                const { type } = await backupGiven(fake);
                assert.equal(type, 'autoplay');
                assert.ok(!state.gql.includes('mobile_feed'), 'asked: ' + backupTokens(state).map(r => r.type).join());
            } finally { await fake.close(); }
        });

        await t.test('a confirmed ad-supported channel starts only the mobile master before its first playlist', async () => {
            const fake = await openFakeTwitch(browser, script, { storage: { matteo12sa_debug: '1' } });
            try {
                const state = fake.twitch.state;
                const usher = new URL(USHER);
                usher.searchParams.set('token', JSON.stringify({ hide_ads: false, show_ads: true }));
                await fake.useMaster(usher.href);
                await fake.fetchText(usher.href);
                for (let i=0; i<20 && !backupTokens(state).length; i++) await fake.pause(50);
                assert.deepEqual(backupTokens(state).map(r=>r.type), ['mobile_feed']);
                assert.deepEqual(backupReads(state), []);
                state.openingAd = state.mainAds = true;
                const first = await fake.poll();
                assert.match(first.text, /\/live-/);
                assert.doesNotMatch(first.text, /\/ad-/);
                assert.equal(backupTokens(state).filter(r=>r.type==='mobile_feed').length,1);
                assert.deepEqual(fake.pageErrors,[]);
            } finally { await fake.close(); }
        });

        await t.test('backups opened ahead: mobile_feed and site are opened before the break and never read before it; the break finds its backup without a new token', async () => {
            const fake = await open();
            try {
                const state = fake.twitch.state;
                await fake.expectLine(kept('mobile_feed opened; site opened'));
                assert.deepEqual(backupTokens(state).map(r => r.type), ['mobile_feed', 'site']);
                for (let i = 0; i < 3; i++) {
                    await fake.pause(250);
                    await fake.poll();
                }
                assert.deepEqual(backupReads(state), [], 'no backup playlist read before the break');
                const tokensBefore = state.gql.length;
                state.mainAds = true;
                const { type } = await backupGiven(fake);
                assert.equal(type, 'mobile_feed');
                assert.equal(state.gql.length, tokensBefore, 'no new token: ' + state.gql.slice(tokensBefore).join());
                await fake.expectLine(/backup mobile_feed at \S+ \(session kept ready/);
            } finally { await fake.close(); }
        });

        await t.test('a backup opened ahead is opened again after 8 min; the end of a break drops the backups it may have read, and new ones are opened ahead', async () => {
            const fake = await open();
            try {
                const state = fake.twitch.state;
                const tokensOf = type => state.gql.filter(asked => asked === type).length;
                const feeds = tokensOf('mobile_feed');
                const sites = tokensOf('site');
                await fake.inWorker(() => {
                    WarmBackupCheckMs = 200;
                    for (const info of Object.values(StreamInfos)) info.BackupSessionStartedAt.site -= 9 * 60 * 1000;
                });
                let from = fake.consoleLines.length;
                await pollUntilLine(fake, kept('site opened'), from);
                assert.equal(tokensOf('site'), sites + 1, 'a new token for site');
                assert.equal(tokensOf('mobile_feed'), feeds, 'mobile_feed kept');
                assert.deepEqual(backupReads(state), [], 'never read before the break');

                state.mainAds = true;
                const { type } = await backupGiven(fake);
                assert.equal(type, 'mobile_feed');
                assert.equal(tokensOf('mobile_feed'), feeds, 'the break found mobile_feed opened ahead');
                state.mainAds = false;
                from = fake.consoleLines.length;
                assert.notEqual(await fake.pollUntilBreakEnds(), null, 'the break ends');
                // 40.0.0: the table drops the sessions the break read (mobile_feed); site, never read, is kept.
                await pollUntilLine(fake, kept('mobile_feed opened'), from);
                assert.equal(tokensOf('mobile_feed'), feeds + 1, 'a new mobile_feed session after the break');
                assert.equal(tokensOf('site'), sites + 1, 'site, never read in the break, is kept');
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('no backup opened ahead when Twitch\'s token says this viewer gets no ad (Turbo, subscription); the break still finds one', async () => {
            const fake = await openFakeTwitch(browser, script, { storage: { matteo12sa_debug: '1' } });
            try {
                const state = fake.twitch.state;
                const usher = new URL(USHER);
                usher.searchParams.set('token', JSON.stringify({ hide_ads: true, show_ads: false, turbo: true }));
                await fake.useMaster(usher.href);
                for (let i = 0; i < 4; i++) {
                    assert.equal((await fake.poll()).key, 'fixture-playlist');
                    await fake.pause(250);
                }
                assert.deepEqual(backupTokens(state), [], 'no backup token');
                assert.ok(!fake.consoleLines.some(l => /Backups kept ready/.test(l)), 'no check');
                state.mainAds = true;
                assert.ok(allLive((await fake.poll()).text), 'a clean backup reaches the player');
            } finally { await fake.close(); }
        });

        // 40.0.25: an HEVC 1440p player, signed in. Only the backup asked with the login has 1440p, as Twitch does.
        const signedIn = async ({ storage = {}, user = 42, setup = null } = {}) => {
            const fake = await openFakeTwitch(browser, script, { storage: { matteo12sa_debug: '1', ...storage } });
            await showIdentity(fake);
            const state = fake.twitch.state;
            state.enhanced = true;
            state.enhancedBackups = ['site-account'];
            if (setup) setup(state);
            const usher = new URL(USHER);
            usher.searchParams.set('token', JSON.stringify({ hide_ads: false, show_ads: true, user_id: user }));
            await fake.useMaster(usher.href);
            await fake.useVariant('-1440p60.');
            for (let i = 0; i < 3; i++) {
                assert.ok(allLive((await fake.poll()).text), 'the live is playing before the break');
                await fake.pause(200);
            }
            const accountTokens = () => backupTokens(state).filter(r => r.type === 'site' && r.platform === 'android');
            const reloads = async () => (await fake.messages(0)).filter(m => m.key === 'ReloadPlayer').map(m => m.kind);
            return { fake, state, accountTokens, reloads };
        };

        await t.test('a signed-in 1440p player keeps its format in a break: the backup asked with the login, no reload', async () => {
            const { fake, state, accountTokens, reloads } = await signedIn();
            try {
                assert.deepEqual(accountTokens(), [], 'never asked outside a break');
                state.mainAds = true;
                const { got, type } = await backupGiven(fake);
                assert.equal(type, 'site-account');
                assert.match(got.url, /-1440p60\./, 'the player stays on its own quality');
                assert.ok(segments(got.text).every(u => !u.includes('/ad-')), got.text);
                await fake.expectLine(/^Pub bloquée(?: \([^)]+\))?, flux de secours : site-account en 1440p$/);
                const asked = accountTokens();
                assert.equal(asked.length, 1, 'asked once');
                assert.equal(asked[0].headers.authorization, PAGE.Authorization);
                assert.equal(asked[0].headers['client-integrity'], PAGE['Client-Integrity']);
                // The login goes to this request only. The others stay those of another viewer.
                for (const r of backupTokens(state)) if (r.headers.authorization) assert.equal(r.type + '/' + r.platform, 'site/android');
                // Its playback session is its own, not the page's.
                assert.ok(state.usher.filter(u => u.backup).every(u => u.session !== 'fixturepagesession'));
                state.mainAds = false;
                assert.notEqual(await fake.pollUntilBreakEnds(), null);
                assert.ok((await reloads()).every(kind => kind === 'post-ad'), 'no change of codec: ' + await reloads());
                // Nothing about the identity in the console.
                assert.ok(!fake.consoleLines.some(l => l.includes('fixture-viewer') || l.includes('fixture-integrity')));
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        for (const [name, options] of [
            ['switched off (matteo12sa_accountBackup = false)', { storage: { matteo12sa_accountBackup: 'false' } }],
            ['a viewer who is not signed in, even with a header', { user: null }],
        ]) {
            await t.test(name + ': no backup with the login, the player goes to AVC as in 40.0.24', async () => {
                const { fake, state, accountTokens, reloads } = await signedIn(options);
                try {
                    state.mainAds = true;
                    await fake.poll();
                    await fake.expectLine(/for a hevc player — it is reloaded in AVC/, 6000);
                    assert.equal((await reloads())[0], 'codec-avc');
                    assert.deepEqual(accountTokens(), []);
                    assert.deepEqual(fake.pageErrors, []);
                } finally { await fake.close(); }
            });
        }

        await t.test('a slow backup does not hide the one with the login, already ready: no change of codec', async () => {
            const { fake, state, reloads } = await signedIn({ setup: state => { state.slowTokens = { popout: 4000 }; } });
            try {
                state.mainAds = true;
                const started = Date.now();
                const { type } = await backupGiven(fake);
                assert.equal(type, 'site-account');
                assert.ok(Date.now() - started < 3000, 'given before the slow answer');
                assert.deepEqual(await reloads(), []);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        for (const [name, setup] of [
            ['refused', state => { state.fail.account = 403; }],
            ['carries the ad too', state => { state.backupAds = true; state.backupAdsTypes = ['site-account']; }],
        ]) {
            await t.test('the backup with the login ' + name + ': the search goes on, the player moves to AVC and plays', async () => {
                const { fake, state, accountTokens, reloads } = await signedIn({ setup });
                try {
                    state.mainAds = true;
                    await fake.poll();
                    await fake.expectLine(/for a hevc player — it is reloaded in AVC/, 6000);
                    assert.equal(accountTokens().length, 1);
                    assert.equal((await reloads())[0], 'codec-avc');
                    await fake.useVariant('-chunked.');
                    const { type } = await backupGiven(fake);
                    assert.equal(type, 'mobile_feed');
                    assert.deepEqual(fake.pageErrors, []);
                } finally { await fake.close(); }
            });
        }

        await t.test('switched off (matteo12sa_warmBackups = false): no backup is opened before the break', async () => {
            const fake = await open({ storage: { matteo12sa_warmBackups: 'false' }, warm: false });
            try {
                const state = fake.twitch.state;
                for (let i = 0; i < 3; i++) {
                    await fake.pause(250);
                    await fake.poll();
                }
                assert.deepEqual(backupTokens(state), [], 'no backup token');
                state.mainAds = true;
                assert.ok(allLive((await fake.poll()).text), 'a clean backup reaches the player');
                assert.ok(backupTokens(state).length > 0, 'the break opened its backup');
            } finally { await fake.close(); }
        });

        // 38.4.0 put the 360p backup first on every poll once the full-quality types had shown the ad: they were never read
        // again, and the player stayed at 360p to the end of the break.
        for (const off of [false, true]) {
            await t.test(off ? 'switched off (matteo12sa_fullQualityFirst = false): the break stays at 360p, as in 38.4.0'
                : 'every full-quality type carries the ad: the break goes to 360p, and leaves it once mobile_feed is clean (a check every 4 s)', async () => {
                const fake = await open({ storage: off ? { matteo12sa_fullQualityFirst: 'false' } : {} });
                try {
                    const state = fake.twitch.state;
                    state.backupAds = true;
                    state.backupAdsTypes = FULL_QUALITY;
                    state.mainAds = true;
                    assert.equal((await backupGiven(fake)).type, 'autoplay');
                    state.backupAdsTypes = FULL_QUALITY.filter(type => type !== 'mobile_feed');
                    const until = Date.now() + 10000;
                    let after;
                    do {
                        await fake.pause(300);
                        after = await fake.poll();
                    } while (Date.now() < until && (await activeType(fake)) !== 'mobile_feed');
                    assert.ok(segments(after.text).at(-1)?.includes('/live-'), 'a clean backup reaches the player');
                    assert.equal(await activeType(fake), off ? 'autoplay' : 'mobile_feed');
                    assert.deepEqual(fake.pageErrors, []);
                } finally { await fake.close(); }
            });
        }

        // 38.4.0 asked the 360p backup first in the break after one it carried because every full-quality type had the
        // ad (FastAutoplayFirstTry): a clean full-quality type was not even read.
        await t.test('the break after one carried at 360p reads full quality first: site, clean this time, carries it (38.4.0: 360p again)', async () => {
            const fake = await open();
            try {
                const state = fake.twitch.state;
                state.backupAds = true;
                state.backupAdsTypes = FULL_QUALITY;
                state.mainAds = true;
                assert.equal((await backupGiven(fake)).type, 'autoplay', 'first break');
                state.mainAds = false;
                state.backupAds = false;
                assert.notEqual(await fake.pollUntilBreakEnds(), null, 'the first break ends');
                // Right after a reload, a break probes one type and keeps it even with ads (PlayerReloadMinimalRequestsTime,
                // 1.5 s): the next break comes later, as on Twitch.
                await fake.pause(2000);
                await fake.poll();
                state.backupAds = true;
                state.backupAdsTypes = FULL_QUALITY.filter(type => type !== 'site');
                state.mainAds = true;
                const { type } = await backupGiven(fake);
                assert.equal(type, 'site', 'second break');
            } finally { await fake.close(); }
        });
    });
}
