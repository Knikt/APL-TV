// APL TV's data server (worker.js) on this PC.
//   node local.mjs           a test server on port 8790 (development builds: localStorage "apltv.dataServer"), its D1
//                            database in memory; the guides of tools/guides/out (node ../guides/compile.mjs fr ...)
//                            loaded in it at the start
//   node local.mjs --test    asks it what the app asks, against ESPN, TMDB and Cinemeta themselves (the TMDB key is
//                            the one of app/js/keys.local.js, never printed), then the guides: GitHub's signature
//                            checked with a key made here, the pieces cut as D1 cuts them
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const test = process.argv[2] === "--test", port = Number(process.argv[2]) || 8790;
const copy = path.join(os.tmpdir(), "apl-tv-data-worker.mjs");
fs.copyFileSync(path.join(here, "worker.js"), copy);
const worker = (await import(pathToFileURL(copy).href + "?" + Date.now())).default;

/* D1, in memory: the statements worker.js sends, and nothing else */
function memD1() {
    const index = new Map(), shards = new Map(), logos = new Map();
    function run(sql, a) {
        if (/^CREATE TABLE/.test(sql)) return { results: [] };
        // (2.1.3) the logos
        if (/^INSERT OR REPLACE INTO guide_logos \(cc, v, at, head, idx, urls\)/.test(sql)) { logos.set(a[0], { cc: a[0], v: a[1], at: a[2], head: a[3], idx: a[4], urls: a[5] }); return {}; }
        if (/^SELECT at, head, idx, urls FROM guide_logos WHERE cc = \?$/.test(sql)) { const r = logos.get(a[0]); return { results: r ? [r] : [] }; }
        if (/^SELECT cc, head FROM guide_logos$/.test(sql)) return { results: [...logos.values()] };
        if (/^DELETE FROM guide_index WHERE cc = \?$/.test(sql)) { index.delete(a[0]); return {}; }
        if (/^DELETE FROM guide_shard WHERE cc = \? AND v != \?$/.test(sql)) { for (const k of [...shards.keys()]) { const [cc, v] = k.split("|"); if (cc === a[0] && +v !== a[1]) shards.delete(k); } return {}; }
        if (/^INSERT OR REPLACE INTO guide_shard/.test(sql)) { shards.set(a[0] + "|" + a[1] + "|" + a[2], a[3]); return {}; }
        if (/^INSERT OR REPLACE INTO guide_index/.test(sql)) { index.set(a[0], { cc: a[0], v: a[1], at: a[2], head: a[3], idx: a[4] }); return {}; }
        if (/^SELECT COUNT\(\*\) AS n FROM guide_shard/.test(sql)) { let n = 0; for (const k of shards.keys()) if (k.startsWith(a[0] + "|" + a[1] + "|")) n++; return { results: [{ n }] }; }
        if (/^SELECT v, at, head, idx FROM guide_index WHERE cc = \?$/.test(sql)) { const r = index.get(a[0]); return { results: r ? [r] : [] }; }
        if (/^SELECT cc, at, head FROM guide_index/.test(sql)) return { results: [...index.values()].sort((x, y) => x.cc < y.cc ? -1 : 1) };
        if (/FROM json_each\(\?1\)/.test(sql)) {
            // SQLite's substr: from 1, in characters (compile.mjs writes no sign outside the first plane, so the same)
            return { results: JSON.parse(a[0]).map((p) => { const d = shards.get(a[1] + "|" + a[2] + "|" + p[0]); return d === undefined ? null : { r: p[3], d: d.substr(p[1] - 1, p[2]) }; }).filter(Boolean) };
        }
        throw new Error("memD1 does not know: " + sql);
    }
    const stmt = (sql, a = []) => ({ bind: (...b) => stmt(sql, b), run: async () => run(sql, a), all: async () => run(sql, a), first: async () => (run(sql, a).results || [])[0] || null, _: () => run(sql, a) });
    return { prepare: (sql) => stmt(sql), batch: async (list) => list.map((s) => s._()), _index: index, _shards: shards, _logos: logos };
}
// the server's own TMDB key (the secret TMDB_KEY on Cloudflare): here the one of app/js/keys.local.js, never printed
let localKey = "";
try { localKey = (/tmdb\s*:\s*["']([^"']+)["']/.exec(fs.readFileSync(path.join(here, "../../app/js/keys.local.js"), "utf8")) || [])[1] || ""; } catch (e) {}
const env = { GUIDES: memD1(), TMDB_KEY: localKey };

