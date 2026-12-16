// APL TV's account server (worker.js) on this PC, its D1 database replaced by memory.
//   node local.mjs --test      every step a device takes, with the real cryptography (Node's WebCrypto)
//   node local.mjs [port]      a test server on http://127.0.0.1:8789 for a development build of APL TV
//                              (localStorage apltv.accountServer); its data lives as long as it runs
//   Supporter (2.0): the status is signed with %APPDATA%\APL-Account\plan-signing-key.pem when it is there (the
//   apps trust only that key: tools/plan-key.js), and a plan is given by hand with the X-Admin-Key "local-admin".
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const here = path.dirname(fileURLToPath(import.meta.url));
const test = process.argv[2] === "--test", port = Number(process.argv[2]) || 8789;
const copy = path.join(os.tmpdir(), "apl-tv-account-worker.mjs");
fs.copyFileSync(path.join(here, "worker.js"), copy);
const mod = await import(pathToFileURL(copy).href + "?" + Date.now()), worker = mod.default;

/* the store, in memory (the same calls as d1() in worker.js) */
function memory() {
    const users = new Map(), sessions = new Map(), blobs = new Map(), links = new Map(), tries = new Map(), tickets = new Map(), parties = new Map(), moves = new Map(), plans = new Map(), billing = new Map();
    const says = [], cards = new Map(), flinks = new Map(), invites = new Map(), fticks = new Map();      // (2.3)
    let sayId = 0;
    const find = (m, f) => { for (const v of m.values()) if (f(v)) return v; return null; };
    const pep = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
    return {
        ready: async () => {},
        pepper: async () => pep,
        _users: users, _tries: tries,
        userByEmail: async (e) => find(users, (u) => u.email === e),
        userById: async (id) => users.get(id) || null,
        addUser: async (u) => { if (find(users, (x) => x.email === u.email)) throw new Error("UNIQUE"); users.set(u.id, Object.assign({}, u)); },
        setPassword: async (id, p) => Object.assign(users.get(id), p),
        delUser: async (id) => {
            users.delete(id); for (const [k, s] of sessions) if (s.user === id) sessions.delete(k); blobs.delete(id); plans.delete(id);
            for (const c of [...cards.values()]) if (c.user === id) {        // (2.3) its profiles' cards and all that goes with them
                for (const [k, l] of flinks) if (l.a === c.id || l.b === c.id) flinks.delete(k);
                for (const [k, v] of invites) if (v.src === c.id || v.dst === c.id) invites.delete(k);
                for (const [k, t] of fticks) if (t.card === c.id) fticks.delete(k);
                cards.delete(c.id);
            }
        },
        addSession: async (s) => sessions.set(s.id, Object.assign({}, s)),
        sessionByHash: async (h) => find(sessions, (s) => s.hash === h),
        seen: async (id, t) => { const s = sessions.get(id); if (s) s.seen = t; },
        sessions: async (u) => [...sessions.values()].filter((s) => s.user === u).map((s) => ({ id: s.id, device: s.device, created: s.created, seen: s.seen })),
        delSession: async (id, u) => { const s = sessions.get(id); if (s && s.user === u) sessions.delete(id); },
        delOtherSessions: async (u, keep) => { for (const [k, s] of sessions) if (s.user === u && k !== keep) sessions.delete(k); },
        blob: async (u) => blobs.get(u) || null,
        putBlob: async (u, base, data, t) => {
            const b = blobs.get(u);
            if (!base) { if (b) return 0; blobs.set(u, { version: 1, data, updated: t }); return 1; }
            if (!b || b.version !== base) return 0;
            blobs.set(u, { version: base + 1, data, updated: t }); return base + 1;
        },
        addLink: async (l) => { if (find(links, (x) => x.code === l.code)) throw new Error("UNIQUE"); links.set(l.id, Object.assign({ user: null }, l)); },
        link: async (id) => links.get(id) || null,
        linkByCode: async (c) => find(links, (l) => l.code === c),
        approveLink: async (id, u, token, box) => { const l = links.get(id); if (l && !l.user) Object.assign(l, { user: u, token, box }); },
        delLink: async (id) => links.delete(id),
        oldLinks: async (t) => { for (const [k, l] of links) if (l.created < t) links.delete(k); },
        tries: async (k) => tries.get(k) || null,
        setTries: async (k, n, t) => tries.set(k, { n, t }),
        delTries: async (k) => tries.delete(k),
        addTicket: async (id, u, t) => tickets.set(id, { id, user: u, created: t }),
        takeTicket: async (id) => { const t = tickets.get(id) || null; tickets.delete(id); return t; },
        party: async (c) => (parties.has(c) ? Object.assign({}, parties.get(c)) : null),      // a copy, as D1 gives
        addParty: async (c, data, t) => { if (parties.has(c)) throw new Error("UNIQUE"); parties.set(c, { code: c, data, rev: 1, updated: t }); },
        putParty: async (c, data, t, bump) => { const x = parties.get(c); if (x) Object.assign(x, { data, updated: t, rev: x.rev + (bump ? 1 : 0) }); },
        delParty: async (c) => parties.delete(c),
        oldParties: async (t) => { for (const [k, x] of parties) if (x.updated < t) parties.delete(k); },
        move: async (id) => (moves.has(id) ? Object.assign({}, moves.get(id)) : null),
        addMove: async (id, data, t) => { if (moves.has(id)) throw new Error("UNIQUE"); moves.set(id, { id, data, created: t }); },
        delMove: async (id) => moves.delete(id),
        oldMoves: async (t) => { for (const [k, x] of moves) if (x.created < t) moves.delete(k); },
        plan: async (u) => (plans.has(u) ? Object.assign({}, plans.get(u)) : null),
        setPlan: async (u, x) => { plans.set(u, Object.assign({}, x)); },
        // aplsuite-pay's side (users.plan and billing), written by the tests as that Worker would
        _billing: billing,
        paid: async (u) => { const us = users.get(u); if (!us) return null; const b = billing.get(u); return { plan: us.plan, until: b ? b.until : null }; },
        // (2.3) Watch Together's reactions and messages
        addSay: async (s) => { says.push(Object.assign({ id: ++sayId }, s)); },
        says: async (c, since) => says.filter((x) => x.code === c && x.id > since).slice(0, 20).map((x) => Object.assign({}, x)),
        lastSay: async (c) => says.reduce((m, x) => (x.code === c && x.id > m ? x.id : m), 0),
        sayCount: async (c, src, t) => { const l = says.filter((x) => x.code === c && x.t > t); return { n: l.length, mine: l.filter((x) => x.src === src).length }; },
        oldSays: async (t) => { for (let i = says.length - 1; i >= 0; i--) if (says[i].t < t) says.splice(i, 1); },
        // (2.3) friends
        _cards: cards, _links: flinks, _invites: invites,
        card: async (u, pid) => { const c = find(cards, (x) => x.user === u && x.pid === pid); return c ? Object.assign({}, c) : null; },
        cardById: async (id) => (cards.has(id) ? Object.assign({}, cards.get(id)) : null),
        cardByCode: async (code) => { const c = find(cards, (x) => x.code === code); return c ? Object.assign({}, c) : null; },
        addCard: async (c) => { if (find(cards, (x) => x.code === c.code || (x.user === c.user && x.pid === c.pid))) throw new Error("UNIQUE"); cards.set(c.id, Object.assign({}, c, { share: 0, watching: null })); },
        putCard: async (id, f) => { const c = cards.get(id); if (c) Object.assign(c, { name: f.name, color: f.color, share: f.share, watching: f.watching, seen: f.seen }); },
        delCard: async (id) => {
            for (const [k, l] of flinks) if (l.a === id || l.b === id) flinks.delete(k);
            for (const [k, v] of invites) if (v.src === id || v.dst === id) invites.delete(k);
            for (const [k, t] of fticks) if (t.card === id) fticks.delete(k);
            cards.delete(id);
        },
        fLink: async (a, b) => { const l = flinks.get(a + "|" + b) || flinks.get(b + "|" + a); return l ? Object.assign({}, l) : null; },
        addFLink: async (a, b, t) => { if (flinks.has(a + "|" + b)) throw new Error("UNIQUE"); flinks.set(a + "|" + b, { a, b, state: "asked", created: t }); },
        befriend: async (a, b, t) => { const l = flinks.get(a + "|" + b); if (l) Object.assign(l, { state: "friends", created: t }); },
        delFLink: async (a, b) => {
            flinks.delete(a + "|" + b); flinks.delete(b + "|" + a);
            for (const [k, v] of invites) if ((v.src === a && v.dst === b) || (v.src === b && v.dst === a)) invites.delete(k);
        },
        fCount: async (id) => [...flinks.values()].filter((l) => l.a === id || l.b === id).length,
        friends: async (id) => [...flinks.values()].filter((l) => (l.a === id || l.b === id) && l.state === "friends").map((l) => cards.get(l.a === id ? l.b : l.a)).filter(Boolean)
            .map((c) => ({ id: c.id, name: c.name, color: c.color, share: c.share, watching: c.watching, seen: c.seen })),
        asked: async (id) => [...flinks.values()].filter((l) => l.b === id && l.state === "asked").sort((x, y) => y.created - x.created).map((l) => Object.assign({ created: l.created }, cards.get(l.a))),
        sent: async (id) => [...flinks.values()].filter((l) => l.a === id && l.state === "asked").sort((x, y) => y.created - x.created).map((l) => Object.assign({ created: l.created }, cards.get(l.b))),
        addInvite: async (v) => { invites.set(v.id, Object.assign({ state: "sent", updated: v.created }, v)); },
        invitesTo: async (id, since) => [...invites.values()].filter((v) => v.dst === id && v.created > since && v.state === "sent").sort((x, y) => y.created - x.created).slice(0, 10)
            .map((v) => { const c = cards.get(v.src); return { id: v.id, data: v.data, created: v.created, fid: c.id, name: c.name, color: c.color }; }),
        invitesFrom: async (id, since) => [...invites.values()].filter((v) => v.src === id && v.created > since).sort((x, y) => y.created - x.created).slice(0, 30)
            .map((v) => { const c = cards.get(v.dst); return { id: v.id, data: v.data, state: v.state, created: v.created, updated: v.updated, fid: c.id, name: c.name, color: c.color }; }),
        answerInvite: async (id, dst, state, t) => { const v = invites.get(id); if (v && v.dst === dst && v.state === "sent") Object.assign(v, { state, updated: t }); },
        oldInvites: async (t) => { for (const [k, v] of invites) if (v.created < t) invites.delete(k); },
        addFTicket: async (id, card, t) => { fticks.set(id, { id, card, created: t }); },
        fTicket: async (id) => (fticks.has(id) ? Object.assign({}, fticks.get(id)) : null),
        oldFTickets: async (t) => { for (const [k, x] of fticks) if (x.created < t) fticks.delete(k); }
    };
}
const env = { __store: memory(), TRAKT_ID: process.env.TRAKT_ID || "" };          // TRAKT_ID: a test of the Trakt link (a stand-in for Trakt)

