# Spike 0015: filings, and the lock of a filed period (notes)

Status: built, 2026-11-26, branch `feat/filings`, not committed. Everything tax-related here is unreviewed by a tax advisor.
Builds on `0014-uva-report-notes.md` (computing the return), `0010-persistence-notes.md` (unit of work, triggers) and
DATA_MODEL 9 (`filing`, `filing_line`).

## What was built

- **Migration `0006_filing.sql`** (owner applies it; 0001 to 0005 untouched). Tables `filing`, `filing_line`,
  `filing_line_source`, all with `organization_id`, composite foreign keys, forced row-level security, grants for
  `marie_app` (no DELETE, no TRUNCATE; lines and sources are INSERT-only).
  - `filing`: form key and version, `period_kind` (`month`/`quarter`), `period_start`/`period_end` (inclusive), `status`,
    prepared at/by, `submitted_on` (the date the user says), marked-submitted at/by, optional `submission_reference`,
    `superseded_at`, `discarded_at`, `corrects_filing_id`, `summary` (jsonb, the module's estimates), `diagnostics`
    (jsonb, the warnings of the computation). A CHECK ties the columns to the status.
  - `filing_line`: line key, label, amount, origin (`ledger`/`derived`); lines that net to zero are stored too, so a
    reversal stays visible.
  - `filing_line_source`: the contributing `journal_line` (real foreign key), side, amount type, signed amount. Only this
    link is stored; the drill-down (entry number, description, account, tax code, tax point) is read from the posted
    journal, which never changes.
  - Partial unique index: one `prepared` or `submitted` filing per organization, form and exact period.
- **`@marie/ledger`**: `filing-repository.ts` (types, `FilingRepository`, `FILING_STORE`), `filings.ts` (commands),
  `vat-return-figures.ts` (the computation, moved out of `vat-return.ts` unchanged), `InMemoryFilingRepository` in
  `memory.ts`; `InMemoryLedgerRepository` takes the filing repository as an optional constructor argument and applies
  the same lock. New `LedgerErrorCode`s `period_filed` and `filing_wrong_status`; `VatReturnErrorCode`s
  `filing_not_found`, `filing_wrong_status`, `period_already_filed`, `changed_since_prepared`,
  `invalid_submission_date`, `invalid_input`.
- **`@marie/db`**: `PgFilingRepository` (registered in `PgUnitOfWork`), schema types, `period_filed` in the error translation.
- **Commands** (registered by `registerVatReturnCommands`, so `packages/server/src/commands.ts` did not change):

| Command | Scope | Risk | Notes |
|---|---|---|---|
| `vat_return.prepare` | `filings:write` | draft (inverse `vat_return.discard`) | compute, refuse on errors or a submitted overlap, discard the prepared filing of the same period, store |
| `vat_return.discard` | `filings:write` | draft (inverse `vat_return.prepare`) | prepared only |
| `vat_return.mark_submitted` | `filings:write` | irreversible, preview | `filingId`, `submittedOn`, optional `reference` |
| `vat_return.start_correction` | `filings:write` | irreversible, preview | submitted -> superseded |
| `vat_return.list`, `vat_return.get` | `ledger:read` | read | `get`: lines with drill-down as stored |
| `vat_return.export` | `ledger:read` | read | now `period` xor `filingId`; with a filing the file is built from the stored lines |
| `vat_return.compute` | `ledger:read` | read | output gained `filing`: `active`, `differsFromActive`, `differingKeys`, `overlapping` |

The scope `filings:write` is new. The dev server and the consent screen take scopes from the registry, so they show it
without a change; existing OAuth grants do not contain it, so an agent connected before this change cannot prepare or
mark filings until it is connected again. `server.db.test.ts` lists it in its `ALL` scopes.

## State machine

```
prepare --> prepared --mark_submitted--> submitted --start_correction--> superseded
              |  \--prepare again (same period)--> discarded
              \--discard--> discarded
```

Enforced twice: by the commands (friendly `VatReturnError`s) and by the trigger `filing_guard` (any other transition,
any change of the snapshot columns, any DELETE or TRUNCATE is refused, also for the owner and a superuser).
`corrects_filing_id` must point at a `superseded` filing of the same form and period (trigger). The next `prepare`
after a correction points at the most recently created superseded filing of that period; discarding and preparing
again keeps pointing at it.

`mark_submitted` checks, in this order, after taking the ledger lock: the filing is `prepared`; the date is after the
end of the period and not later than tomorrow (UTC clock plus one day, because the organization's time zone is not
known to the ledger); no other submitted filing of the same form overlaps; a fresh computation has no errors; the fresh
figures equal the stored ones. "Equal" is the amounts, the origin, the **journal lines behind each line**
(id, side, amount type, amount), the summary amounts and the form version, so a booking plus its reversal that nets to
the same totals still counts as a change. The refusal names the line keys that differ.

## How the lock works

`journal_entry_filing_lock`, a `BEFORE UPDATE` trigger on `journal_entry` for the transition draft -> posted. It
refuses (`marie:period_filed`, SQLSTATE `check_violation`, translated to `LedgerError` code `period_filed`) when a line of
the entry has a tax code and `coalesce(tax_point_date, entry_date)` lies in `[period_start, period_end]` of a
`submitted` filing of the organization. The `coalesce` is slightly stricter than "tax point date": a tax line without a
tax point date is counted by its entry date, exactly like `listTaxLines` does, so the figures of the period cannot
change that way either. A reversal is an entry like any other and keeps the original tax point, so reversing an entry
of a filed period is refused even if the reversal is dated later; the refusal rolls back the whole reversal (PostgreSQL)
or happens before the draft exists (in memory). Inserting lines into a posted entry cannot happen (0003 freezes them);
drafts are not in the books and can be created and edited, they are refused when posted.

The in-memory repository applies the same rule, so unit tests cover posting and reversing.

## Concurrency

Everything that decides what a period contains or whether it is locked takes the same lock first: the row lock on
`journal_head` of the organization, which posting takes anyway to hand out the gapless sequence number.

- `ledger_lock()` (SECURITY DEFINER, because the application role may not lock `journal_head`) is called by
  `PgFilingRepository.lockLedger()`, by the posting-lock trigger (before the check) and by the transition to
  `submitted`. The trigger name sorts before `journal_entry_update` of 0003, so the head is locked before the check; the
  later `UPDATE journal_head` of 0003 is the same row, same transaction.
- `prepare`, `discard`, `mark_submitted` and `start_correction` call `lockLedger()` first, then read the filing
  `FOR UPDATE`, then recompute. READ COMMITTED takes a new snapshot per statement, so after the lock is granted the
  recomputation sees every entry committed before it.
- Poster first: the marker waits for the poster's commit, then recomputes, sees the new entry and refuses
  (`changed_since_prepared`); the filing stays `prepared`.
- Marker first: the poster waits at its trigger until the marker commits, then its check sees the `submitted`
  filing and refuses (`period_filed`); nothing is posted and no sequence number is used.
- So both can never succeed with different figures. Tests: two deterministic orderings (a transaction holds the lock,
  the other is shown to wait, then released) and nine racing pairs in nine periods, each of which must end with exactly one
  winner.
- The snapshot rows are inserted `FOR SHARE`-guarded against the filing: lines can only be added while it is `prepared`,
  and not while another transaction submits it.

Cost: filing commands and postings of one organization serialise. Postings did already (gapless numbers).

## What the lock does not cover

- Only lines with a tax code are checked. An entry without tax fields that happens to touch the same accounts is not
  blocked; for a VAT return that is correct, a later income-tax filing would need its own rule.
- The lock ignores the form: any submitted filing locks tax lines in its dates. With a second periodic form on the same
  tax lines this would be too strict; with an annual form it would lock the whole year. Revisit when another form exists.
- Only `submitted` locks. A `prepared` filing does not, and drift is caught at `mark_submitted`.
- The database cannot recompute a return. "The figures are unchanged" is checked by the command under the lock; a writer
  with SQL access could set a filing `submitted` without that check (but not change the snapshot, and not post into the
  period afterwards).
- The fiscal-period close (`fiscal_period`) is a separate mechanism, untouched.
- A superuser can drop triggers; the audit chain and the immutability triggers are not a defence against that.
- Rows created before the filing existed are not special; nothing is backfilled.

## Limits and shortcuts

- A prepared filing's snapshot is complete at the end of `prepare`, but the database only guards that lines are added
  while the filing is `prepared`; a raw writer could still add a line in a later transaction while it is.
- Actors: prepare and mark-submitted are recorded on the row; who discarded or superseded is only in the audit log.
- `mark_submitted` is not an export and not a submission; `submittedOn` is what the user says. The authority's
  confirmation is not stored (`submission_reference` is free text).
- The drill-down of a stored line is reconstructed from the journal at read time; if an account key could be renamed the
  old filing would show the new key (there is no rename command today).
- `vat_return.export` with a filing works for `prepared`, `submitted` and `superseded` filings (a superseded one
  reproduces what was filed), refuses `discarded`. The tax number is still an input.
- Overlap: preparing or marking a period that overlaps a submitted filing of the same form is refused (a quarter and a
  month inside it). Two prepared filings with different, overlapping periods may coexist; the second cannot be submitted.
- `compute` reports only the filing of the exact period as `active`; others with overlapping days are `overlapping`.
- A change to existing tests: `journal.db.test.ts` expected the trigger message for `TRUNCATE journal_line`; since
  `filing_line_source` references `journal_line`, PostgreSQL refuses first, so the test accepts that message and checks the
  `CASCADE` variant too.
- The dev database `marie` is not migrated by this work. Apply 0006 with `pnpm db:migrate`; nothing in the ledger
  commands works against the old schema once the code runs (`FILING_STORE` tables are needed by `compute`).

## Questions for the tax advisor

1. Correction of a filed UVA: is the correct route always a new (corrected) UVA for the same period, so that a late
   reversal belongs to the filed period? Or may the correction be booked in the current period in some cases
   (de-minimis, errors found later, Vorsteuerberichtigung under § 12 / § 16 UStG)? This work does **not** book a
   correction into the current period; a reversal into a filed period is refused until the user starts a correction.
   If the rule is "current period" for some cases, it needs its own command and a rule for the tax point of the
   correcting entry.
2. Is the date the return was submitted what a later correction needs to refer to, or is the confirmation of the
   transmission (reference) required? What identifies a UVA to the authority besides the period?
3. When a quarterly filer was moved to monthly mid-year (or the reverse), can a submitted month and a prepared quarter
   legitimately overlap? Today the second is refused.
4. Is a return for a period with all lines at zero ("Nullmeldung") something the user marks as submitted like any other?
5. Do entries without tax fields ever belong to the VAT period lock (for example a reversal of a purely private
   transfer)? Today they do not.

## Open points for the project owner

- Whether `vat_return.mark_submitted` should also demand a tax number on the organization (not in scope here).
- Whether a failing `mark_submitted` preview should return the differences instead of an error, so an agent can show
  them to the human; today the preview throws, as `journal.post`'s does, and the agent receives the refusal.
- A UI for the state of the period (`compute.filing`) and for starting a correction does not exist yet.

## Checked by the main session

On 2026-11-26: `pnpm check` (730 tests) and `pnpm test:db` (200 tests)
repeated, both green. The lock trigger and `ledger_lock()` in migration 0006
were read. The concurrency tests were not repeated beyond that one run.

## Update 2026-11-29: corrections and the lock (ADR-0021)

The research of spike 0030 (Q-19, Q-37) showed that a change of the
consideration belongs to the period in which it occurs (§ 16 Abs 1 UStG; UStR
Rz 2386), not to the original period. [ADR-0021](../adr/0021-tax-period-of-corrections.md)
keeps the lock unchanged and moves the decision into the tax point:

- A booking with negative lines (received credit note, refund, discount) and
  `invoice.record_refund` get the date of the change as tax point, so they
  land in an open period and are not refused.
- `journal.reverse` is the correction of an error: it keeps the original tax
  point and is refused in a submitted period until `vat_return.start_correction`.
  Its description now says so.
- Still open: the filing route for errors found after the due date (Q-19).

## Update 2026-11-30: periods filed in another system (ADR-0022, section 4)

A person who moves to MARIE during a year has already filed some periods of
that year from the old system. The import brings the receipts of that year in
as ordinary entries; the old system does not export what was filed. So the
person says it, and MARIE records it.

What was built (migration `0026_filing_external.sql`):

- **`vat_return.record_external`** (scope `filings:write`, risk `irreversible`
  like `mark_submitted`, with a preview): a calendar month or quarter, the date
  it was submitted (after the end of the period, not in the future), an optional
  reference and note. It stores a filing with `origin = 'external'`, status
  `submitted`, no lines, no sources, an empty summary, and the form key and
  version the country module gives for the period. Refused with
  `period_already_filed` when a prepared or submitted filing (of MARIE or
  external) overlaps any day of the period, with `outside_knowledge` or
  `no_vat_return_form` when the module does not answer, with
  `imported_year` for a year imported as closed, with `invalid_submission_date`.
- **`vat_return.withdraw_external`** (same scope and risk, with a preview): sets
  an external filing to `discarded` with a reason. The record stays stored and
  audited; the period is ordinary again. It never works on a filing of MARIE
  (`filing_wrong_status`).
- **Database rules.** `filing.origin` (`marie` default, `external`),
  `external_note`, `withdrawn_reason`. The check `filing_status_fields` has a
  branch per origin: an external filing is `submitted` (or `discarded` with a
  reason), never `prepared`, never `superseded`, corrects nothing. Lines and
  sources cannot be added to it (`filing_snapshot_guard`). The guard inserts it
  as `submitted` by the actor of the transaction under the ledger lock, refuses
  an overlap with a submitted filing, and allows only
  `submitted -> discarded` afterwards. Filings of MARIE behave as before; the
  migration was tested on a database that holds filings of every status.
- **The lock** `period_filed` looks at the status only, so an external filing
  locks exactly like a submitted one of MARIE (database trigger, ledger
  repository twin, invoice payments). The message for an external filing says
  the period was filed in another system on that date and does not mention a
  correction or claim that MARIE computed the return.
- **No figures from MARIE.** `vat_return.compute`, `prepare` and `export` (by
  period or by filing id) for a period that an external filing covers (also a
  quarter that holds a recorded month) are refused with `filed_elsewhere`; the
  message names the date. `vat_return.periods` shows such a period with state
  `external`, no amount (`payable` null), no counts; a period of the other kind
  that overlaps it is `unavailable` with `filed_elsewhere`. `vat_return.start_correction`
  on an external filing is refused with `correction_of_external_not_supported`.
- **Warning before the cut-over.** `vat_return.compute` and `prepare` add the
  warning `period_before_cutover` (a warning, stored in the diagnostics of a
  prepared filing) when a completed import run exists whose cut-over date is
  after the start of the period and whose `closed_through_year` is before the
  year of the period (or null). Only what the run already stores is used. The
  warning says the figures hold only what was taken over from the old system
  and booked in MARIE, and points at `record_external`.
- **Screens** (German and English): the VAT overview shows "filed in another
  system" with the date and "amount not known"; a period without a filing offers
  "record as filed in another system" (date, reference, note, and the sentence
  that MARIE then locks the period and computes nothing); an external period
  shows what was recorded and offers only "withdraw the record" with a reason;
  the entry lock says the period was filed in another system. The approvals
  previews of both commands are shown in words.

Rules and limits:

- MARIE trusts the person's word. It cannot check that the period was filed, on
  that date, or that it was filed in full. Nothing here was reviewed by a tax
  advisor.
- An external filing has no amount: nowhere in MARIE is a figure shown for it
  (never a zero), and it feeds no estimate.
- A period that starts before the cut-over and is not recorded still computes
  from what MARIE holds; the warning is the only guard.

Open points:

1. **A correction of a period filed in another system.** Today it is refused
   (`correction_of_external_not_supported`); the person corrects it where it was
   filed and, if the record is wrong, withdraws it. How a correction works for
   such a period (what MARIE would prepare, with which figures, against which
   earlier return) is an open point of ADR-0022 and is built for nothing yet.
2. **A booking that arrives late for such a period.** The lock refuses it. Whether
   [ADR-0021](../adr/0021-tax-period-of-corrections.md) applies unchanged (a
   refund or credit note takes its own date) is not decided; the person withdraws
   the record or books with another date.
3. **Trust.** The record is the person's statement. A wrong record locks a period
   that was not filed; a missing record lets MARIE compute and file a period a
   second time. The warning for periods before the cut-over is meant to catch the
   second case, only for years of an import run.
4. A quarter and its months cannot both be recorded (one period has one filing);
   a person who filed months must record months.

