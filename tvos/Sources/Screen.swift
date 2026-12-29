import UIKit

/* The whole screen: the videos under, the page over them, the remote on top. */
final class Screen: UIViewController {
    let player = Player(), now = NowPlaying()
    private(set) var tiles: Tiles!, typing: Typing!
    private var web: APLWeb!, bridge: Bridge!, pad = Pad()
    private var stops: [Date] = []

    /// What must have the focus for the remote's keys to come here; it draws nothing.
    private final class Pad: UIView { override var canBecomeFocused: Bool { true } }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        view.addSubview(player.view)
        tiles = Tiles(stage: view, main: player.view)
        typing = Typing(in: view)
        bridge = Bridge(self)
        player.place(0, 0, 1920, 1080)
        player.event = { [weak self] n, v in self?.tell(n, v) }
        player.busy = { [weak self] _ in self?.lamp() }
        tiles.failed = { [weak self] i, w in say("tile \(i): \(w)"); self?.tell("mverror", ["i": i, "why": w]) }
        tiles.changed = { [weak self] in self?.lamp() }
        typing.typed = { [weak self] v in self?.web.run("window.__aplTyped&&__aplTyped(\(json(v)))") }
        typing.ended = { [weak self] v in self?.web.run("window.__aplTypeEnd&&__aplTypeEnd(true,\(json(v)))"); self?.setNeedsFocusUpdate() }
        now.pressed = { [weak self] n, a in self?.web.run("window.TV&&TV.mediaSession&&TV.mediaSession.native&&TV.mediaSession.native(\(json(n)),\(json(a)))") }
        makePage()
        pad.frame = view.bounds
        view.addSubview(pad)
        let pan = UIPanGestureRecognizer(target: self, action: #selector(swiped))
        pan.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.indirect.rawValue)]
        pad.addGestureRecognizer(pan)
        #if DEBUG
        Drive.start(self)
        #endif
    }
    override var preferredFocusEnvironments: [UIFocusEnvironment] { [pad] }

    // MARK: the page

    private func makePage() {
        let res = Bundle.main.resourceURL!, app = res.appendingPathComponent("app")
        let js = (try? String(contentsOf: res.appendingPathComponent("page/bridge.js"), encoding: .utf8)) ?? ""
        let store = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("page")
        web = APLWeb(script: "window.APLTVOS=\(bridge.info);\n" + js, store: store)
        guard let v = web.view else { sorry(); return }
        web.asked = { [weak self] n, a in self?.bridge.answer(n, a) }
        web.failed = { w in say("the page did not open: \(w)") }
        web.died = { [weak self] in self?.pageGone() }
        v.frame = CGRect(x: 0, y: 0, width: 1920, height: 1080)
        view.insertSubview(v, aboveSubview: player.view)
        web.open(app.appendingPathComponent("index.html"), folder: app)
    }
    /* tvOS stopped the page's process (memory): a new page, as MainActivity.pageGone. Four times in two minutes: something
       the app cannot get over by itself. */
    private func pageGone() {
        say("the page's process stopped")
        player.close(); tiles.stopAll()
        stops = stops.filter { Date().timeIntervalSince($0) < 120 } + [Date()]
        if stops.count > 3 { quit(); return }
        // (WebKit gives bridge.js again to the page it loads)
        web.reload()
    }
    private func tell(_ name: String, _ v: Any?) { web.run("window.__aplEvent&&__aplEvent('\(name)',\(json(v)))") }

    private func sorry() {
        let l = UILabel(frame: CGRect(x: 260, y: 340, width: 1400, height: 400))
        l.numberOfLines = 0; l.textAlignment = .center; l.textColor = .white; l.font = .systemFont(ofSize: 42, weight: .medium)
        l.text = "APL TV can't show its page: this version of tvOS doesn't let it use WebKit.\n\ntvOS \(UIDevice.current.systemVersion), APL TV \(Bridge.version)"
        view.addSubview(l)
    }

    // MARK: on and off the screen

    /// The Apple TV's own screen saver waits while a video plays.
    private func lamp() { UIApplication.shared.isIdleTimerDisabled = player.playing || tiles.any }

    func left() {
        web.run("window.__aplKeep&&__aplKeep()")
        letGo()
        player.suspend(); tiles.suspend()
    }
    func back() {
        Helper.shared.back()
        tiles.restore()
        // the page restores the main video itself (js/player.js): live again after a while away, else where it was
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.player.restore() }
    }
    func hide() { UIApplication.shared.perform(NSSelectorFromString("suspend")) }
    func quit() {
        player.close(); tiles.stopAll()
        web.run("window.__aplKeep&&__aplKeep()")
        hide()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { exit(0) }
    }

    // MARK: the remote

    private static let keys: [UIPress.PressType: Int] = [.upArrow: 38, .downArrow: 40, .leftArrow: 37, .rightArrow: 39, .select: 13, .menu: 10009, .playPause: 10252, .pageUp: 427, .pageDown: 428]
    /// A keyboard: the arrows, Return, Escape, the digits (a channel's number), space, page up and down.
    private static let typed: [UIKeyboardHIDUsage: Int] = {
        var m: [UIKeyboardHIDUsage: Int] = [.keyboardUpArrow: 38, .keyboardDownArrow: 40, .keyboardLeftArrow: 37, .keyboardRightArrow: 39, .keyboardReturnOrEnter: 13, .keypadEnter: 13,
                                            .keyboardEscape: 10009, .keyboardDeleteOrBackspace: 10009, .keyboardSpacebar: 10252, .keyboardPageUp: 427, .keyboardPageDown: 428, .keyboard0: 48, .keypad0: 48]
        for i in 0..<9 {
            if let a = UIKeyboardHIDUsage(rawValue: UIKeyboardHIDUsage.keyboard1.rawValue + i) { m[a] = 49 + i }
            if let b = UIKeyboardHIDUsage(rawValue: UIKeyboardHIDUsage.keypad1.rawValue + i) { m[b] = 49 + i }
        }
        return m
    }()
    private var held: [Int: Timer] = [:], pressAt = Date.distantPast

    func key(_ down: Bool, _ code: Int, again: Bool = false) { web.run("window.__aplKey&&__aplKey('\(down ? "keydown" : "keyup")',\(code),\(again))") }
    private func code(_ p: UIPress) -> Int? { p.key.flatMap { Screen.typed[$0.keyCode] } ?? Screen.keys[p.type] }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        var rest = presses
        for p in presses {
            guard let c = code(p) else { continue }
            rest.remove(p)
            pressAt = Date()
            if c == 10252 { now.keyAt = Date() }
            guard held[c] == nil else { continue }
            key(true, c)
            // held: the same key again and again, as a TV's remote does
            let t = Timer(timeInterval: 0.11, repeats: true) { [weak self] _ in self?.key(true, c, again: true) }
            t.fireDate = Date(timeIntervalSinceNow: 0.45)
            RunLoop.main.add(t, forMode: .common)
            held[c] = t
        }
        if !rest.isEmpty { super.pressesBegan(rest, with: event) }
    }
    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) { let r = lifted(presses); if !r.isEmpty { super.pressesEnded(r, with: event) } }
    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) { let r = lifted(presses); if !r.isEmpty { super.pressesCancelled(r, with: event) } }
    private func lifted(_ presses: Set<UIPress>) -> Set<UIPress> {
        var rest = presses
        for p in presses { if let c = code(p) { rest.remove(p); if let t = held.removeValue(forKey: c) { t.invalidate(); key(false, c) } } }
        return rest
    }
    private func letGo() { for (c, t) in held { t.invalidate(); key(false, c) }; held = [:] }

    /* A finger on the remote: one step for a short swipe, more for a long one, always along one line. */
    private var from = CGPoint.zero, across: Bool?, steps = 0
    @objc private func swiped(_ g: UIPanGestureRecognizer) {
        let t = g.translation(in: pad)
        switch g.state {
        case .began: from = .zero; across = nil; steps = 0
        case .changed:
            // (a finger that rests while it clicks is not a swipe)
            guard Date().timeIntervalSince(pressAt) > 0.25, held.isEmpty else { from = t; return }
            let d = CGPoint(x: t.x - from.x, y: t.y - from.y)
            if across == nil, max(abs(d.x), abs(d.y)) > 90 { across = abs(d.x) > abs(d.y) }
            guard let across else { return }
            let far = across ? d.x : d.y, need: CGFloat = (steps == 0 ? 150 : 330) * (across ? 1 : 0.8)
            guard abs(far) >= need else { return }
            from = t; steps += 1
            let c = across ? (far > 0 ? 39 : 37) : (far > 0 ? 40 : 38)
            key(true, c); key(false, c)
        default: break
        }
    }

    // MARK: for the tests
    func run(_ js: String, _ done: @escaping (Any?, Error?) -> Void) { web.run(js) { done($0, $1) } }
}

