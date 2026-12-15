'use strict';
// 39.1.0: exercise the actual functions in the shipped file. No network or real delays.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { legacySource } = require('./helpers.cjs');

const source = [...legacySource.matchAll(/^    (?:async )?function \w+\([^\n]*\) \{\n[\s\S]*?^    \}$/gm)]
    .map(m => m[0]).join('\n');
const media = 'https://fixture.invalid/live.m3u8?version=1';
const master = 'https://fixture.invalid/api/channel/hls/test.m3u8?token=test';
const variant = (resolution, fps, url) => '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=' +
    resolution + ',FRAME-RATE=' + fps + ',CODECS="avc1.4d"\n' + url + '\n';
const playlist = (n, count = 3) => '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:' + n + '\n#EXT-X-TWITCH-LIVE-SEQUENCE:' + n +
    '\n' + Array.from({ length: count }, (_, k) => '#EXTINF:2,live\nhttps://fixture.invalid/' + (n + k) + '.ts\n').join('');
function engine() {
    let now = 1800000000000;
    class Clock extends Date { static now() { return now; } }
    const messages = [];
    const scope = vm.createContext({ Date: Clock, Blob, Request, Headers, Response, URL, AbortController, atob,
        setTimeout, clearTimeout, postMessage: m => messages.push(m), messages,
        location: { href: 'https://www.twitch.tv/test' } });
    vm.runInContext(source + '\ndeclareOptions(globalThis);', scope);
    scope.WarmBackupTypes = [];
    scope.vaftLog = () => {};
    scope.postTwitchWorkerMessage = () => {};
    scope.advance = ms => { now += ms; };
    scope.fetch = async () => { throw Error('unplanned request'); };
    scope.window = scope;
    const stream = scope.createStreamInfo('test', '', '');
    scope.StreamInfos.test = scope.StreamInfosByUrl[media] = stream;
    stream.Urls[media] = { Codecs: 'avc1.4d', Resolution: '1920x1080', FrameRate: 60 };
    return { scope, stream, lane: scope.tableLane(stream, media) };
}

test('prefer 720p30 over 360p60 for a 1080p60 player, fps still breaks ties', () => {
    const { scope, stream } = engine();
    const text = '#EXTM3U\n' + variant('640x360', 60, 'low') + variant('1280x720', 30, 'better');
    assert.equal(scope.tablePickVariant(text, stream.Urls[media]).url, 'better');
    assert.equal(scope.tablePickVariant(text + variant('1280x720', 60, 'best'), stream.Urls[media]).url, 'best');
});

// 39.1.1: end-of-break races and enhanced-only players.
test('a late token must not start a master request after the session is discarded', async () => {
    const { scope, stream } = engine();
    let release, reads = 0;
    scope.getAccessToken = () => new Promise(resolve => { release = resolve; });
    const pending = scope.openBackupSession(stream, 'site', async () => {
        reads++;
        return new Response('#EXTM3U\n' + variant('1920x1080', 60, media));
    });
    scope.tableBreakEnded(stream, scope.Date.now());
    release(Response.json({ streamPlaybackAccessToken: { value: 'sample', signature: 'sample' } }));
    assert.equal(await pending, null);
    assert.equal(reads, 0);
});

function backupFixture(codecs = 'avc1.4d') {
    const context = engine();
    const { scope, stream, lane } = context;
    stream.IsShowingAd = lane.breakActive = true;
    stream.Urls[media].Codecs = codecs;
    lane.mainSeenAt = scope.Date.now();
    scope.BackupPlayerTypes = ['mobile_feed', 'site'];
    scope.PreferLowQualityBackup = false;
    for (const type of scope.BackupPlayerTypes) {
        stream.BackupEncodingsM3U8Cache[type] = '#EXTM3U\n' + variant('1920x1080', 60, type);
        stream.BackupSessionStartedAt[type] = scope.Date.now();
    }
    scope.setTimeout = (fn, ms) => {
        if (ms === 1000 || ms === 500) {
            scope.advance(ms);
            queueMicrotask(fn);
        }
    };
    return context;
}

const adTag = '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"\n';
const commercial = '#EXTINF:2,Amazon|fixture\nhttps://fixture.invalid/ad.ts\n';

for (const codec of ['hvc1.1.6.L150.B0', 'av01.0.12M.08']) {
    test('enhanced-only player keeps checking its compatible stream after an ad on that stream: ' + codec, async () => {
        const { scope, stream, lane } = backupFixture(codec);
        lane.mainEdge = 82;
        stream.BackupEncodingsM3U8Cache.mobile_feed = stream.BackupEncodingsM3U8Cache.mobile_feed.replace('avc1.4d', codec);
        assert.ok(!stream.ModifiedM3U8);
        let polls = 0;
        await scope.tablePollBackup(stream, lane, async url => {
            assert.equal(url, 'mobile_feed');
            return new Response(++polls === 1 ? '#EXTM3U\n' + adTag + commercial : playlist(80));
        });
        assert.ok(lane.rows.get(80)?.backup);
        assert.equal(lane.backup.playerType, 'mobile_feed');
        assert.equal(scope.messages.length, 0);
    });
}

test('a backup with unmarked ads at its tail yields without waiting six seconds', async () => {
    const { scope, stream, lane } = backupFixture();
    lane.mainEdge = 122;
    let first = 0;
    await scope.tablePollBackup(stream, lane, async url => {
        if (url === 'site') return new Response(playlist(120));
        first++;
        return new Response(playlist(100) + commercial);
    });
    assert.equal(first, 1);
    assert.equal(lane.backup.playerType, 'site');
    assert.ok(lane.rows.get(120)?.backup);
});

test('a finished ad still listed before two live segments does not discard a clean backup', async () => {
    const { scope, stream, lane } = backupFixture();
    lane.mainEdge = 41;
    const urls = new Set();
    await scope.tablePollBackup(stream, lane, async url => {
        urls.add(url);
        return new Response(playlist(40, 2).replace('#EXT-X-TWITCH-LIVE-SEQUENCE:', adTag + commercial + '#EXT-X-TWITCH-LIVE-SEQUENCE:'));
    });
    assert.deepEqual([...urls], ['mobile_feed']);
    assert.equal(lane.backup.playerType, 'mobile_feed');
    assert.ok(lane.rows.get(41)?.backup);
});

// 39.2.1: verify effects of filtering, not just the input labels.
for (const table of [true, false]) {
    test('no unsolicited opening-ad segment read, table=' + table, async () => {
        const { scope } = engine();
        scope.LiveTable = table;
        scope.tablePollBackup = () => {};
        scope.BackupPlayerTypes = [];
        scope.PreferLowQualityBackup = false;
        const reads = [];
        scope.fetch = async url => { reads.push(url); return new Response(''); };
        const text = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n' + adTag + commercial;
        await scope.processPlaylist(media, text, scope.fetch);
        assert.deepEqual(reads, []);
    });
}

test('CUE-OUT and CUE-IN override a misleading live title and restore the following live numbers', () => {
    const { scope, lane } = engine();
    const text = playlist(40, 1) + '#EXT-X-CUE-OUT:2\n#EXTINF:2,live\nhttps://fixture.invalid/ad.ts\n' +
        '#EXT-X-CUE-IN\n#EXT-X-TWITCH-LIVE-SEQUENCE:42\n#EXTINF:2,live\nhttps://fixture.invalid/42.ts\n';
    const parsed = scope.tableParse(text);
    assert.deepEqual(Array.from(parsed.items, item => item.n), [40, null, 42]);
    assert.ok(scope.tableInBreak(parsed));
    scope.tableAbsorbBlanks(lane, parsed, scope.Date.now());
    assert.deepEqual([...scope.AdSegmentCache.keys()], ['https://fixture.invalid/ad.ts']);
    const resumed = scope.tableParse(text + '#EXTINF:2,live\nhttps://fixture.invalid/43.ts\n');
    assert.equal(scope.tableInBreak(resumed), false);
    assert.equal(resumed.lastLive.n, 43);
});

