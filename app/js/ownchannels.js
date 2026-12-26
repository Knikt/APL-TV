/* ============================================================
   ownchannels.js (Supporter): YOUR OWN CHANNELS.
   Your movies and series become TV channels in a group "Your Channels" of Live TV and the Guide: you open one and something
   is already playing, at the minute where it "is" now; ▲ ▼ go to the next channel; the Guide shows what is on, what comes next
   and tonight.
   - A few channels are made by themselves from what you really have (a series you love, Comedy, 80s and 90s Movies, Family,
     Saturday Night Movie, a universe, Because You Watched). You make your own too (name, what goes in it), up to 20; each can
     be renamed, hidden or deleted. Only the definitions are kept (the pref ownChans, synced with the account as all prefs are).
   - The programme is WORKED OUT, never stored: from the channel, the day and a seed, the same for the same day on every screen
     that has the same playlists. A title is the n-th of a walk through the playlist's own lists (a "permutation" with a stride
     coprime to their size: no repeat, no list of 100,000 titles made or kept, a title found by its place). Starts are on
     5 minutes. A day is made when it is asked (today, tomorrow), a few hundred bytes a channel.
   - The channel looks like a live one to the rest of the app (the same fields, ch.own = true): js/epg.js asks list(ch) here,
     js/data.js channelsIn("own") gives the group, js/live.js plays it as a movie opened at the minute (begin, then the player's
     own start), js/osd.js gives it a menu of its own. Recording, timeshift, replay, backup channels and multiview never see it
     (no source, no address). One stream at a time, nothing opened ahead.
   - Between two titles: a black card with the next title's name for a few seconds. No advertisement.
   - What plays here fills neither Continue Watching nor "watched": only Watch From the Start does (an ordinary play).
   Not a Supporter: the group has the one channel of the day to try, and its menu shows what the rest is.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, T = TV.t, D = TV.data, el = TV.el, esc = TV.esc;
    var MAX = 20, GRID = 5, TRIES = 60, SINCE = 20089;      // SINCE: the day (1 January 2025) a series in order began, if its definition says no other

    /* ---------- small tools ---------- */
    function hash(s) { var h = 2166136261; s = String(s); for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 16777619) >>> 0; } return h >>> 0; }
    function rng(seed) { var a = seed >>> 0; return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0); }; }
    function gcd(a, b) { while (b) { var t = a % b; a = b; b = t; } return a; }
    function ceil5(m) { return Math.max(GRID, Math.ceil(m / GRID) * GRID); }
    function pad2(n) { return (n < 10 ? "0" : "") + n; }
    function dayStart(ms) { var d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); }
    function dayNext(t0) { var d = new Date(t0); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime(); }
    function dayKey(t0) { var d = new Date(t0); return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
    function dayNum(t0) { var d = new Date(t0); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000); }
    function kids() { return !!(TV.profiles && TV.profiles.isKid()); }
    function nameOf(x) { return (x && (x.title || x.name)) || ""; }

    /* ---------- what the definitions are ---------- */
    /* ownChans: { u: [definitions of yours], a: { "<auto id>": { name, off, ref } } }, hide: the whole group hidden (ownHide) */
    var GENRES = [
        ["comedy", "Comedy", /com[eé]d|humou?r|comic|kom[oö]d|commedia|komedi|كوميد|ضحك/i],
        ["action", "Action", /action|aventure|adventure|azione|aksiyon|acci[oó]n|أكشن|اكشن/i],
        ["drama", "Drama", /dram|drame|دراما/i],
        ["family", "Family", /famil|enfant|kids?\b|junior|jeunesse|ni[nñ]os|infantil|bambini|dzieci|aile|عائل|أطفال/i],
        ["animation", "Animation", /anim|cartoon|dessin|pixar|disney|çizgi|رسوم/i],
        ["scifi", "Science Fiction", /sci-?fi|science|fantas|s-f\b|bilim|خيال/i],
        ["thriller", "Thriller", /thrill|polic|crime|krimi|suspense|gerilim|جريمة|إثارة/i],
        ["romance", "Romance", /romanc|romant|amour|liebe|aşk|رومانس/i],
        ["doc", "Documentary", /docu|doc\b|belgesel|وثائق/i],
        ["classic", "Classics", /classi|cl[aá]sic|klasik|كلاسيك/i]
    ];
    function genreRe(g) { for (var i = 0; i < GENRES.length; i++) if (GENRES[i][0] === g) return GENRES[i][2]; return null; }
    function genreName(g) { for (var i = 0; i < GENRES.length; i++) if (GENRES[i][0] === g) return T(GENRES[i][1]); return ""; }

    function state() { var s = TV.pref("ownChans"); return s && typeof s === "object" && !Array.isArray(s) ? s : { u: [], a: {} }; }
    function saveState(s) { TV.setPref("ownChans", s); bump(); }
    function mine() { var u = state().u; return Array.isArray(u) ? u.filter(function (d) { return d && d.id && d.name; }) : []; }

    /* the channels made by themselves: [id, name, rule]; a rule needs the catalog, so they are made when it is there */
    var autoMemo = null;
    function autos() {
        var cat = D.catalog();
        if (!cat) return [];
        if (autoMemo && autoMemo.m === cat && autoMemo.k === kids()) return autoMemo.list;
        var st = state(), out = [], a = st.a || {};
        function add(id, name, rule) { var o = a[id] || {}; rule.id = "a:" + id; rule.name = o.name || name; rule.auto = true; rule.off = !!o.off; out.push(rule); }
        // a series you love: the one you watched most lately, kept once chosen
        var loved = lovedSeries(a.love && a.love.ref);
        if (loved) add("love", T("{show} All Day", { show: nameOf(loved) }), { k: "s", src: "series", ref: D.titleRef(loved), ord: "seq", love: true });
        add("comedy", T("Comedy"), { k: "ms", g: "comedy" });
        add("retro", T("80s and 90s Movies"), { k: "m", y: [1980, 1999] });
        add("family", T("Family"), { k: "ms", g: "family" });
        add("saturday", T("Saturday Night Movie"), { k: "m", prime: { d: [6], a: 20, b: 24 } });
        var uni = firstUniverse();
        if (uni) add("uni", uni.u.name, { k: "ms", src: "uni", uni: uni.u.id, ord: "seq" });
        var last = lastWatchedMovie();
        if (last) add("byw", T("Because You Watched"), { k: "m", src: "cat", cat: last.cat, from: last.id });
        autoMemo = { m: cat, k: kids(), list: out.filter(viable) };
        return autoMemo.list;
    }
    function lovedSeries(ref) {
        var it = ref && D.fromRef ? D.fromRef(ref) : null;
        if (it && !D.isHidden(it)) return it;
        var l = D.recentlyWatched ? D.recentlyWatched("series") : [];
        for (var i = 0; i < (l || []).length; i++) if (l[i] && !D.isHidden(l[i])) {
            var s = state(); s.a = s.a || {}; s.a.love = s.a.love || {}; s.a.love.ref = D.titleRef(l[i]);
            try { TV.setPref("ownChans", s); } catch (e) {}
            return l[i];
        }
        return null;
    }
    function lastWatchedMovie() {
        var l = D.recentlyWatched ? D.recentlyWatched("movies") : [];
        for (var i = 0; i < (l || []).length; i++) if (l[i] && l[i].cat !== undefined && !D.isHidden(l[i])) return l[i];
        return null;
    }
    function firstUniverse() {
        var U = TV.universes;
        if (!U) return null;
        if (!U.fresh()) { if (!autos.asked) { autos.asked = true; U.ready(function () { autos.asked = false; autoMemo = null; bump(); }); } return null; }
        var l = U.available() || [];
        for (var i = 0; i < l.length; i++) if (l[i].list.length >= 4) return l[i];
        return null;
    }
    /* never an empty channel: a rule that finds fewer than 6 titles of its own is not offered */
    function viable(def) { var p = pools(def); return !!p && enough(def, p); }

    /* ---------- the pools: a way to find the n-th title, without ever making the list ---------- */
    var spaceMemo = { m: null, by: {} };
    function space(kind, g, kidMode) {
        var cat = D.catalog(), key = kind + "|" + g + "|" + (kidMode ? "k" + TV.profiles.kidAge() : "") + "|" + (TV.pref("showAdult") ? "a" : "");
        if (spaceMemo.m !== cat) spaceMemo = { m: cat, by: {} };
        if (spaceMemo.by[key]) return spaceMemo.by[key];
        var arrays = [], re = g ? genreRe(g) : null, part = cat && cat[kind], adult = TV.pref("showAdult");
        if (kidMode) {
            var age = TV.profiles.kidAge();
            ["x:kids", "x:age"].forEach(function (gid) { var l = D.itemsIn(kind, "g:" + gid + age); if (l && l.length) arrays.push(l); });
        } else if (part) {
            part.cats.forEach(function (c) {
                if (c.off || (c.adult && !adult) || (re && !re.test((c.name || "") + " " + (c.raw || "")))) return;
                var a = part.byCat[c.id];
                if (a && a.length) arrays.push(a);
            });
        }
        var cum = [], n = 0;
        arrays.forEach(function (a) { n += a.length; cum.push(n); });
        var sp = { n: n, at: function (i) {
            var lo = 0, hi = cum.length - 1;
            while (lo < hi) { var mid = (lo + hi) >> 1; if (cum[mid] > i) hi = mid; else lo = mid + 1; }
            return arrays[lo][i - (lo ? cum[lo - 1] : 0)];
        } };
        // a kids profile finds the genre by its words only in the titles' names it is allowed: kept as it is (its lists are TMDB's)
        return (spaceMemo.by[key] = sp);
    }
    function listPool(items) { return { n: items.length, at: function (i) { return items[i]; }, list: true }; }
    function pools(def) {
        var cat = D.catalog();
        if (!cat) return null;
        var o = { m: null, s: null }, kid = kids();
        if (def.src === "series" && def.ref) {
            var s = D.fromRef(def.ref);
            if (!s) return null;
            o.s = listPool([s]); o.single = true;
        } else if (def.src === "mylist") {
            var ms = [], ss = [];
            (D.myList() || []).forEach(function (id) { var t = D.titleById(id); if (!t) return; (t.kind === "series" ? ss : ms).push(t); });
            if (ms.length) o.m = listPool(ms);
            if (ss.length) o.s = listPool(ss);
        } else if (def.src === "uni") {
            var u = TV.universes && TV.universes.fresh() ? (TV.universes.available() || []).filter(function (x) { return x.u.id === def.uni; })[0] : null;
            if (!u) return null;
            var um = [], us = [];
            u.list.forEach(function (t) { (t.item.kind === "series" ? us : um).push(t.item); });
            if (um.length) o.m = listPool(um);
            if (us.length) o.s = listPool(us);
            o.story = u.list.map(function (t) { return t.item; });
        } else if (def.src === "cat") {
            var arr = cat.movies.byCat[def.cat] || [];
            if (arr.length) o.m = listPool(arr);
        } else {
            if (def.k.indexOf("m") >= 0) { var a = space("movies", def.g || "", kid); if (a.n) o.m = a; }
            if (def.k.indexOf("s") >= 0) { var b = space("series", def.g || "", kid); if (b.n) o.s = b; }
        }
        return o.m || o.s ? o : null;
    }

    /* what a title may be on this screen, for this profile (the app's own checks: adult categories, hidden titles, kids rules) */
    var bad = {};
    function allowed(x, def, strict) {
        if (!x || bad[x.id]) return false;
        if (!TV.pref("showAdult") && D.catOf(x).adult) return false;
        if (D.isHidden(x)) return false;
        if (def.y && x.kind !== "series" && !(x.year >= def.y[0] && x.year <= def.y[1])) return false;
        if (def.from && x.id === def.from) return false;
        if (strict && !(+x.rating >= 6.5)) return false;
        return true;
    }
    function enough(def, p) {
        // probe a few places: a pool that gives 6 different titles in 240 probes is real
        var r = rng(hash(def.id + "|probe")), seen = {}, n = 0;
        var kinds = [p.m, p.s].filter(Boolean);
        for (var i = 0; i < 240 && n < 6; i++) {
            var q = kinds[i % kinds.length], x = q.at(r() % q.n);
            if (x && !seen[x.id] && allowed(x, def, false)) { seen[x.id] = 1; n++; }
        }
        return n >= (p.single ? 1 : 6);
    }

    /* ---------- lengths ---------- */
    var learnt = null;
    function lens() { return learnt || (learnt = TV.load("ownLens", {}) || {}); }
    function lenKey(x) { return x.kind === "series" ? "s" + x.id : String(x.id); }
    function lenOf(x) {
        var L = lens()[lenKey(x)];
        if (L) return ceil5(L);
        var h = hash(x.id);
        return x.kind === "series" ? 45 : ceil5(90 + h % 35);
    }
    function learn(x, minutes) {
        if (!(minutes >= 5 && minutes < 600)) return false;
        var m = lens(), k = lenKey(x), was = m[k];
        minutes = Math.round(minutes);
        if (was === minutes) return false;
        var keys = Object.keys(m);
        if (keys.length > 1500) delete m[keys[0]];
        delete m[k]; m[k] = minutes;
        TV.save("ownLens", m);
        return ceil5(was || 0) !== ceil5(minutes);
    }

    /* ---------- one day of one channel ---------- */
    var days = {}, memoAll = {}, version = 0;
    function bump() { days = {}; memoAll = {}; version++; chans = null; if (TV.epg && TV.epg.touch) TV.epg.touch(); fireChange(); }
    var listeners = [];
    function fireChange() { listeners.forEach(function (f) { try { f(); } catch (e) {} }); }
    function inPrime(def, ms) {
        var pr = def.prime;
        if (!pr) return false;
        var d = new Date(ms);
        return pr.d.indexOf(d.getDay()) >= 0 && d.getHours() >= pr.a && d.getHours() < pr.b;
    }
    function makeDay(def, t0) {
        var t1 = dayNext(t0), total = Math.round((t1 - t0) / 60000), p = pools(def), out = [];
        if (!p) return out;
        var r = rng(hash(def.id + "|" + dayKey(t0) + "|" + (def.seed || 0))), st = { m: null, s: null }, t = 0, dn = dayNum(t0);
        // the walk through a pool belongs to the channel (its start and its stride), and a day takes the next 96 places of it: the
        // same title is never twice in a day, nor close to itself the day after
        var cr = rng(hash(def.id + "|walk|" + (def.seed || 0)));
        ["m", "s"].forEach(function (k) {
            var q = p[k];
            if (!q) return;
            var n = q.n, stride = 1;
            if (n > 2) { for (var tr = 0; tr < 16; tr++) { stride = 1 + cr() % (n - 1); if (gcd(stride, n) === 1) break; stride = 1; } }
            st[k] = { q: q, s: cr() % n, stride: stride, k: (dn % 100000) * (k === "m" ? 96 : 48) };
        });
        // a series in order, or a universe in its story's order: each place follows the one before, from a start of the day's own
        var seqOf = def.ord === "seq", since = def.since || SINCE;
        // the episodes a day holds, the same for every day: the next day goes on where this one would end (one episode less on a day of 23 hours)
        var per = p.single ? Math.max(1, Math.floor(1440 / lenOf(D.fromRef(def.ref)))) : 0;
        while (total - t >= GRID) {
            var rem = total - t, pick = null, kind;
            for (var tries = 0; tries < TRIES && !pick; tries++) {
                var x, sq = null;
                if (p.single) x = p.s.at(0);
                else if (seqOf && p.story) x = p.story[(Math.max(0, dn - since) * 12 + out.length) % p.story.length];
                else { kind = st.m && st.s ? (r() % 3 ? "m" : "s") : st.m ? "m" : "s"; sq = st[kind]; x = sq.q.at((sq.s + sq.k * sq.stride) % sq.q.n); sq.k++; }
                if (!x || !allowed(x, def, tries < 30 && inPrime(def, t0 + t * 60000))) continue;
                var len = lenOf(x);
                if (len > rem) continue;
                pick = x;
            }
            if (!pick) break;
            var L = Math.min(lenOf(pick), rem);
            var e = p.single ? (seqOf ? Math.max(0, dn - since) * per + out.length : r()) : seqOf && p.story ? Math.max(0, dn - since) * 12 + out.length : (pick.kind === "series" ? r() : 0);
            out.push(prog(def, pick, t0 + t * 60000, t0 + (t + L) * 60000, e));
            t += L;
        }
        // the last minutes (less than a title's length): the last programme keeps them, so the day is whole
        if (out.length && t < total) out[out.length - 1][1] = t1;
        return out;
    }
        function prog(def, x, a, b, e) {
        var title = nameOf(x), lab = x.kind === "series" && x._ownEps && x._ownEps.length ? label(x._ownEps[e % x._ownEps.length]) : "";
        var cat = D.catOf(x), bits = [];
        if (x.kind === "series" && lab) title += " · " + lab;
        if (x.year) bits.push(x.year);
        if (cat && cat.name) bits.push(cat.name);
        var tm = x.tmdb ? "tmdb:" + (x.kind === "series" ? "tv" : "movie") + "/" + x.tmdb : "";
        return [a, b, title, bits.join(" · "), 0, "\n" + tm, undefined, undefined, { x: x, e: e, def: def }];
    }
    function dayList(def, t0) {
        var k = def.id + "|" + dayKey(t0) + "|" + version;
        return days[k] || (days[k] = makeDay(def, t0));
    }
    function listOf(ch) {
        var def = ch.own, now = Date.now(), t0 = dayStart(now), k = def.id + "|" + dayKey(t0) + "|" + version + "|" + (kids() ? "k" : "") + "|" + Math.floor(now / 3600000);
        if (memoAll[k]) return memoAll[k];
        var l = [];
        if (new Date(now).getHours() < 3) l = l.concat(dayList(def, dayStart(t0 - 3600000)));
        l = l.concat(dayList(def, t0), dayList(def, dayNext(t0)));
        wantEps(l, now);
        return (memoAll[k] = l);
    }
    /* the episodes of the series that come on in the next 6 hours, asked one series at a time (their names and lengths), then the days are worked out again once */
    var epQueue = [], epBusy = false, epTimer = null;
    function wantEps(l, now) {
        l.forEach(function (p) { var x = p[8] && p[8].x; if (x && x.kind === "series" && !x._ownEps && !x._ownAsked && p[0] < now + 6 * 3600000 && p[1] > now) { x._ownAsked = 1; epQueue.push(x); } });
        if (epQueue.length && !epBusy) { epBusy = true; setTimeout(nextEps, 400); }
    }
    function nextEps() {
        var x = epQueue.shift();
        if (!x) { epBusy = false; clearTimeout(epTimer); epTimer = setTimeout(bump, 300); return; }
        episodes(x).then(nextEps, nextEps);
    }

    /* ---------- the channels, as the rest of the app sees them ---------- */
    var chans = null;
    /* its logo: the name in one, two or three lines, as large as the tile lets it be. An SVG in an <img> only has the
       screen's own fonts: the same ones are measured here, on a canvas, so nothing goes past the tile's edge */
    var FONT = "-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif", pen = null;
    function wide(t) {                                       // in ems
        if (!pen) { pen = global.document.createElement("canvas").getContext("2d"); }
        if (!pen) return t.length * 0.75;
        pen.font = "800 100px " + FONT;
        return pen.measureText(t).width / 100;
    }
    function logo(name, seed) {
        var h = hash(seed) % 360, best = null, n, W = 266, H = 128;
        // a long word with a hyphen may be cut there ("Samstagabend-Film")
        var words = String(name || "").toUpperCase().replace(/(\S)-(?=\S)/g, "$1-\u0001 ").split(/\s+/).filter(Boolean).slice(0, 10);
        function line(l) { return l.join(" ").replace(/\u0001 ?/g, ""); }
        function cut(k) {                                    // in k lines, the widest one as narrow as can be
            var out = null;
            (function go(from, lines) {
                if (lines.length === k - 1) {
                    if (from >= words.length) return;
                    var l = lines.concat([line(words.slice(from))]), w = Math.max.apply(null, l.map(wide));
                    if (!out || w < out.w) out = { l: l, w: w };
                    return;
                }
                for (var to = from + 1; to < words.length; to++) go(to, lines.concat([line(words.slice(from, to))]));
            })(0, []);
            return out;
        }
        for (n = 1; n <= Math.min(3, words.length); n++) {
            var c = cut(n);
            if (!c) continue;
            c.size = Math.floor(Math.min(W / Math.max(0.1, c.w), H / (n * 1.1), 60));
            if (!best || c.size > best.size * 1.06) best = c;
        }
        if (!best) best = { l: [""], size: 40 };
        var step = best.size * 1.1, y = 90 - step * (best.l.length - 1) / 2 + best.size * 0.355;
        var text = best.l.map(function (t, i) { return "<text x='160' y='" + Math.round(y + step * i) + "'>" + esc(t) + "</text>"; }).join("");
        var svg = "<svg xmlns='http://www.w3.org/2000/svg' width='320' height='180' viewBox='0 0 320 180'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='hsl(" + h + ",70%,46%)'/><stop offset='1' stop-color='hsl(" + ((h + 40) % 360) + ",70%,26%)'/></linearGradient></defs><rect width='320' height='180' rx='22' fill='url(#g)'/><g fill='#fff' font-family=\"" + FONT + "\" font-weight='800' font-size='" + best.size + "' text-anchor='middle'>" + text + "</g></svg>";
        return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    }
    function chanOf(def, i) { return { id: "own:" + def.id, name: def.name, num: i + 1, logo: logo(def.name, def.id), q: "", cat: "own", src: "own", own: def, kind: "live" }; }
    function shown(all) {
        // a Supporter: all of them; not one: the one of the day, to try
        if (TV.supporter()) return all;
        var open = all.filter(function (d) { return !d.off; });
        if (!open.length) return [];
        return [open[dayNum(dayStart(Date.now())) % open.length]];
    }
    function channels() {
        if (chans) return chans;
        var all = mine().concat(autos()).filter(function (d) { return !d.off; });
        var list = shown(all).map(function (d, i) { return chanOf(d, i); });
        // never an empty channel: one whose day has nothing is not in the group
        chans = list.filter(function (c) { return listOf(c).length > 0; });
        chans.forEach(function (c, i) { c.num = i + 1; });
        return chans;
    }
    function offList() { return mine().concat(autos()).filter(function (d) { return d.off; }); }
    function show() { return !TV.pref("ownHide") && channels().length > 0; }
    function trying() { return !TV.supporter(); }
    /* (#206) one of them kept in your Favorites: found by its number, while it is shown */
    function byId(id) { if (!show()) return null; var l = channels(); for (var i = 0; i < l.length; i++) if (l[i].id === id) return l[i]; return null; }

    /* ---------- playing ---------- */
    var endedAt = {}, fails = 0, lastRect = {}, timers = {}, cutT = null, held = false;
    function curOf(ch) { var n = TV.epg.now(ch); return n && n.cur; }
    function episodes(x) {
        if (x._ownEps) return Promise.resolve(x._ownEps);
        return D.seriesInfo(x).then(function (info) {
            var out = [], ss = (info && info.seasons) || {};
            Object.keys(ss).map(Number).sort(function (a, b) { return a - b; }).forEach(function (s) { (ss[s] || []).forEach(function (e) { if (e && e.id !== undefined) out.push(e); }); });
            x._ownEps = out;
            var secs = out.filter(function (e) { return e.dur > 0; }).map(function (e) { return e.dur; }).sort(function (a, b) { return a - b; });
            if (secs.length && learn(x, Math.round(secs[secs.length >> 1] / 60))) x._ownLearn = true;
            return out;
        });
    }
    // ("Episode 3", "Épisode 3": the provider has no name for it, and the number is already said)
    function label(e) { return T("S{s} E{e}", { s: e.season, e: e.episode }) + (e.title && !/^\s*(e|ep|eps|episodio|episódio|odcinek|folge|b[oö]l[uü]m|[eé]pisode|الحلقة)?[ .:_-]*\d+\s*$/i.test(e.title) ? " · " + e.title : ""); }
    /* Opens what is on now: go({ url, start, p, x, ep }) when there is a file to play; else a card and a wait (the end of a
       programme whose file is shorter than its slot) */
    function begin(ch, rect, go, idle) {
        lastRect[ch.id] = rect; held = false; hideCard();
        clearTimeout(timers[ch.id]); clearTimeout(cutT);
        var p = curOf(ch), now = Date.now();
        if (!p) { idle(); wait(ch, 60000, null); return; }
        var m = p[8], x = m.x;
        if (endedAt[ch.id] === p[0]) { idle(); wait(ch, Math.max(1000, p[1] - now), nextOf(ch)); return; }
        function launch(url, ep, dur) {
            var off = Math.max(0, (Date.now() - p[0]) / 1000);
            if (dur && off > dur - 20) { idle(); endedAt[ch.id] = p[0]; wait(ch, Math.max(1000, p[1] - Date.now()), nextOf(ch)); return; }
            var tune = off > 25;
            go({ url: url, start: tune ? off : 0, p: p, x: x, ep: ep, fresh: !tune });
            arm(ch, p);
        }
        if (x.kind === "series") {
            episodes(x).then(function (eps) {
                if (!eps.length) { skip(ch, x); return; }
                if (x._ownLearn) { x._ownLearn = false; bump(); begin(ch, rect, go, idle); return; }
                var e = eps[m.e % eps.length], q = curOf(ch);      // the day may have been made again meanwhile (the length learnt)
                if (q && q[8] && q[8].x === x) { p = q; m = q[8]; e = eps[m.e % eps.length]; }
                p[2] = nameOf(x) + " · " + label(e);
                var url = D.vodUrl(x, e);
                if (!url) { skip(ch, x); return; }
                launch(url, e, e.dur || 0);
            }, function () { skip(ch, x); });
            return;
        }
        var url = D.vodUrl(x);
        if (!url) { skip(ch, x); return; }
        // a movie whose length is not known: asked once (the provider's own info), a second at most, before it starts
        if (!lens()[lenKey(x)] && D.vodInfo) {
            var done = false, t = setTimeout(function () { if (!done) { done = true; launch(url, null, 0); } }, 1500);
            D.vodInfo(x).then(function (inf) {
                if (done) return; done = true; clearTimeout(t);
                var i = inf && (inf.info || inf), secs = i && (parseInt(i.duration_secs, 10) || parseInt(i.dur, 10) || (+i.runtime > 0 ? +i.runtime * 60 : 0));
                // a length that changes the day (the guess was 5 minutes or more off): what is on now is worked out again, once
                if (secs && learn(x, secs / 60)) { begin(ch, rect, go, idle); return; }
                launch(url, null, secs || 0);
            }, function () { if (!done) { done = true; clearTimeout(t); launch(url, null, 0); } });
            return;
        }
        launch(url, null, 0);
    }
    // the programme's own end: the channel goes on to the next one when the clock says so, whatever the file does
    function arm(ch, p) {
        clearTimeout(cutT);
        var ms = p[1] - Date.now();
        if (ms < 500 || ms > 36 * 3600000) return;
        cutT = setTimeout(function () {
            if (held || TV.live.playingNow() !== ch) return;
            TV.live.playChannel(ch, lastRect[ch.id] || TV.player.FULL);
        }, ms + 400);
    }
    function nextOf(ch) { var n = TV.epg.now(ch); return n && n.next ? n.next : null; }
    function wait(ch, ms, next) {
        TV.player.stop();
        card(next ? T("Next") : "", next ? next[2] : nameOf(ch), next ? TV.hhmm(next[0]) : "", ms + 600);
        clearTimeout(timers[ch.id]);
        timers[ch.id] = setTimeout(function () { if (!held && TV.live.playingNow() === ch) TV.live.playChannel(ch, lastRect[ch.id] || TV.player.FULL); }, Math.min(ms, 3600000));
    }
    function skip(ch, x) { bad[x.id] = 1; bump(); retry(ch); }
    function retry(ch) {
        if (++fails > 4) { fails = 0; TV.toast(T("Nothing plays on this channel right now. Try again in a moment."), true); return; }
        setTimeout(function () { if (TV.live.playingNow() === ch) TV.live.playChannel(ch, lastRect[ch.id] || TV.player.FULL); }, 50);
    }
    /* the player's callbacks, for js/live.js */
    function started(ch, r) {
        endedAt[ch.id] = 0;
        if (r.fresh && TV.osd.playing()) card(T("Now"), r.ep ? nameOf(r.x) + " · " + label(r.ep) : nameOf(r.x), TV.hhmm(r.p[0]), 3200);
    }
    function ended(ch, r) {
        if (TV.live.playingNow() !== ch) return;
        endedAt[ch.id] = r.p[0];
        var now = Date.now(), n = TV.epg.now(ch), cur = n && n.cur;
        if (cur && cur[0] !== r.p[0]) { TV.live.playChannel(ch, lastRect[ch.id] || TV.player.FULL); return; }
        wait(ch, Math.max(800, r.p[1] - now), n && n.next);
    }
    function failed(ch, r, e) {
        if (TV.live.playingNow() !== ch) return true;
        TV.log("own channel " + ch.name + ": " + (r && r.x ? nameOf(r.x) : "?") + " failed (" + e + "), the next one");
        if (r && r.x) skip(ch, r.x); else retry(ch);
        return true;
    }
    function timeTick(ch, r) {
        fails = 0;
        if (r.learnt) return;
        var d = TV.player.duration();
        if (!(d > 60)) return;
        r.learnt = true;
        if (learn(r.x, d / 60)) {
            var q = curOf(ch);
            if (q && q[8] && q[8].x === r.x) { r.p = q; arm(ch, q); }
        }
    }

    /* the card between two titles: black, the next title's name */
    var cardEl = null, cardT = null;
    function card(kicker, title, time, ms) {
        if (!TV.osd.playing()) return;
        if (!cardEl) { cardEl = el("div", "ownc"); document.body.appendChild(cardEl); }
        cardEl.innerHTML = (kicker ? "<div class='ownc__k'>" + esc(kicker) + (time ? "  ·  " + esc(time) : "") + "</div>" : "") + "<div class='ownc__t'>" + esc(title) + "</div>";
        cardEl.classList.add("is-on");
        clearTimeout(cardT);
        cardT = setTimeout(function () { if (cardEl) cardEl.classList.remove("is-on"); }, Math.min(ms || 3000, 8000));
    }
    function hideCard() { clearTimeout(cardT); if (cardEl) cardEl.classList.remove("is-on"); }

    /* ---------- Watch From the Start: an ordinary play (Continue Watching and watched count) ---------- */
    function fromStart(ch, back) {
        var p = curOf(ch), m = p && p[8];
        if (!m) return;
        var x = m.x;
        held = true; clearTimeout(cutT); clearTimeout(timers[ch.id]); hideCard();
        function open(url, ep) {
            if (!url) { TV.toast(T("This title isn't available right now.")); return; }
            var o = { url: url, item: x, title: nameOf(x), sub: ep ? label(ep) : (x.year ? String(x.year) : ""), resumeKey: ep ? x.id + "|" + ep.id : x.id, start: 0, onClose: function () { if (back) back(); } };
            if (ep) o.ep = ep;
            TV.osd.vod(o);
        }
        if (x.kind === "series") episodes(x).then(function (eps) { var e = eps.length ? eps[m.e % eps.length] : null; open(e ? D.vodUrl(x, e) : "", e); }, function () { open("", null); });
        else open(D.vodUrl(x), null);
    }

    /* ---------- the menus ---------- */
    function genreItems(pick) { return [{ label: T("Any Genre"), run: function () { pick(""); } }].concat(GENRES.map(function (g) { return { label: T(g[1]), run: function () { pick(g[0]); } }; })); }
    var YEARS = [["", "Any Year", null], ["70", "1970s", [1970, 1979]], ["80", "1980s", [1980, 1989]], ["90", "1990s", [1990, 1999]], ["8090", "80s and 90s", [1980, 1999]], ["00", "2000s", [2000, 2009]], ["10", "2010s", [2010, 2019]], ["20", "2020s", [2020, 2035]]];
    function add(def) {
        var s = state(), u = mine();
        if (u.length >= MAX) { TV.toast(T("You can have up to {n} channels.", { n: MAX }), true); return false; }
        def.id = "u" + (hash(def.name + Date.now()) % 1679616).toString(36);
        def.seed = hash(def.id) % 1000; def.since = dayNum(dayStart(Date.now()));
        s.u = u.concat([def]); s.a = s.a || {};
        saveState(s);
        return true;
    }
    function make(after) {
        if (!TV.supporter()) { TV.becomeSupporter(T("Your own TV channels"), after); return; }
        if (mine().length >= MAX) { TV.toast(T("You can have up to {n} channels.", { n: MAX }), true); return; }
        var def = { k: "ms", g: "", y: null, src: "all", ord: "mix" };
        function finish() {
            if (!def.name) def.name = genreName(def.g) || (def.src === "mylist" ? T("My List") : def.src === "series" ? nameOf(D.fromRef(def.ref)) : T("My Channel"));
            if (!pools(def)) { TV.toast(T("Nothing in your playlists fits this channel."), true); return; }
            if (!enough(def, pools(def))) { TV.toast(T("Too few titles fit this channel: widen it."), true); return; }
            if (add(def)) { TV.toast(T("“{name}” is in Your Channels", { name: def.name })); if (after) after(); }
        }
        function nameIt() { TV.prompt({ title: T("Name of the Channel"), placeholder: T("Friday Night Movies"), value: def.name || "", onDone: function (v) { def.name = String(v || "").trim().slice(0, 30); finish(); } }); }
        function prime() {
            TV.menu(T("Prime Time"), [
                { label: T("No"), sub: T("The same all day"), run: function () { nameIt(); } },
                { label: T("Evenings"), sub: T("From 8 pm, the best rated"), run: function () { def.prime = { d: [0, 1, 2, 3, 4, 5, 6], a: 20, b: 24 }; nameIt(); } },
                { label: T("Saturday Night"), sub: T("Saturday from 8 pm, the best rated"), run: function () { def.prime = { d: [6], a: 20, b: 24 }; nameIt(); } }
            ]);
        }
        function years() { TV.menu(T("Years"), YEARS.map(function (y) { return { label: T(y[1]), run: function () { def.y = y[2]; if (def.k === "s") nameIt(); else prime(); } }; })); }
        function genre() { TV.menu(T("Genre"), genreItems(function (g) { def.g = g; years(); })); }
        function series() {
            var l = (D.recentlyWatched("series") || []).concat((D.myList() || []).map(function (id) { return D.titleById(id); }).filter(function (t) { return t && t.kind === "series"; })), seen = {}, items = [];
            l.forEach(function (t) { if (t && !seen[t.id] && !D.isHidden(t) && items.length < 40) { seen[t.id] = 1; items.push({ label: nameOf(t), run: function () {
                def.src = "series"; def.k = "s"; def.ref = D.titleRef(t); def.name = def.name || T("{show} All Day", { show: nameOf(t) });
                TV.menu(T("Episodes"), [{ label: T("In order"), run: function () { def.ord = "seq"; nameIt(); } }, { label: T("Mixed"), run: function () { def.ord = "mix"; nameIt(); } }]);
            } }); } });
            if (!items.length) { TV.toast(T("Watch a series first, or add one to My List."), true); return; }
            TV.menu(T("A Series"), items);
        }
        TV.menu(T("What goes in it?"), [
            { label: T("Movies and Series"), run: function () { def.k = "ms"; genre(); } },
            { label: T("Movies"), run: function () { def.k = "m"; genre(); } },
            { label: T("Series"), run: function () { def.k = "s"; genre(); } },
            { label: T("My List"), run: function () { def.src = "mylist"; def.k = "ms"; def.name = def.name || T("My List"); prime(); } },
            { label: T("One Series, All Day"), run: series }
        ]);
    }
    function manage(after) {
        function again() { if (after) after(); }
        var items = [];
        if (trying()) items.push({ label: T("Your Channels is a Supporter feature"), sub: T("Today's channel to try: {name}", { name: (channels()[0] || {}).name || "-" }), icon: "lock", run: function () { TV.becomeSupporter(T("Your own TV channels"), again); } });
        items.push({ label: T("Make a Channel"), icon: trying() ? "lock" : "plus", run: function () { make(again); } });
        var all = mine().concat(autos());
        all.forEach(function (d) {
            items.push({ label: d.name + (d.off ? "  ·  " + T("Hidden") : ""), sub: trying() ? (channels()[0] && channels()[0].own.id === d.id ? T("Today's channel to try") : T("Supporter")) : d.auto ? T("Made for you") : "", icon: "tv", run: function () { channelMenu(d, again); } });
        });
        items.push({ label: TV.pref("ownHide") ? T("Show Your Channels") : T("Hide Your Channels"), icon: "eyeOff", run: function () { TV.setPref("ownHide", !TV.pref("ownHide")); bump(); TV.toast(TV.pref("ownHide") ? T("Your Channels are hidden. Settings > Live TV brings them back.") : T("Your Channels are back")); again(); } });
        TV.menu(T("Your Channels"), items);
    }
    function setAuto(d, v) { var s = state(); s.a = s.a || {}; var id = d.id.replace(/^a:/, ""); s.a[id] = s.a[id] || {}; for (var k in v) s.a[id][k] = v[k]; saveState(s); }
    function channelMenu(d, after) {
        TV.menu(d.name, [
            { label: T("Rename"), icon: "pencil", run: function () { TV.prompt({ title: T("Rename"), value: d.name, onDone: function (v) {
                v = String(v || "").trim().slice(0, 30); if (!v) return;
                if (d.auto) setAuto(d, { name: v }); else { var s = state(); s.u = mine().map(function (x) { if (x.id === d.id) x.name = v; return x; }); saveState(s); }
                if (after) after();
            } }); } },
            { label: d.off ? T("Show This Channel") : T("Hide This Channel"), icon: "eyeOff", run: function () {
                if (d.auto) setAuto(d, { off: !d.off }); else { var s = state(); s.u = mine().map(function (x) { if (x.id === d.id) x.off = !d.off; return x; }); saveState(s); }
                if (after) after();
            } },
            { label: T("Delete This Channel"), icon: "trash", danger: true, run: function () {
                TV.alert({ title: T("Delete “{name}”?", { name: d.name }), message: d.auto ? T("It is hidden, and comes back if you show it again.") : T("Your titles stay where they are."), buttons: [{ label: T("Cancel") }, { label: T("Delete"), danger: true, run: function () {
                    if (d.auto) setAuto(d, { off: true }); else { var s = state(); s.u = mine().filter(function (x) { return x.id !== d.id; }); saveState(s); }
                    if (after) after();
                } }] });
            } }
        ]);
    }
    /* the channel's own menu (OK held on its card; the player's menu): the app's menus for a real channel (Record, Multiview…) don't fit it */
    function menu(ch, o) {
        o = o || {};
        var items = [{ label: T("Watch From the Start"), icon: "restart", run: function () { if (o.before) o.before(); fromStart(ch, o.back); } }];
        if (o.more) items = items.concat(o.more);
        var fav = D.isFav(ch.id);
        items.push({ label: fav ? T("Remove from Favorites") : T("Add to Favorites"), icon: fav ? "starLine" : "star", run: function () {
            var on = D.toggleFav(ch.id);
            TV.toast(on ? T("“{name}” added to Favorites", { name: ch.name }) : T("“{name}” removed from Favorites", { name: ch.name }));
            if (o.after) o.after();
        } });
        if (o.move) items = items.concat(o.move);
        items.push({ label: T("Rename"), icon: "pencil", run: function () { channelMenuRun(ch, "rename", o.after); } });
        items.push({ label: T("Hide This Channel"), icon: "eyeOff", run: function () { channelMenuRun(ch, "hide", o.after); } });
        items.push({ label: T("Your Channels"), icon: "list", run: function () { manage(o.after); } });
        TV.menu(ch.num + "  " + ch.name, items);
    }
    function channelMenuRun(ch, what, after) {
        var d = ch.own;
        if (what === "hide") { if (d.auto) setAuto(d, { off: true }); else { var s = state(); s.u = mine().map(function (x) { if (x.id === d.id) x.off = true; return x; }); saveState(s); } TV.toast(T("“{name}” is hidden. Your Channels brings it back.", { name: d.name })); if (after) after(); return; }
        TV.prompt({ title: T("Rename"), value: d.name, onDone: function (v) {
            v = String(v || "").trim().slice(0, 30); if (!v) return;
            if (d.auto) setAuto(d, { name: v }); else { var s = state(); s.u = mine().map(function (x) { if (x.id === d.id) x.name = v; return x; }); saveState(s); }
            if (after) after();
        } });
    }

    D.onChange(function (w) { if (w === "catalog" || w === "hidden" || w === "groups") { autoMemo = null; spaceMemo = { m: null, by: {} }; bump(); } });
    if (TV.profiles && TV.profiles.onChange) TV.profiles.onChange(function () { autoMemo = null; bump(); });

    TV.own = {
        channels: channels, show: show, byId: byId, version: function () { return version; }, count: function () { return channels().length; }, trying: trying,
        list: listOf, begin: begin, started: started, ended: ended, failed: failed, time: timeTick, hideCard: hideCard,
        menu: menu, manage: manage, make: make, fromStart: fromStart, onChange: function (f) { listeners.push(f); },
        _t: { reset: function () { autoMemo = null; spaceMemo = { m: null, by: {} }; bump(); }, hash: hash, makeDay: makeDay, pools: pools, bump: bump, lenOf: lenOf, autos: autos, mine: mine, bad: bad, dayList: dayList }
    };
})(window);
