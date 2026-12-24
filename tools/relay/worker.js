/* APL TV on the web: the relay for playlists and provider answers (Cloudflare Workers).

   In a browser, a page may only read another site's answer when that site allows it (CORS). Most IPTV providers do
   not, so the web version of APL TV (http://web.aplsuite.com) asks its playlists, Xtream and portal answers and TV
   guides through here. Text only: the video NEVER passes through this relay. A request that turns out to be a stream
   (a video file, an HLS list of segments, MPEG-TS, MP4, Matroska) is cut and refused, so the relay can not be used to
   watch anything, and the provider's video always goes from the provider straight to the person's browser.

   (2.5.9) The Samsung TV App Store's package of APL TV too: it has no helper service (Samsung keeps them for its
   partners), so it needs the same answers. Its pages are files on the TV: their Origin is "file://", or "null", which
   any page shown in a sandboxed frame has too. "null" is let in only when the request says who it is ("app" in its
   body). That is a mark, not a lock: a page or a program that copies it can use the relay, as a program that writes a
   web version's Origin already could. What it can do with it stays the same: read text, never a video, never an address
   of a private network, a limited number of times a minute. A TV guide in .xml.gz goes through as it is (its first
   lines are unpacked here to see that it is one); any other packed file is refused.

   Nothing is kept: no log of the addresses, the logins in them or the answers.

   Settings (wrangler.jsonc): ORIGINS, the pages allowed to use it (the web version, and local tries).
   Binding (optional but advised): LIMIT, a rate limit per address (IP). */

const MAX_BYTES = 200 * 1024 * 1024;     // a very big M3U or a TV guide is tens of MB (when its Content-Length says it)
const FIRST = 64 * 1024;                 // the beginning read to tell a stream from a list
const HEADERS_OK = ["user-agent", "x-user-agent", "cookie", "authorization", "referer", "accept", "content-type", "accept-language"];
const STREAM_PATH = /\.(m3u8|ts|m4s|mp4|m4v|mkv|avi|mov|webm|flv|mpd|aac|mp3|ac3|eac3|m4a|ogg|wav)(\?|$)/i;
const STREAM_TYPE = /^(video\/|audio\/(?!(x-)?mpegurl)|application\/(vnd\.apple\.mpegurl|dash\+xml|x-mpegurl-hls))/i;

export default {
    async fetch(req, env, ctx) {
        const url = new URL(req.url);
        const origin = req.headers.get("Origin") || "";
        let allowed = allowedOrigin(origin, env);
        if (req.method === "OPTIONS") return cors(new Response(null, { status: 204 }), allowed);
        if (url.pathname === "/") return cors(text("APL TV relay: ready", 200), allowed);
        if (url.pathname !== "/v1/fetch") return cors(text("not found", 404), allowed);
        // (2.5.9) a page without an address of its own ("null"): its request says it is Samsung's package, or is refused
        let q = null, nullPage = false;
        if (!allowed && origin === "null" && req.method === "POST" && Number(req.headers.get("Content-Length") || 0) < 200 * 1024) {
            try { q = await req.json(); } catch (e) { q = null; }
            nullPage = !!q && q.app === "samsung-store";
            if (nullPage) allowed = "null";
        }
        if (!allowed) return text("this page may not use the relay", 403);

        if (env.LIMIT) {
            const ip = req.headers.get("CF-Connecting-IP") || "?";
            const { success } = await env.LIMIT.limit({ key: ip });
            if (!success) return cors(text("too many requests, a little later", 429), allowed);
        }

        // what to ask: GET /v1/fetch?u=<address>, or POST with {url, method, headers, body} (portals need their headers)
        let target, method = "GET", headers = {}, body;
        if (req.method === "GET") target = url.searchParams.get("u");
        else if (req.method === "POST") {
            if (!nullPage) try { q = await req.json(); } catch (e) { return cors(text("not a request", 400), allowed); }
            target = q && q.url;
            method = q && /^(GET|POST)$/i.test(q.method || "") ? q.method.toUpperCase() : "GET";
            if (q && q.headers && typeof q.headers === "object") {
                for (const k of Object.keys(q.headers)) if (HEADERS_OK.includes(k.toLowerCase())) headers[k] = String(q.headers[k]).slice(0, 2048);
            }
            if (method === "POST" && typeof q.body === "string") body = q.body.slice(0, 64 * 1024);
        } else return cors(text("not allowed", 405), allowed);

        let t;
        try { t = new URL(target); } catch (e) { return cors(text("not an address", 400), allowed); }
        if (!/^https?:$/.test(t.protocol) || (privateHost(t.hostname) && env.LOCAL !== "1")) return cors(text("not an address", 400), allowed);   // (a try on this PC: its own test servers)
        if (STREAM_PATH.test(t.pathname)) return cors(text("video does not go through the relay", 403), allowed);

        let res;
        try {
            res = await fetch(t.toString(), { method, headers, body, redirect: "follow", cf: { cacheTtl: 0 } });
        } catch (e) {
            return cors(text("the provider did not answer", 502), allowed);
        }
        const type = res.headers.get("Content-Type") || "";
        const size = Number(res.headers.get("Content-Length") || 0);
        if (STREAM_TYPE.test(type) || STREAM_PATH.test(new URL(res.url || t).pathname)) { cancel(res); return cors(text("video does not go through the relay", 403), allowed); }
        if (size > MAX_BYTES) { cancel(res); return cors(text("too big", 413), allowed); }

        const out = new Headers();
        out.set("Content-Type", type || "text/plain; charset=utf-8");
        out.set("Cache-Control", "no-store");
        out.set("X-Relay-Status", String(res.status));
        if (!res.body) return cors(new Response(null, { status: res.status, headers: out }), allowed);

        /* The beginning read first: a stream, or anything that is not text, is refused there with its own answer (not
           cut in the middle of a 200). The rest then goes straight through, without being read by this code: a list of
           tens of MB costs the relay almost no work. */
        const reader = res.body.getReader(), parts = [];
        let have = 0, done = false;
        while (have < FIRST && !done) {
            const r = await reader.read();
            if (r.done) done = true;
            else { parts.push(r.value); have += r.value.byteLength; }
        }
        const head = join(parts, Math.min(have, FIRST));
        const why = isGzip(head) && await isPackedGuide(head) ? "" : isStream(head) ? "video does not go through the relay" : !isText(head) ? "only text goes through the relay" : "";
        if (why) { try { await reader.cancel(); } catch (e) {} return cors(text(why, 403), allowed); }
        if (done) return cors(new Response(join(parts, have), { status: res.status, headers: out }), allowed);
        reader.releaseLock();
        const pipe = new IdentityTransformStream(), w = pipe.writable.getWriter();
        const rest = (async () => {
            for (const p of parts) await w.write(p);
            w.releaseLock();
            await res.body.pipeTo(pipe.writable);
        })().catch(() => {});
        if (ctx && ctx.waitUntil) ctx.waitUntil(rest);
        return cors(new Response(pipe.readable, { status: res.status, headers: out }), allowed);
    }
};

