// ==UserScript==
// @name         TwitchAD VAFT MATTEO12SA
// @namespace    https://github.com/MATTEO12SA/twitch-vaft-violentmonkey
// @version      40.1.0
// @description  Bloque les publicités Twitch en direct (moteur vaft 68.5.7 de ryanbr/TwitchAdSolutions), filtre les pré-rolls et mid-rolls VOD VAST pris en charge, et refuse les pubs fixes dont la pub à la pause.
// @updateURL    https://raw.githubusercontent.com/MATTEO12SA/TwitchAdBlockDirectsVOD/main/vaft.user.js
// @downloadURL  https://raw.githubusercontent.com/MATTEO12SA/TwitchAdBlockDirectsVOD/main/vaft.user.js
// @homepageURL  https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD
// @supportURL   https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/issues
// @author       https://github.com/cleanlock/VideoAdBlockForTwitch#credits
// @match        *://*.twitch.tv/*
// @run-at       document-start
// @inject-into  page
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      gql.twitch.tv
// @connect      ttvnw.net
// @license      MIT; https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/blob/main/LICENSE
// @copyright    2020-present TwitchAdSolutions Contributors, 2026 MATTEO12SA (modifications)
// ==/UserScript==
(function(window) {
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
    const MATTEO12SA_VERSION = '40.1.0';
    vaftLog('[AD DEBUG] TwitchAdSolutions vaft v' + ourTwitchAdSolutionsVersion + ' loading');
    if (!_isNested) vaftLog('Twitch Ad Block ' + MATTEO12SA_VERSION + ' chargé', 'info');
    window[Symbol.for('MATTEO12SA.vaft.version')] = MATTEO12SA_VERSION;// MATTEO12SA: quoted by the missed-ad alarm
    window[Symbol.for('MATTEO12SA.vaft.playsChannel')] = channel => playsChannel(getPlayerAndState()?.player || {}, channel);// asked by the missed-ad alarm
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
        (level === 'error' ? console.error : console.log)('%cTAB40 · MATTEO12SA%c %s', tag, style, String(text).replace(/^\[AD DEBUG\] /, ''), ...extra);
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
        scope.OpeningWithoutAd = true;// MATTEO12SA 40.0.23: page only, see askWithoutOpeningAd. Off with localStorage matteo12sa_openingWithoutAd = false.
        scope.VideoFirst = true;// MATTEO12SA 40.1.0: page only, see videoFirst in hookFetch. Off with localStorage matteo12sa_videoFirst = false.
        scope.WholeStart = true;// MATTEO12SA 40.1.0: see wholeStart in hookWorkerFetch. Off with localStorage matteo12sa_wholeStart = false.
        scope.UsualPlayer = true;// MATTEO12SA 40.1.0: page only, see keepUsualPlayer. Off with localStorage matteo12sa_usualPlayer = false.
        scope.VideoOutsidePage = true;// MATTEO12SA 40.0.24: page only, see allowWorkerVideo. Off with localStorage matteo12sa_videoOutsidePage = false.
        scope.PreferLowQualityBackup = true;// autoplay (360p) as last-resort backup when all Source types are ad-laden. Default on; set twitchAdSolutions_preferLowQualityBackup=false to disable.
        scope.RecoverFromSilentMute = true;// On hard reload, if the element is already muted but vaft has successfully unmuted at any point earlier this session, treat it as a silent Twitch re-mute and recover via the backstop. Default on; set twitchAdSolutions_recoverFromSilentMute=false to disable (useful for users who deliberately mute mid-session).
        scope.DisablePostBreakWedge = false;// Post-break video-wedge recovery (mirrors GosuDRM/TTV-AB _checkPostBreakWedge, v12.0.0). Detects "audio running, video frozen" after an ad break — playhead advancing while the decoder emits no new frames — via getVideoPlaybackQuality().totalVideoFrames, which the currentTime-based freeze checks can't see. Default on. Set twitchAdSolutions_disablePostBreakWedge=true to turn it OFF.
        scope.DisableReloadCap = false;// If true, buffer monitor reloads unlimited times (pre-v47 behavior, risk of cascade)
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
        scope.RemoveClientAdSlotMarkers = true;// MATTEO12SA: drop Twitch's twitch-maf-ad markers, see removeClientAdSlotMarkers
        // MATTEO12SA 38.1.0, backup streams (approach of Helli24/TwitchAdSolutions v68.8.0 to v68.14.0, also in xBandaku 68.5.45):
        scope.KeepBackupSessions = true;// keep an ad-laden backup session instead of asking a new token (and a new preroll) on every poll
        scope.BackupSessionMaxAdAgeMs = 60 * 1000;// a session that has carried ads this long is replaced by a new token
        scope.UntrackedReload = true;// reload the player when an untracked live playlist carries ads, see planUntrackedAdReload
        scope.StripVodAds = true;// MATTEO12SA 40.0.0: take the stitched ads out of a VOD served like a live stream, see stripVodAds
        scope.NativeAdEnd = true;// MATTEO12SA 38.3.0: a break ends with the page's check, not a reload, see tableBreakEnded
        // MATTEO12SA 38.5.0, "zero 360p" (scamorza/TwitchAdBlock 2.3.0, MIT licence, for the backup viewer of its own; ryanbr/
        // TwitchAdSolutions 68.5.126, MIT licence, for tokens without the login): since December 2026 Twitch decides the ad
        // when a session is created, for the viewer who asks; a backup asked with the page's identity got that viewer's ad.
        scope.BackupAsOwnViewer = true;// backup tokens asked as a viewer of their own, each backup master a session of its own, see getAccessToken
        scope.AccountBackup = true;// MATTEO12SA 40.0.25: in a break of a live already playing, a backup asked with the viewer's own login, see tableBackupTypes
        scope.WarmBackupTypes = ['mobile_feed', 'site'];// idle warm-ups are master-only, see keepBackupsReady
        scope.WarmBackupCheckMs = 30 * 1000;// how often a missing or old one is opened again outside a break
        scope.WarmBackupMaxAgeMs = 8 * 60 * 1000;// a backup opened ahead this long ago is opened again
        scope.MobileManager = false;
        scope.OpeningArchive = true;
        scope.BreakArchive = true;// MATTEO12SA 40.0.25: in a mid-roll, Twitch's own recording of the live once every backup carries an ad, see prepareBreakArchive
        scope.ManagedMedia = new Map();
        scope.FullQualityFirst = true;// autoplay (360p) stays behind every full-quality type: each poll of a break checks full quality first
        scope.BackupDeviceID = null;// worker side: the backup viewer's own device ID, made once
        scope.AnonymousRefusedAt = Object.create(null);// worker side: per player type, when Twitch last refused its backup token asked as a viewer of its own
        scope.UntrackedAdReloadAskedAt = 0;// worker side: last reload asked for an untracked playlist
        scope.PictureByPicturePlaylists = new Set();// variants of Twitch's mini player: never tracked, on purpose
        scope.RecordingRefresh = null;// MATTEO12SA 40.0.27: see watchRecordingRefresh
        scope.VodPlaylists = new Set();// MATTEO12SA 40.0.0: variants of the VOD masters (addresses without query), see untrackedPlaylist
        scope.VodAdsLogged = new Set();// MATTEO12SA 40.0.0: the VOD ads already logged, see untrackedPlaylist
    }
    // MATTEO12SA 39.1.0: the URL index also holds audio-only variants, which have no resolution.
    function retireStream(streamInfo) {
        if (!streamInfo) return;
        streamInfo.Retired = true;
        for (const lane of Object.values(streamInfo.TableLanes || {})) {
            if (lane.archive) clearTimeout(lane.archive.timer);
            lane.finishOpening?.();
        }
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
            // Backup player type cycling
            BackupOpening: new Map(),
            BackupEncodingsM3U8Cache: [],
            ActiveBackupPlayerType: null,
            BackupSessionStartedAt: Object.create(null),// MATTEO12SA: per player type, when its cached backup session was fetched
            BackupSessionAdSince: Object.create(null),// MATTEO12SA: per player type, since when its cached session carries ads
            AllBackupsAdLaden: false,// MATTEO12SA: this break's last round of backups found each one with an ad (tablePollBackup)
            ViewerAdFree: false,// MATTEO12SA 38.5.0: Twitch's token says this viewer gets no ad on this channel
            SignedIn: false,// MATTEO12SA 40.0.25: Twitch's token names a signed-in viewer
            AccountAskedAt: 0,// MATTEO12SA 40.0.25: when the backup with the viewer's login was last asked
            WarmBackupCheckedAt: 0,// MATTEO12SA 38.5.0: last check of the backups opened ahead, see keepBackupsReady
            WarmBackupBusy: false,// MATTEO12SA 38.5.0: a check is running
            LastPlayerReload: 0,
            // Diagnostic flags (once-per-session)
            HasCheckedUnknownTags: false,
            LoggedOfflineTransition: false,// Detection diagnostic: set when m3u8 transitions to offline-shape mid-session.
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
    const outsidePageWorkers = new WeakSet();// MATTEO12SA 40.0.24: workers allowed to feed the video themselves
    // MATTEO12SA 40.0.24: after a click Twitch's page is busy for about 2 s, and the video already downloaded waits for it.
    // Twitch's player can feed the video from its worker instead. Its own setting allows Chrome and refuses Edge, without
    // saying why. Allow Edge too, in a copy of the message: the page keeps its configuration. Nothing changes if Twitch
    // renames or removes the setting, if the browser cannot do it, or in a player embedded in another page.
    function allowWorkerVideo(message) {
        try {
            const index = message?.funcName === 'create' ? 1 : message?.funcName === 'updatePlayerConfiguration' ? 0 : -1;
            const config = message?.args?.[index], mode = config?.features?.mseInWorkers;
            if (!VideoOutsidePage || _isNested || mode?.enable !== true || mode.supportedBrowsers?.msEdgeChromium !== false ||
                typeof MediaSourceHandle !== 'function' || MediaSource.canConstructInDedicatedWorker !== true) return;
            const args = [...message.args];
            args[index] = {...config, features:{...config.features, mseInWorkers:{...mode,
                supportedBrowsers:{...mode.supportedBrowsers, msEdgeChromium:true}}}};
            return {...message, args};
        } catch {}
    }
    // After an error of such a player, the video goes through the page again for a day, in this tab and after a page load.
    // A player reload is not enough: Twitch keeps the same player, which cannot leave this mode (checked on 22 Dec 2026).
    // True when the choice is saved, so that a page reload cannot loop.
    const VideoInPageKey = 'matteo12sa_videoInPageUntil';
    function keepVideoInPage(worker) {
        if (!VideoOutsidePage || !outsidePageWorkers.has(worker)) return false;
        VideoOutsidePage = false;
        let saved = false;
        try {
            localStorage.setItem(VideoInPageKey, String(Date.now() + 86400000));
            saved = Number(localStorage.getItem(VideoInPageKey)) > Date.now();
        } catch {}
        vaftLog('Erreur du lecteur : retour au mode vidéo habituel demandé' + (saved ? ' pour 24 h' : ', choix non enregistré'), 'warn');
        return saved;
    }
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
        let helpers;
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
                // The helper functions are constant for this page. Each worker
                // still gets its own Twitch code, options and connection state.
                if (!alreadyHooked && !helpers) helpers = [
                    vaftLog, hasAdTags, removeClientAdSlotMarkers, reportUnmarkedAdSegments,
                    planUntrackedAdReload, nextVodWindow, stripVodAds, watchRecordingRefresh, untrackedPlaylist,
                    getMatchedAdSignifiers, videoCodecFamily, sendPlaylistState, tableParse, tableLane,
                    tablePrune, tableInBreak, tableAbsorb, tableReach, tableAbsorbBlanks,
                    tableMainNumbers, tableAlignByDate, tableObserve, tableElapsed, tableServe, tablePickVariant,
                    prepareFirstMobile, tableReadBackup, openBackupSession, tableBackupTypes, tableRaceOpening,
                    tableOpenBackup, tableMoveToAvc, tableOpeningObsolete, tableFindOpeningAvc,
                    tableWantsBackup, tableCheckQuality, tableBackupHasAd, tablePollBackup,
                    tableBreakStarted, tableBreakEnded, tableLogBlank, tableStripped,
                    tableWaitingPlaylist, archiveTail, archiveBody, askArchive, findArchive, prepareOpeningArchive, openingArchiveWindow,
                    prepareBreakArchive, breakArchiveWindow,
                    serveLiveTable, checkSilentBreak, processPlaylist, hookWorkerFetch, declareOptions,
                    getAccessToken, backupMasterUrl, keepBackupsReady, gqlRequest, workerRequest,
                    parseAttributes, fetchPlaylistWithin, getServerTimeFromM3u8,
                    replaceServerTimeInM3u8, retireStream, pruneStreamInfos, createStreamInfo,
                ].join('\n');
                const newBlobStr = alreadyHooked ? null : `
                    const pendingFetchRequests = new Map();
                    ${helpers}
                    const workerString = ${JSON.stringify(prefetchedWorkerJs)};
                    declareOptions(self);
                    vaftLog.debug = ${vaftLog.debug === true};
                    if (!self.__tasPruneInterval) {
                        self.__tasPruneInterval = setInterval(pruneStreamInfos, 5 * 60 * 1000);
                    }
                    PreferLowQualityBackup = ${PreferLowQualityBackup};
                    RemoveClientAdSlotMarkers = ${RemoveClientAdSlotMarkers};
                    KeepBackupSessions = ${KeepBackupSessions};
                    WholeStart = ${WholeStart && localStorage.getItem('lowLatencyModeEnabled') !== 'false'};// low latency off: Twitch starts far from live, with enough video
                    UntrackedReload = ${UntrackedReload};
                    StripVodAds = ${StripVodAds};
                    NativeAdEnd = ${NativeAdEnd};
                    BackupPlayerTypes = ${JSON.stringify(BackupPlayerTypes)};// MATTEO12SA 38.5.0: without mobile_feed when switched off
                    BackupAsOwnViewer = ${BackupAsOwnViewer};
                    AccountBackup = ${AccountBackup};
                    MobileManager = ${typeof GM_xmlhttpRequest === 'function' && !_isNested && BackupAsOwnViewer};
                    OpeningArchive = ${OpeningArchive && !_isNested && BackupAsOwnViewer};
                    BreakArchive = ${BreakArchive && !_isNested && BackupAsOwnViewer};
                    WarmBackupTypes = ${JSON.stringify(WarmBackupTypes)};
                    FullQualityFirst = ${FullQualityFirst};
                    ForceAccessTokenPlayerType = ${JSON.stringify(ForceAccessTokenPlayerType)};
                    GQLDeviceID = ${GQLDeviceID ? JSON.stringify(GQLDeviceID) : null};
                    AuthorizationHeader = ${AuthorizationHeader ? JSON.stringify(AuthorizationHeader) : undefined};
                    ClientIntegrityHeader = ${ClientIntegrityHeader ? JSON.stringify(ClientIntegrityHeader) : null};
                    ClientVersion = ${ClientVersion ? JSON.stringify(ClientVersion) : null};
                    ClientSession = ${ClientSession ? JSON.stringify(ClientSession) : null};// MATTEO12SA: JSON.stringify, so a quote, backslash or line break in a value cannot break the worker code (rrro0orrr 68.5.48)
                    self.addEventListener('message', function(e) {
                        if (e.data.key == 'SavedQuality') {// MATTEO12SA 40.1.0: see wholeStart
                            hookWorkerFetch.quality = e.data.value;
                        } else if (e.data.funcName === 'setQuality') {
                            hookWorkerFetch.quality = e.data.args?.[0]?.bitrate;
                        } else if (e.data.key == 'UpdateClientVersion') {
                            ClientVersion = e.data.value;
                        } else if (e.data.key == 'UpdateClientSession') {
                            ClientSession = e.data.value;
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
                        } else if (e.data.key === 'CheckSilentBreak') {
                            checkSilentBreak(e.data.id);
                        } else if (e.data.key == 'TriggeredPlayerReload') {
                            HasTriggeredPlayerReload = true;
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
                // MATTEO12SA 40.0.0: wait until React has attached the player being constructed.
                clearTimeout(primeLiveQuality.timer);
                primeLiveQuality.timer = setTimeout(primeLiveQuality, 0);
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
                            playerBufferState.autoBreakPause = null;
                            playerBufferState.silentRestart = null;
                            playerBufferState.lastBackupSwitchAt = Date.now();
                            // Reset position tracking on ad-end so the stream switch gap isn't detected as a jump
                            if (!e.data.hasAds) {
                                playerBufferState.position = 0;
                            }
                        }
                        playerBufferState.tableBreak = e.data.liveTable === true;
                        // A normal poll supersedes even an in-flight recovery check.
                        playerBufferState.silentBreak = e.data.hasAds && e.data.liveTable ? {
                            worker: this, path: location.pathname, seen: Date.now(), opening: e.data.waitingForLive === true
                        } : null;
                        playerBufferState.inAdBreak = !!e.data.hasAds;
                        playerBufferState.allBackupsAdLaden = e.data.allBackupsAdLaden === true;// MATTEO12SA
                    } else if (e.data.key === 'OpeningVideoPending') {
                        watchOpeningDelay(this, e.data);
                    } else if (e.data.key === 'OpeningVideoReady') {
                        observeOpeningVideo(this, e.data);
                    } else if (e.data.key === 'WholeStart') {
                        skipToLiveStart(this, e.data.length);
                    } else if (e.data.key === 'ArchiveRewind') {
                        rewindForArchive(this, e.data);
                    } else if (e.data.key === 'ArchiveReturn') {
                        followArchiveReturn(this, e.data.channel, e.data.midroll === true);
                    } else if (e.data.key === 'SilentBreakStatus') {
                        const watch = playerBufferState.silentBreak;
                        if (watch?.worker === this && watch.id === e.data.id) {
                            if (e.data.status === 'ad') watch.seen = Date.now();
                            if (e.data.status === 'live') watch.live = true;
                            if (e.data.status === 'ended') playerBufferState.silentBreak = null;
                        }
                    } else if (e.data.key == 'MissedAdAlarm') {
                        if (!playsChannel(getPlayerAndState()?.player || {}, e.data.channel)) return;
                        // MATTEO12SA: the worker's clue goes to the missed-ad alarm, which writes the whole report.
                        window.dispatchEvent(new CustomEvent('matteo12sa-missed-ad', { detail: String(e.data.clue) }));
                    } else if (e.data.key == 'PauseResumePlayer') {
                        doTwitchPlayerTask('resume');
                    } else if (e.data.key == 'ReloadPlayer') {
                        // The first normal poll after a silent restart can finally send
                        // post-ad. The new instance may still have no latency estimate.
                        if (e.data.kind === 'post-ad' && alreadyRestartedBreak(playerBufferState, this)) {
                            vaftLog('[AD DEBUG] Skipping post-ad reload: player already restarted during this break');
                            return;
                        }
                        // MATTEO12SA 40.0.25: back from the recording just before the end of the ad, the player is still late and
                        // was reloaded for it. The return under way brings it to the live; the check comes only if it cannot.
                        if (e.data.kind === 'post-ad' && followArchiveReturn.run?.worker === this) {
                            followArchiveReturn.run.check = {keepPlace:e.data.keepPlace === true};
                            return;
                        }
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
                                        if (Number.isFinite(latency) && latency >= 0 && latency < 3600) doTwitchPlayerTask('post-ad', {afterHoleJump:gap.moved, keepPlace, noBlindReload:true});
                                        return;
                                    }
                                    if (video.seeking || video.currentTime !== time) {
                                        if (again) check(video.currentTime, false);
                                        return;
                                    }
                                    doTwitchPlayerTask('post-ad', {afterHoleJump:gap.moved, keepPlace});
                                }, PlayerBufferingDelay * 2);
                                check(gap.time, true);
                                return;
                            }
                            // MATTEO12SA 40.0.0: a move past the hole already made during a numbered break (A35) counts as the
                            // check's own: a player still stuck after it is reloaded, not moved a second time (38.4.0's rule).
                            // It is given the same 3 s after that move as after the check's own move.
                            const movedInBreak = e.data.kind === 'post-ad' && playerBufferState.tableBreak && gap?.moved === true &&
                                gap.video === getPlayerVideoElement();
                            const wait = movedInBreak ? 3000 - (Date.now() - (gap.movedAt || 0)) : 0;
                            if (wait > 0) {
                                const path = location.pathname, input = playerBufferState.lastUserInputAt, reload = playerBufferState.lastReloadAt;
                                const keepPlace = e.data.keepPlace === true;
                                setTimeout(() => {
                                    if (!ownsPlayer() || location.pathname !== path || playerBufferState.lastUserInputAt !== input ||
                                        playerBufferState.lastReloadAt !== reload || playerBufferState.inAdBreak) return;
                                    doTwitchPlayerTask('post-ad', {afterHoleJump:true, keepPlace});
                                }, wait);
                                return;
                            }
                            const opening = e.data.opening && {...e.data.opening, worker:this};
                            doTwitchPlayerTask(e.data.kind, {afterHoleJump:movedInBreak, keepPlace:e.data.keepPlace === true, opening});
                        }
                    }
                });
                this.addEventListener('message', async event => {
                    if (event.data?.key == 'FetchRequest' && hookedTwitchWorkers.has(this)) {
                        const fetchRequest = event.data.value;
                        const responseData = fetchRequest?.mobile ? await managerMobile(this, fetchRequest) : await handleWorkerFetchRequest(fetchRequest);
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
                        keepVideoInPage(this);// MATTEO12SA 40.0.24
                        try { doTwitchPlayerTask('early', {reason:'erreur du moteur vidéo'}); } catch (err) {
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
            // MATTEO12SA 40.0.4: IVS can issue load between two React checks.
            // Prime the matching Auto player synchronously while the initial
            // estimate still matters. Forward every argument, including transfers.
            postMessage(message) {
                if (hookedTwitchWorkers.has(this)) {
                    if (message?.funcName === 'load') {
                        primeLiveQuality(0, this);
                        super.postMessage({ key: 'SavedQuality', value: hasSavedQuality() });
                    }
                    const allowed = allowWorkerVideo(message);// MATTEO12SA 40.0.24
                    if (allowed) {
                        outsidePageWorkers.add(this);
                        return super.postMessage(allowed, ...[...arguments].slice(1));
                    }
                }
                return super.postMessage(...arguments);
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
        // Twitch rejects an empty paced VOD immediately (PlayerError 1000).
        // Continue the same rendition on its presentation clock. A new VOD,
        // a different seek or a new live master invalidates the response.
        let vodGeneration = 0, vodAddress = '', lastLiveChannel = '';
        const continueVod = async (url, input, options, start, generation) => {
            const request = typeof Request === 'function' && input instanceof Request;
            const signal = options?.signal ?? (request ? input.signal : null);
            const controller = new AbortController();
            const stop = () => controller.abort();
            const timer = setTimeout(stop, 2200);
            signal?.addEventListener('abort', stop, {once:true});
            const current = () => generation === vodGeneration && !signal?.aborted && !controller.signal.aborted;
            try {
                const next = new URL(url);
                next.searchParams.set('seek', 'false');
                let position = start.end;
                for (let step = 0; step < 3 && current(); step++) {
                    next.searchParams.set('t', position.toFixed(6));
                    const response = await realFetch(request ? new Request(next.href, input) : next.href,
                        {...options, signal:controller.signal});
                    if (response.status !== 200 || !current()) break;
                    const text = await response.text();
                    if (!current() || !text.startsWith('#EXTM3U') || !text.includes('#EXTINF:')) break;
                    const offset = Number(text.match(/^#EXT-X-IVS-CONTENT-OFFSET:(\d+(?:\.\d+)?)\r?$/m)?.[1]);
                    if (offset !== start.offset) break;
                    const more = nextVodWindow(text);
                    if (!more) {
                        // Reject a truncated, invalid or still entirely commercial answer.
                        const content = stripVodAds(text)?.text ?? text;
                        if (/^#EXTINF:\d+(?:\.\d+)?,[^\n]*\n(?:#[^\n]*\n)*[^\s#]/m.test(content)) return text;
                        break;
                    }
                    if (more.end <= position) break;
                    position = more.end;
                }
            } catch {} finally {
                clearTimeout(timer);
                signal?.removeEventListener('abort', stop);
            }
            return null;
        };
        // MATTEO12SA 40.1.0: Twitch's player starts on the segment still being encoded. Opened just after it began, there is
        // 0.1 to 0.9 s of video in it, the rest comes at live speed, and the player waits for 1 s: the first picture stays
        // still. On the first playlist, the engine receives the beginning of that segment. Enough video: the player gets this
        // same answer. Too little: the last complete segment is announced before it, the picture moves at once, and the page
        // skips to the usual distance from live (skipToLiveStart). Any doubt, or video still arriving after 0.7 s (a slow
        // connection): Twitch's playlist, untouched. With a saved quality, the player first asks for the playlist of a small
        // picture, then for the chosen one before any video: the chosen one counts, the other is not worth a wait.
        let begun = null, opening = null;
        const within = (promise, ms) => {
            let timer;
            return Promise.race([promise, new Promise(resolve => { timer = setTimeout(resolve, ms); })]).finally(() => clearTimeout(timer));
        };
        const wholeStart = async (text, stream, url, again) => {
            // Nothing but a segment may come before the last one: no break, no other tag.
            const end = text.match(/\n#EXTINF:[^\n]*\nhttps:\S+(\n#EXT-X-PROGRAM-DATE-TIME:[^\n]*\n#EXTINF:(\d+(?:\.\d+)?),[^\n]*\n(https:\S+)\n#EXT-X-TWITCH-PREFETCH:(https:\S+)\n#EXT-X-TWITCH-PREFETCH:https:\S+\n?)$/);
            const [before, found] = (stream.EncodingsM3U8 || '').split('\n' + url);
            const rate = found !== undefined && before.match(/^#EXT-X-STREAM-INF:.*$/gm)?.at(-1).match(/[:,]BANDWIDTH=(\d+)/)?.[1] / 8;
            const quality = hookWorkerFetch.quality;// true: one is saved, its bitrate is not known yet
            if (!end || !(end[2] >= 1 && end[2] <= 2.1) || !(rate > 0) || (!again && quality && quality / 8 !== rate)) return text;
            const controller = new AbortController(), parts = [], enough = 0.85 * rate;// the rest of the second arrives before it is missed
            let pending = null, bytes = 0, done = false, dry = false;
            try {
                const answer = await within(realFetch(end[4], { signal: controller.signal }), 300);
                if (answer?.status !== 200 || !answer.body) throw new Error('no segment');
                const reader = answer.body.getReader();
                // What Twitch already has comes in one go, then one short part at a time.
                for (let wait = 250, until = Date.now() + 400; !done && bytes < enough && Date.now() < until; wait = 30) {
                    pending ??= reader.read();
                    const part = await within(pending, wait);
                    if (!part) { dry = true; break; }
                    if (part.done) done = true;
                    else {
                        pending = null;
                        parts.push(part.value);
                        bytes += part.value.byteLength;
                    }
                }
                if (dry && bytes < enough) {
                    controller.abort();
                    pending?.catch(() => {});
                    postMessage({ key: 'WholeStart', length: +end[2] });
                    return text.slice(0, text.length - end[1].length) + '\n#EXT-X-TWITCH-PREFETCH:' + end[3] + '\n#EXT-X-TWITCH-PREFETCH:' + end[4] + '\n';
                }
                const body = new ReadableStream({
                    async pull(sink) {
                        if (parts.length) return sink.enqueue(parts.shift());
                        const part = await (pending ?? reader.read());
                        pending = null;
                        if (part.done) sink.close();
                        else sink.enqueue(part.value);
                    },
                    cancel() { controller.abort(); }
                });
                const held = begun = { url: end[4], controller, response: new Response(body, { status: 200, headers: answer.headers }) };
                setTimeout(() => {
                    if (begun !== held) return;
                    begun = null;
                    controller.abort();
                }, 3000);
            } catch {
                controller.abort();
            }
            return text;
        };
        fetch = async function(input, options) {
            const request = typeof Request === 'function' && input instanceof Request;
            let url = typeof input === 'string' ? input : request ? input.url : input instanceof URL ? input.href : '';
            if (url) {
                url = url.trimEnd();
                // Preserve credentials, signals, headers and the original Request for unchanged addresses.
                const read = () => realFetch(request && url !== input.url ? new Request(url, input) : request ? input : url, options);
                if (AdSegmentCache.has(url)) {
                    return new Response(BLANK_MP4);
                }
                const path = url.split(/[?#]/, 1)[0];
                // A media request can mean the decoder has committed to the old
                // rendition. Never accelerate a switch on that evidence again.
                if (serveLiveTable.unreadAvc && (!path.endsWith('.m3u8') || path.includes('/channel/hls/')))
                    serveLiveTable.unreadAvc = null;
                if (opening?.list.includes(url)) opening = null;// the player asks for the video of this playlist
                if (begun?.url === url) {
                    const held = begun, signal = options?.signal ?? (request ? input.signal : null);
                    begun = null;
                    if (!signal?.aborted && !request && ![...new Headers(options?.headers).keys()].length && (options?.method || 'GET') === 'GET') {// the player always sends an empty headers object
                        signal?.addEventListener('abort', () => held.controller.abort(signal.reason), { once: true });
                        return held.response;
                    }
                    held.controller.abort();
                }
                const rolling = StripVodAds && path.includes('/v1/vod/') && path.endsWith('.m3u8');
                if (path.startsWith('https://usher.ttvnw.net/vod/') || path.includes('/channel/hls/') ||
                    (rolling && url !== vodAddress)) {
                    vodGeneration++;
                    vodAddress = rolling ? url : '';
                }
                if (path.endsWith('.m3u8') && !path.includes('/channel/hls/')) {
                    const generation = vodGeneration;
                    return new Promise(function(resolve, reject) {
                        const processAfter = async function(response) {
                            if (response.status === 200) {
                                let raw = await response.text();
                                if (rolling && generation === vodGeneration && /^https:\/\/[\w.-]+\.playlist\.ttvnw\.net\/v1\/vod\//.test(path) &&
                                    (options?.method || (request && input.method) || 'GET').toUpperCase() === 'GET') {
                                    const start = nextVodWindow(raw);
                                    if (start) {
                                        const next = await continueVod(url, input, options, start, generation);
                                        const signal = options?.signal ?? (request ? input.signal : null);
                                        if (signal?.aborted) throw signal.reason || new Error('aborted');
                                        if (generation !== vodGeneration) return resolve(new Response(raw));
                                        if (next) {
                                            raw = next;
                                            if (!hasAdTags(next) && !/^#EXTINF:[^,\n]*,\s*(?:Amazon|DCM)(?:\||\r?$)/im.test(next)) {
                                                vaftLog('VOD reprise · contenu trouvé après une liste entièrement publicitaire', 'ok');
                                            }
                                        }
                                    }
                                }
                                const served = await processPlaylist(url, raw, realFetch);
                                const stream = StreamInfosByUrl[url], again = stream && opening?.stream === stream && opening.url !== url;
                                const first = stream && (!stream.FirstListServed || again);
                                if (stream) stream.FirstListServed = true;
                                const list = removeClientAdSlotMarkers(served, stream);
                                if (first) opening = { url, list, stream };
                                // Not awaited: the rest of the start (prepareFirstMobile) must know at once that this list has no ad.
                                if (first && WholeStart && served === raw && !hasAdTags(raw)) resolve(wholeStart(list, stream, url, again).then(text => new Response(text)));
                                else resolve(new Response(list));
                            } else {
                                resolve(response);
                            }
                        };
                        const primary = read();
                        const done = primary.then(processAfter).catch(reject);
                        const stream = StreamInfosByUrl[url];
                        if (stream?.MobilePrepared && !stream.FirstListStarted && stream.Urls[url] && MobileManager) {
                            stream.FirstListStarted = true;
                            prepareFirstMobile(stream, url, primary, done);
                        }
                    });
                } else if (path.includes('/channel/hls/') && !url.includes('picture-by-picture')) {
                    V2API = url.includes('/api/v2/');
                    const parsedUrl = new URL(url);
                    const channelName = parsedUrl.pathname.match(/([^\/]+)(?=\.\w+$)/)?.[0];
                    const generation = vodGeneration;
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
                                // A → B → A is a new visit. The old A can still be in a break.
                                // Reusing it probes a stale rendition and fires a post-ad reload
                                // on the new player. Keep same-channel reloads and pauses intact.
                                if (generation === vodGeneration && channelName &&
                                    encodingsM3u8.startsWith('#EXTM3U') && /^#EXT-X-STREAM-INF:[^\r\n]*\r?\nhttps:\/\/[^\r\n]+\.m3u8(?:\?[^\r\n]*)?\r?$/m.test(encodingsM3u8)) {
                                    if (lastLiveChannel && lastLiveChannel !== channelName && streamInfo) {
                                        retireStream(streamInfo);
                                        delete StreamInfos[channelName];
                                        streamInfo = undefined;
                                    }
                                    lastLiveChannel = channelName;
                                }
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
                                        streamInfo.MayShowAds = !streamInfo.ViewerAdFree && (tokenInfo.hide_ads === false || tokenInfo.show_ads === true);
                                        streamInfo.SignedIn = !!tokenInfo.user_id;
                                    } catch {}
                                    const lines = encodingsM3u8.split(/\r?\n/).map(line => line.trimEnd());
                                    const enhanced = new Set(), videoGroups = new Set(), removedGroups = new Set();
                                    let hasAvc = false;
                                    for (let i = 0; i < lines.length - 1; i++) {
                                        if (!lines[i].startsWith('#EXT-X-STREAM-INF:') || !lines[i + 1].includes('.m3u8')) continue;
                                        const attributes = parseAttributes(lines[i]), url = lines[i + 1];
                                        const resolution = attributes.RESOLUTION, codecs = attributes.CODECS || '';
                                        const family = videoCodecFamily(codecs);
                                        const omit = resolution && (family === 'hevc' || family === 'av1');
                                        if (attributes.VIDEO) (omit ? removedGroups : videoGroups).add(attributes.VIDEO);
                                        if (resolution) {
                                            const info = { Resolution: resolution, FrameRate: attributes['FRAME-RATE'], Codecs: codecs, Url: url };
                                            streamInfo.Urls[url] = info;
                                            streamInfo.ResolutionList.push(info);
                                            if (family === 'avc') hasAvc = true;
                                            if (omit) {
                                                enhanced.add(i);
                                                enhanced.add(i + 1);
                                            }
                                        }
                                        StreamInfosByUrl[url] = streamInfo;
                                    }
                                    if (streamInfo.ResolutionList.length === 0) {
                                        vaftLog('[AD DEBUG] No resolutions parsed from encodings m3u8 — Twitch may have changed the format');
                                    }
                                    // During a codec fallback keep the actual AVC renditions. Giving the same 1080p
                                    // URL a second 1440p identity can make IVS initialise the same video twice.
                                    // Keep shared groups, audio and subtitles. The original master is never edited.
                                    if (hasAvc && enhanced.size) {
                                        streamInfo.ModifiedM3U8 = lines.filter((line, i) => {
                                            if (enhanced.has(i)) return false;
                                            if (!removedGroups.size || !line.startsWith('#EXT-X-MEDIA:')) return true;
                                            // A malformed optional label must not break the original master.
                                            try {
                                                const media = parseAttributes(line), group = media['GROUP-ID'];
                                                return media.TYPE !== 'VIDEO' || !removedGroups.has(group) || videoGroups.has(group);
                                            } catch { return true; }
                                        }).join('\n');
                                    }
                                }
                                streamInfo.LastSeenAt = Date.now();
                                // Prepare only the mobile master on a confirmed ad-supported
                                // live session. Never delay the player or read video here.
                                if (streamInfo.MayShowAds && !streamInfo.MobilePrepared && !streamInfo.IsShowingAd &&
                                    streamInfo.ResolutionList.length && WarmBackupTypes?.[0] === 'mobile_feed' &&
                                    BackupPlayerTypes[0] === 'mobile_feed' && SimulatedAdsDepth === 0) {
                                    streamInfo.MobilePrepared = true;
                                    openBackupSession(streamInfo, 'mobile_feed', realFetch).catch(() => {});
                                }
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
        const channel = typeof ManagedMedia !== 'undefined' && ManagedMedia.get(url);
        if (channel) {
            const until = Date.now() + ms;
            try {
                const response = await workerRequest({mobile:channel, variant:url, ms}, ms);
                if (response.status === 200) return {status:200, body:await response.text()};
            } catch {
                ManagedMedia.delete(url);
                return {status:504, body:'', timedOut:true};
            }
            ManagedMedia.delete(url);
            // Both transports share one budget, including a late GM failure.
            ms = Math.min(ms, until - Date.now());
            if (ms <= 0) return {status:504, body:'', timedOut:true};
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), ms);
        try {
            const response = await realFetch(url, { signal: controller.signal });
            const body = await response.text();
            // Internal reads only. The caller needs the decoded text, not a second encoded stream.
            return { status: response.status, body };
        } catch (err) {
            if (!err || err.name !== 'AbortError') throw err;
            vaftLog('[AD DEBUG] No answer in ' + (ms / 1000) + ' s, request given up: ' + String(url).split('?')[0].slice(-18));// the end only: the path of a playlist is signed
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
    // 999 out of 999 on 12 channels, measured on 30 Nov 2026), and the engine takes the others for ads (no ",live" in
    // the line, see tableParse), but only once a known ad marker is in the playlist. Segments that are not live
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
        postMessage({ key: 'MissedAdAlarm', clue, channel: streamInfo.ChannelName });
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
    // A paced VOD advances on the presentation clock, including ad time. The
    // content offset, on the other hand, must not advance during the ads.
    // Only continue a complete run of timed ads, never skip video or seek.
    function nextVodWindow(text) {
        if (text.includes('#EXT-X-ENDLIST') || !text.startsWith('#EXTM3U')) return null;
        const elapsed = Number(text.match(/^#EXT-X-TWITCH-ELAPSED-SECS:(\d+(?:\.\d+)?)\r?$/m)?.[1]);
        const offset = Number(text.match(/^#EXT-X-IVS-CONTENT-OFFSET:(\d+(?:\.\d+)?)\r?$/m)?.[1]);
        if (!Number.isFinite(elapsed) || !Number.isFinite(offset)) return null;
        let duration = 0, pending = false;
        for (const raw of text.split('\n')) {
            const line = raw.trim();
            if (line.startsWith('#EXTINF:')) {
                const seconds = Number(line.match(/^#EXTINF:(\d+(?:\.\d+)?),\s*(?:Amazon|DCM)(?:\||$)/i)?.[1]);
                if (pending || !(seconds > 0) || seconds > 30) return null;
                duration += seconds;
                pending = true;
            } else if (line && !line.startsWith('#')) {
                if (!pending) return null;
                pending = false;
            }
        }
        if (pending || !duration || duration > 180) return null;
        return { offset, end: elapsed + duration };
    }
    // MATTEO12SA 40.0.0: since December 2026 Twitch serves a VOD to a logged-in viewer like a live stream: the usher /vod/
    // master has one variant on *.playlist.ttvnw.net/v1/vod/, a window that moves (no ENDLIST, no PLAYLIST-TYPE), and the
    // ads are stitched in the live way (twitch-stitched-ad, segments titled "Amazon"; a viewer's capture, 15 Dec 2026).
    // Without an account a VOD is still one index-dvr.m3u8 whose ad the page asks for (see the VOD module). Taken for a live
    // stream the engine had lost, that playlist was reloaded for nothing, and the pre-roll played. It is served instead
    // with one run of content segments under their true numbers: the content after the last ad, else the content just
    // before the last ad block. An empty result must never reach the paced player. As in the
    // table, a cut on the first segment served counts in DISCONTINUITY-SEQUENCE and is not written, and the dropped time
    // is added to ELAPSED-SECS. Twitch's session lines and the last EXT-X-MAP of the dropped segments are kept. Returns
    // null when no ad segment is identified. A VOD segment can have its own title.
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
            } else if (inHeader && /^#(?:EXTM3U|ID3-EQUIV-TDTG|EXT-X-(?:VERSION|TARGETDURATION|PLAYLIST-TYPE|INDEPENDENT-SEGMENTS|START|IVS-|TWITCH-(?!PREFETCH)))/.test(line)) {
                header.push(line);
            } else if (line[0] === '#') {
                inHeader = false;
                tags.push(line);
            } else {
                inHeader = false;
                const info = tags.findLast(tag => tag.startsWith('#EXTINF:'));
                const title = info && info.includes(',') ? info.slice(info.indexOf(',') + 1).trim() : '';
                entries.push({ tags, uri: line, seconds: info ? parseFloat(info.slice(8)) || 0 : 0,
                    ad: /^(?:Amazon|DCM)(?:\||$)/i.test(title) ||
                        (!title.startsWith('live') && AdSegmentURLPatterns.some(pattern => line.includes(pattern))) });
                tags = [];
            }
        }
        if (!entries.some(entry => entry.ad)) return null;
        const adLine = tag => tag.startsWith('#EXT-X-DATERANGE:') && /twitch-stitched-ad|twitch-ad-quartile/.test(tag);
        const stitched = entries.flatMap(entry => entry.tags).find(adLine);
        const about = {
            adUrls: entries.filter(entry => entry.ad).map(entry => entry.uri),
            id: stitched?.match(/ID="([^"]*)"/)?.[1] || '',
            roll: stitched?.match(/X-TV-TWITCH-AD-ROLL-TYPE="([^"]*)"/)?.[1] || ''
        };
        // MATTEO12SA 40.1.0: a list with a PLAYLIST-TYPE holds the whole recording and never slides. Every ad in it is taken
        // out and all the content stays: a single run would lose everything before the last ad. Twitch has prepared ads
        // every eight minutes in recordings (its public test file, 29 December 2026), and nobody was given them yet.
        if (header.some(line => line.startsWith('#EXT-X-PLAYLIST-TYPE:'))) {
            const lines = [];
            let map = null, breaks = 0;
            entries.forEach((entry, i) => {
                if (entry.ad) {
                    if (!entries[i - 1]?.ad) breaks++;
                    map = entry.tags.findLast(tag => tag.startsWith('#EXT-X-MAP:')) || map;
                    return;
                }
                const kept = entry.tags.filter(tag => !adLine(tag) && (lines.length || tag !== '#EXT-X-DISCONTINUITY'));
                if (map && !kept.some(tag => tag.startsWith('#EXT-X-MAP:'))) kept.unshift(map);
                map = null;
                lines.push(...kept, entry.uri);
            });
            header.splice(1, 0, '#EXT-X-MEDIA-SEQUENCE:' + mediaSequence, ...(discontinuitySequence ? ['#EXT-X-DISCONTINUITY-SEQUENCE:' + discontinuitySequence] : []));
            return { ...about, breaks, text: header.concat(lines, tags.filter(tag => !adLine(tag))).join('\n') + '\n' };
        }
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
        const lookAhead = to === entries.length && !tags.some(tag => adLine(tag) ||
            tag.startsWith('#EXT-X-CUE-OUT') || /X-TV-TWITCH-STREAM-SOURCE="(?:Amazon|DCM)(?:\||")/i.test(tag));
        lines.push(...tags.filter(tag => !adLine(tag) && (lookAhead || !tag.startsWith('#EXT-X-TWITCH-PREFETCH:'))));
        // Twitch's live number in the header is the window's first segment's: gone with it (the first one served has its own).
        const head = header.filter(line => !(from > 0 || from === to) || !line.startsWith('#EXT-X-TWITCH-LIVE-SEQUENCE:')).map(line =>
            line.startsWith('#EXT-X-TWITCH-ELAPSED-SECS:') && Number.isFinite(parseFloat(line.slice(27))) ?
                '#EXT-X-TWITCH-ELAPSED-SECS:' + (parseFloat(line.slice(27)) + dropped).toFixed(3) : line);
        const at = head.findIndex(line => line.startsWith('#EXT-X-TARGETDURATION:')) + 1 || Math.min(1, head.length);
        head.splice(at, 0, '#EXT-X-MEDIA-SEQUENCE:' + (mediaSequence + from), ...(cuts > 0 ? ['#EXT-X-DISCONTINUITY-SEQUENCE:' + cuts] : []));
        return { ...about, text: head.concat(lines).join('\n') + '\n' };
    }
    // MATTEO12SA 40.0.27: the recording of a live still running. After a seek, Twitch's engine reads one segment at most,
    // then waits for its next refresh of the list, one segment length after the last: up to 12 s of still picture, at the
    // opening too, since the engine opens such a recording at its end and Twitch's page then moves it to the start.
    // The refresh is only brought forward, and the list keeps its type and its segments, so the length keeps growing.
    // Both timers of the engine are known by their delay (read on 12 recordings on 29 December 2026): the refresh, just
    // under the average length of the segments, set right after the list was read; and the time limit of a download,
    // 10000 exactly, cleared when it is over. A refresh during a download confuses the engine (12 s of still picture),
    // so it waits for 150 ms without any, once for each seek. An unknown timer is left alone.
    // Installed by the first such list, so the worker of a live or a finished recording keeps its own timers.
    function watchRecordingRefresh(textStr, now) {
        if (!RecordingRefresh) {
            const watch = RecordingRefresh = { readAt: 0, wait: 0, held: null, downloads: new Set(), seeking: false, timer: 0 };
            const set = self.setTimeout, clear = self.clearTimeout;
            const look = () => {
                if (!watch.seeking) return;
                clear.call(self, watch.timer);
                watch.timer = set.call(self, () => {
                    const held = watch.held;
                    if (!watch.seeking || watch.downloads.size || !held || held.due - Date.now() < 500) return;
                    watch.seeking = false;
                    watch.held = null;
                    clear.call(self, held.id);
                    vaftLog('[AD DEBUG] Running recording: list refreshed ' + ((held.due - Date.now()) / 1000).toFixed(1) + 's early, after a seek');
                    held.run();
                }, 150);
            };
            self.setTimeout = function (run, delay, ...args) {
                if (typeof run !== 'function') return set.call(self, run, delay, ...args);
                const id = set.call(self, () => {
                    watch.downloads.delete(id);
                    run.apply(self, args);
                }, delay);
                if (delay === 10000) watch.downloads.add(id);
                else if (Date.now() - watch.readAt < 500 && delay <= watch.wait && delay > watch.wait - 500) {
                    watch.readAt = 0;
                    watch.held = { id, due: Date.now() + delay, run: () => run.apply(self, args) };
                    look();
                }
                return id;
            };
            self.clearTimeout = function (id) {
                if (watch.held?.id === id) watch.held = null;
                clear.call(self, id);
                if (watch.downloads.delete(id)) look();
            };
            self.addEventListener('message', event => {
                if (event.data?.funcName !== 'seekTo') return;
                watch.seeking = true;
                look();
            });
        }
        const lengths = [...textStr.matchAll(/^#EXTINF:([\d.]+)/gm)].map(match => match[1] * 1000);
        RecordingRefresh.readAt = now;
        RecordingRefresh.wait = lengths.reduce((sum, ms) => sum + ms, 0) / lengths.length;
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
        if (VodPlaylists.has(path) || path.includes('/v1/vod/')) {
            if (!StripVodAds) return textStr;
            const running = textStr.includes('#EXT-X-PLAYLIST-TYPE:EVENT') && !textStr.includes('#EXT-X-ENDLIST');
            if (running) {
                // The engine opens such a list at its end, like a live, and can go back there just after the page has
                // asked for the start or for where the viewer had stopped: the picture then stays still. The start is
                // its own opening point instead; the place the page asks for still wins.
                if (!textStr.includes('#EXT-X-START')) textStr = textStr.replace(/^#EXTM3U\r?\n/, '$&#EXT-X-START:TIME-OFFSET=0\n');
            }
            // A rolling VOD can retain ad segments after the DATERANGE has fallen out.
            const served = hasAdTags(textStr) || /^#EXTINF:[^,\n]*,\s*(?:Amazon|DCM)(?:\||\r?$)/im.test(textStr) ?
                stripVodAds(textStr) : null;
            // The engine's refresh follows the average length of the segments it is given, without the ads.
            if (running) watchRecordingRefresh(served?.text.includes('#EXTINF:') ? served.text : textStr, now);
            if (!served) return textStr;
            AdSegmentCache.forEach((at, key, map) => { if (at < now - 120000) map.delete(key); });
            // After a refused, stalled or unusable continuation, preserve native
            // playback. Never answer those original requests with blank media.
            const native = !served.text.includes('#EXTINF:');
            for (const adUrl of served.adUrls) {
                if (native) AdSegmentCache.delete(adUrl);
                else AdSegmentCache.set(adUrl, now);
            }
            const key = (served.id || served.adUrls[0]) + (served.breaks > 1 ? ' ' + served.breaks : '');
            const logKey = native ? 'native:' + key : key;
            if (!VodAdsLogged.has(logKey)) {
                if (VodAdsLogged.size > 50) VodAdsLogged.clear();
                VodAdsLogged.add(logKey);
                const roll = { PREROLL: 'pré-roll', MIDROLL: 'mid-roll', POSTROLL: 'post-roll' }[served.roll];
                if (native) vaftLog('VOD sans contenu après filtrage · lecture Twitch conservée pour éviter l’erreur 1000, une pub peut passer', 'warn');
                else if (served.breaks > 1) vaftLog('Pubs de VOD retirées : ' + served.breaks + ' coupures dans cette rediffusion', 'ok');
                else vaftLog('Pub de VOD retirée' + (roll ? ' (' + roll + ')' : ''), 'ok');
            }
            return native ? textStr : served.text;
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
    function sendPlaylistState(streamInfo) {
        postMessage({
            key: 'UpdateAdBlockBanner',
            channel: streamInfo.ChannelName,
            isMidroll: streamInfo.IsMidroll,
            hasAds: streamInfo.IsShowingAd,
            isStrippingAdSegments: false,
            activeBackupPlayerType: streamInfo.ActiveBackupPlayerType,
            allBackupsAdLaden: streamInfo.AllBackupsAdLaden// MATTEO12SA: no loading-circle reload then (false outside a break)
        });
    }
    // MATTEO12SA 39.0.0, the live-number table. Twitch numbers each live segment with one number for the whole
    // broadcast (#EXT-X-TWITCH-LIVE-SEQUENCE), the same on every session of the stream: the page's and each backup's
    // (measured in 38.1.1; a clean backup is the same video, often the same files: sondes\probe-backup-same-encode.cjs).
    // An ad segment has none: the ad comes after a DISCONTINUITY, and the number comes back with the live stream after it
    // (ryanbr's captures of 2-3 Dec 2026, MIT licence, read as data). From a stream's first ad on, the player is given a
    // playlist written from a table of these numbers: a number comes from the page's own playlist when it has it, from a
    // backup when the ad took its place, and as a blank video when no stream has it and AVC is safe. Most breaks
    // end without a reload. Before a stream's first ad its playlists pass untouched; the table only notes what the
    // player has. The idea is scamorza/TwitchAdBlock's "live-sequence ledger" (MIT licence), read, not copied. 40.0.0:
    // the only engine (the switch back to 38.5.0's, matteo12sa_liveTable, is gone).
    function tableParse(text) {
        // elapsed / total / head: Twitch's own lines about the playlist (seconds of stream at its first segment, at its
        // end, and its session lines), given on to the player.
        const parsed = { ok: false, mediaSequence: null, targetDuration: null, version: null, ended: false, hasAds: false, items: [], segments: 0, firstLive: null, lastLive: null, hasAdSegment: false, liveAfterAds: 0,
            elapsed: NaN, total: NaN, head: [], discSeq: 0, unnumberedLive: false, slots: [], adEndsAt: NaN,
            firstLiveAfterAds: null, returningLive: false, sessionNumbers: false };
        if (typeof text !== 'string' || !text.trimStart().startsWith('#EXTM3U')) return parsed;
        parsed.ok = true;
        parsed.hasAds = hasAdTags(text);
        const tag = (line, name) => line.startsWith(name) ? line.slice(name.length) : null;
        // headerLive: the number written before the first segment. When ads open the playlist, it numbers the first live
        // segment after them (B-060).
        let cue = false, cut = false;
        // MATTEO12SA 40.0.0: Twitch's end of an ad, as in ryanbr's 4 captures of 2-3 Dec 2026: after the last ad segment,
        // the source back to live (1), a cut (2), then the live number (3). The look-ahead written after it is the live
        // stream's: a break may give it on (tableAbsorb). Anything else keeps the prudence of 39.6.0: a new ad (its
        // DATERANGE, a cue), another cut, or an ad address before the look-ahead ends that state (Astra's review).
        let returning = 0;
        // newAd: a stitched ad's DATERANGE since the last segment: the look-ahead after it is that ad's.
        let newAd = false;
        // MATTEO12SA 40.0.0: numbered: the playlist has Twitch's live numbers somewhere; inLine: MEDIA-SEQUENCE + index -
        // live number of its last numbered segment (MEDIA-SEQUENCE counts ads and live in line, B-060).
        const numbered = text.includes('#EXT-X-TWITCH-LIVE-SEQUENCE:');
        let inLine = null;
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
                // MATTEO12SA 40.0.0: a live segment Twitch did not number gets its number here, one engine for every
                // playlist (39.1.0 to 39.7.0 switched to the 38.5.0 engine): in line with an earlier numbered segment, or,
                // in a playlist without any of Twitch's numbers, its MEDIA-SEQUENCE position (sessionNumbers: numbers of
                // this session only, matched to other sessions by date, see tableMainNumbers and tableAlignByDate).
                if (isLive && live === null && Number.isFinite(parsed.mediaSequence)) {
                    const guess = inLine !== null ? parsed.mediaSequence + parsed.segments - inLine : !numbered ? parsed.mediaSequence + parsed.segments : null;
                    if (Number.isSafeInteger(guess) && guess >= 0) {
                        live = guess;
                        if (!numbered) parsed.sessionNumbers = true;
                    }
                }
                // MATTEO12SA 39.1.0: missing Twitch numbering does not make live content an ad.
                if (isLive && live === null) parsed.unnumberedLive = true;
                const item = { n: live, url: line, cut, dur: dur > 0 ? dur : 2, pdt, map, hint: false, live: isLive, index: parsed.segments++ };
                if (live !== null && Number.isFinite(parsed.mediaSequence)) inLine = parsed.mediaSequence + item.index - live;
                parsed.items.push(item);
                if (live !== null) {
                    if (!parsed.firstLive) parsed.firstLive = item;
                    parsed.lastLive = item;
                    if (!parsed.liveAfterAds) parsed.firstLiveAfterAds = item;
                    parsed.liveAfterAds++;
                    // Beyond MAX_SAFE_INTEGER a successor can equal its predecessor. Never put it in a lane.
                    live = live < maxSequence ? live + 1 : null;
                } else {
                    if (!isLive) parsed.hasAdSegment = true;
                    parsed.liveAfterAds = 0;
                    parsed.firstLiveAfterAds = null;
                }
                if (!isLive) returning = 0;
                pdt = NaN; dur = null; title = null; cut = false; newAd = false;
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
                // confirmed: numbered after Twitch's end of an ad. afterLiveMark: after the source turned live again, so
                // never an ad, even unnumbered (a format without the cut and the number).
                // MATTEO12SA 40.0.0: under a cue, after a new ad's DATERANGE or at an ad address, an ad, as a segment would
                // be: no number, and none after it until Twitch numbers again (Astra's review).
                const url = value.trim();
                if (cue || newAd || (parsed.hasAds && AdSegmentURLPatterns.some(pattern => url.includes(pattern)))) live = null, returning = 0;
                parsed.items.push({ n: live, url, dur: 2, pdt: NaN, map, hint: true, index: -1,
                    confirmed: returning === 3 && live !== null, afterLiveMark: returning > 0 });
                if (live !== null) live = live < maxSequence ? live + 1 : null;
            } else if ((value = tag(line, '#EXT-X-TWITCH-LIVE-SEQUENCE:')) !== null) {
                const n = /^\d+$/.test(value) ? Number(value) : NaN;
                live = Number.isSafeInteger(n) ? n : null;
                if (parsed.segments === 0) headerLive = live;
                if (returning === 2 && live !== null) returning = 3;
            } else if ((value = tag(line, '#EXT-X-DISCONTINUITY-SEQUENCE:')) !== null) {
                parsed.discSeq = parseInt(value, 10) || 0;
            } else if (line === '#EXT-X-DISCONTINUITY') {
                live = null;
                cut = true;
                returning = returning === 1 ? 2 : 0;
            } else if (line.startsWith('#EXT-X-CUE-OUT')) {
                cue = true;
                returning = 0;
            } else if (line.startsWith('#EXT-X-CUE-IN')) {
                cue = false;
            } else if (line.startsWith('#EXT-X-DATERANGE:') && line.includes('CLASS="twitch-maf-ad"')) {
                parsed.slots.push(line);
            } else if (line.startsWith('#EXT-X-DATERANGE:') && line.includes('CLASS="twitch-stitched-ad"')) {
                returning = 0;// MATTEO12SA 40.0.0: a new ad
                newAd = true;
                // MATTEO12SA 40.0.0: when the playlist's last stitched ad ends (its start and length, as Twitch writes them).
                const start = Date.parse(line.match(/START-DATE="([^"]+)"/)?.[1]);
                const length = parseFloat(line.match(/DURATION=([\d.]+)/)?.[1]);
                if (Number.isFinite(start) && Number.isFinite(length) && !(start + length * 1000 <= parsed.adEndsAt)) parsed.adEndsAt = start + length * 1000;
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
            } else if (parsed.segments > 0 && line.startsWith('#EXT-X-DATERANGE:') && line.includes('CLASS="twitch-stream-source"')) {
                returning = parsed.hasAdSegment && line.includes('X-TV-TWITCH-STREAM-SOURCE="live"') ? 1 : 0;
            } else if (line.startsWith('#EXT-X-DATERANGE') && parsed.segments === 0 && (/CLASS="(timestamp|twitch-session|twitch-trigger)"/.test(line) ||
                (line.includes('CLASS="twitch-stream-source"') && line.includes('X-TV-TWITCH-STREAM-SOURCE="live"')))) {
                parsed.head.push(line);
            } else if (line.startsWith('#EXT-X-ENDLIST')) {
                parsed.ended = true;
            }
        }
        // MATTEO12SA 40.0.0: the playlist ends in Twitch's end of an ad (see returning) with live video after it.
        parsed.returningLive = returning === 3 && parsed.liveAfterAds > 0;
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
                backupWaitUntil: 0, backupPolling: false, codecMissing: 0, sessionNumbers: null, numberShift: 0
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
    // MATTEO12SA 40.0.0: also in a break, the look-ahead Twitch numbers after its end of an ad (see tableParse): the
    // player gets the first live segments one poll sooner after an ad no backup could replace.
    // tag: the stream the segments come from (one backup session and quality), for the cuts between streams.
    function tableAbsorb(lane, parsed, source, tag = source) {
        let added = 0;
        for (const item of parsed.items) {
            if (item.n === null || (lane.low !== null && item.n < lane.low) || (item.hint && tableInBreak(parsed) && !item.confirmed)) continue;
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
        // MATTEO12SA 40.0.0: retain just the latest dated opening while waiting for a numbering reference.
        // Do not assign positions yet: a numbered backup may still supply its native Twitch numbers.
        lane.openingAds = null;
        if (!Number.isFinite(parsed.mediaSequence)) {
            // No position for the table. The original ad addresses still need filtering.
            // MATTEO12SA 40.0.0: never a live segment, even unnumbered (it is no ad).
            for (const item of parsed.items) if (item.n === null && !item.live && !item.afterLiveMark) AdSegmentCache.set(item.url, now);
            return;
        }
        let k = lane.mainK;
        if (k === null && parsed.firstLive) k = parsed.mediaSequence + parsed.firstLive.index - parsed.firstLive.n;
        if (k === null && lane.top === null && parsed.hasAdSegment && !parsed.unnumberedLive) lane.openingAds = parsed;
        for (const item of parsed.items) {
            if (item.hint) {
                // MATTEO12SA 40.0.0: an unnumbered look-ahead after the source turned live again is live video.
                if (item.n === null && !item.afterLiveMark) AdSegmentCache.set(item.url, now);
                continue;
            }
            const position = parsed.mediaSequence + item.index;
            if (item.n !== null) {
                k = position - item.n;
                continue;
            }
            if (item.live) continue;// MATTEO12SA 40.0.0: an unnumbered live segment is no ad
            AdSegmentCache.set(item.url, now);
            if (k === null) continue;
            const v = position - k;
            if (!Number.isSafeInteger(position) || !Number.isSafeInteger(v) || v < 0) continue;
            tableReach(lane, v);
            if ((lane.low === null || v >= lane.low) && !lane.blanks.has(v)) lane.blanks.set(v, item);
        }
        if (parsed.lastLive) lane.mainK = parsed.mediaSequence + parsed.lastLive.index - parsed.lastLive.n;
    }
    // MATTEO12SA 40.0.0: the page's playlist changing numbering (Twitch's numbers lost or back) keeps the lane's: the same
    // MEDIA-SEQUENCE position keeps its number (B-060), and so the player's. 39.7.0 switched engine and reloaded instead.
    function tableMainNumbers(lane, parsed) {
        if (parsed.lastLive && Number.isFinite(parsed.mediaSequence)) {
            // MATTEO12SA 40.0.0: a numbered backup may have opened the player before the page supplied any live
            // segment. Its published positions are the reference for the page's first unnumbered window.
            if (lane.sessionNumbers === null && parsed.sessionNumbers && lane.servedTo !== null && lane.offset !== null) {
                lane.numberShift = -lane.offset;
            }
            if (lane.sessionNumbers !== null && lane.sessionNumbers !== parsed.sessionNumbers && lane.mainK !== null) {
                lane.numberShift = parsed.mediaSequence + parsed.lastLive.index - parsed.lastLive.n - lane.mainK;
                vaftLog('[AD DEBUG] Live table: ' + (parsed.sessionNumbers ? 'Twitch\'s live numbers lost' : 'Twitch\'s live numbers back') + ', the numbers go on (shift ' + lane.numberShift + ')');
            }
            lane.sessionNumbers = parsed.sessionNumbers;
        }
        if (lane.numberShift) for (const item of parsed.items) if (item.n !== null) item.n += lane.numberShift;
    }
    // MATTEO12SA 40.0.0: a backup numbered otherwise than the page (by its own session, or the page by its own) is moved
    // onto the page's numbers by the dates of its segments: the same moment has the same date in every session (as
    // 38.1.0's renumbering, from Helli24 and xBandaku, MIT). False when no date matches: the backup is not used.
    function tableAlignByDate(lane, parsed, probeOnly = false) {
        if (!parsed.sessionNumbers && !lane.sessionNumbers && !lane.numberShift) return true;
        const dates = [];
        // MATTEO12SA 40.0.0: no live segment on the page yet. Only a matching backup may anchor this lane.
        const opening = lane.top === null && lane.mainK === null && parsed.sessionNumbers && lane.openingAds;
        if (opening) {
            if (parsed.ended || parsed.unnumberedLive) return false;
            for (const item of opening.items) {
                const position = opening.mediaSequence + item.index;
                if (!item.hint && Number.isSafeInteger(position) && Number.isFinite(item.pdt)) dates.push([position, item.pdt]);
            }
        }
        for (const [n, row] of lane.rows) if (Number.isFinite(row.main?.pdt)) dates.push([n, row.main.pdt]);
        for (const [n, item] of lane.blanks) if (Number.isFinite(item.pdt)) dates.push([n, item.pdt]);
        let shift = null, numbered = false;
        for (const item of parsed.items) {
            if (item.hint || item.n === null) continue;
            numbered = true;
            if (!Number.isFinite(item.pdt)) continue;
            let best = 1000;
            for (const [n, pdt] of dates) {
                const gap = Math.abs(pdt - item.pdt);
                if (gap < best) {
                    best = gap;
                    shift = n - item.n;
                }
            }
            if (shift !== null) break;
        }
        if (!numbered) return true;
        if (shift === null) return false;
        if (probeOnly) return true;
        if (opening) {
            // A longer backup may start before the first position of this session. Keep the overlap and its future.
            lane.low = opening.mediaSequence;
            lane.sessionNumbers = true;
            lane.mainK = 0;
            tableAbsorbBlanks(lane, opening, Date.now());
        }
        if (shift) for (const item of parsed.items) if (item.n !== null) item.n += shift;
        return true;
    }
    // Before the stream's first ad: the page's playlist passes untouched, and the table notes what the player has, so
    // that the first table it gets continues it (same numbers, same dates).
    function tableObserve(url, parsed, streamInfo) {
        if (!parsed.ok || parsed.hasAds || parsed.hasAdSegment || parsed.unnumberedLive || !parsed.firstLive || !Number.isFinite(parsed.mediaSequence)) return;
        const lane = tableLane(streamInfo, url);
        tableMainNumbers(lane, parsed);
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
    // Shift Twitch's elapsed time to the first number actually served. Use EXTINF only on a
    // continuous stretch of the original stream. Else retain the previous two-second estimate.
    function tableElapsed(head, lo, lane, sourceOf) {
        const delta = lo - head.firstN;
        if (!delta) return head.elapsed;
        const estimate = head.elapsed + delta * 2;
        if (lane.breakActive || lane.sessionNumbers || lane.archiveCut != null || !Number.isSafeInteger(head.firstN) ||
            !Number.isSafeInteger(lo) || Math.abs(delta) > 60) return estimate;
        let ms = 0, prev;
        for (let n = Math.min(lo, head.firstN); n <= Math.max(lo, head.firstN); n++) {
            const part = lane.rows.get(n)?.main;
            if (!part?.live || sourceOf(n) !== 'main' || !Number.isFinite(part.dur) || part.dur <= 0 ||
                !Number.isFinite(part.pdt)) return estimate;
            if (prev) {
                const step = Math.round(prev.dur * 1000);
                if (part.cut || lane.cuts.has(n) || part.tag !== prev.tag || part.map !== prev.map ||
                    Math.abs(part.pdt - prev.pdt - step) > 100) return estimate;
                ms += step;
            }
            prev = part;
        }
        return head.elapsed + Math.sign(delta) * ms / 1000;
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
        // 40.0.9: there is no previous picture to preserve at a cold pre-roll.
        // Once the first real segment arrives, start on it. The preceding
        // advertising positions would otherwise prepend seconds of blank video.
        const firstPicture = lane.coldStart && lane.servedTo === null && lane.rawServedTo === null && !lane.lastText;
        const sourceOf = n => {
            const picked = lane.pick.get(n);
            if (picked) return picked;
            if (cap !== null && n > cap) return null;
            const row = rows.get(n);
            if (row) return row.main ? 'main' : 'backup';
            if (firstPicture) return null;
            // MATTEO12SA 40.0.0: in a break, a number below the active backup's first one is one it cannot bring (its own
            // ad, or before its window): blank video then, as with no backup, rather than a wait of up to 4 s and a skip.
            const belowBackup = lane.breakActive && lane.backup && lane.backupFirst !== null && n < lane.backupFirst;
            return (allowBlank || belowBackup) && blanks.has(n) ? 'blank' : null;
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
        // MATTEO12SA 40.0.0: a quality the player left a while ago (it read another one, e.g. 480p during an ad, then 720p
        // again) starts again at the newest window, not where it stopped: that window held moments already played, then
        // a hole waited for up to 4 s (Twitch, 14 Dec 2026). The numbering is the same in every quality.
        if (lane.servedFrom !== null && lane.servedAt && now - lane.servedAt > 6000) {
            lane.servedFrom = null;
            lane.holeAt = null;
        }
        const resume = lane.rawServedTo !== null;
        // MATTEO12SA 40.0.25: the last number the archive took during a mid-roll. The live stream comes back above it.
        const delayed = lane.breakArchive?.last ?? null;
        let start;
        if (delayed !== null) {
            start = nextAbove(delayed);
        } else if (resume) {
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
        if (lane.archiveLast != null && lane.servedTo === null) {
            // Return at the live edge instead of downloading the previous
            // 30 seconds behind the archive, or reusing its segment numbers.
            lo = hi;
            lane.offset = lane.archiveLast + 1 - lo;
            lane.archiveCut = lo;
            lane.archiveLast = null;
        }
        if (delayed !== null) {
            // At the live edge at once, with the change of source written before it.
            lo = hi;
            if (!lane.breakArchive.cuts) lane.discSeq++;
            lane.archiveCut = lo;
            lane.breakArchive = null;
        }
        if (resume) {
            if (lane.offset == null) lane.offset = lane.rawServedTo + 1 - lo;
        } else if (lane.offset == null) {
            lane.offset = lane.mainK ?? streamInfo.TableOffset ?? (lane.mainMs !== null ? lane.mainMs - lo : 0);
        }
        if (streamInfo.TableOffset == null) streamInfo.TableOffset = lane.offset;
        // The player can start on the first PREFETCH while Twitch is still encoding it.
        // On a cold mobile pre-roll, give it one complete segment in that slot. Its number,
        // URL and source stay fixed. The next playlist advertises the normal live edge.
        if (firstPicture && lane.breakActive && !streamInfo.IsMidroll && !streamInfo.ArchiveServed &&
            !streamInfo.IsUsingModifiedM3U8 && now >= streamInfo.AdBreakStartedAt && now - streamInfo.AdBreakStartedAt < 4000 &&
            lane.backup?.playerType === 'mobile_feed' && lane.mainEnded === null && hi - lo >= 4 &&
            !lane.hintPick.size && !lane.hints.has(hi) && !lane.cuts.has(hi)) {
            const ready = rows.get(hi)?.backup, next = lane.hints.get(hi + 1), last = lane.hints.get(hi + 2);
            if (ready?.tag && ready.dur >= 1 && ready.dur <= 2.1 && !ready.cut && ready.url.startsWith('https://') &&
                !next?.main && !last?.main && next?.backup?.tag === ready.tag && last?.backup?.tag === ready.tag &&
                rows.get(hi - 1)?.backup?.map === ready.map && next.backup.map === ready.map && last.backup.map === ready.map) {
                let n = lo;
                while (n <= hi && sourceOf(n) === 'backup' && rows.get(n)?.backup?.tag === ready.tag) n++;
                if (n > hi) {
                    lane.hints.set(hi, {backup:ready});
                    hi--;
                }
            }
        }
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
        } else if (lane.archiveCut !== lo && lane.servedTo !== null && lo > lane.servedTo) {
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
        // The archive uses a different timeline. Signal the change explicitly
        // until the first live segment leaves, then count it exactly once.
        if (lane.archiveCut != null && lo > lane.archiveCut) {
            lane.discSeq++;
            lane.archiveCut = null;
        }
        if (lane.discSeq > 0) header.push('#EXT-X-DISCONTINUITY-SEQUENCE:' + lane.discSeq);
        // MATTEO12SA 40.0.0: Twitch's live number only while the page's playlist has it (tableMainNumbers).
        const twitchLo = lo - lane.numberShift;
        if (!lane.sessionNumbers && Number.isSafeInteger(twitchLo) && twitchLo >= 0) header.push('#EXT-X-TWITCH-LIVE-SEQUENCE:' + twitchLo);
        const head = lane.mainHead;
        if (head) {
            if (Number.isFinite(head.elapsed) && head.firstN !== null) header.push('#EXT-X-TWITCH-ELAPSED-SECS:' + Math.max(0, tableElapsed(head, lo, lane, sourceOf)).toFixed(3));
            if (Number.isFinite(head.total)) header.push('#EXT-X-TWITCH-TOTAL-SECS:' + head.total.toFixed(3));
            header.push(...head.lines);
        }
        if (lane.archiveCut === lo) header.push('#EXT-X-DISCONTINUITY');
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
        lane.servedAt = now;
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
    // MATTEO12SA 40.0.16: overlap a slow first playlist with ONE mobile playlist.
    // No segments or session creation here. A clean page never waits for this.
    function prepareFirstMobile(stream, url, primary, done) {
        let pending = true;
        const timer = setTimeout(async () => {
            let master = stream.BackupEncodingsM3U8Cache.mobile_feed;
            if (!master) {
                // The warm-up may still be in flight at 120 ms. Only follow that request.
                const opening = stream.BackupOpening.get('mobile_feed');
                if (!opening) return;
                try { master = await opening; } catch { return; }
            }
            if (!pending || !master || stream.BackupEncodingsM3U8Cache.mobile_feed !== master ||
                !stream.MayShowAds || stream.ViewerAdFree || stream.Retired || stream.IsShowingAd ||
                stream.firstMediaAt || stream.TableActive || SimulatedAdsDepth || StreamInfosByUrl[url] !== stream) return;
            const want = stream.Urls[url];
            let variant = want && tablePickVariant(master, want);
            // The first page may be HEVC while the prepared mobile session is AVC only.
            if (!variant && want && stream.ModifiedM3U8 && !stream.IsUsingModifiedM3U8 &&
                ['hevc','av1'].includes(videoCodecFamily(want.Codecs))) {
                variant = tablePickVariant(master, {...want, Codecs:'avc1'});
                if (!PreferLowQualityBackup && Number(variant?.resolution.split('x')[1]) <= 360) return;
            }
            if (!variant || ManagedMedia.get(variant.url) !== stream.ChannelName) return;
            const probe = stream.FirstMobile = {master, url:variant.url, at:Date.now()};
            (stream.TableSpent ??= new Set()).add('mobile_feed');
            probe.pending = workerRequest({mobile:stream.ChannelName, variant:variant.url, ms:4000, early:true}, 4000)
                .then(async r => {
                    if (!r.ok) throw Error();
                    const body = await r.text();
                    if (!body.trimStart().startsWith('#EXTM3U')) throw Error();
                    probe.received = Date.now();
                    return {status:200, body, early:true};
                }).catch(() => {
                    probe.failed = true;
                    return {status:503, body:'', early:true};
                });
        }, 120);
        const stop = () => { pending = false; clearTimeout(timer); };
        primary.then(stop, stop);
        done.then(() => {
            const probe = stream.FirstMobile;
            if (!probe) return;
            stream.FirstMobile = null;
            // Discard the spent session on a clean start, never while Twitch is still answering.
            if (!stream.IsShowingAd && stream.BackupEncodingsM3U8Cache.mobile_feed === probe.master) {
                stream.BackupEncodingsM3U8Cache.mobile_feed = null;
                stream.TableSpent.delete('mobile_feed');
            }
        });
    }
    // Twitch may map two player qualities to the very same fallback.
    // Share only the pending bytes, never the per-quality timeline or a completed answer.
    function tableReadBackup(stream, realFetch, url, ms) {
        const reads = stream.BackupReads ??= new Map();
        const old = reads.get(url), now = Date.now();
        if (old && old.ms === ms && now - old.at < 250) return old.pending;
        const probe = stream.FirstMobile;
        const reuse = probe && !probe.failed && probe.url === url && ms === 4000 && now - probe.at < 800 &&
            stream.IsShowingAd && !stream.IsMidroll && !stream.Retired && stream.BackupEncodingsM3U8Cache.mobile_feed === probe.master;
        if (reuse) stream.FirstMobile = null;
        const pending = (reuse ? probe.pending : fetchPlaylistWithin(realFetch, url, ms)).finally(() => {
            if (reads.get(url)?.pending === pending) reads.delete(url);
        });
        reads.set(url, {pending, ms, at:now});
        return pending;
    }
    async function openBackupSession(streamInfo, playerType, realFetch) {
        const opening = streamInfo.BackupOpening;
        if (opening.has(playerType)) return opening.get(playerType);
        const current = () => !streamInfo.Retired && opening.get(playerType) === request;
        const valid = text => text?.trimStart().startsWith('#EXTM3U') && /^#EXT-X-STREAM-INF:/m.test(text);
        const load = async () => {
            let master;
            if (playerType === 'mobile_feed' && typeof MobileManager !== 'undefined' && MobileManager) {
                try {
                    const answer = await workerRequest({mobile:streamInfo.ChannelName}, 2850);
                    if (answer.ok && current()) master = await answer.text();
                } catch {}
                if (!current()) return null;
            }
            if (valid(master)) {
                if (ManagedMedia.size > 64) ManagedMedia.clear();
                for (const raw of master.split(/\r?\n/)) {
                    if (raw.startsWith('https://')) ManagedMedia.set(raw.trim(), streamInfo.ChannelName);
                }
            } else {
                const response = await getAccessToken(streamInfo.ChannelName, playerType);
                if (response.status !== 200 || !current()) return null;
                const json = await response.json();
                const spat = json?.data?.streamPlaybackAccessToken || json?.streamPlaybackAccessToken;
                if (!spat?.value || !spat.signature) return null;
                if (!current()) return null;// session discarded before master
                const list = await fetchPlaylistWithin(realFetch, backupMasterUrl(streamInfo, spat), 5000);
                if (!current() || list.status !== 200 || !valid(list.body)) return null;
                master = list.body;
            }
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
    function tableBackupTypes(streamInfo, lane, includeLow = PreferLowQualityBackup) {
        const types = [...BackupPlayerTypes];
        // 40.0.9: independent site sessions can still have live video when
        // mobile_feed, the web player and even the page's 360p are advertising.
        // Only try them for a cold pre-roll, after the initial sessions.
        const popout = types.indexOf('popout');
        if (lane?.coldStart && lane.openingAds && !streamInfo.IsMidroll && streamInfo.ResolutionList.length &&
            types[0] === 'mobile_feed' && popout > 0 && SimulatedAdsDepth === 0) {
            types.splice(popout + 1, 0, 'site-android', 'site-ios');
        }
        // MATTEO12SA 40.0.25: Twitch keeps the best quality of some channels (1440p in HEVC) for signed-in viewers, so a
        // backup asked as a viewer of its own cannot have it, and the player had to change codec at both ends of the ad.
        // The Android site session asked with the viewer's login (idea of Purple AdBlock, Apache-2.0, not its code).
        // Never for a player without a picture: there the login may bring the viewer's own pre-roll.
        if (AccountBackup && BackupAsOwnViewer && streamInfo.SignedIn && AuthorizationHeader && lane && !lane.coldStart) {
            types.push('site-account');
        }
        if (includeLow) types.push('autoplay');
        return types;
    }
    // Outside a break, every 30 s, the sessions of WarmBackupTypes are kept ready: token and master only. Their playlists
    // are never read before the break: Twitch puts a break in the sessions it is serving, and one never read is not one
    // (scamorza's rule). A session read in a break is spent, and opened again after it (tableBreakEnded).
    async function keepBackupsReady(streamInfo, realFetch) {
        if (!WarmBackupTypes?.length || streamInfo.ViewerAdFree || streamInfo.IsShowingAd ||
            streamInfo.Retired || streamInfo.WarmBackupBusy) return;
        const now = Date.now();
        if (now - streamInfo.WarmBackupCheckedAt < WarmBackupCheckMs) return;
        streamInfo.WarmBackupBusy = true;
        streamInfo.WarmBackupCheckedAt = now;
        const report = vaftLog.debug ? [] : null;
        try {
            for (const playerType of WarmBackupTypes) {
                if (streamInfo.IsShowingAd || streamInfo.Retired) break;
                const age = Date.now() - (streamInfo.BackupSessionStartedAt[playerType] || 0);
                if (streamInfo.BackupEncodingsM3U8Cache[playerType] && age < WarmBackupMaxAgeMs) continue;
                try {
                    const master = await openBackupSession(streamInfo, playerType, realFetch);
                    report?.push(playerType + (master ? ' opened' : ' not opened'));
                } catch (err) {
                    report?.push(playerType + ' error: ' + err.message);
                }
            }
        } finally {
            streamInfo.WarmBackupBusy = false;
        }
        if (report?.length) vaftLog('[AD DEBUG] Backups kept ready (token and master, playlist not read): ' + report.join('; '));
    }
    // Race only during an empty pre-roll. The caller owns the choice and the polling loop.
    async function tableRaceOpening(streamInfo, lane, realFetch, {want, types, active, preferHigher}) {
        const reads = lane.openingReads = new Map();
        const regularCount = types.length - (PreferLowQualityBackup ? 1 : 0);
        let finished = false, cursor = 0, pending = 0;
        const deadlines = new Set();
        const within = async (promise, ms, fallback) => {
            let timer, expire;
            const deadline = new Promise(resolve => {
                expire = () => resolve(fallback);
                timer = setTimeout(expire, ms);
            });
            deadlines.add(expire);
            try { return await (promise ? Promise.race([promise, deadline]) : deadline); }
            finally { clearTimeout(timer); deadlines.delete(expire); }
        };
        // A slow token/master may still populate the shared cache later.
        // Let the slot try another type without starting a second request.
        const open = async playerType => {
            let master;
            const budget = playerType === 'mobile_feed' && firstMobile && MobileManager ? 2900 : 1500;
            try { master = await within(openBackupSession(streamInfo, playerType, realFetch), budget, null); }
            catch { master = null; }
            if (!master && !finished && active()) lane.backupTried.add(playerType);
            return master;
        };
        const current = () => !finished && active() && !tableOpeningObsolete(streamInfo, lane);
        const aligned = parsed => !parsed.sessionNumbers || tableAlignByDate(lane, parsed, true);
        const decode = r => r.status === 200 ? {status:200, parsed:tableParse(r.body)} : r;
        // A live tail after a commercial is usable. A picture from before it is not.
        const liveEdge = p => p?.lastLive && !p.ended && !p.unnumberedLive &&
            (!tableBackupHasAd(p) || (p.hasAdSegment && p.liveAfterAds));
        // Keep each candidate's parse local to the quality that will use it.
        // A dry timing check must never shift its numbers before the real alignment.
        const inspect = async (playerType, master, variant, ms, repeat = false, switchAvc = false) => {
            if (master) (streamInfo.TableSpent ??= new Set()).add(playerType);
            const requested = Date.now();
            const read = tableReadBackup(streamInfo, realFetch, variant.url, ms)
                .then(r => {
                    const first = decode(r);
                    // Mobile can leave its ad between the speculative read and Twitch's reply.
                    // Keep the normal read in that case, once and within the original deadline.
                    if (!r.early || liveEdge(first.parsed) || !current() || !streamInfo.IsShowingAd ||
                        streamInfo.BackupEncodingsM3U8Cache.mobile_feed !== master ||
                        ManagedMedia.get(variant.url) !== streamInfo.ChannelName) return first;
                    const left = ms - (Date.now() - requested);
                    if (left < 100) return first;
                    return tableReadBackup(streamInfo, realFetch, variant.url, left).then(decode);
                })
                .catch(() => ({status:0}));
            // A speculative second look must not replace the first result
            // with a pending promise when all the other candidates finish.
            if (master && !repeat) reads.set(playerType, {master, variant, read, want});
            const {parsed} = await read;
            if (!current() || !parsed?.ok || parsed.ended || parsed.unnumberedLive ||
                (master && streamInfo.BackupEncodingsM3U8Cache[playerType] !== master)) return null;
            // MATTEO12SA 40.0.21: old live segments before an ad cannot start
            // the player. Keep looking until a rendition has video after it.
            if (!liveEdge(parsed)) {
                if (playerType === 'page-360' && parsed.hasAdSegment && Number.isFinite(parsed.adEndsAt) &&
                    ['hevc','av1'].includes(videoCodecFamily(want.Codecs)) && streamInfo.ModifiedM3U8 && !streamInfo.IsUsingModifiedM3U8 &&
                    videoCodecFamily(streamInfo.Urls[variant.url]?.Codecs) === 'avc') {
                    lane.pageReturn = {url:variant.url, end:parsed.adEndsAt, checked:Date.now()};
                }
                if (mobile && playerType === 'mobile_feed' && parsed.hasAdSegment && (!repeat || switchAvc) &&
                    PreferLowQualityBackup && Number(variant.resolution.split('x')[1]) > 360) {
                    // Only after an HD ad. This is a separate rendition of the same
                    // session, never another token or a reason to delay a clean HD answer.
                    const low = tablePickVariant(master, {...want, Resolution:'640x360', Codecs:switchAvc ? 'avc1' : want.Codecs});
                    if (low?.resolution.endsWith('x360') && low.url !== variant.url) {
                        inspect(playerType, master, low, 1200, true).then(match => {
                            if (!match || !current() || lane.top !== null || lane.servedTo !== null ||
                                streamInfo.BackupEncodingsM3U8Cache[playerType] !== master) return;
                            if (switchAvc) offerAvc({switchAvc:true, playerType, master});
                            else foundMobile({...match, lowMobile:true});
                        }).catch(() => {});
                    }
                }
                if (!repeat && playerType === 'mobile_feed' && parsed.hasAdSegment) {
                    if (mobile) revisit(master, variant).catch(() => {});
                    lane.mobileAd = true;
                    if (lane.archive?.queue.length) lane.finishOpening?.();
                    else prepareOpeningArchive(streamInfo, lane, realFetch);
                }
                return null;
            }
            if (!aligned(parsed)) return null;
            return {playerType, master, variant, index:types.indexOf(playerType), read};
        };
        const started = Date.now();
        const firstMobile = !lane.backupRounds && lane.coldStart && streamInfo.ResolutionList.length;
        let foundMobile;
        const mobile = firstMobile && new Promise(resolve => { foundMobile = resolve; });
        // Move the verified mobile answer to the new decoder once. Only the
        // new lane may align its numbers or send its bytes to the player.
        const saved = streamInfo.OpeningAvc;
        if (saved && firstMobile && videoCodecFamily(want.Codecs) === 'avc') {
            streamInfo.OpeningAvc = null;
            const accept = async match => {
                if (!match) return null;
                const {parsed} = await match.read;
                const age = Date.now() - saved.at;
                if (age >= 0 && age < 1200 && current() && lane.top === null && lane.servedTo === null &&
                    streamInfo.IsUsingModifiedM3U8 && saved.sent === streamInfo.OpeningVideoSent && !streamInfo.ArchiveServed &&
                    streamInfo.AdBreakStartedAt === saved.started && streamInfo.BackupEncodingsM3U8Cache.mobile_feed === match.master &&
                    want.Resolution === match.variant.resolution && tablePickVariant(match.master, want)?.url === match.variant.url &&
                    parsed.ok && !parsed.hasAds && !parsed.hasAdSegment && liveEdge(parsed) && tableAlignByDate(lane, parsed, true)) return match;
                return null;
            };
            if (saved.match) {
                const ready = await accept(saved.match);
                if (ready) return ready;
            } else {
                // The HD response may still beat autoplay after the decoder starts.
                // Never await it here. A stalled request cannot hold the first image.
                saved.pending?.then(accept).then(match => {
                    if (match && current()) foundMobile(match);
                }).catch(() => {});
            }
        }
        // A 1440p player can have a ready AVC mobile master, but no HEVC mobile rendition.
        // Test that video while the native search continues. Never put its bytes in this lane.
        let offerAvc;
        const mobileAvc = firstMobile && !streamInfo.OpeningVideoSent && !streamInfo.ArchiveServed &&
            streamInfo.ModifiedM3U8 && !streamInfo.IsUsingModifiedM3U8 &&
            ['hevc','av1'].includes(videoCodecFamily(want.Codecs)) && new Promise(resolve => { offerAvc = resolve; });
        const revisit = async (master, variant) => {
            const eligible = () => current() && lane.top === null && lane.servedTo === null &&
                streamInfo.BackupEncodingsM3U8Cache.mobile_feed === master;
            await within(null, Math.max(250, 1000 - (Date.now() - started)));
            if (!eligible()) return;
            const winner = await inspect('mobile_feed', master, variant, 1200, true);
            if (winner && eligible()) foundMobile(winner);
        };
        const probe = async index => {
            const playerType = types[index];
            pending++;
            try {
                const age = Date.now() - (streamInfo.BackupSessionStartedAt[playerType] || 0);
                let master = streamInfo.BackupEncodingsM3U8Cache[playerType];
                const kept = !!master && age < WarmBackupMaxAgeMs;
                if (!kept) master = await open(playerType);
                if (finished || !active() || !master) return null;
                const variant = tablePickVariant(master, want);
                if (!variant && index === 0 && mobileAvc) {
                    const avc = tablePickVariant(master, {...want, Codecs:'avc1'});
                    if (avc && (PreferLowQualityBackup || Number(avc.resolution.split('x')[1]) > 360)) {
                        const early = streamInfo.FirstMobile?.url === avc.url ? streamInfo.FirstMobile : null;
                        const ms = early ? 4000 : 1500;
                        inspect(playerType, master, avc, ms, true, true).then(match => {
                            if (match && current()) offerAvc({switchAvc:true, playerType, master, match, at:early?.received ?? Date.now()});
                        }).catch(() => {});
                    }
                }
                if (!variant) return null;
                // A clean mobile-only 360p can arrive well before a stalled HD source.
                const lowMobile = firstMobile && index === 0 && PreferLowQualityBackup &&
                    preferHigher && Number(variant.resolution.split('x')[1]) <= 360;
                if (!lowMobile && preferHigher && Number(variant.resolution.split('x')[1]) <= 360) return null;
                if (!lowMobile && variant.resolution !== want.Resolution && cursor === 2 && pending > 1) {
                    // Briefly favour an exact rendition already in flight.
                    // A playable 720p must not sit behind a stalled 1080p.
                    await within(null, 120);
                    if (finished || !active() || streamInfo.BackupEncodingsM3U8Cache[playerType] !== master) return null;
                }
                const match = await inspect(playerType, master, variant, 4000);
                return match && {...match, kept, age, lowMobile};
            } catch { return null; }
            finally { pending--; }
        };
        const search = async () => {
            while (!finished && active() && cursor < regularCount) {
                const match = await probe(cursor++);
                if (match !== null) return match;
            }
            return null;
        };
        const firstUsable = (a, b) => Promise.race([a.then(r => r || b), b.then(r => r || a)]);
        const regular = async () => {
            const primary = search();
            const match = await within(primary, 300, false);
            if (match !== false || finished || !active()) return match || null;
            return firstUsable(primary, search());
        };
        // 40.0.8: the channel's own 360p rendition is already in its master.
        // Try it alongside mobile without waiting for any other session.
        // If it is advertising too, autoplay is a separate low-quality source.
        const quick = async () => {
            const family = videoCodecFamily(want.Codecs);
            if (family === 'unknown') return null;
            const canUseAvc = (family === 'hevc' || family === 'av1') &&
                streamInfo.ModifiedM3U8 && !streamInfo.IsUsingModifiedM3U8;
            const height = Number(want.Resolution.split('x')[1]);
            const small = streamInfo.ResolutionList.filter(v => v.Url !== lane.url &&
                v.Resolution?.endsWith('x360') && height > 360 && streamInfo.Urls[v.Url] === v);
            const page = small.find(v => videoCodecFamily(v.Codecs) === family) ||
                (canUseAvc && small.find(v => videoCodecFamily(v.Codecs) === 'avc'));
            const readLow = async playerType => {
                if (!current()) return null;
                try {
                    let variant, master, switchAvc = false;
                    if (playerType === 'page-360') {
                        if (!page || !page.Url.startsWith('https://')) return null;
                        variant = {url:page.Url, resolution:page.Resolution};
                        switchAvc = videoCodecFamily(page.Codecs) !== family;
                    } else {
                        master = streamInfo.BackupEncodingsM3U8Cache[playerType];
                        if (!master || Date.now() - streamInfo.BackupSessionStartedAt[playerType] >= WarmBackupMaxAgeMs)
                            master = await open(playerType);
                        if (finished || !active() || !master) return null;
                        variant = tablePickVariant(master, want);
                        if (!variant && canUseAvc) {
                            variant = tablePickVariant(master, {...want, Codecs:'avc1'});
                            switchAvc = true;
                        }
                        if (!variant || Number(variant.resolution.split('x')[1]) > Math.min(height,360)) return null;
                    }
                    const match = await inspect(playerType, master, variant, 1500);
                    return match && {...match, switchAvc, fast:true};
                } catch { return null; }
            };
            const smallRead = readLow('page-360');
            const match = await within(smallRead, 200, null);
            if (match || finished || !active()) return match;
            return firstUsable(smallRead, readLow('autoplay'));
        };
        const normal = mobile ? Promise.race([regular(), mobile]) : regular();
        const candidates = PreferLowQualityBackup && lane.coldStart && streamInfo.ResolutionList.length ?
            firstUsable(normal, quick()) : normal;
        // Auto can discard a playable AVC list for a new HEVC request before
        // fetching any media. Keep the native race, but do not wait for a second
        // proof of AVC availability in the same opening, or reuse its bytes here.
        const previous = serveLiveTable.unreadAvc;
        const canReturn = () => previous === serveLiveTable.unreadAvc && current() &&
            streamInfo.OpeningVideoSent && !streamInfo.ArchiveServed && !streamInfo.IsUsingModifiedM3U8 &&
            streamInfo.AdBreakStartedAt === previous.started && previous.master === streamInfo.BackupEncodingsM3U8Cache.mobile_feed &&
            previous.at < lane.mainSeenAt && Date.now() >= lane.mainSeenAt && Date.now() - previous.at < 1000 &&
            previous.lane.breakActive && previous.lane.backup === previous.backup && lane.top === null;
        const prior = previous && firstMobile && streamInfo.ModifiedM3U8 &&
            ['hevc','av1'].includes(videoCodecFamily(want.Codecs)) && canReturn() &&
            streamInfo.TableLanes[previous.lane.url] === previous.lane && !tablePickVariant(previous.master, want);
        const race = mobileAvc ? Promise.race([candidates, mobileAvc]) : candidates;
        // Keep the original deadline running independently. If the player
        // requests media in the meantime, the normal race stays unchanged.
        const ordinary = race.then(async candidate => {
            if (!candidate?.switchAvc || finished) return candidate;
            const native = await within(normal, 150, null);
            if (native) return native;
            if (candidate.playerType === 'mobile_feed' && (streamInfo.OpeningVideoSent || streamInfo.ArchiveServed)) return null;
            return candidate;
        });
        let winner;
        if (prior) {
            winner = await within(normal, 150, null);
            if (!winner && canReturn()) winner = {switchAvc:true, playerType:'mobile_feed', master:previous.master, unread:previous};
        }
        if (!winner) winner = await ordinary;
        finished = true;
        for (const expire of deadlines) expire();
        return winner;
    }
    // The next backup type for this table: its session (kept ready, or opened now) and its variant for the player's
    // quality. False once every type was tried.
    async function tableOpenBackup(streamInfo, lane, realFetch, generation) {
        const active = () => !streamInfo.Retired && lane.breakActive &&
            generation === lane.generation && tableWantsBackup(lane, Date.now());
        const want = streamInfo.Urls[lane.url];
        if (!want) return false;
        const types = tableBackupTypes(streamInfo, lane);
        // MATTEO12SA 40.0.0: a regular session may also offer only 360p. Try the other regular
        // sessions first. Keep the low variant available without fetching its media playlist yet.
        const preferHigher = FullQualityFirst && Number(want.Resolution?.split('x')[1]) > 360;
        let fallback = null;
        const use = ({ playerType, variant, index, kept, age }) => {
            lane.backup = { playerType, url: variant.url, resolution: variant.resolution, index, lastLive: null, advancedAt: Date.now() };
            if (preferHigher && lane.openingAds && lane.servedTo === null && lane.top === null &&
                !streamInfo.IsMidroll && Number(variant.resolution.split('x')[1]) <= 360) {
                lane.backup.openedLow = true;
            }
            const ready = lane.openingReads?.get(playerType);
            if (ready && ready.variant.url === variant.url && ready.master === streamInfo.BackupEncodingsM3U8Cache[playerType]) {
                lane.backup.firstRead = ready.read;
                lane.openingReads.delete(playerType);
            }
            lane.backupFirst = null;
            lane.backupTried.add(playerType);
            (streamInfo.TableSpent || (streamInfo.TableSpent = new Set())).add(playerType);
            vaftLog('[AD DEBUG] Live table: backup ' + playerType + ' at ' + variant.resolution + (kept ? ' (session kept ready, ' + Math.round(age / 1000) + ' s old)' : ' (session opened now)'));
            return true;
        };
        // 40.0.6: two slots on a cold pre-roll only. When a probe finds an ad
        // its slot can try the next HD source even if the other one is stuck.
        // Retry the page rendition and the parallel search while the player
        // is still empty. Reuse sessions and return to normal polling after that.
        const retry = lane.coldStart && lane.roundFoundNothing && lane.backupRounds <= 5 && streamInfo.ResolutionList.length;
        if (lane.openingAds && lane.servedTo === null && lane.top === null && (!lane.backupRounds || retry) &&
            !lane.backupTried.size && !streamInfo.IsMidroll && SimulatedAdsDepth === 0 &&
            types[0] === 'mobile_feed' && types[1] === 'site' && Number(want.Resolution?.split('x')[1]) > 0 &&
            (!streamInfo.BackupEncodingsM3U8Cache[types[0]] || (lane.coldStart && streamInfo.ResolutionList.length)) && active()) {
            const winner = await tableRaceOpening(streamInfo, lane, realFetch, {want, types, active, preferHigher});
            if (!active() || tableOpeningObsolete(streamInfo, lane)) return false;
            if (winner) {
                if (winner.master && streamInfo.BackupEncodingsM3U8Cache[winner.playerType] !== winner.master) return false;
                if (winner.switchAvc) {
                    if (lane.top === null && lane.servedTo === null && lane.rawServedTo === null) {
                        // Auto can abandon 360p or 720p for HEVC before reading media.
                        // Only overlap a higher AVC list for that same unused answer.
                        const now = Date.now(), master = streamInfo.BackupEncodingsM3U8Cache.mobile_feed;
                        const sent = streamInfo.OpeningVideoSent, started = streamInfo.AdBreakStartedAt;
                        const proof = winner.unread;
                        const from = Number(proof?.backup.resolution?.split('x')[1]);
                        const hd = (from === 360 || from === 720) && proof === serveLiveTable.unreadAvc &&
                            sent && !streamInfo.ArchiveServed && proof.started === started && now - started < 3500 &&
                            proof.lane.breakActive && proof.lane.backup === proof.backup &&
                            tablePickVariant(master, {...want, Codecs:'avc1'}, from);
                        // A second AVC lane may already have served this exact list.
                        const served = hd && Object.values(streamInfo.TableLanes).some(l =>
                            l.servedTo !== null && l.breakActive && l.backup?.url === hd.url);
                        const target = winner.match?.variant || (!served && hd);
                        if (target && Number(target.resolution.split('x')[1]) > 360) {
                            const saved = streamInfo.OpeningAvc = {match:winner.match, at:winner.at ?? now, started, sent};
                            setTimeout(() => { if (streamInfo.OpeningAvc === saved) streamInfo.OpeningAvc = null; }, 1200);
                            if (!saved.match) saved.pending = tableReadBackup(streamInfo, realFetch, hd.url, 4000).then(r => {
                                if (r.status !== 200 || streamInfo.Retired || Date.now() - now >= 1200 ||
                                    streamInfo.BackupEncodingsM3U8Cache.mobile_feed !== master) return null;
                                const read = Promise.resolve({status:200, parsed:tableParse(r.body)});
                                saved.match = {playerType:'mobile_feed', master, variant:hd, index:0, read};
                                return saved.match;
                            }).catch(() => null);
                        }
                        tableMoveToAvc(streamInfo, lane, 'first live AVC', true);
                    }
                    return false;
                }
                use(winner);
                lane.backup.firstRead = winner.read;
                lane.backup.fastOpening = !!(winner.fast || winner.lowMobile);
                if (winner.lowMobile && !streamInfo.BackupEncodingsM3U8Cache.site && !lane.backupTried.has('site')) {
                    openBackupSession(streamInfo, 'site', realFetch).catch(() => {});
                }
                lane.openingReads = null;
                return true;
            }
            // Replay the responses once through the full validation below.
        }
        // MATTEO12SA 40.0.25: the session with the viewer's login is opened beside the others and taken as soon as it is
        // ready. It never holds back a session that is already open in the player's own format.
        const cached = playerType => Date.now() - (streamInfo.BackupSessionStartedAt[playerType] || 0) < WarmBackupMaxAgeMs ?
            streamInfo.BackupEncodingsM3U8Cache[playerType] : null;
        const sameFormat = playerType => {
            const master = cached(playerType);
            return !!master && tablePickVariant(master, want)?.resolution === want.Resolution;
        };
        const account = types.indexOf('site-account');
        const takeAccount = () => {
            if (account < 0 || lane.backupTried.has('site-account')) return false;
            const master = cached('site-account');
            if (!master) {
                // Asked once, then again only after 10 s: a refusal must not send a request per type.
                if (Date.now() - streamInfo.AccountAskedAt >= 10000) {
                    streamInfo.AccountAskedAt = Date.now();
                    openBackupSession(streamInfo, 'site-account', realFetch).catch(() => {});
                }
                return false;
            }
            lane.backupTried.add('site-account');
            const variant = tablePickVariant(master, want);
            if (!variant) {
                lane.codecMissing++;
                vaftLog('[AD DEBUG] Live table: site-account has no ' + videoCodecFamily(want.Codecs) + ' variant');
                return false;
            }
            return use({ playerType:'site-account', variant, index:account, kept:true,
                age:Date.now() - streamInfo.BackupSessionStartedAt['site-account'] });
        };
        for (let index = 0; index < types.length; index++) {
            const playerType = types[index];
            if (!active()) return false;
            if (fallback && playerType === 'autoplay') break;
            if (lane.backupTried.has(playerType)) continue;
            if (account >= 0 && !lane.backupTried.has('site-account') && (index === account || !sameFormat(playerType))) {
                if (takeAccount()) return true;
            }
            if (index === account) {
                // Without it an HEVC or AV1 player is reloaded in AVC: worth waiting for, one second after it was asked at most.
                const opening = streamInfo.BackupOpening.get('site-account');
                const left = streamInfo.AccountAskedAt + 1000 - Date.now();
                if (opening && left > 0 && ['hevc', 'av1'].includes(videoCodecFamily(want.Codecs))) {
                    await Promise.race([opening.catch(() => {}), new Promise(resolve => setTimeout(resolve, left))]);
                    if (!active()) return false;
                    if (takeAccount()) return true;
                }
                continue;
            }
            lane.backupTried.add(playerType);
            try {
                let master = streamInfo.BackupEncodingsM3U8Cache[playerType];
                const age = Date.now() - (streamInfo.BackupSessionStartedAt[playerType] || 0);
                const kept = !!master && age < WarmBackupMaxAgeMs;
                if (!kept) {
                    const regular = openBackupSession(streamInfo, playerType, realFetch);
                    const pending = account >= 0 && !lane.backupTried.has('site-account') && streamInfo.BackupOpening.get('site-account');
                    if (pending && ['hevc', 'av1'].includes(videoCodecFamily(want.Codecs))) {
                        // A slow session must not hide the one with the login once that one is ready (found and fixed by
                        // Astra). Only an exact match may pass in front.
                        const ready = Symbol();
                        master = await Promise.race([regular, pending.then(() => ready, () => ready)]);
                        if (master === ready) {
                            if (!active()) return false;
                            if (sameFormat('site-account') && takeAccount()) {
                                // It may still carry an ad: the session being opened stays eligible, without a second request.
                                lane.backupTried.delete(playerType);
                                return true;
                            }
                            master = await regular;
                        }
                    } else master = await regular;
                }
                if (!active()) return false;
                if (!master) {
                    vaftLog('[AD DEBUG] Live table: no ' + playerType + ' session');
                    continue;
                }
                const ready = lane.openingReads?.get(playerType);
                // Only autoplay may have been probed in a different codec.
                const variant = playerType !== 'autoplay' && ready?.master === master && ready.want === want ?
                    ready.variant : tablePickVariant(master, want);
                if (!variant) {
                    lane.codecMissing++;
                    vaftLog('[AD DEBUG] Live table: ' + playerType + ' has no ' + videoCodecFamily(want.Codecs) + ' variant');
                    continue;
                }
                if (preferHigher && playerType !== 'autoplay' && Number(variant.resolution.split('x')[1]) <= 360) {
                    // Its master is cached. Reconsider it if a better session turns out to carry an ad.
                    lane.backupTried.delete(playerType);
                    fallback ??= { playerType, variant, index, kept, age, master };
                    continue;
                }
                return use({ playerType, variant, index, kept, age });
            } catch (err) {
                vaftLog('[AD DEBUG] Live table: ' + playerType + ' error: ' + err.message);
            }
        }
        return !!fallback && active() && streamInfo.BackupEncodingsM3U8Cache[fallback.playerType] === fallback.master && use(fallback);
    }
    // A player in HEVC or AV1 cannot play the blank video (AVC): the page's master is turned to AVC and the player
    // reloaded onto it, as 38.5.0 did at every break of such a stream (scamorza/TwitchAdBlock and ryanbr saw Twitch's
    // Error #3000/#4000 otherwise). True while the player still has to move: nothing blank is given meanwhile.
    function tableMoveToAvc(streamInfo, lane, why, liveAvc = false) {
        const want = streamInfo.Urls[lane.url];
        const family = want ? videoCodecFamily(want.Codecs) : 'unknown';
        if (family !== 'hevc' && family !== 'av1') return false;
        // Never feed an AVC blank to an enhanced decoder, even on an enhanced-only master.
        if (!lane.breakActive || !streamInfo.IsShowingAd || !streamInfo.ModifiedM3U8) return true;
        // 40.0.7: no AVC blank is needed before the very first frame. An
        // empty waiting playlist works with the original codec. Do not reload
        // onto a different decoder unless it can actually show live video.
        if (lane.coldStart && lane.servedTo === null && !liveAvc) return true;
        // The break remains marked until the SECOND native segment. Do not
        // tear down the decoder just as it receives the first one.
        if (lane.coldStart && lane.returnNumber != null && lane.pick.get(lane.returnNumber) === 'main' &&
            Date.now() - lane.progressAt < 4000) return true;
        if (!streamInfo.IsUsingModifiedM3U8) {
            streamInfo.IsUsingModifiedM3U8 = true;
            streamInfo.LastPlayerReload = Date.now();
            vaftLog('[AD DEBUG] Live table: ' + why + ' for a ' + family + ' player — it is reloaded in AVC');
            const opening = liveAvc && lane.coldStart && lane.servedTo === null && !streamInfo.IsMidroll &&
                !streamInfo.ArchiveServed && !streamInfo.OpeningVideoSent ?
                {channel:streamInfo.ChannelName, started:streamInfo.AdBreakStartedAt} : null;
            postMessage({ key: 'ReloadPlayer', kind: 'codec-avc', opening });
        }
        return true;
    }
    // A newer rendition has already sent the player live video. A late reply
    // for the original opening must not restart it or put the wait banner back.
    function tableOpeningObsolete(streamInfo, lane) {
        return lane.coldStart && lane.servedTo === null && Object.values(streamInfo.TableLanes).some(other =>
            other !== lane && other.mainSeenAt >= lane.mainSeenAt && other.servedTo !== null &&
            (other.backup?.lastLive != null || (!other.breakActive && other.mainEdge !== null)));
    }
    // Check existing sessions without this codec or with an ad in this codec.
    // Never put AVC samples in the HEVC/AV1 table. A cold codec change still
    // goes through the player's own master, and only after proof of live video.
    async function tableFindOpeningAvc(streamInfo, lane, realFetch, generation) {
        const want = streamInfo.Urls[lane.url];
        if (!want || !['hevc', 'av1'].includes(videoCodecFamily(want.Codecs))) return false;
        const current = () => !streamInfo.Retired && lane.generation === generation &&
            lane.breakActive && lane.top === null && lane.servedTo === null && !streamInfo.IsUsingModifiedM3U8 &&
            tableWantsBackup(lane, Date.now()) && !tableOpeningObsolete(streamInfo, lane);
        const types = tableBackupTypes(streamInfo, lane);
        const avc = { ...want, Codecs: 'avc1' };
        let next = 0, found = false;
        const search = async () => {
            while (!found && current() && next < types.length) {
                const index = next++, type = types[index];
                const master = streamInfo.BackupEncodingsM3U8Cache[type];
                if (!master || !lane.backupTried.has(type) || index < SimulatedAdsDepth - 1) continue;
                try {
                    if (!streamInfo.BackupSessionAdSince[type] && tablePickVariant(master, want)) continue;
                    const variant = tablePickVariant(master, avc);
                    if (!variant) continue;
                    (streamInfo.TableSpent || (streamInfo.TableSpent = new Set())).add(type);
                    const response = await tableReadBackup(streamInfo, realFetch, variant.url, 1500);
                    if (found || !current()) return false;
                    if (response.status !== 200 || streamInfo.BackupEncodingsM3U8Cache[type] !== master) continue;
                    const parsed = tableParse(response.body);
                    if (!parsed.ok || parsed.ended || parsed.unnumberedLive) continue;
                    const tail = lane.coldStart && !streamInfo.OpeningVideoSent && !streamInfo.ArchiveServed &&
                        parsed.hasAdSegment && parsed.liveAfterAds > 0;
                    if (tableBackupHasAd(parsed) && !tail) {
                        if (type === 'mobile_feed' && parsed.hasAdSegment) lane.mobileAd = true;
                        streamInfo.BackupSessionAdSince[type] ||= Date.now();
                        if (Number.isFinite(parsed.adEndsAt)) (lane.backupAdEndsAt || (lane.backupAdEndsAt = new Map())).set(type, parsed.adEndsAt);
                        continue;
                    }
                    if (!parsed.lastLive) continue;
                    if (parsed.sessionNumbers && !tableAlignByDate(lane, parsed, true)) continue;
                    found = true;
                    return true;
                } catch { /* another session may already be live */ }
            }
            return false;
        };
        const first = search(), second = search();
        const ready = await Promise.race([first.then(ok => ok || second), second.then(ok => ok || first)]);
        return ready && current();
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
        if (!FullQualityFirst || !want || low.resolution === want.Resolution ||
            !lane.breakActive || streamInfo.QualityCheck || now < (streamInfo.NextQualityCheck || 0)) return;
        const height = resolution => Number(String(resolution).split('x')[1]);
        const lowHeight = height(low.resolution);
        if (!(height(want.Resolution) > lowHeight)) return;
        const generation = lane.generation;
        const current = () => lane.backup === low && lane.breakActive && lane.generation === generation &&
            !streamInfo.Retired && tableWantsBackup(lane, Date.now());
        if (!current()) return;
        // A single extra look at the first HD source, without shifting the
        // regular rotation (mobile at 4 s, the next available type at 8 s).
        const early = low.openedLow && now < low.checkAfter;
        if (early && (streamInfo.EarlyQualityChecked || low.checkAfter - now < 300)) return;
        if (early) streamInfo.EarlyQualityChecked = true;
        streamInfo.NextQualityCheck = early ? low.checkAfter : now + 4000;
        streamInfo.QualityCheck = true;
        try {
            // 39.2.3: rotate only playable upgrades. On a priority turn stop at the first one.
            const turn = lane.qualityTurn || 0;
            const candidates = [];
            const types = tableBackupTypes(streamInfo, lane, false);
            for (const playerType of types) {
                const master = streamInfo.BackupEncodingsM3U8Cache[playerType];
                if (!master || (!low.fastOpening && !streamInfo.BackupSessionAdSince[playerType]) ||
                    !(now - streamInfo.BackupSessionStartedAt[playerType] < WarmBackupMaxAgeMs)) continue;
                const choice = tablePickVariant(master, want, lowHeight);
                if (!choice) continue;
                candidates.push({ playerType, master, choice });
                if (turn % 2 === 0) break;
            }
            if (!candidates.length) return;
            const index = candidates.length > 1 ? 1 + Math.floor(turn / 2) % (candidates.length - 1) : 0;
            const { playerType, master, choice } = candidates[index];
            (streamInfo.TableSpent || (streamInfo.TableSpent = new Set())).add(playerType);
            if (!early) lane.qualityTurn = turn + 1;
            const timeout = early ? Math.max(1, low.checkAfter - Date.now() - 100) : 2500;
            const response = await fetchPlaylistWithin(realFetch, choice.url, timeout);
            if (response.status !== 200 || !current()) return;
            const parsed = tableParse(response.body);
            if (!current() || streamInfo.BackupEncodingsM3U8Cache[playerType] !== master ||
                !parsed.ok || parsed.ended || parsed.unnumberedLive || !tableAlignByDate(lane, parsed) || !parsed.lastLive || tableBackupHasAd(parsed) ||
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
            lane.backup = { playerType, url: choice.url, resolution: choice.resolution, index: types.indexOf(playerType),
                lastLive: parsed.lastLive.n, advancedAt: Date.now() };
            lane.backupFirst = parsed.firstLive.n;
            lane.backupTried.delete(low.playerType);
            delete streamInfo.BackupSessionAdSince[playerType];
            streamInfo.ActiveBackupPlayerType = playerType;
            vaftLog('Flux de secours de meilleure qualité : ' + playerType + ' en ' + height(choice.resolution) + 'p', 'ok');
        } catch {
            vaftLog('[AD DEBUG] Higher-quality backup unavailable — keeping autoplay');
        } finally {
            streamInfo.QualityCheck = false;
        }
    }
    function tableBackupHasAd(parsed) {
        // MATTEO12SA 40.0.0: a backup in Twitch's own end of its ad is past it from its first live segment (its next
        // numbers come on its next read, one second later). Before, it was let go until two were listed, then read again
        // only at the next round, its live video replaced by blank video meanwhile.
        if (parsed.returningLive) return false;
        return tableInBreak(parsed) || (parsed.hasAdSegment && parsed.liveAfterAds < 2);
    }
    // Read one active backup at a time. After a break only an existing session may finish filling a real gap.
    async function tablePollBackup(streamInfo, lane, realFetch) {
        if (lane.backupPolling) return;
        const generation = lane.generation;
        const current = () => generation === lane.generation && !streamInfo.Retired && tableWantsBackup(lane, Date.now());
        const waiting = () => current() && lane.breakActive && lane.coldStart && lane.top === null &&
            lane.servedTo === null && lane.rawServedTo === null && !streamInfo.OpeningVideoSent &&
            !streamInfo.ArchiveServed && !streamInfo.IsUsingModifiedM3U8 && !tableOpeningObsolete(streamInfo, lane);
        const switchOnPageVideo = body => {
            const p = tableParse(body);
            return p.ok && !p.ended && !p.unnumberedLive && p.lastLive && (!tableBackupHasAd(p) || p.liveAfterAds > 0) &&
                (!p.sessionNumbers || tableAlignByDate(lane, p, true)) &&
                tableMoveToAvc(streamInfo, lane, 'page live after pre-roll', true);
        };
        lane.backupPolling = true;
        const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
        let roundStarted = Date.now(), idleMobile = null;
        try {
            while (current()) {
                if (!lane.backup) {
                    const remaining = lane.backupWaitUntil - Date.now();
                    if (remaining > 0) {
                        // The ad end date is only an estimate. Keep the main and mobile polls
                        // on time. After five empty rounds the page can return before its
                        // estimate or well after it. Use only this already known AVC URL.
                        const page = lane.pageReturn;
                        const now = Date.now(), started = streamInfo.AdBreakStartedAt;
                        const regular = page && lane.pageChecks < 8 && now <= page.end + 6000;
                        const early = regular && !lane.pageChecks && !lane.earlyPageChecked && !idleMobile &&
                            lane.roundFoundNothing && streamInfo.BackupSessionAdSince.mobile_feed &&
                            lane.backupRounds >= 5 && page.end - now >= 700;
                        const empty = page && !regular && lane.roundFoundNothing && streamInfo.BackupSessionAdSince.mobile_feed;
                        const extra = empty && lane.pageChecks > 0 && lane.pageChecks < 9 && now <= page.end + 7200;
                        const late = empty && !extra && !idleMobile && lane.pageChecks > 0 && lane.backupRounds > 5 &&
                            lane.latePageChecks < 5 && started > 0 && now >= started && now - started <= 18000;
                        // A request sent just before the first live segment can still return
                        // an ad. Reserve a last check with room for its response before 18 s.
                        const last = late && (lane.latePageChecks === 4 ||
                            (lane.latePageChecks > 0 && page.checked + 1500 >= started + 17000));
                        let untilPage = Infinity;
                        if ((regular || extra || late) && waiting()) {
                            const gap = late && lane.latePageChecks && !last ? 1500 : 500;
                            const offset = early ? -1200 : late ? 6600 : extra ? 6250 : lane.pageChecks * 800;
                            untilPage = Math.max(page.checked + gap, page.end + offset, last ? started + 17000 : 0) - now;
                        }
                        if (untilPage <= 0 && remaining >= (early ? 700 : late ? 550 : 350)) {
                            if (early) lane.earlyPageChecked = true;
                            else if (late) lane.latePageChecks = last ? 5 : lane.latePageChecks + 1;
                            else lane.pageChecks = extra ? 9 : lane.pageChecks + 1;
                            page.checked = now;
                            const r = await tableReadBackup(streamInfo, realFetch, page.url, Math.min(700, remaining)).catch(() => null);
                            if (r?.status !== 200 || !waiting() || lane.pageReturn !== page || streamInfo.AdBreakStartedAt !== started) continue;
                            if (switchOnPageVideo(r.body)) {
                                lane.finishOpening?.();
                                break;
                            }
                            continue;
                        }
                        // On subsequent empty rounds use one idle slot for the
                        // existing mobile playlist only. Never postpone the next
                        // full round or treat a failed extra read as a lost session.
                        const untilMobile = idleMobile ? roundStarted + 1000 - Date.now() : Infinity;
                        if (remaining >= 350 && untilMobile <= 0) {
                            const {backup, master} = idleMobile;
                            idleMobile = null;
                            const eligible = () => current() && lane.breakActive && lane.top === null &&
                                lane.servedTo === null && !tableOpeningObsolete(streamInfo, lane) &&
                                master === streamInfo.BackupEncodingsM3U8Cache.mobile_feed;
                            if (!eligible()) continue;
                            const read = fetchPlaylistWithin(realFetch, backup.url, Math.min(750, remaining));
                            const response = await read.catch(() => null);
                            if (!eligible() || response?.status !== 200) continue;
                            const parsed = tableParse(response.body);
                            if (parsed.ok && !parsed.ended && !parsed.unnumberedLive && parsed.lastLive && !tableBackupHasAd(parsed)) {
                                // The normal poll below will verify alignment and
                                // publish this exact response without a second fetch.
                                lane.backup = { ...backup, firstRead:read, advancedAt:Date.now() };
                                lane.backupFirst = null;
                                lane.backupTried.add(backup.playerType);
                                lane.backupWaitUntil = 0;
                            }
                            continue;
                        }
                        await sleep(lane.coldStart ? Math.min(500, remaining, untilMobile > 0 ? untilMobile : Infinity,
                            untilPage > 0 ? untilPage : Infinity) : 500);
                        continue;
                    }
                    // 40.0.4: after a quality switch, don't start another full
                    // round for an idle variant that already exhausted its options.
                    // A fresh player poll will restart this lane if needed.
                    const nowIdle = Date.now();
                    if (lane.roundFoundNothing && nowIdle - lane.mainSeenAt >= 4000 &&
                        Object.values(streamInfo.TableLanes).some(other => other !== lane && other.breakActive &&
                            other.backupPolling && nowIdle - other.mainSeenAt < 4000)) {
                        vaftLog('[AD DEBUG] Idle quality stopped polling backups');
                        break;
                    }
                    if (!lane.backupTried.size) {
                        roundStarted = nowIdle;
                        idleMobile = null;
                    }
                    if (await tableOpenBackup(streamInfo, lane, realFetch, generation)) continue;
                    if (!current() || !lane.breakActive || tableOpeningObsolete(streamInfo, lane)) break;
                    if (streamInfo.IsUsingModifiedM3U8 && ['hevc','av1'].includes(videoCodecFamily(streamInfo.Urls[lane.url]?.Codecs))) {
                        lane.finishOpening?.();
                        break;
                    }
                    const coldCodec = lane.coldStart && lane.servedTo === null;
                    const canSwitch = (coldCodec || lane.codecMissing > 0) && streamInfo.ModifiedM3U8 && !streamInfo.IsUsingModifiedM3U8;
                    if (canSwitch && coldCodec) {
                        const ready = await tableFindOpeningAvc(streamInfo, lane, realFetch, generation);
                        if (!current() || !lane.breakActive || tableOpeningObsolete(streamInfo, lane)) break;
                        if (ready && tableMoveToAvc(streamInfo, lane, 'live AVC backup', true)) break;
                    }
                    // MATTEO12SA 40.0.0: every backup carries an ad only if one was seen with an ad. With no backup at all
                    // (tokens refused, no session), a reload of a player stuck loading may still help, as with 38.5.0. Either
                    // way the round found nothing: blank video may fill the break at once (roundFoundNothing).
                    const adSeen = tableBackupTypes(streamInfo, lane).some(type => !!streamInfo.BackupSessionAdSince[type]);
                    if (lane.coldStart && !lane.backupRounds && !streamInfo.OpeningVideoSent && !streamInfo.ArchiveServed && !streamInfo.IsMidroll) {
                        postMessage({key:'OpeningVideoPending', channel:streamInfo.ChannelName, started:streamInfo.AdBreakStartedAt,
                            exhausted:true, adSeen, mobileAd:!!streamInfo.BackupSessionAdSince.mobile_feed,
                            archive:lane.archive?.reason || (lane.archive ? 'pending' : 'off')});
                    }
                    streamInfo.AllBackupsAdLaden = adSeen;
                    lane.roundFoundNothing = true;
                    // MATTEO12SA 40.0.25: at once, not at the player's next request: it has about 2 s of video left.
                    if (!lane.coldStart) prepareBreakArchive(streamInfo, lane, realFetch);
                    if (canSwitch && coldCodec && lane.mobileAd && !lane.backupRounds && waiting()) {
                        // MATTEO12SA 40.0.21: the player asked for HEVC/AV1 and the quick check
                        // covered only 360p. Check the page's own higher AVC list once, without
                        // delaying the next round or feeding AVC to the old decoder.
                        const master = streamInfo.ModifiedM3U8, source = streamInfo.Urls[lane.url];
                        const started = streamInfo.AdBreakStartedAt;
                        const target = !streamInfo.IsMidroll && !SimulatedAdsDepth && ['hevc','av1'].includes(videoCodecFamily(source?.Codecs)) &&
                            tablePickVariant(master, {...source, Codecs:'avc1'}, 360)?.url;
                        const matches = () => streamInfo.IsShowingAd && StreamInfos[streamInfo.ChannelName] === streamInfo &&
                            StreamInfosByUrl[lane.url] === streamInfo && StreamInfosByUrl[target] === streamInfo &&
                            streamInfo.ModifiedM3U8 === master && streamInfo.AdBreakStartedAt === started &&
                            videoCodecFamily(streamInfo.Urls[target]?.Codecs) === 'avc';
                        if (/^https:\/\/[\w.-]+\.ttvnw\.net\//.test(target) && matches()) {
                            tableReadBackup(streamInfo, realFetch, target, 900).then(r => {
                                if (r.status === 200 && waiting() && matches() && switchOnPageVideo(r.body)) lane.finishOpening?.();
                            }).catch(() => {});
                        }
                        prepareOpeningArchive(streamInfo, lane, realFetch);
                    }
                    // tableMoveToAvc also returns true to forbid blanks on an enhanced-only player.
                    // Without an AVC master, keep checking compatible sessions for the end of their own ad.
                    if (canSwitch && !coldCodec && tableMoveToAvc(streamInfo, lane, 'no backup in its codec')) break;
                    lane.finishOpening?.();
                    lane.backupRounds++;
                    lane.backupTried.clear();
                    lane.codecMissing = 0;
                    // The sessions are kept, so that their own ad can end: the table takes their numbers then. One that has
                    // carried an ad for 60 s is replaced (KeepBackupSessions, 38.1.0): a new session opens with an ad of its own.
                    const now = Date.now();
                    // A viewer with no first picture has no buffer to cover a late retry.
                    // Bound the extra probes to the first few rounds on a cold opening.
                    // Count time spent searching in the opening interval. A slow
                    // round still leaves at least one second between attempts.
                    let next = lane.top === null && lane.servedTo === null && !streamInfo.IsMidroll &&
                        lane.backupRounds <= 5 && lane.openingAds ? 2000 - (now - roundStarted) : 4000;
                    for (const playerType of tableBackupTypes(streamInfo, lane)) {
                        const since = streamInfo.BackupSessionAdSince[playerType];
                        // 40.0.4: reopening just before a backup's own ad ends
                        // can start another preroll. Its date only extends the
                        // session briefly, never authorizes a video segment.
                        const remaining = lane.backupAdEndsAt?.get(playerType) - now;
                        const nearReturn = remaining >= -8000 && remaining <= 12000 &&
                            now - since < BackupSessionMaxAdAgeMs + 15000;
                        if (!KeepBackupSessions || (since && now - since >= BackupSessionMaxAdAgeMs && !nearReturn)) {
                            streamInfo.BackupEncodingsM3U8Cache[playerType] = null;
                            delete streamInfo.BackupSessionAdSince[playerType];
                        } else if (since && streamInfo.BackupEncodingsM3U8Cache[playerType]) {
                            const wait = remaining + 2500;
                            // Allow one quick retry if the first live playlist is slightly late.
                            if (wait > -1000 && wait < next) next = wait;
                        }
                    }
                    // MATTEO12SA 40.0.0: a backup's own ad is often shorter than the stream's (a new session's opening ad).
                    // Read the sessions again when the first of their ads should be over (2.5 s later, once its live segments
                    // are listed), between 1 and 4 s from now; 4 s when no end is written. Before, always 4 s: a backup
                    // whose ad ended was found up to 4 s late, the player on blank video or stopped meanwhile.
                    // Only the current round may shorten the wait. Stale estimates cannot drive repeated 1 s polls.
                    lane.backupAdEndsAt?.clear();
                    // The regular loop used 500 ms ticks. Keep those same
                    // deadlines even if a mobile check falls between ticks.
                    const waitMs = Math.max(1000, next);
                    lane.backupWaitUntil = now + (lane.coldStart ? Math.ceil(waitMs / 500) * 500 : waitMs);
                    vaftLog('[AD DEBUG] Live table: ' + (adSeen ? 'every backup type has an ad' : 'no backup type is available') + ' — tried again in ' + ((lane.backupWaitUntil - Date.now()) / 1000).toFixed(1) + ' s (round ' + lane.backupRounds + ')');
                    continue;
                }
                const backup = lane.backup;
                let parsed = null, transient = false;
                try {
                    const response = await (backup.firstRead || tableReadBackup(streamInfo, realFetch, backup.url, 4000));
                    backup.firstRead = null;
                    if (response.status === 200) parsed = response.parsed ?? tableParse(response.body);
                    // MATTEO12SA 39.7.0: no answer in time or a server error: maybe a passing fault, not a dead session.
                    else transient = response.timedOut === true || response.status === 0 || response.status === 429 || response.status >= 500;
                } catch (err) {
                    transient = true;
                    vaftLog('[AD DEBUG] Backup network failure: ' + backup.playerType + ' (' + err.name + ')');
                }
                if (!current()) break;
                if (lane.backup !== backup) continue;// quality improved during this read
                const simulatedAd = SimulatedAdsDepth > 0 && backup.index < SimulatedAdsDepth - 1;
                // MATTEO12SA 40.0.0: on the page's numbers before anything reads them (tableAlignByDate).
                const aligned = !!parsed?.ok && tableAlignByDate(lane, parsed);
                // A backup may retain the marker after its own ad, or lose it before its last ad segment.
                const ad = simulatedAd || (parsed && tableBackupHasAd(parsed));
                const last = parsed?.lastLive?.n;
                const valid = aligned && !parsed.ended && !parsed.unnumberedLive;
                const usable = valid && last != null;
                // MATTEO12SA 39.7.0: a valid answer, even an ad alone with no live number, ends a run of read failures
                // (Astra's review and patch).
                if (usable || (valid && ad)) lane.readFailures?.delete(backup.playerType);
                if (usable && !simulatedAd) tableAbsorb(lane, parsed, 'backup', 'backup ' + backup.playerType + ' ' + backup.url);
                if (ad && valid) {
                    if (!usable && backup.playerType === 'mobile_feed' && lane.coldStart && !streamInfo.IsMidroll &&
                        (lane.backupRounds > 0 || Date.now() - roundStarted < 1000) && lane.backupRounds < 5 &&
                        lane.top === null && lane.servedTo === null &&
                        streamInfo.ResolutionList.length && streamInfo.BackupEncodingsM3U8Cache.mobile_feed) {
                        idleMobile = {backup, master:streamInfo.BackupEncodingsM3U8Cache.mobile_feed};
                    }
                    if (usable && !simulatedAd && (lane.servedTo === null || last > lane.servedTo)) lane.finishOpening?.();
                    if (!streamInfo.BackupSessionAdSince[backup.playerType]) streamInfo.BackupSessionAdSince[backup.playerType] = Date.now();
                    // MATTEO12SA 40.0.0: when its own ad ends, by its DATERANGE (see the end of a round below).
                    if (Number.isFinite(parsed?.adEndsAt)) (lane.backupAdEndsAt || (lane.backupAdEndsAt = new Map())).set(backup.playerType, parsed.adEndsAt);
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
                // Other opening snapshots must not be replayed if this source
                // fails later. Their sessions can now have fresh live video.
                lane.openingReads = null;
                delete streamInfo.BackupSessionAdSince[backup.playerType];
                // MATTEO12SA 40.0.0: its first live number after its own ad, not a live one listed before that ad.
                lane.backupFirst = (parsed.firstLiveAfterAds || parsed.firstLive).n;
                if (lane.breakActive) {
                    streamInfo.ActiveBackupPlayerType = backup.playerType;
                    streamInfo.AllBackupsAdLaden = false;
                    lane.roundFoundNothing = false;
                    if (backup.playerType === 'autoplay' || Number(backup.resolution.split('x')[1]) <= 360) {
                        if (!backup.checkAfter) backup.checkAfter = Date.now() + 4000;
                        const lead = backup.openedLow && !streamInfo.EarlyQualityChecked ? 2000 : 0;
                        if (Date.now() >= backup.checkAfter - lead) tableCheckQuality(streamInfo, lane, backup, realFetch);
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
    function tableBreakStarted(streamInfo, textStr, now, nativeOpening = false, opening = false) {
        streamInfo.NativeOpening = nativeOpening;
        streamInfo.BackupReads?.clear();
        streamInfo.IsShowingAd = true;
        streamInfo.AdBreakStartedAt = now;
        streamInfo.EarlyQualityChecked = false;
        streamInfo.IsMidroll = textStr.includes('"MIDROLL"') || textStr.includes('"midroll"');
        streamInfo.AllBackupsAdLaden = false;
        streamInfo.ActiveBackupPlayerType = null;
        streamInfo.TableLoggedBlocked = false;
        streamInfo.TableLoggedBlank = false;
        streamInfo.OpeningVideoSent = false;
        streamInfo.ArchiveServed = streamInfo.TableDelayed = streamInfo.TableHeld = false;
        streamInfo.ArchiveNumbers = null;
        streamInfo.OpeningArchiveFailure = false;
        streamInfo.PendingAvcArchive = null;
        streamInfo.OpeningArchiveInfo = null;
        streamInfo.OpeningArchiveMaster = null;
        streamInfo.OpeningArchiveAllowed = OpeningArchive && /"preroll"/i.test(textStr) && !SimulatedAdsDepth;
        streamInfo.TableBackupNumbers = 0;
        streamInfo.TableBlankNumbers = 0;
        streamInfo.TableBackupTypesUsed = new Set();
        vaftLog('[AD DEBUG] Ad detected — type: ' + (streamInfo.IsMidroll ? 'midroll' : 'preroll') + ', channel: ' + streamInfo.ChannelName + ', live table (signifiers: ' + getMatchedAdSignifiers(textStr).join(', ') + ')');
        // MATTEO12SA 40.0.24: the type on every line of the break. An ad Twitch did not mark is a pre-roll only in the first list.
        streamInfo.AdRoll = SimulatedAdsDepth ? 'simulée' : streamInfo.IsMidroll ? 'mid-roll' : opening || /"preroll"/i.test(textStr) ? 'pré-roll' : '';
        vaftLog('Pub détectée sur ' + streamInfo.ChannelName + (streamInfo.AdRoll ? ' (' + streamInfo.AdRoll + ')' : ''), 'info');
    }
    function tableBreakEnded(streamInfo, now) {
        streamInfo.FirstMobile = null;
        streamInfo.PendingAvcArchive = null;
        streamInfo.OpeningArchiveInfo = streamInfo.OpeningArchiveMaster = null;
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
        // MATTEO12SA 40.0.24: the end of a break says what the player was given instead of the ad, never what was seen.
        const waited = streamInfo.TableLoggedBlank || (streamInfo.TableHeld && !streamInfo.TableDelayed && !streamInfo.TableBackupNumbers);
        vaftLog('Fin de la pub (' + (streamInfo.AdRoll ? streamInfo.AdRoll + ', ' : '') + 'coupure de ' + seconds + ' s)' + (waited ?
            ' · pub bloquée, secours absent à un moment : l\'image a pu attendre' :
            streamInfo.TableDelayed ? ' · pub bloquée, différé de Twitch envoyé au lecteur' :
            streamInfo.TableBackupNumbers ? ' · pub bloquée, flux de secours envoyé au lecteur' : ''),
            waited ? 'warn' : streamInfo.TableBackupNumbers ? 'ok' : 'info');
        if (streamInfo.IsUsingModifiedM3U8) {
            // The player was moved to AVC (no backup in its HEVC or AV1): only a reload brings its own quality back.
            streamInfo.IsUsingModifiedM3U8 = false;
            streamInfo.LastPlayerReload = Date.now();
            vaftLog('[AD DEBUG] Live table: break over — the player is reloaded in its own codec');
            postMessage({ key: 'ReloadPlayer', kind: 'codec-restore' });
        } else if (!NativeAdEnd) {
            postMessage({ key: 'ReloadPlayer', kind: 'forced-ad-end' });
        } else if (!streamInfo.ArchiveServed) {
            // A native first frame still decoding has no latency estimate. No
            // recovery is due when we only trimmed a prefix, without a splice.
            if (streamInfo.NativeOpening && !streamInfo.TableBackupNumbers && !streamInfo.TableBlankNumbers) return;
            postMessage({ key: 'ReloadPlayer', kind: 'post-ad', keepPlace: !!streamInfo.TableBlankNumbers || streamInfo.TableHeld });
        }
    }
    function tableLogBlank(streamInfo) {
        if (streamInfo.TableLoggedBlank) return;
        streamInfo.TableLoggedBlank = true;
        vaftLog('Aucun flux de secours sans pub pour l\'instant : la pub reste bloquée, l\'image peut attendre le direct', 'warn');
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
    // Last resort for an empty pre-roll. Only an anonymous, still-growing
    // archive whose broadcast ID equals this channel's current live ID.
    // Keep its timestamps, initialization and sequence separate from live.
    function archiveTail(text, start, now, keep = 2) {
        if (!text.startsWith('#EXTM3U') || text.length > 2000000 ||
            /ENDLIST|DATERANGE|CUE-|EXT-X-(?:KEY|DISCONTINUITY|BYTERANGE|GAP)|stitched-ad|,Amazon\|/i.test(text)) return null;
        const map = /^#EXT-X-MAP:URI="([\w-]+\.mp4)"\r?$/m.exec(text)?.[1];
        if ((text.match(/^#EXT-X-MAP:/gm) || []).length !== Number(!!map)) return null;
        let duration = 0, count = 0, last, target = 10;
        const tail = [];
        for (const match of text.matchAll(/^#EXTINF:(\d+(?:\.\d+)?),\r?\n(\d+)\.(ts|mp4)\r?$/gm)) {
            const id = Number(match[2]), seconds = Number(match[1]);
            if (!Number.isSafeInteger(id) || (last != null && id !== last + 1) ||
                !(seconds > 0 && seconds <= 30) || (match[3] === 'mp4') !== !!map) return null;
            const at = duration;
            duration += Math.round(seconds * 1000);
            target = Math.max(target, Math.ceil(seconds));
            last = id;
            count++;
            if (tail.length === keep) tail.shift();
            tail.push({id, seconds, file:match[2] + '.' + match[3], at});
        }
        const age = now - start - duration;
        // Live archives nominally use 10 s segments, but even the newest
        // segment can run over 12 s. Size the HLS target to the actual media.
        if (!count || count !== (text.match(/^#EXTINF:/gm) || []).length || !(age >= -3000 && age < 25000)) return null;
        return {map, tail, age, target};
    }
    // MATTEO12SA 40.0.21: do not confuse an HTTP refusal with stale HLS.
    // Never retry a denied or throttled list in this opening.
    function archiveBody({status, body}) {
        if (status === 200) return body;
        if (status === 401 || status === 403) throw Error('access');
        if (status >= 400 && status < 500 && status !== 408) throw Error('http');
        throw Error('network');
    }
    function askArchive(stream) {
        if (stream.OpeningArchiveInfo) return;
        const channel = stream.ChannelName;
        const query = 'query { user(login:"' + channel +
            '") { stream { id createdAt archiveVideo { id broadcastType broadcast { id } } } } }';
        stream.OpeningArchiveInfo = gqlRequest({query}, true, channel).then(response => response.json()).catch(() => null);
    }
    // The archive Twitch is recording of the live being watched, in the player's codec. One lookup, one token and one master
    // for the whole break, whatever the quality. False when no longer wanted, an error naming the reason when there is none.
    async function findArchive(stream, d, want, current, realFetch) {
        const channel = stream.ChannelName;
        const info = await stream.OpeningArchiveInfo;
        if (!current()) return false;
        const live = info?.data?.user?.stream, vod = live?.archiveVideo;
        if (!live?.id || vod?.broadcast?.id !== live.id || vod.broadcastType !== 'ARCHIVE' ||
            !/^\d+$/.test(vod.id) || !Number.isFinite(Date.parse(live.createdAt))) throw Error('archive');
        d.start = Date.parse(live.createdAt);
        // IVS can request both 360p and Source before either has a
        // picture. Share the master only, each lane selects its own media.
        const lookup = stream.OpeningArchiveInfo;
        stream.OpeningArchiveMaster ??= (async () => {
            const token = await (await gqlRequest({operationName:'PlaybackAccessToken',
                variables:{isLive:false, isVod:true, vodID:vod.id, login:'', playerType:'site', platform:'web'},
                extensions:{persistedQuery:{version:1, sha256Hash:'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9'}}
            }, true, channel)).json();
            if (stream.Retired || stream.OpeningVideoSent || !stream.IsShowingAd ||
                stream.OpeningArchiveInfo !== lookup || StreamInfos[channel] !== stream) throw Error('cancelled');
            const t = token?.data?.videoPlaybackAccessToken;
            if (!t?.value || !t.signature || JSON.parse(t.value).authorization?.forbidden) throw Error('access');
            const master = new URL('https://usher.ttvnw.net/vod/' + vod.id + '.m3u8');
            master.search = new URLSearchParams({allow_source:'true', fast_bread:'true', platform:'web', sig:t.signature, token:t.value});
            return fetchPlaylistWithin(realFetch, master.href, 2500);
        })();
        const response = await stream.OpeningArchiveMaster;
        if (!current()) return false;
        const variant = tablePickVariant(archiveBody(response), want, 0);
        if (!variant || !/^https:\/\/[\w.-]+\.(?:cloudfront\.net|ttvnw\.net)\/[^?#\\]+\.m3u8$/.test(variant.url)) throw Error('format');
        d.variant = variant;
        return true;
    }
    function prepareOpeningArchive(stream, lane, realFetch) {
        const channel = stream.ChannelName, source = stream.Urls[lane.url];
        if (!lane.coldStart || !BackupAsOwnViewer || stream.ViewerAdFree || stream.IsMidroll ||
            !stream.OpeningArchiveAllowed || !/^[a-z0-9_]{1,25}$/.test(channel) ||
            !source || !stream.ResolutionList.length || stream.OpeningVideoSent ||
            !/^https:\/\/[\w.-]+\.ttvnw\.net\//.test(lane.url)) return;
        const generation = lane.generation, started = stream.AdBreakStartedAt;
        const family = videoCodecFamily(source.Codecs);
        const enhanced = family === 'hevc' || family === 'av1';
        const pending = stream.PendingAvcArchive;
        let want = source, target;
        if (enhanced) {
            // Only a failed live search may prepare a change of decoder. Never
            // put an AVC archive window in an HEVC or AV1 response.
            if (!lane.roundFoundNothing || !lane.mobileAd || !stream.ModifiedM3U8 ||
                stream.IsUsingModifiedM3U8 || stream.ArchiveServed || pending) return;
            target = tablePickVariant(stream.ModifiedM3U8, {...source, Codecs:'avc1'}, 0)?.url;
            want = stream.Urls[target];
            if (!want || videoCodecFamily(want.Codecs) !== 'avc' || StreamInfosByUrl[target] !== stream) return;
        } else if (family !== 'avc') return;
        // The player chooses its own AVC rendition after reload. Only transfer
        // to that exact rendition on the same visit, while the verified tail is fresh.
        if (!enhanced && !lane.archive && pending?.ready && stream.IsUsingModifiedM3U8 &&
            pending.avcUrl === lane.url && pending.resolution === want.Resolution && pending.started === started &&
            pending.source.generation === pending.generation && pending.source.breakActive && pending.source.top === null &&
            StreamInfosByUrl[pending.source.url] === stream && StreamInfosByUrl[lane.url] === stream &&
            StreamInfos[channel] === stream && !stream.Retired && !stream.ArchiveServed &&
            Date.now() < pending.expiry && Date.now() < pending.until && !tableOpeningObsolete(stream, lane)) {
            stream.PendingAvcArchive = null;
            lane.archive = pending;
            pending.generation = generation;
            delete pending.source;
            pending.timer = setTimeout(() => {
                if (lane.archive === pending) prepareOpeningArchive(stream, lane, realFetch);
            }, Math.max(0, pending.next - Date.now()));
            lane.finishOpening?.();
            return;
        }
        const fresh = () => ({generation, queue:[], until:started + 65000, retries:0});
        const d = enhanced ? (stream.PendingAvcArchive = {...fresh(), started, source:lane, avcUrl:target, resolution:want.Resolution}) :
            (lane.archive ??= fresh());
        const current = () => !stream.Retired && !stream.OpeningVideoSent && stream.IsShowingAd &&
            StreamInfos[channel] === stream && StreamInfosByUrl[lane.url] === stream &&
            stream.AdBreakStartedAt === started && generation === d.generation && generation === lane.generation &&
            (enhanced ? stream.PendingAvcArchive === d && !stream.IsUsingModifiedM3U8 && !stream.ArchiveServed &&
                stream.ModifiedM3U8 && StreamInfosByUrl[target] === stream && stream.Urls[target] === want &&
                videoCodecFamily(want.Codecs) === 'avc' : lane.archive === d) &&
            lane.breakActive && lane.top === null && lane.servedTo === null && lane.rawServedTo === null &&
            Date.now() < d.until && tableWantsBackup(lane, Date.now()) && !tableOpeningObsolete(stream, lane);
        if (d.busy || d.failed || Date.now() < d.next || !current()) return;
        // Look up the current broadcast once, in parallel with the mobile
        // playlist. No archive playback request until mobile is in an ad or
        // the search is slow. A change of quality reuses the same lookup.
        askArchive(stream);
        const remaining = stream.AdBreakStartedAt + 500 - Date.now();
        if (!lane.mobileAd && !lane.roundFoundNothing && remaining > 0) {
            d.timer ??= setTimeout(() => { if (current()) prepareOpeningArchive(stream, lane, realFetch); }, remaining);
            return;
        }
        d.busy = true;
        clearTimeout(d.timer);
        const load = async () => {
            if (!d.variant) {
                if (!await findArchive(stream, d, want, current, realFetch)) return;
            }
            const result = await fetchPlaylistWithin(realFetch, d.variant.url, 2000);
            if (!current()) return;
            const now = Date.now();
            const list = archiveTail(archiveBody(result), d.start, now);
            if (!list || (d.queue.length && d.map !== list.map)) throw Error('segments');
            d.map = list.map;
            d.target = list.target;
            for (const p of d.queue.length ? list.tail : list.tail.slice(-1)) {
                const previous = d.queue.at(-1);
                if (previous && p.id <= previous.id) continue;
                if (previous && p.id !== previous.id + 1) throw Error('gap');
                d.queue.push(p);
            }
            d.expiry = now + 25000 - list.age;
            const delay = Math.max(1400, Math.min(8500, 10300 - list.age));
            d.next = now + delay;
            if (enhanced) {
                // Leave enough time for the player to request the AVC master.
                // The live search continues if the archive is unavailable.
                if (d.expiry - now < 3000 || !d.queue.length || !current()) return;
                d.ready = true;
                if (tableMoveToAvc(stream, lane, 'recent archive after empty pre-roll', true)) lane.finishOpening?.();
                return;
            }
            d.timer = setTimeout(() => { if (current()) prepareOpeningArchive(stream, lane, realFetch); }, delay);
            // A verified, recent segment can arrive while a probe is still
            // outstanding. The live table always gets first refusal on wake.
            lane.finishOpening?.();
        };
        load().catch(error => {
            if (!current()) return;
            // A CDN can still be serving an old snapshot on the first read.
            // Retry the same public list only, never a denied permission.
            if (!enhanced && d.variant && !['access','http','gap'].includes(error?.message) && d.retries++ < 2) {
                d.next = Date.now() + 1200;
                d.timer = setTimeout(() => { if (current()) prepareOpeningArchive(stream, lane, realFetch); }, 1200);
                return;
            }
            d.failed = true;
            d.reason = ['archive','access','format','segments','gap'].includes(error?.message) ? error.message : 'network';
            if (!stream.ArchiveServed && !stream.OpeningArchiveFailure) {
                stream.OpeningArchiveFailure = true;
                postMessage({key:'OpeningVideoPending', channel, started:stream.AdBreakStartedAt, archive:d.reason});
            }
            vaftLog('[AD DEBUG] Recent public archive unavailable, live search continues');
        }).finally(() => { d.busy = false; });
    }
    function openingArchiveWindow(stream, lane, now) {
        const d = lane.archive;
        if (!d?.queue.length || d.generation !== lane.generation || stream.Retired || stream.OpeningVideoSent ||
            !stream.IsShowingAd || !lane.breakActive || lane.top !== null || lane.servedTo !== null || lane.rawServedTo !== null ||
            now >= d.expiry || now >= d.until || tableOpeningObsolete(stream, lane)) return null;
        d.base ??= lane.lastMs ?? lane.mainMs ?? 0;
        const tail = d.queue.slice(-3), first = d.base + d.queue.length - tail.length;
        const head = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-TARGETDURATION:' + d.target, '#EXT-X-MEDIA-SEQUENCE:' + first];
        if (lane.discSeq > 0) head.push('#EXT-X-DISCONTINUITY-SEQUENCE:' + lane.discSeq);
        if (d.map) head.push('#EXT-X-MAP:URI="' + new URL(d.map, d.variant.url).href + '"');
        for (const p of tail) head.push('#EXTINF:' + p.seconds + ',live', new URL(p.file, d.variant.url).href);
        lane.archiveLast = first + tail.length - 1;
        if (!stream.ArchiveServed) {
            stream.ArchiveServed = true;
            vaftLog('Différé temporaire sur ' + stream.ChannelName + ' en ' + d.variant.resolution + ', recherche du direct en cours', 'info');
            postMessage({key:'OpeningVideoReady', channel:stream.ChannelName, started:stream.AdBreakStartedAt, selected:now, delayed:true});
        }
        return head.join('\n') + '\n';
    }
    // MATTEO12SA 40.0.25: a mid-roll where every backup carries an ad left a still picture until the ad was over. Twitch's own
    // recording of the live has no ad (idea of Purple AdBlock, Apache-2.0, not its code). It runs 1 to 15 s late and has
    // the live's own clock (16 channels of 16, 23 Dec 2026): it carries on exactly where the live video stopped. Until then
    // the player goes back in the seconds it still holds. True while a picture can come from it: no blank video meanwhile.
    function prepareBreakArchive(stream, lane, realFetch) {
        let d = lane.breakArchive;
        const channel = stream.ChannelName, want = stream.Urls[lane.url];
        if (!d || d.generation !== lane.generation || Date.now() >= d.expiry) {
            // A player reloaded in AVC during the ad reads a list without any live number yet: Twitch's own positions place it.
            const edge = lane.mainEdge ?? (stream.TableOffset != null && lane.mainMs !== null ? lane.mainMs - stream.TableOffset : null);
            if (!BreakArchive || !BackupAsOwnViewer || lane.returnNumber != null || stream.ViewerAdFree || !stream.IsMidroll || SimulatedAdsDepth ||
                !lane.breakActive || !(lane.roundFoundNothing || stream.AllBackupsAdLaden || stream.ArchiveServed) ||
                lane.backup?.lastLive != null || edge === null ||
                lane.rawServedTo !== null || !/^[a-z0-9_]{1,25}$/.test(channel) || !want ||
                videoCodecFamily(want.Codecs) !== 'avc' || !/^https:\/\/[\w.-]+\.ttvnw\.net\//.test(lane.url)) return false;
            // What the player already holds, whatever the quality it came in: it may have just changed quality.
            let from = null;
            for (const other of Object.values(stream.TableLanes)) {
                if (other.servedTo === null || Date.now() - other.servedAt > 30000) continue;
                if (other.servedAt < stream.LastPlayerReload) continue;// a new player holds nothing: the recording's last segment at once
                let n = other.servedTo;
                while (other.pick.get(n) === 'blank' && other.clock.has(n - 1)) n--;
                const row = other.rows.get(n)?.[other.pick.get(n)];
                if (row) from = Math.max(from ?? 0, other.clock.get(n) + row.dur * 1000);
            }
            // A first stay on the archive in this break: its own cut has left the list.
            const last = d?.last ?? null;
            if (last !== null && !d.cuts) lane.discSeq = (lane.discSeq || 0) + 1;
            d = lane.breakArchive = {generation:lane.generation, queue:[], at:Date.now(), next:0, retries:0, from, edge, last, cuts:last === null ? 0 : 1};
        }
        const now = Date.now();
        const usable = () => d.queue.length ? Date.now() < d.expiry : !d.failed && Date.now() - d.at < 20000;
        const current = () => !stream.Retired && stream.IsShowingAd && StreamInfos[channel] === stream &&
            StreamInfosByUrl[lane.url] === stream && lane.breakArchive === d && d.generation === lane.generation &&
            lane.breakActive && tableWantsBackup(lane, Date.now());
        if (d.busy || d.failed || now < d.next || !current()) return usable();
        d.busy = true;
        clearTimeout(d.timer);
        const again = ms => {
            d.next = Date.now() + ms;
            d.timer = setTimeout(() => { if (current()) prepareBreakArchive(stream, lane, realFetch); }, ms);
        };
        askArchive(stream);
        d.loading = (async () => {
            if (!d.variant && !await findArchive(stream, d, want, current, realFetch)) return;
            const result = await fetchPlaylistWithin(realFetch, d.variant.url, 2000);
            if (!current()) return;
            const at = Date.now(), list = archiveTail(archiveBody(result), d.start, at, 4);
            if (!list || (d.queue.length && d.map !== list.map)) throw Error('segments');
            d.map = list.map;
            d.target = list.target;
            // The recording's clock runs about 2 s behind the date Twitch gives the live's segments, a little more or less on
            // each channel: one segment too early only repeats what is held, one too late would leave a hole.
            const from = d.from === null ? null : d.from - d.start - 2300;
            const numbers = stream.ArchiveNumbers;
            for (const p of d.queue.length ? list.tail : numbers ? list.tail.filter(p => p.id >= numbers.id) : from === null ? list.tail.slice(-1) :
                list.tail.filter(p => p.at + p.seconds * 1000 > from - 2000)) {
                const previous = d.queue.at(-1);
                if (previous && p.id <= previous.id) continue;
                if (previous && p.id !== previous.id + 1) throw Error('gap');
                d.queue.push(p);
            }
            d.expiry = at + 25000 - list.age;
            d.retries = 0;
            if (from !== null && !stream.ArchiveServed) {
                // The recording runs up to 17 s late. The player goes back that far in the video it still holds, and the
                // recording takes over at its end: the picture never stops.
                stream.ArchiveServed = true;
                postMessage({key:'ArchiveRewind', channel, seconds:(d.from - at) / 1000 + 17});
            }
            again(Math.max(1400, Math.min(8500, 10300 - list.age)));
        })().catch(async error => {
            const reason = error?.message, unanswered = await stream.OpeningArchiveInfo === null;
            if (!current()) return;
            // One lost answer must not leave the picture still for the whole ad: asked again, twice at most. A refusal is final.
            if (!['access','http','gap','format','cancelled'].includes(reason) && (reason !== 'archive' || unanswered) && d.retries++ < 2) {
                if (unanswered) stream.OpeningArchiveInfo = null;
                if (!d.variant) stream.OpeningArchiveMaster = null;
                return again(1200);
            }
            d.failed = true;
            vaftLog('[AD DEBUG] Archive during the mid-roll unavailable (' + (error?.message || 'network') + '), the search for a clean backup continues');
        }).finally(() => { d.busy = false; });
        return usable();
    }
    function breakArchiveWindow(stream, lane, now) {
        const d = lane.breakArchive;
        if (!d?.queue.length || d.generation !== lane.generation || !lane.breakActive || !stream.IsShowingAd || now >= d.expiry) return null;
        if (d.base == null) {
            // One number for one recorded segment, whatever the quality: the player changes quality at any moment and ignores a
            // number it has already passed. The first is above all it may hold, its two look-ahead segments included.
            stream.ArchiveNumbers ??= {id:d.queue[0].id, n:3 + Object.values(stream.TableLanes).reduce((top, other) => Math.max(top,
                other.breakArchive?.last ?? top, other.servedTo !== null && now - other.servedAt < 30000 ? other.servedTo : top), d.edge - 2)};
            while (d.queue[0]?.id < stream.ArchiveNumbers.id) d.queue.shift();
            if (!d.queue.length) return null;
            d.base = stream.ArchiveNumbers.n + d.queue[0].id - stream.ArchiveNumbers.id;
            lane.offset ??= lane.mainK ?? stream.TableOffset ?? lane.mainMs - lane.mainEdge;
            stream.TableOffset ??= lane.offset;
            // The cuts of the window it replaces have left the list.
            lane.discSeq = (lane.discSeq || 0) + lane.cuts.size + (lane.archiveCut != null ? 1 : 0);
            lane.cuts.clear();
            lane.archiveCut = null;
            d.cuts = 0;
        }
        const tail = d.queue.slice(-3), first = d.base + d.queue.length - tail.length;
        const cut = tail[0].id === stream.ArchiveNumbers.id;
        if (!cut && !d.cuts) {
            d.cuts = 1;
            lane.discSeq++;
        }
        const out = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-TARGETDURATION:' + d.target, '#EXT-X-MEDIA-SEQUENCE:' + (first + lane.offset)];
        if (lane.discSeq > 0) out.push('#EXT-X-DISCONTINUITY-SEQUENCE:' + lane.discSeq);
        if (cut) out.push('#EXT-X-DISCONTINUITY');
        if (d.map) out.push('#EXT-X-MAP:URI="' + new URL(d.map, d.variant.url).href + '"');
        for (const p of tail) {
            // Twitch's player asks again after the length of the last segment: 10 s would leave it dry before the next one,
            // and late for the live stream. The video's own clock is what places the picture.
            out.push('#EXT-X-PROGRAM-DATE-TIME:' + new Date(d.start + p.at + 2300).toISOString(),
                '#EXTINF:' + (p === tail.at(-1) ? Math.min(2, p.seconds) : p.seconds) + ',live', new URL(p.file, d.variant.url).href);
        }
        const last = first + tail.length - 1;
        if (d.last === null || last > d.last) lane.progressAt = now;
        d.last = last;
        lane.servedFrom = lane.servedTo = Math.max(last, lane.servedTo ?? -Infinity);
        lane.servedAt = now;
        lane.lastMs = first + lane.offset;
        stream.ArchiveServed = true;
        if (!stream.TableDelayed) {
            stream.TableDelayed = true;
            vaftLog('Pub bloquée (mid-roll), différé de Twitch en ' + d.variant.resolution.split('x')[1] + 'p : tous les secours ont une pub, quelques secondes de retard', 'info');
        }
        return lane.lastText = out.join('\n') + '\n';
    }
    function tableWaitingPlaylist(lane) {
        return ['#EXTM3U', '#EXT-X-VERSION:' + (lane.version || 3), '#EXT-X-TARGETDURATION:' + (lane.targetDuration || 2),
            '#EXT-X-MEDIA-SEQUENCE:' + (lane.lastMs ?? lane.mainMs ?? 0), ''].join('\n');
    }
    // 40.0.2: if the player stopped requesting playlists, check only the last tracked
    // variant. Never feed this read to the table: it was not delivered to the player.
    async function checkSilentBreak(id) {
        const last = serveLiveTable.lastBreak;
        if (!last || last.busy || SimulatedAdsDepth > 0) return;
        const { url, streamInfo, realFetch } = last;
        const current = () => last === serveLiveTable.lastBreak && !streamInfo.Retired &&
            StreamInfosByUrl[url] === streamInfo && streamInfo.IsShowingAd;
        if (!current()) return;
        last.busy = true;
        try {
            const response = await fetchPlaylistWithin(realFetch, url, 3500);
            if (!current() || response.status !== 200) return;
            const parsed = tableParse(response.body);
            if (!parsed.ok) return;
            const status = parsed.ended ? 'ended' : tableInBreak(parsed) ? 'ad' :
                parsed.liveAfterAds >= 2 ? 'live' : null;
            if (status) postMessage({ key: 'SilentBreakStatus', id, status });
        } catch {} finally { last.busy = false; }
    }
    async function serveLiveTable(url, textStr, realFetch, streamInfo, parsed) {
        const now = Date.now();
        const lane = tableLane(streamInfo, url);
        tableMainNumbers(lane, parsed);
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
        // Take this snapshot before absorbing the first list. A playlist may
        // already contain the first real segment behind the pre-roll.
        const opening = !simulated && lane.top === null && lane.servedTo === null &&
            lane.rawServedTo === null && !lane.lastText && !parsed.unnumberedLive &&
            !(streamInfo.IsShowingAd && streamInfo.IsMidroll) && !/"midroll"/i.test(textStr);
        const openingTail = opening && !parsed.ended && parsed.hasAdSegment && parsed.liveAfterAds > 0;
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
        // A quality sampled just once on the way back can keep an obsolete
        // one-segment tail for 6 s. Only match the same numbered return after
        // actual ad segments. A clean quality by itself proves nothing.
        lane.returnNumber = !simulated && parsed.hasAdSegment && !parsed.sessionNumbers &&
            parsed.liveAfterAds > 0 ? parsed.firstLiveAfterAds.n : null;
        const sameReturn = lane.returnNumber !== null && lane.returnNumber === streamInfo.TableReturnedAt;
        const inBreak = simulated || (!sameReturn && (tableInBreak(parsed) || heldTail));
        if (inBreak && !lane.breakActive) {
            lane.breakActive = true;
            lane.coldStart = opening && (lane.top === null || openingTail);
            lane.generation++;
            lane.tailGap = false;
            lane.backupPolling = false;
            lane.backup = null;
            lane.backupFirst = null;
            lane.backupDelivered = false;
            lane.backupTried.clear();
            lane.backupRounds = 0;
            lane.pageReturn = null;
            lane.pageChecks = 0;
            lane.earlyPageChecked = false;
            lane.latePageChecks = 0;
            lane.archive = lane.archiveLast = null;
            lane.mobileAd = false;
            lane.openingReads = null;
            lane.qualityTurn = 0;
            lane.roundFoundNothing = false;
            lane.backupAdEndsAt?.clear();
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
        const confirmedReturn = lane.returnNumber !== null && parsed.liveAfterAds >= 2;
        const otherInBreak = Object.values(streamInfo.TableLanes).some(other => other !== lane && other.breakActive &&
            now - other.mainSeenAt < 6000 && !(confirmedReturn && other.returnNumber === lane.returnNumber));
        if (confirmedReturn && !otherInBreak) streamInfo.TableReturnedAt = lane.returnNumber;
        if (inBreak && !streamInfo.IsShowingAd) {
            tableBreakStarted(streamInfo, textStr, now, openingTail, lane.coldStart);
            if (lane.coldStart) postMessage({key:'OpeningVideoPending', channel:streamInfo.ChannelName, started:now});
        }
        else if (!inBreak && streamInfo.IsShowingAd && !otherInBreak) tableBreakEnded(streamInfo, now);
        serveLiveTable.lastBreak = streamInfo.IsShowingAd && !parsed.ended ? { url, streamInfo, realFetch } : null;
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
        if (!openingTail && tableWantsBackup(lane, now)) tablePollBackup(streamInfo, lane, realFetch);
        // MATTEO12SA: one deadline shared by overlapping requests. Wake immediately on usable video,
        // exhaustion, or cancellation. An ad-only response is not a successful opening.
        const cold = () => inBreak && !streamInfo.IsMidroll && (lane.coldStart || lane.openingAds) && lane.top === null &&
            lane.servedTo === null && lane.rawServedTo === null && !lane.lastText;
        if (cold()) prepareOpeningArchive(streamInfo, lane, realFetch);
        if (lane.coldStart && lane.top !== null) lane.finishOpening?.();
        if (inBreak && !openingTail && lane.backupPolling && (!lane.backupDelivered || cold()) && lane.archiveLast == null &&
            !(cold() && lane.archive?.queue.length && now < lane.archive.expiry)) {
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
                    // IVS immediately asks again after an empty opening. Share a short
                    // wait on subsequent polls and release it as soon as video arrives.
                    const timer = setTimeout(finish, lane.backupDelivered ? 1000 : lane.top === null ? 3000 : 1500);
                    lane.finishOpening = finish;
                });
            }
            await lane.openingWait;
            if (streamInfo.Retired || !lane.breakActive || generation !== lane.generation || tableOpeningObsolete(streamInfo, lane)) {
                return lane.lastText || tableWaitingPlaylist(lane);
            }
        }
        // Blank video only once no backup can give the next numbers: every type carries an ad, none is being looked for,
        // or nothing came for 6 s.
        const t = Date.now();
        // While a clean backup moves on, twice that: in an ad Twitch's list runs 3 segments ahead of the live, so the backup needs up
        // to 8 s to reach the next number, and blanks given meanwhile, up to the page's edge, put it out of reach again.
        const fed = lane.backup?.lastLive != null && t - lane.backup.advancedAt < 6000;
        let allowBlank = inBreak && (!!streamInfo.AllBackupsAdLaden || !!lane.roundFoundNothing || (!lane.backup && !lane.backupPolling) || lane.top === null || t - lane.progressAt >= (fed ? 12000 : 6000));
        // MATTEO12SA 40.0.25: every backup carries an ad: the archive before any blank video.
        let held = inBreak && prepareBreakArchive(streamInfo, lane, realFetch);
        if (held && !lane.lastText && !lane.breakArchive.queue.length) {
            // A player with no picture at all can stop for good on an empty list.
            const generation = lane.generation;
            await Promise.race([lane.breakArchive.loading, new Promise(resolve => setTimeout(resolve, 2500))]);
            if (streamInfo.Retired || !lane.breakActive || generation !== lane.generation) return lane.lastText || tableWaitingPlaylist(lane);
            held = prepareBreakArchive(streamInfo, lane, realFetch);
        }
        if (held) {
            allowBlank = false;
            streamInfo.TableHeld = true;
        }
        if (allowBlank && tableMoveToAvc(streamInfo, lane, 'blank video')) allowBlank = false;
        // Another quality looked at once without the ad does not end the stay on the recording: the one being played goes on.
        const before = lane.servedTo, delayed = streamInfo.ArchiveServed && !lane.coldStart &&
            (lane.breakActive || !streamInfo.IsShowingAd || lane.breakArchive?.last != null);
        const out = tableServe(streamInfo, lane, t, allowBlank);
        const late = held && (!out || out.hi <= before) && breakArchiveWindow(streamInfo, lane, t);
        if (late) {
            postMessage({ key: 'UpdateAdBlockBanner', channel: streamInfo.ChannelName, liveTable: true, isMidroll: true, hasAds: true, isStrippingAdSegments: false, activeBackupPlayerType: null, allBackupsAdLaden: !!streamInfo.AllBackupsAdLaden });
            return late;
        }
        // In a break, numbers above the last one given are no return by themselves: a new piece of a clean backup or of the
        // page's own live is. Without this the player went to the live, back to the recording, then to the live again.
        if (delayed && out && !(out.hi <= before) && (!inBreak || out.used.newBackup || lane.returnNumber !== null)) {
            // Back for good, or until the next ad of this break: every quality starts again above the numbers it gave.
            streamInfo.ArchiveServed = false;
            streamInfo.ArchiveNumbers = null;
            for (const other of Object.values(streamInfo.TableLanes)) {
                const {last, cuts} = other.breakArchive || {};
                other.breakArchive = last != null ? {last, cuts, generation:-1} : null;
            }
            if (!out.used.blank) {
                vaftLog('Retour au direct sur ' + streamInfo.ChannelName + ' · flux disponible', 'ok');
                postMessage({key:'ArchiveReturn', channel:streamInfo.ChannelName, midroll:true});
            }
        }
        if (!out) {
            let text = lane.lastText || textStr;
            const waitForCodec = (parsed.hasAdSegment || inBreak) && tableMoveToAvc(streamInfo, lane, 'an ad with nothing to replace it');
            if (cold() || ((waitForCodec || held) && !lane.lastText)) {
                // At a cold start no safe previous window exists. Keep polling, without ad URLs or ad init data.
                const archive = cold() && openingArchiveWindow(streamInfo, lane, t);
                text = archive || tableWaitingPlaylist(lane);
                if (!archive && inBreak && !waitForCodec && !held) tableLogBlank(streamInfo);
            } else if ((parsed.hasAdSegment || inBreak) && !waitForCodec && !held) {
                const raw = tableStripped(lane, textStr, parsed);
                if (raw !== null) text = raw;
                if (inBreak) tableLogBlank(streamInfo);
            }
            postMessage({ key: 'UpdateAdBlockBanner', channel: streamInfo.ChannelName, liveTable: true, isMidroll: streamInfo.IsMidroll, hasAds: streamInfo.IsShowingAd, isStrippingAdSegments: inBreak, waitingForLive: !!cold(), activeBackupPlayerType: null, allBackupsAdLaden: !!streamInfo.AllBackupsAdLaden });
            return text;
        }
        if (!lane.breakActive && lane.tailGap && lane.servedTo >= lane.mainEdge) {
            lane.tailGap = false;
            lane.backup = null;
        }
        if (lane.coldStart && !streamInfo.OpeningVideoSent && !streamInfo.IsMidroll &&
            (out.used.main > 0 || out.used.backup > 0) && !out.used.blank) {
            streamInfo.OpeningVideoSent = true;
            if (streamInfo.ArchiveServed) {
                vaftLog('Retour au direct sur ' + streamInfo.ChannelName + ' · flux disponible', 'ok');
                postMessage({key:'ArchiveReturn', channel:streamInfo.ChannelName});
            } else {
                const ads = parsed.items.filter(item => !item.hint && !item.live).length;
                const master = streamInfo.BackupEncodingsM3U8Cache.mobile_feed;
                if (master && out.used.backup && !out.used.main && lane.backup?.playerType === 'mobile_feed' &&
                    !streamInfo.IsUsingModifiedM3U8 && streamInfo.ModifiedM3U8 &&
                    videoCodecFamily(streamInfo.Urls[lane.url]?.Codecs) === 'avc' &&
                    tablePickVariant(master, streamInfo.Urls[lane.url])?.url === lane.backup.url) {
                    const proof = serveLiveTable.unreadAvc = {at:t, started:streamInfo.AdBreakStartedAt, master, lane, backup:lane.backup};
                    setTimeout(() => { if (serveLiveTable.unreadAvc === proof) serveLiveTable.unreadAvc = null; }, 1000);
                }
                postMessage({key:'OpeningVideoReady', channel:streamInfo.ChannelName, started:streamInfo.AdBreakStartedAt,
                    codec:videoCodecFamily(streamInfo.Urls[lane.url]?.Codecs), height:Number(lane.backup?.resolution?.split('x')[1]) || 0,
                    selected:t, ads, native:parsed.segments - ads, backup:out.used.backup});
            }
        }
        if (out.used.newBackup > 0) {
            streamInfo.TableBackupNumbers = (streamInfo.TableBackupNumbers || 0) + out.used.newBackup;
            if (lane.backup) streamInfo.TableBackupTypesUsed?.add(lane.backup.playerType);
            if (inBreak && !streamInfo.TableLoggedBlocked && lane.backup) {
                streamInfo.TableLoggedBlocked = true;
                const low = lane.backup.playerType === 'autoplay' || lane.backup.playerType === 'page-360';
                const height = Number(String(lane.backup.resolution).split('x')[1]);
                vaftLog('Pub bloquée' + (streamInfo.AdRoll ? ' (' + streamInfo.AdRoll + ')' : '') + ', flux de secours : ' + lane.backup.playerType + (height ? ' en ' + height + 'p' : '') +
                    (low && !lane.backup.fastOpening ? ', qualité réduite pour l\'instant' : ''), low && !lane.backup.fastOpening ? 'warn' : 'ok');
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
            channel: streamInfo.ChannelName,
            isMidroll: streamInfo.IsMidroll,
            hasAds: streamInfo.IsShowingAd,
            liveTable: true,
            isStrippingAdSegments: inBreak && out.used.newBlank > 0,
            activeBackupPlayerType: streamInfo.ActiveBackupPlayerType,
            allBackupsAdLaden: !!streamInfo.AllBackupsAdLaden
        });
        return out.text;
    }
    // 39.5.0: one entry point for liveness, diagnostics and dispatch. A normal live poll
    // scans the markers once. 40.0.0: one engine, the table, for every live playlist.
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
        const parsed = tableParse(textStr);
        if (!parsed.ok) return textStr;
        const marked = parsed.hasAds || SimulatedAdsDepth > 0;
        // MATTEO12SA 40.0.0: one engine. Live segments without Twitch's numbers are numbered by tableParse (in line, or by
        // their MEDIA-SEQUENCE position; backups are then moved by date); one it cannot number is left out of the table,
        // never taken for an ad.
        if (parsed.sessionNumbers && !streamInfo.LoggedSessionNumbers) {
            streamInfo.LoggedSessionNumbers = true;
            vaftLog('Numérotation du direct absente : numéros pris dans la playlist, flux de secours recalés sur l\'heure', 'warn');
        }
        if (parsed.unnumberedLive && !streamInfo.LoggedUnnumbered) {
            streamInfo.LoggedUnnumbered = true;
            vaftLog('[AD DEBUG] Live segment without any number to give it — left out of the table, never blanked');
        }
        if (streamInfo.TableActive || marked) {
            streamInfo.TableActive = true;
            return serveLiveTable(url, textStr, realFetch, streamInfo, parsed);
        }
        tableObserve(url, parsed, streamInfo);
        // MATTEO12SA 40.0.24: a start without an ad says so. One with a known ad goes through the table and never gets here.
        // Only the first list with segments counts: one with a suspect segment says nothing, and neither do the next ones.
        if (!streamInfo.CheckedOpening && parsed.segments) {
            streamInfo.CheckedOpening = true;
            if (!parsed.hasAdSegment && !parsed.ended && parsed.firstLive) vaftLog('Aucun pré-roll détecté sur ' + streamInfo.ChannelName, 'ok');
        }
        // Keep the first requests for the player itself. A break can still request help immediately.
        streamInfo.firstMediaAt ??= Date.now();
        if (Date.now() - streamInfo.firstMediaAt >= 1800) keepBackupsReady(streamInfo, realFetch);
        reportUnmarkedAdSegments(textStr, streamInfo);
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
        const mobileSite = playerType === 'site-android' || playerType === 'site-ios';
        const withLogin = playerType === 'site-account';// MATTEO12SA 40.0.25, see tableBackupTypes
        const body = {
            operationName: 'PlaybackAccessToken',
            variables: {
                isLive: true,
                login: channelName,
                isVod: false,
                vodID: "",
                playerType: mobileSite || withLogin ? 'site' : playerType,
                // MATTEO12SA 38.5.0: mobile_feed belongs to the Android app, and is asked for as it.
                platform: mobileSite ? playerType.slice(5) : withLogin || playerType == 'autoplay' || playerType == 'mobile_feed' ? 'android' : 'web'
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
        if (withLogin || !BackupAsOwnViewer || Date.now() - (AnonymousRefusedAt[playerType] || 0) < 10 * 60 * 1000) return gqlRequest(body, false);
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
            if (!AccountBackup) return new Response('', { status: 403 });// MATTEO12SA 40.0.25: switched off, the login never serves a backup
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
    function gqlRequest(body, ownViewer, openingChannel) {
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
        // MATTEO12SA 40.0.25: 'embed' goes without a device ID, like the page's own request (see askWithoutOpeningAd). With one,
        // Twitch can open every backup session on an ad at the same time, and the picture waits for its end (22 Dec 2026).
        if (ownViewer && body.variables?.playerType === 'embed') delete headers['X-Device-Id'];
        return workerRequest({url:'https://gql.twitch.tv/gql', openingChannel, midroll:!!StreamInfos[openingChannel]?.IsMidroll,
            options:{method:'POST', body:JSON.stringify(body), headers, ...(openingChannel && {credentials:'omit',redirect:'error'})}});
    }
    function workerRequest(fetchRequest, ms = 15000) {
        return new Promise((resolve, reject) => {
            const requestId = Math.random().toString(36).substring(2, 15);
            fetchRequest.id = requestId;
            const timeoutId = setTimeout(() => {
                if (pendingFetchRequests.has(requestId)) {
                    pendingFetchRequests.delete(requestId);
                    reject(new Error('FetchRequest timed out'));
                }
            }, ms);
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
    // One local warning per slow search. A click alone could be a channel
    // profile, a replay or a navigation away, so require a matching live player.
    function watchOpeningDelay(worker, data) {
        const click = playerBufferState.openingClick;
        const path = data ? '/' + data.channel : click.path;
        if (data && (location.pathname.toLowerCase() !== path || !Number.isFinite(data.started))) return;
        const timed = click && click.path === path && (!data || (click.at <= data.started && data.started - click.at < 20000));
        if (timed && data) click.liveSources ??= new WeakSet();
        const start = timed ? click.at : data.started;
        const old = playerBufferState.openingWatch;
        if (old && old.start === start && old.path === path && old.click === click) {
            if (data && !old.done) {
                const same = old.worker === worker && old.data?.started === data.started;
                Object.assign(old, {worker, data:same ? {...old.data, ...data} : data});
            }
            return;
        }
        if (old) clearTimeout(old.timer);
        const watch = playerBufferState.openingWatch = {start, path, click, worker, data};
        watch.timer = setTimeout(() => {
            if (playerBufferState.openingWatch !== watch) return;
            // Release the worker even if no live playlist ever arrives.
            const {worker:source, data:pending} = watch;
            watch.worker = watch.data = null;
            watch.done = true;
            // Twitch pauses the previous video during a channel change. Only
            // input on the new player should silence its start-up diagnostic.
            if (location.pathname.toLowerCase() !== path || playerBufferState.openingClick !== click ||
                isPageHidden() || (playerBufferState.userPausedByInput && playerBufferState.lastUserInputAt >= start)) return;
            const {player, state} = getPlayerAndState() || {};
            if (!player?.core || (pending && player.core.worker !== source)) return;
            let reason;
            if (pending) {
                reason = !pending.exhausted ? 'pré-roll, recherche des secours en cours' :
                    'pré-roll, aucun secours utilisable au premier essai' +
                    (pending.mobileAd ? ', pub sur mobile_feed' : pending.adSeen ? ', pub sur un secours' : '');
                const status = new Map([['archive','aucune archive publique correspondante'],['access','accès refusé'],
                    ['format','format incompatible'],['segments','vidéo trop ancienne ou illisible'],['gap','coupure dans la vidéo'],
                    ['network','réponse indisponible'],['pending','recherche en cours'],['off','non disponible sur cette piste']]);
                if (status.has(pending.archive)) reason += ' · différé ' + status.get(pending.archive);
            } else {
                const playlist = player.core.state?.path;
                if (state?.props?.content?.type !== 'live' || typeof playlist !== 'string' ||
                    !playlist.split('?')[0].toLowerCase().endsWith(path + '.m3u8')) return;
                const video = player.getHTMLVideoElement?.();
                if (!video?.isConnected || video.ended || video.dataset?.tasAdHidden ||
                    (!video.error && (video.paused || video.readyState >= 2))) return;
                reason = video.error ? 'erreur vidéo ' + video.error.code : 'le lecteur manque de données vidéo';
            }
            vaftLog('Démarrage lent sur ' + path.slice(1) + ' · ' + (Date.now() - start) +
                (timed ? ' ms après le clic' : ' ms après détection du pré-roll') +
                ' · ' + reason + (timed && pending ? ' · pré-roll détecté à ' + (pending.started - start) + ' ms' : ''), 'warn');
        }, Math.max(0, 3000 - (Date.now() - start)));
    }
    // In Chromium a worker may attach MediaSource through srcObject, leaving
    // currentSrc empty. Track the handle itself, never a camera or a MediaStream.
    function openingMediaSource(video) {
        const source = video.srcObject;
        if (!source) return video.currentSrc;
        if ((typeof MediaSourceHandle === 'function' && source instanceof MediaSourceHandle) ||
            (typeof MediaSource === 'function' && source instanceof MediaSource)) return source;
    }
    // Twitch can leave its offline poster above a playing live video after a long pre-roll.
    // Only the background of that empty poster is affected. Never hide its parent, a gate
    // or a player control. Never pause, seek or change the volume or quality.
    function revealOpeningLive(video, owner, click) {
        const state = playerBufferState;
        if (!click || click !== state.openingClick || click.path !== location.pathname.toLowerCase() ||
            !click.liveSources?.has(owner.core?.worker) || state.lastUserInputAt >= click.at ||
            state.userPausedByInput || state.userPauseIntent || isPageHidden() || !video.isConnected ||
            video.paused || video.ended || video.error || video.seeking || video.readyState < 3 ||
            !openingMediaSource(video) || !(video.currentTime > 0) || video.dataset?.tasAdHidden) return;
        const root = video.closest?.('.video-player__container');
        const poster = root?.querySelector('.video-player__overlay > div:empty[style*="channel_offline_image"]:not([role])');
        if (!poster || poster.hasAttribute('data-tas-live-poster') ||
            !/^url\("https:\/\/static-cdn\.jtvnw\.net\/jtv_user_pictures\/[^/?#"]*channel_offline_image[^/?#"]*\.(?:png|jpe?g|webp)"\)$/i.test(poster.style.backgroundImage)) return;
        const info = getPlayerAndState();
        if (info?.player !== owner || info.state?.props?.content?.type !== 'live' ||
            owner.getHTMLVideoElement?.() !== video || owner.getState?.() !== 'Playing' ||
            root.querySelector('[data-a-target="content-overlay-gate"],[data-test-selector="content-overlay-gate"],[data-a-target="video-ad-label"],[data-a-target="video-ad-countdown"]')) return;
        const rect = video.getBoundingClientRect();
        if (rect.width < 240 || rect.height < 140 || poster.offsetWidth < rect.width - 1 || poster.offsetHeight < rect.height - 1) return;
        const stack = document.elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        const pos = stack.indexOf(poster);
        if (pos < 0 || pos >= stack.indexOf(video)) return;
        const style = document.createElement('style');
        style.textContent = '.video-player__overlay > div[data-tas-live-poster]:empty:not([role])[style*="channel_offline_image"]{background:transparent!important}';
        const src = openingMediaSource(video), image = poster.style.backgroundImage, worker = owner.core.worker;
        const events = ['pause', 'ended', 'emptied', 'error', 'loadstart', 'timeupdate'];
        let pendingPause;
        const restore = event => {
            // IVS briefly pauses during a refill and again when it switches to HD.
            // Let the same playing video keep the style across those pauses.
            if (event.type === 'pause' && !state.userPausedByInput && state.lastUserInputAt < click.at &&
                !video.ended && !video.error) {
                if (!video.paused || pendingPause) return;
                pendingPause = setTimeout(() => {
                    pendingPause = null;
                    restore({type:video.paused ? 'stopped' : 'timeupdate'});
                }, 1500);
                return;
            }
            if (event.type === 'timeupdate' && root.contains(poster) && root.contains(video) && poster.style.backgroundImage === image &&
                openingMediaSource(video) === src && owner.core?.worker === worker && state.openingClick === click &&
                location.pathname.toLowerCase() === click.path) return;
            clearTimeout(pendingPause);
            for (const name of events) video.removeEventListener(name, restore);
            poster.removeAttribute('data-tas-live-poster');
            style.remove();
        };
        root.append(style);
        poster.setAttribute('data-tas-live-poster', '');
        for (const name of events) video.addEventListener(name, restore);
        vaftLog('Affichage du direct sous une affiche hors ligne restée sur le lecteur', 'info');
        return true;
    }
    // An empty pre-roll can leave IVS in Ended. Its first playable segment
    // starts, runs dry, then IVS pauses even as the next segment arrives.
    function watchOpeningRefill(video, owner, click, worker) {
        const state = playerBufferState;
        let waiting, paused;
        const eligible = () => click === state.openingClick && click.liveSources?.has(worker) &&
            click.path === location.pathname.toLowerCase() && state.lastUserInputAt < click.at &&
            !state.userPausedByInput && !isPageHidden() && !document.pictureInPictureElement &&
            video.isConnected && !video.ended && !video.error && !video.seeking && !video.dataset?.tasAdHidden &&
            owner.core?.worker === worker && owner.getHTMLVideoElement?.() === video;
        const stop = () => {
            clearTimeout(timer);
            for (const name of events) video.removeEventListener(name, handle);
        };
        const handle = e => {
            if (e.type === 'waiting' && !waiting && eligible() && !video.paused && openingMediaSource(video) &&
                !state.userPauseIntent && video.currentTime > 0 && video.currentTime < 4 && video.readyState < 3 &&
                owner.getState?.() === 'Playing') {
                waiting = {at:Date.now(), src:openingMediaSource(video), time:video.currentTime};
                return;
            }
            if (waiting && !paused && e.type === 'pause' && Date.now() - waiting.at < 150 && eligible() &&
                video.readyState < 3 && owner.getState?.() === 'Ended') {
                paused = true;
                return;
            }
            if (!waiting && e.type === 'canplay') return;
            stop();
            if (!paused || e.type !== 'canplay' || !eligible() || openingMediaSource(video) !== waiting.src ||
                !video.paused || video.readyState < 3 || Math.abs(video.currentTime - waiting.time) > 0.1 ||
                owner.getState?.() !== 'Ended' || owner.isPaused?.() !== true || click.refilled ||
                Date.now() - waiting.at > 4000) return;
            const info = getPlayerAndState();
            if (info?.player !== owner || info.state?.props?.content?.type !== 'live' ||
                document.querySelector('[data-a-target="content-overlay-gate"],[data-test-selector="content-overlay-gate"],[data-a-target="video-ad-label"],[data-a-target="video-ad-countdown"]')) return;
            const sink = owner.core.mediaSinkManager?.sink, monitor = sink?.playbackMonitor;
            if (sink?.video !== video || monitor?.video !== video || monitor?.paused !== true ||
                typeof monitor.play !== 'function' || typeof owner.play !== 'function') return;
            click.refilled = true;
            try {
                owner.play()?.catch?.(() => {});
                if (eligible() && video.paused && monitor.paused && owner.core.mediaSinkManager?.sink === sink &&
                    sink.playbackMonitor === monitor && monitor.video === video && openingMediaSource(video) === waiting.src)
                    monitor.play()?.catch?.(() => {});
            } catch { return; }
            vaftLog('Reprise demandée après le retour des données vidéo', 'info');
        };
        const events = ['waiting', 'pause', 'canplay', 'ended', 'emptied', 'error'];
        const timer = setTimeout(stop, 9000);
        for (const name of events) video.addEventListener(name, handle);
    }
    // Measure visible motion after a real opening segment was selected. A
    // playlist, a still frame and a previous channel's player are not proof.
    // Only keep the last local link click. No URLs, images or events are sent.
    function observeOpeningVideo(worker, data) {
        const path = location.pathname;
        if (path.toLowerCase() !== '/' + data.channel || !Number.isFinite(data.started) ||
            !(data.selected >= data.started) || isPageHidden()) return;
        const click = playerBufferState.openingClick;
        const timed = click && click.path === path.toLowerCase() && click.at <= data.started &&
            data.started - click.at < 20000;
        const start = timed ? click.at : data.started;
        const origin = timed ? 'après le clic' : 'après détection du pré-roll';
        const owner = getPlayerAndState()?.player;
        if (owner?.core?.worker !== worker) return;
        // A pre-roll can be announced before the banner. Only the worker that
        // selected live video for this click can start it early. Exclude archives.
        if (timed && worker) click.liveSources = new WeakSet(data.delayed ? [] : [worker]);
        const watch = playerBufferState.openingWatch;
        if (watch?.start === start && watch.path === path.toLowerCase() && watch.click === click) {
            clearTimeout(watch.timer);
            playerBufferState.openingWatch = null;
        }
        const video = owner.getHTMLVideoElement?.();
        if (!video?.requestVideoFrameCallback || !video.isConnected) return;
        const current = () => location.pathname === path && video.isConnected && !isPageHidden() &&
            owner.core?.worker === worker && owner.getHTMLVideoElement?.() === video &&
            !video.ended && !video.dataset?.tasAdHidden &&
            playerBufferState.openingClick === click;
        let id, first, previous, warning, droppedAtStart, stopped = false;
        let checkPoster = timed && !data.delayed;
        if (checkPoster && data.selected - data.started >= 7000 && video.addEventListener) watchOpeningRefill(video, owner, click, worker);
        let retryPoster = 0;
        const warn = (allowGrace, sample = null) => {
            if (!stopped && current() && !(playerBufferState.userPausedByInput && playerBufferState.lastUserInputAt >= start)) {
                // Edge may present an entire second of frames between callbacks.
                // Allow one more callback only while the media clock advances.
                const anchor = sample || previous;
                if (allowGrace && previous && !video.error && !video.paused && !video.seeking && video.readyState >= 3 &&
                    Date.now() - anchor.at <= 1250) {
                    if (video.currentTime > anchor.time + 0.05) {
                        warning = setTimeout(() => warn(false), sample ? 1130 : 1250);
                        return;
                    }
                    // A frame presented just before this alarm has not had time to advance.
                    if (!sample && Date.now() - anchor.at < 120) {
                        warning = setTimeout(() => warn(true, anchor), 120);
                        return;
                    }
                }
                const reason = video.error ? 'erreur vidéo ' + video.error.code : video.readyState < 2 ?
                    'données vidéo insuffisantes' : video.paused ? 'lecteur en pause' :
                    previous ? 'images irrégulières ou figées' : 'aucune image confirmée';
                vaftLog('Démarrage lent sur ' + data.channel + ' · ' + (Date.now() - start) + ' ms ' + origin +
                    ' · flux trouvé à ' + (data.selected - start) + ' ms, mouvement non confirmé · ' + reason, 'warn');
            }
        };
        warning = setTimeout(() => warn(true), Math.max(2500, 3800 - (Date.now() - start)));
        const timeout = setTimeout(() => {
            stopped = true;
            video.cancelVideoFrameCallback?.(id);
        }, 30000);
        const frame = (_, f) => {
            if (stopped || !current()) { clearTimeout(warning); clearTimeout(timeout); return; }
            const at = Math.round(performance.timeOrigin + f.presentationTime);
            if (!video.paused && !video.seeking && f.height >= 140 && at >= data.selected) {
                // Edge may skip callbacks while presenting the whole interval. Require both
                // new frames and matching media time before bridging a sparse sample.
                const gap = previous && at - previous.at;
                const advance = previous && (f.mediaTime - previous.time) * 1000;
                // MATTEO12SA 40.0.21: Edge can submit frames to the compositor
                // while discarding almost all of them. Check the same media load.
                let quality;
                try { quality = video.getVideoPlaybackQuality?.(); } catch {}
                const shown = quality?.totalVideoFrames - quality?.droppedVideoFrames;
                const measured = Number.isFinite(shown) && shown >= 0;
                const delta = shown - previous?.shown;
                const src = openingMediaSource(video);
                const reset = (previous && src !== previous.src) || (measured &&
                    (quality.droppedVideoFrames < previous?.lost || quality.totalVideoFrames < previous?.total));
                if (!previous || reset || droppedAtStart == null) droppedAtStart = quality?.droppedVideoFrames;
                let uncovered = false;
                if (checkPoster && at >= retryPoster && measured && !reset && advance > 0 && quality.droppedVideoFrames - droppedAtStart >= 3 &&
                    video.readyState >= 3 && video.currentTime > 0) {
                    try { uncovered = revealOpeningLive(video, owner, click); } catch {}
                    checkPoster = !uncovered && !retryPoster;
                    retryPoster = at + 300;
                }
                // A late drop can reduce the net count by one without a reset.
                const stalled = gap <= 350 && Number.isFinite(delta) && at - previous.progress > 350;
                const continuous = gap > 350 && gap <= 1250 && Math.abs(advance - gap) <= 100 &&
                    f.presentedFrames - previous.frames >= gap / 50 && (!Number.isFinite(delta) || delta >= gap / 50);
                const restart = !previous || reset || uncovered || stalled || advance <= 0 ||
                    (!continuous && (gap > 350 || advance > 500));
                const confirmed = !restart && at - first.at >= 650 && f.mediaTime - first.time >= 0.3 &&
                    (!measured || !Number.isFinite(first.shown) || shown - first.shown >= 3);
                // Reading clientWidth can force layout during navigation. Check both ends of a sample.
                if ((restart || confirmed) && !(video.clientWidth >= 240)) {
                    previous = null;
                } else if (confirmed) {
                    clearTimeout(warning);
                    clearTimeout(timeout);
                    const slow = first.at - start >= 3000;
                    const lost = quality?.droppedVideoFrames - droppedAtStart;
                    vaftLog((slow ? 'Démarrage lent · ' : '') + 'Vidéo en mouvement sur ' + data.channel + ' en ' + first.height + 'p, ' +
                        (first.at - start) + ' ms ' + origin + ' (flux trouvé à ' + (data.selected - start) + ' ms)' +
                        (data.delayed ? ' · léger différé' : '') +
                        (timed && click.playAt ? ' · lecture demandée au lecteur à ' + (click.playAt - start) + ' ms' : '') +
                        (slow && Number.isInteger(data.ads) ? ' · segments Twitch ' + data.ads + ' pub, ' + data.native +
                            ' direct · secours fourni ' + data.backup : '') +
                        (slow && data.backup && data.height ? ' · secours initial ' + data.height + 'p ' + data.codec : '') +
                        (slow ? ' · du flux à l’image ' + (first.at - data.selected) + ' ms' : '') +
                        (lost >= 10 ? ' · ' + lost + ' images perdues depuis la première image' : ''), slow ? 'warn' : 'ok');
                    return;
                } else {
                    if (restart) first = {at, time:f.mediaTime, height:f.height, shown};
                    previous = {at, time:f.mediaTime, frames:f.presentedFrames, shown, src,
                        progress:!previous || reset || uncovered || !measured || delta > 0 ? at : previous.progress,
                        total:quality?.totalVideoFrames, lost:quality?.droppedVideoFrames};
                }
            } else previous = null;
            id = video.requestVideoFrameCallback(frame);
        };
        id = video.requestVideoFrameCallback(frame);
    }
    // The small player, the detached one and the moderator view play a channel whose name is not the page's address.
    function playsChannel(owner, channel) {
        // Going back in a live plays its recording, in the same player and on the same page: that place is the viewer's.
        if (getPlayerAndState()?.state?.props?.content?.type === 'vod') return false;
        return location.pathname.toLowerCase() === '/' + channel ||
            !!owner.core?.state?.path?.split('?')[0].toLowerCase().endsWith('/' + channel + '.m3u8');
    }
    // MATTEO12SA 40.0.25: every backup of a mid-roll carries an ad and Twitch's recording of the live is a few seconds late. The
    // player still holds the last seconds it played: it goes back in them, never further than what is downloaded.
    function rewindForArchive(worker, {channel, seconds}) {
        const owner = getPlayerAndState()?.player;
        if (owner?.core?.worker !== worker || !playsChannel(owner, channel) || !(seconds > 0 && seconds < 40)) return;
        const video = owner.getHTMLVideoElement?.();
        // Twitch's player pauses the video itself when it runs dry: only its own state tells a pause by the viewer.
        if (!video?.isConnected || owner.isPaused?.() || video.ended || video.seeking) return;
        followArchiveReturn.run = null;// a return to the live still waiting would skip what it goes back to
        const now = video.currentTime;
        for (let i = 0; i < video.buffered.length; i++) {
            const start = video.buffered.start(i), end = video.buffered.end(i);
            if (start > now || end < now) continue;
            const target = Math.max(start + 0.5, end - seconds);
            if (now - target < 1) return;
            try { video.currentTime = target; } catch { return; }
            vaftLog('Tous les secours ont une pub : retour de ' + (now - target).toFixed(1).replace('.', ',') + ' s en arrière en attendant le différé', 'info');
            return;
        }
    }
    // At the transition the old time range can still hold up to a full
    // archive segment. Wait for a growing buffer before touching the playhead.
    // MATTEO12SA 40.0.25: after a mid-roll also in a hidden tab, where the script itself took the player back.
    function followArchiveReturn(worker, channel, midroll = false) {
        const owner = getPlayerAndState()?.player;
        const here = () => midroll ? playsChannel(owner, channel) : location.pathname.toLowerCase() === '/' + channel;
        if (owner?.core?.worker !== worker || !here()) return;
        const video = owner.getHTMLVideoElement?.();
        const click = playerBufferState.openingClick, start = Date.now();
        // Twitch's player pauses the video itself when it runs dry: after a mid-roll only its own state tells the viewer's pause.
        const stopped = () => !video.isConnected || video.ended || (midroll ? !!owner.isPaused?.() : video.paused);
        if (!video || stopped()) return;
        const end = () => video.buffered.length ? video.buffered.end(video.buffered.length - 1) : 0;
        const previous = end();
        // Twitch's player downloads nothing while it holds more than about 15 s: after a mid-roll the live can come 20 s later.
        const limit = midroll ? 25000 : 6000, run = followArchiveReturn.run = {worker:midroll ? worker : null};
        const check = () => {
            if (run !== followArchiveReturn.run) return;
            followArchiveReturn.run = null;
            // After a mid-roll the volume or a click on the player does not cancel the return: only a pause does.
            if (!here() || click !== playerBufferState.openingClick ||
                getPlayerAndState()?.player !== owner || owner.core?.worker !== worker ||
                owner.getHTMLVideoElement?.() !== video || stopped() || playerBufferState.userPausedByInput ||
                (!midroll && (isPageHidden() || playerBufferState.lastUserInputAt > start))) return;
            const edge = end();
            // Ad and archive timestamps can leave a hole right as the old
            // buffer runs out. Waiting for readyState 3 then waits forever.
            if (!video.seeking && video.readyState < 3 && edge > previous + 0.5 && jumpPastHole(owner, true)) return;
            if (!video.seeking && !video.paused && video.readyState >= 3 && edge > previous + 0.5) {
                const keep = owner.isLiveLowLatency?.() === false ? 3.6 : 1.5;
                if (edge - video.currentTime > (midroll ? keep + 2 : 7) && video.buffered.start(video.buffered.length - 1) <= edge - keep) {
                    try { video.currentTime = edge - keep; } catch {}
                    return;
                }
                if (video.currentTime > previous + 0.3) return;
            }
            if (Date.now() - start < limit) {
                followArchiveReturn.run = run;
                setTimeout(check, 250);
            } else if (run.check) doTwitchPlayerTask('post-ad', run.check);
        };
        setTimeout(check, 250);
    }
    // Twitch's onVideoPlay pauses a direct video.play() and asks its core to
    // start again. Use its own synchronous monitor after canplay, so a queued
    // sink update cannot start playback after a pause or channel change.
    function startReadyLive(video, click, recheck = false) {
        try {
            if (!click || click !== playerBufferState.openingClick || click.playAt || Date.now() - click.at > 7000 ||
                location.pathname.toLowerCase() !== click.path || isPageHidden() ||
                playerBufferState.lastUserInputAt >= click.at || playerBufferState.userPausedByInput ||
                !video?.isConnected || !video.paused || video.currentTime !== 0 || video.ended || video.error ||
                video.seeking || video.played?.length !== 0 || video.dataset?.tasAdHidden ||
                !(video.readyState >= 3 && video.videoWidth > 0 && video.clientWidth >= 240)) return;
            const buffer = video.buffered;
            if (!buffer?.length || buffer.start(0) > 0.25) return;
            const available = buffer.end(0) - buffer.start(0);
            if (!(available >= 0.1)) return;
            const thin = !click.liveSources && available < 0.9;
            if (thin && recheck) return true; // No player lookup until we can actually start.
            const {player,state} = getPlayerAndState() || {};
            const core = player?.core, sink = core?.mediaSinkManager?.sink;
            const monitor = sink?.playbackMonitor;
            if (state?.props?.content?.type !== 'live' || player?.isPaused?.() !== false ||
                player.getState?.() !== 'Buffering' || core?.isLoaded !== true || core.paused !== false ||
                player.getHTMLVideoElement?.() !== video || !core.state?.path?.split('?')[0].toLowerCase().endsWith(click.path + '.m3u8') ||
                ((playerBufferState.inAdBreak || click.liveSources) && !click.liveSources?.has(core.worker)) ||
                sink?.video !== video || monitor?.video !== video || monitor.paused !== true || typeof monitor.play !== 'function' ||
                document.querySelector('[data-a-target="video-ad-label"],[data-a-target="video-ad-countdown"]')) return;
            // canplay can fire after just one short part. Leave Twitch free to
            // start on its own. Only a verified live pre-roll bypasses this floor.
            // MATTEO12SA 40.0.24: a video fed outside the page has no currentSrc, only its handle (found by Astra).
            const source = thin || recheck ? openingMediaSource(video) : null;
            if (recheck) {
                const pending = click.refill?.get(video);
                if (!pending || pending.src !== source || pending.worker !== core.worker) return;
            }
            if (thin) {
                if (!source || !core.worker) return;
                click.refill ??= new WeakMap();
                const old = click.refill.get(video);
                if (old?.src === source && old.worker === core.worker) return;
                const pending = {src:source, worker:core.worker};
                click.refill.set(video, pending);
                // One short burst between regular checks. Never wait here or take over native playback.
                let left = 12;
                const check = () => {
                    if (click.refill?.get(video) !== pending || openingMediaSource(video) !== pending.src) return;
                    if (startReadyLive(video, click, true) && --left > 0) setTimeout(check, 100);
                };
                setTimeout(check, 100);
                return;
            }
            click.refill = null;
            click.playAt = Date.now();
            monitor.play()?.catch?.(() => {});
        } catch {}
    }
    // MATTEO12SA 40.1.0: the engine gave a complete segment first (wholeStart), so the picture starts a second or so further from
    // live than usual. Once, skip to the next segment, `length` seconds later, as soon as one second of it is there: that is when
    // and where Twitch's player would have started. A segment opens with a complete picture, so the video does not pause; a skip
    // to any other place stopped it for 0.2 s (measured 2 January 2027). Not in the first 0.15 s: the player is still starting.
    function skipToLiveStart(worker, length) {
        const stop = () => {
            clearTimeout(timer);
            document.removeEventListener('playing', started, true);
        };
        skipToLiveStart.stop?.();// one skip for one start
        skipToLiveStart.stop = stop;
        const started = e => {
            const video = e.target;
            if (!(video?.clientWidth >= 240) || video.dataset?.tasAdHidden) return;
            const player = getPlayerAndState()?.player;
            if (player?.core?.worker !== worker || player.getHTMLVideoElement?.() !== video) return;
            stop();
            if (player.isLiveLowLatency?.() === false) return;// it keeps more video ahead
            const from = video.currentTime;
            let tries = 30;
            const skip = () => {
                const now = video.currentTime, ranges = video.buffered;
                if (!video.isConnected || video.paused || video.ended || ranges?.length !== 1 || now < from || now > from + 1.5) return;
                const next = ranges.start(0) + length + 0.08;// inside its first pictures: no older one to decode
                if (!video.seeking && ranges.end(0) - next >= 1) video.currentTime = next;
                else if (--tries > 0) setTimeout(skip, 40);
            };
            setTimeout(skip, 150);
        };
        const timer = setTimeout(stop, 8000);
        document.addEventListener('playing', started, true);
    }
    // MATTEO12SA 40.0.21: after an AVC reload Twitch can replace the first buffered
    // video while its clock is already running. Edge then waits for a new keyframe.
    // Re-seek the current position once, only on a confirmed live opening with
    // buffered data and a frozen total counter. Drops alone are not this failure.
    function recoverOpeningDecoder(video, click) {
        const state = playerBufferState, reload = click?.avcReload;
        if (!reload || reload !== state.reloadId || !click.liveSources || !video?.getVideoPlaybackQuality ||
            !video.videoWidth || video.currentTime > 0.45 ||
            Date.now() < click.at || Date.now() - click.at > 7000) return;
        const src = openingMediaSource(video);
        if (!src) return;
        const current = () => state.openingClick === click && state.reloadId === reload &&
            location.pathname.toLowerCase() === click.path && !(state.lastUserInputAt >= click.at) &&
            !state.userPausedByInput && !state.userPauseIntent && !isPageHidden() && video.isConnected &&
            openingMediaSource(video) === src && !video.paused && !video.seeking && !video.ended && !video.error &&
            !video.dataset?.tasAdHidden && video.readyState >= 3;
        const owner = () => {
            try {
                const info = getPlayerAndState(), player = info?.player;
                return info?.state?.props?.content?.type === 'live' && click.liveSources.has(player?.core?.worker) &&
                    player?.getHTMLVideoElement?.() === video;
            } catch { return false; }
        };
        if (!current() || !owner()) return;
        click.avcReload = 0;
        const started = Date.now();
        const sample = (total, time, remaining) => {
            try {
                const age = Date.now() - started;
                if (!current() || age < 0 || age > 1500) return;
                const count = video.getVideoPlaybackQuality()?.totalVideoFrames;
                const pos = video.currentTime;
                if (!Number.isSafeInteger(count) || !(count > 0 && pos > 0 && pos < 1.5)) return;
                // A late replacement can leave queued frames through the second
                // sample. Only an advancing clock and counter extend the check.
                if (remaining && (total == null || (count > total && pos - time >= 0.25))) {
                    const delay = remaining === 1 ? 300 : 360;
                    if (age + delay <= 1500) setTimeout(() => sample(count, pos, remaining - 1), delay);
                    return;
                }
                if (count !== total || pos - time < 0.25 || !owner() || video.clientWidth < 240) return;
                const covers = (ranges, margin) => ranges?.length === 1 && ranges.start(0) <= pos &&
                    ranges.end(0) >= pos + margin;
                if (!covers(video.buffered, 0.5) || !covers(video.seekable, 0)) return;
                video.currentTime = pos;
                vaftLog('Reprise à la même position après passage en AVC · compteur vidéo figé malgré la réserve', 'warn');
            } catch {}
        };
        // The decoder can finish its queued frames during the first 400 ms.
        setTimeout(() => sample(null, 0, 3), 440);
    }
    function trackUserInput() {
        document.addEventListener('canplay', e => startReadyLive(e.target, playerBufferState.openingClick), true);
        document.addEventListener('playing', e => recoverOpeningDecoder(e.target, playerBufferState.openingClick), true);
        document.addEventListener('click', e => {
            if (!e.isTrusted || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
            const link = e.target?.closest?.('a[href]');
            if (link?.origin === location.origin && /^\/\w{1,25}$/.test(link.pathname) && (!link.target || link.target === '_self')) {
                playerBufferState.openingClick = {path:link.pathname.toLowerCase(), at:Date.now()};
                // Start the public master on the actual click. No speculative
                // playback, no requests on hover, no video until a break.
                const click = playerBufferState.openingClick;
                if (typeof GM_xmlhttpRequest === 'function' && BackupAsOwnViewer &&
                    BackupPlayerTypes[0] === 'mobile_feed' && WarmBackupTypes?.includes('mobile_feed') &&
                    (link.closest?.('[data-a-target="side-nav-bar"],[data-a-target="side-nav-card"],[data-a-target="preview-card-image-link"],[data-a-target="search-result-live-channel"],[data-test-selector="search-result-live-channel"]') ||
                        // The search tray also lists offline channels. Only live suggestions carry a viewer count.
                        (!link.search && link.matches?.('[data-a-target="nav-search-tray"] a[data-tray-item="true"]') &&
                            /\p{Decimal_Number}/u.test(link.querySelector?.('[data-a-target="nav-search-item"] span[aria-label]')?.getAttribute('aria-label') || '')))) {
                    click.master = managerMobile(click, {mobile:click.path.slice(1)}, true);
                    setTimeout(() => { delete click.master; managedSessions.delete(click); }, 8000);
                }
                watchOpeningDelay();
            }
        }, true);
        const inPlayer = (el) => !!el && typeof el.closest === 'function' && !!el.closest('.video-player, [data-a-target="video-player"]');
        const isTextField = (el) => !!el && (el.isContentEditable === true || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || ''));
        // MATTEO12SA 39.7.0: the kind of the last input too. The wheel is input on the player, but never mutes by itself
        // (see volumechange).
        const mark = kind => {
            if (kind !== 'wheel') playerBufferState.autoBreakPause = null;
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
                // A reload can change the video. Check ownership once per event and
                // remember the volume across replacements, even without recent input.
                if (!(target instanceof HTMLVideoElement) || target.isConnected === false || target !== getOwnPlayerVideo()) return;
                const previousVolume = playerBufferState.ownVolume;
                playerBufferState.ownVolume = target.volume;
                // MATTEO12SA 39.7.0: within 1 s of the script's own mute or unmute, only that state is the script's. The
                // other one, right after the viewer's input, is the viewer's (a mute just after the script's unmute).
                if ((now - playerBufferState.lastOwnVolumeChangeAt < 1000 && target?.muted === playerBufferState.lastOwnMuted) ||
                    now - playerBufferState.lastUserInputAt > UserInputWindowMs) return;
                if (playerBufferState.userMuteIntent === target.muted) return;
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
            // MATTEO12SA 40.0.24: a video Twitch's player cannot decode (3000) or accept (4000) may come from feeding it outside
            // the page, on a VOD too. The page is then reloaded once, with the video back in the page.
            const error = findPlayerErrorCode();
            const outside = VideoOutsidePage && outsidePageWorkers.has(player?.core?.worker) && (error === '3000' || error === '4000');
            const code = isLive || outside ? error : null;
            const empty = isLive && !!video && video.isConnected && !video.ended && video.readyState === 0 && video.buffered.length === 0;
            const sinceReload = playerBufferState.lastReloadAt ? now - playerBufferState.lastReloadAt : Infinity;
            const afterOurReload = sinceReload <= 60000 && playerBufferState.lastReloadPath === location.pathname;
            // With the background-quality guard switched off, Twitch itself keeps a restarted player idle in a hidden tab.
            const idleByTwitch = isPageHidden() && !pageReportedVisible;
            // A video the user paused can also hold no data: it is left alone (the error screen is acted on either way).
            const dead = (code && (afterOurReload || playerBufferState.inAdBreak || outside)) || (empty && afterOurReload && !idleByTwitch && !playerBufferState.userPausedByInput);
            if (!dead || document.pictureInPictureElement) {
                deadPlayerState.since = 0;
                return;
            }
            if (!deadPlayerState.since) deadPlayerState.since = now;
            const deadFor = now - deadPlayerState.since;
            if (code ? deadFor < 2000 : (deadFor < 8000 || sinceReload < 15000)) return;
            if (skipRepairOffline()) return;// MATTEO12SA 38.2.0: kept for when the network is back
            if (outside && keepVideoInPage(player.core.worker)) {
                location.reload();
                return;
            }
            const recoveries = deadPlayerState.recoveries;
            while (recoveries.length > 0 && now - recoveries[0] > 600000) recoveries.shift();
            if (recoveries.length > 0 && now - recoveries[recoveries.length - 1] < 15000) return;
            const what = code ? 'erreur ' + code : 'lecteur vide';
            if (recoveries.length >= 2) {
                if (now - deadPlayerState.gaveUpAt >= 600000) {
                    deadPlayerState.gaveUpAt = now;
                    keepVideoInPage(player?.core?.worker);// MATTEO12SA 40.0.24: the F5 asked below starts without the mode
                    vaftLog('Le lecteur ne repart toujours pas (' + what + ') : recharge la page (F5)', 'warn');
                }
                return;
            }
            recoveries.push(now);
            deadPlayerState.since = 0;
            vaftLog('[AD DEBUG] Dead player (' + what + ', readyState=' + (video ? video.readyState : '?') + ', last reload ' + (sinceReload / 1000).toFixed(1) + 's ago, ad break: ' + (playerBufferState.inAdBreak ? 'yes' : 'no') + ') — replacing it [' + recoveries.length + '/2 in 10 min]');
            vaftLog('Le lecteur est bloqué (' + what + ') : rechargement automatique', 'warn');
            doTwitchPlayerTask('error-recovery');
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
            doTwitchPlayerTask('worker-recovery');
        } catch (err) {
            vaftLog('[AD DEBUG] Unhooked-worker check failed: ' + err.message);
        }
    }
    // Poll the player state to detect and fix buffering caused by ad stream switching
    // MATTEO12SA 40.0.0: give Auto an initial estimate before it chooses its first variant. No quality
    // is pinned, and the player keeps its complete ladder for manual selection and bandwidth adaptation.
    const primedLivePlayers = new WeakSet();
    function hasSavedQuality() {
        try {
            return (JSON.parse(localStorage.getItem('video-quality'))?.default || 'auto') !== 'auto';
        } catch {
            return true;
        }
    }
    function primeLiveQuality(attempt = 0, worker) {
        try {
            if (navigator.connection?.saveData || /^(slow-)?2g$/.test(navigator.connection?.effectiveType)) return;
            // Claude, 14 Dec 2026: the browser's own estimate of the line (Mbit/s, capped at 10) bounds the first guess. A
            // slow line keeps Twitch's cautious start rather than waiting for a first 720p segment (a frozen start).
            const downlink = Number(navigator.connection?.downlink);
            const bitrate = downlink > 0 ? Math.min(4500000, Math.round(downlink * 700000)) : 4500000;
            if (bitrate < 1500000) return;
            const { player, state } = getPlayerAndState() || {};
            if (worker && player?.core?.worker !== worker) return;
            const type = state?.props?.content?.type;
            if (!player || !type) {
                if (!worker && attempt < 5) primeLiveQuality.timer = setTimeout(() => primeLiveQuality(attempt + 1), 100);
                return;
            }
            if (type !== 'live' || primedLivePlayers.has(player) || player.isAutoQualityMode?.() !== true ||
                typeof player.setAutoInitialBitrate !== 'function' || player.getQuality?.()?.group) return;
            if (hasSavedQuality()) return;
            primedLivePlayers.add(player);
            player.setAutoInitialBitrate(bitrate);
            vaftLog('[AD DEBUG] Auto initial bitrate ' + bitrate + ' set for live playback');
        } catch {}
    }
    // 40.0.3: only the same break, worker, page and actual reload. The ordinary
    // end-of-break banner update still runs and clears this guard for the next break.
    function alreadyRestartedBreak(state, worker) {
        const restart = state.silentRestart;
        return !!restart && state.inAdBreak && restart.worker === worker && restart.id === state.reloadId &&
            state.lastReloadPath === location.pathname && Date.now() - state.lastReloadAt < 15000;
    }
    // 40.0.2: a decoder waiting on blanks may stop polling. Then neither the
    // worker's end-of-break event nor the ordinary out-of-break monitor can fire.
    function recoverSilentBreak(player, gap) {
        const state = playerBufferState, watch = state.silentBreak;
        const now = Date.now();
        if (!watch || !state.inAdBreak || watch.path !== location.pathname || player.core?.worker !== watch.worker ||
            (!state.hasHadData && !watch.opening) || !gap.video.isConnected || isPageHidden() || document.pictureInPictureElement ||
            now - gap.since < 6000 || now - watch.seen < 6000 || now - state.lastReloadAt < 15000 ||
            now - (state.lastSilentRecovery || 0) < 120000) return;
        if (watch.gap !== gap) {
            watch.gap = gap;
            watch.live = false;
            watch.id = 0;
            watch.started = now;
        }
        // A fresh ad response renews the wait. An unresponsive worker gets one
        // bounded recovery too, after 30 s without either a poll or an ad response.
        // A player waiting for its first frame may stop requesting playlists.
        // Only confirmed live video can restart that opening, never elapsed time.
        if (watch.live || (!watch.opening && now - Math.max(watch.seen, watch.started) >= 30000)) {
            state.silentBreak = null;
            state.lastSilentRecovery = now;
            const previousId = state.reloadId;
            doTwitchPlayerTask(gap.autoPaused ? 'error-recovery' : 'early', {reason:
                watch.live ? 'direct disponible, lecteur bloqué après la pub' : 'lecteur sans réponse pendant la pub'});
            if (state.reloadId !== previousId) state.silentRestart = { worker: watch.worker, id: state.reloadId };
        } else if (!watch.id || now - watch.id >= 4000) {
            watch.id = now;
            try { watch.worker.postMessage({ key: 'CheckSilentBreak', id: now }); } catch {}
        }
    }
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
                // Reuse the regular player check. No extra timer or queued play.
                const opening = playerBufferState.openingClick;
                if (opening?.refill) {
                    if (Date.now() - opening.at > 7000) opening.refill = null;
                    else if (opening.refill.has(video)) {
                        if (video.paused) startReadyLive(video, opening, true);
                        else opening.refill = null;
                    }
                }
                // MATTEO12SA 40.0.0: the player has had data, noted on every tick: the loading-circle check of a break needs
                // it, and the table may start stripping a break only after a first round of backups, the player already
                // stalled by then.
                if (video && video.readyState >= 3) playerBufferState.hasHadData = true;
                // MATTEO12SA A35: remember a stalled live video even while the next range is still downloading.
                // Keep watching that same stall briefly across the end of the break, never a new video.
                const gap = playerBufferState.adGap;
                const table = playerBufferState.tableBreak;
                const continuing = table && gap && gap.video === video && Date.now() - playerBufferState.lastBackupSwitchAt < 6000;
                // IVS can pause its video while waiting for the next stream. Only a
                // pause that started inside this break without viewer input qualifies.
                const autoPaused = table && video?.paused && playerBufferState.autoBreakPause === video &&
                    !playerBufferState.userPausedByInput && playerBufferState.inAdBreak;
                if ((playerBufferState.inAdBreak || continuing) && playerAndState.state.props?.content?.type === 'live' &&
                    video && !video.ended && !video.seeking && !isOfflineNow() && (table || video.buffered.length > 1) &&
                    (autoPaused || (video.readyState < 3 && !video.paused && !playerBufferState.userPauseIntent))) {
                    if (!gap || gap.video !== video || gap.time !== video.currentTime || gap.autoPaused !== autoPaused) {
                        playerBufferState.adGap = { video, time: video.currentTime, since: Date.now(), autoPaused };
                    } else if (!autoPaused && !gap.moved && Date.now() - gap.since >= (table ? 1200 : 4000) &&
                        jumpPastHole(playerAndState.player, table)) {
                        gap.moved = true;
                        gap.movedAt = Date.now();// MATTEO12SA 40.0.0: see the end-of-break check (ReloadPlayer)
                        gap.time = video.currentTime;
                        playerBufferState.adStallStartAt = 0;
                    } else if (table) {
                        recoverSilentBreak(playerAndState.player, gap);
                    }
                } else playerBufferState.adGap = null;
                if (video && !video.__tasIntentHooked) {
                    video.__tasIntentHooked = true;
                    const isCurrentVideo = () => {
                        const owner = playerForMonitoringBuffering?.player;
                        if (owner && !owner.core) return false;
                        const current = owner?.getHTMLVideoElement?.();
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
                        playerBufferState.autoBreakPause = notOurPause && playerBufferState.inAdBreak &&
                            !playerBufferState.userPausedByInput && !isPageHidden() ? video : null;
                    });
                    video.addEventListener('play', () => {
                        if (!isCurrentVideo()) return;
                        playerBufferState.autoBreakPause = null;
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
                                if (!jumped) doTwitchPlayerTask(escalateToReload ? 'reload' : 'resume');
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
                                                doTwitchPlayerTask('early', {reason:'image figée après la pub'});
                                            } else {
                                                vaftLog('[AD DEBUG] Post-break wedge reload SUPPRESSED — a reload fired <15s ago; relying on it');
                                            }
                                        } else {
                                            doTwitchPlayerTask('resume');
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
                            doTwitchPlayerTask('early', {reason:'chargement bloqué pendant la pub'});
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
        const player = playerForMonitoringBuffering?.player;
        if (!player) return getPlayerVideoElement();
        // IVS deletes the core during setSrc, before the next monitor tick.
        // Calling a deleted instance logs an error even inside a try/catch.
        // Until the replacement is known, an unmarked ad video is not a safe fallback.
        if (!player.core) return null;
        const video = player.getHTMLVideoElement?.();
        return video?.isConnected === false ? null : video || getPlayerVideoElement();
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
        const owner = playerForMonitoringBuffering?.player;
        const primaryVideo = owner?.core ? owner.getHTMLVideoElement?.() : null;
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
                const show = data.hasAds && playerBufferState.isLive && !data.waitingForLive;
                if (adBlockDiv.dataset) adBlockDiv.dataset.tasChannel = data.channel || '';
                adBlockDiv.P.textContent = show ? 'Pub bloquée' : '';
                adBlockDiv.style.display = show ? 'block' : 'none';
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
            if (!cachedRootNode || cachedRootNode.isConnected === false) {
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
        // The retiring player may still precede its replacement in React's tree.
        const instance = node => {
            const media = node.setPlayerActive && node.props?.mediaPlayerInstance;
            return media?.playerInstance || media;
        };
        const owner = findReactNode(reactRootNode, node => instance(node)?.core);
        let player = owner ? instance(owner) : null;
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
    // MATTEO12SA 38.4.0 (ryanbr/TwitchAdSolutions 68.5.90, MIT licence): a player stuck at the end of a break, with live
    // video already downloaded further on, past a hole the ad left: the playhead is put just inside that video. ryanbr
    // saw it 3 times in 5 ends of break from the 360p backup: about 7 s of still picture, then a reload. Only for a player that plays (not paused, by the viewer or by Twitch) and waits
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
                    vaftLog('Image figée : saut de ' + (start + 0.05 - from).toFixed(1).replace('.', ',') + ' s dans la vidéo déjà chargée', 'info');
                    return true;
                }
            }
        } catch {}
        return false;
    }
    // Twitch can report Ended on an empty pre-roll before an AVC backup arrives.
    // Only the matching live click may use that proof once. No user input or prior playback.
    function claimEndedOpening(player, content, opening) {
        const click = playerBufferState.openingClick;
        if (!opening || !click?.liveSources || click.recoveredAvc || content !== 'live' ||
            click.path !== '/' + opening.channel || location.pathname.toLowerCase() !== click.path ||
            !(opening.started >= click.at && opening.started - click.at < 20000 && Date.now() - click.at < 65000) ||
            !opening.worker || opening.worker !== player.core?.worker || click.liveSources.has(opening.worker) ||
            playerBufferState.lastUserInputAt >= click.at || playerBufferState.userPausedByInput ||
            isPageHidden() || document.pictureInPictureElement || player.getState?.() !== 'Ended') return false;
        const v = player.getHTMLVideoElement?.();
        if (!v?.isConnected || v.readyState !== 0 || !v.paused || v.currentTime !== 0 || v.ended || v.error ||
            v.seeking || v.played?.length !== 0 || v.buffered?.length !== 0 || v.dataset?.tasAdHidden) return false;
        click.recoveredAvc = true;
        return true;
    }
    // Pause/play or fully reload the Twitch player, preserving quality/volume settings
    // MATTEO12SA 38.4.0: afterHoleJump: the end-of-break check made again 3 s after a move past a hole, which moves no more.
    // keepPlace: the end of a break whose live playlist was released after blank video: no move ahead (see releaseReturn).
    // MATTEO12SA 39.7.0: noBlindReload: a playing player whose delay behind live cannot be read is left alone.
    function doTwitchPlayerTask(reloadKind, {afterHoleJump, keepPlace, reason, noBlindReload, opening} = {}) {
        // A worker can outlive a channel visit. A delayed codec change must not
        // interrupt the next stream, including a return to the same channel.
        if (opening && reloadKind === 'codec-avc') {
            const path = location.pathname.toLowerCase().replace(/\/$/, '');
            if ((/^\/\w+$/.test(path) && path !== '/' + opening.channel) ||
                playerBufferState.openingClick?.at > opening.started) return;
        }
        const isReload = reloadKind !== 'resume';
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
        // A live worker can finish its ad after SPA navigation to a replay.
        // Live repair (including seek-to-edge) must not act on the replacement.
        const content = playerState.props?.content?.type;
        if (content && content !== 'live' && reloadKind !== 'error-recovery') return;
        let wasPaused = player.isPaused() || player.core?.paused;
        if (wasPaused && reloadKind === 'codec-avc' && claimEndedOpening(player, content, opening)) {
            wasPaused = false;
            reason = 'secours AVC prêt, lecteur arrêté avant la première image';
        }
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
        if (!isReload) {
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
                doTwitchPlayerTask('error-recovery', {reason:'reprise automatique échouée'});
            }, 6000);
            return;
        }
        // MATTEO12SA: a recovery reload is wanted even when playback looks fine ('untracked-ads': it plays a playlist the
        // engine does not filter, and a new instance asks for the master again through the engine).
        const isRecoveryReload = reloadKind === 'worker-recovery' || reloadKind === 'error-recovery' || reloadKind === 'untracked-ads' ||
            reloadKind === 'codec-restore' || reloadKind === 'forced-ad-end';
        // The AVC master belongs to this worker. Recreate the source on the same player to keep it.
        if (!isRecoveryReload && reloadKind !== 'codec-avc') {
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
                } else if (reloadKind === 'post-ad' && latencyKnown && latencySec >= 3) {
                    // Already close to live, even a small seek can make Twitch stop and refill.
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
                    if (reloadKind === 'post-ad') reason = 'retard de ' + latencySec.toFixed(1).replace('.', ',') + ' s après la pub';
                    vaftLog('[AD DEBUG] Player playing but ' + latencySec.toFixed(1) + 's behind live — proceeding with reload to reset latency');
                } else {
                    vaftLog('[AD DEBUG] Skipping reload — player healthy (readyState=' + video.readyState + ', playing, latency=' + latencySec.toFixed(1) + 's)');
                    if (reloadKind === 'post-ad') vaftLog('Retour au direct sans rechargement (retard ' + latencySec.toFixed(1).replace('.', ',') + ' s)', 'info');// MATTEO12SA 38.3.0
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
                doTwitchPlayerTask('post-ad', {afterHoleJump:true, keepPlace});
            }, 3000);
            return;
        }
        // MATTEO12SA 38.3.0: an end of break the player cannot take as it is (too far behind live, loading, delay
        // unknown) gets the reload of 38.2.0: a new instance with a new token.
        if (reloadKind === 'post-ad' && !reason) reason = 'lecture bloquée après la pub';
        if (reloadKind === 'post-ad') reloadKind = 'early';
        // MATTEO12SA 38.3.0: checked after the healthy player above (it was before), so that a player in picture in
        // picture that needs nothing at the end of a break gets nothing, instead of a pause and play.
        if (document.pictureInPictureElement) {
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
                // The current group can be a temporary 360p or 1080p rendition. A tab closed before the
                // restore timer fires must never leave it in place of the viewer's saved choice.
                if (!autoQuality && player?.core?.state?.quality?.group && currentQualityLS === null &&
                    reloadKind !== 'codec-avc' && reloadKind !== 'codec-restore') {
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
            if (reloadKind === 'codec-avc' && playerBufferState.openingClick)
                playerBufferState.openingClick.avcReload = reloadId;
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
                'early': 'récupération du lecteur après une pub'
            })[reloadKind] || 'lecture bloquée';
            vaftLog('Rechargement du lecteur (' + why + ', ' + (hardReload ? 'complet' : 'léger') + ')', 'info');
            // The sound is put back only in a player that had it: one silent since it opened (Twitch's own mute, no click
            // on the page yet) stays silent. The script's own mute of a reload still under way counts as sound.
            const ownVideo = getOwnPlayerVideo();
            const hadSound = !ownVideo || !ownVideo.muted || playerBufferState.lastOwnMuted === true ||
                (playerBufferState.vaftEverUnmuted && RecoverFromSilentMute);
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
                        if (playerVideo && playerVideo.muted && hadSound && !userIntendedMute && !playerBufferState.userMuteIntent) {// MATTEO12SA: and not muted by the user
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
    // As in scamorza 2.3.3, the public mobile session can travel through
    // the userscript manager. Keep privileges here. A worker cannot specify
    // a request body, headers, an arbitrary endpoint or a different channel.
    const managedSessions = new WeakMap();
    // The page shares this script's built-in functions and can replace them (a Set whose has() always says yes).
    // This request has more rights than the page: its address is checked last, with plain comparisons only.
    function isManagerAddress(url) {
        if (url === 'https://gql.twitch.tv/gql') return true;
        if (typeof url !== 'string') return false;
        const start = 'https://', end = '.ttvnw.net';
        let at = 0, host = '';
        for (; at < start.length; at++) if (url[at] !== start[at]) return false;
        for (; at < url.length && url[at] !== '/'; at++) {
            const c = url[at];
            if (!(c >= 'a' && c <= 'z') && !(c >= '0' && c <= '9') && c !== '-' && c !== '.') return false;
            host += c;
        }
        for (let i = 1; i <= end.length; i++) if (host[host.length - i] !== end[end.length - i]) return false;
        return at < url.length;
    }
    async function managerMobile(worker, {id, mobile, variant, ms, early}, prepare = false) {
        const unavailable = {id, status:503, body:''};
        const current = () => typeof GM_xmlhttpRequest === 'function' && !_isNested &&
            /^https:\/\/(?:www\.)?twitch\.tv$/.test(location.origin) &&
            (prepare ? playerBufferState.openingClick === worker && worker.path === '/' + mobile :
                location.pathname.toLowerCase() === '/' + mobile);
        if (typeof mobile !== 'string' || !/^[a-z0-9_]{1,25}$/.test(mobile) || !current()) return unavailable;
        const request = (url, body, timeout) => new Promise((resolve, reject) => {
            if (!isManagerAddress(url)) return reject();
            GM_xmlhttpRequest({
                url, method:body ? 'POST' : 'GET', anonymous:true, redirect:'error', timeout,
                headers:body ? {'Client-ID':'kimne78kx3ncx6brgo4mv6wki5h1ko','User-Agent':'node'} : {'User-Agent':'node'},
                data:body, responseType:'text',
                onload:r => r.status === 200 && current() ? resolve(r.responseText) : reject(),
                ontimeout:reject, onerror:reject, onabort:reject
            });
        });
        try {
            if (variant !== undefined) {
                const session = managedSessions.get(worker);
                if (session?.channel !== mobile || !session.urls.has(variant)) return unavailable;
                const body = await request(variant, undefined, Math.min(4000, Math.max(100, Number(ms) || 1000)));
                if (managedSessions.get(worker) !== session) return unavailable;
                if (!session.read && !early) {
                    session.read = true;
                    vaftLog('Flux de secours mobile_feed : liste vidéo reçue pour ' + mobile, 'info');
                }
                return {id,status:200,body};
            }
            const click = playerBufferState.openingClick;
            if (!prepare && click?.path === '/' + mobile && click.master) {
                const cached = await click.master;
                const session = managedSessions.get(click);
                if (!current() || playerBufferState.openingClick !== click) return unavailable;
                delete click.master;
                managedSessions.delete(click);
                if (session && cached.status === 200) {
                    managedSessions.set(worker, session);
                    return {id,status:200,body:cached.body};
                }
            }
            const op = {operationName:'PlaybackAccessToken',
                variables:{isLive:true,login:mobile,isVod:false,vodID:'',playerType:'mobile_feed',platform:'android'},
                extensions:{persistedQuery:{version:1,sha256Hash:'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9'}}};
            const answer = await request('https://gql.twitch.tv/gql',JSON.stringify(op),1600);
            const token = JSON.parse(answer)?.data?.streamPlaybackAccessToken;
            if (!token?.value || !token.signature || JSON.parse(token.value).authorization?.forbidden) return unavailable;
            const url = new URL('https://usher.ttvnw.net/api/channel/hls/' + mobile + '.m3u8');
            url.search = new URLSearchParams({allow_source:'true',fast_bread:'true',platform:'android',sig:token.signature,token:token.value});
            const body = await request(url.href,undefined,1100);
            const urls = new Set();
            for (const line of body.split(/\r?\n/)) {
                if (!line.startsWith('https://')) continue;
                const media = new URL(line);
                if (media.hostname.endsWith('.ttvnw.net') && !media.port && !media.username && !media.password &&
                    media.pathname.endsWith('.m3u8')) urls.add(line.trim());
            }
            if (!urls.size) return unavailable;
            managedSessions.set(worker,{channel:mobile,urls});
            return {id,status:200,body};
        } catch { return unavailable; }
    }
    async function handleWorkerFetchRequest(fetchRequest) {
        const channel = fetchRequest.openingChannel;
        // A mid-roll is also watched in the small player, the moderator view or the popout, a window of player.twitch.tv (see playsChannel).
        const site = fetchRequest.midroll ? /^https:\/\/(?:(?:www|player)\.)?twitch\.tv$/ : /^https:\/\/(?:www\.)?twitch\.tv$/;
        const here = () => fetchRequest.midroll ? playsChannel(getPlayerAndState()?.player || {}, channel) : location.pathname.toLowerCase() === '/' + channel;
        if (channel && (_isNested || !site.test(location.origin) || !here())) return {id:fetchRequest.id, status:403, body:''};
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
    // MATTEO12SA 40.1.0: Twitch gives the page all its switches at once, in window.__eppoConfig. Two of them, off for everyone on
    // 29 December 2026, take the live stream away from the player's worker, where the ads are taken out: the hls.js player reads
    // its playlists from the page, and the IVS route asks for another token and address. Turned on by hand on the real site:
    // with 40.0.27 the ad passed in the first one; the second gave no picture, with or without the script. Both stay off, whatever Twitch sends: the
    // page then takes the default it has today. Nothing else is read or changed in that object.
    function keepUsualPlayer() {
        const turnOff = config => {
            try {
                for (const name of ['hlsjs_playback_adapter', 'web-ivs-playback']) {
                    const flag = config?.flags?.[name];
                    if (!flag?.enabled) continue;
                    flag.enabled = false;
                    if (JSON.stringify(flag.allocations || '').match(/"variationKey":"(?!control"|false")/)) {
                        vaftLog('Nouveau lecteur de Twitch laissé éteint (' + name + ') : le lecteur habituel est gardé pour bloquer les pubs', 'info');
                    }
                }
            } catch {}
            return config;
        };
        try {
            let config = turnOff(window.__eppoConfig);
            Object.defineProperty(window, '__eppoConfig', { configurable: true, enumerable: true, get: () => config, set: value => { config = turnOff(value); } });
        } catch {}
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
                // Preserve Twitch's VOD session, including inside mixed live/VOD batches.
                if (op.variables.isVod === true || op.variables.isLive === false || op.variables.vodID) continue;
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
        // MATTEO12SA 40.0.23: Twitch stitches the opening ad into the session it gives for this token. Asked as 'embed' and
        // without the device ID, the session came without one: 0 ad in 88 anonymous tries and 6 signed-in visits, against 34
        // and 5 as 'popout' with it (22 Dec 2026). Idea from Purple AdBlock (arthurbolsoni, Apache-2.0), not its code.
        // Any refusal sends the usual request. If that one works, the channel keeps it until the page is reloaded.
        const refusedOpenings = new Set();
        const withoutOpeningAd = text => {
            if (!OpeningWithoutAd || ForceAccessTokenPlayerType !== 'popout' ||
                typeof text !== 'string' || !text.includes('PlaybackAccessToken')) return null;
            let data;
            try { data = JSON.parse(text); } catch { return null; }
            const operations = Array.isArray(data) ? data : [data];
            // Only live tokens: the device ID also serves the other operations of a batch.
            // '_Template' is the request written in the page itself: a channel opened by its address or reloaded uses that one.
            if (!operations.length || !operations.every(op => /^PlaybackAccessToken(?:_Template)?$/.test(op?.operationName) &&
                op.variables?.playerType && op.variables.playerType !== 'picture-by-picture' && op.variables.login &&
                op.variables.isLive === true && op.variables.isVod !== true && !op.variables.vodID)) return null;
            if (_isNested || !/^https:\/\/(?:www\.)?twitch\.tv$/.test(location.origin)) return null;
            const channel = operations.map(op => op.variables.login).join();
            if (refusedOpenings.has(channel)) return null;
            for (const op of operations) op.variables.playerType = 'embed';
            return {channel, count:operations.length, body:JSON.stringify(data)};
        };
        const askWithoutOpeningAd = async (self, url, init, opening, usual) => {
            const signal = init?.signal ?? url.signal;
            let timer;
            const opens = async response => {
                const answer = response.ok && await response.clone().json();
                const tokens = Array.isArray(answer) ? answer : [answer];
                return tokens.length === opening.count && tokens.every(one => {
                    const token = one?.data?.streamPlaybackAccessToken;
                    return token?.signature && token.value && !JSON.parse(token.value).authorization?.forbidden;
                });
            };
            const ask = async () => {
                const headers = new Headers(init?.headers ?? url.headers);
                headers.delete('X-Device-Id');
                headers.delete('Device-ID');
                const response = await realFetch.call(self, url, { ...init, headers, body:opening.body });
                return await opens(response) && response;
            };
            try {
                const response = await Promise.race([ask(), new Promise(resolve => { timer = setTimeout(resolve, 2500); })]);
                if (response) return response;
            } catch (err) {
                if (signal?.aborted) throw err;
            } finally { clearTimeout(timer); }
            const usualAnswer = await usual();
            // A lost connection or a Twitch failure also fails the usual request: not a refusal, so the next try asks without
            // the ad again. A copy is read, without making the player wait (Astra's review).
            opens(usualAnswer).then(works => {
                if (!works) return;
                refusedOpenings.add(opening.channel);
                vaftLog('Lancement sans pré-roll impossible sur ' + opening.channel + ' : demande habituelle envoyée, un pré-roll peut arriver', 'warn');
            }, () => {});
            return usualAnswer;
        };
        // MATTEO12SA 40.1.0: after a click on a live channel, Twitch fills its page (title, panels, chat) while the video starts, and
        // the busy page is late to start the player. Its answers received after the video's token wait until the picture
        // moves, then go to the page one by one. The title and Twitch's content warnings never wait. No picture after
        // 900 ms (an offline channel): all of them at once. A page opened meanwhile never waits. No request is delayed, changed or dropped.
        const answers = {hold:false, path:'', waiting:[], timer:0};
        const onHeldPage = () => location.pathname.toLowerCase() === answers.path;
        const giveAnswers = atOnce => {
            clearTimeout(answers.timer);
            const next = answers.waiting.shift();
            answers.hold = !!next;
            if (!next) return;
            next();
            answers.timer = setTimeout(() => giveAnswers(atOnce), atOnce || !onHeldPage() || answers.waiting.length > 8 ? 0 : 75);
        };
        const videoFirst = () => {
            const click = playerBufferState.openingClick;
            if (!VideoFirst || !click || click.videoFirst || Date.now() - click.at > 4000 ||
                location.pathname.toLowerCase() !== click.path || isPageHidden()) return;
            click.videoFirst = true;
            clearTimeout(answers.timer);
            answers.path = click.path;
            answers.hold = true;
            answers.timer = setTimeout(() => giveAnswers(true), 900);
            const moving = e => {
                if (e.target?.clientWidth < 240 && playerBufferState.openingClick === click) return;
                document.removeEventListener('playing', moving, true);
                if (playerBufferState.openingClick === click && Date.now() - click.at < 6000) giveAnswers();
            };
            document.addEventListener('playing', moving, true);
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
                    const usual = () => realFetch.call(this, url, { ...init, body });
                    const opening = withoutOpeningAd(init.body);
                    if (opening) {
                        const token = askWithoutOpeningAd(this, url, init, opening, usual);
                        token.then(videoFirst, () => {});
                        return token;
                    }
                    if (body !== init.body) return usual();
                    if (playerBufferState.openingClick && !init.body.includes('PlaybackAccessToken') && !init.body.includes('"StreamMetadata"')) {
                        const held = answer => answers.hold && onHeldPage() ? new Promise(resolve => { answers.waiting.push(() => resolve(answer)); }) : answer;
                        const warning = init.body.includes('"ContentClassificationContext"');
                        return realFetch.apply(this, arguments).then(answer => !warning || !answers.hold ? held(answer) :
                            answer.clone().text().then(text => /"contentClassificationLabels":\[[^\]]/.test(text) ? answer : held(answer), () => answer));
                    }
                } else if (request && init?.body == null && url.body && !url.bodyUsed && (init?.method || url.method).toUpperCase() === 'POST') {
                    let copy;
                    try { copy = url.clone(); } catch { return realFetch.apply(this, arguments); }
                    return copy.text().then(text => {
                        const body = rewriteToken(text);
                        const usual = () => realFetch.call(this, url, body === text ? init : { ...init, body });
                        const opening = withoutOpeningAd(text);
                        return opening ? askWithoutOpeningAd(this, url, init, opening, usual) : usual();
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
                        if (action === 'pause') playerBufferState.autoBreakPause = null;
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
        const lsDisableReloadCap = localStorage.getItem('twitchAdSolutions_disableReloadCap');
        if (lsDisableReloadCap !== null) {
            DisableReloadCap = lsDisableReloadCap === 'true';
        }
        const lsPlayerType = localStorage.getItem('twitchAdSolutions_playerType');
        if (lsPlayerType !== null) {
            ForceAccessTokenPlayerType = lsPlayerType;
        }
        const lsPreferLow = localStorage.getItem('twitchAdSolutions_preferLowQualityBackup');
        if (lsPreferLow === 'false') {
            PreferLowQualityBackup = false;
            vaftLog('[AD DEBUG] PreferLowQualityBackup disabled via localStorage — no autoplay (360p) last resort');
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
        // MATTEO12SA 38.1.0: each backup-stream change can be switched off on its own (the renumbering went with the 38.5.0
        // engine in 40.0.0: the table numbers every backup itself).
        if (localStorage.getItem('matteo12sa_keepBackupSessions') === 'false') {
            KeepBackupSessions = false;
            vaftLog('[AD DEBUG] Ad-laden backup sessions are not kept (localStorage) — a new token on every poll');
        }
        if (localStorage.getItem('matteo12sa_untrackedReload') === 'false') {
            UntrackedReload = false;
            vaftLog('[AD DEBUG] Untracked-playlist reload disabled via localStorage');
        }
        if (localStorage.getItem('matteo12sa_openingWithoutAd') === 'false') {// MATTEO12SA 40.0.23
            OpeningWithoutAd = false;
            vaftLog('[AD DEBUG] Opening without an ad disabled via localStorage — the page token is asked as ' + ForceAccessTokenPlayerType);
        }
        if (localStorage.getItem('matteo12sa_videoFirst') === 'false') {// MATTEO12SA 40.1.0
            VideoFirst = false;
            vaftLog('[AD DEBUG] Video first disabled via localStorage — Twitch fills its page while the video starts, as in 40.0.27');
        }
        if (localStorage.getItem('matteo12sa_wholeStart') === 'false') {// MATTEO12SA 40.1.0
            WholeStart = false;
            vaftLog('[AD DEBUG] Whole first segment disabled via localStorage — the first picture can stay still for a second, as in 40.0.27');
        }
        if (localStorage.getItem('matteo12sa_usualPlayer') === 'false') {// MATTEO12SA 40.1.0
            UsualPlayer = false;
            vaftLog('[AD DEBUG] Twitch chooses its player (localStorage) — ads can pass if it switches to another one');
        }
        if (localStorage.getItem('matteo12sa_videoOutsidePage') === 'false') {// MATTEO12SA 40.0.24
            VideoOutsidePage = false;
            vaftLog('[AD DEBUG] Video outside the page disabled via localStorage — Twitch decides, as before');
        } else if (Number(localStorage.getItem(VideoInPageKey)) > Date.now()) {
            VideoOutsidePage = false;
            vaftLog('[AD DEBUG] Video kept in the page after a player error, until ' + new Date(Number(localStorage.getItem(VideoInPageKey))).toLocaleString());
        }
        if (localStorage.getItem('matteo12sa_stripVodAds') === 'false') {// MATTEO12SA 40.0.0
            StripVodAds = false;
            vaftLog('[AD DEBUG] Stitched VOD ads left in via localStorage — no live recovery on VOD');
        }
        if (localStorage.getItem('matteo12sa_nativeAdEnd') === 'false') {// MATTEO12SA 38.3.0
            NativeAdEnd = false;
            vaftLog('[AD DEBUG] End of break without reload disabled via localStorage — the player is reloaded after every backup');
        }
        // MATTEO12SA 38.5.0: each "zero 360p" change can be switched off on its own.
        if (localStorage.getItem('matteo12sa_mobileFeedBackup') === 'false') {
            BackupPlayerTypes = BackupPlayerTypes.filter(type => type !== 'mobile_feed');
            WarmBackupTypes = WarmBackupTypes.filter(type => type !== 'mobile_feed');
            vaftLog('[AD DEBUG] mobile_feed backup disabled via localStorage');
        }
        if (localStorage.getItem('matteo12sa_archiveStart') === 'false') OpeningArchive = false;
        if (localStorage.getItem('matteo12sa_archiveMidroll') === 'false') {// MATTEO12SA 40.0.25
            BreakArchive = false;
            vaftLog('[AD DEBUG] Archive during a mid-roll disabled via localStorage — the picture waits when every backup has an ad, as in 40.0.24');
        }
        if (localStorage.getItem('matteo12sa_backupAsOwnViewer') === 'false') {
            BackupAsOwnViewer = false;
            vaftLog('[AD DEBUG] BackupAsOwnViewer disabled via localStorage — backup tokens carry the page identity and its playback session, as in 38.4.0');
        }
        if (localStorage.getItem('matteo12sa_accountBackup') === 'false') {// MATTEO12SA 40.0.25
            AccountBackup = false;
            vaftLog('[AD DEBUG] Backup with the viewer\'s login disabled via localStorage — the other backups only, as in 40.0.24');
        }
        if (localStorage.getItem('matteo12sa_warmBackups') === 'false') {
            WarmBackupTypes = [];
            vaftLog('[AD DEBUG] Backups opened ahead disabled via localStorage — the break opens them');
        }
        if (localStorage.getItem('matteo12sa_fullQualityFirst') === 'false') {
            FullQualityFirst = false;
            vaftLog('[AD DEBUG] FullQualityFirst disabled via localStorage — no quality checks while autoplay is playing');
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
    vaftLog('[AD DEBUG] Config: ForceAccessTokenPlayerType = ' + ForceAccessTokenPlayerType);
    keepPageVisibleForTwitch();// MATTEO12SA
    trackUserInput();// MATTEO12SA
    if (UsualPlayer) keepUsualPlayer();// MATTEO12SA 40.1.0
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
            vaftLog('Il manque un nombre : simulateAds(1) imite une pub, simulateAds(0) arrête', 'warn');
            return;
        }
        postTwitchWorkerMessage('SimulateAds', depth);
        vaftLog(depth > 0 ? 'Simulation de pub demandée, simulateAds(0) l\'arrête' : 'Arrêt de la simulation de pub demandé', 'info');
    };
})(typeof unsafeWindow === 'undefined' ? window : unsafeWindow);

// VOD pre-roll: isolated VAST handling for pre-roll and mid-roll of archives and highlights, on VOD pages and channel-page replays; shared guard with the validated companion.
(() => {
    'use strict';

    const window = typeof unsafeWindow === 'undefined' ? globalThis.window : unsafeWindow;
    const XMLHttpRequest = window.XMLHttpRequest || globalThis.XMLHttpRequest;
    const URL = window.URL || globalThis.URL;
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
                // Twitch puts the video's own type here, unfiltered: every kind of recording asks for the same ad.
                ['ARCHIVE', 'HIGHLIGHT', 'UPLOAD', 'PREMIERE_UPLOAD', 'PAST_PREMIERE'].includes(details?.v) &&
                Array.isArray(slots) && slots.length === 1 &&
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
            console.log('%cTAB40 · MATTEO12SA%c %s', 'background:#9146FF;color:#fff;font-weight:bold;padding:1px 6px;border-radius:3px',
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

    const window = typeof unsafeWindow === 'undefined' ? globalThis.window : unsafeWindow;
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
            console.log('%cTAB40 · MATTEO12SA%c %s', 'background:#9146FF;color:#fff;font-weight:bold;padding:1px 6px;border-radius:3px',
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

    const window = typeof unsafeWindow === 'undefined' ? globalThis.window : unsafeWindow;
    // Same scope as the other modules: Twitch's own pages, top frame only. Read only: nothing is hidden or reloaded.
    if (window.location.origin !== 'https://www.twitch.tv' && window.location.origin !== 'https://twitch.tv') return;
    try { if (window.top !== window.self) return; } catch { return; }
    const installedKey = Symbol.for('MATTEO12SA.vaft.missedAdAlarm');
    if (window[installedKey]) return;
    window[installedKey] = true;

    // Always shown, as they are meant to be copied into a report: the alarm in orange, the details plain.
    function log(text, level) {
        try {
            console.log('%cTAB40 · MATTEO12SA%c %s', 'background:#9146FF;color:#fff;font-weight:bold;padding:1px 6px;border-radius:3px',
                level === 'warn' ? 'color:#d97706' : '', text);
        } catch {}
    }

    // Ad requests that really left the page (one answered locally never shows here): host and path, plus placement and
    // format only, as the rest of an ad address identifies the viewer. Every resource of the page passes here: the
    // text test comes first, an address is parsed only for an ad server.
    const AdHosts = /^https:\/\/([^/]+\.)?(ads\.twitch\.tv|amazon-adsystem\.com|doubleclick\.net|imasdk\.googleapis\.com)\//;
    const recentAdRequests = [];
    const watches = [findAdUi, findShrunkPicture].map(find => ({find, since:0, lastAt:-Infinity}));
    const pageKey = () => location.pathname.toLowerCase().replace(/\/$/, '');
    let activePath = pageKey(), visitStart = 0, lastBlockingAt = -Infinity, lastPlayer, lastVideo;
    function checkVisit() {
        const path = pageKey();
        if (path === activePath) return;
        activePath = path;
        visitStart = window.performance?.now() ?? 0;
        lastPlayer = lastVideo = null;
        lastBlockingAt = -Infinity;
        recentAdRequests.length = 0;
        for (const w of watches) { w.since = 0; w.lastAt = -Infinity; }
    }
    // The History API may leave and revisit the same channel between two polls.
    window.navigation?.addEventListener?.('currententrychange', checkVisit);
    function blockingHere() {
        const banner = document.querySelector('.tas-adblock-overlay');
        const channel = banner?.dataset?.tasChannel;
        return !!banner && banner.style.display !== 'none' && (!channel || activePath === '/' + channel ||
            !!window[Symbol.for('MATTEO12SA.vaft.playsChannel')]?.(channel));// the small player, the popout or the moderator view
    }
    try {
        new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
                if (!AdHosts.test(entry.name) || entry.name.includes('BLOCKER_PROBE')) continue;// BLOCKER_PROBE: Twitch's own ad-blocker test, on every page
                checkVisit();
                if (entry.startTime < visitStart) continue;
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
        checkVisit();
        const path = location.pathname;
        const blocking = blockingHere();
        const videos = [...document.getElementsByTagName('video')].map((v) => {
            const src = v.currentSrc || v.getAttribute('src') || '';
            let where = 'sans source';
            // MATTEO12SA 40.0.24: a video fed outside the page has no address, only its handle.
            if (src.startsWith('blob:') || (typeof MediaSourceHandle === 'function' && v.srcObject instanceof MediaSourceHandle)) where = 'flux du lecteur';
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
    setInterval(() => {
        checkVisit();
        const now = Date.now();
        const player = document.querySelector('.video-player');
        const video = player?.querySelector('video:not([data-tas-ad-hidden])');
        if (player !== lastPlayer || video !== lastVideo) {
            lastPlayer = player;
            lastVideo = video;
            for (const w of watches) w.since = 0;
        }
        if (blockingHere()) lastBlockingAt = now;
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
