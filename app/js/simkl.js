/* ============================================================
   simkl.js (3.8.3): your Simkl account (simkl.com: movies, series and anime), linked to a profile of this screen with a
   code, as Trakt is (js/trakt.js). Free for everyone.
   - What you watch is told while you watch it (Simkl's scrobble): "watching now", your history, and where you stopped;
   - My List and Simkl's Plan to Watch are one list, both ways;
   - what Simkl says you watched, here or in another app, gets its tick; Mark as Watched or Unwatched goes there;
   - what you watched in Simkl's other apps counts here: Because You Watched, Top Picks, the calendar of series, and
     Continue Watching where Simkl says you stopped.
   The link: Simkl's device flow (AUTH V2: a code of 8 characters, no secret in the app). APL TV's public id on Simkl
   comes from the account server (/v1/simkl/info): as long as it has none, nothing of Simkl shows. Then this screen talks
   to Simkl itself: the tokens go nowhere else. They stay on this screen, in this profile ("simkl", "simklLib": js/core.js).

   Simkl's rules (api.simkl.org, December 2026), and how they are kept here:
   - one request at a time, one change a second, 500 requests a day for a free account, shared by all its apps: ask()
     below is the only way out, the changes first;
   - never the whole library again: it is read once, at the link, then /sync/activities first, and only what changed
     since (date_from). A copy of what is needed of it stays here (simklLib);
   - no timer: when the app opens or comes back, when you use it after a while, when My List changes, or Sync Now;
   - a scrobble only when you do something (play, pause, stop), and never a start left without its stop: Simkl makes the
     time go on by itself and would count the title as watched. A stop is written down before it is sent;
   - an anime is several titles there, one for each season or part. What is sent names it by its TMDB id with TMDB's
     season and episode (use_tmdb_seasons), what is read gives those back (extended=full_seasons_tmdb).
   Taking a title out of the lists on Simkl erases its history and its rating too: so only a title of Plan to Watch never
   started and never rated is taken out there, by Simkl's own number, the exact one.
   ============================================================ */
