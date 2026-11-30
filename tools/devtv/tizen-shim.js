/* ============================================================
   tools/devtv/tizen-shim.js: a Tizen-like world for APL TV in a PC browser. Only for tools/devtv/server.js.
   Stands in for the TV's own "$WEBAPIS/webapis/webapis.js" and gives the page:
   - window.tizen: tvinputdevice (registerKey), application (the running app, launch and service calls), ApplicationControl;
   - window.webapis: avplay (AVPlay's states, calls and callbacks over an HTML <video>), productinfo, network;
   - the remote's keys on the keyboard (G = Guide, I = Info…) and an on-screen remote (F9);
   - the 1920x1080 page scaled to the window;
   - a test playlist already added (once), ?reset=1 to start clean, ?noseed=1 to add nothing.
   It is as faithful as a <video> allows: AVPlay refuses a call in the wrong state (InvalidStateError), as the TV does.
   What it cannot show: the real decoder (codecs, 4K), the TV's memory and speed, the real remote.
   ============================================================ */
(function (global) {
    "use strict";

    var q = new URLSearchParams(global.location.search);

    /* ---------- a fresh start / the test playlist ---------- */
    if (q.get("reset") === "1") {
        try { Object.keys(global.localStorage).filter(function (k) { return k.indexOf("apltv") === 0; }).forEach(function (k) { global.localStorage.removeItem(k); }); } catch (e) {}
        try { global.indexedDB.deleteDatabase("apltv"); } catch (e) {}
    }
    if (q.get("noseed") !== "1") {
        try {
            var cur = JSON.parse(global.localStorage.getItem("apltv.sources") || "null");
            if (!cur || !cur.length) {
                // the first-run "Playlist setup" question is answered (it would take the first OK): ?setup=1 keeps it
                var prefs = JSON.parse(global.localStorage.getItem("apltv.prefs") || "{}");
                if (q.get("setup") !== "1" && prefs.setupDone === undefined) { prefs.setupDone = 1; global.localStorage.setItem("apltv.prefs", JSON.stringify(prefs)); }
                global.localStorage.setItem("apltv.sources", JSON.stringify([{ type: "m3u", name: "APL Testplaylist", url: global.location.origin + "/test/playlist.m3u", id: "devtv" }]));
            }
        } catch (e) {}
    }

    /* ---------- tizen ---------- */
    var keysRegistered = {};
    function ApplicationControl(operation, uri, mime, category, data) { this.operation = operation; this.uri = uri; this.mime = mime; this.category = category; this.data = data || []; }
    function ApplicationControlData(key, value) { this.key = key; this.value = value; }
    var app = {
        appInfo: { id: "APLTVMedia.TV", packageId: "APLTVMedia", name: "APL TV" },
        exit: function () { console.log("[devtv] tizen exit()"); },
        hide: function () { console.log("[devtv] tizen hide()"); }
    };
    global.tizen = {
        tvinputdevice: {
            registerKey: function (name) { keysRegistered[name] = true; },
            unregisterKey: function (name) { delete keysRegistered[name]; },
            getSupportedKeys: function () { return Object.keys(keysRegistered).map(function (n) { return { name: n }; }); }
        },
        application: {
            getCurrentApplication: function () { return app; },
            // The helper service (app/service/service.js) is already running, started by devtv's server: "started" at once
            launchAppControl: function (ctl, id, ok, err) {
                if (/\.Helper$/.test(String(id || ""))) { setTimeout(ok, 0); return; }
                if (err) setTimeout(function () { err({ name: "NotFoundError", message: "devtv: no such app " + id }); }, 0);
            },
            launch: function (id, ok, err) { if (err) setTimeout(function () { err({ name: "NotFoundError", message: "devtv: no such app " + id }); }, 0); },
            getAppInfo: function (id) { var e = new Error("devtv: no such app " + id); e.name = "NotFoundError"; throw e; }
        },
        ApplicationControl: ApplicationControl,
        ApplicationControlData: ApplicationControlData
    };

    /* ---------- webapis ---------- */
    function ready(fn) { if (global.document.body) fn(); else global.document.addEventListener("DOMContentLoaded", fn); }

    /* AVPlay: states NONE → IDLE (open) → READY (prepareAsync) → PLAYING / PAUSED; stop → IDLE; close → NONE.
       A call in the wrong state throws InvalidStateError, as on the TV. Times in milliseconds. */
    var video = null, state = "NONE", listener = {}, rect = [0, 0, 1920, 1080], method = "PLAYER_DISPLAY_MODE_LETTER_BOX", url = "", seq = 0, tickTimer = null, buffering = false;
    function bad(what) { var e = new Error("devtv avplay: " + what + " in state " + state); e.name = "InvalidStateError"; return e; }
    function need(states, what) { if (states.indexOf(state) < 0) throw bad(what); }
    function fire(name, a, b) { try { if (listener && listener[name]) listener[name](a, b); } catch (e) { console.error("[devtv] avplay listener " + name, e); } }
    function ensureVideo() {
        if (video) return video;
        video = global.document.createElement("video");
        video.id = "devtv-av"; video.className = "pvideo"; video.autoplay = false;
        // the video plane is under the page, as on the TV
        global.document.body.insertBefore(video, global.document.body.firstChild);
        place(); fit();
        video.addEventListener("waiting", function () { if (state === "PLAYING" || state === "PAUSED" || state === "READY") { buffering = true; fire("onbufferingstart"); } });
        video.addEventListener("playing", function () { if (buffering) { buffering = false; fire("onbufferingcomplete"); } });
        video.addEventListener("ended", function () { fire("onstreamcompleted"); });
        video.addEventListener("error", function () {
            if (state === "NONE" || state === "IDLE") return;
            var c = video.error && video.error.code;
            fire("onerror", c === 3 ? "PLAYER_ERROR_INVALID_OPERATION" : c === 4 ? "PLAYER_ERROR_NOT_SUPPORTED_FILE" : "PLAYER_ERROR_CONNECTION_FAILED");
        });
        return video;
    }
    function place() { if (!video) return; video.style.left = rect[0] + "px"; video.style.top = rect[1] + "px"; video.style.width = rect[2] + "px"; video.style.height = rect[3] + "px"; }
    function fit() { if (video) video.style.objectFit = /FULL_SCREEN/.test(method) ? "fill" : /ZOOM|CROPPED/.test(method) ? "cover" : "contain"; }
    function ticking(on) {
        clearInterval(tickTimer);
        if (on) tickTimer = setInterval(function () { if (state === "PLAYING" && video && !video.paused) fire("oncurrentplaytime", Math.floor(video.currentTime * 1000)); }, 500);
    }
    function ms(sec) { return isFinite(sec) ? Math.floor(sec * 1000) : 0; }
    var avplay = {
        open: function (u) { need(["NONE", "IDLE"], "open"); seq++; url = String(u); state = "IDLE"; },
        close: function () { stopVideo(); state = "NONE"; ticking(false); url = ""; },
        setListener: function (l) { listener = l || {}; },
        setDisplayRect: function (x, y, w, h) { rect = [x, y, w, h]; place(); },
        setDisplayMethod: function (m) {
            if (!/^PLAYER_DISPLAY_MODE_/.test(String(m))) { var e = new Error("devtv avplay: unknown display method " + m); e.name = "InvalidValuesError"; throw e; }
            method = m; fit();
        },
        setStreamingProperty: function () {}, getStreamingProperty: function (k) { return k === "CURRENT_BANDWIDTH" ? "600000" : ""; },
        setBufferingParam: function () {}, setTimeoutForBuffering: function () {},
        prepareAsync: function (ok, err) {
            need(["IDLE"], "prepareAsync");
            var my = seq, v = ensureVideo();
            v.muted = false; v.src = url;
            function done() { v.removeEventListener("loadedmetadata", done); v.removeEventListener("error", fail); if (my !== seq || state !== "IDLE") return; state = "READY"; if (ok) ok(); }
            function fail() { v.removeEventListener("loadedmetadata", done); v.removeEventListener("error", fail); if (my !== seq || state !== "IDLE") return; if (err) err({ name: "PlayerError", message: "PLAYER_ERROR_CONNECTION_FAILED" }); }
            v.addEventListener("loadedmetadata", done); v.addEventListener("error", fail);
            v.load();
        },
        play: function () {
            need(["READY", "PAUSED", "PLAYING"], "play");
            state = "PLAYING"; ticking(true);
            var p = video.play(); if (p && p.catch) p.catch(function (e) { if (e && e.name !== "AbortError") console.warn("[devtv] video.play: " + e.message); });
        },
        pause: function () { need(["PLAYING", "PAUSED"], "pause"); state = "PAUSED"; video.pause(); },
        stop: function () { need(["READY", "PLAYING", "PAUSED", "IDLE"], "stop"); stopVideo(); state = "IDLE"; ticking(false); },
        suspend: function () { if (video && state === "PLAYING") video.pause(); },
        restore: function () { if (video && state === "PLAYING") video.play(); },
        seekTo: function (msec, ok, err) {
            need(["READY", "PLAYING", "PAUSED"], "seekTo");
            if (!video || !isFinite(video.duration)) { if (err) setTimeout(function () { err({ name: "PlayerError", message: "not seekable" }); }, 0); return; }
            var done = function () { video.removeEventListener("seeked", done); if (ok) ok(); };
            video.addEventListener("seeked", done); video.currentTime = msec / 1000;
        },
        getState: function () { return state; },
        getDuration: function () { need(["READY", "PLAYING", "PAUSED"], "getDuration"); return ms(video.duration); },
        getCurrentTime: function () { return video ? ms(video.currentTime) : 0; },
        getCurrentStreamInfo: function () {
            need(["READY", "PLAYING", "PAUSED"], "getCurrentStreamInfo");
            return [{ index: 0, type: "VIDEO", extra_info: JSON.stringify({ Width: String(video.videoWidth || 0), Height: String(video.videoHeight || 0), FrameRate: "25", fourCC: "H264", Bit_rate: "600000" }) },
                    { index: 0, type: "AUDIO", extra_info: JSON.stringify({ fourCC: "AAC", channels: "2", sample_rate: "44100", bit_rate: "64000", language: "und" }) }];
        },
        getTotalTrackInfo: function () {
            need(["READY", "PLAYING", "PAUSED"], "getTotalTrackInfo");
            return [{ index: 0, type: "AUDIO", extra_info: JSON.stringify({ language: "und", fourCC: "AAC", channels: "2" }) }];
        },
        setSelectTrack: function () {}, setSilentSubtitle: function () {}, setSubtitlePosition: function () {}
    };
    function stopVideo() { if (!video) return; try { video.pause(); video.removeAttribute("src"); video.load(); } catch (e) {} buffering = false; }

    global.webapis = {
        avplay: avplay,
        productinfo: {
            isUdPanelSupported: function () { return true; }, getModel: function () { return "DEVTV"; }, getRealModel: function () { return "DEVTV (PC)"; },
            getFirmware: function () { return "T-DEVTV-0000"; }, getVersion: function () { return "devtv"; }
        },
        network: { getIp: function () { return "127.0.0.1"; }, getActiveConnectionType: function () { return 1; } },
        // avplaystore (several players at once) and voiceinteraction are the TV's: left out, the app falls back as it does without them
        _devtv: true
    };

    /* ---------- the remote on the keyboard, and on the screen ---------- */
    var MAP = {
        g: 458, i: 457, c: 10073, p: 10190, " ": 10252, s: 413,
        PageUp: 427, PageDown: 428, F1: 403, F2: 404, F3: 405, F4: 406, ",": 412, ".": 417, "<": 10232, ">": 10233, End: 10182
    };
    function synth(type, code) {
        var e = new KeyboardEvent(type, { bubbles: true, cancelable: true });
        Object.defineProperty(e, "keyCode", { get: function () { return code; } });
        Object.defineProperty(e, "which", { get: function () { return code; } });
        global.dispatchEvent(e);
    }
    function press(code, held) { synth("keydown", code); setTimeout(function () { synth("keyup", code); }, held || 70); }
    global.addEventListener("keydown", function (e) {
        if (e.isTrusted === false) return;
        var ae = global.document.activeElement;
        if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA")) return;
        if (e.key === "F9") { e.preventDefault(); togglePanel(); return; }
        var code = MAP[e.key] || MAP[(e.key || "").toLowerCase()];
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (!code) return;
        e.preventDefault(); e.stopImmediatePropagation();
        if (e.repeat) return;
        synth("keydown", code);
    }, true);
    global.addEventListener("keyup", function (e) {
        if (e.isTrusted === false) return;
        var code = MAP[e.key] || MAP[(e.key || "").toLowerCase()];
        if (!code || e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault(); e.stopImmediatePropagation();
        synth("keyup", code);
    }, true);

    var panel = null;
    function togglePanel() {
        if (panel) { panel.style.display = panel.style.display === "none" ? "" : "none"; return; }
        panel = global.document.createElement("div");
        panel.id = "devtv-remote";
        panel.style.cssText = "position:fixed;right:24px;bottom:24px;z-index:99999;background:rgba(20,20,24,.92);border:1px solid #555;border-radius:18px;padding:14px;display:grid;grid-template-columns:repeat(4,74px);gap:8px;font:600 22px Arial,sans-serif;color:#fff;box-shadow:0 12px 40px rgba(0,0,0,.6)";
        [["Guide", 458], ["Info", 457], ["List", 10073], ["Prev", 10190],
         ["", 0], ["▲", 38], ["", 0], ["CH+", 427],
         ["◀", 37], ["OK", 13], ["▶", 39], ["CH−", 428],
         ["", 0], ["▼", 40], ["", 0], ["Back", 10009],
         ["⏪", 412], ["⏯", 10252], ["⏩", 417], ["⏹", 413],
         ["F1", 403], ["F2", 404], ["F3", 405], ["F4", 406]].forEach(function (b) {
            var el = global.document.createElement("button");
            el.textContent = b[0]; el.style.cssText = "height:56px;border:0;border-radius:12px;background:" + (b[1] ? "#3a3a44" : "transparent") + ";color:#fff;font:inherit;cursor:pointer";
            if (!b[1]) el.disabled = true;
            el.addEventListener("mousedown", function (e) { e.preventDefault(); if (b[1] === 13) { synth("keydown", 13); el._d = Date.now(); } else press(b[1]); });
            el.addEventListener("mouseup", function () { if (b[1] === 13) synth("keyup", 13); });
            el.addEventListener("mouseleave", function () { if (b[1] === 13 && el._d) { el._d = 0; synth("keyup", 13); } });
            panel.appendChild(el);
        });
        global.document.body.appendChild(panel);
    }

    // the page's <object type="application/avplayer"> is the TV's video plane: a browser has no such plugin and would write "Couldn't load plugin."
    var st = global.document.createElement("style");
    st.textContent = "#av { display: none; } #devtv-av { background: #000; }";
    global.document.head.appendChild(st);

    /* ---------- the 1920x1080 page in a smaller window ---------- */
    function scale() { var k = Math.min(global.innerWidth / 1920, global.innerHeight / 1080); global.document.documentElement.style.zoom = k < 1 || k > 1 ? String(k) : ""; }
    global.addEventListener("resize", scale); scale();
    ready(function () { if (video) { place(); fit(); } if (q.get("remote") === "1") togglePanel(); });

    global.DEVTV = { press: press, avplay: avplay, keys: MAP, remote: togglePanel };
    console.log("[devtv] Tizen shim ready: window.tizen, webapis.avplay. F9 = on-screen remote.");
})(window);
