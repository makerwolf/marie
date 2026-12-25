# ADR-0072: A desktop app for macOS: MARIE in a window of its own, with the iPhone as scanner

- Status: accepted (2026-12-25), slice 1 built (2026-12-26, "As built (slice
  1)"). Slice 0 was tried before ("What slice 0 showed").
- Decided by: the owner chose the points under "Decided by the owner" on
  2026-12-25. Everything else is a proposal.
- Changes: ADR-0004 (a client for the desktop besides the browser). The
  menu bar helper of `macos/` becomes a part of this app.

## Context

The menu bar helper ([macos/README.md](../../macos/README.md)) operates
three installations: development, production on this Mac, production on a
server. It opens MARIE in the browser and knows nothing of what is in it.

The owner wants it to grow into a desktop app: MARIE in a window with tabs,
a switch between that and the helper, and the camera of an iPhone as a
document scanner.

## Decided by the owner (2026-12-25)

| Point | Decision |
|---|---|
| For whom | All users of MARIE. Server control is off until a person switches it on |
| Switch | Both at once: the menu bar symbol and its panel stay; the window has a switch "Buchhaltung \| Server" |
| Names | The app is "MARIE", its areas are "Buchhaltung" and "Server" (English: "Bookkeeping", "Servers") |
| Installations | All of them can be opened, each with a sign-in of its own; development is marked |
| Tabs | The tabs of macOS, not a tab bar of our own |
| After a scan | Uploaded at once, without a question |
| Distribution | Notarized from the first published version (the owner is a member of the Apple Developer Program) |
| Updates | By themselves, with Sparkle |
| Notifications | Waiting approvals, new inquiries, new bank movements |
| Also | Files on the Dock symbol and "Open with", a scan from the menu bar with a global shortcut, the share menu |

## Proposal

### 1. The app shows the web app and adds what a browser cannot do

The bookkeeping stays the web app of the server, shown in a `WKWebView`. The
app holds no screen of the bookkeeping, so its version does not depend on the
version of the server.

- **No bridge.** The page gets no way to call the app (no script message
  handler). Server control starts shell commands on the Mac; a page must
  never reach it.
- For uploads and notifications the app calls the HTTP API with the session
  of the person, taken from the cookie store of that installation. It sends
  the headers the server asks of a browser (`X-Marie-Request`, `Origin`;
  `packages/server/src/web/security.ts`). No change of the server.
- An action is the person's own, not an agent's: it is the same session.

### 2. Windows, tabs, installations

- A window belongs to one installation for good. Tabs of one installation
  share a group (`tabbingIdentifier`); two installations never mix in one tab
  bar. Choosing another one in the toolbar goes to its window.
- Each installation has a cookie store of its own
  (`WKWebsiteDataStore(forIdentifier:)`, macOS 14). This is needed, not only
  tidy: cookies do not know ports, so development and the local production,
  both on `127.0.0.1`, would sign each other out. Another address for an
  installation means a new, empty store.
- The switch holds per tab. "Server" lies over the page, which stays loaded.
  It shows what the panel shows, with the output beside it. Without server
  control there is no switch.
- Development is marked by a coloured strip and the word "Entwicklung".
- The title of a tab is the title of the page (`PageHeader.tsx` sets it).
- Open tabs come back at the next start (their addresses, not their input).
- With the last window closed the app stays in the menu bar.

What the window has to do that a browser does by itself:

| Matter | Behaviour |
|---|---|
| Link of MARIE in a new tab | A new tab of the same installation |
| Link to another site | The default browser |
| Sign-in at the bank (YAXI) | Leaves MARIE in the same tab and comes back (`lib/navigation.ts`). It has to stay in the window, because the browser has no session. A strip names the foreign host until the return |
| Download | Into "Downloads", with a notice; also for files the page builds itself |
| Unsaved input | Closing a tab does not ask the page by itself; the app has to ask it before (`useDraftEditor.ts` answers `beforeunload`) |
| Certificate the Mac does not trust | A page that explains how to trust it. No "continue anyway" |
| Server does not answer | A page with "Erneut versuchen", and "Starten" with server control |
| Plain HTTP | Only for this Mac and private networks |
| Shortcuts | ⌘K, ⌘S and ⌘↩ belong to the page |

