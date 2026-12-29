'use strict';

// Missed-ad alarm module (38.0.9): when Twitch shows an ad the script did not block (its ad label in the player, or the
// picture pushed into a corner), the console says so, with the details needed to fix it. Read only.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { alarmSource } = require('./helpers.cjs');

const rect = (width, height) => ({ width, height, left: 0, top: 0 });
// A page with Twitch's player box, its <video>, and what the test puts on screen. The engine's version is exposed as
// the engine does it (version: null leaves it out).
function alarmRealm({ href = 'https://www.twitch.tv/fixture_channel', framed = false, version = '38.0.9' } = {}) {
    const clock = { now: 1000000 };
    const intervals = [];
    const lines = [];
    const listeners = {};
    const window = { location: new URL(href), addEventListener: (type, fn) => { listeners[type] = fn; },
        performance: { now: () => clock.now - 1000000 },
        navigation: { addEventListener: (type, fn) => { listeners[type] = fn; } } };
    window.self = window;
    window.top = framed ? {} : window;
    if (version) window[Symbol.for('MATTEO12SA.vaft.version')] = version;
    const page = { adUi: [], banner: null, player: true, playerRect: rect(1280, 720), videos: [] };
    const makeVideo = ({ box = rect(1280, 720), src = 'blob:https://www.twitch.tv/x', hidden = false, paused = false } = {}) =>
        ({ dataset: hidden ? { tasAdHidden: '1' } : {}, currentSrc: src, getAttribute: () => null, paused, getBoundingClientRect: () => box });
    page.videos.push(makeVideo());
    const player = {
        getBoundingClientRect: () => page.playerRect,
        querySelector: selector => (selector === 'video:not([data-tas-ad-hidden])' ? page.videos.find(v => !v.dataset.tasAdHidden) || null : null)
    };
    const document = {
        querySelector: selector => (selector === '.video-player' ? (page.player ? player : null) : selector === '.tas-adblock-overlay' ? page.banner : null),
        querySelectorAll: () => page.adUi,
        getElementsByTagName: tag => (tag === 'video' ? page.videos : [])
    };
    let observer = null;
    class PerformanceObserver {
        constructor(callback) { observer = callback; }
        observe() {}
    }
    const context = vm.createContext({
        window, document, location: window.location, URL, PerformanceObserver,
        Date: { now: () => clock.now },
        console: { log: (...args) => lines.push({ style: args[2], text: args[3] }) },
        setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; }
    });
    const run = code => vm.runInContext(code, context);
    // Seconds go by: the module's 1 s check runs once per second.
    const wait = seconds => { for (let i = 0; i < seconds; i++) { clock.now += 1000; for (const t of intervals) t.fn(); } };
    const requested = (...urls) => observer && observer({ getEntries: () => urls.map(name => ({ name })) });
    const adLabel = (text, { attr = 'video-ad-countdown', rendered = true, inBanner = false } = {}) => ({
        textContent: text, getAttribute: name => (name === 'data-a-target' ? attr : null), tagName: 'DIV',
        getClientRects: () => (rendered ? [{}] : []), closest: () => (inBanner ? {} : null)
    });
    // The live engine's playlist clue, as the engine forwards it from its worker.
    const engineClue = clue => listeners['matteo12sa-missed-ad'] && listeners['matteo12sa-missed-ad']({ detail: clue });
    const go = path => { window.location.pathname = path; listeners.currententrychange?.(); };
    const resource = (name, startTime) => observer({ getEntries: () => [{name,startTime}] });
    return { window, page, lines, intervals, run, wait, requested, adLabel, makeVideo, clock, engineClue, go, resource };
}

test('missed-ad alarm: Twitch\'s ad label on screen for 2 s gives the alarm and the details, without personal data', () => {
    const r = alarmRealm();
    r.window[Symbol.for('MATTEO12SA.vaft.displayAdsState')] = { state: 'refusées' };
    r.run(alarmSource);
    assert.equal(r.intervals.length, 1);
    assert.equal(r.intervals[0].ms, 1000);
    r.requested('https://edge.ads.twitch.tv/ads?bp=midroll&afmt=VIDEO&did=SECRETDEVICE&aid=SECRETAD',
        'https://aax-us-east.amazon-adsystem.com/x/px/TWILIGHT_BLOCKER_PROBE_1795977146323/',
        'https://static.twitchcdn.net/assets/app.js');
    r.page.adUi = [r.adLabel('Pub · 0:15')];
    r.wait(1);
    assert.deepEqual(r.lines, [], 'not on the first second: a layout change passes');
    r.wait(2);
    assert.deepEqual(r.lines.map(l => l.text), [
        'Une pub semble passer sans être bloquée : copie ces lignes pour la signaler',
        'Indice : étiquette de pub de Twitch affichée (video-ad-countdown : « Pub · 0:15 »)',
        'Page : direct /fixture_channel — script 38.0.9 — coupure pub gérée par le script : non — pubs fixes : refusées',
        'Vidéos sur la page : flux du lecteur',
        'Demandes de pub parties ces 2 dernières minutes : edge.ads.twitch.tv/ads bp=midroll afmt=VIDEO'
    ]);
    assert.equal(r.lines[0].style, 'color:#d97706', 'the alarm line is orange');
    assert.ok(r.lines.every(l => !/SECRET|BLOCKER_PROBE|twitchcdn/.test(l.text)), 'no viewer identifier, no Twitch probe, no other request');

    // Still on screen: one alarm per appearance. Back within a minute: still quiet. After a minute: a new alarm.
    r.wait(20);
    assert.equal(r.lines.length, 5);
    r.page.adUi = []; r.wait(2); r.page.adUi = [r.adLabel('Pub · 0:30')]; r.wait(5);
    assert.equal(r.lines.length, 5);
    r.page.adUi = []; r.wait(40); r.page.adUi = [r.adLabel('Pub · 0:45')]; r.wait(3);
    assert.equal(r.lines.length, 10);
});

