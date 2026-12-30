# ADR-0072: A desktop app for macOS: MARIE in a window of its own, with the iPhone as scanner

- Status: accepted (2026-12-25), slice 1 built (2026-12-26, "As built (slice
  1)") and tried by the owner (2026-12-27). Slice 0 was tried before ("What
  slice 0 showed"). Slice 2 is built and tried on the
  owner's Mac, first published with `2026.12.0-alpha.8` on 2026-12-27 ("As built (slice 2, 2026-12-27)"). The share menu
  (slice 5) was built before it on the owner's request ("As built (share menu,
  2026-12-27)").
- Slice 3 is built ("As built (slice 3, 2026-12-27)"); the owner scanned with it on
  the same day.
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
  Addresses that may not be opened again (sign-in, invitation, the bank's
  pages) are not written down either (2026-12-30).
- With the last window closed the app stays in the menu bar.

What the window has to do that a browser does by itself:

| Matter | Behaviour |
|---|---|
| Link of MARIE in a new tab | A new tab of the same installation |
| Link to another site | The default browser |
| Sign-in at the bank (YAXI) | Leaves MARIE in the same tab and comes back (`lib/navigation.ts`). It has to stay in the window, because the browser has no session. A strip names the foreign host until the return |
| Download | Into "Downloads", with a notice; also for files the page builds itself. Since 2026-12-30: a file of another site only after a question that names host and file; from a frame of another site, or over plain http outside private networks, refused |
| Dialog of a page | Titled with the site of the frame that opened it, "MARIE" only for the installation's own (2026-12-30) |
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
   into a shared folder; the outbox does the rest. Built on 2026-12-27, with
   the outbox of slice 3.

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

- Not reported by a person: the file panel, dragging files, printing, the
  bank, an untrusted certificate, ⌘Q with an open question, shutting down the
  Mac, VoiceOver, macOS 14, a server command out of the window.
- Pages without a `beforeunload` answer (contacts, most settings) close without
  a question.
- A page in a hidden window does not draw a PDF until the window is seen
  (macOS pauses it); this is how the web view works, not a fault of the page.
- The CI job (`macos-app`, runner `xcode-27`) never ran; whether the tests of
  the windows pass on GitHub's machine is not known.

Tried by the owner (2026-12-27, macOS 27.3, with his own installations): the
take-over of the helper's settings (three installations, server control on),
which was also read from the stored settings. Asked about the sign-in with the
shortcut of 1Password, about sign-in and tabs after a restart and about the
question at ⌘W with unsaved input, the owner answered "Alles klappt"
(everything works), without details per point.

## As built (share menu, 2026-12-27)

On the owner's request before slice 2: a receipt goes from the share menu of
any app into the inbox of the standard installation. It follows section 5; the
outbox is the one slice 3 will use.

Decided while building:

- **The outbox is the folder of the app group.** So there is one copy and no
  handing over. A file lies in a folder of its own and keeps its name.
- **Without a team no share menu.** `build-app.sh` alone signs ad hoc and leaves
  the extension out; `--signed` takes the certificate for development. The one
  for publishing ("Developer ID", slice 2) is not needed for it.
- **The server reads the receipt at once** where reading is set up. The web app
  asks first what a document is for; sharing asks nothing.
- **Notifications say no file name,** only how many and where: they may show on a
  locked screen. The panel shows the names.
- Sent twice, a file is one receipt, because the server knows its bytes. The copy
  is therefore deleted only after the server's answer.
