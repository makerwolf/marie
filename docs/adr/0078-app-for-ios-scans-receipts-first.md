# ADR-0078: An app for iPhone and iPad: it scans receipts itself, shows the rest as the web app, and takes native areas one by one

- Status: accepted (2026-12-29), slice 1 built ("As built (slice 1, 2026-12-29)"). The owner scanned with it on an
  iPhone on the same day.
- Decided by: the owner chose the points under "Decided by the owner". Everything else is a proposal.
- Changes: ADR-0004 (point 3: this is the native app for iOS, but its aim is wider than a capture companion);
  ARCHITECTURE.md 6.6 (native apps in Swift instead of React Native)

## Context

Paper receipts are captured where they arise: at the till, in the car. Until now that meant the camera field of the web
app, without edge detection and without a queue, or the iPhone as the scanner of the Mac (ADR-0072).

## Decided by the owner (2026-12-29)

| Point | Decision |
|---|---|
| Main task | Scanning receipts. A scanned receipt is shown; then the person saves it or adds pages |
| The rest of MARIE | The web app inside the app, for now |
| Later | A native editor for invoices and estimates; a calculator that takes a spoken project and makes an estimate of it with the configured local model or a server at Hetzner |
| Architecture | Has to be ready for that now |

## Proposal

### 1. Swift, not React Native

ARCHITECTURE.md named React Native (Expo) as a candidate, to share code with the web app. What would be shared is small,
because the rules live in the server's commands and not in a client (ADR-0011). What this app needs is Apple's own: the document
scanner, the web view with its cookie store, speech. The app for the Mac already has the rules for addresses, the outbox and the
upload in Swift. Android is open and gets a decision of its own.

### 2. Three layers

| Layer | What it holds | Knows |
|---|---|---|
| `apple/MarieKit` | Rules without screens, shared with the app for the Mac: addresses, what a page may open, the outbox, the upload, a request with the person's session | nothing of either app |
| `ios/Packages/MarieMobile` | `MobileCore` (server, session, colours, texts) and one target per area: `ScanFeature`, `WebFeature` | an area knows `MobileCore`, never another area |
| `ios/App` | The app itself: puts the areas together, the first screen | everything |

A new native area is a target in `MarieMobile`, a case of `Area` in `ios/App/AppModel.swift` and a line on the first screen. As long as
an area has no native screen, its pages are those of the web app. An area can be replaced alone, and the web app stays
complete: nothing exists only on the phone.

### 3. One session, one way to the server

The person signs in on the web app's own page. Native parts send the same session (`SessionRequest` in `MarieKit`: the cookies of
the web view and the headers the server asks of a browser), as the app for the Mac does. No second sign-in, no token on
the phone, no change of the server. The page gets no way to call the app. What a native area does, it does through
`POST /api/commands/<name>`, the same commands as the web app and agents, so rules, rights and the audit log hold unchanged.

### 4. The scan

- A scan is kept on the device page by page from the first picture on, so it survives a call or the end of the app.
- "Speichern" makes one PDF of the pages and puts it in the outbox. It stays there until the server has said that it
  has it. Without a connection or a sign-in it waits, and the first screen says why.
- A scan belongs to the server that was set when it was saved. It goes to another one only when the person says so.
- It arrives through `receipt.capture`, as an expense in the inbox, like every other upload. Reading and booking stay as they are.

### 5. Native editors (later)

The drafts exist as commands (`estimate.draft_create`, `estimate.draft_update`, `invoice.draft_create`, …), and totals, tax and the
checks before issuing come from the server. An editor on the phone is therefore a screen over the same drafts: it calculates
nothing itself. Open is how the Swift types follow the command schemas: generated like `packages/web/src/api/generated.ts`,
decided with the first editor.

### 6. The calculator (built 2026-12-30, ADR-0079 slice 4)

Planned in [ADR-0079](0079-calculator-from-a-told-project-to-an-estimate-draft.md) since 2026-12-29, which departs from point 3: no price comes
from the model, marked or not.

The calculation belongs on the server, not in the app:

1. The app turns speech into text on the device. The person sees the text and corrects it.
2. A new command takes the text and starts a job. The server gives the model the text and the organization's items with
   their prices, through the model setting that exists: local (ADR-0056) or at a host of the operator's choice such as Hetzner (ADR-0063).
