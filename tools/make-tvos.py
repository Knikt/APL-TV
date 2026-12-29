"""Builds APL TV for Apple TV (tvos/): an .ipa to install with Sideloadly or Xcode. On a Mac, with Xcode and its tvOS platform.

    python3 tools/make-tvos.py              your own Apple TV: your keys, fonts and sounds (never publish it)
    python3 tools/make-tvos.py --release    the package for GitHub Releases: no personal file
    python3 tools/make-tvos.py --sim        builds for the simulator, installs it in the one that is open and starts it
    python3 tools/make-tvos.py --host       tvos/build/host: the helper alone, on this Mac (tvos/tests/node-check.js)
    python3 tools/make-tvos.py --into DIR   only the files: the page, the helper (what Xcode runs at each build)

The .ipa (dist/apl-tv-vX.Y.Z-tvos.ipa, or -tvos-personal.ipa for your own) is not signed: Sideloadly signs it with your Apple Account. With Xcode: open
tvos/APLTV.xcodeproj, choose your team under Signing & Capabilities and your Apple TV at the top, then Run.

The app is the same code as on every other screen (app/), shown by tvOS's own WebKit, which Apple keeps for itself: this app
can never be on the App Store. The helper is app/service/service.js as it is.
"""
import json, os, plistlib, re, shutil, subprocess, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
A = os.path.join(ROOT, "app")
TV = os.path.join(ROOT, "tvos")
BUILD = os.path.join(TV, "build")
release = "--release" in sys.argv
version = re.search(r'<widget[^>]*\sversion="([^"]+)"', open(os.path.join(A, "config.xml"), encoding="utf-8").read()).group(1)

# as tools/make-android.py: what other screens' packages are made of, and the light copies of the scripts (the whole ones, here
# with the app, are what those are made from, and never late on them)
SKIP_TOP = {"config.xml", "service", "version.json", ".manifest.tmp", "author-signature.xml", "signature1.xml", "update.json", "update.sig", "update-fire.json", "update-fire.sig"}
def skip(rel):
    if rel.split("/")[0] in SKIP_TOP or rel.endswith((".wgt", ".min.js")) or os.path.basename(rel) == ".DS_Store":
        return True
    if rel in ("js/keys.local.js", "js/dev.local.js", "js/keys.example.js", "3d/store.bin"):
        return True
    # SF Pro (Apple's license) and the sounds stay out of what is published
    return release and ((rel.startswith("fonts/") and rel.lower().endswith((".otf", ".ttf"))) or (rel.startswith("sounds/") and not rel.endswith((".css", ".md", ".txt"))))

