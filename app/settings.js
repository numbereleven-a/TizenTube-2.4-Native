(function(root){
    'use strict';
    function el(id){return document.getElementById(id);}
    function t(value){return root.I18n?I18n.text(value):value;}
    var page='main',rows=[],selected=0,host,heading,description,notice,choiceBack;
    function focus(index){selected=Math.max(0,Math.min(rows.length-1,index));var b=host.children[selected];if(b){b.focus();if(b.scrollIntoViewIfNeeded)b.scrollIntoViewIfNeeded(false);description.textContent=t(rows[selected].description||'');}}
    function row(label,action,description){rows.push({label:label,action:action,description:description});}
    function render(title){heading.textContent=t(title);host.textContent='';description.textContent='';rows.forEach(function(r,index){var b=document.createElement('button');b.type='button';b.textContent=t(r.label);b.onclick=function(){r.action();};b.onfocus=function(){selected=index;description.textContent=t(r.description||'');};host.appendChild(b);});focus(0);}
    function label(value){return value?'Включено':'Отключено';}
    function goBack(){if(page==='choice'||page==='qr'||page==='confirm')choiceBack();else if(page==='history')privacy();else if(page==='diagnostics')diagnosticsMenu();else main();}
    function choose(title,key,options,help){if(page!=='choice')choiceBack=page==='playback'?playback:page==='interface'?interfaceSettings:page==='sponsor'?sponsor:page==='privacy'?privacy:page==='diagnostics-menu'?diagnosticsMenu:main;page='choice';rows=[];row('Назад',choiceBack);options.forEach(function(o){row((playerSettings[key]===o[0]?'✓ ':'')+o[1],function(){var old=playerSettings[key];playerSettings[key]=o[0];if(!saveSettings()){playerSettings[key]=old;return;}if(root.syncCaptionStyle)root.syncCaptionStyle();if(root.syncScreenSaver&&(key==='screensaver'||key==='screensaverDelay'||key==='screensaverStyle'))root.syncScreenSaver();if(key==='diagnostics'&&root.DebugLog&&DebugLog.setEnabled)DebugLog.setEnabled(playerSettings.diagnostics);if(key==='language'){location.reload();return;}choose(title,key,options,help);focus(options.indexOf(o)+1);},help);});render(title);description.textContent=t(help||'');}
    function toggle(title,key,help){choose(title,key,[[true,'Включено'],[false,'Отключено']],help);}
    function confirmation(title,help,action,cancel){page='confirm';choiceBack=cancel||main;rows=[];row('Отмена',choiceBack,help);row('Подтвердить',action,help);render(title);description.textContent=t(help);}
    function accountHistory(title,help){page='history';rows=[];row('Назад',privacy);row('Открыть настройки Google по QR-коду',function(){qr('https://myactivity.google.com/product/youtube',title,help);},help);render(title);description.textContent=t(help);}
    function qr(url,title,help,back,details){
        clean();page='qr';choiceBack=back||privacy;row('Назад',choiceBack,help);render(title);
        notice.textContent=details||url;notice.hidden=false;
        var code=qrcode(0,'M');code.addData(url);code.make();var canvas=el('settings-qr'),ctx=canvas.getContext('2d'),count=code.getModuleCount(),scale=Math.floor(360/(count+8)),offset=Math.floor((360-count*scale)/2);
        canvas.hidden=false;canvas.width=canvas.height=360;ctx.fillStyle='#fff';ctx.fillRect(0,0,360,360);ctx.fillStyle='#000';for(var y=0;y<count;y++)for(var x=0;x<count;x++)if(code.isDark(y,x))ctx.fillRect(offset+x*scale,offset+y*scale,scale,scale);
    }
    function clean(){rows=[];notice.hidden=true;notice.scrollTop=0;el('settings-qr').hidden=true;var layout=el('settings-layout');if(layout)layout.className='';}
    function about(index){
        clean();page='about';
        var wallet='UQCPR4mSZ_FgQ54Ng-0pHg8ZuBA3OtPQFccw9CKCyFGWBPFU';
        var project='https://github.com/numbereleven-a/TizenTube-2.4-Native';
        var boosty='https://boosty.to/numbereleven';
        var thanks=t('Спасибо за поддержку!');
        var title=el('app-version').textContent;
        function link(label,url,help,details){
            var i=rows.length;
            row(label,function(){qr(url,label,help,function(){about(i);},details);},title);
        }
        row('Назад',main,title);
        link('Проект на GitHub',project,'Отсканируйте QR-код, чтобы открыть исходный код и новые версии приложения.');
        link('Поддержать на Boosty',boosty,'Отсканируйте QR-код, чтобы открыть Boosty.',boosty+'\n\n'+thanks);
        link('Telegram Wallet · USDT в сети TON','ton://transfer/'+wallet,'Для перевода USDT выберите сеть TON и проверьте адрес получателя.',wallet+'\n\n'+thanks);
        render('О приложении');focus(index||1);
        notice.hidden=false;
        notice.textContent=t('Плеер YouTube для телевизоров Samsung с Tizen 2.4.')+'\n\n'+
            t('Аппаратное декодирование Samsung ESPlayer, H.264 и VP9. Поддержка SponsorBlock, субтитров и нескольких аккаунтов.')+'\n\n'+
            t('Если проект оказался полезен, вы можете поддержать его дальнейшее развитие.');
    }
    function privacy(){clean();page='privacy';row('Назад',main);
        row('Не записывать историю просмотра · '+label(playerSettings.pauseWatchHistory),function(){toggle('Не записывать историю просмотра','pauseWatchHistory','Не отправлять новые просмотры из этого приложения в историю YouTube. На других устройствах настройка не меняется.');});
        row('История поиска в Google',function(){accountHistory('История поиска','Поисковые запросы не отправляются в историю аккаунта Google. Последние запросы сохраняются в текущем профиле на телевизоре.');});
        var localHelp='Удалить запросы и позиции продолжения текущего профиля на этом телевизоре. История Google не изменится.';
        row('Очистить локальную историю',function(){confirmation('Очистить локальную историю',localHelp,function(){
            try{root.clearLocalHistory();privacy();description.textContent=t('Локальная история очищена.');}
            catch(e){description.textContent=t('Не удалось очистить локальную историю.');}
        },privacy);},localHelp);
        row('Очистить историю просмотра',function(){accountHistory('Очистить историю просмотра','Отсканируйте QR-код, выберите нужный аккаунт Google и удалите историю YouTube. Удаление затронет аккаунт на всех устройствах. Локальные позиции продолжения здесь не удаляются.');});
        row('Очистить историю поиска',function(){accountHistory('Очистить историю поиска','Отсканируйте QR-код и удалите поисковые запросы в настройках истории YouTube. Проверьте выбранный аккаунт Google перед удалением.');});
        row('История аккаунта на всех устройствах',function(){qr('https://myactivity.google.com/activitycontrols/youtube','История аккаунта','Отсканируйте QR-код для изменения записи истории просмотра и поиска в аккаунте Google на всех устройствах.');});render('История и конфиденциальность');
    }
    function sponsor(){clean();page='sponsor';row('Назад',main);
        row('SponsorBlock · '+label(playerSettings.sponsor),function(){toggle('SponsorBlock','sponsor','Автоматически пропускать выбранные категории фрагментов.');});
        var categories=[['sponsor','Рекламные интеграции'],['selfpromo','Самореклама'],['interaction','Просьбы подписаться и поставить лайк'],['intro','Заставки'],['outro','Концовки'],['preview','Повторы и анонсы'],['filler','Отступления от темы'],['music_offtopic','Немузыкальные части клипов']];
        categories.forEach(function(c){var checked=playerSettings.sponsorCategories.indexOf(c[0])>=0;row((checked?'✓ ':'○ ')+c[1],function(){var before=playerSettings.sponsorCategories.slice(),at=playerSettings.sponsorCategories.indexOf(c[0]);if(at<0)playerSettings.sponsorCategories.push(c[0]);else playerSettings.sponsorCategories.splice(at,1);if(!saveSettings())playerSettings.sponsorCategories=before;sponsor();focus(categories.indexOf(c)+2);},'Выбранные категории будут пропускаться автоматически.');});
        row('Метки на шкале · '+label(playerSettings.sponsorMarkers),function(){toggle('Метки на шкале','sponsorMarkers','Показывать цветные фрагменты SponsorBlock на шкале перемотки.');});
        row('Уведомление о пропуске · '+label(playerSettings.sponsorNotice),function(){toggle('Уведомление о пропуске','sponsorNotice','Показывать сообщение при автоматическом пропуске.');});render('Настройки SponsorBlock');
    }
    function accounts(){clean();page='accounts';row('Назад',main);Auth.accounts().forEach(function(a,index){row((a.active?'✓ ':'')+(a.name||a.handle||t('Аккаунт')+' '+(index+1)),function(){Auth.select(a.key);Shell.select('account');},a.handle);});row('Добавить аккаунт по QR-коду',function(){Shell.addAccount();});if(Auth.signedIn())row('Выйти из текущего аккаунта',function(){confirmation('Выйти из текущего аккаунта','Другие сохранённые аккаунты останутся на телевизоре.',function(){Auth.signOut();Shell.select('account');});});render('Аккаунты');}
    var audioLabels={auto:'По языку интерфейса',original:'Оригинал',ru:'Русский',en:'English',uk:'Українська',de:'Deutsch',fr:'Français',es:'Español',it:'Italiano',pt:'Português',pl:'Polski',tr:'Türkçe'};
    var captionSizeLabels={small:'Маленький',medium:'Обычный',large:'Крупный'};
    var quicLabels={off:'Отключён (только TCP+TLS)',fallback:'Резервный (после TCP+TLS)',prefer:'Приоритетный (с откатом на TCP+TLS)',only:'Только QUIC (без TCP+TLS)'};
    var screensaverLabels={marble:'Мраморный туман',aurora:'Северное сияние',nebula:'Тёмная лава',prism:'Дымка-призма'};
    function playback(){clean();page='playback';row('Назад',main);
        row('Автовоспроизведение следующего видео · '+label(playerSettings.autoplay),function(){toggle('Автовоспроизведение следующего видео','autoplay','Сразу после окончания ролика воспроизводить следующее видео, предложенное YouTube.');});
        row('Кодек · '+(playerSettings.codec==='vp9'?'VP9':'H.264'),function(){choose('Кодек','codec',[['h264','H.264'],['vp9','VP9']],'Предпочтительный аппаратный видеокодек. VP9 позволяет смотреть 1440p и 4K.');});
        row('Качество · '+playerSettings.height+'p',function(){choose('Качество','height',[[720,'720p'],[1080,'1080p'],[1440,'1440p'],[2160,'2160p · 4K']],'Максимальное разрешение при открытии видео.');});
        row('Аудиодорожка · '+(audioLabels[playerSettings.audioTrack]||'По языку интерфейса'),function(){choose('Аудиодорожка','audioTrack',[
            ['auto','По языку интерфейса'],['original','Оригинал'],['ru','Русский'],['en','English'],
            ['uk','Українська'],['de','Deutsch'],['fr','Français'],['es','Español'],
            ['it','Italiano'],['pt','Português'],['pl','Polski'],['tr','Türkçe']
        ],'Язык звука при открытии видео с несколькими дорожками. Если выбранного языка нет, включается оригинал.');});
        row('Размер субтитров · '+(captionSizeLabels[playerSettings.captionSize]||'Обычный'),function(){choose('Размер субтитров','captionSize',[['small','Маленький'],['medium','Обычный'],['large','Крупный']],'Размер текста субтитров на экране плеера.');});
        row('Фон субтитров · '+label(playerSettings.captionBg),function(){toggle('Фон субтитров','captionBg','Тёмная подложка за текстом субтитров для лучшей читаемости.');});
        row('Соединение TLS · '+playerSettings.tls,function(){choose('Соединение TLS','tls',[['auto','1.3 / 1.2 автоматически'],['1.3','TLS 1.3'],['1.2','TLS 1.2']],'Выбор версии TLS действует только для TCP. QUIC всегда использует TLS 1.3.');});
        row('QUIC / HTTP/3 · '+(quicLabels[playerSettings.quic]||quicLabels.off),function(){choose('QUIC / HTTP/3','quic',[['fallback',quicLabels.fallback],['prefer',quicLabels.prefer],['only',quicLabels.only],['off',quicLabels.off]],'QUIC работает через UDP для API и медиапотоков. В режиме «Только QUIC» превью ленты тоже загружаются через QUIC.');});
        row('После перемотки — пауза до OK · '+label(playerSettings.pauseAfterSeek),function(){toggle('После перемотки — пауза до OK','pauseAfterSeek','После ручной перемотки продолжать только по кнопке OK.');});
        render('Воспроизведение и сеть');
    }
    function interfaceSettings(){clean();page='interface';row('Назад',main);
        row('Рекомендации на этом устройстве · '+label(playerSettings.recommendations),function(){toggle('Рекомендации на этом устройстве','recommendations','Показывать рекомендованный контент на главной странице TizenTube-2.4-Native. Подписки и поиск останутся доступны.');});
        row('Язык · '+(playerSettings.language==='en'?'English':'Русский'),function(){choose('Язык','language',[['ru','Русский'],['en','English']],'Кнопки и текст приложения. После изменения приложение перезагрузится.');});
        var ssHelp='Мягкая переливающаяся заставка поверх статичного экрана (главная, пауза, настройки, QR-код). Первое нажатие любой кнопки только снимает защиту.';
        row('Защита экрана · '+label(playerSettings.screensaver!==false),function(){toggle('Защита экрана','screensaver',ssHelp);},ssHelp);
        var delay=playerSettings.screensaverDelay||20;
        row('Задержка защиты экрана · '+delay+' мин',function(){choose('Задержка защиты экрана','screensaverDelay',[[5,'5 мин'],[10,'10 мин'],[15,'15 мин'],[20,'20 мин'],[30,'30 мин'],[60,'60 мин']],'Время бездействия на статичном экране до включения защиты. Не срабатывает во время воспроизведения видео.');},'Время бездействия на статичном экране до включения защиты. Не срабатывает во время воспроизведения видео.');
        var ssStyle=playerSettings.screensaverStyle||'marble';
        row('Стиль защиты экрана · '+(screensaverLabels[ssStyle]||screensaverLabels.marble),function(){choose('Стиль защиты экрана','screensaverStyle',[['marble',screensaverLabels.marble],['aurora',screensaverLabels.aurora],['nebula',screensaverLabels.nebula],['prism',screensaverLabels.prism]],'Внешний вид заставки. Через 20 минут работы защита дополнительно затемняется.');},'Внешний вид заставки. Через 20 минут работы защита дополнительно затемняется.');
        row('Предпросмотр защиты экрана',function(){if(root.ScreenSaver)ScreenSaver.show(true);},'Запустить выбранную заставку прямо сейчас. Нажмите любую кнопку, чтобы вернуться.');
        render('Интерфейс');
    }
    function pad(str,len,right){str=String(str);while(str.length<len)str=right?str+' ':' '+str;return str;}
    function num(v){return Math.round(v*100)/100;}
    function formatDiagRow(e){
        var ts=typeof e.ms==='number'?pad((e.ms/1000).toFixed(1)+'s',7,false):'      -';
        var ev=pad(e.event||'',9,true),p=[];
        if(e.event==='network'&&typeof e.code==='number'&&(e.code===0||e.code===1))p.push(e.code===0?'v':'a');
        if(e.state)p.push(e.state);
        if(e.stage&&e.stage!==e.state)p.push(e.stage);
        if(e.reason)p.push(e.reason);
        if(e.endpoint)p.push('ep='+e.endpoint);
        if(typeof e.ok==='boolean')p.push(e.ok?'ok':'FAIL');
        if(typeof e.code==='number'&&e.code!==0&&!(e.event==='network'&&(e.code===0||e.code===1)))p.push('code='+e.code);
        if(typeof e.http==='number'&&e.http>0)p.push('http='+e.http);
        if(e.tls)p.push(e.tls);
        if(e.cdn)p.push('cdn='+e.cdn.toUpperCase().replace('-','>'));
        if(typeof e.launch==='number')p.push('l='+e.launch);
        if(typeof e.elapsed==='number')p.push('el='+num(e.elapsed)+'s');
        if(typeof e.duration==='number'){
            if(typeof e.position==='number')p.push('pos='+num(e.position)+'/'+num(e.duration));
            else p.push('dur='+num(e.duration)+'s');
        }else if(typeof e.position==='number')p.push('pos='+num(e.position));
        if(typeof e.videoAhead==='number')p.push('vA='+num(e.videoAhead));
        if(typeof e.audioAhead==='number')p.push('aA='+num(e.audioAhead));
        if(typeof e.offset==='number'&&e.offset>0)p.push('off='+e.offset);
        if(typeof e.queued==='number'&&e.queued>0)p.push('q='+e.queued);
        if(typeof e.inputBytes==='number'&&e.inputBytes>0)p.push('in='+e.inputBytes);
        if(typeof e.retries==='number'&&e.retries>0)p.push('r='+e.retries);
        if(typeof e.httpRetries==='number'&&e.httpRetries>0)p.push('hr='+e.httpRetries);
        if(typeof e.serverRetries==='number'&&e.serverRetries>0)p.push('sr='+e.serverRetries);
        if(typeof e.redirects==='number'&&e.redirects>0)p.push('red='+e.redirects);
        if(e.reused===true)p.push('reused');
        if(typeof e.cacheHit==='boolean')p.push(e.cacheHit?'hit':'miss');
        if(typeof e.total==='number')p.push((e.direct||0)+'/'+(e.sized||0)+'/'+e.total+' v='+(e.video||0)+' a='+(e.audio||0));
        if(typeof e.line==='number')p.push('line='+e.line);
        return ts+'  '+ev+(p.length?'  '+p.join(' '):'');
    }
    function formatDiagLog(items){
        var ver=(el('app-version')&&el('app-version').textContent)||'TizenTube-2.4-Native';
        var hdr=ver+' | '+(playerSettings.codec||'h264')+' '+(playerSettings.height||1080)+'p | tls:'+(playerSettings.tls||'auto')+' | quic:'+(playerSettings.quic||'off')+' | audio:'+(playerSettings.audioTrack||'auto')+' | '+(playerSettings.language||'ru')+' | diag:'+(playerSettings.diagnostics?'on':'off')+' | '+items.length;
        return [hdr].concat(items.slice().reverse().map(formatDiagRow)).join('\n');
    }
    function diagnosticsLog(){
        clean();page='diagnostics';
        var layout=el('settings-layout');if(layout)layout.className='wide-log';
        row('Назад',diagnosticsMenu);render('Диагностика');
        notice.hidden=false;notice.scrollTop=0;
        var items=root.DebugLog?DebugLog.read():[];
        notice.textContent=items.length?formatDiagLog(items):t('Записей диагностики нет.');
        description.textContent=t('Локальный журнал без адресов потоков, токенов и названий просмотренных видео. Сверху показаны последние события, ↓ ↑ — прокрутка.');
    }
    function diagnosticsMenu(){
        clean();page='diagnostics-menu';row('Назад',main);
        var logHelp='Включить запись локального журнала событий для поиска ошибок. По умолчанию отключено.';
        row('Запись диагностики · '+label(playerSettings.diagnostics),function(){toggle('Запись диагностики','diagnostics',logHelp);},logHelp);
        row('Открыть журнал',diagnosticsLog,'Локальный журнал без адресов потоков, токенов и названий просмотренных видео. Сверху показаны последние события, ↓ ↑ — прокрутка.');
        var clearHelp='Удалить все сохранённые записи локальной диагностики на этом телевизоре.';
        row('Очистить журнал',function(){confirmation('Очистить журнал',clearHelp,function(){
            try{if(root.DebugLog&&DebugLog.clear)DebugLog.clear();diagnosticsMenu();description.textContent=t('Журнал диагностики очищен.');}
            catch(e){description.textContent=t('Не удалось очистить журнал диагностики.');}
        },diagnosticsMenu);},clearHelp);
        render('Диагностика');
    }
    function main(){clean();page='main';
        row('О приложении',function(){about();},'Версия, проект на GitHub и способы поддержки разработки.');
        row('Воспроизведение и сеть',playback);row('Интерфейс',interfaceSettings);
        row('Аккаунты',accounts);row('История и конфиденциальность',privacy);row('Настройки SponsorBlock',sponsor);
        row('Диагностика · '+label(playerSettings.diagnostics),diagnosticsMenu,'Запись локального журнала событий и очистка сохранённых записей.');
        row('Сброс настроек',function(){confirmation('Сброс настроек','Будут удалены настройки приложения, все сохранённые аккаунты, позиции продолжения и локальная диагностика. История аккаунтов Google не удаляется.',function(){try{Auth.reset();location.reload();}catch(e){description.textContent=t('Не удалось выполнить сброс настроек');}});});
        render('Настройки');
    }
    root.SettingsUI={mount:function(){host=el('settings-options');heading=el('settings-heading');description=el('settings-description');notice=el('settings-notice');},open:main,accounts:accounts,focus:function(){focus(0);},key:function(key){
        if(!host||el('home').hidden||el('settings').hidden)return false;
        if(key===10009||key===27){if(page==='main')return false;goBack();return true;}
        if(!host.contains(document.activeElement))return false;
        if(key===13){if(rows[selected])rows[selected].action();return true;}
        if(page==='diagnostics'&&(key===38||key===40)){
            if(key===40){notice.scrollTop=(notice.scrollTop||0)+620;return true;}
            if((notice.scrollTop||0)>0){notice.scrollTop=Math.max(0,notice.scrollTop-620);return true;}
        }
        if(key===38||key===40){if(key===38&&selected===0){el('settings-button').focus();var sc=el('content');if(sc)sc.scrollTop=0;return true;}focus(selected+(key===38?-1:1));return true;}
        if(key===37){if(page==='main')return false;goBack();return true;}
        if(key===39){if(rows[selected])rows[selected].action();return true;}return false;
    }};
}(this));
