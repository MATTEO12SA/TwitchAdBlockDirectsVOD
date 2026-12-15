'use strict';

// Live engine, end to end, against a fake Twitch served by the test itself (no request leaves the machine).
// The page creates a player worker from a blob URL as Twitch does; the userscript's Worker hook rebuilds it with the
// engine's code, so everything the real worker carries (serialized functions, options, message relay) runs here.
// The fake Twitch and the fake player worker are in fake-twitch.cjs. The fake worker plays the player's part: it
// reads the master playlist, then polls the media playlist and posts back what it received, and downloads segments
// on demand. Each phase changes what the fake servers answer: clean live, a stitched ad, a backup stream with or
// without ads, a "stream shrinks" marker. When Twitch misbehaves: live-faults.cjs; the page side: page-player.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { source: script, loadChromium, testBrowsers } = require('./helpers.cjs');
const { WEAVER, USHER, USHER_VOD, VOD_WEAVER, openFakeTwitch, segments, prefetches, allLive, sequenceOf, servedBackupFor } = require('./fake-twitch.cjs');
const chromium = loadChromium();

for (const [name, executablePath] of testBrowsers({ firstOnly: true })) {
    test(`${name}: live engine against a fake Twitch`, { timeout: 180000 }, async t => {
        const browser = await chromium.launch({ executablePath, headless: true });
        t.after(() => browser.close());
        const fake = await openFakeTwitch(browser, script);
        const { twitch } = fake;

        await t.test('the worker is rebuilt with the engine, and a clean live playlist reaches the player as served', async () => {
            const first = await fake.poll();
            assert.equal(first.key, 'fixture-playlist', first.text);
            assert.equal(first.text, twitch.state.served[first.url]);
            assert.ok(allLive(first.text));
            const second = await fake.poll();
            assert.equal(second.text, twitch.state.served[second.url]);
            // Nothing says ad, nothing reloads the player.
            const sent = await fake.messages();
            assert.ok(!sent.some(m => m.hasAds === true || m.key === 'ReloadPlayer'), JSON.stringify(sent));
            assert.ok((await fake.download(segments(second.text))).every(s => s.type === 'video/mp2t'), 'live segments come from the server');
            assert.deepEqual(fake.pageErrors, []);
        });

        await t.test('a stitched ad is replaced by a clean backup stream, with the banner and the console lines', async () => {
            twitch.state.mainAds = true;
            const during = await fake.poll();
            assert.equal(during.key, 'fixture-playlist', during.text);
            assert.ok(allLive(during.text), 'no ad segment reaches the player:\n' + during.text);
            assert.doesNotMatch(during.text, /twitch-stitched-ad/);
            // Nor any ad segment announced ahead (low latency): the player fetches those before they are listed.
            assert.deepEqual(prefetches(during.text).filter(p => p.includes('/ad-')), [], 'no ad segment announced ahead');
            assert.ok(twitch.state.gql.length > 0, 'a backup access token was asked through the page');
            assert.ok((await fake.messages()).some(m => m.key === 'UpdateAdBlockBanner' && m.hasAds === true));
            await fake.expectLine(/^Pub détectée sur fixture_channel/);
            await fake.expectLine(/^Pub bloquée, flux de secours : /);
            // The player keeps polling during the break (every 2 s on Twitch; quicker here).
            for (let i = 0; i < 3; i++) {
                await fake.pause(300);
                assert.ok(allLive((await fake.poll()).text), 'still no ad segment on poll ' + (i + 2));
            }
        });

        await t.test('the end of the ad is noticed: player reload asked, banner off, console line', async () => {
            twitch.state.mainAds = false;
            const from = await fake.pollUntilBreakEnds();
            assert.notEqual(from, null, 'a player reload is asked at break end');
            assert.ok((await fake.messages(from)).some(m => m.key === 'UpdateAdBlockBanner' && m.hasAds === false), 'banner switched off');
            await fake.expectLine(/^Fin de la pub \(\d+\.\d s de blocage\)$/);
        });

        await t.test('a backup numbered below the live stream is renumbered onto it by the live sequence, the same way on every poll', async () => {
            await fake.pause(1600);
            // A midroll that starts after 2 live segments; the backups number the stream 10 lower and date it 1.6 s later
            // (by date, 38.1.0 gave them one number too many).
            twitch.state.backupBehind = 10;
            twitch.state.backupSkewMs = 1600;
            twitch.state.mainAdsFrom = 2;
            twitch.state.mainAds = true;
            try {
                for (let i = 0; i < 3; i++) {
                    if (i) await fake.pause(300);
                    const during = await fake.poll();
                    assert.ok(allLive(during.text), 'still the clean backup:\n' + during.text);
                    const served = servedBackupFor(twitch, during.text);
                    assert.ok(served, 'the backup the player got was served by the fake');
                    // The fake numbers the backup 10 lower for the same moments: the player gets the live numbering back.
                    assert.equal(sequenceOf(during.text), sequenceOf(served) + 10, 'poll ' + (i + 1) + ':\n' + during.text);
                    // Twitch's live sequence is already the page's: it stays as served (38.1.0 moved it too).
                    assert.equal(sequenceOf(during.text, 'TWITCH-LIVE-SEQUENCE'), sequenceOf(served, 'TWITCH-LIVE-SEQUENCE'));
                }
            } finally {
                twitch.state.mainAds = false;
                twitch.state.backupBehind = 0;
                twitch.state.backupSkewMs = 0;
                twitch.state.mainAdsFrom = 0;
                await fake.pollUntilBreakEnds();
            }
        });

        await t.test('when every backup also has ads: blank video for each ad segment, sessions kept, no reload mid-break', async () => {
            // Past the 1.5 s that follow a player reload, when the engine only probes one backup type.
            await fake.pause(1600);
            const from = await fake.messageCount();
            twitch.state.mainAds = true;
            twitch.state.backupAds = true;
            try {
                // The first polls may still try backups; the check is on what the player downloads.
                let withAds = null;
                for (let i = 0; i < 6 && !withAds; i++) {
                    const during = await fake.poll();
                    if (segments(during.text).some(s => s.includes('/ad-'))) withAds = during;
                    else await fake.pause(400);
                }
                assert.ok(withAds, 'the playlist lists the ad segments once no backup is clean');
                // The segments announced ahead are ad segments too, and nothing blanks them: they must be gone.
                assert.deepEqual(prefetches(withAds.text), [], 'no segment announced ahead while ads are blanked:\n' + withAds.text);
                // 38.2.0 (A29): nor the ad's own lines, with which the player shows Twitch's ad message over the blank video.
                assert.doesNotMatch(withAds.text, /CLASS="(?:twitch-stitched-ad|twitch-ad-quartile)"/, 'no ad line left on a blanked playlist:\n' + withAds.text);
                const got = await fake.download(segments(withAds.text));
                const ads = got.filter(s => s.url.includes('/ad-'));
                assert.ok(ads.every(s => s.type === 'video/mp4' && s.size > 0), 'every ad segment is replaced:\n' + JSON.stringify(ads));
                assert.ok(got.filter(s => s.url.includes('/live-')).every(s => s.type === 'video/mp2t'), 'live segments still come from the server');
                await fake.expectLine(/^Aucun flux de secours sans pub/);
                // 38.1.0: the ad-laden sessions are kept, so the next polls ask for no new access token (each new
                // one would start its own preroll), and no reload is asked while every type carries ads.
                const tokensAfterFirstPolls = twitch.state.gql.length;
                for (let i = 0; i < 3; i++) {
                    await fake.pause(300);
                    assert.ok(segments((await fake.poll()).text).length > 0);
                }
                assert.equal(twitch.state.gql.length, tokensAfterFirstPolls, 'no new token: ' + JSON.stringify(twitch.state.gql.slice(tokensAfterFirstPolls)));
                const sent = await fake.messages(from);
                assert.ok(!sent.some(m => m.key === 'ReloadPlayer'), 'no reload while every backup has ads: ' + JSON.stringify(sent.filter(m => m.key === 'ReloadPlayer')));
                assert.ok(sent.some(m => m.key === 'UpdateAdBlockBanner' && m.allBackupsAdLaden === true), 'the page is told, so it skips its loading-circle reload');
            } finally {
                // Back to a clean live stream, polled until the break is over, whatever happened above.
                twitch.state.mainAds = false;
                twitch.state.backupAds = false;
                await fake.pollUntilBreakEnds();
            }
        });

        await t.test('the "stream shrinks" marker is removed from a live playlist, segments untouched, and starts no ad break', async () => {
            await fake.pause(1600);
            const from = await fake.messageCount();
            const linesBefore = fake.consoleLines.length;
            twitch.state.maf = true;
            try {
                const withMarker = await fake.poll();
                assert.match(twitch.state.served[withMarker.url], /twitch-maf-ad/);
                assert.doesNotMatch(withMarker.text, /twitch-maf-ad/);
                assert.deepEqual(segments(withMarker.text), segments(twitch.state.served[withMarker.url]));
                await fake.expectLine(/^Pub en incrustation empêchée sur fixture_channel/);
                // The marker announces Twitch's own overlay ad, not a stitched break: no backup, no banner, no reload.
                await fake.poll();
                assert.ok(!(await fake.messages(from)).some(m => m.hasAds === true || m.key === 'ReloadPlayer'), 'no ad break for the marker');
                assert.ok(!fake.consoleLines.slice(linesBefore).some(l => /^Pub détectée/.test(l)), fake.consoleLines.slice(linesBefore).join('\n'));
            } finally {
                twitch.state.maf = false;
            }
        });

        // 40.0.1: a VOD served like a live stream to a logged-in viewer (December 2026), its pre-roll stitched in.
        await t.test('a VOD served like a live stream: its stitched pre-roll is taken out, without a reload', async () => {
            const from = await fake.messageCount();
            const master = await fake.fetchText(USHER_VOD);
            assert.equal(master.key, 'fixture-fetched', master.text);
            assert.match(master.text, /\/v1\/vod\/fixture-vod\.m3u8/);
            const vod = await fake.fetchText(VOD_WEAVER + 'fixture-vod.m3u8?token=vod');
            assert.equal(vod.key, 'fixture-fetched', vod.text);
            assert.doesNotMatch(vod.text, /Amazon|twitch-stitched-ad|twitch-ad-quartile/);
            assert.deepEqual(vod.text.split('\n').filter(line => line.startsWith('https://')).map(line => line.split('/').pop()), ['vod-8.ts', 'vod-9.ts']);
            await fake.expectLine(/^Pub de VOD retirée \(pré-roll\)/);
            assert.ok(!(await fake.messages(from)).some(m => m.key === 'ReloadPlayer'), 'no reload for a VOD');
        });

        await t.test('untracked playlists: one with ads gets one reload, a VOD and the mini player get none', async () => {
            const from = await fake.messageCount();
            // The mini player's master goes through as served; its variants are remembered.
            const pbypMaster = await fake.fetchText(USHER.split('?')[0] + '?player_type=picture-by-picture&token=pbyp&sig=fixture');
            assert.equal(pbypMaster.key, 'fixture-fetched', pbypMaster.text);
            assert.match(pbypMaster.text, /pbyp-chunked\.m3u8/);
            for (const name of ['pbyp', 'vod']) {
                const left = await fake.fetchText(WEAVER + name + '-chunked.m3u8');
                assert.match(left.text, /twitch-stitched-ad/, name + ': passed as served');
            }
            assert.ok(!(await fake.messages(from)).some(m => m.key === 'ReloadPlayer'), 'no reload for the mini player or a VOD');
            // A stray live playlist with an ad: the player is reloaded (the playlist itself is not changed).
            const stray = await fake.fetchText(WEAVER + 'stray-chunked.m3u8');
            assert.match(stray.text, /twitch-stitched-ad/);
            await fake.expectLine(/^Pub dans un flux que le script ne suivait pas : rechargement du lecteur \(1\/2 en 10 min\)$/);
            await fake.fetchText(WEAVER + 'stray-chunked.m3u8');
            const reloads = (await fake.messages(from)).filter(m => m.key === 'ReloadPlayer');
            assert.deepEqual(reloads.map(m => m.kind), ['untracked-ads'], 'one reload, not a second one within 30 s');
        });

        await t.test('a player setting the page removes reads as removed, through the script\'s copy of those settings (38.1.1)', async () => {
            // The script keeps a copy of video-quality and the like for player reloads: before 38.1.1 a removed quality
            // still read as the old one, and the next reload saved it back.
            const read = await fake.page.evaluate(() => {
                localStorage.setItem('video-quality', '{"default":"720p60"}');
                const written = localStorage.getItem('video-quality');
                localStorage.removeItem('video-quality');
                return {
                    copied: localStorage.getItem !== Storage.prototype.getItem,
                    written,
                    afterRemove: localStorage.getItem('video-quality'),
                    stored: Storage.prototype.getItem.call(localStorage, 'video-quality')
                };
            });
            assert.deepEqual(read, { copied: true, written: '{"default":"720p60"}', afterRemove: null, stored: null });
        });

        await t.test('no page error, no request outside the fake Twitch, and no missed-ad alarm so far', async () => {
            assert.deepEqual(fake.pageErrors, []);
            assert.deepEqual(twitch.state.unknown, []);
            assert.ok(!fake.consoleLines.some(l => /^Une pub semble passer/.test(l)), 'no false alarm:\n' + fake.consoleLines.join('\n'));
        });

        await t.test('missed-ad alarm: ad segments with an unknown marker are reported, and left as they are', async () => {
            twitch.state.unmarked = true;
            try {
                const leaked = await fake.poll();
                assert.equal(leaked.text, twitch.state.served[leaked.url], 'detection only: the playlist reaches the player as served');
                // The worker's clue reaches the page's alarm, which writes the whole report.
                await fake.expectLine(/^Une pub semble passer sans être bloquée : copie ces lignes pour la signaler$/);
                // The unknown marker is named, and only it: Twitch's "timestamp" line is known since 38.2.0 (backlog A39).
                await fake.expectLine(/^Indice : la playlist de fixture_channel a des segments qui ne sont pas du direct, sans annonce de pub connue du script \(titres : Amazon\|… ; annonces inconnues : twitch-renamed-ad\)$/);
                await fake.expectLine(/^Page : direct \/fixture_channel — script \d+\.\d+\.\d+ — coupure pub gérée par le script : non — pubs fixes : /);
            } finally {
                twitch.state.unmarked = false;
            }
        });

        await t.test('missed-ad alarm: Twitch\'s ad label on the page is reported with the details', async () => {
            // Twitch's player box (the alarm only watches a page with a player), with its ad label inside.
            await fake.page.evaluate(() => {
                const player = document.createElement('div');
                player.className = 'video-player';
                player.style.cssText = 'width:640px;height:360px';
                const label = document.createElement('div');
                label.setAttribute('data-a-target', 'video-ad-label');
                label.textContent = 'Pub';
                player.appendChild(label);
                document.body.appendChild(player);
            });
            // Shown after the label has held 2 s (checked once a second, so up to 3 s); each line of the report arrives on its own.
            const label = /^Indice : étiquette de pub de Twitch affichée \(video-ad-label : « Pub »\)$/;
            await fake.expectLine(label, 6000);
            await fake.expectLine(/^Page : direct \/fixture_channel — script \S+ — coupure pub gérée par le script : non — pubs fixes : /);
            await fake.expectLine(/^Vidéos sur la page : /);
            await fake.expectLine(/^Demandes de pub parties ces 2 dernières minutes : /);
        });

        await t.test('opt-out: with matteo12sa_blockShrinkAds = false the marker reaches the player', async () => {
            const optOut = await openFakeTwitch(browser, script, { storage: { matteo12sa_blockShrinkAds: 'false' } });
            try {
                optOut.twitch.state.maf = true;
                const kept = await optOut.poll();
                assert.equal(kept.key, 'fixture-playlist', kept.text);
                assert.match(kept.text, /twitch-maf-ad/);
                assert.equal(await optOut.waitForLine(/^Pub en incrustation empêchée/, 500), false);
            } finally {
                await optOut.context.close();
            }
        });

        await t.test('opt-out: the backup renumbering and the untracked-playlist reload can be switched off', async () => {
            const optOut = await openFakeTwitch(browser, script, { storage: { matteo12sa_alignBackupSequence: 'false', matteo12sa_untrackedReload: 'false' } });
            try {
                await optOut.poll();
                optOut.twitch.state.backupBehind = 10;
                optOut.twitch.state.mainAds = true;
                const during = await optOut.poll();
                const served = servedBackupFor(optOut.twitch, during.text);
                assert.ok(served, during.text);
                assert.equal(sequenceOf(during.text), sequenceOf(served), 'numbered as served');
                const from = await optOut.messageCount();
                await optOut.fetchText(WEAVER + 'stray-chunked.m3u8');
                assert.ok(!(await optOut.messages(from)).some(m => m.key === 'ReloadPlayer'), 'no untracked reload');
            } finally {
                await optOut.context.close();
            }
        });
    });
}
