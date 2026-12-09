/* APL TV accounts (Cloudflare Worker + D1): one account, every screen in sync.

   What the server holds, and only that:
   - NOT the e-mail address: only its fingerprint (SHA-256 of the server's own secret and the address), enough to find
     the account when the person signs in, useless to anyone who reads the database (an address cannot be read back);
   - a fingerprint of a key derived from the password ON THE DEVICE (PBKDF2): the password itself never leaves the
     device, and the fingerprint is hashed again here with a salt of its own;
   - the person's data (history, resume points, favorites, settings, profiles; never a playlist nor a key) as ONE blob
     encrypted on the device with a key the server never sees (AES-GCM): this server cannot read it, nor can anyone;
   - that data key twice, encrypted: once with the password's key, once with the recovery code's key (given at sign
     up: with it a forgotten password does not lose the data);
   - the screens signed in (a name, when, the hash of their token), and the plan: free, Supporter (until a date) or
     Lifetime, with where it came from (the payment's reference), never a card nor a name.
   No address, no IP, no history kept. The limits of tries are counted per address fingerprint. HTTPS only: a request
   in clear (http://) is refused before anything is read, the pages are sent to https://, browsers are told to keep
   to it (HSTS).

   API (JSON, CORS open: the apps run from file://, app:// and localhost; the key is a Bearer token, no cookie):
     GET  /                         ready
     POST /v1/prelogin              {email} -> {salt, iter} (an unknown address gets a steady fake: no list of users)
     POST /v1/signup                {email, auth, salt, iter, wkey, rsalt, rauth, rwkey, device, human?} -> {token, user}
     POST /v1/login                 {email, auth, device, human?} -> {token, user, wkey}
     POST /v1/logout                (token)
     GET  /v1/me                    (token) -> {user, devices}
     DELETE /v1/devices/<id>        (token) a screen signed out
     GET  /v1/sync                  (token) -> {version, data, updated}
     PUT  /v1/sync                  (token) {base, data} -> {version} | 409 {version} when another screen wrote first
     POST /v1/password              (token) {auth, nauth, salt, iter, wkey} the password changed (data kept)
     POST /v1/recover/start         {email, rauth, human?} -> {rwkey, ticket}
                                    (2.0) these three: a limit per connection (10 sign-ups an hour, 30 sign-ins in 10
                                    minutes, 5 recoveries an hour: 429 {error: "slow"}), and from the site's pages
                                    (Origin https://aplsuite.com) the Cloudflare Turnstile proof in human, checked with
                                    the secret TURNSTILE_SECRET (403 {error: "human"}). The apps send none: not asked.
                                    Also per connection: /v1/prelogin 60 in 15 minutes, /v1/link/start 30 an hour.
     POST /v1/recover/finish        {ticket, auth, salt, iter, wkey, device} -> {token, user}
     POST /v1/account/delete        (token) {auth} everything removed. (2.0) From the site's pages only (Origin
                                    https://aplsuite.com): the site stops a Supporter subscription first; else 403
                                    {error: "site_only"}
     POST /v1/link/start            {pub, device} -> {id, code, expires}         a TV asks to be signed in
     GET  /v1/link/<id>             -> {status, token?, user?, box?}             the TV waits (its address comes in the box)
     GET  /v1/link/code/<code>      (token) -> {pub, device}                     the phone reads what to approve
     POST /v1/link/approve          (token) {code, box}                          the phone signs the TV in
     GET  /link?c=<code>            the phone's page (sign in, then approve the TV: its data key sent encrypted for
                                    that TV only, ECDH P-256)
     POST /v1/party                 {title, pos, playing, name, member} -> party   (2.0) Watch Together: a party starts
     GET  /v1/party/<code>?m=<member>&n=<name> -> party (its code, rev, title, pos, playing, at, by, act, members, now)
     PUT  /v1/party/<code>          {pos, playing, act, title?, name, member} -> party   play, pause, a move, another episode
     POST /v1/party/<code>/leave    {member}
                                    No account needed. A party holds the title (name, year, its ids, season and
                                    episode), where it is, playing or paused, and the first names of its screens (the
                                    profile's name), for 12 hours after its last change. No address, nothing else.
     POST /v1/move                  {id, data} -> {expires}   (2.0) to another screen: what a screen holds, encrypted on it
     GET  /v1/move/<id>             -> {data}                 with a code shown there (id: the code's SHA-256, so the
                                    server never sees the code), kept one hour and given once. No account needed.
     GET  /v1/plan                  (token) -> {plan, until, token}   (2.0) free, supporter or lifetime; token: the
                                    status signed by this server (ECDSA P-256, the secret PLAN_KEY), which the apps check
                                    with the public key they carry: it holds for 7 days without a connection. null when
                                    free, or when PLAN_KEY is not set yet. The plan: the better of what was paid (the
                                    Worker aplsuite-pay writes users.plan, and the end of the period in billing) and
                                    what was given by hand (the table plans).
     POST /v1/admin/plan            {email, plan, until?, days?, ref?} -> {plan, until}   a plan given by hand (before
                                    the payments, a refund, a gift): only with the header X-Admin-Key equal to the
                                    secret ADMIN_KEY; without that secret the route does not exist (404).
     GET  /v1/trakt/info            -> {id}  APL TV's public id on Trakt (the variable TRAKT_ID, set in Cloudflare), for
                                    the screens that link a Trakt account. They then talk to Trakt themselves (its
                                    device flow needs no secret since 2026): no Trakt token ever comes here. 503: not
                                    set up yet. */
"use strict";

