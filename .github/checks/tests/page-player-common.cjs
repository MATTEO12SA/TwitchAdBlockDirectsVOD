'use strict';

// What the four page-player*.cjs files share: the fake Twitch page with its player, and the ways the tests drive it.
// The tests were one file (page-player.cjs) of about 11 min; split in four that node --test runs at the same time
// (9 Dec 2026), each block as it was.
const assert = require('node:assert/strict');
const { source: script, loadChromium, testBrowsers } = require('./helpers.cjs');
const { USHER, fakeWorkerCode, openFakeTwitch, segments } = require('./fake-twitch.cjs');
const chromium = loadChromium();

// The fake player. window.__player holds what the test drives (readyState, stalled, paused, auto quality...) and what
// it reads (setSrc calls, play/pause calls, seeks). setSrc behaves like a reload: the video empties, then plays again
// 400 ms later, muted if reloadMutes (Twitch's silent re-mute after a new player instance). reloadMuteDelay (39.7.0):
// the new instance starts with the sound on, as a new <video> does, and Twitch mutes it that many ms later.
const playerPage = (content = 'live') => `<!doctype html><title>Fake Twitch</title>
<style>body{margin:0}.video-player{position:relative;width:640px;height:360px}video{width:640px;height:300px;display:block}</style>
<div id="root"><div class="video-player" data-a-target="video-player"><video></video>
<button data-a-target="player-mute-unmute-button">son</button><button data-a-target="player-play-pause-button">pause</button></div></div>
<script>
(() => {
    const video = document.querySelector('video');
    const s = window.__player = { readyState: 4, networkState: 1, time: 100, ahead: 6, paused: false, stalled: false,
        auto: true, group: '720p60', content: ${JSON.stringify(content)}, setSrc: [], plays: 0, pauses: 0, seeks: [],
        reloadMutes: false, videoReads: 0, frames: 0, framesFrozen: false, ranges: null, resumeAt: null, seekTimes: [] };
    Object.defineProperties(video, {
        readyState: { get: () => s.readyState },
        networkState: { get: () => s.networkState },
        paused: { get: () => s.paused },
        ended: { get: () => false },
        videoWidth: { get: () => s.readyState >= 2 ? 1280 : 0 },
        // resumeAt: a player stuck before a hole plays again once the playhead is put at or past this time (38.4.0).
        currentTime: { get: () => s.time, set: v => { s.seeks.push(v); s.seekTimes.push(Date.now()); s.time = v;
            if (s.resumeAt !== null && v >= s.resumeAt) Object.assign(s, { stalled: false, readyState: 4, networkState: 1, ranges: null, resumeAt: null }); } },
        // ranges: [[start, end], ...] set by the test (a buffer with a hole), else one range up to the time played + ahead.
        buffered: { get: () => s.readyState === 0 ? { length: 0, start() { throw new RangeError('empty'); }, end() { throw new RangeError('empty'); } }
            : s.ranges ? { length: s.ranges.length, start: i => s.ranges[i][0], end: i => s.ranges[i][1] }
            : { length: 1, start: () => 0, end: () => s.time + s.ahead } }
    });
    video.play = () => { s.plays++; if (s.paused) { s.paused = false; video.dispatchEvent(new Event('play')); } return Promise.resolve(); };
    video.pause = () => { s.pauses++; if (!s.paused) { s.paused = true; video.dispatchEvent(new Event('pause')); } };
    // 60 frames a second while playing; framesFrozen: the playhead (and the sound) runs on, no new picture is decoded.
    setInterval(() => { if (!s.paused && !s.stalled && s.readyState >= 3) { s.time += 0.1; if (!s.framesFrozen) s.frames += 6; } }, 100);
    video.getVideoPlaybackQuality = () => ({ totalVideoFrames: s.frames, droppedVideoFrames: 0 });
    document.querySelector('[data-a-target="player-mute-unmute-button"]').addEventListener('click', () => { video.muted = !video.muted; });
    document.querySelector('[data-a-target="player-play-pause-button"]').addEventListener('click', () => { s.paused ? video.play() : video.pause(); });
    // Twitch registers no Media Session action (seen on 2 Dec 2026: it sets the metadata only). With no handler, the
    // browser's media controls (media keys, toolbar, lock screen) pause the video themselves: window.__browserPause()
    // does what the browser does then, without going through the page's pause().
    window.__browserPause = () => { if (!s.paused) { s.paused = true; video.dispatchEvent(new Event('pause')); } };
    const worker = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(fakeWorkerCode)}], { type: 'text/javascript' })));
    window.__fixture = { worker, messages: [], times: [] };
    worker.addEventListener('message', e => { window.__fixture.messages.push(e.data); window.__fixture.times.push(Date.now()); });
    const core = { worker, get paused() { return s.paused; }, state: {
        path: ${JSON.stringify(USHER)},
        get position() { return s.time; }, get bufferedPosition() { return s.time + s.ahead; },
        get quality() { return { group: s.group }; }, get autoQualityMode() { return s.auto; },
        get muted() { return video.muted; }, get volume() { return video.volume; } } };
    const mediaPlayer = { core,
        getHTMLVideoElement: () => { s.videoReads++; return video; },
        getBufferDuration: () => s.stalled ? 0.1 : s.ahead,
        // Twitch's player says how far behind live it plays (latency: set by a test, else unknown), and whether it is in
        // low latency (lowLatency: false for the normal mode).
        // 'throw': unreadable; 'flaky': 9 s once, then unreadable (39.7.0).
        getLiveLatency: () => {
            if (s.latency === 'flaky') { s.latency = 'throw'; return 9; }
            if (s.latency === 'throw') throw new Error('latency unavailable');
            return s.latency;
        },
        isLiveLowLatency: () => s.lowLatency !== false,
        isPaused: () => s.paused, play: () => video.play(), pause: () => video.pause(), isAutoQualityMode: () => s.auto,
        getState: () => s.paused ? 'Idle' : s.readyState >= 3 ? 'Playing' : 'Buffering', load() {} };
    const playerState = {
        setSrc(options) {
            s.setSrc.push(Object.assign({}, options, { at: Date.now() }));
            s.readyState = 0;
            setTimeout(() => {
                s.readyState = 4;
                s.stalled = false;
                if (s.reloadMutes && s.reloadMuteDelay) {
                    video.muted = false;
                    setTimeout(() => { video.muted = true; }, s.reloadMuteDelay);
                } else if (s.reloadMutes) video.muted = true;
            }, 400);
        },
        setInitialPlaybackSettings() {},
        props: { get content() { return { type: s.content }; } }
    };
    document.getElementById('root').__reactContainer$fixture = { child: {
        stateNode: { setPlayerActive() {}, props: { mediaPlayerInstance: mediaPlayer } },
        sibling: { stateNode: playerState } } };
})();
</script>`;

