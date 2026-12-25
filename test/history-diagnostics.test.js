const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('history records actual playback, ignores seek jumps and stops reporting after leaving',()=>{
    const pings=[],logs=[];
    const c={Auth:{signedIn:()=>true},DebugLog:{record:(event,data)=>logs.push({event,data})},YouTube:{historyInfo:(info,cb)=>cb(null,info.tracking),historyPing:(url,params,cb)=>{pings.push({url,params});cb(null);}}};vm.createContext(c);vm.runInContext(fs.readFileSync('app/watch-history.js','utf8'),c);
    c.WatchHistory.start({cpn:'synthetic-nonce1',duration:200,tracking:{videostatsPlaybackUrl:{baseUrl:'synthetic-playback'},videostatsWatchtimeUrl:{baseUrl:'synthetic-watchtime'}}});
    c.WatchHistory.tick(0,true);c.WatchHistory.tick(100,true);assert.equal(pings.length,0);
    for(let i=101;i<=106;i++)c.WatchHistory.tick(i,true);assert.equal(pings.length,2);assert.equal(pings[0].params.cpn.length,16);
    assert.equal(pings[1].params.st,'100.000');assert.equal(pings[1].params.et,'105.000');
    c.WatchHistory.tick(106,false);c.WatchHistory.tick(106,false);assert.equal(pings.length,2);
    for(let i=107;i<=140;i++)c.WatchHistory.tick(i,true);assert.equal(pings[1].url,'synthetic-watchtime');
    c.WatchHistory.stop();assert.equal(pings.at(-1).params.final,'1');let count=pings.length;c.WatchHistory.tick(150,true);assert.equal(pings.length,count);
    let late;c.YouTube.historyInfo=(info,cb)=>late=cb;
    c.WatchHistory.start({id:'synthetic02',cpn:'synthetic-nonce2',duration:200});for(let i=0;i<=6;i++)c.WatchHistory.tick(i,true);c.WatchHistory.stop();
    late(null,{videostatsPlaybackUrl:{baseUrl:'obsolete'},videostatsWatchtimeUrl:{baseUrl:'obsolete'}});assert.equal(pings.length,count);
    c.playerSettings={pauseWatchHistory:true};c.WatchHistory.start({id:'synthetic03'});
    for(let i=0;i<40;i++)c.WatchHistory.tick(i,true);c.WatchHistory.stop();assert.equal(pings.length,count);
});
test('history retries transient metadata and playback failures with bounds and stops on close or account switch',()=>{
    const tracking={videostatsPlaybackUrl:{baseUrl:'synthetic-playback'},videostatsWatchtimeUrl:{baseUrl:'synthetic-watchtime'}};
    function runScenario(opts){
        let signedIn=true,activeAccount='acc-1',infoCalls=0,playbackCalls=0;
        const pings=[];
        const c={
            Auth:{signedIn:()=>signedIn,accounts:()=>[{key:'acc-1',active:activeAccount==='acc-1'},{key:'acc-2',active:activeAccount==='acc-2'}]},
            DebugLog:{record(){}},
            YouTube:{
                historyInfo:(info,cb)=>{infoCalls++;cb(infoCalls<=opts.failInfo?'Network error':null,tracking);},
                historyPing:(url,params,cb)=>{
                    if(url==='synthetic-playback'){playbackCalls++;const err=playbackCalls<=opts.failPlayback?'Network error':null;pings.push({url,params,err});cb(err);return;}
                    pings.push({url,params,err:null});cb(null);
                }
            }
        };
        vm.createContext(c);vm.runInContext(fs.readFileSync('app/watch-history.js','utf8'),c);
        c.WatchHistory.start({id:'synthetic-retry',cpn:'synthetic-nonce1',duration:200});
        return {c,pings,counts:()=>({infoCalls,playbackCalls}),switchAccount:k=>{activeAccount=k;},signOut:()=>{signedIn=false;}};
    }
    let s=runScenario({failInfo:1,failPlayback:0});
    for(let i=0;i<=100;i++)s.c.WatchHistory.tick(i,true);
    assert.equal(s.counts().infoCalls,2);
    const wt1=s.pings.filter(p=>p.url==='synthetic-watchtime');
    assert.ok(wt1.length>=1);assert.equal(wt1[0].params.st,'0.000');assert.equal(wt1[0].params.et,'20.000');

    s=runScenario({failInfo:0,failPlayback:1});
    for(let i=0;i<=100;i++)s.c.WatchHistory.tick(i,true);
    assert.equal(s.counts().infoCalls,1);assert.equal(s.counts().playbackCalls,2);
    const wt2=s.pings.filter(p=>p.url==='synthetic-watchtime');
    assert.ok(wt2.length>=1);assert.equal(wt2[0].params.st,'0.000');assert.equal(wt2[0].params.et,'20.000');

    s=runScenario({failInfo:99,failPlayback:0});
    for(let i=0;i<=100;i++)s.c.WatchHistory.tick(i,true);
    assert.equal(s.counts().infoCalls,3);assert.equal(s.pings.length,0);

    s=runScenario({failInfo:1,failPlayback:0});
    for(let i=0;i<=10;i++)s.c.WatchHistory.tick(i,true);
    s.c.WatchHistory.stop();
    for(let i=11;i<=60;i++)s.c.WatchHistory.tick(i,true);
    assert.equal(s.counts().infoCalls,1);assert.equal(s.pings.length,0);

    s=runScenario({failInfo:1,failPlayback:0});
    for(let i=0;i<=10;i++)s.c.WatchHistory.tick(i,true);
    s.switchAccount('acc-2');
    for(let i=11;i<=60;i++)s.c.WatchHistory.tick(i,true);
    assert.equal(s.counts().infoCalls,1);assert.equal(s.pings.length,0);
});
test('history retains failed watchtime ranges with bounded retries and ignores stale replies after stop or account switch',()=>{
    const tracking={videostatsPlaybackUrl:{baseUrl:'synthetic-playback'},videostatsWatchtimeUrl:{baseUrl:'synthetic-watchtime'}};
    function setup(onWatchtime){
        let activeAccount='acc-1';
        const sent=[];
        const c={
            Auth:{signedIn:()=>true,accounts:()=>[{key:'acc-1',active:activeAccount==='acc-1'},{key:'acc-2',active:activeAccount==='acc-2'}]},
            DebugLog:{record(){}},
            YouTube:{
                historyInfo:(info,cb)=>cb(null,tracking),
                historyPing:(url,params,cb)=>{
                    if(url==='synthetic-playback'){cb(null);return;}
                    sent.push({params,cb});
                    if(onWatchtime)onWatchtime(params,cb,sent.length);
                    else cb(null);
                }
            }
        };
        vm.createContext(c);vm.runInContext(fs.readFileSync('app/watch-history.js','utf8'),c);
        c.WatchHistory.start({id:'synthetic-wt',cpn:'synthetic-nonce1',duration:300});
        return {c,sent,switchAccount:k=>{activeAccount=k;}};
    }
    const accepted=[];
    let h=setup((params,cb,n)=>{
        if(n===2){cb('Network error');return;}
        accepted.push({st:params.st,et:params.et,final:params.final});cb(null);
    });
    for(let i=0;i<=100;i++)h.c.WatchHistory.tick(i,true);
    h.c.WatchHistory.stop();
    assert.deepEqual(accepted,[
        {st:'0.000',et:'5.000',final:'0'},
        {st:'5.000',et:'65.000',final:'0'},
        {st:'65.000',et:'95.000',final:'0'},
        {st:'95.000',et:'100.000',final:'1'}
    ]);

    h=setup((params,cb,n)=>cb(n>=2?'Network error':null));
    for(let i=0;i<=160;i++)h.c.WatchHistory.tick(i,true);
    assert.deepEqual(h.sent.map(x=>[x.params.st,x.params.et]),[
        ['0.000','5.000'],
        ['5.000','35.000'],
        ['5.000','65.000'],
        ['5.000','95.000'],
        ['5.000','125.000'],
        ['125.000','155.000']
    ]);

    // A successful watchtime ping resets reportRetries so later transient errors can still retry.
    const recovered=[];
    h=setup((params,cb,n)=>{
        if(n===2||n===3||n===5){cb('Network error');return;}
        recovered.push([params.st,params.et]);cb(null);
    });
    for(let i=0;i<=190;i++)h.c.WatchHistory.tick(i,true);
    assert.ok(recovered.some(r=>r[0]==='95.000'&&r[1]==='155.000'));

    let pendingCb=null;
    h=setup((params,cb,n)=>{if(n===2){pendingCb=cb;return;}cb(null);});
    for(let i=0;i<=40;i++)h.c.WatchHistory.tick(i,true);
    assert.ok(pendingCb);
    h.c.WatchHistory.stop();
    const afterStop=h.sent.length;
    pendingCb('Network error');
    for(let i=41;i<=80;i++)h.c.WatchHistory.tick(i,true);
    assert.equal(h.sent.length,afterStop);

    pendingCb=null;
    h=setup((params,cb,n)=>{if(n===2){pendingCb=cb;return;}cb(null);});
    for(let i=0;i<=40;i++)h.c.WatchHistory.tick(i,true);
    h.switchAccount('acc-2');
    const afterSwitch=h.sent.length;
    pendingCb('Network error');
    for(let i=41;i<=80;i++)h.c.WatchHistory.tick(i,true);
    h.c.WatchHistory.stop();
    assert.equal(h.sent.length,afterSwitch);
});
test('diagnostics is off by default, survives restart when enabled, bounds storage, clears cleanly and accepts only safe typed fields',()=>{
    const map=new Map();let writes=0;
    const storage={getItem:k=>map.has(k)?map.get(k):null,setItem:(k,v)=>{map.set(k,v);writes++;},removeItem:k=>map.delete(k)};
    function load(){const c={localStorage:storage,window:{addEventListener(){}}};vm.createContext(c);vm.runInContext(fs.readFileSync('app/diagnostics.js','utf8'),c);return c.DebugLog;}
    // Off by default: zero writes on boot/record/player/active
    let log=load();
    assert.equal(log.isEnabled(),false);assert.equal(writes,0);assert.equal(log.read().length,0);
    log.record('open',{launch:1});log.active(true);log.player({state:'playing',video:{http:200},audio:{http:200}});
    assert.equal(writes,0);assert.equal(log.read().length,0);assert.equal(map.has('ttl-diagnostics'),false);
    // Enable via settings: persists across restart, records unclean-exit, bounds at 160, filters unsafe fields
    map.set('omega-settings',JSON.stringify({diagnostics:true}));
    log=load();assert.equal(log.isEnabled(),true);
    log.record('player',{state:'audio-error',code:302,url:'https://secret.test/?token=synthetic',title:'Private title',position:2});
    assert.doesNotMatch(map.get('ttl-diagnostics'),/Private|secret|token/);log.active(true);log=load();assert.equal(log.read().some(r=>r.event==='unclean-exit'),true);
    for(let i=0;i<200;i++)log.record('seek',{position:i});assert.equal(log.read().length,160);
    writes=0;log.player({state:'playing',video:{http:200},audio:{http:200}});
    assert.equal(writes,1);assert.deepEqual(JSON.parse(map.get('ttl-diagnostics')).entries.slice(-3).map(r=>r.event),['player','network','network']);
    // When YouTube.cdnCode is present, network entries store only sanitized 3-letter IATA tags, never full hostnames
    const ytCtx=vm.createContext({});vm.runInContext(fs.readFileSync('app/youtube.js','utf8'),ytCtx);
    const cWithYt={localStorage:storage,window:{addEventListener(){}},YouTube:ytCtx.YouTube};vm.createContext(cWithYt);vm.runInContext(fs.readFileSync('app/diagnostics.js','utf8'),cWithYt);
    cWithYt.DebugLog.player({state:'buffering',video:{http:206,tls:'QUIC/H3',host:'rr6---sn-jvhnu5g-n8vk.googlevideo.com',baseHost:'rr4---sn-u14g55-c8.googlevideo.com'},audio:{http:206,tls:'TLSv1.3',host:'rr2---sn-u15hn5-c5.googlevideo.com'}});
    const netRows=cWithYt.DebugLog.read().slice(-2);
    assert.equal(netRows[0].cdn,'fra-svo');assert.equal(netRows[0].tls,'quic-h3');
    assert.equal(netRows[1].cdn,'ams');assert.equal(netRows[1].tls,'tls13');
    assert.doesNotMatch(map.get('ttl-diagnostics'),/googlevideo\.com|jvhnu5g/);
    log.record('launch',{launch:3,state:'ready',stage:'prepare',elapsed:2.45,reason:'unplayable',cacheHit:true,url:'https://secret.test/'});
    const last=log.read().at(-1);
    assert.equal(last.event,'launch');assert.equal(last.launch,3);assert.equal(last.elapsed,2.45);assert.equal(last.reason,'unplayable');assert.equal(last.cacheHit,true);assert.equal(last.url,undefined);
    // Clear removes stored entries; turning off stops further writes while preserving existing readable entries until cleared
    log.clear();assert.equal(log.read().length,0);assert.equal(map.has('ttl-diagnostics'),false);
    log.record('open',{launch:4});assert.equal(log.read().length,1);
    log.setEnabled(false);writes=0;log.record('stop');assert.equal(writes,0);assert.equal(log.read().length,1);
    log.clear();assert.equal(log.read().length,0);
});
