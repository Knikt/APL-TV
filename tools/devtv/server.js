#!/usr/bin/env node
/* ============================================================
   tools/devtv/server.js: APL TV on your PC, as close to a Samsung (Tizen) TV as a browser gets.

     node tools/devtv/server.js [--port 8080] [--preview]

   Then open http://localhost:8080/ in Chrome. What it does:
   - serves app/ as it is (your working copy, nothing is built or copied);
   - gives the page a Tizen-like world: window.tizen and webapis.avplay (tizen-shim.js, AVPlay over an HTML <video>
     with the same state rules), so the app takes its Tizen paths (TV.TIZEN, AVPlay, helper service, remote keys).
     --preview leaves the shim out: the PC preview the app already has (HTML <video>, no helper);
   - runs the REAL helper service (app/service/service.js) on port 8765, as the TV does;
   - serves a test playlist (/test/playlist.m3u): 12 live channels that are really live (ffmpeg makes the picture
     and the clock in it), a few movies, and a matching TV guide (/test/epg.xml, always around "now");
   - turns off the automatic update from GitHub (it would replace your changes with the published version);
   - needs only Node 18+ and ffmpeg. Nothing outside tools/devtv/media/ is written.
   ============================================================ */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const cp = require("child_process");
const Module = require("module");

const ROOT = path.resolve(__dirname, "..", "..");
const APP = path.join(ROOT, "app");
const MEDIA = path.join(__dirname, "media");
const argv = process.argv.slice(2);
function opt(name, def) { const i = argv.indexOf("--" + name); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : def; }
const PORT = parseInt(opt("port", "8080"), 10);
const PREVIEW = argv.includes("--preview");

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
    ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".mp4": "video/mp4", ".xml": "application/xml; charset=utf-8",
    ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m3u": "audio/x-mpegurl; charset=utf-8", ".txt": "text/plain; charset=utf-8" };

/* ---------- the test channels and movies ---------- */
const GROUPS = [
    { name: "Test News", color: "1f4e9c", shows: ["Morning Report", "World Today", "Market Watch", "Weather Desk", "Late Edition"] },
    { name: "Test Sport", color: "1c7c3a", shows: ["Match of the Day", "Live Football", "Tennis Open", "Sport Update", "Formula Night"] },
    { name: "Test Kids", color: "a3472b", shows: ["Cartoon Hour", "Robot Friends", "Story Time", "Puzzle Island", "Animal Club"] },
    { name: "Test Movies", color: "6a2a8c", shows: ["Action Night", "Classic Cinema", "Comedy Club", "Thriller Hour", "Family Film"] }
];
const CHANNELS = [];
GROUPS.forEach(function (g, gi) {
    for (let k = 1; k <= 3; k++) {
        const n = gi * 3 + k;
        CHANNELS.push({ n: n, id: "test" + n, name: g.name + " " + k, group: g.name, color: g.color, shows: g.shows, tone: 220 + n * 30 });
    }
});
const MOVIES = [
    { id: "film1", name: "Test Film One (2020)" },
    { id: "film2", name: "Test Film Two (2021)" },
    { id: "film3", name: "Test Film Three (2022)" }
];

