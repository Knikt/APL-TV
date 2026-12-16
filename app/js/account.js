/* ============================================================
   account.js (2.0): one APL TV account, every screen in sync.
   The server is tools/account/worker.js (Cloudflare). What leaves this screen is encrypted here first:
   - the password never leaves it: a key is made from it here (PBKDF2, SHA-256), half of it signs in (the server
     keeps only a fingerprint of that half), the other half opens the account's data key;
   - the data key (random, made at sign up) encrypts everything synced (AES-GCM): the profiles and, for each one,
     what was watched and where it stopped (Continue Watching, the history), favorites, My List, likes, reminders,
     hidden titles and channels, groups, settings; the server stores it and cannot read it;
   - no playlist nor key, unless you ask (2.1.1, Sync Playlists and Accounts, off at first, each screen its own
     choice): then your playlists, your Plex, Jellyfin and Stremio accounts and your debrid and TMDB keys go too,
     encrypted like the rest. MAC portals never (a provider ties them to one device). Either way the same playlist on
     two screens is recognised by its address and user name (never its password), so a movie stopped on the TV is
     found on the phone;
   - a recovery code shown once at sign up keeps a second copy of the data key: a forgotten password keeps the data.
   A TV signs in from the phone: it shows a code and a QR code; the phone signs in on the server's page and sends
   this TV its data key encrypted for it alone (a one-time ECDH key made here).
   Sync: merged entry by entry with what both sides had at the last sync (both histories kept at a first sign in; a
   title taken out on one screen goes from the others). Sent as soon as a video stops, when APL TV goes away, a few
   seconds after a change; received when APL TV opens or comes back (a second or two), and every 10 minutes.
   ============================================================ */
