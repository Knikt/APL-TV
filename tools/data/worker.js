/* ============================================================
   APL TV's data server (Cloudflare Worker "apl-tv-data"): the public data every screen used to download and read on
   its own, done once here and given back trimmed to what the app keeps. Nothing about the person: no account, no
   playlist, no log of who asked.

   GET /                         -> "APL TV data: ready"
   GET /v1/espn?q=a,b,...        Sports: up to 16 ESPN scoreboards at once, each "sport/league/dates" (dates: a day
                                 20261202, or a month 202612). Each one cut to the fields js/sports.js reads (an
                                 eighth to a twentieth of ESPN's answer), in the same shape. -> { r: { key: board|null } }
   GET /v1/espn-get?u=<ESPN address>
                                 (2.0.1) The Sports tab's other ESPN asks, for a screen ESPN refuses ("Access Denied",
                                 its address blocked, #92): a league's days, its teams, a team's matches, a match's
                                 page, the team search. Only those addresses; ESPN's answer as it is, kept 5 minutes.
   GET /v1/info                  -> { tmdb: true } when this server has its own TMDB key (the secret TMDB_KEY, set in
                                 Cloudflare: the Worker › Settings › Variables and Secrets): then no screen needs one
   GET /v1/title?kind=movie|tv&id=<tmdb id>&locale=fr-FR&lang=fr  (header X-TMDB-Key: the screen's own key, if it has one)
                                 A title's page: TMDB's details with cast, crew, logos, videos, keywords, and its IMDb
                                 rating (Cinemeta), made into the small object js/meta.js keeps (2 to 4 KB, where the
                                 screen downloaded 100 to 400 KB). With the server's key, or the screen's (used for that
                                 request and kept nowhere).
   GET /v1/season?id=&n=&locale=  (header X-TMDB-Key, as above)
                                 A season's episodes: names, plots, pictures, ratings (TMDB's answer without its crews
                                 and guest stars).
   GET /v1/tmdb/<path>?<query>   TMDB itself, with the server's key, for the screens without one: only the paths
                                 js/meta.js asks (search, discover, trending, genres, a title's videos, ratings and
                                 similar titles, people, collections, providers), given back as TMDB wrote them.
   POST /v1/lists {lists: [{path, qs, pages, adult}]}
                                 (2.0.3) Home's TMDB lists (trending, best rated, genres) in one request, as rows of
                                 [id, title, original title, year, rating, votes]; a list that does not fit this
                                 request's share of TMDB pages comes back null (the screen reads it itself).
   POST /v1/guide {cc, names}    The public TV guide of a country (iptv-epg.org, then epg.pw), for the channels a
                                 screen lacks: -> { at, chans: { name: programmes } }, exactly what the screens' helper
                                 gave after reading the whole file itself (tens of MB). 404 when the country is not here
                                 or its guide is more than 14 hours old: the screen reads the file itself, as before.
   PUT /v1/guides/<cc>/<v>/<n|index>
                                 Only from tools/guides/compile.mjs in GitHub Actions (repository Knikt/apl-tv-guides,
                                 every 6 hours): GitHub's signature of the run is checked (OpenID Connect), no password
                                 nor key anywhere. The shards of text first, the index last; the old ones are let go.
                                 Kept in the D1 database bound as GUIDES.

   HTTPS only (a request in clear is refused before it is read; HSTS). A screen's own key travels in a header, never
   in an address (addresses end in logs). TMDB through the server: 240 requests a minute at most from one address
   (counted in memory only, nothing written), so the server's key cannot be drained.

   Kept here, in the memory of the server's copy that answered (it lives a while between requests): a scoreboard 20 s
   when a match is on or near, 5 minutes with matches, 20 without; a title or a season a day. Cloudflare's free plan:
   100,000 requests a day, 10 ms of computing per request: a scoreboard is read in a fraction of a millisecond.
   ============================================================ */

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, X-TMDB-Key", "Access-Control-Max-Age": "86400", "Strict-Transport-Security": "max-age=31536000; includeSubDomains" };
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/";
const TMDB = "https://api.themoviedb.org/3", IMG = "https://image.tmdb.org/t/p/";
const CINEMETA = "https://v3-cinemeta.strem.io/meta/";
const MAX_KEYS = 16;
// (2.0.1) /v1/espn-get: the addresses js/sports.js asks ESPN itself, and nothing else
const ESPN_GET_RE = /^https:\/\/site\.api\.espn\.com\/apis\/site\/v2\/sports\/[a-z-]{2,24}\/[a-z0-9._-]{1,40}\/(scoreboard|teams|teams\/[0-9]{1,10}\/schedule|summary)(\?(dates=\d{6,8}(&limit=\d{1,3})?|event=\d{1,12}|fixture=true))?$/;
const ESPN_FIND_RE = /^https:\/\/site\.web\.api\.espn\.com\/apis\/common\/v3\/search\?limit=\d{1,2}&type=team&query=[^&#\s]{1,80}$/;

function json(o, status, maxAge) {
    return new Response(JSON.stringify(o), { status: status || 200, headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": maxAge ? "public, max-age=" + maxAge : "no-store" }, CORS) });
}
function err(code, status) { return json({ error: code }, status || 400); }

/* ---------- a small memory, shared by the requests this copy of the server answers ---------- */
const memo = new Map(), MEMO_MAX = 3000;
function remember(k, v, ms) {
    if (memo.size >= MEMO_MAX) { const old = memo.keys().next().value; memo.delete(old); }
    memo.set(k, { v, until: Date.now() + ms });
}
function recall(k) {
    const e = memo.get(k);
    if (!e) return undefined;
    if (Date.now() > e.until) { memo.delete(k); return undefined; }
    memo.delete(k); memo.set(k, e);                       // the most recent last: the oldest go first
    return e.v;
}
const flying = new Map();
function once(k, make) {
    if (flying.has(k)) return flying.get(k);
    const p = make().finally(() => flying.delete(k));
    flying.set(k, p);
    return p;
}
async function getJSON(url, ms) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms || 12000);
    try {
        const r = await fetch(url, { signal: ctl.signal, headers: { "Accept": "application/json", "User-Agent": "APL-TV-data/1.0" } });
        if (!r.ok) throw Object.assign(new Error("HTTP " + r.status), { status: r.status });
        return await r.json();
    } finally { clearTimeout(t); }
}

/* ---------- Sports: ESPN's scoreboards, trimmed (the same fields js/sports.js readEvent, team, leagueOf read) ---------- */
function slimTeam(t) {
    if (!t) return t;
    const o = { id: t.id, displayName: t.displayName, name: t.name, shortDisplayName: t.shortDisplayName, location: t.location, color: t.color, alternateColor: t.alternateColor };
    if (t.logo) o.logo = t.logo; else if (t.logos && t.logos[0]) o.logos = [{ href: t.logos[0].href }];
    return o;
}
function slimStatus(s) { return s && { displayClock: s.displayClock, period: s.period, type: s.type && { state: s.type.state, name: s.type.name } }; }
function slimBoard(j) {
    const out = { events: [] };
    const l0 = j && j.leagues && j.leagues[0];
    if (l0 && l0.logos) out.leagues = [{ logos: l0.logos.map((x) => ({ href: x.href, rel: x.rel })) }];
    out.events = ((j && j.events) || []).map((e) => {
        const c = (e.competitions && e.competitions[0]) || {};
        const ev = { id: e.id, date: e.date, status: slimStatus(e.status) };
        const href = e.links && e.links[0] && e.links[0].href;
        if (href && /\/league\/\d+/.test(href)) ev.links = [{ href }];
        if (e.season && e.season.slug) ev.season = { slug: e.season.slug };
        const comp = {
            competitors: (c.competitors || []).map((x) => ({ homeAway: x.homeAway, score: x.score, winner: x.winner, team: slimTeam(x.team) })),
            broadcasts: (c.broadcasts || []).map((b) => ({ names: b.names }))
        };
        if (c.venue) comp.venue = { fullName: c.venue.fullName, address: c.venue.address && { city: c.venue.address.city } };
        if (c.notes && c.notes[0]) comp.notes = [{ headline: c.notes[0].headline }];
        if (!e.status && c.status) comp.status = slimStatus(c.status);
        ev.competitions = [comp];
        return ev;
    });
    return out;
}
// how long a board is kept: 20 s around a match in play, 5 minutes with matches, 20 without
function boardMs(b, month) {
    const now = Date.now();
    for (const e of b.events) {
        const st = (e.status && e.status.type && e.status.type.state) || "", t = Date.parse(e.date) || 0;
        if (st === "in" || (st === "pre" && t - now < 20 * 60000 && now - t < 3 * 3600000)) return 20000;
    }
    return month ? 10 * 60000 : b.events.length ? 5 * 60000 : 20 * 60000;
}
const KEY_RE = /^(soccer|rugby|basketball|football|hockey|baseball|tennis|golf|mma|racing|cricket|volleyball|lacrosse|australian-football)\/([a-z0-9._-]{1,40})\/(\d{8}|\d{6})$/;
function board(key) {
    const m = KEY_RE.exec(key);
    if (!m) return Promise.resolve(null);
    const hit = recall("espn:" + key);
    if (hit !== undefined) return Promise.resolve(hit);
    return once("espn:" + key, async () => {
        const month = m[3].length === 6;
        let j;
        try { j = await getJSON(ESPN + m[1] + "/" + m[2] + "/scoreboard?dates=" + m[3] + (month ? "&limit=500" : ""), month ? 9000 : 6000); }   // a slow one: the screen asks ESPN itself
        catch (e) { if (e.status >= 400 && e.status < 500) remember("espn:" + key, null, 10 * 60000); throw e; }   // a league ESPN doesn't know: not asked again for 10 minutes
        const b = slimBoard(j);
        remember("espn:" + key, b, boardMs(b, month));
        return b;
    });
}

/* ---------- a title's page: TMDB's details, its logo, trailer, people, and IMDb's rating, as js/meta.js keeps them ---------- */
function img(p, size) { return p ? IMG + (size || "w780") + p : ""; }
function pickLogo(images, lang) {
    const logos = (images && images.logos) || [], pref = [lang, "en", null];
    for (const p of pref) for (const l of logos) if (l.iso_639_1 === p && !/\.svg$/i.test(l.file_path)) return img(l.file_path, "w500");
    return "";
}
async function imdbRating(kind, imdbId) {
    if (!imdbId) return 0;
    const hit = recall("imdb:" + imdbId);
    if (hit !== undefined) return hit;
    try {
        const j = await getJSON(CINEMETA + (kind === "tv" ? "series" : "movie") + "/" + imdbId + ".json", 10000);
        const n = parseFloat(j && j.meta && j.meta.imdbRating), v = n > 0 ? n : 0;
        remember("imdb:" + imdbId, v, 24 * 3600000);
        return v;
    } catch (e) { return 0; }
}
async function title(kind, id, locale, lang, key) {
    const mk = "title:" + kind + ":" + id + ":" + locale + ":" + lang, hit = recall(mk);
    if (hit !== undefined) return hit;
    return once(mk, async () => {
        const q = "api_key=" + encodeURIComponent(key) + "&language=" + locale + "&append_to_response=credits,external_ids,images,videos,keywords&include_image_language=" + lang + ",en,null&include_video_language=" + lang + ",en,null";
        const d = await getJSON(TMDB + "/" + kind + "/" + id + "?" + q, 12000);
        if (!d.overview && lang !== "en") {
            try { const en = await getJSON(TMDB + "/" + kind + "/" + id + "?api_key=" + encodeURIComponent(key) + "&language=en-US", 10000); d.overview = en.overview; d.tagline = d.tagline || en.tagline; } catch (e) {}
        }
        const imdbId = d.imdb_id || (d.external_ids && d.external_ids.imdb_id) || "";
        const crew = (d.credits && d.credits.crew) || [];
        let directors = crew.filter((c) => c.job === "Director").slice(0, 2);
        if (!directors.length && d.created_by) directors = d.created_by.slice(0, 2);
        const vids = ((d.videos && d.videos.results) || []).filter((v) => v.site === "YouTube");
        const pick = (l, type) => vids.filter((v) => v.type === type && (!l || v.iso_639_1 === l)).sort((a, b) => (b.official ? 1 : 0) - (a.official ? 1 : 0))[0];
        const trailer = pick(lang, "Trailer") || pick(lang, "Teaser") || pick("en", "Trailer") || pick("", "Trailer") || pick("", "Teaser");
        const out = {
            tmdbId: d.id, kind, title: d.title || d.name || "", original: d.original_title || d.original_name || "",
            overview: d.overview || "", tagline: d.tagline || "",
            year: parseInt(String(d.release_date || d.first_air_date || "").slice(0, 4), 10) || 0,
            runtime: d.runtime || (d.episode_run_time && d.episode_run_time[0]) || 0,
            genres: (d.genres || []).map((g) => g.name).slice(0, 3),
            backdrop: img(d.backdrop_path, "w1280"), poster: img(d.poster_path, "w500"), logo: pickLogo(d.images, lang),
            imdbId, imdb: await imdbRating(kind, imdbId), tmdb: d.vote_count > 20 ? Math.round(d.vote_average * 10) / 10 : 0,
            cast: ((d.credits && d.credits.cast) || []).slice(0, 20).map((c) => ({ id: c.id, name: c.name, role: c.character || "", photo: img(c.profile_path, "w185") })),
            director: directors.map((c) => c.name), seasons: d.number_of_seasons || 0, trailer: trailer ? trailer.key : "",
            collection: d.belongs_to_collection ? { id: d.belongs_to_collection.id, name: d.belongs_to_collection.name || "" } : null,
            genreIds: (d.genres || []).map((g) => g.id), lang: d.original_language || "",
            kw: ((d.keywords && (d.keywords.keywords || d.keywords.results)) || []).map((k) => k.id),
            companies: (d.production_companies || []).slice(0, 3).map((c) => c.id),
            directors: directors.map((c) => ({ id: c.id, name: c.name })),
            cert: ""
        };
        remember(mk, out, 24 * 3600000);
        return out;
    });
}
async function season(id, n, locale, key) {
    const mk = "season:" + id + ":" + n + ":" + locale, hit = recall(mk);
    if (hit !== undefined) return hit;
    return once(mk, async () => {
        const s = await getJSON(TMDB + "/tv/" + id + "/season/" + n + "?api_key=" + encodeURIComponent(key) + "&language=" + locale, 12000);
        const eps = {};
        (s.episodes || []).forEach((e) => { eps[e.episode_number] = { name: e.name, overview: e.overview, still: img(e.still_path, "w500"), runtime: e.runtime || 0,
            vote: e.vote_count ? Math.round(e.vote_average * 10) / 10 : 0, votes: e.vote_count || 0, air: e.air_date || "" }; });
        const out = { eps };
        remember(mk, out, 24 * 3600000);
        return out;
    });
}

/* ---------- the public TV guides (tools/guides/compile.mjs, GitHub Actions) ----------
   D1 (bound as GUIDES): guide_index (a country: its version, when, and its index of 21-sign records sorted by the hash
   of a name) and guide_shard (the programmes as text, cut by D1 itself: only what a screen asked for comes out). */
const GH_ISS = "https://token.actions.githubusercontent.com", GH_REPO = "Knikt/apl-tv-guides", GH_AUD = "apl-tv-data";
const STALE_MS = 14 * 3600000, CC_RE = /^[a-z]{2}$/;
let ghKeys = null, ghKeysAt = 0;
const ghImported = new Map();
function b64uBytes(s) { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; const b = atob(s), a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; }
async function githubKey(kid) {
    if (ghImported.has(kid)) return ghImported.get(kid);
    for (let tries = 0; tries < 2; tries++) {
        if (!ghKeys || tries || Date.now() - ghKeysAt > 3600000) { ghKeys = (await getJSON(GH_ISS + "/.well-known/jwks", 10000)).keys || []; ghKeysAt = Date.now(); }
        const k = ghKeys.find((x) => x.kid === kid && x.kty === "RSA");
        if (k) {
            const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: k.n, e: k.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
            ghImported.set(kid, key);
            return key;
        }
    }
    return null;
}
/* A request from the guides' workflow: GitHub's own signature (OpenID Connect) of a run of Knikt/apl-tv-guides on main */
async function fromGuidesWorkflow(req) {
    const m = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(req.headers.get("Authorization") || "");
    if (!m) return false;
    const td = new TextDecoder(), head = JSON.parse(td.decode(b64uBytes(m[1]))), c = JSON.parse(td.decode(b64uBytes(m[2])));
    if (head.alg !== "RS256" || !head.kid) return false;
    const key = await githubKey(head.kid);
    if (!key || !(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64uBytes(m[3]), new TextEncoder().encode(m[1] + "." + m[2])))) return false;
    const now = Date.now() / 1000;
    return c.iss === GH_ISS && c.aud === GH_AUD && c.repository === GH_REPO && c.ref === "refs/heads/main" && c.exp > now && (!c.nbf || c.nbf <= now + 60);
}
let guidesReady = null;
function guidesTables(db) {
    return guidesReady || (guidesReady = db.batch([
        db.prepare("CREATE TABLE IF NOT EXISTS guide_index (cc TEXT PRIMARY KEY, v INTEGER NOT NULL, at INTEGER NOT NULL, head TEXT NOT NULL, idx TEXT NOT NULL)"),
        db.prepare("CREATE TABLE IF NOT EXISTS guide_shard (cc TEXT NOT NULL, v INTEGER NOT NULL, n INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (cc, v, n))")
    ]).catch((e) => { guidesReady = null; throw e; }));
}
async function putGuide(req, env, cc, v, part, url) {
    if (!env.GUIDES) return err("no_database", 503);
    if (!(await fromGuidesWorkflow(req))) return err("not_allowed", 403);
    if (!CC_RE.test(cc) || !/^\d{13}$/.test(v)) return err("fields");
    const db = env.GUIDES, text = await req.text();
    await guidesTables(db);
    if (part !== "index") {
        const n = parseInt(part, 10);
        if (!(n >= 0 && n < 1296) || text.length > 1000000) return err("fields");
        if (n === 0 && url.searchParams.get("drop") === "1")           // a big country: its old guide let go first
            await db.batch([db.prepare("DELETE FROM guide_index WHERE cc = ?").bind(cc), db.prepare("DELETE FROM guide_shard WHERE cc = ? AND v != ?").bind(cc, +v)]);
        await db.prepare("INSERT OR REPLACE INTO guide_shard (cc, v, n, data) VALUES (?, ?, ?, ?)").bind(cc, +v, n, text).run();
        return json({ ok: true, cc, v: +v, n });
    }
    const nl = text.indexOf("\n"), head = JSON.parse(text.slice(0, nl)), idx = text.slice(nl + 1);
    if (!(head.shards > 0) || idx.length % 21 || idx.length > 1900000) return err("fields");
    const have = await db.prepare("SELECT COUNT(*) AS n FROM guide_shard WHERE cc = ? AND v = ?").bind(cc, +v).first();
    if (!have || have.n !== head.shards) return err("shards_missing", 409);
    await db.batch([
        db.prepare("INSERT OR REPLACE INTO guide_index (cc, v, at, head, idx) VALUES (?, ?, ?, ?, ?)").bind(cc, +v, +head.at || Date.now(), JSON.stringify(head), idx),
        db.prepare("DELETE FROM guide_shard WHERE cc = ? AND v != ?").bind(cc, +v)
    ]);
    memo.delete("gidx:" + cc);
    return json({ ok: true, cc, v: +v, shards: head.shards, names: idx.length / 21 });
}
// a name's hash: the same as tools/guides/compile.mjs (cyrb53, public domain, by bryc)
function cyrb53(str) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0, ch; i < str.length; i++) { ch = str.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507); h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507); h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}
async function guideIndex(db, cc) {
    const hit = recall("gidx:" + cc);
    if (hit !== undefined) return hit;
    const row = await db.prepare("SELECT v, at, head, idx FROM guide_index WHERE cc = ?").bind(cc).first();
    const g = row ? { v: row.v, at: row.at, head: JSON.parse(row.head), idx: row.idx } : null;
    remember("gidx:" + cc, g, 10 * 60000);
    return g;
}
async function getGuide(req, env) {
    if (!env.GUIDES) return err("no_database", 503);
    const t = await req.text();
    if (t.length > 1500000) return err("too_big", 413);
    let b;
    try { b = JSON.parse(t); } catch (e) { return err("bad_json"); }
    const cc = String(b.cc || "").toLowerCase(), names = Array.isArray(b.names) ? b.names.slice(0, 20000) : [];
    if (!CC_RE.test(cc) || !names.length) return err("fields");
    await guidesTables(env.GUIDES);
    const g = await guideIndex(env.GUIDES, cc);
    if (!g || Date.now() - g.at > STALE_MS) return err("no_guide", 404);
    // each name found by halves in the index; the same programmes asked once for all their names
    const idx = g.idx, n = idx.length / 21, want = new Map();
    for (const name of names) {
        if (typeof name !== "string" || !name || name.length > 120) continue;
        const h = cyrb53(name).toString(36).padStart(11, "0");
        let lo = 0, hi = n - 1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1, k = idx.substr(mid * 21, 11);
            if (k === h) { const r = idx.substr(mid * 21 + 11, 10); if (!want.has(r)) want.set(r, []); want.get(r).push(name); break; }
            if (k < h) lo = mid + 1; else hi = mid - 1;
        }
    }
    const parts = [];
    if (want.size) {
        // D1 cuts the pieces itself: one query, the places as a JSON list
        const places = [...want.keys()].map((r) => [parseInt(r.slice(0, 2), 36), parseInt(r.slice(2, 6), 36) + 1, parseInt(r.slice(6), 36), r]);
        const rows = await env.GUIDES.prepare(
            "SELECT json_extract(j.value, '$[3]') AS r, substr(s.data, json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]')) AS d " +
            "FROM json_each(?1) AS j JOIN guide_shard AS s ON s.cc = ?2 AND s.v = ?3 AND s.n = json_extract(j.value, '$[0]')").bind(JSON.stringify(places), cc, g.v).all();
        for (const row of rows.results || []) for (const name of want.get(row.r) || []) parts.push(JSON.stringify(name) + ":" + row.d);
    }
    return new Response('{"at":' + g.at + ',"asked":' + names.length + ',"found":' + parts.length + ',"chans":{' + parts.join(",") + "}}",
        { headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, CORS) });
}
async function listGuides(env) {
    if (!env.GUIDES) return err("no_database", 503);
    await guidesTables(env.GUIDES);
    const rows = await env.GUIDES.prepare("SELECT cc, at, head FROM guide_index ORDER BY cc").all();
    return json({ now: Date.now(), guides: (rows.results || []).map((r) => Object.assign({ cc: r.cc, at: r.at, hoursAgo: Math.round((Date.now() - r.at) / 360000) / 10 }, JSON.parse(r.head))) }, 200, 60);
}

