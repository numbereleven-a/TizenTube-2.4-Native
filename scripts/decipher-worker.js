var decipherKey = '', decipherFunctions = null;
// Pack pairs of 7-bit ASCII bytes into BMP code units [0x0100..0x40FF] (no
// surrogates, no encodeURIComponent/decodeURIComponent overhead). Rare chars
// >= 127 are escaped as 0x7F followed by four 4-bit nibble bytes (0x30..0x3F).
function packDecipher(source){
    var len=source.length,out=[],buf=new Array(4096),bi=0,hasPrev=false,prev=0,size=0,i,c;
    if(len>8388608)return null;
    function emit(b){
        size++;
        if(!hasPrev){prev=b;hasPrev=true;}
        else{
            buf[bi++]=256+((prev<<7)|b);hasPrev=false;
            if(bi===4096){out.push(String.fromCharCode.apply(null,buf));bi=0;}
        }
    }
    for(i=0;i<len;i++){
        c=source.charCodeAt(i);
        if(c<127){emit(c);}
        else{
            emit(127);
            emit(((c>>>12)&15)+48);
            emit(((c>>>8)&15)+48);
            emit(((c>>>4)&15)+48);
            emit((c&15)+48);
        }
        if(size>8388608)return null;
    }
    if(hasPrev)buf[bi++]=256+(prev<<7);
    if(bi)out.push(String.fromCharCode.apply(null,buf.slice(0,bi)));
    return {v:2,source:out.join(''),size:size};
}
function unpackDecipher(cache){
    if(!cache||cache.v!==2||typeof cache.size!=='number'||cache.size<1||cache.size>8388608||typeof cache.source!=='string'||cache.source.length!==Math.ceil(cache.size/2))throw new Error('Invalid prepared program');
    var src=cache.source,slen=src.length,total=cache.size,out=[],buf=new Array(8192),bi=0,count=0,hasEsc=false,i,v,b0,b1;
    for(i=0;i<slen;i++){
        v=src.charCodeAt(i)-256;
        if(v<0||v>16383)throw new Error('Invalid prepared program');
        b0=v>>>7;if(b0===127)hasEsc=true;
        buf[bi++]=b0;count++;
        if(count<total){
            b1=v&127;if(b1===127)hasEsc=true;
            buf[bi++]=b1;count++;
        }
        if(bi>=8190){out.push(String.fromCharCode.apply(null,buf.slice(0,bi)));bi=0;}
    }
    if(bi)out.push(String.fromCharCode.apply(null,buf.slice(0,bi)));
    var raw=out.join('');
    if(!hasEsc)return raw;
    return raw.replace(/\x7f([\x30-\x3f]{4})/g,function(_,h){
        return String.fromCharCode(((h.charCodeAt(0)-48)<<12)|((h.charCodeAt(1)-48)<<8)|((h.charCodeAt(2)-48)<<4)|(h.charCodeAt(3)-48));
    });
}
function compileDecipher(source,needSig){var functions={n:null,sig:null};Function('_result',source)(functions);if(typeof functions.n!=='function')throw new Error('Missing transform');if(needSig&&typeof functions.sig!=='function')throw new Error('Missing sig transform');return functions;}
self.onmessage = function (event) {
    var request = event.data, phase=1,prepared='',challenges=request.challenges||[],sigChallenges=request.sigChallenges||[],needSig=sigChallenges.length>0,usedPath='mem-ready';
    try {
        if (request.key !== decipherKey || !decipherFunctions || (needSig && typeof decipherFunctions.sig !== 'function')) {
            var functions=null,hadPrepared=!!request.prepared;
            if(hadPrepared){try{functions=compileDecipher(unpackDecipher(request.prepared),needSig);usedPath='cache-hit';}catch(e){}}
            if(!functions){
                if(!request.player)throw new Error('Missing player source');
                // Always try extracting both n and sig in one pass so a later
                // signatureCipher video does not trigger a full rebuild.
                var probe=[{type:'n',challenges:['playerprobe0000']},{type:'sig',challenges:['playerprobe0000']}];
                var result = jsc({type:'player',player:request.player,output_preprocessed:true,requests:probe});
                phase=2;
                if ((!result.preprocessed_player || !result.responses || result.responses[0].type !== 'result') && !needSig) {
                    result = jsc({type:'player',player:request.player,output_preprocessed:true,requests:[{type:'n',challenges:['playerprobe0000']}]});
                }
                if (!result.preprocessed_player || !result.responses || result.responses[0].type !== 'result') throw new Error((result.responses && result.responses[0] && result.responses[0].error)||'Extraction failed');
                phase=3;prepared=result.preprocessed_player;functions=compileDecipher(prepared,needSig);
                usedPath=hadPrepared?'cache-rebuilt':'extracted';
            }
            decipherFunctions = functions; decipherKey = request.key;
        }
        phase=4;
        var values = challenges.map(function (challenge) {
            var value = decipherFunctions.n(challenge);
            if (typeof value !== 'string' || !value) throw new Error('Invalid transform result');
            return value;
        });
        var sigValues = sigChallenges.map(function (challenge) {
            var value = decipherFunctions.sig(challenge);
            if (typeof value !== 'string' || !value) throw new Error('Invalid sig result');
            return value;
        });
        var cached=null;try{if(prepared)cached=packDecipher(prepared);}catch(ignore){}
        self.postMessage({id:request.id,ok:true,path:usedPath,hasSig:typeof decipherFunctions.sig==='function',values:values,sigValues:sigValues,prepared:cached,sourceBytes:prepared.length});
    } catch (error) {
        var message=String(error && error.message || error),kind=/stack|recursion/i.test(message)?1:/not defined/i.test(message)?2:/not a function/i.test(message)?3:/Unexpected|syntax/i.test(message)?4:/no solutions/i.test(message)?5:/Cannot read|undefined|null/i.test(message)?6:/iterable|iterator/i.test(message)?7:/regular expression|Invalid.*flag/i.test(message)?8:/memory|allocation|array length/i.test(message)?9:0;
        var name=['Error','EvalError','RangeError','ReferenceError','SyntaxError','TypeError','URIError'].indexOf(error && error.name)+1;
        var missing=/Can't find variable: ([A-Za-z_$][A-Za-z0-9_$]{0,31})/.exec(message),property=/evaluating '([A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+)/.exec(message);
        self.postMessage({id:request.id,ok:false,code:(phase===1?decipherPhase:phase)*100+name*10+kind,inputBytes:request.player.length,state:missing?'missing-'+missing[1].toLowerCase().replace(/[^a-z]/g,''):property?'property-'+property[1].toLowerCase().replace(/[^a-z]/g,''):''});
    }
};