(function (global) {
    "use strict";
    var TV = global.TV, T = TV.t;
    var SERVER = "https://apl-tv-account.apl-tv.workers.dev";
    function server() { try { return global.localStorage.getItem("apltv.accountServer") || SERVER; } catch (e) { return SERVER; } }
    var ITER = 300000;

    /* ---------- what is synced: the person's own data, not this screen's (caches, picture mode, light mode…) ---------- */
    // (the playlists, "sources", and the keys, "debrid", "tmdbKey", "plexTv", stay on each screen)
    var SYNC = /^(prefs|profiles|names|favs|resume|resumeForgot|mylist|likes|recent|recentSearches|reminders|subDelay|hidden|hiddenChans|chanGroups|stremioPicks|stremioLib|kidsPick)(@[A-Za-z0-9_-]+)?$/;
    var RELOAD = /^(profiles|hidden|hiddenChans|chanGroups|sources|debrid|tmdbKey)(@|$)/;    // read at start: a restart shows them
    /* (2.1.1) Your playlists, accounts and keys, only on the screens where Sync Playlists and Accounts is on (a setting of
       each screen, off at first). A screen with it off neither sends nor takes them: what the others sent stays on the
       account as it is. MAC portals (Stalker) stay on their screen. */
    var CONN = /^(sources|debrid|tmdbKey)$/;
    function connOn() { return !!(TV.pref && TV.pref("syncSources")); }
    function syncs(k) { return SYNC.test(k) || (CONN.test(k) && connOn()); }
    // a screen's own settings, kept out of what the others receive (your guides' addresses can hold a login)
    var DEVICE_PREFS = { syncSources: 1, tunnel: 1, lightMode: 1, oledMode: 1, pictureMode: 1, audioDelay: 1, screenSaver: 1, autoUpdate: 1, updateChannel: 1, animBg: 1, streamNoDV: 1, kbLayout: 1, crashReports: 1, uhd: 1, myGuides: 1, epgMap: 1, guideShiftCh: 1, phoneRemote: 1 };
    var PFX = "apltv.";

    /* ---------- this screen's sign in (never synced) ---------- */
    // kept in memory once read: TV.save asks at every save (a resume point every few seconds during a video)
    var acctMemo, timesMemo = null, timesTimer = null;
    function acct() {
        if (acctMemo === undefined) { try { acctMemo = JSON.parse(global.localStorage.getItem(PFX + "account") || "null"); } catch (e) { acctMemo = null; } }
        return acctMemo;
    }
    function setAcct(a) {
        var had = acct();
        acctMemo = a || null;
        try { if (a) global.localStorage.setItem(PFX + "account", JSON.stringify(a)); else global.localStorage.removeItem(PFX + "account"); } catch (e) {}
        if (!a && planRead()) planSet(null);                                     // (2.0) Supporter goes with the account
        fire();
        if (a && (!had || had.token !== a.token)) setTimeout(function () { refreshPlan(true); }, 0);
    }
    function times() {
        if (!timesMemo) { try { timesMemo = JSON.parse(global.localStorage.getItem(PFX + "syncTimes") || "{}") || {}; } catch (e) { timesMemo = {}; } }
        return timesMemo;
    }
    // written a second later, all the changes of that second at once (and at once when the app goes away)
    function writeTimes() { clearTimeout(timesTimer); timesTimer = null; try { if (timesMemo) global.localStorage.setItem(PFX + "syncTimes", JSON.stringify(timesMemo)); } catch (e) {} }
    function setTimes(t) { timesMemo = t; if (!timesTimer) timesTimer = setTimeout(writeTimes, 1000); }
    global.addEventListener("pagehide", writeTimes);
    document.addEventListener("visibilitychange", function () { if (document.hidden && timesTimer) writeTimes(); });
    var listeners = [];
    function fire() { listeners.forEach(function (f) { try { f(); } catch (e) {} }); }

    /* ---------- the cryptography (the browser's own, WebCrypto) ---------- */
    /* (2.3) a page served over http (web.aplsuite.com) has no crypto.subtle: the same calls by vendor/subtle.js (web/subtle.js,
       the audited noble libraries), for the web version only */
    var S = (global.crypto && global.crypto.subtle) || global.APLSubtle, te = new TextEncoder();
    function b64u(a) { a = new Uint8Array(a); var s = ""; for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
    function unb64u(s) { s = String(s).replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; var b = atob(s), a = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; }
    function rand(n) { return global.crypto.getRandomValues(new Uint8Array(n)); }
    function derive(secret, salt, iter) {
        return S.importKey("raw", te.encode(secret), "PBKDF2", false, ["deriveBits"]).then(function (k) {
            return S.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: te.encode("apl-tv:" + salt), iterations: iter }, k, 512);
        }).then(function (bits) {
            bits = new Uint8Array(bits);
            return S.importKey("raw", bits.slice(32), "AES-GCM", false, ["encrypt", "decrypt"]).then(function (kek) { return { auth: b64u(bits.slice(0, 32)), kek: kek }; });
        });
    }
    function seal(key, bytes) { var iv = rand(12); return S.encrypt({ name: "AES-GCM", iv: iv }, key, bytes).then(function (ct) { return b64u(iv) + "." + b64u(ct); }); }
    function open(key, w) { var p = String(w).split("."); return S.decrypt({ name: "AES-GCM", iv: unb64u(p[0]) }, key, unb64u(p[1])).then(function (b) { return new Uint8Array(b); }); }
    function dataKey(a) { return S.importKey("raw", unb64u(a.key), "AES-GCM", false, ["encrypt", "decrypt"]); }
    // a recovery code people can copy: 20 letters and digits in groups of 4 (no 0/O, 1/I)
    function recoveryCode() { var A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", r = rand(20), s = ""; for (var i = 0; i < 20; i++) { s += A[r[i] % 32]; if (i % 4 === 3 && i < 19) s += "-"; } return s; }
    function normCode(c) { return String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/(.{4})(?=.)/g, "$1-"); }

    /* ---------- (2.0) Supporter: the plan of the account, signed by the server ----------
       The server signs {u: the account, p: the plan, t: until (0: for good), i, e} (tools/account/worker.js /v1/plan).
       This screen checks it with the public key below (tools/plan-key.js), keeps it, and asks again every 6 hours:
       without a connection a signed status holds until e (7 days after it was given). A status written by hand in the
       storage does not pass the check. Not synced, not moved: each screen asks the server. */
    var PLAN_PUB = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEAGG3xSoA2xagdBeQ5SqyHDmMFtmm16zOBNO2ikOnwhC1zNCT8StSkZRyX86bpXPNqnbeeD8muxgNgURyyphkng==";
    var planMemo, planOk = null, planKey = null, planAsked = 0, planListeners = [];
    function planRead() {
        if (planMemo === undefined) { try { planMemo = JSON.parse(global.localStorage.getItem(PFX + "plan") || "null"); } catch (e) { planMemo = null; } }
        return planMemo;
    }
    function planBody(tok) { try { var b = unb64u(String(tok).split(".")[0]), s = ""; for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return JSON.parse(s); } catch (e) { return null; } }
    function planVerify(tok) {
        var p = String(tok || "").split(".");
        if (!S || p.length !== 2) return Promise.resolve(false);
        planKey = planKey || S.importKey("spki", unb64u(PLAN_PUB), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
        return planKey.then(function (k) { return S.verify({ name: "ECDSA", hash: "SHA-256" }, k, unb64u(p[1]), te.encode(p[0])); }).catch(function () { return false; });
    }
    function planFire() { planListeners.forEach(function (f) { try { f(); } catch (e) {} }); }
    function planSet(tok) {
        var was = planNow().plan;
        planMemo = tok ? { token: tok } : null; planOk = tok ? true : null;
        try { if (tok) global.localStorage.setItem(PFX + "plan", JSON.stringify(planMemo)); else global.localStorage.removeItem(PFX + "plan"); } catch (e) {}
        if (planNow().plan !== was) TV.log("plan: " + was + " -> " + planNow().plan);
        planFire();
    }
    // what this screen has now (at once: the profiles are drawn with it at the start); kept but not checked yet counts
    // until its check, a few milliseconds later
    function planNow() {
        var m = planRead(), b = m && planBody(m.token), now = Date.now();
        if (!acct() || !b || planOk === false || !(b.e > now) || !(b.p === "lifetime" || (b.p === "supporter" && b.t > now))) return { plan: "free", until: 0 };
        return { plan: b.p, until: b.t || 0 };
    }
    function refreshPlan(force) {
        var a = acct();
        if (!a) { if (planRead()) planSet(null); return Promise.resolve(planNow()); }
        if (!force && Date.now() - planAsked < 6 * 3600 * 1000) return Promise.resolve(planNow());
        planAsked = Date.now();
        return api("/v1/plan", {}, a.token).then(function (r) {
            if (!r.token) { if (planRead()) planSet(null); return planNow(); }
            return planVerify(r.token).then(function (good) {
                if (good) planSet(r.token); else { TV.log("plan: a status that does not pass the check, left out"); planSet(null); }
                return planNow();
            });
        }, function (e) {
            if (e.status === 401 || e.status === 404) return planNow();        // signed out elsewhere (sync says so), a server before 2.0
            throw e;
        });
    }
    // at the start: the status kept here checked; then asked to the server (signed in), and again every 6 hours
    (function () {
        var m = planRead();
        if (m) planVerify(m.token).then(function (good) { planOk = good; if (!good) { TV.log("plan: the kept status does not pass the check"); planSet(null); } });
        setTimeout(function () { if (acct()) refreshPlan(true).catch(function () {}); }, 4000);
        setInterval(function () { refreshPlan(false).catch(function () {}); }, 30 * 60 * 1000);
    })();

    /* ---------- the server ---------- */
    function api(path, o, token) {
        o = o || {};
        var h = { "Content-Type": "application/json" };
        if (token) h.Authorization = "Bearer " + token;
        return fetch(server() + path, { method: o.method || (o.body ? "POST" : "GET"), headers: h, body: o.body ? JSON.stringify(o.body) : undefined })
            .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) { var e = new Error(j.error || ("HTTP " + r.status)); e.code = j.error; e.status = r.status; e.body = j; throw e; } return j; }); });
    }
    function device() {
        var m = "";
        try { if (TV.crash && TV.crash.model && !TV.IOS) m = TV.crash.model(); } catch (e) {}
        if (TV.WEBOS) m = String(m || "").replace(/\.[A-Z0-9]{4,}$/i, "");      // LG's model without its region: "OLED55G56LS", not "OLED55G56LS.DEUQLJP"
        var ua = global.navigator ? navigator.userAgent : "", os = /Windows/.test(ua) ? "Windows" : /Mac OS X|Macintosh/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
        var kind = TV.IOS ? (global.APLiOS.device === "pad" ? "iPad" : "iPhone") : TV.TIZEN ? "Samsung" : TV.WEBOS ? "LG" : TV.DESKTOP ? (global.APLDesktop && (global.APLDesktop.deck || global.APLDesktop.steamDeck) ? "Steam Deck" : T("Computer") + (os ? " " + os : "")) : TV.PHONE ? T("Phone") : TV.ANDROID ? "Android TV" : T("Browser");
        return (kind + (m ? " " + m : "")).slice(0, 60);
    }
    function why(e) {
        var c = e && (e.code || e.message);
        return c === "wrong" ? T("Wrong e-mail or password.") : c === "wrong_code" ? T("Wrong e-mail or recovery code.") : c === "taken" ? T("An account already uses this e-mail address.") : c === "too_many" ? T("Too many tries: wait 15 minutes.") : c === "slow" ? T("Too many tries from this connection: wait a little, then try again.")
            : c === "email" ? T("This e-mail address does not look right.") : c === "signed_out" ? T("This screen was signed out.") : c === "no_crypto" ? T("This screen cannot encrypt your data, so it cannot use an account.")
            : /Failed to fetch|NetworkError|Load failed/i.test(String(c)) ? T("No connection to APL TV's server.") : T("It did not work: {e}", { e: c });
    }

    /* ---------- whose history this screen holds ---------- */
    /* The account last signed in here owns what the screen holds (a mark of its address, kept after a sign out).
       Another existing account signing in here starts from its own data: nothing of the one before goes to it. What
       the screen held is put aside on it, and comes back if that account signs in here again (with what was watched
       here after its sign out). Creating an account keeps what is on the screen, as its page says. */
    function ownerOf(email) { email = String(email || "").trim().toLowerCase(); return email ? cyrb53("apl-tv-owner:" + email).toString(36) : ""; }
    function owner() { try { return global.localStorage.getItem(PFX + "owner") || ""; } catch (e) { return ""; } }
    function setOwner(o) { try { if (o && o !== owner()) global.localStorage.setItem(PFX + "owner", o); } catch (e) {} }
    function signIn(a) {
        var was = owner(), now = ownerOf(a.email);
        if (was && now && was !== now) { a.fresh = was; TV.log("account: another account than the last one here: it starts from its own data"); }
        setAcct(a);
    }

    /* ---------- sign up, log in, out ---------- */
    function needCrypto() { if (!S) { var e = new Error("no_crypto"); e.code = "no_crypto"; throw e; } }
    /* The recovery code's salt comes from the address: a screen that lost everything finds it again. The code itself is
       100 random bits (20 signs of 32), out of reach of any guessing even with its salt known. */
    function recSalt(email) { return S.digest("SHA-256", te.encode("apl-tv-recovery:" + email)).then(function (h) { return b64u(new Uint8Array(h).slice(0, 16)); }); }
    function signUp(email, password) {
        needCrypto();
        email = String(email || "").trim().toLowerCase();
        var salt = b64u(rand(16)), rsalt, key = rand(32), code = recoveryCode(), d, rd;
        return recSalt(email).then(function (s) { rsalt = s; return derive(password, salt, ITER); }).then(function (x) { d = x; return derive(code.replace(/-/g, ""), rsalt, ITER); }).then(function (x) {
            rd = x;
            return Promise.all([seal(d.kek, key), seal(rd.kek, key)]);
        }).then(function (w) {
            return api("/v1/signup", { body: { email: email, auth: d.auth, salt: salt, iter: ITER, wkey: w[0], rsalt: rsalt, rauth: rd.auth, rwkey: w[1], device: device() } });
        }).then(function (r) {
            setAcct({ email: email, token: r.token, key: b64u(key), version: 0, at: 0 });        // (the server keeps no address: the one typed)
            TV.log("account: created, signed in");
            syncSoon(500, true);
            return code;
        });
    }
    function logIn(email, password) {
        needCrypto();
        email = String(email || "").trim().toLowerCase();
        var d;
        return api("/v1/prelogin", { body: { email: email } }).then(function (pl) { return derive(password, pl.salt, pl.iter); }).then(function (x) {
            d = x;
            return api("/v1/login", { body: { email: email, auth: d.auth, device: device() } });
        }).then(function (r) {
            return open(d.kek, r.wkey).then(function (key) {
                signIn({ email: email, token: r.token, key: b64u(key), version: 0, at: 0, first: true });
                TV.log("account: signed in");
                return syncNow(true);
            });
        });
    }
    function logOut() {
        var a = acct();
        if (!a) return Promise.resolve();
        setAcct(null); setBase(null);
        return api("/v1/logout", { body: {} }, a.token).catch(function () {});
    }
    /* Forgotten password: the recovery code opens the data key again, a new password is set */
    function recover(email, code, newPassword) {
        needCrypto();
        email = String(email || "").trim().toLowerCase();
        var c = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, ""), rd, key, nd, salt = b64u(rand(16)), ticket;
        return recSalt(email).then(function (rs) { return derive(c, rs, ITER); }).then(function (x) {
            rd = x;
            return api("/v1/recover/start", { body: { email: email, rauth: rd.auth } }).catch(function (e) { if (e.code === "wrong") e.code = "wrong_code"; throw e; });
        }).then(function (r) {
            ticket = r.ticket;
            return open(rd.kek, r.rwkey);
        }).then(function (k) { key = k; return derive(newPassword, salt, ITER); }).then(function (x) {
            nd = x;
            return seal(nd.kek, key);
        }).then(function (wkey) {
            return api("/v1/recover/finish", { body: { ticket: ticket, auth: nd.auth, salt: salt, iter: ITER, wkey: wkey, device: device() } });
        }).then(function (f) {
            signIn({ email: email, token: f.token, key: b64u(key), version: 0, at: 0, first: true });
            TV.log("account: password reset with the recovery code");
            return syncNow(true);
        });
    }

    /* ---------- a TV signed in from the phone ---------- */
    function startLink(onDone, onError) {
        needCrypto();
        var stop = false, pair, timer = null, info = null;
        var p = S.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]).then(function (k) {
            pair = k;
            return S.exportKey("jwk", k.publicKey);
        }).then(function (jwk) {
            return api("/v1/link/start", { body: { pub: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }), device: device() } });
        }).then(function (r) {
            // (2.0) the phone's page is the site's (Google there too), the same steps as the server's own /link page;
            // a test server (Settings > Advanced) keeps its own
            info = { code: r.code, url: (server() === SERVER ? "https://aplsuite.com/link" : server() + "/link") + "?c=" + r.code, expires: r.expires, id: r.id };
            (function poll() {
                if (stop) return;
                api("/v1/link/" + info.id).then(function (s) {
                    if (stop) return;
                    if (s.status === "waiting") { timer = setTimeout(poll, 2000); return; }
                    if (s.status !== "done") { stop = true; if (onError) onError(new Error("expired")); return; }
                    stop = true;
                    return S.importKey("jwk", s.box.epub, { name: "ECDH", namedCurve: "P-256" }, false, []).then(function (epub) {
                        return S.deriveKey({ name: "ECDH", public: epub }, pair.privateKey, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
                    }).then(function (k) { return S.decrypt({ name: "AES-GCM", iv: unb64u(s.box.iv) }, k, unb64u(s.box.ct)); }).then(function (plain) {
                        // the box: the data key and the account's address, both for this TV only (the server has neither)
                        var key = new Uint8Array(plain), mail = "";
                        try { var o = JSON.parse(new TextDecoder().decode(plain)); if (o && o.k) { key = unb64u(o.k); mail = String(o.e || ""); } } catch (e) {}
                        signIn({ email: mail, token: s.token, key: b64u(key), version: 0, at: 0, first: true });
                        TV.log("account: signed in from the phone");
                        return syncNow(true);
                    }).then(function () { if (onDone) onDone(); }, function (e) { if (onError) onError(e); });
                }, function () { if (!stop) timer = setTimeout(poll, 4000); });
            })();
            return info;
        });
        return { ready: p, cancel: function () { stop = true; clearTimeout(timer); } };
    }

    /* ---------- the sync ---------- */
    /* The same playlist on two screens: its own number differs (made at random when it was added), so what is synced
       names it by a mark both screens make alike, from its kind, address and user name (never its password): resume
       points, favorites, My List… of the TV's IPTV are found by the phone's IPTV. A playlist this screen has not:
       its things are kept under its mark, for the day it is added. */
    function cyrb53(str) {        // (public domain, by bryc; the same as tools/guides and tools/data)
        var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
        for (var i = 0, ch; i < str.length; i++) { ch = str.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
        h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507); h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
        h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507); h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
        return 4294967296 * (2097151 & h2) + (h1 >>> 0);
    }
    function markOf(s) {
        var where = s.type === "stremio" ? (s.local && !s.authKey ? "local" : String(s.email || s.user || "account")) : s.type === "free" ? "" :
            String(s.server || s.url || s.portal || s.base || ""), who = String(s.user || s.userId || s.mac || "");
        return "~" + cyrb53([s.type, where.trim().toLowerCase().replace(/\/+$/, ""), who.trim().toLowerCase()].join("|")).toString(36);
    }
    function marks() {
        var toMark = [], toLocal = [];
        ((TV.data && TV.data.sources && TV.data.sources()) || []).forEach(function (s) {
            if (!s || !s.id || String(s.id).length < 6) return;
            var m = markOf(s);
            toMark.push([String(s.id), m]); toLocal.push([m, String(s.id)]);
        });
        return { toMark: toMark, toLocal: toLocal };
    }
    function swap(v, pairs) {
        if (v === null || v === undefined || !pairs.length) return v;
        var t = JSON.stringify(v), was = t;
        pairs.forEach(function (p) { if (t.indexOf(p[0]) >= 0) t = t.split(p[0]).join(p[1]); });
        return t === was ? v : JSON.parse(t);
    }
    // this screen's synced keys, as the others see them (playlists by their mark, this screen's own settings left out)
    function snapshot(m) {
        var out = {};
        try {
            for (var i = 0; i < global.localStorage.length; i++) {
                var k = global.localStorage.key(i);
                if (k.indexOf(PFX) !== 0) continue;
                var key = k.slice(PFX.length);
                if (!syncs(key)) continue;
                var v = JSON.parse(global.localStorage.getItem(k));
                if (v === null) continue;
                if (key === "sources" && Array.isArray(v)) v = v.filter(function (x) { return x && x.type !== "stalker"; });
                if (/^prefs(@|$)/.test(key) && v && typeof v === "object") { v = Object.assign({}, v); Object.keys(DEVICE_PREFS).forEach(function (p) { delete v[p]; }); }
                out[key] = swap(v, m.toMark);
            }
        } catch (e) {}
        return out;
    }
    // the same content, whatever order the fields came in
    function canon(v) {
        if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
        if (v && typeof v === "object") return "{" + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ":" + canon(v[k]); }).join(",") + "}";
        return JSON.stringify(v === undefined ? null : v);
    }
    function same(a, b) { return canon(a) === canon(b); }
    function isObj(x) { return !!x && typeof x === "object" && !Array.isArray(x); }
    function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
    function itemId(x) { return isObj(x) && x.id !== undefined ? "id:" + x.id : canon(x); }
    /* Three ways: base (what both had at the last sync), here, there. What only one side changed is taken from it; an
       entry one side removed goes (unless the other changed it); a list keeps what either added; a resume point, a
       reminder (anything with its own time "at") is taken whole from the side that played it last; for the rest,
       the side whose key changed last (newer) */
    function merge3(b, l, r, remoteNewer) {
        if (same(l, r)) return l;
        if (l === undefined) return b !== undefined && same(r, b) ? undefined : r;
        if (r === undefined) return b !== undefined && same(l, b) ? undefined : l;
        if (b !== undefined && same(l, b)) return r;
        if (b !== undefined && same(r, b)) return l;
        if (isObj(l) && isObj(r)) {
            if (typeof l.at === "number" && typeof r.at === "number") return r.at > l.at ? r : l;
            var out = {}, bb = isObj(b) ? b : {}, keys = {};
            Object.keys(l).forEach(function (k) { keys[k] = 1; });
            Object.keys(r).forEach(function (k) { keys[k] = 1; });
            Object.keys(keys).forEach(function (k) {
                var v = merge3(has(bb, k) ? bb[k] : undefined, has(l, k) ? l[k] : undefined, has(r, k) ? r[k] : undefined, remoteNewer);
                if (v !== undefined) out[k] = v;
            });
            return out;
        }
        if (Array.isArray(l) && Array.isArray(r)) {
            var inB = {}, inL = {}, inR = {}, res = [];
            (Array.isArray(b) ? b : []).forEach(function (x) { inB[itemId(x)] = 1; });
            l.forEach(function (x) { inL[itemId(x)] = 1; });
            r.forEach(function (x) { inR[itemId(x)] = 1; });
            // (2.1.1) not removed there; an entry with an id changed there only (a playlist's new password) taken from there
            var bById = {}, rById = {};
            (Array.isArray(b) ? b : []).forEach(function (x) { if (isObj(x) && x.id !== undefined) bById[x.id] = x; });
            r.forEach(function (x) { if (isObj(x) && x.id !== undefined) rById[x.id] = x; });
            l.forEach(function (x) {
                var id = itemId(x);
                if (inB[id] && !inR[id]) return;
                if (isObj(x) && x.id !== undefined && bById[x.id] && rById[x.id] && same(x, bById[x.id]) && !same(x, rById[x.id])) x = rById[x.id];
                res.push(x);
            });
            r.forEach(function (x) { var id = itemId(x); if (!inL[id] && !inB[id]) res.push(x); });            // added there
            return res;
        }
        return remoteNewer ? r : l;
    }
    /* (2.0) A playlist added after the sync that brought its things (My List, resume points… kept under its mark, it
       was not on this screen yet): the same on both sides, so nothing "changed", and they stayed under the mark, out
       of sight. Such a key is written again here, with this screen's own number for that playlist. */
    function holdsMark(key, m) {
        var t = null;
        try { t = global.localStorage.getItem(PFX + key); } catch (e) {}
        return !!t && m.toLocal.some(function (p) { return t.indexOf(p[0]) >= 0; });
    }
    var applying = false;
    function apply(key, v, m) {
        if (CONN.test(key) && (v === null || v === undefined)) return;          // (2.1.1) never emptied by a sync
        applying = true;
        try {
            v = swap(v, m.toLocal);
            if (key === "sources" && Array.isArray(v)) {
                // a playlist new here takes a number of its own (the mark it came with names it on every screen); this
                // screen's MAC portals stay
                v = v.map(function (x) { if (isObj(x) && /^~/.test(String(x.id))) { x = Object.assign({}, x); x.id = TV.uid(); } return x; });
                var mineS = TV.load("sources", []) || [];
                mineS.forEach(function (x) { if (x && x.type === "stalker" && !v.some(function (y) { return y && y.id === x.id; })) v.push(x); });
            }
            if (/^prefs(@|$)/.test(key) && (v === null || isObj(v))) {       // this screen's own settings stay (even when the rest goes)
                var mine = TV.load(key, {}) || {}, gone = v === null;
                v = Object.assign({}, v);
                Object.keys(DEVICE_PREFS).forEach(function (p) { if (has(mine, p)) v[p] = mine[p]; else delete v[p]; });
                if (gone && !Object.keys(v).length) v = null;
            }
            rawSave(key, v);
        } finally { applying = false; }
    }
    // written with the screen's storage as TV.save does, without the profile's renaming (the keys are already full)
    function rawSave(key, v) {
        try { if (v === null || v === undefined) global.localStorage.removeItem(PFX + key); else global.localStorage.setItem(PFX + key, JSON.stringify(v)); } catch (e) {}
        if (TV.forget) TV.forget(key);
    }
    // what both sides had at the last sync (the base of the next merge), kept on this screen
    var baseMemo;
    function base() { if (baseMemo === undefined) { try { baseMemo = JSON.parse(global.localStorage.getItem(PFX + "syncBase") || "null"); } catch (e) { baseMemo = null; } } return baseMemo; }
    function setBase(b) { baseMemo = b; try { if (b) global.localStorage.setItem(PFX + "syncBase", JSON.stringify(b)); else global.localStorage.removeItem(PFX + "syncBase"); } catch (e) {} }
    /* What the screen held for the account before (see signIn): kept on it, and given back to that account (an empty
       start for one it was not). Once per sign in: a sync tried again after it already holds the new account's. */
    function putAside(a, here) {
        var was = null, now = ownerOf(a.email);
        try { was = JSON.parse(global.localStorage.getItem(PFX + "aside") || "null"); } catch (e) {}
        try { global.localStorage.setItem(PFX + "aside", JSON.stringify({ o: a.fresh, k: here })); } catch (e) { TV.log("account: could not put aside what was here: " + e.message); }
        a.aside = 1; setAcct(a);
        return was && was.o === now && isObj(was.k) ? was.k : {};
    }
    var busy = null, soon = null, lastErr = "", dirty = false, pulledAt = 0;
    function syncNow() {
        var a = acct();
        if (!a || !S) return Promise.resolve(false);
        if (busy) return busy;
        var key, changed = [], tries = 0, sent = false;
        dirty = false;
        busy = dataKey(a).then(function (k) {
            key = k;
            return (function round() {
                return api("/v1/sync", {}, a.token).then(function (r) {
                    var remote = {}, rt = {};
                    var got = r.data ? open(key, r.data).then(function (b) {
                        var o = JSON.parse(new TextDecoder().decode(b));
                        if (o.v === 2) { remote = o.keys || {}; rt = o.times || {}; }
                        else Object.keys(o.keys || {}).forEach(function (k2) { var e = o.keys[k2]; if (e && e.v !== null) { remote[k2] = e.v; rt[k2] = e.t; } });   // (the first test accounts)
                    }) : Promise.resolve();
                    return got.then(function () {
                        var m = marks(), here = snapshot(m), local = here, b0 = (a.version && base()) || {}, t = times(), merged = {}, mt = {}, ks = {}, notHere = {};
                        if (a.fresh && !a.aside) {      // another account's history: not merged, put aside
                            local = putAside(a, here);
                            if (here.prefs && !remote.prefs && !local.prefs) local.prefs = here.prefs;    // (its settings stay if the account has none yet)
                        }
                        [local, remote, b0].forEach(function (o) { Object.keys(o).forEach(function (k2) { ks[k2] = 1; }); });
                        Object.keys(ks).forEach(function (k2) {
                            // (2.1.1) not this screen's to take (its playlists with Sync Playlists and Accounts off): kept as it is
                            // (and left out of this screen's base: taken later, they are new here, not removed)
                            if (!syncs(k2)) { notHere[k2] = 1; if (remote[k2] !== undefined) { merged[k2] = remote[k2]; mt[k2] = rt[k2] || 1; } return; }
                            var v = merge3(b0[k2], local[k2], remote[k2], (rt[k2] || 0) > (t[k2] || 0));
                            if (v === undefined) return;
                            merged[k2] = v;
                            mt[k2] = Math.max(rt[k2] || 0, t[k2] || 0) || 1;
                        });
                        // here: what came from there (and for another account, what the screen held goes)
                        Object.keys(Object.assign({}, here, ks)).forEach(function (k2) {
                            if (!syncs(k2)) return;
                            if (same(merged[k2], here[k2]) && !holdsMark(k2, m)) return;
                            apply(k2, merged[k2] === undefined ? null : merged[k2], m);
                            changed.push(k2);
                        });
                        // there: when it differs from what the server has
                        var pushNeeded = !r.data || Object.keys(ks).some(function (k2) { return !same(merged[k2], remote[k2]); });
                        var done = function (version) { var nb = {}; Object.keys(merged).forEach(function (k2) { if (!notHere[k2]) nb[k2] = merged[k2]; }); setBase(nb); Object.keys(mt).forEach(function (k2) { t[k2] = mt[k2]; }); setTimes(t); return version; };
                        if (!pushNeeded) return done(r.version);
                        return seal(key, te.encode(JSON.stringify({ v: 2, keys: merged, times: mt }))).then(function (blob) {
                            return api("/v1/sync", { method: "PUT", body: { base: r.version, data: blob } }, a.token).then(function (w) { sent = true; return done(w.version); }, function (e) {
                                if (e.status === 409 && ++tries < 3) return round();       // another screen wrote first: again, with its data
                                throw e;
                            });
                        });
                    });
                });
            })();
        }).then(function (version) {
            var b = acct();
            if (b) { b.version = version; b.at = Date.now(); delete b.first; delete b.fresh; delete b.aside; setAcct(b); setOwner(ownerOf(b.email)); }
            lastErr = ""; pulledAt = Date.now();
            if (changed.length) TV.log("account: " + changed.length + " things came from another screen (" + changed.slice(0, 6).join(", ") + ")" + (sent ? ", sent" : ""));
            if (changed.some(function (k2) { return /^prefs(@|$)/.test(k2); }) && TV.onPrefsSynced) TV.onPrefsSynced();
            if (changed.some(function (k2) { return RELOAD.test(k2); })) restartWhenIdle();
            if (changed.length && TV.data && TV.data.resumeChanged) { syncFire = true; TV.data.resumeChanged(); syncFire = false; }
            busy = null;
            return true;
        }, function (e) {
            busy = null; dirty = true;
            lastErr = why(e);
            TV.log("account: sync failed: " + (e.code || e.message));
            if (e.status === 401) { setAcct(null); setBase(null); }      // signed out elsewhere (password changed, screen removed)
            fire();
            throw e;
        });
        return busy;
    }
    function syncSoon(ms) {
        clearTimeout(soon);
        soon = setTimeout(function () { syncNow().catch(function () {}); }, ms === undefined ? 4000 : ms);
    }
    /* Profiles, hidden titles or groups from another screen: the page starts again once nothing plays and no key
       came for a minute (they are read at start) */
    var restartTimer = null;
    function restartWhenIdle() {
        clearTimeout(restartTimer);
        (function wait() {
            restartTimer = setTimeout(function () {
                var playing = TV.player && TV.player.current && TV.player.current();
                // nor over a window still open (a code shown to type on another screen, Who's Watching)
                var shown = document.querySelector(".alert.is-open, .menu.is-open, .who.is-open, .pin.is-open");
                if (playing || shown || document.hidden || Date.now() - (TV.keyAt || 0) < 60000) { wait(); return; }
                TV.log("account: restarting to show what came from another screen");
                try { global.location.reload(); } catch (e) {}
            }, 15000);
        })();
    }

    /* Every save of a synced key: its time noted, sent a few seconds later. During a video its resume point is saved
       every few seconds: sent every 2 minutes then, and at once when the video stops (the phone finds it there). */
    var save0 = TV.save, lastPush = 0, syncFire = false;
    function playing() { return !!(TV.player && TV.player.current && TV.player.current()); }
    TV.save = function (key, value) {
        var r = save0.apply(this, arguments);
        // signed in only: without an account the times serve nothing (a first sign in merges both sides)
        if (!applying && acct()) {
            var full = TV.fullKey ? TV.fullKey(key) : key;
            if (syncs(full)) {
                var t = times(); t[full] = Date.now(); setTimes(t); dirty = true;
                if (!/^resume(@|$)/.test(full) || !playing()) syncSoon(3000);
                else if (Date.now() - lastPush > 120000) { lastPush = Date.now(); syncSoon(1000); }
            }
            // (2.0) a playlist added: what the account kept for it becomes its own (holdsMark, above)
            else if (full === "sources") syncSoon(3000);
        }
        return r;
    };
    // a video stopped (js/osd.js): its resume point sent now
    if (TV.data && TV.data.resumeChanged) {
        var rc0 = TV.data.resumeChanged;
        TV.data.resumeChanged = function () { var r = rc0.apply(this, arguments); if (!syncFire && acct() && dirty) { lastPush = Date.now(); syncSoon(300); } return r; };
    }
    setInterval(function () { if (acct() && !document.hidden) syncNow().catch(function () {}); }, 10 * 60 * 1000);
    // APL TV going away (Home, the screen off, another app): what changed goes now; coming back: what the others did
    document.addEventListener("visibilitychange", function () {
        if (!acct()) return;
        if (document.hidden) { if (dirty) { clearTimeout(soon); syncNow().catch(function () {}); } }
        else syncSoon(Date.now() - pulledAt > 5000 ? 200 : 2000);
    });
    global.addEventListener("pagehide", function () { if (acct() && dirty) syncNow().catch(function () {}); });
    setTimeout(function () { if (acct()) syncNow().catch(function () {}); }, 1500);

    /* ---------- the account's page in Settings ---------- */
    function me() { var a = acct(); return a ? api("/v1/me", {}, a.token) : Promise.reject(new Error("signed_out")); }
    function removeDevice(id) { var a = acct(); return api("/v1/devices/" + id, { method: "DELETE" }, a.token); }
    function changePassword(oldPw, newPw) {
        var a = acct(), d, nd, salt = b64u(rand(16));
        return api("/v1/prelogin", { body: { email: a.email } }).then(function (pl) { return derive(oldPw, pl.salt, pl.iter); }).then(function (x) {
            d = x; return derive(newPw, salt, ITER);
        }).then(function (x) {
            nd = x; return seal(nd.kek, unb64u(a.key));
        }).then(function (wkey) { return api("/v1/password", { body: { auth: d.auth, nauth: nd.auth, salt: salt, iter: ITER, wkey: wkey } }, a.token); });
    }
    function deleteAccount(pw) {
        var a = acct();
        return api("/v1/prelogin", { body: { email: a.email } }).then(function (pl) { return derive(pw, pl.salt, pl.iter); }).then(function (d) {
            return api("/v1/account/delete", { body: { auth: d.auth } }, a.token);
        }).then(function () { setAcct(null); setBase(null); });
    }

    /* ---------- (2.0, n°128) to another screen ----------
       Everything this screen holds of yours, the playlists and their logins too (an account never takes those): sealed
       here with a code of 10 letters and digits (AES-GCM, a key from the code), kept by the server one hour under the
       code's fingerprint, given once. The new screen types the code, opens the box and takes it all, then restarts.
       A computer can also keep it in a file. This screen's own settings (picture mode, sound delay…) stay out. */
    var MOVE = /^(sources|debrid|tmdbKey|plexTv|trakt|prefVersion|virtItems)(@[A-Za-z0-9_-]+)?$/;
    function moveKey(k) { return SYNC.test(k) || MOVE.test(k); }
    function packAll() {
        var keys = {}, n = 0;
        for (var i = 0; i < global.localStorage.length; i++) {
            var full = global.localStorage.key(i);
            if (!full || full.indexOf(PFX) !== 0 || !moveKey(full.slice(PFX.length))) continue;
            var k = full.slice(PFX.length), v = global.localStorage.getItem(full);
            if (/^prefs(@|$)/.test(k)) { try { var o = JSON.parse(v) || {}; Object.keys(DEVICE_PREFS).forEach(function (d) { delete o[d]; }); v = JSON.stringify(o); } catch (e) {} }
            keys[k] = v; n++;
        }
        return { app: "APL TV", v: 1, at: Date.now(), from: device(), n: n, keys: keys };
    }
    function summary(pk) {
        var src = [], prof = [];
        try { src = JSON.parse(pk.keys.sources || "[]") || []; } catch (e) {}
        try { prof = JSON.parse(pk.keys.profiles || "[]") || []; } catch (e) {}
        return { from: pk.from || "", at: pk.at || 0, playlists: src.length, names: src.map(function (s) { return s.name || ""; }).filter(Boolean).slice(0, 4), profiles: Array.isArray(prof) ? prof.length : 0 };
    }
    function unpackAll(pk) {
        if (!pk || pk.app !== "APL TV" || !pk.keys) throw new Error(T("This is not something of APL TV."));
        var drop = [];
        for (var i = 0; i < global.localStorage.length; i++) { var full = global.localStorage.key(i); if (full && full.indexOf(PFX) === 0 && moveKey(full.slice(PFX.length))) drop.push(full); }
        // this screen's own settings (picture mode, sound delay…) stay as they are here
        var mine = {};
        drop.forEach(function (f) { if (/^apltv\.prefs(@|$)/.test(f)) { try { mine[f] = JSON.parse(global.localStorage.getItem(f)) || {}; } catch (e) {} } });
        drop.forEach(function (f) { global.localStorage.removeItem(f); });
        Object.keys(pk.keys).forEach(function (k) {
            if (!moveKey(k)) return;
            var v = pk.keys[k], here = mine[PFX + k];
            if (here) { try { var o = JSON.parse(v) || {}; Object.keys(DEVICE_PREFS).forEach(function (d) { if (here[d] !== undefined) o[d] = here[d]; }); v = JSON.stringify(o); } catch (e) {} }
            global.localStorage.setItem(PFX + k, v);
        });
    }
    function moveCode() { var A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", r = rand(10), s = ""; for (var i = 0; i < 10; i++) s += A[r[i] % 32]; return s; }
    function moveId(code) { return S.digest("SHA-256", te.encode("apl-tv-move:" + code)).then(function (h) { return b64u(new Uint8Array(h)); }); }
    function moveOut() {
        needCrypto();
        var code = moveCode(), pk = packAll();
        return Promise.all([moveId(code), derive(code, "move", 100000)]).then(function (r) {
            return seal(r[1].kek, te.encode(JSON.stringify(pk))).then(function (data) { return api("/v1/move", { body: { id: r[0], data: data } }); });
        }).then(function (j) { return { code: normCode(code), expires: j.expires, n: pk.n, sum: summary(pk) }; });
    }
    // the box opened; given once by the server, so kept in memory until "Replace" or "Cancel"
    function moveIn(code) {
        needCrypto();
        code = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
        if (code.length !== 10) return Promise.reject(new Error(T("The code has 10 letters and digits.")));
        return Promise.all([moveId(code), derive(code, "move", 100000)]).then(function (r) {
            return api("/v1/move/" + r[0]).then(function (j) { return open(r[1].kek, j.data); });
        }).then(function (bytes) {
            var pk = JSON.parse(new TextDecoder().decode(bytes));
            return { pack: pk, sum: summary(pk) };
        }, function (e) { if (e && e.status === 404) throw new Error(T("No screen sent anything with this code, or it was more than an hour ago.")); throw e; });
    }

    /* (2.3) the phone as a remote, Watch on TV (js/remote.js): this screen's token for the WebSocket, and what the
       account's screens say to each other sealed with a key made from the data key (the server passes letters only) */
    var remoteKey = null;
    function rkey() {
        var a = acct();
        if (!a || !S) return Promise.reject(new Error("signed_out"));
        if (!remoteKey || remoteKey.of !== a.key) remoteKey = { of: a.key, p: S.digest("SHA-256", te.encode("apl-tv-remote:" + a.key)).then(function (h) { return S.importKey("raw", new Uint8Array(h), "AES-GCM", false, ["encrypt", "decrypt"]); }) };
        return remoteKey.p;
    }
    var remote = {
        token: function () { var a = acct(); return a ? a.token : ""; },
        device: device,
        there: function () { var a = acct(); return a ? api("/v1/remote", {}, a.token) : Promise.reject(new Error("signed_out")); },
        seal: function (text) { return rkey().then(function (k) { return seal(k, te.encode(text)); }); },
        open: function (w) { return rkey().then(function (k) { return open(k, w); }).then(function (b) { return new TextDecoder().decode(b); }); }
    };

    TV.account = {
        remote: remote,
        moveOut: moveOut, moveIn: moveIn, packAll: packAll, unpackAll: unpackAll, summary: summary,
        signedIn: function () { return !!acct(); },
        email: function () { var a = acct(); return a ? a.email : ""; },
        lastSync: function () { var a = acct(); return a ? a.at : 0; },
        lastError: function () { return lastErr; },
        can: function () { return !!S; },
        signUp: signUp, logIn: logIn, logOut: logOut, recover: recover, startLink: startLink, syncNow: syncNow,
        me: me, removeDevice: removeDevice, changePassword: changePassword, deleteAccount: deleteAccount,
        why: why, normCode: normCode, server: server,
        // (2.3) a call to the server with this screen's sign in (js/friends.js)
        call: function (path, o) { var a = acct(); if (!a) { var e = new Error("signed_out"); e.code = "signed_out"; return Promise.reject(e); } return api(path, o || {}, a.token); },
        onChange: function (f) { listeners.push(f); },
        plan: planNow, refreshPlan: refreshPlan, onPlan: function (f) { planListeners.push(f); }
    };
    // (2.0) Supporter or Lifetime: profiles 4 to 6, kids profiles, the map of episode ratings (js/core.js, ui.js, detail.js)
    TV.supporter = function () { var p = planNow().plan; return p === "supporter" || p === "lifetime"; };
})(window);
