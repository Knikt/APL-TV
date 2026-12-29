import AVFoundation
import UIKit

/* APL TV on an Apple TV: the same page as on every other screen (app/), shown by the WebKit of tvOS over the app's own
   video player, with the same helper (app/service/service.js) beside it. See tvos/README.md. */
@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ app: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        Helper.shared.start()
        return true
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var screen: Screen? { window?.rootViewController as? Screen }

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let w = UIWindow(windowScene: scene)
        w.rootViewController = Screen()
        w.makeKeyAndVisible()
        window = w
    }
    func sceneDidEnterBackground(_ scene: UIScene) { screen?.left() }
    func sceneWillEnterForeground(_ scene: UIScene) { screen?.back() }
}

func say(_ s: String) { NSLog("APLTV %@", s) }

/// A value as JavaScript writes it.
func json(_ v: Any?) -> String {
    guard let v, let d = try? JSONSerialization.data(withJSONObject: v, options: [.fragmentsAllowed, .withoutEscapingSlashes]) else { return "null" }
    // (two line ends JSON allows and older JavaScript doesn't)
    return String(decoding: d, as: UTF8.self).replacingOccurrences(of: "\u{2028}", with: "\\u2028").replacingOccurrences(of: "\u{2029}", with: "\\u2029")
}