/* GitHub's signature, made here: a key pair of this test, its public half given where worker.js asks GitHub for it */
const GH_JWKS = "https://token.actions.githubusercontent.com/.well-known/jwks";
const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const pubJwk = Object.assign(await crypto.subtle.exportKey("jwk", pair.publicKey), { kid: "local-test", use: "sig" });
const realFetch = globalThis.fetch;
globalThis.fetch = (u, o) => String(u) === GH_JWKS ? Promise.resolve(new Response(JSON.stringify({ keys: [pubJwk] }))) : realFetch(u, o);
const b64u = (b) => Buffer.from(b).toString("base64url");
async function ghToken(claims) {
    const now = Math.floor(Date.now() / 1000);
    const c = Object.assign({ iss: "https://token.actions.githubusercontent.com", aud: "apl-tv-data", repository: "Knikt/apl-tv-guides", ref: "refs/heads/main", iat: now, nbf: now, exp: now + 300 }, claims);
    const h = b64u(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "local-test" })), p = b64u(JSON.stringify(c));
    return h + "." + p + "." + b64u(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(h + "." + p)));
}
const call = async (method, p, body, headers) => {
    const r = await worker.fetch(new Request("https://x" + p, { method, body, headers }), env);
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) {}
    return { status: r.status, j, t };
};
// a compiled country (tools/guides/out) sent as the workflow sends it
async function sendCountry(c, token) {
    for (let s = 0; s < c.shards.length; s++) { const r = await call("PUT", "/v1/guides/" + c.cc + "/" + c.at + "/" + s, c.shards[s], { Authorization: "Bearer " + token }); if (r.status !== 200) return r; }
    const r = await call("PUT", "/v1/guides/" + c.cc + "/" + c.at + "/index", JSON.stringify({ at: c.at, from: c.from, to: c.to, shards: c.shards.length, channels: c.channels, names: c.names }) + "\n" + c.records, { Authorization: "Bearer " + token });
    // (2.1.3) then its logos, as compile.mjs sends them (a file compiled before 2.1.3 has none)
    if (r.status === 200 && c.logoRecords) r.logos = await call("PUT", "/v1/guides/" + c.cc + "/" + c.at + "/logos", JSON.stringify({ at: c.at, names: c.logoNames, logos: c.logoUrls.length, dirs: c.logoDirs }) + "\n" + c.logoRecords + "\n" + c.logoLines.join("\n"), { Authorization: "Bearer " + token });
    return r;
}
const OUT = path.join(here, "../guides/out");

