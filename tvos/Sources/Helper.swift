import Foundation

/* The helper of APL TV: app/service/service.js as it is on a Samsung or LG TV, on JavaScriptCore (APLNode.m, helper/node.js),
   and helper/live.js, which gives AVPlayer as HLS what it cannot open by itself. */
final class Helper {
    static let shared = Helper()
    private var node: APLNode?
    private(set) var port = 8765

    private var folder: URL { Bundle.main.resourceURL!.appendingPathComponent("helper") }
    /// Caches: the only place an Apple TV lets an app write in. What is there is fetched again when tvOS has emptied it.
    static let data = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("helper")

    func start() {
        guard node == nil else { wake(); return }
        let d = Helper.data
        for f in ["tmp", "guides", "rec"] { try? FileManager.default.createDirectory(at: d.appendingPathComponent(f), withIntermediateDirectories: true) }
        let n = APLNode(folder: folder.path, data: d.path) { say("helper: \($0)") }
        node = n
        n.start(["service.js", "live.js"], vars: ["APLTV_PLATFORM": "iOS", "APLTV_TMP": d.appendingPathComponent("tmp").path])
        readPort()
    }
    private func readPort() {
        node?.run("global.APLLive ? APLLive.port() : 0") { v in
            let p = Int(Double(v ?? "") ?? 0)
            DispatchQueue.main.async { if p > 0 { self.port = p } }
        }
    }
    /// The helper stops by itself after 15 minutes without a question (as on a TV): awake again.
    func wake() { node?.run("APLLive.wake()", done: nil); DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.readPort() } }

    /// Back on the screen: tvOS may have closed what listened while the app was away.
    func back() {
        wake()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
            self.get("http://127.0.0.1:8775/ios/ping", wait: 2) { ok in
                if ok != nil { return }
                say("the helper no longer answers: its ports opened again")
                self.node?.run("APLTV_RELISTEN()", done: nil)
            }
        }
    }

    /// What is at this address, as AVPlayer can open it (helper/live.js). Called back on the main thread.
    struct Opened { var kind = "no", url = "", why = "", noAudio = "", stream = "", base = "", subs: [[String: Any]] = [] }
    @discardableResult
    func open(_ u: String, ua: String, done: @escaping (Opened) -> Void) -> URLSessionTask? {
        var c = URLComponents(string: "http://127.0.0.1:8775/ios/open")!
        c.percentEncodedQuery = "u=\(Helper.esc(u))&ua=\(Helper.esc(ua))"
        return get(c.url!.absoluteString, wait: 40) { r in
            var o = Opened()
            guard let r else { o.why = "the helper does not answer"; done(o); return }
            o.kind = r["kind"] as? String ?? "no"
            o.url = r["hls"] as? String ?? r["url"] as? String ?? u
            o.why = r["why"] as? String ?? ""
            o.noAudio = r["noAudio"] as? String ?? ""
            o.subs = r["subs"] as? [[String: Any]] ?? []
            if o.kind == "ts" { o.stream = o.url.components(separatedBy: "/ios/ts/").last?.components(separatedBy: "/").first ?? "" }
            if o.kind == "mkv", let i = o.url.range(of: "/", options: .backwards) { o.base = String(o.url[..<i.lowerBound]) }
            done(o)
        }
    }
    /// The provider's connection is given back at once (many accounts allow only one).
    func close(_ o: Opened) {
        if !o.stream.isEmpty { node?.run("APLLive.close('\(o.stream.filter(\.isNumber))')", done: nil) }
        if !o.base.isEmpty, let i = o.base.range(of: "/mk/") { get("\(o.base[..<i.lowerBound])/mk/close?id=\(Helper.esc(String(o.base[i.upperBound...])))", wait: 3) { _ in } }
    }

    static func esc(_ s: String) -> String { s.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "" }
    private let session: URLSession = { let c = URLSessionConfiguration.ephemeral; c.connectionProxyDictionary = [:]; c.httpMaximumConnectionsPerHost = 8; return URLSession(configuration: c) }()
    @discardableResult
    func get(_ u: String, wait: TimeInterval, _ done: @escaping ([String: Any]?) -> Void) -> URLSessionTask? {
        guard let url = URL(string: u) else { done(nil); return nil }
        let t = session.dataTask(with: URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: wait)) { d, _, e in
            if (e as? URLError)?.code == .cancelled { return }
            let o = d.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            DispatchQueue.main.async { done(o) }
        }
        t.resume()
        return t
    }
}
