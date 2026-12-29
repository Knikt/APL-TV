/* cases.js: what the helper asks of Node, one line of result each. tvos/tests/node-check.js runs it in Node and in the
   Apple TV's layer (helper/node.js) and compares the two. PORT0: where its own servers listen. */
"use strict";
var http = require("http"), https = require("https"), net = require("net"), fs = require("fs"), zlib = require("zlib"), crypto = require("crypto"), url = require("url"), dgram = require("dgram"), stream = require("stream"), path = require("path"), dns = require("dns");
var say = global.CASES_SAY || function (l) { console.log(l); }, end = global.CASES_END || function () { console.log("##exit"); process.exit(0); };
var DIR = global.CASES_DIR || process.env.CASES_DIR, PORT = +(global.CASES_PORT || process.env.CASES_PORT), GZ = fs.readFileSync(DIR + "/a.gz"), GZ2 = Buffer.concat([GZ, GZ]);
var list = [];
function test(n, f) { list.push([n, f]); }
function same(n, f) { test(n, function (ok) { ok(f()); }); }
function err(f) { try { f(); return "no error"; } catch (e) { return (e.code || e.name) + ""; } }

same("utf8", function () { return ["é€😀 ascii", "\ud800x"].map(function (s) { var b = Buffer.from(s); return b.toString("hex") + b.toString(); }); });
same("utf8 broken", function () { return ["c3", "e282", "f09f98", "80", "ff41", "eda080", "e28041", "f8888080", "c0af", "f4908080", "41c3a9c3"].map(function (h) { return Buffer.from(h, "hex").toString(); }); });
same("encodings", function () { var b = Buffer.from([0, 1, 127, 128, 250, 255, 65]); return ["hex", "base64", "base64url", "latin1", "binary", "ascii"].map(function (e) { return b.toString(e); }).concat(Buffer.from("-_8=", "base64").toString("hex"), Buffer.from("+/8", "base64").toString("hex"), Buffer.from("abcz12", "hex").toString("hex"), Buffer.from("h\u00e9\u20ac", "latin1").toString("hex"), Buffer.from("ab", "utf16le").toString("hex")); });
same("slices", function () { var b = Buffer.from("hello world"), s = b.slice(6); s[0] = 87; return [b.toString(), s.toString(), b.slice(-5, -1).toString(), b.toString("utf8", 2, 5), b.toString("latin1", 9, 99), Buffer.isBuffer(s), s.byteOffset - b.byteOffset, Buffer.isBuffer(b.subarray(1))]; });
same("numbers", function () {
    var b = Buffer.alloc(32); b.writeUInt32BE(4000000000, 0); b.writeInt32BE(-5, 4); b.writeUInt16BE(65000, 8); b.writeDoubleLE(1234.5678, 10); b.writeUInt32LE(3000000001, 18);
    return [b.toString("hex"), b.readUInt32BE(0), b.readInt32BE(4), b.readUInt16BE(8), b.readInt16BE(8), b.readDoubleLE(10), b.readDoubleBE(10) === b.readDoubleBE(10), b.readFloatBE(0), b.readInt32LE(4), b.readUInt32LE(18), b.readUIntBE(0, 3), b.readUIntBE(0, 6)];
});
same("bounds", function () { var b = Buffer.alloc(4); return [err(function () { b.readUInt32BE(1); }), err(function () { b.writeUInt32BE(-1, 0); }), err(function () { b.writeUInt16BE(1, 3); }), err(function () { b.toString("nope"); }), err(function () { Buffer.from(5); })]; });
same("search", function () { var b = Buffer.from("abcabc\u00e9"); return [b.indexOf("c"), b.indexOf("c", 3), b.indexOf(Buffer.from("bc"), 2), b.indexOf(0x61, 1), b.indexOf("zz"), b.indexOf("\u00e9"), b.indexOf("a", -8), Buffer.compare(Buffer.from("a"), Buffer.from("b")), Buffer.from("ab").equals(Buffer.from("ab")), Buffer.from("ab").compare(Buffer.from("a")), Buffer.byteLength("\u00e9x")]; });
same("copy, fill, concat", function () { var b = Buffer.alloc(6, "ab"), c = Buffer.alloc(4); return [b.toString(), b.copy(c, 1, 2), c.toString("hex"), Buffer.alloc(3).fill(255).toString("hex"), Buffer.alloc(5).fill(1, 1, 3).toString("hex"), Buffer.concat([b, c], 8).toString("hex"), Buffer.concat([b, c], 12).toString("hex"), Buffer.concat([]).length, Buffer.alloc(8).write("\u00e9t\u00e9", 1)]; });
same("hashes", function () { return ["md5", "sha1", "sha256"].map(function (a) { return crypto.createHash(a).update("ab").update(Buffer.from("c")).digest("hex"); }).concat(crypto.createHash("sha1").update("x").digest().length); });
same("random", function () { return [crypto.randomBytes(20).length, crypto.randomBytes(8).toString("hex") !== crypto.randomBytes(8).toString("hex")]; });
same("aes", function () {
    var k = Buffer.from("000102030405060708090a0b0c0d0e0f", "hex"), iv = Buffer.alloc(16), ct = Buffer.from(global.CASES_AES || process.env.CASES_AES, "hex");
    function dec(pad, parts) { var d = crypto.createDecipheriv("aes-128-cbc", k, iv); if (!pad) d.setAutoPadding(false); return Buffer.concat(parts.map(function (p) { return d.update(p); }).concat(d.final())).toString("hex"); }
    return [dec(true, [ct]), dec(true, [ct.slice(0, 5), ct.slice(5)]), dec(false, [ct]), err(function () { dec(true, [ct.slice(0, 17)]); }), err(function () { crypto.createDecipheriv("aes-128-cbc", k.slice(1), iv); })];
});
same("verify", function () { var v = JSON.parse(fs.readFileSync(DIR + "/sig.json", "utf8")), t = Buffer.from("signed text"); function ok(x, s) { return crypto.createVerify("SHA256").update(x).verify(v.key, Buffer.from(s, "base64")); } return [ok(t, v.sig), ok(Buffer.from("other text"), v.sig)]; });
same("inflate sync", function () { return [zlib.inflateSync(fs.readFileSync(DIR + "/a.z")).length, err(function () { zlib.inflateSync(Buffer.from("nonsense")); }), err(function () { zlib.inflateSync(fs.readFileSync(DIR + "/a.z").slice(0, 200)); })]; });
function gun(b, cut, cb) {
    var g = zlib.createGunzip(), h = crypto.createHash("sha1"), n = 0, i, said = false;
    function out(x) { if (!said) { said = true; cb([n, x || h.digest("hex")]); } }
    g.on("data", function (d) { n += d.length; h.update(d); }); g.on("end", function () { out(); }); g.on("error", function (e) { n = 0; out(e.code); });
    for (i = 0; i < b.length; i += cut) g.write(b.slice(i, i + cut));
    g.end();
}
test("gunzip", function (ok) { gun(GZ, 1000, ok); });
test("gunzip two members", function (ok) { gun(GZ2, 777, ok); });
test("gunzip broken", function (ok) { gun(Buffer.from("not a gzip file at all"), 100, ok); });
test("gunzip cut", function (ok) { gun(GZ.slice(0, 3000), 100, ok); });
same("url", function () {
    return ["http://user:p%40ss@Host.com:8080/a/../b c/./d?x=1 2&y=é#h", "https://x.com:443", "http://x.com?q=1", "http://1.2.3.4:80/live/u/p/1.ts", "http://[::1]:99/x", "http://münchen.de/straße", "http://a.b/%7Eq/{x}|y'\"?z='a'", "HTTP:\\\\a\\b", "http://h/a//b/..//c", "http://h/日本😀?日=😀"].map(function (u) { var x = new url.URL(u); return [x.href, x.protocol, x.username, x.password, x.host, x.hostname, x.port, x.pathname, x.search, x.hash, x.origin].join(" "); });
});
same("url, relative", function () { var b = "http://u:p@h.com:81/a/b/c.m3u8?t=1#z"; return ["d.ts", "/d.ts", "../d.ts", "?q", "#k", "", "//o.com/x", "https://s/x", "./e/./f", "a:b", "../../../../g", "d e.ts?x=http://y/z", "http:rel"].map(function (u) { try { return new url.URL(u, b).toString(); } catch (e) { return e.code; } }); });
same("url, wrong", function () { return ["", "abc", "/x", "http://", "http://a b/", "http://x:99999/"].map(function (u) { return err(function () { new url.URL(u); }); }); });
same("url.parse", function () { return ["http://user:pw@h.com:8000/a/b?c=d&e", "https://h.com", "/x/y?z=1"].map(function (u) { var p = url.parse(u); return [p.protocol, p.auth, p.host, p.hostname, p.port, p.path, p.pathname, p.search, p.query]; }); });
same("url.resolve", function () { return [url.resolve("http://a.com/b/c", "d"), url.resolve("http://a.com/b/c?x", "/d?y"), url.resolve("http://a.com/b/", "https://z/")]; });
same("searchParams", function () { var s = new url.URL("http://a/?t=1&from=2.5&e=&s=a+b%20c&t=9").searchParams; return [s.get("t"), s.get("from"), s.get("e"), s.get("s"), s.get("no"), s.has("t")]; });
same("net.isIP, path", function () { return [net.isIP("1.2.3.4"), net.isIP("1.2.3.400"), net.isIP("::1"), net.isIP("a.com"), path.join("/a", "../b", "c"), path.join("a", "b/"), path.basename("/x/y.ts"), path.extname("a.b.mkv"), path.dirname("/a/b/c")]; });
same("files", function () {
    var d = DIR + "/w" + process.platform, f = d + "/x/y/f.txt", o = [];
    fs.mkdirSync(d + "/x/y", { recursive: true }); fs.mkdirSync(d + "/x/y", { recursive: true });
    fs.writeFileSync(f, "héllo"); fs.appendFileSync(f, "!!"); o.push(fs.readFileSync(f, "utf8"), fs.statSync(f).size, fs.statSync(f).isFile(), fs.statSync(d).isDirectory(), fs.existsSync(f), fs.existsSync(f + "x"));
    var fd = fs.openSync(f, "r+"), b = Buffer.alloc(10); o.push(fs.writeSync(fd, Buffer.from("ABCDEF"), 1, 3, 2), fs.readSync(fd, b, 2, 5, 1), b.toString("hex"), fs.readSync(fd, b, 0, 10, 100), fs.fstatSync(fd).size); fs.ftruncateSync(fd, 4); fs.closeSync(fd); o.push(fs.readFileSync(f).toString("hex"));
    fs.renameSync(f, f + "2"); o.push(fs.readdirSync(d + "/x/y"), Math.abs(fs.statSync(f + "2").mtimeMs - Date.now()) < 5000);
    o.push(err(function () { fs.readFileSync(f); }), err(function () { fs.mkdirSync(d); }), err(function () { fs.rmdirSync(d); }), err(function () { fs.readdirSync(f + "2"); }), err(function () { fs.openSync(f + "2", "wx"); }));
    fs.unlinkSync(f + "2"); fs.rmdirSync(d + "/x/y"); fs.rmdirSync(d + "/x"); fs.rmdirSync(d); o.push(fs.existsSync(d), fs.statfsSync(DIR).bavail > 0);
    return o;
});
test("files, later", function (ok) { fs.readFile(DIR + "/none", "utf8", function (e) { fs.stat(DIR + "/a.gz", function (e2, s) { fs.realpath(DIR + "/../" + path.basename(DIR), function (e3, r) { ok([e.code, e2, s.size, path.basename(r)]); }); }); }); });
test("read stream", function (ok) { var h = crypto.createHash("md5"), n = 0, ends = []; var s = fs.createReadStream(DIR + "/big", { start: 1000, end: 700000 }); s.on("data", function (d) { n += d.length; h.update(d); }); s.on("end", function () { ends.push("end"); }); s.on("close", function () { ends.push("close"); ok([n, h.digest("hex"), ends]); }); });
test("read stream, no file", function (ok) { fs.createReadStream(DIR + "/none").on("error", function (e) { ok(e.code); }); });
test("order of the loop", function (ok) { var o = []; setTimeout(function () { o.push("timeout"); }, 0); setTimeout(function () { ok(o); }, 60); setImmediate(function () { o.push("immediate"); o.sort(); }); process.nextTick(function () { o.push("tick"); }); Promise.resolve().then(function () { o.push("promise"); }); o.push("now"); });
test("timers", function (ok) { var n = 0, i = setInterval(function () { if (++n === 3) { clearInterval(i); clearTimeout(t); setTimeout(function (a, b) { ok([n, a, b]); }, 30, 1, 2); } }, 5), t = setTimeout(function () { n = 100; }, 400); });
test("pass through", function (ok) { var p = new stream.PassThrough(), o = []; p.on("end", function () { o.push("end"); ok(o); }); p.write("a"); p.write(Buffer.from("b")); p.end("c"); p.setEncoding("utf8"); var s = ""; p.on("data", function (d) { s += d; o = [s]; }); });
test("pause", function (ok) { var p = new stream.PassThrough(), s = ""; p.on("data", function (d) { s += d; if (s.length === 1) { p.pause(); setTimeout(function () { var was = s; p.resume(); setTimeout(function () { ok([was, s, p.isPaused()]); }, 20); }, 20); } }); p.write("1"); setTimeout(function () { p.write("2"); p.write("3"); }, 5); });

