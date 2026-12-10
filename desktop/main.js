/* APL TV for Linux, Windows and macOS (Electron).
   The same page as on the TVs (www/, copied from app/ by build.js), its helper (app/service/service.js: guides,
   torrents, subtitles, the phone page) running inside the app, and the window made for a big screen:
   full screen by default (F11 or Alt+Enter to leave it), the mouse hidden while the remote, a gamepad or the
   keyboard is used. */
"use strict";
const { app, BrowserWindow, Menu, ipcMain, shell, session, clipboard } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");

// The helper knows it is not on a TV: no Tizen self-update (a computer gets its whole new version)
global.APLTV_PLATFORM = "Desktop " + process.platform;
const WWW = path.join(__dirname, "www");

app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
// Hardware video decoding where the computer has it (Steam Deck: VA-API)
app.commandLine.appendSwitch("enable-features", "VaapiVideoDecoder,VaapiVideoDecodeLinuxGL,PlatformHEVCDecoderSupport");
app.commandLine.appendSwitch("ignore-gpu-blocklist");
// A movie's audio languages (an .mkv or .mp4 with French and English): Chromium lists them only with this
app.commandLine.appendSwitch("enable-blink-features", "AudioVideoTracks");
if (process.argv.includes("--apl-debug")) app.commandLine.appendSwitch("remote-debugging-port", "9223");

if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null;
/* Linux (SteamOS, a Steam Deck's desktop, any distribution): APL TV in the system's own application menu, with its
   icon and its window recognised (taskbar, Alt+Tab), and so in Steam's "Add a Non-Steam Game" list for Game Mode.
   Written at each start only when missing or when the app was moved (its path in Exec). */
function linuxMenuEntry() {
    // (2.0) the Flatpak brings its own entry (packaging/flatpak), and cannot write in your home folder
    if (process.platform !== "linux" || process.env.FLATPAK_ID) return;
    try {
        const share = path.join(os.homedir(), ".local", "share"), apps = path.join(share, "applications");
        const icons = path.join(share, "icons", "hicolor", "512x512", "apps"), file = path.join(apps, "apl-tv.desktop");
        const exec = process.env.APPIMAGE || process.execPath;
        const body = ["[Desktop Entry]", "Type=Application", "Version=1.0", "Name=APL TV", "GenericName=TV, Movies and Series",
            "GenericName[fr]=TV, films et séries", "Comment=Your playlists, live TV, guide, movies and series",
            "Comment[fr]=Tes playlists, la TV en direct, le guide, les films et les séries",
            "Exec=\"" + exec + "\" %U", "Icon=apl-tv", "Terminal=false", "Categories=AudioVideo;Video;TV;Player;",
            "Keywords=IPTV;TV;Live;Guide;Movies;Series;Stremio;Xtream;M3U;", "StartupWMClass=APL TV", "StartupNotify=true", ""].join("\n");
        if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === body) return;
        fs.mkdirSync(apps, { recursive: true }); fs.mkdirSync(icons, { recursive: true });
        fs.copyFileSync(path.join(WWW, "icon.png"), path.join(icons, "apl-tv.png"));
        fs.writeFileSync(file, body);
        require("child_process").execFile("update-desktop-database", [apps], () => {});
        console.log("menu entry: " + file);
    } catch (e) { console.error("menu entry: " + e.message); }
}

/* Windows: APL TV in the Start menu, with its icon, and its window grouped as itself on the taskbar (pinned, it stays
   APL TV). Written at each start only when missing or when the app was moved; never when run from the sources. */
function windowsMenuEntry() {
    if (process.platform !== "win32" || process.defaultApp) return;
    try {
        app.setAppUserModelId("com.knikt.apltv");
        const lnk = path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs", "APL TV.lnk");
        let cur = null;
        try { cur = shell.readShortcutLink(lnk); } catch (e) {}
        if (cur && cur.target === process.execPath) return;
        shell.writeShortcutLink(lnk, cur ? "replace" : "create", { target: process.execPath, description: "APL TV", appUserModelId: "com.knikt.apltv", icon: process.execPath, iconIndex: 0 });
        console.log("start menu: " + lnk);
    } catch (e) { console.error("start menu: " + e.message); }
}

function startHelper() {
    try {
        const svc = require(path.join(WWW, "service", "service.js"));
        svc.onStart();
    } catch (e) { console.error("helper: " + (e && e.stack || e)); }
}

