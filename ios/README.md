# OPM Remote

The iPhone app that controls OPM Desktop over the owner's Tailscale network. SwiftUI, iOS 26 and later, iPhone only, no third-party packages. The design is `ARCHITECTURE.md` (v13 to v16); the messages are `src/shared/remote.ts`, mirrored by hand in `OPMRemote/Model/Protocol.swift` and `Messages.swift`.

## Build and test

You need Xcode 27 with an iOS simulator, and Node (the tests start the fake server; `npm ci` in the repository first).

```bash
cd ios && xcodebuild test -project OPMRemote.xcodeproj -scheme OPMRemote -destination 'platform=iOS Simulator,name=iPhone 17'
```

If `xcode-select -p` points at the command line tools, put `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer` in front.

The scheme starts the fake server on ports 47625 and 47626 before the tests and stops it after them. Three kinds of tests skip unless you ask for them (`TEST_RUNNER_` hands a variable to the tests):

- `ScreenshotTests`: `TEST_RUNNER_SHOTS_DIR=<folder>` writes a picture of every screen, light, dark and at the largest text size.
- `StorePictureTests`: `TEST_RUNNER_STORE_DIR=<folder>` takes the App Store's and the guide's pictures from the demo, light and dark, in the simulator's own size (iPhone 17: 1206 × 2622, iPhone 17 Pro Max: 1320 × 2868).
- `RealHostTests`: `TEST_RUNNER_REMOTE_CODE_FILE=<file>` runs the app against OPM Desktop itself (below).

`TEST_RUNNER_FAKE_REMOTE_PORT=<port>` uses a fake server you started yourself, with its control port one higher, so suites can run side by side on several simulators.

There is no development team in the project; the simulator needs none. To run on a phone, write yours into `ios/Signing.local.xcconfig`, which git ignores, and leave Signing & Capabilities as it is:

```
DEVELOPMENT_TEAM = ABCDE12345
```

The app connects only to a Tailscale address, and only while Tailscale is on (`Connection/Tailscale.swift`; `NWWebSocket.open` looks before it opens anything and again before anything of ours goes out). A simulator may also use 127.0.0.1; that is compiled for the simulator only, so a build for an iPhone can't be tried against the fake server. To check a build, look in its dSYM with `dwarfdump`: `isSimulatorsOwnComputer` is in a simulator's and must not be in an iPhone's, while `isTailscaleV6` is in both. `OPM_TAILSCALE_OFF=<file>` makes a debug build take Tailscale for off while that file exists.

The simulator has no camera and recognises no speech. Debug builds, and only those, take stand-ins from the environment: `OPM_SCANNER=allowed` (or `refused`, `broken`), `OPM_CAMERA=works` (or `refused`, `large`), `OPM_SPEECH=works` (or `slow`, `taken`, `refused`, `language`, `offline`). On a real phone the words come from Apple's recogniser on the phone itself (`Model/Recogniser.swift`); it needs only the microphone's permission, and iOS downloads a language once.

## Run it against the fake server

```bash
node test/fake-remote/fake-remote.mjs
```

It prints a pairing code. In the simulator choose **Paste a code** and paste it. The header of `fake-remote.mjs` lists its switches: cutting the network, losing or delaying the answer to a request, refusing a code, ending a session, naming a folder or a session anything, asking any kind of question and answering or replacing it "on the computer", being a Windows computer (`/platform?v=windows`), restarting the computer's app (new ids for everything), another computer with archived sessions or subagents (`/scene?v=managed`, `shop`, `subagents`), an older OPM Desktop that can't manage sessions (`/old`), going on in another conversation (`/goon`), code changes and images of your own (`/changes`, `/image`), a 400-item session that streams without end. `node test/fake-remote/check.mjs` checks the server itself.

## Run it against OPM Desktop

From the repository, with a build (`npx electron-vite build`) and a folder `$DIR` that holds `sessions/`:

