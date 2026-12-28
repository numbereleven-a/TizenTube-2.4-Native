(function (root) {
    'use strict';
    var W = 160, H = 90;
    var FRAME_MS = 83;       // ~12 fps: smooth liquid motion, minimal ARM CPU load
    var SHIFT_MS = 15000;    // Periodic gentle pixel-shift for Home UI without constant 60fps blur re-compositing
    var DEEP_START_MS = 20 * 60 * 1000;
    var DEEP_RAMP_MS = 5 * 60 * 1000;
    var VALID_STYLES = ['marble', 'aurora', 'nebula', 'prism'];
    var VALID_DELAYS = [5, 10, 15, 20, 30, 60];
    var BASE_ALPHA = { marble: 0.72, aurora: 0.70, nebula: 0.84, prism: 0.62 };

    // Precomputed 1024-entry sine LUT avoids per-pixel trig overhead on TV ARM CPU.
    var SIN = new Array(1024);
    for (var si = 0; si < 1024; si++) SIN[si] = Math.sin(si * 6.283185307179586 / 1024);
    function fsin(x) { return SIN[((x * 162.974661726) | 0) & 1023]; }
    function fcos(x) { return SIN[(((x * 162.974661726) | 0) + 256) & 1023]; }

    var enabled = true;
    var delayMin = 20;
    var style = 'marble';
    var active = false;
    var preview = false;
    var shownAt = 0;
    var animTime = 0;
    var lastShiftAt = 0;
    var shiftStep = 0;
    var idleTimer = null;
    var frameTimer = null;
    var hideTimer = null;
    var swallowKey = null;
    var swallowUntil = 0;
    var swallowPointerUntil = 0;
    var hooks = {};
    var mounted = false;
    var overlayEl = null;
    var canvasEl = null;
    var ctx = null;
    var imgData = null;

    function el(id) { return document.getElementById(id); }

    function isHidden() {
        if (typeof document.hidden === 'boolean') return document.hidden;
        if (typeof document.webkitHidden === 'boolean') return document.webkitHidden;
        return false;
    }

    function canActivate() {
        if (isHidden()) return false;
        if (hooks.isIdleEligible && !hooks.isIdleEligible()) return false;
        return true;
    }

    function addClass(node, name) {
        if (!node) return;
        var cls = node.className || '';
        if ((' ' + cls + ' ').indexOf(' ' + name + ' ') < 0) node.className = (cls ? cls + ' ' : '') + name;
    }

    function removeClass(node, name) {
        if (!node || !node.className) return;
        node.className = (' ' + node.className + ' ').replace(' ' + name + ' ', ' ').replace(/^\s+|\s+$/g, '');
    }

    function clearIdleTimer() {
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    }

    function clearAnim() {
        if (frameTimer) { clearInterval(frameTimer); frameTimer = null; }
    }

    function scheduleIdle() {
        clearIdleTimer();
        if (!enabled || active || !canActivate()) return;
        idleTimer = setTimeout(function () {
            idleTimer = null;
            if (enabled && !active && canActivate()) show(false);
        }, delayMin * 60000);
    }

    function ensureCanvas() {
        if (!overlayEl) overlayEl = el('screensaver');
        if (!canvasEl) canvasEl = el('screensaver-canvas');
        if (canvasEl && !ctx && canvasEl.getContext) {
            ctx = canvasEl.getContext('2d');
            if (ctx && ctx.createImageData) imgData = ctx.createImageData(W, H);
        }
        return !!(overlayEl && ctx && imgData);
    }

    function applyShift(nowMs, force) {
        var home = el('home');
        if (!home || home.hidden) return;
        if (!force && nowMs - lastShiftAt < SHIFT_MS) return;
        lastShiftAt = nowMs;
        shiftStep++;
        var sx = Math.round(fsin(shiftStep * 1.13) * 14);
        var sy = Math.round(fcos(shiftStep * 0.79) * 9);
        var tf = 'scale(1.03) translate3d(' + sx + 'px,' + sy + 'px,0)';
        home.style.webkitTransform = tf;
        home.style.transform = tf;
    }

    function renderFrame() {
        if (!active || isHidden() || !ensureCanvas()) return;
        animTime += 0.08;
        var nowMs = Date.now();
        var deep = 0;
        if (!preview && shownAt && nowMs - shownAt > DEEP_START_MS) {
            deep = Math.min(1, (nowMs - shownAt - DEEP_START_MS) / DEEP_RAMP_MS);
        }
        var baseA = (BASE_ALPHA[style] || 0.72) + 0.16 * deep;
        if (baseA > 0.94) baseA = 0.94;
        var lumScale = 1 - 0.38 * deep;
        var t = animTime;
        var d = imgData.data;
        var idx = 0;
        var y, x, ny, nx, r, g, b, a;

        for (y = 0; y < H; y++) {
            ny = y / H;
            for (x = 0; x < W; x++) {
                nx = x / W;
                r = 0; g = 0; b = 0; a = baseA;
                if (style === 'marble') {
                    var wx = nx * 3.1 + fsin(ny * 3.6 + t * 0.35) * 0.65 + fcos((nx + ny) * 2.4 - t * 0.23) * 0.45;
                    var wy = ny * 2.4 + fcos(nx * 3.4 - t * 0.29) * 0.65 + fsin((nx - ny) * 2.8 + t * 0.19) * 0.45;
                    var vein = fsin(wx * 2.6 + fsin(wy * 2.9 + t * 0.27) * 1.4);
                    var av = vein < 0 ? -vein : vein;
                    var ridge = av * (1.35 - 0.35 * av);
                    var hue = (wx * 0.35 + wy * 0.25 + t * 0.08) * 6.283185;
                    var c1 = 0.5 + 0.5 * fsin(hue);
                    var c2 = 0.5 + 0.5 * fsin(hue + 2.094);
                    var c3 = 0.5 + 0.5 * fsin(hue + 4.188);
                    var lum = (16 + ridge * 76) * lumScale;
                    r = lum * (0.35 + 0.65 * c1);
                    g = lum * (0.35 + 0.65 * c2);
                    b = lum * (0.45 + 0.55 * c3);
                    a = baseA - 0.13 + ridge * 0.24;
                } else if (style === 'aurora') {
                    var w1 = fsin(nx * 4.5 + ny * 1.8 - t * 0.42 + fsin(ny * 3.0 + t * 0.25));
                    var w2 = fcos(nx * 3.2 - ny * 2.6 + t * 0.31);
                    var band = (0.55 + 0.45 * w1) * (0.55 + 0.45 * w2);
                    if (band < 0) band = 0;
                    var sh = t * 0.18 + nx * 1.6;
                    r = (12 + band * (52 + 52 * (0.5 + 0.5 * fsin(sh + 4.2)))) * lumScale;
                    g = (15 + band * (82 + 42 * (0.5 + 0.5 * fsin(sh + 0.4)))) * lumScale;
                    b = (24 + band * (92 + 38 * (0.5 + 0.5 * fsin(sh + 2.0)))) * lumScale;
                    a = baseA - 0.08 + band * 0.22;
                } else if (style === 'nebula') {
                    var p1 = fsin(nx * 2.5 + t * 0.22) * fcos(ny * 2.2 - t * 0.19);
                    var p2 = fsin((nx * 1.8 - ny * 2.4) + t * 0.27 + p1 * 1.5);
                    var cloud = 0.5 + 0.5 * p2;
                    var glow = cloud * cloud;
                    var hs = t * 0.12 + nx * 0.9 + ny * 0.7;
                    r = (8 + glow * (70 + 38 * fsin(hs))) * lumScale;
                    g = (7 + glow * (36 + 28 * fsin(hs + 2.1))) * lumScale;
                    b = (13 + glow * (74 + 36 * fsin(hs + 4.0))) * lumScale;
                    a = baseA - 0.04 + (1 - glow) * 0.11;
                } else {
                    var pw1 = fsin(nx * 5.2 + t * 0.45) + fcos(ny * 4.1 - t * 0.36);
                    var pw2 = fsin((nx + ny) * 3.8 - t * 0.28);
                    var m = 0.5 + 0.175 * pw1 + 0.25 * pw2;
                    var ph = m * 4.5 + t * 0.35;
                    r = (26 + 50 * (0.5 + 0.5 * fsin(ph))) * lumScale;
                    g = (28 + 50 * (0.5 + 0.5 * fsin(ph + 2.1))) * lumScale;
                    b = (34 + 54 * (0.5 + 0.5 * fsin(ph + 4.2))) * lumScale;
                    a = baseA - 0.10 + m * 0.18;
                }
                if (a < 0.40) a = 0.40;
                if (a > 0.96) a = 0.96;
                d[idx++] = r < 0 ? 0 : (r > 255 ? 255 : r | 0);
                d[idx++] = g < 0 ? 0 : (g > 255 ? 255 : g | 0);
                d[idx++] = b < 0 ? 0 : (b > 255 ? 255 : b | 0);
                d[idx++] = (a * 255) | 0;
            }
        }
        ctx.putImageData(imgData, 0, 0);
        applyShift(nowMs, false);
    }

    function show(isPreview) {
        if (!isPreview && (!enabled || !canActivate())) return false;
        if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
        clearIdleTimer();
        active = true;
        preview = !!isPreview;
        shownAt = Date.now();
        lastShiftAt = 0;

        var home = el('home');
        if (home && !home.hidden) {
            addClass(home, 'screensaver-blur');
            removeClass(document.body, 'screensaver-video-active');
        } else {
            addClass(document.body, 'screensaver-video-active');
        }

        if (ensureCanvas()) {
            overlayEl.hidden = false;
            renderFrame();
            applyShift(shownAt, true);
            addClass(overlayEl, 'visible');
            clearAnim();
            frameTimer = setInterval(renderFrame, FRAME_MS);
        } else if (overlayEl) {
            overlayEl.hidden = false;
            addClass(overlayEl, 'visible');
        }
        if (hooks.onShow) hooks.onShow(preview);
        return true;
    }

    function hide(immediate) {
        if (!active) return;
        active = false;
        preview = false;
        clearAnim();
        var home = el('home');
        if (home) {
            removeClass(home, 'screensaver-blur');
            if (home.style) { home.style.webkitTransform = ''; home.style.transform = ''; }
        }
        removeClass(document.body, 'screensaver-video-active');
        if (overlayEl) {
            removeClass(overlayEl, 'visible');
            if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
            if (immediate) {
                overlayEl.hidden = true;
            } else {
                hideTimer = setTimeout(function () {
                    hideTimer = null;
                    if (!active && overlayEl) overlayEl.hidden = true;
                }, 450);
            }
        }
        if (hooks.onHide) hooks.onHide();
        scheduleIdle();
    }

    function swallowEvent(e) {
        if (e.preventDefault) e.preventDefault();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        if (e.stopPropagation) e.stopPropagation();
    }

    function onKeyDown(e) {
        if (active) {
            swallowKey = typeof e.keyCode === 'number' ? e.keyCode : -1;
            swallowUntil = Date.now() + 1200;
            swallowEvent(e);
            if (preview && Date.now() - shownAt < 350) return;
            hide(false);
            return;
        }
        if (swallowKey !== null && Date.now() >= swallowUntil) swallowKey = null;
        scheduleIdle();
    }

    function onKeyUp(e) {
        if (swallowKey !== null) {
            var match = (typeof e.keyCode === 'number' && e.keyCode === swallowKey);
            if (match || Date.now() < swallowUntil) {
                if (match) swallowKey = null;
                swallowEvent(e);
                return;
            }
            swallowKey = null;
        }
    }

    function onKeyPress(e) {
        if (swallowKey !== null && Date.now() < swallowUntil) swallowEvent(e);
    }

    function onPointer(e) {
        if (active) {
            swallowPointerUntil = Date.now() + 600;
            swallowEvent(e);
            hide(false);
            return;
        }
        scheduleIdle();
    }

    function onClick(e) {
        if (active || Date.now() < swallowPointerUntil) {
            swallowEvent(e);
            if (active) {
                swallowPointerUntil = Date.now() + 600;
                hide(false);
            }
        }
    }

    function onVisibility() {
        if (isHidden()) {
            clearIdleTimer();
            if (active) hide(true);
            else clearAnim();
        } else {
            scheduleIdle();
        }
    }

    function mountListeners() {
        if (mounted || typeof document.addEventListener !== 'function') return;
        mounted = true;
        document.addEventListener('keydown', onKeyDown, true);
        document.addEventListener('keyup', onKeyUp, true);
        document.addEventListener('keypress', onKeyPress, true);
        document.addEventListener('mousedown', onPointer, true);
        document.addEventListener('click', onClick, true);
        document.addEventListener('visibilitychange', onVisibility, false);
        if (typeof document.hidden === 'undefined') document.addEventListener('webkitvisibilitychange', onVisibility, false);
    }

    root.ScreenSaver = {
        init: function (options) {
            hooks = options || {};
            mountListeners();
            scheduleIdle();
        },
        configure: function (settings) {
            if (!settings) return;
            enabled = settings.screensaver !== false;
            delayMin = VALID_DELAYS.indexOf(settings.screensaverDelay) >= 0 ? settings.screensaverDelay : 20;
            style = VALID_STYLES.indexOf(settings.screensaverStyle) >= 0 ? settings.screensaverStyle : 'marble';
            if (!enabled && active && !preview) hide(false);
            else if (active) renderFrame();
            else scheduleIdle();
        },
        activity: function () {
            if (!active) scheduleIdle();
        },
        sync: function () {
            if (active && !preview && !canActivate()) hide(false);
            else if (!active) scheduleIdle();
        },
        show: show,
        hide: hide,
        isActive: function () { return active; }
    };
}(this));