(function (global) {
    "use strict";
    var TV = global.TV, T = TV.t, C = TV.tracker;
    var API = "https://api.simkl.com", MIN = 60000, DAY = 86400000;
    var TYPES = ["shows", "movies", "anime"], BLOCK = { shows: "tv_shows", movies: "movies", anime: "anime" };
    var STATUS = { watching: "w", plantowatch: "p", hold: "h", dropped: "d", notinteresting: "d", completed: "c" };
    function api() { return C.ls("apltv.simklApi") || API; }              // (tests: another Simkl)
    function D() { return TV.data; }

    /* ---------- this profile's link ("simkl") ----------
       { id: APL TV's public id when linked, access, refresh, exp (ms), user: { name }, opts: { list, scrobble, ticks, history },
         wl: { "m603": 1 } the titles both sides had when they last agreed (2: dropped on Simkl when they met), map: what
         each title of My List is there, sent: { key: when } sent there and not read back yet, no: { key: when } titles
         Simkl does not know, out: the changes to send, live: a video started and not stopped, ov: ticks changed here
         and not read back yet, at: the last sync, until: nothing asked before that time (Simkl's limits), pb: Simkl's time
         of the last pauses read }
       and what is kept of the library ("simklLib"): { snap: Simkl's last changes, i: { Simkl's number: entry }, last: the
       30 titles watched last [{ n: Simkl's number, k, id, t, y, at }] }
       entry: [key, status (w p h d c), watched episodes "1:1-10,12;2:3", more]
       more (when there is): t, y, a (a planned title's name, year, when it was added), f (started or rated: never taken
       out from here), n (an anime), x: { another TMDB series holding a part of it: episodes } */
    function state() { return TV.load("simkl", null); }
    function setState(s) { TV.save("simkl", s); }
    function change(fn) { var s = state(); if (s) { fn(s); setState(s); } }
    function lib() { return TV.load("simklLib", null); }
    function linked() { var s = state(); return !!(s && s.access); }
    function opt(k) { var s = state(); return !!(s && s.access && !(s.opts && s.opts[k] === false)); }
    function setOpt(k, v) { change(function (s) { s.opts = s.opts || {}; s.opts[k] = !!v; if (v) s.dirty = 1; }); if (v && linked()) later(2000); }
    // the profile and the link a request was made for: unlinked then linked again, an answer still on its way is for nobody
    function who() { var s = state(); return (TV.fullKey ? TV.fullKey("simkl") : "simkl") + "|" + ((s && s.born) || ""); }
    function redraw() { if (D() && D().ticksChanged) D().ticksChanged(); }
    function forget() { TV.save("simkl", null); TV.save("simklLib", null); idx = null; found = null; redraw(); }
    // Simkl took the access back (APL TV removed on simkl.com, a renewal refused): this profile is no longer linked
    function lost() {
        if (!linked()) return;
        forget();
        TV.toast(T("Simkl is no longer linked. Link it again in Settings."), true);
    }

    /* ---------- one request to Simkl ----------
       -> { status, j }; status 0: no answer. The oldest TVs (Chromium before 63: Samsung 2018, LG webOS 4) refuse to
       send JSON there by themselves (Simkl allows "any header" in a way they do not know): through the helper then */
    var viaHelper = false;
    function send(method, path, o) {
        var url = api() + path, h = o.headers || {}, body = o.body || null, ms = o.timeout || 30000;
        function done(status, text) {
            var j = null;
            try { j = text ? JSON.parse(text) : null; } catch (e) {}
            return { status: status, j: j };
        }
        function byHelper() {
            var hh = { "User-Agent": "apl-tv/" + (TV.VERSION || "2") }, k;
            for (k in h) hh[k] = h[k];
            return TV.helper.nvFetch({ url: url, method: method, headers: hh, body: body || "", t: ms }).then(function (r) { return done(+r.status, r.body); });
        }
        var can = !!body && !TV.WEB && !!(TV.helper && TV.helper.nvFetch);
        if (can && viaHelper) return byHelper();
        return TV.http(url, { method: method, timeout: ms, headers: h, body: body }).then(function (r) {
            if (r.status || !can) return done(r.status, r.text);
            return byHelper().then(function (x) { if (x.status) viaHelper = true; return x; }, function () { return done(0, ""); });
        });
    }
    function mine(id) { return "client_id=" + encodeURIComponent(id) + "&app-name=apl-tv&app-version=" + encodeURIComponent(TV.VERSION || "2"); }
    // the sign-in addresses take a form
    function auth(path, form) {
        var b = Object.keys(form).map(function (k) { return k + "=" + encodeURIComponent(form[k]); }).join("&");
        return send("POST", "/oauth2/" + path, { headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: b });
    }
    function keepTokens(s, j) { s.access = j.access_token; if (j.refresh_token) s.refresh = j.refresh_token; s.exp = Date.now() + (+j.expires_in || 604800) * 1000; }

    /* ---------- the link: a code shown here, allowed on simkl.com/pin ----------
       -> { code, url (the code already in it), site, expires (ms), wait() (ms), check() -> the link once allowed, null
       while waiting }. Simkl never says "refused": the code just ends, and a new one comes. */
    function startLink() {
        return C.appId("simkl", T("Simkl is not ready in APL TV yet.")).then(function (id) {
            return auth("device", { client_id: id, scope: "media:read media:write" }).then(function (r) {
                if (r.status === 401) throw Object.assign(new Error(T("Simkl refused APL TV's app.")), { notReady: true });
                if (r.status !== 200 || !r.j || !r.j.device_code) throw new Error("HTTP " + r.status);
                var c = r.j, pause = Math.max(5, +c.interval || 5) * 1000, page = c.verification_uri || "https://simkl.com/pin";
                return {
                    code: c.user_code, site: page, url: c.verification_uri_complete || page,
                    expires: Date.now() + (+c.expires_in || 900) * 1000,
                    wait: function () { return pause; },
                    check: function () {
                        return auth("token", { grant_type: "urn:ietf:params:oauth:grant-type:device_code", client_id: id, device_code: c.device_code }).then(function (t) {
                            var j = t.j || {};
                            if (t.status === 400 && j.error === "authorization_pending") return null;
                            if (t.status === 400 && j.error === "slow_down") { pause += 5000; return null; }
                            if (t.status === 401) throw Object.assign(new Error(T("Simkl refused APL TV's app.")), { end: true });
                            if (t.status === 400) throw Object.assign(new Error(T("The code has expired. A new one is coming.")), { again: true });
                            if (t.status !== 200 || !j.access_token) throw new Error("HTTP " + t.status);
                            // (allowed to read only: nothing could be told)
                            if (String(j.scope || "media:write").indexOf("media:write") < 0) throw Object.assign(new Error(T("Simkl refused APL TV's app.")), { end: true });
                            var s = { id: id, born: Date.now(), opts: { list: true, scrobble: true, ticks: true, history: true }, wl: {}, map: {}, sent: {}, no: {}, out: [], ov: {} };
                            keepTokens(s, j);
                            TV.save("simklLib", null);
                            setState(s);
                            return account().then(null, function () {}).then(function () { TV.log("simkl: linked"); later(1500); return state(); });
                        });
                    }
                };
            });
        });
    }
    function account() {
        return ask("GET", "/users/settings").then(function (r) {
            var u = r.j && r.j.user;
            if (u) change(function (s) { s.user = { name: String(u.name || "").slice(0, 60) }; });
        });
    }
    function unlink() {
        var s = state();
        forget();
        if (s && s.refresh) auth("revoke", { client_id: s.id, token: s.refresh }).then(null, function () {});
    }

    /* ---------- the only way out: one request at a time ----------
       The changes go before the reads, 1.1 s apart; the reads 150 ms apart. What each refusal asks for:
       401: the token renewed, once; 400 "rate_limit": Simkl still writes the change before: 5 s; 429 "rate_limit": too
       fast: 1.5 s; 429 "..._limit_exceeded": the day's allowance is spent: nothing more until it comes back; 412: blocked
       for a while: an hour; a server error or no answer: 1, 2, 4, 8 s, then given up (kept for later by who asked). */
    var writes = [], reads = [], going = false, lastWrite = 0, lastRead = 0, renewing = null, count = 0;
    function fail(status, o) { return Object.assign(new Error("simkl " + (status || "no answer")), { status: status }, o || {}); }
    function spent() { var s = state(); return !!(s && s.until > Date.now()); }
    // the day's allowance comes back at midnight in New York: 5:00 UTC, or an hour before in summer
    function newDay() { var d = new Date(); d.setUTCHours(5, 2, 0, 0); return d.getTime() + (d.getTime() <= Date.now() ? DAY : 0); }
    function ask(method, path, query, body, timeout) {
        return new Promise(function (resolve, reject) {
            (method === "GET" ? reads : writes).push({ m: method, p: path, q: query || "", b: body || null, t: timeout, who: who(), ok: resolve, no: reject });
            pump();
        });
    }
    function sleep(ms) { return new Promise(function (r) { setTimeout(r, Math.max(0, ms)); }); }
    function pump() {
        if (going) return;
        var j = writes.shift() || reads.shift();
        if (!j) return;
        going = true;
        attempt(j, 0, false).then(j.ok, j.no).then(function () { going = false; pump(); });
    }
    function pace(write) {
        return sleep(write ? lastWrite + 1100 - Date.now() : lastRead + 150 - Date.now()).then(function () { if (write) lastWrite = Date.now(); else lastRead = Date.now(); count++; });
    }
    function renew(s) {
        if (renewing) return renewing;
        var me = who();
        renewing = pace(true).then(function () { return auth("token", { grant_type: "refresh_token", client_id: s.id, refresh_token: s.refresh }); }).then(function (r) {
            renewing = null;
            if (who() !== me) throw fail(0, { gone: true });
            if (r.status === 200 && r.j && r.j.access_token) { change(function (n) { keepTokens(n, r.j); }); return; }
            if (r.status === 400 || r.status === 401) { lost(); throw fail(401, { gone: true }); }
            throw fail(r.status);
        }, function (e) { renewing = null; throw e; });
        return renewing;
    }
    function attempt(j, tries, renewed) {
        var s = state(), first = Promise.resolve();
        if (!s || !s.access || who() !== j.who) return Promise.reject(fail(0, { gone: true }));
        if (spent()) return Promise.reject(fail(429, { later: true }));
        // renewed a day before it ends; Simkl away: the old one still works for now
        if (s.exp - Date.now() < DAY && !renewed) first = renew(s).then(function () { renewed = true; }, function (e) { if (e.gone || s.exp < Date.now()) throw e; });
        return first.then(function () { return pace(j.m !== "GET"); }).then(function () {
            if (who() !== j.who) throw fail(0, { gone: true });
            var n = state(), h = { "Authorization": "Bearer " + n.access };
            if (j.b) h["Content-Type"] = "application/json";
            return send(j.m, j.p + "?" + mine(s.id) + (j.q ? "&" + j.q : ""), { headers: h, body: j.b ? JSON.stringify(j.b) : null, timeout: j.t }).then(null, function () { return { status: 0, j: null }; });
        }).then(function (r) {
            if (who() !== j.who) throw fail(0, { gone: true });
            var err = String((r.j && r.j.error) || "").toLowerCase();
            function again(ms, max) { if (tries >= max) throw fail(r.status, { retry: true }); return sleep(ms).then(function () { return attempt(j, tries + 1, renewed); }); }
            if (r.status >= 200 && r.status < 300) return r;
            if (r.status === 404 || r.status === 409) return r;                   // not known there; already counted
            if (r.status === 401 && !renewed) return renew(s).then(function () { return attempt(j, tries, true); });
            if (r.status === 429 && /limit_exceeded/.test(err)) { change(function (n) { n.until = newDay(); }); TV.log("simkl: today's requests are spent"); throw fail(429, { later: true }); }
            if (r.status === 412) { change(function (n) { n.until = Date.now() + 60 * MIN; }); TV.log("simkl: 412 " + err + ", nothing asked for an hour"); throw fail(412, { later: true }); }
            if (r.status === 429) return again(1500, 4);
            if (r.status === 400 && err === "rate_limit") return again(5000, 4);
            if (!r.status || r.status >= 500) return again(1000 * Math.pow(2, tries), 4);
            throw fail(r.status, { bad: true, err: err });
        });
    }

    /* ---------- the library's copy ---------- */
    function add(sets, id, s, n) { var x = sets[id] || (sets[id] = {}); (x[s] = x[s] || {})[n] = 1; }
    // { 1: { 1: 1, 2: 1 }, 2: { 3: 1 } } <-> "1:1-2;2:3"
    function pack(seasons) {
        return Object.keys(seasons || {}).map(function (s) {
            var l = Object.keys(seasons[s]).map(Number).sort(function (a, b) { return a - b; }), out = [], i = 0, j;
            for (; i < l.length; i = j + 1) { j = i; while (l[j + 1] === l[j] + 1) j++; out.push(j > i ? l[i] + "-" + l[j] : String(l[i])); }
            return s + ":" + out.join(",");
        }).join(";");
    }
    function unpack(text, into) {
        String(text || "").split(";").forEach(function (part) {
            var c = part.indexOf(":"), s = part.slice(0, c);
            if (c > 0) part.slice(c + 1).split(",").forEach(function (r) { var ab = r.split("-"), n = +ab[0], to = +(ab[1] || ab[0]); for (; n <= to; n++) into[s + ":" + n] = 1; });
        });
        return into;
    }
    function within(list, n) { return !!list && list.some(function (x) { return Array.isArray(x) ? n >= x[0] && n <= x[1] : x === n; }); }
    function mediaOf(row) { return row && (row.show || row.movie || row.anime); }
    function numberOf(row) { var m = mediaOf(row); return m && m.ids && (m.ids.simkl || m.ids.simkl_id); }
    function eachRow(j, fn) { TYPES.forEach(function (t) { (j && Array.isArray(j[t]) ? j[t] : []).forEach(function (row) { fn(row, t); }); }); }
    // one row of /sync/all-items -> its entry; null without a TMDB id
    function entry(row, type) {
        var m = mediaOf(row), tm = +(m && m.ids && m.ids.tmdb) || 0, st = STATUS[row && row.status];
        if (!tm || !st || row.is_rewatch) return null;
        var ext = (m.ext_ids && m.ext_ids.tmdb) || [], film = type === "movies" || (type === "anime" && (row.anime_type || m.anime_type) === "movie");
        // a film kept there under its series' number: not the film TMDB has under that number
        if (film && ext.some(function (e) { return +e.ext_id === tm; })) return null;
        var more = {}, eps = "", sets = {}, any = false, n = 0;
        if (!film) {
            var all = row.seasons || [];
            all.forEach(function (se) { (se.episodes || []).forEach(function (e) { if (e.tmdb || e.tvdb) any = true; }); });
            all.forEach(function (se) {
                (se.episodes || []).forEach(function (e) {
                    var at = e.tmdb || e.tvdb, id = tm;
                    if (e.watched_at === null) return;
                    n++;
                    if (!at && any) return;                                  // one TMDB does not have
                    // another TMDB series can hold a part of it (a revival)
                    if (e.tmdb) ext.forEach(function (x) { if (within(x.seasons, +se.number) && (!x.episodes || within(x.episodes, +e.number))) id = +x.ext_id || id; });
                    add(sets, id, at ? +at.season : +se.number, at ? +at.episode : +e.number);
                });
            });
            eps = pack(sets[tm]);
            // a series finished in one go, without its episodes: all of them
            if (st === "c" && type === "shows" && n < (+row.watched_episodes_count || 1)) eps = "*";
            Object.keys(sets).forEach(function (id) { if (+id !== tm) (more.x = more.x || {})[id] = pack(sets[id]); });
        }
        if (st === "p") { more.t = String(m.title || ""); more.y = +m.year || 0; more.a = Math.round((Date.parse(row.added_to_watchlist_at || "") || 0) / 1000); }
        if (row.user_rating || +row.watched_episodes_count > 0) more.f = 1;
        if (type === "anime") more.n = 1;
        var e2 = [(film ? "m" : "s") + tm, st, eps];
        if (Object.keys(more).length) e2.push(more);
        return e2;
    }
    // last: the titles watched last, those of this answer with those already known (one title once, the latest first)
    var LAST = 30;
    function take(into, j, last) {
        eachRow(j, function (row, t) {
            var i = numberOf(row), e = i && entry(row, t), at = Date.parse((row && row.last_watched_at) || "") || 0, m = mediaOf(row), k = e && e[0].charAt(0);
            if (e) into[i] = e; else if (i) delete into[i];
            // (Simkl's "a long time ago" is 1970: no date)
            if (e && e[1] !== "p" && at > DAY * 366) last.push({ n: +i, k: k, id: +e[0].slice(1), t: String((k === "s" && t === "anime" ? bare(m.title) : m.title) || ""), y: t === "anime" && k === "s" ? 0 : +m.year || 0, a: t === "anime" ? 1 : undefined, at: at });
        });
        if (last.length > LAST * 2) latest(last);
    }
    function latest(last, here) {
        var seen = {}, l = last.slice().sort(function (a, b) { return b.at - a.at; }).filter(function (x) { var k = x.k + x.id; if (seen[k] || (here && !(here[x.n] && here[x.n][1] !== "p"))) return false; return (seen[k] = 1); });
        last.length = 0;
        l.slice(0, LAST).forEach(function (x) { last.push(x); });
        return last;
    }
    // the copy by key, made once for each reading: Simkl's numbers and the status; a series' episodes when asked
    var idx = null;
    function index() {
        var l = lib(), i, k;
        if (!l) return null;
        if (idx && idx.of === l.i) return idx;
        idx = { of: l.i, st: {}, ids: {}, x: {}, eps: {} };
        for (i in l.i) {
            var e = l.i[i], key = e[0], was = idx.st[key];
            (idx.ids[key] = idx.ids[key] || []).push(i);
            // several titles there for one here (an anime's seasons): planned if one is, dropped if all are
            if (!was || e[1] === "p" || (was === "d" && was !== e[1])) idx.st[key] = e[1];
            if (e[3] && e[3].x) for (k in e[3].x) (idx.x["s" + k] = idx.x["s" + k] || []).push(e[3].x[k]);
        }
        return idx;
    }
    function episodes(ix, key) {
        var x = ix.eps[key];
        if (x) return x;
        x = {};
        (ix.ids[key] || []).forEach(function (i) { var t = ix.of[i][2]; if (t === "*") x.all = 1; else unpack(t, x); });
        (ix.x[key] || []).forEach(function (t) { unpack(t, x); });
        return (ix.eps[key] = x);
    }
    function finished(ix, key) { return (ix.ids[key] || []).some(function (i) { return ix.of[i][1] === "c"; }); }
    /* The ticks: asked for every card, so from what is already in memory */
    function seen(item, ep) {
        if (!item || !opt("ticks")) return false;
        var id = C.tmdbNow(item), key, ov, ix;
        if (!id) return false;
        key = C.keyOf(item.kind, id);
        ov = (state().ov || {})[ep ? key + ":" + (+ep.season) + ":" + (+ep.episode) : key];
        if (ov) return ov[0] === 1;
        ix = index();
        if (!ix) return false;
        if (!ep) return !C.isSeries(item) && finished(ix, key);
        if (!ix.ids[key] && !ix.x[key]) return false;
        var x = episodes(ix, key);
        return !!(x.all || x[(+ep.season) + ":" + (+ep.episode)]);
    }

    /* The episodes of a series watched there, { "season:episode": 1 }, for the state on its cover (js/data.js); all: 1 when
       it was finished in one go, without its episodes. null: none */
    function seenEps(item) {
        var id = item && opt("ticks") ? C.tmdbNow(item) : 0, ix = id ? index() : null, key = "s" + id, ov, out, k, n = 0;
        if (!id) return null;
        out = ix && (ix.ids[key] || ix.x[key]) ? episodes(ix, key) : {};
        ov = state().ov || {};
        for (k in ov) if (k.indexOf(key + ":") === 0) { if (!n++) out = Object.assign({}, out); if (ov[k][0]) out[k.slice(key.length + 1)] = 1; else delete out[k.slice(key.length + 1)]; }
        for (k in out) return out;
        return null;
    }

    // dropped or put on hold there: its next episode is not offered (js/tracker.js underWay)
    function left(item) { var id = C.tmdbNow(item), ix = id ? index() : null, st = ix && ix.st["s" + id]; return st === "d" || st === "h"; }

    /* ---------- reading the library: once whole, then what changed ---------- */
    var EN = "language=en", FULL = EN + "&extended=full,full_seasons_tmdb&include_all_episodes=";       // (the names most playlists have)
    function items(path, query) {
        return ask("GET", "/sync/all-items" + path, query, null, 120000).then(function (r) {
            // (an answer not understood is never "an empty library")
            if (r.status !== 200 || !r.j || typeof r.j !== "object" || r.j.error) throw fail(r.status, { bad: true });
            return r.j;
        });
    }
    // too much for one answer (a very big library): one status at a time, the finished ones without the episodes Simkl makes up
    function tooBig(e) { return e.status === 400 && e.err === "max_items"; }
    function whole(type, into, last) {
        var film = type === "movies";
        return items("/" + type, film ? EN : FULL + "yes").then(function (j) { take(into, j, last); }, function (e) {
            if (!tooBig(e)) throw e;
            return (film ? ["plantowatch", "completed", "dropped"] : ["watching", "plantowatch", "hold", "completed", "dropped"]).reduce(function (p, st) {
                return p.then(function () { return items("/" + type + "/" + st, film ? EN : FULL + "original"); }).then(function (j) { take(into, j, last); });
            }, Promise.resolve());
        });
    }
    /* A whole reading weighs on Simkl: three tries a day at most (a screen whose storage is full would ask it at each start) */
    function mayRead() {
        var s = state(), d = Math.floor(Date.now() / DAY), f = s && s.full, n = f && f[0] === d ? f[1] : 0;
        if (!s || n >= 3) return false;
        change(function (x) { x.full = [d, n + 1]; });
        return true;
    }
    // one of the times Simkl gives for its lists is not the one of the last reading
    function moved(a, b, name) {
        return TYPES.some(function (t) { var x = a[BLOCK[t]] || {}, y = b[BLOCK[t]] || {}; return Object.keys(x).some(function (k) { return name(k) && x[k] !== y[k]; }); });
    }
    // -> true when the copy changed. Simkl's last changes are read before the rest, and kept only once all of it is here
    function readLib() {
        var t0 = Date.now(), old = lib(), me = who();
        return ask("GET", "/sync/activities").then(function (r) {
            var a = r.j, into = {}, last = (old && old.last || []).slice(), job = Promise.resolve(), rf = old && old.rf, b, since, k;
            if (r.status !== 200 || !a || typeof a !== "object" || a.error) throw fail(r.status, { bad: true });
            delete a.custom_lists;
            if (!old || !old.snap) {
                if (!mayRead()) return false;
                TYPES.forEach(function (t) { job = job.then(function () { return whole(t, into, last); }); });
            } else {
                b = old.snap;
                if (a.all === b.all) return false;
                since = b.all ? "date_from=" + encodeURIComponent(b.all) : "";
                for (k in old.i) into[k] = old.i[k];
                if (moved(a, b, function (x) { return STATUS[x]; })) job = items("", FULL + "yes&" + since).then(null, function (e) { if (!tooBig(e)) throw e; return items("", FULL + "original&" + since); }).then(function (j) { take(into, j, last); });
                // what left the library is never said: all its numbers asked, and what is not among them went
                if (moved(a, b, function (x) { return x === "removed_from_list"; })) job = job.then(function () { return items("", "extended=simkl_ids_only"); }).then(function (j) {
                    var here = {}, i;
                    eachRow(j, function (row) { here[numberOf(row)] = 1; });
                    for (i in into) if (!here[i]) delete into[i];
                });
                // a rating given or taken back is not among the changes: asked when a title is about to be taken out (safeOuts)
                if (!rf && moved(a, b, function (x) { return x === "rated_at"; })) rf = b.all || "0";
                if ((a.settings || {}).all !== (b.settings || {}).all) job = job.then(function () { return account().then(null, function () {}); });
            }
            return job.then(function () {
                if (who() !== me || !linked()) throw fail(0, { gone: true });
                var n = { snap: a, i: into, last: latest(last, into) };
                if (rf) n.rf = rf;
                TV.save("simklLib", n);
                // the ticks changed here before this reading are in it now (unless they still wait to go)
                change(function (s) { if (!(s.out || []).length) for (var o in s.ov || {}) if (s.ov[o][1] < t0) delete s.ov[o]; });
                redraw();
                TV.log("simkl: " + Object.keys(into).length + " titles in the library's copy");
                return true;
            });
        });
    }
    // the screen's storage is full: the copy can be asked again
    if (TV.onMemoryLow) TV.onMemoryLow(function () { idx = null; });          // (made again from the copy when a tick is asked)
    if (TV.onFull) TV.onFull(function () { var l = lib(), n = l ? JSON.stringify(l).length : 0; if (n) TV.drop("simklLib"); return n; });

    /* ---------- the changes to send ----------
       Written down first, then sent, a lot at once: one Simkl does not take now (no network, too many) waits for the next
       time. { t: "add" | "del", k: key, e: ["1:2"] or null, at } or { t: "stop", b: what, p: progress, at } */
    var line = Promise.resolve();
    // what is told goes in the order it happened, even when Simkl is slow: a stop never before its start
    function inLine(fn) { line = line.then(fn, fn); return line; }
    function put(op) { change(function (s) { s.out = (s.out || []).concat([op]).slice(-300); }); }
    function tick(key, eps, on) {
        change(function (s) { s.ov = s.ov || {}; (eps || [""]).forEach(function (e) { s.ov[e ? key + ":" + e : key] = [on ? 1 : 0, Date.now()]; }); });
        redraw();
    }
    // the title and the episode of a scrobble's body
    function ofBody(b) { return b.movie ? { k: "m" + b.movie.ids.tmdb, e: null } : { k: "s" + b.show.ids.tmdb, e: [b.episode.season + ":" + b.episode.number] }; }
    function history(ops) {
        var b = {};
        ops.forEach(function (o) {
            var ids = { tmdb: +o.k.slice(1) }, at = o.t === "add" ? new Date(o.at).toISOString() : undefined, seasons = {};
            if (o.k.charAt(0) === "m") { (b.movies = b.movies || []).push({ ids: ids, watched_at: at }); return; }
            (o.e || []).forEach(function (e) { var se = e.split(":"); (seasons[se[0]] = seasons[se[0]] || []).push({ number: +se[1], watched_at: at }); });
            // (never a series without its episodes: Simkl would take it out whole)
            if (o.e && o.e.length) (b.shows = b.shows || []).push({ ids: ids, use_tmdb_seasons: true, seasons: Object.keys(seasons).map(function (n) { return { number: +n, episodes: seasons[n] }; }) });
        });
        return b;
    }
    function flush() { var now = Date.now() + 1; return inLine(function () { return drain(now); }); }
    // (before: what was written down since then goes after what is told in between, the start of another video)
    function drain(before) {
        return (function next() {
            var s = state(), out = (s && s.out) || [], o = out[0], n = 1, path, body, k;
            if (!o || o.at >= before) return Promise.resolve();
            var old = o.t === "stop" && o.p >= 80 && Date.now() - o.at > 10 * MIN;
            if (old) {                                     // finished a while ago (no network, the TV turned off): in the history, at its own time
                k = ofBody(o.b);
                path = "/sync/history"; body = history([{ t: "add", k: k.k, e: k.e, at: o.at }]);
            } else if (o.t === "stop") {
                path = "/scrobble/stop"; body = { progress: o.p };
                for (k in o.b) body[k] = o.b[k];
            } else {
                while (out[n] && out[n].t === o.t && n < 100) n++;
                path = o.t === "add" ? "/sync/history" : "/sync/history/remove"; body = history(out.slice(0, n));
            }
            function sent() { change(function (x) { x.out = (x.out || []).slice(n); }); }
            if (!body.movies && !body.shows && !body.movie && !body.show) { sent(); return next(); }
            return ask("POST", path, "", body).then(function (r) {
                sent();
                TV.log("simkl: " + (o.t === "stop" ? "stop at " + Math.round(o.p) + "%" : o.t === "add" ? "watched" : "unwatched") + (n > 1 ? " x" + n : "") + " (" + r.status + ")");
                if (r.status === 404 && o.t === "stop") unknown(ofBody(o.b).k);
            }, function (e) {
                if (!e.bad) throw e;                       // later: it stays in line
                sent();
                TV.log("simkl: a change refused: " + e.message + " " + (e.err || ""));
            }).then(next);
        })().then(null, function (e) {
            if (!e.gone && !e.later) later(5 * MIN);       // something waits: tried once more in a while
            TV.log("simkl: the changes wait: " + e.message);
        });
    }
    // a title Simkl does not know: not told again for a week
    function unknown(key) { change(function (s) { s.no = s.no || {}; s.no[key] = Date.now(); var l = Object.keys(s.no); if (l.length > 200) delete s.no[l[0]]; }); }
    function isUnknown(key) { var s = state(), at = s && s.no && s.no[key]; return !!at && Date.now() - at < 7 * DAY; }

    /* ---------- what you watch, while you watch it (js/osd.js: start, pause, stop) ---------- */
    var liveHere = false;
    function what(item, ep) {
        if (!item || item.kind === "replay" || (!ep && C.isSeries(item)) || (ep && (ep.season == null || ep.episode == null))) return Promise.resolve(null);
        return C.tmdbOf(item).then(function (id) {
            if (!id || isUnknown((ep ? "s" : "m") + id)) return null;
            var ids = { tmdb: id }, m = TV.meta && TV.meta.known && TV.meta.known(item);
            if (m && +m.tmdbId === id && /^tt\d+$/.test(m.imdbId || "")) ids.imdb = m.imdbId;
            return ep ? { show: { ids: ids }, episode: { season: +ep.season, number: +ep.episode } } : { movie: { ids: ids } };
        });
    }
    function watch(o, event, pos, dur) {
        if (!o || o.noResume || !opt("scrobble")) return;
        var t = o._simkl || (o._simkl = { state: "", what: what(o.item, o.ep) });
        var to = event === "stop" ? (t.state === "start" || t.state === "pause" ? "stop" : "") :
                 event === "pause" ? (t.state === "start" ? "pause" : "") : (t.state === "" || t.state === "pause" ? "start" : "");
        if (!to) return;
        var p = Math.round((o.ended ? 100 : dur > 0 ? Math.max(0, Math.min(100, pos / dur * 100)) : 0) * 100) / 100, at = Date.now();
        t.state = to;
        recover();                                         // (another day's, before this one takes its place)
        liveHere = true;
        t.what.then(function (w) {
            if (!w || t.no) return;
            if (to === "stop") {
                change(function (s) { s.live = null; });
                put({ t: "stop", b: w, p: p, at: at });
                if (p >= 80) { var x = ofBody(w); tick(x.k, x.e, true); }
                return flush();
            }
            // kept: a TV turned off in the middle of a film never says stop (recover)
            change(function (s) { s.live = to === "start" ? { b: w, r: o.resumeKey || "", p: p, at: at } : null; });
            var body = { progress: p }, k;
            for (k in w) body[k] = w[k];
            return inLine(function () {
                return t.no ? null : drain(at).then(function () { return ask("POST", "/scrobble/" + to, "", body); }).then(function (r) {
                    TV.log("simkl: " + to + " at " + Math.round(p) + "% (" + r.status + ")");
                    // not known there: the rest of this video is not told
                    if (r.status === 404) { t.no = true; unknown(ofBody(w).k); change(function (s) { s.live = null; s.out = (s.out || []).filter(function (x) { return x.b !== w; }); }); }
                }).then(null, function (e) { TV.log("simkl " + to + ": " + e.message); });
            });
        }).then(null, function (e) { TV.log("simkl " + to + ": " + e.message); });
    }
    // a video started another day and never stopped (the TV turned off): stopped where its resume point says
    function recover() {
        var s = state(), l = s && s.live;
        if (!l || liveHere) return;
        var r = l.r && D().resumeOf ? D().resumeOf(l.r) : null, p = r ? (r.done ? 100 : r.dur > 0 ? r.pos / r.dur * 100 : l.p) : l.p;
        change(function (x) { x.live = null; });
        put({ t: "stop", b: l.b, p: Math.round(p * 100) / 100, at: r && r.at > l.at ? r.at : l.at });
    }

    /* Mark as Watched or Unwatched (js/data.js markWatched): the same on Simkl. "Unwatched" there takes a movie out of the
       library: only one Simkl counts as watched, and if it is in My List it goes back to Plan to Watch at the next sync */
    var markT = null;
    function mark(item, eps, on) {
        if (!opt("ticks") || !item) return;
        C.tmdbOf(item).then(function (id) {
            if (!id || !linked()) return;
            var key = C.keyOf(item.kind, id), l = null, ix = index(), ov = (state().ov || {})[key];
            if (C.isSeries(item)) {
                l = (eps || []).filter(function (e) { return e && e.season != null && e.episode != null; }).map(function (e) { return (+e.season) + ":" + (+e.episode); });
                if (!l.length) return;
            } else if (!on) {
                if (ix && !finished(ix, key) && !(ov && ov[0] === 1)) return;
                change(function (s) { if (s.wl) delete s.wl[key]; if (s.sent) delete s.sent[key]; s.dirty = 1; });
            }
            put({ t: on ? "add" : "del", k: key, e: l, at: Date.now() });
            tick(key, l, on);
            clearTimeout(markT);
            markT = setTimeout(flush, 700);                 // several one after the other: one request
        }).then(null, function (e) { TV.log("simkl mark: " + e.message); });
    }

    /* ---------- My List and Plan to Watch ----------
       Both sides against what they last agreed (wl). Planned there and new: added here, if a playlist has it. Gone from
       Simkl, or dropped there: out of My List. Started or finished there: it stays in My List, nothing is sent. New here
       and in no list there: into Plan to Watch. Taken out here: out of Plan to Watch, unless it was started or rated there
       (taking it out would erase that). */
    var applying = false, catalogReady = false, catGen = 0, listedGen = -1;
    var NAMES = 60, ADDONS = 250;                           // names asked in one sync; titles only your addons have
    // an anime's season or part is a title of its own there ("Attack on Titan Season 3 Part 2"): the series' name
    function bare(t) { return String(t || "").replace(/[\s:,-]+((the )?final season|(\d+(st|nd|rd|th) )?season|part|cour)\b.*$/i, "") || t; }
    /* The titles of Plan to Watch your playlists have: by TMDB number when the playlist gives it, by the name Simkl has,
       then by its names in your language and in its own */
    function findHere(want) {
        var d = D(), of, out = {}, left = ADDONS, all = Object.keys(want);
        if (!all.length) return Promise.resolve(out);
        of = { m: C.numbered("movies"), s: C.numbered("series") };
        function look(keys, ref) {
            return Promise.all(["movies", "series"].map(function (kind) {
                var l = keys.filter(function (k) { return (k.charAt(0) === "s") === (kind === "series"); }).map(ref);
                return l.length ? d.findTitles(kind, l) : [];
            })).then(function (f) {
                f[0].concat(f[1]).forEach(function (it) {
                    var key = it._ref && C.keyOf(it.kind, +it._ref.id);
                    if (!key || !want[key] || out[key] || (it.virtual && left-- <= 0)) return;
                    out[key] = it.id;
                });
            });
        }
        return look(all, function (k) { return { id: +k.slice(1), t: want[k].t, o: of[k.charAt(0)][k.slice(1)] || (want[k].n && k.charAt(0) === "s" ? bare(want[k].t) : ""), y: want[k].n ? 0 : want[k].y }; }).then(function () {
            var s = state(), miss = (s && s.miss) || {}, today = Math.floor(Date.now() / DAY), more = {}, p = Promise.resolve(), i;
            if (!TV.meta || !TV.meta.lookupTitle) return;
            var asked = all.filter(function (k) { return !out[k] && !(today - miss[k] < 7); }).slice(0, NAMES);
            if (!asked.length) return;
            function five(part) {
                return p.then(function () { return Promise.all(part.map(function (k) {
                    return TV.meta.lookupTitle(k.charAt(0) === "s" ? "tv" : "movie", +k.slice(1)).then(function (n) { if (n && n.t) more[k] = n; });
                })); });
            }
            for (i = 0; i < asked.length; i += 5) p = five(asked.slice(i, i + 5));
            return p.then(function () {
                return look(Object.keys(more), function (k) { return { id: +k.slice(1), t: more[k].t, o: more[k].o, y: 0 }; });
            }).then(function () {
                change(function (n) {
                    n.miss = n.miss || {};
                    asked.forEach(function (k) { if (!out[k]) n.miss[k] = today; });
                    for (var m in n.miss) if (!want[m]) delete n.miss[m];
                });
            });
        }).then(function () { return out; });
    }
    /* What may be taken out of Plan to Watch: never started, never rated (the ratings given since are asked first) */
    function safeOuts(keys) {
        var l = lib(), ix = index(), first = Promise.resolve();
        if (!l || !ix || !keys.length) return Promise.resolve([]);
        if (l.rf) first = ask("GET", "/sync/ratings", l.rf === "0" ? "" : "date_from=" + encodeURIComponent(l.rf)).then(function (r) {
            if (r.status !== 200) throw fail(r.status);
            var n = lib();
            eachRow(r.j, function (row) { var e = n.i[numberOf(row)]; if (e && row.user_rating) { e[3] = e[3] || {}; e[3].f = 1; } });
            delete n.rf;
            TV.save("simklLib", n);
        });
        return first.then(function () {
            var out = [], n = lib();
            keys.forEach(function (k) { (ix.ids[k] || []).forEach(function (i) { var e = n.i[i]; if (e && e[1] === "p" && !(e[3] && e[3].f)) out.push([i, e]); }); });
            return out;
        });
    }
    function syncList() {
        var gen = catGen;
        if (!D() || !D().myList || !D().changeMyList) return Promise.resolve();
        return C.localKeys((state() || {}).map).then(function (got) {
            var s = state(), ix = index(), L = got.keys, map = got.map, want = {}, outs = [], push = [], drop = [], nb = {}, sent = {}, had = 0, now = Date.now(), k;
            if (!s || !ix) return;
            var B = s.wl || {}, S = s.sent || {};
            for (k in map) if (!map[k]) delete map[k];              // no TMDB id: looked for again next time
            for (k in B) if (B[k] === 1) had++;
            for (k in ix.st) if (ix.st[k] === "p" && !L[k]) {
                if (B[k] === 1 || S[k]) { drop.push(k); nb[k] = 1; }
                else ix.ids[k].forEach(function (i) { if (ix.of[i][1] === "p") want[k] = ix.of[i][3] || {}; });
            }
            for (k in L) {
                var st = ix.st[k] || (ix.x[k] ? "w" : "");
                if (st && st !== "d") nb[k] = 1;
                else if (B[k] === 1) outs.push(k);
                else if (st) nb[k] = 2;                             // dropped there before they met: left as it is on both sides
                else if (S[k] && now - S[k] < 30 * DAY) sent[k] = S[k];
                else push.push(k);
            }
            // most of the list gone at once: believed when the next sync says it too
            var many = outs.length > 20 && outs.length * 2 > had && !s.many;
            if (many) {
                TV.log("simkl: " + outs.length + " titles gone from Simkl at once: looked at again before they leave My List");
                outs.forEach(function (x) { nb[x] = 1; });
                outs = [];
            }
            return findHere(want).then(function (found) {
                var adds = Object.keys(found).sort(function (a, b) { return (want[a].a || 0) - (want[b].a || 0); }), ids = [];
                adds.forEach(function (x) { map[found[x]] = x; nb[x] = 1; });
                outs.forEach(function (x) { ids = ids.concat(L[x]); });
                ids.forEach(function (id) { delete map[id]; });
                applying = true;
                try { if (adds.length || ids.length) D().changeMyList(adds.map(function (x) { return found[x]; }), ids); } finally { applying = false; }
                change(function (n) { n.wl = nb; n.map = map; n.sent = sent; delete n.dirty; if (many) n.many = 1; else delete n.many; });
                listedGen = gen;
                TV.log("simkl: My List: " + Object.keys(want).length + " planned there and not here (" + adds.length + " found), " + outs.length + " taken out, " + push.length + " to send, " + drop.length + " to take out there");
                return sendList(push).then(function () { return safeOuts(drop); }).then(takeOut);
            });
        }).then(null, function (e) { change(function (n) { n.dirty = 1; }); throw e; });
    }
    function sendList(keys) {
        if (!keys.length) return Promise.resolve();
        var part = keys.slice(0, 100), b = { movies: [], shows: [] };
        part.forEach(function (k) { (k.charAt(0) === "s" ? b.shows : b.movies).push({ to: "plantowatch", ids: { tmdb: +k.slice(1) } }); });
        return ask("POST", "/sync/add-to-list", "", b).then(function (r) {
            var no = (r.j && r.j.not_found) || {};
            change(function (s) { s.sent = s.sent || {}; part.forEach(function (k) { s.sent[k] = Date.now(); }); });
            TV.log("simkl: " + part.length + " titles to Plan to Watch (" + ((no.movies || []).length + (no.shows || []).length) + " not known there)");
            return sendList(keys.slice(100));
        });
    }
    function takeOut(list) {
        if (!list.length) return Promise.resolve();
        var part = list.slice(0, 100), b = {};
        part.forEach(function (x) { var a = x[1][3] && x[1][3].n ? "anime" : x[1][0].charAt(0) === "s" ? "shows" : "movies"; (b[a] = b[a] || []).push({ ids: { simkl: +x[0] } }); });
        return ask("POST", "/sync/history/remove", "", b).then(function () {
            var l = lib(), n = {}, i, k;
            for (k in l) n[k] = l[k];
            n.i = {};
            for (i in l.i) n.i[i] = l.i[i];
            part.forEach(function (x) { delete n.i[x[0]]; });
            TV.save("simklLib", n);
            change(function (s) { part.forEach(function (x) { if (s.wl) delete s.wl[x[1][0]]; if (s.sent) delete s.sent[x[1][0]]; }); });
            TV.log("simkl: " + part.length + " titles taken out of Plan to Watch");
            return takeOut(list.slice(100));
        });
    }

    /* ---------- what you watched in Simkl's other apps ----------
       Home and the calendar (js/home.js, js/vod.js): the titles watched last your playlists have, [{ it, ref }], found once
       for a list and a catalog. following: its series, those already found. wide (3.8.11): what your addons play too */
    var found = null, wider = null;
    function titles(name, wide) {
        var l = lib(), d = D(), sig, f;
        wide = !!wide && C.addons();
        if (name !== "hist" || !opt("history") || !l || !l.last || !l.last.length || !d || !d.findTitles || !d.catalog || !d.catalog()) return Promise.resolve([]);
        sig = catGen + "|" + l.last.map(function (x) { return x.k + x.id + "@" + x.at; }).join();
        f = wide ? wider : found;
        if (f && f.sig === sig) return f.p;
        f = { sig: sig, l: [] };
        if (wide) wider = f; else found = f;
        f.p = C.matched(l.last, !wide).then(function (r) { return (f.l = r); }, function () { return []; });
        return f.p;
    }
    function following() { return opt("history") && found ? found.l.filter(function (x) { return x.ref.k === "s"; }).map(function (x) { return x.it; }) : []; }
    /* Continue Watching: the pauses Simkl keeps (7 days for a free account), asked only when its time of the last one moved,
       and only those since the last reading. An anime's episode is named there in the title's own numbers: TVDB's are given */
    function pullPauses() {
        var snap = (lib() || {}).snap || {}, since = (state() || {}).pb || "", now = TYPES.map(function (t) { return (snap[BLOCK[t]] || {}).playback || ""; }).sort().pop();
        if (!now || now === since) return Promise.resolve();
        return ask("GET", "/sync/playback", "limit=20" + (since ? "&date_from=" + encodeURIComponent(since) : "")).then(function (r) {
            if (r.status !== 200 || !Array.isArray(r.j)) throw fail(r.status, { bad: true });
            var l = r.j.map(function (x) {
                var film = x && (x.type === "movie" || !x.episode), m = x && mediaOf(x), e = x && x.episode, o = m && C.refOf(film ? "m" : "s", m);
                if (!o || !(+x.progress > 0)) return null;
                if (x.anime) o.a = 1;
                o.at = Date.parse(x.paused_at) || 0; o.p = +x.progress / 100;
                if (!film) {
                    o.s = +(x.anime && e.tvdb_season != null ? e.tvdb_season : e.season); o.e = +(x.anime && e.tvdb_number != null ? e.tvdb_number : e.number); o.name = e.title || "";
                    if (x.anime) { o.t = bare(o.t); o.y = 0; }
                }
                return o.at ? o : null;
            }).filter(Boolean).slice(0, 12);
            return (l.length ? C.takePauses("simkl", l) : Promise.resolve()).then(function () { change(function (s) { s.pb = now; }); });
        }).then(null, function (e) { if (e.gone || e.later) throw e; TV.log("simkl pauses: " + e.message); });
    }
    /* The Cinema Passport (js/passport.js, Import): all you watched there, asked for by hand, one of the day's three whole
       readings. An anime's seasons are one series. -> [{ k, id, name, y, n: episodes, last (ms) }], the latest first */
    function watched() {
        var by = {};
        if (!linked() || !mayRead()) return Promise.reject(fail(429, { later: true }));
        return ["/movies/completed", "/shows", "/anime"].reduce(function (p, path) {
            return p.then(function () { return items(path, EN); }).then(function (j) {
                eachRow(j, function (row, t) {
                    var e = entry(row, t), m = mediaOf(row), film = e && e[0].charAt(0) === "m", n = film ? 1 : +row.watched_episodes_count || 0, x, y = +(m && m.year) || 0;
                    if (!e || e[1] === "p" || !n || (film && e[1] !== "c")) return;
                    x = by[e[0]] = by[e[0]] || { k: e[0].charAt(0), id: +e[0].slice(1), name: !film && t === "anime" ? bare(m.title) : m.title || "", y: y, n: 0, last: 0 };
                    x.n += n; x.last = Math.max(x.last, Date.parse(row.last_watched_at || "") || 0);
                    if (y && y < x.y) x.y = y;
                });
            });
        }, Promise.resolve()).then(function () {
            return Object.keys(by).map(function (k) { return by[k]; }).filter(function (x) { return x.name; }).sort(function (a, b) { return b.last - a.last; });
        });
    }

    /* ---------- when ----------
       The app opens or comes back (a quarter of an hour after the last time at least), a key pressed half an hour after it,
       a few seconds after My List changes, and Sync Now */
    var timer = null, busy = null, again = false, lastTry = 0, lastKey = 0;
    function later(ms) { clearTimeout(timer); timer = setTimeout(function () { run(false); }, ms); }
    function age() { var s = state(); return Date.now() - ((s && s.at) || 0); }
    // -> true: both sides agree; false: not this time
    function run(asked) {
        clearTimeout(timer); timer = null;
        if (!linked()) return Promise.resolve(false);
        if (busy) { again = true; return busy; }
        lastTry = Date.now();
        busy = Promise.resolve().then(function () {
            recover();
            return flush();
        }).then(function () {
            if (!opt("list") && !opt("ticks") && !opt("history")) return true;
            return readLib().then(function (changed) {
                var s = state();
                if (!s || !lib()) return false;
                // My List and the pauses wait for the playlists: read before them My List would look empty
                if (!catalogReady && (opt("list") || opt("history"))) { change(function (n) { n.dirty = 1; }); return true; }
                if (!opt("list") && s.dirty) change(function (n) { delete n.dirty; });
                return (opt("list") && (changed || s.dirty || s.many || asked || listedGen !== catGen) ? syncList() : Promise.resolve()).then(function () { return opt("history") ? pullPauses() : null; }).then(function () { return true; });
            });
        }).then(function (ok) { if (ok) change(function (n) { n.at = Date.now(); }); return ok; }, function (e) {
            TV.log("simkl sync: " + e.message);
            return false;
        }).then(function (ok) {
            busy = null;
            if (again) { again = false; later(3000); }
            return ok;
        });
        return busy;
    }
    function start() {
        if (!D() || !D().onChange) return;
        catalogReady = !!(D().catalog && D().catalog());
        D().onChange(function (what) {
            if (what === "mylist" && !applying && opt("list")) { change(function (s) { s.dirty = 1; }); later(5000); }
            if (what === "catalog") {
                catGen++;
                if (!catalogReady) { catalogReady = true; if (linked() && (state().dirty || age() > 15 * MIN)) later(8000); }
            }
        });
        document.addEventListener("visibilitychange", function () { if (!document.hidden && linked() && age() > 15 * MIN) later(2000); });
        function used() {
            var now = Date.now();
            if (now - lastKey < MIN) return;
            lastKey = now;
            if (linked() && !busy && age() > 30 * MIN && now - lastTry > 10 * MIN) later(2500);
        }
        document.addEventListener("keydown", used, true);
        document.addEventListener("click", used, true);
        var s = state();
        if (linked() && (s.dirty || s.live || (s.out || []).length || !lib() || age() > 15 * MIN)) later(12000);
    }

    /* ---------- Settings (kit: js/settings.js) ---------- */
    // Simkl's own mark, which it gives for apps to name it with (api.simkl.org/api-rules)
    var MARK = "M846 15329c-192-64-343-156-486-299-190-188-313-430-350-686-8-58-10-1852-8-6684l3-6605 27-97c130-470 479-799 958-904 82-18 289-19 6680-19 6277 0 6599 1 6682 18 450 91 805 405 943 832 59 184 55-351 53 6865l-3 6615-27 98c-116 421-412 734-817 867l-93 30-6736-1-6737 0-89-30zm8574-2888c594-25 976-53 1280-97 597-85 1082-240 1403-450 313-204 541-563 656-1036 75-308 93-487 98-1010l5-438-1336 0-1336 0 0 69c0 180-36 403-80 499-40 85-132 180-221 227-146 77-290 98-799 117-458 16-2630 17-2980 0-491-23-749-50-862-90-160-57-265-177-320-367-19-69-22-103-22-250-1-185 11-248 62-355 60-121 191-221 335-255 233-54 1084-105 2582-155 1056-35 1213-40 1570-56 1390-59 1895-118 2399-281 695-224 1081-665 1236-1410 79-378 110-873 90-1407-41-1104-224-1688-657-2107-240-232-598-413-961-488-619-128-1944-191-4002-191-2309 0-3336 81-4062 320-353 116-573 244-783 454-297 297-441 618-505 1121-31 250-40 417-47 883l-6 432 1330 0 1330 0 6-147c18-416 121-660 324-766 146-75 297-106 643-128 407-26 3589-26 3870 0 408 38 609 95 701 199 100 112 147 274 156 537 13 384-68 563-296 655-202 82-400 105-1041 120-492 11-755 22-1980 80-988 47-1643 76-2055 90-681 24-1070 67-1455 161-269 66-436 137-631 267-351 235-594 608-713 1093-145 598-151 1630-11 2324 152 760 476 1219 1050 1491 300 141 620 223 1055 268 396 41 1211 76 2135 90 443 7 2602-3 2845-13z";
    function logo(size) { return "<svg width='" + size + "' height='" + size + "' viewBox='0 0 1536 1536' fill='currentColor'><path transform='translate(0,1536) scale(.1,-.1)' d='" + MARK + "'/></svg>"; }
    var asking = false;
    /* The row, once APL TV's account server has the app's public id (asked when Settings opens, twice a day at most) */
    function row(kit) {
        var there = linked() || !!C.ls("apltv.simklId"), s = state();
        if (!asking && !linked() && Math.abs(Date.now() - (+C.ls("apltv.simklAsked") || 0)) > 12 * 60 * MIN) {
            asking = true;
            C.appId("simkl", "none").then(function () { C.lsSet("apltv.simklAsked", Date.now()); if (!there) kit.grew(); }, function (e) {
                if (e.notReady) { C.lsSet("apltv.simklId", ""); C.lsSet("apltv.simklAsked", Date.now()); }
            }).then(function () { asking = false; });
        }
        if (!there) return null;
        return { label: "Simkl", value: linked() ? ((s.user && s.user.name) || T("Linked")) : T("Not Linked"), acc: "chevron", icon: "link", tip: "simkl", desc: about(), run: function () { kit.push(page(kit)); } };
    }
    function about() { return T("Simkl's Plan to Watch becomes My List, what you watch goes to your Simkl history, and what you watched elsewhere gets its tick here."); }
    function onItself() { return TV.PHONE || TV.DESKTOP || TV.WEB; }        // a screen that opens Simkl's page itself
    function page(kit) {
        var rows = [], s = state(), by = T("Movies, series and anime tracked by Simkl (simkl.com).");
        function sw(label, key, desc) {
            return { label: label, value: opt(key) ? T("On") : T("Off"), desc: desc, run: function () { setOpt(key, !opt(key)); if (key === "ticks" || key === "history") redraw(); kit.redraw(); } };
        }
        var pg = { title: "Simkl", preview: function () { return logo(190); }, desc: about() + " " + by, rows: rows, rebuild: function () { return page(kit); }, _sk: true };
        if (!linked()) {
            rows.push({ label: T("Link Simkl"), icon: "link", acc: "chevron", run: function () { kit.push(kit.code(linkPage())); },
                desc: (onItself() ? T("Simkl's page opens with your code in it: sign in, then allow APL TV.") : T("A code to scan with your phone, or to type on simkl.com/pin. Nothing to type with the remote.")) + " " + by });
            return pg;
        }
        rows.push({ label: T("Simkl Account"), value: (s.user && s.user.name) || T("Linked"), desc: T("For this profile only: each profile links its own Simkl account.") + " " + by });
        rows.push(sw(T("My List and Plan to Watch"), "list", T("My List and Simkl's Plan to Watch are one list: a title added or taken out on one side is on the other too. What you started or rated on Simkl is never erased from here.")));
        rows.push(sw(T("Tell Simkl What I Watch"), "scrobble", T("What you finish goes to your Simkl history; where you stopped is kept for Simkl's other apps.")));
        rows.push(sw(T("Ticks From Simkl"), "ticks", T("What Simkl says you watched, here or in another app, is ticked here. Mark as Watched goes to Simkl too.")));
        rows.push(sw(T("What I Watched Elsewhere"), "history", T("What you watched in Simkl's other apps counts here too: in Because You Watched and Top Picks, and in Continue Watching where Simkl says you stopped.")));
        rows.push({ label: T("Sync Now"), icon: "refresh", desc: T("APL TV syncs by itself: when it opens, when you come back to it, and a few seconds after My List changes."), run: function () {
            kit.busy(T("Syncing…"));
            run(true).then(function (ok) {
                TV.toast(ok ? T("Synced") : spent() ? T("Simkl takes no more requests from you today. APL TV goes on tomorrow.") : T("Simkl does not answer right now. APL TV tries again later."));
                kit.redraw();
            });
        } });
        rows.push({ label: T("Unlink Simkl"), icon: "signOut", desc: T("Your Simkl account keeps everything. This profile no longer talks to it."), run: function () {
            TV.alert({ title: T("Unlink Simkl?"), message: T("Your Simkl account keeps everything. This profile no longer talks to it."), buttons: [{ label: T("Cancel") },
                { label: T("Unlink"), danger: true, run: function () { unlink(); TV.toast(T("Simkl unlinked")); kit.redraw(); } }] }); } });
        return pg;
    }
    // the page with the code (js/settings.js draws it, the same as Trakt's)
    function linkPage() {
        var scan = T("On your phone or computer, scan the code (or go to simkl.com/pin) and sign in to Simkl.");
        return { title: T("Link Simkl"), log: "simkl", start: startLink, scan: scan, one: onItself() ? T("Open Simkl's page (the button below) and sign in to Simkl.") : scan,
            two: T("Your code is there already. If not, type the one shown here. Then allow APL TV."), open: T("Open Simkl's Page"),
            linked: function () { var s = state(), n = s && s.user && s.user.name; return n ? T("Simkl linked: {name}", { name: n }) : T("Simkl linked"); },
            failed: function (e) { return T("Simkl does not answer right now ({e}).", { e: e.message }); } };
    }

    TV.simkl = {
        linked: linked, opt: opt, setOpt: setOpt, user: function () { var s = state(); return (s && s.user) || null; },
        startLink: startLink, unlink: unlink, syncNow: function () { return run(true); },
        watch: watch, seen: seen, seenEps: seenEps, left: left, mark: mark, row: row, page: page,
        titles: titles, following: following, watched: watched,
        asked: function () { return count; }                // the requests made since the start (tests)
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else setTimeout(start, 0);
})(window);