/* ---------- http ---------- */
var seen = [];
function body(req, cb) { var l = []; req.on("data", function (d) { l.push(d); }); req.on("end", function () { cb(Buffer.concat(l)); }); }
var server = http.createServer(function (req, res) {
    var u = req.url.split("?")[0];
    if (u === "/echo") { body(req, function (b) { res.writeHead(200, { "Content-Type": "text/plain", "X-A": "1" }); res.end(JSON.stringify([req.method, req.url, req.headers["user-agent"], req.headers["x-two"], req.headers.authorization, req.headers["content-length"], b.length, crypto.createHash("md5").update(b).digest("hex")])); }); return; }
    if (u === "/big") { res.writeHead(200, { "Content-Length": fs.statSync(DIR + "/big").size }); fs.createReadStream(DIR + "/big").pipe(res); return; }
    if (u === "/chunks") { res.setHeader("X-B", "b"); res.write("one,"); setTimeout(function () { res.write("two,"); res.end("three"); }, 20); return; }
    if (u === "/gz") { res.writeHead(200, { "Content-Encoding": "gzip" }); res.end(GZ); return; }
    if (u === "/204") { res.writeHead(204); res.end(); return; }
    if (u === "/302") { res.writeHead(302, { Location: "/chunks" }); res.end("moved"); return; }
    if (u === "/cut") { res.writeHead(200, { "Content-Length": 100 }); res.write("half"); setTimeout(function () { req.socket.destroy(); }, 30); return; }
    if (u === "/drop") { req.socket.destroy(); return; }
    if (u === "/slow") { var t = setTimeout(function () { res.end("late"); }, 3000); res.on("close", function () { clearTimeout(t); seen.push("slow closed"); }); return; }
    if (u === "/endless") { var z = Buffer.alloc(65536), stop = false; res.on("close", function () { stop = true; seen.push("endless closed"); }); res.writeHead(200); (function w() { if (stop) return; if (res.write(z)) setImmediate(w); else { seen.waits = (seen.waits || 0) + 1; res.once("drain", w); } })(); return; }
    if (u === "/who") { res.end(String(req.socket.remoteAddress).replace("::ffff:", "")); return; }
    res.statusCode = 404; res.end("no");
});
function get(p, o, cb) { var q = http.get(Object.assign({ hostname: "127.0.0.1", port: PORT, path: p }, o), function (r) { body(r, function (b) { cb(r, b); }); }); q.on("error", function (e) { cb(null, e.code); }); return q; }
test("listening", function (ok) { server.on("listening", function () { ok([server.address().port === PORT, server.listening]); }); server.listen(PORT, "0.0.0.0"); });
test("port taken", function (ok) { var s = http.createServer(function () {}); s.on("error", function (e) { ok(e.code); }); s.on("listening", function () { ok("listens"); }); s.listen(PORT, "0.0.0.0"); });
test("get", function (ok) { get("/echo?a=1", { headers: { "User-Agent": "x/1", "X-Two": "2" }, auth: "u:p" }, function (r, b) { ok([r.statusCode, r.headers["x-a"], r.headers["content-type"], b.toString()]); }); });
test("get by address", function (ok) { http.get("http://127.0.0.1:" + PORT + "/echo?z", { headers: { "User-Agent": "y" } }, function (r) { r.setEncoding("utf8"); var s = ""; r.on("data", function (d) { s += d; }); r.on("end", function () { ok(s); }); }); });
test("post", function (ok) { var b = crypto.createHash("sha256").update("x").digest(), q = http.request({ hostname: "127.0.0.1", port: PORT, path: "/echo", method: "POST", headers: { "Content-Length": 32 } }, function (r) { body(r, function (x) { ok(x.toString()); }); }); q.write(b.slice(0, 10)); q.end(b.slice(10)); });
test("post in chunks", function (ok) { var q = http.request({ hostname: "127.0.0.1", port: PORT, path: "/echo", method: "POST" }, function (r) { body(r, function (x) { ok(x.toString()); }); }); q.write(Buffer.alloc(200000, 1)); setTimeout(function () { q.end(Buffer.alloc(100000, 2)); }, 10); });
test("big", function (ok) { get("/big", {}, function (r, b) { ok([b.length, crypto.createHash("md5").update(b).digest("hex")]); }); });
test("chunks", function (ok) { get("/chunks", {}, function (r, b) { ok([b.toString(), r.headers["transfer-encoding"], r.headers["x-b"]]); }); });
test("gzip piped", function (ok) { http.get("http://127.0.0.1:" + PORT + "/gz", function (r) { body(r.pipe(zlib.createGunzip()), function (b) { ok([b.length, crypto.createHash("md5").update(b).digest("hex")]); }); }); });
test("204, 302, 404, HEAD", function (ok) { get("/204", {}, function (a, b) { get("/302", {}, function (c, d) { get("/none", {}, function (e, f) { get("/big", { method: "HEAD" }, function (g, h) { ok([a.statusCode, b.length, c.statusCode, c.headers.location, d.toString(), e.statusCode, f.toString(), g.headers["content-length"], h.length]); }); }); }); }); });
test("cut in the middle", function (ok) { var o = []; http.get("http://127.0.0.1:" + PORT + "/cut", function (r) { r.on("data", function (d) { o.push(d.toString()); }); r.on("aborted", function () { o.push("aborted"); }); r.on("end", function () { o.push("end"); }); r.on("error", function (e) { o.push(e.code); }); r.on("close", function () { o.push("close"); ok(o); }); }).on("error", function (e) { o.push("req " + e.code); }); });
test("dropped", function (ok) { get("/drop", {}, function (r, b) { ok(b); }); });
test("refused", function (ok) { http.get({ hostname: "127.0.0.1", port: 9, path: "/" }).on("error", function (e) { ok(e.code); }); });
test("no such name", function (ok) { http.get("http://nothing.invalid/").on("error", function (e) { ok(e.code); }); });
test("timeout", function (ok) { var o = [], q = get("/slow", {}, function (r, c) { o.push(c); setTimeout(function () { ok(o.concat(seen.indexOf("slow closed") >= 0)); }, 50); }); q.setTimeout(80, function () { o.push("timeout"); q.abort(); }); });
test("left in the middle", function (ok) { var n = 0, q = http.get("http://127.0.0.1:" + PORT + "/endless", function (r) { r.on("data", function (d) { n += d.length; if (n > 3000000 && !q.done) { q.done = true; r.destroy(); setTimeout(function () { ok([n > 3000000, seen.indexOf("endless closed") >= 0]); }, 80); } }); r.on("error", function () {}); }); q.on("error", function () {}); });
test("a slow reader holds the writer", function (ok) { seen.waits = 0; var q = http.get("http://127.0.0.1:" + PORT + "/endless", function (r) { r.on("error", function () {}); r.pause(); setTimeout(function () { var w = seen.waits; setTimeout(function () { ok([w > 0, seen.waits - w < 2]); r.destroy(); }, 150); }, 400); }); q.on("error", function () {}); });
test("two requests, one connection", function (ok) { var s = net.connect({ host: "127.0.0.1", port: PORT }), t = ""; s.on("data", function (d) { t += d; }); s.on("error", function () {}); s.on("connect", function () { s.write("GET /who HTTP/1.1\r\nHost: a\r\n\r\nPOST /echo HTTP/1.1\r\nHost: a\r\nContent-Length: 3\r\n\r\nabcGET /who HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n"); }); s.on("close", function () { ok(t.split("HTTP/1.1 200 OK").slice(1).map(function (x) { return /\[.*\]|127[.\d]+/.exec(x.split("\r\n\r\n")[1])[0]; })); }); });
test("raw answers", function (ok) {
    var kinds = ["HTTP/1.0 200 OK\r\nContent-Type: a\r\n\r\nuntil the end", "HTTP/1.1 200 OK\r\nA: b\r\nA: c\r\nContent-Length: 0\r\n\r\n", "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4;x=y\r\nWiki\r\nA\r\n0123456789\r\n0\r\nT: 1\r\n\r\n", "HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 206 Partial\r\nContent-Length: 2\r\nSet-Cookie: a=1\r\nSet-Cookie: b=2\r\n\r\nok", "garbage\r\n\r\n"], out = [], i = 0;
    var s = net.createServer(function (c) { c.on("error", function () {}); c.once("data", function () { var k = kinds[i]; c.write(k.slice(0, 30)); setTimeout(function () { c.end(k.slice(30)); }, 10); }); });
    s.listen(PORT + 1, "127.0.0.1", function go() {
        if (i === kinds.length) { s.close(); ok(out); return; }
        var said = false; function next(x) { if (said) return; said = true; out.push(x); i++; go(); }
        http.get({ hostname: "127.0.0.1", port: PORT + 1, path: "/" }, function (r) { body(r, function (b) { next([r.statusCode, r.headers.a || "", r.headers["set-cookie"] || "", b.toString()]); }); }).on("error", function (e) { next(String(e.code).slice(0, 4)); });
    });
});
test("https", function (ok) {
    var u = { hostname: "localhost", port: +(global.CASES_TLS || process.env.CASES_TLS), path: "/x" };
    https.get(u, function () { ok("let in"); }).on("error", function (e) { var refused = /CERT|SELF_SIGNED|UNABLE_TO/.test(e.code); https.get(Object.assign({ rejectUnauthorized: false }, u), function (r) { body(r, function (b) { ok([refused, r.statusCode, b.toString()]); }); }).on("error", function (e2) { ok([refused, e2.code]); }); });
});
test("udp", function (ok) { var a = dgram.createSocket("udp4"), b = dgram.createSocket("udp4"); a.on("message", function (m, r) { ok([m.toString(), r.address, r.port === b.address().port]); a.close(); b.close(); }); a.bind(0, function () { b.send(Buffer.from("xhellox"), 1, 5, a.address().port, "127.0.0.1", function () {}); }); });
test("dns", function (ok) { dns.lookup("localhost", { all: true }, function (e, l) { dns.lookup("1.2.3.4", { all: true }, function (e2, m) { ok([e, l.some(function (x) { return x.address === "127.0.0.1" && x.family === 4; }), m]); }); }); });
test("closed", function (ok) { server.close(); if (server.closeAllConnections) server.closeAllConnections(); setTimeout(function () { get("/who", {}, function (r, b) { ok(r ? "still there" : b); }); }, 60); });

(function next() {
    var t = list.shift();
    if (!t) { end(); return; }
    var over = false, to = setTimeout(function () { fin("no answer after 8 s"); }, 8000);
    function fin(v) { if (over) return; over = true; clearTimeout(to); say("@" + t[0] + ": " + JSON.stringify(v)); setImmediate(next); }
    try { t[1](fin); } catch (e) { fin("threw " + e.message); }
})();
