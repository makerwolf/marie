# MARIE for the Mac

A desktop app for macOS 14 or newer, slices 1 to 3 of [ADR-0072](../docs/adr/0072-desktop-app-for-macos.md). It shows the web
app of a MARIE server in windows with the tabs of macOS, and it is a menu bar app that shows whether each installation
answers. The bookkeeping is the server's; the app holds none of its screens. German, or English when the Mac's first
language is not German. What a person does with it: [the handbook](../docs/handbuch/app-fuer-mac.md) (German).

Built ahead of its slice: "MARIE" in the share menu. Not built: notifications about approvals, inquiries and bank
movements (slice 4 of the ADR). Published since `2026.12.0-alpha.8` (2026-12-27).

## Areas

- **Bookkeeping** (`Browser*.swift`): a `WKWebView` per tab, one window group per installation. The page gets no way to
  call the app: no script message handler, no user script. Navigation rules (new tab, default browser, the bank's sign-in
  in the same tab), downloads into "Downloads" (those of another site only after a question), the question about unsaved input (`beforeunload`; the
  drafts of invoices and estimates, the receipt review, the layout editor, the import steps and the backup key answer), pages for a server that does not answer and for an untrusted certificate.
- **Servers** (`ServerArea.swift`, `PanelView.swift`, `OutputView.swift`): the server control, off until it is switched on.
  In the menu bar panel always, in the window as the switch "Buchhaltung | Server" when it is on and an installation is
  operated.

- **Sharing** (`ShareExtension/`, `Handover.swift`, `Notifications.swift`): "MARIE" in the share menu copies a file into the
  outbox, a folder the app and the extension share. The app sends it with the session of the standard installation
  (`POST /api/files/receipts`) and deletes the copy once the server has it. It waits without a session or an answer, tried
  again every 15 seconds; a refused file waits for the person. The panel shows all of it, a notification says it once.
- **Scanning** (`PhoneScan.swift`, `HotKey.swift`): Apple's Continuity Camera. AppKit enables only the import entry of the menu
  "Ablage"; toolbar, panel and shortcut borrow that entry while their menu is open. What arrives goes into the outbox with
  the installation it is for, written into the name of its folder: that of the window, else the standard one at the time of
  sending. It never goes to another one. Dock symbol and "Open with" (`AppModel.take`) use the same outbox.
- **Updates** (`Updates.swift`): Sparkle, the only dependency, pinned exactly. Only a build of `release.sh` has the address of
  the feed. Looks once a day, loads quietly, installs at quitting; the panel and the menu say so, no window opens by itself.

The rules (addresses, navigation, commands, stored settings, outbox, upload, build number) are in `MarieCore`; windows and drawing in `Marie`. What the app for iOS needs too (addresses, navigation, outbox, upload)
is in the package [`apple/MarieKit`](../apple/MarieKit), with its tests; `MarieCore` passes it on.

The menu bar symbol is an `NSStatusItem` of its own (`StatusItem.swift`), not SwiftUI's `MenuBarExtra`: that one does
nothing when it is pressed through the accessibility interface, which is how menu bar managers such as Thaw open a symbol
they hide. Its identifier "MARIE Helper" (the old name of the app) must not change: the managers sort it by that. A click
opens the panel, a right click a short menu. While a window is open (also minimized) the app stands in the Dock.

## Settings

"Einstellungen…" (⌘,): a list of installations (name, address, development mark, standard), "Server-Steuerung", and per
operated installation the fields of its commands. Plain http is accepted only for this Mac and private networks. Another
origin for an installation gives it a new, empty cookie store.

The app replaces "MARIE Helper": at its first start it reads that app's preferences once, without changing them, and
enters its three installations with server control on. Quit and delete the old app by hand. A development server that the
old app started counts as started elsewhere; its log stays in `~/Library/Logs/MARIE Helper`.

## Build

```bash
cd macos
swift test
./build-app.sh            # -> macos/build/MARIE.app, signed ad hoc, without the share menu
./build-app.sh --signed   # with the share menu; needs an "Apple Development" certificate in the keychain
```

The share menu needs a team: the app and its sandboxed extension meet in an app group, which is named after it. The script
reads the team from the certificate and writes it into the bundle only. The extension is built by the script with `swiftc`;
`swift build` does not compile it. macOS offers a new extension only after the person switched it on in System
Settings, and knows it only from an app that was started once (not from a temporary folder).

