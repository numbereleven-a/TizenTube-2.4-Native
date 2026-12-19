'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('Malformed stream parameters return an error without starting a worker',()=>{
    const c=vm.createContext({Worker:function(){assert.fail('unexpected worker');}});
    vm.runInContext(fs.readFileSync('app/decipher.js','utf8'),c);
    let error;c.StreamDecipher.fix([{url:'https://example.test/v?n=%ZZ'}],'source','player',e=>error=e);assert.ok(error);
});
test('Decipher deduplicates challenges, updates URLs and reuses the matching player',()=>{
    let worker,constructs=0;
    const c=vm.createContext({setTimeout,clearTimeout,Worker:function(){constructs++;worker=this;this.postMessage=m=>{this.request=m;};this.terminate=()=>{};}});
    vm.runInContext(fs.readFileSync('app/decipher.js','utf8'),c);
    const formats=[{url:'https://media.example.test/v?x=1&n=one%2Btwo&range=0-9'},{url:'https://media.example.test/a?n=one%2Btwo'},{url:'https://media.example.test/plain?x=1'}];
    let completed=false;
    c.StreamDecipher.fix(formats,'synthetic source','player-a',(error,result)=>{assert.equal(error,null);assert.equal(result,formats);completed=true;});
    assert.equal(worker.request.player,'synthetic source');assert.deepEqual(Array.from(worker.request.challenges),['one+two']);
    worker.onmessage({data:{id:worker.request.id+1,ok:true,values:['stale']}});assert.equal(completed,false);
    worker.onmessage({data:{id:worker.request.id,ok:true,values:['fixed/value']}});
    assert.equal(completed,true);assert.equal(formats[0].url,'https://media.example.test/v?x=1&n=fixed%2Fvalue&range=0-9');
    assert.equal(formats[1].url,'https://media.example.test/a?n=fixed%2Fvalue');assert.equal(formats[2].url,'https://media.example.test/plain?x=1');
    c.StreamDecipher.fix([{url:'https://media.example.test/v?n=second'}],'synthetic source','player-a',error=>assert.equal(error,null));
    assert.equal(constructs,1);assert.equal(worker.request.player,'');worker.onmessage({data:{id:worker.request.id,ok:true,values:['second-fixed']}});
});
test('Decipher failure resets its worker without returning unprocessed streams',()=>{
    let worker,terminated=false,error;
    const c=vm.createContext({setTimeout,clearTimeout,Worker:function(){worker=this;this.postMessage=()=>{};this.terminate=()=>{terminated=true;};}});
    vm.runInContext(fs.readFileSync('app/decipher.js','utf8'),c);
    const formats=[{url:'https://media.example.test/v?n=synthetic'}];
    c.StreamDecipher.fix(formats,'source','player-a',e=>{error=e;});worker.onerror();
    assert.ok(error);assert.equal(terminated,true);assert.equal(formats[0].url,'https://media.example.test/v?n=synthetic');
});
test('Cancelling decipher terminates the pending job and allows the next video',()=>{
    const workers=[];
    const c=vm.createContext({setTimeout,clearTimeout,Worker:function(){workers.push(this);this.postMessage=m=>this.request=m;this.terminate=()=>this.terminated=true;}});
    vm.runInContext(fs.readFileSync('app/decipher.js','utf8'),c);
    c.StreamDecipher.fix([{url:'https://example.test/v?n=old'}],'source','player',()=>assert.fail('cancelled job completed'));
    c.StreamDecipher.cancel();assert.equal(workers[0].terminated,true);
    let complete=false;
    c.StreamDecipher.fix([{url:'https://example.test/v?n=new'}],'source','player',error=>{assert.equal(error,null);complete=true;});
    workers[0].onerror();assert.equal(complete,false);assert.notEqual(workers[1].terminated,true);
    workers[0].onmessage({data:{id:workers[0].request.id,ok:true,values:['old']}});assert.equal(complete,false);
    workers[1].onmessage({data:{id:workers[1].request.id,ok:true,values:['new']}});assert.equal(complete,true);
});
test('only prepared public code is persisted and reused after restarting for the same player',()=>{
    const storage=new Map(),workers=[];const localStorage={getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
    function load(){const c=vm.createContext({localStorage,setTimeout,clearTimeout,Worker:function(){workers.push(this);this.postMessage=m=>this.request=m;this.terminate=()=>{};}});vm.runInContext(fs.readFileSync('app/decipher.js','utf8'),c);return c;}
    const prepared={v:2,source:'packed-public-code',size:16};let c=load();
    c.StreamDecipher.fix([{url:'https://example.test/media?n=private-challenge'}],'public script','player-a',e=>assert.equal(e,null),12345);
    workers[0].onmessage({data:{id:workers[0].request.id,ok:true,values:['private-result'],prepared}});
    assert.doesNotMatch(storage.get('omega-decipher'),/private-|media\?/);
    assert.equal(c.StreamDecipher.timestamp('player-a'),12345);assert.equal(c.StreamDecipher.timestamp('player-b'),0);
    c=load();c.StreamDecipher.fix([{url:'https://example.test/v?n=new'}],'public script','player-a',e=>assert.equal(e,null));assert.equal(workers[1].request.prepared.source,prepared.source);assert.equal(workers[1].request.prepared.size,prepared.size);workers[1].onmessage({data:{id:workers[1].request.id,ok:true,values:['new-result']}});
    c=load();c.StreamDecipher.fix([{url:'https://example.test/v?n=other'}],'other script','player-b',e=>assert.equal(e,null));assert.equal(workers[2].request.prepared,'');workers[2].onmessage({data:{id:workers[2].request.id,ok:true,values:['other-result']}});
});
test('worker uses prepared code without extraction and rebuilds a damaged cache',()=>{
    let extracted=0;const messages=[],prepared="_result.n=function(v){return 'fixed-'+v;};";
    const c=vm.createContext({self:{postMessage:m=>messages.push(m)},decipherPhase:1,jsc:()=>{extracted++;return{preprocessed_player:prepared,responses:[{type:'result'}]};}});
    vm.runInContext(fs.readFileSync('scripts/decipher-worker.js','utf8'),c);
    c.self.onmessage({data:{id:1,key:'player-a',prepared:c.packDecipher(prepared),player:'public script',challenges:['one']}});assert.equal(extracted,0);assert.equal(messages[0].values[0],'fixed-one');
    c.self.onmessage({data:{id:2,key:'player-b',prepared:{source:'broken',size:99},player:'public script',challenges:['two']}});assert.equal(extracted,1);assert.equal(messages[1].ok,true);assert.equal(c.unpackDecipher(messages[1].prepared),prepared);assert.equal(messages[1].values[0],'fixed-two');
    const unicode='Жёлтый 😀 '+prepared.repeat(1000);assert.equal(c.unpackDecipher(c.packDecipher(unicode)),unicode);
});
test('signatureCipher deciphers both sig and n without mutating formats on error, and rebuilds n-only cache',()=>{
    const storage=new Map(),workers=[];
    const localStorage={getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
    const c=vm.createContext({localStorage,setTimeout,clearTimeout,Worker:function(){workers.push(this);this.postMessage=m=>this.request=m;this.terminate=()=>this.terminated=true;}});
    vm.runInContext(fs.readFileSync('app/decipher.js','utf8'),c);
    // 1. signatureCipher with both s + n (custom sp=sig and default sp=signature)
    const formats=[
        {signatureCipher:'s=encSig1&sp=sig&url='+encodeURIComponent('https://media.example.test/v?n=encN1&x=1')},
        {signatureCipher:'s=encSig2&url='+encodeURIComponent('https://media.example.test/a?n=encN1')}
    ];
    let err=null;
    c.StreamDecipher.fix(formats,'script','player-s',e=>{err=e;});
    assert.deepEqual(Array.from(workers[0].request.challenges),['encN1']);
    assert.deepEqual(Array.from(workers[0].request.sigChallenges),['encSig1','encSig2']);
    // Error does not mutate formats
    workers[0].onmessage({data:{id:workers[0].request.id,ok:false,code:410}});
    assert.ok(err);assert.equal(formats[0].url,undefined);
    // Retry succeeds and builds final URLs
    err=null;
    c.StreamDecipher.fix(formats,'script','player-s',e=>{err=e;},999);
    workers[1].onmessage({data:{id:workers[1].request.id,ok:true,values:['decN1'],sigValues:['decSig1','decSig2'],prepared:{v:2,source:'packed',size:16}}});
    assert.equal(err,null);
    assert.equal(formats[0].url,'https://media.example.test/v?n=decN1&x=1&sig=decSig1');
    assert.equal(formats[1].url,'https://media.example.test/a?n=decN1&signature=decSig2');
    // 2. Warm worker failure invalidates omega-decipher cache so retry sends prepared=''
    assert.ok(storage.has('omega-decipher'));
    c.StreamDecipher.fix([{url:'https://media.example.test/v?n=warm'}],'','player-s',e=>{err=e;});
    assert.equal(workers.length,2); // reused warm worker
    workers[1].onmessage({data:{id:workers[1].request.id,ok:false,code:420}});
    assert.ok(err);assert.equal(storage.has('omega-decipher'),false);
    c.StreamDecipher.fix([{url:'https://media.example.test/v?n=warm'}],'fresh-script','player-s',e=>{err=e;});
    assert.equal(workers[2].request.prepared,'');assert.equal(workers[2].request.player,'fresh-script');
    workers[2].onmessage({data:{id:workers[2].request.id,ok:true,values:['warm-ok'],sigValues:[]}});
    assert.equal(err,null);
    // 3. Worker rebuilds n-only cached program when sigChallenges are requested
    let extracted=0;const messages=[];
    const nOnly="_result.n=function(v){return 'n-'+v;};";
    const both="_result.n=function(v){return 'n-'+v;};_result.sig=function(v){return 'sig-'+v;};";
    const w=vm.createContext({self:{postMessage:m=>messages.push(m)},decipherPhase:1,jsc:()=>{extracted++;return{preprocessed_player:both,responses:[{type:'result'}]};}});
    vm.runInContext(fs.readFileSync('scripts/decipher-worker.js','utf8'),w);
    w.self.onmessage({data:{id:1,key:'p1',prepared:w.packDecipher(nOnly),player:'',challenges:['a'],sigChallenges:[]}});
    assert.equal(extracted,0);assert.equal(messages[0].values[0],'n-a');
    w.self.onmessage({data:{id:2,key:'p1',prepared:w.packDecipher(nOnly),player:'fresh',challenges:['a'],sigChallenges:['s1']}});
    assert.equal(extracted,1);assert.equal(messages[1].ok,true);assert.equal(messages[1].sigValues[0],'sig-s1');
});
test('idle decipher worker terminates after inactivity timeout and cancels timer when reused',()=>{
    const workers=[],timers=new Map();let nextTimer=0;
    const c=vm.createContext({
        setTimeout:(cb,ms)=>{const id=++nextTimer;timers.set(id,{cb,ms});return id;},
        clearTimeout:id=>timers.delete(id),
        Worker:function(){workers.push(this);this.postMessage=m=>this.request=m;this.terminate=()=>this.terminated=true;}
    });
    vm.runInContext(fs.readFileSync('app/decipher.js','utf8'),c);
    c.StreamDecipher.fix([{url:'https://example.test/v?n=a'}],'script','p1',e=>assert.equal(e,null));
    workers[0].onmessage({data:{id:workers[0].request.id,ok:true,values:['a1']}});
    const idle1=[...timers.entries()].find(([,t])=>t.ms===120000);
    assert.ok(idle1);
    // Starting another job cancels the idle timer and reuses the warm worker.
    c.StreamDecipher.fix([{url:'https://example.test/v?n=b'}],'script','p1',e=>assert.equal(e,null));
    assert.equal(timers.has(idle1[0]),false);assert.equal(workers.length,1);
    workers[0].onmessage({data:{id:workers[0].request.id,ok:true,values:['b1']}});
    const idle2=[...timers.entries()].find(([,t])=>t.ms===120000);
    assert.ok(idle2);idle2[1].cb();
    assert.equal(workers[0].terminated,true);
});
test('v2 pack/unpack handles Unicode and ASCII, single-pass extracts n+sig, and cachedMeta/invalidate work',()=>{
    const messages=[];
    let jscCalls=0,lastRequests=null;
    const both="_result.n=function(v){return 'n:'+v;};_result.sig=function(v){return 's:'+v;};";
    const w=vm.createContext({
        self:{postMessage:m=>messages.push(m)},
        decipherPhase:1,
        jsc:req=>{jscCalls++;lastRequests=req.requests;return {preprocessed_player:both,responses:[{type:'result'}]};}
    });
    vm.runInContext(fs.readFileSync('scripts/decipher-worker.js','utf8'),w);
    // 1. v2 pack/unpack round-trips ASCII, odd length, \x7f, Cyrillic, and surrogate-pair emoji cleanly
    const samples=['a','ab','abc\x7fdef',"var s='Привет 🌍 — тест \\x7f';\nreturn s;",'var x="\\u0000\\u007f\\u0080\\u07ff\\u0800\\uffff";'];
    for(const sample of samples){
        const packed=w.packDecipher(sample);
        assert.equal(packed.v,2);
        assert.equal(w.unpackDecipher(packed),sample);
    }
    assert.throws(()=>w.unpackDecipher({v:2,source:'x',size:999}),/Invalid prepared program/);
    // 2. Single-pass extraction requests both n and sig even on n-only call and reports exact path
    w.self.onmessage({data:{id:1,key:'https://www.youtube.com/s/player/aaaa1111/tv-player-ias.vflset/tv-player-ias.js',player:'raw',prepared:'',challenges:['c1'],sigChallenges:[]}});
    assert.equal(jscCalls,1);
    assert.deepEqual(Array.from(lastRequests,r=>r.type),['n','sig']);
    assert.equal(messages[0].ok,true);assert.equal(messages[0].path,'extracted');assert.equal(messages[0].hasSig,true);assert.equal(messages[0].prepared.v,2);
    // Warm mem-ready handles sig without re-extracting
    w.self.onmessage({data:{id:2,key:'https://www.youtube.com/s/player/aaaa1111/tv-player-ias.vflset/tv-player-ias.js',player:'',prepared:'',challenges:['c2'],sigChallenges:['k1']}});
    assert.equal(jscCalls,1);assert.equal(messages[1].path,'mem-ready');assert.equal(messages[1].sigValues[0],'s:k1');
    // Fresh worker reloads v2 prepared cache via cache-hit with sig ready
    const messages2=[];
    const w2=vm.createContext({self:{postMessage:m=>messages2.push(m)},decipherPhase:1,jsc:()=>{throw new Error('should not extract');}});
    vm.runInContext(fs.readFileSync('scripts/decipher-worker.js','utf8'),w2);
    w2.self.onmessage({data:{id:3,key:'https://www.youtube.com/s/player/aaaa1111/tv-player-ias.vflset/tv-player-ias.js',player:'',prepared:messages[0].prepared,challenges:['c3'],sigChallenges:['k2']}});
    assert.equal(messages2[0].ok,true);assert.equal(messages2[0].path,'cache-hit');assert.equal(messages2[0].sigValues[0],'s:k2');
    // 3. StreamDecipher cachedMeta, hasCache, invalidate
    const storage=new Map(),workers=[];
    const key='https://www.youtube.com/s/player/aaaa1111/tv-player-ias.vflset/tv-player-ias.js';
    const d=vm.createContext({
        localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
        setTimeout:()=>1,clearTimeout(){},
        Worker:function(){workers.push(this);this.postMessage=m=>this.request=m;this.terminate=()=>this.terminated=true;}
    });
    vm.runInContext(fs.readFileSync('app/decipher.js','utf8'),d);
    assert.equal(d.StreamDecipher.cachedMeta(),null);assert.equal(d.StreamDecipher.hasCache(key),false);
    d.StreamDecipher.fix([{url:'https://example.test/v?n=x'}],'raw',key,e=>assert.equal(e,null),20802);
    workers[0].onmessage({data:{id:workers[0].request.id,ok:true,values:['x1'],sigValues:[],path:'extracted',hasSig:true,prepared:{source:'ok',size:4,v:2}}});
    assert.deepEqual({...d.StreamDecipher.cachedMeta()},{key,timestamp:20802,hasSig:true,v:2});
    assert.equal(d.StreamDecipher.hasCache(key),true);
    d.StreamDecipher.invalidate();
    assert.equal(d.StreamDecipher.cachedMeta(),null);assert.equal(storage.has('omega-decipher'),false);assert.equal(workers[0].terminated,true);
    // 4. Obsolete v1 cache (missing v or v:1) is ignored without failing worker
    storage.set('omega-decipher',JSON.stringify({key,source:'legacy-v1',size:16,timestamp:20801}));
    const dLegacy=vm.createContext({localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},setTimeout:()=>1,clearTimeout(){},Worker:function(){}});
    vm.runInContext(fs.readFileSync('app/decipher.js','utf8'),dLegacy);
    assert.equal(dLegacy.StreamDecipher.cachedMeta(),null);assert.equal(dLegacy.StreamDecipher.hasCache(key),false);assert.equal(dLegacy.StreamDecipher.timestamp(key),0);
});