#if DEBUG
/* Development builds: the file named by APLTV_DRIVE is read as it grows, a line at a time: "key 40",
   "js <code>". What each answers goes to <the file>.out. (tvos/tests/drive.py) */
enum Drive {
    private static var done = 0, timer: Timer?
    static func start(_ s: Screen) {
        guard let path = ProcessInfo.processInfo.environment["APLTV_DRIVE"] else { return }
        timer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak s] _ in
            guard let s, let text = try? String(contentsOfFile: path, encoding: .utf8) else { return }
            let lines = text.components(separatedBy: "\n").dropLast()
            guard lines.count > done else { return }
            let l = lines[done], n = done; done += 1
            let p = l.split(separator: " ", maxSplits: 1).map(String.init)
            guard p.count == 2 else { return }
            func out(_ v: Any?, _ e: Error?) {
                let t = e.map { "error \(($0 as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? $0)" } ?? json(v)
                if let h = FileHandle(forWritingAtPath: path + ".out") { h.seekToEndOfFile(); h.write(Data("\(n) \(t)\n".utf8)); try? h.close() }
            }
            if p[0] == "js" { s.run(p[1], out) }
            else if p[0] == "key", let c = Int(p[1]) { s.key(true, c); s.key(false, c); out("ok", nil) }
        }
    }
}
#endif
