/* ============================================================
   glass.js: Apple's own Liquid Glass on an iPhone (iOS 26 and later).
   A page can blur what is behind a bar, never bend it as Apple's glass
   does. So the bar at the bottom, Search beside it and the Back button
   are drawn by iOS itself over the page (ios/Sources/Glass.swift): real
   glass, its lens under the finger, its light. The page still says what
   they are and where, and keeps its own bar, which is what everything
   else shows (an iPhone before iOS 26, Android, a browser) and what
   stays under a menu or a dialog, dimmed with the page.
   Settings > Display > Appearance > Glass: Frosted and Solid keep the
   page's own bar, as chosen.
   ============================================================ */
(function (global) {
    "use strict";
    var TV = global.TV, A = global.APLAndroid, I = global.APLiOS, H = document.documentElement;
    if (!TV || !TV.IOS || !A || typeof A.glass !== "function" || !I || !I.glass) return;

    // iOS's own symbols for the tabs (a media server's own tab: a server)
    var SF = { home: "house.fill", live: "play.tv.fill", guide: "calendar", sports: "sportscourt.fill", movies: "film.fill", series: "rectangle.stack.badge.play.fill", search: "magnifyingglass", settings: "gearshape.fill" };
    var last = "", full = null, fullKey = "", queued = false, miniUntil = 0, wasMini = false;

    function wanted() { var g = TV.pref("glass"); return TV.PORTRAIT && g !== "solid" && g !== "frosted"; }
    function box(e) { var r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(function (v) { return Math.round(v * 10) / 10; }); }
    // there, and nothing of the page over it (a menu, a dialog, a title's page, the player)
    function seen(e) {
        var r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, t;
        if (r.width < 4 || r.height < 4 || x < 0 || y < 0 || x > global.innerWidth || y > global.innerHeight) return false;
        t = document.elementFromPoint(x, y);
        return !!t && (t === e || e.contains(t));
    }
    function state() {
        var o = { w: global.innerWidth, rtl: !!TV.RTL, on: false, back: null }, nav, cap, se, mini, tabs, key, b;
        if (!wanted()) return o;
        nav = TV.$("tabs"); cap = nav && nav.querySelector(".tabs__glass"); se = nav && nav.querySelector(".tab--search");
        if (cap && nav.classList.contains("is-split") && seen(cap)) {
            mini = nav.classList.contains("is-mini");
            if (mini !== wasMini) { wasMini = mini; miniUntil = Date.now() + 520; }
            tabs = Array.prototype.filter.call(cap.querySelectorAll(".tab"), function (e) { return !e.classList.contains("tab--off"); });
            o.items = tabs.map(function (e) { var id = e.getAttribute("data-id") || ""; return { id: id, t: (e.querySelector(".tab__name") || {}).textContent || "", sf: SF[id] || "server.rack" }; });
            key = o.w + "|" + o.items.map(function (x) { return x.id + x.t; }).join();
            // its full length: read once it is still (it shrinks and opens in half a second), kept while the same tabs are in it
            if (key !== fullKey) { full = null; fullKey = key; }
            if (!mini && Date.now() > miniUntil) full = box(cap);
            if (full) {
                o.on = true; o.bar = full; o.mini = mini; o.sel = TV.shell.barSel();
                if (se && se.offsetWidth) { o.search = box(se); o.items.push({ id: "search", t: (se.querySelector(".tab__name") || {}).textContent || "", sf: SF.search }); }
            }
        }
        b = document.querySelector(".tback.is-on");
        if (b && !b.classList.contains("is-away") && !document.body.classList.contains("is-edging") && seen(b)) o.back = box(b);
        o.tint = getComputedStyle(H).getPropertyValue("--blue").trim() || "#0a84ff";
        return o;
    }
    function sync() {
        queued = false;
        var o = state(), s = JSON.stringify(o);
        if (s === last) return;
        last = s;
        // the page's own bar is back at once; it steps aside when iOS says its glass is drawn (shown, below)
        if (!o.on) H.classList.remove("is-nglass");
        if (!o.back) H.classList.remove("is-nback");
        A.glass(s);
    }
    function soon() { if (!queued) { queued = true; global.requestAnimationFrame(sync); } }

    global.__aplGlass = function (what, arg) {
        if (what === "tab") { TV.shell.tapId(String(arg)); soon(); }
        else if (what === "open") { if (TV.barShow) TV.barShow(); TV.shell.barMini(false); soon(); }
        else if (what === "shown") {
            var o = JSON.parse(last || "{}");
            H.classList.toggle("is-nglass", !!o.on && /bar/.test(arg));
            H.classList.toggle("is-nback", !!o.back && /back/.test(arg));
        }
    };

    // at once when something opens or closes over the page, a tab changes, the capsule shrinks; else looked at 4 times a second
    ["pushNav", "popNav"].forEach(function (k) { var f = TV[k]; TV[k] = function () { var r = f.apply(TV, arguments); soon(); return r; }; });
    TV.onPref(function (k) { if (k === "glass" || k === "accent" || k === "theme") { last = ""; soon(); } });
    global.addEventListener("resize", function () { full = null; last = ""; soon(); });
    var nav0 = TV.$("tabs");
    if (nav0 && global.MutationObserver) new global.MutationObserver(soon).observe(nav0, { attributes: true, attributeFilter: ["class"], subtree: true, childList: true });
    setInterval(sync, 250);
    TV.glassSync = soon;
    TV.log("Liquid Glass: iOS's own (" + (I.system || "") + ")");
})(window);