```bash
OPM_HEADLESS=1 OPM_REMOTE=1 OPM_REMOTE_ALLOW=1 OPM_REMOTE_HOST=127.0.0.1 OPM_REMOTE_CODE_FILE=$DIR/code.json OPM_PI_BIN="node $PWD/test/fake-pi/fake-pi.mjs" PI_CODING_AGENT_SESSION_DIR=$DIR/sessions npx electron out/main/index.js --user-data-dir=$DIR/profile
```

`code.json` then holds a pairing code, renewed every minute. `RealHostTests` also answers an approval and starts a session. It expects a saved session of 240 messages, in turn "Real question 1" to "Real question 120" and an answer to each, and a second one of four messages that starts with "Spare question 1". The first one's folder holds a `README.md` with the line "Hello". It adds to the first, and renames, archives and deletes the second, so restart OPM Desktop with fresh ones before each run. What it deletes goes to the Trash of the disk that `sessions/` is on: put the folder on a disk image to keep it out of your own.

One of them loses the answer to a stop. It skips unless a small proxy runs between the two, which cuts the phone off at its first stop (47615 is OPM Desktop's port):

```bash
node test/fake-remote/lost-stop.mjs 47615 47617
```

and `TEST_RUNNER_LOST_STOP_PORT=47617` tells the test.

## Where things are

| Folder | What |
|---|---|
| `OPMRemote/Connection` | The WebSocket (Network.framework), reconnecting, the Keychain, paired computers |
| `OPMRemote/Model` | The protocol's types, the conversation built from snapshots and updates, the app's state |
| `OPMRemote/Demo` | The demo: a pretend computer inside the app, no network |
| `OPMRemote/Features` | The screens: `Pairing`, `Sessions` (the list, archived ones, what a row offers, swiping back in), `Conversation` (with subagents; its rows are SwiftUI views in a scroll view of its own, `Transcript.swift`, which draws only those near the screen and keeps the height of each, as SwiftUI's lazy stack guesses heights and lost the reader's place), `Approvals` (the question card and the guard on its taps), `Changes` (what a session changed, file by file), `Photos` (adding, sending and looking at them), `Dictation`, `NewSession` (starting one, choosing a model), `Settings` |
| `OPMRemote/Design` | Colours, sizes, shared styles |

## For the App Store

- The icon is `OPMRemote/AppIcon.icon`, made for Icon Composer; Xcode draws the light, dark, tinted and clear ones from it.
- `PrivacyInfo.xcprivacy` names each API that Apple wants a reason for. If you start using one (file dates, free space, the active keyboards, the time since the phone started, `UserDefaults`), add it there, and to `StoreTests`.
- What the app stores or sends is in `docs/remote/privacy.md`. A change to either belongs in the same pull request.
- The app has no encryption of its own, so `ITSAppUsesNonExemptEncryption` is NO. That has to be looked at again if it ever gets some.
- Settings links to the privacy policy and the help page on GitHub, on `main`. Moving those files breaks the links in every app out there.

## Approving

A tap on Allow runs something on the owner's computer, so these hold, each with a test:

- What is asked is drawn whole: every character in its order, invisible ones spelled out (`VisibleText`), lines ending only at spaces (`ExactText`). The Allow buttons come after its end; Deny is always in reach.
- A tap counts only if the finger went down while this very question was on screen, still for at least 0.6 s, over a live connection (`TapGuard`).
- An answer whose reply was lost is never sent again by the app.

The token of a paired computer lives only in the Keychain, readable on this device alone; `UserDefaults` holds the computer's name and address.

## Managing sessions

- What a row, its menu and the title offer comes from one place (`SessionActions`): only what the computer lists in `features`, and nothing while it is out of reach.
- A full swipe only does what can be undone. Delete always asks; Stop needs a tap.
- An archive, rename or delete whose answer was lost says so. The computer's next list decides, and the app repeats nothing by itself.
- Swiping in from the right edge goes back to the last session (`SwipeIn`). It never does what a row's swipe does.
