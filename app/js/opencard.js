/* ============================================================
   opencard.js: (3.0) opening cards, as on Netflix's TV home. A
   poster you stay on (0.8 s) in a row of Home, in Movies or in
   Series widens into a wide card in its own row: its picture, its
   name, one line (new episode or time left, rating, year or
   seasons), then its trailer inside it. The others in the row step
   aside. Moving on closes it at once (120 ms).
   How it moves: the wide card is laid over the poster at its final
   size and shown through a window that slides open; the neighbors
   slide with it. Only transform and opacity change, so the page is
   never laid out again. Nothing is made, read or asked while keys
   come: a timer, and that is all.
   Not on phones (no title is "selected" there) nor while the mouse
   leads (the row would slide away under it), not in Light Mode
   unless asked for (Settings > Display > Appearance), not over the
   wide cards (js/look.js Movie and Series Cards: Wide Pictures).
   The trailer is js/preview.js's, with all its rules.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, el = TV.el, esc = TV.esc, T = TV.t, D = TV.data, html = document.documentElement;
    var LOOK = 350, OPEN = 800, LATE = 3500, OUT = 120, AIR = 18;
    var cur = null, looks = null, opens = null, lates = null, closing = null;

    // Settings: on at first, except in Light Mode and with Reduce Motion (the row would jump)
    function wanted() {
        var v = TV.pref("openCards");
        return v === undefined || v === null ? !TV.SMALL && !TV.pref("reduceMotion") : !!v;
    }
    function on() { return wanted() && !TV.PHONE && !TV.PORTRAIT && !TV.NATIVE && !html.classList.contains("is-mouse"); }
    function live() { return html.classList.contains("is-lively"); }

    /* want(owner, item, still, card, box): the page "owner" has this title selected now, on this card of this row or grid
       (box: a TV.Strip or a TV.Grid). true: the card opens and has the trailer, the page's own preview stays away.
       item null: nothing is selected there any more (under a title's page or a menu, the card waits as it is) */
    function want(owner, item, still, card, box) {
        if (!item && cur && cur.owner === owner && TV.topNav() !== TV.shell.screen) return true;
        var can = !!item && !!card && card.classList.contains("card--poster") && (item.kind === "movie" || item.kind === "series") && on();
        if (can && cur && cur.card === card && cur.item === item && card.parentNode) {
            cur.still = still;
            if (cur.o) trailer(cur); else if (!looks && !opens && !lates) arm(cur);
            return !cur.plain;
        }
        drop();
        if (!can) return false;
        cur = { owner: owner, item: item, still: still, card: card, box: box };
        arm(cur);
        return true;
    }
    function leave(owner) { if (cur && (!owner || cur.owner === owner)) drop(true); }
    // (3.1, #211) Preview Delay on Right Away: the card itself opens sooner too
    function soon() { return !!TV.preview && TV.preview.delay() < 1000; }
    function openAt() { return soon() ? 450 : OPEN; }
    function arm(w) {
        clear();
        looks = setTimeout(function () { looks = null; if (ok(w)) look(w); }, soon() ? 150 : LOOK);
        opens = setTimeout(function () { opens = null; w.due = true; open(w); }, openAt());
        // no picture of it: it stays a poster, and the page's own preview has it (Trailer Previews)
        lates = setTimeout(function () { lates = null; if (cur === w && !w.o) plain(w); }, LATE);
    }
    function clear() { clearTimeout(looks); clearTimeout(opens); clearTimeout(lates); looks = opens = lates = null; }
    function ok(w) { return cur === w && !document.hidden && !!w.card.parentNode && w.card.classList.contains("is-focused") && w.still(); }
    function plain(w) {
        clearTimeout(lates); lates = null;
        if (cur !== w || w.plain) return;
        w.plain = true;
        if (TV.preview && w.still()) TV.preview.want(w.owner, w.item, w.still);
    }

    /* ---------- before it opens: what TMDB knows, the picture and the name's drawing, downloaded and decoded ---------- */
    function look(w) {
        var it = w.item, done = function (m) {
            if (cur !== w || w.asked) return;
            w.asked = true;
            w.meta = m || null;
            var own = D.ownInfo && D.ownInfo(it), url = (own && it.backdrop) || (m && m.backdrop) || it.backdrop || "";
            if (!url) { w.none = true; open(w); return; }
            picture(TV.sized(url, "w780"), function (im) { w.pic = im; w.none = !im; open(w); });
            // the title's own drawing; its name in letters when there is none, or when your playlist's words come first
            if (m && m.logo && !own) picture(TV.sized(m.logo, "w500"), function (im) { w.logo = im; if (w.o && im) naming(w); });
        };
        if (TV.meta.enabled()) TV.meta.lookup(it).then(done, function () { done(null); }); else done(null);
    }
    function picture(url, then) {
        var im = new Image();
        im.onload = function () {
            if (im.naturalWidth < 60) { then(null); return; }
            if (im.decode) im.decode().then(function () { then(im); }, function () { then(im); }); else then(im);
        };
        im.onerror = function () { then(null); };
        im.src = url;
    }

    /* ---------- the line under it ---------- */
    function left(r) { return r && r.dur && !r.done && !r.upNext ? T("{n} min left", { n: Math.max(1, Math.round((r.dur - r.pos) / 60)) }) : ""; }
    // { text, cls }: what is new, or where you are. The same rules as the covers' own marks (js/ui.js seenMark, tags)
    function state(it) {
        var r = D.resumeOf(it.id), marks = TV.pref("coverMarks") !== false, st, air, ep;
        if (it.kind === "movie") return { text: !marks || D.watched(it) ? "" : left(r) };
        st = marks ? D.seriesState(it) : null;
        if (st && st.st === "new") return { text: st.season ? T("New Season") : T("New Episode"), cls: " is-mine" };
        air = TV.airing ? TV.airing(it.id) : null;
        if (air && air.isNew && !(r && r.at > air.when)) return { text: T("New Episode"), cls: " is-new" };
        ep = marks && left(r) && String(r.epLabel || "").split(" · ")[0];
        return { text: ep ? ep + " · " + left(r) : "" };
    }
    function line(w) {
        var it = w.item, m = w.meta || {}, s = state(it), bits = [], rate = w.card.querySelector(".card__rate .imdb"), y = m.year || it.year;
        // (3.1) in the Calendar, the day and the episode its cover says
        if (w.card._said) return "<span class='oc__state is-mine'>" + esc(w.card._said) + "</span>" + (m.imdb ? "<span class='dot'></span>" + TV.meta.imdbBadge(m.imdb) : "");
        if (s.text) bits.push("<span class='oc__state" + (s.cls || "") + "'>" + esc(s.text) + "</span>");
        // the mark the poster shows (yours when your playlist's words come first), else IMDb's
        if (rate) bits.push(rate.outerHTML); else if (m.imdb) bits.push(TV.meta.imdbBadge(m.imdb));
        if (it.kind === "series" && m.seasons) bits.push("<span>" + esc(m.seasons > 1 ? T("{n} seasons", { n: m.seasons }) : T("1 season")) + "</span>");
        else if (y) bits.push("<span>" + esc(String(y)) + "</span>");
        return bits.join("<span class='dot'></span>");
    }
    function naming(w) {
        var n = w.o.querySelector(".oc__name"), im = w.logo;
        if (!n) return;
        n.innerHTML = "";
        if (im) { im.className = "oc__logo"; im.alt = ""; n.appendChild(im); }
        else n.appendChild(el("div", "oc__title", esc(w.item.title || w.item.name || "")));
    }

    /* ---------- open ---------- */
    function open(w) {
        if (!w.due || w.o || cur !== w) return;
        if (w.none) { plain(w); return; }
        if (!w.pic) return;                              // still coming: it opens then
        if (!ok(w)) return;                              // (Back from a page: want() starts again)
        clear();
        tidy();
        var card = w.card, art = card.querySelector(".card__art"), w0 = art.offsetWidth, h = art.offsetHeight, W = Math.round(h * 16 / 9), extra = W - w0;
        if (!w0 || extra < 40) { plain(w); return; }
        var o = el("div", "oc"), txt = card.querySelector(".card__linetxt"), bar = art.querySelector(".card__bar"), line0 = line(w);
        o.style.width = W + "px"; o.style.height = h + "px";
        o.innerHTML = "<div class='oc__clip'><div class='oc__win'><div class='oc__in'><div class='oc__pic'></div><div class='oc__tv'></div><div class='oc__shade'></div>" +
            "<div class='oc__name" + (bar ? " is-up" : "") + "'></div></div></div></div><div class='card__art oc__ring'></div><div class='oc__meta'>" + line0 + "</div>" +
            "<div class='oc__meta oc__meta--named'><b dir='auto'>" + esc(w.item.title || w.item.name || "") + "</b>" + (line0 ? "<span class='dot'></span>" + line0 : "") + "</div>";
        o.querySelector(".oc__pic").appendChild(w.pic);
        if (bar) o.querySelector(".oc__in").appendChild(bar.cloneNode(true));
        if (txt) [].forEach.call(o.querySelectorAll(".oc__meta"), function (x) { TV.start(x, txt.offsetLeft + "px"); });          // (the Top 10: after its rank)
        w.o = o;
        naming(w);
        w.win = o.querySelector(".oc__win"); w.inn = o.querySelector(".oc__in");
        w.extra = extra;
        shut(w);
        card.appendChild(o);
        var go = aside(w, w0, W);
        if (live()) o.offsetWidth;                       // the closed window is where the move starts from
        else o.classList.add("is-still");
        w.win.style.transform = w.inn.style.transform = "none";
        o.classList.add("is-on");
        card.classList.add("is-open");
        w.moved = go;
        go.forEach(function (g) { g.c.classList.add("is-aside"); g.c.style.transform = g.t; });
        trailer(w);
    }
    // the window at the poster's width, the middle of the picture in it
    function shut(w) {
        w.win.style.transform = TV.tx(-w.extra, w.card);
        w.inn.style.transform = TV.tx(Math.round(w.extra / 2), w.card);
    }
    /* Where the others go: those after it make room, and the whole row slides back when the wide card would pass the page's
       margin. Counted from the row's own numbers (js/ui.js), nothing is measured but the growth of the selected card */
    function aside(w, w0, W) {
        var b = w.box, list = b.cards, i = b.index, grid = b.cols !== undefined, m = /matrix\(([^,]+)/.exec(getComputedStyle(w.card).transform || ""), s = m ? +m[1] || 1 : 1;
        var step = grid ? b.cw : b.step(), at = grid ? i % b.cols : i, from = grid ? i - at : 0, page = grid ? b.clip.offsetWidth || 1920 : b.width, side = grid ? 96 : b.left;
        // end: where the last card of a row ends
        var x = side + at * step - (grid ? 0 : b.scroll), more = Math.round((W - w0) * s), end = grid ? side + (b.cols - 1) * step + w0 : page - side;
        var over = Math.max(0, Math.round(x + w0 + more - end)), out = [];
        for (var k = 0; k < (grid ? b.cols : list.length); k++) {
            var c = list[from + k], cx = side + k * step - (grid ? 0 : b.scroll), by = (k > at ? more + AIR : 0) - over;           // (3.1, #211) AIR: its shadow and its trailer stay clear of the next one
            if (!c || !by || cx > page + more || cx < -step) continue;
            out.push({ c: c, t: TV.tx(by, c) + (k === at ? " scale(" + s + ")" : "") });
        }
        return out;
    }
    function trailer(w) {
        if (!TV.preview || !w.o) return;
        TV.preview.want("card", w.item, function () { return cur === w && !!w.o && w.still(); }, w.o.querySelector(".oc__tv"));
    }

    // js/preview.js: its picture is there, or gone. The title's logo leaves the video (which often has the name written in it
    // too) and the name goes to the line under the card
    function playing(yes) { if (cur && cur.o) cur.o.classList.toggle("is-playing", yes); }

    /* ---------- closed ---------- */
    // now: nothing is seen of it (another page came): no movement
    function drop(now) {
        var w = cur;
        clear();
        cur = null;
        if (!w || !w.o) return;
        tidy();
        if (TV.preview) TV.preview.leave("card");
        now = now || !live();
        w.moved.forEach(function (g) { g.c.classList.remove("is-aside"); if (!now) g.c.classList.add("is-back"); g.c.style.transform = ""; });
        w.card.classList.remove("is-open");
        if (!now) w.card.classList.add("is-back");
        w.o.classList.remove("is-on"); w.o.classList.add("is-off");
        if (!now) shut(w);
        closing = w;
        if (now) tidy(); else w.timer = setTimeout(tidy, OUT + 60);
    }
    // the one that just closed, taken out of the page
    function tidy() {
        var w = closing;
        closing = null;
        if (!w) return;
        clearTimeout(w.timer);
        w.card.classList.remove("is-back");
        w.moved.forEach(function (g) { g.c.classList.remove("is-back"); });
        if (w.o.parentNode) w.o.parentNode.removeChild(w.o);
    }

    // the setting changed, a phone turned, the mouse took the lead
    TV.onPref(function (k) { if (k === "openCards" || k === "cardShape" || k === "theme" || k === "reduceMotion") leave(); });

    TV.openCard = { playing: playing,
        want: want, leave: leave,
        wanted: wanted,                                                 // Settings shows it
        moving: function () { return !!cur && !cur.plain; },            // js/home.js: the page's picture waits for it
        // js/ui.js TV.Grid: covers made again or moved while one is open
        moved: function (box, card) { if (cur && cur.box === box && cur.card !== card) drop(true); },
        // js/preview.js: the trailer as long after you came as Preview Delay says (3.1, #211: 2 s always before), never
        // before the card has finished opening
        delay: function () { return Math.max(320, TV.preview.delay() - openAt()); }
    };
})(window);