// The tab's real visibility, switched by the test (a headless browser never hides a tab): installed before the
// userscript, so the script takes it for the browser's own. window.__setHidden(true) hides the tab.
const hiddenTab = `(() => {
    let hidden = false;
    window.__setHidden = value => { hidden = value; document.dispatchEvent(new Event('visibilitychange')); };
    Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get() { return hidden; } });
    Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get() { return hidden ? 'hidden' : 'visible'; } });
})();`;

const player = fake => fake.page.evaluate(() => {
    const s = window.__player;
    const video = document.querySelector('video');
    return { setSrc: s.setSrc.map(c => ({ isNewMediaPlayerInstance: c.isNewMediaPlayerInstance, refreshAccessToken: c.refreshAccessToken })),
        plays: s.plays, pauses: s.pauses, seeks: s.seeks.length, paused: s.paused, muted: video.muted, rate: video.playbackRate,
        banner: document.querySelector('.tas-adblock-overlay') ? { text: document.querySelector('.tas-adblock-overlay').textContent.trim(),
            shown: getComputedStyle(document.querySelector('.tas-adblock-overlay')).display !== 'none' } : null };
});
const drive = (fake, values) => fake.page.evaluate(values => Object.assign(window.__player, values), values);
// A player stopped by an error: it looks paused (the pause comes from Twitch, not from the viewer) and shows Twitch's error
// screen, French interface.
const errorScreen = fake => fake.page.evaluate(() => {
    document.querySelector('video').pause();
    const gate = document.createElement('div');
    gate.setAttribute('data-a-target', 'player-overlay-content-gate');
    gate.textContent = 'Une erreur s\'est produite. (Erreur 2000)';
    document.querySelector('.video-player').appendChild(gate);
});
const savedQuality = fake => fake.page.evaluate(() => ({ read: localStorage.getItem('video-quality'), stored: Storage.prototype.getItem.call(localStorage, 'video-quality') }));
// Waits until the fake player satisfies the condition (polled every 100 ms), or fails with its state after ms.
async function until(fake, what, condition, ms = 8000) {
    const end = Date.now() + ms;
    let last;
    while (Date.now() < end) {
        last = await player(fake);
        if (condition(last)) return last;
        await fake.pause(100);
    }
    assert.fail(what + ' — player: ' + JSON.stringify(last) + '\nconsole:\n' + fake.consoleLines.join('\n'));
}
// An ad break the engine detects and blocks, then its end: the fake worker polls every 300 ms like the player.
async function adBreak(fake, { backupAds = false, tokens = null } = {}) {
    if (tokens) fake.twitch.state.fail.gql['*'] = tokens;
    fake.twitch.state.backupAds = backupAds;
    fake.twitch.state.mainAds = true;
    await until(fake, 'the banner shows during the break', p => p.banner && p.banner.shown);
}
async function endBreak(fake) {
    fake.twitch.state.mainAds = false;
    fake.twitch.state.backupAds = false;
    fake.twitch.state.fail.gql = {};
}
// 38.5.0: the backups opened ahead outside a break (mobile_feed and site) carry a break even when its own token requests
// fail. The tests of a break without a backup, or with the 360p one only, turn them off (zero-360p.cjs tests them).
const COLD = { matteo12sa_warmBackups: 'false' };
async function openPlayer(browser, options = {}) {
    const fake = await openFakeTwitch(browser, script, { ...options, page: playerPage(options.content), worker: false });
    await fake.autoPoll(300);
    // The monitor has found the player and seen it play (hasHadData) before any scenario starts.
    await fake.pause(1500);
    return fake;
}