function join(parts, n) {
    const all = new Uint8Array(n);
    let at = 0;
    for (const p of parts) { if (at >= n) break; const c = p.subarray(0, n - at); all.set(c, at); at += c.byteLength; }
    return all;
}

/* Text: what a playlist, an API's JSON, an XML or a web page is (UTF-8, Latin-1...). Bytes of a file (an archive, a
   picture, a program) have control characters all over them. */
function isText(b) {
    const n = Math.min(b.byteLength, 8192);
    if (!n) return true;
    let bad = 0;
    for (let i = 0; i < n; i++) { const c = b[i]; if (c === 0 || (c < 32 && c !== 9 && c !== 10 && c !== 13 && c !== 12 && c !== 27)) bad++; }
    return bad <= n / 100;
}

function isGzip(b) { return b.byteLength > 18 && b[0] === 0x1f && b[1] === 0x8b; }
/* (2.5.9) A TV guide packed (.xml.gz): its beginning, unpacked, is XML of a guide. The file itself is passed as it came. */
async function isPackedGuide(b) {
    try {
        const z = new DecompressionStream("gzip"), w = z.writable.getWriter(), r = z.readable.getReader();
        w.write(b.slice(0, 32768)).catch(() => {});                       // cut there on purpose: only what comes out first is read
        let s = "";
        const d = new TextDecoder("utf-8", { fatal: false });
        while (s.length < 200) { const x = await r.read(); if (x.done) break; s += d.decode(x.value.subarray(0, 4096), { stream: true }); }
        r.cancel().catch(() => {}); w.abort().catch(() => {});
        return /^\uFEFF?\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE\s+tv\b|<tv\b)/i.test(s.slice(0, 4000));
    } catch (e) { return false; }
}

/* A stream, from its first bytes: MPEG-TS packets, an MP4/MOV box, Matroska/WebM, FLV, or an HLS list of segments. */
function isStream(b) {
    if (b.byteLength >= 377 && b[0] === 0x47 && b[188] === 0x47 && b[376] === 0x47) return true;   // MPEG-TS
    if (b.byteLength >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return true;   // ftyp (MP4)
    if (b.byteLength >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return true;    // Matroska
    if (b.byteLength >= 3 && b[0] === 0x46 && b[1] === 0x4c && b[2] === 0x56) return true;                     // FLV
    const s = new TextDecoder("utf-8", { fatal: false }).decode(b.subarray(0, 8192));
    if (/^﻿?\s*#EXTM3U/.test(s) && /#EXT-X-(TARGETDURATION|MEDIA-SEQUENCE|STREAM-INF|MAP|PART)/.test(s)) return true;   // HLS
    return false;
}

function allowedOrigin(origin, env) {
    if (!origin) return "";
    const list = String(env.ORIGINS || "http://web.aplsuite.com:8080,http://web.aplsuite.com,https://web.aplsuite.com").split(",").map(s => s.trim()).filter(Boolean);
    if (list.includes(origin)) return origin;
    if (origin === "file://") return origin;                              // (2.5.9) a package's own page: no website has it
    if (env.LOCAL === "1" && /^http:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+)(:\d+)?$/.test(origin)) return origin;
    return "";
}

function privateHost(h) {
    h = h.toLowerCase().replace(/^\[|\]$/g, "");
    if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
    if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.)/.test(h)) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
    if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return true;
    if (h === "::1" || /^f[cd]/.test(h) || /^fe80:/.test(h)) return true;
    return false;
}

function cancel(res) { try { res.body && res.body.cancel(); } catch (e) {} }

function text(s, status) { return new Response(s, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } }); }

function cors(res, origin) {
    if (!origin) return res;
    const h = new Headers(res.headers);
    h.set("Access-Control-Allow-Origin", origin);
    h.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    h.set("Access-Control-Allow-Headers", "Content-Type");
    h.set("Access-Control-Expose-Headers", "X-Relay-Status");
    h.set("Access-Control-Max-Age", "86400");
    h.append("Vary", "Origin");
    return new Response(res.body, { status: res.status, headers: h });
}