/* ---------- TMDB for the screens without a key: the server's own (the secret TMDB_KEY) ----------
   Only what js/meta.js asks; the screen's query without any key of its own, sorted (the same question, one answer for
   all); TMDB's text given back as it is (nothing read here). Kept in a memory of its own, 24 MB at most: a list a
   day (trending an hour, the genres a week). */
const TMDB_PATH = /^\/(search\/(multi|movie|tv|person|collection)|discover\/(movie|tv)|trending\/(all|movie|tv|person)\/(day|week)|genre\/(movie|tv)\/list|(movie|tv)\/\d{1,9}(\/(videos|release_dates|content_ratings|recommendations|similar|external_ids|images|credits|keywords))?|tv\/\d{1,9}\/season\/\d{1,3}|person\/\d{1,9}|collection\/\d{1,9}|watch\/providers\/(movie|tv)|configuration)$/;
const tcache = new Map();
let tcacheSize = 0;
const TCACHE_MAX = 24 * 1048576;
function tRemember(k, v, ms) {
    if (v.text.length > 2 * 1048576) return;
    const old = tcache.get(k); if (old) { tcacheSize -= old.v.text.length; tcache.delete(k); }
    while (tcacheSize + v.text.length > TCACHE_MAX && tcache.size) { const [ok, ov] = tcache.entries().next().value; tcacheSize -= ov.v.text.length; tcache.delete(ok); }
    tcache.set(k, { v, until: Date.now() + ms }); tcacheSize += v.text.length;
}
function tRecall(k) {
    const e = tcache.get(k);
    if (!e) return undefined;
    if (Date.now() > e.until) { tcache.delete(k); tcacheSize -= e.v.text.length; return undefined; }
    tcache.delete(k); tcache.set(k, e);
    return e.v;
}
function tmdbMs(path) { return /^\/trending\//.test(path) ? 3600000 : /^\/(genre|configuration|watch)\//.test(path) ? 7 * 86400000 : 86400000; }
async function tmdbProxy(path, search, env) {
    if (!env.TMDB_KEY) return err("no_tmdb_key", 503);
    if (!TMDB_PATH.test(path)) return err("not_found", 404);
    const params = new URLSearchParams(search);
    params.delete("api_key");
    const qs = [...params.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("&");
    if (qs.length > 1500) return err("fields");
    const mk = path + "?" + qs;
    let got = tRecall(mk);
    if (!got) {
        got = await once("tmdb:" + mk, async () => {
            const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 12000);
            try {
                const r = await fetch(TMDB + path + "?api_key=" + encodeURIComponent(env.TMDB_KEY) + (qs ? "&" + qs : ""), { signal: ctl.signal, headers: { "Accept": "application/json" } });
                const v = { status: r.status, text: await r.text() };
                if (r.ok) tRemember(mk, v, tmdbMs(path));
                return v;
            } finally { clearTimeout(t); }
        }).catch(() => ({ status: 504, text: JSON.stringify({ error: "tmdb" }) }));
    }
    // TMDB refusing the server's key is the server's problem, never the screen's key: 502
    const status = got.status === 401 ? 502 : got.status;
    return new Response(got.text, { status, headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": status === 200 ? "public, max-age=3600" : "no-store" }, CORS) });
}

/* ---------- (2.0.3) Home's lists of titles, all in one request ----------
   POST /v1/lists { lists: [{ path, qs, pages, adult }] }: TMDB's trending, best rated and genre lists, the pages read
   here and made into rows [id, title, original title or null when the same, year, rating, votes], each title once per
   list. A screen asked each page itself (about a hundred requests a screen and a day); now one. Each page made into rows
   is kept here (an hour for trending, a day for the others) and shared by every screen. At most LIST_BUDGET pages
   read from TMDB per request (the free plan's limits): a list that does not fit comes back null, and the screen
   reads that one itself, page by page, as before. */
const LIST_PATH = /^\/(trending\/(movie|tv)\/(day|week)|discover\/(movie|tv))$/, LIST_BUDGET = 40;
const lcache = new Map(), LCACHE_MAX = 6000;
function lRemember(k, v, ms) {
    if (lcache.size >= LCACHE_MAX) lcache.delete(lcache.keys().next().value);
    lcache.set(k, { v, until: Date.now() + ms });
}
function lRecall(k) {
    const e = lcache.get(k);
    if (!e) return undefined;
    if (Date.now() > e.until) { lcache.delete(k); return undefined; }
    return e.v;
}
function sortedQs(qs) {
    const params = new URLSearchParams(qs || "");
    params.delete("api_key"); params.delete("page");
    return [...params.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("&");
}
async function listPage(path, qs, page, env) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 12000);
    try {
        const r = await fetch(TMDB + path + "?api_key=" + encodeURIComponent(env.TMDB_KEY) + (qs ? "&" + qs : "") + "&page=" + page, { signal: ctl.signal, headers: { "Accept": "application/json" } });
        if (!r.ok) return null;
        const j = await r.json();
        return (j && j.results || []).map((x) => {
            const t1 = x.title || x.name || "", o = x.original_title || x.original_name || "";
            return [x.id, t1, o && o !== t1 ? o : null, parseInt(String(x.release_date || x.first_air_date || "").slice(0, 4), 10) || 0, x.vote_average || 0, x.vote_count || 0, x.adult ? 1 : 0];
        });
    } catch (e) { return null; }
    finally { clearTimeout(t); }
}
async function getLists(req, env) {
    if (!env.TMDB_KEY) return err("no_tmdb_key", 503);
    const t = await req.text();
    if (t.length > 40000) return err("too_big", 413);
    let b;
    try { b = JSON.parse(t); } catch (e) { return err("bad_json"); }
    const asks = Array.isArray(b && b.lists) ? b.lists.slice(0, 40) : [];
    if (!asks.length) return err("fields");
    // which pages each list lacks here; the lists that fit in the budget, in the order asked
    let budget = LIST_BUDGET;
    const plan = asks.map((a) => {
        const path = String(a && a.path || ""), pages = Math.max(1, Math.min(15, parseInt(a && a.pages, 10) || 1)), qs = sortedQs(String(a && a.qs || "").slice(0, 1500));
        if (!LIST_PATH.test(path)) return null;
        const keys = [], miss = [];
        for (let p = 1; p <= pages; p++) { const k = path + "?" + qs + "&page=" + p; keys.push(k); if (lRecall(k) === undefined) miss.push(p); }
        if (miss.length > budget) return null;
        budget -= miss.length;
        return { path, qs, keys, miss, adult: !!(a && a.adult) };
    });
    await Promise.all(plan.filter(Boolean).flatMap((x) => x.miss.map((p) => once("list:" + x.keys[p - 1], () => listPage(x.path, x.qs, p, env)).then((rows) => {
        if (rows) lRemember(x.keys[p - 1], rows, /^\/trending\//.test(x.path) ? 3600000 : 86400000);
    }))));
    const lists = plan.map((x) => {
        if (!x) return null;
        const out = [], seen = new Set();
        for (const k of x.keys) {
            const rows = lRecall(k);
            if (rows === undefined) return null;                // TMDB did not give that page: the screen reads the list itself
            for (const r of rows) { if (seen.has(r[0]) || (r[6] && !x.adult)) continue; seen.add(r[0]); out.push(r.slice(0, 6)); }
        }
        return out;
    });
    return new Response(JSON.stringify({ at: Date.now(), lists }), { headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, CORS) });
}

/* 240 requests a minute from one address at most, for TMDB (a screen asks a few dozen when a page opens); counted in
   the memory of this copy of the server only, the address never written anywhere */
const rate = new Map();
function tooFast(req) {
    const ip = req.headers.get("CF-Connecting-IP") || "local", now = Date.now();
    let e = rate.get(ip);
    if (!e || now - e.t > 60000) { e = { t: now, n: 0 }; rate.set(ip, e); }
    if (rate.size > 5000) rate.clear();
    return ++e.n > 240;
}

/* ---------- the requests ---------- */
const LOCALE_RE = /^[a-z]{2}(-[A-Z]{2})?$/, KEY_TMDB_RE = /^[A-Za-z0-9._-]{16,400}$/;
async function route(req, env) {
    const url = new URL(req.url), p = url.pathname.replace(/\/+$/, "") || "/", q = url.searchParams;
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (p === "/v1/guide" && req.method === "POST") return getGuide(req, env);
    if (p === "/v1/lists" && req.method === "POST") { if (tooFast(req)) return err("too_many", 429); return getLists(req, env); }
    const gm = /^\/v1\/guides\/([a-z]{2})\/(\d{13})\/(index|\d{1,4})$/.exec(p);
    if (gm && req.method === "PUT") return putGuide(req, env, gm[1], gm[2], gm[3], url);
    if (req.method !== "GET") return err("method", 405);
    if (p === "/") return new Response("APL TV data: ready", { headers: Object.assign({ "Content-Type": "text/plain" }, CORS) });
    if (p === "/v1/guides") return listGuides(env);

    if (p === "/v1/espn") {
        const keys = String(q.get("q") || "").split(",").filter(Boolean).slice(0, MAX_KEYS);
        if (!keys.length) return err("q");
        const r = {}, fail = {};
        await Promise.all(keys.map((k) => board(k).then((b) => { r[k] = b; }, (e) => { r[k] = null; fail[k] = String(e && (e.message || e.name) || e).slice(0, 60); })));
        let hot = false;
        keys.forEach((k) => { const e = memo.get("espn:" + k); if (e && e.until - Date.now() <= 20000) hot = true; });
        return json({ r, fail, at: Date.now() }, 200, hot ? 10 : 60);
    }
    if (p === "/v1/espn-get") {
        const u = String(q.get("u") || "");
        if (!ESPN_GET_RE.test(u) && !ESPN_FIND_RE.test(u)) return err("u");
        const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 12000);
        try {
            const r = await fetch(u, { signal: ctl.signal, headers: { "Accept": "application/json", "User-Agent": "APL-TV-data/1.0" }, cf: { cacheTtl: 300, cacheEverything: true } });
            if (!r.ok) return err("espn", r.status === 404 ? 404 : 502);
            return new Response(r.body, { status: 200, headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=60" }, CORS) });
        } catch (e) { return err("espn", 504); }
        finally { clearTimeout(t); }
    }
    if (p === "/v1/info") return json({ tmdb: !!env.TMDB_KEY }, 200, 300);
    if ((p === "/v1/title" || p === "/v1/season" || p.indexOf("/v1/tmdb/") === 0) && tooFast(req)) return err("too_many", 429);
    if (p === "/v1/title") {
        const kind = q.get("kind"), id = q.get("id") || "", locale = q.get("locale") || "en-US", lang = q.get("lang") || "en", key = req.headers.get("X-TMDB-Key") || env.TMDB_KEY || "";
        if (!key) return err("no_tmdb_key", 503);
        if ((kind !== "movie" && kind !== "tv") || !/^\d{1,9}$/.test(id) || !LOCALE_RE.test(locale) || !/^[a-z]{2}$/.test(lang) || !KEY_TMDB_RE.test(key)) return err("fields");
        try { return json(await title(kind, id, locale, lang, key), 200, 3600); }
        catch (e) { return err(e.status === 401 ? "tmdb_key" : e.status === 404 ? "not_found" : "tmdb", e.status === 401 || e.status === 404 ? e.status : 502); }
    }
    if (p === "/v1/season") {
        const id = q.get("id") || "", n = q.get("n") || "", locale = q.get("locale") || "en-US", key = req.headers.get("X-TMDB-Key") || env.TMDB_KEY || "";
        if (!key) return err("no_tmdb_key", 503);
        if (!/^\d{1,9}$/.test(id) || !/^\d{1,3}$/.test(n) || !LOCALE_RE.test(locale) || !KEY_TMDB_RE.test(key)) return err("fields");
        try { return json(await season(id, n, locale, key), 200, 3600); }
        catch (e) { return err(e.status === 401 ? "tmdb_key" : e.status === 404 ? "not_found" : "tmdb", e.status === 401 || e.status === 404 ? e.status : 502); }
    }
    if (p.indexOf("/v1/tmdb/") === 0) return tmdbProxy(p.slice(8), url.search, env);
    return err("not_found", 404);
}

export default {
    async fetch(req, env) {
        // HTTPS only: in clear, nothing is read
        const u0 = new URL(req.url);
        if (u0.protocol === "http:" && !/^(localhost|127\.0\.0\.1|\d+\.\d+\.\d+\.\d+)(:\d+)?$/.test(u0.host)) {
            if (req.method === "GET" && u0.pathname === "/") return Response.redirect("https://" + u0.host + "/", 301);
            return err("https_only", 400);
        }
        try { return await route(req, env || {}); }
        catch (e) { return err("server", 500); }
    }
};