/* (2.3) the phone as a remote: Cloudflare's Durable Objects and WebSockets, as worker.js uses them (its class Remote).
   A socket's two ends: the Durable Object holds "server", "client" is the screen's (a real one on the network, below,
   or the tests' own). */
function Sock() { this.readyState = 1; this.peer = null; this.att = null; this.onsend = null; this.onclose = null; this.ctx = null; }
Sock.prototype.send = function (t) { if (this.readyState !== 1) throw new Error("closed"); if (this.onsend) this.onsend(String(t)); };
Sock.prototype.close = function (code, why) { if (this.readyState !== 1) return; this.readyState = 3; if (this.onclose) this.onclose(code || 1000, why || ""); };
Sock.prototype.serializeAttachment = function (a) { this.att = JSON.stringify(a); };
Sock.prototype.deserializeAttachment = function () { return this.att ? JSON.parse(this.att) : null; };
globalThis.WebSocketPair = function () { const c = new Sock(), s = new Sock(); c.peer = s; s.peer = c; this[0] = c; this[1] = s; };
globalThis.WebSocketRequestResponsePair = function (q, a) { this.request = q; this.response = a; };
const remotes = new Map();
env.REMOTE = { idFromName: (n) => String(n), get: (id) => ({ fetch: async (r) => {
    let o = remotes.get(id);
    if (!o) {
        const socks = [], ctx = {
            auto: null,
            acceptWebSocket: (ws, tags) => { ws.ctx = ctx; socks.push({ ws, tags: tags || [] }); },
            getWebSockets: (tag) => socks.filter((x) => x.ws.readyState === 1 && (!tag || x.tags.indexOf(tag) >= 0)).map((x) => x.ws),
            setWebSocketAutoResponse: (pair) => { ctx.auto = pair; }
        };
        o = { ctx, obj: new mod.Remote(ctx, env) };
        ctx.obj = o.obj;
        remotes.set(id, o);
    }
    return o.obj.fetch(r instanceof Request ? r : new Request(r));
} }) };
env.__upgrade = (client) => { const r = new Response(null, { status: 200 }); r.webSocket = client; return r; };
// NO_REMOTE=1 node local.mjs: a server as before 2.3 (no Durable Object), to see the apps hide the Remote
if (process.env.NO_REMOTE) delete env.REMOTE;
// the screen's end: what it says goes to the Durable Object (a "ping" answered at once, as Cloudflare does); its server
// end closed by the object closes the screen's
function said(client, text) {
    const s = client.peer, ctx = s && s.ctx;
    if (!ctx || s.readyState !== 1) return;
    if (ctx.auto && text === ctx.auto.request) { if (client.onsend) client.onsend(ctx.auto.response); return; }
    return ctx.obj.webSocketMessage(s, text);
}
function gone(client, code) {
    const s = client.peer;
    client.readyState = 3;
    if (!s || s.readyState !== 1) return;
    s.readyState = 3;
    return s.ctx.obj.webSocketClose(s, code || 1006, "", false);
}
function linked(client) { const s = client.peer; s.onsend = (t) => { if (client.onsend) client.onsend(t); }; s.onclose = (code, why) => { client.readyState = 3; if (client.onclose) client.onclose(code, why); }; }
/* Supporter: the tests sign with a key of their own; the test server with this PC's key when it has one */
let planPub = null;
if (test) {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    env.PLAN_KEY = Buffer.from(await crypto.subtle.exportKey("pkcs8", kp.privateKey)).toString("base64");
    planPub = kp.publicKey;
    env.ADMIN_KEY = "test-admin";
} else {
    const f = path.join(process.env.APPDATA || os.homedir(), "APL-Account", "plan-key-for-cloudflare.txt");
    if (fs.existsSync(f)) env.PLAN_KEY = fs.readFileSync(f, "utf8").trim();
    env.ADMIN_KEY = "local-admin";
}
const call = async (method, p, body, token, extra) => {
    const h = Object.assign({ "Content-Type": "application/json" }, extra || {});
    if (token) h.Authorization = "Bearer " + token;
    const r = await worker.fetch(new Request("https://accounts" + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined }), env);
    const t = await r.text();
    let j = null; try { j = JSON.parse(t); } catch (e) { j = t; }
    return { status: r.status, j };
};