def files(into):
    app = os.path.join(into, "app")
    shutil.rmtree(app, ignore_errors=True)
    for base, _, names in os.walk(A):
        for f in names:
            src = os.path.join(base, f)
            rel = os.path.relpath(src, A).replace(os.sep, "/")
            if skip(rel):
                continue
            dst = os.path.join(app, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copyfile(src, dst)
    html = open(os.path.join(A, "index.html"), encoding="utf-8").read()
    html = re.sub(r'\s*<!-- Samsung API[^>]*-->\s*<script src="\$WEBAPIS/webapis/webapis\.js"></script>', "", html)
    if "$WEBAPIS" in html:
        sys.exit("index.html: Samsung's script line was not found, update tools/make-tvos.py")
    open(os.path.join(app, "index.html"), "w", encoding="utf-8", newline="\n").write(html)
    for name in re.findall(r'"(js/[^"]+\.js)"', open(os.path.join(A, "js", "build.js"), encoding="utf-8").read()):
        if ".local." not in name and not os.path.exists(os.path.join(app, name)):
            sys.exit("js/build.js: " + name + " is not in app/, run tools/make-build.py")
    keys = os.path.join(A, "js", "keys.example.js" if release else "keys.local.js")
    shutil.copyfile(keys if os.path.exists(keys) else os.path.join(A, "js", "keys.example.js"), os.path.join(app, "js", "keys.local.js"))
    dev = os.path.join(A, "js", "dev.local.js")
    if "--dev" in sys.argv and not release and os.path.exists(dev):
        shutil.copyfile(dev, os.path.join(app, "js", "dev.local.js"))
    else:
        open(os.path.join(app, "js", "dev.local.js"), "w", encoding="utf-8", newline="\n").write("/* release build */\n")
    helper = os.path.join(into, "helper")
    shutil.rmtree(helper, ignore_errors=True)
    shutil.copytree(os.path.join(TV, "helper"), helper, ignore=shutil.ignore_patterns(".DS_Store"))
    shutil.copyfile(os.path.join(A, "service", "service.js"), os.path.join(helper, "service.js"))
    os.makedirs(os.path.join(into, "page"), exist_ok=True)
    shutil.copyfile(os.path.join(TV, "page", "bridge.js"), os.path.join(into, "page", "bridge.js"))
    p = os.path.join(into, "Info.plist")
    if os.path.exists(p):
        with open(p, "rb") as f: o = plistlib.load(f)
        o["CFBundleShortVersionString"] = o["CFBundleVersion"] = version
        with open(p, "wb") as f: plistlib.dump(o, f, fmt=plistlib.FMT_BINARY)

def xcode(config, where, *more):
    log = os.path.join(BUILD, "xcode.log")
    os.makedirs(BUILD, exist_ok=True)
    with open(log, "w") as f:
        ok = subprocess.call(["xcodebuild", "-project", os.path.join(TV, "APLTV.xcodeproj"), "-scheme", "APLTV", "-configuration", config, "-destination", where, "-derivedDataPath", BUILD,
                              "APLTV_FILES=" + " ".join(a for a in sys.argv[1:] if a in ("--release", "--dev")), *more, "build"], stdout=f, stderr=subprocess.STDOUT) == 0
    if not ok:
        print("\n".join(l for l in open(log, errors="replace").read().splitlines() if "error:" in l) or "see the log")
        sys.exit("Xcode could not build it: " + log)

if "--into" in sys.argv:
    files(sys.argv[sys.argv.index("--into") + 1])
elif "--host" in sys.argv:
    os.makedirs(BUILD, exist_ok=True)
    subprocess.check_call(["clang", "-fobjc-arc", "-O2", "-Wall", os.path.join(TV, "tests", "host.m"), os.path.join(TV, "Sources", "APLNode.m"), "-framework", "Foundation", "-framework", "JavaScriptCore",
                           "-framework", "Network", "-framework", "Security", "-lz", "-o", os.path.join(BUILD, "host")])
    print(os.path.join(BUILD, "host"))
elif "--sim" in sys.argv:
    on = [d for r, l in json.loads(subprocess.check_output(["xcrun", "simctl", "list", "devices", "booted", "-j"]))["devices"].items() if "tvOS" in r for d in l]
    if not on:
        sys.exit("open an Apple TV in the Simulator first (Xcode > Open Developer Tool > Simulator)")
    xcode("Debug", "id=" + on[0]["udid"])
    app = os.path.join(BUILD, "Build", "Products", "Debug-appletvsimulator", "APLTV.app")
    subprocess.check_call(["xcrun", "simctl", "install", on[0]["udid"], app])
    if "--no-start" not in sys.argv:
        subprocess.check_call(["xcrun", "simctl", "launch", on[0]["udid"], "com.knikt.apltv.tvos"])
else:
    xcode("Release", "generic/platform=tvOS", "CODE_SIGNING_ALLOWED=NO")
    out, pay = os.path.join(ROOT, "dist", "apl-tv-v%s-tvos%s.ipa" % (version, "" if release else "-personal")), os.path.join(BUILD, "ipa")
    shutil.rmtree(pay, ignore_errors=True)
    os.makedirs(os.path.join(pay, "Payload")); os.makedirs(os.path.dirname(out), exist_ok=True)
    if os.path.exists(out): os.remove(out)
    shutil.copytree(os.path.join(BUILD, "Build", "Products", "Release-appletvos", "APLTV.app"), os.path.join(pay, "Payload", "APLTV.app"), symlinks=True)
    subprocess.check_call(["zip", "-qry", out, "Payload"], cwd=pay)
    print("%s  %.1f MB  APL TV %s" % (out, os.path.getsize(out) / 1e6, version))
    if not release: print("For your own Apple TV: it holds your keys (--release for a package to publish).")
