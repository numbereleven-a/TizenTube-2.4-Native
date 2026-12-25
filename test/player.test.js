'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
function load(file, extra = {}) {
    const context = vm.createContext({...extra});
    vm.runInContext(fs.readFileSync(file,'utf8'),context);
    return context;
}
test('HLS proxy answers an expired path instead of occupying a native connection slot',()=>{
    const messages=[];
    const c=load('app/hls-proxy.js',{ArrayBuffer,NativeNet:{request:()=>assert.fail('unexpected fetch')},document:{createElement:()=>{const a={};Object.defineProperty(a,'href',{get:()=>a.url,set:value=>{const u=new URL(value);a.url=u.href;a.protocol=u.protocol;a.hostname=u.hostname;}});return a;}}});
    c.HlsProxy.start({postMessage:m=>messages.push(m)},'https://manifest.googlevideo.com/index.m3u8','synthetic',()=>{});
    c.HlsProxy.receive({type:'hls-ready',code:0,port:1234,secret:'synthetic'});
    c.HlsProxy.receive({type:'hls-request',id:7,path:'expired'});
    assert.equal(messages.at(-1).type,'hls-response');assert.equal(messages.at(-1).id,7);assert.equal(messages.at(-1).status,502);
});
test('SponsorBlock merges overlaps and waits for the native seek to complete',()=>{
    let reply, seeks=[];
    const c=load('app/sponsorblock.js',{NativeNet:{request:(url,opts,cb)=>{reply=cb;}}});
    const sb=new c.SponsorBlock(t=>seeks.push(t));
    sb.load('synthetic01',1,()=>1,()=>{});
    reply(null,JSON.stringify([
        {actionType:'skip',segment:[5,10]}, {actionType:'skip',segment:[8,15]},
        {actionType:'skip',segment:[-1,20]}, {actionType:'skip',segment:[30,29]}
    ]),200);
    sb.tick(5.2,60,false); sb.tick(5.7,60,false); sb.tick(15,60,true); sb.tick(15,60,false);
    assert.deepEqual(seeks,[15]);
    // Keyframe-aligned landing before target (inside [target-0.75, target-0.15)) must not trigger an infinite re-seek loop.
    sb.tick(6,60,false); assert.deepEqual(seeks,[15,15]);
    sb.tick(11.0,60,false); sb.tick(14.3,60,false); sb.tick(14.6,60,false); sb.tick(14.8,60,false); sb.tick(15.1,60,false);
    assert.deepEqual(seeks,[15,15]);
    sb.tick(6,60,false); sb.tick(2,60,false); sb.tick(6,60,false); assert.deepEqual(seeks,[15,15,15,15]); // backward jump clears waiting
    sb.reset(); sb.segments=[{start:1,end:10}]; sb.tick(2,0,false); assert.deepEqual(seeks,[15,15,15,15]); // unknown duration does not seek negative
});
test('SponsorBlock ignores an obsolete video response, disabled late replies, and clears prior segments on 404',()=>{
    let reply, calls=0;
    const c=load('app/sponsorblock.js',{NativeNet:{request:(u,o,cb)=>reply=cb}});
    const sb=new c.SponsorBlock(()=>calls++);
    sb.load('synthetic01',1,()=>2,()=>{throw Error('obsolete response');});
    reply(null,'[]',200); assert.equal(sb.segments.length,0);
    sb.segments=[{start:1,end:5}];
    sb.load('synthetic02',2,()=>2,(error,count)=>{assert.equal(error,null);assert.equal(count,0);});
    reply('HTTP 404','',404); assert.equal(sb.segments.length,0); sb.tick(1,20,false);assert.equal(calls,0);
    // Disabling SponsorBlock while fetch is in flight drops the late response.
    let lateCalled=false;
    sb.load('synthetic03',3,()=>3,()=>{lateCalled=true;});
    sb.enabled=false;
    reply(null,JSON.stringify([{actionType:'skip',segment:[2,10]}]),200);
    assert.equal(lateCalled,false);assert.equal(sb.segments.length,0);
});
test('SponsorBlock requests only selected categories and avoids requests when none are enabled',()=>{
    const requests=[],seeks=[];
    const c=load('app/sponsorblock.js',{NativeNet:{request:(url,options,cb)=>requests.push({url,cb})}});
    const sb=new c.SponsorBlock(t=>seeks.push(t));sb.categories=['intro'];
    sb.load('synthetic01',1,()=>1,()=>{});
    assert.deepEqual(JSON.parse(new URL(requests[0].url).searchParams.get('categories')),['intro']);
    requests[0].cb(null,JSON.stringify([{category:'sponsor',actionType:'skip',segment:[2,8]},{category:'intro',actionType:'skip',segment:[10,20]}]),200);
    sb.tick(3,100,false);assert.equal(seeks.length,0);sb.tick(11,100,false);assert.deepEqual(seeks,[20]);
    sb.categories=[];sb.load('synthetic02',2,()=>2,(e,n)=>assert.equal(n,0));assert.equal(requests.length,1);assert.equal(sb.segments.length,0);
});
test('format selection uses supported direct video and the default AAC language',()=>{
    const c=load('app/youtube.js');
    const formats=[
        {itag:1,mimeType:'video/mp4; codecs="avc1.640028"',url:'https://example.test/a',contentLength:'100',height:1080,fps:30,bitrate:200},
        {itag:2,mimeType:'video/webm; codecs="vp09.00.50.08"',url:'https://example.test/b',contentLength:'100',height:2160,fps:60,bitrate:600},
        {itag:3,mimeType:'video/webm; codecs="vp09.02.50.10"',url:'https://example.test/c',contentLength:'100',height:2160,fps:60,bitrate:900},
        {itag:6,mimeType:'video/webm; codecs="vp9.2"',url:'https://example.test/hdr',contentLength:'100',height:2160,fps:60,bitrate:1200},
        {itag:4,mimeType:'audio/mp4; codecs="mp4a.40.2"',url:'https://example.test/d',contentLength:'100',bitrate:128,audioTrack:{audioIsDefault:true}},
        {itag:5,mimeType:'audio/mp4; codecs="mp4a.40.2"',url:'https://example.test/e',contentLength:'100',bitrate:256,audioTrack:{audioIsDefault:false}}
    ];
    let pair=c.YouTube.select({formats},{codec:'h264',height:1080});assert.equal(pair[0].itag,1);assert.equal(pair[1].itag,4);
    pair=c.YouTube.select({formats},{codec:'vp9',height:2160});assert.equal(pair[0].itag,2);
    pair=c.YouTube.select({formats:formats.filter(f=>f.itag!==2)},{codec:'vp9',height:2160});assert.equal(pair[0].itag,1);assert.equal(pair[1].itag,4);
    // Prefer higher resolution within limit over lower-resolution preferred codec (e.g. 1080p60 H.264 beats 360p VP9)
    const mixed=[
        {itag:299,mimeType:'video/mp4; codecs="avc1.64002A"',url:'https://example.test/h264-1080',contentLength:'100',height:1080,fps:60,bitrate:4000},
        {itag:243,mimeType:'video/webm; codecs="vp9"',url:'https://example.test/vp9-360',contentLength:'100',height:360,fps:30,bitrate:500},
        {itag:140,mimeType:'audio/mp4; codecs="mp4a.40.2"',url:'https://example.test/a',contentLength:'100',bitrate:128}
    ];
    assert.equal(c.YouTube.select({formats:mixed},{codec:'vp9',height:1080})[0].itag,299);
    // When both codecs exist at the top resolution, still prefer settings.codec
    mixed.push({itag:248,mimeType:'video/webm; codecs="vp9"',url:'https://example.test/vp9-1080',contentLength:'100',height:1080,fps:30,bitrate:2000});
    assert.equal(c.YouTube.select({formats:mixed},{codec:'vp9',height:1080})[0].itag,248);
    assert.equal(c.YouTube.select({formats:mixed},{codec:'h264',height:1080})[0].itag,299);
    // fallbackHostUrl rewrites googlevideo host to secondary mn node with fvip and fallback_count
    assert.equal(
        c.YouTube.fallbackHostUrl('https://rr4---sn-dead1.googlevideo.com/videoplayback?fvip=5&mn=sn-dead1%2Csn-good2&itag=248'),
        'https://rr5---sn-good2.googlevideo.com/videoplayback?fvip=5&mn=sn-dead1%2Csn-good2&itag=248&fallback_count=1'
    );
    assert.equal(
        c.YouTube.fallbackHostUrl('https://rr2---sn-dead1.googlevideo.com/videoplayback?mn=sn-dead1,sn-good2&fallback_count=1'),
        'https://rr2---sn-good2.googlevideo.com/videoplayback?mn=sn-dead1,sn-good2&fallback_count=2'
    );
    assert.equal(c.YouTube.fallbackHostUrl('https://example.test/videoplayback?mn=sn-a,sn-b'),'');
    assert.equal(c.YouTube.fallbackHostUrl('https://rr4---sn-a.googlevideo.com/videoplayback?mn=sn-a,bad.host'),'');
    // cdnCode / cdnTag decode all GGC sn- formats without leaking hostnames
    assert.equal(c.YouTube.cdnCode('rr1---sn-aigzrnse.googlevideo.com'),'LHR');
    assert.equal(c.YouTube.cdnCode('rr6---sn-jvhnu5g-n8vk.googlevideo.com'),'SVO');
    assert.equal(c.YouTube.cdnCode('rr3---sn-aj4g55-51.googlevideo.com'),'FRA');
    assert.equal(c.YouTube.cdnCode('rr4---sn-2oh0j5-5w.googlevideo.com'),'MUC');
    assert.equal(c.YouTube.cdnCode('https://rr2---sn-u15hn5-c5.googlevideo.com/videoplayback?itag=248'),'AMS');
    assert.equal(c.YouTube.cdnCode('rr2---sn-invalid.googlevideo.com'),'');
    assert.equal(c.YouTube.cdnTag({host:'rr6---sn-jvhnu5g-n8vk.googlevideo.com',baseHost:'rr4---sn-u14g55-c8.googlevideo.com'}),'FRA→SVO');
    assert.equal(c.YouTube.cdnTag({host:'rr2---sn-u15hn5-c5.googlevideo.com'}),'AMS');
    assert.equal(c.YouTube.select({formats},{codec:'h264',height:720}),null);
    formats.push({itag:7,mimeType:'audio/mp4; codecs="mp4a.40.2"',url:'https://example.test/surround',contentLength:'100',bitrate:512,audioChannels:6});
    assert.equal(c.YouTube.select({formats},{codec:'h264',height:1080})[1].itag,4);
});
test('network retries a safe pre-request failure once and completes the API response',()=>{
    let sent=[],results=[],timers=[];
    const c=load('app/network.js',{
        Uint8Array, playerSettings:{tls:'auto'}, setTimeout:(cb,ms)=>{timers.push({cb,ms});return timers.length;},clearTimeout:()=>{},
        document:{createElement:()=>{const a={};Object.defineProperty(a,'href',{set:url=>{let u=new URL(url);for(const k of ['protocol','hostname','pathname','search'])a[k]=u[k];}});return a;}}
    });
    c.NativeNet.attach({postMessage:m=>sent.push({...m})});
    c.NativeNet.request('https://example.test/api',{method:'POST',headers:{},body:'{}'},(...args)=>results.push(args));
    c.NativeNet.receive({id:1,type:'error',retryable:true,error:'TCP: -2'});
    assert.equal(sent.length,1);timers.find(t=>t.ms===300).cb();
    assert.equal(sent.length,2);assert.equal(sent[1].freshConnection,true);assert.equal(sent[1].id,2);
    c.NativeNet.receive({id:2,type:'headers',status:200});
    c.NativeNet.receive({id:2,type:'data',body:new TextEncoder().encode('{"ok":true}').buffer});
    c.NativeNet.receive({id:2,type:'done'});
    assert.equal(results.length,1);assert.equal(results[0][0],null);assert.equal(results[0][1],'{"ok":true}');
    c.NativeNet.request('https://example.test/api',{method:'POST',headers:{},body:'{}'},(...args)=>results.push(args));
    c.NativeNet.receive({id:3,type:'error',retryable:false,error:'TCP write: -2'});
    assert.equal(sent.length,3);assert.equal(results.length,2);assert.match(results[1][0],/Ошибка сети/);
    vm.runInContext('var decodeCalls=0,convert=String.fromCharCode;String.fromCharCode=function(){decodeCalls++;return convert.apply(null,arguments);};',c);
    c.NativeNet.request('https://example.test/api',{headers:{}},(...args)=>results.push(args));
    c.NativeNet.receive({id:4,type:'headers',status:200});
    c.NativeNet.receive({id:4,type:'data',body:new Uint8Array(256*1024).fill(65).buffer});
    c.NativeNet.receive({id:4,type:'error',error:'TCP read: -2'});
    assert.equal(c.decodeCalls,0);assert.equal(results[2][1],undefined);assert.equal(results[2][2],200);
    c.NativeNet.request('https://www.youtube.com/youtubei/v1/player?prettyPrint=false',{method:'POST',body:'{}'},(...args)=>results.push(args));
    c.NativeNet.receive({id:5,type:'error',retryable:false,error:'TCP read: -2'});
    timers.filter(t=>t.ms===300).at(-1).cb();
    assert.equal(sent.at(-1).id,6);assert.equal(sent.at(-1).freshConnection,true);
    c.NativeNet.receive({id:6,type:'error',retryable:false,error:'TCP read: -2'});
    assert.equal(results.length,4);assert.match(results[3][0],/TCP read: -2/);
    c.NativeNet.request('https://www.youtube.com/youtubei/v1/player',{method:'POST',body:'{}'},(...args)=>results.push(args));
    for (const [id, delay] of [[7,300],[8,900],[9,1500],[10,2500]]) {
        c.NativeNet.receive({id,type:'error',retryable:true,error:'TCP read: -2',stage:'tls',sent:0});
        timers.filter(t=>t.ms===delay).at(-1).cb();
    }
    c.NativeNet.receive({id:11,type:'error',retryable:true,error:'TCP read: -2',stage:'tls',sent:0});
    assert.equal(sent.at(-1).id,11);assert.equal(results.length,5);assert.match(results[4][0],/TCP read: -2/);
    c.NativeNet.request('https://www.youtube.com/youtubei/v1/search',{method:'POST',body:'{"query":"synthetic"}'},(...args)=>results.push(args));
    for (const [id, delay] of [[12,300],[13,900],[14,1500],[15,2500]]) {
        c.NativeNet.receive({id,type:'error',retryable:true,error:'TCP read: -2',stage:'tls',sent:0});
        timers.filter(t=>t.ms===delay).at(-1).cb();
        assert.equal(sent.at(-1).id,id+1);
        assert.equal(sent.at(-1).freshConnection,true);
    }
    c.NativeNet.receive({id:16,type:'headers',status:200});
    c.NativeNet.receive({id:16,type:'data',body:new TextEncoder().encode('{"results":[]}').buffer});
    c.NativeNet.receive({id:16,type:'done'});
    assert.equal(results.length,6);assert.equal(results[5][1],'{"results":[]}');
    c.NativeNet.request('https://www.youtube.com/',{headers:{}},(...args)=>results.push(args));
    for (const [id, delay] of [[17,300],[18,900],[19,1500],[20,2500]]) {
        c.NativeNet.receive({id,type:'error',retryable:true,error:'TCP read: -2',stage:'tls',sent:0});
        timers.filter(t=>t.ms===delay).at(-1).cb();
        assert.equal(sent.at(-1).id,id+1);
        assert.equal(sent.at(-1).freshConnection,true);
    }
    c.NativeNet.receive({id:21,type:'headers',status:200});
    c.NativeNet.receive({id:21,type:'data',body:new TextEncoder().encode('"VISITOR_DATA":"v"').buffer});
    c.NativeNet.receive({id:21,type:'done'});
    assert.equal(results.length,7);assert.equal(results[6][0],null);
    c.NativeNet.request('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false',{method:'POST',body:'{"browseId":"FEsubscriptions"}'},(...args)=>results.push(args));
    for (const [id, delay] of [[22,300],[23,900],[24,1500],[25,2500]]) {
        c.NativeNet.receive({id,type:'error',retryable:true,error:'TCP read: -2',stage:'tls',sent:0});
        timers.filter(t=>t.ms===delay).at(-1).cb();
        assert.equal(sent.at(-1).id,id+1);
    }
    c.NativeNet.receive({id:26,type:'headers',status:200});
    c.NativeNet.receive({id:26,type:'data',body:new TextEncoder().encode('{}').buffer});
    c.NativeNet.receive({id:26,type:'done'});
    assert.equal(results.length,8);assert.equal(results[7][0],null);
    c.NativeNet.request('https://www.youtube.com/youtubei/v1/browse/edit_playlist?prettyPrint=false',{method:'POST',body:'{}'},(...args)=>results.push(args));
    c.NativeNet.receive({id:27,type:'error',retryable:true,error:'TCP read: -2',stage:'tls',sent:0});
    timers.filter(t=>t.ms===300).at(-1).cb();
    c.NativeNet.receive({id:28,type:'error',retryable:true,error:'TCP read: -2',stage:'tls',sent:0});
    assert.equal(sent.at(-1).id,28);assert.equal(results.length,9);assert.match(results[8][0],/TCP read: -2/);
    c.NativeNet.request('https://www.youtube.com/youtubei/v1/browse/edit_playlist?prettyPrint=false',{method:'POST',body:'{}'},(...args)=>results.push(args));
    c.NativeNet.receive({id:29,type:'error',retryable:false,error:'TCP read: -2',stage:'response',sent:64});
    assert.equal(sent.at(-1).id,29);assert.equal(results.length,10);assert.match(results[9][0],/TCP read: -2/);
    // Cancel handle aborts an active request, suppresses late responses, and quiet mode skips DebugLog.
    const logged=[];c.DebugLog={record:(k,d)=>logged.push({k,d})};
    const cancelActive=c.NativeNet.request('https://i.ytimg.com/vi/synthetic00/mqdefault.jpg',{headers:{},binary:true,quiet:true,timeout:12000},(...args)=>results.push(args));
    assert.equal(timers.at(-1).ms,12000);
    cancelActive();
    assert.deepEqual(sent.at(-1),{type:'abort',id:30});
    c.NativeNet.receive({id:30,type:'error',retryable:true,error:'TCP read: -2',stage:'tls',sent:0});
    assert.equal(results.length,10);assert.equal(logged.length,0);
    c.NativeNet.request('https://i.ytimg.com/vi/synthetic01/mqdefault.jpg',{headers:{},binary:true,quiet:true,timeout:12000},(...args)=>results.push(args));
    c.NativeNet.receive({id:31,type:'error',retryable:false,error:'TCP read: -2'});
    assert.equal(results.length,11);assert.equal(logged.length,0);
    // GET to image hosts also gets up to 4 retries on clean TLS handshake drop.
    c.NativeNet.request('https://yt3.googleusercontent.com/avatar.jpg',{headers:{},binary:true,quiet:true,timeout:15000},(...args)=>results.push(args));
    for (const [id, delay] of [[32,300],[33,900],[34,1500],[35,2500]]) {
        c.NativeNet.receive({id,type:'error',retryable:true,error:'TCP read: -2',stage:'tls',sent:0});
        timers.filter(t=>t.ms===delay).at(-1).cb();
        assert.equal(sent.at(-1).id,id+1);
        assert.equal(sent.at(-1).freshConnection,true);
    }
    c.NativeNet.receive({id:36,type:'headers',status:200});
    c.NativeNet.receive({id:36,type:'data',body:new Uint8Array([1,2,3]).buffer});
    c.NativeNet.receive({id:36,type:'done'});
    assert.equal(results.length,12);assert.equal(results[11][0],null);
    // Native UTF-8 text chunks bypass JS decode() and report utf8Error without masking HTTP errors.
    c.NativeNet.request('https://www.youtube.com/s/player/synthetic/base.js',{headers:{}},(...args)=>results.push(args));
    assert.equal(sent.at(-1).text,true);
    const beforeNativeDecode=c.decodeCalls;
    c.NativeNet.receive({id:37,type:'headers',status:200});
    c.NativeNet.receive({id:37,type:'data',body:'Привет, ',bytes:14});
    c.NativeNet.receive({id:37,type:'data',body:'мир!',bytes:7});
    c.NativeNet.receive({id:37,type:'done'});
    assert.equal(c.decodeCalls,beforeNativeDecode);
    assert.equal(results[12][0],null);assert.equal(results[12][1],'Привет, мир!');
    c.NativeNet.request('https://example.test/bad-utf8',{headers:{}},(...args)=>results.push(args));
    c.NativeNet.receive({id:38,type:'headers',status:200});
    c.NativeNet.receive({id:38,type:'done',utf8Error:true});
    assert.equal(results[13][0],'Неверная кодировка ответа');
    c.NativeNet.request('https://example.test/bad-utf8-500',{headers:{}},(...args)=>results.push(args));
    c.NativeNet.receive({id:39,type:'headers',status:500});
    c.NativeNet.receive({id:39,type:'done',utf8Error:true});
    assert.equal(results[14][0],'HTTP 500');
    // Detaching native module (crash) immediately fails all pending requests.
    c.NativeNet.request('https://www.youtube.com/youtubei/v1/search',{method:'POST',body:'{}'},(...args)=>results.push(args));
    assert.equal(sent.at(-1).readOnlyPost,true);
    c.NativeNet.attach(null);
    assert.equal(results.length,16);assert.match(results[15][0],/Нативный модуль недоступен/);
});

