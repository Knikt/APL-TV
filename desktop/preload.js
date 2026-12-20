/* What the page knows about the computer it runs on (js/core.js TV.DESKTOP), and the few things it may ask */
"use strict";
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("APLDesktop", {
    platform: process.platform,                  // linux, win32, darwin
    steamDeck: process.platform === "linux" && /steamdeck|jupiter|galileo/i.test(String(process.env.SteamDeck || "") + " " + String(process.env.HOSTNAME || "")),
    // Steam running (the Steam Deck, a PC with Steam): its keyboard can be opened
    steam: !!(process.env.SteamAppId || process.env.SteamGameId || process.env.STEAM_COMPAT_CLIENT_INSTALL_PATH || process.env.SteamDeck || process.platform === "linux"),
    // a Steam Deck, LCD ("Jupiter") or OLED ("Galileo"), from its board's name (js/account.js names the screen with it)
    deck: (() => { try { return /jupiter|galileo/i.test(require("fs").readFileSync("/sys/class/dmi/id/product_name", "utf8")); } catch (e) { return false; } })(),
    // the Steam Deck OLED (its board is "Galileo"; the LCD one "Jupiter")
    oled: (() => { try { return /galileo/i.test(require("fs").readFileSync("/sys/class/dmi/id/product_name", "utf8")); } catch (e) { return false; } })(),
    steamKeyboard: () => ipcRenderer.send("apl:steam-keyboard"),
    fullscreen: (on) => ipcRenderer.send("apl:fullscreen", on),
    minimize: () => ipcRenderer.send("apl:minimize"),
    copy: (text) => ipcRenderer.send("apl:copy", String(text)),
    // (2.1) the name a server's streams are asked with ("" = APL TV's own again), js/player.js deskUa
    userAgent: (origin, ua) => ipcRenderer.send("apl:ua", String(origin || ""), String(ua || "")),
    // (2.4, #96, #122) VLC or mpv of the computer (js/external.js): which are there, and a video handed to one
    players: () => ipcRenderer.invoke("apl:players"),
    openPlayer: (o) => ipcRenderer.send("apl:open-player", o),
    quit: () => ipcRenderer.send("apl:quit")
});
