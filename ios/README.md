# MARIE for iPhone and iPad

Scans receipts and shows the rest of MARIE as the web app. Why it is built this way, what comes next and what is
missing: [ADR-0078](../docs/adr/0078-app-for-ios-scans-receipts-first.md). For people who use it: [the
handbook](../docs/handbuch/app-fuer-iphone.md) (German).

## Parts

| Folder | What |
|---|---|
| `App/` | The app: first screen, connecting to a server, `Area` (the one list of areas), icon, permission texts |
| `Packages/MarieMobile/Sources/MobileCore` | Server, session, colours, texts |
| `Packages/MarieMobile/Sources/ScanFeature` | Scanner, pages, PDF, the receipts on their way |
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

## On an iPhone

1. Write `ios/Config/Local.xcconfig` (not in the repository) with one line: `DEVELOPMENT_TEAM = <your team id>`.
2. Open `ios/Marie.xcodeproj`, choose the iPhone, press Run. The iPhone asks for its developer mode the first time.

With a free Apple account the app stops after seven days and has to be installed again.

## A server for trying it out

The simulator reaches `http://127.0.0.1:3940` on the same Mac. An iPhone needs the address of the server in the network, and
without `https` only a private one. The simulator has no camera: use "Foto wählen".
