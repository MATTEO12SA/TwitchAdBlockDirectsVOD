'use strict';

// 38.3.0: the end of a break a clean backup carried whole, without a reload (study of 4 to 7 Dec 2026). Each test that
// names what 38.2.0 did failed on 38.2.0; the guards pin the cases that keep the reload of 38.2.0.
// First half of its tests; the second is page-player-end-2.cjs.
const { test } = require('node:test');
const { assert, chromium, testBrowsers, segments, player, drive, COLD, openPlayer, FULL_RELOAD, breakThenEnd, logged } = require('./page-player-common.cjs');

for (const [name, executablePath] of testBrowsers({ firstOnly: true })) {
    test(`${name}: end of a break without reload (38.3.0)`, { timeout: 600000 }, async t => {
        const browser = await chromium.launch({ executablePath, headless: true });
        t.after(() => browser.close());
        const debug = { storage: { matteo12sa_debug: '1' } };

        await t.test('a clean backup carried the break, the player plays 2.5 s behind live: it goes on with the live stream, no reload (38.2.0: a reload)', async () => {
            const fake = await openPlayer(browser, debug);
            try {
                const r = await breakThenEnd(fake, { latency: 2.5 });
                assert.deepEqual(r.kinds, ['post-ad']);
                assert.deepEqual(r.player.setSrc, [], 'no reload');
                assert.deepEqual(r.seeks, [], 'no move in the video: it is close enough to live');
                assert.ok(logged(r, /^Retour au direct sans rechargement \(retard 2,5 s\)$/), r.lines.join('\n'));
                assert.equal(r.player.banner?.shown ?? false, false, 'the banner is gone');
                assert.equal(r.player.paused, false);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('two breaks in a row: each ends without a reload (38.2.0: two reloads)', async () => {
            const fake = await openPlayer(browser, debug);
            try {
                const first = await breakThenEnd(fake, { latency: 2.5 });
                await fake.pause(3000);
                const second = await breakThenEnd(fake, { latency: 2.5 });
                assert.deepEqual([first.kinds, second.kinds], [['post-ad'], ['post-ad']]);
                assert.deepEqual(second.player.setSrc, []);
            } finally { await fake.close(); }
        });

        // A player opened with the page plays further behind live than a new one: it moves ahead in its downloaded
        // video, keeping ahead what a new player keeps (1.1 s in low latency, 3.6 s otherwise).
        for (const [latency, ahead, lowLatency, step] of [[3, 2.5, true, 1.4], [9, 6, true, 4.9], [8, 6.3, false, 2.7]]) {
            const mode = lowLatency ? 'low latency' : 'normal latency';
            await t.test(`${mode}, ${latency} s behind live with ${ahead} s downloaded ahead: moves ${step} s ahead, no reload (38.2.0: a reload)`, async () => {
                const fake = await openPlayer(browser, debug);
                try {
                    const r = await breakThenEnd(fake, { latency, set: { ahead, lowLatency } });
                    const after = (latency - step).toFixed(1);
                    assert.deepEqual(r.player.setSrc, [], 'no reload');
                    assert.equal(r.seeks.length, 1, 'one move: ' + JSON.stringify(r.seeks));
                    assert.ok(r.lines.includes(`Moving ${step.toFixed(1)}s ahead in the downloaded video (${latency.toFixed(1)}s → ${after}s behind live)`), r.lines.join('\n'));
                    assert.ok(r.lines.includes(`Retour au direct sans rechargement (retard ${after.replace('.', ',')} s)`), r.lines.join('\n'));
                    assert.equal(r.player.paused, false);
                    assert.deepEqual(fake.pageErrors, []);
                } finally { await fake.close(); }
            });
        }

        await t.test('too little downloaded ahead to move (1.3 s): no move, and no reload at 2.5 s behind live (38.2.0: a reload)', async () => {
            const fake = await openPlayer(browser, debug);
            try {
                const r = await breakThenEnd(fake, { latency: 2.5, set: { ahead: 1.3 } });
                assert.deepEqual(r.kinds, ['post-ad']);
                assert.deepEqual(r.seeks, []);
                assert.deepEqual(r.player.setSrc, []);
            } finally { await fake.close(); }
        });

        // Guards: the reload of 38.2.0 is kept for every end of break the player cannot take as it is.
        for (const [what, latency, ahead] of [['9 s behind live, 1 s downloaded ahead', 9, 1], ['12 s behind live, moving 0.9 s ahead would not be enough', 12, 2]]) {
            await t.test(`${what}: a full reload, no move (38.2.0 reloaded too, without knowing the delay)`, async () => {
                const fake = await openPlayer(browser, debug);
                try {
                    const r = await breakThenEnd(fake, { latency, set: { ahead } });
                    assert.deepEqual(r.player.setSrc, [FULL_RELOAD], JSON.stringify(r.kinds) + '\n' + r.lines.join('\n') + '\n' + fake.pageErrors.join('\n'));
                    assert.ok(r.lines.some(l => l.includes(latency.toFixed(1) + 's behind live — proceeding with reload')), r.lines.join('\n'));
                    assert.ok(!logged(r, /ahead in the downloaded video/), r.lines.join('\n'));
                } finally { await fake.close(); }
            });
        }

        await t.test('guard: delay behind live unknown or absurd (none, -1, 5000, not a number): a full reload', async () => {
            for (const latency of [undefined, -1, 5000, 'x']) {
                const fake = await openPlayer(browser, debug);
                try {
                    const r = await breakThenEnd(fake, { latency });
                    assert.deepEqual(r.player.setSrc, [FULL_RELOAD], 'delay ' + latency);
                } finally { await fake.close(); }
            }
        });

        await t.test('guard: player loading at the end of the break: a full reload', async () => {
            const fake = await openPlayer(browser, debug);
            try {
                const r = await breakThenEnd(fake, { latency: 2.5, beforeEnd: () => drive(fake, { readyState: 2, stalled: true }) });
                assert.ok(r.player.setSrc.length >= 1 && r.player.setSrc[0].isNewMediaPlayerInstance, JSON.stringify(r.player.setSrc));
            } finally { await fake.close(); }
        });

        await t.test('guard: paused by the viewer during the break: still paused, no reload', async () => {
            const fake = await openPlayer(browser, debug);
            try {
                let plays;
                const r = await breakThenEnd(fake, { latency: 2.5, beforeEnd: async () => {
                    await fake.page.click('[data-a-target="player-play-pause-button"]');
                    plays = (await player(fake)).plays;
                } });
                assert.equal(r.player.paused, true);
                assert.equal(r.player.plays, plays, 'play() never called');
                assert.deepEqual(r.player.setSrc, []);
            } finally { await fake.close(); }
        });

        // 40.0.0: blank video ends with the page's check, keeping the place (38.4.0), and no reload while the player plays.
        // The 38.5.0 engine reloaded after a break no backup could carry.
        await t.test('no backup (tokens refused, ad segments blanked): the end-of-break check keeps the place, no reload', async () => {
            const fake = await openPlayer(browser, { storage: { ...debug.storage, ...COLD } });
            try {
                const r = await breakThenEnd(fake, { latency: 2.5, tokens: 500 });
                assert.deepEqual(r.kinds, ['post-ad'], r.lines.join('\n'));
                assert.deepEqual(r.player.setSrc, [], r.lines.join('\n'));
            } finally { await fake.close(); }
        });

        await t.test('every backup has ads (blank video during the break): the end-of-break check keeps the place, no reload', async () => {
            const fake = await openPlayer(browser, debug);
            try {
                const r = await breakThenEnd(fake, { latency: 2.5, backupAds: true });
                assert.deepEqual(r.kinds, ['post-ad'], r.lines.join('\n'));
                assert.deepEqual(r.player.setSrc, [], r.lines.join('\n'));
            } finally { await fake.close(); }
        });
    });
}