const MAX_BLOB = 900 * 1024, LINK_MS = 10 * 60 * 1000, TRY_MAX = 10, TRY_MS = 15 * 60 * 1000;
const SCHEMA = [
    "CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, iter INTEGER NOT NULL, auth TEXT NOT NULL, ssalt TEXT NOT NULL, wkey TEXT NOT NULL, rsalt TEXT NOT NULL, rauth TEXT NOT NULL, rssalt TEXT NOT NULL, rwkey TEXT NOT NULL, plan TEXT NOT NULL DEFAULT 'free', created INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user TEXT NOT NULL, hash TEXT UNIQUE NOT NULL, device TEXT, created INTEGER NOT NULL, seen INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user)",
    "CREATE TABLE IF NOT EXISTS blobs (user TEXT PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS links (id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, pub TEXT NOT NULL, device TEXT, created INTEGER NOT NULL, user TEXT, token TEXT, box TEXT)",
    "CREATE TABLE IF NOT EXISTS tries (k TEXT PRIMARY KEY, n INTEGER NOT NULL, t INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, user TEXT NOT NULL, created INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS config (k TEXT PRIMARY KEY, v TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS parties (code TEXT PRIMARY KEY, data TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS moves (id TEXT PRIMARY KEY, data TEXT NOT NULL, created INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS plans (user TEXT PRIMARY KEY, plan TEXT NOT NULL, until INTEGER NOT NULL, src TEXT, ref TEXT, updated INTEGER NOT NULL)",
    // (2.0) the payments' table, written by the Worker aplsuite-pay only (the same statement as there): read here
    "CREATE TABLE IF NOT EXISTS billing (user TEXT PRIMARY KEY, customer TEXT, sub TEXT, kind TEXT, status TEXT, until INTEGER, cancel INTEGER DEFAULT 0, updated INTEGER)"
];
const MOVE_MS = 3600 * 1000;
const PLAN_TOKEN_MS = 7 * 24 * 3600 * 1000, PLANS = ["free", "supporter", "lifetime"];
const PARTY_MS = 12 * 3600 * 1000, MEMBER_MS = 90 * 1000;
// (2.0) per connection: [how many, in how long] (sign-up, sign-in, recovery, the salt asked before a sign-in, a TV's QR
// code: a household's TVs left on that screen make a new one every 10 minutes); the site's pages, which prove a person is there
const IP_LIMITS = { signup: [10, 3600 * 1000], login: [30, 600 * 1000], recover: [5, 3600 * 1000], prelogin: [60, 900 * 1000], link: [30, 3600 * 1000] };
const SITE_ORIGINS = ["https://aplsuite.com", "https://www.aplsuite.com"];

/* ---------- small tools ---------- */
const enc = new TextEncoder();
function b64u(bytes) { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
function rand(n) { return b64u(crypto.getRandomValues(new Uint8Array(n))); }
async function sha(s) { return b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))); }
function same(a, b) { a = String(a); b = String(b); if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Max-Age": "86400" };
const HSTS = { "Strict-Transport-Security": "max-age=31536000; includeSubDomains" };
function json(o, status) { return new Response(JSON.stringify(o), { status: status || 200, headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, CORS, HSTS) }); }
function err(code, status) { return json({ error: code }, status || 400); }
const okEmail = (e) => typeof e === "string" && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
const okB64 = (s, max) => typeof s === "string" && s.length > 0 && s.length <= (max || 512) && /^[A-Za-z0-9_\-+/=.]+$/.test(s);
const okDevice = (d) => String(d || "").replace(/[\u0000-\u001f<>]/g, "").slice(0, 60) || "APL TV";
// what a screen is told about its account: never an address (the screen knows the one it typed)
function user(u) { return { id: u.id, plan: u.plan, created: u.created }; }

