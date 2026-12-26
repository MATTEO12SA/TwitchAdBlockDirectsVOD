'use strict';

// A fake Twitch served by the tests themselves (no request leaves the machine): usher (master playlists), weaver
// (media playlists), the segment servers and GQL (access tokens). Each scenario switches what the servers answer,
// including the failures real Twitch has: a token refused or slow, a backup stream missing, a playlist that starts
// with ads, fMP4 and HEVC channels. Used by live-engine.cjs (the player's worker) and page-player.cjs (the page).
const assert = require('node:assert/strict');

const CHANNEL = 'fixture_channel';
// The hosts real Twitch uses (probe of 2 Dec 2026, and ryanbr's captures of 1-2 Dec 2026): media playlists on
// *.playlist.ttvnw.net, segments on *.j.cloudfront.hls.ttvnw.net. Real paths are opaque ids; the fake keeps readable
// names (main-chunked.m3u8, live-1000.ts, ad-1000.ts) so a test can pick a variant and tell an ad segment from a live
// one. Real ad segments are not told apart by their address: the engine never relies on it.
const WEAVER = 'https://fixture.playlist.ttvnw.net/v1/playlist/';
const EDGE = 'https://fixture.j.cloudfront.hls.ttvnw.net/v1/segment/';
// The master address of the real web player: /api/v2/ (66 logged sessions out of 66), whose master carries its
// session fields as #EXT-X-SESSION-DATA lines and its variants without #EXT-X-MEDIA groups. play_session_id and p: the
// player's playback session, which it writes in every master address (38.5.0: a backup has its own).
const USHER = 'https://usher.ttvnw.net/api/v2/channel/hls/' + CHANNEL + '.m3u8?allow_source=true&play_session_id=fixturepagesession&p=4242&token=main&sig=fixture';
// The older address, which the player no longer asks but Twitch still serves (#EXT-X-TWITCH-INFO, #EXT-X-MEDIA groups).
const USHER_V1 = USHER.replace('/api/v2/channel/', '/api/channel/');
// A VOD as Twitch serves it to a logged-in viewer since December 2026 (a viewer's capture, 15 Dec 2026; without an
// account a VOD is still one index-dvr.m3u8 with ENDLIST, its ad asked by the page): the usher /vod/ master has one
// variant on *.playlist.ttvnw.net/v1/vod/, a window that moves like a live one (no ENDLIST, no PLAYLIST-TYPE), and the
// ads are stitched in the live way. The capture: 10 segments, 8 of a pre-roll titled "Amazon", a cut, 2 titled "live",
// no EXT-X-MAP (TS segments), no look-ahead. Fictional values.
const USHER_VOD = 'https://usher.ttvnw.net/vod/v2/1234567890.m3u8?allow_source=true&playlist_include_framerate=true&sig=fixture&token=vod';
const VOD_WEAVER = 'https://fixture.playlist.ttvnw.net/v1/vod/';
const vodMaster = () => ['#EXTM3U', '#EXT-X-SESSION-DATA:DATA-ID="NODE",VALUE="fixture"',
    '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",FRAME-RATE=60.000',
    VOD_WEAVER + 'fixture-vod.m3u8?token=vod', ''].join('\n');
// first: the window's first number; before / ads / after: content segments, then ad segments (3.75 s each), then content.
function vodMedia({ first = 0, before = 0, ads = 8, after = 2, roll = 'PREROLL', previousAds = 0, adSeconds = 3.75 } = {}) {
    // The ad clock advances by adSeconds per segment, content advances 2 s.
    // Sliding past an ad changes presentation time but not content position.
    const elapsed = n => n * 2 + (previousAds + Math.min(ads, Math.max(0, n - first - before))) * (adSeconds - 2);
    const at = n => new Date(Date.UTC(2026, 11, 15, 14, 0, 0) + elapsed(n) * 1000).toISOString();
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:' + first,
        '#EXT-X-TWITCH-LIVE-SEQUENCE:' + (before || !ads ? first : first + ads),
        '#EXT-X-TWITCH-ELAPSED-SECS:' + elapsed(first).toFixed(3), '#EXT-X-TWITCH-TOTAL-SECS:5400.000',
        '#EXT-X-IVS-TOTALDURATION:5400.000', '#EXT-X-IVS-CONTENT-OFFSET:' + ((first - previousAds) * 2).toFixed(3),
        '#EXT-X-DATERANGE:ID="playlist-creation-' + first + '",CLASS="timestamp",START-DATE="' + at(first) + '",END-ON-NEXT=YES,X-SERVER-TIME="1796000000.00"',
        '#EXT-X-DATERANGE:ID="playlist-session-' + first + '",CLASS="twitch-session",START-DATE="' + at(first) + '",END-ON-NEXT=YES,X-TV-TWITCH-SESSIONID="fixture"'];
    let n = first;
    const segment = (title, seconds, name) => lines.push('#EXT-X-PROGRAM-DATE-TIME:' + at(n), '#EXTINF:' + seconds.toFixed(3) + ',' + title, EDGE + name + '-' + n + '.ts');
    for (let i = 0; i < before; i++, n++) segment('live', 2, 'vod');
    for (let i = 0; i < ads; i++, n++) {
        if (i === 0) {
            lines.push('#EXT-X-DATERANGE:ID="stitched-ad-' + n + '",CLASS="twitch-stitched-ad",START-DATE="' + at(n) + '",DURATION=' + (ads * adSeconds).toFixed(3) +
                ',X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="0",X-TV-TWITCH-AD-ROLL-TYPE="' + roll + '",X-TV-TWITCH-AD-AD-SESSION-ID="fixture"',
                '#EXT-X-DATERANGE:ID="source-' + n + '",CLASS="twitch-stream-source",START-DATE="' + at(n) + '",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="Amazon|fixture"');
            if (before) lines.push('#EXT-X-DISCONTINUITY');
        }
        if (i % 3 === 0) lines.push('#EXT-X-DATERANGE:ID="quartile-' + n + '",CLASS="twitch-ad-quartile",START-DATE="' + at(n) + '",DURATION=' + adSeconds.toFixed(3) + ',X-TV-TWITCH-AD-QUARTILE="' + (i / 3) + '"');
        segment('Amazon|fixture', adSeconds, 'vod-ad');
    }
    for (let i = 0; i < after; i++, n++) {
        if (i === 0 && ads) lines.push('#EXT-X-DATERANGE:ID="source-' + n + '",CLASS="twitch-stream-source",START-DATE="' + at(n) + '",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="live"',
            '#EXT-X-DISCONTINUITY', '#EXT-X-TWITCH-LIVE-SEQUENCE:' + n);
        segment('live', 2, 'vod');
    }
    return lines.join('\n') + '\n';
}

