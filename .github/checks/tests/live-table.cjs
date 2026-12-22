'use strict';

// 39.0.0, the live-number table, end to end in a real browser against the fake Twitch (fake-twitch.cjs), worker side.
// Twitch numbers each live segment once for the whole broadcast (#EXT-X-TWITCH-LIVE-SEQUENCE), the same on every
// session; from a stream's first ad on, the player gets a playlist written from a table of these numbers (the page's
// segment, a backup's when the ad took its place, a blank video when no stream has it). The idea is scamorza/
// TwitchAdBlock's "live-sequence ledger" (MIT licence), read, not copied. 40.0.0: the table is the only engine (the
// liveTable switch and the 38.5.0 engine are gone).
// What the player must get, whatever the backups carry: no ad it plays (each new segment it downloads, and each one
// announced ahead in a playlist the engine wrote, is live video or the engine's blank), each listed segment under its own
// number (MEDIA-SEQUENCE + index = the segment's number, the fake's offset being 0), a numbering that never goes back, one
// discontinuity domain per segment, and no reload but the page's end-of-break check. With a clean stream for every
// moment: nothing a stream listed as live is skipped. Each deliberate bug of the table in mutants.cjs is seen here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { source: script, loadChromium, testBrowsers } = require('./helpers.cjs');
const { openFakeTwitch, segments, prefetches, sequenceOf, USHER } = require('./fake-twitch.cjs');
const chromium = loadChromium();
const numberOf = u => Number(u.match(/-(\d+)\.(?:ts|mp4)/)?.[1]);
const mark = u => (u.includes('/ad-') ? 'A' : 'L') + numberOf(u);

