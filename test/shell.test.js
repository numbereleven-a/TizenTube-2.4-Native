const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function setup(){
    const nodes={},requests=[];
    const document={activeElement:null,createElement(tag){const n={tagName:tag.toUpperCase(),id:'',className:'',children:[],hidden:false,attrs:{},appendChild(c){c.parentNode=this;this.children.push(c);},setAttribute(k,v){this.attrs[k]=v;},getAttribute(k){return this.attrs[k]||null;},removeAttribute(k){delete this.attrs[k];},focus(){document.activeElement=this;},contains(c){return c===this||this.children.some(n=>n.contains(c));},getBoundingClientRect:()=>({top:0,bottom:100,left:200,right:300}),querySelectorAll(selector){let found=[];for(const c of this.children){if(selector==='.card'?c.className==='card':c.tagName===selector.toUpperCase())found.push(c);found.push(...c.querySelectorAll(selector));}return found;},querySelector(s){return this.querySelectorAll(s)[0]||null;}};Object.defineProperties(n,{textContent:{get(){return this.text;},set(v){this.text=v;this.children=[];}},firstChild:{get(){return this.children[0];}},lastChild:{get(){return this.children.at(-1);}}});return n;},getElementById(id){if(nodes[id])return nodes[id];for(const n of nodes['nav-items']?.children||[])if(n.id===id)return n;const n=this.createElement('div');n.id=id;return nodes[id]=n;}};
    document.documentElement={contains:n=>!!n.parentNode};
    const c={document,setTimeout:()=>1,clearTimeout(){},Auth:{signedIn:()=>true},YouTube:{account:(cb)=>cb(null,{name:'Synthetic'}),feed:(id,token,cb)=>requests.push({id,token,cb})},playerSettings:{recommendations:true}};
    vm.createContext(c);vm.runInContext(fs.readFileSync('app/shell.js','utf8'),c);c.Shell.ready();requests.shift().cb(null,{items:[],shelves:[],continuation:''});
    return{c,nodes,requests,document,key:keyCode=>c.Shell.key({keyCode,preventDefault(){}})};
}
const items=(start,count)=>Array.from({length:count},(_,i)=>({id:'synthetic'+String(start+i).padStart(2,'0'),title:'Synthetic '+i,channel:'',duration:''}));
test('a short initial page fetches enough cards and flushes the final partial row',()=>{
    const s=setup();s.c.Shell.select('history');s.requests.shift().cb(null,{items:items(0,3),continuation:'next'});
    assert.equal(s.nodes.results.children.length,0);assert.equal(s.requests.length,1);assert.equal(s.nodes.more.hidden,true);
    s.requests.shift().cb(null,{items:items(3,3),continuation:''});assert.equal(s.nodes.results.children.length,6);assert.equal(s.document.activeElement,s.nodes.results.children[0]);assert.equal(s.nodes.more.hidden,true);
});
test('search skips empty pages, stops repeated tokens and keeps partial results accessible',()=>{
    const s=setup();
    s.c.YouTube.searchPage=(query,token,cb)=>s.requests.push({token,cb});
    s.c.Shell.search('sample');
    s.requests.shift().cb(null,{items:[],continuation:'next'});
    assert.equal(s.requests[0].token,'next');
    s.requests.shift().cb(null,{items:items(0,1),continuation:'more'});
    s.requests.shift().cb(null,{items:[],continuation:'more'});
    assert.equal(s.requests.length,0);assert.equal(s.nodes.results.children.length,1);
    assert.equal(s.document.activeElement,s.nodes.results.firstChild);
    assert.equal(s.nodes.more.hidden,false);
    s.nodes.more.onclick();s.requests.shift().cb(null,{items:items(1,3),continuation:''});
    assert.equal(s.nodes.results.children.length,4);assert.equal(s.nodes.more.hidden,true);
    s.c.Shell.search('empty');
    for(let i=0;i<4;i++)s.requests.shift().cb(null,{items:[],continuation:'skip'+i});
    assert.equal(s.requests.length,0);assert.equal(s.document.activeElement,s.nodes['empty-login']);
    s.nodes['empty-login'].onclick();assert.equal(s.requests[0].token,'');
});
test('feeds buffer partial rows and prefetch before the end without stealing focus',()=>{
    const s=setup();s.c.Shell.select('subscriptions');s.requests.shift().cb(null,{items:items(0,15),continuation:'page-two'});
    assert.equal(s.nodes.results.children.length,12);assert.equal(s.nodes.more.hidden,true);
    s.key(40);assert.equal(s.requests.length,1);s.key(40);assert.equal(s.requests.length,1);const focus=s.document.activeElement;
    s.key(39);assert.equal(s.requests.length,1);const moved=s.document.activeElement;
    s.requests.shift().cb(null,{items:items(15,15),continuation:'page-three'});assert.equal(s.document.activeElement,moved);assert.equal(s.nodes.results.children.length,28);
    assert.equal(s.nodes.more.hidden,true);s.key(40);s.key(40);s.key(40);assert.equal(s.requests.length,1);s.requests.shift().cb('Temporary failure');assert.equal(s.nodes.empty.hidden,true);assert.equal(s.nodes.more.hidden,false);
    s.key(39);assert.equal(s.requests.length,0);s.nodes.more.onclick();assert.equal(s.requests.length,1);assert.equal(s.nodes.more.hidden,true);s.requests.shift().cb(null,{items:items(30,4),continuation:''});assert.equal(s.nodes.more.hidden,true);
    assert.equal(s.nodes.results.children.length,34);for(let i=0;i<34;i++)assert.match(s.nodes.results.children[i].querySelector('img').getAttribute('data-src'),new RegExp('synthetic'+String(i).padStart(2,'0')));
    assert.notEqual(s.document.activeElement,focus);
});
test('home rows and sections keep separate continuations and ignore detached responses',()=>{
    const s=setup();s.c.Shell.select('home',false,true);s.requests.shift().cb(null,{items:[],shelves:[{title:'First',items:items(0,5),continuation:'row-two'},{title:'Second',items:items(5,5)}],continuation:'section-two'});
    s.key(39);s.key(39);s.key(39);assert.equal(s.requests[0].token,'row-two');s.requests.shift().cb(null,{items:items(10,5),continuation:''});assert.equal(s.nodes.results.children[0].children[1].children.length,10);
    s.key(40);assert.equal(s.requests[0].token,'section-two');const before=s.document.activeElement;
    s.requests.shift().cb(null,{items:[],shelves:[{title:'Third',items:items(15,5),continuation:'row-three'}],continuation:''});assert.equal(s.nodes.results.children.length,3);assert.equal(s.document.activeElement,before);
    s.key(40);const pending=s.requests.shift();assert.equal(pending.token,'row-three');s.c.Shell.select('search');pending.cb(null,{items:items(20,5),continuation:''});assert.equal(s.nodes.results.children.length,0);
    // Returning focus to the first shelf or top header resets #content.scrollTop so header never clips above screen.
    s.c.Shell.select('home',false,true);s.requests.shift().cb(null,{items:[],shelves:[{title:'First',items:items(0,4)},{title:'Second',items:items(4,4)}],continuation:''});
    s.nodes.content.scrollTop=180;s.key(40);s.nodes.content.scrollTop=180;s.key(38);assert.equal(s.nodes.content.scrollTop,0);
    s.nodes.content.scrollTop=95;s.key(38);assert.equal(s.nodes.content.scrollTop,0);
});
test('search button D-pad, paginated search and signed-in retry state behave cleanly',()=>{
    const s=setup();
    s.c.YouTube.searchPage=(query,token,cb)=>s.requests.push({id:'search:'+query,token,cb});
    s.c.Shell.select('search');
    s.document.getElementById('search').focus();assert.equal(s.key(37),true);assert.equal(s.document.activeElement,s.nodes.query);
    s.nodes.search.focus();assert.equal(s.key(39),true);assert.equal(s.document.activeElement,s.nodes['top-search']);
    s.nodes.search.focus();assert.equal(s.key(38),true);assert.equal(s.document.activeElement,s.nodes['top-search']);
    s.c.Shell.search('cats');const first=s.requests.shift();assert.equal(first.id,'search:cats');
    first.cb('Network failed');assert.equal(s.nodes.empty.hidden,false);assert.equal(s.nodes['empty-login'].hidden,false);
    s.nodes['empty-login'].onclick();const retried=s.requests.shift();assert.equal(retried.id,'search:cats');
    retried.cb(null,{items:items(0,15),continuation:'search-p2'});assert.equal(s.nodes.empty.hidden,true);assert.equal(s.nodes.results.children.length,12);
    s.key(40);const nextPage=s.requests.shift();assert.equal(nextPage.token,'search-p2');
});
test('search filters forward params and card menu supports channel jump and Watch Later actions',()=>{
    const s=setup(),searchCalls=[],wlCalls=[],openedChannels=[];
    s.c.YouTube.searchPage=(query,token,cb,params)=>searchCalls.push({query,token,cb,params});
    s.c.YouTube.watchLater=(id,remove,cb)=>{wlCalls.push({id,remove});cb(null);};
    s.c.Shell.search('music');
    assert.equal(s.nodes['search-filters'].hidden,false);assert.equal(searchCalls.shift().params,'');
    const liveChip=s.nodes['search-filters'].children.find(b=>b.textContent==='Эфиры');
    liveChip.onclick();
    const filteredCall=searchCalls.shift();assert.equal(filteredCall.params,'EgJAAQ==');
    filteredCall.cb(null,{items:[{id:'synthetic10',title:'Live Item',channel:'Live Ch',channelId:'UC'+'c'.repeat(22),duration:'LIVE'}],continuation:''});
    assert.equal(s.key(457),true);assert.equal(s.nodes['card-menu'].hidden,false);
    s.nodes['card-menu'].children.find(b=>b.textContent==='Добавить в «Смотреть позже»').onclick();
    assert.deepEqual(wlCalls[0],{id:'synthetic10',remove:false});
    assert.equal(s.key(457),true);
    const origChannel=s.c.Shell.channel;s.c.Shell.channel=(id,t)=>openedChannels.push({id,t});
    s.nodes['card-menu'].children.find(b=>b.textContent==='Перейти на канал').onclick();
    assert.equal(openedChannels[0].id,'UC'+'c'.repeat(22));
    s.c.Shell.channel=origChannel;
    s.c.Shell.select('later');
    s.requests.shift().cb(null,{items:[{id:'synthetic20',title:'Later 1',channel:'Ch',duration:'5:00'}],continuation:''});
    assert.equal(s.key(457),true);
    s.nodes['card-menu'].children.find(b=>b.textContent==='Убрать из «Смотреть позже»').onclick();
    assert.deepEqual(wlCalls[1],{id:'synthetic20',remove:true});
    assert.equal(s.nodes.results.children.length,0);
    // Returning from a channel opened from filtered search restores the filter; closing card menu does not swallow next click.
    s.c.YouTube.channel=(id,token,cb)=>{};
    s.c.Shell.search('cats','EgIQAg==');
    const chSearch=searchCalls.shift();assert.equal(chSearch.params,'EgIQAg==');
    chSearch.cb(null,{items:[{id:'synthetic30',title:'Cat Video',channel:'Cat Ch',channelId:'UC'+'d'.repeat(22),duration:'3:00'}],continuation:''});
    s.c.Shell.channel('UC'+'d'.repeat(22),'Cat Ch');
    assert.equal(s.c.Shell.back(),true);
    assert.equal(searchCalls.shift().params,'EgIQAg==');
});

