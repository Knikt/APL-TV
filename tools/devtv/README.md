# devtv: APL TV on your PC, as close to a Samsung TV as a browser gets

Test a change on your PC in minutes, without installing a `.wgt` on the TV.

```bash
node tools/devtv/server.js            # the TV; then open http://localhost:8080/ in Chrome
node tools/devtv/smoke.js             # a person at the remote, as a script (needs: npm i playwright)
```

Needs Node 18+ and `ffmpeg` (live test channels and movies are made with it). Nothing is installed or built; the app is served as it is in your working copy, so edit, reload, look.

## What is "Tizen" here

| On the TV | In devtv |
| --- | --- |
| `window.tizen`, `webapis.avplay` (AVPlay), `productinfo`, `network` | `tizen-shim.js`: the same calls and states (`NONE → IDLE → READY → PLAYING/PAUSED`), over an HTML `<video>`. A call in the wrong state throws `InvalidStateError`, as on the TV |
| The app takes its Tizen paths (`TV.TIZEN`, AVPlay, helper start, remote keys) | The same: the app sees `window.tizen` |
| Helper service on port 8765 (TV guide, phone page…) | The **real** `app/service/service.js`, run by `server.js` |
| The remote | Keyboard (below) and an on-screen remote (**F9**) |
| Automatic updates from GitHub | Off (they would replace your change with the published version) |
| 1920×1080 screen | The page is scaled to your window |

**What it cannot show:** the real decoder (codecs, 4K, HLS quirks), the TV's memory and speed, the real remote's behaviour, Samsung's own player bar. A final check on the TV stays worth it for anything about playback or speed. `node tools/devtv/server.js --preview` gives the PC preview the app has always had (no Tizen shim).

## The test playlist

`/test/playlist.m3u` is added on the first start (APL Testplaylist), with its guide:

- 12 **live** channels in 4 groups (Test News, Sport, Kids, Movies), really live: ffmpeg makes a picture with the channel name and the clock, and a tone, in real time;
- 3 movies (90 s, made once into `tools/devtv/media/`);
- a TV guide around "now" (6 hours back, 30 ahead), a different programme grid for each channel, read by the real helper through the playlist's `url-tvg`.

Page options: `?reset=1` starts clean (forgets everything the app saved), `?noseed=1` adds no playlist, `?setup=1` keeps the first-run playlist question, `?remote=1` shows the on-screen remote.

## Keys

Arrows, Enter = OK (hold = long press), Esc / Backspace = Back, **G** Guide, **I** Info, **C** channel list, **P** previous channel, **PgUp/PgDn** channel +/−, **F1–F4** colours, **0–9**, **Space** play/pause, **,** **.** rewind/forward, **S** stop, **F9** on-screen remote.

## Scenarios (`smoke.js`)

`scenarios/*.js` each drive the app and check what happens. `node tools/devtv/smoke.js --list` shows them; `basics` is the default (start, playlist, guide data, play, change channel, channel list, Back). Add one per feature in `scenarios/`: see `guide-from-fullscreen.js`.

## Testing a feature branch

```bash
git switch -c test/my-feature feature/my-feature
git merge feature/devtv               # the test environment, on a throwaway branch
node tools/devtv/server.js &          # click through it, or:
node tools/devtv/smoke.js basics my-feature
```

Keep `feature/devtv` out of branches you offer upstream: it is for you.

## Automatic: GitHub Actions, with a report in the pull request

Branches: **`develop`** holds the test environment (this folder and `.github/workflows/devtv.yml`); the feature branches do not, so they stay clean and can go upstream as they are. Open the pull request of a feature branch **into `develop`** in your own fork.

For every push to such a pull request the workflow starts the test TV on the runner (ffmpeg, the runner's Google Chrome) and runs `basics` plus the scenario named after the branch (`feature/guide-from-fullscreen` runs `scenarios/guide-from-fullscreen.js`). Then:

- **one comment on the pull request** (updated at every push): every check with ✅/❌ and the screenshots;
- the same report in the run's summary (Actions tab);
- the screenshots are kept on the branch `devtv-reports` (`pr-<number>/<commit>/`): they show in the comment because the repository is public;
- **when the pull request is merged**, the comment gets a line "Merged into develop by …": it stays as the final report of the merge;
- a failed check fails the run (and the pull request's check), after the report is posted.

"Run workflow" in the Actions tab lets you choose scenarios by hand. A branch without `tools/devtv` does nothing. To try the report without GitHub: `node tools/devtv/report.js` after a `smoke.js` run.
