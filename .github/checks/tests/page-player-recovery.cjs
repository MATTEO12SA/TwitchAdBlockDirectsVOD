'use strict';

const { test } = require('node:test');
const { chromium, testBrowsers, assert, openPlayer, drive, player, until, adBreak, endBreak } = require('./page-player-common.cjs');

for (const [name, executablePath] of testBrowsers({ firstOnly: true })) {
    test(name + ': Auto bitrate reaches the right video worker before load even when the timer missed the player', async t => {
        const browser = await chromium.launch({ executablePath, headless: true });
        t.after(() => browser.close());
        const fake = await openPlayer(browser, { before: [`
            Object.defineProperty(navigator, 'connection', {value: {downlink: 10, effectiveType: '4g'}});
            window.__sent = [];
            const post = Worker.prototype.postMessage;
            Worker.prototype.postMessage = function(message) {
                if (message?.funcName) window.__sent.push(message.funcName);
                return post.apply(this, arguments);
            };
        `] });
        try {
            const result = await fake.page.evaluate(() => {
                const player = document.getElementById('root').__reactContainer$fixture.child.stateNode.props.mediaPlayerInstance;
                const worker = window.__fixture.worker;
                player.getQuality = () => ({ group: '' });
                player.setAutoInitialBitrate = rate => worker.postMessage({funcName: 'setAutoInitialBitrate', args: [rate]});
                const send = () => worker.postMessage({funcName: 'load'});
                player.core.worker = {};
                send();
                player.core.worker = worker;
                localStorage.setItem('video-quality', '{"default":"480p30"}');
                send();
                localStorage.removeItem('video-quality');
                send();
                send();
                const buf = new ArrayBuffer(8);
                worker.postMessage({funcName: 'other', buf}, [buf]);
                return {sent: window.__sent, transferred: buf.byteLength === 0};
            });
            assert.deepEqual(result.sent, ['load', 'load', 'setAutoInitialBitrate', 'load', 'load', 'other']);
            assert.equal(result.transferred, true);
            assert.deepEqual(fake.pageErrors, []);
        } finally { await fake.close(); }
    });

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
                    await fake.poll();
                    await until(fake, 'early end received during restart', p => !p.banner.shown);
                    await fake.pause(1600);
                    assert.equal((await player(fake)).setSrc.length, 1, fake.consoleLines.join('\n'));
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
            // A late post-ad can arrive after the new instance already plays.
            // Waiting for that state makes the Chromium timing race deterministic.
            await fake.page.waitForFunction(() => window.__player.readyState >= 3 && !window.__player.stalled);
            await fake.poll();
            await until(fake, 'live again', p => !p.banner.shown);
            await fake.pause(1600);
            assert.equal((await player(fake)).setSrc.length, 1, fake.consoleLines.join('\n'));
            // A new break on the same player still gets its own end-of-break check.
            await fake.autoPoll(300);
            await adBreak(fake);
            await endBreak(fake);
            await until(fake, 'next break still gets the usual reload for unknown latency', p => p.setSrc.length === 2);
            assert.deepEqual(fake.pageErrors, []);
        } finally { await fake.close(); }
    });
}