function fakeTwitch() {
    // mainAds / backupAds: the live (page) playlist / every backup playlist carries a stitched ad. backupAdsTypes (38.5.0):
    //   a list of backup player types ('site'...): only these carry the backups' ad; null: every one.
    // maf: Twitch's "stream shrinks" marker. unmarked: ad segments under an ad marker the script does not know.
    // backupBehind: the backups number the same moments this much lower (38.1.0); their EXT-X-TWITCH-LIVE-SEQUENCE stays
    //   the page's (Purple B-054). backupSkewMs: added to the backups' dates (up to 1.6 s after stitched breaks, B-057).
    // mainAdsFrom: index of the first ad segment of the live playlist (a midroll at the end of the playlist), below 4.
    // adsFirst: the live playlist opens with 2 ad segments, and its LIVE-SEQUENCE numbers the first live one (B-060).
    // fmp4: fMP4 segments with an init map (1 top channel in 5). enhanced: the master offers HEVC 1440p first.
    // fail: what goes wrong. gql[playerType or '*'] = HTTP status, or 'slow' (answered after 7 s, past the 5 s limit);
    //   backupUsher / backupMedia = status for the backups' master / media playlists;
    //   hangUsher / hangMedia = a backup player type ('site'...) whose master / media playlist answers only after 60 s;
    //   hangMainOnce = the next live media playlist answers only after 60 s (once);
    //   anonymous (38.5.0) = what an access-token request without the viewer's Authorization gets: an HTTP status, or
    //   'forbidden' (a token that may not watch, as for a stream for subscribers only, whose master usher refuses).
    // backupDelayMs: the backups' media playlists answer this late (a slow CDN, for races between polls).
    // nextMainBody: the next live media playlist is answered with this body instead (a broken answer, once).
    // heldAds: the end of an ad as Twitch serves it (ryanbr's capture of 2 Dec 2026): its marker has left the live playlist
    //   with its first segment, while its last two segments are still listed, with their ad titles and no marker; 'all':
    //   every listed segment is such a leftover (an ad longer than the playlist).
    // heldBreak (38.4.0): an ad break as Twitch ends it (ryanbr's captures of 2-3 Dec 2026, MIT licence, read as data):
    //   { ads: [[first segment number, segments], ...], hold, marker = true, backups = false }. Once the window would slide
    //   past the first ad, Twitch keeps it there: MEDIA-SEQUENCE and ELAPSED-SECS stay put and the window grows. After
    //   the last ad, the source switches back to live (marker: the twitch-stream-source "live" line, written one poll
    //   before the first live segment, as Twitch does), and live segments pile up behind the finished ads until `hold`
    //   of them follow (16 in the captures, 32 s); then Twitch drops the block at once and the window is 4 segments
    //   again. backups: every backup carries the same break at the same moment (some logged-in accounts since 2 Dec
    //   2026); else they are clean. backupAds: the backups carry these ads instead (their own break, held the same way).
    //   While it runs, only the live playlist moves the clock on (one segment per poll).
    // gql / gqlAuth / gqlHeaders / gqlPlatforms: player type, Authorization header, every header and platform ('web',
    //   'android') of each access-token request, in order.
    // usher: each master request, in order ({ v2, backup, serverTime, session, p }). serverTime: the SERVER-TIME of the last
    //   master served, which moves on one second per master, as Twitch's clock does between two requests. session / p: the
    //   play_session_id and p of its address.
    // masterForm: 'v2' / 'v1' forces the master's whole form (session fields and variants) whatever the address; null:
    //   the form of the address.
    const state = {
        mainAds: false, backupAds: false, backupAdsTypes: null, maf: false, unmarked: false, backupBehind: 0, backupSkewMs: 0, mainAdsFrom: 0,
        adsFirst: false, fmp4: false, enhanced: false, fail: { gql: {}, backupUsher: 0, backupMedia: 0, hangUsher: '', hangMedia: '', hangMainOnce: false, anonymous: 0 }, backupDelayMs: 0, nextMainBody: null,
        heldAds: false, heldBreak: null, mainLookAhead: true, seq: 1000, gql: [], gqlAuth: [], gqlHeaders: [], gqlPlatforms: [], usher: [], serverTime: '1795990000.000', masterForm: null, served: {}, unknown: []
    };
    // Moment n of the stream starts at date(n): 2 s segments.
    const date = n => new Date(Date.UTC(2026, 10, 29, 12, 0, 0) + n * 2000).toISOString();
    // One variant of a master, in the form of its address (observed 2 Dec 2026, probe-master-format.cjs and ryanbr's
    // captures). Newer (/api/v2/): no #EXT-X-MEDIA group, the variant named by STABLE-VARIANT-ID / IVS-NAME, the first
    // (best) one marked IVS-VARIANT-SOURCE="source". Older (/api/): an #EXT-X-MEDIA group per variant, named by VIDEO.
    // name: the fake's key for the variant, in its URL and as the older form's group ('chunked', as Twitch names the
    // source group); label: its real name, when it differs.
    const variant = (kind, newForm, { name, label = name, resolution, codecs, bandwidth, score }, source) => {
        const info = '#EXT-X-STREAM-INF:BANDWIDTH=' + bandwidth + ',RESOLUTION=' + resolution + ',CODECS="' + codecs + '"';
        const url = WEAVER + kind + '-' + name + '.m3u8';
        return newForm ? [info + ',FRAME-RATE=60.000,SCORE=' + score.toFixed(2) + ',STABLE-VARIANT-ID="' + label + '",IVS-NAME="' + label +
                '",IVS-VARIANT-SOURCE="' + (source ? 'source' : 'transcode') + '"', url]
            : ['#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="' + name + '",NAME="' + label + (source ? ' (source)' : '') + '",AUTOSELECT=YES,DEFAULT=YES',
                info + ',VIDEO="' + name + '",FRAME-RATE=60.000', url];
    };
    const hevc = { name: '1440p60', resolution: '2560x1440', codecs: 'hev1.1.6.L150.B0,mp4a.40.2', bandwidth: 9000000, score: 8 };
    const av1 = { ...hevc, codecs: 'av01.0.12M.08,mp4a.40.2' };
    const avc = [{ name: 'chunked', label: '1080p60', resolution: '1920x1080', codecs: 'avc1.64002A,mp4a.40.2', bandwidth: 6000000, score: 7 },
        { name: '720p60', resolution: '1280x720', codecs: 'avc1.4D401F,mp4a.40.2', bandwidth: 3000000, score: 6 },
        { name: '480p30', resolution: '852x480', codecs: 'avc1.4D401F,mp4a.40.2', bandwidth: 1400000, score: 5 },
        { name: '360p30', resolution: '640x360', codecs: 'avc1.4D401E,mp4a.40.2', bandwidth: 630000, score: 4 },
        { name: '160p30', resolution: '284x160', codecs: 'avc1.4D400C,mp4a.40.2', bandwidth: 230000, score: 3 }];
    // The autoplay backup's ladder: 360p30 and 160p30 only, on every channel probed (probe-player-types.cjs, 8 Dec 2026).
    const autoplay = avc.slice(3);
    // Twitch's session fields, in the form of the address: one #EXT-X-TWITCH-INFO line on /api/ (observed 2 Dec 2026),
    // one #EXT-X-SESSION-DATA line per field on /api/v2/ (observed 2 Dec 2026, the real player's address), after a first
    // line listing the media Twitch cannot serve. Fictional values; the real ones include the viewer's address and
    // signed data.
    const sessionFields = serverTime => [['NODE', 'fixture.j.cloudfront.hls.ttvnw.net'], ['MANIFEST-NODE-TYPE', 'weaver_cluster'],
        ['MANIFEST-NODE', 'elastic-weaver.fixture'], ['SUPPRESS', 'true'], ['SERVER-TIME', serverTime], ['TRANSCODESTACK', '2025-Transcode-ELT-V1'],
        ['TRANSCODEMODE', 'cbr_v1'], ['USER-IP', '0.0.0.0'], ['SERVING-ID', 'fixture'], ['CLUSTER', 'cloudfront_fixture'], ['ABS', 'true'],
        ['VIDEO-SESSION-ID', '1'], ['BROADCAST-ID', '1'], ['STREAM-TIME', '1000.0'], ['FUTURE', 'true'], ['B', 'false'], ['D', 'false'],
        ['USER-COUNTRY', 'FR'], ['MANIFEST-CLUSTER', 'fixture'], ['ORIGIN', 'fixture'], ['C', 'fixture'], ['E', 'fixture']];
    const master = (kind, v2) => {
        state.serverTime = (Number(state.serverTime) + 1).toFixed(3);
        const newForm = state.masterForm ? state.masterForm === 'v2' : v2;
        const fields = sessionFields(state.serverTime);
        const allowEnhanced = state.enhanced && (!kind.startsWith('backup-') || !state.enhancedBackups ||
            state.enhancedBackups.includes(kind.slice('backup-'.length)));
        const variants = kind === 'backup-autoplay' ? autoplay : !allowEnhanced ? avc :
            [state.enhanced === 'av1' ? av1 : hevc, ...(state.enhancedOnly ? [] : avc)];
        return ['#EXTM3U',
            ...(newForm ? [['com.amazon.ivs.unavailable-media', 'W10='], ...fields].map(([id, value]) => '#EXT-X-SESSION-DATA:DATA-ID="' + id + '",VALUE="' + value + '"')
                : ['#EXT-X-TWITCH-INFO:' + fields.map(([id, value]) => id + '="' + value + '"').join(',')]),
            ...variants.flatMap((v, i) => variant(kind, newForm, v, i === 0 && kind !== 'backup-autoplay')), ''].join('\n');
    };
    // A DATERANGE line of Twitch's (ID first, as Twitch writes them all).
    const dateRange = (id, cls, at, attributes) => '#EXT-X-DATERANGE:ID="' + id + '",CLASS="' + cls + '",START-DATE="' + at + '",' + attributes;
    const streamSource = (n, at, value) => dateRange('source-' + n, 'twitch-stream-source', at, 'END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="' + value + '"');
    // The DATERANGE lines at the head of every live playlist (probe-master-format.cjs and ryanbr's captures, 1-2 Dec 2026),
    // with fictional values, around its first stream source line: Twitch's trigger marker is in every playlist and must
    // never be read as an ad.
    const playlistHead = (seq, sourceLine) => [
        dateRange('playlist-creation-' + seq, 'timestamp', date(seq), 'END-ON-NEXT=YES,X-SERVER-TIME="1795990000.00"'),
        dateRange('playlist-session-' + seq, 'twitch-session', date(seq), 'END-ON-NEXT=YES,X-TV-TWITCH-SESSIONID="fixture"'),
        sourceLine,
        dateRange('trigger-' + seq, 'twitch-trigger', date(seq), 'END-ON-NEXT=YES,X-TV-TWITCH-TRIGGER-URL="https://fixture.playlist.ttvnw.net/trigger/fixture"')];
    // A stitched ad's DATERANGE, where the ad starts (ryanbr's captures of 1-2 Dec 2026).
    const stitchedAd = (n, at, { seconds = 30, podLength = 1, position = 0, roll = 'MIDROLL' } = {}) => dateRange('stitched-ad-' + n, 'twitch-stitched-ad', at,
        'DURATION=' + seconds.toFixed(3) + ',X-TV-TWITCH-AD-POD-LENGTH="' + podLength + '",X-TV-TWITCH-AD-POD-POSITION="' + position + '",' +
        'X-TV-TWITCH-AD-POD-FILLED-DURATION="' + seconds + '",X-TV-TWITCH-AD-ROLL-TYPE="' + roll + '",X-TV-TWITCH-AD-AD-SESSION-ID="fixture"');
    const media = ({ ads = false, held = false, behind = 0, skewMs = 0, adsFrom = 0, adsFirst = false, lookAhead = true } = {}) => {
        const count = 4;
        assert.ok(adsFrom < count, 'mainAdsFrom must point at a segment of the playlist (below ' + count + ')');
        const indexes = [...Array(count).keys()];
        // stitched: a segment of a stitched ad; adSegment: any segment that is not live (a stitched ad, the end of an ad
        // whose marker has left, or an ad under a marker the script does not know).
        const stitched = k => ads && (adsFirst ? k < 2 : k >= adsFrom);
        const adSegment = k => stitched(k) || (held && !ads && (held === 'all' || k < 2)) || (state.unmarked && !ads && k >= 2);
        const firstLive = indexes.find(k => !adSegment(k)) ?? 0;
        const ext = state.fmp4 ? '.mp4' : '.ts';
        const lines = ['#EXTM3U', '#EXT-X-VERSION:' + (state.fmp4 ? 6 : 3), '#EXT-X-TARGETDURATION:6',
            '#EXT-X-MEDIA-SEQUENCE:' + (state.seq - behind),
            '#EXT-X-TWITCH-LIVE-SEQUENCE:' + (state.seq + (adsFirst ? firstLive : 0)),
            '#EXT-X-TWITCH-ELAPSED-SECS:' + (state.seq * 2) + '.000',
            '#EXT-X-TWITCH-TOTAL-SECS:' + (state.seq * 2 + 30) + '.000',
            ...playlistHead(state.seq, streamSource(state.seq, date(state.seq), 'live'))];
        if (state.fmp4) lines.push('#EXT-X-MAP:URI="' + EDGE + 'init-0.mp4"');
        if (state.maf) lines.push(dateRange('maf-ad-' + state.seq, 'twitch-maf-ad', date(state.seq), 'PLANNED-DURATION=60.000,END-ON-NEXT=YES,X-TTV-MAF-AD-PRIMARY-POD="6"'));
        if (state.unmarked && !ads) lines.push(dateRange('renamed-' + state.seq, 'twitch-renamed-ad', date(state.seq), 'DURATION=30.000'));
        // A stitched ad as Twitch writes it (ryanbr's captures of 1-2 Dec 2026): where the ad starts, its DATERANGE, the
        // source switching to the ad (and back to live after it), a quartile line per ad segment, and a discontinuity at
        // each change between live and ad.
        const adStart = indexes.find(stitched);
        for (const k of indexes) {
            const at = date(state.seq + k);
            const enters = stitched(k) && !(k > 0 && stitched(k - 1)), leaves = k > 0 && stitched(k - 1) && !stitched(k);
            if (enters) {
                lines.push(stitchedAd(state.seq + k, at, { roll: adsFirst || state.openingAd ? 'PREROLL' : 'MIDROLL' }), streamSource(state.seq + k, at, 'Amazon|fixture'));
            }
            if (leaves) lines.push(streamSource(state.seq + k, at, 'live'));
            if (stitched(k)) {
                const quartile = Math.min(k - adStart, 4);
                lines.push(dateRange('quartile-' + (state.seq + k) + '-' + quartile, 'twitch-ad-quartile', at, 'DURATION=2.000,X-TV-TWITCH-AD-QUARTILE="' + quartile + '"'));
            }
            if ((enters && k > 0) || leaves) lines.push('#EXT-X-DISCONTINUITY');
            const ad = adSegment(k);
            lines.push('#EXT-X-PROGRAM-DATE-TIME:' + new Date(Date.parse(at) + skewMs).toISOString());
            lines.push(ad ? '#EXTINF:2.000,Amazon|fixture' : '#EXTINF:2.000,live');
            lines.push(EDGE + (ad ? 'ad-' : 'live-') + (state.seq + k) + ext);
        }
        // Low latency: the next two segments, announced ahead. The player fetches them before they are listed, so during
        // a break they are ad segments too. lookAhead false: a channel without low latency (39.0.0, live-table.cjs).
        for (let k = count; lookAhead && k < count + 2; k++) {
            lines.push('#EXT-X-TWITCH-PREFETCH:' + EDGE + (adSegment(count - 1) ? 'ad-' : 'live-') + (state.seq + k) + ext);
        }
        return lines.join('\n') + '\n';
    };
    // The playlist of a held break (heldBreak above) at the moment state.seq, whose normal window is state.seq to
    // state.seq + 3. behind: as for media().
    const heldMedia = ({ behind = 0, backup = false } = {}) => {
        const { hold, marker = true, lookAhead = 'twitch' } = state.heldBreak;
        const ads = backup && state.heldBreak.backupAds || state.heldBreak.ads;
        const adOf = n => ads.findIndex(([from, length]) => n >= from && n < from + length);
        const start = ads[0][0];
        const end = ads[ads.length - 1][0] + ads[ads.length - 1][1];// the first live segment after the last ad
        const last = state.seq + 3;
        const first = last < end + hold && state.seq > start ? start : state.seq;
        const source = (n, a) => streamSource(n, date(n), a === -1 ? 'live' : 'Amazon|fixture-' + a);
        // Twitch leaves EXT-X-TWITCH-LIVE-SEQUENCE out while the window opens on an ad, and writes it before the first
        // live segment after the ads instead.
        const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:' + (first - behind),
            ...(adOf(first) === -1 ? ['#EXT-X-TWITCH-LIVE-SEQUENCE:' + first] : []),
            '#EXT-X-TWITCH-ELAPSED-SECS:' + (first * 2) + '.000', '#EXT-X-TWITCH-TOTAL-SECS:' + (last * 2 + 30) + '.000',
            ...playlistHead(state.seq, source(first, adOf(first)))];
        for (let n = first; n <= last; n++) {
            const a = adOf(n);
            const at = date(n);
            if (a !== -1 && n === ads[a][0]) {
                lines.push(stitchedAd(n, at, { seconds: ads[a][1] * 2, podLength: ads.length, position: a }));
                if (n > first) lines.push(source(n, a));
                lines.push('#EXT-X-DISCONTINUITY');
            }
            if (a !== -1) lines.push(dateRange('quartile-' + n, 'twitch-ad-quartile', at, 'DURATION=2.000,X-TV-TWITCH-AD-QUARTILE="' + Math.min(n - ads[a][0], 4) + '"'));
            if (a === -1 && n > first && adOf(n - 1) !== -1) {
                if (marker) lines.push(source(n, -1));
                lines.push('#EXT-X-DISCONTINUITY', '#EXT-X-TWITCH-LIVE-SEQUENCE:' + n);
            }
            lines.push('#EXT-X-PROGRAM-DATE-TIME:' + at, a === -1 ? '#EXTINF:2.000,live' : '#EXTINF:2.000,Amazon|fixture-' + a, EDGE + (a === -1 ? 'live-' : 'ad-') + n + '.ts');
        }
        // The look-ahead (#EXT-X-TWITCH-PREFETCH) as in ryanbr's 4 captures of 2-3 Dec 2026: a change of source inside it is
        // written as in the list itself. Before the first live segment after the ads: the source back to live, a cut and
        // its live number. Before an ad's first segment: its DATERANGE, the source switching to it, its first quartile and a
        // cut (each capture, one poll before the break). So a live segment announced ahead always has its number, and an ad
        // announced ahead never has one.
        // lookAhead 'unnumbered' (the fake's form before 39.7.0, kept as a harder case): the prefetch lines first, unnumbered
        // across the change, then the ad's lines after them.
        const twitchForm = lookAhead !== 'unnumbered';
        if (!twitchForm && marker && last === end - 1) lines.push(source(end, -1));
        for (let n = last + 1; n <= last + 2; n++) {
            const a = adOf(n);
            if (twitchForm && a === -1 && adOf(n - 1) !== -1) {
                if (marker) lines.push(source(n, -1));
                lines.push('#EXT-X-DISCONTINUITY', '#EXT-X-TWITCH-LIVE-SEQUENCE:' + n);
            } else if (twitchForm && a !== -1 && n === ads[a][0]) {
                const at = date(n);
                lines.push(stitchedAd(n, at, { seconds: ads[a][1] * 2, podLength: ads.length, position: a }), source(n, a),
                    dateRange('quartile-' + n, 'twitch-ad-quartile', at, 'DURATION=2.000,X-TV-TWITCH-AD-QUARTILE="0"'), '#EXT-X-DISCONTINUITY');
            }
            lines.push('#EXT-X-TWITCH-PREFETCH:' + EDGE + (a === -1 ? 'live-' : 'ad-') + n + '.ts');
        }
        const next = ads.findIndex(([from]) => from === last + 1);
        if (!twitchForm && next !== -1) {
            const at = date(last + 1);
            lines.push(stitchedAd(last + 1, at, { seconds: ads[next][1] * 2, podLength: ads.length, position: next }), source(last + 1, next),
                dateRange('quartile-' + (last + 1), 'twitch-ad-quartile', at, 'DURATION=2.000,X-TV-TWITCH-AD-QUARTILE="0"'));
        }
        return lines.join('\n') + '\n';
    };
    // Cold opening with a shared broadcast clock. The first page in the recorded
    // pre-rolls had four ad segments. Durations are in ms, zero means already live.
    // Neither concurrent reads nor the player's own retry timer advance this clock.
    let opening;
    function startPreRoll({ pageMs = 20000, backupMs = 22000, sessionMs = {}, fmp4 = false, lookAhead = !fmp4, retained = fmp4 } = {}) {
        const start = state.seq;
        let elapsed = 0;
        opening = { start, backupMs, lengths: { page: pageMs, 'page-360': pageMs, ...sessionMs }, fmp4, lookAhead, retained };
        return ms => {
            assert.ok(Number.isSafeInteger(ms) && ms >= 0);
            elapsed += ms;
            state.seq = start + Math.floor(elapsed / 2000);
        };
    }
    const openingMedia = type => {
        const { start, backupMs, lengths, fmp4, lookAhead, retained } = opening;
        const duration = lengths[type] ?? backupMs;
        const end = start + Math.floor(duration / 2000);
        // Twitch also retained the initial short ad window on a transport
        // stream without EXT-X-MAP. This is independent of the container.
        const last = state.seq + 3;
        const first = retained && last < end ? start : state.seq;
        const lines = ['#EXTM3U', '#EXT-X-VERSION:' + (fmp4 ? 6 : 3), '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:' + first];
        const head = playlistHead(first, streamSource(first, date(first), first < end ? 'Amazon|fixture' : 'live'));
        if (first < end) {
            // A fractional lead-in precedes the first full segment in this model.
            const at = new Date(Date.parse(date(end)) - duration).toISOString();
            head.splice(2, 0, stitchedAd(type + '-' + start, at, { seconds: duration / 1000, roll: 'PREROLL' }));
        } else lines.push('#EXT-X-TWITCH-LIVE-SEQUENCE:' + first);
        lines.push(...head);
        const init = kind => '#EXT-X-MAP:URI="' + EDGE + 'init-' + kind + '.mp4"';
        // Model the return as in heldMedia, including a change of source inside
        // the two hints. A live hint is not yet a playable EXTINF segment.
        for (let n = first; n <= last + (lookAhead ? 2 : 0); n++) {
            // Both captured openings had additional ranges before segments 0 and 3.
            // Their classes were not recorded. Only their positions and lengths are known.
            if (retained && n < end && (n === start || n === start + 3)) {
                lines.push(dateRange('range-' + n, 'fixture-range', date(n), 'DURATION=2.000'));
            }
            if ((retained || fmp4) && n === first) lines.push('#EXT-X-DISCONTINUITY');
            if (fmp4 && n === first) lines.push(init(n < end ? 'ad' : 'live'));
            if (n === end && n > first) {
                lines.push(streamSource(n, date(n), 'live'), '#EXT-X-DISCONTINUITY', '#EXT-X-TWITCH-LIVE-SEQUENCE:' + n);
                if (fmp4) lines.push(init('live'));
            }
            const url = EDGE + (n < end ? 'ad-' : 'live-') + n + (fmp4 ? '.mp4' : '.ts');
            if (n <= last) lines.push('#EXT-X-PROGRAM-DATE-TIME:' + date(n),
                n < end ? '#EXTINF:2.000,Amazon|fixture' : '#EXTINF:2.000,live', url);
            else lines.push('#EXT-X-TWITCH-PREFETCH:' + url);
        }
        return lines.join('\n') + '\n';
    };
    // Media playlists the engine never registered (38.1.0): a stray live one and a VOD, both with an ad, and the
    // variants of a mini-player (picture-by-picture) master.
    const untrackedMedia = name => name === 'vod' ? media({ ads: true }) + '#EXT-X-ENDLIST\n' : media({ ads: true });
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    async function handle(route) {
        const request = route.request();
        const url = new URL(request.url());
        const reply = (body, contentType = 'application/vnd.apple.mpegurl', status = 200) =>
            route.fulfill({ status, contentType, body, headers: { 'Access-Control-Allow-Origin': '*' } }).catch(() => {});
        if (request.isNavigationRequest()) return reply(handle.page || '<!doctype html><title>Fake Twitch</title>', 'text/html');
        if (url.hostname === 'usher.ttvnw.net' && url.pathname.startsWith('/vod/')) return reply(vodMaster());
        if (url.href.startsWith(VOD_WEAVER)) {
            // Observed on Twitch with a signed-in viewer. Polling the same
            // URL always gives 15 ads. Only advancing t gives the next set.
            if (url.pathname.endsWith('/rolling-vod.m3u8')) {
                const resume = [url.searchParams.get('seek'), url.searchParams.get('t'), url.searchParams.get('token')];
                (state.vodRequests ??= []).push(resume);
                const next = resume[0] === 'false' && resume[1] === '30.030000' && resume[2] === 'vod';
                return reply(vodMedia(next ? {first:15, previousAds:15, ads:1, after:3, adSeconds:2.002} :
                    {ads:15, after:0, adSeconds:2.002}));
            }
            return reply(vodMedia(state.vod));
        }
        if (url.hostname === 'usher.ttvnw.net') {
            const v2 = url.pathname.startsWith('/api/v2/');
            if (url.searchParams.get('player_type') === 'picture-by-picture') return reply(master('pbyp', v2));
            // A backup's token is 'backup-' + its player type; its master's variants carry it, as each token has its own.
            const token = url.searchParams.get('token') || '';
            const backup = token.startsWith('backup-');
            const asked = { v2, backup, session: url.searchParams.get('play_session_id'), p: url.searchParams.get('p') };
            state.usher.push(asked);
            if (token.includes('"forbidden":true')) return reply('', 'text/plain', 403);
            if (backup && state.fail.backupUsher) return reply('', 'text/plain', state.fail.backupUsher);
            if (backup && state.fail.hangUsher && token === 'backup-' + state.fail.hangUsher) await wait(60000);
            const body = master(backup ? token : 'main', v2);
            asked.serverTime = state.serverTime;
            return reply(body);
        }
        if (url.href.startsWith(WEAVER)) {
            const untracked = url.pathname.match(/\/(stray|vod|pbyp)-/)?.[1];
            if (untracked) return reply(untrackedMedia(untracked));
            const backup = url.pathname.includes('/backup-');
            if (backup && state.fail.backupMedia) return reply('', 'text/plain', state.fail.backupMedia);
            if (backup && state.fail.emptyMedia && url.pathname.includes('/backup-' + state.fail.emptyMedia + '-')) {
                return reply('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n');
            }
            if (backup && state.fail.network && url.pathname.includes('/backup-' + state.fail.network + '-')) return route.abort('failed');
            if (backup && state.fail.hangMedia && url.pathname.includes('/backup-' + state.fail.hangMedia + '-')) await wait(60000);
            if (!backup && state.fail.hangMainOnce) {
                state.fail.hangMainOnce = false;
                await wait(60000);
            }
            if (!backup && state.nextMainBody !== null) { const body = state.nextMainBody; state.nextMainBody = null; return reply(body); }
            if (!opening && !(state.heldBreak && backup)) state.seq += 1;
            const backupType = backup ? url.pathname.match(/\/backup-([a-z_]+(?:-(?:android|ios|account))?)-/)?.[1] : '';
            const backupAds = state.backupAds && (!state.backupAdsTypes || state.backupAdsTypes.includes(backupType));
            let body = opening ? openingMedia(backup ? backupType : url.pathname.includes('-360p30.') ? 'page-360' : 'page')
                : state.heldBreak && (!backup || state.heldBreak.backups) ? heldMedia({ behind: backup ? state.backupBehind : 0, backup })
                : backup ? media({ ads: backupAds, behind: state.backupBehind, skewMs: state.backupSkewMs })
                : media({ ads: state.mainAds && !(state.cleanOpening360 && url.pathname.includes('-360p30.')), held: state.heldAds, adsFrom: state.mainAdsFrom, adsFirst: state.adsFirst, lookAhead: state.mainLookAhead });
            if (state.withoutLiveNumbers) body = body.replace(/^#EXT-X-TWITCH-LIVE-SEQUENCE:.*\n/gm, '');
            state.served[url.href] = body;
            if (backup && state.backupDelayMs) await wait(state.backupDelayMs);
            return reply(body);
        }
        if (url.hostname === 'gql.twitch.tv') {
            let playerType = '', platform = '';
            try { ({ playerType = '', platform = '' } = JSON.parse(request.postData() || '{}')?.variables || {}); } catch {}
            const headers = request.headers();
            state.gql.push(playerType);
            state.gqlPlatforms.push(platform);
            state.gqlAuth.push(headers['authorization'] || '');
            state.gqlHeaders.push(headers);
            if (state.fail.anonymous && !headers['authorization']) {
                if (state.anonymousDelayMs) await wait(state.anonymousDelayMs);
                if (state.fail.anonymous === 'forbidden') {
                    return reply(JSON.stringify({ data: { streamPlaybackAccessToken: { value: '{"authorization":{"forbidden":true,"reason":"fixture"}}', signature: 'fixture' } } }), 'application/json');
                }
                return reply('{"error":"fixture"}', 'application/json', state.fail.anonymous);
            }
            const failure = state.fail.gql[playerType] ?? state.fail.gql['*'];
            if (failure === 'slow') await wait(7000);
            else if (failure === 204) return reply('', 'application/json', 204);
            else if (failure) return reply('{"error":"fixture"}', 'application/json', failure);
            // 40.0.25: fail.account = HTTP status of the Android site token asked with the login. slowTokens = delay by session.
            const account = playerType === 'site' && platform === 'android' && !!headers['authorization'];
            if (account && state.fail.account) return reply('{"error":"fixture"}', 'application/json', state.fail.account);
            const session = account ? 'site-account' : playerType === 'site' && (platform === 'android' || platform === 'ios') ? 'site-' + platform : playerType;
            if (state.slowTokens?.[session]) await wait(state.slowTokens[session]);
            return reply(JSON.stringify({ data: { streamPlaybackAccessToken: { value: state.pageToken?.(playerType) || 'backup-' + session, signature: 'fixture' } } }), 'application/json');
        }
        if (url.href.startsWith(EDGE)) return reply('', url.pathname.endsWith('.mp4') ? 'video/mp4' : 'video/mp2t');
        state.unknown.push(url.origin + url.pathname);
        return reply('', 'text/plain', 404);
    }
    return { state, handle, startPreRoll };
}

