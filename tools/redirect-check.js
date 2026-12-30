/* redirect-check.js (3.9.3, #261): a video's server that sends to the file's real name, as it is (Hindi, an accent, a curly
   apostrophe). The helper's real code (app/service/service.js) follows it, and must ask for the very bytes that were sent: it
   made another name of them, answered 404, while every player found the file.   node tools/redirect-check.js */
"use strict";
const http = require("http"), net = require("net"), make = http.createServer, SRV = 8797, HELP = 8798;
const NAMES = ["Plain 600", "Serial 599 \u2013 L\u2019Amour", "caf\u00e9 [HD] (1080p)", "\u092a\u0941\u0937\u094d\u092a\u093e 599", "a|b{c}^d`e", "100%25 real", "it's \"ok\" <1>", "plus+et&co;x=1,2@z:~$!*", "\u7b2c599\u96c6"];
const files = net.createServer((s) => {
    let b = Buffer.alloc(0);
    s.on("error", () => {});
    s.on("data", (d) => {
        b = Buffer.concat([b, d]);
        if (b.indexOf("\r\n\r\n") < 0) return;
        const line = b.slice(0, b.indexOf("\r\n")).toString("latin1"), path = line.slice(4, line.lastIndexOf(" ")), go = /^\/go\/(\d+)/.exec(path);
        b = Buffer.alloc(0);
        if (go) { s.end(Buffer.concat([Buffer.from("HTTP/1.1 302 Found\r\nLocation: /files/"), Buffer.from(NAMES[+go[1]], "utf8"), Buffer.from("/index.m3u8?token=abc\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")])); return; }
        const raw = path.split("?")[0].replace(/%([0-9a-f]{2})/gi, (x, h) => String.fromCharCode(parseInt(h, 16)));
        const n = NAMES.findIndex((x) => raw === "/files/" + Buffer.from(x.replace(/%25/g, "%"), "utf8").toString("latin1") + "/index.m3u8");
        const body = n < 0 ? "not found" : "#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5,\nfile" + n + ".ts\n#EXT-X-ENDLIST\n";
        s.end("HTTP/1.1 " + (n < 0 ? "404 Not Found" : "200 OK") + "\r\nContent-Type: application/vnd.apple.mpegurl\r\nContent-Length: " + body.length + "\r\nConnection: close\r\n\r\n" + body);
    });
});
const ask = (path, o, body) => new Promise((ok) => {
    const q = http.request("http://127.0.0.1:" + HELP + path, o || {}, (r) => { let t = ""; r.on("data", (d) => { t += d; }); r.on("end", () => ok({ status: r.statusCode, text: t, way: r.headers["x-apl-way"] || "" })); });
    q.on("error", (e) => ok({ status: 0, text: e.message, way: "" })); q.end(body);
});
let bad = 0, helper = null;
const is = (what, ok) => { if (!ok) { bad++; console.log("  WRONG: " + what); } };
http.createServer = function () { const s = helper = make.apply(http, arguments), l = s.listen; s.listen = function (p) { const a = [].slice.call(arguments, 1); return l.apply(s, [HELP].concat(a)); }; return s; };
global.APLTV_NO_START = true;
const say = console.log;
console.log = () => {};
files.listen(SRV, "127.0.0.1", () => {
    require("../app/service/service.js").onStart();
    http.createServer = make;
    helper.once("listening", async () => {
        await ask("/px/hd", { method: "POST", headers: { "Content-Type": "application/json" } }, JSON.stringify({ id: "t", headers: { "User-Agent": "MAG" } }));
        console.log = say;
        const through = (u) => ask("/px/f/index.m3u8?h=t&u=" + encodeURIComponent("http://127.0.0.1:" + SRV + u));
        for (let i = 0; i < NAMES.length; i++) {
            const r = await through("/go/" + i + "?token=x");
            is("\"" + NAMES[i] + "\" answered " + r.status, r.status === 200 && r.text.indexOf("file" + i + ".ts") > 0);
        }
        const none = await through("/files/nothing/index.m3u8");
        is("a file that is not there: " + none.status + " " + none.way, none.status === 404 && none.way === "");
        console.log(bad ? bad + " wrong" : "redirect-check: " + NAMES.length + " names kept as their server sent them");
        process.exit(bad ? 1 : 0);
    });
});