/* ---------- ffmpeg ---------- */
let ffmpegOk = null, drawtextOk = false;
function probeFfmpeg() {
    if (ffmpegOk !== null) return ffmpegOk;
    const r = cp.spawnSync("ffmpeg", ["-hide_banner", "-filters"], { encoding: "utf8" });
    ffmpegOk = !r.error && r.status === 0;
    drawtextOk = ffmpegOk && /\bdrawtext\b/.test(r.stdout || "");
    return ffmpegOk;
}
/* A live channel: a coloured picture with the channel's name and the clock, a tone, in real time, without end (fragmented MP4) */
function liveArgs(c) {
    const text = "drawtext=text='" + c.name + "  %{localtime\\:%H\\\\\\:%M\\\\\\:%S}':fontsize=30:fontcolor=white:x=(w-tw)/2:y=(h-th)/2:box=1:boxcolor=black@0.4:boxborderw=10";
    return ["-hide_banner", "-loglevel", "error", "-re",
        "-f", "lavfi", "-i", drawtextOk ? "color=c=0x" + c.color + ":s=640x360:r=25" : "testsrc2=s=640x360:r=25",
        "-f", "lavfi", "-i", "sine=frequency=" + c.tone + ":sample_rate=44100",
        ...(drawtextOk ? ["-vf", text] : []),
        "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-pix_fmt", "yuv420p", "-g", "25", "-b:v", "600k",
        "-c:a", "aac", "-b:a", "64k", "-ac", "2",
        "-f", "mp4", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "pipe:1"];
}
function serveLive(req, res, c) {
    if (!probeFfmpeg()) { res.writeHead(503, { "Content-Type": "text/plain" }); res.end("ffmpeg is not installed: live test channels need it"); return; }
    res.writeHead(200, { "Content-Type": "video/mp4", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" });
    const p = cp.spawn("ffmpeg", liveArgs(c), { stdio: ["ignore", "pipe", "inherit"] });
    p.stdout.pipe(res);
    const stop = function () { try { p.kill("SIGKILL"); } catch (e) {} };
    res.on("close", stop); req.on("close", stop);
}
/* A movie: 90 s, made once and kept in tools/devtv/media/ */
function movieFile(m, cb) {
    const f = path.join(MEDIA, m.id + ".mp4");
    if (fs.existsSync(f)) { cb(null, f); return; }
    if (!probeFfmpeg()) { cb(new Error("ffmpeg is not installed")); return; }
    fs.mkdirSync(MEDIA, { recursive: true });
    const tmp = f + ".part.mp4";
    const args = ["-hide_banner", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", "testsrc2=s=640x360:r=25:d=90", "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=44100:d=90",
        "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-b:v", "500k", "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", tmp];
    const p = cp.spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "inherit"] });
    p.on("close", function (code) { if (code === 0) { fs.renameSync(tmp, f); cb(null, f); } else cb(new Error("ffmpeg failed")); });
}

/* ---------- the playlist and the guide ---------- */
function playlist(base) {
    const out = ['#EXTM3U url-tvg="' + base + '/test/epg.xml"'];
    CHANNELS.forEach(function (c) {
        out.push('#EXTINF:-1 tvg-id="' + c.id + '" tvg-name="' + c.name + '" tvg-logo="' + base + "/test/logo/" + c.n + '.svg" tvg-chno="' + c.n + '" group-title="' + c.group + '",' + c.name);
        out.push(base + "/test/live/" + c.n);          // no file extension: the app takes a link with one (.mp4) for a movie
    });
    MOVIES.forEach(function (m, i) {
        out.push('#EXTINF:-1 tvg-id="" tvg-logo="' + base + "/test/logo/" + (i + 1) + '.svg" tvg-type="movie" group-title="Test Films",' + m.name);
        out.push(base + "/test/vod/" + m.id + ".mp4");
    });
    return out.join("\n") + "\n";
}
function xmlEsc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
function stamp(ms) { const d = new Date(ms), p = function (n) { return String(n).padStart(2, "0"); }; return d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + " +0000"; }
/* Programmes from 6 hours ago to 30 hours ahead, 30 to 90 minutes long, the grid different for each channel (so "now" and "next" differ) */
function epg() {
    const now = Date.now(), from = now - 6 * 3600000, to = now + 30 * 3600000, lens = [30, 45, 60, 90, 60, 30];
    const out = ['<?xml version="1.0" encoding="UTF-8"?>', "<tv>"];
    CHANNELS.forEach(function (c) { out.push('<channel id="' + c.id + '"><display-name>' + xmlEsc(c.name) + "</display-name></channel>"); });
    CHANNELS.forEach(function (c) {
        const day0 = Math.floor(from / 86400000) * 86400000 - 86400000;
        let t = day0 + (c.n % 4) * 15 * 60000, i = c.n;
        while (t < to) {
            const len = lens[i % lens.length] * 60000, show = c.shows[i % c.shows.length];
            if (t + len > from) {
                out.push('<programme start="' + stamp(t) + '" stop="' + stamp(t + len) + '" channel="' + c.id + '"><title>' + xmlEsc(show) + "</title><desc>" +
                    xmlEsc(c.name + ": " + show + ". A test programme for APL TV, made up by tools/devtv. It has no real content.") + "</desc></programme>");
            }
            t += len; i++;
        }
    });
    out.push("</tv>");
    return out.join("\n");
}
function logo(n) {
    const c = CHANNELS[(n - 1) % CHANNELS.length], hue = (n * 47) % 360;
    return '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><rect width="256" height="256" rx="40" fill="hsl(' + hue + ',55%,38%)"/>' +
        '<text x="128" y="160" font-family="Arial,sans-serif" font-size="110" font-weight="700" fill="#fff" text-anchor="middle">' + n + "</text></svg>";
}

