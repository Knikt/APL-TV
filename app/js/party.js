/* ============================================================
   party.js: (2.0, n°7) Watch Together.

   Friends each on their own APL TV watch the same movie or episode at
   the same moment. One starts a party from the player (its menu, Watch
   Together): a code of 6 letters shows. The others type it in Settings >
   Watch Together > Join: APL TV finds the title in their own playlists
   (its name and year: each one plays from their own provider) and starts
   it at the same minute.

   Then anyone can pause, play or move in it: the others follow ("Sam
   paused"). The next episode goes for everyone too. A screen that fell
   behind (its stream waited) catches up by itself.

   APL TV's account server keeps the party (tools/account/worker.js,
   /v1/party): the title, where it is, playing or paused, and the first
   names of the screens, for 12 hours after its last change. No account
   needed: the code is the key. Each screen looks every 2 seconds while
   it is in a party, and says what it did at once.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, T = TV.t, D = TV.data, el = TV.el;
    var POLL = 2000, SLOW = 10000, DRIFT = 2, STILL = 0.7, JUMP = 4;     // seconds apart before a screen is put back in step (playing, paused)
    var P = null;                       // the party: { code, rev, title, pos, playing, at, members }
    var off = 0;                        // the server's clock minus ours (ms)
    var pollTimer = null, tickTimer = null, busy = false;
    var last = null;                    // what this screen played a second ago: { pos, playing, t }
    var quietUntil = 0;                 // a change made here from the party: not told back to it
    var pending = false;                // the party's title asked: its minute applied once it plays
    var lastDrift = 0, names = null, whoEl = null;     // whoEl: the code window's "With ..." line, kept up to date

    function member() {
        var m = TV.load("partyMember", "");
        if (!/^[A-Za-z0-9_-]{8,24}$/.test(m)) {
            m = ""; var a = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
            for (var i = 0; i < 16; i++) m += a.charAt(Math.floor(Math.random() * a.length));
            TV.save("partyMember", m);
        }
        return m;
    }
    // what the others read: the profile's name, else the kind of screen
    function myName() {
        var p = TV.profiles && TV.profiles.current ? TV.profiles.current() : null;
        return (p && p.name) || (TV.TIZEN ? "Samsung" : TV.WEBOS ? "LG" : TV.PHONE ? T("Phone") : TV.ANDROID ? "Android TV" : TV.DESKTOP ? T("Computer") : "APL TV");
    }
    function server() { return TV.account && TV.account.server ? TV.account.server() : "https://apl-tv-account.apl-tv.workers.dev"; }
    function api(method, path, body) {
        return global.fetch(server() + path, { method: method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined, cache: "no-store" })
            .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) { var e = new Error(j.error || ("HTTP " + r.status)); e.code = j.error; throw e; } return j; }); });
    }
    function why(e) {
        var c = e && (e.code || e.message);
        return c === "no_party" ? T("No party has this code (or it ended).") : c === "full" ? T("This party is full.")
             : /Failed to fetch|NetworkError|Load failed/i.test(String(c)) ? T("No connection to APL TV's server.") : T("It did not work: {e}", { e: c });
    }
    function norm(c) { return String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6); }
    function shown(c) { return c.slice(0, 3) + " " + c.slice(3); }

    /* ---------- the title: what each screen finds in its own playlists ---------- */
    function now() { return TV.osd && TV.osd.vodNow ? TV.osd.vodNow() : null; }
    function titleOf(v) {
        var r = D.titleRef(v.item), t = { t: r.t, k: r.k, kind: r.kind, id: r.id, y: v.item.year || 0 };
        if (v.ep) { t.s = +v.ep.season; t.e = +v.ep.episode; }
        return t;
    }
    function keyOf(t) { return t ? t.k + (t.s ? "|" + t.s + "x" + t.e : "") : ""; }
    function find(t) { return t ? D.fromRef({ id: t.id, kind: t.kind, k: t.k, t: t.t }) : null; }
    function label(t) {
        return t.s ? t.t + " · " + T("S{s} E{e}", { s: t.s, e: t.e }) : t.t + (t.y ? " (" + t.y + ")" : "");
    }

    /* ---------- the party's minute, on this screen's clock ---------- */
    function expected(p) { return p.pos + (p.playing ? Math.max(0, (Date.now() + off - p.at) / 1000) : 0); }
    function state() {
        var s = TV.player.state();
        return { playing: s === "PLAYING", pos: TV.player.position(), ready: s === "PLAYING" || s === "PAUSED" };
    }
    // the party's state on this screen: its minute, playing or paused
    function apply(p) {
        var s = state();
        if (!s.ready) { pending = true; return; }
        pending = false;
        var at = expected(p);
        // (2.0) what the party just set is what this screen holds now: a Play pressed here next is seen (it was
        // lost when the picture, paused by the party, still said it was loading)
        quietUntil = Date.now() + 2500; last = { pos: at, playing: !!p.playing, t: Date.now() };
        if (Math.abs(s.pos - at) > (p.playing ? DRIFT : STILL)) TV.player.seekTo(at);
        if (p.playing && !s.playing) TV.player.resume();
        else if (!p.playing && s.playing) TV.player.pause();
    }
    // the party's title: started here at its minute (a movie at once, an episode from its series' page)
    function open(t) {
        var it = find(t);
        if (!it) {
            TV.alert({ title: T("Not in Your Playlists"), message: T("{title} is not in your playlists, so this screen cannot play it with the others. The party goes on without this screen.", { title: label(t) }) });
            leave(true);
            return false;
        }
        pending = true; quietUntil = Date.now() + 30000; last = null;
        TV.detail.playVersion(it, t.s ? { season: t.s, episode: t.e } : null, Math.max(0, expected(P)));
        return true;
    }

    /* ---------- what this screen does, told to the party ---------- */
    function push(act, title) {
        if (!P) return;
        var s = state(), b = { pos: Math.max(0, s.pos || 0), playing: !!s.playing, act: act, name: myName(), member: member() };
        if (title) b.title = title;
        api("PUT", "/v1/party/" + P.code, b).then(function (j) { got(j, 0, 0, true); }).catch(function (e) { TV.log("party push: " + (e && e.message)); });
    }
    function tick() {
        if (!P) return;
        var v = now();
        if (!v) { last = null; return; }
        if (keyOf(titleOf(v)) !== keyOf(P.title)) {
            if (Date.now() < quietUntil) return;
            // another episode of the same series, chosen here: for everyone; another title: this screen leaves
            var t = titleOf(v);
            if (t.k === P.title.k && t.s) { P.title = t; last = null; push("title", t); return; }
            TV.toast(T("You left the party: another title plays here"));
            leave(true);
            return;
        }
        var s = state(), at = Date.now();
        if (pending) { if (s.ready) apply(P); return; }
        /* (2.0) The stream waiting (Play or a jump makes it load a moment): what this screen held is kept, its clock
           stopped, so the Play or the jump is still told once it plays (it was forgotten: the others stayed paused) */
        if (!s.ready || TV.player.isBuffering()) { if (last) last.t = at; return; }
        if (last && at > quietUntil) {
            var exp = last.pos + (last.playing ? (at - last.t) / 1000 : 0);
            if (s.playing !== last.playing) push(s.playing ? "play" : "pause");
            else if (Math.abs(s.pos - exp) > JUMP) push("seek");
            // fell behind or ahead (a stream that waited): back to the party's minute, once in a while
            else if (P.playing && s.playing && Math.abs(s.pos - expected(P)) > DRIFT && at - lastDrift > 15000) {
                lastDrift = at; quietUntil = at + 2500; TV.log("party: back in step (" + Math.round(s.pos - expected(P)) + " s)");
                TV.player.seekTo(expected(P));
            }
        }
        last = { pos: s.pos, playing: s.playing, t: at };
    }

    /* ---------- what the party did, from the server ---------- */
    function got(j, t0, t1, mine) {
        if (!P || j.code !== P.code) return;
        if (t0) off = j.now - (t0 + t1) / 2;
        memberNews(j.members);
        if (j.rev <= P.rev) return;
        var before = P, changed = keyOf(j.title) !== keyOf(before.title);
        P = { code: j.code, rev: j.rev, title: j.title, pos: j.pos, playing: j.playing, at: j.at, members: j.members };
        TV.save("party", { code: P.code, at: Date.now() });
        if (mine || j.mine) return;
        var who = j.by || "APL TV";
        if (j.act === "pause") TV.toast(T("{name} paused", { name: who }));
        else if (j.act === "play") TV.toast(T("{name} pressed play", { name: who }));
        else if (j.act === "seek") TV.toast(T("{name} moved to {time}", { name: who, time: clock(j.pos) }));
        else if (j.act === "title") TV.toast(T("{name} chose {title}", { name: who, title: label(j.title) }));
        var v = now();
        if (changed || (v && keyOf(titleOf(v)) !== keyOf(j.title))) { if (v || changed) open(j.title); return; }
        if (v) apply(P);
    }
    function memberNews(list) {
        var n = (list || []).filter(function (m) { return !m.me; }).map(function (m) { return m.n; });
        if (names) {
            n.forEach(function (x) { if (names.indexOf(x) < 0) TV.toast(T("{name} joined the party", { name: x })); });
            names.forEach(function (x) { if (n.indexOf(x) < 0) TV.toast(T("{name} left the party", { name: x })); });
        }
        names = n;
        if (P) P.members = list;
        // (2.0) the code window still open says who is in now (it stayed on "Nobody has joined yet" after a friend joined)
        if (whoEl && document.body.contains(whoEl)) whoEl.innerHTML = whoLine(n);
    }
    function clock(s) { s = Math.max(0, Math.round(s)); var h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return (h ? h + ":" + (m < 10 ? "0" : "") : "") + m + ":" + (x < 10 ? "0" : "") + x; }
    function poll() {
        clearTimeout(pollTimer);
        if (!P) return;
        if (busy) { pollTimer = setTimeout(poll, POLL); return; }
        busy = true;
        var t0 = Date.now(), code = P.code;
        api("GET", "/v1/party/" + code + "?m=" + member() + "&n=" + encodeURIComponent(myName())).then(function (j) {
            busy = false; got(j, t0, Date.now());
        }).catch(function (e) {
            busy = false;
            if (e && e.code === "no_party" && P && P.code === code) { TV.toast(T("The party ended")); leave(true); return; }
        }).then(function () { if (P) pollTimer = setTimeout(poll, document.hidden ? SLOW : POLL); });
    }
    function run() {
        clearInterval(tickTimer); tickTimer = setInterval(tick, 1000);
        poll();
    }

    /* ---------- start, join, leave ---------- */
    function start() {
        var v = now();
        if (!v || !v.item || (v.item.kind !== "movie" && v.item.kind !== "series")) { TV.toast(T("Start a movie or an episode first")); return; }
        var s = state();
        api("POST", "/v1/party", { title: titleOf(v), pos: Math.max(0, s.pos || 0), playing: !!s.playing, name: myName(), member: member() }).then(function (j) {
            P = { code: j.code, rev: j.rev, title: j.title, pos: j.pos, playing: j.playing, at: j.at, members: j.members };
            off = j.now - Date.now(); names = []; last = null; pending = false;
            TV.save("party", { code: P.code, at: Date.now() });
            TV.log("party " + P.code + " started");
            run();
            showCode();
        }).catch(function (e) { TV.toast(why(e)); });
    }
    function join(code) {
        code = norm(code);
        if (code.length !== 6) { TV.toast(T("A party's code has 6 letters and numbers.")); return; }
        if (P && P.code === code) { showCode(); return; }
        if (P) leave(true);
        var t0 = Date.now();
        api("GET", "/v1/party/" + code + "?m=" + member() + "&n=" + encodeURIComponent(myName())).then(function (j) {
            off = j.now - (t0 + Date.now()) / 2;
            P = { code: j.code, rev: j.rev, title: j.title, pos: j.pos, playing: j.playing, at: j.at, members: j.members };
            names = j.members.filter(function (m) { return !m.me; }).map(function (m) { return m.n; });
            TV.save("party", { code: P.code, at: Date.now() });
            TV.log("party " + P.code + " joined");
            var host = names.join(", ");
            if (!open(j.title)) return;
            TV.toast(host ? T("You joined the party of {names}", { names: host }) : T("You joined the party"));
            run();
        }).catch(function (e) { TV.toast(why(e)); });
    }
    function leave(quiet) {
        if (!P) return;
        var code = P.code;
        P = null; names = null; pending = false; last = null;
        clearTimeout(pollTimer); clearInterval(tickTimer);
        TV.save("party", null);
        api("POST", "/v1/party/" + code + "/leave", { member: member() }).catch(function () {});
        TV.log("party " + code + " left");
        if (!quiet) TV.toast(T("You left the party"));
    }
    function whoLine(others) { return TV.esc(others.length ? T("With {names}", { names: others.join(", ") }) : T("Nobody has joined yet")); }
    // the party's code, big, with who is in it
    function showCode() {
        if (!P) return;
        var box = el("div", "party");
        box.appendChild(el("div", "party__code", shown(P.code)));
        var others = (P.members || []).filter(function (m) { return !m.me; }).map(function (m) { return m.n; });
        box.appendChild(whoEl = el("div", "party__who", whoLine(others)));
        TV.alert({ title: T("Watch Together"), message: T("On their APL TV, your friends go to Settings > Watch Together > Join, and type this code. Each one plays {title} from their own playlists, at the same moment as you.", { title: label(P.title) }),
                   node: box, buttons: [{ label: T("OK") }, { label: T("Leave the Party"), danger: true, run: function () { leave(); } }] });
    }
    function askCode() {
        TV.prompt({ title: T("Join a Party"), placeholder: "ABC 123", value: "", onDone: function (v) { if (v) join(v); } });
    }

    // After a restart (an update, the app closed by the TV) within the hour: back in the party
    var was = TV.load("party", null);
    if (was && was.code && Date.now() - was.at < 3600000) setTimeout(function () {
        api("GET", "/v1/party/" + was.code + "?m=" + member() + "&n=" + encodeURIComponent(myName())).then(function (j) {
            P = { code: j.code, rev: j.rev, title: j.title, pos: j.pos, playing: j.playing, at: j.at, members: j.members };
            names = j.members.filter(function (m) { return !m.me; }).map(function (m) { return m.n; });
            TV.log("party " + P.code + " again after a restart");
            run();
        }).catch(function () { TV.save("party", null); });
    }, 8000);

    // the player's menu (js/osd.js) and Settings > Watch Together (js/settings.js)
    function menuItem() {
        return { label: P ? T("Watch Together") + "  ·  " + shown(P.code) : T("Watch Together"), icon: "person", run: function () { if (P) showCode(); else start(); } };
    }
    TV.party = {
        active: function () { return !!P; }, code: function () { return P ? P.code : ""; }, title: function () { return P ? label(P.title) : ""; },
        members: function () { return P ? (P.members || []).map(function (m) { return m.n + (m.me ? " (" + T("this screen") + ")" : ""); }) : []; },
        // the player closed here meanwhile: the party's title again, at its minute
        playing: function () { var v = now(); return !!(P && v && keyOf(titleOf(v)) === keyOf(P.title)); },
        back: function () { if (P) open(P.title); },
        start: start, join: join, leave: leave, show: showCode, ask: askCode, menuItem: menuItem, norm: norm,
        debug: function () { var v = now(); return { party: P, pending: pending, quiet: quietUntil - Date.now(), last: last, here: v ? keyOf(titleOf(v)) : null, off: off }; }
    };
})(window);
