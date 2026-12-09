/* ============================================================
   multiview.js: up to 4 channels at once (TiviMate's Multiview).
   One tile is played by the main player (its reconnections, its sound on
   Samsung); the others are extra players: AVPlayStore on recent Samsung
   screens, more ExoPlayers on Android (Tiles.java), a <video> on LG and
   computers (hls.js / mpegts.js there). Whether a screen can decode several
   streams at once depends on its chip: a tile that cannot play says so.
   Arrows: choose a tile. OK: empty tile -> pick a channel; full tile ->
   its sound (the tile stays where it is). OK held: full screen, change,
   remove, the sound that follows the selection, save this multiview.
   Back: full screen on the channel you hear.
   (2.0) Saved multiviews ("Sport x4"): kept in the settings (each profile
   its own, synced with the account), opened again from a channel's menu.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, el = TV.el, esc = TV.esc, T = TV.t, D = TV.data, K = TV.KEY, B = global.APLAndroid;
    var root, slots = [null, null, null, null], players = [null, null, null, null], tiles = [], focus = 0, open = false, layout = 2;
    var main = 0;          // the tile the main player shows
    var audio = 0;         // the tile you hear
    var saved = -1;        // the saved multiview on screen (its place in the list), -1: none
    var picker = null, followTimer = null, hintUntil = 0, hintTimer = null;

    // the page's size: 1920 x 1080 on a TV, the whole window on a computer of another shape (TV.player.FULL)
    function rects() {
        var F = TV.player.FULL || [0, 0, 1920, 1080], W = F[2], H = F[3], w = Math.round(W / 2), h = Math.round(H / 2);
        if (layout === 2) return [[0, Math.round(H / 4), w, h], [w, Math.round(H / 4), W - w, h]];
        return [[0, 0, w, h], [w, 0, W - w, h], [0, h, w, H - h], [w, h, W - w, H - h]];
    }
    function nameOf(s) { return s.label || (s.ch.num + "  " + s.ch.name); }
    function firstFull(not) { for (var i = 0; i < 4; i++) if (slots[i] && i !== not) return i; return -1; }

    /* ---------- extra players ---------- */
    function Extra(i) { this.i = i; this.kind = ""; this.p = null; this.v = null; this.obj = null; this.h = null; }
    Extra.prototype.play = function (url, r, onErr) {
        this.stop();
        var store = global.webapis && global.webapis.avplaystore;
        var self = this;
        if (store && store.getPlayer && !TV.PREVIEW) {
            try {
                this.obj = el("object"); this.obj.type = "application/avplayer";
                this.obj.style.cssText = "position:fixed;left:0;top:0;width:1920px;height:1080px";
                TV.$("mv").appendChild(this.obj);
                this.p = store.getPlayer();
                this.p.open(url);
                this.p.setListener({ onerror: function (e) { TV.log("multiview extra error " + e); onErr(String(e)); }, onbufferingstart: function () {}, onbufferingcomplete: function () {} });
                this.p.setDisplayRect(r[0], r[1], r[2], r[3]);
                this.p.prepareAsync(function () { try { self.p.play(); } catch (e) { onErr(e.message); } }, function (e) { TV.log("multiview extra prepare " + (e && e.name)); onErr(String(e && e.name || e)); });
                this.kind = "store";
                TV.log("multiview: tile " + this.i + " with AVPlayStore");
                return;
            } catch (e) { TV.log("avplaystore unavailable: " + e.message); this.stop(); }
        }
        // (2.0) Android: one more ExoPlayer under the page (an HTML <video> there reads no MPEG-TS)
        if (TV.ANDROID && B && B.mvPlay) {
            this.onErr = onErr;
            this.kind = "native";
            try { B.mvPlay(this.i, String(url), r[0], r[1], r[2], r[3]); } catch (e) { onErr(e.message); }
            TV.log("multiview: tile " + this.i + " with ExoPlayer");
            return;
        }
        var v = this.v = el("video", "pvideo");
        v.muted = true; v.autoplay = true;
        v.style.left = r[0] + "px"; v.style.top = r[1] + "px"; v.style.width = r[2] + "px"; v.style.height = r[3] + "px";
        TV.$("mv").appendChild(v);
        v.addEventListener("error", function () { onErr("video " + (v.error && v.error.code)); });
        // the same ways in as the main player: hls.js and mpegts.js on a computer, LG's adaptive options
        if (TV.player.attach) this.h = TV.player.attach(v, url, { live: true, small: true }, onErr);
        else v.src = url;
        var pr = v.play(); if (pr && pr.catch) pr.catch(function (e) { if (e && e.name !== "AbortError") onErr(e.message); });
        // (2.0) LG plays one video at a time: the new one pauses the other without an error (seen on a G5), and the
        // tile stayed black without a word. This tile says so and the channel already there goes on.
        if (TV.WEBOS) {
            var mainOn = TV.player.state() === "PLAYING";
            var lost = function () { if (self.v !== v) return; self.stop(); try { TV.player.resume(); } catch (e) {} onErr("one video at a time"); };
            v.addEventListener("playing", function first() {
                v.removeEventListener("playing", first);
                setTimeout(function () { if (mainOn && TV.player.state() === "PAUSED") lost(); }, 800);
                v.addEventListener("pause", function () { if (open) lost(); });           // the main player started after it
            });
        }
        this.kind = "video";
        TV.log("multiview: tile " + this.i + " with <video>");
    };
    // the window changed size (a computer): the same tile, elsewhere
    Extra.prototype.place = function (r) {
        if (this.v) { this.v.style.left = r[0] + "px"; this.v.style.top = r[1] + "px"; this.v.style.width = r[2] + "px"; this.v.style.height = r[3] + "px"; }
        else if (this.p) { try { this.p.setDisplayRect(r[0], r[1], r[2], r[3]); } catch (e) {} }
    };
    // whether this tile can give its sound without starting again (Samsung's extra players stay silent)
    Extra.prototype.canSound = function () { return this.kind === "video" || this.kind === "native"; };
    Extra.prototype.sound = function (on) {
        if (this.kind === "video" && this.v) this.v.muted = !on;
        else if (this.kind === "native") { try { B.mvVolume(this.i, !!on); } catch (e) {} }
    };
    Extra.prototype.stop = function () {
        if (this.p) { try { this.p.stop(); } catch (e) {} try { this.p.close(); } catch (e) {} this.p = null; }
        if (this.obj && this.obj.parentNode) this.obj.parentNode.removeChild(this.obj);
        if (this.kind === "native") { try { B.mvStop(this.i); } catch (e) {} }
        if (this.h) { TV.player.detach(this.h); this.h = null; }
        if (this.v) { try { this.v.pause(); this.v.removeAttribute("src"); while (this.v.firstChild) this.v.removeChild(this.v.firstChild); this.v.load(); } catch (e) {} if (this.v.parentNode) this.v.parentNode.removeChild(this.v); this.v = null; }
        this.obj = null; this.kind = ""; this.onErr = null;
    };

    /* ---------- tiles ---------- */
    function draw() {
        if (!root) return;
        root.innerHTML = "";
        tiles = [];
        var rs = rects();
        rs.forEach(function (r, i) {
            var s = slots[i];
            var t = el("div", "mvt" + (s && i === audio ? " is-audio" : ""));
            t.style.left = r[0] + "px"; t.style.top = r[1] + "px"; t.style.width = r[2] + "px"; t.style.height = r[3] + "px";
            t.setAttribute("data-i", String(i));
            if (!s) t.innerHTML = "<div class='mvt__empty'><div class='mvt__plus'>" + TV.icon("plus", 44) + "</div><span>" + esc(T("Add a channel")) + "</span></div>";
            else {
                t.innerHTML = "<div class='mvt__label'><span class='mvt__audio'>" + TV.icon("speaker", 22) + "</span><span>" + esc(nameOf(s)) + "</span></div>" +
                    (s.err ? "<div class='mvt__err'>" + esc(T("This screen cannot play one more channel at once.")) + "</div>" : "");
            }
            if (i === focus) t.classList.add("is-focused");
            root.appendChild(t);
            tiles.push(t);
        });
        screen.tiles = tiles; screen.index = focus;          // a tap or a held finger on a tile (js/touch.js byTile)
        // the keys' hint for a few seconds (it would cover the bottom tiles' names)
        if (Date.now() > hintUntil) return;
        var name = saved >= 0 && list()[saved] ? list()[saved].name : "";
        root.appendChild(el("div", "mvui__hint", (name ? "<b>" + esc(name) + "</b> · " : "") + esc(T("OK: sound or add · Hold OK: options · Back: full screen"))));
    }
    function start(i) {
        var s = slots[i], r = rects()[i];
        if (!s) return;
        s.err = false;
        if (i === main) {
            TV.player.play(D.streamUrl(s.ch), { live: true, rect: r, onError: function (e) { TV.log("multiview main: " + e); } });
            D.pushRecent(s.ch.id);
        } else {
            players[i] = players[i] || new Extra(i);
            players[i].play(D.streamUrl(s.ch), r, function (e) { TV.log("multiview tile " + i + ": " + e); if (slots[i] === s && !s.err) { s.err = true; draw(); } });
        }
    }
    // who you hear: the main player and the extra players that have a switch for it
    function applySound() {
        if (TV.player.canMute && TV.player.canMute()) TV.player.setMuted(audio !== main);
        for (var i = 0; i < 4; i++) if (players[i] && i !== main) players[i].sound(i === audio);
    }
    function restartAll() {
        for (var i = 0; i < 4; i++) if (players[i]) players[i].stop();
        TV.player.stop();
        var n = rects().length;
        if (!slots[main] || main >= n) main = Math.max(0, firstFull(-1));
        if (!slots[audio] || audio >= n) audio = main;
        if (audio !== main && !(TV.player.canMute && TV.player.canMute())) audio = main;
        slots.forEach(function (c, i) { if (c && i < n) start(i); });
        applySound();
    }
    /* The sound to tile k; the tile stays where it is. Where the players have a sound switch it moves at once;
       on Samsung (only the main player is heard) the main player takes that tile and the old one becomes a silent
       tile: those two start again, the others go on. */
    function giveSound(k) {
        var s = slots[k];
        if (!s || k === audio) return;
        var x = players[k], canMain = TV.player.canMute && TV.player.canMute();
        if (k === main || (canMain && x && x.canSound())) { audio = k; applySound(); draw(); TV.log("multiview: sound on tile " + k); return; }
        var old = main;
        if (x) x.stop();
        TV.player.stop();
        main = k; audio = k;
        start(k); start(old);
        applySound();
        draw();
        TV.log("multiview: sound on tile " + k + " (the main player moved there)");
    }
    function followSoon() {
        clearTimeout(followTimer);
        if (!TV.pref("mvFollow")) return;
        followTimer = setTimeout(function () { if (open && !picker && slots[focus]) giveSound(focus); }, 700);
    }
    function setLayout() {
        var n = slots.filter(Boolean).length, before = layout;
        layout = n > 2 || (slots[2] || slots[3]) ? 4 : 2;
        return before !== layout;
    }

    // channels, or { ch, label } (a match from Sports: its teams before the channel)
    function slotOf(x) { return !x ? null : x.ch ? { ch: x.ch, label: x.label || "", err: false } : { ch: x, label: "", err: false }; }
    function openMv(chans, o) {
        o = o || {};
        if (!root) root = TV.$("mvui");
        TV.osd.close();
        if (TV.PHONE && TV.videoTurn) TV.videoTurn(true);    // (2.0) sideways on a phone (js/core.js)
        slots = [null, null, null, null];
        (chans || []).slice(0, 4).forEach(function (c, i) { slots[i] = slotOf(c); });
        saved = o.saved >= 0 ? o.saved : -1;
        audio = o.audio >= 0 && slots[o.audio] ? o.audio : Math.max(0, firstFull(-1));
        main = audio;
        // one channel: the empty tile beside it, to add another
        focus = firstFull(audio) >= 0 ? audio : audio === 0 ? 1 : 0;
        layout = o.layout === 4 ? 4 : 2;
        setLayout();
        if (o.layout === 4) layout = 4;
        open = true;
        hintUntil = Date.now() + 6000;
        clearTimeout(hintTimer);
        hintTimer = setTimeout(function () { if (open) draw(); }, 6100);
        root.classList.add("is-on");
        document.body.classList.add("is-fullscreen");
        TV.pushNav(screen);
        draw();
        restartAll();
    }
    function closeMv(toFull, at) {
        open = false;
        clearTimeout(followTimer);
        if (!toFull && TV.PHONE && TV.videoTurn) TV.videoTurn(false);
        for (var i = 0; i < 4; i++) if (players[i]) players[i].stop();
        if (TV.player.setMuted) TV.player.setMuted(false);
        root.classList.remove("is-on");
        document.body.classList.remove("is-fullscreen");
        TV.popNav(screen);
        var keep = slots[at >= 0 ? at : audio] || slots[main];
        if (toFull && keep) { TV.player.stop(); TV.live.play(keep.ch); }
        else { TV.player.stop(); if (TV.shell) TV.shell.refreshView(); }
    }

    /* ---------- saved multiviews ---------- */
    function list() { var l = TV.pref("mvSaved"); return Array.isArray(l) ? l : []; }
    function store(l) { TV.setPref("mvSaved", l.slice(0, 12)); }
    function entryOf(s) { return s ? { id: s.ch.id, key: s.ch.key || "", name: s.ch.name, label: s.label || "" } : null; }
    // a channel saved on this screen or another one (ids change with the playlist: then its name in its language)
    function findCh(e) {
        if (!e) return null;
        var ch = D.channel(e.id);
        if (ch) return ch;
        if (!e.key && !e.name) return null;
        var all = D.channelsIn("all"), best = null;
        for (var i = 0; i < all.length; i++) {
            var c = all[i];
            if (e.key && c.key === e.key) { if (c.name === e.name) return c; best = best || c; }
            else if (!best && !e.key && c.name === e.name) best = c;
        }
        return best;
    }
    // "Sport x4" when the channels share a category, else their names
    function autoName() {
        var full = slots.filter(Boolean), cat = D.catalog(), cats = {}, c0 = full[0] && full[0].ch.cat;
        if (cat) cat.live.cats.forEach(function (c) { cats[c.id] = c.name; });
        if (full.length > 1 && c0 && cats[c0] && full.every(function (s) { return s.ch.cat === c0; }))
            return String(cats[c0]).replace(/^[A-Z]{2,3}\s*[|:\-]\s*/, "").trim() + " x" + full.length;
        var names = full.map(function (s) { return s.ch.name; });
        return names.slice(0, 2).join(" + ") + (names.length > 2 ? " +" + (names.length - 2) : "");
    }
    function snapshot(name) { return { name: name, n: layout, audio: audio, chans: slots.map(entryOf) }; }
    function saveNew() {
        TV.prompt({ title: T("Save This Multiview"), value: autoName(), placeholder: autoName(), onDone: function (v) {
            var name = String(v || "").trim() || autoName(), l = list().slice();
            l.unshift(snapshot(name));
            store(l);
            saved = 0;
            draw();
            TV.toast(T("“{name}” saved: open it from a channel's menu (hold OK)", { name: name }));
        } });
    }
    function update() {
        var l = list().slice(), cur = l[saved];
        if (!cur) return;
        l[saved] = snapshot(cur.name);
        store(l);
        TV.toast(T("“{name}” updated", { name: cur.name }));
    }
    function rename() {
        var l = list().slice(), cur = l[saved];
        if (!cur) return;
        TV.prompt({ title: T("Rename"), value: cur.name, placeholder: cur.name, onDone: function (v) {
            var name = String(v || "").trim();
            if (!name) return;
            l[saved] = Object.assign({}, cur, { name: name });
            store(l); draw();
        } });
    }
    function forget(i) {
        var l = list().slice(), cur = l[i];
        if (!cur) return;
        l.splice(i, 1);
        store(l);
        if (saved === i) saved = -1; else if (saved > i) saved--;
        if (open) draw();
        TV.toast(T("“{name}” deleted", { name: cur.name }));
    }
    function openSaved(i, before) {
        var cur = list()[i];
        if (!cur) return;
        var chans = (cur.chans || []).map(function (e) { var ch = findCh(e); return ch ? { ch: ch, label: e.label || "" } : null; });
        var found = chans.filter(Boolean).length, wanted = (cur.chans || []).filter(Boolean).length;
        if (!found) { TV.toast(T("None of these channels is in your lists now."), true); return; }
        if (before) before();
        openMv(chans, { saved: i, layout: cur.n, audio: cur.audio });     // the tiles where they were saved (an empty one stays empty)
        if (found < wanted) TV.toast(T("{n} of its channels are not in your lists now.", { n: wanted - found }));
    }
    /* A channel's menu (Live TV, the Guide, Home, the player): Watch in Multiview, and the saved ones */
    function items(ch, before) {
        var out = [{ label: T("Watch in Multiview"), icon: "grid", run: function () { if (before) before(); openMv([ch]); } }];
        var l = list();
        if (l.length) out.push({ label: T("Saved Multiviews"), icon: "grid", run: function () {
            TV.menu(T("Saved Multiviews"), l.map(function (s, i) {
                var n = (s.chans || []).filter(Boolean).length;
                return { label: s.name + "  ·  " + (n > 1 ? T("{n} channels", { n: n }) : T("1 channel")), icon: "grid", run: function () { openSaved(i, before); } };
            }).concat([{ label: T("Delete a Saved Multiview"), icon: "trash", danger: true, run: function () {
                TV.menu(T("Delete a Saved Multiview"), list().map(function (s, i) { return { label: s.name, icon: "trash", danger: true, run: function () { forget(i); } }; }));
            } }]));
        } });
        return out;
    }

    /* ---------- channel picker ---------- */
    function pick(i) {
        var seen = {}, items = [];
        slots.forEach(function (s, k) { if (s && k !== i) seen[s.ch.id] = 1; });      // not one already on screen
        D.favChannels().concat(D.recentChannels()).forEach(function (c) { if (!seen[c.id]) { seen[c.id] = 1; items.push(c); } });
        var cat = TV.pref("liveCat");
        if (cat && cat !== "fav" && cat !== "recent") D.channelsIn(cat).forEach(function (c) { if (!seen[c.id]) { seen[c.id] = 1; items.push(c); } });
        if (items.length < 10) D.channelsIn("all").slice(0, 300).forEach(function (c) { if (!seen[c.id]) { seen[c.id] = 1; items.push(c); } });
        var box = el("div", "osd__list");
        // pointer-events: a finger reaches its lines (on a phone they were under the tile behind, and a tap chose nothing)
        box.style.cssText = "opacity:1;transform:none;z-index:5;pointer-events:auto;left:" + (i % 2 ? 1160 : 40) + "px";
        box.appendChild(el("div", "osd__listhead", "<span>" + esc(T("Add a channel")) + "</span><small>" + items.length + "</small>"));
        var clip = el("div", "osd__listclip");
        box.appendChild(clip);
        root.appendChild(box);
        var vl = new TV.VList({ clip: clip, rowH: 100, viewH: 880, render: function (c) {
            var r = el("div", "crow"), logo = el("div", "crow__logo"); TV.logoBox(logo, c);
            r.appendChild(el("div", "crow__num", String(c.num))); r.appendChild(logo);
            var n = TV.epg.now(c);
            r.appendChild(el("div", "crow__txt", "<div class='crow__name'>" + esc(c.name) + "</div><div class='crow__prog'>" + (n && n.cur ? esc(n.cur[2]) : "&nbsp;") + "</div>"));
            return r;
        } });
        vl.set(items, 0); vl.setActive(true);
        picker = {
            key: function (code) {
                if (code === K.UP) vl.move(-1); else if (code === K.DOWN) vl.move(1);
                else if (TV.isBack(code) || code === K.LEFT || code === K.RIGHT) done(null);
            },
            ok: function () { done(vl.current()); }
        };
        function done(c) {
            TV.popNav(picker); picker = null;
            if (box.parentNode) box.parentNode.removeChild(box);
            if (!c) return;
            var was = slots[i];
            slots[i] = slotOf(c);
            if (!was && firstFull(i) < 0) { main = i; audio = i; }      // the only channel: the main player, heard
            if (setLayout()) { draw(); restartAll(); return; }
            if (players[i]) players[i].stop();
            if (i === main) TV.player.stop();
            draw(); start(i); applySound();
        }
        TV.pushNav(picker);
    }
    function remove(i) {
        if (players[i]) players[i].stop();
        slots[i] = null;
        if (i === main) { TV.player.stop(); main = Math.max(0, firstFull(-1)); audio = main; }
        else if (i === audio) audio = main;
        if (!slots.some(Boolean)) { closeMv(false); return; }
        setLayout(); draw(); restartAll();
    }

    var screen = {
        tiles: [], index: 0,
        focus: function (i) { if (i >= 0 && i < rects().length && i !== focus) { focus = i; draw(); } },
        key: function (code) {
            var n = rects().length, cols = 2;
            if (code === K.LEFT && focus % cols === 1) focus--;
            else if (code === K.RIGHT && focus % cols === 0 && focus + 1 < n) focus++;
            else if (code === K.UP && focus >= cols) focus -= cols;
            else if (code === K.DOWN && focus + cols < n) focus += cols;
            else if (code === K.DOWN && layout === 2) { layout = 4; draw(); restartAll(); focus = 2; }
            else if (TV.isBack(code)) { closeMv(true); return; }
            else { TV.sound.edge(); return; }
            TV.sound.tick();
            draw();
            followSoon();
        },
        ok: function () {
            clearTimeout(followTimer);
            if (!slots[focus]) { pick(focus); return; }
            giveSound(focus);
        },
        canHold: function () { return slots.some(Boolean); },
        longOk: function () {
            var s = slots[focus], i = focus, cur = saved >= 0 ? list()[saved] : null, menu = [];
            if (s) menu.push(
                { label: T("Full Screen"), icon: "tv", run: function () { closeMv(true, i); } },
                { label: T("Change Channel"), icon: "list", run: function () { pick(i); } },
                { label: T("Remove"), icon: "trash", danger: true, run: function () { remove(i); } });
            menu.push({ label: T("Sound Follows the Selection"), icon: "speaker", check: !!TV.pref("mvFollow"), run: function () {
                var on = !TV.pref("mvFollow");
                TV.setPref("mvFollow", on);
                TV.toast(on ? T("The sound follows the tile you choose") : T("OK gives the sound to a tile"));
                if (on && slots[focus]) giveSound(focus);
            } });
            if (cur) menu.push(
                { label: T("Update “{name}”", { name: cur.name }), icon: "check", run: update },
                { label: T("Rename “{name}”", { name: cur.name }), icon: "pencil", run: rename },
                { label: T("Delete “{name}”", { name: cur.name }), icon: "trash", danger: true, run: function () { forget(saved); } });
            else menu.push({ label: T("Save This Multiview"), icon: "plus", run: saveNew });
            TV.menu(s ? nameOf(s) : T("Multiview"), menu);
        }
    };

    // Android: an extra player that cannot go on (no decoder left, a dead stream)
    function tileError(i, why) {
        var p = players[i], s = slots[i];
        if (!open || !p || p.kind !== "native" || !s) return;
        TV.log("multiview tile " + i + ": " + why);
        if (!s.err) { s.err = true; draw(); }
    }
    function refit() {
        if (!open) return;
        var rs = rects();
        draw();
        if (slots[main] && rs[main]) TV.player.setRect(rs[main]);
        for (var i = 0; i < 4; i++) if (players[i] && rs[i] && i !== main) players[i].place(rs[i]);
    }
    global.addEventListener("resize", function () { setTimeout(refit, 50); });
    if (TV.turned) TV.turned(refit);

    TV.multiview = {
        open: openMv, isOpen: function () { return open; }, close: function () { if (open) closeMv(false); },
        items: items, openSaved: openSaved, saved: list, tileError: tileError
    };
})(window);
