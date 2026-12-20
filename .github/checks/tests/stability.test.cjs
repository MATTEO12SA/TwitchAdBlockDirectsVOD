'use strict';
// 39.1.0: exercise the actual functions in the shipped file. No network or real delays.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { legacySource } = require('./helpers.cjs');

const source = [...legacySource.matchAll(/^    (?:async )?function \w+\([^\n]*\) \{\n[\s\S]*?^    \}$/gm)]
    .map(m => m[0]).join('\n');
// Compile once per script under test. Each case still gets its own fresh global state.
const script = new vm.Script(source + '\ndeclareOptions(globalThis);');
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
    script.runInContext(scope);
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

test('AVC fallback lists the actual video once, keeps audio and restores the original master',async()=>{
    for (const codec of ['hev1.1.6.L150.B0','av01.0.12M.08']) for (const mode of ['groups','ivs','shared','no-avc','no-enhanced']){
        const {scope}=engine();
        const track=(key,size,format,group)=> {
            const label=mode==='ivs'?',STABLE-VARIANT-ID="'+key+'",IVS-NAME="'+key+'"':',VIDEO="'+group+'"';
            const tag=mode==='ivs'||mode==='shared'&&key==='hd'?'':'#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="'+group+'",NAME="'+key+'"\n';
            return tag+variant(size,60,'https://fixture.invalid/'+key+'.m3u8?x=1')
                .replace('avc1.4d',format).replace('CODECS=', 'AUDIO="audio"'+label+',CODECS=');
        };
        const group=mode==='shared'?'both':'enhanced';
        const header='#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="main"\n';
        const high=mode==='no-enhanced'?'':track('top','2560x1440',codec,group);
        const hd=mode==='no-avc'?'':track('hd','1920x1080','avc1.64002a',mode==='shared'?group:'hd');
        const sd=mode==='no-avc'?'':track('sd','640x360','avc1.4d','sd');
        const original=header+high+hd+sd;
        scope.StreamInfos=Object.create(null);
        scope.fetch=async url=>new Response(url===master?original:'#EXTM3U\n');
        scope.hookWorkerFetch();
        const read=async()=>await (await scope.fetch(master)).text();
        assert.equal(await read(),original);
        const stream=scope.StreamInfos.test;
        if(!high||!hd){assert.equal(stream.ModifiedM3U8,null);continue;}
        stream.IsUsingModifiedM3U8=true;
        const result=await read();
        const urls=result.split('\n').filter(l=>l.startsWith('https://')).map(l=>l.trim());
        assert.equal(urls.length,2,mode);
        assert.equal(new Set(urls).size,2,mode);
        assert.ok(result.includes(hd)&&result.includes(sd));
        assert.ok(result.includes(header));
        assert.doesNotMatch(result,/enhanced|2560x1440|top\.m3u8/);
        if(mode==='shared')assert.match(result,/TYPE=VIDEO,GROUP-ID="both"/);
        stream.IsUsingModifiedM3U8=false;
        assert.equal(await read(),original);
    }
});

test('only a fresh AVC opening on the same master skips a second check of the enhanced playlist',async()=>{
    for(const mode of ['same','time','changed','expired','clock','mid','archive','inactive','history','ended','older-reload','sent','retired']){
        const {scope,ad}=fastOpening();
        const top='https://fixture.invalid/high.m3u8';
        const header='#EXTM3U\n#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="1"\n';
        const avc=variant('1920x1080',60,media);
        let body=header+variant('2560x1440',60,top).replace('avc1.4d','hev1.1.6.L150.B0')+avc;
        const reads=[];
        scope.StreamInfos=Object.create(null);
        scope.tablePollBackup=()=>{};
        scope.fetch=async url=>{
            if(url===master)return new Response(body);
            reads.push(url);
            return new Response(ad);
        };
        scope.hookWorkerFetch();
        const read=url=>scope.fetch(url).then(r=>r.text());
        await read(master);
        await read(top);
        const stream=scope.StreamInfos.test,lane=stream.TableLanes[top];
        scope.tableMoveToAvc(stream,lane,'first live AVC',true);
        if(mode==='time')body=body.replace('VALUE="1"','VALUE="2"');
        if(mode==='changed')body=body.replace('version=1','version=2');
        if(mode==='mid')stream.IsMidroll=true;
        if(mode==='archive')stream.ArchiveServed=true;
        if(mode==='inactive')lane.breakActive=false;
        if(mode==='history')lane.coldStart=false;
        if(mode==='ended')stream.IsShowingAd=false;
        if(mode==='sent')stream.OpeningVideoSent=true;
        if(mode==='retired')stream.Retired=true;
        if(mode==='older-reload')stream.LastPlayerReload=lane.mainSeenAt-1;
        scope.advance(mode==='expired'?1000:mode==='clock'?-1:210);
        const result=await read(master);
        assert.deepEqual(reads,mode==='same'||mode==='time'?[top]:[top,top],mode);
        assert.equal(result,(mode==='time'?header.replace('VALUE="1"','VALUE="2"'):header)+avc,mode);
    }
});

function openingHints(size = 14) {
    const {scope,stream,lane}=engine(),now=scope.Date.now(),n=39+size;
    Object.assign(lane,{coldStart:true,breakActive:true,backup:{playerType:'mobile_feed'},offset:1,mainK:1,discSeq:0});
    stream.AdBreakStartedAt=now-420;
    scope.tableReach(lane,n);
    const hint=i=>'#EXT-X-TWITCH-PREFETCH:https://fixture.invalid/'+i+'.ts\n';
    const original=playlist(40,size)+hint(n+1)+hint(n+2);
    scope.tableAbsorb(lane,scope.tableParse(original),'backup','mobile');
    return {scope,stream,lane,now,n,original,read:()=>scope.tableServe(stream,lane,scope.Date.now(),false)};
}

test('the first mobile pre-roll starts on a complete segment and restores both live hints on the next read',()=>{
    for (const size of [5,14]) {
        const {scope,lane,n,original,read}=openingHints(size);
        const first=read(),start=scope.tableParse(first.text);
        assert.equal(first.hi,n-1);
        assert.equal(lane.servedTo,n-1);
        assert.equal(start.mediaSequence,41);
        assert.equal(first.used.newBackup,size-1);
        assert.equal(start.segments,size-1);
        assert.equal(start.hasAds,false);
        const hints=Array.from(start.items.filter(it=>it.hint),it=>it.url);
        assert.deepEqual(hints,[n,n+1].map(i=>'https://fixture.invalid/'+i+'.ts'));
        assert.equal(lane.hintPick.get(n),'backup');
        scope.advance(550);
        const next=read();
        assert.equal(next.lo,first.lo);
        assert.equal(next.hi,n);
        assert.equal(next.used.newBackup,1);
        assert.equal((next.text.match(/#EXT-X-TWITCH-PREFETCH:/g)||[]).length,2);
        assert.ok(next.text.endsWith(original.slice(original.indexOf('https://fixture.invalid/'+n+'.ts'))));
        assert.equal(read().used.newBackup,0);
    }
});

test('the startup hint never replaces another source, a cut, an archive or a normal live edge',()=>{
    for (const mode of ['short','normal','mid','late','future','archive','modified','other','end','cut','init',
        'missing','new-backup','different','main','mixed','hinted','returned','duration','previous']) {
        const size=mode==='short'?4:14;
        const {lane,stream,n,read}=openingHints(size);
        const last=lane.rows.get(n).backup;
        if(mode==='normal')lane.coldStart=false;
        if(mode==='mid')stream.IsMidroll=true;
        if(mode==='late')stream.AdBreakStartedAt-=3580;
        if(mode==='future')stream.AdBreakStartedAt+=421;
        if(mode==='archive')stream.ArchiveServed=true;
        if(mode==='modified')stream.IsUsingModifiedM3U8=true;
        if(mode==='other')lane.backup.playerType='site';
        if(mode==='end')lane.mainEnded=n;
        if(mode==='cut')last.cut=true;
        if(mode==='init')last.map='URI="init.mp4"';
        if(mode==='missing')lane.hints.delete(n+2);
        if(mode==='new-backup')lane.hints.get(n+2).backup.tag='other';
        if(mode==='different')lane.hints.get(n+1).backup.tag='other';
        if(mode==='main')lane.hints.get(n+1).main={...last,tag:'main'};
        if(mode==='mixed')lane.rows.get(n-2).main={...last,tag:'main'};
        if(mode==='hinted')lane.hints.set(n,{backup:last});
        if(mode==='returned')lane.breakActive=false;
        if(mode==='duration')last.dur=2.2;
        if(mode==='previous')lane.hintPick.set(n-1,'backup');
        assert.equal(read().hi,n,mode);
    }
});

test('a change of quality cannot silently rewrite the first mobile segment already announced',()=>{
    const {lane,n,read}=openingHints();
    read();
    const row=lane.rows.get(n),url=row.backup.url;
    row.backup={...row.backup,tag:'another',url:'https://fixture.invalid/new.ts'};
    row.main={...row.backup,tag:'main',url:'https://fixture.invalid/page.ts'};
    const second=read();
    assert.ok(second.text.includes('\n'+url+'\n'));
    assert.doesNotMatch(second.text,/\/(new|page)\.ts/);
    assert.equal(second.used.newBackup,1);
});

test('a real pre-roll shape yields a complete first prefetch without a second mobile request',async()=>{
    const {scope,stream,ad}=fastOpening();
    const requests=[];
    const list=playlist(40,14)+'#EXT-X-TWITCH-PREFETCH:https://fixture.invalid/54.ts\n'+
        '#EXT-X-TWITCH-PREFETCH:https://fixture.invalid/55.ts\n';
    const result=await scope.processPlaylist(media,ad,async url=>{
        requests.push(url);
        return new Response(url==='mobile_feed'?list:ad);
    });
    assert.doesNotMatch(result,/ad\.ts|Amazon/);
    assert.equal(requests.filter(u=>u==='mobile_feed').length,1);
    assert.match(result,/#EXT-X-TWITCH-PREFETCH:https:\/\/fixture\.invalid\/53\.ts\n/);
    assert.equal(scope.messages.find(m=>m.key==='OpeningVideoReady')?.backup,13);
    assert.equal(stream.TableBackupNumbers,13);
});

test('the first live number and Twitch elapsed time agree even with variable segment lengths', async () => {
    const {scope,stream}=engine();
    stream.TableActive=true;
    const lengths=[5100,3234,5000,4800,5030,3100,5000,4140,2000];
    const elapsed=n=>lengths.slice(0,n).reduce((a,b)=>a+b,100000);
    for (const [first,size] of [[0,6],[0,7],[1,7],[4,5]]){
        const parts=lengths.slice(first,first+size).map((ms,i)=>{
            const n=first+i;
            return '#EXT-X-PROGRAM-DATE-TIME:'+new Date(1700000000000+elapsed(n)).toISOString()+
                '\n#EXTINF:'+ms/1000+',live\nhttps://fixture.invalid/'+(100+n)+'.ts\n';
        });
        const input='#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:'+(100+first)+
            '\n#EXT-X-TWITCH-LIVE-SEQUENCE:'+(100+first)+'\n#EXT-X-TWITCH-ELAPSED-SECS:'+elapsed(first)/1000+
            '\n#EXT-X-TWITCH-TOTAL-SECS:'+elapsed(first+size)/1000+'\n'+parts.join('');
        const out=scope.tableParse(await scope.processPlaylist(media,input,scope.fetch));
        const n=out.firstLive.n-100;
        assert.equal(Math.round(out.elapsed*1000),elapsed(n));
        assert.equal(out.firstLive.url,'https://fixture.invalid/'+(100+n)+'.ts');
        scope.advance(1100);
    }
});

test('the stream clock never borrows durations from a splice, a backup or an uncertain date',()=>{
    const {scope}=engine();
    for (const mode of ['live','missing','date','cut','init','source','backup','ad','session','archive','far']){
        const lane={cuts:new Set(),rows:new Map(),breakActive:mode==='ad',sessionNumbers:mode==='session'};
        if(mode==='archive')lane.archiveCut=1;
        for(let i=0;i<3;i++)lane.rows.set(i,{main:{dur:4,live:true,pdt:i*4000,tag:'a',map:'a'}});
        if(mode==='missing')lane.rows.delete(1);
        if(mode==='date')lane.rows.get(1).main.pdt+=4000;
        if(mode==='cut')lane.cuts.add(2);
        if(mode==='init')lane.rows.get(1).main.map='b';
        if(mode==='source')lane.rows.get(1).main.tag='b';
        const source=n=>mode==='backup'&&n===1?'backup':'main';
        const end=mode==='far'?61:2;
        for (const [firstN,lo] of [[0,end],[end,0]]) {
            const actual=scope.tableElapsed({elapsed:100,firstN},lo,lane,source);
            assert.equal(actual,100+(lo-firstN)*(mode==='live'?4:2),mode);
        }
    }
});

test('silent-break checks require two live segments, keep the table intact and ignore late answers', async () => {
    const { scope, stream, lane } = engine();
    stream.IsShowingAd = true;
    let reply, count = 0;
    const last = scope.serveLiveTable.lastBreak = {
        url: media, streamInfo: stream,
        realFetch: async url => { count++; assert.equal(url, media); return new Response(await reply); }
    };
    for (const [body, expected] of [
        ['error', null], [playlist(20, 1), null], [playlist(20), 'live'],
        [playlist(20) + '#EXT-X-ENDLIST\n', 'ended'],
        [playlist(20) + '#EXT-X-CUE-OUT:30\n#EXTINF:2,Amazon\nhttps://fixture.invalid/ad.ts\n', 'ad']
    ]) {
        reply = body;
        scope.messages.length = 0;
        await scope.checkSilentBreak(1);
        assert.deepEqual(scope.messages.map(m => m.status), expected ? [expected] : []);
        assert.equal(lane.servedTo, null);
        assert.equal(lane.rows.size, 0);
    }
    scope.messages.length = 0;
    let resolve;
    reply = new Promise(r => { resolve = r; });
    const pending = scope.checkSilentBreak(2);
    await scope.checkSilentBreak(3);
    assert.equal(count, 6);
    scope.serveLiveTable.lastBreak = { ...last, busy: false };
    resolve(playlist(40));
    await pending;
    stream.Retired = true;
    await scope.checkSilentBreak(4);
    assert.equal(count, 6);
    assert.deepEqual(scope.messages, []);
});

test('silent-break recovery respects the current player, renews the wait on ads and caps retries', () => {
    const { scope } = engine();
    const now = () => scope.Date.now();
    const posts = [], reloads = [];
    const worker = { postMessage: m => posts.push(m) };
    const player = { core: { worker } };
    const gap = { video: { isConnected: true }, since: now() - 6000 };
    const watch = { worker, path: '/test', seen: now() - 6000 };
    scope.location.pathname = watch.path;
    scope.document = {};
    scope.isPageHidden = () => false;
    scope.doTwitchPlayerTask = (...args) => reloads.push(args);
    const state = scope.playerBufferState = { silentBreak: watch, inAdBreak: true, hasHadData: true, lastReloadAt: 0 };
    const tick = () => scope.recoverSilentBreak(player, gap);
    for (const [obj, key, value] of [[state,'inAdBreak',false], [state,'hasHadData',false], [state,'lastReloadAt',now()],
        [watch,'path','/elsewhere'], [watch,'worker',{}], [watch,'seen',now()], [gap.video,'isConnected',false],
        [gap,'since',now()], [scope.document,'pictureInPictureElement',{}], [scope,'isPageHidden',()=>true]]) {
        const old = obj[key];
        obj[key] = value;
        tick();
        obj[key] = old;
    }
    assert.equal(posts.length, 0);
    tick(); tick();
    assert.equal(posts.length, 1);
    scope.advance(29000);
    watch.seen = now();
    scope.advance(6000);
    tick();
    assert.equal(posts.length, 2);
    assert.equal(reloads.length, 0);
    scope.advance(24000);
    tick();
    assert.equal(reloads.length, 1);
    assert.equal(state.silentBreak, null);
    assert.equal(state.silentRestart, undefined, 'a skipped reload cannot suppress the post-ad check');
    state.silentBreak = watch;
    scope.advance(60000);
    tick();
    assert.equal(reloads.length, 1);
});

test('pre-roll: no wait banner on a cold player, regular break notice still works', () => {
    const {scope}=engine();
    const overlay={P:{},style:{},dataset:{}};
    scope.getPlayerRootDiv=()=>({querySelector:()=>overlay});
    scope.hideTwitchAdOverlays=()=>{};
    scope.playerBufferState={isLive:true};
    for (const waitingForLive of [true,false,true]) {
        scope.updateAdblockBanner({hasAds:true,isStrippingAdSegments:true,waitingForLive,channel:'test'});
        assert.equal(overlay.dataset.tasChannel,'test');
        assert.equal(overlay.style.display,waitingForLive?'none':'block');
        assert.equal(overlay.P.textContent,waitingForLive?'':'Pub bloquée');
        assert.equal(scope.isActivelyStrippingAds,true);
    }
});

test('pre-roll: a silent player with no frame can restart only after the worker confirms live video', () => {
    const {scope}=engine();
    const posts=[],reloads=[];
    const worker={postMessage: m=>posts.push(m)};
    const gap={video:{isConnected:true},since:scope.Date.now()-7000};
    const watch={worker,path:'/test',seen:gap.since,opening:true};
    scope.location.pathname=watch.path;
    scope.document={};
    scope.isPageHidden=()=>false;
    scope.doTwitchPlayerTask=(...args)=>reloads.push(args);
    scope.playerBufferState={silentBreak:watch,inAdBreak:true,hasHadData:false,lastReloadAt:0};
    const tick=()=>scope.recoverSilentBreak({core:{worker}},gap);
    tick();
    assert.equal(posts.length,1);
    scope.advance(31000);
    tick();
    assert.equal(reloads.length,0);
    assert.equal(posts.length,2);
    watch.live=true;
    tick();tick();
    assert.equal(reloads.length,1);
    assert.equal(scope.playerBufferState.silentBreak,null);
});

test('only an actual silent restart suppresses post-ad on this worker, page and break for 15 s', () => {
    const { scope } = engine();
    const worker = { postMessage() {} };
    const now = scope.Date.now();
    const gap = { video: { isConnected: true }, since: now - 7000 };
    const path = scope.location.pathname = '/test';
    const state = scope.playerBufferState = {
        silentBreak: { worker, path, seen: now - 7000, live: true, gap, started: now - 7000 },
        inAdBreak: true, hasHadData: true, lastReloadAt: 0, reloadId: 7
    };
    scope.document = {};
    scope.isPageHidden = () => false;
    scope.doTwitchPlayerTask = () => {
        state.lastReloadPath = path;
        state.lastReloadAt = now;
        state.reloadId++;
    };
    const skip = () => scope.alreadyRestartedBreak(state, worker);
    assert.equal(skip(), false);
    scope.recoverSilentBreak({ core: { worker } }, gap);
    assert.equal(state.reloadId, 8);
    assert.equal(skip(), true);
    assert.equal(scope.alreadyRestartedBreak(state, {}), false);
    assert.equal(scope.alreadyRestartedBreak({ ...state, reloadId: 9 }, worker), false);
    assert.equal(scope.alreadyRestartedBreak({ ...state, inAdBreak: false }, worker), false);
    scope.location.pathname = '/different';
    assert.equal(skip(), false);
    scope.location.pathname = path;
    scope.advance(14999);
    assert.equal(skip(), true);
    scope.advance(1);
    assert.equal(skip(), false);
});

test('only an uncommitted Auto live player gets an initial bitrate, once and without a quality switch', () => {
    for (const mode of ['auto','manual','saved','vod','started','save-data','slow','missing','throws','unknown','line-5','line-2','line-10']) {
        const { scope } = engine();
        const calls = [];
        const player = {
            isAutoQualityMode: () => mode !== 'manual',
            getQuality: () => ({ group: mode === 'started' ? '720p60' : '' }),
            setQuality: () => calls.push('forced'),
            setAutoQualityMode: () => calls.push('changed Auto'),
            setAutoInitialBitrate: b => { if (mode === 'throws') throw Error('unavailable'); calls.push(b); }
        };
        if (mode === 'missing') delete player.setAutoInitialBitrate;
        scope.navigator = { connection: { saveData: mode === 'save-data', effectiveType: mode === 'slow' ? '2g' : '4g',
            ...(mode.startsWith('line-') && { downlink: Number(mode.slice(5)) }) } };
        scope.primedLivePlayers = new WeakSet();
        scope.localStorage = { getItem: () => mode === 'saved' ? '{"default":"360p30"}' : mode === 'unknown' ? '{' : null,
            setItem: () => calls.push('storage') };
        scope.getPlayerAndState = () => ({ player, state: { props: { content: { type: mode === 'vod' ? 'vod' : 'live' } } } });
        scope.primeLiveQuality();
        scope.primeLiveQuality();
        // Claude, 14 Dec 2026: the browser's own estimate of the line (Mbit/s) bounds the first guess; a slow line keeps
        // Twitch's cautious start instead of a first 720p segment it would wait for.
        const expected = { auto: [4500000], 'line-10': [4500000], 'line-5': [3500000] }[mode] || [];
        assert.deepEqual(calls, expected, mode);
    }
});

test('a regular backup offering only 360p waits behind 720p, then remains usable if 720p carries ads', async () => {
    const { scope, stream, lane } = backupFixture();
    stream.BackupEncodingsM3U8Cache.mobile_feed = '#EXTM3U\n' + variant('640x360', 60, 'low');
    stream.BackupEncodingsM3U8Cache.site = '#EXTM3U\n' + variant('1280x720', 60, 'high');
    const open = () => scope.tableOpenBackup(stream, lane, scope.fetch, lane.generation);
    assert.ok(await open());
    assert.equal(lane.backup.url,'high');
    assert.ok(!lane.backupTried.has('mobile_feed'));
    stream.BackupSessionAdSince.site = scope.Date.now();
    lane.backup = null;
    assert.ok(await open());
    assert.equal(lane.backup.url,'low');
    assert.ok(lane.backupTried.has('mobile_feed'));
    lane.backup.lastLive = 42;
    const reads = [];
    await scope.tableCheckQuality(stream, lane, lane.backup, async url => {
        reads.push(url);
        return new Response(playlist(41));
    });
    assert.deepEqual(reads, ['high']);
    assert.equal(lane.backup.url, 'high');
    assert.ok(!lane.backupTried.has('mobile_feed'));
});

test('a player already at 360p can still match that quality on its first backup', async () => {
    const { scope, stream, lane } = backupFixture();
    stream.Urls[media].Resolution = '640x360';
    stream.BackupEncodingsM3U8Cache.mobile_feed = '#EXTM3U\n' + variant('640x360', 60, 'low');
    assert.ok(await scope.tableOpenBackup(stream, lane, scope.fetch, lane.generation));
    assert.equal(lane.backup.url, 'low');
});

test('prefer 720p30 over 360p60 for a 1080p60 player, fps still breaks ties', () => {
    const { scope, stream } = engine();
    const text = '#EXTM3U\n' + variant('640x360', 60, 'low') + variant('1280x720', 30, 'better');
    assert.equal(scope.tablePickVariant(text, stream.Urls[media]).url, 'better');
    assert.equal(scope.tablePickVariant(text + variant('1280x720', 60, 'best'), stream.Urls[media]).url, 'best');
});

// 39.1.1: end-of-break races and enhanced-only players.
test('a session ending during JSON decoding cannot start the master either',async()=>{
    const {scope,stream}=engine();
    let release,reads=0;
    scope.getAccessToken=async()=>({status:200,json:()=>new Promise(r=>{release=r;})});
    const pending=scope.openBackupSession(stream,'site',async()=>{
        reads++;
        return new Response('#EXTM3U\n'+variant('1920x1080',60,media));
    });
    await new Promise(setImmediate);
    scope.tableBreakEnded(stream,scope.Date.now());
    release({streamPlaybackAccessToken:{value:'sample',signature:'sample'}});
    assert.equal(await pending,null);
    assert.equal(reads,0);
});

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

for (const codec of ['hev1.1.6.L150.B0','av01.0.12M.08']) {
    test('pre-roll: no decoder change for ads alone, then the main stream plays in '+codec, async () => {
        const {scope,stream,lane}=backupFixture(codec);
        stream.IsShowingAd=lane.breakActive=false;
        stream.ModifiedM3U8='avc-master';
        scope.setTimeout=()=>{};
        const reads=[];
        const ad='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n'+adTag+commercial;
        const waiting=await scope.processPlaylist(media,ad,async url=>{
            reads.push(url);
            return new Response(ad);
        });
        assert.deepEqual(reads,['mobile_feed','site']);
        assert.doesNotMatch(waiting,/ad\.ts|EXT-X-MAP|EXT-X-ENDLIST/);
        assert.ok(scope.messages.some(m=>m.waitingForLive));
        assert.equal(stream.IsUsingModifiedM3U8,false);
        assert.equal(lane.top,null);
        const live=await scope.processPlaylist(media,playlist(102),scope.fetch);
        assert.match(live,/104\.ts/);
        assert.ok(!scope.messages.some(m=>m.kind?.startsWith('codec-')));
    });
}

test('pre-roll: a marker alone or an ad without a sequence must not trigger an empty AVC reload', async () => {
    for (const payload of [adTag, adTag+commercial]) {
        const {scope,stream,lane}=backupFixture('hev1.1.6.L150.B0');
        stream.IsShowingAd=lane.breakActive=false;
        stream.ModifiedM3U8='avc-master';
        scope.setTimeout=()=>{};
        const waiting=await scope.processPlaylist(media,'#EXTM3U\n'+payload,async ()=>new Response('#EXTM3U\n'+adTag+commercial));
        assert.doesNotMatch(waiting,/ad\.ts|EXT-X-MAP|EXT-X-ENDLIST/);
        assert.ok(scope.messages.some(m=>m.waitingForLive));
        assert.equal(stream.IsUsingModifiedM3U8,false);
    }
});

test('pre-roll: live AVC alongside an HEVC ad in the same session is still usable', async () => {
    const {scope,stream,lane}=backupFixture('hev1.1.6.L150.B0');
    stream.IsShowingAd=lane.breakActive=false;
    stream.ModifiedM3U8='avc-master';
    scope.setTimeout=()=>{};
    const reads=[];
    for (const name of scope.BackupPlayerTypes)
        stream.BackupEncodingsM3U8Cache[name]+=variant('1920x1080',60,name+'-hevc').replace('avc1.4d','hev1.1.6.L150.B0');
    const ad='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n'+adTag+commercial;
    await scope.processPlaylist(media,ad,async url=>{
        reads.push(url);
        return new Response(url==='mobile_feed'?playlist(100):ad);
    });
    assert.deepEqual(reads.slice(0,2),['mobile_feed-hevc','site-hevc']);
    assert.ok(reads.includes('mobile_feed'));
    assert.deepEqual(scope.messages.filter(m=>m.key==='ReloadPlayer').map(m=>m.kind),['codec-avc']);
    assert.equal(lane.rows.size,0);
});

test('pre-roll: an old HEVC request cannot interrupt another rendition that has started playing', async () => {
    const {scope,stream,lane}=backupFixture('hev1.1.6.L150.B0');
    stream.IsShowingAd=lane.breakActive=false;
    stream.ModifiedM3U8='avc-master';
    scope.setTimeout=()=>{};
    const ad='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n'+adTag+commercial;
    let release;
    const hold=new Promise(r=>{release=r;});
    const first=scope.processPlaylist(media,ad,async ()=>{await hold;return new Response(playlist(100));});
    await new Promise(setImmediate);
    scope.advance(200);
    const second=media+'-second';
    scope.StreamInfosByUrl[second]=stream;
    stream.Urls[second]={...stream.Urls[media],Codecs:'avc1.4d'};
    assert.match(await scope.processPlaylist(second,ad,async ()=>new Response(playlist(100))),/102\.ts/);
    const count=scope.messages.length;
    release();
    assert.doesNotMatch(await first,/ad\.ts|102\.ts/);
    assert.equal(stream.IsUsingModifiedM3U8,false);
    assert.equal(stream.AllBackupsAdLaden,false);
    assert.ok(!scope.messages.slice(count).some(m=>m.waitingForLive || m.key==='ReloadPlayer'));
});

test('pre-roll: an AVC ad near its end retains the same session past 60 seconds', async () => {
    const {scope,stream,lane}=backupFixture('hev1.1.6.L150.B0');
    stream.ModifiedM3U8='avc-master';
    const start=scope.Date.now();
    const ad='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n'+adTag.trim()+',START-DATE="'+new Date(start).toISOString()+'",DURATION=66\n'+commercial;
    for (const type of scope.BackupPlayerTypes) stream.BackupSessionAdSince[type]=start;
    scope.advance(60000);
    lane.mainSeenAt=scope.Date.now();
    lane.coldStart=true;
    scope.setTimeout=()=>{};
    scope.tablePollBackup(stream,lane,async ()=>new Response(ad));
    await new Promise(setImmediate);
    assert.equal(lane.backupRounds,1);
    assert.ok(stream.BackupEncodingsM3U8Cache.mobile_feed);
    assert.equal(stream.IsUsingModifiedM3U8,false);
});

test('pre-roll: the first live AVC number after ads counts only on an empty opening', async () => {
    for (const mode of ['cold','already-playing','archive','before','ended','unrelated']) {
        const {scope,stream,lane}=backupFixture('hev1.1.6.L150.B0');
        stream.ModifiedM3U8='avc-master';
        stream.OpeningVideoSent=mode==='already-playing';
        stream.ArchiveServed=mode==='archive';
        lane.coldStart=mode!=='unrelated';
        lane.backupTried.add('mobile_feed');
        const one='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n'+adTag+commercial+
            '#EXT-X-TWITCH-LIVE-SEQUENCE:101\n#EXTINF:2,live\nhttps://fixture.invalid/101.ts\n';
        const list=mode==='before'?playlist(100)+adTag+commercial:one+(mode==='ended'?'#EXT-X-ENDLIST\n':'');
        assert.ok(scope.tableBackupHasAd(scope.tableParse(one)));
        assert.equal(await scope.tableFindOpeningAvc(stream,lane,async()=>new Response(list),lane.generation),mode==='cold',mode);
        assert.equal(lane.rows.size,0);
    }
});

test('pre-roll: a late AVC response requires the same opening, current session and live video', async () => {
    for (const mode of ['live','ad','expired','retired','new-generation','main-back','stale-master','error']) {
        const {scope,stream,lane}=backupFixture('hev1.1.6.L150.B0');
        stream.ModifiedM3U8='avc-master';
        lane.coldStart=true;
        lane.backupTried.add('mobile_feed');
        let release;
        const pending=scope.tableFindOpeningAvc(stream,lane,async ()=>new Promise(r=>{release=r;}),lane.generation);
        await new Promise(setImmediate);
        if(mode==='expired')scope.advance(13000);
        if(mode==='retired')scope.retireStream(stream);
        if(mode==='new-generation')lane.generation++;
        if(mode==='main-back')lane.top=101;
        if(mode==='stale-master')stream.BackupEncodingsM3U8Cache.mobile_feed='replacement';
        release(new Response(mode==='ad'?'#EXTM3U\n'+adTag+commercial:playlist(100),{status:mode==='error'?503:200}));
        assert.equal(await pending,mode==='live',mode);
        assert.equal(lane.rows.size,0);
        assert.equal(stream.IsUsingModifiedM3U8,false);
    }
});

test('pre-roll: HEVC can change decoder once an AVC session has actual video', async () => {
    const {scope,stream,lane}=backupFixture('hev1.1.6.L150.B0');
    stream.IsShowingAd=lane.breakActive=false;
    stream.ModifiedM3U8='avc-master';
    scope.setTimeout=()=>{};
    const ad='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n'+adTag+commercial;
    const first=await scope.processPlaylist(media,ad,async url=>new Response(url==='site'?playlist(100):ad));
    assert.doesNotMatch(first,/ad\.ts|102\.ts|EXT-X-MAP|EXT-X-ENDLIST/);
    assert.equal(lane.rows.size,0);
    assert.equal(stream.IsUsingModifiedM3U8,true);
    assert.deepEqual(scope.messages.filter(m=>m.key==='ReloadPlayer').map(m=>m.kind),['codec-avc']);
});

test('only an idle rendition with no clean backup can yield its next round to the active one', async () => {
    for (const [age, otherAge, polling, exhausted, skip] of [
        [4000, 0, true, true, true], [3999, 0, true, true, false], [4500, 4000, true, true, false],
        [4500, 0, false, true, false], [4500, 0, true, false, false]
    ]) {
        const { scope, stream, lane } = backupFixture();
        const other = scope.tableLane(stream, media + '&alternate');
        Object.assign(other, {mainSeenAt:scope.Date.now()-otherAge, backupPolling:polling, breakActive:true});
        lane.mainSeenAt -= age;
        lane.roundFoundNothing = exhausted;
        const reads = [];
        const read = async url => { reads.push(url); lane.breakActive = false; return new Response(playlist(100)); };
        await scope.tablePollBackup(stream, lane, read);
        assert.deepEqual(reads, skip ? [] : ['mobile_feed']);
        assert.equal(lane.backupPolling, false);
        if (skip) {
            lane.mainSeenAt = scope.Date.now();
            await scope.tablePollBackup(stream, lane, read);
            assert.deepEqual(reads, ['mobile_feed'], 'the player came back to the old quality');
        }
    }
});

test('an ad close to its advertised end can keep its session briefly past 60 s without declaring video clean', async () => {
    for (const [age, remaining, keep, enabled = true] of [
        [60000, 6000, true], [61000, -8000, true], [62000, 12000, true], [60000, 12001, false],
        [61000, -8001, false], [75000, 1000, false], [60000, null, false], [60000, 500, false, false]
    ]) {
        const { scope, stream, lane } = backupFixture();
        scope.KeepBackupSessions = enabled;
        scope.BackupPlayerTypes = ['mobile_feed'];
        const since = scope.Date.now() - age;
        stream.BackupSessionAdSince.mobile_feed = since;
        const start = new Date(since).toISOString();
        const marker = remaining === null ? adTag : adTag.trim() + ',START-DATE="' + start +
            '",DURATION=' + ((age + remaining) / 1000) + '\n';
        // Stop at the first wait after one unsuccessful round.
        scope.setTimeout = (fn, ms) => {
            if (ms === 500) { lane.breakActive = false; queueMicrotask(fn); }
        };
        await scope.tablePollBackup(stream, lane, async () => new Response(
            '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n' + marker + commercial));
        assert.equal(Boolean(stream.BackupEncodingsM3U8Cache.mobile_feed), keep, JSON.stringify({age,remaining,enabled}));
        assert.equal(lane.rows.size, 0);
        assert.equal(stream.AllBackupsAdLaden, true);
        assert.equal(lane.backup, null);
    }
});

test('one live segment on an abandoned quality cannot delay the same confirmed return on another quality', async () => {
    for (const first of [100, 101, null]) {
        const { scope, stream, lane } = engine();
        const other = scope.tableLane(stream, 'other');
        // A broken parser can turn even the return into an endless break.
        // Keep this test independent of the backup loop and its virtual clock.
        scope.tablePollBackup = () => {};
        stream.IsShowingAd = true;
        stream.TableActive = true;
        lane.breakActive = other.breakActive = true;
        other.mainSeenAt = scope.Date.now();
        other.returnNumber = first;
        const tail = count => '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:99\n' + adTag + commercial +
            playlist(100, count).split('\n').slice(2).join('\n');
        const read = body => scope.processPlaylist(media, body, scope.fetch);
        const out = await read(tail(2));
        assert.match(out, /101\.ts/);
        assert.equal(stream.IsShowingAd, first !== 100);
        if (first === 100) {
            await read(tail(1));
            assert.equal(stream.IsShowingAd, false, 'a late one-segment answer reopened the break');
            assert.equal(scope.messages.filter(m => m.key === 'ReloadPlayer').length, 1);
        } else {
            scope.advance(6100);
            await read(tail(3));
            assert.equal(stream.IsShowingAd, false);
        }
    }
});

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

// 39.2.1: verify effects of filtering, not just the input labels. (40.0.0: one engine, the table; 39.x also ran the 38.5.0 one.)
test('no unsolicited opening-ad segment read', async () => {
    const { scope } = engine();
    scope.tablePollBackup = () => {};
    scope.BackupPlayerTypes = [];
    scope.PreferLowQualityBackup = false;
    const reads = [];
    scope.fetch = async url => { reads.push(url); return new Response(''); };
    const text = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n' + adTag + commercial;
    await scope.processPlaylist(media, text, scope.fetch);
    assert.deepEqual(reads, []);
});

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

// 40.0.0: the second half (a real leak through the compatibility engine) went with that engine.
test('a protected unmarked segment does not spend the missed-ad alert', async () => {
    const { scope, stream } = engine();
    stream.TableActive = true;
    const unknown = playlist(10) + commercial;
    await scope.processPlaylist(media, unknown, scope.fetch);
    assert.ok(scope.AdSegmentCache.has('https://fixture.invalid/ad.ts'));
    assert.equal(scope.messages.filter(m => m.key === 'MissedAdAlarm').length, 0);
});

// 40.0.0: the compatibility engine (38.5.0) and its tests are gone: one engine, the table.
test('normal live playback checks markers once', async () => {
    const { scope, stream } = engine();
    const tags = scope.hasAdTags;
    let scans = 0;
    scope.hasAdTags = text => { scans++; return tags(text); };
    scope.HasTriggeredPlayerReload = true;
    const text = playlist(21);
    assert.equal(await scope.processPlaylist(media, text, scope.fetch), text);
    assert.equal(scans, 1);
    assert.equal(stream.LastSeenAt, scope.Date.now());
    assert.equal(stream.LastPlayerReload, scope.Date.now());
    assert.equal(scope.messages.at(-1).key, 'UpdateAdBlockBanner');
    assert.equal(scope.messages.at(-1).hasAds, false);
    await scope.processPlaylist(media, text + commercial, scope.fetch);
    assert.equal(scope.messages.filter(m => m.key === 'MissedAdAlarm').length, 1);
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

test('a late mobile failure leaves the remaining budget to fetch, once', async () => {
    for (const spent of [0,749,750,900]) {
        const {scope}=engine();
        scope.ManagedMedia=new Map([[media,'test']]);
        scope.workerRequest=async()=>{scope.advance(spent);return new Response('',{status:503});};
        let calls=0;
        scope.setTimeout=(fn,ms)=>{assert.equal(ms,750-spent);return 1;};
        scope.clearTimeout=()=>{};
        const got=await scope.fetchPlaylistWithin(async()=>{calls++;return new Response('ok');},media,750);
        assert.equal(calls,Number(spent<750));
        assert.equal(got.status,spent<750?200:504);
        assert.equal(scope.ManagedMedia.size,0);
    }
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
    for (const mode of ['end', 'generation', 'cache', 'retired', 'newer low']) {
        const { scope, stream, lane, low } = autoplayFixture();
        const read = async () => {
            if (mode === 'end') lane.breakActive = false;
            if (mode === 'generation') lane.generation++;
            if (mode === 'cache') stream.BackupEncodingsM3U8Cache.mobile_feed = null;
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

// 40.0.0: one engine. A token that comes after the break started opens its session for the break (the break shares the
// warm-up's request, see openBackupSession); the next type is left to the break. The 38.5.0 engine dropped it.
test('warm-up ignores retired streams; a token arriving after a break started opens its session for the break', async () => {
    for (const mode of ['retired', 'break']) {
        const { scope, stream } = engine();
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
        assert.deepEqual([tokens,masters,stream.BackupOpening.size], mode === 'break' ? [1,1,0] : [1,0,0], mode);
        assert.equal(!!stream.BackupEncodingsM3U8Cache.mobile_feed, mode === 'break', mode);
        assert.equal(stream.WarmBackupBusy,false);
    }
});

test('warm-up discards an HTML master and can retry after the refresh interval', async () => {
    {
        const { scope, stream } = engine();
        scope.WarmBackupTypes = ['site'];
        scope.getAccessToken = async () => Response.json({ streamPlaybackAccessToken:{ value:'test',signature:'test' } });
        const warm = scope.keepBackupsReady;
        await warm(stream, async () => new Response('<html>unavailable</html>'));
        assert.ok(!stream.BackupEncodingsM3U8Cache.site);
        scope.advance(scope.WarmBackupCheckMs + 1);
        const ok = '#EXTM3U\n' + variant('1920x1080',60,media);
        await warm(stream, async () => new Response(ok));
        assert.equal(stream.BackupEncodingsM3U8Cache.site,ok);
    }
});

test('warm-up reads just the master and only refreshes expired sessions', async () => {
    {
        const { scope, stream } = engine();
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

function fastOpening() {
    const ctx=engine();
    const {scope,stream}=ctx;
    const small='https://fixture.invalid/small.m3u8';
    stream.ResolutionList.push(stream.Urls[small]={Url:small,Resolution:'640x360',FrameRate:30,Codecs:'avc1.4d'});
    const ad='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n'+adTag+commercial;
    const opens=[],reads=[],timers=new Map();
    scope.setTimeout=(fn,ms)=>{timers.set(fn,ms);return fn;};
    scope.clearTimeout=fn=>timers.delete(fn);
    scope.openBackupSession=async (info,type)=>{
        opens.push(type);
        info.BackupSessionStartedAt[type]=scope.Date.now();
        return info.BackupEncodingsM3U8Cache[type]='#EXTM3U\n'+variant(type==='autoplay'?'640x360':'1920x1080',60,type);
    };
    const poll=async (ms=1000) => {
        const timer=[...timers].find(([,delay])=>delay===ms)?.[0];
        assert.ok(timer,'expected timer '+ms+' ms, found '+[...timers.values()]);
        timers.delete(timer);
        scope.advance(ms);
        timer();
        await new Promise(setImmediate);
    };
    return {...ctx,small,ad,opens,reads,poll,timers};
}

// Real Edge timings: 599 ms for the first page list, with the mobile master ready at +72 ms.
function opening15() {
    const ctx=fastOpening(), {scope,stream,ad}=ctx;
    const url='https://fixture.ttvnw.net/fast.m3u8';
    const list='#EXTM3U\n'+variant('1920x1080',60,url);
    const calls=[];
    let send, complete;
    Object.assign(stream,{MobilePrepared:true,MayShowAds:true});
    stream.BackupEncodingsM3U8Cache.mobile_feed=list;
    stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
    scope.MobileManager=true;
    scope.ManagedMedia.set(url,'test');
    scope.fetch=async input=>{
        if(input===media) return new Promise(resolve=>{send=body=>resolve(new Response(body));});
        return new Response(ad);
    };
    scope.workerRequest=({variant})=>{
        calls.push(variant);
        return new Promise(resolve=>{complete=body=>resolve(new Response(body));});
    };
    scope.hookWorkerFetch();
    const start=()=>scope.fetch(media).then(response=>response.text());
    return {...ctx,calls,url,list,start,deliver:body=>send(body),answer:body=>complete(body)};
}

test('first mobile list: overlap a slow eligible opening and use exactly one matching list',async()=>{
    for (const ready of [true,false]) {
        const {start,scope,ad,poll,deliver,answer,calls,url,lane,stream}=opening15();
        let text;
        start().then(t=>{text=t;});
        await poll(120);
        assert.deepEqual(calls,[url]);
        assert.equal(text,undefined);
        if(ready)answer(playlist(100));
        scope.advance(479);
        deliver(ad);
        await new Promise(setImmediate);
        if(!ready)answer(playlist(100));
        await new Promise(setImmediate);
        assert.match(text,/102\.ts/);
        assert.doesNotMatch(text,/ad\.ts|Amazon/);
        assert.equal(lane.backup.playerType,'mobile_feed');
        assert.deepEqual(calls,[url]);
        assert.ok(!stream.FirstMobile);
        assert.ok(stream.TableSpent.has('mobile_feed'));
    }
});

// A real pre-roll in Edge: the mobile master arrived 127 ms after the
// primary request, which took 588 ms. Its mobile media list took 505 ms.
function lateMobileMaster() {
    const ctx=opening15(),{stream,list}=ctx;
    delete stream.BackupEncodingsM3U8Cache.mobile_feed;
    let finish,fail;
    const opening=new Promise((resolve,reject)=>{finish=resolve;fail=reject;});
    opening.catch(()=>{}); // The caller of openBackupSession also observes failures.
    stream.BackupOpening.set('mobile_feed',opening);
    const ready=(current=list)=>{
        stream.BackupEncodingsM3U8Cache.mobile_feed=current;
        finish(list);
    };
    return {...ctx,ready,fail};
}

test('first mobile list: catch the master at 127 ms and reuse its one pending request at 588 ms',async()=>{
    const {start,scope,ready,poll,deliver,ad,answer,calls,url,stream,lane}=lateMobileMaster();
    let text;
    start().then(t=>{text=t;});
    await poll(120);
    assert.deepEqual(calls,[]);
    scope.advance(7);
    ready();
    await new Promise(setImmediate);
    assert.deepEqual(calls,[url]);
    scope.advance(461);
    deliver(ad);
    await new Promise(setImmediate);
    assert.equal(text,undefined);
    scope.advance(44);
    answer(playlist(100));
    await new Promise(setImmediate);
    assert.match(text,/102\.ts/);
    assert.doesNotMatch(text,/ad\.ts|Amazon/);
    assert.equal(lane.backup.playerType,'mobile_feed');
    assert.deepEqual(calls,[url]);
    assert.ok(!stream.FirstMobile);
});

test('first mobile list: stop at a native response and recheck late, replaced or rejected sessions',async()=>{
    for (const mode of ['clear','headers','retired','switched','replaced','failed','ad-free','unmanaged']) {
        const {start,scope,stream,poll,deliver,ready,fail,calls,url,list}=lateMobileMaster();
        const native=start();
        await poll(120);
        if(mode==='clear') {
            deliver(playlist(99));
            assert.equal(await native,playlist(99));
        }
        if(mode==='headers') {
            scope.processPlaylist=async()=>new Promise(()=>{});
            deliver(playlist(99));
            await new Promise(setImmediate);
        }
        if(mode==='retired')stream.Retired=true;
        if(mode==='switched')delete scope.StreamInfosByUrl[media];
        if(mode==='ad-free')stream.ViewerAdFree=true;
        if(mode==='unmanaged')scope.ManagedMedia.delete(url);
        if(mode==='failed')fail(Error('session failed'));
        else ready(mode==='replaced'?list+'#EXT-X-VERSION:4\n':list);
        await new Promise(setImmediate);
        assert.deepEqual(calls,[],mode);
        assert.ok(!stream.FirstMobile,mode);
    }
});

test('first mobile list: an early ad, empty list or in-flight error cannot hide the next live answer',async()=>{
    for (const mode of ['ad','empty','prior','pending-ad','pending-error','always-ad']) {
        const {start,scope,ready,poll,deliver,ad,answer,calls,url,stream}=lateMobileMaster();
        const pending=mode.startsWith('pending-');
        let text;
        start().then(t=>{text=t;});
        await poll(120);
        scope.advance(7);
        ready();
        await new Promise(setImmediate);
        const before='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:98\n#EXT-X-TWITCH-LIVE-SEQUENCE:98\n'+
            '#EXTINF:2,live\nhttps://fixture.invalid/old.ts\n'+adTag+commercial;
        if(!pending)answer(mode==='empty'?'#EXTM3U\n':mode==='prior'?before:ad);
        await new Promise(setImmediate);
        scope.advance(461);
        deliver(ad);
        await new Promise(setImmediate);
        if(pending){
            scope.advance(100);
            answer(mode==='pending-ad'?ad:'not a playlist');
            await new Promise(setImmediate);
        }
        assert.deepEqual(calls,[url,url],mode);
        answer(mode==='always-ad'?ad:playlist(100));
        await new Promise(setImmediate);
        assert.equal(typeof text,'string',mode);
        if(mode!=='always-ad')assert.match(text,/102\.ts/,mode);
        else assert.doesNotMatch(text,/102\.ts/);
        assert.doesNotMatch(text,/ad\.ts|old\.ts|Amazon/,mode);
        assert.deepEqual(calls,[url,url],mode);
        assert.ok(!stream.FirstMobile);
    }
});

test('first mobile list: reuse a live tail and never extend the original read deadline',async()=>{
    for (const delay of [0,650,3950]) {
        const {start,scope,poll,deliver,ad,answer,calls,url}=opening15();
        let text,budget;
        start().then(t=>{text=t;});
        await poll(120);
        deliver(ad);
        await new Promise(setImmediate);
        scope.workerRequest=async req=>{
            calls.push(req.variant);
            budget=req.ms;
            return new Response(playlist(100));
        };
        scope.advance(delay);
        answer(delay?ad:ad+'#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-LIVE-SEQUENCE:101\n'+
            '#EXTINF:2,live\nhttps://fixture.invalid/live-101.ts\n');
        await new Promise(setImmediate);
        if(delay===650){
            assert.deepEqual(calls,[url,url]);
            assert.equal(budget,3350);
            assert.match(text,/102\.ts/);
        }else{
            assert.deepEqual(calls,[url]);
            if(!delay)assert.match(text,/live-101\.ts/);
        }
    }
});

test('first mobile list: no fresh read after retirement, replacement or a switch to another viewer',async()=>{
    for(const mode of ['retired','session','unmanaged','channel','ended']) {
        const {start,scope,stream,poll,deliver,ad,answer,calls,url}=opening15();
        start();
        await poll(120);
        deliver(ad);
        await new Promise(setImmediate);
        if(mode==='retired')stream.Retired=true;
        if(mode==='session')stream.BackupEncodingsM3U8Cache.mobile_feed=null;
        if(mode==='unmanaged')scope.ManagedMedia.delete(url);
        if(mode==='channel')scope.ManagedMedia.set(url,'other');
        if(mode==='ended')stream.IsShowingAd=false;
        answer(ad);
        await new Promise(setImmediate);
        assert.deepEqual(calls,[url],mode);
    }
});

test('first mobile list: a prepared commercial never wins over the page live edge',async()=>{
    const {start,ad,poll,deliver,answer,calls,url,scope}=opening15();
    let text;
    start().then(t=>{text=t;});
    await poll(120);
    answer(ad);
    deliver(ad+'#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-LIVE-SEQUENCE:101\n'+
        '#EXTINF:2,live\nhttps://fixture.invalid/live-101.ts\n');
    await new Promise(setImmediate);
    assert.match(text,/live-101\.ts/);
    assert.doesNotMatch(text,/ad\.ts|stitched-ad|Amazon|CUE-OUT/);
    assert.deepEqual(calls,[url]);
    assert.ok(!scope.messages.some(m=>m.key==='ReloadPlayer'));
});

test('first mobile list: keep direct playback independent and discard the spent session',async()=>{
    const {start,poll,deliver,answer,stream,calls,url}=opening15();
    let text;
    start().then(t=>{text=t;});
    await poll(120);
    deliver(playlist(99));
    await new Promise(setImmediate);
    assert.equal(text,playlist(99));
    assert.deepEqual(calls,[url]);
    assert.ok(!stream.FirstMobile);
    assert.ok(!stream.BackupEncodingsM3U8Cache.mobile_feed);
    assert.ok(!stream.TableSpent.has('mobile_feed'));
    answer(playlist(200));
    await new Promise(setImmediate);
    assert.ok(!stream.FirstMobile);
    assert.equal(text,playlist(99));
});

test('first mobile list: no speculative read for a fast, uncertain, retired or unrelated stream',async()=>{
    for(const mode of ['fast','unknown','ad-free','retired','switched','unmanaged','not-ready','prior','disabled','audio','simulated']) {
        const {start,deliver,timers,stream,scope,calls,url}=opening15();
        if(mode==='unknown')stream.MayShowAds=false;
        if(mode==='ad-free')stream.ViewerAdFree=true;
        if(mode==='disabled')scope.MobileManager=false;
        if(mode==='audio')delete stream.Urls[media];
        if(mode==='prior')stream.firstMediaAt=scope.Date.now();
        if(mode==='not-ready')delete stream.BackupEncodingsM3U8Cache.mobile_feed;
        if(mode==='unmanaged')scope.ManagedMedia.delete(url);
        if(mode==='simulated')scope.SimulatedAdsDepth=1;
        start();
        if(mode==='fast')deliver(playlist(99));
        if(mode==='retired')stream.Retired=true;
        if(mode==='switched')delete scope.StreamInfosByUrl[media];
        await new Promise(setImmediate);
        for(const [fn,ms] of timers)if(ms===120)fn();
        await new Promise(setImmediate);
        assert.deepEqual(calls,[],mode);
    }
});

test('first mobile list: never reuse a stale, failed, different-quality or replaced answer',async()=>{
    for(const mode of ['age','session','failure','quality','midroll']) {
        const {start,scope,stream,poll,answer,url,calls}=opening15();
        start();
        await poll(120);
        answer(mode==='failure'?'not a list':playlist(100));
        await new Promise(setImmediate);
        if(mode==='age')scope.advance(801);
        if(mode==='session')stream.BackupEncodingsM3U8Cache.mobile_feed+='#EXT-X-VERSION:4\n';
        const chosen=mode==='quality'?url+'?other':url;
        scope.ManagedMedia.set(chosen,'test');
        scope.tableBreakStarted(stream,mode==='midroll'?'"MIDROLL"':'"PREROLL"',scope.Date.now());
        scope.workerRequest=async({variant})=>{calls.push(variant);return new Response(playlist(300));};
        const got=await scope.tableReadBackup(stream,scope.fetch,chosen,4000);
        assert.deepEqual(calls,[url,chosen],mode);
        assert.equal(got.body,playlist(300),mode);
    }
});

test('opening clock: Edge may still present every frame between infrequent callbacks',()=>{
    for(const mode of ['normal','gap','seek','few','backwards','unknown','stuck','paused','too-late']) {
        const {scope}=engine();
        const logs=[],worker={};
        let frame;
        const video={clientWidth:960,isConnected:true,readyState:4,requestVideoFrameCallback:f=>{frame=f;return 42;}};
        scope.getPlayerAndState=()=>({player:{core:{worker},getHTMLVideoElement:()=>video}});
        scope.isPageHidden=()=>false;
        scope.location.pathname='/test';
        scope.performance={timeOrigin:1000};
        scope.setTimeout=()=>1;
        scope.clearTimeout=()=>{};
        scope.playerBufferState={openingClick:{at:1000,path:'/test'}};
        scope.vaftLog=t=>logs.push(t);
        scope.observeOpeningVideo(worker,{channel:'test',started:2360,selected:2819});
        const emit=(ms,mt,n)=>frame(0,{height:1080,presentationTime:ms,mediaTime:mt,presentedFrames:n});
        emit(2681,0.034,2);
        emit(3183,0.484,29);
        if(mode==='paused')video.paused=true;
        emit(mode==='too-late'?5183:4183,mode==='gap'?0.79:mode==='seek'?3.484:mode==='stuck'?0.484:
            mode==='too-late'?2.484:1.484,mode==='few'?31:mode==='backwards'?5:
            mode==='unknown'?undefined:mode==='too-late'?149:89);
        if(mode==='normal')assert.match(logs[0],/1080p, 2681 ms après le clic .*1819 ms/);
        else assert.deepEqual(logs,[],mode);
    }
});

test('opening edge: Twitch already supplied the first live segment after the ad in its very first response', async () => {
    const {scope,ad,lane,opens,reads}=fastOpening();
    // An ad marker can outlive the ad file. No earlier request established a cold start.
    const mixed=ad+'#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-LIVE-SEQUENCE:101\n'+
        '#EXTINF:2,live\nhttps://fixture.invalid/live-101.ts\n';
    let first;
    scope.processPlaylist(media,mixed,async url=>{
        reads.push(url);
        return new Promise(()=>{});
    }).then(text=>{ first=text; });
    await new Promise(setImmediate);
    assert.ok(first,'a live tail on the page must not wait for a backup or timer');
    assert.match(first,/live-101\.ts/);
    assert.doesNotMatch(first,/ad\.ts|stitched-ad|Amazon|CUE-OUT/);
    assert.equal(lane.servedFrom,lane.servedTo);
    assert.deepEqual(opens,[]);
    assert.deepEqual(reads,[]);
    const more=await scope.processPlaylist(media,mixed+'#EXTINF:2,live\nhttps://fixture.invalid/live-102.ts\n',async()=>{ throw Error('unexpected'); });
    assert.match(more,/live-102\.ts/);
    assert.doesNotMatch(more,/ad\.ts/);
    assert.ok(!scope.messages.some(m=>m.key==='ReloadPlayer'),'do not reload a player still decoding its first native segment');
});

test('opening edge: a backup returning live after the ad can win even if an earlier HD request is stuck', async () => {
    const {scope,ad,reads,poll}=fastOpening();
    const tail=ad+'#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-LIVE-SEQUENCE:101\n'+
        '#EXTINF:2,live\nhttps://fixture.invalid/tail-101.ts\n';
    let first,release;
    scope.processPlaylist(media,ad,async url=>{
        reads.push(url);
        if(url==='mobile_feed')return new Promise(r=>{release=r;});
        return new Response(url==='site'?tail:ad);
    }).then(text=>{first=text;});
    await new Promise(setImmediate);
    await poll(300);
    assert.ok(first,'a returning live tail must beat the pending first request');
    assert.match(first,/tail-101\.ts/);
    assert.doesNotMatch(first,/ad\.ts|stitched-ad|Amazon/);
    assert.equal(reads.filter(r=>r==='site').length,1);
    release(new Response(ad));
    await new Promise(setImmediate);
});

test('opening edge: video BEFORE a commercial must not end the search for the real live edge',async()=>{
    const {scope,ad,reads,poll}=fastOpening();
    const past=playlist(98,2)+adTag+commercial;
    let first,release;
    scope.processPlaylist(media,ad,async url=>{
        reads.push(url);
        if(url==='mobile_feed')return new Promise(r=>{release=r;});
        return new Response(url==='site'?past:url==='popout'?playlist(100):ad);
    }).then(text=>{first=text;});
    await new Promise(setImmediate);
    await poll(300);
    assert.ok(first,'the next source should win before a slow request');
    assert.match(first,/102\.ts/);
    assert.doesNotMatch(first,/ad\.ts|98\.ts|99\.ts/);
    release(new Response(ad));
    await new Promise(setImmediate);
});

test('opening edge: two quality requests sharing one fallback URL need one download and independent timelines',async()=>{
    const {scope,stream,lane,ad,reads}=fastOpening();
    const hd='https://fixture.invalid/hd.m3u8';
    scope.StreamInfosByUrl[hd]=stream;
    stream.Urls[hd]={...stream.Urls[media],Resolution:'1280x720',Url:hd};
    const other=scope.tableLane(stream,hd);
    scope.PreferLowQualityBackup=false;
    const replies=[];
    const get=async url=>{
        reads.push(url);
        return new Promise(r=>replies.push(r));
    };
    const x=scope.processPlaylist(media,ad,get);
    const y=scope.processPlaylist(hd,ad,get);
    await new Promise(setImmediate);
    assert.deepEqual(reads,['mobile_feed']);
    replies[0](new Response(playlist(100)));
    // Both must finish in this turn. A broken timer path must fail here
    // instead of waiting forever on our intentionally stopped test clock.
    await new Promise(setImmediate);
    assert.ok(lane.rows.size && other.rows.size,'both qualities should have consumed the same response');
    await Promise.all([x,y]);
    assert.notEqual(lane.rows.get(100).backup,other.rows.get(100).backup);
    assert.equal(stream.BackupReads.size,0);
});

test('opening edge: an in-flight read expires, fails or crosses a break without contaminating its replacement',async()=>{
    const {scope,stream,reads}=fastOpening();
    const replies=[];
    const get=url=>{reads.push(url);return new Promise((ok,no)=>replies.push({ok,no}));};
    const read=()=>scope.tableReadBackup(stream,get,'one',4000);
    const stale=read();
    scope.advance(501);
    const fresh=read();
    assert.equal(reads.length,2);
    replies[0].ok(new Response('old'));
    assert.equal((await stale).body,'old');
    const other=read();
    assert.equal(reads.length,2);
    replies[1].no(new Error('offline'));
    await Promise.all([assert.rejects(fresh),assert.rejects(other)]);
    assert.equal(stream.BackupReads.size,0);
    const previous=read();
    scope.tableBreakStarted(stream,adTag,scope.Date.now());
    const next=read();
    assert.equal(reads.length,4);
    replies[2].ok(new Response('previous'));
    replies[3].ok(new Response('next'));
    assert.deepEqual((await Promise.all([previous,next])).map(r=>r.body),['previous','next']);
    assert.equal(stream.BackupReads.size,0);
});

test('opening edge: do not start a second mobile read on a master replaced before the retry',async()=>{
    const {scope,stream,ad,small,poll,reads}=fastOpening();
    let finish;
    const pending=scope.processPlaylist(media,ad,async url=>{
        reads.push(url);
        if(url==='mobile_feed'||url===small||url==='autoplay')return new Response(ad);
        return new Promise(r=>{finish=r;});
    });
    await new Promise(setImmediate);
    stream.BackupEncodingsM3U8Cache.mobile_feed='replacement';
    await poll(1000);
    assert.equal(reads.filter(r=>r==='mobile_feed').length,1,'avoid even requesting stale video');
    finish(new Response(playlist(100)));
    assert.match(await pending,/102\.ts/);
});

test('a mobile-only 360p starts before an unresponsive site and warms the HD session',async()=>{
    const {scope,stream,lane,ad,opens,reads}=fastOpening();
    stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
    stream.BackupEncodingsM3U8Cache.mobile_feed='#EXTM3U\n'+variant('640x360',30,'mobile');
    let response;
    scope.processPlaylist(media,ad,async url=>{
        reads.push(url);
        if(url==='site')return new Promise(()=>{});
        return new Response(url==='mobile'?playlist(100):ad);
    }).then(text=>{response=text;});
    await new Promise(setImmediate);
    assert.equal(lane.backup?.playerType,'mobile_feed');
    assert.equal(lane.backup?.openedLow,true);
    assert.equal(lane.backup.fastOpening,true);
    assert.match(response,/102\.ts/);
    assert.equal(reads.filter(r=>r==='mobile').length,1);
    assert.equal(opens.filter(r=>r==='site').length,1);
    scope.advance(2000);
    await scope.tableCheckQuality(stream,lane,lane.backup,async url=>{
        assert.equal(url,'site');
        return new Response(playlist(101));
    });
    assert.equal(lane.backup.resolution,'1920x1080');
});

// A deliberately broken switch may leave a simulated fetch pending forever.
// The fixtures settle in microtasks once the expected clock tick has fired.
async function settledOpening(request,mode){
    const text=await Promise.race([request,new Promise(resolve=>setImmediate(resolve))]);
    assert.equal(typeof text,'string','opening still waiting in '+mode);
    return text;
}

test('a decoder switch transfers the clean mobile HD list once, only to the same opening and rendition',async()=>{
    for(const mode of ['same','slow-reload','just-in-time','expired','backward','quality','session','different-break','archive','playing','timer','early','tail']){
        const {scope,stream,lane,ad,poll,reads}=fastOpening();
        stream.Urls[media]={Codecs:'hev1.1.6.L150.B0',Resolution:'2560x1440',FrameRate:60};
        stream.ModifiedM3U8='avc-master';
        const hd='mobile-hd',avc='https://fixture.invalid/avc.m3u8';
        stream.BackupEncodingsM3U8Cache.mobile_feed='#EXTM3U\n'+variant('1920x1080',60,hd);
        stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
        if(mode==='early')stream.FirstMobile={url:hd,master:stream.BackupEncodingsM3U8Cache.mobile_feed,at:scope.Date.now()-730,received:scope.Date.now()-700,
            pending:Promise.resolve({early:true,status:200,body:playlist(100)})};
        scope.openBackupSession=()=>new Promise(()=>{});
        const fetch=async url=>{
            if(url!==hd)return new Response(ad);
            reads.push(url);
            if(stream.IsUsingModifiedM3U8)return new Response(playlist(110));
            if(mode==='tail')return new Response(ad+'#EXT-X-TWITCH-LIVE-SEQUENCE:101\n#EXTINF:2,live\nhttps://fixture.invalid/101.ts\n');
            return new Response(playlist(100));
        };
        const first=scope.processPlaylist(media,ad,fetch);
        await new Promise(setImmediate);
        await poll(150);
        assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,1,mode);
        assert.doesNotMatch(await settledOpening(first,mode),/ad\.ts|10[12]\.ts/);
        assert.equal(lane.rows.size,0);
        if(mode==='timer'){
            await poll(1200);
            assert.equal(stream.OpeningAvc,null);
        }else scope.advance(mode==='expired'?1050:mode==='just-in-time'?1049:mode==='backward'?-200:mode==='slow-reload'?690:413);
        if(mode==='session')stream.BackupEncodingsM3U8Cache.mobile_feed+='#new\n';
        if(mode==='different-break')stream.AdBreakStartedAt++;
        if(mode==='archive')stream.ArchiveServed=true;
        if(mode==='playing')stream.OpeningVideoSent=true;
        stream.ResolutionList.push(stream.Urls[avc]={Url:avc,Resolution:mode==='quality'?'1280x720':'1920x1080',Codecs:'avc1.4d',FrameRate:60});
        scope.StreamInfosByUrl[avc]=stream;
        const next=await settledOpening(scope.processPlaylist(avc,ad,fetch),mode);
        const reuse=mode==='same'||mode==='slow-reload'||mode==='just-in-time';
        assert.match(next,reuse?/102\.ts/:/112\.ts/,mode);
        assert.doesNotMatch(next,/ad\.ts|Amazon/);
        assert.equal(reads.length,reuse||mode==='early'?1:2,mode);
        assert.equal(stream.OpeningAvc,null);
    }
});

// An Auto start on Edge can ask for HD 1 ms after a clean 360p opening,
// before reading a single segment. Replay both orders of the two replies.
test('Auto requests HD before reading 360p: overlap the two lists once and keep live validation',async()=>{
    for(const mode of ['ready','pending','pending-ad','stuck','native','early-ad','failed','expired','media','late-media','stale','disabled',
        'modified','different-break','archive','replaced','master','unmanaged','not-exact','same-height','midroll','retired']){
        const {scope,stream,ad,small}=fastOpening();
        const hd='https://fixture.ttvnw.net/hd.m3u8',calls=[];
        scope.StreamInfosByUrl[small]=stream;
        stream.ResolutionList.push(stream.Urls[media]);
        Object.assign(stream,{MobilePrepared:true,FirstListStarted:true,MayShowAds:true});
        stream.BackupEncodingsM3U8Cache.mobile_feed='#EXTM3U\n'+variant('640x360',30,'low')+
            variant(mode==='not-exact'?'1280x720':'1920x1080',60,hd);
        stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
        scope.ManagedMedia.set(hd,mode==='unmanaged'?'other':'test');
        scope.MobileManager=mode!=='disabled';
        let primary,mobile,ordinary;
        const fetch=scope.fetch=async url=>{
            if(url===media)return new Promise(r=>{primary=text=>r(new Response(text));});
            return new Response(url==='low'?playlist(100):ad);
        };
        scope.workerRequest=({variant,early})=>{
            calls.push([variant,!!early]);
            if(early)return new Promise(r=>{mobile=body=>r(new Response(body));});
            if(mode.startsWith('pending'))return new Promise(r=>{ordinary=()=>r(new Response(playlist(110)));});
            return Promise.resolve(new Response(playlist(110)));
        };
        scope.hookWorkerFetch();
        assert.match(await settledOpening(scope.processPlaylist(small,ad,fetch),mode),/102\.ts/);
        scope.advance(mode==='expired'?1000:1);
        if(mode==='media')await scope.fetch('https://fixture.invalid/102.ts');
        if(mode==='modified')stream.IsUsingModifiedM3U8=true;
        if(mode==='different-break')stream.AdBreakStartedAt++;
        if(mode==='archive')stream.ArchiveServed=true;
        if(mode==='replaced')stream.TableLanes[small].backup={...stream.TableLanes[small].backup};
        if(mode==='master')stream.BackupEncodingsM3U8Cache.mobile_feed+='#changed\n';
        if(mode==='same-height')stream.Urls[media].Resolution='640x360';
        if(mode==='midroll')stream.IsMidroll=true;
        if(mode==='retired')stream.Retired=true;
        const request=scope.fetch(media).then(r=>r.text());
        const eligible=['ready','pending','pending-ad','stuck','native','early-ad','failed','stale','late-media'].includes(mode);
        assert.deepEqual(calls,eligible?[[hd,true]]:[],mode);
        if(!eligible){primary(playlist(120));await request;continue;}
        if(mode==='late-media')await scope.fetch('https://fixture.invalid/102.ts');
        if(!mode.startsWith('pending')&&mode!=='native'&&mode!=='stuck')mobile(mode==='early-ad'?ad:mode==='failed'?'invalid':playlist(100));
        await new Promise(setImmediate);
        scope.advance(mode==='stale'?800:182);
        primary(mode==='native'?playlist(120):ad);
        await new Promise(setImmediate);
        if(mode.startsWith('pending')){
            assert.equal(typeof ordinary,'function','the HD read must not wait on a pending early reply');
            mobile(mode==='pending-ad'?ad:playlist(100));
            await new Promise(setImmediate);
            if(mode==='pending-ad')ordinary();
        }
        const text=await settledOpening(request,mode);
        const retry=['early-ad','failed','stale','late-media','pending-ad','stuck'].includes(mode);
        assert.equal(calls.length,retry||mode==='pending'?2:1,mode);
        if(calls.length===2)assert.deepEqual(calls[1],[hd,false],mode);
        assert.doesNotMatch(text,/ad\.ts|Amazon/,mode);
        assert.match(text,mode==='native'?/122\.ts/:retry?/112\.ts/:/102\.ts/,mode);
        assert.ok(!stream.FirstMobile,mode);
        if(mode==='pending')ordinary();
        if(mode==='native')mobile(playlist(100));
    }
});

test('Auto drops a clean AVC opening for HEVC before fetching media: only a recent unused answer can shorten the search',async()=>{
    for(const mode of ['hd','low','av1','media','late-media','late-native','expired','expired-during','new-master','other-break','archive','newer','native','has-hevc','same-time','replaced']){
        const {scope,stream,ad,small,poll,timers}=fastOpening();
        const hd='https://fixture.invalid/hd.m3u8';
        stream.Urls[hd]={Url:hd,Resolution:'1920x1080',FrameRate:60,Codecs:'avc1.4d'};
        scope.StreamInfosByUrl[small]=scope.StreamInfosByUrl[hd]=stream;
        stream.ResolutionList.push(stream.Urls[hd]);
        const hevc=variant('2560x1440',60,'native').replace('avc1.4d','hev1.1.6.L150.B0');
        stream.Urls[media]={Codecs:mode==='av1'?'av01.0.08M.08':'hev1.1.6.L150.B0',Resolution:'2560x1440',FrameRate:60};
        stream.ModifiedM3U8='avc-master';
        stream.BackupEncodingsM3U8Cache.mobile_feed='#EXTM3U\n'+variant('1920x1080',60,'hd')+variant('640x360',30,'low')+
            (mode==='has-hevc'?hevc:'');
        stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
        scope.openBackupSession=async(info,type)=>{
            if((mode==='native'||mode==='late-native')&&type==='site')return info.BackupEncodingsM3U8Cache.site='#EXTM3U\n'+hevc;
            return new Promise(()=>{});
        };
        let releaseNative,releaseLow,enhanced=false;
        const fetch=async url=>{
            if(enhanced&&mode==='late-native'){
                if(url===small)await new Promise(r=>{releaseLow=r;});
                if(url==='native')await new Promise(r=>{releaseNative=r;});
                return new Response(playlist(100));
            }
            if(url==='native'&&mode==='has-hevc')return new Promise(()=>{});
            return new Response(url===small?ad:playlist(100));
        };
        scope.fetch=fetch;
        scope.hookWorkerFetch();
        const first=mode==='low'?small:hd;
        assert.match(await settledOpening(scope.processPlaylist(first,ad,fetch),mode),/102\.ts/);
        if(mode==='media')await scope.fetch('https://fixture.invalid/102.ts?part=1');
        scope.advance(mode==='expired'?1000:mode==='expired-during'?900:mode==='same-time'?0:186);
        if(mode==='archive')stream.ArchiveServed=true;
        if(mode==='other-break')stream.AdBreakStartedAt++;
        if(mode==='new-master')stream.BackupEncodingsM3U8Cache.mobile_feed+='#changed\n';
        if(mode==='replaced')stream.TableLanes[first].backup={...stream.TableLanes[first].backup};
        let answer;
        enhanced=true;
        scope.processPlaylist(media,ad,fetch).then(t=>{answer=t;});
        await new Promise(setImmediate);
        if(mode==='late-native'){
            // A second candidate at +10 ms gets its own 150 ms. Invalidate
            // the shortcut, then return HEVC at +155 ms between the deadlines.
            scope.advance(10);
            releaseLow();
            await new Promise(setImmediate);
            await scope.fetch(new Request('https://fixture.invalid/101.ts'));
            const deadlines=[...timers].filter(([,delay])=>delay===150);
            assert.equal(deadlines.length,2);
            scope.advance(140);
            timers.delete(deadlines[0][0]);
            deadlines[0][0]();
            await new Promise(setImmediate);
            assert.equal(answer,undefined);
            scope.advance(5);
            releaseNative();
            await new Promise(setImmediate);
            assert.match(answer,/102\.ts/);
        }
        if(mode==='late-media')await scope.fetch(new Request('https://fixture.invalid/101.ts'));
        if(mode==='newer')stream.TableLanes[first].mainSeenAt=scope.Date.now()+1;
        if([...timers.values()].includes(150))await poll(150);
        const switchNow=['low','hd','av1'].includes(mode);
        assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,Number(switchNow),mode);
        if(switchNow)assert.doesNotMatch(answer,/\.ts|Amazon/,mode);
        if(mode==='native')assert.match(answer,/102\.ts/);
        scope.retireStream(stream);
    }
});

test('after a mobile 360p or 720p start, a necessary AVC switch overlaps HD without waiting on it',async()=>{
    for(const low of ['640x360','1280x720'])
    for(const mode of ['ready','pending','ad','bad','retired','expired','another-session','old','native','hd-first','low-first','late-ad','replaced','no-upgrade','hd-served','same-low','probe-ad']){
        const {scope,stream,ad,small,poll,reads,timers}=fastOpening();
        const race=['hd-first','low-first','late-ad','replaced'].includes(mode);
        let finishHd,finishLow;
        stream.Urls[media]={Codecs:'hev1.1.6.L150.B0',Resolution:'2560x1440',FrameRate:60};
        stream.ModifiedM3U8='avc-master';
        const hd='mobile-hd',avc='https://fixture.invalid/avc.m3u8';
        stream.Urls[small].Resolution=low;
        // A second URL with more fps at the same height is not a higher rendition.
        const upper=variant(mode==='no-upgrade'?low:'1920x1080',60,hd);
        stream.BackupEncodingsM3U8Cache.mobile_feed='#EXTM3U\n'+upper+variant(low,30,'mobile-low');
        stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
        scope.StreamInfosByUrl[small]=stream;
        scope.openBackupSession=async(info,type)=>{
            if(type==='site'&&mode==='native')return info.BackupEncodingsM3U8Cache.site=
                '#EXTM3U\n'+variant('2560x1440',60,'native').replace('avc1.4d','hev1.1.6.L150.B0');
            if(type!=='autoplay')return new Promise(()=>{});
            return info.BackupEncodingsM3U8Cache.autoplay='#EXTM3U\n'+variant('640x360',30,'auto');
        };
        const fetch=async url=>{
            if(mode==='no-upgrade' && url==='mobile-low')reads.push(url);
            if(url===hd){
                reads.push(url);
                if(race){
                    if(reads.length>1)return new Promise(()=>{});
                    await new Promise(resolve=>{finishHd=resolve;});
                    return new Response(mode==='late-ad'?ad:playlist(120));
                }
                if(mode==='pending')return new Promise(()=>{});
                if(mode==='bad')return new Response('not a playlist');
                if(mode==='ad')return new Response(ad);
                return new Response(playlist(120));
            }
            if(race&&url==='auto'&&stream.IsUsingModifiedM3U8)await new Promise(resolve=>{finishLow=resolve;});
            return new Response(url===small?ad:playlist(100));
        };
        assert.match(await settledOpening(scope.processPlaylist(small,ad,fetch),mode),/102\.ts/);
        if(mode==='hd-served'){
            stream.ResolutionList.push(stream.Urls[avc]={Url:avc,Resolution:'1920x1080',Codecs:'avc1.4d',FrameRate:60});
            scope.StreamInfosByUrl[avc]=stream;
            scope.advance(70);
            assert.match(await settledOpening(scope.processPlaylist(avc,ad,fetch),mode),/122\.ts/);
            assert.deepEqual(reads,[hd]);
        }
        if(mode==='probe-ad'){
            stream.FirstMobile={at:scope.Date.now(),url:hd,master:stream.BackupEncodingsM3U8Cache.mobile_feed,
                pending:Promise.resolve({status:200,body:ad})};
        }
        scope.advance(mode==='old'?3500:486);
        const first=scope.processPlaylist(media,ad,fetch);
        await new Promise(setImmediate);
        if([...timers.values()].includes(150))await poll(150);
        if(mode==='native'){
            assert.match(await settledOpening(first,mode),/102\.ts/);
            assert.equal(reads.length,0);
            assert.equal(stream.IsUsingModifiedM3U8,false);
            continue;
        }
        assert.doesNotMatch(await settledOpening(first,mode),/ad\.ts|10[12]\.ts|122\.ts/);
        assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,1,mode);
        if(mode==='no-upgrade'||mode==='hd-served'){
            assert.deepEqual(reads,[mode==='hd-served'?hd:'mobile-low']);
            assert.ok(!stream.OpeningAvc);
            scope.retireStream(stream);
            continue;
        }
        assert.equal(reads.length,Number(mode!=='old'&&mode!=='probe-ad'),mode);
        if(mode==='same-low'){
            scope.advance(168);
            const lowAnswer=await settledOpening(scope.processPlaylist(small,ad,fetch),mode);
            assert.doesNotMatch(lowAnswer,/122\.ts|ad\.ts/);
            assert.equal(scope.tableLane(stream,small).backup.resolution,low);
            scope.retireStream(stream);
            continue;
        }
        if(mode==='retired'){scope.retireStream(stream);await poll(1200);assert.equal(stream.OpeningAvc,null);continue;}
        if(mode==='old')continue;
        if(mode==='another-session')stream.BackupEncodingsM3U8Cache.mobile_feed+='#new\n';
        scope.advance(race?447:mode==='expired'?1203:216);
        stream.ResolutionList.push(stream.Urls[avc]={Url:avc,Resolution:'1920x1080',Codecs:'avc1.4d',FrameRate:60});
        scope.StreamInfosByUrl[avc]=stream;
        const response=scope.processPlaylist(avc,ad,fetch);
        if(race){
            await new Promise(setImmediate);
            if(mode==='replaced')stream.BackupEncodingsM3U8Cache.mobile_feed+='#new\n';
            scope.advance(70);
            if(mode==='low-first')finishLow();else finishHd();
            await new Promise(setImmediate);
            if(mode==='hd-first'||mode==='low-first'){
                const first=await settledOpening(response,mode);
                assert.match(first,mode==='hd-first'?/122\.ts/:/102\.ts/,mode);
            }
            scope.advance(37);
            if(mode==='low-first')finishHd();else finishLow();
            await new Promise(setImmediate);
        }
        const next=await settledOpening(response,mode);
        assert.doesNotMatch(next,/ad\.ts|Amazon/);
        if(race){
            assert.match(next,mode==='hd-first'?/122\.ts/:/102\.ts/,mode);
            assert.equal(scope.tableLane(stream,avc).backup.resolution,mode==='hd-first'?'1920x1080':'640x360',mode);
        }else if(mode==='ready'){
            assert.match(next,/122\.ts/);
            assert.equal(reads.length,1);
        }else if(mode==='probe-ad'){
            // The early ad was rejected. A fresh HD answer may still win.
            assert.deepEqual(reads,[hd]);
            assert.match(next,/122\.ts/);
        }else if(['pending','bad','ad'].includes(mode))assert.match(next,/102\.ts/);
        else assert.equal(reads.length,2,mode);
        stream.Retired=true;
    }
});

test('slow enhanced opening overlaps one managed AVC list, but switches only on confirmed ad and live video',async()=>{
    for (const mode of ['clean','ad','early-ad','disabled','retired']) {
        const {start,scope,ad,poll,deliver,answer,calls,url,stream,timers}=opening15();
        stream.Urls[media]={Codecs:'hev1.1.6.L150.B0',Resolution:'2560x1440',FrameRate:60};
        if(mode!=='disabled')stream.ModifiedM3U8='avc-master';
        scope.openBackupSession=()=>new Promise(()=>{});
        start();
        await poll(120);
        assert.deepEqual(calls,mode==='disabled'?[]:[url],mode);
        if(mode==='disabled')continue;
        answer(mode==='early-ad'?ad:playlist(100));
        await new Promise(setImmediate);
        assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,0);
        if(mode==='retired')stream.Retired=true;
        deliver(mode==='clean'?playlist(100):ad);
        await new Promise(setImmediate);
        if([...timers.values()].includes(150))await poll(150);
        assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,Number(mode==='ad'),mode);
        assert.deepEqual(calls,mode==='early-ad'?[url,url]:[url],mode);
        if(mode==='early-ad'){
            answer(playlist(100));
            await new Promise(setImmediate);
            await poll(150);
            assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,1);
        }
    }
});

test('a different mobile 360p list can start a cold stream only after an HD ad and real video',async()=>{
    for(const mode of ['ok','hevc','end','ad','before','off','old','late','same','clean','tail','prefix','prefix-hevc','prefix-ad','hd-return','hd-marker']){
        const {scope,stream,lane,ad,reads,poll,timers}=fastOpening();
        const enhanced=mode==='hevc'||mode==='prefix-hevc';
        if(enhanced){
            stream.Urls[media]={Codecs:'hev1.1.6.L150.B0',Resolution:'2560x1440',FrameRate:60};
            stream.ModifiedM3U8='avc-master';
        }
        if(mode==='off')scope.PreferLowQualityBackup=false;
        const hd='mobile-hd', low='mobile-low';
        stream.BackupEncodingsM3U8Cache.mobile_feed='#EXTM3U\n'+variant('1920x1080',60,hd)+variant('640x360',30,mode==='same'?hd:low);
        stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
        scope.openBackupSession=()=>new Promise(()=>{});
        let finish;
        const fetch=async url=>{
            reads.push(url);
            if(url===hd&&mode==='clean')return new Response(playlist(100));
            if(url===hd&&mode.startsWith('prefix'))return new Response(playlist(90)+adTag+commercial);
            if(url===hd&&mode==='hd-return')return new Response(ad+'#EXT-X-TWITCH-LIVE-SEQUENCE:101\n#EXTINF:2,live\nhttps://fixture.invalid/101.ts\n');
            if(url===hd&&mode==='hd-marker')return new Response(playlist(90)+adTag);
            if(url===low&&mode==='prefix-ad')return new Response(playlist(90)+adTag+commercial);
            if(url!==low||mode==='ad')return new Response(ad);
            if(mode==='end')return new Response(playlist(100)+'#EXT-X-ENDLIST\n');
            if(mode==='before')return new Response(playlist(100)+adTag+commercial);
            if(mode==='tail')return new Response(ad+'#EXT-X-TWITCH-LIVE-SEQUENCE:101\n#EXTINF:2,live\nhttps://fixture.invalid/101.ts\n');
            if(mode==='old'||mode==='late')await new Promise(r=>{finish=r;});
            return new Response(playlist(100));
        };
        let result;
        scope.processPlaylist(media,ad,fetch).then(text=>{result=text;});
        await new Promise(setImmediate);
        assert.equal(reads.filter(r=>r===low).length,Number(!['off','same','clean','hd-return','hd-marker'].includes(mode)),mode);
        assert.equal(reads.filter(r=>r===hd).length,1,mode);
        if(mode==='old')stream.BackupEncodingsM3U8Cache.mobile_feed='other';
        if(mode==='late')stream.Retired=true;
        finish?.();
        await new Promise(setImmediate);
        if([...timers.values()].includes(150))await poll(150);
        assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,Number(enhanced),mode);
        if(['ok','clean','tail','prefix','hd-return'].includes(mode)){
            assert.match(result,/10[12]\.ts/,mode);
            if(!['tail','hd-return'].includes(mode))assert.equal(lane.backup.resolution,mode==='clean'?'1920x1080':'640x360');
            if(mode==='ok'){
                assert.equal(lane.backup.fastOpening,true);
                scope.advance(2000);
                await scope.tableCheckQuality(stream,lane,lane.backup,async url=>{
                    assert.equal(url,hd);
                    return new Response(playlist(101));
                });
                assert.equal(lane.backup.resolution,'1920x1080');
            }
        }else assert.doesNotMatch(result||'',/10[12]\.ts/,mode);
        assert.doesNotMatch(result||'',/ad\.ts|Amazon|\/9[0-9]\.ts/,mode);
        stream.Retired=true;
    }
});

// These responses should be ready before the fake clock advances. A regression
// that waits for another virtual timer must fail here instead of hanging the suite.
async function thisTurn(response) {
    const pending=Symbol('still waiting');
    const result=await Promise.race([response,new Promise(resolve=>setImmediate(resolve,pending))]);
    assert.notEqual(result,pending,'playlist still waiting for a timer');
    return result;
}

test('pre-roll: a pending mobile 360p outlives an empty search, never an HD win or a change of visit',async()=>{
    for (const mode of ['video','ad','retired','changed','hd','timeout','prefix']) {
        const {scope,stream,lane,ad,reads,poll}=fastOpening();
        stream.BackupEncodingsM3U8Cache.mobile_feed='#EXTM3U\n'+variant('1920x1080',60,'hd')+variant('640x360',30,'low');
        stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
        let release,first;
        scope.processPlaylist(media,ad,async url=>{
            reads.push(url);
            if(url==='low')return new Promise(resolve=>{release=resolve;});
            return new Response(url==='site'&&mode==='hd'?playlist(110):ad);
        }).then(text=>{first=text;});
        await new Promise(setImmediate);
        assert.equal(reads.filter(r=>r==='low').length,1,mode);
        if(mode==='hd')assert.match(first,/112\.ts/);
        if(mode==='changed')stream.BackupEncodingsM3U8Cache.mobile_feed='replacement';
        if(mode==='retired')stream.Retired=true;
        if(mode==='timeout'){
            await poll(200);
            assert.equal(lane.backupRounds,1);
        }
        release(new Response(mode==='ad'?ad:mode==='prefix'?playlist(90)+adTag+commercial:playlist(100)));
        await new Promise(setImmediate);
        assert.doesNotMatch(first||'',/ad\.ts|Amazon|\/9[0-9]\.ts/,mode);
        assert.equal(/102\.ts/.test(first),mode==='video',mode);
        if(mode==='video')assert.equal(lane.backup?.resolution,'640x360');
        if(mode==='hd')assert.equal(lane.backup?.playerType,'site');
        stream.Retired=true;
    }
});

test('an outstanding mid-roll poll cannot replay an old channel after navigation',async()=>{
    const {scope,stream,lane}=fastOpening();
    const signal=adTag.replace('CLASS=', 'X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL",CLASS=');
    const list=playlist(50)+signal+'#EXT-X-TWITCH-PREFETCH:https://fixture.invalid/ad-next.ts\n';
    scope.openBackupSession=()=>new Promise(()=>{});
    const first=await thisTurn(scope.processPlaylist(media,list,scope.fetch));
    assert.match(first,/52\.ts/);
    const waiting=lane.openingWait;
    assert.ok(waiting);
    const second=scope.processPlaylist(media,list+commercial,scope.fetch);
    assert.equal(lane.openingWait,waiting);
    scope.retireStream(stream);
    const cancelled=await thisTurn(second);
    assert.match(cancelled,/^#EXTM3U/);
    assert.doesNotMatch(cancelled,/https?:|#EXTINF|PREFETCH|stitched-ad/);
    assert.equal(lane.openingWait,null);
});

test('a mid-roll announcement must not hold the first complete live window behind the backup request',async()=>{
    for (const mode of ['live','single','preroll','gap','ad','no sequence','no hint','ended']) {
        const {scope,stream,lane}=fastOpening();
        const signal=adTag.replace('CLASS=', 'X-TV-TWITCH-AD-ROLL-TYPE="'+(mode==='preroll'?'PREROLL':'MIDROLL')+'",CLASS=');
        const prefetch='#EXT-X-TWITCH-PREFETCH:https://fixture.invalid/ad-next.ts\n';
        let list=playlist(50,mode==='single'?1:3)+signal+(mode==='no hint'?'':prefetch);
        if(mode==='ended')list+='#EXT-X-ENDLIST\n';
        if(mode==='ad')list+=commercial;
        if(mode==='no sequence')list=list.replace('#EXT-X-TWITCH-LIVE-SEQUENCE:50\n','');
        if(mode==='gap')list=list.replace('#EXTINF:2,live\nhttps://fixture.invalid/51.ts',
            '#EXT-X-TWITCH-LIVE-SEQUENCE:55\n#EXTINF:2,live\nhttps://fixture.invalid/55.ts');
        let text;
        scope.openBackupSession=()=>new Promise(()=>{});
        scope.processPlaylist(media,list,async()=>new Response('')).then(body=>{text=body;});
        await new Promise(setImmediate);
        if(mode==='live'){
            assert.match(text||'',/52\.ts/);
            assert.ok(lane.openingWait);
            assert.doesNotMatch(text,/ad-next\.ts|stitched-ad/);
        }else if(lane.openingWait)assert.equal(text,undefined,mode);
        stream.Retired=true;
        lane.finishOpening?.();
    }
});

test('pre-roll: after an empty race a late low response can still deliver video or keep the next retry',async()=>{
    for (const mode of ['video','ad','changed','old round','other break','retired','denied','ended','disabled','archive','hd','prefix']) {
        const {scope,stream,lane,ad,poll,reads,timers}=fastOpening();
        stream.BackupEncodingsM3U8Cache.mobile_feed='#EXTM3U\n'+variant('1920x1080',60,'hd')+variant('640x360',30,'low');
        stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
        let release;
        const fetch=async url=>{
            reads.push(url);
            if(url!=='low')return new Response(url==='site'&&mode==='hd'?playlist(120):ad);
            if(!release)return new Promise(r=>{release=r;});
            return new Response(playlist(110));
        };
        const request=scope.processPlaylist(media,ad,fetch);
        await new Promise(setImmediate);
        if(mode!=='hd')await poll(200);
        const first=await thisTurn(request);
        assert.doesNotMatch(first,/ad\.ts|102\.ts/);
        if(mode==='changed')stream.BackupEncodingsM3U8Cache.mobile_feed='replacement';
        if(mode==='old round')lane.openingReads=new Map();
        if(mode==='other break')stream.AdBreakStartedAt++;
        if(mode==='retired')stream.Retired=true;
        if(mode==='disabled')scope.PreferLowQualityBackup=false;
        if(mode==='archive')stream.ArchiveServed=true;
        scope.advance(36);
        release(mode==='denied'?new Response(null,{status:403}):new Response(mode==='ad'?ad:
            mode==='ended'?playlist(100)+'#EXT-X-ENDLIST\n':mode==='prefix'?playlist(90)+adTag+commercial:playlist(100)));
        await new Promise(setImmediate);
        if(mode==='hd')assert.match(first,/122\.ts/);
        else if(mode!=='retired')await poll(500);
        assert.equal(lane.backup?.url==='low',mode==='video',mode);
        if(mode==='video'){
            assert.match(await thisTurn(scope.processPlaylist(media,ad,fetch)),/102\.ts/);
            assert.ok(scope.messages.some(m=>m.key==='OpeningVideoReady'&&m.waited));
        }
        if(mode==='ad'){
            for(let i=0;i<6&&!lane.backup;i++)await poll(timers.values().next().value);
            assert.equal(lane.backup?.url,'low');
        }
        if(!['ad','video','prefix'].includes(mode))assert.ok(!lane.mobileLowAd,mode);
        assert.equal(reads.filter(r=>r==='low').length,mode==='ad'?2:1,mode);
        stream.Retired=true;
    }
});

test('pre-roll: only an advertised mobile low list gets bounded retries during an all-ad opening',async()=>{
    for(const mode of ['video','ads','denied','replaced','ended','off','hd']){
        const {scope,stream,lane,ad,reads,poll,opens}=fastOpening();
        const master='#EXTM3U\n'+variant('1920x1080',60,'hd')+variant('640x360',30,'low');
        stream.BackupEncodingsM3U8Cache.mobile_feed=master;
        stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
        const fetch=async url=>{
            reads.push(url);
            if(url==='low'&&mode==='denied')return new Response('',{status:403});
            if(url==='low'&&mode==='ended')return new Response(ad+'#EXT-X-ENDLIST\n');
            if(lane.backupRounds&&((url==='low'&&mode==='video')||(url==='hd'&&mode==='hd')))return new Response(playlist(100));
            return new Response(ad);
        };
        assert.doesNotMatch(await thisTurn(scope.processPlaylist(media,ad,fetch)),/ad\.ts|102\.ts/);
        assert.equal(lane.backupRounds,1);
        if(mode==='off')scope.PreferLowQualityBackup=false;
        if(mode==='replaced')stream.BackupEncodingsM3U8Cache.mobile_feed=master.replace('\nlow\n','\nother\n');
        for(let i=0;i<4 && !lane.backup;i++)await poll(500);
        if(mode==='video'||mode==='hd'){
            assert.equal(lane.backup?.url,mode==='video'?'low':'hd',mode);
            assert.match(await thisTurn(scope.processPlaylist(media,ad,fetch)),/102\.ts/);
        }
        if(mode==='ads')for(let i=0;i<16;i++)await poll(500);
        assert.equal(reads.filter(r=>r==='low').length,mode==='ads'?6:mode==='video'?2:1,mode);
        assert.ok(!reads.includes('other')&&!opens.includes('mobile_feed'),mode);
        stream.Retired=true;
    }
});

test('pre-roll: one numbered mobile segment after the ad needs a follow-up, including on a late return',async()=>{
    for (const mode of ['early','late','second','frozen','retired','replaced','pending']){
        const {scope,stream,lane,ad,poll}=fastOpening();
        stream.BackupEncodingsM3U8Cache.mobile_feed='#EXTM3U\n'+variant('1920x1080',60,'hd')+variant('640x360',30,'low');
        const start=stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
        let probes=0, release;
        const fetch=async url=>{
            if(url!=='low'||(mode==='late'&&scope.Date.now()-start<18000))return new Response(ad);
            probes++;
            if(mode==='pending'&&probes===2)await new Promise(r=>{release=r;});
            if(mode==='frozen'||probes<=(mode==='second'?2:1))
                return new Response(ad+'#EXT-X-TWITCH-LIVE-SEQUENCE:101\n#EXTINF:2,live\nhttps://fixture.invalid/101.ts\n');
            return new Response(playlist(101,2));
        };
        const text=await thisTurn(scope.processPlaylist(media,ad,fetch));
        assert.doesNotMatch(text,/ad\.ts|Amazon/);
        if(mode==='late')for(let i=0;i<50&&lane.top===null;i++){
            lane.mainSeenAt=scope.Date.now();
            await poll(500);
        }
        assert.equal(lane.top,101,mode);
        assert.equal(lane.backup?.url,'low',mode);
        if(mode==='retired')stream.Retired=true;
        if(mode==='replaced')stream.BackupEncodingsM3U8Cache.mobile_feed='other';
        await poll(1000);
        if(mode==='pending'){
            stream.BackupEncodingsM3U8Cache.mobile_feed='other';
            release();
            await new Promise(setImmediate);
        }
        if(mode==='second'||mode==='frozen')await poll(1000);
        if(['early','late','second'].includes(mode)){
            assert.equal(lane.top,102,mode);
            const next=await thisTurn(scope.processPlaylist(media,ad,fetch));
            assert.match(next,/102\.ts/);
            assert.doesNotMatch(next,/ad\.ts|Amazon/);
        }else{
            assert.equal(lane.top,101,mode);
            if(mode!=='retired')assert.notEqual(lane.backup?.url,'low',mode);
            assert.equal(probes,mode==='frozen'?3:mode==='pending'?2:1,mode);
        }
        stream.Retired=true;
    }
});

test('pre-roll: after five rounds the same AVC page may resume before mobile',async()=>{
    for(const mode of ['now','later','blocked','retired','changed','denied','inactive','archive','new-break']) {
        const {scope,stream,lane,small,ad,timers,poll}=fastOpening();
        const hd=stream.Urls[media];
        hd.Url=media;
        stream.ResolutionList.push(hd);
        scope.StreamInfosByUrl[small]=stream;
        scope.tableBreakStarted(stream,'"PREROLL"',scope.Date.now());
        const start=scope.Date.now()-17000;
        Object.assign(stream,{AdBreakStartedAt:start,OpeningArchiveAllowed:false});
        Object.assign(lane,{coldStart:true,openingAds:true,breakActive:true,mainSeenAt:scope.Date.now(),roundFoundNothing:true,
            backupRounds:5,mobileAd:true,pageChecks:0,latePageChecks:0});
        let count=0;
        const fetch=async url=>{
            if(url!==small||++count===1)return new Response(ad);
            if(mode==='retired')stream.Retired=true;
            if(mode==='changed')scope.StreamInfosByUrl[small]={};
            if(mode==='inactive')scope.PreferLowQualityBackup=false;
            if(mode==='archive')stream.ArchiveServed=true;
            if(mode==='new-break')stream.AdBreakStartedAt=scope.Date.now();
            if(mode==='denied')return new Response(null,{status:403});
            if(mode==='blocked'||(mode==='later'&&count===2))return new Response(ad);
            return new Response(playlist(101,2));
        };
        scope.tablePollBackup(stream,lane,fetch);
        await new Promise(setImmediate);
        assert.equal(count,1);
        for(let i=0;i<26&&timers.size&&lane.top===null&&!stream.Retired;i++){
            lane.mainSeenAt=scope.Date.now();
            await poll(Math.min(...timers.values()));
            if(count>=3)break;
        }
        const ok=['now','later'].includes(mode);
        assert.equal(lane.top,ok?102:null,mode);
        assert.equal(count,['later','blocked'].includes(mode)?3:2,mode);
        if(ok)assert.equal(lane.backup?.url,small);
        stream.Retired=true;
    }
});

test('pre-roll: a slow AVC response survives its idle slot without moving the HD poll or changing owner',async()=>{
    for(const mode of ['video','ad','old','denied','replaced','revoked','manual','late','served','error','timeout','active-hd']){
        const {scope,stream,lane,small,ad,poll}=fastOpening();
        const now=scope.Date.now(),start=now-18000;
        scope.StreamInfosByUrl[small]=stream;
        scope.tableBreakStarted(stream,'"PREROLL"',now);
        Object.assign(stream,{AdBreakStartedAt:start,OpeningArchiveAllowed:false});
        Object.assign(lane,{coldStart:true,openingAds:true,breakActive:true,mainSeenAt:now,roundFoundNothing:true,
            backupRounds:7,backupWaitUntil:now+500,mobileAd:true,pageChecks:0,latePageChecks:0,
            avcPage:{variant:stream.Urls[small],url:small,generation:lane.generation,opening:start,
                checked:now-4000,attempts:1,end:NaN}});
        const read=scope.tableReadBackup,calls=[];
        let complete,fail,firstHD,finishHD;
        scope.tableReadBackup=(owner,fetch,url,ms)=>{
            if(url!==small){
                firstHD??=scope.Date.now()-now;
                if(mode==='active-hd')return new Promise(resolve=>{finishHD=resolve;});
                return read(owner,fetch,url,ms);
            }
            calls.push([scope.Date.now()-now,ms]);
            return new Promise((resolve,reject)=>{complete=resolve;fail=reject;});
        };
        scope.tablePollBackup(stream,lane,async()=>new Response(ad));
        await new Promise(setImmediate);
        await poll(450);
        await poll(50);
        assert.equal(firstHD,500,mode);
        assert.equal(lane.top,null,mode);
        if(mode==='replaced')stream.Urls[small]={...stream.Urls[small]};
        if(mode==='revoked')lane.generation++;
        if(mode==='served')stream.OpeningVideoSent=true;
        if(mode==='manual')scope.PreferLowQualityBackup=false;
        if(mode==='late')scope.advance(2300);
        const old=playlist(98,2)+adTag+commercial;
        if(mode==='error')fail(new TypeError('network'));
        else complete({status:mode==='denied'?429:mode==='timeout'?504:200,timedOut:mode==='timeout',
            body:mode==='old'?old:mode==='ad'?ad:playlist(101,2)});
        await new Promise(setImmediate);
        if(mode==='active-hd'){
            assert.equal(lane.top,null);
            assert.equal(lane.backup.resolution,'1920x1080');
            finishHD({status:200,body:playlist(101,2)});
            await new Promise(setImmediate);
            assert.equal(lane.backup.resolution,'1920x1080');
        }else if(mode!=='video')await poll(500);
        assert.equal(lane.top,mode==='video'||mode==='active-hd'?102:null,mode);
        if(mode==='denied'||mode==='error')assert.equal(lane.avcPage,null,mode);
        if(mode==='timeout')assert.ok(lane.avcPage,mode);
        assert.deepEqual(calls,[[0,950]],mode);
        stream.Retired=true;
    }
});

test('pre-roll: a local short slot timeout keeps the next AVC check, a refusal does not',async()=>{
    for(const mode of ['local','http','denied','long','network']){
        const {scope,stream,lane,small,ad,poll,timers}=fastOpening();
        const now=scope.Date.now(), start=now-18000;
        scope.StreamInfosByUrl[small]=stream;
        scope.tableBreakStarted(stream,'"PREROLL"',now);
        Object.assign(stream,{AdBreakStartedAt:start,OpeningArchiveAllowed:false});
        Object.assign(lane,{coldStart:true,openingAds:true,breakActive:true,mainSeenAt:now,roundFoundNothing:true,
            backupRounds:7,backupWaitUntil:now+(mode==='long'?1000:500),mobileAd:true,pageChecks:0,latePageChecks:0,
            avcPage:{variant:stream.Urls[small],url:small,generation:lane.generation,opening:start,
                checked:now-4000,attempts:1,end:NaN}});
        const read=scope.tableReadBackup,calls=[];
        scope.tableReadBackup=(owner,fetch,url,ms)=>{
            if(url!==small)return read(owner,fetch,url,ms);
            calls.push([scope.Date.now()-now,ms]);
            if(calls.length>1)return Promise.resolve({status:200,body:playlist(101,2)});
            if(mode==='network')return Promise.reject(new TypeError('network'));
            return Promise.resolve({status:mode==='denied'?429:504,timedOut:mode==='local'||mode==='long'});
        };
        scope.tablePollBackup(stream,lane,async()=>new Response(ad));
        await new Promise(setImmediate);
        for(let i=0;i<15&&timers.size&&lane.top===null&&scope.Date.now()-now<5500;i++){
            lane.mainSeenAt=scope.Date.now();
            await poll(Math.min(...timers.values()));
        }
        assert.deepEqual(calls[0],[0,950],mode);
        assert.equal(calls.length,mode==='local'?2:1,mode);
        assert.equal(lane.top,mode==='local'?102:null,mode);
        stream.Retired=true;
    }
});

test('pre-roll: the main return can recover an exhausted AVC rendition once without trusting its ad clock',async()=>{
    for(const source of ['page','mobile'])for(const mode of ['video','ad','old','denied','missing','stale','matched','other',
        'changed','paused','archive','ended','late','sent','new-break','timed-out','abandoned','no-media']){
        const {scope,stream,lane,small,ad,timers}=fastOpening();
        const now=scope.Date.now(), start=now-31200, end=now-1200;
        const low='https://fixture.invalid/mobile-low.m3u8';
        const hd=stream.Urls[media], mobile=source==='mobile';
        hd.Url=media;
        stream.ResolutionList.push(hd);
        scope.StreamInfosByUrl[small]=stream;
        scope.tableBreakStarted(stream,'"PREROLL"',now);
        Object.assign(stream,{AdBreakStartedAt:start,OpeningArchiveAllowed:false});
        const list=stream.BackupEncodingsM3U8Cache.mobile_feed='#EXTM3U\n'+variant('640x360',30,low);
        Object.assign(lane,{coldStart:true,openingAds:{adEndsAt:mode==='missing'?NaN:mode==='stale'?now-3000:end},
            breakActive:true,mainSeenAt:mode==='abandoned'?now-3000:now,roundFoundNothing:true,
            backupRounds:9,backupWaitUntil:now+4000,mobileAd:true,pageChecks:0,latePageChecks:0});
        const checked=mode==='matched'?end+20:end-100;
        if(mobile)lane.mobileLowAd={variant:{url:low,resolution:'640x360'},master:list,checked,generation:lane.generation,attempts:3};
        else lane.avcPage={variant:stream.Urls[small],url:small,generation:lane.generation,opening:start,
            checked,attempts:4,end:now-9000};
        const calls=[];
        let complete;
        scope.tablePollBackup(stream,lane,async url=>{
            calls.push(url);
            if(url!==(mobile?low:small))return new Response(ad);
            return new Promise(resolve=>{complete=resolve;});
        });
        await new Promise(setImmediate);
        if(['missing','stale','matched','abandoned'].includes(mode)){
            assert.equal(complete,undefined,source+mode);
            stream.Retired=true;
            continue;
        }
        assert.ok(complete,source+mode);
        if(mode==='changed'){
            if(mobile)stream.BackupEncodingsM3U8Cache.mobile_feed+='changed';
            else stream.Urls[small]={...stream.Urls[small]};
        }
        if(mode==='other')lane.generation++;
        if(mode==='paused')scope.PreferLowQualityBackup=false;
        if(mode==='archive')stream.ArchiveServed=true;
        if(mode==='ended')lane.breakActive=false;
        if(mode==='sent')stream.OpeningVideoSent=true;
        if(mode==='new-break')stream.AdBreakStartedAt++;
        if(mode==='late')scope.advance(2300);
        const old=playlist(98,2)+adTag+commercial;
        complete(new Response(mode==='ad'?ad:mode==='old'?old:mode==='no-media'?'#EXTM3U\n':playlist(101,2),
            {status:mode==='denied'?429:mode==='timed-out'?504:200}));
        await new Promise(setImmediate);
        const ok=mode==='video';
        assert.equal(lane.top,ok?102:null,source+mode);
        assert.equal([...timers.values()].includes(500),!ok,source+mode);
        if(ok)assert.equal(lane.backup?.url,mobile?low:small);
        assert.equal(calls.length,1,source+mode);
        stream.Retired=true;
    }
});

test('pre-roll: a due page check can overlap one full round, with HD still free to win',async()=>{
    for (const mode of ['video','ad','old','denied','hd','retired','archive','sent','stale','worker',
        'replaced','generation','disabled','new-break','recent','soon','early','same-date','repeat','first','last']) {
        const {scope,stream,lane,small,ad}=fastOpening();
        const now=scope.Date.now(),start=now-27900;
        const hd=stream.Urls[media];
        hd.Url=media;
        stream.ResolutionList.push(hd);
        scope.StreamInfosByUrl[small]=stream;
        scope.tableBreakStarted(stream,'"PREROLL"',now);
        Object.assign(stream,{AdBreakStartedAt:start,OpeningArchiveAllowed:false});
        const end=now+(mode==='soon'?1499:mode==='early'?4001:2100);
        const page={variant:stream.Urls[small],url:small,generation:lane.generation,opening:start,
            checked:now-(mode==='recent'?3999:4000),attempts:mode==='first'?1:mode==='last'?3:2,
            end:mode==='same-date'?end:now-6000};
        Object.assign(lane,{coldStart:true,openingAds:{adEndsAt:end},breakActive:true,avcPage:page,
            mainSeenAt:mode==='stale'?now-2001:now,roundFoundNothing:true,backupRounds:9,
            backupWaitUntil:now,mobileAd:true,pageChecks:0,latePageChecks:0});
        if(mode==='repeat')lane.pageOverlap=lane.generation;
        if(mode==='disabled')scope.PreferLowQualityBackup=false;
        let finishPage,finishRound;
        const reads=[],rounds=[];
        scope.tableReadBackup=(s,fetch,url,timeout)=>{
            reads.push([url,timeout]);
            return new Promise(resolve=>{finishPage=resolve;});
        };
        scope.tableOpenBackup=()=>{
            rounds.push(scope.Date.now());
            return new Promise(resolve=>{finishRound=resolve;});
        };
        scope.tablePollBackup(stream,lane,scope.fetch);
        await new Promise(setImmediate);
        assert.deepEqual(rounds,[now],mode);
        const skip=['stale','disabled','recent','soon','early','same-date','repeat','first','last'].includes(mode);
        assert.deepEqual(reads,skip?[]:[[small,1100]],mode);
        if(skip){stream.Retired=true;finishRound(false);continue;}
        if(mode==='worker')scope.StreamInfosByUrl[media]={};
        if(mode==='new-break')stream.AdBreakStartedAt++;
        if(mode==='retired')stream.Retired=true;
        if(mode==='generation')lane.generation++;
        if(mode==='archive')stream.ArchiveServed=true;
        if(mode==='sent')stream.OpeningVideoSent=true;
        if(mode==='replaced')stream.Urls[small]={...stream.Urls[small]};
        scope.advance(770);
        finishPage({status:mode==='denied'?403:200,body:mode==='ad'?ad:mode==='old'?
            playlist(98,2)+adTag+commercial:playlist(101,2)});
        await new Promise(setImmediate);
        assert.equal(lane.top,null,mode);
        if(mode==='hd')stream.OpeningVideoSent=true;
        // Less than 500 ms remains, so a new regular page read cannot mask a stale result.
        lane.backupWaitUntil=scope.Date.now()+320;
        finishRound(true);
        await new Promise(setImmediate);
        assert.equal(lane.top,mode==='video'?102:null,mode);
        assert.equal(reads.length,1,mode);
        stream.Retired=true;
    }
});

test('pre-roll: check a stale page deadline once before the main ad ends without delaying regular reads',async()=>{
    for(const mode of ['video','ad','old','denied','missing','early','last','soon','stale','disabled','retired',
        'replaced','generation','sent','archive','late','same-date','again','recent','short','short-timeout']){
        const {scope,stream,lane,small,ad,timers}=fastOpening();
        const now=scope.Date.now(),start=now-29000;
        const hd=stream.Urls[media];
        hd.Url=media;
        stream.ResolutionList.push(hd);
        scope.StreamInfosByUrl[small]=stream;
        scope.tableBreakStarted(stream,'"PREROLL"',now);
        Object.assign(stream,{AdBreakStartedAt:start,OpeningArchiveAllowed:false});
        const next=mode==='soon'?500:mode.startsWith('short')?800:0;
        const end=now+(mode==='early'?1301:1000);
        const saved={variant:stream.Urls[small],url:small,generation:lane.generation,opening:start,
            checked:mode==='recent'?now-999:now-2000+next,attempts:next?3:4,
            end:mode==='same-date'?end:mode==='missing'?NaN:now-6500};
        Object.assign(lane,{coldStart:true,openingAds:{adEndsAt:end},breakActive:true,
            mainSeenAt:mode==='stale'?now-2200:now,roundFoundNothing:true,backupRounds:9,
            backupWaitUntil:now+4000,mobileAd:true,pageChecks:0,latePageChecks:0,avcPage:saved});
        if(mode==='disabled')scope.PreferLowQualityBackup=false;
        if(mode==='again')lane.pageApproach=lane.generation;
        if(mode==='last')saved.attempts=2;
        const reads=[];
        let complete;
        scope.tableReadBackup=(s,fetch,url,ms)=>{
            reads.push([url,ms]);
            return new Promise(r=>{complete=r;});
        };
        scope.tablePollBackup(stream,lane,scope.fetch);
        await new Promise(setImmediate);
        if(['missing','early','last','soon','stale','disabled','same-date','again','recent'].includes(mode)){
            assert.deepEqual(reads,[],mode);
            stream.Retired=true;
            continue;
        }
        assert.deepEqual(reads,[[small,next?750:1100]],mode);
        if(mode==='retired')stream.Retired=true;
        if(mode==='replaced')stream.Urls[small]={...stream.Urls[small]};
        if(mode==='generation')lane.generation++;
        if(mode==='sent')stream.OpeningVideoSent=true;
        if(mode==='archive')stream.ArchiveServed=true;
        if(mode==='late')scope.advance(2300);
        const body=mode==='ad'?ad:mode==='old'?playlist(98,2)+adTag+commercial:playlist(101,2);
        complete(mode==='short-timeout'?{status:504,timedOut:true}:{status:mode==='denied'?403:200,body});
        await new Promise(setImmediate);
        const ok=mode==='video'||mode==='short';
        assert.equal(lane.top,ok?102:null,mode);
        if(ok)assert.equal(lane.backup?.url,small);
        if(mode==='ad'||mode==='denied'||mode==='short-timeout'){
            assert.equal(lane.avcPage,saved);
            assert.equal(saved.checked,now-2000+next);
            const tick=[...timers].find(([,delay])=>delay===500);
            assert.ok(tick,mode);
            scope.advance(500);timers.delete(tick[0]);tick[0]();
            await new Promise(setImmediate);
            assert.equal(reads.length,1,mode);
        }
        stream.Retired=true;
    }
});

test('pre-roll: use one spare mobile check if the next regular one would miss the advertised end',async()=>{
    for (const mode of ['video','ad','denied','old','invalid','timeout','session','generation','reload','sent',
        'early','late','regular','fast-next','slow','reply','missing','avc','disabled','abandoned','repeat','archive']){
        const {scope,stream,lane,ad,timers}=fastOpening();
        const now=scope.Date.now(),low='https://fixture.invalid/late-low.m3u8';
        const master='#EXTM3U\n'+variant('640x360',30,low);
        scope.tableBreakStarted(stream,'"PREROLL"',now);
        Object.assign(stream,{AdBreakStartedAt:now-28100,OpeningArchiveAllowed:false});
        stream.BackupEncodingsM3U8Cache.mobile_feed=master;
        const pending={variant:{url:low,resolution:'640x360'},master,generation:lane.generation,
            checked:now-(mode==='fast-next'?3800:mode==='slow'?3000:2600),
            repliedAt:now-(mode==='reply'?500:mode==='slow'?1200:2000),
            attempts:mode==='regular'?2:3,switchAvc:mode==='avc'};
        if(mode==='missing')delete pending.repliedAt;
        if(mode==='disabled')scope.PreferLowQualityBackup=false;
        if(mode==='repeat')lane.mobileApproach=lane.generation;
        const until=mode==='early'?2250:mode==='late'?900:1900;
        Object.assign(lane,{coldStart:true,openingAds:{adEndsAt:now+until},breakActive:true,
            mainSeenAt:mode==='abandoned'?now-2100:now,roundFoundNothing:true,backupRounds:9,
            backupWaitUntil:now+4000,mobileAd:true,pageChecks:0,latePageChecks:0,mobileLowAd:pending});
        const calls=[];
        let complete;
        scope.tablePollBackup(stream,lane,async url=>{
            calls.push(url);
            return new Promise(resolve=>{complete=resolve;});
        });
        await new Promise(setImmediate);
        if(['early','late','regular','fast-next','slow','reply','missing','avc','disabled','abandoned','repeat'].includes(mode)){
            assert.deepEqual(calls,[],mode);
            stream.Retired=true;
            continue;
        }
        assert.deepEqual(calls,[low],mode);
        if(mode==='session')stream.BackupEncodingsM3U8Cache.mobile_feed+='changed';
        if(mode==='generation')lane.generation++;
        if(mode==='reload')lane.mobileLowAd={...pending};
        if(mode==='sent')stream.OpeningVideoSent=true;
        if(mode==='archive')stream.ArchiveServed=true;
        if(mode==='timeout')scope.advance(2300);
        const beforeAd=playlist(98,2)+adTag+commercial;
        complete(new Response(mode==='ad'?ad:mode==='old'?beforeAd:mode==='invalid'?'#EXTM3U\n':playlist(101,2),
            {status:mode==='denied'?403:200}));
        await new Promise(setImmediate);
        assert.equal(lane.top,mode==='video'?102:null,mode);
        if(mode==='video')assert.equal(lane.backup?.url,low);
        else if(mode!=='timeout'){
            assert.equal(lane.mobileLowAd.checked,now-2600,mode);
            const tick=[...timers].find(([,delay])=>delay===500);
            assert.ok(tick,mode);
            scope.advance(500);timers.delete(tick[0]);tick[0]();
            await new Promise(setImmediate);
        }
        assert.equal(calls.length,1,mode);
        stream.Retired=true;
    }
});

test('pre-roll: two simultaneous replies can wake one idle poller only for the current channel',async()=>{
    for (const mode of ['page','mobile','replaced','retired','old-break','still-ad','active-read','regular-page','obsolete']) {
        const {scope,stream,lane,small,ad,timers}=fastOpening();
        const now=scope.Date.now(), start=now-31200, end=now-1200;
        const low='https://fixture.invalid/mobile-low.m3u8';
        scope.StreamInfosByUrl[small]=stream;
        scope.tableBreakStarted(stream,'"PREROLL"',now);
        Object.assign(stream,{AdBreakStartedAt:start,OpeningArchiveAllowed:false});
        const list=stream.BackupEncodingsM3U8Cache.mobile_feed='#EXTM3U\n'+variant('640x360',30,low);
        const queued=['active-read','regular-page','obsolete'].includes(mode);
        Object.assign(lane,{coldStart:true,openingAds:{adEndsAt:end},breakActive:true,mainSeenAt:now,
            roundFoundNothing:true,backupRounds:9,backupWaitUntil:now+4000,mobileAd:true,pageChecks:0,
            latePageChecks:0,mobileLowAd:{variant:{url:low,resolution:'640x360'},master:list,checked:end-100,
                generation:lane.generation,attempts:3},avcPage:{url:small,variant:stream.Urls[small],checked:end-100,
                attempts:4,generation:lane.generation,opening:start,end:queued?end:now-9000}});
        const pending=new Map(),calls=[];
        scope.tableReadBackup=(_,fetch,url)=>new Promise(resolve=>{calls.push(url);pending.set(url,resolve);});
        scope.tablePollBackup(stream,lane,async()=>new Response(ad));
        await new Promise(setImmediate);
        assert.deepEqual(calls,[low,small],mode);
        assert.equal([...timers.values()].includes(500),!queued,mode);
        const video={status:200,body:playlist(101,2)},ads={status:200,body:ad};
        if(mode==='retired')stream.Retired=true;
        if(mode==='old-break')stream.AdBreakStartedAt++;
        if(mode==='replaced')stream.BackupEncodingsM3U8Cache.mobile_feed+='changed';
        const first=mode==='page'?small:low;
        pending.get(first)(mode==='still-ad'?ads:video);
        if(queued){
            await new Promise(setImmediate);
            assert.equal(lane.top,null,mode);
            if(mode==='obsolete')stream.BackupEncodingsM3U8Cache.mobile_feed+='changed';
        }
        pending.get(first===low?small:low)(['still-ad','active-read','obsolete'].includes(mode)?ads:video);
        await new Promise(setImmediate);
        const none=['retired','old-break','still-ad','obsolete'].includes(mode);
        assert.equal(lane.top,none?null:102,mode);
        if(!none)assert.equal(lane.backup.url,['mobile','active-read'].includes(mode)?low:small,mode);
        assert.equal(calls.length,2,mode);
        assert.equal([...timers.values()].includes(500),none,mode);
        stream.Retired=true;
    }
});

test('pre-roll: the announced AVC return can fill one idle slot without moving the next poll',async()=>{
    for(const mode of ['video','still-ad','short','timeout','undated','retired','denied','changed','after-four','long','expired','absent','stale','too-late']){
        const {scope,stream,lane,small,ad,timers,poll}=fastOpening();
        const hd=stream.Urls[media], now=scope.Date.now();
        hd.Url=media;
        stream.ResolutionList.push(hd);
        scope.StreamInfosByUrl[small]=stream;
        scope.tableBreakStarted(stream,'"PREROLL"',now);
        const tail=['after-four','long','expired','absent','stale','too-late'].includes(mode);
        const start=now-(mode==='long'?37500:mode==='expired'?60500:tail?29500:13000);
        const short=mode==='short'||mode==='timeout';
        const end=now+(tail?500:short?3500:1500);
        const dated=ad.replace(adTag,adTag.trim()+',START-DATE="'+new Date(start).toISOString()+'",DURATION='+(end-start)/1000+'\n');
        Object.assign(stream,{AdBreakStartedAt:start,OpeningArchiveAllowed:false});
        Object.assign(lane,{coldStart:true,openingAds:true,breakActive:true,mainSeenAt:now,roundFoundNothing:true,
            backupRounds:tail?9:5,mobileAd:true,pageChecks:0,latePageChecks:0});
        if(tail){
            lane.backupWaitUntil=now+4000;
            lane.avcPage={variant:stream.Urls[small],url:small,generation:lane.generation,opening:start,
                checked:now-1500,attempts:4,end:mode==='stale'?now-3000:end};
            if(mode==='too-late')scope.advance(3300);
        }
        const checks=[];
        if(mode==='timeout'){
            const read=scope.tableReadBackup;
            scope.tableReadBackup=(owner,fetch,url,ms)=>{
                if(url===small&&scope.Date.now()===end){
                    checks.push(scope.Date.now()-now);
                    assert.equal(ms,450);
                    return Promise.resolve({status:504,timedOut:true});
                }
                return read(owner,fetch,url,ms);
            };
        }
        scope.tablePollBackup(stream,lane,async url=>{
            if(url!==small)return new Response(ad);
            checks.push(scope.Date.now()-now);
            if(!tail&&checks.length===1)return new Response(mode==='undated'?ad:dated);
            if(mode==='retired')stream.Retired=true;
            if(mode==='changed')stream.Urls[small]={...stream.Urls[small]};
            if(mode==='denied')return new Response(null,{status:429});
            if(mode==='absent'||(mode==='still-ad'&&checks.length===2))return new Response(dated);
            return new Response(playlist(101,2));
        });
        await new Promise(setImmediate);
        for(let i=0;i<15&&timers.size&&lane.top===null&&!stream.Retired&&scope.Date.now()-now<4500;i++){
            lane.mainSeenAt=scope.Date.now();
            await poll(Math.min(...timers.values()));
        }
        const expected=tail?(['stale','too-late','expired'].includes(mode)?[]:[500]):
            mode==='undated'?[0,4000]:mode==='still-ad'?[0,1500,4000]:
            mode==='short'?[0,3500]:mode==='timeout'?[0,3500,4000]:[0,1500];
        assert.deepEqual(checks,expected,mode);
        const ok=['video','still-ad','short','timeout','undated','after-four','long'].includes(mode);
        assert.equal(lane.top,ok?102:null,mode);
        if(ok)assert.equal(lane.backup?.url,small);
        stream.Retired=true;
    }
});

test('pre-roll: one numbered mobile HD segment gets an idle follow-up without blocking another source',async()=>{
    for (const mode of ['follow','second','frozen','site','gap','retired','replaced','pending','error','other','expired']){
        const {scope,stream,lane,ad,poll,timers}=fastOpening();
        stream.BackupEncodingsM3U8Cache.mobile_feed='#EXTM3U\n'+variant('1920x1080',60,'hd')+variant('640x360',30,'low');
        const start=stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
        let probes=0, release;
        const fetch=async url=>{
            if(url!=='hd')return new Response(mode==='site'&&url==='site'?playlist(101,2):ad);
            probes++;
            if((mode==='pending'||mode==='expired')&&probes===2)await new Promise(r=>{release=r;});
            if(mode==='frozen'||probes<=(mode==='second'?2:1))
                return new Response(ad+'#EXT-X-TWITCH-LIVE-SEQUENCE:101\n#EXTINF:2,live\nhttps://fixture.invalid/101.ts\n');
            if(mode==='error')return new Response(null,{status:504});
            return new Response(playlist(mode==='gap'?103:101,2));
        };
        const text=await thisTurn(scope.processPlaylist(media,ad,fetch));
        assert.doesNotMatch(text,/ad\.ts|Amazon/);
        await new Promise(setImmediate);
        if(mode==='site'){
            assert.equal(lane.top,102,mode);
            assert.equal(probes,1);
            assert.equal(scope.Date.now(),start);
            stream.Retired=true;
            continue;
        }
        assert.equal(lane.top,101,mode);
        if(mode==='retired')stream.Retired=true;
        if(mode==='replaced')stream.BackupEncodingsM3U8Cache.mobile_feed='other';
        if(mode==='other')stream.TableLanes.other={mainSeenAt:start+1,servedTo:101};
        for(let i=0;i<4&&timers.size&&!release&&scope.Date.now()-start<2000&&lane.top===101;i++){
            await poll(timers.values().next().value);
        }
        if(mode==='pending'||mode==='expired'){
            if(mode==='expired')scope.advance(2780);
            else stream.BackupEncodingsM3U8Cache.mobile_feed='other';
            release();
            await new Promise(setImmediate);
        }
        if(['follow','second'].includes(mode)){
            assert.equal(lane.top,102,mode);
            const next=await thisTurn(scope.processPlaylist(media,ad,fetch));
            assert.match(next,/102\.ts/);
            assert.doesNotMatch(next,/ad\.ts|Amazon/);
        }else{
            assert.equal(lane.top,101,mode);
            assert.equal(probes,mode==='frozen'?3:['pending','gap','error','expired'].includes(mode)?2:1,mode);
        }
        stream.Retired=true;
    }
});

test('mobile HD: retry one failed upgrade without moving the next regular quality check',async()=>{
    for (const mode of ['return','same','still ad','disabled','retired','replaced','late','timeout','revoked']){
        const {scope,stream,lane,ad,poll}=fastOpening();
        stream.BackupEncodingsM3U8Cache.mobile_feed='#EXTM3U\n'+variant('1920x1080',60,'hd')+variant('640x360',30,'low');
        const start=stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
        const elapsed=()=>scope.Date.now()-start;
        const checks=[];
        let release;
        const fetch=async url=>{
            const ms=elapsed(),n=100+Math.floor(ms/2000);
            if(url==='low')return new Response(playlist(n).replaceAll('fixture.invalid','low.invalid'));
            if(url==='hd'){
                checks.push(ms);
                if(mode==='timeout'&&ms===3000)return new Response(null,{status:504});
                if(['late','revoked'].includes(mode)&&ms===10000)await new Promise(r=>{release=r;});
                if(ms===2000||(ms>=9500&&mode!=='still ad'))
                    return new Response(playlist(n+Number(ms===10000&&mode!=='same')).replaceAll('fixture.invalid','hd.invalid'));
            }
            return new Response(ad);
        };
        let body,scheduled;
        for(let i=0;i<=12;i++){
            if(i===10){
                scheduled=stream.NextQualityCheck;
                if(mode==='disabled')scope.PreferLowQualityBackup=false;
                if(mode==='retired')scope.retireStream(stream);
                if(mode==='replaced')stream.BackupEncodingsM3U8Cache.mobile_feed='replacement';
            }
            if(i)await poll(1000);
            if(i===10){
                assert.equal(stream.NextQualityCheck,scheduled);
                const retry=['return','same','still ad','late','revoked'].includes(mode);
                assert.equal(checks.includes(10000),retry,mode);
                if(mode==='late'||mode==='revoked'){
                    if(mode==='revoked')scope.PreferLowQualityBackup=false;
                    else stream.BackupEncodingsM3U8Cache.mobile_feed='replacement';
                    release();await new Promise(setImmediate);
                }
                if(retry){
                    assert.equal(lane.backup?.url,'low',mode);
                    assert.equal(lane.top,mode==='return'?108:107,mode);
                }
                if(!['return','still ad','same'].includes(mode))break;
            }
            body=await thisTurn(scope.processPlaylist(media,ad,fetch));
            await new Promise(setImmediate);
            assert.doesNotMatch(body,/ad\.ts|Amazon/);
            assert.ok(lane.servedTo>=102+Math.floor(elapsed()/2000),mode);
        }
        if(mode==='return')assert.match(body,/hd\.invalid\/108\.ts/);
        if(mode==='still ad'||mode==='same'){
            assert.match(body,/low\.invalid\/108\.ts/);
            assert.ok(checks.includes(12000));
        }
        stream.Retired=true;
    }
});

test('pre-roll: keep a working mobile source if the first HD upgrade stops delivering',async()=>{
    for(const mode of ['ad','ahead','temporary','frozen','ok','retired','denied','replaced','late replace','off','low ad','tail','second ad']){
        const {scope,stream,lane,ad,poll,reads,timers}=fastOpening();
        stream.BackupEncodingsM3U8Cache.mobile_feed='#EXTM3U\n'+variant('1920x1080',60,'hd')+variant('640x360',30,'low');
        const start=stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
        const fetch=async url=>{
            const ms=scope.Date.now()-start,n=100+Math.floor(ms/2000);
            if(url==='low'){
                if(ms>=3000){
                    reads.push(url);
                    if(mode==='low ad')return new Response(ad);
                    if(mode==='late replace'){
                        stream.BackupEncodingsM3U8Cache.mobile_feed='another';
                        return new Response(playlist(150));
                    }
                }
                return new Response(playlist(n));
            }
            if(url==='hd'&&ms>=2000){
                if(ms===2000||mode==='ok')return new Response(playlist(n+Number(mode==='ahead')));
                if(mode==='second ad'&&ms<5000)return new Response(playlist(n));
                if(mode==='tail')return new Response(ad+'#EXT-X-TWITCH-LIVE-SEQUENCE:104\n#EXTINF:2,live\nhttps://fixture.invalid/104.ts\n');
                if(mode==='frozen')return new Response(playlist(101));
                if(mode==='temporary'||mode==='denied')return new Response(null,{status:mode==='denied'?403:504});
                if(mode==='retired')stream.Retired=true;
                if(mode==='off')scope.PreferLowQualityBackup=false;
                if(mode==='replaced')stream.BackupEncodingsM3U8Cache.mobile_feed='another';
            }
            return new Response(ad);
        };
        const visit=async()=>assert.doesNotMatch(await thisTurn(scope.processPlaylist(media,ad,fetch)),/ad\.ts|Amazon|152\.ts/);
        await visit();
        for(let i=1;i<=6;i++){
            while(scope.Date.now()-start<i*1000&&!stream.Retired)await poll(timers.values().next().value);
            if(stream.Retired)break;
            await visit();
            if(i===2)assert.equal(lane.backup.url,'hd');
            if(i===3&&!['ok','ad','ahead','temporary','frozen','tail','second ad'].includes(mode))break;
        }
        if(['ad','ahead','temporary','frozen','ok','tail','second ad'].includes(mode))assert.ok(lane.servedTo>=105,mode);
        if(mode==='ok')assert.equal(lane.backup.url,'hd');
        assert.equal(reads.length>0,['ad','ahead','temporary','frozen','low ad','late replace','tail','second ad'].includes(mode),mode);
        stream.Retired=true;
    }
});

test('pre-roll: only the active quality polls the same page 360p after Auto switches',async()=>{
    for(const mode of ['same','behind','other','unserved','inactive']){
        const {scope,stream,lane,small,ad,reads,poll}=fastOpening();
        const next='https://fixture.invalid/high.m3u8';
        stream.Urls[media].Resolution='1280x720';
        stream.ResolutionList.push(stream.Urls[next]={Url:next,Resolution:'1920x1080',FrameRate:60,Codecs:'avc1.4d'});
        scope.StreamInfosByUrl[small]=scope.StreamInfosByUrl[next]=stream;
        const fetch=async url=>{
            reads.push(url);
            return new Response(url===small?playlist(100,6):ad);
        };
        assert.match(await thisTurn(scope.processPlaylist(media,ad,fetch)),/105\.ts/);
        assert.equal(lane.backup?.playerType,'page-360');
        scope.advance(200);
        assert.match(await thisTurn(scope.processPlaylist(next,ad,fetch)),/105\.ts/);
        const active=stream.TableLanes[next];
        assert.equal(active.backup?.url,small);
        if(mode==='behind')active.backup.lastLive--;
        if(mode==='other')active.backup.url='elsewhere';
        if(mode==='unserved')active.servedTo=null;
        if(mode==='inactive')active.backupPolling=false;
        reads.length=0;
        await poll(1000);
        assert.equal(reads.filter(r=>r===small).length,mode==='same'?0:1,mode);
        if(mode==='same'){
            assert.equal(lane.backupPolling,false);
            await poll(1000);
            assert.equal(reads.filter(r=>r===small).length,1);
            assert.match(await thisTurn(scope.processPlaylist(media,ad,fetch)),/105\.ts/);
            await new Promise(setImmediate);
            assert.equal(lane.backupPolling,true);
        }
        stream.Retired=true;
    }
});

test('pre-roll: Auto can request 1080p while the only moving stream is still the mobile 360p',async()=>{
    for (const mode of ['follow','hd','no-video','off']){
        const {scope,stream,lane,ad,reads,poll}=fastOpening();
        const next='https://fixture.invalid/high.m3u8';
        stream.Urls[media].Resolution='1280x720';
        stream.ResolutionList.push(stream.Urls[next]={Url:next,Resolution:'1920x1080',FrameRate:60,Codecs:'avc1.4d'});
        scope.StreamInfosByUrl[next]=stream;
        stream.BackupEncodingsM3U8Cache.mobile_feed='#EXTM3U\n'+variant('1920x1080',60,'hd')+
            variant('1280x720',60,'720')+variant('640x360',30,'low');
        stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
        let switched=false;
        const fetch=async url=>{
            reads.push(url);
            if(!switched)return new Response(lane.backupRounds && url==='low'?playlist(100,6):ad);
            return new Response(url==='hd'&&mode==='hd'||url==='low'&&mode!=='no-video'?playlist(101,6):ad);
        };
        await thisTurn(scope.processPlaylist(media,ad,fetch));
        for(let i=0;i<4;i++)await poll(500);
        assert.equal(lane.backup?.url,'low','Auto needs the mobile video before it can change quality');
        assert.match(await thisTurn(scope.processPlaylist(media,ad,fetch)),/105\.ts/);
        assert.equal(stream.OpeningVideoSent,true);
        scope.advance(200);
        switched=true;
        if(mode==='off')scope.PreferLowQualityBackup=false;
        const text=await thisTurn(scope.processPlaylist(next,ad,fetch));
        assert.doesNotMatch(text,/ad\.ts|Amazon/);
        assert.equal(/106\.ts/.test(text),mode==='follow'||mode==='hd',mode);
        if(mode==='follow'){
            assert.equal(stream.TableLanes[next].backup.url,'low');
            reads.length=0;
            await poll(1000); // previous 720p lane
            assert.ok(!reads.includes('low'));
            await poll(1000); // active 1080p lane
            assert.equal(reads.filter(r=>r==='low').length,1);
            assert.match(await thisTurn(scope.processPlaylist(media,ad,fetch)),/105\.ts/);
            await new Promise(setImmediate);
            assert.ok(lane.backupPolling);
        }
        if(mode==='hd')assert.equal(stream.TableLanes[next].backup.url,'hd');
        assert.equal(scope.messages.filter(m=>m.key==='OpeningVideoReady').length,1);
        stream.Retired=true;
    }
});

test('pre-roll: reuse the low proof once across the AVC reload only on the same fresh session and URL',async()=>{
    for(const mode of ['small','hd','expired','master','url','break','off','clean HD','retired']){
        const {scope,stream,lane,ad,small,reads}=fastOpening();
        stream.Urls[media]={Codecs:'hev1.1.6.L150.B0',Resolution:'2560x1440',FrameRate:60};
        stream.ModifiedM3U8='avc-master';
        const master='#EXTM3U\n'+variant('1920x1080',60,'hd')+variant('640x360',30,'low');
        stream.BackupEncodingsM3U8Cache.mobile_feed=master;
        stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
        const fetch=async url=>{
            reads.push(url);
            if(url==='low'&&reads.filter(r=>r==='low').length===1)return new Response(playlist(100));
            if(url==='hd'&&mode==='clean HD'&&stream.IsUsingModifiedM3U8)return new Response(playlist(120));
            return new Response(ad);
        };
        assert.doesNotMatch(await thisTurn(scope.processPlaylist(media,ad,fetch)),/\.ts/);
        assert.equal(lane.rows.size,0);
        assert.ok(stream.IsUsingModifiedM3U8);
        scope.advance(mode==='expired'?1200:100);
        if(mode==='master')stream.BackupEncodingsM3U8Cache.mobile_feed=master+'#changed\n';
        if(mode==='url')stream.BackupEncodingsM3U8Cache.mobile_feed=master.replace('\nlow\n','\nnew\n');
        if(mode==='break')stream.AdBreakStartedAt++;
        if(mode==='off')scope.PreferLowQualityBackup=false;
        if(mode==='retired')stream.Retired=true;
        const target=['hd','clean HD'].includes(mode)?'https://fixture.invalid/HD.m3u8':small;
        if(target!==small)stream.ResolutionList.push(stream.Urls[target]={Url:target,Resolution:'1920x1080',Codecs:'avc1.4d',FrameRate:60});
        scope.StreamInfosByUrl[target]=stream;
        const text=await thisTurn(scope.processPlaylist(target,ad,fetch));
        if(['small','hd'].includes(mode)){
            assert.match(text,/102\.ts/,mode);
            assert.equal(reads.filter(r=>r==='low').length,1,mode);
            assert.equal(stream.OpeningLowAvc,null);
        }else assert.doesNotMatch(text,/102\.ts/,mode);
        if(mode==='clean HD')assert.match(text,/122\.ts/);
        stream.Retired=true;
    }
});

test('pre-roll: 1440p can follow the returning mobile 360p without mixing AVC into HEVC',async()=>{
    for (const mode of ['follow','replaced','refused','prefix','ended','off','old','archive']){
        const {scope,stream,lane,ad,reads,poll}=fastOpening();
        stream.Urls[media]={Codecs:'hev1.1.6.L150.B0',Resolution:'2560x1440',FrameRate:60};
        stream.ModifiedM3U8='avc-master';
        const master='#EXTM3U\n'+variant('1920x1080',60,'hd')+variant('640x360',30,'low');
        stream.BackupEncodingsM3U8Cache.mobile_feed=master;
        stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
        const fetch=async url=>{
            reads.push(url);
            if(url!=='low')return new Response(ad);
            if(mode==='refused')return new Response('',{status:403});
            if(!lane.backupRounds)return new Response(ad);
            if(mode==='prefix')return new Response(playlist(90)+adTag+commercial);
            if(mode==='ended')return new Response(playlist(100)+'#EXT-X-ENDLIST\n');
            if(mode==='old')stream.Retired=true;
            return new Response(playlist(100));
        };
        assert.doesNotMatch(await thisTurn(scope.processPlaylist(media,ad,fetch)),/\.ts/);
        assert.equal(lane.backupRounds,1);
        if(mode==='off')scope.PreferLowQualityBackup=false;
        if(mode==='archive')stream.ArchiveServed=true;
        if(mode==='replaced')stream.BackupEncodingsM3U8Cache.mobile_feed=master+'#changed\n';
        for(let i=0;i<4;i++)await poll(500);
        const found=mode==='follow';
        assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,Number(found),mode);
        assert.equal(reads.filter(r=>r==='low').length,['off','refused','replaced','archive'].includes(mode)?1:2,mode);
        assert.equal(lane.rows.size,0,mode);
        stream.Retired=true;
    }
});

test('pre-roll: an isolated low return in the second half of a 30 s ad needs fresh proof and a current owner',async()=>{
    for (const mode of ['video','hevc','denied','replaced','ended','unchanged','prefix','old','archive','disabled']) {
        const {scope,stream,lane,ad,reads,poll}=fastOpening();
        if(mode==='hevc'){
            stream.Urls[media]={Codecs:'hev1.1.6.L150.B0',Resolution:'2560x1440',FrameRate:60};
            stream.ModifiedM3U8='avc-master';
        }
        const master='#EXTM3U\n'+variant('1920x1080',60,'hd')+variant('640x360',30,'low');
        stream.BackupEncodingsM3U8Cache.mobile_feed=master;
        const start=stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
        const fetch=async url=>{
            const at=scope.Date.now()-start;
            if(url!=='low'||at<13000)return new Response(ad);
            reads.push(at);
            if(mode==='denied')return new Response('',{status:403});
            if(mode==='old')stream.Retired=true;
            if(mode==='unchanged'||at<18000)return new Response(ad);
            if(mode==='ended')return new Response(playlist(100)+'#EXT-X-ENDLIST\n');
            if(mode==='prefix')return new Response(playlist(90)+adTag+commercial);
            return new Response(playlist(100));
        };
        assert.doesNotMatch(await thisTurn(scope.processPlaylist(media,ad,fetch)),/\.ts/);
        for(let i=0;i<66;i++){
            if(i===22){
                if(mode==='disabled')scope.PreferLowQualityBackup=false;
                if(mode==='replaced')stream.BackupEncodingsM3U8Cache.mobile_feed=master+'#changed\n';
                if(mode==='archive')stream.ArchiveServed=true;
            }
            lane.mainSeenAt=scope.Date.now();
            await poll(500);
            if(lane.backup||stream.Retired||stream.IsUsingModifiedM3U8)break;
        }
        assert.equal(!!lane.backup,mode==='video',mode);
        assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,Number(mode==='hevc'),mode);
        if(mode==='video')assert.match(await thisTurn(scope.processPlaylist(media,ad,fetch)),/102\.ts/);
        assert.ok(reads.length<=4,mode);
        if(mode==='denied')assert.equal(reads.length,1);
        if(['disabled','replaced','archive'].includes(mode))assert.deepEqual(reads,[],mode);
        stream.Retired=true;
    }
});

test('pre-roll: the fourth idle mobile attempt can finish alongside a busy page, never after another source or visit',async()=>{
    for (const mode of ['video','page','off','retired','new master','old generation','ad','archive','denied']) {
        const {scope,stream,lane,ad,small,reads}=fastOpening();
        const now=scope.Date.now();
        const master='#EXTM3U\n'+variant('1920x1080',60,'hd')+variant('640x360',30,'low');
        stream.Urls[media]={Codecs:'hev1.1.6.L150.B0',Resolution:'2560x1440',FrameRate:60};
        Object.assign(stream,{IsShowingAd:true,ModifiedM3U8:'avc-master',AdBreakStartedAt:now-30300});
        stream.BackupEncodingsM3U8Cache.mobile_feed=master;
        Object.assign(lane,{coldStart:true,breakActive:true,mainSeenAt:now,backupRounds:10,roundFoundNothing:true,
            backupWaitUntil:now+1500,pageChecks:0,pageReturn:{url:small,end:now-300,checked:now-700},
            mobileLowAd:{master,variant:{url:'low',resolution:'640x360'},attempts:3,switchAvc:true,checked:now-4000,generation:lane.generation}});
        let release;
        scope.fetchPlaylistWithin=async(f,url,ms)=>{
            reads.push(url);
            if(url==='low'){
                assert.equal(ms,1200);
                return new Promise(r=>{release=r;});
            }
            return {status:200,body:mode==='page'?playlist(100):ad};
        };
        scope.tablePollBackup(stream,lane,()=>{throw Error('unexpected network request');});
        await new Promise(setImmediate);
        assert.deepEqual(reads,['low',small],mode);
        if(mode==='off')scope.PreferLowQualityBackup=false;
        if(mode==='retired')stream.Retired=true;
        if(mode==='new master')stream.BackupEncodingsM3U8Cache.mobile_feed='replacement';
        if(mode==='old generation')lane.generation++;
        if(mode==='archive')stream.ArchiveServed=true;
        release({status:mode==='denied'?403:200,body:mode==='ad'?ad:playlist(100)});
        await new Promise(setImmediate);
        assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,Number(mode==='video'||mode==='page'),mode);
        assert.equal(!!stream.OpeningLowAvc,mode==='video',mode);
        assert.equal(lane.rows.size,0);
        stream.Retired=true;
    }
});

test('pre-roll: a final mobile check fits between AVC page reads at 30 s and yields to the next deadline',async()=>{
    for (const mode of ['video','timeout','earlier','too-short','changed','stale']){
        const {scope,stream,lane,ad,reads,timers,small}=fastOpening();
        const now=scope.Date.now();
        const master='#EXTM3U\n'+variant('1920x1080',60,'hd')+variant('640x360',30,'low');
        stream.Urls[media]={Codecs:'hev1.1.6.L150.B0',Resolution:'2560x1440',FrameRate:60};
        Object.assign(stream,{IsShowingAd:true,ModifiedM3U8:'avc-master',AdBreakStartedAt:now-(mode==='earlier'?29500:30320)});
        stream.BackupEncodingsM3U8Cache.mobile_feed=master;
        Object.assign(lane,{coldStart:true,breakActive:true,mainSeenAt:now,backupRounds:10,roundFoundNothing:true,
            backupWaitUntil:now+2500,pageChecks:1,
            pageReturn:{url:small,end:now-(mode==='too-short'?410:320),checked:now-(mode==='too-short'?110:20)},
            mobileLowAd:{master,variant:{url:'low',resolution:'640x360'},switchAvc:true,checked:now-5000,generation:lane.generation}});
        if(mode==='stale')lane.mobileLowAd.generation--;
        scope.fetchPlaylistWithin=async(f,url,ms)=>{
            reads.push([url,ms]);
            if(mode==='changed')stream.BackupEncodingsM3U8Cache.mobile_feed='other';
            if(mode==='timeout')scope.advance(ms);
            return {status:mode==='timeout'?0:200,body:mode==='video'||mode==='changed'?playlist(100):ad};
        };
        scope.tablePollBackup(stream,lane,async()=>new Response(ad));
        await new Promise(setImmediate);
        const read=['video','timeout','changed'].includes(mode);
        assert.deepEqual(reads,read?[['low',430]]:[],mode);
        assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,Number(mode==='video'),mode);
        if(mode==='timeout')assert.ok([...timers.values()].includes(50));
        assert.equal(lane.rows.size,0);
        stream.Retired=true;
    }
});

test('a stalled HD upgrade cannot hold the first moving 360p for the normal four second timeout',async()=>{
    const {scope,stream,lane,ad,poll}=fastOpening();
    stream.BackupEncodingsM3U8Cache.mobile_feed='#EXTM3U\n'+variant('1920x1080',60,'hd')+variant('640x360',30,'low');
    const start=stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
    let restoredAt,expired=false;
    const fetch=async (url,{signal}={})=>{
        const ms=scope.Date.now()-start;
        if(url==='low'){
            if(ms>=3000)restoredAt=ms;
            return new Response(playlist(100+Math.floor(ms/2000)));
        }
        if(url==='hd'&&ms>=3000)return new Promise((_,reject)=>signal.addEventListener('abort',()=>{
            expired=true;
            reject(new Error('timeout'));
        },{once:true}));
        return new Response(url==='hd'&&ms>=2000?playlist(101):ad);
    };
    await thisTurn(scope.processPlaylist(media,ad,fetch));
    for(let i=0;i<3;i++)await poll(1000);
    assert.equal(lane.backup.url,'hd');
    await poll(1500);
    assert.ok(expired);
    assert.equal(restoredAt,4500);
    assert.equal(lane.backup.url,'low');
    assert.match(await thisTurn(scope.processPlaylist(media,ad,fetch)),/104\.ts/);
    stream.Retired=true;
});

test('pre-roll: wake once at the announced end of a long empty break, without claiming video',async()=>{
    for (const mode of ['end','late','short','unknown','future','no-mobile','archive','low-flight']) {
        const {scope,stream,lane,ad,poll,timers}=fastOpening();
        const start=scope.Date.now();
        const fetch=async()=>new Response(ad);
        await thisTurn(scope.processPlaylist(media,ad,fetch));
        assert.ok(lane.roundFoundNothing&&lane.backupDelivered&&lane.mobileAd);
        scope.advance(mode==='short'?3400:29400);
        if(mode==='no-mobile')lane.mobileAd=false;
        if(mode==='archive')stream.ArchiveServed=true;
        const length=mode==='late'?29:mode==='short'?4:mode==='future'?32:30;
        const timed=mode==='unknown'?ad:ad.replace('CLASS="twitch-stitched-ad"',
            'CLASS="twitch-stitched-ad",START-DATE="'+new Date(start).toISOString()+'",DURATION='+length);
        let text;
        scope.processPlaylist(media,timed,fetch).then(s=>{text=s;});
        await new Promise(setImmediate);
        const early=mode==='end'||mode==='low-flight';
        assert.equal([...timers.values()].includes(620),early,mode);
        if(mode==='low-flight'){
            lane.finishOpening();
            await new Promise(setImmediate);
            assert.ok(![...timers.values()].includes(620));
        }else await poll(early?620:1000);
        assert.doesNotMatch(text,/\.ts|Amazon/);
        assert.ok(!scope.messages.some(m=>m.key==='OpeningVideoReady'));
        if(early){
            const revised=timed.replace('DURATION=30','DURATION=30.5');
            const second=scope.processPlaylist(media,revised,fetch);
            await new Promise(setImmediate);
            await poll(1000);
            assert.doesNotMatch(await second,/\.ts|Amazon/);
        }
        stream.Retired=true;
    }
});

test('one returning native segment protects a cold HEVC decoder from a late switch, with bounded recovery',async()=>{
    const {scope,stream,lane,ad}=fastOpening();
    stream.Urls[media]={Codecs:'hev1.1.6.L150.B0',Resolution:'2560x1440',FrameRate:60};
    stream.ModifiedM3U8='avc-master';
    const tail=ad+'#EXT-X-TWITCH-LIVE-SEQUENCE:101\n#EXTINF:2,live\nhttps://fixture.invalid/101.ts\n';
    const result=await scope.processPlaylist(media,tail,scope.fetch);
    assert.match(result,/101\.ts/);
    assert.equal(lane.pick.get(lane.returnNumber),'main');
    assert.equal(lane.breakActive,true);
    scope.advance(436);
    assert.equal(scope.tableMoveToAvc(stream,lane,'no backup in its codec'),true);
    assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,0);
    scope.advance(4000);
    scope.tableMoveToAvc(stream,lane,'no backup in its codec');
    assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,1);
});

test('cold 1440p opening reads the existing mobile AVC now without waiting for a slow site session',async()=>{
    for(const mode of ['ok','av1','ads','end','error','native','retired','replaced','late','archive','already-playing']){
        const {scope,stream,lane,ad,reads,poll,timers}=fastOpening();
        stream.Urls[media]={Codecs:mode==='av1'?'av01.0.08M.08':'hev1.1.6.L150.B0',Resolution:'2560x1440',FrameRate:60};
        stream.ModifiedM3U8='avc-master';
        stream.BackupEncodingsM3U8Cache.mobile_feed='#EXTM3U\n'+variant('1920x1080',60,'mobile-hd')+variant('640x360',30,'mobile-low');
        stream.BackupSessionStartedAt.mobile_feed=scope.Date.now();
        scope.openBackupSession=async(info,type)=>{
            if(mode==='native'&&type==='site')return info.BackupEncodingsM3U8Cache.site=
                '#EXTM3U\n'+variant('2560x1440',60,'native').replace('avc1.4d','hev1.1.6.L150.B0');
            return new Promise(()=>{});
        };
        const fetch=async url=>{
            reads.push(url);
            if(url==='native')return new Response(playlist(100));
            if(url!=='mobile-hd'||mode==='ads')return new Response(ad);
            if(mode==='error')return new Response('',{status:503});
            return new Response(playlist(100)+(mode==='end'?'#EXT-X-ENDLIST\n':''));
        };
        const result=scope.processPlaylist(media,ad,fetch);
        await new Promise(setImmediate);
        assert.equal(reads.filter(url=>url==='mobile-hd').length,1,mode);
        assert.equal(reads.includes('mobile-low'),mode==='ads');
        if(mode==='retired')stream.Retired=true;
        if(mode==='replaced')stream.BackupEncodingsM3U8Cache.mobile_feed='new';
        if(mode==='late')lane.top=101;
        if(mode==='archive')stream.ArchiveServed=true;
        if(mode==='already-playing')stream.OpeningVideoSent=true;
        if([...timers.values()].includes(150))await poll(150);
        const switches=scope.messages.filter(m=>m.kind==='codec-avc');
        assert.equal(switches.length,Number(mode==='ok'||mode==='av1'),mode);
        if(switches.length){
            assert.equal(switches[0].opening.channel,'test');
            assert.ok(!scope.messages.some(m=>m.exhausted));
            assert.equal(lane.rows.size,0);
            assert.equal(lane.backupPolling,false);
            assert.doesNotMatch(await result,/ad\.ts|102\.ts/);
        }
        if(mode==='native')assert.match(await result,/102\.ts/);
        stream.Retired=true;
    }
});

test('Gotaga: check the page between rounds near the end of the ad, never switch on the date alone',async()=>{
    for(const mode of ['first','second','last','never','late','all-ads','ended','stale','worker','input','live','archive','failed','expired','another-session']){
        const {scope,stream,lane,ad,small}=fastOpening();
        const now=scope.Date.now(),q=new Map(),reads=[];
        scope.setTimeout=(f,ms)=>{q.set(f,scope.Date.now()+ms);return f;};
        scope.clearTimeout=f=>q.delete(f);
        stream.Urls[media].Codecs='hev1.1.6.L150.B0';
        stream.ModifiedM3U8='avc-master';
        stream.IsShowingAd=lane.coldStart=lane.breakActive=true;
        lane.mainSeenAt=now;lane.pageChecks=0;
        lane.pageReturn={url:small,end:now-(mode==='expired'?6100:mode==='late'?4100:645),checked:now-186};
        if(mode==='late'){
            lane.backupRounds=6;
            lane.pageChecks=6;
        }
        const slow=mode==='last'||mode==='never';
        lane.backupWaitUntil=now+(slow?7000:2000);
        scope.tableOpenBackup=async()=>{stream.Retired=true;return false;};
        const fetch=async url=>{
            assert.equal(url,small);
            reads.push(scope.Date.now()-now);
            if(mode==='worker')stream.Retired=true;
            if(mode==='input')lane.generation++;
            if(mode==='live')lane.top=12;
            if(mode==='archive')stream.ArchiveServed=true;
            if(mode==='another-session')stream.OpeningVideoSent=true;
            if(mode==='failed')return new Response('',{status:503});
            if(mode==='stale')lane.pageReturn=null;
            if(mode==='all-ads'||(mode==='second'&&reads.length===1)||mode==='never'||(mode==='last'&&reads.length<8))return new Response(ad);
            return new Response(playlist(100)+(mode==='ended'?'#EXT-X-ENDLIST\n':''));
        };
        const result=scope.tablePollBackup(stream,lane,fetch);
        for(let i=0;i<32&&q.size;i++){
            const [f,t]=[...q].sort((a,b)=>a[1]-b[1])[0];
            q.delete(f);scope.advance(t-scope.Date.now());f();await new Promise(setImmediate);
        }
        await result;
        assert.ok(reads.length<=(slow?8:3));
        if(slow)assert.deepEqual(reads,[314,814,1314,1814,2555,3355,4155,4955]);
        if(mode==='late')assert.deepEqual(reads,[700]);
        if(mode==='expired')assert.deepEqual(reads,[]);
        if(mode==='first')assert.deepEqual(reads,[314]);
        if(mode==='second')assert.deepEqual(reads,[314,814]);
        if(mode==='all-ads')assert.deepEqual(reads,[314,814,1314]);
        const switches=scope.messages.filter(m=>m.kind==='codec-avc');
        assert.equal(switches.length,Number(['first','second','last','late'].includes(mode)),mode);
        assert.equal(lane.rows.size,0);
    }
});

test('an empty mobile pre-roll can use one last idle page read without extending the round',async()=>{
    for(const mode of ['video','ads','failed','first','clean','never-checked','spent','expired','busy','archive',
        'other-lane','retired','changed','replaced','seven','expired-wake']) {
        const {scope,stream,lane,ad,small}=fastOpening();
        const now=scope.Date.now(),q=new Map(),reads=[];
        scope.setTimeout=(f,ms)=>{q.set(f,scope.Date.now()+ms);return f;};
        scope.clearTimeout=f=>q.delete(f);
        stream.Urls[media].Codecs='hev1.1.6.L150.B0';
        stream.ModifiedM3U8='avc-master';
        stream.IsShowingAd=lane.coldStart=lane.breakActive=true;
        stream.BackupSessionAdSince.mobile_feed=mode==='clean'?0:now-11000;
        lane.mainSeenAt=now;
        lane.roundFoundNothing=mode!=='first';
        lane.pageChecks=mode==='spent'?9:mode==='never-checked'?0:mode==='seven'?7:8;
        lane.pageReturn={url:small,end:now-(mode==='expired'?7201:6100),checked:now-605};
        lane.backupWaitUntil=now+(mode==='busy'?480:2000);
        if(mode==='archive')stream.ArchiveServed=true;
        if(mode==='other-lane')stream.OpeningVideoSent=true;
        let next=null;
        scope.tableOpenBackup=async()=>{next=scope.Date.now();stream.Retired=true;return false;};
        const poll=scope.tablePollBackup(stream,lane,async url=>{
            assert.equal(url,small);
            reads.push(scope.Date.now()-now);
            if(mode==='retired')stream.Retired=true;
            if(mode==='replaced')lane.pageReturn={...lane.pageReturn};
            if(mode==='changed')lane.generation++;
            if(mode==='failed')return new Response('',{status:503});
            return new Response(mode==='ads'?ad:playlist(100,14));
        });
        let wakes=0;
        while(q.size&&wakes++<40){
            const [f,t]=[...q].sort((a,b)=>a[1]-b[1])[0];
            q.delete(f);scope.advance(t-scope.Date.now()+(mode==='expired-wake'&&wakes===1?1200:0));
            f();await new Promise(setImmediate);
        }
        await poll;
        const eligible=['video','seven','ads','failed','retired','changed','replaced'].includes(mode);
        assert.deepEqual(reads,eligible?[150]:[],mode);
        if(eligible)assert.equal(lane.pageChecks,9,mode);
        assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,Number(mode==='video'||mode==='seven'),mode);
        if(mode==='ads'||mode==='failed')assert.equal(next,lane.backupWaitUntil,mode);
        assert.equal(lane.rows.size,0);
    }
});

test('a late AVC segment can still end a pre-roll after the ordinary page retries have stopped',async()=>{
    for (const mode of ['video','ads','failed','expired','mobile-clean','prior-round','fresh','retired',
        'archive','playing','replaced','busy','other-break','changed','missing-age','no-check','fourth','cold-off']) {
        const {scope,stream,lane,ad,small}=fastOpening();
        const now=scope.Date.now(),q=new Map(),reads=[];
        scope.setTimeout=(f,ms)=>{q.set(f,scope.Date.now()+ms);return f;};
        scope.clearTimeout=f=>q.delete(f);
        stream.Urls[media].Codecs='hev1.1.6.L150.B0';
        stream.ModifiedM3U8='avc-master';
        stream.IsShowingAd=lane.coldStart=lane.breakActive=true;
        stream.AdBreakStartedAt=mode==='missing-age'?undefined:now-(mode==='expired'?18001:12941);
        stream.BackupSessionAdSince.mobile_feed=mode==='mobile-clean'?0:now-11000;
        lane.mainSeenAt=now;
        lane.roundFoundNothing=true;
        lane.backupRounds=mode==='prior-round'?5:6;
        lane.pageChecks=mode==='no-check'?0:mode==='fresh'?9:8;
        lane.latePageChecks=0;
        lane.pageReturn={url:small,end:now-(mode==='fresh'?5000:6942),checked:now-136};
        lane.backupWaitUntil=now+(['ads','fourth'].includes(mode)?6000:mode==='busy'?800:1000);
        if(mode==='archive')stream.ArchiveServed=true;
        if(mode==='playing')stream.OpeningVideoSent=true;
        if(mode==='cold-off')lane.coldStart=false;
        let next=null;
        scope.tableOpenBackup=async()=>{next=scope.Date.now();stream.Retired=true;return false;};
        const poll=scope.tablePollBackup(stream,lane,async url=>{
            assert.equal(url,small);
            reads.push(scope.Date.now()-now);
            if(mode==='retired')stream.Retired=true;
            if(mode==='replaced')lane.pageReturn={...lane.pageReturn};
            if(mode==='changed')lane.generation++;
            if(mode==='other-break')stream.AdBreakStartedAt=scope.Date.now();
            if(mode==='failed')return new Response('',{status:503});
            return new Response(mode==='ads'||mode==='fourth'&&reads.length<4?ad:playlist(100,14));
        });
        let wakes=0;
        while(q.size&&wakes++<80){
            const [f,t]=[...q].sort((a,b)=>a[1]-b[1])[0];
            q.delete(f);scope.advance(t-scope.Date.now());
            lane.mainSeenAt=t;
            f();await new Promise(setImmediate);
        }
        await poll;
        const once=['video','failed','retired','changed','replaced','other-break'].includes(mode);
        // The last check leaves one second for the response inside the 18 s window.
        assert.deepEqual(reads,once?[364]:['ads','fourth'].includes(mode)?[364,1864,3364,4059]:[],mode);
        assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,Number(mode==='video'||mode==='fourth'),mode);
        if(mode==='ads'||mode==='failed')assert.equal(next,lane.backupWaitUntil,mode);
        assert.equal(lane.rows.size,0);
    }
});

test('pre-roll: independent mobile site sessions are reserved for a real cold start', async () => {
    const {scope,stream,lane,ad}=fastOpening();
    lane.coldStart=true;
    lane.openingAds=scope.tableParse(ad);
    const types=()=>Array.from(scope.tableBackupTypes(stream,lane));
    const profiles=['site-android','site-ios'];
    assert.deepEqual(types().slice(0,5),['mobile_feed','site','popout',...profiles]);
    scope.BackupAsOwnViewer=false;
    const calls=[];
    scope.gqlRequest=async ({variables:v})=>calls.push([v.playerType,v.platform]);
    for (const type of ['site',...profiles,'autoplay']) await scope.getAccessToken('fixture',type);
    assert.deepEqual(calls,[['site','web'],['site','android'],['site','ios'],['autoplay','android']]);
    for(const [object,key,value] of [[lane,'coldStart',false],[lane,'openingAds',null],[stream,'IsMidroll',true],
        [scope,'SimulatedAdsDepth',1],[scope,'BackupPlayerTypes',['site','popout']]]) {
        const old=object[key];
        object[key]=value;
        assert.ok(!types().some(t=>profiles.includes(t)),key);
        object[key]=old;
    }
});

for (const available of ['site-android','site-ios'])
test('pre-roll: '+available+' can start HD when page 360p, autoplay and regular sessions have ads', async () => {
    const {scope,lane,ad,small,reads,opens}=fastOpening();
    const output=await scope.processPlaylist(media,ad,async url=>{
        reads.push(url);
        return new Response(url===available?playlist(100):ad);
    });
    assert.ok(reads.includes(small) && reads.includes('autoplay'));
    assert.equal(new Set(reads).size,reads.length);
    assert.equal(new Set(opens).size,opens.length);
    assert.equal(lane.backup?.playerType,available);
    assert.match(output,/102\.ts/);
    assert.doesNotMatch(output,/ad\.ts/);
    assert.ok(!scope.messages.some(m=>m.key==='ReloadPlayer'));
});

test('pre-roll: a late 360p from the page gets a second chance with no duplicate session or ad read', async () => {
    const {scope,lane,ad,small,reads,opens,poll}=fastOpening();
    let clean=false;
    const fetch=async url=>{
        reads.push(url);
        return new Response(clean && url===small ? playlist(100) : ad);
    };
    const waiting=await scope.processPlaylist(media,ad,fetch);
    assert.doesNotMatch(waiting,/ad\.ts|102\.ts/);
    assert.equal(lane.backupRounds,1);
    assert.equal(reads.filter(r=>r==='autoplay').length,1);
    clean=true;
    for(let i=0;i<4;i++)await poll(500);
    assert.equal(lane.backup?.playerType,'page-360');
    assert.equal(reads.filter(r=>r===small).length,2);
    assert.equal(new Set(opens).size,opens.length);
    assert.match(await scope.processPlaylist(media,ad,fetch),/102\.ts/);
});

test('pre-roll: mobile comes back during the first search, with no second token or third media request', async () => {
    const {scope,stream,lane,small,ad,opens,reads,poll}=fastOpening();
    let mobileReads=0,finish;
    let first;
    const fetch=async url=>{
        reads.push(url);
        if(url==='mobile_feed')return new Response(++mobileReads===1?ad:playlist(100));
        if(url===small || url==='autoplay')return new Response(ad);
        return new Promise(r=>{finish=r;});
    };
    scope.processPlaylist(media,ad,fetch).then(text=>{first=text;});
    await new Promise(setImmediate);
    assert.equal(first,undefined);
    assert.equal(mobileReads,1);
    await poll(1000);
    assert.equal(mobileReads,2);
    assert.equal(opens.filter(t=>t==='mobile_feed').length,1);
    assert.match(first,/102\.ts/);
    assert.doesNotMatch(first,/ad\.ts/);
    assert.equal(lane.backup?.playerType,'mobile_feed');
    assert.equal(stream.ActiveBackupPlayerType,'mobile_feed');
    assert.equal(lane.backupRounds,0);
    const messages=scope.messages.filter(m=>m.key==='OpeningVideoReady');
    assert.equal(messages.length,1);
    assert.equal(messages[0].channel,'test');
    assert.equal(messages[0].selected-messages[0].started,1000);
    assert.equal(messages[0].ads,(ad.match(/^#EXTINF:.*Amazon/gm)||[]).length);
    assert.equal(messages[0].native,0);
    assert.equal(messages[0].codec,'avc');
    assert.equal(messages[0].height,Number(lane.backup.resolution.split('x')[1]));
    assert.equal(messages[0].backup,(first.match(/^#EXTINF:/gm)||[]).length);
    finish(new Response(playlist(200)));
    await new Promise(setImmediate);
    assert.equal(lane.top,102);
    await scope.processPlaylist(media,ad,fetch);
    assert.equal(scope.messages.filter(m=>m.key==='OpeningVideoReady').length,1);
    assert.ok(!scope.messages.some(m=>m.key==='ReloadPlayer'));
});

for(const change of ['retired','replaced','ad','other-wins'])
test('pre-roll: the early mobile read cannot publish stale video or ads ('+change+')',async()=>{
    const {scope,stream,lane,small,ad,poll}=fastOpening();
    let reads=0,second,site;
    const pending=scope.processPlaylist(media,ad,async url=>{
        if(url==='mobile_feed')return ++reads===1?new Response(ad):new Promise(r=>{second=r;});
        if(url===small || url==='autoplay')return new Response(ad);
        return new Promise(r=>{site=r;});
    });
    await new Promise(setImmediate);
    await poll(1000);
    if(change==='retired')scope.retireStream(stream);
    if(change==='replaced')stream.BackupEncodingsM3U8Cache.mobile_feed='replacement';
    if(change==='other-wins') {
        site(new Response(playlist(100)));
        await new Promise(setImmediate);
    }
    second(new Response(change==='ad'?ad:playlist(200)));
    await new Promise(setImmediate);
    assert.equal(lane.top,change==='other-wins'?102:null);
    if(change!=='other-wins')site(new Response(playlist(100)));
    await new Promise(setImmediate);
    const text=await pending;
    assert.doesNotMatch(text,/ad\.ts|202\.ts/);
    if(change!=='retired')assert.equal(lane.backup?.playerType,'site');
    assert.equal(reads,2);
});

test('pre-roll: preserve the old full round deadline even when a mobile probe fits in the middle', async () => {
    const {scope,lane,ad,poll,reads}=fastOpening();
    const started=scope.Date.now();
    let first=true;
    await scope.processPlaylist(media,ad,async url=>{
        reads.push(url);
        if(url==='embed' && first){first=false;scope.advance(360);}
        return new Response(ad);
    });
    const readCount=reads.length;
    // At 360 ms, 1640 ms remain. The regular loop used four 500 ms ticks.
    assert.equal(lane.backupWaitUntil,started+2360);
    await poll(500);
    await poll(140);
    assert.deepEqual(reads.slice(readCount),['mobile_feed']);
    await poll(500);
    await poll(500);
    await poll(360);
    assert.equal(scope.Date.now(),started+2360);
    assert.equal(lane.backupRounds,2);
    assert.equal(reads.filter(r=>r==='site').length,2);
});

for(const transition of ['live','ad','retired','new-session','error'])
test('pre-roll: only the mobile playlist is sampled between full rounds ('+transition+')',async()=>{
    const {scope,stream,lane,ad,poll,reads,opens}=fastOpening();
    let mid=false,finish;
    const fetch=async url=>{
        reads.push(url);
        if(mid && url==='mobile_feed')return new Promise(resolve=>{finish=resolve;});
        return new Response(ad);
    };
    const text=await scope.processPlaylist(media,ad,fetch);
    assert.doesNotMatch(text,/ad\.ts|102\.ts/);
    for(let i=0;i<4;i++)await poll(500);
    assert.equal(lane.backupRounds,2);
    const boundary=reads.length, tokens=opens.length, deadline=lane.backupWaitUntil;
    mid=true;
    await poll(500);await poll(500);
    assert.deepEqual(reads.slice(boundary),['mobile_feed']);
    if(transition==='retired')scope.retireStream(stream);
    if(transition==='new-session')stream.BackupEncodingsM3U8Cache.mobile_feed='replacement';
    finish(new Response(transition==='ad'?ad:playlist(100),{status:transition==='error'?503:200}));
    await new Promise(setImmediate);
    assert.equal(opens.length,tokens);
    assert.deepEqual(reads.slice(boundary),['mobile_feed']);
    if(transition==='live') {
        assert.equal(lane.top,102);
        assert.equal(lane.backup.playerType,'mobile_feed');
        assert.equal(lane.backupWaitUntil,0);
        assert.match(await scope.processPlaylist(media,ad,fetch),/102\.ts/);
    } else {
        assert.equal(lane.top,null);
        assert.equal(lane.backup,null);
        if(transition!=='retired')assert.equal(lane.backupWaitUntil,deadline);
    }
});

test('pre-roll: the first search reports the observed ad without emitting a URL or repeating on each poll',async()=>{
    const {scope,ad,poll}=fastOpening();
    const fetch=async()=>new Response(ad);
    await scope.processPlaylist(media,ad,fetch);
    for(let i=0;i<5;i++)await poll(500);
    const alerts=scope.messages.filter(m=>m.key==='OpeningVideoPending');
    assert.equal(alerts.length,2);
    assert.equal(alerts[0].channel,'test');
    assert.equal(alerts[1].started,alerts[0].started);
    assert.ok(alerts[1].exhausted && alerts[1].adSeen && alerts[1].mobileAd);
    assert.doesNotMatch(JSON.stringify(alerts),/https|token|fixture|m3u8/i);
});

test('slow opening: one warning separates the first search, the ad on mobile and player faults',()=>{
    for (const change of ['search','mobile','unavailable','other','before','after','no-click','pause','auto-pause','hidden','route',
        'worker','new-click','replay','normal','different','media-error','ready']) {
        const {scope}=engine();
        const logs=[],timers=new Map();
        const worker={};
        const video={isConnected:true,readyState:change==='normal'?4:0,error:change==='media-error'?{code:3}:null};
        const player={core:{worker,state:{path:'https://fixture.invalid/live/'+(change==='different'?'another':'test')+'.m3u8?secret=1'}},
            getHTMLVideoElement:()=>video};
        scope.getPlayerAndState=()=>({player,state:{props:{content:{type:change==='replay'?'vod':'live'}}}});
        scope.isPageHidden=()=>change==='hidden';
        scope.location.pathname='/test';
        scope.setTimeout=(f,ms)=>{timers.set(f,ms);return f;};
        scope.clearTimeout=f=>timers.delete(f);
        scope.vaftLog=(message,level)=>logs.push([message,level]);
        const click={path:'/test',at:scope.Date.now()};
        scope.playerBufferState={openingClick:change==='no-click'?null:click,userPauseIntent:['pause','auto-pause'].includes(change),
            userPausedByInput:change==='pause',lastUserInputAt:click.at+200};
        if(change!=='no-click')scope.watchOpeningDelay();
        scope.advance(750);
        const ad={channel:'test',started:scope.Date.now()};
        if(!['before','replay','different','media-error','normal'].includes(change)){
            scope.watchOpeningDelay(worker,ad);
            if(change!=='search')scope.watchOpeningDelay(worker,{...ad,exhausted:true,adSeen:change!=='unavailable',mobileAd:change!=='other'&&change!=='unavailable'});
            if(change==='mobile')scope.watchOpeningDelay(worker,{...ad,archive:'format'});
        }
        if(change==='worker')player.core.worker={};
        if(change==='new-click')scope.playerBufferState.openingClick={...click};
        if(change==='route')scope.location.pathname='/other';
        if(change==='ready')scope.observeOpeningVideo(worker,{...ad,selected:ad.started+100});
        assert.deepEqual(logs,[]);
        assert.equal(timers.size,change==='ready'?0:1);
        scope.advance(change==='no-click'?3000:2250);
        for(const [timer,ms] of timers){ assert.equal(ms,3000);timer(); }
        if(['pause','hidden','route','worker','new-click','replay','normal','different','ready'].includes(change)){
            assert.deepEqual(logs,[],change);continue;
        }
        if(change==='after')scope.watchOpeningDelay(worker,{...ad,exhausted:true});
        assert.equal(logs.length,1,change);
        assert.equal(logs[0][1],'warn');
        const line=logs[0][0];
        assert.match(line,/Démarrage lent sur test · 3000 ms/);
        assert.doesNotMatch(line,/secret|https|fixture|m3u8/);
        if(change==='search')assert.match(line,/recherche des secours en cours/);
        if(change==='mobile')assert.match(line,/pub sur mobile_feed.*différé format incompatible.*750 ms/);
        if(change==='other')assert.match(line,/pub sur un secours/);
        if(change==='unavailable')assert.doesNotMatch(line,/pub sur/);
        if(change==='no-click')assert.match(line,/après détection de la pub/);
        if(change==='before')assert.match(line,/manque de données/);
        if(change==='media-error')assert.match(line,/erreur vidéo 3/);
        assert.equal(scope.playerBufferState.openingWatch.worker,null);
    }
});

function openingPoster(){
    const {scope}=engine();
    const at=scope.Date.now(),worker={},listeners=new Map(),logs=[];
    const click={path:'/test',at,liveSources:new WeakSet([worker])};
    const style={remove(){this.removed=true;}};
    const poster={style:{backgroundImage:'url("https://static-cdn.jtvnw.net/jtv_user_pictures/test-channel_offline_image-123-1920x1080.jpeg")'},
        offsetWidth:1280,offsetHeight:720,
        hasAttribute:name=>name==='data-tas-live-poster'&&poster.tagged,
        setAttribute(name){assert.equal(name,'data-tas-live-poster');this.tagged=true;},
        removeAttribute(name){assert.equal(name,'data-tas-live-poster');this.tagged=false;}};
    const root={querySelector:s=>s.includes('channel_offline_image')?poster:null,
        contains:el=>el===poster||el===video,append:el=>{assert.equal(el,style);style.attached=true;}};
    let frame,total=0,dropped=0;
    const video={currentTime:.2,currentSrc:'blob:test',readyState:4,clientWidth:1280,isConnected:true,
        closest:s=>s==='.video-player__container'?root:null,
        getBoundingClientRect:()=>({width:1280,height:720,left:100,top:60}),
        requestVideoFrameCallback:f=>{frame=f;return 7;},
        getVideoPlaybackQuality:()=>({totalVideoFrames:total,droppedVideoFrames:dropped}),
        addEventListener:(name,f)=>listeners.set(name,f),
        removeEventListener:(name,f)=>{if(listeners.get(name)===f)listeners.delete(name);}};
    const owner={core:{worker},getHTMLVideoElement:()=>video,getState:()=>'Playing',isPaused:()=>true};
    const info={player:owner,state:{props:{content:{type:'live'}}}};
    scope.location.pathname='/test';
    scope.playerBufferState={openingClick:click,lastUserInputAt:0};
    scope.getPlayerAndState=()=>info;
    scope.isPageHidden=()=>false;
    scope.document={elementsFromPoint:(x,y)=>x===740&&y===420?[poster,video]:[],createElement:tag=>tag==='style'?style:null};
    scope.performance={timeOrigin:at};
    scope.setTimeout=()=>1;
    scope.clearTimeout=()=>{};
    scope.vaftLog=line=>logs.push(line);
    const start=delayed=>{
        scope.advance(16000);
        scope.observeOpeningVideo(worker,{channel:'test',started:at+50,selected:at+16000,delayed});
    };
    const step=(losses,mediaTime)=>{
        scope.advance(100);
        total+=6;
        dropped+=losses;
        video.currentTime=mediaTime;
        frame(0,{height:720,presentationTime:scope.Date.now()-at,mediaTime,presentedFrames:total});
    };
    return {scope,click,video,owner,info,poster,root,style,listeners,logs,start,step,
        reveal:()=>scope.revealOpeningLive(video,owner,click),emit:type=>listeners.get(type)?.({type})};
}
test('a recycled display-ad wrapper regains its own layout without overwriting new Twitch styles',()=>{
    const h=openingPoster(),s=h.scope;
    let display='flex',priority='important',writes=0;
    const wrapper={dataset:{testSelector:'sda-wrapper'},style:{
        getPropertyValue:()=>display,getPropertyPriority:()=>priority,
        setProperty(k,value,rank){assert.equal(k,'display');writes++;display=value;priority=rank;},
        removeProperty(k){assert.equal(k,'display');display='';priority='';}
    }};
    s.cachedPlayerRootDiv={isConnected:true};
    s.playerForMonitoringBuffering={player:h.owner};
    s.loggedSdaHide=false;
    s.document.getElementsByTagName=()=>[];
    s.document.querySelectorAll=selector=>
        (wrapper.dataset.testSelector==='sda-wrapper'&&selector.includes('sda-wrapper'))||
        (wrapper.dataset.tasHidden&&selector.includes('data-tas-hidden'))?[wrapper]:[];
    const tick=()=>s.hideTwitchAdOverlays();
    tick();tick();
    assert.deepEqual([display,priority,writes],['none','important',1]);
    delete wrapper.dataset.testSelector;
    tick();
    assert.deepEqual([display,priority,wrapper.dataset.tasHidden],['flex','important',undefined]);
    wrapper.dataset.testSelector='sda-wrapper';
    display='';priority='';tick();
    assert.equal(display,'none');
    display='block';priority='';tick();
    assert.equal(display,'none');
    wrapper.dataset.testSelector='content';
    display='grid';priority='';tick();
    assert.deepEqual([display,priority,wrapper.dataset.tasHidden],['grid','',undefined]);
});

test('a display-ad wrapper cannot hide the attached live player when Twitch keeps the ad marker',()=>{
    for(const mode of ['initial','recycled','handle','media','changed','hidden','sibling','detached',
        'vod','notLive','unknown','noCore','amazon','foreign','empty']){
        const h=openingPoster(),s=h.scope;
        s.MediaSource=class {};
        s.MediaSourceHandle=class {};
        s.cachedPlayerRootDiv={isConnected:true};
        s.playerForMonitoringBuffering=h.info;
        s.playerBufferState.isLive=mode!=='notLive';
        s.loggedSdaHide=false;
        if(mode==='vod')h.info.state.props.content.type='vod';
        if(mode==='unknown')delete h.info.state.props.content;
        if(mode==='noCore')h.owner.core=null;
        if(mode==='detached')h.video.isConnected=false;
        if(mode==='empty')h.video.currentSrc='';
        if(mode==='amazon'||mode==='handle')h.video.currentSrc='https://m.media-amazon.com/fixture.mp4';
        if(mode==='handle')h.video.srcObject=new s.MediaSourceHandle();
        if(mode==='media')h.video.srcObject=new s.MediaSource();
        if(mode==='foreign')h.video.srcObject={};
        let inside=mode==='initial',display=mode==='hidden'?'none':'inline-block',priority='important';
        const box={dataset:{testSelector:'sda-wrapper'},contains:v=>inside&&v===h.video,style:{
            getPropertyValue:()=>display,getPropertyPriority:()=>priority,
            setProperty(k,value,rank){assert.equal(k,'display');display=value;priority=rank;},
            removeProperty(k){assert.equal(k,'display');display='';priority='';}
        }};
        s.document.querySelectorAll=()=>[box];
        s.document.getElementsByTagName=()=>[];
        const tick=()=>{s.hideTwitchAdOverlays();return [display,priority,box.dataset.tasHidden];};
        const ad=['none','important','1'],original=['inline-block','important',undefined];
        const untouched=['none','important',undefined];
        assert.deepEqual(tick(),inside?original:mode==='hidden'?untouched:ad,mode);
        inside=mode!=='sibling';
        if(mode==='changed'){display='grid';priority='';}
        const expected=['initial','recycled','handle','media'].includes(mode)?original:
            mode==='changed'?['grid','',undefined]:mode==='hidden'?untouched:ad;
        assert.deepEqual(tick(),expected,mode);
        assert.deepEqual(tick(),expected,mode);
        inside=false;
        assert.deepEqual(tick(),mode==='hidden'?untouched:ad,mode);
    }
});

test('a recycled player using MediaSource ignores the old advertising URL and respects manual mute',()=>{
    for(const mode of ['ad','foreign','handle','media','blob','secondary','layout']){
        const h=openingPoster(),s=h.scope;
        const video={dataset:{},isConnected:true,paused:false,muted:false,currentSrc:'',
            style:{setProperty(k,v,p){this[k]=v;this.priority=p;},removeProperty(k){delete this[k];},
                getPropertyValue(k){return this[k];},getPropertyPriority(){return this.priority;}},
            pause(){this.paused=true;},getAttribute:()=> 'https://m.media-amazon.com/fixture.mp4'};
        s.MediaSourceHandle=class {};
        s.MediaSource=class {};
        s.playerForMonitoringBuffering={player:h.owner};
        s.cachedPlayerRootDiv={isConnected:true};
        s.playerBufferState.isLive=true;
        s.playerBufferState.userMuteIntent=true;
        s.document.location={href:'https://fixture.invalid/'};
        s.document.getElementsByTagName=()=>[video];
        s.document.querySelectorAll=()=>[];
        s.hideTwitchAdOverlays();
        assert.ok(video.dataset.tasAdHidden&&video.paused&&video.muted);
        assert.equal(video.style.display,'none');
        if(mode==='secondary')video.srcObject=new s.MediaSource();
        else if(mode!=='ad'){
            h.owner.getHTMLVideoElement=()=>video;
            video.paused=false;
            if(mode==='layout'){video.srcObject=new s.MediaSource();video.style.setProperty('display','grid','important');}
            else if(mode==='blob')video.currentSrc='blob:fixture';
            else video.srcObject=mode==='handle'?new s.MediaSourceHandle():mode==='media'?new s.MediaSource():{};
        }
        s.hideTwitchAdOverlays();
        const hidden=mode==='ad'||mode==='foreign'||mode==='secondary';
        assert.equal(!!video.dataset.tasAdHidden,hidden,mode);
        if(mode==='layout')assert.equal(video.style.display,'grid');
        assert.equal(video.style.display==='none',hidden,mode);
        assert.equal(video.muted,true,mode);
        assert.equal(video.paused,mode==='ad'||mode==='secondary',mode);
    }
});

test('opening: a rebound to the same net frame count cannot confirm motion',()=>{
    for (const peak of [6,10]){
        const h=openingPoster();
        h.root.querySelector=()=>null;
        h.start(false);
        let last=0, step=0;
        const report=net=>{
            h.step(6-(net-last),++step/10);
            last=net;
        };
        // A frame dropped late can lower the net count even with increasing raw counters.
        for (const n of [peak-5,peak,peak,peak-1,peak,peak-1,peak,peak]) report(n);
        assert.deepEqual(h.logs,[]);
        for (let i=1;i<=8;i++) report(peak+i*5);
        assert.equal(h.logs.length,1);
        assert.match(h.logs[0],/16900 ms après/);
    }
});
test('pre-roll: only a moving live source with new drops can uncover the empty offline poster',()=>{
    for(const mode of ['live','delayed','no drops','still','replaced','no click']){
        const h=openingPoster();
        if(mode==='no click')h.scope.playerBufferState.openingClick=null;
        h.start(mode==='delayed');
        h.step(4,.1);
        h.step(2,.2);
        assert.equal(h.style.attached,undefined);
        if(mode==='replaced')h.video.currentSrc='blob:other';
        h.step(mode==='no drops'?0:1,mode==='still'?.2:.3);
        assert.equal(!!h.style.attached,mode==='live',mode);
        if(mode!=='live')continue;
        assert.equal(h.poster.tagged,true);
        assert.match(h.style.textContent,/^\.video-player__overlay > div\[data-tas-live-poster\]:empty:not\(\[role\]\)\[style\*="channel_offline_image"\]\{background:transparent!important\}$/);
        assert.equal(h.reveal(),undefined);
        for(let i=4;i<=9;i++)h.step(0,i/10);
        assert.equal(h.logs.length,1);
        h.step(0,1);
        assert.match(h.logs[1],/Vidéo en mouvement.*16300 ms/);
    }
});
test('pre-roll: leave a stale owner, protected content, user controls and unrelated artwork intact',()=>{
    for(const mutate of [
        h=>h.scope.playerBufferState.openingClick={},h=>h.scope.location.pathname='/next',
        h=>h.owner.core.worker={},h=>h.scope.playerBufferState.lastUserInputAt=h.click.at,
        h=>h.scope.playerBufferState.userPausedByInput=true,h=>h.scope.playerBufferState.userPauseIntent=true,
        h=>h.scope.isPageHidden=()=>true,h=>h.video.isConnected=false,h=>h.video.paused=true,
        h=>h.video.ended=true,h=>h.video.error={},h=>h.video.seeking=true,h=>h.video.readyState=2,
        h=>h.video.currentTime=0,h=>h.video.currentSrc='',h=>h.video.dataset={tasAdHidden:'1'},
        h=>h.video.closest=()=>null,h=>h.root.querySelector=()=>null,
        h=>h.poster.style.backgroundImage='url("https://other.invalid/jtv_user_pictures/channel_offline_image.png")',
        h=>h.poster.style.backgroundImage=h.poster.style.backgroundImage.replace('channel_offline_image','profile_image'),
        h=>h.poster.style.backgroundImage+=', url("https://other.invalid/other.jpg")',
        h=>h.info.player={},h=>h.info.state.props.content.type='vod',h=>h.owner.getHTMLVideoElement=()=>({}),
        h=>h.owner.getState=()=>'Idle',h=>h.root.querySelector=s=>s.includes('content-overlay-gate')?{}:h.poster,
        h=>h.root.querySelector=s=>s.includes('video-ad-label')?{}:h.poster,
        h=>h.poster.offsetWidth=600,h=>h.poster.offsetHeight=280,
        h=>h.scope.document.elementsFromPoint=()=>[h.video,h.poster],
        h=>h.scope.document.elementsFromPoint=()=>[h.poster],h=>h.scope.document.elementsFromPoint=()=>[h.video]
    ]){
        const h=openingPoster();
        mutate(h);
        assert.equal(h.reveal(),undefined,String(mutate));
        assert.equal(h.listeners.size,0);
        assert.equal(h.style.attached,undefined);
    }
});
test('pre-roll: remove the temporary poster style and listeners when playback changes',()=>{
    for(const reason of ['pause','ended','emptied','error','loadstart','channel','worker','source','click','artwork','detached']){
        const h=openingPoster();
        assert.equal(h.reveal(),true);
        h.emit('timeupdate');
        assert.equal(h.poster.tagged,true);
        if(reason==='channel')h.scope.location.pathname='/other';
        if(reason==='worker')h.owner.core.worker={};
        if(reason==='source')h.video.currentSrc='blob:new';
        if(reason==='click')h.scope.playerBufferState.openingClick={};
        if(reason==='artwork')h.poster.style.backgroundImage='none';
        if(reason==='detached')h.root.contains=()=>false;
        if(reason==='pause')h.scope.playerBufferState.userPausedByInput=true;
        h.emit(h.listeners.has(reason)?reason:'timeupdate');
        assert.equal(h.style.removed,true,reason);
        assert.equal(h.poster.tagged,false);
        assert.equal(h.listeners.size,0);
    }
});

test('pre-roll: preserve the visible video across short automatic pauses, never across a user pause',()=>{
    for(const mode of ['manual','brief','stopped','new channel']){
        const h=openingPoster();
        let timer;
        h.scope.setTimeout=fn=>{timer=fn;return 5;};
        assert.equal(h.reveal(),true);
        h.video.paused=false;
        h.emit('pause'); // A queued pause delivered after the switch to HD has already resumed.
        assert.equal(h.poster.tagged,true);
        assert.equal(timer,undefined);
        h.video.paused=true;
        if(mode==='manual')h.scope.playerBufferState.lastUserInputAt=h.click.at+50;
        h.emit('pause');
        if(mode==='manual'){
            assert.equal(h.style.removed,true);
            assert.equal(timer,undefined);
            continue;
        }
        assert.equal(h.poster.tagged,true);
        h.video.paused=mode==='stopped';
        if(mode==='new channel')h.scope.location.pathname='/other';
        timer();
        assert.equal(h.poster.tagged,mode==='brief');
        if(mode==='brief')h.emit('ended');
        assert.equal(h.listeners.size,0);
    }
});
function openingRefill(opening){
    const h=openingPoster(),{scope,owner,click,video,emit}=h,worker=owner.core.worker;
    const calls=[];
    const monitor={video,paused:true,play:()=>{calls.push('sink');}};
    owner.core.mediaSinkManager={sink:{video,playbackMonitor:monitor}};
    owner.play=()=>{calls.push('player');};
    scope.document.querySelector=()=>null;
    let timer;
    scope.setTimeout=fn=>{timer=fn;return 8;};
    scope.clearTimeout=()=>{timer=null;};
    scope.advance(30000);
    if(opening)scope.observeOpeningVideo(worker,{channel:'test',started:click.at+50,selected:click.at+50+opening.delay,...opening});
    else scope.watchOpeningRefill(video,owner,click,worker);
    const wait=()=>{
        video.readyState=2;
        video.currentTime=1.959;
        emit('waiting');
    };
    const pause=()=>{
        scope.advance(4);
        owner.getState=()=>'Ended';
        video.currentTime=1.962;
        video.paused=true;
        scope.playerBufferState.userPauseIntent=true;
        emit('pause');
    };
    const refill=()=>{
        scope.advance(900);
        video.readyState=4;
        emit('canplay');
    };
    return {...h,monitor,calls,wait,pause,refill,timeout:()=>timer?.()};
}
test('pre-roll: an initial waiting at zero must not disarm a verified refill after a short empty opening',()=>{
    for(const initial of ['Ended','Buffering','seeking'])
    for(const delay of [3244,6999,7000,16000])for(const mode of ['empty','immediate','manual','archive','other video']){
        const h=openingRefill({delay,waited:mode!=='immediate',delayed:mode==='archive'});
        h.owner.getState=()=>initial==='seeking'?'Playing':initial;
        Object.assign(h.video,{currentTime:delay===3244?0:.033,paused:false,readyState:1,seeking:initial==='seeking'});
        h.emit('waiting');
        h.video.seeking=false;
        h.emit('canplay');
        h.owner.getState=()=>'Playing';
        h.wait();
        h.pause();
        assert.deepEqual(h.calls,[]);
        if(mode==='manual')h.scope.playerBufferState.lastUserInputAt=h.scope.Date.now();
        if(mode==='other video')h.video.currentSrc='blob:new';
        h.refill();
        assert.deepEqual(h.calls,mode==='empty'||(mode==='immediate'&&delay>=7000)?['player','sink']:[],mode+' '+delay);
    }
});

test('pre-roll: recover once when IVS ends the playing live at an empty buffer then refills',()=>{
    const h=openingRefill();
    h.emit('canplay');
    h.wait();
    h.pause();
    assert.deepEqual(h.calls,[]);
    h.refill();
    h.refill();
    assert.deepEqual(h.calls,['player','sink']);
    assert.equal(h.listeners.size,0);
    assert.equal(h.video.currentTime,1.962);
    for(const change of [
        h=>h.owner.core.worker={},h=>h.video.currentSrc='blob:new',h=>h.monitor.video={},
        h=>h.owner.core.mediaSinkManager.sink.playbackMonitor={}
    ]){
        const swap=openingRefill();
        swap.wait();
        swap.pause();
        swap.owner.play=()=>{change(swap);};
        swap.refill();
        assert.deepEqual(swap.calls,[]);
    }
});
test('pre-roll: a refill cannot restart a viewer pause, a different player, a replay or a gated channel',()=>{
    for(const mutate of [
        h=>h.scope.playerBufferState.lastUserInputAt=h.scope.Date.now(),
        h=>h.scope.playerBufferState.userPausedByInput=true,h=>h.scope.location.pathname='/new',
        h=>h.scope.playerBufferState.openingClick=null,h=>h.click.liveSources=new WeakSet(),
        h=>h.scope.document.pictureInPictureElement=h.video,h=>h.scope.isPageHidden=()=>true,
        h=>h.scope.document.querySelector=s=>s.includes('content-overlay-gate')?{}:null,
        h=>h.scope.document.querySelector=s=>s.includes('video-ad-label')?{}:null,
        h=>h.info.state.props.content.type='vod',h=>h.info.player={},h=>h.owner.core.worker={},
        h=>h.owner.getHTMLVideoElement=()=>({}),h=>h.monitor.video={},h=>h.monitor.paused=false,
        h=>h.video.currentSrc='blob:new',h=>h.video.currentTime=6,h=>h.video.paused=false,
        h=>h.video.error={},h=>h.video.ended=true,h=>h.video.seeking=true,h=>h.video.isConnected=false,
        h=>h.owner.getState=()=>'Playing',h=>h.owner.isPaused=()=>false,
        h=>h.video.dataset={tasAdHidden:'1'},h=>h.scope.advance(5000),h=>h.click.refilled=true,
        h=>h.emit('emptied'),h=>h.emit('pause'),h=>h.timeout()
    ]){
        const h=openingRefill();
        h.wait();
        h.pause();
        mutate(h);
        h.refill();
        assert.deepEqual(h.calls,[],String(mutate));
        assert.equal(h.listeners.size,0);
    }
    for(const mode of ['no waiting','late pause','no pause','no refill']){
        const h=openingRefill();
        if(mode!=='no waiting')h.wait();
        if(mode==='late pause')h.scope.advance(300);
        if(mode!=='no pause')h.pause();
        if(mode==='no refill')h.timeout();else h.refill();
        assert.deepEqual(h.calls,[],mode);
        assert.equal(h.listeners.size,0);
    }
});

test('pre-roll: worker MediaSource handles have stable identity even without currentSrc',()=>{
    for(const key of ['MediaSourceHandle','MediaSource']){
        const h=openingPoster();
        h.scope[key]=class {};
        h.video.currentSrc='';
        h.video.srcObject=new h.scope[key]();
        assert.equal(h.reveal(),true);
        h.emit('timeupdate');
        assert.equal(h.poster.tagged,true);
        h.video.srcObject=new h.scope[key]();
        h.emit('timeupdate');
        assert.equal(h.style.removed,true);
    }
    for(const replacement of [false,true]){
        const h=openingRefill();
        h.scope.MediaSourceHandle=class {};
        h.video.currentSrc='';
        h.video.srcObject=new h.scope.MediaSourceHandle();
        h.wait();
        h.pause();
        if(replacement)h.video.srcObject=new h.scope.MediaSourceHandle();
        h.refill();
        assert.deepEqual(h.calls,replacement?[]:['player','sink']);
    }
    const h=openingPoster();
    h.video.srcObject={getTracks:()=>[]};
    assert.equal(h.reveal(),undefined);
});
test('pre-roll: a late player can recover after a warning and report the first sustained picture',()=>{
    const {scope}=engine();
    const logs=[],timers=new Map(),worker={};
    let frame;
    const video={isConnected:true,clientWidth:960,readyState:1,requestVideoFrameCallback:f=>{frame=f;return 3;}};
    scope.getPlayerAndState=()=>({player:{core:{worker},getHTMLVideoElement:()=>video}});
    scope.location.pathname='/test';
    scope.performance={timeOrigin:scope.Date.now()};
    scope.playerBufferState={openingClick:{path:'/test',at:scope.Date.now()}};
    scope.isPageHidden=()=>false;
    scope.setTimeout=(f,ms)=>{timers.set(f,ms);return f;};
    scope.clearTimeout=f=>timers.delete(f);
    scope.vaftLog=(line,level)=>logs.push([line,level]);
    scope.advance(1100);
    scope.observeOpeningVideo(worker,{channel:'test',started:scope.Date.now()-200,selected:scope.Date.now()});
    scope.advance(2700);
    for(const [timer,ms] of timers)if(ms===2700)timer();
    assert.match(logs[0][0],/3800 ms après le clic.*1100 ms.*données vidéo insuffisantes/);
    for(let i=0;i<8;i++)frame(0,{height:720,presentationTime:5200+i*100,mediaTime:i*0.1});
    assert.match(logs[1][0],/Démarrage lent.*720p, 5200 ms.*4100 ms/);
    assert.equal(timers.size,0);
});

test('pre-roll: a brand new frame gets one short clock check, without extending the final deadline',()=>{
    for(const mode of ['moving','static','error','pause','replaced','stalled']){
        const {scope}=engine();
        const logs=[],timers=new Map(),worker={},start=scope.Date.now();
        let frame;
        const video={clientWidth:960,isConnected:true,readyState:4,currentTime:1.02,requestVideoFrameCallback:f=>{frame=f;return 3;}};
        const player={core:{worker},getHTMLVideoElement:()=>video};
        scope.getPlayerAndState=()=>({player});
        scope.isPageHidden=()=>false;
        scope.location.pathname='/test';
        scope.performance={timeOrigin:start};
        scope.setTimeout=(f,ms)=>{timers.set(f,ms);return f;};
        scope.clearTimeout=f=>timers.delete(f);
        scope.playerBufferState={openingClick:{path:'/test',at:start}};
        scope.vaftLog=t=>logs.push(t);
        const tick=ms=>{
            const f=[...timers.keys()].find(f=>timers.get(f)===ms);
            assert.ok(f,mode+' '+ms);
            timers.delete(f);scope.advance(ms);f();
        };
        scope.advance(1300);
        scope.observeOpeningVideo(worker,{channel:'test',started:start+1100,selected:start+1300});
        frame(0,{height:1080,presentationTime:3778,mediaTime:1,presentedFrames:61});
        if(mode==='pause')video.paused=true;
        if(mode==='error')video.error={code:3};
        tick(2500);
        if(mode==='pause'||mode==='error'){assert.match(logs[0],/mouvement non confirmé/);continue;}
        assert.deepEqual(logs,[],mode);
        if(mode!=='static')video.currentTime=1.14;
        if(mode==='replaced')player.core.worker={};
        tick(120);
        if(mode==='static'){assert.match(logs[0],/mouvement non confirmé/);continue;}
        assert.deepEqual(logs,[]);
        if(mode==='replaced')continue;
        if(mode==='stalled'){tick(1130);assert.match(logs[0],/mouvement non confirmé/);continue;}
        frame(0,{height:1080,presentationTime:4778,mediaTime:2,presentedFrames:121});
        assert.equal(timers.size,0);
        assert.equal(logs.length,1);
        assert.match(logs[0],/en mouvement.*3778 ms/);
    }
});

test('pre-roll: sparse callbacks get one chance to confirm motion, a real stall still warns',()=>{
    for(const mode of ['moving','stall','empty','static','replaced']){
        const {scope}=engine();
        const logs=[],timers=new Map(),worker={},start=scope.Date.now();
        let frame;
        const video={clientWidth:960,isConnected:true,readyState:4,currentTime:0,requestVideoFrameCallback:f=>{frame=f;return 3;}};
        const player={core:{worker},getHTMLVideoElement:()=>video};
        scope.getPlayerAndState=()=>({player});
        scope.isPageHidden=()=>false;
        scope.location.pathname='/test';
        scope.performance={timeOrigin:start};
        scope.setTimeout=(f,ms)=>{timers.set(f,ms);return f;};
        scope.clearTimeout=f=>timers.delete(f);
        scope.playerBufferState={openingClick:{path:'/test',at:start}};
        scope.vaftLog=t=>logs.push(t);
        const fire=ms=>{
            const fn=[...timers.keys()].find(f=>timers.get(f)===ms);
            assert.ok(fn,mode);
            timers.delete(fn);
            fn();
        };
        scope.advance(2019);
        scope.observeOpeningVideo(worker,{channel:'test',started:start+1990,selected:start+1994});
        frame(0,{height:1080,presentationTime:3052,mediaTime:0.117,presentedFrames:6});
        frame(0,{height:1080,presentationTime:3585,mediaTime:0.650,presentedFrames:38});
        scope.advance(2500);
        video.currentTime=mode==='static'?0.650:1.55;
        if(mode==='empty')video.readyState=2;
        fire(2500);
        if(mode==='empty'||mode==='static'){
            assert.match(logs[0],/mouvement non confirmé/);
            continue;
        }
        assert.deepEqual(logs,[]);
        if(mode==='moving'){
            frame(0,{height:1080,presentationTime:4634,mediaTime:1.700,presentedFrames:101});
            assert.equal(timers.size,0);
            assert.equal(logs.length,1);
            assert.match(logs[0],/en mouvement.*3052 ms/);
        }else{
            if(mode==='replaced')player.core.worker={};
            scope.advance(1250);
            fire(1250);
            assert.equal(logs.length,mode==='stall'?1:0);
            assert.equal(timers.size,1);
        }
    }
});

test('pre-roll: compositor submissions do not establish playback when Edge drops the frames',()=>{
    for(const mode of ['drops','one','reset','clear','unavailable','throws']){
        const {scope}=engine();
        const logs=[],timers=new Set(),worker={};
        let frame,counts;
        const video={clientWidth:960,isConnected:true,readyState:4,currentTime:0,
            requestVideoFrameCallback:f=>{frame=f;return 3;},
            getVideoPlaybackQuality:()=>{if(mode==='throws')throw Error('unsupported');return counts;}};
        if(mode==='unavailable')delete video.getVideoPlaybackQuality;
        const player={core:{worker},getHTMLVideoElement:()=>video};
        scope.getPlayerAndState=()=>({player});
        scope.isPageHidden=()=>false;
        scope.location.pathname='/test';
        scope.performance={timeOrigin:1000};
        scope.setTimeout=f=>{timers.add(f);return f;};
        scope.clearTimeout=f=>timers.delete(f);
        scope.playerBufferState={openingClick:{path:'/test',at:1000}};
        scope.vaftLog=t=>logs.push(t);
        scope.observeOpeningVideo(worker,{channel:'test',started:2000,selected:2200});
        const emit=(t,media,frames,total,lost)=>{
            counts={totalVideoFrames:total,droppedVideoFrames:lost};
            video.currentTime=media;
            frame(0,{height:1080,presentationTime:t,mediaTime:media,presentedFrames:frames});
        };
        // Same video clock and compositor progress, different display counters.
        emit(2264,.500,31,35,29);
        const lost=mode==='drops'?89:mode==='one'?88:29;
        emit(3282,1.517,92,mode==='reset'?2:95,mode==='reset'?0:lost);
        if(['drops','one','reset'].includes(mode)){
            assert.deepEqual(logs,[],mode);
            emit(4270,2.500,151,mode==='reset'?61:154,mode==='reset'?0:lost);
            assert.match(logs[0],/en mouvement.*3282 ms/,mode);
            if(mode==='drops')assert.match(logs[0],/60 images perdues/,mode);
        }else assert.match(logs[0],/en mouvement.*2264 ms/,mode);
        assert.equal(logs.length,1,mode);
        assert.equal(timers.size,0,mode);
    }
});

test('pre-roll: frequent callbacks cannot confirm a frozen or replaced video',()=>{
    for (const swap of [false,true]) {
        const {scope}=engine();
        const logs=[],timers=new Set(),worker={};
        let frame,total=0,dropped=0;
        const video={clientWidth:960,isConnected:true,readyState:4,currentTime:0,currentSrc:'blob:one',
            requestVideoFrameCallback:f=>{frame=f;return 3;},
            getVideoPlaybackQuality:()=>({totalVideoFrames:total,droppedVideoFrames:dropped})};
        const owner={core:{worker},getHTMLVideoElement:()=>video};
        scope.getPlayerAndState=()=>({player:owner});
        scope.isPageHidden=()=>false;
        scope.location.pathname='/test';
        scope.performance={timeOrigin:1000};
        scope.setTimeout=f=>{timers.add(f);return f;};
        scope.clearTimeout=f=>timers.delete(f);
        scope.playerBufferState={openingClick:{path:'/test',at:1000}};
        scope.vaftLog=t=>logs.push(t);
        scope.observeOpeningVideo(worker,{channel:'test',started:2000,selected:2200});
        for(let i=0;i<=18;i++){
            if(i===5 && swap)video.currentSrc='blob:two';
            total+=6;
            if(!swap&&i>0&&i<=10)dropped+=6;
            frame(0,{height:1080,presentationTime:2000+i*100,mediaTime:i/10,presentedFrames:total});
            if(i<(swap?12:18))assert.deepEqual(logs,[],i);
            if(logs.length)break;
        }
        assert.match(logs[0],swap?/en mouvement.*2500 ms/:/en mouvement.*3100 ms/);
        assert.equal(timers.size,0);
    }
});

test('AVC opening: re-seek once only when the clock advances over buffered video but the total frame count stops',()=>{
    for (const mode of ['freeze','normal','drops','missing','throws','zero','reset','slow','clock','thin','outside',
        'input','paused','user','new','route','old','hidden','source','worker','replaced','preview','archive','not-avc',
        'VOD','time','seek','error','unseekable','low','expired','detached','ended','ad','reload','late','twice',
        'intent','missing-owner','future','third','fourth','pause-later','new-later','input-later','drift',
        'reset-later','vod-later','archive-later','disconnected-later','buffer-later','slow-later','one-frame',
        'clock-back','late-gesture','visibility-later','lag-first','handle','swap-handle','stream-object',
        'late-source','expired-source','future-source','archive-source','wrong-source']) {
        const {scope}=engine();
        const q=[],actions=[],worker={};
        const now=scope.Date.now();
        let pos=.05,total=12,lost=0;
        const video={currentSrc:'blob:one',isConnected:true,readyState:4,videoWidth:1920,clientWidth:960,
            get currentTime(){return pos;},set currentTime(x){actions.push(x);},
            getVideoPlaybackQuality(){if(mode==='throws')throw Error('not supported');return {totalVideoFrames:total,droppedVideoFrames:lost};},
            buffered:{length:1,start:()=>0,end:()=>3.2},seekable:{length:1,start:()=>0,end:()=>10}};
        const click={path:'/test',at:now-1800,avcReload:9,liveSources:new WeakSet([worker])};
        const state=scope.playerBufferState={openingClick:click,reloadId:9,lastUserInputAt:now-2500};
        const player={core:{worker},getHTMLVideoElement:()=>video};
        const content={type:'live'};
        scope.getPlayerAndState=()=>({player,state:{props:{content}}});
        scope.location.pathname='/test';
        scope.isPageHidden=()=>mode==='hidden';
        scope.setTimeout=(f,ms)=>{q.push([f,ms]);return f;};
        if(mode==='missing')delete video.getVideoPlaybackQuality;
        if(mode==='zero')total=0;
        if(mode==='archive')click.liveSources=new WeakSet();
        if(mode==='not-avc')delete click.avcReload;
        if(mode==='VOD')content.type='video';
        if(mode==='old')click.at=now-12000;
        if(['handle','swap-handle','stream-object'].includes(mode)){
            scope.MediaSourceHandle=class {};
            video.currentSrc='';
            video.srcObject=mode==='stream-object'?{}:new scope.MediaSourceHandle();
        }
        if(mode.endsWith('-source')){
            click.at=now-31000;
            state.lastUserInputAt=click.at-500;
            delete click.liveSources;
            scope.observeOpeningVideo(mode==='wrong-source'?{}:worker,{channel:'test',started:click.at+600,
                selected:now+(mode==='expired-source'?-5000:mode==='future-source'?200:-450),delayed:mode==='archive-source'});
        }
        if(mode==='future')click.at=now+1000;
        if(mode==='missing-owner')scope.getPlayerAndState=()=>{throw Error('player gone');};
        if(mode==='time')pos=3;
        if(mode==='preview')player.getHTMLVideoElement=()=>({});
        const events={};
        scope.document={addEventListener:(name,fn)=>{events[name]=fn;}};
        scope.trackUserInput();
        events.playing({target:video});
        if(mode==='twice')events.playing({target:video});
        let steps=0;
        while(q.length){
            const [fn,ms]=q.shift();
            assert.ok(++steps<=4,mode);
            assert.equal(ms,[440,360,360,300][steps-1],mode);
            scope.advance(ms);
            pos=[.31,.67,1.03,1.33][steps-1];
            if(mode==='lag-first'&&steps===1)scope.advance(850);
            if(mode==='clock-back'&&steps===1)scope.advance(-1000);
            if(steps>1&&mode==='normal')total+=20;
            if(steps>1&&mode==='drops'){lost+=20;total+=20;}
            if(steps>1&&mode==='one-frame')total++;
            if(['third','fourth','drift','lag-first','clock-back'].includes(mode)||mode.endsWith('-later')||mode==='late-gesture'){
                if(steps===2||steps===3&&mode!=='third')total+=12;
                if(steps===4){
                    if(mode==='pause-later')video.paused=true;
                    if(mode==='new-later')state.openingClick={...click};
                    if(mode==='input-later')state.lastUserInputAt=scope.Date.now();
                    if(mode==='drift')scope.advance(100);
                    if(mode==='reset-later')total=1;
                    if(mode==='vod-later')content.type='video';
                    if(mode==='archive-later')click.liveSources=new WeakSet();
                    if(mode==='disconnected-later')video.isConnected=false;
                    if(mode==='buffer-later')video.buffered.end=()=>1.54;
                    if(mode==='slow-later')pos=1.09;
                    if(mode==='late-gesture')state.userPauseIntent=true;
                    if(mode==='visibility-later')scope.isPageHidden=()=>true;
                }
            }
            if(steps===2){
                if(mode==='reset')total=3;
                if(mode==='clock')pos=.31;
                if(mode==='slow')pos=.39;
                if(mode==='thin')video.buffered.end=()=>.86;
                if(mode==='outside')video.buffered.start=()=>.9;
                if(mode==='input')state.lastUserInputAt=now;
                if(mode==='paused')video.paused=true;
                if(mode==='user')state.userPausedByInput=true;
                if(mode==='intent')state.userPauseIntent=true;
                if(mode==='new')state.openingClick={...click};
                if(mode==='route')scope.location.pathname='/other';
                if(mode==='source')video.currentSrc='blob:two';
                if(mode==='swap-handle')video.srcObject=new scope.MediaSourceHandle();
                if(mode==='worker')player.core.worker={};
                if(mode==='replaced')player.getHTMLVideoElement=()=>({});
                if(mode==='seek')video.seeking=true;
                if(mode==='error')video.error={code:2};
                if(mode==='unseekable')video.seekable.length=0;
                if(mode==='low')video.readyState=2;
                if(mode==='expired')scope.advance(6000);
                if(mode==='detached')video.isConnected=false;
                if(mode==='ended')video.ended=true;
                if(mode==='ad')video.dataset={tasAdHidden:'1'};
                if(mode==='reload')state.reloadId++;
                if(mode==='late')pos=1.98;
            }
            fn();
        }
        const expected={freeze:[.67],twice:[.67],third:[1.03],fourth:[1.33],handle:[.67],'late-source':[.67]};
        assert.deepEqual(actions,expected[mode]||[],mode);
        if(['normal','drops','one-frame'].includes(mode))assert.equal(steps,4,mode);
    }
});

test('pre-roll: check player size at the ends of the sample without forcing layout every frame',()=>{
    for (const mini of [false,true]) {
        const {scope}=engine();
        const worker={},logs=[];
        let frame,reads=0,width=960;
        const video={get clientWidth(){reads++;return width;},isConnected:true,
            requestVideoFrameCallback:f=>{frame=f;return 3;}};
        const owner={core:{worker},getHTMLVideoElement:()=>video};
        scope.getPlayerAndState=()=>({player:owner});
        scope.location.pathname='/test';
        scope.performance={timeOrigin:1000};
        scope.isPageHidden=()=>false;
        scope.setTimeout=()=>1;
        scope.clearTimeout=()=>{};
        scope.playerBufferState={openingClick:{path:'/test',at:1000}};
        scope.vaftLog=t=>logs.push(t);
        scope.observeOpeningVideo(worker,{channel:'test',started:2000,selected:2200});
        for(let i=0;i<40;i++){
            if(mini&&i===38)width=120;
            frame(0,{height:1080,presentationTime:2000+i*1000/60,mediaTime:i/60,presentedFrames:i+1});
        }
        assert.equal(logs.length,Number(!mini));
        assert.equal(reads,2);
    }
});

test('pre-roll: the timing log requires motion of the current player after a matching click',()=>{
    for (const change of ['playing','still','pause','worker','route','hidden','no-click','replaced','old-click']) {
        const {scope}=engine();
        const logs=[],timers=new Set();
        let frame;
        const worker={};
        const video={clientWidth:960,isConnected:true,requestVideoFrameCallback:f=>{frame=f;return 42;},cancelVideoFrameCallback:()=>{}};
        const player={core:{worker},getHTMLVideoElement:()=>video};
        scope.getPlayerAndState=()=>({player});
        scope.isPageHidden=()=>change==='hidden';
        scope.location.pathname='/test';
        scope.performance={timeOrigin:1000};
        scope.setTimeout=f=>{timers.add(f);return f;};
        scope.clearTimeout=f=>timers.delete(f);
        scope.playerBufferState={openingClick:change==='no-click'?null:{at:change==='old-click'?-25000:1000,path:'/test'}};
        scope.vaftLog=t=>logs.push(t);
        scope.observeOpeningVideo(worker,{channel:'test',started:1800,selected:2200});
        if (change==='worker')player.core.worker={};
        if (change==='route')scope.location.pathname='/other';
        if (change==='pause'){
            video.paused=true;
            scope.playerBufferState.userPausedByInput=true;
            scope.playerBufferState.lastUserInputAt=2400;
        }
        if (change==='replaced')video.isConnected=false;
        frame?.(0,{height:720,presentationTime:900,mediaTime:1});
        frame?.(0,{height:720,presentationTime:1400,mediaTime:2});
        assert.deepEqual(logs,[]);
        for(let i=1;i<=5;i++)frame?.(0,{height:720,presentationTime:1400+i*150,mediaTime:change==='still'?2:2+i*0.15});
        for(const timer of timers)timer();
        if(change==='playing')assert.match(logs[0],/720p, 1400 ms après le clic \(flux trouvé à 1200 ms\)/);
        else if(['no-click','old-click'].includes(change))assert.match(logs[0],/600 ms après détection de la pub/);
        else if(change==='still')assert.match(logs[0],/mouvement non confirmé/);
        else assert.deepEqual(logs,[],change);
    }
});

test('pre-roll: a slow page 360p cannot hold up autoplay when HD is unavailable', async () => {
    const {scope,lane,small,ad,reads,poll}=fastOpening();
    let finish;
    const pending=scope.processPlaylist(media,ad,async url=>{
        reads.push(url);
        if(url===small)return new Promise(r=>{finish=r;});
        return new Response(url==='autoplay'?playlist(100):ad);
    });
    await new Promise(setImmediate);
    assert.ok(!reads.includes('autoplay'));
    await poll(200);
    assert.equal(lane.backup?.playerType,'autoplay');
    assert.match(await pending,/102\.ts/);
    finish(new Response(playlist(200)));
    await new Promise(setImmediate);
    assert.equal(lane.top,102);
    assert.equal(reads.filter(r=>r==='autoplay').length,1);
});

test('pre-roll: do not wait on a stalled autoplay session for a compatible 720p', async () => {
    const {scope,stream,lane,small,ad,timers}=fastOpening();
    const open=scope.openBackupSession;
    scope.openBackupSession=async (info,type)=>{
        if(type==='autoplay')return new Promise(()=>{});
        const master=await open(info,type);
        return info.BackupEncodingsM3U8Cache[type]=master.replace('1920x1080','1280x720');
    };
    const pending=scope.processPlaylist(media,ad,async url=>new Response(url===small?ad:playlist(100)));
    await new Promise(setImmediate);
    assert.equal(lane.backup?.resolution,'1280x720');
    assert.match(await pending,/102\.ts/);
    assert.equal(stream.ActiveBackupPlayerType,'mobile_feed');
    assert.ok(![...timers.values()].some(t=>[200,300,1500].includes(t)));
});

test('pre-roll: an aligned dated second answer wins while the first is stalled', async () => {
    const {scope,lane,poll}=fastOpening();
    scope.PreferLowQualityBackup=false;
    const ad=sessionList(100,20,4).replaceAll(',live\n',',Amazon|fixture\n').replaceAll('/live-','/ad-')+adTag;
    let finish;
    const pending=scope.processPlaylist(media,ad,async url=>url==='mobile_feed'?
        new Promise(r=>{finish=r;}):new Response(sessionList(800,20,4)));
    await new Promise(setImmediate);
    await poll(300);
    assert.equal(lane.backup?.playerType,'site');
    assert.match(await pending,/live-23\.ts/);
    finish(new Response(ad));
    await new Promise(setImmediate);
    assert.equal(lane.backup.playerType,'site');
});

test('pre-roll: a managed mobile answer past 1.5 s still wins against stalled alternatives',async()=>{
    const {scope,ad,lane,poll,opens}=fastOpening();
    scope.PreferLowQualityBackup=false;
    scope.MobileManager=true;
    const open=scope.openBackupSession;
    let finish;
    scope.openBackupSession=async(info,type)=>{
        if(type!=='mobile_feed')return new Promise(()=>{});
        await new Promise(r=>{finish=r;});
        return open(info,type);
    };
    let text;
    scope.processPlaylist(media,ad,async()=>new Response(playlist(100))).then(t=>{text=t;});
    await new Promise(setImmediate);
    await poll(300);
    await poll(1500);
    finish();
    await new Promise(setImmediate);
    assert.equal(lane.backup?.playerType,'mobile_feed');
    assert.deepEqual(opens,['mobile_feed']);
    assert.match(text,/102\.ts/);
});

test('pre-roll: timed-out masters release both slots and cannot claim a later first picture', async () => {
    const {scope,ad,lane,poll,opens,small}=fastOpening();
    scope.PreferLowQualityBackup=false;
    const open=scope.openBackupSession;
    let finish;
    scope.openBackupSession=async (info,type)=>{
        if(type==='mobile_feed')await new Promise(r=>{finish=r;});
        if(type==='site')return new Promise(()=>{});
        return open(info,type);
    };
    const pending=scope.processPlaylist(media,ad,async url=>new Response(url===small?ad:playlist(100)));
    await new Promise(setImmediate);
    await poll(300);
    await poll(1500);
    assert.equal(lane.backup?.playerType,'popout');
    assert.match(await pending,/102\.ts/);
    finish();
    await new Promise(setImmediate);
    assert.equal(lane.backup.playerType,'popout');
    assert.deepEqual(opens,['popout','mobile_feed']);
});

test('pre-roll: first returning segment after an entirely ad-only window has no blank prefix', async () => {
    const {scope,lane}=fastOpening();
    const ads=sessionList(100,20,4).replaceAll(',live\n',',Amazon|fixture\n').replaceAll('/live-','/ad-')+adTag;
    const fetch=async ()=>new Response(ads);
    await scope.processPlaylist(media,ads,fetch);
    assert.equal(lane.servedTo,null);
    const mixed=ads.replace(adTag,'')+'#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-LIVE-SEQUENCE:24\n'+
        sessionList(104,24,1).split('\n').slice(2).join('\n')+adTag;
    let first;
    scope.processPlaylist(media,mixed,fetch).then(text=>{first=text;});
    await new Promise(setImmediate);
    assert.ok(first,'the first live segment must be served without waiting for a timer');
    assert.match(first,/live-24\.ts/);
    assert.doesNotMatch(first,/ad-/);
    assert.equal(lane.servedFrom,lane.servedTo);
});

for (const low of ['page-360','autoplay'])
test('pre-roll: '+low+' starts before slow HD and upgrades without reloading or a second opening read', async () => {
    const {scope,stream,lane,small,ad,opens,reads,poll}=fastOpening();
    let mobile,hd=false;
    const opening=scope.processPlaylist(media,ad,async url=>{
        reads.push(url);
        if (url==='mobile_feed' && !hd) return new Promise(r=>{mobile=r;});
        if (url===small && low==='autoplay') return new Response(ad);
        return new Response(playlist(hd?102:100));
    });
    await new Promise(setImmediate);
    assert.equal(lane.backup?.playerType,low);
    assert.match(await opening,/102\.ts/);
    assert.equal(reads.filter(r=>r===small).length,1);
    assert.equal(reads.filter(r=>r==='autoplay').length,low==='autoplay'?1:0);
    assert.equal(opens.filter(t=>t==='mobile_feed').length,1);
    hd=true;
    mobile(new Response(playlist(150)));
    await new Promise(setImmediate);
    assert.equal(lane.backup.playerType,low);
    assert.equal(lane.top,102);
    await poll();await poll();
    assert.equal(lane.backup.playerType,'mobile_feed');
    assert.equal(lane.backup.resolution,'1920x1080');
    assert.equal(stream.IsUsingModifiedM3U8,false);
    assert.ok(!scope.messages.some(m=>m.key==='ReloadPlayer'));
});

test('pre-roll: a slow 360p cannot replace HD or start another session after HD won', async () => {
    const {scope,lane,small,ad,opens}=fastOpening();
    let finish;
    const opening=scope.processPlaylist(media,ad,async url=>url===small?
        new Promise(resolve=>{finish=resolve;}):new Response(playlist(100)));
    assert.match(await opening,/102\.ts/);
    finish(new Response(ad));
    await new Promise(setImmediate);
    assert.deepEqual(opens,['mobile_feed']);
    assert.equal(lane.backup.playerType,'mobile_feed');
});

test('pre-roll: no new low request on manual opt-out, a mid-roll or a different decoder', async () => {
    for (const mode of ['off','midroll','codec']) {
        const {scope,stream,small,ad,reads,lane}=fastOpening();
        if (mode==='off') scope.PreferLowQualityBackup=false;
        if (mode==='codec') stream.Urls[small].Codecs='hev1.1.6.L150.B0';
        const input=mode==='midroll'?ad.replace('CLASS=', 'X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL",CLASS='):ad;
        const out=await scope.processPlaylist(media,input,async url=>{
            reads.push(url);
            return new Response(url==='mobile_feed'?playlist(100):ad);
        });
        assert.ok(!reads.includes(small),mode);
        if(mode!=='codec') assert.deepEqual(reads,['mobile_feed']);
        assert.equal(lane.backup.playerType,'mobile_feed');
        assert.doesNotMatch(out,/ad\.ts/);
    }
});

test('pre-roll: reject a commercial 360p, an ended stream and a late answer from the previous channel', async () => {
    for (const mode of ['ad','ended','retired']) {
        const {scope,stream,small,ad,lane}=fastOpening();
        let finish;
        const opening=scope.processPlaylist(media,ad,async url=>{
            if (url===small && mode==='retired') return new Promise(r=>{finish=r;});
            if (url===small && mode==='ended') return new Response(playlist(200)+'#EXT-X-ENDLIST\n');
            return new Response(ad);
        });
        await new Promise(setImmediate);
        if(mode==='retired') {scope.retireStream(stream);finish(new Response(playlist(200)));}
        const out=await opening;
        assert.doesNotMatch(out,/ad\.ts|202\.ts/);
        assert.equal(lane.top,null);
        assert.ok(!scope.messages.some(m=>m.key==='ReloadPlayer'));
    }
});

for (const resolution of ['1920x1080','640x360','284x160'])
test('pre-roll: a slow mobile playlist cannot block a compatible site picture or replace it later at '+resolution, async () => {
    const {scope,stream,lane}=engine();
    stream.Urls[media].Resolution=resolution;
    const timers=new Map(), reads=[], opens=[];
    scope.setTimeout=(fn,ms)=>{timers.set(fn,ms);return fn;};
    scope.clearTimeout=fn=>timers.delete(fn);
    scope.openBackupSession=async (info,type)=>{
        opens.push(type);
        info.BackupSessionStartedAt[type]=scope.Date.now();
        return info.BackupEncodingsM3U8Cache[type]='#EXTM3U\n'+variant(resolution,60,type);
    };
    let late;
    const ad='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n'+adTag+commercial;
    const pending=scope.processPlaylist(media,ad,async url=>{
        reads.push(url);
        if (url==='mobile_feed') return new Promise(r=>{late=r;});
        return new Response(playlist(100).replaceAll('invalid/','invalid/site-'));
    });
    await new Promise(setImmediate);
    assert.deepEqual(reads,['mobile_feed']);
    const second=[...timers].find(([,ms])=>ms===300)?.[0];
    assert.ok(second);
    timers.delete(second);
    scope.advance(300);
    second();
    await new Promise(setImmediate);
    assert.equal(lane.backup?.playerType,'site');
    assert.match(await pending,/site-102\.ts/);
    late(new Response(playlist(190)));
    await new Promise(setImmediate);
    assert.deepEqual(reads,['mobile_feed','site']);
    assert.deepEqual(opens,reads);
    assert.equal(lane.backup.playerType,'site');
    assert.equal(lane.top,102);
    assert.equal(stream.TableBackupNumbers,3);
    assert.deepEqual([...timers.values()],[1000]);
});

test('pre-roll: never accept a second source carrying an ad or lower the requested quality in a race', async () => {
    for (const mode of ['ad','low','retired','fast']) {
        const {scope,stream,lane}=engine();
        scope.BackupPlayerTypes=['mobile_feed','site'];
        const reads=[],opens=[],timers=new Map();
        scope.setTimeout=(fn,ms)=>{timers.set(fn,ms);return fn;};
        scope.clearTimeout=fn=>timers.delete(fn);
        scope.openBackupSession=async (info,type)=>{
            opens.push(type);
            info.BackupSessionStartedAt[type]=scope.Date.now();
            const res=type==='site' && mode==='low'?'640x360':'1920x1080';
            return info.BackupEncodingsM3U8Cache[type]='#EXTM3U\n'+variant(res,60,type);
        };
        let release, result;
        const ad='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n'+adTag+commercial;
        const pending=scope.processPlaylist(media,ad,async url=>{
            reads.push(url);
            if (url==='site') return new Response(ad);
            if (mode==='fast') return new Response(playlist(100));
            return new Promise(r=>{release=r;});
        }).then(x=>{result=x;});
        await new Promise(setImmediate);
        if (mode!=='fast') {
            const second=[...timers].find(([,ms])=>ms===300)?.[0];
            assert.ok(second);
            if (mode==='retired') scope.retireStream(stream);
            timers.delete(second);
            second();
            await new Promise(setImmediate);
            if (mode!=='retired') assert.equal(result,undefined);
            release(new Response(playlist(100)));
            await new Promise(setImmediate);
        }
        await pending;
        assert.deepEqual(opens,['retired','fast'].includes(mode)?['mobile_feed']:['mobile_feed','site']);
        assert.deepEqual(reads,mode==='ad'?['mobile_feed','site']:['mobile_feed']);
        assert.doesNotMatch(result,/ad\.ts/);
        if(mode==='retired') assert.equal(lane.top,null);
        else assert.match(result,/102\.ts/);
        assert.ok(![...timers.values()].includes(300));
    }
});

test('pre-roll: a third source can play while a slow first source is pending, with at most two reads', async () => {
    const {scope,stream,lane}=engine();
    const timers=new Map(),reads=[],opens=[];
    scope.setTimeout=(fn,ms)=>{timers.set(fn,ms);return fn;};
    scope.clearTimeout=fn=>timers.delete(fn);
    scope.openBackupSession=async (info,type)=>{
        opens.push(type);
        info.BackupSessionStartedAt[type]=scope.Date.now();
        return info.BackupEncodingsM3U8Cache[type]='#EXTM3U\n'+variant('1920x1080',60,type);
    };
    const ad='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n'+adTag+commercial;
    let late, inFlight=0, peak=0, result;
    const pending=scope.processPlaylist(media,ad,async url=>{
        reads.push(url);
        peak=Math.max(peak,++inFlight);
        try {
            if(url==='mobile_feed') await new Promise(resolve=>{late=resolve;});
            if(url==='site') return new Response(ad);
            return new Response(playlist(url==='popout'?100:200));
        } finally { inFlight--; }
    }).then(text=>{result=text;});
    await new Promise(setImmediate);
    assert.deepEqual(reads,['mobile_feed']);
    const second=[...timers].find(([,ms])=>ms===300)?.[0];
    assert.ok(second);
    timers.delete(second);
    scope.advance(300);
    second();
    await new Promise(setImmediate);
    assert.equal(lane.backup?.playerType,'popout');
    assert.match(result,/102\.ts/);
    assert.doesNotMatch(result,/ad\.ts/);
    assert.equal(peak,2);
    late();
    await pending;
    await new Promise(setImmediate);
    assert.deepEqual(reads,['mobile_feed','site','popout']);
    assert.deepEqual(opens,reads);
    assert.equal(lane.top,102);
    assert.equal(lane.backup.playerType,'popout');
    assert.deepEqual([...timers.values()],[1000]);
});

test('pre-roll: a dated first source is ready before a later unresponsive probe', async () => {
    const {scope,stream,lane}=engine();
    const timers=new Map(),reads=[];
    scope.setTimeout=(fn,ms)=>{timers.set(fn,ms);return fn;};
    scope.clearTimeout=fn=>timers.delete(fn);
    scope.openBackupSession=async (info,type)=>{
        info.BackupSessionStartedAt[type]=scope.Date.now();
        return info.BackupEncodingsM3U8Cache[type]='#EXTM3U\n'+variant('1920x1080',60,type);
    };
    const ad=sessionList(100,20,2).replaceAll(',live\n',',Amazon|fixture\n').replaceAll('/live-','/ad-')+adTag;
    let mobile, popout, result;
    const pending=scope.processPlaylist(media,ad,async url=>{
        reads.push(url);
        if(url==='mobile_feed') return new Promise(r=>{mobile=r;});
        if(url==='site') return new Response(ad);
        return new Promise(r=>{popout=r;});
    }).then(text=>{result=text;});
    await new Promise(setImmediate);
    const second=[...timers].find(([,ms])=>ms===300)?.[0];
    assert.ok(second);
    timers.delete(second);
    scope.advance(300);
    second();
    await new Promise(setImmediate);
    assert.deepEqual(reads,['mobile_feed','site','popout']);
    scope.advance(40);
    mobile(new Response(sessionList(800,18,5)));
    await new Promise(setImmediate);
    assert.equal(lane.backup?.playerType,'mobile_feed');
    assert.match(result,/live-21\.ts/);
    assert.doesNotMatch(result,/ad-20\.ts/);
    popout(new Response(playlist(400)));
    await pending;
    await new Promise(setImmediate);
    assert.equal(lane.backup.playerType,'mobile_feed');
    assert.equal(stream.TableBackupNumbers,2);
    assert.deepEqual([...timers.values()],[1000]);
});

test('pre-roll: rejected and missing masters cost one opening per type per round', async () => {
    const {scope,stream,lane}=engine();
    const calls=[];
    scope.setTimeout=()=>{};
    scope.openBackupSession=async (info,type)=>{
        calls.push(type);
        if(type==='site') return null;
        if(type!=='autoplay') throw Error('network');
        info.BackupSessionStartedAt[type]=scope.Date.now();
        return info.BackupEncodingsM3U8Cache[type]='#EXTM3U\n'+variant('640x360',30,type);
    };
    const ad='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n'+adTag+commercial;
    const text=await scope.processPlaylist(media,ad,async ()=>new Response(playlist(100)));
    assert.match(text,/102\.ts/);
    assert.deepEqual(calls,[...scope.BackupPlayerTypes,'autoplay']);
    assert.equal(lane.backup.playerType,'autoplay');
    assert.equal(stream.TableBackupNumbers,3);
});

test('pre-roll: the first mobile master offering only 720p does not displace a pending 1080p site', async () => {
    const {scope,stream,lane}=engine();
    const timers=new Map(),reads=[];
    scope.setTimeout=(fn,ms)=>{timers.set(fn,ms);return fn;};
    scope.clearTimeout=fn=>timers.delete(fn);
    let mobile,site;
    scope.openBackupSession=async (info,type)=>{
        if(type==='mobile_feed') await new Promise(resolve=>{mobile=resolve;});
        info.BackupSessionStartedAt[type]=scope.Date.now();
        return info.BackupEncodingsM3U8Cache[type]='#EXTM3U\n'+variant(type==='mobile_feed'?'1280x720':'1920x1080',60,type);
    };
    const ad='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n'+adTag+commercial;
    const pending=scope.processPlaylist(media,ad,async url=>{
        reads.push(url);
        if(url==='site') await new Promise(resolve=>{site=resolve;});
        return new Response(playlist(100));
    });
    await new Promise(setImmediate);
    const timer=[...timers].find(([,ms])=>ms===300)?.[0];
    assert.ok(timer);
    timers.delete(timer);
    scope.advance(300);
    timer();
    await new Promise(setImmediate);
    scope.advance(40);
    mobile();
    await new Promise(setImmediate);
    assert.deepEqual(reads,['site']);
    scope.advance(40);
    site();
    assert.match(await pending,/102\.ts/);
    assert.equal(lane.backup.resolution,'1920x1080');
    assert.equal(stream.ActiveBackupPlayerType,'site');
});

test('pre-roll: discard stale opening ads even when the regular table selects a low fallback', async () => {
    const {scope,lane,ad,reads}=fastOpening();
    scope.PreferLowQualityBackup=false;
    const open=scope.openBackupSession;
    scope.openBackupSession=async (info,type)=>{
        const master=await open(info,type);
        return info.BackupEncodingsM3U8Cache[type]=type==='mobile_feed'?master.replace('1920x1080','640x360'):master;
    };
    let output;
    scope.processPlaylist(media,ad,async url=>{
        reads.push(url);
        return new Response(url==='mobile_feed'?playlist(100):ad);
    }).then(text=>{output=text;});
    await new Promise(setImmediate);
    assert.match(output,/102\.ts/);
    assert.equal(lane.backup?.playerType,'mobile_feed');
    assert.equal(lane.openingReads,null);
    assert.equal(reads.filter(r=>r==='site').length,1);
});

test('pre-roll: a later failure rechecks the other sessions instead of replaying their opening ads', async () => {
    const {scope,stream,lane}=engine();
    const timers=new Map(),reads=[];
    scope.setTimeout=(fn,ms)=>{timers.set(fn,ms);return fn;};
    scope.clearTimeout=fn=>timers.delete(fn);
    let mobile, playing=false;
    scope.openBackupSession=async (info,type)=>{
        if(type==='mobile_feed') await new Promise(resolve=>{mobile=resolve;});
        info.BackupSessionStartedAt[type]=scope.Date.now();
        return info.BackupEncodingsM3U8Cache[type]='#EXTM3U\n'+variant(type==='mobile_feed'?'1280x720':'1920x1080',60,type);
    };
    const ad='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n'+adTag+commercial;
    const pending=scope.processPlaylist(media,ad,async url=>{
        reads.push(url);
        const clean=playing ? url==='popout' : url==='mobile_feed';
        return new Response(clean?playlist(playing?102:100):ad);
    });
    const runTimer=async (delay,elapsed)=>{
        const timer=[...timers].find(([,ms])=>ms===delay)?.[0];
        assert.ok(timer);
        timers.delete(timer);
        scope.advance(elapsed);
        timer();
        await new Promise(setImmediate);
    };
    await new Promise(setImmediate);
    await runTimer(300,300);
    assert.deepEqual(reads,['site','popout','mobile_web','embed']);
    scope.advance(40);
    mobile();
    await new Promise(setImmediate);
    assert.equal(lane.backup?.playerType,'mobile_feed','720p should start before a slow timer');
    assert.match(await pending,/102\.ts/);
    playing=true;
    await runTimer(1000,5000);
    assert.deepEqual(reads.slice(-3),['mobile_feed','site','popout']);
    assert.equal(lane.backup?.playerType,'popout');
    assert.equal(stream.ActiveBackupPlayerType,'popout');
    assert.equal(lane.top,104);
});

test('pre-roll: the extra HD check cannot delay the site coming back at 7 s', async () => {
    const {scope,stream,lane,low}=autoplayFixture();
    const started=scope.Date.now(),calls=[];
    low.openedLow=true;
    low.checkAfter=started+4000;
    const read=async url=>{
        const elapsed=scope.Date.now()-started;
        calls.push([elapsed,url]);
        return new Response(playlist(41)+(url==='site'&&elapsed>=7000?'':commercial));
    };
    for(let i=1;i<=8;i++){
        scope.advance(1000);
        if(i>=2) await scope.tableCheckQuality(stream,lane,low,read);
    }
    assert.deepEqual(calls,[[2000,'mobile_feed'],[4000,'mobile_feed'],[8000,'site']]);
    assert.equal(lane.backup.playerType,'site');
    assert.equal(lane.backup.resolution,'1920x1080');
});

test('pre-roll: forward each ad response once, play the low fallback, then check HD at 2 s without blocking it', async () => {
    const {scope,stream,lane}=engine();
    const timers=new Map(),reads=[];
    scope.setTimeout=(fn,ms)=>{timers.set(fn,ms);return fn;};
    scope.clearTimeout=fn=>timers.delete(fn);
    scope.openBackupSession=async (info,type)=>{
        info.BackupSessionStartedAt[type]=scope.Date.now();
        return info.BackupEncodingsM3U8Cache[type]='#EXTM3U\n'+variant(type==='autoplay'?'640x360':'1920x1080',60,type);
    };
    const ad='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n'+adTag+commercial;
    let release;
    const result=await scope.processPlaylist(media,ad,async url=>{
        reads.push(url);
        if(url==='autoplay') return new Response(playlist(100));
        if(url==='mobile_feed'&&lane.servedTo!==null) return new Promise(r=>{release=r;});
        return new Response(ad);
    });
    assert.match(result,/102\.ts/);
    assert.doesNotMatch(result,/ad\.ts/);
    assert.deepEqual(reads,[...scope.BackupPlayerTypes,'autoplay']);
    const tick=async ()=>{
        const timer=[...timers].find(([,ms])=>ms===1000)?.[0];
        assert.ok(timer);
        timers.delete(timer);
        scope.advance(1000);
        timer();
        await new Promise(setImmediate);
    };
    await tick();
    assert.equal(release,undefined);
    await tick();
    assert.equal(typeof release,'function');
    await tick();
    assert.equal(lane.backup.playerType,'autoplay');
    assert.deepEqual(reads.slice(-4),['autoplay','autoplay','mobile_feed','autoplay']);
    release(new Response(playlist(101)));
    await new Promise(setImmediate);
    assert.equal(lane.backup.playerType,'mobile_feed');
    assert.equal(lane.top,103);
    assert.equal(stream.QualityCheck,false);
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
        const windows = await Promise.all([first, second]);
        assert.equal(timers.size, 0);
        const sent = scope.messages.length;
        deadline();
        assert.equal(scope.messages.length, sent);
        if (mode === 'timeout') {
            for (const window of windows) assert.doesNotMatch(window,/ad\.ts|#EXTINF/);
            const polls = [cold(),cold()];
            assert.deepEqual([...timers.values()],[1000], 'do not let an empty window spin or restart the long deadline');
            const tick = [...timers.keys()][0];
            tick();
            for (const text of await Promise.all(polls)) assert.doesNotMatch(text,/ad\.ts|#EXTINF/);
            assert.equal(timers.size, 0);
            assert.equal(lane.rawServedTo,null);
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

test('returning to a live after another channel starts a fresh visit, never a stale post-ad reload',async()=>{
    for (const step of ['return','same','invalid','late','preview','unavailable']){
        const {scope,stream}=engine();
        const other=master.replace('/test.','/other.'), old=media+'&old', next=media+'&next';
        const full=url=>'#EXTM3U\n'+variant('1920x1080',60,url);
        stream.EncodingsM3U8=full(old);
        scope.StreamInfosByUrl[old]=stream;
        const reads=[];
        let release,late;
        scope.fetch=async input=>{
            reads.push(input);
            if(input===master)return new Response(full(next));
            if(input===other&&step==='late')return new Promise(r=>{release=()=>r(new Response(full(media+'&other')));});
            if(input.startsWith(other))return step==='unavailable'?new Response('',{status:503}):
                new Response(step==='invalid'?'#EXTM3U\n#EXT-X-VERSION:3\n':full(media+'&other'));
            return new Response(playlist(105));
        };
        scope.hookWorkerFetch();
        await scope.fetch(master);
        stream.IsShowingAd=true;
        stream.AdBreakStartedAt=scope.Date.now();
        stream.TableBackupNumbers=3;
        if(step==='late'){
            late=scope.fetch(other);
            await scope.fetch(master);
            release();
            await late;
        }else if(step!=='same')await scope.fetch(step==='preview'?other+'&picture-by-picture':other);
        scope.advance(103000);
        reads.length=0;
        const result=await (await scope.fetch(master)).text();
        if(step==='return'){
            assert.deepEqual(reads,[master],step);
            assert.equal(stream.Retired,true);
            assert.equal(scope.StreamInfosByUrl[old],undefined);
            assert.notEqual(scope.StreamInfos.test,stream);
            assert.equal(scope.StreamInfosByUrl[next],scope.StreamInfos.test);
            assert.equal(scope.StreamInfos.test.IsShowingAd,false);
            assert.ok(result.includes(next));
            await scope.fetch(next);
            assert.ok(!scope.messages.some(m=>m.key==='ReloadPlayer'));
        }else{
            assert.deepEqual(reads,[master,old],step);
            assert.equal(scope.StreamInfos.test,stream,step);
            assert.equal(stream.IsShowingAd,true,step);
            assert.ok(result.includes(old),step);
        }
    }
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
    for (const url of [new URL(media), new Request(media)]) assert.equal((await scope.fetch(url)).headers.get('content-type'), 'video/mp4', 'blank video');
    assert.equal(reads, 2);
});

test('VOD keeps site playback through both Request and batched GraphQL operations', async () => {
    const {scope}=engine(),sent=[];
    scope.fetch=async (input,init)=>sent.push(await new Request(input,init).text());
    scope.hookFetch();
    const gql='https://gql.twitch.tv/gql';
    const op=extra=>({operationName:'PlaybackAccessToken',variables:{playerType:'site',...extra}});
    for(const extra of [{isVod:true},{isLive:false},{vodID:'123'},{isVod:true,playerType:'picture-by-picture'}]){
        const vod=op(extra),body=JSON.stringify(vod);
        await scope.fetch(new Request(gql,{method:'POST',body}));
        assert.equal(sent.at(-1),body);
        await scope.fetch(gql,{method:'POST',body:JSON.stringify([vod,op({isLive:true,isVod:false,vodID:''})])});
        const [kept,live]=JSON.parse(sent.at(-1));
        assert.deepEqual(kept,vod);
        assert.equal(live.variables.playerType,'popout');
    }
});

test('a late AVC rescue is offered only for proven live video at an empty pre-roll',()=>{
    for (const mode of ['live','empty','archive','served','midroll','ready']){
        const {scope,stream,lane}=backupFixture('hev1.1.6.L150.B0');
        stream.ModifiedM3U8='avc-master';
        stream.AdBreakStartedAt=scope.Date.now();
        stream.IsMidroll=mode==='midroll';
        stream.ArchiveServed=mode==='archive';
        stream.OpeningVideoSent=mode==='ready';
        lane.coldStart=true;
        if(mode==='served')lane.servedTo=100;
        scope.tableMoveToAvc(stream,lane,'fixture',mode!=='empty');
        const m=scope.messages.find(m=>m.kind==='codec-avc');
        assert.equal(!!m,mode!=='empty');
        assert.equal(!!m?.opening,mode==='live',mode);
        if(m?.opening)assert.deepEqual({...m.opening},{channel:'test',started:stream.AdBreakStartedAt});
    }
});

test('a late AVC rescue can recover an ended empty player on the same click exactly once',()=>{
    for(const mode of ['same','paused','input','worker','old','expired','hidden','pip','moved','wrong','played',
        'buffer','error','detached','ended-video','vod','started','unconfirmed','another-click','archive','midroll']){
        const {scope,click,v,core}=readyPlayer();
        const cue={channel:'test',started:click.at+1430,worker:core.worker};
        const player=scope.getPlayerAndState().player;
        player.getState=()=>mode==='paused'?'Paused':'Ended';
        player.isPaused=()=>true;
        Object.assign(v,{currentTime:0,readyState:0,ended:false});
        v.buffered={length:0};
        click.liveSources=new WeakSet();
        scope.advance(mode==='expired'?71000:15718);
        scope.playerBufferState.userPauseIntent=true;
        if(mode==='input')scope.playerBufferState.lastUserInputAt=click.at+4000;
        if(mode==='worker')cue.worker={};
        if(mode==='old')cue.started=click.at-100;
        if(mode==='hidden')scope.isPageHidden=()=>true;
        if(mode==='pip')scope.document.pictureInPictureElement=v;
        if(mode==='moved')v.currentTime=1;
        if(mode==='wrong')cue.channel='other';
        if(mode==='played')v.played.length=1;
        if(mode==='buffer')v.buffered.length=1;
        if(mode==='error')v.error={code:4};
        if(mode==='detached')v.isConnected=false;
        if(mode==='ended-video')v.ended=true;
        if(mode==='started')v.readyState=3;
        if(mode==='unconfirmed')delete click.liveSources;
        if(mode==='another-click')scope.playerBufferState.openingClick={path:click.path,at:click.at+3000};
        if(mode==='archive')scope.playerBufferState.userPausedByInput=true;
        if(mode==='midroll')click.liveSources.add(core.worker);
        assert.equal(scope.claimEndedOpening(player,mode==='vod'?'vod':'live',cue),mode==='same',mode);
        assert.equal(scope.claimEndedOpening(player,'live',mode==='vod'?null:cue),false,mode);
    }
});

test('Domingo: 15.7 s after the click the confirmed AVC signal reaches setSrc despite a premature Ended',()=>{
    for (const mode of ['empty','pause','error','hidden','missing','other','post-ad','offline']){
        const {scope,click,v,core}=readyPlayer();
        const {player,state}=scope.getPlayerAndState();
        const calls=[];
        scope.skipRepairOffline=()=>mode==='offline';
        scope.iosSoftReload=false;
        scope.getPlayerAndState=()=>({player,state});
        state.setSrc=opt=>calls.push([opt.isNewMediaPlayerInstance,opt.refreshAccessToken]);
        player.isPaused=()=>true;
        player.getState=()=>mode==='pause'?'Paused':'Ended';
        player.play=()=>calls.push('play');
        core.paused=true;
        v.buffered={length:0};
        v.readyState=0;
        if(mode==='error')v.error={code:4};
        scope.isPageHidden=()=>mode==='hidden';
        scope.playerBufferState.userPauseIntent=true;
        scope.advance(1430);
        const cue={channel:'test',started:scope.Date.now()};
        scope.watchOpeningDelay(core.worker,cue);
        scope.advance(14288);
        const opening=mode==='missing'?null:{...cue,worker:mode==='other'?{}:core.worker};
        scope.doTwitchPlayerTask(mode==='post-ad'?'post-ad':'codec-avc',{opening});
        assert.deepEqual(calls,mode==='empty'?[[false,false],'play']:[],mode);
        if(mode==='empty'){
            assert.ok(scope.playerBufferState.reloadId);
            assert.equal(scope.playerBufferState.openingClick?.avcReload,scope.playerBufferState.reloadId);
        }else assert.ok(!scope.playerBufferState.openingClick?.avcReload,mode);
    }
});

test('a codec reload cannot leave a temporary 1080p or 360p setting if the tab closes during setSrc',()=>{
    for(const kind of ['codec-avc','codec-restore','early']) for(const choice of ['1440p60','auto','480p30',null]){
        const {scope,core}=readyPlayer(),{player,state}=scope.getPlayerAndState();
        const original=choice===null?null:JSON.stringify({default:choice});
        let value=original;
        const writes=[],seen=[];
        scope.skipRepairOffline=()=>false;
        scope.iosSoftReload=false;
        scope.localStorageHookFailed=false;
        scope.localStorage={
            getItem:key=>key==='video-quality'?value:null,
            setItem:(key,v)=>{if(key==='video-quality'){writes.push(v);value=v;}}
        };
        core.state.quality={group:kind==='codec-avc'?'360p30':'1080p60'};
        player.isAutoQualityMode=()=>choice==='auto'||kind==='early'&&choice===null;
        player.play=()=>{};
        state.setSrc=()=>seen.push(value);
        scope.getPlayerAndState=()=>({player,state});
        scope.doTwitchPlayerTask(kind);
        assert.deepEqual(seen,[original],kind+' '+choice);
        assert.deepEqual(writes,[]);
    }
});

test('a late opening cannot reload another live or an earlier visit on the same worker',()=>{
    for(const mode of ['same','away','new-click','revisit','paused']){
        const {scope,click,core}=readyPlayer(mode==='away'?'away':mode==='paused'?'paused':'same');
        const {player,state}=scope.getPlayerAndState();
        const calls=[];
        scope.skipRepairOffline=()=>false;
        scope.iosSoftReload=false;
        scope.getPlayerAndState=()=>({player,state});
        state.setSrc=()=>calls.push('load');
        player.play=()=>{};
        const opening={channel:'test',started:click.at+1000,worker:core.worker};
        if(mode==='new-click'||mode==='revisit')scope.playerBufferState.openingClick={
            path:mode==='new-click'?'/next':'/test',at:click.at+3000};
        scope.advance(14900);
        scope.doTwitchPlayerTask('codec-avc',{opening});
        assert.deepEqual(calls,mode==='same'?['load']:[],mode);
    }
});

test('a healthy return close to live avoids a seek, with catch-up retained at three seconds',()=>{
    for(const [latency,ahead,expected] of [[1.75,1.63,10],[2.99,2.4,10],[3,1.3,10],[3,2.5,11.4],[9,6,14.9]]){
        const {scope}=engine();
        const video={currentTime:10,readyState:4,buffered:{length:1,start:()=>9,end:()=>10+ahead}};
        const player={isPaused:()=>false,getHTMLVideoElement:()=>video,getLiveLatency:()=>latency};
        scope.playerBufferState={};
        scope.skipRepairOffline=()=>false;
        scope.getPlayerAndState=()=>({player,state:{props:{content:{type:'live'}}}});
        scope.doTwitchPlayerTask('post-ad');
        assert.equal(video.currentTime,expected);
    }
});

test('a live command completing after a navigation cannot play, seek or reload a VOD',()=>{
    const {scope}=engine();
    scope.skipRepairOffline=()=>false;
    for(const type of ['vod','archive','highlight']){
        scope.getPlayerAndState=()=>({state:{props:{content:{type}}},player:{isPaused:()=>assert.fail('stale live operation')}});
        scope.doTwitchPlayerTask('resume');
        scope.doTwitchPlayerTask('post-ad');
        scope.doTwitchPlayerTask('early');
    }
});

test('only a trusted same-tab click on a live search suggestion warms the mobile master',()=>{
    const {scope}=engine(), events={}, requests=[];
    Object.assign(scope,{
        document:{addEventListener:(key,handler)=>{events[key]=handler;}},
        playerBufferState:{}, GM_xmlhttpRequest(){}, BackupAsOwnViewer:true,
        BackupPlayerTypes:['mobile_feed'], WarmBackupTypes:['mobile_feed'],
        managerMobile:(click,request,prepare)=>requests.push([click.path,request.mobile,prepare]),
        watchOpeningDelay(){}, setTimeout(){}
    });
    const origin=scope.location.origin='https://www.twitch.tv';
    scope.trackUserInput();
    function choose(label,changes={},input={}){
        const link={origin,pathname:'/Test42',search:'',closest:()=>null,
            matches:s=>s==='[data-a-target="nav-search-tray"] a[data-tray-item="true"]',
            querySelector:s=>label&&s==='[data-a-target="nav-search-item"] span[aria-label]'?{getAttribute:()=>label}:null,
            ...changes};
        events.click({isTrusted:true,button:0,target:{closest:()=>link},...input});
    }
    choose(null);
    choose('Hors ligne');
    for(const changes of [{target:'_blank'},{origin:'https://example.org'},{pathname:'/videos/123'},
        {pathname:'/search',search:'?term=test42'},{matches:()=>false}]){
        choose('123 viewers',changes);
    }
    for(const input of [{isTrusted:false},{ctrlKey:true},{metaKey:true},{button:1}])choose('123 viewers',{},input);
    assert.deepEqual(requests,[]);
    choose('5 302 spectateurs');
    choose('٢٣٤ مشاهدين');
    choose(null,{closest:()=>({})});
    assert.deepEqual(requests,Array(3).fill(['/test42','test42',true]));
    scope.WarmBackupTypes=[];
    choose('123 viewers');
    assert.equal(requests.length,3);
});

function readyPlayer(change='same'){
    const {scope}=engine(), events={}, plays=[];
    const click={path:'/test',at:scope.Date.now()};
    scope.location.pathname=change==='away'?'/other':'/test';
    scope.isPageHidden=()=>change==='hidden';
    scope.document={querySelector:()=>change==='overlay'?{}:null,addEventListener:(k,f)=>{events[k]=f;}};
    scope.playerBufferState={openingClick:click,lastUserInputAt:change==='input'?click.at+1:0,
        inAdBreak:change==='ad',userPausedByInput:change==='user'};
    const v={currentTime:change==='progress'?1:0,readyState:4,isConnected:true,clientWidth:960,
        paused:true,videoWidth:1280,currentSrc:'blob:opening',played:{length:0},buffered:{length:1,start:()=>0.034,end:()=>1.064},
        play:()=>plays.push('native')};
    const monitor={video:v,paused:true,play(){plays.push(this===monitor?'monitor':'unbound');}};
    const sink={video:v,playbackMonitor:monitor,play:()=>plays.push('queued')};
    const core={worker:{},state:{path:master},isLoaded:true,paused:false,mediaSinkManager:{sink}};
    const player={getHTMLVideoElement:()=>change==='other'?{}:v,isPaused:()=>change==='paused',core,
        getState:()=>change==='idle'?'Idle':'Buffering'};
    scope.getPlayerAndState=()=>({state:{props:{content:{type:change==='replay'?'vod':'live'}}},player});
    scope.setTimeout=()=>0;
    scope.trackUserInput();
    return {scope,plays,v,core,sink,click,ready:()=>events.canplay({target:v})};
}

test('canplay asks the active Twitch monitor once at zero, never native play, with no delay',()=>{
    for(const change of ['same','ad','paused','user','away','other','input','progress','replay','hidden','late','overlay',
        'playing','idle','played','empty','gap','short','seeking','error','small','detached','ad-video','paused-core',
        'wrong-channel','loading','retired','monitor','running','missing','unknown','rejected','throw','key']){
        const {scope,plays,v,core,sink,ready,click}=readyPlayer(change);
        if(change==='late')scope.advance(7100);
        if(change==='playing')v.paused=false;
        if(change==='played')v.played.length=1;
        if(change==='empty')v.buffered.length=0;
        if(change==='gap')v.buffered={length:1,start:()=>1,end:()=>2};
        if(change==='short')v.buffered.end=()=>0.06;
        if(change==='seeking')v.seeking=true;
        if(change==='error')v.error={code:3};
        if(change==='small')v.clientWidth=180;
        if(change==='detached')v.isConnected=false;
        if(change==='ad-video')v.dataset={tasAdHidden:'1'};
        if(change==='paused-core')core.paused=true;
        if(change==='wrong-channel')core.state.path=master.replace('test.m3u8','other.m3u8');
        if(change==='loading')core.isLoaded=false;
        if(change==='retired')sink.video={};
        if(change==='monitor')sink.playbackMonitor.video={};
        if(change==='running')sink.playbackMonitor.paused=false;
        if(change==='missing')delete core.mediaSinkManager;
        if(change==='unknown')delete sink.playbackMonitor.play;
        if(change==='rejected')sink.playbackMonitor.play=()=>{plays.push('monitor');return Promise.reject(Error('denied'));};
        if(change==='throw')sink.playbackMonitor.play=()=>{plays.push('monitor');throw Error('disposed');};
        if(change==='key')scope.playerBufferState.lastUserInputAt=click.at;
        ready();
        ready();
        assert.deepEqual(plays,['same','rejected','throw'].includes(change)?['monitor']:[],change);
    }
});

test('pre-roll: assist a short first part on the next tick without interrupting native playback',()=>{
    for(const mode of ['thin','filled','immediate','native','source','worker','input','paused','hidden','other','gate']){
        const {scope,plays,v,core,click,ready}=readyPlayer('ad');
        const timers=[];
        scope.setTimeout=(f,ms)=>{if(ms!==50){assert.equal(ms,100);timers.push(f);}};
        click.liveSources=new Set([core.worker]);
        v.buffered.end=()=>mode==='immediate'?0.55:0.248;
        ready();
        ready();
        if(mode==='immediate'){
            assert.deepEqual(plays,['monitor']);
            assert.equal(timers.length,0);
            continue;
        }
        assert.deepEqual(plays,[],mode);
        assert.equal(timers.length,1,mode);
        if(mode==='filled')v.buffered.end=()=>0.6;
        if(mode==='native')v.paused=false;
        if(mode==='source')v.currentSrc='blob:other';
        if(mode==='worker')core.worker={};
        if(mode==='input')scope.playerBufferState.lastUserInputAt=click.at;
        if(mode==='paused')scope.playerBufferState.userPausedByInput=true;
        if(mode==='hidden')scope.isPageHidden=()=>true;
        if(mode==='other')scope.playerBufferState.openingClick={path:'/test',at:click.at+1};
        if(mode==='gate')scope.document.querySelector=()=>({});
        scope.advance(100);
        timers.shift()();
        assert.equal(timers.length,0,mode);
        assert.deepEqual(plays,['thin','filled'].includes(mode)?['monitor']:[],mode);
    }
});

test('a substantial refill after a short pre-roll part can start before the full 100 ms tick',()=>{
    for(const mode of ['filled','thin','barely','input','pause','source','native','worker','replaced','stale','busy']){
        const {scope,plays,v,core,click,ready}=readyPlayer('ad');
        click.liveSources=new Set([core.worker]);
        const timed=[];
        scope.setTimeout=(f,ms)=>timed.push({f,ms});
        v.buffered.end=()=>0.217;
        ready();ready();
        assert.deepEqual(timed.map(t=>t.ms),[100,50],mode);
        const [normal,first]=timed;
        const delay=mode==='busy'?153:mode==='stale'?7050:57;
        scope.advance(delay);
        if(mode!=='thin')v.buffered.end=()=>mode==='barely'?0.49:0.65;
        if(mode==='input')scope.playerBufferState.lastUserInputAt=click.at+2;
        if(mode==='pause')scope.playerBufferState.userPauseIntent=true;
        if(mode==='source')v.currentSrc='blob:other';
        if(mode==='native')v.paused=false;
        if(mode==='worker')core.worker={};
        if(mode==='replaced')scope.playerBufferState.openingClick={path:'/test',at:click.at+1};
        first.f();
        assert.deepEqual(plays,mode==='filled'?['monitor']:[],mode);
        if(mode==='pause')scope.playerBufferState.userPausedByInput=true;
        if(delay<100)scope.advance(100-delay);
        normal.f();
        assert.deepEqual(plays,['filled','thin','barely','busy'].includes(mode)?['monitor']:[],mode);
        assert.equal(timed.length,2,mode);
    }
});

test('a concurrent player check cannot skip the short first part refill window',()=>{
    const {scope,plays,v,core,click,ready}=readyPlayer('ad');
    click.liveSources=new Set([core.worker]);
    v.buffered.end=()=>0.215;
    ready();
    scope.advance(12);
    scope.startReadyLive(v,click,true);
    assert.deepEqual(plays,[]);
    scope.advance(88);
    scope.startReadyLive(v,click,true);
    assert.deepEqual(plays,['monitor']);
});

test('a paused first frame can confirm a refill early only on the current live opening',()=>{
    for (const mode of ['filled','thin','untimed','old','native','source','worker','input','intent','hidden','replaced','gate']) {
        const {scope,plays,v,core,click,ready}=readyPlayer('ad');
        let frame;
        scope.performance={timeOrigin:click.at};
        v.requestVideoFrameCallback=f=>{frame=f;return 1;};
        scope.advance(1459);
        scope.observeOpeningVideo(core.worker,{channel:'test',started:click.at+510,selected:click.at+1459});
        const timers=[];
        scope.setTimeout=(f,ms)=>{if(ms!==50){assert.equal(ms,100);timers.push(f);}};
        v.buffered.end=()=>0.215;
        ready();
        assert.equal(timers.length,1,mode);
        scope.advance(30);
        if(mode!=='thin')v.buffered.end=()=>0.72;
        if(mode==='native')v.paused=false;
        if(mode==='source')v.currentSrc='blob:other';
        if(mode==='worker')core.worker={};
        if(mode==='input')scope.playerBufferState.lastUserInputAt=click.at+10;
        if(mode==='intent')scope.playerBufferState.userPauseIntent=true;
        if(mode==='hidden')scope.isPageHidden=()=>true;
        if(mode==='replaced')scope.playerBufferState.openingClick={path:'/test',at:click.at+1};
        if(mode==='gate')scope.document.querySelector=()=>({});
        frame(1489,{presentationTime:mode==='untimed'?undefined:mode==='old'?1200:1488,height:1080});
        assert.deepEqual(plays,mode==='filled'?['monitor']:[],mode);
        if(mode==='intent')scope.playerBufferState.userPausedByInput=true;
        scope.advance(70);
        timers.shift()();
        assert.deepEqual(plays,['filled','thin','untimed','old'].includes(mode)?['monitor']:[],mode);
    }
});

test('a pre-roll must supply a real live selection for this click and this worker before canplay',()=>{
    for(const change of ['confirmed','early','pending','replaced','wrong','old','archive','input','another-click']){
        const {scope,plays,core,click,ready}=readyPlayer('ad');
        core.mediaSinkManager.sink.video.buffered.end=()=>0.30;
        const data={channel:'test',started:click.at+510,selected:click.at+1459};
        if(change==='early'||change==='pending')scope.playerBufferState.inAdBreak=false;
        scope.watchOpeningDelay(core.worker,data);
        scope.advance(1459);
        ready();
        assert.deepEqual(plays,[],change);
        if(change==='old')data.started=click.at-1;
        if(change==='archive')data.delayed=true;
        if(change!=='pending')scope.observeOpeningVideo(change==='wrong'?{}:core.worker,data);
        if(change==='replaced')core.worker={};
        if(change==='input')scope.playerBufferState.lastUserInputAt=scope.Date.now();
        if(change==='another-click')scope.playerBufferState.openingClick={path:'/test',at:scope.Date.now()};
        scope.advance(552);
        ready();
        ready();
        assert.deepEqual(plays,['confirmed','early'].includes(change)?['monitor']:[],change);
    }
});

test('a late live return can still start once at zero on the same paused media',()=>{
    for (const [at,delay] of [[15000,600],[30000,2000],[30000,3000],[59000,1000]]) {
        const {scope,plays,v,core,click,ready}=readyPlayer('ad');
        scope.advance(at);
        scope.observeOpeningVideo(core.worker,{channel:'test',started:click.at+510,selected:click.at+at,waited:true});
        scope.advance(delay);
        v.buffered.end=()=>0.7;
        ready();
        ready();
        assert.deepEqual(plays,['monitor'],String(at+delay));
    }
});

test('late live assistance cannot cross the source, click, viewer intent or clock limits',()=>{
    for(const mode of ['expired','cap','future','clock','pending','archive','worker','input','pause','intent',
        'hidden','pip','gate','replaced','other','unbound','not-live','detached','played','seeking','another-click','native']){
        const {scope,plays,v,core,click,ready}=readyPlayer('ad');
        const at=mode==='cap'?59000:30000;
        scope.advance(at);
        if(mode==='unbound')v.currentSrc='';
        if(mode==='not-live')v.currentSrc='https://fixture.invalid/ad.mp4';
        const data={channel:'test',started:click.at+510,selected:click.at+at+(mode==='future'?1:0),delayed:mode==='archive'};
        if(mode!=='pending')scope.observeOpeningVideo(core.worker,data);
        scope.advance(mode==='expired'?3001:mode==='cap'?1001:mode==='clock'?-1:450);
        if(mode==='worker')core.worker={};
        if(mode==='input')scope.playerBufferState.lastUserInputAt=click.at+100;
        if(mode==='pause')scope.playerBufferState.userPausedByInput=true;
        if(mode==='intent')scope.playerBufferState.userPauseIntent=true;
        if(mode==='hidden')scope.isPageHidden=()=>true;
        if(mode==='pip')scope.document.pictureInPictureElement=v;
        if(mode==='gate')scope.document.querySelector=s=>s.includes('content-overlay-gate')?{}:null;
        if(mode==='replaced'||mode==='unbound')v.currentSrc='blob:new';
        if(mode==='other')core.mediaSinkManager.sink.video={...v};
        if(mode==='detached')v.isConnected=false;
        if(mode==='played')v.played.length=1;
        if(mode==='seeking')v.seeking=true;
        if(mode==='another-click')scope.playerBufferState.openingClick={path:'/test',at:click.at+1};
        if(mode==='native')v.paused=false;
        ready();
        assert.deepEqual(plays,[],mode);
    }
});

test('the first live media attached to an empty Ended player can start after a long pre-roll',()=>{
    for (const mode of ['same','source','native','short','attached','never-waited','played','pause','intent',
        'not-empty','replaced','other-source','gate','worker','replay','wrong-owner','expired','ready','paused','archive']){
        const {scope,plays,v,core,click,ready}=readyPlayer(mode==='replay'?'replay':'ad');
        const info=scope.getPlayerAndState();
        const player=info.player;
        scope.getPlayerAndState=()=>info;
        player.getState=()=>mode==='ready'?'Ready':'Ended';
        player.isPaused=()=>true;
        core.paused=mode!=='paused';
        Object.assign(v,{currentSrc:mode==='attached'?'blob:old':'',readyState:mode==='not-empty'?1:0,
            buffered:{length:0}});
        scope.advance(31198);
        scope.observeOpeningVideo(core.worker,{channel:'test',started:click.at+1156,selected:scope.Date.now(),
            waited:mode!=='never-waited',delayed:mode==='archive'});
        scope.advance(mode==='expired'?3001:118);
        Object.assign(v,{currentSrc:mode==='source'?'https://fixture.invalid/ad.mp4':'blob:opening',
            readyState:4,buffered:{length:1,start:()=>0,end:()=>mode==='short'?0.199:0.533}});
        if(mode==='native')v.paused=false;
        if(mode==='played')v.played.length=1;
        if(mode==='pause')scope.playerBufferState.lastUserInputAt=click.at+250;
        if(mode==='intent')scope.playerBufferState.userPauseIntent=true;
        if(mode==='replaced')player.getHTMLVideoElement=()=>({...v});
        if(mode==='other-source')v.srcObject={};
        if(mode==='gate')scope.document.querySelector=()=>({});
        if(mode==='worker')core.worker={};
        if(mode==='wrong-owner')info.player={...player};
        ready();
        ready();
        assert.deepEqual(plays,mode==='same'?['monitor']:[],mode);
    }
});

test('a late empty player waits for half a second of media on its first attachment',()=>{
    for (const mode of ['filled','thin','changed','native','pause','expired']){
        const {scope,plays,v,core,click,ready}=readyPlayer('ad');
        const player=scope.getPlayerAndState().player;
        player.getState=()=>'Ended';
        player.isPaused=()=>true;
        core.paused=true;
        Object.assign(v,{currentSrc:'',readyState:0,buffered:{length:0}});
        scope.advance(31000);
        scope.observeOpeningVideo(core.worker,{channel:'test',started:click.at+1160,selected:scope.Date.now(),waited:true});
        const timers=[];
        scope.setTimeout=(f,ms)=>{assert.equal(ms,100);timers.push(f);};
        Object.assign(v,{currentSrc:'blob:first',readyState:4,buffered:{length:1,start:()=>0,end:()=>.499}});
        ready();
        assert.deepEqual(plays,[]);
        assert.equal(timers.length,1);
        if(mode!=='thin')v.buffered.end=()=>.5;
        if(mode==='native')v.paused=false;
        if(mode==='pause')scope.playerBufferState.userPauseIntent=true;
        if(mode==='changed')v.currentSrc='blob:other';
        scope.advance(mode==='expired'?3001:100);
        timers.shift()();
        if(mode==='changed')ready();
        assert.deepEqual(plays,mode==='filled'?['monitor']:[],mode);
        assert.equal(timers.length,mode==='thin'?1:0);
    }
});

test('a late short part keeps its single refill check across the regular monitor tick',()=>{
    for(const mode of ['same','monitor','changed','pause','expired']){
        const {scope,v,core,click,plays,ready}=readyPlayer('ad');
        scope.MediaSourceHandle=class {};
        v.srcObject=new scope.MediaSourceHandle();
        v.currentSrc='';
        scope.advance(30000);
        scope.observeOpeningVideo(core.worker,{channel:'test',started:click.at+510,selected:click.at+30000});
        const checks=[];
        scope.setTimeout=(f,ms)=>{if(ms===100)checks.push(f);};
        v.buffered.end=()=>0.24;
        ready();
        ready();
        assert.equal(checks.length,1,mode);
        assert.deepEqual(plays,[]);
        if(mode==='changed')v.srcObject=new scope.MediaSourceHandle();
        if(mode==='pause')scope.playerBufferState.userPauseIntent=true;
        scope.advance(mode==='expired'?3001:100);
        if(mode==='monitor'){
            v.addEventListener=()=>{};
            scope.isOfflineNow=()=>false;
            scope.checkUnhookedPlayerWorker=scope.checkDeadPlayer=scope.hideTwitchAdOverlays=()=>{};
            scope.isActivelyStrippingAds=false;
            scope.updateAdblockBanner=()=>{};
            scope.monitorPlayerBuffering();
            assert.deepEqual(plays,['monitor']);
        }
        checks.shift()();
        assert.deepEqual(plays,['same','monitor'].includes(mode)?['monitor']:[],mode);
        assert.equal(checks.length,0);
    }
});

test('ordinary opening: a short first range is not enough, even with more data beyond a hole',()=>{
    for (const ms of [164,200,246,273,501,667,899]){
        const {ready,plays,v}=readyPlayer();
        v.buffered={length:2,start:i=>i?1.5:0.034,end:i=>i?10:0.034+ms/1000};
        ready();
        assert.deepEqual(plays,[],String(ms));
        v.buffered.end=()=>1.05;
        ready();
        ready();
        assert.deepEqual(plays,['monitor']);
    }
});

test('ordinary opening: check a growing first range early, with one bounded timer and no extra player search while thin',()=>{
    for (const source of ['blob','handle','media-old'])
    for (const mode of ['filled','native','source','worker','input','repeat','empty','stale','late']){
        const {scope,plays,v,ready,click,core}=readyPlayer();
        scope.MediaSourceHandle=class {};
        scope.MediaSource=class {};
        if(source==='handle'){v.srcObject=new scope.MediaSourceHandle();v.currentSrc='';}
        if(source==='media-old')v.srcObject=new scope.MediaSource();
        let end=0.28, scans=0;
        const timers=[], get=scope.getPlayerAndState;
        scope.getPlayerAndState=()=>{scans++;return get();};
        scope.setTimeout=(f,ms)=>{assert.equal(ms,100);timers.push(f);};
        v.buffered.end=()=>end;
        ready();
        if(mode==='repeat')ready();
        assert.equal(timers.length,1,mode);
        const initial=scans;
        const tick=()=>{scope.advance(100);timers.shift()();};
        tick();
        assert.equal(scans,initial);
        assert.deepEqual(plays,[]);
        if(mode==='empty'){
            for(let i=1;i<12;i++)tick();
            assert.equal(scans,initial);
            assert.equal(timers.length,0);
            assert.ok(click.refill.has(v));
            continue;
        }
        end=1.1;
        if(mode==='native')v.paused=false;
        if(mode==='source'){
            if(source==='blob')v.currentSrc='blob:replacement';
            else v.srcObject=new scope.MediaSourceHandle();
        }
        if(mode==='worker')core.worker={};
        if(mode==='input')scope.playerBufferState.userPausedByInput=true;
        if(mode==='stale')scope.playerBufferState.openingClick={path:click.path,at:scope.Date.now()};
        if(mode==='late')scope.advance(7100);
        tick();
        scope.startReadyLive(v,click,true);
        assert.equal(timers.length,0,mode);
        assert.deepEqual(plays,['filled','repeat'].includes(mode)?['monitor']:[],mode);
    }
});

test('ordinary opening: a growing first range can bridge one slow monitor interval without lowering the floor',()=>{
    for (const mode of ['filled','static','little','gap','stalled','busy','pause','input','native','worker','replaced','changed']){
        const {scope,plays,v,core,click,ready}=readyPlayer();
        const timers=[];
        let length=.255, scans=0;
        const original=scope.getPlayerAndState;
        scope.getPlayerAndState=()=>{scans++;return original();};
        scope.setTimeout=(fn,ms)=>{assert.equal(ms,100);timers.push(fn);};
        v.buffered={length:2,start:i=>i?1.5:0,end:i=>i?2:length};
        ready();ready();
        const first=scans;
        const tick=()=>{assert.equal(timers.length,1,mode);scope.advance(100);timers.shift()();};
        for(let i=1;i<=12;i++){
            if(i===4&&mode!=='static'&&mode!=='gap')length=mode==='little'?.31:.488;
            if(i===9&&mode==='gap')v.buffered.end=i=>i?5:length;
            if(i===10&&mode==='busy')scope.advance(501);
            tick();
        }
        assert.deepEqual(plays,[],mode);
        assert.equal(scans,first,mode);
        if(['static','little','gap','busy'].includes(mode)){
            assert.equal(timers.length,0,mode);
            continue;
        }
        length=.899;
        for(let i=0;i<4;i++)tick();
        assert.equal(scans,first,mode);
        assert.deepEqual(plays,[],mode);
        if(mode!=='stalled')length=.901;
        if(mode==='native')v.paused=false;
        if(mode==='pause')scope.playerBufferState.userPausedByInput=true;
        if(mode==='input')scope.playerBufferState.lastUserInputAt=click.at+1500;
        if(mode==='worker')core.worker={};
        if(mode==='replaced')scope.playerBufferState.openingClick={path:click.path,at:click.at+1000};
        if(mode==='changed')v.currentSrc='blob:another';
        tick();
        assert.equal(timers.length,0,mode);
        assert.deepEqual(plays,mode==='filled'?['monitor']:[],mode);
    }
});

test('the regular player tick can help the original video once, and drops a pending start after native playback or timeout',()=>{
    for (const mode of ['filled','native','expired']){
        const {scope,plays,v,ready,click}=readyPlayer();
        v.buffered.end=()=>0.28;
        v.addEventListener=()=>{};
        scope.checkUnhookedPlayerWorker=scope.checkDeadPlayer=scope.hideTwitchAdOverlays=()=>{};
        scope.isActivelyStrippingAds=false;
        scope.updateAdblockBanner=()=>{};
        ready();
        assert.ok(click.refill?.has(v));
        scope.advance(mode==='expired'?7100:600);
        v.buffered.end=()=>1.1;
        if(mode==='native')v.paused=false;
        scope.monitorPlayerBuffering();
        assert.equal(click.refill,null);
        v.paused=true;
        scope.monitorPlayerBuffering();
        assert.deepEqual(plays,mode==='filled'?['monitor']:[],mode);
    }
});

test('a later buffer check never starts a different source, a retired worker or a user pause',()=>{
    for(const mode of ['same','source','worker','input','pause','another-click','playing','timeout','low']){
        const {scope,plays,v,core,click,ready}=readyPlayer();
        v.buffered.end=()=>0.28;
        ready();
        assert.deepEqual(plays,[],mode);
        scope.advance(mode==='timeout'?7100:600);
        if(mode!=='low')v.buffered.end=()=>1.1;
        if(mode==='source')v.currentSrc='blob:replacement';
        if(mode==='worker')core.worker={};
        if(mode==='input')scope.playerBufferState.lastUserInputAt=scope.Date.now();
        if(mode==='pause')scope.playerBufferState.userPausedByInput=true;
        if(mode==='another-click')scope.playerBufferState.openingClick={path:click.path,at:scope.Date.now()};
        if(mode==='playing')v.paused=false;
        scope.startReadyLive(v,scope.playerBufferState.openingClick,true);
        scope.startReadyLive(v,scope.playerBufferState.openingClick,true);
        assert.deepEqual(plays,mode==='same'?['monitor']:[],mode);
    }
});

test('paced VOD: use the end of the ad window, keeping the content position, Request and options',async()=>{
    const {vodMedia,VOD_WEAVER}=require('./fake-twitch.cjs');
    for(const mode of ['real','resume','long','clean','partial','string','dcm']){
        const {scope}=engine();
        const first=mode==='resume'?90:0;
        const source=VOD_WEAVER+'vod.m3u8?view=full&seek=true&t=7.500000';
        const req=mode==='string'?source:new Request(source,{headers:{'X-Fixture':'ok'}});
        const calls=[];
        const logs=[];
        scope.vaftLog=t=>{if(!t.startsWith('[AD DEBUG]'))logs.push(t)};
        scope.fetch=async (input,init)=>{
            const url=new URL(input.url||input);
            calls.push([url.pathname,url.searchParams.get('view'),url.searchParams.get('seek'),url.searchParams.get('t'),
                input.headers?.get('X-Fixture'),init?.credentials,init?.signal?.aborted]);
            const n=calls.length-1;
            const mixed=mode==='partial'||n>=(mode==='long'?2:1);
            const text=vodMedia({first:first+15*n,previousAds:15*n,ads:mixed?(mode==='clean'?0:1):15,
                after:mixed?3:0,adSeconds:2.002,roll:first?'MIDROLL':'PREROLL'});
            return new Response(mode==='dcm'?text.replaceAll('Amazon|','DCM|'):text);
        };
        scope.hookWorkerFetch();
        const result=await (await scope.fetch(req,{signal:new AbortController().signal,credentials:'omit'})).text();
        const expected=mode==='partial'?0:mode==='long'?2:1;
        assert.equal(calls.length,expected+1,mode);
        for(let i=1;i<calls.length;i++)assert.deepEqual(calls[i],['/v1/vod/vod.m3u8','full','false',
            (first*2+30.03*i).toFixed(6),mode==='string'?undefined:'ok','omit',false],mode);
        assert.equal(req.url||req,source);
        assert.equal((result.match(/^#EXTINF:/gm)||[]).length,3);
        assert.match(result,new RegExp('vod-'+(first+expected*15+(mode==='clean'?0:1))+'\\.ts'));
        assert.ok(result.includes('#EXT-X-IVS-CONTENT-OFFSET:'+(first*2).toFixed(3)));
        assert.doesNotMatch(result,/Amazon|DCM|vod-ad|twitch-stitched-ad/);
        assert.ok(!logs.some(t=>t.includes('lecture Twitch conservée')));
        assert.deepEqual(scope.messages,[]);
    }
});

test('paced VOD: keep real playable media on a failed continuation, never an empty playlist or blank ad',async()=>{
    const {vodMedia,VOD_WEAVER}=require('./fake-twitch.cjs');
    for(const mode of ['denied','nothing','stuck','different','broken','limit','offline','timeout','ended','no-clock','foreign','disabled']){
        const {scope}=engine();
        const base=mode==='foreign'?'https://fixture.invalid/v1/vod/':VOD_WEAVER;
        const source=base+'vod.m3u8';
        let raw=vodMedia({ads:15,after:0,adSeconds:2.002});
        if(mode==='ended')raw+='#EXT-X-ENDLIST\n';
        if(mode==='no-clock')raw=raw.replace(/^#EXT-X-TWITCH-ELAPSED-SECS:.*$/m,'');
        if(mode==='disabled')scope.StripVodAds=false;
        const logs=[];
        scope.vaftLog=t=>{if(!t.startsWith('[AD DEBUG]'))logs.push(t)};
        const ad=raw.split('\n').find(line=>line.includes('vod-ad-0.ts'));
        if(mode!=='disabled')scope.AdSegmentCache.set(ad,Date.now());
        let calls=0;
        scope.fetch=async (input,init)=>{
            if(input===ad)return new Response('original segment');
            if(++calls===1)return new Response(raw);
            if(mode==='denied')return new Response('',{status:403});
            if(mode==='offline')throw Error('offline');
            if(mode==='timeout')return new Promise((ok,fail)=>init.signal.addEventListener('abort',()=>fail(Error('timeout'))));
            if(mode==='nothing')return new Response('#EXTM3U\n');
            if(mode==='broken')return new Response('#EXTM3U\n#EXT-X-IVS-CONTENT-OFFSET:0.000\n#EXTINF:2,live\n');
            if(mode==='different')return new Response(vodMedia({first:100,ads:0,after:3}));
            if(mode==='limit')return new Response(vodMedia({ads:15,after:0,adSeconds:2.002,first:15*(calls-1),previousAds:15*(calls-1)}));
            return new Response(raw);
        };
        if(mode==='timeout')scope.setTimeout=fn=>setTimeout(fn,4);
        scope.hookWorkerFetch();
        assert.equal(await (await scope.fetch(source)).text(),raw,mode);
        assert.equal(calls,['ended','no-clock','foreign','disabled'].includes(mode)?1:mode==='limit'?4:2,mode);
        assert.equal(await (await scope.fetch(ad)).text(),'original segment',mode);
        if(mode!=='disabled')assert.equal(logs.filter(t=>t.includes('une pub peut passer')).length,1,mode);
        assert.ok(!logs.some(t=>t.includes('Pub de VOD retirée')));
        assert.deepEqual(scope.messages,[]);
    }
});

test('paced VOD: never reuse a late response after abort, seek, navigation to live or another VOD',async()=>{
    const {vodMedia,VOD_WEAVER}=require('./fake-twitch.cjs');
    for(const mode of ['abort','seek','live','vod']){
        const {scope}=engine();
        const source=VOD_WEAVER+'vod.m3u8';
        const raw=vodMedia({after:0});
        const ctrl=new AbortController();
        let wake,started;
        const ready=new Promise(r=>started=r);
        scope.fetch=async (input,init)=>{
            if(input===source)return new Response(raw);
            if(input.startsWith(source+'?seek=false')){
                started(init.signal);
                return new Promise(r=>wake=()=>r(new Response(vodMedia())));
            }
            return new Response('#EXTM3U\n');
        };
        scope.hookWorkerFetch();
        const pending=scope.fetch(source,{signal:ctrl.signal});
        const signal=await Promise.race([ready,pending.then(()=>assert.fail('continuation missing'))]);
        if(mode==='abort')ctrl.abort();
        else if(mode==='seek')await scope.fetch(source+'?seek=true&t=19');
        else if(mode==='vod')await scope.fetch('https://usher.ttvnw.net/vod/123.m3u8');
        else await scope.fetch('https://usher.ttvnw.net/api/channel/hls/other.m3u8');
        wake();
        if(mode==='abort'){
            assert.equal(signal.aborted,true);
            await assert.rejects(pending,/abort/i);
        }else assert.equal(await (await pending).text(),raw,mode);
    }
});

test('paced VOD: incomplete or mixed segments never advance the ad clock',()=>{
    const {scope}=engine();
    const {vodMedia}=require('./fake-twitch.cjs');
    const original=vodMedia({after:0});
    assert.equal(scope.nextVodWindow(original).end,30);
    for(const text of [vodMedia(),original.replace('3.750,Amazon','0,Amazon'),original.replace('3.750,Amazon','999,Amazon'),
        original.replace('3.750,Amazon','3.750,Show'),original.replace('3.750,Amazon','x,Amazon'),
        original.replace(/^https:.*$/m,''),original+'#EXTINF:2,Amazon\n',original.replace('CONTENT-OFFSET:0','CONTENT-OFFSET:x')]){
        assert.equal(scope.nextVodWindow(text),null);
    }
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

// 40.0.0: a quality the player comes back to after reading another one (Twitch, 14 Dec 2026: 480p during the ad, 720p after).
test('a quality the player comes back to after a while starts at the newest window, not at its old one', () => {
    const { scope, stream, lane } = engine();
    lane.offset = lane.mainK = 1000;
    lane.discSeq = 0;
    lane.mainSeenAt = scope.Date.now();
    scope.tableAbsorb(lane, scope.tableParse(numbered(1100, [100, 101, 102], 'q-')), 'main');
    assert.deepEqual(domains(scope.tableServe(stream, lane, scope.Date.now(), false).text).map(([u]) => u), ['q-100.ts', 'q-101.ts', 'q-102.ts']);
    // 20 s on another quality; a break is on and a backup search runs, so a hole would be waited for.
    scope.advance(20000);
    lane.mainSeenAt = scope.Date.now();
    lane.breakActive = lane.backupPolling = true;
    scope.tableAbsorb(lane, scope.tableParse(numbered(1110, [110, 111, 112], 'q-')), 'main');
    const text = scope.tableServe(stream, lane, scope.Date.now(), false).text;
    assert.deepEqual(domains(text).map(([u]) => u), ['q-110.ts', 'q-111.ts', 'q-112.ts']);
    assert.equal(sequenceOf(text), 1110);
});

// 40.0.0: a backup in Twitch's own end-of-ad shape (after its last ad: the source live again, a cut, the live number, then
// live video) is past its ad, even with one live segment listed: its next numbers come on its next read. The same lone
// live segment without that shape stays an ad (39.6.0's prudence).
test('a backup in Twitch\'s end-of-ad shape is usable from its first live segment, a lone live segment without it is not', () => {
    const { scope } = engine();
    const ad = '#EXTINF:2,Amazon|fixture\nhttps://fixture.invalid/ad.ts\n';
    const head = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1008\n' + adTag + ad + ad + ad + ad;
    const shaped = head + '#EXT-X-DATERANGE:ID="source-1",CLASS="twitch-stream-source",START-DATE="2026-12-14T00:00:10Z",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="live"\n' +
        '#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-LIVE-SEQUENCE:1012\n#EXTINF:2,live\nhttps://fixture.invalid/1012.ts\n' +
        '#EXT-X-TWITCH-PREFETCH:https://fixture.invalid/1013.ts\n';
    const parsed = scope.tableParse(shaped);
    assert.equal(scope.tableBackupHasAd(parsed), false, 'past its ad');
    assert.equal(parsed.lastLive.n, 1012);
    const lone = head + '#EXT-X-TWITCH-LIVE-SEQUENCE:1012\n#EXTINF:2,live\nhttps://fixture.invalid/1012.ts\n';
    assert.equal(scope.tableBackupHasAd(scope.tableParse(lone)), true, 'no end-of-ad shape: still an ad');
    const noCut = head + '#EXT-X-DATERANGE:ID="source-1",CLASS="twitch-stream-source",START-DATE="2026-12-14T00:00:10Z",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="live"\n' +
        '#EXT-X-TWITCH-LIVE-SEQUENCE:1012\n#EXTINF:2,live\nhttps://fixture.invalid/1012.ts\n';
    assert.equal(scope.tableBackupHasAd(scope.tableParse(noCut)), true, 'no cut: still an ad');
    const adAfter = shaped.replace('#EXT-X-TWITCH-PREFETCH', ad + '#EXT-X-TWITCH-PREFETCH');
    assert.equal(scope.tableBackupHasAd(scope.tableParse(adAfter)), true, 'an ad segment after the live one: an ad again');
});

// 40.0.0: one engine. A live segment Twitch does not number gets its number in the table itself: in line with the numbered
// segments of the same playlist (MEDIA-SEQUENCE counts ads and live in line), or, in a playlist without any of Twitch's
// numbers, its MEDIA-SEQUENCE position; a backup numbered otherwise is moved onto the page's numbers by its dates. A live
// segment is never taken for an ad.
const t0 = Date.parse('2026-12-14T00:00:00Z');
// A playlist without Twitch's numbers: MEDIA-SEQUENCE ms, segments at moments first.., an ad at index adAt.
const sessionList = (ms, first, count, adAt = -1) => '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:' + ms + '\n' + Array.from({ length: count }, (_, k) =>
    '#EXT-X-PROGRAM-DATE-TIME:' + new Date(t0 + (first + k) * 2000).toISOString() + '\n' +
    (k === adAt ? '#EXTINF:2,Amazon|fixture\nhttps://fixture.invalid/ad-' : '#EXTINF:2,live\nhttps://fixture.invalid/live-') + (first + k) + '.ts\n').join('');
// The same moments with Twitch's numbers: live number = moment + shift.
const twitchList = (ms, first, count, shift) => sessionList(ms, first, count).replace('\n#EXT-X-PROGRAM-DATE-TIME', '\n#EXT-X-TWITCH-LIVE-SEQUENCE:' + (first + shift) + '\n#EXT-X-PROGRAM-DATE-TIME');

test('Twitch numbering first appears after startup: keep media positions and publish the Twitch number for the window', async () => {
    const { scope, stream, lane } = engine();
    stream.TableActive = true;
    const poll = text => scope.processPlaylist(media, text, scope.fetch);
    const first = await poll(sessionList(300, 14, 3));
    assert.doesNotMatch(first, /TWITCH-LIVE-SEQUENCE/);
    for (const ms of [301, 302, 315]) {
        const out = await poll(twitchList(ms, ms - 286, 4, 7000));
        const firstMoment = Number(out.match(/live-(\d+)\.ts/)[1]);
        assert.equal(sequenceOf(out), 286 + firstMoment);
        assert.equal(Number(out.match(/TWITCH-LIVE-SEQUENCE:(\d+)/)[1]), 7000 + firstMoment);
    }
    assert.equal(lane.rows.get(318)?.main?.url, 'https://fixture.invalid/live-32.ts');
    assert.ok(!scope.messages.some(m => m.key === 'ReloadPlayer'));
});

test('a numbered backup opens first, then the page returns without Twitch numbers', async () => {
    const { scope, stream, lane } = backupFixture();
    scope.setTimeout = () => {};
    const opening = sessionList(100, 20, 2).replaceAll(',live\n', ',Amazon|fixture\n').replaceAll('/live-', '/ad-') + adTag;
    const first = await scope.processPlaylist(media, opening, async () => new Response(twitchList(800, 20, 2, 7000)));
    assert.match(first, /TWITCH-LIVE-SEQUENCE:7020\n/);
    assert.equal(sequenceOf(first), 100);
    const back = await scope.processPlaylist(media, sessionList(102, 22, 3), scope.fetch);
    assert.match(back, /live-24\.ts/);
    assert.doesNotMatch(back, /TWITCH-LIVE-SEQUENCE/);
    assert.equal(lane.rows.get(7024)?.main?.url, 'https://fixture.invalid/live-24.ts');
    const numberedAgain = await scope.processPlaylist(media, twitchList(104, 24, 4, 7000), scope.fetch);
    assert.match(numberedAgain, /TWITCH-LIVE-SEQUENCE:7020\n/);
    assert.match(numberedAgain, /live-27\.ts/);
    // The usual end-of-break check is expected. No forced reload or codec switch.
    assert.deepEqual(scope.messages.filter(m => m.key === 'ReloadPlayer').map(m => m.kind), ['post-ad']);
});

test('qualities first read on different sides of a numbering change agree on Twitch and media positions', async () => {
    const { scope, stream } = engine();
    const other = media + '&low=1';
    scope.StreamInfosByUrl[other] = stream;
    stream.Urls[other] = { ...stream.Urls[media], Resolution: '640x360' };
    stream.TableActive = true;
    await scope.processPlaylist(media, sessionList(300, 14, 3), scope.fetch);
    for (const url of [other, media, other]) {
        const out = await scope.processPlaylist(url, twitchList(301, 15, 4, 7000), scope.fetch);
        const moment = Number(out.match(/live-(\d+)\.ts/)[1]);
        assert.equal(sequenceOf(out), 286 + moment);
        assert.equal(Number(out.match(/TWITCH-LIVE-SEQUENCE:(\d+)/)[1]), 7000 + moment);
    }
});

test('a stale end estimate does not keep polling a backup every second after its ad', async () => {
    const { scope, stream, lane } = backupFixture();
    scope.BackupPlayerTypes = ['mobile_feed'];
    const start = scope.Date.now();
    const reads = [];
    // At t=0 the ad ends in 0.5 s, then allow 2.5 s for live segments. The next answer still lists that old ad.
    const old = adTag.replace('ID=', 'START-DATE="' + new Date(start - 9500).toISOString() + '",DURATION=10,ID=');
    await scope.tablePollBackup(stream, lane, async () => {
        reads.push(scope.Date.now() - start);
        return new Response('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n' + old + commercial);
    });
    // One fast retry if the first live playlist is late, then normal polling.
    assert.deepEqual(reads, [0, 3000, 4000, 8000]);
});

test('cold ad-only opening: a dated unnumbered backup can supply the very first playlist', async () => {
    const { scope, stream, lane } = backupFixture();
    // Both streams have moments 20 and 21 at unrelated session positions. The first backup has unrelated dates.
    const opening = sessionList(100, 20, 2).replaceAll(',live\n', ',Amazon|fixture\n').replaceAll('/live-', '/ad-') + adTag;
    const reads = [];
    scope.setTimeout = () => {}; // hold further polls, opening must resolve on the second answer
    const text = await scope.processPlaylist(media, opening, async url => {
        reads.push(url);
        return new Response(url === 'mobile_feed' ? sessionList(500, 60, 2) : sessionList(800, 18, 5));
    });
    assert.deepEqual(reads, ['mobile_feed', 'site']);
    assert.equal(lane.backup?.playerType, 'site');
    assert.equal(sequenceOf(text), 100);
    assert.deepEqual(domains(text).map(([url]) => url), ['live-20.ts', 'live-21.ts']);
    assert.doesNotMatch(text, /TWITCH-LIVE-SEQUENCE/);
    assert.equal(stream.TableBackupNumbers, 2);
    assert.ok(scope.AdSegmentCache.has('https://fixture.invalid/ad-20.ts'));
    const back = await scope.processPlaylist(media, twitchList(102, 22, 3, 7000), scope.fetch);
    assert.match(back, /live-24\.ts/);
    assert.doesNotMatch(back, /ad-\d+\.ts/);
    assert.equal(sequenceOf(back), 100);
    assert.match(back, /TWITCH-LIVE-SEQUENCE:7020\n/);
});

test('a live segment without its number gets the in-line one, ad or cut before it', () => {
    const { scope } = engine();
    const live = n => '#EXTINF:2,live\nhttps://fixture.invalid/' + n + '.ts\n';
    const ad = '#EXTINF:2,Amazon|fixture\nhttps://fixture.invalid/ad.ts\n';
    const p = scope.tableParse('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-TWITCH-LIVE-SEQUENCE:40\n' + live(40) + ad + '#EXT-X-DISCONTINUITY\n' + live(42) +
        '#EXT-X-TWITCH-PREFETCH:https://fixture.invalid/43.ts\n');
    assert.deepEqual(Array.from(p.items, i => i.n), [40, null, 42, 43]);
    assert.equal(p.unnumberedLive, false);
    assert.equal(p.sessionNumbers, false);
    assert.equal(p.lastLive.n, 42);
});

test('a playlist without any of Twitch\'s numbers is numbered by its MEDIA-SEQUENCE position, ads in line', () => {
    const { scope } = engine();
    const page = scope.tableParse(sessionList(500, 10, 4, 2) + '#EXT-X-TWITCH-PREFETCH:https://fixture.invalid/live-14.ts\n');
    assert.deepEqual(Array.from(page.items, i => i.n), [500, 501, null, 503, 504]);
    assert.equal(page.unnumberedLive, false);
    assert.equal(page.sessionNumbers, true);
});

test('a backup numbered by its own session is moved onto the page\'s numbers by date, in a break', async () => {
    const { scope, stream, lane } = backupFixture();
    // The page: Twitch's numbers (moment + 7000), then the ad from moment 20.
    await scope.processPlaylist(media, twitchList(300, 14, 6, 7000), scope.fetch);
    lane.mainEdge = 7023;
    await scope.tablePollBackup(stream, lane, async url => new Response(sessionList(9, 18, 6)));
    assert.equal(lane.backup?.playerType, 'mobile_feed');
    assert.equal(lane.rows.get(7023)?.backup?.url, 'https://fixture.invalid/live-23.ts');
    assert.equal(lane.rows.get(7018)?.backup?.url, 'https://fixture.invalid/live-18.ts');
    assert.ok(![...lane.rows.keys()].some(n => n < 7000), 'no backup row left in its own numbers');
});

test('a backup whose dates match nothing the page listed is not used', async () => {
    const { scope, stream, lane } = backupFixture();
    await scope.processPlaylist(media, twitchList(300, 14, 6, 7000), scope.fetch);
    lane.mainEdge = 7023;
    scope.BackupPlayerTypes = ['mobile_feed'];
    // Its own numbers above the page's: taken as they are, they would raise the table's top far past the stream.
    await scope.tablePollBackup(stream, lane, async () => new Response(sessionList(90000, 400, 6)));
    assert.ok(![...lane.rows.values()].some(row => row.backup), 'nothing taken from it');
    assert.equal(lane.top, 7019);
});

test('the page losing Twitch\'s numbers, then getting them back: the numbers go on, no switch and no reload', async () => {
    const { scope, stream, lane } = engine();
    stream.TableActive = true;
    const out1 = await scope.processPlaylist(media, twitchList(300, 14, 3, 7000), scope.fetch);
    assert.match(out1, /#EXT-X-MEDIA-SEQUENCE:300\n/);
    // Lost: MEDIA-SEQUENCE 301 is moment 15, number 7015 as before.
    const lost = scope.tableParse(sessionList(301, 15, 4));
    const out2 = await scope.processPlaylist(media, sessionList(301, 15, 4), scope.fetch);
    assert.equal(lost.sessionNumbers, true);
    assert.equal(lane.rows.get(7018)?.main?.url, 'https://fixture.invalid/live-18.ts');
    assert.match(out2, /live-18\.ts\n?$/);
    // The player gets Twitch's live number only when the page has it.
    assert.match(out1, /#EXT-X-TWITCH-LIVE-SEQUENCE:7014\n/);
    assert.doesNotMatch(out2, /TWITCH-LIVE-SEQUENCE/);
    // Back: Twitch's numbers again, the same moments the same numbers.
    const out3 = await scope.processPlaylist(media, twitchList(303, 17, 4, 7000), scope.fetch);
    assert.match(out3, /#EXT-X-TWITCH-LIVE-SEQUENCE:\d+\n/);
    assert.equal(lane.numberShift, 0);
    assert.equal(lane.rows.get(7020)?.main?.url, 'https://fixture.invalid/live-20.ts');
    assert.equal(stream.TableLanes?.[media], lane, 'the same lane all along');
    assert.equal(scope.messages.filter(m => m.key === 'ReloadPlayer').length, 0);
});

test('a live segment that cannot be numbered is never blanked as an ad', () => {
    const { scope, lane } = engine();
    // A live segment before any numbered one, in a numbered playlist: no reference in line.
    const p = scope.tableParse('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n#EXTINF:2,live\nhttps://fixture.invalid/x.ts\n' +
        '#EXTINF:2,Amazon|fixture\nhttps://fixture.invalid/ad.ts\n#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-LIVE-SEQUENCE:9\n#EXTINF:2,live\nhttps://fixture.invalid/9.ts\n');
    assert.deepEqual(Array.from(p.items, i => i.n), [null, null, 9]);
    scope.tableAbsorbBlanks(lane, p, scope.Date.now());
    assert.equal(scope.AdSegmentCache.has('https://fixture.invalid/x.ts'), false);
    assert.equal(scope.AdSegmentCache.has('https://fixture.invalid/ad.ts'), true);
    // Without MEDIA-SEQUENCE nothing has a position: still never a live segment.
    const bare = scope.tableParse('#EXTM3U\n#EXTINF:2,live\nhttps://fixture.invalid/y.ts\n#EXTINF:2,Amazon|fixture\nhttps://fixture.invalid/ad2.ts\n');
    scope.tableAbsorbBlanks(lane, bare, scope.Date.now());
    assert.equal(scope.AdSegmentCache.has('https://fixture.invalid/y.ts'), false);
    assert.equal(scope.AdSegmentCache.has('https://fixture.invalid/ad2.ts'), true);
});

test('a stream without Twitch numbers is served by the table, with no switch of engine and no reload', async () => {
    const { scope, stream } = engine();
    scope.tablePollBackup = () => {};
    scope.BackupPlayerTypes = [];
    const raw = sessionList(40, 40, 3);
    assert.equal(await scope.processPlaylist(media, raw, scope.fetch), raw);
    assert.equal(typeof stream.TableLanes?.[media]?.mainK, 'number', 'observed by the table');
    const out = await scope.processPlaylist(media, sessionList(41, 41, 2, 1) + '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"\n', scope.fetch);
    assert.doesNotMatch(out, /ad-42\.ts/, 'the ad never reaches the player');
    assert.match(out, /live-41\.ts/);
    assert.ok(!scope.messages.some(m => m.key === 'ReloadPlayer'), 'no reload');
});

// Astra's review of 40.0.0 (14 Dec 2026): the look-ahead after Twitch's end of an ad is the live stream's only while
// nothing announces a new ad before it.
const endOfAd = (signal, hint) => {
    const at = k => '#EXT-X-PROGRAM-DATE-TIME:' + new Date(t0 + k * 2000).toISOString() + '\n';
    return '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:103\n' +
        '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="' + new Date(t0 + 203 * 2000).toISOString() + '",DURATION=6\n' +
        [203, 204, 205].map(k => at(k) + '#EXTINF:2,Amazon|fixture\nhttps://fixture.invalid/ad-' + k + '.ts\n').join('') +
        '#EXT-X-DATERANGE:ID="source-1",CLASS="twitch-stream-source",START-DATE="' + new Date(t0 + 206 * 2000).toISOString() + '",X-TV-TWITCH-STREAM-SOURCE="live"\n' +
        '#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-LIVE-SEQUENCE:206\n' + signal + '#EXT-X-TWITCH-PREFETCH:' + hint + '\n';
};
async function endOfAdServed(signal, hint) {
    const { scope, stream, lane } = engine();
    scope.tablePollBackup = () => {};
    scope.BackupPlayerTypes = [];
    await scope.processPlaylist(media, twitchList(100, 200, 3, 0), scope.fetch);
    scope.advance(2000);
    await scope.processPlaylist(media, twitchList(101, 201, 2, 0) + '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="' +
        new Date(t0 + 203 * 2000).toISOString() + '",DURATION=6\n#EXT-X-DISCONTINUITY\n#EXT-X-PROGRAM-DATE-TIME:' + new Date(t0 + 203 * 2000).toISOString() +
        '\n#EXTINF:2,Amazon|fixture\nhttps://fixture.invalid/ad-203.ts\n', scope.fetch);
    assert.equal(stream.IsShowingAd, true, 'the break is on');
    scope.advance(2000);
    const out = await scope.processPlaylist(media, endOfAd(signal, hint), scope.fetch);
    return { scope, lane, out };
}

test('the look-ahead after Twitch\'s end of an ad reaches the player during the break (the witness of the next test)', async () => {
    const live = 'https://fixture.invalid/live-206.ts';
    const { scope, lane, out } = await endOfAdServed('', live);
    assert.equal(lane.hints.get(206)?.main?.url, live);
    assert.match(out, /#EXT-X-TWITCH-PREFETCH:https:\/\/fixture\.invalid\/live-206\.ts/, out);
    assert.equal(scope.AdSegmentCache.has(live), false);
});

test('a look-ahead after Twitch\'s end of an ad is no longer the live stream\'s once a new ad, a cue, a cut or an ad address comes before it', async () => {
    const stitched = '#EXT-X-DATERANGE:ID="stitched-ad-2",CLASS="twitch-stitched-ad",START-DATE="' + new Date(t0 + 206 * 2000).toISOString() + '",DURATION=30\n';
    for (const [what, signal, hint] of [
        ['a new stitched ad', stitched, 'https://fixture.invalid/ad-206.ts'],
        ['a cue', '#EXT-X-CUE-OUT:30\n', 'https://fixture.invalid/ad-206.ts'],
        ['a second cut', '#EXT-X-DISCONTINUITY\n', 'https://fixture.invalid/ad-206.ts'],
        ['an ad address', '', 'https://fixture.invalid/adsquared/206.ts']]) {
        const { scope, lane, out } = await endOfAdServed(signal, hint);
        assert.equal(lane.hints.get(206), undefined, what + ': taken as live 206');
        // Whichever playlist the player gets (the table's, or the raw one when the table has nothing), it is blanked.
        assert.ok(scope.AdSegmentCache.has(hint), what + ': not blanked\n' + out);
        // Read on its own, the playlist does not end in Twitch's end of an ad.
        const parsed = scope.tableParse(endOfAd(signal, hint));
        const item = parsed.items.at(-1);
        assert.deepEqual([item.n, item.confirmed, item.afterLiveMark], [null, false, false], what);
    }
});

test('a stream without Twitch numbers that opens on an ad: blank video for the ad, then the live stream, no reload', async () => {
    const { scope, stream } = engine();
    scope.tablePollBackup = () => {};
    scope.BackupPlayerTypes = [];
    const ad = '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="' + new Date(t0 + 60 * 2000).toISOString() + '",DURATION=6\n';
    const ads = (ms, first, count, live = 0) => sessionList(ms, first, count + live, -1).split('#EXT-X-PROGRAM-DATE-TIME').map((part, k) =>
        k > 0 && k <= count ? part.replace('#EXTINF:2,live\nhttps://fixture.invalid/live-', '#EXTINF:2,Amazon|fixture\nhttps://fixture.invalid/ad-') : part).join('#EXT-X-PROGRAM-DATE-TIME') + ad;
    const outs = [];
    outs.push(await scope.processPlaylist(media, ads(60, 60, 3), scope.fetch));
    scope.advance(2000);
    outs.push(await scope.processPlaylist(media, ads(61, 61, 2, 1), scope.fetch));
    scope.advance(2000);
    outs.push(await scope.processPlaylist(media, ads(62, 62, 1, 2), scope.fetch));
    for (let k = 0; k < 4; k++) {
        scope.advance(2000);
        outs.push(await scope.processPlaylist(media, sessionList(63 + k, 63 + k, 3), scope.fetch));
    }
    // An ad file never plays as it is: it is left out, or it gets the blank video.
    for (const out of outs) for (const url of out.match(/https:\/\/fixture\.invalid\/ad-\d+\.ts/g) || []) {
        assert.ok(scope.AdSegmentCache.has(url), url + ' given unblanked:\n' + out);
    }
    // The live stream comes back, in order, to its newest segment.
    const last = outs.at(-1);
    assert.match(last, /live-68\.ts\n?$/, last);
    const lives = outs.flatMap(out => [...out.matchAll(/live-(\d+)\.ts/g)].map(m => Number(m[1])));
    assert.ok(lives.includes(63), 'the first live segment is given: ' + lives.join(','));
    assert.ok(!scope.messages.some(m => m.key === 'ReloadPlayer' && m.kind !== 'post-ad'), 'no reload: ' + JSON.stringify(scope.messages.filter(m => m.key === 'ReloadPlayer')));
    assert.equal(stream.IsShowingAd, false, 'the break is over');
});

test('volumechange during setSrc never calls a deleted player or takes an ad video for the viewer', () => {
    const { scope } = engine();
    const handlers = {};
    class Video { isConnected = true; muted = false; volume = 0.75; }
    const previous = new Video(), ad = new Video(), next = new Video();
    let staleReads = 0, reads = 0;
    const old = { core: {}, getHTMLVideoElement() {
        if (!this.core) { staleReads++; throw Error('Method called on deleted player instance'); }
        return previous;
    } };
    const state = { lastOwnVolumeChangeAt: 0, lastUserInputAt: 0, userMuteIntent: false };
    Object.assign(scope, {
        HTMLVideoElement: Video, UserInputWindowMs: 1500, playerBufferState: state,
        document: { addEventListener(type, fn) { handlers[type] = fn; } },
        getPlayerVideoElement: () => ad, playerForMonitoringBuffering: { player: old }
    });
    scope.trackUserInput();
    handlers.volumechange({ target: previous });
    assert.equal(state.ownVolume, 0.75);
    handlers.pointerdown({ target: { closest: () => ({}) } });
    old.core = null;
    previous.muted = ad.muted = next.muted = true;
    ad.volume = next.volume = 0.25;
    for (const target of [previous, ad, next]) handlers.volumechange({ target });
    assert.equal(staleReads, 0);
    assert.equal(state.userMuteIntent, false);
    assert.equal(state.ownVolume, 0.75);
    scope.playerForMonitoringBuffering = { player: { core: {}, getHTMLVideoElement() { reads++; return next; } } };
    previous.isConnected = false;
    handlers.volumechange({ target: previous });
    assert.equal(reads, 0);
    handlers.pointerdown({ target: { closest: () => ({}) } });
    handlers.volumechange({ target: next });
    assert.equal(reads, 1);
    assert.equal(state.userMuteIntent, true);
    assert.equal(state.ownVolume, 0.25);
});

test('React player lookup skips a deleted instance before its replacement and a disconnected root', () => {
    const { scope } = engine();
    const owner = player => ({ stateNode: { setPlayerActive() {}, props: { mediaPlayerInstance: player } } });
    const root = node => ({ isConnected: true, __reactContainer$test: { child: node } });
    const old = { core: {}, getHTMLVideoElement() { throw Error('deleted'); } };
    const first = owner({ playerInstance: old });
    const active = { core: {} };
    scope.cachedRootNode = null;
    let current = root(first);
    scope.document = { querySelector: () => current };
    assert.equal(scope.getPlayerAndState().player, old);
    delete old.core;
    assert.equal(scope.getPlayerAndState().player, null);
    first.sibling = owner({ playerInstance: active });
    assert.equal(scope.getPlayerAndState().player, active);
    current.isConnected = false;
    const replacement = { core: {} };
    current = root(owner(replacement));
    assert.equal(scope.getPlayerAndState().player, replacement);
});

// 40.0.11. The manager never accepts a worker-supplied network target.
test('mobile manager reuses the clicked master and serves only its Twitch variants anonymously', async () => {
    const {scope} = engine();
    const mediaUrl = 'https://video-weaver.test.ttvnw.net/v1/live.m3u8';
    const calls = [], worker = {}, click = {path:'/test'};
    Object.assign(scope, {URLSearchParams, _isNested:false, managedSessions:new WeakMap(),
        playerBufferState:{openingClick:click}, location:new URL('https://www.twitch.tv/previous'),
        GM_xmlhttpRequest:r => {
            calls.push(r);
            const responseText = r.method === 'POST' ? JSON.stringify({data:{
                streamPlaybackAccessToken:{value:'{}', signature:'sig'}
            }}) : r.url === mediaUrl ? playlist(100) : '#EXTM3U\n' + variant('1920x1080',60,mediaUrl) +
                variant('640x360',30,'https://cdn.invalid/file.m3u8');
            r.onload({status:200,responseText});
        }});
    const read = variant => scope.managerMobile(worker, {mobile:'test',id:55,variant});
    assert.equal((await read()).status,503);
    click.master = scope.managerMobile(click, {mobile:'test'}, true);
    await click.master;
    assert.equal(calls.length,2);
    scope.location.pathname = '/test';
    assert.equal((await read()).id,55);
    assert.equal((await read('https://cdn.invalid/file.m3u8')).status,503);
    assert.equal((await read(mediaUrl+'?extra=1')).status,503);
    assert.equal((await scope.managerMobile({}, {mobile:'test',variant:mediaUrl})).status,503);
    assert.equal((await read(mediaUrl)).body,playlist(100));
    assert.deepEqual(calls.map(r=>new URL(r.url).hostname),['gql.twitch.tv','usher.ttvnw.net','video-weaver.test.ttvnw.net']);
    assert.ok(calls.every(r=>r.anonymous && !r.headers.Authorization && r.redirect==='error'));
    assert.ok(calls[0].timeout+calls[1].timeout<=2800);
    assert.equal(JSON.parse(calls[0].data).variables.login,'test');
    scope.location.pathname='/changed';
    assert.equal((await read(mediaUrl)).status,503);
    assert.equal(calls.length,3);
});

test('public archive rejects stale, ended, interrupted, malformed and advertising lists', () => {
    const {scope} = engine();
    const text = '#EXTM3U\n#EXTINF:12.200,\n0.ts\n#EXTINF:10.000,\n1.ts\n#EXTINF:10.000,\n2.ts\n';
    const parse = (s, age=500) => scope.archiveTail(s, 1000, 33200+age);
    assert.equal(parse(text).tail.at(-1).file, '2.ts');
    const observed='#EXTM3U\n#EXTINF:11.084,\n610.ts\n#EXTINF:11.650,\n611.ts\n';
    const recent=scope.archiveTail(observed, 1000, 25734);
    assert.equal(recent.target,12);
    assert.equal(recent.age,2000);
    assert.equal(recent.tail.at(-1).file,'611.ts');
    assert.equal(parse(text).target,13);
    assert.equal(parse(text.replace('12.200','31.000')),null);
    assert.equal(parse(text,25000),null);
    assert.equal(parse(text,-5000),null);
    assert.equal(parse(text.replace('2.ts','10.ts')),null);
    assert.equal(parse(text.replace('2.ts','https://fixture.invalid/2.ts')),null);
    assert.equal(parse(text.replace('2.ts','2.mp4')),null);
    assert.equal(parse(text.replace('1.ts','../1.ts')),null);
    for(const bad of ['#EXT-X-ENDLIST','#EXT-X-GAP','#EXT-X-DATERANGE:ID="x"','#EXT-X-DISCONTINUITY',
        '#EXT-X-BYTERANGE:10','#EXT-X-KEY:METHOD=AES-128','#EXTINF:10,Amazon|fixture\n3.ts']) {
        assert.equal(parse(text+bad+'\n'),null,bad);
    }
    const mp4 = text.replace('#EXTM3U','#EXTM3U\n#EXT-X-MAP:URI="init-0.mp4"').replaceAll('.ts','.mp4');
    assert.equal(parse(mp4).map,'init-0.mp4');
    assert.equal(parse(mp4.replace('init-0','../init-0')),null);
});

test('a late opening still samples the page once in the last second of the retry budget',async()=>{
    for(const mode of ['video','late','empty','skipped','stale','second','busy','mobile','replaced']){
        const {scope,stream,lane,ad,small}=fastOpening();
        const now=scope.Date.now(),q=new Map(),reads=[];
        scope.setTimeout=(f,ms)=>{q.set(f,scope.Date.now()+ms);return f;};
        scope.clearTimeout=f=>q.delete(f);
        stream.Urls[media].Codecs='hev1';
        stream.ModifiedM3U8='avc-master';
        stream.IsShowingAd=lane.coldStart=lane.breakActive=lane.roundFoundNothing=true;
        stream.AdBreakStartedAt=now-(mode==='late'?18001:16800);
        stream.BackupSessionAdSince.mobile_feed=mode==='mobile'?0:now-11000;
        lane.mainSeenAt=now;
        lane.backupRounds=7;
        lane.pageChecks=9;
        lane.latePageChecks=mode==='skipped'?5:mode==='second'?2:4;
        lane.pageReturn={url:small,end:now-10800,checked:now-410};
        lane.backupWaitUntil=now+(mode==='busy'?700:2300);
        const until=lane.backupWaitUntil;
        let next;
        scope.tableOpenBackup=async()=>{next=scope.Date.now();stream.Retired=true;return false;};
        const poll=scope.tablePollBackup(stream,lane,async url=>{
            assert.equal(url,small);
            reads.push(scope.Date.now()-now);
            if(mode==='stale')lane.generation++;
            if(mode==='replaced')stream.AdBreakStartedAt++;
            return new Response(mode==='empty'?ad:playlist(100,14));
        });
        for(let i=0;i<32&&q.size;i++){
            const [f,t]=[...q].sort((a,b)=>a[1]-b[1])[0];
            q.delete(f);scope.advance(t-scope.Date.now());f();await new Promise(setImmediate);
        }
        await poll;
        assert.deepEqual(reads,['late','skipped','busy','mobile'].includes(mode)?[]:[200],mode);
        assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,Number(['video','second'].includes(mode)),mode);
        if(['empty','busy','late','mobile'].includes(mode))assert.equal(next,until,mode);
    }
});

test('a verified archive on an empty enhanced opening goes only to the matching AVC player',async()=>{
    for(const mode of ['video','av1','denied','different','redirect','retire','new','early','no-mobile','source',
        'missing','clean','sub','midroll','off','old','replaced','changed','other','wrong-height','live','prior']){
        const {scope,stream,lane:avc,get,queries,fetched}=archiveFixture(mode);
        const url='https://video-weaver.test.ttvnw.net/hevc.m3u8';
        const lane=scope.tableLane(stream,url),now=scope.Date.now();
        scope.StreamInfosByUrl[url]=stream;
        stream.Urls[url]={Codecs:mode==='av1'?'av01.0.08M.08':'hev1',Resolution:'2560x1440',FrameRate:60};
        stream.ModifiedM3U8=mode==='missing'?null:'#EXTM3U\n'+variant('1280x720',60,avc.url);
        Object.assign(lane,{coldStart:true,breakActive:true,mainSeenAt:now,mainMs:0,roundFoundNothing:mode!=='early',
            mobileAd:mode!=='no-mobile',discSeq:0});
        if(mode==='clean')lane.top=11;
        if(mode==='sub')stream.ViewerAdFree=true;
        if(mode==='midroll')stream.IsMidroll=true;
        if(mode==='off')stream.OpeningArchiveAllowed=false;
        if(mode==='source')stream.Urls[avc.url].Codecs='hev1';
        if(mode==='prior')stream.IsUsingModifiedM3U8=true;
        scope.prepareOpeningArchive(stream,lane,async address=>{
            const result=await get(address);
            if(fetched.length===2){
                if(mode==='replaced')stream.AdBreakStartedAt++;
                if(mode==='old')scope.advance(30000);
                if(mode==='changed')lane.generation++;
                if(mode==='live')stream.OpeningVideoSent=true;
                if(mode==='other')scope.StreamInfosByUrl[avc.url]=null;
            }
            return result;
        });
        await new Promise(setImmediate);
        const ok=['video','av1','wrong-height'].includes(mode);
        assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,Number(ok),mode);
        assert.equal(scope.openingArchiveWindow(stream,lane,scope.Date.now()),null,mode);
        assert.equal(stream.ArchiveServed,false,mode);
        if(['early','no-mobile','source','missing','clean','sub','midroll','off','prior'].includes(mode))assert.equal(queries.length,0,mode);
        if(!ok)continue;
        assert.equal(fetched.length,2);
        if(mode==='wrong-height')stream.Urls[avc.url].Resolution='640x360';
        scope.prepareOpeningArchive(stream,avc,get);
        const text=scope.openingArchiveWindow(stream,avc,scope.Date.now());
        if(mode==='wrong-height'){assert.equal(text,null);continue;}
        assert.match(text,/720\/1\.ts/);
        assert.equal(fetched.length,2,'no second request for the same segment window');
        assert.equal(queries.length,2);
        avc.top=42;
        assert.equal(scope.openingArchiveWindow(stream,avc,scope.Date.now()),null);
    }
});

test('a cold enhanced player can use the page HD rendition after an empty round without waiting for it',async()=>{
    for(const mode of ['video','tail','av1','mobile','no-mobile','ad','ended','stale','error','invalid','wrong-codec',
        'missing','orphan','changed','superseded','sent','new-break','new-player','retired']){
        const {scope,stream,lane,small,ad}=fastOpening();
        const hd='https://video-weaver.test.ttvnw.net/hd.m3u8';
        Object.assign(stream.Urls[media],{Url:media,Codecs:mode==='av1'?'av01.0.13M.08':'hev1',Resolution:'2560x1440'});
        scope.StreamInfosByUrl[small]=stream;
        if(mode!=='orphan')scope.StreamInfosByUrl[hd]=stream;
        stream.ResolutionList.push(stream.Urls[hd]={Url:hd,Resolution:'1920x1080',Codecs:mode==='wrong-codec'?'hev1':'avc1.4d',FrameRate:60});
        stream.ModifiedM3U8='#EXTM3U\n'+variant('640x360',30,small)+(mode==='missing'?'':variant('1920x1080',60,hd));
        let send,hdReads=0;
        const fetch=async u=>{
            if(u===hd){hdReads++;return new Promise(resolve=>{send=resolve;});}
            if(u==='mobile_feed'){
                if(mode==='mobile')return new Response(playlist(100,14));
                if(mode==='no-mobile')return new Response('',{status:503});
            }
            return new Response(ad);
        };
        const first=scope.processPlaylist(media,ad,fetch);
        await new Promise(setImmediate);
        const switches=()=>scope.messages.filter(m=>m.kind==='codec-avc').length;
        if(['mobile','no-mobile','wrong-codec','missing','orphan'].includes(mode)){
            assert.equal(hdReads,0,mode);
            assert.equal(switches(),Number(mode==='mobile'),mode);
            continue;
        }
        assert.equal(hdReads,1,mode);
        assert.equal(lane.backupRounds,1,mode);
        assert.equal(switches(),0,mode);
        if(mode==='retired')scope.retireStream(stream);
        if(mode==='changed')stream.ModifiedM3U8+='#changed\n';
        if(mode==='new-break')stream.AdBreakStartedAt++;
        if(mode==='new-player')scope.StreamInfos.test={};
        if(mode==='superseded')scope.StreamInfosByUrl[hd]={};
        if(mode==='sent')stream.OpeningVideoSent=true;
        const tail=ad+'#EXT-X-TWITCH-LIVE-SEQUENCE:101\n#EXTINF:2,live\nhttps://fixture.invalid/101.ts\n';
        const body=({ad,tail,ended:playlist(100)+'#EXT-X-ENDLIST\n',stale:playlist(100)+adTag+commercial,invalid:'oops'})[mode]||playlist(100);
        send(new Response(body,{status:mode==='error'?503:200}));
        await new Promise(setImmediate);
        const ok=['video','tail','av1'].includes(mode);
        assert.equal(switches(),Number(ok),mode);
        assert.doesNotMatch(await first,/Amazon|\.ts/,mode);
        if(ok){
            const result=await scope.processPlaylist(hd,body,fetch);
            assert.match(result,/fixture\.invalid\/10\d\.ts/,mode);
            assert.doesNotMatch(result,/Amazon|ad\.ts/,mode);
            assert.equal(switches(),1);
        }
    }
});

function archiveFixtureRequest(value) {
    // The live fixtures also pass relative source names such as "mobile_feed".
    const url=new URL(value,'https://fixture.invalid');
    if(url.origin==='https://usher.ttvnw.net' && url.pathname==='/vod/91.m3u8')return 'master';
    if(url.origin==='https://test.cloudfront.net')return 'media';
    return null;
}

test('only the archive fixture origins select the mock VOD responses',()=>{
    assert.equal(archiveFixtureRequest('https://usher.ttvnw.net/vod/91.m3u8?x=1'),'master');
    assert.equal(archiveFixtureRequest('https://test.cloudfront.net/720/list.m3u8'),'media');
    for(const input of ['mobile_feed','https://fixture.invalid/vod/91.m3u8',
        'https://test.cloudfront.net.invalid/list.m3u8','https://fixture.invalid/?next=test.cloudfront.net',
        'http://test.cloudfront.net/720/list.m3u8','https://usher.ttvnw.net/vod/92.m3u8']){
        assert.equal(archiveFixtureRequest(input),null,input);
    }
});

test('when every live source advertises, the enhanced player reloads once, reads AVC and returns to live',async()=>{
    for(const mode of ['video','denied','different','offline','mobile','late-mobile','retired']){
        const {scope,stream,lane,get,queries,fetched}=archiveFixture(mode);
        const hd=lane.url,url='https://video-weaver.test.ttvnw.net/1440.m3u8';
        stream.IsShowingAd=false;
        stream.TableLanes=Object.create(null);
        stream.Urls[hd].Url=hd;
        stream.ResolutionList.push(stream.Urls[url]={Url:url,Codecs:'hev1',Resolution:'2560x1440',FrameRate:60});
        scope.StreamInfosByUrl[url]=stream;
        stream.ModifiedM3U8='#EXTM3U\n'+variant('1280x720',60,hd);
        const ad='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n'+adTag.trimEnd()+',X-TV-TWITCH-AD-ROLL-TYPE="PREROLL"\n'+commercial.repeat(3);
        const seen=new Set();
        scope.openBackupSession=async(info,type)=>{
            info.BackupSessionStartedAt[type]=scope.Date.now();
            return info.BackupEncodingsM3U8Cache[type]='#EXTM3U\n'+variant('1280x720',60,type);
        };
        const fetch=async u=>{
            if(archiveFixtureRequest(u)){
                if(mode==='retired')scope.retireStream(stream);
                if(mode==='late-mobile')stream.OpeningVideoSent=true;
                if(mode==='offline')return new Response('',{status:404});
                return get(u);
            }
            seen.add(u);
            return new Response(mode==='mobile'&&u==='mobile_feed'?playlist(100,14):ad);
        };
        const first=scope.processPlaylist(url,ad,fetch);
        await new Promise(setImmediate);
        const before=scope.messages.filter(m=>m.kind==='codec-avc');
        assert.equal(before.length,Number(mode==='video'||mode==='mobile'),mode);
        if(mode==='mobile'){assert.equal(queries.length,0);continue;}
        assert.ok(seen.has('mobile_feed')&&seen.size>2,mode);
        assert.equal(queries.length,mode==='different'?1:2,mode);
        assert.doesNotMatch(await first,/Amazon|\.ts/);
        if(mode!=='video')continue;
        assert.equal(stream.ArchiveServed,false);
        const window=await scope.processPlaylist(hd,ad,fetch);
        assert.match(window,/720\/1\.ts/);
        assert.doesNotMatch(window,/Amazon|ad\.ts/);
        assert.equal(fetched.length,2);
        assert.equal(stream.ArchiveServed,true);
        const live=await scope.processPlaylist(hd,playlist(110,6),fetch);
        assert.match(live,/fixture\.invalid\/\d+\.ts/);
        assert.match(live,/#EXT-X-DISCONTINUITY\n/);
        assert.doesNotMatch(live,/Amazon|ad\.ts|cloudfront/);
        assert.equal(scope.messages.filter(m=>m.kind==='codec-avc').length,1);
        scope.retireStream(stream);
    }
});

function archiveFixture(change='') {
    const {scope,stream}=engine(), now=scope.Date.now();
    const url='https://video-weaver.test.ttvnw.net/live.m3u8';
    const lane=scope.tableLane(stream,url), queries=[], fetched=[], timers=new Map();
    const options={Codecs:'avc1.4d', Resolution:'1280x720', FrameRate:60};
    stream.ResolutionList.push(stream.Urls[url]=options);
    scope.StreamInfosByUrl[url]=stream;
    scope.tableBreakStarted(stream, '"PREROLL"', now);
    Object.assign(lane,{coldStart:true, breakActive:true, mainSeenAt:now, mainMs:0, mobileAd:true, discSeq:0});
    scope.URLSearchParams=URLSearchParams;
    scope.setTimeout=(fn,ms)=>{timers.set(fn,ms);return fn;};
    scope.clearTimeout=fn=>timers.delete(fn);
    scope.gqlRequest=async (body,anon,channel)=>{
        queries.push([!!body.query,anon,channel]);
        if(change==='retire')scope.retireStream(stream);
        if(change==='live')lane.top=32;
        if(change==='variant')lane.generation++;
        if(change==='new')scope.StreamInfos.test={};
        const vod={id:'91',broadcastType:'ARCHIVE',broadcast:{id:change==='different'?'wrong':'abc'}};
        const live={id:'abc',createdAt:new Date(now-23000).toISOString(),archiveVideo:vod};
        const value=JSON.stringify({authorization:{forbidden:change==='denied'}});
        return {json:async()=>({data:body.query?{user:{stream:live}}:{videoPlaybackAccessToken:{signature:'sig',value}}})};
    };
    const get=async u=>{
        fetched.push(u);
        const host=change==='redirect'?'other.invalid':'test.cloudfront.net';
        return new Response(archiveFixtureRequest(u)==='master'?'#EXTM3U\n'+variant('1920x1080',60,'https://test.cloudfront.net/large.m3u8')+
            (change==='dual'?variant('640x360',30,'https://test.cloudfront.net/360/list.m3u8'):'')+
            variant('1280x720',60,'https://'+host+'/720/list.m3u8'):
            (change==='late'&&fetched.length===2?'#EXTM3U\n':'#EXTM3U\n#EXTINF:10,\n0.ts\n#EXTINF:10,\n1.ts\n'));
    };
    return {scope,stream,lane,queries,fetched,timers,get};
}

test('archive is provisional and may never outrank a live response, a new channel or a denied token',async()=>{
    for(const change of ['different','denied','redirect','retire','new','live','variant','ad-free','midroll','off','clean','hevc']) {
        const {scope,stream,lane,queries,fetched,get}=archiveFixture(change);
        if(change==='ad-free')stream.ViewerAdFree=true;
        if(change==='midroll')stream.IsMidroll=true;
        if(change==='off')stream.OpeningArchiveAllowed=false;
        if(change==='hevc')stream.Urls[lane.url].Codecs='hev1';
        if(change==='clean')lane.top=42;
        scope.prepareOpeningArchive(stream,lane,get);
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(scope.openingArchiveWindow(stream,lane,scope.Date.now()),null,change);
        assert.equal(fetched.length,change==='redirect'?1:0,change);
        if(['ad-free','midroll','off','clean','hevc'].includes(change))assert.equal(queries.length,0);
        else assert.equal(queries.length,['denied','redirect'].includes(change)?2:1,change);
    }
});

test('a fast clean mobile answer stops the archive before a token or video is requested',async()=>{
    const {scope,stream,lane,queries,fetched,timers,get}=archiveFixture();
    lane.mobileAd=false;
    scope.prepareOpeningArchive(stream,lane,get);
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(queries,[[true,true,'test']]);
    assert.equal(fetched.length,0);
    lane.top=100;
    const retry=[...timers].find(([,delay])=>delay===500);
    retry[0]();
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(queries,[[true,true,'test']]);
    assert.equal(fetched.length,0);
});

test('a verified archive wakes the empty player without waiting for the mobile probe to fail',async()=>{
    const {scope,stream,lane,queries,fetched,timers,get}=archiveFixture();
    lane.mobileAd=false;
    lane.roundFoundNothing=false;
    let wakes=0;
    lane.finishOpening=()=>{wakes++};
    scope.prepareOpeningArchive(stream,lane,get);
    scope.prepareOpeningArchive(stream,lane,get);
    await new Promise(setImmediate);
    assert.deepEqual(queries,[[true,true,'test']]);
    assert.equal(fetched.length,0);
    const fire=[...timers].find(([,delay])=>delay===500)[0];
    scope.advance(500);
    fire();
    await new Promise(setImmediate);
    assert.equal(wakes,1);
    assert.match(scope.openingArchiveWindow(stream,lane,scope.Date.now()),/720\/1\.ts/);
    lane.top=100;
    assert.equal(scope.openingArchiveWindow(stream,lane,scope.Date.now()),null,'available live wins');
});

test('simultaneous 360p and Source share the archive master but not rendition selection or segment queues', async()=>{
    const {scope,stream,lane,queries,fetched,get}=archiveFixture('dual');
    const url='https://video-weaver.test.ttvnw.net/large.m3u8';
    const hd=scope.tableLane(stream,url);
    stream.ResolutionList.push(stream.Urls[url]={Codecs:'avc1.4d', Resolution:'1920x1080', FrameRate:60});
    scope.StreamInfosByUrl[url]=stream;
    Object.assign(hd,{coldStart:true,breakActive:true,mainSeenAt:scope.Date.now(),mainMs:0,mobileAd:true,discSeq:0});
    stream.Urls[lane.url].Resolution='640x360';
    scope.prepareOpeningArchive(stream,lane,get);
    scope.prepareOpeningArchive(stream,hd,get);
    await new Promise(setImmediate);
    assert.deepEqual(queries,[[true,true,'test'],[false,true,'test']]);
    assert.equal(fetched.filter(x=>x.includes('/vod/')).length,1);
    assert.notEqual(lane.archive.queue,hd.archive.queue);
    assert.match(scope.openingArchiveWindow(stream,lane,scope.Date.now()),/360\/1\.ts/);
    assert.match(scope.openingArchiveWindow(stream,hd,scope.Date.now()),/cloudfront\.net\/1\.ts/);
    assert.equal(scope.messages.filter(x=>x.delayed).length,1);
    scope.tableBreakEnded(stream,scope.Date.now());
    assert.equal(stream.OpeningArchiveMaster,null);
    assert.equal(scope.openingArchiveWindow(stream,lane,scope.Date.now()),null);
});

test('a failed archive exposes a short diagnostic only, never raw errors, addresses or tokens',async()=>{
    for (const [mode,reason] of [['denied','access'],['different','archive'],['redirect','format']]){
        const {scope,stream,lane,get}=archiveFixture(mode);
        scope.prepareOpeningArchive(stream,lane,get);
        await new Promise(setImmediate);
        const messages=scope.messages.filter(x=>x.key==='OpeningVideoPending');
        assert.equal(messages.length,1,mode);
        assert.equal(messages[0].archive,reason,mode);
        assert.doesNotMatch(JSON.stringify(messages),/https|token|signature|m3u8/i);
    }
});

test('archive HTTP denials stop at once, stale or temporary failures keep their bounded retry',async()=>{
    for(const level of ['master','media'])for(const status of [401,403,404,429,503]){
        const {scope,stream,lane,get,timers}=archiveFixture();
        let hits=0;
        const fetch=async u=>{
            if(u.includes('/vod/')!==(level==='master'))return get(u);
            hits++;
            return new Response('private response body',{status});
        };
        scope.prepareOpeningArchive(stream,lane,fetch);
        await new Promise(setImmediate);
        const retry=level==='media'&&status===503;
        assert.equal(timers.size,Number(retry),level+' '+status);
        for(let i=0;i<2&&timers.size;i++){
            const [fn,ms]=timers.entries().next().value;
            timers.delete(fn);
            assert.equal(ms,1200);
            scope.advance(ms);
            fn();
            await new Promise(setImmediate);
        }
        assert.equal(hits,retry?3:1);
        assert.equal(timers.size,0);
        const messages=scope.messages.filter(x=>x.key==='OpeningVideoPending');
        assert.equal(messages.length,1);
        assert.equal(messages[0].archive,[401,403].includes(status)?'access':'network',level+' '+status);
        assert.doesNotMatch(JSON.stringify(messages),/private|https|token|signature|m3u8/i);
        assert.equal(scope.openingArchiveWindow(stream,lane,scope.Date.now()),null);
    }
});

test('Mawkzy: a backup listing only old video before its ads cannot win a cold opening',async()=>{
    for(const mode of ['old','new-tail','warm','other-codec']){
        const {scope,stream,lane,ad}=fastOpening();
        const now=scope.Date.now();
        scope.tableBreakStarted(stream,'"PREROLL"',now-12000);
        stream.IsUsingModifiedM3U8=mode==='other-codec';
        Object.assign(lane,{coldStart:mode!=='warm',breakActive:true,mainSeenAt:now,backupRounds:6,
            backup:{url:'source',resolution:'1280x720',playerType:'site',lastLive:null,advancedAt:now}});
        scope.tableOpenBackup=async()=>false;
        let requests=0;
        const old=playlist(13692,1)+adTag+commercial.repeat(12);
        const tail='#EXT-X-TWITCH-LIVE-SEQUENCE:13705\n#EXTINF:2,live\nhttps://fixture.invalid/13705.ts\n';
        scope.tablePollBackup(stream,lane,async url=>{
            requests++;
            return new Response(url==='source'?old+(mode==='new-tail'?tail:''):ad);
        });
        await new Promise(setImmediate);
        assert.equal(requests,1);
        assert.equal(lane.top,mode==='new-tail'?13705:mode==='warm'?13692:null,mode);
        assert.ok(stream.BackupSessionAdSince.site,mode);
        stream.Retired=true;
    }
});

test('Mawkzy: old live segments appearing after an empty pre-roll cannot confirm a start',async()=>{
    for(const mode of ['old','midroll-label','new-tail','backup','already-playing']){
        const {scope,stream,lane,ad}=fastOpening();
        scope.tablePollBackup=()=>{};
        const read=text=>scope.processPlaylist(media,text,()=>assert.fail('unexpected fetch'));
        if(mode==='already-playing'){
            await read(playlist(13562,2));
        }else{
            assert.doesNotMatch(await read(ad),/\.ts|Amazon/);
            assert.equal(lane.coldStart,true);
        }
        scope.advance(30000);
        const tag=mode==='midroll-label'?adTag.trim()+',X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"\n':adTag;
        const old=playlist(13563,2)+tag+commercial.repeat(15);
        const tail='#EXT-X-TWITCH-LIVE-SEQUENCE:13580\n#EXTINF:2,live\nhttps://fixture.invalid/13580.ts\n';
        const text=await read(mode==='new-tail'?old+tail:old);
        const ready=()=>scope.messages.filter(m=>m.key==='OpeningVideoReady').length;
        if(mode==='already-playing'){
            assert.equal(lane.top,13564);
            assert.equal(lane.coldStart,false);
            continue;
        }
        if(mode==='new-tail'){
            assert.match(text,/13580\.ts/);
            assert.equal(ready(),1);
            continue;
        }
        assert.equal(lane.mainEdge,13579,mode);
        assert.equal(lane.top,null,mode);
        assert.doesNotMatch(text,/\.ts|Amazon/);
        assert.equal(ready(),0);
        if(mode==='backup')scope.tableAbsorb(lane,scope.tableParse(playlist(13578,2)),'backup');
        const live=await read(mode==='backup'?old:old+tail);
        assert.match(live,mode==='backup'?/13579\.ts/:/13580\.ts/);
        assert.doesNotMatch(live,/1356[34]\.ts|ad\.ts|Amazon/);
        assert.equal(ready(),1);
    }
});

test('Kaokor: the archive must not hand over to a pre-ad prefix or a stale backup followed by blanks',async()=>{
    for (const mode of ['page','backup','stale','expired','recent','return','clean','normal']){
        const {scope,stream,lane,get}=archiveFixture();
        const now=scope.Date.now();
        if(mode!=='normal'){
            scope.prepareOpeningArchive(stream,lane,get);
            await new Promise(setImmediate);
            assert.match(scope.openingArchiveWindow(stream,lane,now),/720\/1\.ts/);
        }
        const mixed=playlist(9840,1)+adTag+commercial.repeat(14);
        const page=scope.tableParse(mixed);
        scope.tableAbsorbBlanks(lane,page,now);
        assert.equal(lane.mainEdge,9854);
        const source=mode==='page'||mode==='return'?'main':'backup';
        if(mode==='expired')lane.archive.expiry=now;
        const body=mode==='stale'||mode==='expired'?playlist(9838):mode==='recent'?playlist(9851):
            mode==='clean'?playlist(9852):mode==='return'?mixed+
            '#EXT-X-TWITCH-LIVE-SEQUENCE:9855\n#EXTINF:2,live\nhttps://fixture.invalid/9855.ts\n':mixed;
        const parsed=scope.tableParse(body);
        scope.tableAbsorb(lane,parsed,source,source);
        const result=scope.tableServe(stream,lane,now,true);
        if(mode==='normal'){
            assert.match(result.text,/9840\.ts/);
        }else if(['page','backup','stale'].includes(mode)){
            assert.equal(lane.top,null,mode);
            assert.equal(result,null,mode);
            assert.match(scope.openingArchiveWindow(stream,lane,now),/720\/1\.ts/);
            scope.tableAbsorb(lane,scope.tableParse(playlist(9853)),'main');
            const next=scope.tableServe(stream,lane,now,true);
            assert.equal(next.lo,9855);
            assert.equal(sequenceOf(next.text),1);
            assert.equal(next.used.blank,0);
            assert.doesNotMatch(next.text,/ad\.ts|9840\.ts|cloudfront/);
        }else{
            assert.equal(result.lo,mode==='expired'?9840:mode==='recent'?9853:mode==='clean'?9854:9855,mode);
            assert.equal(result.used.blank,0);
            assert.equal(sequenceOf(result.text),1);
        }
    }
});

test('Kaokor: the backup must reach the playable range before the player leaves the archive',async()=>{
    for (const mode of ['ahead','mixed','overlap','limit']){
        const {scope,stream,lane,get}=archiveFixture();
        const now=scope.Date.now();
        if(mode==='limit')stream.AdBreakStartedAt=now-64500;
        scope.prepareOpeningArchive(stream,lane,get);
        await new Promise(setImmediate);
        const archive=scope.openingArchiveWindow(stream,lane,now);
        assert.match(archive,/720\/1\.ts/);
        const page=playlist(9840,1)+adTag+commercial.repeat(14);
        const read=()=>thisTurn(scope.serveLiveTable(lane.url,page,get,stream,scope.tableParse(page)));
        lane.backupPolling=lane.backupDelivered=true;
        assert.equal(await read(),archive,mode);
        assert.equal(lane.mainEdge,9854);
        if(mode==='limit')scope.advance(600);
        const mixed=page+playlist(9855,2).replace(/^.*\n.*\n/,'');
        const body=mode==='mixed'?mixed:mode==='overlap'?playlist(9853,4):mode==='limit'?playlist(9838):playlist(9855);
        lane.backupPolling=false;
        lane.backup={playerType:'mobile_feed',resolution:'1280x720',lastLive:null,advancedAt:now,
            url:'https://fixture.invalid/backup.m3u8',firstRead:Promise.resolve({status:200,body})};
        scope.tablePollBackup(stream,lane,get);
        await new Promise(setImmediate);
        const next=await read();
        const ready=mode==='limit'||mode==='overlap';
        assert.equal(scope.messages.filter(m=>m.key==='ArchiveReturn').length,Number(ready),mode);
        if(ready){
            assert.match(next,mode==='limit'?/9840\.ts/:/9854\.ts/,mode);
            assert.equal(sequenceOf(next),1);
        }else{
            assert.equal(next,archive,mode);
            assert.equal(lane.top,null,mode);
        }
        assert.doesNotMatch(next,/Amazon|ad\.ts|9855\.ts/);
        stream.Retired=true;
    }
});

test('one public archive serves current video and hands the next number to the live edge',async()=>{
    for(const change of ['','late']){
        const {scope,stream,lane,queries,fetched,timers,get}=archiveFixture(change);
        scope.prepareOpeningArchive(stream,lane,get);
        scope.prepareOpeningArchive(stream,lane,get);
        await new Promise(resolve=>setImmediate(resolve));
        if(change==='late'){
            assert.equal(scope.openingArchiveWindow(stream,lane,scope.Date.now()),null);
            scope.advance(1200);
            const retry=[...timers].find(([,delay])=>delay===1200);
            retry[0]();
            await new Promise(resolve=>setImmediate(resolve));
        }
        assert.deepEqual(queries,[[true,true,'test'],[false,true,'test']]);
        assert.equal(fetched[1],'https://test.cloudfront.net/720/list.m3u8');
        const text=scope.openingArchiveWindow(stream,lane,scope.Date.now());
        assert.match(text,/#EXT-X-TARGETDURATION:10\n/);
        assert.match(text,/https:\/\/test\.cloudfront\.net\/720\/1\.ts/);
        assert.doesNotMatch(text,/0\.ts|Amazon/);
        assert.equal(sequenceOf(text),0);
        assert.equal(scope.openingArchiveWindow(stream,lane,scope.Date.now()),text);
        assert.equal(scope.messages.filter(m=>m.delayed).length,1);
        assert.equal(scope.openingArchiveWindow(stream,lane,scope.Date.now()+25001),null);
        const parsed=scope.tableParse(playlist(600,4));
        scope.tableAbsorb(lane,parsed,'main','test');
        lane.mainEdge=603;
        const result=scope.tableServe(stream,lane,scope.Date.now(),true);
        assert.equal(sequenceOf(result.text),1);
        assert.equal(result.lo,603);
        assert.match(result.text,/#EXT-X-DISCONTINUITY\n/);
        assert.doesNotMatch(result.text,/#EXT-X-DISCONTINUITY-SEQUENCE:/);
        assert.doesNotMatch(result.text,/cloudfront|Amazon|602\.ts/);
        assert.equal(scope.tableServe(stream,lane,scope.Date.now(),true).text,result.text);
        const more=scope.tableParse(playlist(604,20));
        scope.tableAbsorb(lane,more,'main','test');
        lane.mainEdge=623;
        const after=scope.tableServe(stream,lane,scope.Date.now(),true);
        assert.match(after.text,/#EXT-X-DISCONTINUITY-SEQUENCE:1\n/);
        assert.doesNotMatch(after.text,/#EXT-X-DISCONTINUITY\n/);
        assert.equal(scope.tableServe(stream,lane,scope.Date.now(),true).text,after.text);
    }
});

test('after the archive, follow a new buffered live range once and respect player changes or manual input',()=>{
    for(const change of ['play','pause','input','new','stale','worker','route','hidden','short','hole','thin']){
        const {scope}=engine();
        let timer, end=12;
        const video={currentTime:3,readyState:4,isConnected:true,
            buffered:{length:1,start:()=>0,end:()=>end}};
        const worker={}, player={core:{worker},getHTMLVideoElement:()=>video};
        Object.assign(scope,{location:new URL('https://www.twitch.tv/test'),playerBufferState:{},
            getPlayerAndState:()=>({player}),isPageHidden:()=>change==='hidden',setTimeout:fn=>{timer=fn;}});
        scope.followArchiveReturn(worker,'test');
        if(change==='pause')video.paused=true;
        if(change==='input')scope.playerBufferState.lastUserInputAt=scope.Date.now()+1;
        if(change==='new')scope.playerBufferState.openingClick={};
        if(change==='route')scope.location.pathname='/other';
        if(change==='worker')player.core.worker={};
        if(change==='short')video.currentTime=10;
        if(change==='hole'||change==='thin'){
            video.readyState=2;
            video.buffered={length:2,start:i=>i?14:0,end:i=>i?end:3};
        }
        if(change!=='stale')end=15;
        if(change==='thin')end=14.25;
        timer();
        assert.equal(video.currentTime,change==='play'?13.5:change==='short'?10:change==='hole'?14.05:3,change);
    }
});
