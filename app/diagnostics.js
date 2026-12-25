(function(root){
    'use strict';
    var entries=[],start=Date.now(),lastState='',lastWrite=0,active=false,batching=false,enabled=false;
    try{enabled=JSON.parse(localStorage.getItem('omega-settings')||'{}').diagnostics===true;}catch(e){}
    try{var old=JSON.parse(localStorage.getItem('ttl-diagnostics')||'{}');entries=(old.entries||[]).slice(-120);active=old.active===true;}catch(e){}
    function persist(){try{localStorage.setItem('ttl-diagnostics',JSON.stringify({entries:entries,active:active}));}catch(e){entries=entries.slice(-60);try{localStorage.setItem('ttl-diagnostics',JSON.stringify({entries:entries,active:active}));}catch(ignore){}}}
    function record(event,fields){
        if(!enabled)return;
        var allowed=['boot','unclean-exit','open','stop','quality','seek','player','network','module-error','script-error','history','decipher','formats','metadata','launch'],values=['code','position','duration','videoAhead','audioAhead','http','redirects','retries','httpRetries','serverRetries','offset','reused','queued','inputBytes','line','ok','state','stage','endpoint','reason','cdn','tls','total','direct','sized','video','audio','launch','elapsed','cacheHit'];
        if(allowed.indexOf(event)<0)return;
        var row={ms:Date.now()-start,event:event};fields=fields||{};
        values.forEach(function(key){var value=fields[key];if(typeof value==='number' && isFinite(value)||typeof value==='boolean')row[key]=value;else if(['state','stage','endpoint','reason','cdn','tls'].indexOf(key)>=0 && typeof value==='string' && /^[a-z0-9-]{1,40}$/.test(value))row[key]=value;});
        entries.push(row);if(entries.length>160)entries.shift();if(!batching)persist();
    }
    root.DebugLog={
        isEnabled:function(){return enabled;},
        setEnabled:function(value){enabled=!!value;if(!enabled){active=false;return;}record('boot');},
        clear:function(){entries=[];active=false;lastState='';lastWrite=0;try{localStorage.removeItem('ttl-diagnostics');}catch(e){}},
        record:record,
        read:function(){return entries.slice();},
        active:function(value){if(!enabled)return;active=value;persist();},
        player:function(m){
            if(!enabled)return;
            if(m.state===lastState && Date.now()-lastWrite<10000)return;lastState=m.state;lastWrite=Date.now();
            batching=true;record('player',m);['video','audio'].forEach(function(key,index){var t=m[key];if(t){var fields={code:index};['http','redirects','retries','httpRetries','serverRetries','offset','reused','queued','inputBytes'].forEach(function(k){fields[k]=t[k];});if(t.tls==='QUIC/H3')fields.tls='quic-h3';else if(t.tls==='TLSv1.3')fields.tls='tls13';else if(t.tls==='TLSv1.2')fields.tls='tls12';if(root.YouTube&&YouTube.cdnCode){var cur=YouTube.cdnCode(t.host),base=YouTube.cdnCode(t.baseHost),cdn=(base&&cur&&base!==cur?base+'-'+cur:(cur||base)).toLowerCase();if(cdn)fields.cdn=cdn;}record('network',fields);}});batching=false;persist();
        }
    };
    if(enabled){record('boot');if(active)record('unclean-exit');active=false;persist();}
    else active=false;
    window.addEventListener('error',function(e){record('script-error',{line:e.lineno});});
}(this));
