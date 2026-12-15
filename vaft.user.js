// ==UserScript==
// @name         TwitchAD VAFT MATTEO12SA
// @namespace    https://github.com/MATTEO12SA/twitch-vaft-violentmonkey
// @version      40.0.1
// @description  Bloque les publicités Twitch en direct (moteur vaft 68.5.7 de ryanbr/TwitchAdSolutions), filtre les pré-rolls et mid-rolls VOD VAST pris en charge, et refuse les pubs fixes dont la pub à la pause.
// @updateURL    https://raw.githubusercontent.com/MATTEO12SA/TwitchAdBlockDirectsVOD/main/vaft.user.js
// @downloadURL  https://raw.githubusercontent.com/MATTEO12SA/TwitchAdBlockDirectsVOD/main/vaft.user.js
// @homepageURL  https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD
// @supportURL   https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/issues
// @author       https://github.com/cleanlock/VideoAdBlockForTwitch#credits
// @match        *://*.twitch.tv/*
// @run-at       document-start
// @inject-into  page
// @grant        none
// @license      MIT; https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/blob/main/LICENSE
// @copyright    2020-present TwitchAdSolutions Contributors, 2026 MATTEO12SA (modifications)
// ==/UserScript==
(function() {
    // Skip injection in nested frames that aren't legitimate Twitch embed contexts.
    // Twitch's main channel page has 5+ hidden cross-origin iframes (auth, analytics,
    // ad SDK, etc.) and userscript managers / uBO inject into all matching ones. Each
    // becomes a racing vaft instance that fights for player control. Only the top frame
    // hosts the player on twitch.tv/CHANNEL; nested auxiliary frames are noise.
    // Allow-list for nested-frame injection: Twitch's three documented embed contexts
    // (https://dev.twitch.tv/docs/embed/video-and-clips/) — preserves Twitch streams
    // embedded on third-party sites where vaft runs in an iframe whose parent is on
    // a different origin.
    // MATTEO12SA 38.1.1: nested frames are found with window.self !== window.top, which never throws, cross-origin
    // included. Upstream used window.frameElement, which returns null (it does not throw) when the parent is on another
    // origin (MDN), so cross-origin *.twitch.tv frames ran the engine for nothing. This script runs in the page
    // (@inject-into page), where window is the page's own object; the other modules already test frames this way.
    let _isNested = false;
    try { _isNested = window.self !== window.top; } catch (_e) { _isNested = true; }
    if (_isNested) {
        const _host = document.location.hostname;
        const _isEmbedContext = _host === 'player.twitch.tv' || _host === 'embed.twitch.tv' || document.location.pathname.startsWith('/embed/');
        if (!_isEmbedContext) {
            vaftLog('[AD DEBUG] vaft skipped — nested frame on ' + _host + document.location.pathname + ' (not a Twitch embed). If you see this on twitch.tv/CHANNEL top frame, please report.');
            return;
        }
    }
    // Skip injection on the Twitch clip editor — clips.twitch.tv host or /<channel>/clip/<slug> path.
    // Our fetch/Worker hooks and buffer monitor are aimed at the live channel player; on the
    // clip editor's seekable preview they have no ads to act on and have caused the preview
    // to freeze when the user drags the trim range. (Sync'd with TTV-AB v6.4.9.)
    {
        const _clipHost = document.location.hostname;
        const _clipPath = document.location.pathname || '';
        if (_clipHost === 'clips.twitch.tv' || /^\/[^/]+\/clip\/[^/]+/.test(_clipPath)) {
            vaftLog('[AD DEBUG] vaft skipped — clip editor page (' + _clipHost + _clipPath + ').');
            return;
        }
    }
    'use strict';
    // MATTEO12SA 38.1.1: whichever vaft loads second stands down, so two engines never rewrite the same playlists. Ours
    // stands down when any vaft already set window.twitchAdSolutionsVersion (upstream only did for a number at least
    // its own), and the number it sets is above every fork's (ryanbr 100, others up to 685 in December 2026), so a
    // vaft loading after it stands down by its own test. Was 93 (vaft 68.5.7): ryanbr's 68.5.14 then ran beside it.
    const ourTwitchAdSolutionsVersion = 9999;// Used to prevent conflicts with outdated versions of the scripts
    const MATTEO12SA_VERSION = '40.0.1';// MATTEO12SA: shown in the console; a test keeps it equal to @version
    vaftLog('[AD DEBUG] TwitchAdSolutions vaft v' + ourTwitchAdSolutionsVersion + ' loading');
    if (!_isNested) vaftLog('Twitch Ad Block ' + MATTEO12SA_VERSION + ' chargé', 'info');
    window[Symbol.for('MATTEO12SA.vaft.version')] = MATTEO12SA_VERSION;// MATTEO12SA: quoted by the missed-ad alarm
    if (typeof window.twitchAdSolutionsVersion !== 'undefined') {// MATTEO12SA 38.1.1: any vaft, see above
        vaftLog('[AD DEBUG] CONFLICT: vaft v' + ourTwitchAdSolutionsVersion + ' skipped — another script already active (v' + window.twitchAdSolutionsVersion + '). Remove duplicate scripts.');
        vaftLog('Un autre script VAFT est déjà actif : ce moteur reste en veille. Garde un seul script activé.', 'warn');
        return;
    }
    window.twitchAdSolutionsVersion = ourTwitchAdSolutionsVersion;
    // Configuration and state shared between window and worker scopes
    // MATTEO12SA: every console line of the script goes through vaftLog, which adds a coloured MATTEO12SA tag.
    // Lines with a level ('info', 'ok', 'warn', 'error') are always shown. The others are the detailed journal,
    // shown only after matteo12saDebug() in the console (kept in localStorage as 'matteo12sa_debug').
    // It is serialized into the worker too, so it must not use anything from the enclosing scope.
    function vaftLog(text, level) {
        if (vaftLog.debug === undefined) {
            try { vaftLog.debug = localStorage.getItem('matteo12sa_debug') === '1'; } catch { vaftLog.debug = false; }
        }
        const always = level === 'info' || level === 'ok' || level === 'warn' || level === 'error';
        if (!always && !vaftLog.debug) return;
        const tag = 'background:#9146FF;color:#fff;font-weight:bold;padding:1px 6px;border-radius:3px';
        const style = level === 'ok' ? 'color:#22a06b' : level === 'warn' ? 'color:#d97706' : always ? '' : 'color:#888';
        const extra = always ? [] : Array.prototype.slice.call(arguments, 1);
        (level === 'error' ? console.error : console.log)('%cMATTEO12SA%c %s', tag, style, String(text).replace(/^\[AD DEBUG\] /, ''), ...extra);
    }
    function declareOptions(scope) {
        // 'twitch-stitched' catches the twitch-stitched-* DATERANGE class family
        // (-ad, -mid, -pod, etc.) without requiring an exact -ad suffix. Twitch-
        // prefixed so we don't re-introduce the PR #120 false-positive from bare
        // 'stitched' substring match. The specific twitch-stitched-ad DATERANGE
        // marker is a subset of this prefix.
        // MATTEO12SA: twitch-maf-ad is not an ad break and is no longer listed here, see removeClientAdSlotMarkers.
        // MATTEO12SA: 'EXT-X-DATERANGE:CLASS="twitch-trigger"' removed too: it never matched either (ID first), and
        // twitch-trigger is in every live playlist, with or without ads, so it must never become an ad signifier.
        scope.AdSignifiers = ['stitched-ad', 'EXT-X-CUE-OUT', 'twitch-stitched'];
        // DATERANGE classes confirmed as session/source metadata over weeks of field
        // observation — surface as "candidates" otherwise. Filtered out by the candidate
        // logger so the diagnostic stays focused on genuinely new markers.
        scope.KnownNonAdSignifiers = ['twitch-session', 'twitch-stream-source', 'twitch-ad-quartile', 'twitch-assignment', 'twitch-maf-ad', 'twitch-trigger'];// MATTEO12SA: twitch-maf-ad (see removeClientAdSlotMarkers) and twitch-trigger
        scope.AdSegmentURLPatterns = ['/adsquared/', '/_404/', '/processing'];
        // Precompiled regexes shared across the stripAdSegments hot path. Declared
        // here (serialized into the worker blob with declareOptions) so literals
        // inside the per-line strip loop don't recompile on every iteration — for
        // a 100-line m3u8 at ~2 polls/sec during an ad break, hoisting the URL
        // rewrite alone saves ~200 regex compilations per second.
        scope.TwitchAdUrlRewriteRegex = /(X-TV-TWITCH-AD(?:-[A-Z]+)*-URLS?=")[^"]*(")/g;
        scope.UriAttributeRegex = /URI="([^"]+)"/;
        scope.ClientID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
        scope.BackupPlayerTypes = [
            // Order matters: first clean type wins. 'embed' moved to end — field-observed
            // Twitch returns GQL 'server error' for streamPlaybackAccessToken on embed when
            // requested from twitch.tv origin, wasting ~200-400ms per break as first-try.
            // Kept in case it ever succeeds on some channel/user combo.
            // MATTEO12SA 38.5.0: 'mobile_feed', asked for as the Android app (platform 'android', see getAccessToken), comes
            // first: full quality, and the one full-quality type seen without the ad Twitch stitches into new sessions
            // (scamorza/TwitchAdBlock 2.3.0, MIT licence: the idea, not the code; measured on 9 Dec 2026, see the CHANGELOG).
            // Off with localStorage matteo12sa_mobileFeedBackup = false.
            'mobile_feed',//Source, Android app
            'site',//Source
            'popout',//Source
            'mobile_web',//Mobile
            'embed',//Source (unreliable — see note above)
            // 'autoplay' (360p) removed: when committed as cycle backup, the player gets stuck
            // in an endless loading circle after the end of the break releases the backup —
            // autoplay variants don't transition cleanly back to main stream variants.
        ];
        scope.ForceAccessTokenPlayerType = 'popout';
        scope.PreferLowQualityBackup = true;// autoplay (360p) as last-resort backup when all Source types are ad-laden. Default on; set twitchAdSolutions_preferLowQualityBackup=false to disable.
        scope.FastAutoplayFirstTry = true;// When the prior break committed autoplay after every Source type had ads, prepend autoplay (360p) to position 0 of playerTypesToTry on the next break — autoplay wins on first probe (~340ms) instead of cycling through 4 Source types (~1.5-2s). Auto-resets when a Source-tier type wins (channel recovered), so quality returns to full automatically if Twitch ever brings back non-ad-laden Source backups. Default on as of v67.1.0 — field data (project_all_channels_csai_only_marked) confirms every observed channel exhausts Source-tier on every break. Opt-out via localStorage twitchAdSolutions_fastAutoplayFirstTry=false.
        scope.RecoverFromSilentMute = true;// On hard reload, if the element is already muted but vaft has successfully unmuted at any point earlier this session, treat it as a silent Twitch re-mute and recover via the backstop. Default on; set twitchAdSolutions_recoverFromSilentMute=false to disable (useful for users who deliberately mute mid-session).
        scope.DisablePostBreakWedge = false;// Post-break video-wedge recovery (mirrors GosuDRM/TTV-AB _checkPostBreakWedge, v12.0.0). Detects "audio running, video frozen" after an ad break — playhead advancing while the decoder emits no new frames — via getVideoPlaybackQuality().totalVideoFrames, which the currentTime-based freeze checks can't see. Default on. Set twitchAdSolutions_disablePostBreakWedge=true to turn it OFF.
        scope.ReloadPlayerAfterAd = true;// After the ad finishes do a player reload instead of pause/play
        scope.ReloadCooldownSeconds = 30;// Minimum seconds between reloads — breaks CSAI cascades triggered by reload
        scope.DisableReloadCap = false;// If true, buffer monitor reloads unlimited times (pre-v47 behavior, risk of cascade)
        scope.EarlyReloadPollThreshold = 3;// Number of consecutive all-stripped polls before triggering early reload (each poll ~2s, so 3 = ~6s, 5 = ~10s, 10 = ~20s; 0 = disable). Lowered from 5 to 3 to match the testing variant — field reports indicate faster early-reload recovers heavier SSAI breaks more cleanly. Override via localStorage twitchAdSolutions_earlyReloadPollThreshold.
        scope.PinBackupPlayerType = true;// Remember which backup player type worked and try it first on next ad break
        scope.PlayerReloadMinimalRequestsTime = 1500;
        scope.HasTriggeredPlayerReload = false;
        scope.StreamInfos = Object.create(null);
        scope.StreamInfosByUrl = Object.create(null);
        scope.GQLDeviceID = null;
        scope.ClientVersion = null;
        scope.ClientSession = null;
        scope.ClientIntegrityHeader = null;
        scope.AuthorizationHeader = undefined;
        scope.SimulatedAdsDepth = 0;
        scope.PlayerBufferingDelay = 600;// How often should we check the player state (in milliseconds)
        scope.PlayerBufferingSameStateCount = 3;// How many times of seeing the same player state until we trigger pause/play (it will only trigger it one time until the player state changes again)
        scope.PlayerBufferingDangerZone = 0.5;// Lowered 1 → 0.5: at the live edge with thin-but-functional buffer (~0.7-0.95s), the AND check (positionFrozen + bufferDuration < DangerZone) was firing on real momentary stalls — but the pause/play "fix" interacts badly with Twitch's playback-monitor (snaps to "buffered region 0.04xxx"), creating a self-sustaining cascade where each fix degrades currentTime. Lower threshold confines firing to truly-drained buffer states (<0.5s) where intervention is unambiguously needed.
        scope.PlayerBufferingMinRepeatDelay = 8000;// Minimum delay (in milliseconds) between each pause/play (this is to avoid over pressing pause/play when there are genuine buffering problems)
        scope.V2API = false;
        scope.AdSegmentCache = new Map();
        scope.StreamInfoMaxAgeMs = 30 * 60 * 1000;
        scope.RecoverySegmentsMaxAgeMs = 30 * 1000;// MATTEO12SA: older recovery segments are not replayed, see stripAdSegments
        scope.RemoveClientAdSlotMarkers = true;// MATTEO12SA: drop Twitch's twitch-maf-ad markers, see removeClientAdSlotMarkers
        // MATTEO12SA 38.1.0, backup streams (approach of Helli24/TwitchAdSolutions v68.8.0 to v68.14.0, also in xBandaku 68.5.45):
        scope.AlignBackupSequence = true;// renumber a backup playlist onto the live one, see getBackupSequenceOffset
        scope.KeepBackupSessions = true;// keep an ad-laden backup session instead of asking a new token (and a new preroll) on every poll
        scope.BackupSessionMaxAdAgeMs = 60 * 1000;// a session that has carried ads this long is replaced by a new token
        scope.UntrackedReload = true;// reload the player when an untracked live playlist carries ads, see planUntrackedAdReload
        scope.StripVodAds = true;// MATTEO12SA 40.0.1: take the stitched ads out of a VOD served like a live stream, see stripVodAds
        scope.RemoveBlankedAdMarkers = true;// MATTEO12SA 38.2.0: drop the ad's DATERANGE lines where its segments are blanked, see stripAdSegments
        scope.NativeAdEnd = true;// MATTEO12SA 38.3.0: a break carried whole by a clean backup ends without a reload, see the end of processM3U8's ad handling
        // MATTEO12SA 38.4.0, the end of a break as Twitch serves it since December 2026 (ryanbr/TwitchAdSolutions 68.5.76 to
        // 68.5.84 and Helli24/TwitchAdSolutions 68.18.0, MIT licence):
        scope.LiveMarkerBreakEnd = true;// a break ends on Twitch's live mark after its last ad, see getLiveMarkerAdOver
        scope.EarlyAdRelease = true;// the finished ads Twitch keeps listed after that mark are taken out, see earlyReleasePlaylist
        scope.SkipReloadAfterRelease = true;// no reload at the end of a break whose live playlist was released: the page checks the player
        scope.NoReplayWhileAllAds = true;// nothing replayed while every backup type carries ads, see stripAdSegments
        // MATTEO12SA 38.5.0, "zero 360p" (scamorza/TwitchAdBlock 2.3.0, MIT licence, for the backup viewer of its own; ryanbr/
        // TwitchAdSolutions 68.5.126, MIT licence, for tokens without the login): since December 2026 Twitch decides the ad
        // when a session is created, for the viewer who asks; a backup asked with the page's identity got that viewer's ad.
        scope.BackupAsOwnViewer = true;// backup tokens asked as a viewer of their own, each backup master a session of its own, see getAccessToken
        scope.WarmBackupTypes = ['mobile_feed', 'site'];// opened ahead outside a break, never read before it, see keepBackupsReady
        scope.WarmBackupCheckMs = 30 * 1000;// how often a missing or old one is opened again outside a break
        scope.WarmBackupMaxAgeMs = 8 * 60 * 1000;// a backup opened ahead this long ago is opened again
        scope.FullQualityFirst = true;// autoplay (360p) stays behind every full-quality type: each poll of a break checks full quality first
        scope.LiveTable = true;// MATTEO12SA 39.0.0: the live-number table, see tableParse
        scope.BackupDeviceID = null;// worker side: the backup viewer's own device ID, made once
        scope.AnonymousRefusedAt = Object.create(null);// worker side: per player type, when Twitch last refused its backup token asked as a viewer of its own
        scope.BlankSegmentsServed = 0;// MATTEO12SA 38.3.0: worker side, blank segments given to the player (holes in its video)
        scope.UntrackedAdReloadAskedAt = 0;// worker side: last reload asked for an untracked playlist
        scope.PictureByPicturePlaylists = new Set();// variants of Twitch's mini player: never tracked, on purpose
        scope.VodPlaylists = new Set();// MATTEO12SA 40.0.1: variants of the VOD masters (addresses without query), see untrackedPlaylist
        scope.VodAdsLogged = new Set();// MATTEO12SA 40.0.1: the VOD ads already logged, see untrackedPlaylist
    }
    // MATTEO12SA 39.1.0: the URL index also holds audio-only variants, which have no resolution.
    function retireStream(streamInfo) {
        if (!streamInfo) return;
        streamInfo.Retired = true;
        for (const lane of Object.values(streamInfo.TableLanes || {})) lane.finishOpening?.();
        for (const url in StreamInfosByUrl) {
            if (StreamInfosByUrl[url] === streamInfo) delete StreamInfosByUrl[url];
        }
    }
    function pruneStreamInfos() {
        const now = Date.now();
        // MATTEO12SA: a paused player polls nothing but resumes with the same playlists. If its stream is
        // forgotten, every ad passes unfiltered after a pause of more than 30 minutes, until the page is reloaded.
        // A stale stream is therefore dropped only while another stream of this worker is being polled, which
        // means the viewer moved to another channel. Same approach as Helli24/TwitchAdSolutions v68.11.0.
        let newestSeenAt = 0;
        for (const channelName in StreamInfos) {
            const seenAt = StreamInfos[channelName] && StreamInfos[channelName].LastSeenAt;
            if (seenAt > newestSeenAt) newestSeenAt = seenAt;
        }
        const anotherStreamActive = newestSeenAt > 0 && (now - newestSeenAt) <= StreamInfoMaxAgeMs;
        for (const channelName in StreamInfos) {
            const streamInfo = StreamInfos[channelName];
            if (!streamInfo || !streamInfo.LastSeenAt || ((now - streamInfo.LastSeenAt) > StreamInfoMaxAgeMs && anotherStreamActive)) {
                retireStream(streamInfo);
                delete StreamInfos[channelName];
            }
        }
    }
    // Creates a new StreamInfo with its working fields declared up-front. A few once-per-break log flags (Logged*,
    // LastAdCachePruneAt, LastMissedAdAlarmAt) are only created when first set.
    function createStreamInfo(channelName, encodingsM3u8, usherParams) {
        return {
            // Identity / lifecycle
            ChannelName: channelName,
            LastSeenAt: Date.now(),
            EncodingsM3U8: encodingsM3u8,
            UsherParams: usherParams,
            // Resolutions / URL map
            Urls: Object.create(null),// xxx.m3u8 -> { Resolution: "284x160", FrameRate: 30.0 }
            ResolutionList: [],
            RemovedClientAdSlots: new Set(),// MATTEO12SA: twitch-maf-ad slot IDs already reported, see removeClientAdSlotMarkers
            // Modified m3u8 state
            ModifiedM3U8: null,
            IsUsingModifiedM3U8: false,
            // Ad-break state
            IsShowingAd: false,
            IsMidroll: false,
            AdBreakStartedAt: 0,
            PodLength: 1,
            HasConfirmedAdAttrs: false,
            CleanPlaylistCount: 0,
            PendingAdEndAt: 0,// Timestamp of first clean poll seen this break — drives the bounce-tolerant max-wait escalation gate (TTV-AB v6.6.7 #1/#4)
            AdEndBounceCount: 0,// Count of ad-marker bounces while PendingAdEndAt is alive — telemetry only
            ConsecutiveZeroStripBreaks: 0,
            // Strip state
            IsStrippingAdSegments: false,
            NumStrippedAdSegments: 0,
            RecoverySegments: [],
            RecoveryStartSeq: undefined,// LOAD-BEARING: explicitly checked with `!== undefined`
            RecoverySegmentsAt: 0,// MATTEO12SA: when RecoverySegments was last filled
            FreezeStartedAt: 0,
            ConsecutiveAllStrippedPolls: 0,
            TotalAllStrippedPolls: 0,
            // Clean playlist snapshot for all-stripped recovery (mirrors TTV-AB)
            LastCleanNativeM3U8: null,
            LastCleanNativePlaylistAt: 0,
            // Backup player type cycling
            BackupOpening: new Map(),
            BackupEncodingsM3U8Cache: [],
            ActiveBackupPlayerType: null,
            PinnedBackupPlayerType: null,
            LastCommittedBackupPlayerType: null,
            FailedBackupPlayerTypes: new Map(),// Map<playerType, timestamp> — failures expire after 5s for retry
            LoggedBackupAdsByType: null,// lazy-init to Set on first "backup has ads" log
            CycleRescuedThisBreak: false,
            BackupSessionStartedAt: Object.create(null),// MATTEO12SA: per player type, when its cached backup session was fetched
            BackupSessionAdSince: Object.create(null),// MATTEO12SA: per player type, since when its cached session carries ads
            AllBackupsAdLaden: false,// MATTEO12SA: no clean backup type in this break, an ad-laden one is committed
            ViewerAdFree: false,// MATTEO12SA 38.5.0: Twitch's token says this viewer gets no ad on this channel
            WarmBackupCheckedAt: 0,// MATTEO12SA 38.5.0: last check of the backups opened ahead, see keepBackupsReady
            WarmBackupBusy: false,// MATTEO12SA 38.5.0: a check is running
            LoggedEarlyReloadSkipThisBreak: false,// MATTEO12SA
            BlankSegmentsAtBreakStart: 0,// MATTEO12SA 38.3.0: BlankSegmentsServed when this break started
            OneBackupCarriedBreak: true,// MATTEO12SA 38.3.0: every poll of this break had a clean backup, always the same type
            EarlyReleasedSources: new Set(),// MATTEO12SA 38.4.0: playlists ('main' or a backup type) released this break; released, they stay so
            EarlyReleaseCarryOver: false,// MATTEO12SA 38.4.0: outside a break, the live playlist is given without the finished ads Twitch still lists
            LiveMarkerCleanPolls: 0,// MATTEO12SA 38.4.0: polls in a row counted clean on Twitch's live mark
            LoggedNoReplayThisBreak: false,// MATTEO12SA 38.4.0
            BackupSequenceKey: null,// MATTEO12SA: backup session (type and fetch time) the offset below was measured on
            BackupSequenceOffset: 0,// MATTEO12SA: added to the backup's sequence numbers, see getBackupSequenceOffset
            // Early reload
            EarlyReloadCount: 0,
            EarlyReloadAtPoll: 0,
            EarlyReloadTriggered: false,
            EarlyReloadAwaitingResult: false,
            // Hybrid-mode state (PreferLowQualityBackup)
            LastBreakAllSourceAdLaden: false,// FastAutoplayFirstTry: set when a break commits autoplay (360p) after all 4 Source types were contaminated. Read at next break's backup-search entry to prepend autoplay first. Reset when a Source-tier type wins (channel recovered).
            FastAutoplayConsecutive: 0,// Count of consecutive breaks won by fast-autoplay without testing Source-tier. Triggers periodic re-probe to detect channel recovery (Twitch reversing CSAI delivery). Reset when full Source-tier probe runs or Source-tier wins.
            // Reload cooldown
            LastPlayerReload: 0,
            ReloadTimestamps: [],
            // Diagnostic flags (once-per-session)
            HasCheckedUnknownTags: false,
            HasLoggedAdAttributes: false,
            HasLoggedUnknownSignifiers: false,
            LoggedOfflineTransition: false,// Detection diagnostic: set when m3u8 transitions to offline-shape mid-session.
            ConsecutiveTokenFetchFailures: 0,// Detection diagnostic: counter for consecutive failed access-token fetches across player types. Logged at threshold, reset on success.
            LoggedTokenFailureStreak: false,// Once-per-streak guard for the threshold log.
        };
    }
    function maskAsNative(fn, name) {
        fn.toString = () => 'function ' + name + '() { [native code] }';
        return fn;
    }
    // MATTEO12SA 38.1.1: upstream's ad-request counters (countCsaiRequest, with an XHR hook of their own) are removed:
    // the missed-ad alarm lists the ad requests of the last 2 minutes in its report.
    // MATTEO12SA: Twitch lowers the quality of a stream whose tab is hidden (measured on 28 Nov 2026: 720p to 360p
    // about 60 s after the switch, back up on return). The page is therefore reported visible to Twitch, as the
    // original vaft and the 37.x versions of this script did, but no visibilitychange event is swallowed any more.
    // The engine keeps reading the real state through isPageHidden(). Opt-out: localStorage
    // 'matteo12sa_backgroundQuality' = 'false' (for an extension that must see the real state, e.g. BetterTTV
    // "Mute Invisible Player").
    const realDocumentHidden = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden')?.get;
    function isPageHidden() {
        try {
            return (realDocumentHidden ? realDocumentHidden.call(document) : document.hidden) === true;
        } catch {
            return false;
        }
    }
    let pageReportedVisible = false;
    function keepPageVisibleForTwitch() {
        try {
            if (localStorage.getItem('matteo12sa_backgroundQuality') === 'false') {
                vaftLog('[AD DEBUG] Background quality guard disabled via localStorage — Twitch sees the real tab visibility');
                return;
            }
        } catch {}
        const visible = { hidden: false, webkitHidden: false, visibilityState: 'visible', webkitVisibilityState: 'visible' };
        for (const name of Object.keys(visible)) {
            try {
                Object.defineProperty(document, name, { configurable: true, enumerable: true, get: () => visible[name] });
                if (name === 'hidden') pageReportedVisible = true;
            } catch {}
        }
    }
    let isActivelyStrippingAds = false;
    let localStorageHookFailed = false;
    const twitchWorkers = new Set();
    const hookedTwitchWorkers = new WeakSet();// MATTEO12SA: workers created through the hook, see checkUnhookedPlayerWorker
    const workerCrashReloads = [];// MATTEO12SA: times of the reloads after a worker crash, at most two per 5 minutes
    let cachedRootNode = null;// Cached #root DOM element (never changes in React SPAs)
    let cachedPlayerRootDiv = null;// Cached .video-player element
    // One-shot flags for overlay-hide logs. Twitch's React tree re-mounts SDA
    // wrappers and ad-break cards constantly during an ad break, so the
    // hide-and-log fires hundreds of times. Log the first occurrence of each
    // hide type per page load, then stay silent — the hide itself still runs
    // on every tick via dataset-based dedup.
    let loggedSdaHide = false;
    // Strings used to detect and handle conflicting Twitch worker overrides (e.g. TwitchNoSub)
    const workerStringConflicts = [
        'twitch',
        'isVariantA'// TwitchNoSub
    ];
    const workerStringReinsert = [
        'isVariantA',// TwitchNoSub (prior to (0.9))
        'besuper/',// TwitchNoSub (0.9)
        '${patch_url}'// TwitchNoSub (0.9.1)
    ];
    // MATTEO12SA 39.2.2: inspect once before modifying anything. An extension can throw
    // while describing a Worker, or expose a cycle through a proxy.
    function inspectWorkerChain(worker) {
        const chain = [];
        const seen = new Set();
        try {
            for (let proto = worker; proto; ) {
                if (seen.has(proto) || chain.length >= 64) return null;
                seen.add(proto);
                const text = proto.toString();
                if (typeof text !== 'string') return null;
                const next = Object.getPrototypeOf(proto);
                chain.push({ proto, text, next });
                proto = next;
            }
        } catch { return null; }
        return chain;
    }
    function getCleanWorker(chain) {
        let root = null;
        let parent = null;
        for (const { proto, text, next } of chain) {
            if (workerStringConflicts.some(x => text.includes(x))) {
                if (parent) {
                    try { Object.setPrototypeOf(parent, next); } catch {}
                }
            } else {
                if (root === null) root = proto;
                parent = proto;
            }
        }
        return root;
    }
    function reinsertWorkers(worker, reinsert) {
        let parent = worker;
        for (let i = 0; i < reinsert.length; i++) {
            // Per-link try-catch: a foreign extension that froze a single proto entry
            // shouldn't break the whole reinsertion chain. Skip the failing link, keep going.
            try { Object.setPrototypeOf(reinsert[i], parent); } catch {}
            parent = reinsert[i];
        }
        return parent;
    }
    function isValidWorker(worker) {
        let workerString;
        try { workerString = worker.toString(); } catch { return false; }
        if (typeof workerString !== 'string') return false;
        const hasConflict = workerStringConflicts.some((x) => workerString.includes(x));
        const hasReinsert = workerStringReinsert.some((x) => workerString.includes(x));
        if (hasConflict && !hasReinsert) {
            vaftLog('[AD DEBUG] Worker rejected — conflict string found: ' + workerStringConflicts.filter((x) => workerString.includes(x)).join(', '));
        }
        return !hasConflict || hasReinsert;
    }
    // Replace window.Worker to intercept Twitch's video worker and inject ad-blocking logic
    let injectedBlobUrl = null;
    let originalRevokeObjectURL = null;
    function hookWindowWorker() {
        // Prevent Twitch from revoking our injected worker blob URL
        if (!URL.revokeObjectURL.__tasMasked) {
            originalRevokeObjectURL = URL.revokeObjectURL;
            URL.revokeObjectURL = maskAsNative(function(url) {
                if (url === injectedBlobUrl) return;
                return originalRevokeObjectURL.call(this, url);
            }, 'revokeObjectURL');
            URL.revokeObjectURL.__tasMasked = true;
        }
        const originalWorker = window.Worker;
        const chain = inspectWorkerChain(originalWorker) || [];
        const reinsert = chain.filter(({ text }) => workerStringReinsert.some(x => text.includes(x))).map(({ proto }) => proto);
        const cleanWorker = getCleanWorker(chain) || originalWorker;
        const newWorker = class Worker extends cleanWorker {
            constructor(twitchBlobUrl, options) {
                let isTwitchWorker = false;
                try {
                    const address = new URL(String(twitchBlobUrl), document.baseURI);
                    isTwitchWorker = address.protocol === 'blob:' && address.origin === location.origin && address.origin.endsWith('.twitch.tv');
                    if (isTwitchWorker) twitchBlobUrl = address.href;
                } catch {}
                // Only classic Twitch blobs can be evaluated here. A module or an external file needs
                // its native import base, MIME type and loading semantics.
                if (options?.type === 'module') isTwitchWorker = false;
                if (!isTwitchWorker) {
                    super(twitchBlobUrl, options);
                    vaftLog('[AD DEBUG] Non-Twitch worker skipped: ' + twitchBlobUrl);
                    return;
                }
                // Pre-check: verify we can fetch the worker JS before injecting
                let prefetchedWorkerJs = null;
                try { prefetchedWorkerJs = getWasmWorkerJs(twitchBlobUrl); } catch {}
                if (!prefetchedWorkerJs) {
                    super(twitchBlobUrl, options);
                    vaftLog('[AD DEBUG] Failed to fetch worker JS — falling back to unmodified worker');
                    return;
                }
                // Blob already carries our hooks: re-injecting would install
                // hookWorkerFetch twice and double-process every m3u8 response.
                // Reuse it as-is, but still register below so its messages are heard.
                const alreadyHooked = prefetchedWorkerJs.includes('hookWorkerFetch');
                const newBlobStr = `
                    const pendingFetchRequests = new Map();
                    ${vaftLog.toString()}
                    ${hasAdTags.toString()}
                    ${removeClientAdSlotMarkers.toString()}
                    ${reportUnmarkedAdSegments.toString()}
                    ${getBackupSequenceOffset.toString()}
                    ${shiftMediaSequence.toString()}
                    ${planUntrackedAdReload.toString()}
                    ${stripVodAds.toString()}
                    ${untrackedPlaylist.toString()}
                    ${getMatchedAdSignifiers.toString()}
                    ${stripAdSegments.toString()}
                    ${listedAdSegmentUrls.toString()}
                    ${getLiveMarkerAdOver.toString()}
                    ${earlyReleasePlaylist.toString()}
                    ${applyEarlyAdRelease.toString()}
                    ${videoCodecFamily.toString()}
                    ${getStreamUrlForResolution.toString()}
                    ${rememberCleanPlaylist.toString()}
                    ${sendPlaylistState.toString()}
                    ${processM3U8.toString()}
                    ${tableParse.toString()}
                    ${tableLane.toString()}
                    ${tablePrune.toString()}
                    ${tableInBreak.toString()}
                    ${tableAbsorb.toString()}
                    ${tableReach.toString()}
                    ${tableAbsorbBlanks.toString()}
                    ${tableObserve.toString()}
                    ${tableServe.toString()}
                    ${tablePickVariant.toString()}
                    ${openBackupSession.toString()}
                    ${tableBackupTypes.toString()}
                    ${tableOpenBackup.toString()}
                    ${tableMoveToAvc.toString()}
                    ${tableWantsBackup.toString()}
                    ${tableCheckQuality.toString()}
                    ${tableBackupHasAd.toString()}
                    ${tablePollBackup.toString()}
                    ${tableBreakStarted.toString()}
                    ${tableBreakEnded.toString()}
                    ${tableLogBlank.toString()}
                    ${tableStripped.toString()}
                    ${tableWaitingPlaylist.toString()}
                    ${serveLiveTable.toString()}
                    ${processPlaylist.toString()}
                    ${hookWorkerFetch.toString()}
                    ${declareOptions.toString()}
                    ${getAccessToken.toString()}
                    ${backupMasterUrl.toString()}
                    ${keepBackupsReady.toString()}
                    ${gqlRequest.toString()}
                    ${parseAttributes.toString()}
                    ${fetchPlaylistWithin.toString()}
                    ${getServerTimeFromM3u8.toString()}
                    ${replaceServerTimeInM3u8.toString()}
                    ${retireStream.toString()}
                    ${pruneStreamInfos.toString()}
                    ${createStreamInfo.toString()}
                    const workerString = ${JSON.stringify(prefetchedWorkerJs)};
                    declareOptions(self);
                    vaftLog.debug = ${vaftLog.debug === true};
                    if (!self.__tasPruneInterval) {
                        self.__tasPruneInterval = setInterval(pruneStreamInfos, 5 * 60 * 1000);
                    }
                    ReloadPlayerAfterAd = ${ReloadPlayerAfterAd};
                    ReloadCooldownSeconds = ${ReloadCooldownSeconds};
                    DisableReloadCap = ${DisableReloadCap};
                    EarlyReloadPollThreshold = ${EarlyReloadPollThreshold};
                    PinBackupPlayerType = ${PinBackupPlayerType};
                    PreferLowQualityBackup = ${PreferLowQualityBackup};
                    FastAutoplayFirstTry = ${FastAutoplayFirstTry};
                    RemoveClientAdSlotMarkers = ${RemoveClientAdSlotMarkers};
                    AlignBackupSequence = ${AlignBackupSequence};
                    KeepBackupSessions = ${KeepBackupSessions};
                    UntrackedReload = ${UntrackedReload};
                    StripVodAds = ${StripVodAds};
                    RemoveBlankedAdMarkers = ${RemoveBlankedAdMarkers};
                    NativeAdEnd = ${NativeAdEnd};
                    LiveMarkerBreakEnd = ${LiveMarkerBreakEnd};
                    EarlyAdRelease = ${EarlyAdRelease};
                    SkipReloadAfterRelease = ${SkipReloadAfterRelease};
                    NoReplayWhileAllAds = ${NoReplayWhileAllAds};
                    BackupPlayerTypes = ${JSON.stringify(BackupPlayerTypes)};// MATTEO12SA 38.5.0: without mobile_feed when switched off
                    BackupAsOwnViewer = ${BackupAsOwnViewer};
                    WarmBackupTypes = ${JSON.stringify(WarmBackupTypes)};
                    FullQualityFirst = ${FullQualityFirst};
                    LiveTable = ${LiveTable};
                    ForceAccessTokenPlayerType = ${JSON.stringify(ForceAccessTokenPlayerType)};
                    GQLDeviceID = ${GQLDeviceID ? JSON.stringify(GQLDeviceID) : null};
                    AuthorizationHeader = ${AuthorizationHeader ? JSON.stringify(AuthorizationHeader) : undefined};
                    ClientIntegrityHeader = ${ClientIntegrityHeader ? JSON.stringify(ClientIntegrityHeader) : null};
                    ClientVersion = ${ClientVersion ? JSON.stringify(ClientVersion) : null};
                    ClientSession = ${ClientSession ? JSON.stringify(ClientSession) : null};// MATTEO12SA: JSON.stringify, so a quote, backslash or line break in a value cannot break the worker code (rrro0orrr 68.5.48)
                    self.addEventListener('message', function(e) {
                        if (e.data.key == 'UpdateClientVersion') {
                            ClientVersion = e.data.value;
                        } else if (e.data.key == 'UpdateClientSession') {
                            ClientSession = e.data.value;
                        } else if (e.data.key == 'UpdateClientId') {
                            ClientID = e.data.value;
                        } else if (e.data.key == 'UpdateDeviceId') {
                            GQLDeviceID = e.data.value;
                        } else if (e.data.key == 'UpdateClientIntegrityHeader') {
                            ClientIntegrityHeader = e.data.value;
                        } else if (e.data.key == 'UpdateAuthorizationHeader') {
                            AuthorizationHeader = e.data.value;
                        } else if (e.data.key == 'FetchResponse') {
                            const responseData = e.data.value;
                            if (pendingFetchRequests.has(responseData.id)) {
                                const { resolve, reject, timeoutId } = pendingFetchRequests.get(responseData.id);
                                clearTimeout(timeoutId);
                                pendingFetchRequests.delete(responseData.id);
                                if (responseData.error) {
                                    reject(new Error(responseData.error));
                                } else {
                                    // Create a Response object from the response data.
                                    // Response constructor only takes status/statusText/headers — url/redirected/type
                                    // must be defined on the instance. IVS WASM validates these (Spade/tracking
                                    // requests) and throws NetworkError if they're missing — TTV-AB v6.3.5 fix.
                                    // MATTEO12SA 38.1.1: 101/204/205/304 must have no body, or the constructor throws
                                    // (Fetch standard; ryanbr 68.5.13).
                                    const nullBodyStatus = [101, 204, 205, 304].includes(responseData.status);
                                    const response = new Response(nullBodyStatus ? null : responseData.body, {
                                        status: responseData.status,
                                        statusText: responseData.statusText,
                                        headers: responseData.headers
                                    });
                                    try {
                                        Object.defineProperty(response, 'url', { value: responseData.url || '', configurable: true });
                                        Object.defineProperty(response, 'redirected', { value: !!responseData.redirected, configurable: true });
                                        Object.defineProperty(response, 'type', { value: responseData.type || 'basic', configurable: true });
                                    } catch {}
                                    resolve(response);
                                }
                            }
                        } else if (e.data.key == 'TriggeredPlayerReload') {
                            HasTriggeredPlayerReload = true;
                        } else if (e.data.key == 'ReloadSkipped') {
                            // Main thread refused the reload (player healthy) — clear the
                            // early-reload flags so we can re-fire if the player later stalls.
                            // Without this clear, the worker's EarlyReloadTriggered /
                            // EarlyReloadAwaitingResult flags stay set after a healthy-skip,
                            // blocking subsequent early-reload firings in the same break even
                            // if a later poll legitimately calls for one.
                            let cleared = false;
                            for (const channel in StreamInfos) {
                                const si = StreamInfos[channel];
                                if (si && si.EarlyReloadTriggered) {
                                    si.EarlyReloadTriggered = false;
                                    si.EarlyReloadAwaitingResult = false;
                                    si.EarlyReloadCount = Math.max(0, (si.EarlyReloadCount || 0) - 1);
                                    cleared = true;
                                }
                            }
                            if (cleared) {
                                vaftLog('[AD DEBUG] Reload skipped by main thread (player healthy) — early reload state cleared, can retry');
                            }
                        } else if (e.data.key == 'SetDebugLog') {
                            vaftLog.debug = !!e.data.value;
                        } else if (e.data.key == 'SimulateAds') {
                            SimulatedAdsDepth = e.data.value;
                            vaftLog('SimulatedAdsDepth: ' + SimulatedAdsDepth);
                        }
                    });
                    hookWorkerFetch();
                    // Guard the eval — malformed workerString shouldn't silently break
                    // Twitch's player logic without a diagnostic. Worker stays alive on
                    // throw (vaft hooks installed above), but Twitch's logic wouldn't run.
                    try { eval(workerString); } catch (e) { vaftLog('Le moteur vidéo de Twitch ne démarre pas (Worker) : recharge la page (F5) — ' + e, 'error'); }
                `;
                if (alreadyHooked) {
                    super(twitchBlobUrl, options);
                    vaftLog('[AD DEBUG] Worker already hooked — reusing without re-injection');
                } else {
                    vaftLog('[AD DEBUG] Worker intercepted — injecting ad-block hooks');
                    // Revoke previous blob URL to prevent memory accumulation across worker replacements
                    if (injectedBlobUrl && originalRevokeObjectURL) {
                        try { originalRevokeObjectURL.call(URL, injectedBlobUrl); } catch {}
                    }
                    injectedBlobUrl = URL.createObjectURL(new Blob([newBlobStr]));
                    super(injectedBlobUrl, options);
                }
                // The latest blob can belong to a secondary player. Update all surviving workers.
                for (const ref of twitchWorkers) if (!ref.deref()) twitchWorkers.delete(ref);
                if (typeof WeakRef === 'function') twitchWorkers.add(new WeakRef(this));
                else {
                    twitchWorkers.clear();
                    twitchWorkers.add({ deref: () => this });
                }
                hookedTwitchWorkers.add(this);
                // One page can have a preview and a main player. Check ownership again after timers.
                const ownsPlayer = () => {
                    const active = playerForMonitoringBuffering?.player?.core?.worker;
                    return hookedTwitchWorkers.has(this) && (!active || active === this || !hookedTwitchWorkers.has(active));
                };
                this.addEventListener('message', (e) => {
                    if (!e.data?.key || !ownsPlayer()) return;
                    if (e.data?.key == 'UpdateAdBlockBanner') {
                        updateAdblockBanner(e.data);
                        // Track backup stream switches (start and end of ad break)
                        if (e.data.hasAds !== !!playerBufferState.inAdBreak) {
                            playerBufferState.lastBackupSwitchAt = Date.now();
                            // Reset position tracking on ad-end so the stream switch gap isn't detected as a jump
                            if (!e.data.hasAds) {
                                playerBufferState.position = 0;
                            }
                        }
                        playerBufferState.tableBreak = e.data.liveTable === true;
                        playerBufferState.inAdBreak = !!e.data.hasAds;
                        playerBufferState.allBackupsAdLaden = e.data.allBackupsAdLaden === true;// MATTEO12SA
                    } else if (e.data.key == 'MissedAdAlarm') {
                        // MATTEO12SA: the worker's clue goes to the missed-ad alarm, which writes the whole report.
                        window.dispatchEvent(new CustomEvent('matteo12sa-missed-ad', { detail: String(e.data.clue) }));
                    } else if (e.data.key == 'PauseResumePlayer') {
                        doTwitchPlayerTask(true, false);
                    } else if (e.data.key == 'EarlyAdRelease') {
                        // MATTEO12SA 38.4.0 (ryanbr 68.5.90, MIT licence): the live playlist was just released (see
                        // applyEarlyAdRelease). A player whose picture has not moved 3 s later is stuck in the hole the ad left:
                        // it moves past it at once (see jumpPastHole), rather than wait for the end of the break, about 3 s
                        // more. Same video only, and not after a reload meanwhile.
                        const video0 = getPlayerVideoElement();
                        const time0 = video0 ? video0.currentTime : NaN;
                        const reloadAt0 = playerBufferState.lastReloadAt;
                        setTimeout(() => {
                            if (!ownsPlayer() || playerBufferState.lastReloadAt !== reloadAt0 || !video0 || getPlayerVideoElement() !== video0) return;
                            if (!(video0.currentTime - time0 < 0.5)) return;
                            const player = getPlayerAndState()?.player;
                            if (player && player.getHTMLVideoElement?.() === video0) jumpPastHole(player);
                        }, 3000);
                    } else if (e.data.key == 'ReloadPlayer') {
                        // MATTEO12SA 38.2.0: offline, nothing is reloaded and no untracked-reload allowance is spent.
                        if (!skipRepairOffline() && (e.data.kind !== 'untracked-ads' || allowUntrackedReload(Date.now()))) {// MATTEO12SA
                            // MATTEO12SA: the first main range can arrive just after the numbered break ends.
                            // Give an already stalled, empty player two monitor ticks before replacing it.
                            const gap = playerBufferState.adGap;
                            if (e.data.kind === 'post-ad' && playerBufferState.tableBreak && gap && !gap.moved &&
                                gap.video === getPlayerVideoElement() && !gap.video.buffered.length && gap.video.readyState < 3) {
                                const path = location.pathname, input = playerBufferState.lastUserInputAt;
                                const reload = playerBufferState.lastReloadAt, video = gap.video, keepPlace = e.data.keepPlace === true;
                                // MATTEO12SA 39.7.0: after the wait, a player that plays again still gets the end-of-break
                                // check of its delay behind live, but only when Twitch's player knows that delay: with the
                                // delay unknown that check reloads, and a playing player is not reloaded blind. A player that
                                // Twitch moved, or that is seeking, is looked at once more. 39.6.0 dropped the check in both
                                // cases. Still stuck: the check as before.
                                const check = (time, again) => setTimeout(() => {
                                    if (!ownsPlayer() || location.pathname !== path || playerBufferState.lastUserInputAt !== input ||
                                        playerBufferState.lastReloadAt !== reload || playerBufferState.inAdBreak || playerBufferState.userPauseIntent ||
                                        !video.isConnected || video !== getPlayerVideoElement() || video.paused || video.ended ||
                                        getPlayerAndState()?.state?.props?.content?.type !== 'live') return;
                                    if (video.readyState >= 3 && !video.seeking) {
                                        // A number only: null or '' would read as 0. The check itself never reloads blind.
                                        let latency = NaN;
                                        try {
                                            const raw = getPlayerAndState()?.player?.getLiveLatency?.();
                                            if (typeof raw === 'number') latency = raw;
                                        } catch {}
                                        if (Number.isFinite(latency) && latency >= 0 && latency < 3600) doTwitchPlayerTask(false, true, 'post-ad', gap.moved, keepPlace, undefined, true);
                                        return;
                                    }
                                    if (video.seeking || video.currentTime !== time) {
                                        if (again) check(video.currentTime, false);
                                        return;
                                    }
                                    doTwitchPlayerTask(false, true, 'post-ad', gap.moved, keepPlace);
                                }, PlayerBufferingDelay * 2);
                                check(gap.time, true);
                                return;
                            }
                            doTwitchPlayerTask(false, true, e.data.kind, false, e.data.keepPlace === true);
                        }
                    }
                });
                this.addEventListener('message', async event => {
                    if (event.data?.key == 'FetchRequest' && hookedTwitchWorkers.has(this)) {
                        const fetchRequest = event.data.value;
                        const responseData = await handleWorkerFetchRequest(fetchRequest);
                        if (!hookedTwitchWorkers.has(this)) return;
                        this.postMessage({
                            key: 'FetchResponse',
                            value: responseData
                        });
                    }
                });
                // Worker crash recovery — IVS WASM worker can fire RuntimeError
                // (e.g. "index out of bounds") and die. A single crash fires multiple
                // error events; dedupe via a local flag. On first error, trigger a
                // hard reload via the main reload path — Twitch re-spawns the worker
                // as part of the new player instance, and existing reload cooldown
                // prevents runaway restart loops.
                let crashed = false;
                this.addEventListener('error', (e) => {
                    if (crashed || !ownsPlayer()) return;
                    crashed = true;
                    const errorText = (e && e.message) || 'unknown error';
                    const reloadAfterCrash = () => {
                        if (skipRepairOffline()) {// MATTEO12SA 38.2.0: no attempt spent offline; the next error is acted on again
                            crashed = false;
                            return;
                        }
                        // MATTEO12SA: the flag above is per worker, and each reload builds a new one, so a worker failing on every
                        // start reloaded the player without end. At most two crash reloads per 5 minutes (rrro0orrr 68.5.48).
                        const crashNow = Date.now();
                        while (workerCrashReloads.length > 0 && crashNow - workerCrashReloads[0] > 300000) workerCrashReloads.shift();
                        if (workerCrashReloads.length >= 2) {
                            if (crashNow - (workerCrashReloads.gaveUpAt || 0) > 300000) {
                                workerCrashReloads.gaveUpAt = crashNow;
                                vaftLog('Le lecteur vidéo plante à chaque démarrage : recharge la page (F5)', 'warn');
                            }
                            return;
                        }
                        workerCrashReloads.push(crashNow);
                        vaftLog('[AD DEBUG] IVS WASM worker crashed: ' + errorText + ' — triggering hard reload to recover');
                        vaftLog('Le lecteur vidéo a planté, rechargement automatique', 'warn');
                        try { doTwitchPlayerTask(false, true, 'early', false, false, 'erreur du moteur vidéo'); } catch (err) {
                            vaftLog('[AD DEBUG] Worker crash recovery failed: ' + err.message);
                        }
                    };
                    // MATTEO12SA 38.2.0: an error of Twitch's worker does not mean it died: a field log showed the same worker
                    // serving playlists after "index out of bounds" (ryanbr 68.5.19, TTV-AB 28.0.2), and the immediate reload
                    // cut a stream that was playing. The picture is watched for 5 s first: still moving, the stream is left
                    // alone and the next error is watched again; frozen, or paused, the reload above as before. Off with
                    // localStorage 'matteo12sa_workerErrorWatch' = 'false' (immediate reload).
                    let watch = true;
                    try { watch = localStorage.getItem('matteo12sa_workerErrorWatch') !== 'false'; } catch {}
                    const video = watch ? getOwnPlayerVideo() : null;
                    if (!video || video.paused) {
                        reloadAfterCrash();
                        return;
                    }
                    const startedAt = video.currentTime;
                    const erroredAt = Date.now();
                    vaftLog('[AD DEBUG] Twitch video worker reported an error: ' + errorText + ' — watching the picture for 5 s');
                    setTimeout(() => {
                        if (!ownsPlayer() || getOwnPlayerVideo() !== video) {
                            crashed = false;
                            return;
                        }
                        if ((playerBufferState.lastReloadAt || 0) >= erroredAt) {
                            vaftLog('[AD DEBUG] The player was reloaded meanwhile — nothing more after the worker error');
                            return;
                        }
                        if (!video.paused && video.currentTime >= startedAt + 2) {
                            vaftLog('[AD DEBUG] The stream kept playing after the worker error (' + (video.currentTime - startedAt).toFixed(1) + ' s in 5 s) — left alone');
                            crashed = false;
                            return;
                        }
                        reloadAfterCrash();
                    }, 5000);
                });
            }
            terminate() {
                if (hookedTwitchWorkers.delete(this)) {
                    for (const ref of twitchWorkers) {
                        const worker = ref.deref();
                        if (!worker || worker === this) twitchWorkers.delete(ref);
                    }
                }
                return super.terminate();
            }
        };
        let workerInstance = reinsertWorkers(newWorker, reinsert);
        Object.defineProperty(window, 'Worker', {
            get: function() {
                return workerInstance;
            },
            set: function(value) {
                if (isValidWorker(value)) {
                    workerInstance = value;
                } else {
                    vaftLog('Attempt to set twitch worker denied');
                }
            }
        });
    }
    function getWasmWorkerJs(twitchBlobUrl) {
        // MATTEO12SA 38.1.1: only the newest worker script is kept (one entry per player reload used to pile up).
        if (getWasmWorkerJs.cache?.url === twitchBlobUrl) {
            return getWasmWorkerJs.cache.text;
        }
        const req = new XMLHttpRequest();
        req.open('GET', twitchBlobUrl, false);
        req.overrideMimeType("text/javascript");
        req.send();
        const text = req.responseText;
        getWasmWorkerJs.cache = { url: twitchBlobUrl, text: text };
        return text;
    }
    // Hook fetch() in the worker scope to intercept m3u8 playlist requests and ad segments
    function hookWorkerFetch() {
        vaftLog('[AD DEBUG] hookWorkerFetch (vaft)');
        const BLANK_MP4 = new Blob([Uint8Array.from(atob('AAAAKGZ0eXBtcDQyAAAAAWlzb21tcDQyZGFzaGF2YzFpc282aGxzZgAABEltb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAYagAAAAAAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAABqHRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAURtZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAALuAAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFuZGxlcgAAAADvbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAACzc3RibAAAAGdzdHNkAAAAAAAAAAEAAABXbXA0YQAAAAAAAAABAAAAAAAAAAAAAgAQAAAAALuAAAAAAAAzZXNkcwAAAAADgICAIgABAASAgIAUQBUAAAAAAAAAAAAAAAWAgIACEZAGgICAAQIAAAAQc3R0cwAAAAAAAAAAAAAAEHN0c2MAAAAAAAAAAAAAABRzdHN6AAAAAAAAAAAAAAAAAAAAEHN0Y28AAAAAAAAAAAAAAeV0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAoAAAAFoAAAAAAGBbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAA9CQAAAAABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABLG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAOxzdGJsAAAAoHN0c2QAAAAAAAAAAQAAAJBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAoABaABIAAAASAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAOmF2Y0MBTUAe/+EAI2dNQB6WUoFAX/LgLUBAQFAAAD6AAA6mDgAAHoQAA9CW7y4KAQAEaOuPIAAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAASG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQAAAC4AAAAAAoAAAAAAACB0cmV4AAAAAAAAAAIAAAABAACCNQAAAAACQAAA'), c => c.charCodeAt(0))], {type: 'video/mp4'});
        const realFetch = fetch;
        fetch = async function(input, options) {
            const request = typeof Request === 'function' && input instanceof Request;
            let url = typeof input === 'string' ? input : request ? input.url : input instanceof URL ? input.href : '';
            if (url) {
                url = url.trimEnd();
                // Preserve credentials, signals, headers and the original Request for unchanged addresses.
                const read = () => realFetch(request && url !== input.url ? new Request(url, input) : request ? input : url, options);
                if (AdSegmentCache.has(url)) {
                    BlankSegmentsServed++;// MATTEO12SA 38.3.0
                    return new Response(BLANK_MP4);
                }
                const path = url.split(/[?#]/, 1)[0];
                if (path.endsWith('.m3u8') && !path.includes('/channel/hls/')) {
                    return new Promise(function(resolve, reject) {
                        const processAfter = async function(response) {
                            if (response.status === 200) {
                                // MATTEO12SA: removeClientAdSlotMarkers acts on tracked (live) streams only, the same test processPlaylist makes.
                                resolve(new Response(removeClientAdSlotMarkers(await processPlaylist(url, await response.text(), realFetch), StreamInfosByUrl[url])));
                            } else {
                                resolve(response);
                            }
                        };
                        read().then(processAfter).catch(reject);
                    });
                } else if (path.includes('/channel/hls/') && !url.includes('picture-by-picture')) {
                    V2API = url.includes('/api/v2/');
                    const parsedUrl = new URL(url);
                    const channelName = parsedUrl.pathname.match(/([^\/]+)(?=\.\w+$)/)?.[0];
                    if (ForceAccessTokenPlayerType) {
                        // parent_domains is used to determine if the player is embeded and stripping it gets rid of fake ads
                        parsedUrl.searchParams.delete('parent_domains');
                        url = parsedUrl.toString();
                    }
                    return new Promise(function(resolve, reject) {
                        const processAfter = async function(response) {
                            if (response.status == 200) {
                                const encodingsM3u8 = await response.text();
                                const serverTime = getServerTimeFromM3u8(encodingsM3u8);
                                let streamInfo = StreamInfos[channelName];
                                // MATTEO12SA: only checked when the cached master has a variant URL to test; fetching undefined
                                // rejected, and with it the player's master playlist request.
                                const cachedVariantUrl = streamInfo?.EncodingsM3U8?.match(/^https:.*\.m3u8(?:\?[^\r\n]*)?$/m)?.[0];
                                // MATTEO12SA 38.2.0: 8 s at most, and no answer in that time proves no restart: the stream's state
                                // is kept (dropped, in the middle of a break, the break was forgotten). Only a real answer other
                                // than 200 or an explicit network failure makes us switch to the new master.
                                let keptMasterCheck;
                                if (cachedVariantUrl) {
                                    try {
                                        keptMasterCheck = await fetchPlaylistWithin(realFetch, cachedVariantUrl);
                                    } catch {
                                        // Only the old variant failed. The new master has already answered successfully.
                                        vaftLog('[AD DEBUG] Cached variant unreachable, using the new master');
                                        keptMasterCheck = { status: 0 };
                                    }
                                }
                                if (streamInfo !== StreamInfos[channelName]) {
                                    streamInfo = StreamInfos[channelName];
                                } else if (keptMasterCheck && keptMasterCheck.status !== 200 && !keptMasterCheck.timedOut) {
                                    retireStream(streamInfo);
                                    streamInfo = null;
                                }
                                if (streamInfo == null || streamInfo.EncodingsM3U8 == null) {
                                    // Clear reload-pending flag from a prior stream session — without this,
                                    // a reload triggered on the previous channel bleeds into the new channel's
                                    // cooldown calculation, blocking legitimate end-of-break reloads.
                                    HasTriggeredPlayerReload = false;
                                    vaftLog('[AD DEBUG] New stream session — channel: ' + channelName + ', API: ' + (V2API ? 'v2' : 'v1'));
                                    StreamInfos[channelName] = streamInfo = createStreamInfo(channelName, encodingsM3u8, parsedUrl.search);
                                    // MATTEO12SA 38.5.0: Twitch's token says whether this viewer gets ads here (hide_ads with Turbo or a
                                    // subscription, show_ads): if not, no backup is opened ahead (see keepBackupsReady).
                                    try {
                                        const tokenInfo = JSON.parse(parsedUrl.searchParams.get('token') || '{}');
                                        streamInfo.ViewerAdFree = tokenInfo.hide_ads === true || tokenInfo.show_ads === false;
                                    } catch {}
                                    const lines = encodingsM3u8.split(/\r?\n/).map(line => line.trimEnd());
                                    for (let i = 0; i < lines.length - 1; i++) {
                                        if (lines[i].startsWith('#EXT-X-STREAM-INF') && lines[i + 1].includes('.m3u8')) {
                                            const attributes = parseAttributes(lines[i]);
                                            const resolution = attributes['RESOLUTION'];
                                            if (resolution) {
                                                const resolutionInfo = {
                                                    Resolution: resolution,
                                                    FrameRate: attributes['FRAME-RATE'],
                                                    // || '' like the three below: CODECS is optional on a STREAM-INF line,
                                                    // and this entry is pushed whenever RESOLUTION is present. Leaving it
                                                    // undefined is what let a direct .startsWith() reader throw and hang the
                                                    // master-playlist fetch. Keep every field in this object string-valued.
                                                    Codecs: attributes['CODECS'] || '',
                                                    // AUDIO/VIDEO/SUBTITLES groups are copied onto the rewritten STREAM-INF
                                                    // line during HEVC→AVC fallback so the variant references matching media
                                                    // groups (mirrors TTV-AB v6.7.5 parser fix). Without these, the rewritten
                                                    // line keeps the original HEVC variant's group ids, which point at audio
                                                    // tracks the AVC backup may not carry — black screen / audio desync.
                                                    Audio: attributes['AUDIO'] || '',
                                                    Video: attributes['VIDEO'] || '',
                                                    Subtitles: attributes['SUBTITLES'] || '',
                                                    Url: lines[i + 1]
                                                };
                                                streamInfo.Urls[lines[i + 1]] = resolutionInfo;
                                                streamInfo.ResolutionList.push(resolutionInfo);
                                            }
                                            StreamInfosByUrl[lines[i + 1]] = streamInfo;
                                        }
                                    }
                                    if (streamInfo.ResolutionList.length === 0) {
                                        vaftLog('[AD DEBUG] No resolutions parsed from encodings m3u8 — Twitch may have changed the format');
                                    }
                                    // Codec-safe swap-target pool = AVC (H.264) only. Mirrors TTV-AB v12.0.9 /
                                    // parser.ts _isEnhancedCodecString: AV1 ('av0*') is an "enhanced" codec that can go
                                    // BLACK for the whole ad break on some browsers/hardware (GosuDRM/TTV-AB #47), exactly
                                    // like HEVC — so AV1 must NOT be a swap target. If a stream has no AVC at all
                                    // (enhanced-only), this list is empty and the swap below simply doesn't fire — we leave
                                    // the stream untouched, matching TTV-AB's all-enhanced short-circuit.
                                    const decodableResolutionList = streamInfo.ResolutionList.filter((element) => videoCodecFamily(element.Codecs) === 'avc');
                                    // Fire when ANY enhanced variant (HEVC or AV1) is present and we have a decodable (AVC)
                                    // target. Adding av0 here fixes native-AV1 streams that previously never triggered a
                                    // swap and played AV1 straight into the ad-break black screen.
                                    if (decodableResolutionList.length > 0 && streamInfo.ResolutionList.some((element) => { const f = videoCodecFamily(element.Codecs); return f === 'hevc' || f === 'av1'; })) {
                                        // Replace OR append a STREAM-INF attribute (replace if present, append after a comma if absent).
                                        // Used below to copy AUDIO/VIDEO/SUBTITLES groups from the closest non-HEVC variant onto the
                                        // rewritten HEVC line, matching TTV-AB v6.7.5's parser fix.
                                        const replaceOrAppendStreamInfAttr = (line, key, value) => {
                                            if (typeof value !== 'string' || !value) return line;
                                            const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
                                            const next = key + '="' + escaped + '"';
                                            const pattern = new RegExp('(^|,)' + key + '=("[^"]*"|[^,]*)');
                                            return pattern.test(line) ? line.replace(pattern, '$1' + next) : line + ',' + next;
                                        };
                                        if (decodableResolutionList.length > 0) {
                                            for (let i = 0; i < lines.length - 1; i++) {
                                                if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
                                                    const resSettings = parseAttributes(lines[i].substring(lines[i].indexOf(':') + 1));
                                                    const codecsKey = 'CODECS';
                                                    const lineFamily = videoCodecFamily(resSettings[codecsKey]);
                                                    // MATTEO12SA: RESOLUTION is optional; without it the line is kept as is instead of
                                                    // throwing and failing the whole master playlist (xBandaku 68.5.30).
                                                    if ((lineFamily === 'hevc' || lineFamily === 'av1') && typeof resSettings['RESOLUTION'] === 'string') {
                                                        const oldResolution = resSettings['RESOLUTION'];
                                                        const [targetWidth, targetHeight] = oldResolution.split('x').map(Number);
                                                        const targetArea = targetWidth * targetHeight;
                                                        let newResolutionInfo = null;
                                                        let closestDiff = Infinity;
                                                        for (let j = 0; j < decodableResolutionList.length; j++) {
                                                            const candidate = decodableResolutionList[j];
                                                            const [streamWidth, streamHeight] = candidate.Resolution.split('x').map(Number);
                                                            const diff = Math.abs((streamWidth * streamHeight) - targetArea);
                                                            if (diff < closestDiff) {
                                                                closestDiff = diff;
                                                                newResolutionInfo = candidate;
                                                            }
                                                        }
                                                        if (!newResolutionInfo) continue;
                                                        vaftLog('ModifiedM3U8 swap ' + resSettings[codecsKey] + ' to ' + newResolutionInfo.Codecs + ' oldRes:' + oldResolution + ' newRes:' + newResolutionInfo.Resolution);
                                                        lines[i] = lines[i].replace(/CODECS="[^"]+"/, `CODECS="${newResolutionInfo.Codecs}"`);
                                                        // Copy media-group attributes from the closest non-HEVC variant so the
                                                        // rewritten line references audio/video/subtitle tracks the AVC backup
                                                        // actually carries. TTV-AB v6.7.5 parser fix.
                                                        lines[i] = replaceOrAppendStreamInfAttr(lines[i], 'AUDIO', newResolutionInfo.Audio);
                                                        lines[i] = replaceOrAppendStreamInfAttr(lines[i], 'VIDEO', newResolutionInfo.Video);
                                                        lines[i] = replaceOrAppendStreamInfAttr(lines[i], 'SUBTITLES', newResolutionInfo.Subtitles);
                                                        lines[i + 1] = newResolutionInfo.Url + ' '.repeat(i + 1);// The stream doesn't load unless each url line is unique
                                                    }
                                                }
                                            }
                                        }
                                        streamInfo.ModifiedM3U8 = lines.join('\n');
                                    }
                                }
                                streamInfo.LastSeenAt = Date.now();
                                // Note: do NOT set streamInfo.LastPlayerReload here. It was previously
                                // set unconditionally on new stream session creation, which caused the
                                // first end-of-break reload of every new channel to be blocked by
                                // cooldown — the cooldown check treated the session-creation timestamp
                                // as a recent reload, even though no reload had actually occurred.
                                resolve(new Response(replaceServerTimeInM3u8(streamInfo.IsUsingModifiedM3U8 ? streamInfo.ModifiedM3U8 : streamInfo.EncodingsM3U8, serverTime)));
                            } else {
                                resolve(response);
                            }
                        };
                        read().then(processAfter).catch(reject);
                    });
                } else if (path.includes('/channel/hls/')) {
                    // MATTEO12SA: a picture-by-picture master (Twitch's mini player) is never tracked, on purpose. Its variants
                    // are remembered so the untracked-playlist reload does not take them for a stream the engine lost.
                    return read().then(async function(response) {
                        if (response.status === 200) {
                            try {
                                if (PictureByPicturePlaylists.size > 50) PictureByPicturePlaylists.clear();
                                for (const line of (await response.clone().text()).split(/\r?\n/)) {
                                    if (line.startsWith('https://')) PictureByPicturePlaylists.add(line.trimEnd());
                                }
                            } catch {}
                        }
                        return response;
                    });
                }
            }
            return realFetch.apply(this, arguments);
        };
    }
    // MATTEO12SA 38.2.0: a playlist request of the engine (backup master, backup playlist, check of a kept master) is cut
    // after ms (8 s), its body included, and then answers 504, which every caller already treats as a failure. Upstream had no
    // limit: a request that hung held the player's playlist with it until the browser gave up, minutes later (ryanbr
    // 68.5.11, xBandaku, TTV-AB; shown by live-faults.cjs).
    async function fetchPlaylistWithin(realFetch, url, ms = 8000) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), ms);
        try {
            const response = await realFetch(url, { signal: controller.signal });
            const body = await response.text();
            // Internal reads only. The caller needs the decoded text, not a second encoded stream.
            return { status: response.status, body };
        } catch (err) {
            if (!err || err.name !== 'AbortError') throw err;
            vaftLog('[AD DEBUG] No answer in ' + (ms / 1000) + ' s, request given up: ' + String(url).split('?')[0]);
            return { status: 504, body: '', timedOut: true };// distinguish an abort from an HTTP 504
        } finally {
            clearTimeout(timer);
        }
    }
    // MATTEO12SA 38.2.0: the server time is read in the form the master has, whatever its address. Upstream chose the
    // form from the address (V2API): the real player's /api/v2/ serves #EXT-X-SESSION-DATA and /api/ #EXT-X-TWITCH-INFO
    // (both seen on 2 Dec 2026), but a master in the other form would have kept a stale time on every cached answer.
    // The two forms cannot be confused: the newer one writes SERVER-TIME", the older one SERVER-TIME=".
    function getServerTimeFromM3u8(encodingsM3u8) {
        const matches = encodingsM3u8.match(/#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="([^"]+)"/) || encodingsM3u8.match(/SERVER-TIME="([0-9.]+)"/);
        return matches && matches.length > 1 ? matches[1] : null;
    }
    function replaceServerTimeInM3u8(encodingsM3u8, newServerTime) {
        return newServerTime ? encodingsM3u8.replace(/(#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE=")[^"]+(")/, `$1${newServerTime}$2`)
            .replace(/(SERVER-TIME=")[0-9.]+"/, `SERVER-TIME="${newServerTime}"`) : encodingsM3u8;
    }
    // MATTEO12SA: client-side ad slots. On a live stream Twitch announces some ads with an
    // #EXT-X-DATERANGE line of CLASS "twitch-maf-ad" (ID first, then CLASS, PLANNED-DURATION and
    // X-TTV-MAF-AD-* attributes). The live video goes on, and the page answers the marker with an ad
    // played beside it: the stream shrinks into a corner next to the ad ("squeezeback"). Upstream
    // listed 'EXT-X-DATERANGE:CLASS="twitch-maf-ad"' as an ad signifier, which never matches because
    // ID comes first, and did nothing else with it. The line is now removed from every live media
    // playlist before it reaches the player, reading CLASS as an attribute so the order does not
    // matter; segments are untouched, so there is no backup switch and no quality change. Same
    // approach as GosuDRM/TTV-AB 28.0.0, Purple Adblock and rrro0orrr/TwitchAdSolutions.
    // Opt-out: localStorage 'matteo12sa_blockShrinkAds' = 'false'. Serialized into the worker.
    function removeClientAdSlotMarkers(textStr, streamInfo) {
        if (!RemoveClientAdSlotMarkers || !streamInfo || !textStr.includes('twitch-maf-ad')) {
            return textStr;
        }
        // Plain text tests on the attribute list: nothing here can throw on an odd value, and other DATERANGE
        // lines (session, stream source...) are left without being parsed.
        return textStr.replace(/^#EXT-X-DATERANGE:([^\r\n]*)(?:\r?\n|$)/gm, (line, attributeText) => {
            if (!/(?:^|,)CLASS="twitch-maf-ad"(?:,|$)/.test(attributeText)) {
                return line;
            }
            const slotId = ((/(?:^|,)ID="([^"]*)"/.exec(attributeText) || /(?:^|,)START-DATE="([^"]*)"/.exec(attributeText) || [])[1]) || '';
            if (!streamInfo.RemovedClientAdSlots.has(slotId)) {
                streamInfo.RemovedClientAdSlots.add(slotId);
                if (streamInfo.RemovedClientAdSlots.size > 50) {
                    streamInfo.RemovedClientAdSlots.delete(streamInfo.RemovedClientAdSlots.values().next().value);
                }
                const planned = Number((/(?:^|,)PLANNED-DURATION=([0-9.]+)/.exec(attributeText) || [])[1]);
                vaftLog('[AD DEBUG] Client-side ad slot marker removed (' + slotId + (Number.isFinite(planned) && planned > 0 ? ', planned ' + Math.round(planned) + 's' : '') + ') on ' + streamInfo.ChannelName);
                vaftLog('Pub en incrustation empêchée sur ' + streamInfo.ChannelName + ' (le stream garde sa taille)', 'ok');
            }
            return '';
        });
    }
    // MATTEO12SA: missed-ad alarm, playlist side. Every segment of a live playlist is titled "live" ("#EXTINF:2.000,live":
    // 999 out of 999 on 12 channels, measured on 30 Nov 2026), and the engine strips the others as ads (no ",live" in
    // the line, as in stripAdSegments), but only once a known ad marker is in the playlist. Segments that are not live
    // with no known marker are an ad the engine does not recognise (Twitch changed its marker): nothing is blocked, and
    // the page's missed-ad alarm writes the report, with the titles and the unknown DATERANGE classes needed to add the
    // new marker. Approach of Helli24/TwitchAdSolutions ("Possible missed ad"). At most once a minute per stream.
    // Serialized into the worker.
    function reportUnmarkedAdSegments(textStr, streamInfo) {
        // A normal playlist stops at this test.
        if (!/^#EXTINF:(?![^\r\n]*,live)/m.test(textStr) || Date.now() - (streamInfo.LastMissedAdAlarmAt || 0) < 60000) return;
        streamInfo.LastMissedAdAlarmAt = Date.now();
        const titles = new Set();
        for (const m of textStr.matchAll(/^#EXTINF:(?![^\r\n]*,live)[^,\r\n]*,?([^\r\n]*)$/gm)) {
            const title = m[1].trim();
            titles.add(title ? title.replace(/\|.*$/, '|…') : '(sans titre)');
        }
        const classes = new Set([...textStr.matchAll(/^#EXT-X-DATERANGE:[^\r\n]*?CLASS="([^"]+)"/gm)].map((m) => m[1])
            // MATTEO12SA 38.2.0: "timestamp" (the playlist's creation time, in every live playlist) by its exact name: the
            // list above matches parts of names, and a part this common could hide a new ad class from the report.
            .filter((c) => c !== 'timestamp' && !KnownNonAdSignifiers.some((s) => s && c.includes(s))));
        const clue = 'la playlist de ' + streamInfo.ChannelName + ' a des segments qui ne sont pas du direct, sans annonce de pub connue du script (titres : ' +
            [...titles].slice(0, 5).join(', ') + ' ; annonces inconnues : ' + ([...classes].join(', ') || 'aucune') + ')';
        vaftLog('[AD DEBUG] Missed-ad alarm: ' + clue);
        postMessage({ key: 'MissedAdAlarm', clue });
    }
    // MATTEO12SA: a backup playlist is numbered on its own: after each stitched midroll the page's playlist numbers the
    // stream ahead of a new token's (Purple B-054), so the same moment carries a lower #EXT-X-MEDIA-SEQUENCE in the
    // backup. The player keys segments by that number: it takes a lower-numbered backup as already played and appends
    // nothing until the backup numbers pass its own, so the image freezes 10 to 30 s at the start of the ad (Helli24
    // v68.8.0, xBandaku 68.5.45). 38.1.1: the offset comes from #EXT-X-TWITCH-LIVE-SEQUENCE, which numbers the live
    // stream alike on every token: each playlist gives MEDIA-SEQUENCE minus LIVE-SEQUENCE, the offset is the difference.
    // PROGRAM-DATE-TIME (38.1.0) is only the fallback: after stitched breaks the page dates a segment 0.07 to 1.6 s
    // earlier than the backups, so by date the backup's copy of the newest segment got the next number and the player
    // fetched the same 2 s again, audio ahead of video (Purple F-27, field logs of 31 Oct 2026). Serialized into the worker.
    function getBackupSequenceOffset(liveM3u8, backupM3u8) {
        const describe = (m3u8) => {
            const first = parseInt((m3u8.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1]);
            const liveSequence = parseInt((m3u8.match(/#EXT-X-TWITCH-LIVE-SEQUENCE:(\d+)/) || [])[1]);
            const segments = [];// per segment: live or ad, PROGRAM-DATE-TIME (ms) and duration (s)
            let time = NaN;
            for (const line of m3u8.split(/\r?\n/)) {
                if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
                    time = Date.parse(line.substring('#EXT-X-PROGRAM-DATE-TIME:'.length));
                } else if (line.startsWith('#EXTINF:')) {
                    segments.push({ live: line.includes(',live'), time: time, duration: parseFloat(line.substring('#EXTINF:'.length)) || 2 });
                    time = NaN;
                }
            }
            // LIVE-SEQUENCE is the live number of the first live segment (Purple B-060), so LIVE-SEQUENCE + index numbers
            // the segments only when the live segments open the playlist, unbroken: a midroll at the end of the playlist
            // is fine; ad segments first (a preroll, or a break's playlist) or only ad segments, and the tag numbers a
            // segment further down.
            const liveCount = segments.filter((s) => s.live).length;
            const liveNumbered = liveCount > 0 && segments.slice(0, liveCount).every((s) => s.live);
            const reference = segments.findLastIndex((s) => s.live && !isNaN(s.time));// newest dated live segment, for the fallback
            return { first: first, last: first + segments.length - 1, base: liveNumbered ? first - liveSequence : NaN, segments: segments, reference: reference };
        };
        const live = describe(liveM3u8);
        const backup = describe(backupM3u8);
        if (!isNaN(live.base) && !isNaN(backup.base)) {
            return { offset: live.base - backup.base, method: 'live-sequence', live: live, backup: backup };
        }
        // Fallback by date: the number the page's playlist gives the moment where the backup's newest live segment starts
        // (Purple F-23: rounded up, past a 0.05-segment tolerance).
        const ref = live.segments[live.reference];
        const own = backup.segments[backup.reference];
        if (isNaN(live.first) || isNaN(backup.first) || !ref || !own) {
            return { offset: 0, method: 'none', live: live, backup: backup };
        }
        const position = live.first + live.reference + (own.time - ref.time) / (ref.duration * 1000);
        return { offset: Math.ceil(position - (backup.first + backup.reference) - 0.05) || 0, method: 'dates', live: live, backup: backup };
    }
    // MATTEO12SA: renumbers a backup playlist by that offset (#EXT-X-MEDIA-SEQUENCE). Twitch's LIVE-SEQUENCE stays: it is
    // already the same on every token (38.1.0 shifted it too, Purple F-27). Segments that would get a number below 0 are
    // dropped, the newest one always kept; LIVE-SEQUENCE then moves by the segments dropped, and the discontinuity count
    // by the discontinuities dropped with them. Serialized into the worker.
    function shiftMediaSequence(m3u8, offset) {
        if (!offset) {
            return m3u8;
        }
        const first = parseInt((m3u8.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1]);
        if (isNaN(first)) {
            return m3u8;
        }
        let drop = 0;
        if (first + offset < 0) {
            drop = Math.min(-(first + offset), Math.max((m3u8.match(/#EXTINF/g) || []).length - 1, 0));
        }
        let droppedDiscontinuities = 0;
        if (drop > 0) {
            let remaining = drop;
            const kept = [];
            for (const line of m3u8.split('\n')) {
                const tag = line.trim();
                if (remaining > 0) {
                    if (tag.startsWith('#EXTINF') || tag.startsWith('#EXT-X-PROGRAM-DATE-TIME') || tag.startsWith('#EXT-X-BYTERANGE') || tag.startsWith('#EXT-X-PART:')) {
                        continue;
                    }
                    if (tag === '#EXT-X-DISCONTINUITY') {
                        droppedDiscontinuities++;
                        continue;
                    }
                    if (tag && !tag.startsWith('#')) {
                        remaining--;
                        continue;
                    }
                }
                kept.push(line);
            }
            m3u8 = kept.join('\n');
        }
        m3u8 = m3u8.replace(/#EXT-X-MEDIA-SEQUENCE:(\d+)/, (match, seq) => '#EXT-X-MEDIA-SEQUENCE:' + Math.max(parseInt(seq) + offset + drop, 0));
        if (drop > 0) {
            m3u8 = m3u8.replace(/#EXT-X-TWITCH-LIVE-SEQUENCE:(\d+)/, (match, seq) => '#EXT-X-TWITCH-LIVE-SEQUENCE:' + (parseInt(seq) + drop));
        }
        if (droppedDiscontinuities > 0) {
            m3u8 = /#EXT-X-DISCONTINUITY-SEQUENCE:\d+/.test(m3u8)
                ? m3u8.replace(/#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/, (match, seq) => '#EXT-X-DISCONTINUITY-SEQUENCE:' + (parseInt(seq) + droppedDiscontinuities))
                : m3u8.replace(/(#EXT-X-MEDIA-SEQUENCE:\d+)/, '$1\n#EXT-X-DISCONTINUITY-SEQUENCE:' + droppedDiscontinuities);
        }
        return m3u8;
    }
    // MATTEO12SA: a live media playlist that no parsed master registered goes to the player unfiltered (the engine never
    // saw its stream, or lost it). When it carries a known ad marker, the worker asks the page for a player reload with a
    // new token, which makes the player ask for the master again through the engine. The worker asks at most once per
    // 30 s; the page keeps the real limits (allowUntrackedReload), since a new worker starts with fresh state. VOD
    // playlists (ENDLIST or PLAYLIST-TYPE) and the variants of Twitch's mini player are left alone. Approach of
    // Helli24/TwitchAdSolutions v68.11.0, also in xBandaku 68.5.45. Serialized into the worker.
    function planUntrackedAdReload(url, textStr, now) {
        if (!UntrackedReload || !textStr.includes('#EXTINF') || textStr.includes('#EXT-X-ENDLIST') || textStr.includes('#EXT-X-PLAYLIST-TYPE:')) return false;
        if (PictureByPicturePlaylists.has(url) || !hasAdTags(textStr) || now - UntrackedAdReloadAskedAt < 30000) return false;
        UntrackedAdReloadAskedAt = now;
        return true;
    }
    function hasAdTags(textStr) {
        return AdSignifiers.some((s) => s && textStr.includes(s));
    }
    // MATTEO12SA 40.0.1: since December 2026 Twitch serves a VOD to a logged-in viewer like a live stream: the usher /vod/
    // master has one variant on *.playlist.ttvnw.net/v1/vod/, a window that moves (no ENDLIST, no PLAYLIST-TYPE), and the
    // ads are stitched in the live way (twitch-stitched-ad, segments titled "Amazon"; a viewer's capture, 15 Dec 2026).
    // Without an account a VOD is still one index-dvr.m3u8 whose ad the page asks for (see the VOD module). Taken for a live
    // stream the engine had lost, that playlist was reloaded for nothing, and the pre-roll played. It is served instead
    // with one run of content segments under their true numbers: the content after the last ad, else the content just
    // before the last ad block (the player waits at its end), else none yet (the player waits for the content). As in the
    // table engine, a cut on the first segment served counts in DISCONTINUITY-SEQUENCE and is not written, and the dropped time
    // is added to ELAPSED-SECS. Twitch's session lines and the last EXT-X-MAP of the dropped segments are kept. Returns
    // null when no segment is an ad (titled other than live, or untitled at a known ad address). Serialized into the worker.
    function stripVodAds(textStr) {
        const header = [];
        const entries = [];
        let tags = [];
        let mediaSequence = 0, discontinuitySequence = 0, inHeader = true;
        for (const raw of textStr.split('\n')) {
            const line = raw.trim();
            if (!line) continue;
            if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
                mediaSequence = parseInt(line.slice(22), 10) || 0;
            } else if (line.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) {
                discontinuitySequence = parseInt(line.slice(30), 10) || 0;
            } else if (inHeader && /^#(?:EXTM3U|EXT-X-(?:VERSION|TARGETDURATION|PLAYLIST-TYPE|INDEPENDENT-SEGMENTS|START|IVS-|TWITCH-(?!PREFETCH)))/.test(line)) {
                header.push(line);
            } else if (line[0] === '#') {
                inHeader = false;
                tags.push(line);
            } else {
                inHeader = false;
                const info = tags.findLast(tag => tag.startsWith('#EXTINF:'));
                const title = info && info.includes(',') ? info.slice(info.indexOf(',') + 1).trim() : '';
                entries.push({ tags, uri: line, seconds: info ? parseFloat(info.slice(8)) || 0 : 0,
                    ad: title ? !title.startsWith('live') : AdSegmentURLPatterns.some(pattern => line.includes(pattern)) });
                tags = [];
            }
        }
        if (!entries.some(entry => entry.ad)) return null;
        // The run served: [from, to).
        let last = entries.length - 1;
        while (!entries[last].ad) last--;
        let from = last + 1, to = entries.length;
        if (from === to) {
            to = last;
            while (to > 0 && entries[to - 1].ad) to--;
            from = to;
            while (from > 0 && !entries[from - 1].ad) from--;
        }
        const adLine = tag => tag.startsWith('#EXT-X-DATERANGE:') && /twitch-stitched-ad|twitch-ad-quartile/.test(tag);
        const stitched = entries.flatMap(entry => entry.tags).find(adLine);
        let cuts = discontinuitySequence;
        let dropped = 0;
        let map = null;
        const carried = [];
        for (const entry of entries.slice(0, from)) {
            dropped += entry.seconds;
            for (const tag of entry.tags) {
                if (tag === '#EXT-X-DISCONTINUITY') cuts++;
                else if (tag.startsWith('#EXT-X-MAP:')) map = tag;
                else if (tag.startsWith('#EXT-X-DATERANGE:') && !/twitch-stitched-ad|twitch-ad-quartile|twitch-stream-source|X-TV-TWITCH-AD-/.test(tag)) carried.push(tag);
            }
        }
        const lines = [];
        entries.slice(from, to).forEach((entry, i) => {
            let kept = entry.tags.filter(tag => !adLine(tag));
            if (i === 0) {
                if (kept.includes('#EXT-X-DISCONTINUITY')) {
                    cuts++;
                    kept = kept.filter(tag => tag !== '#EXT-X-DISCONTINUITY');
                }
                if (map && !kept.some(tag => tag.startsWith('#EXT-X-MAP:'))) kept.unshift(map);
                kept.unshift(...carried);
            }
            lines.push(...kept, entry.uri);
        });
        // Twitch's look-ahead only after the content served at the end, and not after a new ad's line.
        const lookAhead = to === entries.length && !tags.some(adLine);
        lines.push(...tags.filter(tag => !adLine(tag) && (lookAhead || !tag.startsWith('#EXT-X-TWITCH-PREFETCH:'))));
        // Twitch's live number in the header is the window's first segment's: gone with it (the first one served has its own).
        const head = header.filter(line => !(from > 0 || from === to) || !line.startsWith('#EXT-X-TWITCH-LIVE-SEQUENCE:')).map(line =>
            line.startsWith('#EXT-X-TWITCH-ELAPSED-SECS:') && Number.isFinite(parseFloat(line.slice(27))) ?
                '#EXT-X-TWITCH-ELAPSED-SECS:' + (parseFloat(line.slice(27)) + dropped).toFixed(3) : line);
        const at = head.findIndex(line => line.startsWith('#EXT-X-TARGETDURATION:')) + 1 || Math.min(1, head.length);
        head.splice(at, 0, '#EXT-X-MEDIA-SEQUENCE:' + (mediaSequence + from), ...(cuts > 0 ? ['#EXT-X-DISCONTINUITY-SEQUENCE:' + cuts] : []));
        return {
            text: head.concat(lines).join('\n') + '\n',
            adUrls: entries.filter(entry => entry.ad).map(entry => entry.uri),
            id: stitched?.match(/ID="([^"]*)"/)?.[1] || '',
            roll: stitched?.match(/X-TV-TWITCH-AD-ROLL-TYPE="([^"]*)"/)?.[1] || ''
        };
    }
    // MATTEO12SA: a playlist the engine does not track. The variants of a VOD master are remembered; a VOD playlist has its
    // stitched ads taken out (stripVodAds) and is never reloaded; a live one with ads asks for a player reload with a new
    // token (planUntrackedAdReload). Serialized into the worker.
    function untrackedPlaylist(url, textStr, now) {
        const path = url.split(/[?#]/, 1)[0];
        if (StripVodAds && path.startsWith('https://usher.ttvnw.net/vod/')) {
            if (VodPlaylists.size > 50) VodPlaylists.clear();
            for (const line of textStr.split('\n')) {
                if (line.startsWith('https://')) VodPlaylists.add(line.trim().split(/[?#]/, 1)[0]);
            }
            return textStr;
        }
        if (StripVodAds && (VodPlaylists.has(path) || path.includes('/v1/vod/'))) {
            const served = hasAdTags(textStr) ? stripVodAds(textStr) : null;
            if (!served) return textStr;
            AdSegmentCache.forEach((at, key, map) => { if (at < now - 120000) map.delete(key); });
            for (const adUrl of served.adUrls) AdSegmentCache.set(adUrl, now);
            const key = served.id || served.adUrls[0];
            if (!VodAdsLogged.has(key)) {
                if (VodAdsLogged.size > 50) VodAdsLogged.clear();
                VodAdsLogged.add(key);
                const roll = { PREROLL: 'pré-roll', MIDROLL: 'mid-roll', POSTROLL: 'post-roll' }[served.roll];
                vaftLog('Pub de VOD retirée' + (roll ? ' (' + roll + ')' : ''), 'info');
            }
            return served.text;
        }
        if (planUntrackedAdReload(url, textStr, now)) {
            vaftLog('[AD DEBUG] Untracked playlist carries ads — asking for a player reload so the stream is registered again');
            postMessage({ key: 'ReloadPlayer', kind: 'untracked-ads' });
        }
        return textStr;
    }
    function getMatchedAdSignifiers(textStr) {
        return AdSignifiers.filter((s) => textStr.includes(s));
    }
    // Remove ad segments from an m3u8 playlist and cache their URLs for replacement
    function stripAdSegments(textStr, stripAllSegments, streamInfo) {
        let hasStrippedAdSegments = false;
        let inCueOut = false;
        const liveSegments = [];
        const lines = textStr.split(/\r?\n/);
        const newAdUrl = 'https://twitch.tv';
        // Log ad tracking attribute names once per stream (helps identify new beacons)
        if (!streamInfo.HasLoggedAdAttributes) {
            const adAttrs = textStr.match(/X-TV-TWITCH-AD[A-Z-]*(?==")/g);
            if (adAttrs && adAttrs.length > 0) {
                streamInfo.HasLoggedAdAttributes = true;
                vaftLog('[AD DEBUG] Ad tracking attributes seen: ' + [...new Set(adAttrs)].join(', '));
            }
        }
        // Log potential ad markers that aren't in AdSignifiers (candidates for future inclusion)
        if (!streamInfo.HasLoggedUnknownSignifiers) {
            const candidates = new Set();
            let sm;
            const classRe = /EXT-X-DATERANGE:[^\n]*CLASS="(twitch-[^"]+)"/g;
            while ((sm = classRe.exec(textStr)) !== null) {
                candidates.add('EXT-X-DATERANGE:CLASS="' + sm[1] + '"');
            }
            const tagRe = /(SCTE35-[A-Z-]+|EXT-X-CUE-[A-Z-]+)/g;
            while ((sm = tagRe.exec(textStr)) !== null) {
                candidates.add(sm[1]);
            }
            // Substring check (not exact): a candidate is "known" if any AdSignifier
            // appears within it. This handles prefix signifiers like 'twitch-stitched'
            // covering 'EXT-X-DATERANGE:CLASS="twitch-stitched-ad"' etc.
            const unknown = [...candidates].filter(c =>
                !AdSignifiers.some(s => s && c.includes(s)) &&
                !KnownNonAdSignifiers.some(s => s && c.includes(s))
            );
            if (unknown.length > 0) {
                streamInfo.HasLoggedUnknownSignifiers = true;
                vaftLog('[AD DEBUG] Potential ad markers seen but not in AdSignifiers: ' + unknown.join(', ') + ' (candidates for future inclusion)');
            }
        }
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i];
            // Track SCTE-35 CUE-OUT/CUE-IN ad boundaries
            if (line.includes('EXT-X-CUE-OUT')) {
                if (!inCueOut) {
                    vaftLog('[AD DEBUG] SCTE-35 CUE-OUT — ad boundary entered');
                }
                inCueOut = true;
            } else if (line.includes('EXT-X-CUE-IN')) {
                if (inCueOut) {
                    vaftLog('[AD DEBUG] SCTE-35 CUE-IN — ad boundary exited');
                }
                inCueOut = false;
            }
            // Remove tracking urls which appear in the overlay UI
            lines[i] = line.replaceAll(TwitchAdUrlRewriteRegex, `$1${newAdUrl}$2`);
            const isLiveSegment = line.includes(',live');
            if (i < lines.length - 1 && line.startsWith('#EXTINF') && (!isLiveSegment || stripAllSegments || inCueOut)) {
                const segmentUrl = lines[i + 1];
                if (!AdSegmentCache.has(segmentUrl)) {
                    streamInfo.NumStrippedAdSegments++;
                }
                AdSegmentCache.set(segmentUrl, Date.now());
                hasStrippedAdSegments = true;
            } else if (i < lines.length - 1 && line.startsWith('#EXTINF') && AdSegmentURLPatterns.some((p) => lines[i + 1].includes(p))) {
                vaftLog('[AD DEBUG] Ad segment detected via URL pattern: ' + lines[i + 1]);
                AdSegmentCache.set(lines[i + 1], Date.now());
                hasStrippedAdSegments = true;
                streamInfo.NumStrippedAdSegments++;
            } else if (i < lines.length - 1 && line.startsWith('#EXTINF') && isLiveSegment) {
                liveSegments.push({ extinf: line, url: lines[i + 1] });
            } else if (line.startsWith('#EXT-X-PART:')) {
                // LL-HLS part: URI is inline as an attribute. Strip if it matches a known
                // ad URL (already in cache from a parallel EXTINF strip, or matches a URL pattern).
                // Without this, the player may use the parts path to fetch ad media via low-latency.
                const partUriMatch = line.match(UriAttributeRegex);
                const partUri = partUriMatch ? partUriMatch[1] : '';
                if (partUri && (AdSegmentCache.has(partUri) || AdSegmentURLPatterns.some((p) => partUri.includes(p)))) {
                    AdSegmentCache.set(partUri, Date.now());
                    lines[i] = '';
                    hasStrippedAdSegments = true;
                }
            } else if (line.startsWith('#EXT-X-TWITCH-PREFETCH:') || line.startsWith('#EXT-X-PRELOAD-HINT:')) {
                // LL-HLS prefetch/preload hints can point at upcoming ad segments before any
                // EXTINF line or ad signifier has materialized in the playlist. If we only
                // strip prefetch hints AFTER hasStrippedAdSegments is set, the first poll of
                // an ad break can leak a prefetch hint pointing at an ad URL — the player
                // then pre-fetches ad media via the LL-HLS path before our usual strip catches
                // up, producing an ad flash. Detect the ad URL here so hasStrippedAdSegments
                // flips on the first poll and the post-loop unconditional prefetch strip fires.
                // Ported from TTV-AB 52b41b4.
                // Format: '#EXT-X-TWITCH-PREFETCH:https://url/here.ts' (raw URL after the colon)
                //     or: '#EXT-X-PRELOAD-HINT:TYPE=PART,URI="url"' (URI attribute)
                let hintUrl = '';
                if (line.startsWith('#EXT-X-TWITCH-PREFETCH:')) {
                    hintUrl = line.substring('#EXT-X-TWITCH-PREFETCH:'.length).trim();
                } else {
                    const hintMatch = line.match(/URI="([^"]+)"/);
                    hintUrl = hintMatch ? hintMatch[1] : '';
                }
                if (hintUrl && (AdSegmentCache.has(hintUrl) || AdSegmentURLPatterns.some((p) => hintUrl.includes(p)))) {
                    AdSegmentCache.set(hintUrl, Date.now());
                    hasStrippedAdSegments = true;
                }
            }
        }
        // Moved out of the per-line loop: a per-line scan for any signifier is
        // semantically equivalent to a single full-text scan, since the check has
        // no line-level state — it just flips hasStrippedAdSegments = true on first
        // match. One scan instead of N_lines * N_signifiers scans (~100x fewer
        // includes() calls on a typical 100-line m3u8).
        if (!hasStrippedAdSegments && hasAdTags(textStr)) {
            hasStrippedAdSegments = true;
        }
        if (hasStrippedAdSegments) {
            for (let i = 0; i < lines.length; i++) {
                // No low latency during ads (otherwise it's possible for the player to prefetch and display ad segments)
                if (lines[i].startsWith('#EXT-X-TWITCH-PREFETCH:') || lines[i].startsWith('#EXT-X-PRELOAD-HINT:')) {
                    lines[i] = '';
                }
                // MATTEO12SA 38.2.0: the ad's own lines go too, the stitched-ad DATERANGE (with its verification beacons) and
                // its quartile lines: with them the player shows Twitch's ad message over the blank video (Purple F-20,
                // ryanbr 68.5.49). Read by class, ID first as Twitch writes them; detection reads the playlist as received.
                if (RemoveBlankedAdMarkers && lines[i].startsWith('#EXT-X-DATERANGE:') && /CLASS="(?:twitch-stitched-ad|twitch-ad-quartile)"/.test(lines[i])) {
                    lines[i] = '';
                }
            }
        } else {
            streamInfo.NumStrippedAdSegments = 0;
        }
        // Cache live segments for recovery (plus the MEDIA-SEQUENCE of the oldest cached segment,
        // so the player accepts injected recovery segments as the correct position in the stream)
        if (liveSegments.length > 0) {
            streamInfo.RecoverySegments = liveSegments.slice(-6);
            streamInfo.RecoverySegmentsAt = Date.now();// MATTEO12SA
            const seq = parseInt((textStr.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1]);
            if (!isNaN(seq)) {
                streamInfo.RecoveryStartSeq = seq + Math.max(0, liveSegments.length - streamInfo.RecoverySegments.length);
            }
        }
        // If all segments were stripped, try to prevent black screen via recovery content.
        // Prefer the full-playlist snapshot from a recent non-ad poll (mirrors TTV-AB
        // LastCleanNativeM3U8 approach) — gives the player 4-6 live segments worth of
        // content vs the thin per-segment recovery cache. Falls back to the per-segment
        // cache if the snapshot is stale or missing.
        if (hasStrippedAdSegments && liveSegments.length === 0) {
            streamInfo.ConsecutiveAllStrippedPolls = (streamInfo.ConsecutiveAllStrippedPolls || 0) + 1;
            streamInfo.TotalAllStrippedPolls = (streamInfo.TotalAllStrippedPolls || 0) + 1;
            if (!streamInfo.FreezeStartedAt) streamInfo.FreezeStartedAt = Date.now();
            // MATTEO12SA 38.4.0: while every backup type carries ads, nothing is replayed (same fix as
            // Helli24/TwitchAdSolutions 68.18.0, MIT licence, from its field logs). Once Twitch holds an ad, the window
            // grows by one ad segment a poll (captures of 2-3 Dec 2026), so the segments replayed after the ad ones landed
            // on new numbers at each poll and the player played the same seconds again, with sound, for up to 30 s. The
            // next live segment is the end of the ad: the picture holds, the ad segments get the blank video.
            if (NoReplayWhileAllAds && streamInfo.AllBackupsAdLaden) {
                if (!streamInfo.LoggedNoReplayThisBreak) {
                    streamInfo.LoggedNoReplayThisBreak = true;
                    vaftLog('[AD DEBUG] Not replaying recovery segments — every backup type carries ads, the picture holds until the live stream is back');
                }
                streamInfo.IsStrippingAdSegments = hasStrippedAdSegments;
                return lines.join('\n');
            }
            // Primary: fresh full-playlist snapshot (< 1.5s old, must not itself contain ad markers)
            const snapshotAge = streamInfo.LastCleanNativePlaylistAt ? (Date.now() - streamInfo.LastCleanNativePlaylistAt) : Infinity;
            // Post-ad re-entry guard (mirrors TTV-AB v9.1.3): on a consecutive break that re-enters
            // within the 8s post-ad reload window, the snapshot can straddle the end-of-break reload
            // boundary and replay stale content from the previous cycle. Skip it and fall through to
            // the per-segment recovery cache, which is rebuilt from the current break's polls.
            const recentReloadReentry = streamInfo.LastPlayerReload && (Date.now() - streamInfo.LastPlayerReload) < 8000;
            if (streamInfo.LastCleanNativeM3U8 && snapshotAge <= 1500 && !recentReloadReentry && !hasAdTags(streamInfo.LastCleanNativeM3U8)) {
                vaftLog('[AD DEBUG] All segments stripped — reusing last clean native playlist (' + snapshotAge + 'ms old)');
                streamInfo.IsStrippingAdSegments = hasStrippedAdSegments;
                return streamInfo.LastCleanNativeM3U8;
            }
            // Fallback: per-segment recovery cache (existing behavior)
            // MATTEO12SA: never replay old segments. Upstream kept the cache across breaks, so a break with no clean
            // source could replay segments cached hours earlier: the CDN refuses them (403) and the player stops with
            // Error #2000. Same approach as Helli24/TwitchAdSolutions v68.12.2 (cache emptied at break end, 30 s limit).
            const recoveryAgeMs = Date.now() - (streamInfo.RecoverySegmentsAt || 0);
            if (streamInfo.RecoverySegments && streamInfo.RecoverySegments.length > 0 && recoveryAgeMs > RecoverySegmentsMaxAgeMs) {
                vaftLog('[AD DEBUG] Recovery segments are ' + Math.round(recoveryAgeMs / 1000) + 's old — not replaying them');
                streamInfo.RecoverySegments = [];
                streamInfo.RecoveryStartSeq = undefined;
            }
            if (streamInfo.RecoverySegments && streamInfo.RecoverySegments.length > 0) {
                vaftLog('[AD DEBUG] All segments stripped — restoring ' + streamInfo.RecoverySegments.length + ' recovery segments');
                if (streamInfo.RecoveryStartSeq !== undefined) {
                    for (let j = 0; j < lines.length; j++) {
                        if (lines[j].startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
                            lines[j] = '#EXT-X-MEDIA-SEQUENCE:' + streamInfo.RecoveryStartSeq;
                            break;
                        }
                    }
                }
                for (let j = 0; j < streamInfo.RecoverySegments.length; j++) {
                    lines.push(streamInfo.RecoverySegments[j].extinf);
                    lines.push(streamInfo.RecoverySegments[j].url);
                }
            }
        } else if (liveSegments.length > 0) {
            // Reset freeze counter when live segments are available
            streamInfo.ConsecutiveAllStrippedPolls = 0;
        }
        streamInfo.IsStrippingAdSegments = hasStrippedAdSegments;
        const now = Date.now();
        // Throttle cache prune to once per 60s. The 120s TTL gives plenty of headroom
        // and scanning the full cache on every m3u8 poll adds up during heavy ad break
        // sequences (LL-HLS can poll multiple times per second). Ported from TTV-AB.
        if (!streamInfo.LastAdCachePruneAt || now - streamInfo.LastAdCachePruneAt > 60000) {
            streamInfo.LastAdCachePruneAt = now;
            AdSegmentCache.forEach((value, key, map) => {
                if (value < now - 120000) {
                    map.delete(key);
                }
            });
            // Bound the cache to prevent unbounded growth on long sessions. Each entry is
            // a URL string + Date.now() timestamp (~200-300 bytes); over a multi-hour session
            // with frequent ad breaks, the Map can reach MB-scale. When size > 1000, evict
            // the oldest 200 entries (Map iteration order is insertion order, so FIFO).
            // Old ad URLs are unlikely to be requested again; if they are, they'll be
            // re-cached via the strip path normally.
            if (AdSegmentCache.size > 1000) {
                let evicted = 0;
                for (const url of AdSegmentCache.keys()) {
                    AdSegmentCache.delete(url);
                    if (++evicted >= 200) break;
                }
                if (!streamInfo.LoggedAdCacheSize1k) {
                    streamInfo.LoggedAdCacheSize1k = true;
                    vaftLog('[AD DEBUG] AdSegmentCache exceeded 1000 entries — evicted oldest ' + evicted + ' (now ' + AdSegmentCache.size + ')');
                }
            }
        }
        return lines.join('\n');
    }
    // MATTEO12SA 38.4.0: the address of every segment listed with another title than "live" (an ad's: "Amazon|...",
    // "DCM|..."). Serialized into the worker.
    function listedAdSegmentUrls(textStr) {
        const lines = textStr.split(/\r?\n/);
        const urls = [];
        for (let i = 0; i < lines.length - 1; i++) {
            if (!lines[i].startsWith('#EXTINF') || lines[i].includes(',live')) continue;
            const url = lines[i + 1].trim();
            if (url && !url.startsWith('#')) urls.push(url);
        }
        return urls;
    }
    // MATTEO12SA 38.4.0 (ryanbr/TwitchAdSolutions 68.5.76, MIT licence): Twitch's own word that the stitched ads of a
    // break are over. After the last ad it switches the stream source back to live (a twitch-stream-source DATERANGE,
    // X-TV-TWITCH-STREAM-SOURCE="live", starting where the ad ends), but keeps the finished ads at the head of the playlist
    // for about 32 s (16 polls) while the live stream piles up behind them, then drops them at once (captures of 2-3 Dec
    // 2026). The ads are over when such a mark starts after the last ad does (a later ad overrides it) and at least
    // minTrailingLive live segments end the playlist, so a player given it starts in the live stream. Serialized into
    // the worker.
    function getLiveMarkerAdOver(textStr, minTrailingLive) {
        const lines = textStr.split(/\r?\n/);
        let lastAdStart = 0;
        let liveMarked = false;
        const startOf = line => Date.parse((line.match(/START-DATE="([^"]+)"/) || [])[1]);
        for (const line of lines) {
            if (line.startsWith('#EXT-X-DATERANGE') && line.includes('CLASS="twitch-stitched-ad"')) {
                const at = startOf(line);
                if (Number.isFinite(at)) lastAdStart = Math.max(lastAdStart, at);
            }
        }
        for (const line of lines) {
            if (lastAdStart > 0 && line.startsWith('#EXT-X-DATERANGE') && line.includes('CLASS="twitch-stream-source"') && line.includes('STREAM-SOURCE="live"') && startOf(line) > lastAdStart) {
                liveMarked = true;
            }
        }
        let trailingLive = 0;
        if (liveMarked) {
            for (let i = lines.length - 1; i >= 0; i--) {
                if (!lines[i].startsWith('#EXTINF')) continue;
                if (!lines[i].includes(',live')) break;
                trailingLive++;
            }
        }
        return { over: liveMarked && trailingLive >= minTrailingLive, trailingLive };
    }
    // MATTEO12SA 38.4.0 (ryanbr/TwitchAdSolutions 68.5.79 and 68.5.81, MIT licence): what Twitch does about 32 s after its
    // live mark, done at once. Every segment before the live ones that end the playlist goes; MEDIA-SEQUENCE rises by their
    // number, so each segment kept keeps its number (ryanbr checked it against Twitch's own drop on every capture), and
    // EXT-X-TWITCH-ELAPSED-SECS by their length; the ad's own lines and EXT-X-START go, the live mark stays. null when there
    // is nothing to take out or fewer than minLive live segments end the playlist. Serialized into the worker.
    function earlyReleasePlaylist(textStr, minLive) {
        if (typeof textStr !== 'string' || !textStr.includes('#EXTINF')) return null;
        const lines = textStr.split(/\r?\n/);
        // Each segment with the line its block starts on (its date or discontinuity line, else its EXTINF).
        const segs = [];
        let blockStart = -1;
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME') || (line.startsWith('#EXT-X-DISCONTINUITY') && !line.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE'))) {
                if (blockStart === -1) blockStart = i;
            } else if (line.startsWith('#EXTINF')) {
                segs.push({ start: blockStart === -1 ? i : blockStart, live: line.includes(',live'), secs: parseFloat(line.slice(8)) || 0 });
                blockStart = -1;
            }
        }
        let firstTrailingLive = segs.length;
        while (firstTrailingLive > 0 && segs[firstTrailingLive - 1].live) firstTrailingLive--;
        const trailingLive = segs.length - firstTrailingLive;
        if (firstTrailingLive === 0 || trailingLive < minLive) return null;
        const seqMatch = textStr.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/);
        if (!seqMatch) return null;
        const dropped = firstTrailingLive;
        let droppedSecs = 0;
        for (let k = 0; k < dropped; k++) droppedSecs += segs[k].secs;
        const keepFrom = segs[firstTrailingLive].start;
        const firstSegmentLine = segs[0].start;
        const out = [];
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (i < firstSegmentLine) {
                if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) { out.push('#EXT-X-MEDIA-SEQUENCE:' + (Number(seqMatch[1]) + dropped)); continue; }
                if (line.startsWith('#EXT-X-TWITCH-ELAPSED-SECS:')) {
                    const elapsed = parseFloat(line.slice('#EXT-X-TWITCH-ELAPSED-SECS:'.length));
                    out.push(Number.isFinite(elapsed) ? '#EXT-X-TWITCH-ELAPSED-SECS:' + Number((elapsed + droppedSecs).toFixed(3)) : line);
                    continue;
                }
                if (line.startsWith('#EXT-X-START:')) continue;
                if (line.startsWith('#EXT-X-DATERANGE') && /CLASS="twitch-(?:stitched-ad|ad-quartile|maf-ad)"/.test(line)) continue;
                if (line.startsWith('#EXT-X-DATERANGE') && line.includes('CLASS="twitch-stream-source"') && !line.includes('STREAM-SOURCE="live"')) continue;
                out.push(line);
            } else if (i < keepFrom) {
                if (line.startsWith('#EXT-X-DATERANGE') && line.includes('STREAM-SOURCE="live"')) out.push(line);
            } else {
                if (line.startsWith('#EXT-X-DISCONTINUITY') || line.startsWith('#EXT-X-TWITCH-LIVE-SEQUENCE')) continue;
                out.push(line);
            }
        }
        return { text: out.join('\n'), dropped, trailingLive, fromSeq: Number(seqMatch[1]), toSeq: Number(seqMatch[1]) + dropped };
    }
    // MATTEO12SA 38.4.0: the release above for a playlist given to the player during a break, from Twitch's live mark on.
    // A source ('main' for the live playlist, else a backup type) released once stays released for the break, even on a
    // poll where the mark has left first. The segments taken out go into the ad cache (blank video, should the player ask
    // for one); the page is told when the live playlist is first released (see jumpPastHole). Serialized into the worker.
    function applyEarlyAdRelease(textStr, streamInfo, source) {
        if (!streamInfo.EarlyReleasedSources.has(source) && !getLiveMarkerAdOver(textStr, 2).over) return textStr;
        const released = earlyReleasePlaylist(textStr, 2);
        if (!released) return textStr;
        const heldAt = Date.now();
        for (const url of listedAdSegmentUrls(textStr)) AdSegmentCache.set(url, heldAt);
        if (!streamInfo.EarlyReleasedSources.has(source)) {
            streamInfo.EarlyReleasedSources.add(source);
            vaftLog('[AD DEBUG] Early release: dropped ' + released.dropped + ' finished segment(s) from the ' + (source === 'main' ? 'live' : source + ' backup') + ' playlist, ' + released.trailingLive + ' live segment(s) now first; MEDIA-SEQUENCE ' + released.fromSeq + ' -> ' + released.toSeq);
            if (source === 'main') postMessage({ key: 'EarlyAdRelease' });
        }
        return released.text;
    }
    // Find the closest matching stream URL for a given resolution from a master m3u8
    // Video codec family from an m3u8 CODECS attribute. Returns 'unknown' for a missing or
    // unrecognised attribute rather than throwing — a variant without CODECS used to blow up
    // the raw .startsWith() checks below and hang the master-playlist fetch. Ported from
    // testing v674. Serialized into the worker blob — must not reference outer-scope variables.
    function videoCodecFamily(codecs) {
        if (!codecs) return 'unknown';
        // Scan every comma-separated entry rather than assuming the video codec is listed
        // first — an audio-first CODECS value would otherwise silently classify 'unknown'.
        const parts = String(codecs).toLowerCase().split(',');
        for (let i = 0; i < parts.length; i++) {
            const c = parts[i].trim();
            if (c.startsWith('avc')) return 'avc';
            if (c.startsWith('hev') || c.startsWith('hvc')) return 'hevc';
            if (c.startsWith('av0')) return 'av1';
        }
        return 'unknown';
    }
    function getStreamUrlForResolution(encodingsM3u8, resolutionInfo) {
        const encodingsLines = encodingsM3u8.split(/\r?\n/);
        const [targetWidth, targetHeight] = resolutionInfo.Resolution.split('x').map(Number);
        let matchedResolutionUrl = null;
        let matchedFrameRate = false;
        let closestResolutionUrl = null;
        let closestResolutionDifference = Infinity;
        for (let i = 0; i < encodingsLines.length - 1; i++) {
            // Accept v2 API variant URLs which are raw CDN URLs without '.m3u8' in the path.
            // v1 API: next line is '...index-<resolution>.m3u8?...'
            // v2 API: next line is a raw CDN URL like 'https://video-edge-...net/v1/.../chunked/...'
            // without '.m3u8'. Matching only on '.m3u8' would skip v2 variants entirely,
            // causing getStreamUrlForResolution to return null and backup selection to fail.
            const nextLine = encodingsLines[i + 1]?.trim();
            if (encodingsLines[i].startsWith('#EXT-X-STREAM-INF') && nextLine && !nextLine.startsWith('#') && (nextLine.includes('.m3u8') || nextLine.includes('://'))) {
                const attributes = parseAttributes(encodingsLines[i]);
                const resolution = attributes['RESOLUTION'];
                const frameRate = attributes['FRAME-RATE'];
                if (resolution) {
                    if (resolution == resolutionInfo.Resolution && (!matchedResolutionUrl || (!matchedFrameRate && frameRate == resolutionInfo.FrameRate))) {
                        matchedResolutionUrl = encodingsLines[i + 1];
                        matchedFrameRate = frameRate == resolutionInfo.FrameRate;
                        if (matchedFrameRate) {
                            return matchedResolutionUrl;
                        }
                    }
                    const [width, height] = resolution.split('x').map(Number);
                    const difference = Math.abs((width * height) - (targetWidth * targetHeight));
                    if (difference < closestResolutionDifference) {
                        closestResolutionUrl = encodingsLines[i + 1];
                        closestResolutionDifference = difference;
                    }
                }
            }
        }
        return closestResolutionUrl;
    }
    function rememberCleanPlaylist(streamInfo, textStr) {
        reportUnmarkedAdSegments(textStr, streamInfo);
        streamInfo.LiveMarkerCleanPolls = 0;
        // A recent native snapshot can keep the player moving if a later list is entirely stripped.
        if (textStr.includes('#EXTINF')) {
            streamInfo.LastCleanNativeM3U8 = textStr;
            streamInfo.LastCleanNativePlaylistAt = Date.now();
        }
    }
    function sendPlaylistState(streamInfo) {
        postMessage({
            key: 'UpdateAdBlockBanner',
            isMidroll: streamInfo.IsMidroll,
            hasAds: streamInfo.IsShowingAd,
            isStrippingAdSegments: streamInfo.IsStrippingAdSegments,
            numStrippedAdSegments: streamInfo.NumStrippedAdSegments,
            activeBackupPlayerType: streamInfo.ActiveBackupPlayerType,
            allBackupsAdLaden: streamInfo.AllBackupsAdLaden// MATTEO12SA: no loading-circle reload then (false outside a break)
        });
    }
    // Compatibility path for unnumbered streams and the explicit liveTable opt-out.
    async function processM3U8(url, textStr, realFetch, streamInfo, rawAdTags) {
        if (!rawAdTags && !streamInfo.IsShowingAd) rememberCleanPlaylist(streamInfo, textStr);
        let haveAdTags = rawAdTags;
        // MATTEO12SA 38.4.0 (ryanbr/TwitchAdSolutions 68.5.76, MIT licence): once Twitch marks the stream live again after
        // the last ad and live segments follow the finished ads it keeps at the head of the playlist, the ad lines left are
        // leftovers: the poll counts as clean, and the usual three clean polls end the break about 6 s after the ad instead
        // of 34 to 36 s (measured on two real captures, 7 Dec 2026). Checked in and out of a break, so the leftovers do not
        // open a new break once this one is over; a new ad starts after the mark, which then no longer counts. Without the
        // release below, 4 live segments are asked, as ryanbr does.
        if (rawAdTags && LiveMarkerBreakEnd && SimulatedAdsDepth === 0) {
            const adOver = getLiveMarkerAdOver(textStr, EarlyAdRelease ? 2 : 4);
            if (adOver.over) {
                haveAdTags = false;
                // The finished ads may still reach the player (in this playlist, or the next ones if it is not released):
                // they get the blank video.
                const heldAt = Date.now();
                for (const adUrl of listedAdSegmentUrls(textStr)) AdSegmentCache.set(adUrl, heldAt);
                streamInfo.LiveMarkerCleanPolls++;
                if (streamInfo.LiveMarkerCleanPolls === 1) {
                    vaftLog('[AD DEBUG] Playlist marked live after the last ad, ' + adOver.trailingLive + ' live segment(s) behind the finished ads — counted as clean (LiveMarkerBreakEnd)');
                }
            }
        }
        // The playlist still lists ads, but counts clean on Twitch's live mark (above).
        const liveMarkClean = rawAdTags && !haveAdTags;
        if (!liveMarkClean) streamInfo.LiveMarkerCleanPolls = 0;
        // MATTEO12SA 38.5.0: outside a break, the backups are opened ahead, never read (paced inside, not awaited).
        if (!haveAdTags && !streamInfo.IsShowingAd) keepBackupsReady(streamInfo, realFetch);
        // MATTEO12SA 38.4.0 (ryanbr 68.5.80, MIT licence): outside a break, the finished ads Twitch still lists before its
        // live mark (counted clean above) are taken out too, while it keeps them (about 15 polls after a break): given raw,
        // the numbering would go back under the player, which goes on without a reload, and with no break seen before them
        // the player would get them (blank video). Once started it goes on even on a poll where the mark has left first;
        // ends when there is nothing left to take out, or at the next break.
        const leftoverAds = EarlyAdRelease && liveMarkClean;
        if ((streamInfo.EarlyReleaseCarryOver || leftoverAds) && !haveAdTags && !streamInfo.IsShowingAd) {
            const carried = earlyReleasePlaylist(textStr, 1);
            if (carried && !streamInfo.EarlyReleaseCarryOver) {
                vaftLog('[AD DEBUG] Live playlist given without the ' + carried.dropped + ' finished segment(s) Twitch still lists before its live mark, until it drops them; MEDIA-SEQUENCE ' + carried.fromSeq + ' -> ' + carried.toSeq);
            }
            streamInfo.EarlyReleaseCarryOver = !!carried;
            if (carried) textStr = carried.text;
        }
        if (haveAdTags) {
            // Bounce-tolerant reset: keep PendingAdEndAt alive across short flips back to ad-marked
            // so the slow-path max-wait gate can still fire when bouncing markers prevent
            // CleanPlaylistCount from reaching threshold. Mirrors TTV-AB v6.6.7 #1.
            const adEndStalenessMs = 12000;
            if (streamInfo.PendingAdEndAt && (Date.now() - streamInfo.PendingAdEndAt) < adEndStalenessMs) {
                streamInfo.AdEndBounceCount = (streamInfo.AdEndBounceCount || 0) + 1;
            } else {
                streamInfo.PendingAdEndAt = 0;
                streamInfo.AdEndBounceCount = 0;
            }
            // The compatibility search owns its cache once a break starts, even if a late
            // warm-up answer arrives after the break has already ended.
            streamInfo.BackupOpening.clear();
            streamInfo.CleanPlaylistCount = 0;
            streamInfo.IsMidroll = textStr.includes('"MIDROLL"') || textStr.includes('"midroll"');
            if (!streamInfo.IsShowingAd) {
                streamInfo.IsShowingAd = true;
                streamInfo.AdBreakStartedAt = Date.now();
                streamInfo.BlankSegmentsAtBreakStart = BlankSegmentsServed;// MATTEO12SA 38.3.0
                const podLengthMatch = textStr.match(/X-TV-TWITCH-AD-POD-LENGTH="(\d+)"/);
                const podLength = podLengthMatch ? parseInt(podLengthMatch[1], 10) : 1;
                // Reset early-reload state for new ad break; allow up to one early reload per ad in pod
                streamInfo.PodLength = podLength;
                streamInfo.EarlyReloadTriggered = false;
                streamInfo.EarlyReloadCount = 0;
                streamInfo.EarlyReloadAtPoll = 0;
                // Track high-confidence ad markers to distinguish real ads from false-positive signifier matches
                streamInfo.HasConfirmedAdAttrs = textStr.includes('X-TV-TWITCH-AD-AD-SESSION-ID') || textStr.includes('X-TV-TWITCH-AD-RADS-TOKEN');
                streamInfo.CycleRescuedThisBreak = false;
                streamInfo.LastCommittedBackupPlayerType = null;
                streamInfo.OneBackupCarriedBreak = true;// MATTEO12SA 38.3.0
                streamInfo.FreezeStartedAt = 0;
                streamInfo.AllBackupsAdLaden = false;// MATTEO12SA: a search still running from the previous break must not carry it over
                streamInfo.EarlyReleasedSources.clear();// MATTEO12SA 38.4.0
                streamInfo.EarlyReleaseCarryOver = false;
                streamInfo.LoggedNoReplayThisBreak = false;
                vaftLog('[AD DEBUG] Ad detected — type: ' + (streamInfo.IsMidroll ? 'midroll' : 'preroll') + ', channel: ' + streamInfo.ChannelName + ', pod: ' + podLength + ' ad(s) (~' + (podLength * 30) + 's expected), signifiers: ' + getMatchedAdSignifiers(textStr).join(', '));
                vaftLog('Pub détectée sur ' + streamInfo.ChannelName + (streamInfo.IsMidroll ? ' (mid-roll)' : ' (pré-roll)'), 'info');
                postMessage({
                    key: 'UpdateAdBlockBanner',
                    isMidroll: streamInfo.IsMidroll,
                    hasAds: streamInfo.IsShowingAd,
                    isStrippingAdSegments: false
                });
            }
            // MATTEO12SA 39.2.1: only fetch video requested by the player. A discarded
            // pre-roll read could hit the network before its URL was in AdSegmentCache.
            const currentResolution = streamInfo.Urls[url];
            if (!currentResolution) {
                vaftLog('Ads will leak due to missing resolution info for ' + url);
                return stripAdSegments(textStr, false, streamInfo);
            }
            // AV1 parity: v68.5.0 added AV1 ('av0*') to the ModifiedM3U8 build on the master
            // side, but this media-playlist trigger still only matched hev/hvc — so a
            // native-AV1 stream built the AVC swap and then never reloaded onto it, playing
            // AV1 straight into the strip path. Ported from testing v674.
            const currentCodecFamily = videoCodecFamily(currentResolution.Codecs);
            const isEnhanced = currentCodecFamily === 'hevc' || currentCodecFamily === 'av1';
            // Post-ad reload-loop guard: at end of break, IsUsingModifiedM3U8 is reset to false.
            // If post-ad continuation markers arrive within ~8s, the next ad-detect fires the
            // HEVC reload AGAIN because the !IsUsingModifiedM3U8 condition is satisfied — causing
            // a redundant player teardown/rebuild cycle ~seconds after the previous reload
            // already settled. Skip the reload if we just reloaded recently; the backup-stream
            // path will handle this break instead.
            const postAdReentryGuardMs = 8000;
            const recentlyReloaded = streamInfo.LastPlayerReload && (Date.now() - streamInfo.LastPlayerReload) < postAdReentryGuardMs;
            if (isEnhanced && streamInfo.ModifiedM3U8 && !streamInfo.IsUsingModifiedM3U8 && !recentlyReloaded) {
                streamInfo.IsUsingModifiedM3U8 = true;
                streamInfo.LastPlayerReload = Date.now();
                postMessage({
                    key: 'ReloadPlayer'
                });
            }
            // MATTEO12SA 38.1.1: upstream's "CSAI fast path", "sticky CSAI path" and its escape hatch are removed: they only
            // ran with twitchAdSolutions_backupSwapFirst = false. Every break takes the backup search below.
            const backupSearchStart = Date.now();
            let backupColdTokenFetches = 0;// diag: cold-cache token round-trips this backup search (0 = warm — encodings cache hit)
            let backupPlayerType = null;
            let backupM3u8 = null;
            let committedHasAds = false;
            const startIndex = 0;// MATTEO12SA: was PlayerReloadMinimalRequestsPlayerIndex (2) right after a reload, see below
            let isDoingMinimalRequests = false;
            if (streamInfo.LastPlayerReload > Date.now() - PlayerReloadMinimalRequestsTime) {
                // When doing player reload there are a lot of requests which causes the backup stream to load in slow. Briefly prefer using a single version to prevent long delays
                isDoingMinimalRequests = true;
            }
            // Try pinned backup player type first if available
            // When PreferLowQualityBackup is enabled, append 'autoplay' (360p) as a last-resort
            // fallback — mirrors pixeltris's original behavior. Source backups are tried first;
            // autoplay only kicks in when they're all ad-laden. Keeps Source quality when
            // available while guaranteeing a clean backup for heavy SSAI breaks.
            const playerTypesToTry = PreferLowQualityBackup ? [...BackupPlayerTypes, 'autoplay'] : [...BackupPlayerTypes];
            if (streamInfo.PinnedBackupPlayerType) {
                const pinnedIndex = playerTypesToTry.indexOf(streamInfo.PinnedBackupPlayerType);
                if (pinnedIndex > 0) {
                    playerTypesToTry.splice(pinnedIndex, 1);
                    playerTypesToTry.unshift(streamInfo.PinnedBackupPlayerType);
                }
            }
            // FastAutoplayFirstTry: when the immediately prior break committed autoplay (360p,
            // PreferLowQualityBackup) because all 4 Source types were contaminated, this
            // channel is currently SSAI-uniform — Source-tier probes are wasted ~1.5s of
            // buffering. Try autoplay first instead. If autoplay is contaminated this time,
            // iteration falls through to the rest of playerTypesToTry as normal. If a
            // Source-tier type wins (channel recovered), the "Source committed" branch
            // below resets LastBreakAllSourceAdLaden so the next break does normal iteration.
            // Default on as of v67.1.0. Opt-out via twitchAdSolutions_fastAutoplayFirstTry=false.
            //
            // Periodic re-probe: every Nth consecutive fast-autoplay win, force a full
            // Source-tier probe to catch channel recovery (e.g., Twitch reverses universal
            // CSAI delivery). Without this, once a channel hits fast-autoplay it stays on
            // 360p for the entire session — Source-tier is never re-tested so we'd miss
            // a Source-clean break. Costs ~1.5-2s of probe-loop once every N breaks; N=5
            // means ~25-50min between re-probes at typical break density.
            // MATTEO12SA 38.5.0: not with FullQualityFirst, which never asks the 360p before full quality (see below).
            if (FastAutoplayFirstTry && !FullQualityFirst && streamInfo.LastBreakAllSourceAdLaden && PreferLowQualityBackup) {
                const FastAutoplayReprobeInterval = 5;
                const consecutive = streamInfo.FastAutoplayConsecutive || 0;
                if (consecutive >= FastAutoplayReprobeInterval) {
                    // Re-probe: skip the autoplay reorder this break — let Source-tier be
                    // tested. Reset counter; if Source-tier still all ad-laden, the autoplay
                    // commit path below will set LastBreakAllSourceAdLaden=true again and the
                    // cycle resumes. If Source-tier wins, LastBreakAllSourceAdLaden clears.
                    streamInfo.FastAutoplayConsecutive = 0;
                    if (!streamInfo.LoggedFastAutoplayReprobeThisBreak) {
                        streamInfo.LoggedFastAutoplayReprobeThisBreak = true;
                        vaftLog('[AD DEBUG] Fast-autoplay re-probe — testing Source-tier after ' + consecutive + ' consecutive fast-autoplay breaks (channel-recovery check)');
                    }
                } else {
                    const autoplayIdx = playerTypesToTry.indexOf('autoplay');
                    if (autoplayIdx > 0) {
                        playerTypesToTry.splice(autoplayIdx, 1);
                        playerTypesToTry.unshift('autoplay');
                        if (!streamInfo.LoggedFastAutoplayThisBreak) {
                            streamInfo.LoggedFastAutoplayThisBreak = true;
                            vaftLog('[AD DEBUG] Fast-autoplay first-try — prior break exhausted Source-tier; probing autoplay first');
                        }
                    }
                }
            }
            // Real-time contamination reorder: on poll 2+ of a break, move types that were
            // already logged as ad-laden earlier in the same break to the end of iteration.
            // Lets untried/clean types (typically autoplay on SSAI-heavy channels like warn)
            // get tried first instead of re-checking types we already know are contaminated.
            // LoggedBackupAdsByType is populated below at the "also has ads" log site and
            // cleared at end-of-break, so this is per-break adaptive.
            // MATTEO12SA 38.5.0 (FullQualityFirst): autoplay, clean but 360p, went first on every poll once the Source types
            // had shown ads, so they were never read again during the break and the player stayed at 360p to its end. It now
            // stays behind them: each poll reads the full-quality types first (their kept sessions, see KeepBackupSessions)
            // and the player leaves 360p on the first poll one of them is clean.
            if (streamInfo.LoggedBackupAdsByType && streamInfo.LoggedBackupAdsByType.size > 0) {
                const clean = [];
                const contam = [];
                for (const t of playerTypesToTry) {
                    if (streamInfo.LoggedBackupAdsByType.has(t) || (FullQualityFirst && t === 'autoplay')) contam.push(t);
                    else clean.push(t);
                }
                if (contam.length > 0 && clean.length > 0) {
                    playerTypesToTry.length = 0;
                    playerTypesToTry.push(...clean, ...contam);
                    if (!streamInfo.LoggedContamReorderThisBreak) {
                        streamInfo.LoggedContamReorderThisBreak = true;
                        vaftLog('[AD DEBUG] Contamination-aware reorder — trying [' + clean.join(', ') + '] before known-contaminated [' + contam.join(', ') + ']');
                    }
                }
            }
            // MATTEO12SA: right after a reload only one type is probed, and it is committed even with ads. Upstream started
            // that probe at a fixed index 2 (once 'autoplay', now 'mobile_web') after the reorders above, so it skipped the
            // pinned type and committed, then pinned, whatever sat third. The probe now starts at the head of the final
            // order, with the type already serving this break first. Same fix as xBandaku 68.5.44 and rrro0orrr 68.5.48.
            if (isDoingMinimalRequests && streamInfo.ActiveBackupPlayerType) {
                const activeIndex = playerTypesToTry.indexOf(streamInfo.ActiveBackupPlayerType);
                if (activeIndex > 0) {
                    playerTypesToTry.splice(activeIndex, 1);
                    playerTypesToTry.unshift(streamInfo.ActiveBackupPlayerType);
                }
            }
            // MATTEO12SA: when no type is clean, the last resort is chosen after the loop: the active type if it was
            // probed (switching between ad-laden types renumbers the stream for nothing), else the last ad-laden type.
            // Each is a { type, m3u8 } pair, so an active type changed by another poll meanwhile cannot mix them up.
            let lastResort = null;
            let activeResort = null;
            for (let playerTypeIndex = startIndex; !backupM3u8 && playerTypeIndex < playerTypesToTry.length; playerTypeIndex++) {
                const playerType = playerTypesToTry[playerTypeIndex];
                const realPlayerType = playerType.replace('-CACHED', '');
                const failedAt = streamInfo.FailedBackupPlayerTypes.get(realPlayerType);
                // 5s (was 15s): in the CSAI-flip world a contaminated backup type can
                // recover within seconds; the 15s lockout kept us off a now-clean type far
                // too long (TTV-AB/GosuDRM v8.0.0 "reduced ad-induced stalling"). Tradeoff:
                // ~3x more retry fetches — watched via the cold/warm token-fetch log (#228).
                if (failedAt && (Date.now() - failedAt) < 5000) {
                    continue;
                }
                const isFullyCachedPlayerType = playerType != realPlayerType;
                for (let i = 0; i < 2; i++) {
                    // This caches the m3u8 if it doesn't have ads. If the already existing cache has ads it fetches a new version (second loop)
                    let isFreshM3u8 = false;
                    let encodingsM3u8 = streamInfo.BackupEncodingsM3U8Cache[playerType];
                    if (!encodingsM3u8) {
                        isFreshM3u8 = true;
                        backupColdTokenFetches++;
                        try {
                            const accessTokenResponse = await getAccessToken(streamInfo.ChannelName, realPlayerType);
                            if (accessTokenResponse.status === 200) {
                                const accessToken = await accessTokenResponse.json();
                                // Twitch returns streamPlaybackAccessToken in two observed shapes:
                                //   { data: { streamPlaybackAccessToken: {...} } } (most player types)
                                //   { streamPlaybackAccessToken: {...} } (flatter, observed for 'embed')
                                // Accept either. Field-observed silently dropping embed backup otherwise.
                                const spat = accessToken?.data?.streamPlaybackAccessToken || accessToken?.streamPlaybackAccessToken;
                                if (!spat) {
                                    const errInfo = accessToken?.errors ? ' errors: ' + JSON.stringify(accessToken.errors).substring(0, 300) : '';
                                    vaftLog('[AD DEBUG] GQL response missing streamPlaybackAccessToken for ' + realPlayerType + '. Response keys: ' + JSON.stringify(Object.keys(accessToken || {})) + errInfo);
                                    streamInfo.FailedBackupPlayerTypes.set(realPlayerType, Date.now());
                                    streamInfo.ConsecutiveTokenFetchFailures = (streamInfo.ConsecutiveTokenFetchFailures || 0) + 1;
                                    if (streamInfo.ConsecutiveTokenFetchFailures >= 3 && !streamInfo.LoggedTokenFailureStreak) {
                                        streamInfo.LoggedTokenFailureStreak = true;
                                        vaftLog('[AD DEBUG] Token fetch failed ' + streamInfo.ConsecutiveTokenFetchFailures + ' times consecutively across player types — possible Twitch detection / integrity rotation / rate limiting');
                                    }
                                    continue;
                                }
                                const encodingsM3u8Response = await fetchPlaylistWithin(realFetch, backupMasterUrl(streamInfo, spat));// MATTEO12SA 38.2.0: 8 s at most
                                if (encodingsM3u8Response.status === 200) {
                                    encodingsM3u8 = streamInfo.BackupEncodingsM3U8Cache[playerType] = encodingsM3u8Response.body;
                                    streamInfo.BackupSessionStartedAt[playerType] = Date.now();// MATTEO12SA: a new session
                                    delete streamInfo.BackupSessionAdSince[playerType];
                                    // Reset detection diagnostic counter on success — token fetched, m3u8 fetched.
                                    streamInfo.ConsecutiveTokenFetchFailures = 0;
                                    streamInfo.LoggedTokenFailureStreak = false;
                                } else {
                                    vaftLog('[AD DEBUG] Usher HTTP ' + encodingsM3u8Response.status + ' for ' + realPlayerType);
                                }
                            } else {
                                let errorBody = '';
                                try { errorBody = ' — ' + (await accessTokenResponse.text()).substring(0, 200); } catch {}
                                vaftLog('[AD DEBUG] Access token HTTP ' + accessTokenResponse.status + ' for ' + realPlayerType + (accessTokenResponse.status === 403 ? ' (integrity: ' + (ClientIntegrityHeader ? 'present' : 'missing') + ')' : '') + errorBody);
                                streamInfo.FailedBackupPlayerTypes.set(realPlayerType, Date.now());
                                streamInfo.ConsecutiveTokenFetchFailures = (streamInfo.ConsecutiveTokenFetchFailures || 0) + 1;
                                if (streamInfo.ConsecutiveTokenFetchFailures >= 3 && !streamInfo.LoggedTokenFailureStreak) {
                                    streamInfo.LoggedTokenFailureStreak = true;
                                    vaftLog('[AD DEBUG] Token fetch failed ' + streamInfo.ConsecutiveTokenFetchFailures + ' times consecutively across player types — possible Twitch detection / integrity rotation / rate limiting');
                                }
                            }
                        } catch (err) {
                            vaftLog('[AD DEBUG] Access token failed for ' + realPlayerType + ': ' + err.message);
                            streamInfo.FailedBackupPlayerTypes.set(realPlayerType, Date.now());
                            streamInfo.ConsecutiveTokenFetchFailures = (streamInfo.ConsecutiveTokenFetchFailures || 0) + 1;
                            if (streamInfo.ConsecutiveTokenFetchFailures >= 3 && !streamInfo.LoggedTokenFailureStreak) {
                                streamInfo.LoggedTokenFailureStreak = true;
                                vaftLog('[AD DEBUG] Token fetch failed ' + streamInfo.ConsecutiveTokenFetchFailures + ' times consecutively across player types — possible Twitch detection / integrity rotation / rate limiting');
                            }
                        }
                    }
                    if (encodingsM3u8) {
                        try {
                            const streamM3u8Url = getStreamUrlForResolution(encodingsM3u8, currentResolution);
                            const streamM3u8Response = streamM3u8Url ? await fetchPlaylistWithin(realFetch, streamM3u8Url) : null;
                            if (streamM3u8Response?.status === 200) {
                                const m3u8Text = streamM3u8Response.body;
                                // A fallback needs actual media, but Twitch live numbers are optional here.
                                const parsed = tableParse(m3u8Text);
                                if (parsed.ok && !parsed.ended && parsed.segments > 0 && m3u8Text.includes('#EXTINF:')) {
                                    const backupHasAds = parsed.hasAds || parsed.hasAdSegment;
                                    // MATTEO12SA: an ad-laden last type is no longer committed here: see the last resort after the loop.
                                    if (!backupHasAds && (SimulatedAdsDepth == 0 || playerTypeIndex >= SimulatedAdsDepth - 1)) {
                                        delete streamInfo.BackupSessionAdSince[playerType];// MATTEO12SA
                                        if ((streamInfo.ConsecutiveAllStrippedPolls || 0) >= 1) {
                                            const prevType = streamInfo.LastCommittedBackupPlayerType;
                                            if (prevType && prevType !== playerType) {
                                                vaftLog('[AD DEBUG] Cycle switched to different clean type (' + playerType + ', was ' + prevType + ') during freeze — recovered without reload');
                                                // Only mark as cycle-rescued when we ACTUALLY switched player types.
                                                // Natural recovery (same type became clean) still needs the end-of-break
                                                // reload to refresh the player buffer — skipping it leaves the player
                                                // stuck with low buffer and the buffer monitor unable to recover.
                                                streamInfo.CycleRescuedThisBreak = true;
                                            } else {
                                                vaftLog('[AD DEBUG] Same backup type (' + playerType + ') became clean during freeze — natural recovery');
                                            }
                                        }
                                        backupPlayerType = playerType;
                                        backupM3u8 = m3u8Text;
                                        break;
                                    }
                                    if (backupHasAds) {
                                        if (!streamInfo.LoggedBackupAdsByType) streamInfo.LoggedBackupAdsByType = new Set();
                                        if (!streamInfo.LoggedBackupAdsByType.has(playerType)) {
                                            streamInfo.LoggedBackupAdsByType.add(playerType);
                                            vaftLog('[AD DEBUG] Backup stream (' + playerType + ') also has ads');
                                        }
                                        if (!streamInfo.BackupSessionAdSince[playerType]) streamInfo.BackupSessionAdSince[playerType] = Date.now();// MATTEO12SA
                                    }
                                    // MATTEO12SA: once a backup is active, an unchecked ad-laden playlist of another type does not
                                    // replace it (Helli24 v68.13.0); the active type itself is kept with one probe, as the last
                                    // resort below would keep it anyway.
                                    if ((isFullyCachedPlayerType || isDoingMinimalRequests) && (!streamInfo.ActiveBackupPlayerType || !backupHasAds || playerType === streamInfo.ActiveBackupPlayerType)) {
                                        backupPlayerType = playerType;
                                        backupM3u8 = m3u8Text;
                                        committedHasAds = backupHasAds;
                                        break;
                                    }
                                    // Cycle through all player types looking for a clean backup. Only commit
                                    // an ad-laden backup as a last resort when we've exhausted all options.
                                    // PR #89 previously committed the first ad-laden type immediately — that
                                    // caused the v58 freeze regression (issue #112) because the strip+recovery
                                    // loop would engage even when a clean alternate was available on another
                                    // player type.
                                    if (backupHasAds) {
                                        lastResort = { type: playerType, m3u8: m3u8Text };
                                        if (playerType === streamInfo.ActiveBackupPlayerType) {
                                            activeResort = lastResort;
                                        }
                                        // MATTEO12SA: since Nov 2026 every new backup session starts with its own preroll, so a
                                        // new token on every poll never got a clean one (Helli24's field log: 66 token requests
                                        // in 30 s). An ad-laden session is kept (no new token for this type on this poll) until
                                        // it has carried ads for BackupSessionMaxAdAgeMs, so its preroll can run out
                                        // (Helli24 v68.13.0/v68.14.0).
                                        if (KeepBackupSessions && Date.now() - streamInfo.BackupSessionAdSince[playerType] < BackupSessionMaxAdAgeMs) {
                                            break;
                                        }
                                    }
                                }
                            } else if (streamM3u8Response) {
                                vaftLog('[AD DEBUG] Backup stream fetch failed for ' + playerType + ' (status ' + streamM3u8Response.status + ')');
                            }
                        } catch (err) {
                            vaftLog('[AD DEBUG] Backup stream error for ' + playerType + ': ' + err.message);
                        }
                    }
                    streamInfo.BackupEncodingsM3U8Cache[playerType] = null;
                    if (isFreshM3u8) {
                        break;
                    }
                }
            }
            const resort = !backupM3u8 && (activeResort || lastResort);
            if (resort) {
                if (resort.type !== streamInfo.ActiveBackupPlayerType) {
                    vaftLog('[AD DEBUG] All backup player types ad-laden — taking ' + resort.type + ' as last-resort fallback (strip+recovery path will engage)');
                }
                backupPlayerType = resort.type;
                backupM3u8 = resort.m3u8;
                committedHasAds = true;
            }
            // Stale-commit guard: multiple processM3U8 calls can be in flight concurrently for
            // the same streamInfo (one per m3u8 poll). If this backup search started during the
            // ad break but completed AFTER a later poll already ran the end-of-break reset
            // (IsShowingAd = false, ActiveBackupPlayerType = null), committing the backup here
            // would overwrite the cleared state and feed stale playlist data to the player,
            // causing buffer reconciliation failures and a forced reload. Check IsShowingAd
            // here to discard stale results.
            if (backupM3u8 && streamInfo.IsShowingAd) {
                // MATTEO12SA: no clean backup type: no early reload while true, see below. Written here, behind the
                // stale-commit guard, so a search that outlived its break changes nothing.
                if (resort) {
                    streamInfo.AllBackupsAdLaden = true;
                } else if (!committedHasAds) {
                    streamInfo.AllBackupsAdLaden = false;
                }
                // MATTEO12SA: AlignBackupSequence. The offset is measured once per backup session (type and token) and
                // break, then applied to every poll of it, so the numbering stays steady (see getBackupSequenceOffset).
                if (AlignBackupSequence) {
                    try {
                        // A player reload brings a new live session, whose numbering is measured again (LastPlayerReload).
                        const sessionKey = backupPlayerType + '@' + (streamInfo.BackupSessionStartedAt[backupPlayerType] || 0) + '@' + (streamInfo.LastPlayerReload || 0);
                        if (streamInfo.BackupSequenceKey !== sessionKey) {
                            const alignment = getBackupSequenceOffset(textStr, backupM3u8);
                            streamInfo.BackupSequenceKey = sessionKey;
                            streamInfo.BackupSequenceOffset = alignment.offset;
                            if (alignment.offset) {
                                vaftLog('[AD DEBUG] Aligning backup media sequence by ' + (alignment.offset > 0 ? '+' : '') + alignment.offset + ' (by ' + alignment.method + '; backup ' + alignment.backup.first + '..' + alignment.backup.last + ', live ' + alignment.live.first + '..' + alignment.live.last + ')');
                            }
                        }
                        backupM3u8 = shiftMediaSequence(backupM3u8, streamInfo.BackupSequenceOffset);
                    } catch (err) {
                        vaftLog('[AD DEBUG] Backup sequence alignment failed: ' + err.message);
                    }
                }
                textStr = backupM3u8;
                // MATTEO12SA 38.3.0: a backup of another type than the one before it in this break: the player's video joins
                // two streams, see OneBackupCarriedBreak.
                if (streamInfo.LastCommittedBackupPlayerType && streamInfo.LastCommittedBackupPlayerType !== backupPlayerType) streamInfo.OneBackupCarriedBreak = false;
                streamInfo.LastCommittedBackupPlayerType = backupPlayerType;
                if (streamInfo.ActiveBackupPlayerType != backupPlayerType) {
                    streamInfo.ActiveBackupPlayerType = backupPlayerType;
                    // MATTEO12SA: a backup committed with ads (single probe after a reload, or last resort when every type
                    // has ads) is never remembered as the good type and does not count as the channel recovering.
                    const sourceQualityTypes = ['mobile_feed', 'embed', 'site', 'popout'];// MATTEO12SA 38.5.0: mobile_feed
                    // Never pin 'autoplay'. PreferLowQualityBackup keeps autoplay as the LAST
                    // entry in playerTypesToTry so the iteration-end last-resort branch can
                    // commit it when all Source types are ad-laden. Pinning autoplay would
                    // move it to position 0, which makes the last-resort branch commit a
                    // different ad-laden Source type at the new last position instead — user
                    // gets a Source-tier ad-marked backup (strip+recovery path engages,
                    // freezes likely) instead of the intended 360p clean autoplay backup.
                    if (!committedHasAds && ((PinBackupPlayerType && backupPlayerType !== 'autoplay') || sourceQualityTypes.includes(backupPlayerType))) {
                        streamInfo.PinnedBackupPlayerType = backupPlayerType;
                    }
                    vaftLog(`[AD DEBUG] Blocking${(streamInfo.IsMidroll ? ' midroll ' : ' ')}ads (${backupPlayerType}) — backup found in ${Date.now() - backupSearchStart}ms${backupColdTokenFetches > 0 ? ` (cold cache: ${backupColdTokenFetches} token fetch${backupColdTokenFetches > 1 ? 'es' : ''})` : ' (warm cache)'}${committedHasAds ? ' — this backup carries ads too, its ad segments are stripped' : ''}`);
                    // MATTEO12SA 38.4.0: the quality the autoplay backup gives the player, read from its master as
                    // getStreamUrlForResolution picks it. It offers 360p and 160p only (probe-player-types.cjs, 4 channels,
                    // 8 Dec 2026): a player still at 160p, where Twitch starts, gets 160p, which the console called 360p.
                    let autoplayQuality = 'basse qualité';
                    if (backupPlayerType === 'autoplay') {
                        try {
                            const encodings = streamInfo.BackupEncodingsM3U8Cache[backupPlayerType] || '';
                            const lines = encodings.split(/\r?\n/);
                            const at = lines.indexOf(getStreamUrlForResolution(encodings, currentResolution));
                            const height = at > 0 ? Number(String(parseAttributes(lines[at - 1]).RESOLUTION || '').split('x')[1]) : 0;
                            if (height > 0) autoplayQuality = height + 'p';
                        } catch {}
                    }
                    if (committedHasAds) {
                        vaftLog('Aucun flux de secours sans pub pour l\'instant (' + backupPlayerType + ') : les segments de pub sont retirés', 'warn');
                    } else {
                        vaftLog(backupPlayerType === 'autoplay' ? 'Aucun flux propre en qualité source, passage en ' + autoplayQuality : 'Pub bloquée, flux de secours : ' + backupPlayerType, backupPlayerType === 'autoplay' ? 'warn' : 'ok');
                    }
                    if (backupPlayerType === 'autoplay' && PreferLowQualityBackup) {
                        const sourceTried = streamInfo.LoggedBackupAdsByType?.size || 0;
                        if (sourceTried === 0) {
                            vaftLog('[AD DEBUG] Autoplay backup committed — ' + autoplayQuality + ' pinned from prior break (PreferLowQualityBackup)');
                            // Fast-autoplay won without testing Source-tier — increment re-probe counter
                            streamInfo.FastAutoplayConsecutive = (streamInfo.FastAutoplayConsecutive || 0) + 1;
                        } else {
                            vaftLog('[AD DEBUG] Autoplay backup committed — ' + autoplayQuality + ' fallback after ' + sourceTried + ' Source type(s) ad-laden (PreferLowQualityBackup)');
                        }
                        // FastAutoplayFirstTry: only flag the channel as SSAI-uniform when 4 Source
                        // types were probed and all contaminated. The "0 sourceTried" case (pinned
                        // from prior break) doesn't add new information.
                        if (FastAutoplayFirstTry && sourceTried >= 4) {
                            streamInfo.LastBreakAllSourceAdLaden = true;
                            // Full probe just ran — reset re-probe counter (we just tested Source-tier)
                            streamInfo.FastAutoplayConsecutive = 0;
                        }
                    } else if (FastAutoplayFirstTry && backupPlayerType !== 'autoplay' && !committedHasAds) {
                        // Source-tier type committed cleanly — channel recovered. Reset the
                        // SSAI-uniform signal so next break does normal iteration. Also reset
                        // the re-probe counter since we just got a Source-tier win.
                        streamInfo.LastBreakAllSourceAdLaden = false;
                        streamInfo.FastAutoplayConsecutive = 0;
                    }
                }
            } else if (backupM3u8 && !streamInfo.IsShowingAd) {
                vaftLog('[AD DEBUG] Discarded stale backup commit (' + backupPlayerType + ', ' + (Date.now() - backupSearchStart) + 'ms) — break ended during search');
            } else {
                vaftLog('[AD DEBUG] No ad-free backup stream found — ads may leak. Tried: ' + playerTypesToTry.slice(startIndex).join(', '));
                streamInfo.OneBackupCarriedBreak = false;// MATTEO12SA 38.3.0: this poll gave the player the live playlist
            }
            // MATTEO12SA 38.1.2: a search that outlived its break (a later poll ended it meanwhile). Its playlist still has
            // the ads it was fetched with, so they are blanked for the player, but on a copy of the stream's state, which
            // belongs to the live stream again: before, the stripping flag stayed on after the break and a second,
            // needless reload was asked (found by live-faults.cjs, Dec 2026).
            if (!streamInfo.IsShowingAd) {
                return stripAdSegments(textStr, false, Object.assign({}, streamInfo));
            }
            // MATTEO12SA 38.4.0 (ryanbr 68.5.81, MIT licence): a backup that carries the ad too is released the same way from
            // its own live mark on (see applyEarlyAdRelease).
            if (EarlyAdRelease && backupM3u8 && textStr === backupM3u8 && backupPlayerType) {
                textStr = applyEarlyAdRelease(textStr, streamInfo, backupPlayerType);
            }
            // On an HEVC/AV1 variant with its AVC swap ready, every segment is stripped until the player reloads onto it.
            textStr = stripAdSegments(textStr, !!(isEnhanced && streamInfo.ModifiedM3U8), streamInfo);
            // Log reload outcome on the poll after early reload triggered
            if (streamInfo.EarlyReloadAwaitingResult) {
                streamInfo.EarlyReloadAwaitingResult = false;
                if (textStr.includes(',live') && streamInfo.IsStrippingAdSegments) {
                    vaftLog('[AD DEBUG] Early reload result: partial — some live segments returned');
                } else if (!streamInfo.IsStrippingAdSegments) {
                    vaftLog('[AD DEBUG] Early reload result: clean — freeze ended');
                    // Reset trigger flag so subsequent freezes within the same pod can re-fire (bounded by EarlyReloadCount/PodLength)
                    streamInfo.EarlyReloadTriggered = false;
                } else {
                    vaftLog('[AD DEBUG] Early reload result: still ads — continuing recovery loop');
                    streamInfo.EarlyReloadTriggered = false;
                }
            }
            // Early reload during prolonged freeze: if we've been looping recovery segments
            // for N+ polls (~Nx2s), trigger a reload to attempt fresh content. Bounded to one
            // reload per ad in the pod (e.g. 2-ad pod = up to 2 early reloads).
            const recoveryThin = (streamInfo.RecoverySegments?.length || 0) < 3;
            const maxEarlyReloads = recoveryThin ? Math.max(2, streamInfo.PodLength || 1) : Math.max(1, streamInfo.PodLength || 1);
            const effectiveThreshold = recoveryThin ? 1 : EarlyReloadPollThreshold;
            const earlyReloadDue = EarlyReloadPollThreshold > 0 && (streamInfo.ConsecutiveAllStrippedPolls || 0) >= effectiveThreshold && !streamInfo.EarlyReloadTriggered && (streamInfo.EarlyReloadCount || 0) < maxEarlyReloads;
            // MATTEO12SA 38.3.0: on an HEVC or AV1 stream, the break's first poll asks the reload to AVC above, and the same
            // poll strips the whole HEVC playlist with nothing cached yet: an early reload followed at once, a hard one, so
            // a new session and often a new ad (measured 7 Dec 2026: three reloads for one break). Nothing within 3 s of a
            // reload (same fix as ryanbr/TwitchAdSolutions 68.5.95, MIT licence).
            const justReloaded = earlyReloadDue && streamInfo.LastPlayerReload > 0 && Date.now() - streamInfo.LastPlayerReload < 3000;
            if (justReloaded) vaftLog('[AD DEBUG] Early reload held — the player was reloaded less than 3 s ago');
            // MATTEO12SA: while every backup type carries ads, a reload only starts another preroll (Helli24 v68.13.0).
            if (earlyReloadDue && streamInfo.AllBackupsAdLaden && !streamInfo.LoggedEarlyReloadSkipThisBreak) {
                streamInfo.LoggedEarlyReloadSkipThisBreak = true;
                vaftLog('[AD DEBUG] Early reload skipped — every backup type carries ads, a reload would only start another preroll');
            }
            if (earlyReloadDue && !streamInfo.AllBackupsAdLaden && !justReloaded) {
                streamInfo.EarlyReloadTriggered = true;
                streamInfo.EarlyReloadAwaitingResult = true;
                streamInfo.EarlyReloadCount = (streamInfo.EarlyReloadCount || 0) + 1;
                streamInfo.EarlyReloadAtPoll = streamInfo.TotalAllStrippedPolls || streamInfo.ConsecutiveAllStrippedPolls;
                const reason = recoveryThin ? ' (thin recovery cache: ' + (streamInfo.RecoverySegments?.length || 0) + ' segments)' : '';
                vaftLog('[AD DEBUG] Early reload triggered — ' + streamInfo.ConsecutiveAllStrippedPolls + ' consecutive all-stripped polls' + reason + ' [' + streamInfo.EarlyReloadCount + '/' + maxEarlyReloads + ']');
                postMessage({ key: 'ReloadPlayer', kind: 'early' });
            }
        } else if (streamInfo.IsShowingAd) {
            // MATTEO12SA 38.4.0 (ryanbr 68.5.79 and 68.5.81, MIT licence): from Twitch's live mark on, the live playlist is
            // given without the finished ads, on every poll of the break, so it stays released when the mark leaves first.
            if (EarlyAdRelease) textStr = applyEarlyAdRelease(textStr, streamInfo, 'main');
            // Mark first candidate-end timestamp on the first clean poll seen this break,
            // so the slow-path max-wait gate below can fire even if subsequent polls bounce
            // back to ad-marked. The bounce-tolerant haveAdTags reset keeps this alive
            // across short flips. Mirrors TTV-AB v6.6.7 #1.
            if (!streamInfo.PendingAdEndAt) {
                streamInfo.PendingAdEndAt = Date.now();
            }
            // MATTEO12SA 38.2.0: an ad's marker leaves the playlist with its first segment, so its last segments can still
            // be listed with no marker (ryanbr 68.5.66, from a capture of 2 Dec 2026). Such a poll is not clean: its
            // segments that are not live get the blank video, it does not count toward the end of the break, which the 12 s
            // limit below still bounds, and its segments announced ahead are dropped as during the ad (they are the ad's
            // too when it outlasts the playlist).
            // MATTEO12SA 38.4.0: not on a poll counted clean on the live mark, whose finished ads are listed on purpose (they
            // got the blank video above).
            const heldAdUrls = liveMarkClean ? [] : listedAdSegmentUrls(textStr);
            const heldAt = Date.now();
            for (const segmentUrl of heldAdUrls) AdSegmentCache.set(segmentUrl, heldAt);
            const heldAdSegments = heldAdUrls.length;
            if (heldAdSegments > 0) {
                vaftLog('[AD DEBUG] ' + heldAdSegments + ' ad segment(s) still listed after the ad marker left — blanked, not a clean poll');
                textStr = textStr.split(/\r?\n/).filter((line) => !line.startsWith('#EXT-X-TWITCH-PREFETCH:') && !line.startsWith('#EXT-X-PRELOAD-HINT:')).join('\n');
            } else {
                streamInfo.CleanPlaylistCount++;
            }
            // Check if the current playlist has live segments — if not, backup stream is dead
            // MATTEO12SA 38.2.0: not when the segments it lists are the leftovers of an ad (above): that is no dead stream,
            // and ending the break there would hand the next polls to the player as live.
            const hasLiveSegments = textStr.includes(',live') || heldAdSegments > 0;
            // Independent slow-path max-wait escalation — ends the visible ad cycle even when
            // marker bouncing keeps CleanPlaylistCount below threshold. Without this, the player
            // could be wedged on backup indefinitely on channels where Twitch flips markers
            // in/out faster than 3 consecutive clean polls can land. Mirrors TTV-AB v6.6.7 #4
            // ("Decoupled Slow-Path Recovery from Clean-Count").
            const adEndMaxWaitMs = 12000;
            const elapsedSinceCandidate = Date.now() - streamInfo.PendingAdEndAt;
            const slowPathReady = streamInfo.PendingAdEndAt > 0 && elapsedSinceCandidate >= adEndMaxWaitMs;
            // Require 3 consecutive clean polls before declaring ad-end. Previously only 1
            // when NumStrippedAdSegments === 0 (CSAI-only / backup-swap path) and 2 otherwise,
            // which let brief clean windows during ongoing breaks flip IsShowingAd false
            // prematurely on SSAI-uniform channels. TTV-AB hit the same false-positive at 2
            // probes and bumped to 3 in v6.6.7 ("Ad-End Re-Entry Stability") — Twitch can
            // serve a clean playlist mid-break before re-injecting markers, and 2 polls
            // (~4s) wasn't always enough to ride out the bounce.
            if (streamInfo.CleanPlaylistCount >= 3 || !hasLiveSegments || slowPathReady) {
                if (slowPathReady && streamInfo.CleanPlaylistCount < 3) {
                    vaftLog('[AD DEBUG] Slow-path ad-end escalation — ' + (streamInfo.AdEndBounceCount || 0) + ' marker bounces, ' + (elapsedSinceCandidate / 1000).toFixed(1) + 's since first clean poll');
                }
                if (!hasLiveSegments) {
                    vaftLog('[AD DEBUG] Backup stream has no live segments — forcing immediate reload');
                }
                const adBreakDurationSec = streamInfo.AdBreakStartedAt ? ((Date.now() - streamInfo.AdBreakStartedAt) / 1000).toFixed(1) : '?';
                vaftLog('[AD DEBUG] Finished blocking ads — stripped ' + streamInfo.NumStrippedAdSegments + ' ad segments, duration: ' + adBreakDurationSec + 's');
                // MATTEO12SA 38.4.0: the time the script blocked, from the ad seen to the end of the break (6 to 8 s after the
                // ad since Twitch's live mark, 34 to 36 s before, real Twitch 8 Dec 2026): not the ad's own length, as "(38 s)" read.
                vaftLog('Fin de la pub' + (streamInfo.AdBreakStartedAt ? ' (' + adBreakDurationSec + ' s de blocage)' : ''), 'info');
                if (streamInfo.TotalAllStrippedPolls > 0) {
                    const reloadInfo = streamInfo.EarlyReloadAtPoll ? ', early reload at poll ' + streamInfo.EarlyReloadAtPoll : '';
                    const wallClockFreeze = streamInfo.FreezeStartedAt ? ((Date.now() - streamInfo.FreezeStartedAt) / 1000).toFixed(1) + 's wall-clock' : 'unknown';
                    vaftLog('[AD DEBUG] Ad break stats: ' + streamInfo.TotalAllStrippedPolls + ' all-stripped polls, freeze duration: ' + wallClockFreeze + reloadInfo);
                }
                const hadStrippedSegments = streamInfo.NumStrippedAdSegments > 0;
                // MATTEO12SA 38.2.0: read before the teardown below resets it; read after, the clean-rescue test further
                // down always saw 0 and could skip the end-of-break flush after several short freezes (ryanbr 68.5.52).
                const totalAllStrippedPolls = streamInfo.TotalAllStrippedPolls || 0;
                // MATTEO12SA 38.4.0 (ryanbr 68.5.84, MIT licence; TTV-AB 30.0.1): the live playlist was released this break, so
                // the player already plays the live stream's own segments: no reload at the end. A reload opens a new session,
                // which Twitch can give its own ad (TTV-AB issue 114), and on the accounts that get the ad on every backup,
                // that is one more ad with the picture held. The page checks the player instead ('post-ad', see
                // doTwitchPlayerTask): playing and at most 7 s behind live, else a reload. Never after the move to AVC of an
                // HEVC or AV1 stream, nor on such a stream: only a reload brings its own quality back.
                const enhancedStream = ['hevc', 'av1'].includes(videoCodecFamily(streamInfo.Urls[url]?.Codecs));
                const releasedMain = streamInfo.EarlyReleasedSources.has('main');
                const releaseSkip = SkipReloadAfterRelease && EarlyAdRelease && releasedMain && !streamInfo.IsUsingModifiedM3U8 && !enhancedStream;
                // Only count toward false-positive guard if the m3u8 lacked high-confidence ad markers.
                // Confirmed ads (with X-TV-TWITCH-AD-AD-SESSION-ID etc.) that produce 0 strips are real ads
                // we successfully avoided via clean backup — not false positives.
                if (!hadStrippedSegments && !streamInfo.HasConfirmedAdAttrs) {
                    streamInfo.ConsecutiveZeroStripBreaks++;
                    if (streamInfo.ConsecutiveZeroStripBreaks >= 3) {
                        vaftLog('[AD DEBUG] Warning: ' + streamInfo.ConsecutiveZeroStripBreaks + ' consecutive unconfirmed ad breaks with 0 segments stripped — possible false positive from ad signifiers');
                    }
                } else {
                    // Reset is symmetric with the increment guard above — any positive "break
                    // was handled cleanly" signal resets the false-positive history. Previously
                    // only stripped>0 reset the counter, which let stale suspicious history
                    // bleed across legitimately-handled backup-swap breaks (0 stripped + real
                    // ad attrs) and trigger the warning on partially-stale state.
                    streamInfo.ConsecutiveZeroStripBreaks = 0;
                }
                streamInfo.IsShowingAd = false;
                streamInfo.IsStrippingAdSegments = false;
                streamInfo.NumStrippedAdSegments = 0;
                streamInfo.ActiveBackupPlayerType = null;
                streamInfo.FailedBackupPlayerTypes?.clear?.();
                if (streamInfo.LoggedBackupAdsByType) streamInfo.LoggedBackupAdsByType.clear();
                streamInfo.LoggedContamReorderThisBreak = false;
                streamInfo.CleanPlaylistCount = 0;
                streamInfo.PendingAdEndAt = 0;
                streamInfo.AdEndBounceCount = 0;
                streamInfo.ConsecutiveAllStrippedPolls = 0;
                streamInfo.EarlyReloadTriggered = false;
                streamInfo.EarlyReloadAwaitingResult = false;
                streamInfo.EarlyReloadAtPoll = 0;
                streamInfo.TotalAllStrippedPolls = 0;
                streamInfo.HasLoggedAdAttributes = false;
                streamInfo.HasLoggedUnknownSignifiers = false;
                streamInfo.LoggedFastAutoplayThisBreak = false;
                streamInfo.LoggedFastAutoplayReprobeThisBreak = false;
                streamInfo.RecoverySegments = [];// MATTEO12SA: a later break must not replay this break's segments
                streamInfo.RecoveryStartSeq = undefined;
                streamInfo.RecoverySegmentsAt = 0;
                streamInfo.AllBackupsAdLaden = false;// MATTEO12SA
                streamInfo.LoggedEarlyReloadSkipThisBreak = false;
                streamInfo.BackupSequenceKey = null;// MATTEO12SA: measured again at the next break
                // MATTEO12SA: a kept session gets a fresh 60 s at the next break (its preroll is long over by then).
                streamInfo.BackupSessionAdSince = Object.create(null);
                // MATTEO12SA 38.5.0: with backups opened ahead, the sessions this break may have read are dropped: Twitch
                // stitches a break into the sessions it serves, so one read now could carry the next break (scamorza 2.3.0,
                // MIT: once read, a backup session is spent). keepBackupsReady opens new ones outside the break.
                if (WarmBackupTypes.length) streamInfo.BackupEncodingsM3U8Cache = [];
                streamInfo.EarlyReleasedSources.clear();// MATTEO12SA 38.4.0
                // keepPlace: the player went through blank video this break (every backup with ads): it froze before the ad and
                // took the live stream after it at once, while the numbering jumped over the ad's segments. Any move in its video
                // then makes Twitch's player start again from the first segment after the ad, further behind live (5.4 to 9.3 s,
                // and 5.2 to 8.7 s with its own seekTo; without a move it stays at 5.0 s; real Twitch, 8 Dec 2026): no move.
                // Blank video: segments stripped, blank segments served, or polls where every segment was stripped.
                const blanksThisBreak = BlankSegmentsServed - streamInfo.BlankSegmentsAtBreakStart;
                const keepPlace = hadStrippedSegments || blanksThisBreak > 0 || totalAllStrippedPolls > 0;
                const releaseReturn = () => {
                    vaftLog('[AD DEBUG] End of break: no reload, the live playlist was released this break (the player already plays the live stream); the page checks the player' + (keepPlace ? ', without moving ahead (blank video this break)' : ''));
                    postMessage({ key: 'ReloadPlayer', kind: 'post-ad', keepPlace });
                };
                // No segments were stripped (a clean backup carried the whole break): no strip to flush.
                if (!hadStrippedSegments) {
                    vaftLog('[AD DEBUG] Ad break ended with no segment stripped — clearing backup');
                    const wasOnCodecSwap = streamInfo.IsUsingModifiedM3U8;// MATTEO12SA 38.3.0
                    streamInfo.IsUsingModifiedM3U8 = false;
                    // Exception: if ANY backup was committed during this break, the
                    // MediaSource buffer has accumulated mixed-source segments (backup-fetched
                    // via alternate player-type access token + native-fetched). Mixing can
                    // cause audio/video track timestamps to diverge, and without a reload the
                    // drift compounds across subsequent breaks. Force a hard reload
                    // to flush the MediaSource buffer + refresh the access token.
                    // For autoplay (360p) specifically, the reload also restores Source
                    // quality (autoplay-scoped token only serves 360p variant ladder).
                    if (streamInfo.LastCommittedBackupPlayerType) {
                        const isAutoplay = streamInfo.LastCommittedBackupPlayerType === 'autoplay';
                        // MATTEO12SA 38.3.0: a clean Source backup is the same video as the live stream (same encode, same
                        // timestamps and numbering, measured 4 Dec 2026), so the player has nothing to flush and goes on with
                        // the live stream; no A/V drift was measured after such breaks (7 Dec 2026). Only when the player was
                        // given nothing else: no frozen poll (replayed segments put it behind live), no blank segment (a hole
                        // in its video), no early reload, live segments in the playlist, and not an HEVC/AV1 player moved to
                        // AVC for the break (only a reload brings its own quality back). And only when one clean backup carried
                        // the whole break (OneBackupCarriedBreak). A break that started without one (every backup with ads, as
                        // Twitch did on 24-25 Nov 2026) ended 5 s behind live, so the page made its largest moves ahead (3.3 and
                        // 3.5 s, the battery's simulated break, 7 Dec 2026), and both times Twitch's player sent part of its video
                        // again and stopped 0.2 and 1.0 s. A move ahead of any size can do it (see doTwitchPlayerTask), but these
                        // two were the only ones where it went wrong every time: such a break keeps the reload of 38.2.0, whose
                        // result is known. A change of type was not seen to fail, but no end without reload was ever checked
                        // after one: it keeps the reload too.
                        // The page still asks the player how far behind live it plays, and reloads past 7 s, see doTwitchPlayerTask.
                        const nativeReturn = NativeAdEnd && !isAutoplay && totalAllStrippedPolls === 0 && (streamInfo.EarlyReloadCount || 0) === 0
                            && blanksThisBreak === 0 && streamInfo.OneBackupCarriedBreak && textStr.includes(',live') && !wasOnCodecSwap
                            && !enhancedStream;
                        if (nativeReturn) {
                            vaftLog('[AD DEBUG] End of break: back to the live stream without reload (backup ' + streamInfo.LastCommittedBackupPlayerType + ' carried the whole break)');
                            postMessage({ key: 'ReloadPlayer', kind: 'post-ad' });
                        } else if (releaseSkip) {
                            releaseReturn();
                        } else {
                            if (blanksThisBreak > 0) vaftLog('[AD DEBUG] ' + blanksThisBreak + ' blank segment(s) given to the player this break — reload kept');
                            if (!streamInfo.OneBackupCarriedBreak) vaftLog('[AD DEBUG] No single clean backup carried the whole break — reload kept');
                            const reason = isAutoplay ? 'autoplay (360p) — restoring Source quality' : streamInfo.LastCommittedBackupPlayerType + ' — flushing MediaSource to prevent A/V desync accumulation';
                            vaftLog('[AD DEBUG] End-of-break reload: ' + reason);
                            streamInfo.LastPlayerReload = Date.now();
                            if (!streamInfo.ReloadTimestamps) streamInfo.ReloadTimestamps = [];
                            streamInfo.ReloadTimestamps.push(Date.now());
                            postMessage({ key: 'ReloadPlayer', kind: 'early' });
                        }
                    }
                } else {
                // Auto-escalate cooldown: if 3+ reloads in last 5 min, triple the cooldown
                if (!streamInfo.ReloadTimestamps) streamInfo.ReloadTimestamps = [];
                streamInfo.ReloadTimestamps = streamInfo.ReloadTimestamps.filter(t => Date.now() - t < 300000);
                const recentReloads = streamInfo.ReloadTimestamps.filter(t => Date.now() - t < 300000).length;
                const effectiveCooldown = recentReloads >= 3 ? ReloadCooldownSeconds * 3 : ReloadCooldownSeconds;
                const tooSoonSinceLastReload = streamInfo.LastPlayerReload && (Date.now() - streamInfo.LastPlayerReload) < (effectiveCooldown * 1000);
                // Skip end-of-break reload when cycle rescue handled the break cleanly:
                // a freeze of ≤2 polls (~4s) was resolved by switching to a clean backup,
                // and no early reload was needed. The player is on a healthy backup stream
                // — reloading just to return to the canonical player type causes an unnecessary
                // ~1-2s loading circle.
                const cycleRescuedCleanly = streamInfo.CycleRescuedThisBreak &&
                    totalAllStrippedPolls <= 2 &&// MATTEO12SA 38.2.0
                    (streamInfo.EarlyReloadCount || 0) === 0;
                if (cycleRescuedCleanly) {
                    vaftLog('[AD DEBUG] Cycle rescue handled the break cleanly — skipping end-of-break reload');
                }
                // Post-ad reload bypasses cooldown: it's a buffer flush tied to natural break
                // end, not a cascade-risk retry. The ad break cycle itself rate-limits this
                // path (once per break). Cooldown still gates buffer-monitor and other
                // cascade-risk paths that can fire repeatedly in-break.
                const shouldReload = streamInfo.IsUsingModifiedM3U8 || (ReloadPlayerAfterAd && !cycleRescuedCleanly);// MATTEO12SA 38.1.1: segments were stripped here
                if (shouldReload && releaseSkip) {
                    releaseReturn();
                } else if (shouldReload) {
                    streamInfo.ReloadTimestamps.push(Date.now());
                    streamInfo.IsUsingModifiedM3U8 = false;
                    streamInfo.LastPlayerReload = Date.now();
                    // Hard reload when buffer may be dirty from strip or m3u8 modification —
                    // soft reload preserves the existing MediaSource buffer, and any
                    // timestamp weirdness from strip/BLANK_MP4/recovery injection persists
                    // across it, causing audio/video desync over time. MATTEO12SA 38.1.1: upstream's soft 'post-ad'
                    // variant (SoftReloadNoStrip) is removed: this branch only runs after stripped segments, where it
                    // could never apply; a soft reload with the same token can also start a new preroll (Purple B-045).
                    postMessage({
                        key: 'ReloadPlayer',
                        kind: 'early'
                    });
                } else {
                    if (tooSoonSinceLastReload) {
                        vaftLog('[AD DEBUG] Skipping reload — last reload was ' + ((Date.now() - streamInfo.LastPlayerReload) / 1000).toFixed(0) + 's ago (cooldown: ' + effectiveCooldown + 's' + (recentReloads >= 3 ? ', auto-escalated from ' + recentReloads + ' reloads in 5min' : '') + ')');
                    }
                    postMessage({
                        key: 'PauseResumePlayer'
                    });
                }
                }// end else (non-CSAI path)
            }
        }
        sendPlaylistState(streamInfo);
        return textStr;
    }
    // MATTEO12SA 39.0.0, the live-number table. Twitch numbers each live segment with one number for the whole
    // broadcast (#EXT-X-TWITCH-LIVE-SEQUENCE), the same on every session of the stream: the page's and each backup's
    // (measured in 38.1.1; a clean backup is the same video, often the same files: sondes\probe-backup-same-encode.cjs).
    // An ad segment has none: the ad comes after a DISCONTINUITY, and the number comes back with the live stream after it
    // (ryanbr's captures of 2-3 Dec 2026, MIT licence, read as data). From a stream's first ad on, the player is given a
    // playlist written from a table of these numbers: a number comes from the page's own playlist when it has it, from a
    // backup when the ad took its place, and as a blank video when no stream has it and AVC is safe. Most breaks
    // end without a reload. Before a stream's first ad its playlists pass untouched; the table only notes what the
    // player has. The idea is scamorza/TwitchAdBlock's "live-sequence ledger" (MIT licence), read, not copied. Off with
    // localStorage 'matteo12sa_liveTable' = 'false' (the engine of 38.5.0).
    function tableParse(text) {
        // elapsed / total / head: Twitch's own lines about the playlist (seconds of stream at its first segment, at its
        // end, and its session lines), given on to the player.
        const parsed = { ok: false, mediaSequence: null, targetDuration: null, version: null, ended: false, hasAds: false, items: [], segments: 0, firstLive: null, lastLive: null, hasAdSegment: false, liveAfterAds: 0,
            elapsed: NaN, total: NaN, head: [], discSeq: 0, unnumberedLive: false, slots: [] };
        if (typeof text !== 'string' || !text.trimStart().startsWith('#EXTM3U')) return parsed;
        parsed.ok = true;
        parsed.hasAds = hasAdTags(text);
        const tag = (line, name) => line.startsWith(name) ? line.slice(name.length) : null;
        // headerLive: the number written before the first segment. When ads open the playlist, it numbers the first live
        // segment after them (B-060).
        let cue = false, cut = false;
        let live = null, headerLive = null, pdt = NaN, dur = null, title = null, map = null, value;
        const maxSequence = Number.MAX_SAFE_INTEGER;
        let lastInfo = null, lastDuration, lastTitle;
        // trim() also removes CR in CRLF input. Check the per-segment tags before the rare ones.
        for (const raw of text.split('\n')) {
            const line = raw.trim();
            if (!line) continue;
            if (line[0] !== '#') {
                // A segment titled other than live is an ad, numbered or not, and nothing after it is numbered until Twitch numbers again.
                const isLive = !cue && title !== null && title.startsWith('live') &&
                    !(parsed.hasAds && AdSegmentURLPatterns.some(pattern => line.includes(pattern)));
                if (!isLive) live = null;
                else if (live === null && headerLive !== null && !parsed.firstLive) live = headerLive;
                // MATTEO12SA 39.1.0: missing Twitch numbering does not make live content an ad.
                if (isLive && live === null) parsed.unnumberedLive = true;
                const item = { n: live, url: line, cut, dur: dur > 0 ? dur : 2, pdt, map, hint: false, index: parsed.segments++ };
                parsed.items.push(item);
                if (live !== null) {
                    if (!parsed.firstLive) parsed.firstLive = item;
                    parsed.lastLive = item;
                    parsed.liveAfterAds++;
                    // Beyond MAX_SAFE_INTEGER a successor can equal its predecessor. Never put it in a lane.
                    live = live < maxSequence ? live + 1 : null;
                } else {
                    if (!isLive) parsed.hasAdSegment = true;
                    parsed.liveAfterAds = 0;
                }
                pdt = NaN; dur = null; title = null; cut = false;
            } else if (line.startsWith('#EXTINF:')) {
                // Consecutive segments often share the same duration and title. Never reuse
                // the segment's classification: cues, addresses and sequence numbers may change.
                if (line !== lastInfo) {
                    const comma = line.indexOf(',', 8);
                    lastDuration = parseFloat(line.slice(8, comma < 0 ? undefined : comma));
                    lastTitle = comma < 0 ? '' : line.slice(comma + 1);
                    lastInfo = line;
                }
                dur = lastDuration;
                title = lastTitle;
            } else if ((value = tag(line, '#EXT-X-PROGRAM-DATE-TIME:')) !== null) {
                pdt = Date.parse(value);
            } else if ((value = tag(line, '#EXT-X-TWITCH-PREFETCH:')) !== null) {
                parsed.items.push({ n: live, url: value.trim(), dur: 2, pdt: NaN, map, hint: true, index: -1 });
                if (live !== null) live = live < maxSequence ? live + 1 : null;
            } else if ((value = tag(line, '#EXT-X-TWITCH-LIVE-SEQUENCE:')) !== null) {
                const n = /^\d+$/.test(value) ? Number(value) : NaN;
                live = Number.isSafeInteger(n) ? n : null;
                if (parsed.segments === 0) headerLive = live;
            } else if ((value = tag(line, '#EXT-X-DISCONTINUITY-SEQUENCE:')) !== null) {
                parsed.discSeq = parseInt(value, 10) || 0;
            } else if (line === '#EXT-X-DISCONTINUITY') {
                live = null;
                cut = true;
            } else if (line.startsWith('#EXT-X-CUE-OUT')) {
                cue = true;
            } else if (line.startsWith('#EXT-X-CUE-IN')) {
                cue = false;
            } else if (line.startsWith('#EXT-X-DATERANGE:') && line.includes('CLASS="twitch-maf-ad"')) {
                parsed.slots.push(line);
            } else if ((value = tag(line, '#EXT-X-MEDIA-SEQUENCE:')) !== null) {
                const n = /^\d+$/.test(value) ? Number(value) : NaN;
                parsed.mediaSequence = Number.isSafeInteger(n) ? n : null;
            } else if ((value = tag(line, '#EXT-X-TARGETDURATION:')) !== null) {
                parsed.targetDuration = parseInt(value, 10);
            } else if ((value = tag(line, '#EXT-X-VERSION:')) !== null) {
                parsed.version = parseInt(value, 10);
            } else if ((value = tag(line, '#EXT-X-MAP:')) !== null) {
                map = value;
            } else if ((value = tag(line, '#EXT-X-TWITCH-ELAPSED-SECS:')) !== null) {
                parsed.elapsed = parseFloat(value);
            } else if ((value = tag(line, '#EXT-X-TWITCH-TOTAL-SECS:')) !== null) {
                parsed.total = parseFloat(value);
            } else if (line.startsWith('#EXT-X-DATERANGE') && parsed.segments === 0 && (/CLASS="(timestamp|twitch-session|twitch-trigger)"/.test(line) ||
                (line.includes('CLASS="twitch-stream-source"') && line.includes('X-TV-TWITCH-STREAM-SOURCE="live"')))) {
                parsed.head.push(line);
            } else if (line.startsWith('#EXT-X-ENDLIST')) {
                parsed.ended = true;
            }
        }
        return parsed;
    }
    // One table per playlist the player reads (one quality). A number keeps, per source ('main' or 'backup'), the first
    // segment seen for it, and blanks keeps the page's ad segment that took its moment. Which one the player gets is
    // decided once, when the number is first listed (pick), and so is its date (clock): a listed number never changes.
    function tableLane(streamInfo, url) {
        if (!streamInfo.TableLanes) streamInfo.TableLanes = Object.create(null);
        let lane = streamInfo.TableLanes[url];
        if (!lane) {
            lane = streamInfo.TableLanes[url] = {
                url, rows: new Map(), blanks: new Map(), hints: new Map(), clock: new Map(), pick: new Map(), hintPick: new Map(), tags: new Map(),
                cuts: new Set(), discSeq: null, offset: null, generation: 0, tailGap: false,
                low: null, top: null, mainEdge: null, skipTo: null, servedFrom: null, servedTo: null, lastMs: null, lastText: null, rawServedTo: null, rawLiveTo: null,
                holeAt: null, holeSince: 0, progressAt: 0, targetDuration: null, version: null, mainEnded: null, mainSeenAt: 0, mainMs: null, mainK: null,
                breakActive: false, breakEndedAt: 0, backup: null, backupFirst: null, backupDelivered: false, backupTried: new Set(), backupRounds: 0,
                backupWaitUntil: 0, backupPolling: false, codecMissing: 0
            };
        }
        return lane;
    }
    function tablePrune(lane, floor) {
        if (lane.low !== null && floor <= lane.low) return;
        // A normal poll advances by one or two numbers. Delete only those keys, without
        // scanning the whole retained history. On a seek or a large jump, bound work by the maps.
        const smallStep = lane.low !== null && floor - lane.low <= 4;
        for (const map of [lane.rows, lane.blanks, lane.hints, lane.clock, lane.pick, lane.hintPick, lane.tags]) {
            if (!map.size) continue;
            if (smallStep) {
                for (let k = lane.low; k < floor; k++) map.delete(k);
            } else {
                for (const k of map.keys()) if (k < floor) map.delete(k);
            }
        }
        lane.low = floor;
    }
    // A break: Twitch's ad marker, from its announcement (no ad segment yet) until the live stream runs again after the
    // ad (2 numbered segments after the last ad one; Twitch keeps the finished ad listed about 32 s more).
    function tableInBreak(parsed) {
        return parsed.hasAds && (!parsed.hasAdSegment || parsed.liveAfterAds < 2);
    }
    // Returns how many numbers the table did not have before. Look-ahead lines are taken only from a playlist out of a
    // break: in one, they may announce ad segments under live numbers. After the ad, while Twitch still lists it, the
    // page's look-ahead is the live stream's: without it, the player had none for 25 s and stopped 2 s to rebuffer.
    // tag: the stream the segments come from (one backup session and quality), for the cuts between streams.
    function tableAbsorb(lane, parsed, source, tag = source) {
        let added = 0;
        for (const item of parsed.items) {
            if (item.n === null || (lane.low !== null && item.n < lane.low) || (item.hint && tableInBreak(parsed))) continue;
            item.tag = tag;
            const map = item.hint ? lane.hints : lane.rows;
            let row = map.get(item.n);
            if (!row) {
                map.set(item.n, row = {});
                if (!item.hint) added++;
            }
            if (!row[source]) row[source] = item;
            if (!item.hint && (lane.top === null || item.n > lane.top)) lane.top = item.n;
            if (!item.hint && source === 'main') tableReach(lane, item.n);
        }
        return added;
    }
    // The last moment the page's own playlist has listed, live or ad: the table's clock. Nothing above it is given.
    function tableReach(lane, n) {
        if (lane.mainEdge === null || n > lane.mainEdge) lane.mainEdge = n;
    }
    // The page's ad segments, numbered as the moments they cover: Twitch's MEDIA-SEQUENCE counts them in line with the
    // live segments around them. Each one is answered with a blank video (AdSegmentCache), and given only when no stream
    // has its moment.
    function tableAbsorbBlanks(lane, parsed, now) {
        if (!Number.isFinite(parsed.mediaSequence)) {
            // No position for the table. The original ad addresses still need filtering.
            for (const item of parsed.items) if (item.n === null) AdSegmentCache.set(item.url, now);
            return;
        }
        let k = lane.mainK;
        if (k === null && parsed.firstLive) k = parsed.mediaSequence + parsed.firstLive.index - parsed.firstLive.n;
        for (const item of parsed.items) {
            if (item.hint) {
                if (item.n === null) AdSegmentCache.set(item.url, now);
                continue;
            }
            const position = parsed.mediaSequence + item.index;
            if (item.n !== null) {
                k = position - item.n;
                continue;
            }
            AdSegmentCache.set(item.url, now);
            if (k === null) continue;
            const v = position - k;
            if (!Number.isSafeInteger(position) || !Number.isSafeInteger(v) || v < 0) continue;
            tableReach(lane, v);
            if ((lane.low === null || v >= lane.low) && !lane.blanks.has(v)) lane.blanks.set(v, item);
        }
        if (parsed.lastLive) lane.mainK = parsed.mediaSequence + parsed.lastLive.index - parsed.lastLive.n;
    }
    // Before the stream's first ad: the page's playlist passes untouched, and the table notes what the player has, so
    // that the first table it gets continues it (same numbers, same dates).
    function tableObserve(url, parsed, streamInfo) {
        if (!parsed.ok || parsed.hasAds || parsed.hasAdSegment || parsed.unnumberedLive || !parsed.firstLive || !Number.isFinite(parsed.mediaSequence)) return;
        const lane = tableLane(streamInfo, url);
        lane.mainSeenAt = Date.now();
        if (parsed.targetDuration) lane.targetDuration = parsed.targetDuration;
        if (parsed.version) lane.version = parsed.version;
        lane.mainMs = parsed.mediaSequence;
        lane.mainK = parsed.mediaSequence + parsed.firstLive.index - parsed.firstLive.n;
        lane.offset = lane.mainK;
        lane.discSeq = parsed.discSeq;
        lane.cuts.clear();
        if (streamInfo.TableOffset == null) streamInfo.TableOffset = lane.mainK;
        for (const item of parsed.items) {
            if (item.hint || (lane.low !== null && item.n < lane.low)) continue;
            let row = lane.rows.get(item.n);
            if (!row) lane.rows.set(item.n, row = {});
            if (!row.main) row.main = item;
            lane.pick.set(item.n, 'main');
            if (!lane.clock.has(item.n) && Number.isFinite(item.pdt)) lane.clock.set(item.n, item.pdt);
            if (lane.top === null || item.n > lane.top) lane.top = item.n;
            tableReach(lane, item.n);
        }
        lane.servedFrom = parsed.firstLive.n;
        lane.servedTo = Math.max(lane.servedTo ?? -Infinity, parsed.lastLive.n);
        lane.lastMs = parsed.mediaSequence;
        tablePrune(lane, parsed.firstLive.n - 40);
    }
    // The playlist given to the player: at most 30 s of consecutive numbers, never starting below the last one given (a
    // number the player has passed is never listed again), numbered from the stream's offset (MEDIA-SEQUENCE = live
    // number + TableOffset: Twitch's own numbering before the first ad, so the player sees no change). A missing number
    // with later ones known is waited for only while a backup may still bring it, 4 s at most, then jumped over. Blank
    // numbers count only when allowBlank. Null without any number to give.
    function tableServe(streamInfo, lane, now, allowBlank) {
        const rows = lane.rows, blanks = lane.blanks;
        // The page's playlist sets the pace: a number above the last moment it has listed (mainEdge) is not given yet. A
        // backup only fills the moments the page has reached. Run ahead of the page, the player was left waiting for it
        // once the backup was let go (the bench on Twitch, 9 Dec 2026: 1.8 s of frozen picture), and a 360p backup polled every
        // second listed each new number first, so the player stayed in 360p 25 s after the ad.
        const cap = lane.mainEdge;
        const sourceOf = n => {
            const picked = lane.pick.get(n);
            if (picked) return picked;
            if (cap !== null && n > cap) return null;
            const row = rows.get(n);
            if (row) return row.main ? 'main' : 'backup';
            return allowBlank && blanks.has(n) ? 'blank' : null;
        };
        const segmentOf = (n, source) => source === 'blank' ? blanks.get(n) : rows.get(n)[source];
        const durOf = n => {
            const source = sourceOf(n);
            const segment = source && segmentOf(n, source);
            return segment && segment.dur > 0 ? segment.dur : 2;
        };
        const nextAbove = n => {
            let next = null;
            for (const map of [rows, blanks]) {
                for (const k of map.keys()) if (k > n && (next === null || k < next) && sourceOf(k)) next = k;
            }
            return next;
        };
        // No unpicked number beyond the page's edge can be served. Usually the edge itself is available.
        let top = cap !== null && sourceOf(cap) ? cap : null;
        if (top === null) {
            for (const map of [rows, blanks]) for (const k of map.keys()) if ((top === null || k > top) && sourceOf(k)) top = k;
        }
        if (top === null) return null;
        const resume = lane.rawServedTo !== null;
        let start;
        if (resume) {
            // After the page's own playlist was given (an opening ad with nothing else): numbers above all it gave, at
            // positions after its own.
            let floor = Math.max(lane.servedTo ?? -Infinity, lane.rawLiveTo ?? -Infinity);
            // MATTEO12SA 39.7.0: at the end of an opening ad the offset is still unknown, but the page's numbering
            // (mainK) already places its raw positions. Without it, the ad's blank numbers were listed again.
            const rawOffset = lane.offset ?? lane.mainK;
            if (rawOffset != null) floor = Math.max(floor, lane.rawServedTo - rawOffset);
            start = nextAbove(floor);
        } else if (lane.servedFrom === null) {
            start = top;
            while (sourceOf(start - 1)) start--;
        } else {
            start = sourceOf(lane.servedFrom) ? lane.servedFrom : nextAbove(lane.servedFrom);
        }
        if (start === null) return null;
        if (lane.skipTo != null) {
            if (start < lane.skipTo && sourceOf(lane.skipTo)) start = lane.skipTo;
            lane.skipTo = null;
        }
        let hi = start;
        while (sourceOf(hi + 1)) hi++;
        if (hi < top) {
            const canFill = tableWantsBackup(lane, now) &&
                (lane.backup ? lane.backupFirst === null || lane.backupFirst <= hi + 1 : lane.backupPolling);
            if (lane.holeAt !== hi + 1) {
                lane.holeAt = hi + 1;
                lane.holeSince = now;
            }
            if (!canFill || now - lane.holeSince >= 4000) {
                const next = nextAbove(hi);
                vaftLog('[AD DEBUG] Live table: numbers ' + (hi + 1) + ' to ' + (next - 1) + ' are in no stream' + (canFill ? ' after 4 s' : '') + ' — skipped');
                start = hi = next;
                while (sourceOf(hi + 1)) hi++;
                lane.holeAt = null;
            }
        } else {
            lane.holeAt = null;
        }
        let lo = hi, seconds = durOf(hi);
        while (lo > start && seconds + durOf(lo - 1) <= 30) {
            lo--;
            seconds += durOf(lo);
        }
        if (resume) {
            if (lane.offset == null) lane.offset = lane.rawServedTo + 1 - lo;
        } else if (lane.offset == null) {
            lane.offset = lane.mainK ?? streamInfo.TableOffset ?? (lane.mainMs !== null ? lane.mainMs - lo : 0);
        }
        if (streamInfo.TableOffset == null) streamInfo.TableOffset = lane.offset;
        let maxDur = 0;
        for (let n = lo; n <= hi; n++) maxDur = Math.max(maxDur, durOf(n));
        const ms = lo + lane.offset;
        const used = { main: 0, backup: 0, blank: 0, newBackup: 0, newBlank: 0 };
        const lines = [];
        let lastMap;
        for (let n = lo; n <= hi; n++) {
            let source = lane.pick.get(n);
            if (!source) {
                // A number already given as look-ahead keeps the stream it was announced from: the player may have it.
                const hinted = lane.hintPick.get(n);
                source = hinted && rows.get(n)?.[hinted] ? hinted : sourceOf(n);
                lane.pick.set(n, source);
                if (source === 'backup') used.newBackup++;
                if (source === 'blank') used.newBlank++;
            }
            let segment = segmentOf(n, source);
            // MATTEO12SA 39.7.0: the exact segment announced ahead, not only its kind of source: after a quality switch
            // between backups, the row may hold another backup's segment for that number. Its duration and date stay.
            // Only across two streams: the same stream's definitive segment (a cut, a new MAP, a new address) wins
            // over its own look-ahead. So does a new stream's segment with an explicit cut or another initialization
            // (Astra's patch, a cautious rule to check on Twitch's player).
            const announced = lane.hintPick.get(n) === source ? lane.hints.get(n)?.[source] : null;
            if (announced && announced.tag !== segment.tag && !segment.cut && announced.map === segment.map && announced.url !== segment.url) segment = { ...announced, dur: segment.dur, pdt: segment.pdt, cut: false };
            used[source]++;
            let tag = lane.tags.get(n);
            if (tag === undefined) lane.tags.set(n, tag = source === 'blank' ? 'blank' : segment.tag || source);
            const cut = n > lo && lane.tags.get(n - 1) !== tag;
            let t = lane.clock.get(n);
            if (t === undefined) {
                // One clock: the source's date while it follows the previous number's (1 s of tolerance), else carried on.
                const row = rows.get(n);
                const own = row && row.main && Number.isFinite(row.main.pdt) ? row.main.pdt : segment.pdt;
                const prev = lane.clock.get(n - 1);
                if (prev !== undefined) {
                    const expected = prev + Math.round(durOf(n - 1) * 1000);
                    t = Number.isFinite(own) && Math.abs(own - expected) <= 1000 ? own : expected;
                } else {
                    t = Number.isFinite(own) ? own : now;
                }
                lane.clock.set(n, t);
            }
            const newMap = source !== 'blank' && segment.map && segment.map !== lastMap;
            if (cut || (newMap && lastMap !== undefined) || (n > lo && segment.cut)) lane.cuts.add(n);
            // A cut at lo, before the window's first segment, is counted in DISCONTINUITY-SEQUENCE below, never written.
            if (n > lo && lane.cuts.has(n)) lines.push('#EXT-X-DISCONTINUITY');
            if (newMap) {
                lines.push('#EXT-X-MAP:' + segment.map);
                lastMap = segment.map;
            }
            lines.push('#EXT-X-PROGRAM-DATE-TIME:' + new Date(t).toISOString(), '#EXTINF:' + durOf(n).toFixed(3) + ',live', segment.url);
        }
        // MATTEO12SA 39.7.0: the window's first segment can follow, for the player, one that is no longer listed: the
        // last segment of the page's raw playlist (an opening ad), or the last one given before a skipped hole or before
        // skipTo. A change of stream there is a cut that already left the window: it counts in DISCONTINUITY-SEQUENCE.
        // Before, the page came back in the backup's or the blank's domain, and after an opening ad the count went back
        // to the first playlist's.
        if (resume) {
            if (lane.rawDomain != null) {
                const continues = lane.rawLastLive != null && lo === lane.rawLastLive + 1 && lane.tags.get(lo) === 'main';
                lane.discSeq = Math.max(lane.discSeq ?? 0, lane.rawDomain + (continues ? 0 : 1));
            }
            lane.rawServedTo = lane.rawLiveTo = lane.rawDomain = lane.rawLastLive = null;
        } else if (lane.servedTo !== null && lo > lane.servedTo) {
            // A change of stream, a cut the stream itself wrote before lo, or a new MAP (Astra's review: the same stream
            // can restart its encoder across the hole). One cut at most: lane.cuts is a set, and lo is new only once.
            const prevSource = lane.pick.get(lane.servedTo), firstSource = lane.pick.get(lo);
            const before = lane.tags.get(lane.servedTo) ?? (prevSource === 'main' ? 'main' : undefined);
            const first = segmentOf(lo, firstSource);
            const prev = prevSource && prevSource !== 'blank' ? rows.get(lane.servedTo)?.[prevSource] : null;
            const newMap = firstSource !== 'blank' && !!prev?.map && !!first?.map && prev.map !== first.map;
            if ((before !== undefined && before !== lane.tags.get(lo)) || first?.cut || newMap) lane.cuts.add(lo);
        }
        // Count actual cuts leaving the window, including a MAP change on the same source.
        // Iterate the small set of cuts, never a potentially large gap in live numbers.
        for (const n of lane.cuts) {
            if (n <= lo) {
                lane.discSeq++;
                lane.cuts.delete(n);
            }
        }
        const header = ['#EXTM3U', '#EXT-X-VERSION:' + Math.max(3, lane.version || 3), '#EXT-X-TARGETDURATION:' + Math.max(lane.targetDuration || 0, Math.ceil(maxDur)),
            '#EXT-X-MEDIA-SEQUENCE:' + ms];
        if (lane.discSeq > 0) header.push('#EXT-X-DISCONTINUITY-SEQUENCE:' + lane.discSeq);
        header.push('#EXT-X-TWITCH-LIVE-SEQUENCE:' + lo);
        const head = lane.mainHead;
        if (head) {
            if (Number.isFinite(head.elapsed) && head.firstN !== null) header.push('#EXT-X-TWITCH-ELAPSED-SECS:' + Math.max(0, head.elapsed + (lo - head.firstN) * 2).toFixed(3));
            if (Number.isFinite(head.total)) header.push('#EXT-X-TWITCH-TOTAL-SECS:' + head.total.toFixed(3));
            header.push(...head.lines);
        }
        lines.unshift(...header);
        // Twitch's look-ahead (2 segments): without it the player sits further from the live edge.
        for (let n = hi + 1; n <= hi + 2; n++) {
            const hint = lane.hints.get(n);
            if (!hint) break;
            let source = lane.hintPick.get(n);
            if (!source) {
                // A backup's look-ahead only in a break: announced after it, the number would stay on the backup (the
                // look-ahead keeps its stream), and so would the next ones it announces.
                if (!hint.main && !lane.breakActive) break;
                source = hint.main ? 'main' : 'backup';
                lane.hintPick.set(n, source);
            }
            if (!hint[source]) break;
            lines.push('#EXT-X-TWITCH-PREFETCH:' + hint[source].url);
        }
        if (lane.mainEnded !== null && hi >= lane.mainEnded) lines.push('#EXT-X-ENDLIST');
        tablePrune(lane, lo - 40);
        if (lane.servedTo === null || hi > lane.servedTo) lane.progressAt = now;
        lane.servedFrom = lo;
        lane.servedTo = Math.max(lane.servedTo ?? -Infinity, hi);
        lane.lastMs = ms;
        return { text: lines.join('\n') + '\n', lo, hi, used };
    }
    // The variant of a backup master for the player's quality: the same codec family only (a segment of another codec stops
    // the decoder), then the same resolution and frame rate, then the closest resolution.
    function tablePickVariant(master, want, upgradeFrom = null) {
        const lines = master.split(/\r?\n/);
        const family = videoCodecFamily(want.Codecs);
        const [width, height] = String(want.Resolution).split('x').map(Number);
        let best = null;
        for (let i = 0; i < lines.length - 1; i++) {
            const next = lines[i + 1].trim();
            if (!lines[i].startsWith('#EXT-X-STREAM-INF') || !next || next.startsWith('#')) continue;
            const attributes = parseAttributes(lines[i]);
            const resolution = attributes['RESOLUTION'];
            if (!resolution) continue;
            if (family !== 'unknown' && videoCodecFamily(attributes['CODECS']) !== family) continue;
            const [w, h] = String(resolution).split('x').map(Number);
            if (!(w > 0 && h > 0)) continue;
            // Filter before ranking: an oversized variant can be closer than a usable intermediate one.
            if (upgradeFrom !== null && !(h > upgradeFrom && h <= height)) continue;
            const score = attributes['FRAME-RATE'] == want.FrameRate ? 0 : 1;
            const delta = Math.abs(w * h - width * height);
            // Prefer a nearby resolution over matching fps at the cost of a much smaller picture.
            if (!best || delta < best.delta || (delta === best.delta && score < best.score)) best = { url: next, resolution, score, delta };
        }
        return best;
    }
    // A backup session of its own (token and usher master), kept in the stream's cache.
    async function openBackupSession(streamInfo, playerType, realFetch, table = true) {
        // Warm-up and the first ad poll share one request per stream and type.
        const opening = streamInfo.BackupOpening;
        const current = () => !streamInfo.Retired && opening.get(playerType) === request &&
            (table ? !streamInfo.TableDisabled : !streamInfo.IsShowingAd);
        if (opening.has(playerType)) return opening.get(playerType);
        const load = async () => {
            const response = await getAccessToken(streamInfo.ChannelName, playerType);
            if (response.status !== 200 || streamInfo.Retired) return null;
            const json = await response.json();
            const spat = json?.data?.streamPlaybackAccessToken || json?.streamPlaybackAccessToken;
            if (!spat?.value || !spat.signature) return null;
            // MATTEO12SA 39.1.1: the ad can end while the token or its JSON body is still in flight.
            if (!current()) return null;// session discarded before master
            const masterResponse = await fetchPlaylistWithin(realFetch, backupMasterUrl(streamInfo, spat), table ? 5000 : 8000);
            if (masterResponse.status !== 200) return null;
            const master = masterResponse.body;
            if (!current() || !master.trimStart().startsWith('#EXTM3U') || !/^#EXT-X-STREAM-INF:/m.test(master)) return null;
            delete streamInfo.BackupSessionAdSince[playerType];
            streamInfo.BackupEncodingsM3U8Cache[playerType] = master;
            streamInfo.BackupSessionStartedAt[playerType] = Date.now();
            return master;
        };
        const request = load();
        opening.set(playerType, request);
        try { return await request; }
        finally { if (opening.get(playerType) === request) opening.delete(playerType); }
    }
    function tableBackupTypes() {
        return PreferLowQualityBackup ? [...BackupPlayerTypes, 'autoplay'] : [...BackupPlayerTypes];
    }
    // Outside a break, every 30 s, the sessions of WarmBackupTypes are kept ready: token and master only. Their playlists
    // are never read before the break: Twitch puts a break in the sessions it is serving, and one never read is not one
    // (scamorza's rule). A session read in a break is spent, and opened again after it (tableBreakEnded).
    async function keepBackupsReady(streamInfo, realFetch) {
        if (!WarmBackupTypes?.length || streamInfo.ViewerAdFree || streamInfo.IsShowingAd ||
            streamInfo.Retired || streamInfo.WarmBackupBusy) return;
        const now = Date.now();
        if (now - streamInfo.WarmBackupCheckedAt < WarmBackupCheckMs) return;
        const table = LiveTable && !streamInfo.TableDisabled;
        streamInfo.WarmBackupBusy = true;
        streamInfo.WarmBackupCheckedAt = now;
        const report = vaftLog.debug ? [] : null;
        try {
            for (const playerType of WarmBackupTypes) {
                if (streamInfo.IsShowingAd || streamInfo.Retired || (table && streamInfo.TableDisabled)) break;
                const age = Date.now() - (streamInfo.BackupSessionStartedAt[playerType] || 0);
                if (streamInfo.BackupEncodingsM3U8Cache[playerType] && age < WarmBackupMaxAgeMs) continue;
                try {
                    const master = await openBackupSession(streamInfo, playerType, realFetch, table);
                    report?.push(playerType + (master ? ' opened' : ' not opened'));
                } catch (err) {
                    report?.push(playerType + ' error: ' + err.message);
                }
            }
        } finally {
            streamInfo.WarmBackupBusy = false;
        }
        if (report?.length) vaftLog('[AD DEBUG] Backups kept ready' +
            (table ? ' (token and master, playlist not read)' : '') + ': ' + report.join('; '));
    }
    // The next backup type for this table: its session (kept ready, or opened now) and its variant for the player's
    // quality. False once every type was tried.
    async function tableOpenBackup(streamInfo, lane, realFetch, generation) {
        const active = () => !streamInfo.Retired && !streamInfo.TableDisabled && lane.breakActive &&
            generation === lane.generation && tableWantsBackup(lane, Date.now());
        const want = streamInfo.Urls[lane.url];
        if (!want) return false;
        const types = tableBackupTypes();
        for (let index = 0; index < types.length; index++) {
            const playerType = types[index];
            if (!active()) return false;
            if (lane.backupTried.has(playerType)) continue;
            lane.backupTried.add(playerType);
            try {
                let master = streamInfo.BackupEncodingsM3U8Cache[playerType];
                const age = Date.now() - (streamInfo.BackupSessionStartedAt[playerType] || 0);
                const kept = !!master && age < WarmBackupMaxAgeMs;
                if (!kept) master = await openBackupSession(streamInfo, playerType, realFetch);
                if (!active()) return false;
                if (!master) {
                    vaftLog('[AD DEBUG] Live table: no ' + playerType + ' session');
                    continue;
                }
                const variant = tablePickVariant(master, want);
                if (!variant) {
                    lane.codecMissing++;
                    vaftLog('[AD DEBUG] Live table: ' + playerType + ' has no ' + videoCodecFamily(want.Codecs) + ' variant');
                    continue;
                }
                lane.backup = { playerType, url: variant.url, resolution: variant.resolution, index, lastLive: null, advancedAt: Date.now() };
                lane.backupFirst = null;
                (streamInfo.TableSpent || (streamInfo.TableSpent = new Set())).add(playerType);
                vaftLog('[AD DEBUG] Live table: backup ' + playerType + ' at ' + variant.resolution + (kept ? ' (session kept ready, ' + Math.round(age / 1000) + ' s old)' : ' (session opened now)'));
                return true;
            } catch (err) {
                vaftLog('[AD DEBUG] Live table: ' + playerType + ' error: ' + err.message);
            }
        }
        return false;
    }
    // A player in HEVC or AV1 cannot play the blank video (AVC): the page's master is turned to AVC and the player
    // reloaded onto it, as 38.5.0 did at every break of such a stream (scamorza/TwitchAdBlock and ryanbr saw Twitch's
    // Error #3000/#4000 otherwise). True while the player still has to move: nothing blank is given meanwhile.
    function tableMoveToAvc(streamInfo, lane, why) {
        const want = streamInfo.Urls[lane.url];
        const family = want ? videoCodecFamily(want.Codecs) : 'unknown';
        if (family !== 'hevc' && family !== 'av1') return false;
        // Never feed an AVC blank to an enhanced decoder, even on an enhanced-only master.
        if (!lane.breakActive || !streamInfo.IsShowingAd || !streamInfo.ModifiedM3U8) return true;
        if (!streamInfo.IsUsingModifiedM3U8) {
            streamInfo.IsUsingModifiedM3U8 = true;
            streamInfo.LastPlayerReload = Date.now();
            vaftLog('[AD DEBUG] Live table: ' + why + ' for a ' + family + ' player — it is reloaded in AVC');
            postMessage({ key: 'ReloadPlayer', kind: 'codec-avc' });
        }
        return true;
    }
    function tableWantsBackup(lane, now) {
        return now - lane.mainSeenAt < 12000 && (lane.breakActive ||
            (lane.tailGap && !!lane.backup && now - lane.breakEndedAt < 20000));
    }
    // MATTEO12SA 39.2.0: while autoplay is the only clean stream, sample an already-open
    // higher-quality session. Never block the low-quality poll or request another token here.
    async function tableCheckQuality(streamInfo, lane, low, realFetch) {
        const now = Date.now();
        const want = streamInfo.Urls[lane.url];
        if (!FullQualityFirst || !want || low.playerType !== 'autoplay' || low.resolution === want.Resolution ||
            !lane.breakActive || streamInfo.QualityCheck || now < (streamInfo.NextQualityCheck || 0)) return;
        const height = resolution => Number(String(resolution).split('x')[1]);
        const lowHeight = height(low.resolution);
        if (!(height(want.Resolution) > lowHeight)) return;
        const generation = lane.generation;
        const current = () => lane.backup === low && lane.breakActive && lane.generation === generation &&
            !streamInfo.Retired && !streamInfo.TableDisabled && tableWantsBackup(lane, Date.now());
        if (!current()) return;
        streamInfo.NextQualityCheck = now + 4000;
        streamInfo.QualityCheck = true;
        try {
            // 39.2.3: rotate only playable upgrades. On a priority turn stop at the first one.
            const turn = lane.qualityTurn || 0;
            const candidates = [];
            for (const playerType of BackupPlayerTypes) {
                const master = streamInfo.BackupEncodingsM3U8Cache[playerType];
                if (!master || !streamInfo.BackupSessionAdSince[playerType] ||
                    !(now - streamInfo.BackupSessionStartedAt[playerType] < WarmBackupMaxAgeMs)) continue;
                const choice = tablePickVariant(master, want, lowHeight);
                if (!choice) continue;
                candidates.push({ playerType, master, choice });
                if (turn % 2 === 0) break;
            }
            if (!candidates.length) return;
            const index = candidates.length > 1 ? 1 + Math.floor(turn / 2) % (candidates.length - 1) : 0;
            const { playerType, master, choice } = candidates[index];
            lane.qualityTurn = turn + 1;
            const response = await fetchPlaylistWithin(realFetch, choice.url, 2500);
            if (response.status !== 200 || !current()) return;
            const parsed = tableParse(response.body);
            if (!current() || streamInfo.BackupEncodingsM3U8Cache[playerType] !== master ||
                !parsed.ok || parsed.ended || parsed.unnumberedLive || !parsed.lastLive || tableBackupHasAd(parsed) ||
                parsed.lastLive.n < low.lastLive) return;
            // The two ends may overlap even when a discontinuity skips a number in between.
            // Validate the new part before adding anything to the table. Hints cannot fill a gap.
            let through = low.lastLive;
            for (const item of parsed.items) {
                if (item.hint || item.n === null || (through === low.lastLive && item.n <= through)) continue;
                if (item.n !== through + 1) return;
                through = item.n;
            }
            // Keep all previously listed numbers and hints. New ones carry the new source tag.
            tableAbsorb(lane, parsed, 'backup', 'backup ' + playerType + ' ' + choice.url);
            lane.backup = { playerType, url: choice.url, resolution: choice.resolution, index: BackupPlayerTypes.indexOf(playerType),
                lastLive: parsed.lastLive.n, advancedAt: Date.now() };
            lane.backupFirst = parsed.firstLive.n;
            lane.backupTried.delete('autoplay');
            delete streamInfo.BackupSessionAdSince[playerType];
            streamInfo.ActiveBackupPlayerType = playerType;
            vaftLog('Secours de meilleure qualité disponible (' + height(choice.resolution) + 'p, ' + playerType + ')', 'ok');
        } catch {
            vaftLog('[AD DEBUG] Higher-quality backup unavailable — keeping autoplay');
        } finally {
            streamInfo.QualityCheck = false;
        }
    }
    function tableBackupHasAd(parsed) {
        return tableInBreak(parsed) || (parsed.hasAdSegment && parsed.liveAfterAds < 2);
    }
    // Read one active backup at a time. After a break only an existing session may finish filling a real gap.
    async function tablePollBackup(streamInfo, lane, realFetch) {
        if (lane.backupPolling) return;
        const generation = lane.generation;
        const current = () => generation === lane.generation && !streamInfo.Retired &&
            !streamInfo.TableDisabled && tableWantsBackup(lane, Date.now());
        lane.backupPolling = true;
        const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
        try {
            while (current()) {
                if (!lane.backup) {
                    if (Date.now() < lane.backupWaitUntil) {
                        await sleep(500);
                        continue;
                    }
                    if (await tableOpenBackup(streamInfo, lane, realFetch, generation)) continue;
                    if (!current() || !lane.breakActive) break;
                    streamInfo.AllBackupsAdLaden = true;
                    // tableMoveToAvc also returns true to forbid blanks on an enhanced-only player.
                    // Without an AVC master, keep checking compatible sessions for the end of their own ad.
                    if (lane.codecMissing > 0 && streamInfo.ModifiedM3U8 && !streamInfo.IsUsingModifiedM3U8 &&
                        tableMoveToAvc(streamInfo, lane, 'no backup in its codec')) break;
                    lane.finishOpening?.();
                    lane.backupRounds++;
                    lane.backupTried.clear();
                    lane.codecMissing = 0;
                    // The sessions are kept, so that their own ad can end: the table takes their numbers then. One that has
                    // carried an ad for 60 s is replaced (KeepBackupSessions, 38.1.0): a new session opens with an ad of its own.
                    for (const playerType of tableBackupTypes()) {
                        const since = streamInfo.BackupSessionAdSince[playerType];
                        if (!KeepBackupSessions || (since && Date.now() - since >= BackupSessionMaxAdAgeMs)) {
                            streamInfo.BackupEncodingsM3U8Cache[playerType] = null;
                            delete streamInfo.BackupSessionAdSince[playerType];
                        }
                    }
                    lane.backupWaitUntil = Date.now() + 4000;
                    vaftLog('[AD DEBUG] Live table: every backup type has an ad — tried again in 4 s (round ' + lane.backupRounds + ')');
                    continue;
                }
                const backup = lane.backup;
                let parsed = null, transient = false;
                try {
                    const response = await fetchPlaylistWithin(realFetch, backup.url, 4000);
                    if (response.status === 200) parsed = tableParse(response.body);
                    // MATTEO12SA 39.7.0: no answer in time or a server error: maybe a passing fault, not a dead session.
                    else transient = response.timedOut === true || response.status === 0 || response.status === 429 || response.status >= 500;
                } catch (err) {
                    transient = true;
                    vaftLog('[AD DEBUG] Backup network failure: ' + backup.playerType + ' (' + err.name + ')');
                }
                if (!current()) break;
                if (lane.backup !== backup) continue;// quality improved during this read
                const simulatedAd = SimulatedAdsDepth > 0 && backup.index < SimulatedAdsDepth - 1;
                // A backup may retain the marker after its own ad, or lose it before its last ad segment.
                const ad = simulatedAd || (parsed && tableBackupHasAd(parsed));
                const last = parsed?.lastLive?.n;
                const valid = parsed?.ok && !parsed.ended && !parsed.unnumberedLive;
                const usable = valid && last != null;
                // MATTEO12SA 39.7.0: a valid answer, even an ad alone with no live number, ends a run of read failures
                // (Astra's review and patch).
                if (usable || (valid && ad)) lane.readFailures?.delete(backup.playerType);
                if (usable && !simulatedAd) tableAbsorb(lane, parsed, 'backup', 'backup ' + backup.playerType + ' ' + backup.url);
                if (ad && valid) {
                    if (usable && !simulatedAd && (lane.servedTo === null || last > lane.servedTo)) lane.finishOpening?.();
                    if (!streamInfo.LoggedBackupAdsByType) streamInfo.LoggedBackupAdsByType = new Set();
                    streamInfo.LoggedBackupAdsByType.add(backup.playerType);
                    if (!streamInfo.BackupSessionAdSince[backup.playerType]) streamInfo.BackupSessionAdSince[backup.playerType] = Date.now();
                    vaftLog('[AD DEBUG] Live table: backup ' + backup.playerType + ' carries an ad too — next type');
                    lane.backup = null;
                    continue;
                }
                if (usable && (backup.lastLive === null || last > backup.lastLive)) {
                    backup.lastLive = last;
                    backup.advancedAt = Date.now();
                }
                // A clean HTTP response alone is not evidence that video is arriving.
                // At an opening ad there may be no reference number from the page yet.
                const behind = lane.mainEdge === null || last < lane.mainEdge;
                const stale = behind && Date.now() - backup.advancedAt >= 6000;
                if (!usable || stale) {
                    // MATTEO12SA 39.7.0: a passing read failure moves on to the next type too, but keeps the session for
                    // a later round: a new session asks a new token, and often opens with an ad of its own. A second
                    // failure in a row, an answer that is no live playlist, or a stalled backup drops it (39.1.0 dropped
                    // it on the first failure). The session's age limit still applies (tableOpenBackup).
                    // A failure counts for the session it happened on: a new session starts again from none.
                    const failures = lane.readFailures || (lane.readFailures = new Map());
                    const session = streamInfo.BackupEncodingsM3U8Cache[backup.playerType];
                    const keep = transient && !stale && !!session && failures.get(backup.playerType) !== session;
                    if (keep) failures.set(backup.playerType, session);
                    else {
                        failures.delete(backup.playerType);
                        streamInfo.BackupEncodingsM3U8Cache[backup.playerType] = null;
                    }
                    vaftLog('[AD DEBUG] Live table: ' + backup.playerType + (stale ? ' stalled' : transient ? ' not read' + (keep ? ' (session kept for the next round)' : '') : ' unusable') + ' — next type');
                    lane.backup = null;
                    lane.backupFirst = null;
                    if (streamInfo.ActiveBackupPlayerType === backup.playerType) streamInfo.ActiveBackupPlayerType = null;
                    continue;
                }
                lane.finishOpening?.();
                lane.backupDelivered = true;
                delete streamInfo.BackupSessionAdSince[backup.playerType];
                lane.backupFirst = parsed.firstLive.n;
                if (lane.breakActive) {
                    streamInfo.ActiveBackupPlayerType = backup.playerType;
                    streamInfo.AllBackupsAdLaden = false;
                    if (backup.playerType === 'autoplay') {
                        if (!backup.checkAfter) backup.checkAfter = Date.now() + 4000;
                        if (Date.now() >= backup.checkAfter) tableCheckQuality(streamInfo, lane, backup, realFetch);
                    }
                }
                await sleep(1000);
            }
        } catch (err) {
            vaftLog('[AD DEBUG] Live table: backup reading stopped: ' + err.message);
        } finally {
            if (generation === lane.generation) {
                lane.backupPolling = false;
                lane.finishOpening?.();
            }
        }
    }
    function tableBreakStarted(streamInfo, textStr, now) {
        streamInfo.IsShowingAd = true;
        streamInfo.AdBreakStartedAt = now;
        streamInfo.IsMidroll = textStr.includes('"MIDROLL"') || textStr.includes('"midroll"');
        streamInfo.AllBackupsAdLaden = false;
        streamInfo.ActiveBackupPlayerType = null;
        streamInfo.LoggedBackupAdsByType = null;
        streamInfo.TableLoggedBlocked = false;
        streamInfo.TableLoggedBlank = false;
        streamInfo.TableBackupNumbers = 0;
        streamInfo.TableBlankNumbers = 0;
        streamInfo.TableBackupTypesUsed = new Set();
        vaftLog('[AD DEBUG] Ad detected — type: ' + (streamInfo.IsMidroll ? 'midroll' : 'preroll') + ', channel: ' + streamInfo.ChannelName + ', live table (signifiers: ' + getMatchedAdSignifiers(textStr).join(', ') + ')');
        vaftLog('Pub détectée sur ' + streamInfo.ChannelName + (streamInfo.IsMidroll ? ' (mid-roll)' : ' (pré-roll)'), 'info');
    }
    function tableBreakEnded(streamInfo, now) {
        const seconds = streamInfo.AdBreakStartedAt ? Math.round((now - streamInfo.AdBreakStartedAt) / 1000) : 0;
        streamInfo.IsShowingAd = false;
        streamInfo.ActiveBackupPlayerType = null;
        streamInfo.AllBackupsAdLaden = false;
        // A session read in a break is spent: Twitch would put the next break in it. Opened again before the next one.
        for (const playerType of streamInfo.TableSpent || []) streamInfo.BackupEncodingsM3U8Cache[playerType] = null;
        if (streamInfo.TableSpent) streamInfo.TableSpent.clear();
        streamInfo.WarmBackupCheckedAt = 0;
        streamInfo.BackupOpening.clear();
        // A quality abandoned during the break must not switch codecs on its next poll.
        for (const other of Object.values(streamInfo.TableLanes)) {
            if (other.breakActive) {
                other.breakActive = false;
                other.finishOpening?.();
                other.generation++;
                other.backupPolling = false;
                other.backup = null;
            }
        }
        streamInfo.BackupSessionAdSince = Object.create(null);
        vaftLog('[AD DEBUG] Live table: break over after ' + seconds + ' s; segments given from backups: ' + (streamInfo.TableBackupNumbers || 0) +
            ' (' + ([...(streamInfo.TableBackupTypesUsed || [])].join(', ') || 'none') + '), blank: ' + (streamInfo.TableBlankNumbers || 0));
        vaftLog('Fin de la pub (' + seconds + ' s de blocage)', 'info');
        if (streamInfo.IsUsingModifiedM3U8) {
            // The player was moved to AVC (no backup in its HEVC or AV1): only a reload brings its own quality back.
            streamInfo.IsUsingModifiedM3U8 = false;
            streamInfo.LastPlayerReload = Date.now();
            vaftLog('[AD DEBUG] Live table: break over — the player is reloaded in its own codec');
            postMessage({ key: 'ReloadPlayer', kind: 'codec-restore' });
        } else if (!NativeAdEnd) {
            postMessage({ key: 'ReloadPlayer', kind: 'forced-ad-end' });
        } else if (!streamInfo.TableBlankNumbers && streamInfo.TableBackupNumbers > 0) {
            // A break the backups carried whole ends with 38.3.0's check of the page ('post-ad', see doTwitchPlayerTask): a
            // player further behind live than a new one moves ahead in the video it has downloaded; a reload only past 7 s.
            // Without it, the player stayed 0.7 to 1.3 s further behind live than with 38.5.0 (the bench on Twitch, 9 Dec
            // 2026). After blank video the player keeps its place (see skipTo).
            postMessage({ key: 'ReloadPlayer', kind: 'post-ad', keepPlace: false });
        }
    }
    function tableLogBlank(streamInfo) {
        if (streamInfo.TableLoggedBlank) return;
        streamInfo.TableLoggedBlank = true;
        vaftLog('Aucun flux de secours sans pub pour l\'instant : les segments de pub sont retirés', 'warn');
    }
    // An opening ad with no number in any stream: the page's playlist is given with its ad segments answered by a blank
    // video and the ad's markers dropped. The table's numbering goes on above it. Null when its MEDIA-SEQUENCE would go
    // back for the player.
    function tableStripped(lane, textStr, parsed) {
        if (!Number.isFinite(parsed.mediaSequence) || (lane.lastMs !== null && parsed.mediaSequence < lane.lastMs)) return null;
        // MATTEO12SA 39.7.0: the discontinuity domain of the last segment the player gets here, and its live number if it
        // is live. The table's first window continues from them (see tableServe). A shorter playlist that ends before
        // the end already given leaves them as they are (Astra's review).
        const end = parsed.mediaSequence + parsed.segments - 1;
        if (lane.rawServedTo === null || end >= lane.rawServedTo) {
            let domain = parsed.discSeq, last = null;
            for (const item of parsed.items) {
                if (item.hint) continue;
                if (item.cut) domain++;
                last = item;
            }
            lane.rawDomain = domain;
            lane.rawLastLive = last ? last.n : null;
        }
        lane.rawServedTo = Math.max(lane.rawServedTo ?? -Infinity, end);
        if (parsed.lastLive) lane.rawLiveTo = Math.max(lane.rawLiveTo ?? -Infinity, parsed.lastLive.n);
        lane.lastMs = parsed.mediaSequence;
        return textStr.split(/\r?\n/).filter(line => !(line.startsWith('#EXT-X-DATERANGE') && /twitch-stitched-ad|twitch-ad-quartile/.test(line))).join('\n');
    }
    function tableWaitingPlaylist(lane) {
        return ['#EXTM3U', '#EXT-X-VERSION:' + (lane.version || 3), '#EXT-X-TARGETDURATION:' + (lane.targetDuration || 2),
            '#EXT-X-MEDIA-SEQUENCE:' + (lane.lastMs ?? lane.mainMs ?? 0), ''].join('\n');
    }
    async function serveLiveTable(url, textStr, realFetch, streamInfo, parsed) {
        const now = Date.now();
        const lane = tableLane(streamInfo, url);
        if (lane.discSeq === null) lane.discSeq = parsed.discSeq;
        lane.mainSeenAt = now;
        if (parsed.targetDuration) lane.targetDuration = parsed.targetDuration;
        if (parsed.version) lane.version = parsed.version;
        if (Number.isFinite(parsed.mediaSequence)) lane.mainMs = parsed.mediaSequence;
        // Twitch's lines about the playlist, for the table's: its seconds of stream are moved to the table's first number,
        // and its session lines are taken from a playlist without an ad.
        const head = lane.mainHead || (lane.mainHead = { firstN: null, elapsed: NaN, total: NaN, lines: [] });
        head.firstN = parsed.firstLive ? parsed.firstLive.n - parsed.firstLive.index : (lane.mainK !== null && Number.isFinite(parsed.mediaSequence) ? parsed.mediaSequence - lane.mainK : null);
        head.elapsed = parsed.elapsed;
        head.total = parsed.total;
        if (!parsed.hasAds && parsed.head.length) head.lines = parsed.head;
        const simulated = SimulatedAdsDepth > 0;
        if (simulated) {
            // The bench's simulated ad: the page's own segments stand for the ad, and so are what a blank would be.
            for (const item of parsed.items) {
                if (item.n === null || item.hint) continue;
                tableReach(lane, item.n);
                if (!lane.blanks.has(item.n) && (lane.low === null || item.n >= lane.low)) lane.blanks.set(item.n, item);
            }
        } else {
            tableAbsorb(lane, parsed, 'main');
            tableAbsorbBlanks(lane, parsed, now);
        }
        if (parsed.ended) lane.mainEnded = parsed.lastLive ? parsed.lastLive.n : lane.top;
        if (now - (streamInfo.TableAdCachePrunedAt || 0) > 60000) {
            streamInfo.TableAdCachePrunedAt = now;
            AdSegmentCache.forEach((at, key, map) => { if (at < now - 120000) map.delete(key); });
        }
        const adMarked = parsed.hasAds || simulated;
        // Old ad markers can disappear before the ad segments do. Require the same two
        // live segments as a marked break before ending it (or a real end of stream).
        const heldTail = lane.breakActive && !adMarked && !parsed.ended && parsed.hasAdSegment && parsed.liveAfterAds < 2;
        const inBreak = simulated || tableInBreak(parsed) || heldTail;
        if (inBreak && !lane.breakActive) {
            lane.breakActive = true;
            lane.generation++;
            lane.tailGap = false;
            lane.backupPolling = false;
            lane.backup = null;
            lane.backupFirst = null;
            lane.backupDelivered = false;
            lane.backupTried.clear();
            lane.backupRounds = 0;
            lane.qualityTurn = 0;
            lane.readFailures?.clear();
            lane.backupWaitUntil = 0;
            lane.codecMissing = 0;
            lane.progressAt = now;
            // Look-ahead lines noted before the ad may name its first segments.
            for (const map of [lane.hints, lane.hintPick]) for (const k of map.keys()) if (lane.servedTo === null || k > lane.servedTo) map.delete(k);
        } else if (!inBreak && lane.breakActive) {
            lane.breakActive = false;
            lane.finishOpening?.();
            lane.justEndedWithAds = parsed.hasAdSegment;
            lane.breakEndedAt = now;
            lane.tailGap = !!lane.backup && lane.servedTo !== null && parsed.lastLive !== null &&
                parsed.lastLive.n - parsed.liveAfterAds + 1 > lane.servedTo + 1;
            // A player held on blank video up to the ad's end goes straight to the live stream's first segment after it: the
            // blank numbers before it leave the playlist (MEDIA-SEQUENCE raised), as 38.4.0's release does. Left in, Twitch's
            // player kept the frozen picture 4 s more (the bench on Twitch, 9 Dec 2026: the ad on every stream).
            if (parsed.hasAdSegment && parsed.lastLive) {
                const first = parsed.lastLive.n - parsed.liveAfterAds + 1;
                if (lane.pick.get(first - 1) === 'blank') lane.skipTo = first;
            }
        }
        // The stream's break ends when no quality the player read in the last 6 s is still in it: one look at another
        // quality without the ad (the bench on Twitch, 9 Dec 2026: the page's own 360p, left clean, read 6 s into the ad)
        // does not end it.
        const otherInBreak = Object.values(streamInfo.TableLanes).some(other => other !== lane && other.breakActive && now - other.mainSeenAt < 6000);
        if (inBreak && !streamInfo.IsShowingAd) tableBreakStarted(streamInfo, textStr, now);
        else if (!inBreak && streamInfo.IsShowingAd && !otherInBreak) tableBreakEnded(streamInfo, now);
        if (!parsed.hasAdSegment) lane.justEndedWithAds = false;
        if (!adMarked && !heldTail) {
            // A segment already intercepted by the worker is not evidence that an ad reached
            // the player. Keep the alarm available for a later unprotected playlist.
            if (!lane.justEndedWithAds && parsed.hasAdSegment && parsed.items.some(item =>
                item.n === null && !item.hint && (!item.url.startsWith('https://') || !AdSegmentCache.has(item.url)))) {
                reportUnmarkedAdSegments(textStr, streamInfo);
            }
            keepBackupsReady(streamInfo, realFetch);
        }
        if (!lane.breakActive && !tableWantsBackup(lane, now)) lane.backup = null;
        if (tableWantsBackup(lane, now)) tablePollBackup(streamInfo, lane, realFetch);
        // MATTEO12SA: one deadline shared by overlapping requests. Wake immediately on usable video,
        // exhaustion, or cancellation. An ad-only response is not a successful opening.
        if (inBreak && lane.backupPolling && !lane.backupDelivered) {
            const generation = lane.generation;
            if (!lane.openingWait) {
                lane.openingWait = new Promise(resolve => {
                    const finish = () => {
                        if (lane.finishOpening !== finish) return;
                        clearTimeout(timer);
                        lane.finishOpening = lane.openingWait = null;
                        lane.backupDelivered = true;
                        resolve();
                    };
                    const timer = setTimeout(finish, lane.top === null ? 3000 : 1500);
                    lane.finishOpening = finish;
                });
            }
            await lane.openingWait;
            if (streamInfo.Retired || streamInfo.TableDisabled || !lane.breakActive || generation !== lane.generation) {
                return lane.lastText || tableWaitingPlaylist(lane);
            }
        }
        // Blank video only once no backup can give the next numbers: every type carries an ad, none is being looked for,
        // or nothing came for 6 s.
        const t = Date.now();
        let allowBlank = inBreak && (!!streamInfo.AllBackupsAdLaden || (!lane.backup && !lane.backupPolling) || lane.top === null || t - lane.progressAt >= 6000);
        if (allowBlank && tableMoveToAvc(streamInfo, lane, 'blank video')) allowBlank = false;
        const out = tableServe(streamInfo, lane, t, allowBlank);
        if (!out) {
            let text = lane.lastText || textStr;
            const waitForCodec = (parsed.hasAdSegment || inBreak) && tableMoveToAvc(streamInfo, lane, 'an ad with nothing to replace it');
            if (waitForCodec && !lane.lastText) {
                // At a cold start no safe previous window exists. Keep polling, without ad URLs or ad init data.
                text = tableWaitingPlaylist(lane);
            } else if ((parsed.hasAdSegment || inBreak) && !waitForCodec) {
                const raw = tableStripped(lane, textStr, parsed);
                if (raw !== null) text = raw;
                if (inBreak) tableLogBlank(streamInfo);
            }
            postMessage({ key: 'UpdateAdBlockBanner', liveTable: true, isMidroll: streamInfo.IsMidroll, hasAds: streamInfo.IsShowingAd, isStrippingAdSegments: inBreak, numStrippedAdSegments: 0, activeBackupPlayerType: null, allBackupsAdLaden: !!streamInfo.AllBackupsAdLaden });
            return text;
        }
        if (!lane.breakActive && lane.tailGap && lane.servedTo >= lane.mainEdge) {
            lane.tailGap = false;
            lane.backup = null;
        }
        if (out.used.newBackup > 0) {
            streamInfo.TableBackupNumbers = (streamInfo.TableBackupNumbers || 0) + out.used.newBackup;
            if (lane.backup) streamInfo.TableBackupTypesUsed?.add(lane.backup.playerType);
            if (inBreak && !streamInfo.TableLoggedBlocked && lane.backup) {
                streamInfo.TableLoggedBlocked = true;
                const low = lane.backup.playerType === 'autoplay';
                vaftLog(low ? 'Aucun flux propre en qualité source, passage en ' + String(lane.backup.resolution).split('x')[1] + 'p' : 'Pub bloquée, flux de secours : ' + lane.backup.playerType, low ? 'warn' : 'ok');
            }
        }
        if (out.used.newBlank > 0) {
            streamInfo.TableBlankNumbers = (streamInfo.TableBlankNumbers || 0) + out.used.newBlank;
            if (inBreak) tableLogBlank(streamInfo);
        }
        // Keep the opt-out and the deduplicated slot log working after the first break too.
        if (parsed.slots.length) out.text = out.text.replace('#EXTM3U\n', () => '#EXTM3U\n' + parsed.slots.join('\n') + '\n');
        lane.lastText = out.text;
        if (vaftLog.debug && (lane.breakActive || t - lane.breakEndedAt < 40000)) {
            vaftLog('[AD DEBUG] Live table ' + url.split('?')[0].slice(-18) + (inBreak ? ' break' : ' after') + ': ' + out.lo + '..' + out.hi +
                ' main ' + out.used.main + ' backup ' + out.used.backup + '(+' + out.used.newBackup + ') blank ' + out.used.blank + '(+' + out.used.newBlank + ')' +
                ' | page ' + (parsed.firstLive ? parsed.firstLive.n + '..' + parsed.lastLive.n : '-') + ' ads ' + parsed.items.filter(i => i.n === null && !i.hint).length +
                ' edge ' + lane.mainEdge + ' top ' + lane.top + ' K ' + lane.mainK + ' ms ' + parsed.mediaSequence +
                ' | backup ' + (lane.backup ? lane.backup.playerType + ' ' + lane.backup.resolution : '-') + (lane.backupPolling ? ' polling' : '') +
                ' | hi ' + (out.text.trim().split('\n').filter(l => l && l[0] !== '#').pop() || '').split('?')[0].slice(-46));
        }
        postMessage({
            key: 'UpdateAdBlockBanner',
            isMidroll: streamInfo.IsMidroll,
            hasAds: streamInfo.IsShowingAd,
            liveTable: true,
            isStrippingAdSegments: inBreak && out.used.newBlank > 0,
            numStrippedAdSegments: 0,
            activeBackupPlayerType: streamInfo.ActiveBackupPlayerType,
            allBackupsAdLaden: !!streamInfo.AllBackupsAdLaden
        });
        return out.text;
    }
    // 39.5.0: one entry point for liveness, diagnostics and dispatch. A normal live poll
    // scans the markers once, and never needs the compatibility engine.
    async function processPlaylist(url, textStr, realFetch) {
        const streamInfo = StreamInfosByUrl[url];
        if (!streamInfo) return untrackedPlaylist(url, textStr, Date.now());// MATTEO12SA: a playlist the engine does not track
        streamInfo.LastSeenAt = Date.now();
        if (HasTriggeredPlayerReload) {
            HasTriggeredPlayerReload = false;
            streamInfo.LastPlayerReload = Date.now();
        }
        // Detection diagnostic: if Twitch shuts a stream down (anti-ad-block detection
        // response observed in field reports), the m3u8 transitions to a stream-end shape
        // — `EXT-X-ENDLIST` present and no `#EXTINF:` segment lines. Log once per stream
        // session so users / bug reporters can include the transition timestamp in repros.
        if (!streamInfo.LoggedOfflineTransition && textStr.includes('#EXT-X-ENDLIST') && !textStr.includes('#EXTINF:')) {
            streamInfo.LoggedOfflineTransition = true;
            vaftLog('[AD DEBUG] Stream ended / offline shape detected — m3u8 has #EXT-X-ENDLIST with no segments. Possible Twitch detection response, broadcaster ended stream, or natural end-of-broadcast');
        }
        if (vaftLog.debug && !streamInfo.HasCheckedUnknownTags) {
            streamInfo.HasCheckedUnknownTags = true;
            const unknownAdTags = textStr.match(/#EXT[^:\n]*(?:ad|cue|scte|sponsor)[^:\n]*/gi);
            if (unknownAdTags) {
                const unknown = unknownAdTags.filter(t => !AdSignifiers.some(s => s && t.includes(s)));
                if (unknown.length > 0) {
                    vaftLog('[AD DEBUG] Unknown ad-related tags found: ' + [...new Set(unknown)].join(', '));
                }
            }
        }
        if (!LiveTable || streamInfo.TableDisabled) {
            return processM3U8(url, textStr, realFetch, streamInfo, hasAdTags(textStr) || SimulatedAdsDepth > 0);
        }
        const parsed = tableParse(textStr);
        if (!parsed.ok) return textStr;
        const marked = parsed.hasAds || SimulatedAdsDepth > 0;
        if (parsed.unnumberedLive) {
            // Switch before absorbing any video or opening more table sessions, even before the first ad.
            // MATTEO12SA 39.7.0: a player already given the table's playlists has its numbering and its discontinuity
            // count, which Twitch's raw playlists do not continue (both can be lower). It starts again on a new player
            // instance, once: the table stays off for this stream.
            const tableServed = Object.values(streamInfo.TableLanes || {}).some(lane => lane.servedTo !== null && lane.lastText !== null);
            streamInfo.TableDisabled = true;
            for (const lane of Object.values(streamInfo.TableLanes || {})) lane.finishOpening?.();
            streamInfo.WarmBackupCheckedAt = 0;
            streamInfo.BackupOpening.clear();
            streamInfo.TableLanes = null;
            streamInfo.TableSpent?.clear();
            vaftLog('Numérotation du direct absente, passage au moteur 38.5.0', 'warn');
            if (tableServed) {
                streamInfo.LastPlayerReload = Date.now();
                postMessage({ key: 'ReloadPlayer', kind: 'engine-switch' });
            }
            return processM3U8(url, textStr, realFetch, streamInfo, marked);
        }
        if (streamInfo.TableActive || marked) {
            streamInfo.TableActive = true;
            return serveLiveTable(url, textStr, realFetch, streamInfo, parsed);
        }
        tableObserve(url, parsed, streamInfo);
        // Keep the first requests for the player itself. A break can still request help immediately.
        streamInfo.firstMediaAt ??= Date.now();
        if (Date.now() - streamInfo.firstMediaAt >= 1800) keepBackupsReady(streamInfo, realFetch);
        rememberCleanPlaylist(streamInfo, textStr);
        sendPlaylistState(streamInfo);
        return textStr;
    }
    function parseAttributes(str) {
        if (!str) return {};
        // Normalize: always pass only attribute section
        if (str.charCodeAt(0) === 35) { // '#'
            const idx = str.indexOf(':');
            if (idx !== -1) str = str.slice(idx + 1);
        }
        return Object.fromEntries(
            str.split(/(?:^|,)((?:[^=]*)=(?:"[^"]*"|[^,]*))/)
            .filter(Boolean)
            .map(x => {
                const idx = x.indexOf('=');
                const key = x.substring(0, idx);
                const value = x.substring(idx + 1);
                const num = Number(value);
                return [key, Number.isNaN(num) ? value.startsWith('"') ? JSON.parse(value) : value : num];
            }));
    }
    // Request a playback access token from Twitch GQL using the given player type
    function getAccessToken(channelName, playerType) {
        const body = {
            operationName: 'PlaybackAccessToken',
            variables: {
                isLive: true,
                login: channelName,
                isVod: false,
                vodID: "",
                playerType: playerType,
                // MATTEO12SA 38.5.0: mobile_feed belongs to the Android app, and is asked for as it.
                platform: playerType == 'autoplay' || playerType == 'mobile_feed' ? 'android' : 'web'
            },
            extensions: {
                persistedQuery: {
                    version:1,
                    sha256Hash:"ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9"
                }
            }
        };
        // MATTEO12SA 38.5.0 (BackupAsOwnViewer): the backup asks as a viewer of its own. Twitch decides the ad when a
        // session is created, for the viewer who asks: with the page's login, device ID and integrity token, a backup got
        // the page's own ad, on every player type (scamorza/TwitchAdBlock, issue 24, 6 Dec 2026; the user's case). Refused
        // that way (an answer other than 200, no token in it, or a token that may not watch: a stream for subscribers only),
        // this type's token is asked again as before, with the page's identity, and so for 10 min. A network error or a
        // time-out is not asked again: the search goes on with the next type, as before.
        if (!BackupAsOwnViewer || Date.now() - (AnonymousRefusedAt[playerType] || 0) < 10 * 60 * 1000) return gqlRequest(body, false);
        return gqlRequest(body, true).then(async response => {
            const text = response.status === 200 ? await response.text() : '';
            let json = null;
            try { json = JSON.parse(text); } catch {}
            const spat = json?.data?.streamPlaybackAccessToken || json?.streamPlaybackAccessToken;
            let forbidden = false;
            try { forbidden = JSON.parse(spat.value).authorization.forbidden === true; } catch {}
            if (spat && !forbidden) {
                return new Response(text, { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            AnonymousRefusedAt[playerType] = Date.now();
            vaftLog('[AD DEBUG] Backup token (' + playerType + ') refused to a viewer of its own (' + (forbidden ? 'may not watch' : 'HTTP ' + response.status) + ') — asked with the page identity, and so for 10 min');
            return gqlRequest(body, false);
        });
    }
    // MATTEO12SA 38.5.0: the usher address of a backup master. With BackupAsOwnViewer it is a playback session of its own
    // (new play_session_id and p): the page's were reused, so to Twitch the page and its backups were one session.
    function backupMasterUrl(streamInfo, spat) {
        const urlInfo = new URL('https://usher.ttvnw.net/api/' + (V2API ? 'v2/' : '') + 'channel/hls/' + streamInfo.ChannelName + '.m3u8' + streamInfo.UsherParams);
        urlInfo.searchParams.set('sig', spat.signature);
        urlInfo.searchParams.set('token', spat.value);
        if (BackupAsOwnViewer) {
            urlInfo.searchParams.set('play_session_id', Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join(''));
            urlInfo.searchParams.set('p', String(Math.floor(Math.random() * 9999999)));
        }
        return urlInfo.href;
    }
    // Send a GQL request to Twitch via the main thread (workers can't make credentialed requests)
    // MATTEO12SA 38.5.0: ownViewer (BackupAsOwnViewer, see getAccessToken): only the Client-ID, the client version and a
    // device ID of the backup's own, never the page's login (Authorization), integrity token or session. The page's
    // request carries no cookie either (another origin, default credentials).
    function gqlRequest(body, ownViewer) {
        if (!GQLDeviceID) {
            GQLDeviceID = '';
            const dcharacters = 'abcdefghijklmnopqrstuvwxyz0123456789';
            const dcharactersLength = dcharacters.length;
            for (let i = 0; i < 32; i++) {
                GQLDeviceID += dcharacters.charAt(Math.floor(Math.random() * dcharactersLength));
            }
        }
        if (ownViewer && !BackupDeviceID) {
            BackupDeviceID = Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
            vaftLog('[AD DEBUG] Backup tokens asked as a viewer of its own (own device ID, no login headers)');
        }
        let headers = ownViewer ? {
            'Client-ID': ClientID,
            'X-Device-Id': BackupDeviceID,
            ...(ClientVersion && {'Client-Version': ClientVersion})
        } : {
            'Client-ID': ClientID,
            'X-Device-Id': GQLDeviceID,
            'Authorization': AuthorizationHeader,
            ...(ClientIntegrityHeader && {'Client-Integrity': ClientIntegrityHeader}),
            ...(ClientVersion && {'Client-Version': ClientVersion}),
            ...(ClientSession && {'Client-Session-Id': ClientSession})
        };
        return new Promise((resolve, reject) => {
            const requestId = Math.random().toString(36).substring(2, 15);
            const fetchRequest = {
                id: requestId,
                url: 'https://gql.twitch.tv/gql',
                options: {
                    method: 'POST',
                    body: JSON.stringify(body),
                    headers
                }
            };
            const timeoutId = setTimeout(() => {
                if (pendingFetchRequests.has(requestId)) {
                    pendingFetchRequests.delete(requestId);
                    reject(new Error('FetchRequest timed out'));
                }
            }, 15000);
            pendingFetchRequests.set(requestId, {
                resolve,
                reject,
                timeoutId
            });
            postMessage({
                key: 'FetchRequest',
                value: fetchRequest
            });
        });
    }
    let playerForMonitoringBuffering = null;
    // MATTEO12SA: limits of the 'untracked-ads' reloads a worker asks for (see planUntrackedAdReload), kept on the page:
    // a reload can bring a new worker, whose own state starts again, so a stream the engine can never register would
    // otherwise reload the player every few seconds for the whole ad. One reload per 30 s and two per 10 minutes, then
    // one warning per 10 minutes.
    const untrackedReloadTimes = [];
    let untrackedReloadWarnedAt = 0;
    function allowUntrackedReload(now) {
        while (untrackedReloadTimes.length > 0 && now - untrackedReloadTimes[0] > 600000) {
            untrackedReloadTimes.shift();
        }
        if (untrackedReloadTimes.length > 0 && now - untrackedReloadTimes[untrackedReloadTimes.length - 1] < 30000) return false;
        if (untrackedReloadTimes.length >= 2) {
            if (now - untrackedReloadWarnedAt >= 600000) {
                untrackedReloadWarnedAt = now;
                vaftLog('Une pub passe par un flux que le script ne suit pas, et 2 rechargements du lecteur n\'ont pas suffi : recharge l\'onglet (F5)', 'warn');
            }
            return false;
        }
        untrackedReloadTimes.push(now);
        vaftLog('Pub dans un flux que le script ne suivait pas : rechargement du lecteur (' + untrackedReloadTimes.length + '/2 en 10 min)', 'warn');
        return true;
    }
    const playerBufferState = {
        channelName: null,
        hasStreamStarted: false,
        position: 0,
        bufferedPosition: 0,
        bufferDuration: 0,
        numSame: 0,
        fixAttempts: 0,
        lastFixTime: 0,
        isLive: true,
        lastBackupSwitchAt: 0,
        lastReloadAt: 0,
        recoveryReloadUsed: false,
        userPauseIntent: false,
        loggedPauseIntent: false,
        weJustPaused: 0,
        inAdBreak: false,
        allBackupsAdLaden: false,// MATTEO12SA: the worker found no clean backup type in this break, see the loading-circle check
        vaftEverUnmuted: false,
        lastReloadPath: null,// MATTEO12SA: page of the last reload done by the script, see checkDeadPlayer
        lastUserInputAt: 0,// MATTEO12SA: last click, drag, wheel or key aimed at the player, see trackUserInput
        lastOwnVolumeChangeAt: 0,// MATTEO12SA: the script's own mute/unmute around a reload, not the user's
        userMuteIntent: false,// MATTEO12SA: the user muted the player themselves
        userPausedByInput: false// MATTEO12SA: the current pause follows the user's own input
    };
    // MATTEO12SA: the user's own mute and pause, after Helli24/TwitchAdSolutions v68.9.1 (also in rrro0orrr 68.5.45).
    // A mute/unmute or a pause of the player's <video> within 1.5 s of input aimed at the player (click, drag or wheel
    // on the player, or one of Twitch's player keys outside a text field: mute button, volume slider, "m", space, "k",
    // arrows) is the user's choice; changes without such input are Twitch's own (autoplay policy, silent re-mute after
    // a reload) or the script's (its own mute and unmute around a reload are ignored). Upstream treated every mute on a hard reload as Twitch's
    // silent re-mute once the script had unmuted once, so a mute set by the user was undone after the next ad.
    // Media events do not bubble: listened to in the capture phase on document.
    const UserInputWindowMs = 1500;
    // Every mute/unmute done by the script goes through here, so trackUserInput never takes it for the user's.
    function setMutedByScript(video, muted) {
        playerBufferState.lastOwnVolumeChangeAt = Date.now();
        playerBufferState.lastOwnMuted = muted;// MATTEO12SA 39.7.0: see trackUserInput
        video.muted = muted;
    }
    function trackUserInput() {
        const inPlayer = (el) => !!el && typeof el.closest === 'function' && !!el.closest('.video-player, [data-a-target="video-player"]');
        const isTextField = (el) => !!el && (el.isContentEditable === true || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || ''));
        // MATTEO12SA 39.7.0: the kind of the last input too. The wheel is input on the player, but never mutes by itself
        // (see volumechange).
        const mark = kind => {
            playerBufferState.lastUserInputAt = Date.now();
            playerBufferState.lastUserInputKind = kind;
        };
        const markPointer = (e) => { if (inPlayer(e.target)) mark('pointer'); };
        document.addEventListener('pointerdown', markPointer, true);
        document.addEventListener('pointerup', markPointer, true);
        document.addEventListener('pointermove', (e) => { if (e.buttons) markPointer(e); }, true);// volume slider drag
        document.addEventListener('wheel', (e) => { if (inPlayer(e.target)) mark('wheel'); }, { capture: true, passive: true });
        // Keys: any key on a focused player control (Enter, Space), Twitch's mute and pause shortcuts outside a text
        // field, and Space or the arrows only while nothing else has the focus: on a focused button, link or list
        // outside the player they act on that control, not on the player.
        const playerKeys = ['m', 'M', 'k', 'K', 'MediaPlayPause', 'AudioVolumeMute'];
        const pageKeys = [' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
        document.addEventListener('keydown', (e) => {
            const target = e.target;
            const nothingFocused = target === document.body || target === document.documentElement;
            if (inPlayer(target) || (!isTextField(target) && !e.ctrlKey && !e.metaKey && !e.altKey
                && (playerKeys.includes(e.key) || (nothingFocused && pageKeys.includes(e.key))))) {
                mark('key');
            }
        }, true);
        document.addEventListener('volumechange', (e) => {
            try {
                const now = Date.now();
                const target = e.target;
                // MATTEO12SA 39.7.0: the volume of the player's own video at its previous change, whatever its element (a
                // reload can bring a new one).
                let previousVolume;
                if (target instanceof HTMLVideoElement && target === getOwnPlayerVideo()) {
                    previousVolume = playerBufferState.ownVolume;
                    playerBufferState.ownVolume = target.volume;
                }
                // MATTEO12SA 39.7.0: within 1 s of the script's own mute or unmute, only that state is the script's. The
                // other one, right after the viewer's input, is the viewer's (a mute just after the script's unmute).
                if ((now - playerBufferState.lastOwnVolumeChangeAt < 1000 && target?.muted === playerBufferState.lastOwnMuted) ||
                    now - playerBufferState.lastUserInputAt > UserInputWindowMs) return;
                if (!(target instanceof HTMLVideoElement) || playerBufferState.userMuteIntent === target.muted) return;
                // The player's own <video> (a separate ad video is not always marked yet, e.g. on a VOD).
                if (target !== getOwnPlayerVideo()) return;
                // MATTEO12SA 39.7.0: after the mouse wheel alone, a change of mute that keeps the volume is not the
                // viewer's: the wheel never mutes, and Twitch's re-mute after a reload keeps the volume. A volume wheel
                // (FFZ) changes the volume on its way to 0. Previous volume unknown: in doubt, the viewer's, as before.
                if (playerBufferState.lastUserInputKind === 'wheel' && previousVolume !== undefined && target.volume === previousVolume && target.volume > 0) return;
                playerBufferState.userMuteIntent = target.muted;
                vaftLog('[AD DEBUG] User ' + (target.muted ? 'muted' : 'unmuted') + ' the player — ' + (target.muted ? 'reloads keep it muted' : 'silent re-mute recovery active again'));
            } catch {}
        }, true);
    }
    // MATTEO12SA: dead-player recovery. A reload by the script can leave the player dead: Twitch's error screen with
    // its code ("(Erreur 2000)" in French, "(Error #4000)" in English, e.g. "No playable format" on 1440p HEVC), or a
    // live video still empty (readyState 0, nothing buffered). Upstream dropped every reload request while the player
    // looked paused, and a player stopped by an error looks paused, so nothing replaced it until the page was
    // reloaded by hand (field logs: Helli24 v68.12.0, xBandaku 68.5.43). The player is replaced with a new instance and
    // a new token ('error-recovery') when the error screen has been up for 2 s, or the video has stayed empty for 8 s
    // and at least 15 s after the reload. Only after a reload by the script in the last 60 s on the same page (or,
    // for the error screen, during an ad break): a problem unrelated to the script is left alone. Limits: 15 s
    // between attempts, two per 10 minutes, then one line. The code is read from the text between parentheses, so
    // the check does not depend on the language of the Twitch interface.
    const PlayerErrorCodePattern = /\(\D{0,30}?([1-5]000)\)/;
    const deadPlayerState = { since: 0, recoveries: [], gaveUpAt: 0 };
    function findPlayerErrorCode() {
        const gate = document.querySelector('[data-a-target="player-overlay-content-gate"]');
        const match = gate ? PlayerErrorCodePattern.exec(gate.textContent || '') : null;
        return match ? match[1] : null;
    }
    function checkDeadPlayer(player, isLive) {
        try {
            const now = Date.now();
            const video = player?.getHTMLVideoElement?.();
            const code = isLive ? findPlayerErrorCode() : null;
            const empty = isLive && !!video && video.isConnected && !video.ended && video.readyState === 0 && video.buffered.length === 0;
            const sinceReload = playerBufferState.lastReloadAt ? now - playerBufferState.lastReloadAt : Infinity;
            const afterOurReload = sinceReload <= 60000 && playerBufferState.lastReloadPath === location.pathname;
            // With the background-quality guard switched off, Twitch itself keeps a restarted player idle in a hidden tab.
            const idleByTwitch = isPageHidden() && !pageReportedVisible;
            // A video the user paused can also hold no data: it is left alone (the error screen is acted on either way).
            const dead = (code && (afterOurReload || playerBufferState.inAdBreak)) || (empty && afterOurReload && !idleByTwitch && !playerBufferState.userPausedByInput);
            if (!dead || document.pictureInPictureElement) {
                deadPlayerState.since = 0;
                return;
            }
            if (!deadPlayerState.since) deadPlayerState.since = now;
            const deadFor = now - deadPlayerState.since;
            if (code ? deadFor < 2000 : (deadFor < 8000 || sinceReload < 15000)) return;
            if (skipRepairOffline()) return;// MATTEO12SA 38.2.0: kept for when the network is back
            const recoveries = deadPlayerState.recoveries;
            while (recoveries.length > 0 && now - recoveries[0] > 600000) recoveries.shift();
            if (recoveries.length > 0 && now - recoveries[recoveries.length - 1] < 15000) return;
            const what = code ? 'erreur ' + code : 'lecteur vide';
            if (recoveries.length >= 2) {
                if (now - deadPlayerState.gaveUpAt >= 600000) {
                    deadPlayerState.gaveUpAt = now;
                    vaftLog('Le lecteur ne repart toujours pas (' + what + ') : recharge la page (F5)', 'warn');
                }
                return;
            }
            recoveries.push(now);
            deadPlayerState.since = 0;
            vaftLog('[AD DEBUG] Dead player (' + what + ', readyState=' + (video ? video.readyState : '?') + ', last reload ' + (sinceReload / 1000).toFixed(1) + 's ago, ad break: ' + (playerBufferState.inAdBreak ? 'yes' : 'no') + ') — replacing it [' + recoveries.length + '/2 in 10 min]');
            vaftLog('Le lecteur est bloqué (' + what + ') : nouveau rechargement', 'warn');
            doTwitchPlayerTask(false, true, 'error-recovery');
        } catch (err) {
            vaftLog('[AD DEBUG] Dead-player check failed: ' + err.message);
        }
    }
    // MATTEO12SA: late-start recovery, after Helli24/TwitchAdSolutions v68.6.0 and v68.9.0.
    // A userscript manager does not guarantee document-start. When Twitch created its player worker before the
    // hook replaced window.Worker, that worker never runs hookWorkerFetch: no ad is detected on the whole page.
    // The monitor compares the live player's worker with the hooked ones. If it is a stranger after 5 s of
    // playback: one hard player reload (Twitch then usually builds a new worker through the hook), and if that
    // is not enough, one page reload, at most once per 10 minutes per tab (sessionStorage), so it cannot loop.
    // Opt-out of the page reload: localStorage 'matteo12sa_unhookedPageReload' = 'false'.
    const unhookedWorkerState = { worker: null, firstSeenAt: 0, reloads: 0, gaveUp: false, loggedNoWorkerRef: false };
    const UnhookedPageReloadKey = 'matteo12sa_unhookedPageReloadAt';
    function tryUnhookedPageReload() {
        try {
            if (localStorage.getItem('matteo12sa_unhookedPageReload') === 'false') return 'désactivé par réglage';
            const lastAt = parseInt(sessionStorage.getItem(UnhookedPageReloadKey)) || 0;
            if (Date.now() - lastAt < 10 * 60 * 1000) return 'page déjà rechargée il y a ' + Math.round((Date.now() - lastAt) / 1000) + ' s';
            sessionStorage.setItem(UnhookedPageReloadKey, String(Date.now()));
        } catch (err) {
            return 'stockage indisponible';
        }
        vaftLog('Le blocage n\'a pas pu se brancher sur le lecteur : rechargement de la page', 'warn');
        location.reload();
        return null;
    }
    function checkUnhookedPlayerWorker(player, isLive) {
        try {
            const worker = player?.core?.worker;
            const video = player?.getHTMLVideoElement?.();
            if (player?.core && !worker && !unhookedWorkerState.loggedNoWorkerRef) {
                unhookedWorkerState.loggedNoWorkerRef = true;
                vaftLog('[AD DEBUG] player.core.worker not found — unhooked-worker check inactive');
            }
            // Live only: on a VOD the ad filter does not go through the worker, and a reload would move the playhead.
            if (!isLive || !worker || typeof worker.postMessage !== 'function' || hookedTwitchWorkers.has(worker) ||
                !video || !video.isConnected || video.readyState < 1 || video.paused || video.ended ||
                isPageHidden() || document.pictureInPictureElement || playerBufferState.userPauseIntent) {
                unhookedWorkerState.worker = null;
                unhookedWorkerState.firstSeenAt = 0;
                return;
            }
            if (unhookedWorkerState.worker !== worker) {
                unhookedWorkerState.worker = worker;
                unhookedWorkerState.firstSeenAt = Date.now();
                return;
            }
            if (Date.now() - unhookedWorkerState.firstSeenAt < 5000 || unhookedWorkerState.gaveUp) return;
            if (skipRepairOffline()) return;// MATTEO12SA 38.2.0: no attempt spent offline, the page reload included
            if (unhookedWorkerState.reloads >= 1) {
                unhookedWorkerState.gaveUp = true;
                const skipped = tryUnhookedPageReload();
                if (skipped) vaftLog('Le blocage n\'est pas actif sur cette page (' + skipped + '). Recharge la page pour l\'activer.', 'warn');
                return;
            }
            unhookedWorkerState.reloads++;
            unhookedWorkerState.firstSeenAt = Date.now();
            vaftLog('Le script a démarré après le lecteur : rechargement du lecteur pour activer le blocage', 'warn');
            doTwitchPlayerTask(false, true, 'worker-recovery');
        } catch (err) {
            vaftLog('[AD DEBUG] Unhooked-worker check failed: ' + err.message);
        }
    }
    // Poll the player state to detect and fix buffering caused by ad stream switching
    function monitorPlayerBuffering() {
        // MATTEO12SA: arm a fallback tick first, so an exception anywhere below cannot end the monitor for the rest of the
        // page; the normal tick scheduled at the end replaces it (Helli24 v68.12.1 schedules the successor first too).
        clearTimeout(monitorPlayerBuffering.timer);
        monitorPlayerBuffering.timer = setTimeout(monitorPlayerBuffering, PlayerBufferingDelay * 3);
        // Fresh player lookup every tick (avoids stale ref when Twitch restarts its own player)
        playerForMonitoringBuffering = null;
        {
            const playerAndState = getPlayerAndState();
            if (playerAndState && playerAndState.player && playerAndState.state) {
                playerForMonitoringBuffering = {
                    player: playerAndState.player,
                    state: playerAndState.state
                };
                checkUnhookedPlayerWorker(playerAndState.player, playerAndState.state.props?.content?.type === 'live');// MATTEO12SA
                checkDeadPlayer(playerAndState.player, playerAndState.state.props?.content?.type === 'live');// MATTEO12SA
                const video = playerAndState.player.getHTMLVideoElement?.();
                // MATTEO12SA A35: remember a stalled live video even while the next range is still downloading.
                // Keep watching that same stall briefly across the end of the break, never a new video.
                const gap = playerBufferState.adGap;
                const table = playerBufferState.tableBreak;
                const continuing = table && gap && gap.video === video && Date.now() - playerBufferState.lastBackupSwitchAt < 6000;
                if ((playerBufferState.inAdBreak || continuing) && playerAndState.state.props?.content?.type === 'live' &&
                    video && video.readyState < 3 && !video.seeking && !video.paused && !video.ended &&
                    !playerBufferState.userPauseIntent && !isOfflineNow() && (table || video.buffered.length > 1)) {
                    if (!gap || gap.video !== video || gap.time !== video.currentTime) {
                        playerBufferState.adGap = { video, time: video.currentTime, since: Date.now() };
                    } else if (!gap.moved && Date.now() - gap.since >= (table ? 1200 : 4000) &&
                        jumpPastHole(playerAndState.player, table)) {
                        gap.moved = true;
                        gap.time = video.currentTime;
                        playerBufferState.adStallStartAt = 0;
                    }
                } else playerBufferState.adGap = null;
                if (video && !video.__tasIntentHooked) {
                    video.__tasIntentHooked = true;
                    const isCurrentVideo = () => {
                        const current = playerForMonitoringBuffering?.player?.getHTMLVideoElement?.();
                        return video.isConnected !== false && (!current || current === video);
                    };
                    video.addEventListener('pause', () => {
                        // A detached element can still dispatch a queued event after a player swap.
                        if (!isCurrentVideo() || video.ended) return;
                        const notOurPause = !playerBufferState.weJustPaused || (Date.now() - playerBufferState.weJustPaused) > 2000;
                        if (notOurPause) {
                            playerBufferState.userPauseIntent = true;
                        }
                        // MATTEO12SA: the user's pause = not the script's (reload teardown) and right after their input.
                        playerBufferState.userPausedByInput = notOurPause && Date.now() - playerBufferState.lastUserInputAt <= UserInputWindowMs;
                    });
                    video.addEventListener('play', () => {
                        if (!isCurrentVideo()) return;
                        playerBufferState.userPauseIntent = false;
                        playerBufferState.userPausedByInput = false;// MATTEO12SA
                        playerBufferState.loggedPauseIntent = false;
                    });
                }
            }
        }
        if (playerForMonitoringBuffering) {
            try {
                const player = playerForMonitoringBuffering.player;
                const state = playerForMonitoringBuffering.state;
                if (!player.core) {
                    playerForMonitoringBuffering = null;
                } else if (state.props?.content?.type === 'live' && !player.isPaused() && !player.getHTMLVideoElement()?.ended && (player.getHTMLVideoElement()?.readyState ?? 0) >= 1 && playerBufferState.lastFixTime <= Date.now() - PlayerBufferingMinRepeatDelay && !isActivelyStrippingAds && !playerBufferState.inAdBreak && (!playerBufferState.lastReloadAt || Date.now() - playerBufferState.lastReloadAt >= 15000) && (!playerBufferState.lastBackupSwitchAt || Date.now() - playerBufferState.lastBackupSwitchAt >= 10000)) {
                    const m3u8Url = player.core?.state?.path;
                    if (m3u8Url) {
                      const lastSlash = m3u8Url.lastIndexOf('/');
                      const queryStart = m3u8Url.indexOf('?', lastSlash);
                      const fileName = m3u8Url.substring(lastSlash + 1, queryStart !== -1 ? queryStart : undefined);
                      if (fileName?.endsWith('.m3u8')) {
                          const channelName = fileName.slice(0, -5);
                          if (playerBufferState.channelName != channelName) {
                              playerBufferState.channelName = channelName;
                              playerBufferState.hasStreamStarted = false;
                              playerBufferState.hasHadData = false;// MATTEO12SA 38.1.1: a new channel's player has had no data yet
                              playerBufferState.numSame = 0;
                              playerBufferState.fixAttempts = 0;
                              playerBufferState.recoveryReloadUsed = false;
                              playerBufferState.userPauseIntent = false;
                              playerBufferState.userPausedByInput = false;// MATTEO12SA
                              playerBufferState.loggedPauseIntent = false;
                          }
                      }
                    }
                    if (player.getState() === 'Playing') {
                        playerBufferState.hasStreamStarted = true;
                    }
                    const position = player.core?.state?.position;
                    const bufferedPosition = player.core?.state?.bufferedPosition;
                    const bufferDuration = player.getBufferDuration();
                    // video.currentTime is the source of truth for actual playback progress —
                    // player.core.state.position updates in batches on reload-heavy channels
                    // (see PR #183 commit msg), so it can appear frozen for ~12s even while
                    // the video element is advancing smoothly. Used in the stall trigger below
                    // alongside state.position so a real stall (BOTH frozen) is required to
                    // fire, not just a batch-update lull in state.position.
                    const videoEl = player.getHTMLVideoElement?.();
                    const videoCurrentTime = videoEl?.currentTime;
                    if (position !== undefined && bufferedPosition !== undefined) {
                        // NOTE: This could be improved. It currently lets the player fully eat the full buffer before it triggers pause/play
                        // Skip the buffer-stall check entirely while the <video> element isn't actively
                        // trying to play. Two states this catches:
                        //   readyState < 2 (HAVE_CURRENT_DATA) — MSE init / seek in flight / fresh post-
                        //     reload load. currentTime and state.position are both genuinely 0 here, but
                        //     it's an initialization state, not a stall — escalating would loop reloads.
                        //   videoEl.paused === true — the outer block already gates on
                        //     player.isPaused()===false, but the IVS player wrapper and the underlying
                        //     <video>.paused can disagree briefly during reload teardown / autoplay-policy
                        //     mute toggles. When <video>.paused is true the player isn't trying to play
                        //     so "stalled" is the wrong word.
                        // Hold counters (don't increment, don't reset): a real stall sequence interrupted
                        // by a brief init dip resumes counting on the next active poll.
                        const playerNotActivelyPlaying = videoEl && (videoEl.readyState < 2 || videoEl.paused);
                        // FFZ's audio compressor wraps player.load() and creates a fresh <video>
                        // element on every load (src/sites/shared/player.jsx replaceVideoElement).
                        // Twitch's playback-monitor then snaps the new element to "buffered region
                        // 0.04xxx" while the buffer rebuilds. During that brief ramp-up window,
                        // currentTime plateaus and state.position is also at its post-reload reset
                        // — exactly the positionFrozen pattern. Detect the swap by element identity
                        // and treat it like a fresh reload (clear counters, set the recovery flag
                        // so the next active poll grants grace).
                        if (videoEl && playerBufferState.videoElement && playerBufferState.videoElement !== videoEl) {
                            playerBufferState.numSame = 0;
                            playerBufferState.fixAttempts = 0;
                            playerBufferState.recoveryReloadUsed = false;
                        }
                        playerBufferState.videoElement = videoEl;
                        // Stall trigger: position-frozen check now requires BOTH state.position
                        // AND video.currentTime unchanged. If currentTime is advancing the player
                        // is playing fine and we should not "fix" anything — the false-fires
                        // were causing user-visible 8s-cadence abrupts on low-latency / post-
                        // quality-change states.
                        const positionFrozen = (playerBufferState.position == position) &&
                            (playerBufferState.videoCurrentTime === undefined || playerBufferState.videoCurrentTime === videoCurrentTime);
                        if (playerNotActivelyPlaying || isOfflineNow()) {// MATTEO12SA 38.2.0: offline, a stall is the network's
                            // Skip — neither increment nor reset, just hold state.
                        } else if (playerBufferState.hasStreamStarted &&
                            // Tighten to AND: a real stall is BOTH frozen position AND a draining buffer.
                            // Field reports on Firefox at live edge showed the OR form firing during normal
                            // thin-buffer breathing (~1-2s buffered, currentTime briefly idle waiting on a
                            // segment fetch) — pause/play would then knock the player back to readyState=1
                            // and currentTime=0, snowballing into a self-reinforcing reload cascade. With
                            // AND, real stalls (frozen + buffer drained below DangerZone) still fire on the
                            // same poll cadence; healthy thin-buffer feeds no longer trip it.
                            (positionFrozen && bufferDuration < PlayerBufferingDangerZone)  &&
                            playerBufferState.bufferedPosition == bufferedPosition &&
                            playerBufferState.bufferDuration >= bufferDuration &&
                            (position != 0 || bufferedPosition != 0 || bufferDuration != 0)
                        ) {
                            playerBufferState.numSame++;
                            // 39.1.0, approach of ryanbr 68.5.125 (MIT): use elapsed time too.
                            if (playerBufferState.numSame === 1) playerBufferState.frozenSince = Date.now();
                            if (playerBufferState.numSame >= PlayerBufferingSameStateCount && Date.now() - playerBufferState.frozenSince >= 4000) {
                                playerBufferState.fixAttempts++;
                                // Cap: at most ONE reload per recovery window. After reloading once,
                                // stay on pause/play until playback recovers. Prevents reload cascades.
                                const wouldEscalate = playerBufferState.fixAttempts >= 3;
                                const escalateToReload = wouldEscalate && (DisableReloadCap || !playerBufferState.recoveryReloadUsed);
                                const reloadCapNote = wouldEscalate && !escalateToReload ? ' (reload cap reached, pause/play only — set twitchAdSolutions_disableReloadCap=true to bypass)' : (escalateToReload ? ' (escalating to reload)' : '');
                                vaftLog('Attempt to fix buffering position:' + playerBufferState.position + ' bufferedPosition:' + playerBufferState.bufferedPosition + ' bufferDuration:' + playerBufferState.bufferDuration + reloadCapNote);
                                // One remedy at a time: after a successful seek, allow playback to resume.
                                const video = player.getHTMLVideoElement?.();
                                const jumped = jumpPastHole(player);
                                if (video) {
                                    vaftLog('[AD DEBUG] Video state: readyState=' + video.readyState + ' networkState=' + video.networkState + ' buffered=' + (video.buffered.length > 0 ? video.buffered.end(video.buffered.length - 1).toFixed(1) : 0) + ' currentTime=' + video.currentTime.toFixed(1) + ' paused=' + video.paused);
                                }
                                if (!jumped) doTwitchPlayerTask(!escalateToReload, escalateToReload);
                                playerBufferState.lastFixTime = Date.now();
                                playerBufferState.numSame = 0;
                                if (!jumped && escalateToReload) {
                                    playerBufferState.fixAttempts = 0;
                                    playerBufferState.recoveryReloadUsed = true;
                                }
                            }
                        } else {
                            playerBufferState.numSame = 0;
                            playerBufferState.fixAttempts = 0;
                            playerBufferState.recoveryReloadUsed = false;
                        }
                        playerBufferState.position = position;
                        playerBufferState.videoCurrentTime = videoCurrentTime;
                        playerBufferState.bufferedPosition = bufferedPosition;
                        playerBufferState.bufferDuration = bufferDuration;
                    } else {
                        playerBufferState.numSame = 0;
                    }
                }
            } catch (err) {
                vaftLog('Erreur dans la surveillance du lecteur (elle continue) : ' + err, 'error');// MATTEO12SA 38.1.1: in French
                playerForMonitoringBuffering = null;
            }
        }
        // Post-break video-wedge recovery (mirrors GosuDRM/TTV-AB _checkPostBreakWedge, v12.0.0):
        // the "frozen video with running audio after an ad break" case (often after switching tabs and
        // coming back). The playhead keeps ADVANCING (audio clock alive) but the decoder stops emitting
        // frames — so a currentTime-based freeze check is structurally blind to it. Detect it directly by
        // decoded-frame count: arm a watch on the ad→no-ad edge, then flag ticks where currentTime advanced
        // but getVideoPlaybackQuality().totalVideoFrames did not. Escalate pause/play, then hard reload.
        // twitchAdSolutions_disablePostBreakWedge=true to disable.
        {
            const wedgeInAd = !!playerBufferState.inAdBreak;
            // Arm on the break-end edge (was in ad, now not) — start a bounded ~40-tick watch window.
            if (playerBufferState.wedgePrevInAdBreak && !wedgeInAd) {
                playerBufferState.wedgeEvalsRemaining = 40;
                playerBufferState.wedgeLastTime = -1;
                playerBufferState.wedgeLastFrames = -1;
                playerBufferState.wedgeEvidence = 0;
                playerBufferState.wedgeHealthy = 0;
                playerBufferState.wedgeActions = 0;
            }
            playerBufferState.wedgePrevInAdBreak = wedgeInAd;
            // MATTEO12SA: Chromium stops decoding the video of a hidden tab (outside picture-in-picture) while the
            // sound and currentTime go on, which looks exactly like a wedge: a stream playing fine in the background
            // got a pause/play and then a hard reload, and stayed stopped until the tab was shown. Hidden ticks are
            // skipped and the frame baseline and evidence are dropped, so the first visible ticks do not compare
            // frames across the hidden span; the watch window is not used up meanwhile.
            // Same fix as xBandaku/TwitchAdSolutions 68.5.49 (issue 74, seen live on Chrome).
            const wedgeTabHidden = isPageHidden() && !document.pictureInPictureElement;
            if (wedgeTabHidden) {
                playerBufferState.wedgeLastTime = -1;
                playerBufferState.wedgeLastFrames = -1;
                playerBufferState.wedgeEvidence = 0;
                playerBufferState.wedgeHealthy = 0;
            }
            if (!DisablePostBreakWedge && !wedgeInAd && (playerBufferState.wedgeEvalsRemaining || 0) > 0
                && !playerBufferState.userPauseIntent && playerForMonitoringBuffering
                && playerForMonitoringBuffering.state?.props?.content?.type === 'live' && !wedgeTabHidden) {
                try {
                    const wv = playerForMonitoringBuffering.player?.getHTMLVideoElement?.();
                    // Only evaluable when the element is actively presenting: playing, has a video track,
                    // decoded metadata, and exposes the playback-quality API. Otherwise wait (don't burn budget).
                    if (wv && !wv.ended && !wv.paused && wv.videoWidth > 0 && (wv.readyState ?? 0) >= 2
                        && typeof wv.getVideoPlaybackQuality === 'function') {
                        let totalFrames = -1;
                        try { totalFrames = Number(wv.getVideoPlaybackQuality()?.totalVideoFrames); } catch {}
                        if (Number.isFinite(totalFrames) && totalFrames >= 0) {
                            const t = wv.currentTime || 0;
                            const prevT = playerBufferState.wedgeLastTime;
                            const prevF = playerBufferState.wedgeLastFrames;
                            playerBufferState.wedgeLastTime = t;
                            playerBufferState.wedgeLastFrames = totalFrames;
                            // Need a baseline AND real playhead advance (a frozen playhead is a different case —
                            // here we specifically want time-moving-but-frames-flat).
                            if (prevT >= 0 && prevF >= 0 && t > prevT + 0.3) {
                                playerBufferState.wedgeEvalsRemaining--;
                                const framesDelta = totalFrames - prevF;
                                if (framesDelta < 0) {
                                    // Frame counter went backwards → media element was re-instantiated (a
                                    // reload). Rebaselined above; don't count this boundary as evidence.
                                    playerBufferState.wedgeEvidence = 0;
                                    playerBufferState.wedgeHealthy = 0;
                                } else if (framesDelta >= 5) {
                                    // Decoder healthy — producing frames. Disarm after a few healthy ticks.
                                    playerBufferState.wedgeEvidence = 0;
                                    playerBufferState.wedgeHealthy = (playerBufferState.wedgeHealthy || 0) + 1;
                                    if (playerBufferState.wedgeHealthy >= 3) playerBufferState.wedgeEvalsRemaining = 0;
                                } else if (framesDelta <= 1) {
                                    // Wedge evidence — playhead advanced but ~no new frames.
                                    playerBufferState.wedgeHealthy = 0;
                                    playerBufferState.wedgeEvidence = (playerBufferState.wedgeEvidence || 0) + 1;
                                    if (playerBufferState.wedgeEvidence >= 6 && !isOfflineNow()) {// MATTEO12SA 38.2.0: acted on once back online
                                        playerBufferState.wedgeEvidence = 0;
                                        playerBufferState.wedgeActions = (playerBufferState.wedgeActions || 0) + 1;
                                        const wedgeReload = playerBufferState.wedgeActions >= 2;// nudge first, reload if it recurs
                                        const recentReload = playerBufferState.lastReloadAt && (Date.now() - playerBufferState.lastReloadAt) < 15000;
                                        vaftLog('[AD DEBUG] Post-break video wedge — playhead advancing at ' + t.toFixed(1) + 's but only ' + Math.max(0, framesDelta) + ' decoded frame(s) over ' + (t - prevT).toFixed(1) + 's (audio-alive/video-frozen after break) — ' + (wedgeReload ? 'hard reload' : 'pause/play nudge') + ' (mirrors TTV-AB v12.0.0)');
                                        if (wedgeReload) {
                                            playerBufferState.wedgeEvalsRemaining = 0;
                                            if (!recentReload) {
                                                doTwitchPlayerTask(false, true, 'early', false, false, 'image figée après la pub');
                                            } else {
                                                vaftLog('[AD DEBUG] Post-break wedge reload SUPPRESSED — a reload fired <15s ago; relying on it');
                                            }
                                        } else {
                                            doTwitchPlayerTask(true, false);
                                        }
                                        playerBufferState.lastFixTime = Date.now();
                                    }
                                } else {
                                    // Ambiguous (2-4 frames): neither clearly healthy nor wedged — reset the
                                    // healthy streak but keep any accumulated evidence (matches TTV-AB).
                                    playerBufferState.wedgeHealthy = 0;
                                }
                            }
                        }
                    }
                } catch {}
            }
        }
        // Loading-circle health check: during an ad strip+recovery loop the normal buffer monitor
        // is gated off (isActivelyStrippingAds), so a visibly stalled player would otherwise wait
        // for the worker's poll-based early reload (~10s). This catches the visible stall ~3s after
        // it starts and triggers a reload directly, eliminating most of the loading-circle window.
        if (isActivelyStrippingAds && playerForMonitoringBuffering) {
            try {
                const player = playerForMonitoringBuffering.player;
                const video = player?.getHTMLVideoElement?.();
                if (video && !video.ended && !playerBufferState.userPauseIntent) {
                    // Track whether the player has ever had data — distinguishes a real stall
                    // (had data, lost data) from initial player init (never had data yet).
                    // Without this, fresh page load + preroll causes PR #96 to misfire repeatedly
                    // because readyState=0 is normal during init.
                    if (video.readyState >= 3) {
                        playerBufferState.hasHadData = true;
                    }
                    const isStalled = video.readyState < 3 && (video.paused || video.networkState === 2);
                    const stallReloadCooldown = 15000;
                    const cooldownExpired = !playerBufferState.lastAdStallReloadAt || (Date.now() - playerBufferState.lastAdStallReloadAt) > stallReloadCooldown;
                    // Don't fire loading-circle reload if ANY reload happened recently — readyState=0
                    // is the expected transient state during a reload's MediaSource teardown. Without
                    // this, an early-reload in flight can trigger a redundant loading-circle reload.
                    const recentReload = playerBufferState.lastReloadAt && (Date.now() - playerBufferState.lastReloadAt) < stallReloadCooldown;
                    // MATTEO12SA: not while every backup type carries ads: a reload would only start another preroll.
                    if (isStalled && cooldownExpired && !recentReload && playerBufferState.hasHadData && !playerBufferState.allBackupsAdLaden && !isOfflineNow()) {// MATTEO12SA 38.2.0: offline, the stall is the network's
                        if (!playerBufferState.adStallStartAt) {
                            playerBufferState.adStallStartAt = Date.now();
                        } else if ((Date.now() - playerBufferState.adStallStartAt) > 3000) {
                            vaftLog('[AD DEBUG] Loading circle detected during ad break (' + ((Date.now() - playerBufferState.adStallStartAt) / 1000).toFixed(1) + 's stall, readyState=' + video.readyState + ') — early reload');
                            playerBufferState.lastAdStallReloadAt = Date.now();
                            playerBufferState.adStallStartAt = 0;
                            // Hard reload: a stuck media player needs its MediaSource rebuilt, not just an m3u8 refetch.
                            doTwitchPlayerTask(false, true, 'early', false, false, 'chargement bloqué pendant la pub');
                        }
                    } else if (!isStalled) {
                        playerBufferState.adStallStartAt = 0;
                    }
                }
            } catch {}
        } else if (!isActivelyStrippingAds && playerBufferState.adStallStartAt) {
            playerBufferState.adStallStartAt = 0;
        }
        const isLive = playerForMonitoringBuffering?.state?.props?.content?.type === 'live';
        if (playerBufferState.isLive && !isLive) {
            updateAdblockBanner({
                hasAds: false
            });
        }
        playerBufferState.isLive = isLive;
        // Force immediate tick when tab becomes visible so stalls are caught fast on return
        if (typeof document !== 'undefined' && !monitorPlayerBuffering.visibilityHooked) {
            monitorPlayerBuffering.visibilityHooked = true;
            document.addEventListener('visibilitychange', () => {
                if (!isPageHidden() && !monitorPlayerBuffering.pendingTick) {
                    monitorPlayerBuffering.pendingTick = true;
                    setTimeout(() => { monitorPlayerBuffering.pendingTick = false; monitorPlayerBuffering(); }, 100);
                }
            });
        }
        // Catch persistent ad-break overlays (e.g. "taking an ad break / stick around")
        // even after hasAds has transitioned to false. updateAdblockBanner only calls
        // hideTwitchAdOverlays during the active ad break; some overlays have their own
        // lifecycle and stay visible afterwards. Running here on every monitor tick
        // (1-3s cadence) keeps them hidden without a dedicated interval.
        try { hideTwitchAdOverlays(); } catch {}
        // Visibility-aware backoff: poll 3x slower when tab is hidden (but NOT during PiP — user is still watching).
        // Exception: don't back off during an active ad break — hidden-tab recovery (backup search → reload) is
        // already slowed by browser timer clamping; the 3x backoff compounds the "stuck loading until refocus"
        // stall some users hit when a break starts on a backgrounded tab (issue #129). Workaround, not a full fix:
        // background media deprioritization is browser-level. Negligible cost — only polls faster while hidden + in-break.
        const shouldThrottle = typeof document !== 'undefined' && isPageHidden() && !document.pictureInPictureElement && !playerBufferState.inAdBreak;
        const nextDelay = shouldThrottle ? PlayerBufferingDelay * 3 : PlayerBufferingDelay;
        // MATTEO12SA: keep a single polling chain. Upstream starts one more chain on every tab return (the forced tick above), so the checks pile up during a session.
        clearTimeout(monitorPlayerBuffering.timer);
        monitorPlayerBuffering.timer = setTimeout(monitorPlayerBuffering, nextDelay);
    }
    // document.querySelector('video') returns the first <video> in the DOM, which since
    // July 2026 can be a separate Twitch ad element beside the player or in chat (#249).
    // Skip anything the guard below has marked, so mute/playbackRate work always lands on
    // the real player instead of being aimed at — or skipped because of — an ad element.
    // MATTEO12SA 38.1.1: inside Twitch's player box first, so a video elsewhere on the page is never taken for the
    // player's (same idea as ryanbr 68.5.12); the whole page only while there is no player box.
    function getPlayerVideoElement() {
        const playerRootDiv = getPlayerRootDiv();
        for (const scope of playerRootDiv ? [playerRootDiv, document] : [document]) {
            const videos = scope.getElementsByTagName('video');
            for (let i = 0; i < videos.length; i++) {
                if (!videos[i].dataset.tasAdHidden) { return videos[i]; }
            }
        }
        return null;
    }
    // Twitch's player box (.video-player), found again once the page replaced it.
    function getPlayerRootDiv() {
        if (!cachedPlayerRootDiv || !cachedPlayerRootDiv.isConnected) {
            cachedPlayerRootDiv = document.querySelector('.video-player');
        }
        return cachedPlayerRootDiv;
    }
    // MATTEO12SA: the <video> of Twitch's player itself when the player is known, else the first unmarked one. A
    // separate ad video is only marked on live content, so on a VOD it can come before the player's own.
    function getOwnPlayerVideo() {
        return playerForMonitoringBuffering?.player?.getHTMLVideoElement?.() || getPlayerVideoElement();
    }
    // Hide Twitch's ad break / Turbo promo / stream display ad overlays when we're already blocking ads
    function hideTwitchAdOverlays() {
        if (!cachedPlayerRootDiv || !cachedPlayerRootDiv.isConnected) return;
        // Hide stream display ad (SDA) wrapper
        const sdaElements = document.querySelectorAll('[data-test-selector="sda-wrapper"]');
        for (let i = 0; i < sdaElements.length; i++) {
            if (!sdaElements[i].dataset.tasHidden) {
                sdaElements[i].dataset.tasHidden = '1';
                sdaElements[i].style.setProperty('display', 'none', 'important');
                if (!loggedSdaHide) {
                    loggedSdaHide = true;
                    vaftLog('[AD DEBUG] Hidden Twitch stream display ad');
                }
            }
        }
        // Separate video-ad guard (mirrors GosuDRM/TTV-AB v12.0.1-12.0.8 — issue #249): since
        // July 2026 Twitch renders standalone <video> ad elements beside the player and in chat
        // — a second "player" with a Play-ad button. They are delivered outside the m3u8, so
        // neither segment stripping nor backup-swapping touches them.
        // Matched ONLY on the Amazon ad-CDN host. That is the safety property: the live stream is
        // fed by MediaSource and always carries a blob: URL, so the primary player can never match
        // this test. The player-owned element is skipped as a second, independent guard.
        // Muted + paused as well as hidden — a display:none <video> still plays audio (TTV-AB v12.0.7).
        const primaryVideo = playerForMonitoringBuffering?.player?.getHTMLVideoElement?.();
        const allVideos = document.getElementsByTagName('video');
        for (let i = 0; i < allVideos.length; i++) {
            const vid = allVideos[i];
            let adHost = '';
            try {
                const vidSrc = vid.currentSrc || vid.getAttribute('src') || '';
                if (vidSrc && !vidSrc.startsWith('blob:')) {
                    const host = new URL(vidSrc, document.location.href).hostname.toLowerCase();
                    if (host === 'media-amazon.com' || host.endsWith('.media-amazon.com')) {
                        adHost = host;
                    }
                }
            } catch {}
            if (adHost && vid !== primaryVideo && playerBufferState.isLive) {// MATTEO12SA: live only; on a VOD a paused ad could hold the video back
                // Re-assert every tick rather than marking once: a React re-render can drop the
                // inline style while keeping the element, and a one-shot marker would never re-hide it.
                vid.style.setProperty('display', 'none', 'important');
                try { vid.muted = true; if (!vid.paused) vid.pause(); } catch {}
                if (!vid.dataset.tasAdHidden) {
                    // '1', not '': dataset returns the empty string as-is, which is falsy —
                    // the dedup, the restore branch and getPlayerVideoElement() would all misread it.
                    vid.dataset.tasAdHidden = '1';
                    vaftLog('[AD DEBUG] Hidden separate Twitch video ad (' + adHost + ') — issue #249');
                }
            } else if (vid.dataset.tasAdHidden && !adHost) {
                // Twitch RECYCLES <video> nodes: an element that held an ad can later be handed real
                // content. Without this it would stay display:none + muted forever — invisible content.
                // Deliberately not gated on the primary check, so an element promoted to primary is
                // still restored. Mirrors TTV-AB v12.0.2 ("safely restores videos that Twitch reuses").
                delete vid.dataset.tasAdHidden;
                vid.style.removeProperty('display');
                // MATTEO12SA: stamped only when it is the player's own video, the only one trackUserInput reads: a stamp
                // for another element would hide a mute by the user in the next second. A player the user muted stays muted.
                try {
                    if (vid !== getOwnPlayerVideo()) vid.muted = false;
                    else if (!playerBufferState.userMuteIntent) setMutedByScript(vid, false);
                } catch {}
                vaftLog('[AD DEBUG] Restored recycled <video> — source is no longer an ad (#249)');
            }
        }
    }
    function updateAdblockBanner(data) {
        const playerRootDiv = getPlayerRootDiv();
        if (playerRootDiv != null) {
            let adBlockDiv = null;
            adBlockDiv = playerRootDiv.querySelector('.tas-adblock-overlay');
            if (adBlockDiv == null) {
                adBlockDiv = document.createElement('div');
                adBlockDiv.className = 'tas-adblock-overlay';
                adBlockDiv.innerHTML = '<div class="player-adblock-notice" style="color: white; background-color: rgba(0, 0, 0, 0.8); position: absolute; top: 0px; left: 0px; padding: 5px;"><p></p></div>';
                adBlockDiv.style.display = 'none';
                adBlockDiv.P = adBlockDiv.querySelector('p');
                playerRootDiv.appendChild(adBlockDiv);
            }
            if (adBlockDiv != null) {
                isActivelyStrippingAds = data.isStrippingAdSegments;
                adBlockDiv.P.textContent = 'Pub bloquée';// MATTEO12SA: French notice; upstream shows 'Blocking ads' with the break type, stripping state and backup player type
                adBlockDiv.style.display = data.hasAds && playerBufferState.isLive ? 'block' : 'none';
            }
            if (data.hasAds) {
                hideTwitchAdOverlays();
            }
        }
    }
    // Traverse React's fiber tree to find Twitch's player and player state instances
    function getPlayerAndState() {
        function findReactNode(root, constraint) {
            if (root.stateNode && constraint(root.stateNode)) {
                return root.stateNode;
            }
            let node = root.child;
            while (node) {
                const result = findReactNode(node, constraint);
                if (result) {
                    return result;
                }
                node = node.sibling;
            }
            return null;
        }
        function findReactRootNode() {
            let reactRootNode = null;
            if (!cachedRootNode) {
                cachedRootNode = document.querySelector('#root');
            }
            const rootNode = cachedRootNode;
            if (rootNode && rootNode._reactRootContainer && rootNode._reactRootContainer._internalRoot && rootNode._reactRootContainer._internalRoot.current) {
                reactRootNode = rootNode._reactRootContainer._internalRoot.current;
            }
            if (reactRootNode == null && rootNode != null) {
                const containerName = Object.keys(rootNode).find(x => x.startsWith('__reactContainer') || x.startsWith('__reactFiber'));
                if (containerName != null) {
                    reactRootNode = rootNode[containerName];
                }
            }
            return reactRootNode;
        }
        const reactRootNode = findReactRootNode();
        if (!reactRootNode) {
            return null;
        }
        // Primary: named property lookup
        let player = findReactNode(reactRootNode, node => node.setPlayerActive && node.props && node.props.mediaPlayerInstance);
        player = player && player.props && player.props.mediaPlayerInstance ? player.props.mediaPlayerInstance : null;
        if (player?.playerInstance) {
            player = player.playerInstance;
        }
        // Fallback: structural match if Twitch obfuscates property names
        if (!player) {
            player = findReactNode(reactRootNode, node => node.getHTMLVideoElement && node.getBufferDuration && node.core?.state);
        }
        // Primary: named property lookup
        const playerState = findReactNode(reactRootNode, node => node.setSrc && node.setInitialPlaybackSettings);
        // Fallback: structural match — setSrc exists but setInitialPlaybackSettings was renamed
        const playerStateFallback = !playerState ? findReactNode(reactRootNode, node => node.setSrc && node.setStreamManagerNode && !node.getHTMLVideoElement) : null;
        // Fallback 2: TTV-AB's approach — videoPlayerInstance with playerMode
        const playerStateFallback2 = !playerState && !playerStateFallback ? findReactNode(reactRootNode, node => node.state?.videoPlayerInstance?.playerMode !== undefined)?.state?.videoPlayerInstance : null;
        const finalPlayerState = playerState || playerStateFallback || playerStateFallback2;
        // Grace period before logging "not found" warnings. The buffer monitor can tick
        // before React has finished mounting the player, leading to a false-positive
        // log that fires once on every page load. Only log if the null state persists
        // for 10+ seconds — by then React is definitely mounted and a persistent null
        // indicates real API drift (Twitch renamed setPlayerActive/setSrc/etc).
        if (!player) {
            if (!getPlayerAndState.firstPlayerNullAt) getPlayerAndState.firstPlayerNullAt = Date.now();
            if (!getPlayerAndState.loggedNoPlayer && (Date.now() - getPlayerAndState.firstPlayerNullAt) > 10000) {
                getPlayerAndState.loggedNoPlayer = true;
                vaftLog('[AD DEBUG] Player not found for 10s+ — Twitch may have renamed setPlayerActive/mediaPlayerInstance');
            }
        } else {
            getPlayerAndState.firstPlayerNullAt = 0;// reset on successful find
        }
        if (!finalPlayerState) {
            if (!getPlayerAndState.firstStateNullAt) getPlayerAndState.firstStateNullAt = Date.now();
            if (!getPlayerAndState.loggedNoState && (Date.now() - getPlayerAndState.firstStateNullAt) > 10000) {
                getPlayerAndState.loggedNoState = true;
                vaftLog('[AD DEBUG] Player state not found for 10s+ — Twitch may have renamed setSrc/setInitialPlaybackSettings');
            }
        } else {
            getPlayerAndState.firstStateNullAt = 0;// reset on successful find
        }
        return  {
            player: player,
            state: finalPlayerState
        };
    }
    // Apple touch-device detection. iPadOS 13+ reports navigator.platform 'MacIntel' with a desktop
    // Safari UA — distinguished from a real Mac only by touch support (real Macs report maxTouchPoints 0).
    // iPhone/iPod/older iPadOS report platform directly.
    const isAppleTouchDevice = (function() {
        try {
            const p = navigator.platform || '';
            if (/^(iPhone|iPad|iPod)/.test(p)) return true;
            return p === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1;
        } catch { return false; }
    })();
    // On Apple touch devices a hard reload re-instantiates the media element (setSrc isNewMediaPlayerInstance),
    // which iOS/iPadOS treats as not user-gesture-"blessed" → play() is rejected → black frame + native play
    // icon the user must tap (issue: iPad ad black-screen). Downgrade hard reloads to soft so the existing
    // blessed element is reused and resumes without a tap. Opt-out: twitchAdSolutions_iosSoftReload=false.
    const iosSoftReload = isAppleTouchDevice && (function() {
        try { return localStorage.getItem('twitchAdSolutions_iosSoftReload') !== 'false'; } catch { return true; }
    })();
    // MATTEO12SA 38.2.0: no repair while the computer is offline (ryanbr 68.5.9, TTV-AB): a stalled or broken player is then
    // the network's doing, and a reload only rebuilds a player that cannot load either. The checks that asked for it
    // ask again once back online. Off with localStorage 'matteo12sa_offlineNoRepair' = 'false'.
    // The checks that count their attempts (dead player, worker error, script started late) ask before counting, so an
    // attempt is never spent offline.
    let offlineSkipLoggedAt = 0;
    function isOfflineNow() {
        if (navigator.onLine !== false) return false;
        try { return localStorage.getItem('matteo12sa_offlineNoRepair') !== 'false'; } catch { return true; }
    }
    function skipRepairOffline() {
        if (!isOfflineNow()) return false;
        if (Date.now() - offlineSkipLoggedAt > 60000) {
            offlineSkipLoggedAt = Date.now();
            vaftLog('Ordinateur hors connexion : pas de rechargement du lecteur', 'warn');
        }
        return true;
    }
    // MATTEO12SA 38.4.0 (ryanbr/TwitchAdSolutions 68.5.90, MIT licence): a player stuck at the end of a break whose live
    // playlist was released (see applyEarlyAdRelease), with live video already downloaded further on, past a hole the ad
    // left: the playhead is put just inside that video. ryanbr saw it 3 times in 5 ends of break from the 360p backup: about
    // 7 s of still picture, then a reload. Only for a player that plays (not paused, by the viewer or by Twitch) and waits
    // for data. Returns true when it moved. Off with localStorage 'matteo12sa_releaseGapSeek' = 'false'.
    function jumpPastHole(player, early = false) {
        try {
            if (localStorage.getItem('matteo12sa_releaseGapSeek') === 'false') return false;
        } catch {}
        try {
            const video = player?.getHTMLVideoElement?.();
            if (!video || player.isPaused?.() || video.paused || video.ended || !(video.readyState < 3)) return false;
            const from = video.currentTime;
            for (let i = 0; i < video.buffered.length; i++) {
                const start = video.buffered.start(i);
                // An early intervention must not skip playable content or land on a fragment too short to resume.
                if (early && video.buffered.end(i) > from + 0.25 && (start <= from + 0.25 || video.buffered.end(i) < start + 1)) return false;
                if (start > from + 0.25 && video.buffered.end(i) > start + 0.3) {
                    video.currentTime = start + 0.05;
                    vaftLog('[AD DEBUG] Stuck at ' + from.toFixed(1) + 's after the break (readyState ' + video.readyState + '): moving ' + (start + 0.05 - from).toFixed(1) + 's ahead, into the live video downloaded past the hole');
                    vaftLog('Image figée après la pub : saut de ' + (start + 0.05 - from).toFixed(1) + ' s dans la vidéo déjà chargée', 'info');
                    return true;
                }
            }
        } catch {}
        return false;
    }
    // Pause/play or fully reload the Twitch player, preserving quality/volume settings
    // MATTEO12SA 38.4.0: afterHoleJump: the end-of-break check made again 3 s after a move past a hole, which moves no more.
    // keepPlace: the end of a break whose live playlist was released after blank video: no move ahead (see releaseReturn).
    // MATTEO12SA 39.7.0: noBlindReload: a playing player whose delay behind live cannot be read is left alone.
    function doTwitchPlayerTask(isPausePlay, isReload, reloadKind, afterHoleJump, keepPlace, reason, noBlindReload) {
        if (isReload && skipRepairOffline()) return;// MATTEO12SA 38.2.0
        const playerAndState = getPlayerAndState();
        if (!playerAndState) {
            vaftLog('Could not find react root');
            return;
        }
        const player = playerAndState.player;
        const playerState = playerAndState.state;
        if (!player) {
            vaftLog('Could not find player');
            return;
        }
        if (!playerState) {
            vaftLog('Could not find player state');
            return;
        }
        const wasPaused = player.isPaused() || player.core?.paused;
        // MATTEO12SA: a player stopped by an error looks paused; 'error-recovery' exists to replace exactly that one.
        if (wasPaused && !(isReload && reloadKind === 'error-recovery')) {
            // User deliberately paused — respect their intent, don't auto-resume
            if (playerBufferState.userPauseIntent) {
                if (!playerBufferState.loggedPauseIntent) {
                    playerBufferState.loggedPauseIntent = true;
                    vaftLog('[AD DEBUG] Respecting user pause intent — skipping auto-resume');
                }
                return;
            }
            // If WE recently called pause/play and player is still paused, retry play (stuck from autoplay policy or ad-state interference)
            if (playerBufferState.weJustPaused && (Date.now() - playerBufferState.weJustPaused) < 10000) {
                try { player.play()?.catch?.(() => {}); } catch {}
            }
            return;
        }
        if (!wasPaused) {
            playerBufferState.weJustPaused = 0;
        }
        playerBufferState.lastFixTime = Date.now();
        playerBufferState.numSame = 0;
        const path = location.pathname;
        const inputAt = playerBufferState.lastUserInputAt;
        const samePage = () => path === location.pathname && inputAt === playerBufferState.lastUserInputAt;
        if (isPausePlay) {
            // Inspired by ryanbr 68.5.129 (MIT). Only retry our own failed nudge on the same live player.
            const video = player.getHTMLVideoElement?.();
            const attempt = playerBufferState.weJustPaused = Date.now();
            player.pause();
            try { player.play()?.catch?.(() => {}); } catch {}
            setTimeout(() => {
                if (!samePage() || attempt !== playerBufferState.weJustPaused || playerBufferState.userPausedByInput ||
                    playerBufferState.userPauseIntent || !video?.isConnected || !video.paused || video.ended ||
                    document.pictureInPictureElement || isPageHidden() || isOfflineNow()) return;
                const current = getPlayerAndState();
                if (current?.player !== player || current.state?.props?.content?.type !== 'live' ||
                    player.getHTMLVideoElement?.() !== video || Date.now() - (playerBufferState.lastNudgeRecovery || 0) < 300000) return;
                playerBufferState.lastNudgeRecovery = Date.now();
                doTwitchPlayerTask(false, true, 'error-recovery', false, false, 'reprise automatique échouée');
            }, 6000);
            return;
        }
        // MATTEO12SA: a recovery reload is wanted even when playback looks fine ('untracked-ads': it plays a playlist the
        // engine does not filter, and a new instance asks for the master again through the engine).
        const isRecoveryReload = reloadKind === 'worker-recovery' || reloadKind === 'error-recovery' || reloadKind === 'untracked-ads' ||
            reloadKind === 'codec-restore' || reloadKind === 'forced-ad-end' || reloadKind === 'engine-switch';
        // The AVC master belongs to this worker. Recreate the source on the same player to keep it.
        if (isReload && !isRecoveryReload && reloadKind !== 'codec-avc') {
            // Skip reload if the player is already healthy — avoids disrupting smooth playback.
            // But if we're way behind live edge (e.g. after a long ad break), proceed with reload to reset latency.
            const video = player.getHTMLVideoElement?.();
            if (video && video.readyState >= 3 && !video.paused && !video.ended) {
                let latencySec = 0;
                let latencyKnown = false;
                // MATTEO12SA 38.3.0: at the end of a break, Twitch's player says itself how far behind live it plays. The
                // video's seekable range below is always empty on Twitch, so it never knew the delay (measured 4 Dec 2026).
                if (reloadKind === 'post-ad') {
                    try {
                        const live = Number(player.getLiveLatency?.());
                        if (Number.isFinite(live) && live >= 0 && live < 3600) {
                            latencySec = live;
                            latencyKnown = true;
                        }
                    } catch (e) {}
                }
                try {
                    if (!latencyKnown && video.seekable && video.seekable.length > 0) {
                        const seekableEnd = video.seekable.end(video.seekable.length - 1);
                        if (Number.isFinite(seekableEnd)) {
                            const calc = Math.max(0, seekableEnd - video.currentTime);
                            // Sanity cap: values >1h indicate garbage from the Media Source API
                            // (seen right after a reload while the seekable range is in a transient state).
                            if (calc < 3600) {
                                latencySec = calc;
                                latencyKnown = true;
                            }
                        }
                    }
                } catch (e) {}
                // MATTEO12SA 38.3.0: a player opened with the page plays further behind live than a new one, and stays there
                // (median 2.1 s before a break against 1.6 s for a new player in low latency, 18 ends of break on Twitch,
                // 7 Dec 2026): the reload gave that gain on the way. Moving ahead in the video already downloaded gives it without the stop and the 360p
                // start of a new player, keeping ahead what a new player keeps (median 1.1 s, or 3.6 s outside low latency,
                // over 30 ends of break on Twitch, 7 Dec 2026), and only when it spares the reload. Speeding up cannot do
                // it: Twitch's player sets the playback rate back to 1. The move is made on the video, so it is measured on
                // the video's own buffered range that holds the playhead. Its cost, measured on a live stream without this
                // script (7 Dec 2026): Twitch's player takes the move as a seek, the picture waits 0.02 to 0.2 s, and about
                // one move in eight it moves again by itself, sends the last 1 to 2 s of video again and stops 0.2 to 0.3 s
                // (picture and sound stay together; its own seekTo does the same). Kept: far less than the reload's stop
                // and 360p, for the delay it saves.
                if (reloadKind === 'post-ad' && latencyKnown && keepPlace) {
                    vaftLog('[AD DEBUG] Not moving ahead: blank video this break, and a move would make Twitch\'s player start again from the first segment after the ad, further behind live');
                } else if (reloadKind === 'post-ad' && latencyKnown) {
                    try {
                        const keep = player.isLiveLowLatency?.() === false ? 3.6 : 1.1;
                        for (let i = 0; i < video.buffered.length; i++) {
                            if (video.buffered.start(i) <= video.currentTime && video.currentTime <= video.buffered.end(i)) {
                                const step = video.buffered.end(i) - video.currentTime - keep;
                                if (step >= 0.3 && step < latencySec && latencySec - step <= 7) {
                                    vaftLog('[AD DEBUG] Moving ' + step.toFixed(1) + 's ahead in the downloaded video (' + latencySec.toFixed(1) + 's → ' + (latencySec - step).toFixed(1) + 's behind live)');
                                    video.currentTime += step;
                                    latencySec -= step;
                                }
                                break;
                            }
                        }
                    } catch (e) {}
                }
                if (!latencyKnown) {
                    if (noBlindReload) {
                        vaftLog('[AD DEBUG] Latency unreadable — the playing player is left alone');
                        return;
                    }
                    if (reloadKind === 'post-ad') reason = 'retard inconnu après la pub';
                    vaftLog('[AD DEBUG] Latency unknown (seekable unavailable) — proceeding with reload');
                } else if (latencySec > 7) {
                    if (reloadKind === 'post-ad') reason = 'retard de ' + latencySec.toFixed(1) + ' s après la pub';
                    vaftLog('[AD DEBUG] Player playing but ' + latencySec.toFixed(1) + 's behind live — proceeding with reload to reset latency');
                } else {
                    vaftLog('[AD DEBUG] Skipping reload — player healthy (readyState=' + video.readyState + ', playing, latency=' + latencySec.toFixed(1) + 's)');
                    if (reloadKind === 'post-ad') vaftLog('Retour au direct sans rechargement (retard ' + latencySec.toFixed(1) + ' s)', 'info');// MATTEO12SA 38.3.0
                    postTwitchWorkerMessage('ReloadSkipped');
                    return;
                }
            }
        }
        // MATTEO12SA 38.4.0: a player stuck in a hole at the end of the break moves past it instead (see jumpPastHole); the
        // check is made again 3 s later, and a player still stuck then is reloaded. Not after a reload meanwhile, nor once a
        // new break has started (the break's own recovery has the player then).
        if (reloadKind === 'post-ad' && !afterHoleJump && jumpPastHole(player)) {
            const reloadAt0 = playerBufferState.lastReloadAt;
            setTimeout(() => {
                if (!samePage() || getPlayerAndState()?.player !== player || playerBufferState.lastReloadAt !== reloadAt0 || playerBufferState.inAdBreak) return;
                doTwitchPlayerTask(false, true, 'post-ad', true, keepPlace);
            }, 3000);
            return;
        }
        // MATTEO12SA 38.3.0: an end of break the player cannot take as it is (too far behind live, loading, delay
        // unknown) gets the reload of 38.2.0: a new instance with a new token.
        if (reloadKind === 'post-ad' && !reason) reason = 'lecture bloquée après la pub';
        if (reloadKind === 'post-ad') reloadKind = 'early';
        // MATTEO12SA 38.3.0: checked after the healthy player above (it was before), so that a player in picture in
        // picture that needs nothing at the end of a break gets nothing, instead of a pause and play.
        if (isReload && document.pictureInPictureElement) {
            // Downgrade to pause/play to preserve PiP — setSrc exits PiP
            player.pause();
            player.play()?.catch?.(() => {});
            vaftLog('[AD DEBUG] Downgraded reload to pause/play to preserve PiP');
            return;
        }
        if (isReload) {
            const lsKeyQuality = 'video-quality';
            const lsKeyMuted = 'video-muted';
            const lsKeyVolume = 'volume';
            const lsKeyLowLatency = 'lowLatencyModeEnabled';// Preserve user's low-latency toggle across reloads (TTV-AB parity)
            const lsKeyPersistence = 'persistenceEnabled';// Preserve autoplay/persistence toggle across reloads (TTV-AB parity)
            let currentQualityLS = null;
            let currentMutedLS = null;
            let currentVolumeLS = null;
            let currentLowLatencyLS = null;
            let currentPersistenceLS = null;
            try {
                currentQualityLS = localStorage.getItem(lsKeyQuality);
                currentMutedLS = localStorage.getItem(lsKeyMuted);
                currentVolumeLS = localStorage.getItem(lsKeyVolume);
                currentLowLatencyLS = localStorage.getItem(lsKeyLowLatency);
                currentPersistenceLS = localStorage.getItem(lsKeyPersistence);
                if (localStorageHookFailed && player?.core?.state) {
                    localStorage.setItem(lsKeyMuted, JSON.stringify({default:player.core.state.muted}));
                    localStorage.setItem(lsKeyVolume, player.core.state.volume);
                }
                // MATTEO12SA 38.1.1: on "Auto" the quality playing is the player's pick, not the viewer's choice: saving it
                // pinned it after every reload (measured on Twitch: Auto became a fixed 720p60 after an ad). On Auto,
                // Twitch's saved choice is left as it is, and the new player starts like any Auto player, at 360p for 2-3 s.
                // Starting it at the quality playing and putting it back on Auto afterwards was measured too: it cut
                // picture and sound for 0.3 s (1 s in a hidden tab).
                let autoQuality = false;
                try { autoQuality = player.isAutoQualityMode?.() === true || player.core?.state?.autoQualityMode === true; } catch {}
                if (!autoQuality && player?.core?.state?.quality?.group) {
                    localStorage.setItem(lsKeyQuality, JSON.stringify({default:player.core.state.quality.group}));
                }
            } catch {}
            const savedSettings = new Map([[lsKeyQuality, currentQualityLS], [lsKeyMuted, currentMutedLS],
                [lsKeyVolume, currentVolumeLS], [lsKeyLowLatency, currentLowLatencyLS], [lsKeyPersistence, currentPersistenceLS]]);
            const beforeReload = new Map();
            try { for (const key of savedSettings.keys()) beforeReload.set(key, localStorage.getItem(key)); } catch {}
            playerBufferState.lastReloadAt = Date.now();
            playerBufferState.lastReloadPath = location.pathname;// MATTEO12SA
            const reloadId = playerBufferState.reloadId = (playerBufferState.reloadId || 0) + 1;
            const channel = playerBufferState.channelName;
            // MATTEO12SA 39.7.0: the sound and the saved settings are put back for this reload on this page and channel,
            // whatever the viewer clicks meanwhile: the viewer's own mute is kept by userMuteIntent, and a setting the
            // viewer changes is kept below. Before, a click or the mouse wheel on the player during the reload left it
            // muted. Moves in the video still give way to the viewer (stillCurrent).
            const sameReload = () => reloadId === playerBufferState.reloadId && path === location.pathname &&
                (!channel || channel === playerBufferState.channelName);
            const stillCurrent = () => sameReload() && samePage() && !playerBufferState.userPausedByInput;
            playerBufferState.adStallStartAt = 0;// clear stale stall timer so post-reload readyState=0 isn't attributed to pre-reload stall
            playerBufferState.userPauseIntent = false;
            playerBufferState.userPausedByInput = false;// MATTEO12SA: the new <video> may never fire 'play' on the old flag
            playerBufferState.loggedPauseIntent = false;
            // playerForMonitoringBuffering re-acquired fresh every tick — no manual invalidation needed
            // Hard reload for 'early' (mid-break escape — fresh session gets new ad-decision bucket).
            // Soft reload otherwise (HEVC→AVC swap at ad start, buffering escalation): no black screen teardown.
            // Apple touch devices: force soft — a new media instance needs a user tap to resume (black-screen + play icon).
            const hardReload = (reloadKind === 'early' || isRecoveryReload) && !iosSoftReload;// MATTEO12SA: recovery needs a new instance
            // Decoupled from hardReload on purpose. The iOS downgrade below exists to keep the
            // media element user-gesture-blessed, which only requires skipping the new media
            // instance — not the token refresh. An 'early' reload after an autoplay commit
            // depends on refreshAccessToken to leave the autoplay-scoped 360p variant ladder;
            // without it an iOS user stays pinned at 360p, since 'early' is always downgraded
            // here, so nothing else would refresh the token.
            const refreshToken = reloadKind === 'early' || isRecoveryReload;// MATTEO12SA
            if (reloadKind === 'early' && iosSoftReload) {
                vaftLog('[AD DEBUG] iOS/iPadOS: downgrading hard reload to soft — keeps media element user-gesture-blessed (avoids black-screen + play-icon stall); access-token refresh is retained, so Source quality can still be restored. Opt-out: twitchAdSolutions_iosSoftReload=false');
            }
            vaftLog('[AD DEBUG] Reloading Twitch player' + (hardReload ? ' (hard)' : ' (soft)'));
            const why = reason || ({
                'codec-avc': 'passage en AVC pendant la pub',
                'codec-restore': 'retour au format vidéo initial',
                'forced-ad-end': 'fin de pub, rechargement demandé par le réglage',
                'worker-recovery': 'blocage absent du lecteur',
                'error-recovery': 'lecteur en erreur',
                'untracked-ads': 'pub sur un flux non suivi',
                'engine-switch': 'numérotation du direct perdue, changement de moteur',
                'early': 'récupération du lecteur après une pub'
            })[reloadKind] || 'lecture bloquée';
            vaftLog('Rechargement du lecteur (' + why + ', ' + (hardReload ? 'complet' : 'léger') + ')', 'info');
            // Pre-mute through hard reload to hide the MediaSource-teardown audio click.
            // New MSE initialization crosses a discontinuity boundary that produces an
            // audible pop on first frames. Restored on `canplay` (audio decodable) with a
            // 1500ms safety cap. Skipped if user was already muted (preserves intent).
            // Existing 3000ms LS-restore timer below acts as ultimate backstop.
            if (hardReload) {
                try {
                    const v = getOwnPlayerVideo();// MATTEO12SA: the player's own video; an unmarked ad video playing with sound would clear the user's mute
                    const wasInitiallyUnmuted = v && !v.muted;
                    // Issue #200 fix: also set up restore+backstop when the element is already
                    // muted IF vaft has successfully unmuted at any point earlier this session.
                    // Strong signal of Twitch's silent re-mute pattern (confirmed via v633
                    // diagnostic logs) rather than user-initiated mute. Without this, AFK
                    // users come back to persistently-muted streams (Tgod1991 on v635). First-
                    // session-mute users have vaftEverUnmuted=false → backstop never engages
                    // → mute respected. Disabled by twitchAdSolutions_recoverFromSilentMute=
                    // false for users who deliberately mute mid-session.
                    // MATTEO12SA: a mute the user set (trackUserInput) is never "recovered".
                    // A player that has sound when the reload starts proves the user's mute is over, even if the unmute
                    // was not seen (picture-in-picture button, or an unmute inside the script's own window).
                    if (wasInitiallyUnmuted) playerBufferState.userMuteIntent = false;
                    const shouldRecover = playerBufferState.vaftEverUnmuted && RecoverFromSilentMute && !playerBufferState.userMuteIntent;
                    if (v && v.muted && playerBufferState.userMuteIntent) {
                        vaftLog('[AD DEBUG] Hard reload: player muted by the user — keeping it muted');
                    }
                    if (v && (wasInitiallyUnmuted || shouldRecover)) {
                        if (wasInitiallyUnmuted) {
                            setMutedByScript(v, true);// MATTEO12SA: stamped, so trackUserInput does not take it for the user's
                        }
                        // setSrc({isNewMediaPlayerInstance:true}) replaces the <video> element,
                        // so a listener on the original `v` never fires — events fire on the
                        // new element. Listen on document (capture phase) instead so we catch
                        // them regardless of which <video> Twitch attaches the new MediaSource
                        // to. Three event triggers are wired up because Edge dispatches
                        // `loadeddata` / `playing` independently of `canplay` and any of them
                        // is sufficient signal that the new element is ready for unmute.
                        // First-fired wins via the idempotent `done` guard.
                        let done = false;
                        const restore = () => {
                            if (done) return;
                            done = true;
                            document.removeEventListener('canplay', listener, true);
                            document.removeEventListener('playing', listener, true);
                            document.removeEventListener('loadeddata', listener, true);
                            if (!sameReload()) return;
                            try {
                                const cur = getPlayerVideoElement();
                                if (cur && !playerBufferState.userMuteIntent) {// MATTEO12SA: not if the user muted meanwhile
                                    setMutedByScript(cur, false);// MATTEO12SA: stamped, so trackUserInput does not take it for the user's
                                    playerBufferState.vaftEverUnmuted = true;
                                }
                                // Undo OUR pre-mute if it landed on a different element than `cur`.
                                // `cur` is whichever <video> is first in the DOM — not necessarily the one
                                // we muted, now that Twitch renders extra <video> elements for side/chat
                                // ads (#249), and Firefox's PiP is browser-native so the
                                // document.pictureInPictureElement reload guard never fires there (#248).
                                // Gated on wasInitiallyUnmuted so it only ever clears a mute we set —
                                // it can never unmute an ad video. No-op on a normal hard reload, where
                                // the old element is disconnected.
                                if (v && v !== cur && v.isConnected && v.muted && wasInitiallyUnmuted && !playerBufferState.userMuteIntent) {
                                    setMutedByScript(v, false);// MATTEO12SA: stamped, so trackUserInput does not take it for the user's
                                    vaftLog('[AD DEBUG] Restore — cleared leaked pre-mute on the original element (cur resolved to a different <video>) — issue #248');
                                }
                            } catch {}
                        };
                        const listener = (e) => {
                            if (e.target && e.target === getPlayerVideoElement()) restore();
                        };
                        document.addEventListener('canplay', listener, true);
                        document.addEventListener('playing', listener, true);
                        document.addEventListener('loadeddata', listener, true);
                        setTimeout(restore, 4000);// Bumped 2500ms → 4000ms for Edge slow-init slack — issue #200 follow-up reports muted state on hard reloads where MSE init exceeded 2500ms.
                        // Final backstop: if the player ends up muted at 5500ms despite our
                        // restore (Twitch's own LS-restore at ~3000ms can re-mute if the
                        // captured pre-reload muted snapshot was true), force one more
                        // unmute. Idempotent — no-op if already unmuted. Skipped if the user
                        // explicitly muted (`weJustPaused` paths preserve user-mute intent;
                        // checking `playerBufferState.userPauseIntent` here is a cheap proxy
                        // — pause+mute are conceptually correlated by Twitch's player code).
                        setTimeout(() => {
                            try {
                                const cur = getPlayerVideoElement();
                                if (!sameReload()) return;
                                if (cur && cur.muted) {
                                    if (playerBufferState.userMuteIntent) {// MATTEO12SA: the user muted it, possibly after the reload started
                                        vaftLog('[AD DEBUG] Hard reload backstop SKIPPED — muted by the user');
                                    } else if (playerBufferState.userPauseIntent) {
                                        vaftLog('[AD DEBUG] Hard reload backstop SKIPPED — element muted at 5500ms but userPauseIntent set (likely false-positive pause event during MSE teardown — issue #200 follow-up)');
                                    } else {
                                        setMutedByScript(cur, false);// MATTEO12SA: stamped, so trackUserInput does not take it for the user's
                                        playerBufferState.vaftEverUnmuted = true;
                                        vaftLog('[AD DEBUG] Hard reload backstop unmute fired — element was still muted at 5500ms (initial: ' + (wasInitiallyUnmuted ? 'unmuted, we pre-muted' : 'already-muted on entry — recovering from silent Twitch re-mute') + ')');
                                    }
                                }
                                // Same leaked-pre-mute catch as in restore(), at the backstop — see #248.
                                if (v && v !== cur && v.isConnected && v.muted && wasInitiallyUnmuted
                                    && !playerBufferState.userPauseIntent && !playerBufferState.userMuteIntent) {
                                    setMutedByScript(v, false);// MATTEO12SA: stamped, so trackUserInput does not take it for the user's
                                    vaftLog('[AD DEBUG] Backstop — cleared leaked pre-mute on the original element (cur resolved to a different <video>) — issue #248');
                                }
                            } catch {}
                        }, 5500);
                    }
                } catch {}
            }
            // Set weJustPaused so the pause-listener filters out the MSE-teardown
            // pause event that Twitch dispatches on the old <video> during setSrc.
            // Without this, userPauseIntent would falsely flip to true during the
            // reload window, blocking the 5500ms backstop's unmute on stuck-muted
            // recovery (issue #200 follow-up). Reuses the existing 2s pause-listener
            // guard.
            // refreshToken as well as hardReload: a token refresh swaps the source even when
            // the media instance is reused (the iOS downgrade), so Twitch can still dispatch
            // the teardown pause. Unarmed, that reads as userPauseIntent and suppresses the
            // unmute backstop — muted stream on exactly the devices this path targets.
            if (hardReload || refreshToken) {
                playerBufferState.weJustPaused = Date.now();
            }
            playerState.setSrc({ isNewMediaPlayerInstance: hardReload, refreshAccessToken: refreshToken });
            postTwitchWorkerMessage('TriggeredPlayerReload');
            player.play()?.catch?.(() => {});
            // Always restore muted/volume state after reload — Chrome autoplay policy can force muted.
            // Block must always run: if Twitch hasn't written LS values yet (fresh session, private mode,
            // cleared cache), the video still needs unmute after Chrome's autoplay mute on reload.
            {
                setTimeout(() => {
                    try {
                        if (!sameReload()) return;
                        // MATTEO12SA 39.7.0: each setting goes back to its value before the reload. A value the script
                        // wrote before setSrc (the quality playing) and still there is replaced by the viewer's. A value
                        // changed during the reload is Twitch's own reset (the sound muted for the reload, the low latency or
                        // mini player toggles), undone unless the viewer acted on the player since: then it may be theirs,
                        // and it is kept. 39.1.0 to 39.6.0 put back the quality only. Read through the page's own storage
                        // (the hook's copy), as Twitch reads it.
                        const viewerActed = inputAt !== playerBufferState.lastUserInputAt;
                        for (const [key, value] of savedSettings) {
                            const current = localStorage.getItem(key), before = beforeReload.get(key);
                            if (current === value) continue;
                            if (current === before) {
                                // The script's own write before setSrc, still there: the viewer's value back, or none
                                // if the viewer had none (a fixed quality never chosen stays unsaved; Astra's review).
                                if (value === null) localStorage.removeItem(key);
                                else localStorage.setItem(key, value);
                            } else if (!viewerActed && value !== null) {
                                // A key Twitch creates during the reload is kept: it may be a real preference.
                                localStorage.setItem(key, value);
                            }
                        }
                        const playerVideo = getPlayerVideoElement();// MATTEO12SA: the player's own video; the first <video> of the page can be a hidden ad
                        // Respect user's mute intent: only force-unmute if LS didn't say mute.
                        // Twitch writes video-muted as '{"default":true}' when user muted via UI;
                        // Chrome autoplay policy can mute even if user didn't (no LS signal).
                        const userIntendedMute = localStorage.getItem(lsKeyMuted)?.includes('"default":true');
                        if (playerVideo && playerVideo.muted && !userIntendedMute && !playerBufferState.userMuteIntent) {// MATTEO12SA: and not muted by the user
                            setMutedByScript(playerVideo, false);// MATTEO12SA: stamped, so trackUserInput does not take it for the user's
                        }
                        // Only a large drift on the same live player warrants a seek. Never change playbackRate.
                        const reloadedContentType = getPlayerAndState()?.state?.props?.content?.type;
                        const isKnownNotLive = reloadedContentType !== undefined && reloadedContentType !== 'live';
                        if (stillCurrent() && playerVideo && !playerVideo.paused && !isKnownNotLive && playerVideo.buffered.length > 0 && playerVideo.readyState >= 3) {
                            const liveEdge = playerVideo.buffered.end(playerVideo.buffered.length - 1);
                            const drift = liveEdge - playerVideo.currentTime;
                            if (hardReload && drift > 5 && Number.isFinite(liveEdge) && liveEdge < 3600) {
                                vaftLog('[AD DEBUG] Post-hard-reload seek to live — ' + drift.toFixed(1) + 's behind, jumping to live edge to flush A/V drift');
                                playerVideo.currentTime = liveEdge;
                            }
                        }
                    } catch {}
                }, 3000);
            }
            return;
        }
    }
    function postTwitchWorkerMessage(key, value) {
        for (const ref of twitchWorkers) {
            const worker = ref.deref();
            if (!worker) twitchWorkers.delete(ref);
            else worker.postMessage({ key, value });
        }
    }
    async function handleWorkerFetchRequest(fetchRequest) {
        // 5s AbortController timeout. The worker uses this path for GQL requests
        // (access tokens). Without a timeout, a hung GQL endpoint
        // would block the worker's backup-search loop indefinitely (until browser's
        // ~30s default), turning a slow-network blip into a multi-second player
        // freeze during the ad break. 5s is well above normal Twitch GQL response
        // (<1s) but bounds worst-case wait. AbortError flows through the existing
        // catch + FailedBackupPlayerTypes lockout naturally.
        const controller = new AbortController();
        const timeoutMs = 5000;
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await window.realFetch(fetchRequest.url, {
                ...fetchRequest.options,
                signal: controller.signal
            });
            const responseBody = await response.text();
            clearTimeout(timeoutId);// MATTEO12SA 38.1.1: after the body, so a slow body is cut too (xBandaku 68.5.8)
            const responseObject = {
                id: fetchRequest.id,
                status: response.status,
                statusText: response.statusText,
                ok: response.ok,
                redirected: response.redirected,
                type: response.type,
                url: response.url,
                headers: Object.fromEntries(response.headers.entries()),
                body: responseBody
            };
            return responseObject;
        } catch (error) {
            clearTimeout(timeoutId);
            return {
                id: fetchRequest.id,
                error: error.name === 'AbortError' ? 'GQL fetch timeout (' + (timeoutMs / 1000) + 's)' : error.message
            };
        }
    }
    // Hook fetch() in the window scope to capture auth headers and modify player type requests
    function hookFetch() {
        vaftLog('[AD DEBUG] Window fetch hook installed');
        let hasLoggedHeaders = false;
        const realFetch = window.fetch;
        window.realFetch = realFetch;
        // MATTEO12SA 38.2.0: Twitch's GraphQL is recognised by its exact origin. Upstream read any address containing "gql",
        // so a GraphQL request of another service on the page gave its identifiers to the backup token requests, which
        // Twitch then refused (ryanbr 68.5.29/30, from xBandaku; shown by page-player.cjs).
        const isTwitchGqlUrl = href => {
            try { return new URL(href, location.href).origin === 'https://gql.twitch.tv'; } catch { return false; }
        };
        // Keep batched replies in order. Never blank an unrelated operation in the same request.
        const rewriteToken = text => {
            if (typeof text !== 'string' || !text.includes('PlaybackAccessToken')) return text;
            let data;
            try { data = JSON.parse(text); } catch { return text; }
            const operations = Array.isArray(data) ? data : [data];
            let changed = false;
            for (const op of operations) {
                if (op?.operationName !== 'PlaybackAccessToken' || !op.variables?.playerType) continue;
                if (op.variables.playerType === 'picture-by-picture') {
                    if (operations.length === 1) return '';
                    continue;
                }
                if (ForceAccessTokenPlayerType && op.variables.playerType !== ForceAccessTokenPlayerType) {
                    op.variables.playerType = ForceAccessTokenPlayerType;
                    changed = true;
                }
            }
            return changed ? JSON.stringify(data) : text;
        };
        window.fetch = maskAsNative(function(url, init) {
            const request = typeof Request === 'function' && url instanceof Request;
            const href = typeof url === 'string' ? url : request ? url.url : url instanceof URL ? url.href : '';
            if (href && isTwitchGqlUrl(href)) {
                const inputHeaders = init?.headers ?? (request ? url.headers : null);
                if (inputHeaders) {
                    let headers;
                    try { headers = new Headers(inputHeaders); } catch { return realFetch.apply(this, arguments); }
                    const header = name => headers.get(name) ?? undefined;
                    const deviceId = header('X-Device-Id') ?? header('Device-ID');
                    if (typeof deviceId === 'string' && GQLDeviceID != deviceId) {
                        GQLDeviceID = deviceId;
                        postTwitchWorkerMessage('UpdateDeviceId', GQLDeviceID);
                    }
                    const clientVersion = header('Client-Version'), clientSession = header('Client-Session-Id');
                    const clientIntegrity = header('Client-Integrity'), authorization = header('Authorization');
                    if (clientVersion !== undefined && clientVersion !== ClientVersion) {
                        postTwitchWorkerMessage('UpdateClientVersion', ClientVersion = clientVersion);
                    }
                    if (clientSession !== undefined && clientSession !== ClientSession) {
                        postTwitchWorkerMessage('UpdateClientSession', ClientSession = clientSession);
                    }
                    if (clientIntegrity !== undefined && clientIntegrity !== ClientIntegrityHeader) {
                        postTwitchWorkerMessage('UpdateClientIntegrityHeader', ClientIntegrityHeader = clientIntegrity);
                    }
                    if (authorization !== undefined && authorization !== AuthorizationHeader) {
                        postTwitchWorkerMessage('UpdateAuthorizationHeader', AuthorizationHeader = authorization);
                    }
                    if (!hasLoggedHeaders && GQLDeviceID && AuthorizationHeader) {
                        hasLoggedHeaders = true;
                        vaftLog('[AD DEBUG] GQL headers captured — DeviceId: ' + (GQLDeviceID ? 'yes' : 'no') + ', Auth: ' + (AuthorizationHeader ? 'yes' : 'no') + ', Integrity: ' + (ClientIntegrityHeader ? 'yes' : 'no'));
                    }
                }
                if (typeof init?.body === 'string') {
                    const body = rewriteToken(init.body);
                    if (body !== init.body) return realFetch.call(this, url, { ...init, body });
                } else if (request && init?.body == null && url.body && !url.bodyUsed && (init?.method || url.method).toUpperCase() === 'POST') {
                    let copy;
                    try { copy = url.clone(); } catch { return realFetch.apply(this, arguments); }
                    return copy.text().then(text => {
                        const body = rewriteToken(text);
                        return realFetch.call(this, url, body === text ? init : { ...init, body });
                    }, () => realFetch.call(this, url, init));
                }
            }
            return realFetch.apply(this, arguments);
        }, 'fetch');
    }
    // Set up visibility overrides and localStorage hooks to preserve player state across reloads
    function onContentLoaded() {
        if (document.getElementById('seventv-extension')) {
            vaftLog('[AD DEBUG] Warning: 7TV extension detected — may cause black screen or buffering issues. If you experience problems, try disabling 7TV.');
        }
        // Resume the player on tab focus if Twitch paused it during an ad on a hidden tab.
        // Previously also spoofed document.hidden / visibilityState / hasFocus and swallowed
        // the events on the capture phase. That broke other extensions that key off real
        // visibility (e.g. BetterTTV "Mute Invisible Player"). Resume-on-focus alone is
        // enough to keep playback alive across hidden→visible transitions during ads.
        // Sync'd with TTV-AB v6.5.0.
        // MATTEO12SA: since 38.0.6 the page is reported visible to Twitch again (keepPageVisibleForTwitch), without
        // swallowing any event; this handler and the rest of the engine read the real state through isPageHidden().
        // MATTEO12SA 38.2.0: a pause the viewer makes while the tab is hidden comes from the browser's media controls (media
        // keys, the toolbar's media button, the lock screen), since a hidden tab gets no key. Twitch registers no Media
        // Session action (seen on 2 Dec 2026: metadata only), so the browser paused the video itself, unseen, and the
        // return to the tab played it again. The script now handles pause and play from those controls, as the browser
        // would, and counts them as the viewer's input on the player (lastUserInputAt), so the pause that follows is the
        // viewer's (userPausedByInput), which the return to the tab leaves, as the dead-player check does. A handler
        // Twitch would register later counts the same way. Off with localStorage 'matteo12sa_holdMediaKeyPause' = 'false'.
        try {
            if (typeof MediaSession !== 'undefined' && navigator.mediaSession && localStorage.getItem('matteo12sa_holdMediaKeyPause') !== 'false') {
                const setActionHandler = MediaSession.prototype.setActionHandler;
                MediaSession.prototype.setActionHandler = maskAsNative(function(action, handler) {
                    const counted = typeof handler === 'function' ? function() {
                        playerBufferState.lastUserInputAt = Date.now();
                        playerBufferState.lastUserInputKind = 'media';// MATTEO12SA 39.7.0
                        return handler.apply(this, arguments);
                    } : handler;
                    return setActionHandler.call(this, action, counted);
                }, 'setActionHandler');
                navigator.mediaSession.setActionHandler('pause', () => getOwnPlayerVideo()?.pause());
                navigator.mediaSession.setActionHandler('play', () => getOwnPlayerVideo()?.play()?.catch?.(() => {}));
            }
        } catch {}
        let wasVideoPlaying = true;
        const visibilityChange = () => {
            const video = getPlayerVideoElement();// MATTEO12SA: the player's own video
            if (!video) return;
            if (isPageHidden()) {
                wasVideoPlaying = !video.paused && !video.ended;
                return;
            }
            if (!playerBufferState.hasStreamStarted) {
                playerBufferState.hasStreamStarted = true;
            }
            if (playerBufferState.isLive && wasVideoPlaying && !video.ended && video.paused) {// MATTEO12SA: live only; a paused VOD is left alone
                if (playerBufferState.userPausedByInput) {// MATTEO12SA 38.2.0: the viewer's pause (media controls while hidden)
                    vaftLog('[AD DEBUG] Tab visible again: the viewer paused the player while it was hidden — left paused');
                    return;
                }
                video.play()?.catch?.(() => {});
            }
        };
        document.addEventListener('visibilitychange', visibilityChange);
        // Hooks for preserving volume / resolution
        try {
            const keysToCache = [
                'video-quality',
                'video-muted',
                'volume',
                'lowLatencyModeEnabled',// Low Latency
                'persistenceEnabled',// Mini Player
            ];
            const cachedValues = new Map();
            for (let i = 0; i < keysToCache.length; i++) {
                cachedValues.set(keysToCache[i], localStorage.getItem(keysToCache[i]));
            }
            const realSetItem = localStorage.setItem;
            localStorage.setItem = maskAsNative(function(key, value) {
                if (cachedValues.has(key)) {
                    cachedValues.set(key, value);
                }
                realSetItem.apply(this, arguments);
            }, 'setItem');
            // MATTEO12SA 38.1.1: a removed key must read as removed (the cache kept the old quality, and the next
            // reload saved it back).
            const realRemoveItem = localStorage.removeItem;
            localStorage.removeItem = maskAsNative(function(key) {
                if (cachedValues.has(key)) {
                    cachedValues.set(key, null);
                }
                realRemoveItem.apply(this, arguments);
            }, 'removeItem');
            const realGetItem = localStorage.getItem;
            localStorage.getItem = maskAsNative(function(key) {
                if (cachedValues.has(key)) {
                    return cachedValues.get(key);
                }
                return realGetItem.apply(this, arguments);
            }, 'getItem');
            if (localStorage.getItem === realGetItem) {
                // These hooks are useful to preserve player state on player reload
                // Firefox doesn't allow hooking of localStorage functions but chrome does
                localStorageHookFailed = true;
            }
        } catch (err) {
            vaftLog('localStorageHooks failed ' + err)
            localStorageHookFailed = true;
        }
    }
    declareOptions(window);
    try {
        const lsReloadAfterAd = localStorage.getItem('twitchAdSolutions_reloadPlayerAfterAd');
        if (lsReloadAfterAd !== null) {
            ReloadPlayerAfterAd = lsReloadAfterAd === 'true';
        }
        const lsReloadCooldown = parseInt(localStorage.getItem('twitchAdSolutions_reloadCooldownSeconds'));
        if (!isNaN(lsReloadCooldown) && lsReloadCooldown >= 0) {
            ReloadCooldownSeconds = lsReloadCooldown;
        }
        const lsDisableReloadCap = localStorage.getItem('twitchAdSolutions_disableReloadCap');
        if (lsDisableReloadCap !== null) {
            DisableReloadCap = lsDisableReloadCap === 'true';
        }
        const lsEarlyReload = parseInt(localStorage.getItem('twitchAdSolutions_earlyReloadPollThreshold'));
        if (!isNaN(lsEarlyReload) && lsEarlyReload >= 0) {
            EarlyReloadPollThreshold = lsEarlyReload;
        }
        const lsPlayerType = localStorage.getItem('twitchAdSolutions_playerType');
        if (lsPlayerType !== null) {
            ForceAccessTokenPlayerType = lsPlayerType;
        }
        const lsPinBackup = localStorage.getItem('twitchAdSolutions_pinBackupPlayerType');
        if (lsPinBackup !== null) {
            PinBackupPlayerType = lsPinBackup === 'true';
        }
        const lsPreferLow = localStorage.getItem('twitchAdSolutions_preferLowQualityBackup');
        if (lsPreferLow === 'false') {
            PreferLowQualityBackup = false;
            vaftLog('[AD DEBUG] PreferLowQualityBackup disabled via localStorage — no autoplay (360p) last resort');
        }
        const lsFastAutoplay = localStorage.getItem('twitchAdSolutions_fastAutoplayFirstTry');
        if (lsFastAutoplay === 'false') {
            FastAutoplayFirstTry = false;
            vaftLog('[AD DEBUG] FastAutoplayFirstTry disabled via localStorage — full Source-tier probe on every break (no autoplay fast-path)');
        }
        const lsRecoverFromSilentMute = localStorage.getItem('twitchAdSolutions_recoverFromSilentMute');
        if (lsRecoverFromSilentMute === 'false') {
            RecoverFromSilentMute = false;
            vaftLog('[AD DEBUG] RecoverFromSilentMute disabled via localStorage — hard-reload backstop respects already-muted state, mid-session manual mutes preserved across reloads');
        }
        if (localStorage.getItem('matteo12sa_blockShrinkAds') === 'false') {// MATTEO12SA
            RemoveClientAdSlotMarkers = false;
            vaftLog('[AD DEBUG] Client-side ad slot markers kept via localStorage — Twitch may shrink the stream for an ad');
        }
        // MATTEO12SA 38.1.0: each backup-stream change can be switched off on its own.
        if (localStorage.getItem('matteo12sa_alignBackupSequence') === 'false') {
            AlignBackupSequence = false;
            vaftLog('[AD DEBUG] Backup sequence alignment disabled via localStorage');
        }
        if (localStorage.getItem('matteo12sa_keepBackupSessions') === 'false') {
            KeepBackupSessions = false;
            vaftLog('[AD DEBUG] Ad-laden backup sessions are not kept (localStorage) — a new token on every poll');
        }
        if (localStorage.getItem('matteo12sa_untrackedReload') === 'false') {
            UntrackedReload = false;
            vaftLog('[AD DEBUG] Untracked-playlist reload disabled via localStorage');
        }
        if (localStorage.getItem('matteo12sa_stripVodAds') === 'false') {// MATTEO12SA 40.0.1
            StripVodAds = false;
            vaftLog('[AD DEBUG] Stitched VOD ads left in via localStorage — a VOD served like a live stream is handled as in 39.7.0');
        }
        if (localStorage.getItem('matteo12sa_removeBlankedAdMarkers') === 'false') {// MATTEO12SA 38.2.0
            RemoveBlankedAdMarkers = false;
            vaftLog('[AD DEBUG] Ad markers kept on blanked playlists via localStorage — Twitch may show its ad message');
        }
        if (localStorage.getItem('matteo12sa_nativeAdEnd') === 'false') {// MATTEO12SA 38.3.0
            NativeAdEnd = false;
            vaftLog('[AD DEBUG] End of break without reload disabled via localStorage — the player is reloaded after every backup');
        }
        // MATTEO12SA 38.4.0: each change of the end of a break can be switched off on its own.
        if (localStorage.getItem('matteo12sa_liveMarkerBreakEnd') === 'false') {
            LiveMarkerBreakEnd = false;
            vaftLog('[AD DEBUG] LiveMarkerBreakEnd disabled via localStorage — a break ends once Twitch drops its finished ads (~30 s after them)');
        }
        if (localStorage.getItem('matteo12sa_earlyAdRelease') === 'false') {
            EarlyAdRelease = false;
            vaftLog('[AD DEBUG] EarlyAdRelease disabled via localStorage — the finished ads stay listed (blanked) until Twitch drops them, and the break waits for 4 live segments after them');
        }
        if (localStorage.getItem('matteo12sa_skipReloadAfterRelease') === 'false') {
            SkipReloadAfterRelease = false;
            vaftLog('[AD DEBUG] SkipReloadAfterRelease disabled via localStorage — a break that gave the player blank video ends with a reload');
        }
        if (localStorage.getItem('matteo12sa_noReplayWhileAllAds') === 'false') {
            NoReplayWhileAllAds = false;
            vaftLog('[AD DEBUG] NoReplayWhileAllAds disabled via localStorage — the last seconds of the stream are replayed while every backup carries ads');
        }
        // MATTEO12SA 38.5.0: each "zero 360p" change can be switched off on its own.
        if (localStorage.getItem('matteo12sa_mobileFeedBackup') === 'false') {
            BackupPlayerTypes = BackupPlayerTypes.filter(type => type !== 'mobile_feed');
            WarmBackupTypes = WarmBackupTypes.filter(type => type !== 'mobile_feed');
            vaftLog('[AD DEBUG] mobile_feed backup disabled via localStorage');
        }
        if (localStorage.getItem('matteo12sa_backupAsOwnViewer') === 'false') {
            BackupAsOwnViewer = false;
            vaftLog('[AD DEBUG] BackupAsOwnViewer disabled via localStorage — backup tokens carry the page identity and its playback session, as in 38.4.0');
        }
        if (localStorage.getItem('matteo12sa_warmBackups') === 'false') {
            WarmBackupTypes = [];
            vaftLog('[AD DEBUG] Backups opened ahead disabled via localStorage — the break opens them');
        }
        if (localStorage.getItem('matteo12sa_fullQualityFirst') === 'false') {
            FullQualityFirst = false;
            vaftLog('[AD DEBUG] FullQualityFirst disabled via localStorage — no quality checks while autoplay is playing');
        }
        if (localStorage.getItem('matteo12sa_liveTable') === 'false') {
            LiveTable = false;
            vaftLog('[AD DEBUG] LiveTable disabled via localStorage — the engine of 38.5.0 reads every playlist');
        }
        const lsDisablePostBreakWedge = localStorage.getItem('twitchAdSolutions_disablePostBreakWedge');
        if (lsDisablePostBreakWedge === 'true') {
            DisablePostBreakWedge = true;
            vaftLog('[AD DEBUG] Post-break video-wedge recovery DISABLED via localStorage — audio-alive/video-frozen after a break will not be auto-recovered');
        }
        const lsHideAdOverlay = localStorage.getItem('twitchAdSolutions_hideAdOverlay');
        if (lsHideAdOverlay === 'true') {
            const style = document.createElement('style');
            style.textContent = '.tas-adblock-overlay { display: none !important; }';
            (document.head || document.documentElement).appendChild(style);
        }
    } catch {}
    vaftLog('[AD DEBUG] Config: ReloadPlayerAfterAd = ' + ReloadPlayerAfterAd + ', ForceAccessTokenPlayerType = ' + ForceAccessTokenPlayerType + ', PinBackupPlayerType = ' + PinBackupPlayerType);
    keepPageVisibleForTwitch();// MATTEO12SA
    trackUserInput();// MATTEO12SA
    hookWindowWorker();
    hookFetch();
    monitorPlayerBuffering();
    if (document.readyState === "complete" || document.readyState === "interactive") {
        onContentLoaded();
    } else {
        window.addEventListener("DOMContentLoaded", function() {
            onContentLoaded();
        });
    }
    // MATTEO12SA: matteo12saDebug() shows the detailed journal, matteo12saDebug(false) goes back to the short one.
    window.matteo12saDebug = (on) => {
        vaftLog.debug = on !== false;
        try { localStorage.setItem('matteo12sa_debug', vaftLog.debug ? '1' : '0'); } catch {}
        postTwitchWorkerMessage('SetDebugLog', vaftLog.debug);
        vaftLog('Journal détaillé ' + (vaftLog.debug ? 'activé' : 'désactivé'), 'info');
    };
    window.simulateAds = (depth) => {
        if (depth === undefined || depth < 0) {
            vaftLog('Ad depth parameter required (0 = no simulated ad, 1+ = use backup player for given depth)');
            return;
        }
        postTwitchWorkerMessage('SimulateAds', depth);
    };
})();

// VOD pre-roll: isolated VAST handling for pre-roll and mid-roll of archives and highlights, on VOD pages and channel-page replays; shared guard with the validated companion.
(() => {
    'use strict';

    // Keep the scope of the validated companion's @match rules.
    if (window.location.origin !== 'https://www.twitch.tv' && window.location.origin !== 'https://twitch.tv') return;

    try { if (window.top !== window.self) return; } catch { return; }
    const installedKey = Symbol.for('MATTEO12SA.vaft.vodVastTest');
    if (window[installedKey]) return;

    // VAST 3.0 section 2.4.2.4: an empty VAST denotes a no-ad response.
    const noAdUrl = 'data:application/xml;charset=utf-8,%3CVAST%20version%3D%223.0%22%3E%3C%2FVAST%3E';

    // Twitch page hosting the player: a VOD page, or a channel page replaying a VOD.
    function getTwitchPagePath(url) {
        if (url.origin !== 'https://www.twitch.tv' && url.origin !== 'https://twitch.tv') return null;
        if (url.username || url.password) return null;
        return url.pathname.replace(/\/$/, '') || '/';
    }

    function isCapturedVodPreroll(method, input) {
        // Leave unusual arguments to the native implementation without coercing them twice.
        if (typeof method !== 'string' || method.toUpperCase() !== 'GET') return false;
        if (typeof input !== 'string' && !(input instanceof URL)) return false;
        try {
            const page = new URL(window.location.href);
            const pagePath = getTwitchPagePath(page);
            if (!pagePath) return false;

            const url = new URL(input, page);
            if (url.origin !== 'https://edge.ads.twitch.tv' ||
                url.pathname !== '/2018-01-01/3p/ads' || url.username || url.password) return false;

            const params = url.searchParams;
            for (const key of ['rt', 'bp', 'pbid', 'u', 'pj', 'slots']) {
                if (params.getAll(key).length !== 1) return false;
            }
            if (params.get('rt') !== 'vast3' || !['preroll', 'midroll'].includes(params.get('bp')) ||
                params.get('pbid') !== 'twitch') return false;
            if (getTwitchPagePath(new URL(params.get('u'))) !== pagePath) return false;

            const detailsText = params.get('pj');
            const slotsText = params.get('slots');
            if (detailsText.length > 8192 || slotsText.length > 4096) return false;
            const details = JSON.parse(detailsText);
            const slots = JSON.parse(slotsText);
            return details?.delivery_type === 'csai' && details?.adunit === 'web_csai' &&
                ['ARCHIVE', 'HIGHLIGHT'].includes(details?.v) && Array.isArray(slots) && slots.length === 1 &&
                slots[0]?.id === 'twitch-player-ui' && slots[0]?.mt === 'v';
        } catch {
            return false;
        }
    }

    // One console line per blocked request, with the same tag as the live engine.
    let blockedRequests = 0;
    function reportBlocked(url) {
        try {
            const placement = new URL(url, window.location.href).searchParams.get('bp') === 'midroll' ? 'mid-roll' : 'pré-roll';
            console.log('%cMATTEO12SA%c %s', 'background:#9146FF;color:#fff;font-weight:bold;padding:1px 6px;border-radius:3px',
                'color:#22a06b', 'Pub VOD bloquée (' + placement + '), demande n° ' + (++blockedRequests));
        } catch {}
    }

    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
        if (!isCapturedVodPreroll(method, url)) return originalOpen.apply(this, arguments);
        const args = Array.from(arguments);
        args[1] = noAdUrl;
        reportBlocked(url);
        // Native XHR handles headers, response types, abort, reuse and events.
        return originalOpen.apply(this, args);
    };
    window[installedKey] = true;
})();

// Client-side ads (MATTEO12SA, 38.0.8): Twitch's own ad manager is declined, and a pause-ad request that still leaves gets Twitch's own "no ad" answer.
(() => {
    'use strict';

    // Same scope as the VOD module: Twitch's own pages, top frame only.
    if (window.location.origin !== 'https://www.twitch.tv' && window.location.origin !== 'https://twitch.tv') return;
    try { if (window.top !== window.self) return; } catch { return; }
    const installedKey = Symbol.for('MATTEO12SA.vaft.clientAds');
    if (window[installedKey]) return;
    window[installedKey] = true;
    // 38.0.9: where the decline stands, read by the missed-ad alarm below.
    const shared = window[Symbol.for('MATTEO12SA.vaft.displayAdsState')] = { state: 'en recherche' };
    // Opt-out: localStorage 'matteo12sa_blockDisplayAds' = 'false', then reload.
    try { if (localStorage.getItem('matteo12sa_blockDisplayAds') === 'false') { shared.state = 'désactivé par le réglage'; return; } } catch {}

    // Same tag as the live engine. level 'ok' (green) and 'warn' (orange) are always shown; lines without a level are
    // the detailed journal (matteo12saDebug()).
    function log(text, level) {
        try {
            if (!level && localStorage.getItem('matteo12sa_debug') !== '1') return;
            console.log('%cMATTEO12SA%c %s', 'background:#9146FF;color:#fff;font-weight:bold;padding:1px 6px;border-radius:3px',
                level === 'ok' ? 'color:#22a06b' : level === 'warn' ? 'color:#d97706' : 'color:#888', text);
        } catch {}
    }

    // Pause ad: asked with fetch to edge.ads.twitch.tv/ads with afmt=PAUSE_ADS, on live and VOD alike (measured on
    // 29 Nov 2026). Twitch answers an empty 204 when it has no ad, so that answer is given here, without a request.
    // It only matters when the decline below did not take, since a declined manager does not send it.
    function isPauseAdRequest(input, init) {
        try {
            // Every page fetch passes here: a text test first, the address is parsed only for a likely pause ad.
            const isRequest = typeof Request === 'function' && input instanceof Request;
            const href = typeof input === 'string' ? input : input instanceof URL ? input.href : isRequest ? input.url : '';
            if (!href.includes('PAUSE_ADS')) return false;
            const method = init && init.method !== undefined ? init.method : isRequest ? input.method : 'GET';
            if (typeof method !== 'string' || method.toUpperCase() !== 'GET') return false;
            const url = new URL(href, window.location.href);
            if (url.origin !== 'https://edge.ads.twitch.tv' || url.pathname !== '/ads' || url.username || url.password) return false;
            const formats = url.searchParams.getAll('afmt');
            return formats.length === 1 && formats[0] === 'PAUSE_ADS';
        } catch {
            return false;
        }
    }
    let blockedPauseAds = 0;
    const pageFetch = window.fetch;
    if (typeof pageFetch === 'function') {
        const fetchWrapper = function (input, init) {
            if (!isPauseAdRequest(input, init)) return pageFetch.apply(this, arguments);
            log('Pub à la pause bloquée, demande n° ' + (++blockedPauseAds), 'ok');
            return Promise.resolve(new Response(null, { status: 204 }));
        };
        fetchWrapper.toString = () => 'function fetch() { [native code] }';
        window.fetch = fetchWrapper;
    }

    // Display ads (the pause ad among them) come from Twitch's client-side ad manager, which drains its queue as
    // "declineReason ? cmd.decline(reason) : isReady && cmd.fn()": cmd.fn() sends the request, so a declined manager
    // asks for nothing. Twitch uses that switch itself (Turbo), and {sendEvent: false} is its own option for not
    // reporting the decline. The class is found in webpack's module registry by its static methods, so no module
    // number is written here. Approach of scamorza/TwitchAdBlock and 0rpi/twitch-adblock-userscript (MIT).
    // Measured on 29 Nov 2026: found in 0.5 s for about 10 ms of work, after which the pause-ad request no longer
    // leaves, on live and VOD. The VOD pre-roll is asked by the player, not by this manager: the VOD module handles it.
    const DeclineReason = 'player_size';// a reason from Twitch's own list
    const FastAttempts = 240;// every 500 ms for 2 min (a cold cache can take ~20 s), then every 10 s
    // Keep scans tied to the queue instance. Navigation can replace a registry under the same name.
    const registries = new Map();
    let manager = null;
    let owner = null;
    let pending = false;
    let attempts = 0;
    let declinedOnce = false;
    let declineFailed = false;
    let missShown = false;// the "manager not found" warning was shown (with a player on the page)

    // webpack runs the callback of a pushed chunk with its require once it owns the array; before that the push is
    // a plain append, so the entry is taken back out (null: try again later). A string chunk id, as FrankerFaceZ's
    // wrapper of push expects. false: the callback ran without a usable require, so this registry is not tried again.
    function getWebpackRequire(queue) {
        let req = null;
        const entry = [['matteo12sa-' + Math.random().toString(36).slice(2)], {}, (r) => { req = r; }];
        queue.push(entry);
        if (req === null) {
            const at = queue.indexOf(entry);
            if (at !== -1) queue.splice(at, 1);
            return null;
        }
        return typeof req === 'function' && req.m ? req : false;
    }
    // Name of the require parameter of a module factory: '' when it takes none, null when unreadable.
    function requireParameter(source) {
        const head = /^\s*(?:async\s+)?(?:function\b)?\s*[\w$]*\s*\(([^)]*)\)\s*(?:=>|\{)/.exec(source);
        if (!head) return /^\s*[\w$]+\s*=>/.test(source) ? '' : null;
        const params = head[1].split(',').map((p) => p.trim());
        if (params.length < 3 || !params[2]) return '';
        return /^[\w$]+$/.test(params[2]) ? params[2] : null;
    }
    // webpack does not say which modules already ran. Running the manager's module is safe once every module it
    // requires, directly or not, is registered; before that it would throw half-way and leave a broken module for
    // Twitch's own code. Returns the first module that is missing (or unreadable), null when all are there.
    function missingDependency(req, id, seen) {
        if (seen.has(id)) return null;
        seen.add(id);
        const factory = Object.prototype.hasOwnProperty.call(req.m, id) ? req.m[id] : null;
        if (typeof factory !== 'function') return id;
        const source = Function.prototype.toString.call(factory);
        const name = requireParameter(source);
        if (name === null) return id;
        if (!name) return null;
        // Module numbers only; the minifier writes round ones in e-notation (381e3 is module 381000).
        // Match a literal identifier, then compare it as data. No parameter is inserted into a regexp.
        const calls = /(?:^|[^\w$.])([\w$]+)\(\s*(\d+(?:e\d+)?)\s*\)/g;
        for (const call of source.matchAll(calls)) {
            if (call[1] !== name) continue;
            const missing = missingDependency(req, String(Number(call[2])), seen);
            if (missing !== null) return missing;
        }
        return null;
    }
    function findManager({ req, scanned, waiting }) {
        for (const id of Object.keys(req.m)) {
            if (scanned.has(id)) continue;
            let source = '';
            try { source = Function.prototype.toString.call(req.m[id]); } catch {}
            // Both names: the component that calls startProcessingRequests does not hold the class.
            if (!source.includes('startProcessingRequests') || !source.includes('declineReason')) { scanned.add(id); continue; }
            // Not checked again until the module that was missing last time is registered.
            const missing = waiting.get(id);
            if (missing !== undefined && !Object.prototype.hasOwnProperty.call(req.m, missing)) continue;
            const stillMissing = missingDependency(req, id, new Set());
            if (stillMissing !== null) { waiting.set(id, stillMissing); continue; }
            scanned.add(id);
            let exports;
            try { exports = req(id); } catch { continue; }
            for (const name of Object.keys(exports || {})) {
                let value;
                try { value = exports[name]; } catch { continue; }
                if (typeof value === 'function' && typeof value.startProcessingRequests === 'function' && typeof value.decline === 'function') {
                    return value;
                }
            }
        }
        return null;
    }
    // Every webpack registry of the page; one that throws (a wrapped push, a getter) must not stop the others.
    function findInRegistries() {
        for (const key of Object.keys(window)) {
            if (!/^webpackChunk/.test(key)) continue;
            try {
                const queue = window[key];
                if (registries.get(key)?.queue === queue) continue;
                registries.delete(key);
                const req = queue && typeof queue.push === 'function' ? getWebpackRequire(queue) : null;
                if (req !== null) registries.set(key, { key, queue, req, scanned: new Set(), waiting: new Map() });
            } catch {}
        }
        for (const registry of registries.values()) {
            let found = null;
            try { found = registry.req && window[registry.key] === registry.queue && findManager(registry); } catch {}
            if (found) {
                owner = { key: registry.key, queue: registry.queue };
                return found;
            }
        }
        return null;
    }
    function declineDisplayAds() {
        if (owner && window[owner.key] !== owner.queue) {
            manager = owner = null;
            pending = declineFailed = false;
            attempts = 0;
            shared.state = 'en recherche';
        }
        if (!manager) {
            attempts++;
            manager = findInRegistries();
            if (!manager) {
                // Not found, or found but some module it needs never registered. Shown once a player is on the page
                // (the manager is there on live and VOD pages), even if that comes later: Twitch probably changed it.
                if (attempts >= FastAttempts) {
                    shared.state = 'gestionnaire introuvable';
                    const missed = 'Le gestionnaire de pubs de Twitch reste introuvable : des pubs fixes peuvent passer (la pub à la pause reste bloquée)';
                    if (!missShown && document.querySelector('.video-player')) {
                        missShown = true;
                        log(missed, 'warn');
                    } else if (attempts === FastAttempts) {
                        log(missed);
                    }
                }
                return;
            }
            registries.clear();
            if (manager.declineReason) log('Pubs fixes déjà refusées par Twitch (' + manager.declineReason + ')');
        }
        // Give a deferred decline one tick to take effect. Never send it twice while waiting.
        if (manager.declineReason && !pending) {
            shared.state = 'refusées';
            declineFailed = false;
            return;
        }
        if (declineFailed) return;
        if (!pending) {
            try { manager.decline(DeclineReason, { sendEvent: false }); } catch {}
            if (!manager.declineReason) {
                pending = true;
                shared.state = 'refus en attente';
                return;
            }
        }
        pending = false;
        if (!manager.declineReason) {
            declineFailed = true;
            shared.state = 'refus sans effet';
            log('Le refus des pubs fixes ne prend plus (Twitch a changé) : des pubs fixes peuvent passer (la pub à la pause reste bloquée)', 'warn');
            return;
        }
        shared.state = 'refusées';
        if (!declinedOnce) {
            declinedOnce = true;
            log('Pubs fixes refusées à la source (dont la pub à la pause)', 'ok');
        } else {
            log('Pubs fixes refusées à nouveau (Twitch avait remis son gestionnaire à zéro)');
        }
    }
    (function tick() {
        try { declineDisplayAds(); } catch (err) { log('Recherche du gestionnaire de pubs : ' + (err && err.message || err)); }
        setTimeout(tick, manager ? 5000 : attempts < FastAttempts ? 500 : 10000);
    })();
})();

// Missed-ad alarm (MATTEO12SA, 38.0.9): when Twitch shows an ad that the script did not block, the console says so, with what is needed to fix it.
(() => {
    'use strict';

    // Same scope as the other modules: Twitch's own pages, top frame only. Read only: nothing is hidden or reloaded.
    if (window.location.origin !== 'https://www.twitch.tv' && window.location.origin !== 'https://twitch.tv') return;
    try { if (window.top !== window.self) return; } catch { return; }
    const installedKey = Symbol.for('MATTEO12SA.vaft.missedAdAlarm');
    if (window[installedKey]) return;
    window[installedKey] = true;

    // Always shown, as they are meant to be copied into a report: the alarm in orange, the details plain.
    function log(text, level) {
        try {
            console.log('%cMATTEO12SA%c %s', 'background:#9146FF;color:#fff;font-weight:bold;padding:1px 6px;border-radius:3px',
                level === 'warn' ? 'color:#d97706' : '', text);
        } catch {}
    }

    // Ad requests that really left the page (one answered locally never shows here): host and path, plus placement and
    // format only, as the rest of an ad address identifies the viewer. Every resource of the page passes here: the
    // text test comes first, an address is parsed only for an ad server.
    const AdHosts = /^https:\/\/([^/]+\.)?(ads\.twitch\.tv|amazon-adsystem\.com|doubleclick\.net|imasdk\.googleapis\.com)\//;
    const recentAdRequests = [];
    try {
        new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
                if (!AdHosts.test(entry.name) || entry.name.includes('BLOCKER_PROBE')) continue;// BLOCKER_PROBE: Twitch's own ad-blocker test, on every page
                let url;
                try { url = new URL(entry.name); } catch { continue; }
                const bp = url.searchParams.get('bp'), afmt = url.searchParams.get('afmt');
                recentAdRequests.push({ at: Date.now(), what: url.hostname + url.pathname.slice(0, 40) + (bp ? ' bp=' + bp : '') + (afmt ? ' afmt=' + afmt : '') });
                if (recentAdRequests.length > 20) recentAdRequests.shift();
            }
        }).observe({ type: 'resource', buffered: true });
    } catch {}

    // Twitch's own ad UI in its player: label and countdown of a video ad ("video-ad-label", "video-ad-countdown"...),
    // ad banner (the watchdog list of Helli24/TwitchAdSolutions, MIT). The name is checked first: "video-ad" as a whole
    // part of it, never an ad-free (Turbo) offer. Then it counts only with visible text, so an empty placeholder never
    // triggers.
    const AdUiSelector = '[data-a-target*="video-ad"],[data-test-selector*="video-ad"],[data-test-selector="ad-banner-default-id"]';
    function findAdUi() {
        for (const el of document.querySelectorAll(AdUiSelector)) {
            const name = el.getAttribute('data-a-target') || el.getAttribute('data-test-selector') || '';
            if (!/(^|-)video-ad(-|$)|^ad-banner/.test(name) || /free/i.test(name)) continue;
            const text = (el.textContent || '').trim().replace(/\s+/g, ' ');
            if (!text || !el.getClientRects().length || el.closest('.tas-adblock-overlay')) continue;
            return 'étiquette de pub de Twitch affichée (' + name + ' : « ' + text.slice(0, 50) + ' »)';
        }
        return null;
    }
    // The picture pushed into a corner for an ad (squeezeback): Twitch's <video> fills the player box whatever the
    // stream's shape, so a box clearly smaller than the player with the player's own proportions is the stream pushed
    // aside. Letterboxing changes the proportions, and a mini-player shrinks both boxes. scamorza/TwitchAdBlock (MIT)
    // watches the same sign.
    function findShrunkPicture(player) {
        const video = player.querySelector('video:not([data-tas-ad-hidden])');
        if (!video) return null;
        const p = player.getBoundingClientRect(), v = video.getBoundingClientRect();
        if (p.width < 250 || p.height < 140 || !v.width || !v.height) return null;
        const ratio = v.width / p.width;
        const sameShape = Math.abs(v.width / v.height - p.width / p.height) <= (p.width / p.height) * 0.05;
        return ratio < 0.9 && sameShape ? 'image du direct rétrécie à ' + Math.round(ratio * 100) + ' % du lecteur (pub en incrustation ?)' : null;
    }

    function report(clue) {
        const path = location.pathname;
        const banner = document.querySelector('.tas-adblock-overlay');
        const blocking = !!banner && banner.style.display !== 'none';
        const videos = [...document.getElementsByTagName('video')].map((v) => {
            const src = v.currentSrc || v.getAttribute('src') || '';
            let where = 'sans source';
            if (src.startsWith('blob:')) where = 'flux du lecteur';
            else if (src) { try { where = new URL(src, location.href).hostname; } catch { where = 'source illisible'; } }
            return where + (v.dataset.tasAdHidden ? ' (cachée par le script)' : '') + (v.paused ? ', en pause' : '');
        });
        const recent = recentAdRequests.filter((r) => Date.now() - r.at < 120000).map((r) => r.what);
        const displayAds = window[Symbol.for('MATTEO12SA.vaft.displayAdsState')]?.state || 'inconnu';
        const version = window[Symbol.for('MATTEO12SA.vaft.version')] || 'inconnue';
        log('Une pub semble passer sans être bloquée : copie ces lignes pour la signaler', 'warn');
        log('Indice : ' + clue);
        log('Page : ' + (path.startsWith('/videos/') ? 'VOD ' : 'direct ') + path + ' — script ' + version +
            ' — coupure pub gérée par le script : ' + (blocking ? 'oui' : 'non') + ' — pubs fixes : ' + displayAds);
        log('Vidéos sur la page : ' + (videos.length ? videos.join(' ; ') : 'aucune'));
        log('Demandes de pub parties ces 2 dernières minutes : ' + (recent.length ? recent.join(' ; ') : 'aucune'));
    }

    // Playlist clue from the live engine's worker (segments that are not live, with no known ad marker).
    window.addEventListener('matteo12sa-missed-ad', (e) => { try { report(String(e.detail)); } catch {} });

    // Checked every second on a page with a player, outside the breaks the script blocks: during those, Twitch shows
    // its own label anyway ("Retrouvez <chaîne> après cette publicité", seen on 30 Nov 2026 while the ad was blocked),
    // so neither its label nor the picture means an ad got through (Helli24's watchdog waits for no break either).
    // The same 15 s after such a break, while the player reloads and Twitch's label may linger. A clue must hold 2 s (a
    // resize or a layout change does not), then one alarm per appearance (lastAt >= since), and at most one a minute
    // for each clue.
    const watches = [findAdUi, findShrunkPicture].map((find) => ({ find, since: 0, lastAt: -Infinity }));
    let lastBlockingAt = -Infinity;
    setInterval(() => {
        const now = Date.now();
        const player = document.querySelector('.video-player');
        const banner = document.querySelector('.tas-adblock-overlay');
        if (banner && banner.style.display !== 'none') lastBlockingAt = now;
        const afterBreak = now - lastBlockingAt < 15000;
        for (const watch of watches) {
            let clue = null;
            try { clue = player && !afterBreak && watch.find(player); } catch {}
            if (!clue) { watch.since = 0; continue; }
            watch.since ||= now;
            if (watch.lastAt < watch.since && now - watch.since >= 2000 && now - watch.lastAt >= 60000) {
                watch.lastAt = now;
                try { report(clue); } catch {}
            }
        }
    }, 1000);
})();
