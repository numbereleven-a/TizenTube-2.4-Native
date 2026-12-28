(function (root) {
    'use strict';
    function el(id) { return document.getElementById(id); }
    var appVersion=root.tizen?tizen.application.getAppInfo().version:'dev';
    el('boot-version').textContent=el('app-version').textContent='TizenTube-2.4-Native '+appVersion;
    el('brand-version').textContent=appVersion;
    var saved;
    try { saved = JSON.parse(localStorage.getItem('omega-settings') || '{}'); } catch (e) { saved = {}; }
    var resumeRecords=[],resumeDirty=false,lastResumeWrite=0,localProfile='',videoProfile='';
    root.playerSettings = {codec:saved.codec === 'vp9' ? 'vp9' : 'h264', height:[720,1080,1440,2160].indexOf(saved.height) >= 0 ? saved.height : 1080,
        tls:['auto','1.2','1.3'].indexOf(saved.tls) >= 0 ? saved.tls : 'auto', quic:['off','fallback','prefer','only'].indexOf(saved.quic) >= 0 ? saved.quic : 'off', sponsor:saved.sponsor !== false,pauseAfterSeek:saved.pauseAfterSeek===true};
    playerSettings.autoplay=saved.autoplay===true;playerSettings.recommendations=saved.recommendations!==false;
    playerSettings.language=saved.language==='en'?'en':'ru';playerSettings.pauseWatchHistory=saved.pauseWatchHistory===true;
    playerSettings.diagnostics=saved.diagnostics===true;
    playerSettings.audioTrack=['auto','original','ru','en','uk','de','fr','es','it','pt','pl','tr'].indexOf(saved.audioTrack)>=0?saved.audioTrack:'auto';
    playerSettings.captionSize=['small','medium','large'].indexOf(saved.captionSize)>=0?saved.captionSize:'medium';
    playerSettings.captionBg=saved.captionBg===true;
    playerSettings.screensaver=saved.screensaver!==false;
    playerSettings.screensaverDelay=[5,10,15,20,30,60].indexOf(saved.screensaverDelay)>=0?saved.screensaverDelay:20;
    playerSettings.screensaverStyle=['marble','aurora','nebula','prism'].indexOf(saved.screensaverStyle)>=0?saved.screensaverStyle:'marble';
    playerSettings.sponsorNotice=saved.sponsorNotice!==false;playerSettings.sponsorMarkers=saved.sponsorMarkers!==false;
    playerSettings.sponsorCategories=Array.isArray(saved.sponsorCategories)?saved.sponsorCategories.filter(function(c){return ['sponsor','selfpromo','interaction','intro','outro','preview','filler','music_offtopic'].indexOf(c)>=0;}):['sponsor','selfpromo','interaction'];
    function syncCaptionStyle(){var cls=(playerSettings.captionSize==='small'?'captions-small':playerSettings.captionSize==='large'?'captions-large':'')+(playerSettings.captionBg?' captions-bg':'');el('captions').className=cls.replace(/^\s+/,'');}
    syncCaptionStyle();root.syncCaptionStyle=syncCaptionStyle;
    function syncScreenSaver(){if(root.ScreenSaver){ScreenSaver.configure(playerSettings);ScreenSaver.sync();}}
    root.syncScreenSaver=syncScreenSaver;
    root.saveSettings=function(){
        var raw=JSON.stringify(playerSettings);
        try{localStorage.setItem('omega-settings',raw);return true;}
        catch(e){
            try{localStorage.removeItem('omega-decipher');localStorage.removeItem('ttl-diagnostics');localStorage.setItem('omega-settings',raw);return true;}
            catch(retryError){toast('Не удалось сохранить настройки');return false;}
        }
    };
    var native, generation = 0, video = null, currentPair = null, currentCdn = '', excludedItags = {}, formatFallbacks = 0, hostFallbackUsed = false, streamRefreshes = 0, position = 0, duration = 0, playing = false, paused = false, seeking = false, loop = false, resumeAt = null, resumePaused = false,selectedQuality=null;
    var nativeReady = false, moduleReady = false, nativePlayable = false, loading = false, playerBusyState = false, hudTimer, toastTimer, seekTimer, seekGuard = null, seekTarget = null,seekOrigin=null,awaitSeekResume=false,autoResumeSeek=false,hudHeld=false;
    var suspendedVideo = null, activeSuspendItem = null, resumeTimer = null, suspendPreloading = false, pauseOnReady = false, resumeHudDelay = 0, RESUME_HUD_MS = 20000, RESUME_DELAY_MS = 1800;
    var launchSerial = 0, launchId = 0, launchStart = 0, launchStage = '', launchPrepareCold = true, launchInPlayer = false, launchTick = null, launchDeadline = null, launchPending = false, launchArgs = null, launchPlayerRefreshed = false, LAUNCH_TIMEOUT_MS = 120000;
    function t(value) { return root.I18n ? I18n.text(value) : value; }
    function elapsedLaunch() { return launchStart ? Math.round((Date.now() - launchStart) / 10) / 100 : 0; }
    function clearLaunch() { clearTimeout(launchTick); clearTimeout(launchDeadline); launchTick = launchDeadline = null; launchPending = false; }
    function stageLabel(stage, sec) {
        if (stage === 'prepare') {
            if (sec >= 1) return t('Подготовка видео…') + ' ' + (playerSettings.language === 'en' ? sec + 's' : sec + ' с') + ' · ' + t('Назад — отменить');
            return launchPrepareCold ? t('Подготовка видео… Первый запуск может занять больше времени. Назад — отменить.') : t('Подготовка видео…');
        }
        var base = (stage === 'buffering' || launchInPlayer || el('home').hidden) ? 'Загрузка…' : 'Загрузка видео…';
        if (sec >= 3) return t(base) + ' ' + (playerSettings.language === 'en' ? sec + 's' : sec + ' с') + ' · ' + t('Назад — отменить');
        return t(base);
    }
    function updateLaunchText() {
        var sec = launchStart ? Math.floor((Date.now() - launchStart) / 1000) : 0;
        var label = stageLabel(launchStage, sec);
        if (launchStage !== 'buffering') status(label, launchStage === 'prepare');
        if (launchInPlayer || el('home').hidden) { el('play-state').textContent = label; if (launchStage !== 'buffering') showHud(true); }
    }
    function scheduleLaunchTick() {
        clearTimeout(launchTick);
        launchTick = setTimeout(function () {
            launchTick = null;
            if (!launchPending) return;
            updateLaunchText();
            scheduleLaunchTick();
        }, 1000);
    }
    function onLaunchTimeout() {
        if (!launchPending) return;
        var retry = launchArgs, finishedId = launchId, stage = launchStage || 'loading', elapsed = elapsedLaunch();
        clearLaunch();
        DebugLog.record('launch', {launch: finishedId, state: 'timeout', stage: stage, elapsed: elapsed});
        fail('Запуск видео занял слишком много времени');
        if (retry && Shell.prompt) {
            Shell.prompt([
                {label: 'Повторить', action: function () { open(retry.id, retry.title, false, false, retry.date); }},
                {label: 'Назад'}
            ]);
        }
    }
    function startLaunch(id, title, date, inPlayer) {
        clearLaunch();
        launchId = ++launchSerial; launchStart = Date.now(); launchStage = 'request'; launchInPlayer = !!inPlayer;
        launchPending = true; launchPlayerRefreshed = false; launchArgs = {id: id, title: title, date: date};
        DebugLog.record('launch', {launch: launchId, state: 'start'});
        scheduleLaunchTick();
        launchDeadline = setTimeout(onLaunchTimeout, LAUNCH_TIMEOUT_MS);
    }
    var sb = new SponsorBlock(function (target) { if(playerSettings.sponsorNotice)toast('Спонсорский фрагмент пропущен'); seek(target); });
    root.omegaDiagnostics = {state:'loading',samples:[]};
    function flushResume(){if(!resumeDirty||!localProfile)return;lastResumeWrite=Date.now();try{localStorage.setItem('omega-resume:'+localProfile,JSON.stringify(resumeRecords));resumeDirty=false;}catch(e){}}
    function rememberResume(){
        if(!playing||videoProfile!==localProfile||!video||video.isLive||!nativePlayable||seeking||resumeAt!==null)return;
        resumeRecords=resumeRecords.filter(function(r){return r[0]!==video.id;});resumeRecords.unshift([video.id,position]);resumeRecords=resumeRecords.slice(0,100);resumeDirty=true;
        if(Date.now()-lastResumeWrite>=10000)flushResume();
    }
    function resumePosition(info){if(info.isLive)return null;for(var i=0;i<resumeRecords.length;i++)if(resumeRecords[i][0]===info.id){var at=resumeRecords[i][1];return at>0&&at<info.duration-1?at:null;}return null;}
    function status(text, prepare) { var node = el('status'); node.textContent = text; node.className = prepare ? 'preparing' : ''; }
    function connect() {
        if (!moduleReady) { status('Загрузка нативного модуля…'); return; }
        if (loading) return; loading = true; status('Подключение к YouTube…');
        YouTube.init(function (error) { loading = false; nativeReady = !error; root.omegaDiagnostics.state = error ? 'api-error' : 'ready';
            el('boot-version').hidden=!error;
            status(error ? t(playerSettings.quic === 'only' ? 'Не удалось подключиться через QUIC. В настройках воспроизведения выберите другой режим QUIC и повторите попытку.' : 'Не удалось подключиться. Повторите попытку или проверьте настройки QUIC и TLS.') : '');
            if(!error)Shell.ready(); else if(Shell.connectError)Shell.connectError(connect); });
    }
    function toast(text) { el('toast').textContent = text; el('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(function () { el('toast').hidden = true; },3000); }
    function clock(n) { n = Math.max(0,Math.floor(n)); return (n >= 3600 ? Math.floor(n/3600)+':' : '') + (n >= 3600 && Math.floor(n/60)%60<10 ? '0' : '') + Math.floor(n/60)%60 + ':' + ('0'+n%60).slice(-2); }
    function isHudBusy(){return !!(loading || launchPending || seeking || !nativePlayable || playerBusyState);}
    function armHud(delay){clearTimeout(hudTimer);var ms=typeof delay==='number'&&delay>0?delay:5000;if(playing && !hudHeld)hudTimer=setTimeout(function(){if(isHudBusy()){armHud(ms);return;}hudHeld=false;PlaybackControls.dismiss();el('hud').hidden=true;},ms);}
    function showHud(hold, delay) { if(arguments.length)hudHeld=!!hold; el('hud').hidden = false;armHud(delay); }
    function syncPause(){el('play-pause').textContent=paused?'▶ Продолжить':'Ⅱ Пауза';el('play-pause').className=paused?'is-paused':'';el('pause-indicator').hidden=!(playing&&paused);if(root.ScreenSaver)ScreenSaver.sync();}
    function togglePause(){if(suspendedVideo){reopenSuspended(false);return;}paused=!paused;awaitSeekResume=false;command(paused?'pause':'resume');syncPause();showHud();}
    function isDocumentHidden(){return !!(document.hidden||document.webkitHidden);}
    function clearSuspend(){clearTimeout(resumeTimer);resumeTimer=null;suspendedVideo=null;activeSuspendItem=null;suspendPreloading=false;pauseOnReady=false;resumeHudDelay=0;}
    function restoreSuspendedUi(item){
        suspendedVideo=item;activeSuspendItem=null;suspendPreloading=false;pauseOnReady=false;resumeHudDelay=0;
        loading=false;playing=true;paused=true;nativePlayable=false;awaitSeekResume=true;syncPause();
        if(!item.isLive&&duration>0){el('time').textContent=clock(item.position)+' / '+clock(duration);el('progress').style.width=Math.min(100,item.position/duration*100)+'%';}
        el('play-state').textContent=t('Пауза · OK — продолжить');
        showHud(false,RESUME_HUD_MS);
        try{el('seek-bar').focus();}catch(e){}
    }
    function reopenSuspended(pausedMode){
        clearTimeout(resumeTimer);resumeTimer=null;
        var item=suspendedVideo;
        if(!item||!playing||loading||!nativeReady)return;
        suspendedVideo=null;
        activeSuspendItem=pausedMode?item:null;
        suspendPreloading=!!pausedMode;
        pauseOnReady=!!pausedMode&&(item.isLive||item.position<=0);
        resumeHudDelay=RESUME_HUD_MS;
        position=item.position;
        resumeAt=item.isLive?null:(item.position>0?item.position:null);
        resumePaused=!!pausedMode;
        paused=!!pausedMode;
        awaitSeekResume=!!pausedMode;
        selectedQuality=item.quality||selectedQuality;
        syncPause();
        open(item.id,item.title,false,true,item.date,undefined,undefined,item);
    }
    function onSuspend(){
        clearTimeout(resumeTimer);resumeTimer=null;
        if(suspendPreloading&&activeSuspendItem){
            var savedItem=activeSuspendItem;
            generation++;StreamDecipher.cancel();DebugLog.active(false);WatchHistory.stop();command('stop');
            restoreSuspendedUi(savedItem);showHud(true);return;
        }
        if(playing&&video){
            if(suspendedVideo)return;
            if(launchPending){DebugLog.record('launch',{launch:launchId,state:'cancel',stage:launchStage||'buffering',elapsed:elapsedLaunch()});clearLaunch();}
            var savedPos=video.isLive?0:(resumeAt!==null?resumeAt:position);
            rememberResume();flushResume();
            suspendedVideo={id:video.id,title:video.title,date:video.relativeDate||'',position:savedPos>0?savedPos:0,isLive:!!video.isLive,quality:selectedQuality};
            suspendPreloading=false;pauseOnReady=false;resumeHudDelay=0;
            generation++;DebugLog.active(false);WatchHistory.stop();command('stop');
            loading=false;nativePlayable=false;seeking=false;autoResumeSeek=false;clearTimeout(seekTimer);clearTimeout(seekGuard);seekGuard=null;seekTarget=null;clearSeekPreview();
            paused=true;awaitSeekResume=true;syncPause();
            if(!video.isLive&&duration>0){el('time').textContent=clock(suspendedVideo.position)+' / '+clock(duration);el('progress').style.width=Math.min(100,suspendedVideo.position/duration*100)+'%';}
            el('play-state').textContent=t('Пауза · OK — продолжить');
            showHud(true);
            return;
        }
        if(loading&&!playing){
            if(launchPending){DebugLog.record('launch',{launch:launchId,state:'cancel',stage:launchStage||'loading',elapsed:elapsedLaunch()});clearLaunch();}
            if(el('home').hidden)fail('');
            else{generation++;loading=false;StreamDecipher.cancel();status('');}
        }
    }
    function onResume(){
        if(!suspendedVideo||!playing)return;
        el('play-state').textContent=t('Пауза · OK — продолжить');
        showHud(false,RESUME_HUD_MS);
        try{el('seek-bar').focus();}catch(e){}
        clearTimeout(resumeTimer);
        resumeTimer=setTimeout(function(){
            resumeTimer=null;
            if(!isDocumentHidden()&&suspendedVideo&&playing&&!loading&&nativeReady)reopenSuspended(true);
        },RESUME_DELAY_MS);
    }
    function onVisibilityChange(){if(isDocumentHidden())onSuspend();else onResume();}
    function segments(){var host=el('sponsor-segments');host.textContent='';if(!playerSettings.sponsor||!playerSettings.sponsorMarkers||!duration)return;sb.segments.forEach(function(s){var mark=document.createElement('span');if(s.color)mark.style.background=s.color;mark.style.left=(Math.min(duration,s.start)/duration*100)+'%';mark.style.width=(Math.max(0,Math.min(duration,s.end)-s.start)/duration*100)+'%';host.appendChild(mark);});}
    function command(name, fields) { var m = fields || {}; m.type = 'player'; m.command = name; m.session=generation; native.postMessage(m); }
    function clearSeekPreview(){seekOrigin=null;el('seek-preview').hidden=el('seek-change').hidden=el('seek-marker').hidden=true;}
    function previewSeek(target){
        if(seekOrigin===null)seekOrigin=position;
        var delta=Math.round(target-seekOrigin),change=el('seek-change');
        el('progress').style.width=(duration?seekOrigin/duration*100:0)+'%';
        change.style.left=(duration?Math.min(seekOrigin,target)/duration*100:0)+'%';
        change.style.width=(duration?Math.abs(target-seekOrigin)/duration*100:0)+'%';
        change.className=target>=seekOrigin?'forward':'backward';change.hidden=false;
        el('seek-marker').style.left=(duration?target/duration*100:0)+'%';el('seek-marker').hidden=false;
        el('seek-preview').textContent=clock(target)+' / '+clock(duration)+' · '+(delta>=0?'+':'−')+clock(Math.abs(delta));el('seek-preview').hidden=false;
    }
    function maxSeekTarget() { return duration > 2 ? duration - 2 : Math.max(0, duration - 0.5); }
    function seek(target,manual) {
        if (!playing || seeking) return;
        if (video && video.isLive) { seekTarget=null;clearTimeout(seekTimer);clearSeekPreview();if(manual)toast('Перемотка недоступна в прямом эфире'); return; }
        if (!nativePlayable) { seekTarget=null;clearTimeout(seekTimer);clearSeekPreview();toast('Дождитесь загрузки видео'); return; }
        if (!duration || duration <= 0.1) return;
        var clamped = Math.max(0, Math.min(maxSeekTarget(), target));
        if(manual)el('seek-bar').focus();
        if(manual){sb.waiting=null;sb.waitingFrom=null;autoResumeSeek=false;}
        seeking = true; seekTarget = null; clearTimeout(seekTimer); clearTimeout(seekGuard);
        seekGuard = setTimeout(function () { seekGuard = null; seeking = false; autoResumeSeek = false; clearSeekPreview(); }, 8000);
        if(manual && playerSettings.pauseAfterSeek){awaitSeekResume=true;if(!paused)command('pause');paused=true;syncPause();}
        if(manual)previewSeek(clamped);
        DebugLog.record('seek',{position:clamped,stage:manual?'manual':'automatic'});
        command('seek',{position:clamped}); if(el('hud').hidden)showHud();
    }
    function fail(error) {
        clearSuspend();
        if (launchPending) { DebugLog.record('launch', {launch: launchId, state: 'fail', stage: launchStage || 'loading', elapsed: elapsedLaunch()}); clearLaunch(); }
        if (loading && root.StreamDecipher && StreamDecipher.cancel) StreamDecipher.cancel();
        rememberResume();flushResume();DebugLog.active(false);WatchHistory.stop();loading = playing = paused = loop = hudHeld = autoResumeSeek = playerBusyState = false; currentPair = null; currentCdn = ''; generation++; resumeAt=null;awaitSeekResume=false;clearTimeout(hudTimer);clearTimeout(seekTimer);clearTimeout(seekGuard);seekGuard=null;seekTarget=null;clearSeekPreview();PlaybackControls.stop();syncPause();sb.reset(); command('stop'); el('home').hidden = false; el('hud').hidden = true; status(error); Shell.restore();
    }
    function formatPublished(value){var m=/^(\d{4})-(\d{2})-(\d{2})/.exec(value||'');if(!m)return value||'';return playerSettings.language==='en'?m[1]+'-'+m[2]+'-'+m[3]:m[3]+'.'+m[2]+'.'+m[1];}
    function renderVideoMeta(info){
        var parts=[],date=info&&info.date?info.date:formatPublished(info&&info.published),rel=info&&info.relativeDate||'';
        if(info&&info.author)parts.push(info.author);
        if(info&&info.views)parts.push(info.views);
        if(date)parts.push(date);
        if(rel&&rel!==date)parts.push(rel);
        el('video-meta').textContent=parts.join(' · ');
    }
    function start(info,pair) {
        currentPair = pair;
        currentCdn = YouTube.cdnCode ? YouTube.cdnCode(pair[0] && pair[0].url) : '';
        selectedQuality={codec:YouTube.codec(pair[0]),height:parseInt(YouTube.qualityLabel(pair[0]),10)||pair[0].height};
        if(pair[1]&&pair[1].audioTrack&&pair[1].audioTrack.id)selectedQuality.audioTrackId=pair[1].audioTrack.id;
        if(!el('home').hidden)Shell.remember(); video = info; position = 0; duration = info.isLive ? 0 : info.duration; playing = true; paused = seeking = nativePlayable = hudHeld = autoResumeSeek = false; playerBusyState = true;
        clearTimeout(seekTimer);clearTimeout(seekGuard);seekGuard=null;seekTarget=null;awaitSeekResume=false;clearSeekPreview();
        syncPause();el('sponsor-segments').textContent='';
        el('home').hidden = true; el('title').textContent = info.title; renderVideoMeta(info);
        var audioName = pair[1] && pair[1].audioTrack && pair[1].audioTrack.displayName ? ' · ' + pair[1].audioTrack.displayName : '';
        el('format').textContent = YouTube.qualityLabel(pair[0])+' · '+pair[0].width+'×'+pair[0].height+' · '+(YouTube.codec(pair[0])==='h264'?'H.264':'VP9')+' + AAC'+audioName;
        el('play-state').textContent = t('Загрузка…'); el('sb-status').textContent = info.isLive ? 'Прямой эфир' : playerSettings.sponsor ? 'SponsorBlock · загрузка' : 'SponsorBlock выключен'; showHud(false, resumeHudDelay || 5000);
        if (launchPending) { launchStage = 'buffering'; launchInPlayer = true; }
        command('open',{live:!!info.isLive,duration:duration,userAgent:info.userAgent,mode:playerSettings.tls,quic:playerSettings.quic,tracks:pair.map(function (f) { return {url:f.url+(f.url.indexOf('?')<0?'?':'&')+'cpn='+encodeURIComponent(info.cpn),length:Number(f.contentLength)||0,fps:f.fps||30}; })});
        var current = generation; sb.reset(); sb.enabled = playerSettings.sponsor && !info.isLive;
        sb.categories=playerSettings.sponsorCategories;
        if (sb.enabled) sb.load(info.id,current,function () { return generation; },function (error,count) { el('sb-status').textContent = error || 'SponsorBlock · '+count+' фрагм.';segments(); });
        loading = false;
    }
    function toggleSponsor(){playerSettings.sponsor=!playerSettings.sponsor;saveSettings();if(video&&video.isLive){sb.enabled=false;sb.segments=[];sb.loadSerial++;el('sb-status').textContent='Прямой эфир';segments();showHud();return;}sb.enabled=playerSettings.sponsor;sb.waiting=null;sb.waitingFrom=null;
        if(sb.enabled){el('sb-status').textContent='SponsorBlock · загрузка';sb.load(video.id,generation,function(){return generation;},function(error,count){el('sb-status').textContent=error||'SponsorBlock · '+count+' фрагм.';segments();});}
        else {sb.segments=[];sb.loadSerial++;el('sb-status').textContent='SponsorBlock выключен';segments();}showHud();}
    function switchServer() {
        if (!video || loading || !nativeReady) return;
        clearSuspend();
        streamRefreshes = 0;
        if (tryHostFallback(video, 0, true)) return;
        DebugLog.record('metadata', {state: 'manual-server-refresh'});
        toast('Запрос другого сервера…');
        open(video.id, video.title, !!video.accountPlayer, true);
    }
    function controls(info){PlaybackControls.start(info,{toast:toast,reveal:showHud,meta:function(m){if(video!==info||!m)return;if(m.views)info.views=m.views;if(m.date)info.date=m.date;if(m.relativeDate)info.relativeDate=m.relativeDate;renderVideoMeta(info);},chapter:function(time){seek(time,true);},jump:function(delta){if(delta>0&&duration>0&&position+delta>=duration-2){toast('Конец видео');showHud();return;}seek(position+delta,true);},pause:togglePause,sponsor:toggleSponsor,channel:function(id){back();Shell.channel(id);},loop:function(){return loop;},toggleLoop:function(){loop=!loop;toast(loop?'Повтор видео включён':'Повтор видео выключен');return loop;},cdnLabel:function(){return currentCdn;},switchServer:switchServer,openVideo:function(item){open(item.id,item.title,false,false,item.date);},audioTrack:function(){return currentPair&&currentPair[1]&&currentPair[1].audioTrack&&currentPair[1].audioTrack.id||'';},audio:function(track){if(!currentPair||!track||!track.format)return;if(currentPair[1]===track.format||(currentPair[1].audioTrack&&currentPair[1].audioTrack.id===track.id))return;DebugLog.record('metadata',{state:'audio-switch'});if(resumeAt===null&&!info.isLive){resumeAt=position;resumePaused=paused;}generation++;command('stop');start(info,[currentPair[0],track.format]);toast('Смена аудиодорожки…');},quality:function(pair){DebugLog.record('quality');if(resumeAt===null && !info.isLive){resumeAt=position;resumePaused=paused;}generation++;command('stop');start(info,pair);toast('Смена качества…');}});}
    function tryHostFallback(info, code, manual) {
        if (hostFallbackUsed || !info || info.isLive || !YouTube.fallbackHostUrl) return false;
        var changed = false;
        (info.formats || []).forEach(function (f) {
            if (!f || !f.url) return;
            var alt = YouTube.fallbackHostUrl(f.url);
            if (alt && alt !== f.url) { f.url = alt; changed = true; }
        });
        if (!changed) return false;
        hostFallbackUsed = true; excludedItags = {}; formatFallbacks = 0;
        var nextPair = YouTube.select(info, selectedQuality || playerSettings);
        if (!nextPair) return false;
        DebugLog.record('metadata', {state: manual ? 'manual-host-switch' : 'host-fallback', code: code || 0});
        var wantPaused = paused && resumeAt === null;
        if (resumeAt === null && position > 0 && !info.isLive) { resumeAt = position; resumePaused = paused; }
        status('');
        if (!playing) { controls(info); DebugLog.active(true); WatchHistory.start(info); }
        generation++; command('stop'); start(info, nextPair);
        if (wantPaused && resumeAt === null) { paused = true; command('pause'); syncPause(); }
        if (manual) toast('Переключение на запасной сервер…');
        else if (!launchPending) toast('Переподключение потока…');
        return true;
    }
    function tryFormatFallback(info, trackIndex, code, quality) {
        var failed = currentPair && currentPair[trackIndex];
        if (!info || info.isLive || !failed || !failed.itag || formatFallbacks >= 3) return false;
        excludedItags[failed.itag] = true;
        var nextPair = YouTube.select(info, quality || selectedQuality || playerSettings, excludedItags);
        if (!nextPair || nextPair[trackIndex].itag === failed.itag) return false;
        formatFallbacks++;
        DebugLog.record('metadata', {state: trackIndex ? 'audio-format-fallback' : 'video-format-fallback', code: code || 0});
        if (resumeAt === null && position > 0 && !info.isLive) { resumeAt = position; resumePaused = paused; }
        status('');
        if (!playing) { controls(info); DebugLog.active(true); WatchHistory.start(info); }
        generation++; command('stop'); start(info, nextPair); if (!launchPending) toast('Пробую другой поток…');
        return true;
    }
    function open(id, fallbackTitle,preferAccount,isRefresh,fallbackDate,fallbackTrack,fallbackCode,suspendItem) {
        if (loading || !nativeReady) return;
        var keepPlayback = !!preferAccount || !!isRefresh, inPlayer = el('home').hidden, fromSuspendPreload = !!suspendItem && suspendPreloading;
        var keepPosition=resumeAt!==null?resumeAt:position,keepPaused=resumeAt!==null?resumePaused:paused,keepQuality=selectedQuality;
        var fallbackInfo=keepPlayback&&video&&video.id===id?video:null;
        var retryTrack=fallbackTrack===0?0:1,retryCode=typeof fallbackCode==='number'?fallbackCode:503;
        rememberResume();flushResume();
        if (!keepPlayback) { clearSuspend(); videoProfile=localProfile; excludedItags = {}; formatFallbacks = 0; hostFallbackUsed = false; streamRefreshes = 0; loop = false; startLaunch(id, fallbackTitle, fallbackDate, inPlayer); }
        else if (launchPending) { launchInPlayer = true; launchStage = 'buffering'; }
        loading = true; if(root.ScreenSaver)ScreenSaver.sync(); var current = ++generation; command('stop'); playing = false; sb.reset();
        if (inPlayer && !keepPlayback) { WatchHistory.stop(); PlaybackControls.stop(); clearTimeout(hudTimer); clearTimeout(seekTimer); clearTimeout(seekGuard); seekGuard = null; seekTarget = null; clearSeekPreview(); paused = false; awaitSeekResume = false; autoResumeSeek = false; hudHeld = false; syncPause(); }
        if (keepPlayback || inPlayer) { el('play-state').textContent = launchPending ? stageLabel(launchStage || 'buffering', launchStart ? Math.floor((Date.now() - launchStart) / 1000) : 0) : t('Загрузка…'); showHud(true); } else status(t('Загрузка видео…'));
        YouTube.player(id,function (error,info) {
            if (current !== generation) return;
            if (error) { if(fromSuspendPreload&&suspendPreloading){restoreSuspendedUi(suspendItem);return;} if(keepPlayback||inPlayer){if(keepPlayback&&fallbackInfo&&tryFormatFallback(fallbackInfo,retryTrack,retryCode,keepQuality))return;fail(error);}else{if(launchPending){DebugLog.record('launch',{launch:launchId,state:'fail',stage:launchStage||'request',elapsed:elapsedLaunch()});clearLaunch();}loading=false;if(root.ScreenSaver)ScreenSaver.sync();status(error);}return; }
            if (fallbackTitle && (!info.title || info.title === info.id)) info.title = fallbackTitle;
            if (fallbackDate && !info.relativeDate) info.relativeDate = fallbackDate;
            if (fallbackInfo) {
                if (!info.author && fallbackInfo.author) info.author = fallbackInfo.author;
                if (!info.date && fallbackInfo.date) info.date = fallbackInfo.date;
                if (!info.relativeDate && fallbackInfo.relativeDate) info.relativeDate = fallbackInfo.relativeDate;
            }
            var pair = YouTube.select(info,keepPlayback&&keepQuality?keepQuality:playerSettings);
            DebugLog.record('formats',{total:info.formats.length,direct:info.formats.filter(function(f){return !!f.url;}).length,sized:info.formats.filter(function(f){return !!f.url && Number(f.contentLength)>0;}).length,video:info.formats.filter(function(f){return /^video\//.test(f.mimeType||'');}).length,audio:info.formats.filter(function(f){return /^audio\//.test(f.mimeType||'');}).length,ok:!!pair});
            if (!pair) {if(fromSuspendPreload&&suspendPreloading){restoreSuspendedUi(suspendItem);return;}if(keepPlayback||inPlayer){if(keepPlayback&&fallbackInfo&&tryFormatFallback(fallbackInfo,retryTrack,retryCode,keepQuality))return;var missing=info.formats.some(function(f){return f.url;}) && !info.formats.some(function(f){return f.url && Number(f.contentLength)>0;})?'Потоки без указанного размера пока не поддерживаются.':'Нет подходящих прямых потоков. Попробуйте другой кодек или ролик.';fail(missing);return;}if(launchPending){DebugLog.record('launch',{launch:launchId,state:'fail',stage:'formats',elapsed:elapsedLaunch()});clearLaunch();}var missingHome=info.formats.some(function(f){return f.url;}) && !info.formats.some(function(f){return f.url && Number(f.contentLength)>0;})?'Потоки без указанного размера пока не поддерживаются.':'Нет подходящих прямых потоков. Попробуйте другой кодек или ролик.';loading=false;if(root.ScreenSaver)ScreenSaver.sync();status(missingHome);return;}
            if (keepPlayback) { excludedItags = {}; formatFallbacks = 0; hostFallbackUsed = false; }
            status('');
            var wantPaused=keepPlayback&&keepPaused&&(!fromSuspendPreload||suspendPreloading);
            resumeAt=keepPlayback&&!info.isLive?(keepPosition>0?keepPosition:null):resumePosition(info);resumePaused=wantPaused;controls(info);DebugLog.record('open',launchPending?{launch:launchId,elapsed:elapsedLaunch()}:{});DebugLog.active(true);WatchHistory.start(info);start(info,pair);
            if(wantPaused&&resumeAt===null&&!pauseOnReady){paused=true;command('pause');syncPause();}
        },function(){return current===generation;},function(stage,reason){if(current!==generation)return;if(stage==='prepare')launchPrepareCold=reason!=='cached';launchStage=(keepPlayback||inPlayer)&&stage!=='prepare'?'buffering':stage;launchInPlayer=keepPlayback||inPlayer;updateLaunchText();},preferAccount,keepPlayback&&keepQuality?keepQuality:null);
    }
    function back(finished) {
        clearSuspend();
        if(loading && nativeReady && !playing){if(launchPending){DebugLog.record('launch',{launch:launchId,state:'cancel',stage:launchStage||'loading',elapsed:elapsedLaunch()});clearLaunch();}if(el('home').hidden){fail('');return;}generation++;loading=false;if(root.ScreenSaver)ScreenSaver.sync();StreamDecipher.cancel();status('');return;}
        if (playing) {if(launchPending){DebugLog.record('launch',{launch:launchId,state:'cancel',stage:'buffering',elapsed:elapsedLaunch()});clearLaunch();}if(finished && videoProfile===localProfile){resumeRecords=resumeRecords.filter(function(r){return r[0]!==video.id;});resumeDirty=true;}else rememberResume();flushResume(); generation++;DebugLog.record('stop');DebugLog.active(false);WatchHistory.stop();resumeAt=null;awaitSeekResume=false;autoResumeSeek=false;playerBusyState=false;hudHeld=false;loop=false;currentCdn='';PlaybackControls.stop();command('stop'); playing = paused = loading = false; syncPause(); sb.reset(); clearTimeout(hudTimer);clearTimeout(seekTimer);clearTimeout(seekGuard);seekGuard=null; seekTarget = null;clearSeekPreview(); el('home').hidden = false; el('hud').hidden = true; status(''); Shell.restore(); }
        else if(Shell.back()) return;
        else if (root.tizen) tizen.application.getCurrentApplication().exit();
    }
    function ended(){
        if(loop&&video&&!video.isLive&&currentPair){resumeAt=null;generation++;command('stop');start(video,currentPair);return;}
        var id=video.id;back(true);if(!playerSettings.autoplay)return;var current=generation;loading=true;if(root.ScreenSaver)ScreenSaver.sync();status('Получение следующего видео…');
        YouTube.next(id,function(error,next){if(current!==generation)return;loading=false;if(root.ScreenSaver)ScreenSaver.sync();if(error){status(error);return;}open(next);});}
    function draw(items) {
        Shell.results(items);status(items.length ? '' : 'Видео не найдены');
    }
    var suggestSerial=0,suggestTimer,searchHistory=[];
    function localList(name){
        if(!localProfile)return [];
        try{
            var list=JSON.parse(localStorage.getItem(name+':'+localProfile)||'[]');
            if(Array.isArray(list))return list;
        }catch(e){}
        return [];
    }
    function clearSearchInput(){
        ++suggestSerial;clearTimeout(suggestTimer);
        el('query').value='';el('search-suggestions').hidden=true;el('search-suggestions').textContent='';
    }
    function loadLocalHistory(){
        localProfile=root.Auth&&Auth.localProfile?Auth.localProfile():'guest';
        // Older unscoped lists may contain activity from several profiles.
        resumeRecords=localList('omega-resume').filter(function(r){
            return Array.isArray(r)&&/^[\w-]{11}$/.test(r[0])&&typeof r[1]==='number'&&isFinite(r[1])&&r[1]>=0;
        }).slice(0,100);
        searchHistory=localList('omega-search-history').filter(function(s){return typeof s==='string'&&s.trim();}).slice(0,15);
        resumeDirty=false;lastResumeWrite=0;
        clearSearchInput();
    }
    if(root.Auth)Auth.onProfileChange=loadLocalHistory;
    loadLocalHistory();
    root.clearLocalHistory=function(){
        if(localProfile){
            localStorage.removeItem('omega-resume:'+localProfile);
            localStorage.removeItem('omega-search-history:'+localProfile);
        }
        loadLocalHistory();
    };
    function saveSearchHistory(){if(!localProfile)return;try{localStorage.setItem('omega-search-history:'+localProfile,JSON.stringify(searchHistory));}catch(e){}}
    function rememberSearch(query){
        var lower=query.toLowerCase();
        searchHistory=searchHistory.filter(function(item){return item.toLowerCase()!==lower;});
        searchHistory.unshift(query);searchHistory=searchHistory.slice(0,15);saveSearchHistory();
    }
    function showSearchHistory(){
        var host=el('search-suggestions');host.textContent='';
        if(!searchHistory.length||el('search-form').hidden){host.hidden=true;return;}
        searchHistory.slice(0,8).forEach(function(value){
            var button=document.createElement('button');button.type='button';button.textContent=value;
            button.onclick=function(){el('query').value=value;host.hidden=true;++suggestSerial;el('search-form').onsubmit({preventDefault:function(){}});};
            host.appendChild(button);
        });
        var clearBtn=document.createElement('button');clearBtn.type='button';clearBtn.textContent=root.I18n?I18n.text('Очистить локальную историю'):'Очистить локальную историю';
        clearBtn.onclick=function(){searchHistory=[];saveSearchHistory();host.textContent='';host.hidden=true;el('query').focus();};
        host.appendChild(clearBtn);host.hidden=false;
    }
    function leaveSearchInput(){var available=el('search-suggestions');if(available.hidden && !el('query').value.replace(/^\s+|\s+$/g,'') && searchHistory.length)showSearchHistory();(!available.hidden && available.children.length?available.children[available.children.length-1]:el('search')).focus();}
    el('query').addEventListener('focus',function(){if(!el('search-form').hidden && !el('query').value.replace(/^\s+|\s+$/g,'') && searchHistory.length && el('search-suggestions').hidden)showSearchHistory();});
    el('query').addEventListener('input',function(){var query=el('query').value.replace(/^\s+|\s+$/g,''),current=++suggestSerial;clearTimeout(suggestTimer);el('search-suggestions').hidden=true;
        if(!query){showSearchHistory();return;}
        if(/^[\w-]{11}$/.test(query) || /youtube\.com|youtu\.be/.test(query))return;
        suggestTimer=setTimeout(function(){NativeNet.request('https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q='+encodeURIComponent(query),{headers:{}},function(error,body){
            if(current!==suggestSerial || error || el('search-form').hidden)return;var data;try{data=JSON.parse(body);}catch(e){return;}
            var host=el('search-suggestions');host.textContent='';if(!Array.isArray(data[1]))return;data[1].slice(0,6).forEach(function(value){if(typeof value!=='string')return;var button=document.createElement('button');button.type='button';button.textContent=value;button.onclick=function(){el('query').value=value;host.hidden=true;++suggestSerial;el('search-form').onsubmit({preventDefault:function(){}});};host.appendChild(button);});host.hidden=!host.children.length;
        });},350);
    });
    el('search-form').onsubmit = function (e) {
        e.preventDefault(); if (!nativeReady) { connect(); return; }
        if(root.SearchKeyboard){SearchKeyboard.hide();el('search').focus();}
        ++suggestSerial;el('search-suggestions').hidden=true;
        var query = el('query').value.replace(/^\s+|\s+$/g,''); if (!query || loading) return;
        Shell.searching();
        var id = /^[\w-]{11}$/.test(query) ? query : (/[?&]v=([\w-]{11})/.exec(query)||/youtu\.be\/([\w-]{11})/.exec(query)||[])[1];
        if (id) { open(id); return; }
        rememberSearch(query);
        if (Shell.search) { Shell.search(query); return; }
        loading = true; var current = ++generation,searchScreen=Shell.searchGeneration?Shell.searchGeneration():null; status('Поиск…');
        YouTube.search(query,function (error,items) { if (current !== generation) return; loading = false;if(Shell.searchGeneration && Shell.searchGeneration()!==searchScreen)return; if (error) status(error); else draw(items); });
    };
    if(root.SearchKeyboard)SearchKeyboard.mount({leave:leaveSearchInput,submit:function(){el('search-form').onsubmit({preventDefault:function(){}});}});
    el('settings-button').onclick = function () { Shell.select('settings'); };
    if(root.SettingsUI)SettingsUI.mount();
    document.addEventListener('keydown',function (e) {
        var k = e.keyCode, target, cards, index, next;
        if(playing && !el('hud').hidden)armHud();
        if(playing && suspendedVideo && (k===13 || k===10252 || k===415)){
            var inToolbar=el('play-actions')&&el('play-actions').contains&&el('play-actions').contains(document.activeElement);
            if(k!==13 || el('hud').hidden || !inToolbar || document.activeElement===el('play-pause')){e.preventDefault();reopenSuspended(false);return;}
        }
        if(!playing && loading && suspendPreloading && (k===13 || k===10252 || k===415)){e.preventDefault();suspendPreloading=false;pauseOnReady=false;resumePaused=false;paused=false;awaitSeekResume=false;syncPause();return;}
        if(playing && awaitSeekResume && k===13 && (el('hud').hidden || document.activeElement===el('seek-bar'))){e.preventDefault();if(!seeking){togglePause();el('seek-bar').focus();}return;}
        if(playing && PlaybackControls.key(k)){e.preventDefault();return;}
        if(!playing && el('home').hidden){e.preventDefault();if(k===10009||k===27)back();return;}
        if(!playing && root.SearchKeyboard && SearchKeyboard.key(k)){e.preventDefault();return;}
        if(!playing && !el('search-form').hidden && document.activeElement===el('query') && (k===38||k===65385)){
            leaveSearchInput();
            if(k===38)e.preventDefault();return;
        }
        if(!playing && !el('search-form').hidden && document.activeElement===el('query') && k===40 && el('search-suggestions').hidden && !el('query').value.replace(/^\s+|\s+$/g,'') && searchHistory.length){
            showSearchHistory();if(!el('search-suggestions').hidden&&el('search-suggestions').children.length){el('search-suggestions').children[0].focus();e.preventDefault();return;}
        }
        if(!playing && !el('search-form').hidden && !el('search-suggestions').hidden){var suggestions=el('search-suggestions').children,selectedSuggestion=Array.prototype.indexOf.call(suggestions,document.activeElement);
            if(k===40 && document.activeElement===el('query') && suggestions.length){suggestions[0].focus();e.preventDefault();return;}
            if(selectedSuggestion>=0 && (k===38||k===40)){
                if(k===38 && selectedSuggestion===0){el('search-suggestions').hidden=true;el('search').focus();}
                else if(k===40 && selectedSuggestion===suggestions.length-1){el('search-suggestions').hidden=true;((!el('search-filters').hidden&&el('search-filters').firstChild)||el('results').querySelectorAll('.card')[0]||el('search')).focus();}
                else suggestions[selectedSuggestion+(k===38?-1:1)].focus();
                e.preventDefault();return;
            }
            if(selectedSuggestion>=0 && (k===10009||k===27)){el('search-suggestions').hidden=true;el('search').focus();e.preventDefault();return;}
            if(selectedSuggestion>=0 && k===13){suggestions[selectedSuggestion].click();e.preventDefault();return;}
        }
        if(!playing && root.SettingsUI && SettingsUI.key(k)){e.preventDefault();return;}
        if (k===10009 || k===27) { e.preventDefault(); back(); return; }
        if (playing) {
            e.preventDefault();
            if (k===10252 || k===19 || k===415) { if(k===19)paused=false;if(k===415)paused=true;togglePause(); }
            else if (k===37 || k===39 || k===412 || k===417) {
                if (suspendedVideo) { showHud(false, RESUME_HUD_MS); return; }
                if (video && video.isLive) { toast('Перемотка недоступна в прямом эфире'); showHud(); return; }
                if (seeking || !duration || duration <= 0.1) return; seekTarget = Math.max(0,Math.min(maxSeekTarget(),(seekTarget===null ? position : seekTarget)+(k===37 || k===412 ? -10 : 10)));
                if (nativePlayable) previewSeek(seekTarget);
                showHud(); clearTimeout(seekTimer); seekTimer = setTimeout(function () { seek(seekTarget,true); },650);
            } else showHud();
            return;
        }
        if(Shell.key(e))return;
        if (k<37 || k>40) return;
        target = document.activeElement; cards = el('results').querySelectorAll('button'); index = Array.prototype.indexOf.call(cards,target);
        if (index>=0) { next = index+(k===37 ? -1 : k===39 ? 1 : k===38 ? -4 : 4); if (next<0) el('query').focus(); else if (next<cards.length) cards[next].focus(); e.preventDefault(); }
        else if (k===40 && cards.length) { cards[0].focus(); e.preventDefault(); }
        else if (k===40 && target===el('query')) { el('search').focus(); e.preventDefault(); }
        else if (k===38 && target===el('query')) { el('settings-button').focus(); e.preventDefault(); }
        else if (k===37 && target===el('search')) { el('query').focus(); e.preventDefault(); }
        else if (k===39 && target===el('search')) { el('top-search').focus(); e.preventDefault(); }
        else if (k===37 && target===el('settings-button')) { el('search').focus(); e.preventDefault(); }
    });
    function receive(m) {
        if (!m || !m.type) return;
        if(root.HlsProxy && HlsProxy.receive(m))return;
        if (m.type!=='player' && m.type!=='ready') { NativeNet.receive(m); return; }
        if (m.type==='ready') {
            if (!m.ok || !m.nativePlayer || !m.elementaryStreams) { status('Нативный плеер недоступен'); return; }
            moduleReady = true;
            connect();
        } else {
            if(m.session!==generation)return;
            root.omegaDiagnostics.state = m.state; root.omegaDiagnostics.samples.push(m); if (root.omegaDiagnostics.samples.length>120) root.omegaDiagnostics.samples.shift();
            DebugLog.player(m);
            if (!playing) return;
            var wasBusy = isHudBusy();
            position = m.position; duration = m.duration; nativePlayable = m.ready === true;
            playerBusyState = (m.state === 'loading' || m.state === 'buffering' || m.state === 'reconnecting' || m.state === 'seeking');
            if (nativePlayable && launchPending) { DebugLog.record('launch', {launch: launchId, state: 'ready', elapsed: elapsedLaunch()}); clearLaunch(); }
            if (playerBusyState && el('hud').hidden) showHud();
            else if (wasBusy && !isHudBusy() && !el('hud').hidden && !hudHeld) armHud(resumeHudDelay || 5000);
            PlaybackControls.tick(position);
            var vCdn = YouTube.cdnTag ? YouTube.cdnTag(m.video) : '', aCdn = YouTube.cdnTag ? YouTube.cdnTag(m.audio) : '';
            var cdnText = vCdn && aCdn && vCdn !== aCdn ? (vCdn + ' / ' + aCdn) : (vCdn || aCdn);
            if (cdnText) currentCdn = cdnText;
            var waitTls = playerSettings.quic === 'only' ? 'QUIC…' : 'TLS…';
            el('media-tls').textContent=' · Видео: '+(m.video&&m.video.tls||waitTls)+' / Аудио: '+(m.audio&&m.audio.tls||waitTls)+(currentCdn?' · CDN: '+currentCdn:'');
            WatchHistory.tick(position,m.state==='playing' && !paused && !seeking && resumeAt===null && seekTarget===null);
            if(nativePlayable && resumeAt!==null){var targetPosition=resumeAt;resumeAt=null;if(resumePaused){paused=true;if(suspendPreloading)awaitSeekResume=true;syncPause();command('pause');}else autoResumeSeek=true;seek(targetPosition);}
            else if(nativePlayable && pauseOnReady){pauseOnReady=false;suspendPreloading=false;activeSuspendItem=null;paused=true;awaitSeekResume=true;syncPause();command('pause');if(resumeHudDelay){showHud(false,resumeHudDelay);resumeHudDelay=0;}try{el('seek-bar').focus();}catch(e){}}
            if (!el('hud').hidden && seekTarget===null && !seeking) { el('time').textContent = video && video.isLive ? clock(position)+' · Прямой эфир' : clock(position)+' / '+clock(duration); el('progress').style.width = (video && video.isLive ? 100 : duration ? Math.min(100,position/duration*100) : 0)+'%'; }
            if(!nativePlayable&&((m.state==='audio-error'&&m.code===503)||(m.state==='reconnecting'&&m.audio&&m.audio.http===503&&m.audio.serverRetries>=2))&&video&&!video.isLive&&!video.accountPlayer&&Auth.signedIn()){DebugLog.record('metadata',{state:'audio-client-fallback',code:503});open(video.id,video.title,true,false,null,1,503);return;}
            var videoReconnecting503 = m.state === 'reconnecting' && m.video && m.video.http === 503 && m.video.serverRetries >= 2;
            var audioReconnecting503 = m.state === 'reconnecting' && m.audio && m.audio.http === 503 && m.audio.serverRetries >= 2 && video && !video.accountPlayer;
            if (nativePlayable && video && !video.isLive && (videoReconnecting503 || ((m.state === 'video-error' || m.state === 'audio-error') && (m.code === 0 || (m.code === 503 && (m.state === 'video-error' || !video.accountPlayer)))))) {
                if (tryHostFallback(video, videoReconnecting503 ? 503 : m.code)) return;
            }
            if (nativePlayable && video && !video.isLive && streamRefreshes < 2 && (videoReconnecting503 || audioReconnecting503 || ((m.state === 'video-error' || m.state === 'audio-error') && (m.code === 0 || m.code === 403 || (m.code === 503 && (m.state === 'video-error' || !video.accountPlayer)))))) {
                var refreshTrack = (m.state === 'audio-error' || audioReconnecting503) ? 1 : 0;
                var refreshCode = (videoReconnecting503 || audioReconnecting503) ? 503 : m.code;
                streamRefreshes++;
                var refreshAccount = !!video.accountPlayer || ((refreshCode === 503 || refreshCode === 403) && streamRefreshes >= 2 && root.Auth && root.Auth.signedIn());
                DebugLog.record('metadata', {state: refreshTrack ? 'audio-stream-refresh' : 'video-stream-refresh', code: refreshCode});
                toast('Переподключение потока…');
                open(video.id, video.title, refreshAccount, true, null, refreshTrack, refreshCode);
                return;
            }
            if(!nativePlayable&&(m.state==='video-error'||m.state==='audio-error')&&m.code===403&&video&&!video.isLive&&video.accountPlayer&&!launchPlayerRefreshed&&YouTube.resetPlayerCache){launchPlayerRefreshed=true;YouTube.resetPlayerCache();DebugLog.record('metadata',{state:'player-cache-refresh',code:403});open(video.id,video.title,true,true,null,m.state==='audio-error'?1:0,403);return;}
            if((m.state==='video-error'||m.state==='audio-error')&&(!nativePlayable||m.code===503||m.code===403)&&video&&!video.isLive){
                var bothDeadHost=!nativePlayable&&m.code===0&&m.video&&m.audio&&!m.video.tls&&!m.audio.tls&&!m.video.http&&!m.audio.http;
                if((m.code===0||m.code===503)&&tryHostFallback(video,m.code))return;
                if(!bothDeadHost&&tryFormatFallback(video,m.state==='audio-error'?1:0,m.code))return;
                if(!video.accountPlayer&&root.Auth&&Auth.signedIn()){var clientTrack=m.state==='audio-error'?1:0;DebugLog.record('metadata',{state:clientTrack?'audio-client-fallback':'video-client-fallback',code:m.code||0});open(video.id,video.title,true,false,null,clientTrack,m.code||0);return;}
                if(bothDeadHost&&!hostFallbackUsed&&tryFormatFallback(video,m.state==='audio-error'?1:0,m.code))return;
            }
            if (m.code === -12 && (m.state === 'video-append-error' || m.state === 'audio-append-error')) {
                if (tryFormatFallback(video, m.state === 'audio-append-error' ? 1 : 0, m.code)) return;
                if (video && !video.isLive && currentPair && streamRefreshes < 1) {
                    streamRefreshes++;
                    DebugLog.record('metadata', {state: m.state === 'audio-append-error' ? 'audio-append-retry' : 'video-append-retry', code: m.code});
                    var wantAppendPaused = paused && resumeAt === null;
                    if (resumeAt === null && position > 0) { resumeAt = position; resumePaused = paused; }
                    generation++; command('stop'); start(video, currentPair);
                    if (wantAppendPaused && resumeAt === null) { paused = true; command('pause'); syncPause(); }
                    return;
                }
            }
            if (m.state.indexOf('error')>=0 || m.state==='invalid-url' || m.state==='unavailable' || m.state.indexOf('unsupported')===0) { if(suspendPreloading&&!nativePlayable&&activeSuspendItem){command('stop');restoreSuspendedUi(activeSuspendItem);return;} fail('Плеер: '+m.state+' ('+m.code+')'); return; }
            if (m.state==='seeking') seeking = true;
            if (m.state==='seek-complete') { seeking = false;autoResumeSeek=false;clearTimeout(seekGuard);seekGuard=null;clearSeekPreview();el('time').textContent=video&&video.isLive?clock(position)+' · Прямой эфир':clock(position)+' / '+clock(duration);el('progress').style.width=(video&&video.isLive?100:duration?Math.min(100,position/duration*100):0)+'%';if(suspendPreloading){suspendPreloading=false;activeSuspendItem=null;if(resumeHudDelay){showHud(false,resumeHudDelay);resumeHudDelay=0;}try{el('seek-bar').focus();}catch(e){}} }
            if (m.state==='ended') { ended(); return; }
            rememberResume();
            el('play-state').textContent = autoResumeSeek ? t('Загрузка…') : seeking ? 'Перемотка…' : paused ? awaitSeekResume?'Пауза · OK — продолжить':'Пауза' : m.state==='playing' ? '' : (launchPending ? stageLabel('buffering', launchStart ? Math.floor((Date.now() - launchStart) / 1000) : 0) : 'Буферизация…');
            if (m.state==='playing' && (!video || !video.isLive) && seekTarget===null && resumeAt===null) sb.tick(position,duration,seeking);
        }
    }
    el('native-container').addEventListener('message',function (e) { receive(e.data); },true);
    function moduleFailed(msg){moduleReady=false;nativeReady=false;DebugLog.record('module-error');NativeNet.attach(null);if(playing||el('home').hidden)fail(msg);else status(msg);}
    el('native-container').addEventListener('error',function () { moduleFailed(playing||el('home').hidden?'Нативный модуль завершился. Диагностика сохранена.':'Не удалось загрузить нативный модуль'); },true);
    el('native-container').addEventListener('crash',function(){moduleFailed('Сбой нативного модуля. Диагностика сохранена.');},true);
    native = document.createElement('embed'); native.id = 'native'; native.type = 'application/x-nacl'; native.width = 1920; native.height = 1080;
    NativeNet.attach(native); native.src = 'player.nmf'; el('native-container').appendChild(native);
    try { ['MediaPlayPause','MediaPlay','MediaPause','MediaRewind','MediaFastForward','ColorF2Yellow','Info'].forEach(function (key) { tizen.tvinputdevice.registerKey(key); }); } catch (e) { /* Desktop has no TV API. */ }
    document.addEventListener('visibilitychange', onVisibilityChange);
    if (typeof document.hidden === 'undefined') document.addEventListener('webkitvisibilitychange', onVisibilityChange);
    if (root.ScreenSaver) {
        ScreenSaver.configure(playerSettings);
        ScreenSaver.init({
            isIdleEligible: function () { return !loading && !(playing && !paused && !suspendedVideo); }
        });
    }
    root.omegaOpen = open;
}(this));
