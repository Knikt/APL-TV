/* A portal that stops answering (HTTP 502) while its catalog is read: js/stalker.js in a small world of its own.
   node tools/portal-check.js [app/js folder]. Time runs 2000 times faster. */
var fs = require("fs"), vm = require("vm"), path = require("path"), dir = process.argv[2] || path.join(__dirname, "..", "app", "js"), bad = 0;
// the real TV.oneScheme (js/core.js), for the files loaded alone here
const oneScheme = new Function("return " + /TV\.oneScheme = (function \(s\) \{.*\});/.exec(require("fs").readFileSync(require("path").join(__dirname, "../app/js/core.js"), "utf8"))[1])();
var CATS = 3, PAGES = 40, PER = 14, ALL = CATS * PAGES * PER, shows = null;
function world(down) {
    var w = { asked: 0, failed: 0, log: [], vt: 0 };
    var g = { console: console, JSON: JSON, Promise: Promise, Math: Math, Date: Date, encodeURIComponent: encodeURIComponent, decodeURIComponent: decodeURIComponent, Intl: Intl, clearTimeout: clearTimeout,
              setTimeout: function (f, ms) { return setTimeout(f, ms === 8000 ? 200 : Math.ceil((ms || 0) / 2000)); }, Image: function () {} };
    g.window = g; g.global = g; g.self = g; g.T = function (s, o) { return String(s).replace(/\{(\w+)\}/g, function (a, k) { return o && o[k]; }); };
    var store = {};
    g.TV = { oneScheme: oneScheme, log: function (s) { w.log.push(s); }, t: g.T, load: function (k, d) { return k in store ? store[k] : d; }, save: function (k, v) { store[k] = v; }, pref: function () {}, redact: function (s) { return s; }, player: { current: function () { return null; } }, clock: { zone: function () { return "Europe/Paris"; } }, data: {},
        helper: { ready: function () { return Promise.resolve(); }, sget: function (url) {
            var q = {}; url.split("?")[1].split("&").forEach(function (p) { var a = p.split("="); q[a[0]] = decodeURIComponent(a[1] || ""); });
            return new Promise(function (ok, no) { setTimeout(function () {
                function js(o) { ok(JSON.stringify({ js: o })); }
                if (q.action === "handshake") return js({ token: "t" });
                if (q.action === "get_profile") return js({ id: 1, status: 0 });
                if (q.action === "get_categories") return js(q.type === "vod" ? [1, 2, 3].map(function (i) { return { id: String(i), title: "Movies " + i }; }) : []);
                if (q.action === "get_all_channels") return js({ data: [{ id: "1", name: "One", cmd: "x", number: "1", tv_genre_id: "1", logo: "http://h/1.png" }] });
                if (q.action === "get_genres") return js([{ id: "1", title: "News" }]);
                if (q.action === "create_link") { if (shows) { shows.said.cmd = q.cmd; shows.said.series = q.series; } return js({ cmd: "ffmpeg http://h/play/" + q.series }); }
                if (q.action !== "get_ordered_list" || q.type !== "vod") return js({});
                if (q.search) { var k = +q.search.split(" ")[2]; return js({ data: shows && shows.found !== false ? [{ id: q.category + "_" + k, name: q.search, cmd: "/media/9.mpg", series: shows.series }] : [{ id: "0", name: "other", cmd: "x", series: [] }] }); }
                var c = +q.category, p = +q.p; w.asked++;
                if (down(w, c, p)) { w.failed++; var e = new Error("HTTP 502"); e.status = 502; return no(e); }
                var d = []; for (var i = 0; i < PER && p <= PAGES; i++) { var n = (p - 1) * PER + i; d.push({ id: c + "_" + n, name: "Film " + c + " " + n, cmd: "f" + n, added: new Date(1.79e12 - n * 36e5).toISOString().slice(0, 19).replace("T", " ") }); }
                if (shows && c === shows.c) d.forEach(function (x) { x.series = shows.series; x.cmd = "/media/9.mpg"; }); else d.forEach(function (x) { x.series = []; });
                js({ total_items: PAGES * PER, max_page_items: PER, data: d });
            }, 1); });
        } } };
    vm.createContext(g);
    ["smart.js", "stalker.js"].forEach(function (f) { vm.runInContext(fs.readFileSync(path.join(dir, f), "utf8"), g, { filename: f }); });
    w.TV = g.TV; w.g = g; return w;
}
function base() { return { live: { cats: [], chans: [] }, movies: { cats: [], items: [] }, series: { cats: [], items: [] }, failed: {} }; }
var src = { id: "s1", name: "P", type: "stalker", portal: "http://h/c/", mac: "00:1A:79:00:00:01" };
function load(w, prev) { var pr = function () {}; pr.share = function () {}; return w.TV.stalker.load(src, pr, base(), null, false, prev || null, prev || null); }
function uniq(l) { var s = {}; l.forEach(function (x) { s[x.id] = 1; }); return Object.keys(s).length; }
function join(prev, out) { return { live: out.live, movies: { cats: out.movies.cats, items: out.movies.items.concat(prev.movies.items) }, series: { cats: [], items: [] }, tail: out.tail }; }
function is(what, ok, more) { if (!ok) bad++; console.log((ok ? "ok   " : "BAD  ") + what + (more ? "  (" + more + ")" : "")); }
(async function () {
    var w, a, b, c, st;
    w = world(function () { return false; }); a = await load(w); is("a portal that works: every title", uniq(a.movies.items) === ALL, a.movies.items.length + " of " + ALL + ", " + w.asked + " requests");
    // down a while (60 ms here, two minutes for it), then back
    st = 0; w = world(function (o) { if (o.asked === 40) st = Date.now(); return !!st && Date.now() - st < 60; }); a = await load(w);
    is("down two minutes in the middle, then back: every title", uniq(a.movies.items) === ALL, a.movies.items.length + " of " + ALL + ", " + w.failed + " failed requests"); is("  and no title twice", uniq(a.movies.items) === a.movies.items.length);
    // down for good, then a refresh once it is back
    var dead = true; w = world(function (o) { return dead && o.asked > 40; }); a = await load(w);
    is("down for good: it stops asking", w.failed < 60, w.failed + " failed requests"); console.log("      log: " + w.log.filter(function (l) { return /page|portal/.test(l); }).slice(-4).join(" | ").slice(0, 420)); is("  the log is not filled", w.log.filter(function (l) { return /HTTP 502/.test(l); }).length < 12, w.log.filter(function (l) { return /HTTP 502/.test(l); }).length + " lines");
    dead = false; b = join(a, await load(w, a)); is("  the next refresh brings the rest", uniq(b.movies.items) === ALL, uniq(b.movies.items) + " of " + ALL);
    // down during that refresh, then a third one
    dead = true; w = world(function (o) { return dead && o.asked > 40; }); a = await load(w); w.asked = 0; b = join(a, await load(w, a)); var n2 = uniq(b.movies.items); dead = false;
    c = join(b, await load(w, b)); is("down again during the refresh: the one after still brings the rest", uniq(c.movies.items) === ALL, n2 + " then " + uniq(c.movies.items) + " of " + ALL);
    // a few pages that never come, the portal fine otherwise
    w = world(function (o, k, p) { return k === 2 && (p === 7 || p === 21); }); a = await load(w); is("two pages that never come: all the others", uniq(a.movies.items) === ALL - 2 * PER, uniq(a.movies.items) + ", " + w.failed + " failed requests"); is("  not asked for ever", w.failed <= 8);
    // one page that fails, then comes
    var once = 0; w = world(function (o, k, p) { return k === 1 && p === 9 && ++once <= 2; }); a = await load(w); is("a page that failed twice, then comes: every title", uniq(a.movies.items) === ALL, uniq(a.movies.items) + " of " + ALL);
    // an older portal: its shows are among the movies, told by their list of episodes only, one link for all of them
    var said = {}, day = [], show = null; for (var e = 1; e <= 412; e++) if (e !== 300) day.push(String(e));
    w = world(function () { return false; }); shows = { c: 2, series: day, said: said }; a = await load(w); show = a.series.items[0];
    is("shows filed as movies: in Series", a.series.items.length === PAGES * PER && a.movies.items.length === ALL - PAGES * PER, a.series.items.length + " series, " + a.movies.items.length + " movies");
    is("  small in memory", JSON.stringify(show).length < 420, JSON.stringify(show).length + " letters for 411 episodes");
    w.TV.data = w.TV.data || {}; w.TV.data.sources = function () { return [src]; };
    var info = await w.TV.stalker.seriesInfo(src, show), eps = info.seasons[1] || []; is("  every episode, the one it lacks left out", eps.length === 411 && eps[298].episode === 299 && eps[299].episode === 301, eps.length + " episodes");
    shows.series = day.concat("413"); info = await w.TV.stalker.seriesInfo(src, show); is("  tomorrow's episode, without reading the portal again", info.seasons[1].length === 412, info.seasons[1].length + " episodes");
    shows.found = false; info = await w.TV.stalker.seriesInfo(src, show); is("  a portal that does not search: the ones from before", info.seasons[1].length === 412); shows.found = true;
    is("  an episode's link is asked with its number", await w.TV.stalker.resolve(eps[4].url) === "http://h/play/5" && said.cmd === "/media/9.mpg" && said.series === "5", JSON.stringify(said));
    shows = null; w = world(function () { return false; }); a = await load(w); shows = { c: 2, series: day, said: said }; c = await load(w, a); is("  taken for movies before: told, to be read whole once", c.asFilms > 0, c.asFilms + " seen"); shows = null;
    // an episode whose video server refuses every MAG way (report J19OZF): the players' names, a new link each time, and the one let in kept
    for (var letIn of ["MAG", "VLC", "", "404"]) {
        shows = null; w = world(function () { return false; }); var links = 0, asked2 = [], store2 = {}, T2 = w.TV, h2 = T2.helper, was2 = h2.sget;
        T2.data = { sources: function () { return [src]; } }; T2.load = function (k, d) { return k in store2 ? store2[k] : d; }; T2.save = function (k, v) { store2[k] = v; }; T2.playerNames = function () { return ["VLC/3", "okhttp/4"]; };
        h2.sget = function (url) { return /get_ordered_list/.test(url) ? Promise.resolve(JSON.stringify({ js: { data: [{ id: "77", cmd: "http://v/own/abc" }] } })) : /create_link/.test(url) ? Promise.resolve(JSON.stringify({ js: { cmd: /file_77/.test(decodeURIComponent(url)) ? "ffmpeg http://v/link/" + (++links) : "" } })) : was2.apply(h2, arguments); };
        h2.relay = function (u, id, hd) { return Promise.resolve("px|" + u + "|" + hd["User-Agent"]); };
        w.g.XMLHttpRequest = function () { var x = this; x.open = function (m, u) { x.u = u; }; x.abort = function () {}; x.send = function () { asked2.push(x.u); setTimeout(function () { x.readyState = 2; x.status = letIn && /link/.test(x.u) && x.u.indexOf(letIn) > 0 ? 206 : letIn === "" ? 403 : 404; x.onreadystatechange(); }, 0); }; };
        var ep = "stalker:s1:vodep:5:1:2:x:vod", got = await T2.stalker.resolve(ep).catch(function (e) { return "said|" + e.message; }), n1 = asked2.length, name = got.split("|")[2]; asked2.length = 0; var got2 = await T2.stalker.resolve(ep).catch(function (e) { return "said|" + e.message; });
        if (letIn === "MAG") is("a video let in for a MAG box: nothing more is asked", /MAG/.test(name) && n1 === 1 && !store2.portalVid, n1 + " asked, " + name.slice(0, 40));
        // (3.9, #261) every link answered 404: not played for 2 minutes. (3.9.4) The TV's own player has one try with a link as the portal made it, and what to say if it fails
        else if (letIn === "404") {
            is("a video answered 404 to everybody: one try by the TV's own player, the 404 to say if it fails", /^http:\/\/v\/link\/\d+$/.test(got) && got !== got2 && T2.stalker.last(got2).indexOf("404") > 0 && !T2.stalker.last("http://v/link/1") && n1 < 30, n1 + " asked, " + got);
            T2.stalker.lastWas(ep, true); asked2.length = 0; got = await T2.stalker.resolve(ep);
            is("  it played there: at the first 404 the next time", asked2.length === 1 && /^http:/.test(got), asked2.length + " asked");
            T2.stalker.lastWas(ep, false); asked2.length = 0; got = await T2.stalker.resolve(ep);
            is("  it did not: every way again", asked2.length === n1 && !Object.keys(store2.portalOwn || {}).length, asked2.length + " asked");
        }
        else if (letIn) { is("refused to a MAG box, let in as VLC: played as VLC, with a new link", name === "VLC/3" && +got.split("|")[1].split("/").pop() === links - 2, n1 + " asked, " + got); is("  kept for this portal: asked first the next time", asked2.length === 1 && got2.split("|")[2] === "VLC/3", asked2.length + " asked"); }
        else is("refused to everybody: it says so, and ends", w.log.some(function (l) { return /every way to this video was refused/.test(l); }) && /^px/.test(got) && n1 < 30, n1 + " asked");
        if (!letIn) console.log("      log: " + w.log.filter(function (l) { return /a link |no link|as VLC/.test(l); }).slice(0, 5).join(" | "));
    }
    // (3.9.4, #261) a Flussonic list answered 404 under the portal's link: the file's own address with the portal's key, then the list's usual name. On a TV through its helper; on Android asked again after the player's 404
    for (var how of ["own", "index", "none"]) for (var droid of [false, true]) {
        shows = null; w = world(function () { return false; }); var T3 = w.TV, h3 = T3.helper, was3 = h3.sget, key = 0, seen3 = [], store3 = {};
        var says = function (u) { return (how === "own" && /\/own\/video\.m3u8\?token=/.test(u)) || (how === "index" && /\/made\/index\.m3u8\?token=/.test(u)) ? 200 : /token=/.test(u) ? 404 : 403; };
        T3.ANDROID = droid; T3.data = { sources: function () { return [src]; } }; T3.load = function (k, d) { return k in store3 ? store3[k] : d; }; T3.save = function (k, v) { store3[k] = v; }; T3.playerNames = function () { return ["VLC/3"]; };
        h3.sget = function (url) { if (/^http:\/\/v\//.test(url)) { seen3.push(url); var st3 = says(url), e3 = new Error("HTTP " + st3); e3.status = st3; return st3 === 200 ? Promise.resolve("#EXTM3U") : Promise.reject(e3); }
            return /get_ordered_list/.test(url) ? Promise.resolve(JSON.stringify({ js: { data: [{ id: "77", cmd: "http://v/own/video.m3u8" }] } })) : /create_link/.test(url) ? Promise.resolve(JSON.stringify({ js: { cmd: /file_77/.test(decodeURIComponent(url)) ? "ffmpeg http://v/made/video.m3u8?token=" + (++key) : "" } })) : was3.apply(h3, arguments); };
        h3.relay = function (u) { return Promise.resolve("px|" + u); };
        w.g.XMLHttpRequest = function () { var x = this; x.open = function (m, u) { x.u = u; }; x.abort = function () {}; x.send = function () { setTimeout(function () { x.readyState = 2; x.status = says(x.u); x.onreadystatechange(); }, 0); }; };
        var ep3 = "stalker:s1:vodep:5:1:2:x:vod", ask3 = function () { return T3.stalker.resolve(ep3).catch(function (e) { return "said|" + e.message; }); }, got3 = await ask3(), nm = (droid ? "Android" : "a TV") + ", " + how + ": ";
        if (droid) { is(nm + "the first time, the portal's link as before", got3 === "http://v/made/video.m3u8?token=1" && !seen3.length, got3); is("  its 404 is looked at once", T3.stalker.missing(ep3) === true && T3.stalker.missing(ep3) === false && !T3.stalker.missing("http://x/a.mp4") && !T3.stalker.missing("stalker:s1:itv:5")); got3 = await ask3(); }
        else is(nm + "never asked to look (Android only)", T3.stalker.missing(ep3) === false);
        is(nm + (how === "none" ? "the 404 is said" : "the address that answers plays"), how === "own" ? /^(px\|)?http:\/\/v\/own\/video\.m3u8\?token=\d+$/.test(got3) : how === "index" ? /^(px\|)?http:\/\/v\/made\/index\.m3u8\?token=\d+$/.test(got3) : droid ? /^said\|.*404/.test(got3) : T3.stalker.last(got3).indexOf("404") > 0, got3);
        var told3 = w.log.filter(function (l) { return /letters, the first|same address/.test(l); }); is("  the log tells how the two addresses differ, without them", told3.length > 0 && !/v\/|own\/|token=/.test(told3.join(" ")), told3[0]);
    }
    console.log(bad ? bad + " BAD" : "ALL GOOD"); process.exit(bad ? 1 : 0);
})().catch(function (e) { console.log("BAD  " + e.stack); process.exit(1); });
