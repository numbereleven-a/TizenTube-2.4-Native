(function (root) {
    'use strict';
    var module, next = 1, pending = {};
    function timeout(id, ms) { return setTimeout(function () { module.postMessage({type:'abort',id:id}); finish(id,'Время ожидания истекло'); }, ms || 45000); }
    function bytes(text) {
        var s = unescape(encodeURIComponent(text)), out = new Uint8Array(s.length), i;
        for (i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
        return out.buffer;
    }
    function decode(chunks) {
        if (typeof TextDecoder === 'function') {
            var total = 0, i, offset = 0, merged;
            for (i = 0; i < chunks.length; i++) total += chunks[i].byteLength;
            merged = new Uint8Array(total);
            for (i = 0; i < chunks.length; i++) { merged.set(new Uint8Array(chunks[i]), offset); offset += chunks[i].byteLength; }
            return new TextDecoder('utf-8', {fatal: true}).decode(merged);
        }
        var pieces = [], j, a;
        for (i = 0; i < chunks.length; i++) {
            a = new Uint8Array(chunks[i]);
            for (j = 0; j < a.length; j += 8192) pieces.push(String.fromCharCode.apply(null, a.subarray(j, j + 8192)));
        }
        return decodeURIComponent(escape(pieces.join('')));
    }
    function finish(id, error, hasBody) {
        var p = pending[id], text;
        if (!p) return;
        delete pending[id]; clearTimeout(p.timer);
        if (!error || (hasBody && !p.binary)) {
            if (p.utf8Error) {
                if (!error) error = 'Неверная кодировка ответа';
            } else {
                try {
                    if(p.binary){var out=new Uint8Array(p.size),offset=0;p.chunks.forEach(function(chunk){out.set(new Uint8Array(chunk),offset);offset+=chunk.byteLength;});text=out.buffer;}
                    else if(!p.chunks.length)text='';
                    else if(typeof p.chunks[0]==='string')text=p.chunks.join('');
                    else text = decode(p.chunks);
                } catch (e) { if (!error) error = 'Неверная кодировка ответа'; }
            }
        }
        if(root.DebugLog && !p.quiet && (error || p.phase!=='api'||p.retried))root.DebugLog.record('network',{state:p.phase,http:p.status,ok:!error,endpoint:p.endpoint,retries:p.retried});
        p.callback(error, text, p.status, p.headers);
    }
    root.NativeNet = {
        attach: function (element) {
            module = element;
            if (!module) {
                var ids = Object.keys(pending), i;
                for (i = 0; i < ids.length; i++) finish(ids[i], 'Нативный модуль недоступен');
            }
        },
        request: function (url, options, callback) {
            options = options || {};
            if (!module) { callback('Нативный модуль недоступен'); return function () {}; }
            var a = document.createElement('a'), id = next++, headers = '', name, timer, bodyBuf, optHeaders = options.headers || {}, timeoutMs = options.timeout || 45000;
            a.href = url;
            if (a.protocol !== 'https:') { callback('Нужен HTTPS'); return function () {}; }
            try { bodyBuf = bytes(options.body || ''); } catch (e) { callback('Неверная кодировка ответа'); return function () {}; }
            for (name in optHeaders) if (optHeaders.hasOwnProperty(name)) headers += name + ': ' + optHeaders[name] + '\r\n';
            timer = timeout(id, timeoutMs);
            var request = {type:'request', id:id, host:a.hostname, port:443, path:(a.pathname.charAt(0) === '/' ? '' : '/') + a.pathname + a.search,
                method:options.method || 'GET', headers:headers, mode:root.playerSettings.tls, body:bodyBuf};
            if(!options.binary)request.text=true;
            if(options.freshConnection)request.freshConnection=true;
            var entry = {callback:callback, chunks:[], size:0, status:0, headers:'',binary:!!options.binary,quiet:!!options.quiet,timeoutMs:timeoutMs,currentId:id,timer:timer,request:request,retried:0,phase:a.pathname.indexOf('/api/stats/playback')===0?'playback':a.pathname.indexOf('/api/stats/watchtime')===0?'watchtime':'api'};
            entry.endpoint=(/\/youtubei\/v1\/(player|search|browse|next)(?:\/|$)/.exec(a.pathname)||[])[1]||(a.hostname==='suggestqueries.google.com'?'suggest':a.hostname==='www.youtube.com'&&a.pathname==='/'?'bootstrap':a.pathname.indexOf('/s/player/')===0?'script':entry.phase);
            pending[id] = entry;
            module.postMessage(request);
            return function () {
                clearTimeout(entry.timer);
                if (pending[entry.currentId] === entry) {
                    delete pending[entry.currentId];
                    if (module) module.postMessage({type:'abort', id:entry.currentId});
                }
            };
        },
        receive: function (m) {
            var p = pending[m.id];
            if (!p) return;
            if (m.type === 'headers') {p.status = m.status;p.headers=m.headers||'';}
            if (m.type === 'data') {
                p.size += typeof m.body === 'string' ? (typeof m.bytes === 'number' ? m.bytes : m.body.length) : m.body.byteLength;
                if (p.size > 8 * 1024 * 1024) { module.postMessage({type:'abort', id:m.id}); finish(m.id, 'Ответ слишком большой'); }
                else p.chunks.push(m.body);
            }
            if (m.type === 'done') { if(m.utf8Error)p.utf8Error=true; finish(m.id, p.status >= 200 && p.status < 300 ? null : 'HTTP ' + p.status, true); }
            if (m.type === 'error') {
                if(root.DebugLog && !p.quiet){var technical=String(m.error||''),number=/:\s*(-?\d+)/.exec(technical);root.DebugLog.record('network',{state:/^DNS/.test(technical)?'dns':/^TCP/.test(technical)?'tcp':/^timeout/.test(technical)?'timeout':/SSL|TLS|X509/.test(technical)?'tls':'transport',code:number?Number(number[1]):0,http:p.status,inputBytes:p.size,retries:p.retried,endpoint:p.endpoint,stage:m.stage,reused:m.reused,offset:m.sent});}
                // Read-only YouTube POSTs can safely retry a dropped read before any HTTP
                // response, without replaying mutation POSTs like edit_playlist or like.
                var readOnlyPost = p.request.host === 'www.youtube.com' &&
                    p.request.method === 'POST' &&
                    (p.endpoint === 'player' || p.endpoint === 'search' || p.endpoint === 'next' ||
                    (p.endpoint === 'browse' && p.request.path.indexOf('/edit_playlist') < 0));
                var readOnlyPostFailed = readOnlyPost && m.error === 'TCP read: -2';
                var tlsHandshakeDrop = m.error === 'TCP read: -2' && m.stage === 'tls' && m.sent === 0 &&
                    (p.request.method === 'GET' || readOnlyPost);
                var retryLimit = tlsHandshakeDrop ? 4 : 1;
                if ((m.retryable || readOnlyPostFailed) && p.retried < retryLimit && !p.status && !p.size) {
                    delete pending[m.id]; clearTimeout(p.timer); var id=next++;
                    p.retried++;p.currentId=id;p.request.id=id;p.request.freshConnection=true;pending[id]=p;
                    p.timer=setTimeout(function(){p.timer=timeout(id,p.timeoutMs);module.postMessage(p.request);},[300,900,1500,2500][p.retried-1]);
                } else finish(m.id, 'Ошибка сети: ' + (m.error || 'TLS'));
            }
        }
    };
}(this));
