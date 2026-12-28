(function(root){
    'use strict';
    function el(id){return document.getElementById(id);}
    var sections=[
        {id:'search',title:'Поиск',icon:'search'}, {id:'home',title:'Главная',icon:'home',feed:'FEwhat_to_watch'},
        {id:'subscriptions',title:'Подписки',icon:'subscriptions',feed:'FEsubscriptions'},
        {id:'library',title:'Библиотека',icon:'view_list',feed:'FElibrary'},
        {id:'history',title:'История',icon:'history',feed:'FEhistory'},
        {id:'later',title:'Смотреть позже',icon:'repeat',feed:'VLWL'},
        {id:'likes',title:'Понравившиеся',icon:'thumb_up',feed:'VLLL'},
        {id:'music',title:'Музыка',icon:'music',query:'музыка'},
        {id:'gaming',title:'Видеоигры',icon:'gaming',query:'видеоигры'},
        {id:'account',title:'Аккаунт',icon:'person'}, {id:'settings',title:'Настройки',icon:'settings'}
    ];
    var active='home',selected=1,railFocus=false,ready=false,serial=0,lastFocus=null,continuation='',busy=false,autoFailed=false,deferredItems=[],searchQuery='',searchFilter='',emptyRetry=false;
    var thumbTimer=null,holdTimer=null,holdTarget=null,suppressClick=false,menuAwaitKeyup=false,cardMenuCard=null,authDirty=false,connectRetry=null;
    var DIRECT_IMG_TIMEOUT=3000,MAX_NATIVE_IMAGES=3,nativeImageHosts={},nativeImageQueue=[],nativeImageActive=0,lastImageTls='';
    var channelSection=null, channelBack=null;
    var profileSerial=0;
    var searchFilters=[{label:'Все',params:''},{label:'За сегодня',params:'EgIIAg=='},{label:'За неделю',params:'EgIIAw=='},{label:'За месяц',params:'EgIIBA=='},{label:'По дате',params:'CAI='},{label:'Длинные',params:'EgIYAg=='},{label:'Эфиры',params:'EgJAAQ=='},{label:'Каналы',params:'EgIQAg=='}];
    function profile(){
        var request=++profileSerial;el('profile-label').textContent=root.I18n?I18n.text(Auth.signedIn()?'Ваш аккаунт':'Аккаунт'):Auth.signedIn()?'Ваш аккаунт':'Аккаунт';
        if(!Auth.signedIn())return;
        YouTube.account(function(error,value){if(request!==profileSerial || !Auth.signedIn())return;if(!error){if(Auth.profile)Auth.profile(value);el('profile-label').textContent=value.name||value.handle||(root.I18n?I18n.text('Ваш аккаунт'):'Ваш аккаунт');}});
    }
    function imageHost(url){var m=/^https:\/\/([^\/:?#]+)/i.exec(url||'');return m?m[1].toLowerCase():'';}
    function imageUrlApi(){if(root.URL&&typeof root.URL.createObjectURL==='function')return root.URL;if(root.webkitURL&&typeof root.webkitURL.createObjectURL==='function')return root.webkitURL;return null;}
    function canUseNativeImages(){return !!(root.NativeNet&&typeof root.NativeNet.request==='function'&&root.Blob&&imageUrlApi());}
    function syncImageTls(){var tlsMode=root.playerSettings&&root.playerSettings.tls||'auto',quicMode=root.playerSettings&&root.playerSettings.quic||'off',mode=tlsMode+'|'+quicMode;if(lastImageTls&&lastImageTls!==mode)nativeImageHosts={};lastImageTls=mode;return tlsMode;}
    function preferNativeImage(host){if(!host||!canUseNativeImages())return false;return !!nativeImageHosts[host]||syncImageTls()==='1.3';}
    function clearImageTimer(image){if(image._imgTimer){clearTimeout(image._imgTimer);image._imgTimer=null;}}
    function revokeImageBlob(image){var u=imageUrlApi();if(image._imgBlob&&u&&typeof u.revokeObjectURL==='function')try{u.revokeObjectURL(image._imgBlob);}catch(e){}image._imgBlob='';}
    function removeQueuedImage(image){for(var i=nativeImageQueue.length-1;i>=0;i--)if(nativeImageQueue[i].image===image)nativeImageQueue.splice(i,1);}
    function releaseImage(image,skipPump){
        image._imgReq=(image._imgReq||0)+1;
        clearImageTimer(image);
        removeQueuedImage(image);
        if(image._imgCancel){var cancel=image._imgCancel;image._imgCancel=null;cancel(skipPump);}
        image.onload=null;image.onerror=null;
        revokeImageBlob(image);
        image._imgState='idle';
        image.removeAttribute('src');
        if(!skipPump)pumpNativeImages();
    }
    function clearImages(){
        nativeImageQueue=[];
        var images=el('results').querySelectorAll('img');
        for(var i=0;i<images.length;i++)releaseImage(images[i],true);
    }
    function failImage(image,permanent){
        clearImageTimer(image);
        image.onload=null;image.onerror=null;
        if(image._fallbackSrc){
            var fallback=image._fallbackSrc;
            if(permanent){image._fallbackSrc='';image.setAttribute('data-src',fallback);}
            image._imgState='done';
            image.src=fallback;
        }else{
            image._imgState='failed';
        }
    }
    function promoteHostToNative(host){
        if(!host||nativeImageHosts[host])return;
        nativeImageHosts[host]=true;
        if(el('home').hidden)return;
        var images=el('results').querySelectorAll('img');
        for(var i=0;i<images.length;i++){
            var img=images[i],src=img.getAttribute('data-src');
            if(img._imgState==='direct'&&imageHost(src)===host)enqueueNativeImage(img,src,host,false);
        }
    }
    function enqueueNativeImage(image,url,host,promoteOnSuccess){
        if(!canUseNativeImages()){failImage(image);return;}
        clearImageTimer(image);
        removeQueuedImage(image);
        if(image._imgCancel){var prev=image._imgCancel;image._imgCancel=null;prev(true);}
        image.onload=null;image.onerror=null;
        revokeImageBlob(image);
        image.removeAttribute('src');
        image._imgReq=(image._imgReq||0)+1;
        image._imgState='queued';
        nativeImageQueue.push({image:image,url:url,host:host,token:image._imgReq,promoteOnSuccess:!!promoteOnSuccess});
        pumpNativeImages();
    }
    function pumpNativeImages(){
        while(nativeImageActive<MAX_NATIVE_IMAGES&&nativeImageQueue.length){
            if(el('home').hidden){nativeImageQueue=[];return;}
            var job=nativeImageQueue.shift();
            if(!job.image||job.image._imgReq!==job.token||!el('results').contains(job.image))continue;
            startNativeImage(job);
        }
    }
    function startNativeImage(job){
        var image=job.image,token=job.token,slotDone=false,activeCancel=null;
        image._imgState='native';
        nativeImageActive++;
        function finishSlot(skipPump){
            if(slotDone)return;
            slotDone=true;
            activeCancel=null;
            image._imgCancel=null;
            if(nativeImageActive>0)nativeImageActive--;
            if(!skipPump)pumpNativeImages();
        }
        image._imgCancel=function(skipPump){
            var c=activeCancel;activeCancel=null;
            if(c){finishSlot(skipPump);c();}
        };
        function fetchUrl(target,redirects){
            var settled=false;
            var cancel=root.NativeNet.request(target,{headers:{},binary:true,quiet:true,timeout:15000},function(error,body,status,headers){
                settled=true;activeCancel=null;
                if(image._imgReq!==token||el('home').hidden||!el('results').contains(image)){finishSlot();return;}
                if(status>=300&&status<400&&redirects<2){
                    var loc=(/^location:\s*([^\r\n]+)/mi.exec(headers||'')||[])[1];
                    if(loc&&/^https:\/\//i.test(loc)){fetchUrl(loc,redirects+1);return;}
                }
                if(error||!body||!body.byteLength){finishSlot();failImage(image,status>=400&&status<500);return;}
                var ct=(/^content-type:\s*([^\r\n;]+)/mi.exec(headers||'')||[])[1]||'image/jpeg';
                if(!/^image\//i.test(ct)){finishSlot();failImage(image,true);return;}
                var blobUrl='';
                try{blobUrl=imageUrlApi().createObjectURL(new root.Blob([new Uint8Array(body)],{type:ct}));}catch(e){}
                finishSlot();
                if(!blobUrl){failImage(image);return;}
                revokeImageBlob(image);
                image._imgBlob=blobUrl;
                image._imgState='done';
                image.onload=function(){image.onload=null;image.onerror=null;};
                image.onerror=function(){image.onload=null;image.onerror=null;revokeImageBlob(image);failImage(image);};
                image.src=blobUrl;
                if(job.promoteOnSuccess)promoteHostToNative(job.host);
            });
            if(!settled&&typeof cancel==='function')activeCancel=cancel;
        }
        fetchUrl(job.url,0);
    }
    function loadImage(image,url){
        var host=imageHost(url);
        if(!host){image._imgState='done';image.src=url;return;}
        if((root.playerSettings && root.playerSettings.quic==='only') || preferNativeImage(host)){
            enqueueNativeImage(image,url,host,false);
            return;
        }
        clearImageTimer(image);
        image._imgReq=(image._imgReq||0)+1;
        var token=image._imgReq;
        image._imgState='direct';
        function fallback(){
            if(image._imgReq!==token||image._imgState!=='direct'||el('home').hidden||!el('results').contains(image))return;
            if(canUseNativeImages())enqueueNativeImage(image,url,host,true);
            else failImage(image);
        }
        image.onload=function(){if(image._imgReq!==token)return;clearImageTimer(image);image.onload=null;image.onerror=null;image._imgState='done';};
        image.onerror=function(){if(image._imgReq!==token)return;fallback();};
        if(canUseNativeImages()){
            image._imgTimer=setTimeout(function(){
                image._imgTimer=null;
                if(image._imgReq!==token||image._imgState!=='direct')return;
                if(image.complete&&image.naturalWidth>0){image.onload=null;image.onerror=null;image._imgState='done';return;}
                fallback();
            },DIRECT_IMG_TIMEOUT);
        }
        image.src=url;
    }
    function thumbnails(){
        if(el('home').hidden)return;
        syncImageTls();
        var images=el('results').querySelectorAll('img'),toLoad=[],toUnload=[];
        for(var i=0;i<images.length;i++){
            var image=images[i],rect=image.getBoundingClientRect(),near=rect.bottom>-400 && rect.top<1480 && rect.right>-200 && rect.left<2320;
            var activeState=image._imgState&&image._imgState!=='idle';
            if(near && !activeState)toLoad.push({image:image,src:image.getAttribute('data-src')});
            else if(!near && activeState)toUnload.push(image);
        }
        toUnload.forEach(function(image){releaseImage(image,true);});
        toLoad.forEach(function(change){if(change.src)loadImage(change.image,change.src);});
        pumpNativeImages();
    }
    function current(){return active==='channel'?channelSection:active==='channels'?{title:'Мои каналы',feed:'FEchannels'}:sections.filter(function(s){return s.id===active;})[0];}
    function status(s){var node=el('status');node.className='';node.textContent=s;}
    function isTopElement(node){
        if(!node)return false;
        var id=node.id;
        if(id==='top-search'||id==='top-account'||id==='settings-button'||id==='my-channels'||id==='query'||id==='search')return true;
        var cats=el('categories'),filters=el('search-filters');
        if((cats&&cats.contains(node))||(filters&&filters.contains(node)))return true;
        if(node.className&&node.className.indexOf('card')>=0){
            var row=node.parentNode,results=el('results');
            if(!row||!results)return false;
            if(row.className==='video-row')return row.parentNode===results.firstChild;
            if(row.className==='video-grid'){var idx=Array.prototype.indexOf.call(row.children,node);return idx>=0&&idx<4;}
        }
        return false;
    }
    function focus(node){
        if(!node)return;
        node.focus();
        var atTop=isTopElement(node);
        if(node.className.indexOf('card')>=0){
            var row=node.parentNode;
            if(row.className==='video-row'){var left=node.offsetLeft-row.offsetLeft;if(left<row.scrollLeft || left+node.offsetWidth>row.scrollLeft+row.clientWidth)row.scrollLeft=Math.max(0,left-40);}
            if(atTop){var content=el('content');if(content)content.scrollTop=0;}
            else if(node.scrollIntoViewIfNeeded)node.scrollIntoViewIfNeeded(false);
            paginate(node);
        }else if(atTop){
            var topContent=el('content');if(topContent)topContent.scrollTop=0;
        }
        thumbnails();
    }
    function rail(value){railFocus=value;el('rail').className=value?'expanded':'';if(value)focus(el('nav-'+sections[selected].id));}
    function cancelHold(){if(holdTimer){clearTimeout(holdTimer);holdTimer=null;}holdTarget=null;}
    function reset(){serial++;busy=false;autoFailed=false;emptyRetry=false;continuation='';deferredItems=[];cancelHold();clearImages();el('results').textContent='';el('more').hidden=true;el('feed-loading').hidden=true;el('empty-login').textContent='Аккаунт';}
    function pagedGrid(){return (active==='search'&&!!searchQuery)||(active!=='home'&&!!current().feed);}
    function closeCardMenu(){
        cancelHold();suppressClick=false;menuAwaitKeyup=false;
        el('card-menu').hidden=true;
        var target=cardMenuCard;cardMenuCard=null;
        if(target&&document.documentElement.contains(target))focus(target);
    }
    function openCardMenu(cardEl){
        var item=cardEl&&cardEl._item;
        if(!item||item.isChannel)return;
        cancelHold();
        cardMenuCard=cardEl;
        var host=el('card-menu');host.textContent='';host.hidden=false;
        function add(label,action){var b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=action;host.appendChild(b);return b;}
        add('Открыть видео',function(){closeCardMenu();lastFocus=cardEl;root.omegaOpen(item.id,item.title,false,false,item.date);});
        if(/^UC[\w-]{22}$/.test(item.channelId||''))add('Перейти на канал',function(){closeCardMenu();root.Shell.channel(item.channelId,item.channel);});
        if(Auth.signedIn()&&YouTube.watchLater){
            var inLater=active==='later';
            add(inLater?'Убрать из «Смотреть позже»':'Добавить в «Смотреть позже»',function(){
                closeCardMenu();
                YouTube.watchLater(item.id,inLater,function(error){
                    if(error){status(error);return;}
                    status(inLater?'Удалено из «Смотреть позже»':'Добавлено в «Смотреть позже»');
                    if(inLater&&cardEl.parentNode){
                        var parent=cardEl.parentNode,idx=Array.prototype.indexOf.call(parent.children,cardEl);
                        var cardImg=cardEl.querySelector&&cardEl.querySelector('img');if(cardImg)releaseImage(cardImg);
                        if(parent.removeChild)parent.removeChild(cardEl);
                        else if(idx>=0)parent.children.splice(idx,1);
                        var remaining=el('results').querySelectorAll('.card');
                        if(remaining.length)focus(remaining[Math.min(idx,remaining.length-1)]);
                        else{el('empty').hidden=false;el('empty-text').textContent='Здесь пока нет видео';focus(el('empty-login'));}
                    }
                });
            });
        }
        add('Закрыть меню',closeCardMenu);
        focus(host.firstChild);
    }
    function panels(){
        el('search-form').hidden=active!=='search';el('settings').hidden=active!=='settings';el('account-panel').hidden=active!=='account';
        if(active!=='search')el('search-suggestions').hidden=true;
        if(active!=='search'&&root.SearchKeyboard)SearchKeyboard.hide();
        el('search-filters').hidden=active!=='search'||!searchQuery;
        el('card-menu').hidden=true;cardMenuCard=null;
        el('categories').hidden=active!=='home'||(root.playerSettings&&playerSettings.recommendations===false);el('results').hidden=active==='account'||active==='settings';el('empty').hidden=true;
        el('my-channels').hidden=active!=='subscriptions'||!Auth.signedIn();
        el('section-title').textContent=current().title;
        sections.forEach(function(s,i){el('nav-'+s.id).className='nav-item'+(s.id===active?' active':'');if(s.id===active)selected=i;});
        el('content').scrollTop=0;
    }
    function card(item){
        var b=document.createElement('button'),image=document.createElement('img'),info=document.createElement('div'),title=document.createElement('strong'),meta=document.createElement('small');
        b.className=item.isChannel?'card channel-card':'card';b.type='button';b._item=item;image.setAttribute('data-src',item.isChannel?(item.avatar||'icons/person.png'):'https://i.ytimg.com/vi/'+item.id+'/mqdefault.jpg');image.alt='';
        if(item.isChannel&&item.avatar)image._fallbackSrc='icons/person.png';
        title.textContent=item.title;meta.textContent=(item.channel||'')+(item.date?' · '+item.date:'')+(item.duration?' · '+item.duration:'');info.className='card-info';info.appendChild(title);info.appendChild(meta);b.appendChild(image);b.appendChild(info);
        b.onclick=function(){if(suppressClick){suppressClick=false;return;}lastFocus=b;if(item.isChannel)root.Shell.channel(item.id,item.title);else root.omegaOpen(item.id,item.title,false,false,item.date);};return b;
    }
    function render(items,append){
        var host=el('results');if(!append){clearImages();host.textContent='';}host.className='video-grid';
        items.forEach(function(item){host.appendChild(card(item));});
        thumbnails();
        el('empty').hidden=host.children.length>0;if(!host.children.length)el('empty-text').textContent='Здесь пока нет видео';
    }
    function renderPage(page,append){
        if(active==='home' && page.shelves && (page.shelves.length||append&&el('results').className==='shelves')){
            var host=el('results');if(!append){clearImages();host.textContent='';}host.className='shelves';
            page.shelves.forEach(function(s){var section=document.createElement('section'),title=document.createElement('h2'),row=document.createElement('div');
                title.textContent=s.title||'Рекомендуем';row.className='video-row';row.nextPage=s.continuation||'';s.items.forEach(function(item){row.appendChild(card(item));});section.appendChild(title);section.appendChild(row);host.appendChild(section);});
            continuation=page.continuation||'';
        }else{var items=deferredItems.concat(page.items);deferredItems=[];continuation=page.continuation||'';
            if(pagedGrid()&&continuation&&items.length%4)deferredItems=items.splice(items.length-items.length%4);
            render(items,append);}
        el('more').hidden=true;el('feed-loading').hidden=true;status('');thumbnails();
    }
    function load(append,automatic,skipped){
        var requestedToken=append?continuation:'';
        if(active==='home' && root.playerSettings && playerSettings.recommendations===false){busy=false;status('Рекомендации отключены на этом устройстве');return;}
        if(!ready){if(connectRetry)connectRetry();return;}
        if(busy)return;var section=current(),request=++serial,previousCount=el('results').querySelectorAll('.card').length;busy=true;if(!automatic)autoFailed=false;el('more').hidden=true;el('feed-loading').hidden=!append;status('Загрузка…');
        if(!append)el('empty').hidden=true;
        function retry(){
            autoFailed=true;
            if(!previousCount && deferredItems.length){
                render(deferredItems,true);deferredItems=[];
                if(!railFocus)focus(el('results').querySelector('.card'));
            }
            if(el('results').querySelector('.card')){
                el('more').textContent='Повторить загрузку';el('more').hidden=false;
            }else{
                emptyRetry=true;el('empty').hidden=false;
                el('empty-text').textContent='Не удалось загрузить видео';
                el('empty-login').textContent='Повторить загрузку';
                if(!railFocus)focus(el('empty-login'));
            }
        }
        function done(error,page){
            if(request!==serial)return;
            busy=false;el('feed-loading').hidden=true;
            if(error){
                status(error);
                if(append){retry();return;}
                el('empty').hidden=false;emptyRetry=Auth.signedIn()||active==='search';
                el('empty-text').textContent=emptyRetry?'Не удалось загрузить видео':'Войдите, чтобы видеть рекомендации и видео ваших подписок';
                el('empty-login').textContent=emptyRetry?'Повторить загрузку':'Аккаунт';
                if(!railFocus)focus(el('empty-login'));
                return;
            }
            emptyRetry=false;el('empty-login').textContent='Аккаунт';renderPage(page,append);
            var cards=el('results').querySelectorAll('.card');
            if(pagedGrid() && continuation && cards.length===previousCount){
                if(continuation!==requestedToken && (skipped||0)<3){
                    load(true,automatic,(skipped||0)+1);return;
                }
                if(deferredItems.length){
                    render(deferredItems,true);deferredItems=[];
                    cards=el('results').querySelectorAll('.card');
                }
                retry();
                if(!cards.length)return;
            }
            if(!railFocus&&(!automatic||previousCount===0||document.activeElement===el('more'))){
                focus(cards[append?previousCount:0]||(append?cards[cards.length-1]:null)||el('empty-login'));
            }
        }
        if(active==='channel')YouTube.channel(section.feed,append?continuation:'',done);
        else if(active==='channels')YouTube.subscribedChannels(append?continuation:'',done);
        else if(active==='search' && searchQuery){if(YouTube.searchPage)YouTube.searchPage(searchQuery,append?continuation:'',done,searchFilter);else YouTube.search(searchQuery,function(error,items){done(error,{items:items||[],shelves:[]});});}
        else if(section.query)YouTube.search(root.I18n?I18n.text(section.title):section.query,function(error,items){done(error,{items:items||[],shelves:[]});});
        else if(section.feed)YouTube.feed(section.feed,append?continuation:'',done);
    }
    function loadRow(row){
        if(!row.nextPage||row.loading)return;row.loading=true;
        YouTube.feed('FEwhat_to_watch',row.nextPage,function(error,page){
            if(active!=='home'||!el('results').contains(row))return;row.loading=false;
            if(error){status(error);return;}
            page.items.forEach(function(item){row.appendChild(card(item));});row.nextPage=page.continuation||'';thumbnails();
        });
    }
    function paginate(node){
        var row=node.parentNode,items=row.querySelectorAll('.card'),index=Array.prototype.indexOf.call(items,node);
        if(active==='home'&&row.className==='video-row'){
            if(index>=items.length-2)loadRow(row);
            if(row.parentNode!==el('results').lastChild)return;
        }else if(pagedGrid()){
            if(index<Math.max(0,(Math.ceil(items.length/4)-2)*4))return;
        }else return;
        if(continuation&&!busy&&!autoFailed)load(true,true);
    }
    function account(){
        var signed=Auth.signedIn(),request=++serial;el('signed-out').hidden=signed;el('signed-in').hidden=!signed;el('qr-view').hidden=true;el('login-start').hidden=false;
        if(!signed){el('account-name').textContent='';el('account-handle').textContent='';}
        el('account-status').textContent=signed?'Вход выполнен':'Войдите в свой аккаунт YouTube';
        if(active==='account'&&!railFocus&&!el('home').hidden)focus(signed?el('account-subscriptions'):el('login-start'));
        if(signed)YouTube.account(function(error,profile){if(active!=='account'||request!==serial||!Auth.signedIn())return;if(!error&&Auth.profile)Auth.profile(profile);el('account-name').textContent=error?'Ваш аккаунт YouTube':profile.name;el('account-handle').textContent=error?'':profile.handle;});
    }
    function syncHomeChips(chosenIndex){
        var buttons=el('categories').children;
        for(var i=0;i<buttons.length;i++)buttons[i].className='chip'+(i===chosenIndex?' chosen':'');
    }
    function syncSearchFilterChips(){
        var chips=el('search-filters').children;
        for(var i=0;i<chips.length;i++)chips[i].className='chip'+(searchFilters[i]&&searchFilters[i].params===searchFilter?' chosen':'');
    }
    function select(id,keepFocus,force){
        if(!force && id===active && el('results').children.length && id!=='account' && id!=='settings' && id!=='search'){rail(false);focus(el('results').querySelector('.card'));return;}
        if(id!==active && active==='account'){Auth.cancel();clearLogin();}searchQuery='';searchFilter='';syncSearchFilterChips();if(id==='home')syncHomeChips(0);active=id;reset();panels();
        if(!keepFocus)rail(false);
        if(id==='account')account();else if(id==='settings')status('Параметры воспроизведения');else if(id==='search')status('Что хотите посмотреть?');else load(false);
        if(id==='settings' && root.SettingsUI)SettingsUI.open();
        if(!keepFocus){rail(false);if(id==='search')focus(el('query'));else if(id==='account')focus(Auth.signedIn()?el('account-subscriptions'):el('login-start'));else if(id==='settings'&&root.SettingsUI)SettingsUI.focus();}
    }
    function startLogin(){
        el('signed-out').hidden=false;el('signed-in').hidden=true;
        el('login-start').hidden=true;el('qr-view').hidden=true;el('account-status').textContent='Получение кода…';
        Auth.start(function(event){
            if(active!=='account')return;
            if(event.kind==='code'){
                el('qr-view').hidden=false;el('login-url').textContent=event.url.replace(/^https:\/\//,'');el('login-code').textContent=event.userCode;
                var qr=qrcode(0,'M');qr.addData(event.complete);qr.make();
                var canvas=el('qr'),context=canvas.getContext('2d'),count=qr.getModuleCount(),scale=Math.floor(400/(count+8)),offset=Math.floor((400-count*scale)/2);
                canvas.width=canvas.height=400;context.fillStyle='#fff';context.fillRect(0,0,400,400);context.fillStyle='#000';
                for(var y=0;y<count;y++)for(var x=0;x<count;x++)if(qr.isDark(y,x))context.fillRect(offset+x*scale,offset+y*scale,scale,scale);
                el('account-status').textContent='Отсканируйте QR-код и подтвердите вход на телефоне';focus(el('login-cancel'));
            }else if(event.kind==='success'){el('login-code').textContent='';el('qr-view').hidden=true;account();status(event.message||'Вы вошли в аккаунт');}
            else{el('qr-view').hidden=true;el('login-code').textContent='';el('login-start').hidden=false;el('account-status').textContent=event.message;focus(el('login-start'));}
        });
    }
    function clearLogin(){el('qr-view').hidden=true;el('login-code').textContent='';var canvas=el('qr');canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);}
    sections.forEach(function(section){
        var button=document.createElement('button'),icon=document.createElement('img'),label=document.createElement('span');
        button.id='nav-'+section.id;button.type='button';button.className='nav-item';button.setAttribute('aria-label',section.title);icon.src='icons/'+section.icon+'.png';icon.alt='';label.textContent=section.title;
        button.appendChild(icon);button.appendChild(label);button.onclick=function(){select(section.id);};el('nav-items').appendChild(button);
    });
    el('login-start').onclick=startLogin;el('login-cancel').onclick=function(){Auth.cancel();clearLogin();account();focus(el('login-start'));};
    el('logout').onclick=function(){Auth.signOut();};el('account-subscriptions').onclick=function(){select('subscriptions');};
    el('my-channels').onclick=function(){select('channels');};
    el('empty-login').onclick=function(){if(!ready&&connectRetry)connectRetry();else if(emptyRetry)load(false);else select('account');};el('more').onclick=function(){load(true);};
    el('top-search').onclick=function(){select('search');};el('top-account').onclick=function(){select('account');};
    el('content').onscroll=function(){clearTimeout(thumbTimer);thumbTimer=setTimeout(thumbnails,80);};
    ['Все','Музыка','Видеоигры','Новости','Наука и технологии','Документальные фильмы'].forEach(function(title,index){var b=document.createElement('button');b.textContent=title;b.type='button';b.className='chip'+(!index?' chosen':'');
        b.onclick=function(){if(!index){select('home',false,true);}else{reset();var request=serial,query=root.I18n?I18n.text(title):title;busy=true;status('Загрузка…');YouTube.search(query,function(error,items){if(request!==serial)return;busy=false;status(error||'');if(!error)render(items,false);});}syncHomeChips(index);};el('categories').appendChild(b);});
    searchFilters.forEach(function(filter,index){var b=document.createElement('button');b.textContent=filter.label;b.type='button';b.className='chip'+(!index?' chosen':'');
        b.onclick=function(){searchFilter=filter.params;syncSearchFilterChips();if(!searchQuery)return;reset();panels();load(false);};el('search-filters').appendChild(b);});
    if(typeof document.addEventListener==='function')document.addEventListener('keyup',function(e){
        if(e.keyCode===13){
            menuAwaitKeyup=false;
            if(holdTimer){
                var shortTarget=holdTarget;
                cancelHold();
                if(shortTarget&&!el('home').hidden&&el('card-menu').hidden&&document.activeElement===shortTarget&&shortTarget.onclick)shortTarget.onclick();
            }
            if(suppressClick)setTimeout(function(){suppressClick=false;},0);
        }
    });
    Auth.onchange=function(){clearLogin();profile();el('top-account').className=Auth.signedIn()?'signed':'';if(el('home').hidden){authDirty=true;return;}authDirty=false;if(active==='account')account();else select('home',true);};
    root.Shell={
        ready:function(){ready=true;connectRetry=null;authDirty=false;profile();el('top-account').className=Auth.signedIn()?'signed':'';select(active,true);rail(true);},
        connectError:function(retry){connectRetry=retry;if(active==='settings'||active==='account'||el('home').hidden)return;el('empty').hidden=false;el('empty-text').textContent='Не удалось подключиться';el('empty-login').textContent='Повторить загрузку';if(!railFocus)focus(el('empty-login'));},
        select:select,
        channel:function(id,title){if(active!=='channel')channelBack={id:active,query:searchQuery,filter:searchFilter};channelSection={id:'channel',title:title||'Канал',feed:id};active='channel';reset();panels();rail(false);load(false);},
        searchGeneration:function(){return active==='search'?serial:null;},
        addAccount:function(){select('account');startLogin();},
        search:function(query,filter){active='search';searchQuery=query;searchFilter=filter||'';syncSearchFilterChips();reset();panels();rail(false);load(false);},
        searching:function(){searchQuery='';searchFilter='';syncSearchFilterChips();active='search';reset();panels();},
        results:function(items){render(items,false);focus(el('results').querySelector('button'));},
        remember:function(){lastFocus=document.activeElement;cancelHold();clearImages();},
        prompt:function(actions){
            if(!Array.isArray(actions)||!actions.length||el('home').hidden)return;
            cancelHold();
            cardMenuCard=document.activeElement&&document.activeElement!==document.body?document.activeElement:lastFocus;
            var host=el('card-menu');host.textContent='';host.hidden=false;
            actions.forEach(function(item){
                var b=document.createElement('button');b.type='button';b.textContent=item.label;
                b.onclick=function(){closeCardMenu();if(item.action)item.action();};
                host.appendChild(b);
            });
            focus(host.firstChild);
        },
        restore:function(){if(authDirty){authDirty=false;if(active==='account')account();else select('home',true,true);return;}if(lastFocus && document.documentElement.contains(lastFocus))focus(lastFocus);else rail(true);},
        back:function(){if(!el('card-menu').hidden){closeCardMenu();return true;}if(active==='channel'){var previous=channelBack;channelBack=null;if(previous&&previous.query)root.Shell.search(previous.query,previous.filter);else select(previous?previous.id:'home');return true;}if(active==='channels'){select('subscriptions');focus(el('my-channels'));return true;}if(!railFocus){if(active==='account'){Auth.cancel();clearLogin();account();}rail(true);return true;}return false;},
        key:function(e){
            var key=e.keyCode,target=document.activeElement,index,next,items,row;
            if(!el('card-menu').hidden){
                e.preventDefault();
                if(key===10009||key===27){closeCardMenu();return true;}
                items=el('card-menu').children;index=Array.prototype.indexOf.call(items,target);
                if(key===13){if(!e.repeat&&!menuAwaitKeyup&&index>=0&&items[index].onclick)items[index].onclick();return true;}
                if(key>=37&&key<=40&&items.length){focus(items[Math.max(0,Math.min(items.length-1,index+(key===37||key===38?-1:1)))]);return true;}
                return true;
            }
            if(holdTimer&&key!==13)cancelHold();
            if(target&&target.className&&target.className.indexOf('card')>=0&&target._item&&!target._item.isChannel){
                if(key===457||key===405||key===93){e.preventDefault();openCardMenu(target);return true;}
                if(key===13&&typeof document.addEventListener==='function'){
                    e.preventDefault();
                    if(!e.repeat&&!holdTimer){
                        var cardTarget=target;holdTarget=cardTarget;
                        holdTimer=setTimeout(function(){
                            holdTimer=null;holdTarget=null;
                            if(el('home').hidden||document.activeElement!==cardTarget)return;
                            suppressClick=true;menuAwaitKeyup=true;openCardMenu(cardTarget);
                        },550);
                    }
                    return true;
                }
            }
            if(railFocus){
                if(key===38 || key===40){selected=Math.max(0,Math.min(sections.length-1,selected+(key===38?-1:1)));focus(el('nav-'+sections[selected].id));e.preventDefault();return true;}
                if(key===39 || key===13){select(sections[selected].id);var first=el('results').querySelector('button');if(first)focus(first);e.preventDefault();return true;}
                return false;
            }
            if(key<37 || key>40)return false;
            if(target===el('my-channels')){if(key===40)focus(el('results').querySelector('.card'));else if(key===38)focus(el('top-search'));else if(key===37)rail(true);e.preventDefault();return true;}
            if(target===el('more') && key===38){var last=el('results').querySelectorAll('.card');focus(last[last.length-1]);e.preventDefault();return true;}
            if(target===el('search')){
                if(key===37)focus(el('query'));
                else if(key===38||key===39)focus(el('top-search'));
                else if(!el('search-filters').hidden&&el('search-filters').firstChild)focus(el('search-filters').firstChild);
                else{var firstSearch=el('results').querySelector('.card');if(firstSearch)focus(firstSearch);else if(!el('empty').hidden)focus(el('empty-login'));}
                e.preventDefault();return true;
            }
            var top=[el('top-search'),el('top-account'),el('settings-button')],topIndex=top.indexOf(target);
            if(topIndex>=0){
                if(key===37 && topIndex===0)rail(true);
                else if(key===37||key===39)focus(top[Math.max(0,Math.min(top.length-1,topIndex+(key===37?-1:1)))]);
                else if(key===40){if(active==='settings'&&root.SettingsUI)SettingsUI.focus();else focus(active==='account'?(Auth.signedIn()?el('account-subscriptions'):el('login-start')):active==='search'?el('query'):active==='home'?el('categories').firstChild:active==='subscriptions'&&!el('my-channels').hidden?el('my-channels'):el('results').querySelector('.card')||(!el('empty').hidden?el('empty-login'):null));}
                e.preventDefault();return true;
            }
            if(active==='account'){
                items=Array.prototype.slice.call(el('account-panel').querySelectorAll('button')).filter(function(b){return b.offsetWidth>0;});index=items.indexOf(target);
                if(index>=0){next=index+(key===37 || key===38?-1:1);if(next<0)rail(true);else if(next<items.length)focus(items[next]);e.preventDefault();return true;}
                if(items.length&&key!==37){focus(items[0]);e.preventDefault();return true;}
            }
            if(target.className.indexOf('chip')>=0){items=Array.prototype.slice.call(target.parentNode.children);index=items.indexOf(target);if(key===37 && index===0)rail(true);else if(key===37 || key===39)focus(items[Math.max(0,Math.min(items.length-1,index+(key===37?-1:1)))]);else if(key===40)focus(el('results').querySelector('.card')||(!el('empty').hidden?el('empty-login'):null));else focus(target.parentNode===el('search-filters')?el('query'):el('top-search'));e.preventDefault();return true;}
            if(target.className.indexOf('card')>=0){
                row=target.parentNode;items=Array.prototype.slice.call(row.querySelectorAll('.card'));index=items.indexOf(target);
                if(row.className==='video-row'){
                    if(key===37 && index===0){rail(true);}
                    else if(key===37 || key===39){focus(items[Math.max(0,Math.min(items.length-1,index+(key===37?-1:1)))]);}
                    else{var shelves=Array.prototype.slice.call(el('results').children),s=shelves.indexOf(row.parentNode)+(key===38?-1:1);if(s<0)focus(el('categories').firstChild);else if(s<shelves.length){var cards=shelves[s].querySelectorAll('.card');focus(cards[Math.min(index,cards.length-1)]);}else if(!el('more').hidden)focus(el('more'));}
                }else{
                    if(key===37 && index%4===0)rail(true);
                    else{next=index+(key===37?-1:key===39?1:key===38?-4:4);if(next<0)focus(active==='search'?(!el('search-filters').hidden&&el('search-filters').firstChild?el('search-filters').firstChild:el('query')):active==='home'?el('categories').firstChild:active==='subscriptions'&&!el('my-channels').hidden?el('my-channels'):el('top-search'));else if(next<items.length)focus(items[next]);else if(!el('more').hidden)focus(el('more'));}
                }
                e.preventDefault();return true;
            }
            if(key===37 && target!==el('query')){rail(true);e.preventDefault();return true;}
            if(key===40){var firstCard=el('results').querySelector('.card');if(firstCard && target!==el('login-start') && active!=='account' && active!=='settings'){focus(firstCard);e.preventDefault();return true;}}
            return false;
        }
    };
    panels();
}(this));
