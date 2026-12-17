const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('matching prepared metadata skips the player download and a bad cache rebuilds once',()=>{
    const requests=[],transforms=[];
    function XHR(){this.open=()=>{};this.send=()=>{this.responseText=fs.readFileSync('app/clients.json','utf8');this.onload();};}
    const c={XMLHttpRequest:XHR,NativeNet:{request:(url,options,cb)=>requests.push({url,options,cb})},Auth:{signedIn:()=>true,token:cb=>cb(null,'synthetic-access')},StreamDecipher:{timestamp:()=>12345,fix(formats,source,key,cb,stamp){transforms.push({source,stamp});if(!source){cb('Damaged cache');return;}formats[0].url='https://example.test/v?n=fixed';cb(null);}}};
    vm.createContext(c);vm.runInContext(fs.readFileSync('app/youtube.js','utf8'),c);c.YouTube.init(e=>assert.equal(e,null));requests.shift().cb(null,'"VISITOR_DATA":"synthetic"',200);
    let result;c.YouTube.player('synthetic01',(error,info)=>{assert.equal(error,null);result=info;});
    requests.shift().cb(null,JSON.stringify({playabilityStatus:{status:'LOGIN_REQUIRED'}}),200);
    const tv='{"player_url":"/s/player/synthetic/player.js"}';requests.shift().cb(null,tv,200);
    const player=requests.shift();assert.match(player.url,/youtubei\/v1\/player/);assert.equal(JSON.parse(player.options.body).playbackContext.contentPlaybackContext.signatureTimestamp,12345);
    player.cb(null,JSON.stringify({playabilityStatus:{status:'OK'},streamingData:{adaptiveFormats:[{url:'https://example.test/v?n=synthetic'}]},videoDetails:{lengthSeconds:'60'}}),200);
    assert.equal(transforms.length,1);assert.equal(transforms[0].source,'');assert.match(requests[0].url,/youtube\.com\/tv$/);
    requests.shift().cb(null,tv,200);assert.match(requests[0].url,/s\/player\/synthetic\/player\.js$/);requests.shift().cb(null,'signatureTimestamp:54321',200);
    assert.equal(transforms.length,2);assert.equal(transforms[1].stamp,54321);assert.equal(result.formats[0].url,'https://example.test/v?n=fixed');assert.equal(requests.length,0);
});
test('an explicitly requested account player uses signed streams and preserves public metadata',()=>{
    const requests=[];function XHR(){this.open=()=>{};this.send=()=>{this.responseText=fs.readFileSync('app/clients.json','utf8');this.onload();};}
    const config=JSON.parse(fs.readFileSync('app/clients.json','utf8'));
    const c={XMLHttpRequest:XHR,NativeNet:{request:(url,options,cb)=>requests.push({url,options,cb})},Auth:{signedIn:()=>true,token:cb=>cb(null,'synthetic-access')},StreamDecipher:{timestamp:()=>12345}};
    vm.createContext(c);vm.runInContext(fs.readFileSync('app/youtube.js','utf8'),c);c.YouTube.init(e=>assert.equal(e,null));requests.shift().cb(null,'"VISITOR_DATA":"synthetic"',200);
    let result;c.YouTube.player('synthetic01',(error,info)=>{assert.equal(error,null);result=info;},null,null,true);
    assert.match(requests[0].url,/youtubei\/v1\/player/);requests.shift().cb(null,JSON.stringify({playabilityStatus:{status:'OK'},videoDetails:{title:'Synthetic title',lengthSeconds:'60'}}),200);
    assert.match(requests[0].url,/youtube\.com\/tv$/);requests.shift().cb(null,'{"player_url":"/s/player/synthetic/player.js"}',200);
    const request=requests.shift(),body=JSON.parse(request.options.body);assert.equal(body.context.client.clientName,config.history.clientName);assert.equal(body.context.client.clientVersion,config.history.clientVersion);
    request.cb(null,JSON.stringify({playabilityStatus:{status:'OK'},streamingData:{adaptiveFormats:[]}}),200);
    assert.equal(result.userAgent,config.history.userAgent);assert.equal(result.accountPlayer,true);assert.equal(result.duration,60);assert.equal(result.title,'Synthetic title');assert.equal(requests.length,0);
});
test('preferAccount still tries signed client after public failure and quality override drives signed fallback',()=>{
    const requests=[];function XHR(){this.open=()=>{};this.send=()=>{this.responseText=fs.readFileSync('app/clients.json','utf8');this.onload();};}
    const c={XMLHttpRequest:XHR,playerSettings:{codec:'h264',height:1080},NativeNet:{request:(url,options,cb)=>requests.push({url,options,cb})},Auth:{signedIn:()=>true,token:cb=>cb(null,'synthetic-access')},StreamDecipher:{timestamp:()=>12345}};
    vm.createContext(c);vm.runInContext(fs.readFileSync('app/youtube.js','utf8'),c);c.YouTube.init(e=>assert.equal(e,null));requests.shift().cb(null,'"VISITOR_DATA":"synthetic"',200);
    let recovered,failed;
    c.YouTube.player('synthetic01',(error,info)=>{assert.equal(error,null);recovered=info;},null,null,true);
    requests.shift().cb('HTTP 503','',503);
    requests.shift().cb(null,'{"player_url":"/s/player/synthetic/player.js"}',200);
    const signedReq=requests.shift();assert.equal(signedReq.options.headers.Authorization,'Bearer synthetic-access');
    signedReq.cb(null,JSON.stringify({playabilityStatus:{status:'OK'},videoDetails:{lengthSeconds:'60'},streamingData:{adaptiveFormats:[{itag:137,mimeType:'video/mp4; codecs="avc1.640028"',url:'https://example.test/v',height:1080,contentLength:'100'},{itag:140,mimeType:'audio/mp4; codecs="mp4a.40.2"',url:'https://example.test/a-fresh',contentLength:'100',bitrate:128000}]}}),200);
    assert.equal(recovered.accountPlayer,true);assert.equal(recovered.formats[1].url,'https://example.test/a-fresh');assert.equal(requests.length,0);
    c.YouTube.player('synthetic02',(error)=>{failed=error;},null,null,true);
    requests.shift().cb('HTTP 503','',503);
    requests.shift().cb('HTTP 503','',503);
    assert.equal(failed,'HTTP 503');assert.equal(requests.length,0);
    let q720;
    c.YouTube.player('synthetic720',(error,info)=>{assert.equal(error,null);q720=info;},null,null,false,{codec:'h264',height:720});
    requests.shift().cb(null,JSON.stringify({playabilityStatus:{status:'OK'},videoDetails:{lengthSeconds:'60'},streamingData:{adaptiveFormats:[{itag:137,mimeType:'video/mp4; codecs="avc1.640028"',url:'https://example.test/v1080',height:1080,contentLength:'100'},{itag:140,mimeType:'audio/mp4; codecs="mp4a.40.2"',url:'https://example.test/a',contentLength:'100',bitrate:128000}]}}),200);
    const signed720=requests.shift();assert.equal(signed720.options.headers.Authorization,'Bearer synthetic-access');
    signed720.cb(null,JSON.stringify({playabilityStatus:{status:'OK'},videoDetails:{lengthSeconds:'60'},streamingData:{adaptiveFormats:[{itag:136,mimeType:'video/mp4; codecs="avc1.4d401f"',url:'https://example.test/v720',height:720,contentLength:'100'},{itag:140,mimeType:'audio/mp4; codecs="mp4a.40.2"',url:'https://example.test/a',contentLength:'100',bitrate:128000}]}}),200);
    assert.equal(q720.accountPlayer,true);
    assert.equal(c.YouTube.select(q720,{codec:'h264',height:720})[0].height,720);
    assert.equal(requests.length,0);
});
test('historyTimestamp persists signatureTimestamp in localStorage to skip re-downloading player.js after restart',()=>{
    const storage=new Map();
    const localStorage={getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
    function loadInstance(){
        const requests=[];
        function XHR(){this.open=()=>{};this.send=()=>{this.responseText=fs.readFileSync('app/clients.json','utf8');this.onload();};}
        const c={localStorage,XMLHttpRequest:XHR,NativeNet:{request:(url,options,cb)=>requests.push({url,options,cb})},Auth:{signedIn:()=>true,token:cb=>cb(null,'synthetic-access')},StreamDecipher:{timestamp:()=>0}};
        vm.createContext(c);vm.runInContext(fs.readFileSync('app/youtube.js','utf8'),c);
        c.YouTube.init(e=>assert.equal(e,null));requests.shift().cb(null,'"VISITOR_DATA":"synthetic"',200);
        return {c,requests};
    }
    let inst=loadInstance(),tracked=null;
    inst.c.YouTube.historyInfo({id:'synthetic01',cpn:'synthetic-cpn'},(err,tr)=>{assert.equal(err,null);tracked=tr;});
    inst.requests.shift().cb(null,'{"player_url":"/s/player/rot1/player.js"}',200);
    assert.match(inst.requests[0].url,/\/s\/player\/rot1\/player\.js$/);
    inst.requests.shift().cb(null,'signatureTimestamp:20512',200);
    inst.requests.shift().cb(null,JSON.stringify({playbackTracking:{videostatsPlaybackUrl:{baseUrl:'https://www.youtube.com/api/stats/playback?ei=1'},videostatsWatchtimeUrl:{baseUrl:'https://www.youtube.com/api/stats/watchtime?ei=1'}}}),200);
    assert.ok(tracked);assert.ok(storage.has('omega-player-stamp'));
    // Second app launch with empty omega-decipher must reuse saved timestamp without fetching player.js!
    inst=loadInstance();tracked=null;
    inst.c.YouTube.historyInfo({id:'synthetic02',cpn:'synthetic-cpn2'},(err,tr)=>{assert.equal(err,null);tracked=tr;});
    inst.requests.shift().cb(null,'{"player_url":"/s/player/rot1/player.js"}',200);
    assert.match(inst.requests[0].url,/youtubei\/v1\/player/);
    assert.equal(JSON.parse(inst.requests[0].options.body).playbackContext.contentPlaybackContext.signatureTimestamp,20512);
    inst.requests.shift().cb(null,JSON.stringify({playbackTracking:{videostatsPlaybackUrl:{baseUrl:'https://www.youtube.com/api/stats/playback?ei=2'},videostatsWatchtimeUrl:{baseUrl:'https://www.youtube.com/api/stats/watchtime?ei=2'}}}),200);
    assert.ok(tracked);assert.equal(inst.requests.length,0);
});