// Polls like the player: `steps` polls `stepMs` apart, changing the fake with `at[i]` before poll i. Downloads what a
// player would: the listed segments above the highest number it has, and the ones announced ahead in a playlist the
// engine rewrote. Every body the fake serves is logged (live numbers any stream listed).
async function run(fake, { steps, stepMs = 400, at = {} }) {
    const state = fake.twitch.state;
    const servedLog = [];
    state.served = new Proxy(state.served, { set(target, key, value) { servedLog.push(value); target[key] = value; return true; } });
    const from = await fake.messageCount();
    const rows = [];
    let maxSeen = -1;
    for (let i = 0; i < steps; i++) {
        if (at[i]) at[i](state);
        await fake.pause(stepMs);
        const got = await fake.poll();
        const text = got.text || '';
        const twitch = state.served[got.url] || '';
        const seq = sequenceOf(text);
        const listed = segments(text);
        const fresh = listed.filter((u, k) => seq + k > maxSeen);
        if (listed.length) maxSeen = Math.max(maxSeen, seq + listed.length - 1);
        const ahead = text !== twitch ? prefetches(text).filter(u => u.includes('/ad-')) : [];
        const downloaded = fresh.length || ahead.length ? await fake.download([...fresh, ...ahead]) : [];
        rows.push({ i, text, twitch, seq, numbers: listed.map(numberOf), downloaded, rewritten: text !== twitch });
    }
    const messages = await fake.messages(from);
    const live = new Set(servedLog.flatMap(body => segments(body).filter(u => u.includes('/live-')).map(numberOf)));
    const detail = rows.map(r => r.i + ' twitch ' + segments(r.twitch).map(mark).join(' ') + ' | player ' + r.seq + ': ' + segments(r.text).map(mark).join(' ') +
        ' | ahead ' + prefetches(r.text).map(mark).join(' ') +
        ' | got ' + r.downloaded.map(d => (d.type === 'video/mp2t' ? (d.url.includes('/ad-') ? 'P' : 'V') : 'b')).join('')).join('\n') +
        '\nmessages: ' + JSON.stringify(messages.map(m => m.key + (m.hasAds === undefined ? '' : ':' + m.hasAds))) + '\nconsole:\n' + fake.consoleLines.join('\n');
    return { rows, messages, live, detail };
}
// For the player, a position (MEDIA-SEQUENCE + index) names one segment for good: a segment never moves, a position
// never changes segment, and live video in position order never goes back (nothing replayed). Returns the highest
// number listed.
function assertClean(r) {
    let previous = -1, maxListed = -1;
    const urlAt = new Map(), positionOf = new Map(), cutsAt = new Map();
    for (const row of r.rows) {
        // HLS: a segment stays in one discontinuity domain (EXT-X-DISCONTINUITY-SEQUENCE + the cuts before it) at every poll.
        if (row.rewritten) {
            let domain = Number(row.text.match(/#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/)?.[1] || 0), position = row.seq;
            for (const line of row.text.split('\n')) {
                if (line.startsWith('#EXT-X-DISCONTINUITY') && !line.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE')) domain++;
                else if (line && line[0] !== '#') {
                    assert.equal(cutsAt.get(position) ?? domain, domain, 'position ' + position + ' changed discontinuity domain at poll ' + row.i + '\n' + row.text + '\n' + r.detail);
                    cutsAt.set(position++, domain);
                }
            }
        }
        const ad = row.downloaded.find(d => d.url.includes('/ad-') && d.type === 'video/mp2t');
        assert.ok(!ad, 'the player got an ad segment at poll ' + row.i + ' (' + ad?.url + ')\n' + r.detail);
        if (!row.numbers.length) continue;
        assert.ok(row.seq >= previous, 'MEDIA-SEQUENCE went back at poll ' + row.i + '\n' + r.detail);
        previous = row.seq;
        segments(row.text).forEach((u, k) => {
            const position = row.seq + k;
            assert.equal(urlAt.get(position) ?? u, u, 'position ' + position + ' changed segment at poll ' + row.i + '\n' + r.detail);
            assert.equal(positionOf.get(u) ?? position, position, 'segment ' + mark(u) + ' moved at poll ' + row.i + '\n' + r.detail);
            urlAt.set(position, u);
            positionOf.set(u, position);
        });
        maxListed = Math.max(maxListed, row.numbers[row.numbers.length - 1]);
    }
    let lastLive = -1;
    for (const position of [...urlAt.keys()].sort((a, b) => a - b)) {
        const u = urlAt.get(position);
        if (!u.includes('/live-')) continue;
        assert.ok(numberOf(u) > lastLive, 'live ' + numberOf(u) + ' after live ' + lastLive + ' (replayed) at position ' + position + '\n' + r.detail);
        lastLive = numberOf(u);
    }
    // The end-of-break check of the page ('post-ad') is no reload: it reloads only a player 7 s behind live or stuck.
    assert.ok(!r.messages.some(m => m.key === 'ReloadPlayer' && m.kind !== 'post-ad'), 'no reload\n' + r.detail);
    return maxListed;
}
// The page's playlist sets the pace: the player is never given a number the page has not listed yet, live or ad (the
// fake numbers its ad segments as the moments they take). Run ahead of it on a backup, the player waited for the page
// once the backup was let go, and stayed on a 360p backup after the ad (the bench on Twitch, 9 Dec 2026).
function assertPaced(r) {
    let edge = -Infinity;
    for (const row of r.rows) {
        const own = segments(row.twitch).map(numberOf);
        if (own.length) edge = Math.max(edge, ...own);
        if (!row.numbers.length || edge === -Infinity) continue;
        const given = row.numbers[row.numbers.length - 1];
        assert.ok(given <= edge, 'number ' + given + ' given at poll ' + row.i + ', the page has listed up to ' + edge + '\n' + r.detail);
    }
}
// Every number some stream listed as live, from the first given to the player to the last, was given as live video.
function assertNothingSkipped(r) {
    const given = new Map();
    for (const row of r.rows) segments(row.text).forEach(u => given.set(numberOf(u), u.includes('/live-')));
    const numbers = [...given.keys()];
    const lo = Math.min(...numbers), hi = Math.max(...numbers);
    for (const n of r.live) if (n >= lo && n <= hi) assert.ok(given.get(n) === true, 'number ' + n + ' was live in a stream but not given as live video\n' + r.detail);
}

for (const [name, executablePath] of testBrowsers({ firstOnly: true })) {
    test(`${name}: live-number table (39.2.0)`, { timeout: 300000 }, async t => {
        const browser = await chromium.launch({ executablePath, headless: true });
        t.after(() => browser.close());
        const open = (storage = {}) => openFakeTwitch(browser, script, { storage: { matteo12sa_debug: '1', ...storage } });

        await t.test('a classic player worker passed as a URL object is intercepted once', async () => {
            const fake = await openFakeTwitch(browser, script, { worker: 'URL' });
            try {
                fake.twitch.state.mainAds = true;
                const first = await fake.poll();
                assert.ok(segments(first.text).some(u => u.includes('/live-')), first.text);
                assert.equal(await fake.inWorker(() => Object.values(StreamInfos)[0].TableActive), true);
                assert.equal(fake.twitch.state.gql.filter(t => t === 'mobile_feed').length, 1);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });
        for (const fail of ['emptyMedia', 'network']) {
            await t.test('invalid first backup (' + fail + ') yields immediately to site', async () => {
                const fake = await open({ matteo12sa_warmBackups: 'false' });
                try {
                    const state = fake.twitch.state;
                    state.mainAds = true;
                    state.fail[fail] = 'mobile_feed';
                    const first = await fake.poll();
                    assert.ok(segments(first.text).some(u => u.includes('/live-')), first.text);
                    assert.deepEqual(state.gql.slice(0, 2), ['mobile_feed', 'site']);
                    await fake.expectLine(/Pub bloquée(?: \([^)]+\))?, flux de secours : site/);
                    assert.deepEqual(fake.pageErrors, []);
                } finally { await fake.close(); }
            });
        }
        // 40.0.0: no switch to the 38.5.0 engine any more (39.1.0 to 39.7.0): the table numbers the lists itself, and moves
        // the backups onto the page's numbers by date.
        for (const mode of ['from the start', 'mid-break']) {
            await t.test('unnumbered lists, first backup down, recovery: ' + mode, async () => {
                const fake = await open({ matteo12sa_warmBackups: 'false' });
                try {
                    const state = fake.twitch.state;
                    state.withoutLiveNumbers = mode !== 'mid-break';
                    state.fail.gql.mobile_feed = 403;
                    const first = await fake.poll();
                    assert.equal(first.text, state.served[first.url]);
                    state.mainAds = true;
                    if (mode === 'mid-break') {
                        const started = await fake.poll();
                        assert.ok(segments(started.text).length);
                        assert.equal(await fake.inWorker(() => Object.values(StreamInfos)[0].TableActive), true);
                        state.withoutLiveNumbers = true;
                    }
                    state.mainAdsFrom = 2;
                    // The table answers at once; the backup comes within a few polls (the fake's backups list the same
                    // segment addresses as the page: the engine says which one it uses).
                    const active = () => fake.inWorker(() => Object.values(StreamInfos)[0].ActiveBackupPlayerType);
                    let during = await fake.poll();
                    for (let i = 0; i < 8 && (await active()) !== 'site'; i++) {
                        await fake.pause(300);
                        during = await fake.poll();
                    }
                    assert.equal(await active(), 'site', fake.consoleLines.slice(-30).join('\n'));
                    assert.ok(segments(during.text).at(-1)?.includes('/live-'), during.text);
                    assert.doesNotMatch(during.text, /twitch-stitched-ad|\/ad-|TWITCH-LIVE-SEQUENCE/);
                    assert.ok(state.gql.includes('site'), state.gql.join(','));
                    assert.ok((await fake.download(segments(during.text))).every(item => item.type === 'video/mp2t'));
                    state.mainAds = false;
                    for (let i = 0; i < 4; i++) {
                        const after = await fake.poll();
                        assert.ok(segments(after.text).length);
                        assert.doesNotMatch(after.text, /\/ad-/);
                    }
                    assert.equal(await fake.inWorker(() => Object.values(StreamInfos)[0].IsShowingAd), false);
                    // The end of the break is checked on the page (post-ad), which does not reload a playing player.
                    assert.deepEqual((await fake.messages(0)).filter(m => m.key === 'ReloadPlayer' && m.kind !== 'post-ad'), [], 'no reload');
                    assert.deepEqual(fake.pageErrors, []);
                } finally { await fake.close(); }
            });
        }
        await t.test('an empty 200 media response cannot win an unnumbered break', async () => {
            const fake = await open({ matteo12sa_warmBackups: 'false' });
            try {
                const state = fake.twitch.state;
                state.withoutLiveNumbers = true;
                state.fail.emptyMedia = 'mobile_feed';
                await fake.poll();
                state.mainAds = true;
                state.mainAdsFrom = 2;
                const active = () => fake.inWorker(() => Object.values(StreamInfos)[0].ActiveBackupPlayerType);
                let during = await fake.poll();
                for (let i = 0; i < 8 && (await active()) !== 'site'; i++) {
                    await fake.pause(300);
                    during = await fake.poll();
                }
                assert.equal(await active(), 'site');
                assert.ok(segments(during.text).at(-1)?.includes('/live-'), during.text);
                assert.doesNotMatch(during.text, /twitch-stitched-ad|\/ad-/);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('no live numbers after a break: the genuine live files are never blanked', async () => {
            const fake = await open();
            try {
                fake.twitch.state.mainAds = true;
                await fake.poll();
                fake.twitch.state.mainAds = false;
                await fake.poll();
                const clean = (await fake.poll()).url;
                const without = fake.twitch.state.served[clean].replace(/^#EXT-X-TWITCH-LIVE-SEQUENCE:.*\n/m, '');
                fake.twitch.state.nextMainBody = without;
                const out = await fake.poll();
                // 40.0.0: the table goes on (the same moments keep their numbers), no switch of engine.
                assert.equal(await fake.inWorker(() => Object.values(Object.values(StreamInfos)[0].TableLanes || {}).length > 0), true);
                const live = segments(without);
                assert.deepEqual(segments(out.text).slice(-live.length), live, out.text);
                assert.equal(await fake.inWorker(urls => urls.some(url => AdSegmentCache.has(url)), live), false, 'no live file taken for an ad');
                assert.ok((await fake.download(segments(out.text))).every(item => item.type === 'video/mp2t'));
                assert.deepEqual((await fake.messages(0)).filter(m => m.key === 'ReloadPlayer' && m.kind !== 'post-ad'), [], 'no reload (the break before ends with its check)');
            } finally { await fake.close(); }
        });
        await t.test('no early end on an unmarked ad tail, forced reload once, opt-out keeps display markers', async () => {
            const fake = await open({ matteo12sa_nativeAdEnd: 'false', matteo12sa_blockShrinkAds: 'false' });
            try {
                const state = fake.twitch.state;
                state.mainAds = true;
                await fake.poll();
                state.mainAds = false;
                state.heldAds = 'all';
                await fake.poll();
                assert.equal((await fake.messages()).at(-1).hasAds, true);
                assert.ok(!(await fake.messages()).some(m => m.key === 'ReloadPlayer' || m.key === 'MissedAdAlarm'));
                state.heldAds = false;
                state.maf = true;
                assert.match((await fake.poll()).text, /twitch-maf-ad/);
                await fake.poll();
                assert.deepEqual((await fake.messages()).filter(m => m.key === 'ReloadPlayer').map(m => m.kind), ['forced-ad-end']);
            } finally { await fake.close(); }
        });
        for (const codec of ['hevc', 'av1']) {
            await t.test('39.1.1: ' + codec + ' to AVC and back through the master and the actual variant URLs', async () => {
                const fake = await open({ matteo12sa_warmBackups: 'false' });
                try {
                    const state = fake.twitch.state;
                    state.enhanced = codec;
                    state.enhancedBackups = [];
                    state.fmp4 = true;
                    const marker = codec === 'av1' ? /av01\./ : /hev1\./;
                    assert.match((await fake.fetchText(USHER)).text, marker);
                    await fake.useVariant('-1440p60.');
                    state.mainAds = true;
                    const cold = await fake.poll();
                    assert.equal(cold.key, 'fixture-playlist');
                    assert.doesNotMatch(cold.text, /\/ad-|#EXT-X-MAP|#EXT-X-ENDLIST/);
                    const swapped = (await fake.fetchText(USHER)).text;
                    assert.doesNotMatch(swapped, /hev1\.|av01\.|-1440p60\./);
                    assert.match(swapped, /avc1\./);
                    await fake.useVariant('-chunked.');
                    const during = await fake.poll();
                    assert.match(during.url, /-chunked\./);
                    assert.ok(segments(during.text).some(u => u.includes('/live-')), during.text);
                    assert.doesNotMatch(during.text, /\/ad-/);
                    state.mainAds = false;
                    assert.notEqual(await fake.pollUntilBreakEnds(), null);
                    assert.match((await fake.fetchText(USHER)).text, marker);
                    await fake.useVariant('-1440p60.');
                    const after = await fake.poll();
                    assert.match(after.url, /-1440p60\./);
                    assert.ok(segments(after.text).some(u => u.includes('/live-')), after.text);
                    assert.deepEqual((await fake.messages()).filter(m => m.key === 'ReloadPlayer').map(m => m.kind),
                        ['codec-avc', 'codec-restore']);
                    assert.deepEqual(fake.pageErrors, []);
                } finally { await fake.close(); }
            });
        }

        await t.test('39.1.1: AV1-only master waits for its compatible backup, with no blank or impossible switch', async () => {
            const fake = await open({ matteo12sa_warmBackups: 'false' });
            try {
                const state = fake.twitch.state;
                state.enhanced = 'av1';
                state.enhancedOnly = true;
                state.enhancedBackups = ['mobile_feed'];
                state.mainAds = state.backupAds = true;
                await fake.useVariant('-1440p60.');
                const first = await fake.poll();
                assert.equal(first.key, 'fixture-playlist');
                assert.doesNotMatch(first.text, /\/ad-|#EXT-X-MAP|#EXT-X-ENDLIST/);
                state.backupAds = false;
                await fake.expectLine(/Pub bloquée(?: \([^)]+\))?, flux de secours : mobile_feed|Live table: backup mobile_feed .*session kept ready/, 8500);
                let current;
                for (let i = 0; i < 10; i++) {
                    current = await fake.poll();
                    if (segments(current.text).length) break;
                    await fake.pause(200);
                }
                assert.ok(segments(current.text).some(u => u.includes('/live-')), current.text);
                assert.doesNotMatch(current.text, /\/ad-/);
                assert.deepEqual((await fake.messages()).filter(m => m.key === 'ReloadPlayer'), []);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('pre-roll without a picture: HEVC waits for real video instead of reloading onto an AVC ad', async () => {
            const fake = await open({ matteo12sa_warmBackups: 'false' });
            try {
                const state = fake.twitch.state;
                state.enhanced = 'hevc';
                state.enhancedBackups = [];
                state.fmp4 = state.openingAd = state.mainAds = state.backupAds = true;
                await fake.useVariant('-1440p60.');
                const waiting = await fake.poll();
                assert.equal(waiting.key, 'fixture-playlist');
                assert.doesNotMatch(waiting.text, /\/ad-|#EXT-X-MAP|#EXT-X-ENDLIST/);
                assert.equal(segments(waiting.text).length, 0);
                assert.equal((await fake.messages()).filter(m => m.key === 'ReloadPlayer').length, 0);
                assert.match((await fake.fetchText(USHER)).text, /hev1\./);
                state.mainAds = false;
                const live = await fake.poll();
                assert.match(live.text, /\/live-/);
                assert.doesNotMatch(live.text, /\/ad-/);
                assert.deepEqual((await fake.messages()).filter(m => m.key === 'ReloadPlayer' && /^codec-/.test(m.kind)), []);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('HEVC from the opening ad, AVC-only backups: no blank, no late switch back to AVC', async () => {
            const fake = await open({ matteo12sa_warmBackups: 'false' });
            try {
                const state = fake.twitch.state;
                state.enhanced = true;
                await fake.useVariant('-1440p60.');
                // Cache the enhanced page master before the backup masters are requested.
                await fake.fetchText(USHER);
                state.enhanced = false;
                state.openingAd = true;
                state.mainAds = true;
                const opening = await fake.poll();
                assert.equal(opening.key, 'fixture-playlist');
                assert.doesNotMatch(opening.text, /\/ad-|#EXT-X-MAP|#EXT-X-ENDLIST/);
                state.mainAds = false;
                await fake.poll();
                await fake.pause(1100);
                await fake.poll();
                assert.deepEqual((await fake.messages()).filter(m => m.key === 'ReloadPlayer').map(m => m.kind), ['codec-avc', 'codec-restore']);
                assert.equal(await fake.inWorker(() => Object.values(StreamInfos)[0].IsUsingModifiedM3U8), false);
            } finally { await fake.close(); }
        });

        await t.test('before any ad, the page\'s playlist passes untouched', async () => {
            const fake = await open();
            try {
                for (let i = 0; i < 3; i++) {
                    const got = await fake.poll();
                    assert.equal(got.text, fake.twitch.state.served[got.url]);
                }
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('a midroll with clean backups: no ad, nothing skipped, the numbering goes on, no reload; mobile_feed fills the ad\'s numbers', async () => {
            const fake = await open();
            try {
                const r = await run(fake, { steps: 16, at: { 3: s => { s.mainAds = true; }, 10: s => { s.mainAds = false; } } });
                assertClean(r);
                assertNothingSkipped(r);
                assertPaced(r);
                await fake.expectLine(/^Pub détectée sur /);
                await fake.expectLine(/^Pub bloquée(?: \([^)]+\))?, flux de secours : mobile_feed en \d+p$/);
                await fake.expectLine(/^Fin de la pub \((?:[^,)]+, )?coupure de \d+ s\) · pub bloquée, flux de secours envoyé au lecteur$/);
                assert.ok(!fake.consoleLines.some(l => /^Aucun flux/.test(l)), 'no blank needed\n' + r.detail);
                const last = r.messages.filter(m => m.key === 'UpdateAdBlockBanner').pop();
                assert.equal(last.hasAds, false, 'banner off at the end\n' + r.detail);
                // A break the backups carried whole ends with the page's check, which moves a player behind live ahead.
                assert.equal(r.messages.filter(m => m.key === 'ReloadPlayer' && m.kind === 'post-ad').length, 1, 'one end-of-break check\n' + r.detail);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('every full-quality backup carries the ad: 360p fills it (autoplay), then the page\'s own quality again with no reload', async () => {
            const fake = await open();
            try {
                const r = await run(fake, { steps: 16, at: { 3: s => { s.backupAds = true; s.backupAdsTypes = ['mobile_feed', 'site', 'popout', 'mobile_web', 'embed']; s.mainAds = true; }, 10: s => { s.mainAds = false; } } });
                assertClean(r);
                assertNothingSkipped(r);
                assertPaced(r);
                // The 360p backup's segments are cut from the page's (EXT-X-DISCONTINUITY).
                assert.ok(r.rows.some(row => row.rewritten && /^#EXT-X-DISCONTINUITY$/m.test(row.text)), 'a cut between the page\'s segments and the backup\'s\n' + r.detail);
                await fake.expectLine(/^Pub bloquée(?: \([^)]+\))?, flux de secours : autoplay en 360p, qualité réduite/);
                await fake.expectLine(/^Fin de la pub/);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('39.2: recover full quality while the page is still in an ad, without a new token or reload', async () => {
            const fake = await open({ matteo12sa_warmBackups: 'false' });
            try {
                const state = fake.twitch.state;
                const types = ['mobile_feed', 'site', 'popout', 'mobile_web', 'embed'];
                const r = await run(fake, { steps: 22, at: {
                    2: s => { s.mainAds = s.backupAds = true; s.backupAdsTypes = types; },
                    9: s => { s.backupAdsTypes = types.slice(1); }
                } });
                assertClean(r);
                assertPaced(r);
                assertNothingSkipped(r);
                await fake.expectLine(/^Pub bloquée(?: \([^)]+\))?, flux de secours : autoplay en 360p, qualité réduite/);
                await fake.expectLine(/^Flux de secours de meilleure qualité : mobile_feed en \d+p$/);
                assert.equal(state.gql.filter(t => t === 'mobile_feed').length, 1);
                assert.equal(await fake.inWorker(() => Object.values(StreamInfos)[0].ActiveBackupPlayerType), 'mobile_feed');
                assert.deepEqual(r.messages.filter(m => m.key === 'ReloadPlayer'), []);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('every backup carries the ad, 360p too: blank video, never an ad, then the live stream with no reload', async () => {
            const fake = await open();
            try {
                const r = await run(fake, { steps: 26, at: { 3: s => { s.backupAds = true; s.mainAds = true; }, 12: s => { s.mainAds = false; } } });
                const maxListed = assertClean(r);
                assert.ok(r.rows.slice(13).some(row => row.downloaded.some(d => d.url.includes('/live-') && d.type === 'video/mp2t')), 'live video after the ad\n' + r.detail);
                assert.ok(maxListed >= numberOf(segments(r.rows[r.rows.length - 1].twitch).pop()) - 1, 'at the live edge at the end\n' + r.detail);
                await fake.expectLine(/^Aucun flux de secours sans pub/);
                await fake.expectLine(/^Fin de la pub .*l'image a pu attendre/);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('Twitch\'s December format (finished ads kept listed 32 s, every backup clean): no ad, nothing skipped, no reload; the live look-ahead is given while the finished ad is still listed', async () => {
            const fake = await open();
            try {
                const state = fake.twitch.state;
                await fake.poll();
                const base = state.seq + 1;
                state.heldBreak = { ads: [[base + 6, 8]], hold: 12, backups: false, marker: true };
                const r = await run(fake, { steps: 30, stepMs: 300 });
                state.heldBreak = null;
                assertClean(r);
                assertNothingSkipped(r);
                await fake.expectLine(/^Fin de la pub/);
                assert.ok(!fake.consoleLines.some(l => /^Aucun flux/.test(l)), 'no blank needed\n' + r.detail);
                // After the ad, while Twitch still lists it, the page's look-ahead is the live stream's and is given on: without
                // it the player had none for 25 s and stopped 2 s to rebuffer (the bench on Twitch, 9 Dec 2026). From the third
                // poll after the break's end: the look-ahead picked in the break may still be given just after it.
                const firstLive = base + 14;
                const endAt = r.rows.findIndex(row => segments(row.twitch).filter(u => u.includes('/live-') && numberOf(u) >= firstLive).length >= 2);
                const held = r.rows.slice(endAt + 3).filter(row => row.rewritten && /CLASS="twitch-stitched-ad"/.test(row.twitch));
                assert.ok(endAt > 0 && held.length > 0, 'polls after the break\'s end with the finished ad still listed\n' + r.detail);
                assert.ok(held.some(row => prefetches(row.text).length > 0), 'the live look-ahead, while Twitch still lists the finished ad\n' + r.detail);
                // 39.7.0: Twitch announces the first live segments after an ad with their number (a cut, then
                // EXT-X-TWITCH-LIVE-SEQUENCE, then the prefetch lines). They are live video for the player, never the blank.
                const back = r.rows.flatMap(row => row.downloaded).filter(d => d.url.includes('/live-') && numberOf(d.url) >= firstLive && numberOf(d.url) <= firstLive + 1);
                assert.ok(back.length === 2 && back.every(d => d.type === 'video/mp2t'), 'the first live segments after the ad are live video\n' + r.detail);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('the same, every backup carrying the same held break: blank video, never an ad, the live stream comes back as soon as it runs again', async () => {
            const fake = await open();
            try {
                const state = fake.twitch.state;
                await fake.poll();
                const base = state.seq + 1;
                state.heldBreak = { ads: [[base + 6, 8]], hold: 12, backups: true, marker: true };
                const r = await run(fake, { steps: 36, stepMs: 300 });
                state.heldBreak = null;
                assertClean(r);
                // The first live segment after the ad reaches the player within 2 polls of Twitch listing it.
                const firstLive = base + 14;
                const listedAt = r.rows.findIndex(row => segments(row.twitch).some(u => u.includes('/live-') && numberOf(u) >= firstLive));
                const givenAt = r.rows.findIndex(row => row.numbers.some(n => n >= firstLive));
                assert.ok(listedAt > 0 && givenAt >= 0 && givenAt <= listedAt + 2, 'live after the ad: listed by Twitch at poll ' + listedAt + ', given at poll ' + givenAt + '\n' + r.detail);
                // Keep the first known good segment available.
                assert.ok(r.rows[listedAt].numbers.includes(firstLive), 'first live segment delayed\n' + r.detail);
                // 40.0.0: in Twitch's end of an ad (the source live again, a cut, the live number), the look-ahead is the live
                // stream's: the first live segment is announced ahead before Twitch lists it, and no ad is ever announced.
                const announcedAt = r.rows.findIndex(row => prefetches(row.text).some(u => u.includes('/live-') && numberOf(u) === firstLive));
                assert.ok(announcedAt >= 0 && announcedAt < listedAt, 'announced ahead at poll ' + announcedAt + ', listed at poll ' + listedAt + '\n' + r.detail);
                assert.ok(r.rows.every(row => prefetches(row.text).every(u => u.includes('/live-'))), 'only live look-ahead\n' + r.detail);
                const endAt = r.rows.findIndex(row => segments(row.twitch).filter(u => u.includes('/live-') && numberOf(u) >= firstLive).length >= 2);
                assert.ok(endAt > 0 && r.rows.slice(endAt, endAt + 2).some(row => row.numbers.length && segments(row.text).every(u => u.includes('/live-')) && row.numbers[0] >= firstLive),
                    'only live video after the break\'s end (poll ' + endAt + ')\n' + r.detail);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('an ad announced ahead and read twice (the player polls faster than Twitch adds segments): its first segments, named ahead under live numbers, never reach the player', async () => {
            const fake = await open();
            try {
                const state = fake.twitch.state;
                const first = await fake.poll();
                const base = state.seq + 1;
                // The fake's former look-ahead (lookAhead 'unnumbered'): the ad's first segments named ahead with no cut
                // before them, so under live numbers. Twitch writes a cut first (fake-twitch.cjs); this is the harder case.
                state.heldBreak = { ads: [[base + 6, 8]], hold: 12, backups: false, marker: true, lookAhead: 'unnumbered' };
                // A slow backup (4 s): a backup's look-ahead, picked first, would stand for the ad's numbers and hide the
                // page's. Without it, the page's is the only one the table could give.
                state.backupDelayMs = 4000;
                // The playlist that announces the ad: its marker, live segments only, the ad's first segments named ahead.
                // Read once more on the next poll, the break has already started: the cleaning of its first poll is past.
                const announces = body => /CLASS="twitch-stitched-ad"/.test(body) && !/^#EXTINF:[^\n]*Amazon/m.test(body);
                let again = null;
                const at = {};
                for (let i = 1; i < 16; i++) {
                    at[i] = s => {
                        const body = s.served[first.url];
                        if (again === null && body && announces(body)) {
                            again = i;
                            s.nextMainBody = body;
                        }
                    };
                }
                const r = await run(fake, { steps: 16, stepMs: 300, at });
                state.heldBreak = null;
                assert.ok(again !== null, 'the announcement was read twice\n' + r.detail);
                assert.ok(prefetches(r.rows[again].twitch).some(u => u.includes('/ad-')), 'the page\'s playlist names the ad ahead\n' + r.detail);
                assertClean(r);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('after a break, no look-ahead the page did not announce (a channel without low latency): a backup\'s is given only in a break', async () => {
            const fake = await open();
            try {
                // From poll 11 the page's playlists have no look-ahead (fake-twitch.cjs: mainLookAhead), while the backup,
                // still read 20 s after the break, has its own.
                const r = await run(fake, { steps: 20, at: { 3: s => { s.mainAds = true; }, 9: s => { s.mainAds = false; }, 11: s => { s.mainLookAhead = false; } } });
                fake.twitch.state.mainLookAhead = true;
                assertClean(r);
                const late = r.rows.slice(14);
                assert.ok(late.every(row => !prefetches(row.twitch).length), 'the page\'s playlists have no look-ahead\n' + r.detail);
                assert.ok(late.every(row => !prefetches(row.text).length), 'no look-ahead given out of the break\n' + r.detail);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('a look at another quality left without the ad (the page\'s 360p, read 1 s into the ad) does not end the break', async () => {
            const fake = await open();
            try {
                const state = fake.twitch.state;
                const polls = async count => { for (let i = 0; i < count; i++) { await fake.pause(400); await fake.poll(); } };
                const ends = () => fake.consoleLines.filter(l => /^Fin de la pub/.test(l)).length;
                await polls(3);
                state.mainAds = true;
                await polls(3);
                // As on Twitch (the bench, 9 Dec 2026): the player reads the page's 360p once, clean, then its own quality again.
                state.mainAds = false;
                await fake.useVariant('-360p30.');
                await polls(1);
                state.mainAds = true;
                await fake.useVariant('-chunked.');
                await polls(4);
                await fake.pause(300);
                assert.equal(ends(), 0, 'the break ended on the look at the 360p:\n' + fake.consoleLines.join('\n'));
                state.mainAds = false;
                await polls(3);
                await fake.expectLine(/^Fin de la pub/);
                await fake.pause(300);
                assert.equal(ends(), 1, 'one end of the break:\n' + fake.consoleLines.join('\n'));
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('clocked pre-roll: parallel reads do not move the ad, and the first live segment follows its hint', async () => {
            const fake = await open({ matteo12sa_warmBackups: 'false' });
            try {
                const advance = fake.twitch.startPreRoll({ pageMs: 20000, backupMs: 22000 });
                const first = await fake.poll();
                assert.equal(first.key, 'fixture-playlist');
                assert.doesNotMatch(first.text, /\/ad-|\/live-/);
                const { served } = fake.twitch.state;
                const low = Object.keys(served).find(u => u.includes('/main-360p30.'));
                const mobile = Object.keys(served).find(u => u.includes('/backup-mobile_feed-'));
                assert.ok(low && mobile, 'the worker checked the page 360p and mobile session');
                // Read the local server directly to check the input separately from the worker's output.
                const read = () => fake.page.evaluate(urls => Promise.all(urls.map(async u => (await fetch(u)).text())),
                    [first.url, low, mobile, first.url]);
                const initial = await read();
                const marker = body => body.split('\n').find(line => line.includes('CLASS="twitch-stitched-ad"'));
                assert.match(marker(initial[0]), /DURATION=20\.000,.*ROLL-TYPE="PREROLL"/);
                assert.match(marker(initial[2]), /DURATION=22\.000,/);
                for (const body of initial) {
                    assert.equal(sequenceOf(body), sequenceOf(initial[0]));
                    assert.equal(segments(body).length, 4);
                    assert.equal(prefetches(body).length, 2);
                    assert.ok([...segments(body), ...prefetches(body)].every(u => u.includes('/ad-')));
                    assert.doesNotMatch(body, /TWITCH-LIVE-SEQUENCE/);
                }
                advance(1999);
                assert.deepEqual(await read(), initial);
                advance(8001);
                const [page, small, backup] = await read();
                assert.equal(sequenceOf(page), sequenceOf(initial[0]) + 5);
                assert.equal(marker(page), marker(initial[0]));
                assert.equal(marker(backup), marker(initial[2]));
                assert.deepEqual(prefetches(page), prefetches(small));
                const [lastAd, firstLive] = prefetches(page);
                assert.match(lastAd, /\/ad-/);
                assert.match(firstLive, /\/live-/);
                assert.ok(prefetches(backup).every(u => u.includes('/ad-')));
                advance(4000);
                const returning = await fake.poll();
                assert.deepEqual(segments(returning.text), [firstLive]);
                assert.doesNotMatch(returning.text, /\/ad-/);
                assert.ok(segments((await read())[2]).every(u => u.includes('/ad-')));
                advance(2000);
                const next = await fake.poll();
                assert.deepEqual(segments(next.text).slice(0, 2).map(numberOf), [numberOf(firstLive), numberOf(firstLive) + 1]);
                assert.doesNotMatch(next.text, /\/ad-/);
                assert.equal(segments((await read())[2]).at(-1), segments(next.text).at(-1));
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('clocked pre-roll: recorded fMP4 opening without hints, then one live segment with its own map', async () => {
            const fake = await open({ matteo12sa_warmBackups: 'false' });
            try {
                // Only the two opening snapshots were observed. The later return is a test case.
                const advance = fake.twitch.startPreRoll({ pageMs: 30235, backupMs: 34000, fmp4: true });
                const waiting = await fake.poll();
                const { served } = fake.twitch.state;
                const raw = served[waiting.url];
                assert.equal(segments(raw).length, 4);
                assert.equal(raw.match(/#EXTINF:2\.000,Amazon/g)?.length, 4);
                assert.match(raw, /CLASS="twitch-stitched-ad".*DURATION=30\.235,.*ROLL-TYPE="PREROLL"/);
                assert.match(raw, /#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="[^"]+init-ad\.mp4"\n#EXT-X-PROGRAM-DATE-TIME/);
                assert.doesNotMatch(raw, /TWITCH-LIVE-SEQUENCE|TWITCH-PREFETCH/);
                assert.doesNotMatch(waiting.text, /#EXT-X-MAP|#EXTINF|TWITCH-PREFETCH/);
                const repeated = await fake.page.evaluate(async u => (await fetch(u)).text(), waiting.url);
                assert.equal(repeated, raw);
                advance(2000);
                const growing = await fake.page.evaluate(async u => (await fetch(u)).text(), waiting.url);
                assert.equal(segments(growing).length, 5);
                assert.deepEqual(segments(growing).slice(0, 4), segments(raw));
                assert.doesNotMatch(growing, /TWITCH-LIVE-SEQUENCE|TWITCH-PREFETCH/);
                advance(2000);
                const six = await fake.page.evaluate(async u => (await fetch(u)).text(), waiting.url);
                assert.equal(segments(six).length, 6);
                assert.deepEqual(segments(six).slice(0, 5), segments(growing));
                advance(20000);
                const live = await fake.poll();
                const window = segments(served[live.url]);
                assert.ok(window.length === 4 && window.slice(0, 3).every(u => u.includes('/ad-')));
                assert.match(window[3], /\/live-\d+\.mp4$/);
                assert.deepEqual(segments(live.text), [window[3]]);
                assert.doesNotMatch(live.text, /init-ad|\/ad-/);
                assert.match(live.text, /#EXT-X-MAP:URI="[^"]+init-live\.mp4"/);
                const [file] = await fake.download([window[3]]);
                assert.equal(file.type, 'video/mp4');
                assert.equal(file.size, 0, 'real fixture segment, not the replacement blank');
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        for (const platform of ['android', 'ios']) {
            await t.test('clocked pre-roll: only site-' + platform + ' has playable video', async () => {
                const fake = await open({ matteo12sa_warmBackups: 'false' });
                try {
                    const session = 'site-' + platform;
                    fake.twitch.startPreRoll({ sessionMs: { [session]: 0 } });
                    const first = await fake.poll();
                    const { gql, gqlPlatforms, served } = fake.twitch.state;
                    const sites = gqlPlatforms.filter((_, i) => gql[i] === 'site');
                    assert.ok(sites.includes('web') && sites.includes(platform));
                    const clean = Object.entries(served).filter(([, body]) => segments(body).some(u => u.includes('/live-')));
                    assert.equal(clean.length, 1);
                    assert.ok(clean[0][0].includes('/backup-' + session + '-'));
                    assert.deepEqual(segments(first.text), segments(clean[0][1]));
                    assert.doesNotMatch(first.text, /\/ad-/);
                    assert.ok((await fake.messages()).some(m => m.activeBackupPlayerType === session));
                    assert.deepEqual(fake.pageErrors, []);
                } finally { await fake.close(); }
            });
        }

        await t.test('the page 360p rendition can start a pre-roll even if every separate session has an ad', async () => {
            const fake = await open({ matteo12sa_warmBackups: 'false' });
            try {
                const state = fake.twitch.state;
                state.openingAd = state.mainAds = state.backupAds = state.cleanOpening360 = true;
                await fake.useVariant('-720p60.');
                const first = await fake.poll();
                assert.match(first.text, /\/live-/);
                assert.doesNotMatch(first.text, /\/ad-/);
                assert.ok((await fake.messages()).some(m => m.activeBackupPlayerType === 'page-360'));
                state.mainAds = false;
                await fake.poll();
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('an opening ad (the first playlist is all ads): the backup is waited for, the player never gets an ad', async () => {
            const fake = await open();
            try {
                fake.twitch.state.openingAd = true;
                fake.twitch.state.mainAds = true;
                const r = await run(fake, { steps: 8, at: { 5: s => { s.mainAds = false; } } });
                assertClean(r);
                assert.ok(r.rows[0].numbers.length > 0, 'something to play from the first poll\n' + r.detail);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('an opening ad with every backup carrying it: no ad address, then the live stream', async () => {
            const fake = await open();
            try {
                fake.twitch.state.openingAd = true;
                fake.twitch.state.mainAds = true;
                fake.twitch.state.backupAds = true;
                const r = await run(fake, { steps: 14, at: { 8: s => { s.mainAds = false; } } });
                assertClean(r);
                assert.ok(r.rows.slice(0,8).every(row => row.text.startsWith('#EXTM3U') && !row.text.includes('/ad-') && !row.downloaded.length), r.detail);
                assert.ok(r.rows.slice(9).some(row => row.downloaded.some(d => d.url.includes('/live-') && d.type === 'video/mp2t')), 'live video after the ad\n' + r.detail);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('an HEVC player (1440p of an enhanced channel): the backup\'s HEVC variant fills the ad, no reload', async () => {
            const fake = await open();
            try {
                fake.twitch.state.enhanced = true;
                await fake.useVariant('-1440p60.');
                const r = await run(fake, { steps: 12, at: { 3: s => { s.mainAds = true; }, 8: s => { s.mainAds = false; } } });
                assertClean(r);
                assertNothingSkipped(r);
                await fake.expectLine(/Live table: backup mobile_feed at 2560x1440/);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('an HEVC player, every backup carrying the ad: the player goes to AVC before any blank video (the blank is AVC)', async () => {
            const fake = await open();
            try {
                fake.twitch.state.enhanced = true;
                await fake.useVariant('-1440p60.');
                const r = await run(fake, { steps: 12, at: { 3: s => { s.backupAds = true; s.mainAds = true; } } });
                // Not assertClean: its one allowed reload is the end-of-break check, and here the player is reloaded in AVC
                // (as 38.5.0 did at every break on HEVC or AV1): an AVC blank stops an HEVC decoder (Error #3000 or #4000,
                // noted by scamorza/TwitchAdBlock and ryanbr/TwitchAdSolutions, MIT licence).
                const reloads = r.messages.filter(m => m.key === 'ReloadPlayer');
                assert.equal(reloads.length, 1, 'one reload, to AVC\n' + r.detail);
                assert.equal(reloads[0].kind, 'codec-avc', 'explicit move to AVC\n' + r.detail);
                // The HEVC player never gets a blank segment (an ad segment's address, answered with blank AVC video).
                for (const row of r.rows) assert.ok(!segments(row.text).some(u => u.includes('/ad-')), 'blank video given to the HEVC player at poll ' + row.i + '\n' + r.detail);
                await fake.expectLine(/Live table: .* for a hevc player — it is reloaded in AVC/);
                assert.deepEqual(fake.pageErrors, []);
            } finally { await fake.close(); }
        });

        await t.test('backups kept ready are never read before the break (token and master only)', async () => {
            const fake = await open();
            try {
                const state = fake.twitch.state;
                await fake.poll();
                assert.equal(state.usher.some(u => u.backup), false, 'the first playlist takes priority');
                // The worker prepares backups on a subsequent clean poll, never on a standalone timer.
                for (let i = 0; i < 9 && !state.usher.some(u => u.backup); i++) {
                    await fake.pause(300);
                    await fake.poll();
                }
                await fake.expectLine(/Backups kept ready \(token and master, playlist not read\)/, 5000);
                assert.equal(Object.keys(state.served).filter(u => u.includes('/backup-')).length, 0, 'a backup playlist was read before the break');
                assert.ok(state.usher.some(u => u.backup), 'a backup master was opened ahead');
            } finally { await fake.close(); }
        });

    });
}
