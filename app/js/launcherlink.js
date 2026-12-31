/* ============================================================
   launcherlink.js: APL TV and APL Launcher on the same screen.

   The contract is docs/launcher-link.md. From here to the launcher:
     - "link": what plays, the alerts to come (reminders, the matches of
       your teams, an invitation to watch together), the sleep timer and,
       when they are shared, the profiles;
     - "find": the names of the channels, movies and series, for the
       launcher's Search. Built in small steps, when nobody is pressing keys.
   From the launcher, with each opening ("launcher"): its language, its
   clock, Reduce Motion (Follow APL Launcher, asked once), its sleep timer
   and its profiles (shared only after a yes there).
   Nothing of this runs on a screen where no launcher that knows it opened
   APL TV in the last 60 days. No address of a provider, no login and no
   account is ever written: titles, pictures and the ids to open them (made
   from the playlist's own number here and a sum, never its address). A
   picture kept on the provider's own server goes as the picture itself.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, T = TV.t, D = TV.data, A = TV.ANDROID && global.APLAndroid;
    var KEEP = 60 * 86400000, LINK_MAX = 24000, FIND_EVERY = 3 * 3600000, TICK = 4000, ALERTS = 12, AHEAD = 36 * 3600000, HANDOFF = 3 * 3600000;
    // what the launcher last said: { at, id, look, alerts, share, sleepSet }, the launcher's profiles already made here once
    var st = TV.load("launcherLink", null) || {};
    var can = A ? typeof A.link === "function" : !!(TV.TIZEN || TV.WEBOS) && !!TV.helper;
    var picked = false, sent = "", findSig = "", findBusy = false, findAt = 0, askTries = 0;

    function save() { TV.save("launcherLink", st); }
    function seen() { return st.at > 0 && Date.now() - st.at < KEEP; }
    function on() { return can && seen() && !!D.catalog(); }
    function txt(v, n) { return String(v === undefined || v === null ? "" : v).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim().slice(0, n); }

    /* ---------- pictures ----------
       A picture's address may say whose playlist this is: the provider's own server, a login, a MAC. Such an address never
       goes to the launcher (nothing instead, or the picture itself drawn small: drawnOf). */
    var PUBLIC = /(^|\.)(githubusercontent\.com|github\.(io|com)|jsdelivr\.net|imgur\.com|ibb\.co|wikimedia\.org|tmdb\.org|espncdn\.com)$/i;
    var priv = null, privAt = 0, drawn = {}, drawing = {}, drawnN = 0;
    // "logo.provider.tv" and "line.provider.tv": the same people. An address in numbers: whole
    function siteOf(u) {
        var m = /^(?:https?:)?\/\/(?:[^\/?#]*@)?([^\/?#:]+)/i.exec(String(u || "").trim()), h = m ? m[1].toLowerCase() : "", l = h.split(".");
        if (!h || /^[\d.]+$/.test(h) || l.length < 3) return h;
        return l.slice(l[l.length - 1].length === 2 && l[l.length - 2].length <= 3 ? -3 : -2).join(".");
    }
    function secrets() {
        if (priv && Date.now() - privAt < 60000) return priv;
        priv = { sites: {}, words: [] }; privAt = Date.now();
        D.sources().forEach(function (s) {
            [s.url, s.server, s.portal, s.epg].concat(s.backups || []).join(" ").split(/[\s,|]+/).forEach(function (u) { var h = siteOf(u); if (h && !PUBLIC.test(h)) priv.sites[h] = 1; });
            [s.user, s.pass, s.mac, s.token, s.key].forEach(function (w) { w = String(w || ""); if (w.length > 3) priv.words.push(w, encodeURIComponent(w)); });
        });
        return priv;
    }
    function login(u) {
        return /\/\/[^\/]*@|[?&](user(name)?|pass(word)?|mac|token|auth|api_?key|x-[a-z]+-token)=/i.test(u) || secrets().words.some(function (w) { return u.indexOf(w) >= 0; });
    }
    function safe(u) { u = String(u || ""); return /^https?:\/\/[^\s'"<>]+$/i.test(u) && !login(u) && !secrets().sites[siteOf(u)] ? u : ""; }
    function pic(u) { u = safe(u); return u.length < 260 ? u : ""; }
    // the picture itself, small, from APL TV's own picture cache: "" until it is drawn (what waits for it is sent again then)
    function drawnOf(u, wide) {
        var k = (wide ? "w" : "l") + u;
        if (drawn[k] !== undefined) return drawn[k];
        if (drawing[k] || !/^https?:\/\//i.test(u) || !(TV.imgcache && TV.imgcache.on())) return "";
        drawing[k] = 1;
        function end(v) { delete drawing[k]; if (drawnN++ > 40) { drawn = {}; drawnN = 1; } drawn[k] = v; if (v) { sent = ""; if (TV.pushShelf) TV.pushShelf(); } }
        TV.imgcache.get(u, function (blob) {
            if (!blob) { end(""); return; }
            var im = new Image();
            im.onerror = function () { end(""); };
            im.onload = function () {
                try {
                    // a logo as large as its limit allows (240 wide, then smaller)
                    var sizes = wide ? [320, 240] : [240, 184, 136, 96], most = wide ? 14000 : 5000, i, W, H, r, w, h, v = "", c = document.createElement("canvas");
                    for (i = 0; i < sizes.length; i++) {
                        W = sizes[i]; H = Math.round(W * (wide ? 9 / 16 : 0.7));
                        r = wide ? Math.max(W / im.width, H / im.height) : Math.min(W / im.width, H / im.height, 1);
                        w = Math.max(1, Math.round(im.width * r)); h = Math.max(1, Math.round(im.height * r));
                        c.width = wide ? W : w; c.height = wide ? H : h;
                        c.getContext("2d").drawImage(im, wide ? (W - w) / 2 : 0, wide ? (H - h) / 2 : 0, w, h);
                        v = c.toDataURL(wide ? "image/jpeg" : "image/webp", 0.72);
                        if (v.length < most) break;
                    }
                    end(v.length < most ? v : "");
                } catch (e) { end(""); }
            };
            im.src = blob;
        });
        return "";
    }
    function shown(u, wide) { return pic(u) || (u ? drawnOf(String(u), wide) : ""); }
    /* The Top Shelf's lists as they leave APL TV (js/app.js pushShelf). A launcher from before the link knows no drawn
       picture: it keeps the addresses it always had, but never one with a login in it. */
    function clean(o) {
        var c = JSON.parse(JSON.stringify(o)), strict = seen(), left = 34000;
        function fix(x, key, wide, draw) {
            var u = x && x[key], v;
            if (!u || safe(u)) return;
            if (!strict) { if (login(u)) x[key] = ""; return; }
            v = draw && left > 0 ? drawnOf(u, wide) : "";
            left -= v.length;
            x[key] = v;
        }
        fix(c.lastChannel, "logo", 0, 1); fix(c.lastChannel, "image", 1, 1);
        (c.continueWatching || []).forEach(function (x, i) { fix(x, "image", 1, i < 2); fix(x, "poster", 0, 0); });
        (c.channels || []).forEach(function (x, i) { fix(x, "logo", 0, i < 6); fix(x, "image", 1, 0); });
        (c.recentlyWatched || []).forEach(function (x) { fix(x, "poster", 0, 0); });
        return c;
    }
    function age(v) { return [7, 12, 15].indexOf(+v) >= 0 ? +v : 0; }
    function who() { var p = TV.profiles.current(); return { id: p.id, name: txt(p.name, 40), launcher: txt(p.launcher, 12), kid: age(p.kid) }; }
    function adult(x) { try { return !!(D.catOf(x) || {}).adult; } catch (e) { return false; } }

    /* ---------- the launcher's words, with an opening ---------- */
    // before the profile is chosen (js/app.js launcherProfile): people shared by the launcher exist here then
    function read(m) {
        var l = null;
        // a launcher from before the link: known all the same (Settings doesn't say it is missing)
        if (m && m.profile && !(Date.now() - (st.any || 0) < 86400000)) { st.any = Date.now(); save(); }
        if (!m || !m.launcher) return null;
        try { l = JSON.parse(String(m.launcher).slice(0, 8000)); } catch (e) {}
        if (!l || typeof l !== "object" || !(l.v >= 2)) return null;
        st.at = Date.now();
        st.id = /^[A-Za-z0-9._-]{3,80}$/.test(String(l.id || "")) ? String(l.id) : "";
        st.alerts = l.alerts !== 0;
        st.share = l.share === 1;
        picked = l.picked === 1;
        if (l.look && typeof l.look === "object") st.look = { lang: /^[a-z]{2}(-[a-z]{2,4})?$/.test(l.look.lang) ? l.look.lang : "", clock24: l.look.clock24 !== false, reduceMotion: l.look.reduceMotion === true };
        if (st.share && Array.isArray(l.people)) try { people(l.people); } catch (e) { TV.log("launcher: profiles: " + e.message); }
        // the timer chosen last, there or here, is the one of both
        if (+l.sleepSet > (st.sleepSet || 0) && TV.osd.sleep) {
            st.sleepSet = +l.sleepSet;
            TV.osd.sleep.follow(+l.sleepAt > Date.now() ? +l.sleepAt : 0);
        }
        save();
        if (st.follow === true) follow();
        sent = "";
        return st;
    }

    /* ---------- one household ----------
       The launcher's profiles: found by the launcher's number, then by the same name; the first one is the first one
       here. One made there is made here once (deleted here, it does not come back). The last change wins. */
    function people(list) {
        var made = st.made || (st.made = {}), times = st.times = {}, ages = st.ages || (st.ages = {});
        list.slice(0, 12).forEach(function (x) {
            var id = x && /^p[0-9]{1,4}$/.test(x.id) ? x.id : "", name = txt(x && x.name, 40), l = TV.profiles.list(), p = null, fix = {}, t = +(x && x.t) || 0, before;
            if (!id) return;
            times[id] = t;
            before = ages[id] || 0; ages[id] = age(x.kid);
            function first(fn) { for (var i = 0; !p && i < l.length; i++) if (fn(l[i], i)) p = l[i]; }
            first(function (y) { return y.launcher === id; });
            first(function (y) { return x.tv && y.id === x.tv && !y.launcher; });
            first(function (y) { return name && !y.launcher && String(y.name || "").toLowerCase() === name.toLowerCase(); });
            first(function (y, i) { return id === "p1" && i === 0 && !y.launcher; });
            var color = /^#[0-9a-f]{6}$/i.test(x.color || "") ? x.color : "", face = /^e:/.test(x.pic || "") && x.pic.length < 12 ? x.pic : "";
            if (!p) {
                if (made[id] || !name || !TV.profiles.canAdd()) return;
                p = TV.profiles.add({ name: name, color: color || undefined, launcher: id, kid: age(x.kid) || undefined });
                TV.profiles.update(p.id, { pic: face || null, t: t || Date.now() });
                made[id] = 1;
                TV.log("launcher: profile " + p.id + " made from " + id);
                return;
            }
            made[id] = 1;
            if (p.launcher !== id) fix.launcher = id;
            // a kids age set in the launcher always holds here. One set here only is never lost to a launcher that did not know
            // it (a name changed there later): the launcher takes it. Set there, it is raised or taken off there
            if (age(x.kid) && (!age(p.kid) || age(x.kid) < age(p.kid))) fix.kid = age(x.kid);
            if (t > (p.t || 0)) {
                if (name && name !== p.name) fix.name = name;
                if (color && color !== p.color) fix.color = color;
                if (before && age(x.kid) !== age(p.kid)) fix.kid = age(x.kid) || null;
                // (a photo chosen here stays: the launcher has faces only)
                if (face && face !== p.pic && !/^i:/.test(p.pic || "")) fix.pic = face;
                fix.t = t;
            }
            if (Object.keys(fix).length) TV.profiles.update(p.id, fix);
        });
    }
    // the profile changed here after the launcher's own: what an opening says of it is older (js/app.js launcherProfile)
    function newer(p) { return !!(st.share && p && p.t > ((st.times || {})[p.launcher] || 0)); }

    /* ---------- the same look ----------
       Language, 12 or 24 hours, Reduce Motion, laid over APL TV's own (js/core.js followLook), which are back as they were when
       it is turned off. */
    // the launcher's language when APL TV has it ("" otherwise: Malay)
    function langHere(l) { return l && (l === "en" || TV.langFor(l) === l) ? l : ""; }
    function laid() {
        var k = st.look, o = { timeFormat: k.clock24 ? "24" : "12", reduceMotion: k.reduceMotion }, l = langHere(k.lang);
        // Portuguese of Portugal, Catalan or Traditional Chinese here, the launcher in the same family: this one says more
        if (l) o.language = l !== TV.langKey && TV.langKey.split("-")[0] === l ? TV.langKey : l;
        return o;
    }
    function differs() {
        if (!st.look) return false;
        var o = laid();
        return (o.language && o.language !== TV.langKey) || (TV.pref("timeFormat") !== "12") !== st.look.clock24 || !!TV.pref("reduceMotion") !== o.reduceMotion;
    }
    function follow() {
        if (!st.look) return;
        TV.followLook(laid());
        if (document.body) document.body.classList.toggle("reduce", !!TV.pref("reduceMotion"));
    }
    function setFollow(yes, quiet) {
        st.follow = !!yes; save();
        TV.followLook(null);                                          // (what was changed by hand follows again too)
        if (yes) follow(); else document.body.classList.toggle("reduce", !!TV.pref("reduceMotion"));
        // another language: APL TV starts again in it, as from Settings > Language
        if (TV.langFor(TV.pref("language")) !== TV.langKey) { TV.profiles.picked(); setTimeout(function () { global.location.reload(); }, 300); }
        else if (!quiet) TV.toast(yes ? T("APL TV follows APL Launcher") : T("APL TV has its own look again"));
    }
    // asked once, on Home at rest, only when something would change
    function askFollow() {
        if (st.follow !== undefined || !seen() || !differs() || TV.profiles.isKid()) return;
        var al = TV.$("alert");
        if (!(TV.atHome && TV.atHome()) || TV.player.state() !== "NONE" || (al && al.classList.contains("is-open")) || document.hidden || Date.now() - (TV.keyAt || 0) < 4000) {
            if (askTries++ < 20) setTimeout(askFollow, 15000);
            return;
        }
        TV.alert({ title: T("Follow APL Launcher?"), message: T("APL TV can use the same language, the same clock and the same Reduce Motion as the home screen of this TV. You can change it in Settings > Appearance."),
            buttons: [{ label: T("Follow"), run: function () { setFollow(true); } }, { label: T("Not Now"), run: function () { st.follow = false; save(); } }] });
    }

    /* ---------- what plays ---------- */
    function playing() {
        if (TV.privateSession) return null;
        var i = TV.osd.info && TV.osd.info(), v = TV.osd.vodNow && TV.osd.vodNow(), c = TV.osd.current && TV.osd.current(), s, o;
        if (!i && TV.podcasts && TV.podcasts.now && TV.podcasts.now()) {
            i = TV.podcasts.info();
            return { kind: "podcast", title: txt(i.title, 120), sub: txt(i.sub, 80), logo: "", image: pic(i.art), live: false, state: TV.podcasts.playing() ? "playing" : "paused",
                     pos: Math.round(i.pos || 0), dur: Math.round(i.dur || 0), at: Date.now(), data: {} };
        }
        if (!i || (TV.multiview && TV.multiview.isOpen && TV.multiview.isOpen())) return null;
        s = TV.player.state();
        // away from the screen, Samsung's and LG's players are stopped by the TV: held where they are
        o = { kind: i.kind, title: txt(i.title, 120), sub: txt(i.sub, 80), live: !!i.live, state: s === "PAUSED" || document.hidden ? "paused" : "playing",
              pos: 0, dur: 0, at: Date.now(), logo: "", image: "", data: {} };
        if (i.kind === "channel") {
            if (!c || adult(c)) return null;
            o.logo = shown(c.logo);
            if (!c.own) o.data.channel = c.id;
            if (i.title === c.name) o.sub = "";
        } else {
            if (!v || !v.item || adult(v.item)) return null;
            o.image = shown(TV.sized(v.item.backdrop || v.item.poster || "", "w342"), true);
            o.pos = Math.round(i.pos || 0); o.dur = Math.round(i.dur || 0);
            if (!/^(rec|replay|fold)/.test(String(v.item.id))) o.data.resume = v.item.id;
        }
        return o;
    }
    // what a new "playing" would change on the launcher's tile (its place moves there by itself)
    function sigOf(p) { return p ? [p.kind, p.title, p.sub, p.state, p.logo, p.dur, Math.round((p.at / 1000 - p.pos) / 20)].join("|") : ""; }

    /* ---------- the alerts to come ---------- */
    var teamGames = [], teamsAt = 0;
    function alerts() {
        var now = Date.now(), out = [], S = TV.sports && TV.sports.cal;
        if (st.alerts === false) return out;
        // Remind Me (js/guide.js): one programme, or each airing of a title
        (TV.reminders ? TV.reminders.list() : []).forEach(function (r) {
            var ch = D.channel(r.id);
            if (!ch || adult(ch)) return;
            (r.s ? [[r.s, 0, r.t]] : (TV.epg.range ? TV.epg.range(ch, now, now + AHEAD) : []).filter(function (p) { return p[2] === r.t && p[0] > now; })).slice(0, 4).forEach(function (p) {
                if (p[0] > now && p[0] < now + AHEAD) out.push({ id: "r:" + txt(ch.id, 60) + ":" + p[0], kind: "program", at: p[0] - 60000, until: p[0] + 10 * 60000, start: p[0], title: txt(r.t, 100), text: txt(ch.name, 60), image: pic(ch.logo), open: { channel: ch.id } });
            });
        });
        // the matches of your teams (Sports, Favorites): 10 minutes before
        if (S && !TV.profiles.isKid() && S.chosen()) {
            var had = {};
            (TV.sports.coming ? TV.sports.coming() : []).concat(teamGames).forEach(function (m) {
                if (!m || had[m.id] || m.state !== "pre" || !S.mine(m) || !S.alertable(m) || m.start < now || m.start > now + AHEAD) return;
                had[m.id] = 1;
                var two = S.sides(m), big = S.big(m), side = two[0] && S.fav(two[1], m.sport) && !S.fav(two[0], m.sport) ? two[1] : two[0];
                out.push({ id: "m:" + txt(m.id, 60), kind: "match", at: m.start - 10 * 60000, until: m.start + 20 * 60000, start: m.start, title: txt(big ? S.title(m) : S.shown(two[0], false) + " - " + S.shown(two[1], false), 100),
                           text: txt(T(m.league[1]), 60), image: big ? "" : pic(S.crest(side, m.sport)), open: { match: txt(m.id, 80) } });
            });
        }
        // an invitation to watch together, known when APL TV is open behind (js/friends.js)
        (TV.friends && TV.friends.invites ? TV.friends.invites() : []).forEach(function (v) {
            out.push({ id: "p:" + txt(v.id, 60), kind: "party", at: v.at, until: v.at + 14 * 60000, start: 0, title: txt(v.text, 140), text: "", image: "", open: { party: txt(v.id, 80) } });
        });
        // left on another screen of the same account in the last hours: the launcher proposes to continue here
        var c = D.continueWatching()[0], r = c && c.resume, here = TV.account && TV.account.signedIn() ? TV.account.device() : "";
        if (r && r.on && here && r.on !== here && now - r.at < HANDOFF && !adult(c.item)) {
            out.push({ id: "h:" + txt(c.item.id, 70) + ":" + r.at, kind: "handoff", at: r.at, until: r.at + HANDOFF, start: 0, title: txt(c.item.title || c.item.name, 100), text: txt(r.epLabel, 40), from: txt(r.on, 40),
                       image: pic(TV.sized(c.item.poster || c.item.backdrop || "", "w342")), open: { resume: txt(c.item.id, 80) } });
        }
        return out.sort(function (a, b) { return a.at - b.at; }).slice(0, ALERTS);
    }
    // the teams' own schedules, twice a day at most and one after the other (what Sports has read already is free)
    function readTeams() {
        var S = TV.sports && TV.sports.cal, f = S && S.chosen();
        if (!on() || st.alerts === false || !f || !f.teams.length || TV.profiles.isKid() || Date.now() - teamsAt < 12 * 3600000) return;
        teamsAt = Date.now();
        var got = [], l = f.teams.slice(0, 12);
        (function next() {
            var t = l.shift();
            if (!t) { teamGames = got; sent = ""; push(); return; }
            S.schedule(t).then(function (g) { got = got.concat((g || []).filter(function (m) { return m.start > Date.now() && m.start < Date.now() + 3 * 86400000; })); }, function () {}).then(function () { setTimeout(next, 800); });
        })();
    }

    /* ---------- "link" ---------- */
    function push() {
        if (!on()) return;
        try {
            var play = playing(), sl = TV.osd.sleep ? TV.osd.sleep.at() : 0;
            var o = { v: 2, app: "APLTVMedia.TV", ver: TV.VERSION, at: Date.now(), lang: TV.langKey, who: who(), front: !document.hidden, profiles: TV.profiles.visible().length, playing: play, sleepAt: sl, sleepSet: st.sleepSet || 0, alerts: alerts(),
                      look: { lang: TV.langKey, clock24: TV.pref("timeFormat") !== "12", reduceMotion: !!TV.pref("reduceMotion") }, find: { at: findAt } };
            if (st.share) o.people = TV.profiles.visible().map(function (p) {
                return { id: p.id, name: txt(p.name, 40), color: /^#[0-9a-f]{6}$/i.test(p.color || "") ? p.color : "", kid: age(p.kid), pic: /^e:/.test(p.pic || "") ? p.pic : "", launcher: txt(p.launcher, 12), t: p.t || 0 };
            });
            var sig = JSON.stringify([o.who, sigOf(play), sl, o.sleepSet, o.alerts, o.people || 0, o.look, findAt, !!document.hidden]);
            if (sig === sent) return;
            var s = JSON.stringify(o);
            while (s.length > LINK_MAX && o.alerts.length) { o.alerts.pop(); s = JSON.stringify(o); }
            if (s.length > LINK_MAX) return;
            sent = sig;
            if (A) A.link(s); else TV.helper.link(s);
        } catch (e) { TV.log("launcher link: " + e.message); }
    }

    /* ---------- "find": the names for the launcher's Search ----------
       One line each: the words as Search reads them, then what to show and open. Favorites, recents, Continue Watching
       and My List first, then the channels, then the movies and series, the newest first; never the adult ones nor what is
       hidden (a kids profile: what it sees). Read again when the lists changed, and every 3 hours for the programs. */
    function words(x) {
        var n = x.title || x.name || "", w = D.foldedOf ? D.foldedOf(x) : TV.smart.fold(n), other = String(n).match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]+/g);
        return txt((w + (other ? " " + other.join(" ") : "")).replace(/[|"'\\$`]/g, " ").replace(/\s+/g, " "), 160);
    }
    function programs(c, now) {
        var l = TV.epg.range ? TV.epg.range(c, now, now + 6 * 3600000) : [];
        return l.filter(function (p) { return p[2] && !p[4]; }).slice(0, 4).map(function (p) { return [p[0], p[1], txt(p[2], 60)]; });
    }
    function small(u) { u = pic(u); var m = /^https?:\/\/image\.tmdb\.org\/t\/p\/[^\/]+(\/[A-Za-z0-9_-]+\.(?:jpg|png))$/.exec(u); return m ? "t:" + m[1] : u; }
    function build() {
        var c = D.catalog(), now = Date.now(), max = TV.SMALL ? [2000, 5000, 700000] : [6000, 20000, 2600000];
        var sig = [TV.profiles.current().id, c.live.chans.length, c.movies.items.length, c.series.items.length, D.favIds().length, D.myList().length, Math.floor(now / FIND_EVERY), TV.pref("showAdult") ? 1 : 0].join("|");
        if (sig === findSig || findBusy) return;
        findBusy = true;
        var out = [], size = 0, had = {}, nc = 0, nt = 0, t0 = now, stopped = false;
        function line(w, o) { var s = w + "|" + JSON.stringify(o); if (size + s.length > max[2]) { stopped = true; return false; } out.push(s); size += s.length + 1; return true; }
        function chan(x) {
            if (!x || x.own || nc >= max[0] || had["c" + x.id] || (x.key && had["k" + x.key]) || adult(x) || D.isHidden(x)) return;
            had["c" + x.id] = 1; if (x.key) had["k" + x.key] = 1;
            var o = { k: "c", i: x.id, n: txt(x.name, 80) }, g = programs(x, now), lg = pic(x.logo);
            if (x.num) o.x = txt(x.num, 6);
            if (lg) o.p = lg;
            if (g.length) o.g = g;
            if (/^[A-Za-z0-9_.:|-]{1,80}$/.test(String(x.id)) && line(words(x), o)) nc++;
        }
        function title(x) {
            if (!x || nt >= max[1] || had[x.id] || adult(x) || D.isHidden(x)) return;
            var w = words(x), k = x.kind + w + (x.year || "");
            had[x.id] = 1;
            if (!w || had[k]) return;
            had[k] = 1;
            var o = { k: x.kind === "series" ? "s" : "m", i: x.id, n: txt(x.title || x.name, 100) }, p = small(TV.sized(x.poster || "", "w342"));
            if (x.year) o.x = txt(x.year, 4);
            if (p) o.p = p;
            if (/^[A-Za-z0-9_.:|-]{1,80}$/.test(String(x.id)) && line(w, o)) nt++;
        }
        D.favChannels().concat(D.recentChannels()).forEach(chan);
        D.continueWatching().map(function (x) { return x.item; }).concat(D.myList().slice(0, 300).map(D.titleById), D.recentlyWatched()).forEach(title);
        /* the long lists, a few hundred at a time: a playlist of 100,000 titles never holds the page. Newest first when
           there are more than fit (added: when the provider put it there) */
        var mv = c.movies.items, se = c.series.items, all = mv.length + se.length, cut = 0;
        if (all > max[1]) {
            var a = [], step = Math.ceil(all / 4000), i;
            for (i = 0; i < mv.length; i += step) a.push(+mv[i].added || 0);
            for (i = 0; i < se.length; i += step) a.push(+se[i].added || 0);
            a.sort(function (x, y) { return y - x; });
            cut = a[Math.floor(a.length * max[1] / all)] || 0;
        }
        var lists = [[c.live.chans, chan], [se, function (x) { if (!cut || +x.added >= cut) title(x); }], [mv, function (x) { if (!cut || +x.added >= cut) title(x); }]], li = 0, at = 0;
        (function step2() {
            if (document.hidden && !TV.ANDROID) { findBusy = false; return; }                 // begun again next time
            if (Date.now() - (TV.keyAt || 0) < 2500) { setTimeout(step2, 1500); return; }
            var t = Date.now();
            while (li < lists.length && Date.now() - t < 8) {
                var l = lists[li][0], end = Math.min(l.length, at + 60);
                for (; at < end; at++) lists[li][1](l[at]);
                if (at >= l.length || stopped) { li++; at = 0; stopped = false; }
            }
            if (li < lists.length) { setTimeout(step2, 40); return; }
            had = null;
            out.unshift("#|" + JSON.stringify({ v: 2, app: "APLTVMedia.TV", at: Date.now(), who: who(), chans: nc, titles: nt, more: all > nt }));
            send(out, function (ok) {
                findBusy = false;
                if (!ok) return;
                findSig = sig; findAt = Date.now(); push();
                TV.log("launcher: " + nc + " channels and " + nt + " titles for its Search, " + Math.round(size / 1024) + " KB in " + Math.round((Date.now() - t0) / 1000) + " s");
            });
        })();
    }
    // in parts of about 300 KB: a TV's page holds one at a time
    function send(lines, done) {
        var n = 0, i = 0;
        (function part() {
            var s = [], len = 0;
            while (i < lines.length && len < 300000) { len += lines[i].length + 1; s.push(lines[i]); i++; }
            var end = i >= lines.length, body = s.join("\n") + "\n";
            if (A) { var ok = false; try { ok = A.findPart(body, n === 0, end); } catch (e) {} n++; if (!ok || end) done(ok); else setTimeout(part, 60); return; }
            TV.helper.findPart(body, n, end).then(function (r) { if (!r || r.status !== 200) { done(false); return; } n++; if (end) done(true); else setTimeout(part, 60); }, function () { done(false); });
        })();
    }

    /* ---------- when ---------- */
    // what plays, looked at every 4 s; the rest (the alerts, the profiles) once a minute
    var tickSig = "", pushAt = 0;
    function tick() {
        if (!on() || (document.hidden && !A)) return;
        var s = sigOf(playing()) + "|" + (TV.osd.sleep ? TV.osd.sleep.at() : 0);
        if (s !== tickSig || !sent || Date.now() - pushAt > 60000) { tickSig = s; pushAt = Date.now(); push(); }
        if (Date.now() - (TV.keyAt || 0) > 6000 && !(D.busy && D.busy()) && !(TV.SMALL && TV.osd.isOpen())) { readTeams(); build(); }
    }
    if (can) {
        setInterval(tick, TICK);
        setTimeout(askFollow, 15000);
        document.addEventListener("visibilitychange", function () { if (document.hidden) push(); });
    }

    /* Android: a word from the launcher's Control Center over APL TV (ShelfProvider.java call "do") */
    function act(cmd) {
        var m = /^sleep:(\d{1,15})$/.exec(String(cmd || "")), v = TV.osd.voice, s = TV.player.state();
        if (m) { st.sleepSet = Date.now(); save(); if (TV.osd.sleep) TV.osd.sleep.follow(+m[1] > Date.now() ? +m[1] : 0); }
        else if (cmd === "playpause" || cmd === "pause" || cmd === "play") {
            var play = cmd === "play" || (cmd === "playpause" && s === "PAUSED");
            if (TV.osd.playing && TV.osd.playing()) v.play(play);
            else if (TV.podcasts && TV.podcasts.now && TV.podcasts.now()) TV.podcasts.toggle(cmd === "playpause" ? !TV.podcasts.playing() : play);
            else return false;
        }
        else return false;
        sent = ""; setTimeout(push, 250);
        return true;
    }

    TV.launcherLink = {
        // somebody chose this profile in APL Launcher just now, among everyone (the profiles are shared): not asked again
        chosen: function () { return picked && !!st.share; },
        read: read, push: push, act: act, newer: newer, seen: seen, known: function () { return seen() || Date.now() - (st.any || 0) < KEEP; }, can: function () { return can; },
        follow: setFollow, following: function () { return st.follow === true; },
        // the sleep timer changed here (js/osd.js)
        slept: function () { st.sleepSet = Date.now(); save(); sent = ""; push(); },
        // the shelf's own additions (js/app.js pushShelf)
        who: who, programs: programs, clean: clean,
        debug: function () { return { st: st, safe: safe, can: can, on: on(), sent: sent, findSig: findSig, findBusy: findBusy, build: build, askFollow: askFollow, alerts: alerts, tick: tick }; }
    };
})(window);
