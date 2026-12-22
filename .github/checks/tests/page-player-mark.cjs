'use strict';

// 38.4.0: an ad break as Twitch ends it since December 2026 (the fake's heldBreak, see held-break.cjs), page side;
// heldBreakOnPage, in page-player-common.cjs, plays it.
const { test } = require('node:test');
const { assert, script, chromium, testBrowsers, openFakeTwitch, playerPage, player, until, openPlayer, FULL_RELOAD, logged, heldBreakOnPage } = require('./page-player-common.cjs');

for (const [name, executablePath] of testBrowsers({ firstOnly: true })) {
    test(`${name}: end of a break on Twitch's live mark, page side (38.4.0)`, { timeout: 600000 }, async t => {
        const browser = await chromium.launch({ executablePath, headless: true });
        t.after(() => browser.close());
        const debug = { storage: { matteo12sa_debug: '1' } };

        await t.test('every backup carries the ad, the player plays 2.5 s behind live when the break ends: no reload (38.3.0: a full reload, a new session that Twitch can give its own ad)', async () => {
            const fake = await openPlayer(browser, debug);
            try {
                const r = await heldBreakOnPage(fake);
                assert.deepEqual(r.kinds, ['post-ad'], r.detail);
                assert.deepEqual(r.player.setSrc, [], r.detail);
                assert.ok(logged(r, /^Retour au direct sans rechargement/), r.detail);
                assert.equal(r.player.banner?.shown ?? false, false, 'the banner is gone');
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('every backup carries the ad (blank video), 5 s behind live with 4.5 s downloaded ahead when the break ends: no move ahead, no reload (38.4.0 before 8 Dec: a 3.4 s move, after which Twitch\'s player started again from the first segment after the ad, 9.3 s behind live; 38.3.0: a full reload)', async () => {
            const fake = await openPlayer(browser, debug);
            try {
                const r = await heldBreakOnPage(fake, { latency: 5, set: { ahead: 4.5 } });
                assert.deepEqual(r.seeks, [], r.detail);
                assert.deepEqual(r.kinds, ['post-ad'], r.detail);
                assert.deepEqual(r.player.setSrc, [], r.detail);
                assert.ok(logged(r, /^Retour au direct sans rechargement \(retard 5,0 s\)$/), r.detail);
            } finally { await fake.close(); }
        });

        await t.test('guard: a clean backup carried the break, 5 s behind live with 4.5 s downloaded ahead: the move ahead of 38.3.0 is kept (no blank video, no hole)', async () => {
            const fake = await openPlayer(browser, debug);
            try {
                const r = await heldBreakOnPage(fake, { backups: false, latency: 5, set: { ahead: 4.5 } });
                assert.equal(r.seeks.length, 1, r.detail);
                assert.ok(r.lines.includes('Moving 3.4s ahead in the downloaded video (5.0s → 1.6s behind live)'), r.detail);
                assert.deepEqual(r.kinds, ['post-ad'], r.detail);
                assert.deepEqual(r.player.setSrc, [], r.detail);
            } finally { await fake.close(); }
        });

        await t.test('every backup carries the ad, the player is stuck in the hole the ad left: 3 s after Twitch\'s mark it moves into the live video downloaded past the hole, before the end of the break, and no reload follows (38.3.0: stuck until a full reload)', async () => {
            const fake = await openPlayer(browser, debug);
            try {
                // Twitch's pace (a poll every 2 s): the end of the break comes 4 s after the mark, after the check.
                await fake.autoPoll(2000);
                const r = await heldBreakOnPage(fake, { ads: [[3, 3]], hold: 8, hole: { gap: 6, ahead: 8 } });
                assert.equal(r.seeks.length, 1, r.detail);
                assert.ok(r.seeks[0] >= r.t0 + 6 && r.seeks[0] < r.t0 + 7, r.detail);
                // At Twitch's pace the check 3 s after the release comes about 1 s before the end of the break, whose own check
                // would move past the hole too, at once.
                assert.ok(r.endMessageAt - r.seekTimes[0] >= 300, 'the move came ' + (r.endMessageAt - r.seekTimes[0]) + ' ms before the end of the break\n' + r.detail);
                assert.ok(logged(r, /^Image figée : saut de \d+,\d s dans la vidéo déjà chargée$/), r.detail);
                assert.deepEqual(r.kinds, ['post-ad'], r.detail);
                assert.deepEqual(r.player.setSrc, [], r.detail);
            } finally { await fake.close(); }
        });

        await t.test('the same with Twitch\'s mark and the end of the break close together: the end-of-break check moves past the hole, no reload (38.3.0: a full reload)', async () => {
            const fake = await openPlayer(browser, debug);
            try {
                const r = await heldBreakOnPage(fake, { hole: { gap: 10, ahead: 8 } });
                assert.equal(r.seeks.length, 1, r.detail);
                assert.ok(r.seeks[0] >= r.t0 + 10, r.detail);
                assert.deepEqual(r.kinds, ['post-ad'], r.detail);
                assert.deepEqual(r.player.setSrc, [], r.detail);
            } finally { await fake.close(); }
        });

        await t.test('guard: stuck with nothing downloaded past the hole: no move, a full reload at the end of the break', async () => {
            const fake = await openPlayer(browser, debug);
            try {
                const r = await heldBreakOnPage(fake, { hole: { gap: 0 } });
                assert.deepEqual(r.movesBeforeReload, [], r.detail);
                assert.deepEqual(r.player.setSrc, [FULL_RELOAD], r.detail);
            } finally { await fake.close(); }
        });

        await t.test('guard: moved past the hole but still stuck: a full reload 3 s later, not a second move into the video further on', async () => {
            const fake = await openPlayer(browser, debug);
            try {
                const r = await heldBreakOnPage(fake, { hole: { gap: 10, ahead: 2, next: [14, 20] }, stuckAfterJump: true, settle: 6000 });
                assert.equal(r.movesBeforeReload.length, 1, r.detail);
                assert.ok(r.movesBeforeReload[0] >= r.t0 + 10, r.detail);
                assert.deepEqual(r.player.setSrc, [FULL_RELOAD], r.detail);
                assert.ok(r.reloadAt - r.seekTimes[0] >= 2500, 'the reload came ' + (r.reloadAt - r.seekTimes[0]) + ' ms after the move\n' + r.detail);
            } finally { await fake.close(); }
        });

        await t.test('guard: paused by the viewer during the break, a hole in the video: no move, no reload, still paused', async () => {
            const fake = await openPlayer(browser, debug);
            try {
                let plays;
                const r = await heldBreakOnPage(fake, { hole: { gap: 10, ahead: 8 }, beforeEnd: async () => {
                    await fake.page.click('[data-a-target="player-play-pause-button"]');
                    plays = (await player(fake)).plays;
                } });
                assert.deepEqual(r.seeks, [], r.detail);
                assert.deepEqual(r.player.setSrc, [], r.detail);
                assert.equal(r.player.paused, true);
                assert.equal(r.player.plays, plays, 'play() never called');
            } finally { await fake.close(); }
        });

        await t.test('guard: a clean backup carried the break: it ends without a reload, as in 38.3.0, and sooner', async () => {
            const fake = await openPlayer(browser, debug);
            try {
                const r = await heldBreakOnPage(fake, { backups: false });
                assert.deepEqual(r.kinds, ['post-ad'], r.detail);
                assert.deepEqual(r.player.setSrc, [], r.detail);
            } finally { await fake.close(); }
        });

        await t.test('guard: HEVC stream moved to AVC for the break: the reload at its end is kept, to bring HEVC back', async () => {
            const fake = await openFakeTwitch(browser, script, { ...debug, page: playerPage(), worker: false });
            try {
                fake.twitch.state.enhanced = true;
                await fake.useVariant('-1440p60.');
                await fake.autoPoll(300);
                await fake.pause(1500);
                const r = await heldBreakOnPage(fake, { beforeEnd: () => fake.useVariant('-chunked.') });
                assert.ok(!r.kinds.includes('post-ad'), r.detail);
                assert.ok(r.player.setSrc.length >= 2, 'the reload to AVC, then the one back: ' + r.detail);
            } finally { await fake.close(); }
        });

        await t.test('opt-out: with matteo12sa_releaseGapSeek = false no move; the end-of-break check reloads the stuck player', async () => {
            const fake = await openPlayer(browser, { storage: { matteo12sa_debug: '1', matteo12sa_releaseGapSeek: 'false' } });
            try {
                const r = await heldBreakOnPage(fake, { hole: { gap: 10, ahead: 8 } });
                assert.deepEqual(r.movesBeforeReload, [], r.detail);
                assert.deepEqual(r.player.setSrc, [FULL_RELOAD], r.detail);
            } finally { await fake.close(); }
        });
    });
}
