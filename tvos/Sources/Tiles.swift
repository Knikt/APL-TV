import AVFoundation
import UIKit

/* The other channels of the multiview (js/multiview.js), and the small one over the main video: up to four, each with its own
   AVPlayer, as Tiles.java on Android. */
final class Tiles {
    private final class Tile {
        var url = "", rect = CGRect.zero, start = -1.0, held = false, loud = false, top = false, at = -1.0
        var player: AVPlayer?, view: VideoView?, opened = Helper.Opened(), task: URLSessionTask?, turn = 0
        var watch: NSKeyValueObservation?, notes: [NSObjectProtocol] = []
    }
    private let tiles = (0..<4).map { _ in Tile() }
    private let stage: UIView, main: UIView
    private var away = false
    var failed: ((Int, String) -> Void)?
    var changed: (() -> Void)?

    init(stage: UIView, main: UIView) { self.stage = stage; self.main = main }
    private subscript(_ i: Int) -> Tile? { tiles.indices.contains(i) ? tiles[i] : nil }
    var any: Bool { tiles.contains { !$0.url.isEmpty && !$0.held } }

    func top(_ i: Int, _ on: Bool) { self[i]?.top = on }
    /// start (seconds): a movie from there, 0 from its beginning; -1: a channel
    func play(_ i: Int, _ u: String, _ r: CGRect, start: Double = -1) {
        guard let t = self[i] else { return }
        free(t)
        t.url = u; t.rect = r; t.start = start; t.at = start; t.held = false; t.loud = false
        if !away { begin(i, t) }
        changed?()
    }
    private func begin(_ i: Int, _ t: Tile) {
        let v = VideoView(frame: t.rect), p = AVPlayer(), my = t.turn
        v.backgroundColor = .black
        v.video.player = p
        p.isMuted = !t.loud
        p.allowsExternalPlayback = false
        // under the page; "on top": over the main video, else beside it, under
        if t.top { stage.insertSubview(v, aboveSubview: main) } else { stage.insertSubview(v, belowSubview: main) }
        t.view = v; t.player = p
        t.task = Helper.shared.open(t.url, ua: "") { [weak self] o in
            guard let self, t.turn == my else { Helper.shared.close(o); return }
            t.opened = o
            guard o.kind != "no", let item = Item.make(o, ua: "") else { self.failed?(i, Player.refusal(o.why)); return }
            // four players share the memory and the network: a small cushion each, and no more picture than the tile shows
            item.preferredForwardBufferDuration = 8
            item.preferredMaximumResolution = CGSize(width: max(960, t.rect.width), height: max(540, t.rect.height))
            t.watch = item.observe(\.status) { [weak self] x, _ in
                DispatchQueue.main.async {
                    guard let self, t.turn == my else { return }
                    if x.status == .failed { self.failed?(i, Item.why(x, nil)) }
                    if x.status == .readyToPlay {
                        t.watch = nil
                        if t.at > 0 { p.seek(to: CMTime(seconds: t.at, preferredTimescale: 1000)) }
                        if !t.held { p.play() }
                    }
                }
            }
            t.notes.append(NotificationCenter.default.addObserver(forName: AVPlayerItem.failedToPlayToEndTimeNotification, object: item, queue: .main) { [weak self] n in
                self?.failed?(i, Item.why(item, n.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error))
            })
            // a channel whose stream ends is a channel that stopped: the page opens it again
            t.notes.append(NotificationCenter.default.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
                if t.start < 0 { self?.failed?(i, "CONNECTION_FAILED the stream ended") }
            })
            p.replaceCurrentItem(with: item)
        }
    }
    private func free(_ t: Tile) {
        t.turn += 1
        if t.start >= 0, let c = t.player?.currentTime().seconds, c.isFinite, c > 0 { t.at = c }
        t.task?.cancel(); t.task = nil
        t.watch = nil
        t.notes.forEach(NotificationCenter.default.removeObserver); t.notes = []
        t.player?.pause(); t.player?.replaceCurrentItem(with: nil); t.player = nil
        t.view?.removeFromSuperview(); t.view = nil
        Helper.shared.close(t.opened); t.opened = Helper.Opened()
    }
    func place(_ i: Int, _ r: CGRect) {
        guard let t = self[i], !t.url.isEmpty else { return }
        t.rect = r
        CATransaction.begin(); CATransaction.setDisableActions(true); t.view?.frame = r; CATransaction.commit()
    }
    func hold(_ i: Int, _ on: Bool) { guard let t = self[i] else { return }; t.held = on; if on { t.player?.pause() } else { t.player?.play() }; changed?() }
    func seek(_ i: Int, _ s: Double) { guard let t = self[i] else { return }; if t.start >= 0 { t.at = s }; t.player?.seek(to: CMTime(seconds: max(0, s), preferredTimescale: 1000)) }
    func position(_ i: Int) -> Double { let s = self[i]?.player?.currentTime().seconds ?? 0; return s.isFinite ? max(0, s) : 0 }
    func duration(_ i: Int) -> Double { let s = self[i]?.player?.currentItem?.duration.seconds ?? 0; return s.isFinite ? max(0, s) : 0 }
    func volume(_ i: Int, _ on: Bool) { guard let t = self[i] else { return }; t.loud = on; t.player?.isMuted = !on }
    func stop(_ i: Int) { guard let t = self[i] else { return }; free(t); t.url = ""; t.loud = false; t.at = -1; changed?() }
    func stopAll() { for i in tiles.indices { stop(i) } }
    /// The app in the background: the decoders and the provider's connections go back; the same tiles again on return.
    func suspend() { guard !away else { return }; away = true; tiles.forEach { if !$0.url.isEmpty { free($0) } } }
    func restore() { guard away else { return }; away = false; for (i, t) in tiles.enumerated() where !t.url.isEmpty { begin(i, t) } }
}