For a copy beside the real app: `MARIE_APP_ID=io.github.makerwolf.marie.check MARIE_APP_OUT=<folder>`. Such a copy has its own
settings, sessions and outbox and shows no notifications.

`bundle.sh` puts the bundle together for both scripts, `build-app.sh` and `release.sh`. Swift tools 6.0 or newer. The version is taken from `../package.json`. Build it on the Mac that
runs it, and move it to `/Applications` if it should stay.

## Publishing

`./release.sh` makes the app others download: for both processors, signed with "Developer ID Application" and the hardened
runtime, in a disk image that Apple has notarized, with the signed feed in `site/public/appcast.xml`. It wants a clean tree
and the tag of the version on the commit. It publishes nothing and prints the commands that do; the image comes first,
because installed apps load it as soon as the feed names it.

Once, on the Mac that publishes:

1. The certificate "Developer ID Application" (Xcode, Settings, Accounts, Manage Certificates; "Developer ID Installer" is
   another one, for packages).
2. The sign-in for the notarization, with an app-specific password from account.apple.com:
   `xcrun notarytool store-credentials marie`. It asks for the Apple account, the password and the team.
3. The key of the updates: `.build/artifacts/sparkle/Sparkle/bin/generate_keys --account marie`, its public part with `-p`
   added into `update-key.pub`, which belongs into the repository. The private part stays in the keychain; `-x <file>` writes
   a copy, which belongs into a safe place outside this Mac and nowhere else. Installed apps take only updates of this key.

`./release.sh --dry-run` does all but Apple's part, with a throw-away key and ad hoc, into `build/dry-run`; the CI runs it. For
trying an update with two copies, a key in a file and a feed on 127.0.0.1, see the variables at the top of the script.

The build number (`CFBundleVersion`, what macOS and Sparkle compare) comes from `BuildNumber.swift`: `2026.12.0-alpha.7`
is `2026.12.7`, `2026.12.1` is `2026.12.1999`.

## Tests

`swift test` (here, and once more in `apple/MarieKit`) covers `MarieCore` and, in `MarieTests`, the web view and the windows against small servers on 127.0.0.1
with invented pages. The windows are invisible but real, and the tests make and remove cookie stores.

With the toolchain this was written with (Swift 6.4) a run prints **two** lines "Test run with … passed", one per test
target; both must be there. The test process can end early without a word and with status 0 (AppKit stops the main run
loop now and then; `Tests/MarieTests/Support.swift`), so the exit status alone proves nothing. An older toolchain may
print one line for both targets; the CI job (`.github/workflows/ci.yml`) therefore runs each target by itself with
`--filter` and wants a line from each.

## Pictures

`Marie --snapshot <folder>` writes pictures of the panel, the windows with their strips and error pages, the area
"Server", the first start, the settings, the output window and the menu bar symbol, light and dark, with invented states
and pages, and ends. It runs no command. After a change of the look:

```bash
swift build && "$(swift build --show-bin-path)/Marie" --snapshot /tmp/marie-app
```

The colours are MARIE's own (`packages/shared-ui/tokens.css`, copied into `Sources/Marie/Theme.swift`), the mark is that
of `packages/web/public/mark.svg`. `build-app.sh` lets the program draw the app icon (`Marie --iconset <folder.iconset>`),
so no picture lies in the repository.

## Where things are stored

| What | Where |
|---|---|
| Settings, open tabs, zoom, window places | preferences `io.github.makerwolf.marie` |
| Cookies and web storage, one store per installation | `~/Library/WebKit/io.github.makerwolf.marie/WebsiteDataStore/` |
| Downloads | `~/Downloads` |
| Files that have not arrived yet | `~/Library/Group Containers/<team>.io.github.makerwolf.marie/Outbox/`; without a team `~/Library/Application Support/io.github.makerwolf.marie/Outbox/` |
| Development server: log and process group | `~/Library/Logs/MARIE/dev-server.log`, `dev-server.pid` |

The app writes no log of its own; the extension notes in the system's log (subsystem `io.github.makerwolf.marie.share`)
which kinds of files it could not read. The development server's log is never shortened.

## What each action runs

Development commands run with `/bin/bash -c` in the source folder, after `nvm use 24`. `marie` is the script of the
installation folder; remote commands run as
`ssh -o BatchMode=yes -o ConnectTimeout=10 <host> "<folder>/current/deploy/marie <command>"`.

