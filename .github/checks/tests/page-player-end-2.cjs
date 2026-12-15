'use strict';

// 38.3.0: the end of a break a clean backup carried whole, without a reload (study of 4 to 7 Dec 2026). Each test that
// names what 38.2.0 did failed on 38.2.0; the guards pin the cases that keep the reload of 38.2.0.
// Second half of its tests; the first is page-player-end.cjs.
const { test } = require('node:test');
const { assert, script, chromium, testBrowsers, openFakeTwitch, segments, playerPage, player, drive, until, COLD, openPlayer, FULL_RELOAD, breakThenEnd, endAndCollect, logged } = require('./page-player-common.cjs');

for (const [name, executablePath] of testBrowsers({ firstOnly: true })) {
    test(`${name}: end of a break without reload (38.3.0), second half`, { timeout: 600000 }, async t => {
        const browser = await chromium.launch({ executablePath, headless: true });
        t.after(() => browser.close());
        const debug = { storage: { matteo12sa_debug: '1' } };

        // One clean backup for the whole break. Measured on Twitch (7 Dec 2026): a break that started without a clean
        // backup ended 5 s behind live, and both times the large move ahead (3.3 and 3.5 s) made Twitch's player send part
        // of its video again and stop 0.2 and 1.0 s; such a break keeps the reload of 38.2.0. Driven by the script's own simulation
        // (window.simulateAds, as the battery on Twitch drives it): the live playlist counts as ad-laden while its segments
        // stay live, so nothing is stripped or blanked, and depth d passes over the first d - 1 backup types (9: all). The
        // type chosen goes first in the list, so depth 1 keeps one type, as a real break does, and depth 2 changes it at every poll.
        const simulatedBreak = async (fake, depths) => {
            for (const depth of depths) {
                await fake.page.evaluate(d => window.simulateAds(d), depth);
                await fake.pause(2500);
            }
            return endAndCollect(fake, { afterEnd: () => fake.page.evaluate(() => window.simulateAds(0)) });
        };
        for (const [what, depths, native] of [
            ['no clean backup at the start of the break, one at its end', [9, 1], false],
            ['the backup changes type during the break', [1, 2], false],
            ['the same backup type for the whole break', [1, 1], true]]) {
            await t.test(`guard: ${what}: ${native ? 'no reload' : 'a full reload, as in 38.2.0; the next break, carried by one backup, ends without one'}`, async () => {
                const fake = await openPlayer(browser, debug);
                try {
                    await drive(fake, { latency: 2.5 });
                    const r = await simulatedBreak(fake, depths);
                    // On failure: the whole journal of the case (what each poll of the break gave the player).
                    const detail = run => JSON.stringify(run.kinds) + '\n' + fake.consoleLines.join('\n');
                    if (native) {
                        assert.deepEqual(r.kinds, ['post-ad'], detail(r));
                        assert.deepEqual(r.player.setSrc, [], detail(r));
                    } else {
                        assert.ok(r.kinds.includes('early') && !r.kinds.includes('post-ad'), detail(r));
                        assert.deepEqual(r.player.setSrc, [FULL_RELOAD], detail(r));
                        assert.ok(r.lines.includes('No single clean backup carried the whole break — reload kept'), detail(r));
                        await fake.pause(3000);
                        const next = await simulatedBreak(fake, [1, 1]);
                        assert.deepEqual(next.kinds, ['post-ad'], detail(next));
                    }
                    assert.deepEqual(fake.pageErrors, []);
                } finally { await fake.close(); }
            });
        }

        // The end of an ad still listed after its marker left (A41): its segments are blanked; a player that downloaded
        // them has holes in its video and keeps the reload.
        for (const download of [true, false]) {
            await t.test(`the end of the ad stays listed, its blank segments ${download ? 'downloaded: the reload is kept, and the next clean break ends without one (38.2.0: a reload each time)' : 'never downloaded: no reload (38.2.0: a reload)'}`, async () => {
                const fake = await openPlayer(browser, debug);
                try {
                    const served = [];
                    const r = await breakThenEnd(fake, { latency: 2.5, afterEnd: async () => {
                        for (let i = 1; i <= 3; i++) {
                            fake.twitch.state.heldAds = i === 1 ? 'all' : true;
                            const p = await fake.poll();
                            const ads = segments(p.text || '').filter(s => s.includes('/ad-'));
                            if (download && ads.length) served.push(...await fake.download(ads));
                            await fake.pause(700);
                        }
                        fake.twitch.state.heldAds = false;
                    } });
                    if (download) {
                        assert.ok(served.length > 0, 'blank segments were downloaded');
                        assert.ok(r.kinds.includes('early') && !r.kinds.includes('post-ad'), JSON.stringify(r.kinds));
                        assert.equal(r.player.setSrc.length, 1);
                        assert.ok(logged(r, /blank segment\(s\) given to the player this break — reload kept/), r.lines.join('\n'));
                        // Only this break's blank segments count: the next clean break ends without a reload.
                        await fake.pause(3000);
                        const next = await breakThenEnd(fake, { latency: 2.5 });
                        assert.deepEqual(next.kinds, ['post-ad'], next.lines.join('\n'));
                    } else {
                        assert.deepEqual(r.kinds, ['post-ad']);
                        assert.deepEqual(r.player.setSrc, []);
                    }
                } finally { await fake.close(); }
            });
        }

        await t.test('HEVC stream moved to AVC for the break: one reload during the break (38.2.0: two), and one at its end to bring HEVC back', async () => {
            // The stream is HEVC from the player's first request (the engine keeps the first master).
            const fake = await openFakeTwitch(browser, script, { ...debug, page: playerPage(), worker: false });
            try {
                fake.twitch.state.enhanced = true;
                await fake.useVariant('-1440p60.');
                await fake.autoPoll(300);
                await fake.pause(1500);
                await drive(fake, { latency: 2.5 });
                fake.twitch.state.mainAds = true;
                await until(fake, 'the reload to AVC at the start of the break', p => p.setSrc.length >= 1, 10000);
                // The reloaded player now plays the AVC variant the modified master puts in place of the HEVC one.
                await fake.useVariant('-chunked.');
                await fake.pause(4000);
                const during = (await player(fake)).setSrc;
                // 38.2.0: the poll that asked the AVC reload also stripped the whole HEVC playlist with nothing cached, and
                // a full early reload followed at once (a new session, often a new ad).
                assert.equal(during.length, 1, 'one reload during the break: ' + JSON.stringify(during));
                await fake.expectLine(/Early reload held — the player was reloaded less than 3 s ago/);
                const r = await endAndCollect(fake);
                assert.ok(!r.kinds.includes('post-ad'), 'no end without reload on a player moved to AVC: ' + JSON.stringify(r.kinds));
                assert.ok(r.player.setSrc.length > during.length, 'a reload at the end of the break');
            } finally { await fake.close(); }
        });

        await t.test('guard: matteo12sa_nativeAdEnd = false: a full reload at the end of every break, as in 38.2.0', async () => {
            const fake = await openPlayer(browser, { storage: { matteo12sa_debug: '1', matteo12sa_nativeAdEnd: 'false' } });
            try {
                const r = await breakThenEnd(fake, { latency: 2.5 });
                assert.deepEqual(r.kinds, ['early']);
                assert.deepEqual(r.player.setSrc, [FULL_RELOAD]);
            } finally { await fake.close(); }
        });

        await t.test('guard: after an end without reload, a frozen picture is still nudged and a stuck player still restarted', async () => {
            const frozen = await openPlayer(browser, debug);
            try {
                await breakThenEnd(frozen, { latency: 2.5, settle: 800 });
                const before = await player(frozen);
                await drive(frozen, { framesFrozen: true });
                await until(frozen, 'a nudge for the frozen picture', p => p.pauses > before.pauses || p.setSrc.length > before.setSrc.length, 12000);
            } finally { await frozen.close(); }
            const stuck = await openPlayer(browser, debug);
            try {
                await breakThenEnd(stuck, { latency: 2.5, settle: 1000 });
                const before = await player(stuck);
                const stall = setInterval(() => drive(stuck, { stalled: true, readyState: 2, networkState: 2 }).catch(() => {}), 300);
                try {
                    await until(stuck, 'a restart of the stuck player', p => p.pauses > before.pauses || p.setSrc.length > before.setSrc.length, 30000);
                } finally { clearInterval(stall); }
            } finally { await stuck.close(); }
        });

        // Picture in picture: a reload would close it, so the script only pauses and plays; a player that needs nothing
        // gets nothing (38.2.0: a pause and play at the end of every break).
        for (const latency of [2.5, 9]) {
            await t.test(`picture in picture, ${latency} s behind live: ${latency > 7 ? 'a pause and play, no reload (guard)' : 'nothing at all (38.2.0: a pause and play)'}`, async () => {
                const fake = await openPlayer(browser, debug);
                try {
                    await fake.page.evaluate(() => Object.defineProperty(Document.prototype, 'pictureInPictureElement', { configurable: true, get() { return document.querySelector('video'); } }));
                    const pausesBefore = (await player(fake)).pauses;
                    const r = await breakThenEnd(fake, { latency, set: { ahead: 1 } });
                    assert.deepEqual(r.player.setSrc, []);
                    assert.equal(r.player.pauses > pausesBefore, latency > 7, 'pauses: ' + pausesBefore + ' → ' + r.player.pauses);
                    assert.equal(r.player.paused, false);
                } finally { await fake.close(); }
            });
        }

        await t.test('guard: the 360p backup (autoplay) carried the break: a full reload brings the quality back', async () => {
            const fake = await openPlayer(browser, { storage: { ...debug.storage, ...COLD } });
            try {
                // Every Source type is refused: the engine falls back to the 360p one.
                fake.twitch.state.fail.gql = { mobile_feed: 500, site: 500, popout: 500, mobile_web: 500, embed: 500 };
                const r = await breakThenEnd(fake, { latency: 2.5 });
                assert.ok(logged(r, /End-of-break reload: autoplay \(360p\)/), r.lines.join('\n'));
                assert.deepEqual(r.kinds, ['early']);
                assert.deepEqual(r.player.setSrc, [FULL_RELOAD]);
            } finally { await fake.close(); }
        });
    });
}