/* ---------- the store (D1; tests give their own) ---------- */
function d1(DB) {
    const one = (q, ...a) => DB.prepare(q).bind(...a).first();
    const run = (q, ...a) => DB.prepare(q).bind(...a).run();
    const all = async (q, ...a) => (await DB.prepare(q).bind(...a).all()).results || [];
    return {
        ready: async () => {
            await DB.batch(SCHEMA.map((q) => DB.prepare(q)));
            // the server's own secret (the fake salts of unknown addresses), made once here: none to type anywhere
            await run("INSERT OR IGNORE INTO config (k, v) VALUES ('pepper', ?)", rand(32));
        },
        pepper: async () => { const r = await one("SELECT v FROM config WHERE k = 'pepper'"); return r ? r.v : ""; },
        userByEmail: (e) => one("SELECT * FROM users WHERE email = ?", e),
        userById: (id) => one("SELECT * FROM users WHERE id = ?", id),
        addUser: (u) => run("INSERT INTO users (id, email, salt, iter, auth, ssalt, wkey, rsalt, rauth, rssalt, rwkey, plan, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            u.id, u.email, u.salt, u.iter, u.auth, u.ssalt, u.wkey, u.rsalt, u.rauth, u.rssalt, u.rwkey, u.plan, u.created),
        setPassword: (id, p) => run("UPDATE users SET salt = ?, iter = ?, auth = ?, ssalt = ?, wkey = ? WHERE id = ?", p.salt, p.iter, p.auth, p.ssalt, p.wkey, id),
        delUser: (id) => DB.batch([DB.prepare("DELETE FROM users WHERE id = ?").bind(id), DB.prepare("DELETE FROM sessions WHERE user = ?").bind(id), DB.prepare("DELETE FROM blobs WHERE user = ?").bind(id), DB.prepare("DELETE FROM plans WHERE user = ?").bind(id), DB.prepare("DELETE FROM links WHERE user = ?").bind(id), DB.prepare("DELETE FROM tickets WHERE user = ?").bind(id)]),
        addSession: (s) => run("INSERT INTO sessions (id, user, hash, device, created, seen) VALUES (?, ?, ?, ?, ?, ?)", s.id, s.user, s.hash, s.device, s.created, s.seen),
        sessionByHash: (h) => one("SELECT * FROM sessions WHERE hash = ?", h),
        seen: (id, t) => run("UPDATE sessions SET seen = ? WHERE id = ?", t, id),
        sessions: (u) => all("SELECT id, device, created, seen FROM sessions WHERE user = ? ORDER BY seen DESC", u),
        delSession: (id, u) => run("DELETE FROM sessions WHERE id = ? AND user = ?", id, u),
        delOtherSessions: (u, keep) => run("DELETE FROM sessions WHERE user = ? AND id != ?", u, keep),
        blob: (u) => one("SELECT version, data, updated FROM blobs WHERE user = ?", u),
        putBlob: async (u, base, data, t) => {
            if (!base) { const r = await run("INSERT OR IGNORE INTO blobs (user, version, data, updated) VALUES (?, 1, ?, ?)", u, data, t); return r.meta && r.meta.changes ? 1 : 0; }
            const r = await run("UPDATE blobs SET version = version + 1, data = ?, updated = ? WHERE user = ? AND version = ?", data, t, u, base);
            return r.meta && r.meta.changes ? base + 1 : 0;
        },
        addLink: (l) => run("INSERT INTO links (id, code, pub, device, created) VALUES (?, ?, ?, ?, ?)", l.id, l.code, l.pub, l.device, l.created),
        link: (id) => one("SELECT * FROM links WHERE id = ?", id),
        linkByCode: (c) => one("SELECT * FROM links WHERE code = ?", c),
        approveLink: (id, u, token, box) => run("UPDATE links SET user = ?, token = ?, box = ? WHERE id = ? AND user IS NULL", u, token, box, id),
        delLink: (id) => run("DELETE FROM links WHERE id = ?", id),
        oldLinks: (t) => run("DELETE FROM links WHERE created < ?", t),
        tries: (k) => one("SELECT n, t FROM tries WHERE k = ?", k),
        setTries: (k, n, t) => run("INSERT INTO tries (k, n, t) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET n = excluded.n, t = excluded.t", k, n, t),
        delTries: (k) => run("DELETE FROM tries WHERE k = ?", k),
        addTicket: (id, u, t) => run("INSERT INTO tickets (id, user, created) VALUES (?, ?, ?)", id, u, t),
        takeTicket: async (id, t) => { const r = await one("SELECT * FROM tickets WHERE id = ? AND created > ?", id, t - LINK_MS); await run("DELETE FROM tickets WHERE id = ?", id); return r; },
        party: (c) => one("SELECT code, data, rev, updated FROM parties WHERE code = ?", c),
        addParty: (c, data, t) => run("INSERT INTO parties (code, data, rev, updated) VALUES (?, ?, 1, ?)", c, data, t),
        putParty: (c, data, t, bump) => run("UPDATE parties SET data = ?, rev = rev + ?, updated = ? WHERE code = ?", data, bump ? 1 : 0, t, c),
        delParty: (c) => run("DELETE FROM parties WHERE code = ?", c),
        oldParties: (t) => run("DELETE FROM parties WHERE updated < ?", t),
        move: (id) => one("SELECT id, data, created FROM moves WHERE id = ?", id),
        addMove: (id, data, t) => run("INSERT INTO moves (id, data, created) VALUES (?, ?, ?)", id, data, t),
        delMove: (id) => run("DELETE FROM moves WHERE id = ?", id),
        oldMoves: (t) => run("DELETE FROM moves WHERE created < ?", t),
        plan: (u) => one("SELECT plan, until, src, ref, updated FROM plans WHERE user = ?", u),
        setPlan: (u, x) => run("INSERT INTO plans (user, plan, until, src, ref, updated) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user) DO UPDATE SET plan = excluded.plan, until = excluded.until, src = excluded.src, ref = excluded.ref, updated = excluded.updated",
            u, x.plan, x.until, x.src || null, x.ref || null, x.updated),
        // what was paid: users.plan and the end of the period, both written by aplsuite-pay
        paid: (u) => one("SELECT u.plan AS plan, b.until AS until FROM users u LEFT JOIN billing b ON b.user = u.id WHERE u.id = ?", u)
    };
}

/* ---------- accounts ---------- */
async function fakeSalt(db, email) { return (await sha((await db.pepper()) + ":salt:" + email)).slice(0, 22); }
// an address as the database keeps it: its fingerprint with the server's own secret, never the address
async function mailKey(db, email) { return "h:" + (await sha((await db.pepper()) + ":mail:" + email)); }
async function tooMany(db, k) { const r = await db.tries(k); return !!r && r.n >= TRY_MAX && Date.now() - r.t < TRY_MS; }
async function missed(db, k) { const r = await db.tries(k), now = Date.now(); await db.setTries(k, r && now - r.t < TRY_MS ? r.n + 1 : 1, now); }
// (2.0) a limit per connection, on top of the one per account (the address kept only as a fingerprint, as e-mails are)
async function slowIp(db, req, kind) {
    const ip = req.headers.get("CF-Connecting-IP");
    if (!ip) return false;
    const [max, win] = IP_LIMITS[kind], k = "ip:" + kind + ":" + (await sha((await db.pepper()) + ":ip:" + ip)), r = await db.tries(k), now = Date.now();
    if (r && now - r.t < win) { if (r.n >= max) return true; await db.setTries(k, r.n + 1, r.t); }
    else await db.setTries(k, 1, now);
    return false;
}
// (2.0) the site's pages send Cloudflare Turnstile's proof that a person is there; the apps send none and are not asked
async function notHuman(env, req, b) {
    if (!env.TURNSTILE_SECRET || SITE_ORIGINS.indexOf(req.headers.get("Origin") || "") < 0) return false;
    if (typeof b.human !== "string" || !b.human || b.human.length > 2048) return true;
    const f = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: b.human }), ip = req.headers.get("CF-Connecting-IP");
    if (ip) f.set("remoteip", ip);
    try {
        const r = await (env.__fetch || fetch)("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: f });
        const j = await r.json();
        return !(j && j.success === true);
    } catch (e) { return true; }
}
async function newSession(db, u, device) {
    const token = rand(32), s = { id: rand(9), user: u, hash: await sha(token), device: okDevice(device), created: Date.now(), seen: Date.now() };
    await db.addSession(s);
    return token;
}
async function whoIs(db, req) {
    const m = /^Bearer ([A-Za-z0-9_-]{20,})$/.exec(req.headers.get("Authorization") || "");
    if (!m) return null;
    const s = await db.sessionByHash(await sha(m[1]));
    if (!s) return null;
    const u = await db.userById(s.user);
    if (!u) return null;
    if (Date.now() - s.seen > 3600 * 1000) await db.seen(s.id, Date.now());
    return { u, s };
}
/* ---------- the plan: free, Supporter (until a date), Lifetime ---------- */
// what an account has now: a Supporter whose date has passed is free again (nothing of it is removed)
function planNow(row, now) {
    if (!row || row.plan === "free") return { plan: "free", until: 0 };
    if (row.plan === "lifetime") return { plan: "lifetime", until: 0 };
    return row.until > now ? { plan: "supporter", until: row.until } : { plan: "free", until: 0 };
}
// what was paid (aplsuite-pay, Stripe): it sets users.plan back to free itself when a subscription ends. until: the end of
// the period paid, and at least the status's 7 days, so a renewal a little late (Stripe trying the card again) does not
// drop it in between
function paidNow(row, now) {
    if (row && row.plan === "lifetime") return { plan: "lifetime", until: 0 };
    if (row && row.plan === "supporter") return { plan: "supporter", until: Math.max(Number(row.until) || 0, now + PLAN_TOKEN_MS) };
    return { plan: "free", until: 0 };
}
// the better of two: Lifetime, then the Supporter that lasts longer
function better(a, b) {
    const rank = (x) => (x.plan === "lifetime" ? 2 : x.plan === "supporter" ? 1 : 0);
    return rank(a) !== rank(b) ? (rank(a) > rank(b) ? a : b) : (a.until >= b.until ? a : b);
}
let signKey = null, signKeyOf = "";
async function planSigner(env) {
    const k = String(env.PLAN_KEY || "").replace(/\s+/g, "");
    if (!k) return null;
    if (signKey && signKeyOf === k) return signKey;
    const der = Uint8Array.from(atob(k), (c) => c.charCodeAt(0));
    signKey = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    signKeyOf = k;
    return signKey;
}
// {u: the account, p: the plan, t: until (0: for good), i: when signed, e: when the screens ask again at the latest}
async function planToken(env, user, st, now) {
    if (st.plan === "free") return null;
    const key = await planSigner(env);
    if (!key) return null;
    const pay = b64u(enc.encode(JSON.stringify({ u: user, p: st.plan, t: st.until, i: now, e: now + PLAN_TOKEN_MS })));
    const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(pay)));
    return pay + "." + b64u(sig);
}

