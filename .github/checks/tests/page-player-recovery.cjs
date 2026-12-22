'use strict';

const { test } = require('node:test');
const { assert, script, chromium, testBrowsers, hiddenTab, player, drive, errorScreen, savedQuality, until, adBreak, endBreak, COLD, openPlayer, mediaControls, mediaControlsPause, backupAuthsAfter, hideTab, showTab } = require('./page-player-common.cjs');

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
            await fake.expectLine(/^Pub détectée sur \w+ \(mid-roll\)$/);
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

// Phase 2 (backlog A4, A15, A33, A34, A35 in the knowledge file). Written before the fixes, each failed on 38.1.2 for the
// reason it names. 38.2.0 brings A4, A15, A33 and A34. 39.1.0 brings A35.

for (const [name, executablePath] of testBrowsers({ firstOnly: true })) {
    test(`${name}: player recovery (38.2.0 and 39.1.0)`, { timeout: 300000 }, async t => {
        const browser = await chromium.launch({ executablePath, headless: true });
        t.after(() => browser.close());

        await t.test('A15: Twitch\'s player worker reports an error but keeps polling and playing: the stream is left alone', async () => {
            const fake = await openPlayer(browser);
            try {
                await fake.throwInWorker();
                // Longer than the 5 s the script watches the picture before deciding (ryanbr 68.5.19, TTV-AB 28.0.2).
                await fake.pause(7000);
                assert.deepEqual((await player(fake)).setSrc, [], 'a playing stream is not reloaded');
            } finally { await fake.close(); }
        });

        await t.test('a secondary worker error or a late message cannot reload the active player', async () => {
            const fake = await openPlayer(browser, { storage: { matteo12sa_workerErrorWatch: 'false' } });
            try {
                await fake.page.waitForFunction(() => document.querySelector('video').__tasIntentHooked);
                const result = await fake.page.evaluate(() => {
                    const address = URL.createObjectURL(new Blob(['self.fixture = true;'], { type: 'text/javascript' }));
                    const other = new Worker(address);
                    URL.revokeObjectURL(address);
                    other.dispatchEvent(new MessageEvent('message', { data: { key: 'ReloadPlayer', kind: 'early' } }));
                    other.dispatchEvent(new ErrorEvent('error', { message: 'secondary' }));
                    other.terminate();
                    const current = window.__fixture.worker;
                    const before = window.__player.setSrc.length;
                    current.dispatchEvent(new ErrorEvent('error', { message: 'active' }));
                    return [before, window.__player.setSrc.length];
                });
                assert.deepEqual(result, [0, 1]);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('a delayed worker error is cancelled when a new worker takes over the same video', async () => {
            const fake = await openPlayer(browser);
            try {
                await fake.page.waitForFunction(() => document.querySelector('video').__tasIntentHooked);
                const result = await fake.page.evaluate(() => {
                    const core = document.getElementById('root').__reactContainer$fixture.child.stateNode.props.mediaPlayerInstance.core;
                    const first = core.worker;
                    let check;
                    const original = window.setTimeout;
                    try {
                        window.setTimeout = (fn, ms, ...args) => {
                            if (ms === 5000) { check = fn; return 0; }
                            return original(fn, ms, ...args);
                        };
                        first.dispatchEvent(new ErrorEvent('error', { message: 'before switch' }));
                    } finally { window.setTimeout = original; }
                    const address = URL.createObjectURL(new Blob(['self.fixture = true;'], { type: 'text/javascript' }));
                    core.worker = new Worker(address);
                    URL.revokeObjectURL(address);
                    check();
                    first.terminate();
                    first.dispatchEvent(new MessageEvent('message', { data: { key: 'ReloadPlayer', kind: 'early' } }));
                    core.worker.terminate();
                    return window.__player.setSrc.length;
                });
                assert.equal(result, 0);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('A15 guard: a worker that errors, then goes quiet with the picture stuck, is still replaced', async () => {
            const fake = await openPlayer(browser);
            try {
                await fake.autoPoll(0);
                await drive(fake, { stalled: true, readyState: 2 });
                // Without the error, nothing replaces this player within 9 s (checked 2 Dec 2026): the guard rests on
                // the worker-error path alone, not on the page's stall watch.
                await fake.throwInWorker();
                await until(fake, 'the dead player is replaced', p => p.setSrc.length > 0, 9000);
            } finally { await fake.close(); }
        });

        await t.test('40.0.24: the player\'s worker is allowed to feed the video on Edge, until it crashes or the option is off', async () => {
            for (const off of [false, true]) {
                const fake = await openPlayer(browser, { storage: { matteo12sa_workerErrorWatch: 'false', ...(off && { matteo12sa_videoOutsidePage: 'false' }) } });
                try {
                    await fake.page.waitForFunction(() => document.querySelector('video').__tasIntentHooked);
                    const result = await fake.page.evaluate(async () => {
                        const config = { features: { other: 1, mseInWorkers: { enable: true, supportedBrowsers: { chrome: true, msEdgeChromium: false } } } };
                        const code = 'self.addEventListener("message", e => { if (e.data?.funcName) self.postMessage({ key: "fixture-echo", value: e.data, bytes: e.data.buffer?.byteLength }); });';
                        const address = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
                        const core = document.getElementById('root').__reactContainer$fixture.child.stateNode.props.mediaPlayerInstance.core;
                        const ask = async worker => {
                            const buffer = new ArrayBuffer(8);
                            const answer = new Promise(resolve => worker.addEventListener('message', e => { if (e.data?.key === 'fixture-echo') resolve(e.data); }));
                            worker.postMessage({ id: 1, funcName: 'create', args: [{}, config], buffer }, [buffer]);
                            const { value, bytes } = await answer;
                            return [value.args[1].features.mseInWorkers.supportedBrowsers.msEdgeChromium, value.args[1].features.other, bytes, buffer.byteLength];
                        };
                        const worker = core.worker = new Worker(address), first = await ask(worker);
                        worker.dispatchEvent(new ErrorEvent('error', { message: 'fixture' }));
                        const second = await ask(new Worker(address));
                        URL.revokeObjectURL(address);
                        return { first, second, page: config.features.mseInWorkers.supportedBrowsers.msEdgeChromium, reloads: window.__player.setSrc.length };
                    });
                    assert.deepEqual(result, { first: [!off, 1, 8, 0], second: [false, 1, 8, 0], page: false, reloads: 1 });
                    const back = fake.consoleLines.filter(line => line.includes('retour au mode vidéo habituel demandé pour 24 h'));
                    assert.equal(back.length, off ? 0 : 1);
                    assert.deepEqual(fake.pageErrors, []);
                } finally { await fake.close(); }
            }
        });

        await t.test('40.0.24: a video refused outside the page reloads the page once, then the video stays in the page', async () => {
            const fake = await openPlayer(browser);
            try {
                const setup = message => fake.page.evaluate(message => {
                    const core = document.getElementById('root').__reactContainer$fixture.child.stateNode.props.mediaPlayerInstance.core;
                    core.worker.addEventListener('message', () => {});
                    const post = Object.getPrototypeOf(Object.getPrototypeOf(core.worker)).postMessage, seen = [];
                    const config = { features: { mseInWorkers: { enable: true, supportedBrowsers: { msEdgeChromium: false } } } };
                    Object.getPrototypeOf(Object.getPrototypeOf(core.worker)).postMessage = function (m) { if (m?.funcName) seen.push(m.args[1].features.mseInWorkers.supportedBrowsers.msEdgeChromium); return post.apply(this, arguments); };
                    core.worker.postMessage({ id: 1, funcName: 'create', args: [{}, config] });
                    const gate = document.createElement('div');
                    gate.setAttribute('data-a-target', 'player-overlay-content-gate');
                    gate.textContent = message;
                    document.querySelector('.video-player').appendChild(gate);
                    return seen;
                }, message);
                const loaded = fake.page.waitForEvent('load', { timeout: 15000 });
                assert.deepEqual(await setup('(Erreur 4000)'), [true]);
                await loaded;
                await fake.page.waitForFunction(() => window.__fixture?.worker && document.querySelector('video')?.__tasIntentHooked);
                await fake.page.evaluate(() => { window.__same = true; });
                assert.deepEqual(await setup('(Erreur 4000)'), [false]);
                await fake.pause(5000);
                assert.equal(await fake.page.evaluate(() => window.__same), true, 'no second page reload');
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('A33: identifiers seen on another service\'s GraphQL request are never used for the backup tokens', async () => {
            const fake = await openPlayer(browser, { storage: COLD });
            try {
                const sent = await backupAuthsAfter(fake, 'https://api.example.com/gql', 'OAuth other-service');
                assert.ok(!sent.includes('OAuth other-service'), 'backup tokens asked with: ' + sent.join(', '));
            } finally { await fake.close(); }
        });

        // Strict on purpose: when Twitch refuses a backup token to a viewer of its own (38.5.0), the viewer's own identifier
        // must be on the one asked again (a sub-only stream needs it), with the headers as Twitch writes them (a plain
        // object) or as a Headers object.
        for (const asHeaders of [false, true]) {
            await t.test(`A33 guard: Twitch's own identifiers are used for the backup tokens (headers as ${asHeaders ? 'a Headers object' : 'a plain object'})`, async () => {
                const fake = await openPlayer(browser, { storage: COLD });
                try {
                    // A33 regression: the banner appears before the server rejects the first request.
                    if (!asHeaders) fake.twitch.state.anonymousDelayMs = 450;
                    const sent = await backupAuthsAfter(fake, 'https://gql.twitch.tv/gql', 'OAuth fixture-viewer', { asHeaders });
                    assert.ok(sent.every(a => a === 'OAuth fixture-viewer'), 'backup tokens asked with: ' + sent.join(', '));
                } finally { await fake.close(); }
            });
        }

        await t.test('A34: a pause the viewer makes with the browser\'s media controls while the tab is hidden holds when the tab comes back', async () => {
            const fake = await openPlayer(browser, { before: [hiddenTab, mediaControls] });
            try {
                await hideTab(fake);
                await mediaControlsPause(fake);
                assert.equal((await player(fake)).paused, true);
                await showTab(fake);
                await fake.pause(1000);
                assert.equal((await player(fake)).paused, true, 'still paused');
            } finally { await fake.close(); }
        });

        await t.test('A34 guard: a stream Twitch paused while the tab was hidden plays again when the tab comes back', async () => {
            const fake = await openPlayer(browser, { before: [hiddenTab, mediaControls] });
            try {
                await hideTab(fake);
                // Twitch's own pause: neither input nor media controls from the viewer.
                await fake.page.evaluate(() => document.querySelector('video').pause());
                await showTab(fake);
                await until(fake, 'the stream plays again', p => !p.paused, 3000);
            } finally { await fake.close(); }
        });

        await t.test('A34 guard: a stream the browser paused by itself while the tab was hidden plays again when the tab comes back', async () => {
            const fake = await openPlayer(browser, { before: [hiddenTab, mediaControls] });
            try {
                await hideTab(fake);
                // Not through the media controls (a power saving, for example): no handler is called.
                await fake.page.evaluate(() => window.__browserPause());
                await showTab(fake);
                await until(fake, 'the stream plays again', p => !p.paused, 3000);
            } finally { await fake.close(); }
        });

        await t.test('A4: offline, a dead player is not reloaded; once back online, it is', async () => {
            const fake = await openPlayer(browser);
            try {
                await adBreak(fake);
                await endBreak(fake);
                await until(fake, 'the end-of-break reload', p => p.setSrc.length === 1);
                assert.equal(await fake.page.evaluate(() => navigator.onLine), true);
                await fake.setOffline(true);
                assert.equal(await fake.page.evaluate(() => navigator.onLine), false);
                await errorScreen(fake);
                await fake.pause(5000);
                assert.equal((await player(fake)).setSrc.length, 1, 'no reload while the computer is offline');
                await fake.expectLine(/^Ordinateur hors connexion : pas de rechargement du lecteur$/);
                await fake.setOffline(false);
                assert.equal(await fake.page.evaluate(() => navigator.onLine), true);
                await until(fake, 'the dead player is replaced once back online', p => p.setSrc.length === 2, 6000);
            } finally { await fake.close(); }
        });

        await t.test('39.1: codec reloads on the page, then an old timer must not unmute the next channel', async () => {
            const original = '{"default":"1440p60"}';
            const fake = await openPlayer(browser, { storage: { 'video-quality': original } });
            try {
                await drive(fake, { auto: false, group: '360p30' });
                await fake.postAsEngine({ key: 'ReloadPlayer', kind: 'codec-avc' });
                await until(fake, 'move to AVC', p => p.setSrc.length === 1);
                // A tab may close before the restore timer. Check the real storage as well as the page hook.
                assert.deepEqual(await savedQuality(fake), { read: original, stored: original });
                await fake.pause(600);
                await drive(fake, { group: '1080p60' });
                await fake.postAsEngine({ key: 'ReloadPlayer', kind: 'codec-restore' });
                const after = await until(fake, 'restore source format', p => p.setSrc.length === 2);
                assert.deepEqual(await savedQuality(fake), { read: original, stored: original });
                assert.deepEqual(after.setSrc, [{ isNewMediaPlayerInstance: false, refreshAccessToken: false },
                    { isNewMediaPlayerInstance: true, refreshAccessToken: true }]);
                await fake.page.evaluate(() => {
                    history.pushState({}, '', '/another_channel');
                    document.querySelector('video').muted = true;
                    localStorage.setItem('volume', '0.12');
                });
                await fake.pause(5750);
                assert.equal((await player(fake)).muted, true);
                assert.equal(await fake.page.evaluate(() => localStorage.getItem('volume')), '0.12');
                assert.deepEqual(await savedQuality(fake), { read: original, stored: original });
                await fake.expectLine(/Rechargement du lecteur .*passage en AVC/);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('39.1: a failed automatic play is recovered once, on the same live player', async () => {
            const fake = await openPlayer(browser);
            try {
                await fake.page.evaluate(() => {
                    const video = document.querySelector('video');
                    const play = video.play;
                    video.play = () => { video.play = play; return Promise.reject(new Error('fixture')); };
                });
                await fake.postAsEngine({ key: 'PauseResumePlayer' });
                const recovered = await until(fake, 'recover own failed nudge', p => p.setSrc.length === 1, 9000);
                assert.equal(recovered.paused, false);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

    });

    // 39.7.0: eleven cases of 3 to 7 s each.
    test(`${name}: A35 buffered live recovery`, { timeout: 120000 }, async t => {
        const browser = await chromium.launch({ executablePath, headless: true });
        t.after(() => browser.close());

        for (const action of ['pause', 'still empty']) {
            await t.test('A35: empty buffer after the break, ' + action, async () => {
                const fake = await openPlayer(browser);
                try {
                    await adBreak(fake);
                    await drive(fake, { stalled: true, readyState: 2, networkState: 2, ranges: [] });
                    await fake.pause(1800);
                    await endBreak(fake);
                    await until(fake, 'the break ends', p => !p.banner || !p.banner.shown);
                    assert.equal((await player(fake)).setSrc.length, 0, 'give the first range time to arrive');
                    if (action === 'pause') {
                        await fake.page.evaluate(() => {
                            const p = window.__player;
                            document.querySelector('video').pause();
                            p.ranges = [[p.time + 4, p.time + 10]];
                        });
                        await fake.pause(2100);
                        const after = await player(fake);
                        assert.equal(after.paused, true);
                        assert.deepEqual(after.setSrc, []);
                        assert.equal(after.seeks, 0);
                    } else {
                        await until(fake, 'a reload if no data comes back', p => p.setSrc.length === 1, 3500);
                    }
                    assert.deepEqual(fake.pageErrors, []);
                } finally { await fake.close(); }
            });
        }

        // 39.7.0: a player that plays again by itself during the wait still gets the end-of-break check of its delay behind
        // live (it moves ahead in the video it has downloaded), but only when Twitch's player knows that delay. 39.6.0
        // dropped the check, and the delay piled up during the stall stayed.
        // Astra's review: a delay still too high after the move reloads (the 7 s rule of 38.3.0); one that cannot be read
        // (undefined, null, an exception), or that becomes unreadable between the check and the decision ('flaky'), or a
        // pause does nothing.
        for (const latency of [9, 20, undefined, null, 'throw', 'flaky', 'paused']) {
            await t.test('A35: the player plays again by itself during the wait, delay ' + (typeof latency === 'number' ? latency + ' s' : String(latency)), async () => {
                const fake = await openPlayer(browser);
                try {
                    await adBreak(fake);
                    await drive(fake, { stalled: true, readyState: 2, networkState: 2, ranges: [] });
                    await fake.pause(1800);
                    await endBreak(fake);
                    await until(fake, 'the break ends', p => !p.banner || !p.banner.shown);
                    const seeksBefore = (await player(fake)).seeks;
                    await drive(fake, { stalled: false, readyState: 4, networkState: 1, ranges: null, latency: latency === 'paused' ? 9 : latency });
                    if (latency === 'paused') await fake.page.evaluate(() => window.__browserPause());
                    await fake.pause(3000);
                    const after = await player(fake);
                    assert.equal(after.setSrc.length, latency === 20 ? 1 : 0, latency === 20 ? 'still 13 s behind after the move: reloaded' : 'a playing player is not reloaded');
                    assert.equal(after.seeks - seeksBefore, latency === 9 ? 1 : 0, latency === 9 ? 'moved ahead in the downloaded video' : 'no move');
                    assert.deepEqual(fake.pageErrors, []);
                } finally { await fake.close(); }
            });
        }

        await t.test('A35: keep playable data, then recover the same stall across the end of a break', async () => {
            const fake = await openPlayer(browser);
            try {
                await adBreak(fake);
                const t0 = await fake.page.evaluate(() => {
                    const p = window.__player;
                    Object.assign(p, { stalled: true, readyState: 2, networkState: 2,
                        ranges: [[0, p.time + 3], [p.time + 5, p.time + 12]] });
                    return p.time;
                });
                await fake.pause(2600);
                assert.equal((await player(fake)).seeks, 0, 'do not skip playable video');
                await drive(fake, { ranges: [[t0 + 5, t0 + 5.2], [t0 + 8, t0 + 12]] });
                await fake.pause(800);
                assert.equal((await player(fake)).seeks, 0, 'do not jump over a short fragment');
                await drive(fake, { ranges: [] });
                await endBreak(fake);
                await until(fake, 'the break ends', p => !p.banner || !p.banner.shown);
                await drive(fake, { ranges: [[t0 + 5, t0 + 12]], resumeAt: t0 + 5 });
                await until(fake, 'the same frozen video resumes', p => p.seeks === 1, 2500);
                assert.deepEqual(await fake.page.evaluate(() => window.__player.seeks), [t0 + 5.05]);
                assert.deepEqual((await player(fake)).setSrc, []);
            } finally { await fake.close(); }
        });

        await t.test('A35: during a break, a backup stuck at a hole in its buffer jumps past the hole, without a reload', async () => {
            const fake = await openPlayer(browser);
            try {
                await adBreak(fake);
                const { t0, seeksBefore } = await fake.page.evaluate(() => ({ t0: window.__player.time, seeksBefore: window.__player.seeks.length }));
                const start = await fake.page.evaluate(t0 => {
                    Object.assign(window.__player, { stalled: true, readyState: 2, networkState: 2, ranges: [[0, t0 + 0.2], [t0 + 3, t0 + 12]], resumeAt: t0 + 3 });
                    return Date.now();
                }, t0);
                await until(fake, 'a jump past the hole', p => p.seeks > seeksBefore, 8000);
                const to = await fake.page.evaluate(() => window.__player.seeks[window.__player.seeks.length - 1]);
                const elapsed = await fake.page.evaluate(start => window.__player.seekTimes.at(-1) - start, start);
                t.diagnostic('A35 gap seek in ' + elapsed + ' ms');
                assert.ok(elapsed >= 1100 && elapsed < 3600, 'confirmed gap seek in ' + elapsed + ' ms');
                assert.ok(to >= t0 + 3, 'jumped to ' + to + ', the hole ends at ' + (t0 + 3));
                assert.deepEqual((await player(fake)).setSrc, [], 'no reload needed');
            } finally { await fake.close(); }
        });
    });
}
