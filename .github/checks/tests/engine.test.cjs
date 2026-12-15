'use strict';

// Live engine: upstream vaft 68.5.7 with only the documented MATTEO12SA changes, and those changes at work.
// The engine runs end to end, in a browser against a fake Twitch, in live-engine.cjs.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { legacySource, isMutant } = require('./helpers.cjs');
// A top-level function of the live engine (4-space indent), as written in the script.
const grab = name => legacySource.match(new RegExp('\\n    (?:async )?function ' + name + '\\([^)]*\\) \\{\\n[\\s\\S]*?\\n    \\}\\n'))?.[0];

// 38.0.0: the live engine is vaft 68.5.7 from ryanbr/TwitchAdSolutions, file vaft/vaft.user.js at commit
// 74f1248f22a61fcbb559882f93cb60ca25b414e8 (git blob c80fb54fb3bedc72d0b2d0cf8ad3e90607fa6744). Its body after
// the metadata block hashes to ba3df7aa9b02f23d9a61c0b013a39541039ba888b34d6ea50e48aeb160763abc; the hash below
// is that same body with these documented changes and nothing else (each changed line carries "MATTEO12SA"):
//   1. 38.0.0: the notice line shows the French text;
//   2. 38.0.1: the buffering monitor reschedules itself through one stored timer, because upstream started an
//      extra polling chain on every tab return (measured on Twitch: 10 ticks per 6 s became 110 after 10 returns);
//   3. 38.0.2: a playlist-processing error rejects the worker request instead of leaving it pending;
//   4. 38.0.2: the page fetch hook no longer assumes a GQL call carries headers;
//   5. 38.0.2: after a reload and on tab return, the engine acts on the player's own video, and its drift
//      correction, auto-resume and separate-ad-video hiding apply to live content only;
//   6. 38.0.2: the ad-completion spoofing (off by default upstream, never executed here) is removed;
//   7. 38.0.3: every console line goes through vaftLog (coloured MATTEO12SA tag, detailed journal off by
//      default, switched with matteo12saDebug()), and eight always-visible lines in French are added;
//   8. 38.0.4: a stream that is no longer polled is forgotten only while another stream is active, so a paused
//      player keeps its ad filtering (approach of Helli24/TwitchAdSolutions v68.11.0);
//   9. 38.0.5: when the script started after Twitch's player worker, the monitor notices the unhooked worker
//      on a live stream and recovers: one player reload, then one page reload at most every 10 minutes per tab
//      (approach of Helli24/TwitchAdSolutions v68.6.0 and v68.9.0);
//  10. 38.0.6: the page is reported visible to Twitch, which lowered a hidden tab to 360p, while the engine reads
//      the real state through isPageHidden(); recovery segments are emptied at break end and never replayed when
//      older than 30 s (approach of Helli24 v68.12.2); the post-break wedge check skips hidden ticks and the
//      position-jump check discounts the elapsed time (approach of xBandaku/TwitchAdSolutions 68.5.47 and 68.5.49);
//      a player left dead after a reload by the script (error screen in any language, or an empty video) gets an
//      'error-recovery' reload that also works on a player that looks paused; right after a reload the single
//      backup probe starts at the head of the order and an ad-laden commit is never pinned (xBandaku 68.5.44,
//      rrro0orrr 68.5.48); page values written into the worker code are JSON strings; worker-crash reloads are
//      limited to two per 5 minutes; the buffer monitor arms its next tick first; two master-playlist guards;
//  11. 38.0.7: live media playlists lose their #EXT-X-DATERANGE lines of CLASS "twitch-maf-ad" (read as an
//      attribute, so with ID first as Twitch writes it), which start the ad that shrinks the stream into a corner
//      (approach of GosuDRM/TTV-AB 28.0.0, Purple Adblock and rrro0orrr/TwitchAdSolutions); a mute or a pause the
//      user made, read from their input on the player (approach of Helli24 v68.9.1), is kept across reloads and
//      respected by the dead-player check; the never-matching "twitch-trigger" signifier is removed;
//  12. 38.0.8: the user's mute is read on the player's own video, including at hard-reload time; the recycled-video
//      restore stamps only that video and leaves it muted when the user muted it; Space and the arrows count as
//      player input only when nothing else has the focus;
//  13. 38.0.9: missed-ad alarm, playlist side: segments that are not live in a live playlist with no known ad marker are
//      sent to the page (message MissedAdAlarm, then a window event) for the alarm's report (approach of Helli24/
//      TwitchAdSolutions); nothing is blocked by it. The version is exposed for that report;
//  14. 38.1.0: backup streams (approach of Helli24/TwitchAdSolutions v68.8.0 to v68.14.0, also in xBandaku 68.5.45):
//      a committed backup playlist is renumbered onto the live numbering, matched by PROGRAM-DATE-TIME, once per
//      backup session and break (AlignBackupSequence); an ad-laden backup session is kept for up to 60 s of ads instead
//      of a new token on every poll, the last resort stays on the active type, and while every type carries ads no
//      early reload and no loading-circle reload is made (KeepBackupSessions); a live media playlist no master
//      registered gets an 'untracked-ads' reload when it carries ads, at most one per 30 s and two per 10 minutes,
//      VOD playlists and the mini player's variants left alone (UntrackedReload). Each can be switched off;
//  15. 38.1.1: stabilisation. The backup offset comes from EXT-X-TWITCH-LIVE-SEQUENCE, the same on every token, when
//      the live segments open both playlists (Purple B-054, B-057, B-060), PROGRAM-DATE-TIME being only the fallback,
//      and that tag is no longer shifted; nested frames are found with window.self !== window.top; the engine version
//      is 9999 and any vaft already active makes it stand down (ryanbr 68.5.14 uses 100); a worker answer with status
//      101/204/205/304 gets no body (ryanbr 68.5.13); the GQL timeout also covers the body and a body that is not JSON
//      goes out as it is (xBandaku 68.5.8, 68.5.42); the worker-script cache keeps one entry; the player's video is
//      looked for in the player box first (ryanbr 68.5.12); hasHadData is reset on a channel change; on "Auto" the
//      quality playing is no longer saved as the viewer's choice before a reload (it became a fixed 720p60 after an
//      ad); the copy of the player settings kept for reloads forgets a removed key; two error lines in French. Upstream code that never ran with this script's settings is removed: the CSAI
//      fast path, the sticky CSAI path and its escape hatch (LastBreakUsedEscapeHatch is now LastBreakAllSourceAdLaden),
//      the fallback player type, BackupSwapFirst, SoftReloadNoStrip and the 'post-ad' reload kind, SkipPlayerReloadOnHevc,
//      AlwaysReloadPlayerOnAd, PlayerBufferingFix, PlayerBufferingDoPlayerReload, the preroll buffering check,
//      IsAdStrippingEnabled, AllSegmentsAreAdSegments, the CSAI request counters and their XHR hook,
//      window.reloadTwitchPlayer and window.allSegmentsAreAdSegments, with comments and log lines that named them;
//  16. 38.1.2: a backup search that ends after its break (a later poll ended it meanwhile) blanks the ads of its old
//      playlist on a copy of the stream's state and returns: it no longer leaves the stripping flag on after the break
//      nor asks a second reload (found by live-faults.cjs);
//  17. 38.2.0, phase 2 (each shown by a test that failed on 38.1.2): during a break, a clean-looking poll that still lists
//      segments not titled "live" (an ad whose marker left with its first segment, ryanbr 68.5.66) has them blanked, its
//      segments announced ahead dropped, does not count toward the break end and is not taken for a dead stream; the teardown counter TotalAllStrippedPolls is read before its reset (ryanbr
//      68.5.52); the backup master, the backup playlist and the check of a kept master are cut after 8 s and answer 504
//      (fetchPlaylistWithin; ryanbr 68.5.11), and a kept master that gets no answer is kept, its stream's state with it;
//      the server time is read in either master form whatever the address; on a
//      blanked playlist the stitched-ad and quartile DATERANGE lines are removed (RemoveBlankedAdMarkers, Purple F-20);
//      the missed-ad alarm knows the "timestamp" class by its exact name; the page fetch hook reads Twitch's GraphQL by its
//      exact origin, from a string or a URL, with headers as an object or a Headers object (ryanbr 68.5.29/30); an error
//      of Twitch's worker is acted on only if the picture has not moved in 5 s (ryanbr 68.5.19, TTV-AB 28.0.2); the
//      browser's media controls are handled by the script, and a pause they make while the tab is hidden is not undone
//      on return, as a pause from the viewer's input (Twitch registers no Media Session action); no player or page reload
//      while the computer is offline, and no attempt of a counted repair spent (ryanbr 68.5.9). Switches: localStorage
//      matteo12sa_removeBlankedAdMarkers, matteo12sa_workerErrorWatch, matteo12sa_holdMediaKeyPause, matteo12sa_offlineNoRepair.
//  18. 38.3.0: a break a clean Source backup carried whole (one type at every poll, no frozen poll, no blank segment given to
//      the player, no early reload, live segments listed, not an HEVC/AV1 player moved to AVC) ends without a reload
//      ('post-ad'): the page asks
//      Twitch's player how far behind live it plays (getLiveLatency), moves ahead in the downloaded video to keep what a
//      new player keeps (1.1 s, 3.6 s outside low latency) when that spares the reload, and reloads as before past 7 s, when
//      loading, or when the delay is unknown; the picture-in-picture downgrade to pause/play comes after that check, so a
//      player that needs nothing gets nothing; no early reload within 3 s of a reload (an HEVC stream got a second, full
//      reload right after its AVC one; ryanbr 68.5.95). Switch: localStorage matteo12sa_nativeAdEnd.
//  19. 38.4.0, the end of a break on Twitch's live mark (ryanbr 68.5.76 to 68.5.90, Helli24 68.18.0; each shown by a test
//      that failed on 38.3.0, held-break.cjs and page-player.cjs): a poll whose twitch-stream-source "live" line starts
//      after the last stitched ad, with 2 live segments after the finished ads (4 without the release), counts as clean,
//      in and out of a break, and its ads get the blank video (LiveMarkerBreakEnd); from that mark on, the live playlist
//      given to the player, and a backup's from its own mark, loses everything before its last live segments, with
//      MEDIA-SEQUENCE and EXT-X-TWITCH-ELAPSED-SECS raised by what was taken out, and stays so after the break while
//      Twitch keeps the block, as does a live playlist that opens with finished ads and that mark with no break before
//      (EarlyAdRelease); a break whose live playlist was released ends with the page's check ('post-ad') instead of a
//      reload, except after the move to AVC or on an HEVC/AV1 stream (SkipReloadAfterRelease), and that check makes no
//      move ahead in the downloaded video when the player got the blank video during the break (Twitch's player then
//      started again from the first segment after the ad, further behind live);
//      the page moves a player stuck in the hole the ad left into the video downloaded past it, 3 s after the release
//      and at the end-of-break check, then reloads it 3 s later if it is still stuck (releaseGapSeek); while every
//      backup type carries ads, no clean snapshot nor recovery segment is replayed (NoReplayWhileAllAds). Switches:
//      localStorage matteo12sa_liveMarkerBreakEnd, matteo12sa_earlyAdRelease, matteo12sa_skipReloadAfterRelease,
//      matteo12sa_releaseGapSeek, matteo12sa_noReplayWhileAllAds.
//  20. 38.4.0, console lines that say what happens (live-faults.cjs and live-engine.cjs): the move to the autoplay
//      backup names the quality the player gets, read from that backup's master as getStreamUrlForResolution picks it
//      (it offers 360p and 160p only: a player still at 160p got 160p, announced as 360p); the end-of-ad line gives the
//      time the script blocked ("s de blocage"), not a length the ad itself did not have.
//  21. 38.5.0, "zero 360p" (scamorza/TwitchAdBlock 2.3.0, MIT licence, for the backup viewer of its own; each shown by a
//      test that failed on 38.4.0, zero-360p.cjs): the backup tokens are asked as a viewer of their own, with the
//      Client-ID, the client version and a device ID of their own only, and each backup master is a playback session
//      of its own (new play_session_id and p); a type whose token Twitch refuses that way (an answer other than 200, no
//      token, or a token that may not watch) is asked with the page's identity for 10 min (BackupAsOwnViewer);
//      'mobile_feed', asked with platform 'android', is the first backup type and a full-quality one; outside a break,
//      the mobile_feed and site backups are opened ahead (token and master), never read before the break, opened again
//      after 8 min, dropped at the end of a break, and not opened at all when the page's token says the viewer gets no
//      ad (WarmBackupTypes, keepBackupsReady); the 360p backup stays behind every full-quality
//      type, and the fast first try of it is off (FullQualityFirst). Switches: localStorage matteo12sa_mobileFeedBackup,
//      matteo12sa_backupAsOwnViewer, matteo12sa_warmBackups, matteo12sa_fullQualityFirst.
//  22. 39.0.0, the live-number table (the idea of scamorza/TwitchAdBlock 2.3.0, MIT licence, written anew here; live-table.cjs):
//      on a live stream whose segments carry Twitch's number (EXT-X-TWITCH-LIVE-SEQUENCE), the playlist given to the player
//      is written from a table of those numbers, one per variant: each number comes from the page's own playlist or, in a
//      break, from a clean backup, and an ad segment nothing replaces gets the blank video; a number keeps its stream and
//      its date once given, nothing is given past the last number the page's playlist listed, segments of two streams are
//      cut by EXT-X-DISCONTINUITY, a backup's look-ahead is given in a break only, and a variant's break ends only when no
//      other variant read in the last 6 s is still in it; the backups are opened ahead (token and master) and never read
//      before the break (tableWarm, in place of keepBackupsReady), and kept in a break until each has carried an ad for
//      60 s; a player in HEVC or AV1 moves to AVC before any blank video (tableMoveToAvc), and back at the end of the
//      break; a break a backup carried whole ends with the page's check ('post-ad'), and after blank video the blank
//      numbers before the live stream leave the playlist (skipTo). A stream without those numbers keeps the 38.5.0
//      engine (processPlaylist). Switch: localStorage matteo12sa_liveTable.
//  23. 39.1.0: validate backup playlists, share warm-up requests, bound end-of-break polling, keep codec transitions
//      inside a break, protect an opening HEVC/AV1 decoder, and release retired streams. Handle missing live numbers,
//      held tails, per-quality offsets, map changes, marked slots and nativeAdEnd. Prefer resolution before fps.
//      Reuse the pre-read blob, support Request, URL and signed playlist addresses, isolate GraphQL batch operations.
//      Scope player repairs and settings to their session, recover gaps and failed nudges, remove speed changes,
//      explain reloads. Track stalled startup and late polls, guard missing media sequences, wait for fillable gaps.
//      See stability.test.cjs and the table + page browser tests.
//  24. 39.1.1: retry compatible streams on enhanced-only players, recognise held ad tails and expired ad markers
//      on backups, and stop stale token replies before the master request.
//  25. 39.2.0: during autoplay only, probe one better existing session at most every four seconds, without blocking
//      the working stream. Ignore stale or disjoint replies. Controlled by the existing FullQualityFirst option.
//  26. 39.2.1: drop unused opening-ad reads in both engines, skip expensive debug formatting when disabled,
//      and preserve the missed-ad alarm for unprotected media instead of already filtered addresses.
//  27. 39.2.2: return already-decoded internal playlist text, rank eligible upgrades only, and reject
//      holes or repeated numbers in the new part of a candidate before updating the table.
//      Keep the MIT notice with the installed copy. Inspect foreign Worker prototypes once, stop on a cycle,
//      and ignore late pause/play events from detached elements or a pause at the end of playback.
//  28. 39.2.3: rotate only compatible quality upgrades and ignore obsolete checks before starting
//      the shared delay. Point to LICENSE and retain contributor credits in the metadata.
//  29. 39.4.0: check ownership on worker errors and deferred repairs. Detach terminated workers and
//      ignore media events from an inactive player even while its video remains in the document.
//  30. 39.5.0: dispatch each tracked playlist once. The normal live path shares status, snapshots and
//      diagnostics with the compatibility path. Select fallback on the first unnumbered live item.
//  31. 39.5.1: share session warm-up and master validation across both paths. Discard retired sessions
//      and stop compatibility warm-ups at the start of a break, even if a reply arrives after its end.
//      Validate fallback media independently of Twitch numbering. Keep unmarked ads out of the clean cache.
//  32. 39.6.0: bound sequence arithmetic, prune advancing windows incrementally, read the current edge
//      directly and retain the two-item confirmation before dropping the entire frozen window.
//      Parse frequent tags first, reusing only the duration and title of identical EXTINF lines.
//      Share a bounded opening wait, release it on usable backup video and check buffered gaps
//      sooner during numbered breaks. Follow the same stalled video briefly across the end.
//      Defer speculative backup preparation until a clean poll at least 1.8 s after the first.
//  33. 39.7.0: continue the table above an opening ad given raw (mainK places the raw positions) and from the
//      raw playlist's last discontinuity domain; count a change of stream before the window's first segment after
//      a skip, also within one stream for an explicit cut or a new MAP; a shorter raw playlist leaves the domain.
//      Keep a backup session after one passing read failure, until a second one in a row on that same session (any
//      valid answer ends the run). Reload once on a mid-stream switch to the compatibility engine. Give a number
//      announced ahead the very segment announced only across two streams with the same MAP and no explicit cut.
//      Restore sound and settings per reload rather than per input; the wheel alone never mutes; take back the
//      script's own quality write. Keep the end-of-break delay check when the player recovers by itself, only with
//      a delay read as a number, and never reload blind there.
test('live engine is upstream vaft 68.5.7 with only the documented changes', { skip: isMutant && 'copie cassée exprès' }, () => {
    const body = legacySource.slice(legacySource.indexOf('// ==/UserScript==') + '// ==/UserScript=='.length).trim();
    assert.equal(crypto.createHash('sha256').update(body).digest('hex'),
        '3e96ef1288cf1681dec2bc8398283d1080d6a3f8d9ea0803ef1894a4c659e36f');
    // No direct console call is left in the engine: every line goes through vaftLog and carries the MATTEO12SA tag.
    assert.doesNotMatch(body, /console\.(log|error|warn|info|debug)\(/);
    // Test overhaul (Dec 2026): no other line of this test reads the code's text. The fingerprint above already changes
    // with any edit, and each documented change is checked at work, here and in the browser tests (live-engine,
    // live-faults, page-player); mutants.cjs shows that each of those checks fails when its fix is undone.
});

test('worker inspection handles throwing wrappers and cycles without changing their prototypes', () => {
    const scope = vm.createContext({ workerStringConflicts:['unwanted'], workerStringReinsert:[] });
    vm.runInContext(['inspectWorkerChain','getCleanWorker','isValidWorker'].map(grab).join('\n'),scope);
    class Original {}
    class unwanted extends Original {}
    assert.equal(scope.getCleanWorker(scope.inspectWorkerChain(unwanted)),Original);
    const bad = new Proxy(Original,{ getPrototypeOf(){ throw Error('unreadable'); } });
    const cycle = new Proxy(Original,{ getPrototypeOf(){ return cycle; } });
    const noText = new Proxy(Original,{ get(target,key){ if (key === 'toString') throw Error('no text'); return target[key]; } });
    for (const wrapper of [bad,cycle,noText]) assert.equal(scope.inspectWorkerChain(wrapper),null);
    assert.equal(scope.isValidWorker(noText),false);
    assert.equal(Object.getPrototypeOf(unwanted),Original);
});

test('obsolete videos cannot pause or resume the active player', () => {
    const listeners = {};
    const video = { isConnected:true, ended:false, addEventListener:(name,fn)=>{listeners[name]=fn;} };
    const state = { userPauseIntent:false, lastUserInputAt:Date.now() };
    const hook = grab('monitorPlayerBuffering').match(/if \(video && !video\.__tasIntentHooked\) \{[\s\S]*?\n                \}/)[0];
    let current = {};
    const playerForMonitoringBuffering = { player: { getHTMLVideoElement: () => current } };
    vm.runInNewContext(hook, {video, playerBufferState:state, playerForMonitoringBuffering, UserInputWindowMs:5000});
    listeners.pause();
    assert.equal(state.userPauseIntent,false);
    current = video;
    video.ended = true;
    listeners.pause();
    assert.equal(state.userPauseIntent,false);
    video.ended = false;
    video.isConnected = false;
    listeners.pause();
    assert.equal(state.userPauseIntent,false);
    video.isConnected = true;
    listeners.pause();
    assert.equal(state.userPauseIntent,true);
    assert.equal(state.userPausedByInput,true);
    video.isConnected = false;
    listeners.play();
    assert.equal(state.userPauseIntent,true);
    video.isConnected = true;
    current = {};
    listeners.play();
    assert.equal(state.userPauseIntent,true);
    current = video;
    listeners.play();
    assert.equal(state.userPauseIntent,false);
});

test('engine logger: tag on every line, detailed journal hidden until it is switched on', () => {
    const fnSource = legacySource.match(/\n    function vaftLog\(text, level\) \{\n[\s\S]*?\n    \}\n/)?.[0];
    assert.ok(fnSource, 'vaftLog must be a plain function declaration');
    const make = stored => {
        const out = [];
        const context = vm.createContext({
            console: { log: (...a) => out.push(['log', ...a]), error: (...a) => out.push(['error', ...a]) },
            localStorage: { getItem: () => stored }
        });
        vm.runInContext(fnSource, context);
        return { out, log: (...a) => vm.runInContext('vaftLog', context)(...a), ctx: context };
    };
    const quiet = make(null);
    quiet.log('[AD DEBUG] detail line');
    quiet.log('[AD DEBUG] Pub bloquée', 'ok');
    quiet.log('Attention', 'warn');
    quiet.log('Cassé', 'error');
    assert.deepEqual(quiet.out.map(l => [l[0], l[1], l[3], l[4]]), [
        ['log', '%cMATTEO12SA%c %s', 'color:#22a06b', 'Pub bloquée'],
        ['log', '%cMATTEO12SA%c %s', 'color:#d97706', 'Attention'],
        ['error', '%cMATTEO12SA%c %s', '', 'Cassé']
    ]);
    assert.ok(quiet.out.every(l => l[2].startsWith('background:#9146FF')));
    // The text is passed as a %s value, so a "%" inside it is never read as a format.
    const detailed = make('1');
    detailed.log('[AD DEBUG] 100%c done', { extra: true });
    assert.deepEqual(detailed.out[0].slice(1), ['%cMATTEO12SA%c %s', detailed.out[0][2], 'color:#888', '100%c done', { extra: true }]);
    // In the worker there is no localStorage: the journal stays off instead of throwing.
    const worker = vm.createContext({ console: { log() { throw new Error('should stay silent'); } } });
    vm.runInContext(fnSource, worker);
    vm.runInContext("vaftLog('detail')", worker);
});

// 38.0.4: a stream must stay registered while its player is paused, or its ads pass unfiltered on resume.
test('stream pruning keeps a paused stream and drops one the viewer left', () => {
    const fnSource = legacySource.match(/\n    function pruneStreamInfos\(\) \{\n[\s\S]*?\n    \}\n/)?.[0];
    assert.ok(fnSource, 'pruneStreamInfos must be a plain function declaration');
    const minutes = n => Date.now() - n * 60 * 1000;
    const prune = streams => {
        const byUrl = Object.create(null);
        for (const name in streams) for (const url in streams[name].Urls || {}) byUrl[url] = streams[name];
        const context = vm.createContext({ StreamInfos: streams, StreamInfosByUrl: byUrl, StreamInfoMaxAgeMs: 30 * 60 * 1000 });
        vm.runInContext(grab('retireStream') + fnSource + '\npruneStreamInfos();', context);
        return { names: Object.keys(streams), urls: Object.keys(byUrl) };
    };
    const stream = (seenMinutesAgo, url) => ({ LastSeenAt: minutes(seenMinutesAgo), Urls: { [url]: {} } });

    // Paused for three hours, nothing else polled in this worker: the stream and its playlist URLs stay known.
    assert.deepEqual(prune({ paused: stream(180, 'paused.m3u8') }), { names: ['paused'], urls: ['paused.m3u8'] });
    // The viewer moved to another channel, which is being polled: the old stream is dropped.
    assert.deepEqual(prune({ left: stream(45, 'left.m3u8'), current: stream(0, 'current.m3u8') }),
        { names: ['current'], urls: ['current.m3u8'] });
    // Two recent streams are both kept, and a malformed entry is always removed.
    assert.deepEqual(prune({ a: stream(5, 'a.m3u8'), b: stream(29, 'b.m3u8'), broken: { Urls: { 'x.m3u8': {} } } }).names, ['a', 'b']);
});

// 38.0.5: recovery when the script started after Twitch's player worker.
test('late start: an unhooked live worker gets one player reload, then one guarded page reload', () => {
    const block = legacySource.match(/\n    const unhookedWorkerState = [\s\S]*?\n    \/\/ Poll the player state/)?.[0];
    assert.ok(block, 'late-start recovery block not found');
    const make = () => {
        const events = [];
        const stores = { local: {}, session: {} };
        const storage = bag => ({ getItem: k => (k in bag ? bag[k] : null), setItem: (k, v) => { bag[k] = String(v); } });
        const state = { now: 1000000, hidden: false, offline: false };
        const context = vm.createContext({
            hookedTwitchWorkers: new WeakSet(), playerBufferState: { userPauseIntent: false },
            document: { pictureInPictureElement: null }, isPageHidden: () => state.hidden,
            localStorage: storage(stores.local), sessionStorage: storage(stores.session),
            location: { reload: () => events.push('page-reload') },
            vaftLog: (text, level) => { if (level) events.push(level + ': ' + text); },
            doTwitchPlayerTask: (...args) => events.push('player-reload ' + args.join(',')),
            skipRepairOffline: () => state.offline, isOfflineNow: () => state.offline,// 38.2.0 (A4)
            Date: { now: () => state.now }, parseInt, Math, String
        });
        vm.runInContext(block.replace(/\n    \/\/ Poll the player state$/, ''), context);
        const video = { isConnected: true, readyState: 4, paused: false, ended: false };
        const player = worker => ({ core: { worker }, getHTMLVideoElement: () => video });
        const check = (worker, isLive = true) => context.checkUnhookedPlayerWorker(player(worker), isLive);
        return { events, state, context, stores, video, check };
    };
    const worker = () => ({ postMessage() {} });

    // A worker created through the hook never triggers anything.
    const fine = make(); const hooked = worker(); fine.context.hookedTwitchWorkers.add(hooked);
    fine.check(hooked); fine.state.now += 60000; fine.check(hooked);
    assert.deepEqual(fine.events, []);

    // An unhooked worker: nothing for 5 s, then the player reload, then the page reload, then silence.
    const late = make(); const stranger = worker();
    late.check(stranger); late.state.now += 4000; late.check(stranger);
    assert.deepEqual(late.events, []);
    late.state.now += 1500; late.check(stranger);
    assert.equal(late.events.length, 2);
    assert.match(late.events[0], /^warn: Le script a démarré après le lecteur/);
    assert.equal(late.events[1], 'player-reload false,true,worker-recovery');
    late.state.now += 6000; late.check(stranger);
    assert.match(late.events[2], /^warn: .*rechargement de la page$/);
    assert.equal(late.events[3], 'page-reload');
    late.state.now += 60000; late.check(stranger); late.check(stranger);
    assert.equal(late.events.length, 4);

    // 38.2.0 (A4): offline, neither reload is spent; the page reload comes once the network is back.
    const offline = make(); const w4 = worker();
    offline.state.offline = true;
    offline.check(w4); offline.state.now += 6000; offline.check(w4);
    assert.deepEqual(offline.events, [], 'nothing while offline');
    offline.state.offline = false;
    offline.check(w4);
    assert.equal(offline.events.at(-1), 'player-reload false,true,worker-recovery');
    offline.state.now += 6000; offline.state.offline = true; offline.check(w4); offline.check(w4);
    assert.ok(!offline.events.some(e => e === 'page-reload' || /Recharge la page pour l'activer/.test(e)), 'the page reload is not given up offline: ' + offline.events.join(' | '));
    offline.state.offline = false; offline.check(w4);
    assert.equal(offline.events.at(-1), 'page-reload', 'the page reload once back online');

    // The page reload is refused when this tab was reloaded less than 10 minutes ago, and says so once.
    const guarded = make(); const w2 = worker();
    guarded.stores.session.matteo12sa_unhookedPageReloadAt = String(guarded.state.now - 60000);
    guarded.check(w2); guarded.state.now += 6000; guarded.check(w2); guarded.state.now += 6000; guarded.check(w2); guarded.check(w2);
    assert.equal(guarded.events.filter(e => e === 'page-reload').length, 0);
    assert.equal(guarded.events.filter(e => /Recharge la page pour l'activer/.test(e)).length, 1);

    // Never on a VOD, on a paused video, or in a hidden tab.
    for (const tweak of [t => ({ isLive: false }), t => { t.video.paused = true; return {}; }, t => { t.state.hidden = true; return {}; }]) {
        const quiet = make(); const w3 = worker(); const opts = tweak(quiet);
        const isLive = opts.isLive !== false;
        quiet.check(w3, isLive); quiet.state.now += 20000; quiet.check(w3, isLive); quiet.state.now += 20000; quiet.check(w3, isLive);
        assert.deepEqual(quiet.events, []);
    }
});

// 38.0.6: Twitch lowers a hidden tab to 360p; the page is reported visible to it, the engine still sees the truth.
test('background quality: Twitch sees a visible page, the engine sees the real state', () => {
    const block = legacySource.match(/\n    const realDocumentHidden = [\s\S]*?\n    let isActivelyStrippingAds = false;/)?.[0];
    assert.ok(block, 'visibility block not found');
    const make = optOut => {
        const state = { hidden: true };
        class Document {}
        Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get() { return state.hidden; } });
        Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get() { return state.hidden ? 'hidden' : 'visible'; } });
        const document = new Document();
        const logs = [];
        const context = vm.createContext({
            Document, document, Object,
            localStorage: { getItem: k => (optOut && k === 'matteo12sa_backgroundQuality' ? 'false' : null) },
            vaftLog: t => logs.push(t)
        });
        vm.runInContext(block.replace(/\n    let isActivelyStrippingAds = false;$/, '') + '\nkeepPageVisibleForTwitch();', context);
        return { state, document, logs, isPageHidden: () => vm.runInContext('isPageHidden()', context) };
    };
    const on = make(false);
    assert.equal(on.document.hidden, false);
    assert.equal(on.document.visibilityState, 'visible');
    assert.equal(on.document.webkitHidden, false);
    assert.equal(on.isPageHidden(), true);
    on.state.hidden = false;
    assert.equal(on.isPageHidden(), false);
    // Opt-out: Twitch keeps seeing the real state.
    const off = make(true);
    assert.equal(off.document.hidden, true);
    assert.equal(off.document.visibilityState, 'hidden');
    assert.equal(off.isPageHidden(), true);
    assert.equal(off.logs.length, 1);
});

// 38.0.6: recovery segments from an earlier break must never be replayed.
test('recovery segments: fresh ones are replayed, old ones and an earlier break are not', () => {
    const pieces = ['declareOptions', 'hasAdTags', 'stripAdSegments'].map(grab);
    assert.ok(pieces.every(Boolean), 'engine functions not found');
    const clock = { now: 1000000 };
    const logs = [];
    const context = vm.createContext({ Date: { now: () => clock.now }, Map, Set, Math, parseInt, isNaN, Infinity, vaftLog: t => logs.push(t) });
    vm.runInContext(pieces.join('\n') + '\ndeclareOptions(globalThis);', context);
    const strip = (text, info) => vm.runInContext('stripAdSegments', context)(text, false, info);
    const live = n => '#EXTINF:2.000,live\nhttps://cdn.example/live-' + n + '.ts';
    const ad = n => '#EXTINF:2.000,\nhttps://cdn.example/ad-' + n + '.ts';
    const playlist = (seq, ...segments) => ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:' + seq, '#EXT-X-DATERANGE:ID="x",CLASS="twitch-stitched-ad"', ...segments].join('\n');
    const info = () => ({ NumStrippedAdSegments: 0, RecoverySegments: [], RecoveryStartSeq: undefined, RecoverySegmentsAt: 0,
        LastCleanNativeM3U8: null, LastCleanNativePlaylistAt: 0, LastPlayerReload: 0, HasLoggedAdAttributes: true, HasLoggedUnknownSignifiers: true });

    // A poll with live segments fills the cache; an all-ad poll 10 s later replays them.
    const fresh = info();
    strip(playlist(100, live(1), live(2), live(3), ad(1)), fresh);
    assert.equal(fresh.RecoverySegments.length, 3);
    clock.now += 10000;
    const replayed = strip(playlist(104, ad(2), ad(3)), fresh);
    assert.match(replayed, /live-3\.ts/);
    assert.match(replayed, /#EXT-X-MEDIA-SEQUENCE:100/);

    // The same cache 31 s old is dropped instead of replayed.
    const stale = info();
    strip(playlist(100, live(1), live(2), live(3), ad(1)), stale);
    clock.now += 31000;
    const notReplayed = strip(playlist(115, ad(4), ad(5)), stale);
    assert.doesNotMatch(notReplayed, /live-\d\.ts/);
    assert.match(notReplayed, /#EXT-X-MEDIA-SEQUENCE:115/);
    assert.equal(stale.RecoverySegments.length, 0);
    assert.ok(logs.some(t => /Recovery segments are 31s old/.test(t)));

});

// 38.0.6: a player left dead after a reload by the script is replaced, in any interface language.
test('dead player: error screen or empty video after our reload gets an error-recovery reload, with limits', () => {
    const block = legacySource.match(/\n    const PlayerErrorCodePattern = [\s\S]*?\n    \/\/ MATTEO12SA: late-start recovery/)?.[0];
    assert.ok(block, 'dead-player block not found');
    const make = () => {
        const clock = { now: 1000000 };
        const events = [];
        const page = { gateText: null, path: '/somechannel', hidden: false, reported: true };
        const playerBufferState = { lastReloadAt: 0, lastReloadPath: null, inAdBreak: false };
        const context = vm.createContext({
            Date: { now: () => clock.now }, Infinity,
            document: {
                pictureInPictureElement: null,
                querySelector: sel => (sel === '[data-a-target="player-overlay-content-gate"]' && page.gateText !== null ? { textContent: page.gateText } : null)
            },
            location: { get pathname() { return page.path; } },
            playerBufferState,
            skipRepairOffline: () => false,// 38.2.0: online here; offline is in page-player.cjs (A4)
            isPageHidden: () => page.hidden,
            get pageReportedVisible() { return page.reported; },
            vaftLog: (text, level) => { if (level) events.push(level + ': ' + text); },
            doTwitchPlayerTask: (...args) => events.push('reload ' + args.join(','))
        });
        vm.runInContext(block.replace(/\n    \/\/ MATTEO12SA: late-start recovery$/, ''), context);
        const video = { isConnected: true, ended: false, readyState: 4, buffered: { length: 1 } };
        const check = (isLive = true) => context.checkDeadPlayer({ getHTMLVideoElement: () => video }, isLive);
        const ourReload = () => { playerBufferState.lastReloadAt = clock.now; playerBufferState.lastReloadPath = page.path; };
        const reloads = () => events.filter(e => e.startsWith('reload '));
        return { clock, events, page, playerBufferState, video, check, ourReload, reloads };
    };

    // French screen seen on Twitch on 28 Nov 2026, and the English one: replaced after 2 s, not before.
    for (const text of ['Une erreur réseau est survenue. Veuillez réessayer. (Erreur 2000)Cliquez ici pour recharger le lecteur',
        'This video is either unavailable or not supported in this browser. (Error #4000)']) {
        const t = make(); t.ourReload(); t.clock.now += 1000; t.page.gateText = text;
        t.check(); t.clock.now += 1500; t.check();
        assert.deepEqual(t.reloads(), []);
        t.clock.now += 600; t.check();
        assert.deepEqual(t.reloads(), ['reload false,true,error-recovery']);
        assert.ok(t.events.some(e => /^warn: Le lecteur est bloqué \(erreur [24]000\)/.test(e)));
    }

    // Other overlays (subscriber-only gate), a VOD, or an error unrelated to the script: nothing.
    const gate = make(); gate.ourReload(); gate.page.gateText = 'Cette vidéo est réservée aux abonnés. Abonnez-vous pour la regarder.';
    gate.check(); gate.clock.now += 5000; gate.check();
    const vod = make(); vod.ourReload(); vod.page.gateText = '(Erreur 2000)'; vod.check(false); vod.clock.now += 5000; vod.check(false);
    const unrelated = make(); unrelated.page.gateText = '(Erreur 2000)'; unrelated.check(); unrelated.clock.now += 5000; unrelated.check();
    const otherPage = make(); otherPage.ourReload(); otherPage.page.path = '/otherchannel'; otherPage.page.gateText = '(Erreur 2000)';
    otherPage.check(); otherPage.clock.now += 5000; otherPage.check();
    for (const t of [gate, vod, unrelated, otherPage]) assert.deepEqual(t.reloads(), []);
    // During an ad break the error screen is acted on even without a reload of ours.
    const inBreak = make(); inBreak.playerBufferState.inAdBreak = true; inBreak.page.gateText = '(Error #4000)';
    inBreak.check(); inBreak.clock.now += 2100; inBreak.check();
    assert.equal(inBreak.reloads().length, 1);

    // Empty video after our reload: only once it has been empty 8 s and the reload is 15 s old.
    const empty = make(); empty.ourReload(); empty.video.readyState = 0; empty.video.buffered = { length: 0 };
    for (let s = 0; s < 14; s++) { empty.clock.now += 1000; empty.check(); }
    assert.deepEqual(empty.reloads(), []);
    empty.clock.now += 1500; empty.check();
    assert.deepEqual(empty.reloads(), ['reload false,true,error-recovery']);
    // A loading video (data on the way) is not dead, and nor is an idle player in a hidden tab when Twitch sees it hidden.
    // A video the user paused (pause right after their input) can hold no data either: never reloaded.
    const paused = make(); paused.ourReload(); paused.video.readyState = 0; paused.video.buffered = { length: 0 }; paused.playerBufferState.userPausedByInput = true;
    for (let s = 0; s < 30; s++) { paused.clock.now += 1000; paused.check(); }
    assert.deepEqual(paused.reloads(), []);
    // The error screen is acted on even then: the player is dead, not paused.
    paused.page.gateText = '(Erreur 2000)'; paused.check(); paused.clock.now += 2100; paused.check();
    assert.equal(paused.reloads().length, 1);
    const loading = make(); loading.ourReload(); loading.video.readyState = 1; loading.video.buffered = { length: 0 };
    const idle = make(); idle.ourReload(); idle.video.readyState = 0; idle.video.buffered = { length: 0 }; idle.page.hidden = true; idle.page.reported = false;
    for (const t of [loading, idle]) { for (let s = 0; s < 30; s++) { t.clock.now += 1000; t.check(); } assert.deepEqual(t.reloads(), []); }

    // Limits: 15 s between attempts, two per 10 minutes, then one line, then a new allowance after 10 minutes.
    const stuck = make(); stuck.page.gateText = '(Erreur 2000)';
    const tick = seconds => { for (let s = 0; s < seconds; s++) { stuck.clock.now += 1000; stuck.ourReload(); stuck.check(); } };
    stuck.ourReload(); tick(60);
    assert.equal(stuck.reloads().length, 2);
    assert.equal(stuck.events.filter(e => /recharge la page \(F5\)/.test(e)).length, 1);
    stuck.clock.now += 10 * 60 * 1000; tick(5);
    assert.equal(stuck.reloads().length, 3);
});

// 38.0.6: values pasted into the worker code are escaped, so a quote or a line break cannot break it.
test('worker code: page values are written as JSON strings', () => {
    const lines = legacySource.match(/\n\s*ForceAccessTokenPlayerType = \$\{[\s\S]*?ClientSession = \$\{[^\n]*\n/)?.[0];
    assert.ok(lines, 'worker assignments not found');
    assert.doesNotMatch(lines, /'\$\{ForceAccessTokenPlayerType\}'|"'" \+ /);
    const render = values => vm.runInContext('`' + lines + '`', vm.createContext({ JSON, ...values }));
    const tricky = "it's \"quoted\"\\ and\nbroken ";
    const code = render({ ForceAccessTokenPlayerType: tricky, GQLDeviceID: tricky, AuthorizationHeader: 'OAuth ' + tricky,
        ClientIntegrityHeader: tricky, ClientVersion: tricky, ClientSession: tricky });
    const out = vm.createContext({});
    vm.runInContext(code, out);
    assert.equal(out.ForceAccessTokenPlayerType, tricky);
    assert.equal(out.AuthorizationHeader, 'OAuth ' + tricky);
    // Missing values keep their old meaning: null, and undefined for the authorization.
    const empty = vm.createContext({});
    vm.runInContext(render({ ForceAccessTokenPlayerType: 'popout', GQLDeviceID: null, AuthorizationHeader: undefined,
        ClientIntegrityHeader: null, ClientVersion: null, ClientSession: null }), empty);
    assert.equal(empty.ForceAccessTokenPlayerType, 'popout');
    assert.equal(empty.GQLDeviceID, null);
    assert.equal(empty.AuthorizationHeader, undefined);
});

// 38.0.7: the marker that starts the "stream shrinks into a corner" ad is removed from live playlists.
test('client-side ad slots: twitch-maf-ad lines are removed, everything else is kept', () => {
    const pieces = ['parseAttributes', 'removeClientAdSlotMarkers'].map(grab);
    assert.ok(pieces.every(Boolean), 'functions not found');
    const make = enabled => {
        const logs = [];
        const context = vm.createContext({ RemoveClientAdSlotMarkers: enabled, Number, String, Set, Math, JSON, Object,
            vaftLog: (text, level) => logs.push((level || 'debug') + ': ' + text) });
        vm.runInContext(pieces.join('\n'), context);
        return { logs, run: (text, info) => vm.runInContext('removeClientAdSlotMarkers', context)(text, info) };
    };
    // Shape of the real line (ID first, X-TTV-MAF-AD-* attributes), values made up.
    const maf = (id, cls = 'twitch-maf-ad') => '#EXT-X-DATERANGE:ID="' + id + '",CLASS="' + cls + '",START-DATE="2026-11-29T12:00:00.000Z",PLANNED-DURATION=60.000,END-ON-NEXT=YES,X-TTV-MAF-AD-PRIMARY-POD="6",X-TTV-MAF-AD-DECISION="QUJD=="';
    const playlist = eol => ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:100',
        '#EXT-X-DATERANGE:ID="source-1",CLASS="twitch-stream-source",START-DATE="2026-11-29T11:00:00.000Z",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="live"',
        maf('maf-ad-1'), '#EXT-X-DATERANGE:CLASS="twitch-maf-ad",ID="maf-ad-reordered",START-DATE="2026-11-29T12:00:01.000Z"',
        maf('maf-ad-like', 'twitch-maf-ad-preview'),
        '#EXTINF:2.000,live', 'https://cdn.example/seg-100.ts', '#EXTINF:2.000,live', 'https://cdn.example/seg-101.ts', maf('maf-ad-2')].join(eol);

    for (const eol of ['\n', '\r\n']) {
        const t = make(true);
        const info = { ChannelName: 'somechannel', RemovedClientAdSlots: new Set() };
        const out = t.run(playlist(eol), info);
        assert.doesNotMatch(out, /CLASS="twitch-maf-ad"/);
        assert.match(out, /twitch-maf-ad-preview/, 'a lookalike class is kept');
        assert.match(out, /twitch-stream-source/);
        assert.equal(out.split(eol).filter(l => l.startsWith('#EXTINF')).length, 2, 'segments untouched');
        assert.ok(out.endsWith('seg-101.ts' + eol) || out.endsWith('seg-101.ts'), 'last line removed cleanly');
        assert.doesNotMatch(out, new RegExp(eol === '\n' ? '\\n\\n' : '\\r\\n\\r\\n'), 'no blank line left behind');
        // One console line per slot, also when the same playlist comes back on the next poll.
        t.run(playlist(eol), info);
        assert.equal(t.logs.filter(l => l.startsWith('ok: Pub en incrustation empêchée sur somechannel')).length, 3);
        assert.ok(t.logs.some(l => /maf-ad-1, planned 60s/.test(l)));
    }
    // A value parseAttributes cannot read (invalid JSON escape) must not throw: the marker still goes, the rest stays.
    const broken = ['#EXTM3U', '#EXT-X-DATERANGE:ID="odd",CLASS="twitch-stream-source",X-ODD="a\\qb"',
        '#EXT-X-DATERANGE:ID="maf-ad-odd",CLASS="twitch-maf-ad",X-TTV-MAF-AD-ODD="c\\qd"', '#EXTINF:2.000,live', 'https://cdn.example/x.ts'].join('\n');
    const repaired = make(true).run(broken, { ChannelName: 'x', RemovedClientAdSlots: new Set() });
    assert.doesNotMatch(repaired, /maf-ad-odd/);
    assert.match(repaired, /CLASS="twitch-stream-source"/);
    // Opt-out, or a playlist without the marker: returned as is.
    const off = make(false);
    assert.equal(off.run(playlist('\n'), { ChannelName: 'x', RemovedClientAdSlots: new Set() }), playlist('\n'));
    const plain = '#EXTM3U\n#EXTINF:2.000,live\nhttps://cdn.example/a.ts';
    assert.equal(make(true).run(plain, { ChannelName: 'x', RemovedClientAdSlots: new Set() }), plain);
    // An untracked playlist (no stream info) is returned as is. Its wiring into the real worker is checked in
    // live-engine.cjs; only the opt-out switch is read here.
    assert.equal(make(true).run(playlist('\n'), undefined), playlist('\n'));
});

// 38.0.7: a mute or a pause the user made is theirs; Twitch's own changes and the script's pre-mute are not.
test('user input: a mute set by the user survives the next reload, a Twitch mute does not count', () => {
    const block = grab('trackUserInput');
    const ownVideo = grab('getOwnPlayerVideo');
    assert.ok(block && ownVideo, 'trackUserInput or getOwnPlayerVideo not found');
    const clock = { now: 1000000 };
    const handlers = {};
    class HTMLVideoElement {}
    const video = new HTMLVideoElement();
    video.muted = false;
    const playerBufferState = { lastUserInputAt: 0, lastOwnVolumeChangeAt: 0, userMuteIntent: false };
    const body = { tagName: 'BODY', closest: () => null };
    const context = vm.createContext({
        Date: { now: () => clock.now }, HTMLVideoElement, playerBufferState,
        document: { body, documentElement: { tagName: 'HTML', closest: () => null }, addEventListener: (type, fn) => { handlers[type] = fn; } },
        getPlayerVideoElement: () => video, vaftLog: () => {}, UserInputWindowMs: 1500, playerForMonitoringBuffering: null
    });
    vm.runInContext(ownVideo + block + '\ntrackUserInput();', context);
    const inPlayer = { closest: () => ({}) };
    const outside = { closest: () => null };
    const chat = { tagName: 'TEXTAREA', closest: () => null };
    const button = { tagName: 'BUTTON', closest: () => null };
    const mute = value => { video.muted = value; handlers.volumechange({ target: video }); };
    // As setMutedByScript: the time and the state the script set.
    const ownMute = value => { playerBufferState.lastOwnVolumeChangeAt = clock.now; playerBufferState.lastOwnMuted = value; mute(value); };

    // Twitch mutes on its own (no input): not the user's.
    mute(true); assert.equal(playerBufferState.userMuteIntent, false);
    // Click on the player's mute button, then the mute: the user's choice, until they unmute the same way.
    mute(false); clock.now += 5000; handlers.pointerdown({ target: inPlayer }); clock.now += 200; mute(true);
    assert.equal(playerBufferState.userMuteIntent, true);
    clock.now += 60000; mute(false); assert.equal(playerBufferState.userMuteIntent, true, 'an unmute without input does not clear it');
    handlers.keydown({ target: outside, key: 'm' }); mute(false); mute(true); mute(false);
    assert.equal(playerBufferState.userMuteIntent, false, 'key "m" outside a text field counts');
    // Typing in chat, a click elsewhere on the page, or the script's own pre-mute: not the user's mute.
    clock.now += 10000; handlers.keydown({ target: chat, key: 'm' }); handlers.keydown({ target: outside, key: 'F12' }); handlers.keydown({ target: outside, key: 'm', ctrlKey: true }); handlers.pointerdown({ target: outside }); mute(true);
    assert.equal(playerBufferState.userMuteIntent, false);
    mute(false); handlers.pointerdown({ target: inPlayer }); ownMute(true);
    assert.equal(playerBufferState.userMuteIntent, false);
    // The script's own unmute right after a click on the player is not the user's unmute either.
    clock.now += 5000; handlers.pointerdown({ target: inPlayer }); mute(true); assert.equal(playerBufferState.userMuteIntent, true);
    clock.now += 500; ownMute(false);
    assert.equal(playerBufferState.userMuteIntent, true, "the script's own unmute does not clear the user's mute");
    // 39.7.0: within that second, the other state after the viewer's input is the viewer's (Astra's review of A).
    clock.now += 5000; handlers.pointerdown({ target: inPlayer }); mute(false);
    assert.equal(playerBufferState.userMuteIntent, false, 'the viewer unmutes with the button');
    clock.now += 5000; ownMute(false); clock.now += 300; handlers.pointerdown({ target: inPlayer }); mute(true);
    assert.equal(playerBufferState.userMuteIntent, true, "a mute right after the script's unmute is the viewer's");
    // 39.7.0, after the mouse wheel alone: a mute that keeps the volume is Twitch's re-mute after a reload, not the
    // viewer's; a volume wheel (FFZ) taken down to 0 is the viewer's (Astra's review of A).
    video.volume = 0.5;
    clock.now += 5000; handlers.pointerdown({ target: inPlayer }); mute(false);
    assert.equal(playerBufferState.userMuteIntent, false);
    clock.now += 5000; handlers.wheel({ target: inPlayer }); clock.now += 1200; mute(true);
    assert.equal(playerBufferState.userMuteIntent, false, "Twitch's re-mute after a scroll over the player");
    clock.now += 5000; handlers.wheel({ target: inPlayer }); video.volume = 0; mute(true);
    assert.equal(playerBufferState.userMuteIntent, true, 'a volume wheel taken down to 0');
    video.volume = 1;

    // 38.0.8: Space and the arrows act on a focused control outside the player, so they only count with nothing
    // focused; "m" and "k" are Twitch's shortcuts wherever the focus is, outside a text field.
    const keyCounts = (target, key) => {
        playerBufferState.lastUserInputAt = 0;
        handlers.keydown({ target, key });
        return playerBufferState.lastUserInputAt === clock.now;
    };
    assert.equal(keyCounts(button, ' '), false, 'Space on a button outside the player');
    assert.equal(keyCounts(outside, 'ArrowDown'), false, 'an arrow on a focused list outside the player');
    assert.equal(keyCounts(body, ' '), true, 'Space with nothing focused');
    assert.equal(keyCounts(body, 'ArrowUp'), true, 'an arrow with nothing focused');
    assert.equal(keyCounts(button, 'm'), true, '"m" on a button outside the player');
    assert.equal(keyCounts(inPlayer, ' '), true, 'Space on a player control');
    assert.equal(keyCounts(chat, ' '), false, 'Space in chat');
    // The player's own video is read, not the first unmarked one: a mute on a separate ad video does not count.
    class Other extends HTMLVideoElement {}
    const adVideo = new Other();
    adVideo.muted = false;
    context.playerForMonitoringBuffering = { player: { getHTMLVideoElement: () => video } };
    context.getPlayerVideoElement = () => adVideo;
    clock.now += 60000; video.muted = true; playerBufferState.userMuteIntent = true;
    handlers.pointerdown({ target: inPlayer }); adVideo.muted = true; handlers.volumechange({ target: adVideo });
    adVideo.muted = false; handlers.volumechange({ target: adVideo });
    assert.equal(playerBufferState.userMuteIntent, true, 'an ad video is not the player');

});

// 38.0.9: missed-ad alarm, playlist side. Its wiring into the real worker is checked in live-engine.cjs.
test('missed-ad alarm: segments that are not live, with no known ad marker, are reported at most once a minute', () => {
    const fn = grab('reportUnmarkedAdSegments');
    assert.ok(fn, 'reportUnmarkedAdSegments not found');
    const clock = { now: 1000000 };
    const logs = [];
    const posted = [];
    const context = vm.createContext({ Date: { now: () => clock.now }, Set, vaftLog: (text, level) => logs.push((level || 'debug') + ': ' + text),
        postMessage: message => posted.push(message), KnownNonAdSignifiers: ['twitch-session', 'twitch-stream-source', 'twitch-ad-quartile', 'twitch-assignment', 'twitch-maf-ad', 'twitch-trigger'] });
    vm.runInContext(fn, context);
    const report = (text, info) => vm.runInContext('reportUnmarkedAdSegments', context)(text, info);
    // Shape of a real live playlist (measured on 30 Nov 2026: 999 segments out of 999 titled "live").
    // 38.2.0: with Twitch's "timestamp" line (the playlist's creation time), which is no ad marker (backlog A39).
    const live = ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:5', '#EXT-X-DATERANGE:ID="playlist-creation-1",CLASS="timestamp",START-DATE="x",END-ON-NEXT=YES',
        '#EXT-X-DATERANGE:ID="s",CLASS="twitch-stream-source",START-DATE="x"',
        '#EXTINF:2.000,live', 'https://cdn.example/a.ts', '#EXTINF:2.002,live', 'https://cdn.example/b.ts'].join('\n');
    const info = { ChannelName: 'somechannel' };
    report(live, info);
    report(live.replace(/\n/g, '\r\n'), info);
    assert.deepEqual(posted, [], 'a normal live playlist, LF or CRLF, says nothing');
    // A new class whose name merely contains "timestamp" is still named: only the exact "timestamp" is known.
    const unmarked = live + '\n#EXT-X-DATERANGE:ID="new",CLASS="twitch-new-ad-kind",START-DATE="y"\n#EXT-X-DATERANGE:ID="n2",CLASS="ad-timestamp",START-DATE="y"' +
        '\n#EXTINF:2.000,Amazon|123|abc\nhttps://cdn.example/c.ts\n#EXTINF:2.000,\nhttps://cdn.example/d.ts';
    report(unmarked, info);
    assert.equal(posted.length, 1);
    assert.equal(posted[0].key, 'MissedAdAlarm');
    // The clue: what is not live, and only the markers the script does not know (the new ones), not the usual ones.
    assert.equal(posted[0].clue, 'la playlist de somechannel a des segments qui ne sont pas du direct, sans annonce de pub connue du script (titres : Amazon|…, (sans titre) ; annonces inconnues : twitch-new-ad-kind, ad-timestamp)');
    assert.doesNotMatch(posted[0].clue, /123|abc/, 'the rest of a title (identifiers) is not sent');
    // At most once a minute per stream.
    clock.now += 30000; report(unmarked, info); assert.equal(posted.length, 1);
    clock.now += 31000; report(unmarked, info); assert.equal(posted.length, 2);
});

// 38.1.0: a backup numbered below the live stream looks already played to the player (10 to 30 s frozen at ad start).
// 38.1.1: the offset comes from EXT-X-TWITCH-LIVE-SEQUENCE (the same on every token), dates are only the fallback.
// The whole break, with the real worker, is in live-engine.cjs.
test('backup sequence alignment: renumbered by the live sequence, dates only as a fallback', () => {
    const pieces = ['getBackupSequenceOffset', 'shiftMediaSequence'].map(grab);
    assert.ok(pieces.every(Boolean), 'engine functions not found');
    const context = vm.createContext({});
    vm.runInContext(pieces.join('\n'), context);
    const align = (live, backup) => vm.runInContext('getBackupSequenceOffset', context)(live, backup);
    const measure = (live, backup) => { const { offset, method } = align(live, backup); return [offset, method]; };
    const shift = (text, offset) => vm.runInContext('shiftMediaSequence', context)(text, offset);
    // Live moment n starts at T(n); 2 s segments, as on Twitch. A playlist lists `count` segments from moment `from`,
    // numbered from `seq`; `live` is its EXT-X-TWITCH-LIVE-SEQUENCE (null: no tag); `ads`: indexes of ad segments;
    // `skew`: ms added to its dates.
    const T = n => new Date(Date.UTC(2026, 11, 1, 12, 0, 0) + n * 2000).toISOString();
    const playlist = ({ seq, from, count, live = from, ads = [], skew = 0 }) => ['#EXTM3U', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:' + seq,
        ...(live === null ? [] : ['#EXT-X-TWITCH-LIVE-SEQUENCE:' + live]),
        ...Array.from({ length: count }, (_, k) => ['#EXT-X-PROGRAM-DATE-TIME:' + new Date(Date.parse(T(from + k)) + skew).toISOString(),
            ads.includes(k) ? '#EXTINF:2.000,Amazon|1' : '#EXTINF:2.000,live', 'https://cdn.example/s' + (seq + k) + '.ts']).flat()].join('\n');

    // The page's playlist numbers moments 500..505 as 1000..1005 and ends with 2 ad segments (a midroll in place of live
    // ones); the backup, read a moment later, numbers moments 501..504 as 990..993 and dates them 1.6 s later (Purple
    // B-054, B-057). The live sequence gives the exact offset: backup moment 501 must get the page's number 1001.
    const page = playlist({ seq: 1000, from: 500, count: 6, ads: [4, 5] });
    const backup = playlist({ seq: 990, from: 501, count: 4, skew: 1600 });
    assert.deepEqual(measure(page, backup), [11, 'live-sequence']);
    // By date with that 1.6 s skew the answer would be one too many (12): the player would get the same segment twice.
    const noTag = text => text.replace(/#EXT-X-TWITCH-LIVE-SEQUENCE:\d+\n/, '');
    assert.deepEqual(measure(noTag(page), noTag(backup)), [12, 'dates']);
    // Without skew the date fallback agrees with the live sequence.
    const plain = playlist({ seq: 990, from: 501, count: 4 });
    assert.deepEqual(measure(noTag(page), noTag(plain)), [11, 'dates']);
    // A break's playlist can list its ad segments first, and the tag then numbers the first live one (B-060: MEDIA-SEQUENCE
    // 0, the tag 5570 at position 24): the live sequence is not used. Nor when there is no live segment at all.
    const adsFirst = playlist({ seq: 0, from: 498, count: 6, live: 500, ads: [0, 1] });
    assert.deepEqual(measure(adsFirst, plain), [-987, 'dates']);
    const onlyAds = playlist({ seq: 0, from: 498, count: 3, live: 501, ads: [0, 1, 2] });
    assert.deepEqual(measure(onlyAds, plain), [0, 'none']);
    // Same numbering: nothing to do; no tag and no date: no change.
    assert.equal(align(page, playlist({ seq: 1001, from: 501, count: 4 })).offset, 0);
    assert.deepEqual(measure('#EXTM3U\n#EXTINF:2.000,live\nhttps://x/a.ts', backup), [0, 'none']);

    // Renumbering: MEDIA-SEQUENCE moves, the live sequence stays (it is already the page's).
    const aligned = shift(backup, 11);
    assert.match(aligned, /#EXT-X-MEDIA-SEQUENCE:1001\n/);
    assert.match(aligned, /#EXT-X-TWITCH-LIVE-SEQUENCE:501\n/);
    assert.equal(aligned.split('\n').filter(l => l.startsWith('https://')).length, 4, 'no segment dropped');
    assert.equal(shift(backup, 0), backup);
    assert.equal(shift('#EXTM3U\n#EXTINF:2.000,live\nhttps://cdn.example/x.ts', 5), '#EXTM3U\n#EXTINF:2.000,live\nhttps://cdn.example/x.ts');

    // A number below 0 is impossible: the oldest segments go, the newest stays; the live sequence and the discontinuity
    // count move by what was dropped.
    const low = playlist({ seq: 2, from: 1, count: 4, live: 41 }).replace('#EXTINF:2.000,live\nhttps://cdn.example/s3.ts', '#EXT-X-DISCONTINUITY\n#EXTINF:2.000,live\nhttps://cdn.example/s3.ts');
    const dropped = shift(low, -5);
    assert.match(dropped, /#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n#EXT-X-TWITCH-LIVE-SEQUENCE:44\n/);
    assert.deepEqual(dropped.split('\n').filter(l => l.startsWith('https://')), ['https://cdn.example/s5.ts']);
    assert.equal(dropped.split('#EXTINF').length - 1, 1);
    assert.equal(dropped.split('#EXT-X-PROGRAM-DATE-TIME').length - 1, 1);
    // Low-latency parts of a dropped segment go with it.
    const withParts = playlist({ seq: 2, from: 1, count: 2 }).replace('#EXTINF:2.000,live\nhttps://cdn.example/s2.ts', '#EXT-X-PART:DURATION=1.000,URI="https://cdn.example/s2.part1.ts"\n#EXTINF:2.000,live\nhttps://cdn.example/s2.ts');
    assert.doesNotMatch(shift(withParts, -3), /s2\.part1/);

    const breakEnd = legacySource.match(/streamInfo\.IsShowingAd = false;\n[\s\S]*?\/\/ No segments were stripped/)?.[0] || '';
    assert.match(breakEnd, /streamInfo\.BackupSequenceKey = null;/);
});

// 38.1.0: kept backup sessions and no useless reload while every backup carries ads. At work in live-engine.cjs.
test('backup sessions: an ad-laden session is kept for 60 s of ads, no reload while every type carries ads', () => {
    const breakEnd = legacySource.match(/streamInfo\.IsShowingAd = false;\n[\s\S]*?\/\/ No segments were stripped/)?.[0] || '';
    assert.match(breakEnd, /streamInfo\.AllBackupsAdLaden = false;/);
    assert.match(breakEnd, /streamInfo\.BackupSessionAdSince = Object\.create\(null\);/);
});

// 38.1.0: a live playlist the engine does not track passes unfiltered; with ads, the player is reloaded (bounded).
test('untracked playlists: ads get a reload, at most one per 30 s and two per 10 minutes; VOD and mini player left alone', () => {
    const pieces = ['declareOptions', 'hasAdTags', 'planUntrackedAdReload'].map(grab);
    assert.ok(pieces.every(Boolean), 'engine functions not found');
    const context = vm.createContext({});
    vm.runInContext(pieces.join('\n') + '\ndeclareOptions(globalThis);', context);
    const plan = (url, text, now) => vm.runInContext('planUntrackedAdReload', context)(url, text, now);
    const playlist = (ads, extra = '') => '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:5\n' + (ads ? '#EXT-X-DATERANGE:ID="a",CLASS="twitch-stitched-ad",START-DATE="x"\n' : '') +
        '#EXTINF:2.000,' + (ads ? 'Amazon|1' : 'live') + '\nhttps://cdn.example/a.ts\n' + extra;
    const url = 'https://video-weaver.example/v1/playlist/stray.m3u8';
    const t = 10000000;
    // Worker side: which playlists ask for a reload, and at most one request per 30 s.
    assert.equal(plan(url, playlist(false), t), false, 'no ad: nothing');
    assert.equal(plan(url, playlist(true, '#EXT-X-ENDLIST\n'), t), false, 'a VOD playlist: nothing');
    assert.equal(plan(url, playlist(true).replace('#EXT-X-MEDIA-SEQUENCE', '#EXT-X-PLAYLIST-TYPE:EVENT\n#EXT-X-MEDIA-SEQUENCE'), t), false);
    vm.runInContext('PictureByPicturePlaylists.add("https://video-weaver.example/v1/playlist/pbyp.m3u8")', context);
    assert.equal(plan('https://video-weaver.example/v1/playlist/pbyp.m3u8', playlist(true), t), false, 'the mini player: nothing');
    assert.equal(plan(url, playlist(true), t), true);
    assert.equal(plan(url, playlist(true), t + 10000), false, 'not twice within 30 s');
    assert.equal(plan(url, playlist(true), t + 31000), true);
    vm.runInContext('UntrackedReload = false', context);
    assert.equal(plan(url, playlist(true), t + 100000), false, 'switched off');

    // Page side: the real limits, which a new worker (fresh state after a hard reload) cannot reset.
    const allowFn = grab('allowUntrackedReload');
    assert.ok(allowFn, 'allowUntrackedReload not found');
    const logs = [];
    const page = vm.createContext({ untrackedReloadTimes: [], untrackedReloadWarnedAt: 0, vaftLog: (text, level) => logs.push(level + ': ' + text) });
    vm.runInContext(allowFn, page);
    const allow = now => vm.runInContext('allowUntrackedReload', page)(now);
    assert.equal(allow(t), true);
    assert.deepEqual(logs, ['warn: Pub dans un flux que le script ne suivait pas : rechargement du lecteur (1/2 en 10 min)']);
    assert.equal(allow(t + 10000), false, 'not twice within 30 s, whichever worker asks');
    assert.equal(allow(t + 31000), true);
    assert.equal(allow(t + 62000), false, 'two reloads in 10 minutes, then a warning');
    assert.match(logs.at(-1), /^warn: Une pub passe par un flux que le script ne suit pas, .*recharge l'onglet \(F5\)$/);
    assert.equal(allow(t + 100000), false);
    assert.equal(logs.length, 3, 'the warning is not repeated');
    assert.equal(allow(t + 692000), true, 'ten minutes later, a reload again');
});

// 40.0.1: since December 2026 Twitch serves a VOD to a logged-in viewer like a live stream, its ads stitched in the live
// way (a viewer's capture, 15 Dec 2026). 39.7.0 took that playlist for a live stream it had lost: a reload for nothing,
// and the pre-roll played.
test('a VOD served like a live stream: its stitched ads are removed with true numbers, and it is never reloaded', () => {
    const { USHER_VOD, VOD_WEAVER, vodMaster, vodMedia } = require('./fake-twitch.cjs');
    const names = ['declareOptions', 'hasAdTags', 'planUntrackedAdReload', 'stripVodAds', 'untrackedPlaylist'];
    const pieces = names.map(grab);
    assert.deepEqual(names.filter((name, i) => !pieces[i]), [], 'engine functions not found');
    const posted = [];
    const logs = [];
    const context = vm.createContext({ postMessage: message => posted.push(message), vaftLog: (text, level) => { if (level) logs.push(text); } });
    vm.runInContext(pieces.join('\n') + '\ndeclareOptions(globalThis);', context);
    const strip = text => vm.runInContext('stripVodAds', context)(text);
    const untracked = (url, text, now = 10000000) => vm.runInContext('untrackedPlaylist', context)(url, text, now);
    const uris = text => text.split(/\r?\n/).filter(line => line && !line.startsWith('#'));
    const value = (text, name) => text.match(new RegExp('^#EXT-X-' + name + ':(.*)$', 'm'))?.[1];
    // The discontinuity number of a segment, as a player counts it: DISCONTINUITY-SEQUENCE, plus each cut up to it.
    const cutsBefore = (text, uri) => {
        const lines = text.split(/\r?\n/);
        return Number(value(text, 'DISCONTINUITY-SEQUENCE') || 0) + lines.slice(0, lines.indexOf(uri)).filter(line => line === '#EXT-X-DISCONTINUITY').length;
    };
    const segment = name => 'https://fixture.j.cloudfront.hls.ttvnw.net/v1/segment/' + name + '.ts';

    // The capture's shape: a pre-roll of 8 segments, a cut, 2 content segments. Served: the content alone under its own
    // number, the cut counted in DISCONTINUITY-SEQUENCE, the dropped time in ELAPSED-SECS, Twitch's session line kept.
    const preroll = vodMedia();
    const served = strip(preroll);
    assert.ok(served, 'a VOD playlist with a stitched ad is changed');
    assert.deepEqual(uris(served.text), [segment('vod-8'), segment('vod-9')]);
    assert.equal(value(served.text, 'MEDIA-SEQUENCE'), '8');
    assert.equal(cutsBefore(served.text, segment('vod-8')), cutsBefore(preroll, segment('vod-8')), 'the same discontinuity number as in Twitch\'s playlist');
    assert.equal(value(served.text, 'TWITCH-ELAPSED-SECS'), '30.000');
    assert.deepEqual(served.text.match(/^#EXT-X-TWITCH-LIVE-SEQUENCE:.*$/gm), ['#EXT-X-TWITCH-LIVE-SEQUENCE:8'], 'Twitch\'s live number, once');
    assert.doesNotMatch(served.text, /Amazon|twitch-stitched-ad|twitch-ad-quartile|X-TV-TWITCH-AD-/);
    assert.match(served.text, /CLASS="twitch-session"/);
    assert.equal(served.text.split('\n')[0], '#EXTM3U');
    assert.deepEqual([served.roll, served.id, served.adUrls.length], ['PREROLL', 'stitched-ad-0', 8]);

    // The window moves on: the same content segment keeps its number and its discontinuity number.
    const later = vodMedia({ first: 3, ads: 5, after: 4 });
    const servedLater = strip(later).text;
    assert.deepEqual(uris(servedLater), [8, 9, 10, 11].map(n => segment('vod-' + n)));
    assert.equal(value(servedLater, 'MEDIA-SEQUENCE'), '8');
    assert.equal(cutsBefore(servedLater, segment('vod-8')), cutsBefore(served.text, segment('vod-8')));

    // A mid-roll with content after it: that content, numbered as in Twitch's playlist.
    const midroll = vodMedia({ first: 100, before: 2, ads: 3, after: 2, roll: 'MIDROLL' });
    const servedMid = strip(midroll);
    assert.deepEqual(uris(servedMid.text), [segment('vod-105'), segment('vod-106')]);
    assert.equal(value(servedMid.text, 'MEDIA-SEQUENCE'), '105');
    assert.equal(cutsBefore(servedMid.text, segment('vod-105')), cutsBefore(midroll, segment('vod-105')));
    assert.equal(servedMid.roll, 'MIDROLL');
    assert.equal(value(servedMid.text, 'TWITCH-LIVE-SEQUENCE'), '105', 'not the number of a segment taken out');
    // A mid-roll at the end of the window: the content before it, without Twitch's look-ahead (an ad segment's).
    const coming = vodMedia({ first: 100, before: 4, ads: 2, after: 0, roll: 'MIDROLL' }) + '#EXT-X-TWITCH-PREFETCH:' + segment('vod-ad-106') + '\n';
    const servedComing = strip(coming).text;
    assert.deepEqual(uris(servedComing), [100, 101, 102, 103].map(n => segment('vod-' + n)));
    assert.equal(value(servedComing, 'MEDIA-SEQUENCE'), '100');
    assert.doesNotMatch(servedComing, /PREFETCH|DISCONTINUITY/);
    // After the last ad, the look-ahead is the content's: kept.
    const prefetched = strip(preroll + '#EXT-X-TWITCH-PREFETCH:' + segment('vod-10') + '\n').text;
    assert.match(prefetched, /^#EXT-X-TWITCH-PREFETCH:.*vod-10\.ts$/m);
    // Nothing but ads yet: no segment, the player waits for the content.
    const adsOnly = strip(vodMedia({ ads: 8, after: 0 })).text;
    assert.deepEqual(uris(adsOnly), []);
    assert.equal(value(adsOnly, 'MEDIA-SEQUENCE'), '0');
    assert.match(adsOnly, /^#EXT-X-TARGETDURATION:6$/m);
    assert.doesNotMatch(adsOnly, /LIVE-SEQUENCE/);
    // An ad marker without any ad segment, or segments without titles: nothing to take out, the playlist is left as served.
    assert.equal(strip(vodMedia({ ads: 0, after: 3 }) + '#EXT-X-DATERANGE:ID="stitched-ad-9",CLASS="twitch-stitched-ad",START-DATE="2026-12-15T14:00:06.000Z"\n'), null);
    assert.equal(strip(preroll.replace(/^(#EXTINF:[\d.]+),.*$/gm, '$1,')), null);

    // In the worker: the variants of a VOD master are remembered (any address), a /v1/vod/ playlist is one, and neither
    // ever asks for a reload. The ad's segments are answered with a blank video, and the ad logged once.
    assert.equal(untracked(USHER_VOD, vodMaster()), vodMaster(), 'the master passes as served');
    assert.doesNotMatch(untracked(VOD_WEAVER + 'fixture-vod.m3u8?token=other', preroll), /Amazon/);
    assert.doesNotMatch(untracked(VOD_WEAVER + 'another-vod.m3u8', preroll), /Amazon/, 'a /v1/vod/ playlist without its master');
    const dvr = 'https://vod-cdn.example/abc/chunked/index-dvr.m3u8';
    untracked('https://usher.ttvnw.net/vod/v2/42.m3u8?token=x', '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n' + dvr + '?x=1\n');
    assert.doesNotMatch(untracked(dvr, preroll), /Amazon/, 'a variant of a VOD master');
    assert.deepEqual(posted, [], 'no reload for a VOD');
    assert.ok(vm.runInContext('AdSegmentCache', context).has(segment('vod-ad-0')));
    assert.deepEqual(logs, ['Pub de VOD retirée (pré-roll)']);
    // A live playlist the engine lost still gets its reload.
    const stray = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:5\n#EXT-X-DATERANGE:ID="a",CLASS="twitch-stitched-ad",START-DATE="x"\n#EXTINF:2.000,Amazon|1\nhttps://cdn.example/a.ts\n';
    untracked('https://video-weaver.example/v1/playlist/stray.m3u8', stray);
    assert.deepEqual(posted.map(m => m.key + ':' + m.kind), ['ReloadPlayer:untracked-ads']);
    // Switched off (localStorage matteo12sa_stripVodAds = false): served as before.
    vm.runInContext('StripVodAds = false', context);
    assert.match(untracked(VOD_WEAVER + 'fixture-vod.m3u8', preroll), /Amazon/);
});
// 38.2.0 (A43): the end of a break resets its counters in one run of lines, then decides the end-of-break reload. A counter
// read after that run always reads its reset value: TotalAllStrippedPolls did, so the clean-rescue test let several short
// freezes skip the flush (ryanbr 68.5.52). The check covers the whole class, not that one field.
test('end of a break: no counter is read after the teardown has reset it', () => {
    const body = grab('processM3U8');
    assert.ok(body, 'processM3U8 found');
    const start = body.indexOf('streamInfo.IsShowingAd = false;\n');
    const runEnd = body.indexOf('// No segments were stripped', start);
    const end = body.indexOf('}// end else (non-CSAI path)', runEnd);
    assert.ok(start > 0 && runEnd > start && end > runEnd, 'the teardown run and the reload decision are found');
    const reset = new Set([...body.slice(start, runEnd).matchAll(/streamInfo\.(\w+) = (?:0|false|null|\[\]|undefined|Object\.create\(null\));/g)].map(m => m[1]));
    assert.ok(reset.size >= 20 && reset.has('TotalAllStrippedPolls'), 'the teardown resets its counters: ' + [...reset].join(', '));
    const readAfter = [...body.slice(runEnd, end).matchAll(/streamInfo\.(\w+)(?!\s*=[^=])/g)].map(m => m[1]).filter(name => reset.has(name));
    assert.deepEqual([...new Set(readAfter)], [], 'read after their reset');
});
