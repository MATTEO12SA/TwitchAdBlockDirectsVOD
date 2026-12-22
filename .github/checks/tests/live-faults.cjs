'use strict';

// The live engine when Twitch misbehaves, end to end in a real browser against the fake Twitch (fake-twitch.cjs): a
// token refused, empty or slow, a backup stream missing, polls that overlap a slow backup search, a break that ends
// while a search is still running, the end of an ad still listed after its marker has left, a preroll whose playlist
// opens with ads, fMP4 and HEVC channels, a broken answer.
// What must hold every time: the player gets an answer quickly, no ad segment reaches it, and nothing throws.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { source: script, loadChromium, testBrowsers } = require('./helpers.cjs');
const { USHER, USHER_V1, openFakeTwitch, segments, prefetches, allLive, sequenceOf, servedBackupFor } = require('./fake-twitch.cjs');
const chromium = loadChromium();

// Every ad segment of a playlist the player received gets the engine's blank video, every live one the server's. The
// segments announced ahead (low latency) count too: the player fetches them before they are listed.
async function noAdReachesThePlayer(fake, text, what) {
    const got = await fake.download([...segments(text), ...prefetches(text)]);
    const leaked = got.filter(s => s.url.includes('/ad-') && !(s.type === 'video/mp4' && s.size > 0));
    assert.deepEqual(leaked, [], what + ': ad segments the player would play:\n' + text);
    assert.ok(got.filter(s => s.url.includes('/live-')).every(s => s.size === 0), what + ': live segments come from the server');
}
// 38.5.0: the backups opened ahead outside a break (mobile_feed and site) carry a break even when its own token requests
// fail. The tests of the search a break makes on its own (a slow or refused token, a backup that does not answer, no
// backup search at all) turn them off; zero-360p.cjs tests them. Without it, the first poll opens them while the test
// sets its fault, and the result depends on which comes first (39.0.0: seen on GitHub).
const COLD = { storage: { matteo12sa_warmBackups: 'false' } };
// 40.0.0: a live segment numbered past the given number: during a break whose page playlist is all ads, it can only come
// from a backup. The table's window may still list the blank video of the first seconds.
const numberOf = u => Number(u.match(/-(\d+)\.(?:ts|mp4)/)?.[1]);
const liveAfter = (text, n) => segments(text).some(u => u.includes('/live-') && numberOf(u) > n);
const lastLive = text => Math.max(-1, ...segments(text).filter(u => u.includes('/live-')).map(numberOf));
// A poll timed from the test: the player must get its playlist within ms.
async function timedPoll(fake, ms) {
    const started = Date.now();
    const answer = await fake.poll(ms + 5000);
    const took = Date.now() - started;
    assert.equal(answer.key, 'fixture-playlist', 'the player got no playlist (' + took + ' ms): ' + answer.text);
    assert.ok(took <= ms, 'the player waited ' + took + ' ms for its playlist (at most ' + ms + ')');
    return answer;
}

