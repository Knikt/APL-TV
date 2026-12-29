/* ============================================================
   bridge.js: put in APL TV's page before its own files, on an Apple TV
   (Sources/Page.swift). The page finds window.APLAndroid and
   window.APLiOS there, as on a phone's app: js/android.js then gives
   the player the calls of Samsung's AVPlay, and the rest of app/ is
   the same as on every other screen.

   A call goes to the app through prompt(), the only one of WebKit's
   ways that waits for its answer (0.3 ms); Sources/Bridge.swift
   answers. A name the app does not know is not here at all: the page
   looks for each before it uses it.
   ============================================================ */
(function (global) {
    "use strict";
    if (global.APLAndroid || global.top !== global) return;

    var ask = global.prompt, B = {}, INFO = global.APLTVOS || {};
    try { delete global.APLTVOS; } catch (e) {}
    function call(name, args) {
        var r = ask.call(global, "apltv:" + name, JSON.stringify(args));
        if (r === null || r === "") return undefined;
        try { return JSON.parse(r); } catch (e) { return undefined; }
    }
    (INFO.calls || []).forEach(function (n) { B[n] = function () { return call(n, Array.prototype.slice.call(arguments)); }; });

    // what never changes while the app is open: answered here
    function same(n, v) { B[n] = function () { return v; }; }
    same("platform", "tvos"); same("touchScreen", false); same("filePicker", false); same("canPick", false); same("canZoom", true); same("canBuffer", true); same("store", "");
    same("model", INFO.model || "Apple TV"); same("version", INFO.version || ""); same("canUhd", !!INFO.uhd); same("request", "");

    global.APLAndroid = B;
    global.APLiOS = { device: "tv" };

    /* ---------- what the page keeps ----------
       An Apple TV lets an app write in its caches only, and empties them when it needs the room: playlists, profiles and
       favorites (localStorage) would go with them. A copy stays with the app (Sources/Keep.swift, in the 500 KB tvOS never
       takes back): written a moment after a change, read when the page finds nothing at its start. The copy of the app's own
       code (its updates) and what can be fetched again stay out: they come back by themselves. */
    var ls = null, dirty = false, t = null, wrote = 0;
    try { ls = global.localStorage; } catch (e) {}
    if (!ls) return;
    if (!ls.length && INFO.kept) {
        var kept = B.keepRead && B.keepRead();
        if (kept) for (var k in kept) if (Object.prototype.hasOwnProperty.call(kept, k)) { try { ls.setItem(k, kept[k]); } catch (e) {} }
    }
    INFO = null;
    function save() {
        clearTimeout(t); t = null;
        if (!dirty) return;
        dirty = false; wrote = Date.now();
        var all = {}, i, n;
        for (i = 0; i < ls.length; i++) { n = ls.key(i); if (n !== "apltv.bundle" && n !== "apltv.blackbox") all[n] = ls.getItem(n); }
        try { B.keepWrite(all); } catch (e) {}
    }
    function changed(n) { if (n === "apltv.blackbox" || n === "apltv.bundle") return; dirty = true; if (!t) t = setTimeout(save, Math.max(3000, 20000 - (Date.now() - wrote))); }
    var P = global.Storage.prototype, set = P.setItem, del = P.removeItem;
    P.setItem = function (n, v) { set.call(this, n, v); if (this === ls) changed(String(n)); };
    P.removeItem = function (n) { del.call(this, n); if (this === ls) changed(String(n)); };
    document.addEventListener("visibilitychange", function () { if (document.hidden) save(); });
    global.addEventListener("pagehide", save);
    global.__aplKeep = save;                          // the app is leaving the screen
})(window);
