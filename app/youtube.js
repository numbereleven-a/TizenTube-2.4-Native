(function (root) {
    'use strict';
    var config, visitor = '', ready = false, historyStamp=0, historySource='', historyPlayerUrl='';
    function storedStamp(url){
        try{
            var raw=typeof localStorage!=='undefined'&&localStorage.getItem('omega-player-stamp');
            var data=raw?JSON.parse(raw):null;
            if(data&&data.key===url&&typeof data.timestamp==='number'&&isFinite(data.timestamp)&&data.timestamp>0)return data.timestamp;
        }catch(e){}
        return 0;
    }
    function saveStamp(url,stamp){
        try{if(typeof localStorage!=='undefined'&&url&&stamp>0)localStorage.setItem('omega-player-stamp',JSON.stringify({key:url,timestamp:stamp}));}catch(e){}
    }
    function fetchPlayerScript(url,headers,changed,cb){
        var started=Date.now();
        if(root.DebugLog)DebugLog.record('metadata',{state:'script-start',reused:!changed});
        NativeNet.request(url,{headers:headers},function(error,script){
            if(root.DebugLog)DebugLog.record('metadata',{state:'script-done',ok:!error,duration:(Date.now()-started)/1000,reused:!changed});
            if(error){cb(error);return;}
            var stamp=/signatureTimestamp:(\d+)/.exec(script);
            if(!stamp){cb('Не найдена версия плеера истории');return;}
            historyStamp=Number(stamp[1]);historySource=script;historyPlayerUrl=url;saveStamp(url,historyStamp);
            cb(null,historyStamp);
        });
    }
    function historyTimestamp(cb,force,needSource){
        var previousUrl=historyPlayerUrl;
        if(force){historyStamp=0;historySource='';}
        if(!force&&historyStamp&&(!needSource||historySource||!StreamDecipher.hasCache||StreamDecipher.hasCache(historyPlayerUrl))){cb(null,historyStamp);return;}
        var headers={'User-Agent':config.history.userAgent};
        if(!force&&StreamDecipher.cachedMeta){
            var pinned=StreamDecipher.cachedMeta();
            if(pinned){
                historyStamp=pinned.timestamp;historySource='';historyPlayerUrl=pinned.key;
                if(root.DebugLog)DebugLog.record('metadata',{state:'player-cache-hit',cacheHit:true});
                cb(null,historyStamp);return;
            }
        }
        if(!force&&needSource&&historyPlayerUrl&&historyStamp&&!historySource){
            fetchPlayerScript(historyPlayerUrl,headers,false,cb);return;
        }
        NativeNet.request('https://www.youtube.com/tv',{headers:headers},function(error,body){
            if(error){cb(error);return;}
            var match=/"player_url":"([^"]+)"/.exec(body),url;
            try{url=match?JSON.parse('"'+match[1]+'"'):'';}catch(e){url='';}
            if(url.charAt(0)==='/')url='https://www.youtube.com'+url;
            if(!/^https:\/\/www\.youtube\.com\/s\/player\//.test(url)){cb('Не найдены параметры истории');return;}
            var decipherStamp=!force&&StreamDecipher.timestamp?StreamDecipher.timestamp(url):0;
            if(decipherStamp){historyStamp=decipherStamp;historySource='';historyPlayerUrl=url;cb(null,historyStamp);return;}
            var savedStamp=!force&&!needSource?storedStamp(url):0;
            if(savedStamp){historyStamp=savedStamp;historySource='';historyPlayerUrl=url;cb(null,historyStamp);return;}
            fetchPlayerScript(url,headers,!!(previousUrl&&previousUrl!==url),cb);
        });
    }
    function json(url, options, cb) {
        NativeNet.request(url, options, function (error, body, status) {
            if (error) { cb(error, null, status); return; }
            try { body = JSON.parse(body); } catch (e) { cb('Неверный ответ сервера'); return; }
            cb(null, body, status);
        });
    }
    function post(role, endpoint, data, cb) {
        if (!config || !config[role]) { cb('Клиент ещё загружается'); return; }
        var c = config[role], client = {}, k, session = role === 'browse'||role==='history' ? '' : visitor;
        for (k in c.context) if (c.context.hasOwnProperty(k)) client[k] = c.context[k];
        client.clientName = c.clientName; client.clientVersion = c.clientVersion;
        client.hl = root.I18n?I18n.language:'ru'; client.gl = 'US'; if(session) client.visitorData = session;
        data.context = {client:client};
        var headers = {'Content-Type':'application/json', 'User-Agent':c.userAgent,
                'X-YouTube-Client-Name':String(c.clientNameId), 'X-YouTube-Client-Version':c.clientVersion,
                Origin:'https://www.youtube.com'};
        if(session)headers['X-Goog-Visitor-Id']=session;
        function send(){json('https://www.youtube.com/youtubei/v1/'+endpoint+'?prettyPrint=false',{method:'POST',body:JSON.stringify(data),headers:headers},cb);}
        if(role==='browse'||role==='history')Auth.token(function(error,token){if(error){cb(error);return;}headers.Authorization='Bearer '+token;send();});
        else send();
    }
    function text(value) { return typeof value==='string' ? value : value ? value.simpleText || value.content || (value.runs || []).map(function (r) { return r.text; }).join('') : ''; }
    function qualityLevel(format){return parseInt(format.qualityLabel,10)||format.height;}
    function codec(format){return /avc1/.test(format.mimeType)?'h264':/vp09|vp9/.test(format.mimeType) && !/vp09\.(?!00)|vp9\.[1-3]/.test(format.mimeType)?'vp9':'';}
    function qualityLabel(format){return format.qualityLabel||format.height+'p'+((format.fps||0)>30?format.fps:'');}
    function audioId(format){return format&&format.audioTrack&&format.audioTrack.id?String(format.audioTrack.id):'';}
    function audioLang(format){var id=audioId(format);return id?id.split('.')[0].toLowerCase():'';}
    function audioBase(lang){return (lang||'').toLowerCase().split(/[-_]/)[0];}
    function isOriginalAudio(format){return /\.4$/.test(audioId(format));}
    function isDescriptiveAudio(format){return /\.2$/.test(audioId(format));}
    function isAutoDubbedAudio(format){return !!(format&&format.audioTrack&&format.audioTrack.isAutoDubbed)||/\.10$/.test(audioId(format));}
    function isAudioFormat(format,live,excluded){
        if(!format||!format.url||(!live&&!Number(format.contentLength)))return false;
        if(excluded&&excluded[format.itag])return false;
        if(format.drmTrackType||format.drmFamilies&&format.drmFamilies.length)return false;
        return /audio\/mp4.*mp4a/.test(format.mimeType||'')&&(!format.audioChannels||format.audioChannels<=2);
    }
    function audioTargetLang(settings){
        var pref=settings&&settings.audioTrack||root.playerSettings&&root.playerSettings.audioTrack||'auto';
        if(pref==='original')return '';
        if(pref!=='auto')return String(pref).toLowerCase();
        return String((settings&&settings.language)||(root.playerSettings&&root.playerSettings.language)||(root.I18n&&root.I18n.language)||'').toLowerCase();
    }
    function audioScore(format,settings){
        var id=audioId(format),lang=audioLang(format),pref=settings&&settings.audioTrack||root.playerSettings&&root.playerSettings.audioTrack||'auto';
        var targetId=settings&&settings.audioTrackId||'';
        var orig=isOriginalAudio(format),def=!!(format&&format.audioTrack&&format.audioTrack.audioIsDefault),desc=isDescriptiveAudio(format),autoDub=isAutoDubbedAudio(format);
        if(targetId&&id===targetId)return 1000;
        if(pref==='original')return (orig?300:0)+(def?150:0)+(desc?0:50);
        var target=audioTargetLang(settings);
        if(target&&lang&&!desc){
            if(lang===target)return 700+(orig?40:0)+(def?20:0)+(autoDub?0:10);
            if(audioBase(lang)===audioBase(target))return 600+(orig?40:0)+(def?20:0)+(autoDub?0:10);
        }
        return (orig?300:0)+(def?150:0)+(desc?0:50);
    }
    function collect(value, out, seen, subscriptions) {
        var i, k, v, item, meta, header, command, parts;
        if (!value || typeof value !== 'object') return;
        if(subscriptions && value.shelfRenderer && (value.shelfRenderer.headerRenderer || value.shelfRenderer.tvhtml5ShelfRendererType==='TVHTML5_SHELF_RENDERER_TYPE_SHORTS'))return;
        if (value.videoRenderer) {
            v = value.videoRenderer;
            if (/^[a-zA-Z0-9_-]{11}$/.test(v.videoId) && !seen[v.videoId]) {
                seen[v.videoId] = true;
                var ownerRuns=(v.ownerText&&v.ownerText.runs)||(v.shortBylineText&&v.shortBylineText.runs)||[];
                var chId=(ownerRuns[0]&&ownerRuns[0].navigationEndpoint&&ownerRuns[0].navigationEndpoint.browseEndpoint&&ownerRuns[0].navigationEndpoint.browseEndpoint.browseId)||'';
                if(!chId){var chNav=find(v.channelThumbnailSupportedRenderers,'browseEndpoint');if(chNav)chId=chNav.browseId||'';}
                item = {id:v.videoId, title:text(v.title), channel:text(v.ownerText || v.shortBylineText), channelId:/^UC[\w-]{22}$/.test(chId)?chId:'', duration:text(v.lengthText),date:text(v.publishedTimeText)};
                out.push(item);
            }
            return;
        }
        if(value.compactVideoRenderer || value.playlistVideoRenderer || value.gridVideoRenderer){collect({videoRenderer:value.compactVideoRenderer||value.playlistVideoRenderer||value.gridVideoRenderer},out,seen,subscriptions);return;}
        if(value.tileRenderer){
            v=value.tileRenderer;command=v.onSelectCommand||{};
            if(!command.watchEndpoint || v.contentType==='TILE_CONTENT_TYPE_PLAYLIST')return;
            meta=(v.metadata||{}).tileMetadataRenderer||{};header=(v.header||{}).tileHeaderRenderer||{};
            item={id:command.watchEndpoint.videoId,title:text(meta.title),channel:'',channelId:'',duration:''};parts=[];
            (meta.lines||[]).forEach(function(line){((line.lineRenderer||{}).items||[]).forEach(function(row){var s=text((row.lineItemRenderer||{}).text);if(s && s!=='•' && s!==' • ')parts.push(s);});});
            item.channel=parts[0]||'';
            item.date=parts.filter(function(s){return /назад|сегодня|вчера|\b20\d\d\b|\bago\b/i.test(s);})[0]||'';
            (header.thumbnailOverlays||[]).forEach(function(o){if(o.thumbnailOverlayTimeStatusRenderer)item.duration=text(o.thumbnailOverlayTimeStatusRenderer.text);});
            if(/^[\w-]{11}$/.test(item.id) && item.title && !seen[item.id]){seen[item.id]=true;out.push(item);}return;
        }
        if(value.lockupViewModel){
            v=value.lockupViewModel;if(v.contentType!=='LOCKUP_CONTENT_TYPE_VIDEO')return;
            meta=(v.metadata||{}).lockupMetadataViewModel||{};parts=[];
            (((meta.metadata||{}).contentMetadataViewModel||{}).metadataRows||[]).forEach(function(row){(row.metadataParts||[]).forEach(function(p){parts.push(text(p.text));});});
            var lBrowse=find(meta,'browseEndpoint'),lChId=lBrowse&&lBrowse.browseId||'';
            item={id:v.contentId,title:text(meta.title),channel:parts[0]||'',channelId:/^UC[\w-]{22}$/.test(lChId)?lChId:'',duration:''};
            item.date=parts.filter(function(s){return /назад|сегодня|вчера|\b20\d\d\b|\bago\b/i.test(s);})[0]||'';
            var badge=find(v.contentImage,'thumbnailBadgeViewModel');if(badge)item.duration=text(badge.text);
            if(/^[\w-]{11}$/.test(item.id) && item.title && !seen[item.id]){seen[item.id]=true;out.push(item);}return;
        }
        if(value.channelRenderer){
            v=value.channelRenderer;var cid=v.channelId||'',thumbs=v.thumbnail&&v.thumbnail.thumbnails,av=thumbs&&thumbs.length?thumbs[thumbs.length-1].url:'';
            if(av.indexOf('//')===0)av='https:'+av;
            if(/^UC[\w-]{22}$/.test(cid) && text(v.title) && !seen[cid]){
                seen[cid]=true;out.push({id:cid,title:text(v.title),channel:text(v.videoCountText)||text(v.subscriberCountText),duration:'',date:'',avatar:av,isChannel:true});
            }
            return;
        }
        if (Object.prototype.toString.call(value) === '[object Array]') {
            for (i = 0; i < value.length; i++) collect(value[i], out, seen,subscriptions);
        } else for (k in value) if (value.hasOwnProperty(k) && k !== 'adSlotRenderer' && k !== 'promotedSparklesWebRenderer' && k !== 'reelShelfRenderer' && k !== 'shortsLockupViewModel') collect(value[k], out, seen,subscriptions);
    }
    function find(value,key,subscriptions){
        if(!value || typeof value!=='object')return null;
        if(subscriptions && value.shelfRenderer && (value.shelfRenderer.headerRenderer || value.shelfRenderer.tvhtml5ShelfRendererType==='TVHTML5_SHELF_RENDERER_TYPE_SHORTS'))return null;
        if(value[key])return value[key];
        for(var k in value)if(value.hasOwnProperty(k)){var result=find(value[k],key,subscriptions);if(result)return result;}
        return null;
    }
    function nextToken(value,skipShelves){
        if(!value||typeof value!=='object'||skipShelves&&value.shelfRenderer)return '';
        var next=value.nextContinuationData||value.continuationCommand;if(next)return next.continuation||next.token||'';
        for(var key in value)if(value.hasOwnProperty(key)){var token=nextToken(value[key],skipShelves);if(token)return token;}return '';
    }
    function page(data,subscriptions,home){
        // TV subscriptions place a ranked, titled shelf before the chronological
        // untitled rows. Its cards and continuation belong to a different feed.
        var out={items:[],shelves:[],continuation:''};collect(data,out.items,{},subscriptions);
        function shelves(value){
            if(!value || typeof value!=='object')return;
            if(value.shelfRenderer){var shelf=value.shelfRenderer,items=[];if(shelf.tvhtml5ShelfRendererType==='TVHTML5_SHELF_RENDERER_TYPE_SHORTS')return;
                collect(shelf.content,items,{});if(items.length)out.shelves.push({title:text(find(shelf.headerRenderer,'title'))||text(shelf.title),items:items,continuation:nextToken(shelf.content,false)});return;}
            for(var k in value)if(value.hasOwnProperty(k))shelves(value[k]);
        }
        if(!subscriptions)shelves(data);
        if(home)out.continuation=nextToken(data,true);
        else{var next=find(data,'nextContinuationData',subscriptions), command=find(data,'continuationCommand',subscriptions);out.continuation=next && next.continuation || command && command.token || '';}
        return out;
    }
    root.YouTube = {
        init: function (cb) {
            var x = new XMLHttpRequest(); x.open('GET', 'clients.json', true);
            x.onload = function () {
                try { config = JSON.parse(x.responseText); } catch (e) { cb('Не удалось прочитать параметры клиента'); return; }
                NativeNet.request('https://www.youtube.com/', {headers:{'User-Agent':config.search.userAgent, 'Accept-Language':'en-US'}}, function (error, body) {
                    if (error) { cb(error); return; }
                    var match = /"VISITOR_DATA"\s*:\s*"([^"]+)"/.exec(body), version = /"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"/.exec(body);
                    if (!match) { cb('YouTube не вернул параметры сессии'); return; }
                    visitor = match[1]; if (version) config.search.clientVersion = version[1]; ready = true; cb(null);
                });
            };
            x.onerror = function () { cb('Не удалось прочитать параметры клиента'); }; x.send();
        },
        chapters:function(id,cb){post('search','next',{videoId:id},function(error,data){if(error){cb(error);return;}var chapters=[],seen={},date='',relativeDate='',views='',likes='',description='';
            function clean(s){return (s||'').replace(/[\u202f\u00a0]/g,' ').replace(/^\s+|\s+$/g,'');}
            function walk(v){if(!v||typeof v!=='object')return;var item=v.chapterRenderer||v.macroMarkersListItemRenderer;
                if(item){var tap=item.onTap||{},endpoint=tap.innertubeCommand||tap;var time=item.timeRangeStartMillis!==undefined?Number(item.timeRangeStartMillis)/1000:Number((endpoint.watchEndpoint||{}).startTimeSeconds);
                    if(isFinite(time)&&time>=0&&!seen[time]){seen[time]=true;chapters.push({time:time,title:text(item.title)});}}
                if(v.videoPrimaryInfoRenderer){
                    var pr=v.videoPrimaryInfoRenderer;
                    if(!date)date=clean(text(pr.dateText));
                    if(!relativeDate)relativeDate=clean(text(pr.relativeDateText));
                    if(!views&&pr.viewCount){var vc=pr.viewCount.videoViewCountRenderer;views=clean(text(vc?vc.viewCount:pr.viewCount));}
                    if(!likes&&pr.videoActions){
                        var seg=find(pr.videoActions,'segmentedLikeDislikeButtonViewModel');
                        var lb=seg&&find(seg.likeButtonViewModel,'buttonViewModel');
                        if(lb&&lb.title&&!/^(Нравится|Like)$/i.test(clean(lb.title)))likes=clean(lb.title);
                    }
                }
                if(!description&&v.videoSecondaryInfoRenderer){
                    var sec=v.videoSecondaryInfoRenderer;
                    description=(sec.attributedDescription&&sec.attributedDescription.content)||text(sec.description)||'';
                }
                if(!date && v.videoDescriptionHeaderRenderer)date=clean(text(v.videoDescriptionHeaderRenderer.publishDate));
                for(var key in v)if(v.hasOwnProperty(key))walk(v[key]);}
            walk(data);chapters.sort(function(a,b){return a.time-b.time;});
            var related=[],relSeen={};relSeen[id]=true;collect(data.contents,related,relSeen);
            cb(null,chapters,{date:date,relativeDate:relativeDate,views:views,likes:likes,description:description,related:related.filter(function(r){return !r.isChannel;}).slice(0,15)});
        });},
        search: function (query, cb) {
            if (!ready) { cb('Клиент ещё загружается'); return; }
            post('search', 'search', {query:query}, function (error, data) {
                if (error) { cb(error); return; } var out = []; collect(data, out, {}); cb(null, out.slice(0, 24));
            });
        },
        searchPage: function (query, continuation, cb, params) {
            if (!ready) { cb('Клиент ещё загружается'); return; }
            var body = continuation ? {continuation:continuation} : {query:query};
            if (!continuation && params) body.params = params;
            post('search', 'search', body, function (error, data) {
                if (error) { cb(error); return; } var out = []; collect(data, out, {}); cb(null, {items:out, continuation:nextToken(data, false)});
            });
        },
        feed: function (id, continuation, cb) {
            if(!ready){cb('Клиент ещё загружается');return;}
            if(!Auth.signedIn()){cb('Войдите в аккаунт, чтобы открыть этот раздел');return;}
            var body=continuation ? {continuation:continuation} : {browseId:id};
            post('browse','browse',body,function(error,data){if(error){cb(error);return;}cb(null,page(data,id==='FEsubscriptions',id==='FEwhat_to_watch'));});
        },
        channel: function (id, continuation, cb) {
            if (!/^UC[\w-]{22}$/.test(id)) { cb('Канал недоступен'); return; }
            function received(error,data,followed){
                if(error){cb(error);return;}
                var items=[];
                var tabs=find(data,'tabs')||[],videos=tabs.map(function(tab){return tab.tabRenderer;}).filter(function(tab){
                    var endpoint=tab&&tab.endpoint||{},web=(endpoint.commandMetadata||{}).webCommandMetadata||{};
                    return /\/videos(?:[?#]|$)/.test(web.url||'')||/^EgZ2aWRlb3/.test((endpoint.browseEndpoint||{}).params||'');
                })[0];
                if(!continuation&&videos&&!videos.selected&&!followed){
                    var endpoint=videos.endpoint.browseEndpoint;
                    if(endpoint&&endpoint.browseId===id&&endpoint.params){post('search','browse',{browseId:id,params:endpoint.params},function(e,result){received(e,result,true);});return;}
                }
                if(!continuation&&(!videos||!videos.selected)){cb('Канал недоступен');return;}
                var list=continuation?data:videos.content;
                collect(list,items,{});
                var grid=find(list,'richGridRenderer')||find(list,'richGridContinuation');
                var rows=grid&&grid.contents||find(list,'continuationItems')||[];
                var more='';
                for(var i=rows.length-1;i>=0&&!more;i--)if(rows[i].continuationItemRenderer)more=nextToken(rows[i].continuationItemRenderer,false);
                if(root.omegaChannelTrace)root.omegaChannelTrace(data,!!continuation,rows.length,!!more);
                cb(null,{items:items,continuation:more||nextToken(find(list,'continuationItemRenderer')||list,false)});
            }
            post('search','browse',continuation?{continuation:continuation}:{browseId:id,params:'EgZ2aWRlb3PyBgQKAjoA'},received);
        },
        subscribedChannels: function (continuation, cb) {
            if(!Auth.signedIn()){cb('Войдите в аккаунт, чтобы открыть этот раздел');return;}
            post('browse','browse',continuation?{continuation:continuation}:{browseId:'FEchannels'},function(error,data){
                if(error){cb(error);return;}
                var items=[],seen={};
                function walk(value){
                    if(!value||typeof value!=='object')return;
                    var renderer=value.channelRenderer||value.gridChannelRenderer||value.tileRenderer||value.lockupViewModel;
                    if(renderer){
                        var endpoint=find(renderer,'browseEndpoint'),id=renderer.channelId||renderer.contentId||(endpoint&&endpoint.browseId);
                        var title=text(renderer.title)||text(find(renderer,'title'));
                        if(/^UC[\w-]{22}$/.test(id||'')&&title&&!seen[id]){
                            var images=find(renderer,'thumbnails')||find(renderer,'sources')||[],avatar='',width=0;
                            images.forEach(function(img){
                                var url=String(img.url||'').replace(/^\/\//,'https://');
                                if(/^https:\/\/yt3\.(?:ggpht\.com|googleusercontent\.com)\//.test(url)&&(!avatar||(img.width||0)>=width)){
                                    avatar=url;width=img.width||0;
                                }
                            });
                            seen[id]=true;items.push({id:id,title:title,isChannel:true,avatar:avatar});
                        }
                        return;
                    }
                    for(var k in value)if(value.hasOwnProperty(k))walk(value[k]);
                }
                walk(data);cb(null,{items:items,continuation:nextToken(data,false)});
            });
        },
        account: function (cb) {
            post('browse','account/accounts_list',{},function(error,data){
                if(error){cb(error);return;}
                var entries=[];
                function walk(value){if(!value || typeof value!=='object')return;for(var key in value)if(value.hasOwnProperty(key)){if(key==='accountItem'||key==='accountItemRenderer')entries.push(value[key]);else walk(value[key]);}}
                walk(data);var item=entries[0];entries.forEach(function(entry){if(entry.isSelected)item=entry;});
                if(!item){cb('Профиль пока недоступен');return;}cb(null,{name:text(item.accountName),handle:text(item.channelHandle)});
            });
        },
        resetPlayerCache:function(){
            historyStamp=0;historySource='';historyPlayerUrl='';
            try{if(typeof localStorage!=='undefined')localStorage.removeItem('omega-player-stamp');}catch(e){}
            if(root.StreamDecipher&&StreamDecipher.invalidate)StreamDecipher.invalidate();
        },
        player: function (id, cb, isCurrent,onProgress,preferAccount,qualitySettings) {
            if (!ready) { cb('Клиент ещё загружается'); return; }
            var cpn=(Math.random().toString(36).slice(2)+Math.random().toString(36).slice(2)).slice(0,16), meta = {}, usedStamp = 0, retriedPinned = false;
            function progress(state,reason,silentUi){if(isCurrent&&!isCurrent())return;if(root.DebugLog)DebugLog.record('metadata',reason?{state:state,reason:reason}:{state:state});if(onProgress&&!silentUi)onProgress(state,reason);}
            progress('request');
            function postHistoryPlayer(stamp,fromPinned){
                usedStamp=stamp;
                post('history','player',{videoId:id,cpn:cpn,contentCheckOk:true,racyCheckOk:true,playbackContext:{contentPlaybackContext:{html5Preference:'HTML5_PREF_WANTS',signatureTimestamp:stamp}}},function(error,data){response(error,data,'history',fromPinned);});
            }
            function signedFallback(reason,forceRefresh){
                progress('account',reason);
                var hadPinned=!forceRefresh&&!!(StreamDecipher.cachedMeta&&StreamDecipher.cachedMeta());
                historyTimestamp(function(error,stamp){
                    if(isCurrent && !isCurrent())return;
                    if(error){cb(error);return;}
                    postHistoryPlayer(stamp,hadPinned);
                },!!forceRefresh,true);
            }
            function response(error,data,role,fromPinned){
                if(isCurrent && !isCurrent())return;
                if (error) {
                    if (role === 'player' && preferAccount && Auth.signedIn()) { signedFallback('public-error'); return; }
                    if (role === 'history' && fromPinned && !retriedPinned) { retriedPinned=true; if(StreamDecipher.invalidate)StreamDecipher.invalidate(); signedFallback('pinned-error',true); return; }
                    cb(error); return;
                }
                var details = data.videoDetails || {}, micro = (data.microformat || {}).playerMicroformatRenderer || {};
                var title = details.title || text(micro.title);
                var author = details.author || micro.ownerChannelName || '';
                var published = micro.publishDate || micro.uploadDate || '';
                if (title && !meta.title) meta.title = title;
                if (author && !meta.author) meta.author = author;
                if (published && !meta.published) meta.published = published;
                if (details.channelId && !meta.channelId) meta.channelId = details.channelId;
                if (Number(details.lengthSeconds) && !meta.duration) meta.duration = Number(details.lengthSeconds);
                if (details.isLive === true) meta.isLive = true;
                if (details.isLiveContent === true) meta.isLiveContent = true;
                if(role==='player'&&preferAccount&&Auth.signedIn()){signedFallback('prefer-account');return;}
                if (!data.playabilityStatus || data.playabilityStatus.status !== 'OK') {
                    if(role==='player' && Auth.signedIn()){signedFallback('unplayable');return;}
                    if(role==='history' && fromPinned && !retriedPinned){retriedPinned=true;if(StreamDecipher.invalidate)StreamDecipher.invalidate();signedFallback('pinned-unplayable',true);return;}
                    cb(data.playabilityStatus && data.playabilityStatus.reason || 'Видео недоступно');return;
                }
                var formats = (data.streamingData || {}).adaptiveFormats || [];
                var lengthSec = Number(details.lengthSeconds) || meta.duration || 0;
                var isLive = details.isLive===true || meta.isLive===true || ((details.isLiveContent===true || meta.isLiveContent===true) && !lengthSec && !formats.some(function(f){return Number(f.contentLength)>0;}));
                var checkSettings = qualitySettings && qualitySettings.height ? qualitySettings : {codec:root.playerSettings&&root.playerSettings.codec||'h264',height:root.playerSettings&&root.playerSettings.height||1080};
                if(role==='player' && Auth.signedIn() && !root.YouTube.select({isLive:isLive,formats:formats},checkSettings)){signedFallback('no-formats');return;}
                function done(error){if(error){cb(error);return;}cb(null, {id:id,cpn:cpn, title:title || meta.title || id, author:author || meta.author || '', published:published || meta.published || '', accountPlayer:role==='history', channelId:details.channelId || meta.channelId, tracking:data.playbackTracking, captions:((data.captions||{}).playerCaptionsTracklistRenderer||{}).captionTracks||[], duration:lengthSec, isLive:isLive,isLiveContent:details.isLiveContent===true || meta.isLiveContent===true,hasHls:!!(data.streamingData||{}).hlsManifestUrl,hasDash:!!(data.streamingData||{}).dashManifestUrl,hlsUrl:(data.streamingData||{}).hlsManifestUrl||'',formats:formats, userAgent:config[role].userAgent});}
                if(role==='history' && formats.some(function(f){return /[?&]n=/.test(f.url||'') || (!f.url && !!(f.signatureCipher||f.cipher));})){
                    var isWarm=!!(StreamDecipher.isWarm&&StreamDecipher.isWarm(historyPlayerUrl));
                    var hasDisk=!!(StreamDecipher.hasCache&&StreamDecipher.hasCache(historyPlayerUrl));
                    progress('prepare',isWarm?'warm':hasDisk?'cached':'cold',isWarm);
                    StreamDecipher.fix(formats,historySource,historyPlayerUrl,function(error){
                    if(error&&!historySource){
                        var prevUrl=historyPlayerUrl,prevStamp=usedStamp||historyStamp;
                        progress('account','cache-rebuild');
                        historyTimestamp(function(loadError,newStamp){
                            if(isCurrent&&!isCurrent())return;
                            if(loadError){done(loadError);return;}
                            if(prevUrl&&historyPlayerUrl&&historyPlayerUrl!==prevUrl&&prevStamp&&newStamp&&newStamp!==prevStamp){
                                postHistoryPlayer(newStamp,false);return;
                            }
                            progress('prepare','cold');
                            StreamDecipher.fix(formats,historySource,historyPlayerUrl,function(fixError){if(!fixError)historySource='';done(fixError);},historyStamp);
                        },true,true);
                    }
                    else{if(!error)historySource='';done(error);}
                },historyStamp);return;}
                done(null);
            }
            post('player', 'player', {videoId:id,cpn:cpn, contentCheckOk:true, racyCheckOk:true},function(error,data){response(error,data,'player',false);});
        },
        historyInfo:function(info,cb){historyTimestamp(function(error,stamp){if(error){cb(error);return;}post('history','player',{videoId:info.id,cpn:info.cpn,contentCheckOk:true,racyCheckOk:true,playbackContext:{contentPlaybackContext:{html5Preference:'HTML5_PREF_WANTS',signatureTimestamp:stamp}}},function(error,data){if(error){cb(error);return;}var tracking=data.playbackTracking;if(!tracking || !tracking.videostatsPlaybackUrl || !tracking.videostatsWatchtimeUrl){cb('YouTube не вернул данные истории аккаунта');return;}cb(null,tracking,{status:(data.playabilityStatus||{}).status,direct:((data.streamingData||{}).adaptiveFormats||[]).filter(function(f){return !!f.url;}).length});});});},
        historyPing:function(url,params,cb){
            if(!/^https:\/\/(www\.|s\.)?youtube\.com\/api\/stats\/(playback|watchtime)\?/.test(url||'')){cb('Нет адреса истории');return;}
            url=url.replace(/^https:\/\/(?:s\.)?youtube\.com\//,'https://www.youtube.com/');
            params.ver=2;
            var parts=url.split('?'),query=parts[1].split('&').filter(function(part){return !params.hasOwnProperty(part.split('=')[0]);});
            for(var key in params)if(params.hasOwnProperty(key))query.push(encodeURIComponent(key)+'='+encodeURIComponent(params[key]));
            url=parts[0]+'?'+query.join('&');
            Auth.token(function(error,token){if(error){cb(error);return;}NativeNet.request(url,{headers:{Authorization:'Bearer '+token,'User-Agent':config.history.userAgent,Origin:'https://www.youtube.com'}},function(error){cb(error);});});
        },
        next:function(id,cb){post(Auth.signedIn()?'browse':'search','next',{videoId:id},function(error,data){
            if(error){cb(error);return;}
            var automatic=find(data,'autoplayVideo')||find(data,'autoplayUpNextRenderer')||find(data,'nextVideoRenderer'),watch=find(automatic,'watchEndpoint');
            if(watch && /^[\w-]{11}$/.test(watch.videoId) && watch.videoId!==id){cb(null,watch.videoId);return;}
            var items=[];collect(data.contents,items,{});var next=items.filter(function(item){return !item.isChannel && item.id!==id;})[0];
            cb(next?null:'Следующее видео недоступно',next?next.id:null);
        });},
        rating:function(id,cb){
            if(!Auth.signedIn()){cb(null,null);return;}
            post('browse','next',{videoId:id},function(error,data){if(error){cb(error);return;}var rating=null;
                function walk(value){if(!value||typeof value!=='object')return;
                    var button=value.likeButtonRenderer,target=button&&button.target;
                    if(button&&target&&target.videoId===id){var state=button.likeStatus;if(state==='LIKE')rating=true;else if(state==='DISLIKE')rating='dislike';else if(state==='INDIFFERENT')rating=false;}
                    var toggle=value.toggleButtonRenderer,endpoint=toggle&&toggle.defaultServiceEndpoint&&toggle.defaultServiceEndpoint.likeEndpoint;
                    if(endpoint&&endpoint.target&&endpoint.target.videoId===id&&typeof toggle.isToggled==='boolean'){
                        if(endpoint.status==='LIKE')rating=toggle.isToggled?true:(rating===null?false:rating);
                        else if(endpoint.status==='DISLIKE'&&toggle.isToggled)rating='dislike';
                    }
                    for(var key in value)if(value.hasOwnProperty(key))walk(value[key]);
                }walk(data);cb(null,rating);
            });
        },
        interact: function (action, id, cb) {
            if(!Auth.signedIn()){cb('Войдите в аккаунт');return;}
            var subscribe=action==='subscribe'||action==='unsubscribe';
            if(['like','dislike','removelike','subscribe','unsubscribe'].indexOf(action)<0 || !(subscribe ? /^UC[\w-]+$/ : /^[\w-]{11}$/).test(id||'')){cb('Действие недоступно');return;}
            post('browse',(subscribe?'subscription/':'like/')+action,subscribe?{channelIds:[id],params:action==='subscribe'?'EgIIAhgA':'CgIIAhgA'}:{target:{videoId:id}},function(error,data){cb(error || (data && data.error ? 'Сервер отклонил действие' : null));});
        },
        watchLater: function (id, remove, cb) {
            if(!Auth.signedIn()){cb('Войдите в аккаунт');return;}
            if(!/^[\w-]{11}$/.test(id||'')){cb('Действие недоступно');return;}
            var act=remove?{action:'ACTION_REMOVE_VIDEO_BY_VIDEO_ID',removedVideoId:id}:{action:'ACTION_ADD_VIDEO',addedVideoId:id};
            post('browse','browse/edit_playlist',{playlistId:'WL',actions:[act]},function(error,data){cb(error||(data&&(data.error||(data.status&&data.status!=='STATUS_SUCCEEDED'))?'Сервер отклонил действие':null));});
        },
        select: function (info, settings, excluded) {
            var video = [], audio = [], i, f, kind, live = !!info.isLive;
            for (i = 0; i < info.formats.length; i++) {
                f = info.formats[i];
                if (!f.url || (!live && !Number(f.contentLength))) continue;
                if (excluded && excluded[f.itag]) continue;
                if(f.drmTrackType || f.drmFamilies && f.drmFamilies.length)continue;
                if (isAudioFormat(f, live, excluded)) audio.push(f);
                kind = codec(f);
                if (kind && (!live || kind === 'h264') && qualityLevel(f) <= settings.height) video.push(f);
            }
            video.sort(function (a,b) { return qualityLevel(b)-qualityLevel(a) || Number(codec(b)===settings.codec)-Number(codec(a)===settings.codec) || (b.fps || 0)-(a.fps || 0) || b.bitrate-a.bitrate; });
            audio.sort(function (a,b) { return audioScore(b,settings)-audioScore(a,settings) || (b.bitrate||0)-(a.bitrate||0); });
            if (!video.length || !audio.length) return null;
            return [video[0],audio[0]];
        },
        audioTracks: function (info) {
            var live=!!(info&&info.isLive),byId={},list=[],formats=(info&&info.formats)||[],i,f,id,label,entry;
            for(i=0;i<formats.length;i++){
                f=formats[i];
                if(!isAudioFormat(f,live,null))continue;
                id=audioId(f);
                if(!id)continue;
                entry=byId[id];
                if(!entry||(f.bitrate||0)>(entry.format.bitrate||0)){
                    label=(f.audioTrack&&f.audioTrack.displayName)||audioLang(f)||id;
                    byId[id]={id:id,label:label,lang:audioLang(f),original:isOriginalAudio(f),isDefault:!!(f.audioTrack&&f.audioTrack.audioIsDefault),format:f};
                }
            }
            for(id in byId)if(byId.hasOwnProperty(id))list.push(byId[id]);
            var prefLang=audioTargetLang(null);
            list.sort(function(a,b){
                var ao=a.original?2:a.isDefault?1:0,bo=b.original?2:b.isDefault?1:0;
                if(ao!==bo)return bo-ao;
                var ap=prefLang&&!isDescriptiveAudio(a.format)&&(a.lang===prefLang?2:audioBase(a.lang)===audioBase(prefLang)?1:0)||0;
                var bp=prefLang&&!isDescriptiveAudio(b.format)&&(b.lang===prefLang?2:audioBase(b.lang)===audioBase(prefLang)?1:0)||0;
                if(ap!==bp)return bp-ap;
                if(ap>0){var aa=isAutoDubbedAudio(a.format)?0:1,ba=isAutoDubbedAudio(b.format)?0:1;if(aa!==ba)return ba-aa;}
                return a.label.localeCompare(b.label);
            });
            return list;
        },
        codec:codec,
        cdnCode:function(host){
            if(!host||typeof host!=='string'||host.length>4096)return '';
            var alpha='1023456789abcdefghijklmnopqrstuvwxyz';
            function dec(s){
                var out='',i,idx,v;
                for(i=0;i<s.length;i++){
                    idx=alpha.indexOf(s.charAt(i));if(idx<0)return '';
                    v=(5-idx%7)*5+Math.floor(idx/7)+10;
                    if(v<0||v>=alpha.length)return '';
                    out+=alpha.charAt(v);
                }
                return out;
            }
            function digs(s){
                if(!s)return false;
                for(var i=0;i<s.length;i++){
                    var idx=alpha.indexOf(s.charAt(i));
                    if(idx<0)return false;
                    var d=Math.floor(idx/7)+(idx%7)-1;
                    if(d<0||d>9)return false;
                }
                return true;
            }
            var name=host.toLowerCase().replace(/^https?:\/\//,'').split('/')[0].replace(/\.$/,'');
            if(name.length>=256||name.slice(-16)!=='.googlevideo.com')return '';
            name=name.slice(0,-16);
            var p=name.indexOf('---sn-'),skip=6;
            if(p<0){p=name.indexOf('.sn-');skip=4;}
            if(p<0||!/^rr?\d+$/.test(name.slice(0,p)))return '';
            var tok=name.slice(p+skip);
            if(tok.length===8&&/^[a-z0-9]+$/.test(tok)&&'nmu'.indexOf(tok.charAt(5))>=0&&digs(tok.slice(3,5))&&digs(tok.slice(6)))
                return dec(tok.slice(0,3)).toUpperCase();
            var dash=tok.indexOf('-');if(dash<=0)return '';
            var head=tok.slice(0,dash),tail=tok.slice(dash+1);
            if(!/^[a-z0-9]+$/.test(head)||!/^[a-z0-9]+$/.test(tail))return '';
            if(tail.length>=4&&digs(tail.slice(3)))return dec(tail.slice(0,3)).toUpperCase();
            if(head.length===6&&tail.length===2){
                var site=dec(head),grp=dec(tail);
                if(/^[a-z]{6}$/.test(site)&&/^[a-z]{2}$/.test(grp)&&/^(lc|nc|tz|pn)/.test(site))return site.slice(2,5).toUpperCase();
            }
            return '';
        },
        cdnTag:function(track){
            if(!track)return '';
            var cur=root.YouTube.cdnCode(track.host),base=root.YouTube.cdnCode(track.baseHost);
            if(base&&cur&&base!==cur)return base+'→'+cur;
            return cur||base||'';
        },
        fallbackHostUrl:function(url){
            var m=/^https:\/\/(rr\d+---)([a-z0-9-]+)(\.googlevideo\.com\/.+)$/i.exec(url||'');
            if(!m)return '';
            var mn=/[?&]mn=([^&]+)/.exec(url),nodes,alt='',i;
            if(!mn)return '';
            try{nodes=decodeURIComponent(mn[1]).split(',');}catch(e){return '';}
            for(i=0;i<nodes.length;i++)if(/^[a-z0-9-]+$/i.test(nodes[i])&&nodes[i]!==m[2]){alt=nodes[i];break;}
            if(!alt)return '';
            var fvip=/[?&]fvip=(\d+)/.exec(url),prefix=fvip?'rr'+fvip[1]+'---':m[1];
            var next='https://'+prefix+alt+m[3];
            if(/[?&]fallback_count=\d+/.test(next))next=next.replace(/([?&]fallback_count=)(\d+)/,function(_,k,n){return k+(Number(n)+1);});
            else next+=(next.indexOf('?')<0?'?':'&')+'fallback_count=1';
            return next;
        },
        qualityLabel:qualityLabel,
        qualities:function(info,preferred,audioTrackId){
            var levels=[],live=!!info.isLive,order=live?['h264']:preferred==='vp9'?['vp9','h264']:['h264','vp9'];
            info.formats.forEach(function(f){var level=qualityLevel(f),kind=codec(f);if(f.height && f.url && (live || Number(f.contentLength)) && kind && (!live || kind==='h264') && levels.indexOf(level)<0)levels.push(level);});
            return levels.sort(function(a,b){return b-a;}).map(function(level){for(var i=0;i<order.length;i++){var opt={codec:order[i],height:level};if(audioTrackId)opt.audioTrackId=audioTrackId;var pair=root.YouTube.select(info,opt);if(pair && qualityLevel(pair[0])===level)return pair;}return null;}).filter(function(pair){return !!pair;});
        }
    };
}(this));