test('repeated EXTINF lines reuse only duration and title, including CRLF and intervening ad cues', () => {
    const {scope} = engine();
    const lines = [
        '#EXTM3U','#EXT-X-MEDIA-SEQUENCE:40','#EXT-X-TWITCH-LIVE-SEQUENCE:40',
        '#EXT-X-PROGRAM-DATE-TIME:2026-12-13T10:00:00.000Z',
        '#EXTINF:1.75,live','a.ts','#EXTINF:1.75,live','b.ts',
        '#EXT-X-CUE-OUT:1.75','#EXTINF:1.75,live','ad.ts',
        '#EXT-X-CUE-IN','#EXT-X-TWITCH-LIVE-SEQUENCE:43',
        '#EXTINF:1.75,live','c.ts','#EXTINF:2.5,live','d.ts',
        '#EXTINF:2.5,Amazon|fixture','other.ts','#EXTINF:1.1','unknown.ts'
    ];
    for (const delimiter of ['\n','\r\n']) {
        const parsed=scope.tableParse(lines.join(delimiter));
        assert.deepEqual(Array.from(parsed.items, x=>x.n),[40,41,null,43,44,null,null]);
        assert.deepEqual(Array.from(parsed.items, x=>x.dur),[1.75,1.75,1.75,1.75,2.5,2.5,1.1]);
        assert.equal(parsed.items[0].pdt, Date.parse('2026-12-13T10:00:00.000Z'));
        assert.ok(Number.isNaN(parsed.items[1].pdt));
        assert.equal(parsed.liveAfterAds,0);
        assert.equal(parsed.hasAdSegment,true);
    }
});

test('unsafe sequence values cannot get stuck in the numbered table', () => {
    const {scope, lane} = engine();
    const last = Number.MAX_SAFE_INTEGER;
    const parsed = scope.tableParse(playlist(last, 2));
    assert.equal(parsed.unnumberedLive,true);
    assert.ok(parsed.items.every(item => item.n === null || Number.isSafeInteger(item.n)));
    const hinted = scope.tableParse(playlist(last, 1) + '#EXT-X-TWITCH-PREFETCH:https://fixture.invalid/next.ts\n');
    assert.ok(hinted.items.every(item => item.n === null || Number.isSafeInteger(item.n)));
    for (const n of ['99oops','-20','9007199254740992','1e20']) {
        const input = playlist(1,1).replace('MEDIA-SEQUENCE:1','MEDIA-SEQUENCE:'+n);
        assert.equal(scope.tableParse(input).mediaSequence,null);
    }
    const blanks = scope.tableParse(playlist(last, 1) + commercial);
    scope.tableAbsorbBlanks(lane,blanks,scope.Date.now());
    assert.equal(lane.blanks.size,0);
    assert.ok(scope.AdSegmentCache.has('https://fixture.invalid/ad.ts'));
});

