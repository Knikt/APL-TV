/* ============================================================
   tonight.js (2.3): Home's "Tonight" row. What your favorite channels (or the
   30 you watched last, without favorites) show this evening: the programmes of
   the guide that start between 20:30 and 21:30, the films first with their TMDB
   poster and rating. After 22:30 it is tomorrow evening's ("Tomorrow Evening").
   No guide (Settings > TV Guide off) or nothing found: no row.
   OK on one: Watch Now when it is on, Remind Me (js/guide.js), Record
   (js/recordings.js) where the screen records.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, el = TV.el, esc = TV.esc, T = TV.t, D = TV.data, S = TV.smart;
    var MAX = 30;

    // the evening shown: around 21:00 today, or tomorrow once tonight's is over (22:30)
    function evening() {
        var now = new Date(), d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 21, 0, 0, 0);
        var late = now.getHours() * 60 + now.getMinutes() >= 22 * 60 + 30;
        if (late) d.setDate(d.getDate() + 1);
        return { from: d.getTime() - 30 * 60000, to: d.getTime() + 30 * 60000, tomorrow: late };
    }
    function title() { return evening().tomorrow ? T("Tomorrow Evening") : T("Tonight"); }
    function channels() { var f = D.favChannels().filter(function (c) { return !c.own; }); return f.length ? f.slice(0, 60) : D.recentChannels().slice(0, 30); }

    /* ---------- a film or not: TMDB's best match for the programme's title, kept (misses too) ----------
       { id, t, y } for a film, 0 for anything else (a series, the news, a title TMDB doesn't know) */
    var films = null, queue = [], busy = 0, waiting = {};
    function mem() { if (!films) films = TV.load("tonightFilms", {}) || {}; return films; }
    function clean(raw) {
        var t = String(raw || "").replace(/^\s*(film|movie|t[ée]l[ée]film|cin[ée]ma|pel[ií]cula)\s*[:\-]\s*/i, "").trim(), y = 0;
        var m = /\s*\((\d{4})\)\s*$/.exec(t);
        if (m) { y = +m[1]; t = t.slice(0, m.index).trim(); }
        // an episode is never a film
        var ep = /(s\d{1,2}\s*[ex]\s*\d{1,3}|saison\s*\d+|season\s*\d+|[ée]p(isode)?\.?\s*\d+|\b\d+x\d+\b)/i.test(t);
        return { t: t.replace(/\s*\[[^\]]*\]\s*/g, " ").trim(), y: y, key: S && S.fold ? S.fold(t) : t.toLowerCase(), ep: ep };
    }
    function filmOf(raw) { var c = clean(raw); return c.ep ? 0 : mem()[c.key]; }
    function ask(raw) {
        var c = clean(raw);
        if (c.ep || c.key.length < 3 || mem()[c.key] !== undefined || waiting[c.key]) return;
        waiting[c.key] = 1;
        queue.push(c);
        next();
    }
    function next() {
        if (busy >= 2 || !queue.length) { if (!busy && !queue.length) soon(); return; }
        var c = queue.shift();
        busy++;
        TV.meta.searchTitles(c.t).then(function (list) {
            var hit = (list || []).filter(function (r) { return [r.t, r.o].map(function (x) { return S && S.fold ? S.fold(x) : String(x).toLowerCase(); }).indexOf(c.key) >= 0 && (!c.y || !r.y || Math.abs(r.y - c.y) <= 1); })[0];
            return hit && hit.kind === "movies" ? { id: hit.id, t: hit.t, y: hit.y } : 0;
        }, function () { return null; }).then(function (f) {
            busy--;
            delete waiting[c.key];
            if (f !== null) {
                var m = mem(), ks = Object.keys(m);
                if (ks.length > 400) ks.slice(0, 100).forEach(function (k) { delete m[k]; });
                m[c.key] = f;
                clearTimeout(next.save); next.save = setTimeout(function () { TV.save("tonightFilms", films); }, 3000);
            }
            next();
        });
    }

    /* ---------- the row's lines ---------- */
    function items() {
        if (TV.pref("tvGuide") === false || !TV.epg || !TV.epg.range) return [];
        var w = evening(), now = Date.now(), out = [], list = channels(), tmdb = TV.meta && TV.meta.enabled();
        if (TV.epg.ensure) TV.epg.ensure(list);
        list.forEach(function (ch, ci) {
            TV.epg.range(ch, w.from - 3 * 3600000, w.to + 60000).forEach(function (p) {
                if (!p[2] || p[0] < w.from || p[0] > w.to || p[1] <= now) return;
                var f = filmOf(p[2]);
                if (f === undefined && tmdb) ask(p[2]);
                out.push({ id: "tonight:" + ch.id + ":" + p[0], kind: "tonight", title: p[2], name: p[2], ch: ch, p: p, ci: ci, film: f || null });
            });
        });
        out.sort(function (a, b) { return (b.film ? 1 : 0) - (a.film ? 1 : 0) || a.p[0] - b.p[0] || a.ci - b.ci; });
        out = out.slice(0, MAX);
        shownSig = sig(out);
        return out;
    }
    function sig(list) { return list.map(function (x) { return x.id + (x.film ? "f" : ""); }).join("|"); }

    /* The guide or TMDB's answers came after Home was drawn: Home again, only when the row would change, and once nobody
       is pressing keys on it (its rows would move under the remote); else the next time Home shows */
    var shownSig = "", soonTimer = null;
    function soon() {
        clearTimeout(soonTimer);
        var tries = 0;
        soonTimer = setTimeout(function again() {
            if (!TV.homeRows || !TV.shell || TV.pref("tvGuide") === false || (TV.simple && TV.simple.on())) return;
            if (((TV.pref("homeRows") || {}).hidden || {}).tonight) return;
            if (sig(itemsQuiet()) === shownSig) return;
            var busy = TV.shell.current() === "home" && (Date.now() - (TV.keyAt || 0) < 4000 || TV.topNav() !== TV.shell.screen || TV.osd.isOpen());
            if (busy && ++tries < 10) { soonTimer = setTimeout(again, 3000); return; }
            if (busy && TV.homeRows.later) TV.homeRows.later(); else TV.homeRows.changed();
        }, 2500);
    }
    // the lines as they would be now, without asking TMDB nor the guide for more
    function itemsQuiet() {
        var w = evening(), now = Date.now(), out = [];
        channels().forEach(function (ch, ci) {
            TV.epg.range(ch, w.from - 3 * 3600000, w.to + 60000).forEach(function (p) {
                if (!p[2] || p[0] < w.from || p[0] > w.to || p[1] <= now) return;
                out.push({ id: "tonight:" + ch.id + ":" + p[0], p: p, ci: ci, film: filmOf(p[2]) || null });
            });
        });
        out.sort(function (a, b) { return (b.film ? 1 : 0) - (a.film ? 1 : 0) || a.p[0] - b.p[0] || a.ci - b.ci; });
        return out.slice(0, MAX);
    }
    TV.epg.onUpdate(function () { soon(); });

    /* ---------- a card: the programme's picture (a film's TMDB backdrop and poster), its time and channel ---------- */
    function picture(art, url, size) {
        if (!url) return;
        var im = new Image();
        im.onload = function () {
            if (im.naturalWidth < 60 || im.naturalHeight < 60) return;
            var old = art.querySelector(".card__img");
            if (old) old.parentNode.removeChild(old);
            im.className = "card__img";
            art.insertBefore(im, art.firstChild);
            var fb = art.querySelector(".card__fallback");
            if (fb) fb.style.display = "none";
        };
        im.src = TV.sized(url, size || "w780");
    }
    function card(x) {
        var c = TV.card.wide({ id: x.id, kind: "tonight", title: x.title, name: x.title }, { sub: TV.hhmm(x.p[0]) + "  ·  " + x.ch.name });
        var art = c.querySelector(".card__art"), fb = art.querySelector(".card__fallback");
        // no picture yet (or none): the channel's logo, not the title twice
        if (fb && TV.logoBox) { fb.textContent = ""; var lg = el("div", "tn__logo"); fb.appendChild(lg); TV.logoBox(lg, x.ch); }
        c._art = function () {
            function guidePic() { if (TV.epg.artOf) TV.epg.artOf(x.ch, x.p).then(function (u) { picture(art, u); }); }
            if (!x.film || !TV.meta.enabled()) { guidePic(); return; }
            TV.meta.lookup({ kind: "movie", title: x.film.t, name: x.film.t, year: x.film.y }, x.film.id).then(function (m) {
                if (!m) { guidePic(); return; }
                if (m.backdrop) picture(art, m.backdrop); else guidePic();
                if (m.poster) { var po = el("div", "tn__poster"); po.style.backgroundImage = TV.cssUrl(TV.sized(m.poster, "w185")); art.appendChild(po); art.classList.add("has-tnposter"); }
                var r = m.imdb ? TV.meta.imdbBadge(m.imdb) : m.tmdb ? "<span class='imdb'><b>TMDB</b><span>" + TV.meta.fmt(m.tmdb) + "</span></span>" : "";
                if (r) art.appendChild(el("div", "tn__rate", r));
            });
        };
        return c;
    }

    /* ---------- OK: watch it, be reminded of it, record it ---------- */
    function open(x) {
        if (!x || !x.ch) return;
        var now = Date.now(), items = [], list = channels();
        if (x.p[0] <= now && x.p[1] > now) items.push({ label: T("Watch {ch} Now", { ch: x.ch.name }), icon: "play", run: function () { TV.live.play(x.ch, list); } });
        if (TV.reminders) items = items.concat(TV.reminders.items(x.ch, x.p));
        if (TV.rec && TV.HELPED) items = items.concat(TV.rec.items(x.ch, x.p));
        if (!items.length) items.push({ label: T("Watch {ch} Now", { ch: x.ch.name }), icon: "play", run: function () { TV.live.play(x.ch, list); } });
        TV.menu(x.title + "  ·  " + TV.hhmm(x.p[0]), items);
    }

    var css = document.createElement("style");
    css.textContent =
        ".tn__poster { position: absolute; left: 14px; top: 14px; bottom: 14px; width: 100px; border-radius: 10px; background: #222 center / cover no-repeat; box-shadow: 0 6px 18px rgba(0, 0, 0, 0.55); }" +
        ".has-tnposter .card__wtxt { padding-left: 128px; }" +
        ".tn__rate { position: absolute; right: 12px; top: 12px; padding: 4px 8px; border-radius: 10px; background: rgba(0, 0, 0, 0.6); }" +
        ".tn__logo { width: 150px; height: 84px; margin: 0 auto 70px; border-radius: 14px; background: #fff center / contain no-repeat; background-origin: content-box; padding: 8px; color: #000; font-size: 20px; font-weight: 700; display: flex; align-items: center; justify-content: center; text-align: center; overflow: hidden; }";
    (document.head || document.documentElement).appendChild(css);

    TV.tonight = { items: items, title: title, card: card, open: open };
})(window);