test('missed-ad alarm: an empty, hidden or ad-free label, a lookalike name, or the script\'s own banner, says nothing', () => {
    for (const label of [{ text: '   ' }, { text: 'Pub', rendered: false }, { text: 'Pub bloquée', inBanner: true },
        { text: 'Regarder sans pub avec Turbo', attr: 'video-ad-free-upsell' }, { text: 'Statistiques', attr: 'video-advanced-stats' }]) {
        const r = alarmRealm();
        r.run(alarmSource);
        r.page.adUi = [r.adLabel(label.text, label)];
        r.wait(10);
        assert.deepEqual(r.lines, [], JSON.stringify(label));
    }
});

test('missed-ad alarm: the picture pushed into a corner gives the alarm, letterboxing and small players do not', () => {
    const shrunk = alarmRealm({ href: 'https://www.twitch.tv/videos/123456789' });
    shrunk.run(alarmSource);
    shrunk.page.videos = [shrunk.makeVideo({ box: rect(768, 432) })];
    shrunk.wait(3);
    assert.equal(shrunk.lines[1].text, 'Indice : image du direct rétrécie à 60 % du lecteur (pub en incrustation ?)');
    assert.match(shrunk.lines[2].text, /^Page : VOD \/videos\/123456789 — script 38\.0\.9 — coupure pub gérée par le script : non — pubs fixes : inconnu$/);

    const normal = [
        rect(1280, 720),// the picture fills the player
        rect(1280, 540),// another shape (letterboxing): the box keeps the player's width
        rect(405, 720)// a vertical stream: much narrower, but not the player's proportions
    ];
    for (const box of normal) {
        const r = alarmRealm();
        r.run(alarmSource);
        r.page.videos = [r.makeVideo({ box })];
        r.wait(10);
        assert.deepEqual(r.lines, [], 'box ' + box.width + 'x' + box.height);
    }
    // The mini-player shrinks the player box itself: too small to judge.
    const mini = alarmRealm();
    mini.run(alarmSource);
    mini.page.playerRect = rect(240, 135);
    mini.page.videos = [mini.makeVideo({ box: rect(120, 68) })];
    mini.wait(10);
    assert.deepEqual(mini.lines, []);
    // A separate ad video the script hid is not the stream, and is listed as such.
    const withAd = alarmRealm();
    withAd.run(alarmSource);
    withAd.page.videos = [withAd.makeVideo({ box: rect(320, 180), src: 'https://m.media-amazon.com/ad.mp4', hidden: true, paused: true }), withAd.makeVideo()];
    withAd.wait(10);
    assert.deepEqual(withAd.lines, []);
    withAd.page.adUi = [withAd.adLabel('Pub')];
    withAd.wait(3);
    assert.equal(withAd.lines[3].text, 'Vidéos sur la page : m.media-amazon.com (cachée par le script), en pause ; flux du lecteur');
});

test('missed-ad alarm: the engine\'s playlist clue gets the full report, a page without player is not watched', () => {
    const r = alarmRealm({ version: null });
    r.run(alarmSource);
    r.engineClue('la playlist de somechannel a des segments qui ne sont pas du direct, sans annonce de pub connue du script (titres : Amazon|… ; annonces inconnues : twitch-renamed-ad)');
    assert.deepEqual(r.lines.map(l => l.text), [
        'Une pub semble passer sans être bloquée : copie ces lignes pour la signaler',
        'Indice : la playlist de somechannel a des segments qui ne sont pas du direct, sans annonce de pub connue du script (titres : Amazon|… ; annonces inconnues : twitch-renamed-ad)',
        'Page : direct /fixture_channel — script inconnue — coupure pub gérée par le script : non — pubs fixes : inconnu',
        'Vidéos sur la page : flux du lecteur',
        'Demandes de pub parties ces 2 dernières minutes : aucune'
    ]);
    // No player on the page (directory, settings...): the label and picture checks do nothing.
    const none = alarmRealm();
    none.run(alarmSource);
    none.page.player = false;
    none.page.adUi = [none.adLabel('Pub')];
    none.wait(10);
    assert.deepEqual(none.lines, []);
});

