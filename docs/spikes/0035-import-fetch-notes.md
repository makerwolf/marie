# Notes: fetching the export with a token (ADR-0024, step 4a)

2026-12-01. Decision: [ADR-0024](../adr/0024-import-in-the-web-app.md), section 3 ("Later: the server fetches the export"); the seal:
[ADR-0022](../adr/0022-open-years-from-another-system.md), section 6. Part 1 is the server side (step 4a); the screen (step 4b) is described at the end. Nothing here
was reviewed by a tax advisor, and nothing was tested against the real service: every test uses a fake `fetch`.

## Built

- **One implementation.** The fetching and the sealing of `scripts/sevdesk-export.mjs` moved into `@marie/import-sevdesk`
  (`packages/import-sevdesk/src/fetch-export.ts`, `fetchExport`). It has no global state: token, output directory, `fetch`, clock, delay,
  `AbortSignal`, progress callback and the `allFiles` switch are its options. The script keeps its command line, its token source
  (`private/sevdesk.env`), its output folder (`private/sevdesk-export`) and its printed summary; it now imports the **built** package
  (`packages/import-sevdesk/dist`), so `pnpm build` (or any `pnpm` script that runs `tsc -b`) comes first, and it says so if the package is
  not built. The field statistics of the summary stay in the script and reach the module through the `analyze` option. The manifest
  functions the script exports (`buildManifest`, `serializeManifest`) are the module's.
- **Rules fixed in the code of the module** (not configurable by environment or input; tests inject `fetch`):
  - the base is `https://my.sevdesk.de/api/v1`; the host is checked again on every request;
  - `GET` only, `redirect: 'error'`, the token in the `Authorization` header only: never in a URL, a message, a log line, an error, the
    progress, the manifest or a file;
  - an error of `fetch` is not passed on (its text can hold the request); it becomes a code: `import_fetch_unauthorized` (HTTP 401),
    `import_fetch_rate_limited` (HTTP 429 that does not lift: 6 attempts, waiting for `Retry-After` or 30 s, doubling), `import_fetch_network`,
    `import_fetch_unexpected_response` (a 200 that is not JSON, or an essential resource that the old system refuses or serves in part),
    `import_fetch_disk`; a cancellation is `import_fetch_cancelled`. The messages are fixed texts.
  - Behaviour kept from the script: pages of 100 with `countAll`, a stop when the old system ignores `offset`, positions per parent when the
    unfiltered list lacks some, one retry series for HTTP 5xx (twice, 3 s and 6 s), the undocumented endpoints only probed.
  - New against the script: an essential resource (vouchers, voucher and invoice positions, invoices, check accounts, transactions, the
    transaction log) that is missing fails the fetch before any file is fetched (the script still goes on, `failOnMissingEssential: false`, and
    leaves it to the import's `blockingResources`); a 200 that is not JSON fails instead of writing an empty resource.
- **The server job** (`packages/server/src/import-fetch-job.ts`): per organization one fetch at a time, state in memory like the run job,
  started after the commit (`COMMIT_HOOKS`). It fetches **all** files (`allFiles`), not the sample of the script.
  - Where it writes: into `MARIE_IMPORT_DIR`. The files go to `.partial-sevdesk-YYYY-MM-DD-HHMM` (a dot: `EXPORT_NAME` refuses it, so
    `list_sources` does not list it and `set_source` cannot choose it); the manifest is written last, then the directory is renamed to
    `sevdesk-YYYY-MM-DD-HHMM` (UTC; `-2`, `-3` ... if that exists). The partial directory is created without `recursive`, so it never reuses
    one; the final name is checked before the rename, so an existing export is never replaced. A fetch that fails or is cancelled removes its
    partial directory. At server start, `.partial-*` directories (only real directories with that prefix) are removed: the previous process is
    dead, so they are leftovers.
  - The token: in a box that the command's commit hook hands to the job; the job empties the box when it ends (also when the command is rolled
    back). It is held nowhere else: no table, file or cache.
