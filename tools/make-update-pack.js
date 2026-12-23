/* The update TVs download by themselves (app/js/updater.js), lighter (#163).

   A downloaded version is kept in the page's storage: 5.2 million characters at most on Chromium, shared with the
   favorites and the settings. Versions before 2.4 keep the files as they come, comments included (5.1 million
   characters for 2.4.2: refused, "not enough space on the screen", crash report #319); later ones take the comments
   out (4 million).

   Run in the public repository once the release's files are made (the packages keep the readable files), by
   tools/push-update.sh, which sends it in two times:
       node tools/make-update-pack.js [folder of the repository] [--files]
   (2.4.6) GitHub goes on giving a changed file's old text for some 5 minutes: a TV that updated right then got new and
   old files together (seen at 2.4.5: version 2.4.5 with 2.4.4's app.js). So each version's light files have a name of
   their own (app.2-4-6.min.js), --files writes them without naming them in version.json yet, and version.json, sent
   later, says what each file must be (sums), which js/updater.js checks.
   Writes, in app/js: each script without its comments (<name>.min.js), the seven languages in one file
   (langs.min.js: each English text once, not seven times), and app/version.json naming them. The styles keep their
   names: js/boot.js turns the installed ones off by their name. Every file is read again and compared before
   anything is written. */
"use strict";
const fs = require("fs"), path = require("path"), vm = require("vm");
const ROOT = path.resolve(process.argv[2] || path.join(__dirname, ".."));
const APP = path.join(ROOT, "app"), read = (p) => fs.readFileSync(path.join(APP, p), "utf8");

// the same function the screens use (app/js/updater.js slimText)
const up = read("js/updater.js"), from = up.indexOf("    function slimText"), to = up.indexOf("    function slim(bundle)");
if (from < 0 || to < 0) throw new Error("slimText not found in app/js/updater.js");
const slimText = vm.runInNewContext("(" + up.slice(from, to).trim() + ")");
const sf = up.indexOf("    function sumOf"), st = up.indexOf("    /* sumOf's end */");
if (sf < 0 || st < 0) throw new Error("sumOf not found in app/js/updater.js");
const sumOf = vm.runInNewContext("(" + up.slice(sf, st).trim() + ")");
const FILES_ONLY = process.argv.includes("--files");

const v = JSON.parse(read("version.json"));
if (v.scripts.some((s) => /\.min\.js$/.test(s))) throw new Error("app/version.json already names the light files: run tools/make-build.py first");

const EXT = "." + String(v.version).replace(/[^\d]+/g, "-") + ".min.js";      // app.2-4-6.min.js

// ---------- the languages ----------
const langs = v.scripts.filter((s) => /^js\/lang-\w+\.js$/.test(s)), tables = {};
langs.forEach((s) => {
    const w = {};
    vm.runInNewContext(read(s), { window: w });
    const names = Object.keys(w);
    if (names.length !== 1 || !/^TV_LANG_[A-Z]+$/.test(names[0])) throw new Error(s + " gives " + names.join(", "));
    tables[names[0]] = w[names[0]];
});
const keys = [], at = new Map();
Object.values(tables).forEach((t) => Object.keys(t).forEach((k) => { if (!at.has(k)) { at.set(k, keys.length); keys.push(k); } }));
const js = (x) => JSON.stringify(x).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
const packed = "(function (w) {\nvar K = " + js(keys) + ";\n" +
    "function L(a) { var o = {}, i; for (i = 0; i < a.length; i++) if (a[i] !== 0) o[K[i]] = a[i]; return o; }\n" +
    Object.keys(tables).map((n) => "w." + n + " = L(" + js(keys.map((k) => Object.prototype.hasOwnProperty.call(tables[n], k) ? tables[n][k] : 0)) + ");\n").join("") + "})(window);\n";
{
    const w = {};
    vm.runInNewContext(slimText(packed, false), { window: w });
    Object.keys(tables).forEach((n) => {
        const a = Object.keys(tables[n]), b = Object.keys(w[n] || {});
        if (a.length !== b.length || a.some((k) => tables[n][k] !== w[n][k])) throw new Error(n + " is not the same once packed");
    });
}

// ---------- the scripts ----------
// (2.5) "scripts" is a TV's list, "phone_scripts" the whole one (the files only phones and computers load, tools/make-build.py PHONE_ONLY)
const out = {}, scripts = [], phone = [], phoneAll = v.phone_scripts || v.scripts;
const named = {};
phoneAll.concat(v.scripts).forEach((s) => {
    if (named[s] !== undefined) return;
    if (langs.indexOf(s) >= 0) { out["js/langs" + EXT] = packed; named[s] = "js/langs" + EXT; return; }
    if (/\.local\./.test(s)) { named[s] = s; return; }              // only there on the maker's computer
    const name = s.replace(/\.js$/, EXT), text = slimText(read(s), false) + "\n";
    new vm.Script(text, { filename: name });
    out[name] = text;
    named[s] = name;
});
const mapList = (list, into) => list.forEach((s) => { if (langs.indexOf(s) >= 0 && s !== langs[0]) return; into.push(named[s]); });
mapList(v.scripts, scripts);
mapList(phoneAll, phone);

if (!FILES_ONLY) fs.readdirSync(path.join(APP, "js")).filter((f) => /\.min\.js$/.test(f)).forEach((f) => { if (!out["js/" + f]) fs.unlinkSync(path.join(APP, "js", f)); });
Object.keys(out).forEach((p) => fs.writeFileSync(path.join(APP, p), out[p]));
const sums = {};
phone.concat(scripts).concat(v.styles).filter((p) => !/\.local\./.test(p)).forEach((p) => { sums[p] = sumOf(out[p] || read(p)); });
const nv = Object.assign({}, v, { scripts, phone_scripts: phone, sums });
if (!FILES_ONLY) fs.writeFileSync(path.join(APP, "version.json"), JSON.stringify(nv, null, 1) + "\n");

const kept = (list, slim) => { const files = {}; list.filter((p) => !/\.local\./.test(p)).forEach((p) => { const t = out[p] || read(p); files[p] = slim ? slimText(t, /\.css$/.test(p)) : t; }); return JSON.stringify({ files, body: v.body, scripts: list }).length; };
console.log("update " + v.version + ": " + Object.keys(out).length + " light files, " + keys.length + " texts in " + langs.length + " languages");
console.log("kept on a screen: " + kept(v.scripts.concat(v.styles), true) + " -> " + kept(scripts.concat(v.styles), true) + " characters; before 2.4: " +
    kept(v.scripts.concat(v.styles), false) + " -> " + kept(scripts.concat(v.styles), false) + " (limit about 5200000)");
