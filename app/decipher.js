(function(root){
    'use strict';
    var worker=null,serial=0,pending=null,loaded='',memo=null,cacheRead=false,idleTimer=null,IDLE_MS=120000;
    function readMemo(){
        if(!cacheRead){cacheRead=true;try{memo=JSON.parse(localStorage.getItem('omega-decipher')||'null');}catch(e){}}
        return memo&&memo.v===2&&typeof memo.source==='string'&&memo.source.length>0&&memo.source.length<=4194304&&typeof memo.size==='number'&&memo.size>0&&memo.size<=8388608?memo:null;
    }
    function cached(key){
        var value=readMemo();
        return value&&value.key===key?value:null;
    }
    function parseCipher(raw){
        var parts=String(raw||'').split('&'),out={},i,eq;
        for(i=0;i<parts.length;i++){eq=parts[i].indexOf('=');if(eq>0)out[decodeURIComponent(parts[i].slice(0,eq))]=decodeURIComponent(parts[i].slice(eq+1));}
        return out;
    }
    function clearIdle(){if(idleTimer){clearTimeout(idleTimer);idleTimer=null;}}
    function armIdle(){clearIdle();if(worker&&!pending){idleTimer=setTimeout(function(){idleTimer=null;if(!pending)stop();},IDLE_MS);if(idleTimer&&idleTimer.unref)idleTimer.unref();}}
    function stop(){clearIdle();if(worker)worker.terminate();worker=null;loaded='';}
    function finish(error,values,code,sigValues,path){var job=pending;if(!job)return;pending=null;clearTimeout(job.timer);if(error){if(job.cached||(memo&&memo.key===job.key)){memo=null;try{localStorage.removeItem('omega-decipher');}catch(e){}}stop();}else armIdle();job.cb(error,values,code,sigValues,path);}
    root.StreamDecipher={
        timestamp:function(key){var value=cached(key);return value&&typeof value.timestamp==='number'&&isFinite(value.timestamp)&&value.timestamp>0?value.timestamp:0;},
        cachedMeta:function(){var value=readMemo();if(!value||!/^https:\/\/www\.youtube\.com\/s\/player\//.test(value.key||'')||typeof value.timestamp!=='number'||!isFinite(value.timestamp)||value.timestamp<=0)return null;return {key:value.key,timestamp:value.timestamp,hasSig:value.hasSig!==false,v:value.v||1};},
        hasCache:function(key){return !!(key&&(loaded===key||cached(key)));},
        isWarm:function(key){return !!(key&&loaded===key);},
        invalidate:function(){memo=null;try{localStorage.removeItem('omega-decipher');}catch(e){}if(!pending)stop();},
        cancel:function(){if(!pending)return;clearTimeout(pending.timer);pending=null;stop();},
        fix:function(formats,player,key,cb,timestamp){
        var challenges=[],sigChallenges=[],parsed=[];
        try{
            formats.forEach(function(f,idx){
                var baseUrl=f.url||'';
                if(!baseUrl&&(f.signatureCipher||f.cipher)){
                    var cp=parseCipher(f.signatureCipher||f.cipher);
                    if(cp.url&&cp.s){
                        parsed[idx]={url:cp.url,s:cp.s,sp:cp.sp||'signature'};
                        if(sigChallenges.indexOf(cp.s)<0)sigChallenges.push(cp.s);
                        baseUrl=cp.url;
                    }
                }
                var m=/[?&]n=([^&]+)/.exec(baseUrl);
                if(m){var n=decodeURIComponent(m[1]);if(challenges.indexOf(n)<0)challenges.push(n);}
            });
        }catch(e){cb('Неверный адрес потока YouTube');return;}
        if(!challenges.length&&!sigChallenges.length){cb(null,formats);return;}
        if(pending){cb('Обработка предыдущего потока ещё не завершена');return;}
        var started=Date.now(),id=++serial,prepared='';
        clearIdle();
        if(!worker){var cache=cached(key);if(cache){prepared={source:cache.source,size:cache.size};if(cache.v)prepared.v=cache.v;if(timestamp&&cache.timestamp!==timestamp){cache.timestamp=timestamp;try{localStorage.setItem('omega-decipher',JSON.stringify(cache));}catch(e){}}}}
        if(root.DebugLog)DebugLog.record('decipher',{state:loaded===key?'ready':prepared?'cached':'prepare',cacheHit:!!(loaded===key||prepared),inputBytes:prepared?prepared.source.length:0});
        try{
            if(!worker){worker=new Worker('decipher-worker.js');var created=worker;worker.onmessage=function(e){if(!pending||e.data.id!==pending.id)return;if(e.data.ok){loaded=pending.key;if(root.DebugLog)DebugLog.record('decipher',{state:'derived',stage:e.data.path||'unknown',inputBytes:e.data.sourceBytes||0});if(e.data.prepared&&e.data.prepared.source.length<=4194304){try{memo={key:loaded,source:e.data.prepared.source,size:e.data.prepared.size,timestamp:pending.timestamp,hasSig:e.data.hasSig!==false};if(e.data.prepared.v)memo.v=e.data.prepared.v;localStorage.setItem('omega-decipher',JSON.stringify(memo));if(root.DebugLog)DebugLog.record('decipher',{state:'saved',inputBytes:memo.source.length});}catch(err){if(root.DebugLog)DebugLog.record('decipher',{state:'cache-full',reason:err&&err.name==='QuotaExceededError'?'quota':'storage-error'});}}finish(null,e.data.values,0,e.data.sigValues||[],e.data.path);}else {if(root.DebugLog)DebugLog.record('decipher',{code:e.data.code,inputBytes:e.data.inputBytes,state:e.data.state});finish('Не удалось обработать адрес потока YouTube',null,e.data.code);}};worker.onerror=function(){if(worker===created)finish('Ошибка обработчика потоков YouTube');};}
            pending={id:id,key:key,cached:!!prepared,timestamp:timestamp||0,timer:setTimeout(function(){finish('Обработка потока YouTube превысила время ожидания');},90000),cb:function(error,values,code,sigValues,path){
                if(root.DebugLog)DebugLog.record('decipher',{ok:!error,duration:(Date.now()-started)/1000,code:code,reused:!!prepared,stage:path||'',cacheHit:path==='mem-ready'||path==='cache-hit'});
                if(error){cb(error);return;}
                formats.forEach(function(f,idx){
                    var u=parsed[idx]?parsed[idx].url:f.url;
                    if(!u)return;
                    if(challenges.length)u=u.replace(/([?&]n=)([^&]+)/,function(all,prefix,value){return prefix+encodeURIComponent(values[challenges.indexOf(decodeURIComponent(value))]);});
                    if(parsed[idx]){var sv=sigValues[sigChallenges.indexOf(parsed[idx].s)];if(!sv)return;u+=(u.indexOf('?')<0?'?':'&')+encodeURIComponent(parsed[idx].sp)+'='+encodeURIComponent(sv);}
                    f.url=u;
                });
                cb(null,formats);
            }};
            worker.postMessage({id:id,key:key,player:loaded===key?'':player,challenges:challenges,sigChallenges:sigChallenges,prepared:prepared});
        }catch(error){if(pending)finish('Не удалось запустить обработчик потоков YouTube');else{stop();cb('Не удалось запустить обработчик потоков YouTube');}}
    }};
}(this));
