'use strict';

// 38.4.0: the end of an ad break as Twitch serves it since December 2026 (ryanbr's captures of 2-3 Dec 2026, MIT
// licence, read as data; the fake's heldBreak). After the last ad Twitch marks the source live again, but keeps the
// finished ads at the head of the playlist for about 32 s while the live stream piles up behind them, then drops them
// at once. 38.3.0 waited for that drop: the break ended 34 to 36 s after the ad, with a reload at its end when every
// backup carried the ad too (a new session, which Twitch can give its own ad). Each test that names what 38.3.0 did
// failed on 38.3.0; the guards pin what stays as it was. Worker side; the page's part is in page-player.cjs.
// 40.0.0: one engine, the live table. The 38.5.0 engine's log lines and opt-outs are gone; what the player gets stays
// checked (no ad picture, the numbering, no second played twice, the end of the break and the page's check).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { source: script, loadChromium, testBrowsers } = require('./helpers.cjs');
const { openFakeTwitch, segments, allLive, sequenceOf } = require('./fake-twitch.cjs');
const chromium = loadChromium();

// Twitch's own mark that its stitched ads are over: a twitch-stream-source "live" line that starts after the last ad
// starts, and at least two live segments at the end of the playlist (written independently of the engine's reading).
function liveMarkOver(text) {
    const date = line => Date.parse(line.match(/START-DATE="([^"]+)"/)?.[1]);
    const lines = text.split('\n');
    const lastAd = Math.max(0, ...lines.filter(l => l.includes('CLASS="twitch-stitched-ad"')).map(date));
    const marked = lastAd > 0 && lines.some(l => l.includes('CLASS="twitch-stream-source"') && l.includes('STREAM-SOURCE="live"') && date(l) > lastAd);
    const titles = lines.filter(l => l.startsWith('#EXTINF')).map(l => l.includes(',live'));
    return marked && titles.length >= 2 && titles.slice(-2).every(Boolean);
}
const numberOf = url => Number(url.match(/-(\d+)\.ts$/)?.[1]);
// No ad picture ever reached the player.
const noAdPicture = r => r.rows.every(row => row.downloaded.every(d => !(d.url.includes('/ad-') && d.type === 'video/mp2t')));
// The live segments the player downloaded more than once.
function replayedLive(r) {
    const live = r.rows.flatMap(row => row.downloaded.filter(d => d.url.includes('/live-')).map(d => d.url));
    return live.filter((u, k) => live.indexOf(u) !== k);
}
// What the player gets: MEDIA-SEQUENCE never goes back, and each segment listed keeps its own number.
function assertSteadyNumbering(r) {
    let previous = -1;
    for (const row of r.rows) {
        const listed = segments(row.text);
        if (!listed.length) continue;
        assert.ok(row.seq >= previous, 'MEDIA-SEQUENCE went back at poll ' + row.i + ' (' + previous + ' → ' + row.seq + ')\n' + r.detail);
        previous = row.seq;
        listed.forEach((u, k) => assert.equal(numberOf(u), row.seq + k, 'segment ' + u + ' numbered ' + (row.seq + k) + ' at poll ' + row.i + '\n' + r.detail));
    }
}

