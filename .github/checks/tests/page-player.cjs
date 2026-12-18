'use strict';

// The page side of the live engine, end to end: the whole userscript in a real browser, on a fake Twitch page whose
// player is built the way the script finds Twitch's (React fiber under #root, a media player with core.state, a
// player state with setSrc), with a real <video> whose playback the test drives (playing, stalled, paused, empty) and
// real input on the player's buttons. The player's worker is the fake one of fake-twitch.cjs, rebuilt by the script
// with the real engine, so an ad break, its end and the reload request all come from the engine itself.
// Split in four files on 9 Dec 2026 (about 11 min in one file, about 3 min in four run at the same time); their shared
// helpers are in page-player-common.cjs.
const { test } = require('node:test');
const { assert, script, chromium, testBrowsers, segments, hiddenTab, player, drive, errorScreen, savedQuality, until, adBreak, endBreak, COLD, openPlayer, mediaControls, mediaControlsPause, backupAuthsAfter, hideTab, showTab } = require('./page-player-common.cjs');

for (const [name, executablePath] of testBrowsers({ firstOnly: true })) {
    test(`${name}: page side against a fake Twitch player`, { timeout: 480000 }, async t => {
        const browser = await chromium.launch({ executablePath, headless: true });
        t.after(() => browser.close());

        await t.test('end of a break: one reload with a new player and a new token, "Pub bloquée" shown during the break only', async () => {
            const fake = await openPlayer(browser);
            try {
                await adBreak(fake);
                const during = await player(fake);
                assert.deepEqual(during.banner, { text: 'Pub bloquée', shown: true });
                assert.deepEqual(during.setSrc, [], 'no reload during a break a clean backup carries');
                await endBreak(fake);
                const after = await until(fake, 'a reload at the end of the break', p => p.setSrc.length > 0);
                assert.deepEqual(after.setSrc, [{ isNewMediaPlayerInstance: true, refreshAccessToken: true }]);
                await until(fake, 'the banner goes away', p => !p.banner || !p.banner.shown);
                await fake.pause(2500);
                assert.equal((await player(fake)).setSrc.length, 1, 'one reload only');
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('quality: on "Auto" nothing is saved by the reload, a quality the viewer chose stays saved', async () => {
            // Auto (a fresh profile saves nothing): the reload must not turn the quality playing into a choice (A23).
            const auto = await openPlayer(browser);
            try {
                await adBreak(auto);
                await endBreak(auto);
                await until(auto, 'the end-of-break reload', p => p.setSrc.length > 0);
                await auto.pause(3500);
                assert.deepEqual(await savedQuality(auto), { read: null, stored: null });
            } finally { await auto.close(); }
            // 480p chosen by the viewer: kept as it is.
            const chosen = await openPlayer(browser, { storage: { 'video-quality': '{"default":"480p30"}' } });
            try {
                await drive(chosen, { auto: false, group: '480p30' });
                await adBreak(chosen);
                await endBreak(chosen);
                await until(chosen, 'the end-of-break reload', p => p.setSrc.length > 0);
                await chosen.pause(3500);
                assert.deepEqual(await savedQuality(chosen), { read: '{"default":"480p30"}', stored: '{"default":"480p30"}' });
            } finally { await chosen.close(); }
        });

        await t.test('quality: a choice Twitch removed stays removed after the next reload', async () => {
            const fake = await openPlayer(browser, { storage: { 'video-quality': '{"default":"720p60"}' } });
            try {
                await drive(fake, { auto: true });
                // Twitch drops the saved choice (the viewer went back to Auto).
                await fake.page.evaluate(() => localStorage.removeItem('video-quality'));
                assert.deepEqual(await savedQuality(fake), { read: null, stored: null });
                await adBreak(fake);
                await endBreak(fake);
                await until(fake, 'the end-of-break reload', p => p.setSrc.length > 0);
                await fake.pause(3500);
                assert.deepEqual(await savedQuality(fake), { read: null, stored: null }, 'the old choice must not come back');
            } finally { await fake.close(); }
        });

        await t.test('sound: muted by the viewer stays muted after the reload, muted by Twitch is undone', async () => {
            const viewer = await openPlayer(browser);
            try {
                await viewer.page.click('[data-a-target="player-mute-unmute-button"]');
                assert.equal((await player(viewer)).muted, true);
                await drive(viewer, { reloadMutes: true });
                await adBreak(viewer);
                await endBreak(viewer);
                await until(viewer, 'the end-of-break reload', p => p.setSrc.length > 0);
                await viewer.pause(4000);
                assert.equal((await player(viewer)).muted, true, 'the viewer\'s mute is kept');
            } finally { await viewer.close(); }
            const twitchMute = await openPlayer(browser);
            try {
                await drive(twitchMute, { reloadMutes: true });
                await adBreak(twitchMute);
                await endBreak(twitchMute);
                await until(twitchMute, 'the end-of-break reload', p => p.setSrc.length > 0);
                await until(twitchMute, 'the sound comes back after Twitch\'s silent re-mute', p => p.muted === false, 6000);
            } finally { await twitchMute.close(); }
            // 39.7.0: the mouse wheel over the player during the reload (the viewer scrolls the page) is no mute of the
            // viewer's. 39.1.0 to 39.6.0 stopped putting the sound back after any click or wheel on the player then.
            const scrolled = await openPlayer(browser);
            try {
                await drive(scrolled, { reloadMutes: true });
                await adBreak(scrolled);
                await endBreak(scrolled);
                await until(scrolled, 'the end-of-break reload', p => p.setSrc.length > 0);
                await scrolled.page.evaluate(() => document.querySelector('video').dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 })));
                await until(scrolled, 'the sound comes back after a scroll over the player during the reload', p => p.muted === false, 6000);
            } finally { await scrolled.close(); }
            // 39.7.0 (Astra's review): Twitch's re-mute comes more than 1 s after the script's own mute, with the mouse
            // wheel over the player just before it. The wheel never mutes: the sound comes back.
            const late = await openPlayer(browser);
            try {
                await drive(late, { reloadMutes: true, reloadMuteDelay: 800 });
                await adBreak(late);
                await endBreak(late);
                await until(late, 'the end-of-break reload', p => p.setSrc.length > 0);
                await late.page.evaluate(() => document.querySelector('video').dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 })));
                await late.pause(2000);
                await until(late, 'the sound comes back after a late re-mute following a scroll', p => p.muted === false, 5000);
            } finally { await late.close(); }
        });

        await t.test('quality: a fixed quality the viewer never saved is not left saved after the reload', async () => {
            const fake = await openPlayer(browser);
            try {
                await drive(fake, { auto: false, group: '720p60' });
                await fake.page.evaluate(() => localStorage.removeItem('video-quality'));
                await adBreak(fake);
                await endBreak(fake);
                await until(fake, 'the end-of-break reload', p => p.setSrc.length > 0);
                await fake.pause(3500);
                assert.deepEqual(await savedQuality(fake), { read: null, stored: null }, 'the quality the script set for the reload is taken back');
            } finally { await fake.close(); }
        });

        await t.test('settings: one Twitch resets during the reload is put back, unless the viewer acted on the player meanwhile', async () => {
            for (const viewerActs of [false, true]) {
                const fake = await openPlayer(browser);
                try {
                    await fake.page.evaluate(() => localStorage.setItem('lowLatencyModeEnabled', 'true'));
                    await adBreak(fake);
                    await endBreak(fake);
                    await until(fake, 'the end-of-break reload', p => p.setSrc.length > 0);
                    await fake.page.evaluate(viewerActs => {
                        if (viewerActs) document.querySelector('.video-player').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
                        localStorage.setItem('lowLatencyModeEnabled', 'false');
                    }, viewerActs);
                    await fake.pause(3500);
                    const stored = await fake.page.evaluate(() => Storage.prototype.getItem.call(localStorage, 'lowLatencyModeEnabled'));
                    assert.equal(stored, viewerActs ? 'false' : 'true', viewerActs ? 'the viewer\'s newer choice is kept' : 'Twitch\'s reset is undone');
                } finally { await fake.close(); }
            }
        });

        await t.test('pause: a player the viewer paused is not restarted, even right after a nudge of the script', async () => {
            const fake = await openPlayer(browser);
            try {
                await fake.page.click('[data-a-target="player-play-pause-button"]');
                const paused = await player(fake);
                assert.equal(paused.paused, true);
                await fake.postAsEngine({ key: 'ReloadPlayer' });
                await fake.pause(2500);
                const after = await player(fake);
                assert.equal(after.paused, true, 'still paused');
                assert.equal(after.plays, paused.plays, 'play() never called');
                assert.deepEqual(after.setSrc, []);
            } finally { await fake.close(); }
            // The script nudged the player (pause/play) a few seconds before the viewer paused: within 10 s of its own
            // nudge, the script retries play on a player it finds paused, unless the viewer paused it.
            const nudged = await openPlayer(browser);
            try {
                await nudged.postAsEngine({ key: 'PauseResumePlayer' });
                await nudged.pause(3000);
                await nudged.page.click('[data-a-target="player-play-pause-button"]');
                const paused = await player(nudged);
                assert.equal(paused.paused, true);
                await nudged.postAsEngine({ key: 'PauseResumePlayer' });
                await nudged.pause(1500);
                const after = await player(nudged);
                assert.equal(after.paused, true, 'still paused after the next request');
                assert.equal(after.plays, paused.plays, 'play() never called');
            } finally { await nudged.close(); }
        });

        await t.test('one monitoring chain: tab returns do not multiply the player checks', async () => {
            const fake = await openPlayer(browser);
            try {
                const rate = async () => {
                    const from = await fake.page.evaluate(() => window.__player.videoReads);
                    await fake.pause(3000);
                    return (await fake.page.evaluate(() => window.__player.videoReads)) - from;
                };
                const before = await rate();
                // Ten returns to the tab, as a viewer switching tabs does.
                await fake.page.evaluate(() => { for (let i = 0; i < 10; i++) document.dispatchEvent(new Event('visibilitychange')); });
                await fake.pause(500);
                const after = await rate();
                assert.ok(before > 0, 'the monitor reads the player');
                assert.ok(after <= before * 1.5 + 3, 'player checks per 3 s: ' + before + ' before, ' + after + ' after 10 tab returns');
            } finally { await fake.close(); }
        });

        await t.test('loading circle during a stripped break: one reload; none while every backup has ads', async () => {
            // No backup token (500): the engine blanks the ad segments; a player stuck loading then gets a reload from the
            // page (the engine may ask one of its own first: the page's is told apart by its journal line, and comes
            // once 15 s have passed since the last reload).
            const stripped = await openPlayer(browser, { storage: { matteo12sa_debug: '1', ...COLD } });
            try {
                await adBreak(stripped, { tokens: 500 });
                await drive(stripped, { stalled: true, readyState: 2, networkState: 2 });
                // The engine's own reload, if any, plays again for a while: the player is stuck again right after.
                const restall = setInterval(() => drive(stripped, { stalled: true, readyState: 2, networkState: 2 }).catch(() => {}), 1000);
                try {
                    await stripped.expectLine(/Loading circle detected during ad break/, 25000);
                } finally { clearInterval(restall); }
                const after = await player(stripped);
                assert.ok(after.setSrc.length > 0 && after.setSrc[after.setSrc.length - 1].isNewMediaPlayerInstance, 'a full reload: ' + JSON.stringify(after.setSrc));
            } finally { await stripped.close(); }
            // Every backup has ads: a reload would only start another preroll, so the player is left alone.
            const allAds = await openPlayer(browser);
            try {
                await adBreak(allAds, { backupAds: true });
                await drive(allAds, { stalled: true, readyState: 2, networkState: 2 });
                await allAds.pause(6000);
                assert.deepEqual((await player(allAds)).setSrc, [], 'no reload while every backup has ads');
            } finally { await allAds.close(); }
        });

        await t.test('frozen picture after a break (sound runs, no new frame): nudged in a visible tab, left alone in a hidden one that Twitch still sees visible', async () => {
            for (const hide of [false, true]) {
                const fake = await openPlayer(browser, { before: [hiddenTab] });
                try {
                    await adBreak(fake);
                    await endBreak(fake);
                    await until(fake, 'the end-of-break reload', p => p.setSrc.length > 0);
                    await fake.pause(800);
                    if (hide) {
                        await fake.page.evaluate(() => window.__setHidden(true));
                        // Twitch would drop a hidden tab to 360p: it is told the tab is visible.
                        assert.deepEqual(await fake.page.evaluate(() => [document.hidden, document.visibilityState]), [false, 'visible']);
                    }
                    const before = await player(fake);
                    await drive(fake, { framesFrozen: true });
                    if (!hide) {
                        await until(fake, 'a pause/play nudge for the frozen picture', p => p.pauses > before.pauses, 9000);
                    } else {
                        // Long enough for a nudge at the hidden tab's slower checks (one every 1.8 s, six in a row).
                        await fake.pause(12000);
                        const after = await player(fake);
                        assert.equal(after.pauses, before.pauses, 'no nudge in a hidden tab');
                        assert.equal(after.setSrc.length, before.setSrc.length, 'no reload in a hidden tab');
                    }
                } finally { await fake.close(); }
            }
        });

        await t.test('dead player after our reload: replaced with a new instance once the error screen holds 2 s', async () => {
            const fake = await openPlayer(browser);
            try {
                await adBreak(fake);
                await endBreak(fake);
                await until(fake, 'the end-of-break reload', p => p.setSrc.length === 1);
                await errorScreen(fake);
                const after = await until(fake, 'the dead player is replaced', p => p.setSrc.length === 2, 6000);
                assert.deepEqual(after.setSrc[1], { isNewMediaPlayerInstance: true, refreshAccessToken: true });
                await fake.expectLine(/^Le lecteur est bloqué \(erreur 2000\) : nouveau rechargement$/);
            } finally { await fake.close(); }
        });

        await t.test('VOD: a reload request does not touch the playback position or speed', async () => {
            const vod = await openPlayer(browser, { content: 'archive' });
            try {
                await drive(vod, { ahead: 40 });
                await vod.postAsEngine({ key: 'ReloadPlayer', kind: 'early' });
                await vod.pause(4000);
                const after = await player(vod);
                assert.equal(after.seeks, 0, 'no jump on a VOD');
                assert.equal(after.rate, 1, 'normal speed on a VOD');
            } finally { await vod.close(); }
            // The live counterpart: 40 s behind the live edge after a reload, the player is brought back to it.
            const live = await openPlayer(browser);
            try {
                await drive(live, { ahead: 40 });
                await live.postAsEngine({ key: 'ReloadPlayer', kind: 'early' });
                await until(live, 'the live player jumps back to the live edge', p => p.seeks > 0, 6000);
            } finally { await live.close(); }
        });

        await t.test('another vaft already active: this one stands down, and the playlists are left to it', async () => {
            const fake = await openPlayer(browser, { before: ['window.twitchAdSolutionsVersion = 100;'] });
            try {
                await fake.expectLine(/^Un autre script VAFT est déjà actif : ce moteur reste en veille/);
                fake.twitch.state.mainAds = true;
                await fake.pause(1500);
                const leaked = await fake.page.evaluate(() => [...window.__fixture.messages].reverse().find(m => m && m.key === 'fixture-playlist'));
                // The fake worker polls on its own; ask it once more to be sure to read a playlist served during the ad.
                const polled = leaked && /\/ad-/.test(leaked.text) ? leaked : await fake.poll();
                assert.ok(segments(polled.text).some(s => s.includes('/ad-')), 'the engine stayed off');
            } finally { await fake.close(); }
            // And this one stands at a number above every fork's, so a vaft loading after it stands down too.
            const first = await openPlayer(browser);
            try {
                assert.equal(await first.page.evaluate(() => window.twitchAdSolutionsVersion), 9999);
            } finally { await first.close(); }
        });

        await t.test('the page\'s own access token is asked as "popout"; a body that is not JSON goes out as it is', async () => {
            const fake = await openPlayer(browser);
            try {
                const ask = body => fake.page.evaluate(body => fetch('https://gql.twitch.tv/gql', { method: 'POST', headers: { 'Client-ID': 'fixture' }, body })
                    .then(r => r.status, e => 'error: ' + e.message), body);
                const from = fake.twitch.state.gql.length;
                assert.equal(await ask(JSON.stringify({ operationName: 'PlaybackAccessToken', variables: { playerType: 'site', login: 'fixture_channel' } })), 200);
                assert.deepEqual(fake.twitch.state.gql.slice(from), ['popout']);
                assert.equal(await ask('PlaybackAccessToken {not json'), 200);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });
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
