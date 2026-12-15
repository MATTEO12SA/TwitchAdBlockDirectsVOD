'use strict';

const { test } = require('node:test');
const { chromium, testBrowsers, assert, openPlayer, drive, player, until, adBreak, endBreak } = require('./page-player-common.cjs');

for (const [name, executablePath] of testBrowsers({ firstOnly: true })) {
    test(name + ': stalled midroll, distinguish an automatic pause from a viewer pause', { timeout: 40000 }, async t => {
        const browser = await chromium.launch({ executablePath, headless: true });
        t.after(() => browser.close());
        await Promise.all([true, false].map(async manual => {
            const fake = await openPlayer(browser);
            try {
                await adBreak(fake, { backupAds: true });
                await fake.expectLine(/Aucun flux de secours/, 9000);
                await fake.autoPoll(0);
                await drive(fake, { stalled: true, readyState: 2, networkState: 2, ahead: 0 });
                if (manual) await fake.page.click('[data-a-target="player-play-pause-button"]');
                else await fake.page.evaluate(() => window.__browserPause());
                await fake.pause(800);
                assert.equal((await player(fake)).paused, true);
                await endBreak(fake);
                if (manual) {
                    await fake.pause(10500);
                    assert.equal((await player(fake)).paused, true);
                    assert.deepEqual((await player(fake)).setSrc, []);
                } else {
                    await until(fake, 'automatic pause recovered', p => !p.paused && p.setSrc.length === 1, 12000);
                    await fake.expectLine(/direct disponible, lecteur bloqué après la pub/);
                }
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        }));
    });
    test(name + ': midroll, clean mobile_feed then all backups carry ads, player stops polling', { timeout: 50000 }, async t => {
        const browser = await chromium.launch({ executablePath, headless: true });
        t.after(() => browser.close());
        const fake = await openPlayer(browser);
        try {
            await adBreak(fake);
            await fake.expectLine(/mid-roll/);
            await fake.expectLine(/flux de secours : mobile_feed/);
            fake.twitch.state.backupAds = true;
            await fake.expectLine(/Aucun flux de secours/, 10000);
            await fake.page.waitForFunction(() => window.__fixture.messages.some(m => m.allBackupsAdLaden), null, { timeout: 8000 });
            await fake.autoPoll(0);
            await drive(fake, { stalled: true, readyState: 2, networkState: 2, ahead: 0 });
            await fake.pause(10500);
            assert.deepEqual((await player(fake)).setSrc, [], 'no reload while the main playlist still contains ads');
            await fake.page.waitForFunction(() => window.__fixture.messages.some(m =>
                m.key === 'SilentBreakStatus' && m.status === 'ad'), null, { timeout: 5000 });
            await endBreak(fake);
            await until(fake, 'recover even without another player poll', p => p.setSrc.length === 1, 12000);
            await fake.expectLine(/direct disponible, lecteur bloqué après la pub/);
            assert.equal((await player(fake)).setSrc[0].isNewMediaPlayerInstance, true);
            await fake.autoPoll(300);
            await until(fake, 'live again', p => !p.banner.shown);
            await fake.pause(1200);
            assert.equal((await player(fake)).setSrc.length, 1);
            assert.deepEqual(fake.pageErrors, []);
        } finally { await fake.close(); }
    });
}