// Records the Media Session handlers the page registers, at the lowest level (the prototype), installed before the
// userscript: whatever wraps around it, the recorded handler is the one the browser would call for its media controls.
const mediaControls = `(() => {
    const handlers = window.__mediaSessionHandlers = {};
    if (typeof MediaSession === 'undefined') return;
    const original = MediaSession.prototype.setActionHandler;
    MediaSession.prototype.setActionHandler = function (action, handler) { handlers[action] = handler; return original.call(this, action, handler); };
})();`;
// The viewer presses pause with the browser's media controls: the registered handler if the page has one, else the
// browser pauses the video itself (Twitch registers none).
const mediaControlsPause = fake => fake.page.evaluate(() => {
    const handler = window.__mediaSessionHandlers.pause;
    if (handler) handler({ action: 'pause' }); else window.__browserPause();
});
// The access tokens the engine asks while a break starts, after the page made the given GQL-looking request (headers as
// a plain object, or as a Headers object): the Authorization header of each one sent with an identity. 38.5.0: a backup
// token is first asked as a viewer of its own (no Authorization), and with the page's identity only when Twitch refuses
// that: refused here, as are the backups opened ahead (the page opens with them off: COLD).
async function backupAuthsAfter(fake, url, authorization, { asHeaders = false } = {}) {
    await fake.page.evaluate(({ url, authorization, asHeaders }) => {
        const headers = { Authorization: authorization, 'Client-ID': 'fixture' };
        return fetch(url, { method: 'POST', headers: asHeaders ? new Headers(headers) : headers,
            body: JSON.stringify({ operationName: 'FixtureQuery', variables: {} }) }).catch(() => {});
    }, { url, authorization, asHeaders });
    fake.twitch.state.fail.anonymous = 403;
    const from = fake.twitch.state.gqlAuth.length;
    await adBreak(fake);
    // The banner can appear while the anonymous requests are still in flight. Wait for the
    // authenticated retry itself, without filtering on the value that the test must verify.
    const state = fake.twitch.state;
    await until(fake, 'authenticated backup request after anonymous rejection',
        () => state.gqlAuth.some((auth, i) => i >= from && state.gql[i] && auth &&
            state.gql.slice(from, i).some((type, j) => type === state.gql[i] && !state.gqlAuth[from + j])), 5000);
    const asked = fake.twitch.state.gql.slice(from);
    const sent = fake.twitch.state.gqlAuth.slice(from).filter((auth, i) => asked[i] && auth);
    assert.ok(sent.length > 0, 'backup tokens were asked with an identity');
    return sent;
}
const hideTab = fake => fake.page.evaluate(() => window.__setHidden(true));
const showTab = fake => fake.page.evaluate(() => window.__setHidden(false));

const FULL_RELOAD = { isNewMediaPlayerInstance: true, refreshAccessToken: true };
const reloadKinds = async (fake, from) => (await fake.messages(from)).filter(m => m.key === 'ReloadPlayer').map(m => m.kind ?? null);
// A break a clean backup carries (unless told otherwise), then its end, the player `latency` s behind live (undefined:
// unknown). Returns the engine's reload requests from the end of the break on (their kind), the player, the journal
// lines and the playback positions set (moves in the video).
async function breakThenEnd(fake, { latency, set = {}, backupAds = false, tokens = null, beforeEnd = null, afterEnd = null, settle = 4500 } = {}) {
    await drive(fake, { latency, ...set });
    await adBreak(fake, { backupAds, tokens });
    await fake.pause(2500);
    if (beforeEnd) await beforeEnd();
    return endAndCollect(fake, { afterEnd, settle });
}
// Ends the break, waits for the engine's first reload request (15 s at most), then `settle` ms more for what follows.
async function endAndCollect(fake, { afterEnd = null, settle = 4500 } = {}) {
    const from = await fake.messageCount();
    const lines = fake.consoleLines.length;
    await endBreak(fake);
    if (afterEnd) await afterEnd();
    const end = Date.now() + 15000;
    while (Date.now() < end && !(await reloadKinds(fake, from)).length) await fake.pause(200);
    await fake.pause(settle);
    return { kinds: await reloadKinds(fake, from), player: await player(fake), lines: fake.consoleLines.slice(lines),
        seeks: await fake.page.evaluate(() => window.__player.seeks.slice()) };
}
const logged = (r, pattern) => r.lines.some(l => pattern.test(l));

