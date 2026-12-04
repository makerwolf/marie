# Code Review: MARIE

- **Date:** 2026-12-03
- **Scope:** Full-repository read-only audit (20 packages, ~113k LOC source, ~59k LOC tests, 42 SQL migrations, deployment and governance scripts) evaluated against all 30 ADRs ([adr/README.md](adr/README.md)) and [ARCHITECTURE.md](ARCHITECTURE.md).
- **Reviewed Baseline:** `5f8efaa` (source/test LOC counts and `#L...` line anchors below refer to this commit)
- **Status Updated Against `main` + `fix/medium-term-review-findings`:** `main` (`d47c35e`: Section 6.1 `K-1`–`K-6`, Section 6.2 except backup encryption) + `fix/medium-term-review-findings` (`c09c761`..HEAD: DB/domain/second- & third-reading hardening, `0045` trigger-safe deduction backfill, advance deductions & bank matching/CAMT fixes, bench & governance scripts, streamed downloads with uploads buffered up to the file limit & job shutdown, backup encryption & deploy/SIGPIPE/rollback hardening, god-file splits & spike demo retirement)

---

## 1. Overall Architecture Assessment

For a codebase of this size, MARIE demonstrates an **exceptionally high level of architectural discipline and documentation quality**:

- **Layering & Ports (ADR-0008, ADR-0011, ADR-0016):** The separation of the command layer (`@marie/core`), domain packages (`ledger`, `receipts`, `invoicing`, `bank`, `files`), country interface (`country-api` / `country-at`), persistence (`@marie/db`), adapters (`server`, `auth-server`, `mcp-server`), and frontend (`web`) is enforced systematically and guarded automatically by [check-boundaries.mjs](../scripts/check-boundaries.mjs).
- **Database Invariants (ADR-0002, ADR-0010, ADR-0016):** All business and auth tables enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` with fail-closed `app_current_org()`, composite `(organization_id, id)` foreign keys, `SECURITY DEFINER` functions with explicit `search_path`, hash-chained audit logs, gapless entry numbers, and real PostgreSQL integration tests covering concurrency and tampering.
- **Security & Cryptography (ADR-0012, ADR-0018, ADR-0024, ADR-0030):** Argon2id password hashing with uniform timing, DB-backed TOTP replay protection, AES-256-GCM with AAD binding (`SecretBox`), strict CSRF and CSP headers, XXE/prototype-pollution protections, custom SSRF/DNS-rebinding protection (`filteredLookup`) in the Ollama client, strict token hygiene in the sevdesk fetcher, and `BigInt` monetary arithmetic across most domain packages.
- **Frontend & i18n (ADR-0018, ADR-0030):** 100 % generated command client ([generated.ts](../packages/web/src/api/generated.ts)), zero `dangerouslySetInnerHTML`, hardened canvas PDF viewer, 3,078 fully aligned `de-AT`/`en` ICU message keys, and automated WCAG 2.2 AA Playwright checks.

At the same time, module-level audits uncovered **6 critical bugs or security/integrity gaps** as well as a series of **high and medium findings**—some of which directly violate accepted ADRs and had slipped through test coverage gaps.

---

## 2. Critical Findings (Blockers for Real Bookkeeping & Multi-Tenant Security)

### K-1. Foreign-currency receipts permanently block VAT return generation (`deductibility_unclear`)
- **Status:** **Resolved in `1b065d7`**
- **Location:** [report-lines.ts](../packages/ledger/src/report-lines.ts#L122-L155), [posting.ts](../packages/ledger/src/posting.ts#L255-L298)
- **ADR Reference:** ADR-0026
- **Finding:** For foreign-currency receipts, `postCashBasis` posts the actual EUR settlement amount (`paidBase`) to the expense account (`amount`), while the VAT taxable base (`vatBase` at the ECB rate) is stored in `tax.baseAmount`. However, `deductible()` in `report-lines.ts` checked `record.amount === record.baseAmount` or `record.amount === record.baseAmount + record.taxAmount`. Whenever `paidBase !== vatBase` (the normal case per ADR-0026), `aggregateReportLines` emitted a `severity: 'error'` diagnostic (`deductibility_unclear`), completely blocking `vat_return.prepare`, `mark_submitted`, and `export` for any period containing such a receipt. If `paidBase` happened to equal `vatBase + taxAmount`, input VAT deductibility was silently misclassified.
- **Resolution:** Added explicit foreign-currency and `entryHasInputVat` metadata to `TaxLineRecord` (populated in Postgres and in-memory repositories) so `deductible()` checks actual `vat_input` lines instead of heuristic `amount === baseAmount` comparisons, covered by unit and PostgreSQL tests.

### K-2. Disposed, fully-depreciated assets revert to full acquisition cost in historical asset registers
- **Status:** **Resolved in `1b065d7`**
- **Location:** [assets.ts](../packages/ledger/src/assets.ts#L377-L383) (`planAt`), [assets.ts](../packages/ledger/src/assets.ts#L422-L433) (`assetPlan`)
- **ADR Reference:** ADR-0028
- **Finding:** When an asset fully depreciated in e.g. 2021–2023 is disposed in 2026, `assetPlan()` appends `{ year: 2026, amount: 0, remainingValue: 0 }` right after 2023, leaving a gap for 2024/2025. Querying `asset.list` or `asset.register_export` for 2024 or 2025 failed to find an exact row, evaluated `year > last.year` (`2024 > 2026`) as `false`, and fell back to `return { depreciation: 0, remainingValue: cost }`—restoring 100 % of historical acquisition cost in the register and corrupting totals.
- **Resolution:** Updated `planAt()` to find the latest plan row with `candidate.year < year` and carry forward its `remainingValue` across gaps (returning `cost` only if no prior row exists), covered by unit tests for ordinary and taken-over assets.

### K-3. `CommandExecutor.approve()` skips approver scope and grant revocation checks, fails to re-validate inputs, and persists in agent context
- **Status:** **Resolved in `1b065d7`**
- **Location:** [commands.ts](../packages/core/src/commands.ts#L343-L397)
- **ADR Reference:** ADR-0011, ADR-0012
- **Finding:**
  1. `#checkDecision` did not verify `context.actor.scopes.has(command.scope)` (a downgraded user could still approve).
  2. `action.requestedBy` is a frozen snapshot—revoked or expired agent grants (`agent.revoke_grant`) were not re-checked when approving queued `PendingAction` records.
  3. `action.input` was passed directly to `#run()` without `command.input.safeParse(...)` (bypassing schema updates/transforms after the JSONB roundtrip).
  4. After `await scope.actAs(action.requestedBy)`, `scope.pending.save({ status: 'approved', ... })` still executed under the agent's DB actor context instead of switching back to the approving human.
  5. When an agent actor lacked `onBehalfOfUserId`, `execute()` created an un-decidable `PendingAction`.
