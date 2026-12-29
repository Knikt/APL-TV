# APL TV on Apple TV

The same page as on every other screen (`app/`), over a native player, with the same helper (`app/service/service.js`), unchanged. A change in `app/` is on the Apple TV at the next build.

| | |
| --- | --- |
| `Sources/APLWeb.m` | The page. tvOS has WebKit without giving it to apps: it is loaded by name (`WKWebView`), so this app can never be on the App Store, and a later tvOS may take it away (the app then says so) |
| `page/bridge.js`, `Sources/Bridge.swift` | `window.APLAndroid` and `window.APLiOS`, the link the page already has on Android and the iPhone. In the page: `TV.TVOS` |
| `Sources/Player.swift`, `Tiles.swift` | The video, under the page: AVPlayer, and four for the multiview |
| `Sources/Screen.swift`, `Typing.swift` | The Siri Remote (buttons, swipes, a key held), a keyboard, tvOS's own keyboard for typing |
| `Sources/Keep.swift` | tvOS may empty an app's caches, where the page keeps everything: a copy of the playlists, profiles and settings |
| `Sources/APLNode.m`, `helper/node.js` | The part of Node that `service.js` asks for, on JavaScriptCore |
| `helper/live.js` | MPEG-TS given to AVPlayer as HLS; an MKV goes to `service.js`'s own reader |

## Build

`python3 tools/make-tvos.py` makes the `.ipa` in `dist/` (its options are at the top of the file). Or open `APLTV.xcodeproj` in Xcode, choose your team under Signing & Capabilities and your Apple TV at the top, then Run. No library is needed.

## Tests

- `python3 tools/make-tvos.py --host`, then `node tvos/tests/node-check.js`: the same calls in Node and in ours, compared.
- `python3 tools/make-tvos.py --sim --no-start`, then `python3 tvos/tests/drive.py start "key 40" "shot a.png"`: the app in the simulator.

## Not there

- AVPlayer has no decoder for AVI, FLV, DTS and TrueHD, nor for MP2 sound in some streams. HEVC in raw MPEG-TS: AVPlayer wants it in MP4 pieces, `live.js` does not make them yet.
- A movie or a replay in one `.ts` file plays from its start: no seeking in it.
- Siri's voice search, Top Shelf rows, downloads, AV Sync, Night Mode.
- No update by itself: a new version is a new build.
