import MediaPlayer
import UIKit

/* What plays, for tvOS (Control Center, an iPhone's remote, Siri's "pause"): js/mediasession.js says it through
   APLAndroid.nowPlaying, and hears the buttons through TV.mediaSession.native. */
final class NowPlaying {
    var pressed: ((String, Double?) -> Void)?
    /// The remote's own Play/Pause reaches the app as a key too: said once.
    var keyAt = Date.distantPast
    private var id = "", art = "", picture: MPMediaItemArtwork?
    private var ready = false

    private func hook() {
        guard !ready else { return }
        ready = true
        let c = MPRemoteCommandCenter.shared()
        func on(_ k: MPRemoteCommand, _ name: String, _ arg: ((MPRemoteCommandEvent) -> Double?)? = nil) {
            k.addTarget { [weak self] e in
                guard let self else { return .commandFailed }
                let a = arg?(e)
                DispatchQueue.main.async { if Date().timeIntervalSince(self.keyAt) > 0.5 { self.pressed?(name, a) } }
                return .success
            }
        }
        on(c.playCommand, "play"); on(c.pauseCommand, "pause"); on(c.stopCommand, "stop")
        c.togglePlayPauseCommand.addTarget { [weak self] _ in
            DispatchQueue.main.async { guard let self, Date().timeIntervalSince(self.keyAt) > 0.5 else { return }; self.pressed?(self.playing ? "pause" : "play", nil) }
            return .success
        }
        on(c.nextTrackCommand, "nexttrack"); on(c.previousTrackCommand, "previoustrack")
        c.skipForwardCommand.preferredIntervals = [10]; c.skipBackwardCommand.preferredIntervals = [10]
        on(c.skipForwardCommand, "seekforward") { ($0 as? MPSkipIntervalCommandEvent)?.interval }
        on(c.skipBackwardCommand, "seekbackward") { ($0 as? MPSkipIntervalCommandEvent)?.interval }
        on(c.changePlaybackPositionCommand, "seekto") { ($0 as? MPChangePlaybackPositionCommandEvent)?.positionTime }
    }
    private var playing = false

    func update(_ text: String) {
        guard let o = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else { return }
        let center = MPNowPlayingInfoCenter.default(), c = MPRemoteCommandCenter.shared()
        func flag(_ k: String) -> Bool { o[k] as? Bool ?? false }
        func number(_ k: String) -> Double { (o[k] as? NSNumber)?.doubleValue ?? 0 }
        guard flag("on") else { center.nowPlayingInfo = nil; center.playbackState = .stopped; id = ""; playing = false; return }
        hook()
        playing = flag("playing")
        id = o["id"] as? String ?? ""
        c.nextTrackCommand.isEnabled = flag("next"); c.previousTrackCommand.isEnabled = flag("prev")
        c.skipForwardCommand.isEnabled = flag("seekBtn"); c.skipBackwardCommand.isEnabled = flag("seekBtn")
        c.changePlaybackPositionCommand.isEnabled = flag("seekto")
        var i: [String: Any] = [MPMediaItemPropertyTitle: o["title"] as? String ?? "", MPMediaItemPropertyArtist: o["sub"] as? String ?? "",
                                MPNowPlayingInfoPropertyIsLiveStream: flag("live"), MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.video.rawValue,
                                MPNowPlayingInfoPropertyPlaybackRate: playing ? number("rate") : 0, MPNowPlayingInfoPropertyDefaultPlaybackRate: 1]
        if number("dur") > 0 { i[MPMediaItemPropertyPlaybackDuration] = number("dur"); i[MPNowPlayingInfoPropertyElapsedPlaybackTime] = number("pos") }
        let a = o["art"] as? String ?? ""
        if a != art { art = a; picture = nil; fetch(a) }
        if let picture { i[MPMediaItemPropertyArtwork] = picture }
        center.nowPlayingInfo = i
        center.playbackState = playing ? .playing : .paused
    }
    private func fetch(_ a: String) {
        guard a.hasPrefix("http"), let u = URL(string: a) else { return }
        URLSession.shared.dataTask(with: u) { [weak self] d, _, _ in
            guard let d, let img = UIImage(data: d) else { return }
            DispatchQueue.main.async {
                guard let self, self.art == a else { return }
                self.picture = MPMediaItemArtwork(boundsSize: img.size) { _ in img }
                if var i = MPNowPlayingInfoCenter.default().nowPlayingInfo { i[MPMediaItemPropertyArtwork] = self.picture; MPNowPlayingInfoCenter.default().nowPlayingInfo = i }
            }
        }.resume()
    }
}
