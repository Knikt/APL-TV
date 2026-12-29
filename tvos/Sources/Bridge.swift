import UIKit

/* APLAndroid's calls, answered for an Apple TV (page/bridge.js). A name is here only when it does something: the page looks
   for each one before it uses it. */
final class Bridge {
    typealias Args = [Any]
    private(set) var calls: [String: (Args) -> Any?] = [:]
    private unowned let screen: Screen
    init(_ s: Screen) { screen = s; fill() }

    func answer(_ name: String, _ text: String) -> String? {
        guard let f = calls[name] else { return nil }
        let a = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? Args ?? []
        return f(a).map { json($0) }
    }
    private func fill() {
        let p = screen.player, t: Tiles = screen.tiles, s = screen
        func n(_ a: Args, _ i: Int) -> Double { i < a.count ? (a[i] as? NSNumber)?.doubleValue ?? Double(a[i] as? String ?? "") ?? 0 : 0 }
        func k(_ a: Args, _ i: Int) -> Int { let d = n(a, i); return abs(d) < 1e15 ? Int(d) : 0 }
        func w(_ a: Args, _ i: Int) -> String { i < a.count ? a[i] as? String ?? (a[i] is NSNull ? "" : "\(a[i])") : "" }
        func b(_ a: Args, _ i: Int) -> Bool { i < a.count ? (a[i] as? NSNumber)?.boolValue ?? false : false }
        func r(_ a: Args) -> CGRect { CGRect(x: n(a, 2), y: n(a, 3), width: n(a, 4), height: n(a, 5)) }
        func on(_ name: String, _ f: @escaping (Args) -> Void) { calls[name] = { f($0); return nil } }

        on("open") { p.open(w($0, 0)) }; on("prepare") { _ in p.prepare() }; on("play") { _ in p.play() }; on("pause") { _ in p.pause() }
        on("stop") { _ in p.stop() }; on("close") { _ in p.close() }; on("seek") { p.seek(n($0, 0), k($0, 1)) }
        on("rect") { p.place(n($0, 0), n($0, 1), n($0, 2), n($0, 3)) }; on("method") { p.method(w($0, 0)) }
        on("select") { p.select(w($0, 0), k($0, 1)) }; on("subtitles") { p.subtitles(b($0, 0)) }; on("property") { p.property(w($0, 0), w($0, 1)) }
        on("suspend") { _ in p.suspend() }; on("restore") { _ in p.restore() }
        on("volume") { p.volume(n($0, 0)) }; on("audioFxLevel") { p.fxLevel(n($0, 0)) }
        on("snapshot") { p.snapshot(k($0, 0)) }; on("selectVideo") { p.selectVideo(k($0, 0)) }; on("matchRate") { p.match(b($0, 0)) }
        calls["duration"] = { _ in p.duration }; calls["position"] = { _ in p.position }
        // (these answer with JSON in a text, as Android's do)
        calls["tracks"] = { _ in json(p.tracks) }; calls["current"] = { _ in json(p.current) }
        calls["stats"] = { _ in json(p.stats) }; calls["videoTracks"] = { _ in json(p.videoTracks) }
        calls["canMatchRate"] = { _ in Player.canMatch }

        on("mvPlay") { t.play(k($0, 0), w($0, 1), r($0)) }; on("mvPlayAt") { t.play(k($0, 0), w($0, 1), r($0), start: n($0, 6)) }
        on("mvPlace") { t.place(k($0, 0), CGRect(x: n($0, 1), y: n($0, 2), width: n($0, 3), height: n($0, 4))) }
        on("mvTop") { t.top(k($0, 0), b($0, 1)) }; on("mvPause") { t.hold(k($0, 0), b($0, 1)) }; on("mvSeek") { t.seek(k($0, 0), n($0, 1)) }
        on("mvVolume") { t.volume(k($0, 0), b($0, 1)) }; on("mvStop") { t.stop(k($0, 0)) }
        calls["mvPos"] = { t.position(k($0, 0)) }; calls["mvDur"] = { t.duration(k($0, 0)) }

        on("exit") { _ in s.quit() }; on("background") { _ in s.hide() }
        on("startHelper") { _ in Helper.shared.start() }; calls["helperPort"] = { _ in Helper.shared.port }
        on("nowPlaying") { s.now.update(w($0, 0)) }
        on("typeText") { s.typing.start(w($0, 0), kind: w($0, 1)) }; on("typeEnd") { _ in s.typing.stop() }
        on("editing") { _ in }
        on("keepWrite") { if let o = $0.first as? [String: Any] { Keep.write(o.compactMapValues { $0 as? String }) } }
        calls["keepRead"] = { _ in Keep.read() }
        calls["memory"] = { _ in
            let total = Int(ProcessInfo.processInfo.physicalMemory >> 20)
            return json(["total": total, "free": Int(os_proc_available_memory() >> 20), "small": total < 2500])     // an Apple TV HD: 2 GB
        }
    }

    // MARK: what is told once, with page/bridge.js

    static var machine: String {
        #if targetEnvironment(simulator)
        return ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? "AppleTV"
        #else
        var u = utsname(); uname(&u)
        return withUnsafeBytes(of: &u.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        #endif
    }
    static let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
    var info: String {
        let hd = Bridge.machine == "AppleTV5,3"
        return json(["calls": Array(calls.keys), "model": hd ? "Apple TV HD" : "Apple TV 4K", "version": Bridge.version, "uhd": !hd, "kept": Keep.any])
    }
}
