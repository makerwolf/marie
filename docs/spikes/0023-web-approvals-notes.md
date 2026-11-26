# 0023: approvals, connected agents, bilingual sign-in pages, clean-up

Branch `feat/web-approvals`, on top of the merged web steps 1b, 2 and 3 and the MCP-on-real-sign-in work (0022). This note
says what was built, every change outside `packages/web`, what the clean-up measured, and what is left open.

## 1. The screens

**Freigaben (`/approvals`).** Open requests first. A card names the request in words ("Buchung festschreiben"), the agent
(by its grant: "Local agent", "Claude Code"), on whose behalf, and when. Under it, what would happen: the *preview that MARIE
computed from the stored input*, never the agent's own description. Renderers exist for `journal.post` (the entry as the
journal shows it, accounts by name), `journal.reverse` (the entry to reverse and the mirrored counter-entry),
`chart.install_*` (how many accounts would be created), `vat_return.mark_submitted` (period, date, estimated amount, which
period gets locked) and `vat_return.start_correction`. Any other command shows its preview, or without one its stored input
as a plain nested list with a sentence saying there is no preview: nothing is approved blind. The exact stored input is one
click away (`details`). `Freigeben` runs the command as the signed-in person; `Ablehnen` runs nothing. Keys: Tab or the
arrow keys move between cards, `a` approves and `d` declines the card that has the focus (ignored while typing); after a
decision the focus goes to the next card, or to the heading when none is left. A refusal by a business rule (422, for
example `period_filed`, or the draft was posted by a person in the meantime) leaves the action pending, with the rule's
reason in plain words next to its card; 409/404 (decided elsewhere) says so and refreshes. The navigation shows the count of
open approvals as a badge (an accessible "3 offene Freigaben"); the count is asked again every 30 seconds while the window is
in front and whenever it gets focus. "Entschieden" is the history, newest decision first, paged ("Ältere laden"): when
(date and time), what, which agent, approved or declined (a word and a shape), and by whom ("Ihnen" or "Einer anderen
Person": the API holds the user id, not a name). A row opens the preview and the input again.

**Verbundene Agenten (`/agents`).** One card per grant: client name, state (Aktiv, Beendet, Abgelaufen: a word and a
shape), created, **last used**, expiry, who connected it. The scopes are in plain language (the same words as the consent
page, from `@marie/shared-ui`), harmless first; the commands behind each scope, with their risk, are on demand. "Zugriff
beenden" asks first (a dialog that says it cannot be undone), then `agent.revoke_grant`; the agent's next call is refused
(e2e: through the MCP SDK client and on the wire, 401). "Aktivität anzeigen" lists what the agent changed (time, command, how:
approved by you or direct, and a link to the **journal entry or the receipt** it concerns), newest first, paged. "Beendete
Zugänge anzeigen" lists revoked grants. Below: "So verbinden Sie einen Agenten" with the exact line from the server's public
origin and client id, a read-only text box (selects on focus) and a copy button:

```
claude mcp add --transport http --client-id marie-local-agent --callback-port 43111 marie https://<public origin>/mcp
```

The callback port is the one of 0022 ("Connecting Claude Code"); that line was **not tried with a real Claude Code**.

The navigation got an area "Agenten" (`g` then `c`); it is hidden for the read-only accountant, like "Freigaben".

## 2. The sign-in and consent pages (`/oauth/interaction/...`)

German (Austria, formal "Sie") and English. The language is, in this order: the choice made with the language links on the page
(cookie `marie_lang`, path `/oauth`, SameSite=Lax, one year), the browser's `Accept-Language` (first language we speak, by
quality), German. The pages use the shared design tokens (light and dark follow the browser's colour scheme) and **no inline
style any more**: `<mount>/assets/tokens.css` and `<mount>/assets/pages.css` are served by the authorization server itself
(ETag, `no-cache`), and the policy is `default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'`
(before: `style-src 'nonce-…'`). Everything else of 0022 stays: HMAC token per interaction, same-origin check, uid + cookie,
`X-Frame-Options: DENY`, no scripts, the warning for clients the operator did not register, only offerable scopes, human-only
scopes never offered. Failed sign-in steps are shown in the page's language by their `reason` (wrong credentials, too many
attempts with the seconds, wrong code, expired step); unknown reasons fall back to the server's English text. The consent
lists each scope as words + level + "Befehle anzeigen (n)" (a `details` element, so no script); harmless scopes are ticked.