// A held break, polled like Twitch's player (one poll every `stepMs`) until `after` polls past Twitch's own drop of the
// block. Each poll downloads the segments the player does not have yet (by number), as an HLS player does. Returns a
// row per poll: what Twitch served on the live playlist, what the player got, the segments it downloaded, and the
// engine's messages so far; plus the poll where Twitch marked the live stream back, the one where it dropped the
// block, and the one where the engine ended the break (its reload request).
async function heldBreak(fake, { ads = [[6, 8]], backupAds = null, hold = 12, backups = true, marker = true, after = 6, stepMs = 300 } = {}) {
    const state = fake.twitch.state;
    await fake.poll();
    await fake.pause(1600);// past the 1.5 s after the page opens, when the engine probes one backup type only
    const base = state.seq + 1;
    const numbered = list => list.map(([at, length]) => [base + at, length]);
    state.heldBreak = { ads: numbered(ads), backupAds: backupAds && numbered(backupAds), hold, backups, marker };
    const from = await fake.messageCount();
    const rows = [];
    let maxSeen = -1, markAt = -1, dropAt = -1, endAt = -1, sawAd = false;
    for (let i = 0; i < 80 && (dropAt < 0 || i < dropAt + after); i++) {
        // The fixture uses fixed dates, so no wall-clock estimate of the end is usable. At the backup's
        // return, advance at the actual 2 s segment cadence. Else the accelerated stream can finish its
        // whole break inside one ordinary 4 s backup round. Keep the rest of the run accelerated.
        const returning = backupAds?.some(([at, length]) => i >= at + length - 2 && i <= at + length);
        await fake.pause(returning ? 2000 : stepMs);
        const got = await fake.poll();
        const text = got.text || '';
        const twitch = state.served[got.url] || '';
        if (markAt < 0 && liveMarkOver(twitch)) markAt = i;
        if (twitch.includes('twitch-stitched-ad')) sawAd = true;
        else if (dropAt < 0 && (markAt >= 0 || (!marker && sawAd)) && twitch.includes('#EXTINF:')) dropAt = i;
        const seq = sequenceOf(text);
        const fresh = segments(text).filter((u, k) => seq + k > maxSeen);
        if (segments(text).length) maxSeen = Math.max(maxSeen, seq + segments(text).length - 1);
        const downloaded = fresh.length ? await fake.download(fresh) : [];
        const messages = await fake.messages(from);
        if (endAt < 0 && messages.some(m => m.key === 'ReloadPlayer')) endAt = i;
        rows.push({ i, twitch, text, seq, downloaded, messages });
    }
    state.heldBreak = null;
    const reloads = (await fake.messages(from)).filter(m => m.key === 'ReloadPlayer');
    const kinds = reloads.map(m => m.kind ?? null);
    // keepPlace: the page is told not to move ahead in the downloaded video (the player got blank video this break).
    const keeps = reloads.map(m => m.keepPlace === true);
    const table = rows.map(r => r.i + ' twitch ' + segments(r.twitch).map(u => u.includes('/ad-') ? 'A' : 'L').join('') + ' | player ' + r.seq + ' ' +
        segments(r.text).map(u => u.includes('/ad-') ? 'A' : 'L').join('') + ' | got ' + r.downloaded.map(d => d.type === 'video/mp2t' ? (d.url.includes('/ad-') ? 'P' : 'V') : 'b').join('')).join('\n');
    return { rows, base, markAt, dropAt, endAt, kinds, keeps, detail:'mark at ' + markAt + ', drop at ' + dropAt + ', end at ' + endAt + ', reloads ' + JSON.stringify(kinds) + '\n' + table + '\nconsole:\n' + fake.consoleLines.join('\n') };
}

