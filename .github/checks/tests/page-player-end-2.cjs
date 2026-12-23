'use strict';

// 38.3.0: the end of a break a clean backup carried whole, without a reload (study of 4 to 7 Dec 2026). Each test that
// names what 38.2.0 did failed on 38.2.0; the guards pin the cases that keep the reload of 38.2.0.
// Second half of its tests; the first is page-player-end.cjs.
const { test } = require('node:test');
const CHANNEL = new URL(require('./fake-twitch.cjs').USHER).pathname.split('/').pop().replace('.m3u8', '');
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
        // 40.0.0: one engine, the live table: whatever carried the break, the player's numbering goes on, so the break ends
        // with the page's check only (no reload while the player plays). The 38.5.0 engine reloaded when no single clean
        // backup carried the whole break.
        for (const [what, depths] of [
            ['no clean backup at the start of the break, one at its end', [9, 1]],
            ['the backup changes type during the break', [1, 2]],
            ['the same backup type for the whole break', [1, 1]]]) {
            await t.test(`${what}: the end-of-break check only, no reload`, async () => {
                const fake = await openPlayer(browser, debug);
                try {
                    await drive(fake, { latency: 2.5 });
                    const r = await simulatedBreak(fake, depths);
                    // On failure: the whole journal of the case (what each poll of the break gave the player).
                    const detail = run => JSON.stringify(run.kinds) + '\n' + fake.consoleLines.join('\n');
                    assert.deepEqual(r.kinds, ['post-ad'], detail(r));
                    assert.deepEqual(r.player.setSrc, [], detail(r));
                    assert.deepEqual(fake.pageErrors, []);
                } finally { await fake.close(); }
            });
        }

        // 40.0.25, seen on Twitch's player (23 Dec 2026): back from the recording a few seconds before the end of the ad, the
        // player still held 13 s of it when the check came, and was reloaded for its delay. The return does it with one move.
        await t.test('the end of the ad while the player returns from the recording: one move to the live, no reload', async () => {
            const fake = await openPlayer(browser, debug);
            try {
                const at = await fake.page.evaluate(() => window.__player.time);
                await drive(fake, { latency: 13.6, ranges: [[0, at + 14]] });
                await fake.postAsEngine({ key: 'ArchiveReturn', channel: CHANNEL, midroll: true });
                await fake.postAsEngine({ key: 'ReloadPlayer', kind: 'post-ad', keepPlace: true });
                await fake.pause(1200);
                assert.deepEqual((await player(fake)).setSrc, [], fake.consoleLines.join('\n'));
                await drive(fake, { ranges: [[0, at + 17]], latency: 1.5 });
                await fake.pause(1200);
                const seeks = await fake.page.evaluate(() => window.__player.seeks.slice());
                assert.deepEqual(seeks, [at + 15.5], fake.consoleLines.join('\n'));
                assert.deepEqual((await player(fake)).setSrc, []);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        // The end of an ad still listed after its marker left (A41): its segments are blanked; a player that downloaded
        // them has holes in its video and keeps the reload.
        for (const download of [true, false]) {
            await t.test(`the end of the ad stays listed, its blank segments ${download ? 'downloaded: the end-of-break check keeps the place, no reload (38.5.0 engine: a reload)' : 'never downloaded: no reload (38.2.0: a reload)'}`, async () => {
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
                    // The table lists none of those ad segments after the break (nothing to download); the 38.5.0 engine
                    // listed them blanked.
                    assert.ok(served.every(s => s.type !== 'video/mp2t'), 'no ad picture');
                    assert.deepEqual(r.kinds, ['post-ad'], r.lines.join('\n'));
                    assert.deepEqual(r.player.setSrc, [], r.lines.join('\n'));
                } finally { await fake.close(); }
            });
        }

        // 40.0.0: the table fills the break from a backup's HEVC variant (the backups have the stream's ladder), so the
        // player is not moved to AVC: no reload at all (38.5.0 engine: one to AVC, one back to HEVC). A stream whose backups
        // lack its codec is moved to AVC and back: live-table.cjs follows that through the master and the variants.
        await t.test('HEVC stream with HEVC backups: no reload during the break, the end-of-break check only', async () => {
            // The stream is HEVC from the player's first request (the engine keeps the first master).
            const fake = await openFakeTwitch(browser, script, { ...debug, page: playerPage(), worker: false });
            try {
                fake.twitch.state.enhanced = true;
                await fake.useVariant('-1440p60.');
                await fake.autoPoll(300);
                await fake.pause(1500);
                await drive(fake, { latency: 2.5 });
                fake.twitch.state.mainAds = true;
                await until(fake, 'the banner shows during the break', p => p.banner && p.banner.shown, 10000);
                await fake.pause(4000);
                assert.deepEqual((await player(fake)).setSrc, [], 'no reload during the break');
                const r = await endAndCollect(fake);
                assert.deepEqual(r.kinds, ['post-ad'], r.lines.join('\n'));
                assert.deepEqual(r.player.setSrc, [], r.lines.join('\n'));
            } finally { await fake.close(); }
        });

        await t.test('guard: matteo12sa_nativeAdEnd = false: a full reload at the end of every break, as in 38.2.0', async () => {
            const fake = await openPlayer(browser, { storage: { matteo12sa_debug: '1', matteo12sa_nativeAdEnd: 'false' } });
            try {
                const r = await breakThenEnd(fake, { latency: 2.5 });
                assert.deepEqual(r.kinds, ['forced-ad-end']);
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

        await t.test('the 360p backup (autoplay) carried the break: the page\'s own quality comes back with no reload (38.5.0 engine: a full reload)', async () => {
            const fake = await openPlayer(browser, { storage: { ...debug.storage, ...COLD } });
            try {
                // Every Source type is refused: the engine falls back to the 360p one.
                fake.twitch.state.fail.gql = { mobile_feed: 500, site: 500, popout: 500, mobile_web: 500, embed: 500 };
                const r = await breakThenEnd(fake, { latency: 2.5 });
                assert.deepEqual(r.kinds, ['post-ad'], r.lines.join('\n'));
                assert.deepEqual(r.player.setSrc, [], r.lines.join('\n'));
            } finally { await fake.close(); }
        });
    });
}