### 3. First start

A new person gives the address of the server; the app checks
`/api/health` and opens the sign-in. "Server control" is a switch in the
settings. An existing helper keeps its settings and has it on.

### 4. Scanning with the iPhone

Apple's Continuity Camera does this: "Import from iPhone or iPad, Scan
Documents" opens Apple's scanner on the phone, with edge detection and
several pages, and hands the result to the app. No app on the iPhone is
needed. Conditions of Apple: the same Apple Account on both devices, Wi-Fi
and Bluetooth on, and the phone near the Mac.

- The menu is AppKit's (`NSMenuItem.importFromDeviceIdentifier`), not
  SwiftUI's: with SwiftUI the entries were reported to stay disabled once a
  window had shown a `Toggle`, and our settings have some.
- macOS enables only the entry of the menu "Ablage"; a second one with the same
  identifier stays grey (measured, slice 0). The other places lend that entry
  to their own menu while it is open.
- It stands in the toolbar ("Scannen"), in the menu "Ablage", in the panel of
  the menu bar, and opens at the pointer with a global shortcut. The
  documented way always leads through this menu, so a scan is: open, choose
  the device's "Scan Documents", photograph, save.
- One scan is one receipt, whatever its number of pages. Several receipts in
  one scan are taken apart with "Beleg teilen" (ADR-0066), which makes no
  proposal for scans.
- A single photo is turned into JPEG: the server takes PDF, JPEG and PNG.
- Uploaded at once as an expense. The direction can be changed on the review
  page while the receipt is not booked.
- The notice afterwards says where it went (installation, organization), or
  that the file was there already, and opens the receipt.

### 5. One way in for every file

Scan, Dock symbol, "Open with" and the share menu use one outbox.

- The file lies in the app's folder until the server has confirmed it, then
  it is deleted. Without a session or a connection it waits, visibly, and
  goes out after the next sign-in.
- It goes to the standard installation of the settings, from a window to the
  installation of that window. Development is never the standard by itself.
- The organization is the one the session is in.
- Limit: 20 MB per file, as on the server. The scans tried had 0.9 to 1.4 MB
  a page, so a scan of some fifteen pages reaches it: the notice then says so,
  and the file stays on the Mac. Bank statements are not taken.

### 6. Notifications

- Asked every 60 seconds, per installation with a session. Development: off.
- Approvals from `/api/pending-actions`, inquiries from `inquiry.counts`, bank
  movements from the counts of `bank_statement.list`.
- A session without "Angemeldet bleiben" ends after four hours without a
  request. Asking in the background would keep it alive for days. The app
  therefore asks without an open window only when the session is a remembered
  one (`session.remembered` of `/api/auth/session`).
- The text has counts, no names and no amounts: it may show on a locked
  screen.
- The number on the Dock symbol is approvals plus inquiries. Bank movements
  are not in it: they can be hundreds after a statement.
- Nothing about an installation whose window is in front.

### 7. Building, signing, updates

- `macos/` stays the place. The package becomes `Marie` and `MarieCore`, the
  app "MARIE.app" with the identifier `io.github.makerwolf.marie`. It is
  changed now, because it cannot be changed once others have the app. The
  settings of the helper are taken over once. The symbol keeps its name for
  menu bar managers, but Thaw may have to sort it in again.
- `build-app.sh` stays for a build of one's own: signed ad hoc, without
  updates.
- `macos/release.sh` builds, signs with "Developer ID Application" and the
  hardened runtime, has it notarized and writes the disk image and the
  update feed. It runs on the owner's Mac: the signing keys do not go to
  GitHub. Team and identity come from the environment, not the repository.
- Sparkle 2 is the first dependency of the app. The feed lies on the
  website (`https://makerwolf.github.io/marie/appcast.xml`), because the
  address of the "latest" release on GitHub leaves out pre-releases, and all
  releases so far are such.
- The build number must grow with every release. Today it does not:
  `build-app.sh` cuts `2026.12.0-alpha.7` to `2026.12.0`, the same for every
  alpha. Proposed: `2026.12.<N × 1000 + step>`, with the step `k` for
  `alpha.k`, `300 + k` for `beta.k` and `999` for the release.
