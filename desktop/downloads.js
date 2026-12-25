/* (2.5) js/downloads.js on a computer (Windows, macOS, Linux): the files of a title of the person's own media server (Jellyfin, Emby,
   Plex), kept on the disk to watch without a network. The same calls as the Android app's Downloads.java; the page decides and
   draws, this does the transfer.
   - Where: <Videos>/APL TV Downloads (the person's own videos folder), or the app's data folder when there is none (an
     APL_DOWNLOADS_DIR environment variable puts it elsewhere: the tests). One folder per download, named by its id:
       <id>/video.<ext>, poster.jpg, s0.eng.srt ... and meta.json
   - Nothing a page gives is trusted: the id is checked (letters and digits), the extension and the names of the small files are
     checked, the address must be http or https. No path ever comes from the page; each is made here.
   - The original file, Range to go on where a cut stopped it, its size checked at the end; one file at a time.
   - The server's key is in the address: kept in memory only, never written to the disk (the page brings a fresh one to resume). */
"use strict";
const fs = require("fs"), path = require("path"), http = require("http"), https = require("https"), { pathToFileURL } = require("url");

const ID = /^[a-z0-9]{4,40}$/, NAME = /^[a-z0-9][a-z0-9._-]{0,40}$/;
const EXT = ["mkv", "mp4", "m4v", "avi", "mov", "ts", "webm", "wmv", "mpg", "mpeg", "flv", "ogv", "3gp"];

