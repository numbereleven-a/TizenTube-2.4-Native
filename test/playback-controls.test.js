const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
function setup(){
    const nodes={},requests=[],actions=[],ratings=[],messages=[],qualities=[],jumps=[];
    const document={activeElement:null,createElement(){const n={children:[],hidden:true,setAttribute(k,v){this[k]=String(v);},appendChild(c){this.children.push(c);},focus(){document.activeElement=this;},click(){this.onclick();}};Object.defineProperty(n,'firstChild',{get(){return this.children[0];}});Object.defineProperty(n,'textContent',{set(v){this.text=v;this.children=[];},get(){return this.text;}});return n;},getElementById(id){return nodes[id]||(nodes[id]=this.createElement());}};
    const context={document,playerSettings:{codec:'h264',sponsor:true},NativeNet:{request:(url,opts,cb)=>requests.push({url,cb})},YouTube:{rating:(id,cb)=>ratings.push({id,cb}),qualities:info=>info.formats.slice().sort((a,b)=>b.height-a.height).map(f=>[f,{}]),qualityLabel:f=>f.height+'p',select:(info,settings)=>[info.formats.filter(f=>f.height<=settings.height).sort((a,b)=>b.height-a.height)[0],{}],interact:(action,id,cb)=>actions.push({action,id,cb})}};
    vm.createContext(context);vm.runInContext(fs.readFileSync('app/playback-controls.js','utf8'),context);
    const info={id:'synthetic01',channelId:'UCsynthetic',formats:[{height:720,fps:30},{height:1080,fps:60}],captions:[{baseUrl:'https://example.test/captions?fmt=srv3',languageCode:'en'}]};
    let pauses=0;
    const hooks={toast:m=>messages.push(m),quality:p=>qualities.push(p),chapter:t=>jumps.push(t),pause:()=>pauses++,reveal:()=>{document.getElementById('hud').hidden=false;},sponsor:()=>{context.playerSettings.sponsor=false;}};
    context.PlaybackControls.start(info,hooks);
    for(const id of ['play-pause','play-quality','play-like','play-subscribe','play-channel','play-captions','play-sponsor','play-more']){
        const button=document.getElementById(id);if(id!=='play-channel')button.hidden=false;
        document.getElementById('play-actions').appendChild(button);
    }
    function click(label){nodes['play-options'].children.find(b=>b.textContent.indexOf(label)>=0).click();}
    return {context,nodes,requests,actions,ratings,messages,qualities,jumps,info,hooks,click,pauses:()=>pauses};
}
test('playback menu selects a real quality, consumes Back and requires explicit account action',()=>{
    const s=setup(),p=s.context.PlaybackControls;
    assert.equal(p.key(13),true);assert.equal(s.pauses(),0);assert.equal(s.context.document.activeElement,s.nodes['seek-bar']);
    p.key(13);assert.equal(s.pauses(),1);p.key(13);assert.equal(s.pauses(),2);
    p.key(40);p.key(13);assert.equal(s.pauses(),3);
    s.nodes['play-quality'].click();assert.equal(s.actions.length,0);
    s.click('1080p');assert.equal(s.qualities[0][0].height,1080);assert.equal(s.nodes['play-options'].hidden,true);
    s.nodes['play-like'].click();s.nodes['play-like'].click();assert.equal(s.actions.length,1);
    s.actions[0].cb('Rejected');assert.equal(s.messages.at(-1),'Rejected');
    s.nodes['seek-bar'].focus();p.key(38);s.click('В начало видео');assert.deepEqual(s.jumps,[0]);
    assert.equal(p.key(10009),true);assert.equal(s.nodes['play-options'].hidden,true);
    const channelId='UC'+'x'.repeat(22);
    let opened;
    p.start({...s.info,channelId},{...s.hooks,channel:id=>opened=id});
    s.hooks.reveal();s.nodes['play-subscribe'].focus();p.key(39);p.key(13);
    assert.equal(opened,channelId);
    s.context.PlaybackControls.start({...s.info,isLive:true},s.hooks);s.nodes['seek-bar'].focus();assert.equal(p.key(38),true);assert.equal(s.nodes['play-options'].hidden,true);
});
test('captions follow native time, support seeking backwards and discard obsolete responses',()=>{
    const s=setup(),p=s.context.PlaybackControls;s.nodes['play-captions'].click();s.click('Субтитры: en');
    assert.match(s.requests[0].url,/fmt=json3/);assert.doesNotMatch(s.requests[0].url,/srv3/);
    s.requests[0].cb(null,JSON.stringify({events:[{tStartMs:1000,dDurationMs:2000,segs:[{utf8:'Synthetic caption'}]}]}));
    p.tick(2);assert.equal(s.nodes.captions.textContent,'Synthetic caption');p.tick(4);assert.equal(s.nodes.captions.textContent,'');p.tick(1.5);assert.equal(s.nodes.captions.textContent,'Synthetic caption');
    s.nodes['play-captions'].click();s.click('Субтитры: en');p.stop();s.requests[1].cb(null,JSON.stringify({events:[{tStartMs:0,dDurationMs:9000,segs:[{utf8:'Stale'}]}]}));p.tick(2);assert.equal(s.nodes.captions.textContent,'');
});
test('like state loads from the account and changes only after successful actions',()=>{
    const s=setup(),like=s.nodes['play-like'],label=s.nodes['play-like-label'];
    s.ratings[0].cb(null,true);assert.equal(like['aria-pressed'],'true');assert.equal(like.className,'is-liked');assert.match(label.textContent,/✓/);
    like.click();assert.equal(s.actions[0].action,'removelike');s.actions[0].cb('Rejected');assert.equal(like['aria-pressed'],'true');
    like.click();s.actions[1].cb(null);assert.equal(like['aria-pressed'],'false');assert.equal(like.className,'');
    like.click();s.nodes['play-captions'].click();s.click('Субтитры: выключить');s.actions[2].cb(null);assert.equal(like['aria-pressed'],'true');
    s.context.PlaybackControls.start({...s.info,id:'synthetic02'},s.hooks);assert.equal(like['aria-pressed'],'mixed');
    like.click();s.actions[3].cb(null);s.ratings[1].cb(null,false);assert.equal(like['aria-pressed'],'true');
    like.click();s.context.PlaybackControls.start({...s.info,id:'synthetic03'},s.hooks);s.actions[4].cb(null);assert.equal(like['aria-pressed'],'mixed');
});
test('native integration handles seek preview, idle hiding and optional pause until OK',()=>{
    const nodes={},commands=[],timers=new Map(),listeners={},storage={};let timerId=0,callbacks,sponsorSeek,restored=0;
    const document={activeElement:null,createElement(){return {style:{},hidden:false,children:[],events:{},postMessage:m=>commands.push({...m}),focus(){document.activeElement=this;},appendChild(child){this.children.push(child);},addEventListener(type,cb){this.events[type]=cb;},click(){this.onclick();},querySelectorAll:()=>[]};},getElementById(id){return nodes[id]||(nodes[id]=this.createElement());},addEventListener:(type,cb)=>listeners[type]=cb};
    document.getElementById('native-container').addEventListener=(type,cb)=>listeners['native-'+type]=cb;
    document.getElementById('search-suggestions').hidden=true;
    const info={id:'synthetic01',cpn:'synthetic-nonce1',title:'Synthetic',duration:200,userAgent:'synthetic',formats:[]},pair=[{height:1080,fps:60,url:'https://example.test/v',contentLength:'100'},{url:'https://example.test/a',contentLength:'100'}];
    const context={document,localStorage:{getItem:k=>storage[k]||null,setItem:(k,v)=>storage[k]=v},setTimeout:(cb,delay)=>{timers.set(++timerId,{cb,delay});return timerId;},clearTimeout:id=>timers.delete(id),SponsorBlock:function(seek){sponsorSeek=seek;this.reset=function(){};this.load=function(){};this.tick=function(){};},NativeNet:{attach(){},receive(){}},Shell:{ready(){},remember(){},restore(){restored++;},results(){},key(){return false;}},PlaybackControls:{start:(i,h)=>callbacks=h,dismiss(){document.getElementById('play-options').hidden=true;},stop(){},tick(){},key(){return false;}},YouTube:{codec:()=> 'h264',qualityLabel:f=>f.height+'p',init:cb=>cb(null),player:(id,cb)=>cb(null,info),select:()=>pair}};
    context.DebugLog={record(){},active(){},player(){}};context.WatchHistory={start(){},stop(){},tick(){}};
    let cancelled=0;context.StreamDecipher={cancel(){cancelled++;}};
    vm.createContext(context);vm.runInContext(fs.readFileSync('app/app.js','utf8'),context);
    function native(state,position,ready=true,session=commands.filter(m=>m.command==='open').at(-1).session){listeners['native-message']({data:{type:'player',state,position,duration:200,ready,session}});}
    function key(keyCode){listeners.keydown({keyCode,preventDefault(){}});}
    function fire(delay){const entry=[...timers].filter(([id,t])=>t.delay===delay).at(-1);assert.ok(entry);timers.delete(entry[0]);entry[1].cb();}
    listeners['native-message']({data:{type:'ready',ok:true,nativePlayer:true,elementaryStreams:true}});context.omegaOpen(info.id);native('playing',30);
    native('loading',0,false);key(39);fire(650);assert.equal(nodes['seek-preview'].hidden,true);
    native('playing',30);assert.equal(nodes.time.textContent,'0:30 / 3:20');
    key(39);key(39);assert.match(nodes['seek-preview'].textContent,/0:50.*\+0:20/);native('playing',31);assert.match(nodes['seek-preview'].textContent,/0:50/);
    assert.equal(nodes.progress.style.width,'15%');assert.equal(nodes['seek-change'].className,'forward');assert.equal(nodes['seek-change'].style.left,'15%');assert.equal(nodes['seek-change'].style.width,'10%');assert.equal(nodes['seek-marker'].style.left,'25%');
    fire(650);assert.equal(commands.at(-1).position,50);assert.equal(commands.some(m=>m.command==='pause'),false);assert.equal(nodes['seek-change'].hidden,false);native('seek-complete',50);assert.equal(nodes['seek-change'].hidden,true);assert.equal(nodes.progress.style.width,'25%');key(10252);
    const oldSession=commands.filter(m=>m.command==='open').at(-1).session;
    callbacks.quality(pair);const beforeStale=commands.length;native('playing',51,true,oldSession);assert.equal(commands.length,beforeStale);
    native('playing',0);assert.equal(commands.at(-1).command,'seek');assert.equal(commands.at(-1).position,50);assert.equal(commands.at(-2).command,'pause');
    native('seek-complete',50);context.playerSettings.pauseAfterSeek=true;
    key(39);const timer=[...timers].find(([id,t])=>t.delay===5000)[0];fire(650);assert.equal(commands.at(-1).position,60);assert.equal(document.activeElement,nodes['seek-bar']);native('seek-complete',60);assert.equal(timers.has(timer),true);
    context.PlaybackControls.key=()=>true;key(40);assert.equal(timers.has(timer),false);context.PlaybackControls.key=()=>false;
    fire(5000);assert.equal(nodes.hud.hidden,true);assert.equal(nodes['play-options'].hidden,true);
    key(13);assert.equal(commands.at(-1).command,'resume');native('playing',61);
    key(39);fire(650);assert.equal(commands.at(-2).command,'pause');assert.equal(commands.at(-1).command,'seek');native('seek-complete',71);
    fire(5000);key(13);assert.equal(commands.at(-1).command,'resume');native('playing',75);
    const before=commands.length;sponsorSeek(110);assert.deepEqual(commands.slice(before).map(m=>m.command),['seek']);
    native('audio-error',110);assert.equal(restored,1);assert.equal(nodes.home.hidden,false);assert.equal(nodes.hud.hidden,true);
    assert.equal(JSON.parse(storage['omega-resume:guest'])[0][1],75);
    context.omegaOpen(info.id);callbacks.quality(pair);native('playing',0);assert.equal(commands.at(-1).command,'seek');assert.equal(commands.at(-1).position,75);
    native('seek-complete',75);native('playing',90);key(10009);assert.equal(JSON.parse(storage['omega-resume:guest'])[0][1],90);
    vm.runInContext(fs.readFileSync('app/app.js','utf8'),context);listeners['native-message']({data:{type:'ready',ok:true,nativePlayer:true,elementaryStreams:true}});
    context.omegaOpen(info.id);native('playing',0);assert.equal(commands.at(-1).position,90);native('seek-complete',90);
    callbacks.chapter(0);assert.equal(nodes['seek-change'].className,'backward');assert.equal(nodes['seek-change'].style.left,'0%');assert.equal(nodes['seek-change'].style.width,'45%');assert.equal(nodes.progress.style.width,'45%');native('seek-complete',0);assert.equal(nodes['seek-marker'].hidden,true);key(10009);assert.equal(JSON.parse(storage['omega-resume:guest'])[0][1],0);
    context.omegaOpen(info.id);native('playing',0);assert.equal(commands.at(-1).command,'open');native('playing',199);native('ended',200);assert.equal(JSON.parse(storage['omega-resume:guest']).length,0);
    let pendingPlayer;context.YouTube.player=(id,cb)=>pendingPlayer=cb;
    context.omegaOpen(info.id);const obsolete=pendingPlayer;key(10009);assert.equal(cancelled,1);
    context.omegaOpen(info.id);const currentPlayer=pendingPlayer,openCount=commands.filter(m=>m.command==='open').length;
    obsolete(null,info);assert.equal(commands.filter(m=>m.command==='open').length,openCount);
    currentPlayer(null,info);assert.equal(commands.filter(m=>m.command==='open').length,openCount+1);
    native('invalid-url',0,false);assert.equal(nodes.home.hidden,false);assert.match(nodes.status.textContent,/invalid-url/);
    context.YouTube.player=(id,cb)=>cb(null,{...info,id});let nextReply;
    context.YouTube.next=(id,cb)=>nextReply=cb;context.playerSettings.autoplay=true;
    context.omegaOpen(info.id);native('playing',199);native('ended',200);
    const previousOpens=commands.filter(m=>m.command==='open').length;
    nextReply(null,'synthetic02');assert.equal(commands.filter(m=>m.command==='open').length,previousOpens+1);
    native('playing',199);native('ended',200);const cancelledNext=nextReply;key(10009);
    const cancelledOpens=commands.filter(m=>m.command==='open').length;cancelledNext(null,'synthetic03');
    assert.equal(commands.filter(m=>m.command==='open').length,cancelledOpens);
    context.Auth={signedIn:()=>true};const accountRequests=[];
    context.YouTube.player=(id,cb,current,progress,account)=>{accountRequests.push(!!account);cb(null,{...info,id,accountPlayer:!!account});};
    context.omegaOpen(info.id);native('playing',30);key(10252);
    const oldAccountSession=commands.filter(m=>m.command==='open').at(-1).session;
    listeners['native-message']({data:{type:'player',state:'reconnecting',code:0,position:30,duration:200,ready:true,session:oldAccountSession,audio:{http:503,serverRetries:1}}});
    assert.deepEqual(accountRequests,[false]);
    listeners['native-message']({data:{type:'player',state:'reconnecting',code:0,position:30,duration:200,ready:true,session:oldAccountSession,audio:{http:503,serverRetries:2}}});
    assert.deepEqual(accountRequests,[false,false]);native('playing',0);assert.equal(commands.at(-1).command,'seek');assert.equal(commands.at(-1).position,30);assert.equal(commands.at(-2).command,'pause');
    listeners['native-message']({data:{type:'player',state:'audio-error',code:503,position:30,duration:200,ready:false,session:oldAccountSession}});assert.equal(nodes.home.hidden,true);
    native('seek-complete',30);
    listeners['native-message']({data:{type:'player',state:'reconnecting',code:0,position:30,duration:200,ready:true,session:commands.filter(m=>m.command==='open').at(-1).session,audio:{http:503,serverRetries:2}}});
    assert.deepEqual(accountRequests,[false,false,true]);native('playing',0);native('seek-complete',30);
    listeners['native-message']({data:{type:'player',state:'audio-error',code:503,position:30,duration:200,ready:true,session:commands.filter(m=>m.command==='open').at(-1).session}});assert.equal(nodes.home.hidden,false);assert.equal(accountRequests.length,3);
    let pendingAccount;const canceledBefore=cancelled;
    context.YouTube.player=(id,cb,current,progress,account)=>{if(account)pendingAccount=cb;else cb(null,{...info,id});};
    context.omegaOpen(info.id);
    const startup503Session=commands.filter(m=>m.command==='open').at(-1).session;
    listeners['native-message']({data:{type:'player',state:'reconnecting',code:0,position:0,duration:200,ready:false,session:startup503Session,audio:{http:503,serverRetries:1}}});
    assert.equal(pendingAccount,undefined);
    listeners['native-message']({data:{type:'player',state:'reconnecting',code:0,position:0,duration:200,ready:false,session:startup503Session,audio:{http:503,serverRetries:2}}});
    assert.ok(pendingAccount);key(10009);assert.equal(nodes.home.hidden,false);assert.equal(cancelled,canceledBefore+1);
    const canceledAccountOpens=commands.filter(m=>m.command==='open').length;pendingAccount(null,{...info,accountPlayer:true});assert.equal(commands.filter(m=>m.command==='open').length,canceledAccountOpens);
    nodes['search-form'].hidden=false;nodes.query.value='synthetic';nodes.query.focus();let suggestionsReply,searched;
    context.NativeNet.request=(url,options,cb)=>suggestionsReply=cb;
    nodes.query.events.input();fire(350);suggestionsReply(null,JSON.stringify(['synthetic',['synthetic one','synthetic two','synthetic three']]));
    const suggestions=nodes['search-suggestions'].children;
    key(38);assert.equal(document.activeElement,suggestions[2]);key(38);assert.equal(document.activeElement,suggestions[1]);
    key(40);key(40);assert.equal(document.activeElement,nodes.search);assert.equal(nodes['search-suggestions'].hidden,true);assert.equal(nodes.query.value,'synthetic');
    nodes['search-suggestions'].hidden=false;nodes.query.focus();
    key(40);assert.equal(document.activeElement,suggestions[0]);key(38);assert.equal(document.activeElement,nodes.search);assert.equal(nodes['search-suggestions'].hidden,true);
    nodes['search-suggestions'].hidden=false;nodes.query.focus();
    if(listeners.keyup)listeners.keyup({keyCode:38});assert.equal(document.activeElement,nodes.query);
    key(65385);assert.equal(document.activeElement,suggestions[2]);key(10009);assert.equal(document.activeElement,nodes.search);assert.equal(nodes['search-suggestions'].hidden,true);
    nodes['search-suggestions'].hidden=false;nodes.query.focus();
    let prevented=false;listeners.keydown({keyCode:229,preventDefault(){prevented=true;}});assert.equal(prevented,false);
    context.YouTube.search=(query,cb)=>{searched=query;cb(null,[]);};context.Shell.searching=()=>{};
    key(38);key(13);assert.equal(searched,'synthetic three');assert.equal(nodes['search-suggestions'].hidden,true);
    const liveInfo={id:'syntheticLive',cpn:'synthetic-nonce2',title:'Synthetic Live',duration:0,isLive:true,userAgent:'synthetic',formats:[]};
    context.YouTube.player=(id,cb)=>cb(null,liveInfo);
    context.YouTube.select=()=>[{height:1080,fps:30,url:'https://example.test/lv'},{url:'https://example.test/la'}];
    context.omegaOpen(liveInfo.id);
    const liveOpen=commands.filter(m=>m.command==='open').at(-1);
    assert.equal(liveOpen.live,true);assert.equal(liveOpen.duration,0);
    assert.equal(liveOpen.tracks[0].length,0);assert.equal(liveOpen.tracks[1].length,0);
    assert.equal(nodes['sb-status'].textContent,'Прямой эфир');
    listeners['native-message']({data:{type:'player',state:'playing',position:12,duration:0,ready:true,session:liveOpen.session}});
    assert.equal(nodes.time.textContent,'0:12 · Прямой эфир');assert.equal(nodes.progress.style.width,'100%');
    const beforeSeekCount=commands.filter(m=>m.command==='seek').length;
    key(39);assert.equal(nodes.toast.textContent,'Перемотка недоступна в прямом эфире');
    callbacks.chapter(0);callbacks.jump(60);
    assert.equal(commands.filter(m=>m.command==='seek').length,beforeSeekCount);
    callbacks.quality([{height:720,fps:30,url:'https://example.test/lv720'},{url:'https://example.test/la'}]);
    const switchedOpen=commands.filter(m=>m.command==='open').at(-1);
    listeners['native-message']({data:{type:'player',state:'playing',position:0,duration:0,ready:true,session:switchedOpen.session}});
    assert.equal(commands.filter(m=>m.command==='seek').length,beforeSeekCount);
    callbacks.reveal(true);assert.equal(nodes.hud.hidden,false);
    assert.equal([...timers.values()].filter(t=>t.delay===5000).length,0);
    callbacks.reveal(false);fire(5000);assert.equal(nodes.hud.hidden,true);
    let stageCb,doneCb;
    context.YouTube.player=(id,cb,cur,onProgress)=>{doneCb=cb;stageCb=onProgress;};
    context.omegaOpen('fallbackId','Fallback Card Title',false,false,'2 дня назад');
    stageCb('prepare');assert.equal(nodes.status.className,'preparing');assert.match(nodes.status.textContent,/Подготовка видео/);
    doneCb(null,{...info,id:'fallbackId',title:'fallbackId',author:'Synthetic Channel'});
    assert.equal(nodes.title.textContent,'Fallback Card Title');assert.equal(nodes['video-meta'].textContent,'Synthetic Channel · 2 дня назад');assert.equal(nodes.status.className,'');
    callbacks.meta({date:'20 нояб. 2026 г.',relativeDate:'2 дня назад'});
    assert.equal(nodes['video-meta'].textContent,'Synthetic Channel · 20 нояб. 2026 г. · 2 дня назад');
    assert.equal(nodes['pause-indicator'].hidden,true);assert.equal(nodes['play-pause'].className,'');
    key(10252);assert.equal(nodes['pause-indicator'].hidden,false);assert.equal(nodes['play-pause'].className,'is-paused');
    key(10252);assert.equal(nodes['pause-indicator'].hidden,true);assert.equal(nodes['play-pause'].className,'');
    key(10252);assert.equal(nodes['pause-indicator'].hidden,false);key(10009);assert.equal(nodes['pause-indicator'].hidden,true);
    const v248={itag:248,height:1080,fps:30,url:'https://example.test/v248',contentLength:'100'},v137={itag:137,height:1080,fps:30,url:'https://example.test/v137',contentLength:'100'},a140={itag:140,url:'https://example.test/a140',contentLength:'100'},a139={itag:139,url:'https://example.test/a139',contentLength:'100'};
    context.YouTube.player=(id,cb,cur,prog,acc)=>cb(null,{...info,id,accountPlayer:!!acc,formats:acc?[]:[v248,v137,a140,a139]});
    context.YouTube.select=(inf,set,excl)=>inf.accountPlayer?null:[excl&&excl[248]?v137:v248,excl&&excl[140]?a139:a140];
    context.omegaOpen('fbTest');
    let fbOpen=commands.filter(m=>m.command==='open').at(-1);
    assert.match(fbOpen.tracks[0].url,/v248/);
    listeners['native-message']({data:{type:'player',state:'video-error',code:0,position:0,duration:200,ready:false,session:fbOpen.session,video:{http:0,tls:'TLSv1.3'},audio:{http:200,tls:'TLSv1.3'}}});
    fbOpen=commands.filter(m=>m.command==='open').at(-1);
    assert.match(fbOpen.tracks[0].url,/v137/);
    listeners['native-message']({data:{type:'player',state:'reconnecting',code:0,position:0,duration:200,ready:false,session:fbOpen.session,audio:{http:503,serverRetries:1}}});
    assert.match(commands.filter(m=>m.command==='open').at(-1).tracks[1].url,/a140/);
    listeners['native-message']({data:{type:'player',state:'reconnecting',code:0,position:0,duration:200,ready:false,session:fbOpen.session,audio:{http:503,serverRetries:2}}});
    fbOpen=commands.filter(m=>m.command==='open').at(-1);
    assert.match(fbOpen.tracks[1].url,/a139/);
    context.omegaOpen('appendTest');
    fbOpen=commands.filter(m=>m.command==='open').at(-1);
    listeners['native-message']({data:{type:'player',state:'video-append-error',code:-12,position:0,duration:200,ready:true,session:fbOpen.session}});
    fbOpen=commands.filter(m=>m.command==='open').at(-1);
    assert.match(fbOpen.tracks[0].url,/v137/);
    listeners['native-message']({data:{type:'player',state:'audio-append-error',code:-12,position:0,duration:200,ready:true,session:fbOpen.session}});
    fbOpen=commands.filter(m=>m.command==='open').at(-1);
    assert.match(fbOpen.tracks[0].url,/v137/);
    assert.match(fbOpen.tracks[1].url,/a139/);
    const debugEvents=[];context.DebugLog.record=(event,data)=>debugEvents.push({event,data});
    context.YouTube.player=(id,cb,cur,prog,acc,ref)=>cb(null,{...info,id,accountPlayer:!!acc,formats:[v248,v137,a140]});
    context.YouTube.select=(inf,set,excl)=>{
        const v=[v248,v137].find(f=>!(excl&&excl[f.itag]));
        const a=[a140].find(f=>!(excl&&excl[f.itag]));
        return v&&a?[v,a]:null;
    };
    context.omegaOpen('videoRefreshFb');
    fbOpen=commands.filter(m=>m.command==='open').at(-1);
    assert.match(fbOpen.tracks[0].url,/v248/);assert.match(fbOpen.tracks[1].url,/a140/);
    listeners['native-message']({data:{type:'player',state:'playing',position:50,duration:200,ready:true,session:fbOpen.session}});
    context.YouTube.player=(id,cb)=>cb('Refresh failed');
    listeners['native-message']({data:{type:'player',state:'video-error',code:0,position:50,duration:200,ready:true,session:fbOpen.session}});
    assert.equal(nodes.home.hidden,true);
    fbOpen=commands.filter(m=>m.command==='open').at(-1);
    assert.match(fbOpen.tracks[0].url,/v137/);assert.match(fbOpen.tracks[1].url,/a140/);
    assert.ok(debugEvents.some(e=>e.event==='metadata'&&e.data.state==='video-format-fallback'&&e.data.code===0));
    assert.equal(debugEvents.some(e=>e.event==='metadata'&&e.data.state==='audio-format-fallback'),false);
    listeners['native-message']({data:{type:'player',state:'playing',position:0,duration:200,ready:true,session:fbOpen.session}});
    assert.equal(commands.at(-1).command,'seek');assert.equal(commands.at(-1).position,50);
    let refresh403Count=0;const refresh403Accounts=[];
    const v720a={itag:136,height:720,fps:30,url:'https://example.test/v720a',contentLength:'100'},v720b={itag:247,height:720,fps:30,url:'https://example.test/v720b',contentLength:'100'};
    context.YouTube.player=(id,cb)=>cb(null,{...info,id,formats:[v248,v720a,v720b,a140]});
    context.YouTube.select=(inf,set,excl)=>{
        const vids=(inf.formats||[]).filter(f=>f.height&&f.height<=set.height&&!(excl&&excl[f.itag])).sort((a,b)=>b.height-a.height);
        const auds=(inf.formats||[]).filter(f=>!f.height&&!(excl&&excl[f.itag]));
        return vids.length&&auds.length?[vids[0],auds[0]]:null;
    };
    context.omegaOpen('http403Test');
    let open403=commands.filter(m=>m.command==='open').at(-1);
    listeners['native-message']({data:{type:'player',state:'playing',position:50,duration:200,ready:true,session:open403.session}});
    key(10252);
    context.YouTube.player=(id,cb,cur,prog,acc)=>{refresh403Count++;refresh403Accounts.push(!!acc);cb(null,{...info,id,accountPlayer:!!acc,formats:[{...v248,url:'https://example.test/v248-fresh-'+refresh403Count},a140]});};
    listeners['native-message']({data:{type:'player',state:'video-error',code:403,position:50,duration:200,ready:true,session:open403.session}});
    assert.equal(refresh403Count,1);assert.deepEqual(refresh403Accounts,[false]);assert.equal(nodes.home.hidden,true);
    open403=commands.filter(m=>m.command==='open').at(-1);assert.match(open403.tracks[0].url,/v248-fresh-1/);
    listeners['native-message']({data:{type:'player',state:'playing',position:0,duration:200,ready:true,session:open403.session}});
    assert.equal(commands.at(-2).command,'pause');assert.equal(commands.at(-1).command,'seek');assert.equal(commands.at(-1).position,50);
    listeners['native-message']({data:{type:'player',state:'seek-complete',position:50,duration:200,ready:true,session:open403.session}});
    listeners['native-message']({data:{type:'player',state:'video-error',code:403,position:50,duration:200,ready:true,session:open403.session}});
    assert.equal(refresh403Count,2);assert.deepEqual(refresh403Accounts,[false,true]);assert.equal(nodes.home.hidden,true);
    open403=commands.filter(m=>m.command==='open').at(-1);
    listeners['native-message']({data:{type:'player',state:'playing',position:50,duration:200,ready:true,session:open403.session}});
    listeners['native-message']({data:{type:'player',state:'video-error',code:403,position:50,duration:200,ready:true,session:open403.session}});
    assert.equal(refresh403Count,2);assert.equal(nodes.home.hidden,false);
    // Repeated mid-playback audio-error 403 escalates to signed account streams and then falls back to alternate audio itag.
    const audio403Calls=[];
    context.YouTube.player=(id,cb,cur,prog,acc)=>{audio403Calls.push(!!acc);cb(null,{...info,id,accountPlayer:!!acc,formats:[v248,{...a140,url:'https://example.test/a140-r'+audio403Calls.length},a139]});};
    context.omegaOpen('audio403Test');
    let a403Open=commands.filter(m=>m.command==='open').at(-1);
    listeners['native-message']({data:{type:'player',state:'playing',position:2,duration:1495,ready:true,session:a403Open.session}});
    listeners['native-message']({data:{type:'player',state:'audio-error',code:403,position:2,duration:1495,ready:true,session:a403Open.session}});
    assert.deepEqual(audio403Calls,[false,false]);
    a403Open=commands.filter(m=>m.command==='open').at(-1);
    listeners['native-message']({data:{type:'player',state:'playing',position:2,duration:1495,ready:true,session:a403Open.session}});
    listeners['native-message']({data:{type:'player',state:'audio-error',code:403,position:2,duration:1495,ready:true,session:a403Open.session}});
    assert.deepEqual(audio403Calls,[false,false,true]);
    a403Open=commands.filter(m=>m.command==='open').at(-1);assert.match(a403Open.tracks[1].url,/a140-r3/);
    listeners['native-message']({data:{type:'player',state:'playing',position:2,duration:1495,ready:true,session:a403Open.session}});
    listeners['native-message']({data:{type:'player',state:'audio-error',code:403,position:2,duration:1495,ready:true,session:a403Open.session}});
    assert.equal(audio403Calls.length,3);assert.equal(nodes.home.hidden,true);
    a403Open=commands.filter(m=>m.command==='open').at(-1);assert.match(a403Open.tracks[1].url,/a139/);
    key(10009);
    const seenQualityArgs=[];
    context.playerSettings.height=1080;
    context.YouTube.player=(id,cb,cur,prog,acc,qual)=>{seenQualityArgs.push(qual);cb(null,{...info,id,formats:[v248,v720a,v720b,a140]});};
    context.omegaOpen('manual720');
    callbacks.quality([v720a,a140]);
    let qOpen=commands.filter(m=>m.command==='open').at(-1);
    assert.match(qOpen.tracks[0].url,/v720a/);
    listeners['native-message']({data:{type:'player',state:'playing',position:40,duration:200,ready:true,session:qOpen.session}});
    context.YouTube.player=(id,cb,cur,prog,acc,qual)=>{seenQualityArgs.push(qual);cb(null,{...info,id,formats:[v248,a140]});};
    listeners['native-message']({data:{type:'player',state:'video-error',code:0,position:40,duration:200,ready:true,session:qOpen.session}});
    assert.deepEqual({...seenQualityArgs.at(-1)},{codec:'h264',height:720});
    qOpen=commands.filter(m=>m.command==='open').at(-1);
    assert.match(qOpen.tracks[0].url,/v720b/);
    const aEn={itag:140,url:'https://example.test/a-en',contentLength:'100',audioTrack:{id:'en.4',displayName:'Английский (оригинальная)',audioIsDefault:true}};
    const aRu={itag:140,url:'https://example.test/a-ru',contentLength:'100',audioTrack:{id:'ru.3',displayName:'Русский',audioIsDefault:false}};
    context.YouTube.player=(id,cb,cur,prog,acc,qual)=>{seenQualityArgs.push(qual);cb(null,{...info,id,formats:[v248,aEn,aRu]});};
    context.YouTube.select=(inf,set)=>[v248,set&&set.audioTrackId==='ru.3'?aRu:aEn];
    context.omegaOpen('multiAudio');
    let aOpen=commands.filter(m=>m.command==='open').at(-1);
    assert.match(aOpen.tracks[1].url,/a-en/);assert.match(nodes.format.textContent,/Английский/);
    listeners['native-message']({data:{type:'player',state:'playing',position:45,duration:200,ready:true,session:aOpen.session}});
    callbacks.audio({id:'ru.3',label:'Русский',format:aRu});
    aOpen=commands.filter(m=>m.command==='open').at(-1);
    assert.match(aOpen.tracks[0].url,/v248/);assert.match(aOpen.tracks[1].url,/a-ru/);assert.match(nodes.format.textContent,/Русский/);
    listeners['native-message']({data:{type:'player',state:'playing',position:0,duration:200,ready:true,session:aOpen.session}});
    assert.equal(commands.at(-1).command,'seek');assert.equal(commands.at(-1).position,45);
    listeners['native-message']({data:{type:'player',state:'seek-complete',position:45,duration:200,ready:true,session:aOpen.session}});
    listeners['native-message']({data:{type:'player',state:'video-error',code:403,position:45,duration:200,ready:true,session:aOpen.session}});
    assert.equal(seenQualityArgs.at(-1).audioTrackId,'ru.3');
    aOpen=commands.filter(m=>m.command==='open').at(-1);
    assert.match(aOpen.tracks[1].url,/a-ru/);
    assert.equal(callbacks.toggleLoop(),true);
    const beforeLoopOpens=commands.filter(m=>m.command==='open').length;
    listeners['native-message']({data:{type:'player',state:'ended',position:200,duration:200,ready:true,session:aOpen.session}});
    assert.equal(nodes.home.hidden,true);assert.equal(commands.filter(m=>m.command==='open').length,beforeLoopOpens+1);
    context.playerSettings.captionSize='large';context.playerSettings.captionBg=true;context.syncCaptionStyle();
    assert.equal(nodes.captions.className,'captions-large captions-bg');
    key(10009);nodes['search-form'].hidden=false;nodes.query.value='first query';nodes['search-form'].onsubmit({preventDefault(){}});
    nodes['search-suggestions'].children=[];nodes['search-suggestions'].hidden=true;nodes.query.value='';nodes.query.events.focus();
    assert.equal(nodes['search-suggestions'].hidden,false);assert.equal(nodes['search-suggestions'].children[0].textContent,'first query');
    nodes['search-suggestions'].children.at(-1).onclick();assert.equal(nodes['search-suggestions'].hidden,true);
    const v503Calls=[];
    context.Auth={signedIn:()=>true};
    context.YouTube.player=(id,cb,cur,prog,acc,qual)=>{v503Calls.push({acc:!!acc,qual});cb(null,{...info,id,accountPlayer:!!acc,formats:[{...v248,url:'https://example.test/v248-r'+v503Calls.length},v137,a140]});};
    context.YouTube.select=(inf,set,excl)=>{const v=(inf.formats||[]).find(f=>f.height&&!(excl&&excl[f.itag]));const a=(inf.formats||[]).find(f=>!f.height&&!(excl&&excl[f.itag]));return v&&a?[v,a]:null;};
    context.omegaOpen('video503Seek');
    let v503Open=commands.filter(m=>m.command==='open').at(-1);
    listeners['native-message']({data:{type:'player',state:'playing',position:52,duration:149,ready:true,session:v503Open.session}});
    listeners['native-message']({data:{type:'player',state:'seeking',position:82,duration:149,ready:true,session:v503Open.session}});
    listeners['native-message']({data:{type:'player',state:'reconnecting',code:0,position:82,duration:149,ready:true,session:v503Open.session,video:{http:503,serverRetries:1}}});
    assert.equal(v503Calls.length,1);
    listeners['native-message']({data:{type:'player',state:'reconnecting',code:0,position:82,duration:149,ready:true,session:v503Open.session,video:{http:503,serverRetries:2}}});
    assert.equal(v503Calls.length,2);assert.equal(v503Calls[1].acc,false);
    v503Open=commands.filter(m=>m.command==='open').at(-1);
    assert.match(v503Open.tracks[0].url,/v248-r2/);
    listeners['native-message']({data:{type:'player',state:'playing',position:0,duration:149,ready:true,session:v503Open.session}});
    assert.equal(commands.at(-1).command,'seek');assert.equal(commands.at(-1).position,82);
    listeners['native-message']({data:{type:'player',state:'seek-complete',position:82,duration:149,ready:true,session:v503Open.session}});
    listeners['native-message']({data:{type:'player',state:'video-error',code:503,position:82,duration:149,ready:true,session:v503Open.session}});
    assert.equal(v503Calls.length,3);assert.equal(v503Calls[2].acc,true);
    v503Open=commands.filter(m=>m.command==='open').at(-1);
    assert.match(v503Open.tracks[0].url,/v248-r3/);
    listeners['native-message']({data:{type:'player',state:'playing',position:82,duration:149,ready:true,session:v503Open.session}});
    listeners['native-message']({data:{type:'player',state:'video-error',code:503,position:82,duration:149,ready:true,session:v503Open.session}});
    assert.equal(v503Calls.length,3);
    v503Open=commands.filter(m=>m.command==='open').at(-1);
    assert.match(v503Open.tracks[0].url,/v137/);
    key(10009);context.omegaOpen('pausedRetry');native('playing',30);key(19);callbacks.quality([v720a,a140]);
    const qualitySession=commands.filter(m=>m.command==='open').at(-1).session;
    listeners['native-message']({data:{type:'player',state:'reconnecting',position:0,duration:200,ready:false,session:qualitySession,audio:{http:503,serverRetries:2}}});
    native('playing',0);
    assert.deepEqual(commands.slice(-2).map(m=>m.command),['pause','seek']);assert.equal(commands.at(-1).position,30);
    key(10009);
    // Load the app with two local profiles and switch through the real account API.
    storage['omega-accounts']=JSON.stringify(['a','b'].map(key=>({key,session:{refresh:true}})));
    storage['omega-active-account']='a';
    context.localStorage.removeItem=k=>delete storage[k];
    vm.runInContext(fs.readFileSync('app/account.js','utf8'),context);
    vm.runInContext(fs.readFileSync('app/app.js','utf8'),context);
    listeners['native-message']({data:{type:'ready',ok:true,nativePlayer:true,elementaryStreams:true}});
    nodes.query.value='profile a';nodes['search-form'].onsubmit({preventDefault(){}});
    context.omegaOpen(info.id);native('playing',75);key(10009);
    assert.ok(context.Auth.select('b'));assert.equal(nodes.query.value,'');
    nodes.query.events.focus();assert.equal(nodes['search-suggestions'].hidden,true);
    context.omegaOpen(info.id);native('playing',0);assert.equal(commands.at(-1).command,'open');key(10009);
    assert.ok(context.Auth.select('a'));nodes['search-suggestions'].children=[];nodes.query.events.focus();
    assert.equal(nodes['search-suggestions'].children[0].textContent,'profile a');
    context.omegaOpen(info.id);native('playing',0);assert.equal(commands.at(-1).position,75);key(10009);
    context.clearLocalHistory();nodes.query.events.focus();assert.equal(nodes['search-suggestions'].hidden,true);
    context.omegaOpen(info.id);native('playing',0);assert.equal(commands.at(-1).command,'open');
});
test('playback menu supports caption translation, dislike, watch later, description and related videos',()=>{
    const s=setup(),opened=[],wlCalls=[];
    let loopOn=false;
    s.context.playerSettings.language='ru';
    s.context.YouTube.watchLater=(id,remove,cb)=>{wlCalls.push({id,remove});cb(null);};
    s.context.YouTube.chapters=(id,cb)=>cb(null,[],{views:'500 views',likes:'12',description:'Line 1\nLine 2',related:[{id:'synthetic99',title:'Next Pick',channel:'Chan',duration:'4:20'}]});
    s.context.PlaybackControls.start({...s.info,author:'Author'},{...s.hooks,loop:()=>loopOn,toggleLoop:()=>loopOn=!loopOn,openVideo:item=>opened.push(item)});
    s.nodes['play-captions'].click();
    s.click('Перевести субтитры: Русский');
    assert.match(s.requests.at(-1).url,/tlang=ru/);
    s.requests.at(-1).cb('HTTP 429','',429);
    assert.match(s.messages.at(-1),/Перевод субтитров/);
    s.nodes['play-more'].click();s.click('Повтор видео: выкл.');assert.equal(loopOn,true);
    s.click('Описание видео');assert.ok(s.nodes['play-options'].children.some(n=>n.textContent==='Line 1\nLine 2'));
    s.nodes['play-more'].click();s.click('Похожие видео');s.click('Next Pick');assert.equal(opened[0].id,'synthetic99');
    s.nodes['play-more'].click();s.click('Дизлайк');assert.equal(s.actions.at(-1).action,'dislike');s.actions.at(-1).cb(null);
    s.nodes['play-more'].click();s.click('Добавить в «Смотреть позже»');assert.deepEqual(wlCalls[0],{id:'synthetic01',remove:false});
    // Consecutive fmt + tlang parameters must both be stripped before appending fmt=json3&tlang=...
    let lateChaptersCb=null,metaCalls=0;
    s.context.YouTube.chapters=(id,cb)=>{lateChaptersCb=cb;};
    s.context.PlaybackControls.start({...s.info,captions:[{baseUrl:'https://example.test/timedtext?v=abc&fmt=srv3&tlang=de&lang=en',languageCode:'en'}]},{...s.hooks,meta:()=>metaCalls++});
    s.nodes['play-captions'].click();s.click('Перевести субтитры: Русский');
    const capUrl=s.requests.at(-1).url;
    assert.doesNotMatch(capUrl,/tlang=de/);assert.equal((capUrl.match(/tlang=/g)||[]).length,1);assert.match(capUrl,/fmt=json3&tlang=ru/);
    // Late chapters reply after stop() must be ignored; chapters >= 1h format as H:MM:SS.
    s.context.PlaybackControls.stop();
    lateChaptersCb(null,[{time:5405,title:'Late'}],{views:'999'});
    assert.equal(metaCalls,0);
    s.context.YouTube.chapters=(id,cb)=>cb(null,[{time:5405,title:'Hour chapter'}],{});
    s.context.PlaybackControls.start({...s.info},s.hooks);
    s.nodes['seek-bar'].focus();s.context.PlaybackControls.key(38);s.click('Главы автора');
    assert.ok(s.nodes['play-options'].children.some(b=>b.textContent==='1:30:05 · Hour chapter'&&b['data-no-i18n']==='1'));
});
test('playback menu shows audio switcher only for multi-track videos and preserves active audio on quality change',()=>{
    const s=setup(),pickedAudio=[],qualityAudioIds=[];
    const tracks=[{id:'en.4',label:'Английский (оригинальная)',format:{url:'https://example.test/en'}},{id:'ru.3',label:'Русский',format:{url:'https://example.test/ru'}}];
    s.context.YouTube.audioTracks=inf=>inf.multi?tracks:[tracks[0]];
    s.context.YouTube.qualities=(inf,codec,audioId)=>{qualityAudioIds.push(audioId);return [[{height:720,fps:30},{}]];};
    s.context.PlaybackControls.start({...s.info,multi:false},{...s.hooks,audioTrack:()=>'en.4',audio:t=>pickedAudio.push(t)});
    assert.equal(s.nodes['play-audio'].hidden,true);
    s.context.PlaybackControls.start({...s.info,multi:true},{...s.hooks,audioTrack:()=>'ru.3',audio:t=>pickedAudio.push(t)});
    assert.equal(s.nodes['play-audio'].hidden,false);
    s.nodes['play-audio'].click();
    assert.ok(s.nodes['play-options'].children.some(b=>b.textContent==='Аудио: Русский ✓'));
    s.click('Английский');
    assert.equal(pickedAudio.length,1);assert.equal(pickedAudio[0].id,'en.4');
    s.nodes['play-quality'].click();
    assert.deepEqual(qualityAudioIds,['ru.3']);
});
test('failed related video restores home, in-player loading blocks hidden home keys, search keyboard escapes cleanly, and crash resets nativeReady',()=>{
    const nodes={},commands=[],timers=new Map(),listeners={},storage={};let timerId=0,callbacks,shellKeys=0,attachedCount=0,detachedCount=0,connectErrCalled=0;
    const document={activeElement:null,createEvent:()=>({initEvent(){}}),createElement(){const n={style:{},hidden:false,children:[],events:{},postMessage:m=>commands.push({...m}),focus(){document.activeElement=this;if(this.events.focus)this.events.focus();},appendChild(child){this.children.push(child);},addEventListener(type,cb){this.events[type]=cb;},dispatchEvent(){},click(){if(this.onclick)this.onclick();},querySelectorAll:()=>[]};Object.defineProperty(n,'textContent',{get(){return this._t||'';},set(v){this._t=v;this.children=[];}});return n;},getElementById(id){return nodes[id]||(nodes[id]=this.createElement());},addEventListener:(type,cb)=>listeners[type]=cb};
    document.getElementById('native-container').addEventListener=(type,cb)=>listeners['native-'+type]=cb;
    document.getElementById('search-suggestions').hidden=true;
    const info={id:'synthetic01',cpn:'synthetic-nonce1',title:'Synthetic',duration:200,userAgent:'synthetic',formats:[{url:'https://example.test/v',contentLength:'100'}]},pair=[{height:1080,fps:60,url:'https://example.test/v',contentLength:'100'},{url:'https://example.test/a',contentLength:'100'}];
    let initResult=null,pendingOpenCb=null;
    const context={document,localStorage:{getItem:k=>storage[k]||null,setItem:(k,v)=>storage[k]=v},setTimeout:(cb,delay)=>{timers.set(++timerId,{cb,delay});return timerId;},clearTimeout:id=>timers.delete(id),SponsorBlock:function(){this.loadSerial=0;this.reset=function(){};this.load=function(){};this.tick=function(){};},NativeNet:{attach(el){if(el)attachedCount++;else detachedCount++;},receive(){},request(){}},Shell:{ready(){},connectError(){connectErrCalled++;},remember(){},restore(){},results(){},key(){shellKeys++;return true;}},PlaybackControls:{start:(i,h)=>callbacks=h,dismiss(){},stop(){},tick(){},key(){return false;}},YouTube:{codec:()=>'h264',qualityLabel:f=>f.height+'p',init:cb=>cb(initResult),player:(id,cb)=>{if(id==='pending')pendingOpenCb=cb;else if(id==='bad')cb('Видео недоступно');else cb(null,info);},select:()=>pair},DebugLog:{record(){},active(){},player(){}},WatchHistory:{start(){},stop(){},tick(){}},StreamDecipher:{cancel(){}}};
    vm.createContext(context);
    vm.runInContext(fs.readFileSync('app/search-keyboard.js','utf8'),context);
    vm.runInContext(fs.readFileSync('app/app.js','utf8'),context);
    function key(keyCode){listeners.keydown({keyCode,preventDefault(){}});}
    // 1. Startup YouTube.init failure triggers Shell.connectError
    initResult='Network failed';
    listeners['native-message']({data:{type:'ready',ok:true,nativePlayer:true,elementaryStreams:true}});
    assert.equal(connectErrCalled,1);
    initResult=null;
    nodes['search-form'].onsubmit({preventDefault(){}});
    // 2. Opening a failed Related Video restores home instead of stranding on a black screen
    context.omegaOpen('synthetic01');
    assert.equal(nodes.home.hidden,true);
    callbacks.openVideo({id:'bad',title:'Broken Related'});
    assert.equal(nodes.home.hidden,false);assert.equal(nodes.hud.hidden,true);assert.match(nodes.status.textContent,/Видео недоступно/);
    // 3. During in-player loading, remote keys do NOT leak to hidden Shell.key and omegaOpen does not reset loop
    context.omegaOpen('synthetic01');
    callbacks.toggleLoop();assert.equal(callbacks.loop(),true);
    callbacks.openVideo({id:'pending',title:'Loading Related'});
    assert.equal(nodes.home.hidden,true);
    const beforeShell=shellKeys;
    key(40);key(39);key(13);
    assert.equal(shellKeys,beforeShell);
    // Calling omegaOpen while already loading must return before mutating state
    context.omegaOpen('synthetic01');
    // Cancel pending in-player load via Back
    key(10009);assert.equal(nodes.home.hidden,false);
    // 4. SearchKeyboard <-> suggestions Back press escapes cleanly to #search (no focus trap)
    storage['omega-search-history:guest']=JSON.stringify(['cats']);
    nodes['search-form'].hidden=false;nodes.query.value='';
    const histBtn=document.createElement('button');histBtn.textContent='cats';nodes['search-suggestions'].appendChild(histBtn);nodes['search-suggestions'].hidden=false;
    nodes.query.focus();assert.equal(nodes['search-keyboard'].hidden,false);
    key(10009); // leaves keyboard -> focuses suggestion
    assert.equal(nodes['search-keyboard'].hidden,true);assert.equal(document.activeElement,histBtn);
    key(10009); // leaves suggestions -> focuses #search (does NOT reopen keyboard!)
    assert.equal(nodes['search-keyboard'].hidden,true);assert.equal(nodes['search-suggestions'].hidden,true);assert.equal(document.activeElement,nodes.search);
    // 5. Native module crash while !playing resets nativeReady, detaches NativeNet, and shows status
    const beforeDetach=detachedCount;
    listeners['native-crash']();
    assert.equal(detachedCount,beforeDetach+1);
    assert.match(nodes.status.textContent,/Сбой нативного модуля/);
    const opensBefore=commands.filter(m=>m.command==='open').length;
    context.omegaOpen('synthetic01');
    assert.equal(commands.filter(m=>m.command==='open').length,opensBefore);
});
test('startup elapsed ticker, 120s timeout Retry/Back prompt, and startup 403 player-cache self-heal',()=>{
    const nodes={},commands=[],timers=new Map(),listeners={},storage={},logs=[];
    let timerId=0,now=100000,cancelled=0,resetCalls=0,promptActions=null,pendingCb=null,stageCb=null;
    const document={activeElement:null,createElement(){const n={style:{},hidden:false,children:[],events:{},postMessage:m=>commands.push({...m}),focus(){document.activeElement=this;},appendChild(c){this.children.push(c);},addEventListener(t,cb){this.events[t]=cb;},click(){if(this.onclick)this.onclick();},querySelectorAll:()=>[]};return n;},getElementById(id){return nodes[id]||(nodes[id]=this.createElement());},addEventListener:(t,cb)=>listeners[t]=cb};
    document.getElementById('native-container').addEventListener=(t,cb)=>listeners['native-'+t]=cb;
    document.getElementById('search-suggestions').hidden=true;
    storage['omega-resume:guest']=JSON.stringify([['kidsVid0001',123]]);
    const info={id:'kidsVid0001',cpn:'cpn1',title:'Kids',duration:300,userAgent:'ua',accountPlayer:true,formats:[{url:'https://example.test/v',contentLength:'100'}]},pair=[{itag:248,height:1080,fps:30,url:'https://example.test/v',contentLength:'100'},{itag:140,url:'https://example.test/a',contentLength:'100'}];
    const context={
        Date:{now:()=>now},
        document,
        localStorage:{getItem:k=>storage[k]||null,setItem:(k,v)=>storage[k]=v,removeItem:k=>delete storage[k]},
        setTimeout:(cb,delay)=>{timers.set(++timerId,{cb,delay});return timerId;},
        clearTimeout:id=>timers.delete(id),
        SponsorBlock:function(){this.loadSerial=0;this.reset=function(){};this.load=function(){};this.tick=function(){};},
        NativeNet:{attach(){},receive(){}},
        Auth:{signedIn:()=>true,localProfile:()=>'guest'},
        Shell:{ready(){},remember(){},restore(){},results(){},key(){return false;},prompt(actions){promptActions=actions;}},
        PlaybackControls:{start(){},dismiss(){},stop(){},tick(){},key(){return false;}},
        YouTube:{codec:()=>'vp9',qualityLabel:f=>f.height+'p',init:cb=>cb(null),resetPlayerCache(){resetCalls++;},player:(id,cb,cur,onStage)=>{pendingCb=cb;stageCb=onStage;},select:()=>pair},
        DebugLog:{record:(e,d)=>logs.push({e,...d}),active(){},player(){}},
        WatchHistory:{start(){},stop(){},tick(){}},
        StreamDecipher:{cancel(){cancelled++;}}
    };
    vm.createContext(context);vm.runInContext(fs.readFileSync('app/app.js','utf8'),context);
    listeners['native-message']({data:{type:'ready',ok:true,nativePlayer:true,elementaryStreams:true}});
    // 1. Live 1s elapsed seconds updates during prepare
    context.omegaOpen('kidsVid0001','Kids');
    stageCb('prepare');
    assert.match(nodes.status.textContent,/Подготовка видео/);
    now+=5000;
    const tick=[...timers.entries()].find(([,t])=>t.delay===1000);
    assert.ok(tick);timers.delete(tick[0]);tick[1].cb();
    assert.match(nodes.status.textContent,/Подготовка видео… 5 с · Назад — отменить/);
    // 2. 120s timeout cancels decipher, preserves resume position, ignores stale reply, and offers Retry/Back
    const staleReply=pendingCb;
    now+=115000;
    const deadline=[...timers.entries()].find(([,t])=>t.delay===120000);
    assert.ok(deadline);timers.delete(deadline[0]);deadline[1].cb();
    assert.equal(cancelled,1);
    assert.equal(JSON.parse(storage['omega-resume:guest'])[0][1],123);
    assert.ok(promptActions && promptActions.length===2);
    assert.equal(promptActions[0].label,'Повторить');
    assert.equal(logs.some(l=>l.e==='launch'&&l.state==='timeout'&&l.stage==='prepare'),true);
    const opensBeforeStale=commands.filter(m=>m.command==='open').length;
    staleReply(null,info);
    assert.equal(commands.filter(m=>m.command==='open').length,opensBeforeStale);
    // 3. Clicking Retry starts a fresh launch; startup 403 on accountPlayer resets player cache once
    let calls=0;
    context.YouTube.player=(id,cb)=>{calls++;cb(null,info);};
    promptActions[0].action();
    assert.equal(calls,1);
    const firstSession=commands.filter(m=>m.command==='open').at(-1).session;
    listeners['native-message']({data:{type:'player',state:'video-error',code:403,position:0,duration:300,ready:false,session:firstSession}});
    assert.equal(resetCalls,1);assert.equal(calls,2);
    const secondSession=commands.filter(m=>m.command==='open').at(-1).session;
    listeners['native-message']({data:{type:'player',state:'playing',position:0,duration:300,ready:true,session:secondSession}});
    assert.equal(logs.some(l=>l.e==='launch'&&l.state==='ready'),true);
});
test('TV suspend/resume saves position, shows HUD for 20s, preloads frame paused, and handles offline Wi-Fi cleanly',()=>{
    const nodes={},commands=[],timers=new Map(),listeners={},storage={};
    let timerId=0,playerFail=null,playerCalls=0;
    const document={hidden:false,activeElement:null,createElement(){const n={style:{},hidden:false,children:[],events:{},postMessage:m=>commands.push({...m}),focus(){document.activeElement=this;},appendChild(c){this.children.push(c);c.parentNode=this;},contains(t){return this===t||this.children.some(c=>c.contains(t));},addEventListener(t,cb){this.events[t]=cb;},click(){if(this.onclick)this.onclick();},querySelectorAll:()=>[]};return n;},getElementById(id){return nodes[id]||(nodes[id]=this.createElement());},addEventListener:(t,cb)=>listeners[t]=cb};
    document.getElementById('native-container').addEventListener=(t,cb)=>listeners['native-'+t]=cb;
    document.getElementById('search-suggestions').hidden=true;
    const info={id:'resumeVid01',cpn:'cpn1',title:'Resume Test',duration:600,userAgent:'ua',formats:[{url:'https://example.test/v',contentLength:'100'}]},pair=[{itag:248,height:1080,fps:30,url:'https://example.test/v',contentLength:'100'},{itag:140,url:'https://example.test/a',contentLength:'100'}];
    const context={
        document,
        localStorage:{getItem:k=>storage[k]||null,setItem:(k,v)=>storage[k]=v,removeItem:k=>delete storage[k]},
        setTimeout:(cb,delay)=>{timers.set(++timerId,{cb,delay});return timerId;},
        clearTimeout:id=>timers.delete(id),
        SponsorBlock:function(){this.loadSerial=0;this.reset=function(){};this.load=function(){};this.tick=function(){};},
        NativeNet:{attach(){},receive(){}},
        Auth:{signedIn:()=>false,localProfile:()=>'guest'},
        Shell:{ready(){},remember(){},restore(){},results(){},key(){return false;}},
        PlaybackControls:{start(){},dismiss(){},stop(){},tick(){},key(){return false;}},
        YouTube:{codec:()=>'vp9',qualityLabel:f=>f.height+'p',init:cb=>cb(null),player:(id,cb)=>{playerCalls++;if(playerFail)cb(playerFail);else cb(null,info);},select:()=>pair},
        DebugLog:{record(){},active(){},player(){}},
        WatchHistory:{start(){},stop(){},tick(){}},
        StreamDecipher:{cancel(){}}
    };
    vm.createContext(context);vm.runInContext(fs.readFileSync('app/app.js','utf8'),context);
    function key(keyCode){listeners.keydown({keyCode,preventDefault(){}});}
    function fire(delay){const entry=[...timers].filter(([,t])=>t.delay===delay).at(-1);assert.ok(entry,'missing timer '+delay);timers.delete(entry[0]);entry[1].cb();}
    listeners['native-message']({data:{type:'ready',ok:true,nativePlayer:true,elementaryStreams:true}});
    context.omegaOpen('resumeVid01','Resume Test');
    const s1=commands.filter(m=>m.command==='open').at(-1).session;
    listeners['native-message']({data:{type:'player',state:'playing',position:145,duration:600,ready:true,session:s1}});
    // Let HUD auto-hide during normal playback
    fire(5000);assert.equal(nodes.hud.hidden,true);
    // 1. TV turns off (document.hidden = true): saves resume, stops ESPlayer, shows HUD immediately
    document.hidden=true;listeners.visibilitychange();
    assert.equal(commands.at(-1).command,'stop');
    assert.equal(JSON.parse(storage['omega-resume:guest'])[0][1],145);
    assert.equal(nodes.hud.hidden,false);
    assert.equal(nodes['play-state'].textContent,'Пауза · OK — продолжить');
    // 2. TV turns back on while Wi-Fi is temporarily down: HUD stays visible for 20s, preload error does NOT exit to Home!
    playerFail='Network offline';
    document.hidden=false;listeners.visibilitychange();
    assert.equal(nodes.hud.hidden,false);
    assert.ok([...timers.values()].some(t=>t.delay===20000));
    fire(1800); // auto-preload attempts and hits offline error
    assert.equal(nodes.home.hidden,true);
    assert.equal(nodes.hud.hidden,false);
    assert.equal(nodes['play-state'].textContent,'Пауза · OK — продолжить');
    // 3. Wi-Fi recovers; pressing OK immediately re-opens & plays from saved position 145
    playerFail=null;
    key(13);
    const s2=commands.filter(m=>m.command==='open').at(-1).session;
    assert.notEqual(s2,s1);
    listeners['native-message']({data:{type:'player',state:'playing',position:0,duration:600,ready:true,session:s2}});
    assert.equal(commands.at(-1).command,'seek');assert.equal(commands.at(-1).position,145);
    assert.notEqual(commands.at(-2).command,'pause');
    listeners['native-message']({data:{type:'player',state:'seek-complete',position:145,duration:600,ready:true,session:s2}});
    // 4. Second suspend/resume with Wi-Fi online: auto-preloads paused at 145 with 20s HUD, OK resumes immediately
    document.hidden=true;listeners.visibilitychange();
    document.hidden=false;listeners.visibilitychange();
    fire(1800);
    const s3=commands.filter(m=>m.command==='open').at(-1).session;
    listeners['native-message']({data:{type:'player',state:'playing',position:0,duration:600,ready:true,session:s3}});
    assert.equal(commands.at(-2).command,'pause');
    assert.equal(commands.at(-1).command,'seek');assert.equal(commands.at(-1).position,145);
    listeners['native-message']({data:{type:'player',state:'seek-complete',position:145,duration:600,ready:true,session:s3}});
    assert.equal(nodes.hud.hidden,false);
    assert.ok([...timers.values()].some(t=>t.delay===20000));
    key(13);
    assert.equal(commands.at(-1).command,'resume');
    // 5. Suspend then Back returns cleanly to Home and cancels pending resumeTimer
    document.hidden=true;listeners.visibilitychange();
    document.hidden=false;listeners.visibilitychange();
    const callsBeforeBack=playerCalls;
    key(10009);
    assert.equal(nodes.home.hidden,false);
    assert.equal([...timers.values()].some(t=>t.delay===1800),false);
    assert.equal(playerCalls,callsBeforeBack);
});
test('jump menu hides forward steps longer than video, seek-past-end never locks backward seek, and startup status stays calm',()=>{
    // 1. Jump menu on a 28-minute (1680s) video hides +30/+45 min but keeps +1/+5/+10 and backward jumps
    const s=setup();
    s.context.PlaybackControls.start({...s.info,duration:1680},s.hooks);
    s.context.document.getElementById('hud').hidden=false;
    s.context.document.getElementById('seek-bar').focus();s.context.PlaybackControls.key(38);
    const labels=s.nodes['play-options'].children.map(b=>b.textContent);
    assert.ok(labels.includes('В начало видео'));
    assert.ok(labels.includes('+10 мин'));
    assert.ok(!labels.includes('+30 мин'));
    assert.ok(!labels.includes('+45 мин'));
    assert.ok(labels.includes('−30 мин'));
    // 2. app.js jump past end does not emit a near-EOF seek, clamps near-end seek to duration-2, and watchdog recovers stuck seek
    const nodes={},commands=[],timers=new Map(),listeners={},storage={};
    let timerId=0,callbacks,stageCb=null;
    const document={hidden:false,activeElement:null,createElement(){const n={style:{},hidden:false,children:[],events:{},postMessage:m=>commands.push({...m}),focus(){document.activeElement=this;},appendChild(c){this.children.push(c);c.parentNode=this;},contains(t){return this===t||this.children.some(c=>c.contains(t));},addEventListener(t,cb){this.events[t]=cb;},click(){if(this.onclick)this.onclick();},querySelectorAll:()=>[]};return n;},getElementById(id){return nodes[id]||(nodes[id]=this.createElement());},addEventListener:(t,cb)=>listeners[t]=cb};
    document.getElementById('native-container').addEventListener=(t,cb)=>listeners['native-'+t]=cb;
    document.getElementById('search-suggestions').hidden=true;
    const info={id:'short28m001',cpn:'cpn1',title:'28m',duration:1680,userAgent:'ua',formats:[{url:'https://example.test/v',contentLength:'100'}]},pair=[{itag:299,height:1080,fps:60,url:'https://example.test/v',contentLength:'100'},{itag:140,url:'https://example.test/a',contentLength:'100'}];
    const context={
        document,localStorage:{getItem:k=>storage[k]||null,setItem:(k,v)=>storage[k]=v,removeItem:k=>delete storage[k]},
        setTimeout:(cb,delay)=>{timers.set(++timerId,{cb,delay});return timerId;},clearTimeout:id=>timers.delete(id),
        SponsorBlock:function(){this.loadSerial=0;this.reset=function(){};this.load=function(){};this.tick=function(){};},
        NativeNet:{attach(){},receive(){}},Auth:{signedIn:()=>false,localProfile:()=>'guest'},
        Shell:{ready(){},remember(){},restore(){},results(){},key(){return false;}},
        PlaybackControls:{start:(i,h)=>callbacks=h,dismiss(){},stop(){},tick(){},key(){return false;}},
        YouTube:{codec:()=>'h264',qualityLabel:f=>f.height+'p',init:cb=>cb(null),player:(id,cb,cur,onStage)=>{stageCb=onStage;cb(null,info);},select:()=>pair},
        DebugLog:{record(){},active(){},player(){}},WatchHistory:{start(){},stop(){},tick(){}},StreamDecipher:{cancel(){}}
    };
    vm.createContext(context);vm.runInContext(fs.readFileSync('app/app.js','utf8'),context);
    listeners['native-message']({data:{type:'ready',ok:true,nativePlayer:true,elementaryStreams:true}});
    storage['omega-resume:guest']=JSON.stringify([['short28m001',120]]);
    // Reload resumeRecords via open: initial auto-seek shows calm 'Загрузка…' rather than 'Перемотка…'
    context.omegaOpen('short28m001','28m');
    assert.equal(nodes['play-state'].textContent,'Загрузка…');
    const ses=commands.filter(m=>m.command==='open').at(-1).session;
    listeners['native-message']({data:{type:'player',state:'playing',position:60,duration:1680,ready:true,session:ses}});
    const seeksBefore=commands.filter(m=>m.command==='seek').length;
    callbacks.jump(1800); // +30 min on 28-min video
    assert.equal(commands.filter(m=>m.command==='seek').length,seeksBefore);
    assert.equal(nodes.toast.textContent,'Конец видео');
    // Seeking to start & backward still works immediately
    callbacks.chapter(0);
    assert.equal(commands.at(-1).command,'seek');assert.equal(commands.at(-1).position,0);
    // Even if seek-complete never arrives, 8s watchdog unblocks subsequent backward seek!
    const guard=[...timers].find(([,t])=>t.delay===8000);
    assert.ok(guard);timers.delete(guard[0]);guard[1].cb();
    callbacks.jump(-60);
    assert.equal(commands.at(-1).command,'seek');assert.equal(commands.at(-1).position,0);
    listeners['native-message']({data:{type:'player',state:'seek-complete',position:0,duration:1680,ready:true,session:ses}});
    // Clamping near-end seek stays at duration - 2 (1678), never duration - 0.1
    callbacks.chapter(1679.9);
    assert.equal(commands.at(-1).command,'seek');assert.equal(commands.at(-1).position,1678);
});
test('dead CDN host switches to YouTube mn fallback without cycling dead qualities, and HUD stays visible while buffering',()=>{
    const nodes={},commands=[],timers=new Map(),listeners={},storage={};
    let timerId=0;
    const document={hidden:false,activeElement:null,createElement(){const n={style:{},hidden:false,children:[],events:{},postMessage:m=>commands.push({...m}),focus(){document.activeElement=this;},appendChild(c){this.children.push(c);c.parentNode=this;},contains(t){return this===t||this.children.some(c=>c.contains(t));},addEventListener(t,cb){this.events[t]=cb;},click(){if(this.onclick)this.onclick();},querySelectorAll:()=>[]};return n;},getElementById(id){return nodes[id]||(nodes[id]=this.createElement());},addEventListener:(t,cb)=>listeners[t]=cb};
    document.getElementById('native-container').addEventListener=(t,cb)=>listeners['native-'+t]=cb;
    document.getElementById('search-suggestions').hidden=true;
    const v1={itag:248,height:1080,width:1920,fps:30,url:'https://rr4---sn-dead1.googlevideo.com/videoplayback?fvip=5&mn=sn-dead1%2Csn-good2&itag=248',contentLength:'100'};
    const v2={itag:137,height:1080,width:1920,fps:30,url:'https://rr4---sn-dead1.googlevideo.com/videoplayback?fvip=5&mn=sn-dead1%2Csn-good2&itag=137',contentLength:'100'};
    const a1={itag:140,url:'https://rr4---sn-dead1.googlevideo.com/videoplayback?fvip=5&mn=sn-dead1%2Csn-good2&itag=140',contentLength:'100'};
    const info={id:'deadHost001',cpn:'cpn1',title:'Dead Host',duration:300,userAgent:'ua',accountPlayer:true,formats:[v1,v2,a1]};
    const yt=vm.createContext({});vm.runInContext(fs.readFileSync('app/youtube.js','utf8'),yt);
    const context={
        document,localStorage:{getItem:k=>storage[k]||null,setItem:(k,v)=>storage[k]=v,removeItem:k=>delete storage[k]},
        setTimeout:(cb,delay)=>{timers.set(++timerId,{cb,delay});return timerId;},clearTimeout:id=>timers.delete(id),
        SponsorBlock:function(){this.loadSerial=0;this.reset=function(){};this.load=function(){};this.tick=function(){};},
        NativeNet:{attach(){},receive(){}},Auth:{signedIn:()=>true,localProfile:()=>'guest'},
        Shell:{ready(){},remember(){},restore(){},results(){},key(){return false;}},
        PlaybackControls:{start(){},dismiss(){},stop(){},tick(){},key(){return false;}},
        YouTube:{codec:f=>f.itag===248?'vp9':'h264',qualityLabel:f=>f.height+'p',fallbackHostUrl:yt.YouTube.fallbackHostUrl,init:cb=>cb(null),player:(id,cb)=>cb(null,{...info,formats:info.formats.map(f=>({...f}))}),select:(inf,set,excl)=>[excl&&excl[248]?inf.formats[1]:inf.formats[0],inf.formats[2]]},
        DebugLog:{record(){},active(){},player(){}},WatchHistory:{start(){},stop(){},tick(){}},StreamDecipher:{cancel(){}}
    };
    vm.createContext(context);vm.runInContext(fs.readFileSync('app/app.js','utf8'),context);
    function fire(delay){const entry=[...timers].filter(([,t])=>t.delay===delay).at(-1);assert.ok(entry,'missing timer '+delay);timers.delete(entry[0]);entry[1].cb();}
    listeners['native-message']({data:{type:'ready',ok:true,nativePlayer:true,elementaryStreams:true}});
    context.omegaOpen('deadHost001','Dead Host');
    const open1=commands.filter(m=>m.command==='open').at(-1);
    assert.match(open1.tracks[0].url,/rr4---sn-dead1\.googlevideo\.com/);
    // 1. HUD must NOT auto-hide after 5s while still loading/buffering!
    assert.equal(nodes.hud.hidden,false);
    fire(5000);
    assert.equal(nodes.hud.hidden,false);
    // 2. bothDeadHost error triggers YouTube mn host fallback (keeping 1080p VP9!)
    listeners['native-message']({data:{type:'player',state:'video-error',code:0,position:0,duration:300,ready:false,session:open1.session,video:{http:0,tls:''},audio:{http:0,tls:''}}});
    const open2=commands.filter(m=>m.command==='open').at(-1);
    assert.notEqual(open2.session,open1.session);
    assert.match(open2.tracks[0].url,/rr5---sn-good2\.googlevideo\.com.*fallback_count=1/);
    assert.match(open2.tracks[1].url,/rr5---sn-good2\.googlevideo\.com.*fallback_count=1/);
    assert.equal(nodes.hud.hidden,false);
    // 3. Once playing starts, HUD hides after 5s; if mid-playback buffering occurs, HUD re-appears and stays open until playing!
    listeners['native-message']({data:{type:'player',state:'playing',position:5,duration:300,ready:true,session:open2.session}});
    fire(5000);assert.equal(nodes.hud.hidden,true);
    listeners['native-message']({data:{type:'player',state:'buffering',position:5,duration:300,ready:true,session:open2.session}});
    assert.equal(nodes.hud.hidden,false);
    fire(5000);assert.equal(nodes.hud.hidden,false);
    listeners['native-message']({data:{type:'player',state:'playing',position:6,duration:300,ready:true,session:open2.session}});
    fire(5000);assert.equal(nodes.hud.hidden,true);
    // 4. If BOTH primary and mn fallback fail with bothDeadHost, fail cleanly without looping lower qualities on the dead host
    context.omegaOpen('deadHost001','Dead Host');
    const oA=commands.filter(m=>m.command==='open').at(-1);
    listeners['native-message']({data:{type:'player',state:'video-error',code:0,position:0,duration:300,ready:false,session:oA.session,video:{http:0,tls:''},audio:{http:0,tls:''}}});
    const oB=commands.filter(m=>m.command==='open').at(-1);
    const opensBeforeFail=commands.filter(m=>m.command==='open').length;
    listeners['native-message']({data:{type:'player',state:'video-error',code:0,position:0,duration:300,ready:false,session:oB.session,video:{http:0,tls:''},audio:{http:0,tls:''}}});
    assert.equal(commands.filter(m=>m.command==='open').length,opensBeforeFail);
    assert.equal(nodes.home.hidden,false);assert.match(nodes.status.textContent,/video-error \(0\)/);
});
test('CDN auto-fallback covers dead redirects, 503 and mid-playback drops; manual Switch Server toggles Alt(mn) then refreshes',()=>{
    // 1. PlaybackControls "more" menu shows "Сменить сервер · FRA→SVO" and invokes switchServer
    const s=setup();
    let switched=0;
    s.context.PlaybackControls.start(s.info,{...s.hooks,cdnLabel:()=>'FRA→SVO',switchServer:()=>{switched++;}});
    s.nodes['play-more'].click();
    const btn=s.nodes['play-options'].children.find(b=>b.textContent.indexOf('Сменить сервер')>=0);
    assert.ok(btn);assert.equal(btn.textContent,'Сменить сервер · FRA→SVO');
    btn.click();assert.equal(switched,1);assert.equal(s.nodes['play-options'].hidden,true);

    // 2. app.js integration: HUD CDN display, dead redirect / 503 / mid-playback auto Alt(mn), and manual toggle -> refresh
    const nodes={},commands=[],timers=new Map(),listeners={},storage={};
    let timerId=0,callbacks,playerCalls=0;
    const document={hidden:false,activeElement:null,createElement(){const n={style:{},hidden:false,children:[],events:{},postMessage:m=>commands.push({...m}),focus(){document.activeElement=this;},appendChild(c){this.children.push(c);c.parentNode=this;},contains(t){return this===t||this.children.some(c=>c.contains(t));},addEventListener(t,cb){this.events[t]=cb;},click(){if(this.onclick)this.onclick();},querySelectorAll:()=>[]};return n;},getElementById(id){return nodes[id]||(nodes[id]=this.createElement());},addEventListener:(t,cb)=>listeners[t]=cb};
    document.getElementById('native-container').addEventListener=(t,cb)=>listeners['native-'+t]=cb;
    document.getElementById('search-suggestions').hidden=true;
    const yt=vm.createContext({});vm.runInContext(fs.readFileSync('app/youtube.js','utf8'),yt);
    function makeInfo(){
        return {
            id:'cdnTest0001',cpn:'cpn1',title:'CDN Test',duration:300,userAgent:'ua',accountPlayer:true,
            formats:[
                {itag:248,height:1080,width:1920,fps:30,url:'https://rr4---sn-u14g55-c8.googlevideo.com/videoplayback?fvip=2&mn=sn-u14g55-c8%2Csn-u15hn5-c5&itag=248',contentLength:'100'},
                {itag:137,height:1080,width:1920,fps:30,url:'https://rr4---sn-u14g55-c8.googlevideo.com/videoplayback?fvip=2&mn=sn-u14g55-c8%2Csn-u15hn5-c5&itag=137',contentLength:'100'},
                {itag:140,url:'https://rr4---sn-u14g55-c8.googlevideo.com/videoplayback?fvip=2&mn=sn-u14g55-c8%2Csn-u15hn5-c5&itag=140',contentLength:'100'}
            ]
        };
    }
    const context={
        document,localStorage:{getItem:k=>storage[k]||null,setItem:(k,v)=>storage[k]=v,removeItem:k=>delete storage[k]},
        setTimeout:(cb,delay)=>{timers.set(++timerId,{cb,delay});return timerId;},clearTimeout:id=>timers.delete(id),
        SponsorBlock:function(){this.loadSerial=0;this.reset=function(){};this.load=function(){};this.tick=function(){};},
        NativeNet:{attach(){},receive(){}},Auth:{signedIn:()=>true,localProfile:()=>'guest'},
        Shell:{ready(){},remember(){},restore(){},results(){},key(){return false;}},
        PlaybackControls:{start:(i,h)=>callbacks=h,dismiss(){},stop(){},tick(){},key(){return false;}},
        YouTube:{codec:f=>f.itag===248?'vp9':'h264',qualityLabel:f=>f.height+'p',fallbackHostUrl:yt.YouTube.fallbackHostUrl,cdnCode:yt.YouTube.cdnCode,cdnTag:yt.YouTube.cdnTag,init:cb=>cb(null),player:(id,cb)=>{playerCalls++;cb(null,makeInfo());},select:(inf,set,excl)=>[excl&&excl[248]?inf.formats[1]:inf.formats[0],inf.formats[2]]},
        DebugLog:{record(){},active(){},player(){}},WatchHistory:{start(){},stop(){},tick(){}},StreamDecipher:{cancel(){}}
    };
    vm.createContext(context);vm.runInContext(fs.readFileSync('app/app.js','utf8'),context);
    listeners['native-message']({data:{type:'ready',ok:true,nativePlayer:true,elementaryStreams:true}});

    // A. Startup dead redirect after 302 (audio already had TLS/206, video redirected and died with code 0) -> switches to Alt(mn) keeping 1080p VP9
    context.omegaOpen('cdnTest0001','CDN Test');
    const o1=commands.filter(m=>m.command==='open').at(-1);
    assert.equal(o1.quic,'off');
    listeners['native-message']({data:{type:'player',state:'video-error',code:0,position:0,duration:300,ready:false,session:o1.session,video:{http:0,tls:'',redirects:1,host:'rr6---sn-jvhnu5g-n8vk.googlevideo.com',baseHost:'rr4---sn-u14g55-c8.googlevideo.com'},audio:{http:206,tls:'TLSv1.3',host:'rr4---sn-u14g55-c8.googlevideo.com'}}});
    const o2=commands.filter(m=>m.command==='open').at(-1);
    assert.notEqual(o2.session,o1.session);
    assert.match(o2.tracks[0].url,/rr2---sn-u15hn5-c5\.googlevideo\.com.*itag=248.*fallback_count=1/);

    // B. Startup 503 on video -> switches to Alt(mn) keeping same quality instead of downgrading first
    context.omegaOpen('cdnTest0001','CDN Test');
    const o3=commands.filter(m=>m.command==='open').at(-1);
    listeners['native-message']({data:{type:'player',state:'video-error',code:503,position:0,duration:300,ready:false,session:o3.session,video:{http:503,tls:'TLSv1.3'},audio:{http:206,tls:'TLSv1.3'}}});
    const o4=commands.filter(m=>m.command==='open').at(-1);
    assert.match(o4.tracks[0].url,/rr2---sn-u15hn5-c5\.googlevideo\.com.*itag=248.*fallback_count=1/);

    // C. Mid-playback playing shows CDN: FRA→SVO; network drop tries Alt(mn) BEFORE /player refresh, and 2nd drop hits /player
    context.playerSettings.quic='prefer';
    playerCalls=0;
    context.omegaOpen('cdnTest0001','CDN Test');
    assert.equal(playerCalls,1);
    const o5=commands.filter(m=>m.command==='open').at(-1);
    assert.equal(o5.quic,'prefer');
    listeners['native-message']({data:{type:'player',state:'playing',position:42,duration:300,ready:true,session:o5.session,video:{http:206,tls:'QUIC/H3',host:'rr6---sn-jvhnu5g-n8vk.googlevideo.com',baseHost:'rr4---sn-u14g55-c8.googlevideo.com'},audio:{http:206,tls:'QUIC/H3',host:'rr6---sn-jvhnu5g-n8vk.googlevideo.com',baseHost:'rr4---sn-u14g55-c8.googlevideo.com'}}});
    assert.match(nodes['media-tls'].textContent,/QUIC\/H3 \/ Аудио: QUIC\/H3 · CDN: FRA→SVO/);
    assert.equal(callbacks.cdnLabel(),'FRA→SVO');
    // Mid-playback drop #1 -> Alt(mn) without calling YouTube.player!
    listeners['native-message']({data:{type:'player',state:'video-error',code:0,position:42,duration:300,ready:true,session:o5.session,video:{http:0,tls:''},audio:{http:206,tls:'TLSv1.3'}}});
    assert.equal(playerCalls,1);
    const o6=commands.filter(m=>m.command==='open').at(-1);
    assert.match(o6.tracks[0].url,/rr2---sn-u15hn5-c5\.googlevideo\.com.*fallback_count=1/);
    listeners['native-message']({data:{type:'player',state:'playing',position:0,duration:300,ready:true,session:o6.session,video:{http:206,tls:'TLSv1.3',host:'rr2---sn-u15hn5-c5.googlevideo.com'},audio:{http:206,tls:'TLSv1.3',host:'rr2---sn-u15hn5-c5.googlevideo.com'}}});
    assert.equal(commands.at(-1).command,'seek');assert.equal(commands.at(-1).position,42);
    assert.equal(callbacks.cdnLabel(),'AMS');
    // Mid-playback drop #2 (now on Alt(mn)) -> refreshes via YouTube.player!
    listeners['native-message']({data:{type:'player',state:'video-error',code:0,position:42,duration:300,ready:true,session:o6.session,video:{http:0,tls:''},audio:{http:206,tls:'TLSv1.3'}}});
    assert.equal(playerCalls,2);

    // D. Manual switchServer: 1st click -> Alt(mn), 2nd click -> /player refresh
    playerCalls=0;
    context.omegaOpen('cdnTest0001','CDN Test');
    const o7=commands.filter(m=>m.command==='open').at(-1);
    listeners['native-message']({data:{type:'player',state:'playing',position:77,duration:300,ready:true,session:o7.session,video:{http:206,tls:'TLSv1.3',host:'rr4---sn-u14g55-c8.googlevideo.com'},audio:{http:206,tls:'TLSv1.3',host:'rr4---sn-u14g55-c8.googlevideo.com'}}});
    callbacks.switchServer();
    assert.equal(playerCalls,1);
    assert.equal(nodes.toast.textContent,'Переключение на запасной сервер…');
    const o8=commands.filter(m=>m.command==='open').at(-1);
    assert.match(o8.tracks[0].url,/rr2---sn-u15hn5-c5\.googlevideo\.com.*fallback_count=1/);
    listeners['native-message']({data:{type:'player',state:'playing',position:0,duration:300,ready:true,session:o8.session,video:{http:206,tls:'TLSv1.3',host:'rr2---sn-u15hn5-c5.googlevideo.com'},audio:{http:206,tls:'TLSv1.3',host:'rr2---sn-u15hn5-c5.googlevideo.com'}}});
    assert.equal(commands.at(-1).command,'seek');assert.equal(commands.at(-1).position,77);
    // 2nd manual click -> requests fresh server pair via YouTube.player
    callbacks.switchServer();
    assert.equal(playerCalls,2);
    assert.equal(nodes.toast.textContent,'Запрос другого сервера…');
});