- The app appears with a release of MARIE, not with a rhythm of its own.
- No update is installed while a command of the server control runs.
- Not in the Mac App Store: its sandbox does not allow the server control.
- macOS 14 stays the oldest version.

## Slices

Each slice can be used by itself.

0. **Trial, thrown away afterwards.** Done on 2026-12-25, see "What slice 0
   showed".
1. **The window.** New name and identifier, taking over the settings, first
   start, window, tabs, switch, installations, the table of section 2.
2. **The release.** Signing, notarization, disk image, Sparkle, feed. Before
   the first publication, because a version without Sparkle never updates.
3. **Scanning and files.** Outbox, scanner in all four places, Dock symbol,
   "Open with".
4. **Notifications** and the number on the Dock symbol.
5. **Share menu.** An extension with a sandbox of its own that puts the file
   into a shared folder; the outbox does the rest.

Tests: the rules (which address opens where, build number, outbox, cookies
and headers, what is new since the last look) lie in `MarieCore` and are
tested with `swift test`; the look with pictures as today (`--snapshot`);
window, scan and update by hand after a list in `macos/README.md`. A job
with `swift test` on a macOS runner joins the CI.

Each slice changes the handbook: a new page "Die App für den Mac".

## What slice 0 showed (2026-12-25)

The probe and its self-check are described in
[spike 0046](../spikes/0046-desktop-app-notes.md); macOS 27.3, the owner's
iPhone.

| Question | Answer |
|---|---|
| Does a scan arrive? | Yes, from "Ablage" at once. From the toolbar, the panel and the shortcut the entry was grey at first; after the correction the owner reports that it arrives from all of them |
| In which format? | One PDF per scan, pages as pictures without a text layer, page size US Letter. A single photo was not tried |
| Does 1Password fill the sign-in? | Not by itself. Its own shortcut was not tried |
| Are the sign-ins of two installations apart, can the app use the session, is unsaved input noticed, do downloads and new tabs work? | Yes, against test servers |
| Can the share extension be built without an Xcode project? | Yes, and macOS knows it once it is signed with a team. Sharing a file was not tried |
| Does the bank's sign-in come back? | Not tried |

What was not tried goes to the slice that needs it: the shortcut of
1Password, the question in a real draft and the bank to slice 1, the photo to
slice 3, sharing to slice 5.

## Slice 1 in steps

Each step ends with a program that runs.

1. **Name and settings.** Package `Marie` and `MarieCore`, "MARIE.app" with its
   new identifier. The settings are taken over once and become a list of
   installations, each with a name, an address, a store and, if it is
   operated from here, its commands. "Server-Steuerung" as a switch: on where
   settings were taken over, else off. Panel and commands work as before.
2. **Rules in `MarieCore`, with tests.** Which addresses are allowed and which
   open where; what may be logged; a new store for a new address.
3. **The window.** Tabs, toolbar, choice of the installation, marking of the
   development, strip of a foreign host, downloads, the pages for a server
   that does not answer and for an untrusted certificate, open tabs at the
   next start, first start with an address. The question about unsaved input
   comes for a tab, a window and ⌘Q (the probe did not ask at ⌘Q).
4. **The area "Server".** The switch in the toolbar; state, commands and output
   in the window, from the parts the panel has.
5. **Completion.** Pictures with `--snapshot`, the list of checks by hand,
   `swift test` on a macOS runner in the CI, `macos/README.md`, the handbook
   page "Die App für den Mac".

Slice 1 is done when the owner can work a day in the window instead of the
browser: sign in, book a receipt, write an invoice, download its PDF, go to
the bank and come back; and when everything the helper did still works.

Not in slice 1: scanning, notifications, updates, signing for others. It is
built on the Mac that runs it, like the helper today. The old "MARIE
Helper.app" has to be quit and removed by hand, otherwise two symbols stand in
the menu bar.

## As built (slice 1, 2026-12-26)

All five steps, in `macos/`; what a person does with it is in the
[handbook](../handbuch/app-fuer-mac.md), how it is built and what no test
covers in [macos/README.md](../../macos/README.md).

