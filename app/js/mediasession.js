/* ============================================================
   mediasession.js (2.3): what plays, seen outside APL TV, where the system
   shows it (a computer's media controls and keys, a phone's lock screen, a
   browser's media hub): the programme or the title, the channel or the
   episode, its picture; play and pause, the next or previous channel or
   episode from there. Through navigator.mediaSession where the screen has
   it; never on Samsung or LG (their own remote does it).
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, nav = global.navigator, ms = nav && nav.mediaSession;
    if (!ms || TV.TIZEN || TV.WEBOS || typeof global.MediaMetadata !== "function") return;

    var last = "", handlers = {};
    // the system's button pressed: the same as the remote's (js/osd.js voice), told once (desktop/keys.js skips the
    // media key the browser also sends as a key)
    function act(fn) { return function () {
        if (Date.now() - (TV.mediaKeyAt || 0) < 500) return;
        TV.mediaAt = Date.now();
        try { fn(); } catch (e) { TV.log("media session: " + e.message); }
    }; }
    var ACTIONS = {
        play: act(function () { TV.osd.voice.play(true); }),
        pause: act(function () { TV.osd.voice.play(false); }),
        nexttrack: act(function () { TV.osd.voice.step(1); }),
        previoustrack: act(function () { TV.osd.voice.step(-1); }),
        stop: act(function () { TV.osd.close(); })
    };
    function handle(name, on) {
        if (!!handlers[name] === on) return;
        handlers[name] = on;
        try { ms.setActionHandler(name, on ? ACTIONS[name] : null); } catch (e) {}       // an action this browser doesn't know
    }
    function abs(u) { try { return u ? new global.URL(u, global.location.href).href : ""; } catch (e) { return ""; } }
    function update() {
        var i = TV.osd && TV.osd.info ? TV.osd.info() : null, st = i ? TV.player.state() : "NONE";
        var paused = st === "PAUSED", key = i ? [i.id, i.title, i.sub, i.art, i.next, i.prev, paused].join("|") : "";
        if (key === last) return;
        last = key;
        if (!i) {
            ms.metadata = null;
            try { ms.playbackState = "none"; } catch (e) {}
            ["play", "pause", "nexttrack", "previoustrack", "stop"].forEach(function (n) { handle(n, false); });
            return;
        }
        var art = abs(i.art);
        try {
            ms.metadata = new global.MediaMetadata({ title: i.title, artist: i.sub, album: "APL TV", artwork: art ? [{ src: art, sizes: "512x512" }] : [] });
        } catch (e) { TV.log("media session: " + e.message); }
        try { ms.playbackState = paused ? "paused" : "playing"; } catch (e) {}
        handle("play", true); handle("pause", true); handle("stop", true);
        handle("nexttrack", i.next); handle("previoustrack", i.prev);
    }
    setInterval(update, 1000);
    TV.mediaSession = { update: update };
})(window);