test('missed-ad alarm: during a break the script blocks, and 15 s after it, Twitch\'s own label is not an alarm', () => {
    const r = alarmRealm();
    r.run(alarmSource);
    // Seen on 30 Nov 2026 while the ad was blocked: Twitch's label "Retrouvez <chaîne> après cette publicité".
    r.page.banner = { style: { display: '' } };
    r.page.adUi = [r.adLabel('Retrouvez buster après cette publicité ; restez pour la suite', { attr: 'video-ad-label' })];
    r.page.videos = [r.makeVideo({ box: rect(768, 432) })];
    r.wait(30);
    assert.deepEqual(r.lines, []);
    // Break over: still quiet for 15 s (the player reloads), then a label still there is an alarm.
    r.page.banner.style.display = 'none';
    r.wait(14);
    assert.deepEqual(r.lines, []);
    r.wait(4);
    assert.equal(r.lines[0].text, 'Une pub semble passer sans être bloquée : copie ces lignes pour la signaler');
    assert.match(r.lines[2].text, /coupure pub gérée par le script : non/);
});
test('missed-ad alarm: other origins, frames and a second copy install nothing more', () => {
    for (const options of [{ href: 'https://player.twitch.tv/?channel=x' }, { framed: true }]) {
        const r = alarmRealm(options);
        r.run(alarmSource);
        assert.equal(r.intervals.length, 0);
    }
    const twice = alarmRealm();
    twice.run(alarmSource);
    twice.run(alarmSource);
    assert.equal(twice.intervals.length, 1);
});

test('missed-ad alarm: changes of channel and VOD drop old requests, late responses and the old banner', () => {
    for (const path of ['/next','/videos/123']) {
        const r = alarmRealm();
        r.run(alarmSource);
        r.requested('https://edge.ads.twitch.tv/old');
        r.page.banner={style:{display:'block'},dataset:{tasChannel:'fixture_channel'}};
        r.wait(3);
        r.go(path);
        r.resource('https://edge.ads.twitch.tv/late',2500);
        r.resource('https://edge.ads.twitch.tv/current',3001);
        r.page.adUi=[r.adLabel('Pub')];
        r.wait(3);
        assert.equal(r.lines.length,5);
        assert.match(r.lines[2].text,/gérée par le script : non/);
        assert.match(r.lines[4].text,/current$/);
        assert.doesNotMatch(r.lines[4].text,/old|late/);
    }
});

test('missed-ad alarm: an ad blocked in the popout, the moderator view or the small player is not an alarm', () => {
    for (const [path, playing, alarms] of [['/popout/fixture_channel/player', 'fixture_channel', 0], ['/moderator/fixture_channel', 'fixture_channel', 0],
        ['/directory', 'fixture_channel', 0], ['/', 'fixture_channel', 0], ['/fixture_channel/', 'fixture_channel', 0], ['/next', 'next', 1]]) {
        const r = alarmRealm({ href:'https://www.twitch.tv' + path });
        r.run(alarmSource);
        r.window[Symbol.for('MATTEO12SA.vaft.playsChannel')] = channel => channel === playing;
        r.page.banner = { style:{ display:'block' }, dataset:{ tasChannel:'fixture_channel' } };
        r.page.adUi = [r.adLabel('Retrouvez fixture_channel après cette publicité', { attr:'video-ad-label' })];
        r.wait(30);
        assert.equal(r.lines.filter(line => line.text.startsWith('Une pub semble passer')).length, alarms, path);
    }
});

test('missed-ad alarm: a fast round trip starts a new visit even between two ticks', () => {
    const r=alarmRealm();
    r.run(alarmSource);
    r.page.adUi=[r.adLabel('Pub')];
    r.wait(3);
    r.go('/FIXTURE_CHANNEL/');
    r.wait(3);
    assert.equal(r.lines.length,5);
    r.go('/elsewhere');
    r.go('/fixture_channel');
    r.wait(3);
    assert.equal(r.lines.length,10);
});

test('missed-ad alarm: partial observations from two different videos do not add up', () => {
    const r=alarmRealm();
    r.run(alarmSource);
    r.page.adUi=[r.adLabel('Pub')];
    r.wait(2);
    r.page.videos=[r.makeVideo()];
    r.wait(2);
    assert.equal(r.lines.length,0);
    r.wait(1);
    assert.equal(r.lines.length,5);
});

test('missed-ad alarm: a video fed outside the page is named as the player\'s, a camera is not', () => {
    const r = alarmRealm();
    r.run('globalThis.MediaSourceHandle = class {};' + alarmSource);
    r.page.videos[0].currentSrc = '';
    r.page.videos[0].srcObject = r.run('new MediaSourceHandle()');
    r.page.videos.push({ ...r.makeVideo({ src: '' }), srcObject: { getTracks: () => [] } });
    r.page.adUi = [r.adLabel('Pub · 0:15')];
    r.wait(3);
    assert.equal(r.lines[3].text, 'Vidéos sur la page : flux du lecteur ; sans source');
});
