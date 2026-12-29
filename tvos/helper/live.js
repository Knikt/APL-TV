/* ============================================================
   live.js: what AVPlayer cannot open by itself, made into HLS.
   On 127.0.0.1:8775, for the app only (Sources/Player.swift, and
   js/player.js, which asks /ios/ping there):

     GET /ios/open?u=<address>&ua=<name>   what is at that address:
         {kind: "hls" | "file"}            AVPlayer opens it itself
         {kind: "ts", hls}                 MPEG-TS: read here, cut in pieces, given as HLS
         {kind: "mkv", hls, subs, ...}     an MKV: service.js's own reader (/mk/open)
         {kind: "no", why}                 nothing AVPlayer can play
     GET /ios/ping?u=<address>             what is known of it: {kind, live}, live: its stream is being read
     GET /ios/close                        nothing plays any more
     GET /ios/ts/<n>/live.m3u8, <k>.ts     the pieces

   One connection to the provider for each stream (many allow only
   one): the one that finds out what the address is goes on as the stream.
   ============================================================ */
"use strict";
var http = require("http"), https = require("https"), url = require("url");
var PORT = 8775, UA = "APL TV (iOS)";
var TARGET = 2, KEEP = 12, KEEP_BYTES = 96 * 1048576, FIRST = 2, IDLE_MS = 45000, TRIES = 5;
var known = {}, order = [], streams = {}, count = 0;

function log(s) { console.log("live: " + s); }
function remember(u, kind) { if (!known[u]) { order.push(u); if (order.length > 40) delete known[order.shift()]; } known[u] = kind; }

/* the address asked, wherever it sends us; cb(error) or cb(null, answer, its last address). A certificate that is not in order is let through at the
   second try, as service.js does for a provider's streams */
function ask(u, ua, cb, hops, insecure) {
    var o, rq, done = false, x;
    try { x = new url.URL(u); } catch (e) { cb(new Error("bad address")); return { stop: function () {} }; }
    var job = { stop: function () { done = true; if (job.next) job.next.stop(); else if (rq) rq.destroy(); } };
    o = { protocol: x.protocol, hostname: x.hostname, port: x.port, path: x.pathname + x.search, rejectUnauthorized: !insecure, headers: { "User-Agent": ua || UA, "Accept": "*/*", "Connection": "close" } };
    if (x.username) o.auth = decodeURIComponent(x.username) + ":" + decodeURIComponent(x.password);
    try {
        rq = (x.protocol === "https:" ? https : http).get(o, function (res) {
            if (done) { res.destroy(); return; }
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && (hops || 0) < 6) {
                done = true; res.on("error", function () {}); rq.destroy();
                var to; try { to = new url.URL(res.headers.location, u).toString(); } catch (e) { cb(new Error("bad address")); return; }
                job.next = ask(to, ua, cb, (hops || 0) + 1, insecure);
                return;
            }
            done = true;
            rq.setTimeout(0);
            if (res.statusCode < 200 || res.statusCode > 299) { res.on("error", function () {}); rq.destroy(); cb(new Error("HTTP " + res.statusCode)); return; }
            cb(null, res, u);
        });
        rq.setTimeout(15000, function () { rq.destroy(new Error("timeout")); });
        rq.on("error", function (e) {
            if (done) return;
            done = true;
            if (!insecure && x.protocol === "https:" && /CERT|TLS|EPROTO/.test(String(e.code))) { job.next = ask(u, ua, cb, hops, true); return; }
            cb(e);
        });
    } catch (e) { done = true; cb(e); }
    return job;
}