if (test) {
    /* the device's side: the same cryptography as app/js/account.js */
    const te = new TextEncoder(), S = crypto.subtle;
    const b64u = (a) => Buffer.from(new Uint8Array(a)).toString("base64url"), unb64u = (s) => new Uint8Array(Buffer.from(s, "base64url"));
    const rand = (n) => b64u(crypto.getRandomValues(new Uint8Array(n)));
    async function derive(secret, salt, iter) {
        const k = await S.importKey("raw", te.encode(secret), "PBKDF2", false, ["deriveBits"]);
        const bits = new Uint8Array(await S.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: te.encode("apl-tv:" + salt), iterations: iter }, k, 512));
        return { auth: b64u(bits.slice(0, 32)), kek: await S.importKey("raw", bits.slice(32), "AES-GCM", false, ["encrypt", "decrypt"]) };
    }
    const seal = async (key, bytes) => { const iv = crypto.getRandomValues(new Uint8Array(12)); return b64u(iv) + "." + b64u(await S.encrypt({ name: "AES-GCM", iv }, key, bytes)); };
    const open = async (key, w) => { const [iv, ct] = w.split("."); return new Uint8Array(await S.decrypt({ name: "AES-GCM", iv: unb64u(iv) }, key, unb64u(ct))); };
    let ok = true;
    const expect = (c, what) => { console.log((c ? "OK   " : "FAIL ") + what); if (!c) ok = false; };
    const ITER = 100000, email = "Someone@Example.com", pw = "correct horse battery";

    // sign up: the data key made here, kept twice (password, recovery code)
    const salt = rand(16), d = await derive(pw, salt, ITER), dataKeyBytes = crypto.getRandomValues(new Uint8Array(32));
    const recCode = "ABCD-EFGH-JKLM-NPQR", rsalt = rand(16), rd = await derive(recCode, rsalt, ITER);
    let r = await call("POST", "/v1/signup", { email, auth: d.auth, salt, iter: ITER, wkey: await seal(d.kek, dataKeyBytes), rsalt, rauth: rd.auth, rwkey: await seal(rd.kek, dataKeyBytes), device: "Samsung TV" });
    expect(r.status === 200 && r.j.token && r.j.user.id && r.j.user.email === undefined, "sign up (" + r.status + "), no address in the answer");
    expect([...env.__store._users.values()].every((u) => /^h:/.test(u.email) && u.email.indexOf("example") < 0), "the database keeps the address's fingerprint, never the address");
    const tokA = r.j.token;
    r = await call("POST", "/v1/signup", { email, auth: d.auth, salt, iter: ITER, wkey: "a.b", rsalt, rauth: rd.auth, rwkey: "a.b" });
    expect(r.status === 409, "the same address twice: 409");

    // prelogin: the salt; an unknown address: a steady fake
    r = await call("POST", "/v1/prelogin", { email: "someone@example.com" });
    expect(r.j.salt === salt && r.j.iter === ITER, "prelogin gives the salt");
    const f1 = await call("POST", "/v1/prelogin", { email: "nobody@example.com" }), f2 = await call("POST", "/v1/prelogin", { email: "nobody@example.com" });
    expect(f1.status === 200 && f1.j.salt === f2.j.salt && f1.j.salt !== salt, "an unknown address: the same fake salt each time");

    // log in on a second device: the data key opened there
    r = await call("POST", "/v1/login", { email, auth: (await derive(pw, salt, ITER)).auth, device: "Android phone" });
    expect(r.status === 200 && r.j.wkey, "log in");
    const tokB = r.j.token, keyB = await open(d.kek, r.j.wkey);
    expect(Buffer.from(keyB).equals(Buffer.from(dataKeyBytes)), "the second device opens the same data key");
    r = await call("POST", "/v1/login", { email, auth: (await derive("wrong", salt, ITER)).auth });
    expect(r.status === 401, "a wrong password: 401");

    // sync: what the server stores is unreadable; two devices writing at once: the second is told
    const dk = await S.importKey("raw", dataKeyBytes, "AES-GCM", false, ["encrypt", "decrypt"]);
    const state = { favs: ["tf1", "m6"], resume: { "m:1": 1234 }, playlists: [{ server: "http://prov.example:8080", user: "john", pass: "secret123" }] };
    const blob = await seal(dk, te.encode(JSON.stringify(state)));
    r = await call("PUT", "/v1/sync", { base: 0, data: blob }, tokA);
    expect(r.status === 200 && r.j.version === 1, "first sync: version 1");
    const stored = (await env.__store.blob([...env.__store._users.values()][0].id)).data;
    expect(!/secret123|john|tf1/.test(stored), "the server holds no readable data");
    r = await call("GET", "/v1/sync", null, tokB);
    const back = JSON.parse(new TextDecoder().decode(await open(dk, r.j.data)));
    expect(r.j.version === 1 && back.playlists[0].pass === "secret123", "the other device reads it back");
    r = await call("PUT", "/v1/sync", { base: 1, data: blob }, tokB);
    expect(r.status === 200 && r.j.version === 2, "device B writes version 2");
    r = await call("PUT", "/v1/sync", { base: 1, data: blob }, tokA);
    expect(r.status === 409 && r.j.version === 2, "device A on an old version: 409 (it merges and tries again)");
    r = await call("GET", "/v1/sync", null, "x".repeat(43));
    expect(r.status === 401, "no token: 401");

    // devices
    r = await call("GET", "/v1/me", null, tokA);
    expect(r.status === 200 && r.j.devices.length === 2 && r.j.devices.some((x) => x.me), "the screens signed in: " + r.j.devices.map((x) => x.device).join(", "));

    // a TV signed in from the phone: its one-time key, the code, the phone approves, the TV opens the data key
    const tvPair = await S.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]);
    const pubJwk = await S.exportKey("jwk", tvPair.publicKey);
    r = await call("POST", "/v1/link/start", { pub: JSON.stringify({ kty: pubJwk.kty, crv: pubJwk.crv, x: pubJwk.x, y: pubJwk.y }), device: "LG TV" });
    expect(r.status === 200 && /^[A-Z2-9]{6}$/.test(r.j.code), "the TV gets a code: " + r.j.code);
    const link = r.j;
    r = await call("GET", "/v1/link/" + link.id);
    expect(r.j.status === "waiting", "the TV waits");
    r = await call("GET", "/v1/link/code/" + link.code, null, tokB);
    const tvPub = await S.importKey("jwk", JSON.parse(r.j.pub), { name: "ECDH", namedCurve: "P-256" }, false, []);
    const eph = await S.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]);
    const shared = await S.deriveKey({ name: "ECDH", public: tvPub }, eph.privateKey, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12)), epub = await S.exportKey("jwk", eph.publicKey);
    // as the phone's page: the data key and the address, for the TV only
    const box = { epub: { kty: epub.kty, crv: epub.crv, x: epub.x, y: epub.y }, iv: b64u(iv), ct: b64u(await S.encrypt({ name: "AES-GCM", iv }, shared, new TextEncoder().encode(JSON.stringify({ k: b64u(keyB), e: "someone@example.com" })))) };
    r = await call("POST", "/v1/link/approve", { code: link.code, box }, tokB);
    expect(r.status === 200, "the phone approves");
    r = await call("GET", "/v1/link/" + link.id);
    expect(r.j.status === "done" && r.j.token, "the TV receives its sign in");
    const tvShared = await S.deriveKey({ name: "ECDH", public: await S.importKey("jwk", r.j.box.epub, { name: "ECDH", namedCurve: "P-256" }, false, []) }, tvPair.privateKey, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    const tvBox = JSON.parse(new TextDecoder().decode(await S.decrypt({ name: "AES-GCM", iv: unb64u(r.j.box.iv) }, tvShared, unb64u(r.j.box.ct))));
    expect(Buffer.from(unb64u(tvBox.k)).equals(Buffer.from(dataKeyBytes)) && tvBox.e === "someone@example.com", "the TV opens the data key and its address (the server never could)");
    const tokTV = r.j.token;
    r = await call("GET", "/v1/link/" + link.id);
    expect(r.j.status === "expired", "the sign in is given once");
    r = await call("GET", "/v1/sync", null, tokTV);
    expect(r.status === 200 && r.j.version === 2, "the TV syncs");

    // (2.3) the phone as a remote: the account's screens by WebSocket, through the account's Durable Object
    const wsOpen = async (tk) => {
        const x = await worker.fetch(new Request("https://accounts/v1/remote/ws", { headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "apl-tv-remote, " + tk } }), env);
        if (!x.webSocket) return { status: x.status };
        const c = x.webSocket, o = { status: 101, c, got: [], closed: 0 };
        c.onsend = (t) => o.got.push(t === "pong" ? t : JSON.parse(t));
        c.onclose = (code) => { o.closed = code; };
        linked(c);
        o.say = async (m) => { await said(c, typeof m === "string" ? m : JSON.stringify(m)); };
        o.peers = () => o.got.filter((g) => g.t === "peers").pop();
        return o;
    };
    r = await call("GET", "/v1/remote", null, tokA);
    expect(r.status === 200 && r.j.ok, "remote: there");
    const keepR = env.REMOTE;
    delete env.REMOTE;
    r = await call("GET", "/v1/remote", null, tokA);
    const noWs = await wsOpen(tokA);
    env.REMOTE = keepR;
    expect(r.status === 404 && r.j.error === "no_remote" && noWs.status === 404, "remote: without its Durable Object, 404 (the apps hide it)");
    expect((await wsOpen("x".repeat(43))).status === 401, "remote: an unknown token, 401");
    const tvS = await wsOpen(tokTV), phS = await wsOpen(tokB);
    expect(tvS.status === 101 && phS.status === 101, "remote: the TV and the phone are in");
    await tvS.say({ t: "hi", tv: 1 });
    await phS.say({ t: "hi", tv: 0 });
    let pp = phS.peers(), tvc = pp && pp.list.filter((x) => x.tv)[0];
    expect(!!(pp && pp.me && tvc && tvc.d === "LG TV" && pp.list.length === 2), "remote: the phone sees the TV by its name (" + (tvc && tvc.d) + ")");
    await phS.say({ t: "to", to: tvc.c, m: "sealed.letters" });
    let gm = tvS.got.filter((g) => g.t === "msg");
    expect(gm.length === 1 && gm[0].from === pp.me && gm[0].m === "sealed.letters", "remote: a message reaches the TV, from the phone");
    await phS.say("ping");
    expect(phS.got.indexOf("pong") >= 0, "remote: ping, pong");
    await phS.say(JSON.stringify({ t: "to", to: tvc.c, m: "x".repeat(20000) }));
    expect(tvS.got.filter((g) => g.t === "msg").length === 1, "remote: a message too long goes nowhere");
    // another account: its own Durable Object, the TV cannot be reached from there
    const xs = rand(16), xd = await derive("other password", xs, ITER);
    const xt = (await call("POST", "/v1/signup", { email: "other@example.com", auth: xd.auth, salt: xs, iter: ITER, wkey: await seal(xd.kek, dataKeyBytes), rsalt: rand(16), rauth: xd.auth, rwkey: await seal(xd.kek, dataKeyBytes), device: "Stranger" })).j.token;
    const xS = await wsOpen(xt);
    await xS.say({ t: "hi", tv: 0 });
    await xS.say({ t: "to", to: tvc.c, m: "hello" });
    expect(xS.peers().list.length === 1 && xS.got.some((g) => g.t === "gone") && tvS.got.filter((g) => g.t === "msg").length === 1, "remote: another account sees only its own screens, and reaches nothing");
    // a screen signed out from Your Screens: cut off at once, the others told
    const tvDev = (await call("GET", "/v1/me", null, tokA)).j.devices.filter((x) => x.device === "LG TV")[0];
    await call("DELETE", "/v1/devices/" + tvDev.id, null, tokA);
    expect(tvS.closed === 4001 && tvS.c.readyState === 3, "remote: the TV signed out from Your Screens is cut off");
    pp = phS.peers();
    expect(pp.list.length === 1 && !pp.list.some((x) => x.tv), "remote: the phone is told the TV left");
    await phS.say({ t: "to", to: tvc.c, m: "x" });
    expect(phS.got.filter((g) => g.t === "gone").length === 1, "remote: a message to it comes back gone");
    expect((await wsOpen(tokTV)).status === 401, "remote: its token no longer opens one");
    if (!ok) console.log("SOME FAILED (remote)");

    // the password changed: the data kept (same data key), the other screens signed out
    const salt2 = rand(16), d2 = await derive("new password!", salt2, ITER);
    r = await call("POST", "/v1/password", { auth: d.auth, nauth: d2.auth, salt: salt2, iter: ITER, wkey: await seal(d2.kek, dataKeyBytes) }, tokA);
    expect(r.status === 200, "password changed");
    r = await call("GET", "/v1/me", null, tokB);
    expect(r.status === 401, "the other screens signed out");
    expect(phS.closed === 4001, "remote: a new password cuts the other screens' sockets off too");
    r = await call("POST", "/v1/login", { email, auth: d2.auth });
    expect(r.status === 200 && Buffer.from(await open(d2.kek, r.j.wkey)).equals(Buffer.from(dataKeyBytes)), "the new password opens the same data");

    // forgotten password: the recovery code opens the data key, a new password is set
    r = await call("POST", "/v1/recover/start", { email, rauth: rd.auth });
    expect(r.status === 200 && r.j.ticket, "recovery code accepted");
    const recKey = await open(rd.kek, r.j.rwkey), salt3 = rand(16), d3 = await derive("third password", salt3, ITER);
    r = await call("POST", "/v1/recover/finish", { ticket: r.j.ticket, auth: d3.auth, salt: salt3, iter: ITER, wkey: await seal(d3.kek, recKey), device: "PC" });
    expect(r.status === 200 && r.j.token, "new password through the recovery code");
    r = await call("GET", "/v1/sync", null, r.j.token);
    const again = JSON.parse(new TextDecoder().decode(await open(dk, r.j.data)));
    expect(again.favs[1] === "m6", "the data is still there after a recovery");
    r = await call("POST", "/v1/recover/start", { email, rauth: (await derive("WRONG-CODE", rsalt, ITER)).auth });
    expect(r.status === 401, "a wrong recovery code: 401");

    // too many wrong passwords: a pause
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await call("POST", "/v1/login", { email, auth: d.auth })).status;
    expect(last === 429, "too many wrong passwords: 429");

    // delete the account
    const tok = (await call("POST", "/v1/recover/finish", { ticket: (await call("POST", "/v1/recover/start", { email: "nobody@example.com", rauth: rd.auth })).j.ticket || "x", auth: d3.auth, salt: salt3, iter: ITER, wkey: "a.b" })).j;
    expect(tok.error === "fields" || tok.error === "ticket", "a recovery for another address does nothing");
    env.__store._tries.clear();          // (the tries are counted under the address's fingerprint)
    r = await call("POST", "/v1/login", { email, auth: d3.auth });
    const tokD = r.j.token;
    r = await call("POST", "/v1/account/delete", { auth: d3.auth }, tokD);
    expect(r.status === 403 && r.j.error === "site_only", "an app cannot delete the account (the site only)");
    r = await call("POST", "/v1/account/delete", { auth: d3.auth }, tokD, { Origin: "https://aplsuite.com" });
    expect(r.status === 200, "account deleted from the site");
    r = await call("POST", "/v1/login", { email, auth: d3.auth });
    expect(r.status === 401, "gone");
    r = await call("GET", "/");
    expect(r.status === 200 && /ready/.test(r.j), "GET /: " + r.j);
    r = await worker.fetch(new Request("https://accounts/link?c=ABC234"), env);
    expect(r.status === 200 && /<title>APL TV<\/title>/.test(await r.text()), "the phone's page");
    console.log(ok ? "\nall good" : "\nSOME FAILED");
    // HTTPS only (on Cloudflare: without a test store)
    let h = await worker.fetch(new Request("http://x.workers.dev/v1/prelogin", { method: "POST", body: JSON.stringify({ email }) }), {});
    expect(h.status === 400 && (await h.json()).error === "https_only", "a request in clear: refused before it is read");
    h = await worker.fetch(new Request("http://x.workers.dev/link?c=ABC234"), {});
    expect(h.status === 301 && /^https:/.test(h.headers.get("location")), "the phone's page in clear: sent to https");
    if (!ok) console.log("SOME FAILED (https)");

    // Trakt: only the app's public id (the screens talk to Trakt themselves, no token comes here)
    const tinfo = async (e) => { const x = await worker.fetch(new Request("https://accounts/v1/trakt/info"), e); let j = null; try { j = await x.json(); } catch (er) {} return { status: x.status, j }; };
    let t = await tinfo({});
    expect(t.status === 503 && t.j.error === "no_trakt", "Trakt not set up yet: 503");
    t = await tinfo({ TRAKT_ID: "public-id" });
    expect(t.status === 200 && t.j.id === "public-id" && Object.keys(t.j).join() === "id", "Trakt: the app's public id, nothing else");
    if (!ok) console.log("SOME FAILED (Trakt)");
    // (2.0) Watch Together
    const title = { t: "Metropolis", y: 1927, k: "m:metropolis:1927", kind: "movies" };
    let pa = await call("POST", "/v1/party", { title, pos: 120, playing: true, name: "Alex", member: "memberAAAA1" });
    expect(pa.status === 200 && /^[A-Z0-9]{6}$/.test(pa.j.code) && pa.j.rev === 1 && pa.j.mine && pa.j.members.length === 1, "party: started, a code of 6");
    const code = pa.j.code;
    let pb = await call("GET", "/v1/party/" + code + "?m=memberBBBB2&n=Sam");
    expect(pb.status === 200 && pb.j.title.t === "Metropolis" && pb.j.pos === 120 && pb.j.playing && !pb.j.mine && pb.j.members.length === 2, "party: a friend joins and sees the title, the minute, two screens");
    pb = await call("PUT", "/v1/party/" + code, { pos: 130.4, playing: false, act: "pause", name: "Sam", member: "memberBBBB2" });
    expect(pb.status === 200 && pb.j.rev === 2 && pb.j.act === "pause", "party: the friend pauses");
    pa = await call("GET", "/v1/party/" + code + "?m=memberAAAA1&n=Alex");
    expect(pa.j.rev === 2 && !pa.j.playing && pa.j.pos === 130.4 && pa.j.by === "Sam" && !pa.j.mine, "party: the first screen is told Sam paused at 130.4");
    expect((await call("PUT", "/v1/party/" + code, { pos: -5, playing: true, name: "x", member: "memberAAAA1" })).status === 400, "party: a wrong minute refused");
    expect((await call("GET", "/v1/party/ZZZZZZ")).status === 404, "party: an unknown code");
    await call("POST", "/v1/party/" + code + "/leave", { member: "memberBBBB2" });
    pa = await call("GET", "/v1/party/" + code + "?m=memberAAAA1&n=Alex");
    expect(pa.j.members.length === 1, "party: the friend left");

    // (2.3) reactions and messages: in their own table, the ones after the last seen
    expect(pa.j.says === undefined, "says: a screen that does not ask (before 2.3) gets none");
    let sx = await call("GET", "/v1/party/" + code + "?m=memberAAAA1&n=Alex&s=new");
    const sn0 = sx.j.sn;
    expect(sx.status === 200 && Array.isArray(sx.j.says) && !sx.j.says.length && sn0 === 0, "says: s=new gives where they stand");
    expect((await call("POST", "/v1/party/" + code + "/say", { member: "memberAAAA1", name: "Alex", k: "r", v: "laugh" })).status === 200, "says: a reaction");
    expect((await call("POST", "/v1/party/" + code + "/say", { from: "phonePPPP99", name: "Sam", k: "t", v: "  hello <b>there</b>  " })).status === 200, "says: a message typed on a phone");
    expect((await call("POST", "/v1/party/" + code + "/say", { member: "memberAAAA1", name: "Alex", k: "p", v: 2 })).status === 200, "says: a message of the list");
    expect((await call("POST", "/v1/party/" + code + "/say", { member: "memberAAAA1", name: "Alex", k: "r", v: "nope" })).status === 400, "says: an unknown reaction is refused");
    expect((await call("POST", "/v1/party/" + code + "/say", { member: "memberAAAA1", name: "Alex", k: "p", v: 99 })).status === 400, "says: an unknown message number is refused");
    expect((await call("POST", "/v1/party/" + code + "/say", { name: "Nobody", k: "r", v: "like" })).status === 400, "says: nobody (no member, no phone) is refused");
    expect((await call("POST", "/v1/party/ZZZZZZ/say", { member: "memberAAAA1", name: "Alex", k: "r", v: "like" })).status === 404, "says: an unknown party");
    sx = await call("GET", "/v1/party/" + code + "?m=memberAAAA1&n=Alex&s=" + sn0);
    expect(sx.j.says.length === 3 && sx.j.says[0].mine && sx.j.says[0].v === "laugh" && !sx.j.says[1].mine && sx.j.says[1].v === "hello b there /b" && sx.j.says[2].v === "2" && sx.j.sn === sx.j.says[2].i,
        "says: the three, in order, mine marked, the text cleaned: " + JSON.stringify(sx.j.says.map((x) => x.v)));
    let sp = await call("GET", "/v1/party/" + code + "?s=" + sn0 + "&f=phonePPPP99");
    expect(sp.j.says[1].mine && !sp.j.says[0].mine, "says: the phone's page knows its own");
    expect((await call("GET", "/v1/party/" + code + "?m=memberAAAA1&n=Alex&s=" + sx.j.sn)).j.says.length === 0, "says: nothing new after the last");
    let codesS = [];
    for (let i = 0; i < 4; i++) codesS.push((await call("POST", "/v1/party/" + code + "/say", { member: "memberAAAA1", name: "Alex", k: "r", v: "love" })).status);
    expect(codesS.slice(0, 2).every((c) => c === 200) && codesS[3] === 429, "says: 5 in 10 s from one screen, then 429 " + codesS.join(","));

    // (2.3) friends: two accounts, a profile each
    const mk = async (mail, pw0) => { const s0 = rand(16), d0 = await derive(pw0, s0, ITER); return (await call("POST", "/v1/signup", { email: mail, auth: d0.auth, salt: s0, iter: ITER, wkey: await seal(d0.kek, dataKeyBytes), rsalt: rand(16), rauth: d0.auth, rwkey: await seal(d0.kek, dataKeyBytes), device: "Test" })).j; };
    const ua = await mk("alex@example.com", "alex password 1"), ub = await mk("sam@example.com", "sam password 12"), uc = await mk("lea@example.com", "lea password 123");
    const fp = (tok, b) => call("POST", "/v1/friends/poll", b, tok);
    let fa = await fp(ua.token, { pid: "main", peek: true });
    expect(fa.status === 200 && fa.j.me === null, "friends: peek without a card: nothing made");
    expect(!env.__store._cards.size, "friends: no card until the profile asks");
    fa = await fp(ua.token, { pid: "main", name: "Alex", color: "#ff375f" });
    let fb = await fp(ub.token, { pid: "p2", name: "Sam <script>", color: "red" }), fc = await fp(uc.token, { pid: "main", name: "Léa", color: "#30d158" });
    expect(fa.status === 200 && /^[A-HJ-NP-Z2-9]{6}$/.test(fa.j.me.code) && fa.j.me.name === "Alex" && !fa.j.me.share && fa.j.friends.length === 0, "friends: a card for the profile, its code " + fa.j.me.code);
    expect(fb.j.me.name === "Sam script" && fb.j.me.color === "#0a84ff", "friends: a name and a colour cleaned");
    expect((await fp(ua.token, { pid: "main", name: "Alex" })).j.me.code === fa.j.me.code, "friends: the same card at the next poll");
    expect((await fp(ua.token, { pid: "../x" })).status === 400, "friends: a wrong profile id refused");
    expect((await fp(null, { pid: "main" })).status === 401, "friends: signed out, 401");
    const codeA = fa.j.me.code, codeC = fc.j.me.code;
    let ad2 = await call("POST", "/v1/friends/add", { pid: "p2", code: codeA.slice(0, 3).toLowerCase() + " " + codeA.slice(3) }, ub.token);
    expect(ad2.status === 200 && ad2.j.state === "asked" && ad2.j.friend.name === "Alex" && ad2.j.friend.email === undefined, "friends: Sam asks Alex (the code typed in small letters, with a space)");
    expect((await call("POST", "/v1/friends/add", { pid: "p2", code: "ZZZZZZ" }, ub.token)).j.error === "no_code", "friends: an unknown code");
    expect((await call("POST", "/v1/friends/add", { pid: "main", code: codeA }, ua.token)).j.error === "self", "friends: your own code");
    fa = await fp(ua.token, { pid: "main" });
    expect(fa.j.asked.length === 1 && fa.j.asked[0].name === "Sam script" && fb.j.sent !== undefined, "friends: Alex sees Sam's request");
    fb = await fp(ub.token, { pid: "p2" });
    expect(fb.j.sent.length === 1 && fb.j.sent[0].name === "Alex", "friends: Sam sees the request waiting");
    expect((await call("POST", "/v1/friends/answer", { pid: "main", id: "nobodyHere12", yes: true }, ua.token)).status === 404, "friends: no request from this one");
    expect((await call("POST", "/v1/friends/answer", { pid: "main", id: fa.j.asked[0].id, yes: true }, ua.token)).status === 200, "friends: Alex accepts");
    fb = await fp(ub.token, { pid: "p2" });
    expect(fb.j.friends.length === 1 && fb.j.friends[0].name === "Alex" && fb.j.friends[0].online && fb.j.friends[0].watching === null && !fb.j.sent.length, "friends: Sam sees Alex, online, nothing of what Alex watches");
    await fp(ua.token, { pid: "main", watching: "Metropolis (1927)" });
    expect((await fp(ub.token, { pid: "p2" })).j.friends[0].watching === null, "friends: what Alex watches stays hidden (off at first)");
    expect((await call("POST", "/v1/friends/share", { pid: "main", on: true }, ua.token)).j.share === true, "friends: Alex shows what Alex watches");
    await fp(ua.token, { pid: "main", watching: "Metropolis (1927)" });
    expect((await fp(ub.token, { pid: "p2" })).j.friends[0].watching === "Metropolis (1927)", "friends: Sam sees it");
    await call("POST", "/v1/friends/share", { pid: "main", on: false }, ua.token);
    expect((await fp(ub.token, { pid: "p2" })).j.friends[0].watching === null, "friends: off again, gone");
    // an invitation, about a party
    const party = (await call("POST", "/v1/party", { title, pos: 0, playing: false, name: "Alex", member: "memberAAAA1" })).j.code;
    const fidB = fb.j.me.id, fidC = fc.j.me.id;
    expect((await call("POST", "/v1/friends/invite", { pid: "main", to: [fidC], party, title, label: "Metropolis (1927)", wait: true }, ua.token)).j.error === "no_friend", "invite: not to someone who is not a friend");
    expect((await call("POST", "/v1/friends/invite", { pid: "main", to: [fidB], party: "ZZZZZZ", title }, ua.token)).j.error === "no_party", "invite: not about a party that does not exist");
    let ivt = await call("POST", "/v1/friends/invite", { pid: "main", to: [fidB, fidC], party, title, label: "Metropolis (1927)", wait: true }, ua.token);
    expect(ivt.status === 200 && ivt.j.sent === 1, "invite: Alex invites Sam (Léa left out, not a friend)");
    fb = await fp(ub.token, { pid: "p2" });
    const inv = fb.j.invites[0];
    expect(fb.j.invites.length === 1 && inv.from.name === "Alex" && inv.party === party && inv.wait === true && inv.title.t === "Metropolis" && inv.label === "Metropolis (1927)", "invite: Sam gets it, with who, the title and the party");
    fa = await fp(ua.token, { pid: "main" });
    expect(fa.j.out.length === 1 && fa.j.out[0].state === "sent" && fa.j.out[0].to.name === "Sam script", "invite: Alex sees it waiting");
    await call("POST", "/v1/friends/reply", { pid: "p2", id: inv.id, state: "joined" }, ub.token);
    fa = await fp(ua.token, { pid: "main" }); fb = await fp(ub.token, { pid: "p2" });
    expect(fa.j.out[0].state === "joined" && !fb.j.invites.length, "invite: Sam joined, Alex sees it; it leaves Sam's list");
    await call("POST", "/v1/friends/reply", { pid: "p2", id: inv.id, state: "declined" }, ub.token);
    expect((await fp(ua.token, { pid: "main" })).j.out[0].state === "joined", "invite: answered once only");
    // the phone page: Alex's TV shows a QR code, the phone types Léa's code
    const ftk = await call("POST", "/v1/friends/ticket", { pid: "main" }, ua.token);
    expect(ftk.status === 200 && ftk.j.ticket && ftk.j.expires > Date.now(), "ticket: for the phone's page");
    expect((await call("POST", "/v1/friends/byticket", { ticket: "wrong", code: codeC })).status === 401, "ticket: a wrong ticket, 401");
    const bt = await call("POST", "/v1/friends/byticket", { ticket: ftk.j.ticket, code: codeC });
    expect(bt.status === 200 && bt.j.state === "asked" && bt.j.friend.name === "Léa", "ticket: the phone asks Léa for Alex's profile");
    fc = await fp(uc.token, { pid: "main" });
    expect(fc.j.asked.length === 1 && fc.j.asked[0].name === "Alex", "ticket: Léa sees Alex's request");
    // Léa adds Alex's code too: friends at once
    expect((await call("POST", "/v1/friends/add", { pid: "main", code: codeA }, uc.token)).j.state === "friends", "friends: asked both ways, friends at once");
    expect((await fp(ua.token, { pid: "main" })).j.friends.length === 2, "friends: Alex has two friends");
    expect((await call("POST", "/v1/friends/remove", { pid: "main", id: fidC }, ua.token)).status === 200 && (await fp(ua.token, { pid: "main" })).j.friends.length === 1, "friends: Léa removed");
    const told = JSON.stringify([await fp(ua.token, { pid: "main" }), await fp(ub.token, { pid: "p2" }), await fp(uc.token, { pid: "main" })]);
    expect(told.indexOf("@") < 0 && told.indexOf("example") < 0, "friends: never an address in what a screen is told");
    let adds = [];
    for (let i = 0; i < 22; i++) adds.push((await call("POST", "/v1/friends/add", { pid: "main", code: "QQQQQ" + (i % 10) }, uc.token)).status);
    expect(adds.filter((x) => x === 429).length >= 2 && adds.indexOf(429) >= 18, "friends: 20 codes an hour per account, then 429");
    // a profile deleted, an account deleted: their cards go, and all that goes with them
    expect((await call("POST", "/v1/friends/forget", { pid: "p2" }, ub.token)).status === 200 && (await fp(ua.token, { pid: "main" })).j.friends.length === 0, "friends: Sam's profile deleted, gone from Alex's friends");
    const before = env.__store._cards.size;
    const dl = await call("POST", "/v1/login", { email: "alex@example.com", auth: (await derive("alex password 1", (await call("POST", "/v1/prelogin", { email: "alex@example.com" })).j.salt, ITER)).auth });
    expect((await call("POST", "/v1/account/delete", { auth: (await derive("alex password 1", (await call("POST", "/v1/prelogin", { email: "alex@example.com" })).j.salt, ITER)).auth }, dl.j.token, { Origin: "https://aplsuite.com" })).status === 200 && env.__store._cards.size === before - 1, "friends: an account deleted takes its cards");
    expect([...env.__store._invites.values()].every((v) => v.src !== fa.j.me.id && v.dst !== fa.j.me.id), "friends: and its invitations");
    // the phone's pages: served, and their script reads (a slip in the page's text would leave a blank page)
    for (const pg of ["/friend?t=abc", "/party?c=ABC234&n=Sam"]) {
        const x = await worker.fetch(new Request("https://accounts" + pg), env), html = await x.text(), js = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));
        let okJs = true; try { new Function(js); } catch (e) { okJs = false; console.log(e.message); }
        expect(x.status === 200 && /connect-src 'self'/.test(x.headers.get("content-security-policy")) && okJs, "page " + pg.split("?")[0] + ": served, its script reads");
    }

    // (2.0) to another screen: a sealed box by the code's fingerprint, given once
    const mid = "A".repeat(43);
    let mv = await call("POST", "/v1/move", { id: mid, data: "iv.sealed" });
    expect(mv.status === 200 && mv.j.expires > Date.now(), "move: the box is kept");
    expect((await call("POST", "/v1/move", { id: mid, data: "other" })).status === 409, "move: the same code twice is refused");
    expect((await call("POST", "/v1/move", { id: "short", data: "x" })).status === 400, "move: a wrong id is refused");
    mv = await call("GET", "/v1/move/" + mid);
    expect(mv.status === 200 && mv.j.data === "iv.sealed", "move: the new screen takes it");
    expect((await call("GET", "/v1/move/" + mid)).status === 404, "move: given once only");

    // (2.0) Supporter: free at first, then given by hand, signed, a refund, a year that ends
    const pe = "plan@example.com", ps = rand(16), pd = await derive("plan password 1", ps, ITER);
    r = await call("POST", "/v1/signup", { email: pe, auth: pd.auth, salt: ps, iter: ITER, wkey: await seal(pd.kek, dataKeyBytes), rsalt: rand(16), rauth: pd.auth, rwkey: await seal(pd.kek, dataKeyBytes), device: "Test" });
    const tokP = r.j.token, uidP = r.j.user.id;
    const admin = async (b, key) => {
        const x = await worker.fetch(new Request("https://accounts/v1/admin/plan", { method: "POST", headers: { "Content-Type": "application/json", "X-Admin-Key": key === undefined ? "test-admin" : key }, body: JSON.stringify(b) }), env);
        return { status: x.status, j: await x.json() };
    };
    const verify = async (tok) => {
        const [pay, sig] = String(tok).split(".");
        const good = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, planPub, unb64u(sig), te.encode(pay));
        return good ? JSON.parse(Buffer.from(pay, "base64url").toString("utf8")) : null;
    };
    let pl = await call("GET", "/v1/plan", null, tokP);
    expect(pl.status === 200 && pl.j.plan === "free" && pl.j.token === null, "plan: a new account is free, no token");
    expect((await call("GET", "/v1/plan")).status === 401, "plan: signed out, 401");
    expect((await admin({ email: pe, plan: "supporter", days: 365 }, "wrong")).status === 404, "plan: a wrong admin key, 404");
    expect((await admin({ email: "nobody@example.com", plan: "supporter", days: 365 })).status === 404, "plan: an unknown address, 404");
    expect((await admin({ email: pe, plan: "gold" })).status === 400, "plan: an unknown plan, 400");
    let ad = await admin({ email: pe, plan: "supporter", days: 365, ref: "test-1" });
    expect(ad.status === 200 && ad.j.until > Date.now() + 364 * 86400000, "plan: Supporter for a year");
    pl = await call("GET", "/v1/plan", null, tokP);
    let tk = await verify(pl.j.token);
    expect(pl.j.plan === "supporter" && tk && tk.u === uidP && tk.p === "supporter" && tk.t === pl.j.until && tk.e - tk.i === 7 * 86400000, "plan: the screen gets it, signed (7 days offline)");
    const bad = pl.j.token.replace(/^([^.]*)\..*$/, "$1") + "." + Buffer.from(new Uint8Array(64)).toString("base64url");
    expect((await verify(bad)) === null, "plan: a forged signature does not pass");
    const edited = Buffer.from(JSON.stringify(Object.assign({}, tk, { p: "lifetime" }))).toString("base64url") + "." + pl.j.token.split(".")[1];
    expect((await verify(edited)) === null, "plan: a status edited by hand does not pass");
    ad = await admin({ email: pe, plan: "supporter", days: 30 });
    expect(ad.j.until > Date.now() + 394 * 86400000, "plan: a month more is added after the days left");
    ad = await admin({ email: pe, plan: "lifetime" });
    pl = await call("GET", "/v1/plan", null, tokP); tk = await verify(pl.j.token);
    expect(pl.j.plan === "lifetime" && tk && tk.p === "lifetime" && tk.t === 0, "plan: Lifetime");
    ad = await admin({ email: pe, plan: "free", ref: "refund" });
    pl = await call("GET", "/v1/plan", null, tokP);
    expect(pl.j.plan === "free" && pl.j.token === null, "plan: a refund, free again");
    env.__store._users.get(uidP) && (await env.__store.setPlan(uidP, { plan: "supporter", until: Date.now() - 1000, updated: Date.now() }));
    pl = await call("GET", "/v1/plan", null, tokP);
    expect(pl.j.plan === "free", "plan: a year that has ended, free");
    // what aplsuite-pay writes (users.plan, billing): read too, the better of the two wins
    const us = env.__store._users.get(uidP), periodEnd = Date.now() + 30 * 86400000;
    us.plan = "supporter"; env.__store._billing.set(uidP, { until: periodEnd });
    pl = await call("GET", "/v1/plan", null, tokP); tk = await verify(pl.j.token);
    expect(pl.j.plan === "supporter" && pl.j.until === periodEnd && tk && tk.p === "supporter", "plan: paid on the site (users.plan), Supporter until the end of the period");
    env.__store._billing.set(uidP, { until: Date.now() - 86400000 });
    pl = await call("GET", "/v1/plan", null, tokP);
    expect(pl.j.plan === "supporter" && pl.j.until >= Date.now() + 7 * 86400000 - 5000, "plan: a renewal a little late, still Supporter (7 days at least)");
    ad = await admin({ email: pe, plan: "supporter", days: 365 });
    pl = await call("GET", "/v1/plan", null, tokP);
    expect(pl.j.plan === "supporter" && pl.j.until === ad.j.until, "plan: paid and given by hand, the longer one");
    await admin({ email: pe, plan: "free" });
    expect(us.plan === "supporter", "plan: a plan by hand does not touch what was paid");
    us.plan = "lifetime";
    pl = await call("GET", "/v1/plan", null, tokP);
    expect(pl.j.plan === "lifetime", "plan: Lifetime bought on the site");
    us.plan = "free"; env.__store._billing.delete(uidP);
    pl = await call("GET", "/v1/plan", null, tokP);
    expect(pl.j.plan === "free" && pl.j.token === null, "plan: a subscription ended (users.plan free), free");
    const keep = env.ADMIN_KEY; delete env.ADMIN_KEY;
    expect((await admin({ email: pe, plan: "lifetime" })).status === 404, "plan: no ADMIN_KEY, no admin route");
    env.ADMIN_KEY = keep;
    // (2.0) a limit per connection, and Turnstile from the site's pages only
    const ipCall = async (p, b, ip, origin) => {
        const h = { "Content-Type": "application/json", "CF-Connecting-IP": ip };
        if (origin) h.Origin = origin;
        const x = await worker.fetch(new Request("https://accounts" + p, { method: "POST", headers: h, body: JSON.stringify(b) }), env);
        return { status: x.status, j: await x.json() };
    };
    let codes = [];
    for (let i = 0; i < 6; i++) codes.push((await ipCall("/v1/recover/start", { email: "x" + i + "@example.com", rauth: "abc" }, "203.0.113.5")).status);
    expect(codes.slice(0, 5).every((c) => c === 401) && codes[5] === 429, "ip: the 6th recovery in an hour from one connection, 429");
    expect((await ipCall("/v1/recover/start", { email: "y@example.com", rauth: "abc" }, "203.0.113.6")).status === 401, "ip: another connection is not slowed");
    const slow = await ipCall("/v1/recover/start", { email: "x@example.com", rauth: "abc" }, "203.0.113.5");
    expect(slow.j.error === "slow", "ip: the error is slow");
    expect([...env.__store._tries.keys()].every((k) => k.indexOf("203.0.113") < 0), "ip: the address is kept as a fingerprint only");
    codes = [];
    for (let i = 0; i < 61; i++) codes.push((await ipCall("/v1/prelogin", { email: "p@example.com" }, "203.0.113.7")).status);
    expect(codes[59] === 200 && codes[60] === 429, "ip: the 61st prelogin in 15 minutes from one connection, 429");
    codes = [];
    for (let i = 0; i < 31; i++) codes.push((await ipCall("/v1/link/start", { pub: "{}", device: "TV" }, "203.0.113.8")).status);
    expect(codes[29] !== 429 && codes[30] === 429, "ip: the 31st TV code in an hour from one connection, 429");
    let asked = [];
    env.TURNSTILE_SECRET = "ts-secret";
    env.__fetch = async (u, o) => { asked.push(String(o.body)); return new Response(JSON.stringify({ success: /response=good/.test(String(o.body)) })); };
    const le = { email: pe, auth: pd.auth, device: "Site" };
    expect((await ipCall("/v1/login", le, "198.51.100.1", "https://aplsuite.com")).status === 403, "human: from the site without a proof, 403");
    expect((await ipCall("/v1/login", Object.assign({ human: "bad" }, le), "198.51.100.1", "https://aplsuite.com")).j.error === "human", "human: a proof Cloudflare refuses, 403 human");
    r = await ipCall("/v1/login", Object.assign({ human: "good" }, le), "198.51.100.1", "https://aplsuite.com");
    expect(r.status === 200 && r.j.token, "human: a good proof, signed in");
    expect(/secret=ts-secret/.test(asked[asked.length - 1]) && /remoteip=198\.51\.100\.1/.test(asked[asked.length - 1]), "human: checked with the secret and the connection's address");
    const n0 = asked.length;
    r = await ipCall("/v1/login", le, "198.51.100.2");
    expect(r.status === 200 && asked.length === n0, "human: an app (no site Origin) is not asked");
    delete env.TURNSTILE_SECRET; delete env.__fetch;
    if (!ok) console.log("SOME FAILED (party, move or plan)");
    process.exit(ok ? 0 : 1);
}

