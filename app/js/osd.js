/* ============================================================
   osd.js: full screen, Apple TV style.
   Live: a glass bar with the channel, its programme, the time left and
   the next one. ▲▼ (or CH+ CH-) zap, OK shows the channel list over the
   picture, Back goes back. ⏮ / PRE-CH: the previous channel. With the
   bar shown, ▶ goes to the Subtitles and Audio buttons.
   Movies and episodes: the title at the bottom left, the timeline, the
   Subtitles and Audio buttons above it on the right (▲), Previous and
   Next episode under it (▼). ◀ ▶ on the timeline: the picture pauses and
   a cursor moves (10 s a press, faster when held); it jumps there when
   you stop, or at once with OK; Back cancels. 0-9 jump to 0-90 %.
   Subtitles: the video's own, or found online (chosen by itself only with Find Subtitles Online, 3.9.2),
   with a delay you set while watching. Near the end of an episode, the
   next one is offered (the series' picture, no spoiler); it only starts
   by itself if you turned that on.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, el = TV.el, esc = TV.esc, T = TV.t, D = TV.data, K = TV.KEY;
    var root, shade, bar, list, listClip, clock, numBox, stateBox, errBox, subsBox, popEl, nextEl, skipEl, pauseEl, btEl;
    /* (2.0) A torrent of APL TV's own engine loading: under the spinner, how many people share it and how fast it comes,
       or that nobody shares it (the wheel turned without a word) */
    var btSeen = null, btAsk = false;
    function btWatch() {
        var c = TV.player.current(), u = c && String(c.url || ""), m = /^(http:\/\/[^\/]+:876\d)\/bt\/([0-9a-f]{40})\//i.exec(u || "");
        if (!m || !stateBox.classList.contains("is-on") || !root.classList.contains("is-on")) { btEl.classList.remove("is-on"); if (!m) btSeen = null; return; }
        if (!btSeen || btSeen.url !== u) btSeen = { url: u, at: Date.now(), any: false };
        if (btAsk) return;
        btAsk = true;
        TV.http(m[1] + "/bt/stats", { timeout: 1400 }).then(function (r) {
            btAsk = false;
            var all = []; try { all = JSON.parse(r.text || "[]"); } catch (e) {}
            var t = all.filter(function (x) { return String(x.hash).toLowerCase() === m[2].toLowerCase(); })[0];
            if (!t || !btSeen || btSeen.url !== u || !stateBox.classList.contains("is-on")) return;
            // sources: the people who said which parts they have (addresses being tried, or that answer any torrent, are not)
            var n = t.has != null ? t.has : t.unchoked;
            if (t.pieces) btSeen.any = true;
            var long = Date.now() - btSeen.at > 25000, txt;
            if (!t.pieces && long && !btSeen.any) txt = T("Nobody is sharing this torrent right now. Try another version.");
            else if (!t.pieces) txt = T("Looking for people sharing it…");
            else txt = T("{n} sources", { n: n }) + "  ·  " + T("{n} MB/s", { n: (t.speedKBs / 1024).toFixed(1).replace(".", TV.lang === "en" ? "." : ",") });
            btEl.textContent = txt;
            btEl.classList.add("is-on");
        }, function () { btAsk = false; });
    }
    var mode = null, open = false, hideTimer = null, clockTimer = null;
    var ch = null, ctx = [], prevCh = null, lastLive = null, onClose = null, onZap = null, vlist = null, zapTimer = null;
    var ctxCat = "", cats = null, inCats = false, brow = null;          // (3.8.7) openCats: the category zapped in, its column
    /* (2.2.1) Recall: the channel watched before this one (PRE-CH, ⏮, 0 alone, the bar's first button, the menu).
       Two versions of one channel (4K and HD on one card) count as one channel. */
    function sameChannel(a, b) {
        if (!a || !b) return false;
        if (a.id === b.id) return true;
        function has(x, id) { return !!(x.variants && x.variants.some(function (v) { return v.id === id; })); }
        return has(a, b.id) || has(b, a.id);
    }
    function prevOk() { return !!prevCh && !!ch && !sameChannel(prevCh, ch); }
    function recall() {
        if (!prevOk()) { TV.sound.edge(); TV.toast(T("No channel before this one yet")); return; }
        zapTo(prevCh);
    }
    var vod = null;            // { item, ep, prev, next, title, sub, resumeKey, art }
    var scrub = null, seekTimer = null, saveTimer = null, subTimer = null, tracksDone = false, holdFrom = 0;
    var zone = "track";        // track | trio | icons | tabs | next   (live: live | icons)
    var trioIndex = 1;         // (3.8.7) trioOn: 0 back, 1 play or pause, 2 forward
    var iconIndex = 0, tabIndex = 0, pop = null, subsOn = false;
    var ext = null, extTimer = null, delayMs = 0, os = { state: "idle", list: [] };
    var seen = { ms: 0, at: 0 }, nextShown = false, nextTimer = null, nextLeft = 0;
    var streamQ = null, qFor = null, qAsked = false;   // the stream's own qualities (Quality button), read once it plays
    var tsh = null, tsTarget = null, tsJumpTimer = null, tsPoll = 0;   // timeshift (below)

    function build() {
        root = TV.$("osd");
        root.innerHTML = "";
        shade = el("div", "osd__shade");
        subsBox = el("div", "osd__subs");
        bar = el("div", "osd__bar");
        list = el("div", "osd__list");
        clock = el("div", "osd__clock");
        numBox = el("div", "osd__num glass");
        stateBox = el("div", "osd__state glass", "<div class='osd__spin'></div>");
        errBox = el("div", "osd__err glass");
        popEl = el("div", "osd__pop");
        nextEl = el("div", "osd__nextcard");
        skipEl = el("div", "osd__skip");
        pauseEl = el("div", "osd__pausing");
        btEl = el("div", "osd__bt");
        [pauseEl, shade, subsBox, bar, list, clock, numBox, stateBox, btEl, errBox, popEl, nextEl, skipEl].forEach(function (n) { root.appendChild(n); });
        setInterval(btWatch, 1500);
        if (TOUCHY) buildTouch();
        list.appendChild(el("div", "osd__listhead"));
        listClip = el("div", "osd__listclip");
        list.appendChild(listClip);
        vlist = new TV.VList({ clip: listClip, rowH: 100, viewH: 880, render: function (x) { return prog ? progRow(x) : renderRow(x); }, onFocus: function () { if (prog) progHead(); } });
        TV.epg.onUpdate(function () { if (prog) progLoad(); else if (open && mode === "vod" && vod && vod.near && vb && !scrub) replayTabs(); });
        applySubStyle();
    }
    function renderRow(c) {
        var r = el("div", "crow"), n = TV.epg.now(c), cur = n && n.cur, logo = el("div", "crow__logo");
        TV.logoBox(logo, c);
        if (TV.chNum(c)) r.appendChild(el("div", "crow__num", TV.chNum(c)));
        r.appendChild(logo);
        var txt = el("div", "crow__txt");
        txt.innerHTML = "<div class='crow__name'><span class='crow__nm'>" + esc(c.name) + "</span></div>" +             // (3.8.9) no program known: the name alone, in the middle of its line
            (cur ? "<div class='crow__prog'>" + esc(cur[2]) + "</div><div class='bar crow__bar'><i style='width:" + Math.round(TV.epg.progress(cur) * 100) + "%'></i></div>" : "");
        r.appendChild(txt);
        if (ch && c.id === ch.id) r.appendChild(el("div", "crow__fav", TV.icon("speaker", 26)));
        return r;
    }

    /* The bar stays while you use it (buttons, a menu, the cursor, paused) */
    /* (2.1) a button of the bar pressed with a finger left the focus on the bar's buttons, and the bar never went away
       (Reddit: "the channel UI stays open after pressing its Info button"): the focus there keeps the bar only when it
       was walked to with the keys */
    var ptrAt = 0, keyIn = 0;
    /* (2.4) the focus walked to a button of the bar keeps it only while the keys are still used: a photo of a TCL
       (20/12) showed the bar of a film that plays, never gone, because the focus had stayed on one of its buttons.
       8 s after the last key the bar goes, and its focus goes back to the timeline. The keys that walk to the buttons
       start that timer too (they asked the bar to stay with no timer at all: it never went, seen in the emulator). */
    var KEEP_FOCUS_MS = 8000;
    function focusKeeps() { return zone !== (mode === "live" ? "live" : "track") && keyIn >= ptrAt && Date.now() - keyIn < KEEP_FOCUS_MS; }
    function busy() { return root.classList.contains("has-list") || !!scrub || !!pop || focusKeeps() || (vod && TV.player.state() === "PAUSED") || !!(tsh && tsh.paused) || tsTarget !== null; }
    /* (3.8.11, Reddit: "while watching a movie every few minutes, the information screen will pop-up") What brought the bar
       over a movie, in the log when no key was pressed: a report then says it. 12 times a video at most */
    var whyFor = null, whyN = 0;
    function whyShown(what) {
        if (mode !== "vod" || !vod || Date.now() - Math.max(keyIn, openedAt) < 3000) return;
        if (whyFor !== vod) { whyFor = vod; whyN = 0; }
        if (whyN++ >= 12) return;
        var st = "";
        try { st = String(new Error().stack || "").split("\n").slice(3, 6).map(function (l) { return (/at (?:Object\.|HTML\w+\.)?([\w$.]+)/.exec(l) || ["", "?"])[1]; }).join(" < "); } catch (e) {}
        TV.log(what + " without a key, at " + Math.round(TV.player.position()) + " s (" + (Date.now() - (mouseAt || 0) < 1000 ? "a mouse moved" : Date.now() - ptrAt < 1000 ? "a tap or a click" : st || "?") + ", player " + TV.player.state() + ")");
    }
    function show(ms) {
        stillEnd("bar");
        if (!root.classList.contains("is-shown")) whyShown("bar: shown");
        root.classList.add("is-shown");
        if (skipAside && mode === "vod" && vod && !pip) checkSkip();
        TV.toastRoom();
        clearTimeout(hideTimer);
        /* (2.4) show(0), the bar kept while it is in use (a button walked to, a menu, the cursor): it is asked again
           after 8 s all the same, or a focus left on a button kept it for good (busy() says when it is still in use) */
        hideTimer = setTimeout(hideWhenFree, ms === 0 ? KEEP_FOCUS_MS : ms || 5000);
    }
    // (2.4) busy at the 5 s mark: asked again every 2 s (it gave up before, and the bar stayed until a key)
    function hideWhenFree() {
        if (!open) return;
        if (busy()) { hideTimer = setTimeout(hideWhenFree, 2000); return; }
        var main = mode === "live" ? "live" : "track";
        if (zone !== main && zone !== "skip" && zone !== "next") { zone = main; if (mode === "live") drawLive(); else drawVod(); }
        root.classList.remove("is-shown"); unfolded = false;
    }
    function hideBar() { unfolded = false; clearTimeout(hideTimer); root.classList.remove("is-shown"); }
    /* (2.4.3, Reddit d3lf05: "after Next Episode the menus stay on the screen", a Samsung) Whatever kept it (a player that
       says "paused" while its picture moves, a timer lost between two episodes): the picture moving and nothing pressed
       for 9 s, the bar goes. Asked once a second while it shows (openOsd's clock) */
    var openedAt = 0, lastPos = -1, moves = 0;
    function barLeft() {
        if (mode !== "vod" || !vod || pip) { moves = 0; return; }
        var p = TV.player.position(), d = p - lastPos;
        lastPos = p;
        moves = d > 0.2 && d < 10 ? moves + 1 : 0;
        if (moves < 3 || scrub || pop || zone === "next" || Date.now() - Math.max(keyIn, ptrAt, mouseAt || 0, openedAt) < 9000) return;
        TV.log("bar: still there with the picture moving (" + TV.player.state() + ", " + zone + "): put away");
        if (zone !== "track" && zone !== "skip") { zone = "track"; drawVod(); }
        hideBar();
    }

    /* ---------- (2.0.1) a still page over the video ----------
       Light Mode on an Android TV: a video full screen with nothing over it for 3 s (no bar, no subtitles, no spinner, no
       message, no menu), the page is hidden (MainActivity.setStill) and the screen shows the video alone. A slow box
       (a TCL with a Realtek chip and 2 GB) spent a tenth of its processor drawing the page during a movie. The page
       keeps running: any key brings it back (MainActivity), and so does anything it shows (watched below). */
    var stillFor = 0, stillObs = null, stillAt = 0, A = global.APLAndroid;
    function stillOk() {
        if (!TV.ANDROID || !TV.SMALL || TOUCHY || !A || !A.still || !open || pip || !root) return false;
        if (root.classList.contains("is-shown") || root.classList.contains("has-list") || busy()) return false;
        if (stay) return false;                                                   // (2.5.5) the clock is on the page: hidden, it would go too
        if (subsOn || ext || (subsBox && subsBox.textContent.trim())) return false;
        if ([stateBox, errBox, nextEl, skipEl, pauseEl, btEl].some(function (e) { return e && e.classList.contains("is-on"); })) return false;
        var toast = TV.$("toast");
        if (toast && toast.classList.contains("is-visible")) return false;
        if (TV.topNav && TV.topNav() !== screen) return false;                    // a menu or a message over the player
        if (TV.party && TV.party.active && TV.party.active()) return false;       // Watch Together keeps its timers
        if (TV.opinions && TV.opinions.visible()) return false;                   // (3.0)
        if (TV.radio && TV.radio.on()) return false;                              // (2.5) the page plays the radio's commentary
        if (TV.scores && TV.scores.busy && TV.scores.busy()) return false;        // (2.3) a score, a goal or a reminder in a corner (js/scores.js)
        if (TV.multiview && TV.multiview.isOpen && TV.multiview.isOpen()) return false;
        return TV.player.state() === "PLAYING";
    }
    function stillTick() {
        if (TV.STILL) return;
        stillFor = stillOk() ? stillFor + 1 : 0;
        if (stillFor >= 3) stillGo();
    }
    /* (2.1.3) The pages under a full-screen video are not seen (css/tv.css: .is-fullscreen .top, .views and .detail at
       opacity 0): the top bar's clock, written when the minute changes (js/ui.js), brought the page back every minute
       ("shown again after 58 s (change: #clock.status__clock childList)", crash reports #117 and #123).
       (3.8.13, report 7F9OBG, Reddit: "the information screen will pop-up") Its name was given to another function too since 3.8.7,
       which opens the bar's buttons: it was called here instead, each minute. tools/doubles.js looks for that now */
    function underVideo(t) { return document.body.classList.contains("is-fullscreen") && !!t.closest("#top, #views, .detail, .dlp"); }
    function stillGo() {
        stillFor = 0;
        if (!stillObs) stillObs = new MutationObserver(function (list) {
            for (var i = 0; i < list.length; i++) {
                var t = list[i].target;
                // a class removed that wasn't there (classList.remove) still counts as a change: not for us
                if (list[i].type === "attributes" && list[i].oldValue === t.getAttribute(list[i].attributeName)) continue;
                if (t && t.nodeType !== 1) t = t.parentNode;
                // the hidden bar's own time and clock change by themselves: anything else is shown, the page comes back
                if (!t || !t.closest || !t.closest(".osd__bar, .osd__clock, .osd__shade") && !underVideo(t)) {
                    stillEnd("change: " + (t ? (t.id ? "#" + t.id : "") + "." + String(t.className || t.nodeName).split(" ").slice(0, 2).join(".") + " " + list[i].type + (list[i].attributeName ? " " + list[i].attributeName : "") : "?"));
                    return;
                }
            }
        });
        stillObs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true });
        TV.STILL = true;
        stillAt = Date.now();
        try { A.still(true); } catch (e) { stillEnd("error"); }
    }
    // why: what brought it back (a key: MainActivity already showed it)
    function stillEnd(why) {
        stillFor = 0;
        if (!TV.STILL) return;
        TV.STILL = false;
        TV.stillEndAt = Date.now();
        TV.log("still page: shown again after " + Math.round((TV.stillEndAt - stillAt) / 1000) + " s (" + why + ")");
        if (stillObs) stillObs.disconnect();
        if (why !== "key") { try { A.still(false); } catch (e) {} }
    }
    global.__aplStill = function (on) { if (!on) stillEnd("key"); };
    function tickClock() { clock.textContent = TV.hhmm(new Date()); }
    /* (2.5.5, #190) A small dim clock that stays while a video plays full screen (Settings > Playback > Clock Over the Video), top
       left or top right. It goes while the bar shows (it has its own), and moves a few pixels every two minutes (OLED) */
    var stay = null, stayAt = "";
    function tickStay() {
        var where = open && !pip ? TV.pref("videoClock") : "", now, t, step;
        if (where !== "left" && where !== "right") where = "";
        if (where !== stayAt) {
            stayAt = where;
            if (stay && stay.parentNode) stay.parentNode.removeChild(stay);
            stay = where ? el("div", "osd__stay osd__stay--" + where) : null;
            if (stay) root.appendChild(stay);
        }
        if (!stay) return;
        if (stay.parentNode !== root) root.appendChild(stay);
        // (3.8.4, #223) Settings > Playback > Clock Size, Clock Color
        t = "osd__stay osd__stay--" + where + (TV.pref("clockSize") ? " is-" + TV.pref("clockSize") : "") + (TV.pref("clockTone") ? " is-" + TV.pref("clockTone") : "") + (TV.pref("clockEdge") ? " is-edge" : "");
        if (stay.className !== t) stay.className = t;
        now = new Date(); t = TV.hhmm(now); step = Math.floor(now.getTime() / 120000) % 4;
        if (stay.textContent !== t) stay.textContent = t;
        t = "translate(" + [0, 6, 6, 0][step] + "px," + [0, 0, 5, 5][step] + "px)";
        if (stay.style.transform !== t) stay.style.transform = t;
    }

    var turning = false, byTurn = false;          // (3.8.1) opened by turning the phone (js/live.js): turned upright, it closes
    function openOsd(m) {
        if (!root) build();
        byTurn = !!turning; turning = false;
        if (TV.PHONE && TV.videoTurn) TV.videoTurn(true, byTurn, true);   // (2.0) a video plays sideways on a phone (js/core.js)
        mode = m; open = true; openedAt = Date.now(); lastPos = -1; moves = 0;
        zone = m === "live" ? "live" : "track"; iconIndex = 0; tabIndex = 0; unfolded = false;
        streamQ = null; qFor = null; qAsked = false;
        closePop(true);
        root.className = "osd is-on" + (m === "vod" ? " osd--vod" : "");
        // (2.0) a touch screen or a mouse: the movie player answers them itself (below), Live TV through js/touch.js
        if (TOUCHY && m === "vod") [].forEach.call(tc ? tc.querySelectorAll("text") : [], function (t) { t.textContent = skipSec(); });
        ownHand();
        applySubStyle();
        document.body.classList.add("is-fullscreen");
        errBox.classList.remove("is-on");
        subsBox.innerHTML = "";
        nextCard(false);
        skipEl.classList.remove("is-on");
        stayAt = "";
        tickClock(); tickStay(); clearInterval(clockTimer);
        var ticks = 0;
        clockTimer = setInterval(function () {
            tickStay(); sysTell();
            if (mode === "vod" && vod && !pip) { checkNextCard(); checkSkip(); checkPause(); if (TV.opinions) TV.opinions.tick(vod, root, (segOf("credits") || {}).start || 0); }          // (3.0) js/opinions.js
            if (pop && pop.kind === "info") refreshPop();
            watchQualities();
            if (tsh) tsTick();
            var shown = root.classList.contains("is-shown");
            if (shown) { tickClock(); barLeft(); shown = root.classList.contains("is-shown"); } else moves = 0;
            if (!shown) { stillTick(); return; }
            TV.quality.poll();
            if (mode === "live") { if (++ticks % 15 === 0 || tsBehind()) drawLive(); } else drawVod();
        }, 1000);
        TV.pushNav(screen);
    }
    function closeOsd() {
        if (TV.matchview) TV.matchview.left();                // (3.0) js/matchview.js
        if (TV.learn) TV.learn.left(vod);                     // (2.6) js/learn.js
        stillEnd("close");
        open = false; TV.quality.unmount();
        clearInterval(clockTimer); clearTimeout(hideTimer); clearInterval(saveTimer); clearTimeout(seekTimer); clearTimeout(subTimer);
        stopExt(); clearInterval(nextTimer);
        scrub = null; pop = null; prog = null;
        if (TOUCHY) { endFast(); clearTimeout(tapPend); tp = null; root.removeAttribute("data-own-touch"); }
        root.className = "osd";
        document.body.classList.remove("is-fullscreen");
        if (TV.motion) TV.motion.home();
        if (pip) pipOff();
        vodOpts = null;
        TV.popNav(screen);
        sysTell(); sysOver();
        TV.toastRoom();                                    // a message still there: back to its usual place
    }

    /* ---------- languages ---------- */
    var LANG_ALIASES = {
        fr: "fr fre fra french francais français vf vff vfq vfi", en: "en eng english anglais", es: "es spa spanish espanol español castellano spn", de: "de ger deu german deutsch allemand",
        it: "it ita italian italiano italien", pt: "pt por portuguese portugues português", pb: "pob pb ptbr pt-br", ar: "ar ara arabic arabe", tr: "tr tur turkish turc türkçe turkce",
        nl: "nl dut nld dutch nederlands", ru: "ru rus russian russe", ja: "ja jpn japanese japonais", ko: "ko kor korean coreen coréen", zh: "zh chi zho cmn chinese chinois zht zhe mandarin", yue: "yue cantonese cantonais",
        hi: "hi hin hindi", pl: "pl pol polish polski", el: "el gre ell greek", ro: "ro rum ron romanian", sv: "sv swe swedish svenska", he: "he heb iw hebrew", hu: "hu hun hungarian magyar",
        cs: "cs cze ces czech cestina čeština", da: "da dan danish dansk", fi: "fi fin finnish suomi", no: "no nor nob nb nno nn norwegian norsk bokmal", uk: "uk ukr ukrainian", bg: "bg bul bulgarian", hr: "hr hrv croatian", bs: "bs bos bosnian",
        sr: "sr srp scc serbian", sl: "sl slv slovenian", sk: "sk slo slk slovak", vi: "vi vie vietnamese", th: "th tha thai", id: "id ind indonesian", ms: "ms may msa malay",
        fa: "fa per fas persian", lt: "lt lit lithuanian", lv: "lv lav latvian", sq: "sq alb sqi albanian shqip", ta: "ta tam", te: "te tel",
        et: "et est estonian eesti", is: "is ice isl icelandic islenska"
    };
    var LANG_NAMES = { fr: "Français", en: "English", es: "Español", de: "Deutsch", it: "Italiano", pt: "Português", pb: "Português (Brasil)", ar: "العربية", tr: "Türkçe", nl: "Nederlands",
                       ru: "Русский", ja: "日本語", ko: "한국어", zh: "中文", yue: "粵語", hi: "हिन्दी", pl: "Polski", el: "Ελληνικά", ro: "Română", sv: "Svenska", he: "עברית", hu: "Magyar",
                       cs: "Čeština", da: "Dansk", fi: "Suomi", no: "Norsk", uk: "Українська", bg: "Български", hr: "Hrvatski", bs: "Bosanski", sr: "Srpski", sl: "Slovenščina", sk: "Slovenčina",
                       vi: "Tiếng Việt", th: "ไทย", id: "Bahasa Indonesia", ms: "Bahasa Melayu", fa: "فارسی", lt: "Lietuvių", lv: "Latviešu", sq: "Shqip", ta: "தமிழ்", te: "తెలుగు",
                       et: "Eesti", is: "Íslenska" };
    var aliasOf = {};
    Object.keys(LANG_ALIASES).forEach(function (k) { LANG_ALIASES[k].split(" ").forEach(function (a) { aliasOf[a] = k; }); });
    function norm(code) { var c = String(code || "").toLowerCase().trim(); return aliasOf[c] || aliasOf[c.slice(0, 3)] || aliasOf[c.slice(0, 2)] || c; }
    /* A language's name in the app's language (Intl, "Anglais" in French), else in its own (the table); nothing for
       "und" (undetermined), "mul", "zxx" or a code that names nothing */
    var langNames = null;
    function langName(code, inside) {          // inside: as it is written in a sentence ("en français", "auf Englisch")
        var n = norm(code);
        if (!n || n === "und" || n === "mul" || n === "zxx" || n === "mis") return "";
        try {
            if (langNames === null) langNames = global.Intl && Intl.DisplayNames ? new Intl.DisplayNames([TV.locale || TV.lang], { type: "language" }) : false;
            if (langNames && /^[a-z]{2,3}$/.test(n === "pb" ? "pt" : n)) {
                var s = langNames.of(n === "pb" ? "pt-BR" : n);
                if (s && s.toLowerCase() !== n) return inside ? s : s.charAt(0).toUpperCase() + s.slice(1);
            }
        } catch (e) {}
        return LANG_NAMES[n] || (/^[a-z]{2,3}$/.test(n) ? String(code).toUpperCase() : String(code));
    }
    /* A track's line: its language, its own name beside when it says more ("English" + "SDH", "Forced"), its name
       alone when it has no language, "Track 2" only when it has neither */
    /* (3.5, #152) the sound that describes the picture for blind people: "ads" in Spain, "qad" in Europe, "nar" in the
       United Kingdom, or its name; "qaa" is the original version */
    function isDescribed(t) { return /^(ads|qad|nar)$/i.test(String(t.lang || "").trim()) || /audio[ -]?desc|descriptive|described video|autodesc/i.test(String(t.name || "")); }
    function trackLabel(t, i) {
        var code = String(t.lang || "").trim().toLowerCase(), l = /^(ads|qad|nar)$/.test(code) ? T("Audio Description") : code === "qaa" ? T("Original Version") : langName(t.lang), n = String(t.name || "").trim();
        if (!l) return { label: n || T("Track {n}", { n: i + 1 }), sub: "" };
        var f = function (x) { return TV.smart && TV.smart.fold ? TV.smart.fold(x) : String(x || "").toLowerCase(); };
        var same = !n || f(n) === f(l) || f(n) === f(t.lang) || f(langName(n)) === f(l);
        return { label: l, sub: same ? "" : n };
    }
    function wantLang(p) { return p === "auto" ? TV.lang : p; }
    // a subtitle track marked forced: in the file (.mkv), or in its name ("Forced", "Forcés", "Forzados", "Wymuszone")
    function isForced(t) { return !!t.forced || /\bforc|\bforzad|\bforzat|\bwymusz/i.test(String(t.name || "")); }

    /* (2.0) The subtitles chosen in the player stay chosen for that movie or series: turned off, Resume (or its next
       episode) starts without them; a language picked comes back first. Settings decide only until then. */
    function subMemKey() { return vod && vod.item && vod.item.id != null ? String(vod.item.id) : ""; }
    function subMem() { var k = subMemKey(); return k ? ((TV.load("subPick", {}) || {})[k] || "") : ""; }
    function setSubMem(v) {
        said = null;                                       // (2.6) a choice made: the lines shown for a moment (sayAgain) are not taken back
        var k = subMemKey();
        if (!k) return;
        var m = TV.load("subPick", {}) || {}, ks = Object.keys(m);
        if (ks.length > 300) delete m[ks[0]];
        if (v) m[k] = v; else delete m[k];
        TV.save("subPick", m);
        if (v) setOsMem(null);                             // another choice made for this title: OpenSubtitles' no longer come back
    }
    /* (Reddit, LazyPerspective7454) The OpenSubtitles chosen for a movie or an episode come back when it is opened again,
       with their delay. The next episodes of the series look for the same language: the ones made for the very file
       first. "subOS": { "title": { l }, "title|S|E" or "title" of a movie: { id, url, name, l, fps, exact, d } } */
    function osMemKey() { var k = subMemKey(); return k && vod.ep ? k + "|" + vod.ep.season + "|" + vod.ep.episode : k; }
    function osMem() { var m = TV.load("subOS", {}) || {}, k = subMemKey(); return k ? { one: m[osMemKey()] || null, lang: vod.ep && m[k] ? m[k].l || "" : "" } : { one: null, lang: "" }; }
    function setOsMem(o) {
        var k = subMemKey(), one = osMemKey(), m, ks;
        if (!k) return;
        m = TV.load("subOS", {}) || {};
        if (!o && !m[k] && !m[one]) return;
        delete m[k]; delete m[one];
        if (o) {
            m[one] = { id: o.id, url: o.url, name: o.name, l: o.lang || "", fps: o.fps || 0, exact: !!o.exact, d: delayMs, f: o.fix || null };
            if (o.web && o.from) m[one].from = o.from;         // (3.9.2, #267) one of your addons'
            if (vod.ep) m[k] = { l: o.lang || "" };
            for (ks = Object.keys(m); ks.length > 200;) delete m[ks.shift()];
        }
        TV.save("subOS", m);
    }
    function isOS(o) { return !!o && (!!o.web || !o.from) && (!!o.web || /^https?:\/\/[^\/]*(opensubtitles|strem\.io)/i.test(String(o.url || ""))); }
    var osBack = null;                                     // the video its OpenSubtitles were already put back on
    function restoreOS() {
        if (!vod || osBack === vod || ext) return;
        osBack = vod;
        var my = vod, mem = osMem();
        // (3.1) js/folders.js: the file's own tracks gave none: the ones beside it, by your settings
        // (3.8.14, #259) js/media.js: a media server's too, once it has said which ones it has
        var side = function () { if (vod === my && !ext && !mem.one && !subsOn && TV.folders && subMem() !== "off") TV.folders.autoSub(my, subWants(), heardLang(), function (o) { if (vod === my && !ext && !subsOn) useOS(o, true); }); };
        var srv = TV.media && TV.media.besideLoad(my);
        if (srv) srv.then(function () { side(); refreshPop(); }); else side();
        // (3.9.2, #267) then online, when these gave nothing in your language
        if (!mem.one && !mem.lang) { var web = function () { setTimeout(function () { autoWeb(my); }, 1500); }; if (srv) srv.then(web, web); else web(); }
        if (mem.one) {
            TV.log("opensubtitles: the ones chosen for this video come back (" + (mem.one.l || "?") + ")");
            if (mem.one.d && !delayMs) { delayMs = mem.one.d; TV.player.subtitleDelay(delayMs); }
            useOS({ id: mem.one.id, url: mem.one.url, name: mem.one.name, lang: mem.one.l, fps: mem.one.fps, exact: mem.one.exact, fix: mem.one.f || null, from: mem.one.from || "", web: !!mem.one.from }, true);
        } else if (mem.lang) findOS(function () {
            if (vod !== my || ext || subMem() === "off") return;
            var hit = os.list.filter(function (s) { return s.lang === mem.lang; })[0];
            TV.log("opensubtitles: " + (hit ? "the language chosen for this series (" + mem.lang + ")" : "none in " + mem.lang + " for this episode"));
            if (hit) useOS(hit, true);
        });
    }
    // the language spoken, as the track that plays says it
    function heardLang() { var c = TV.player.currentTrack("AUDIO"), a = TV.player.tracks().filter(function (t) { return t.type === "AUDIO" && t.index === c; })[0]; return a ? norm(a.lang) : ""; }
    /* (3.9.4, #273) "Forced" chosen in the player was kept as its language alone: the next episode came with the full ones. Kept
       as "fr!" now. signsIn(heard): the language whose forced ones only are wanted, "" for none: that choice, or Settings > Only
       the Forced Ones When You Hear That Language; the sound in another language has the full ones as before */
    function memOf(t) { var l = norm(t.lang); return l && isForced(t) ? l + "!" : l; }
    function signsIn(heard) {
        var mem = subMem(), i, w = [TV.pref("subLang"), TV.pref("subLang2")];
        if (/!$/.test(mem)) { mem = mem.slice(0, -1); return !heard || heard === mem ? mem : ""; }
        if (mem || !heard || !TV.pref("subForced")) return "";
        for (i = 0; i < w.length; i++) if (w[i] === heard) return heard;
        return "";
    }
    // the languages wanted, the best first; heard: the language spoken when it is known already
    function subWants(heard) {
        var mem = subMem().replace(/!$/, ""), l = (mem && mem !== "off" ? [mem] : []).concat([TV.pref("subLang"), TV.pref("subLang2")]), s = signsIn(heard === undefined ? heardLang() : heard);
        return s && l.indexOf(s) >= 0 ? l.slice(0, l.indexOf(s)) : l;
    }

    /* (3.9.2, #267) Settings > Find Subtitles Online: the video, its file and what is beside it have none in your language: the
       ones found online (OpenSubtitles, your addons) come on by themselves. Your first language found online goes before the
       second one in the video. A choice made in the player always wins, and nothing found this way is kept as your choice. */
    var ownPick = -1, webAsked = null, fileAsk = null;          // the track chosen by your settings; the video asked for; the file being read (autoFileSub)
    // the languages still wanted, the best first; none: what is on is right, or no subtitles are wanted
    function webWants() {
        var t = null, on = "", l = [], sw = subWants(), heard = heardLang();
        if (subMem() === "off") return l;
        if (ext) {
            if (ext.file !== undefined) fileSubs().forEach(function (x) { if (x.num === ext.file) t = x; });
            else t = ext.of || null;
            if (!t || !t.lang) return l;
            on = norm(t.lang);
        } else if (subsOn) {
            var c = TV.player.currentTrack("TEXT");
            if (c !== ownPick) return l;                         // chosen by you in the player
            TV.player.tracks().forEach(function (x) { if (x.type === "TEXT" && x.index === c) t = x; });
            on = t && !isForced(t) ? norm(t.lang) : "";
        }
        for (var i = 0; i < sw.length; i++) {
            var w = sw[i];
            if (!w || w === "off") continue;
            if (w === "auto") { if (!heard || heard === TV.lang) return l; w = TV.lang; }
            if (w === on) return l;
            if (l.indexOf(w) < 0) l.push(w);
        }
        return l;
    }
    function autoWeb(my) {
        var from = Date.now(), tried = {}, n = 0;
        if (!TV.pref("subFind") || !vod || vod !== my || webAsked === my || !(my.ep || ((my.item || {}).kind === "movie" && !/^(rec|pod)/.test(String(my.item.id))))) return;
        webAsked = my;
        (function wait() {
            if (vod !== my) return;
            // the video's own tracks first, and the file's that APL TV's helper reads
            if ((!tracksDone && Date.now() - from < 6000) || (fileAsk === my && Date.now() - from < 18000)) { setTimeout(wait, 400); return; }
            if (!webWants().length) return;
            if (os.state === "idle" || os.state === "error") findOS();
            (function look() {
                if (vod !== my) return;
                if (os.state === "loading") { setTimeout(look, 300); return; }
                next();
            })();
        })();
        function next() {
            var want = webWants(), hit = null;
            if (vod !== my || !want.length || ++n > 4) return;
            want.forEach(function (w) { if (!hit) hit = os.list.filter(function (s) { return s.lang === w && !tried[s.id]; })[0] || null; });
            TV.log("subtitles online, by themselves: " + (hit ? hit.lang + " (" + (hit.from || "OpenSubtitles") + (hit.exact ? ", made for this file" : "") + ")" : "none in " + want.join(", ")));
            if (!hit) return;
            tried[hit.id] = 1;
            useOS(hit, true, { over: ext, still: function () { return webWants().indexOf(hit.lang) >= 0; }, fail: next });
        }
    }

    /* Audio and subtitles of a new video: your language first, then the second choice (online ones: autoWeb) */
    function applyTrackPrefs() {
        if (tracksDone) return;
        var tr = TV.player.tracks();
        if (!tr.length) return;
        tracksDone = true;
        var audio = tr.filter(function (t) { return t.type === "AUDIO"; }), subs = tr.filter(function (t) { return t.type === "TEXT"; });
        TV.log("tracks: audio " + audio.map(function (a) { return a.lang || "?"; }).join(",") + "; subtitles " + (subs.map(function (s) { return s.lang || "?"; }).join(",") || "none"));
        var chosenAudio = pickSound(audio);
        if (audio.length) setTimeout(function () { offerVersion(audio); }, 1500);
        if (ext) return;                                   // OpenSubtitles chosen by you stays
        pickSubs(subs, chosenAudio);
    }
    // the sound in your language, else in the second one (Settings › Playback); what plays then
    function pickSound(audio) {
        var chosenAudio = audio[0] || null, curA = TV.player.currentTrack("AUDIO");
        audio.forEach(function (a) { if (a.index === curA) chosenAudio = a; });
        // (2.5, #148) Samsung: a sound its player has no decoder for (DTS, TrueHD: the TV's or the file's own word for it)
        // is not chosen while another one is there
        // (2.4.3) DTS still decoded by the 2016 and 2017 screens (js/mkv.js dtsOk)
        var MUTE = TV.mkv && TV.mkv.dtsOk ? /true-?hd|mlp/i : /dts|true-?hd|mlp/i;
        var mute = function (a) { return !!a && !!TV.TIZEN && MUTE.test((a.codec || "") + " " + (a.fcodec || "")); };
        var heardOk = audio.filter(function (a) { return !mute(a); }), pool = heardOk.length ? heardOk : audio;
        // (3.5, #152) the description for blind people is never chosen by itself while there is another sound
        var plain = pool.filter(function (a) { return !isDescribed(a); }), lead = plain[0] || audio[0];
        if (plain.length) pool = plain;
        if (audio.length > 1) {
            var wants = [TV.pref("audioLang"), TV.pref("audioLang2")];
            for (var i = 0; i < wants.length; i++) {
                var w = wants[i], hit = null;
                if (!w || w === "none") continue;
                if (w === "orig") pool.forEach(function (a) { if (!hit && (a === lead || norm(a.lang) === norm(lead.lang))) hit = a; });
                else pool.forEach(function (a) { if (!hit && norm(a.lang) === wantLang(w)) hit = a; });
                if (hit) { chosenAudio = hit; if (hit.index !== curA) TV.player.selectTrack("AUDIO", hit.index); break; }
            }
            if (mute(chosenAudio) && heardOk.length) {
                var ok = heardOk.filter(function (a) { return norm(a.lang) === norm(chosenAudio.lang); })[0] || heardOk[0];
                TV.log("audio: " + (chosenAudio.codec || chosenAudio.fcodec) + " can't be decoded here, track " + (ok.lang || "?") + " " + (ok.codec || ok.fcodec || "") + " instead");
                chosenAudio = ok;
                if (ok.index !== curA) TV.player.selectTrack("AUDIO", ok.index);
            }
        }
        return chosenAudio;
    }
    /* (3.8.7, #249) One of Your Channels: its sound too (js/live.js). They kept the file's first one: a French profile's
       MULTI files (French, then English) spoke French on an English profile. null while the tracks are not known; else
       { langs: what it can speak ("" for one that doesn't say), subs: the languages of its subtitles, yours: one of them is wanted } */
    function ownSound() {
        var tr = TV.player.tracks(), audio = tr.filter(function (t) { return t.type === "AUDIO"; });
        if (!audio.length) return null;
        var subs = tr.filter(function (t) { return t.type === "TEXT"; }), wants = [TV.lang, wantLang(TV.pref("audioLang"))], got = pickSound(audio);          // (3.8.9, #249: not the Second Audio Language, which every title in French passed)
        TV.log("own channel: sounds " + audio.map(function (a) { return a.lang || "?"; }).join(",") + ", " + ((got && got.lang) || "?") + " plays");
        return { langs: audio.map(function (a) { return LANG_NAMES[norm(a.lang)] ? norm(a.lang) : ""; }), subs: subs.map(function (s) { return norm(s.lang); }),
                 yours: audio.some(function (a) { return wants.indexOf(norm(a.lang)) >= 0; }) };
    }
    function pickSubs(subs, chosenAudio) {
        if (subMem() === "off") { TV.player.subtitlesOff(true); subsOn = false; TV.log("subtitles: off, as you left them for this title"); return; }
        var heard = chosenAudio ? norm(chosenAudio.lang) : "", sw = subWants(heard), signs = signsIn(heard), picked = null;
        /* Forced subtitles (#45): only the lines in another language and the signs. A language asked for gets its full
           subtitles first; with none asked for, the forced ones in the language you hear (or yours) come on by themselves. */
        var full = subs.filter(function (t) { return !isForced(t); }), forced = subs.filter(isForced);
        function first(list, lang) { var hit = null; list.forEach(function (t) { if (!hit && norm(t.lang) === lang) hit = t; }); return hit; }
        for (var j = 0; j < sw.length && !picked && subs.length; j++) {
            var s = sw[j];
            if (!s || s === "off") continue;
            if (s === "auto") { if (heard && heard !== TV.lang) picked = first(full, TV.lang) || first(forced, TV.lang); continue; }
            picked = first(full, s) || first(forced, s);
        }
        if (!picked && forced.length) {
            picked = first(forced, signs || heard || TV.lang) || (heard ? null : first(forced, TV.lang));
            if (picked) TV.log("subtitles: the forced ones (" + (picked.lang || "?") + ") on by themselves");
        }
        if (picked) { TV.player.subtitlesOff(false); TV.player.selectTrack("TEXT", picked.index); }
        else TV.player.subtitlesOff(true);
        subsOn = !!picked; ownPick = picked ? picked.index : -1;
        if (!picked) autoFileSub(heard, vod);                // (2.0) the file's own ones the TV does not list
    }

    /* ---------- subtitles, drawn by APL TV ---------- */
    var SUB = {
        size: [["s", "Small"], ["m", "Medium"], ["l", "Large"], ["xl", "Extra Large"]],
        color: [["white", "White"], ["yellow", "Yellow"], ["cyan", "Cyan"], ["green", "Green"]],
        bg: [["outline", "Outline"], ["shadow", "Drop Shadow"], ["box", "Translucent Box"], ["solid", "Black Box"]],
        pos: [["low", "Bottom"], ["mid", "Slightly Higher"], ["high", "A Little Higher"], ["higher", "Higher"], ["top", "Much Higher"]]
    };
    function applySubStyle() {
        if (!root) return;
        ["subSize", "subColor", "subBg", "subPos"].forEach(function (k) {
            var cls = root.className.split(" ").filter(function (c) { return c.indexOf(k + "-") !== 0; });
            cls.push(k + "-" + TV.pref(k));
            root.className = cls.join(" ");
        });
    }
    function cleanSub(t) {
        t = String(t || "").replace(/\{[^}]*\}/g, "").replace(/\\N/g, "\n");
        return esc(t).replace(/&lt;(\/?)(i|b|u)&gt;/gi, "<$1$2>").replace(/&lt;[^&]*?&gt;/g, "").replace(/\r?\n/g, "<br>").trim();
    }
    /* (2.0, #74) Two subtitles at once (Settings > Two Subtitles at Once, or the player's Subtitles menu): the video's
       own stay on when OpenSubtitles' (or a file's drawn by APL TV) come, and show above them. On LG, the video's own
       that LG draws itself stay on the same way. */
    function dualOn() { return !!TV.pref("subDual"); }
    var lastSub = "", lastSub2 = "", sub2Timer = null;
    // (2.6) Settings > Playback > Subtitles Without [Sounds]: js/subtools.js, at the moment they are drawn (every kind of them)
    function said1(h) { return h && TV.pref("subNeat") && TV.subtools ? TV.subtools.neat(h) : h; }
    function drawSubs() {
        var a = said1(lastSub2), b = said1(lastSub);
        subsBox.innerHTML = (a ? "<div class='osd__sub2'><span>" + a + "</span></div>" : "") + (b ? "<span>" + b + "</span>" : "");
    }
    function putSub(h) { if (h === lastSub) return; lastSub = h; drawSubs(); }
    function putSub2(h) { if (h === lastSub2) return; lastSub2 = h; drawSubs(); }
    function showSub(o) {
        clearTimeout(subTimer);
        var h = cleanSub(o && o.text);
        putSub(h);
        if (h && o.dur > 0) subTimer = setTimeout(function () { putSub(""); }, o.dur + 150);
    }
    function showSub2(o) {
        clearTimeout(sub2Timer);
        var h = cleanSub(o && o.text);
        putSub2(h);
        if (h && o.dur > 0) sub2Timer = setTimeout(function () { putSub2(""); }, o.dur + 150);
    }
    function sampleSub() {
        if (!root) build();
        applySubStyle();
        // (3.8.9) an LG draws the video's own subtitles itself, already in the new style: the sample was written over them
        if (TV.player.tvDrawsSubs && TV.player.tvDrawsSubs()) return;
        showSub({ text: T("This is how subtitles look."), dur: 4000 });
    }

    /* ---------- OpenSubtitles (through Stremio's public OpenSubtitles service: no account) ---------- */
    var OS = "https://opensubtitles-v3.strem.io/subtitles/";
    /* The subtitles made from this very file. OpenSubtitles knows a video by its fingerprint: its size, and the 64 KB
       at its start and at its end added up as 64-bit numbers. Asked with it, it says which subtitles were timed on
       this exact file (in time from the first line to the last). Only two small pieces of the file are read. */
    function rangeBytes(url, from, to) {
        return new Promise(function (ok, ko) {
            var x = new XMLHttpRequest(), done = false, timer = setTimeout(function () { fail("timeout"); }, 7000);
            function fail(m) { if (done) return; done = true; clearTimeout(timer); try { x.abort(); } catch (e) {} ko(new Error(m)); }
            try {
                x.open("GET", url, true);
                x.responseType = "arraybuffer";
                x.setRequestHeader("Range", "bytes=" + from + "-" + to);
                x.onreadystatechange = function () {
                    if (done) return;
                    // a server that sends the whole movie instead of the piece asked: stopped at once
                    if (x.readyState >= 2 && x.status !== 206) { fail("no range (" + x.status + ")"); return; }
                    if (x.readyState !== 4) return;
                    done = true; clearTimeout(timer);
                    ok({ buf: x.response, total: +(String(x.getResponseHeader("Content-Range") || "").split("/")[1] || 0) });
                };
                x.onprogress = function (e) { if (e.loaded > to - from + 4097) fail("too much"); };
                x.send();
            } catch (e) { fail(e.message); }
        });
    }
    function fileHash(url) {
        return rangeBytes(url, 0, 65535).then(function (a) {
            var size = a.total;
            if (!(size > 131072) || !a.buf || a.buf.byteLength < 65536) throw new Error("no size");
            return rangeBytes(url, size - 65536, size - 1).then(function (b) {
                if (!b.buf || b.buf.byteLength < 65536) throw new Error("no end");
                return { hash: TV.subtitles.hash(size, a.buf, b.buf), size: size };
            });
        });
    }
    /* OpenSubtitles' sum: the size plus every 8 bytes of both pieces as 64-bit numbers, in four 16-bit parts (older
       TVs have no BigInt) */
    function osSum(size, head, tail) {
        var p = [size % 65536, Math.floor(size / 65536) % 65536, Math.floor(size / 4294967296) % 65536, Math.floor(size / 281474976710656) % 65536];
        [head, tail].forEach(function (buf) {
            var v = new DataView(buf, 0, 65536);
            for (var i = 0; i < 65536; i += 8) {
                p[0] += v.getUint16(i, true); p[1] += v.getUint16(i + 2, true) + (p[0] >>> 16); p[0] &= 65535;
                p[2] += v.getUint16(i + 4, true) + (p[1] >>> 16); p[1] &= 65535;
                p[3] = (p[3] + v.getUint16(i + 6, true) + (p[2] >>> 16)) & 65535; p[2] &= 65535;
            }
        });
        var hex = function (n) { return ("000" + n.toString(16)).slice(-4); };
        return hex(p[3]) + hex(p[2]) + hex(p[1]) + hex(p[0]);
    }
    /* Reading the file a second time while it plays is a second connection: never with an account for one screen
       (the provider could stop the movie for it), nor with a server that asks for a player's name */
    function canReadFile() {
        var it = vod && vod.item, url = vod && vod.url;
        if (!it || !url || !/^https?:/i.test(url) || /\.m3u8|\/hls\//i.test(url) || TV.vidUaFor(url)) return false;
        var s = D.sources().filter(function (x) { return x.id === it.src; })[0];
        if (!s) return false;
        if (s.type === "jellyfin" || s.type === "plex") return true;
        return s.type === "xtream" && !!s.account && +s.account.max >= 2;
    }
    function osTarget() {
        return TV.meta.lookup(vod.item).then(function (m) {
            if (!m || !m.imdbId) return null;
            return vod.ep ? { type: "series", id: m.imdbId + ":" + vod.ep.season + ":" + vod.ep.episode } : { type: "movie", id: m.imdbId };
        });
    }
    /* (3.9.2) how close a subtitle's release is to the file that plays: 2 the same source and group, 1 the same source */
    function likeFile(file, rel) {
        function from(s) { return /\b(web|webrip|web-?dl|amzn|nf|dsnp|hmax|atvp)\b/i.test(s) ? "web" : /\b(blu-?ray|bdrip|brrip|bdremux|remux)\b/i.test(s) ? "disc" : /\bhdtv\b/i.test(s) ? "tv" : /\bdvd/i.test(s) ? "dvd" : ""; }
        function group(s) { var m = /-\s*([a-z0-9]{2,15})$/i.exec(s); return m ? m[1].toLowerCase() : ""; }
        function plain(s) { return String(s || "").replace(/\.(mkv|mp4|avi|ts|m4v|srt|vtt|ass)$/i, "").replace(/[._]+/g, " ").replace(/\[[^\]]*\]\s*$/, "").trim(); }
        file = plain(file); rel = plain(rel);
        var a = from(file);
        return !a || a !== from(rel) ? 0 : group(file) && group(file) === group(rel) ? 2 : 1;
    }
    function findOS(then) {
        if (!vod || os.state === "loading") return;
        if (TV.NO_ADDONS) { os = { state: "none", list: [] }; return; }          // (3.9.4) js/core.js
        os = { state: "loading", list: [] };
        refreshPop();
        var my = vod, X = TV.stremio, hint = X && X.hintsOf ? X.hintsOf(my.url) : {}, bad = null;
        var at = osTarget(), web = at.then(function (t) {
            if (!t) throw new Error("no IMDb id");
            var url = OS + t.type + "/" + t.id + ".json", ask = function (u) { return TV.fetchJSON(u, { timeout: 15000 }); };
            function withSum(h) {
                TV.log("opensubtitles: this file's fingerprint " + h.hash + " (" + h.size + " bytes)");
                return ask(url.replace(/\.json$/, "/videoHash=" + h.hash + "&videoSize=" + h.size + ".json"));
            }
            if (hint.hash && hint.size) return withSum(hint);      // (3.9.2) told by the addon the link comes from
            if (!canReadFile()) return ask(url);
            return fileHash(my.url).then(withSum, function (e) { TV.log("opensubtitles: no fingerprint (" + e.message + ")"); return ask(url); });
        }).then(function (j) { return (j && j.subtitles) || []; }, function (e) { bad = e; return []; });
        // (3.9.2, #267) your own subtitle addons, and the ones the link came with
        var mine = !X || !X.subtitles ? Promise.resolve([]) : at.then(null, function () { return null; }).then(function (t) { return X.subtitles(my.url, t && t.type, t && t.id); }).then(null, function () { return []; });
        Promise.all([web, mine]).then(function (r) {
            if (vod !== my) return;
            var order = [wantLang(TV.pref("subLang") === "off" ? "auto" : TV.pref("subLang")), TV.pref("subLang2"), TV.lang, "en"];
            // yours go before OpenSubtitles', but after one made for this very file
            var list = r[1].concat(r[0]).map(function (s, i) {
                var l = norm(s.lang), rank = order.indexOf(l);
                var full = String(s.title || s.movieReleaseName || s.subtitleFileName || ""), rel = full.replace(/\.(srt|sub|ass|vtt)$/i, "").replace(/[._]+/g, " ").trim();
                return { id: s.id, url: s.url, lang: l, name: LANG_NAMES[l] || String(s.lang).toUpperCase(), release: rel.length > 52 ? rel.slice(0, 50) + "…" : rel, rank: rank < 0 ? 9 : rank, i: i,
                         exact: s.m === "h" || !!s.own, fps: +s.fpsMilli > 0 ? +s.fpsMilli / 1000 : 0, from: s.from || "", web: !!s.from, like: hint.file ? likeFile(hint.file, full) : 0 };
            }).filter(function (s) { return s.url; }).sort(function (a, b) { return a.rank - b.rank || (b.exact ? 1 : 0) - (a.exact ? 1 : 0) || b.like - a.like || a.i - b.i; });
            if (list.some(function (s) { return s.exact; })) TV.log("opensubtitles: " + list.filter(function (s) { return s.exact; }).length + " made for this file");
            if (bad) TV.log("opensubtitles: " + bad.message);
            os = { state: list.length ? "ready" : bad ? "error" : "none", list: list };
            if (!bad || list.length) TV.log("opensubtitles: " + list.length + " found" + (r[1].length ? ", " + r[1].length + " of them by your addons" : ""));
            refreshPop();
            if (typeof then === "function" && (!bad || list.length)) then();
        });
    }
    function parseSubs(txt) {
        var cues = [], blocks = String(txt || "").replace(/\r/g, "").replace(/^﻿/, "").split(/\n\s*\n/);
        function ms(t) { var m = t.match(/(\d+):(\d+):(\d+)[,.](\d+)/) || t.match(/(\d+):(\d+)[,.](\d+)/); if (!m) return -1; return m.length === 5 ? ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 1000 + +(m[4] + "00").slice(0, 3) : (+m[1] * 60 + +m[2]) * 1000 + +(m[3] + "00").slice(0, 3); }
        blocks.forEach(function (b) {
            var lines = b.split("\n"), k = 0;
            while (k < lines.length && lines[k].indexOf("-->") < 0) k++;
            if (k >= lines.length) return;
            var p = lines[k].split("-->"), s = ms(p[0]), e = ms(p[1] || "");
            if (s < 0 || e < 0) return;
            cues.push({ s: s, e: e, h: cleanSub(lines.slice(k + 1).join("\n")) });
        });
        return cues.sort(function (a, b) { return a.s - b.s; });
    }
    // back: put back by itself (restoreOS), so nothing is said when they cannot be had. by: found by itself (autoWeb)
    function useOS(o, back, by) {
        os.loadingId = o.id; refreshPop();
        var my = vod;
        // (3.9, #259) a file next to the video: its text is here already (js/folders.js)
        (typeof o.text === "string" ? Promise.resolve(o.text) : subText(o)).then(function (txt) {
            if (vod !== my) return;
            var cues = parseSubs(txt);
            if (typeof o.text === "string") { TV.log("subtitles next to the video: " + txt.length + " characters, " + cues.length + " lines"); o.text = null; }
            os.loadingId = null;
            if (back && ((ext && !(by && ext === by.over)) || subMem() === "off" || (by && !by.still()))) { refreshPop(); return; }        // another choice made while they came
            if (!cues.length) { if (!back) TV.toast(T("These subtitles could not be read.")); refreshPop(); if (by) by.fail(); return; }
            if (by && ext) { stopExt(); putSub(""); }
            useCues(o, cues, back);
            if (isOS(o) && !by) setOsMem(o);
        }).catch(function (e) { if (vod !== my) return; os.loadingId = null; TV.log("opensubtitles download: " + e.message); if (!back) TV.toast(T("These subtitles could not be downloaded.")); refreshPop(); if (by) by.fail(); });
    }
    // an addon's own file may be in another alphabet's old encoding, or an .ass: read as the ones beside a video (js/folders.js)
    function subText(o) {
        if (!o.web || !TV.folders || !TV.folders.textOf) return TV.fetchText(o.url, { timeout: 20000 });
        var m = /\.(ass|ssa|srt|vtt)(?:[?#]|$)/i.exec(o.url);
        return TV.folders.textOf(null, { url: o.url, lang: o.lang, ext: m ? m[1].toLowerCase() : "" }).then(function (t) { return /^\s*\[Script Info\]/i.test(t) ? TV.folders.x.plainAss(t) : t; });
    }
    // OpenSubtitles' lines, downloaded and read: drawn by APL TV (the video's own stay on with Two Subtitles at Once)
    function useCues(o, cues, back) {
        if (!(dualOn() && subsOn)) { TV.player.subtitlesOff(true); subsOn = false; }
        var k = o.fix ? o.fix[1] : o.exact ? 1 : speedOf(o, cues), d = o.fix ? o.fix[0] : 0;
        if (k !== 1 || d) cues.forEach(function (c) { c.s = Math.round(c.s * k + d); c.e = Math.round(c.e * k + d); });
        ext = { id: o.id, cues: cues, name: o.name, at: 0, of: o, k: k, d: d };
        if (subMem() === "off") setSubMem("");
        startExt();
        // (2.6) made for another copy: set in time by themselves (js/subtools.js; not when you set the delay by hand)
        if (!o.fix && !o.exact && !delayMs && TV.subtools) TV.subtools.auto();
        TV.toast(T("Subtitles: {name}", { name: o.name + " · " + (o.from || "OpenSubtitles") }) + (o.near ? "" : o.exact ? " · " + T("made for this file") : k !== 1 ? " · " + T("set to this video's speed") : ""));
        if (!back) closePop();
    }
    /* Subtitles timed on a copy at another speed drift a little more each minute: a European copy runs at 25 images
       a second, 4 % faster than the film's 23.976 or 24. OpenSubtitles says the speed each one was timed for and the
       screen knows the video's: the times are stretched (or shrunk) to match. Without the speeds, the last line
       ending well after the video does tell it. Never when the result would end after the video. */
    function speedOf(o, cues) {
        var st = TV.player.stats() || {}, vf = +st.fps || 0, dur = (TV.player.duration() || 0) * 1000, last = cues[cues.length - 1].e;
        return TV.subtitles.speed(+o.fps || 0, vf, dur, last);
    }
    function speedFactor(sf, vf, dur, last) {
        var k = 1;
        if (vf > 1000) vf = vf / 1000;
        var pal = function (f) { return Math.abs(f - 25) < 0.06; }, film = function (f) { return Math.abs(f - 23.976) < 0.06 || Math.abs(f - 24) < 0.06; };
        if (sf && vf) { if (pal(sf) && film(vf)) k = 25 / vf; else if (film(sf) && pal(vf)) k = sf / 25; }
        else if (dur > 1200000 && last > dur * 1.025) k = 24 / 25;
        if (k !== 1 && dur > 600000 && last * k > dur + 60000) k = 1;
        if (k !== 1) TV.log("subtitles: timed for " + (sf || "?") + " fps, this video " + (vf || "?") + " fps: times x" + k.toFixed(4));
        return k;
    }
    /* The picture's time between the player's own reports (a few per second) */
    function nowMs() {
        var st = TV.player.state(), base = TV.player.position() * 1000;
        if (seen.ms !== base) { seen.ms = base; seen.at = Date.now(); }
        return st === "PLAYING" ? base + Math.min(1500, Date.now() - seen.at) : base;
    }
    function startExt() {
        stopExt(true);
        extTimer = setInterval(function () {
            if (!ext || scrub) return;
            var t = nowMs() - delayMs, c = ext.cues, i = ext.at;
            if (i >= c.length || (c[i] && c[i].s > t)) i = 0;
            while (i < c.length && c[i].e < t) i++;
            ext.at = i;
            var on = [];
            for (var j = i; j < c.length && c[j].s <= t; j++) if (c[j].e >= t && on.indexOf(c[j].h) < 0) on.push(c[j].h);
            putSub(on.join("<br>"));
        }, 100);
    }
    function stopExt(keep) { clearInterval(extTimer); extTimer = null; if (!keep) { if (ext && ext.poll) clearTimeout(ext.poll); ext = null; clearTimeout(sub2Timer); putSub2(""); } }
    /* (2.0) The subtitles inside an .mkv that Samsung's player does not list (ASS and SSA: an anime's 12 tracks showed
       none). APL TV's torrent engine reads their lines from the pieces it has (service.js, SubScan) and they are drawn
       here like OpenSubtitles' ones, filled in as the file comes. Signs placed on the picture and drawings are left out. */
    var OWN_RE = /^(http:\/\/[^\/]+:876\d\/bt\/[0-9a-f]{40}\/-?\d+)/i;
    var engineTracks = {};           // the engine's list of a file's text subtitles, by link
    function fileSubs() {
        var c = TV.player.current(), u = c ? String(c.url || "") : "";
        if (!(TV.TIZEN || TV.WEBOS || TV.DESKTOP) || !OWN_RE.test(u)) return [];
        var info = TV.mkv && TV.mkv.info ? TV.mkv.info(u) : null;
        var text = info ? info.subs.filter(function (s) { return /^S_TEXT\//i.test(s.codec || ""); }) : engineTracks[u] || [];
        if (!text.length) return [];
        var tvN = TV.player.tracks().filter(function (t) { return t.type === "TEXT"; }).length;
        if (tvN >= text.length) return [];
        return tvN ? text.filter(function (s) { return /^S_TEXT\/(ASS|SSA)$/i.test(s.codec); }) : text;
    }
    function fileCues(list) {
        var out = [];
        list.forEach(function (c) {
            var t = String(c[2] || "");
            if (/\{[^}]*\\p[1-9]/.test(t) || /\{[^}]*\\(pos|move)\s*\(/.test(t)) return;
            var h = cleanSub(t.replace(/\\h/g, " ").replace(/\\n/g, " "));
            if (h) out.push({ s: c[0], e: c[1], h: h });
        });
        return out.sort(function (a, b) { return a.s - b.s; });
    }
    function useFileSub(t, auto) {
        var c = TV.player.current(), m = c && OWN_RE.exec(String(c.url || ""));
        if (!m) return;
        stopExt(); putSub("");
        if (!(dualOn() && subsOn)) { TV.player.subtitlesOff(true); subsOn = false; }
        var my = vod, num = t.num, url = m[1] + "/subs?n=" + num;
        ext = { id: "mkv:" + num, file: num, cues: [], raw: -1, name: trackLabel(t, 0).label, at: 0, t0: Date.now() };
        startExt();
        TV.log("subtitles: track " + num + " of the file (" + (t.lang || "?") + ", " + t.codec + ") drawn by APL TV" + (auto ? ", from your settings" : ""));
        var mine = ext;
        (function tick() {
            if (vod !== my || ext !== mine) return;
            mine.tick = tick;
            TV.http(url, { timeout: 6000 }).then(function (r) {
                if (vod !== my || !ext || ext.file !== num) return;
                var j = {}; try { j = JSON.parse(r.text || "{}"); } catch (e) {}
                var list = j.cues || [];
                if (list.length !== ext.raw) { ext.raw = list.length; ext.cues = fileCues(list); ext.at = 0; }
                if (j.done || j.bad || j.none) { TV.log("subtitles of the file: " + ext.cues.length + " lines" + (j.jumps ? ", " + j.jumps + " jumps" : "")); return; }
                // often at first (the lines of the first minutes come with the first pieces), then every 3 s
                ext.poll = setTimeout(tick, Date.now() - mine.t0 < 15000 ? 700 : 3000);
            }, function () { if (vod === my && ext && ext.file === num) ext.poll = setTimeout(tick, 4000); });
        })();
    }
    /* Your subtitle languages, among the file's tracks the TV does not list: the engine knows them from the file's
       first piece, already there when the picture comes (the app's own read of the start took up to 12 s) */
    function autoFileSub(heard, my) {
        var c = TV.player.current(), u = c && String(c.url || ""), m = u && OWN_RE.exec(u), tries = 0;
        if (!m || !(TV.TIZEN || TV.WEBOS || TV.DESKTOP)) return;
        if (osMem().one) return;                           // the OpenSubtitles chosen for this very video come back instead
        fileAsk = my;
        function asked() { if (fileAsk === my) fileAsk = null; }
        (function ask() {
            if (vod !== my || ext || subsOn) { asked(); return; }
            TV.http(m[1] + "/subs", { timeout: 3000 }).then(function (r) {
                var j = {}; try { j = JSON.parse(r.text || "{}"); } catch (e) {}
                if (j.tracks) { engineTracks[u] = j.tracks; pick(); asked(); }
                else if (!j.none && !j.bad && ++tries < 40) setTimeout(ask, 400); else asked();
            }, function () { if (++tries < 40) setTimeout(ask, 800); else asked(); });
        })();
        function pick() {
            if (vod !== my || ext || subsOn || subMem() === "off") return;
            var list = fileSubs();
            if (!list.length) return;
            var sw = subWants(heard), signs = signsIn(heard), hit = null;
            var full = list.filter(function (t) { return !isForced(t); }), forced = list.filter(isForced);
            function first(l, lang) { var h = null; l.forEach(function (t) { if (!h && norm(t.lang) === lang) h = t; }); return h; }
            for (var j = 0; j < sw.length && !hit; j++) {
                var s = sw[j];
                if (!s || s === "off") continue;
                if (s === "auto") { if (heard && heard !== TV.lang) hit = first(full, TV.lang) || first(forced, TV.lang); continue; }
                hit = first(full, s) || first(forced, s);
            }
            if (!hit && signs) hit = first(forced, signs);
            if (hit) useFileSub(hit, true);
        }
    }
    // (2.6) js/subtools.js found where these lines belong: moved there, and kept for the next time
    function moveExt(id, d, k) {
        if (!ext || ext.id !== id || !ext.of) return;
        if (delayMs) setDelay(0);
        ext.cues.forEach(function (c) { c.s = Math.round(c.s * k + d); c.e = Math.round(c.e * k + d); });
        ext.d = Math.round(ext.d * k + d); ext.k *= k; ext.at = 0;
        ext.of.fix = [ext.d, ext.k];
        if (isOS(ext.of)) setOsMem(ext.of);
        refreshPop();
    }
    function setDelay(d) {
        delayMs = Math.max(-60000, Math.min(60000, d));
        // (2.0) a series keeps its subtitles' delay for its next episodes
        if (vod && vod.ep && vod.item) { var sd = TV.load("subDelay", {}) || {}, ks = Object.keys(sd); if (ks.length > 200) delete sd[ks[0]]; if (delayMs) sd[vod.item.id] = delayMs; else delete sd[vod.item.id]; TV.save("subDelay", sd); }
        TV.log("subtitle delay " + delayMs + " ms" + (ext ? " (OpenSubtitles)" : subsOn ? " (the video's own)" : ""));   // to follow it on the LG
        if (ext) { var om = TV.load("subOS", {}) || {}, ok1 = osMemKey(); if (ok1 && om[ok1] && om[ok1].id === ext.id) { om[ok1].d = delayMs; TV.save("subOS", om); } }
        TV.player.subtitleDelay(delayMs);                  // the video's own subtitles move too
        refreshPop();
    }
    function fmtDelay() { var s = delayMs / 1000; return (s > 0 ? "+" : s < 0 ? "−" : "") + Math.abs(s).toFixed(2).replace(".", TV.lang === "fr" || TV.lang === "es" || TV.lang === "pl" || TV.lang === "it" || TV.lang === "pt" || TV.lang === "de" || TV.lang === "tr" ? "," : ".") + " s"; }

    /* ---------- the menus above the buttons (Apple TV style) ---------- */
    function subsItems() {
        var tr = TV.player.tracks(), subs = tr.filter(function (t) { return t.type === "TEXT"; }), curS = TV.player.currentTrack("TEXT"), items = [];
        items.push({ label: T("Off"), check: !subsOn && !ext, run: function () { TV.player.subtitlesOff(true); subsOn = false; silentOn = -1; stopExt(); putSub(""); putSub2(""); setSubMem("off"); closePop(); } });
        subs.forEach(function (s, i) {
            var tl = trackLabel(s, i);
            items.push({ label: tl.label, sub: tl.sub + (dualOn() && ext ? (tl.sub ? " · " : "") + T("Above") : ""), check: subsOn && (!ext || dualOn()) && s.index === curS, run: function () {
                if (!(dualOn() && ext)) { stopExt(); putSub(""); }        // two at once: OpenSubtitles' stay below
                TV.player.subtitlesOff(false); TV.player.selectTrack("TEXT", s.index); subsOn = true; setSubMem(memOf(s)); closePop();
            } });
        });
        fileSubs().forEach(function (s, i) {
            var tl = trackLabel(s, subs.length + i);
            items.push({ label: tl.label, sub: tl.sub, check: !!ext && ext.file === s.num, run: function () { useFileSub(s, false); setSubMem(memOf(s)); closePop(); } });
        });
        // (2.5) js/downloads.js: the text subtitles downloaded beside the file
        if (mode === "vod" && TV.downloads && TV.downloads.subItems) TV.downloads.subItems(vod, useOS).forEach(function (x) { x.check = !!ext && ext.id === x.id; items.push(x); });
        // (3.1) js/folders.js: the ones beside a file of this device
        if (mode === "vod" && TV.folders) TV.folders.subItems(vod, useOS, setSubMem).forEach(function (x) { x.check = !!ext && ext.id === x.id; items.push(x); });
        if (mode === "vod" && !TV.NO_ADDONS) {
            var mixed = os.list.some(function (o) { return o.from; });          // (3.9.2) your addons' too: each says where it comes from
            items.push({ head: mixed ? T("Online") : "OpenSubtitles" });
            if (os.state === "idle") items.push({ label: T("Find Subtitles"), icon: "search", keep: true, run: findOS });
            else if (os.state === "loading") items.push({ label: T("Searching…"), keep: true, run: function () {} });
            else if (os.state === "none") items.push({ label: T("None found for this video"), keep: true, run: function () {} });
            else if (os.state === "error") items.push({ label: T("Not available right now. Try again"), keep: true, run: findOS });
            else {
                // your languages first (8 at most); the others behind "Other Languages"
                var mine = os.list.filter(function (o) { return o.rank < 9; }), others = os.list.length - Math.min(mine.length, 8);
                (os.expanded ? os.list.slice(0, 80) : mine.slice(0, 8)).forEach(function (o) {
                    items.push({ label: o.name, sub: os.loadingId === o.id ? T("Downloading…") : [mixed ? o.from || "OpenSubtitles" : "", o.exact ? T("Made for this file") : "", o.release].filter(Boolean).join(" · "), check: ext && ext.id === o.id, keep: true, run: function () { useOS(o); } });
                });
                if (!os.expanded && others > 0) items.push({ label: T("Other Languages ({n})", { n: others }), keep: true, run: function () { os.expanded = true; } });
            }
        }
        items.push({ head: T("Settings") });
        items.push({ label: T("Two Subtitles at Once"), value: dualOn() ? T("On") : T("Off"), sub: TV.NO_ADDONS ? "" : T("The video's own above, OpenSubtitles' below"), keep: true, run: function () {
            TV.setPref("subDual", !dualOn());
            if (!dualOn() && ext && subsOn) { TV.player.subtitlesOff(true); subsOn = false; putSub2(""); }
        } });
        if (mode === "vod" && TV.learn && TV.learn.can()) { var ln = TV.learn.item(), lr = ln.run; ln.run = function () { closePop(); lr(); }; items.push(ln); }          // (2.6)
        items.push({ label: T("Delay"), value: fmtDelay(), keep: true, run: function () { openPop("sync"); } });
        if (ext && ext.cues.length && ext.of && TV.subtools) items.push({ label: T("Automatic Timing"), lock: !TV.supporter(), sub: T("From the video's own lines"), run: function () {
            closePop();
            if (!TV.supporter()) { TV.becomeSupporter(T("Automatic subtitle timing")); return; }
            TV.subtools.begin(true);
        } });
        if (ext && ext.cues.length) items.push({ label: T("Sync to a Line"), sub: T("OK the moment you hear it"), keep: true, run: function () { openPop("line"); } });
        items.push({ label: T("Subtitle Style"), run: function () { closePop(); styleMenu(); } });
        // (2.5) js/phonesubs.js: right under Off, a phone's own subtitles
        if (mode === "vod" && TV.phoneSubs && TV.room.can()) items.splice(1, 0, TV.phoneSubs.item(closePop));
        return items;
    }
    function audioItems() {
        var tr = TV.player.tracks(), audio = tr.filter(function (t) { return t.type === "AUDIO"; }), curA = TV.player.currentTrack("AUDIO");
        var codecs = { "audio/x-ac3": "Dolby Digital", "audio/ac3": "Dolby Digital", "audio/x-eac3": "Dolby Digital Plus", "audio/eac3": "Dolby Digital Plus", "audio/mpeg": "MPEG",
                       "audio/x-dts": "DTS", "audio/dts": "DTS", "audio/mp4a-latm": "AAC", "audio/aac": "AAC", "audio/x-opus": "Opus", "audio/opus": "Opus", "audio/x-truehd": "Dolby TrueHD" };
        var items;
        if (!audio.length) {
            var st = TV.player.stats() || {};
            items = [{ label: T("Sound of the Video"), sub: [codecName(st.acodec), chName(st.channels)].filter(Boolean).join(" · "), check: true, run: function () { closePop(); } }];
        } else items = audio.map(function (a, i) {
            // (2.4.2, #152) the names of Stream Info (MP2, MP3, AAC, HE-AAC...), not the codec's code ("MP4A.40.2", "MPEG-L2")
            var cn = codecs[String(a.codec).toLowerCase()] || codecName(a.codec);
            var extra = [a.channels ? (a.channels >= 8 ? "7.1" : a.channels >= 6 ? "5.1" : a.channels == 2 ? T("Stereo") : "") : "", cn].filter(Boolean).join(" · ");
            var tl = trackLabel(a, i);
            return { label: tl.label, sub: [tl.sub, extra].filter(Boolean).join(" · "), check: a.index === curA, run: function () {
                TV.player.selectTrack("AUDIO", a.index); TV.log("audio track " + a.index + " (" + a.lang + ")"); closePop(); setTimeout(TV.quality.refresh, 400);
            } };
        });
        // (3.0) a computer: the file's Dolby tracks, which the browser does not list, looked for when asked (desktop/sound/page.js)
        if (mode === "vod" && global.APLSound && global.APLSound.more()) items.push({ label: T("Look for Dolby Tracks"), icon: "search", keep: true, run: function () { global.APLSound.more(true); } });
        // the language you hear now, for the next movies and episodes
        var now = null;
        audio.forEach(function (a) { if (a.index === curA) now = a; });
        var l = now && norm(now.lang);
        if (audio.length > 1 && l && LANG_NAMES[l] && wantLang(TV.pref("audioLang")) !== l) {
            items.push({ head: T("Settings") });
            items.push({ label: T("Always Start in {lang}", { lang: langName(l, true) }), sub: T("Movies and series that have it"), run: function () {
                TV.setPref("audioLang", l); TV.toast(T("Audio language: {lang}", { lang: langName(l, true) })); closePop();
            } });
        }
        // (2.5) Night Mode and, on a channel, its own volume (js/audiofx.js)
        if (TV.audiofx && TV.audiofx.volumeShown()) {
            if (TV.audiofx.nightShown()) items = items.concat(TV.audiofx.nightRows(null));
            if (mode === "live" && ch) { var vi = TV.audiofx.volumeItem(ch, drawLive); items.push({ label: vi.label, sub: vi.sub, icon: vi.icon, run: function () { closePop(); vi.run(); } }); }
        }
        return items;
    }

    /* ---------- the sound in your language from another version ----------
       A movie or an episode whose sound is not in the language you want (Settings > Audio Language), when another
       version of the same title is (VF, MULTI…): APL TV offers to switch to it, at the same moment. Asked once per
       title; the version chosen is remembered (like Versions on the title's page). */
    var versionAsked = {};
    function versionLang(v, want) {
        var c = D.catOf(v), text = (v.name || "") + " " + (c.name || "") + " " + (c.raw || "");
        if (/\bMULTI\b/i.test(text)) return 2;
        if (want === "fr" && /\b(VFF|VFQ|VFI|VF|TRUEFRENCH|FRENCH)\b/i.test(text)) return 3;
        if (norm(c.lang) === want && !/\b(VOSTFR|VOSTA|VOST|SUBS?|SUBBED|VO)\b/i.test(text)) return 3;
        return 0;
    }
    function offerVersion(audio) {
        var o = vod, it = o && o.item, vs = it && it.versions, want = wantLang(TV.pref("audioLang"));
        if (!open || !vs || vs.length < 2 || !want || want === "orig" || want === "none" || !LANG_NAMES[want]) return;
        var langs = audio.map(function (a) { return norm(a.lang); }).filter(function (l) { return l && l !== "und"; });
        if (!langs.length || langs.indexOf(want) >= 0) return;            // not known, or already there
        var key = (it.title || it.name || "") + ":" + (it.year || "");
        if (versionAsked[key]) return;
        var best = null, bestScore = 0;
        vs.forEach(function (v) { if (v.id === it.id) return; var sc = versionLang(v, want); if (sc > bestScore) { bestScore = sc; best = v; } });
        if (!best) return;
        versionAsked[key] = 1;
        var c = D.catOf(best), q = (String(best.name || "").match(/\b(4K|UHD|FHD|HD|MULTI|VFF|VFQ|VF|TRUEFRENCH|FRENCH)\b/gi) || []).join(" ");
        var what = [c.tag, q].filter(Boolean).join(" · ") || c.name || best.name, L = langName(want, true);
        TV.log("no " + want + " sound in this version: " + what + " offered");
        TV.alert({ title: T("No {lang} sound in this version", { lang: L }),
            message: T("“{title}” also exists in {lang} ({version}). Switch to it, at the same moment?", { title: o.title, lang: L, version: what }),
            buttons: [{ label: T("Watch in {lang}", { lang: L }), run: function () { switchVersion(best); } }, { label: T("Keep This Version") }] });
    }
    function switchVersion(v) {
        var o = vod;
        if (!o || !TV.detail || !TV.detail.playVersion) return;
        var pos = TV.player.position(), old = o.item, ep = o.ep;
        v.versions = old.versions;
        D.preferVersion(v);
        TV.log("version switched for the sound");
        finish(true);
        if (!ep) D.forget(old);                            // its place is in the new version now
        setTimeout(function () { TV.detail.playVersion(v, ep, pos); }, 0);
    }

    /* ---------- Quality: the channel's versions (4K, FHD, HD…) and the stream's own qualities ---------- */
    function variantsOf(c) {
        if (!c) return [];
        if (c.variants && c.variants.length > 1) return c.variants;
        for (var i = 0; i < ctx.length; i++) if (ctx[i].variants && ctx[i].variants.some(function (v) { return v.id === c.id; })) return ctx[i].variants;
        /* #44: a channel opened from Favorites (Home's row too) or Recent is one version alone: its others are found in
           its own category, and the channels of the same name in your other categories join them (a "4K" category's
           SKY SPORTS MAIN EVENT beside the UK one's HD and FHD), best first. (2.4, #132) found by js/data.js, which the
           replay of a favorite uses too */
        return TV.pref("mergeQuality") && D.variantsOf ? D.variantsOf(c) : [];
    }
    /* (2.1.1, #84) What your Stremio addons found for the movie or episode playing (asked for its page, kept 10 minutes):
       another one played from the same moment, without going back to the page */
    function addonStreams() {
        if (mode === "live" || !vod || !vod.item || !TV.stremio || !TV.stremio.foundFor || !TV.detail || !TV.detail.playVersion) return null;
        var u = /^stremio:/.test(String(vod.url || "")) ? vod.url : !vod.ep && vod.item._sUrl || "", r = u && TV.stremio.foundFor(u);
        return r && r.playable && r.playable.length > (/^stremio:/.test(String(vod.url || "")) ? 1 : 0) ? { url: u, list: r.playable, from: /^stremio:/.test(String(vod.url || "")) } : null;
    }
    /* (3.8.8, #227) The same for a live channel or a match of an addon: its other streams */
    function liveStreams() {
        var u = mode === "live" && ch && !ch.own && TV.stremio && TV.stremio.liveList ? D.streamUrl(ch) : "", r = u && TV.stremio.isLiveUrl(u) ? TV.stremio.liveList(u) : null;
        if (r) r.url = u;
        return r;
    }
    // the button's name: Versions when the addons' streams are all it holds
    function qLabel() { return liveStreams() || (addonStreams() && !(streamQ && streamQ.list.length > 1)) ? T("Versions") : T("Quality"); }
    function hasQuality() { return (mode === "live" && (variantsOf(ch).length > 1 || !!liveStreams())) || !!(streamQ && streamQ.list.length > 1) || !!addonStreams(); }
    function watchQualities() {
        var pc = TV.player.current();
        if (pc !== qFor) { qFor = pc; streamQ = null; qAsked = false; }
        // (3.9.1, #266) started before a slow addon answered: its versions bring the button once they are there
        if (pc && qAsked && mode === "vod" && vb && !pop && !pip && vb.kinds.indexOf("quality") < 0 && addonStreams() && vodIcons().indexOf("quality") >= 0) iconsAgain();
        if (!pc || qAsked || TV.player.state() !== "PLAYING") return;
        qAsked = true;
        TV.player.qualities().then(function (q) {
            if (!open || TV.player.current() !== pc) return;
            // (2.5.6) what the bar shows, not what is known now: a movie played straight from Continue Watching has its bar drawn
            // before the addons answered, and its Versions button never came
            // (3.8.8) a live channel's too: its addon's streams are known once it plays, and its bar was drawn before
            var had = mode === "live" ? (liveKinds || []).indexOf("quality") >= 0 : !vb ? hasQuality() : vb.kinds.indexOf("quality") >= 0;
            streamQ = q;
            if (q) TV.log("stream qualities: " + q.list.map(function (x) { return x.h ? x.h + "p" : mbps(x.bw); }).join(", ") + (q.native ? " (player)" : ""));
            if (hasQuality() !== had) { if (mode === "live") drawLive(); else iconsAgain(); }
        });
    }
    // the video's bar with the buttons of now, the focus on the same one
    function iconsAgain() {
        var was = vb && vb.kinds ? vb.kinds[iconIndex] : null, ks = vodIcons();
        vb = null;
        iconIndex = was && ks.indexOf(was) >= 0 ? ks.indexOf(was) : Math.min(iconIndex, ks.length - 1);
        drawVod();
    }
    function qName(q) { return q.h ? q.h + "p" + (q.h >= 2000 ? " · 4K" : q.h >= 1080 ? " · Full HD" : q.h >= 720 ? " · HD" : "") : mbps(q.bw); }
    function qualityItems() {
        var items = [], vs = mode === "live" ? variantsOf(ch) : [];
        if (vs.length > 1) {
            items.push({ head: T("Versions of This Channel") });
            vs.forEach(function (v) {
                items.push({ label: v.q || T("Standard"), sub: v.raw || v.name, check: !!ch && v.id === ch.id, run: function () {
                    closePop();
                    if (!ch || v.id === ch.id) return;
                    if (tsh) tsLive(true);
                    ch = v; lastLive = v;              // another version of the same channel: the channel before stays
                    errBox.classList.remove("is-on");
                    drawLive(); show();
                    if (!tsAuto(v)) TV.live.playChannel(v, TV.player.FULL); if (onZap) onZap(v);
                } });
            });
        }
        var ls = liveStreams();
        if (ls) {
            var from = "";
            ls.list.forEach(function (x, i) {
                if (i === 0 || x.addon !== from) items.push({ head: from = x.addon || "Stremio" });
                items.push({ label: x.label, sub: x.sub, check: i === ls.on, run: function () {
                    closePop();
                    if (i === ls.on || !ch) return;
                    if (tsh) tsLive(true);
                    TV.stremio.livePick(ls.url, i);
                    TV.toast(T("Version changed: {name}", { name: x.label }));
                    errBox.classList.remove("is-on"); stateBox.classList.add("is-on");
                    drawLive(); show();
                    if (!tsAuto(ch)) TV.live.playChannel(ch, TV.player.FULL);
                } });
            });
        }
        if (streamQ && streamQ.list.length > 1) {
            items.push({ head: T("Stream Quality") });
            var pick = function (id) { return function () { closePop(); streamQ.current = id; stateBox.classList.add("is-on"); TV.player.setQuality(id); show(); }; };
            items.push({ label: T("Automatic"), sub: T("The best your connection allows"), check: streamQ.current === "auto", run: pick("auto") });
            streamQ.list.forEach(function (q) { items.push({ label: qName(q), sub: q.bw ? mbps(q.bw) : "", check: streamQ.current === q.id, run: pick(q.id) }); });
        }
        var as = addonStreams();
        if (as) {
            var cur = TV.stremio.chosen(as.url);
            // (2.5.5, #84) under the name of the addon each came from
            // (2.5.9, #84) its 5 best ones, then the others when asked
            TV.stremio.byAddon(as.list).forEach(function (g) {
                items.push({ head: g.name });
                var all = g.list, isOn = function (e) { return as.from && (cur ? e.x.link === cur : e.i === 0); };
                if (all.length > 6 && !(pop && pop.all && pop.all[g.name])) g.list = all.filter(function (e, n) { return n < 5 || isOn(e); });
            g.list.forEach(function (e) {
                var x = e.x, i = e.i, on = as.from && (cur ? x.link === cur : i === 0);
                items.push({ label: e.label, value: TV.stremio.tagOf(x).tag || "", check: on, run: function () {
                    closePop();
                    if (on) return;
                    var pos = TV.player.position(), it = vod.item, ep = vod.ep;
                    TV.stremio.choose(as.url, x);
                    TV.log("version switched in the player: " + x.label);
                    TV.toast(T("Version changed: {name}", { name: x.label }));
                    finish(true);
                    setTimeout(function () { TV.detail.playVersion(it, ep, pos); }, 0);
                } });
            });
            if (all.length > g.list.length) items.push({ label: T("{n} More", { n: all.length - g.list.length }), keep: true, run: function () { if (pop) { pop.all = pop.all || {}; pop.all[g.name] = 1; } } });
            });
        }
        if (!items.length) items.push({ label: T("Only one quality"), run: function () { closePop(); } });
        return items;
    }

    /* ---------- Stream Info: what plays, as the player sees it (kept current while it is open) ---------- */
    function mbps(b) { b = +b || 0; return b >= 1e6 ? (b / 1e6).toFixed(b >= 1e7 ? 0 : 1) + " Mb/s" : Math.round(b / 1000) + " kb/s"; }
    var CODECS = [[/^(avc|h\.?264|x264)/, "H.264"], [/^(hvc|hev|h\.?265|x265)/, "HEVC"], [/^av0?1/, "AV1"], [/^vp0?9/, "VP9"], [/^vp0?8/, "VP8"],
                  [/^(mpeg2|mp2v|mpeg-2|mpeg2video)/, "MPEG-2"], [/^(mp4a\.(69|6b|40\.34)|mp3|mpga)/, "MP3"], [/^mp4a\.40\.(5|29)$/, "HE-AAC"], [/^(mp4a|aac|mpeg4-generic)/, "AAC"],
                  [/^(ac-?3|dolby ?digital$)/, "Dolby Digital"], [/^(ec-?3|e-?ac-?3)/, "Dolby Digital Plus"], [/^ac-?4/, "Dolby AC-4"], [/^(true-?hd|mlp)/, "Dolby TrueHD"], [/^(dolby-vision|dv(h|a)[e1v])/, "Dolby Vision"],
                  [/^dts[-.]?(hd|h|l|ma)/, "DTS-HD"], [/^dts/, "DTS"], [/^opus/, "Opus"], [/^flac/, "FLAC"],
                  [/^(mp2|mpeg-?l2)$/, "MP2"], [/^(mp1|mpeg-?l1)$/, "MP1"], [/^(mpeg|mp2|mp1)/, "MPEG"], [/^(pcm|lpcm|raw)/, "PCM"]];      // (2.4.2, #152) MP2 and MP1 by name
    function codecName(c) {
        var x = String(c || "").toLowerCase().replace(/^(video|audio)\//, "").replace(/^(x-|vnd\.)/, "").trim();
        if (!x) return "";
        for (var i = 0; i < CODECS.length; i++) if (CODECS[i][0].test(x)) return CODECS[i][1];
        return x.toUpperCase();
    }
    function chName(n) { n = +n || 0; return n >= 8 ? "7.1" : n >= 6 ? "5.1" : n === 2 ? T("Stereo") : n === 1 ? "Mono" : n ? n + " ch" : ""; }
    function infoItems() {
        var s = TV.player.stats() || {}, items = [];
        function row(label, value) { if (value) items.push({ label: label, value: value, run: function () {} }); }
        var fps = +s.fps ? Math.round(+s.fps * 100) / 100 : 0;
        row(T("Picture"), s.w ? s.w + " × " + s.h + (fps ? " · " + T("{n} fps", { n: fps }) : "") : "");
        row(T("Video Format"), [codecName(s.vcodec), s.hdr || (qctx() && TV.quality.marksOf(qctx()).filter(function (x) { return x.p === 2; }).map(function (x) { return x.t; })[0]) || ""].filter(Boolean).join(" · "));
        row(T("Video Bitrate"), +s.vbitrate > 0 ? mbps(s.vbitrate) : "");
        row(T("Sound"), [codecName(s.acodec), chName(s.channels), +s.rate ? (s.rate >= 1000 ? Math.round(s.rate / 100) / 10 : s.rate) + " kHz" : "", +s.abitrate > 0 ? mbps(s.abitrate) : ""].filter(Boolean).join(" · "));
        // (3.4, #152) Android (SoundLevel.java): no sound in the room, is it the stream or what comes after?
        row(T("Sound Level"), s.level === undefined ? "" : s.level < -900 ? T("Silent: this stream sends no sound") : s.level + " dB");
        row(T("Connection Speed"), +s.bandwidth > 0 ? mbps(s.bandwidth) : "");
        row(T("Buffer"), s.buffered !== undefined && s.buffered >= 0 ? T("{n} s ahead", { n: Math.round(s.buffered) }) : "");
        row(T("Dropped Frames"), s.dropped !== undefined ? String(s.dropped) + (s.frames ? " / " + s.frames : "") : "");
        if (streamQ && streamQ.list.length > 1) row(T("Stream Quality"), streamQ.current === "auto" ? T("Automatic") : qName(streamQ.list.filter(function (q) { return q.id === streamQ.current; })[0] || {}));
        row(T("Stream"), [s.format || "", s.engine || ""].filter(Boolean).join(" · "));
        // (2.5) a title written as HDR or Dolby Vision that plays without it: why, when it is certain (js/quality.js)
        var qwhy = TV.quality.why(qctx() && qctx().name);
        if (qwhy) items.push({ label: qwhy, run: function () {} });
        if (items.length < 2) items.unshift({ label: T("Waiting for the picture…"), run: function () {} });
        return items;
    }
    /* Picture Size: the whole picture (black bars if needed), stretched to the whole screen, or the shape the video asks for */
    function pictureItems() {
        var cur = TV.pref("pictureMode") || "fit", shape = TV.player.shape();
        if (cur === "zoom" && !TV.player.canZoom()) cur = "fit";
        // (2.1.2) a phone: Zoom, the whole screen filled as YouTube does it (two fingers apart in a film, js/osd.js pinch); (3.9) every screen that can
        var zoom = TV.player.canZoom() ? [["zoom", T("Zoom to Fill"), T("The whole screen filled, the edges of the picture cut off")]] : [];
        return [["fit", T("Fit to Screen"), T("The whole picture, with black bars if it is not 16:9")]].concat(zoom, [
                ["fill", T("Fill the Screen"), T("Stretched to the whole screen, no black bars")],
                ["auto", T("Original Shape"), T("The shape the video asks for: for old 4:3 channels that look squeezed")]]).map(function (m) {
            return { label: m[1], sub: m[2], check: !shape && m[0] === cur, run: function () { TV.player.setShape(""); TV.setPref("pictureMode", m[0]); TV.player.setPicture(m[0]); closePop(); } };
        }).concat(["4:3", "16:9", "2.35:1"].map(function (s) {
            // (2.4.9, #175) forced, for what is playing only
            return { label: s, sub: ch && !vod ? T("Forced, for this channel only") : T("Forced, for this title only"), check: shape === s, run: function () { TV.player.setShape(s); closePop(); } };
        })).concat(TV.sharper ? [TV.sharper.item(function () { closePop(true); })] : []);           // js/sharper.js
    }
    function itemsFor(kind) { return kind === "subs" ? subsItems() : kind === "picture" ? pictureItems() : kind === "quality" ? qualityItems() : kind === "info" ? infoItems() : audioItems(); }
    var POP_TITLE = { subs: "Subtitles", picture: "Picture Size", quality: "Quality", info: "Stream Info", audio: "Audio" };
    var BTN_ICON = { subs: "cc", audio: "speaker", quality: "quality", picture: "aspect", pip: "pip", info: "info", more: "more", startover: "restart", progs: "history" };
    /* (2.3) buttons other files put in the player's bar and its menu: Watch on TV (js/remote.js), AirPlay and Cast
       (js/cast.js). { id, icon (a name, or a function), label (a function), show(mode): there now, run() } */
    var extras = [], liveKinds = null;
    function extraOf(k) { if (k === "t:back" || k === "t:fwd") return trioLive(k === "t:fwd"); for (var i = 0; i < extras.length; i++) if (extras[i].id === k) return extras[i]; return null; }
    /* (3.8.7, asked for by Remy: "the three buttons, as TiviMate's player") Settings > Playback > Player Buttons > Back, Play and
       Forward: under the timeline of a movie (▼ reaches them, on Play), and on each side of Pause in Live TV. A touch screen has
       them in the middle of its picture already */
    function trioOn() { return TV.pref("osdTrio") === true && !TV.TOUCH; }
    function trioLive(fwd) { return { id: fwd ? "t:fwd" : "t:back", label: function () { return fwd ? T("Forward") : T("Back"); }, svg: function () { return TV.skipIcon(fwd, skipSec(), 46); }, run: function () { liveSkip(fwd ? 1 : -1); } }; }
    function trioBack() { return !!tsh || !!(TV.catchup && ch && TV.catchup.can(ch, Date.now() - skipSec() * 1000)); }          // (something to go back to)
    function trioRun(i) {
        if (i === 1) { if (scrub) { commitSeek(); return; } TV.player.toggle(); drawVod(); show(TV.player.state() === "PAUSED" ? 0 : 3000); }
        else seek(i ? 1 : -1);
    }
    // bar (2.6): the bar's own buttons, without those in the menu only for now (x.inMenu)
    function extraIds(m, bar) { return extras.filter(function (x) { try { return !!x.show(m) && !(bar && x.inMenu && x.inMenu()); } catch (e) { return false; } }).map(function (x) { return x.id; }); }
    function extraRun(k) { var x = extraOf(k) || shortOf(k); if (!x) return false; try { x.run(); } catch (e) { TV.log("player button " + k + ": " + e.message); } return true; }
    function extraItems(m) { return extraIds(m).map(function (k) { var x = extraOf(k); return { label: x.label(), icon: iconOf(k), run: function () { extraRun(k); } }; }); }
    // (2.5.7) what a button of the bar is called, for the TV's Voice Guide (js/voiceguide.js) and Android's TalkBack
    function nameOfIcon(k) {
        var x = extraOf(k), s = !x && shortOf(k);
        if (s) return s.label;
        if (x) { try { return String(x.label() || ""); } catch (e) { return ""; } }
        return { subs: T("Subtitles"), audio: T("Audio"), quality: qLabel(), picture: T("Picture Size"), pip: T("Picture in Picture"), info: T("Stream Info"), more: T("More"), startover: T("Start Over"), progs: progLabel(), ts: tsh && tsh.paused ? T("Play") : T("Pause") }[k] || "";
    }
    function iconOf(k) { var x = extraOf(k) || shortOf(k); return x ? (typeof x.icon === "function" ? x.icon() : x.icon) : BTN_ICON[k]; }
    /* Sync to a line: the next words of the subtitles are shown, OK the moment you hear them said, and the delay is
       set from that (a quarter of a second taken off for the time the thumb takes). ◀ ▶ another line. */
    function lineFrom(t) {
        var c = ext ? ext.cues : [], i = 0;
        while (i < c.length && (c[i].s + delayMs < t || !c[i].h)) i++;
        return Math.min(i, Math.max(0, c.length - 1));
    }
    function lineStep(d) {
        var c = ext ? ext.cues : [], i = pop.line + d;
        while (i >= 0 && i < c.length && !c[i].h) i += d;
        if (i < 0 || i >= c.length) { TV.sound.edge(); return; }
        pop.line = i; TV.sound.tick(); refreshPop();
    }
    function lineHeard() {
        var c = ext && ext.cues[pop.line];
        if (!c) return;
        setDelay(Math.round((nowMs() - c.s - 250) / 50) * 50);
        TV.toast(T("Subtitles synced ({d})", { d: fmtDelay() }));
        openPop("subs");
    }
    var lineTimer = null;
    function openPop(kind) {
        clearInterval(lineTimer);
        pop = { kind: kind, index: 0 };
        if (kind === "line") {
            if (!ext || !ext.cues.length) { pop.kind = "subs"; kind = "subs"; }
            else { pop.line = lineFrom(nowMs() + 4000); lineTimer = setInterval(function () { if (pop && pop.kind === "line") refreshPop(); else clearInterval(lineTimer); }, 500); }
        }
        if (kind !== "sync" && kind !== "line") {
            var items = itemsFor(kind);
            for (var i = 0; i < items.length; i++) if (items[i].check) { pop.index = i; break; }
            if (items[pop.index] && items[pop.index].head) pop.index++;
        }
        root.classList.add("has-pop");
        refreshPop();
        show(0);
    }
    function closePop(silent) {
        clearInterval(lineTimer);
        pop = null; root.classList.remove("has-pop");
        if (popEl) { popEl.classList.remove("is-on"); popEl.innerHTML = ""; }
        TV.toastRoom();
        if (!silent && open) { drawBar(); show(); }
    }
    function refreshPop() {
        if (!pop || !popEl) return;
        if (pop.kind === "sync") {
            popEl.innerHTML = "<div class='osd__pophead'>" + esc(T("Subtitle Delay")) + "</div><div class='osd__sync'><span>◀</span><b>" + esc(fmtDelay()) + "</b><span>▶</span></div>" +
                "<div class='osd__pophint'>" + esc(T("◀ ▶ 0.25 s (hold: faster) · a later subtitle: ▶ · OK: done")) + "</div>";
            popEl.className = "osd__pop is-on is-sync";
            return;
        }
        if (pop.kind === "line") {
            var cue = ext && ext.cues[pop.line], inS = cue ? Math.round((cue.s + delayMs - nowMs()) / 1000) : 0;
            popEl.innerHTML = "<div class='osd__pophead'>" + esc(T("Sync to a Line")) + "</div><div class='osd__line'><span>◀</span><b>" + (cue ? cue.h : "") + "</b><span>▶</span></div>" +
                "<div class='osd__pophint'>" + esc(T("OK the moment you hear these words")) + "<br>" +
                esc(inS > 0 ? T("Shown in {n} s with the delay of now", { n: inS }) : inS < 0 ? T("Shown {n} s ago with the delay of now", { n: -inS }) : T("Shown now")) + " · " + esc(T("◀ ▶ another line")) + "</div>";
            popEl.className = "osd__pop is-on is-sync is-line";
            return;
        }
        var items = pop.items = itemsFor(pop.kind);
        if (pop.index >= items.length) pop.index = items.length - 1;
        while (items[pop.index] && items[pop.index].head) pop.index++;
        var html = "<div class='osd__pophead'>" + esc(pop.kind === "quality" ? qLabel() : T(POP_TITLE[pop.kind] || "Audio")) + "</div><div class='osd__poplist'>";
        items.forEach(function (it, i) {
            if (it.head) { html += "<div class='osd__popsec'>" + esc(it.head) + "</div>"; return; }
            html += "<div class='osd__popitem" + (i === pop.index ? " is-focused" : "") + "' data-i='" + i + "'><span class='osd__popcheck'>" + (it.check ? TV.icon("check", 24) : it.lock ? TV.icon("lock", 24) : "") + "</span>" +
                "<span class='osd__poptxt'><b>" + esc(it.label) + "</b>" + (it.sub ? "<small>" + esc(it.sub) + "</small>" : "") + "</span>" + (it.value ? "<em>" + esc(it.value) + "</em>" : "") + "</div>";
        });
        popEl.innerHTML = html + "</div>";
        popEl.className = "osd__pop is-on" + (pop.kind === "info" ? " is-info" : "");
        // (2.5) over a channel's bar, whatever its height (its next programme on a line of its own: the menu lay on its edge)
        var barAt = !TV.PORTRAIT && mode === "live" && root.querySelector(".osd__bar");
        popEl.style.bottom = barAt && barAt.offsetHeight ? root.offsetHeight - barAt.offsetTop + 16 + "px" : "";
        TV.toastRoom();
        var f = popEl.querySelector(".is-focused"), listBox = popEl.querySelector(".osd__poplist");
        if (f && listBox) listBox.scrollTop = Math.max(0, f.offsetTop - listBox.clientHeight / 2 + f.offsetHeight / 2);
    }
    function popKey(code) {
        if (pop.kind === "line") {
            if (code === K.LEFT || code === K.RIGHT) { lineStep(code === K.RIGHT ? 1 : -1); return; }
            if (TV.isBack(code) || code === K.UP || code === K.DOWN) { openPop("subs"); return; }
            return;
        }
        if (pop.kind === "sync") {
            if (code === K.LEFT || code === K.RIGHT) { var step = TV.isHeld() ? 1000 : 250; setDelay(delayMs + (code === K.RIGHT ? step : -step)); TV.sound.tick(); return; }
            if (TV.isBack(code) || code === K.UP || code === K.DOWN) { openPop("subs"); return; }
            return;
        }
        var items = pop.items || [], i = pop.index;
        if (code === K.UP || code === K.DOWN) {
            var d = code === K.UP ? -1 : 1, j = i + d;
            while (items[j] && items[j].head) j += d;
            if (j < 0 || j >= items.length) { TV.sound.edge(); return; }
            pop.index = j; TV.sound.tick(); refreshPop(); return;
        }
        if (TV.isBack(code) || code === K.LEFT || code === K.RIGHT) { closePop(); return; }
    }
    function popOk() {
        if (pop.kind === "line") { lineHeard(); return; }
        if (pop.kind === "sync") { openPop("subs"); return; }
        var it = pop.items && pop.items[pop.index];
        if (it && it.run) it.run();
        if (it && it.keep && pop) refreshPop();
    }
    /* Subtitle style, from the player: size, colour, background, position (also in Settings) */
    function styleMenu() {
        function pickFrom(key, title) {
            TV.menu(title, SUB[key.replace("sub", "").toLowerCase()].map(function (o) {
                return { label: T(o[1]), check: TV.pref(key) === o[0], run: function () { TV.setPref(key, o[0]); applySubStyle(); sampleSub(); styleMenu(); } };
            }));
        }
        function nameOf(key) { var l = SUB[key.replace("sub", "").toLowerCase()]; for (var i = 0; i < l.length; i++) if (l[i][0] === TV.pref(key)) return T(l[i][1]); return ""; }
        sampleSub();
        TV.menu(T("Subtitle Style"), [
            { label: T("Size") + "  ·  " + nameOf("subSize"), run: function () { pickFrom("subSize", T("Size")); } },
            { label: T("Color") + "  ·  " + nameOf("subColor"), run: function () { pickFrom("subColor", T("Color")); } },
            { label: T("Background") + "  ·  " + nameOf("subBg"), run: function () { pickFrom("subBg", T("Background")); } },
            { label: T("Position") + "  ·  " + nameOf("subPos"), run: function () { pickFrom("subPos", T("Position")); } }
        ]);
    }

    /* ---------- live ---------- */
    function simple() { return mode === "live" && !!(TV.simple && TV.simple.on()); }      // (2.3) js/simpletv.js
    /* The programme on now, when it can be watched from its start (the channel's replay, or another version's of it) */
    function startOverOf() {
        if (tsBehind() || !TV.catchup) return null;
        var n = TV.epg.now(ch), c = n && n.cur;
        return c && TV.catchup.can(ch, c[0]) ? c : null;
    }
    function startOver() {
        var p = startOverOf(), c = ch, ctx0 = ctx;
        if (!p) return;
        tsLive(true);
        finish(); TV.catchup.play(c, p, function () { TV.live.play(c, ctx0); }, 0, true);
    }
    function liveIcons() {
        if (simple()) return [];                              // (2.3) Simple TV: the picture alone, no buttons
        var s = TV.player.tracks().filter(function (t) { return t.type === "TEXT"; }).length, out = [];
        if (tsBehind()) out.push("golive");                          // behind live: a button to catch up (no Stop key on many remotes)
        if (prevOk()) out.push("recall");                     // (2.2.1) the channel before, for remotes without PRE-CH
        if (tsOn()) { var tr = trioOn(); if (tr && trioBack()) out.push("t:back"); out.push("ts"); if (tr && tsBehind()) out.push("t:fwd"); }
        if (s) out.push("subs");
        out.push("audio");
        if (hasQuality()) out.push("quality");
        out.push("picture");
        if (pipCan() || sysCan()) out.push("pip");           // (2.4, #142) from Live TV and the Guide too
        if (startOverOf()) out.push("startover");            // (#207) its button too, it was only in the menu
        if (progsCan()) out.push("progs");                   // (3.2, #218) this channel's programmes, its replay
        out = out.concat(extraIds("live"));
        out.push("info");
        if (TV.byHand()) out.push("more");
        if (barSet("live")) return arrangeBar("live", out);
        // a phone upright has room for ten: Start Over is in More too
        ["startover", "progs"].forEach(function (k) { if (TV.PHONE && out.length > 10 && out.indexOf(k) >= 0) out.splice(out.indexOf(k), 1); });
        return out;
    }
    /* (2.0) "more": the player's menu (the remote's OK held: Playback Speed, Watch Together, Sleep Timer, the episode
       before, Favorites, Record…). A mouse and a finger had no way to it: a right click is Back, a finger held is 2×. */
    /* (3.8.1, #223) Settings > Playback > Player Buttons: which ones, in the order you want, with shortcuts of the player's menu.
       osdButtons: { live | vod: { order: [ids], off: { id: 1 }, on: { shortcut: 1 } } }; nothing there: the usual ones. Back to
       Live, and More for a finger or a mouse (their only way to the menu), always stay */
    /* (3.8.2, asked for by Remy) Settings > Playback > Player Buttons > Fold the Buttons Away: the bar shows the title and the
       timeline only, with a small arrow. Its buttons come with ▼ in a movie (on a line under the timeline), ▶ in Live TV, or
       a tap on the arrow. unfolded: opened by a tap; with a remote, the buttons are there while it is on them */
    var unfolded = false;
    function folds() { return TV.pref("osdFold") === true && !simple(); }
    function foldTap() { var on = mode === "live" ? !bar.querySelector(".is-shut") : vb.root.classList.contains("is-open"); unfolded = !on; if (on) zone = mode === "live" ? "live" : "track"; drawBar(); show(); }
    function barSet(m) { var c = TV.pref("osdButtons"); return (c && c[m]) || null; }
    function shorts(m) {
        var live = m === "live", l = [];
        function add(id, icon, label, can, run) { l.push({ id: id, icon: icon, label: label, can: can, run: run }); }
        if (live) {
            add("s:fav", function () { return ch && D.isFav(ch.id) ? "star" : "starLine"; }, T("Favorites"), null, function () { var on = D.toggleFav(ch.id); TV.toast(on ? T("“{name}” added to Favorites", { name: ch.name }) : T("“{name}” removed from Favorites", { name: ch.name })); drawLive(); });
            add("s:rec", "rec", T("Record"), function () { return !!recItems().length; }, function () { TV.menu(T("Record"), recItems()); });
        } else {
            add("s:chap", "list", T("Chapters"), function () { return !!chaptersNow().length; }, chapterMenu);
            add("s:speed", "speed", T("Playback Speed"), function () { return TV.player.canSpeed(); }, speedMenu);
        }
        add("s:mv", "grid", T("Multiview"), function () { return !!mvItems().length; }, function () { var x = mvItems(); if (x.length > 1) TV.menu(T("Multiview"), x); else x[0].run(); });
        add("s:sleep", "moon", T("Sleep Timer"), null, function () { var x = []; sleepItem(x); x[0].run(); });
        add("s:set", "gear", T("Settings"), null, setMenu);
        if (TV.crash) add("s:report", "upload", T("Send a Report"), null, function () { TV.crash.manual(); });          // (3.8.13, #223) right when it happens
        return l;
    }
    // (3.8.7, #223) js/playerset.js: Settings beside the picture
    function setMenu() { TV.playerSettings({ mode: mode, corner: pipCan(), style: styleMenu, after: function () { drawBar(); show(); tickStay(); } }); }
    function setItem(items) { if (!simple()) items.push({ label: T("Settings"), icon: "gear", run: setMenu }); }
    function shortOf(k) { return /^s:/.test(k || "") ? shorts(mode).filter(function (x) { return x.id === k; })[0] || null : null; }
    function recItems() { var n = ch && TV.epg.now(ch), c = n && n.cur; return ch && TV.rec && !ch.own ? TV.rec.items(ch, c && c[1] > Date.now() ? c : null) || [] : []; }
    function mvItems() {
        if (mode === "live") return ch && !ch.own ? TV.multiview.items(ch, function () { finish(); }) : [];
        var x = vod && vod.item && !vod.noResume && TV.multiview.titleItem ? TV.multiview.titleItem(vod.item, { ep: vod.ep || null, url: vod.urlNow || vod.url, start: TV.player.position() }, function () { finish(); }) : null;
        return x ? [x] : [];
    }
    function arrangeBar(m, out) {
        var c = barSet(m), off = c.off || {}, on = c.on || {}, order = c.order || [], all = out.slice();
        shorts(m).forEach(function (s) { var ok = on[s.id]; try { ok = ok && (!s.can || s.can()); } catch (e) { ok = false; } if (ok) all.push(s.id); });
        all = all.filter(function (k) { return k === "golive" || k === "more" || !off[/^t:/.test(k) ? "ts" : k]; });
        function at(k) { if (k === "golive") return -1; if (k === "t:back" || k === "t:fwd") return at("ts") + (k === "t:back" ? -0.4 : 0.4); var i = order.indexOf(k); return i < 0 ? order.length + out.indexOf(k) : i; }
        return all.sort(function (a, b) { return at(a) - at(b); });
    }
    function pipDevice() { return (!TV.PHONE && !TV.PORTRAIT) || sysCan(); }
    // more than one row of them (Settings > Player Buttons): the button above or below, -1 when that row is the last one
    function rowTo(d) {
        var l = [].slice.call(bar.querySelectorAll(".is-rows .pv__btn")), me = l[iconIndex], best = -1, far = 1e9;
        if (!me) return -1;
        l.forEach(function (b, i) { var y = (b.offsetTop - me.offsetTop) * d, x = Math.abs(b.offsetLeft + b.offsetWidth / 2 - me.offsetLeft - me.offsetWidth / 2) + y * 10; if (y > 20 && x < far) { far = x; best = i; } });
        return best;
    }
    // every button of a bar, for Settings: [{ id, label, icon, on, lock }], in its order
    function barList(m) {
        var names = m === "live" ? ["recall", "ts", "subs", "audio", "quality", "picture", "pip", "startover", "progs"] : ["subs", "audio", "quality", "picture", "pip"], c = barSet(m) || {}, l = [];
        if (!TV.helper || !TV.helper.tsStart || TV.pref("timeshift") === false) names = names.filter(function (k) { return k !== "ts"; });
        names = names.filter(function (k) { return k !== "pip" || pipDevice(); });
        extras.forEach(function (x) { if (x.modes && x.modes.indexOf(m) < 0) return; names.push(x.id); });
        names.push("info"); if (TV.TOUCH || TV.DESKTOP) names.push("more");
        names.forEach(function (k) { var lab = k === "recall" ? T("Previous Channel") : k === "ts" ? T("Pause") : k === "progs" ? T("TV Guide") : nameOfIcon(k); if (lab) l.push({ id: k, label: lab, icon: k === "recall" ? "recall" : k === "ts" ? "pause" : iconOf(k), lock: k === "more", on: k === "more" || !(c.off || {})[k] }); });
        var was = mode; mode = m;
        shorts(m).forEach(function (s) { l.push({ id: s.id, label: s.label, icon: typeof s.icon === "function" ? "star" : s.icon, short: true, on: !!(c.on || {})[s.id] }); });
        mode = was;
        var o = c.order || [], ids = l.map(function (x) { return x.id; });
        return l.sort(function (a, b) { function at(x) { var i = o.indexOf(x.id); return i < 0 ? o.length + ids.indexOf(x.id) : i; } return at(a) - at(b); });
    }
    function vodIcons() { var l = vodUsual(); return barSet("vod") ? arrangeBar("vod", l) : l; }
    function vodUsual() { return ["subs", "audio"].concat(hasQuality() ? ["quality"] : [], ["picture"], pipCan() || sysCan() ? ["pip"] : [], extraIds("vod", true), ["info"], TV.byHand() ? ["more"] : []); }
    function drawLive() {
        if (!ch) return;
        var n = TV.epg.now(ch), cur = n && n.cur, next = n && n.next, logo = el("div", "osd__logo");
        // (3.8, #244) behind live: the program of the moment you watch, and one line of time (tsLine), not two
        var tsl = tsLine(), was = tsl && cur && tsAt() < cur[0] ? tsProg(tsAt()) : null;
        if (was) { next = cur; cur = was; }
        TV.logoBox(logo, ch);
        bar.innerHTML = "";
        bar.appendChild(logo);
        var txt = el("div", "osd__txt");
        txt.innerHTML = "<div class='osd__ch'>" + (TV.chNum(ch) ? "<span class='badge'>" + esc(TV.chNum(ch)) + "</span>" : "") + "<b>" + esc(ch.name) + "</b>" + (ch.q ? "<span class='badge'>" + esc(ch.q) + "</span>" : "") +
            (D.isFav(ch.id) ? "<span style='color:#ffd60a;display:flex'>" + TV.icon("star", 24) + "</span>" : "") + "</div>" +
            "<div class='osd__title'>" + esc(cur ? cur[2] : T("No program information")) + "</div>" + (TV.quality.on() ? "<div class='q-row'></div>" : "") +
            (cur && !tsl ? "<div class='osd__time'><span>" + TV.hhmm(cur[0]) + "</span><div class='bar'><i style='width:" + Math.round(TV.epg.progress(cur) * 100) + "%'></i></div><span>" + TV.hhmm(cur[1]) + "</span><span>" +
                esc(T("{n} min left", { n: Math.max(1, Math.round((cur[1] - Date.now()) / 60000)) })) + "</span></div>" : "") +
            (next ? "<div class='osd__next'>" + esc(T("Next")) + " · <b>" + TV.hhmm(next[0]) + "</b>  " + esc(next[2]) + "</div>" : "") + tsl;
        bar.appendChild(txt);
        TV.quality.mount(txt.querySelector(".q-row"), qctx);
        var icons = liveIcons();
        // (2.3) a button that came or went (Cast, Watch on TV): the focus stays on the one it was on
        if (zone === "icons" && liveKinds && liveKinds[iconIndex] && icons.indexOf(liveKinds[iconIndex]) >= 0) iconIndex = icons.indexOf(liveKinds[iconIndex]);
        liveKinds = icons;
        var fold = folds(), shut = fold && !unfolded && zone !== "icons";          // (3.8.2) folded away: Back to Live stays
        root.classList.toggle("has-rows", !shut && !!barSet("live") && icons.length > (TV.PORTRAIT ? 10 : 8));
        if (icons.length) {
            var box = el("div", "pv__icons osd__liveicons" + (icons.length > 7 && !shut ? " is-many" : "") + (root.classList.contains("has-rows") ? " is-rows" : "") + (shut ? " is-shut" : ""));
            if (iconIndex >= icons.length) iconIndex = icons.length - 1;
            icons.forEach(function (k, i) {
                if (shut && k !== "golive") return;
                var on = zone === "icons" && i === iconIndex ? " is-focused" : "";
                if (k === "golive") { box.appendChild(el("div", "pv__btn pv__btn--text" + on, TV.icon("fwd10", 24) + "<span>" + esc(T("Back to Live")) + "</span>")); return; }
                if (k === "recall") { box.appendChild(el("div", "pv__btn pv__btn--text osd__recall" + on, TV.icon("recall", 24) + "<span>" + esc(prevCh.name) + "</span>")); return; }
                var ib = el("div", "pv__btn" + (/^t:/.test(k) ? " pv__skip" : "") + on, /^t:/.test(k) ? extraOf(k).svg() : TV.icon(k === "ts" ? (tsh && tsh.paused ? "play" : "pause") : iconOf(k), 30));
                ib.setAttribute("aria-label", nameOfIcon(k));
                if (k === "matchview") ib.setAttribute("data-tip", k);          // (3.8.3) js/tips.js
                box.appendChild(ib);
            });
            if (fold) box.appendChild(el("div", "osd__fold", TV.icon("chevronDown", 34)));
            bar.appendChild(box);
        }
    }
    function live(c, context, closeCb, zapCb) {
        if (pip) { onClose = null; finish(); }            // (2.0) the corner's channel (or another) full screen: the corner goes
        // (2.2.1) full screen on another channel than the last one watched there: that one becomes "the channel before"
        if (lastLive && lastLive.id !== c.id && !sameChannel(lastLive, c)) prevCh = lastLive;
        // (2.4) the first channel full screen since APL TV opened: the one played before it (Live TV's window, last time)
        if (!lastLive && !prevCh) { var rc = D.recentChannels(); for (var i = 0; i < rc.length; i++) if (!sameChannel(rc[i], c) && !(rc[i].key && rc[i].key === c.key && rc[i].cat === c.cat)) { prevCh = rc[i]; break; } }
        subsOn = false; clearTimeout(subTimer); putSub("");          // (3.9.4) chosen for each channel, as its tracks are
        ch = c; lastLive = c; ctx = context && context.length ? context : [c]; ctxCat = ""; onClose = closeCb; onZap = zapCb;
        lastSeen({ kind: "live", id: c.id });
        vod = null;
        // the spinner as the channel is now (it may have started while the preview was loading), not the last time
        var there = !document.body.classList.contains("is-tuning"), tuning = !!(TV.player.isBuffering() && TV.player.state() !== "PLAYING");          // (is-tuning: js/live.js fullScreen)
        openOsd("live");
        stateBox.classList.toggle("is-on", tuning);
        if (there) { root.classList.add("is-fresh"); void root.offsetWidth; setTimeout(function () { root.classList.remove("is-fresh"); }, 420); }
        drawLive();
        show();
        TV.epg.ensure([c]);
    }
    function zapTo(c, d) {
        if (!c || (ch && c.id === ch.id)) return;
        if (tsh) tsLive(true);
        if (!sameChannel(ch, c)) prevCh = ch;
        subsOn = false; clearTimeout(subTimer); putSub("");
        ch = c; lastLive = c;
        errBox.classList.remove("is-on");
        drawLive(); show();
        TV.epg.ensure([c]);
        clearTimeout(zapTimer);
        if (TV.instant) TV.instant.zap(c, d ? ctx[(indexIn(ctx, c) + d + ctx.length) % ctx.length] : null, function () { return open && mode === "live" && ch === c; });      // (3.0)
        // A short wait: pressing ▲ three times quickly opens only the third channel
        zapTimer = setTimeout(function () { if (!tsAuto(c)) TV.live.playChannel(c, TV.player.FULL); if (onZap) onZap(c); }, 380);
        if (prog) { prog = null; root.classList.remove("has-list"); }
        if (root.classList.contains("has-list")) { vlist.refresh(); } else catsOff();
    }
    function zap(d) {
        var i = indexIn(ctx, ch);
        if (i < 0) i = 0;
        var n = ctx.length;
        if (n < 2) { TV.sound.edge(); return; }
        TV.sound.tick();
        zapTo(ctx[(i + d + n) % n], d);
    }
    function indexIn(arr, c) { for (var i = 0; i < arr.length; i++) if (arr[i].id === c.id || (arr[i].variants && arr[i].variants.some(function (v) { return v.id === c.id; }))) return i; return -1; }
    /* (2.4) favChannels() makes a new list at each call: the list over the picture said the category of the first
       favorite ("Sport") instead of Favorites. The same channels in the same order are the Favorites. */
    function isFavs(l) {
        var f = D.favChannels();
        if (!f.length || l.length !== f.length) return false;
        for (var i = 0; i < f.length; i++) if (!l[i] || l[i].id !== f[i].id) return false;
        return true;
    }
    /* (2.4) the category's name only when the list is that one category: All Channels or Recent said the category
       of their first channel ("News" over 15 channels of every kind) */
    function oneCat() {
        var c0 = ctx[0] || ch;
        return ctx.every(function (c) { return c.cat === c0.cat || (c.variants && c.variants.some(function (v) { return v.cat === c0.cat; })); }) ? D.catOf(c0) : null;
    }
    function listHead(name, n) {
        list.firstChild.innerHTML = "<span class='osd__listcat'>" + esc(name) + "</span><em>" + (catsCan() && !inCats && !root.classList.contains("has-cats") ? "<i class='osd__tocats'>◀ " + esc(T("Categories")) + "</i>" : "") +
            (guideOn() ? "<i>▶ " + esc(T("TV Guide")) + "</i>" : "") + "</em><small>" + n + "</small>";
        // a long name: the hints that have no room for their whole words go, the last one first
        var em = list.querySelector("em"), i;
        while ((i = em.lastChild) && em.scrollWidth > em.clientWidth + 1) em.removeChild(i);
    }
    function openList() {
        var cat = oneCat();
        prog = null; catsOff();
        listHead(ctxCat ? ctxCat.name : isFavs(ctx) ? T("Favorites") : (cat && cat.name) || T("Channels"), ctx.length);
        root.classList.add("has-list");
        vlist.set(ctx, Math.max(0, indexIn(ctx, ch)));
        vlist.setActive(true);
        show(0);
        TV.epg.ensure(ctx.slice(Math.max(0, vlist.index - 5), vlist.index + 10));
    }
    /* The TV guide over the same picture: the channel goes on playing behind it, Back comes back here */
    function guideOn() { return !(TV.SMALL && TV.pref("tvGuide") === false); }
    function openGuide() {
        if (!ch || !guideOn() || !TV.views.guide.openFrom) return;
        TV.views.guide.openFrom(ch, ctx);     // first: the OSD is still open, so Live TV does not stop the picture as it goes
        onClose = null;
        finish();
    }
    function closeList() { prog = null; root.classList.remove("has-list"); catsOff(); show(); }

    /* (3.8.7, #223, asked by paulosantosnovosistema-blip) The other categories without leaving the channel: ◀ in the channel
       list opens them in a column on its left (js/catcol.js, as in Live TV and the Guide). The one you stay on shows its
       channels in the list, the channel goes on; ▶ or OK: to its channels. A channel chosen there: the zapping is in that
       category from then on, and Live TV shows it when you leave. Not upright: no room beside the list */
    function catsCan() { return !TV.PORTRAIT && !!TV.catCol && !!TV.live.catList && !simple(); }
    function catsOff() { inCats = false; brow = null; if (cats) cats.show(false); if (root) root.classList.remove("has-cats"); }
    // the line of the category zapped in: the one chosen here, Favorites, Live TV's when it is the same list, else its own
    function ctxId() {
        if (ctxCat) return ctxCat.id;
        if (isFavs(ctx)) return "fav";
        var id = TV.pref("liveCat"), l = id ? D.channelsIn(id) : [], one = oneCat();
        if (l.length === ctx.length && l[0] && l[0].id === ctx[0].id && l[l.length - 1].id === ctx[ctx.length - 1].id) return id;
        return one ? one.id : "all";
    }
    function catsList() { return TV.catCol.lines(TV.live.catList(), null, TV.live.isPinned); }
    function openCats() {
        if (!cats) cats = TV.catCol.make(root, {
            quiet: true,                                                  // (no bubble over the channel)
            pick: browse,
            leave: function () { if (!vlist.items.length) return false; inCats = false; cats.focus(false); vlist.setActive(true); return true; },
            // every category in a list, by country (a big provider's hundreds)
            act: function () { TV.live.pickCategory(cats.cur, function (c) { if (!root.classList.contains("has-cats")) return; browse(c); cats.used(c.id); cats.o.leave(); }, TV.live.catTop()); }
        });
        if (!root.classList.contains("has-cats")) {
            root.classList.add("has-cats");
            cats.show(true);
            cats.set(catsList(), ctxId());
            listHead(list.querySelector(".osd__listcat").textContent, vlist.items.length);
        }
        inCats = true;
        vlist.setActive(false);
        cats.focus(true);
        TV.sound.tick();
        show(0);
    }
    function browse(c) {
        var l = D.channelsIn(c.id), at = indexIn(l, ch), no = listClip.querySelector(".osd__nochan");
        brow = { cat: { id: c.id, name: c.name }, list: l };
        listHead(c.name, l.length);
        vlist.set(l, Math.max(0, at));
        if (no) listClip.removeChild(no);
        if (!l.length) listClip.appendChild(el("div", "osd__nochan", esc(TV.live.noneText(c.id))));
        TV.epg.ensure(l.slice(Math.max(0, vlist.index - 5), vlist.index + 10));
        show(0);
    }
    // OK on a channel of the list; one of another category: the zapping goes on there
    function pickChan() {
        var c = vlist.current();
        if (!c) return;
        if (brow) { ctx = brow.list; ctxCat = brow.cat; brow = null; }
        if (ch && c.id === ch.id) closeList(); else { zapTo(c); vlist.refresh(); }
    }

    /* (3.2, #218, thanks Upper2810) The programmes of the channel you watch, over its picture, without the Guide: the days its
       provider keeps (its replay), what is on, what comes next. In the channel list's own panel. OK: the replay, or what can
       be done with this one; ◀ ▶ a day before, a day after. */
    var prog = null;                     // while they show: { head: the day said in the title }
    function progBack() {
        var ac = TV.catchup && TV.catchup.archOf(ch);
        return ac && ac.arch && TV.catchup.can(ch, Date.now() - 60000) ? Math.min(30, ac.arch) * 86400000 : 0;
    }
    function progsCan() { return !!ch && !ch.own && guideOn() && !tsBehind() && TV.epg.has(ch); }
    function progLabel() { return progBack() ? T("Replay") : T("TV Guide"); }
    function progReplay(p) { return p[1] <= Date.now() && !p[6] && !!TV.catchup && TV.catchup.can(ch, p[0]); }
    function progItems() {
        var now = Date.now(), from = now - progBack(), out = [], day = "";
        TV.epg.range(ch, from, now + 2 * 86400000).forEach(function (p) {
            if (p[4] || (p[1] <= now && p[0] <= from)) return;                // (the oldest one, begun before the days kept)
            var d = new Date(p[0]).toDateString();
            if (d !== day) { day = d; out.push({ day: TV.reminders.day(p[0]) }); }
            out.push(p);
        });
        return out;
    }
    function openProgs() {
        prog = {};
        zone = "live"; iconIndex = 0;                                     // (3.3, #218) OK is the list's: it opened the list again
        root.classList.add("has-list");
        vlist.setActive(true);
        progLoad();
        show(0);
        if (progBack() && TV.epg.wantPast) TV.epg.wantPast(ch);           // the days before: they come in a moment (onUpdate)
    }
    // the list made again when the guide has more: the focus stays on its programme (what is on now, at first)
    function progLoad() {
        var l = progItems(), had = prog.l, cur = had && vlist.current(), at = -1, now = Date.now(), i;
        if (had && had.length === l.length && !had.some(function (x, k) { return x[0] !== l[k][0] || x[2] !== l[k][2]; })) return;
        for (i = 0; i < l.length; i++) if (!l[i].day && (cur && !cur.day ? l[i][0] <= cur[0] : l[i][0] <= now)) at = i;
        prog.l = l;
        vlist.set(l, at < 0 ? 1 : at);
        progHead();
    }
    function progHead() {
        var p = vlist.current(), day = p && (p.day || TV.reminders.day(p[0])) || "";
        if (prog.head === ch.id + day) return;
        prog.head = ch.id + day;
        list.firstChild.innerHTML = "<span>" + esc(ch.name) + "</span>" + (progBack() && !TV.byHand() ? "<em>◀ ▶ " + esc(T("Change Day")) + "</em>" : "<em></em>") + "<small>" + esc(day) + "</small>";
    }
    function progRow(p) {
        if (p.day) return el("div", "crow crow--day", esc(p.day));
        var now = Date.now(), on = p[0] <= now && p[1] > now, over = p[1] <= now, back = over && progReplay(p), r = el("div", "crow crow--prog" + (over && !back ? " is-over" : ""));
        var icon = back ? "history" : on ? "speaker" : TV.reminders.has(ch, p) ? "bell" : "";
        r.innerHTML = "<div class='crow__num'>" + TV.hhmm(p[0]) + "</div><div class='crow__txt'><div class='crow__name'><span>" + esc(p[2] || "") + "</span></div>" +
            (on ? "<div class='crow__prog'>" + esc(T("{n} min left", { n: Math.max(1, Math.round((p[1] - now) / 60000)) })) + "</div><div class='bar crow__bar'><i style='width:" + Math.round(TV.epg.progress(p) * 100) + "%'></i></div>"
                : "<div class='crow__prog'><bdi>" + esc(T("{n} min", { n: Math.round((p[1] - p[0]) / 60000) })) + "</bdi>" + (p[3] ? " · " + esc(String(p[3]).replace(/\s+/g, " ").slice(0, 90)) : "") + "</div>") + "</div>" +
            (icon ? "<div class='crow__fav'>" + TV.icon(icon, 26) + "</div>" : "");
        return r;
    }
    function progMove(d) {
        if (!vlist.move(d)) { TV.sound.edge(); return; }
        var p = vlist.current();
        if (p && p.day && !(d < 0 && !vlist.index)) vlist.focus(vlist.index + d);
        else if (p && p.day) vlist.focus(1);
    }
    // a day before or after, at about the same hour
    function progDay(d) {
        var l = vlist.items, p = vlist.current(), best = -1, want, from;
        if (!p || p.day) return;
        want = p[0] + d * 86400000; from = new Date(p[0]).toDateString();
        l.forEach(function (x, i) { if (!x.day && (x[0] - p[0]) * d > 0 && new Date(x[0]).toDateString() !== from && (best < 0 || Math.abs(x[0] - want) < Math.abs(l[best][0] - want))) best = i; });
        if (best < 0) { TV.sound.edge(); return; }
        vlist.focus(best); TV.sound.tick();
    }
    function progOk() {
        var p = vlist.current(), c = ch, ctx0 = ctx, now = Date.now(), items = [];
        if (!p || p.day) return;
        function back() { TV.live.play(c, ctx0); }
        if (p[1] <= now) {
            if (progReplay(p)) { finish(); TV.catchup.play(c, p, back, 0, true); }          // (3.8.3, #244) it goes on as the channel did
            else TV.toast(p[6] ? T("Your provider didn't keep this program.") : T("This program is over"));
            return;
        }
        if (p[0] <= now && startOverOf()) items.push({ label: T("Start Over"), icon: "restart", run: startOver });
        items = items.concat(TV.reminders.items(c, p)).concat(TV.rec ? TV.rec.items(c, p) : []);
        items.forEach(function (x) { var run = x.run; x.run = function () { run.apply(this, arguments); if (prog) vlist.refresh(); }; });
        if (items.length) TV.menu(p[2], items); else closeList();
    }

    function liveMenu() {
        // (Supporter) Your Channels: its own menu (js/ownchannels.js); Watch From the Start, then the player's own pages
        if (ch.own && TV.own) {
            var c0 = ch, x0 = ctx, more = [];
            if (liveIcons().indexOf("subs") >= 0) more.push({ label: T("Subtitles"), icon: "cc", run: function () { openPop("subs"); } });
            more.push({ label: T("Audio"), icon: "speaker", run: function () { openPop("audio"); } }, { label: T("Stream Info"), icon: "info", run: function () { openPop("info"); } });
            sleepItem(more); setItem(more);
            TV.own.menu(ch, { more: more, before: function () { finish(); }, back: function () { TV.live.play(c0, x0); }, after: function () { drawLive(); } });
            return;
        }
        var fav = D.isFav(ch.id);
        var items = [
            { label: fav ? T("Remove from Favorites") : T("Add to Favorites"), icon: fav ? "starLine" : "star", run: function () { var on = D.toggleFav(ch.id); TV.toast(on ? T("“{name}” added to Favorites", { name: ch.name }) : T("“{name}” removed from Favorites", { name: ch.name })); drawLive(); } }
        ].concat(TV.multiview.items(ch, function () { finish(); }), [
            TV.channelHideItem(ch)            // the one you are watching keeps playing; it leaves the lists
        ]);
        if (liveIcons().indexOf("subs") >= 0) items.push({ label: T("Subtitles"), icon: "cc", run: function () { openPop("subs"); } });
        items.push({ label: T("Audio"), icon: "speaker", run: function () { openPop("audio"); } });
        // (2.5) this channel's own volume, kept for it (js/audiofx.js; only where the player can: not Samsung's, not LG's)
        if (TV.audiofx && TV.audiofx.volumeShown()) items.push(TV.audiofx.volumeItem(ch, drawLive));
        if (hasQuality()) items.push({ label: qLabel(), icon: "quality", run: function () { openPop("quality"); } });
        if (pipCan() || sysCan()) items.push({ label: T("Picture in Picture"), icon: "pip", run: function () { (sysCan() ? sysStart : pipStart)(); } });
        items = items.concat(extraItems("live"));
        items.push({ label: T("Stream Info"), icon: "info", run: function () { openPop("info"); } });
        // (2.3) js/party.js: a channel watched together, each on the same channel of their own playlists; js/friends.js
        if (TV.party && !tsBehind()) { items.push(TV.party.menuItem()); if (TV.friends) items = items.concat(TV.friends.playerItems()); }
        // (2.5) js/stadium.js, js/radio.js: a match's goal alerts that wait for the picture, the radio's commentary over it
        [TV.stadium, TV.radio].forEach(function (x) { if (x) items = items.concat(x.playerItems(ch)); });
        // the provider's replay: the programme on now, from its start (issue #10)
        var pnow = TV.epg.now(ch), pcur = pnow && pnow.cur;
        /* (2.4, a user's mail) Record from the channel watched full screen too (its programme until the end, or for a
           time): only Live TV's and the Guide's menus had it, and a channel now opens full screen from them */
        if (TV.rec && !simple()) items.splice.apply(items, [1, 0].concat(TV.rec.items(ch, pcur && pcur[1] > Date.now() ? pcur : null)));
        if (!tsBehind()) items.unshift({ label: T("Jump to Live"), icon: "fwd10", sub: T("Opens the channel again, as close to live as your provider allows."), run: jumpLive });
        if (progsCan()) items.unshift({ label: progLabel(), icon: "history", run: openProgs });
        if (startOverOf()) items.unshift({ label: T("Start Over"), icon: "restart", run: startOver });
        if (prevOk()) items.unshift({ label: T("Previous Channel: {ch}", { ch: prevCh.name }), icon: "recall", run: function () { if (!tsAsk(K.PREV_CH)) recall(); } });
        if (tsBehind()) items.unshift({ label: T("Back to Live"), icon: "fwd10", run: function () { tsCatchUp(); } });
        else if (tsOn()) items.unshift({ label: T("Pause Live TV"), icon: "pause", run: function () { tsPause(); } });
        sleepItem(items); setItem(items);
        TV.menu(TV.chTitle(ch), items);
    }

    /* ---------- timeshift: pause a channel, go back in it ----------
       ⏯ (or the bar's first button, or OK while paused) pauses: the helper service (js/helper.js) starts keeping the
       channel from that moment and the player then reads it from the service, so the provider sees one connection.
       While behind live: ◀ ▶ 10 s (held: 30 s), ⏯ pause again, ⏹ or Back to Live (menu) to catch up. Another channel,
       or leaving full screen, goes back to live and the service lets the channel go. */
    function tsOn() { return !(ch && ch.own) && TV.pref("timeshift") !== false && !!TV.helper && !!TV.helper.tsStart && mode === "live" && !simple(); }
    /* (2.4.7, Reddit) Automatic timeshift (Settings > Playback, off at first): a channel opened full screen is kept from its
       first second, so ◀ goes back in it without a pause. The helper reads the channel and the player reads the helper, from
       the start: one connection for the provider, as after a pause, and no cut in the picture later on. tsh is then there
       all along: tsBehind says whether you are behind live (its bar, Back to Live, the warning before it is lost).
       A channel it can't keep, or that fails that way, plays directly, and is not tried again until APL TV restarts.
       (2.5.6, Reddit) "I have to hit pause for it to work", "not working at all on one of my providers": a provider that
       still counted the channel before (one connection at a time) refused it once, and that channel was never kept again;
       a portal's channels (MAG) were left out, and HLS ones, which the helper now keeps too. */
    var tsNot = {}, TS_NEVER = /^(format|drm|audio|key|not MPEG-TS)$/, TS_BUSY = 120000;      // tsNot: until when (ms since 1970)
    /* (2.5.7, Reddit) "Pause is not available for this channel", still, on a TCL: the helper now keeps every kind of channel
       but the protected ones (js/helper.js tsStart raw), a provider that takes its time to let go is asked again three times
       (TS_WAITS), and a channel that can't be kept pauses all the same, for a minute (tsHold). Never a bare refusal.
       tsNever: a channel's reason, once and for all; tsRefused: a playlist's provider that refused every time, until when */
    var TS_WAITS = [700, 2500, 5500], TS_HOLD = 60000, TS_LEAST = 3000, tsNever = {}, tsRefused = {};
    // the language heard now, else the one of Settings, every way to write it: a channel may send each one apart
    function tsLang() {
        var l = "", cur, p = TV.pref("audioLang");
        try { cur = TV.player.currentTrack("AUDIO"); TV.player.tracks().forEach(function (t) { if (t.type === "AUDIO" && t.index === cur) l = t.lang; }); } catch (e) {}
        if (!l && p && p !== "none" && p !== "orig") l = wantLang(p);
        l = norm(l);
        return LANG_ALIASES[l] ? LANG_ALIASES[l].split(" ").join(",") : l;
    }
    function tsAutoOn() { return TV.pref("timeshift") !== false && !!TV.pref("autoTimeshift") && !!TV.helper && !!TV.helper.tsStart && !TV.WEB && !TV.IOS && !simple(); }
    // a TV keeps it in its memory: a few minutes, not the 400 MB of a pause
    // (3.8.3, crash report 479) and never more than a pause may take of what is free now: it took its 200 MB whatever was left
    function tsAutoMax() { return TV.ANDROID || TV.DESKTOP ? 0 : Math.min((TV.SMALL ? 60 : 200) * 1048576, tsFree() ? tsPauseMax() : Infinity); }
    // what the TV says is free (bytes; 0: not said)
    function tsFree() { try { if (TV.TIZEN && global.tizen.systeminfo.getAvailableMemory) return +global.tizen.systeminfo.getAvailableMemory() || 0; } catch (e) {} return 0; }
    /* (3.8.3, #248, crash report 479) a channel paused for minutes, then APL TV closed: nothing said whether it was still paused, or
       opening again. Each step is written with the memory left, on the disk at once (js/core.js blackbox) */
    function tsNote(what) { var f = tsFree(); TV.log("timeshift: " + what + (f ? ", " + Math.round(f / 1048576) + " MB free" : "")); if (TV.blackbox && TV.blackbox.now) TV.blackbox.now(); }
    /* (2.5.5, crash report #367) Pause Live TV kept up to 400 MB in the memory of a Samsung or LG TV, whatever was left of it:
       21 MB on a 2021 Samsung, which closed APL TV. At most 40 % of what the TV says is free; Android and computers write
       on their drive */
    function tsPauseMax() {
        if (TV.ANDROID || TV.DESKTOP) return 0;
        var free = tsFree();
        if (free > 0) return Math.max(20 * 1048576, Math.min(400 * 1048576, Math.round(free * 0.4)));
        return TV.SMALL ? 100 * 1048576 : 0;
    }
    /* (3.9.4, #276, asked by Upper2810) Keep the Pause on a USB Drive: a channel kept by itself is kept there or not at all,
       never a few minutes in the memory instead. With no drive the channel plays directly, and a minute later it is asked again */
    var tsNoDrive = 0;
    function tsDriveOnly() { return !!TV.pref("tsUsb") && (TV.TIZEN || TV.WEBOS); }
    function tsAutoCan(c) {
        if (tsDriveOnly() && tsNoDrive > Date.now()) return false;
        if (!c || c.own || !tsAutoOn() || tsNot[c.id] > Date.now() || (TV.multiview && TV.multiview.isOpen()) || (TV.party && TV.party.active())) return false;
        var s = D.sourceOf(c);
        return !!s && !!(s.type === "stalker" ? TV.stalker : tsSource(c, true));
    }
    // the address the helper is to read: a portal's link is asked first (each may be good for one request only)
    function tsAsked(c) {
        var u = tsSource(c, true);
        if (u) return Promise.resolve(u);
        u = D.streamUrl(c);
        if (!/^stalker:/.test(u) || !TV.stalker) return Promise.reject(new Error("no address"));
        return TV.stalker.resolve(u).then(function (real) { if (!/^https?:\/\//i.test(real)) throw new Error("format"); return { url: real, alt: "" }; });
    }
    // an older helper (a TV's, before 2.5.6) keeps MPEG-TS only: it said yes to an HLS address, and nothing came
    function tsHelperOld(from, info) { return /\.m3u8(\?|#|$)/i.test(from.url) && !info.hls; }
    function tsAuto(c) {
        if (!open || mode !== "live" || !tsAutoCan(c)) return false;
        var max = tsAutoMax(), t0 = Date.now(), my, again = 0;
        var lang = tsLang();
        if (tsh) tsLive(true);
        TV.player.stop();                                          // one connection at a time at the provider
        my = tsh = { auto: true, id: null, ch: c, at: t0, from: t0, segs: [], start: null, pos0: null, paused: false, busy: true, lag: 0, edge: true };
        stateBox.classList.add("is-on");
        function direct(why) {
            if (TS_NEVER.test(why)) tsNever[c.id] = why;
            if (why === "no drive") tsNoDrive = Date.now() + 60000;
            else tsNot[c.id] = Date.now() + (TS_NEVER.test(why) || why === "older helper" ? 1e12 : TS_BUSY);
            TV.log("timeshift: " + c.name + " not kept by itself (" + why + "): played directly");
            if (tsh === my) tsh = null;
            if (open && ch === c) TV.live.playChannel(c, TV.player.FULL);
        }
        function begin() {
            tsAsked(c).then(function (from) {
                if (tsh !== my) return;
                return TV.helper.tsStart(from.url, max, from.alt, lang, tsDriveOnly()).then(function (info) {
                    if (tsh !== my) { if (!tsh) TV.helper.tsStop(); return; }
                    if (tsDriveOnly() && !info.usb) { TV.helper.tsStop(); direct("no drive"); return; }          // (a helper from before 3.9.4)
                    // (a TV's helper from before 2.4.7 would fill its memory: once it is updated)
                    if ((max && !info.max) || tsHelperOld(from, info)) { TV.helper.tsStop(); direct("older helper"); return; }
                    my.id = info.id; my.from = info.from || t0;
                    TV.log("timeshift: " + c.name + " kept from its start" + (info.usb ? " on the USB drive" : ""));
                    tsPlayFrom(my.from, false);
                });
            }).catch(function (e) {
                if (tsh !== my) return;
                // the provider may still count the channel before: once more a second later, as a pause does (2.5.7: and once more)
                if (again < 2 && !e.old && e.message !== "no drive" && !TS_NEVER.test(e.message) && Date.now() - t0 < 8000) {
                    TV.log("timeshift: " + e.message + ", once more in " + (again ? 2.5 : 1) + " s");
                    setTimeout(function () { if (tsh === my) begin(); }, again++ ? 2500 : 1000);
                    return;
                }
                direct(e.message);
            });
        }
        begin();
        return true;
    }
    /* Behind live: paused, going back, or later than the few seconds the player always has (lag, measured when it starts at the edge) */
    function tsBehind() {
        if (!tsh) return false;
        // (3.6.2, #244) back: you went back yourself, by a few seconds only: its bar and ▶ are there all the same
        return !tsh.auto || tsh.paused || tsTarget !== null || !!tsh.back || tsFar();
    }
    // (3.8.7, #248, reported by Upper2810) while it opens there (pos0 not known yet) too: the bar was live TV's for a second after each ▶
    function tsFar() { return tsh.start !== null && !tsh.edge && Date.now() - tsNow() > tsh.lag + 8000; }
    // back to live without losing what is kept (automatic timeshift); a pause's copy ends
    /* (2.6, asked on Reddit) A stream that froze and went on stays late, by as much each time: the channel opened again */
    function jumpLive() {
        TV.log("live: " + ch.name + " opened again, as close to live as it gets");
        if (tsh) { tsLive(); return; }
        TV.live.playChannel(ch, TV.player.FULL);
        if (open) { drawLive(); show(); }
    }
    function tsCatchUp() {
        if (tsh && tsh.full) { tsFresh(); return; }
        if (!tsh || !tsh.auto || !tsh.id) { tsLive(); return; }
        if (tsh.busy) return;
        tsTarget = null; clearTimeout(tsJumpTimer);
        tsh.edge = true; tsh.back = false; tsh.pausedAt = 0;
        tsPlayFrom(Date.now(), false);
    }
    /* (3.9.4, #275, reported by Upper2810) "When I try to return to live TV, nothing happens": the TV had been off all night, the
       helper had given the channel up, and "live" opened the last piece kept, hours old, again and again. A copy that ended
       (given up: err, or let go: full) has no live edge: the channel is opened again, and kept anew.
       tsMine: you are behind live because you chose to (went back, or paused), not because the copy stopped there */
    function tsMine() { return !!tsh && (!tsh.auto || tsh.paused || !!tsh.back || !!tsh.pausedAt || tsTarget !== null); }
    function tsSeen(my, i) {
        my.from = i.from || my.from; my.segs = i.segs || my.segs;
        my.dead = !!i.err && !i.live && !i.full;
        my.full = i.full || (my.dead && my.segs.length ? my.segs[my.segs.length - 1] + 4000 : 0);
    }
    /* Back in front (js/player.js): what you were watching live is live again, from the same copy or anew; back in it, or paused, it
       is where you left it. After ten minutes away, live, but for a pause */
    function tsReturn(my, gap) {
        if (tsh !== my || !my.id || my.asking || my.lost || my.busy) return false;
        var at = my.left || tsNow(), mine = tsMine();
        TV.log("timeshift: back after " + Math.round(gap / 1000) + " s, " + (my.paused ? "paused" : mine && gap < 600000 ? "where it was" : "live"));
        if (my.paused) { tsPlayFrom(my.at, true); return true; }
        if (gap >= 600000) { tsFresh(); return true; }
        if (mine) { tsPlayFrom(at, false); return true; }
        my.edge = true;
        tsPlayFrom(Date.now(), false);
        return true;
    }
    /* { url, alt }: the address the helper is to keep, or null. fresh: the channel's own, else the one playing */
    function tsSource(c, fresh) {
        var HLS = /\.m3u8(\?|$)/i, cur = fresh ? null : TV.player.current(), u = (cur && cur.url) || D.streamUrl(c);   // the real address (a portal's already asked)
        if (/^https?:\/\/(127\.0\.0\.1|localhost)[:\/]/i.test(u)) u = D.streamUrl(c);      // played through the helper: the channel's own
        if (!/^https?:\/\//i.test(u) || /^https?:\/\/(127\.0\.0\.1|localhost)[:\/]/i.test(u)) return null;
        // an Xtream channel in HLS: its MPEG-TS address first, the HLS one when the panel gives none. Another HLS one as it is (2.5.6)
        var src = HLS.test(u) ? D.sourceOf(c) : null;
        return src && src.type === "xtream" ? { url: u.replace(HLS, ".ts$1"), alt: u } : { url: u, alt: "" };
    }
    /* The moment shown (ms since 1970): where the copy started plus how far the player went in it */
    function tsNow() {
        if (!tsh) return Date.now();
        if (tsh.paused || tsh.start === null || tsh.pos0 === null) return tsh.at;
        return Math.min(Date.now(), tsh.start + Math.max(0, TV.player.position() * 1000 - tsh.pos0));
    }
    function tsPlayFrom(t, thenPause) {
        var my = tsh;
        TV.helper.tsInfo(my.id).then(function (info) {
            if (tsh !== my) return;
            tsSeen(my, info);
            if (my.edge && my.full && t > my.full) { TV.log("timeshift: the copy ended" + (info.err ? " (" + info.err + ")" : "") + ", the channel again"); tsFresh(); return; }
            var start = my.segs.length ? my.segs[0] : t;
            my.segs.forEach(function (s) { if (s <= t) start = s; });
            my.start = start; my.pos0 = null; my.at = start; my.paused = false; my.wantPause = !!thenPause; my.busy = false;
            stateBox.classList.add("is-on");
            TV.live.playChannel(my.ch, TV.player.FULL, TV.helper.tsUrl(my.id, start, info.m3u8), {
                onTime: function (ms) {
                    if (tsh !== my) return;
                    if (my.pos0 === null) { my.pos0 = ms; if (my.edge) { my.lag = Math.max(0, Date.now() - my.start); my.edge = false; } else if (!my.wantPause) drawLive(); }
                    if (my.wantPause) { my.wantPause = false; my.at = tsNow(); my.paused = true; my.pausedAt = Date.now(); TV.player.pause(); stateBox.classList.remove("is-on"); drawLive(); show(0); }
                },
                back: function (gap) { return tsReturn(my, gap); },
                over: function () { if (tsh !== my || !tsDone(15000)) return false; setTimeout(function () { if (tsh === my) tsKeptEnd(); }, 0); return true; },
                onError: function () { if (tsh !== my) return false; tsGone(my); return true; }
            });
            drawLive(); show(0);
        }, function () { tsGone(my); });
    }
    /* (3.8.5, #248, asked by Upper2810: "it exited pause and went back to live on its own") The helper says nothing: the TV
       stopped it, short of memory. It starts again in a few seconds and what it kept is still there (service.js tsBack): it is
       asked 4 times before that is given up; paused, the channel stays paused all along */
    function tsGone(my) {
        if (tsh !== my || my.asking) return;
        var n = 0, at = my.paused ? my.at : tsNow(), known = my.goneAt && Date.now() - my.goneAt < 60000;
        if ((my.auto && !tsBehind()) || (known && !my.paused)) { tsLost(); return; }
        my.asking = true; my.goneAt = Date.now();
        (function ask() {
            TV.helper.tsInfo(my.id).then(function (i) {
                if (tsh !== my) return;
                my.asking = false; my.cut = true;
                tsSeen(my, i);
                tsNote("the helper is back, and what it kept (" + Math.round((i.bytes || 0) / 1048576) + " MB)");
                // (what the player still had went on meanwhile: from where it is)
                if (my.paused) drawLive(); else tsPlayFrom(TV.player.state() === "PLAYING" ? Math.max(at, tsNow()) : at, false);
            }, function () {
                if (tsh !== my) return;
                if (++n < 4) setTimeout(function () { if (tsh === my) ask(); }, 2500); else { my.asking = false; tsLost(); }
            });
        })();
    }
    /* (2.5.7) This channel can't be kept (DRM, a provider that refuses a second reading): the player itself pauses, as long
       as its own buffer and the provider let it: a minute, then Play goes back to live. The provider's replay, when it has
       one, is the way further back; said instead of a bare "not available" (issue #10). gone: the player was stopped for
       the tries: the channel is opened again and paused at its first picture */
    function tsHold(c, why, gone) {
        var pn = TV.epg.now(c), arch = pn && pn.cur && TV.catchup && TV.catchup.can(c, pn.cur[0]), t0 = Date.now(), my;
        if (TS_NEVER.test(why)) tsNever[c.id] = why;
        TV.log("timeshift: not for " + c.name + " (" + (D.sourceOf(c) || {}).type + ", " + why + "), a short pause" + (arch ? ", replay offered" : ""));
        TV.toast(arch ? T("This channel can only be paused for a minute. To go further back: Start Over in the menu, or a past program in the TV guide.") : T("This channel can only be paused for a minute."), !!arch);
        my = tsh = { hold: true, id: null, ch: c, at: t0, from: t0, segs: [], start: null, pos0: null, paused: true, pausedAt: t0, busy: !!gone };
        if (gone) TV.live.playChannel(c, TV.player.FULL, null, {
            onTime: function () {
                if (tsh !== my || !my.busy) return;
                my.busy = false; my.at = my.from = my.pausedAt = Date.now();
                TV.player.pause(); stateBox.classList.remove("is-on"); drawLive(); show(0);
            },
            onError: function () { if (tsh === my) { tsh = null; drawLive(); } return false; }
        });
        drawLive(); show(0);
    }
    function tsPause() {
        if (!tsOn() || !ch) return false;
        if (tsh) {
            if (tsh.busy) { if (tsh.paused) tsResume(); return true; }
            if (tsh.paused) { tsResume(); return true; }
            tsh.at = tsNow(); tsh.paused = true; tsh.pausedAt = Date.now(); tsh.edge = false;
            TV.helper.tsHold(tsh.id, tsh.at, tsPauseMax());
            TV.player.pause(); drawLive(); show(0);
            tsNote("paused, " + Math.round((Date.now() - tsh.at) / 1000) + " s behind");
            return true;
        }
        var from = tsSource(ch), c = ch, t0 = Date.now(), my, tries = 0, lang = tsLang(), src = D.sourceOf(c) || {};
        TV.player.pause();
        if (tsNever[c.id]) { tsHold(c, tsNever[c.id]); return true; }
        // (a portal's channel played through the helper: its link is asked again, below)
        if (!from && !(src.type === "stalker" && TV.stalker)) { tsHold(c, "no address"); return true; }
        my = tsh = { id: null, ch: c, at: t0, from: t0, segs: [], start: null, pos0: null, paused: true, pausedAt: t0, busy: true };
        drawLive(); show(0);
        tsNote("pause " + c.name);
        function started(info) {
            if (tsh !== my) { TV.helper.tsStop(); return; }
            if (tsHelperOld(from, info)) { TV.helper.tsStop(); tsHold(c, "HLS, older helper", tries > 0); return; }
            my.id = info.id; my.from = info.from || t0; my.gone = true;
            TV.helper.tsHold(my.id, my.from);
            tsPlayFrom(t0, true);                          // the first moment kept, paused
        }
        function failed(e) {
            if (tsh !== my) return;
            // never this way, or a provider that refused every time a moment ago: the player, never let go, pauses by itself
            if (TS_NEVER.test(e.message) || (!tries && !e.old && tsRefused[src.id] > Date.now())) { tsHold(c, e.message, tries > 0); return; }
            if (e.old) {
                tsh = null; TV.player.resume(); drawLive();
                TV.toast(TV.ANDROID ? T("Pausing live TV needs the new version of the app (.apk) once.") : T("Pausing live TV needs the new install once (APL Launcher Setup or the new package)."), true);
                return;
            }
            // one connection at a time at some providers: the player lets go, the service tries again. (2.5.7) three times:
            // some count a viewer for seconds after the last one left
            if (tries >= TS_WAITS.length) { tsRefused[src.id] = Date.now() + 5 * TS_BUSY; tsHold(c, e.message, true); return; }
            TV.log("timeshift: " + e.message + (tries ? ", again" : ", once more without the player"));
            if (!tries) { TV.player.stop(); my.gone = true; }
            setTimeout(function () {
                if (tsh !== my) return;
                // (2.5.6) asked again: a portal's link may have been good for the player only
                tsAsked(c).then(function (f) { if (tsh !== my) return; from = f; return TV.helper.tsStart(f.url, tsPauseMax(), f.alt, lang).then(started); }).catch(failed);
            }, TS_WAITS[tries++]);
        }
        if (!from) { failed(new Error("a new link")); return true; }
        TV.helper.tsStart(from.url, tsPauseMax(), from.alt, lang).then(started, failed);
        return true;
    }
    function tsResume() {
        /* (3.8.9) Play while the copy is still being made (a slow line: up to 20 s): the key did nothing. The copy is given up and
           the channel goes on, from where the player stands, or live when it had to let go */
        if (tsh && tsh.busy && tsh.paused && !tsh.hold) {
            if (tsh.gone) { tsLive(); return; }
            tsNote("Play before the copy was ready: the channel goes on");
            tsh = null; TV.helper.tsStop(); TV.player.resume(); drawLive(); show();
            return;
        }
        if (!tsh || tsh.busy || !tsh.paused) return;
        // (3.8.5) nothing is left of the pause: the provider's replay at that moment when it keeps one, else live, and it is said
        if (tsh.lost) { if (!tsReplayAt(tsh.at)) { TV.toast(T("The paused channel was lost: back to live.")); tsFresh(); } return; }
        if (tsh.hold) {                                            // (tsHold) the player's own pause: it goes on, or live again after a minute
            if (Date.now() - tsh.pausedAt > TS_HOLD) { tsLive(); return; }
            tsh = null; TV.player.resume(); drawLive(); show();
            return;
        }
        // a short pause: the same stream goes on (the service waited for it); a long one: opened again where it was
        if (!tsh.cut && tsh.start !== null && tsh.pos0 !== null && Date.now() - tsh.pausedAt < 60000) {
            var pos = TV.player.position() * 1000;
            tsh.start = tsh.at; tsh.pos0 = pos; tsh.paused = false;
            TV.log("timeshift: goes on after " + Math.round((Date.now() - tsh.pausedAt) / 1000) + " s of pause");
            TV.helper.tsHold(tsh.id, 0);
            TV.player.resume(); drawLive(); show();
            return;
        }
        tsNote("goes on after " + Math.round((Date.now() - tsh.pausedAt) / 1000) + " s of pause, opened again there");
        var my = tsh, at = tsh.at;
        TV.helper.tsHold(my.id, 0);
        TV.helper.tsInfo(my.id).then(function (i) {
            if (tsh !== my || !my.paused) return;
            /* (3.8.2, #248) the moment of the pause is gone (a helper from before 3.8.2, its memory full): the provider's replay
               at that moment, else where what is kept begins, and it is said */
            if (i.from && at < i.from - 5000) {
                TV.log("timeshift: the moment of the pause is no longer kept (" + Math.round((i.from - at) / 1000) + " s missing)");
                if (tsReplayAt(at)) return;
                TV.toast(T("The start of the pause could not be kept: it goes on a little later."), true);
            }
            my.cut = false;
            tsPlayFrom(at, false);
        }, function () { tsGone(my); });
    }
    /* (3.8.2, #248) What a pause kept has an end when the memory was full: is it near (ms)? There, the provider's replay takes
       over at that moment when it has one, else the channel is live again, and it is said */
    function tsDone(ms) { return !!tsh && !!tsh.full && !tsh.paused && !tsh.busy && tsh.pos0 !== null && tsNow() >= tsh.full - ms; }
    function tsKeptEnd(at) {
        var t = at || tsh.full;
        TV.log("timeshift: the end of what the pause kept");
        if (tsReplayAt(t)) return;
        TV.toast(T("That is all this screen could keep of the pause: back to live."), true);
        tsFresh();
    }
    // live again, and kept by itself again when it was
    function tsFresh() {
        var c = tsh.ch, auto = tsh.auto;
        tsLive(true);
        if (!auto || !tsAuto(c)) TV.live.playChannel(c, TV.player.FULL);
        if (open) { drawLive(); show(); }
    }
    function tsJump(dir, stepMs) {
        if (!tsh || tsh.hold || (tsh.busy && !(tsh.auto && dir < 0))) return;
        var at = tsTarget === null ? tsNow() : tsTarget, kept = tsh.busy ? 0 : at - (tsh.from || 0), one = stepMs || 1000 * skipSec();
        /* (3.8.1, #244, reported by Upper2810: "four times before it worked") a press while the channel opens, in its first
           seconds or while the last jump waits was lost: with a replay at the provider, each press goes back */
        if (dir < 0 && kept < Math.max(TS_LEAST, one / 2) && tsReplay(one)) return;
        if (tsh.busy) return;
        if (dir < 0 && kept < TS_LEAST) { if (tsTarget === null && !TV.isHeld()) tsNothing(); else { TV.sound.edge(); show(); } return; }
        if (tsTarget === null) tsTarget = at;
        var step = stepMs || (TV.isHeld() ? 3000 : 1000) * skipSec();
        tsTarget = Math.max(tsh.from || 0, Math.min(Date.now(), tsTarget + dir * step));
        TV.sound.tick(); drawLive(); show(0);
        clearTimeout(tsJumpTimer);
        tsJumpTimer = setTimeout(function () {
            var t = tsTarget; tsTarget = null;
            if (!tsh || t === null) return;
            var by = t - tsNow();
            if (Math.abs(by) < 2000 && !tsh.paused) { drawLive(); show(); return; }          // there and back again: nothing to open
            if (by > 0 && Date.now() - t < 6000 + (tsh.auto ? tsh.lag : 0)) { tsCatchUp(); return; }       // back at the live edge
            if (by > 0 && tsh.full && t > tsh.full - 4000) { tsKeptEnd(t); return; }                       // (3.8.7) past what the pause kept: the replay there, else live, and it is said
            tsh.back = by < 0 || !!tsh.back;
            tsPlayFrom(t, false);
        }, 800);
    }
    /* (3.6.2, #244) "It pauses all the time, but I can't go back": ◀ in the first seconds of a channel had nothing kept to go
       back to, and opened it again at live each time, a cut for nothing. Said now, the picture goes on, and from three
       seconds kept (TS_LEAST) ◀ goes back in them. The provider's replay, when there is one, is the way further back */
    function tsAt() { return tsTarget !== null ? tsTarget : tsNow(); }
    function tsProg(t) { var l = TV.epg.range(ch, t, t + 1); return l.length ? l[0] : null; }
    /* (3.8, #244, asked by Upper2810) At the start of what is kept, ◀ pressed once more (not held: the key repeats by itself)
       goes on in the channel's replay, at that moment, when the provider keeps one. Its end, or Back, comes back to live.
       (3.8.1) Twenty seconds ago at the latest: a provider's replay is written with a little delay */
    function tsReplay(ms) {
        if (TV.isHeld()) return false;
        return tsReplayAt((tsh.from || Date.now()) - ms, "the start of what is kept");
    }
    function tsReplayAt(at, why) {
        if (!TV.catchup) return false;
        var t = Math.min(at, Date.now() - 20000), p = tsProg(t), c = ch, ctx0 = ctx;
        if (!p || !TV.catchup.can(c, p[0])) return false;
        TV.log("timeshift: " + (why ? why + ", " : "") + "on in the replay");
        tsLive(true);                                          // (3.8.2) not the live channel again for an instant: some accounts allow one stream at a time
        finish(); TV.catchup.play(c, p, function () { TV.live.play(c, ctx0); }, Math.max(0, Math.round((t - p[0]) / 1000)), true);
        return true;
    }
    function tsNothing() {
        TV.sound.edge(); drawLive(); show();
        if (tsh.auto) TV.toast(T(startOverOf() ? "Nothing earlier yet: APL TV keeps a channel from the moment you open it. Further back: Start Over in the menu." : "Nothing earlier yet: APL TV keeps a channel from the moment you open it."));
    }
    function tsLive(quiet) {
        if (!tsh) return;
        var c = tsh.ch;
        tsh = null; tsTarget = null; clearTimeout(tsJumpTimer);
        TV.helper.tsStop();
        TV.log("timeshift: back to live");
        if (quiet) return;
        TV.live.playChannel(c, TV.player.FULL);
        if (open) { drawLive(); show(); }
    }
    /* (2.5.7) the picture of a kept channel stopped (js/live.js onVideoStall): the copy opened again where it was. It was the
       channel itself, live, under a bar that still said how far behind you were */
    function tsAgain(c) {
        if (!tsh || !tsh.id || tsh.ch !== c || !tsBehind()) return false;
        if (tsDone(15000)) { tsKeptEnd(); return true; }
        if (!tsh.busy && !tsh.paused) { TV.log("timeshift: opened again where it was"); tsPlayFrom(tsNow(), false); }
        return true;
    }
    function tsLost() {
        if (!tsh) return;
        if (tsh.auto && !tsBehind()) {                             // nothing of yours is lost: the channel itself, and not this way again
            tsNot[tsh.ch.id] = Date.now() + TS_BUSY;
            TV.log("timeshift: " + tsh.ch.name + " stopped while kept by itself: played directly");
            tsLive();
            return;
        }
        // (3.8.5, #248) paused: it stays so, nobody may be there; what comes next is chosen when it goes on (tsResume)
        if (tsh.paused && !tsh.busy) { tsh.lost = true; tsNote("what the pause kept is lost, still paused"); stateBox.classList.remove("is-on"); drawLive(); return; }
        TV.toast(T("The paused channel was lost: back to live."));
        tsLive();
    }
    function tsTick() {
        // (tsHold) the channel was opened again under the pause (its connection was lost): it is live
        if (tsh && tsh.hold && !tsh.busy && TV.player.state() === "PLAYING") { tsh = null; drawLive(); return; }
        if (tsDone(1500)) { tsKeptEnd(); return; }
        if (!tsh || !tsh.id || tsh.lost || tsh.asking || ++tsPoll % (tsBehind() ? 3 : 10)) return;
        var my = tsh;
        TV.helper.tsInfo(my.id).then(function (i) {
                                        if (tsh !== my) return;
                                        var was = my.full || 0;
                                        tsSeen(my, i);
                                        if (my.full !== was) { if (my.full) tsNote((my.dead ? "the channel was given up (" + i.err + "), " : "full, ") + Math.round((i.bytes || 0) / 1048576) + " MB kept"); drawLive(); }
                                        // (3.9.4, #275) nothing more comes, and you were watching live: the channel again
                                        if (my.full && !my.busy && !tsMine() && !TV.pageHidden() && Date.now() - frontAt > 3000) tsFresh();
                                     },
                                     function () { tsGone(my); });
    }
    /* (2.5) the kept copy as the system's seek bar sees it (ms since 1970): from when it holds to now, the place shown */
    function tsWindow() {
        if (!tsh || tsh.busy) return null;
        var now = Date.now(), from = Math.min(tsh.from || now, now - 1000), at = tsTarget !== null ? tsTarget : tsNow();
        return { from: from, dur: (now - from) / 1000, pos: TV.clamp((at - from) / 1000, 0, (now - from) / 1000), behind: tsBehind() };
    }
    function tsLine() {
        if (!tsBehind()) return "";
        /* (3.8, #244) the channel's own times: at the left the moment you watch, at the right end the live point and its time */
        var now = Date.now(), from = Math.min(tsh.from || now, now - 1000), at = tsAt(), behind = Math.max(0, now - at);
        var pct = TV.clamp((at - from) / (now - from) * 100, 0, 100), live = behind < 4000;
        return "<div class='osd__ts" + (tsh.paused ? " is-paused" : "") + "'><span class='osd__tsicon'>" + TV.icon(tsh.paused ? "pause" : "play", 22) + "</span>" +
            (tsh.busy ? "<b>" + esc(T("Pausing…")) + "</b>" : "<b>" + TV.hhmm(at) + "</b>" + (live ? "" : "<span class='osd__tsby'>−" + TV.duration(Math.round(behind / 1000)) + "</span>")) +
            "<div class='bar'><i style='width:" + pct.toFixed(1) + "%'><u></u></i></div><span class='osd__tslive" + (live ? " is-on" : "") + "'>" + esc(T("Live")) + " <b>" + TV.hhmm(now) + "</b></span></div>" +
            "<div class='osd__tshint'>" + esc(tsh.full && tsh.paused ? T("Kept: {time}. Then live again.", { time: TV.duration(Math.max(1, Math.round((tsh.full - at) / 1000))) }) : T("◀ ▶ 10 s  ·  Play/Pause  ·  ▲ Back to Live").replace("10", skipSec()).split("  ·  ").slice(tsh.hold ? 1 : 0).join("  ·  ")) + "</div>";
    }

    /* ---------- movies and episodes ---------- */
    /* (3.6, crash report 453) A video that closed APL TV twice just after it was opened: said, and asked, before the third.
       Android: a player with its own decoders first, when there is one */
    function vodAsk(o) {
        var xs = TV.ANDROID && !TV.IOS && TV.external && TV.external.others ? TV.external.others() : [];
        function leave() { if (open && mode === "vod" && !pip) finish(); else if (o.onClose) o.onClose(); }
        TV.log("this video closed APL TV " + TV.crash.vidClosed(o.url) + " times just after it was opened: asked first");
        TV.alert({ title: T("This video keeps closing APL TV."), message: T("This screen may not be able to play it. Another version of it may work, if there is one."),
            buttons: xs.map(function (p) { return { label: T("Open in {name}", { name: p.name }), run: function () { TV.external.vod(o, function () { leave(); }, p); } }; })
                .concat([{ label: T("Play Anyway"), run: function () { o.anyway = true; vodPlay(o); } }, { label: T("Close"), run: leave }]),
            onCancel: leave });
    }
    function vidWatch(o) {
        if (!TV.crash || !TV.blackbox || !TV.blackbox.video) return;
        TV.blackbox.video(TV.crash.vidKey(o.url));
        setTimeout(function () { if (vod !== o || !open) return; TV.blackbox.video(""); if (TV.player.state() === "PLAYING") TV.crash.vidFine(o.url); }, 120000);
    }
    function vodPlay(o) {
        // (2.4, #96) another player chosen in Settings (js/external.js): it takes the movie or the episode (not in Watch Together)
        if (TV.external && !(TV.party && TV.party.active()) && TV.external.vod(o, function () { o.external = false; vodPlay(o); })) return;
        if (!o.anyway && TV.crash && TV.crash.vidClosed(o.url) > 1 && !(TV.party && TV.party.active())) { vodAsk(o); return; }
        if (pip) { onClose = null; finish(); }            // (2.0) a video in the corner: its place is kept, it closes
        vidWatch(o);
        o.openT = Date.now(); o.began = false;                 // placeNow
        vod = o; ch = null; tracksDone = false; subsOn = false; scrub = null; vb = null; ext = null; delayMs = 0; os = { state: "idle", list: [] }; nextShown = false;
        segs = null; skipOn = null; skipAside = null; skipDone = {}; srvSegs = null; chapters = null;
        var keptDelay = o.ep && o.item ? (TV.load("subDelay", {}) || {})[o.item.id] : 0;
        if (keptDelay) { delayMs = keptDelay; setTimeout(function () { if (vod === o) { TV.player.subtitleDelay(delayMs); TV.log("subtitle delay " + delayMs + " ms, kept for this series"); } }, 2500); }
        if (TV.motion) TV.motion.play(o);
        openOsd("vod");
        if (o.item && o.item.id && o.resumeKey && !o.noResume) lastSeen(vodPlace(o));
        // an episode's intro and recap (IntroDB): offered to skip, or skipped (Settings › Skip Intros)
        if (o.ep && o.imdb && TV.pref("skipIntro") !== "off" && TV.meta.segments) TV.meta.segments(o.imdb, o.ep.season, o.ep.episode).then(function (s) {
            if (vod !== o || !s) return;
            segs = s;
            TV.log("introdb: " + ["intro", "recap", "outro"].filter(function (k) { return s[k]; }).join(", ") + " known for this episode");
        });
        // (2.3) your own Plex, Jellyfin or Emby file: the server's own intro, recap and credits (they win over IntroDB's,
        // made for another copy of the episode) and its chapters (js/media.js markers)
        if (TV.media && TV.media.markers && /^media:/.test(String(o.url || ""))) TV.media.markers(o).then(function (mk) {
            if (vod !== o || !mk) return;
            if (mk.segs && TV.pref("skipIntro") !== "off") srvSegs = mk.segs;
            if (mk.chapters && mk.chapters.length > 1) chapters = mk.chapters;
            TV.log("markers: " + (mk.segs ? Object.keys(mk.segs).join(", ") : "no segment") + ", " + (mk.chapters ? mk.chapters.length : 0) + " chapters from the server");
        });
        // (2.5) your own server's pictures of the film, asked for when you first move in it (js/scrubthumbs.js)
        if (TV.thumbs) TV.thumbs.open(o, function () { if (vod === o && scrub) drawVod(); });
        var start = o.start || 0;
        stateBox.classList.add("is-on");
        var usingAlt = null, allAlts = (o.alts || []).slice(), began = Date.now();
        var popts = { shapeKey: o.item && o.item.id ? "vod:" + o.item.id : "",
            // another address waiting (a replay's): the first one refused is given up at once, not after a minute of tries
            quickFail: !!(o.alts && o.alts.length) || o.rounds > 0,
            replay: (o.item || {}).kind === "replay" ? { from: Math.round(o.from || 0), to: Math.round(o.to || 0) } : null,             // (3.2) js/player.js tryNames: its names tried once, not for each address
            lengthNow: o.lengthNow || null,                     // (2.0) a recording still being written: its length so far
            live: false, src: o.item && o.item.src, start: start, rect: TV.player.FULL, uhd: /\b(4K|UHD|2160P?)\b/i.test((o.item && o.item.name) || "") || /\b(4K|UHD)\b/i.test((TV.data.catOf(o.item || {}).name) || ""),
            onReady: function () { setTimeout(applyTrackPrefs, 0); },
            onReconnect: function () { stateBox.classList.add("is-on"); tracksDone = false; },
            onBuffering: function (b) { stateBox.classList.toggle("is-on", !!b); },
            // the picture moves: no spinner and no error left over it (a slow start had shown "timeout" first)
            onPlaying: function () { stateBox.classList.remove("is-on"); errBox.classList.remove("is-on"); if (!tracksDone) setTimeout(applyTrackPrefs, 600); setTimeout(function () { if (vod === o) restoreOS(); }, 1500); tell("start"); tracked("start"); if (TV.learn) TV.learn.playing(o);
                // (3.8.2) after a cut in the middle, the one before was good: this one is not remembered in its place
                if (usingAlt && o.onAltPlays) { if (!usingAlt.cut) o.onAltPlays(usingAlt); usingAlt = null; } },
            onTime: function () { stateBox.classList.remove("is-on"); errBox.classList.remove("is-on"); if (vod === o && vb && !vb.timed && TV.player.duration()) { vb.timed = true; drawVod(); } },
            onSubtitle: function (s) { if (lineFn) lineFn(s); if (TV.subtools) TV.subtools.heard(s, nowMs() - delayMs); if (TV.learn && TV.learn.heard(s)) return; if (!subsOn) return; if (TV.findLine) TV.findLine.heard(o, s); if (!ext) showSub(s); else if (dualOn()) showSub2(s); },
            onEnded: function () { o.ended = true; save(true); var wn = TV.party && TV.party.endedHere ? TV.party.endedHere() : null; if (wn) { finish(); wn(); } else if (o.findNext && vod === o && !pip) replayEnd(o); else if (o.next && o.onEpisode && TV.pref("autoNext") && !pip) { var n = o.next.ep, cb = o.onEpisode; finish(true); cb(n); } else finish(); },
            onError: function (e) {
                stateBox.classList.remove("is-on");
                // Back in the list of a Stremio title's streams: nothing plays, the player closes
                if (e === "cancelled") { finish(); return; }
                // (3.1) an addon's copy that never started is not the one to come back to (js/stremio.js)
                if (!o.told && TV.stremio && TV.stremio.failed) TV.stremio.failed(o.url);
                // another address for the same video (a replay's other format): tried now
                // (2.4.4) refused under every name (js/player.js tryNames): only the versions of another server are tried
                // (3.2, #218) but a replay's addresses are not the same page of the server: all of them are tried
                if (/^REFUSED /.test(String(e)) && o.alts && vod === o && (o.item || {}).kind !== "replay") {
                    var hs = function (u) { return (/^https?:\/\/([^\/?#]+)/i.exec(String(u || "")) || [])[1] || ""; }, h0 = hs((TV.player.current() || {}).url || o.url);
                    o.alts = o.alts.filter(function (a) { return !h0 || hs(a.url) !== h0; });
                }
                if (o.alts && o.alts.length && vod === o) {
                    var a = o.alts.shift();
                    a.cut = !!popts._ran || !!(usingAlt && usingAlt.cut);
                    usingAlt = a;
                    freshOpts();
                    // (2.5, #148) its own 4K or not (an HD version was opened in Samsung's 4K mode when the first one was 4K)
                    if (a.uhd !== undefined) { uhd0 = !!a.uhd; popts.uhd = uhd0; }
                    if (!o.alts.length && !o.rounds) popts.quickFail = false;
                    if (o.onAlt) o.onAlt(a, e);                 // (2.4.2) and why the one before did not play
                    stateBox.classList.add("is-on"); errBox.classList.remove("is-on");
                    TV.player.play(a.url, popts);
                    return;
                }
                /* (3.2, #218) a replay: all its addresses again after a wait. An account for one screen still counts the channel
                   just left: they were all refused within a second, then only the last one was tried again, not always the right one */
                if (vod === o && o.rounds > 0 && Date.now() - began < 45000 && !/HTTP (401|404)\b|REFUSED 401|DECOD|FORMAT_UNSUPPORTED|NOT_SUPPORTED|^CODECS/i.test(String(e))) {
                    TV.log("replay: none of its addresses played, all again in " + (o.rounds > 1 ? 3 : 7) + " s");
                    setTimeout(function () {
                        if (vod !== o) return;
                        o.alts = allAlts.slice(); usingAlt = null;
                        TV.player.play(o.url, freshOpts());
                    }, o.rounds-- > 1 ? 3000 : 7000);
                    stateBox.classList.add("is-on"); errBox.classList.remove("is-on");
                    return;
                }
                // (2.1.3) a playlist with backup servers: the same video from the next one
                var again = vod === o && !/^HTTP 401|^held |DECOD|FORMAT_UNSUPPORTED|NOT_SUPPORTED|^CODECS/i.test(String(e)) && TV.data.urlAgain && TV.data.urlAgain(o.item, o.urlNow || o.url, o.srvTried = o.srvTried || {});
                if (again) {
                    o.urlNow = again;
                    TV.toast(T("{name}: its server doesn't answer, a backup server is tried", { name: (TV.data.sourceOf(o.item) || {}).name || "" }), true);
                    stateBox.classList.add("is-on"); errBox.classList.remove("is-on");
                    TV.player.play(again, freshOpts());
                    return;
                }
                // (3.1) js/folders.js: a file of this device, its drive pulled out for one
                if (TV.folders && TV.folders.whyNot(o, e, function (t, hint) { if (vod !== o) return; if (t) error(t, "", hint); else error(T("This video cannot be played."), String(e), T("Try again later, or try another version if there is one.")); })) return;
                // (2.4.3) your addons have nothing for this title: their own words (js/stremio.js reason), readable from the sofa
                if (TV.stremio && TV.stremio.isReason && TV.stremio.isReason(String(e))) { error(T("Nothing to play for this title."), "", String(e)); return; }
                // a format the screen cannot decode (HEVC 10-bit on a small Android box, an old Samsung…)
                var dec = /DECOD|FORMAT_UNSUPPORTED|NOT_SUPPORTED/i.test(String(e));
                // refused right after a video of the same provider was left (#27: Next pressed before the end)
                // (2.1.2) said as a maybe: it was said as sure, and it was often only this video that did not play
                if (/^held /.test(String(e))) { error(T("This video cannot be played."), String(e), T("With an account for one screen, wait a few minutes, then try again.")); return; }
                // (2.4.4) refused under every name: why, as the account says it right now (js/data.js whyRefused)
                var rf = /^REFUSED (\d+)/.exec(String(e));
                if (rf && /^(xtream|m3u)$/.test((TV.data.sourceOf(o.item || {}) || {}).type || "")) {
                    error(T("Your provider refuses this video."), "HTTP " + rf[1], T("Your subscription may have ended: check it with your provider."));
                    D.whyRefused(o.item).then(function (t) { if (t && vod === o && errBox.classList.contains("is-on")) error(T("Your provider refuses this video."), "HTTP " + rf[1], t); });
                    return;
                }
                // (2.0) refused by the provider (an account that ended: js/player.js refusedFor)
                if (/^HTTP 401/.test(String(e))) { error(T("Your provider refuses this video."), String(e), T("Your subscription may have ended: check it with your provider.")); return; }
                // (3.2, #218) a replay none of whose addresses plays: it is the provider's, said as such
                if ((o.item || {}).kind === "replay" && !dec) { error(T("This replay can't be played."), String(e), T("Your provider lists it, but doesn't send it. Try another program, or this channel in another quality.")); return; }
                // (3.4, #221) a computer (js/player.js deskWhy): refused, or a server it never reached
                if (/^HTTP 403/.test(String(e)) && global.APLDesktop) { error(T("Your provider refuses this video."), String(e), T("Your subscription may have ended: check it with your provider.")); return; }
                var net = netHint(e);
                if (net) { error(T("This computer can't reach the video's server."), String(e), net); return; }
                var ck = TV.player.codecInfo && TV.player.codecInfo(e);
                if (ck) { error(T("This video can't play on a computer."), String(e), codecHint(ck)); return; }
                // (2.5, #148) Samsung: a file whose sound is only in a format its player has no decoder for (js/mkv.js)
                if (/^NOT_SUPPORTED_HERE start /.test(String(e))) { error(T("This TV can't start this video."), String(e), T("The TV received the file, but its player never showed a picture. Choose another version of it, if there is one.")); return; }
                var nh = /^NOT_SUPPORTED_HERE sound (.+)$/.exec(String(e));
                if (nh) { error(T("This TV can't play this video's sound."), String(e), T("Its sound is in {format}, which Samsung TVs don't decode. Choose another version of it, if there is one.", { format: nh[1] })); return; }
                // (2.4) a 4K video on a screen where 4K is off (APL TV closed during a 4K picture there: js/player.js TV.noUhd)
                if (/^UHD_BLOCKED/.test(String(e))) { error(T("4K is off on this screen."), String(e), T("APL TV closed during a 4K picture here, so 4K videos are not played. Choose an HD version, or turn 4K back on in Settings > Playback.")); return; }
                // (2.3) a browser that doesn't read this file (an .mkv in Firefox or Safari, a format it lacks)
                if (TV.WEB && (dec || /video error [34]\b/.test(String(e)))) { error(T("This browser can't play this video."), String(e), T("Try it in Chrome or Edge, or in the APL TV app on your TV, phone or computer.")); return; }
                // (3.6, #122) Android: a player installed that brings its own decoders can show it (js/external.js others)
                var droid = dec && TV.ANDROID && !TV.IOS && !(TV.party && TV.party.active()), xs = droid && !pip && vod === o && TV.external ? TV.external.others() : [];
                if (xs.length) {
                    TV.log("not decoded here (" + String(e).slice(0, 80) + "): offered in " + xs.map(function (p) { return p.name; }).join(", "));
                    if (TV.motion) TV.motion.stop();
                    TV.alert({ title: T("This screen cannot decode this video."), message: T("Another player, with its own decoder, may show it."),
                        buttons: xs.map(function (p) { return { label: T("Open in {name}", { name: p.name }), run: function () { if (vod === o) TV.external.vod(o, function () {}, p); } }; })
                            .concat([{ label: T("Close"), run: function () { if (vod === o) finish(); } }]),
                        onCancel: function () { if (vod === o) finish(); } });
                    return;
                }
                error(dec ? T("This screen cannot decode this video.") : T("This video cannot be played."), String(e),
                      droid ? T("Install VLC, and APL TV can open this video in it. Or try another version of it, if there is one.") : dec ? T("Try another version of it, if there is one.") : T("Try again later, or try another version if there is one."));
            }
        };
        /* (2.4) another version or a backup server: the same options, without what the player noted about the address
           tried before (where a relinker's link led, _hop and _adaptive: the next one was taken for HLS and its own link
           never asked, and a reconnect asked the old one; its portal link, its 4K tries...) */
        var uhd0 = popts.uhd;
        function freshOpts() {
            var n = {};
            Object.keys(popts).forEach(function (k) { if (k.charAt(0) !== "_") n[k] = popts[k]; });
            n.uhd = uhd0;
            if (vodOpts === popts) vodOpts = n;
            popts = n;
            return n;
        }
        vodOpts = popts;
        TV.player.play(o.url, popts);
        // the series' (or movie's) picture for the "next episode" card: never a picture of the episode;
        // a playlist's series with no backdrop known shows its poster (the card was an empty grey box)
        o.art = o.item && TV.sized(o.item.backdrop || o.item.poster || "", "w780");
        TV.meta.lookup(o.noResume ? null : o.item).then(function (m) {
            if (!m || vod !== o) return;
            if (m.backdrop) o.art = TV.sized(m.backdrop, "w780");
            TV.meta.certs(o.item.kind === "series" ? "tv" : "movie", m.tmdbId).then(function (c) {
                o.age = TV.meta.certBadge(c);
                if (vod === o && vb && vb.age) vb.age.innerHTML = o.age;
            });
        });
        drawVod(); show();
        clearInterval(saveTimer);
        saveTimer = setInterval(function () { save(false); tell("progress"); }, 10000);
        elsewhere(o, false);
    }
    /* (3.8, Reddit) A video begun here, gone on with on another screen, then taken up again here: this screen may not know
       yet how far it went (just back from standby, or the video was still open on it), and its next save took the other
       screen's place away. The account is asked first, nothing is saved until it answered (25 s at most), and the video
       goes on where it was stopped last. Start Over stays at the start */
    function elsewhere(o, woke) {
        if (!o.resumeKey || o.noResume || o.shuffle || TV.privateSession || !TV.account || !TV.account.fresh || (TV.party && TV.party.active && TV.party.active())) return;
        var r0 = D.resumeOf(o.resumeKey), s0 = o.ep ? D.resumeOf(o.item.id) : null, at0 = r0 ? r0.at : 0, sat0 = s0 ? s0.at : 0;
        if (!woke && r0 && (r0.done || r0.pos > D.BEGUN) && !(o.start > 1)) return;
        var p = TV.account.fresh(woke ? 0 : 120000);
        if (!p) return;
        o.asking = Date.now() + 26000;
        p.then(function () { moved(o, at0, sat0); }, function () { o.asking = 0; });
    }
    function moved(o, at0, sat0) {
        if (vod !== o) return;
        o.asking = 0;
        var r = D.resumeOf(o.resumeKey), s = o.ep ? D.resumeOf(o.item.id) : null, n = 0;
        // finished there, or another episode since: this one goes on, and only counts again after two minutes of it
        if ((r && r.done && r.at > at0) || (s && s.at > sat0 && s.ep !== o.ep.id)) { o.asking = Date.now() + 120000; return; }
        if (!r || !(r.at > at0)) return;
        o.asking = Date.now() + 30000;
        (function go() {
            if (vod !== o) return;
            if (!TV.player.duration()) { if (++n < 50) setTimeout(go, 500); return; }
            o.asking = 0;
            if (Math.abs(r.pos - TV.player.position()) < 15) return;
            TV.log("resume: from " + Math.round(TV.player.position()) + " to " + Math.round(r.pos) + " s, where another screen stopped");
            TV.player.seekTo(r.pos);
            TV.toast(T("Continued at {t}, where you stopped on another screen.", { t: TV.duration(Math.round(r.pos)) }));
            if (vb) drawVod();
        })();
    }
    var awayAt = 0, frontAt = 0;          // frontAt: (3.9.4) js/player.js opens the video again a second after the return
    document.addEventListener("visibilitychange", function () {
        if (document.hidden) { awayAt = TV.STILL ? 0 : Date.now(); if (tsh && tsh.id) tsh.left = tsNow(); return; }
        frontAt = Date.now();
        if (awayAt && Date.now() - awayAt > 30000 && open && mode === "vod" && vod) elsewhere(vod, true);
        awayAt = 0;
    });
    /* (2.0) Your Trakt account, when linked (js/trakt.js): what you watch, paused, stopped. (3.8.3) Simkl too (js/simkl.js) */
    function tracked(event) {
        if (mode !== "vod" || !vod) return;
        if (TV.trakt && TV.trakt.linked()) TV.trakt.watch(vod, event, TV.player.position(), TV.player.duration());
        if (TV.simkl && TV.simkl.linked()) TV.simkl.watch(vod, event, TV.player.position(), TV.player.duration());
    }
    /* Your Jellyfin, Emby or Plex server hears where you are: once the picture moves, every 10 s, and once when
       the video stops (other sources: js/media.js sends nothing). A video that never started tells nothing. */
    function tell(event) {
        if (!vod || !TV.media || !TV.media.report || vod.told === "stop") return;
        if (event === "start" ? vod.told : !vod.told) return;
        var dur = TV.player.duration(), key = vod.resumeKey, pos = TV.player.position();
        // not really under way yet (a resume still jumping to its point, Back pressed at once): as save() does,
        // the resume point stays, so the server is told where the video started, never 0
        if (event !== "start" && !vod.ended && pos < 5) { if (event === "progress") return; pos = vod.start || 0; }
        vod.told = event === "stop" ? "stop" : "start";
        // (2.1.1) your Stremio account's library too, when it plays from its streams (js/stremio.js libWatch)
        if (TV.stremio && TV.stremio.libWatch) TV.stremio.libWatch(vod, event, vod.ended && dur ? dur : pos, dur);
        // (2.4) and your Nuvio account (js/nuvio.js)
        if (TV.nuvio && TV.nuvio.watch) TV.nuvio.watch(vod, event, vod.ended && dur ? dur : pos, dur);
        // finished: its whole length, so the server counts it as watched with its own settings
        TV.media.report(vod.url, event, vod.ended && dur ? dur : pos, vod).then(function (ok) {
            // the server has where you stopped: marked unwatched there later, it goes here too (js/data.js)
            if (ok && event === "stop" && D.serverHas) D.serverHas([key]);
        });
    }
    /* Where you are, every 10 s. Finished (past 94 %): marked watched; an episode's series then waits on the next one */
    /* (3.8.1, #223) When APL TV Opens: Where You Left Off (js/app.js takeUp). Written while it plays: a TV switched off in the
       middle never says that the video was left */
    function lastSeen(w) {
        if (TV.pref("startPlay") !== "resume" || TV.privateSession) return;
        if (w) w.at = Date.now();
        TV.save("lastWatch", w);
    }
    TV.lastSeen = lastSeen;
    // the movie, or the episode by its season and number (the app may start before the series' list is read)
    function vodPlace(o) { var w = { kind: "vod", item: o.item.id, key: o.resumeKey, at: Date.now() }; if (o.ep && o.ep.season !== undefined) { w.s = +o.ep.season; w.e = +o.ep.episode; } return w; }
    function save(ended) {
        if (!vod || vod.noResume || (vod.asking > Date.now() && !ended && !vod.ended)) return;
        var pos = TV.player.position(), dur = TV.player.duration();
        if (!dur || pos < 5) return;
        var done = ended || vod.ended || (D.finished ? D.finished(pos, dur, !vod.ep) : pos > dur * 0.94), base = { item: vod.item.id, ep: vod.ep ? vod.ep.id : null };
        if (done) D.setResume(vod.resumeKey, { pos: dur, dur: dur, item: base.item, ep: base.ep, done: true });
        else D.setResume(vod.resumeKey, { pos: pos, dur: dur, item: base.item, ep: base.ep, epLabel: vod.sub || "" });
        if (!ended) lastSeen(done ? null : vodPlace(vod));
        // an episode picked at random (js/detail.js): the series stays where you are in it
        if (vod.ep && !vod.shuffle) {
            if (done && vod.next) D.setResume(vod.item.id, { pos: 0, dur: 0, item: base.item, ep: vod.next.ep.id, epLabel: vod.next.label, series: true, upNext: true });
            else if (done) D.setResume(vod.item.id, { pos: dur, dur: dur, item: base.item, ep: base.ep, epLabel: vod.sub || "", series: true, done: true });
            else {
                // (2.0) the next episode only started (under 10 s, Continue Watching's limit: D.BEGUN): the series stays there,
                // on this episode (it went: the episodes before watched, the series gone after 10 s of the next one)
                var was = D.resumeOf(vod.item.id), keep = pos < D.BEGUN && was && (was.upNext || was.done || (was.ep && was.ep !== base.ep && was.pos >= D.BEGUN));
                D.setResume(vod.item.id, keep ? { pos: 0, dur: 0, item: base.item, ep: base.ep, epLabel: vod.sub || "", series: true, upNext: true }
                                               : { pos: pos, dur: dur, item: base.item, ep: base.ep, epLabel: vod.sub || "", series: true });
            }
        }
    }

    /* The bar, built once per video; a press only changes what moved */
    var vb = null;
    function vodTabs() {
        var t = [];
        if (vod.ep) {
            if (vod.prev) t.push({ id: "prev", label: T("Previous Episode"), icon: "back10" });
            if (vod.next) t.push({ id: "next", label: vod.nextWord || T("Next Episode"), icon: "fwd10" });       // (2.4) a universe's next title: Up Next
        } else {
            if (vod.near && vod.near(-1)) t.push({ id: "before", label: T("Previous Program"), icon: "back10" });          // (3.8.3, #244) a replay: the program before it
            t.push({ id: "restart", label: T("Start Over"), icon: "restart" });
        }
        if (!vod.ep && vod.next && vod.findNext) t.push({ id: "next", label: vod.nextWord, icon: "fwd10" });           // (3.4, #218) a replay: the program after it
        t.push({ id: "said", label: T("What Did They Say?"), icon: "back10" });
        return t;
    }
    // (3.8.3) the channel's guide has more: a replay's Previous and Next Program come, the focus stays on its button
    function replayTabs() {
        if (!vod.next) vod.next = vod.findNext();
        var was = vb.tabDefs, now = vodTabs(), on = zone === "tabs" && was[tabIndex] && was[tabIndex].id;
        if (now.length === was.length) return;
        if (on) now.forEach(function (t, i) { if (t.id === on) tabIndex = i; });
        vb = null; drawVod();
    }
    /* "What did they say?" (2.0, like Siri on Apple TV): 15 s back, with subtitles in your language for those 15 s only
       when none are on (the full ones, else the forced ones, else the first there is); then as they were. */
    var said = null, saidTimer = null;
    function whatSaid() {
        var pos = TV.player.position(), back = Math.max(0, pos - 15);
        if (!sayAgain(pos + 3) && !subsOn && !ext) TV.toast(T("This video has no subtitles."));
        TV.player.seekTo(back);
        TV.log("what did they say: back " + Math.round(pos - back) + " s" + (subsOn ? ", subtitles on" : ""));
    }
    /* The video's subtitles until that second, when none are on (also after a short jump back, commitSeek: Settings > Playback >
       Subtitles When Going Back, as on Apple TV); then as they were */
    function sayAgain(until) {
        clearInterval(saidTimer);
        if (said && vod === said.vod && subsOn && !ext) said.until = Math.max(said.until, until);          // back again while they show
        else {
            said = null;
            if (ext) return false;
            // only the forced ones are on (signs, other languages): the full ones take their place, then they come back
            var now = subsOn ? TV.player.tracks().filter(function (t) { return t.type === "TEXT" && t.index === TV.player.currentTrack("TEXT"); })[0] : null;
            if (subsOn && !(now && isForced(now))) return false;
            var subs = TV.player.tracks().filter(function (t) { return t.type === "TEXT"; }), lang = wantLang(TV.pref("subLang") === "off" || !TV.pref("subLang") ? "auto" : TV.pref("subLang"));
            var full = subs.filter(function (t) { return !isForced(t); }), hit = null;
            [full, subs].forEach(function (l) { l.forEach(function (t) { if (!hit && norm(t.lang) === lang) hit = t; }); });
            hit = hit || full[0] || subs[0];
            if (!hit || (now && isForced(hit))) return false;
            TV.player.subtitlesOff(false); TV.player.selectTrack("TEXT", hit.index); subsOn = true;
            said = { vod: vod, until: until, at: Date.now(), back: now ? now.index : -1 };
        }
        saidTimer = setInterval(function () {
            if (!said || vod !== said.vod || !subsOn || ext) { clearInterval(saidTimer); said = null; return; }
            if (scrub || Date.now() - said.at < 2500 || TV.player.position() < said.until) return;       // (the player still says the old place while it seeks)
            var was = said.back;
            clearInterval(saidTimer); said = null; putSub("");
            if (was >= 0) TV.player.selectTrack("TEXT", was); else { TV.player.subtitlesOff(true); subsOn = false; }
        }, 400);
        return true;
    }
    function buildVodBar() {
        var tabs = vodTabs(), kinds = vodIcons();
        root.classList.toggle("has-rows", !!barSet("vod") && kinds.length > (TV.PORTRAIT ? 7 : 10));
        var fold = folds(),
            icons = "<div class='pv__icons" + (root.classList.contains("has-rows") ? " is-rows" : "") + "'>" + kinds.map(function (k) { return "<div class='pv__btn'" + (k === "findline" ? " data-tip='findline'" : k === "subs" ? " data-tip='learn'" : "") + " aria-label='" + esc(nameOfIcon(k)) + "'>" + TV.icon(iconOf(k), 30) + "</div>"; }).join("") + "</div>",
            row = "<div class='pv__tabs'>" + tabs.map(function (t) { return "<div class='pv__tab'>" + esc(t.label) + "</div>"; }).join("") + "</div>";
        bar.innerHTML = "<div class='pv" + (fold ? " is-fold" : "") + "'><div class='pv__top'><div class='pv__titles'><div class='pv__subline'><span class='pv__age'></span><span class='pv__sub'></span><span class='pv__badges'></span></div><div class='pv__title'></div>" + (TV.quality.on() ? "<div class='q-row'></div>" : "") + "</div>" +
            (fold ? "" : icons) + "</div>" +
            "<div class='osd__seek'><div class='bar'><i></i><em></em><b class='osd__bubble'><span></span><small></small></b><u></u></div></div>" +
            "<div class='pv__times'><span class='osd__now'></span><span class='pv__pp'></span><span class='pv__end'></span><span class='osd__left'></span>" + (fold ? "<div class='osd__fold'>" + TV.icon("chevronDown", 34) + "</div>" : "") + "</div>" +
            (trioOn() ? "<div class='pv__trio'><div class='pv__btn pv__tri pv__skip'>" + TV.skipIcon(false, skipSec(), 50) + "</div><div class='pv__btn pv__tri'></div><div class='pv__btn pv__tri pv__skip'>" + TV.skipIcon(true, skipSec(), 50) + "</div></div>" : "") +
            (fold ? "<div class='pv__flap'>" + icons + row + "</div>" : row) + "</div>";
        var q = function (s) { return bar.querySelector(s); };
        vb = { q: q(".q-row"), root: bar.firstChild, age: q(".pv__age"), badges: q(".pv__badges"), pp: q(".pv__pp"), title: q(".pv__title"), sub: q(".pv__sub"), now: q(".osd__now"), left: q(".osd__left"), end: q(".pv__end"),
               fill: q(".bar i"), range: q(".bar em"), bubble: q(".osd__bubble"), bt: q(".osd__bubble span"), bd: q(".osd__bubble small"), dot: q(".bar u"), seek: q(".osd__seek"),
               icons: [].slice.call(bar.querySelectorAll(".pv__icons .pv__btn")), tabs: [].slice.call(bar.querySelectorAll(".pv__tab")), trio: [].slice.call(bar.querySelectorAll(".pv__tri")), tabDefs: tabs, kinds: kinds, last: {} };
        ["Back", "Play", "Forward"].forEach(function (n, i) { if (vb.trio[i]) vb.trio[i].setAttribute("aria-label", T(n)); });
        root.classList.toggle("has-trio", !!vb.trio.length);
        vb.title.textContent = vod.title;
        vb.sub.textContent = vod.sub || "";
        vb.age.innerHTML = vod.age || "";
        TV.quality.mount(vb.q, qctx);
    }
    // (2.5) js/quality.js: what the row under the title needs to know of what plays
    function qctx() {
        if (!open) return null;
        if (mode === "live") return ch ? { id: "c" + ch.id, chId: ch.id, name: (ch.raw || "") + " " + (ch.name || "") + " " + (ch.q || ""), lang: langName } : null;
        var it = vod && vod.item;
        return vod ? { id: "v" + (it && it.id) + (vod.sub || "") + (vod.url || ""), name: playName(), src: vod.url || "", lang: langName } : null;
    }
    /* What the names say of the film that plays: its own, and its version's as the Stremio addon wrote it (3.9.2, #265: only
       the title came here, "Dune", never "4k HDR": no HDR mark on a Samsung, whose player doesn't tell) */
    function playName() {
        var it = vod && vod.item;
        return vod ? String((it && (it.raw || it.name)) || "") + " " + (TV.stremio && TV.stremio.releaseOf && vod.url ? TV.stremio.releaseOf(vod.url) : "") : "";
    }
    function put(key, val, fn) { if (vb.last[key] !== val) { vb.last[key] = val; fn(val); } }
    /* What is playing, as Apple TV shows it next to the title: 4K, Dolby Vision or HDR, Dolby Atmos or 5.1 (2.0, the
       most asked for in Nuvio). From the stream itself, else from its name ("4K HDR DV Atmos"); read every 3 s. */
    function badgesOf() {
        var name = playName(), out = [];
        // (2.5) the picture, HDR and sound that play are in the row under the title (js/quality.js); here only what the
        // version's name says and no player can: IMAX, 70 mm, Open Matte
        TV.formatsOf(name).forEach(function (f) { if (/IMAX|70 mm|Open Matte/.test(f) && out.indexOf(f) < 0) out.unshift(f); });
        return out;
    }
    function drawVod() {
        if (!vod) return;
        if (!vb || vb.root.parentNode !== bar) buildVodBar();
        var dur = TV.player.duration(), now = TV.player.position(), paused = TV.player.state() === "PAUSED";
        // (2.6) until the player knows them: the place you resume at and the length kept with it (the bar came with 0:00, then jumped)
        if (now >= 1) vb.began = true;
        if (!vb.began && vod.start > 1) now = vod.start;
        if (!dur) dur = barDur();
        if (!dur && !vb.began && vod.resumeKey) { if (vb.known === undefined) vb.known = (D.resumeOf(vod.resumeKey) || {}).dur || 0; dur = vb.known; }
        var fl = flowOn() && dur ? flowBar(now, dur) : null;
        var pos = scrub ? scrub.target : now, pct = fl ? fl.pct : dur ? TV.clamp(pos / dur, 0, 1) * 100 : 0, nowPct = fl ? fl.nowPct : dur ? TV.clamp(now / dur, 0, 1) * 100 : 0;
        put("pp", paused, function (p) { vb.pp.innerHTML = p && !vb.trio.length ? TV.icon("pause", 22) : ""; if (vb.trio[1]) vb.trio[1].innerHTML = TV.icon(p ? "play" : "pause", 40); if (tc) tc.querySelector(".is-pp").innerHTML = TV.icon(p ? "play" : "pause", 76); });
        if (!vb.bAt || Date.now() - vb.bAt > 3000) { vb.bAt = Date.now(); put("badges", badgesOf().join("|"), function (b) { vb.badges.innerHTML = b ? b.split("|").map(function (x) { return "<span>" + esc(x) + "</span>"; }).join("") : ""; }); }
        put("now", fl ? fl.now : TV.duration(pos), function (t) { vb.now.innerHTML = t; });
        put("left", fl ? fl.end : dur ? "-" + TV.duration(Math.max(0, dur - pos)) : "", function (t) { vb.left.innerHTML = t; });
        put("end", dur && !fl ? T("ends at {t}", { t: TV.hhmm(Date.now() + (dur - pos) * 1000) }) : "", function (t) { vb.end.textContent = t; });
        put("fill", nowPct.toFixed(2), function (w) { vb.fill.style.width = w + "%"; });
        if (!vb.w) vb.w = vb.dot.parentNode.offsetWidth || 1700;
        var x = Math.round(vb.w * pct / 100);
        put("dot", x, function (px) { vb.dot.style.transform = "translate3d(" + px + "px,0,0)"; });
        put("scrub", !!scrub, function (on) { bar.classList.toggle("is-scrubbing", on); vb.seek.classList.toggle("is-scrubbing", on); if (!on && TV.thumbs) TV.thumbs.clear(vb.bubble); });
        if (scrub) {
            var d = Math.round(scrub.target - now);
            vb.range.style.left = Math.min(pct, nowPct) + "%"; vb.range.style.width = Math.abs(pct - nowPct) + "%";
            if (fl) {                                          // the moment, and what was on at that moment
                vb.bubble.classList.add("is-flow");
                vb.bt.textContent = fl.live ? T("Live") : TV.hhmm(fl.t);
                vb.bd.textContent = (d >= 0 ? "+" : "−") + TV.duration(Math.abs(d)) + (fl.live || !fl.name ? "" : "  ·  " + fl.name);
                var half = vb.bubble.offsetWidth / 2, out = TV.PHONE ? 0 : 60;
                x = Math.round(TV.clamp(x, half - out, Math.max(half - out, vb.w - half + out)));
            } else {
                vb.bt.textContent = TV.duration(scrub.target);
                vb.bd.textContent = (d >= 0 ? "+" : "−") + TV.duration(Math.abs(d));
            }
            vb.bubble.style.transform = "translate3d(" + (TV.thumbs && !fl ? TV.thumbs.draw(vb.bubble, scrub.target, x, vb.w) : x) + "px,0,0) translateX(-50%)";
        }
        put("zone", zone + iconIndex + "/" + tabIndex + "/" + trioIndex + unfolded, function () {
            vb.trio.forEach(function (b, i) { b.classList.toggle("is-focused", zone === "trio" && i === trioIndex); });
            vb.root.classList.toggle("is-open", unfolded || zone === "icons" || zone === "tabs");
            vb.icons.forEach(function (b, i) { b.classList.toggle("is-focused", zone === "icons" && i === iconIndex); });
            vb.tabs.forEach(function (b, i) { if (zone === "tabs" && i === tabIndex) TV.grow(b); b.classList.toggle("is-focused", zone === "tabs" && i === tabIndex); });
            bar.classList.toggle("is-track", zone === "track");
        });
    }
    function drawBar() { if (mode === "live") drawLive(); else drawVod(); }

    /* ---------- moving in the video: a cursor on the timeline, one jump when you stop ----------
       The picture keeps playing while you choose. Measured on the M8: pausing first made Samsung's player
       block for 2 to 7 s on each jump and start again from a broken picture (squares); a jump while playing
       takes about 0.1 s and starts clean. */
    /* (3.5) how far one press goes: 10 s, or what was chosen (Settings > Playback > Skip Back and Forward); ⏪ ⏩ three
       times that. sec: this far, whatever was chosen (a swipe) */
    function skipSec() { var n = +TV.pref("skipSec"); return n >= 5 && n <= 60 ? n : 10; }
    /* (3.8.2, #244, reported by Upper2810: "the cursor jumps all the way back to the far right") the place a skip starts from.
       Until the player is where this video opens (it says 0 at first), that place; once you moved, the player's own. A video
       moved while it opened stayed on that first place for good: each later press went back to it, a resumed movie's too */
    function placeNow() {
        var at = TV.player.position();
        if (vod && vod.start > 1 && !vod.began) { if (at > vod.start - 30 || TV.player.movedAt() > vod.openT) vod.began = true; else return vod.start; }
        return at;
    }
    /* (3.8.2, #244, asked by Upper2810) A replay moves in the channel's time (3.8.3: each one, a program chosen in the list or the Guide too):
       its bar has the hours of the day, up to the live point when the program is still on; the bubble says what was on at that
       moment; and the cursor goes on into the program before or after, whose bar it becomes. (seconds in the program that
       plays everywhere: before it, below 0) */
    function flowOn() { return !!(vod && vod.from && vod.at); }
    // while it opens, the guide's own length: the cursor is in place at once and a press counts (flowGo opens it there)
    function barDur() { return TV.player.duration() || (flowOn() && Date.now() - vod.openT < 20000 ? Math.max(0, (Math.min(vod.to, Date.now()) - vod.from) / 1000) : 0); }
    var FAR = 6 * 3600000;
    var LIVE_NEAR = 20000;                                     // a provider's replay is written with a little delay (tsReplayAt)
    function flowAt(to) {
        var t = vod.from + to * 1000, x;
        if (t > Date.now() - LIVE_NEAR) return { live: true, p: (scrub && scrub.over && scrub.over.p) || null };
        x = vod.at(t);
        return x ? { p: x.p, sec: x.sec } : null;
    }
    // the cursor there: in the program that plays, else in the one of that moment, else as far as it can go
    function aim(to, dur) {
        var end = Math.max(0, dur - 2), x = flowOn() && (to < 0 || to > end || vod.from + to * 1000 > Date.now() - LIVE_NEAR) ? flowAt(to) : null;
        scrub.target = x ? Math.min(to, (Date.now() - vod.from) / 1000) : TV.clamp(to, 0, end); scrub.over = x;
    }
    function flowBar(now, dur) {
        var x = scrub && scrub.over, p = x && x.p, own = !p || p[0] === vod.from, a = own ? vod.from : p[0], n = Date.now(), z = Math.min(own ? vod.to : p[1], n), on = z > n - 1000;
        if (own && !on) z = a + dur * 1000;                    // what the provider kept of it
        var t = vod.from + (scrub ? scrub.target : now) * 1000, late = Math.max(0, n - t), live = !!(x && x.live);
        function pc(m) { return TV.clamp((m - a) / Math.max(1000, z - a), 0, 1) * 100; }
        return { t: t, live: live, name: own ? vod.title : p[2], pct: pc(t), nowPct: pc(vod.from + now * 1000), from: a, to: z,
                 // (3.8.3) how far behind the channel; hours behind, on another day: that day
                 now: "<b>" + TV.hhmm(t) + "</b>" + (live ? "" : late < FAR || new Date(t).toDateString() === new Date(n).toDateString() ? "<span class='osd__tsby'>−" + TV.duration(Math.round(late / 1000)) + "</span>"
                     : "<span class='osd__tsday'>" + esc(TV.reminders.day(t)) + "</span>"),
                 end: on ? "<span class='osd__tslive" + (live ? " is-on" : "") + "'>" + esc(T("Live")) + " <b>" + TV.hhmm(n) + "</b></span>" : "<span class='osd__tsleft'>−" + TV.duration(Math.round(Math.max(0, z - t) / 1000)) + "</span><b>" + TV.hhmm(z) + "</b>" };
    }
    function flowGo(s) {
        var o = vod, x = s.over || flowAt(s.target);
        clearTimeout(seekTimer); scrub = null;
        if (!x) { drawVod(); show(); return; }
        if (x.live) { TV.log("replay: back to live"); if (o.goLive) { finish(true); o.goLive(); } else finish(); return; }          // (3.8.3) opened from the Guide: the live channel, not the Guide
        TV.log("replay: on at " + new Date(o.from + s.target * 1000).toISOString());
        save(false);
        o.goesOn = true;
        finish(true);
        o.onAt(x.p, x.sec);
    }
    function seek(dir, big, sec) {
        var dur = barDur();
        if (!dur || (scrub && scrub.pending)) return;
        var here = scrub ? scrub.target : placeNow();
        if (!scrub) { scrub = { target: here, from: here }; holdFrom = 0; }
        var step;
        if (TV.isHeld()) {                                 // held: faster the longer it is held
            if (!holdFrom) holdFrom = Date.now();
            var held = Date.now() - holdFrom;
            step = held < 1500 ? 5 : held < 4000 ? 15 : held < 7000 ? 40 : 90;
        } else { holdFrom = 0; step = sec || (big ? 3 : 1) * skipSec(); }
        aim(scrub.target + dir * step, dur);
        TV.sound.tick();
        drawVod(); show(0);
        clearTimeout(seekTimer);
        seekTimer = setTimeout(commitSeek, QUICK_SEEK ? 450 : 900);
    }
    /* (3.8.3, #244, asked by Upper2810: "rewind programme by programme") The cursor at the start of the program before (dir -1)
       or after (1) the one it is in; each press one more, and it opens when you stop. After the one on now: live */
    function progStep(dir) {
        if (!flowOn() || !vod.near || (scrub && scrub.pending)) return false;
        var here = scrub ? scrub.target : placeNow(), q = (scrub && scrub.over && scrub.over.p) || [vod.from, vod.to], x = scrub && scrub.over && scrub.over.live && dir > 0 ? null : vod.near(dir, q), n = Date.now();
        // from live, back: the start of the one on now first
        if (dir < 0 && scrub && scrub.over && scrub.over.live) x = q;
        if (!x && (dir < 0 || q[1] < n - 1800000)) { TV.sound.edge(); drawVod(); show(); return false; }          // nothing kept there
        if (!scrub) { scrub = { target: here, from: here }; holdFrom = 0; }
        scrub.target = ((x ? x[0] : n) - vod.from) / 1000;
        scrub.over = !x ? { live: true, p: q[2] ? q : null } : x[0] === vod.from ? null : { p: x, sec: 0 };
        TV.sound.tick();
        drawVod(); show(0);
        clearTimeout(seekTimer);
        seekTimer = setTimeout(commitSeek, 1200);
        return true;
    }
    // a place on the bar that shows (0 to 1)
    function aimAt(f, dur) {
        var b = flowOn() ? flowBar(0, dur) : null;
        aim(b ? (b.from + (b.to - b.from) * f - vod.from) / 1000 : dur * f, dur);
    }
    function jumpTo(fraction) {
        var dur = TV.player.duration();
        if (!dur || (scrub && scrub.pending)) return;
        if (!scrub) scrub = {};
        aimAt(fraction, dur);
        drawVod(); show(0);
        clearTimeout(seekTimer);
        seekTimer = setTimeout(commitSeek, QUICK_SEEK ? 120 : 700);
    }
    /* (2.3.4) a browser's or a computer's player moves at once: the presses are gathered for less long, and a
       click on the bar goes there nearly at once (it felt slow on APL TV Web: 0.7 to 0.9 s before even asking) */
    var QUICK_SEEK = !!(TV.WEB || TV.DESKTOP);
    /* Samsung's player blocks the app while it seeks (2 to 7 s on a provider's file): the spinner and the
       target time are drawn first, they stay until the picture is there, and presses meanwhile are ignored */
    function commitSeek() {
        clearTimeout(seekTimer);
        if (!scrub || scrub.pending) return;
        var s = scrub;
        if (flowOn() && (s.over || !TV.player.duration())) { flowGo(s); return; }          // another program, or this one still opening: opened there
        putSub("");
        if (Math.abs(s.target - TV.player.position()) < 1) { scrub = null; drawVod(); show(); return; }
        s.pending = true;
        stateBox.classList.add("is-on");
        drawVod(); show(0);
        var t0 = Date.now();
        function done(ok) {
            if (scrub !== s) return;
            scrub = null;
            stateBox.classList.remove("is-on");
            // (3.8.2) not when its connection dropped at that moment: it is opened again there (js/player.js lostSeek)
            if (!ok) setTimeout(function () { if (vod && !TV.player.reopening()) TV.toast(T("This video does not let you move forward or back.")); }, 500);
            if (ext) ext.at = 0;
            // (2.6) a few seconds back: something was not heard, those seconds come with their subtitles
            var gone = s.from - s.target;
            if (ok && gone >= 4 && gone <= 35 && mode === "vod" && TV.pref("subBack") && !(TV.party && TV.party.active()) && !(TV.learn && TV.learn.on())) sayAgain(s.from + 1);
            if (TV.DEV) TV.log("seek to " + Math.round(s.target) + " s took " + (Date.now() - t0) + " ms");
            if (ext && ext.tick) { clearTimeout(ext.poll); ext.t0 = Date.now(); ext.tick(); }      // (2.0) the file's subtitles of the new place
            drawVod(); show();
        }
        setTimeout(function () { TV.player.seekTo(s.target, function () { done(true); }, function () { done(false); }); }, 40);
        setTimeout(function () { if (scrub === s) done(true); }, 15000);        // the player never answered: unblock
    }
    function cancelSeek() { clearTimeout(seekTimer); if (scrub && scrub.pending) return; scrub = null; drawVod(); show(); }

    /* ---------- episodes: previous, next, and the card near the end (no autoplay unless you want it) ---------- */
    function goEpisode(target) {
        if (!vod || !target || !vod.onEpisode) return;
        save(false);
        var cb = vod.onEpisode;
        vod.goesOn = true;                                        // (3.4) a replay's: not back to the live channel in between
        finish(true);
        cb(target.ep);
    }
    /* (3.4, #218) A replay is over: the next program starts by itself (Settings > Playback > Autoplay Next Episode), or is
       offered; none to watch: back to where it was opened */
    function replayEnd(o) {
        clearInterval(nextTimer); nextCard(false); if (zone === "next") zone = "track";
        if (!o.next) o.next = o.findNext();
        if (!o.next || (TV.family && TV.family.last())) { finish(); return; }
        if (TV.pref("autoNext") || o.chain) { autoNext(); return; }          // (3.8.1) you went back in the channel's time, it goes on as the channel did
        TV.alert({ title: T("Watch the next program?"), message: o.next.label, buttons: [{ label: o.nextWord, run: function () { if (vod === o) goEpisode(o.next); } },
            { label: o.toLive ? T("Back to Live") : T("Close"), run: function () { if (vod === o) finish(); } }], onCancel: function () { if (vod === o) finish(); } });
    }
    /* (2.0) "Are you still watching?": after three episodes that started by themselves without a key being pressed,
       the next one waits for an answer (a TV left on all night used the provider's connection for hours) */
    var autoRun = 0;
    function autoNext() {
        // (3.0, #208) Settings > Playback > Ask If You Are Still Watching, or its last button
        if (autoRun >= 3 && TV.pref("stillAsk") !== false) {
            TV.alert({ title: T("Are you still watching?"), message: vod.next.label, buttons: [
                { label: T("Continue Watching"), run: function () { autoRun = 0; goEpisode(vod.next); } },
                { label: T("Stop"), run: function () { autoRun = 0; finish(); TV.player.stop(); } }
            ].concat(TV.profiles.isKid() ? [] : [{ label: T("Don't Ask Again"), run: function () { autoRun = 0; TV.setPref("stillAsk", false); goEpisode(vod.next); } }]) });
            return;
        }
        autoRun++;
        goEpisode(vod.next);
    }
    function checkNextCard() {
        // (3.4) a program started over while it was on: the one after it has begun since
        if (!vod.next && vod.findNext && !nextShown && TV.player.duration() - TV.player.position() <= 45) vod.next = vod.findNext();
        if (!vod.next || nextShown || scrub || vod.chain || (TV.family && TV.family.last())) return;     // (2.5) js/family.js: time is up after this one
        var dur = TV.player.duration(), pos = TV.player.position();
        if (dur >= 300 && dur - pos <= 120 && vod.onNearEnd && !vod._near) { vod._near = true; try { vod.onNearEnd(); } catch (e) {} }
        if (!dur || dur < 300 || dur - pos > 40) return;
        nextShown = true;
        nextEl.innerHTML = (vod.findNext ? "" : "<div class='osd__nextart'" + (vod.art ? " style=\"background-image:url('" + vod.art.replace(/'/g, "%27") + "')\"" : "") + "></div>") +
            "<div class='osd__nexttxt'><small>" + esc(vod.nextWord || T("Next Episode")) + "</small><b>" + esc(vod.next.label) + "</b>" +
            "<div class='osd__nextbtn'>" + TV.icon("play", 24) + "<span>" + esc(T("Play")) + "</span><i></i></div></div>";
        nextCard(true);
        zone = "next";
        drawVod(); show();
        if (TV.pref("autoNext") && !(TV.party && TV.party.hasQueue && TV.party.hasQueue())) {       // (2.5) a list of the party goes first
            nextLeft = Math.max(5, Math.min(vod.findNext ? 60 : 15, Math.round(dur - pos)));          // (3.4) a replay has no credits: to its end
            var count = nextEl.querySelector(".osd__nextbtn i");
            count.textContent = T("in {n} s", { n: nextLeft });
            clearInterval(nextTimer);
            nextTimer = setInterval(function () {
                if (TV.opinions && TV.opinions.inside()) return;          // (3.0) saying how it was: it waits
                if (--nextLeft <= 0) { clearInterval(nextTimer); autoNext(); return; }
                count.textContent = T("in {n} s", { n: nextLeft });
            }, 1000);
        }
    }
    /* ---------- skip the intro or the recap (IntroDB) ----------
       In the part: "Skip Intro" at the bottom right, OK skips it, Back or Down leaves it there. Automatic (Settings):
       skipped once by itself, with a word on the screen. */
    /* skipAside (Reddit LazyPerspective7454): left with Back, the button was gone for good. It comes back with the bar while its
       part lasts, without the focus: Up goes to it. */
    var segs = null, skipOn = null, skipDone = {}, skipAside = null;
    /* (2.3) and your media server's own (srvSegs: they win), with its credits: "Skip Credits" (never skipped by itself:
       it ends the video). The Next Episode card of the last 40 s takes their place. */
    var srvSegs = null;
    function segOf(k) { return (srvSegs && srvSegs[k]) || (k !== "credits" && segs && segs[k]) || null; }
    function checkSkip() {
        if ((!segs && !srvSegs) || scrub) return;
        // placeNow: a resumed episode's player says 0 at first, so its opening's button showed for a second (Automatic even left your place)
        var pos = placeNow(), now = null;
        ["recap", "intro", "credits"].forEach(function (k) { var s = segOf(k); if (!now && s && pos >= s.start && pos < s.end - 2 && !skipDone[k]) now = k; });
        if (now === "credits" && nextEl.classList.contains("is-on")) now = null;
        if (now !== skipAside) skipAside = null;
        else if (now && !root.classList.contains("is-shown")) now = null;
        if (now && now !== "credits" && !skipAside && TV.pref("skipIntro") === "auto") {
            skipDone[now] = true;
            var to = segOf(now).end;
            TV.player.seekTo(to);
            TV.toast(now === "intro" ? T("Intro skipped") : T("Recap skipped"));
            return;
        }
        if (now === skipOn) return;
        skipOn = now;
        if (!now) { skipEl.classList.remove("is-on"); if (zone === "skip") zone = "track"; return; }
        skipEl.innerHTML = TV.icon("fwd10", 26) + "<span>" + esc(now === "intro" ? T("Skip Intro") : now === "credits" ? T("Skip Credits") : T("Skip Recap")) + "</span>";
        skipEl.classList.add("is-on");
        if (zone === "track" && !skipAside) zone = "skip";
        skipEl.classList.toggle("is-focused", zone === "skip");
    }
    function doSkip() {
        if (!skipOn || !segOf(skipOn)) return;
        var k = skipOn, to = segOf(k).end, dur = TV.player.duration();
        skipDone[k] = true; skipOn = null;
        skipEl.classList.remove("is-on");
        zone = "track";
        TV.sound.select();
        // (2.3) credits to the end: the video is over (watched), the next episode starts, or the player closes
        if (k === "credits" && dur && to >= dur - 15) {
            vod.ended = true;
            if (vod.next && vod.onEpisode && !pip) goEpisode(vod.next); else finish();
            TV.log("markers: credits skipped, the video ends");
            return;
        }
        TV.player.seekTo(to);
        TV.log((srvSegs && srvSegs[k] ? "markers: " : "introdb: ") + k + " skipped");
    }
    /* ---------- paused for a while: "You're watching" (2.0, Nuvio #4142) ----------
       Six seconds into a pause, the title's logo or name, its year, length and rating, the plot, the cast and when it
       ends if it goes on now, over the picture darkened on the left. Any key brings the player back. */
    var pausedFor = 0, pauseOn = false, backArmed = 0;
    function checkPause() {
        // (2.0) a video that could not play is not "paused": no "You're watching" over its message (each tap only took it away)
        var paused = TV.player.state() === "PAUSED" && !(TV.learn && TV.learn.on()) && !scrub && !pop && !errBox.classList.contains("is-on");
        if (!paused) { if (pausedFor >= 3) tracked("start"); pausedFor = 0; if (pauseOn) hidePause(); return; }
        if (pausedFor === 2) tracked("pause");                   // paused for 3 s: Trakt and Simkl hear it (not a seek's short stop)
        if (++pausedFor === 6 && !pauseOn) showPause();
        else if (pauseOn) { var e = pauseEl.querySelector(".pz__end"), dur = TV.player.duration(), pos = TV.player.position(); if (e && dur) e.textContent = T("ends at {t}", { t: TV.hhmm(Date.now() + (dur - pos) * 1000) }); }
    }
    function showPause() {
        var it = vod && vod.item;
        if (!it) return;
        function draw(m) {
            if (!pauseOn || vod.item !== it) return;
            var dur = TV.player.duration(), pos = TV.player.position(), bits = [];
            if (m && m.year) bits.push(m.year);
            if (m && m.runtime) bits.push(TV.runtime(m.runtime));
            if (m && m.genres && m.genres.length) bits.push(m.genres.slice(0, 2).join(TV.comma));
            var cast = ((m && m.cast) || []).filter(function (c) { return c.photo; }).slice(0, 6);
            pauseEl.innerHTML = "<div class='pz__in'><small>" + esc(T("You're watching")) + "</small>" +
                (m && m.logo ? "<img class='pz__logo' src='" + esc(TV.sized(m.logo, "w500")) + "'>" : "<div class='pz__title'>" + esc(vod.title || it.title || it.name) + "</div>") +
                (vod.sub && !(m && String(m.year) === String(vod.sub)) ? "<div class='pz__sub'>" + esc(vod.sub) + "</div>" : "") +
                (bits.length ? "<div class='pz__meta'>" + esc(bits.join("  ·  ")) + (m && m.imdb ? TV.meta.imdbBadge(m.imdb) : "") + "</div>" : "") +
                (m && m.overview ? "<p class='pz__plot'>" + esc(m.overview) + "</p>" : "") +
                (cast.length ? "<div class='pz__cast'>" + cast.map(function (c) { return "<div><i style=\"background-image:url('" + esc(TV.sized(c.photo, "w185")).replace(/'/g, "%27") + "')\"></i><span>" + esc(c.name) + "</span></div>"; }).join("") + "</div>" : "") +
                (dur ? "<div class='pz__end'>" + esc(T("ends at {t}", { t: TV.hhmm(Date.now() + (dur - pos) * 1000) })) + "</div>" : "") + "</div>";
            if (TV.whois) TV.whois.draw(pauseEl, vod, m);                // (2.6) js/whois.js: who is in this episode (Supporter)
        }
        pauseOn = true;
        whyShown("pause screen: shown");
        root.classList.add("is-pausing");
        draw(TV.meta.known(it));
        if (!TV.meta.known(it)) TV.meta.lookup(it).then(draw, function () {});
    }
    function hidePause() { pauseOn = false; pausedFor = 0; root.classList.remove("is-pausing"); }
    function leaveSkip() { if (skipOn) skipAside = skipOn; skipOn = null; skipEl.classList.remove("is-on"); if (zone === "skip") zone = "track"; drawVod(); show(); }
    function nextCard(on) { nextEl.classList.toggle("is-on", on); root.classList.toggle("has-nextcard", on); }
    function dismissNext() { clearInterval(nextTimer); nextCard(false); if (zone === "next") zone = "track"; drawVod(); show(); if (TV.opinions) TV.opinions.drop(vod); }

    /* (2.3) the file's chapters: your media server's (js/media.js markers), else the .mkv's own (js/mkv.js, Samsung) */
    var chapters = null;
    function chaptersNow() {
        if (chapters) return chapters;
        var c = TV.player.current(), info = c && TV.mkv && TV.mkv.info ? TV.mkv.info((c.opts && c.opts._orig) || c.url) : null;
        return info && info.chapters && info.chapters.length > 1 ? info.chapters : [];
    }
    function chapterMenu() {
        var list = chaptersNow(), pos = TV.player.position(), cur = 0;
        list.forEach(function (c, i) { if (c.at <= pos + 1) cur = i; });
        TV.menu(T("Chapters"), list.map(function (c, i) {
            return { label: (c.name || T("Chapter {n}", { n: i + 1 })) + "  ·  " + TV.duration(Math.round(c.at)), check: i === cur, focus: i === cur,
                     run: function () { scrub = null; TV.player.seekTo(c.at); TV.log("chapter " + (i + 1) + " at " + Math.round(c.at) + " s"); show(); } };
        }));
    }
    function times(r) { return String(r).replace(".", TV.locale && /^(fr|es|it|pl|de|pt)/.test(TV.locale) ? "," : ".") + "×"; }
    function speedMenu() {
        var sp = TV.player.speed();
        TV.menu(T("Playback Speed"), [0.5, 0.75, 1, 1.25, 1.5, 2].map(function (r) {
            return { label: r === 1 ? T("Normal") : times(r), check: r === sp, focus: r === sp, run: function () { TV.player.setSpeed(r); TV.toast(r === 1 ? T("Normal speed") : T("Speed {n}", { n: times(r) })); } };
        }));
    }
    function vodMenu() {
        var items = [{ label: T("Start Over"), icon: "restart", run: function () { scrub = null; TV.player.seekTo(0); show(); } },
                     { label: T("Subtitles"), icon: "cc", run: function () { openPop("subs"); } },
                     { label: T("Audio"), icon: "speaker", run: function () { openPop("audio"); } }];
        if (chaptersNow().length) items.splice(1, 0, { label: T("Chapters"), icon: "list", run: chapterMenu });
        if (hasQuality()) items.push({ label: qLabel(), icon: "quality", run: function () { openPop("quality"); } });
        // (2.0) playback speed
        if (TV.player.canSpeed()) {
            var sp = TV.player.speed();
            items.push({ label: T("Playback Speed") + (sp !== 1 ? "  ·  " + times(sp) : ""), icon: "speed", run: speedMenu });
        }
        if (pipCan() || sysCan()) items.push({ label: T("Picture in Picture"), icon: "pip", run: function () { (sysCan() ? sysStart : pipStart)(); } });
        // (2.0, n°7) js/party.js: friends watch it at the same moment, each from their own playlists
        if (TV.party && vod && vod.item && (vod.item.kind === "movie" || vod.item.kind === "series") && !/^(rec|replay):/.test(String(vod.item.id))) {
            items.push(TV.party.menuItem());
            var wnq = TV.party.queueItem ? TV.party.queueItem() : null;            // (2.5) Watch Next
            if (wnq) items.push(wnq);
            var tk = TV.talk ? TV.talk.item() : null;                                // (2.5) Talk While You Watch
            if (tk) items.push(tk);
            // (2.3) js/friends.js: reactions in a party, and friends invited to it
            if (TV.friends) items = items.concat(TV.friends.playerItems());
        }
        // (2.3) this movie or episode in a multiview tile, where it is now, beside channels (js/multiview.js)
        var mvt = vod && vod.item && !vod.noResume && TV.multiview && TV.multiview.titleItem ? TV.multiview.titleItem(vod.item, { ep: vod.ep || null, url: vod.urlNow || vod.url, start: TV.player.position() }, function () { finish(); }) : null;
        if (mvt) items.push(mvt);
        if (TV.learn && TV.learn.can()) items.push(TV.learn.item());             // (2.6)
        items = items.concat(extraItems("vod"));
        items.push({ label: T("Stream Info"), icon: "info", run: function () { openPop("info"); } });
        var before = vod && vod.near && vod.near(-1);                            // (3.8.3, #244)
        if (before) items.push({ label: T("Previous Program") + "  ·  " + TV.hhmm(before[0]) + "  " + (before[2] || ""), icon: "back10", run: function () { progStep(-1); } });
        if (vod && vod.prev) items.push({ label: T("Previous Episode") + "  ·  " + vod.prev.label, icon: "back10", run: function () { goEpisode(vod.prev); } });
        if (vod && vod.next) items.push({ label: (vod.nextWord || T("Next Episode")) + "  ·  " + vod.next.label, icon: "fwd10", run: function () { goEpisode(vod.next); } });
        sleepItem(items); setItem(items);
        TV.menu(vod.title, items);
    }

    /* ---------- sleep timer: the picture stops after 30 min to 2 h, and APL TV goes back to its pages ---------- */
    var sleepAt = 0, sleepTimer = null;
    function sleepItem(items) {
        var left = sleepAt ? Math.max(1, Math.round((sleepAt - Date.now()) / 60000)) : 0;
        items.push({ label: T("Sleep Timer") + (left ? "  ·  " + T("{n} min left", { n: left }) : ""), icon: "moon", run: function () {
            TV.menu(T("Sleep Timer"), [0, 30, 60, 90, 120].map(function (m) {
                return { label: m ? T("In {n} min", { n: m }) : T("Off"), check: m ? false : !sleepAt, run: function () { setSleep(m); } };
            }));
        } });
    }
    function setSleep(min) {
        sleepUntil(min ? Date.now() + min * 60000 : 0);
        if (TV.launcherLink) TV.launcherLink.slept();                    // one timer with APL Launcher's
        TV.toast(min ? T("Playback stops in {n} min", { n: min }) : T("Sleep timer off"));
    }
    function sleepUntil(at) {
        clearTimeout(sleepTimer); sleepAt = at || 0;
        if (sleepAt) sleepTimer = setTimeout(sleepNow, Math.max(1000, sleepAt - Date.now()));
    }
    /* The time is up: all that plays stops, not only the player. A channel goes on in Live TV's window, the Guide's or Multiview
       once the player is closed, and it went on there under "playback stopped" */
    function sleepNow() {
        sleepAt = 0;
        if (TV.multiview && TV.multiview.isOpen()) TV.multiview.close();
        if (open) { if (mode === "live") TV.player.stop(); finish(); }
        TV.player.stop();
        if (TV.podcasts) TV.podcasts.stop();
        // their pages told, once all is closed: with Automatic Preview, the one shown again would start its channel
        TV.live.stopped();
        TV.views.guide.stopped();
        TV.toast(T("Sleep timer: playback stopped"));
    }

    /* ---------- (2.0) picture in picture (n°143) ----------
       The video goes on in a corner while you browse the app. On every screen the video is under the page (Samsung's
       and Android's own players, the <video> elsewhere), so each page layer gets a hole there (clip-path, the hole
       drawn the other way round: no evenodd needed on older screens) and a frame is drawn round it. The remote goes
       back to the page under the player. ⏯ pauses it, ⏹ closes it; the tabs end with its pill (OK: full screen),
       and Back on Home's tabs brings it back full screen. Another video takes its place (js/player.js asks here
       first: pipYield); Live TV and the Guide show no preview meanwhile. Not on a phone (its system has its own). */
    var PIP = [1296, 708, 576, 324], pip = false, pipEl = null, pipCss = null, vodOpts = null, pipShown = 0;
    var PIP_LAYERS = [".bg", ".views", ".detail", ".match", ".sfav", ".scal", ".person", ".sheet", ".vs"];
    /* (2.4, #142) the button and the menu's line from Live TV and the Guide too: they were kept away from them (their
       pages show a preview beside the list), so a channel opened from Favorites had no corner unless Back Keeps Playing
       was on, while the same channel opened from Search had one. The preview only shows the channel focused; the corner
       keeps the channel on while you go to Movies, Sports or Search. */
    function pipCan() {
        return open && !pip && !TV.PHONE && !TV.PORTRAIT && !(TV.multiview && TV.multiview.isOpen());
    }
    // bottom right of the picture's whole size (a computer's window can be wider than 16:9: js/player.js FULL)
    // (3.8.7) Settings: under its picture (css .has-pip #v-settings), its rows run down to the other corner
    function pipRect() {
        var F = TV.player.FULL, w = 576, h = 324, m = 48, set = !!(TV.shell && TV.shell.current && TV.shell.current() === "settings");
        PIP = [set ? (TV.RTL ? 1152 : 192) : F[0] + F[2] - w - m, F[1] + F[3] - h - m, w, h];
        // (3.9, #264) Live TV with its channels in a list: where that page has its picture. Lower, the corner hid the channel's name
        var box = TV.shell && TV.shell.current && TV.shell.current() === "live" && TV.live && TV.live.box && TV.live.box();
        if (box) PIP = box;
        return PIP;
    }
    // another page: the corner goes where that page has room
    function pipPlace() {
        if (!pip) return;
        var was = PIP.join();
        if (pipRect().join() === was) return;
        pipHole(true); pipFrame(true); TV.player.setRect(PIP);
    }
    function pipHole(on) {
        if (!pipCss) { pipCss = document.createElement("style"); document.head.appendChild(pipCss); }
        if (!on) { pipCss.textContent = ""; return; }
        var x1 = PIP[0], y1 = PIP[1], x2 = PIP[0] + PIP[2], y2 = PIP[1] + PIP[3], px = function (x, y) { return x + "px " + y + "px"; };
        var poly = "polygon(0 0, 100% 0, 100% 100%, 0 100%, 0 0, " + [px(x1, y1), px(x1, y2), px(x2, y2), px(x2, y1), px(x1, y1)].join(", ") + ", 0 0)";
        pipCss.textContent = PIP_LAYERS.map(function (l) { return ".has-pip " + l; }).join(", ") + " { -webkit-clip-path: " + poly + "; clip-path: " + poly + "; }";
    }
    function pipTitle() { return mode === "vod" && vod ? vod.title + (vod.sub ? "  ·  " + vod.sub : "") : ch ? ch.name : ""; }
    function pipFrame(on) {
        if (!pipEl) {
            pipEl = el("div", "pip");
            pipEl.innerHTML = "<div class='pip__state'></div><div class='pip__bar'><span class='pip__t'></span><span class='pip__keys'></span></div><div class='pip__x'>" + TV.icon("close", 26) + "</div>";
            document.body.appendChild(pipEl);
        }
        pipEl.classList.toggle("is-on", on);
        if (!on) { pipEl.classList.remove("is-told", "is-paused"); return; }
        pipEl.style.left = PIP[0] + "px"; pipEl.style.top = PIP[1] + "px"; pipEl.style.width = PIP[2] + "px"; pipEl.style.height = PIP[3] + "px";
        pipEl.querySelector(".pip__t").textContent = pipTitle();
        // (2.1) no pill in the tabs any more: the corner says how it comes back full screen
        pipEl.querySelector(".pip__keys").innerHTML = TV.icon("playpause", 20) + "<span>" + esc(T("Pause")) + "</span><b>·</b>" + TV.icon("stop", 18) + "<span>" + esc(T("Close")) + "</span>" +
            (TV.PHONE ? "" : "<b>·</b><span>" + esc(T("Back: Full Screen")) + "</span>");
        pipPaint();
        // the title and the keys for a few seconds, then the picture alone
        pipEl.classList.add("is-told"); clearTimeout(pipShown);
        pipShown = setTimeout(function () { if (pipEl) pipEl.classList.remove("is-told"); }, 5000);
    }
    function pipPaint() {
        if (!pipEl) return;
        var st = TV.player.state();
        pipEl.querySelector(".pip__state").innerHTML = st === "PAUSED" ? TV.icon("pause", 54) : "";
        pipEl.classList.toggle("is-paused", st === "PAUSED");
    }
    function pipStart() {
        if (!pipCan()) return;
        if (TV.matchview) TV.matchview.left();
        closePop(true); hideBar(); clearTimeout(nextTimer);
        if (pauseOn) hidePause();
        prog = null; root.classList.remove("has-list"); catsOff();
        zone = mode === "live" ? "live" : "track"; iconIndex = 0;
        nextCard(false); skipEl.classList.remove("is-on");
        pip = true;
        root.classList.add("is-pip");
        document.body.classList.remove("is-fullscreen");
        document.body.classList.add("has-pip");
        pipRect();
        pipHole(true);
        pipFrame(true);
        TV.player.setRect(PIP);
        TV.popNav(screen);                                // the page under the player has the remote again
        if (TV.shell && TV.shell.pipChanged) TV.shell.pipChanged();
        TV.log("pip: " + (mode === "vod" ? "movie" : "channel") + " in the corner");
    }
    // the corner's look goes (the player itself stays as it is: full screen again, or closed by finish)
    function pipOff() {
        pip = false;
        clearTimeout(pipShown);
        if (root) root.classList.remove("is-pip");
        document.body.classList.remove("has-pip");
        pipHole(false);
        pipFrame(false);
        if (TV.shell && TV.shell.pipChanged) TV.shell.pipChanged();
    }
    function pipFull() {
        if (!pip) return;
        pipOff();
        document.body.classList.add("is-fullscreen");
        TV.player.setRect(TV.player.FULL);
        TV.pushNav(screen);
        if (mode === "vod") drawVod(); else drawLive();
        show();
        TV.log("pip: full screen again");
    }
    /* (2.4) Stop on the corner: the video stops. A channel sent there from Live TV or the Guide went on playing behind
       their page, at the corner's size and without its frame (their own close keeps a channel on, js/live.js) */
    function pipEnd() { if (!pip) return; if (mode === "live") TV.player.stop(); finish(); }
    /* (3.4, #224) A phone or a tablet with Android: its own small window over the other apps (Pip.java). Leaving APL TV while a
       video plays full screen puts it there (Settings > Playback > Picture in Picture), and so does the player's
       Picture in Picture button. The page is drawn small with the video, so its subtitles come along; all the rest of the
       player steps aside meanwhile (is-syspip), and a video that ends there takes the window with it. An iPhone has its
       own (Player.swift). */
    var sys = { can: null, told: null, on: false };
    function sysCan() {
        if (sys.can === null) { var A = global.APLAndroid; try { sys.can = !!(TV.ANDROID && !TV.IOS && TV.PHONE && A && typeof A.sysPipCan === "function" && A.sysPipCan()); } catch (e) { sys.can = false; } }
        return sys.can;
    }
    function sysTell() {
        if (!sysCan()) return;
        var may = open && !!TV.player.current() && !(TV.multiview && TV.multiview.isOpen()) && !(TV.matchview && TV.matchview.isOpen()) && (sys.on || TV.pref("leavePip") !== false);
        if (may !== sys.told) { sys.told = may; try { global.APLAndroid.sysPipAuto(may); } catch (e) {} }
    }
    function sysStart() {
        closePop(true); hideBar();
        try { if (!global.APLAndroid.sysPipNow()) TV.toast(T("Allow Picture in Picture for APL TV in Android's settings."), true); } catch (e) {}
    }
    function sysPip(on) {
        sys.on = on;
        document.body.classList.toggle("is-syspip", on);
        TV.log("Android's small window: " + (on ? "in" : "out"));
        if (on && open) { closePop(true); hideBar(); }
    }
    function sysOver() { if (sys.on) setTimeout(function () { if (sys.on && !open) try { global.APLAndroid.sysPipEnd(); } catch (e) {} }, 1500); }
    /* (2.2) Settings › Playback › Back Keeps Playing (off by default): Back in the player sends the movie or channel into
       the corner, the pages usable beside it; ⏹ closes it. Not where the corner can't be (multiview, a phone). */
    function cornerOnBack() { return TV.pref("backToCorner") === true && pipCan(); }
    // a computer's window made bigger or smaller: the corner follows its new bottom right
    global.addEventListener("resize", function () {
        if (pip) setTimeout(function () { if (!pip) return; pipRect(); pipHole(true); pipFrame(true); TV.player.setRect(PIP); }, 80);
        // a phone turned sideways for the film: the bar's width is measured again (the dot stayed at a third of it,
        // measured on the upright page before the turn); again once the new layout has settled
        if (vb) { vb.w = 0; setTimeout(function () { if (vb) { vb.w = 0; drawVod(); } }, 300); }
    });
    /* Another picture asks for the player (js/player.js play): the corner's own (a replay's other address, the same
       channel in MPEG-TS) stays in the corner; any other closes it first (the movie's place is kept) */
    function pipYield(opts) {
        if (!pip) return;
        var now = mode === "live" && TV.live.playingNow && TV.live.playingNow();
        var same = (mode === "vod" && opts === vodOpts) || (mode === "live" && opts.live && ch && now && (now.id === ch.id || (!!now.key && now.key === ch.key)));
        if (same) { opts.rect = PIP; return; }
        TV.log("pip: another picture takes the player");
        onClose = null;                                   // (Live TV's own: it would stop the picture just asked for)
        finish();
    }
    TV.addHotkey(function (code) {
        if (!pip) return false;
        if (code === K.PLAY || code === K.PAUSE || code === K.PLAYPAUSE) {
            var paused = TV.player.state() === "PAUSED";
            if (code === K.PLAYPAUSE || (code === K.PLAY && paused) || (code === K.PAUSE && !paused)) TV.player.toggle();
            setTimeout(pipPaint, 150);
            return true;
        }
        if (code === K.STOP) { pipEnd(); return true; }
        return false;
    });

    /* ---------- shared ---------- */
    /* (2.1.3, #97) What a computer can't decode in a stream, by its name (js/player.js codecInfo) */
    function codecHint(f) {
        return f.picture && f.sound ? T("Its picture is in {picture} and its sound in {sound}, formats this computer can't play. It plays on a TV.", f)
             : f.sound ? T("Its sound is in {sound}, a format this computer can't play. It plays on a TV.", f)
             : f.picture ? T("Its picture is in {picture}, a format this computer can't decode. It plays on a TV.", f)
             : T("Its format can't be played on this computer. It plays on a TV.");
    }
    /* (3.4, #221) a computer whose player never reached the server ("NET ERR_...", js/player.js deskWhy): what to try */
    function netHint(e) {
        var m = /^NET (ERR_[A-Z0-9_]+)/.exec(String(e || ""));
        return !m || /UNSAFE_PORT|ERR_FAILED/.test(m[1]) ? "" : /DISCONNECTED|NETWORK_CHANGED/.test(m[1]) ? T("Can't reach the server. Check your internet connection; if it works, the server may be down: try again later.")
             : /CERT/.test(m[1]) ? T("Its security certificate is no longer valid. Try again later, or ask your provider.")
             // (3.5, #221) something answers there, but not as a secure server: its provider's trouble, or a block's page
             : /SSL/.test(m[1]) ? T("The secure connection to it fails. Your provider may have a problem, or your internet provider may be blocking it. Try another network, your phone's for example, or ask your provider.")
             : T("An antivirus, a VPN or your internet provider may be blocking it. Try another network, your phone's for example.");
    }
    function error(title, detail, hint) {
        if (pip) { TV.toast(title, true); finish(); return; }
        errBox.innerHTML = "<h3>" + esc(title) + "</h3><p>" + esc(hint || T("Try another channel, or try again later.")) + (detail ? "<br><small style='opacity:.6'>" + esc(detail) + "</small>" : "") + "</p>";
        errBox.classList.add("is-on");
        if (TV.motion) TV.motion.stop();                       // (2.6) the message is not left behind the dark nor a theme's curtain
        stateBox.classList.remove("is-on");
    }
    // (the ring not turned under a message already there: it showed through it)
    function buffering(b) { stateBox.classList.toggle("is-on", !!b && !errBox.classList.contains("is-on")); if (!b) errBox.classList.remove("is-on"); }
    function finish(keepPlayer) {
        var last = ch, asks = mode === "vod" && TV.opinions ? TV.opinions.leaving(vod, keepPlayer || pip) : null;          // (3.0) how was it?
        if (TV.PHONE && TV.videoTurn) TV.videoTurn(false);  // the phone turns as it is held again
        if (tsh) tsLive();                                // the picture under Live TV is live again
        try {
            if (mode === "vod" && vod) {
                var r = D.resumeOf(vod.resumeKey);
                if (!vod.noResume) TV.save("lastWatch", r && !r.done && r.pos > 60 ? vodPlace(vod) : null);
            } else if (mode === "live" && ch) TV.save("lastWatch", { kind: "live", id: ch.id, at: Date.now() });
        } catch (e) {}
        if (mode === "vod") { save(false); tell("stop"); tracked("stop"); if (!keepPlayer) TV.player.stop(); D.resumeChanged(); }
        if (TV.thumbs) TV.thumbs.close();
        if (TV.blackbox && TV.blackbox.video) TV.blackbox.video("");       // (3.6) vidWatch
        stopExt(); clearTimeout(subTimer); putSub("");     // no subtitle line left on screen after the video
        closeOsd();
        if (TV.pushShelf) TV.pushShelf();
        var cb = onClose; onClose = null;
        if (mode === "vod" && vod && vod.onClose) vod.onClose();
        if (cb) cb(last, ctxCat ? ctxCat.id : "");
        if (asks) asks();
    }

    /* Number keys: the channel number grows as you type, then it opens */
    var numBuf = "", numTimer = null;
    function number(d, done) {
        if (!root) build();
        numBuf = (numBuf + d).slice(-4);
        numBox.textContent = numBuf;
        numBox.classList.add("is-on");
        root.classList.add("is-on");
        clearTimeout(numTimer);
        numTimer = setTimeout(function () {
            var n = parseInt(numBuf, 10); numBuf = "";
            numBox.classList.remove("is-on");
            if (!open) root.classList.remove("is-on");
            done(n);
        }, 1400);
    }

    function liveKey(code) {
        var d = TV.digit(code), shown = root.classList.contains("is-shown");
        // 0 on its own, as on many TVs: the channel before (when no channel has number 0)
        if (d >= 0) { number(d, function (n) { var c = TV.live.findNumber(n, ch && ch.src); if (c) zapTo(c); else if (n === 0 && prevOk()) { if (!tsAsk(K.PREV_CH)) recall(); } else TV.toast(T("No channel {n}", { n: n })); }); return; }
        if (code === K.GUIDE) { openGuide(); return; }
        /* (2.4, #84) a key you gave a function (Settings › Remote Buttons): the ones that mean something over a channel.
           The others (a tab, Search) are for APL TV's pages */
        var mk = TV.keyMap && !root.classList.contains("has-list") && zone !== "icons" ? TV.keyMap()[code] : "";
        if (mk === "previous-channel") { if (!tsAsk(K.PREV_CH)) recall(); return; }
        if (mk === "tab:guide") { openGuide(); return; }
        if (mk === "categories") { openList(); return; }
        if (prog) {
            if (code === K.UP || code === K.DOWN) { progMove(code === K.UP ? -1 : 1); return; }
            if (code === K.LEFT || code === K.RIGHT) { progDay(code === K.LEFT ? -1 : 1); return; }
            if (TV.isBack(code)) closeList();
            return;
        }
        if (root.classList.contains("has-list")) {
            // (3.8.7, #223) ◀ once more: the pages of APL TV
            if (inCats) { if (TV.isBack(code)) closeList(); else if (code === K.LEFT) { TV.sound.tick(); TV.playerPages({ guide: guideOn() ? openGuide : null }); } else { if (cats.key(code) === false) TV.sound.edge(); show(0); } return; }
            if (code === K.LEFT && catsCan()) { openCats(); return; }
            if (code === K.RIGHT) { openGuide(); return; }
            if (code === K.UP) { vlist.move(-1); TV.epg.ensure(ctx.slice(Math.max(0, vlist.index - 5), vlist.index + 10)); return; }
            if (code === K.DOWN) { vlist.move(1); TV.epg.ensure(ctx.slice(Math.max(0, vlist.index - 5), vlist.index + 10)); return; }
            if (code === K.LEFT || TV.isBack(code)) { closeList(); return; }
            return;
        }
        if (zone === "icons") {
            var icons = liveIcons();
            if (code === K.LEFT) { if (iconIndex > 0) { iconIndex--; TV.sound.tick(); } else { zone = "live"; } drawLive(); show(); return; }
            if (code === K.RIGHT) { if (iconIndex < icons.length - 1) { iconIndex++; TV.sound.tick(); drawLive(); } else TV.sound.edge(); show(); return; }
            var lr = code === K.UP ? rowTo(-1) : code === K.DOWN ? rowTo(1) : -1;
            if (lr >= 0) { iconIndex = lr; TV.sound.tick(); drawLive(); show(); return; }
            if (TV.isBack(code) || code === K.UP || code === K.DOWN) { zone = "live"; drawLive(); show(); return; }
            return;
        }
        // timeshift: ⏯ pauses and resumes, ◀ ▶ (or ⏪ ⏩) 10 s back or forward (held: 30 s), ⏹ back to live
        if ((code === K.PAUSE || code === K.PLAYPAUSE) && !(tsh && tsh.paused) && tsPause()) return;
        if ((code === K.PLAY || code === K.PLAYPAUSE) && tsh && tsh.paused) { tsResume(); return; }
        if (tsh && (code === K.LEFT || code === K.RW)) { tsJump(-1); return; }
        if (tsBehind() && (code === K.RIGHT || code === K.FF)) { tsJump(1); return; }
        if (tsBehind() && code === K.STOP) { tsCatchUp(); return; }
        if (tsBehind() && code === K.UP) { zone = "icons"; iconIndex = 0; TV.sound.tick(); drawLive(); show(); return; }
        // (3.8.3) nothing kept yet (Automatic Timeshift off): the provider's replay, when it has one, a skip before now
        if (code === K.RW && !tsh && !TV.isHeld() && tsReplayAt(Date.now() - (+TV.pref("skipSec") || 10) * 1000, "the rewind key")) return;
        if (code === K.RW && tsOn()) { TV.toast(T("Pause the channel first: APL TV keeps it from that moment.")); return; }
        // paused live TV: another channel would lose what was kept, the first press only warns
        if ((code === K.DOWN || code === K.CH_UP || code === K.CH_DOWN || code === K.PREV_CH || code === K.PREV) && tsAsk(code)) return;
        switch (code) {
            // CH+ and CH- as on every TV: the next and the previous channel. The arrows go up and down the list, or (#63:
            // Settings > Up Arrow: Next Channel) Up to the next channel, as on many remotes
            case K.CH_UP: zap(1); return;
            case K.CH_DOWN: zap(-1); return;
            // a phone: a swipe up is always the next channel (the TV's setting, brought by a move, turned it around)
            case K.UP: zap(TV.pref("zapUpNext") && !TV.PHONE ? 1 : -1); return;
            case K.DOWN: zap(TV.pref("zapUpNext") && !TV.PHONE ? -1 : 1); return;
            case K.RIGHT:
                if (shown && liveIcons().length) { zone = "icons"; iconIndex = 0; TV.sound.tick(); drawLive(); show(); return; }
                drawLive(); tickClock(); show(); return;
            case K.LEFT: case K.INFO: drawLive(); tickClock(); show(); return;
            case K.PREV_CH: case K.PREV: recall(); return;
            case K.CH_LIST: openList(); return;
        }
        if (TV.isBack(code)) {
            if (shown && !tsArmed(code)) { hideBar(); return; }
            if (cornerOnBack()) { pipStart(); return; }        // the corner keeps the paused channel
            if (tsAsk(code)) return;
            finish();
        }
    }
    /* Paused live TV (timeshift): leaving it or another channel loses what was kept. The first such press only warns;
       the same key again within 3 s does it. */
    var tsWarn = { code: 0, at: 0 };
    function tsArmed(code) { return !!tsh && tsWarn.code === code && Date.now() - tsWarn.at <= 3000; }
    function tsAsk(code) {
        if (!tsBehind() || tsh.hold) return false;                 // (tsHold: nothing is kept)
        if (tsh.auto && !tsh.paused && !tsFar()) return false;     // a few seconds back: nothing worth a warning
        if (tsArmed(code)) { tsWarn.at = 0; return false; }
        tsWarn = { code: code, at: Date.now() };
        drawLive(); show();
        TV.toast(T("The paused program will be lost. Press again to continue."));
        return true;
    }
    // under the timeline: the buttons folded away, or the tabs (Next Episode…). false: neither
    function under() {
        if (vb && vb.icons.length && folds()) { zone = "icons"; iconIndex = 0; }
        else if (vb && vb.tabs.length) { zone = "tabs"; tabIndex = (vod && vod.next && vod.prev) || vb.tabDefs[0].id === "before" ? 1 : 0; }
        else return false;
        TV.sound.tick(); drawVod(); show();
        return true;
    }
    // (3.8.7) the bar's own Back and Forward in Live TV: the remote's ⏪ and ⏩
    function liveSkip(d) {
        if (tsh && (d < 0 || tsBehind())) { tsJump(d); return; }
        if (d > 0) { TV.sound.edge(); show(); return; }                  // (live: nothing after)
        if (tsReplayAt(Date.now() - skipSec() * 1000, "the back button")) return;
        TV.toast(T("Pause the channel first: APL TV keeps it from that moment."));
    }
    function vodKey(code) {
        var d = TV.digit(code), shown = root.classList.contains("is-shown");
        if (zone === "next") {
            if (code === K.UP || code === K.LEFT || code === K.RIGHT) { /* the card keeps the focus */ return; }
            if (TV.isBack(code) || code === K.DOWN) { dismissNext(); return; }
        }
        if (zone === "skip") {
            if (TV.isBack(code) || code === K.DOWN) { leaveSkip(); return; }
            if (code === K.UP) {
                if (shown && !folds() && vb && vb.icons.length) { zone = "icons"; iconIndex = 0; skipEl.classList.remove("is-focused"); TV.sound.tick(); drawVod(); show(); }
                return;
            }
            zone = "track"; skipEl.classList.remove("is-focused");          // ◀ ▶ move in the video as usual, the button stays
        }
        if (d >= 0) { jumpTo(d / 10); return; }
        if (zone === "icons") {
            if (code === K.LEFT) { if (iconIndex > 0) { iconIndex--; TV.sound.tick(); } else TV.sound.edge(); drawVod(); show(); return; }
            if (code === K.RIGHT) { if (iconIndex < vb.icons.length - 1) { iconIndex++; TV.sound.tick(); } else if (folds() && vb.tabs.length) { zone = "tabs"; tabIndex = 0; TV.sound.tick(); } else TV.sound.edge(); drawVod(); show(); return; }
            var vr = code === K.UP ? rowTo(-1) : code === K.DOWN ? rowTo(1) : -1;
            if (vr >= 0) { iconIndex = vr; TV.sound.tick(); drawVod(); show(); return; }
            if (folds() && code === K.DOWN) { TV.sound.edge(); return; }          // (they are under the timeline)
            if (code === K.DOWN || TV.isBack(code) || (code === K.UP && folds())) { zone = code === K.UP && vb.trio.length ? "trio" : "track"; trioIndex = 1; TV.sound.tick(); drawVod(); show(); return; }
            if (code === K.UP) { TV.sound.edge(); return; }
        }
        if (zone === "trio") {
            if (!vb || !vb.trio.length) zone = "track";
            else {
                if (code === K.LEFT || code === K.RIGHT) { var tn = trioIndex + (code === K.LEFT ? -1 : 1); if (tn < 0 || tn > 2) TV.sound.edge(); else { trioIndex = tn; TV.sound.tick(); } drawVod(); show(); return; }
                if (code === K.UP || (TV.isBack(code) && !scrub)) { zone = "track"; TV.sound.tick(); drawVod(); show(); return; }
                if (code === K.DOWN) { if (scrub || !under()) TV.sound.edge(); return; }
            }
        }
        if (zone === "tabs") {
            if (code === K.LEFT) { if (tabIndex > 0) { tabIndex--; TV.sound.tick(); } else if (folds() && vb.icons.length) { zone = "icons"; iconIndex = vb.icons.length - 1; TV.sound.tick(); } else TV.sound.edge(); drawVod(); show(); return; }
            if (code === K.RIGHT) { if (tabIndex < vb.tabs.length - 1) { tabIndex++; TV.sound.tick(); } else TV.sound.edge(); drawVod(); show(); return; }
            if (code === K.UP || TV.isBack(code)) { zone = code === K.UP && vb.trio.length ? "trio" : "track"; trioIndex = 1; TV.sound.tick(); drawVod(); show(); return; }
            if (code === K.DOWN) { TV.sound.edge(); return; }
        }
        switch (code) {
            case K.LEFT: seek(-1); return;
            case K.RIGHT: seek(1); return;
            case K.RW: seek(-1, true); return;
            case K.FF: seek(1, true); return;
            case K.UP:
                if (skipOn && !scrub) { zone = "skip"; skipEl.classList.add("is-focused"); TV.sound.tick(); drawVod(); show(); return; }
                if (shown && !scrub && !folds() && !(vb && !vb.icons.length)) { zone = "icons"; iconIndex = 0; TV.sound.tick(); drawVod(); show(); return; }
                drawVod(); show(); return;
            case K.DOWN:
                if (shown && !scrub && vb && vb.trio.length) { zone = "trio"; trioIndex = 1; TV.sound.tick(); drawVod(); show(); return; }
                if (shown && !scrub && under()) return;
                drawVod(); show(); return;
            case K.INFO: drawVod(); show(); return;
            case K.PLAY: TV.player.resume(); drawVod(); show(); return;
            case K.PAUSE: TV.player.pause(); drawVod(); show(0); return;
            case K.PLAYPAUSE: TV.player.toggle(); drawVod(); show(); return;
            case K.STOP: finish(); return;
            case K.NEXT: if (vod && vod.near) progStep(1); else if (vod && vod.next) goEpisode(vod.next); return;
            case K.PREV: if (vod && vod.near) progStep(-1); else if (vod && vod.prev) goEpisode(vod.prev); return;
            // (3.8.3, #244) a replay: CH- the program before, CH+ the one after (many remotes have no other such key)
            case K.CH_UP: case K.CH_DOWN: if (vod && vod.near) progStep(code === K.CH_UP ? 1 : -1); return;
        }
        if (TV.isBack(code)) {
            if (scrub) { cancelSeek(); return; }
            // (2.6) not started yet (its page still fades, or the theme's curtain is closed): Back leaves at once, nothing to lose
            if (document.body.classList.contains("is-coming")) { finish(); return; }
            // (2.2) Settings › Playback › Back Keeps Playing: into the corner, nothing stops (the bar first goes, as now)
            if (cornerOnBack()) { if (shown && TV.player.state() !== "PAUSED") { hideBar(); return; } pipStart(); return; }
            /* (2.0) Back with nothing on the screen no longer leaves at once: the bar shows and says so; Back again
               within 5 s, as long as the words and the bar are there, leaves (a press by mistake stopped the movie; 3 s before
               3.8.10: a Back a moment later only put the bar away, PR 257) */
            if (Date.now() - backArmed <= 5200) { backArmed = 0; TV.toastOff(); finish(); return; }
            // (2.1) a phone: its back gesture or button leaves at once (Netflix, YouTube); a TV's remote is pressed by mistake
            if (TV.PHONE) { finish(); return; }
            if (shown && TV.player.state() !== "PAUSED") { hideBar(); return; }
            if (!shown) { backArmed = Date.now(); drawVod(); show(); TV.toast(T("Press Back again to stop"), true); return; }
            finish();
        }
    }

    /* ---------- (2.0) a touch screen or a mouse: the movie player as YouTube's app does it ----------
       - A tap on the picture: the bar shows or hides (a mouse click: play/pause; moving the mouse shows the bar).
       - Two quick taps on the left or the right of the picture: 10 s back or forward, and each more tap there 10 s
         more (a ripple says how much). Held on the picture: 2× while the finger stays.
       - The timeline follows the finger (a touch near it is enough); −10 s, play/pause and +10 s in the middle, and
         a button to leave at the top left, while the bar shows. Its buttons, its menus, Skip Intro and Next Episode
         answer a tap directly.
       js/touch.js leaves the player to this ([data-own-touch]); Live TV keeps js/touch.js (a tap is the remote's OK). */
    /* (3.8.7) LG's Magic Remote (TV.POINTER): the same, while its pointer is in sight only: with the arrows the player is the
       one of every TV. The pointer's OK held is the remote's OK held (the player's menu), not 2×. */
    var TOUCHY = !!(TV.TOUCH || TV.DESKTOP || TV.POINTER), tz = null, rip = null, tc = null, tClose = null, fastEl = null;
    var tp = null, lastTap = { at: 0, side: 0 }, ripN = 0, ripTimer = null, tapPend = null, fast = null, mouseAt = 0;
    /* (2.1.2) two fingers on a film, as YouTube's: apart, the picture fills the whole screen (Zoom, its edges cut off);
       together, the whole picture again (Fit). Where the app's player can (js/player.js canZoom) */
    var pins = {}, pinch = null;
    function pinDist() { var k = Object.keys(pins); if (k.length < 2) return 0; var a = pins[k[0]], b = pins[k[1]]; return Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y)); }
    function pinchEnd() {
        var p = pinch; pinch = null;
        if (!p || !p.d0 || !TV.player.canZoom() || TV.PORTRAIT) return;          // upright: no zoom (js/player.js applyPicture)
        var r = p.d / p.d0, now = TV.pref("pictureMode") || "fit", want = r > 1.15 ? "zoom" : r < 0.87 ? "fit" : null;
        if (!want || want === now) return;
        TV.setPref("pictureMode", want); TV.player.setPicture(want);
        TV.toast(want === "zoom" ? T("Zoom to Fill") : T("Fit to Screen"));
        TV.log("picture by two fingers: " + want);
    }
    function buildTouch() {
        tz = el("div", "osd__tz");
        rip = el("div", "osd__rip", "<div class='osd__ripin'><i>" + TV.icon("play", 30) + TV.icon("play", 30) + TV.icon("play", 30) + "</i><b></b></div>");
        tz.appendChild(rip);
        root.insertBefore(tz, subsBox);
        // a round arrow with 10 in it (the remote's icons for these are "previous" and "next")
        function ten(fwd) { return TV.skipIcon(fwd, 10, 88); }
        tc = el("div", "osd__tc", "<div class='osd__tbtn' data-t='back'>" + ten(false) + "</div><div class='osd__tbtn is-pp' data-t='pp'></div>" +
            "<div class='osd__tbtn' data-t='fwd'>" + ten(true) + "</div>");
        tClose = el("div", "osd__tclose", TV.icon("chevron", 44));
        tClose.setAttribute("data-t", "close");
        fastEl = el("div", "osd__fast", "<b>2×</b>" + TV.icon("play", 24) + TV.icon("play", 24));
        root.appendChild(tc); root.appendChild(tClose); root.appendChild(fastEl);
        root.addEventListener("pointerdown", tDown);
        root.addEventListener("pointermove", tMove);
        global.addEventListener("pointermove", liveMove, true);
        root.addEventListener("pointerup", tUp);
        root.addEventListener("pointercancel", tCancel);
    }
    function tOwn() { return open && mode === "vod" && !!vod && TOUCHY; }
    // the pointer's OK held on the picture: the player's menu, wherever the arrows were in the bar. true: done here
    function ptrHold() {
        if (!open || pop || pauseOn || scrub || simple() || root.classList.contains("has-list")) return false;
        zone = mode === "live" ? "live" : "track"; iconIndex = 0;
        if (!screen.canHold()) return false;
        screen.longOk(); return true;
    }
    function ownHand() { if (open && mode === "vod" && TV.byHand()) root.setAttribute("data-own-touch", "1"); else root.removeAttribute("data-own-touch"); }
    if (TV.POINTER) (TV.pointerDo = TV.pointerDo || []).push(function () {
        if (!root || !open || pip) return;
        ownHand();
        if (!TV.pointerOn && tp) tCancel();
        TV.osd.iconsChanged();
    });
    function within(t, sel) { return t && t.closest ? t.closest(sel) : null; }
    function sideOf(x) { var w = global.innerWidth || 1920; return x < w * 0.38 ? -1 : x > w * 0.62 ? 1 : 0; }
    /* the timeline under (or near) the finger, while the bar shows */
    function nearBar(x, y) {
        if (!vb || !vb.dot || !root.classList.contains("is-shown")) return false;
        // as wide as a finger: on a phone the whole page is 1080 high, so 90 is about a centimetre
        var r = vb.dot.parentNode.getBoundingClientRect(), k = r.height / 10 || 1;
        return r.width > 0 && x >= r.left - 40 * k && x <= r.right + 40 * k && y >= r.top - 90 * k && y <= r.bottom + 90 * k;
    }
    /* (2.1.2) a finger: a button of the bar within its reach (about 14 points on the screen) takes the tap before the
       timeline does. On a phone held sideways the icons are small and just over the timeline, and a tap a little under
       Subtitles moved the film instead (an iPhone) */
    function nearBtn(x, y) {
        if (!vb || !root.classList.contains("is-shown")) return null;
        var vv = global.visualViewport, sc = vv && vv.scale > 0 && vv.scale < 1 ? vv.scale : 1;
        var reach = Math.min(48, 14 / sc), best = null, bestD = reach;
        (vb.icons || []).concat(vb.tabs || [], vb.trio || []).forEach(function (b) {
            if (!b || !b.getBoundingClientRect) return;
            var r = b.getBoundingClientRect();
            if (!r.width) return;
            var dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0, dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
            var d = Math.sqrt(dx * dx + dy * dy);
            if (d <= bestD) { bestD = d; best = b; }
        });
        // nearer to the timeline itself than to the button: the timeline's
        var tr = best && vb.dot && vb.dot.parentNode.getBoundingClientRect();
        if (tr && tr.width) { var ty = Math.abs(y - (tr.top + tr.bottom) / 2); if (ty < bestD) return null; }
        return best;
    }
    function barTo(x) {
        var dur = barDur();
        if (!dur || (scrub && scrub.pending)) return;
        var r = vb.dot.parentNode.getBoundingClientRect();
        if (!scrub) scrub = {};
        aimAt(TV.clamp((x - r.left) / (r.width || 1), 0, 1), dur);
        clearTimeout(seekTimer);
        drawVod(); show(0);
    }
    function ripple(side, sec) {                             // ripN: the seconds so far
        ripN += sec || skipSec();
        rip.className = "osd__rip is-on " + (side < 0 ? "is-left" : "is-right");
        rip.querySelector("b").textContent = ripN + " s";
        root.classList.add("is-rippling");                  // the buttons in the middle step aside, as on YouTube
        clearTimeout(ripTimer);
        ripTimer = setTimeout(function () { rip.classList.remove("is-on"); root.classList.remove("is-rippling"); ripN = 0; }, 800);
    }
    function endFast() {
        if (!fast) return;
        try { TV.player.setSpeed(fast.was || 1); } catch (e) {}
        fast = null; fastEl.classList.remove("is-on");
    }
    function tDown(e) {
        if (!tOwn()) return;
        e.preventDefault();
        autoRun = 0;
        var t = e.target, x = e.clientX, y = e.clientY;
        if (e.pointerType === "touch") {
            pins[e.pointerId] = { x: x, y: y };
            var n = Object.keys(pins).length;
            if (n >= 2) {                                          // a second finger: a pinch, not a tap nor 2×
                if (tp) { clearTimeout(tp.hold); if (tp.kind === "fast") endFast(); if (tp.kind === "bar") { scrub = null; drawVod(); } }
                clearTimeout(tapPend);
                tp = null;
                if (n === 2) { var d = pinDist(); pinch = { d0: d, d: d }; }
                return;
            }
        }
        tp = { id: e.pointerId, x: x, y: y, t: t, mouse: e.pointerType === "mouse", moved: false, kind: "pic" };
        if (e.button === 2) { tp = null; screen.key(K.RETURN); return; }       // a right click: the remote's Back
        // the "You're watching" screen: a tap takes it away; on a button (the Back arrow…), the button works at once too
        if (pauseOn) { hidePause(); drawVod(); show(); if (!within(t, ".osd__tclose, .osd__tbtn, .pv__btn, .pv__tab, .pv__tri")) { tp.kind = "done"; return; } }
        if (pop) { var lb = popEl.querySelector(".osd__poplist"); tp.kind = "pop"; tp.scroll = lb ? lb.scrollTop : 0; tp.lb = lb; return; }
        if (within(t, ".osd__tbtn, .osd__tclose, .pv__btn, .pv__tab, .pv__tri, .osd__fold, .osd__skip, .osd__nextcard")) { tp.kind = "btn"; return; }
        var nb = !tp.mouse && nearBtn(x, y);
        if (nb) { tp.kind = "btn"; tp.t = nb; return; }
        if (nearBar(x, y)) {
            tp.kind = "bar";
            try { root.setPointerCapture(e.pointerId); } catch (er) {}
            barTo(x);
            return;
        }
        tp.hold = setTimeout(function () {
            if (TV.POINTER) { if (tp && tp.kind === "pic" && !tp.moved) { tp = null; ptrHold(); } return; }
            if (!tp || tp.kind !== "pic" || tp.moved || !TV.player.canSpeed() || TV.player.state() !== "PLAYING") return;
            tp.kind = "fast";
            clearTimeout(tapPend);
            fast = { was: TV.player.speed() };
            TV.player.setSpeed(2);
            fastEl.classList.add("is-on");
        }, 550);
    }
    /* (3.8.11) A mouse that lies still trembles by a pixel now and then, and so does a remote with a pointer left on the sofa:
       the bar came over the movie each time. It has to move for real: 8 pixels without stopping for a second */
    var restX = 0, restY = 0, restAt = 0;
    function nudged(e) {
        var n = Date.now(), still = n - restAt > 1000;
        restAt = n;
        if (still) { restX = e.clientX; restY = e.clientY; return false; }
        if (Math.abs(e.clientX - restX) + Math.abs(e.clientY - restY) < 8) return false;
        restX = e.clientX; restY = e.clientY;
        return true;
    }
    function tMove(e) {
        if (!tOwn()) return;
        if (pins[e.pointerId]) { pins[e.pointerId].x = e.clientX; pins[e.pointerId].y = e.clientY; if (pinch) { pinch.d = pinDist(); return; } }
        if (!tp) {
            // the mouse moving over the picture: the bar shows (and stays while it moves)
            if (e.pointerType === "mouse" && Date.now() - mouseAt > 400 && nudged(e)) { mouseAt = Date.now(); drawVod(); show(); }
            /* (2.3) the mouse over a button of the bar: it lights up, as a computer's player does (the remote's light
               stayed where it was, on another button) */
            if (e.pointerType === "mouse" && vb && !pop && root.classList.contains("is-shown")) {
                var hb = within(e.target, ".pv__btn"), hi = hb ? vb.icons.indexOf(hb) : -1;
                var ht = hi < 0 && within(e.target, ".pv__tab"), ti = ht ? vb.tabs.indexOf(ht) : -1;
                if (hi >= 0 && (zone !== "icons" || iconIndex !== hi)) { zone = "icons"; iconIndex = hi; drawVod(); }
                else if (ti >= 0 && (zone !== "tabs" || tabIndex !== ti)) { zone = "tabs"; tabIndex = ti; drawVod(); }
                var tr = vb.trio.length ? vb.trio.indexOf(within(e.target, ".pv__tri")) : -1;
                if (tr >= 0 && (zone !== "trio" || trioIndex !== tr)) { zone = "trio"; trioIndex = tr; drawVod(); }
            }
            return;
        }
        if (e.pointerId !== tp.id) return;
        var dx = e.clientX - tp.x, dy = e.clientY - tp.y;
        if (tp.kind === "bar") { barTo(e.clientX); return; }
        var lim = TV.POINTER ? 48 : tp.mouse ? 8 : 20;
        if (Math.abs(dx) > lim || Math.abs(dy) > lim) { tp.moved = true; clearTimeout(tp.hold); }
        if (tp.kind === "pop" && tp.lb && tp.moved) tp.lb.scrollTop = tp.scroll - dy;
    }
    /* (2.3) a channel playing, the mouse moving (a computer, the web): its bar shows and stays while the mouse moves, as
       a film's does, and its buttons light up under it (only a click showed the bar) */
    function liveMove(e) {
        if (!open || mode !== "live" || e.pointerType !== "mouse" || e.buttons || pop || pauseOn || root.classList.contains("has-list")) return;
        if (Date.now() - mouseAt > 400 && nudged(e)) { mouseAt = Date.now(); if (!root.classList.contains("is-shown")) { drawLive(); tickClock(); } show(); }
        var lb = root.classList.contains("is-shown") && within(e.target, ".osd__liveicons .pv__btn");
        if (!lb) return;
        var li = Array.prototype.indexOf.call(lb.parentNode.children, lb);
        if (zone !== "icons" || iconIndex !== li) { zone = "icons"; iconIndex = li; drawLive(); }
    }
    function tCancel(e) { if (e && pins[e.pointerId]) { delete pins[e.pointerId]; if (pinch) pinchEnd(); }
        if (tp) clearTimeout(tp.hold); if (tp && tp.kind === "fast") endFast(); if (tp && tp.kind === "bar") commitSeek(); tp = null; }
    function tUp(e) {
        if (pins[e.pointerId]) { delete pins[e.pointerId]; if (pinch) { pinchEnd(); return; } }
        if (!tp || e.pointerId !== tp.id) return;
        var p = tp; tp = null;
        clearTimeout(p.hold);
        if (p.kind === "fast") { endFast(); return; }
        if (p.kind === "bar") { if (scrub && !scrub.pending) commitSeek(); return; }
        if (p.moved && p.kind === "pic" && !p.mouse) {
            var sx = e.clientX - p.x, sy = e.clientY - p.y, wd = global.innerWidth || 1920;
            /* (2.1) to the side: back or forward, more the longer the swipe (10 s for each ninth of the screen, up to
               2 min), as Nuvio and VLC (it left the movie, and a finger that slipped stopped it); down: the player
               closes, as YouTube's. Not from the screen's edges (the phone's own back gesture) */
            if (Math.abs(sx) > 60 && Math.abs(sx) > Math.abs(sy) * 1.2 && p.x > 24 && p.x < wd - 24) {
                var dir = sx < 0 ? -1 : 1, n = TV.clamp(Math.round(Math.abs(sx) / (wd / 9)), 1, 12);
                clearTimeout(tapPend);
                for (var i = 0; i < n; i++) seek(dir, false, 10);
                ripN = 0; ripple(dir, n * 10);
                return;
            }
            if (sy > 160 && sy > Math.abs(sx) * 1.5 && p.y < (global.innerHeight || 1080) * 0.6) finish();
            return;
        }
        if (p.moved || p.kind === "done") return;
        if (p.kind === "pop") { popTap(p.t); return; }
        if (p.kind === "btn") { btnTap(p.t); return; }
        picTap(p.x, p.mouse);
    }
    function picTap(x, mouse) {
        var now = Date.now(), side = sideOf(x);
        // a second tap on the same side soon after: 10 s, and 10 s more for each tap that follows
        var again = side !== 0 && side === lastTap.side && now - lastTap.at < (ripN ? 700 : 350);
        lastTap = { at: now, side: side };
        if (again) { clearTimeout(tapPend); seek(side); ripple(side); return; }
        ripN = 0;
        function single() {
            if (mouse) { TV.player.toggle(); drawVod(); show(TV.player.state() === "PAUSED" ? 0 : 3000); return; }
            if (root.classList.contains("is-shown")) hideBar(); else { drawVod(); show(); }
        }
        clearTimeout(tapPend);
        // on a side, wait to see whether a second tap comes; in the middle, at once
        if (side !== 0) tapPend = setTimeout(single, 300); else single();
    }
    function btnTap(t) {
        ptrAt = Date.now();
        var b = within(t, "[data-t]");
        if (b) {
            var k = b.getAttribute("data-t");
            if (k === "back") { seek(-1); return; }
            if (k === "fwd") { seek(1); return; }
            if (k === "pp") { TV.player.toggle(); drawVod(); show(TV.player.state() === "PAUSED" ? 0 : 3000); return; }
            if (k === "close") { finish(); return; }
        }
        if (within(t, ".osd__fold")) { foldTap(); return; }
        if (within(t, ".osd__skip")) { doSkip(); return; }
        if (within(t, ".osd__nextcard")) { goEpisode(vod.next); return; }
        var i = vb ? vb.icons.indexOf(within(t, ".pv__btn")) : -1;
        if (i >= 0 && vb.kinds[i] === "pip") { (sysCan() ? sysStart : pipStart)(); return; }
        if (i >= 0 && vb.kinds[i] === "more") { zone = "icons"; iconIndex = i; drawVod(); vodMenu(); return; }
        if (i >= 0 && (extraOf(vb.kinds[i]) || shortOf(vb.kinds[i]))) { zone = "icons"; iconIndex = i; drawVod(); extraRun(vb.kinds[i]); return; }
        if (i >= 0) { zone = "icons"; iconIndex = i; drawVod(); openPop(vb.kinds[i] || "subs"); return; }
        i = vb ? vb.trio.indexOf(within(t, ".pv__tri")) : -1;
        if (i >= 0) { zone = "trio"; trioIndex = i; trioRun(i); return; }
        i = vb ? vb.tabs.indexOf(within(t, ".pv__tab")) : -1;
        if (i >= 0) { zone = "tabs"; tabIndex = i; drawVod(); screen.ok(); }
    }
    function popTap(t) {
        ptrAt = Date.now();
        if (!pop) return;
        if (!within(t, ".osd__pop")) { popKey(K.RETURN); return; }                // outside the menu: closes it
        var arrows = popEl.querySelectorAll(".osd__sync span, .osd__line span"), a = within(t, ".osd__sync span, .osd__line span");
        if (a) { popKey(a === arrows[0] ? K.LEFT : K.RIGHT); return; }
        if (pop.kind === "sync" || pop.kind === "line") { if (within(t, "b")) popOk(); return; }
        var it = within(t, ".osd__popitem");
        if (!it) return;
        pop.index = +it.getAttribute("data-i");
        refreshPop();
        popOk();
    }

    /* (2.0) Live TV on a touch screen or with a mouse (js/touch.js asks here before walking the arrows): a tap answers
       where it is. A channel of the list plays (the one playing closes the list), a button of the bar does what it does,
       a line of a menu is chosen; the picture shows the bar, then the channel list. true: done here. */
    function liveTap(t) {
        if (!open || mode !== "live" || !t || !t.closest) return false;
        // (2.3) a question or a menu over the channel (Playing on your TV: Stop on This Phone): its buttons take the tap
        if (t.closest("#alert.is-open, .menu.is-open")) return false;
        // (2.3) Simple TV: a tap on the picture shows its big list; the list's own rows answer as a page's do
        if (simple()) { if (TV.topNav() !== screen) return false; TV.simple.showList(); return true; }
        ptrAt = Date.now();
        if (pauseOn) { hidePause(); show(); return true; }
        if (pop) {
            var it = t.closest(".osd__popitem");
            if (it) { pop.index = +it.getAttribute("data-i"); refreshPop(); popOk(); }
            else if (!t.closest(".osd__pop")) popKey(K.RETURN);
            return true;
        }
        if (root.classList.contains("has-list")) {
            if (!prog && t.closest(".osd__tocats")) { openCats(); return true; }
            if (t.closest(".osd__list > :first-child")) { if (!prog) openGuide(); return true; }   // the list's title line ("▶ TV Guide"): the guide over the picture
            if (cats && cats.over(t)) { inCats = true; vlist.setActive(false); cats.ok(); return true; }
            var row = t.closest(".crow");
            if (row) {
                for (var k in vlist.rows) if (vlist.rows[k] === row) {
                    vlist.focus(+k);
                    if (prog) { progOk(); break; }
                    if (inCats) cats.o.leave();
                    pickChan();
                    break;
                }
            } else if (!t.closest(".osd__list, .catcol")) closeList();
            return true;
        }
        if (root.classList.contains("is-shown") && t.closest(".osd__fold")) { foldTap(); return true; }
        var b = root.classList.contains("is-shown") && t.closest(".osd__liveicons .pv__btn");
        if (b) { zone = "icons"; iconIndex = Array.prototype.indexOf.call(b.parentNode.children, b); drawLive(); screen.ok(); return true; }
        if (root.classList.contains("is-shown")) openList(); else { drawLive(); tickClock(); show(); }
        return true;
    }

    var screen = {
        key: function (code) {
            autoRun = 0; keyIn = Date.now();
            if (pauseOn && TV.whois && TV.whois.key(code)) return;       // (2.6) js/whois.js: its people have the keys
            if (pauseOn) { hidePause(); if (TV.isBack(code) || code === K.DOWN || code === K.UP) { show(); return; } }
            if (pop) { popKey(code); return; }
            if (simple() && TV.simple.osdKey(code)) return;             // (2.3) Simple TV: its own few keys
            if (mode === "vod" && TV.opinions && TV.opinions.key(code, zone, root.classList.contains("is-shown"))) return;          // (3.0) beside the Next Episode card
            if (mode === "live") liveKey(code); else vodKey(code);
        },
        ok: function () {
            autoRun = 0;
            if (pauseOn && TV.whois && TV.whois.ok()) return;
            if (pauseOn) { hidePause(); show(); return; }
            if (pop) { popOk(); return; }
            if (simple()) { TV.simple.showList(); return; }             // (2.3) Simple TV: OK shows its channels
            if (mode === "live") {
                if (prog) { progOk(); return; }
                if (zone === "icons" && !root.classList.contains("has-list")) { var k = liveIcons()[iconIndex]; if (k === "golive") { zone = "live"; iconIndex = 0; tsCatchUp(); return; } if (k === "recall") { if (!tsAsk(K.PREV_CH)) { zone = "live"; iconIndex = 0; recall(); } return; } if (k === "ts") { if (tsh && tsh.paused) tsResume(); else tsPause(); drawLive(); return; } if (k === "pip") { (sysCan() ? sysStart : pipStart)(); return; } if (k === "more") { liveMenu(); return; } if (k === "startover") { startOver(); return; } if (k === "progs") { openProgs(); return; } if (extraRun(k)) return; if (k) openPop(k); return; }
                if (tsh && tsh.paused && !root.classList.contains("has-list")) { tsResume(); return; }
                if (root.classList.contains("has-list")) { if (inCats) { cats.ok(); show(0); } else pickChan(); return; }
                openList();
                return;
            }
            if (TV.opinions && TV.opinions.ok()) return;               // (3.0)
            if (zone === "next") { goEpisode(vod.next); return; }
            if (zone === "skip") { doSkip(); return; }                 // "Skip Intro" (IntroDB)
            if (zone === "icons") { if (vb && vb.kinds[iconIndex] === "pip") { (sysCan() ? sysStart : pipStart)(); return; } if (vb && vb.kinds[iconIndex] === "more") { vodMenu(); return; } if (vb && extraRun(vb.kinds[iconIndex])) return; openPop((vb && vb.kinds[iconIndex]) || "subs"); return; }
            if (zone === "trio") { trioRun(trioIndex); return; }
            if (zone === "tabs") {
                var t = vb.tabDefs[tabIndex];
                if (t && t.id === "said") { whatSaid(); zone = "track"; drawVod(); show(); }
                else if (t && t.id === "prev") goEpisode(vod.prev);
                else if (t && (t.id === "before" || (t.id === "next" && vod.near))) progStep(t.id === "next" ? 1 : -1);
                else if (t && t.id === "next") goEpisode(vod.next);
                else if (t && t.id === "restart") { TV.player.seekTo(0); zone = "track"; drawVod(); show(); }
                return;
            }
            if (scrub) { commitSeek(); return; }
            TV.player.toggle(); drawVod(); show(TV.player.state() === "PAUSED" ? 0 : 3000);
        },
        canHold: function () { return !simple() && !root.classList.contains("has-list") && !scrub && !pop && (zone === "track" || zone === "live"); },
        longOk: function () { if (mode === "live") liveMenu(); else vodMenu(); },
        // (3.8.14, #223) the remote's Menu key: Settings beside the picture. Not in the Simple TV profile, nor over the list of channels
        menuKey: function () { if (simple() || prog || pop || scrub || root.classList.contains("has-list")) return; TV.sound.select(); setMenu(); }
    };

    /* For the voice assistant (voice.js): each returns false when it does not apply, so the screen does its own thing */
    function voiceSeek(to) {
        var d = TV.player.duration();
        if (!open || mode !== "vod" || !d || scrub) return false;
        TV.player.seekTo(TV.clamp(to, 0, Math.max(0, d - 2)));
        drawVod(); show();
        return true;
    }
    var voice = {
        mode: function () { return open ? mode : ""; },
        play: function (want) {
            if (!open) return false;
            var st = TV.player.state();
            if ((want && st === "PAUSED") || (!want && st === "PLAYING")) TV.player.toggle();
            if (mode === "vod") { drawVod(); show(TV.player.state() === "PAUSED" ? 0 : 3000); }
            return true;
        },
        seekBy: function (sec) { return voiceSeek(TV.player.position() + sec); },
        seekTo: function (sec) { return voiceSeek(sec); },
        step: function (d) {
            if (!open) return false;
            if (mode === "vod") { if (vod && vod.near) return progStep(d); var ep = d > 0 ? vod && vod.next : vod && vod.prev; if (!ep) return false; goEpisode(ep); return true; }
            zap(d); return true;
        }
    };

    TV.osd = {
        // js/launcherlink.js: when the sleep timer ends (0: off); follow: the one chosen in APL Launcher, without a word
        sleep: { at: function () { return sleepAt > Date.now() ? sleepAt : 0; }, follow: sleepUntil },
        barList: barList, ptrHold: ptrHold,
        // (3.9.5) js/touch.js: the picture alone full screen, nothing over it to point at
        bare: function () { return open && !pip && !!root && TV.topNav() === screen && !pop && !scrub && !root.classList.contains("is-shown") && !root.classList.contains("has-list") && !errBox.classList.contains("is-on"); },
        byTurn: function (on) { if (on !== undefined) turning = on; return open && !pip && byTurn; },
        // (3.9.4) js/live.js: the words of a channel's own subtitles, once chosen in the menu
        liveSub: function (s) { if (open && !pip && mode === "live" && subsOn) showSub(s); },
        netHint: netHint, live: live, tsAuto: tsAuto, tsAutoCan: tsAutoCan, vod: vodPlay, isOpen: function () { return open && !pip; }, tap: liveTap, leave: function () { if (open) finish(); }, screenNav: screen, buffering: buffering, error: error, codecHint: codecHint, number: number,
        close: function () { if (open) finish(); }, current: function () { return ch; }, voice: voice,
        zapTo: function (c) { if (open && mode === "live") zapTo(c); },         // (2.3) js/simpletv.js: a channel of its list
        // (2.3) js/mediasession.js: what plays, for the system's media controls (in the corner too)
        info: function () {
            if (!open) return null;
            // (2.5) kind: what the system's buttons suit (movie, episode, channel); seek: whether the place can be moved in
            // (a movie, an episode, a recording, a channel that is behind live); dur, pos in seconds (a kept channel: its window)
            if (mode === "live" && ch) {
                var n = TV.epg.now(ch), p = n && n.cur, w = tsWindow();
                return { live: true, kind: "channel", id: ch.id, title: p ? p[2] : ch.name, sub: ch.name, art: ch.logo || "", next: ctx.length > 1, prev: ctx.length > 1,
                         seek: !!w, behind: !!w && w.behind, dur: w ? w.dur : 0, pos: w ? w.pos : 0, rate: 1, canBack: !!tsh && !tsh.hold };
            }
            if (mode === "vod" && vod) {
                var it = vod.item || {}, d = TV.player.duration();
                return { live: false, kind: vod.ep ? "episode" : "movie", id: String(it.id) + (vod.sub || ""), title: vod.title || it.title || it.name || "", sub: vod.sub || "", art: it.poster || it.backdrop || it.logo || "", next: !!vod.next, prev: !!vod.prev,
                         seek: d > 0 && isFinite(d), behind: false, dur: d > 0 && isFinite(d) ? d : 0, pos: TV.player.position(), rate: TV.player.speed ? TV.player.speed() : 1, canBack: true };
            }
            return null;
        },
        /* (2.5) js/mediasession.js: the system's seek bar and its 10 s buttons. A movie, an episode, a recording: its own
           length. A channel: only what a kept copy holds (tsh), and only while behind live; sec relative, or absolute
           (abs) as a place in that window */
        seekMedia: function (sec, abs) {
            if (!open) return false;
            if (mode === "vod") return voiceSeek(abs ? sec : TV.player.position() + sec);
            var w = tsWindow();
            if (mode !== "live" || !tsh || tsh.busy || tsh.hold) return false;
            var at = tsTarget !== null ? tsTarget : tsNow(), to = abs ? w.from + sec * 1000 : at + sec * 1000, d = to - at;
            if (!d) return true;
            tsJump(d < 0 ? -1 : 1, Math.abs(d));
            return true;
        },
        // (2.0) picture in picture: playing() is true in the corner too (isOpen() is the full screen player only)
        playing: function () { return open; }, pipYield: pipYield,
        // (3.0) js/player.js: what a menu lists has changed while it is open
        popChanged: function (kind) { if (pop && pop.kind === kind) refreshPop(); },
        // (2.0) js/party.js: the movie or episode playing ({ item, ep }), in the corner too
        vodNow: function () { return open && mode === "vod" && vod ? { item: vod.item, ep: vod.ep || null } : null; },
        // (2.3) a button of another file in the bar and the menu (js/remote.js, js/cast.js); iconsChanged(): drawn again
        // when one comes or goes (a Chromecast found, AirPlay there)
        addButton: function (b) { if (b && b.id && !extraOf(b.id)) extras.push(b); },
        iconsChanged: function () {
            if (!open || pip) return;
            if (mode === "live") { if (root.classList.contains("is-shown")) drawLive(); }
            else if (vod) iconsAgain();
        },
        mode: function () { return open ? mode : ""; },
        // (2.5) js/lobby.js: IMAX as the version's name says, then what really plays (4K, Dolby Vision, Dolby Atmos)
        badges: function () { return open && mode === "vod" && vod ? badgesOf().concat(TV.quality.marksOf(qctx()).filter(function (x) { return x.p <= 3; }).map(function (x) { return x.t; })) : []; },
        // (2.5) js/stadium.js: how long behind live this channel plays (a pause, a step back in it), in ms
        tsAgain: tsAgain,
        lateBy: function () { return open && mode === "live" && tsBehind() ? Math.max(0, Date.now() - tsNow() - (tsh.lag || 0)) : 0; },
        sysPip: sysPip, sysCan: sysCan,                          // (3.4, #224) Android's small window
        ownSound: ownSound,
        pip: { on: function () { return pip; }, full: pipFull, end: pipEnd, title: pipTitle, place: pipPlace,
               // (2.2) APL Launcher's Home (js/app.js homeKey): into the corner when it can; false when it can't
               start: function () { pipStart(); return pip; } }
    };
    /* (2.5) js/phonesubs.js: the subtitles there are here, for a phone to show its own. own: the video's (the player gives
       their lines one by one, onLine), but not the ones LG draws itself; file: those APL TV's helper reads; found:
       OpenSubtitles' (find asks for them). silent: a track of the video read without being shown here (-1: no more) */
    var lineFn = null;
    TV.osd.text = {
        own: function () { return TV.player.tracks().filter(function (t) { return t.type === "TEXT" && !t.tv; }).map(function (t, i) { var l = trackLabel(t, i); return { index: t.index, label: l.label, sub: l.sub, lang: norm(t.lang) }; }); },
        shownOwn: function () { return subsOn ? TV.player.currentTrack("TEXT") : -1; },
        silent: function (i) {
            if (i < 0) { silentOn = -1; if (!subsOn) TV.player.subtitlesOff(true); return; }
            if (subsOn || (silentOn === i && TV.player.currentTrack("TEXT") === i)) return;
            silentOn = i; TV.player.subtitlesOff(false); TV.player.selectTrack("TEXT", i);
        },
        onLine: function (f) { lineFn = f; },
        file: function () { return fileSubs().map(function (t, i) { var l = trackLabel(t, i); return { num: t.num, label: l.label, sub: l.sub, lang: norm(t.lang) }; }); },
        fileRead: function (num) {
            var c = TV.player.current(), m = c && OWN_RE.exec(String(c.url || ""));
            if (!m) return Promise.reject(new Error("no file"));
            return TV.http(m[1] + "/subs?n=" + num, { timeout: 6000 }).then(function (r) { var j = JSON.parse(r.text || "{}"); return { cues: fileCues(j.cues || []), done: !!(j.done || j.bad || j.none) }; });
        },
        found: function () { return os; }, find: function () { if (os.state === "idle") findOS(); },
        read: function (o) { return TV.fetchText(o.url, { timeout: 20000 }).then(function (txt) { var c = parseSubs(txt), k = o.exact || !c.length ? 1 : speedOf(o, c); if (k !== 1) c.forEach(function (x) { x.s = Math.round(x.s * k); x.e = Math.round(x.e * k); }); return c; }); },
        // what is drawn here by APL TV, as js/phonesubs.js names it, and its delay
        drawn: function () { return ext ? (ext.file !== undefined ? "file:" + ext.file : "os:" + ext.id) : ""; }, delay: function () { return delayMs; }, clean: function (t) { return said1(cleanSub(t)); }
    };
    var silentOn = -1;
    /* (2.6) for js/findline.js (Find the Scene) and js/showtime.js: the movie or episode that plays, its lines, its place.
       jump: as the timeline does (the spinner while the player seeks). find: OpenSubtitles' list asked, told in ready() */
    TV.osd.film = {
        now: function () { return open && mode === "vod" ? vod : null; },
        lines: function () { return ext && ext.cues.length ? { id: ext.id, name: ext.name, cues: ext.cues, part: ext.file !== undefined } : null; },
        move: moveExt, delay: function () { return delayMs; }, chapters: function () { return vod ? chaptersNow() : []; }, engine: fileSubs,
        find: function () { if (os.state === "idle" || os.state === "error") findOS(); }, found: function () { return os; }, speed: speedOf,
        wants: subWants, norm: norm, langName: langName, isForced: isForced,
        error: function () { return !!errBox && errBox.classList.contains("is-on"); }, quiet: function () { hidePause(); closePop(true); hideBar(); },
        jump: function (to) {
            var d = TV.player.duration();
            if (!open || mode !== "vod" || !d || (scrub && scrub.pending)) return false;
            hidePause(); closePop(true); zone = "track";
            scrub = { target: TV.clamp(to, 0, Math.max(0, d - 2)) };
            commitSeek();
            return true;
        }
    };
    TV.subtitles = { range: rangeBytes, options: SUB, apply: applySubStyle, sample: sampleSub, hash: osSum, speed: speedFactor, parse: parseSubs };
    // (2.1, #92) Swedish, Danish, Norwegian, Finnish, Greek, Romanian, Hungarian, Czech, Hebrew and Ukrainian too; then Icelandic,
    // Estonian, Latvian, Lithuanian, Bulgarian, Slovak, Slovenian and Albanian (Settings > Playback: sound and subtitles)
    TV.langs = { norm: norm, name: function (c) { return LANG_NAMES[c] || c; }, list: ["fr", "en", "es", "de", "it", "pt", "ar", "tr", "nl", "ru", "ja", "ko", "zh", "hi", "pl", "hr", "bs", "sr",
                                                                         "sv", "da", "no", "fi", "is", "el", "ro", "hu", "cs", "sk", "sl", "bg", "sq", "et", "lv", "lt", "he", "uk"] };
    // (2.0.1) development: why the page isn't hidden over the video (js/dev.local.js builds)
    if (TV.DEV) TV.osd.stillWhy = function () {
        return { ok: stillOk(), for: stillFor, still: TV.STILL, android: TV.ANDROID, small: TV.SMALL, touchy: TOUCHY, bridge: !!(A && A.still), open: open, pip: pip,
                 shown: root.classList.contains("is-shown"), busy: busy(), zone: zone, subsOn: subsOn, ext: !!ext, subsText: subsBox ? subsBox.textContent.slice(0, 40) : "",
                 boxes: [stateBox, errBox, nextEl, skipEl, pauseEl, btEl].map(function (e) { return e ? e.className : ""; }).join(" | "), state: TV.player.state() };
    };
    /* (2.6) js/learn.js: the subtitles' lines and the picture's time. quiet(true): the player's bar and its own subtitles
       step aside; back(): they are here again */
    var linesTrack = -1;
    TV.osd.lines = {
        video: function () { return open && !pip && mode === "vod" ? vod : null; }, root: function () { return root; }, now: nowMs, delay: function () { return delayMs; }, norm: norm, forced: isForced, speed: speedOf,
        os: function () { if (os.state === "idle") findOS(); return os; }, fileSubs: fileSubs, fileCues: fileCues,
        fileUrl: function (t) { var c = TV.player.current(), m = c && OWN_RE.exec(String(c.url || "")); return m ? m[1] + "/subs?n=" + t.num : ""; },
        quiet: function (y) {
            if (y) { linesTrack = subsOn ? TV.player.currentTrack("TEXT") : -1; TV.player.subtitlesOff(true); closePop(true); hideBar(); }
            else if (subsOn && linesTrack >= 0) { TV.player.subtitlesOff(false); TV.player.selectTrack("TEXT", linesTrack); }
            else TV.player.subtitlesOff(true);
        },
        back: function () { putSub(""); putSub2(""); drawVod(); show(); }
    };
    if (TV.DEV) TV.osd.testSubs = function (cues) { if (mode !== "vod" || !vod) return "no video"; useCues({ id: "test", name: "Test", exact: true }, cues); return { subsOn: subsOn, ext: !!ext, dual: dualOn() }; };
})(window);
