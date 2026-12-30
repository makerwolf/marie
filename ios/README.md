# MARIE for iPhone and iPad

Scans receipts, turns a told project into a calculation, and shows the rest of MARIE as the web app. Why it is built this way, what comes next and what is
missing: [ADR-0078](../docs/adr/0078-app-for-ios-scans-receipts-first.md). For people who use it: [the
handbook](../docs/handbuch/app-fuer-iphone.md) (German).

## Parts

| Folder | What |
|---|---|
| `App/` | The app: first screen, connecting to a server, `Area` (the one list of areas), icon, permission texts |
| `Packages/MarieMobile/Sources/MobileCore` | Server, session, colours, texts |
| `Packages/MarieMobile/Sources/ScanFeature` | Scanner, pages, PDF, the receipts on their way |
| `Packages/MarieMobile/Sources/CalculatorFeature` | "Projekt ansagen": speech to text on the device, the text, sending it ([ADR-0079](../docs/adr/0079-calculator-from-a-told-project-to-an-estimate-draft.md), slice 4) |
| `Packages/MarieMobile/Sources/WebFeature` | The web app in a web view: dialogs, downloads, new tabs |
| `../apple/MarieKit` | Rules shared with [the app for the Mac](../macos/README.md): addresses, outbox, upload |

### Adding a native area

1. A target in `Packages/MarieMobile/Package.swift` that depends on `MobileCore` and on no other area.
2. A case of `Area` in `App/AppModel.swift`, its screen in `App/RootView.swift`.
3. Requests through `SessionRequest` (MarieKit) to `POST /api/commands/<name>`. No rule of the bookkeeping in the app.

## Build and test

Needs Xcode 27; the app runs from iOS 18.

```bash
ios/test.sh
```

runs the tests and builds the app in a simulator (`MARIE_IOS_SIMULATOR=<id>` chooses one, otherwise the first iPhone found).
`ios/test.sh --device` builds for devices without signing. The shared rules have their own tests: `swift test` in `apple/MarieKit`.

The simulator takes no sound for the speech recognition. The way from sound to text runs on a Mac that has the German language model, with a sound file in
place of the microphone:

```bash
say -v Anna -o /tmp/projekt.aiff "Sechs Türen abschleifen und lackieren. Den Lack kaufe ich um hundert Euro."
```

```bash
cd ios/Packages/MarieMobile && TEST_RUNNER_MARIE_SPOKEN_FILE=/tmp/projekt.aiff xcodebuild -scheme MarieMobile \
  -destination 'platform=macOS,variant=Mac Catalyst' -only-testing:MarieMobileTests/Telling CODE_SIGN_IDENTITY=- test
```

## On an iPhone

1. Write `ios/Config/Local.xcconfig` (not in the repository) with one line: `DEVELOPMENT_TEAM = <your team id>`.
2. Open `ios/Marie.xcodeproj`, choose the iPhone, press Run. The iPhone asks for its developer mode the first time.

With a free Apple account the app stops after seven days and has to be installed again.

## A server for trying it out

The simulator reaches `http://127.0.0.1:3940` on the same Mac. An iPhone needs the address of the server in the network, and
without `https` only a private one. The simulator has no camera: use "Foto wählen".
