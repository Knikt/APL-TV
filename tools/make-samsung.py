"""(2.5.7) APL TV's package for Samsung's TV Seller Office (the Samsung TV App Store).

    python tools/make-samsung.py [--no-torrents] [--tizen4] [--profile name] [--unsigned] [--out dir] [--no-package]
        -> dist/apl-tv-v<version>-samsung-store[-tizen4][-no-torrents].wgt

The same app as the GitHub package (app/), on a copy (tools/store_variant.py):
  - package APLSuiteTV, app APLSuiteTV.TV, helper APLSuiteTV.Helper (exactly 10 characters before the dot);
  - no personal file (your keys, SF Pro, the sounds), updated by the store only;
  - config.xml asks for tvinfo: the TV's Voice Guide setting (js/voiceguide.js), asked by Samsung for the United States.
--tizen4: for the TVs of 2018 to 2020 (Tizen 4.0 to 5.5, tools/make-tizen4.py). Without it: Tizen 6.0 and newer.

Signed by Tizen Studio (TIZEN_CLI, or C:/tizen-studio/tools/ide/bin/tizen.bat) with a certificate profile of this PC, named
with --profile and never guessed: the author's certificate has to stay the same for every later version in the store.
--unsigned: the package before its signature, for a test or to sign it later (its name ends with -unsigned).
"""
import json, os, re, shutil, subprocess, sys, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import store_variant                                                                        # noqa: E402
import importlib.util                                                                       # noqa: E402

ROOT = os.path.abspath(os.path.join(HERE, ".."))
A = os.path.join(ROOT, "app")
OLD, NEW = "APLTVMedia", "APLSuiteTV"
TVINFO = "http://developer.samsung.com/privilege/tvinfo"


def arg(name, default):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


no_torrents, tizen4 = "--no-torrents" in sys.argv, "--tizen4" in sys.argv
profile, unsigned_only = arg("--profile", ""), "--unsigned" in sys.argv
if not profile and not unsigned_only and "--no-package" not in sys.argv:
    raise SystemExit("--profile <the certificate profile of Tizen Studio for the store>, or --unsigned")
out = os.path.abspath(arg("--out", os.path.join(ROOT, "dist")))
work = os.path.join(out, "samsung-store")
shutil.rmtree(work, ignore_errors=True)
os.makedirs(work)
SKIP = {"js/keys.local.js", "js/dev.local.js", "js/keys.example.js", "js/store3d.room.js", "js/downloads.js", ".manifest.tmp",
        "author-signature.xml", "signature1.xml"}


def skip(rel):
    if rel in SKIP or rel.endswith(".wgt") or rel.startswith("3d/") or rel.startswith("sounds/"):
        return True
    return rel.startswith("fonts/") and rel.lower().endswith((".otf", ".ttf"))             # SF Pro (Apple's license)


for base, _dirs, files in os.walk(A):
    for f in files:
        rel = os.path.relpath(os.path.join(base, f), A).replace("\\", "/")
        if skip(rel):
            continue
        dst = os.path.join(work, rel)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(os.path.join(base, f), dst)
shutil.copy2(os.path.join(A, "js", "keys.example.js"), os.path.join(work, "js", "keys.local.js"))
store_variant.mark(work, "samsung", no_torrents)

# ---- config.xml: the Voice Guide's setting, the store's ids, Tizen 4.0 when asked
cfg = os.path.join(work, "config.xml")
xml = open(cfg, encoding="utf-8").read()
version = re.search(r'<widget[^>]*\sversion="([^"]+)"', xml).group(1)
last = '<tizen:privilege name="http://developer.samsung.com/privilege/avplay"/>'
if xml.count(last) != 1:
    raise SystemExit("config.xml: the avplay privilege was not found, update tools/make-samsung.py")
xml = xml.replace(last, last + '\n    <tizen:privilege name="' + TVINFO + '"/>')
about = ", in the style of APL Launcher.</description>"           # the store's page names no other app
if xml.count(about) != 1:
    raise SystemExit("config.xml: the description changed, update tools/make-samsung.py")
xml = xml.replace(about, ".</description>")
if tizen4:
    spec = importlib.util.spec_from_file_location("make_tizen4", os.path.join(HERE, "make-tizen4.py"))
    t4 = importlib.util.module_from_spec(spec); spec.loader.exec_module(t4)
    xml = t4.legacy(xml)
open(cfg, "w", encoding="utf-8", newline="\n").write(xml)
changed = store_variant.ids(work, [(OLD, NEW)])
xml = open(cfg, encoding="utf-8").read()
for want in ('id="APLSuiteTV.TV" package="APLSuiteTV"', '<tizen:service id="APLSuiteTV.Helper"', TVINFO):
    if want not in xml:
        raise SystemExit("config.xml: %s is missing" % want)
print("APL TV", version, "for Samsung's store:", ("Tizen 4.0" if tizen4 else "Tizen 6.0"), "and newer" + (", no torrents" if no_torrents else ""), "(%d files with its ids)" % changed, "->", work)
if "--no-package" in sys.argv:
    sys.exit(0)

# ---- zip, sign, check
name = "apl-tv-v%s-samsung-store%s%s" % (version, "-tizen4" if tizen4 else "", "-no-torrents" if no_torrents else "")
unsigned = os.path.join(out, name + "-unsigned.wgt")
with zipfile.ZipFile(unsigned, "w", zipfile.ZIP_DEFLATED) as z:
    for base, _dirs, files in os.walk(work):
        for f in sorted(files):
            p = os.path.join(base, f)
            z.write(p, os.path.relpath(p, work).replace("\\", "/"))
shutil.rmtree(work)
if unsigned_only:
    print("package, not signed:", unsigned, os.path.getsize(unsigned), "bytes")
    sys.exit(0)
tizen = os.environ.get("TIZEN_CLI") or "C:/tizen-studio/tools/ide/bin/tizen.bat"
signed = os.path.join(out, name + "-signing")
shutil.rmtree(signed, ignore_errors=True)
os.makedirs(signed)
r = subprocess.run([tizen, "package", "-t", "wgt", "-s", profile, "-o", signed, "--", unsigned], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
made = [f for f in os.listdir(signed) if f.endswith(".wgt")]
names = zipfile.ZipFile(os.path.join(signed, made[0])).namelist() if made else []
if "author-signature.xml" not in names or "signature1.xml" not in names:
    shutil.rmtree(signed)
    raise SystemExit("not signed (is there a profile named " + profile + "?), left unsigned: " + unsigned + "\n" + r.stdout[-600:])
final = os.path.join(out, name + ".wgt")
if os.path.exists(final):
    os.remove(final)
shutil.move(os.path.join(signed, made[0]), final)
shutil.rmtree(signed); os.remove(unsigned)
print("package:", final, os.path.getsize(final), "bytes")
