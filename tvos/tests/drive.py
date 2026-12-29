"""Drives APL TV in the Apple TV simulator (a development build: tools/make-tvos.py --sim --no-start).

    python3 tvos/tests/drive.py start                     starts it; its log goes to tvos/build/app.log
    python3 tvos/tests/drive.py "key 40" "wait 0.5" "js TV.VERSION" "shot /tmp/a.png"

key <code> [times]: the remote's key, as the page gets it (js/core.js TV.KEY: arrows 37 to 40, OK 13, Back 10009, Play/Pause
10252). js <code>: its value is printed (a Promise is not waited for). until <seconds> <code>: waits for it to be true.
"""
import json, os, subprocess, sys, time
B = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "build"))
F, ID = os.path.join(B, "drive"), "com.knikt.apltv.tvos"

def sim(*a): return subprocess.run(["xcrun", "simctl"] + list(a), capture_output=True, text=True, env=dict(os.environ, SIMCTL_CHILD_APLTV_DRIVE=F))
def send(line, wait=8):
    n = open(F).read().count("\n")
    with open(F, "a") as f: f.write(line.replace("\n", " ") + "\n")
    end = time.time() + wait
    while time.time() < end:
        for l in open(F + ".out").read().splitlines():
            if l.startswith("%d " % n): return l.split(" ", 1)[1]
        time.sleep(0.03)
    return "(no answer)"

bad = 0
for a in sys.argv[1:]:
    w, _, rest = a.partition(" ")
    if w == "start":
        # (left as with Quit: stopped without a word, the page would offer to send a crash report at its next start)
        if os.path.exists(F) and ID in sim("spawn", "booted", "launchctl", "list").stdout: send('js TV.player.stop(),TV.blackbox&&TV.blackbox.end("quit",function(){}),1', 3); time.sleep(0.5)
        for p in (F, F + ".out", os.path.join(B, "app.log")): open(p, "w").close()
        # (stopped and started in one go, the simulator goes back to its Home screen over the new one)
        if sim("terminate", "booted", ID).returncode == 0: time.sleep(2)
        r = sim("launch", "--stdout=" + os.path.join(B, "app.log"), "--stderr=" + os.path.join(B, "app.log"), "booted", ID)
        print(r.stdout.strip() or r.stderr.strip())
    elif w == "wait": time.sleep(float(rest))
    elif w == "shot": sim("io", "booted", "screenshot", rest)
    elif w == "key":
        c, _, n = rest.partition(" ")
        for _ in range(int(n or 1)): send("key " + c); time.sleep(0.18)
    elif w == "until":
        s, _, code = rest.partition(" "); t = time.time(); v = ""
        while time.time() - t < float(s) and v != "true": v = send("js !!(" + code + ")"); time.sleep(0.1)
        print("%s after %.1f s: %s" % ("yes" if v == "true" else "NO", time.time() - t, code)); bad |= v != "true"
    else: print(send(a))
sys.exit(1 if bad else 0)