3. The model proposes lines: item, quantity, hours, and what it assumed. Prices come from the item catalogue; a
   price the model made up is marked as such. Sums are calculated by code, never by the model.
4. The result is an **estimate draft** with the assumptions beside it. The person checks and issues it. Nothing is sent by itself.

The web app and agents get the calculator with the same command, and no key of a model lies on a phone. It needs its own ADR:
which data the model may see at which host, how good it is on test projects, what is asked back when something is missing.

## As built (slice 1, 2026-12-29)

- iPhone and iPad from iOS 18, German and, for every other language, English, light and dark.
- First screen: "Beleg scannen", "Foto wählen", the receipts on their way with their state, "Buchhaltung" with the
  organization. No tab bar: the web app has its own navigation at the bottom.
- Apple's document scanner (`VNDocumentCameraViewController`). After it every page can be enlarged, moved and deleted;
  "Weitere Seite" opens the scanner again. A photo can be added as a page too.
- A page is kept as JPEG, at most as fine as A4 at 300 dpi, and goes into the PDF as it is. Above 15 MB for the whole receipt the
  pages are made smaller (200 dpi).
- Each server has a cookie store of its own. Another server means another sign-in.
- Checked in the simulator (iOS 27.3) against a throwaway server: connect, two photos as one receipt, the end of the
  app before saving, saving while signed out, sign-in, the receipt goes out by itself, opening it, still signed in after a restart.
  The tests also run on iOS 18.
- Since 2026-12-30: a scan, a told project and the receipts on their way are in no backup of the iPhone. Scan and project cannot be read
  while it is locked; the outbox can after the first unlocking, because a receipt saved right before locking is still being
  sent. A downloaded file is deleted when its preview closes. Downloads of another site are asked for or refused as on the Mac
  ([ADR-0072](0072-desktop-app-for-macos.md), section 2).
- Scanning on an iPhone worked (the owner, 2026-12-29, iOS 27.3).

### Limits

- A server with a certificate of its own, Tailscale and the way of other password managers to the code are not tried.
- iOS does not offer the one-time code above the keyboard (the owner with 1Password on 2026-12-29; shown in the simulator, iOS 27.3,
  with Apple's Passwords app: the same page with the same entry gets the offer in Safari and not in the app, whatever the markup of
  the field). E-mail address and password are offered. The code can be filled by hand through the field's menu ("Automatisch
  ausfüllen", "Passwörter"; tried with Apple's app only). Two ways to repair it, neither built or tried: signing in through the sheet of the system browser
  (`ASWebAuthenticationSession`), which needs a one-time handover of the session from the server to the app; or an associated
  domain, which ties a build of the app to one server and so does not suit an app for everybody's own server.
- A photo that was chosen is not straightened or cropped; only the scanner does that.
- Every scan is an expense; "Als Einnahme behandeln" on the receipt's page changes it.
- With the app in the background, sending goes on only for the short time iOS gives. The rest goes when the app is opened again.
- One server at a time.
- The list of receipts that arrived is empty after a restart of the app; what still waits stays.
- No share menu, no notifications, no approvals of its own, not in the App Store or TestFlight.

## Consequences

- `ios/` needs Xcode to build. The server and the web app do not need it, and `pnpm check` does not cover it; CI builds and tests it.
- A change in `apple/MarieKit` touches two apps.
- The version of the app does not depend on the server's as long as an area is the web app. "Projekt ansagen" is the first area of its own
  (ADR-0079, slice 4, 2026-12-30): it calls commands, and a server that does not know one (`unknown_command`) is answered with a sentence that it is too old.

## Alternatives considered

- **React Native (Expo):** also serves Android, but adds a third stack for an app whose first task is Apple's scanner.
- **Only the PWA:** no edge detection, and iOS gives a web page no dependable queue.
- **The whole app native at once:** a second product to maintain; area by area reaches the same place.
- **The calculator in the app:** keys on the phone, no use for web and agents, rules twice.

## Open for the owner

- The bundle id `io.github.makerwolf.marie.ios` cannot be changed once the app is in the App Store or TestFlight.
- How others get the app: TestFlight, the App Store, or building it themselves as today.