/* What a file's first bytes say it is */
function kindOf(b, type) {
    var t = b.toString("latin1", 0, Math.min(b.length, 512)), i;
    if (/^[\s\u00ef\u00bb\u00bf]*#EXTM3U/.test(t)) return "hls";
    for (i = 0; i < 188 && i + 376 < b.length; i++) if (b[i] === 0x47 && b[i + 188] === 0x47 && b[i + 376] === 0x47) return "ts";
    if (/^(ftyp|moov|mdat|free|skip|wide)/.test(t.slice(4, 8))) return "file";
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "mkv";
    if (/^RIFF/.test(t) && t.slice(8, 11) === "AVI") return "avi";
    if (/^FLV/.test(t)) return "flv";
    if (/^\s*</.test(t) && !/^(audio|video)\//i.test(type)) return "page";
    // a radio: MP3, AAC, FLAC...
    if (/^(ID3|fLaC|RIFF|OggS)/.test(t) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) || /^audio\//i.test(type)) return "file";
    return "";
}

/* ---------- MPEG-TS ----------
   Packets of 188 bytes. The tables say which one is the picture; a piece starts where a key picture does (the
   packet says so, or the picture's own first bytes) and holds the tables again, so that each can be read alone. */
var WRAP = 8589934592;
function Ts(id, u, ua) {
    this.id = id; this.u = u; this.ua = ua; this.segs = []; this.bytes = 0; this.first = 0; this.breaks = 0; this.used = Date.now(); this.waiters = [];
    this.target = 0; this.tries = 0; this.next = 0; this.asked = 0; this.finite = false;
    this.fresh();
    var me = this;
    this.timer = setInterval(function () { if (Date.now() - me.used > IDLE_MS) me.close("nobody reads it"); }, 5000);
}
Ts.prototype.fresh = function () { this.rest = null; this.pat = this.pmt = null; this.pmtPid = this.vid = this.aud = -1; this.vtype = 0; this.parts = null; this.n = 0; this.t0 = -1; this.t = -1; };
Ts.prototype.hls = function () { return "http://127.0.0.1:" + PORT + "/ios/ts/" + this.id + "/live.m3u8"; };
Ts.prototype.add = function (b) {
    if (this.rest) { b = Buffer.concat([this.rest, b]); this.rest = null; }
    var i = 0, n = b.length, from;
    while (i + 188 <= n) {
        if (b[i] !== 0x47) { i++; continue; }                                           // out of step: the next packet looked for
        if (i + 188 < n && b[i + 188] !== 0x47) { i++; continue; }
        from = i;
        // whole packets in one go; each looked at, never copied one by one
        while (i + 188 <= n && b[i] === 0x47) { if (this.packet(b, i)) { if (i > from) this.keep(b, from, i); this.cut(); from = i; } i += 188; }
        if (i > from) this.keep(b, from, i);
        if (this.closed) return;
    }
    if (i < n) this.rest = Buffer.from(b.subarray(i));
};
Ts.prototype.keep = function (b, s, e) { if (!this.parts) return; this.parts.push(b.subarray(s, e)); this.n += e - s; };
// true: a new piece starts at this packet
Ts.prototype.packet = function (b, i) {
    var start = b[i + 1] & 0x40, pid = (b[i + 1] & 0x1f) << 8 | b[i + 2];
    if (!start || (pid !== 0 && pid !== this.pmtPid && pid !== this.vid && !(this.vid < 0 && pid === this.aud))) return false;
    var c = b[i + 3] >> 4 & 3, p = i + 4, end = i + 188, key = false;
    if (!(c & 1)) return false;
    if (c & 2) { if (b[p] > 0) key = !!(b[p + 1] & 0x40); p += 1 + b[p]; }
    if (p >= end) return false;
    if (pid === 0) { this.table(b, i, p, end); return false; }
    if (pid === this.pmtPid) { this.programs(b, i, p, end); return false; }
    // a picture (or, a radio, a sound) starts here: its time, and whether it can start a piece
    if (b[p] || b[p + 1] || b[p + 2] !== 1 || !(b[p + 7] & 0x80)) return false;
    var o = p + 9, pts = (b[o] >> 1 & 7) * 1073741824 + (b[o + 1] << 22 | (b[o + 2] >> 1) << 15 | b[o + 3] << 7 | b[o + 4] >> 1);
    if (pid !== this.vid) key = true;
    else if (!key) key = this.isKey(b, o + b[p + 8], end);
    var d = this.t0 < 0 ? 0 : ((pts - this.t0) % WRAP + WRAP) % WRAP / 90000;
    if (this.t0 >= 0 && d > 60 && d < WRAP / 90000 - 10) { this.jump = true; return this.start(pts); }     // the clock starts again: a new part
    if (d > WRAP / 90000 / 2) d = 0;                                                       // a picture shown before the first one
    if (this.t0 < 0) { if (!key) return false; return this.start(pts); }
    this.d = d;
    return (key && d >= (this.next < FIRST ? 1 : TARGET)) || d >= 12 ? this.start(pts) : false;
};
Ts.prototype.start = function (pts) { this.was = this.t0; this.t0 = pts; return true; };
Ts.prototype.isKey = function (b, p, end) {
    for (; p + 4 < end; p++) if (!b[p] && !b[p + 1] && b[p + 2] === 1) {
        var t = b[p + 3];
        if (this.vtype === 0x24) { t = t >> 1 & 63; if (t >= 16 && t <= 21) return true; if (t < 32) return false; }
        else if (this.vtype === 0x1b) { t &= 31; if (t === 5 || t === 7) return true; if (t === 1) return false; }
        else if (t === 0xb3 || t === 0xb8) return true;
    }
    return false;
};
Ts.prototype.table = function (b, i, p, end) {
    p += 1 + b[p];
    if (p + 12 > end || b[p] !== 0) return;
    for (var q = p + 8, stop = Math.min(end, p + 3 + ((b[p + 1] & 15) << 8 | b[p + 2]) - 4); q + 4 <= stop; q += 4)
        if (b[q] << 8 | b[q + 1]) { this.pmtPid = (b[q + 2] & 0x1f) << 8 | b[q + 3]; this.pat = Buffer.from(b.subarray(i, i + 188)); return; }
};
Ts.prototype.programs = function (b, i, p, end) {
    p += 1 + b[p];
    if (p + 12 > end || b[p] !== 2) return;
    var stop = Math.min(end, p + 3 + ((b[p + 1] & 15) << 8 | b[p + 2]) - 4), q = p + 12 + ((b[p + 10] & 15) << 8 | b[p + 11]), v = -1, a = -1, vt = 0, t, id;
    for (; q + 5 <= stop; q += 5 + ((b[q + 3] & 15) << 8 | b[q + 4])) {
        t = b[q]; id = (b[q + 1] & 0x1f) << 8 | b[q + 2];
        if (v < 0 && (t === 0x1b || t === 0x24 || t === 1 || t === 2)) { v = id; vt = t; }
        else if (a < 0 && (t === 3 || t === 4 || t === 0x0f || t === 0x11 || t === 0x81 || t === 0x87 || t === 6)) a = id;
    }
    if (v < 0 && a < 0) return;
    if (this.vid !== v && this.vid >= 0) { this.jump = true; this.t0 = -1; }
    this.vid = v; this.aud = a; this.vtype = vt; this.pmt = Buffer.from(b.subarray(i, i + 188));
};
// the piece that ends here goes in the list, another begins
Ts.prototype.cut = function (last) {
    if (this.parts && this.n) {
        var d = last ? Math.max(0.2, this.d || 0) : this.jump ? this.d || 1 : ((this.t0 - this.was) % WRAP + WRAP) % WRAP / 90000;
        if (!(d > 0 && d < 60)) d = 1;
        this.segs.push({ k: this.next++, d: d, parts: [this.pat, this.pmt].concat(this.parts), n: this.n + 376, gap: this.gap });
        this.bytes += this.n + 376; this.gap = false; this.tries = 0;
        // HLS wants one longest length, known from the start: it only grows (AVPlayer reads it again each time)
        this.target = Math.max(this.target, Math.ceil(d));
        while (this.segs.length > KEEP || (this.bytes > KEEP_BYTES && this.segs.length > 3)) { var s = this.segs.shift(); this.bytes -= s.n; if (s.gap) this.breaks++; }
        this.wake();
    }
    if (this.jump) { this.jump = false; this.gap = this.next > 0; }
    this.parts = this.pat && this.pmt ? [] : null; this.n = 0; this.d = 0;
    this.pace();
};
/* a file (a replay), not a channel: it would come faster than it plays, and the list only holds its last pieces. Read
   no more than a few pieces ahead of the one AVPlayer took last */
Ts.prototype.pace = function () {
    if (!this.finite || !this.res || this.closed) return;
    var far = this.next - this.asked > KEEP - 4;
    if (far !== !!this.held) { this.held = far; if (far) this.res.pause(); else { if (this.stir) this.stir(); this.res.resume(); } }
};
Ts.prototype.ready = function () { return this.segs.length >= FIRST || this.over; };
Ts.prototype.wake = function () { if (!this.ready()) return; var w = this.waiters; this.waiters = []; w.forEach(function (f) { f(); }); };
Ts.prototype.list = function () {
    var out = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:" + Math.max(2, this.target), "#EXT-X-MEDIA-SEQUENCE:" + (this.segs.length ? this.segs[0].k : this.next), "#EXT-X-DISCONTINUITY-SEQUENCE:" + this.breaks];
    if (this.finite) out.push("#EXT-X-START:TIME-OFFSET=0,PRECISE=YES");            // a replay from its beginning, not from what was read last
    this.segs.forEach(function (s) { if (s.gap) out.push("#EXT-X-DISCONTINUITY"); out.push("#EXTINF:" + s.d.toFixed(3) + ",", s.k + ".ts"); });
    if (this.over) out.push("#EXT-X-ENDLIST");
    return out.join("\n") + "\n";
};
/* the provider's answer read to its end; a stream that breaks is asked again, a few times, and goes on as a new part */
Ts.prototype.read = function (res, head) {
    var me = this, ended = false;
    this.res = res;
    function end() {
        if (ended || me.closed) return;
        ended = true; clearTimeout(still);
        me.cut(true); me.parts = null;
        if (++me.tries > TRIES || (me.finite && res.complete)) { me.over = true; me.wake(); log("stream " + me.id + " ended"); return; }
        setTimeout(function () { if (!me.closed) me.again(); }, me.tries === 1 ? 200 : 1500 * me.tries);
    }
    var still, stir = function () { clearTimeout(still); still = setTimeout(function () { if (me.held) return; log("stream " + me.id + ": nothing for 12 s"); res.destroy(); end(); }, 12000); };
    if (head) this.add(head);
    stir(); this.stir = stir;
    res.on("data", function (b) { if (me.closed) return; stir(); me.add(b); });
    res.on("end", end); res.on("error", end); res.on("close", end);
    this.still = function () { clearTimeout(still); };
    if (!this.held) res.resume();
};
Ts.prototype.again = function () {
    var me = this;
    this.fresh(); this.jump = true;
    this.job = ask(this.u, this.ua, function (e, res) {
        if (me.closed) { if (res) res.destroy(); return; }
        if (!e) { log("stream " + me.id + " goes on"); me.read(res); return; }
        if (++me.tries > TRIES || /^HTTP 4/.test(e.message)) { me.over = true; me.wake(); log("stream " + me.id + " lost: " + e.message); return; }
        setTimeout(function () { if (!me.closed) me.again(); }, 1500 * me.tries);
    });
};
Ts.prototype.close = function (why) {
    if (this.closed) return;
    this.closed = this.over = true;
    clearInterval(this.timer);
    if (this.still) this.still();
    if (this.job) this.job.stop();
    if (this.res) this.res.destroy();
    this.wake(); this.segs = []; this.parts = null;
    delete streams[this.id];
    log("stream " + this.id + " closed" + (why ? ": " + why : ""));
};
function readOf(u) { for (var k in streams) if (streams[k].u === u && !streams[k].over) return streams[k]; return null; }

/* ---------- the answers ---------- */
function send(res, code, body, type) {
    var b = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    res.writeHead(code, { "Content-Type": type || "application/json", "Content-Length": b.length, "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" });
    res.end(b);
}
// where service.js listens: 8765, or the next free one
var helperPort = 8765;
require("net").told = function (p) { if (p >= 8765 && p <= 8769) helperPort = p; };
function mkv(u, ua, cb) {
    var b = Buffer.from(JSON.stringify({ url: u, ua: ua })), rq;
    require("service.js").onStart();                 // (it stops by itself when nobody asks it anything)
    setTimeout(function () {
        rq = http.request({ hostname: "127.0.0.1", port: helperPort, path: "/mk/open", method: "POST", headers: { "Content-Length": b.length } }, function (r) {
            var t = ""; r.setEncoding("utf8"); r.on("data", function (d) { t += d; }); r.on("end", function () { var o = null; try { o = JSON.parse(t); } catch (e) {} cb(o || { kind: "no", why: "mkv" }); });
        });
        rq.on("error", function (e) { cb({ kind: "no", why: e.message }); });
        rq.end(b);
    }, 0);
}
function open(u, ua, res) {
    var gone = false, job, was = readOf(u);
    if (was) { was.used = Date.now(); send(res, 200, { kind: "ts", hls: was.hls() }); return; }
    function out(o) { if (gone) return; gone = true; if (o.kind !== "no") remember(u, o.kind); send(res, 200, o); }
    function box() { mkv(u, ua, function (o) { out(o.kind === "mkv" ? o : { kind: "no", why: o.what || o.why || o.error || o.kind }); }); }
    if (/\.mkv([?#]|$)/i.test(u)) { box(); return; }
    res.on("close", function () { if (!gone) { gone = true; if (job) job.stop(); } });
    job = ask(u, ua, function (e, r, last) {
        if (e) { out({ kind: "no", why: e.message }); return; }
        var l = [], n = 0, told = false;
        function look(over) {
            if (told) return;
            var b = Buffer.concat(l), k = kindOf(b, String(r.headers["content-type"] || ""));
            if (!k && !over && n < 65536) return;
            told = true;
            r.removeAllListeners("data"); r.removeAllListeners("end"); r.removeAllListeners("error"); r.removeAllListeners("close");
            r.on("error", function () {});
            if (k === "ts") {
                if (gone) { r.destroy(); return; }
                r.pause();
                var s = streams[++count] = new Ts(count, u, ua);
                log("stream " + s.id + ": MPEG-TS, given as HLS");
                s.finite = r.headers["content-length"] !== undefined;
                s.read(r, b);
                out({ kind: "ts", hls: s.hls(), live: !s.finite });
                return;
            }
            r.destroy();
            if (k === "mkv") { box(); return; }
            // (an answer that says nothing of itself: AVPlayer's to judge, but never a web page)
            out(k === "hls" || k === "file" || !k ? { kind: k || "file", url: last !== u && k === "hls" ? last : undefined } : { kind: "no", why: k });
        }
        r.on("data", function (d) { l.push(d); n += d.length; if (n >= 1128) look(false); });
        r.on("end", function () { look(true); }); r.on("error", function () { look(true); });
    });
}
function closeAll() { Object.keys(streams).forEach(function (k) { streams[k].close(); }); }

var server = http.createServer(function (req, res) {
    var u = new url.URL(req.url, "http://127.0.0.1"), p = u.pathname, q = u.searchParams, m, s;
    if (req.socket.remoteAddress !== "127.0.0.1") { res.writeHead(403); res.end(); return; }
    // a website in a frame of the page is on this device too: only the app's own page (file://, "null") says where it comes from
    if (req.headers.origin && !/^(null|file:.*)$/.test(req.headers.origin)) { res.writeHead(403); res.end(); return; }
    if (p === "/ios/ping") { s = readOf(q.get("u")); send(res, 200, { ok: 1, kind: known[q.get("u")] || "", live: !!s }); return; }
    if (p === "/ios/open") { if (!/^https?:\/\//i.test(q.get("u") || "")) { send(res, 400, { kind: "no", why: "bad address" }); return; } open(q.get("u"), q.get("ua") || "", res); return; }
    if (p === "/ios/close") { s = q.get("id") && streams[q.get("id")]; if (s) s.close(); else if (!q.get("id")) closeAll(); send(res, 200, { ok: 1 }); return; }
    if ((m = /^\/ios\/ts\/(\d+)\/(live\.m3u8|(\d+)\.ts)$/.exec(p)) && (s = streams[m[1]])) {
        s.used = Date.now();
        if (m[2] === "live.m3u8") {
            var give = function () { clearTimeout(t); if (!s.segs.length) send(res, 404, { error: "nothing came" }); else send(res, 200, s.list(), "application/vnd.apple.mpegurl"); };
            var t = setTimeout(function () { s.waiters = s.waiters.filter(function (f) { return f !== give; }); give(); }, 20000);
            if (s.ready()) give(); else s.waiters.push(give);
            return;
        }
        var g = s.segs.filter(function (x) { return x.k === +m[3]; })[0];
        if (g) { s.asked = Math.max(s.asked, g.k); s.pace(); send(res, 200, Buffer.concat(g.parts), "video/mp2t"); return; }
    }
    send(res, 404, { error: "none" });
});
server.on("error", function (e) { log("port " + PORT + ": " + e.message); });
server.listen(PORT, "127.0.0.1");
/* for Sources/Helper.swift. close(id): one stream (what the main player leaves); without an id: all of them */
module.exports = global.APLLive = { wake: function () { require("service.js").onStart(); }, port: function () { return helperPort; }, close: function (id) { if (id) { if (streams[id]) streams[id].close(); } else closeAll(); }, Ts: Ts, kindOf: kindOf };