async function body(req, max) {
    const t = await req.text();
    if (t.length > (max || 64 * 1024)) throw Object.assign(new Error("too_big"), { status: 413 });
    try { return JSON.parse(t || "{}"); } catch (e) { throw Object.assign(new Error("bad_json"), { status: 400 }); }
}

async function route(req, env, db) {
    const url = new URL(req.url), p = url.pathname.replace(/\/+$/, "") || "/", m = req.method;
    if (m === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (p === "/" && m === "GET") return new Response("APL TV accounts: ready", { headers: Object.assign({ "Content-Type": "text/plain" }, CORS) });
    if (p === "/link" && m === "GET") return new Response(LINK_PAGE, { headers: { "Strict-Transport-Security": "max-age=31536000; includeSubDomains", "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; frame-ancestors 'none'", "Referrer-Policy": "no-referrer" } });

    if (p === "/v1/prelogin" && m === "POST") {
        if (await slowIp(db, req, "prelogin")) return err("slow", 429);
        const b = await body(req), email = String(b.email || "").trim().toLowerCase();
        if (!okEmail(email)) return err("email");
        const u = await db.userByEmail(await mailKey(db, email));
        return json(u ? { salt: u.salt, iter: u.iter } : { salt: await fakeSalt(db, email), iter: 300000 });
    }
    if (p === "/v1/signup" && m === "POST") {
        if (await slowIp(db, req, "signup")) return err("slow", 429);
        const b = await body(req), email = String(b.email || "").trim().toLowerCase();
        if (await notHuman(env, req, b)) return err("human", 403);
        if (!okEmail(email)) return err("email");
        if (![b.auth, b.salt, b.rsalt, b.rauth].every((x) => okB64(x, 128)) || !okB64(b.wkey, 512) || !okB64(b.rwkey, 512)) return err("fields");
        const iter = Math.floor(Number(b.iter));
        if (!(iter >= 100000 && iter <= 2000000)) return err("iter");
        const mk = await mailKey(db, email);
        if (await db.userByEmail(mk)) return err("taken", 409);
        const ssalt = rand(16), rssalt = rand(16);
        const u = { id: rand(12), email: mk, salt: b.salt, iter, auth: await sha(ssalt + b.auth), ssalt, wkey: b.wkey, rsalt: b.rsalt, rauth: await sha(rssalt + b.rauth), rssalt, rwkey: b.rwkey, plan: "free", created: Date.now() };
        try { await db.addUser(u); } catch (e) { return err("taken", 409); }
        return json({ token: await newSession(db, u.id, b.device), user: user(u) });
    }
    if (p === "/v1/login" && m === "POST") {
        if (await slowIp(db, req, "login")) return err("slow", 429);
        const b = await body(req), email = String(b.email || "").trim().toLowerCase();
        if (await notHuman(env, req, b)) return err("human", 403);
        if (!okEmail(email) || !okB64(b.auth, 128)) return err("fields");
        const mkl = await mailKey(db, email), k = "login:" + mkl;
        if (await tooMany(db, k)) return err("too_many", 429);
        const u = await db.userByEmail(mkl);
        if (!u || !same(await sha(u.ssalt + b.auth), u.auth)) { await missed(db, k); return err("wrong", 401); }
        await db.delTries(k);
        return json({ token: await newSession(db, u.id, b.device), user: user(u), wkey: u.wkey });
    }
    if (p === "/v1/recover/start" && m === "POST") {
        if (await slowIp(db, req, "recover")) return err("slow", 429);
        const b = await body(req), email = String(b.email || "").trim().toLowerCase();
        if (await notHuman(env, req, b)) return err("human", 403);
        if (!okEmail(email) || !okB64(b.rauth, 128)) return err("fields");
        const mkr = await mailKey(db, email), k = "recover:" + mkr;
        if (await tooMany(db, k)) return err("too_many", 429);
        const u = await db.userByEmail(mkr);
        if (!u || !same(await sha(u.rssalt + b.rauth), u.rauth)) { await missed(db, k); return err("wrong", 401); }
        await db.delTries(k);
        const ticket = rand(24);
        await db.addTicket(await sha(ticket), u.id, Date.now());
        return json({ rwkey: u.rwkey, ticket });
    }
    if (p === "/v1/recover/finish" && m === "POST") {
        const b = await body(req);
        if (typeof b.ticket !== "string" || ![b.auth, b.salt].every((x) => okB64(x, 128)) || !okB64(b.wkey, 512)) return err("fields");
        const t = await db.takeTicket(await sha(b.ticket), Date.now());
        if (!t) return err("ticket", 401);
        const iter = Math.floor(Number(b.iter));
        if (!(iter >= 100000 && iter <= 2000000)) return err("iter");
        const ssalt = rand(16);
        await db.setPassword(t.user, { salt: b.salt, iter, auth: await sha(ssalt + b.auth), ssalt, wkey: b.wkey });
        const u = await db.userById(t.user);
        const token = await newSession(db, u.id, b.device), s = await db.sessionByHash(await sha(token));
        await db.delOtherSessions(u.id, s.id);                   // a reset signs every other screen out
        return json({ token, user: user(u) });
    }

    if (p === "/v1/link/start" && m === "POST") {
        if (await slowIp(db, req, "link")) return err("slow", 429);
        const b = await body(req);
        if (typeof b.pub !== "string" || b.pub.length > 400) return err("fields");
        await db.oldLinks(Date.now() - LINK_MS);
        const id = rand(18);
        for (let i = 0; i < 5; i++) {
            const code = Array.from(crypto.getRandomValues(new Uint8Array(6)), (x) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[x % 32]).join("");
            try { await db.addLink({ id, code, pub: b.pub, device: okDevice(b.device), created: Date.now() }); return json({ id, code, expires: Date.now() + LINK_MS }); } catch (e) { /* the code was taken: another */ }
        }
        return err("busy", 503);
    }
    let mm = /^\/v1\/link\/([A-Za-z0-9_-]{20,30})$/.exec(p);
    if (mm && m === "GET") {
        const l = await db.link(mm[1]);
        if (!l || Date.now() - l.created > LINK_MS) return json({ status: "expired" });
        if (!l.user) return json({ status: "waiting" });
        await db.delLink(l.id);                                       // given once
        const u = await db.userById(l.user);
        return json({ status: "done", token: l.token, box: JSON.parse(l.box), user: u ? user(u) : null });
    }

    /* (2.0) To another screen: a sealed box only the code opens (AES-GCM, made on the screen), found by the code's
       fingerprint, gone after an hour or once taken */
    if (p === "/v1/move" && m === "POST") {
        const b = await body(req, MAX_BLOB + 1024);
        if (!/^[A-Za-z0-9_-]{43}$/.test(b.id || "") || typeof b.data !== "string" || !b.data || b.data.length > MAX_BLOB) return err("fields");
        const now = Date.now();
        await db.oldMoves(now - MOVE_MS);
        try { await db.addMove(b.id, b.data, now); } catch (e) { return err("taken", 409); }
        return json({ expires: now + MOVE_MS });
    }
    mm = /^\/v1\/move\/([A-Za-z0-9_-]{43})$/.exec(p);
    if (mm && m === "GET") {
        const row = await db.move(mm[1]);
        if (!row || Date.now() - row.created > MOVE_MS) return err("no_move", 404);
        await db.delMove(row.id);                                     // given once
        return json({ data: row.data });
    }

    /* (2.0) Watch Together: no account needed (the code is the key). Who changed what last (by, act) tells the others
       "Alex paused"; the members not heard from for 90 s are gone from the list. */
    if (p === "/v1/party" && m === "POST") {
        const b = await body(req, 8 * 1024), st = partyState(b);
        if (!st || !okTitle(b.title)) return err("fields");
        const now = Date.now();
        await db.oldParties(now - PARTY_MS);
        for (let i = 0; i < 5; i++) {
            const code = Array.from(crypto.getRandomValues(new Uint8Array(6)), (x) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[x % 32]).join("");
            const d = { title: b.title, pos: st.pos, playing: st.playing, at: now, by: st.name, byId: st.member, act: "start", members: {} };
            d.members[st.member] = { n: st.name, t: now };
            try { await db.addParty(code, JSON.stringify(d), now); return json(partyView(code, 1, d, st.member, now)); } catch (e) { /* the code was taken: another */ }
        }
        return err("busy", 503);
    }
    mm = /^\/v1\/party\/([A-Z0-9]{6})(\/leave)?$/.exec(p);
    if (mm) {
        const code = mm[1], row = await db.party(code), now = Date.now();
        if (!row || now - row.updated > PARTY_MS) return err("no_party", 404);
        const d = JSON.parse(row.data);
        d.members = d.members || {};
        for (const k of Object.keys(d.members)) if (now - d.members[k].t > MEMBER_MS) delete d.members[k];
        if (m === "GET") {
            const mem = url.searchParams.get("m") || "", name = okName(url.searchParams.get("n"));
            // a screen in the party is written down again every 30 s (not at every look: the database keeps its writes)
            if (okMember(mem) && (!d.members[mem] || now - d.members[mem].t > 30000)) {
                if (!d.members[mem] && Object.keys(d.members).length >= 12) return err("full", 403);
                d.members[mem] = { n: name, t: now };
                await db.putParty(code, JSON.stringify(d), now, false);
            }
            return json(partyView(code, row.rev, d, mem, now));
        }
        const b = await body(req, 8 * 1024);
        if (mm[2] && m === "POST") {
            if (okMember(b.member)) { delete d.members[b.member]; await db.putParty(code, JSON.stringify(d), now, false); }
            return json({ ok: true });
        }
        if (m === "PUT") {
            const st = partyState(b);
            if (!st || (b.title !== undefined && !okTitle(b.title))) return err("fields");
            if (b.title !== undefined) d.title = b.title;
            Object.assign(d, { pos: st.pos, playing: st.playing, at: now, by: st.name, byId: st.member, act: ["play", "pause", "seek", "title"].indexOf(b.act) >= 0 ? b.act : "seek" });
            d.members[st.member] = { n: st.name, t: now };
            await db.putParty(code, JSON.stringify(d), now, true);
            return json(partyView(code, row.rev + 1, d, st.member, now));
        }
        return err("not_found", 404);
    }

    // (2.0) a plan given by hand: only with the secret ADMIN_KEY (unset: this route does not exist)
    if (p === "/v1/admin/plan" && m === "POST") {
        const key = String(env.ADMIN_KEY || "");
        if (!key) return err("not_found", 404);
        if (await tooMany(db, "admin")) return err("too_many", 429);
        if (!same(req.headers.get("X-Admin-Key") || "", key)) { await missed(db, "admin"); return err("not_found", 404); }
        const b = await body(req), email = String(b.email || "").trim().toLowerCase();
        if (!okEmail(email) || PLANS.indexOf(b.plan) < 0) return err("fields");
        const u = await db.userByEmail(await mailKey(db, email));
        if (!u) return err("no_user", 404);
        const now = Date.now(), had = planNow(await db.plan(u.id), now);
        let until = 0;
        if (b.plan === "supporter") {
            // days: added after what is left (a year bought again before its end keeps the days left)
            until = Number(b.days) > 0 ? Math.max(now, had.plan === "supporter" ? had.until : 0) + Math.round(Number(b.days) * 86400000) : Math.floor(Number(b.until) || 0);
            if (!(until > now)) return err("until");
        }
        await db.setPlan(u.id, { plan: b.plan, until, src: "admin", ref: String(b.ref || "").slice(0, 80) || null, updated: now });
        return json({ plan: b.plan, until });
    }

    // signed in from here
    const me = await whoIs(db, req);
    if (!me) return err("signed_out", 401);
    if (p === "/v1/logout" && m === "POST") { await db.delSession(me.s.id, me.u.id); return json({ ok: true }); }
    if (p === "/v1/plan" && m === "GET") {
        const now = Date.now(), st = better(planNow(await db.plan(me.u.id), now), paidNow(await db.paid(me.u.id), now));
        return json({ plan: st.plan, until: st.until, token: await planToken(env, me.u.id, st, now) });
    }
    if (p === "/v1/me" && m === "GET") return json({ user: user(me.u), devices: (await db.sessions(me.u.id)).map((s) => Object.assign(s, { me: s.id === me.s.id })) });
    mm = /^\/v1\/devices\/([A-Za-z0-9_-]{6,20})$/.exec(p);
    if (mm && m === "DELETE") { await db.delSession(mm[1], me.u.id); return json({ ok: true }); }
    if (p === "/v1/sync" && m === "GET") { const b = await db.blob(me.u.id); return json(b || { version: 0, data: null, updated: 0 }); }
    if (p === "/v1/sync" && m === "PUT") {
        const b = await body(req, MAX_BLOB + 4096);
        if (typeof b.data !== "string" || b.data.length > MAX_BLOB) return err("too_big", 413);
        const base = Math.floor(Number(b.base) || 0), v = await db.putBlob(me.u.id, base, b.data, Date.now());
        if (!v) { const cur = await db.blob(me.u.id); return json({ error: "conflict", version: cur ? cur.version : 0 }, 409); }
        return json({ version: v });
    }
    if (p === "/v1/password" && m === "POST") {
        const b = await body(req);
        if (![b.auth, b.nauth, b.salt].every((x) => okB64(x, 128)) || !okB64(b.wkey, 512)) return err("fields");
        if (!same(await sha(me.u.ssalt + b.auth), me.u.auth)) return err("wrong", 401);
        const iter = Math.floor(Number(b.iter));
        if (!(iter >= 100000 && iter <= 2000000)) return err("iter");
        const ssalt = rand(16);
        await db.setPassword(me.u.id, { salt: b.salt, iter, auth: await sha(ssalt + b.nauth), ssalt, wkey: b.wkey });
        await db.delOtherSessions(me.u.id, me.s.id);
        return json({ ok: true });
    }
    if (p === "/v1/account/delete" && m === "POST") {
        if (SITE_ORIGINS.indexOf(req.headers.get("Origin") || "") < 0) return err("site_only", 403);
        const b = await body(req);
        if (!okB64(b.auth, 128) || !same(await sha(me.u.ssalt + b.auth), me.u.auth)) return err("wrong", 401);
        await db.delUser(me.u.id);
        return json({ ok: true });
    }
    mm = /^\/v1\/link\/code\/([A-Z0-9]{6})$/.exec(p);
    if (mm && m === "GET") {
        const l = await db.linkByCode(mm[1]);
        if (!l || l.user || Date.now() - l.created > LINK_MS) return err("code", 404);
        return json({ pub: l.pub, device: l.device });
    }
    if (p === "/v1/link/approve" && m === "POST") {
        const b = await body(req);
        const l = await db.linkByCode(String(b.code || ""));
        if (!l || l.user || Date.now() - l.created > LINK_MS) return err("code", 404);
        if (!b.box || typeof b.box !== "object" || JSON.stringify(b.box).length > 1200) return err("fields");
        const token = await newSession(db, me.u.id, l.device);
        await db.approveLink(l.id, me.u.id, token, JSON.stringify(b.box));
        return json({ ok: true, device: l.device });
    }
    return err("not_found", 404);
}

/* ---------- Watch Together: what a screen may send, what it is told ---------- */
const okMember = (s) => typeof s === "string" && /^[A-Za-z0-9_-]{8,24}$/.test(s);
const okName = (s) => String(s || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 30) || "APL TV";
function okTitle(t) { return !!t && typeof t === "object" && typeof t.t === "string" && t.t.length > 0 && JSON.stringify(t).length <= 1500; }
function partyState(b) {
    if (!b || !okMember(b.member) || typeof b.playing !== "boolean" || typeof b.pos !== "number" || !isFinite(b.pos) || b.pos < 0 || b.pos > 86400) return null;
    return { pos: Math.round(b.pos * 10) / 10, playing: b.playing, member: b.member, name: okName(b.name) };
}
function partyView(code, rev, d, mem, now) {
    return { code, rev, title: d.title, pos: d.pos, playing: d.playing, at: d.at, by: d.by, mine: d.byId === mem, act: d.act, now,
             members: Object.keys(d.members || {}).map((k) => ({ n: d.members[k].n, me: k === mem })) };
}

let ready = null;
export default {
    async fetch(req, env) {
        // HTTPS only: in clear, nothing is read (an e-mail, a token, a key would have crossed the network as text)
        const u0 = new URL(req.url);
        if (u0.protocol === "http:" && !env.__store) {
            if (req.method === "GET" && (u0.pathname === "/" || u0.pathname === "/link")) return Response.redirect("https://" + u0.host + u0.pathname + u0.search, 301);
            return err("https_only", 400);
        }
        // Trakt: the app's public id (no database needed)
        if (u0.pathname === "/v1/trakt/info") {
            if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
            return env.TRAKT_ID ? json({ id: String(env.TRAKT_ID) }) : err("no_trakt", 503);
        }
        const db = env.__store || d1(env.DB);
        try {
            if (!env.__store) { ready = ready || db.ready().catch((e) => { ready = null; throw e; }); await ready; }
            return await route(req, env, db);
        } catch (e) {
            return err(e.status ? e.message : "server", e.status || 500);
        }
    }
};

/* ---------- the phone's page: sign in to approve a TV (or open APL TV's account from a browser) ----------
   The password stays in this page: its key is made here (PBKDF2), the data key opened here, then sent to the TV
   encrypted for it alone (ECDH P-256 with the TV's one-time key, AES-GCM). Nothing of it reaches the server. */
const LINK_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>APL TV</title><style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:radial-gradient(120% 100% at 20% 0%,#2a3550 0%,#161c2b 48%,#0d1018 100%);color:#fff;font:16px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif}
.box{width:min(420px,92vw);padding:30px 26px;border-radius:26px;background:rgba(255,255,255,.07);box-shadow:inset 0 0 0 1px rgba(255,255,255,.1),0 30px 60px rgba(0,0,0,.35)}
h1{font-size:26px;margin:0 0 6px}p{color:rgba(255,255,255,.7);margin:0 0 18px}.code{font-size:30px;letter-spacing:6px;font-weight:700;text-align:center;margin:6px 0 18px}
label{display:block;font-size:13px;color:rgba(255,255,255,.6);margin:12px 0 6px}input{width:100%;height:50px;border-radius:14px;border:0;padding:0 16px;font-size:17px;background:rgba(255,255,255,.1);color:#fff;outline:0}input:focus{box-shadow:0 0 0 2px #0a84ff}
button{width:100%;height:52px;margin-top:20px;border:0;border-radius:26px;background:#fff;color:#000;font-size:17px;font-weight:600}button[disabled]{opacity:.5}.alt{background:rgba(255,255,255,.12);color:#fff;margin-top:10px}
.msg{min-height:22px;margin-top:14px;color:#ff9f0a;font-size:14px;text-align:center}.ok{color:#30d158}.hide{display:none}.rec{font-family:ui-monospace,monospace;font-size:20px;letter-spacing:2px;text-align:center;padding:12px;border-radius:14px;background:rgba(255,255,255,.08);user-select:all}
</style></head><body><div class="box" id="box"></div><script>
(function(){
var fr=/^fr/i.test(navigator.language||""),L=function(e,f){return fr?f:e;};
var box=document.getElementById("box"),code=(new URLSearchParams(location.search).get("c")||"").toUpperCase().replace(/[^A-Z0-9]/g,"").slice(0,6);
var te=new TextEncoder();
function b64u(a){var s="";a=new Uint8Array(a);for(var i=0;i<a.length;i++)s+=String.fromCharCode(a[i]);return btoa(s).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"");}
function unb64u(s){s=s.replace(/-/g,"+").replace(/_/g,"/");while(s.length%4)s+="=";var b=atob(s),a=new Uint8Array(b.length);for(var i=0;i<b.length;i++)a[i]=b.charCodeAt(i);return a;}
function api(path,o,token){o=o||{};var h={"Content-Type":"application/json"};if(token)h.Authorization="Bearer "+token;return fetch(path,{method:o.method||(o.body?"POST":"GET"),headers:h,body:o.body?JSON.stringify(o.body):undefined}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||("HTTP "+r.status));return j;});});}
function derive(password,salt,iter){return crypto.subtle.importKey("raw",te.encode(password),"PBKDF2",false,["deriveBits"]).then(function(k){return crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:te.encode("apl-tv:"+salt),iterations:iter},k,512);}).then(function(bits){bits=new Uint8Array(bits);return crypto.subtle.importKey("raw",bits.slice(32),"AES-GCM",false,["encrypt","decrypt"]).then(function(kek){return{auth:b64u(bits.slice(0,32)),kek:kek};});});}
function open(kek,w){var p=w.split(".");return crypto.subtle.decrypt({name:"AES-GCM",iv:unb64u(p[0])},kek,unb64u(p[1]));}
function sealFor(pubJwk,dataKey,email){return crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveKey"]).then(function(eph){return crypto.subtle.importKey("jwk",pubJwk,{name:"ECDH",namedCurve:"P-256"},false,[]).then(function(tv){return crypto.subtle.deriveKey({name:"ECDH",public:tv},eph.privateKey,{name:"AES-GCM",length:256},false,["encrypt"]);}).then(function(k){var iv=crypto.getRandomValues(new Uint8Array(12));return crypto.subtle.encrypt({name:"AES-GCM",iv:iv},k,te.encode(JSON.stringify({k:b64u(dataKey),e:email}))).then(function(ct){return crypto.subtle.exportKey("jwk",eph.publicKey).then(function(epub){return{epub:{kty:epub.kty,crv:epub.crv,x:epub.x,y:epub.y},iv:b64u(iv),ct:b64u(ct)};});});});});}
function draw(html){box.innerHTML=html;}
if(!window.crypto||!crypto.subtle){draw("<h1>APL TV</h1><p>"+L("This page needs a secure browser (https).","Cette page a besoin d'un navigateur récent.")+"</p>");return;}
if(!code){draw("<h1>APL TV</h1><p>"+L("Scan the code on your TV to sign it in to your APL TV account.","Scanne le code affiché sur ta TV pour la connecter à ton compte APL TV.")+"</p>");return;}
function seal(k,b){var iv=crypto.getRandomValues(new Uint8Array(12));return crypto.subtle.encrypt({name:"AES-GCM",iv:iv},k,b).then(function(ct){return b64u(iv)+"."+b64u(ct);});}
function recSalt(email){return crypto.subtle.digest("SHA-256",te.encode("apl-tv-recovery:"+email)).then(function(h){return b64u(new Uint8Array(h).slice(0,16));});}
function recCode(){var A="ABCDEFGHJKLMNPQRSTUVWXYZ23456789",r=crypto.getRandomValues(new Uint8Array(20)),s="";for(var i=0;i<20;i++){s+=A[r[i]%32];if(i%4===3&&i<19)s+="-";}return s;}
function approve(tok,dataKey,email){return api("/v1/link/code/"+code,{},tok).then(function(l){return sealFor(JSON.parse(l.pub),dataKey,email);}).then(function(boxed){return api("/v1/link/approve",{body:{code:code,box:boxed}},tok);});}
var mode="in",go,msg;
function form(){
 var nw=mode==="new";
 draw("<h1>"+(nw?L("Create your account","Créer ton compte"):L("Sign in your TV","Connecter ta TV"))+"</h1><p>"+L("Check that this code is the one on your TV:","Vérifie que ce code est celui affiché sur ta TV :")+"</p><div class='code'>"+code+"</div>"+
  "<label>"+L("E-mail","Adresse e-mail")+"</label><input id='e' type='email' autocomplete='username' inputmode='email'>"+
  "<label>"+L("Password","Mot de passe")+(nw?" "+L("(8 characters or more)","(8 caractères ou plus)"):"")+"</label><input id='p' type='password' autocomplete='"+(nw?"new-password":"current-password")+"'>"+
  (nw?"<label>"+L("Password again","Mot de passe à nouveau")+"</label><input id='p2' type='password' autocomplete='new-password'>":"")+
  "<button id='go'>"+(nw?L("Create and sign in the TV","Créer et connecter la TV"):L("Sign in the TV","Connecter la TV"))+"</button>"+
  "<button class='alt' id='sw'>"+(nw?L("I already have an account","J'ai déjà un compte"):L("Create an account (free)","Créer un compte (gratuit)"))+"</button><div class='msg' id='msg'></div>");
 go=document.getElementById("go");msg=document.getElementById("msg");
 document.getElementById("sw").onclick=function(){mode=nw?"in":"new";form();};
 go.onclick=nw?create:signIn;
}
function fail(e,tok){go.disabled=false;var m=e.message;msg.className="msg";msg.textContent=m==="wrong"?L("Wrong e-mail or password.","Adresse e-mail ou mot de passe incorrect."):m==="taken"?L("An account already uses this e-mail address: sign in instead.","Un compte utilise déjà cette adresse : connecte-toi plutôt."):m==="code"?L("This code has expired: show a new one on the TV.","Ce code a expiré : affiche-en un nouveau sur la TV."):m==="too_many"?L("Too many tries: wait 15 minutes.","Trop d'essais : attends 15 minutes."):m==="slow"?L("Too many tries from this connection: wait a little, then try again.","Trop d'essais depuis cette connexion : attends un peu, puis réessaie."):L("It did not work: ","Ça n'a pas marché : ")+m;if(tok)api("/v1/logout",{body:{}},tok).catch(function(){});}
function done(tok,rc){api("/v1/logout",{body:{}},tok).catch(function(){});
 draw("<h1>"+L("Done!","C'est fait !")+"</h1><p class='ok'>"+L("Your TV is signed in. You can close this page.","Ta TV est connectée. Tu peux fermer cette page.")+"</p>"+
  (rc?"<p>"+L("Your recovery code: write it down or take a screenshot, and keep it safe. If you forget your password, it is the only way to get your data back: nobody can do it for you, not even APL TV.","Ton code de secours : note-le ou fais une capture d'écran, et garde-le bien. Si tu oublies ton mot de passe, c'est le seul moyen de retrouver tes données : personne ne peut le faire à ta place, pas même APL TV.")+"</p><div class='rec'>"+rc+"</div>":""));}
function signIn(){
 var email=document.getElementById("e").value.trim().toLowerCase(),pw=document.getElementById("p").value;
 if(!email||!pw){msg.textContent=L("Type your e-mail and your password.","Tape ton adresse e-mail et ton mot de passe.");return;}
 go.disabled=true;msg.className="msg";msg.textContent=L("Signing in…","Connexion…");var tok=null;
 api("/v1/prelogin",{body:{email:email}}).then(function(pl){return derive(pw,pl.salt,pl.iter);}).then(function(d){
  return api("/v1/login",{body:{email:email,auth:d.auth,device:L("Browser","Navigateur")}}).then(function(r){tok=r.token;return open(d.kek,r.wkey);});
 }).then(function(dataKey){return approve(tok,dataKey,email);}).then(function(){done(tok);},function(e){fail(e,tok);});
}
/* a new account made here: its data key and its recovery code are made on this phone, as on a screen (js/account.js) */
function create(){
 var email=document.getElementById("e").value.trim().toLowerCase(),pw=document.getElementById("p").value,pw2=document.getElementById("p2").value;
 if(!/^[^@ ]+@[^@ ]+[.][^@ ]+$/.test(email)){msg.textContent=L("This e-mail address does not look right.","Cette adresse e-mail ne semble pas correcte.");return;}
 if(pw.length<8){msg.textContent=L("The password needs 8 characters or more.","Le mot de passe doit avoir 8 caractères ou plus.");return;}
 if(pw!==pw2){msg.textContent=L("The two passwords are not the same.","Les deux mots de passe ne sont pas les mêmes.");return;}
 go.disabled=true;msg.className="msg";msg.textContent=L("Creating your account…","Création de ton compte…");
 var key=crypto.getRandomValues(new Uint8Array(32)),rc=recCode(),salt=b64u(crypto.getRandomValues(new Uint8Array(16))),rsalt,d,rd,tok=null;
 recSalt(email).then(function(s){rsalt=s;return derive(pw,salt,300000);}).then(function(x){d=x;return derive(rc.replace(/-/g,""),rsalt,300000);}).then(function(x){rd=x;return Promise.all([seal(d.kek,key),seal(rd.kek,key)]);
 }).then(function(w){return api("/v1/signup",{body:{email:email,auth:d.auth,salt:salt,iter:300000,wkey:w[0],rsalt:rsalt,rauth:rd.auth,rwkey:w[1],device:L("Browser","Navigateur")}});
 }).then(function(r){tok=r.token;return approve(tok,key,email);}).then(function(){done(tok,rc);},function(e){fail(e,tok);});
}
form();
})();
</script></body></html>`;
