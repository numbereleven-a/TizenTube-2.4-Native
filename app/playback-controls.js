(function(root){
    'use strict';
    var info, hooks, serial=0, captionSerial=0, cues=[], chosen=-1, chosenKey='', pending=false, liked=null,likeRevision=0,chapters=[],chaptersState='loading',metaInfo={views:'',likes:'',description:'',related:[]};
    function el(id){return document.getElementById(id);}
    function button(label,action){var b=document.createElement('button');b.textContent=label;b.onclick=action;el('play-options').appendChild(b);return b;}
    function close(){el('play-options').hidden=true;if(hooks.reveal)hooks.reveal(false);el('seek-bar').focus();}
    function renderLike(){el('play-like').className=liked===true?'is-liked':'';el('play-like').setAttribute('aria-pressed',liked===null?'mixed':String(liked===true));el('play-like-label').textContent=liked===true?'✓ Лайк':'Лайк';}
    function interact(action){if(pending)return;pending=true;var request=serial,rating=action==='like'||action==='dislike'||action==='removelike';
        if(rating){likeRevision++;el('play-like').setAttribute('aria-busy','true');el('play-like-label').textContent='Отправка…';}
        YouTube.interact(action,action==='subscribe'||action==='unsubscribe'?info.channelId:info.id,function(error){if(request!==serial)return;pending=false;
            if(rating){if(!error)liked=action==='like'?true:action==='dislike'?'dislike':false;renderLike();el('play-like').setAttribute('aria-busy','false');}
            hooks.toast(error||(rating?(liked===true?'Лайк поставлен':liked==='dislike'?'Дизлайк поставлен':'Оценка снята'):'Действие выполнено'));
        });}
    function watchLater(remove){if(pending||!YouTube.watchLater)return;pending=true;var request=serial;
        YouTube.watchLater(info.id,remove,function(error){if(request!==serial)return;pending=false;
            hooks.toast(error||(remove?'Удалено из «Смотреть позже»':'Добавлено в «Смотреть позже»'));
        });}
    function formatChapterTime(seconds){seconds=Math.max(0,Math.floor(seconds));return (seconds>=3600?Math.floor(seconds/3600)+':':'')+(seconds>=3600&&Math.floor(seconds/60)%60<10?'0':'')+Math.floor(seconds/60)%60+':'+('0'+seconds%60).slice(-2);}
    function captions(index,tlang){
        chosen=index;chosenKey=index<0?'':index+':'+(tlang||'');cues=[];el('captions').textContent='';var request=++captionSerial;
        if(index<0){hooks.toast('Субтитры выключены');return;}
        hooks.toast('Загрузка субтитров…');
        var url=info.captions[index].baseUrl.replace(/([?&])(fmt|tlang)=[^&]*/g,'$1').replace(/([?&])&+/g,'$1').replace(/[?&]$/,'');
        url+=(url.indexOf('?')<0?'?':'&')+'fmt=json3'+(tlang?'&tlang='+encodeURIComponent(tlang):'');
        NativeNet.request(url,{headers:{}},function(error,body){
            if(request!==captionSerial)return;
            try{if(error)throw Error(error);var data=JSON.parse(body);cues=(data.events||[]).filter(function(e){return e.segs && e.dDurationMs>0;}).map(function(e){return {start:e.tStartMs/1000,end:(e.tStartMs+e.dDurationMs)/1000,text:e.segs.map(function(s){return s.utf8||'';}).join('')};});if(!cues.length)throw Error('empty');hooks.toast('Субтитры включены');}
            catch(e){chosen=-1;chosenKey='';hooks.toast(tlang&&error==='HTTP 429'?'Перевод субтитров временно недоступен':'Не удалось загрузить субтитры');}
        });
    }
    function show(category){
        var host=el('play-options');host.textContent='';host.scrollTop=0;host.hidden=false;
        if(hooks.reveal)hooks.reveal(true);
        button('Закрыть меню',close);
        if(category==='jump'){
            button(chaptersState==='loading'?'Главы загружаются…':chapters.length?'Главы автора':'Главы недоступны',function(){show('chapters');});
            button('Похожие видео',function(){show('related');});
            button('В начало видео',function(){close();hooks.chapter(0);});
            [1,5,10,30,45,-1,-5,-10,-30,-45].forEach(function(minutes){
                if(minutes>0&&info&&info.duration>0&&minutes*60>=info.duration)return;
                button((minutes>0?'+':'−')+Math.abs(minutes)+' мин',function(){close();hooks.jump(minutes*60);});
            });
        }
        if(category==='chapters'){
            if(!chapters.length)button(chaptersState==='loading'?'Загрузка…':'У ролика нет доступных глав',function(){show('jump');});
            chapters.forEach(function(chapter){var b=button(formatChapterTime(chapter.time)+' · '+chapter.title,function(){close();hooks.chapter(chapter.time);});b.setAttribute('data-no-i18n','1');});
        }
        if(category==='related'){
            if(!metaInfo.related.length)button(chaptersState==='loading'?'Загрузка…':'Похожие видео недоступны',close);
            metaInfo.related.forEach(function(item){
                var label=item.title+(item.channel?' · '+item.channel:'')+(item.duration?' · '+item.duration:'');
                var b=button(label,function(){close();if(hooks.openVideo)hooks.openVideo(item);});b.setAttribute('data-no-i18n','1');
            });
        }
        if(category==='description'){
            var stats=document.createElement('p'),body=document.createElement('p'),parts=[];
            stats.className='play-desc-stats';body.className='play-desc-body';
            stats.setAttribute('data-no-i18n','1');
            if(info.author)parts.push(info.author);
            if(metaInfo.views)parts.push(metaInfo.views);
            if(metaInfo.likes)parts.push('👍 '+metaInfo.likes);
            if(info.date||info.relativeDate)parts.push(info.date||info.relativeDate);
            stats.textContent=parts.join(' · ');
            if(metaInfo.description)body.setAttribute('data-no-i18n','1');
            body.textContent=metaInfo.description||(chaptersState==='loading'?'Загрузка…':'Описание отсутствует');
            host.appendChild(stats);host.appendChild(body);
        }
        if(category==='quality'){
        var activeAudioForQuality=hooks.audioTrack?hooks.audioTrack():'';
        YouTube.qualities(info,playerSettings.codec,activeAudioForQuality).forEach(function(pair){
            button('Качество: '+YouTube.qualityLabel(pair[0]),function(){close();hooks.quality(pair);});});
        }
        if(category==='audio'){
        var activeAudio=hooks.audioTrack?hooks.audioTrack():'';
        (YouTube.audioTracks?YouTube.audioTracks(info):[]).forEach(function(track){
            button('Аудио: '+track.label+(track.id===activeAudio?' ✓':''),function(){close();if(hooks.audio)hooks.audio(track);});});
        }
        if(category==='captions'){
        button('Субтитры: выключить',function(){captions(-1);close();});
        (info.captions||[]).forEach(function(track,index){var name=track.name||{},label=name.simpleText||(name.runs||[]).map(function(r){return r.text;}).join('')||track.languageCode;
            button('Субтитры: '+label+(chosenKey===index+':'?' ✓':''),function(){captions(index);close();});});
        var srcIndex=-1,i;
        if(chosen>=0&&info.captions[chosen]&&info.captions[chosen].isTranslatable!==false)srcIndex=chosen;
        else for(i=0;i<info.captions.length;i++)if(info.captions[i].isTranslatable!==false){srcIndex=i;break;}
        if(srcIndex>=0){
            var targets=playerSettings.language==='en'?[['en','English'],['ru','Русский']]:[['ru','Русский'],['en','English']];
            targets.forEach(function(pair){
                var hasNative=info.captions.some(function(tr){return String(tr.languageCode||'').toLowerCase().indexOf(pair[0])===0;});
                if(!hasNative)button('Перевести субтитры: '+pair[1]+(chosenKey===srcIndex+':'+pair[0]?' ✓':''),function(){captions(srcIndex,pair[0]);close();});
            });
        }
        if(!info.captions.length)button('У ролика нет доступных субтитров',close);
        }
        if(category==='more'){
            if(!info.isLive&&hooks.toggleLoop)button('Повтор видео: '+(hooks.loop&&hooks.loop()?'вкл.':'выкл.'),function(){hooks.toggleLoop();show('more');});
            if(hooks.switchServer){var cdn=hooks.cdnLabel?hooks.cdnLabel():'';button('Сменить сервер'+(cdn?' · '+cdn:''),function(){close();hooks.switchServer();});}
            button('Описание видео',function(){show('description');});
            button('Похожие видео',function(){show('related');});
            button((liked==='dislike'?'✓ ':'')+'Дизлайк',function(){interact(liked==='dislike'?'removelike':'dislike');close();});
            button('Убрать оценку',function(){interact('removelike');close();});
            if(YouTube.watchLater){
                button('Добавить в «Смотреть позже»',function(){watchLater(false);close();});
                button('Убрать из «Смотреть позже»',function(){watchLater(true);close();});
            }
            button('Отписаться от канала',function(){interact('unsubscribe');close();});
        }
        host.firstChild.focus();
    }
    root.PlaybackControls={
        start:function(value,callbacks){serial++;captionSerial++;info=value;info.captions=info.captions||[];hooks=callbacks;cues=[];chosen=-1;chosenKey='';pending=false;liked=null;likeRevision=0;metaInfo={views:'',likes:'',description:'',related:[]};renderLike();el('play-like').setAttribute('aria-busy','false');el('captions').textContent='';el('play-options').hidden=true;
            var request=serial,revision=likeRevision;
            YouTube.rating(value.id,function(error,state){if(request!==serial||revision!==likeRevision||error)return;liked=state;renderLike();});
            chapters=[];chaptersState='loading';
            if(YouTube.chapters)YouTube.chapters(value.id,function(error,items,meta){if(request!==serial)return;chapters=items||[];chaptersState=error?'error':'ready';if(!error&&meta){metaInfo={views:meta.views||'',likes:meta.likes||'',description:meta.description||'',related:meta.related||[]};if(hooks.meta)hooks.meta(meta);}});
            el('play-pause').onclick=function(){hooks.pause();};
            el('play-quality').onclick=function(){show('quality');};
            var audioTracks=YouTube.audioTracks?YouTube.audioTracks(value):[];
            el('play-audio').hidden=audioTracks.length<=1;
            el('play-audio').onclick=function(){if(!el('play-audio').hidden)show('audio');};
            el('play-like').onclick=function(){interact(liked===true?'removelike':'like');};
            el('play-subscribe').onclick=function(){interact('subscribe');};
            el('play-channel').hidden=!/^UC[\w-]{22}$/.test(value.channelId||'');
            el('play-channel').onclick=function(){if(!el('play-channel').hidden)hooks.channel(value.channelId);};
            el('play-captions').onclick=function(){show('captions');};
            el('play-sponsor').textContent='SponsorBlock: '+(playerSettings.sponsor?'вкл.':'выкл.');
            el('play-sponsor').onclick=function(){hooks.sponsor();el('play-sponsor').textContent='SponsorBlock: '+(playerSettings.sponsor?'вкл.':'выкл.');};
            el('play-more').onclick=function(){show('more');};
        },
        dismiss:function(){el('play-options').hidden=true;},
        stop:function(){serial++;captionSerial++;info=null;cues=[];el('play-options').hidden=true;el('captions').textContent='';el('seek-preview').hidden=true;},
        tick:function(position){var lines=[];for(var i=0;i<cues.length;i++)if(position>=cues[i].start && position<cues[i].end)lines.push(cues[i].text);var text=lines.join('\n');if(el('captions').textContent!==text)el('captions').textContent=text;},
        key:function(k){if(k===10252||k===19||k===415)return false;
            if(el('play-options').hidden){
                var toolbar=Array.prototype.filter.call(el('play-actions').children,function(b){return !b.hidden;}),target=document.activeElement,index=toolbar.indexOf(target);
                if(el('hud').hidden){if(k===13||k===38||k===40){hooks.reveal();el('seek-bar').focus();return true;}return false;}
                if(index>=0){if(k===13){target.click();return true;}if(k===37||k===39){toolbar[Math.max(0,Math.min(toolbar.length-1,index+(k===37?-1:1)))].focus();return true;}if(k===38||k===40){hooks.reveal();el('seek-bar').focus();return true;}}
                if(k===38){if(!info.isLive)show('jump');return true;}
                if(k===40){hooks.reveal(false);toolbar[0].focus();return true;}
                if(k===13){if(target===el('seek-bar'))hooks.pause();else{hooks.reveal();el('seek-bar').focus();}return true;}
                if(k===27||k===10009){el('hud').hidden=true;return true;}
                return false;
            }
            if(k===10009||k===27){close();return true;}
            var host=el('play-options'),buttons=Array.prototype.filter.call(host.children,function(n){return typeof n.onclick==='function';}),index=buttons.indexOf(document.activeElement);
            if(k===13){if(index>=0)buttons[index].click();}
            else if(buttons.length<=1&&(k===38||k===40)){host.scrollTop=Math.max(0,(host.scrollTop||0)+(k===40?160:-160));}
            else if(k>=37 && k<=40){index=Math.max(0,Math.min(buttons.length-1,index+(k===37||k===38?-1:1)));buttons[index].focus();if(buttons[index].scrollIntoViewIfNeeded)buttons[index].scrollIntoViewIfNeeded(false);}
            return true;
        }
    };
}(this));
