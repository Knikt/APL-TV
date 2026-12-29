/* ============================================================
   node.js: the Node modules APL TV's helper (app/service/service.js)
   uses, for an Apple TV. The helper runs in Apple's JavaScriptCore,
   which has JavaScript and nothing around it; what touches the device
   is in Sources/APLNode.m (`native`), the rest is here.
   Only what the helper uses, with Node's own names, order of events and
   error codes: streams flow (no "readable" event), a client's
   connection serves one request.
   tvos/tests/node-check.js runs the same tests here and in Node.
   ============================================================ */
"use strict";
var global = globalThis;
global.global = global;
(function () {
    var N = native, mods = {};

    /* ---------- the loop: events from the device, timers ---------- */
    var on = {}, timers = {}, timerId = 0;
    function caught(e) {
        var P = mods.process;
        try { if (P && P.listenerCount("uncaughtException")) { P.emit("uncaughtException", e); return; } } catch (x) { e = x; }
        N.log("uncaught " + (e && e.stack ? e + "\n" + e.stack : e));
    }
    function safe(f) { return function () { try { return f.apply(this, arguments); } catch (e) { caught(e); } }; }
    N.onEvent(safe(function (kind, id, a, b, c) {
        if (kind === "timer") { var t = timers[id]; if (t) t.fire(); return; }
        var o = on[id];
        if (o && o[kind]) o[kind](a, b, c);
    }));
    function Timer(f, ms, args, again) { this.id = ++timerId; this.f = f; this.ms = Math.max(0, +ms || 0); this.args = args; this.again = again; timers[this.id] = this; N.timer(this.id, this.ms); }
    Timer.prototype.fire = function () {
        if (!this.again) delete timers[this.id];
        try { this.f.apply(null, this.args); } finally { if (this.again && timers[this.id]) N.timer(this.id, Math.max(1, this.ms)); }
    };
    Timer.prototype.ref = Timer.prototype.unref = function () { return this; };
    Timer.prototype.hasRef = function () { return true; };
    function rest(a, n) { return Array.prototype.slice.call(a, n); }
    global.setTimeout = function (f, ms) { return new Timer(f, Math.max(1, +ms || 0), rest(arguments, 2), false); };
    global.setInterval = function (f, ms) { return new Timer(f, Math.max(1, +ms || 0), rest(arguments, 2), true); };
    global.setImmediate = function (f) { return new Timer(f, 0, rest(arguments, 1), false); };
    global.clearTimeout = global.clearInterval = global.clearImmediate = function (t) { if (t && t.id) delete timers[t.id]; };
    // after what runs now, before the next event
    function soon(f) { var a = rest(arguments, 1); Promise.resolve().then(function () { try { f.apply(null, a); } catch (e) { caught(e); } }); }
    global.queueMicrotask = function (f) { soon(f); };

    /* ---------- errors, as Node writes them ---------- */
    var ERRNO = { 1: "EPERM", 2: "ENOENT", 5: "EIO", 9: "EBADF", 12: "ENOMEM", 13: "EACCES", 16: "EBUSY", 17: "EEXIST", 20: "ENOTDIR", 21: "EISDIR", 22: "EINVAL", 24: "EMFILE", 27: "EFBIG", 28: "ENOSPC", 30: "EROFS",
                  35: "EAGAIN", 48: "EADDRINUSE", 49: "EADDRNOTAVAIL", 50: "ENETDOWN", 51: "ENETUNREACH", 54: "ECONNRESET", 60: "ETIMEDOUT", 61: "ECONNREFUSED", 63: "ENAMETOOLONG", 65: "EHOSTUNREACH", 66: "ENOTEMPTY" };
    function coded(code, text) { var e = new Error(text || code); e.code = code; return e; }
    function sysErr(r, call, path) { var c = ERRNO[-r] || "E" + -r, e = coded(c, c + ": " + call + (path !== undefined ? " '" + path + "'" : "")); e.errno = r; e.syscall = call; if (path !== undefined) e.path = path; return e; }

    /* ---------- events ---------- */
    function EventEmitter() { this._ev = this._ev || {}; }
    var EP = EventEmitter.prototype;
    function evs(o) { return o._ev || (o._ev = {}); }
    EP.on = EP.addListener = function (n, f) { var e = evs(this); (e[n] || (e[n] = [])).push(f); if (this._onListen) this._onListen(n); return this; };
    EP.prependListener = function (n, f) { var e = evs(this); (e[n] || (e[n] = [])).unshift(f); return this; };
    EP.once = function (n, f) { function g() { this.removeListener(n, g); return f.apply(this, arguments); } g.listener = f; return this.on(n, g); };
    EP.removeListener = EP.off = function (n, f) {
        var l = evs(this)[n];
        if (l) for (var i = l.length - 1; i >= 0; i--) if (l[i] === f || l[i].listener === f) { l = evs(this)[n] = l.slice(0, i).concat(l.slice(i + 1)); break; }
        return this;
    };
    EP.removeAllListeners = function (n) { if (n === undefined) this._ev = {}; else delete evs(this)[n]; return this; };
    EP.listeners = function (n) { return (evs(this)[n] || []).map(function (f) { return f.listener || f; }); };
    EP.listenerCount = function (n) { return (evs(this)[n] || []).length; };
    EP.setMaxListeners = function () { return this; };
    EP.emit = function (n) {
        var l = evs(this)[n], a, i;
        if (!l || !l.length) { if (n === "error") throw arguments[1] instanceof Error ? arguments[1] : new Error("Unhandled error. (" + arguments[1] + ")"); return false; }
        a = rest(arguments, 1); l = l.slice();
        for (i = 0; i < l.length; i++) l[i].apply(this, a);
        return true;
    };
    EventEmitter.EventEmitter = EventEmitter;
    function inherits(C, P) { C.prototype = Object.create(P.prototype, { constructor: { value: C, writable: true, configurable: true } }); }
    mods.events = EventEmitter;

    /* ---------- Buffer ---------- */
    function encOf(e) {
        e = String(e || "utf8").toLowerCase();
        if (e === "utf8" || e === "utf-8") return "utf8";
        if (e === "latin1" || e === "binary") return "latin1";
        if (e === "ascii" || e === "hex" || e === "base64" || e === "base64url") return e;
        if (e === "utf16le" || e === "ucs2" || e === "ucs-2" || e === "utf-16le") return "utf16le";
        var x = new TypeError("Unknown encoding: " + e); x.code = "ERR_UNKNOWN_ENCODING"; throw x;
    }
    function toBytes(s, enc) {
        enc = encOf(enc);
        if (enc === "utf16le") { var u = new Uint8Array(s.length * 2); for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); u[i * 2] = c & 255; u[i * 2 + 1] = c >> 8; } return u.buffer; }
        return N.bytes(s, enc === "ascii" ? "latin1" : enc === "base64url" ? "base64" : enc);
    }
    class Buffer extends Uint8Array {
        toString(enc, s, e) {
            enc = encOf(enc); s = s === undefined ? 0 : Math.max(0, s | 0); e = e === undefined ? this.length : Math.min(this.length, e);
            if (!(e > s)) return "";
            if (enc === "utf8") return N.utf8(this, s, e);
            if (enc === "latin1") return N.latin1(this, s, e);
            if (enc === "hex") return N.hex(this, s, e);
            if (enc === "base64") return N.base64(this, s, e);
            if (enc === "base64url") return N.base64(this, s, e).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
            var o = "", i;
            if (enc === "ascii") { for (i = s; i < e; i++) o += String.fromCharCode(this[i] & 127); return o; }
            for (i = s; i + 1 < e; i += 2) o += String.fromCharCode(this[i] | this[i + 1] << 8);
            return o;
        }
        slice(a, b) { return this.subarray(a, b); }                 // the same memory, as Node's
        equals(o) { return this.length === o.length && N.compare(this, o) === 0; }
        compare(o, ts, te, s, e) { return N.compare(s === undefined && e === undefined ? this : this.subarray(s || 0, e === undefined ? this.length : e), ts === undefined && te === undefined ? o : o.subarray(ts || 0, te === undefined ? o.length : te)); }
        copy(to, at, s, e) {
            at = at || 0; s = s || 0; e = e === undefined ? this.length : Math.min(e, this.length);
            var n = Math.min(e - s, to.length - at);
            if (!(n > 0)) return 0;
            to.set(this.subarray(s, s + n), at);
            return n;
        }
        fill(v, s, e, enc) {
            if (typeof s === "string") { enc = s; s = undefined; }
            if (typeof v === "string") v = Buffer.from(v, enc);
            if (typeof v === "object" && v) {
                s = s || 0; e = e === undefined ? this.length : e;
                if (!v.length) return super.fill(0, s, e);
                for (var i = s, k = 0; i < e; i++, k++) this[i] = v[k % v.length];
                return this;
            }
            return super.fill(v & 255, s, e);
        }
        indexOf(v, from, enc) {
            if (typeof v === "number") return super.indexOf(v & 255, from || 0);
            return N.find(this, typeof v === "string" ? new Uint8Array(toBytes(v, enc)) : v, from || 0);
        }
        includes(v, from, enc) { return this.indexOf(v, from, enc) >= 0; }
        write(s, at, n, enc) {
            if (typeof at === "string") { enc = at; at = 0; n = undefined; } else if (typeof n === "string") { enc = n; n = undefined; }
            at = at || 0;
            var b = new Uint8Array(toBytes(s, enc)), k = Math.min(b.length, this.length - at, n === undefined ? Infinity : n);
            this.set(b.subarray(0, k), at);
            return k;
        }
        toJSON() { return { type: "Buffer", data: Array.from(this) }; }
    }
    (function () {
        var P = Buffer.prototype;
        function far(b, o, n) { if (!(o >= 0) || o + n > b.length) { var e = new RangeError("The value of \"offset\" is out of range. It must be >= 0 and <= " + (b.length - n) + ". Received " + o); e.code = "ERR_OUT_OF_RANGE"; throw e; } }
        function both(name, f) { P[name] = f; P[name.replace("UInt", "Uint")] = f; }
        both("readUInt8", function (o) { o = o || 0; far(this, o, 1); return this[o]; });
        P.readInt8 = function (o) { o = o || 0; far(this, o, 1); return this[o] << 24 >> 24; };
        both("readUInt16BE", function (o) { o = o || 0; far(this, o, 2); return this[o] << 8 | this[o + 1]; });
        both("readUInt16LE", function (o) { o = o || 0; far(this, o, 2); return this[o] | this[o + 1] << 8; });
        P.readInt16BE = function (o) { o = o || 0; far(this, o, 2); return (this[o] << 24 | this[o + 1] << 16) >> 16; };
        P.readInt16LE = function (o) { o = o || 0; far(this, o, 2); return (this[o + 1] << 24 | this[o] << 16) >> 16; };
        both("readUInt32BE", function (o) { o = o || 0; far(this, o, 4); return (this[o] << 24 | this[o + 1] << 16 | this[o + 2] << 8 | this[o + 3]) >>> 0; });
        both("readUInt32LE", function (o) { o = o || 0; far(this, o, 4); return (this[o + 3] << 24 | this[o + 2] << 16 | this[o + 1] << 8 | this[o]) >>> 0; });
        P.readInt32BE = function (o) { o = o || 0; far(this, o, 4); return this[o] << 24 | this[o + 1] << 16 | this[o + 2] << 8 | this[o + 3]; };
        P.readInt32LE = function (o) { o = o || 0; far(this, o, 4); return this[o + 3] << 24 | this[o + 2] << 16 | this[o + 1] << 8 | this[o]; };
        both("readUIntBE", function (o, n) { far(this, o, n); var v = 0; for (var i = 0; i < n; i++) v = v * 256 + this[o + i]; return v; });
        both("readUIntLE", function (o, n) { far(this, o, n); var v = 0; for (var i = n - 1; i >= 0; i--) v = v * 256 + this[o + i]; return v; });
        function fits(v, lo, hi) { if (v < lo || v > hi) { var e = new RangeError("The value of \"value\" is out of range. It must be >= " + lo + " and <= " + hi + ". Received " + v); e.code = "ERR_OUT_OF_RANGE"; throw e; } }
        both("writeUInt8", function (v, o) { o = o || 0; far(this, o, 1); fits(v, 0, 255); this[o] = v; return o + 1; });
        both("writeUInt16BE", function (v, o) { o = o || 0; far(this, o, 2); fits(v, 0, 65535); this[o] = v >> 8; this[o + 1] = v; return o + 2; });
        both("writeUInt16LE", function (v, o) { o = o || 0; far(this, o, 2); fits(v, 0, 65535); this[o] = v; this[o + 1] = v >> 8; return o + 2; });
        function w32(b, v, o) { b[o] = v >>> 24; b[o + 1] = v >>> 16; b[o + 2] = v >>> 8; b[o + 3] = v; return o + 4; }
        function l32(b, v, o) { b[o + 3] = v >>> 24; b[o + 2] = v >>> 16; b[o + 1] = v >>> 8; b[o] = v; return o + 4; }
        both("writeUInt32BE", function (v, o) { o = o || 0; far(this, o, 4); fits(v, 0, 4294967295); return w32(this, v, o); });
        both("writeUInt32LE", function (v, o) { o = o || 0; far(this, o, 4); fits(v, 0, 4294967295); return l32(this, v, o); });
        P.writeInt32BE = function (v, o) { o = o || 0; far(this, o, 4); fits(v, -2147483648, 2147483647); return w32(this, v, o); };
        P.writeInt32LE = function (v, o) { o = o || 0; far(this, o, 4); fits(v, -2147483648, 2147483647); return l32(this, v, o); };
        both("writeUIntBE", function (v, o, n) { far(this, o, n); for (var i = n - 1; i >= 0; i--) { this[o + i] = v % 256; v = Math.floor(v / 256); } return o + n; });
        [["Double", 8, "Float64"], ["Float", 4, "Float32"]].forEach(function (t) {
            ["BE", "LE"].forEach(function (w) {
                P["read" + t[0] + w] = function (o) { o = o || 0; far(this, o, t[1]); return new DataView(this.buffer, this.byteOffset, this.length)["get" + t[2]](o, w === "LE"); };
                P["write" + t[0] + w] = function (v, o) { o = o || 0; far(this, o, t[1]); new DataView(this.buffer, this.byteOffset, this.length)["set" + t[2]](o, v, w === "LE"); return o + t[1]; };
            });
        });
    })();
    function def(name, f) { Object.defineProperty(Buffer, name, { value: f, writable: true, configurable: true }); }
    def("from", function (v, a, b) {
        if (typeof v === "string") return new Buffer(toBytes(v, a));
        if (typeof v === "number") { var x = new TypeError("The \"value\" argument must not be of type number. Received type number (" + v + ")"); x.code = "ERR_INVALID_ARG_TYPE"; throw x; }
        if (v instanceof ArrayBuffer) return new Buffer(v, a || 0, b === undefined ? v.byteLength - (a || 0) : b);
        if (v && v.type === "Buffer" && Array.isArray(v.data)) v = v.data;
        if (!v || typeof v !== "object") throw new TypeError("The first argument must be of type string or an instance of Buffer, ArrayBuffer, or Array or an Array-like Object. Received " + v);
        var o = new Buffer(v.length); o.set(v); return o;
    });
    def("alloc", function (n, fill, enc) { var b = new Buffer(n); if (fill) b.fill(fill, 0, n, enc); return b; });
    def("allocUnsafe", function (n) { return new Buffer(n); });
    def("allocUnsafeSlow", function (n) { return new Buffer(n); });
    def("isBuffer", function (b) { return b instanceof Buffer; });
    def("byteLength", function (s, enc) { return typeof s === "string" ? toBytes(s, enc).byteLength : s.byteLength; });
    def("compare", function (a, b) { return N.compare(a, b); });
    def("concat", function (l, total) {
        var n = 0, i, o, at = 0;
        for (i = 0; i < l.length; i++) n += l[i].length;
        if (total === undefined) total = n;
        o = new Buffer(total);
        for (i = 0; i < l.length && at < total; i++) { o.set(at + l[i].length > total ? l[i].subarray(0, total - at) : l[i], at); at += l[i].length; }
        return o;
    });
    global.Buffer = Buffer;
    mods.buffer = { Buffer: Buffer };
    global.btoa = function (s) { return Buffer.from(String(s), "latin1").toString("base64"); };
    global.atob = function (s) { return Buffer.from(String(s), "base64").toString("latin1"); };
    global.TextEncoder = function () {}; global.TextEncoder.prototype.encode = function (s) { return new Uint8Array(N.bytes(String(s === undefined ? "" : s), "utf8")); };
    global.TextDecoder = function (enc, o) { this.fatal = !!(o && o.fatal); };
    global.TextDecoder.prototype.decode = function (u) {
        if (!u) return "";
        if (u instanceof ArrayBuffer) u = new Uint8Array(u);
        var s = N.utf8(u, 0, u.length);
        if (this.fatal && s.indexOf("\uFFFD") >= 0 && N.compare(new Uint8Array(N.bytes(s, "utf8")), u) !== 0) throw new TypeError("The encoded data was not valid for encoding utf-8");
        return s.charCodeAt(0) === 0xFEFF ? s.slice(1) : s;
    };
    // a text that comes in pieces: a character cut between two of them waits for its end
    function Decoder(enc) { this.enc = encOf(enc); this.left = null; }
    Decoder.prototype.write = function (b) {
        if (this.left) { b = Buffer.concat([this.left, b]); this.left = null; }
        if (this.enc === "utf8") {
            for (var i = b.length - 1, n = 1; i >= 0 && n <= 3; i--, n++) {
                if ((b[i] & 0xC0) === 0x80) continue;
                if (b[i] >= (n === 1 ? 0xC2 : n === 2 ? 0xE0 : 0xF0) && b[i] < 0xF5) { this.left = Buffer.from(b.subarray(i)); b = b.subarray(0, i); }
                break;
            }
        }
        return b.toString(this.enc);
    };
    Decoder.prototype.end = function (b) { var s = b ? this.write(b) : "", l = this.left; this.left = null; return s + (l ? l.toString(this.enc) : ""); };
    mods.string_decoder = { StringDecoder: Decoder };

    /* ---------- streams ----------
       One class for the three kinds. Reading: what is pushed waits in _in until someone listens to "data" (or resumes),
       and `_more()` is asked for when there is room. Writing: `_put(bytes, done)` for each piece, `_last(done)` at the end. */
    var HIGH = 65536;
    function Stream(o) {
        EventEmitter.call(this);
        this.readable = true; this.writable = true; this.destroyed = false;
        this._in = []; this._inN = 0; this._flow = null; this._inEnd = false; this._ended = false; this._going = false;
        this._out = []; this.writableLength = 0; this._busy = false; this.writableEnded = false; this.writableFinished = false; this._needDrain = false;
        this._high = (o && o.highWaterMark) || HIGH;
    }
    inherits(Stream, EventEmitter);
    var SP = Stream.prototype;
    SP._onListen = function (n) { if (n === "data" && this._flow === null) this.resume(); };
    SP.setEncoding = function (e) { this._dec = new Decoder(e); return this; };
    SP.push = function (b) {
        if (this.destroyed) return false;
        if (b === null) { this._inEnd = true; } else { if (typeof b === "string") b = Buffer.from(b); if (!b.length) return true; this._in.push(b); this._inN += b.length; }
        if (this._flow) this._run();
        return this._inN < this._high;
    };
    SP._run = function () {
        if (this._going) return;
        this._going = true;
        try {
            while (this._flow && this._in.length && !this.destroyed) {
                var b = this._in.shift(); this._inN -= b.length;
                if (this._dec) { b = this._dec.write(b); if (!b) continue; }
                this.emit("data", b);
            }
        } finally { this._going = false; }
        if (this.destroyed || !this._flow || this._in.length) return;
        if (this._inEnd) {
            if (this._ended) return;
            this._ended = true; this.readable = false;
            var me = this;
            soon(function () {
                if (me.destroyed) return;
                if (me._dec) { var s = me._dec.end(); if (s) me.emit("data", s); }
                me.readableEnded = true;
                me.emit("end");
                me._over();
            });
        } else if (this._more) this._more();
    };
    // both sides finished: closed
    SP._over = function () { if (this._readOnly || (this.writableFinished && this._ended)) this.destroy(); };
    SP.resume = function () { if (!this._flow) { this._flow = true; var me = this; soon(function () { if (me._flow) me._run(); }); } return this; };
    SP.pause = function () { this._flow = false; return this; };
    SP.isPaused = function () { return this._flow === false; };
    SP.pipe = function (to, o) {
        var me = this;
        function data(b) { if (to.write(b) === false && !to.destroyed) { me.pause(); } }
        function drain() { if (me._flow === false) me.resume(); }
        function end() { if (!o || o.end !== false) to.end(); }
        function gone() { me.unpipe(to); }
        this.on("data", data); to.on("drain", drain); this.on("end", end); to.on("close", gone);
        (this._pipes || (this._pipes = [])).push({ to: to, off: function () { me.removeListener("data", data); to.removeListener("drain", drain); me.removeListener("end", end); to.removeListener("close", gone); } });
        if (this._flow === false) this.resume();
        to.emit("pipe", this);
        return to;
    };
    SP.unpipe = function (to) {
        var me = this, had = false;
        this._pipes = (this._pipes || []).filter(function (p) { if (to && p.to !== to) return true; p.off(); had = true; return false; });
        if (had && !this.listenerCount("data")) me._flow = false;
        return this;
    };
    SP.write = function (b, enc, cb) {
        if (typeof enc === "function") { cb = enc; enc = undefined; }
        if (this.writableEnded || this.destroyed) {
            var e = this.destroyed && !this.writableEnded ? coded("ERR_STREAM_DESTROYED", "Cannot call write after a stream was destroyed") : coded("ERR_STREAM_WRITE_AFTER_END", "write after end"), me = this;
            soon(function () { if (cb) cb(e); if (!me.destroyed && me.listenerCount("error")) me.emit("error", e); });
            return false;
        }
        if (typeof b === "string") b = Buffer.from(b, enc);
        else if (!(b instanceof Uint8Array)) throw new TypeError("The \"chunk\" argument must be of type string or an instance of Buffer or Uint8Array. Received " + (b === null ? "null" : typeof b));
        this._out.push([b, cb]); this.writableLength += b.length;
        this._send();
        if (this.writableLength < this._high) return true;
        this._needDrain = true;
        return false;
    };
    SP._send = function () {
        var me = this;
        if (this._busy || this.destroyed) return;
        var w = this._out.shift();
        if (!w) {
            if (this._needDrain) { this._needDrain = false; soon(function () { if (!me.destroyed) me.emit("drain"); }); }
            if (this.writableEnded && !this._lastSaid) {
                this._lastSaid = true; this._busy = true;
                this._last(function (e) { me._busy = false; if (e) { me.destroy(e); return; } me.writableFinished = true; me.writable = false; soon(function () { me.emit("finish"); me._over(); }); });
            }
            return;
        }
        this._busy = true;
        var sync = true, called = false;
        this._put(w[0], function (e) {
            if (called) return;
            called = true;
            me.writableLength -= w[0].length; me._busy = false;
            if (e) { if (w[1]) w[1](e); me.destroy(e); return; }
            if (w[1]) soon(w[1]);
            if (sync) soon(function () { me._send(); }); else me._send();
        });
        sync = false;
    };
    SP._put = function (b, done) { done(); };
    SP._last = function (done) { done(); };
    SP.end = function (b, enc, cb) {
        if (typeof b === "function") { cb = b; b = undefined; } else if (typeof enc === "function") { cb = enc; enc = undefined; }
        if (b !== undefined && b !== null) this.write(b, enc);
        if (cb) this.once("finish", cb);
        if (!this.writableEnded) { this.writableEnded = true; this._send(); }
        return this;
    };
    SP.cork = SP.uncork = function () {};
    SP.destroy = function (e) {
        if (this.destroyed) return this;
        this.destroyed = true; this.readable = this.writable = false; this._in = []; this._inN = 0; this._out = [];
        if (this._gone) this._gone(e);
        var me = this;
        soon(function () { if (e) { if (me.listenerCount("error") || !me._quiet) me.emit("error", e); } me.emit("close"); });
        return this;
    };
    function Readable(o) { Stream.call(this, o); this.writable = false; this._readOnly = true; }
    inherits(Readable, Stream);
    function Writable(o) { Stream.call(this, o); this.readable = false; this._ended = true; if (o && o.write) this._put = function (b, cb) { o.write.call(this, b, "buffer", cb); }; }
    inherits(Writable, Stream);
    // what is written comes out, changed by `_change(bytes, done)`; it waits while nobody reads
    function PassThrough(o) { Stream.call(this, o); this._held = null; }
    inherits(PassThrough, Stream);
    PassThrough.prototype._put = function (b, done) {
        var me = this;
        this._change(b, function (e) { if (e || me._inN < me._high || me.destroyed) done(e); else me._held = done; });
    };
    PassThrough.prototype._change = function (b, done) { this.push(b); done(); };
    PassThrough.prototype._last = function (done) { var me = this; this._flush(function (e) { if (!e) me.push(null); done(e); }); };
    PassThrough.prototype._flush = function (done) { done(); };
    PassThrough.prototype._more = function () { var h = this._held; if (h) { this._held = null; h(); } };
    mods.stream = { Stream: Stream, Readable: Readable, Writable: Writable, Duplex: Stream, Transform: PassThrough, PassThrough: PassThrough };

    /* ---------- zlib ---------- */
    function zErr(e) { return coded(/header/.test(e.message) ? "Z_DATA_ERROR" : "Z_DATA_ERROR", e.message); }
    function Inflate(bits) { PassThrough.call(this); this._id = N.inflate(bits); this._zEnd = false; }
    inherits(Inflate, PassThrough);
    Inflate.prototype._change = function (b, done) {
        var me = this;
        this._zAny = true;
        (function go() {
            // a small file that opens into a huge one: a piece at a time, and only while somebody takes them
            for (var k = 0; k < 8; k++) {
                if (me.destroyed || me._zEnd) { done(); return; }
                var r;
                try { r = N.inflatePush(me._id, b); } catch (e) { done(zErr(e)); return; }
                b = b.subarray(r[1]);
                me._zEnd = r[2];
                if (r[0]) me.push(new Buffer(r[0]));
                if (!b.length && (!r[0] || r[0].byteLength < 131072)) { done(); return; }
                if (me._inN >= me._high * 4) { me._held = go; return; }
            }
            setImmediate(go);
        })();
    };
    Inflate.prototype._flush = function (done) { done(this._zEnd || !this._zAny ? null : coded("Z_BUF_ERROR", "unexpected end of file")); };
    Inflate.prototype._gone = function () { N.drop(this._id); };
    function inflateAll(bits, b) {
        var id = N.inflate(bits), out = [], r;
        try {
            do { r = N.inflatePush(id, b); b = b.subarray(r[1]); if (r[0]) out.push(new Buffer(r[0])); } while (!r[2] && (b.length || (r[0] && r[0].byteLength === 131072)));
        } catch (e) { throw zErr(e); } finally { N.drop(id); }
        if (!r[2]) throw coded("Z_BUF_ERROR", "unexpected end of file");
        return Buffer.concat(out);
    }
    mods.zlib = {
        createGunzip: function () { return new Inflate(31); }, createInflate: function () { return new Inflate(15); }, createInflateRaw: function () { return new Inflate(-15); }, createUnzip: function () { return new Inflate(47); },
        inflateSync: function (b) { return inflateAll(15, b); }, gunzipSync: function (b) { return inflateAll(31, b); }, inflateRawSync: function (b) { return inflateAll(-15, b); }
    };

    /* ---------- crypto ---------- */
    function bin(v, enc) { return typeof v === "string" ? Buffer.from(v, enc) : v; }
    function said(ab, enc) { var b = new Buffer(ab); return enc ? b.toString(enc) : b; }
    function Hash(a) { this.id = N.hash(String(a).replace("-", "")); }
    Hash.prototype.update = function (v, enc) { N.hashAdd(this.id, bin(v, enc)); return this; };
    Hash.prototype.digest = function (enc) { return said(N.hashEnd(this.id), enc); };
    function Aes(k, iv) { this.k = k; this.iv = iv; this.pad = 1; this.n = 0; }
    Aes.prototype.setAutoPadding = function (p) { this.pad = p === false ? 0 : 1; return this; };
    Aes.prototype._id = function () { if (!this.id) this.id = N.aes(this.k, this.iv, this.pad); return this.id; };
    Aes.prototype.update = function (v, enc, to) { v = bin(v, enc); this.n += v.length; return said(N.aesAdd(this._id(), v), to); };
    Aes.prototype.final = function (to) {
        // (a piece cut short: Apple's own says nothing of it)
        if (this.n % 16) { N.drop(this._id()); throw coded("ERR_OSSL_WRONG_FINAL_BLOCK_LENGTH", "wrong final block length"); }
        try { return said(N.aesEnd(this._id()), to); } catch (e) { throw coded("ERR_OSSL_BAD_DECRYPT", e.message); }
    };
    mods.crypto = {
        createHash: function (a) { return new Hash(a); },
        randomBytes: function (n) { return new Buffer(N.random(n)); },
        getRandomValues: function (u) { new Uint8Array(u.buffer, u.byteOffset, u.byteLength).set(new Uint8Array(N.random(u.byteLength))); return u; },
        createDecipheriv: function (a, k, iv) {
            if (String(a).toLowerCase() !== "aes-128-cbc") throw coded("ERR_CRYPTO_UNKNOWN_CIPHER", "Unknown cipher");
            k = bin(k); iv = bin(iv);
            if (k.length !== 16) throw coded("ERR_CRYPTO_INVALID_KEYLEN", "Invalid key length");
            if (iv.length !== 16) throw coded("ERR_CRYPTO_INVALID_IV", "Invalid initialization vector");
            return new Aes(k, iv);
        },
        createVerify: function () {
            var l = [];
            return { update: function (v, enc) { l.push(bin(v, enc)); return this; },
                     verify: function (pem, sig, enc) { return N.verify(Buffer.from(String(pem).replace(/-----[^-]+-----|\s/g, ""), "base64"), Buffer.concat(l), bin(sig, enc)); } };
        }
    };
    global.crypto = { getRandomValues: mods.crypto.getRandomValues };

    /* ---------- fs ----------
       The helper keeps things under /tmp (a TV's own): here, a folder of the app (tvOS lets an app write nowhere else) */
    var DATA = N.data;
    function at(p) { p = String(p); return p === "/tmp" || p.indexOf("/tmp/") === 0 ? DATA + "/tmp" + p.slice(4) : p; }
    var O = { O_RDONLY: 0, O_WRONLY: 1, O_RDWR: 2, O_APPEND: 8, O_CREAT: 0x200, O_TRUNC: 0x400, O_EXCL: 0x800, O_NOFOLLOW: 0x100, O_NONBLOCK: 4, F_OK: 0, X_OK: 1, W_OK: 2, R_OK: 4 };
    var FLAGS = { r: 0, "r+": 2, w: 0x601, "w+": 0x602, wx: 0xE01, a: 0x209, "a+": 0x20A, ax: 0xA09 };
    function ok(r, call, path) { if (typeof r === "number" && r < 0) throw sysErr(r, call, path); return r; }
    function Stats(a) { this.mode = a[0]; this.size = a[1]; this.mtimeMs = a[2]; this.mtime = new Date(a[2]); this.ino = a[3]; this.dev = a[4]; this.ctimeMs = a[5]; }
    Stats.prototype.isFile = function () { return (this.mode & 0xF000) === 0x8000; };
    Stats.prototype.isDirectory = function () { return (this.mode & 0xF000) === 0x4000; };
    Stats.prototype.isSymbolicLink = function () { return (this.mode & 0xF000) === 0xA000; };
    var fs = mods.fs = {
        constants: O,
        openSync: function (p, f, m) { return ok(N.open(at(p), f === undefined ? 0 : typeof f === "number" ? f : FLAGS[f], m === undefined ? 0x1B6 : m), "open", p); },
        closeSync: function (fd) { ok(N.close(fd), "close"); },
        readSync: function (fd, b, o, n, pos) { return ok(N.read(fd, b, o || 0, n === undefined ? b.length - (o || 0) : n, pos === undefined ? null : pos), "read"); },
        writeSync: function (fd, b, o, n, pos) {
            if (typeof b === "string") return ok(N.write(fd, Buffer.from(b), 0, undefined, typeof o === "number" ? o : null), "write");
            return ok(N.write(fd, b, o || 0, n === undefined || n === null ? b.length - (o || 0) : n, pos === undefined ? null : pos), "write");
        },
        ftruncateSync: function (fd, n) { ok(N.truncate(fd, n || 0), "ftruncate"); },
        fsyncSync: function (fd) { ok(N.sync(fd), "fsync"); },
        fstatSync: function (fd) { return new Stats(ok(N.fstat(fd), "fstat")); },
        statSync: function (p) { return new Stats(ok(N.stat(at(p)), "stat", p)); },
        lstatSync: function (p) { return new Stats(ok(N.lstat(at(p)), "lstat", p)); },
        existsSync: function (p) { return N.access(at(p), 0) >= 0; },
        accessSync: function (p, m) { ok(N.access(at(p), m || 0), "access", p); },
        readdirSync: function (p) { return ok(N.list(at(p)), "scandir", p).sort(); },
        mkdirSync: function (p, o) {
            var r = N.mkdir(at(p));
            if (r >= 0 || !(o && o.recursive)) { ok(r, "mkdir", p); return; }
            if (r === -17 && fs.statSync(p).isDirectory()) return;
            if (r === -2) { var up = String(p).replace(/\/+[^\/]*\/*$/, ""); if (up && up !== p) { fs.mkdirSync(up, o); ok(N.mkdir(at(p)), "mkdir", p); return; } }
            ok(r, "mkdir", p);
        },
        unlinkSync: function (p) { ok(N.unlink(at(p)), "unlink", p); },
        rmdirSync: function (p) { ok(N.rmdir(at(p)), "rmdir", p); },
        renameSync: function (a, b) { ok(N.rename(at(a), at(b)), "rename", a); },
        realpathSync: function (p) { var r = N.real(at(p)); if (typeof r === "number") throw sysErr(r, "realpath", p); return r; },
        statfsSync: function (p) { var r = ok(N.statfs(at(p)), "statfs", p); return { bsize: r[0], blocks: r[1], bfree: r[2], bavail: r[3] }; },
        readFileSync: function (p, o) {
            var fd = fs.openSync(p, "r"), l = [], b, n;
            try { do { b = new Buffer(Math.max(65536, l.length ? 262144 : fs.fstatSync(fd).size + 1)); n = fs.readSync(fd, b, 0, b.length, null); if (n) l.push(b.subarray(0, n)); } while (n); } finally { fs.closeSync(fd); }
            b = l.length === 1 ? l[0] : Buffer.concat(l);
            var enc = typeof o === "string" ? o : o && o.encoding;
            return enc ? b.toString(enc) : b;
        },
        writeFileSync: function (p, v, o) {
            var fd = fs.openSync(p, (o && o.flag) || "w", o && o.mode);
            try { fs.writeSync(fd, typeof v === "string" ? Buffer.from(v, typeof o === "string" ? o : o && o.encoding) : v); } finally { fs.closeSync(fd); }
        },
        appendFileSync: function (p, v, o) { fs.writeFileSync(p, v, { flag: "a", encoding: typeof o === "string" ? o : o && o.encoding }); }
    };
    // the same with an answer later
    ["open", "close", "ftruncate", "fsync", "fstat", "stat", "lstat", "access", "readdir", "mkdir", "unlink", "rmdir", "rename", "realpath", "statfs", "readFile", "writeFile", "appendFile"].forEach(function (k) {
        fs[k] = function () {
            var a = rest(arguments, 0), cb = a.pop();
            setImmediate(function () { var r, e = null; try { r = fs[k + "Sync"].apply(null, a); } catch (x) { e = x; } if (cb) { if (e) cb(e); else cb(null, r); } });
        };
    });
    ["read", "write"].forEach(function (k) {
        fs[k] = function (fd, b) {
            var a = rest(arguments, 0), cb = a.pop();
            setImmediate(function () { var n, e = null; try { n = fs[k + "Sync"].apply(null, a); } catch (x) { e = x; } if (e) cb(e); else cb(null, n, b); });
        };
    });
    function FileRead(p, o) {
        o = o || {};
        Readable.call(this, o);
        this.pos = o.start === undefined ? (o.fd !== undefined && o.fd !== null ? null : 0) : o.start; this.stop = o.end === undefined ? Infinity : o.end; this.fd = o.fd === undefined ? null : o.fd; this.keep = o.autoClose === false; this.bytesRead = 0;
        var me = this;
        if (this.fd === null) fs.open(p, "r", function (e, fd) {
            if (e) { me.destroy(e); return; }
            if (me.destroyed) { fs.closeSync(fd); return; }
            me.fd = fd; me.emit("open", fd); if (me._flow) me._run();
        });
    }
    inherits(FileRead, Readable);
    FileRead.prototype._more = function () {
        var me = this;
        if (this._asked || this.fd === null || this._inEnd) return;
        this._asked = true;
        setImmediate(function () {
            me._asked = false;
            if (me.destroyed) return;
            var want = Math.min(me._high, me.pos === null ? Infinity : me.stop - me.pos + 1), b, n = 0;
            if (want > 0) { b = new Buffer(want); try { n = fs.readSync(me.fd, b, 0, want, me.pos); } catch (e) { me.destroy(e); return; } }
            if (!n) { me.push(null); return; }
            if (me.pos !== null) me.pos += n;
            me.bytesRead += n;
            me.push(b.subarray(0, n));
        });
    };
    FileRead.prototype._gone = function () { if (this.fd !== null && !this.keep) { try { fs.closeSync(this.fd); } catch (e) {} } this.fd = null; };
    fs.createReadStream = function (p, o) { return new FileRead(p, o); };
    fs.createWriteStream = function (p, o) {
        var w = new Writable(), fd = fs.openSync(p, (o && o.flags) || "w");
        w._put = function (b, done) { try { fs.writeSync(fd, b); done(); } catch (e) { done(e); } };
        w._gone = function () { try { fs.closeSync(fd); } catch (e) {} };
        return w;
    };
    try { fs.mkdirSync(DATA + "/tmp", { recursive: true }); } catch (e) {}

    /* ---------- path, os, dns, child_process ---------- */
    mods.path = {
        sep: "/",
        normalize: function (p) {
            var abs = p.charAt(0) === "/", out = [];
            p.split("/").forEach(function (x) { if (!x || x === ".") return; if (x === ".." && out.length && out[out.length - 1] !== "..") out.pop(); else if (x !== ".." || !abs) out.push(x); });
            return (abs ? "/" : "") + out.join("/") + (out.length && /\/$/.test(p) ? "/" : "") || (abs ? "/" : ".");
        },
        join: function () { return mods.path.normalize(rest(arguments, 0).filter(Boolean).join("/") || "."); },
        basename: function (p, x) { var b = p.replace(/\/+$/, "").split("/").pop(); return x && b.slice(-x.length) === x ? b.slice(0, -x.length) : b; },
        dirname: function (p) { return p.replace(/\/+$/, "").replace(/\/?[^\/]*$/, "") || (p.charAt(0) === "/" ? "/" : "."); },
        extname: function (p) { var m = /[^\/](\.[^.\/]*)$/.exec(p); return m ? m[1] : ""; },
        resolve: function () { var p = ""; rest(arguments, 0).forEach(function (x) { p = x.charAt(0) === "/" ? x : p + "/" + x; }); return mods.path.normalize(p).replace(/(.)\/$/, "$1"); }
    };
    mods.os = {
        tmpdir: function () { return DATA + "/tmp"; }, totalmem: function () { return N.totalmem; }, platform: function () { return "tvos"; }, homedir: function () { return DATA; }, EOL: "\n",
        networkInterfaces: function () { var o = {}; N.nets().forEach(function (n) { (o[n.name] || (o[n.name] = [])).push({ address: n.address, family: n.family, internal: !!n.internal }); }); return o; }
    };
    function isIP(h) {
        h = String(h);
        if (/^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(h)) return 4;
        return h.indexOf(":") >= 0 && /^[0-9a-f:.]+(%\w+)?$/i.test(h) && h.split("::").length < 3 && (h.indexOf("::") >= 0 || h.split(":").length === 8) ? 6 : 0;
    }
    var lookups = 0;
    mods.dns = { lookup: function (h, o, cb) {
        if (typeof o === "function") { cb = o; o = {}; }
        if (typeof o === "number") o = { family: o };
        var id = "names" + (++lookups);
        function answer(l) {
            if (o.family === 4 || o.family === 6) l = l.filter(function (x) { return x.family === o.family; });
            if (!l.length) { var e = coded("ENOTFOUND", "getaddrinfo ENOTFOUND " + h); e.hostname = h; e.syscall = "getaddrinfo"; cb(e); return; }
            if (o.all) cb(null, l); else cb(null, l[0].address, l[0].family);
        }
        if (isIP(h)) { soon(answer, [{ address: h, family: isIP(h) }]); return; }
        var k = -lookups; on[k] = { names: function (l) { delete on[k]; answer(l.map(function (x) { return { address: x.address, family: x.family }; })); } };
        N.lookup(k, h);
    } };
    mods.child_process = { execFile: function (f, a, o, cb) { cb = [a, o, cb].filter(function (x) { return typeof x === "function"; })[0]; soon(function () { if (cb) cb(coded("ENOENT", "spawn " + f + " ENOENT"), "", ""); }); } };

    /* ---------- url ---------- */
    var PORTS = { "http:": "80", "https:": "443", "ftp:": "21", "ws:": "80", "wss:": "443" };
    function pct(s, re) { return s.replace(re, function (c) { return encodeURIComponent(c) === c ? "%" + c.charCodeAt(0).toString(16).toUpperCase() : encodeURIComponent(c); }); }
    // a character of the astral planes is two for JavaScript: both together, or encodeURIComponent throws
    var ODD = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]|[\\u0000- \"<>\\u007F-\\uFFFF]", RE_PATH = new RegExp(ODD + "|[`{}]", "g"), RE_QUERY = new RegExp(ODD + "|'", "g"), RE_HASH = new RegExp(ODD + "|`", "g");
    function dots(p) {
        var out = [], l = p.split("/"), i;
        for (i = 1; i < l.length; i++) {
            if (/^(\.|%2e)$/i.test(l[i])) { if (i === l.length - 1) out.push(""); }
            else if (/^(\.|%2e){2}$/i.test(l[i])) { out.pop(); if (i === l.length - 1) out.push(""); }
            else out.push(l[i]);
        }
        return "/" + out.join("/");
    }
    function bad(u) { var e = new TypeError("Invalid URL"); e.code = "ERR_INVALID_URL"; e.input = u; return e; }
    function hostOf(h) {
        h = h.toLowerCase();
        try { h = decodeURIComponent(h); } catch (e) { throw bad(h); }
        if (/[\u0080-\uFFFF]/.test(h)) h = h.split(".").map(function (l) { return /[\u0080-\uFFFF]/.test(l) ? "xn--" + puny(l.normalize("NFKC").toLowerCase()) : l; }).join(".");
        if (!/^\[[0-9a-f:.]+\]$/.test(h) && /[\s#%\/:<>?@\[\\\]^|]/.test(h)) throw bad(h);
        return h;
    }
    function puny(s) {                                                   // RFC 3492: a name with accents, as the DNS knows it
        var c = Array.from(s).map(function (x) { return x.codePointAt(0); }), out = c.filter(function (x) { return x < 128; }).map(function (x) { return String.fromCharCode(x); }).join(""), h = out.length, b = h, n = 128, d = 0, bias = 72;
        if (b) out += "-";
        function digit(x) { return String.fromCharCode(x < 26 ? x + 97 : x + 22); }
        while (h < c.length) {
            var m = Math.min.apply(null, c.filter(function (x) { return x >= n; }));
            d += (m - n) * (h + 1); n = m;
            c.forEach(function (x) {
                if (x < n) d++;
                if (x !== n) return;
                for (var q = d, k = 36; ; k += 36) { var t = k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias; if (q < t) break; out += digit(t + (q - t) % (36 - t)); q = Math.floor((q - t) / (36 - t)); }
                out += digit(q);
                d = h === b ? Math.floor(d / 700) : d >> 1; d += Math.floor(d / (h + 1));
                for (k = 0; d > 455; k += 36) d = Math.floor(d / 35);
                bias = k + Math.floor(36 * d / (d + 38)); d = 0; h++;
            });
            d++; n++;
        }
        return out;
    }
    function URLSearchParams(q) {
        this.l = String(q || "").replace(/^\?/, "").split("&").filter(Boolean).map(function (kv) {
            var i = kv.indexOf("="), f = function (s) { s = s.replace(/\+/g, " "); try { return decodeURIComponent(s); } catch (e) { return s; } };
            return i < 0 ? [f(kv), ""] : [f(kv.slice(0, i)), f(kv.slice(i + 1))];
        });
    }
    URLSearchParams.prototype.get = function (k) { var r = this.l.filter(function (x) { return x[0] === k; })[0]; return r ? r[1] : null; };
    URLSearchParams.prototype.has = function (k) { return this.get(k) !== null; };
    URLSearchParams.prototype.getAll = function (k) { return this.l.filter(function (x) { return x[0] === k; }).map(function (x) { return x[1]; }); };
    URLSearchParams.prototype.forEach = function (f) { this.l.forEach(function (x) { f(x[1], x[0]); }); };
    function URL(u, base) {
        u = String(u).replace(/^[\u0000- ]+|[\u0000- ]+$/g, "").replace(/[\t\r\n]/g, "");
        var m = /^([a-z][a-z0-9+.-]*):/i.exec(u), proto = m ? m[1].toLowerCase() + ":" : "", web = !!PORTS[proto], b = base === undefined ? null : base instanceof URL ? base : new URL(base);
        if (!m || (web && b && b.protocol === proto && !/^[a-z]+:[\/\\]/i.test(u))) {
            if (!b) throw bad(u);
            if (m) u = u.slice(m[0].length);
            var h = u.indexOf("#"), hash = h >= 0 ? u.slice(h) : "", x = h >= 0 ? u.slice(0, h) : u, root = b.protocol + "//" + (b.username ? b.username + (b.password ? ":" + b.password : "") + "@" : "") + b.host;
            if (PORTS[b.protocol]) x = x.replace(/^[^?]*/, function (p) { return p.replace(/\\/g, "/"); });
            if (/^\/\//.test(x)) u = b.protocol + x;
            else if (x.charAt(0) === "/") u = root + x;
            else if (x.charAt(0) === "?") u = root + b.pathname + x;
            else if (!x) u = root + b.pathname + b.search;
            else u = root + b.pathname.replace(/[^\/]*$/, "") + x;
            URL.call(this, u + hash);
            return;
        }
        this.protocol = proto; this.username = this.password = this.host = this.hostname = this.port = this.search = this.hash = "";
        var r = u.slice(m[0].length), i = r.indexOf("#");
        if (i >= 0) { this.hash = r.length > i + 1 ? pct(r.slice(i), RE_HASH) : ""; r = r.slice(0, i); }
        i = r.indexOf("?");
        if (i >= 0) { this.search = r.length > i + 1 ? pct(r.slice(i), RE_QUERY) : ""; r = r.slice(0, i); }
        if (web) r = "//" + r.replace(/\\/g, "/").replace(/^\/+/, "");
        if (web || /^\/\//.test(r)) {
            var a = /^\/\/([^\/]*)(.*)$/.exec(r), who = a[1], k = who.lastIndexOf("@");
            if (k >= 0) { var up = who.slice(0, k), c = up.indexOf(":"); this.username = pct(c < 0 ? up : up.slice(0, c), /[^\w.~!$&'()*+,;=%-]/g); this.password = c < 0 ? "" : pct(up.slice(c + 1), /[^\w.~!$&'()*+,;=%-]/g); who = who.slice(k + 1); }
            var pm = /:(\d*)$/.exec(who);
            if (pm) { who = who.slice(0, pm.index); if (pm[1] && +pm[1] > 65535) throw bad(u); this.port = pm[1] && String(+pm[1]) !== PORTS[proto] ? String(+pm[1]) : ""; }
            this.hostname = web ? hostOf(who) : who;
            if (web && !this.hostname) throw bad(u);
            this.host = this.hostname + (this.port ? ":" + this.port : "");
            r = a[2] || (web ? "/" : "");
        }
        this.pathname = r.charAt(0) === "/" ? dots(pct(r, RE_PATH)) : r;
        this.origin = web ? proto + "//" + this.host : "null";
        this.searchParams = new URLSearchParams(this.search);
    }
    Object.defineProperty(URL.prototype, "href", { get: function () {
        return this.protocol + (this.host || PORTS[this.protocol] || this.protocol === "file:" ? "//" : "") + (this.username || this.password ? this.username + (this.password ? ":" + this.password : "") + "@" : "") + this.host + this.pathname + this.search + this.hash;
    } });
    URL.prototype.toString = URL.prototype.toJSON = function () { return this.href; };
    global.URL = URL; global.URLSearchParams = URLSearchParams;
    function parse(u) {
        var o = { protocol: null, slashes: null, auth: null, host: null, port: null, hostname: null, hash: null, search: null, query: null, pathname: null, path: null, href: String(u) };
        try {
            var x = new URL(u);
            o.protocol = x.protocol; o.slashes = true; o.host = x.host; o.hostname = x.hostname.replace(/^\[|\]$/g, ""); o.port = x.port || null; o.hash = x.hash || null; o.search = x.search || null; o.query = x.search ? x.search.slice(1) : null;
            o.pathname = x.pathname; o.path = x.pathname + x.search; o.href = x.href;
            if (x.username || x.password) o.auth = decodeURIComponent(x.username) + (x.password ? ":" + decodeURIComponent(x.password) : "");
        } catch (e) {
            var m = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(String(u));
            if (m) { o.pathname = m[1] || null; o.search = m[2] || null; o.query = m[2] ? m[2].slice(1) : null; o.hash = m[3] || null; o.path = (m[1] || "") + (m[2] || "") || null; }
        }
        return o;
    }
    mods.url = { URL: URL, URLSearchParams: URLSearchParams, parse: parse, resolve: function (a, b) { try { return new URL(b, a).href; } catch (e) { return String(b); } } };

    /* ---------- net ---------- */
    function Socket(id, from, port) {
        Stream.call(this);
        this._quiet = false; this._wait = []; this.connecting = false; this.remoteAddress = from || ""; this.remotePort = port || 0; this.bytesRead = 0; this.bytesWritten = 0;
        if (id) this._own(id);
    }
    inherits(Socket, Stream);
    var KP = Socket.prototype;
    KP._own = function (id) {
        var me = this;
        this._id = id; this._want = true;
        on[id] = {
            connect: function () { me._live = true; if (me.connecting) { me.connecting = false; me.emit("connect"); me.emit("ready"); } },
            data: function (b) { me._stir(); b = new Buffer(b); me.bytesRead += b.length; if (!me.push(b) && me._want) { me._want = false; N.want(id, 0); } },
            end: function () { me._stir(); me.push(null); if (!me.allowHalfOpen && !me.writableEnded) me.end(); },
            error: function (code, text) { me.destroy(code === "ECONNABORTED" ? null : coded(code, (me.connecting ? "connect " : "") + code + (me._to ? " " + me._to : "") + (text ? " (" + text + ")" : ""))); },
            sent: function (n) { me._stir(); var d = me._done; me._done = null; if (d) d(); },
            close: function () { delete on[id]; if (!me.destroyed) me.destroy(); }
        };
    };
    KP._more = function () { if (!this._want && this._id) { this._want = true; N.want(this._id, 1); } };
    KP._put = function (b, done) { this.bytesWritten += b.length; if (!b.length) { done(); return; } this._done = done; if (!N.send(this._id, b, 0)) { this._done = null; done(coded("EPIPE", "write EPIPE")); } };
    KP._last = function (done) { this._done = done; if (!N.send(this._id, null, 1)) { this._done = null; done(); } };
    KP._gone = function () { clearTimeout(this._idle); if (this._id) N.shut(this._id); };
    KP.connect = function (o, cb) {
        if (typeof o === "number") { o = { port: o, host: typeof cb === "string" ? cb : "127.0.0.1" }; cb = arguments[2]; }
        if (typeof cb === "function") this.once("connect", cb);
        this.connecting = true; this._to = (o.host || "localhost") + ":" + o.port;
        this._own(N.connect(String(o.host || "127.0.0.1").replace(/^\[|\]$/g, ""), +o.port, o.tls ? 1 : 0, o.rejectUnauthorized === false ? 1 : 0, o.servername || "", o.family || 0));
        this._stir();
        return this;
    };
    KP._stir = function () { if (this._idleMs) { clearTimeout(this._idle); var me = this; this._idle = setTimeout(function () { me._stir(); me.emit("timeout"); }, this._idleMs); } };
    KP.setTimeout = function (ms, cb) { clearTimeout(this._idle); this._idleMs = +ms || 0; if (cb) this.once("timeout", cb); if (!this.destroyed) this._stir(); return this; };
    KP.setNoDelay = KP.setKeepAlive = KP.ref = KP.unref = function () { return this; };
    KP.address = function () { return { address: "127.0.0.1", family: "IPv4", port: 0 }; };
    var doors = [];                                   // the servers that listen now
    function Server(f) { EventEmitter.call(this); this._conns = []; this.listening = false; if (f) this.on("connection", f); }
    inherits(Server, EventEmitter);
    Server.prototype.listen = function (port, host, cb) {
        var me = this;
        if (port && typeof port === "object") { host = port.host; port = port.port; }
        this._host = host;
        cb = [host, cb, arguments[2], arguments[3]].filter(function (x) { return typeof x === "function"; })[0];
        if (cb) this.once("listening", cb);
        var id = N.listen(+port || 0, host === "127.0.0.1" || host === "localhost" ? 1 : 0);
        if (id < 0) { soon(function () { me.emit("error", sysErr(id, "listen", "port " + port)); }); return this; }
        this._id = id;
        on[id] = {
            listening: function (p) { me.port = p; me.listening = true; if (doors.indexOf(me) < 0) doors.push(me); if (mods.net.told) mods.net.told(p); me.emit("listening"); },
            client: function (k, from, p) { me._take(k, from, p); },
            error: function (code, text) { me._id = 0; me.listening = false; me.emit("error", coded(code, "listen " + code + ": " + text)); },
            close: function () { delete on[id]; if (me._closing) { me._closing = false; me.emit("close"); } }
        };
        return this;
    };
    Server.prototype.address = function () { return this.listening ? { address: "0.0.0.0", family: "IPv4", port: this.port } : null; };
    Server.prototype.close = function (cb) { if (cb) this.once("close", cb); this.listening = false; doors = doors.filter(function (d) { return d !== this; }, this); if (this._id) { this._closing = true; N.unlisten(this._id); this._id = 0; } this.closeIdleConnections(); return this; };
    /* tvOS can take a listening socket away while the app is in the background, without a word: each server's door made
       again, on the same port (Sources/Helper.swift, back on screen, when nobody answers) */
    global.APLTV_RELISTEN = function () {
        doors.slice().forEach(function (d) {
            var id = d._id, tries = 0;
            if (id) { delete on[id]; N.unlisten(id); }
            d._id = 0;
            (function again() {
                if (!d.listening || d._id) return;
                var k = N.listen(d.port, d._host === "127.0.0.1" || d._host === "localhost" ? 1 : 0);
                if (k < 0) { if (++tries < 20) setTimeout(again, 100); else console.log("net: port " + d.port + " not opened again"); return; }
                d._id = k;
                on[k] = {
                    listening: function () {}, client: function (c, from, p) { d._take(c, from, p); },
                    error: function (code, text) { d._id = 0; d.listening = false; d.emit("error", coded(code, "listen " + code + ": " + text)); },
                    close: function () { delete on[k]; if (d._closing) { d._closing = false; d.emit("close"); } }
                };
            })();
        });
        return doors.length;
    };
    Server.prototype._take = function (k, from, p) { var me = this, s = new Socket(k, from, p); s.allowHalfOpen = true; this._conns.push(s); s.on("close", function () { me._conns = me._conns.filter(function (x) { return x !== s; }); }); this.emit("connection", s); };
    Server.prototype.closeIdleConnections = function () { this._conns.forEach(function (s) { if (s._rests) s.destroy(); }); };
    Server.prototype.closeAllConnections = function () { this._conns.forEach(function (s) { s.destroy(); }); };
    Server.prototype.setTimeout = Server.prototype.ref = Server.prototype.unref = function () { return this; };
    function connect(o, cb) { var s = new Socket(); return typeof o === "number" ? s.connect(o, cb, arguments[2]) : s.connect(o, cb); }
    mods.net = { Socket: Socket, Server: Server, connect: connect, createConnection: connect, createServer: function (o, f) { return new Server(typeof o === "function" ? o : f); },
                 isIP: isIP, isIPv4: function (h) { return isIP(h) === 4; }, isIPv6: function (h) { return isIP(h) === 6; } };
    mods.tls = { connect: function (o, cb) { o = Object.assign({}, o, { tls: true }); if (!o.servername && !isIP(o.host)) o.servername = o.host; return new Socket().connect(o, cb); } };

    /* ---------- dgram ---------- */
    function Udp() { EventEmitter.call(this); }
    inherits(Udp, EventEmitter);
    Udp.prototype.bind = function (port, host, cb) {
        var me = this;
        if (port && typeof port === "object") port = port.port;
        cb = rest(arguments, 0).filter(function (x) { return typeof x === "function"; })[0];
        if (cb) this.once("listening", cb);
        if (this._id) return this;
        var id = N.udp(typeof port === "number" ? port : 0);
        if (id < 0) { soon(function () { me.emit("error", sysErr(id, "bind")); }); return this; }
        this._id = id;
        on[id] = { message: function (b, from, p) { b = new Buffer(b); me.emit("message", b, { address: from, family: "IPv4", port: p, size: b.length }); } };
        soon(function () { if (me._id) me.emit("listening"); });
        return this;
    };
    Udp.prototype.send = function (b, off, len, port, host, cb) {
        var me = this;
        if (typeof len !== "number" || typeof port !== "number") { cb = len; host = off; port = off; host = len; cb = port; var a = rest(arguments, 1); port = a[0]; host = typeof a[1] === "string" ? a[1] : "127.0.0.1"; cb = a.filter(function (x) { return typeof x === "function"; })[0]; }
        else b = b.subarray(off, off + len);
        if (typeof b === "string") b = Buffer.from(b);
        if (this._closed) throw coded("ERR_SOCKET_DGRAM_NOT_RUNNING", "Not running");
        if (!this._id) this.bind(0);
        mods.dns.lookup(host || "127.0.0.1", { family: 4 }, function (e, ip) {
            if (me._closed) return;
            var r = e ? 0 : N.udpSend(me._id, b, ip, port);
            if (!e && r < 0) e = sysErr(r, "send");
            if (cb) cb(e || null, r); else if (e) me.emit("error", e);
        });
    };
    Udp.prototype.address = function () { return { address: "0.0.0.0", family: "IPv4", port: N.udpPort(this._id) }; };
    Udp.prototype.close = function (cb) { if (this._closed) throw coded("ERR_SOCKET_DGRAM_NOT_RUNNING", "Not running"); this._closed = true; var me = this; if (this._id) { delete on[this._id]; N.udpClose(this._id); this._id = 0; } if (cb) this.once("close", cb); soon(function () { me.emit("close"); }); return this; };
    Udp.prototype.setBroadcast = Udp.prototype.setRecvBufferSize = Udp.prototype.ref = Udp.prototype.unref = function () { return this; };
    mods.dgram = { createSocket: function (o, f) { var s = new Udp(); if (f) s.on("message", f); return s; } };

    /* ---------- http, https ---------- */
    var STATUS = { 200: "OK", 204: "No Content", 206: "Partial Content", 301: "Moved Permanently", 302: "Found", 304: "Not Modified", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 409: "Conflict",
                   410: "Gone", 413: "Payload Too Large", 416: "Range Not Satisfiable", 429: "Too Many Requests", 500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout" };
    var ONCE = { "age": 1, "authorization": 1, "content-length": 1, "content-type": 1, "etag": 1, "expires": 1, "from": 1, "host": 1, "if-modified-since": 1, "last-modified": 1, "location": 1, "referer": 1, "retry-after": 1, "server": 1, "user-agent": 1 };
    function headersOf(lines, m) {
        m.headers = {}; m.rawHeaders = [];
        lines.forEach(function (l) {
            var i = l.indexOf(":");
            if (i < 1) return;
            var k = l.slice(0, i), v = l.slice(i + 1).trim(), n = k.trim().toLowerCase();
            m.rawHeaders.push(k, v);
            if (n === "set-cookie") (m.headers[n] || (m.headers[n] = [])).push(v);
            else if (m.headers[n] === undefined) m.headers[n] = v;
            else if (!ONCE[n]) m.headers[n] += (n === "cookie" ? "; " : ", ") + v;
        });
    }
    function Message(s) { Readable.call(this); this.socket = this.connection = s; this.complete = false; this.aborted = false; this._quiet = true; this.httpVersion = "1.1"; this.trailers = {}; }
    inherits(Message, Readable);
    Message.prototype._more = function () { if (this._ask) this._ask(); };
    Message.prototype.setTimeout = function (ms, cb) { this.socket.setTimeout(ms, cb); return this; };
    /* What comes on a connection, cut in messages: head(lines), then body(bytes)..., then done(). Its own bytes only: the next
       message's stay for it. how: "none", "chunked", a length, or "close" (until the connection ends) */
    function Reader(h) { this.h = h; this.buf = null; this.mode = "head"; this.left = 0; }
    Reader.prototype.add = function (b) {
        if (this.buf) { b = Buffer.concat([this.buf, b]); this.buf = null; }
        while (b.length && !this.off) {
            if (this.mode === "head") {
                while (b.length && (b[0] === 13 || b[0] === 10) && !this.some) b = b.subarray(1);           // an empty line left by the message before
                var e = b.indexOf("\r\n\r\n"), k = 4, e2 = b.indexOf("\n\n");
                if (e2 >= 0 && (e < 0 || e2 < e)) { e = e2; k = 2; }                                        // (a server that ends its lines without \r)
                if (e < 0) { if (b.length > 262144) { this.h.bad("Header overflow", "HPE_HEADER_OVERFLOW"); return; } if (b.length) this.buf = Buffer.from(b); return; }
                var lines = b.toString("latin1", 0, e).split(/\r?\n/).reduce(function (l, x) { if (/^[ \t]/.test(x) && l.length) l[l.length - 1] += " " + x.trim(); else l.push(x); return l; }, []);
                b = b.subarray(e + k);
                var how = this.h.head(lines);
                if (how === undefined) return;
                if (how === "none" || how === 0) { this.mode = "head"; this.h.done(); }
                else if (how === "chunked") this.mode = "size";
                else if (how === "close") this.mode = "close";
                else { this.mode = "body"; this.left = how; }
            } else if (this.mode === "close") { this.h.body(b); return; }
            else if (this.mode === "body" || this.mode === "chunk") {
                var n = Math.min(this.left, b.length), p = b.subarray(0, n);
                b = b.subarray(n); this.left -= n;
                this.h.body(p);
                if (!this.left) { if (this.mode === "chunk") this.mode = "crlf"; else { this.mode = "head"; this.h.done(); } }
            } else {
                var i = b.indexOf(10);
                if (i < 0) { this.buf = Buffer.from(b); return; }
                var line = b.toString("latin1", 0, i).trim();
                b = b.subarray(i + 1);
                if (this.mode === "crlf") { this.mode = "size"; if (!line) continue; }
                if (this.mode === "size") {
                    if (!/^[0-9a-f]+\s*(;|$)/i.test(line)) { this.h.bad("Invalid character in chunk size", "HPE_INVALID_CHUNK_SIZE"); return; }
                    this.left = parseInt(line, 16);
                    this.mode = this.left ? "chunk" : "trailer";
                } else if (!line) { this.mode = "head"; this.h.done(); }                                     // (trailer)
            }
        }
        if (b.length) this.buf = Buffer.from(b);
    };
    function lengthOf(h) { return /\bchunked\b/i.test(h["transfer-encoding"] || "") ? "chunked" : h["content-length"] !== undefined && /^\d+$/.test(h["content-length"].split(",")[0].trim()) ? parseInt(h["content-length"], 10) : null; }
    function checkHeader(k, v) { if (v === undefined) throw coded("ERR_HTTP_INVALID_HEADER_VALUE", "Invalid value \"undefined\" for header \"" + k + "\""); if (/[^\t\x20-\x7e\x80-\xff]/.test(String(v))) throw coded("ERR_INVALID_CHAR", "Invalid character in header content [\"" + k + "\"]"); }

    // the side that is written: headers, then a body with its length known or in chunks
    function Outgoing() { Writable.call(this); this._h = {}; this.headersSent = false; this._quiet = true; }
    inherits(Outgoing, Writable);
    var OP = Outgoing.prototype;
    OP.setHeader = function (k, v) { if (this.headersSent) throw coded("ERR_HTTP_HEADERS_SENT", "Cannot set headers after they are sent to the client"); checkHeader(k, v); this._h[k.toLowerCase()] = [k, v]; return this; };
    OP.getHeader = function (k) { var h = this._h[k.toLowerCase()]; return h && h[1]; };
    OP.hasHeader = function (k) { return !!this._h[k.toLowerCase()]; };
    OP.removeHeader = function (k) { delete this._h[k.toLowerCase()]; };
    OP.getHeaders = function () { var o = {}, h = this._h; Object.keys(h).forEach(function (k) { o[k] = h[k][1]; }); return o; };
    OP._lines = function () { var h = this._h, s = ""; Object.keys(h).forEach(function (k) { [].concat(h[k][1]).forEach(function (v) { s += h[k][0] + ": " + v + "\r\n"; }); }); return s; };
    OP._put = function (b, done) {
        var s = this.socket, first = this._head();
        if (!s || s.destroyed) { done(coded("ECONNRESET", "aborted")); return; }
        if (this._noBody || !b.length) { if (first) s.write(first, done); else done(); return; }
        if (this._chunks) b = Buffer.concat([Buffer.from((first || "") + b.length.toString(16) + "\r\n", "latin1"), b, Buffer.from("\r\n")]);
        else if (first) b = Buffer.concat([Buffer.from(first, "latin1"), b]);
        s.write(b, done);
    };
    OP._last = function (done) {
        var s = this.socket, t = (this._head() || "") + (this._chunks && !this._noBody ? "0\r\n\r\n" : ""), me = this;
        if (!s || s.destroyed) { done(); return; }
        function end(e) { done(e); if (!e && me._sent) me._sent(); }
        if (t) s.write(Buffer.from(t, "latin1"), end); else end();
    };
    OP._over = function () {};

    /* ----- a server's answer ----- */
    function Response(req, s) { Outgoing.call(this); this.req = req; this.socket = this.connection = s; this.statusCode = 200; this.statusMessage = ""; this.sendDate = true; }
    inherits(Response, Outgoing);
    Response.prototype.writeHead = function (code, msg, h) {
        if (this.headersSent || this._given) throw coded("ERR_HTTP_HEADERS_SENT", "Cannot write headers after they are sent to the client");
        if (typeof msg === "object") { h = msg; msg = ""; }
        this.statusCode = code; if (msg) this.statusMessage = msg;
        for (var k in h || {}) this.setHeader(k, h[k]);
        this._given = true;
        return this;
    };
    Response.prototype.flushHeaders = function () { var t = this._head(); if (t) this.socket.write(Buffer.from(t, "latin1")); };
    Response.prototype._head = function () {
        if (this.headersSent) return "";
        var c = this.statusCode;
        this._noBody = this.req.method === "HEAD" || c === 204 || c === 304;
        if (c !== 204 && c !== 304 && !this.hasHeader("content-length") && !this.hasHeader("transfer-encoding")) {
            if (this.writableEnded && !this.writableLength && this.req.method !== "HEAD") this._h["content-length"] = ["Content-Length", 0];
            else if (this.req.httpVersion === "1.0") this._stay = false;
            else { this._h["transfer-encoding"] = ["Transfer-Encoding", "chunked"]; this._chunks = true; }
        }
        if (!this.hasHeader("date")) this._h.date = ["Date", new Date().toUTCString()];
        if (/\bclose\b/i.test(this.getHeader("connection") || "")) this._stay = false;
        else if (!this.hasHeader("connection")) this._h.connection = ["Connection", this._stay ? "keep-alive" : "close"];
        this.headersSent = true;
        return "HTTP/1.1 " + c + " " + (this.statusMessage || STATUS[c] || "unknown") + "\r\n" + this._lines() + "\r\n";
    };
    // an answer given whole: its length is known
    Response.prototype.end = function (b, enc, cb) {
        if (b && typeof b !== "function" && !this.headersSent && !this.writableLength && !this.hasHeader("content-length") && !this.hasHeader("transfer-encoding")) {
            if (typeof b === "string") { b = Buffer.from(b, typeof enc === "string" ? enc : undefined); if (typeof enc === "string") enc = undefined; }
            this._h["content-length"] = ["Content-Length", b.length];
        }
        return SP.end.call(this, b, enc, cb);
    };
    Response.prototype.setTimeout = function (ms, cb) { this.socket.setTimeout(ms, cb); return this; };
    Response.prototype._gone = function () { if (!this._answered) this.socket.destroy(); };
    function serve(server, s) {
        var req = null, res = null, r;
        s._rests = true;
        s.on("error", function () {});
        r = new Reader({
            head: function (l) {
                var m = /^(\S+)\s+(\S+)(?:\s+HTTP\/(\d\.\d))?$/.exec(l[0]);
                if (!m) { s.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n"); r.off = true; return undefined; }
                s._rests = false;
                req = new Message(s); req.method = m[1]; req.url = m[2]; req.httpVersion = m[3] || "1.0";
                headersOf(l.slice(1), req);
                req._ask = function () { if (s._flow === false) s.resume(); };
                res = new Response(req, s);
                var c = req.headers.connection || "", mine = res, asked = req;
                res._stay = req.httpVersion === "1.1" ? !/\bclose\b/i.test(c) : /keep-alive/i.test(c);
                res._sent = function () {
                    mine._answered = true;
                    if (!asked.complete) asked.resume();                    // what the page still sends of its request: read, for the next one
                    if (!mine._stay) s.end(); else { s._rests = true; if (!server.listening && !server._id) s.destroy(); }
                    soon(function () { if (!mine.destroyed) { mine.destroyed = true; mine.emit("close"); } });
                    if (r.held) { var h = r.held; r.held = null; r.off = false; r.add(h); }
                };
                if (/100-continue/i.test(req.headers.expect || "")) s.write("HTTP/1.1 100 Continue\r\n\r\n");
                var n = lengthOf(req.headers);
                setImmediate(function () { if (!s.destroyed) server.emit("request", asked, mine); });
                return n === null ? "none" : n;
            },
            body: function (b) { if (!req.push(Buffer.from(b)) && req._flow !== null) s.pause(); },
            done: function () { req.complete = true; req.push(null); },
            bad: function () { s.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n"); r.off = true; }
        });
        s.on("data", function (b) {
            // a second request before the first one's answer: it waits its turn
            if (r.mode === "head" && res && !res._answered) { r.held = r.held ? Buffer.concat([r.held, b]) : Buffer.from(b); return; }
            r.add(b);
        });
        s.on("end", function () { if (!res || res._answered) s.end(); else s.destroy(); });        // who asked has left
        s.on("close", function () {
            if (!res || res._answered) return;
            res._answered = true;
            if (!req.complete) { req.aborted = true; req.emit("aborted"); req.destroy(coded("ECONNRESET", "aborted")); } else req.destroy();
            if (!res.destroyed) { res.destroyed = true; res.writable = false; res._out = []; soon(function () { res.emit("close"); }); }
        });
    }
    function createServer(o, f) { var s = new Server(); f = typeof o === "function" ? o : f; if (f) s.on("request", f); s.on("connection", function (c) { serve(s, c); }); return s; }

    /* ----- a request to a server ----- */
    function Request(tls, o, cb) {
        Outgoing.call(this);
        var me = this, h = o.headers || {}, k;
        this._quiet = false;
        this.method = (o.method || "GET").toUpperCase(); this.path = o.path || "/"; this.host = o.hostname || o.host || "localhost"; this.aborted = false;
        if (/[^\x21-\xff]/.test(this.path)) throw coded("ERR_UNESCAPED_CHARACTERS", "Request path contains unescaped characters");
        for (k in h) if (h[k] !== undefined) this.setHeader(k, h[k]);
        var port = +o.port || (tls ? 443 : 80), bare = String(this.host).replace(/^\[|\]$/g, "");
        if (!this.hasHeader("host")) this.setHeader("Host", (isIP(bare) === 6 ? "[" + bare + "]" : bare) + (port === (tls ? 443 : 80) ? "" : ":" + port));
        if (o.auth && !this.hasHeader("authorization")) this.setHeader("Authorization", "Basic " + Buffer.from(o.auth).toString("base64"));
        if (!this.hasHeader("connection")) this.setHeader("Connection", "close");
        if (cb) this.once("response", cb);
        var s = this.socket = this.connection = new Socket(), res = null, r;
        this._high = HIGH;
        r = new Reader({
            head: function (l) {
                var m = /^HTTP\/(\d\.\d)\s+(\d+)\s*(.*)$/.exec(l[0]) || /^(ICY)\s+(\d+)\s*(.*)$/.exec(l[0]);       // (ICY: old radio servers)
                if (!m) { r.off = true; me.destroy(coded("HPE_INVALID_CONSTANT", "Parse Error: Expected HTTP/")); return undefined; }
                if (m[2].charAt(0) === "1" && m[2] !== "101") { r.skip = true; return "none"; }
                res = me.res = new Message(s); res.httpVersion = m[1]; res.statusCode = +m[2]; res.statusMessage = m[3]; res.req = me;
                headersOf(l.slice(1), res);
                res._ask = function () { if (s._flow === false && !s.destroyed) s.resume(); };
                res._gone = function () { me._finish(); };
                var n = me.method === "HEAD" || res.statusCode === 204 || res.statusCode === 304 ? "none" : lengthOf(res.headers);
                // told a moment later, as Node: who asked has kept what http.get gave back
                var a = res;
                if (!me.emit("response", a)) a.resume();
                return n === null ? "close" : n;
            },
            body: function (b) { if (!res.destroyed && !res.push(b)) s.pause(); },
            done: function () { if (r.skip) { r.skip = false; return; } r.off = true; res.complete = true; res.push(null); if (s._flow === false) s.resume(); },
            bad: function (t, c) { r.off = true; var e = coded(c, "Parse Error: " + t); if (res) res.destroy(e); else me.destroy(e); }
        });
        s.on("data", function (b) { r.add(b); });
        s.on("timeout", function () { me.emit("timeout"); });
        s.on("error", function (e) { me._broke = e; });
        s.on("connect", function () { me._open = true; me.emit("socket", s); if (me._wait) { var w = me._wait; me._wait = null; w(); } });
        s.on("end", function () { if (res && r.mode === "close") { r.off = true; res.complete = true; res.push(null); } else s.destroy(); });
        s.on("close", function () {
            var e = me._broke || coded("ECONNRESET", res ? "aborted" : "socket hang up");
            if (!res) { if (!me.destroyed) me.destroy(e); return; }
            if (!res.complete && !res.destroyed) { res.aborted = true; me.aborted = true; res.emit("aborted"); res.destroy(e); }
        });
        // (after this turn: a refusal is told to a request whose owner already listens)
        s.connect({ host: bare, port: port, tls: tls, rejectUnauthorized: o.rejectUnauthorized, servername: o.servername || (tls && !isIP(bare) ? bare : ""), family: o.family });
        if (o.timeout) this.setTimeout(o.timeout);
    }
    inherits(Request, Outgoing);
    var RP = Request.prototype;
    RP._head = function () {
        if (this.headersSent) return "";
        if (!this.hasHeader("content-length") && !this.hasHeader("transfer-encoding") && !/^(GET|HEAD|DELETE|OPTIONS)$/.test(this.method)) {
            if (this.writableEnded && this._out.length === 0) this._h["content-length"] = ["Content-Length", this.writableLength];
            else { this._h["transfer-encoding"] = ["Transfer-Encoding", "chunked"]; this._chunks = true; }
        }
        this.headersSent = true;
        return this.method + " " + this.path + " HTTP/1.1\r\n" + this._lines() + "\r\n";
    };
    RP._send = function () { var me = this; if (!this._open && !this.destroyed) { this._wait = function () { me._send(); }; return; } SP._send.call(this); };
    RP.setTimeout = function (ms, cb) { if (cb) this.once("timeout", cb); this.socket.setTimeout(ms); return this; };
    RP.abort = function () { this.aborted = true; this.destroy(); };
    RP._finish = function () { if (!this.socket.destroyed) this.socket.destroy(); };
    RP.destroy = function (e) {
        if (this.destroyed) return this;
        var me = this, res = this.res;
        this.destroyed = true; this._out = []; this._wait = null;
        this.socket.destroy();
        if (res) { if (!res.complete && !res.destroyed) { res.aborted = true; res.emit("aborted"); res.destroy(e || coded("ECONNRESET", "aborted")); } }
        else e = e || coded("ECONNRESET", "socket hang up");
        soon(function () { if (e && !res) me.emit("error", e); me.emit("close"); });
        return this;
    };
    RP.setNoDelay = RP.setSocketKeepAlive = function () { return this; };
    RP.flushHeaders = function () {};
    function client(tls) {
        function request(u, o, cb) {
            if (typeof u === "string" || u instanceof URL) { var p = parse(String(u)); if (typeof o === "function") { cb = o; o = {}; } o = Object.assign({ hostname: p.hostname, port: p.port, path: p.path, auth: p.auth || undefined, protocol: p.protocol }, o); }
            else { cb = o; o = u; }
            if (o.protocol && o.protocol !== (tls ? "https:" : "http:")) throw coded("ERR_INVALID_PROTOCOL", "Protocol \"" + o.protocol + "\" not supported. Expected \"" + (tls ? "https:" : "http:") + "\"");
            return new Request(tls, o, cb);
        }
        function Agent() {}
        return { request: request, get: function (u, o, cb) { var r = request(u, o, cb); r.end(); return r; }, createServer: createServer, Server: Server, Agent: Agent, globalAgent: new Agent(), STATUS_CODES: STATUS };
    }
    mods.http = client(false); mods.https = client(true);

    /* ---------- process, console, require ---------- */
    var P = mods.process = global.process = new EventEmitter();
    P.env = Object.assign({ HOME: DATA }, vars.env || {}); P.platform = "tvos"; P.version = "v18.0.0"; P.versions = { node: "18.0.0" }; P.pid = 1; P.argv = ["node"]; P.arch = "arm64";
    P.cwd = function () { return N.folder; };
    P.exit = function () {};                                             // an app has one process: its helper never ends it
    P.nextTick = soon;
    P.uptime = (function (t) { return function () { return (Date.now() - t) / 1000; }; })(Date.now());
    P.hrtime = function (b) { var t = Date.now(), s = [Math.floor(t / 1000), (t % 1000) * 1e6]; return b ? [s[0] - b[0] - (s[1] < b[1] ? 1 : 0), (s[1] - b[1] + 1e9) % 1e9] : s; };
    P.memoryUsage = function () { return { rss: 0, heapTotal: 0, heapUsed: 0, external: 0 }; };
    function line(a) { return rest(a, 0).map(function (x) { return typeof x === "string" ? x : x instanceof Error ? x + "\n" + x.stack : JSON.stringify(x); }).join(" "); }
    global.console = {}; ["log", "info", "warn", "error", "debug"].forEach(function (k) { global.console[k] = function () { N.log(line(arguments)); }; });
    mods.constants = O; mods.util = { inherits: inherits };
    var files = {};
    function require(n) {
        n = String(n).replace(/^node:/, "");
        if (Object.prototype.hasOwnProperty.call(mods, n)) return mods[n];
        var f = n.replace(/^.*\//, "");
        if (files[f]) return files[f].exports;
        throw coded("MODULE_NOT_FOUND", "Cannot find module '" + n + "'");
    }
    require.cache = {}; require.resolve = function (n) { return n; };
    Object.keys(vars).forEach(function (k) { if (k !== "env") global[k] = vars[k]; });
    // called by APLNode.m for each file of the helper, in its order
    global.runModule = function (name, fn) {
        var m = files[name] = { exports: {}, id: name };
        fn.call(m.exports, m.exports, require, m, N.folder + "/" + name, N.folder);
    };
})();
