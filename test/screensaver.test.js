'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup(opts = {}) {
    const listeners = {};
    const timers = [];
    const intervals = [];
    let nextTimer = 1, nextInt = 1, now = 100000;
    let putCalls = 0;

    function mkEl(id) {
        return {
            id,
            hidden: id === 'screensaver',
            className: '',
            style: {},
            getContext() {
                return {
                    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
                    putImageData: () => { putCalls++; }
                };
            }
        };
    }

    const nodes = {
        home: mkEl('home'),
        screensaver: mkEl('screensaver'),
        'screensaver-canvas': mkEl('screensaver-canvas')
    };
    const body = { className: '' };
    const document = {
        hidden: false,
        body,
        getElementById: id => nodes[id] || null,
        addEventListener(type, fn, capture) {
            (listeners[type] || (listeners[type] = [])).push({ fn, capture: !!capture });
        }
    };

    const DateMock = { now: () => now };
    const c = {
        document,
        Date: DateMock,
        Math,
        Array,
        setTimeout(fn, ms) {
            const t = { id: nextTimer++, fn, ms, at: now + ms, cleared: false };
            timers.push(t);
            return t.id;
        },
        clearTimeout(id) {
            const t = timers.find(x => x.id === id);
            if (t) t.cleared = true;
        },
        setInterval(fn, ms) {
            const it = { id: nextInt++, fn, ms, cleared: false };
            intervals.push(it);
            return it.id;
        },
        clearInterval(id) {
            const it = intervals.find(x => x.id === id);
            if (it) it.cleared = true;
        }
    };

    vm.createContext(c);
    vm.runInContext(fs.readFileSync('app/screensaver.js', 'utf8'), c);

    function dispatch(type, keyCode) {
        let prevented = false, stopped = false;
        const ev = {
            keyCode,
            preventDefault() { prevented = true; },
            stopImmediatePropagation() { stopped = true; },
            stopPropagation() { stopped = true; }
        };
        for (const h of (listeners[type] || [])) {
            h.fn(ev);
            if (stopped) break;
        }
        return { prevented, stopped };
    }

    function runTimers(ms) {
        now += ms;
        let ran = true;
        while (ran) {
            ran = false;
            for (const t of timers) {
                if (!t.cleared && t.at <= now) {
                    t.cleared = true;
                    t.fn();
                    ran = true;
                }
            }
        }
    }

    return {
        c, nodes, body, document, timers, intervals, dispatch, runTimers,
        advance: ms => { now += ms; },
        getPutCalls: () => putCalls
    };
}

test('ScreenSaver triggers after idle delay, blurs home, hides video HUD on pause, and swallows wake keydown+keyup', () => {
    const s = setup();
    let eligible = true;
    s.c.ScreenSaver.configure({ screensaver: true, screensaverDelay: 20, screensaverStyle: 'marble' });
    s.c.ScreenSaver.init({ isIdleEligible: () => eligible });

    // Does not trigger before 20 minutes
    s.runTimers(19 * 60000);
    assert.equal(s.c.ScreenSaver.isActive(), false);

    // Triggers at 20 minutes on Home UI
    s.runTimers(60000);
    assert.equal(s.c.ScreenSaver.isActive(), true);
    assert.equal(s.nodes.screensaver.hidden, false);
    assert.match(s.nodes.screensaver.className, /\bvisible\b/);
    assert.match(s.nodes.home.className, /\bscreensaver-blur\b/);
    assert.ok(s.getPutCalls() >= 1);

    // First keydown (OK = 13) ONLY dismisses screensaver and is swallowed, along with its keyup!
    const kd = s.dispatch('keydown', 13);
    assert.equal(kd.prevented, true);
    assert.equal(kd.stopped, true);
    assert.equal(s.c.ScreenSaver.isActive(), false);
    assert.equal(s.nodes.home.className, '');
    const ku = s.dispatch('keyup', 13);
    assert.equal(ku.prevented, true);
    assert.equal(ku.stopped, true);

    // Next normal keydown is NOT swallowed
    const kd2 = s.dispatch('keydown', 40);
    assert.equal(kd2.prevented, false);
    assert.equal(kd2.stopped, false);

    // During active video playback (eligible=false), never triggers even after 60 min
    eligible = false;
    s.nodes.home.hidden = true;
    s.c.ScreenSaver.sync();
    s.runTimers(60 * 60000);
    assert.equal(s.c.ScreenSaver.isActive(), false);

    // When video is paused (eligible=true, home hidden), triggers after 20 min and adds video-active class to hide HUD/pause icon
    eligible = true;
    s.c.ScreenSaver.sync();
    s.runTimers(20 * 60000);
    assert.equal(s.c.ScreenSaver.isActive(), true);
    assert.match(s.body.className, /\bscreensaver-video-active\b/);

    // Dismissing on paused video removes video-active class without letting Play/Pause reach app.js
    const wakeVideo = s.dispatch('keydown', 10252);
    assert.equal(wakeVideo.stopped, true);
    assert.equal(s.c.ScreenSaver.isActive(), false);
    assert.equal(s.body.className, '');
});

test('ScreenSaver supports all 4 styles, preview repeat guard, disable toggle, and visibilitychange pause', () => {
    const s = setup();
    s.c.ScreenSaver.init({ isIdleEligible: () => true });

    // All 4 styles render frames cleanly
    for (const st of ['marble', 'aurora', 'nebula', 'prism']) {
        s.c.ScreenSaver.configure({ screensaver: true, screensaverDelay: 5, screensaverStyle: st });
        assert.equal(s.c.ScreenSaver.show(true), true);
        assert.equal(s.c.ScreenSaver.isActive(), true);
        // Key repeat within 350ms of preview open is swallowed without closing preview
        const quick = s.dispatch('keydown', 13);
        assert.equal(quick.stopped, true);
        assert.equal(s.c.ScreenSaver.isActive(), true);
        // After 400ms, keydown cleanly closes preview
        s.advance(400);
        const dismiss = s.dispatch('keydown', 10009);
        assert.equal(dismiss.stopped, true);
        assert.equal(s.c.ScreenSaver.isActive(), false);
    }

    // Disabling screensaver prevents idle trigger
    s.c.ScreenSaver.configure({ screensaver: false, screensaverDelay: 5, screensaverStyle: 'marble' });
    s.runTimers(30 * 60000);
    assert.equal(s.c.ScreenSaver.isActive(), false);

    // Visibility hidden hides active screensaver cleanly and stops timer until visible again
    s.c.ScreenSaver.configure({ screensaver: true, screensaverDelay: 5, screensaverStyle: 'marble' });
    s.runTimers(5 * 60000);
    assert.equal(s.c.ScreenSaver.isActive(), true);
    s.document.hidden = true;
    s.dispatch('visibilitychange', 0);
    assert.equal(s.c.ScreenSaver.isActive(), false);
    assert.equal(s.nodes.screensaver.hidden, true);

    // Pointer mousedown dismisses screensaver and swallows the subsequent click
    s.document.hidden = false;
    s.dispatch('visibilitychange', 0);
    s.runTimers(5 * 60000);
    assert.equal(s.c.ScreenSaver.isActive(), true);
    const md = s.dispatch('mousedown', 0);
    assert.equal(md.stopped, true);
    assert.equal(s.c.ScreenSaver.isActive(), false);
    const clk = s.dispatch('click', 0);
    assert.equal(clk.stopped, true);
});