// 38.4.0: an ad break as Twitch ends it since December 2026 (the fake's heldBreak, see held-break.cjs), with every backup
// carrying the ad unless told otherwise. hole: { gap, ahead }: at the start of the break the player is stuck before a hole
// (the ad's blank video has no picture), with `ahead` s of live video downloaded `gap` s past the playhead (gap 0: none);
// put inside that video it plays again, unless stuckAfterJump; next: [from, to], more video downloaded further on, past a
// second hole (s from the playhead). Returns as endAndCollect, plus the moment the engine
// ended the break (its first request to reload, or to check, the player: the reload to AVC at the start of an HEVC
// break does not count), the moves in the video and their moments, and the moves made before the first reload.
async function heldBreakOnPage(fake, { latency = 2.5, set = {}, backups = true, ads = [[4, 8]], hold = 12, hole = null, stuckAfterJump = false, beforeEnd = null, settle = 4500 } = {}) {
    await drive(fake, { latency, ...set });
    const state = fake.twitch.state;
    const from = await fake.messageCount();
    const lines = fake.consoleLines.length;
    const base = state.seq + 1;
    state.heldBreak = { ads: ads.map(([at, length]) => [base + at, length]), hold, backups };
    try {
        await until(fake, 'the banner shows during the break', p => p.banner && p.banner.shown, 20000);
        let t0 = null;
        if (hole) {
            t0 = await fake.page.evaluate(() => window.__player.time);
            await drive(fake, { stalled: true, readyState: 1, networkState: 2, resumeAt: hole.gap && !stuckAfterJump ? t0 + hole.gap : null,
                ranges: [[0, t0 + 0.2], ...(hole.gap ? [[t0 + hole.gap, t0 + hole.gap + hole.ahead]] : []), ...(hole.next ? [[t0 + hole.next[0], t0 + hole.next[1]]] : [])] });
        }
        if (beforeEnd) await beforeEnd();
        const end = Date.now() + 60000;
        while (Date.now() < end && !(await reloadKinds(fake, from)).some(k => k === 'post-ad' || k === 'early')) await fake.pause(100);
        const endAt = Date.now();
        await fake.pause(settle);
        const kinds = await reloadKinds(fake, from);
        // endMessageAt: when the page got the engine's end of the break (page clock, as seekTimes).
        const { seeks, seekTimes, reloadAt, endMessageAt } = await fake.page.evaluate(from => {
            const f = window.__fixture;
            const k = f.messages.findIndex((m, i) => i >= from && m?.key === 'ReloadPlayer' && (m.kind === 'post-ad' || m.kind === 'early'));
            return { seeks: window.__player.seeks.slice(), seekTimes: window.__player.seekTimes.slice(), reloadAt: window.__player.setSrc.at(-1)?.at ?? Infinity,
                endMessageAt: k === -1 ? Infinity : f.times[k] };
        }, from);
        // A reload is followed by the script's own move to the live edge: only the moves before it are the hole's.
        const movesBeforeReload = seeks.filter((v, k) => seekTimes[k] < reloadAt);
        const r = { kinds, endAt, endMessageAt, t0, seeks, seekTimes, reloadAt, movesBeforeReload, player: await player(fake), lines: fake.consoleLines.slice(lines) };
        r.detail = 'reloads ' + JSON.stringify(kinds) + ', moves ' + JSON.stringify(seeks) + ' (hole at ' + t0 + '), ' + JSON.stringify(r.player.setSrc) + '\n' + r.lines.join('\n');
        return r;
    } finally {
        state.heldBreak = null;
    }
}

module.exports = {
    assert, script, chromium, testBrowsers, USHER, fakeWorkerCode, openFakeTwitch, segments, playerPage, hiddenTab,
    player, drive, errorScreen, savedQuality, until, adBreak, endBreak, COLD, openPlayer, mediaControls,
    mediaControlsPause, backupAuthsAfter, hideTab, showTab, FULL_RELOAD, reloadKinds, breakThenEnd, endAndCollect,
    logged, heldBreakOnPage
};