const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const r = await worker.fetch(new Request("http://127.0.0.1:" + port + req.url, { method: req.method, headers: req.headers, body: ["GET", "HEAD", "OPTIONS"].includes(req.method) ? undefined : Buffer.concat(chunks) }), env);
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
});
/* (2.3) a WebSocket (js/remote.js): the handshake and the frames done here (text, ping, close; the screens' messages
   are small), the rest by worker.js and its Durable Object */
srv.on("upgrade", async (req, socket) => {
    socket.on("error", () => {});
    const r = await worker.fetch(new Request("http://127.0.0.1:" + port + req.url, { method: "GET", headers: req.headers }), env);
    if (!r.webSocket) {
        const t = await r.text();
        socket.end("HTTP/1.1 " + r.status + " No\r\nContent-Type: application/json\r\nContent-Length: " + Buffer.byteLength(t) + "\r\nConnection: close\r\n\r\n" + t);
        return;
    }
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\nSec-WebSocket-Protocol: apl-tv-remote\r\n\r\n");
    const client = r.webSocket;
    const frame = (op, data) => {
        const n = data.length, h = n < 126 ? Buffer.from([128 | op, n]) : n < 65536 ? Buffer.from([128 | op, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([128 | op, 127]), Buffer.alloc(8)]);
        if (n >= 65536) h.writeBigUInt64BE(BigInt(n), 2);
        return Buffer.concat([h, data]);
    };
    client.onsend = (t) => { try { socket.write(frame(1, Buffer.from(t))); } catch (e) {} };
    client.onclose = (code) => { try { const b = Buffer.alloc(2); b.writeUInt16BE(code || 1000); socket.write(frame(8, b)); socket.end(); } catch (e) {} };
    linked(client);
    let buf = Buffer.alloc(0);
    socket.on("data", (d) => {
        buf = Buffer.concat([buf, d]);
        for (;;) {
            if (buf.length < 2) return;
            const op = buf[0] & 15, masked = buf[1] & 128;
            let len = buf[1] & 127, at = 2;
            if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
            else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); at = 10; }
            const mask = masked ? buf.subarray(at, at + 4) : null;
            if (masked) at += 4;
            if (buf.length < at + len) return;
            const data = Buffer.from(buf.subarray(at, at + len));
            buf = buf.subarray(at + len);
            if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
            if (op === 1) said(client, data.toString("utf8"));
            else if (op === 9) socket.write(frame(10, data));
            else if (op === 8) { const code = data.length >= 2 ? data.readUInt16BE(0) : 1005; try { socket.write(frame(8, data.subarray(0, 2))); socket.end(); } catch (e) {} gone(client, code); }
        }
    });
    socket.on("close", () => gone(client, 1006));
});
srv.listen(port, "0.0.0.0", () => console.log("APL TV accounts (test, in memory) on http://127.0.0.1:" + port));