/* ---------- the helper service, the real one ---------- */
let svc = null;
function startHelper() {
    const file = path.join(APP, "service", "service.js");
    let src = fs.readFileSync(file, "utf8");
    // The service lets in the app's own pages (file://, the TV) and its own port. Here the app is served on another port: let that origin in too.
    const marker = "function originOk(req) {";
    if (src.indexOf(marker) < 0) { console.log("! helper: originOk() not found in service.js, the helper may refuse the page"); }
    // The app's development calls (/dev/keys, /dev/log) answer without the CORS header on a TV (page origin "null"); from this page they need it
    src = src.replace("function devHandler(req, res) {", "function devHandler(req, res) { if (req.headers.origin && originOk(req)) res._origin = req.headers.origin;");
    src = src.replace(marker, marker + ' var __o = String(req.headers.origin || ""); if (__o === "http://localhost:' + PORT + '" || __o === "http://127.0.0.1:' + PORT + '") return true;');
    const m = new Module(file, module);
    m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file));
    m._compile(src, file);
    svc = m.exports;
    svc.start();
    setInterval(function () { try { svc.onStart(); } catch (e) {} }, 5 * 60000);        // the service stops itself after 15 minutes idle: keep it up
}

/* ---------- static files ---------- */
function sendFile(req, res, file, headers) {
    fs.stat(file, function (err, st) {
        if (err || !st.isFile()) { res.writeHead(404, { "Content-Type": "text/plain" }); res.end("not found"); return; }
        const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
        const h = Object.assign({ "Content-Type": type, "Cache-Control": "no-store", "Accept-Ranges": "bytes" }, headers || {});
        const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
        if (range && (range[1] || range[2])) {
            const start = range[1] ? parseInt(range[1], 10) : Math.max(0, st.size - parseInt(range[2], 10));
            const end = range[1] && range[2] ? Math.min(parseInt(range[2], 10), st.size - 1) : st.size - 1;
            if (start > end || start >= st.size) { res.writeHead(416, { "Content-Range": "bytes */" + st.size }); res.end(); return; }
            res.writeHead(206, Object.assign(h, { "Content-Range": "bytes " + start + "-" + end + "/" + st.size, "Content-Length": end - start + 1 }));
            fs.createReadStream(file, { start: start, end: end }).pipe(res);
            return;
        }
        res.writeHead(200, Object.assign(h, { "Content-Length": st.size }));
        fs.createReadStream(file).pipe(res);
    });
}
const VIRTUAL = {
    // personal files the real builds have (gitignored): here made up, so nothing has to be created by hand
    "/js/dev.local.js": "/* devtv */ window.TV = window.TV || {}; window.TV.DEV = true; window.TV_UPDATE_RAW = location.origin + '/__devtv/noupdate/';\n",
    "/js/keys.local.js": "window.TV_KEYS = window.TV_KEYS || { tmdb: '' };\n"
};