function createWindow() {
    win = new BrowserWindow({
        width: 1280, height: 720, minWidth: 640, minHeight: 360,
        fullscreen: !process.argv.includes("--window"),
        backgroundColor: "#000000", title: "APL TV", autoHideMenuBar: true, show: false,
        icon: path.join(WWW, "icon.png"),
        webPreferences: {
            preload: path.join(__dirname, "preload.js"),
            // the preload reads which Steam Deck it is (/sys): not sandboxed; the page itself has no Node
            contextIsolation: true, nodeIntegration: false, sandbox: false,
            // As on the TVs: a provider's answers are read whatever its CORS headers (the page is APL TV's own files)
            webSecurity: false,
            backgroundThrottling: false
        }
    });
    // (2.0) a Mac keeps its menu bar: without it, Cmd+C and Cmd+V would not copy or paste in a text field
    Menu.setApplicationMenu(process.platform === "darwin" ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { label: "View", submenu: [{ role: "togglefullscreen" }] }, { role: "windowMenu" }]) : null);
    win.once("ready-to-show", () => win.show());
    win.loadFile(path.join(WWW, "index.html"));
    // Links meant for a browser (Ko-fi, GitHub…) open in the computer's browser, never inside APL TV
    win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: "deny" }; });
    win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith("file:")) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
    win.webContents.on("before-input-event", (e, input) => {
        if (input.type !== "keyDown") return;
        if (input.key === "F11" || (input.key === "Enter" && input.alt)) { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
        if ((input.control || input.meta) && input.key.toLowerCase() === "q") { e.preventDefault(); app.quit(); }   // Ctrl+Q: quit
        if (input.key === "F12" && process.argv.includes("--apl-debug")) win.webContents.toggleDevTools();
    });
    win.on("closed", () => { win = null; });
}

ipcMain.on("apl:fullscreen", (e, on) => { if (win) win.setFullScreen(on === undefined ? !win.isFullScreen() : !!on); });
ipcMain.on("apl:quit", () => app.quit());
// Steam's own on-screen keyboard (the Steam Deck): what it types reaches the window as keys
ipcMain.on("apl:steam-keyboard", () => { shell.openExternal("steam://open/keyboard").catch(() => {}); });
ipcMain.on("apl:minimize", () => { if (win) win.minimize(); });
// (2.0, n°30) text the page copies (the list of your addons): the page itself may not write to the clipboard
ipcMain.on("apl:copy", (e, text) => { if (typeof text === "string" && text.length <= 100000) clipboard.writeText(text); });

/* (2.1) A server that only lets some players in (core.js remembered which name it lets in, or you gave one in the
   playlist's settings): its streams are asked with that name, as Samsung's and Android's players do. The page names
   the server before it plays (js/player.js deskUa); a server it sends the player on to (a redirect) gets the same
   name. Nothing is changed for the other servers; the hook is set only once a name is given. */
const uaOfHost = new Map();
let uaHooked = false;
function hostKey(u) { try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(u) ? u : "http://" + u).host.toLowerCase(); } catch (e) { return ""; } }
function hookUa() {
    if (uaHooked) return;
    uaHooked = true;
    const wr = session.defaultSession.webRequest, filter = { urls: ["http://*/*", "https://*/*"] };
    wr.onBeforeSendHeaders(filter, (d, cb) => {
        const ua = uaOfHost.get(hostKey(d.url));
        if (ua) d.requestHeaders["User-Agent"] = ua;
        cb({ requestHeaders: d.requestHeaders });
    });
    wr.onBeforeRedirect(filter, (d) => {
        const ua = uaOfHost.get(hostKey(d.url)), to = hostKey(d.redirectURL || "");
        if (ua && to && !uaOfHost.has(to)) uaOfHost.set(to, ua);
    });
}
ipcMain.on("apl:ua", (e, origin, ua) => {
    const h = hostKey(String(origin || ""));
    if (!h || h.length > 300) return;
    if (typeof ua === "string" && ua && ua.length <= 300 && !/[\r\n]/.test(ua)) { uaOfHost.set(h, ua); hookUa(); }
    else uaOfHost.delete(h);
});

app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(() => {
    // Only what the page asks for, nothing more (no camera, no location…)
    session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(perm === "fullscreen" || perm === "media" && false));
    // (2.0, n°128) a backup file (Settings, Move to Another Screen): straight to Downloads, with no dialog to answer
    // (a remote, a gamepad or a Steam Deck in its game mode cannot use one); a file of the same name is kept
    session.defaultSession.on("will-download", (e, item) => {
        const dir = app.getPath("downloads"), name = String(item.getFilename() || "APL TV.apltv.json").replace(/[\\/:*?"<>|]/g, "_");
        let p = path.join(dir, name), i = 1;
        while (fs.existsSync(p)) p = path.join(dir, name.replace(/(\.apltv)?\.json$/i, "") + " (" + (i++) + ").apltv.json");
        item.setSavePath(p);
    });
    startHelper();
    linuxMenuEntry();
    windowsMenuEntry();
    createWindow();
});
app.on("window-all-closed", () => app.quit());
/* Closed (its window, the system, a restart from SSH): the page first notes that it was left on purpose, so the next
   start shows no "Oops! APL TV stopped" */
let quitting = false;
app.on("before-quit", (e) => {
    if (quitting || !win || win.isDestroyed()) return;
    e.preventDefault();
    quitting = true;
    const done = () => app.quit();
    const t = setTimeout(done, 1500);
    win.webContents.executeJavaScript("window.TV && TV.blackbox && TV.blackbox.end('quit'), 1").catch(() => {}).finally(() => { clearTimeout(t); done(); });
});
// stopped by the system: the same note, then out at once (its other processes may be stopped already)
["SIGTERM", "SIGINT", "SIGHUP"].forEach((s) => process.on(s, () => {
    quitting = true;
    const out = () => app.exit(0);
    setTimeout(out, 800);
    if (win && !win.isDestroyed()) win.webContents.executeJavaScript("window.TV && TV.blackbox && TV.blackbox.end('quit'), 1").catch(() => {}).finally(out);
    else out();
}));