- **Commands** (import draft group): `import_draft.fetch_export { token }` (scope `import:write`), `import_draft.fetch_status`
  (`import:read`, read), `import_draft.cancel_fetch` (`import:write`).
  - `fetch_export` is for a **person**: any caller whose actor is not a user (an agent, the system) is refused with
    `import_fetch_needs_person` before anything else happens. Also refused: `import_not_configured` (no `MARIE_IMPORT_DIR`),
    `import_fetch_busy` (a fetch of this organization works, or an import run does), `import_fetch_disk` (the folder cannot be written). The
    token must be 8 to 200 visible characters; a wrong shape is `invalid_input` and the answer does not repeat what was typed.
  - **Risk class `draft`.** The classes mean: `read` no change; `draft` drafts, uploads, suggestions; `book` postings (agents need a
    confirmation); `irreversible` legal numbers, closed periods, filings. The fetch changes no books and no draft of the bookkeeping; it writes
    files into a working folder, like an upload, and sends a secret to one fixed host on the person's own call. `book` and `irreversible` would
    be wrong for a second reason: for an agent they mean "hold it as a pending action", and a pending action stores the **input**, which
    would put the token into the database. With `draft` an agent's call reaches the handler and is refused there; a pending action is never
    made. As a second guard `preview` (called only when a command is held) refuses too, so raising the class later cannot store a token. The
    registry wants an inverse for `draft`: `cancel_fetch` is the inverse of `fetch_export` and the other way round (stopping is the nearest
    thing to undoing; an export that is finished stays, and the person deletes it in the folder).
  - `auditInput` replaces the token: the audit log holds `{ "tokenGiven": true }` and the output `{ "started": true }`.
  - `fetch_status`: `idle | running | finished | failed | cancelled`, the times, the progress (the fixed name of the resource being fetched,
    resources done and total, files done and total; no name and no amount of the account), the failure code and, when finished, the name of
    the export. After a restart it is `idle`.
  - The fetch does **not** choose the export for the draft: the person does it in the source step (`set_source`), which checks the seal.
- **Logs and counts**: the server log gets one line at the start and one at the end (`[import] fetch started|finished|cancelled`, `fetch failed
  (<code>)`). The progress numbers are only in `fetch_status`. No endpoint names are logged by the server (the script prints them to a
  terminal, as before).
- **Deployment**: `deploy/compose.yaml` has the volume `import` mounted at `/data/import` and sets `MARIE_IMPORT_DIR` for the `marie` service;
  the image creates `/data/import` owner-only. `docs/DEPLOYMENT.md` and `.env.example` say what the folder holds and what the backup covers.
  The backup of `deploy/marie` archives the database and `/data/files` only: the import folder is **not** in it (an export can be fetched
  again; a backup of the whole machine does include the Docker volumes). `deploy/smoke-test.sh` was not changed or run.

## More lists of the old system (2026-12-23)

A read-only probe of about 150 guessed list names against one real account (status, key names and fill shares only) found lists the fetch
did not get. Eleven are fetched since then as `undocumented_<Name>.json`, none of them essential, an empty list is stored as such:

| List | Keys seen (beside `id`, `objectName`, `create`, `update`, `sevClient`) | What MARIE does with it |
|---|---|---|
| `Asset` | `name`, `assetNumber`, `acquisitionDate`, `purchasePrice` (equals the net of the voucher position), `purchasePriceAccounting`, `taxRate`, `usefulLife` (years, 0 = written off at once), `status` (100, 500), `saleDate`, `voucherPos`, `accountingType`, `enshrined` | details of the take-over proposals (ADR-0028) |
| `AssetPos` | `asset`, `year`, `month`, `depreciationAmount`, `residualValue`, `enshrined`; one row per month of use | the remaining value on the cut-over date |
| `VatReport` | none: the list was empty in the account | kept only |
| `Reminder` | none: empty | kept only |
| `Letter` | none: empty | kept only |
| `Discounts` | `object` (Invoice or Order), `discount`, `text`, `percentage`, `value`, `isNet` | kept only (the import reads the sum on the document head, ADR-0037) |
| `Email` | `object` (Invoice or Order), `from`, `to`, `subject`, `text` | kept only |
| `TextTemplate` | `name`, `text`, `objectType`, `textType` (FOOT, SIGNATURE seen), `main`, `category` | kept only |
| `Project` | `name`, `contact` | kept only |
| `PartUnity` | `part`, `price`, `factor`, `unity` | kept only |
| `OrderLog` | `date`, `order`, `object` (Invoice), `currency`, `amount`, `amountType`, `taxRate` | kept only |

"Kept only" means: the rows lie in the export (and in a backup that includes the exports), the dry-run report names each list that has rows
once with its count (reasons `kept_only_*`, info), and nothing is imported. The intent (the owner, 2026-12-23): a person who used these
features in the old system has the data in MARIE's reach, and the feature can be built on it later, by them with an agent or in the
project. Whoever builds one: read the keys from a real export first; for `VatReport`, `Reminder` and `Letter` nothing but the name is known.