// The fake player worker, created from a blob URL as Twitch does, so the script's Worker hook rebuilds it with the
// engine. It plays the player's part: reads the master playlist, then fetches the media playlist on each poll (one,
// several at once, or on a timer), downloads segments on demand, and can post a message to the page as the engine would.
const fakeWorkerCode = `
const master = async () => {
    if (!self.mediaUrl) {
        const text = await (await fetch(self.usherUrl || ${JSON.stringify(USHER)})).text();
        self.mediaUrl = text.split('\\n').find(line => line.startsWith('https://') && line.includes(self.variant || '-chunked.'));
    }
    return self.mediaUrl;
};
const pollOnce = async () => {
    const url = await master();
    const text = await (await fetch(url)).text();
    return { key: 'fixture-playlist', url, text };
};
self.addEventListener('message', async (event) => {
    const data = event.data || {};
    // Each answer carries the number of the request it answers: a slow poll the test did not wait for cannot answer the
    // next one.
    const postMessage = message => self.postMessage(Object.assign(message, { id: data.id }));
    if (data.key === 'fixture-segments') {
        const out = [];
        for (const url of data.urls) {
            try {
                const response = await fetch(url);
                const body = await response.blob();
                out.push({ url, type: response.headers.get('content-type') || body.type, size: body.size });
            } catch (err) {
                out.push({ url, type: 'error: ' + String(err && err.message || err), size: 0 });
            }
        }
        postMessage({ key: 'fixture-segments', out });
    } else if (data.key === 'fixture-fetch') {
        try {
            postMessage({ key: 'fixture-fetched', text: await (await fetch(data.url)).text() });
        } catch (err) {
            postMessage({ key: 'fixture-error', text: String(err && err.message || err) });
        }
    } else if (data.key === 'fixture-poll') {
        try { postMessage(await pollOnce()); } catch (err) { postMessage({ key: 'fixture-error', text: String(err && err.message || err) }); }
    } else if (data.key === 'fixture-poll-many') {
        // Polls that overlap, as when a backup search outlasts the player's next poll.
        const settled = await Promise.allSettled(Array.from({ length: data.count }, () => pollOnce()));
        postMessage({ key: 'fixture-polled', results: settled.map(s => s.status === 'fulfilled' ? s.value.text : 'error: ' + s.reason) });
    } else if (data.key === 'fixture-autopoll') {
        clearInterval(self.autoPoll);
        if (data.ms) self.autoPoll = setInterval(() => { pollOnce().catch(() => {}); }, data.ms);
    } else if (data.key === 'fixture-use') {
        // The variant the player plays (e.g. the HEVC one of an enhanced channel) and the master address it asks, read
        // on the next poll. Each one is changed only when given: choosing the address keeps the variant.
        if ('variant' in data) self.variant = data.variant;
        if ('usher' in data) self.usherUrl = data.usher;
        self.mediaUrl = null;
        postMessage({ key: 'fixture-used' });
    } else if (data.key === 'fixture-throw') {
        // Twitch's WASM player throwing inside its worker (field logs: "RuntimeError: index out of bounds"): the page
        // gets an error event on the Worker, while this worker may well keep polling.
        setTimeout(() => { throw new Error('RuntimeError: index out of bounds (fixture)'); }, 0);
    } else if (data.key === 'fixture-post') {
        self.postMessage(data.message);
    }
});`;