test('a lone live segment can be read but cannot end the break or expose speculative look-ahead', async () => {
    const {scope,stream,lane} = engine();
    stream.TableActive = stream.IsShowingAd = lane.breakActive = lane.backupDelivered = true;
    stream.AllBackupsAdLaden = true;
    lane.backupPolling = true;
    const first = playlist(40,1)+adTag+commercial;
    await scope.processPlaylist(media,first,scope.fetch);
    assert.equal(lane.pick.get(41),'blank');
    const tail = first+'#EXT-X-TWITCH-LIVE-SEQUENCE:42\n#EXTINF:2,live\nhttps://fixture.invalid/42.ts\n';
    for (let i=0;i<2;i++) {
        const out = await scope.processPlaylist(media,tail+'#EXT-X-TWITCH-PREFETCH:https://fixture.invalid/unknown.ts\n',scope.fetch);
        assert.match(out,/\/42\.ts\n/);
        assert.doesNotMatch(out,/unknown\.ts/);
        assert.ok(stream.IsShowingAd && lane.breakActive);
        assert.ok(scope.AdSegmentCache.has('https://fixture.invalid/ad.ts'));
    }
    const resumed = await scope.processPlaylist(media,tail+'#EXTINF:2,live\nhttps://fixture.invalid/43.ts\n',scope.fetch);
    assert.equal(stream.IsShowingAd,false);
    assert.match(resumed,/42\.ts[\s\S]+43\.ts/);
    assert.match(resumed,/#EXT-X-MEDIA-SEQUENCE:42\n/);
    assert.doesNotMatch(resumed,/ad\.ts/);
});

test('a late poll that brings two live items at once also drops blank history', async () => {
    const {scope,stream,lane} = engine();
    stream.TableActive = stream.IsShowingAd = lane.breakActive = lane.backupDelivered = true;
    stream.AllBackupsAdLaden = lane.backupPolling = true;
    const first = playlist(40,1)+adTag+commercial;
    await scope.processPlaylist(media,first,scope.fetch);
    const tail = first+'#EXT-X-TWITCH-LIVE-SEQUENCE:42\n#EXTINF:2,live\nhttps://fixture.invalid/42.ts\n#EXTINF:2,live\nhttps://fixture.invalid/43.ts\n';
    const out = await scope.processPlaylist(media,tail,scope.fetch);
    assert.equal(stream.IsShowingAd,false);
    assert.match(out, /#EXT-X-MEDIA-SEQUENCE:42\n/);
    assert.doesNotMatch(out,/ad\.ts/);
});

test('pruning a lane follows small advances and large jumps without assuming insertion order', () => {
    const {scope,lane} = engine();
    const maps = [lane.rows,lane.blanks,lane.hints,lane.clock,lane.pick,lane.hintPick,lane.tags];
    for (const map of maps) for(const n of [42,3,2000002,19,41,20,40]) map.set(n,'main');
    for (const floor of [19,20,22,21,41,42,2000001]) {
        scope.tablePrune(lane,floor);
        for (const map of maps) assert.deepEqual([...map.keys()].sort((a,b)=>a-b),
            [3,19,20,40,41,42,2000002].filter(n=>n>=lane.low));
    }
});

test('the live table avoids building verbose output when debug is off', async () => {
    const { scope, stream, lane } = engine();
    stream.TableActive = true;
    lane.breakEndedAt = scope.Date.now();
    const lines = [];
    scope.vaftLog = text => lines.push(text);
    scope.vaftLog.debug = false;
    await scope.processPlaylist(media, playlist(8), scope.fetch);
    assert.equal(lines.filter(line => line.includes('[AD DEBUG] Live table ')).length, 0);
    scope.vaftLog.debug = true;
    await scope.processPlaylist(media, playlist(9), scope.fetch);
    assert.equal(lines.filter(line => line.includes('[AD DEBUG] Live table ')).length, 1);
});

test('a protected unmarked segment does not spend the missed-ad alert for a real leak', async () => {
    const { scope, stream } = engine();
    stream.TableActive = true;
    const unknown = playlist(10) + commercial;
    await scope.processPlaylist(media, unknown, scope.fetch);
    assert.ok(scope.AdSegmentCache.has('https://fixture.invalid/ad.ts'));
    const alarms = () => scope.messages.filter(m => m.key === 'MissedAdAlarm').length;
    assert.equal(alarms(), 0);
    scope.LiveTable = false;
    const raw = playlist(15) + commercial.replace('ad.ts', 'another-ad.ts');
    assert.equal(await scope.processPlaylist(media, raw, scope.fetch), raw);
    assert.equal(alarms(), 1);
});

for (const fault of ['html', 'empty', 'ended', 'missing URL', 'missing segment', 'unmarked ad']) {
    test('compatibility mode skips a broken first backup: ' + fault, async () => {
        const { scope, stream } = engine();
        stream.TableDisabled = true;
        scope.BackupPlayerTypes = ['mobile_feed','site'];
        scope.PreferLowQualityBackup = false;
        scope.getAccessToken = async () => new Response(null, {status:403});
        const list = playlist(40).replace(/^#EXT-X-TWITCH-LIVE-SEQUENCE:.*\n/m,'');
        const marked = list + adTag + commercial;
        const bodies = { html: '<html>unavailable</html>', empty: '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:40\n',
            ended: list + '#EXT-X-ENDLIST\n', 'missing segment': '#EXTM3U\n#EXTINF:2,live\n#EXT-X-TWITCH-PREFETCH:hint\n',
            'unmarked ad': list + commercial };
        for (const type of scope.BackupPlayerTypes) {
            stream.BackupEncodingsM3U8Cache[type] = '#EXTM3U\n' +
                (fault === 'missing URL' && type === 'mobile_feed' ? '' : variant('1920x1080',60,'https://fixture.invalid/'+type));
            stream.BackupSessionStartedAt[type] = scope.Date.now();
        }
        const requests = [];
        const out = await scope.processPlaylist(media, marked, async url => {
            requests.push(url);
            return new Response(url === 'https://fixture.invalid/site' ? list : bodies[fault]);
        });
        assert.ok(!requests.includes(null), 'no request for a null URL');
        assert.equal(stream.ActiveBackupPlayerType,'site');
        assert.ok(out.includes('/42.ts'));
        assert.doesNotMatch(out, /ad\.ts|<html>|ENDLIST/);
    });
}

test('compatibility mode does not pin an unmarked ad as a clean last resort', async () => {
    const { scope, stream } = engine();
    scope.LiveTable = false;
    scope.BackupPlayerTypes = ['site'];
    scope.PreferLowQualityBackup = false;
    scope.getAccessToken = async () => new Response(null, {status:403});
    stream.BackupEncodingsM3U8Cache.site = '#EXTM3U\n' + variant('1920x1080',60,media);
    stream.BackupSessionStartedAt.site = scope.Date.now();
    const list = playlist(40).replace(/^#EXT-X-TWITCH-LIVE-SEQUENCE:.*\n/m,'');
    await scope.processPlaylist(media, list + adTag + commercial, async () => new Response(list + commercial));
    assert.equal(stream.ActiveBackupPlayerType, 'site');
    assert.notEqual(stream.PinnedBackupPlayerType, 'site');
    assert.ok(scope.AdSegmentCache.has('https://fixture.invalid/ad.ts'));
});

test('normal live playback checks markers once without running the fallback engine', async () => {
    const { scope, stream } = engine();
    const tags = scope.hasAdTags;
    let scans = 0, legacy = 0;
    scope.hasAdTags = text => { scans++; return tags(text); };
    const previous = scope.processM3U8;
    scope.processM3U8 = (...args) => { legacy++; return previous(...args); };
    scope.HasTriggeredPlayerReload = true;
    const text = playlist(21);
    assert.equal(await scope.processPlaylist(media, text, scope.fetch), text);
    assert.deepEqual([scans,legacy], [1,0]);
    assert.equal(stream.LastSeenAt, scope.Date.now());
    assert.equal(stream.LastPlayerReload, scope.Date.now());
    assert.equal(stream.LastCleanNativeM3U8, text);
    assert.equal(scope.messages.at(-1).key, 'UpdateAdBlockBanner');
    assert.equal(scope.messages.at(-1).hasAds, false);
    await scope.processPlaylist(media, text + commercial, scope.fetch);
    assert.equal(scope.messages.filter(m => m.key === 'MissedAdAlarm').length, 1);
    scope.LiveTable = false;
    await scope.processPlaylist(media, text, scope.fetch);
    assert.equal(legacy, 1);
});

test('missing numbers on first live playback select fallback before any ad arrives', async () => {
    const { scope, stream } = engine();
    const raw = playlist(40).replace(/^#EXT-X-TWITCH-LIVE-SEQUENCE:.*\n/m, '');
    assert.equal(await scope.processPlaylist(media, raw, scope.fetch), raw);
    assert.equal(stream.TableDisabled, true);
    assert.equal(stream.TableLanes, null);
    assert.equal(stream.LastCleanNativeM3U8, raw);
    assert.equal(scope.AdSegmentCache.size, 0);
});

// 39.2.0: the low-quality stream stays active during an optional quality check.
function autoplayFixture() {
    const context = backupFixture();
    const { scope, stream, lane } = context;
    const low = lane.backup = { playerType: 'autoplay', resolution: '640x360', url: 'low', lastLive: 42 };
    lane.backupTried.add('autoplay');
    stream.ActiveBackupPlayerType = 'autoplay';
    for (const type of scope.BackupPlayerTypes) stream.BackupSessionAdSince[type] = scope.Date.now();
    scope.tableAbsorb(lane, scope.tableParse(playlist(40).replaceAll('fixture.invalid', 'low.invalid')), 'backup', 'low');
    return { ...context, low };
}

// 39.2.3: rotate playable upgrades, not every open session.
test('an incompatible first source does not cost another turn in 360p', async () => {
    for (const invalid of [variant('640x360', 60, 'same'), variant('1920x1080', 60, 'hevc').replace('avc1', 'hvc1')]) {
        const { scope, stream, lane, low } = autoplayFixture();
        scope.BackupPlayerTypes.push('popout');
        stream.BackupEncodingsM3U8Cache.mobile_feed = '#EXTM3U\n' + invalid;
        stream.BackupEncodingsM3U8Cache.popout = '#EXTM3U\n' + variant('1920x1080', 60, 'popout');
        stream.BackupSessionStartedAt.popout = stream.BackupSessionAdSince.popout = scope.Date.now();
        const reads = [];
        const read = async url => {
            reads.push(url);
            return new Response(playlist(41) + (url === 'site' ? commercial : ''));
        };
        await scope.tableCheckQuality(stream, lane, low, read);
        scope.advance(3999);
        await scope.tableCheckQuality(stream, lane, low, read);
        assert.deepEqual(reads, ['site']);
        assert.equal(lane.backup, low);
        scope.advance(1);
        await scope.tableCheckQuality(stream, lane, low, read);
        assert.deepEqual(reads, ['site', 'popout']);
        assert.equal(lane.backup.resolution, '1920x1080');
    }
});

test('a replaced backup cannot delay the active quality check', async () => {
    const { scope, stream, lane, low } = autoplayFixture();
    const reads = [];
    const read = async url => { reads.push(url); return new Response(playlist(41)); };
    await scope.tableCheckQuality(stream, lane, { ...low }, read);
    assert.deepEqual(reads, []);
    await scope.tableCheckQuality(stream, lane, low, read);
    assert.deepEqual(reads, ['mobile_feed']);
    assert.equal(lane.backup.resolution, '1920x1080');
});

// 39.2.2: an optional upgrade must be playable from the very next number.
test('an oversized variant cannot hide an intermediate upgrade within the selected quality', async () => {
    const { scope, stream, lane, low } = autoplayFixture();
    stream.Urls[media].Resolution = '1280x720';
    stream.BackupEncodingsM3U8Cache.mobile_feed = '#EXTM3U\n' +
        variant('1366x768', 60, 'too-big') + variant('854x480', 30, 'better');
    const reads = [];
    await scope.tableCheckQuality(stream, lane, low, async url => {
        reads.push(url);
        return new Response(playlist(41));
    });
    assert.deepEqual(reads, ['better']);
    assert.equal(lane.backup.resolution, '854x480');
    assert.equal(lane.backup.playerType, 'mobile_feed');
});

test('a hole inside a higher-quality playlist cannot strand the 360p player', async () => {
    for (const [first, next] of [[40, 44], [43, 45], [43, 43]]) {
        const { scope, stream, lane, low } = autoplayFixture();
        const body = playlist(first, first === 40 ? 3 : 1) + '#EXT-X-DISCONTINUITY\n' +
            '#EXT-X-TWITCH-LIVE-SEQUENCE:' + next + '\n#EXTINF:2,live\nhttps://fixture.invalid/new.ts\n';
        await scope.tableCheckQuality(stream, lane, low, async () => new Response(body));
        assert.equal(lane.backup.playerType, 'autoplay', first + ' then ' + next);
        assert.equal(lane.rows.size, 3);
        assert.equal(stream.ActiveBackupPlayerType, 'autoplay');
        assert.equal(stream.QualityCheck, false);
    }
});

test('a contiguous upgrade may cross a discontinuity and carry a prefetch', async () => {
    const { scope, stream, lane, low } = autoplayFixture();
    const body = playlist(42, 1) + '#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-LIVE-SEQUENCE:43\n' +
        '#EXTINF:2,live\nhttps://fixture.invalid/43.ts\n#EXT-X-TWITCH-PREFETCH:https://fixture.invalid/44.ts\n';
    await scope.tableCheckQuality(stream, lane, low, async () => new Response(body));
    assert.equal(lane.backup.playerType, 'mobile_feed');
    assert.equal(lane.rows.get(43).backup.cut, true);
    assert.ok(lane.hints.has(44));
    assert.equal(lane.rows.get(42).backup.url, 'https://low.invalid/42.ts');
});

test('playlist reads decode once without building another Response, including empty replies', async () => {
    const { scope } = engine();
    let copies = 0, reads = 0;
    scope.Response = class extends Response { constructor(...args) { super(...args); copies++; } };
    for (const [status, text] of [[200, '#EXTM3U\n# épisode\n'], [204, ''], [403, 'refus'], [504, '']]) {
        const result = await scope.fetchPlaylistWithin(async () => ({
            status, text: async () => { reads++; return text; }
        }), media);
        assert.equal(result.status, status);
        assert.equal(copies, 0);
        assert.equal(result.body, text);
        assert.ok(!result.timedOut);
    }
    assert.equal(reads, 4);
});

test('a timeout during the playlist body differs from an HTTP 504 and always clears the timer', async () => {
    const { scope } = engine();
    let timer, cleared;
    scope.setTimeout = (fn, ms) => { assert.equal(ms,2500); timer = fn; return 123; };
    scope.clearTimeout = id => { cleared = id; };
    const delayed = async (_, { signal }) => ({
        status: 200,
        text: () => new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason));
            timer();
        })
    });
    const result = await scope.fetchPlaylistWithin(delayed, media, 2500);
    assert.equal(result.status, 504);
    assert.equal(result.timedOut, true);
    assert.equal(cleared, 123);
    cleared = null;
    await assert.rejects(scope.fetchPlaylistWithin(async () => { throw Error('network'); }, media, 2500), /network/);
    assert.equal(cleared, 123);
});

test('reclaim quality from a warm session with no token, no duplicate read and no rewrite of listed files', async () => {
    const { scope, stream, lane, low } = autoplayFixture();
    let release, requests = 0;
    const read = () => { requests++; return new Promise(resolve => { release = resolve; }); };
    const pending = scope.tableCheckQuality(stream, lane, low, read);
    assert.equal(lane.backup, low);
    scope.advance(4100);
    await scope.tableCheckQuality(stream, lane, low, read);
    assert.equal(requests, 1);
    release(new Response(playlist(41)));
    await pending;
    assert.equal(lane.backup.playerType, 'mobile_feed');
    assert.equal(lane.rows.get(42).backup.url, 'https://low.invalid/42.ts');
    assert.equal(lane.rows.get(43).backup.url, 'https://fixture.invalid/43.ts');
    assert.equal(lane.backupTried.has('autoplay'), false);
    assert.equal(stream.ActiveBackupPlayerType, 'mobile_feed');
    assert.deepEqual(scope.messages, []);
});

test('one higher-quality media read per four seconds, rotating sources without waiting on a failed one', async () => {
    const { scope, stream, lane, low } = autoplayFixture();
    const reads = [];
    const read = async url => {
        reads.push(url);
        if (url === 'mobile_feed') throw Error('network');
        return new Response(playlist(42));
    };
    await scope.tableCheckQuality(stream, lane, low, read);
    scope.advance(3999);
    await scope.tableCheckQuality(stream, lane, low, read);
    assert.deepEqual(reads, ['mobile_feed']);
    assert.equal(lane.backup, low);
    scope.advance(1);
    await scope.tableCheckQuality(stream, lane, low, read);
    assert.deepEqual(reads, ['mobile_feed', 'site']);
    assert.equal(lane.backup.playerType, 'site');
});

test('no quality request when switched off, already at target, no warm session, wrong codec or no gain', async () => {
    for (const mode of ['off', 'target', 'cold', 'codec', 'small', 'oversized', 'retired', 'ended', 'idle']) {
        const { scope, stream, lane, low } = autoplayFixture();
        if (mode === 'off') scope.FullQualityFirst = false;
        if (mode === 'target') stream.Urls[media].Resolution = '640x360';
        if (mode === 'cold') stream.BackupEncodingsM3U8Cache = [];
        if (mode === 'codec') stream.Urls[media].Codecs = 'av01.0.12M.08';
        if (mode === 'small') low.resolution = '2560x1440';
        if (mode === 'oversized') stream.Urls[media].Resolution = '1280x720';
        if (mode === 'retired') stream.Retired = true;
        if (mode === 'ended') lane.breakActive = false;
        if (mode === 'idle') scope.advance(12001);
        let requests = 0;
        await scope.tableCheckQuality(stream, lane, low, async () => { requests++; });
        assert.equal(requests, 0, mode);
    }
});

test('an unsuitable higher-quality answer never displaces a working low backup', async () => {
    const bad = [playlist(37), playlist(44), playlist(42) + commercial, playlist(42) + adTag,
        playlist(42) + '#EXT-X-ENDLIST\n', playlist(42).replace('LIVE-SEQUENCE:42', 'LIVE-SEQUENCE:x'), '#EXTM3U\n'];
    for (const body of bad) {
        const { scope, stream, lane, low } = autoplayFixture();
        await scope.tableCheckQuality(stream, lane, low, async () => new Response(body));
        assert.equal(lane.backup, low, body);
        assert.equal(lane.rows.size, 3);
    }
});

test('a late quality answer cannot revive a previous break or replace a new session', async () => {
    for (const mode of ['end', 'generation', 'cache', 'fallback', 'retired', 'newer low']) {
        const { scope, stream, lane, low } = autoplayFixture();
        const read = async () => {
            if (mode === 'end') lane.breakActive = false;
            if (mode === 'generation') lane.generation++;
            if (mode === 'cache') stream.BackupEncodingsM3U8Cache.mobile_feed = null;
            if (mode === 'fallback') stream.TableDisabled = true;
            if (mode === 'retired') stream.Retired = true;
            if (mode === 'newer low') low.lastLive = 48;
            return new Response(playlist(42));
        };
        await scope.tableCheckQuality(stream, lane, low, read);
        assert.equal(lane.backup, low, mode);
        assert.equal(lane.rows.size, 3);
        assert.equal(stream.QualityCheck, false);
    }
});

test('fallback warm-up ignores retired streams and late tokens after a break starts', async () => {
    for (const mode of ['retired', 'break']) {
        const { scope, stream } = engine();
        stream.TableDisabled = true;
        scope.WarmBackupTypes = ['mobile_feed','site'];
        let release, tokens = 0, masters = 0;
        scope.getAccessToken = async () => {
            tokens++;
            if (tokens > 1) return new Response(null, {status: 403});
            return new Promise(resolve => { release = resolve; });
        };
        const pending = scope.keepBackupsReady(stream, async () => {
            masters++;
            return new Response('#EXTM3U\n' + variant('1920x1080',60,media));
        });
        if (mode === 'retired') scope.retireStream(stream);
        else stream.IsShowingAd = true;
        release(Response.json({ streamPlaybackAccessToken: { value: 'sample', signature: 'sample' } }));
        await pending;
        assert.deepEqual([tokens,masters,stream.BackupOpening.size], [1,0,0],mode);
        assert.ok(!stream.BackupEncodingsM3U8Cache.mobile_feed);
        assert.equal(stream.WarmBackupBusy,false);
    }
});

test('both engines discard an HTML master and can retry after the refresh interval', async () => {
    for (const table of [true,false]) {
        const { scope, stream } = engine();
        scope.LiveTable = table;
        scope.WarmBackupTypes = ['site'];
        scope.getAccessToken = async () => Response.json({ streamPlaybackAccessToken:{ value:'test',signature:'test' } });
        const warm = scope.keepBackupsReady;
        await warm(stream, async () => new Response('<html>unavailable</html>'));
        assert.ok(!stream.BackupEncodingsM3U8Cache.site);
        scope.advance(scope.WarmBackupCheckMs + 1);
        const ok = '#EXTM3U\n' + variant('1920x1080',60,media);
        await warm(stream, async () => new Response(ok));
        assert.equal(stream.BackupEncodingsM3U8Cache.site,ok, 'liveTable=' + table);
    }
});

test('warm-up reads just the master and only refreshes expired sessions in both modes', async () => {
    for (const table of [true,false]) {
        const { scope, stream } = engine();
        scope.LiveTable = table;
        scope.WarmBackupTypes = ['site'];
        let tokens = 0, requests = 0;
        scope.getAccessToken = async () => {
            tokens++;
            return Response.json({ streamPlaybackAccessToken:{ value:'test',signature:'test' } });
        };
        const fetch = async () => {
            requests++;
            return new Response('#EXTM3U\n' + variant('1920x1080',60,media));
        };
        await scope.keepBackupsReady(stream, fetch);
        scope.advance(scope.WarmBackupCheckMs + 1);
        await scope.keepBackupsReady(stream, fetch);
        assert.deepEqual([tokens,requests],[1,1]);
        scope.advance(scope.WarmBackupMaxAgeMs);
        await scope.keepBackupsReady(stream, fetch);
        assert.deepEqual([tokens,requests],[2,2]);
    }
});

test('one in-flight warm-up is shared with the ad search and released afterwards', async () => {
    const { scope, stream, lane } = engine();
    let tokens = 0, masters = 0;
    scope.WarmBackupTypes = ['mobile_feed'];
    scope.getAccessToken = async () => {
        tokens++;
        return Response.json({ streamPlaybackAccessToken: { value: 'sample', signature: 'sample' } });
    };
    const fetch = async () => { masters++; return new Response('#EXTM3U\n' + variant('1920x1080', 60, media)); };
    const opening = scope.keepBackupsReady(stream, fetch);
    stream.IsShowingAd = lane.breakActive = true;
    lane.mainSeenAt = scope.Date.now();
    assert.equal(await scope.tableOpenBackup(stream, lane, fetch, lane.generation), true);
    await opening;
    assert.deepEqual([tokens, masters, stream.BackupOpening.size], [1, 1, 0]);
    assert.equal(lane.backup.url, media);
});

for (const fault of ['stale', 'stale at startup', 'html', 'expired', 'ended', 'missing numbers', 'invalid numbers']) {
    test('an unusable backup yields to the next type: ' + fault, async () => {
        const { scope, stream, lane } = backupFixture();
        lane.mainEdge = fault === 'stale at startup' ? null : 100;
        let polls = 0, firstTypePolls = 0;
        await scope.tablePollBackup(stream, lane, async url => {
            polls++;
            if (url === 'site') return new Response(playlist(100));
            firstTypePolls++;
            if (fault === 'invalid numbers') return new Response(playlist(1).replace('LIVE-SEQUENCE:1', 'LIVE-SEQUENCE:1x'));
            if (fault === 'expired') return new Response('', { status: 403 });
            if (fault === 'html') return new Response('<html>error</html>');
            if (fault === 'ended') return new Response(playlist(1) + '#EXT-X-ENDLIST\n');
            if (fault === 'missing numbers') return new Response(playlist(1).replace(/^#EXT-X-TWITCH-LIVE-SEQUENCE:.*\n/m, ''));
            return new Response(playlist(1));
        });
        assert.ok(polls <= 13);
        assert.equal(firstTypePolls, fault.startsWith('stale') ? 7 : 1);
        assert.equal(lane.backup.playerType, 'site');
        assert.ok(lane.rows.get(100).backup);
    });
}

test('no backup reads after a continuous return, and only the active backup may fill a gap', async () => {
    const { scope, lane, stream } = engine();
    lane.mainSeenAt = lane.breakEndedAt = scope.Date.now();
    lane.backup = { playerType: 'mobile_feed' };
    let count = 0;
    await scope.tablePollBackup(stream, lane, async () => { count++; });
    assert.equal(count, 0);
    lane.tailGap = true;
    assert.equal(scope.tableWantsBackup(lane, scope.Date.now()), true);
    scope.advance(20001);
    lane.mainSeenAt = scope.Date.now();
    assert.equal(scope.tableWantsBackup(lane, scope.Date.now()), false);
    assert.deepEqual(scope.messages, []);
});

test('an existing backup gets time to fill one missing number at the end of a break', () => {
    const { scope, stream, lane } = engine();
    scope.tableObserve(media, scope.tableParse(playlist(10)), stream);
    lane.tailGap = true;
    lane.breakEndedAt = scope.Date.now();
    lane.backup = { playerType: 'mobile_feed' };
    lane.backupFirst = 10;
    scope.tableAbsorb(lane, scope.tableParse(playlist(14)), 'main');
    const before = scope.tableServe(stream, lane, scope.Date.now(), false);
    assert.equal(before.hi, 12);
    scope.advance(1000);
    scope.tableAbsorb(lane, scope.tableParse(playlist(13, 1)), 'backup');
    const after = scope.tableServe(stream, lane, scope.Date.now(), false);
    assert.equal(after.hi, 16);
    assert.equal(after.used.newBackup, 1);
});

test('a normal startup leaves the first 1800 ms to the player, an opening ad never waits for warm-up', async () => {
    for (const earlyAd of [true, false]) {
        const { scope } = engine();
        let warm = 0, search = 0;
        scope.keepBackupsReady = () => { warm++; };
        scope.tablePollBackup = () => { search++; };
        await scope.processPlaylist(media, playlist(50), scope.fetch);
        scope.advance(1799);
        await scope.processPlaylist(media, playlist(51), scope.fetch);
        assert.equal(warm, 0);
        if (earlyAd) {
            await scope.processPlaylist(media, '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:54\n' + adTag + commercial, scope.fetch);
            assert.deepEqual([warm, search], [0, 1]);
        } else {
            scope.advance(1);
            await scope.processPlaylist(media, playlist(52), scope.fetch);
            assert.deepEqual([warm, search], [1, 0]);
        }
    }
});

// Exercise the worker itself. The first backup has only advertising, the second is held
// until after a 100 ms polling tick. The opening response must include the second source.
test('opening ad waits for playable video, then releases without a polling tick', async () => {
    const { scope, stream, lane } = backupFixture();
    const timers = new Map(), reads = [];
    scope.setTimeout = (fn, ms) => { timers.set(fn, ms); return fn; };
    scope.clearTimeout = fn => timers.delete(fn);
    const ad = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n' + adTag + commercial;
    let release, result;
    const pending = scope.processPlaylist(media, ad, async url => {
        reads.push(url);
        if (url === 'mobile_feed') return new Response(ad);
        return new Promise(resolve => { release = () => resolve(new Response(playlist(100))); });
    }).then(text => { result = text; });
    await new Promise(setImmediate);
    assert.deepEqual(reads, ['mobile_feed', 'site']);
    scope.advance(110);
    for (const [fn, ms] of [...timers]) if (ms <= 110) { timers.delete(fn); fn(); }
    await new Promise(setImmediate);
    assert.equal(result, undefined, 'the first ad-only response must not flush the opening wait');
    release();
    await new Promise(setImmediate);
    assert.match(result, /101\.ts/);
    assert.doesNotMatch(result, /ad\.ts/);
    assert.equal(lane.backup.playerType, 'site');
    assert.equal(stream.TableBackupNumbers, 3);
    assert.deepEqual([...timers.values()], [1000], 'only the regular backup poll remains');
    await pending;
});

for (const mode of ['timeout', 'retire', 'end']) {
    test('overlapping cold polls have one deadline and no orphan timer on ' + mode, async () => {
        const { scope, lane, stream } = engine();
        const timers = new Map();
        scope.setTimeout = (fn, ms) => { timers.set(fn, ms); return fn; };
        scope.clearTimeout = fn => timers.delete(fn);
        scope.tablePollBackup = () => { lane.backupPolling = true; };
        const cold = () => scope.processPlaylist(media, '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:5\n' + adTag + commercial, scope.fetch);
        const first = cold();
        scope.advance(500);
        const second = cold();
        assert.deepEqual([...timers.values()], [3000]);
        const deadline = [...timers.keys()][0];
        if (mode === 'timeout') { scope.advance(2500); deadline(); }
        if (mode === 'retire') scope.retireStream(stream);
        if (mode === 'end') await scope.processPlaylist(media, playlist(8), scope.fetch);
        await Promise.all([first, second]);
        assert.equal(timers.size, 0);
        const sent = scope.messages.length;
        deadline();
        assert.equal(scope.messages.length, sent);
        if (mode === 'timeout') {
            await cold();
            assert.equal(timers.size, 0, 'later polls do not restart the deadline');
        } else {
            assert.equal(scope.messages.filter(m => m.hasAds).length, 0);
        }
    });
}

test('a late opening poll cannot announce blank video after the break is over', async () => {
    const { scope, lane } = engine();
    let release;
    scope.tablePollBackup = () => { lane.backupPolling = true; };
    scope.setTimeout = fn => { release = fn; };
    scope.SimulatedAdsDepth = 1;
    const pending = scope.processPlaylist(media, playlist(11), scope.fetch);
    scope.SimulatedAdsDepth = 0;
    const current = await scope.processPlaylist(media, playlist(14), scope.fetch);
    const count = scope.messages.length;
    lane.backupPolling = false;
    release();
    assert.equal(await pending, current);
    assert.equal(scope.messages.length, count);
});

test('a missing media sequence cannot leave ad files unfiltered', () => {
    const { scope, lane } = engine();
    const parsed = scope.tableParse('#EXTM3U\n#EXTINF:2,ad\nhttps://fixture.invalid/ad.ts\n');
    scope.tableAbsorbBlanks(lane, parsed, scope.Date.now());
    assert.ok(scope.AdSegmentCache.has('https://fixture.invalid/ad.ts'));
    assert.equal(lane.mainEdge, null);
});

test('per-quality media offsets and MAP discontinuities survive a sliding window', async () => {
    const { scope, stream } = engine();
    const low = media + '&low=1';
    scope.StreamInfosByUrl[low] = stream;
    scope.tableObserve(media, scope.tableParse(playlist(10)), stream);
    const second = playlist(10).replace('MEDIA-SEQUENCE:10', 'MEDIA-SEQUENCE:110');
    scope.tableObserve(low, scope.tableParse(second), stream);
    stream.TableActive = true;
    assert.match(await scope.processPlaylist(low, second, scope.fetch), /MEDIA-SEQUENCE:110\n/);
    const { scope: b, stream: s } = engine();
    s.TableActive = true;
    const first = playlist(1, 15).replace('#EXTINF', '#EXT-X-DISCONTINUITY-SEQUENCE:7\n#EXT-X-MAP:URI="a"\n#EXTINF')
        .replace('1.ts\n', '1.ts\n#EXT-X-MAP:URI="b"\n');
    const before = await b.processPlaylist(media, first, b.fetch);
    assert.match(before, /DISCONTINUITY-SEQUENCE:7\n/);
    assert.match(before, /#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="b"/);
    const after = await b.processPlaylist(media, playlist(2, 15).replace('#EXTINF', '#EXT-X-MAP:URI="b"\n#EXTINF'), b.fetch);
    assert.match(after, /DISCONTINUITY-SEQUENCE:8\n/);
});

test('URL and Request, query strings, and a failed cached-variant check do not break a good master', async () => {
    const { scope, stream } = engine();
    stream.EncodingsM3U8 = '#EXTM3U\n' + variant('1920x1080', 60, media);
    const old = 'https://fixture.invalid/audio.m3u8';
    scope.StreamInfosByUrl[old] = stream;
    let reads = 0;
    scope.fetch = async input => {
        if (String(input) === master) return new Response(stream.EncodingsM3U8);
        if (++reads === 1) throw new TypeError('simulated network error');
        assert.equal(input.headers.get('X-Fixture'), 'test');
        return new Response(playlist(20) + '#EXT-X-DATERANGE:ID="slot",CLASS="twitch-maf-ad"\n');
    };
    scope.hookWorkerFetch();
    assert.match(await (await scope.fetch(new URL(master))).text(), /EXT-X-STREAM-INF/);
    assert.equal(scope.StreamInfosByUrl[old], undefined);
    assert.equal(stream.Retired, true);
    const response = await scope.fetch(new Request(media, { headers: { 'X-Fixture': 'test' } }));
    assert.doesNotMatch(await response.text(), /twitch-maf-ad/);
    scope.AdSegmentCache.set(media, 1);
    for (const url of [new URL(media), new Request(media)]) await scope.fetch(url);
    assert.equal(scope.BlankSegmentsServed, 2);
    assert.equal(reads, 2);
});

test('GraphQL Request and case-insensitive headers, isolated batch edits and untouched caller objects', async () => {
    const { scope } = engine();
    const sent = [];
    scope.fetch = async (input, init) => sent.push(await new Request(input, init).text());
    scope.hookFetch();
    const gql = 'https://gql.twitch.tv/gql';
    const ops = ['PlaybackAccessToken', 'OtherOperation', 'PlaybackAccessToken'].map((operationName, i) =>
        ({ operationName, variables: { playerType: i === 2 ? 'picture-by-picture' : 'site' } }));
    const init = { method: 'POST', headers: { authorization: 'fixture' }, body: JSON.stringify(ops) };
    await scope.fetch(gql, init);
    assert.equal(scope.AuthorizationHeader, 'fixture');
    assert.equal(init.body, JSON.stringify(ops));
    await scope.fetch(new Request(gql, { ...init, headers: { authorization: 'fixture2' } }));
    assert.equal(scope.AuthorizationHeader, 'fixture2');
    for (const body of sent) assert.deepEqual(JSON.parse(body).map(op => op.variables.playerType), ['popout', 'site', 'picture-by-picture']);
    await scope.fetch('https://example.invalid/gql', init);
    assert.equal(scope.AuthorizationHeader, 'fixture2');
    assert.equal(sent.at(-1), init.body);
});
const sequenceOf = text => Number(text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1]);

// 39.7.0: the window's first segment and what the player had just before it (Claude's review of 39.6.0, F and G).
const numbered = (ms, numbers, prefix) => '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:' + ms + '\n#EXT-X-TWITCH-LIVE-SEQUENCE:' + numbers[0] + '\n' +
    numbers.map(n => '#EXTINF:2,live\nhttps://fixture.invalid/' + prefix + n + '.ts\n').join('');
const domains = text => {
    let domain = Number(text.match(/#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/)?.[1] || 0);
    const out = [];
    for (const line of text.split('\n')) {
        if (line === '#EXT-X-DISCONTINUITY') domain++;
        else if (line && line[0] !== '#') out.push([line.replace('https://fixture.invalid/', ''), domain]);
    }
    return out;
};

test('after an opening ad given raw, the table goes on above it: no blank replayed, the discontinuity count never goes back', () => {
    const { scope, stream, lane } = engine();
    // Twitch's positions: live number = position - 1000. The ad holds 5000 to 5007, live from 5008.
    const opening = ms => {
        const lines = ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:' + ms, '#EXT-X-DISCONTINUITY-SEQUENCE:' + (ms < 5003 ? 3 : 4), adTag.trim()];
        for (let p = ms; p < ms + 4; p++) {
            if (p === 5008) lines.push('#EXT-X-DISCONTINUITY', '#EXT-X-TWITCH-LIVE-SEQUENCE:' + (p - 1000));
            lines.push(p < 5008 ? '#EXTINF:2,Amazon|fixture' : '#EXTINF:2,live', 'https://fixture.invalid/' + (p < 5008 ? 'ad-' : 'live-') + p + '.ts');
        }
        return lines.join('\n') + '\n';
    };
    lane.breakActive = true;
    let lastRaw = null, table = null;
    for (let ms = 5000; ms <= 5005 && !table; ms++) {
        const text = opening(ms), parsed = scope.tableParse(text);
        if (lane.discSeq === null) lane.discSeq = parsed.discSeq;
        lane.mainSeenAt = scope.Date.now();
        lane.mainMs = parsed.mediaSequence;
        scope.tableAbsorb(lane, parsed, 'main');
        scope.tableAbsorbBlanks(lane, parsed, scope.Date.now());
        const out = scope.tableServe(stream, lane, scope.Date.now(), true);
        if (out) table = out.text;
        else lastRaw = scope.tableStripped(lane, text, parsed);
        scope.advance(2000);
    }
    assert.ok(lastRaw && table, 'raw playlists first, then the table');
    assert.equal(sequenceOf(lastRaw), 5004);
    // The player has positions up to 5007 (ad-5007, domain 4). The table goes on at 5008 with the live stream, in a new domain.
    assert.deepEqual(domains(table), [['live-5008.ts', 5]]);
    assert.equal(sequenceOf(table), 5008);
});

test('a skipped hole between a backup and the page leaves a cut in the count, a hole in one stream does not', () => {
    const { scope, stream, lane } = engine();
    lane.offset = lane.mainK = 1000;
    lane.discSeq = 0;
    scope.tableAbsorb(lane, scope.tableParse(numbered(1100, [100, 101, 102], 'main-')), 'main');
    lane.mainSeenAt = scope.Date.now();
    lane.breakActive = true;
    scope.tableServe(stream, lane, scope.Date.now(), false);
    scope.tableAbsorb(lane, scope.tableParse(numbered(9000, [103, 104, 105, 106, 107, 108], 'bk-')), 'backup', 'backup A');
    scope.tableReach(lane, 110);
    const during = scope.tableServe(stream, lane, scope.Date.now(), false).text;
    assert.deepEqual(domains(during).slice(-1), [['bk-108.ts', 1]]);
    // The break is over; 109 and 110 were ad moments in every stream (no blank out of a break).
    lane.breakActive = false;
    lane.backup = null;
    scope.tableAbsorb(lane, scope.tableParse(numbered(1111, [111, 112], 'main-')), 'main');
    const after = scope.tableServe(stream, lane, scope.Date.now(), false).text;
    assert.deepEqual(domains(after), [['main-111.ts', 2], ['main-112.ts', 2]]);
    // The same stream on both sides of a hole: no cut.
    scope.tableAbsorb(lane, scope.tableParse(numbered(1115, [115, 116], 'main-')), 'main');
    const again = scope.tableServe(stream, lane, scope.Date.now(), false).text;
    assert.deepEqual(domains(again), [['main-115.ts', 2], ['main-116.ts', 2]]);
});

// 39.7.0: Claude's review of 39.6.0, D, E and I.
for (const [fault, failures] of [['network', 1], ['504', 1], ['network', 2], ['504', 2]]) {
    test('a clean backup that fails ' + failures + ' read' + (failures > 1 ? 's in a row is replaced by a new session' : ' keeps its session for the next round') + ' (' + fault + ')', async () => {
        const { scope, stream, lane } = backupFixture();
        lane.mainEdge = 100;
        let tokens = 0, failed = 0;
        scope.getAccessToken = async () => { tokens++; return new Response('', { status: 500 }); };
        await scope.tablePollBackup(stream, lane, async url => {
            if (url === 'site') return new Response('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n' + adTag + commercial);
            if (failed < failures) {
                failed++;
                if (fault === '504') return new Response('', { status: 504 });
                throw new TypeError('network');
            }
            return new Response(playlist(100));
        });
        if (failures === 1) {
            assert.equal(tokens, 0, 'the kept session needs no new token');
            assert.equal(lane.backup?.playerType, 'mobile_feed');
            assert.ok(lane.rows.get(100).backup);
        } else {
            assert.ok(tokens > 0, 'a new session is asked after a second failure');
        }
    });
}

test('a valid answer with an ad between two failures: they are not in a row, the session is kept', async () => {
    const { scope, stream, lane } = backupFixture();
    lane.mainEdge = 100;
    let tokens = 0, reads = 0;
    scope.getAccessToken = async () => { tokens++; return new Response('', { status: 500 }); };
    await scope.tablePollBackup(stream, lane, async url => {
        if (url === 'site') return new Response('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n' + adTag + commercial);
        reads++;
        // The page's playlist keeps coming (the reading stops 12 s after the last one); the break ends after read 5.
        lane.mainSeenAt = scope.Date.now();
        if (reads >= 5) lane.breakActive = false;
        if (reads === 1 || reads === 3) return new Response('', { status: 504 });
        if (reads === 2) return new Response(playlist(100) + adTag);
        return new Response(playlist(100));
    });
    assert.ok(reads >= 4, 'read again after the second failure');
    assert.equal(tokens, 0, 'no new session');
    assert.equal(lane.backup?.playerType, 'mobile_feed');
});

test('numbering lost once the table has served the player: one reload with the switch to the 38.5.0 engine, none before', async () => {
    const raw = n => playlist(n).replace(/^#EXT-X-TWITCH-LIVE-SEQUENCE:.*\n/m, '');
    const before = engine();
    await before.scope.processPlaylist(media, raw(40), before.scope.fetch);
    assert.equal(before.stream.TableDisabled, true);
    assert.deepEqual(before.scope.messages.filter(m => m.key === 'ReloadPlayer'), [], 'nothing served by the table yet');
    const { scope, stream, lane } = engine();
    stream.TableActive = true;
    lane.servedTo = 41;
    lane.lastText = '#EXTM3U\n';
    assert.equal(await scope.processPlaylist(media, raw(42), scope.fetch), raw(42));
    assert.equal(stream.TableDisabled, true);
    assert.deepEqual(scope.messages.filter(m => m.key === 'ReloadPlayer').map(m => m.kind), ['engine-switch']);
    await scope.processPlaylist(media, raw(43), scope.fetch);
    assert.equal(scope.messages.filter(m => m.key === 'ReloadPlayer').length, 1, 'once');
});

test('a number announced ahead keeps the very segment announced after a switch between backups', () => {
    const { scope, stream, lane } = engine();
    lane.offset = lane.mainK = 1000;
    lane.discSeq = 0;
    lane.breakActive = true;
    lane.mainSeenAt = scope.Date.now();
    scope.tableReach(lane, 46);
    const low = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:9040\n#EXT-X-TWITCH-LIVE-SEQUENCE:40\n' +
        [40, 41, 42].map(n => '#EXTINF:2,live\nhttps://fixture.invalid/low-' + n + '.ts\n').join('') +
        '#EXT-X-TWITCH-PREFETCH:https://fixture.invalid/low-43.ts\n#EXT-X-TWITCH-PREFETCH:https://fixture.invalid/low-44.ts\n';
    scope.tableAbsorb(lane, scope.tableParse(low), 'backup', 'backup autoplay low');
    const first = scope.tableServe(stream, lane, scope.Date.now(), false).text;
    assert.ok(first.includes('#EXT-X-TWITCH-PREFETCH:https://fixture.invalid/low-43.ts'), first);
    scope.tableAbsorb(lane, scope.tableParse(numbered(9043, [43, 44, 45], 'hi-')), 'backup', 'backup mobile_feed hi');
    const next = domains(scope.tableServe(stream, lane, scope.Date.now(), false).text);
    assert.deepEqual(next.map(([u]) => u), ['low-40.ts', 'low-41.ts', 'low-42.ts', 'low-43.ts', 'low-44.ts', 'hi-45.ts']);
    assert.equal(next[5][1], next[4][1] + 1, 'a cut where the stream changes');
});

// 39.7.0, Astra's review: a definitive segment of the same backup (a cut, a new MAP) wins over its look-ahead.
test('the same backup\'s definitive segment keeps its cut and its new MAP over the look-ahead it replaces', () => {
    const { scope, stream, lane } = engine();
    lane.offset = lane.mainK = 1000;
    lane.discSeq = 0;
    lane.breakActive = true;
    lane.mainSeenAt = scope.Date.now();
    scope.tableReach(lane, 46);
    const head = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:9040\n#EXT-X-TWITCH-LIVE-SEQUENCE:40\n#EXT-X-MAP:URI="initA"\n#EXTINF:2,live\nhttps://fixture.invalid/a40.m4s\n';
    scope.tableAbsorb(lane, scope.tableParse(head + '#EXT-X-TWITCH-PREFETCH:https://fixture.invalid/a41.m4s\n'), 'backup', 'backup A');
    assert.match(scope.tableServe(stream, lane, scope.Date.now(), false).text, /PREFETCH:https:\/\/fixture.invalid\/a41.m4s/);
    const next = head + '#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-LIVE-SEQUENCE:41\n#EXT-X-MAP:URI="initB"\n#EXTINF:2,live\nhttps://fixture.invalid/b41.m4s\n';
    for (let replay = 0; replay < 2; replay++) {
        scope.tableAbsorb(lane, scope.tableParse(next), 'backup', 'backup A');
        const text = scope.tableServe(stream, lane, scope.Date.now(), false).text;
        const body = text.slice(text.indexOf('#EXT-X-MAP'));
        assert.equal(body.split('\n').filter(line => line && !line.startsWith('#EXT-X-PROGRAM-DATE-TIME') && !line.startsWith('#EXTINF')).join(' | '),
            '#EXT-X-MAP:URI="initA" | https://fixture.invalid/a40.m4s | #EXT-X-DISCONTINUITY | #EXT-X-MAP:URI="initB" | https://fixture.invalid/b41.m4s', 'replay ' + replay);
    }
});

// 39.7.0, Astra's review: the same stream after a skipped hole, with a cut or a new MAP at the first new segment.
for (const change of ['cut', 'map', 'none']) {
    test('the same stream after a skipped hole: ' + (change === 'none' ? 'no cut without a change' : 'a cut for its ' + (change === 'cut' ? 'explicit cut' : 'new MAP')), () => {
        const { scope, stream, lane } = engine();
        lane.offset = lane.mainK = 1000;
        lane.discSeq = 0;
        lane.mainSeenAt = scope.Date.now();
        const list = (n, map, cut) => '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:' + (1000 + n) + '\n' + (cut ? '#EXT-X-DISCONTINUITY\n' : '') + '#EXT-X-TWITCH-LIVE-SEQUENCE:' + n +
            '\n#EXT-X-MAP:URI="' + map + '"\n#EXTINF:2,live\nhttps://fixture.invalid/m' + n + '.m4s\n';
        scope.tableAbsorb(lane, scope.tableParse(list(40, 'initA')), 'main');
        assert.deepEqual(domains(scope.tableServe(stream, lane, scope.Date.now(), false).text), [['m40.m4s', 0]]);
        scope.tableAbsorb(lane, scope.tableParse(list(44, change === 'map' ? 'initB' : 'initA', change === 'cut')), 'main');
        for (let replay = 0; replay < 2; replay++) {
            assert.deepEqual(domains(scope.tableServe(stream, lane, scope.Date.now(), false).text), [['m44.m4s', change === 'none' ? 0 : 1]], 'replay ' + replay);
        }
    });
}

test('a shorter raw playlist between two longer ones does not lower the domain the table goes on from', () => {
    const { scope, stream, lane } = engine();
    const ad = p => '#EXTINF:2,Amazon|fixture\nhttps://fixture.invalid/ad-' + p + '.ts\n';
    const lists = [
        '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:5000\n#EXT-X-DISCONTINUITY-SEQUENCE:3\n' + adTag + ad(5000) + ad(5001) + '#EXT-X-DISCONTINUITY\n' + ad(5002) + ad(5003),
        '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:5001\n#EXT-X-DISCONTINUITY-SEQUENCE:3\n' + adTag + ad(5001),
        '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:5002\n#EXT-X-DISCONTINUITY-SEQUENCE:3\n' + adTag + '#EXT-X-DISCONTINUITY\n' + ad(5002) + ad(5003) +
            '#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-LIVE-SEQUENCE:4004\n#EXTINF:2,live\nhttps://fixture.invalid/live-5004.ts\n'];
    lane.breakActive = true;
    let table = null;
    for (const text of lists) {
        const parsed = scope.tableParse(text);
        if (lane.discSeq === null) lane.discSeq = parsed.discSeq;
        lane.mainSeenAt = scope.Date.now();
        lane.mainMs = parsed.mediaSequence;
        scope.tableAbsorb(lane, parsed, 'main');
        scope.tableAbsorbBlanks(lane, parsed, scope.Date.now());
        const out = scope.tableServe(stream, lane, scope.Date.now(), true);
        if (out) table = out.text;
        else assert.ok(scope.tableStripped(lane, text, parsed), 'given raw');
    }
    // The player's last raw segment is ad-5003, in domain 4. The live stream goes on in domain 5.
    assert.deepEqual(domains(table), [['live-5004.ts', 5]]);
});

// 39.7.0, cases from Astra's private review file (relecture-39.7.0.cjs): the effective MAP, address and domain of a
// segment announced ahead or met after a gap, and two HTTP 504 with or without a valid ad-only answer between them.
for (const [label, next, tag, init, cut, expected, domain] of [
    ['same session, explicit cut and new map', 41, 'A', 'initB', true, 'b41', 1],
    ['same session, updated URI only', 41, 'A', 'initA', false, 'b41', 0],
    ['other backup, changed map', 41, 'B', 'initB', false, 'b41', 1],
    ['other backup, explicit cut', 41, 'B', 'initA', true, 'b41', 1],
    ['other backup, compatible announcement', 41, 'B', 'initA', false, 'a41', 0],
    ['gap, explicit cut only', 44, 'A', 'initA', true, 'b44', 1],
    ['gap, changed map only', 44, 'A', 'initB', false, 'b44', 1],
    ['gap, same source and map', 44, 'A', 'initA', false, 'b44', 0],
    ['gap, three reasons for one cut', 44, 'B', 'initB', true, 'b44', 1]
]) {
    test('mapped segment: ' + label, () => {
        const { scope, stream, lane } = engine();
        lane.offset = lane.mainK = lane.discSeq = 0;
        lane.mainSeenAt = scope.Date.now();
        lane.breakActive = true;
        const list = (n, name, map, withCut, hint) => '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:' + n + '\n' + (withCut ? '#EXT-X-DISCONTINUITY\n' : '') +
            '#EXT-X-TWITCH-LIVE-SEQUENCE:' + n + '\n#EXT-X-MAP:URI="' + map + '"\n#EXTINF:2,live\nhttps://fixture.invalid/' + name + '.m4s\n' +
            (hint ? '#EXT-X-TWITCH-PREFETCH:https://fixture.invalid/a41.m4s\n' : '');
        const serve = () => scope.tableServe(stream, lane, scope.Date.now(), false).text;
        scope.tableReach(lane, 40);
        scope.tableAbsorb(lane, scope.tableParse(list(40, 'a40', 'initA', false, next === 41)), 'backup', 'backup A');
        if (next === 41) assert.match(serve(), /#EXT-X-TWITCH-PREFETCH:https:\/\/fixture.invalid\/a41\.m4s/);
        else serve();
        scope.tableReach(lane, next);
        scope.tableAbsorb(lane, scope.tableParse(list(next, 'b' + next, init, cut, false)), 'backup', 'backup ' + tag);
        const text = serve();
        assert.deepEqual(domains(text).at(-1), [expected + '.m4s', domain]);
        assert.equal(text.split('\n').filter(l => l.startsWith('#EXT-X-MAP:')).at(-1), '#EXT-X-MAP:URI="' + init + '"');
        assert.equal(serve(), text, 'same address and domain on replay');
    });
}

for (const between of [true, false]) {
    test('two HTTP 504 ' + (between ? 'with a valid ad-only answer between them keep the session' : 'in a row replace the session'), async () => {
        const { scope, stream, lane } = backupFixture();
        lane.mainEdge = 100;
        let tokens = 0, reads = 0;
        scope.getAccessToken = async () => { tokens++; return new Response('', { status: 500 }); };
        const adOnly = () => new Response('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n' + adTag + commercial);
        await scope.tablePollBackup(stream, lane, async url => {
            if (url === 'site') return adOnly();
            reads++;
            if (reads === 2 && between) return adOnly();
            if (reads <= (between ? 3 : 2)) return new Response('', { status: 504 });
            return new Response(playlist(100));
        });
        if (between) {
            assert.equal(tokens, 0, 'a valid playlist breaks the run of failures');
            assert.ok(reads >= 3);
            assert.ok(stream.BackupEncodingsM3U8Cache.mobile_feed, 'the session is kept');
        } else {
            assert.equal(reads, 2);
            assert.ok(tokens > 0, 'two failures in a row replace the session');
        }
    });
}
