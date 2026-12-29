/* ============================================================
   tracker.js (2.5): what the link to Trakt (js/trakt.js) and the link to Simkl (js/simkl.js) do the same way, once:
   - the app's public id on that service, given by APL TV's account server;
   - what they know a title by, its TMDB id: the playlist's own, or the one js/meta.js found;
   - My List as such ids, to compare it with the list kept there;
   - (3.8.3) their titles found in your playlists, and where you stopped in another app put in Continue Watching.
   Nothing here talks to Trakt or to Simkl: each has its own rules, in its own file.
   ============================================================ */
(function (global) {
    "use strict";
    var TV = global.TV;
    var SERVER = "https://apl-tv-account.apl-tv.workers.dev";
    // (kept for the screen, not for a profile. Tests: another account server)
    function ls(k) { try { return global.localStorage.getItem(k); } catch (e) { return null; } }
    function lsSet(k, v) { try { global.localStorage.setItem(k, v); } catch (e) {} }
    function server() { return ls("apltv.accountServer") || SERVER; }

    /* APL TV's public id on "trakt" or "simkl" (kept: the account server can be away when a code is asked).
       notReady: what is said while the server has none (503) */
    function appId(name, notReady) {
        var key = "apltv." + name + "Id";
        return TV.http(server() + "/v1/" + name + "/info", { timeout: 15000 }).then(function (r) {
            var j = null;
            try { j = JSON.parse(r.text); } catch (e) {}
            if (r.status === 200 && j && j.id) { lsSet(key, j.id); return j.id; }
            if (r.status === 503) throw Object.assign(new Error(notReady), { notReady: true });
            throw new Error("HTTP " + r.status);
        }).catch(function (e) { var kept = ls(key); if (kept && !e.notReady) return kept; throw e; });
    }

    /* ---------- a title's TMDB id ---------- */
    function tmdbNow(item) {
        if (!item) return 0;
        if (+item.tmdb) return +item.tmdb;
        var k = TV.meta && TV.meta.known && TV.meta.known(item);
        return k && k.tmdbId ? +k.tmdbId : 0;
    }
    function tmdbOf(item) {
        var id = tmdbNow(item);
        if (id || !item || !TV.meta) return Promise.resolve(id || 0);
        return TV.meta.lookup(item).then(function (m) { return m && m.tmdbId ? +m.tmdbId : 0; }, function () { return 0; });
    }
    function isSeries(item) { return !!item && item.kind === "series"; }
    function keyOf(kind, id) { return (kind === "series" ? "s" : "m") + id; }

    /* ---------- My List as keys { "m603": [item ids] } ----------
       map: { itemId: "m603" | "" } what each title was found to be; a title whose playlist is not loaded keeps its last
       key -> { keys, map } */
    function myItems() {
        var d = TV.data, out = {};
        ["movies", "series"].forEach(function (k) {
            (d.itemsIn(k, "mylist") || []).forEach(function (it) { out[it.id] = it; (it.versions || []).forEach(function (v) { if (v && v.id) out[v.id] = it; }); });
        });
        return out;
    }
    function localKeys(map) {
        var ids = TV.data.myList(), items = null, out = {}, asks = [], keep = {};
        map = map || {};
        ids.forEach(function (id) {
            if (map[id] !== undefined) { keep[id] = map[id]; if (map[id]) (out[map[id]] = out[map[id]] || []).push(id); return; }
            items = items || myItems();
            var it = items[id];
            if (!it) return;
            asks.push(tmdbOf(it).then(function (t) { var k = t ? keyOf(it.kind, t) : ""; keep[id] = k; if (k) (out[k] = out[k] || []).push(id); }));
        });
        return Promise.all(asks).then(function () { return { keys: out, map: keep }; });
    }

    /* ---------- their titles in your playlists ---------- */
    // TMDB's numbers your playlists give -> the name they have there
    function numbered(kind) {
        var c = TV.data.catalog && TV.data.catalog(), l = (c && c[kind] && c[kind].items) || [], out = {}, i;
        for (i = 0; i < l.length; i++) if (l[i].tmdb && !out[l[i].tmdb]) out[l[i].tmdb] = l[i].title || l[i].name;
        return out;
    }
    /* (3.0, #209) Trakt and Simkl name a title in English only. A playlist in French has it under its French name: the only copy
       found was another language's, kept under the English one (the Arabic "Harry Potter and the..." on a French profile, its
       Arabic cover in My List), or none at all. The titles not found in your language are looked for again by the name
       TMDB gives them in it; the copies found that way come first.
       (3.8.3) A playlist that gives TMDB's numbers: the name it has for a number is the other name looked for (r.o). r.a: an
       anime, named there in Japanese letters turned into ours ("Shingeki no Kyojin"): asked in English too. */
    function findMine(kind, list, only) {
        var M = TV.meta, of = numbered(kind);
        list.forEach(function (r) { if (r.id && !r.o && of[r.id]) r.o = of[r.id]; });
        return TV.data.findTitles(kind, list, only).then(function (first) {
            var good = {};
            first.forEach(function (x) { if (x._ref && !x.virtual && !(TV.data.foreign && TV.data.foreign(x))) good[+x._ref.id] = 1; });
            var ask = !M || !M.enabled() || !M.want ? [] : list.filter(function (r) { return r.id && r.t && !good[+r.id] && (r.a || TV.lang !== "en"); }).slice(0, TV.SMALL ? 40 : 100);
            if (!ask.length) return first;
            return Promise.all(ask.map(function (r) {
                return new Promise(function (done) {
                    setTimeout(function () { done(null); }, 25000);
                    M.want({ kind: kind === "series" ? "series" : "movie", name: r.t, title: r.t, year: r.y, _ref: { id: r.id } }, function (m) {
                        if (!m || !m.title || +m.tmdbId !== +r.id || TV.smart.foldAll(m.title) === TV.smart.foldAll(r.t)) { done(null); return; }
                        var o = {}, k; for (k in r) o[k] = r[k];
                        o.t = m.title; o.o = r.t;
                        done(o);
                    });
                });
            })).then(function (named) {
                named = named.filter(Boolean);
                if (!named.length) return first;
                return TV.data.findTitles(kind, named, true).then(function (more) {
                    // the copies in your language first (findTitles ranks them), the others of the same title after
                    var got = {};
                    more.forEach(function (x) { got[x.id] = 1; });
                    TV.log("tracker: " + more.length + " copies found by their names in " + TV.lang);
                    return more.concat(first.filter(function (x) { return !got[x.id]; }));
                });
            });
        });
    }
    // a title as Trakt and Simkl give it: { k: "m" | "s", id: its TMDB number, t: name, y: year }
    function refOf(k, x) { return x && x.ids && +x.ids.tmdb ? { k: k, id: +x.ids.tmdb, t: x.title || "", y: +x.year || 0 } : null; }
    /* The titles of a list your playlists have, in its order: [{ it, ref }]. only: false also takes what your addons play */
    function matched(list, only) {
        function part(k) { return list.filter(function (x) { return x.k === k; }).map(function (x) { var r = {}, n; for (n in x) r[n] = x[n]; return r; }); }
        return Promise.all([findMine("movies", part("m"), only), findMine("series", part("s"), only)]).then(function (rs) {
            var by = {}, out = [];
            rs.forEach(function (l, i) { l.forEach(function (it) { var id = it._ref && +it._ref.id, k = (i ? "s" : "m") + id; if (id && !by[k]) by[k] = it; }); });
            list.forEach(function (x) { var it = by[x.k + x.id]; if (it) out.push({ it: it, ref: x }); });
            return out;
        });
    }
    /* Where a service says you stopped in another app: Continue Watching takes it, for the titles your playlists have.
       list: refOf's titles with at (ms), p (0 to 1), dur (s, 0: not said), and for an episode s, e, name. APL TV's own
       pauses are no newer than its own resume point: left. A media server's titles are left to it (js/media.js). A length
       nobody knows (the service, the playlist, TMDB): no guessed resume point. */
    function takePauses(who, list) {
        var d = TV.data, M = TV.meta, out = [], asked = 0;
        function none() { return 0; }
        function mine(l, id) { for (var i = 0; i < l.length; i++) { var it = l[i], s = d.sourceOf && d.sourceOf(it); if (+(it._ref && it._ref.id) === id && !(s && (s.type === "jellyfin" || s.type === "plex"))) return it; } return null; }
        function newer(key, at) { var e = d.resumeOf(key); return !e || e.at < at - 300000; }
        function refs(k) { return list.filter(function (x) { return x.k === k; }).map(function (x) { return { k: x.k, id: x.id, t: x.t, y: x.y, a: x.a }; }); }
        function filmLength(x, it) { return x.dur ? Promise.resolve(x.dur) : M && M.lookup ? M.lookup(it).then(function (m) { return (+(m && m.runtime) || 0) * 60; }, none) : Promise.resolve(0); }
        function epLength(x, ep) {
            var n = x.dur || +ep.dur || 0;
            return n || !M || !M.season ? Promise.resolve(n) : M.season(x.id, x.s).then(function (s) { var e = s && s.eps && s.eps[x.e]; return (+(e && e.runtime) || 0) * 60; }, none);
        }
        return Promise.all([findMine("movies", refs("m"), true), findMine("series", refs("s"), true)]).then(function (f) {
            return Promise.all(list.map(function (x) {
                var it = mine(f[x.k === "s" ? 1 : 0], x.id);
                if (!it || !(x.p > 0) || !newer(it.id, x.at)) return null;
                if (x.k === "m") return filmLength(x, it).then(function (dur) {
                    var pos = Math.round(dur * x.p);
                    if (dur && pos >= d.BEGUN && !d.finished(pos, dur, true)) out.push({ key: it.id, at: x.at, item: it.id, pos: pos, dur: dur });
                });
                if (asked >= 5) return null;
                asked++;                                            // (each one asks the provider for the series' episodes)
                return d.seriesInfo(it).then(function (info) {
                    var ep = null;
                    ((info && info.seasons && info.seasons[x.s]) || []).forEach(function (y) { if (+y.episode === x.e) ep = ep || y; });
                    return ep && epLength(x, ep).then(function (dur) {
                        var pos = Math.round(dur * x.p), name = ep.title || x.name, label = TV.t("S{s} E{e}", { s: x.s, e: x.e }) + (name ? " · " + name : "");
                        if (!dur || pos < d.BEGUN || d.finished(pos, dur, false)) return;
                        out.push({ key: it.id + "|" + ep.id, at: x.at, item: it.id, ep: ep.id, pos: pos, dur: dur, epLabel: label });
                        out.push({ key: it.id, at: x.at, item: it.id, ep: ep.id, pos: pos, dur: dur, epLabel: label, series: true });
                    });
                }).then(null, function () {});
            }));
        }).then(function () {
            if (out.length) d.syncResumes(out);
            TV.log(who + ": " + list.length + " pauses read, " + out.length + " resume points taken");
        });
    }

    function addons() { var s = TV.stremio, a = s && s.account && s.account(); return !!a; }          // (js/stremio.js) an addon to play titles with
    /* (3.8.11, Reddit) The series you watch in a service's other apps: their next episode waits in Continue Watching too
       (js/home.js lookBack). list: [{ it, at }], the latest first -> { id, item, s, e: the last episode watched there, at,
       other: 1 }. Left out: one watched here since, taken out of Continue Watching since, rated down, dropped or put on hold
       there, and a media server's (js/media.js asks the server). */
    function underWay(list, max) {
        var d = TV.data, f = d.forgotten(), out = [];
        list.forEach(function (x) {
            var it = x.it, src = d.sourceOf && d.sourceOf(it), r = d.resumeOf(it.id), n = { id: it.id, item: it, s: 0, e: 0, at: x.at, other: 1 }, away = false;
            if (out.length >= max || !isSeries(it) || !x.at || f[it.id] >= x.at || (r && r.at > x.at - 300000)) return;
            if ((src && (src.type === "jellyfin" || src.type === "plex")) || (TV.likes && TV.likes.of(it.id) < 0)) return;
            [TV.trakt, TV.simkl].forEach(function (t) {
                var l = t && t.linked() ? t.seenEps(it) : null, k, m;
                if (l && t.left && t.left(it)) away = true;
                for (k in l) if ((m = /^(\d+):(\d+)$/.exec(k)) && +m[1] > 0 && (+m[1] > n.s || (+m[1] === n.s && +m[2] > n.e))) { n.s = +m[1]; n.e = +m[2]; }
            });
            if (n.s && !away) out.push(n);
        });
        return out;
    }

    TV.tracker = { ls: ls, lsSet: lsSet, server: server, appId: appId, tmdbNow: tmdbNow, tmdbOf: tmdbOf, isSeries: isSeries, keyOf: keyOf, localKeys: localKeys, refOf: refOf, numbered: numbered, findMine: findMine, matched: matched, takePauses: takePauses, addons: addons, underWay: underWay };
})(window);