- Anything else that answers in place of MARIE (a proxy's sign-in page) counts as
  "waits", never as delivered.

Tried on macOS 27.3 with a copy under another identifier, a real MARIE server and
invented files, shared through macOS itself: PDF, HEIC and a picture without a
file, several at once, with the app running and not running (it was started), and
files that had waited. The upload alone: the same file again, a wrong kind, an
empty file, one of 21 MB, an ended session. What came out of it: the extension
cannot read the app's bundle; macOS does not offer a new extension until the
person switches it on; `NSLog` of an extension is blacked out in the log.

Limits:

- The owner used it on 2026-12-27 with the build signed for development and
  answered "Klappt" (it works) to sharing an attachment out of Mail, without
  details. Not reported: Preview, Photos, the click on a notification, sharing
  while signed out, macOS 14.
- The person cannot choose the installation, the direction or the organization
  while sharing.
- A started app opens its windows as always, also when sharing started it.
- A file that was refused by the size may be reported as such only by a guess: a
  server can hang up before its answer is read (above 20 MB).
- Whether a build signed for publishing keeps the outbox of one signed for
  development is not known; both have the same team.

## Slice 2 in steps

Worked out on 2026-12-27 from the pages of Sparkle and Apple (see "Sources"),
approved by the owner on the same day, with points 4 and 5 of "For the owner"
as proposed. Nothing is published by it: a release and a
push stay the owner's order.

1. **Building.** One script part that puts the bundle together, used by
   `build-app.sh` and `release.sh`. The growing build number of section 7, as a
   rule in a tested place. Sparkle 2.11.1 as the first dependency, pinned
   exactly, without its XPC services (the app has no sandbox), its licence text
   in the bundle. Built for Apple and Intel processors: macOS 14 to 26 run on
   both, and Xcode 27.3 still builds both, with a warning that Intel is
   deprecated (tried on 2026-12-27; the program has 4.9 MB). Intel is dropped
   when Xcode drops it.
2. **Updates in the app.** "Nach Updates suchen …" in the menu, two switches in
   the settings (look for updates, install them by themselves). Both are on
   from the start: once a day the app asks `makerwolf.github.io`; Sparkle's
   system profile stays off. An update is loaded quietly
   and installed when the app quits. The panel and the menu say that one is
   ready, because an app without a Dock symbol must not open a window by itself.
   While a command runs, the restart waits; a tab with unsaved input asks as at
   ⌘Q. A build of one's own has no feed address and never starts the updater.
3. **`macos/release.sh`.** Refuses a changed tree and a commit without the tag of
   the version. Signs from the inside out with the hardened runtime and a time
   stamp (never `--deep`), makes a disk image with a link to "Programme", signs
   it, has it notarized, staples the ticket and checks the result as Gatekeeper
   does. The extension of the share menu is signed with it and built for both
   processors too. Then it writes the signed feed to `site/public/appcast.xml` and prints
   the commands that publish. It does not publish by itself. The order
   matters: first the disk image into the GitHub release, then the feed. A dry
   run without certificate and Apple goes through all other steps.
4. **Trying an update.** With throw-away copies (identifier `….marie.check`), a
   throw-away key in a file and a feed on `127.0.0.1`: found, loaded, installed
   at quitting, settings and tabs still there; refused with a wrong signature of
   the image, a wrong signature of the feed and an older build number; put off
   while a command runs.
5. **Completion.** Handbook (installing from the disk image, updates),
   `macos/README.md`, "Versions and releases" in `CONTRIBUTING.md`, the download
   on the website, a build of the bundle in the CI.

Decided while working it out:

- **The feed is signed too** (`SURequireSignedFeed`,
  `SUVerifyUpdateBeforeExtraction`, `SURequireFeedBundleIdentifier`). The app can
  start shell commands, so whoever gets into the website must not be able to
  offer an update or to write its text. If the key is lost, Sparkle accepts a
  feed without a valid signature after 20 days, and the key can be changed
  with a notarized disk image signed with the same certificate.
- **No differences between versions** (delta updates): the app has a few
  megabytes.
- **A release of MARIE without a change of the app brings no version of the app.**
  Otherwise people would get updates in which nothing is new. If there is one,
  it carries the version of MARIE.
- **One feed for all.** All releases are pre-releases so far. A channel of its own
  for them comes with the first release that is none.

What only the owner can do, after step 4:

1. Create the certificate "Developer ID Application": Xcode, "Settings",
   "Accounts", or the developer account on the web. Only the account holder can.
   Done on 2026-12-27.
2. Store an app-specific password for the notarization in the keychain
   (`xcrun notarytool store-credentials`).
3. Make the key for updates (`generate_keys`, a tool of Sparkle), keep a copy
   outside the Mac, and hand over the public part.
4. Run `release.sh`, then install the disk image on a second Mac or in a second
   account of macOS, where nothing of MARIE is known.
5. Give the word for the first publication.

Slice 2 is done when a notarized version updated itself to a newer one on a Mac
that did not build it. Until then nobody else gets the app.

Not known: whether the app works on an Intel Mac.

## As built (slice 2, 2026-12-27)

Steps 1 to 5 of "Slice 2 in steps", except the download on the website, which
waits for something to download. How to publish: `macos/README.md`.

Decided while building:

- **The feed names one version,** the newest. Older ones are only needed once a
  version asks for a newer macOS.
- **The feed's text is a link** to the release on GitHub: the changelog is about
  the whole of MARIE and in English.
- **A dry run has another bundle identifier** (`….check`), so that macOS does not
  know two apps by the real one.
- **With "install" switched off, a new version is shown in the panel** and opens
  Sparkle's window only at a click.

Tried on macOS 27.3 with two throw-away copies signed with "Developer ID
Application", a throw-away key and a feed on this Mac:

| Tried | Result |
|---|---|
| A newer version | Loaded within a second, installed at quitting, signature valid |
| "Restart now", called by a changed copy, not by a click | The new version started by itself, with both tabs |
| Settings, tabs, a cookie | Still there after the update |
| A build of one's own (development certificate) replaced by the published one | Settings, tabs and the cookie still there |
| One byte of the image changed | Refused before unpacking |
| One word of the feed changed | Refused, the image is not loaded |
| Feed and image signed with another key | Refused |
| An older version in the feed | Ignored |

Limits:

- Not tried: the notarization, Gatekeeper's answer and a download through a
  browser; the buttons and the menu by hand; Sparkle's own windows; a second Mac,
  an Intel Mac, macOS 14.
- That a restart waits for a running command is covered by unit tests only. A
  person who quits all the same ("Trotzdem beenden") installs the update too.
- Replacing an app signed ad hoc was not tried, only one signed for
  development.
- After a version is loaded, the app looks for no newer one until it was
  quit.

## Risks

- **Passwords.** No filling by itself (slice 0), only with the shortcut of the
  password manager. Passkeys, which MARIE does not have, would need a
  permission from Apple.
- **A revoked certificate** stops every copy that was signed with it from
  starting. An expired one does not: installed apps go on, only a new
  version needs a new certificate.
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

## As built (slice 3, 2026-12-27)

Scanning from all four places, files on the Dock symbol and "Open with", all
through the outbox of the share menu.

Decided while building:

- **A scan remembers its installation** in the name of its folder in the outbox.
  If that installation is removed, the scan waits; it is never sent to another
  one. What was started without a window goes to the standard at the time of
  sending, as a shared file does.
- **The menu names the installation** and Apple's conditions below the entry,
  because an iPhone that is missing from the list explains nothing.
- **"Discard" moves to the Trash** instead of deleting, also for shared files:
  nothing else holds a scan. A scan that cannot be stored is said at once.
- **The shortcut needs two modifier keys,** one of them ⌃ or ⌘: with one, a
  person could take ⌘C from every program.
- **More than 20 files at once ask first.** Fewer go out without a question.
- **MARIE offers itself for PDF, pictures and XML as an alternative only** and does
  not become the program that opens them.
- **Scanning works in a build without a team** too; its outbox lies in the app's
  own folder and is taken over by a build with one.

Tried on macOS 27.3 with a copy under another identifier and a real MARIE server
with invented files: the borrowed entry can be chosen, with the devices below
it, from the toolbar and at the pointer while the app is hidden, and is back in
"Ablage" afterwards; "Open with" arrives with the app running and not running;
Preview stays the program for PDF and PNG.

Limits:

- The owner scanned with it (2026-12-27), also from the panel while a window of
  the development was in front: the receipt arrived in the standard installation.
  How AppKit finds the receiver once the phone is done is not documented, so this
  case is worth a look after a new macOS. The tests use an invented pasteboard.
- Not tried: a photo, the choice of the shortcut by hand, the Dock symbol.
- No "Ablehnen" in the notice (point 1 of "For the owner").
- The direction cannot be chosen while scanning; it is an expense.

## For the owner

1. A scan of the wrong thing is in the inbox at once. Should the notice offer
   "Ablehnen"? Proposed: yes.
2. Which global shortcut? Built as proposed: none is set, the person chooses one.
3. Should the app start at login? Proposed: a switch, off.
4. Decided on 2026-12-27: updates are installed by themselves from the start,
   with a switch to turn it off.
5. Decided on 2026-12-27: the app appears for others with the first release of
   MARIE after slice 2, not only after scanning (slice 3).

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
- [Basic setup](https://sparkle-project.org/documentation/), [settings](https://sparkle-project.org/documentation/customization/), [signing without Xcode's export and removing the XPC services](https://sparkle-project.org/documentation/sandboxing/), [reminders for apps without a Dock symbol](https://sparkle-project.org/documentation/gentle-reminders/) (Sparkle, read on 2026-12-27)
- [Notarizing macOS software before distribution](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution), [customizing the notarization workflow](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow) (Apple, read on 2026-12-27)
- [Creating distribution-signed code for the Mac](https://developer.apple.com/documentation/xcode/creating-distribution-signed-code-for-the-mac), [packaging Mac software for distribution](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution) (Apple, read on 2026-12-27)
- [Create Developer ID certificates](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/) (Apple, read on 2026-12-27: who can, expiry, revocation)