for (const [name, executablePath] of testBrowsers({ firstOnly: true })) {
    test(`${name}: end of a break on Twitch's live mark (38.4.0)`, { timeout: 420000 }, async t => {
        const browser = await chromium.launch({ executablePath, headless: true });
        t.after(() => browser.close());
        const open = (storage = {}) => openFakeTwitch(browser, script, { storage: { matteo12sa_debug: '1', ...storage } });
        // The first four checks read one run of the same break (every backup carries the ad): played four times, it took
        // about 35 s more and showed nothing more. A failed run fails each of them.
        let shared = null;
        const sharedBreak = () => shared ??= (async () => {
            const fake = await open();
            try {
                const r = await heldBreak(fake);
                return { r, lines: fake.consoleLines.slice(), errors: fake.pageErrors.slice() };
            } finally { await fake.close(); }
        })();
        const sawLine = (lines, pattern) => assert.ok(lines.some(l => pattern.test(l)), 'console line ' + pattern + ' expected; console:\n' + lines.join('\n'));

        await t.test('every backup carries the ad too: the break ends at most 3 polls after Twitch marks the live stream back (38.3.0: after Twitch drops the block, 12 polls later)', async () => {
            const { r, lines, errors } = await sharedBreak();
            assert.ok(r.markAt > 0 && r.dropAt > r.markAt, r.detail);
            assert.ok(r.endAt >= r.markAt && r.endAt <= r.markAt + 3, r.detail);
            assert.deepEqual(errors, []);
        });

        await t.test('every backup carries the ad too: from Twitch\'s mark on, the finished ads are gone from what the player gets, each segment keeps its number, and the numbering never goes back, up to and past Twitch\'s own drop (38.3.0: the blanked block stays listed)', async () => {
            const { r } = await sharedBreak();
            assert.ok(r.markAt > 0, r.detail);
            assertSteadyNumbering(r);
            for (const row of r.rows) {
                if (row.i >= r.markAt && segments(row.text).length) {
                    assert.deepEqual(segments(row.text).filter(u => u.includes('/ad-')), [], 'ad segments still listed at poll ' + row.i + '\n' + r.detail);
                    // Twitch counts the seconds before the first segment listed: raised with the segments taken out.
                    assert.equal(Number(row.text.match(/#EXT-X-TWITCH-ELAPSED-SECS:([\d.]+)/)?.[1]), row.seq * 2, 'ELAPSED-SECS at poll ' + row.i + '\n' + row.text);
                    assert.doesNotMatch(row.text, /CLASS="twitch-(?:stitched-ad|ad-quartile)"/, 'ad lines at poll ' + row.i + '\n' + row.text);
                }
            }
            assert.ok(noAdPicture(r), r.detail);
        });

        await t.test('every backup carries the ad too: no second of the stream is played twice during the ad (38.3.0: the last live segment again at each poll, a loop with sound; Helli24 68.18.0)', async () => {
            // Twitch's window grows by one ad segment a poll once it holds the ad (the captures): the segments the engine
            // replayed after the ad ones landed on new numbers each time, so the player played them again.
            const { r, lines } = await sharedBreak();
            assert.deepEqual(replayedLive(r), [], 'live segments downloaded twice\n' + r.detail);
        });

        await t.test('every backup carries an ad, the backup\'s ends first: from the backup\'s own mark on, the player gets its live segments without its finished ad, and the numbering never goes back (38.3.0: its blanked ad stays listed)', async () => {
            const fake = await open();
            try {
                // The backup's ad (its own session's) ends 16 s before the live stream's: its live mark comes first.
                const r = await heldBreak(fake, { ads: [[6, 12]], backupAds: [[6, 4]] });
                assert.ok(r.markAt > 0, r.detail);
                // 40.0.0: the backup's live video after its own ad reaches the player during the live stream's ad, from its
                // first numbers after that ad (Twitch's end-of-ad shape is enough, see tableBackupHasAd). A 4 s round
                // spans two real-time segments at this transition. The virtual-clock tests check earlier scheduled reads.
                const backupLive = r.rows.slice(0, r.markAt).flatMap(row => row.downloaded.filter(d => d.type === 'video/mp2t' && d.url.includes('/live-') && numberOf(d.url) >= r.base + 10).map(d => numberOf(d.url)));
                assert.ok(backupLive.length > 0 && Math.min(...backupLive) <= r.base + 13, 'the backup\'s live video during the live stream\'s ad, from ' + Math.min(...backupLive) + ' (its ad ends at ' + (r.base + 10) + ')\n' + r.detail);
                assertSteadyNumbering(r);
                assert.ok(noAdPicture(r), 'no ad picture\n' + r.detail);
            } finally { await fake.close(); }
        });

        await t.test('every backup carries the ad too: no reload at the end of the break, the page checks the player instead (38.3.0: a full reload, a new session that Twitch can give its own ad)', async () => {
            const { r, lines } = await sharedBreak();
            assert.ok(r.rows.some(row => row.downloaded.some(d => d.type === 'video/mp4')), 'blank video was given during the ad\n' + r.detail);
            assert.deepEqual(r.kinds, ['post-ad'], r.detail);
            // After blank video, any move in its video made Twitch's player start again from the first segment after the
            // ad, further behind live (real Twitch, 8 Dec 2026): the page is told not to move ahead.
            assert.deepEqual(r.keeps, [true], r.detail);
        });

        await t.test('a clean backup carries the break: it ends at most 3 polls after the mark, without a reload (38.3.0: 12 polls later, 24 s more on the backup)', async () => {
            const fake = await open();
            try {
                const r = await heldBreak(fake, { backups: false });
                assert.ok(r.endAt >= r.markAt && r.endAt <= r.markAt + 3, r.detail);
                assert.deepEqual(r.kinds, ['post-ad'], r.detail);
                assert.deepEqual(r.keeps, [false], 'no blank video: the page may move ahead, as in 38.3.0\n' + r.detail);
                assert.ok(r.rows.every(row => row.downloaded.every(d => d.type === 'video/mp2t' && d.url.includes('/live-'))), 'only live video\n' + r.detail);
            } finally { await fake.close(); }
        });

        await t.test('midroll with continued polling: clean backup, then all sources in ads, then live', async () => {
            const fake = await open();
            try {
                const r = await heldBreak(fake, { ads: [[6, 14]], backupAds: [[12, 8]] });
                sawLine(fake.consoleLines, /flux de secours : mobile_feed/);
                sawLine(fake.consoleLines, /Aucun flux de secours/);
                assert.ok(r.markAt > 0 && r.endAt >= r.markAt && r.endAt <= r.markAt + 3, r.detail);
                assertSteadyNumbering(r);
                assert.ok(noAdPicture(r), r.detail);
                assert.deepEqual(replayedLive(r), [], r.detail);
                assert.deepEqual(r.kinds, ['post-ad'], r.detail);
                assert.deepEqual(r.keeps, [true], r.detail);
                assert.ok(r.rows.slice(r.endAt).some(row => row.downloaded.some(d =>
                    d.type === 'video/mp2t' && numberOf(d.url) >= r.base + 20)), r.detail);
            } finally { await fake.close(); }
        });

        // 40.0.0: two live segments after an ad end its break (39.x), so a second ad 4 s later is a break of its own.
        await t.test('a second ad 4 s after the first: each ends its own break once two live segments follow it, the numbering never goes back, and no ad picture reaches the player', async () => {
            const fake = await open();
            try {
                const r = await heldBreak(fake, { ads: [[6, 6], [14, 4]] });
                assertSteadyNumbering(r);
                assert.ok(noAdPicture(r), 'no ad picture\n' + r.detail);
                assert.ok(r.kinds.length >= 1 && r.kinds.every(k => k === 'post-ad'), 'the page checks the player after each break, no reload\n' + r.detail);
                assert.deepEqual(replayedLive(r), [], 'live segments downloaded twice\n' + r.detail);
            } finally { await fake.close(); }
        });

        await t.test('no live mark (Twitch\'s format before December): the break ends once two live segments follow the ad, with the page\'s check keeping the place', async () => {
            const fake = await open();
            try {
                const r = await heldBreak(fake, { marker: false });
                // The first poll where Twitch lists two live segments after the ad's last one.
                const twoLive = r.rows.findIndex(row => /AL{2,}$/.test(segments(row.twitch).map(u => u.includes('/ad-') ? 'A' : 'L').join('')));
                assert.ok(twoLive > 0 && r.endAt >= twoLive && r.endAt <= twoLive + 3, 'two live at ' + twoLive + '\n' + r.detail);
                assert.deepEqual(r.kinds, ['post-ad'], r.detail);
                assert.deepEqual(r.keeps, [true], r.detail);
                assertSteadyNumbering(r);
                assert.ok(noAdPicture(r), 'no ad picture\n' + r.detail);
            } finally { await fake.close(); }
        });
    });
}