module.exports = function (app, ipcMain, getWin) {
    let root = null;
    const items = new Map();           // id -> { id, url, ext, size, got, total, state, err, extras, dir, req, stop }
    let busy = false, allowMobile = false;

    function base() {
        if (root) return root;
        const env = process.env.APL_DOWNLOADS_DIR;
        let dir;
        try { dir = env ? path.resolve(env) : path.join(app.getPath("videos"), "APL TV Downloads"); fs.mkdirSync(dir, { recursive: true }); }
        catch (e) { dir = path.join(app.getPath("userData"), "downloads"); fs.mkdirSync(dir, { recursive: true }); }
        root = dir;
        return root;
    }
    function dirOf(id) { return path.join(base(), id); }
    function send(it) {
        const w = getWin(); if (!w || w.isDestroyed()) return;
        try { w.webContents.send("apl:dl", pub(it)); } catch (e) { /* the window is closing */ }
    }
    function pub(it, full) {
        const o = { id: it.id, state: it.state, got: it.got, total: it.total, err: it.err };
        if (full || it.state === "done") {
            o.dir = pathToFileURL(it.dir).href + "/";
            if (it.state === "done") o.video = pathToFileURL(path.join(it.dir, "video." + it.ext)).href;
            const p = path.join(it.dir, "poster.jpg");
            try { if (fs.statSync(p).size > 0) o.poster = pathToFileURL(p).href; } catch (e) { /* no poster */ }
        }
        return o;
    }
    function meta(it) {
        try {
            const m = { ext: it.ext, size: it.size, got: it.got, total: it.total, state: it.state, err: it.err, extras: it.extras.map((x) => ({ name: x.name, url: "" })) };
            const tmp = path.join(it.dir, "meta.json.tmp");
            fs.writeFileSync(tmp, JSON.stringify(m));
            fs.renameSync(tmp, path.join(it.dir, "meta.json"));
        } catch (e) { /* the next change writes it again */ }
    }
    function load() {
        let names = [];
        try { names = fs.readdirSync(base()); } catch (e) { return; }
        for (const id of names) {
            if (!ID.test(id)) continue;
            const dir = dirOf(id);
            try {
                const m = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
                const it = { id, url: "", ext: EXT.includes(m.ext) ? m.ext : "mkv", size: +m.size || 0, got: +m.got || 0, total: +m.total || 0, state: String(m.state || "paused"), err: String(m.err || ""), extras: Array.isArray(m.extras) ? m.extras.filter((x) => x && NAME.test(String(x.name))) : [], dir, stop: false, req: null };
                if (!["done", "paused", "error"].includes(it.state)) { it.state = "paused"; it.err = "stopped"; }      // the app was closed while it went on
                const part = path.join(dir, "video." + it.ext + ".part");
                if (it.state === "done" && !fs.existsSync(path.join(dir, "video." + it.ext))) { it.state = "error"; it.err = "gone"; }
                if (it.state !== "done") { try { it.got = fs.statSync(part).size; } catch (e) { it.got = 0; } }
                items.set(id, it);
            } catch (e) { /* not ours: left alone */ }
        }
    }
    function okUrl(u) { try { const p = new URL(u); return p.protocol === "http:" || p.protocol === "https:"; } catch (e) { return false; } }

    function open(url, from, cb) {
        const lib = url.startsWith("https:") ? https : http;
        const headers = { "User-Agent": "APL TV (desktop)", "Accept-Encoding": "identity" };
        if (from > 0) headers.Range = "bytes=" + from + "-";
        const req = lib.get(url, { headers, timeout: 30000 }, cb);
        req.on("timeout", () => req.destroy(new Error("timeout")));
        return req;
    }
    function fail(it, code) {
        if (it.stop && it.state === "paused") return;
        it.state = "error"; it.err = code; meta(it); send(it); busy = false; pump();
    }
    function freeBytes(dir) { try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch (e) { return 0; } }

    // the poster and the subtitles beside the file: best effort, never a reason to stop
    function small(it) {
        return it.extras.reduce((p, x) => p.then(() => new Promise((resolve) => {
            const url = x._url, file = path.join(it.dir, x.name);
            if (!url || it.stop || !okUrl(url) || (fs.existsSync(file) && fs.statSync(file).size > 0)) return resolve();
            const tmp = file + ".tmp";
            const done = () => { try { fs.unlinkSync(tmp); } catch (e) { /* none */ } resolve(); };
            try {
                const req = open(url, 0, (res) => {
                    if (res.statusCode !== 200) { res.resume(); return done(); }
                    const out = fs.createWriteStream(tmp); let sum = 0;
                    res.on("data", (c) => { sum += c.length; if (sum > 8 * 1048576) res.destroy(); });
                    res.pipe(out);
                    out.on("finish", () => { try { fs.renameSync(tmp, file); } catch (e) { /* none */ } resolve(); });
                    res.on("error", done); out.on("error", done);
                });
                req.on("error", done);
            } catch (e) { done(); }
        })), Promise.resolve());
    }

    /* turn: the number of this start. A pause, a resume or a new start changes it, and what an older one still had to do (a try
       again planned in a few seconds, an answer on its way) is dropped: two never write in the same file */
    function transfer(it, attempt, turn, hops) {
        const old = () => it.stop || it.turn !== turn;
        hops = hops || 0;
        if (old()) return;
        const part = path.join(it.dir, "video." + it.ext + ".part"), fin = path.join(it.dir, "video." + it.ext);
        let have = 0; try { have = fs.statSync(part).size; } catch (e) { have = 0; }
        if (it.size > 0 && it.size - have > 0 && freeBytes(it.dir) < it.size - have + 20 * 1048576) return fail(it, "space");
        let finished = false;
        const retry = () => {
            if (finished || old()) return; finished = true;
            if (attempt >= 3) { try { it.got = fs.statSync(part).size; } catch (e) { /* none */ } return fail(it, "net"); }
            setTimeout(() => transfer(it, attempt + 1, turn, hops), 2000 * (attempt + 1));
        };
        const req = open(it.url, have, (res) => {
            const code = res.statusCode;
            if (old()) { res.destroy(); return; }
            if (code === 401) { res.resume(); finished = true; return fail(it, "auth"); }
            if (code === 403) { res.resume(); finished = true; return fail(it, "forbidden"); }
            if (code === 404 || code === 410) { res.resume(); finished = true; return fail(it, "gone"); }
            if (code === 416 && have > 0) {
                res.resume();
                const t = parseInt(String(res.headers["content-range"] || "").split("/")[1], 10);
                if (t === have) { finished = true; return finish(it, part, fin, t); }
                try { fs.unlinkSync(part); } catch (e) { /* none */ }
                finished = true; return transfer(it, attempt, turn, hops);
            }
            if (code >= 300 && code < 400 && res.headers.location) {            // a redirect: followed, five at most
                res.resume(); finished = true;
                const to = (() => { try { return new URL(res.headers.location, it.url).href; } catch (e) { return ""; } })();
                if (hops >= 5 || !okUrl(to)) return fail(it, "other");
                it.url = to; return transfer(it, attempt, turn, hops + 1);
            }
            if (code !== 200 && code !== 206) { res.resume(); if (code >= 500 || code === 429) return retry(); finished = true; return fail(it, "other"); }
            let from = have, total;
            if (code === 206) {
                const cr = String(res.headers["content-range"] || ""), m = /bytes (\d+)-\d+\/(\d+)/.exec(cr);
                if (!m || +m[1] !== have) { res.resume(); try { fs.unlinkSync(part); } catch (e) { /* none */ } finished = true; return transfer(it, attempt, turn, hops); }
                total = +m[2];
            } else {
                from = 0; total = +res.headers["content-length"] || 0;
                if (have > 0) { try { fs.unlinkSync(part); } catch (e) { /* none */ } }       // the server does not do Range: from the start
            }
            if (!(total > 0)) total = it.size;
            it.total = total; it.got = from;
            const out = fs.createWriteStream(part, { flags: from > 0 ? "a" : "w" });
            let last = 0, saved = 0;
            res.on("data", (c) => {
                it.got += c.length;
                const now = Date.now();
                if (now - last > 900) { last = now; send(it); if (now - saved > 4000) { saved = now; meta(it); } }
            });
            res.pipe(out);
            res.on("error", () => { out.destroy(); retry(); });
            out.on("error", (e) => { if (finished || old()) return; finished = true; res.destroy(); fail(it, e && e.code === "ENOSPC" ? "space" : "other"); });
            res.on("aborted", () => { out.destroy(); retry(); });
            out.on("finish", () => {
                if (finished || old()) return;
                finished = true; finish(it, part, fin, total);
            });
        });
        it.req = req;
        req.on("error", () => retry());
    }
    function finish(it, part, fin, total) {
        let len = 0; try { len = fs.statSync(part).size; } catch (e) { len = 0; }
        if (total > 0 && len !== total) { it.got = len; if (len > total) { try { fs.unlinkSync(part); } catch (e) { /* none */ } } return fail(it, "size"); }
        try { try { fs.unlinkSync(fin); } catch (e) { /* none */ } fs.renameSync(part, fin); } catch (e) { return fail(it, "other"); }
        it.got = it.total = len; it.state = "done"; it.err = ""; meta(it); send(it); busy = false; pump();
    }
    function pump() {
        if (busy) return;
        let it = null;
        for (const x of items.values()) if (x.state === "queued") { it = x; break; }
        if (!it) return;
        busy = true; it.state = "downloading"; it.err = ""; it.stop = false; send(it);
        const turn = it.turn = (it.turn || 0) + 1;
        small(it).then(() => transfer(it, 0, turn));
    }

    ipcMain.handle("apl:dl-start", (e, o) => {
        if (!o || typeof o !== "object") return "bad";
        const id = String(o.id || ""), url = String(o.url || ""), ext = EXT.includes(o.ext) ? o.ext : "mkv";
        if (!ID.test(id) || !okUrl(url)) return "bad";
        if (items.has(id)) return "ok";
        const it = { id, url, ext, size: Math.max(0, +o.size || 0), got: 0, total: Math.max(0, +o.size || 0), state: "queued", err: "", extras: [], dir: dirOf(id), stop: false, req: null };
        try { fs.mkdirSync(it.dir, { recursive: true }); } catch (e2) { return "disk"; }
        (Array.isArray(o.extras) ? o.extras : []).slice(0, 12).forEach((x) => {
            if (x && NAME.test(String(x.name)) && !/\.\./.test(x.name) && !/^(meta|video)/.test(x.name) && okUrl(String(x.url))) it.extras.push({ name: String(x.name), _url: String(x.url) });
        });
        items.set(id, it); meta(it); pump();
        return "ok";
    });
    ipcMain.handle("apl:dl-pause", (e, id) => {
        const it = items.get(String(id)); if (!it || it.state === "done") return;
        it.turn = (it.turn || 0) + 1; it.stop = true; it.state = "paused"; it.err = ""; if (it.req) it.req.destroy(); meta(it); send(it);
        if (busy && !Array.from(items.values()).some((x) => x.state === "downloading")) { busy = false; pump(); }
    });
    ipcMain.handle("apl:dl-resume", (e, id, url) => {
        const it = items.get(String(id)); if (!it || it.state === "done") return;
        if (typeof url === "string" && okUrl(url)) it.url = url;
        if (it.state === "downloading" || it.state === "queued") return;
        it.stop = false; it.state = "queued"; it.err = ""; meta(it); send(it); pump();
    });
    const drop = (id) => {
        const it = items.get(String(id)); if (!it) return;
        it.turn = (it.turn || 0) + 1; it.stop = true; if (it.req) it.req.destroy(); items.delete(it.id);
        try { fs.rmSync(it.dir, { recursive: true, force: true }); } catch (e) { /* in use: removed at the next start */ }
        if (it.state === "downloading") { busy = false; pump(); }
    };
    ipcMain.handle("apl:dl-cancel", (e, id) => drop(id));
    ipcMain.handle("apl:dl-remove", (e, id) => drop(id));
    ipcMain.handle("apl:dl-list", () => Array.from(items.values()).map((it) => pub(it, true)));
    ipcMain.handle("apl:dl-space", () => {
        try { const s = fs.statfsSync(base()); return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }; } catch (e) { return {}; }
    });
    load();
    return { root: base };                 // (3.0) desktop/sound/relay.js reads its videos
};
