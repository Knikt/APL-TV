/* node tvos/tests/node-check.js [the host's path]: the same questions (cases.js) asked to Node and to the Apple TV's own
   Node layer (tvos/helper/node.js, Sources/APLNode.m), and the answers compared. On a Mac: tools/make-tvos.py --host makes the host. */
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), zlib = require("zlib"), crypto = require("crypto"), https = require("https"), { spawn, execFileSync } = require("child_process");
const HOST = path.resolve(process.argv[2] || path.join(__dirname, "../build/host")), DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "apltv-node-")));
// the host reads its files in one folder
const STAGE = path.join(DIR, "stage"); fs.mkdirSync(STAGE); fs.copyFileSync(path.join(__dirname, "../helper/node.js"), STAGE + "/node.js"); fs.copyFileSync(path.join(__dirname, "cases.js"), STAGE + "/cases.js");
const text = Buffer.from(Array.from({ length: 40000 }, (_, i) => "<programme n=\"" + i + "\">" + crypto.createHash("md5").update("" + i).digest("hex") + "</programme>\n").join(""));
fs.writeFileSync(DIR + "/a.gz", zlib.gzipSync(text)); fs.writeFileSync(DIR + "/a.z", zlib.deflateSync(text)); fs.writeFileSync(DIR + "/big", Buffer.concat([text, text]));
const k = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
fs.writeFileSync(DIR + "/sig.json", JSON.stringify({ key: k.publicKey.export({ type: "spki", format: "pem" }), sig: crypto.createSign("SHA256").update("signed text").sign(k.privateKey).toString("base64") }));
const c = crypto.createCipheriv("aes-128-cbc", Buffer.from("000102030405060708090a0b0c0d0e0f", "hex"), Buffer.alloc(16)), AES = Buffer.concat([c.update("a piece of a channel, encrypted"), c.final()]).toString("hex");
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", DIR + "/k.pem", "-out", DIR + "/c.pem", "-days", "2", "-subj", "/CN=localhost"], { stdio: "ignore" });
const tls = https.createServer({ key: fs.readFileSync(DIR + "/k.pem"), cert: fs.readFileSync(DIR + "/c.pem") }, (q, r) => r.end("over TLS " + q.url));
tls.on("tlsClientError", () => {});
function run(cmd, args, env) {
    return new Promise((res) => {
        const p = spawn(cmd, args, { env: Object.assign({}, process.env, env) }), t = setTimeout(() => p.kill(), 50000);
        let o = ""; p.stdout.on("data", (d) => { o += d; if (/^error /m.test(o)) setTimeout(() => p.kill(), 300); }); p.stderr.on("data", (d) => { o += d; });
        p.on("close", () => { clearTimeout(t); res(o); });
    });
}
function answers(o) { const m = new Map(); o.split("\n").forEach((l) => { const x = /^@(.*?): (.*)$/.exec(l); if (x) m.set(x[1], x[2]); }); return m; }
tls.listen(0, "127.0.0.1", async () => {
    const T = tls.address().port, base = 20000 + Math.floor(Math.random() * 20000);
    const [a, b] = await Promise.all([
        run(process.execPath, [path.join(__dirname, "cases.js")], { CASES_DIR: DIR, CASES_PORT: base, CASES_TLS: T, CASES_AES: AES }),
        run(HOST, [STAGE, DIR + "/data", JSON.stringify({ CASES_DIR: DIR, CASES_PORT: base + 10, CASES_TLS: T, CASES_AES: AES }), "cases.js"])]);
    tls.close();
    const n = answers(a), t = answers(b); let bad = 0;
    n.forEach((v, q) => { if (t.get(q) !== v) { bad++; console.log("DIFFERENT  " + q + "\n   Node      " + v.slice(0, 1500) + "\n   Apple TV  " + String(t.get(q)).slice(0, 1500)); } });
    b.split("\n").filter((l) => l && !/^@|^##exit/.test(l)).slice(0, 20).forEach((l) => { console.log("said: " + l); });
    fs.rmSync(DIR, { recursive: true, force: true });
    console.log(n.size ? (n.size - bad) + " of " + n.size + " the same" : "Node itself gave no answer:\n" + a);
    process.exitCode = bad || !n.size ? 1 : 0;
});