for (const [name, executablePath] of testBrowsers({ firstOnly: true })) {
    test(`${name}: live engine when Twitch misbehaves`, { timeout: 300000 }, async t => {
        const browser = await chromium.launch({ executablePath, headless: true });
        t.after(() => browser.close());
        const open = async (options) => {
            const fake = await openFakeTwitch(browser, script, options);
            assert.equal((await fake.poll()).key, 'fixture-playlist');
            return fake;
        };

        await t.test('backup tokens refused, answered empty (204), or backup streams missing: the ads are blanked at once', async () => {
            for (const [what, apply] of [
                ['tokens refused (500)', s => { s.fail.gql['*'] = 500; }],
                ['tokens answered empty (204)', s => { s.fail.gql['*'] = 204; }],
                ['backup master missing (403)', s => { s.fail.backupUsher = 403; }],
                ['backup playlist missing (404)', s => { s.fail.backupMedia = 404; }]
            ]) {
                const fake = await open(COLD);
                try {
                    apply(fake.twitch.state);
                    fake.twitch.state.mainAds = true;
                    const during = await timedPoll(fake, 6000);
                    await noAdReachesThePlayer(fake, during.text, what);
                    await noAdReachesThePlayer(fake, (await timedPoll(fake, 6000)).text, what + ', next poll');
                    assert.deepEqual(fake.pageErrors, [], what);
                    // 40.0.0: after blank video the break ends with the page's check, keeping the place (the 38.5.0 engine
                    // asked a full reload).
                    fake.twitch.state.mainAds = false;
                    fake.twitch.state.fail = { gql: {}, backupUsher: 0, backupMedia: 0 };
                    const from = await fake.pollUntilBreakEnds();
                    assert.notEqual(from, null, what + ': the end of the break is checked');
                    assert.ok((await fake.messages(from)).some(m => m.key === 'ReloadPlayer' && m.kind === 'post-ad' && m.keepPlace === true), what + ': the check keeps the place');
                } finally { await fake.close(); }
            }
        });

        await t.test('an error inside the engine answers the player with an error at once, instead of leaving it waiting', async () => {
            const fake = await open();
            try {
                // The engine's playlist processing breaks (a Twitch format it cannot read, say).
                await fake.inWorker(() => { self.tableParse = () => { throw new Error('fixture: processing failed'); }; });
                const started = Date.now();
                const answer = await fake.poll(10000);
                assert.equal(answer.key, 'fixture-error', 'the player is told: ' + JSON.stringify(answer));
                assert.ok(Date.now() - started < 3000, 'answered in ' + (Date.now() - started) + ' ms');
            } finally { await fake.close(); }
        });

        // 40.0.0: the table answers the player at once (the search runs on, polled every second), so the next type is
        // checked on a later poll.
        await t.test('a token that takes 7 s for the first backup type: given up after 5 s, the next type carries the break', async () => {
            const fake = await open(COLD);
            try {
                fake.twitch.state.fail.gql.mobile_feed = 'slow';
                fake.twitch.state.mainAds = true;
                const first = await timedPoll(fake, 4000);
                await noAdReachesThePlayer(fake, first.text, 'while the token is slow');
                await fake.pause(6500);
                const during = await timedPoll(fake, 4000);
                await noAdReachesThePlayer(fake, during.text, 'once the next type answers');
                assert.ok(liveAfter(during.text, lastLive(first.text)), 'a clean backup reaches the player:\n' + during.text);
                assert.ok(fake.twitch.state.gql.includes('site'), 'the next backup type was asked: ' + fake.twitch.state.gql.join());
            } finally { await fake.close(); }
        });

        // A1 (38.2.0): the backup requests to usher and to the playlist server had no time limit (the browser gives up after
        // minutes): one that hung held the player's playlist with it.
        for (const [part, what] of [['hangUsher', 'master'], ['hangMedia', 'media']]) {
            await t.test(`a backup ${what} playlist that does not answer for the first backup type: given up after ${what === 'master' ? 5 : 4} s, the next type carries the break`, async () => {
                const fake = await open(COLD);
                try {
                    fake.twitch.state.fail[part] = 'mobile_feed';
                    fake.twitch.state.mainAds = true;
                    const first = await timedPoll(fake, 4000);
                    await noAdReachesThePlayer(fake, first.text, 'while the backup does not answer');
                    await fake.pause(6500);
                    const during = await timedPoll(fake, 4000);
                    assert.ok(liveAfter(during.text, lastLive(first.text)), 'a clean backup reaches the player:\n' + during.text);
                    await noAdReachesThePlayer(fake, during.text, 'backup ' + what + ' playlist that does not answer');
                    assert.ok(fake.twitch.state.gql.includes('site'), 'the next backup type was asked: ' + fake.twitch.state.gql.join());
                } finally { await fake.close(); }
            });
        }

        // 38.2.0 (/ship review): when the player asks the master again, the engine checks that its kept master still works.
        // No answer within 8 s proves no restart: the stream's state, in the middle of a break, must be kept.
        await t.test('the check of a kept master that does not answer in 8 s keeps the stream and its break', async () => {
            const fake = await open({ storage: { matteo12sa_debug: '1' } });
            try {
                fake.twitch.state.mainAds = true;
                assert.ok(allLive((await timedPoll(fake, 6000)).text), 'the break is carried by a clean backup');
                fake.twitch.state.fail.hangMainOnce = true;
                const from = await fake.messageCount();
                const master = await fake.fetchText(USHER);
                assert.equal(master.key, 'fixture-fetched', master.text);
                await fake.pause(300);
                const sessions = fake.consoleLines.filter(l => /New stream session/.test(l));
                assert.equal(sessions.length, 1, 'the stream is kept, not started again: ' + sessions.join(' | '));
                // 40.0.0: the break goes on (no end announced) and no ad reaches the player; the table's window may end on
                // a blank number the backup has not listed yet.
                await noAdReachesThePlayer(fake, (await timedPoll(fake, 6000)).text, 'after the master check');
                assert.ok(!(await fake.messages(from)).some(m => m.key === 'UpdateAdBlockBanner' && m.hasAds === false), 'the break is still blocked');
            } finally { await fake.close(); }
        });

        await t.test('polls that overlap a slow backup search all get a playlist without ads', async () => {
            const fake = await open();
            try {
                fake.twitch.state.backupDelayMs = 1500;
                fake.twitch.state.mainAds = true;
                const { results } = await fake.pollMany(3);
                assert.equal(results.length, 3);
                for (const [i, text] of results.entries()) {
                    assert.ok(!text.startsWith('error'), 'poll ' + i + ': ' + text);
                    await noAdReachesThePlayer(fake, text, 'overlapping poll ' + i);
                }
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        // Found by this test (Dec 2026), fixed in 38.1.2: the search that outlived its break stripped its old playlist on
        // the live stream's state, so the stripping flag stayed on after the break and a second, needless reload was asked.
        await t.test('a break that ends while a backup search is still running does not come back', async () => {
            const fake = await open();
            try {
                fake.twitch.state.mainAds = true;
                await timedPoll(fake, 6000);
                // A slow search is in flight when the break ends.
                fake.twitch.state.backupDelayMs = 2500;
                await fake.page.evaluate(() => window.__fixture.worker.postMessage({ key: 'fixture-poll' }));
                await fake.pause(200);
                fake.twitch.state.mainAds = false;
                assert.notEqual(await fake.pollUntilBreakEnds(), null, 'the break end is seen');
                fake.twitch.state.backupDelayMs = 0;
                // The late search has landed meanwhile.
                await fake.pause(3500);
                for (let i = 0; i < 3; i++) await timedPoll(fake, 4000);
                const sent = await fake.messages();
                const endAt = sent.findIndex(m => m.key === 'ReloadPlayer');
                const after = sent.slice(endAt + 1);
                assert.deepEqual(after.filter(m => m.key === 'ReloadPlayer'), [], 'one end-of-break reload only');
                assert.deepEqual(after.filter(m => m.key === 'UpdateAdBlockBanner' && (m.hasAds || m.isStrippingAdSegments)), [], 'no ad or stripping state after the break');
                // Whatever the late search gave the player, no ad segment of it is played.
                const late = await fake.page.evaluate(() => window.__fixture.messages.filter(m => m && m.key === 'fixture-playlist' && m.text.includes('/ad-')).map(m => m.text));
                for (const text of late) await noAdReachesThePlayer(fake, text, 'late search');
            } finally { await fake.close(); }
        });

        // A41 (38.2.0): an ad's marker leaves the playlist with its first segment, so its last segments can still be
        // listed with no marker (ryanbr's capture of 2 Dec 2026, his 68.5.66). Read as clean, they went to the player
        // as they are, and three such polls ended the break.
        // 40.0.0: the table holds the break while ad segments are listed without two live segments after them (39.x), and
        // ends it once two follow (the 38.5.0 engine waited for the ad to leave the playlist).
        await t.test('the end of an ad still listed after its marker has left: no ad reaches the player, the break holds until two live segments follow it', async () => {
            const fake = await open({ storage: { matteo12sa_debug: '1' } });
            try {
                fake.twitch.state.mainAds = true;
                assert.ok(allLive((await timedPoll(fake, 6000)).text), 'the break is carried by a clean backup');
                fake.twitch.state.mainAds = false;
                const from = await fake.messageCount();
                // First an ad longer than the playlist (every listed segment a leftover, none live), then its end.
                for (let i = 1; i <= 3; i++) {
                    fake.twitch.state.heldAds = i === 1 ? 'all' : true;
                    const tail = await timedPoll(fake, 6000);
                    await noAdReachesThePlayer(fake, tail.text, 'end of an ad without its marker, poll ' + i);
                    if (i === 1) {
                        await fake.pause(300);
                        const sent = await fake.messages(from);
                        assert.ok(!sent.some(m => m.key === 'ReloadPlayer' || (m.key === 'UpdateAdBlockBanner' && m.hasAds === false)),
                            'the break is still on: ' + JSON.stringify(sent) + '\n' + fake.consoleLines.join('\n'));
                    }
                }
                fake.twitch.state.heldAds = false;
                await timedPoll(fake, 6000);
                await fake.pause(300);
                assert.ok((await fake.messages(from)).some(m => m.key === 'ReloadPlayer' && m.kind === 'post-ad'), 'the break ends once live segments follow the ad');
            } finally { await fake.close(); }
        });

        await t.test('a preroll whose playlist opens with ads (LIVE-SEQUENCE numbers a later segment): every segment the player gets keeps its own number, from backups numbered 10 lower too', async () => {
            const numberOf = u => Number(u.match(/-(\d+)\.(?:ts|mp4)/)?.[1]);
            const fake = await open();
            try {
                fake.twitch.state.adsFirst = true;
                fake.twitch.state.backupBehind = 10;
                fake.twitch.state.mainAds = true;
                for (let i = 0; i < 2; i++) {
                    const during = await timedPoll(fake, 6000);
                    assert.ok(allLive(during.text), during.text);
                    segments(during.text).forEach((u, k) => assert.equal(sequenceOf(during.text) + k, numberOf(u), 'poll ' + i + ':\n' + during.text));
                }
            } finally { await fake.close(); }
        });

        await t.test('a playlist that opens with finished ads, Twitch\'s live mark and live segments, no break before: the player gets only the live segments, each keeps its number, no backup is asked (38.3.0: a break and a backup search)', async () => {
            const fake = await open(COLD);
            try {
                const tokensBefore = fake.twitch.state.gql.length;
                const from = await fake.messageCount();
                fake.twitch.state.adsFirst = true;
                fake.twitch.state.mainAds = true;
                for (let i = 0; i < 2; i++) {
                    const during = await timedPoll(fake, 6000);
                    assert.ok(allLive(during.text), 'poll ' + i + ', only live segments:\n' + during.text);
                    assert.equal(sequenceOf(during.text), Number(segments(during.text)[0].match(/live-(\d+)\./)[1]), 'poll ' + i + ', each segment keeps its number:\n' + during.text);
                    await noAdReachesThePlayer(fake, during.text, 'poll ' + i);
                }
                assert.equal(fake.twitch.state.gql.length, tokensBefore, 'no backup token asked: ' + fake.twitch.state.gql.slice(tokensBefore).join(', '));
                assert.ok(!(await fake.messages(from)).some(m => m.key === 'ReloadPlayer'), 'no reload');
            } finally { await fake.close(); }
        });

        // 38.4.0: the autoplay backup offers 360p and 160p only; the console line says the one the player gets.
        for (const [what, variant, height] of [['the player at 1080p', null, 360], ['the player still at 160p, where Twitch starts', '-160p30.', 160]]) {
            await t.test(`every Source backup refused, ${what}: the console says the ${height}p the autoplay backup gives (38.3.0: always "360p")`, async () => {
                const fake = await open(COLD);
                try {
                    if (variant) {
                        await fake.useVariant(variant);
                        assert.ok((await fake.poll()).url.includes(variant));
                    }
                    Object.assign(fake.twitch.state.fail.gql, { mobile_feed: 500, site: 500, popout: 500, mobile_web: 500, embed: 500 });
                    fake.twitch.state.mainAds = true;
                    const during = await timedPoll(fake, 9000);
                    assert.ok(allLive(during.text), 'a clean backup reaches the player:\n' + during.text);
                    const given = [...new Set(Object.keys(fake.twitch.state.served).map(u => u.match(/\/backup-autoplay-(\w+)\.m3u8/)?.[1]).filter(Boolean))];
                    assert.deepEqual(given, [height + 'p30'], 'autoplay variants fetched: ' + given);
                    await fake.expectLine(new RegExp('^Pub bloquée(?: \\([^)]+\\))?, flux de secours : autoplay en ' + height + 'p, qualité réduite'));
                } finally { await fake.close(); }
            });
        }

        await t.test('fMP4 channel: ad segments are blanked, the init segment and the live ones are kept', async () => {
            // An fMP4 channel from the start, opened on an ad that every backup carries too: no live segment was seen
            // before, so there is nothing to replay and the ad segments themselves are blanked.
            const fake = await openFakeTwitch(browser, script);
            try {
                Object.assign(fake.twitch.state, { fmp4: true, backupAds: true, mainAds: true });
                let withAds = null;
                for (let i = 0; i < 6 && !withAds; i++) {
                    const during = await timedPoll(fake, 6000);
                    if (segments(during.text).some(s => s.includes('/ad-'))) withAds = during;
                }
                assert.ok(withAds, 'the playlist lists the ad segments once no backup is clean');
                assert.match(withAds.text, /#EXT-X-MAP:URI="[^"]+init-0\.mp4"/);
                await noAdReachesThePlayer(fake, withAds.text, 'fMP4');
            } finally { await fake.close(); }
        });

        // 40.0.0: the table first fills the break from a backup in the player's codec; a channel whose backups have no
        // HEVC (here) moves the player to AVC (38.5.0 engine: always).
        await t.test('HEVC channel whose backups have no HEVC: at the ad the player is moved to an AVC ladder, which it can decode', async () => {
            const fake = await openFakeTwitch(browser, script);
            try {
                fake.twitch.state.enhanced = true;
                fake.twitch.state.enhancedBackups = [];
                await fake.useVariant('-1440p60.');
                assert.equal((await fake.poll()).key, 'fixture-playlist');
                const from = await fake.messageCount();
                fake.twitch.state.mainAds = true;
                await timedPoll(fake, 6000);
                await timedPoll(fake, 6000);
                assert.ok((await fake.messages(from)).some(m => m.key === 'ReloadPlayer'), 'a reload is asked at the ad');
                const ladder = await fake.fetchText(USHER);
                assert.equal(ladder.key, 'fixture-fetched');
                assert.doesNotMatch(ladder.text, /hev1|hvc1/, 'no HEVC variant left for the reloaded player:\n' + ladder.text);
                assert.match(ladder.text, /avc1/);
            } finally { await fake.close(); }
        });

        // Twitch's two master addresses, each with its form (both observed on 2 Dec 2026): /api/v2/channel/hls/, the real
        // player's (one #EXT-X-SESSION-DATA line per field, no #EXT-X-MEDIA group), and the older /api/channel/hls/ (one
        // #EXT-X-TWITCH-INFO line). The engine must read the server time in the form it gets, put Twitch's current one on
        // the master it answers from its cache, and ask the backup masters on the same API. Since 38.2.0 (backlog A40) the
        // engine reads the form it gets whatever the address, so the two crossed cases, never seen, hold too.
        // In each form: where the server time is, and how the variants are named (IVS-NAME without any group in the newer
        // form, an #EXT-X-MEDIA group per variant in the older one).
        const serverTimeIn = { v2: /#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="([^"]+)"/, v1: /#EXT-X-TWITCH-INFO:.*SERVER-TIME="([0-9.]+)"/ };
        const variantsIn = { v2: /^#EXT-X-STREAM-INF:.*IVS-NAME=/m, v1: /^#EXT-X-MEDIA:TYPE=VIDEO/m };
        for (const { form, usher } of [
            { form: 'v1', usher: USHER_V1 },
            { form: 'v2', usher: USHER },
            { form: 'v2', usher: USHER_V1 },
            { form: 'v1', usher: USHER }
        ]) {
            const v2 = new URL(usher).pathname.startsWith('/api/v2/');
            const other = form === 'v2' ? 'v1' : 'v2';
            await t.test(`master from ${new URL(usher).pathname.replace(/channel\/.*/, '')} (${form === 'v2' ? '#EXT-X-SESSION-DATA' : '#EXT-X-TWITCH-INFO'}): Twitch's current server time, backups on the same API, ads blocked, break end seen`, async () => {
                const fake = await openFakeTwitch(browser, script);
                try {
                    const { state } = fake.twitch;
                    if (v2 !== (form === 'v2')) state.masterForm = form;
                    await fake.useMaster(usher);
                    // The second request is answered from the engine's cache: the clock must still be Twitch's current one.
                    for (const which of ['first', 'second']) {
                        const master = await fake.fetchText(usher);
                        assert.equal(master.key, 'fixture-fetched', master.text);
                        assert.match(master.text, variantsIn[form], which + ' master: its variants as Twitch names them in this form');
                        assert.doesNotMatch(master.text, variantsIn[other], which + ' master: nothing of the other form');
                        assert.equal(master.text.match(serverTimeIn[form])?.[1], state.usher.filter(u => !u.backup).at(-1).serverTime, which + ' master: server time');
                    }
                    assert.equal((await fake.poll()).key, 'fixture-playlist');
                    const from = state.usher.length;
                    state.mainAds = true;
                    const during = await timedPoll(fake, 6000);
                    assert.ok(allLive(during.text), 'a clean backup reaches the player:\n' + during.text);
                    await noAdReachesThePlayer(fake, during.text, form);
                    const backups = state.usher.slice(from).filter(u => u.backup);
                    assert.ok(backups.length > 0 && backups.every(u => u.v2 === v2), 'backup masters on the same API: ' + JSON.stringify(backups));
                    state.mainAds = false;
                    assert.notEqual(await fake.pollUntilBreakEnds(), null, 'the end of the break is seen');
                } finally { await fake.close(); }
            });
        }

        await t.test('a broken answer (empty playlist) goes to the player as it is, and the next poll works', async () => {
            const fake = await open();
            try {
                fake.twitch.state.nextMainBody = '';
                const broken = await timedPoll(fake, 4000);
                assert.equal(broken.text, '');
                fake.twitch.state.mainAds = true;
                await noAdReachesThePlayer(fake, (await timedPoll(fake, 6000)).text, 'after a broken answer');
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });
    });
}