| Action | Development | Production (local) | Production (remote) |
|---|---|---|---|
| Migration | `pnpm db:up && pnpm db:migrate` | `marie up` | (none: "ship" brings the migrations) |
| Start | port check, `pnpm db:up`, `MARIE_WEB_DIR=packages/web/dist pnpm server` | `marie up` | `marie up` |
| Stop | SIGTERM to the process listening on the port of the URL | `marie down` | `marie down` |
| Restart | stop, wait for the port (15 s), start | `marie down`, `marie up` | `marie down`, `marie up` |
| Status | health check, listening process, state of `marie-postgres-dev` | `marie status` | `marie status` |
| Logs | `tail -F` of the server log | `marie logs` | `marie logs` |
| Web-App bauen | `pnpm web:build` | | |
| Aktualisieren | | `marie update` | `marie update` |
| Ship | | | `deploy/proxmox/ship.sh <host>` with `MARIE_TARGET_DIR=<folder>` |

"Ship" is the prominent button of the remote installation, which has no "Migration". The row shows the one of start and
stop that fits the status; the other one is in the "…" menu, with "Web-App bauen" and "Aktualisieren". Stop, restart,
update and ship of a production installation ask first. The state in the panel is `GET <url>/api/health`, every 10
seconds. The development server is started detached and keeps running when the app quits.

## Limits

- Password managers do not fill the sign-in by themselves; the shortcut of 1Password works (the owner, 2026-12-27).
- A web view is not Safari, and the web app's end-to-end tests run in Chromium.
- No start at login, no download yet.
- SSH must work with a key (`BatchMode`): no password is asked. A host that is not yet known is refused; connect once in
  a terminal first.
- "Stop" of the development server ends whatever listens on the port, also a server started elsewhere. The log of such a
  server is not available to the app.
- An address with a certificate the Mac does not trust (Caddy's internal authority, not yet installed) shows as
  "gestoppt".
- "ship" sends the committed `main`, not the working tree.
- Stopping the remote logs ends the SSH connection; `docker compose logs` on the server ends with its next line.
- One command per environment at a time; a followed log ends when another command of its environment starts.
- Node 24 has to be installed with nvm under `~/.nvm`.

## Checks by hand

No test covers these. None has been run with this app unless it is noted here. The notes of 2026-12-27 are the owner's
answer "everything works" to the points he was asked about, without details per point.

- [x] First start with taken-over settings; sign in; quit; start again: still signed in ("Angemeldet bleiben"; 2026-12-27).
- [ ] First start without settings, with the address of a real server typed in.
- [x] Password manager: its shortcut on the sign-in page and on the code (1Password, 2026-12-27).
- [x] A real invoice or estimate draft with unsaved input: close the tab (2026-12-27).
- [ ] The same: close the window, ⌘Q, reload. Each asks once.
- [ ] Upload a receipt through the file panel.
- [ ] Upload by dragging from Finder onto "Belege", on each of the two areas.
- [ ] Download a PDF, a CSV and the handover package; "Im Finder zeigen".
- [ ] A download on the bank's page: the question with host and file name, once "Abbrechen", once "Laden".
- [ ] Print an invoice page (⌘P).
- [ ] To the bank's sign-in and back.
- [ ] Two installations side by side: separate sign-ins, no shared tab bar, the development strip.
- [ ] An address with an untrusted certificate shows the explanation, no page.
- [ ] Stop the server with a window open, start it again: the page comes back by itself.
- [x] Quit with several tabs, start again: the same tabs (2026-12-27).
- [ ] "Server": a real command of each operated environment, its output, the question before a production action.
- [ ] Shut down the Mac with a window open, once with unsaved input.
- [x] Share menu: switch "MARIE" on in System Settings; share an attachment of Mail (2026-12-27).
- [ ] The same with a file of the Finder, a page of Preview, a picture of Photos; a click on the notification opens the
  receipt; share while signed out, then sign in; share while the app does not run.
- [ ] Scan with the iPhone from the toolbar, "Ablage", the panel and the shortcut, each arriving; several pages in one scan; a
  photo; with two installations, from the window of the one that is not the standard; the shortcut chosen and removed.
- [ ] A file on the Dock symbol.
- [ ] Updates, with the published app: "Nach Updates suchen …" with and without a new version; "Jetzt neu starten" in the
  panel, also while a command runs and with unsaved input; both switches off; a folder the person may not write to.
- [ ] VoiceOver: toolbar, tabs, panel, first start, settings, the error pages.
- [ ] The menu bar symbol with a menu bar manager (Thaw).