Decided while building:

- Taken-over settings make the server the standard installation if it had an
  address, not the installation on this Mac.
- The red close button and ⌘W close one tab, ⇧⌘W the window. At most 20 tabs
  are opened again; sign-in pages and foreign pages are not.
- Another origin for an installation gives it a new, empty store; the old one
  is removed. The app asks first when a tab holds input.
- "Trotzdem speichern" is offered only when nothing answers at an address, not
  for an untrusted certificate or another program.
- The web view names itself as Safari with "MARIE/<version>" at the end, so
  the list of sessions says "Safari · macOS" and cannot tell the two apart.
- The app has no way for a page to call it, and no script runs in a page
  except the question about unsaved input.

Tried once by script against a real MARIE server with invented data
(2026-12-26): signing in with password and code, the list of sessions, an
invoice draft and a receipt review that report unsaved input and stop doing so
once saved (the draft), a PDF drawn by the viewer, its download with the same
bytes, a second tab that is signed in and another store that is not.

Limits:

- Never used by a person: the started app, the real take-over of settings, the
  file panel, dragging files, printing, the bank, an untrusted certificate,
  the shortcuts, ⌘Q with an open question, shutting down the Mac, VoiceOver, a
  password manager's shortcut, macOS 14, a server command out of the window.
- Pages without a `beforeunload` answer (contacts, most settings) close without
  a question.
- A page in a hidden window does not draw a PDF until the window is seen
  (macOS pauses it); this is how the web view works, not a fault of the page.
- The CI job (`macos-app`, runner `xcode-27`) never ran; whether the tests of
  the windows pass on GitHub's machine is not known.

## Risks

- **Passwords.** No filling by itself (slice 0). Without a shortcut that works
  the sign-in is typed in, at "Angemeldet bleiben" every 30 days. Passkeys,
  which MARIE does not have, would need a permission from Apple.
- **The lent menu entry** is not documented by Apple; an update of macOS can
  end it. The entry in "Ablage" is the documented way and stays.
- **A web view is not Safari.** What the e2e tests cover runs in Chromium.
- **Sparkle can replace the app**, which can start shell commands. Its
  signing key is as sensitive as the certificate: in the keychain, with a
  copy outside the Mac.

## Not in this plan

- An app for the iPhone (ADR-0004, point 3). Scanning away from the desk
  stays there.
- An app for Windows or Linux.
- Bookkeeping without a connection to the server.
- A free list of servers for a tax office with many clients. The settings
  are stored as a list from slice 1, so it can follow.

## For the owner

1. A scan of the wrong thing is in the inbox at once. Should the notice offer
   "Ablehnen"? Proposed: yes.
2. Which global shortcut? Proposed: none is set, the person chooses one.
3. Should the app start at login? Proposed: a switch, off.

## Alternatives considered

- **Two apps** (MARIE and MARIE Helper): cleaner for people who operate no
  server, but two builds and no switch.
- **Either window or menu bar as a mode:** the panel is most useful beside
  the window.
- **Electron or Tauri:** one code base for Windows too, but no access to
  Apple's scanner without native code, and the helper would be written
  again.
- **The website as an app from the Dock** (Safari): exists today without any
  work, but has no scanner, no outbox and no server control.
- **Handing the scan to the page:** reuses the dialogs of the web app, but
  needs an open, signed-in page, which a scan from the menu bar has not.

## Sources

- [Supporting Continuity Camera in Your Mac App](https://developer.apple.com/documentation/appkit/supporting-continuity-camera-in-your-mac-app) (Apple)
- [Continuity Camera: scan documents or take a picture](https://support.apple.com/102332) (Apple: conditions, the scan is a PDF)
- [SwiftUI Breaks Continuity Camera](https://mjtsai.com/blog/2024/08/30/swiftui-breaks-continuity-camera/) (Michael Tsai, 2024; not tried on macOS 27)
- [WKWebView password autofill](https://developer.apple.com/forums/thread/654338) (Apple forum, known from a search result only)
- [Publishing an update](https://sparkle-project.org/documentation/publishing/) (Sparkle)
