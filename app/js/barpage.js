/* (3.8.4, #223, asked by paulosantosnovosistema-blip) Settings > Playback > Player Buttons > Arrange the Buttons: the player's
   bar as it shows, each button dragged to its place with a finger or a mouse. With a remote: OK takes one, the arrows move it,
   OK puts it down. In the second tray it is hidden. The phone's page (Settings > Edit on Your Phone) does the same.
   osdButtons is js/osd.js's: { live | vod: { order: [ids], off: { id: 1 }, on: { shortcut: 1 } } } */
(function (global) {
    "use strict";
    var TV = global.TV, el = TV.el, esc = TV.esc, T = TV.t, MODES = ["live", "vod"];

    // l: [{ id, on }] in the order wanted; the buttons this screen doesn't know keep what was said of them
    function put(m, l) {
        var now = TV.osd.barList(m), by = {}, all = JSON.parse(JSON.stringify(TV.pref("osdButtons") || {})), c = all[m] || {}, order = [], seen = {};
        now.forEach(function (b) { by[b.id] = b; });
        l = l.filter(function (x) { var ok = x && by[x.id] && !seen[x.id]; if (ok) seen[x.id] = 1; return ok; });
        now.forEach(function (b) { if (!seen[b.id]) l.push({ id: b.id, on: b.on }); });
        if (JSON.stringify(l.map(function (x) { return [x.id, !!x.on]; })) === JSON.stringify(now.map(function (b) { return [b.id, !!b.on]; }))) return false;
        c.off = c.off || {}; c.on = c.on || {};
        l.forEach(function (x) {
            var b = by[x.id], on = b.lock || !!x.on;
            order.push(x.id);
            if (b.short) { if (on) c.on[x.id] = 1; else delete c.on[x.id]; } else if (on) delete c.off[x.id]; else c.off[x.id] = 1;
        });
        c.order = order; all[m] = c;
        TV.setPref("osdButtons", all);
        return true;
    }

    /* kit: { root(), customTop(), setNav(nav), pop() } of js/settings.js */
    TV.barPage = function (kit) {
        var mode = "live", held = null, before = null, nav, page, trays, name, lists, tiles, byHand = TV.TOUCH || TV.DESKTOP || TV.WEB;
        function read() { var l = TV.osd.barList(mode); lists = [l.filter(function (b) { return b.on; }), l.filter(function (b) { return !b.on; })]; }
        function save() { put(mode, lists[0].map(function (b) { return { id: b.id, on: true }; }).concat(lists[1].map(function (b) { return { id: b.id, on: false }; }))); }
        function where(id) { for (var i = 0; i < 2; i++) for (var j = 0; j < lists[i].length; j++) if (lists[i][j].id === id) return [i, j]; return null; }
        function move(id, tray, at) {
            var w = where(id), b = lists[w[0]][w[1]];
            if (tray && b.lock) return false;
            lists[w[0]].splice(w[1], 1);
            lists[tray].splice(at, 0, b);
            return true;
        }
        function tile(b) {
            var t = el("div", "pv__btn" + (b.id === "recall" ? " pv__btn--text" : ""), TV.icon(b.icon, 30) + (b.id === "recall" ? "<span>" + esc(b.label) + "</span>" : ""));
            t.setAttribute("aria-label", b.label); t._b = b;
            if (held === b.id) t.classList.add("is-held");
            return t;
        }
        // keep: the id of the button to be on, or the place of a tile
        function paint(keep) {
            var i, at = typeof keep === "number" ? keep : 0;
            tiles = [].slice.call(page.querySelectorAll(".bared__modes .chip"));
            tiles.forEach(function (c, n) { c.classList.toggle("is-current", MODES[n] === mode); });
            page.classList.toggle("is-vod", mode === "vod");
            page.querySelector(".bared__txt b").textContent = mode === "live" ? T("Live TV") : T("Movies and Series");
            for (i = 0; i < 2; i++) {
                trays[i].innerHTML = "";
                lists[i].forEach(function (b) { var t = tile(b); trays[i].appendChild(t); tiles.push(t); if (b.id === keep) at = tiles.length - 1; });
            }
            page.classList.toggle("is-taken", !!held);
            tiles = tiles.concat([].slice.call(page.querySelectorAll(".bared__foot .btn")));
            nav.setTiles(tiles, at);
            if (TV.shell.focusOn() !== "view") nav.blur();
        }
        function say(b) { name.textContent = b ? b.label : ""; }
        function drop(back) {
            var id = held;
            held = null;
            if (back) lists = before; else save();
            before = null;
            paint(id);
            TV.sound.select();
        }
        function modeTo(m) { mode = m; held = null; read(); }
        function select(i, t) {
            if (t._b) { held = t._b.id; before = [lists[0].slice(), lists[1].slice()]; t.classList.add("is-held"); page.classList.add("is-taken"); return; }
            if (t._mode) { modeTo(t._mode); paint(i); return; }
            if (t._usual) { var all = JSON.parse(JSON.stringify(TV.pref("osdButtons") || {})); delete all[mode]; TV.setPref("osdButtons", all.live || all.vod ? all : null); read(); paint(i); return; }
            kit.pop();
        }
        // the tile that way; to the side at the end of a line: the one after it, on the next line (the trays are never mirrored)
        function next(d) {
            var n = nav.neighbour(d), a = nav.current(), b = nav.tiles[n], ra, rb, i;
            if (d === "up" || d === "down" || !a) return n;
            if (b) { ra = a.getBoundingClientRect(); rb = b.getBoundingClientRect(); if (rb.top < ra.bottom && rb.bottom > ra.top) return n; }
            i = nav.index + ((d === "right") !== !!(TV.mirrored && TV.mirrored()) ? 1 : -1);
            return a._b && nav.tiles[i] && nav.tiles[i].parentNode === a.parentNode ? i : -1;
        }
        function key(code) {
            var K = TV.KEY, d = code === K.LEFT ? "left" : code === K.RIGHT ? "right" : code === K.UP ? "up" : code === K.DOWN ? "down" : "", n, t, w;
            if (!d) return undefined;
            if (!held) {
                if (d === "up" && nav.neighbour("up") === -1) return undefined;          // to the tabs, as on every page
                n = next(d);
                if (n < 0) TV.sound.edge(); else { nav.focus(n); TV.sound.tick(); }
                return true;
            }
            n = next(d); t = nav.tiles[n]; w = where(held);
            if (t && t._b) n = where(t._b.id);
            // no button that way: under the last row, the hidden ones; above the first of these, back in the bar
            else if (d === "down" && !w[0]) n = [1, lists[1].length];
            else if (d === "up" && w[0]) n = [0, lists[0].length];
            else n = null;
            if (!n || !move(held, n[0], n[1])) { TV.sound.edge(); return true; }
            paint(held);
            TV.sound.tick();
            return true;
        }

        /* ---------- a finger or a mouse: the button follows it, its place opens in the tray under it ---------- */
        var g = null;
        function down(e) {
            var t = e.target.closest ? e.target.closest(".bared__tray .pv__btn") : null;
            if (!t || e.button || g) return;
            e.stopPropagation();
            if (held) drop();
            g = { id: t._b.id, t: t, x: e.clientX, y: e.clientY, p: e.pointerId };
        }
        function slide(e) {
            if (!g || e.pointerId !== g.p) return;
            e.stopPropagation();
            var r = g.t.getBoundingClientRect(), pr = page.getBoundingClientRect(), k = page.offsetWidth / (pr.width || 1), i, j, l, b, put = null;
            if (!g.fly) {
                if (Math.abs(e.clientX - g.x) + Math.abs(e.clientY - g.y) < 8) return;
                g.fly = g.t.cloneNode(true); g.fly.classList.remove("is-focused"); g.fly.classList.add("bared__fly");
                g.dx = g.x - r.left; g.dy = g.y - r.top;
                page.appendChild(g.fly); page.classList.add("is-taken");
                say(g.t._b);
            }
            g.fly.style.left = (e.clientX - pr.left - g.dx) * k + "px"; g.fly.style.top = (e.clientY - pr.top - g.dy) * k + "px";
            for (i = 0; i < 2 && !put; i++) {
                b = trays[i].parentNode.getBoundingClientRect();
                if (e.clientY < b.top - 20 || e.clientY > b.bottom + 20) continue;
                l = [].slice.call(trays[i].children).filter(function (x) { return x._b.id !== g.id; });
                for (j = 0; j < l.length; j++) { r = l[j].getBoundingClientRect(); if (e.clientY < r.top - 6 || e.clientY <= r.bottom + 6 && e.clientX < r.left + r.width / 2) break; }
                put = [i, j];
            }
            l = where(g.id);
            if (!put || put[0] === l[0] && put[1] === l[1] || !move(g.id, put[0], put[1])) return;
            paint(g.id);
            g.t = [].concat([].slice.call(trays[0].children), [].slice.call(trays[1].children)).filter(function (x) { return x._b.id === g.id; })[0];
            g.t.classList.add("is-gap");
        }
        function up(e) {
            var x = g, w;
            if (!x || e.pointerId !== x.p) return;
            e.stopPropagation();
            g = null;
            if (x.fly) page.removeChild(x.fly);
            else if (e.type === "pointerup") { w = where(x.id); if (move(x.id, w[0] ? 0 : 1, w[0] ? lists[0].length : 0)) TV.sound.tick(); else TV.sound.edge(); }
            save(); paint(x.id); say(lists[where(x.id)[0]][where(x.id)[1]]);
        }

        function draw() {
            var chips, foot, usual, done;
            kit.customTop();
            page = el("div", "bared");
            page.innerHTML = "<div class='bared__modes'></div><p class='bared__hint'>" + esc(byHand ? T("Drag a button to its place. A tap hides it, or brings it back.") : T("OK takes a button, the arrows move it, OK puts it down. Under Hidden, it leaves the player.")) + "</p>" +
                "<div class='bared__bar'><div class='bared__txt'><b></b><i></i><i></i></div><div class='pv__icons is-rows bared__tray' data-own-touch='1'></div></div>" +
                "<div class='bared__name'></div><div class='bared__off'><small>" + esc(T("Hidden")) + "</small><div class='pv__icons is-rows bared__tray' data-own-touch='1'></div></div><div class='bared__foot'></div>";
            chips = page.firstChild; foot = page.lastChild; name = page.querySelector(".bared__name");
            trays = [].slice.call(page.querySelectorAll(".bared__tray"));
            MODES.forEach(function (m) { var c = el("div", "chip", esc(m === "live" ? T("Live TV") : T("Movies and Series"))); c._mode = m; chips.appendChild(c); });
            done = el("div", "btn", esc(T("Done"))); usual = el("div", "btn", esc(T("Back to the Usual Buttons"))); usual._usual = true;
            foot.appendChild(done); foot.appendChild(usual);
            kit.root().appendChild(page);
            nav = new TV.Nav({ onSelect: select, onFocus: function (i, t) { say(t._b); } });
            kit.setNav(nav);
            read(); paint(2);
            page.addEventListener("pointerdown", down);
            page.addEventListener("pointermove", slide);
            page.addEventListener("pointerup", up);
            page.addEventListener("pointercancel", up);
        }
        return { title: T("Arrange the Buttons"), icon: "grid", custom: draw, rows: [], key: key,
            ok: function () { if (!held) return false; drop(); return true; }, back: function () { if (!held) return false; drop(true); return true; } };
    };

    /* the phone's page: what it shows (js/data.js editData), and what it sends back */
    TV.barPage.data = function () {
        var out = {};
        MODES.forEach(function (m) { out[m] = TV.osd.barList(m).map(function (b) { return { id: b.id, n: b.label, i: TV.icon(b.icon, 26), on: !!b.on, lock: b.lock ? 1 : 0 }; }); });
        return out;
    };
    TV.barPage.take = function (d) { MODES.forEach(function (m) { if (d && Array.isArray(d[m])) put(m, d[m].map(function (x) { return x && { id: String(x.id), on: !!x.on }; })); }); };
})(window);
