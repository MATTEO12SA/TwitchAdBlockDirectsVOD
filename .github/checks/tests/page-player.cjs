'use strict';

// The page side of the live engine, end to end: the whole userscript in a real browser, on a fake Twitch page whose
// player is built the way the script finds Twitch's (React fiber under #root, a media player with core.state, a
// player state with setSrc), with a real <video> whose playback the test drives (playing, stalled, paused, empty) and
// real input on the player's buttons. The player's worker is the fake one of fake-twitch.cjs, rebuilt by the script
// with the real engine, so an ad break, its end and the reload request all come from the engine itself.
// Recovery and buffered-gap scenarios run in page-player-recovery.cjs. Both files use page-player-common.cjs.
const { test } = require('node:test');
const { assert, script, chromium, testBrowsers, segments, hiddenTab, player, drive, errorScreen, savedQuality, until, adBreak, endBreak, COLD, openPlayer } = require('./page-player-common.cjs');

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
                await fake.expectLine(/^Le lecteur est bloqué \(erreur 2000\) : rechargement automatique$/);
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

        await t.test('a live channel is asked without its opening ad, unless Twitch refuses or the option is off', async () => {
            const allowed = '{"authorization":{"forbidden":false}}', refused = '{"authorization":{"forbidden":true}}';
            // Refused as embed only: noted for this channel. Refused both ways: the channel itself is closed, nothing is noted.
            for (const [embed, usual, off, expected] of [[allowed, allowed, false, ['embed']], [refused, allowed, false, ['embed', 'popout+device']],
                [refused, refused, false, ['embed', 'popout+device']], [allowed, allowed, true, ['popout+device']]]) {
                const fake = await openPlayer(browser, off ? { before: ["localStorage.setItem('matteo12sa_openingWithoutAd', 'false');"] } : {});
                try {
                    const state = fake.twitch.state, from = state.gql.length;
                    state.pageToken = type => type === 'embed' ? embed : usual;
                    const status = await fake.page.evaluate(() => fetch('https://gql.twitch.tv/gql', { method: 'POST',
                        headers: { 'Client-ID': 'fixture', 'X-Device-Id': 'fixture-device', Authorization: 'OAuth fixture' },
                        body: JSON.stringify({ operationName: 'PlaybackAccessToken', variables: { isLive: true, isVod: false, vodID: '', playerType: 'site', login: 'fixture_channel' } })
                    }).then(async r => r.status + ' ' + (await r.json()).data.streamPlaybackAccessToken.signature, e => 'error: ' + e.message));
                    assert.equal(status, '200 fixture');
                    assert.deepEqual(state.gql.slice(from).map((type, i) => type + (state.gqlHeaders[from + i]['x-device-id'] ? '+device' : '')), expected);
                    assert.ok(state.gqlAuth.slice(from).every(auth => auth === 'OAuth fixture'), 'still signed in');
                    const line = /^Lancement sans pré-roll impossible sur fixture_channel/;
                    if (embed === refused && usual === allowed) await fake.expectLine(line);
                    else if (usual === refused) assert.ok(!await fake.waitForLine(line, 1000), 'a closed channel is not a refusal');
                    assert.deepEqual(fake.pageErrors, []);
                } finally { await fake.close(); }
            }
        });
    });
}
