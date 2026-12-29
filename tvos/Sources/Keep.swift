import Foundation

/* A copy of what the page keeps (playlists, profiles, favorites, settings), out of the caches tvOS empties when it needs
   room: in the app's own settings, which it never takes back (page/bridge.js). Those may hold 500 KB, and an app that goes
   over 1 MB is closed: the copy is packed, and what doesn't fit is left out, the biggest first (lists that are read again). */
enum Keep {
    private static let key = "page", most = 400_000
    private static let queue = DispatchQueue(label: "keep")

    static var any: Bool { UserDefaults.standard.data(forKey: key) != nil }
    static func read() -> [String: String] {
        guard let d = UserDefaults.standard.data(forKey: key), let j = try? (d as NSData).decompressed(using: .lzfse) as Data else { return [:] }
        return (try? JSONSerialization.jsonObject(with: j)) as? [String: String] ?? [:]
    }
    static func write(_ all: [String: String]) {
        // (an empty page is a page that has just lost everything, or a new one: nothing to keep)
        guard !all.isEmpty else { return }
        queue.async {
            var left = all
            while true {
                guard let j = try? JSONSerialization.data(withJSONObject: left), let d = try? (j as NSData).compressed(using: .lzfse) as Data else { return }
                if d.count <= most { UserDefaults.standard.set(d, forKey: key); return }
                guard let big = left.max(by: { $0.value.utf8.count < $1.value.utf8.count }) else { return }
                say("kept without \(big.key) (\(big.value.utf8.count / 1024) KB): no room")
                left[big.key] = nil
            }
        }
    }
}