**One shared module.** `packages/shared-ui` (`@marie/shared-ui`, new) holds `tokens.css` (moved from `packages/web/src/styles`),
`negotiateLocale`, and `describeScope`/`describeRisk` (de and en). The browser app imports the Node-free entry
`@marie/shared-ui/browser`; the authorization server uses the main entry (it also reads the stylesheet). A test makes sure
every scope of the command registry has wording (so no scope appears as a bare technical name).

## 3. Server changes (everything outside `packages/web`)

| Where | Change |
|---|---|
| `core/commands.ts` | `PendingAction.decidedAt`; approve and decline set it from the command context's clock |
| `db/pending-store.ts` | `decided_at` is read and written (the column existed; `now()` only when no time is given) |
| `server/web/api.ts` | `GET /api/pending-actions`: adds `decidedAt`, `decidedByUserId`, `nextBefore`; `status=decided` (approved and declined together), `limit` (1 to 200, default 50), `before` (cursor `<decision time>|<id>`); decided actions newest first with a stable (time, id) cursor; 400 for a bad `status`, `limit` or `before`. New `GET /api/agent-connection` → `{ mcpUrl, issuer, clientId }` (403 for the read-only role) |
| `server/web/server.ts` | passes the connection data (known after the port is bound) to the API |
| `core/agents.ts`, `db/agent-grant-repository.ts` | `agent.list_activity` entries carry `subject: { kind: 'journal_entry' \| 'receipt', id } \| null`, read from the recorded output of the audited command (`activitySubject`) |
| `ledger` (+ `db/ledger-repository.ts`) | `journal.list` accepts `order: 'date'`: newest **entry date** first, equal dates newest created first; `afterId` is the last entry of the previous page and the position is the stable pair (entry date, id) (SQL row comparison; the in-memory repository is the twin). `oldest` and `newest` are unchanged |
| `country-api` | `FormLine.labels` (wording by locale; the first locale is the form's own), `FormSummaryItem.noteKey`, `forms.lineLabels(formKey, version)`; the conformance suite checks that the first locale is present, every locale is one of the module's and none is empty |
| `country-at` | English wording for the 45 lines of the U 30 (`uva/lines-en.ts`, typed so that every line has one, **unofficial**), `labels` on finalized lines, `noteKey: 'estimate_inferred'` on the amount-payable estimate |
| `ledger/vat-return-figures.ts`, `filings.ts` | `vat_return.compute/prepare/get` lines carry `labels`; summary items carry `noteKey`. Wording is not stored with a filing: it is resolved from the module whenever a filing is read (`prepare`, `get`), so stored filings show in every language the module has; the stored `note` text stays as the fallback |
| `auth-server` | pages in two languages, external stylesheet and `style-src 'self'`, `LoginResult` failures carry `reason` and `retryAfterSeconds` (and `server/web/agent-login.ts` fills them); `securityHeaders(styles)` instead of a nonce |
| `demo` (`browser.ts`, `flow.test.ts`) | the stand-in browser sends `Accept-Language: en` by default (`acceptLanguage` can be changed); the CSP test checks `style-src 'self'` and no inline style |
| `shared-ui` (new), `tsconfig.json`, three `package.json` | the new package and its wiring |

No migration, no new command (so the API client has the same 51 commands; only some output schemas grew). No other server
behaviour changed.

## 4. Clean-up

**pdf.js payload.** Shipped from `pdfjs-dist` under `/pdfjs/`: all `cmaps/` (169 files, they are needed for CJK documents),
all `standard_fonts/` (16 files) and from `wasm/` only the two JavaScript decoders (`jbig2_nowasm_fallback.js`,
`openjpeg_nowasm_fallback.js`) and the eight `LICENSE*` files (kept: the licences of what was bundled with them). Dropped:
`quickjs-eval.js/.wasm` (the sandbox that runs a PDF's JavaScript; MARIE never enables scripting), `jbig2.wasm`,
`openjpeg.wasm`, `qcms_bg.wasm` (blocked by the policy anyway: there is no `wasm-unsafe-eval`) and `iccs/` (its profile is used
only through the qcms module). `useWasm: false` makes pdf.js use the JavaScript decoders at once instead of trying `.wasm`
files. **Consequence:** without WebAssembly pdf.js cannot use ICC colour profiles; such colours are drawn from the alternate
colour space (a slight difference on some CMYK files, the normal pdf.js behaviour without wasm). `getDocument` gets
`enableScripting: false` and `isEvalSupported: false` explicitly (`PDF_OPTIONS`, pinned by a test); the page is drawn onto a
canvas with no annotation layer, no form layer and no link service, so nothing a PDF names can be opened. Tests: the build
test lists exactly the shipped files (names for `wasm/` and `standard_fonts/`, pattern for `cmaps/`) and fails on any `.wasm`,
`quickjs` or `.icc`; an e2e test opens a PDF with an OpenAction, a names tree, link, URI and form actions that would show an
alert, set a flag on the page and call out to `http://evil.example/…`, and proves that the page is drawn and nothing runs:
no dialog, no flag, no request to that address (not even blocked ones), no popup, no policy violation, no request for a
`.wasm` or a sandbox file.

**Bundle, before and after** (`vite build`, raw bytes; the first column is `main`):

| File | Before | After |
|---|---|---|
| entry `index-*.js` | 628,506 (gzip 189,116) | 595,548 (gzip 177,802) |
| `ReviewPage-*.js` (new, holds the document viewer) | in the entry | 47,730 (gzip 14,223) |
| `Settings-*.js` (new) | in the entry | 8,224 (gzip 2,541) |
| `QrCode-*.js` (new) | in the entry | 21,309 (gzip 7,553) |
| `pdf-*.js` (pdf.js, lazy, unchanged) | 444,231 | 444,231 |
| `pdf.worker.min-*.mjs` (lazy, unchanged) | 1,271,915 | 1,271,915 |
| `style-*.css` | 36,797 (gzip 7,648) | 41,810 (gzip 8,351) |
| `pdfjs/` data | 202 files, 3,369,297 | 195 files, 2,457,866 |
| whole `dist/` | 5,778,224 | 4,924,977 |

The entry got *smaller although it now carries two new screens* (approvals, connected agents), because the review page with
its viewer, the settings and the QR code moved out: they are separate files fetched when the route is opened (TanStack
`lazyRouteComponent`; the QR code with `React.lazy` inside the enrolment step). The build test pins that the QR library,
pdf.js and the settings page are not in the first file and keeps a budget for the entry (620 kB raw).

**VAT overview, "Hinweise".** The notes cell had `display: flex`, which stops a `td` from being a table cell: its row divider
disappeared. The cell is a plain `td` again with a `div` inside that stacks the notes. A component test pins the structure; an
e2e test reads the computed `display` and bottom border of every cell of every row.

**Form-line wording per locale; the estimate note as a key.** See the server table. The VAT period screen shows the wording of
the person's language; the English wording is marked ("Der Wortlaut der Zeilen ist eine inoffizielle Übersetzung von MARIE.
Maßgeblich ist das Formular in seiner deutschen Fassung." and its English twin) whenever it differs from the form's own text.
The estimate note is shown by its key (`vat.note.estimate_inferred`, in both languages); the module's English text is the
fallback for a key this app does not know.

**Journal order.** The journal asks for `order: 'date'` (newest entry date first, then newest created), with the cursor of the
server; tests on the in-memory repository, on PostgreSQL (paging through all entries with a page size of 3) and through the
command.

**Lock transparency.** An entry with VAT in the period of a submitted return says so on its page: "Gesperrt durch eine
eingereichte Umsatzsteuervoranmeldung", the period, the date it was marked as submitted, what that means (no reversal, no
posting of VAT into the period until a correction is started) and a link to the period. A booked receipt gets one line per
entry ("gesperrt (Zeitraum Juli 2026 eingereicht)" with the link). The information is the existing read-only
`vat_return.list` (status `submitted`); the browser only compares dates by the rule of the database (tax point of a line, the
entry date without one), the server stays the one that refuses.

## 5. Tests

* Component tests: preview renderers (all five shapes, the generic fallback, command titles), approve, decline, refusal stays
  pending, decided elsewhere, keyboard `a`/`d` with focus handling, the badge with interval and focus refetch (fake timers),
  history with paging, English; the grants list (scopes in words, commands on demand, created/last used/expiry, ended grants),
  the revoke dialog (and its failure), activity with links and paging, the connect line and its copy button; lock rules;
  wording by locale; the "Hinweise" structure.
* Server tests: the pending list and history on PostgreSQL (who, when, paging, bad parameters), `GET /api/agent-connection`,
  activity `subject`, `journal.list` `date` on three levels, `lineLabels` and the conformance check, the pages' language,
  cookie, stylesheets and CSP in the demo flow, wording coverage of every registry scope.
* End to end (33 tests in 6 files; new: `approvals.spec.ts` with 7 and `pdf-scripts.spec.ts` with 1). `approvals.spec.ts` runs a **real OAuth flow in a browser**
  (sign-in with e-mail, password and a TOTP code, consent, PKCE, token exchange), in German light and English dark; an **MCP SDK
  client** calls `booking.record_expense` and `journal.post` with the token; the badge, the preview, approve from the keyboard
  (entry posted, history says who and when), decline (entry stays a draft), a refusal that leaves the action pending, the
  agents screen with last use and activity, the copy button (clipboard read back), and revoke: the next call fails (401).
  axe finds no serious or critical violation on the app screens and on the `/oauth` pages in four combinations (German and
  English, light and dark), nor on a phone (360 px, no horizontal scrolling). `pdf-scripts.spec.ts` is the PDF test above.
  Screenshots: `.data/e2e-screenshots/<locale>-<theme>/` (60 to 68, and `phone-*`).

## 6. Deviations and open questions

* **Lock information is computed in the browser** from `vat_return.list`, not delivered by a new server field. If the owner
  wants the server to say it (`journal.get` with a `lock`), it is a small addition; the rule would then live in one place.
* **No ICC colours** (see 4): allowing `'wasm-unsafe-eval'` in the content security policy would bring them back, at the price
  of a looser policy. Not done.
* **The English wording of the form lines is the module's own and unofficial.** It has not been looked at by a tax advisor;
  the screens say so. (`reviewedByTaxAdvisor` is false for every line source.)
* **The connect line was not tried with a real Claude Code** (0022 said the same). The page prints `--callback-port 43111`.
* **History names no person**: the API holds the id of the user who decided, not a name; the screen says "Ihnen" or
  "Einer anderen Person". A user directory is needed for names.
* **Decline has no reason** (the command has none); the agent only learns that it was declined.
* **`activitySubject` reads the audit output by command name.** A new command that should link to an entry or a receipt needs a
  line there; unknown commands link to nothing.
* The consent page orders scopes by their highest level (harmless first); the registry's own order is alphabetical.
* `packages/web/src/styles/tokens.css` moved to `packages/shared-ui/tokens.css` (0019 names the old place). The app needs
  `pnpm build` (or `tsc -b`) before `vite` for development, because it imports the built `@marie/shared-ui`.