const segments = text => text.split('\n').filter(l => l.startsWith('https://'));
// The segments announced ahead (#EXT-X-TWITCH-PREFETCH), which the player fetches too.
const prefetches = text => text.split('\n').filter(l => l.startsWith('#EXT-X-TWITCH-PREFETCH:')).map(l => l.slice('#EXT-X-TWITCH-PREFETCH:'.length).trim());
const allLive = text => segments(text).length > 0 && segments(text).every(s => s.includes('/live-'));
const sequenceOf = (text, tag = 'MEDIA-SEQUENCE') => Number(text.match(new RegExp('#EXT-X-' + tag + ':(\\d+)'))?.[1]);
// The backup body the fake served for a playlist the player received (same segments).
const servedBackupFor = (twitch, text) => Object.entries(twitch.state.served)
    .find(([url, body]) => url.includes('/backup-') && segments(body).join() === segments(text).join())?.[1];

// A page of the fake Twitch with the userscript. before: scripts run before it (another vaft, a hidden tab...);
// page: the HTML of the channel page (default: empty), whose own script may build a fake player; worker: create the
// fake player worker from the test (live-engine) instead of the page (page-player).
async function openFakeTwitch(browser, script, { storage = {}, before = [], page: html = null, worker = true } = {}) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const twitch = fakeTwitch();
    twitch.handle.page = html;
    await context.route('**/*', twitch.handle);
    // This local site serves every request itself. The host network can go down during a
    // run, independently of the simulated player. Drive its online flag from the fixture.
    await context.addInitScript(() => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    });
    // The test's localStorage values (40.0.0: the table is the only engine, no switch for it).
    await context.addInitScript(values => { for (const [k, v] of Object.entries(values)) localStorage.setItem(k, v); }, { ...storage });
    for (const content of before) await context.addInitScript({ content });
    await context.addInitScript({ content: script });
    const page = await context.newPage();
    // Console text is "%cTAB40 · MATTEO12SA%c %s <tag style> <line style> <text>": the text is the last argument.
    const consoleLines = [];
    const waiters = [];
    page.on('console', async m => {
        if (!m.text().startsWith('%cTAB40 · MATTEO12SA%c %s')) return;
        const args = m.args();
        let line;
        try { line = String(await args[args.length - 1].jsonValue()); } catch { return; }
        consoleLines.push(line);
        for (const w of [...waiters]) if (w.pattern.test(line)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(true); }
    });
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message));
    await page.goto('https://www.twitch.tv/' + CHANNEL);
    if (worker) {
        await page.evaluate(({ code, asURL }) => {
            const address = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
            const w = new Worker(asURL ? new URL(address) : address);
            window.__fixture = { worker: w, messages: [] };
            w.addEventListener('message', e => window.__fixture.messages.push(e.data));
        }, { code: fakeWorkerCode, asURL: worker === 'URL' });
    }
    await page.waitForFunction(() => window.__fixture && window.__fixture.worker);
    const ask = (message, answers, ms = 15000) => page.evaluate(({ message, answers, ms }) => new Promise(resolve => {
        const { worker } = window.__fixture;
        // Only the answer to this request: one the test did not wait for (a slow poll) may arrive meanwhile.
        const id = window.__fixture.asked = (window.__fixture.asked || 0) + 1;
        const done = e => {
            if (!answers.includes(e.data?.key) || e.data.id !== id) return;
            worker.removeEventListener('message', done);
            resolve(e.data);
        };
        worker.addEventListener('message', done);
        worker.postMessage(Object.assign({}, message, { id }));
        // A worker the engine broke never answers: give up with an answer the checks can report.
        setTimeout(() => { worker.removeEventListener('message', done); resolve({ key: 'fixture-timeout', text: 'no answer from the player worker in ' + ms / 1000 + ' s', out: [] }); }, ms);
    }), { message, answers, ms });
    const fake = {
        twitch, page, context, consoleLines, pageErrors, ask,
        async setOffline(offline) {
            await context.setOffline(offline);
            await page.evaluate(value => {
                Object.defineProperty(navigator, 'onLine', { configurable: true, value: !value });
            }, offline);
        },
        poll: (ms) => ask({ key: 'fixture-poll' }, ['fixture-playlist', 'fixture-error'], ms),
        pollMany: count => ask({ key: 'fixture-poll-many', count }, ['fixture-polled']),
        useVariant: variant => ask({ key: 'fixture-use', variant }, ['fixture-used']),
        // The master address the player asks from the next poll on (USHER_V1: the older address).
        useMaster: usher => ask({ key: 'fixture-use', usher }, ['fixture-used']),
        autoPoll: ms => page.evaluate(ms => window.__fixture.worker.postMessage({ key: 'fixture-autopoll', ms }), ms),
        // Twitch's WASM player throwing inside its worker: the page gets an error event, the worker keeps running.
        throwInWorker: () => page.evaluate(() => window.__fixture.worker.postMessage({ key: 'fixture-throw' })),
        // As if the engine had sent this message to the page.
        postAsEngine: message => page.evaluate(message => window.__fixture.worker.postMessage({ key: 'fixture-post', message }), message),
        // A request of the player worker for any URL (38.1.0: playlists the engine never registered).
        fetchText: url => ask({ key: 'fixture-fetch', url }, ['fixture-fetched', 'fixture-error']),
        // What the player gets for each segment: the server's answer, or the engine's blank video for an ad segment.
        download: async urls => (await ask({ key: 'fixture-segments', urls }, ['fixture-segments'])).out,
        // Messages the engine sent to the page, from the given index on (each phase looks at its own).
        messages: (from = 0) => page.evaluate(from => window.__fixture.messages.slice(from)
            .filter(m => !String(m?.key).startsWith('fixture-')).map(m => ({ key: m.key, hasAds: m.hasAds, kind: m.kind, keepPlace: m.keepPlace, allBackupsAdLaden: m.allBackupsAdLaden, isStrippingAdSegments: m.isStrippingAdSegments, activeBackupPlayerType: m.activeBackupPlayerType })), from),
        messageCount: () => page.evaluate(() => window.__fixture.messages.length),
        pause: ms => page.waitForTimeout(ms),
        // Console lines arrive asynchronously: resolves true when one matches, false after the delay.
        waitForLine: (pattern, ms = 3000) => consoleLines.some(l => pattern.test(l)) ? Promise.resolve(true) : new Promise(resolve => {
            const waiter = { pattern, resolve };
            waiters.push(waiter);
            setTimeout(() => { const i = waiters.indexOf(waiter); if (i !== -1) { waiters.splice(i, 1); resolve(false); } }, ms);
        }),
        expectLine: async (pattern, ms) => assert.ok(await fake.waitForLine(pattern, ms), 'console line ' + pattern + ' expected; console:\n' + consoleLines.join('\n')),
        // Polls like the player until the engine asks for the end-of-break reload (null after 20 polls).
        pollUntilBreakEnds: async () => {
            const from = await fake.messageCount();
            for (let i = 0; i < 20; i++) {
                await fake.pause(400);
                await fake.poll();
                if ((await fake.messages(from)).some(m => m.key === 'ReloadPlayer')) return from;
            }
            return null;
        },
        // The engine's own state in the player's worker (its top-level names), for the memory checks.
        inWorker: async (fn, arg) => {
            const worker = page.workers().find(w => w.url().startsWith('blob:'));
            return worker ? worker.evaluate(fn, arg) : undefined;
        },
        close: () => context.close()
    };
    return fake;
}

module.exports = { CHANNEL, WEAVER, USHER, USHER_V1, USHER_VOD, VOD_WEAVER, vodMaster, vodMedia, fakeTwitch, fakeWorkerCode, openFakeTwitch, segments, prefetches, allLive, sequenceOf, servedBackupFor };