if (!test) {
    const token = await ghToken({});
    for (const f of fs.existsSync(OUT) ? fs.readdirSync(OUT) : []) {
        const c = JSON.parse(fs.readFileSync(path.join(OUT, f), "utf8"));
        const r = await sendCountry(c, token);
        console.log("guide " + c.cc + ": " + (r.status === 200 ? c.channels + " channels" + (r.logos ? ", logos " + (r.logos.status === 200 ? c.logoNames + " names" : r.logos.t) : "") : r.t));
    }
    http.createServer((req, res) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", async () => {
            const body = req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS" ? undefined : Buffer.concat(chunks);
            const r = await worker.fetch(new Request("http://127.0.0.1:" + port + req.url, { method: req.method, body, headers: req.headers }), env);
            res.writeHead(r.status, Object.fromEntries(r.headers));
            res.end(Buffer.from(await r.arrayBuffer()));
        });
    }).listen(port, "0.0.0.0", () => console.log("APL TV data (test) on http://127.0.0.1:" + port));
} else {
    let bad = 0;
    const ok = (c, what) => { console.log((c ? "OK   " : "FAIL ") + what); if (!c) bad++; };
    const get = (p) => call("GET", p);
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, ""), ym = day.slice(0, 6);
    let r = await get("/");
    ok(r.t === "APL TV data: ready", "GET /");
    const keys = ["soccer/eng.1/" + day, "basketball/nba/" + day, "hockey/nhl/" + day, "soccer/fra.1/" + ym, "rugby/all/" + day, "soccer/xxx.bad/" + day, "nope/eng.1/" + day];
    let t0 = Date.now();
    r = await get("/v1/espn?q=" + keys.join(","));
    ok(r.status === 200 && r.j && r.j.r, "scoreboards answered in " + (Date.now() - t0) + " ms, " + (r.t.length / 1024).toFixed(1) + " KB");
    ok(Array.isArray(r.j.r[keys[0]].events), "a day's board has its events (" + r.j.r[keys[0]].events.length + ")");
    ok(Array.isArray(r.j.r[keys[3]].events), "a month's board too (" + r.j.r[keys[3]].events.length + ")");
    ok(r.j.r[keys[6]] === null, "a sport that is not ESPN's: nothing asked");
    const e0 = r.j.r[keys[1]].events[0] || r.j.r[keys[0]].events[0];
    if (e0) ok(e0.date && e0.status && e0.competitions[0].competitors.length === 2 && e0.competitions[0].competitors[0].team.displayName, "an event keeps what Sports reads");
    t0 = Date.now();
    r = await get("/v1/espn?q=" + keys.join(","));
    ok(Date.now() - t0 < 50, "asked again: from memory (" + (Date.now() - t0) + " ms)");
    ok((await get("/v1/espn")).status === 400, "no board asked: 400");
    // (2.3) the sports of people and fields, cricket, and who can be followed
    const evk = ["racing/f1/" + ym, "tennis/atp/" + day, "golf/pga/" + day, "golf/pga/" + ym, "mma/ufc/" + ym, "cricket/all/" + day, "tennis/wta/players", "racing/f1/players", "soccer/eng.1/" + day];
    t0 = Date.now();
    r = await get("/v1/events?q=" + evk.join(","));
    ok(r.status === 200 && r.j && r.j.r, "events answered in " + (Date.now() - t0) + " ms, " + (r.t.length / 1024).toFixed(1) + " KB");
    const ev = (k) => (r.j.r[k] && r.j.r[k].events) || [];
    ok(ev(evk[0]).every((e) => e.kind === "race" && Array.isArray(e.ses)), "F1's month: " + ev(evk[0]).length + " race weekends, " + ev(evk[0]).map((e) => e.short + " (" + e.ses.map((s) => s.n).join(" ") + ")").join(", "));
    ok(ev(evk[1]).every((e) => e.kind === "tour" && Array.isArray(e.m)), "tennis: " + ev(evk[1]).map((e) => e.name + ", " + e.m.length + " singles").join("; "));
    ok(ev(evk[2]).every((e) => e.kind === "golf" && Array.isArray(e.lead)), "golf's day: " + ev(evk[2]).map((e) => e.name + ", leader " + (e.lead[0] ? e.lead[0][1] + " " + e.lead[0][4] : "none")).join("; "));
    ok(Array.isArray(r.j.r[evk[3]] && r.j.r[evk[3]].events), "golf's month (the calendar): " + ev(evk[3]).map((e) => e.short).join(", "));
    ok(ev(evk[4]).every((e) => e.kind === "card" && Array.isArray(e.m)), "UFC's month: " + ev(evk[4]).map((e) => e.name + " (" + e.m.length + " fights)").join("; "));
    ok(ev(evk[5]).every((e) => e.competitions[0].competitors.length === 2 && e.league && e.league.id), "cricket today: " + ev(evk[5]).length + " matches, " + [...new Set(ev(evk[5]).map((e) => e.league.name))].slice(0, 6).join(", "));
    ok((r.j.r[evk[6]] && r.j.r[evk[6]].players.length) > 50 && (r.j.r[evk[7]] && r.j.r[evk[7]].players.length) > 15, "players: WTA " + (r.j.r[evk[6]] && r.j.r[evk[6]].players.length) + ", F1 " + (r.j.r[evk[7]] && r.j.r[evk[7]].players.length) + " (" + (r.j.r[evk[7]] && r.j.r[evk[7]].players.slice(0, 3).map((p) => p[1]).join(", ")) + ")");
    ok(r.j.r[evk[8]] === null, "a team sport is not asked here");
    ok((await get("/v1/info")).j.events === 1, "/v1/info says the screens can ask for them");

    let key = "";
    try { key = (/tmdb\s*:\s*["']([^"']+)["']/.exec(fs.readFileSync(path.join(here, "../../app/js/keys.local.js"), "utf8")) || [])[1] || ""; } catch (e) {}
    if (!key) console.log("(no TMDB key in app/js/keys.local.js: the title pages are not tried)");
    else {
        t0 = Date.now();
        r = await call("GET", "/v1/title?kind=movie&id=603&locale=fr-FR&lang=fr", undefined, { "X-TMDB-Key": key });
        ok(r.status === 200 && r.j.title && r.j.imdbId === "tt0133093", "a movie's page: " + (r.j && r.j.title) + ", " + (r.t.length / 1024).toFixed(1) + " KB, " + (Date.now() - t0) + " ms");
        ok(r.j.imdb > 5 && r.j.cast.length > 5 && r.j.logo && r.j.trailer !== undefined, "with its IMDb rating (" + r.j.imdb + "), cast, logo");
        r = await call("GET", "/v1/title?kind=tv&id=1399&locale=fr-FR&lang=fr", undefined, { "X-TMDB-Key": key });
        ok(r.status === 200 && r.j.seasons > 5, "a series' page: " + (r.j && r.j.title) + ", " + (r.t.length / 1024).toFixed(1) + " KB");
        r = await call("GET", "/v1/season?id=1399&n=1&locale=fr-FR", undefined, { "X-TMDB-Key": key });
        ok(r.status === 200 && r.j.eps && r.j.eps[1] && r.j.eps[1].name, "a season: " + Object.keys((r.j && r.j.eps) || {}).length + " episodes, " + (r.t.length / 1024).toFixed(1) + " KB");
        r = await call("GET", "/v1/title?kind=movie&id=603&locale=fr-FR&lang=fr", undefined, { "X-TMDB-Key": "wrongwrongwrongwrong" });
        ok(r.status === 200, "a title already asked comes from memory");
        r = await call("GET", "/v1/title?kind=movie&id=604&locale=fr-FR&lang=fr", undefined, { "X-TMDB-Key": "wrongwrongwrongwrong" });
        ok(r.status === 401 && r.j.error === "tmdb_key", "a wrong key: 401 tmdb_key");
    }
    ok((await get("/v1/title?kind=movie&id=abc&k=x")).status === 400, "a wrong request: 400");

    /* ---------- TMDB with the server's own key ---------- */
    if (localKey) {
        r = await get("/v1/info");
        ok(r.status === 200 && r.j.tmdb === true, "/v1/info: the server has a TMDB key");
        r = await get("/v1/title?kind=movie&id=27205&locale=fr-FR&lang=fr");
        ok(r.status === 200 && r.j.title, "a title's page without the screen's key: " + (r.j && r.j.title));
        r = await get("/v1/tmdb/trending/movie/week?language=fr-FR&page=1");
        ok(r.status === 200 && r.j.results && r.j.results.length > 5, "TMDB's trending through the server: " + (r.j.results || []).length + " titles, " + (r.t.length / 1024).toFixed(0) + " KB");
        t0 = Date.now(); r = await get("/v1/tmdb/trending/movie/week?page=1&language=fr-FR");
        ok(r.status === 200 && Date.now() - t0 < 30, "the same question in another order: from memory (" + (Date.now() - t0) + " ms)");
        r = await get("/v1/tmdb/search/multi?language=fr-FR&include_adult=false&query=Inception&api_key=someone-else");
        ok(r.status === 200 && r.j.results && r.j.results[0], "a search (a key sent by the screen is ignored): " + (r.j.results[0] && (r.j.results[0].title || r.j.results[0].name)));
        r = await get("/v1/tmdb/account/123");
        ok(r.status === 404, "a TMDB path the app never asks: 404");
        r = await worker.fetch(new Request("https://x/v1/tmdb/trending/movie/week"), { GUIDES: env.GUIDES });
        ok(r.status === 503, "a server without a key: 503 (the app goes back to its own key or nothing)");
    } else console.log("(no TMDB key in app/js/keys.local.js: the server's key is not tried)");

    /* ---------- the guides ---------- */
    console.log("compiling fr and zw (tools/guides/compile.mjs)…");
    execFileSync(process.execPath, [path.join(here, "../guides/compile.mjs"), "fr", "zw"], { stdio: "ignore" });
    const fr = JSON.parse(fs.readFileSync(path.join(OUT, "fr.json"), "utf8")), zw = JSON.parse(fs.readFileSync(path.join(OUT, "zw.json"), "utf8"));
    const good = await ghToken({});
    r = await call("PUT", "/v1/guides/fr/" + fr.at + "/0", fr.shards[0]);
    ok(r.status === 403, "a shard without GitHub's signature: 403");
    for (const [what, claims] of [["another repository", { repository: "someone/apl-tv-guides" }], ["another audience", { aud: "x" }], ["another branch", { ref: "refs/heads/dev" }], ["expired", { exp: Math.floor(Date.now() / 1000) - 10 }]]) {
        r = await call("PUT", "/v1/guides/fr/" + fr.at + "/0", fr.shards[0], { Authorization: "Bearer " + await ghToken(claims) });
        ok(r.status === 403, "signed for " + what + ": 403");
    }
    const parts = good.split(".");
    r = await call("PUT", "/v1/guides/fr/" + fr.at + "/0", fr.shards[0], { Authorization: "Bearer " + parts[0] + "." + b64u(JSON.stringify({ iss: "https://token.actions.githubusercontent.com", aud: "apl-tv-data", repository: "Knikt/apl-tv-guides", ref: "refs/heads/main", exp: 9e9 })) + "." + parts[2] });
    ok(r.status === 403, "a signature taken from another token: 403");
    r = await call("PUT", "/v1/guides/fr/" + fr.at + "/index", JSON.stringify({ at: fr.at, shards: fr.shards.length }) + "\n" + fr.records, { Authorization: "Bearer " + good });
    ok(r.status === 409, "an index before all its shards: 409");
    r = await sendCountry(fr, good);
    ok(r.status === 200 && r.j.shards === fr.shards.length, "France sent: " + r.t);
    r = await sendCountry(zw, good);
    ok(r.status === 200, "Zimbabwe sent");
    const names = ["tf1", "france2", "m6", "#id:tf1.fr", "arte", "canalplus", "nothinglikethis", "#id:nothing.fr"];
    for (let i = 0; i < 3000; i++) names.push("unknownchannel" + i);              // as the S7 asks: thousands, a few found
    t0 = Date.now();
    r = await call("POST", "/v1/guide", JSON.stringify({ cc: "fr", names }), { "Content-Type": "application/json" });
    ok(r.status === 200 && r.j.chans.tf1 && r.j.chans.tf1.length > 10 && r.j.chans["#id:tf1.fr"] && !r.j.chans.nothinglikethis, "France: " + r.j.found + " of " + r.j.asked + " names found in " + (Date.now() - t0) + " ms, " + (r.t.length / 1024).toFixed(0) + " KB");
    ok(r.j.chans.tf1[0].length >= 4 && typeof r.j.chans.tf1[0][2] === "string", "programmes as the helper gives them: " + JSON.stringify(r.j.chans.tf1[0]).slice(0, 100));
    ok(JSON.stringify(r.j.chans.tf1) === JSON.stringify(r.j.chans["#id:tf1.fr"]), "the same channel for its name and its guide id");
    r = await call("POST", "/v1/guide", JSON.stringify({ cc: "de", names }), { "Content-Type": "application/json" });
    ok(r.status === 404, "a country not here: 404");
    // (2.1.3) the channels' logos of the same guides (tools/logos-check.mjs checks them closer, without the network)
    t0 = Date.now();
    r = await call("POST", "/v1/logos", JSON.stringify({ q: { fr: names.slice(0, 600), de: ["zdf"] } }), { "Content-Type": "application/json" });
    ok(r.status === 200 && r.j.logos.fr && /^https:\/\//.test(r.j.logos.fr.tf1 || "") && !r.j.logos.fr.nothinglikethis && !("de" in r.j.logos), "France's logos: " + r.j.found + " of " + r.j.asked + " names in " + (Date.now() - t0) + " ms, " + (r.t.length / 1024).toFixed(1) + " KB, TF1's " + (r.j.logos.fr && r.j.logos.fr.tf1));
    r = await get("/v1/guides");
    ok(r.status === 200 && r.j.guides.length === 2 && r.j.guides[0].logos > 0, "the list: " + r.j.guides.map((g) => g.cc + " " + g.channels + " (" + g.logos + " names with a logo)").join(", "));
    // a new version: the old shards let go
    const fr2 = Object.assign({}, fr, { at: fr.at + 1000 });
    r = await sendCountry(fr2, good);
    ok(r.status === 200 && [...env.GUIDES._shards.keys()].filter((k) => k.startsWith("fr|")).every((k) => k.split("|")[1] === String(fr2.at)), "a new version of France: the old shards let go");
    // stale: more than 14 hours old
    env.GUIDES._index.get("zw").at = Date.now() - 15 * 3600000;
    r = await call("POST", "/v1/guide", JSON.stringify({ cc: "zw", names: ["zbc"] }), { "Content-Type": "application/json" });
    ok(r.status === 404 || r.status === 200, "an old guide (memory kept 10 min, then 404): " + r.status);
    console.log(bad ? "\n" + bad + " FAILED" : "\nall good");
    // HTTPS only, and a limit per address on what costs the server's TMDB key
    r = await worker.fetch(new Request("http://x.workers.dev/v1/info"), env);
    ok(r.status === 400, "a request in clear: refused (" + r.status + ")");
    if (localKey) {
        let limited = 0;
        for (let i = 0; i < 250; i++) { const x = await worker.fetch(new Request("https://x/v1/tmdb/genre/movie/list?language=fr-FR", { headers: { "CF-Connecting-IP": "203.0.113.9" } }), env); if (x.status === 429) limited++; }
        ok(limited >= 9 && limited <= 11, "TMDB through the server: 240 a minute from one address, then 429 (" + limited + " refused of 250)");
    }
    if (bad) console.log(bad + " FAILED (with the last checks)");
    process.exit(bad ? 1 : 0);
}