test('QUIC fallback marks only read-only YouTube POSTs for replay',()=>{
    const sent=[];
    const c=load('app/network.js',{
        Uint8Array,playerSettings:{tls:'auto',quic:'prefer'},setTimeout:()=>1,clearTimeout:()=>{},
        document:{createElement:()=>new URL('https://example.test/')}
    });
    c.NativeNet.attach({postMessage:m=>sent.push(m)});
    for (const [host,path,read] of [
        ['www.youtube.com','player',true],['www.youtube.com','browse',true],['www.youtube.com','next',true],
        ['www.youtube.com','browse/edit_playlist',false],['www.youtube.com','like/like',false],
        ['example.test','player',false]
    ]) {
        c.NativeNet.request('https://'+host+'/youtubei/v1/'+path+'?prettyPrint=false',{method:'POST',body:'{}'},()=>{});
        assert.equal(!!sent.at(-1).readOnlyPost,read,path);
        assert.equal(sent.at(-1).quic,'prefer');
    }
});

test('ultrawide quality uses YouTube labels and exposes higher VP9 tiers without AV1',()=>{
    const c=load('app/youtube.js');
    const base={url:'https://example.test/media',contentLength:'100',fps:25,bitrate:100};
    const info={formats:[
        {...base,itag:137,width:1920,height:810,qualityLabel:'1080p',mimeType:'video/mp4; codecs="avc1.640028"'},
        {...base,itag:271,width:2560,height:1080,qualityLabel:'1440p',mimeType:'video/webm; codecs="vp9"'},
        {...base,itag:313,width:3840,height:1620,qualityLabel:'2160p',mimeType:'video/webm; codecs="vp9"'},
        {...base,itag:401,width:3840,height:1620,qualityLabel:'2160p',mimeType:'video/mp4; codecs="av01.0.12M.08"'},
        {...base,itag:140,mimeType:'audio/mp4; codecs="mp4a.40.2"'}
    ]};
    const choices=c.YouTube.qualities(info,'h264');assert.deepEqual(Array.from(choices,p=>p[0].itag),[313,271,137]);
    assert.equal(c.YouTube.qualityLabel(choices[2][0]),'1080p');
    assert.equal(c.YouTube.select(info,{codec:'vp9',height:1080})[0].itag,137);
    assert.equal(c.YouTube.codec(choices[0][0]),'vp9');
});
test('account feeds parse TV tiles and view-model texts with Bearer authentication',()=>{
    const requests=[];
    const config={history:{clientName:'TVHTML5',clientVersion:'5',clientNameId:7,userAgent:'synthetic'},player:{context:{},clientName:'VISIONOS',clientVersion:'1',clientNameId:101,userAgent:'synthetic'},search:{clientName:'WEB',clientVersion:'1',clientNameId:1,userAgent:'synthetic'},browse:{context:{},clientName:'TVHTML5',clientVersion:'1',clientNameId:7,userAgent:'synthetic'}};
    function XHR(){this.open=()=>{};this.send=()=>{this.responseText=JSON.stringify(config);this.onload();};}
    let deciphered=false;
    const c=load('app/youtube.js',{StreamDecipher:{fix:(formats,source,key,cb)=>{assert.equal(source,'signatureTimestamp:12345');assert.equal(key,'https://www.youtube.com/s/player/synthetic/player.js');formats[0].url='https://media.example.test/v?n=processed';deciphered=true;cb(null,formats);}},XMLHttpRequest:XHR,NativeNet:{request:(url,options,cb)=>requests.push({url,options,cb})},Auth:{signedIn:()=>true,token:cb=>cb(null,'synthetic-access')}});
    c.YouTube.init(error=>assert.equal(error,null));requests.shift().cb(null,'"VISITOR_DATA":"synthetic-visitor"',200);
    let page;c.YouTube.feed('FEsubscriptions','',(error,result)=>{assert.equal(error,null);page=result;});
    const request=requests.shift();assert.equal(request.options.headers.Authorization,'Bearer synthetic-access');assert.equal(JSON.parse(request.options.body).browseId,'FEsubscriptions');
    request.cb(null,JSON.stringify({contents:[{shelfRenderer:{headerRenderer:{title:{simpleText:'Ranked picks'}},content:{items:[
        {videoRenderer:{videoId:'synthetic02',title:{simpleText:'Ranked duplicate'}}},
        {continuationItemRenderer:{continuationEndpoint:{continuationCommand:{token:'wrong-ranked-continuation'}}}}
    ]}}},{shelfRenderer:{content:{items:[
        {tileRenderer:{onSelectCommand:{watchEndpoint:{videoId:'synthetic01'}},metadata:{tileMetadataRenderer:{title:{simpleText:'Synthetic title'},lines:[]}},header:{tileHeaderRenderer:{}}}},
        {lockupViewModel:{contentType:'LOCKUP_CONTENT_TYPE_VIDEO',contentId:'synthetic02',metadata:{lockupMetadataViewModel:{title:{content:'View-model title'}}}}},
        {continuationItemRenderer:{continuationEndpoint:{continuationCommand:{token:'synthetic-continuation'}}}}
    ]}}}]}),200);
    assert.equal(page.items.length,2);assert.equal(page.items[0].id,'synthetic01');assert.equal(page.items[1].title,'View-model title');assert.equal(page.continuation,'synthetic-continuation');
    c.YouTube.feed('FEsubscriptions',page.continuation,(error,result)=>{assert.equal(error,null);assert.equal(result.items[0].id,'synthetic03');assert.equal(result.continuation,'next-page');});
    const nextPage=requests.shift();assert.equal(JSON.parse(nextPage.options.body).continuation,'synthetic-continuation');
    nextPage.cb(null,JSON.stringify({contents:[{videoRenderer:{videoId:'synthetic03',title:{simpleText:'Older upload'}}},{continuationItemRenderer:{continuationEndpoint:{continuationCommand:{token:'next-page'}}}}]}),200);
    c.YouTube.feed('FEwhat_to_watch','',(error,result)=>{assert.equal(error,null);assert.equal(result.items.length,1);assert.equal(result.shelves.length,1);assert.equal(result.continuation,'home-page');assert.equal(result.shelves[0].continuation,'row-page');});
    requests.shift().cb(null,JSON.stringify({contents:[{shelfRenderer:{headerRenderer:{title:{simpleText:'Home recommendations'}},content:{items:[{videoRenderer:{videoId:'synthetic04',title:{simpleText:'Home video'}}}],continuations:[{nextContinuationData:{continuation:'row-page'}}]}}}],continuations:[{nextContinuationData:{continuation:'home-page'}}]}),200);
    c.YouTube.rating('synthetic01',(error,value)=>{assert.equal(error,null);assert.equal(value,true);});
    const rating=requests.shift();assert.match(rating.url,/\/next\?/);assert.equal(rating.options.headers.Authorization,'Bearer synthetic-access');rating.cb(null,JSON.stringify({contents:{likeButtonRenderer:{target:{videoId:'synthetic01'},likeStatus:'LIKE'}}}),200);
    c.YouTube.rating('synthetic01',(error,value)=>{assert.equal(error,null);assert.equal(value,null);});requests.shift().cb(null,'{}',200);
    c.YouTube.rating('synthetic01',(error,value)=>{assert.equal(error,null);assert.equal(value,false);});requests.shift().cb(null,JSON.stringify({recommendations:{likeButtonRenderer:{target:{videoId:'synthetic02'},likeStatus:'LIKE'}},contents:{likeButtonRenderer:{target:{videoId:'synthetic01'},likeStatus:'INDIFFERENT'}}}),200);
    c.YouTube.rating('synthetic01',(error,value)=>{assert.equal(error,null);assert.equal(value,null);});requests.shift().cb(null,JSON.stringify({likeButtonRenderer:{target:{videoId:'synthetic02'},likeStatus:'LIKE'}}),200);
    let account;c.YouTube.account((error,value)=>{assert.equal(error,null);account=value;});
    requests.shift().cb(null,JSON.stringify({contents:[{accountItem:{accountName:{simpleText:'Other synthetic account'}}},{accountItem:{isSelected:true,accountName:{content:'Selected synthetic account'},channelHandle:{simpleText:'@synthetic'}}}]}),200);
    assert.equal(account.name,'Selected synthetic account');assert.equal(account.handle,'@synthetic');
    c.YouTube.historyInfo({id:'synthetic01',cpn:'synthetic-cpn'},(error,tracking)=>{assert.equal(error,null);assert.ok(tracking.videostatsPlaybackUrl);});
    requests.shift().cb(null,'{"player_url":"/s/player/synthetic/player.js"}',200);
    requests.shift().cb(null,'signatureTimestamp:12345',200);
    const signed=requests.shift(),payload=JSON.parse(signed.options.body);
    assert.equal(signed.options.headers.Authorization,'Bearer synthetic-access');assert.equal(payload.context.client.clientVersion,'5');
    assert.equal(payload.context.client.visitorData,undefined);assert.equal(payload.playbackContext.contentPlaybackContext.signatureTimestamp,12345);
    signed.cb(null,JSON.stringify({playbackTracking:{videostatsPlaybackUrl:{baseUrl:'https://www.youtube.com/api/stats/playback?ei=synthetic'},videostatsWatchtimeUrl:{baseUrl:'https://www.youtube.com/api/stats/watchtime?ei=synthetic'}}}),200);
    let playable;c.YouTube.player('synthetic01',(error,info)=>{assert.equal(error,null);playable=info;});
    const publicPlayer=requests.shift();assert.equal(publicPlayer.options.headers.Authorization,undefined);
    publicPlayer.cb(null,JSON.stringify({playabilityStatus:{status:'UNPLAYABLE',reason:'Unavailable in public client'}}),200);
    const accountPlayer=requests.shift();assert.equal(accountPlayer.options.headers.Authorization,'Bearer synthetic-access');
    assert.equal(JSON.parse(accountPlayer.options.body).playbackContext.contentPlaybackContext.signatureTimestamp,12345);
    accountPlayer.cb(null,JSON.stringify({playabilityStatus:{status:'OK'},videoDetails:{lengthSeconds:'100'},streamingData:{adaptiveFormats:[{url:'https://media.example.test/v?n=synthetic'}]}}),200);assert.equal(playable.duration,100);assert.equal(deciphered,true);assert.equal(playable.formats[0].url,'https://media.example.test/v?n=processed');
    c.YouTube.historyPing('https://s.youtube.com/api/stats/playback?cpn=old&c=old',{cpn:'synthetic-cpn'},error=>assert.equal(error,null));
    const ping=requests.shift(),url=new URL(ping.url);assert.equal(url.hostname,'www.youtube.com');assert.deepEqual(url.searchParams.getAll('cpn'),['synthetic-cpn']);assert.equal(url.searchParams.get('c'),'old');ping.cb(null,'',204);
    c.YouTube.historyPing('https://example.test/api/stats/playback?x=1',{},error=>assert.ok(error));assert.equal(requests.length,0);
    let active=true;
    c.YouTube.player('synthetic01',()=>assert.fail('cancelled player completed'),()=>active);
    active=false;requests.shift().cb(null,JSON.stringify({playabilityStatus:{status:'UNPLAYABLE'}}),200);
    assert.equal(requests.length,0);
    active=true;c.YouTube.player('synthetic01',()=>assert.fail('cancelled fallback completed'),()=>active);
    requests.shift().cb(null,JSON.stringify({playabilityStatus:{status:'UNPLAYABLE'}}),200);
    active=false;deciphered=false;
    requests.shift().cb(null,JSON.stringify({playabilityStatus:{status:'OK'},streamingData:{adaptiveFormats:[{url:'https://media.example.test/v?n=synthetic'}]}}),200);
    assert.equal(deciphered,false);
    c.YouTube.next('synthetic01',(e,id)=>{assert.equal(e,null);assert.equal(id,'synthetic02');});
    requests.shift().cb(null,JSON.stringify({autoplay:{autoplayVideo:{watchEndpoint:{videoId:'synthetic02'}}}}),200);
});
test('live stream format selection allows missing contentLength and prefers H.264',()=>{
    const c=load('app/youtube.js');
    const liveInfo={isLive:true,formats:[
        {itag:137,mimeType:'video/mp4; codecs="avc1.640028"',url:'https://example.test/v1080',height:1080,fps:30,bitrate:2500000},
        {itag:248,mimeType:'video/webm; codecs="vp9"',url:'https://example.test/vp9',height:1080,fps:30,bitrate:1800000},
        {itag:136,mimeType:'video/mp4; codecs="avc1.4d401f"',url:'https://example.test/v720',height:720,fps:30,bitrate:1200000},
        {itag:140,mimeType:'audio/mp4; codecs="mp4a.40.2"',url:'https://example.test/a',bitrate:128000}
    ]};
    const pair=c.YouTube.select(liveInfo,{codec:'vp9',height:1080});
    assert.equal(pair[0].itag,137);assert.equal(pair[1].itag,140);
    const qualities=c.YouTube.qualities(liveInfo,'vp9');
    assert.deepEqual(Array.from(qualities,p=>p[0].itag),[137,136]);
});
test('searchPage supports continuations and signed player falls back when VISIONOS has no usable formats',()=>{
    const requests=[];
    const config={history:{clientName:'TVHTML5',clientVersion:'5',clientNameId:7,userAgent:'synthetic'},player:{context:{},clientName:'VISIONOS',clientVersion:'1',clientNameId:101,userAgent:'synthetic'},search:{clientName:'WEB',clientVersion:'1',clientNameId:1,userAgent:'synthetic'},browse:{context:{},clientName:'TVHTML5',clientVersion:'1',clientNameId:7,userAgent:'synthetic'}};
    function XHR(){this.open=()=>{};this.send=()=>{this.responseText=JSON.stringify(config);this.onload();};}
    const c=load('app/youtube.js',{encodeURIComponent,XMLHttpRequest:XHR,Auth:{signedIn:()=>true,token:cb=>cb(null,'synthetic-access')},NativeNet:{request:(url,options,cb)=>requests.push({url,options,cb})},StreamDecipher:{fix:(formats,source,key,cb)=>cb(null,formats)}});
    c.YouTube.init(e=>assert.equal(e,null));requests.shift().cb(null,'"VISITOR_DATA":"synthetic-visitor"',200);
    let page;c.YouTube.searchPage('synthetic','',(error,result)=>{assert.equal(error,null);page=result;});
    const r1=requests.shift();assert.match(r1.url,/\/search\?/);
    r1.cb(null,JSON.stringify({contents:{twoColumnSearchResultsRenderer:{primaryContents:{sectionListRenderer:{contents:[
        {itemSectionRenderer:{contents:[{videoRenderer:{videoId:'synthetic01',title:{simpleText:'First match'}}}]}},
        {continuationItemRenderer:{continuationEndpoint:{continuationCommand:{token:'search-next'}}}}
    ]}}}}}),200);
    assert.equal(page.items.length,1);assert.equal(page.items[0].id,'synthetic01');assert.equal(page.continuation,'search-next');
    let nextPage;c.YouTube.searchPage('synthetic',page.continuation,(error,result)=>{assert.equal(error,null);nextPage=result;});
    const r2=requests.shift();assert.equal(JSON.parse(r2.options.body).continuation,'search-next');
    r2.cb(null,JSON.stringify({contents:[{videoRenderer:{videoId:'synthetic02',title:{simpleText:'Second match'}}}]}),200);
    assert.equal(nextPage.items.length,1);assert.equal(nextPage.items[0].id,'synthetic02');
    let playable;c.YouTube.player('syntheticAv1',(error,info)=>{assert.equal(error,null);playable=info;});
    const publicReq=requests.shift();assert.equal(publicReq.options.headers.Authorization,undefined);
    publicReq.cb(null,JSON.stringify({playabilityStatus:{status:'OK'},videoDetails:{lengthSeconds:'60'},streamingData:{adaptiveFormats:[{mimeType:'video/av01; codecs="av01.0.05M.08"',url:'https://example.test/av1',height:1080}]}}),200);
    const iframeReq=requests.shift();iframeReq.cb(null,'{"player_url":"/s/player/synthetic/player.js"}',200);
    const jsReq=requests.shift();jsReq.cb(null,'signatureTimestamp:12345',200);
    const signedReq=requests.shift();assert.equal(signedReq.options.headers.Authorization,'Bearer synthetic-access');
    signedReq.cb(null,JSON.stringify({playabilityStatus:{status:'OK'},videoDetails:{lengthSeconds:'60'},streamingData:{adaptiveFormats:[{mimeType:'video/mp4; codecs="avc1.640028"',url:'https://example.test/h264',height:1080,contentLength:'100'}]}}),200);
    assert.equal(playable.formats.length,1);assert.equal(playable.formats[0].url,'https://example.test/h264');
    let kidsPlayable;c.YouTube.player('syntheticKids',(error,info)=>{assert.equal(error,null);kidsPlayable=info;});
    requests.shift().cb(null,JSON.stringify({playabilityStatus:{status:'UNPLAYABLE'},videoDetails:{title:'Synthetic Kids Show',channelId:'UCkids',lengthSeconds:'3422'}}),200);
    requests.shift().cb(null,JSON.stringify({playabilityStatus:{status:'OK'},streamingData:{adaptiveFormats:[{mimeType:'video/mp4; codecs="avc1.640028"',url:'https://example.test/kids',height:720,contentLength:'100'}]}}),200);
    assert.equal(kidsPlayable.title,'Synthetic Kids Show');assert.equal(kidsPlayable.channelId,'UCkids');assert.equal(kidsPlayable.duration,3422);
    let microPlayable;c.YouTube.player('syntheticMicro',(error,info)=>{assert.equal(error,null);microPlayable=info;});
    requests.shift().cb(null,JSON.stringify({playabilityStatus:{status:'OK'},videoDetails:{author:'Synthetic Author'},microformat:{playerMicroformatRenderer:{title:{simpleText:'Micro Title'},publishDate:'2024-05-12'}},streamingData:{adaptiveFormats:[{mimeType:'video/mp4; codecs="avc1.640028"',url:'https://example.test/micro',height:720,contentLength:'100'},{mimeType:'audio/mp4; codecs="mp4a.40.2"',url:'https://example.test/micro-audio',contentLength:'100',bitrate:128000}]}}),200);
    assert.equal(requests.length,0);
    assert.equal(microPlayable.title,'Micro Title');assert.equal(microPlayable.author,'Synthetic Author');assert.equal(microPlayable.published,'2024-05-12');
    const signedPair=[{itag:137,mimeType:'video/mp4; codecs="avc1.640028"',url:'https://example.test/signed-v',height:1080,contentLength:'100'},{itag:140,mimeType:'audio/mp4; codecs="mp4a.40.2"',url:'https://example.test/signed-a',contentLength:'100',bitrate:128000}];
    let audioOnlyPlayable;c.YouTube.player('syntheticA1',(error,info)=>{assert.equal(error,null);audioOnlyPlayable=info;});
    requests.shift().cb(null,JSON.stringify({playabilityStatus:{status:'OK'},videoDetails:{lengthSeconds:'60'},streamingData:{adaptiveFormats:[{itag:140,mimeType:'audio/mp4; codecs="mp4a.40.2"',url:'https://example.test/only-a',contentLength:'100',bitrate:128000}]}}),200);
    const a1Signed=requests.shift();assert.equal(a1Signed.options.headers.Authorization,'Bearer synthetic-access');
    a1Signed.cb(null,JSON.stringify({playabilityStatus:{status:'OK'},videoDetails:{lengthSeconds:'60'},streamingData:{adaptiveFormats:signedPair}}),200);
    assert.equal(requests.length,0);assert.ok(c.YouTube.select(audioOnlyPlayable,{codec:'h264',height:1080}));
    let unsizedVideoPlayable;c.YouTube.player('syntheticA2',(error,info)=>{assert.equal(error,null);unsizedVideoPlayable=info;});
    requests.shift().cb(null,JSON.stringify({playabilityStatus:{status:'OK'},videoDetails:{lengthSeconds:'60'},streamingData:{adaptiveFormats:[{itag:137,mimeType:'video/mp4; codecs="avc1.640028"',url:'https://example.test/unsized-v',height:1080},{itag:140,mimeType:'audio/mp4; codecs="mp4a.40.2"',url:'https://example.test/a',contentLength:'100',bitrate:128000}]}}),200);
    const a2Signed=requests.shift();assert.equal(a2Signed.options.headers.Authorization,'Bearer synthetic-access');
    a2Signed.cb(null,JSON.stringify({playabilityStatus:{status:'OK'},videoDetails:{lengthSeconds:'60'},streamingData:{adaptiveFormats:signedPair}}),200);
    assert.equal(requests.length,0);assert.ok(c.YouTube.select(unsizedVideoPlayable,{codec:'h264',height:1080}));
    let nextChapters,nextMeta;c.YouTube.chapters('syntheticMicro',(error,items,meta)=>{assert.equal(error,null);nextChapters=items;nextMeta=meta;});
    requests.shift().cb(null,JSON.stringify({contents:{videoPrimaryInfoRenderer:{dateText:{simpleText:'12 мая 2024\u202fг.'},relativeDateText:{simpleText:'2 года назад'}}}}),200);
    assert.equal(nextChapters.length,0);assert.equal(nextMeta.date,'12 мая 2024 г.');assert.equal(nextMeta.relativeDate,'2 года назад');
    const fbInfo={formats:[
        {itag:248,mimeType:'video/webm; codecs="vp9"',url:'https://example.test/v248',height:1080,fps:30,bitrate:1800000,contentLength:'100'},
        {itag:137,mimeType:'video/mp4; codecs="avc1.640028"',url:'https://example.test/v137',height:1080,fps:30,bitrate:2500000,contentLength:'100'},
        {itag:140,mimeType:'audio/mp4; codecs="mp4a.40.2"',url:'https://example.test/a140',bitrate:128000,contentLength:'100'},
        {itag:139,mimeType:'audio/mp4; codecs="mp4a.40.5"',url:'https://example.test/a139',bitrate:48000,contentLength:'100'}
    ]};
    assert.equal(c.YouTube.select(fbInfo,{codec:'vp9',height:1080},{248:true})[0].itag,137);
    assert.equal(c.YouTube.select(fbInfo,{codec:'vp9',height:1080},{140:true})[1].itag,139);
});
test('multi-language audio tracks follow interface language, priority language, original and manual override',()=>{
    const c=load('app/youtube.js',{playerSettings:{codec:'h264',height:1080,language:'ru',audioTrack:'auto'}});
    const v={itag:137,mimeType:'video/mp4; codecs="avc1.640028"',url:'https://example.test/v1080',contentLength:'100',height:1080,fps:30,bitrate:2500000};
    const v720={itag:136,mimeType:'video/mp4; codecs="avc1.4d401f"',url:'https://example.test/v720',contentLength:'100',height:720,fps:30,bitrate:1200000};
    const mk=(itag,br,id,name,def)=>({itag,mimeType:'audio/mp4; codecs="mp4a.40.2"',url:`https://example.test/a-${id}-${itag}`,contentLength:'100',bitrate:br,audioChannels:2,audioTrack:{id,displayName:name,audioIsDefault:!!def}});
    const info={formats:[
        v,v720,
        mk(139,48000,'en.4','Английский (оригинальная)',false),
        mk(140,128000,'en.4','Английский (оригинальная)',false),
        mk(140,128000,'en.2','Английский (тифлокомментарий)',false),
        mk(139,48000,'ru.3','Русский',true),
        mk(140,128000,'ru.3','Русский',true),
        mk(140,128000,'es-419.3','Испанский',false),
        mk(139,48000,'ja.3','Японский',false),
        mk(140,128000,'ja.3','Японский',false)
    ]};
    assert.equal(c.YouTube.select(info,{codec:'h264',height:1080})[1].audioTrack.id,'ru.3');
    assert.equal(c.YouTube.select(info,{codec:'h264',height:1080})[1].itag,140);
    c.playerSettings.audioTrack='original';
    assert.equal(c.YouTube.select(info,{codec:'h264',height:1080})[1].audioTrack.id,'en.4');
    c.playerSettings.audioTrack='auto';c.playerSettings.language='en';
    assert.equal(c.YouTube.select(info,{codec:'h264',height:1080})[1].audioTrack.id,'en.4');
    c.playerSettings.audioTrack='es';
    assert.equal(c.YouTube.select(info,{codec:'h264',height:1080})[1].audioTrack.id,'es-419.3');
    c.playerSettings.audioTrack='uk';
    assert.equal(c.YouTube.select(info,{codec:'h264',height:1080})[1].audioTrack.id,'en.4');
    const manual=c.YouTube.select(info,{codec:'h264',height:1080,audioTrackId:'ja.3'});
    assert.equal(manual[1].audioTrack.id,'ja.3');assert.equal(manual[1].itag,140);
    const manualFallback=c.YouTube.select(info,{codec:'h264',height:1080,audioTrackId:'ja.3'},{140:true});
    assert.equal(manualFallback[1].audioTrack.id,'ja.3');assert.equal(manualFallback[1].itag,139);
    c.playerSettings.audioTrack='auto';c.playerSettings.language='ru';
    const tracks=c.YouTube.audioTracks(info);
    assert.equal(tracks.length,5);
    assert.equal(tracks[0].id,'en.4');assert.equal(tracks[1].id,'ru.3');
    assert.equal(tracks[1].format.itag,140);
    const qualities=c.YouTube.qualities(info,'h264','ja.3');
    assert.equal(qualities.length,2);
    assert.equal(qualities[0][1].audioTrack.id,'ja.3');
    assert.equal(qualities[1][1].audioTrack.id,'ja.3');
    // Auto-dubbed (.10 / isAutoDubbed) matches interface/priority language, stays below human dub (.3), and yields to original when requested
    const autoDubInfo={formats:[
        v,
        mk(140,128000,'en-US.4','Английский (US) (оригинальная)',true),
        mk(140,128000,'ru.2','Русский (тифлокомментарий)',false),
        {...mk(140,128000,'ru.10','Русский',false),audioTrack:{id:'ru.10',displayName:'Русский',audioIsDefault:false,isAutoDubbed:true}},
        {...mk(139,48000,'ru.10','Русский',false),audioTrack:{id:'ru.10',displayName:'Русский',audioIsDefault:false,isAutoDubbed:true}},
        {...mk(140,128000,'es-US.10','Испанский (US)',false),audioTrack:{id:'es-US.10',displayName:'Испанский (US)',audioIsDefault:false,isAutoDubbed:true}}
    ]};
    c.playerSettings.audioTrack='auto';c.playerSettings.language='ru';
    assert.equal(c.YouTube.select(autoDubInfo,{codec:'h264',height:1080})[1].audioTrack.id,'ru.10');
    assert.equal(c.YouTube.select(autoDubInfo,{codec:'h264',height:1080})[1].itag,140);
    assert.equal(c.YouTube.audioTracks(autoDubInfo)[0].id,'en-US.4');
    assert.equal(c.YouTube.audioTracks(autoDubInfo)[1].id,'ru.10');
    c.playerSettings.audioTrack='original';
    assert.equal(c.YouTube.select(autoDubInfo,{codec:'h264',height:1080})[1].audioTrack.id,'en-US.4');
    // When both human dub (.3) and auto-dub (.10) exist for the target language, prefer human dub
    autoDubInfo.formats.push(mk(140,128000,'ru.3','Русский (дубляж)',false));
    c.playerSettings.audioTrack='auto';
    assert.equal(c.YouTube.select(autoDubInfo,{codec:'h264',height:1080})[1].audioTrack.id,'ru.3');
});
test('chapters parses views, likes, description and related; searchPage forwards filter params and parses channels; dislike and watchLater work',()=>{
    const requests=[];
    const config={history:{clientName:'TVHTML5',clientVersion:'5',clientNameId:7,userAgent:'synthetic'},player:{context:{},clientName:'VISIONOS',clientVersion:'1',clientNameId:101,userAgent:'synthetic'},search:{clientName:'WEB',clientVersion:'1',clientNameId:1,userAgent:'synthetic'},browse:{context:{},clientName:'TVHTML5',clientVersion:'1',clientNameId:7,userAgent:'synthetic'}};
    function XHR(){this.open=()=>{};this.send=()=>{this.responseText=JSON.stringify(config);this.onload();};}
    const c=load('app/youtube.js',{XMLHttpRequest:XHR,Auth:{signedIn:()=>true,token:cb=>cb(null,'synthetic-access')},NativeNet:{request:(url,options,cb)=>requests.push({url,options,cb})}});
    c.YouTube.init(e=>assert.equal(e,null));requests.shift().cb(null,'"VISITOR_DATA":"synthetic"',200);
    let meta;
    c.YouTube.chapters('synthetic01',(err,chapters,m)=>{assert.equal(err,null);meta=m;});
    requests.shift().cb(null,JSON.stringify({contents:{
        primary:{videoPrimaryInfoRenderer:{dateText:{simpleText:'12 мая 2024 г.'},viewCount:{videoViewCountRenderer:{viewCount:{simpleText:'1 200 просмотров'}}},videoActions:{menuRenderer:{topLevelButtons:[{segmentedLikeDislikeButtonViewModel:{likeButtonViewModel:{likeButtonViewModel:{toggleButtonViewModel:{toggleButtonViewModel:{defaultButtonViewModel:{buttonViewModel:{title:'35 тыс.'}}}}}}}}]}}}},
        secondary:{videoSecondaryInfoRenderer:{attributedDescription:{content:'Full description text'}}},
        related:[{compactVideoRenderer:{videoId:'synthetic02',title:{simpleText:'Related video'},ownerText:{runs:[{text:'Channel Two',navigationEndpoint:{browseEndpoint:{browseId:'UC'+'a'.repeat(22)}}}]},lengthText:{simpleText:'10:00'}}}]
    }}),200);
    assert.equal(meta.views,'1 200 просмотров');assert.equal(meta.likes,'35 тыс.');assert.equal(meta.description,'Full description text');
    assert.equal(meta.related.length,1);assert.equal(meta.related[0].id,'synthetic02');assert.equal(meta.related[0].channelId,'UC'+'a'.repeat(22));
    let filtered;
    c.YouTube.searchPage('cats','',(err,res)=>{assert.equal(err,null);filtered=res;},'EgIQAg==');
    const searchReq=requests.shift();assert.equal(JSON.parse(searchReq.options.body).params,'EgIQAg==');
    searchReq.cb(null,JSON.stringify({contents:[{channelRenderer:{channelId:'UC'+'b'.repeat(22),title:{simpleText:'Cat Channel'},videoCountText:{simpleText:'100K subs'},thumbnail:{thumbnails:[{url:'//yt3.ggpht.com/cat.jpg'}]}}}]}),200);
    assert.equal(filtered.items[0].isChannel,true);assert.equal(filtered.items[0].avatar,'https://yt3.ggpht.com/cat.jpg');
    c.YouTube.rating('synthetic01',(err,val)=>{assert.equal(err,null);assert.equal(val,'dislike');});
    requests.shift().cb(null,JSON.stringify({likeButtonRenderer:{target:{videoId:'synthetic01'},likeStatus:'DISLIKE'}}),200);
    let dislikeErr='unset';c.YouTube.interact('dislike','synthetic01',err=>dislikeErr=err);
    const dislikeReq=requests.shift();assert.match(dislikeReq.url,/like\/dislike/);dislikeReq.cb(null,'{}',200);assert.equal(dislikeErr,null);
    let wlErr='unset';c.YouTube.watchLater('synthetic01',false,err=>wlErr=err);
    const wlAdd=requests.shift();assert.match(wlAdd.url,/browse\/edit_playlist/);assert.equal(JSON.parse(wlAdd.options.body).actions[0].action,'ACTION_ADD_VIDEO');
    wlAdd.cb(null,JSON.stringify({status:'STATUS_SUCCEEDED'}),200);assert.equal(wlErr,null);
    c.YouTube.watchLater('synthetic01',true,err=>wlErr=err);
    const wlRem=requests.shift();assert.equal(JSON.parse(wlRem.options.body).actions[0].action,'ACTION_REMOVE_VIDEO_BY_VIDEO_ID');
    wlRem.cb(null,JSON.stringify({status:'STATUS_SUCCEEDED'}),200);assert.equal(wlErr,null);
    let nextId='';c.YouTube.next('synthetic01',(err,id)=>{assert.equal(err,null);nextId=id;});
    requests.shift().cb(null,JSON.stringify({contents:[
        {channelRenderer:{channelId:'UC'+'z'.repeat(22),title:{simpleText:'Some Channel'}}},
        {compactVideoRenderer:{videoId:'synthetic09',title:{simpleText:'Actual Next Video'}}}
    ]}),200);
    assert.equal(nextId,'synthetic09');
});
