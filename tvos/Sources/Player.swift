import AVFoundation
import AVKit
import UIKit

final class VideoView: UIView {
    override class var layerClass: AnyClass { AVPlayerLayer.self }
    var video: AVPlayerLayer { layer as! AVPlayerLayer }
    override init(frame: CGRect) { super.init(frame: frame); isUserInteractionEnabled = false }
    required init?(coder: NSCoder) { fatalError() }
}

/* An address as an item AVPlayer can play: opened by itself when it can, else through helper/live.js. */
enum Item {
    static let agent = "APL TV (iOS)"
    private static let certs = Certs(), queue = DispatchQueue(label: "certs")
    static func make(_ o: Helper.Opened, ua: String) -> AVPlayerItem? {
        guard let u = URL(string: o.url) ?? URL(string: o.url.addingPercentEncoding(withAllowedCharacters: .urlFragmentAllowed) ?? "") else { return nil }
        let a = AVURLAsset(url: u, options: [AVURLAssetHTTPUserAgentKey: ua.isEmpty ? agent : ua])
        a.resourceLoader.setDelegate(certs, queue: queue)
        return AVPlayerItem(asset: a)
    }
    /* A provider's certificate that is not in order is let in, as for its list and on the other screens (service.js,
       android Tls.java): only for the video's own requests, which carry nothing but its address. */
    private final class Certs: NSObject, AVAssetResourceLoaderDelegate {
        func resourceLoader(_ l: AVAssetResourceLoader, shouldWaitForResponseTo c: URLAuthenticationChallenge) -> Bool {
            guard c.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust, let t = c.protectionSpace.serverTrust else { return false }
            c.sender?.use(URLCredential(trust: t), for: c)
            return true
        }
    }

