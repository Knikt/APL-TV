/* ============================================================
   data.js: your playlists, turned into one tidy catalog.
   Sources: M3U playlists, Xtream accounts, Stalker portals and media
   servers: Jellyfin, Emby, Plex (several allowed).
   An M3U address that is really an Xtream one (get.php?username=…)
   becomes an Xtream source: you get covers, plots and the TV guide.
   Catalog (kept in IndexedDB, refreshed every 6 hours in the background):
     live:   categories + channels (number, logo, guide id, quality,
             variants of one channel put together)
     movies: categories + movies (cover, year, rating, date added)
     series: categories + series (M3U episodes grouped into shows)
   Also here: favorites, "My List", recent channels, resume points.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, S = TV.smart, T = TV.t;
    var MAX_AGE = (TV.SMALL ? 24 : 6) * 3600 * 1000;    // a device with little memory: once a day (core.js TV.SMALL)
    var CATALOG_V = 2;          // raise it when smart.js reads names differently: catalogs are then refreshed

    /* ---------- sources ---------- */
    function sources() { return TV.load("sources", []) || []; }
    /* Watched: 94 % of an episode; a movie in its last 10 minutes or past 90 % (#42: leaving a movie in its end credits,
       9 minutes long, kept it in Continue Watching) */
    function finished(pos, dur, movie) { return !!dur && (pos > dur * (movie ? 0.9 : 0.94) || (movie && dur > 40 * 60 && dur - pos <= 10 * 60)); }
    function saveSources(list) { TV.save("sources", list); }
    /* (2.4, #119, Reddit 19/12: two subscriptions, two profiles) A profile's own playlists: "srcs" on the profile (Manage
       Profiles > Playlists, or a playlist's Profiles), synced with the profiles. None: every playlist, as before. Only
       those are read, shown and searched on that profile, with its own hidden categories and their order (core.js); a
       profile none of whose playlists is on this screen sees them all, never an empty APL TV. */
    function profileSrcs(p) { p = p || (TV.profiles && TV.profiles.current()); return p && Array.isArray(p.srcs) && p.srcs.length ? p.srcs : null; }
    // the same, for this screen: null when none of them is here (it sees them all here)
    function profileSrcsHere(p) { var l = profileSrcs(p); return l && sources().some(function (x) { return l.indexOf(x.id) >= 0; }) ? l : null; }
    function forProfile(src, p) {
        var l = profileSrcs(p);
        if (!l || !src) return true;
        if (l.indexOf(src.id) >= 0) return true;
        return !sources().some(function (x) { return l.indexOf(x.id) >= 0; });
    }
    /* ids: the playlists that profile sees here (null or all of them: every playlist, the field goes). The ones of
       another screen this one does not have (their mark, js/account.js) stay: chosen there, they count there */
    function setProfileSrcs(pid, ids) {
        var all = sources().map(function (x) { return x.id; }), p = TV.profiles.list().filter(function (x) { return x.id === pid; })[0];
        var away = ((p && p.srcs) || []).filter(function (id) { return all.indexOf(id) < 0; });
        ids = (ids || []).filter(function (id, i, l) { return all.indexOf(id) >= 0 && l.indexOf(id) === i; });
        TV.profiles.update(pid, { srcs: ids.length && (ids.length < all.length || away.length) ? ids.concat(away) : null });
    }

    function normServer(s) {
        s = String(s || "").trim().replace(/\s+/g, "");
        if (!s) return "";
        if (!/^https?:\/\//i.test(s)) s = "http://" + s;
        s = s.replace(/\/(player_api\.php|get\.php|xmltv\.php|panel_api\.php|c\/?)(\?.*)?$/i, "").replace(/\/+$/, "");
        return s;
    }
    /* An M3U address from an Xtream panel: get.php?username=U&password=P */
    function xtreamFromUrl(url) {
        var m = String(url || "").match(/^(https?:\/\/[^\/?#]+(?:\/[^?#]*?)?)\/get\.php\?(.*)$/i);
        if (!m) return null;
        var q = {};
        m[2].split("&").forEach(function (kv) { var p = kv.split("="); q[decodeURIComponent(p[0] || "").toLowerCase()] = decodeURIComponent((p[1] || "").replace(/\+/g, " ")); });
        if (!q.username || !q.password) return null;
        return { server: m[1], user: q.username, pass: q.password };
    }

    function addSource(src) {
        var list = sources();
        if (src.type === "m3u") {
            var x = xtreamFromUrl(src.url);
            if (x) src = { type: "xtream", name: src.name, server: x.server, user: x.user, pass: x.pass, epg: src.epg || "" };
        }
        if (src.type === "xtream") src.server = normServer(src.server);
        if (src.type === "m3u") src.url = String(src.url || "").trim();
        if (src.type === "stalker" && TV.stalker) { src.portal = TV.stalker.normPortal(src.portal); src.mac = TV.stalker.normMac(src.mac) || String(src.mac || "").trim(); }
        if (src.type === "jellyfin" && TV.media) { src.server = TV.media.normServer(src.server); if (!String(src.name || "").trim()) src.autoName = true; }
        src.id = src.id || TV.uid();
        // (2.4) added on a profile with its own playlists: one of them
        var mine = profileSrcsHere();
        if (mine && TV.profiles) TV.profiles.update(TV.profiles.current().id, { srcs: mine.concat([src.id]) });
        if (src.type === "stremio" && !String(src.name || "").trim()) src.name = "Stremio";
        if (src.type === "free" && !String(src.name || "").trim()) src.name = T("Public Domain Movies");
        src.name = String(src.name || "").trim() || hostName(src.type === "xtream" || src.type === "jellyfin" ? src.server : src.type === "stalker" ? src.portal : src.url) || T("My playlist");
        list.push(src);
        saveSources(list);
        return src;
    }
    function hostName(u) { var m = String(u || "").match(/^https?:\/\/([^\/:?#]+)/i); return m ? m[1].replace(/^www\./, "") : ""; }
    function removeSource(id) {
        keepAllNames();                         // (2.3) the names of what you keep, while its channels and titles are still here
        /* (2.4) in a profile's own playlists, its mark takes its place: deleted on this screen only, the other screens
           keep it (js/account.js marks); here, a profile with none of its playlists left sees them all */
        var gone = sources().filter(function (s) { return s.id === id; })[0], mk = gone && TV.account && TV.account.markOf ? TV.account.markOf(gone) : null;
        if (TV.profiles) TV.profiles.list().forEach(function (p) {
            if (!p.srcs || p.srcs.indexOf(id) < 0) return;
            var l = p.srcs.map(function (x) { return x === id ? mk : x; }).filter(function (x, i, a) { return !!x && a.indexOf(x) === i; });
            TV.profiles.update(p.id, { srcs: l.length ? l : null });
        });
        saveSources(sources().filter(function (s) { return s.id !== id; }));
        TV.idb.del("cat:" + id); TV.idb.del("catm:" + id); TV.idb.del("cats:" + id); TV.idb.del("epg:" + id);
        delete cats[id];
        rebuild();
    }
    function updateSource(id, patch) {
        var list = sources();
        list.forEach(function (s) { if (s.id === id) Object.keys(patch).forEach(function (k) { s[k] = patch[k]; }); });
        saveSources(list);
    }

    /* ---------- Xtream ---------- */
    /* A channel's logo as the server gives it: some give "/images/x.png" or "//host/x.png", read against the server
       (#66: no logo at all on an Xtream source that other apps show with logos) */
    function absLogo(u, server) {
        u = String(u || "").trim();
        if (!u || /^(https?:|data:)/i.test(u)) return u;
        if (/^\/\//.test(u)) return "http:" + u;
        var o = /^(https?:\/\/[^\/?#]+)/i.exec(server || "");
        return o ? o[1] + (u.charAt(0) === "/" ? "" : "/") + u : u;
    }
    /* (2.1.3, Reddit) Backup servers: the other addresses a provider gives for the same account (Settings > the playlist >
       Backup Servers). The one that answered last is used first, on this screen only; when it doesn't answer (the lists,
       or a channel or a video that cuts out), the next one, then the next. An M3U playlist: its other addresses, for the list */
    var srvNow = null;
    function servers(src) { return [src.type === "m3u" ? src.url : src.server].concat((src.backups || []).filter(Boolean)); }
    function baseOf(src) {
        if (!src || !src.backups || !src.backups.length) return src && (src.type === "m3u" ? src.url : src.server);
        srvNow = srvNow || TV.load("srvNow", {}) || {};
        var b = srvNow[src.id], all = servers(src);
        return b && all.indexOf(b) >= 0 ? b : all[0];
    }
    function useServer(src, b) {
        srvNow = srvNow || TV.load("srvNow", {}) || {};
        if (b === servers(src)[0]) delete srvNow[src.id]; else srvNow[src.id] = b;
        TV.save("srvNow", srvNow);
    }
    /* the next server after the one in use that tried{} doesn't have, now in use; null when none is left */
    function nextServer(src, tried) {
        if (!src || (src.type !== "xtream" && src.type !== "m3u") || !src.backups || !src.backups.length) return null;
        var all = servers(src), now = baseOf(src), at = Math.max(0, all.indexOf(now));
        tried[now] = 1;
        for (var i = 1; i < all.length; i++) {
            var b = all[(at + i) % all.length];
            if (!tried[b]) { tried[b] = 1; useServer(src, b); TV.log("playlist " + src.name + ": server " + (all.indexOf(b) ? "backup " + all.indexOf(b) : "main") + " tried"); return b; }
        }
        return null;
    }
    /* a stream that cut out: its address on the next server, when the playlist has backups (live.js, osd.js); null when
       it isn't one of the server's addresses or none is left */
    function urlAgain(item, url, tried) {
        var src = item && sourceOf(item);
        if (!src || src.type !== "xtream" || !src.backups || !src.backups.length) return null;
        var now = baseOf(src);
        if (String(url || "").indexOf(now + "/") !== 0) return null;
        var b = nextServer(src, tried);
        return b ? b + String(url).slice(now.length) : null;
    }
    function xApiUrl(src, action, extra) {
        var u = baseOf(src) + "/player_api.php?username=" + encodeURIComponent(src.user) + "&password=" + encodeURIComponent(src.pass);
        if (action) u += "&action=" + action;
        if (extra) u += "&" + extra;
        return u;
    }
    function xApi(src, action, extra) {
        // the full lists of a big account (100,000 movies) can take minutes to arrive on a TV
        return TV.fetchJSON(xApiUrl(src, action, extra), { provider: true, timeout: !action ? 20000 : /_streams$|^get_series$/.test(action) ? 240000 : 90000 });
    }
    /* (2.0.3) A big list (channels, movies, series) read by the helper, which keeps only the fields used here (a fifth of
       the text, never all of it in the page at once); the page asks itself as before when the helper cannot */
    /* noPage (2.1): a big playlist's movies or series on a Samsung or LG TV are never read by the page itself (300,000
       titles closed APL TV, crash reports of 2.0.2 and 2.0.3): the helper failing, the ones from before stay (took()) */
    function xBig(src, action, kind, how, noPage) {
        var h = TV.helper && TV.helper.xlist ? TV.helper.xlist(xApiUrl(src, action), kind) : Promise.resolve(null);
        return h.then(function (j) {
            // (2.1) why the helper did not read it (js/helper.js xlistMiss): "old" (no /xlist), "down", "error"
            var miss = j ? "" : TV.helper && TV.helper.xlistMiss ? TV.helper.xlistMiss() : "none";
            if (how) how.miss = miss;
            if (j) TV.log("list " + kind + " through the helper: " + j.rows.length);
            if (!j && noPage) throw new Error("the helper could not read it (" + miss + ")");
            return j || xApi(src, action);
        });
    }
    function isList(x) { return Array.isArray(x) || !!(x && Array.isArray(x.rows)); }
    /* (2.0.3) A list's items one by one, in slices of about 15 ms (200,000 movies at once: seconds without an answer to
       the remote); a list from the helper read through one object filled again for each row (fn keeps nothing of it) */
    function eachSliced(list, fn) {
        var rows = list && list.rows, keys = list && list.fields, arr = rows || (Array.isArray(list) ? list : []), i = 0, o = {};
        return new Promise(function (done) {
            (function part() {
                var t0 = Date.now();
                for (; i < arr.length; i++) {
                    if ((i & 255) === 255 && Date.now() - t0 > 15) break;
                    if (rows) { var r = arr[i]; for (var k = 0; k < keys.length; k++) o[keys[k]] = r[k]; fn(o); }
                    else fn(arr[i]);
                }
                if (i < arr.length) setTimeout(part, 0); else done();
            })();
        });
    }
    /* The account from the server in use, else from its backups one after the other (not when the server refused the
       account itself: the backups would say the same) */
    function xAuth(src, tried) {
        tried = tried || {};
        return xAuth1(src).then(null, function (e) {
            if (e && e.account) throw e;
            if (!nextServer(src, tried)) { if (src.backups && src.backups.length) useServer(src, servers(src)[0]); throw e; }
            TV.toast(T("{name}: its server doesn't answer, a backup server is tried", { name: src.name }), true);
            return xAuth(src, tried);
        });
    }
    function xAuth1(src) {
        return xApi(src, "").then(function (j) {
            var ui = j && j.user_info;
            var no;
            if (!ui || String(ui.auth) !== "1") { no = new Error(T("The server refused this username or password.")); no.account = true; throw no; }
            if (ui.status && !/^active$/i.test(ui.status)) {
                var exp = ui.exp_date ? new Date(ui.exp_date * 1000).toLocaleDateString(TV.locale) : "";
                no = new Error(exp ? T("This subscription is {status} (end: {date}).", { status: ui.status, date: exp }) : T("This subscription is {status}.", { status: ui.status }));
                no.account = true; throw no;
            }
            return j;
        });
    }
    function xUrl(src, kind, id, ext) {
        var p = baseOf(src) + "/" + kind + "/" + encodeURIComponent(src.user) + "/" + encodeURIComponent(src.pass) + "/" + id;
        return p + "." + (ext || "ts");
    }

    function catList(raw, srcId, kind) {
        return (raw || []).map(function (c) {
            var info = S.category(c.category_name || c.name || "");
            return { id: srcId + ":" + c.category_id, name: info.name, raw: info.raw, tag: info.tag, lang: info.lang, adult: info.adult, kind: kind, count: 0 };
        });
    }

    /* liveOnly (a device with little memory, the automatic refresh): its channels only, the movies and series from before
       stay. Reading 100,000 movies again while the old ones are still in memory is what Android stopped the page for. */
    function loadXtream(src, progress, liveOnly) {
        var prevC = cats[src.id], hadVod = !!(prevC && prevC.movies && prevC.series && (prevC.movies.items.length || prevC.series.items.length)), keepVod = !!(liveOnly && hadVod);
        var out = { id: src.id, v: CATALOG_V, at: Date.now(), type: "xtream", live: { cats: [], chans: [] }, movies: { cats: [], items: [] }, series: { cats: [], items: [] }, failed: {} };
        var liveHow = {}, keptWhy = "", noPage = hadVod && (TV.TIZEN || TV.WEBOS) && !prevC.unfinished && big(prevC);
        function lists(what) {
            return function (r) {
                if (!isList(r[1])) throw new Error(r[1] && r[1].error ? String(r[1].error) : T("no list"));
                if (!Array.isArray(r[0])) r[0] = [];
                return r;
            };
        }
        function lost(what) { return function (e) { TV.log(what + ": " + e.message); out.failed[what] = e.message; return [[], []]; }; }
        /* (2.0.3) one string for each category and each file type, shared by all their items: 300,000 items had as many
           copies of "<source>:<category>" (about 10 MB of a big account's memory) */
        var shared = {};
        function catKey(id) { var k = "c" + id; return shared[k] || (shared[k] = src.id + ":" + id); }
        function one(v) { if (!v) return v; var k = "x" + v; return shared[k] || (shared[k] = String(v)); }
        progress(T("Connecting to {name}…", { name: src.name }));
        return xAuth(src).then(function (auth) {
            out.account = { exp: auth.user_info.exp_date ? auth.user_info.exp_date * 1000 : 0, max: auth.user_info.max_connections, active: parseInt(auth.user_info.active_cons, 10) || 0, formats: auth.user_info.allowed_output_formats || [] };
            // the server's clock against UTC (its replay addresses are in its own time): "2026-11-13 18:00:00" and the moment
            var si = auth.server_info || {}, m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)/.exec(si.time_now || "");
            if (m && si.timestamp_now) out.account.tzOff = Math.round((Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - si.timestamp_now * 1000) / 900000) * 900000;
            progress(T("Loading channels…"));
            return Promise.all([xApi(src, "get_live_categories"), xBig(src, "get_live_streams", "live", liveHow)]);
        }).then(function (r) {
            out.live.cats = catList(r[0], src.id, "live");
            var num = 0;
            return eachSliced(r[1], function (c) {
                if (!c || S.isSeparator(c.name)) return;
                var info = S.channel(c.name);
                num++;
                out.live.chans.push({
                    id: src.id + "|" + c.stream_id, src: src.id, sid: c.stream_id, num: num, name: info.name, raw: c.name !== info.name ? c.name : undefined, q: info.quality, key: info.key,
                    logo: absLogo(c.stream_icon, src.server), cat: catKey(c.category_id), epg: c.epg_channel_id || "", arch: parseInt(c.tv_archive, 10) ? (parseInt(c.tv_archive_duration, 10) || 1) : 0
                });
            });
        }).then(function () {
            // what the logos look like, for a report: how many channels have one, and the first one's kind of address (#66)
            var withLogo = out.live.chans.filter(function (c) { return c.logo; }), l0 = withLogo[0] && withLogo[0].logo;
            TV.log("logos: " + withLogo.length + " of " + out.live.chans.length + " channels" + (l0 ? ", like " + String(l0).replace(/^(https?:\/\/)[^\/]+/i, "$1…").replace(/[?#].*$/, "").slice(0, 60) : ""));
            /* (2.1, B1) Samsung and LG: a big playlist refreshed while the helper can't read its lists (one from before
               2.0.3, without /xlist: a TV updated from 1.4.x and never installed again; or the helper down) would have
               the page read its 300,000 titles itself, which closed APL TV (crash reports, 2.0.3): its channels only
               then, its movies and series stay as they are */
            if (!keepVod && hadVod && (TV.TIZEN || TV.WEBOS) && !prevC.unfinished && big(prevC) && (liveHow.miss === "old" || liveHow.miss === "down" || liveHow.miss === "error")) {
                keepVod = true;
                keptWhy = liveHow.miss === "old" ? "its helper, from before 2.0.3, can't read big lists" : "its helper does not answer";
            }
            if (keepVod) { out.keptVod = true; TV.log("refresh of " + src.name + ": its channels only (" + (keptWhy || (TV.SMALL ? "little memory" : "a big playlist, its movies once a day")) + "), its movies and series stay"); return null; }
            progress(T("Loading movies…"));
            return Promise.all([xApi(src, "get_vod_categories"), xBig(src, "get_vod_streams", "movies", null, noPage)]).then(lists("movies")).catch(lost("movies"));
        }).then(function (r) {
            if (!r) return null;
            out.movies.cats = catList(r[0], src.id, "movie");
            var byDate = [];
            return eachSliced(r[1], function (m) {
                if (!m || S.isSeparator(m.name)) return;
                var t = S.title(m.name), tm = parseInt(m.tmdb || m.tmdb_id, 10);
                if (yearOf(m.year || m.releaseDate || m.release_date)) byDate.push(out.movies.items.length);
                out.movies.items.push({
                    // the provider's year first, then one in the name (#60); its TMDB id kept, to tell a remake of the same name (#61)
                    id: src.id + "|m" + m.stream_id, src: src.id, sid: m.stream_id, kind: "movie", name: m.name, title: t.title !== m.name ? t.title : undefined, year: yearOf(m.year || m.releaseDate || m.release_date) || t.year,
                    tmdb: tm > 0 ? tm : undefined,
                    poster: m.stream_icon || "", cat: catKey(m.category_id), rating: parseFloat(m.rating) || 0, added: parseInt(m.added, 10) || 0, ext: one(m.container_extension) || "mp4"
                });
            }).then(function () {
                // (2.1.2) the provider's year said for every film: the name's own year, if it has one, instead
                var it = out.movies.items, before = byDate.map(function (i) { return it[i].year; });
                dropAddedYear(it, byDate, "xtream movies");
                byDate.forEach(function (i, n) { if (!it[i].year && before[n]) { var ty = S.title(it[i].name).year; if (ty) it[i].year = ty; } });
                return true;
            });
        }).then(function (go) {
            if (!go) return null;
            progress(T("Loading series…"));
            return Promise.all([xApi(src, "get_series_categories"), xBig(src, "get_series", "series", null, noPage)]).then(lists("series")).catch(lost("series"));
        }).then(function (r) {
            if (!r) return out;
            out.series.cats = catList(r[0], src.id, "series");
            var byDate = [];
            return eachSliced(r[1], function (s) {
                if (!s || S.isSeparator(s.name)) return;
                var t = S.title(s.name), y = t.year || parseInt(String(s.releaseDate || s.release_date || "").slice(0, 4), 10) || 0;
                if (!t.year && y) byDate.push(out.series.items.length);
                out.series.items.push({
                    id: src.id + "|s" + s.series_id, src: src.id, seriesId: s.series_id, kind: "series", name: s.name, title: t.title !== s.name ? t.title : undefined, year: y,
                    poster: s.cover || "", cat: catKey(s.category_id), rating: parseFloat(s.rating) || 0,
                    added: parseInt(s.last_modified, 10) || 0,
                    // the helper sends the first picture alone (2.0.3), the provider a list
                    backdrop: (Array.isArray(s.backdrop_path) ? s.backdrop_path[0] : s.backdrop_path) || undefined
                });
            }).then(function () { dropAddedYear(out.series.items, byDate, "xtream series"); return out; });   // (2.1.2)
        });
    }

    /* ---------- Stalker portal (MAG): js/stalker.js, in the same catalog shape ---------- */
    /* A big portal takes minutes (#19; #30: 5,400 pages after the first ones), and closed before the end, nothing was
       kept: each start began again with no movies at all. What has come in is now saved as it goes (once the first
       pages are in, then every 3 minutes when it grew by a third), marked unfinished: the next start shows it at
       once and loads the portal again. Never over a fuller copy from before (a refresh keeps the old one until the
       end). */
    var loading = {};            // source id -> { text, share } while a Stalker portal loads
    function count(c) { return c ? (c.movies && c.movies.items ? c.movies.items.length : 0) + (c.series && c.series.items ? c.series.items.length : 0) : 0; }
    function loadStalker(src, progress, onFirst, liveOnly, prev, old) {
        if (!TV.stalker) return Promise.reject(new Error("no Stalker support"));
        var out = { id: src.id, v: CATALOG_V, at: Date.now(), type: "stalker", live: { cats: [], chans: [] }, movies: { cats: [], items: [] }, series: { cats: [], items: [] }, failed: {} };
        var before = count(cats[src.id]), savedN = 0, timer = null;
        // how far the loading has got, for Settings (#36): the message, and the share of the background pages
        var info = loading[src.id] = { text: "", share: 0, at: Date.now() };
        var shown = progress;
        progress = function (m) { info.text = m || info.text; shown(m); };
        progress.share = function (r) { info.share = r; };
        /* (2.1.3) Each copy is the whole catalog so far, packed and written again: a Samsung saved one every 3 minutes,
           up to 183,000 titles, its storage full ("QuotaExceededError"), and closed at 55 minutes (crash report #115).
           From 50,000 titles (and in Light Mode) a copy once the catalog doubled; in Light Mode every 6 minutes at most;
           none after a copy the TV had no room for (the last one, at the end, still tries) */
        var snapFull = false;
        function snap() {
            var n = count(out);
            if (snapFull || !stillThere(src.id) || n <= before || n < savedN * (TV.SMALL || savedN >= 50000 ? 2 : 1.3)) return;
            savedN = n;
            saveCatalog({ id: out.id, v: out.v, at: out.at, type: out.type, account: out.account || null, live: out.live, unfinished: true,
                          movies: { cats: out.movies.cats.slice(), items: out.movies.items.slice() }, series: { cats: out.series.cats.slice(), items: out.series.items.slice() } })
                .then(function (r) {
                    if (r && (!r.movies || !r.series)) { snapFull = true; TV.log("unfinished catalog of " + src.name + ": not saved whole (" + n + " titles so far), no other copy until the end"); }
                    else TV.log("unfinished catalog of " + src.name + " saved: " + n + " titles so far");
                });
        }
        var p = TV.stalker.load(src, progress, out, function (c) {
            if (onFirst) onFirst(c);
            snap();
            timer = setInterval(snap, (TV.SMALL ? 6 : 3) * 60000);
        }, liveOnly, prev, old);
        p.then(function () { clearInterval(timer); delete loading[src.id]; }, function () { clearInterval(timer); delete loading[src.id]; });
        return p;
    }

    /* ---------- media servers (Jellyfin, Emby, Plex: js/media.js), Stremio (js/stremio.js) and the Public Domain
       Movies (js/freefilms.js): libraries of their own, in the same catalog shape ---------- */
    function isMedia(src) { return !!src && (src.type === "jellyfin" || src.type === "plex" || src.type === "stremio" || src.type === "free"); }
    function modOf(src) { return src.type === "stremio" ? TV.stremio : src.type === "free" ? TV.freeFilms : TV.media; }
    function loadMedia(src, progress) {
        if (!modOf(src)) return Promise.reject(new Error("no media server support"));
        return modOf(src).load(src, progress, { id: src.id, v: CATALOG_V, at: Date.now(), type: src.type, live: { cats: [], chans: [] }, movies: { cats: [], items: [] }, series: { cats: [], items: [] }, failed: {} });
    }

    /* ---------- M3U ---------- */
    function attr(line, name) {
        var re = new RegExp(name + '="([^"]*)"', "i"), m = line.match(re);
        return m ? m[1] : "";
    }
    /* The title of an #EXTINF line: after the first comma that is not inside an attribute's quotes */
    function afterComma(l) {
        var q = false;
        for (var i = 8; i < l.length; i++) {
            var c = l.charCodeAt(i);
            if (c === 34) q = !q;
            else if (c === 44 && !q) return l.slice(i + 1);
        }
        return "";
    }
    function hash(s) { var h = 5381; for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }

    function parseM3U(text, src, progress) {
        return new Promise(function (resolve, reject) {
            if (!/#EXTM3U|#EXTINF/i.test(String(text).slice(0, 4096))) { reject(new Error(T("This address does not give an M3U playlist."))); return; }
            var lines = String(text).split(/\r?\n/), i = 0, n = lines.length;
            var out = { id: src.id, v: CATALOG_V, at: Date.now(), type: "m3u", live: { cats: [], chans: [] }, movies: { cats: [], items: [] }, series: { cats: [], items: [] }, epgUrl: "" };
            var head = lines[0] || "";
            out.epgUrl = attr(head, "url-tvg") || attr(head, "x-tvg-url") || "";
            if (out.epgUrl.indexOf(",") > 0) out.epgUrl = out.epgUrl.split(",")[0];
            var catIndex = { live: {}, movie: {}, series: {} }, shows = {}, num = 0, cur = null, grp = "";
            // Two channels on one address but under two names ("News 2", "Cinema 4") were one channel to the app:
            // a star on one showed the other. The first keeps the id it always had; another name gets its own.
            var liveSeen = Object.create(null);
            function liveId(url, title) {
                var first = liveSeen[url];
                if (first === undefined) { liveSeen[url] = title; return src.id + "|" + hash(url); }
                return src.id + "|" + hash(first === title ? url : url + "\n" + title);
            }
            function cat(kind, name) {
                var idx = catIndex[kind], key = name || T("Other");
                if (!idx[key]) {
                    var info = S.category(key);
                    idx[key] = { id: src.id + ":" + kind[0] + hash(key), name: info.name, raw: key, tag: info.tag, lang: info.lang, adult: info.adult, kind: kind, count: 0 };
                    out[kind === "live" ? "live" : kind === "movie" ? "movies" : "series"].cats.push(idx[key]);
                }
                return idx[key].id;
            }
            var head = {};
            function step() {
                var stop = Math.min(n, i + 6000);
                for (; i < stop; i++) {
                    var l = lines[i];
                    if (!l) continue;
                    if (l.charCodeAt(0) === 35) {                         // '#'
                        if (/^#EXTINF/i.test(l)) {
                            var title = afterComma(l);
                            cur = { title: title.trim() || attr(l, "tvg-name"), id: attr(l, "tvg-id"), logo: attr(l, "tvg-logo"), group: attr(l, "group-title"),
                                    chno: attr(l, "tvg-chno"), type: attr(l, "tvg-type"), catchup: attr(l, "catchup-days") || attr(l, "tvg-rec") || attr(l, "timeshift") || head.days,
                                    cx: attr(l, "catchup") || attr(l, "catchup-type") || head.cx, cs: attr(l, "catchup-source") || head.cs, sh: attr(l, "tvg-shift") || head.sh };
                            grp = "";
                        } else if (/^#EXTGRP:/i.test(l)) grp = l.slice(8).trim();
                        // the playlist's own line: a replay for every channel ("catchup", "catchup-source", "catchup-days")
                        else if (/^#EXTM3U/i.test(l)) head = { cx: attr(l, "catchup") || attr(l, "catchup-type"), cs: attr(l, "catchup-source"), days: attr(l, "catchup-days") || attr(l, "tvg-rec") || attr(l, "timeshift"), sh: attr(l, "tvg-shift") };
                        continue;
                    }
                    if (!cur) continue;
                    var url = l.trim(), group = cur.group || grp, gk = S.category(group).kind;
                    var file = /\.(mp4|mkv|avi|mov|wmv|m4v|webm)(\?|$)/i.test(url);
                    var kind = /\/movie\//i.test(url) || cur.type === "movie" ? "movie"
                             : /\/series\//i.test(url) || cur.type === "series" ? "series"
                             : file ? (gk === "series" ? "series" : "movie") : "live";
                    if (kind === "series" && !S.episode(cur.title)) kind = "movie";
                    if (S.isSeparator(cur.title)) { cur = null; continue; }
                    if (kind === "live") {
                        var info = S.channel(cur.title);
                        num++;
                        out.live.chans.push({ id: liveId(url, cur.title), src: src.id, url: url, num: parseInt(cur.chno, 10) || num, name: info.name, raw: cur.title, q: info.quality,
                                              key: info.key, logo: cur.logo, cat: cat("live", group), epg: cur.id || "", arch: parseInt(cur.catchup, 10) || (cur.cx && cur.cx !== "none" ? 7 : 0),
                                              cx: cur.cx || undefined, cs: cur.cs || undefined, tsh: shiftHours(cur.sh) });
                    } else if (kind === "movie") {
                        var t = S.title(cur.title);
                        out.movies.items.push({ id: src.id + "|" + hash(url), src: src.id, kind: "movie", url: url, name: cur.title, title: t.title, year: t.year,
                                                poster: cur.logo, cat: cat("movie", group), rating: 0, added: out.movies.items.length });
                    } else {
                        var ep = S.episode(cur.title), cid = cat("series", group), sk = cid + "|" + S.fold(ep.show);
                        var show = shows[sk];
                        if (!show) {
                            var tt = S.title(ep.show);
                            show = shows[sk] = { id: src.id + "|" + hash(sk), src: src.id, kind: "series", name: ep.show, title: tt.title, year: tt.year, poster: cur.logo, cat: cid, rating: 0, added: out.series.items.length, eps: [] };
                            out.series.items.push(show);
                        }
                        show.eps.push({ id: src.id + "|" + hash(url), season: ep.season, episode: ep.episode, name: cur.title, url: url, image: cur.logo });
                    }
                    cur = null;
                }
                if (i < n) { progress(T("Reading the playlist… {p} %", { p: Math.round(i * 100 / n) })); setTimeout(step, 0); return; }
                lines = null;
                resolve(out);
            }
            step();
        });
    }

    function loadM3U(src, progress) {
        progress(T("Downloading {name}…", { name: src.name }));
        var tried = {};
        function get() {
            return TV.fetchText(baseOf(src), { provider: true, timeout: 180000 }).then(null, function (e) {
                if (!nextServer(src, tried)) { if (src.backups && src.backups.length) useServer(src, servers(src)[0]); throw e; }
                TV.toast(T("{name}: its server doesn't answer, a backup server is tried", { name: src.name }), true);
                return get();
            });
        }
        return get().then(function (text) { return parseM3U(text, src, progress); });
    }

    /* ---------- the merged catalog ---------- */
    var cats = {};               // source id -> catalog
    var merged = null;
    /* (2.1.2) which catalog the lists are made from: a list asked before the catalog changed (a playlist added, refreshed)
       and found after it is thrown away and made again. Top 100, the genres and the trends of the series stayed empty
       after a playlist was added (an iPhone, the Android phone emulator): made from the index of before, then kept */
    var listGen = 0;
    var listeners = [];
    function onChange(fn) { listeners.push(fn); }
    var listGen = 0;                 // bumped when the catalog or what is hidden changes: the kept lists (newest) are made again
    function fire(what) { if (!what || what === "catalog" || what === "hidden") listGen++; if (TV.mark) TV.mark("data:" + (what || "catalog")); listeners.forEach(function (fn) { try { fn(what || "catalog"); } catch (e) { TV.log("listener: " + e.message); } }); }

    /* (2.1.3) What the movies and series of the lists were made from: each playlist's own lists (the very objects), and
       what changes their categories (the sorting, the names, your order). The same as last time (a refresh of the channels
       only, a playlist that brought the same titles, the steps of the start): the merged movies and series, the index of
       titles, Top 100, the genres and the trends stay. Made again, the index of 400,000 titles took up to 45 s on a small
       Android TV, the old one still in memory (crash reports #119, #123, #114), and the TV closed APL TV. */
    var vodWas = null, vodGen = 0;
    function vodOf(list, many, tidyNames, tidyCats) {
        var ord = TV.pref("catOrder") || {}, refs = [];
        var key = [many, tidyNames, tidyCats, JSON.stringify(ord.movies || null), JSON.stringify(ord.series || null)];
        list.forEach(function (src) {
            var c = cats[src.id];
            if (!c || src.off) return;
            refs.push(c.movies, c.series);
            key.push(src.id + "|" + src.type + "|" + (many ? src.name : ""));
        });
        return { key: key.join("\n"), refs: refs };
    }
    function sameVod(a, b) {
        if (!a || !b || a.key !== b.key || a.refs.length !== b.refs.length) return false;
        for (var i = 0; i < a.refs.length; i++) if (!a.refs[i] || a.refs[i] !== b.refs[i]) return false;
        return true;
    }
    function rebuild() {
        var list = sources(), many = list.length > 1;
        // Settings > Sort the Categories / Tidy the Names (asked at the first start): off = your playlist as it is
        var tidyNames = TV.pref("tidyNames") !== false, tidyCats = TV.pref("tidyCats") !== false;
        var vod = vodOf(list, many, tidyNames, tidyCats), keep = !!merged && sameVod(vod, vodWas), kinds = keep ? ["live"] : ["live", "movies", "series"];
        var m = { live: { cats: [], chans: [], byId: {}, byCat: {} }, movies: keep ? merged.movies : { cats: [], items: [], byId: {}, byCat: {} }, series: keep ? merged.series : { cats: [], items: [], byId: {}, byCat: {} }, epg: [] };
        var myNames = TV.pref("chanNames") || {}, myLogos = TV.pref("chanLogos") || {};
        list.forEach(function (src) {
            var c = cats[src.id];
            if (!c || src.off || !forProfile(src)) return;                 // a playlist turned off: its catalog is kept, not shown (#36); (2.4) another profile's
            // the Public Domain Movies are shown like a playlist's: in Movies, with the other categories
            var media = isMedia(src) && src.type !== "free";
            kinds.forEach(function (k) {
                var part = c[k], counts = {};
                (k === "live" ? part.chans : part.items).forEach(function (x) { counts[x.cat] = (counts[x.cat] || 0) + 1; });
                part.cats.forEach(function (ct) {
                    /* A media server's libraries are yours: their own group, named after the server, and their names as
                       they are. Hiding a country or Other Categories of an IPTV playlist left a Jellyfin tab empty (#21). */
                    if (media) { ct.media = src.id; ct.name = ct.raw || ct.name; ct.tag = ""; ct.lang = ""; ct.adult = false; ct.group = "srv:" + src.id; }
                    else if (ct.raw) { var info = S.category(ct.raw); ct.name = info.name; ct.tag = info.tag; ct.lang = info.lang; ct.adult = info.adult; ct.group = info.group; }
                    ct.ctag = ct.tag;                                  // the country, for the guides, whatever is shown
                    if (!tidyNames && ct.raw) { ct.name = ct.raw; ct.tag = ""; }
                    ct.count = counts[ct.id] || 0;
                    ct.srcName = many ? src.name : "";
                    if (ct.count) m[k].cats.push(ct);
                });
                (k === "live" ? part.chans : part.items).forEach(function (x) {
                    if (k === "live") {
                        if (x.cname === undefined) x.cname = x.name;               // cname: the clean name, for the guide (never yours)
                        x.name = tidyNames ? x.cname : (x.raw || x.cname);
                        // your name for it (Edit on Your Phone, or its menu): shown everywhere, the provider's kept in orig
                        if (myNames[x.id]) { x.orig = x.name; x.name = myNames[x.id]; } else if (x.orig) delete x.orig;
                        // (Reddit) your logo for it (its menu, Change Logo): the provider's kept in ologo
                        if (myLogos[x.id]) { if (x.ologo === undefined) x.ologo = x.logo || ""; x.logo = myLogos[x.id]; }
                        else if (x.ologo !== undefined) { x.logo = x.ologo; delete x.ologo; }
                    }
                    (k === "live" ? m.live.chans : m[k].items).push(x);
                    m[k].byId[x.id] = x;
                    (m[k].byCat[x.cat] = m[k].byCat[x.cat] || []).push(x);
                });
            });
            var epg = src.epg || c.epgUrl || (src.type === "xtream" ? baseOf(src) + "/xmltv.php?username=" + encodeURIComponent(src.user) + "&password=" + encodeURIComponent(src.pass) : "");
            if (epg) m.epg.push({ src: src.id, url: epg, xtream: src.type === "xtream" });
        });
        if (tidyCats) kinds.forEach(function (k) { m[k].cats = S.sortCategories(m[k].cats); });
        // your own order (set on the phone): the categories you placed first, the others after as they were
        var ord = TV.pref("catOrder") || {};
        kinds.forEach(function (k) {
            var o = ord[k];
            if (!o || !o.length) return;
            var pos = {};
            o.forEach(function (key, i) { if (!(key in pos)) pos[key] = i; });
            m[k].cats = m[k].cats.map(function (c, i) { var p = pos[catKey(c)]; return [p === undefined ? 1e9 + i : p, i, c]; })
                .sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; }).map(function (r) { return r[2]; });
        });
        merged = m;
        vodWas = vod;
        applyOff();
        groupCache = {};
        listGen++;
        if (keep) TV.log("catalog: " + m.live.chans.length + " channels again; the " + m.movies.items.length + " movies and " + m.series.items.length + " series as they were (their index and lists kept)");
        else {
            idxCache = {}; topLists = {}; genreLists = {}; trendLists = {}; oldMovies = null; refIndex = null;
            vodGen++; idxWaiting = {}; topLoading = {}; trendLoading = {}; genreLoading = {};
            verIndex = null; TV.uncalm(verWarm); verWarm = TV.calm(function () { warmVersions(m); }, 4000);
        }
        fire("catalog");
        clearTimeout(namesT); namesT = setTimeout(keepAllNames, 8000);        // (2.3)
    }
    var namesT = 0;
    /* (2.0.3) Each title's id made the very text byId keeps as its key: the screen kept two copies of every id (300,000
       titles: about 15 MB). Once the screen is calm, in slices. */
    function shareIds(m) {
        var parts = ["movies", "series"].map(function (k) { return m[k].byId; }), p = 0, keys = null, i = 0;
        (function part() {
            if (!merged || merged.movies !== m.movies) return;          // (2.1.3) the same movies and series: goes on
            var t0 = Date.now();
            while (p < parts.length) {
                if (!keys) { keys = Object.keys(parts[p]); i = 0; }
                for (; i < keys.length; i++) {
                    if ((i & 1023) === 1023 && Date.now() - t0 > 12) { setTimeout(part, 0); return; }
                    var x = parts[p][keys[i]]; if (x) x.id = keys[i];
                }
                keys = null; p++;
            }
        })();
    }

    var retryTimers = {};
    var behind = {};             // source id -> the end of a Stalker portal's titles still coming in the background
    function stillThere(id) { return sources().some(function (s) { return s.id === id; }); }
    /* (2.4) Reddit: a playlist being read again is said on screen (app.js: a wheel by the clock; Sports' Where to Watch).
       Counted here, told to onBusy's listeners (not through onChange: Sports would look for its channels again) */
    var busyN = 0, busyFns = [];
    function busyNow(d) { busyN = Math.max(0, busyN + d); busyFns.forEach(function (fn) { try { fn(busyN > 0); } catch (e) {} }); }
    /* early: for a screen that waits (adding a playlist, Refresh, the first start). A Stalker portal gives its
       titles 14 at a time and a big one took minutes (#19): the screen can be used once the channels and the
       newest titles of every category are in, and the rest arrives in the background. */
    function loadSource(src, progress, early, liveOnly) {
        if (behind[src.id]) return behind[src.id];
        busyNow(1);
        var p;
        try { p = loadSource0(src, progress, early, liveOnly); } catch (e) { busyNow(-1); throw e; }
        p.then(function () { busyNow(-1); }, function () { busyNow(-1); });
        return p;
    }
    function loadSource0(src, progress, early, liveOnly) {
        if (behind[src.id]) return behind[src.id];
        if (src.type === "stalker" && !liveOnly && newOnly(src)) return loadFull(src, progress, false, true);
        if (!early || src.type !== "stalker") return loadFull(src, progress, liveOnly);
        return new Promise(function (resolve, reject) {
            var first = false, done = null;
            var full = loadStalker(src, function (m) { if (!first) progress(m); }, function (c) {
                try {
                    var prev = cats[src.id], part = {};
                    Object.keys(c).forEach(function (k) { if (k !== "failed") part[k] = c[k]; });
                    ["movies", "series"].forEach(function (k) {
                        var had = prev && prev[k] && prev[k].items && prev[k].items.length || 0;
                        // a refresh: the whole list from before stays until the new one is all here
                        part[k] = had > c[k].items.length ? prev[k] : { cats: c[k].cats.slice(), items: c[k].items.slice() };
                    });
                    // not saved: closed before the end, the next start loads it again
                    cats[src.id] = part;
                    updateSource(src.id, { error: "", at: part.at, counts: { live: part.live.chans.length, movies: part.movies.items.length, series: part.series.items.length }, account: part.account || null });
                } catch (e) { TV.log("first part of " + src.name + ": " + e.message); return; }
                first = true;
                behind[src.id] = done;
                resolve(part);
            });
            done = full.then(function (c) {
                if (!first) return took(src, c);
                if (!stillThere(src.id)) return null;
                return took(src, c).then(function (c2) {
                    rebuild();
                    TV.toast(T("“{name}”: all its movies and series are here ({movies} movies, {series} series)", { name: src.name, movies: c2.movies.items.length, series: c2.series.items.length }), true);
                    return c2;
                });
            }, function (e) {
                if (!first) { if (TV.whyFailed) TV.whyFailed(e, src); updateSource(src.id, { error: e.message }); throw e; }      // (2.3) said clearly (js/whyfailed.js)
                TV.log("background " + src.name + ": " + e.message);
                return cats[src.id] || null;
            });
            done.then(function (c) { delete behind[src.id]; if (!first) resolve(c); }, function (e) { delete behind[src.id]; reject(e); });
        });
    }
    /* (2.1.1, #84) A big Stalker portal whose movies and series all came before: Refresh Now and the refreshes bring its
       new titles only (js/stalker.js newPages), in a few hundred pages instead of thousands, the ones from before kept.
       Read in full again only when unfinished or of an older shape. */
    function newOnly(src) {
        var c = cats[src.id];
        return hasVod(c) && !c.unfinished && (c.v || 1) >= CATALOG_V && count(c) >= 20000;
    }
    function loadFull(src, progress, liveOnly, upd) {
        return (src.type === "xtream" ? loadXtream(src, progress, liveOnly) : src.type === "stalker" ? loadStalker(src, progress, null, liveOnly && hasVod(cats[src.id]), upd ? cats[src.id] : null, cats[src.id]) : isMedia(src) ? loadMedia(src, progress) : loadM3U(src, progress)).then(function (c) { return took(src, c); }, function (e) {
            if (TV.whyFailed) TV.whyFailed(e, src);          // (2.3) what is wrong and what to do (js/whyfailed.js)
            updateSource(src.id, { error: e.message });
            throw e;
        });
    }
    /* A catalog that came: kept, counted and saved */
    function took(src, c) {
        /* The movies or the series did not come (the provider too slow, an error): the ones from before stay,
           instead of an empty Movies tab until the next refresh, and APL TV asks again in 10 minutes. */
        var prev = cats[src.id], failed = c.failed || {}, missed = [];
        delete c.failed;
        var vodKept = !!(c.keptVod && prev);
        if (vodKept) { c.movies = prev.movies; c.series = prev.series; }      // a refresh of the channels only (liveOnly)
        delete c.keptVod;
        delete c.newOnly;
        ["movies", "series"].forEach(function (k) {
            var had = prev && prev[k] && prev[k].items && prev[k].items.length || 0;
            if (failed[k] || (had >= 50 && !c[k].items.length && src.type !== "stremio")) {
                missed.push(k);
                if (had) { c[k] = prev[k]; TV.log(k + " of " + src.name + " not received (" + (failed[k] || "empty") + "): the " + had + " from before stay"); }
                // nothing from before either: saved as unfinished, so the next start asks again instead of keeping an
                // empty Movies tab for 6 hours (#30: an empty list was saved and showed until a Refresh by hand)
                else c.unfinished = true;
            }
        });
        if (missed.length) {
            if (!retryTimers[src.id]) retryTimers[src.id] = setTimeout(function () { whenQuiet(function () { delete retryTimers[src.id]; refresh([src]); }); }, 10 * 60000);
            if (missed.indexOf("movies") >= 0 && !c.movies.items.length) TV.toast(T("{name}: the movies did not arrive ({error}). APL TV tries again in 10 minutes.", { name: src.name, error: failed.movies || T("no list") }), true);
            if (missed.indexOf("series") >= 0 && !c.series.items.length) TV.toast(T("{name}: the series did not arrive ({error}). APL TV tries again in 10 minutes.", { name: src.name, error: failed.series || T("no list") }), true);
        }
        /* (2.1.3) the very same movies or series as before (a refresh that brought nothing new): the ones from before
           stay, and with them the index of titles, the lists made from it and their saved copy (js/data.js rebuild) */
        var ask = vodKept || !prev ? [] : ["movies", "series"].filter(function (k) { return missed.indexOf(k) < 0 && prev[k] && c[k] && c[k] !== prev[k]; }), same = {};
        return sequence(ask, function (k) { return sameItems(prev[k], c[k], k).then(function (yes) { if (yes) { c[k] = prev[k]; same[k] = true; } }); }).then(function () {
            var kept = vodKept || (same.movies || same.series ? { movies: !!same.movies, series: !!same.series } : false);
            if (kept && kept !== true) TV.log(src.name + ": " + [same.movies ? "the same " + c.movies.items.length + " movies" : "", same.series ? "the same " + c.series.items.length + " series" : ""].filter(Boolean).join(" and ") + " as before: kept as they were");
            cats[src.id] = c;
            updateSource(src.id, { error: "", at: c.at, counts: { live: c.live.chans.length, movies: c.movies.items.length, series: c.series.items.length }, account: c.account || null });
            return saveCatalog(c, kept).then(function () { return c; });
        });
    }
    /* (2.1.3) Two lists of movies (or series) with the same titles, in the same order, with the same details (the fields
       a catalog is saved with), and the same categories. A slice at a time: 400,000 titles held a slow TV for seconds */
    function sameItems(a, b, kind) {
        var A = a && a.items, B = b && b.items, F = FIELDS[kind];
        if (!A || !B || !a.cats || !b.cats || !F || !A.length || A.length !== B.length || a.cats.length !== b.cats.length) return Promise.resolve(false);
        for (var j = 0; j < a.cats.length; j++) {
            var ca = a.cats[j], cb = b.cats[j];
            if (!ca || !cb || ca.id !== cb.id || (ca.raw != null ? ca.raw : ca.name) !== (cb.raw != null ? cb.raw : cb.name)) return Promise.resolve(false);
        }
        function val(v) { return v === undefined || v === null || v === "" ? null : v; }
        return new Promise(function (done) {
            var i = 0;
            (function part() {
                var t0 = Date.now();
                for (; i < A.length; i++) {
                    if ((i & 1023) === 1023 && Date.now() - t0 > 12) { setTimeout(part, 0); return; }
                    var x = A[i], y = B[i];
                    if (x === y) continue;
                    if (!x || !y) { done(false); return; }
                    for (var f = 0; f < F.length; f++) {
                        var p = val(x[F[f]]), q = val(y[F[f]]);
                        if (p !== q && !(typeof p === "object" && typeof q === "object" && p && q && JSON.stringify(p) === JSON.stringify(q))) { done(false); return; }
                    }
                }
                done(true);
            })();
        });
    }

    /* Saved in parts (channels, movies, series) and packed: rows of values instead of objects that repeat
       every field name, the source and the category written once. The screen gives the app 80 MB in all:
       a big Xtream account (27,000 channels, 100,000 movies) fits only this way. */
    var FIELDS = {
        live: ["id", "sid", "url", "num", "name", "raw", "q", "key", "logo", "cat", "epg", "arch", "cx", "cs", "tsh"],
        // srvDone (watched on your Jellyfin or Emby server) last: the other sources' rows end before it, no bigger
        movies: ["id", "sid", "url", "name", "title", "year", "poster", "cat", "rating", "added", "ext", "srvDone", "tmdb"],
        series: ["id", "seriesId", "name", "title", "year", "poster", "cat", "rating", "added", "backdrop", "eps"]
    };
    var PICS = { logo: 1, poster: 1, backdrop: 1 };
    // (2.3) an M3U's tvg-shift ("+1", "-2", "1.5"): the hours its guide is off, -12 to +12; nothing when 0
    function shiftHours(v) { var h = parseFloat(v); return h && h >= -12 && h <= 12 ? h : undefined; }
    function pack(part, kind, srcId) {
        var list = kind === "live" ? part.chans : part.items, idx = {}, F = FIELDS[kind], cut = srcId.length + 1, dirs = [], dirIdx = {};
        part.cats.forEach(function (c, i) { idx[c.id] = i; });
        function pic(v) {
            if (!v) return null;
            var k = v.lastIndexOf("/") + 1, d = v.slice(0, k);
            if (dirIdx[d] === undefined) { dirIdx[d] = dirs.length; dirs.push(d); }
            return dirIdx[d] + "|" + v.slice(k);
        }
        var rows = list.map(function (x) {
            var r = [];
            for (var i = 0; i < F.length; i++) {
                var f = F[i], v = x[f];
                r.push(f === "id" ? String(v).slice(cut) : f === "cat" ? idx[v] : PICS[f] ? pic(v) : (v === undefined || v === "" ? null : v));
            }
            while (r.length && r[r.length - 1] === null) r.pop();
            return r;
        });
        return { packed: 2, cats: part.cats, dirs: dirs, rows: rows };
    }
    function unrow(p, kind, srcId) {
        var F = FIELDS[kind], cats = p.cats, dirs = p.dirs || [], k = kind === "movies" ? "movie" : kind === "series" ? "series" : null, exts = {};
        return function (r) {
            var o = { src: srcId };
            if (k) o.kind = k;
            for (var i = 0; i < r.length; i++) {
                var v = r[i];
                if (v === null || v === undefined) continue;
                var f = F[i];
                // (2.0.3) joined: one flat address, not the folder, a piece of the saved row and the row's own text
                if (PICS[f] && p.packed === 2) { var bar = v.indexOf("|"); v = [dirs[+v.slice(0, bar)], v.slice(bar + 1)].join(""); }
                // (2.0.3) "mkv" once for all the movies, not 130,000 times
                o[f] = f === "id" ? srcId + "|" + v : f === "cat" ? (cats[v] && cats[v].id) : f === "ext" ? (exts[v] || (exts[v] = v)) : v;
            }
            return o;
        };
    }
    function unpack(p, kind, srcId) {
        if (!p || !p.packed) return p;
        var list = p.rows.map(unrow(p, kind, srcId));
        return kind === "live" ? { cats: p.cats, chans: list } : { cats: p.cats, items: list };
    }
    /* (2.0.3) The same in slices of about 15 ms, each saved row let go once read: 300,000 movies and series read back at
       start held the screen for seconds, with both copies in memory */
    function unpackLater(p, kind, srcId) {
        if (!p || !p.packed) return Promise.resolve(p);
        var rows = p.rows, fn = unrow(p, kind, srcId), list = new Array(rows.length), i = 0;
        return new Promise(function (done) {
            (function part() {
                var t0 = Date.now();
                for (; i < rows.length; i++) {
                    if ((i & 511) === 511 && Date.now() - t0 > 15) break;
                    list[i] = fn(rows[i]); rows[i] = null;
                }
                if (i < rows.length) { setTimeout(part, 0); return; }
                p.rows = null;
                done(kind === "live" ? { cats: p.cats, chans: list } : { cats: p.cats, items: list });
            })();
        });
    }
    /* One save at a time per source: an unfinished copy still being written can't land after the finished one */
    var saving = {};
    function saveCatalog(c, vodKept) {
        var id = c.id, p = (saving[id] || Promise.resolve()).then(function () { return saveNow(c, vodKept); }, function () { return saveNow(c, vodKept); });
        saving[id] = p;
        p.then(function () { if (saving[id] === p) delete saving[id]; }, function () { if (saving[id] === p) delete saving[id]; });
        return p;
    }
    function saveNow(c, vodKept) {
        var id = c.id, saved = { movies: false, series: false };
        /* the movies and series did not change (a refresh of the channels only): their saved copies stay as they are.
           (2.1.3) vodKept: true (both), or { movies, series } (the very same ones came again: js/data.js took) */
        var keep = vodKept === true ? { movies: true, series: true } : vodKept || {};
        if (keep.movies && keep.series) { saved = { movies: true, series: true }; return saveHead(); }
        function part(k, key) {
            if (keep[k]) { saved[k] = true; return Promise.resolve(); }
            return TV.idb.set(key, pack(c[k], k, id)).then(function (r) {
                saved[k] = r !== false;
                if (!saved[k]) TV.idb.del(key);
            });
        }
        // Room first: the previous copy goes before the new one is written
        return Promise.all([keep.movies ? null : TV.idb.del("catm:" + id), keep.series ? null : TV.idb.del("cats:" + id)]).then(function () {
            return part("movies", "catm:" + id);
        }).then(function () { return part("series", "cats:" + id); }).then(saveHead);
        function saveHead() {
            var head = { id: id, v: c.v || 1, at: c.at, type: c.type, account: c.account || null, epgUrl: c.epgUrl || "", live: pack(c.live, "live", id), parts: 3, saved: saved };
            if (c.unfinished) head.unfinished = true;
            if (c.addonCats) head.addonCats = true;          // (2.2, #106) a Stremio source's catalogs: read back at the next start
            return TV.idb.set("cat:" + id, head).then(function (r) {
                TV.log("catalog saved: channels " + (r !== false) + ", movies " + saved.movies + ", series " + saved.series + (keep.movies && keep.series ? " (as they were)" : keep.movies ? " (the movies as they were)" : keep.series ? " (the series as they were)" : "") + (c.unfinished ? ", unfinished" : ""));
                return { live: r !== false, movies: saved.movies, series: saved.series };      // (2.1.3) what was saved (snap)
            });
        }
    }
    /* (2.1, #84) A saved catalog is read in two steps: its head and its channels (a moment), then its movies and series.
       A big Stalker portal's 155,000 movies and 41,000 series took more than 20 s to read on an LG UR7500: boot.js took
       the update for a broken one and went back to the version installed, and installed by hand it sat on the APL TV
       screen for minutes. The screen now comes once they are read, or after 6 s at the latest, and they follow. */
    function readHead(id) {
        return TV.idb.get("cat:" + id).then(function (c) {
            if (!c || !c.live) return null;
            if (!c.parts) return c;                         // an older shape: all in one
            c.live = unpack(c.live, "live", id);
            c.movies = null; c.series = null; c.vodSaved = true;
            return c;
        });
    }
    // (the movies, then the series: never both saved copies in memory at once, 2.0.3)
    function readVod(id, c) {
        return TV.idb.get("catm:" + id).then(function (m) { return m ? unpackLater(m, "movies", id) : null; }).then(function (movies) {
            c.movies = movies;
            return TV.idb.get("cats:" + id);
        }).then(function (s) { return s ? unpackLater(s, "series", id) : null; }).then(function (series) {
            c.series = series;
            delete c.vodSaved;
            // a refresh of its channels came in the meantime (it kept the empty lists of the moment): these go with it
            var now = cats[id];
            if (now && now !== c && !hasVod(now) && (movies || series)) { now.movies = movies || now.movies; now.series = series || now.series; }
            return c;
        });
    }
    function emptyVod(c) { c.movies = c.movies || { cats: [], items: [] }; c.series = c.series || { cats: [], items: [] }; }

    /* At start-up: what is saved shows at once, sources older than 6 hours are refreshed after */
    function readNote(t0) {
        var n = 0, mem = global.performance && global.performance.memory;
        Object.keys(cats).forEach(function (k) { var c = cats[k]; n += (c.live && c.live.chans.length || 0) + (c.movies && c.movies.items && c.movies.items.length || 0) + (c.series && c.series.items && c.series.items.length || 0); });
        return " (" + n + " titles in " + (Date.now() - t0) + " ms since start" + (TV.SMALL ? ", little memory" : "") + (mem ? ", heap " + Math.round(mem.usedJSHeapSize / 1048576) + " MB" : "") + ")";
    }
    function start(progress) {
        var list = sources().filter(function (s) { return forProfile(s); }), reads = [], gaps = {}, t00 = Date.now();      // (2.4) this profile's
        return (TV.epg && TV.epg.prune ? TV.epg.prune() : Promise.resolve()).then(function () { return Promise.all(list.map(function (s) {
            return readHead(s.id).then(function (c) {
                if (!c) return;
                // a Stremio catalog saved by an earlier version of APL TV is left out; (2.2, #106) the addons' catalogs are kept
                if (s.type === "stremio" && !c.addonCats) { c.movies = { cats: [], items: [] }; c.series = { cats: [], items: [] }; delete c.vodSaved; }
                else if (c.vodSaved) reads.push({ s: s, c: c });
                cats[s.id] = c;
            });
        })); }).then(function () {
            // a playlist turned off keeps its saved catalog, read here, but is never loaded nor refreshed (#36)
            var missing = list.filter(function (s) { return !s.off && !cats[s.id]; });
            var vod = sequence(reads, function (r) {
                return readVod(r.s.id, r.c).then(function (c) {
                    if (!c.movies || !c.series) gaps[r.s.id] = 1;
                }, function (e) { gaps[r.s.id] = 1; TV.log("saved movies and series of " + r.s.name + ": " + e.message); });
            });
            var inTime = false;
            function gotVod() {
                // the ones whose movies or series were not saved (or not read): loaded again in the background
                var partial = list.filter(function (s) { return !s.off && cats[s.id] && (gaps[s.id] || !cats[s.id].movies || !cats[s.id].series); });
                list.forEach(function (s) { if (cats[s.id]) emptyVod(cats[s.id]); });
                /* (2.2.1) not right after APL TV stopped within minutes of its start: with the TV's storage full (nothing
                   saved), every start loaded all of it again and closed again 1 to 5 min later (crash report #181: 7
                   playlists, 580,000 titles, 10 stops in 1 h 30). Their channels now, the rest at the next start. */
                var bb = TV.blackbox && TV.blackbox.prev, quick = !!(bb && bb.v === 1 && bb.shown && !bb.end && bb.at && bb.started && bb.at - bb.started < 5 * 60000);
                if (partial.length && quick) { TV.log("movies and series: not loaded again (" + partial.length + "): APL TV stopped soon after its last start"); partial = []; }
                if (partial.length) setTimeout(function () {
                    TV.log("movies and series: loading again in the background (" + partial.length + ")");
                    sequence(partial, function (s) { return loadSource(s, function () {}).catch(function (e) { TV.log("background " + s.name + ": " + e.message); }); }).then(rebuild);
                }, 4000);
            }
            return Promise.race([vod.then(function () { inTime = true; }), new Promise(function (ok) { setTimeout(ok, 6000); })]).then(function () {
                if (inTime) { gotVod(); if (reads.length) TV.log("saved catalog read" + readNote(t00)); }
                else {
                    TV.log("movies and series: still reading their saved copies (" + reads.length + "), the screen first");
                    list.forEach(function (s) { if (cats[s.id]) emptyVod(cats[s.id]); });
                    vod.then(function () { TV.log("movies and series: saved copies read" + readNote(t00)); gotVod(); rebuild(); });
                }
                rebuild();
                if (!missing.length) return;
                return sequence(missing, function (s) { return loadSource(s, progress, true).catch(function (e) { TV.log("load " + s.name + ": " + e.message); TV.toast(s.name + " : " + e.message, true); }); })
                    .then(rebuild);
            }).then(function () {
                // and the ones saved unfinished (closed while a big portal was loading, or its movies did not come),
                // once their saved movies and series are in
                (inTime ? Promise.resolve() : vod).then(function () {
                    var old = list.filter(function (s) { return !s.off && cats[s.id] && (cats[s.id].unfinished || Date.now() - (cats[s.id].at || 0) > MAX_AGE || (cats[s.id].v || 1) < CATALOG_V); });
                    if (!old.length) return;
                    var heavy = old.some(function (s) { return medium(cats[s.id]); }), mark = TV.load("bigRefresh", null);
                    if (mark && Date.now() - mark.at < DAY) TV.log("the last full refresh of a big playlist closed APL TV: its channels only today");
                    whenQuiet(function () { refresh(old, function () {}, function (s) { return s.type === "stalker" ? !stalkerFull(s) : TV.SMALL || (big(cats[s.id]) && !fullDue(s)); }); }, heavy);
                });
            });
        });
    }
    /* Refreshing a big account is seconds of heavy work for the TV (reading and saving 200,000 titles: up
       to 12 s on the LG G5, the first channel then took 12 s to show). It waits for a quiet moment: the
       remote unused for 45 s (counted from the start too) and no channel starting, so zapping and moving
       around stay quick. After 20 minutes it goes ahead anyway. */
    var bootAt = Date.now(), DAY = 24 * 3600 * 1000;
    /* A big account (crash reports from Samsung TVs: 40,000 channels and 185,000 movies, or 10,000 and 66,000): its
       automatic refresh read every movie and series again while the ones from before were still in memory, a minute
       or two after the start, with a channel playing and the public guides loading, and the TV closed APL TV. Closed
       before the save, the catalog stayed old and the next start did the same: 8 closings in an hour on one TV.
       Now its refresh brings its channels, its movies and series once a day only, never while a video plays nor with
       the public guides loading; and after a full refresh that closed APL TV, its channels only for a day. */
    function hasVod(c) { return !!(c && c.movies && c.series && (c.movies.items.length || c.series.items.length)); }
    /* (2.1, #84) A Stalker portal gives its movies and series 14 at a time: thousands of pages for a big one (30 to 60
       minutes on an LG TV, and APL TV closed in the middle, then started over at the next start). Its automatic refresh
       brings its channels only; its movies and series are read again by Refresh Now (Settings, the playlist), or when
       they never all came (unfinished), or for a catalog of an older shape. Not after one that closed APL TV today. */
    function stalkerFull(s) {
        var c = cats[s.id], mark = TV.load("bigRefresh", null);
        if (!hasVod(c)) return true;
        if (mark && mark.id === s.id && Date.now() - mark.at < DAY) return false;
        return !!c.unfinished || (c.v || 1) < CATALOG_V;
    }
    function big(c) { return !!c && ((c.live && c.live.chans.length || 0) > 20000 || ((c.movies && c.movies.items.length || 0) + (c.series && c.series.items.length || 0)) > 80000); }
    function fullDue(s) {
        var c = cats[s.id], mark = TV.load("bigRefresh", null);
        if (mark && mark.id === s.id && Date.now() - mark.at < DAY) return false;
        return !c || !!c.unfinished || Date.now() - (c.at || 0) > DAY || (c.v || 1) < CATALOG_V;
    }
    function whenQuiet(fn, heavy) {
        var since = Date.now();
        (function check() {
            var still = Date.now() - Math.max(TV.keyAt || 0, bootAt) > 45000 && !(TV.player && TV.player.isBuffering());
            /* A device with little memory, or a big account: never while a video plays, nor in the background (the
               refresh on top of a channel was what Android stopped the page for, on a Fire TV Stick), nor while the
               public guides load, and not after 20 minutes either */
            if ((TV.SMALL || heavy) && (document.hidden || (heavy && TV.epg && TV.epg.busy && TV.epg.busy()))) { setTimeout(check, 5000); return; }
            // nor under the screen saver, which loads big pictures (two reports closed with both at once)
            if (heavy && TV.saver && TV.saver.isShown && TV.saver.isShown()) { setTimeout(check, 5000); return; }
            /* Any TV: never while a video plays, even after 20 minutes (the crash reports: Samsung TVs closed APL TV
               with a refresh started on top of a movie or a channel, on accounts of every size) */
            if (TV.player && TV.player.current && TV.player.current()) { setTimeout(check, 5000); return; }
            if (still || Date.now() - since > 20 * 60000) { TV.log("catalog refresh: starting (" + Math.round((Date.now() - bootAt) / 1000) + " s after start)"); fn(); }
            else setTimeout(check, 5000);
        })();
    }
    /* A list that weighs (crash reports of 29/11: Samsung TVs still closed at "catalog refresh: starting", in 1.4.16 and
       1.4.17, often right after thousands of public guide channels had loaded): its refresh starts with less in memory.
       The public guides and the search forms go first (made again afterwards and when Search opens). */
    function medium(c) { return !!c && ((c.live && c.live.chans.length || 0) > 8000 || ((c.movies && c.movies.items.length || 0) + (c.series && c.series.items.length || 0)) > 40000); }
    function refresh(list, progress, liveOnly) {
        list = (list || sources().filter(function (s) { return forProfile(s); })).filter(function (s) { return !s.off; });
        var light = false;
        return sequence(list, function (s) {
            var only = typeof liveOnly === "function" ? liveOnly(s) : liveOnly, watch = !only && big(cats[s.id]);
            if (watch) TV.save("bigRefresh", { id: s.id, at: Date.now() });       // still there at the next start: it closed APL TV
            if (medium(cats[s.id])) {
                unfold();                           // ~15 MB less at the refresh's peak; made again when Search opens
                if (!light && TV.epg && TV.epg.lighten) { light = true; TV.epg.lighten(); }
            }
            return loadSource(s, progress || function () {}, false, only).then(function () { if (watch) TV.drop("bigRefresh"); }, function (e) { if (watch) TV.drop("bigRefresh"); TV.log("refresh " + s.name + ": " + e.message); });
        }).then(function () {
            rebuild();
            if (light && TV.epg && TV.epg.reExtra) setTimeout(TV.epg.reExtra, 20000);    // the public guides back, once it has settled
        });
    }
    function sequence(items, fn) {
        return items.reduce(function (p, it) { return p.then(function () { return fn(it); }); }, Promise.resolve());
    }

    /* ---------- channels: variants of one channel together ---------- */
    var groupCache = {};
    function channelsIn(catId) {
        if (groupCache[catId]) return groupCache[catId];
        var src;
        if (catId === "fav") src = favChannels();
        else if (catId === "recent") src = recentChannels();
        else if (String(catId).indexOf("grp:") === 0) { var cg = chanGroupOf(catId); src = cg ? uniqueChans(cg.ids) : []; }
        else if (catId === "all") src = merged ? merged.live.chans.filter(function (c) { var ct = catOf(c); return (TV.pref("showAdult") || !ct.adult) && !ct.off; }) : [];
        else src = merged && !catOf({ cat: catId }).off && merged.live.byCat[catId] || [];
        // a channel you hid: out of every list but your favorites and your own groups (you put it there)
        if (catId !== "fav" && String(catId).indexOf("grp:") !== 0 && chanHiddenIds()) { var hc = chanHiddenIds(); src = src.filter(function (c) { return !hc[c.id]; }); }
        var out = src;
        if (TV.pref("mergeQuality") && catId !== "fav" && catId !== "recent" && String(catId).indexOf("grp:") !== 0) {
            var seen = {};
            out = [];
            src.forEach(function (c) {
                var g = seen[c.key];
                if (g && g.cat === c.cat) {
                    g.variants = g.variants || [g.self];
                    g.variants.push(c);
                    return;
                }
                var e = { id: c.id, self: c, cat: c.cat };
                seen[c.key] = e;
                out.push(e);
            });
            // 4K first only where it plays (TV.canUhd: a Fire TV Stick froze the picture of TF1 4K); else after HD
            var uhd = !TV.canUhd || TV.canUhd(), rank = function (q) { var n = S.qualityRank(q); return n === 4 && !uhd ? 1.5 : n; };
            out = out.map(function (e) {
                if (!e.variants) return e.self;
                var v = e.variants.slice().sort(function (a, b) { return rank(b.q) - rank(a.q); });
                var best = v[0], copy = {};
                Object.keys(best).forEach(function (k) { copy[k] = best[k]; });
                copy.variants = v; copy.num = Math.min.apply(null, v.map(function (x) { return x.num; }));
                if (!copy.logo) for (var i = 0; i < v.length; i++) if (v[i].logo) { copy.logo = v[i].logo; break; }
                return copy;
            });
        }
        // A to Z (Settings > Channel Order, issue #18): by the name you see, "Canal+ 2" before "Canal+ 10"; Recent stays by time
        if (TV.pref("chanOrder") === "az" && catId !== "recent") out = byName(out);
        if (catId !== "fav" && catId !== "recent") groupCache[catId] = out;
        return out;
    }
    /* (2.4, #132, thanks heeeedi) The other versions (HD, FHD, 4K) of a channel shown alone (Favorites, Recent, your
       groups, Home's row): the channels of its name in its own category, then those of your other categories (#44), the
       best first ([] when it has none). Asked for each row of the guide (the replay of a favorite whose HD version keeps
       the archive): an index by name, made once for each playlist's catalog. */
    var keyIdx = null;
    function chansByKey(key) {
        if (!keyIdx || keyIdx.m !== merged) {
            keyIdx = { m: merged, by: {} };
            (merged ? merged.live.chans : []).forEach(function (x) { if (x.key) (keyIdx.by[x.key] = keyIdx.by[x.key] || []).push(x); });
        }
        return keyIdx.by[key] || [];
    }
    function variantsOf(c) {
        if (!c) return [];
        if (c.variants && c.variants.length > 1) return c.variants;
        if (!c.key || !merged) return [];
        var own = [], other = [];
        chansByKey(c.key).forEach(function (x) {
            if (x.id === c.id) return;
            var ct = catOf(x);
            if (ct.off || (ct.adult && !TV.pref("showAdult")) || isChanHidden(x)) return;
            (x.cat === c.cat ? own : other).push(x);
        });
        if (!own.length && !other.length) return [];
        // 4K first only where it plays, as in a category's row (channelsIn)
        var uhd = !TV.canUhd || TV.canUhd(), rank = function (x) { var n = S.qualityRank(x.q); return n === 4 && !uhd ? 1.5 : n; };
        return [c].concat(own, other).sort(function (a, b) { return rank(b) - rank(a); });
    }
    function byName(list) {
        return list.map(function (c) { return { c: c, k: S.fold(c.name || "").replace(/\d+/g, function (n) { return ("0000000000" + n).slice(-10); }) }; })
            .sort(function (a, b) { return a.k < b.k ? -1 : a.k > b.k ? 1 : 0; }).map(function (x) { return x.c; });
    }
    /* (2.4, #84) one map a kind: a Stalker portal or an Xtream server numbers its live, movie and series categories
       each from 1, so "src:7" can be a live genre AND a movie category. One map for all let the movie one take the
       live one's place: the live category showed its count, then "No channels here." when that movie category was
       hidden. A movie or a series looks in its own kind first, a channel (or a bare {cat}) in the live ones. */
    function catOf(ch) {
        if (!merged) return {};
        if (!merged._catMap) {
            merged._catMap = { live: {}, movie: {}, series: {} };
            [["live", "live"], ["movies", "movie"], ["series", "series"]].forEach(function (k) { merged[k[0]].cats.forEach(function (c) { merged._catMap[k[1]][c.id] = c; }); });
        }
        var m = merged._catMap, id = ch.cat, first = ch.kind === "movie" ? m.movie : ch.kind === "series" ? m.series : m.live;
        return first[id] || m.live[id] || m.movie[id] || m.series[id] || {};
    }
    function channel(id) {
        var c = merged && merged.live.byId[id] || null, rec;
        if (!merged || id === undefined || id === null) return c;
        rec = nameMap()[id];
        if (!rec || !rec.c || (c && bareKey(c.key) === bareKey(rec.c))) return c;
        return chanByName(rec) || c;
    }

    /* ---------- (2.3) what you keep, found again by its name ----------
       Your favorites, groups, Recent, My List, likes, reminders and where you stopped are kept by the number each playlist
       gives a channel or a title. Another provider (another Xtream, another M3U) and every number changes, but TF1 stays
       TF1 and Breaking Bad stays Breaking Bad. So beside each number APL TV keeps the name it stood for ("names", synced
       with your account: { c: channel key, q: quality } or { k: title key, d: TMDB id }), and a number this playlist does
       not have (or that is now another channel) is read as the channel or the title of that name. Nothing is rewritten:
       a screen with the other provider still finds its own, and the old playlist back finds everything as it was. */
    var NOMAP = {}, namesSaveT = 0, chanIdx = null, titleIdx = null, epNums = {};
    function nameMap() { return TV.load("names", null) || NOMAP; }
    function remember(id, rec) {
        if (id === undefined || id === null || TV.privateSession) return;
        var m = TV.load("names", null), old;
        if (!m) { m = {}; TV.save("names", m); }
        old = m[id];
        if (old && old.c === rec.c && old.k === rec.k && old.q === rec.q && old.d === rec.d) return;
        delete m[id]; m[id] = rec;                      // the latest last: the oldest go first when there are too many
        if (!namesSaveT) namesSaveT = setTimeout(function () {
            namesSaveT = 0;
            var cur = TV.load("names", null) || {}, keys = Object.keys(cur);
            // (2.4) never the names of your favorites, groups and My List: they find them again when a playlist's numbers change
            if (keys.length > 6000) { var keep = keptIds(); keys.filter(function (k) { return !keep[k]; }).slice(0, keys.length - 6000).forEach(function (k) { delete cur[k]; }); }
            TV.save("names", cur);
        }, 3000);
    }
    function keptIds() {
        var o = {};
        function add(l) { (Array.isArray(l) ? l : []).forEach(function (id) { o[id] = 1; }); }
        add(favIds()); add(TV.load("mylist", [])); (chanGroups() || []).forEach(function (g) { add(g.ids); });
        try { for (var i = 0; i < global.localStorage.length; i++) { var k = global.localStorage.key(i); if (/^apltv\.(favs|mylist)@/.test(k)) add(JSON.parse(global.localStorage.getItem(k))); } } catch (e) {}
        return o;
    }
    function keepChan(c) { if (c && c.key) remember(c.id, c.q ? { c: c.key, q: c.q } : { c: c.key }); }
    function keepTitle(x) {
        if (!x || x.virtual || (x.kind !== "movie" && x.kind !== "series")) return;
        var r = { k: hideKey(x) };
        if (x.tmdb) r.d = String(x.tmdb);
        remember(x.id, r);
    }
    function bareKey(k) { k = String(k || ""); return k.slice(k.indexOf(":") + 1); }
    // the channel of that name here: the same quality if there is one, the same country first ("fr:tf1", then "tf1")
    function chanByName(rec) {
        if (!chanIdx || chanIdx.m !== merged) {
            chanIdx = { m: merged, full: {}, bare: {} };
            merged.live.chans.forEach(function (c) {
                if (!c.key) return;
                (chanIdx.full[c.key] = chanIdx.full[c.key] || []).push(c);
                var b = bareKey(c.key);
                if (b.length > 1) (chanIdx.bare[b] = chanIdx.bare[b] || []).push(c);
            });
        }
        var l = chanIdx.full[rec.c], i;
        if (!l) {
            l = chanIdx.bare[bareKey(rec.c)];
            var lang = rec.c.slice(0, Math.max(0, rec.c.indexOf(":")));
            if (l && lang) { var same = l.filter(function (c) { return c.key.indexOf(lang + ":") === 0; }); if (same.length) l = same; }
        }
        if (!l || !l.length) return null;
        for (i = 0; i < l.length; i++) if (l[i].q === rec.q) return l[i];
        return l[0];
    }
    /* A movie or a series by its number, or else by the name and year (or TMDB id) it stood for. The titles looked for
       are the few whose number this playlist does not have: one pass over the catalog finds them all (no index of
       400,000 names kept in the screen's memory) */
    function titleById(id) {
        if (!merged || id === undefined || id === null) return null;
        var x = merged.movies.byId[id] || merged.series.byId[id], rec = nameMap()[id];
        // its own number, unless that number is now another title here (a provider that numbered its list again)
        if (x && (!rec || !rec.k || hideKey(x) === rec.k)) return x;
        if (!x && (x = virtualById(id))) return x;
        return (rec && rec.k && titleByName(rec)) || x || null;
    }
    function yearless(vk) { return vk.slice(0, vk.lastIndexOf(":")); }
    function titleByName(rec) {
        var m = nameMap();
        if (!titleIdx || titleIdx.m !== merged || titleIdx.ref !== m) {
            var want = { m: {}, s: {} }, n = 0;
            Object.keys(m).forEach(function (id) {
                var r = m[id];
                var x0 = merged.movies.byId[id] || merged.series.byId[id];
                if (!r || !r.k || (x0 && hideKey(x0) === r.k)) return;
                var w = want[r.k.charAt(0)];
                if (!w) return;
                w[r.k.slice(2)] = 1; w["t:" + yearless(r.k.slice(2))] = 1; if (r.d) w["d:" + r.d] = 1; n++;
            });
            titleIdx = { m: merged, ref: m, m_: {}, s_: {} };
            if (n) [["movies", "m"], ["series", "s"]].forEach(function (p) {
                var w = want[p[1]], out = titleIdx[p[1] + "_"];
                merged[p[0]].items.forEach(function (x) {
                    var vk = vkOf(x), t;
                    if (w[vk] && !out[vk]) out[vk] = x;
                    if (x.tmdb && w["d:" + x.tmdb] && !out["d:" + x.tmdb]) out["d:" + x.tmdb] = x;
                    t = "t:" + yearless(vk);
                    if (w[t]) (out[t] = out[t] || []).length < 4 && out[t].push(x);
                });
            });
        }
        var kind = rec.k.charAt(0), ix = titleIdx[kind + "_"], vk = rec.k.slice(2), y = vk.slice(vk.lastIndexOf(":") + 1), l, i;
        if (!ix) return null;
        if (ix[vk]) return ix[vk];
        if (rec.d && ix["d:" + rec.d]) return ix["d:" + rec.d];
        // the same name, a year on one side only (a playlist without years); two different years: another film (a remake)
        l = ix["t:" + yearless(vk)] || [];
        for (i = 0; i < l.length; i++) { var ly = vkOf(l[i]).slice(vkOf(l[i]).lastIndexOf(":") + 1); if (!y || !ly || ly === y) return l[i]; }
        return null;
    }
    /* Everything you keep, its name noted while this playlist still has it (at each start, and before a playlist goes):
       the favorites, groups and the rest of every profile, the last channel and the one to start on, the reminders */
    function keepAllNames() {
        try { keepNames(); } catch (e) { TV.log("names: " + e.message); }
    }
    function keepNames() {
        if (!merged) return;
        var ids = {}, chans = {};
        function add(o, id) { if (id !== undefined && id !== null && id !== "") o[id] = 1; }
        try {
            for (var i = 0; i < global.localStorage.length; i++) {
                var k = global.localStorage.key(i), base = k && k.indexOf("apltv.") === 0 ? k.slice(6).replace(/@.*$/, "") : "", v;
                if (!/^(favs|recent|mylist|resume|likes|reminders|chanGroups|lastWatch)$/.test(base)) continue;
                try { v = JSON.parse(global.localStorage.getItem(k)); } catch (e) { continue; }
                if (!v) continue;
                if (base === "favs" || base === "recent") v.forEach(function (id) { add(chans, id); });
                else if (base === "chanGroups") v.forEach(function (g) { (g && g.ids || []).forEach(function (id) { add(chans, id); }); });
                else if (base === "reminders") v.forEach(function (r) { add(chans, r && r.id); });
                else if (base === "mylist") v.forEach(function (id) { add(ids, id); });
                else if (base === "likes") Object.keys(v).forEach(function (id) { add(ids, id); });
                else if (base === "resume") Object.keys(v).forEach(function (k2) { add(ids, v[k2] && v[k2].item); });
                else if (base === "lastWatch") { if (v.kind === "live") add(chans, v.id); else add(ids, v.item); }
            }
        } catch (e) {}
        add(chans, TV.pref("lastChannel")); add(chans, TV.pref("startPlay"));
        var m = nameMap();
        Object.keys(chans).forEach(function (id) { var c = merged.live.byId[id]; if (c && !m[id]) keepChan(c); });
        Object.keys(ids).forEach(function (id) { var x = merged.movies.byId[id] || merged.series.byId[id]; if (x && !m[id]) keepTitle(x); });
    }
    /* Resume points of a title this playlist knows by another number (the old provider's, or another screen's): the
       same movie, or the same episode of the same series (its season and number) */
    var aliasIx = null;
    function epOf(e) {
        if (!e || !e.ep) return "";
        if (e.sn !== undefined) return e.sn + "x" + e.en;
        var m = /(\d+)\D+(\d+)/.exec(e.epLabel || "");
        return m ? (+m[1]) + "x" + (+m[2]) : "?";
    }
    function aliases() {
        var r = resumes(), m = nameMap();
        if (aliasIx && aliasIx.r === r && aliasIx.m === merged && aliasIx.n === m && aliasIx.v === resumeVer) return aliasIx.by;
        var by = {};
        Object.keys(r).forEach(function (k) {
            var e = r[k], rec, it;
            if (!e || !e.item || merged.movies.byId[e.item] || merged.series.byId[e.item]) return;
            rec = m[e.item];
            // the title it is here (its name, a year on one side only, its TMDB id: titleById)
            if (!rec || !rec.k || !(it = titleByName(rec))) return;
            var a = it.id + "|" + (k === e.item ? "" : e.ep ? epOf(e) : "?");
            if (!by[a] || by[a].at < e.at) by[a] = { key: k, at: e.at || 0 };
        });
        aliasIx = { r: r, m: merged, n: m, v: resumeVer, by: by };
        return by;
    }
    // the key of the resume point of "item" (or of its episode "ep") kept under another number, if any
    function aliasKey(item, ep) {
        if (!merged || !item || item.virtual) return null;
        var by = aliases(), any = false, a;
        for (a in by) { any = true; break; }
        if (!any) return null;
        var n = ep ? epNums[item.id + "|" + ep.id] || (ep.season !== undefined ? [ep.season, ep.episode] : null) : null;
        if (ep && !n) return null;
        a = by[item.id + "|" + (ep ? n[0] + "x" + n[1] : "")];
        return a ? a.key : null;
    }
    /* That resume point, as this playlist's: its title's number here, and the episode's season and number (the page
       finds the episode by them: its number was the other playlist's) */
    function aliasResume(item, ep) {
        var k = aliasKey(item, ep);
        return k ? asHere(resumes()[k], item) : null;
    }
    function asHere(e, item) {
        var out, m;
        if (!e) return null;
        out = {};
        Object.keys(e).forEach(function (f) { out[f] = e[f]; });
        out.item = item.id; out.alias = true;
        if (e.ep && out.sn === undefined && (m = /(\d+)\D+(\d+)/.exec(e.epLabel || ""))) { out.sn = +m[1]; out.en = +m[2]; }
        return out;
    }
    // every key kept for this title under another number (taken out with it: Continue Watching, the history, unticked)
    function aliasKeys(item) {
        if (!merged || !item || item.virtual) return [];
        var r = resumes(), m = nameMap(), it;
        return Object.keys(r).filter(function (k) {
            var e = r[k], rec = e && e.item && e.item !== item.id && m[e.item];
            return !!rec && !!rec.k && !(merged.movies.byId[e.item] || merged.series.byId[e.item]) && !!(it = titleByName(rec)) && it.id === item.id;
        });
    }
    /* (2.4, #127) The live format of an Xtream playlist's channels: its own choice (Settings › Playlists › the playlist ›
       Live Stream Format), then the one you chose for all of them (Settings › Playback), then what this screen found for
       this playlist by itself (HLS for channels that froze or stuttered, MPEG-TS when HLS did not play: js/live.js), then
       the screen's default. mine: chosen by you, never changed by APL TV. */
    function liveFormatOf(src) {
        var g = TV.pref("liveFormat") === "m3u8" ? "m3u8" : "ts";
        if (!src) return { f: g, mine: false };
        if (src.liveFmt === "m3u8" || src.liveFmt === "ts") return { f: src.liveFmt, mine: true, own: true };
        if (TV.pref("liveFormatMine")) return { f: g, mine: true };
        var a = (TV.load("liveFmtAuto", {}) || {})[src.id];
        if (a === "m3u8" || a === "ts") return { f: a, mine: false, auto: true };
        return { f: g, mine: false };
    }
    // what this screen found for a playlist ("" forgets it); kept on this screen only (a TV and a phone differ)
    function setLiveFormatAuto(src, f) {
        var m = TV.load("liveFmtAuto", {}) || {};
        if (f) m[src.id] = f; else delete m[src.id];
        TV.save("liveFmtAuto", m);
    }
    function streamUrl(ch) {
        if (ch.url) return ch.url;
        var src = sourceOf(ch);
        if (!src) return "";
        var lf = liveFormatOf(src), f = lf.f, fm = src.account && src.account.formats;
        // HLS by default (a Fire TV, core.js) for an account that doesn't offer it: MPEG-TS; your own choice stays as it is
        if (f === "m3u8" && !lf.mine && fm && fm.length && fm.indexOf("m3u8") < 0) f = "ts";
        return xUrl(src, "live", ch.sid, f);
    }
    function sourceOf(x) { var id = x.src; var list = sources(); for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return null; }
    // (2.2, #104) a title of an Xtream playlist set to Playlist Information First (js/detail.js withOwn)
    function ownInfo(x) { var s = x && x.src ? sourceOf(x) : null; return !!(s && s.type === "xtream" && s.ownInfo); }

    /* ---------- favorites, recents, My List, resume points ---------- */
    function favIds() { return TV.load("favs", []) || []; }
    /* (2.3) Which kept number stands for each channel here: its own, or another playlist's of the same name (above) */
    var favMemo = null, listMemo = null;
    function favHere() {
        var f = favIds(), nm = nameMap();
        if (favMemo && favMemo.f === f && favMemo.n === f.length && favMemo.m === merged && favMemo.nm === nm) return favMemo.by;
        var by = {};
        f.forEach(function (id) { var c = channel(id); if (c && by[c.id] === undefined) by[c.id] = id; });
        favMemo = { f: f, n: f.length, m: merged, nm: nm, by: by };
        return by;
    }
    function favOf(id) { return merged ? favHere()[id] : (favIds().indexOf(id) !== -1 ? id : undefined); }
    function isFav(id) { return favOf(id) !== undefined; }
    // the kept numbers that are this channel here (its own, and another playlist's of the same name)
    function sameChan(id) { var c0 = channel(id); return function (x) { if (x === id) return true; var c = c0 && channel(x); return !!c && c.id === c0.id; }; }
    function toggleFav(id) {
        var f = favIds(), on = favOf(id) === undefined, same;
        if (on) { f.push(id); keepChan(channel(id)); }
        else { same = sameChan(id); f = f.filter(function (x) { return !same(x); }); }
        TV.save("favs", f);
        delete groupCache.fav;
        fire("favs");
        return on;
    }
    function uniqueChans(ids) {
        var seen = {};
        return ids.map(channel).filter(function (c) { if (!c || seen[c.id]) return false; seen[c.id] = 1; return true; });
    }
    function favChannels() { return uniqueChans(favIds()); }
    /* (2.2.1) a whole category at once (OK held on it in Live TV): on adds the ones missing at the end, in the
       category's order; off takes them all out. Returns how many changed. */
    function setFavs(ids, on) {
        var f = favIds(), n = 0, drop = [];
        ids.forEach(function (id) {
            var had = favOf(id) !== undefined;
            if (on && !had) { f.push(id); keepChan(channel(id)); n++; }
            else if (!on && had) { drop.push(sameChan(id)); n++; }
        });
        if (drop.length) f = f.filter(function (x) { return !drop.some(function (same) { return same(x); }); });
        if (n) { TV.save("favs", f); delete groupCache.fav; fire("favs"); }
        return n;
    }
    function moveFav(id, delta) {
        var f = favIds(), i = f.indexOf(favOf(id)), j = i + delta;
        if (i < 0 || j < 0 || j >= f.length) return false;
        f.splice(j, 0, f.splice(i, 1)[0]);
        TV.save("favs", f);
        return true;
    }
    /* Your own groups of channels (hold OK on a channel > Add to a Group): [{ id, name, ids }], shown in
       Live TV and the Guide after Favorites, in the order you add their channels */
    function chanGroups() { return TV.load("chanGroups", []) || []; }
    function saveGroups(g) {
        TV.save("chanGroups", g);
        Object.keys(groupCache).forEach(function (k) { if (k.indexOf("grp:") === 0) delete groupCache[k]; });
        fire("groups");
    }
    function addChanGroup(name) { var g = chanGroups(), id = TV.uid(); g.push({ id: id, name: String(name).slice(0, 40), ids: [] }); saveGroups(g); return id; }
    function renameChanGroup(id, name) { var g = chanGroups(); g.forEach(function (x) { if (x.id === id) x.name = String(name).slice(0, 40); }); saveGroups(g); }
    function deleteChanGroup(id) { saveGroups(chanGroups().filter(function (x) { return x.id !== id; })); }
    // (2.3) where this channel is in a group: its own number, or another playlist's of the same name
    function posIn(ids, chId) {
        var i = ids.indexOf(chId), same;
        if (i >= 0 || !merged) return i;
        same = sameChan(chId);
        for (i = 0; i < ids.length; i++) if (same(ids[i])) return i;
        return -1;
    }
    function toggleChanGroup(id, chId) {
        var g = chanGroups(), on = false;
        g.forEach(function (x) {
            if (x.id !== id) return;
            var i = posIn(x.ids, chId);
            if (i < 0) { x.ids.push(chId); keepChan(channel(chId)); on = true; } else { var same = sameChan(chId); x.ids = x.ids.filter(function (y) { return !same(y); }); }
        });
        saveGroups(g);
        return on;
    }
    function moveInChanGroup(id, chId, delta) {
        var g = chanGroups(), moved = false;
        g.forEach(function (x) {
            if (x.id !== id) return;
            var i = posIn(x.ids, chId), j = i + delta;
            if (i < 0 || j < 0 || j >= x.ids.length) return;
            x.ids.splice(j, 0, x.ids.splice(i, 1)[0]); moved = true;
        });
        if (moved) saveGroups(g);
        return moved;
    }
    function chanGroupOf(catId) { var id = String(catId).replace(/^grp:/, ""); return chanGroups().filter(function (x) { return x.id === id; })[0] || null; }
    function pushRecent(id) {
        if (TV.privateSession) return;
        var same = sameChan(id), r = (TV.load("recent", []) || []).filter(function (x) { return !same(x); });
        r.unshift(id);
        keepChan(channel(id));
        TV.save("recent", r.slice(0, 30));
    }
    function recentChannels() { return uniqueChans(TV.load("recent", []) || []).filter(function (c) { return !TV.profiles.isKid() || kidOK(c); }); }

    function myList() { return TV.load("mylist", []) || []; }
    // (2.3) which kept number stands for each title here (as favHere)
    function listHere() {
        var l = myList(), nm = nameMap();
        if (listMemo && listMemo.l === l && listMemo.n === l.length && listMemo.m === merged && listMemo.nm === nm) return listMemo.by;
        var by = {};
        l.forEach(function (id) { var t = titleById(id); if (t && by[t.id] === undefined) by[t.id] = id; });
        listMemo = { l: l, n: l.length, m: merged, nm: nm, by: by };
        return by;
    }
    function inMyList(id) { return merged ? listHere()[id] !== undefined : myList().indexOf(id) !== -1; }
    function toggleMyList(id) {
        keepVirtual(id);
        var l = myList(), on = !inMyList(id), t0;
        if (on) { l.unshift(id); keepTitle(titleById(id)); }
        else { t0 = titleById(id); l = l.filter(function (x) { if (x === id) return false; var t = t0 && titleById(x); return !(t && t.id === t0.id); }); }
        TV.save("mylist", l);
        fire("mylist");
        return on;
    }

    /* Channels hidden by you (OK held on a channel > Hide This Channel): every quality of it, out of the channel lists,
       the guide, Home, Recent and search. Your favorites and your own groups keep it. Settings > Hidden Channels. */
    var chanIdsMemo = null;
    function hiddenChans() { return TV.load("hiddenChans", {}) || {}; }
    function chanHiddenIds() {
        if (chanIdsMemo === null) {
            var h = hiddenChans(), ids = {}, n = 0;
            Object.keys(h).forEach(function (k) { (h[k].ids || [k]).forEach(function (id) { ids[id] = 1; n++; }); });
            chanIdsMemo = n ? ids : false;
        }
        return chanIdsMemo;
    }
    function isChanHidden(ch) {
        var ids = ch && chanHiddenIds();
        return !!ids && (!!ids[ch.id] || !!(ch.variants && ch.variants.some(function (v) { return ids[v.id]; })));
    }
    function setChanHidden(ch, on) {
        var h = hiddenChans(), ids = ch.variants ? ch.variants.map(function (v) { return v.id; }) : [ch.id];
        Object.keys(h).forEach(function (k) { if ((h[k].ids || [k]).some(function (id) { return ids.indexOf(id) >= 0; })) delete h[k]; });
        if (on) h[ch.id] = { t: ch.name, at: Date.now(), ids: ids };
        TV.save("hiddenChans", h);
        chanIdsMemo = null; groupCache = {};
        fire("hidden");
    }
    function hiddenChanList() { var h = hiddenChans(); return Object.keys(h).map(function (k) { return { key: k, t: h[k].t, at: h[k].at }; }).sort(function (a, b) { return b.at - a.at; }); }
    function unhideChan(key) { var h = hiddenChans(); delete h[key]; TV.save("hiddenChans", h); chanIdsMemo = null; groupCache = {}; fire("hidden"); }

    /* Titles hidden by you: every version of the title (same name and year) disappears everywhere */
    function hiddenMap() { return TV.load("hidden", {}) || {}; }
    /* (2.0, #82) Titles a grown-up chose for the kids profiles (1) or hid from them (-1), every version alike:
       { key: { v, id, kind, t } }. A chosen one shows on a kids profile whatever its age; a kids profile set to "Only
       Titles You Choose" shows only those. */
    function kidsPicks() { return TV.load("kidsPick", {}) || {}; }
    function kidsPick(x) { var p = x && x.kind && kidsPicks()[hideKey(x)]; return p ? p.v : 0; }
    function setKidsPick(x, v) {
        var m = kidsPicks(), k = hideKey(x);
        if (v) m[k] = { v: v, id: x.id, kind: x.kind === "series" ? "series" : "movies", t: x.title || x.name || "" }; else delete m[k];
        TV.save("kidsPick", m);
        groupCache = {};
        fire("hidden");
    }
    function kidsChosen() {
        var m = kidsPicks(), c = merged, out = [];
        Object.keys(m).forEach(function (k) {
            var p = m[k]; if (p.v !== 1 || !c) return;
            var it = (c[p.kind] && c[p.kind].byId && c[p.kind].byId[p.id]) || null;
            if (it && hideKey(it) === k) out.push(it);                         // the same title (a playlist may give two one number)
        });
        return out;
    }
    /* (2.0, n°5) A title you keep (a collection of yours): its number in the playlist, and its name and year to find it
       again when the playlist gives it another number */
    function titleRef(x) { return { id: x.id, kind: x.kind === "series" ? "series" : "movies", k: hideKey(x), t: x.title || x.name || "" }; }
    var refIndex = null;
    function fromRef(p) {
        var c = merged;
        if (!c || !p || !c[p.kind]) return null;
        var it = c[p.kind].byId[p.id];
        if (it && (!p.k || hideKey(it) === p.k)) return it;
        if (!p.k) return null;
        if (!refIndex) { refIndex = {}; ["movies", "series"].forEach(function (k) { c[k].items.forEach(function (x) { var hk = hideKey(x); if (!refIndex[hk]) refIndex[hk] = x; }); }); }
        return refIndex[p.k] || null;
    }
    function hideKey(x) { if (!x._hk) x._hk = [x.kind === "series" ? "s" : "m", vkOf(x)].join(":"); return x._hk; }
    function anyTitleHidden() { if (themeCount || themesOn().length) return true; for (var k in hiddenMap()) return true; return false; }
    function anyHidden() { return TV.profiles.isKid() || offCount > 0 || anyTitleHidden() || !!chanHiddenIds(); }
    function isHidden(x) {
        if (!x) return false;
        // (2.0) a kids profile: its films and series are TMDB's for its age wherever they are (their categories are shut),
        // still not the ones you hid; its channels go on to the usual checks
        if (TV.profiles.isKid()) {
            if (x.kind) {
                var kk = hideKey(x), pk = kidsPicks()[kk];
                if ((pk && pk.v === -1) || hiddenMap()[kk]) return true;
                if (pk && pk.v === 1) return !!catOf(x).adult;                    // chosen by a grown-up
                if (TV.profiles.current().only) return true;                     // "Only Titles You Choose"
                return !kidOK(x);
            }
            if (!kidOK(x)) return true;
        }
        if (offCount && catOf(x).off) return true;
        if (!x.kind && chanHiddenIds() && chanHiddenIds()[x.id]) return true;      // a channel you hid
        if (!anyTitleHidden()) return false;
        var k = hideKey(x); return !!(hiddenMap()[k] || themeKeys[k] || catHidden(x));
    }

    /* ---------- countries and categories you hide (Settings > Countries and Categories) ----------
       A hidden category takes its channels, movies and series away from everywhere: the category rows,
       All Channels, Home, the genres, search, More Like This and voice. Your favorites stay.
       hiddenGroups: the countries or regions hidden ("AF"), hiddenCats: one category hidden (1) or
       shown again inside a hidden country (0), by its name in the playlist, so it stays after a refresh. */
    var offCount = 0;
    function catKey(c) { return c.kind + ":" + (c.raw || c.name); }
    function applyOff() {
        offCount = 0;
        if (!merged) return;
        var one = TV.pref("hiddenCats") || {}, groups = TV.pref("hiddenGroups") || [], n = {}, all = [];
        ["live", "movies", "series"].forEach(function (k) { merged[k].cats.forEach(function (c) { all.push(c); n[c.group || ""] = (n[c.group || ""] || 0) + 1; }); });
        all.forEach(function (c) {
            // a code APL TV does not know, seen on a single category ("TNT| Sport"), is not a country: Other Categories
            c.grp = c.media ? c.group : c.group && (S.groupName(c.group) !== c.group || n[c.group] > 1) ? c.group : "";
            var key = catKey(c);
            c.off = key in one ? one[key] === 1 : groups.indexOf(c.grp) >= 0;
            // (2.0) a kids profile: the children's channels only; films and series only the ones TMDB rates for its age
            // (kidOK): a provider's "Kids" category of films had Family Guy in it
            if (TV.profiles.isKid() && (c.kind !== "live" || !kidCat(c))) c.off = true;
            if (c.off) offCount++;
        });
    }
    /* (2.0) Kids profiles: a children's category by its name (any language the playlists use), never an adult one */
    var KID_RE = /\b(kids?|enfants?|jeunesse|junior|cartoons?|dessins? anim[ée]s?|animation|disney|pixar|dreamworks|nickelodeon|nick ?jr|gulli|tiji|boomerang|piwi|canal ?j|toons?|family|famille|baby|b[ée]b[ée]s?|ni[ñn]os|infantil|bambini|dzieci|bajki)\b/i;
    var NOT_KID_RE = /\b(sports?|news|info|actualit[ée]s?|xxx|adult[eos]*|18\+|horror|horreur|ppv)\b/i;          // "Disney Sports" is not for children
    // kept apart from the category (a category is saved with the catalog: an answer kept on it would stay)
    var kidMemo = {};
    function kidCat(c) {
        var k = (c.kind || "") + ":" + (c.id || c.name), v = kidMemo[k];
        if (v === undefined) { var t = (c.name || "") + " " + (c.raw || ""); v = kidMemo[k] = !c.adult && KID_RE.test(t) && !NOT_KID_RE.test(t); }
        return v;
    }
    var kidKeys = {};
    function kidOK(x) {
        var c = catOf(x);
        if (c.adult) return false;
        if (!x.kind) return kidCat(c);                  // a channel: in a children's category
        return !!kidKeys[hideKey(x)];                   // a film or series: one of TMDB's for this age
    }
    /* TMDB's films and series for the kids profile's age (meta.js x:kids7 / kids12 / kids15), found in the catalog:
       allowed wherever they are */
    function loadKidTitles() {
        if (!TV.profiles.isKid()) return;
        // (2.1.3, #115) TMDB's children's and family titles, and every title rated up to the profile's age in your country
        // found now or kept from before (a kept list doesn't go through findTitles again): marked either way
        ["x:kids", "x:age"].forEach(function (g) { g += TV.profiles.kidAge(); ["movies", "series"].forEach(function (kind) { genreItems(kind, g, true).then(function (list) {
            (list || []).forEach(function (x) { (x.versions || [x]).forEach(function (v) { kidKeys[hideKey(v)] = 1; }); });
            TV.log("kids profile: " + (list || []).length + " " + kind + " for up to " + TV.profiles.kidAge() + " (" + g + ")");
            fire("hidden");
        }); }); });
    }
    function offChanged() { applyOff(); groupCache = {}; fire("hidden"); }
    /* A group's name in Settings and in the category lists: a country, Other Categories, or a media server */
    function groupLabel(g) {
        if (!g) return T("Other Categories");
        if (g.indexOf("srv:") === 0) { var s = sourceOf({ src: g.slice(4) }); return s ? s.name || (s.type === "plex" ? "Plex" : s.type === "stremio" ? "Stremio" : s.type === "free" ? T("Public Domain Movies") : s.kind === "emby" ? "Emby" : "Jellyfin") : g.slice(4); }
        return S.groupName(g);
    }
    function setCatOff(c, on) {
        var one = TV.pref("hiddenCats") || {}, copy = {}, k;
        for (k in one) copy[k] = one[k];
        var inGroup = (TV.pref("hiddenGroups") || []).indexOf(c.grp) >= 0;
        if (on === inGroup) delete copy[catKey(c)]; else copy[catKey(c)] = on ? 1 : 0;
        TV.setPref("hiddenCats", copy);
        offChanged();
    }
    function setGroupOff(g, on) {
        var groups = (TV.pref("hiddenGroups") || []).filter(function (x) { return x !== g; }), one = TV.pref("hiddenCats") || {}, copy = {}, k;
        if (on) groups.push(g);
        var mine = {};
        offGroups().forEach(function (x) { if (x.id === g) x.cats.forEach(function (c) { mine[catKey(c)] = 1; }); });
        for (k in one) if (!mine[k]) copy[k] = one[k];          // the whole country now: its own exceptions go
        TV.setPref("hiddenGroups", groups);
        TV.setPref("hiddenCats", copy);
        offChanged();
    }
    /* The countries and regions of your playlists, each with its categories (adult ones only when shown) */
    function offGroups() {
        if (!merged) return [];
        var adult = TV.pref("showAdult"), by = {}, list = [];
        [["live", "live"], ["movies", "movie"], ["series", "series"]].forEach(function (k) {
            merged[k[0]].cats.forEach(function (c) {
                if (c.adult && !adult) return;
                var g = by[c.grp];
                if (!g) { g = by[c.grp] = { id: c.grp, name: groupLabel(c.grp), cats: [], off: 0, items: 0 }; list.push(g); }
                g.cats.push(c); g.items += c.count || 0; if (c.off) g.off++;
            });
        });
        return list.sort(function (a, b) { return (!a.id) - (!b.id) || b.items - a.items; });
    }
    function offCats() { return offCount; }

    /* ---------- edited on the phone (Settings > Edit on Your Phone, js/settings.js; the page: service.js) ----------
       What the phone gets: the categories of each kind in their order (hidden or not), your groups, your favorites
       and the channels' names to find them. What comes back: the same, changed. */
    function editData() {
        var out = { v: 1, kinds: {}, groups: chanGroups(), favs: favIds(), chans: [], names: TV.pref("chanNames") || {}, hidden: Object.keys(chanHiddenIds() || {}) };
        if (!merged) return out;
        var adult = TV.pref("showAdult");
        ["live", "movies", "series"].forEach(function (k) {
            out.kinds[k] = merged[k].cats.filter(function (c) { return adult || !c.adult; }).map(function (c) {
                return { key: catKey(c), name: c.name + (c.srcName ? " (" + c.srcName + ")" : ""), count: c.count || 0, off: !!c.off };
            });
        });
        var chans = merged.live.chans;
        for (var i = 0; i < chans.length && out.chans.length < 40000; i++) {
            var c = chans[i], ct = catOf(c);
            if (!adult && ct.adult) continue;
            out.chans.push([c.id, c.name + (c.q ? " " + c.q : ""), ct.name || "", c.orig || c.name]);
        }
        /* (2.4) a favorite or a group's channel kept under another playlist's number (found here by its name): its name on
           the phone, not the number ("a": not offered twice in its lists) */
        var known = merged.live.byId, more = {};
        out.favs.concat.apply(out.favs, out.groups.map(function (g) { return g.ids || []; })).forEach(function (id) {
            if (known[id] || more[id]) return;
            var c = channel(id);
            if (!c) return;
            more[id] = 1;
            out.chans.push([id, c.name + (c.q ? " " + c.q : ""), catOf(c).name || "", c.orig || c.name, "a"]);
        });
        return out;
    }
    function applyPhoneEdit(d) {
        if (TV.safety) TV.safety.keep("phone");          // (2.4) what it was, kept first (Settings > Restore Favorites and Hidden Categories)
        if (!d || typeof d !== "object") return false;
        var kinds = d.kinds || {}, one = TV.pref("hiddenCats") || {}, copy = {}, k, groups = TV.pref("hiddenGroups") || [], byKey = {};
        for (k in one) copy[k] = one[k];
        if (merged) ["live", "movies", "series"].forEach(function (x) { merged[x].cats.forEach(function (c) { byKey[catKey(c)] = c; }); });
        var order = {};
        ["live", "movies", "series"].forEach(function (x) {
            var list = Array.isArray(kinds[x]) ? kinds[x] : null;
            if (!list) return;
            order[x] = [];
            list.forEach(function (it) {
                if (!it || typeof it.key !== "string") return;
                order[x].push(it.key);
                var c = byKey[it.key];
                if (!c) return;
                var off = !!it.off, inGroup = groups.indexOf(c.grp) >= 0;
                if (off === inGroup) delete copy[it.key]; else copy[it.key] = off ? 1 : 0;
            });
        });
        TV.setPref("hiddenCats", copy);
        var ord = TV.pref("catOrder") || {}, newOrd = {};
        ["live", "movies", "series"].forEach(function (x) { newOrd[x] = order[x] ? keepUnseen(order[x], ord[x] || []) : ord[x] || []; });
        TV.setPref("catOrder", newOrd);
        if (Array.isArray(d.groups)) {
            saveGroups(d.groups.filter(function (g) { return g && String(g.name || "").trim(); }).map(function (g) {
                return { id: g.id ? String(g.id) : TV.uid(), name: String(g.name).trim().slice(0, 40), ids: (Array.isArray(g.ids) ? g.ids : []).map(String).slice(0, 2000) };
            }));
        }
        if (Array.isArray(d.favs)) { TV.save("favs", d.favs.map(String).slice(0, 2000)); fire("favs"); }
        if (d.names && typeof d.names === "object") TV.setPref("chanNames", cleanNames(d.names));
        // the channels hidden on the phone (each quality is its own line there): the TV's list follows it
        if (Array.isArray(d.hidden)) {
            var want = {}, h = hiddenChans(), kept = {};
            d.hidden.slice(0, 20000).forEach(function (id) { want[String(id)] = 1; });
            Object.keys(h).forEach(function (key) {
                var ids = (h[key].ids || [key]).filter(function (id) { return want[id]; });
                if (ids.length) { kept[key] = { t: h[key].t, at: h[key].at, ids: ids }; ids.forEach(function (id) { delete want[id]; }); }
            });
            Object.keys(want).forEach(function (id) { var c = channel(id); kept[id] = { t: c ? c.name + (c.q ? " " + c.q : "") : id, at: Date.now(), ids: [id] }; });
            TV.save("hiddenChans", kept); chanIdsMemo = null;
        }
        rebuild();
        return true;
    }
    /* (2.4, mail of 17/12) The phone's order holds only the categories the TV had loaded when the phone opened (a playlist
       still loading, a server that did not answer): the others keep their place in the order you gave them before, right
       after every category that came before them, instead of being dropped from it (they came back at the end, unordered). */
    function keepUnseen(now, before) {
        var out = now.slice(), last = -1;
        before.forEach(function (k) {
            var i = out.indexOf(k);
            if (i >= 0) { if (i > last) last = i; return; }
            out.splice(++last, 0, k);
        });
        return out;
    }
    /* Your channel names: an id to a name, 60 characters at most; an empty one gives the provider's back */
    function cleanNames(o) {
        var out = {}, n = 0;
        Object.keys(o || {}).forEach(function (id) {
            var v = String(o[id] === null || o[id] === undefined ? "" : o[id]).replace(/\s+/g, " ").trim().slice(0, 60);
            if (v && n < 5000) { out[String(id)] = v; n++; }
        });
        return out;
    }
    /* ids: one channel, or its qualities together (HD, FHD...: one card in Live TV) */
    function renameChannel(ids, name) {
        var names = TV.pref("chanNames") || {}, copy = {};
        Object.keys(names).forEach(function (k) { copy[k] = names[k]; });
        [].concat(ids).forEach(function (id) { copy[id] = name; });
        TV.setPref("chanNames", cleanNames(copy));
        rebuild();
    }
    /* (Reddit) Your channel logos: an id to an image's address (http or https), 2,000 at most; none gives the provider's back */
    function cleanLogos(o) {
        var out = {}, n = 0;
        Object.keys(o || {}).forEach(function (id) {
            var v = String(o[id] || "").trim();
            if (/^https?:\/\/\S{3,500}$/i.test(v) && n < 2000) { out[String(id)] = v; n++; }
        });
        return out;
    }
    function setChannelLogo(ids, url) {
        var logos = TV.pref("chanLogos") || {}, copy = {};
        Object.keys(logos).forEach(function (k) { copy[k] = logos[k]; });
        [].concat(ids).forEach(function (id) { if (url) copy[id] = url; else delete copy[id]; });
        TV.setPref("chanLogos", cleanLogos(copy));
        rebuild();
    }
    /* A provider category whose name carries a hidden theme ("FR| LGBT", "Horreur"): everything in it is hidden */
    var catThemeCache = {};
    function catNameHidden(name) {
        if (!name) return false;
        if (catThemeCache[name] !== undefined) return catThemeCache[name];
        var on = themesOn(), hit = false;
        for (var i = 0; i < on.length && !hit; i++) { var re = TV.meta && TV.meta.themeWords(on[i]); if (re && re.test(name)) hit = true; }
        catThemeCache[name] = hit;
        return hit;
    }
    function catHidden(x) { var c = catOf(x); return !!(c && catNameHidden(c.name)); }

    /* Hidden themes (Settings > Hidden Themes): titles TMDB tags with a theme you hide disappear like hidden
       titles. Found at start-up from TMDB's lists, and as each title's information arrives (remembered). */
    var themeKeys = {}, themeCount = 0, themeTimer = null;
    function themesOn() { return TV.pref("hiddenThemes") || []; }
    function setThemeKey(k, t) { if (!themeKeys[k]) themeCount++; themeKeys[k] = t; }
    function restoreThemes() {
        var on = themesOn(), hits = TV.load("themeHits", {}) || {};
        themeKeys = {}; themeCount = 0;
        Object.keys(hits).forEach(function (k) { if (on.indexOf(hits[k]) >= 0) setThemeKey(k, hits[k]); });
    }
    function buildThemes() {
        var on = themesOn();
        catThemeCache = {};
        restoreThemes();
        groupCache = {};
        fire("hidden");
        if (!on.length || !merged || !TV.meta || !TV.meta.enabled()) return Promise.resolve();
        var t0 = Date.now();
        return Promise.all(on.map(function (t) {
            return Promise.all([TV.meta.themeTitles(t, "movie"), TV.meta.themeTitles(t, "tv")]).then(function (l) {
                var both = l[0].concat(l[1]);
                return Promise.all([findTitles("movies", both, true), findTitles("series", both, true)]);
            }).then(function (r) { r[0].concat(r[1]).forEach(function (x) { setThemeKey(hideKey(x), t); }); });
        })).then(function () {
            groupCache = {};
            TV.log("hidden themes " + on.join(",") + ": " + themeCount + " titles hidden in " + (Date.now() - t0) + " ms");
            fire("hidden");
        });
    }
    function checkTheme(item, m) {
        var on = themesOn();
        if (!on.length || !m || !item || !item.kind) return;
        for (var i = 0; i < on.length; i++) if (TV.meta.themeMatch(on[i], m)) {
            var k = hideKey(item);
            if (themeKeys[k]) return;
            setThemeKey(k, on[i]);
            var hits = TV.load("themeHits", {}) || {}, keys = Object.keys(hits);
            if (keys.length > 6000) keys.slice(0, keys.length - 6000).forEach(function (x) { delete hits[x]; });
            hits[k] = on[i];
            TV.save("themeHits", hits);
            clearTimeout(themeTimer);
            themeTimer = setTimeout(function () { groupCache = {}; fire("hidden"); }, 1500);
            return;
        }
    }
    function setHidden(x, on) {
        var h = hiddenMap(), k = hideKey(x);
        if (on) h[k] = { t: x.title || x.name, kind: x.kind, at: Date.now() }; else delete h[k];
        TV.save("hidden", h);
        groupCache = {};
        fire("hidden");
    }
    function hiddenList() { var h = hiddenMap(); return Object.keys(h).map(function (k) { return { key: k, t: h[k].t, kind: h[k].kind, at: h[k].at }; }).sort(function (a, b) { return b.at - a.at; }); }
    function unhide(key) { var h = hiddenMap(); delete h[key]; TV.save("hidden", h); fire("hidden"); }

    /* Resume points: id -> { pos, dur, at, item id, series episode } (seconds) */
    function resumes() { return TV.load("resume", {}) || {}; }
    var resumeVer = 0;
    function saveResume(r) { resumeVer++; TV.save("resume", r); }
    function setResume(id, info) {
        if (TV.privateSession) return;                 // (2.0) Private Session: nothing kept until APL TV closes
        if (info && info.item) keepVirtual(info.item);
        var r = resumes(), en;
        if (!info) delete r[id];
        else {
            info.at = Date.now(); r[id] = info;
            // (2.3) its title's name, and the episode's season and number: found again with another playlist
            keepTitle(titleById(info.item || id));
            en = info.ep ? epNums[(info.item || id) + "|" + info.ep] : null;
            if (en) { info.sn = en[0]; info.en = en[1]; }
        }
        trimResumes(r);
        saveResume(r);
    }
    function trimResumes(r) {
        var keys = Object.keys(r);
        if (keys.length > 1500) keys.sort(function (a, b) { return r[a].at - r[b].at; }).slice(0, keys.length - 1500).forEach(function (k) { delete r[k]; });
    }
    function resumeOf(id) {
        var r = resumes()[id], it, en;
        if (r || !merged) return r || null;
        // (2.3) kept under another playlist's number: the same movie, or the same episode of the same series
        it = merged.movies.byId[id] || merged.series.byId[id];
        if (it) return aliasResume(it, null);
        en = epNums[id];
        return en && (it = merged.series.byId[en[2]]) ? aliasResume(it, { season: en[0], episode: en[1] }) : null;
    }
    function isDone(id) { var e = resumes()[id]; return !!(e && e.done); }
    /* A movie's or an episode's tick: APL TV's own resume point when it has one, else what the media server
       said (js/media.js srvDone: the catalog and the movie's page for a movie, the series page for an episode) */
    function watched(item, ep) {
        var r = resumes(), e = r[ep ? item.id + "|" + ep.id : item.id] || aliasResume(item, ep);
        if (e ? e.done : (ep || item).srvDone) return true;
        // a movie watched in one of its versions (HD, FHD, 4K) is watched: Home's banner no longer offers it (#57)
        if (!ep && item.kind === "movie" && item.versions && item.versions.length > 1 &&
            item.versions.some(function (v) { if (!v || v === item) return false; var x = r[v.id]; return x ? !!x.done : !!v.srvDone; })) return true;
        // (2.0) what your Trakt account says you watched, here or in another app (js/trakt.js); not what you unticked here
        return !e && !!(TV.trakt && TV.trakt.seen(item, ep));
    }
    /* Marked by hand (OK held): watched or not, a movie, an episode, or many episodes at once */
    function markWatched(item, eps, on) {
        var r = resumes(), list = eps && eps.length ? eps : [null], keys = [];
        if (on) keepTitle(item);
        // a movie ticked from the server's answer (js/media.js srvDone, kept in the saved catalog): unticked
        // there too, so it does not come back when the app starts again
        var resave = !on && !(eps && eps.length) && item.srvDone && cats[item.src];
        list.forEach(function (ep) {
            var k = ep ? item.id + "|" + ep.id : item.id;
            keys.push(k);
            if (on) {
                r[k] = { pos: 1, dur: 1, item: item.id, ep: ep ? ep.id : null, done: true, manual: true, at: Date.now() };
                if (ep && ep.season !== undefined) { r[k].sn = +ep.season; r[k].en = +ep.episode; }    // (2.3) found again with another playlist
            }
            else { delete r[k]; (ep || item).srvDone = false; var ak = aliasKey(item, ep); if (ak) delete r[ak]; }
        });
        trimResumes(r);
        saveResume(r);
        fire("resume");
        if (resave) TV.idb.set("catm:" + item.src, pack(cats[item.src].movies, "movies", item.src));
        // the same on your Jellyfin or Emby server (js/media.js; other sources: nothing)
        if (TV.media && TV.media.played) TV.media.played(item, eps, on).then(function (ok) { if (ok && on) serverHas(keys); });
        // and on Trakt, when linked (js/trakt.js)
        if (TV.trakt) TV.trakt.mark(item, eps, on);
    }
    /* Your media server took these (it answered): if it drops one later (marked unwatched there), so does APL TV */
    function serverHas(keys) {
        var r = resumes(), any = false;
        keys.forEach(function (k) { if (r[k] && !r[k].srv) { r[k].srv = true; any = true; } });
        if (any) saveResume(r);
    }
    /* Out of "Continue Watching" (OK held): where you were is forgotten, what you finished stays ticked */
    /* (2.4, #84) Taken out, it came back: the row shows one card per title, and the same title kept in another category,
       another quality or another playlist (firstOfTitle) took its place at once; and only a Jellyfin title was remembered
       as taken out, so Plex, Trakt (another screen's) or an older resume point synced from another screen brought it back.
       Now every copy of the title goes, and the time it was taken out is kept (synced) for all of them. */
    function titleKeys(it) {
        var keys = [it.id, "v:" + it.kind + ":" + vkOf(it)], m = null;
        try { m = TV.meta && TV.meta.known ? TV.meta.known(it) : null; } catch (e) {}
        if (m && m.tmdbId) keys.push("t:" + it.kind + ":" + m.tmdbId);
        return keys;
    }
    function forget(item, quiet) {
        var r = resumes(), mine = {}, ids = {}, now = Date.now();
        titleKeys(item).forEach(function (k) { mine[k] = 1; });
        function same(id) {
            if (id === item.id) return true;
            var it = merged && titleById(id);
            return !!it && titleKeys(it).some(function (k) { return mine[k]; });
        }
        Object.keys(r).forEach(function (k) {
            var e = r[k], of = e && e.item ? e.item : k.split("|")[0];
            if (!(k === item.id || k.indexOf(item.id + "|") === 0 || same(of))) return;
            ids[of] = 1;
            if (!(e && e.done && k !== item.id && k !== e.item)) delete r[k];      // a finished episode keeps its tick
        });
        aliasKeys(item).forEach(function (k) { if (r[k]) ids[r[k].item] = 1; if (!(r[k] && r[k].done && k !== r[k].item)) delete r[k]; });       // (2.3) and under another playlist's number
        saveResume(r);
        // a media server, Trakt or another screen's older resume point does not bring it back (syncResumes)
        var f = forgotten(), keys;
        ids[item.id] = 1;
        Object.keys(ids).forEach(function (id) { f[id] = now; });
        keys = Object.keys(f);
        if (keys.length > 500) keys.sort(function (a, b) { return f[a] - f[b]; }).slice(0, keys.length - 500).forEach(function (k) { delete f[k]; });
        TV.save("resumeForgot", f);
        if (!quiet) fire("resume");
    }
    /* (2.0, n°69) Settings > Watch History: every line of Continue Watching out at once (what you finished stays ticked) */
    function clearContinue() {
        var l = continueWatching(true);
        l.forEach(function (x) { forget(x.item, true); });
        if (l.length) fire("resume");
        return l.length;
    }
    /* (2.0, n°69) OK held on a series in Continue Watching: its episode marked watched, and the line moves on to the next
       one ("Up Next"); after the last one, the series is finished and leaves the row */
    function finishEpisode(item) {
        var r = resumes()[item.id] || aliasResume(item, null);
        if (!r || !r.ep) return Promise.resolve(false);
        return seriesInfo(item).then(function (info) {
            var seasons = (info && info.seasons) || {}, all = [], i = -1;
            Object.keys(seasons).sort(function (a, b) { return a - b; }).forEach(function (k) { all = all.concat(seasons[k] || []); });
            all.forEach(function (e, j) { if (i < 0 && e && String(e.id) === String(r.ep)) i = j; });
            if (i < 0 && r.sn !== undefined) all.forEach(function (e, j) { if (i < 0 && e && +e.season === +r.sn && +e.episode === +r.en) i = j; });
            if (i < 0) return false;
            var ep = all[i], n = all[i + 1] || null;
            markWatched(item, [ep], true);
            if (n) setResume(item.id, { pos: 0, dur: 0, item: r.item || item.id, ep: n.id, series: true, upNext: true,
                                        epLabel: T("S{s} E{e}", { s: n.season, e: n.episode }) + ((n._name || n.title) ? " · " + (n._name || n.title) : "") });
            else setResume(item.id, { pos: 1, dur: 1, item: r.item || item.id, ep: ep.id, epLabel: r.epLabel || "", series: true, done: true });
            fire("resume");
            return true;
        }, function () { return false; });
    }
    /* When each title was taken out of Continue Watching: a media server's older resume point does not bring it back */
    function forgotten() { return TV.load("resumeForgot", {}) || {}; }
    /* After a video: the rows and covers that show progress are drawn again */
    function resumeChanged() { fire("resume"); }
    /* What your Jellyfin or Emby server knows (js/media.js), title by title: the most recent of the server's
       and APL TV's wins. "gone": the server has no resume point any more (reset, or started again).
       "onlyKnown" (the whole catalog): changes a title APL TV already has, never adds one. */
    function syncResumes(list) {
        var r = resumes(), f = forgotten(), changed = false;
        (list || []).forEach(function (s) {
            if (!s || !s.key) return;
            var mine = r[s.key];
            if (s.onlyKnown && !mine) return;
            // nothing on the server: what it had (srv) was dropped there (marked unwatched) and goes here too,
            // unless it was played here after the question was sent; APL TV's own history, which the server
            // never had, stays
            if (s.none) { if (mine && mine.srv && !(s.asOf && mine.at >= s.asOf)) { delete r[s.key]; changed = true; } return; }
            // the server knows this one now: if it drops it later, so does APL TV
            if (mine && !mine.srv) { mine.srv = true; changed = true; }
            if (mine && mine.at >= s.at) return;
            // watched on both sides: nothing to change (a mark by hand stays one, out of Recently Watched)
            if (mine && mine.done && s.done) return;
            // taken out of Continue Watching after that: it stays out (a watched one still gets its tick)
            if (!s.done && f[s.item] >= s.at) return;
            if (s.gone) { if (mine) { delete r[s.key]; changed = true; } return; }
            var e = { pos: s.pos, dur: s.dur, item: s.item, ep: s.ep || null, at: s.at, srv: true };
            if (s.done) e.done = true;
            if (s.epLabel) e.epLabel = s.epLabel;
            // a series' own line (js/osd.js save): the episode to resume, or the next one ("Up Next")
            if (s.series) e.series = true;
            if (s.upNext) e.upNext = true;
            r[s.key] = e;
            changed = true;
        });
        if (!changed) return false;
        trimResumes(r);
        saveResume(r);
        fire("resume");
        return true;
    }
    /* "Recently Watched": what you played lately, finished or not, the latest first (marks by hand left out) */
    function recentlyWatched(kind) {
        var r = resumes(), seen = {}, titles = {}, out = [];
        Object.keys(r).map(function (k) { return r[k]; }).filter(function (e) { return e && e.item && !e.manual; })
            .sort(function (a, b) { return b.at - a.at; }).forEach(function (e) {
                if (seen[e.item] || !merged) return;
                seen[e.item] = 1;
                var it = titleById(e.item);           // (2.3) or the title of that name in this playlist
                if (it && (kind === "series" ? it.kind !== "series" : kind === "movies" ? it.kind !== "movie" : false)) it = null;
                if (it && !isHidden(it) && firstOfTitle(it, titles)) out.push(it);
            });
        return out.slice(0, 80);
    }
    /* (2.0) The watch history (Settings > Privacy): one line per title, its last moment, the episode, finished or not */
    function history() {
        var r = resumes(), by = {};
        Object.keys(r).forEach(function (k) {
            var e = r[k];
            if (!e || !e.item || e.manual) return;
            var cur = by[e.item];
            if (!cur || e.at > cur.at) by[e.item] = { at: e.at, ep: e.epLabel ? String(e.epLabel).split(" · ")[0] : "", done: !!e.done };
        });
        return Object.keys(by).map(function (id) { var h = by[id]; h.item = titleById(id); return h; })
            .filter(function (h) { return h.item && !isHidden(h.item); }).sort(function (a, b) { return b.at - a.at; }).slice(0, 300);
    }
    // a title out of the history: where you were and its ticks
    function forgetHistory(item) {
        var r = resumes();
        Object.keys(r).forEach(function (k) { if (k === item.id || k.indexOf(item.id + "|") === 0 || (r[k] && r[k].item === item.id)) delete r[k]; });
        aliasKeys(item).forEach(function (k) { delete r[k]; });
        saveResume(r);
        fire("resume");
    }
    // all of it, but what you marked watched by hand
    function clearHistory() {
        var r = resumes();
        Object.keys(r).forEach(function (k) { if (r[k] && !r[k].manual) delete r[k]; });
        saveResume(r);
        fire("resume");
    }
    /* "Continue Watching": the last things started and not finished */
    function continueWatching(all) {
        var r = resumes(), out = [], f = forgotten();
        Object.keys(r).forEach(function (k) {
            var e = r[k];
            if (!e || !e.item || e.manual) return;
            if (f[e.item] && f[e.item] >= e.at) return;         // (2.4, #84) taken out after that (here or on another screen)
            // a series whose episode is over: its next episode waits here ("up next")
            if (!e.upNext && (e.pos < 60 || e.done || finished(e.pos, e.dur, !e.series && !e.ep))) return;
            var it = titleById(e.item);
            if (it && !isHidden(it)) out.push({ item: it, resume: it.id === e.item ? e : asHere(e, it), key: k });
        });
        var seen = {};
        out.sort(function (a, b) { return b.resume.at - a.resume.at; });
        if (all === true) return out;            // every line, the copies of a title too (clearContinue)
        return out.filter(function (x) { return firstOfTitle(x.item, seen); }).slice(0, 20);
    }
    /* One card per title: the same show in two categories of a playlist ("Dragon Ball Super" and "… [MULTI-SUB]", the
       M8 06/12) is one title, known by its TMDB page or its name and year; the first one met (the latest) stays */
    function firstOfTitle(it, seen) {
        var keys = [it.id, "v:" + it.kind + ":" + (it._vk || (it._vk = versionKey(it)))], m = null;
        try { m = TV.meta && TV.meta.known ? TV.meta.known(it) : null; } catch (e) {}
        if (m && m.tmdbId) keys.push("t:" + it.kind + ":" + m.tmdbId);
        if (keys.some(function (k) { return seen[k]; })) return false;
        keys.forEach(function (k) { seen[k] = true; });
        return true;
    }

    /* ---------- movies and series ---------- */
    /* The same title in several categories or qualities: one card, its versions behind it */
    // (2.0.3) joined: one flat text kept on each title, not three pieces held together (12 MB for 300,000 titles)
    function versionKey(x) { return [S.fold(x.title || x.name), x.year || ""].join(":"); }
    // kept on the title: folding its name again for every list it is in was most of a big account's start (2.0.3)
    function vkOf(x) { return x._vk || (x._vk = versionKey(x)); }
    /* (2.0) The k newest titles (by when they were added) that pass ok and test, in one pass, with preferMine's rule (the
       screen's language when 40 of them are): only the titles newer than the k-th kept so far are looked at closely.
       Sorting all 161,776 movies of a big playlist and checking each one took 0.3 to 1.7 s on an M8 at each opening. */
    function newest(items, ok, test, k) {
        var bufA = [], bufM = [], minA = -1, minM = -1, nMine = 0;
        function trim(buf) { buf.sort(function (p, q) { return (q.added || 0) - (p.added || 0); }); buf.length = k; return buf[k - 1].added || 0; }
        for (var i = 0; i < items.length; i++) {
            var x = items[i];
            if (test && !test(x)) continue;
            var a = x.added || 0, c = catOf(x), mine = c.lang === TV.lang || c.lang === "multi";
            var wantA = bufA.length < k || a > minA, wantM = mine && (bufM.length < k || a > minM), countM = mine && nMine < 40;
            if (!wantA && !wantM && !countM) continue;
            if (!ok(x)) continue;
            if (mine) nMine++;
            if (wantA) { bufA.push(x); if (bufA.length >= 2 * k) minA = trim(bufA); }
            if (wantM) { bufM.push(x); if (bufM.length >= 2 * k) minM = trim(bufM); }
        }
        var out = nMine >= 40 ? bufM : bufA;
        out.sort(function (p, q) { return (q.added || 0) - (p.added || 0); });
        return out.slice(0, k);
    }
    /* (2.0) "IMAX and Dolby": the titles whose name or category says IMAX, 70 mm, Dolby Vision, HDR10+, Atmos or DTS:X,
       one card per title, the newest first; kept until the catalog changes */
    var premiumMemo = {}, PREMIUM_RE = /\bimax\b|\b70 ?mm\b|\b(dolby[ ._-]?vision|dovi)\b|\bhdr10(\+|plus)|\batmos\b|\bdts[ ._:-]?x\b/i;
    function premiumTitles(kind, part, ok) {
        var sig = listGen + "|" + !!TV.pref("showAdult"), m = premiumMemo[kind];
        if (m && m.sig === sig && m.part === part) return m.list.slice();
        var list = part.items.filter(function (x) { var c = catOf(x); return PREMIUM_RE.test((x.name || "") + " " + (c.name || "")) && ok(x); })
            .sort(function (a, b) { return (b.added || 0) - (a.added || 0); });
        list = groupVersions(list);
        premiumMemo[kind] = { sig: sig, part: part, list: list };
        return list.slice();
    }
    var newestMemo = {};
    function newestKept(kind, id, part, ok, test) {
        var key = kind + ":" + id, m = newestMemo[key], sig = listGen + "|" + TV.lang + "|" + !!TV.pref("showAdult");
        if (m && m.sig === sig && m.part === part) return m.list.slice();
        var list = newest(part.items, ok, test, 300);
        newestMemo[key] = { sig: sig, part: part, list: list };
        return list.slice();
    }
    /* The version you chose on a title's page (4K, VOSTFR, another provider…) is the one shown and played next time */
    function versionPrefs() { return TV.load("prefVersion", {}) || {}; }
    function prefKey(x) { return (x.kind === "series" ? "s:" : "m:") + vkOf(x); }
    function preferVersion(x) {
        var p = versionPrefs(), keys = Object.keys(p);
        if (keys.length > 3000) keys.slice(0, keys.length - 3000).forEach(function (k) { delete p[k]; });
        delete p[prefKey(x)]; p[prefKey(x)] = x.id;
        TV.save("prefVersion", p);
        groupCache = {};
    }
    /* Without a choice of yours: a version you can listen to in your language, then the best quality the screen can show
       (4K only on a 4K screen), then dubbed in your language before MULTI. Before, the provider's first one: often HD when
       FHD or 4K was there.
       (2.1.3, #110) MULTI speaks your language too: "FR - FHD MULTI" before "FR - HD VF", "4K MULTI" before both. The
       language came first by so much that a VF in HD beat a MULTI in FHD or 4K */
    var uhdScreen = null;
    /* (2.4, #143) the screen's 4K as the player knows it (js/player.js TV.canUhd: an Android TV's own answer, a 4K picture
       that froze once); before, only Samsung's panel was asked and every Android TV counted as 4K */
    function uhdHere() {
        // (2.4) asked each time (player.js keeps its answer, and forgets it when 4K is turned off or on: TV.noUhd, TV.uhdOn);
        // kept here for the whole run, a 4K turned off still ranked the 4K versions first
        if (TV.canUhd) { try { return !!TV.canUhd(); } catch (e) { return true; } }
        if (uhdScreen === null) { try { uhdScreen = !global.webapis || !!global.webapis.productinfo.isUdPanelSupported(); } catch (e) { uhdScreen = true; } }
        return uhdScreen;
    }
    function versionScore(x, memo) {
        var c = catOf(x), text = (x.name || "") + " " + (c.name || "") + " " + (c.raw || "");
        var multi = c.lang === "multi" || /\bMULTI\b/i.test(text), sub = /\b(VOSTFR|VOST|VOSTA|SUBS?|VO)\b/i.test(text);
        // 2: you hear your language (dubbed, or MULTI); 1: subtitled, or no language said; 0: another language
        var hear = (c.lang === TV.lang && !sub) || multi ? 2 : c.lang === TV.lang || !c.lang ? 1 : 0;
        var q = /\b(4K|UHD|2160P?)\b/i.test(text) ? (uhdHere() ? 4 : 2.5) : /\b(FHD|1080P?)\b/i.test(text) ? 3 : /\b(SD|480P?|576P?)\b/i.test(text) ? 1 : 2;
        var score = hear * 100 + q * 10 + (c.lang === TV.lang && !sub ? 2 : 0) + TV.formatBonus(text) + TV.codecBonus(text);     // (2.0) Premium Formats First, (2.1.3) Video Format
        // (2.4) the one that played last time when the one before it did not: first among equals; the one that failed, last (3 days)
        var w = memo && memo[prefKey(x)];
        if (w) { if (w.ok === x.id) score += 5; if (w.bad && w.bad.indexOf(x.id) >= 0 && Date.now() - (w.at || 0) < 3 * 86400000) score -= 1000; }
        return score;
    }
    function bestVersion(list) {
        var best = list[0], bestScore = -1e9, memo = workedMemo();
        list.forEach(function (x) {
            var score = versionScore(x, memo);
            if (score > bestScore) { bestScore = score; best = x; }
        });
        return best;
    }
    /* (2.4, #143, Reddit) A title's versions in the order Play takes them: the one you chose in Versions, then the rules
       above (your language, then 4K where the screen shows it, then the one that played last time). The rows made from
       TMDB's lists (Trending, the genres, Top Picks, a person's films…) kept the first one found, the one of your
       language's category: "FR - HD" played when "4K MULTI" was there. */
    function rankVersions(list) {
        if (list.length < 2) return list;
        var pref = versionPrefs(), memo = workedMemo();
        return list.map(function (x, i) { return { x: x, s: (pref[prefKey(x)] === x.id ? 1e6 : 0) + versionScore(x, memo), i: i }; })
            .sort(function (a, b) { return (b.s - a.s) || (a.i - b.i); }).map(function (r) { return r.x; });
    }
    // what played and what did not when Play went from one version to the next by itself (js/detail.js play)
    function workedMemo() { return TV.load("verWorked", {}) || {}; }
    function versionWorked(item, okId, badIds) {
        var m = workedMemo(), k = prefKey(item), keys = Object.keys(m);
        if (keys.length > 500) keys.slice(0, keys.length - 500).forEach(function (x) { delete m[x]; });
        delete m[k];
        m[k] = { ok: okId, bad: (badIds || []).filter(function (id) { return id !== okId; }).slice(0, 6), at: Date.now() };
        TV.save("verWorked", m);
    }
    /* (2.0, #71) A version's quality and sound, from the same words bestVersion reads (its name, its category's):
       { res: 2160 | 1080 | 720 | 480 | 0 (not said), lang: its category's language ("" none, "multi"), sub: original
       version with subtitles (VOSTFR, VO…) }. Kept on the item: the filter asks it for every cover. */
    function versionInfo(x) {
        if (x._vi) return x._vi;
        var c = catOf(x), text = (x.name || "") + " " + (c.name || "") + " " + (c.raw || "");
        var res = /\b(4K|UHD|2160P?)\b/i.test(text) ? 2160 : /\b(FHD|1080P?)\b/i.test(text) ? 1080 : /\b(HD|720P?)\b/i.test(text) ? 720 : /\b(SD|480P?|576P?)\b/i.test(text) ? 480 : 0;
        return (x._vi = { res: res, lang: c.lang || "", sub: /\b(VOSTFR|VOST|VOSTA|SUBS?|VO)\b/i.test(text) });
    }
    /* (2.0, n°79) The badges of a cover: 4K when one of its versions is, and your language when your playlists mix
       languages and one of its versions speaks yours (a catalog all in French shows none: it would be on every cover) */
    var mixMemo = { gen: -1 };
    function langsMixed(lang) {
        if (mixMemo.gen === listGen && mixMemo.lang === lang) return mixMemo.on;
        var n = 0, mine = 0;
        if (merged) ["movies", "series"].forEach(function (k) { merged[k].cats.forEach(function (c) {
            if (!c.lang || c.media) return;
            var w = (merged[k].byCat[c.id] || []).length;
            n += w;
            if (c.lang === lang || c.lang === "multi") mine += w;
        }); });
        mixMemo = { gen: listGen, lang: lang, on: n > 50 && mine > 0 && mine / n < 0.85 };
        return mixMemo.on;
    }
    function badges(item) {
        var out = { uhd: false, lang: "" }, my = TV.pref("audioLang"), said = false;
        if (!item || !merged || (item.kind !== "movie" && item.kind !== "series")) return out;
        if (!my || my === "auto") my = TV.lang;
        [item].concat(item.versions || []).forEach(function (v) {
            if (!v || !v.cat) return;
            var vi = versionInfo(v);
            if (vi.res === 2160) out.uhd = true;
            if (!vi.sub && (vi.lang === my || vi.lang === "multi")) said = true;
        });
        if (said && my !== "orig" && langsMixed(my)) out.lang = my === "fr" ? "VF" : my.toUpperCase();
        return out;
    }
    // (2.0, #71) New with a filter: the 300 newest that fit it (not the 300 newest, then the few of them that fit)
    function newestFitting(kind, id, fit) {
        var part = merged && merged[kind];
        if (!part) return [];
        var adult = TV.pref("showAdult"), hid = anyHidden(), since = new Date().getFullYear() - 1;
        return groupVersions(newest(part.items, function (x) { return (adult || !catOf(x).adult) && (!hid || !isHidden(x)) && fit(x); },
                                    id === "new" ? function (x) { return x.year >= since; } : null, 300));
    }
    function groupVersions(list) {
        var seen = {}, out = [], pref = null;
        list.forEach(function (x) {
            var k = vkOf(x), g = seen[k];
            if (g) { g.versions.push(x); return; }
            seen[k] = { item: x, versions: [x] };
            out.push(seen[k]);
        });
        return out.map(function (g) {
            if (g.versions.length > 1) {
                pref = pref || versionPrefs();
                var want = pref[prefKey(g.item)], chosen = null;
                if (want) for (var i = 0; i < g.versions.length; i++) if (g.versions[i].id === want) { chosen = g.versions[i]; break; }
                g.item = chosen || bestVersion(g.versions);
            }
            g.item.versions = g.versions.length > 1 ? g.versions : null;
            return g.item;
        });
    }
    function itemsIn(kind, catId) { return catId === "top" || catId === "trend" || String(catId).indexOf("g:") === 0 ? itemsInRaw(kind, catId) : groupVersions(itemsInRaw(kind, catId)); }

    /* A title reduced for comparing, in any alphabet (Arabic, Cyrillic… are kept): no case, accents, spaces or punctuation */
    function titleKey(s) {
        s = String(s || "").toLowerCase();
        try { s = s.normalize("NFD").replace(/[\u0300-\u036f]/g, ""); } catch (e) {}
        return s.replace(/[\s\u0000-\u002f\u003a-\u0040\u005b-\u0060\u007b-\u00bf\u2000-\u206f]+/g, "");
    }

    /* An index of your movies and series by title (no accents, no case), built a slice at a time. It keeps a number per
       title (the hash of its key), not the key: with 400,000 titles the keys and their lists were 26 MB of the screen's
       memory, now about a quarter. A title found by its number is checked against the key (idxFind). */
    function keyHash(k) { var h = 2166136261; for (var i = 0; i < k.length; i++) { h ^= k.charCodeAt(i); h = Math.imul(h, 16777619); } return h | 0; }
    function idxFind(idx, k) {
        if (k.length < 2) return [];
        var v = idx.get(keyHash(k));
        if (v === undefined) return [];
        return (Array.isArray(v) ? v : [v]).filter(function (x) { return titleKey(x.title || x.name) === k; });
    }
    var idxCache = {}, idxWaiting = {};
    /* (2.0.1) memory short (js/core.js TV.memoryLow): the lists made from the catalog go, as when it changes; each one is
       made again the next time a page asks for it.
       (2.1.3) Not the index and the lists at each warning: a Changhong of 0.9 GB heard "critical" (15) more than 10 times
       in 3 minutes, threw them away each time and made them again at once for the page on screen (crash report #123),
       that work asking for more memory again. "Running low" (10): what is quick to make again, and the search forms
       (the biggest: some 15 MB for 290,000 titles) when Search is not on screen. "Critical" (15) or in the background:
       the index and the lists too, at most once every 3 minutes. */
    var droppedAt = 0;
    if (TV.onMemoryLow) TV.onMemoryLow(function (level) {
        var out = ["channel groups"];
        groupCache = {}; oldMovies = null; refIndex = null; catThemeCache = {};
        if (foldsMade && !(TV.shell && TV.shell.current && TV.shell.current() === "search")) { unfold(); out.push("search forms"); }
        if (level >= 15 && Date.now() - droppedAt > 3 * 60000) {
            droppedAt = Date.now();
            idxCache = {}; topLists = {}; genreLists = {}; trendLists = {};
            out.push("catalog lists");
        }
        return out.join(", ");
    });
    /* (2.1.3) A slow TV gets Light Mode at its next start (js/core.js TV.SLOW_BOX): how fast an index's first 40,000 titles
       are made, counting only its own slices (not what ran between them). In the crash reports' logs (whole time, other
       work included) a Shield makes some 52,000 a second, a Skyworth 34,000, the TCL Smart TV Pro of #125 7,600. Under
       15,000 at two starts in a row, or under 6,000 once: slow. A TV or a box only (no touch screen), once per start, and
       not when you turned Light Mode off. */
    var speedSeen = false;
    function speedOf(n, ms) {
        if (speedSeen || !TV.ANDROID || TV.TOUCH || TV.SMALL || TV.pref("lightMode") === "off" || n < 20000) return;
        speedSeen = true;
        var rate = Math.round(n * 1000 / Math.max(1, ms)), was = TV.load("slowBox", null) || {};
        var hits = rate < 15000 ? (was.hits || 0) + 1 : 0;
        if (rate < 6000 || hits >= 2) {
            TV.save("slowBox", { slow: true, rate: rate, at: Date.now() });
            TV.log("a slow TV: " + n + " titles indexed at " + rate + " a second (30,000 or more on most TVs): Light Mode from the next start (Settings > Display > Light Mode, Automatic)");
        } else if (hits) { TV.save("slowBox", { hits: hits, rate: rate, at: Date.now() }); TV.log("titles indexed at " + rate + " a second: a slow TV if the next start says the same"); }
        else if (was.hits) TV.drop("slowBox");
    }
    function titleIndex(kind) {
        if (idxCache[kind]) return Promise.resolve(idxCache[kind]);
        if (idxWaiting[kind]) return idxWaiting[kind];
        var t0 = Date.now(), g = vodGen;
        idxWaiting[kind] = new Promise(function (resolve) {
            var items = merged ? merged[kind].items : [], idx = new Map(), i = 0, busy = 0, timed = items.length >= 20000 && !speedSeen;
            (function step() {
                var stop = Math.min(items.length, i + 1500), s0 = Date.now();
                for (; i < stop; i++) {
                    var x = items[i], k = titleKey(x.title || x.name);
                    if (k.length < 2) continue;
                    var h = keyHash(k), v = idx.get(h);
                    if (v === undefined) idx.set(h, x); else if (Array.isArray(v)) v.push(x); else idx.set(h, [v, x]);
                }
                if (timed) { busy += Date.now() - s0; if (i >= Math.min(items.length, 40000)) { timed = false; speedOf(i, busy); } }
                if (i < items.length) { setTimeout(step, 0); return; }
                if (g === vodGen) { idxCache[kind] = idx; delete idxWaiting[kind]; }
                TV.log("index " + kind + ": " + items.length + " titles in " + (Date.now() - t0) + " ms" + (g === vodGen ? "" : " (an older catalog: not kept)"));
                resolve(idx);
            })();
        });
        return idxWaiting[kind];
    }
    /* A TMDB title your playlist doesn't have, when your Stremio addons have a stream for it that plays here
       (js/stremio.js asks them in the background): a card of its own, played from Stremio. The same object each time,
       and kept once played or put in My List, so Continue Watching and My List find it after a restart. */
    var virt = {}, virtKept = TV.load("virtItems", {}) || {};
    function virtualOf(kind, r, ask) {
        var S2 = TV.stremio, a = S2 && S2.account(), type = kind === "series" ? "series" : "movie";
        if (!a || !r || !r.id) return null;
        var known = S2.knownHas(type, r.id);
        if (known === null && ask) S2.wantHas(type, r.id);
        // (2.4, #144) not asked yet: shown as Stremio's app shows it, when one of your addons gives streams of this kind
        // (opening it asks them); left out once they said they don't have it
        if (known === false || (known === null && !(S2.mayPlay && S2.mayPlay(type)))) return null;
        var id = a.id + (type === "series" ? "|st" : "|mt") + r.id;
        if (virt[id]) return virt[id];
        var x = { src: a.id, kind: type, name: r.t || r.o, title: r.t || r.o, year: r.y || 0, poster: "", cat: a.id + ":tmdb", rating: 0, added: 0,
                  tmdb: String(r.id), _ref: { id: r.id, t: r.t, o: r.o, y: r.y }, virtual: true, id: id };
        if (type === "series") x.seriesId = "tmdb:" + r.id;
        else { x.sid = "tmdb:" + r.id; x.url = "stremio:" + a.id + ":movie:" + encodeURIComponent("tmdb:" + r.id); }
        virt[id] = x;
        return x;
    }
    function keepVirtual(id) {
        var x = virt[id];
        if (!x || virtKept[id]) return;
        var k = Object.keys(virtKept);
        if (k.length > 300) delete virtKept[k[0]];
        virtKept[id] = { src: x.src, kind: x.kind, name: x.name, title: x.title, year: x.year, tmdb: x.tmdb, seriesId: x.seriesId, sid: x.sid, url: x.url, _ref: x._ref,
                         poster: /^https?:/.test(x.poster || "") ? x.poster : undefined };          // (2.1.1) an addon's picture kept too
        TV.save("virtItems", virtKept);
    }
    function virtualById(id) {
        if (virt[id]) return virt[id];
        var k = virtKept[id];
        if (!k || !TV.stremio || !TV.stremio.account()) return null;
        var x = {}; Object.keys(k).forEach(function (f) { x[f] = k[f]; });
        x.id = id; x.virtual = true; x.poster = k.poster || ""; x.cat = x.src + ":tmdb"; x.rating = 0; x.added = 0;
        virt[id] = x;
        return x;
    }
    /* (2.1, #84) A title of your addons' own search (Cinemeta's, js/stremio.js search, shown by js/search.js): kept with
       TMDB's, so My List, Continue Watching and its resume point find it again by its id (keepVirtual, virtualById) */
    function addVirtual(x) {
        if (!x || !x.id) return x;
        if (virt[x.id]) return virt[x.id];
        x.virtual = true;
        virt[x.id] = x;
        return x;
    }
    /* TMDB titles (t: title, o: original title, y: year) found in your catalog, in the same order. With a Stremio account,
       the ones your playlist misses too when your addons play them (only: never, for hiding themes).
       (2.4) refs: if given, gets the ref of each title found, at the same place. x._ref is on the catalog's own title, so
       another list asked at the same time (Home's rows) changed it before the caller read it: Universes lost most of theirs. */
    var ASK_PER_LIST = 25;
    function findTitles(kind, list, only, refs) {
        return titleIndex(kind).then(function (idx) {
            var out = [], used = {}, asked = 0;
            list.forEach(function (r) {
                var kt = titleKey(r.t), ko = titleKey(r.o);
                var cands = idxFind(idx, kt).concat(ko !== kt ? idxFind(idx, ko) : []), hits = [];
                var later = [];
                cands.forEach(function (x) {
                    if (used[x.id]) return;
                    // (2.1.2) a series whose provider gives a later year (its last season, the day it was added): kept aside,
                    // taken when no copy of the right year is there
                    if (r.y && x.year && kind === "series" && x.year > r.y + 1 && !(r.id && x.tmdb && +x.tmdb !== +r.id)) { later.push(x); return; }
                    if (r.y && x.year && Math.abs(x.year - r.y) > 1) return;
                    // the provider says which TMDB title it is: another film of the same name is not this one (#61: Lady and
                    // the Tramp of 1955 opened the 2019 remake from its director's row)
                    if (r.id && x.tmdb && +x.tmdb !== +r.id) return;
                    used[x.id] = 1; hits.push(x);
                });
                if (!hits.length && later.length) later.forEach(function (x) { if (!used[x.id]) { used[x.id] = 1; hits.push(x); } });
                if (r.bad) return;          // (2.4, #135) a kids list's title for grown-ups (meta.js kidMerge): its copies taken, none shown
                if (!hits.length) {
                    if (only) return;
                    var v = virtualOf(kind, r, asked < ASK_PER_LIST);
                    if (TV.stremio && TV.stremio.knownHas(kind === "series" ? "series" : "movie", r.id) === null) asked++;
                    if (v && !used[v.id]) { used[v.id] = 1; out.push(v); if (refs) refs.push(r); }
                    return;
                }
                // (2.4, #143) the best version first (rankVersions): the rows keep the first one; before, your language's category
                rankVersions(hits).forEach(function (x) { x._ref = r; out.push(x); if (refs) refs.push(r); });
            });
            return out;
        });
    }

    /* A genre: its popular titles found in your catalog, one card per title */
    var genreLists = {}, genreLoading = {}, listSrc = {};
    function oneCardPerTitle(found) {
        var byRef = {}, reps = [];
        found.forEach(function (x) {
            var r = byRef[x._ref.id];
            if (!r) { byRef[x._ref.id] = x; x.versions = null; reps.push(x); return; }
            r.versions = r.versions || [r]; r.versions.push(x);
        });
        return reps;
    }
    function genreItems(kind, gid, quiet) {
        var k = kind + ":" + gid;
        if (genreLists[k]) return Promise.resolve(genreLists[k]);
        if (genreLoading[k]) return genreLoading[k];
        var g = vodGen;
        genreLoading[k] = TV.meta.genreTitles(kind === "movies" ? "movie" : "tv", gid).then(function (list) {
            listSrc["genre|" + k] = { kind: kind, list: list };
            return findTitles(kind, list).then(function (found) {
                if (g !== vodGen) return genreItems(kind, gid, quiet);                    // (2.1.2) the catalog changed meanwhile
                if (/^x:(kids|age)/.test(gid)) found.forEach(function (x) { kidKeys[hideKey(x)] = 1; });     // (2.0) a kids profile's titles
                genreLists[k] = oneCardPerTitle(found);
                delete genreLoading[k];
                TV.log("genre " + k + ": " + genreLists[k].length + " titles in the catalog");
                if (!quiet) fire("genre");
                return genreLists[k];
            });
        }).catch(function (e) { delete genreLoading[k]; TV.log("genre " + k + ": " + e.message); return []; });
        return genreLoading[k];
    }

    /* Classic Movies: EVERY movie of your catalog from 1975 or before (the year in its name, or the one the provider
       gives). The best-known ones first (TMDB's classics found in your catalog, which also brings the ones whose
       name has no year), then all the others, newest first. */
    var CLASSIC_UNTIL = 1975, oldMovies = null;
    function yearOf(v) { var y = parseInt(String(v || "").slice(0, 4), 10); return y > 1880 && y <= new Date().getFullYear() + 1 ? y : 0; }
    /* (2.1.2) Some providers give every title the same year: the day it was added or changed, not its own (all the series
       of 2026 on an iPhone's playlist). Shown under each card, and Top 100, the genres and the trends found none of them
       (TMDB's Breaking Bad of 2008 is not a series of 2026). For every kind of playlist (Xtream, Stalker): one year held
       by more than 60 % of the titles whose year came from the provider (not from their name) is left out.
       idx: the places in items of those titles */
    function dropAddedYear(items, idx, what) {
        if (idx.length < 50) return;
        var count = {}, best = 0, bestY = 0;
        idx.forEach(function (i) { var y = items[i].year; if (!y) return; count[y] = (count[y] || 0) + 1; if (count[y] > best) { best = count[y]; bestY = y; } });
        // only a recent year can be a day of adding: a playlist of old films kept by year stays as it is
        if (best <= idx.length * 0.6 || bestY < new Date().getFullYear() - 1) return;
        idx.forEach(function (i) { if (items[i].year === bestY) items[i].year = 0; });
        TV.log(what + ": " + best + " of " + idx.length + " say " + bestY + " (the day they were added, not their own year): left out");
    }
    TV.dropAddedYear = dropAddedYear;
    function classicMovies(part, ok) {
        var famous = genreLists["movies:x:classic"], seen = {}, out = [];
        if (!famous) genreItems("movies", "x:classic");
        (famous || []).forEach(function (x) {
            if (!ok(x)) return;
            out.push(x);
            (x.versions || [x]).forEach(function (v) { seen[v.id] = 1; });
        });
        if (!oldMovies) oldMovies = part.items.filter(function (x) { return x.year > 0 && x.year <= CLASSIC_UNTIL; });
        var rest = groupVersions(oldMovies.filter(function (x) { return !seen[x.id] && ok(x); }));
        rest.sort(function (a, b) { return (b.year - a.year) || (b.added - a.added); });
        return out.concat(rest);
    }

    /* Your Stremio addons play new titles of these lists: the lists are made again (in place, no "finding…" on screen) */
    function remakeLists() {
        var g = vodGen;
        Object.keys(listSrc).forEach(function (key) {
            var s = listSrc[key], parts = key.split("|"), what = parts[0], k = parts.slice(1).join("|");
            findTitles(s.kind, s.list).then(function (found) {
                if (g !== vodGen) return;
                if (what === "genre") genreLists[k] = oneCardPerTitle(found);
                else if (what === "trend") trendLists[k] = oneCardPerTitle(found);
                else if (what === "top") topLists[k] = oneCardPerTitle(found);
            });
        });
        setTimeout(function () { fire("genre"); fire("trend"); fire("top"); fire("virtual"); }, 400);
    }
    if (TV.stremio && TV.stremio.onHas) TV.stremio.onHas(remakeLists);

    /* "Top Rated": weighted by the number of votes (meta.js), found in your catalog */
    var topLists = {}, topLoading = {};
    function topRatedItems(kind) {
        if (topLists[kind]) return topLists[kind];
        if (!topLoading[kind] && TV.meta && TV.meta.enabled()) {
            topLoading[kind] = true;
            var g = vodGen;
            TV.meta.topRated(kind === "movies" ? "movie" : "tv").then(function (list) {
                var m = kind === "movies" ? 3000 : 1000, C = 7.0;
                list.forEach(function (r) { r.wr = (r.v * r.n + C * m) / (r.n + m); });
                list.sort(function (a, b) { return b.wr - a.wr; });
                listSrc["top|" + kind] = { kind: kind, list: list };
                return findTitles(kind, list).then(function (found) {
                    if (g !== vodGen) { fire("top"); return; }                         // (2.1.2) made again from the new catalog
                    // One card per title: its other versions (another language, 4K…) behind it
                    var byRef = {}, reps = [];
                    found.forEach(function (x) {
                        var r = byRef[x._ref.id];
                        if (!r) { byRef[x._ref.id] = x; x.versions = null; reps.push(x); return; }
                        r.versions = r.versions || [r]; r.versions.push(x);
                    });
                    topLists[kind] = reps;
                    topLoading[kind] = false;
                    TV.log("top rated " + kind + ": " + found.length + " in the catalog, from " + list.length + " TMDB titles");
                    fire("top");
                });
            }).catch(function (e) { topLoading[kind] = false; TV.log("top rated: " + e.message); });
        }
        return null;
    }
    /* "Trending": TMDB's titles of the week found in your catalog, in their order (most watched first) */
    var trendLists = {}, trendLoading = {};
    function trendingItems(kind) {
        if (trendLists[kind]) return trendLists[kind];
        if (!trendLoading[kind] && TV.meta && TV.meta.enabled()) {
            trendLoading[kind] = true;
            var g = vodGen;
            TV.meta.trending(kind === "movies" ? "movie" : "tv").then(function (list) {
                listSrc["trend|" + kind] = { kind: kind, list: list };
                return findTitles(kind, list).then(function (found) {
                    if (g !== vodGen) { fire("trend"); return; }                       // (2.1.2) made again from the new catalog
                    trendLists[kind] = oneCardPerTitle(found);
                    trendLoading[kind] = false;
                    TV.log("trending " + kind + ": " + trendLists[kind].length + " in the catalog, from " + list.length + " TMDB titles");
                    fire("trend");
                });
            }).catch(function (e) { trendLoading[kind] = false; TV.log("trending: " + e.message); });
        }
        return null;
    }
    function itemsInRaw(kind, catId) {
        var part = merged && merged[kind];
        if (!part) return [];
        var adult = TV.pref("showAdult"), hid = anyHidden();
        function ok(x) { return (adult || !catOf(x).adult) && (!hid || !isHidden(x)); }
        if (catId === "watched") return recentlyWatched(kind);
        if (catId === "recent") return newestKept(kind, "recent", part, ok, null);
        // New releases: recently added AND out this year or last year (an old title added today is not new)
        if (catId === "new") {
            var since = new Date().getFullYear() - 1;
            return newestKept(kind, "new", part, ok, function (x) { return x.year >= since; });
        }
        if (catId === "trend") {
            var tr = trendingItems(kind);
            return tr ? tr.filter(ok) : [];
        }
        if (catId === "g:x:classic" && kind === "movies") return classicMovies(part, ok);
        if (catId === "g:x:premium") return premiumTitles(kind, part, ok);
        if (String(catId).indexOf("g:") === 0) {
            var gl = genreLists[kind + ":" + catId.slice(2)];
            if (gl) return gl.filter(ok);
            genreItems(kind, catId.slice(2));
            return [];
        }
        if (catId === "top") {
            var top = topRatedItems(kind);
            if (top) return top.filter(ok).slice(0, 100);
            return [];                       // a second, while the list is being found
        }
        // (2.3) a title kept with another playlist: the one of that name here (once)
        if (catId === "mylist") { var seenL = {}; return myList().map(function (id) { var v = part.byId[id] || titleById(id); return v && (v.kind === "series") === (kind === "series") && !seenL[v.id] && (seenL[v.id] = 1) ? v : null; }).filter(Boolean); }
        if (catId === "all") return part.items.filter(ok);
        return hid ? (part.byCat[catId] || []).filter(ok) : (part.byCat[catId] || []);
    }
    function vodUrl(item, ep) {
        if (ep && ep.url) return ep.url;
        if (item.url) return item.url;
        var src = sourceOf(item);
        if (!src) return "";
        return ep ? xUrl(src, "series", ep.id, ep.ext || "mp4") : xUrl(src, "movie", item.sid, item.ext || "mp4");
    }
    function vodInfo(item) {
        var src = sourceOf(item);
        if (isMedia(src) && modOf(src) && item.kind === "movie") return Promise.resolve(modOf(src).info(item));
        if (!src || src.type !== "xtream" || item.kind !== "movie") return Promise.resolve(null);
        return xApi(src, "get_vod_info", "vod_id=" + item.sid).catch(function () { return null; });
    }
    /* A series' seasons and episodes: from the Xtream server, or the episodes found in the M3U */
    /* (2.3) each episode's season and number noted by its number: a resume point kept with another playlist finds it */
    function seriesInfo(item) {
        return seriesInfoOf(item).then(function (info) {
            var ss = info && info.seasons || {};
            Object.keys(ss).forEach(function (k) { (ss[k] || []).forEach(function (e) { if (e && e.id !== undefined) epNums[item.id + "|" + e.id] = [e.season, e.episode, item.id]; }); });
            return info;
        });
    }
    function seriesInfoOf(item) {
        if (item.eps) {
            var seasons = {};
            item.eps.forEach(function (e) { (seasons[e.season] = seasons[e.season] || []).push({ id: e.id, season: e.season, episode: e.episode, title: "", url: e.url, image: e.image }); });
            Object.keys(seasons).forEach(function (s) { seasons[s].sort(function (a, b) { return a.episode - b.episode; }); });
            return Promise.resolve({ seasons: seasons, info: {} });
        }
        var src = sourceOf(item);
        if (!src) return Promise.resolve({ seasons: {}, info: {} });
        if (src.type === "stalker" && TV.stalker) return TV.stalker.seriesInfo(src, item);
        if (isMedia(src) && modOf(src)) return modOf(src).seriesInfo(src, item);
        return xApi(src, "get_series_info", "series_id=" + item.seriesId).then(function (j) {
            var seasons = {};
            var eps = j && j.episodes || {};
            Object.keys(eps).forEach(function (s) {
                seasons[s] = (eps[s] || []).map(function (e) {
                    var inf = e.info || {};
                    return { id: e.id, season: parseInt(e.season || s, 10), episode: parseInt(e.episode_num, 10) || 0, title: epTitle(e.title, item), ext: e.container_extension || "mp4",
                             image: inf.movie_image || inf.cover_big || "", plot: inf.plot || inf.description || "", dur: parseInt(inf.duration_secs, 10) || 0, tmdb: inf.tmdb_id || "" };
                }).sort(function (a, b) { return a.episode - b.episode; });
            });
            return { seasons: seasons, info: j && j.info || {} };
        });
    }

    /* "Show - S01E02 - The Title" -> "The Title"; nothing left -> "" (the page says "Episode 2") */
    function epTitle(t, item) {
        t = String(t || "");
        var m = t.match(/S\d{1,2}\s*E\d{1,3}\s*[-:.]?\s*(.*)$/i);
        if (m) t = m[1];
        else if (item && (item.title || item.name) && t.toLowerCase().indexOf(String(item.title || item.name).toLowerCase()) === 0) t = t.slice(String(item.title || item.name).length);
        return t.replace(/^[\s\-:|.]+/, "").trim();
    }

    /* Each title's searchable form, made once and kept on it (#40: every letter typed folded the 174,000 titles of an
       account again, seconds each on a Fire TV 4K Max, and its keyboard froze). Made ahead, a slice at a time, when
       Search opens (prefold). */
    var foldsMade = false;         // (2.1.3) some titles have their searchable form (unfold lets them go)
    function folded(x) {
        var n = x.title || x.name, o = x.orig || "";
        if (x._fn !== n || x._fo !== o) { x._f = S.fold(n) + (o ? " " + S.fold(o) : ""); x._fn = n; x._fo = o; foldsMade = true; }      // a channel you renamed: found by both names
        return x._f;
    }
    var prefolding = null;
    function prefold() {
        if (prefolding || !merged) return;
        var lists = [merged.live.chans, merged.movies.items, merged.series.items], li = 0, i = 0, t0 = Date.now(), m = merged;
        var me = prefolding = {};
        (function slice() {
            if (prefolding !== me) return;                                 // let go (unfold): made again next time
            if (m !== merged) { prefolding = null; return; }               // a new catalog: started again next time
            var end = Date.now() + 25;
            while (li < lists.length && Date.now() < end) {
                var l = lists[li];
                for (var k = 0; k < 200 && i < l.length; k++) folded(l[i++]);
                if (i >= l.length) { li++; i = 0; }
            }
            if (li < lists.length) { setTimeout(slice, 0); return; }
            prefolding = null;
            TV.log("search ready: " + (lists[0].length + lists[1].length + lists[2].length) + " titles in " + (Date.now() - t0) + " ms");
        })();
    }
    /* The searchable forms let go (a big account's full refresh: its memory peak closed Samsung TVs, crash report
       #44 with 290,000 titles, and these forms are some 15 MB of it) */
    function unfold() {
        if (!merged) return;
        prefolding = null;
        foldsMade = false;
        [merged.live.chans, merged.movies.items, merged.series.items].forEach(function (l) {
            for (var i = 0; i < l.length; i++) if (l[i]._f) l[i]._f = l[i]._fn = l[i]._fo = undefined;
        });
    }
    /* (2.0) Every version of a title in your playlists, for its page: a title shown by a row that kept only one of them
       (Because You Watched, Recently Watched, a person's films…) still offers them all. The same name and year, as the
       categories group them; adult and hidden ones left out. The index is made once the screen is calm after a load. */
    var verIndex = null, verWarm = null;
    /* (2.0.3) a title alone in the index as itself, a list only for two versions or more: a list for each of 300,000
       titles was 50 MB of a big account's memory */
    function verAdd(ix, x) {
        var k = vkOf(x), had = ix.get(k);
        if (had === undefined) ix.set(k, x); else if (Array.isArray(had)) had.push(x); else ix.set(k, [had, x]);
    }
    function versionIndex(kind) {
        if (!merged) return new Map();
        verIndex = verIndex || {};
        if (verIndex[kind]) return verIndex[kind];
        var ix = new Map(), list = kind === "series" ? merged.series.items : merged.movies.items;
        for (var i = 0; i < list.length; i++) verAdd(ix, list[i]);
        return (verIndex[kind] = ix);
    }
    // (2.0.3) made once the screen is calm, in slices of about 12 ms (at once: 200 ms on a PC for 300,000 titles)
    function warmVersions(m) {
        var kinds = ["movie", "series"], n = 0, ix = null, i = 0;
        (function part() {
            if (!merged || merged.movies !== m.movies || merged.series !== m.series) return;      // (2.1.3) kept: goes on
            var t0 = Date.now();
            while (n < kinds.length) {
                verIndex = verIndex || {};
                if (verIndex[kinds[n]]) { n++; ix = null; continue; }
                var list = kinds[n] === "series" ? m.series.items : m.movies.items;
                if (!ix) { ix = new Map(); i = 0; }
                for (; i < list.length; i++) {
                    if ((i & 511) === 511 && Date.now() - t0 > 12) { setTimeout(part, 0); return; }
                    verAdd(ix, list[i]);
                }
                verIndex[kinds[n]] = ix; ix = null; n++;
            }
            shareIds(m);
        })();
    }
    function versionsOf(it) {
        if (!merged || !it) return [];
        var kind = it.kind === "series" ? "series" : "movie", adult = TV.pref("showAdult"), hid = anyHidden();
        var v = versionIndex(kind).get(it._vk || versionKey(it)), all = v === undefined ? [] : Array.isArray(v) ? v : [v];
        return all.filter(function (x) { return (adult || !catOf(x).adult) && (!hid || !isHidden(x)); });
    }

    function searchRun(q, limit) {
        q = S.fold(q);
        if (!q || !merged) return { live: [], movies: [], series: [] };
        var words = q.split(" "), adult = TV.pref("showAdult"), hid = anyHidden();
        function match(x) {
            var f = folded(x);
            for (var i = 0; i < words.length; i++) if (f.indexOf(words[i]) === -1) return false;
            return true;
        }
        /* (2.1) the closest titles first: the same title ("parrain": Le Parrain, its article left out), then the ones
           it begins, then a word that begins with it, then the rest; your language next, then the playlist's order.
           A title of the first two kinds is still looked for past the first 40 found (it was cut off after them).
           A folded text has no sign of a regular expression but + ("c++") */
        var max = limit || 40, esc = q.replace(/\+/g, "\\+"), ART = "(?:the|a|an|le|la|les|l|un|une|des|el|los|las|il|lo|gli|der|die|das|ein|eine|o|os|as|het|een) ";
        var STRONG = new RegExp("^(?:" + ART + ")?" + esc), SAME = new RegExp("^(?:" + ART + ")?" + esc + "$"), WORD = new RegExp("(?:^| )" + esc);
        function closeness(x) {
            var t = S.fold(x.title || x.name);
            return SAME.test(t) ? 0 : STRONG.test(t) ? 1 : WORD.test(t) ? 2 : 3;
        }
        function scan(arr, more) {
            var out = [], extra = 0;
            for (var i = 0; i < arr.length; i++) {
                var x = arr[i];
                if (out.length >= max && !more) break;
                if (!match(x) || !(adult || !catOf(x).adult) || (hid && isHidden(x))) continue;
                if (out.length < max) out.push(x);
                else if (extra < max && STRONG.test(x._f)) { out.push(x); extra++; }
            }
            return out;
        }
        var live = [], seen = {};
        scan(merged.live.chans).forEach(function (c) { if (!seen[c.key]) { seen[c.key] = 1; live.push(c); } });
        // your language first (then multi-language), the rest after, in the same order
        function mineFirst(list) {
            var rank = function (x) { var l = catOf(x).lang; return l === TV.lang ? 0 : (l === "multi" ? 1 : 2); };
            return list.map(function (x, i) { return [closeness(x), rank(x), i, x]; }).sort(function (a, b) { return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]; })
                       .map(function (r) { return r[3]; }).slice(0, max);
        }
        return { live: live, movies: mineFirst(groupVersions(scan(merged.movies.items, true))), series: mineFirst(groupVersions(scan(merged.series.items, true))) };
    }

    /* (beta) What search costs on real devices, to learn from the field whether big catalogs need more than the plain scan
       (a search index, a smaller memory form). Each search and each suggestion is timed; every 25, and when you leave
       Search, one line goes to the log (the lines of Settings > Send a Report and of crash reports): the number, the
       median and the worst time, those over 100 ms, the size of the catalog, the memory class, the heap where the
       engine tells it. Never what was typed, nor a title. */
    var PERF = {};
    function perfNote(kind, ms) {
        var p = PERF[kind] || (PERF[kind] = { win: [], total: 0, slow: 0 });
        p.win.push(ms); p.total++;
        if (ms > 100) p.slow++;
        if (p.win.length >= 25) perfFlush(kind);
    }
    function perfFlush(kind) {
        var kinds = kind ? [kind] : Object.keys(PERF);
        kinds.forEach(function (k) {
            var p = PERF[k];
            if (!p || !p.win.length) return;
            var w = p.win.slice().sort(function (a, b) { return a - b; }), over = w.filter(function (x) { return x > 100; }).length, mem = global.performance && global.performance.memory;
            var n = merged ? merged.live.chans.length + merged.movies.items.length + merged.series.items.length : 0;
            TV.log("perf " + k + ": " + w.length + " in this window, median " + Math.round(w[w.length >> 1]) + " ms, worst " + Math.round(w[w.length - 1]) + " ms, over 100 ms: " + over +
                   " (all since start " + p.total + ", " + p.slow + " slow); " + n + " titles" + (TV.SMALL ? ", little memory" : "") + (mem ? ", heap " + Math.round(mem.usedJSHeapSize / 1048576) + " MB" : ""));
            p.win = [];
        });
    }
    function now() { return global.performance && global.performance.now ? global.performance.now() : Date.now(); }
    function search(q, limit) {
        var t0 = now(), r = searchRun(q, limit);
        perfNote("search", now() - t0);
        return r;
    }

    /* The letters that follow what is typed, in the titles found: { letter: weight }, "space" for a word's end (Search
       Suggestions). Counted in the searchable forms (js/smart.js fold: accents and case gone, the original names too,
       whatever the language of the title), at the start of a word twice as much. Only the first titles found count. */
    function nextChars(q, limit) {
        var fq = S.fold(q), cnt = {};
        if (!fq || !merged) return cnt;
        if (/\s$/.test(q)) fq += " ";                      // fold() trims: the space just typed counts
        var t0 = now(), r = searchRun(q, limit || 80);
        [r.live, r.movies, r.series].forEach(function (l) {
            for (var i = 0; i < l.length; i++) {
                var t = folded(l[i]), at = t.indexOf(fq);
                while (at !== -1) {
                    var c = t.charAt(at + fq.length), w = at === 0 || t.charAt(at - 1) === " " ? 2 : 1;
                    if (c) { if (c === " ") c = "space"; cnt[c] = (cnt[c] || 0) + w; }
                    at = t.indexOf(fq, at + 1);
                }
            }
        });
        perfNote("suggest", now() - t0);
        return cnt;
    }

    /* Every channel whose variants' key is this name ("tf1"), all qualities and countries (voice: "mets TF1") */
    function channelsNamed(name) {
        if (!merged || !name) return [];
        var adult = TV.pref("showAdult"), hid = anyHidden();
        return merged.live.chans.filter(function (c) {
            return String(c.key || "").split(":").pop() === name && (adult || !catOf(c).adult) && (!hid || !isHidden(c));
        });
    }

    restoreThemes();            // the titles already known for your hidden themes, before anything is drawn
    TV.data = {
        loadKidTitles: loadKidTitles, kidCat: kidCat,
        history: history, forgetHistory: forgetHistory, clearHistory: clearHistory,
        // the User Agent you gave a playlist (Settings), for the requests and streams of its server
        uaOfHost: function (h) {
            var l = sources();
            for (var i = 0; i < l.length; i++) {
                var s = l[i];
                if (s.off || !s.ua) continue;
                // (2.1.3) its backup servers too
                var all = [s.server || s.url || ""].concat(s.backups || []);
                for (var j = 0; j < all.length; j++) { var m = /^https?:\/\/([^\/?#]+)/i.exec(String(all[j] || "")); if (m && m[1].toLowerCase() === h) return s.ua; }
            }
            return "";
        },
        sources: sources, ownInfo: ownInfo, addSource: addSource, removeSource: removeSource, updateSource: updateSource, normServer: normServer, xtreamFromUrl: xtreamFromUrl,
        servers: servers, serverInUse: baseOf, useServer: useServer, urlAgain: urlAgain,
        forProfile: forProfile, profileSrcs: profileSrcsHere, setProfileSrcs: setProfileSrcs,          // (2.4, #119)
        loadSource: loadSource, busy: function () { return busyN > 0; }, onBusy: function (fn) { busyFns.push(fn); }, finished: finished, start: start, refresh: refresh, prefold: prefold, nextChars: nextChars, perfFlush: perfFlush, big: function () { return Object.keys(cats).some(function (k) { return big(cats[k]); }); }, loadingOf: function (id) { return loading[id] || null; }, catalogOf: function (id) { return cats[id] || null; }, onChange: onChange, rebuild: rebuild, xAuth: xAuth, regroup: function () { groupCache = {}; },
        stillComing: function (id) { return !!behind[id]; },
        catalog: function () { return merged; },
        channelsIn: channelsIn, variantsOf: variantsOf, channelsNamed: channelsNamed, channel: channel, streamUrl: streamUrl, liveFormatOf: liveFormatOf, setLiveFormatAuto: setLiveFormatAuto, catOf: catOf, sourceOf: sourceOf,
        favIds: favIds, isFav: isFav, toggleFav: toggleFav, favChannels: favChannels, moveFav: moveFav, setFavs: setFavs,
        chanGroups: chanGroups, chanGroupOf: chanGroupOf, addChanGroup: addChanGroup, renameChanGroup: renameChanGroup, deleteChanGroup: deleteChanGroup, toggleChanGroup: toggleChanGroup, moveInChanGroup: moveInChanGroup,
        pushRecent: pushRecent, recentChannels: recentChannels,
        myList: myList, inMyList: inMyList, toggleMyList: toggleMyList, titleRef: titleRef, fromRef: fromRef,
        titleById: titleById, posInGroup: posIn, keepAllNames: keepAllNames,          // (2.3) found again by name
        setResume: setResume, resumeOf: resumeOf, continueWatching: continueWatching, isDone: isDone, watched: watched, markWatched: markWatched, recentlyWatched: recentlyWatched,
        forget: forget, badges: badges, clearContinue: clearContinue, finishEpisode: finishEpisode, resumeChanged: resumeChanged, syncResumes: syncResumes, serverHas: serverHas,
        ticksChanged: function () { fire("resume"); },          // (2.0) js/trakt.js: the ticks drawn again
        versionInfo: versionInfo, newestFitting: newestFitting, rankVersions: rankVersions, versionWorked: versionWorked,      // (2.4, #143)
        forgetGenre: function (kind, gid) { delete genreLists[kind + ":" + gid]; delete genreLoading[kind + ":" + gid]; },
        isHidden: isHidden, setHidden: setHidden, kidsPick: kidsPick, setKidsPick: setKidsPick, kidsChosen: kidsChosen, preferVersion: preferVersion, setCatOff: setCatOff, setGroupOff: setGroupOff, groupLabel: groupLabel, editData: editData, renameChannel: renameChannel, setChannelLogo: setChannelLogo, applyPhoneEdit: applyPhoneEdit, offGroups: offGroups, offCats: offCats, hiddenList: hiddenList, unhide: unhide, isChanHidden: isChanHidden, setChanHidden: setChanHidden, hiddenChanList: hiddenChanList, unhideChan: unhideChan, versionKey: versionKey,
        buildThemes: buildThemes, checkTheme: checkTheme, themesOn: themesOn, catNameHidden: catNameHidden,
        itemsIn: itemsIn, versionsOf: versionsOf, vodUrl: vodUrl, vodInfo: vodInfo, seriesInfo: seriesInfo, search: search,
        xApi: xApi, parseM3U: parseM3U, pack: pack, unpack: unpack, findTitles: findTitles, titleIndex: titleIndex, genreItems: genreItems, addVirtual: addVirtual, keepVirtual: keepVirtual,
        genreReady: function (kind, gid) { return !!genreLists[kind + ":" + gid]; }, topReady: function (kind) { return !!topLists[kind]; }
    };
})(window);