test('thumbnails fall back from WebKit to NativeNet per host, cap concurrency, handle redirects and revoke blobs',()=>{
    const nodes={},feedRequests=[],nativeCalls=[],timers=[],blobs=[],revoked=[];
    let nextTimer=1,nextBlob=1;
    const document={activeElement:null,createElement(tag){
        const n={tagName:tag.toUpperCase(),id:'',className:'',children:[],hidden:false,attrs:{},
            appendChild(c){c.parentNode=this;this.children.push(c);},
            setAttribute(k,v){this.attrs[k]=v;},
            getAttribute(k){return this.attrs[k]||null;},
            removeAttribute(k){delete this.attrs[k];if(k==='src')delete this._src;},
            focus(){document.activeElement=this;},
            contains(c){return c===this||this.children.some(x=>x.contains(c));},
            getBoundingClientRect:()=>({top:0,bottom:100,left:200,right:300}),
            querySelectorAll(selector){let found=[];for(const c of this.children){if(selector==='.card'?c.className.indexOf('card')>=0:c.tagName===selector.toUpperCase())found.push(c);found.push(...c.querySelectorAll(selector));}return found;},
            querySelector(s){return this.querySelectorAll(s)[0]||null;}};
        Object.defineProperties(n,{
            textContent:{get(){return this.text;},set(v){this.text=v;this.children=[];}},
            src:{get(){return this._src||'';},set(v){this._src=v;this.attrs.src=v;}},
            firstChild:{get(){return this.children[0];}},
            lastChild:{get(){return this.children.at(-1);}}
        });
        return n;
    },getElementById(id){if(nodes[id])return nodes[id];for(const n of nodes['nav-items']?.children||[])if(n.id===id)return n;const n=this.createElement('div');n.id=id;return nodes[id]=n;}};
    document.documentElement={contains:n=>!!n.parentNode};
    const c={
        document,
        setTimeout:(cb,ms)=>{const t={id:nextTimer++,cb,ms,cleared:false};timers.push(t);return t.id;},
        clearTimeout:id=>{const t=timers.find(x=>x.id===id);if(t)t.cleared=true;},
        Auth:{signedIn:()=>true},
        YouTube:{account:cb=>cb(null,{name:'Synthetic'}),feed:(id,token,cb)=>feedRequests.push({id,token,cb})},
        playerSettings:{recommendations:true,tls:'auto'},
        Blob:function(parts,opts){this.parts=parts;this.type=opts&&opts.type||'';},
        URL:{createObjectURL:blob=>{const u='blob:synthetic/'+(nextBlob++);blobs.push({u,blob});return u;},revokeObjectURL:u=>revoked.push(u)},
        NativeNet:{request:(url,options,cb)=>{const call={url,options,cb,aborted:false};nativeCalls.push(call);return()=>{call.aborted=true;};}}
    };
    vm.createContext(c);vm.runInContext(fs.readFileSync('app/shell.js','utf8'),c);
    c.Shell.ready();feedRequests.shift().cb(null,{items:[],shelves:[],continuation:''});

    // 1. In auto mode, direct <img> is tried first; timeout promotes host after NativeNet succeeds and caps concurrency at 3.
    c.Shell.results(items(0,5));
    const imgs=nodes.results.querySelectorAll('img');
    assert.equal(nativeCalls.length,0);
    assert.equal(imgs[0].src,'https://i.ytimg.com/vi/synthetic00/mqdefault.jpg');
    const firstTimer=timers.find(t=>!t.cleared&&t.ms===3000);
    firstTimer.cb();
    assert.equal(nativeCalls.length,1);
    assert.equal(nativeCalls[0].options.binary,true);
    assert.equal(nativeCalls[0].options.quiet,true);
    assert.equal(nativeCalls[0].options.timeout,15000);
    const jpeg=new Uint8Array([0xff,0xd8,0xff,0xd9]).buffer;
    nativeCalls[0].cb(null,jpeg,200,'Content-Type: image/jpeg\r\n');
    assert.equal(imgs[0].src,'blob:synthetic/1');
    // Host promoted -> remaining 4 direct cards swept, capped at 3 concurrent active NativeNet requests.
    assert.equal(nativeCalls.length,4);
    nativeCalls[1].cb(null,jpeg,200,'Content-Type: image/jpeg\r\n');
    assert.equal(nativeCalls.length,5);
    assert.equal(imgs[1].src,'blob:synthetic/2');

    // 2. Opening a video (Shell.remember) aborts all in-flight NativeNet requests and revokes every blob URL.
    c.Shell.remember();
    assert.equal(nativeCalls[2].aborted,true);
    assert.equal(nativeCalls[3].aborted,true);
    assert.equal(nativeCalls[4].aborted,true);
    assert.deepEqual(revoked,['blob:synthetic/1','blob:synthetic/2']);

    // 3. Returning to home: promoted host i.ytimg.com skips direct <img> and goes straight to NativeNet.
    nativeCalls.length=0;revoked.length=0;
    c.Shell.restore();
    assert.equal(nativeCalls.length,3);

    // 4. Broken channel avatar on another host falls back to icons/person.png without promoting yt3.ggpht.com.
    nativeCalls.length=0;revoked.length=0;
    c.Shell.results([
        {id:'UC1',title:'Ch 1',isChannel:true,avatar:'https://yt3.ggpht.com/bad-avatar'},
        {id:'UC2',title:'Ch 2',isChannel:true,avatar:'https://yt3.ggpht.com/good-avatar'}
    ]);
    const chImgs=nodes.results.querySelectorAll('img');
    assert.equal(nativeCalls.length,0);
    chImgs[0].onerror();
    assert.equal(nativeCalls.length,1);
    nativeCalls[0].cb('HTTP 404',undefined,404,'Content-Type: text/plain\r\n');
    assert.equal(chImgs[0].src,'icons/person.png');
    assert.equal(chImgs[0].getAttribute('data-src'),'icons/person.png');
    assert.equal(nativeCalls.length,1); // Ch 2 stayed direct, yt3.ggpht.com was not promoted.
    // Transient network error (status 0) shows fallback icon without destroying original data-src.
    chImgs[1].onerror();
    assert.equal(nativeCalls.length,2);
    nativeCalls[1].cb('Время ожидания истекло',undefined,0,'');
    assert.equal(chImgs[1].src,'icons/person.png');
    assert.equal(chImgs[1].getAttribute('data-src'),'https://yt3.ggpht.com/good-avatar');

    // 5. Redirect over HTTPS is followed; switching to TLS 1.3 uses NativeNet immediately for all HTTPS images.
    nativeCalls.length=0;
    c.playerSettings.tls='1.3';
    c.Shell.results([{id:'UC3',title:'Ch 3',isChannel:true,avatar:'https://yt3.ggpht.com/redir-avatar'}]);
    assert.equal(nativeCalls.length,1);
    nativeCalls[0].cb('HTTP 302',undefined,302,'Location: https://lh3.googleusercontent.com/final.jpg\r\n');
    assert.equal(nativeCalls.length,2);
    assert.equal(nativeCalls[1].url,'https://lh3.googleusercontent.com/final.jpg');
    nativeCalls[1].cb(null,jpeg,200,'Content-Type: image/webp\r\n');
    assert.match(nodes.results.querySelector('img').src,/^blob:synthetic\//);

    // 6. Changing TLS mode back to auto resets promoted host memory so direct <img> is tried again.
    nativeCalls.length=0;
    c.playerSettings.tls='auto';
    c.Shell.results(items(10,1));
    assert.equal(nativeCalls.length,0);
    assert.equal(nodes.results.querySelector('img').src,'https://i.ytimg.com/vi/synthetic10/mqdefault.jpg');
    // QUIC only must not leak the feed thumbnail request to WebKit, even on failure.
    c.playerSettings.quic='only';
    c.Shell.results(items(11,1));
    assert.equal(nativeCalls.length,1);
    assert.equal(nativeCalls[0].url,'https://i.ytimg.com/vi/synthetic11/mqdefault.jpg');
    nativeCalls[0].cb('UDP send: -7',undefined,0,'');
    assert.ok(!nodes.results.querySelector('img').src);

    // 7. Changing QUIC mode resets promoted host memory too.
    nativeCalls.length=0;
    c.playerSettings.quic='prefer';
    c.Shell.results(items(12,1));
    assert.equal(nativeCalls.length,0);
    nodes.results.querySelector('img').onerror();
    assert.equal(nativeCalls.length,1);
    nativeCalls[0].cb(null,jpeg,200,'Content-Type: image/jpeg\r\n');
    nativeCalls.length=0;
    c.playerSettings.quic='off';
    c.Shell.results(items(13,1));
    assert.equal(nativeCalls.length,0);
    assert.equal(nodes.results.querySelector('img').src,'https://i.ytimg.com/vi/synthetic13/mqdefault.jpg');
});

test('long-press OK card menu, account focus transitions, Watch Later empty focus, and authDirty on restore behave cleanly',()=>{
    const nodes={},feedRequests=[],timers=[],opened=[];let nextTimer=1,signedIn=false,keyupListener=null,authCb=null;
    const document={
        activeElement:null,
        addEventListener(type,cb){if(type==='keyup')keyupListener=cb;},
        createElement(tag){
            const n={tagName:tag.toUpperCase(),id:'',className:'',children:[],hidden:false,attrs:{},offsetWidth:100,
                appendChild(c){c.parentNode=this;this.children.push(c);},
                removeChild(c){const i=this.children.indexOf(c);if(i>=0)this.children.splice(i,1);c.parentNode=null;},
                setAttribute(k,v){this.attrs[k]=v;},getAttribute(k){return this.attrs[k]||null;},removeAttribute(k){delete this.attrs[k];},
                getContext(){return {clearRect(){},fillRect(){}};},
                focus(){document.activeElement=this;},
                contains(c){return c===this||this.children.some(x=>x.contains(c));},
                getBoundingClientRect:()=>({top:0,bottom:100,left:200,right:300}),
                querySelectorAll(selector){let found=[];for(const c of this.children){if(selector==='.card'?c.className.indexOf('card')>=0:c.tagName===selector.toUpperCase())found.push(c);found.push(...c.querySelectorAll(selector));}return found;},
                querySelector(s){return this.querySelectorAll(s)[0]||null;}};
            Object.defineProperties(n,{textContent:{get(){return this.text;},set(v){this.text=v;this.children=[];}},firstChild:{get(){return this.children[0];}},lastChild:{get(){return this.children.at(-1);}}});
            return n;
        },
        getElementById(id){if(nodes[id])return nodes[id];for(const n of nodes['nav-items']?.children||[])if(n.id===id)return n;const n=this.createElement('div');n.id=id;return nodes[id]=n;}
    };
    document.documentElement={contains:n=>!!n.parentNode};
    const c={
        document,
        setTimeout:(cb,ms)=>{const t={id:nextTimer++,cb,ms,cleared:false};timers.push(t);return t.id;},
        clearTimeout:id=>{const t=timers.find(x=>x.id===id);if(t)t.cleared=true;},
        Auth:{signedIn:()=>signedIn,start:cb=>{authCb=cb;},cancel(){},signOut(){signedIn=false;if(this.onchange)this.onchange(false);}},
        YouTube:{account:cb=>cb(null,{name:'User'}),feed:(id,token,cb)=>feedRequests.push({id,token,cb}),watchLater:(id,rm,cb)=>cb(null)},
        playerSettings:{recommendations:true},
        omegaOpen:(id)=>opened.push(id)
    };
    vm.createContext(c);vm.runInContext(fs.readFileSync('app/shell.js','utf8'),c);
    c.Shell.ready();feedRequests.shift().cb(null,{items:[],shelves:[],continuation:''});

    // 1. Short OK vs Long-press OK on video card
    c.Shell.results([{id:'vid00000001',title:'Test Video',channel:'Ch',duration:'5:00'}]);
    const card=nodes.results.querySelector('.card');
    card.focus();
    let prevented=false;
    assert.equal(c.Shell.key({keyCode:13,repeat:false,preventDefault(){prevented=true;}}),true);
    assert.equal(prevented,true);assert.equal(opened.length,0); // does NOT open on keydown!
    keyupListener({keyCode:13});
    assert.deepEqual(opened,['vid00000001']); // short press opens on keyup!

    // Long press opens card menu and ignores repeat keydown(13) until keyup
    opened.length=0;
    c.Shell.key({keyCode:13,repeat:false,preventDefault(){}});
    const holdT=timers.filter(t=>!t.cleared&&t.ms===550).at(-1);
    assert.ok(holdT);holdT.cb();
    assert.equal(nodes['card-menu'].hidden,false);
    c.Shell.key({keyCode:13,repeat:true,preventDefault(){}});
    assert.equal(opened.length,0);assert.equal(nodes['card-menu'].hidden,false); // repeat did NOT auto-click!
    keyupListener({keyCode:13});
    c.Shell.key({keyCode:10009,preventDefault(){}});
    assert.equal(nodes['card-menu'].hidden,true);

    // 2. Account screen focus after QR sign-in and after sign-out
    c.Shell.select('account');
    nodes['login-start'].onclick();
    signedIn=true;
    authCb({kind:'success'});
    assert.equal(document.activeElement,nodes['account-subscriptions']);
    nodes.logout.onclick();
    assert.equal(document.activeElement,nodes['login-start']);

    // 3. Removing final Watch Later card moves focus to #empty-login
    signedIn=true;
    c.Shell.select('later');
    feedRequests.shift().cb(null,{items:[{id:'vid00000002',title:'Last WL',channel:'Ch',duration:'3:00'}],continuation:''});
    c.Shell.key({keyCode:457,preventDefault(){}});
    nodes['card-menu'].children.find(b=>b.textContent==='Убрать из «Смотреть позже»').onclick();
    assert.equal(nodes.empty.hidden,false);assert.equal(document.activeElement,nodes['empty-login']);

    // 4. Auth.onchange while playing (home.hidden) refreshes on Shell.restore()
    c.Shell.select('subscriptions');feedRequests.shift().cb(null,{items:items(0,4),continuation:''});
    c.Shell.remember();nodes.home.hidden=true;
    signedIn=false;c.Auth.onchange(false);
    const feedsBeforeRestore=feedRequests.length;
    nodes.home.hidden=false;c.Shell.restore();
    assert.equal(feedRequests.length,feedsBeforeRestore+1);
});
