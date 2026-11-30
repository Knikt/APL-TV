#!/usr/bin/env node
/* ============================================================
   tools/devtv/smoke.js: runs scenarios through APL TV in the devtv world, as a person at the remote would.

     node tools/devtv/server.js                       (one terminal: the TV)
     node tools/devtv/smoke.js                        (another: the "basics" scenario)
     node tools/devtv/smoke.js basics guide-from-fullscreen
     node tools/devtv/smoke.js --list

   Needs the "playwright" package (npm i playwright; its Chromium plays H.264). A scenario is a file in
   tools/devtv/scenarios/: module.exports = { name, run: async function (t) { ... } }, where t has:
     t.ok(cond, text)      a check          t.key(code, waitMs)   a remote key (codes: t.K)
     t.state()             what the app says now (tab, osd, list, guide, AVPlay state, channels, playing)
     t.shot(name)          a screenshot in tools/devtv/shots/      t.openLive()   Live TV, a channel full screen
     t.page                the Playwright page
   Exit code 0 = all checks passed.
   ============================================================ */
"use strict";
const path = require("path");
const fs = require("fs");
const DIR = path.join(__dirname, "scenarios"), SHOTS = path.join(__dirname, "shots");
const names = fs.readdirSync(DIR).filter(function (f) { return /\.js$/.test(f); }).map(function (f) { return f.replace(/\.js$/, ""); }).sort();
const args = process.argv.slice(2);
if (args.includes("--list")) { console.log(names.join("\n")); process.exit(0); }
const urlArg = args.filter(function (a) { return /^https?:/.test(a); })[0];
const want = args.filter(function (a) { return !/^https?:|^--/.test(a); });
const run = want.length ? want : ["basics"];
for (const n of run) if (names.indexOf(n) < 0) { console.error("no scenario '" + n + "'. There are: " + names.join(", ")); process.exit(2); }
let chromium;
try { ({ chromium } = require("playwright")); } catch (e) { console.error("The 'playwright' package is needed: npm i playwright"); process.exit(2); }
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
const K = { OK: 13, BACK: 10009, LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, GUIDE: 458, INFO: 457, CH_LIST: 10073, CH_UP: 427, CH_DOWN: 428, PREV_CH: 10190, PLAYPAUSE: 10252 };

(async function () {
    // DEVTV_BROWSER=chrome: the installed Google Chrome (CI), which plays H.264; otherwise Playwright's own Chromium
    const browser = await chromium.launch(Object.assign({ args: ["--autoplay-policy=no-user-gesture-required"] }, process.env.DEVTV_BROWSER ? { channel: process.env.DEVTV_BROWSER } : {}));
    let failed = 0;
    const report = { at: new Date().toISOString(), scenarios: [] };
    for (const name of run) {
        const rec = { name: name, checks: [], shots: [], errors: [] };
        report.scenarios.push(rec);
        console.log("\n== " + name);
        const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
        const errors = [];
        page.on("pageerror", function (e) { errors.push(e.message); });
        page.on("console", function (m) { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
        const t = {
            page: page, K: K, sleep: sleep,
            ok: function (cond, what) { console.log((cond ? "  ok   " : "  FAIL ") + what); rec.checks.push({ ok: !!cond, text: what }); if (!cond) failed++; },
            key: async function (code, wait) { await page.evaluate(function (c) { DEVTV.press(c); }, code); await sleep(wait || 350); },
            shot: function (n) { rec.shots.push(name + "-" + n + ".png"); return page.screenshot({ path: path.join(SHOTS, name + "-" + n + ".png") }); },
            state: function () { return page.evaluate(function () { const v = document.getElementById("devtv-av"); return {
                platform: TV.PLATFORM, tizen: TV.TIZEN, tab: TV.shell.current(), osd: TV.osd.isOpen(), list: !!document.querySelector("#osd.has-list"),
                guide: document.body.classList.contains("in-guide"), av: webapis.avplay.getState(), channels: TV.data.channelsIn("all").length, playing: !!(v && !v.paused && v.currentTime > 0) }; }); },
            openLive: async function () {
                await page.evaluate(function () { TV.shell.go("live", true); });
                await sleep(1200);
                await t.key(K.DOWN, 300);                       // from the categories to the channel cards (nothing when already there)
                await t.key(K.OK, 600);                         // OK on a channel: full screen
                for (let i = 0; i < 30 && !(await t.state()).playing; i++) await sleep(500);
            }
        };
        await page.goto(urlArg || "http://localhost:8080/?reset=1");
        for (let i = 0; i < 40; i++) { await sleep(500); try { if ((await t.state()).channels > 0) break; } catch (e) {} }
        await sleep(1500);
        try { await require(path.join(DIR, name)).run(t); } catch (e) { t.ok(false, "the scenario stopped: " + e.message); }
        t.ok(errors.length === 0, "no errors in the page" + (errors.length ? ": " + errors.slice(0, 3).join(" | ") : ""));
        await page.close();
    }
    await browser.close();
    report.failed = failed;
    fs.writeFileSync(path.join(SHOTS, "report.json"), JSON.stringify(report, null, 2));      // for tools/devtv/report.js (the report on GitHub)
    console.log(failed ? "\n" + failed + " check(s) failed. Screenshots: " + SHOTS : "\nall good. Screenshots: " + SHOTS);
    process.exit(failed ? 1 : 0);
})().catch(function (e) { console.error(e); process.exit(2); });