In that account sevdesk depreciated by the half-year rule (first year a half or a whole yearly amount, never by months), every position
flagged `isAsset` had exactly one `Asset` row, and `residualValue` never rose. One account is no proof for others.

Found and deliberately not fetched: `InvoiceLog` and `VoucherLog` (every payment in them has a row in `CheckAccountTransactionLog`),
`Feed` (activity texts per record), `DocumentFolder` and `DocumentIndex`, `SevUser`, `SevToken` and `SevClientConfig` (sign-ins, sessions with
IP addresses, credentials of third services), and the static tables `AccountingChart`, `AccountingSystem`, `AccountingSystemNumber`,
`AccountingIndex`, `StaticCountry`, `StaticIndustry`, `Bank`, `Place`. `OpeningBalance` and `EmailTemplate` answer 403. Filled fields of
fetched records the import does not read: `buyerReference` and `name2` of a contact, debitor and creditor numbers (`AccountingContact`),
`customerInternalNote`, `addressName2`, `sendDate`, `sendType` and `accountNextInvoice` of an invoice, `internalComment` of a part, and the
tags (fetched, not imported).

## What the token can reach at the old system

As far as the documentation goes (spike [0005](0005-sevdesk-export-notes.md), section 1, which cites the official reference
<https://api.sevdesk.de/> and the OpenAPI description <https://api.sevdesk.de/openapi.yaml>, "Authentication and Authorization"):

- There is one token per administrator of the account, sent as `Authorization: <token>`. It does not expire; making a new one invalidates the
  old one. The description names no scopes and no read-only variant.
- The API has operations that change data: spike 0005 names `bookAmount` (POST) on vouchers, invoices and credit notes and export jobs that
  run on the server of the old system; that the description has further creating and deleting operations is from general knowledge of the
  API and was **not re-read for these notes**. Whether the token is allowed to use them is not stated as a limit in
  anything read for these notes, so the safe assumption is **that the token can do everything the administrator can do**. MARIE sends GET only
  (and one `preventSendBy=true` on the PDF GET, so that fetching a PDF does not mark a document as sent), but the token itself is not limited
  to that.
- **Not checked (the service was not called):** whether sevdesk offers a token with fewer rights today; whether the API is available for
  Austrian accounts on every plan (the owner's account works; `REQUIREMENTS_AT.md`, section 11, marks the plan question as unverified);
  rate limits (the description names none; the script's 350 ms spacing ran without a 429 on one account, and a 429 is handled anyway).
- Advice that follows: type the token only over HTTPS; regenerate it in sevdesk after the import (a new token invalidates the typed one).

## Known limits

- **Size and duration.** Every request waits 350 ms first, one request at a time. All files means one request per voucher file and per
  invoice, order and credit note PDF: a real account with thousands of documents takes in the order of an hour or more, not seconds. None of
  that was measured here. A 429 can add minutes (up to about half an hour in the worst case
  before it gives up).
- **Memory.** The module keeps the objects of the resource being fetched, and the vouchers, invoices and their sibling lists until the end,
  and each file in memory once while it is written (limited by the old system's size per file, not by MARIE).
- **No resume.** A fetch that stops (failure, cancel, restart) removes what it wrote; the next one starts over, with a new name.
- **State in memory.** After a restart `fetch_status` is `idle`, and a fetch that was working is gone with its partial directory (removed at
  the next start). A finished export stays in the folder.
- **Disk space** is not checked before the start; a full disk ends the fetch with `import_fetch_disk`. The export holds the whole account in
  plain files, plus the files of all receipts, so plan for the size of the old account, not of a database.
- **One folder for all organizations**: the import folder is shared; names carry the minute of the start, with a suffix on a clash.
- **A rename onto a name taken meanwhile** is checked, not prevented atomically (another process writing into the same folder is not
  supported).
- The undocumented endpoints (booking accounts, transaction log, voucher file download) may change without notice (spike 0005); the fetch
  fails loudly for the essential ones.

## Tests

- `packages/import-sevdesk/src/fetch-export.test.ts`: the files and the seal (the verifier accepts it, the plan reads it), paging, 401, 429
  with a retry and without, abort removes the directory, the request rules (method, redirect, the header only), the token in no file or log
  line, network and disk failures as codes, the script's manifest functions give the same bytes as the module's.
- `packages/server/src/import-fetch.test.ts` and `import-fetch.db.test.ts` (the second on PostgreSQL): the three commands, the token in no
  audit event, pending action, status, console line, server log line or error, an agent refused, busy, not configured, not writable, cancel,
  failure, the finished export listed and accepted by `set_source` with seal `ok`, the cleanup of partials.
- The fake of the old system (`fakeSevdeskFetch`) is in `@marie/import-sevdesk/testing`; it answers from the synthetic export (invented data).

## Screen (step 4b)

Built in the source step (`packages/web/src/features/import/FetchExport.tsx`), below the list of exports and the seal. No server command was
changed; nothing was missing.

- **Text.** What happens (GET only, sealed export into the import folder), what the token is (the API token of an administrator, whole account,
  not limited to reading: from the section "What the token can reach" above), that nothing is said about where the old system shows it
  (neither 0005 nor these notes document that: the screen sends the person to the help of the old system), that it is not stored and goes only
  into the `Authorization` header, that the fetch can take "long" (no number: none was measured), and the advice for a new token afterwards.
  German (Austria) and English in `messages-import-de.ts` / `-en.ts`.
- **Token handling.** `type="password"`, `autocomplete="off"`, `spellCheck={false}`. The state is emptied before the command is sent (also when it
  is refused) and the value is trimmed. The command goes through the mutation hook with `gcTime: 0` and a `reset()` afterwards, so the mutation
  cache does not keep the variable; the hook neither logs nor persists variables. The token is in no URL, query key, query data, storage or
  `console` call. While the request is in flight it exists in the mutation's variables and in the request body, nowhere else.
- **Flow.** `fetch_export`, then `fetch_status` every two seconds while `running` (and for 15 seconds after a start, because the job begins
  after the commit); progress with a readable name of the resource (fixed names of the server; an unknown name is shown as its code), resources
  and files done of total, cancel; end states `finished` (name of the export, the list is refreshed), `failed` (sentence for the code through
  `error.domain.<code>`), `cancelled`. Refusals of the start use the existing error translation. Without `import:write` only an explanation.
- **HTTPS.** A page that is not `https:` and whose host is not `localhost`, `127.0.0.1` or `[::1]` shows a warning; field and button stay
  disabled.
- **Tests.** `import-fetch.test.tsx` (field attributes, empty after submit and after a refusal, token in no cache or storage, progress, cancel,
  end states, read-only, warning, English) and the e2e spec `import.spec.ts` with the fake old system (`importFetchTesting` in the harness): a
  refused token, a finished fetch, the fetched export chosen with seal `ok`, token not in the address or storage, accessibility, 360 px.

Known limits of the screen:

- The status is the server's, in memory: after a server restart it says "idle", and a `finished` state stays on the screen until the next fetch
  (also on a later visit; the export name is shown, the export itself is in the list).
- The progress counts resources and files, not bytes or time; there is no estimate of the remaining time. `filesTotal` is unknown until the
  files start.
- The token field is a normal browser field: a password manager or a browser extension may still read or offer to save it (`autocomplete="off"`
  is a request, not a guarantee). A person who types a token on a shared machine must clear the browser themselves.
- The check for HTTPS looks at the address the browser shows; behind a proxy that terminates TLS but serves the page under another scheme, it
  is the scheme the person sees that counts.
- Not seen with the real service; whether the labels fit the real progress names was checked against the names in the code only.

## Company data (a proposal for "Meine Firma")

A fresh installation has an empty company profile. The old system holds the master data of the company in the one record of the undocumented
endpoint `/SevClient` (the fetch already stores it as `undocumented_SevClient.json`). MARIE reads it as a **proposal**; it never changes the
profile by itself. Saving stays `organization_profile.set`, pressed by a person after looking.

**Rules as built.**

- *The mapping* is pure: `companyProposal` in `packages/import-sevdesk/src/company.ts`. Every value is trimmed; empty or null is "not in the old
  record"; a value longer than the profile field allows, a non-string, or one with control characters is not taken. Taken: `name`, `addressStreet`,
  `addressZip`, `addressCity`, `vatNumber`, `taxNumber`, `contactEmail`, `contactPhone`, `website`, `companyRegister`, `bankIban` (all whitespace
  removed; 15 to 34 characters), `bankBic` (8 to 11), `invoiceTimeToPay` (only a whole number 0 to 365), `printPdfFooter` (only plain text: no `<`
  or `>`, no entity such as `&amp;`, at most 500 characters). Identifiers are text; nothing is validated or decided (the hints of the identifier
  check appear after saving, as for any edit).
- *Not taken, by rule:* `addressCountry` (an id reference to a table the export does not have; never guessed from the postal code),
  `smallSettlement` (the VAT scheme is a tax treatment; a person sets it in the tax profile), `bankAccountHolder`, `addressLine2`, the logo, the
  default income account, number series, colours and print options. The country and the small-business flag are always listed as not taken,
  so the screen can tell the person to set them.
- *What comes back:* `{ proposal, notTaken: [{ field, code }] }`, codes only, never a value: `country_reference_unresolved`,
  `tax_treatment_not_taken`, `not_taken_by_rule`, `not_in_old_record`, `value_too_long`, `wrong_shape`, `not_a_number`, `not_plain_text`; a record of
  another shape (none, several, not an object) gives an empty proposal with one code (`record_missing`, `record_ambiguous`, `record_unreadable`) on
  the field `record`. It never throws.
- *Two sources, one shape.* `import_draft.company_proposal` (`import:read`, risk `read`) reads the file from the export chosen in the import
  draft, through the import draft service: the same containment as the plan (the export directory must lie inside the import folder, the file
  is read from inside its real path only, a plain file of at most 1 MB) and the same seal rules (a seal that does not hold is
  `import_seal_mismatch`, a manifest that is not the chosen one `import_source_changed`; an export without a manifest is read as elsewhere). It
  answers `available: false` with a code when no export is chosen, the import is off, or the export has no such file (an export fetched before
  this endpoint was in it). `import_draft.fetch_company_proposal { token }` (`import:write`) fetches one `GET /SevClient` for an installation
  that has no export yet; it works without `MARIE_IMPORT_DIR` and writes nothing to disk.
- *The network rules are the export's.* The request primitive was taken out of `fetch-export.ts` as `sevdeskGet` (fixed host, `GET` only,
  `redirect: 'error'`, the token only in the `Authorization` header, an error of `fetch` never passed on but turned into a code, 429 and 5xx
  handling); the export and the single record use the same code. The single record is tried once (no waiting for a rate limit: the
  person tries again) and is aborted after 15 s (`import_fetch_network`).
- *Risk class of `fetch_company_proposal`: `draft`, its own inverse.* It changes no books and writes nothing, so `read` would be the honest
  class, but a `read` command is not in the audit chain, and a call that sends a secret to an outside host must be audited ("a token was
  given": `auditInput` is `{ tokenGiven: true }`). Same reasoning as `fetch_export`: a PERSON only (the handler refuses any other actor with
  `import_fetch_needs_person`, and `preview` refuses first, so no input is ever held as a pending action); the token pattern is the same; it is
  in no log, error or status. The audit event holds the output, which is the proposal (the company's own master data, which the audit log
  also holds when `organization_profile.set` is called).
- *Screen* (`CompanyFromOldSystem.tsx`, in the company page, shown with `import:read` and `invoices:write`; the token path also needs
  `import:write`): a button for the chosen export, the token field (the shared `TokenForm`, extracted from `FetchExport`: password field, HTTPS
  rule, cleared on submit, never in a URL, storage, query key or console), then a table (field, "Meine Firma" now, old system, a box). Boxes are
  ticked only where the form field is empty; equal values say "gleich" and have no box. Below the table, one sentence per code, the country
  and the small-business flag with their own text and a link. "Take over into the form" fills the form fields and marks them until the form is
  saved; nothing is sent. On the first set-up page nothing was added, and the overview has no natural place for a hint (it has no empty state
  about the company), so the way in is the company page only.

**Known limits.**

- The endpoint is undocumented, and its field names were read from one account only; a field the real record names differently is silently
  "not in the old record". Nothing here was run against the real service.
- `fetch_company_proposal` runs in the transaction of its command (the registry has no pattern to do the request before it): it holds a
  database connection for the time of one request, at most 15 s. A person calls it rarely.
- The proposal is compared with what the form holds now, so a field the person already edited is shown as it is; an unsaved edit counts as
  "has a value".
- The country is not proposed at all (a person sets it); the postal code is not used to guess it.
- The footer's HTML check is a rule of thumb (`<`, `>` or an entity), not a parser.
- Whether the old record's `printPdfFooter` or `invoiceTimeToPay` mean what the profile fields mean was not checked against the real
  account.