const server = http.createServer(function (req, res) {
    let p;
    try { p = decodeURIComponent(req.url.split("?")[0]); } catch (e) { res.writeHead(400); res.end(); return; }
    const host = req.headers.host || "localhost:" + PORT, base = "http://" + host;
    let m;
    res.setHeader("Access-Control-Allow-Origin", "*");
    if (p === "/" || p === "/index.html") {
        fs.readFile(path.join(APP, "index.html"), "utf8", function (err, html) {
            if (err) { res.writeHead(500); res.end("index.html: " + err.message); return; }
            // The TV's own script (webapis.js) is the Tizen world's start: here the shim stands in for it (or nothing in --preview)
            const tag = '<script src="$WEBAPIS/webapis/webapis.js"></script>';
            const swap = PREVIEW ? "" : '<script src="/__devtv/tizen-shim.js"></script>';
            if (html.indexOf(tag) < 0) console.log("! index.html: the $WEBAPIS script line was not found, the Tizen shim is not loaded");
            res.writeHead(200, { "Content-Type": MIME[".html"], "Cache-Control": "no-store" });
            res.end(html.replace(tag, swap));
        });
        return;
    }
    if (p === "/__devtv/tizen-shim.js") { sendFile(req, res, path.join(__dirname, "tizen-shim.js")); return; }
    if (p.startsWith("/__devtv/noupdate/")) { res.writeHead(404, { "Content-Type": "text/plain" }); res.end("updates are off in devtv"); return; }
    if (p === "/test/playlist.m3u") { res.writeHead(200, { "Content-Type": MIME[".m3u"], "Cache-Control": "no-store" }); res.end(playlist(base)); return; }
    if (p === "/test/epg.xml") { res.writeHead(200, { "Content-Type": MIME[".xml"], "Cache-Control": "no-store" }); res.end(epg()); return; }
    if ((m = /^\/test\/logo\/(\d+)\.svg$/.exec(p))) { res.writeHead(200, { "Content-Type": MIME[".svg"] }); res.end(logo(parseInt(m[1], 10))); return; }
    if ((m = /^\/test\/live\/(\d+)$/.exec(p))) {
        const c = CHANNELS[parseInt(m[1], 10) - 1];
        if (!c) { res.writeHead(404); res.end(); return; }
        serveLive(req, res, c); return;
    }
    if ((m = /^\/test\/vod\/(\w+)\.mp4$/.exec(p))) {
        const mv = MOVIES.filter(function (x) { return x.id === m[1]; })[0];
        if (!mv) { res.writeHead(404); res.end(); return; }
        movieFile(mv, function (err, f) { if (err) { res.writeHead(503, { "Content-Type": "text/plain" }); res.end(err.message); } else sendFile(req, res, f); });
        return;
    }
    const file = path.join(APP, path.normalize(p));
    if (!file.startsWith(APP + path.sep)) { res.writeHead(403); res.end(); return; }
    if (VIRTUAL[p] !== undefined && !fs.existsSync(file)) { res.writeHead(200, { "Content-Type": MIME[".js"], "Cache-Control": "no-store" }); res.end(VIRTUAL[p]); return; }
    sendFile(req, res, file);
});

server.on("error", function (e) { console.error("server: " + e.message + (e.code === "EADDRINUSE" ? " (port " + PORT + " is in use: --port <other>)" : "")); process.exit(1); });
server.listen(PORT, "127.0.0.1", function () {
    probeFfmpeg();
    startHelper();
    console.log("APL TV devtv: http://localhost:" + PORT + "/   (" + (PREVIEW ? "PC preview, no Tizen shim" : "Tizen-like: tizen + webapis.avplay shim") + ")");
    console.log("  helper service: port 8765   test playlist: http://localhost:" + PORT + "/test/playlist.m3u");
    console.log("  ffmpeg: " + (ffmpegOk ? "found" + (drawtextOk ? "" : " (no drawtext: channels show a test pattern)") : "NOT FOUND: the live test channels and movies need it"));
    console.log("  keys: arrows, Enter = OK, Esc/Backspace = Back, G = Guide, I = Info, C = channel list, P = previous channel, PgUp/PgDn = channel +/-,");
    console.log("        F1-F4 = colours, 0-9, Space = play/pause, S = stop, F9 = on-screen remote.  Addresses: ?reset=1 (fresh start), ?noseed=1 (no test playlist)");
});
process.on("SIGINT", function () { process.exit(0); });
