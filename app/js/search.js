/* ============================================================
   search.js: search across channels, movies and series, tvOS style.
   OK on the field opens the TV's own keyboard (Samsung's, LG's, Gboard),
   results as you type: channels first, then movies, then series. Accents
   and case do not matter ("cine" finds "Ciné+"). With a Stremio account,
   the Movies and Series rows also get the titles TMDB finds in your
   language that your addons play (checked as they come).
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, el = TV.el, esc = TV.esc, T = TV.t, D = TV.data;
    var root, field, results, resIn, strips = [], zone = "field", query = "", visible = false, first = "";

    function build() {
        root = TV.$("v-search");
        root.innerHTML = "";
        field = el("div", "search__field");
        results = el("div", "search__results");
        resIn = el("div", "search__in");
        results.appendChild(resIn);
        root.appendChild(field); root.appendChild(results);
        drawField();
    }
    /* The TV's own keyboard (Gboard, Samsung's, LG's): what you type there searches as you type */
    function tvKeyboard() {
        var before = query;
        if (D.prefold) D.prefold();                         // typing at once: the forms are made now (once)
        TV.editText({ value: query,
            onInput: function (v) { query = String(v || "").slice(0, 60); drawField(); runSoon(); },
            // done: straight into the results
            /* Done: straight into the results. Already searched while typing: not again (#48: on a 2021 Samsung, the
               keyboard's area stayed black a moment after OK while the same results were made a second time); else
               once the keyboard has gone */
            onDone: function (v) {
                query = String(v || "").slice(0, 60); drawField(); addRecent(query);
                var into = function () { if (strips.length) zone = 0; paint(); };
                runSoon.cancel();
                if (ranFor === query) { into(); return; }
                setTimeout(function () { run(); into(); }, 60);
            },
            onCancel: function () { query = before; drawField(); run(); paint(); } });
    }
    function drawField() {
        field.innerHTML = TV.icon("search", 36) + "<span>" + (query ? "<bdi>" + esc(query) + "</bdi>" : "<span class='search__ph'>" + esc(T("Channels, movies, series")) + "</span>") + "<i class='caret'></i></span>";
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
    var runSoon = TV.debounce(run, 280), asked = 0, ranFor = null, foldSoon = null, sugSoon = null;
    /* Your last searches, kept on the screen (2.0): shown with what is trending in your catalog before you type */
    var recents = TV.load("recentSearches", []) || [];
    function addRecent(q) {
        q = String(q || "").trim();
        if (q.length < 2) return;
        recents = [q].concat(recents.filter(function (x) { return x.toLowerCase() !== q.toLowerCase(); })).slice(0, 12);
        TV.save("recentSearches", recents);
    }
    function run() {
        ranFor = query;
        resIn.innerHTML = ""; strips = [];
        var my = ++asked;
        function add(title, items, kind, what) {
            if (!items.length) return null;
            var s = new TV.Strip({ title: title, items: items.slice(), kind: kind === "recent" || kind === "replay" ? "channel" : kind, height: kind === "poster" ? 440 : 290,
                make: function (it) { return kind === "poster" ? TV.card.poster(it) : kind === "replay" ? replayCard(it) : TV.card.channel(it); } });
            s.kindOf = kind; s.what = what;
            strips.push(s); resIn.appendChild(s.root);
            return s;
        }
        if (query.trim().length < 2) {
            // nothing typed yet: your last searches, then what is trending in your catalog (2.0)
            if (!query) {
                add(T("Recent Searches"), recents.map(function (q) { return { id: "rq:" + q, name: q, logo: "" }; }), "recent", "recent");
                add(T("Trending Movies"), D.itemsIn("movies", "trend").slice(0, 20), "poster", "movies");
                add(T("Trending Series"), D.itemsIn("series", "trend").slice(0, 20), "poster", "series");
                if (!strips.length) resIn.innerHTML = "<div class='empty' style='top:110px'><div class='empty__text'>" + esc(T("Type at least two letters.")) + "</div></div>";
            }
            return;
        }
        var r = D.search(query, 40);
        // Asked by voice for movies (or series, or channels): that row comes first
        var rows = [[T("Channels"), r.live, "channel", "live"], [T("Movies"), r.movies, "poster", "movies"], [T("Series"), r.series, "poster", "series"]];
        if (first) rows = rows.filter(function (x) { return x[3] === first; }).concat(rows.filter(function (x) { return x[3] !== first; }));
        rows.forEach(function (x) { add(x[0], x[1], x[2], x[3]); });
        if (!strips.length) resIn.innerHTML = "<div class='empty' style='top:110px'><div class='empty__text'>" + esc(T("No results for “{q}”", { q: query })) + "</div></div>";
        TV.epg.ensure(r.live.slice(0, 12));
        remote(my);
        // (2.0, #79) the past programmes with a replay on the channels you watch: a Replay row, OK plays it from its start
        if (TV.epg.searchReplay) {
            var seenC = {}, mine = D.recentChannels().concat(D.favChannels()).filter(function (c) { if (seenC[c.id]) return false; seenC[c.id] = 1; return true; });
            TV.epg.searchReplay(query, mine, function (found) {
                if (my !== asked || !found.length) return;
                var empty = resIn.querySelector(".empty");
                if (empty) empty.parentNode.removeChild(empty);
                add(T("Replay"), found.map(function (x) { return { id: "rp:" + x.ch.id + ":" + x.p[0], ch: x.ch, p: x.p }; }), "replay", "replay");
                paint();
            });
        }
    }
    // a past programme of Search's Replay row: the channel's logo, the programme, its day and time
    function replayCard(it) {
        var c = el("div", "card card--channel"), art = el("div", "card__art"), ch = it.ch;
        var logo = el("div", "card__logo" + (ch.logo ? "" : " card__logo--txt"), ch.logo ? "" : esc(ch.name));
        art.appendChild(logo);
        art.appendChild(el("div", "card__now", esc(TV.dayName(new Date(it.p[0])) + " " + TV.hhmm(it.p[0]) + " · " + ch.name)));
        c.appendChild(art);
        c.appendChild(el("div", "card__cap", esc(it.p[2])));
        c._art = function () { if (ch.logo) { var im = new Image(); im.onload = function () { logo.style.backgroundImage = TV.cssUrl(ch.logo); }; im.src = ch.logo; } };
        return c;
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
    D.onChange(function (w) {
        if (w === "virtual" && visible && lastRemote) mergeRemote();
        if (w === "trend" && visible && !query) { run(); paint(); }           // the trending titles came: the suggestions with them
    });
    /* The results fill the whole screen under the field: the list inside moves, never the frame, so nothing
       is cut at the bottom. In the results the keyboard steps aside, the field goes up, the tab bar hides. */
    function paint() {
        var active = TV.shell.focusOn() === "view";
        var si = typeof zone === "number" ? zone : -1;
        strips.forEach(function (s, i) { s.setActive(active && i === si); s.root.classList.toggle("is-above", si >= 0 && i < si); });
        field.classList.toggle("is-focused", zone === "field" && active);
        root.classList.toggle("is-results", si >= 0);
        document.body.classList.toggle("in-results", si >= 0 && visible);
        var y = 0;
        // (2.0) a phone: the field stays where it is (going up, it ran under the clock), the list starts under it
        if (si >= 0) y = (TV.PORTRAIT ? 0 : 170 - 290) - (strips[si].root.offsetTop - strips[0].root.offsetTop);
        resIn.style.transform = "translateY(" + y + "px)";
    }

    var view = {
        // its titles' searchable forms made once you stay on Search, not when its tab is only passed over (crash reports:
        // "search ready: 300,000 titles" just before Samsung TVs closed, on the way to Settings)
        show: function () { if (!root) build(); visible = true; TV.bg("", "dark"); paint();
            // the suggestions once you stay on Search, not when its tab is only passed over
            clearTimeout(sugSoon); if (!query) sugSoon = setTimeout(function () { if (visible && !query) { run(); paint(); } }, 400); clearTimeout(foldSoon); foldSoon = setTimeout(function () { if (visible && D.prefold) D.prefold(); }, 1500); },
        hide: function () { visible = false; TV.$("bg").classList.remove("is-dark"); document.body.classList.remove("in-results"); },
        enter: function () { zone = "field"; paint(); },
        blur: function () { paint(); },
        key: function (code) {
            var K = TV.KEY;
            if (code >= 65 && code <= 90) { type(String.fromCharCode(code + 32)); return true; }          // a real keyboard (PC, Bluetooth)
            if (code >= 48 && code <= 57) { type(String.fromCharCode(code)); return true; }
            if (code === 32) { type("space"); return true; }
            if (code === 8) { type("del"); return true; }
            if (zone === "field") {
                if (code === K.UP) return false;
                if (code === K.DOWN) { if (strips.length) { zone = 0; TV.sound.tick(); paint(); } else TV.sound.edge(); return true; }
                return code === K.LEFT || code === K.RIGHT;
            }
            var s = strips[zone];
            if (code === K.LEFT || code === K.RIGHT) { if (!s.move(code === K.LEFT ? -1 : 1)) TV.sound.edge(); return true; }
            if (code === K.UP) { if (zone === 0) zone = "field"; else zone--; TV.sound.tick(); paint(); return true; }
            if (code === K.DOWN) { if (zone < strips.length - 1) { zone++; TV.sound.tick(); paint(); } else TV.sound.edge(); return true; }
            if (TV.isBack(code)) { zone = "field"; paint(); return true; }
            return false;
        },
        ok: function () {
            if (zone === "field") { tvKeyboard(); return; }
            var s = strips[zone], it = s.current();
            if (!it) return;
            if (s.kindOf === "recent") { query = it.name; drawField(); run(); zone = strips.length ? 0 : "field"; paint(); return; }
            addRecent(query);
            if (s.kindOf === "replay") { TV.catchup.play(it.ch, it.p); return; }
            if (s.kindOf === "channel") TV.live.play(it, s.items); else TV.detail.open(it);
        },
        backHandled: function () { if (zone !== "field") { zone = "field"; paint(); return true; } return false; },
        // in the results (the tab bar hidden): the Back button shows (js/touch.js), it brings the field and the tabs
        // back; with a finger only, a tap there opened the keyboard again and the tabs never came back
        canBack: function () { return typeof zone === "number"; },
        canHold: function () { return typeof zone === "number" && strips[zone] && strips[zone].kindOf !== "replay" && !!strips[zone].current(); },
        longOk: function () {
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
        query = String(q || "").toLowerCase().slice(0, 60);
        first = kind || "";
        drawField();
        run();
        first = "";
        zone = strips.length ? 0 : "field";
        paint();
    }

    TV.views = TV.views || {};
    TV.views.search = view;
    // (2.0) a computer's keyboard (desktop/keys.js): the letters as typed, accents too (é is not a digit there)
    TV.search = { ask: ask, type: function (k) { if (!root) build(); type(k); }, query: function () { return query; } };
})(window);
