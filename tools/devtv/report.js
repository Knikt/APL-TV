#!/usr/bin/env node
/* ============================================================
   tools/devtv/report.js: the test report as Markdown (for GitHub: a pull request comment, the job summary).
     node tools/devtv/report.js [--images <url prefix>] [--title "..."] [--footer "..."] [shots/report.json]
   Reads what smoke.js wrote (tools/devtv/shots/report.json). With --images, the screenshots are shown from
   <url prefix>/<file> (they are put there by the workflow); without, only their names are listed.
   ============================================================ */
"use strict";
const fs = require("fs");
const path = require("path");
const args = process.argv.slice(2);
function opt(n, d) { const i = args.indexOf("--" + n); return i >= 0 && args[i + 1] ? args[i + 1] : d; }
const file = args.filter(function (a, i) { return !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")); })[0] || path.join(__dirname, "shots", "report.json");
const images = opt("images", "");
let r;
try { r = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { console.log("## ❌ PC test: no report\n\nThe test run wrote no `report.json` (the test TV did not start?). See the run's log."); process.exit(0); }

const all = [].concat.apply([], r.scenarios.map(function (s) { return s.checks; }));
const bad = all.filter(function (c) { return !c.ok; }).length;
const out = [];
out.push("## " + (bad ? "❌" : "✅") + " " + opt("title", "PC test (devtv)") + ": " + (bad ? bad + " of " + all.length + " checks failed" : "all " + all.length + " checks passed"));
out.push("");
out.push("Run in the PC test environment `tools/devtv` (a Tizen-like world: `tizen` + AVPlay shim, the real helper service, a test playlist). **Not a test on a real TV**: decoder, speed and the real remote still need one.");
r.scenarios.forEach(function (s) {
    const sb = s.checks.filter(function (c) { return !c.ok; }).length;
    out.push("");
    out.push("### " + (sb ? "❌" : "✅") + " `" + s.name + "`");
    out.push("");
    out.push("| | Check |");
    out.push("| :-: | --- |");
    s.checks.forEach(function (c) { out.push("| " + (c.ok ? "✅" : "❌") + " | " + String(c.text).replace(/\|/g, "\\|") + " |"); });
    if (s.shots.length) {
        out.push("");
        if (images) {
            out.push("<table><tr>");
            s.shots.forEach(function (f) { out.push('<td align="center"><a href="' + images + "/" + f + '"><img src="' + images + "/" + f + '" width="380"></a><br><sub>' + f.replace(/\.png$/, "").replace(s.name + "-", "") + "</sub></td>"); });
            out.push("</tr></table>");
        } else out.push("Screenshots: " + s.shots.map(function (f) { return "`" + f + "`"; }).join(", "));
    }
});
if (opt("footer", "")) { out.push(""); out.push("---"); out.push(opt("footer", "")); }
console.log(out.join("\n"));
