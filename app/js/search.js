/* ============================================================
   search.js: search across channels, movies and series, tvOS style.
   A one-row keyboard (a to z, left and right). The TV's own keyboard (Samsung's, LG's, Gboard) stays closed; it opens only when OK is held on the field,
   results as you type: channels first, then movies, then series. Accents
   and case do not matter ("cine" finds "Ciné+"). With a Stremio account,
   the Movies and Series rows also get the titles TMDB finds in your
   language that your addons play (checked as they come).
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, el = TV.el, esc = TV.esc, T = TV.t, D = TV.data;
    var root, field, results, resIn, strips = [], zone = "kb", query = "", visible = false, first = "";
    var scope = "";                 // "": the main search; "live", "movies", "series": the quick search of that tab (only its row)
    /* The one-row keyboard (a to z, left and right only). Up on a letter: the delete key floating above it. */
    var kb, kbKeys = [], kbIdx = 0, kbDel = false, kbLayer = 0, sysKb = false;
    var LAYERS = [
        "abcdefghijklmnopqrstuvwxyz".split(""),
        "0123456789äöüßéèêàçñ".split("")
    ];
    var DEL_SVG = '<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5h11a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H9l-6-7z"/><path d="M12.5 9.5l5 5M17.5 9.5l-5 5"/></svg>';

    function build() {
        root = TV.$("v-search");
        root.innerHTML = "";
        field = el("div", "search__field");
        results = el("div", "search__results");
        resIn = el("div", "search__in");
        results.appendChild(resIn);
        kb = el("div", "search__kb");
        root.appendChild(field); root.appendChild(kb); root.appendChild(results);
        drawField(); drawKb();
    }
    function drawKb() {
        kb.innerHTML = "";
        var del = el("div", "kb1__del"); del.innerHTML = DEL_SVG;
        var row = el("div", "kb1__row");
        // 123 and SPACE at the left, then the letters
        var keys = [{ t: kbLayer ? "abc" : "123", k: "layer", c: "kb1__key--alt" }, { t: T("Space"), k: "space", c: "kb1__key--alt kb1__key--space" }];
        LAYERS[kbLayer].forEach(function (ch) { keys.push({ t: ch, k: ch, c: "" }); });
        kbKeys = keys.map(function (x) {
            var d = el("div", "kb1__key " + x.c, x.t); d.__k = x.k; row.appendChild(d); return d;
        });
        if (kbIdx >= kbKeys.length) kbIdx = kbKeys.length - 1;
        if (!kbIdx) kbIdx = 2;                                  // the first letter, not 123
        kb.appendChild(del); kb.appendChild(row);
        kb.__del = del;
        paintKb();
    }
    function paintKb() {
        if (!kb || !kbKeys.length) return;
        var on = zone === "kb" && !sysKb && TV.shell.focusOn() === "view";
        kbKeys.forEach(function (d, i) { d.classList.toggle("is-on", on && i === kbIdx && !kbDel); });
        var k = kbKeys[kbIdx], del = kb.__del;
        del.classList.toggle("is-on", on && kbDel);
        del.classList.toggle("is-shown", on);
        if (k) del.style.left = (k.offsetLeft + k.offsetWidth / 2 - 36) + "px";
    }
    function kbPress() {
        var k = kbKeys[kbIdx] && kbKeys[kbIdx].__k;
        if (kbDel) { type("del"); suggest(); return; }
        if (k === "layer") { kbLayer = kbLayer ? 0 : 1; kbIdx = 0; drawKb(); return; }
        type(k); suggest();
    }
    /* Search Suggestions (Settings): the cursor goes to the letter most titles continue with. Counted at once from the
       titles found (D.nextChars, the index makes it quick), not after the pause of the search, so it never moves under
       a finger that has already moved on. A letter that is not on the keyboard (another alphabet) leaves it where it is. */
    function suggest() {
        if (!TV.pref("searchSuggest") || !query.trim()) return;
        var cnt = D.nextChars(query, 80), best = "", n = 0, c;
        for (c in cnt) if (cnt[c] > n) { n = cnt[c]; best = c; }
        for (var i = 0; best && i < kbKeys.length; i++) if (kbKeys[i].__k === best) { kbIdx = i; paintKb(); return; }
    }
    function kbGo(i) {
        i = Math.max(0, Math.min(kbKeys.length - 1, i));
        if (i === kbIdx) return false;
        kbIdx = i; paintKb(); TV.sound.tick(); return true;
    }
    /* The TV's own keyboard (Gboard, Samsung's, LG's): what you type there searches as you type */
    function tvKeyboard() {
        if (sysKb) return;
        var before = query;
        /* One keyboard at a time: while the TV's own is open, the keys of the page are off (nothing is typed twice) */
        sysKb = true; root.classList.add("is-sys"); paintKb();
        var close = function () { sysKb = false; root.classList.remove("is-sys"); zone = "kb"; kbDel = false; paintKb(); };
        TV.editText({ value: query,
            onInput: function (v) { query = String(v || "").slice(0, 60); drawField(); runSoon(); },
            // done: straight into the results
            /* Done: straight into the results. Already searched while typing: not again (#48: on a 2021 Samsung, the
               keyboard's area stayed black a moment after OK while the same results were made a second time); else
               once the keyboard has gone */
            onDone: function (v) {
                close();
                query = String(v || "").slice(0, 60); drawField();
                var into = function () { if (strips.length) zone = 0; paint(); };
                runSoon.cancel();
                if (ranFor === query) { into(); return; }
                setTimeout(function () { run(); into(); }, 60);
            },
            onCancel: function () { close(); query = before; drawField(); run(); paint(); } });
    }
    function drawField() {
        field.innerHTML = TV.icon("search", 36) + (scope ? "<em class='search__scope'>" + esc(scope === "live" ? T("Channels") : scope === "movies" ? T("Movies") : T("Series")) + "</em>" : "") + "<span>" + (query ? "<bdi>" + esc(query) + "</bdi>" : "<span class='search__ph'>" + esc(scope ? "" : T("Channels, movies, series")) + "</span>") + "<i class='caret'></i></span>";
    }
    /* A real keyboard (PC, Bluetooth) types into the field too */
    function type(k) {
        if (k === "del") query = query.slice(0, -1);
        else if (k === "clear") query = "";
        else if (k === "space") { if (query && query.slice(-1) !== " ") query += " "; }
        else query += k;
        drawField();
        runSoon();
    }
    var runSoon = TV.debounce(run, 280), asked = 0, ranFor = null;
    function run() {
        ranFor = query;
        resIn.innerHTML = ""; strips = [];
        var my = ++asked;
        if (query.trim().length < 2) {
            if (!query) resIn.innerHTML = "<div class='empty' style='top:110px'><div class='empty__text'>" + esc(T("Type at least two letters.")) + "</div></div>";
            return;
        }
        var r = D.search(query, 40);
        function add(title, items, kind, what) {
            if (!items.length) return null;
            var s = new TV.Strip({ title: title, items: items.slice(), kind: kind, height: kind === "channel" ? 290 : 440,
                make: function (it) { return kind === "channel" ? TV.card.channel(it) : TV.card.poster(it); } });
            s.kindOf = kind; s.what = what;
            strips.push(s); resIn.appendChild(s.root);
            return s;
        }
        // Asked by voice for movies (or series, or channels): that row comes first
        var rows = [[T("Channels"), r.live, "channel", "live"], [T("Movies"), r.movies, "poster", "movies"], [T("Series"), r.series, "poster", "series"]];
        if (scope) rows = rows.filter(function (x) { return x[3] === scope; });          // the quick search of a tab: its row only
        if (first) rows = rows.filter(function (x) { return x[3] === first; }).concat(rows.filter(function (x) { return x[3] !== first; }));
        rows.forEach(function (x) { add(x[0], x[1], x[2], x[3]); });
        if (!strips.length) resIn.innerHTML = "<div class='empty' style='top:110px'><div class='empty__text'>" + esc(T("No results for “{q}”", { q: query })) + "</div></div>";
        TV.epg.ensure(r.live.slice(0, 12));
        remote(my);
    }
    /* With a Stremio account: the titles TMDB finds in your language that your playlists miss and your addons play
       join the Movies and Series rows (one row each, not a row of their own), as the addons are asked */
    var lastRemote = null;
    function remote(my) {
        lastRemote = null;
        if (!TV.stremio || !TV.stremio.account() || !TV.meta.enabled()) return;
        var q = query;
        TV.meta.searchTitles(q).then(function (list) {
            if (my !== asked) return;
            lastRemote = { my: my, list: list };
            // these first in the addons' queue: they are on the screen
            var soon = TV.debounce(mergeRemote, 250);
            list.forEach(function (x) { TV.stremio.wantHas(x.kind === "series" ? "series" : "movie", x.id, function (v) { if (v) soon(); }, true); });
            mergeRemote();
        });
    }
    function mergeRemote() {
        var lr = lastRemote;
        if (!lr || lr.my !== asked) return;
        ["movies", "series"].forEach(function (kind) {
            if (scope && kind !== scope) return;
            var list = lr.list.filter(function (x) { return x.kind === kind; });
            if (!list.length) return;
            D.findTitles(kind, list).then(function (found) {
                if (lr.my !== asked || !found.length) return;
                var s = strips.filter(function (x) { return x.what === kind; })[0], have = {};
                (s ? s.items : []).forEach(function (x) { have[x.id] = 1; have["k" + D.versionKey(x)] = 1; });
                var fresh = found.filter(function (x) { return !have[x.id] && !have["k" + D.versionKey(x)]; });
                if (!fresh.length) return;
                if (s) { fresh.forEach(function (x) { s.items.push(x); }); s.lazy(); return; }
                // the row is new: in its place (channels, movies, series)
                var cur = typeof zone === "number" ? strips[zone] : null;
                if (!strips.length) resIn.innerHTML = "";
                var ns = new TV.Strip({ title: kind === "series" ? T("Series") : T("Movies"), items: fresh, kind: "poster", height: 440, make: function (it) { return TV.card.poster(it); } });
                ns.kindOf = "poster"; ns.what = kind;
                var order = { live: 0, movies: 1, series: 2 };
                strips.push(ns);
                strips.sort(function (x, y) { return order[x.what] - order[y.what]; });
                var at = strips.indexOf(ns);
                if (at + 1 < strips.length) resIn.insertBefore(ns.root, strips[at + 1].root); else resIn.appendChild(ns.root);
                if (cur) zone = strips.indexOf(cur);
                paint();
            });
        });
    }
    // your addons were found to play more titles: they join the rows of the search on the screen
    D.onChange(function (w) { if (w === "virtual" && visible && lastRemote) mergeRemote(); });
    /* The results fill the whole screen under the field: the list inside moves, never the frame, so nothing
       is cut at the bottom. In the results the keyboard steps aside, the field goes up, the tab bar hides. */
    function paint() {
        var active = TV.shell.focusOn() === "view";
        var si = typeof zone === "number" ? zone : -1;
        strips.forEach(function (s, i) { s.setActive(active && i === si); s.root.classList.toggle("is-above", si >= 0 && i < si); });
        field.classList.toggle("is-focused", zone === "field" && active);
        root.classList.toggle("is-results", si >= 0);
        paintKb();
        document.body.classList.toggle("in-results", si >= 0 && visible);
        var y = 150;                      // the results start under the keyboard
        if (si >= 0) y = 170 - 290 - (strips[si].root.offsetTop - strips[0].root.offsetTop);
        resIn.style.transform = "translateY(" + y + "px)";
    }

    var view = {
        show: function () { if (!root) build(); visible = true; TV.bg("", "dark"); paint(); if (D.prefold) D.prefold(); },
        hide: function () { visible = false; scope = ""; TV.$("bg").classList.remove("is-dark"); document.body.classList.remove("in-results"); },
        enter: function () { zone = "kb"; kbDel = false; paint(); },
        blur: function () { paint(); },
        key: function (code) {
            var K = TV.KEY;
            if (sysKb) return true;                                   // the TV's own keyboard has the keys
            if (code >= 65 && code <= 90) { type(String.fromCharCode(code + 32)); return true; }          // a real keyboard (PC, Bluetooth)
            if (code >= 48 && code <= 57) { type(String.fromCharCode(code)); return true; }
            if (code === 32) { type("space"); return true; }
            if (code === 8) { type("del"); return true; }
            if (zone === "field") {
                if (code === K.UP) return false;
                if (code === K.DOWN) { zone = "kb"; kbDel = false; TV.sound.tick(); paint(); return true; }
                return code === K.LEFT || code === K.RIGHT;
            }
            if (zone === "kb") {
                if (code === K.LEFT || code === K.RIGHT) { if (!kbGo(kbIdx + (code === K.LEFT ? -1 : 1))) TV.sound.edge(); return true; }
                if (code === K.UP) { if (!kbDel) kbDel = true; else { kbDel = false; zone = "field"; } TV.sound.tick(); paint(); return true; }
                if (code === K.DOWN) {
                    if (kbDel) kbDel = false;
                    else if (strips.length) { zone = 0; kbDel = false; } else { TV.sound.edge(); return true; }
                    TV.sound.tick(); paint(); return true;
                }
                if (TV.isBack(code) && kbDel) { kbDel = false; paint(); return true; }
                return false;
            }
            var s = strips[zone];
            if (code === K.LEFT || code === K.RIGHT) { if (!s.move(code === K.LEFT ? -1 : 1)) TV.sound.edge(); return true; }
            if (code === K.UP) { if (zone === 0) zone = "kb"; else zone--; TV.sound.tick(); paint(); return true; }
            if (code === K.DOWN) { if (zone < strips.length - 1) { zone++; TV.sound.tick(); paint(); } else TV.sound.edge(); return true; }
            if (TV.isBack(code)) { zone = "kb"; paint(); return true; }
            return false;
        },
        ok: function () {
            if (sysKb) return;
            // the TV's own keyboard stays closed: OK on the field goes to the keys (it opens only when OK is held, see longOk)
            if (zone === "field") { zone = "kb"; kbDel = false; TV.sound.tick(); paint(); return; }
            if (zone === "kb") { kbPress(); return; }
            var s = strips[zone], it = s.current();
            if (!it) return;
            if (s.kindOf === "channel") TV.live.play(it, s.items); else TV.detail.open(it);
        },
        backHandled: function () { if (zone !== "kb") { zone = "kb"; kbDel = false; paint(); return true; } return false; },
        canHold: function () { return zone === "field" || (typeof zone === "number" && strips[zone] && !!strips[zone].current()); },
        longOk: function () {
            if (zone === "field") { tvKeyboard(); return; }                 // held on the field: the TV's own keyboard, on purpose
            var s = strips[zone], it = s && s.current();
            if (!it) return;
            if (s.kindOf === "channel") {
                var fav = D.isFav(it.id);
                TV.menu(it.name, [{ label: fav ? T("Remove from Favorites") : T("Add to Favorites"), icon: fav ? "starLine" : "star", run: function () { D.toggleFav(it.id); } },
                    TV.channelHideItem(it, function () { run(); paint(); })]);
            } else TV.titleMenu(it, function () { run(); paint(); });
        }
    };

    /* A search asked by voice ("search Dragon Ball movies"): the words typed in, the results shown at once
       with the asked kind first, the focus on the first result, ready to choose */
    function ask(q, kind) {
        if (!root) build();
        scope = "";
        query = String(q || "").toLowerCase().slice(0, 60);
        first = kind || "";
        drawField();
        run();
        first = "";
        zone = strips.length ? 0 : "kb";
        paint();
    }

    TV.views = TV.views || {};
    TV.views.search = view;
    /* The quick search of a tab (Movies, Series, Live TV, the Guide): the same search and keyboard, its row only; a new
       area starts empty. The search key inside the Search tab: the TV's own keyboard (what OK held on the field does). */
    function openScoped(area) {
        if (!root) build();
        if (area !== scope) { scope = area || ""; query = ""; }
        drawField(); run();
        zone = "kb"; kbDel = false;
    }
    function keyboard() { if (!visible || sysKb) return false; zone = "field"; tvKeyboard(); return true; }
    TV.search = { ask: ask, scoped: openScoped, keyboard: keyboard };
})(window);