    /* Why it failed, in the words js/player.js knows of an iPhone (refusedConn): the network's errors are CONNECTION_FAILED,
       a format this device has no player for NOT_SUPPORTED; then the errors' own names, and the server's answer. */
    static func why(_ item: AVPlayerItem?, _ error: Error?) -> String {
        var parts: [String] = [], e = (error ?? item?.error) as NSError?, codes: Set<Int> = [], net = false
        while let x = e, parts.count < 4 {
            parts.append("\(x.domain) \(x.code)")
            codes.insert(x.code)
            if x.domain == NSURLErrorDomain { net = true }
            e = x.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        let log = item?.errorLog()?.events.last
        if let l = log { parts.append("\(l.errorDomain) \(l.errorStatusCode)") }
        let said = parts.joined(separator: " ") + " " + (log?.errorComment ?? "")
        var http = ""
        if let r = said.range(of: #"HTTP (\d{3})"#, options: .regularExpression) ?? said.range(of: #"\b[45]\d\d\b(?=:)"#, options: .regularExpression) { http = String(said[r]).filter(\.isNumber) }
        else if codes.contains(-12938) { http = "404" } else if codes.contains(-12660) || codes.contains(-1102) { http = "403" }
        // (1718449215: "fmt?", HEVC in MPEG-TS)
        let format = !codes.isDisjoint(with: [-11828, -11833, -11821, -11848, -12906, -12910, -12911, 1718449215]) && http.isEmpty && !net
        return (http.isEmpty ? "" : "HTTP \(http) ") + (format ? "NOT_SUPPORTED " : "CONNECTION_FAILED ") + parts.joined(separator: " ")
    }
    static func four(_ c: FourCharCode) -> String {
        let s = String(decoding: [24, 16, 8, 0].map { UInt8(truncatingIfNeeded: c >> $0) }, as: UTF8.self).trimmingCharacters(in: .whitespaces)
        return s == "aac" ? "mp4a.40.2" : s == "mp4a" ? "mp4a.40.2" : s
    }
}

/* The main video: the calls of Samsung's AVPlay (js/android.js), the same ones as android's Player.java. All of it on the
   main thread: the page waits for each call's answer, so what it asks next finds this one done. */
final class Player: NSObject {
    let view = VideoView()
    private let player = AVPlayer()
    private var item: AVPlayerItem?
    private var opened = Helper.Opened()
    private var opening: URLSessionTask?
    private var turn = 0
    private var url = "", agent = "", speed: Float = 1, buffer = 0.0
    private var prepared = false, wanted = false, waiting = false, over = false
    private var muted = false, level: Float = 1, gain: Float = 1
    private var fromStart = false, airFrom = 0.0, airTo = 0.0, lead = 0.0
    private var suspended = false, wasPlaying = false
    private var watch: [NSKeyValueObservation] = [], notes: [NSObjectProtocol] = []
    private var tick: Timer?, cueTimer: Any?
    private var rateMatch = false
    /// The page's coordinates: 1920 x 1080, an Apple TV's own points.
    private var rect = CGRect(x: 0, y: 0, width: 1920, height: 1080)

    var event: ((String, Any?) -> Void)?
    var busy: ((Bool) -> Void)?                       // a video plays, or no more: the screen stays on, or not
    var playing: Bool { wanted && !url.isEmpty && !suspended }

    override init() {
        super.init()
        view.video.player = player
        view.isHidden = true
        player.appliesMediaSelectionCriteriaAutomatically = false
        player.allowsExternalPlayback = false
        watch.append(player.observe(\.timeControlStatus) { [weak self] p, _ in DispatchQueue.main.async { self?.moved() } })
        tick = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in self?.ticked() }
        cueTimer = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 10), queue: .main) { [weak self] _ in self?.cueNow() }
    }

    // MARK: AVPlay's calls

    func open(_ u: String) {
        clear()
        url = u; agent = ""; speed = 1; buffer = 0
        fromStart = false; airFrom = 0; airTo = 0; lead = 0
        wanted = false; over = false; suspended = false; textOn = true
        view.isHidden = false
    }
    func prepare() {
        let my = turn, u = url
        guard !u.isEmpty else { return }
        opening = Helper.shared.open(u, ua: agent) { [weak self] o in
            guard let self, self.turn == my else { Helper.shared.close(o); return }
            self.opened = o
            guard o.kind != "no", let i = Item.make(o, ua: self.agent) else { self.failed(Player.refusal(o.why)); return }
            self.take(i)
        }
    }
    /// What live.js could not open, in the page's words.
    static func refusal(_ w: String) -> String {
        if w.hasPrefix("HTTP ") { return w }
        if ["avi", "flv", "page"].contains(w) { return w == "page" ? "CONNECTION_FAILED a page, not a video" : "NOT_SUPPORTED \(w.uppercased())" }
        if w.hasPrefix("MKV") || w.hasPrefix("mkv") { return "NOT_SUPPORTED \(w)" }
        return "CONNECTION_FAILED \(w)"
    }
    private func take(_ i: AVPlayerItem) {
        item = i
        if buffer > 0 { i.preferredForwardBufferDuration = buffer }
        i.audioTimePitchAlgorithm = .timeDomain
        let texts = AVPlayerItemLegibleOutput(mediaSubtypesForNativeRepresentation: [])
        texts.suppressesPlayerRendering = true            // the page draws them (its own size and place)
        texts.setDelegate(self, queue: .main)
        i.add(texts)
        watch.append(i.observe(\.status) { [weak self] i, _ in DispatchQueue.main.async { self?.status(i) } })
        let c = NotificationCenter.default
        notes.append(c.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: i, queue: .main) { [weak self] _ in self?.end() })
        notes.append(c.addObserver(forName: AVPlayerItem.failedToPlayToEndTimeNotification, object: i, queue: .main) { [weak self] n in
            guard let self, self.item === i else { return }
            self.failed(Item.why(i, n.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error))
        })
        player.replaceCurrentItem(with: i)
        view.isHidden = false
        volume()
    }
    private func status(_ i: AVPlayerItem) {
        guard i === item else { return }
        if i.status == .failed { failed(Item.why(i, nil)); return }
        guard i.status == .readyToPlay, !prepared else { return }
        let my = turn
        Task { @MainActor in
            await self.readChoices(i)
            guard self.turn == my, self.item === i, !self.prepared else { return }
            self.prepared = true
            if self.fromStart { self.toStart(i) }
            self.matchScreen(i)
            self.event?("prepared", nil)
            self.told()
            if self.wanted { self.go() }
        }
    }
    private func failed(_ w: String) {
        guard !url.isEmpty else { return }
        say("player: \(w)")
        event?("error", w)
    }
    private func end() {
        guard !over else { return }
        over = true; wanted = false
        busy?(false)
        event?("ended", nil)
    }
    func play() { wanted = true; over = false; if prepared { go() }; busy?(true) }
    private func go() { player.defaultRate = speed; player.play(); if speed != 1 { player.rate = speed } }
    func pause() { wanted = false; player.pause(); busy?(false) }
    func stop() { wanted = false; player.pause(); clear(); busy?(false) }
    func close() { stop(); url = ""; view.isHidden = true }
    private func clear() {
        turn += 1
        opening?.cancel(); opening = nil
        if watch.count > 1 { watch.removeSubrange(1...) }
        notes.forEach(NotificationCenter.default.removeObserver); notes = []
        if item != nil { player.replaceCurrentItem(with: nil) }
        item = nil
        Helper.shared.close(opened); opened = Helper.Opened()
        prepared = false; waiting = false; over = false; audio = nil; text = nil; textAt = -1; cues = []; cueTo = -1; cueSaid = ""; lastTime = -1; quality = -1; variants = []; summary = ""
        shot = nil
    }

    // MARK: where it is

    private var live: Bool { item.map { $0.duration.isIndefinite } ?? false }
    private var window: CMTimeRange? { item?.seekableTimeRanges.last?.timeRangeValue }
    private var origin: Double { live ? (window?.start.seconds ?? 0) + lead : 0 }
    var position: Double {
        guard prepared else { return 0 }
        let s = player.currentTime().seconds - origin
        return s.isFinite ? max(0, s * 1000) : 0
    }
    var duration: Double {
        guard let i = item, prepared else { return 0 }
        if live { return fromStart ? max(0, ((window?.duration.seconds ?? 0) - lead) * 1000) : 0 }
        let d = i.duration.seconds
        return d.isFinite ? max(0, d * 1000) : 0
    }
    /* A replay whose program is still on (FROM_START): from its beginning, not from now. When the server answers with the
       channel's own window (hours), the program's start is found in it by its clock, as in Player.java place(). */
    private func toStart(_ i: AVPlayerItem) {
        lead = 0
        guard live, let w = window else { return }
        if airFrom > 0, let now = i.currentDate() {
            let began = now.timeIntervalSince1970 - (player.currentTime().seconds - w.start.seconds)
            if airFrom / 1000 - began >= 300 { lead = airFrom / 1000 - began }
        }
        player.seek(to: CMTime(seconds: w.start.seconds + lead + 0.1, preferredTimescale: 1000), toleranceBefore: .zero, toleranceAfter: CMTime(value: 2, timescale: 1))
    }
    func seek(_ ms: Double, _ id: Int) {
        guard item != nil else { event?("seeked", id); return }
        over = false; cueTo = -1
        let t = CMTime(seconds: origin + ms / 1000, preferredTimescale: 1000), half = CMTime(value: 1, timescale: 2)
        player.seek(to: t, toleranceBefore: half, toleranceAfter: half) { [weak self] ok in
            DispatchQueue.main.async { if ok { self?.event?("seeked", id) } }
        }
    }
    private var lastTime = -1.0
    private func ticked() {
        guard prepared, item != nil else { return }
        if fromStart, airTo > airFrom, lead > 0, position > airTo - airFrom + 120_000 { player.pause(); end(); return }
        guard player.timeControlStatus == .playing else { return }
        let p = position.rounded()
        // the first picture first: the page takes the first time said for "it plays"
        if lastTime < 0, hasPicture, !view.video.isReadyForDisplay { return }
        if p != lastTime { lastTime = p; event?("time", p) }
        told()
    }
    private var hasPicture: Bool { item?.tracks.contains { $0.assetTrack?.mediaType == .video } ?? false }
    private func moved() {
        guard item != nil, prepared else { return }
        let w = player.timeControlStatus == .waitingToPlayAtSpecifiedRate
        if w != waiting { waiting = w; event?("buffering", w) }
    }

    // MARK: the picture

    func place(_ x: Double, _ y: Double, _ w: Double, _ h: Double) {
        rect = CGRect(x: x, y: y, width: w, height: h)
        CATransaction.begin(); CATransaction.setDisableActions(true)
        view.frame = rect
        CATransaction.commit()
    }
    func method(_ m: String) {
        view.video.videoGravity = m.contains("ZOOM") ? .resizeAspectFill : m.contains("FULL_SCREEN") ? .resize : .resizeAspect
    }
    /* Settings > Playback > Match Frame Rate, when tvOS's own setting (Match Content) allows it: the TV shows the video at
       its own rate and in its own range (HDR, Dolby Vision). Not for a small picture, nor for a channel, which it would hide
       a second or two at each zap. */
    static var canMatch: Bool { Player.display?.isDisplayCriteriaMatchingEnabled ?? false }
    private static var display: AVDisplayManager? { (UIApplication.shared.connectedScenes.first as? UIWindowScene)?.windows.first?.avDisplayManager }
    func match(_ on: Bool) { rateMatch = on; if !on { Player.display?.preferredDisplayCriteria = nil } }
    private func matchScreen(_ i: AVPlayerItem) {
        guard Player.canMatch, let d = Player.display else { return }
        guard rateMatch, !live, rect.width > 1900 else { d.preferredDisplayCriteria = nil; return }
        Task { @MainActor in if let c = try? await i.asset.load(.preferredDisplayCriteria), self.item === i { d.preferredDisplayCriteria = c } }
    }

    private var shot: AVPlayerItemVideoOutput?
    /// The picture on screen now, small, for a channel's card on Home (js/player.js snapshot).
    func snapshot(_ id: Int) {
        guard let i = item, prepared, hasPicture else { event?("snap", ["id": id]); return }
        let out = shot ?? AVPlayerItemVideoOutput(pixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA])
        if shot == nil { shot = out; i.add(out) }
        func look(_ left: Int) {
            guard self.item === i else { self.event?("snap", ["id": id]); return }
            let t = i.currentTime()
            if let b = out.copyPixelBuffer(forItemTime: t, itemTimeForDisplay: nil) {
                let img = CIImage(cvPixelBuffer: b), k = 384 / img.extent.width
                let small = img.transformed(by: CGAffineTransform(scaleX: k, y: k))
                DispatchQueue.global(qos: .utility).async {
                    let cg = Player.painter.createCGImage(small, from: small.extent.integral)
                    let d = cg.flatMap { UIImage(cgImage: $0).jpegData(compressionQuality: 0.72) }
                    DispatchQueue.main.async { self.event?("snap", d.map { ["id": id, "img": "data:image/jpeg;base64," + $0.base64EncodedString()] } ?? ["id": id]) }
                }
            } else if left > 0 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { look(left - 1) }; return }
            else { self.event?("snap", ["id": id]) }
            i.remove(out); self.shot = nil
        }
        look(12)
    }
    private static let painter = CIContext()

    // MARK: sound and settings

    /// (js/player.js setMuted, setLevel) 0 to 1; gain: Channel Volume (js/audiofx.js), hundredths, multiplied with it.
    func volume(_ v: Double) { level = Float(max(0, min(1, v))); volume() }
    func fxLevel(_ v: Double) { gain = Float(max(0, min(100, v))) / 100; volume() }
    private func volume() { player.volume = level * gain }
    func property(_ key: String, _ value: String) {
        switch key {
        case "USER_AGENT": agent = value
        case "SPEED": speed = max(0.25, min(4, Float(value) ?? 1)); player.defaultRate = speed; if player.rate != 0 { player.rate = speed }
        case "FROM_START":
            fromStart = true
            let p = value.split(separator: ",").compactMap { Double($0) }
            if p.count == 2 { airFrom = p[0]; airTo = p[1] }
        case "BUFFER_MS": buffer = max(0, min(20, (Double(value) ?? 0) / 1000)); item?.preferredForwardBufferDuration = buffer
        default: break
        }
    }

    // MARK: tracks

    private var audio: AVMediaSelectionGroup?, text: AVMediaSelectionGroup?
    private var texts: [AVMediaSelectionOption] = [], textAt = -1, textOn = true
    private var variants: [AVAssetVariant] = [], quality = -1, summary = ""

    @MainActor private func readChoices(_ i: AVPlayerItem) async {
        let a = try? await i.asset.loadMediaSelectionGroup(for: .audible), t = try? await i.asset.loadMediaSelectionGroup(for: .legible)
        let v = try? await (i.asset as? AVURLAsset)?.load(.variants)
        guard item === i else { return }
        audio = a; text = t
        texts = t?.options.filter { $0.mediaType != .closedCaption || $0.isPlayable } ?? []
        if let t { i.select(nil, in: t) }
        variants = (v ?? []).filter { $0.videoAttributes != nil }.sorted { ($0.peakBitRate ?? 0) < ($1.peakBitRate ?? 0) }
    }
    private func descriptions(_ type: AVMediaType) -> [CMFormatDescription] {
        (item?.tracks ?? []).filter { $0.assetTrack?.mediaType == type }.flatMap { ($0.assetTrack?.formatDescriptions ?? []) as! [CMFormatDescription] }
    }
    private func sound(_ d: CMFormatDescription) -> (codec: String, channels: Int, rate: Double) {
        let b = CMAudioFormatDescriptionGetStreamBasicDescription(d)?.pointee
        return (Item.four(CMFormatDescriptionGetMediaSubType(d)), Int(b?.mChannelsPerFrame ?? 0), b?.mSampleRate ?? 0)
    }
    private func row(_ i: Int, _ type: String, _ extra: [String: Any]) -> [String: Any] { ["index": i, "type": type, "extra_info": json(extra)] }

    private func audioRows() -> [[String: Any]] {
        let now = descriptions(.audio).first.map(sound)
        guard let g = audio, !g.options.isEmpty else {
            guard let n = now else { return [] }
            return [row(0, "AUDIO", ["language": "", "fourCC": n.codec, "channels": n.channels > 0 ? "\(n.channels)" : ""])]
        }
        let on = item?.currentMediaSelection.selectedMediaOption(in: g)
        return g.options.enumerated().map { k, o in
            var codec = o.mediaSubTypes.first.map { Item.four($0.uint32Value) } ?? "", ch = ""
            if o == on, let n = now { codec = n.codec; ch = n.channels > 0 ? "\(n.channels)" : "" }
            var x: [String: Any] = ["language": Player.lang(o.extendedLanguageTag), "fourCC": codec, "channels": ch]
            if !o.displayName.isEmpty { x["label"] = o.displayName }
            return row(k, "AUDIO", x)
        }
    }
    private static func lang(_ t: String?) -> String { t == nil || t == "und" ? "" : t! }
    private func textRows() -> [[String: Any]] {
        if !opened.subs.isEmpty {
            return opened.subs.enumerated().map { row($0, "TEXT", ["language": $1["lang"] as? String ?? "", "fourCC": "", "label": $1["name"] as? String ?? ""]) }
        }
        return texts.enumerated().map { row($0, "TEXT", ["language": Player.lang($1.extendedLanguageTag), "fourCC": "", "label": $1.displayName]) }
    }
    private func videoRow() -> [String: Any]? {
        guard let d = descriptions(.video).first else { return nil }
        let s = size(d)
        return row(0, "VIDEO", ["language": "", "fourCC": Item.four(CMFormatDescriptionGetMediaSubType(d)), "Width": s.0, "Height": s.1, "FrameRate": fps > 0 ? "\(Int(fps.rounded()))" : "", "Bit_rate": rate > 0 ? "\(Int(rate))" : ""])
    }
    // (an HLS stream's own size is the item's: its tracks can keep the first quality's)
    private func size(_ d: CMFormatDescription) -> (Int, Int) {
        let p = item?.presentationSize ?? .zero, v = CMVideoFormatDescriptionGetDimensions(d)
        return p.width > 0 && opened.kind != "file" ? (Int(p.width), Int(p.height)) : (Int(v.width), Int(v.height))
    }
    private var fps: Double {
        for t in item?.tracks ?? [] where t.assetTrack?.mediaType == .video {
            if let n = t.assetTrack?.nominalFrameRate, n > 0 { return Double(n) }
            // (measured as it plays: brought to the rate it is meant to be)
            let n = Double(t.currentVideoFrameRate)
            if n > 0 { return [23.976, 24, 25, 29.97, 30, 50, 59.94, 60].min { abs($0 - n) < abs($1 - n) }.flatMap { abs($0 - n) < 1.5 ? $0 : nil } ?? n }
        }
        return 0
    }
    private var rate: Double { let r = item?.accessLog()?.events.last?.indicatedBitrate ?? 0; return r > 0 ? r : 0 }

    var tracks: [[String: Any]] { prepared ? audioRows() + textRows() : [] }
    var current: [[String: Any]] {
        guard prepared else { return [] }
        var out: [[String: Any]] = []
        if let v = videoRow() { out.append(v) }
        let a = audioRows()
        if let g = audio, let o = item?.currentMediaSelection.selectedMediaOption(in: g), let k = g.options.firstIndex(of: o), k < a.count { out.append(a[k]) } else if let f = a.first { out.append(f) }
        let t = textRows()
        if textOn, t.indices.contains(textAt) { out.append(t[textAt]) }
        return out
    }
    func select(_ type: String, _ k: Int) {
        guard let i = item else { return }
        if type == "AUDIO" { if let g = audio, g.options.indices.contains(k) { i.select(g.options[k], in: g) } }
        else if type == "TEXT" { textAt = k; textOn = true; showText() }
    }
    func subtitles(_ on: Bool) { textOn = on; showText() }
    private func showText() {
        cueSaid = ""; cues = []; cueTo = -1
        event?("subtitle", "")
        guard opened.subs.isEmpty, let g = text, let i = item else { return }
        i.select(textOn && texts.indices.contains(textAt) ? texts[textAt] : nil, in: g)
    }

    /// The tracks said once, for the log, with the sound this device cannot play when none of them can.
    private func told() {
        guard summary.isEmpty else { return }
        var s: [String] = []
        if let v = descriptions(.video).first { let z = size(v); s.append("video \(Item.four(CMFormatDescriptionGetMediaSubType(v))) \(z.0)x\(z.1)") } else if hasPicture { return }
        audioRows().forEach { s.append("audio " + ($0["extra_info"] as? String ?? "")) }
        guard !s.isEmpty else { return }
        summary = s.joined(separator: ", ")
        event?("info", ["tracks": String(summary.prefix(600)) + (opened.kind == "file" || opened.kind == "hls" ? "" : " (\(opened.kind) given as HLS)"), "noAudio": opened.noAudio])
    }

    // MARK: subtitles

    /* An MKV's lines come from the helper, a minute at a time as the film is read (service.js /cues) */
    private var cues: [(Double, Double, String)] = [], cueTo = -1.0, cueSaid = "", cueAsked = Date.distantPast
    private func cueNow() {
        guard !opened.subs.isEmpty, textOn, opened.subs.indices.contains(textAt), prepared else { return }
        let t = player.currentTime().seconds
        if t > cueTo - 20, Date().timeIntervalSince(cueAsked) > 3 {
            cueAsked = Date()
            let my = turn, track = textAt, from = max(0, t - 5)
            Helper.shared.get("\(opened.base)/cues?t=\(track)&from=\(from)&to=\(t + 60)", wait: 5) { [weak self] r in
                guard let self, self.turn == my, self.textAt == track, let l = r?["cues"] as? [[Any]] else { return }
                self.cues = l.compactMap { c in c.count > 2 ? ((c[0] as? NSNumber)?.doubleValue ?? 0, (c[1] as? NSNumber)?.doubleValue ?? 0, c[2] as? String ?? "") : nil }
                // (asked again while the film is read: the lines it has not come to are not there yet)
                self.cueTo = self.cues.last.map { max($0.1, t + 5) } ?? t + 5
            }
        }
        let now = cues.filter { $0.0 <= t && t < $0.1 }.map(\.2).joined(separator: "\n")
        if now != cueSaid { cueSaid = now; event?("subtitle", now) }
    }

    // MARK: Stream Info, qualities

    var stats: [String: Any] {
        guard prepared, let i = item else { return ["engine": "AVPlayer"] }
        var o: [String: Any] = ["engine": "AVPlayer"]
        if let v = descriptions(.video).first {
            let z = size(v)
            o["w"] = z.0; o["h"] = z.1; o["vcodec"] = Item.four(CMFormatDescriptionGetMediaSubType(v))
            if fps > 0 { o["fps"] = fps }
            if rate > 0 { o["vbitrate"] = rate }
            let f = CMFormatDescriptionGetExtension(v, extensionKey: kCMFormatDescriptionExtension_TransferFunction) as? String
            let dolby = ["dvh1", "dvhe"].contains(Item.four(CMFormatDescriptionGetMediaSubType(v)))
            if dolby { o["hdr"] = "Dolby Vision" }
            else if f == (kCMFormatDescriptionTransferFunction_SMPTE_ST_2084_PQ as String) { o["hdr"] = "HDR10" }
            else if f == (kCMFormatDescriptionTransferFunction_ITU_R_2100_HLG as String) { o["hdr"] = "HLG" }
            else if f != nil { o["sdr"] = true }
        }
        if let a = descriptions(.audio).first.map(sound) { o["acodec"] = a.codec; if a.channels > 0 { o["channels"] = a.channels }; if a.rate > 0 { o["rate"] = a.rate } }
        let now = player.currentTime().seconds
        if let r = i.loadedTimeRanges.map(\.timeRangeValue).first(where: { $0.start.seconds <= now + 0.5 && $0.end.seconds >= now }) { o["buffered"] = max(0, r.end.seconds - now) }
        if let e = i.accessLog()?.events.last {
            if e.observedBitrate > 0 { o["bandwidth"] = e.observedBitrate }
            if e.numberOfDroppedVideoFrames >= 0 { o["dropped"] = e.numberOfDroppedVideoFrames }
        }
        return o
    }
    var videoTracks: [String: Any] {
        ["override": quality, "list": variants.enumerated().map { k, v -> [String: Any] in
            let s = v.videoAttributes?.presentationSize ?? .zero
            return ["index": k, "w": Int(s.width), "h": Int(s.height), "bitrate": Int(v.peakBitRate ?? 0)]
        }]
    }
    /// One quality of the picture, or -1: automatic again. AVPlayer takes a ceiling: the best one under it.
    func selectVideo(_ k: Int) {
        guard let i = item else { return }
        quality = variants.indices.contains(k) ? k : -1
        i.preferredPeakBitRate = quality < 0 ? 0 : (variants[k].peakBitRate ?? 0) + 1
        i.preferredMaximumResolution = quality < 0 ? .zero : variants[k].videoAttributes?.presentationSize ?? .zero
    }

    // MARK: away and back

    func suspend() { guard !suspended, item != nil else { return }; suspended = true; wasPlaying = wanted; player.pause(); busy?(false) }
    func restore() { guard suspended else { return }; suspended = false; if wasPlaying { play() } }
}

extension Player: AVPlayerItemLegibleOutputPushDelegate {
    func legibleOutput(_ output: AVPlayerItemLegibleOutput, didOutputAttributedStrings strings: [NSAttributedString], nativeSampleBuffers: [Any], forItemTime itemTime: CMTime) {
        guard output === item?.outputs.first(where: { $0 is AVPlayerItemLegibleOutput }) else { return }
        event?("subtitle", textOn ? strings.map(\.string).joined(separator: "\n") : "")
    }
}