- **Resolution:** Enforced `onBehalfOfUserId` on `needsConfirmation` agent calls in `execute()`, and in `#approve()` enforced `context.actor.scopes.has(command.scope)`, active grant verification via `AGENT_GRANT_STORE`, `command.input.safeParse` re-validation, and `await scope.actAs(context.actor)` restoration before `scope.pending.save(...)`, plus UUID validation in `PgAgentGrantStore.get` and unit/DB tests; additionally hardened in `bd8e1d3` so `#approve()` fails closed when an agent's pending action has no `grantId`.

### K-4. Cross-tenant data access through global `MARIE_IMPORT_DIR`
- **Status:** **Resolved in `1b065d7`**
- **Location:** [import-draft-service.ts](../packages/server/src/import-draft-service.ts#L222-L253), [import-fetch-job.ts](../packages/server/src/import-fetch-job.ts#L172-L217), [import-draft-commands.ts](../packages/server/src/import-draft-commands.ts#L259-L289), [api.ts](../packages/server/src/web/api.ts#L481-L527)
- **ADR Reference:** ADR-0002, ADR-0024
- **Finding:** `MARIE_IMPORT_DIR` was not partitioned by `organizationId`. Once Org A downloaded its sevdesk export via `import_draft.fetch_export`, any user (or agent with `import:read`/`import:write`) in Org B could call `import_draft.list_sources` + `import_draft.set_source` to attach Org A's export and read company proposals, receipt exceptions (names/amounts), original PDFs (`GET /api/import/sevdesk/files/...`), or import the entire ledger. Existing cross-tenant tests ([api.db.test.ts](../packages/server/src/web/api.db.test.ts#L1214-L1218)) only tested before `set_source`.
- **Resolution:** Isolated exports per organization under `<MARIE_IMPORT_DIR>/<organizationId>/<exportName>` with UUID validation (`ORGANIZATION_ID`) and symlink/`realpath` containment checks across `ImportDraftService`, `ImportFetchJob`, `ImportRunJob`, commands, HTTP routes, and [DEPLOYMENT.md](DEPLOYMENT.md), with unit and DB cross-tenant tests.

### K-5. `assertApplicationRole()` silently accepts `marie_owner`
- **Status:** **Resolved in `1b065d7`**
- **Location:** [connection.ts](../packages/db/src/connection.ts#L52-L61), [roles.sql](../packages/db/bootstrap/roles.sql#L11), [0009_sign_in.sql](../packages/db/migrations/0009_sign_in.sql#L22-L24)
- **ADR Reference:** ADR-0002, ADR-0016
- **Finding:** `assertApplicationRole()` only rejected `rolsuper` and `rolbypassrls`. Because `marie_owner` is defined with `NOSUPERUSER NOBYPASSRLS`, the startup guard did **not** fire if `MARIE_DATABASE_OWNER_URL` was accidentally supplied as the app connection URL. Yet `marie_owner` owns all tables (allowing DDL/trigger alterations) and has `USING (true)` policies on `organization`, `app_user`, `membership`, `agent_grant`, and all password/TOTP/session/OAuth tables.
- **Resolution:** Tightened `assertApplicationRole()` to also reject any role owning tables in `public` (`pg_has_role(current_user, tableowner, 'MEMBER')`) or holding membership in `marie_owner`, verified with PostgreSQL tests.

### K-6. Migration `0012_contact_business.sql` crashes under `FORCE ROW LEVEL SECURITY` on any database with existing contacts
- **Status:** **Resolved in `1b065d7`**
- **Location:** [0012_contact_business.sql](../packages/db/migrations/0012_contact_business.sql#L7-L9) (cf. [0011_invoicing.sql](../packages/db/migrations/0011_invoicing.sql#L332))
- **Finding:** Unlike `0003`, `0013`, `0023`, and `0030`, migration `0012` did not temporarily disable `FORCE ROW LEVEL SECURITY` before backfilling `UPDATE contact SET is_business = (kind = 'company')`. Because migrations run without `app.organization_id` set, `UPDATE` modified 0 rows and `ALTER COLUMN is_business SET NOT NULL` failed whenever at least one contact existed.
- **Resolution:** Wrapped the backfill `UPDATE` in `0012_contact_business.sql` with `NO FORCE ROW LEVEL SECURITY` / `FORCE ROW LEVEL SECURITY`, and added backwards-compatible legacy checksum handling (`LEGACY_MIGRATION_CHECKSUMS` / `migrationChecksumMatches`) in `migrate.ts` and `schema-version.ts`, tested on pre-`0012` populated databases. Decision criteria documented in [0038-migration-checksum-exception-notes.md](spikes/0038-migration-checksum-exception-notes.md).

---

## 3. High Findings (By Topic)

### Security, Auth, OAuth & SSRF

1. **`X-Forwarded-Host` validation bypass in OAuth server** — **Status: Resolved in `d1508fa`**
   ([auth-server/src/server.ts](../packages/auth-server/src/server.ts#L278-L280)): With `trustProxy: true`, `hostOk` combined `x-forwarded-host === expectedHost || host === expectedHost` using `||`. Because Koa prioritizes `X-Forwarded-Host`, sending a valid `Host` header allowed a spoofed `X-Forwarded-Host: evil.example` to pass and poison OAuth discovery URLs and redirects.

2. **OAuth/OIDC cookies missing `Secure` flag, missing HSTS, and ephemeral keys** — **Status: Resolved in `d1508fa`**
   ([auth-server/src/server.ts](../packages/auth-server/src/server.ts#L155), [interactions.ts](../packages/auth-server/src/interactions.ts#L117-L132), [web/server.ts](../packages/server/src/web/server.ts#L198-L212)): `_session`, `_interaction`, `_interaction_resume`, and `marie_lang` omitted `Secure` over HTTPS, `securityHeaders()` omitted HSTS, and `cookieKeys`/`csrfKey` were randomly generated on every server restart.

3. **Path traversal & API path injection in sevdesk fetcher** — **Status: Resolved in `d018a8e`**
   ([fetch-export.ts](../packages/import-sevdesk/src/fetch-export.ts#L400-L408)): Remote IDs (`v.id`, `v.document.id`, `d.id`, `paidInvoice.id`) were interpolated unvalidated into local file paths (`files/voucher-${v.id}...`) and URL paths without an allowed-character check or `outDirectory` containment guard.

4. **SMTP SSRF & port scanning via mail settings** — **Status: Resolved in `98ce67e` + `3ccc77b`**
   ([mail.ts](../packages/server/src/mail.ts#L70-L90)): `SmtpMailSender` connected to arbitrary hosts and ports (`1`–`65535`, including `127.0.0.1`, RFC 1918 ranges, and `169.254.169.254`) without IP/DNS SSRF filtering and leaked raw Nodemailer errors from `mail_settings.test`. Added opt-in installation setting `MARIE_MAIL_ALLOW_PRIVATE_ADDRESSES=1` (off by default) for local/Tailscale mail relays in `3ccc77b`.

5. **Key rotation omits SMTP passwords** — **Status: Resolved in `98ce67e`**
   ([web/server.ts](../packages/server/src/web/server.ts#L134-L138), [keys.ts](../packages/server/src/web/keys.ts#L36-L102)): `MARIE_SECRET_KEY_PREVIOUS` rotated TOTP secrets and OAuth signing keys on startup, but skipped `mail_settings.password_sealed`. Removing the old key permanently rendered stored mail passwords unreadable.

6. **XML sniffer bypass via namespace prefixes** — **Status: Resolved in `0ed0862` + `495165d`**
   ([sniff.ts](../packages/files/src/sniff.ts#L35)): `FORBIDDEN_XML_ROOTS` matched only the full QName rather than also checking the local name, letting `<svg:svg ...>` or `<h:html ...>` bypass the blocklist. `495165d` also blocks root elements declaring default/prefixed SVG or XHTML namespaces.

7. **Unbounded memory/CPU consumption during PDF & image processing (DoS)** — **Status: Resolved in `46b82bc` + `b674c5b`**
   - `readEInvoice` / `readPdfAttachments` ([read-pdf.ts](../packages/einvoice/src/read-pdf.ts#L31-L55), [read-xml.ts](../packages/einvoice/src/read-xml.ts#L11-L18)): No byte limit on decompressed PDF attachments or XML payloads (FlateDecode bomb risk); `b674c5b` adds bounded pre-inflation verification ([pdf-streams.ts](../packages/einvoice/src/pdf-streams.ts)) so compressed bombs abort at `MAX_ATTACHMENT_BYTES + 1` before calling `getAttachmentContent()`. Superseded by the child process of 2026-12-04 (`c47d64c`, `708aa4a`): `pdf-streams.ts` is gone.
   - `@marie/extraction` ([pdf-text.ts](../packages/extraction/src/pdf-text.ts#L18-L40), [layout.ts](../packages/extraction/src/ollama-vision/layout.ts#L54-L71), [render.ts](../packages/extraction/src/ollama-vision/render.ts#L148-L159), [ollama-vision/index.ts](../packages/extraction/src/ollama-vision/index.ts#L116-L127)): Missing PDF page limit, missing `page.cleanup()`, $O(N^2)$ line assembly, triple parsing of the same PDF, and no pixel-dimension guard before `loadImage` (PNG decompression bomb).

8. **Benchmark API fails to enforce `network: 'loopback'` (ADR-0030)** — **Status: Resolved in `2f8011b`**
   ([extractors/index.ts](../packages/bench/src/extractors/index.ts#L10-L24)): `createExtractor('ollama-vision')` previously spread `...rest` including `network` unfiltered to `createOllamaVision`, bypassing `assertPrivacyAllowed`; now refuses non-loopback `network` and pins `network: 'loopback'`.

9. **SPDX license parser bug in CI (ADR-0003)** — **Status: Resolved in `2f8011b`**
   ([check-licenses.mjs](../scripts/check-licenses.mjs#L16-L19)): Replaced parenthesis-stripping split logic with a proper recursive-descent SPDX parser handling `OR`, `AND`, `WITH`, and parenthesized expressions.

### Domain Correctness, Accounting & Tax Rules

10. **Missing channel/actor restrictions in command layer (ADR-0011)** — **Status: Resolved in `3981575`**
    ([core/src/commands.ts](../packages/core/src/commands.ts#L57-L91), [agents.ts](../packages/core/src/agents.ts#L105)): `receipt.store_extraction` (`channel === 'job'` only) still appears in MCP and Web catalogs; `HUMAN_ONLY_SCOPES` is not enforced in `CommandExecutor`, allowing disallowed `book`/`irreversible` commands to enter the approval queue. Fixed with `channels`/`actors` metadata, `listFor()` visibility filtering, `CommandExecutor` enforcement, and non-step-up `403` in `mcp-server/src/http.ts`.

11. **`canonicalJson` breaks the audit hash chain on `Date` / `.toJSON()` objects (ADR-0010)** — **Status: Resolved in `3981575`**
    ([audit.ts](../packages/core/src/audit.ts#L42-L50)): `Object.entries(new Date())` yields `[]` (`"{}"`), while PostgreSQL `jsonb` persists the ISO string—reading rows back causes `findBrokenLink()` to report a broken hash chain.

12. **Country module Austria (`@marie/country-at`) — 4 concrete domain bugs** — **Status: Resolved in `b4cff19` + `945c350` + `5227457`**
    - `hasEuReverseCharge` ([country-at/src/invoicing.ts](../packages/country-at/src/invoicing.ts#L99)) only checked `category === 'outside_scope'`, blocking valid third-country services (`AT:vat.out_of_scope.third_country_service`) or printing the wrong EU reverse-charge notice.
    - Advance invoices with `expectedSupply: 'none_agreed'` were still rejected by the unconditional `serviceFrom`/`serviceTo` check ([country-at/src/invoicing.ts](../packages/country-at/src/invoicing.ts#L200-L215)).
    - `resolveTax` ([country-at/src/invoicing.ts](../packages/country-at/src/invoicing.ts#L294-L300)) suggested `AT:vat.exempt.small_business` unconditionally under `AT:small_business` without excluding cross-border B2B services (ADR-0005). `945c350` restores the `AT:vat.exempt.small_business` suggestion for `AT:small_business` when `buyerCountry` is missing and documents RIS/BMF sources; `5227457` suggests `AT:vat.out_of_scope.eu_b2b_service` (with reverse-charge note per § 11 Abs 1a UStG) for `AT:small_business` EU B2B services with a VAT ID.
    - `checkU30` ([uva/checks.ts](../packages/country-at/src/uva/checks.ts#L105-L108)) unconditionally emitted `KZ124/125 erst ab 07/2026` for all periods before `2026-07`, even when KZ 124/125 were not populated.

13. **Fixed-asset rules (`AssetRules`) are static and undated (ADR-0017)** — **Status: Resolved in `3981575`**
    ([country-api/src/index.ts](../packages/country-api/src/index.ts#L576-L592), [country-at/src/assets.ts](../packages/country-at/src/assets.ts#L12)): `lowValueLimit` and `classes` accept no date parameter and fail to refuse answers outside `knowledgeFrom..knowledgeUntil`. Changed to `assets.rules(on: IsoDate)` with `OutsideKnowledgeError` conformance checks and register view handling.

14. **ADR-0008 leaks in `ledger` and `receipts`** — **Status: Resolved in `3981575` + `391c4fd` + `495165d`**
    Hardcoded Austrian tax codes, formats, and strings: `lineKey === '000'` and `/^\d{9}$/` in [vat-return.ts](../packages/ledger/src/vat-return.ts#L244), `'de-AT'` and `9210` in [assets.ts](../packages/ledger/src/assets.ts#L1373), `€`/`EUR` in [derive-amounts.ts](../packages/receipts/src/derive-amounts.ts#L81). In `391c4fd`, `parseAmount` strips only the receipt's own currency code/symbol (refusing foreign currencies as plain numbers).

15. **Document contents written to immutable audit log (ADR-0030)** — **Status: Resolved in `3981575`**
    ([receipts/src/commands.ts](../packages/receipts/src/commands.ts#L673-L825)): `receipt.capture` and `receipt.extract` omit `auditOutput`, permanently storing supplier names, VAT IDs, IBANs, references, and line descriptions in `audit_log` for e-invoices/duplicates.

16. **Uncaught `OutsideKnowledgeError` in `retainUntil`** — **Status: Resolved in `3981575`**
    ([receipts/src/commands.ts](../packages/receipts/src/commands.ts#L771-L774)): If local extraction hallucinates (or an old e-invoice carries) an `issueDate` outside the knowledge horizon, `receipt.capture`, `receipt.store_extraction`, and `receipt.update` crash instead of falling back to the capture date.

17. **Advance/final invoice deductions mix distinct 0 % tax codes (plus negative-line and FX-refund bugs)** — **Status: Resolved in `237b1f3` + `f00f405` + `e726c5d`**
    ([deductions.ts](../packages/invoicing/src/deductions.ts#L22-L40), [0045_deduction_tax_code.sql](../packages/db/migrations/0045_deduction_tax_code.sql)): Deductions are now keyed by `(taxCodeKey, rateBp)` (`tax_code` backfilled on `document_deduction` with an additive `rate_bp = 0` split guard and `document_deduction_guard` disabled/re-enabled around the backfill in `e726c5d`, tested from populated `0044` -> `0045`), `spreadDeductions` handles negative imported advance lines cleanly, and `invoice.record_refund` supports `rateByPaymentDate`.

18. **Bank matching & CSV import bugs** — **Status: Resolved in `f00f405`**
    - Internal transfers (`bank_transaction.book` / `settle`) now enforce `target.currency === bankAccount.currency` and `transaction.amount === remaining` on the source transaction ([matching.ts](../packages/bank/src/matching.ts)).
    - CSV `parseMinorUnits` now validates strict 3-digit thousands grouping before stripping separators (`"12.34"` under `decimal: ','` is rejected instead of imported as `1,234.00`) ([values.ts](../packages/bank/src/values.ts)).

### Database Integrity & Concurrency

19. **Incomplete fixed-asset disposal triggers** — **Status: Resolved in `c09c761`**
    ([0037_asset_disposal.sql](../packages/db/migrations/0037_asset_disposal.sql#L74-L106), [0038_asset_take_over.sql](../packages/db/migrations/0038_asset_take_over.sql#L44-L95)): Prior-year depreciation and acquisition entries of a disposed asset can still be reversed (contradicting the inline comments), and `fixed_asset_guard()` does not inspect `journal_entry` status on state transitions. Hardened in `0044_trigger_and_lock_hardening.sql`.

20. **`bank_match` invariants bypassable via edited draft entries** — **Status: Resolved in `c09c761`**
    ([0019_bank_match.sql](../packages/db/migrations/0019_bank_match.sql#L73-L134)): Validation triggers only on `INSERT INTO bank_match`, not when linked `draft` journal lines are later modified or posted. Hardened in `0044_trigger_and_lock_hardening.sql`.

21. **Missing locks / race conditions** — **Status: Resolved in `c09c761`**
    - `opening.set_balance`, `opening.set_vat_carry_over`, `asset.post_depreciation`, and `asset.dispose` run without `lockLedger()`, enabling duplicate entries under concurrent requests ([opening.ts](../packages/ledger/src/opening.ts#L340-L401), [assets.ts](../packages/ledger/src/assets.ts#L860-L891)).
    - `document_payment_guard()` does not lock `document` `FOR UPDATE` on reversal `UPDATE`s—concurrent draft refund + payment reversal can produce negative net paid amounts ([0032_settlement.sql](../packages/db/migrations/0032_settlement.sql#L94-L106)). Fixed in `0044_trigger_and_lock_hardening.sql` and repository/command `lockLedger()` calls.

22. **Final invoice reopen restore & reversing entries on archived accounts** — **Status: Resolved in `c09c761`**
    - `cancelReopen()` hardcodes `status = 'issued'` even when a final invoice is 100 % covered by advance invoices instead of `'paid'` ([invoicing-repository.ts](../packages/db/src/invoicing-repository.ts#L1082)).
    - `PgLedgerRepository.reverseEntry()` rejects `!account.active` ([ledger-repository.ts](../packages/db/src/ledger-repository.ts#L192)), preventing reversals on archived accounts (including imported accounts).

### Frontend & Deployment

23. **Endless 800 ms autosave retry loop on errors** — **Status: Resolved in `8012afa`**
    ([InvoiceEditor.tsx](../packages/web/src/features/invoices/InvoiceEditor.tsx#L258-L262), [EstimateEditor.tsx](../packages/web/src/features/estimates/EstimateEditor.tsx#L207-L224)): Dependency-free `useEffect` immediately scheduled another save in 800 ms after any failed `save()` (422/500/429/offline).

24. **Stale `BookDialog` state when switching receipts via `n`** — **Status: Resolved in `8012afa`**
    ([ReviewPage.tsx](../packages/web/src/features/receipts/ReviewPage.tsx#L256), [BookDialog.tsx](../packages/web/src/features/receipts/BookDialog.tsx#L59-L69)): Missing `key={data.id}` caused payment date, service date, and FX amounts from receipt A to leak silently into receipt B.

25. **Duplicated & incorrect browser `disposalPreview` (ADR-0011, ADR-0015)** — **Status: Resolved in `8012afa`**
    ([assetModel.ts](../packages/web/src/features/assets/assetModel.ts#L22-L58)): Used floating-point `Math.round(a / b)` and ignored `carriedOver`, displaying full historical acquisition cost instead of `carriedOver.value` in the disposal year.

26. **Fragile backup & destructive, non-atomic restore** — **Status: Resolved in `d47c35e` + `25ac340` + `495165d` + `9ec8092` + `f8bfe1f`..`5227457`**
    ([deploy/marie](../deploy/marie)): Live `tar` tolerance and staged/verified atomic restore are fixed in `d47c35e`; `25ac340` adds explicit swap-loop error checking and rollback in `restore()`; `495165d` requires non-empty `files.tar` and cleans up/restarts on restore abort; `9ec8092` adds streaming AES-256-GCM backup encryption (`backup-crypto.ts`) by default (`.tar.enc`, with explicit `--unencrypted` opt-out and key excluded from the long-lived `marie` container); `f8bfe1f` eliminates `tar -tf | grep -q` SIGPIPE on large archives (verified with GNU tar 1.34 on 4,000 filenames); `24a4bb8` retains `.restore-old-<pid>` if `rollback_old` fails; `823edcb` documents `MARIE_BACKUP_KEY` for upgrades in [DEPLOYMENT.md](DEPLOYMENT.md) and gives an actionable error in [nightly-backup.sh](../deploy/proxmox/nightly-backup.sh); `5227457` preserves staging directories and leaves `marie` stopped if interrupted during the swap.

---

## 4. Notable Medium Findings (Selected Items Resolved on `fix/medium-term-review-findings`; Remainder Open)

- **MCP & HTTP Adapters:**
  - **Resolved (`3981575`, and the owner's decision of 2026-12-04):** `mcp-server/src/http.ts` (`#L176-L184`) now returns non-step-up `403 forbidden` on `HUMAN_ONLY_SCOPES` and disallowed commands; `organization_profile.set` (IBAN) is risk `irreversible` like `tax_profile.set`, so an agent's call always waits for a person's approval and no grant can exempt it.
  - **Resolved (`43fa5f1`, owner decision on Finding 6):** Downloads in [api.ts](../packages/server/src/web/api.ts), [store.ts](../packages/files/src/store.ts), and [storage-disk/src/index.ts](../packages/storage-disk/src/index.ts) are streamed (`openRead`/`readFileStream` with chunked SHA-256 & 64 KB streams and `O_NOFOLLOW`); uploads are buffered up to the file limit after pre-body scope/header/parameter checks (`contentBase64` stays required and `auditInput` stays a pure function of the input).
  - External network I/O (SMTP in [mail.ts](../packages/server/src/mail.ts#L72-L90), sevdesk `fetch_company_proposal` in [import-draft-execution-commands.ts](../packages/server/src/import-draft-execution-commands.ts)) held open DB transactions from the 10-connection pool (pool starvation risk). **Resolved (`605fe6e`):** the calls stay inside the command (`document.send` must stay atomic), but they are bounded and capped, not moved out of the transaction: [external-calls.ts](../packages/server/src/external-calls.ts) allows 3 such calls at once in the process and refuses a fourth at once, every call has an overall deadline that closes its socket (SMTP 45 s, which also ends a server that answers byte by byte; company fetch its timeout plus 2 s).
  - **Resolved (`43fa5f1`, `bd31d6d`):** Background jobs (`ExtractionJob`, `ImportFetchJob`, `ImportRunJob`) now drain cleanly with a bounded `stop(timeoutMs)` during idempotent shutdown ([web/server.ts](../packages/server/src/web/server.ts), [serve.ts](../packages/server/src/serve.ts)) (`43fa5f1`); `ImportDraftService.#cache` is bounded by LRU max entries and TTL, and `ImportRunJob` narrows its execution scopes to `IMPORT_RUN_SCOPES` (`bd31d6d`).
  - **Resolved (`43fa5f1`):** Uncaught `new URL(req.url, ...)` in [api.ts](../packages/server/src/web/api.ts) and [auth-server/src/server.ts](../packages/auth-server/src/server.ts) now return HTTP 400 with security headers on malformed request targets.
- **XML, E-Invoice & Bank:**
  - **Resolved (`f00f405`):** [camt.ts](../packages/bank/src/camt.ts) now calls `XMLValidator.validate(xml)` before parsing (malformed XML is rejected explicitly).
  - **Resolved (`c47d64c`, `708aa4a`, `5a3d286`):** PDFs are parsed in a single-use child process with enforced limits (new `@marie/isolate`: RSS poll with SIGKILL above `MARIE_PDF_MEMORY_MB`, default 512; 30 s; result size; at most two at once; `oom_score_adj` 1000 in the child; the container limit `MARIE_MEMORY_LIMIT` as backstop). Attachments, text, layout and page rendering run there; [pdf-streams.ts](../packages/einvoice/src/pdf-streams.ts) and its pre-check are removed. A PDF that fails in isolation counts as "no e-invoice" (one log line with the code) or as a failed extraction. Notes and limits: [spike 0039](spikes/0039-pdf-isolation-notes.md). Images and XML are still parsed in the server process.
  - **Resolved (`413d210`):** UTF-16 LE/BE BOM decoding added to `detectFormat` in [bank/src/helpers.ts](../packages/bank/src/helpers.ts) and duplicate `positions` tracking scoped per `<Stmt>` in [bank/src/commands.ts](../packages/bank/src/commands.ts) (keeping single-statement dedupe keys unchanged). The upload gate in [files/src/sniff.ts](../packages/files/src/sniff.ts) accepts XML and CSV in UTF-16 with a byte order mark where the caller asks (`allowUtf16`, bank statements only); a stored UTF-16 file is served as an opaque download.
  - **Resolved (`315e6a1`, `cba60bd`):** [cii.ts](../packages/einvoice/src/cii.ts) (`escapeXml`) now strips illegal XML 1.0 characters and validates `preceding.issueDate` via `date(..., 'qdt')` (`315e6a1`); [read-xml.ts](../packages/einvoice/src/read-xml.ts) (`checkTotals`) enforces exact `net + tax === gross` per EN 16931-1 BR-CO-15 (`cba60bd`).
  - **Resolved (`43fa5f1` and the owner's decision of 2026-12-04):** `organization_logo.store` ([commands-master.ts](../packages/invoicing/src/commands-master.ts)) now enforces `.max(base64Length(MAX_LOGO_BYTES))` before `auditInput` hashing; emailing `settled` advance invoices ([commands-mail.ts](../packages/invoicing/src/commands-mail.ts#L112-L116)) is allowed: `'settled'` is in `SENDABLE.invoice`, as the page already offered (marking copies as duplicates stays Q-57).
- **Extraction, Import & Governance Scripts:**
  - **Resolved (`4668ab4`):** [render.ts](../packages/extraction/src/ollama-vision/render.ts) bounds-checks JPEG EXIF segments and byte-order markers and rejects zero-width/zero-height PDF pages.
  - **Resolved (`4668ab4`):** [parse.ts](../packages/extraction/src/ollama-vision/parse.ts) orders `CURRENCY_WORDS` longest-first (`EURO` before `EUR`, `US$` before `$`, `SFr.?` before `Fr.`) and accepts umlaut month-first dates (`März`/`Jänner`/`Jän.`).
  - **Resolved (`80738df`, `c4fb093`, `f11d78c`, `3c5836d`):** [manifest.ts](../packages/import-sevdesk/src/manifest.ts) checks `manifest.json` with `lstat` (`80738df`); [runner.ts](../packages/import-sevdesk/src/runner.ts) uses the organization's base currency instead of hardcoded `'EUR'` (`c4fb093`); [plan.ts](../packages/import-sevdesk/src/plan.ts) drops conflicting duplicate positions and flags `row_conflicting_duplicate` on affected documents (`f11d78c`); [tax-profile-coverage.ts](../packages/import-sevdesk/src/tax-profile-coverage.ts) derives booking years from payment dates (`openReceipts`, `openInvoices`, `settlements`) (`3c5836d`).
  - **Resolved (`2f8011b`):** [generate-api-client.mjs](../scripts/generate-api-client.mjs) now uses depth-aware `parenthesize()` (wrapping object/union types inside arrays correctly).
  - **Resolved (`2f8011b`):** [check-boundaries.mjs](../scripts/check-boundaries.mjs) now checks multiline `from`/`import()`/`require()` forms, bare Node modules, `country-api`, `einvoice`, and `import-sevdesk`; [check-files.mjs](../scripts/check-files.mjs) also guards `.xml`/`.csv` and explicitly blocks `private/`/`bench-private/`.
- **DB, Core, Web & Deploy:**
  - **Resolved (`8c583dd`):** `SUM(bigint)` and numeric-widening aggregates across `packages/db/src` ([connection.ts](../packages/db/src/connection.ts), [ledger-repository.ts](../packages/db/src/ledger-repository.ts), [asset-repository.ts](../packages/db/src/asset-repository.ts), [invoicing-repository.ts](../packages/db/src/invoicing-repository.ts), [bank-statement-repository.ts](../packages/db/src/bank-statement-repository.ts)) now convert through shared `parseSafeInteger()`, throwing `RangeError` outside `MIN_SAFE_INTEGER..MAX_SAFE_INTEGER` like the `INT8` parser.
  - **Partially resolved (`38ea2e1`, `42b44e4`):** `auth_session_resolve()` now re-verifies current `membership` in migration [0046_session_resolve_membership.sql](../packages/db/migrations/0046_session_resolve_membership.sql) (`38ea2e1`), and all missing tables and columns are added to [schema.ts](../packages/db/src/schema.ts) with an `information_schema` parity DB test ([schema-drift.db.test.ts](../packages/db/src/schema-drift.db.test.ts)) (`42b44e4`); rewriting untyped `sql<Row>` queries in `invoicing-repository.ts` remains **Open**. **Resolved (`a246ab5`):** `auth_totp_secrets()`, `auth_totp_reseal()`, `mail_settings_secrets()` and `mail_settings_reseal()` are no longer executable by `marie_app` (migration [0047](../packages/db/migrations/0047_secret_bulk_reads_owner_only.sql)); sealing and re-sealing of TOTP secrets and mail passwords is the owner-role command `pnpm secrets:reseal`, run by a one-shot `reseal` service between `migrate` and `marie`.
  - **Resolved (`3981575`, `ec2e2f3`):** `exportU30` ([country-at/src/uva/form.ts](../packages/country-at/src/uva/form.ts#L204-L214)) uses `Europe/Vienna` for filing date/current month and forwards `exemptSection` (KZ 020) (`3981575`); floating-point divisions on amounts and rates in `packages/country-at` and [assets-schedule.ts](../packages/ledger/src/assets-schedule.ts) were replaced with exact `BigInt` integer arithmetic and documented rounding (`ec2e2f3`).
  - **Resolved (`c8cd2a2`):** Frontend VAT drill-down ([VatPeriod.tsx](../packages/web/src/features/vat/VatPeriod.tsx)) now loads invoice links in one `journal.list` query on demand instead of N `journal.get` POSTs, [RunStep.tsx](../packages/web/src/features/import/RunStep.tsx) invalidates cached command queries on import completion, [BookDialog.tsx](../packages/web/src/features/receipts/BookDialog.tsx) and [DocumentViewer.tsx](../packages/web/src/features/receipts/viewer/DocumentViewer.tsx) handle rejected promises with localized `de-AT`/`en` error notices, and [Dialog.tsx](../packages/web/src/ui/Dialog.tsx) gives its `ResizeObserver` effect `[open]` dependencies and cleanup.
  - **Resolved (`9ec8092`, `c1875e5`):** `$target` quoting & revision/path validation in [ship.sh](../deploy/proxmox/ship.sh) and `no-new-privileges`, `cap_drop: [ALL]`, and `x-logging` log rotation in [compose.yaml](../deploy/compose.yaml) were fixed in `9ec8092`; base images in [compose.yaml](../deploy/compose.yaml) and [Dockerfile](../deploy/Dockerfile) are pinned to multi-architecture OCI index digests with update steps documented in [DEPLOYMENT.md](DEPLOYMENT.md) (`c1875e5`).
- **Maintainability / Structural Debt:**
  - **Resolved (`4a05716`):** The 5 largest files were split into cohesive modules (`db/invoicing-repository.ts` + mappers/master repo, `receipts/commands.ts` + shared/booking/import-files, `ledger/assets.ts` + repository/schedule/plans/queries, `server/import-draft-commands.ts` + schemas/execution-commands, `InvoiceEditor.tsx` + state/header/lines/tax suggestion).
  - **Resolved (`829c211`):** `packages/demo` and `packages/mcp-server/demo` were retired; `Browser` and OAuth/MCP test helpers now live beside their tests in `packages/mcp-server/src/test-notes.ts` and `packages/server/src/web/{test-browser,test-oauth-app,oauth-flow.test}.ts`.

---

## 5. Module Scorecard (Baseline `5f8efaa`)

| Module / Area | LOC (Src / Test) | Baseline Rating | Key Remaining / Baseline Areas |
|---|---:|---|---|
| `@marie/core` | 1,170 / 671 | **Good, 1 Crit.** | `approve()` auth/grant/re-validation (K-3 fixed), channel/actor gates, `canonicalJson` with `Date`, tests for `allocation`/`apportion`/`agents` |
| `@marie/country-api` | 1,269 / 170 | **Good** | Date-parameterized `AssetRules` (ADR-0017), stricter `runConformance` (`OutsideKnowledgeError`, `knowledgeUntil`, asset chart integrity) |
| `@marie/country-at` | 3,349 / 744 | **Good (Domain Bugs)** | `hasEuReverseCharge` vs third country, `none_agreed` advance, KU-B2B `resolveTax`, `checkU30` H1-2026 (fixed in `b4cff19`); `Europe/Vienna` time, `isIsoDate` guards |
| `@marie/db` | 14,161 / 11,263 | **Very Strong, 2 Crit.** | `assertApplicationRole` vs `marie_owner` (K-5 fixed), `0012` RLS backfill (K-6 fixed), `fixed_asset`/`bank_match`/`document_payment` triggers, `reverseEntry` on archived accounts, `schema.ts` drift |
| `@marie/ledger` | 7,299 / 2,175 | **Strong, 2 Crit.** | FX UVA `deductibility_unclear` (K-1 fixed), `planAt` disposal gap (K-2 fixed), locks on opening/depreciation, ADR-0008 leaks, split `assets.ts` |
| `@marie/receipts` | 3,046 / 1,158 | **Solid** | `auditOutput` on `capture`/`extract`, `OutsideKnowledgeError` on `retainUntil`, negative e-credit notes, N+1 in `receipt.list`, split `commands.ts` |
| `@marie/files` & `storage-disk` | 763 / 288 | **Strong** | XML prefix bypass in `sniff.ts` (fixed in `0ed0862`), `lstat`/`O_NOFOLLOW` in `DiskFileStore`, exact `decodeBase64` boundary |
| `@marie/invoicing` | 6,854 / 422* | **Solid** | 0 % tax-code separation in final-invoice deductions, `rateByPaymentDate` on refunds, negative imported advance lines, `settled` email, logo Base64 max |
| `@marie/einvoice` | 2,802 / 953 | **Strong** | Decompression/byte limits in `readEInvoice` (fixed in `46b82bc`), `preceding.issueDate`/XML control chars in `cii.ts`, zero tolerance on `net+tax=gross`, PDF pagination |
| `@marie/bank` | 3,576 / 1,366 | **Good** | Currency check on transfers, CSV thousands grouping, `XMLValidator.validate` in `camt.ts`, UTF-16 BOM sniffing, per-`<Stmt>` dedup |
| `@marie/server` | 6,832 / 11,836 | **Strong, 1 Crit.** | `MARIE_IMPORT_DIR` tenant isolation (K-4 fixed), SMTP SSRF & `mail_settings` key rotation (fixed in `98ce67e`), streaming instead of Base64 buffering, job shutdown, move I/O out of DB transactions |
| `@marie/auth-server` | 1,503 / 170* | **Good (2 High)** | `X-Forwarded-Host` bypass, `Secure` cookies + HSTS + derived `cookieKeys` (fixed in `d1508fa`), `recordGrant` ordering, spike cleanup |
| `@marie/mcp-server` & `demo` | 1,087 / 1,281 | **Good** | Avoid step-up challenge on `HUMAN_ONLY_SCOPES`, retire `packages/demo` |
| `@marie/extraction` | 2,562 / 918 | **Very Clean (DoS/Parse)** | PDF page limit & single parse + image pixel limit (fixed in `46b82bc`), `jpegOrientation` OOB, `EURO`/`EUR` regex, local-model re-verification |
| `@marie/import-sevdesk` | 9,185 / 8,914 | **Very Clean (1 High)** | ID validation/path traversal in `fetch-export.ts` (fixed in `d018a8e`), `manifest.json` `lstat`, `bookingYearsOf` by payment year, duplicate lines, Retry-After/timeout |
| `@marie/bench` | 5,953 / 2,295 | **Strong** | Enforce `network: 'loopback'`, `realpath` check in `loadDataset`, GET token protection in review server |
| `@marie/web` & `shared-ui` | 42,078 / 14,285 | **Very Strong (3 High)** | Autosave retry storm (`InvoiceEditor`/`EstimateEditor`), `BookDialog` `key={data.id}`, server-side `disposalPreview` (fixed in `8012afa`); `VatPeriod` N+1, `RunStep` invalidation |
| `deploy/` & `scripts/` | — | **Good (Hardening Needed)** | Live-`tar` exit-1 & atomic restore (fixed in `d47c35e`), backup encryption, `ship.sh` quoting, SPDX parser in `check-licenses.mjs`, `generate-api-client.mjs` parenthesization |

*\* Extensive additional integration tests reside in `packages/db` and `packages/server`.*

---

## 6. Recommended Prioritization & Current Status

### 6.1 Immediate (Blockers for Real Bookkeeping & Multi-Tenant Security) — **Completed (`1b065d7`)**
K-1 (FX UVA `deductibility_unclear`), K-2 (`planAt` gap), K-3 (`CommandExecutor.approve`), K-4 (`MARIE_IMPORT_DIR` per organization), K-5 (`assertApplicationRole` vs `marie_owner`), K-6 (`0012` RLS backfill).

### 6.2 Short-Term (Pre-Production / VM Readiness) — **Completed (`d1508fa`..`d47c35e`)**
- OAuth `X-Forwarded-Host` + `Secure` cookies/HSTS + derived `cookieKeys`/`csrfKey` (`d1508fa`)
- `fetch-export.ts` ID validation & `outDirectory` containment (`d018a8e`)
- `mail_settings` key rotation & SMTP SSRF protection (`98ce67e`)
- XML namespace-prefix check (`0ed0862`)
- PDF/XML/image DoS resource limits (`46b82bc`)
- `country-at` domain fixes (`third_country_service`, `none_agreed`, small-business B2B `resolveTax`, `checkU30` KZ 124/125) (`b4cff19`)
- Web UI fixes (`InvoiceEditor`/`EstimateEditor` autosave, `BookDialog` `key={data.id}`, server-side `disposalPreview`) (`8012afa`)
- `deploy/marie` live-`tar` exit-1 tolerance & staged/verified atomic `restore` (`d47c35e`) *(backup encryption remains open separately)*

### 6.3 Next Cleanup Block (Quality & Long-Term Stability) — **Completed on `fix/medium-term-review-findings` (`c09c761`..`5227457`)**
- **Completed (`c09c761`):** DB trigger & locking hardening (`fixed_asset`, `bank_match`, `document_payment` + `reverseEntry` on archived accounts + `lockLedger` on opening/asset posting)
- **Completed (`3981575`, `391c4fd`):** `canonicalJson` (`Date`/`.toJSON()`), channel/actor gates in command layer, `receipt.capture`/`extract` `auditOutput` redaction & `retainUntil` fallback, undated `AssetRules`, ADR-0008 leaks, and currency-restricted `parseAmount`
- **Completed (`945c350`, `25ac340`, `b674c5b`, `bd8e1d3`, `3ccc77b`, `495165d`):** Second-reading follow-ups (AT small-business missing-country `resolveTax` fallback + legal citations, `deploy/marie` swap rollback & archive/trap checks, bounded PDF attachment pre-verification, `approve()` missing-`grantId` refusal, `MARIE_MAIL_ALLOW_PRIVATE_ADDRESSES`, `vat_return.export` indentation, `DisposeDialog` preview errors, XML SVG/XHTML namespace check, [0038-migration-checksum-exception-notes.md](spikes/0038-migration-checksum-exception-notes.md))
- **Completed (`237b1f3`, `f00f405`):** Advance/final deduction 0 % `(taxCodeKey, rateBp)` grouping (`0045_deduction_tax_code.sql`), negative advance lines, refund `rateByPaymentDate`, bank transfer currency/remaining checks, CSV grouping & `camt.ts` `XMLValidator`
- **Completed (`2f8011b`, `43fa5f1`):** `@marie/bench` `network: 'loopback'` enforcement, SPDX / boundary / API-client-generator / file-guard script fixes, downloads are streamed (`openRead`) while uploads are buffered up to the file limit (after pre-body scope/header/param checks and with pure `auditInput` / required `contentBase64`), `organization_logo.store` max size, malformed URL `400`, graceful bounded job shutdown
- **Completed (`9ec8092`, `4a05716`, `829c211`):** Streaming AES-256-GCM backup encryption (`backup-crypto.ts`), `ship.sh` quoting, `compose.yaml` container hardening, splitting the 5 largest files, and retiring `packages/demo` & `packages/mcp-server/demo`
- **Completed (`e726c5d`, `f8bfe1f`, `24a4bb8`, `823edcb`, `5227457`):** Third-reading blockers & follow-ups (`document_deduction_guard` disabled/re-enabled around `0045` backfill + populated `0044` -> `0045` DB test, `tar -tf` SIGPIPE fix + 4,000-file GNU tar check, `rollback_old` `.restore-old` retention, `MARIE_BACKUP_KEY` upgrade doc & nightly error, `cleanup()` swap trap guard, `schema_migration` name fix in spike 0038, `AT:small_business` EU B2B `euB2bService` suggestion)
- **Verified (after `rawUpload` removal):** `pnpm check` (174 passed | 52 skipped, 3,038 passed | 618 skipped; API client `149e908c6ad27c51`, boundaries, 1,034 files, 233 licences ok), `pnpm test:db` (100 passed | 1 skipped `import-sevdesk.perf.db.test.ts`, 1,248 passed | 1 skipped), and `pnpm test:e2e` (109 Playwright tests passed); `deploy/smoke-test.sh` passed at `5227457` (including `tar (GNU tar) 1.34` 4,000-file check) and was not re-run for `rawUpload` removal.
- **Deferred / Remaining Open Outside 6.3:** See Section 4 remaining open items: the `mail_settings_secrets()` / `auth_totp_secrets()` bulk-read follow-up is resolved (`a246ab5`); open is rewriting untyped `sql<Row>` queries in `invoicing-repository.ts` onto the typed `schema.ts` tables.
