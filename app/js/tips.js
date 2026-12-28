/* ============================================================
   tips.js (3.8.3): what APL TV can do, said where it is. A small bubble
   names a feature the moment you come near its button and have never
   opened it: What People Say on a movie you watched, the Cinema Passport
   in Settings, Match View on a match being played.
     - Only to those who have it: the button is on this page, and a
       Supporter's feature is told to Supporters only (never an ad: with
       a padlock on the button, no bubble). Not on a kids profile.
     - Never in the way: it takes no key and no focus, it covers neither
       the button nor what you are on, it leaves after 9 seconds or once
       you move away. One at a time, three minutes apart, five a day.
     - Each one twice at most, a week apart, and no more once its button
       was pressed. Settings > Display > Feature Tips turns them off.
   A button says which one it carries: data-tip="passport" (several names:
   the first one still to be told).
   ============================================================ */
(function (global) {
    "use strict";
    var TV = global.TV, T = TV.t, esc = TV.esc, doc = global.document;

    var GAP = 180000, DAILY = 5, AGAIN = 7 * 86400000, TIMES = 2, READ = 2500, STAY = 9000;
    // how far from what you are on (page pixels): the buttons of the same line, three rows of a list
    var NEAR_X = 900, NEAR_Y = 330;

    /* fan: Supporters only. can: has it here. known: used already, whatever this file saw */
    var TIPS = {
        passport: { icon: "globe", name: T("Cinema Passport"), text: T("The countries, the decades and the actors of all you watched, stamped in a small booklet.") },
        opinions: { icon: "quote", name: T("What People Say"), text: T("You watched it: see how others felt about it, and what they say.") },
        podcasts: { icon: "podcast", name: T("Podcasts"), text: T("To listen to or to watch, free, without a playlist."), known: function () { return !!TV.podcasts && TV.podcasts.mine().length > 0; } },
        ask: { icon: "ask", name: T("Ask APL TV"), text: T("Say what you want to watch, what to change, or what does not work.") },
        friends: { icon: "friends", name: T("Friends"), text: T("Add your friends, see who is on APL TV, and invite them to watch with you.") },
        party: { icon: "person", name: T("Watch Together"), text: T("The same movie at the same second, each on their own APL TV.") },
        league: { icon: "cup", name: "Couch Cup", text: T("Predict the scores with your friends") },
        history: { icon: "upload", name: T("Bring Your History"), text: T("Ticks here what you watched on Netflix, Letterboxd or IMDb.") },
        simkl: { icon: "link", name: "Simkl", text: T("New: your lists and what you watched, the same here and in Simkl's other apps."), known: function () { return !!(TV.simkl && TV.simkl.linked()); } },
        showtime: { fan: 1, icon: "ticket", name: T("Showtime"), text: T("The lights go down, a trailer, the curtain: your movie as at the cinema.") },
        ratings: { fan: 1, icon: "grid", name: T("Map of Episode Ratings"), text: T("Every episode's rating at a glance: the great ones and the weak ones.") },
        store: { fan: 1, icon: "film", name: T("Video Store"), text: T("Walk between shelves filled with your own movies and series.") },
        together: { fan: 1, icon: "thumbsUp", name: T("Choose Together"), text: T("Each of you swipes titles on a phone, the TV shows the ones you all want.") },
        own: { fan: 1, icon: "tv", name: T("Your Channels"), text: T("TV channels made from your movies and series: something is always on.") },
        matchview: { fan: 1, icon: "matchview", name: T("Match View"), text: T("The match goes on, with its lineups, its numbers and its moments beside it.") },
        findline: { fan: 1, icon: "findline", name: T("Find the Scene"), text: T("Type a line you remember: the movie goes to it.") },
        learn: { fan: 1, icon: "words", name: T("Learn with Your Series"), text: T("In this menu: each line in two languages, with a pause to read it."), can: function () { return !!(TV.learn && TV.learn.can()); } },
        family: { fan: 1, icon: "moon", name: T("Family Mode"), text: T("Minutes a day and a bedtime for this child.") }
    };

    function state() { return TV.load("tips", null) || { at: 0, t: {} }; }
    function fan() { return !!(TV.supporter && TV.supporter()); }
    function on() { return TV.pref("tips") !== false && !(TV.profiles && TV.profiles.isKid && TV.profiles.isKid()); }
    function due(id, s, now) {
        var x = TIPS[id], had = s.t[id];
        if (!x || (x.fan && !fan()) || (had && (had.u || had.n >= TIMES || now - had.at < AGAIN))) return false;
        try { return (!x.can || x.can()) && !(x.known && x.known()); } catch (e) { return false; }
    }
    function keep(id, f) {
        var s = state(), x = s.t[id] = s.t[id] || { n: 0, at: 0 };
        f(x, s);
        TV.save("tips", s);
    }
    function used(id) { if (TIPS[id] && !(state().t[id] || {}).u) keep(id, function (x) { x.u = 1; }); }

    /* ---------- where things are ---------- */
    function names(e) { return (e.getAttribute("data-tip") || "").split(" "); }
    // on the screen for good: inside it, shown, and nothing over its middle (another page, a menu, a message)
    function seen(e, r) {
        var x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2, n, o;
        if (!(r.width > 8 && r.height > 8) || x < 8 || y < 8 || x > global.innerWidth - 8 || y > global.innerHeight - 8) return false;
        for (n = e; n && n.nodeType === 1; n = n.parentNode) { o = global.getComputedStyle(n); if (o.visibility === "hidden" || o.display === "none" || +o.opacity < 0.5) return false; }
        n = doc.elementFromPoint(x, y);
        // (the player's page lets the pointer through: what is there is said to be the page behind it)
        if (global.getComputedStyle(e).pointerEvents === "none") return !(n && n.closest && n.closest(".menu, .alert, .sheet"));
        return !n || n === e || e.contains(n) || n.contains(e) || (box && box.contains(n));
    }
    function focusNow() {
        if (TV.PHONE) return null;                            // (a finger: the mark is where the last tap was, not shown)
        var l = doc.querySelectorAll(".is-focused"), i, r;
        for (i = l.length - 1; i >= 0; i--) { r = l[i].getBoundingClientRect(); if (seen(l[i], r)) return { e: l[i], r: r }; }
        return null;
    }
    function apart(a0, a1, b0, b1) { return Math.max(0, b0 - a1, a0 - b1); }
    // page pixels in the screen's (a computer's window, LG's 4K page and a phone draw the page smaller or bigger)
    function scale() { var w = doc.body && doc.body.offsetWidth; return w ? doc.body.getBoundingClientRect().width / w || 1 : 1; }

    /* ---------- the bubble ---------- */
    var box = null, cur = null, timers = [], watch = 0, rest = 0, brief = {};
    function make() {
        box = TV.el("div", "tip"); box.setAttribute("role", "status");
        doc.body.appendChild(box);
        // a finger or the mouse on it: read, it goes; the touch is not for what is under it
        ["touchstart", "mousedown", "pointerdown"].forEach(function (k) { box.addEventListener(k, function (e) { e.stopPropagation(); }, true); });
        ["touchend", "click"].forEach(function (k) { box.addEventListener(k, function (e) { e.stopPropagation(); if (e.cancelable) e.preventDefault(); hide(); }, true); });
    }
    function place() {
        var k = scale(), b0 = doc.body.getBoundingClientRect(), W = global.innerWidth / k, H = global.innerHeight / k, M = TV.PORTRAIT ? 24 : 48, G = 20;
        var S = TV.safe || { top: 0, bottom: 0, left: 0, right: 0 }, foot = TV.PORTRAIT && TV.barRoom && !(cur.e.closest && cur.e.closest("#tabs")) ? TV.barRoom() : 0;
        var r = cur.e.getBoundingClientRect(), f = focusNow(), w = box.offsetWidth, h = box.offsetHeight;
        var t = { l: r.left / k, r: r.right / k, t: r.top / k, b: r.bottom / k }, o = f && f.e !== cur.e && !f.e.contains(cur.e) && !cur.e.contains(f.e) ? { l: f.r.left / k, r: f.r.right / k, t: f.r.top / k, b: f.r.bottom / k } : null;
        var mid = (t.l + t.r) / 2, x = Math.max(M + S.left, Math.min(W - M - S.right - w, mid - w / 2)), side = "", y;
        // a line of a list as wide as the page: the bubble at its end
        if (t.r - t.l > w * 1.3) { mid = doc.documentElement.dir === "rtl" ? t.l + w / 2 + 30 : t.r - w / 2 - 30; x = mid - w / 2; }
        function free(y0) { return y0 >= M + S.top && y0 + h <= H - Math.max(M / 2, foot + 12) - S.bottom && !(o && x < o.r + 6 && x + w > o.l - 6 && y0 < o.b + 6 && y0 + h > o.t - 6); }
        // under it; over it in the player, whose timeline is under its buttons; the other side when something is there
        var up = t.t - G - h, down = t.b + G, over = !!(cur.e.closest && cur.e.closest(".osd"));
        if (!free(over ? up : down)) over = !over;
        if (!free(over ? up : down)) return false;
        side = over ? "is-over" : "is-under"; y = over ? up : down;
        box.className = "tip " + side;
        box.style.right = "auto";          // (Arabic: the css says right: 0)
        box.style.left = Math.round(x - b0.left / k) + "px"; box.style.top = Math.round(y - b0.top / k) + "px";
        // (its small point under or over the button; written here, not in the css: Arabic would turn it to the other side)
        box.lastChild.style.left = Math.round(Math.max(36, Math.min(w - 36, mid - x))) + "px";
        cur.x = r.left; cur.y = r.top;
        return true;
    }
    function show(id, e) {
        var x = TIPS[id];
        if (!box) make();
        cur = { id: id, e: e, since: Date.now() };
        box.className = "tip"; box.innerHTML = "<i>" + TV.icon(x.icon, 34) + "</i><div><span class='tip__n'>" + esc(x.name) + "</span><span class='tip__t'>" + esc(x.text) + "</span></div><em></em>";
        if (!place()) { cur = null; box.className = "tip"; return false; }
        global.requestAnimationFrame(function () { if (cur) box.classList.add("is-on"); });
        clearInterval(watch); watch = setInterval(follow, 300);
        TV.log("tip: " + id);
        return true;
    }
    function hide() {
        if (!cur) return;
        var c = cur, now = Date.now();
        cur = null; clearInterval(watch);
        box.classList.remove("is-on");
        // told once it was there long enough to be read; gone before: another time, and the third time is one
        rest = now + 15000;
        if (now - c.since < READ && (brief[c.id] = (brief[c.id] || 0) + 1) < 3) return;
        keep(c.id, function (x, s) { var d = new Date(now).toDateString(); s.n = s.d === d ? (s.n || 0) + 1 : 1; s.d = d; x.n++; x.at = s.at = now; });
    }
    // the page moves, its buttons are drawn again, or it is another page: the bubble follows, or goes
    function follow() {
        if (!cur) { clearInterval(watch); return; }
        if (Date.now() - cur.since > STAY) { hide(); return; }
        if (!doc.body.contains(cur.e)) cur.e = [].filter.call(doc.querySelectorAll("[data-tip]"), function (e) { return names(e).indexOf(cur.id) >= 0 && seen(e, e.getBoundingClientRect()); })[0];
        if (!cur.e) { hide(); return; }
        var r = cur.e.getBoundingClientRect();
        var f = focusNow();
        if (!seen(cur.e, r) || !near(r, f) || said(cur.e, cur.id, f)) { hide(); return; }
        // the button moved, or you are now under the bubble: to its other side, else away
        if ((Math.abs(r.left - cur.x) + Math.abs(r.top - cur.y) > 3 || (f && f.e !== cur.e && !cur.e.contains(f.e) && touch(f.r, box.getBoundingClientRect()))) && !place()) hide();
    }

    /* ---------- when: the remote, the finger or the mouse has just stopped ---------- */
    function near(r, f) {
        if (!f) return true;                                 // nothing has the focus (a finger): what is on the screen is near
        var k = scale();
        return apart(r.left, r.right, f.r.left, f.r.right) / k <= NEAR_X && apart(r.top, r.bottom, f.r.top, f.r.bottom) / k <= NEAR_Y;
    }
    function touch(a, b) { return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top; }
    // Settings: the line you are on already has its words at the side, and on a phone each line has them under its name
    function said(e, id, f) { return e.classList.contains("srow") && (TV.PHONE || (!!f && f.e === e)) && e.textContent.trim().indexOf(TIPS[id].name) === 0; }
    function look() {
        var now = Date.now(), s, l, f, best = null, i, j, n, r, d, a = doc.activeElement;
        if (cur || now < rest || !on() || (a && /^(INPUT|TEXTAREA)$/.test(a.tagName)) || doc.hidden) return;
        s = state();
        if (now - s.at < GAP || (s.d === new Date(now).toDateString() && s.n >= DAILY)) return;
        l = doc.querySelectorAll("[data-tip]");
        if (!l.length) return;
        f = focusNow();
        for (i = 0; i < l.length; i++) {
            for (n = names(l[i]), j = 0; j < n.length && !due(n[j], s, now); j++);
            if (j === n.length) continue;
            r = l[i].getBoundingClientRect();
            if (!near(r, f) || !seen(l[i], r) || said(l[i], n[j], f)) continue;
            d = f ? apart(r.left, r.right, f.r.left, f.r.right) + apart(r.top, r.bottom, f.r.top, f.r.bottom) : r.top;
            if (!best || d < best.d) best = { id: n[j], e: l[i], d: d };
        }
        if (best) show(best.id, best.e);
    }
    // looked at three times: a page's buttons can come after it (a title's, once TMDB answered)
    function stir() {
        timers.forEach(clearTimeout);
        timers = cur ? [setTimeout(follow, 60)] : [900, 2400, 5000].map(function (ms) { return setTimeout(look, ms); });
    }
    TV.addHotkey(function (code) {
        if (code === TV.KEY.ENTER) {
            var f = doc.querySelectorAll(".is-focused[data-tip]"), i;
            for (i = 0; i < f.length; i++) if (seen(f[i], f[i].getBoundingClientRect())) { names(f[i]).forEach(function (id) { if (!(TIPS[id] || {}).can || (cur && cur.id === id)) used(id); }); hide(); }
        }
        stir();
    });
    if (TV.TOUCH || TV.DESKTOP) ["touchend", "scroll", "mouseup", "wheel"].forEach(function (k) { global.addEventListener(k, stir, { capture: true, passive: true }); });

    TV.tips = { used: used, look: look, hide: hide, now: function () { return cur && cur.id; }, all: TIPS };
})(window);
