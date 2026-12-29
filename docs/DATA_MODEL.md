# MARIE – Data Model

Status: planning draft. Names are logical; physical naming and column types are
fixed when the stack is chosen ([ADR-0015](adr/0015-tech-stack.md)). Legal
facts referenced here are documented with sources in
[REQUIREMENTS_AT.md](REQUIREMENTS_AT.md).

## 1. Design rules

1. **Tenant scope everywhere.** Every business row has `organization_id`
   ([ADR-0002](adr/0002-self-hosting-first-tenant-ready.md)).
2. **Money is integer minor units plus currency.** No floats. Every amount in a
   foreign currency also stores the amount in the organization's base currency
   and the rate used.
3. **Issued and posted records are immutable.** Corrections are new records
   that point at the old one ([ADR-0010](adr/0010-immutability-and-audit-log.md)).
4. **The core stores keys, the country module gives them meaning.** Tax codes,
   account templates and report lines are referenced by stable keys such as
   `AT:vat.standard`. The core never interprets them.
5. **Snapshots on legal documents.** An issued invoice stores the customer
   address, tax rates and texts as they were at issue time, not references to
   live master data.
6. **Balanced entries under the hood** even in cash-basis mode
   ([ADR-0009](adr/0009-ledger-ready-entry-model.md)). This is what makes the
   later step to double-entry an activation, not a migration.
7. **Dated validity instead of flags.** Tax status, tax rates and rules have
   `valid_from` / `valid_to`.
8. **IDs are UUIDv7**, timestamps are UTC, business dates are plain dates in
   the organization's time zone.

## 2. Overview

```mermaid
erDiagram
    ORGANIZATION ||--o{ MEMBERSHIP : has
    USER ||--o{ MEMBERSHIP : has
    ORGANIZATION ||--o{ TAX_PROFILE_PERIOD : "tax status over time"
    ORGANIZATION ||--o{ FISCAL_PERIOD : has
    ORGANIZATION ||--o{ CONTACT : has
    ORGANIZATION ||--o{ ACCOUNT : "categories / accounts"

    CONTACT ||--o{ DOCUMENT : "customer of"
    DOCUMENT ||--|{ DOCUMENT_LINE : contains
    DOCUMENT ||--o{ DOCUMENT_LINK : "derived from / corrects"
    NUMBER_SEQUENCE ||--o{ DOCUMENT : numbers

    CONTACT ||--o{ RECEIPT : "supplier of"
    RECEIPT ||--|{ RECEIPT_LINE : "tax split"
    RECEIPT ||--o{ FILE : "original files"
    RECEIPT ||--o{ EXTRACTION_RUN : "recognised by"
    EXTRACTION_RUN ||--|{ EXTRACTION_FIELD : yields

    BANK_ACCOUNT ||--o{ BANK_TRANSACTION : has
    BANK_TRANSACTION ||--o{ ALLOCATION : "settles"
    DOCUMENT ||--o{ ALLOCATION : "paid by"
    RECEIPT ||--o{ ALLOCATION : "paid by"

    JOURNAL_ENTRY ||--|{ JOURNAL_LINE : contains
    ACCOUNT ||--o{ JOURNAL_LINE : "booked on"
    TAX_CODE ||--o{ JOURNAL_LINE : "taxed as"
    ALLOCATION ||--o| JOURNAL_ENTRY : "creates (cash basis)"
    FIXED_ASSET ||--o{ JOURNAL_ENTRY : depreciation

    FISCAL_PERIOD ||--o{ FILING : "UVA, annual forms"
    FILING ||--|{ FILING_LINE : "form line values"

    AUDIT_EVENT }o--|| ORGANIZATION : "append-only"
```

The EIRAM stages map to the model like this:

| Stage | Main entities |
|---|---|
| Estimate | `document` (type `estimate`), `document_line` |
| Invoice | `document` (type `invoice`, `credit_note`, …), `number_sequence`, `document_link` |
| Receipt | `receipt`, `file`, `extraction_run`, `bank_transaction`, `allocation` |
| Accounting | `journal_entry`, `journal_line`, `account`, `tax_code`, `fixed_asset`, `rule` |
| Money | `fiscal_period`, `filing`, reports (derived, not stored) |

## 3. Identity and tenancy

### organization
The business whose books are kept.

| Field | Notes |
|---|---|
| `id`, `name`, `legal_form` | legal form key comes from the country module |
| `country` | selects the country module, e.g. `AT` |
| `base_currency` | e.g. `EUR` |
| `locale`, `time_zone` | default `de-AT`, `Europe/Vienna` |
| `address`, `vat_id`, `tax_number`, further identifiers | printed on invoices |
| `settings` | invoice defaults, AI provider choice, etc. |

### user, membership
A `user` is a person who can log in. `membership` links a user to an
organization with a `role` (`owner`, `member`, `advisor_reads`, `advisor_books`;
ADR-0048). A membership can carry an end (`expires_at`), can be ended (`ended_at`:
the row stays, so names in the history still resolve) and says whether the
person may connect agents (`agents_allowed`). A person comes in by `invitation`
(a link that works once; only the hash of its token is stored). Agents are not
users; see `agent_grant`.

### agent_grant
An OAuth grant given by a user to an MCP client for one organization.

| Field | Notes |
|---|---|
| `client_id`, `client_name` | the MCP client; for the client id that local programs share, `client_name` becomes the names in `programs` |
| `programs` | names the programs using the grant gave themselves, at most five (migration 0127) |
| `granted_by_user_id` | the human on whose behalf the agent acts |
| `scopes` | e.g. `receipts:read`, `receipts:write`, `ledger:post` |
| `confirmation_policy` | which command classes need human confirmation |
| `expires_at`, `revoked_at` | |

### tax_profile_period
The organization's tax status as a dated history
([ADR-0005](adr/0005-vat-scope-mvp.md)).

| Field | Notes |
|---|---|
| `valid_from`, `valid_to` | no overlaps per organization |
| `vat_scheme` | country-module key, e.g. `AT:small_business`, `AT:standard` |
| `vat_basis` | `cash` (tax due on payment) or `accrual` (due on invoice) |
| `vat_filing_frequency` | `monthly`, `quarterly`, `none` |
| `profit_method` | `cash_basis` now; `double_entry` later |
| `profit_vat_treatment` | `gross` or `net` method in the profit calculation |
| `flat_rate_scheme` | optional country-module key for flat-rate expense schemes |

## 4. Master data

### contact
One table for customers and suppliers (a contact can be both).

| Field | Notes |
|---|---|
| `kind` | `company` or `person` |
| `name`, `addresses[]`, `email`, `phone` | |
| `country`, `vat_id`, `vat_id_checks[]` | each check stores date, service, result, reference number |
| `is_customer`, `is_supplier` | |
| `default_payment_terms`, `default_language`, `default_currency` | |
| `default_account_id`, `default_tax_code` | learned defaults for suppliers |
| `bank_accounts[]` | IBANs, used for matching |
| `e_invoice_address`, `e_invoice_address_scheme` | where the customer wants e-invoices (BT-49), an e-mail address unless another EAS scheme is chosen (ADR-0071) |
| `buyer_reference` | the reference the customer wants on every invoice (BT-10) |
| `contact_person[]` | persons or departments of the contact with an address of their own (table `contact_person`, ADR-0071) |

### item
Reusable invoice line: `name`, `description`, `unit`, `unit_price`,
`default_tax_code`, `default_account_id`.

### account
The single concept behind "category" in cash-basis mode and "account" in
double-entry mode.

| Field | Notes |
|---|---|
| `code`, `name` | code optional in the simple UI |
| `type` | `income`, `expense`, `asset`, `liability`, `equity` |
| `system_role` | optional: `bank`, `cash`, `receivables`, `payables`, `vat_payable`, `vat_input`, `private`, `suspense`, … |
| `parent_id` | hierarchy |
| `template_key` | key in the country module's chart template, e.g. `AT:ea.office_supplies` |
| `default_tax_code` | |
| `deductible_percent` | for partly deductible expenses |
| `is_visible_in_simple_mode` | system accounts are hidden from the cash-basis UI |
| `archived_at` | accounts are archived, never deleted once used |

A cash-basis user sees only `income` and `expense` accounts and calls them
categories. `asset`/`liability`/`equity` accounts with a `system_role` exist
from day one and are used by the posting rules.

### report_mapping
Maps accounts and tax codes to lines of official forms. Owned by the country
module, overridable per organization.

| Field | Notes |
|---|---|
| `form_key` | e.g. `AT:U30`, `AT:E1a` |
| `form_version` | forms change yearly |
| `line_key` | the form's line code |
| `source` | `account:<id or template_key>` or `tax_code:<key>` plus which amount (net, tax, gross) |
| `sign` | +1 / −1 |

### tax_code
Versioned data supplied by the country module.

| Field | Notes |
|---|---|
| `key` | e.g. `AT:vat.standard`, `AT:vat.reverse_charge.eu_service` |
| `direction` | `output`, `input`, `both` (reverse charge creates both) |
| `category` | `taxable`, `exempt`, `outside_scope`, `reverse_charge`, `intra_community`, `small_business` |
| `rate` | percentage, with `valid_from` / `valid_to` |
| `en16931_category` | VAT category code for e-invoices |
| `invoice_note_key` | mandatory text to print, if any |

Lines store the tax code key **and** a snapshot of the rate applied.

### number_sequence
`scope` (e.g. `invoice`), `pattern` (e.g. `{YYYY}-{seq:4}`), `next_value`,
`reset` (`never`, `yearly`). Numbers are assigned only at issue time, inside
the same transaction, so there are no gaps from discarded drafts.

## 5. Estimates and invoices

### document
One table for everything MARIE issues to customers.

| Field | Notes |
|---|---|
| `type` | `estimate`, `invoice`, `deposit_invoice`, `final_invoice`, `credit_note`, `cancellation` |
| `status` | `draft` → `issued` → (`accepted` / `declined` / `expired` for estimates; `partly_paid` / `paid` / `overdue` / `cancelled` for invoices) |
| `number`, `number_sequence_id` | assigned at issue |
| `contact_id`, `contact_snapshot` | snapshot frozen at issue |
| `contact_person_id`, `buyer_reference` | the contact person and, for invoices, the customer's reference; frozen at issue with the buyer's electronic address ([ADR-0071](adr/0071-contact-persons-and-electronic-addresses.md)) |
| `title` | what the document is about; kept beside it (table `document_title`), changeable after the issue ([ADR-0068](adr/0068-title-of-a-document.md)) |
| `issue_date`, `service_date_from`, `service_date_to`, `due_date`, `valid_until` | |
| `currency`, `fx_rate`, `language` | |
| `tax_profile_snapshot` | VAT scheme valid at issue |
| `price_mode` | `net` or `gross` entry of line prices |
| `totals` | net, tax per rate, gross, in document and base currency |
| `header_text`, `footer_text`, `payment_terms`, `legal_notes[]` | notes come from the country module's invoice rules |
| `rendered_pdf_file_id`, `structured_file_id` | the issued artefacts (PDF, e-invoice XML) |
| `content_hash` | hash over the canonical issued content |
| `issued_at`, `issued_by_actor` | |

Rules:
- A `draft` is freely editable and has no number.
- `issue` validates against the country module's invoice rules, assigns the
  number, renders and stores the artefacts, and freezes the row.
- An issued document is never edited. A correction is a new document of type
  `cancellation` or `credit_note` linked to the original.

### document_line
`position`, `item_id?`, `description`, `quantity`, `unit`, `unit_price`,
`discount`, `tax_code`, `tax_rate_snapshot`, `account_id` (income category),
`net`, `tax`, `gross`.

### document_link
`from_document_id`, `to_document_id`, `relation`: `converted_to`
(estimate → invoice), `corrects`, `cancels`, `deposit_for`, `final_for`.
Converting an estimate copies lines and creates a link; both documents stay
independent afterwards.

### archived_invoice
Issued invoices of closed imported years, with their original PDF and links to
the entries that booked them. No `document`: nothing is computed, issued or
filed from them ([ADR-0067](adr/0067-documents-of-closed-years-can-be-found.md)).

### dunning (after MVP)
`reminder` rows per invoice with level, date, fees and the rendered letter.

## 6. Receipts and files

### file
Every stored blob.

| Field | Notes |
|---|---|
| `sha256`, `size`, `mime_type`, `original_name` | hash is also the duplicate key |
| `storage_key` | location behind the storage interface |
| `source` | `upload`, `mail`, `camera`, `watched_folder`, `mcp`, `generated`, `import` |
| `retain_until` | computed by the country module's retention rule |
| `created_at`, `created_by_actor` | |

Files are write-once. Deleting is only possible after `retain_until` and is
logged.

### receipt
An incoming business document (Beleg): supplier invoice, till receipt,
payment confirmation, contract.

| Field | Notes |
|---|---|
| `status` | `inbox` → `needs_review` → `ready` → `booked`; also `duplicate`, `rejected` |
| `kind` | `invoice`, `till_receipt`, `credit_note`, `other` |
| `file_ids[]` | original first; each a page or an attachment, in order, with a page range where several receipts share a file ([ADR-0065](adr/0065-several-files-of-a-receipt.md), [ADR-0066](adr/0066-one-file-with-several-documents.md)) |
| `structured_format` | e.g. `zugferd`, `xrechnung`, `ebinterface`, or null |
| `contact_id` | supplier |
| `document_number`, `issue_date`, `service_date_from/to`, `due_date` | |
| `currency`, `net_total`, `tax_total`, `gross_total` | the document's own currency and amounts |
| `fx_vat_rate`, `fx_vat_rate_date`, `fx_vat_rate_source`, `fx_paid_base_amount` | booking snapshot of a document in a foreign currency ([ADR-0026](adr/0026-foreign-currency.md)): rate for the tax base (units of the currency for 1 unit of the base currency), the day it is of, `ecb` or `manual`, and the base-currency amount that moved for the whole document. Set with the link to the entry, cleared with it; frozen while linked |
| `payment_hints` | IBAN, reference, "already paid by card" |
| `checks[]` | results of plausibility checks (sums, rates, VAT ID, mandatory fields) |
| `accepted_extraction_run_id` | which run the accepted values came from |
| `owed_tax_entry_id` | the posted entry of the tax the recipient owes, booked before the payment ([ADR-0070](adr/0070-tax-owed-by-the-recipient-is-booked-when-it-arises.md)) |
| `reviewed_by_actor`, `reviewed_at` | |

### receipt_line
The booking-relevant split of a receipt: `description`, `net`, `tax_code`,
`tax_rate_snapshot`, `tax`, `gross`, `account_id`, `fixed_asset_id?`,
`private_share_percent?`. Many receipts have one line; a supermarket receipt
with two tax rates has two. A line marked `payment_difference` holds what was
paid above or below the document ([ADR-0020](adr/0020-bank-statements-and-matching.md)).

### fx_rate
Exchange rates per organization, currency and day (ADR-0026): `currency`,
`rate_date`, `source` (`ecb` fetched, `manual` entered), `rate` (numeric(20,8):
units of the currency for 1 unit of the base currency). Unique per currency,
day and source; a row is never deleted; a manual rate of a day is replaced by
setting it again. A booking copies the rate it used and never follows a later
change. The lookup takes the last rate on or before a day, at most 7 days
back, a manual one before a fetched one.

### extraction_run, extraction_field
`extraction_run`, written once (migrations 0040 and 0041): `receipt_id`,
`file_id`, `method`, `problems`, the actor, and per method:

- `structured` (ADR-0029): `syntax` (`cii`, `ubl`, `ebinterface`),
  `specification`, `container` (`xml`, `pdf`), `result` (the whole parsed
  document; document content, in no command output).
- `model` (ADR-0030): `outcome` (`applied`, `not_applied`, `failed`),
  `provider`, `model`, `model_digest`, `pipeline_version`, `duration_ms`;
  `result` is empty.
- `rules` (ADR-0060, migration 0098): the rules over the text layer of a PDF or, since slice 4, over the text that the local recognition read from a scan or photo (`pipeline_version` `<rules>-ocr:<recognition version>`; its fields carry `ocr_grounded` and `recognised_once`);
  `outcome` (`applied`, `not_applied`), `pipeline_version` (`TEXT_RULES_VERSION`),
  `duration_ms`; no provider, model or digest; `result` is empty. A run is
  stored only when the rules read something useful. A rules run that was stored
  because a model failed carries that failure among its `problems` (a code such
  as `timeout`); no other column changes.
  A `model` run that the rules took part in (ADR-0060 slice 3) has the version
  of the rules behind a plus sign in `pipeline_version` (`<extractor>+<rules and
  merge>`), and its field rows carry the reasons `readers_agree`,
  `readers_differ` or `read_by_rules`; over a scan the version of the rules ends in `-ocr` (the recognition's version is in the extractor's part).

`extraction_field`, written once, one row per value a model or rules run proposed:
`run_id`, `name` (a field of the receipt), `value` (as proposed; document
content, in no command output), `confidence` (a rule value from 0 to 1, not
a probability, or empty), `reasons` (codes). The structured path writes no
field rows.

Not built: `cost`, `page`, `bounding_box`, a `source` per field (`ocr`,
`rule`, `human`) and `receipt.accepted_extraction_run_id`; see
[AI.md](AI.md).

### rule
A learned or hand-written categorisation rule.

| Field | Notes |
|---|---|
| `match` | supplier contact, supplier VAT ID, IBAN, text pattern, amount range |
| `result` | `account_id`, `tax_code`, `private_share_percent`, tags |
| `origin` | `user`, `learned_from_correction`, `import` |
| `hit_count`, `last_hit_at`, `confirmed_count`, `overridden_count` | used to decide whether a rule may auto-apply |

## 7. Bank and payments

### bank_account
`name`, `iban`, `bic`, `currency`, `ledger_account_id` (the hidden asset
account), `kind` (`bank`, `cash`, `card`, `payment_provider`).

### bank_connection
How transactions arrive: `kind` (`ebics`, `file_import`, later others),
connection parameters, encrypted key material reference, `status`,
`last_fetched_at`.

### bank_statement, bank_transaction
Imported, immutable.

| Field (transaction) | Notes |
|---|---|
| `bank_account_id`, `statement_id` | |
| `booking_date`, `value_date` | |
| `amount`, `currency` | signed |
| `counterparty_name`, `counterparty_iban` | |
| `remittance_info`, `end_to_end_id`, `bank_reference` | |
| `dedupe_key` | stable hash to make imports idempotent |
| `status` | `unmatched`, `suggested`, `matched`, `ignored` |
| `raw` | the original record |

### allocation
The link between money movement and what it pays. This is the centre of the
cash-basis model.

| Field | Notes |
|---|---|
| `bank_transaction_id` or `cash_movement` | where the money moved |
| `target` | `document`, `receipt`, or `direct` (no document, e.g. bank fee, private withdrawal) |
| `amount`, `date` | partial payments are several allocations |
| `difference_kind?` | `cash_discount`, `bank_fee`, `rounding`, `write_off` |
| `journal_entry_id` | the entry this allocation produced |
| `match_source` | `auto`, `suggested_confirmed`, `manual`, `agent` |

One transaction can pay several invoices; one invoice can be paid by several
transactions.

## 8. Accounting

### journal_entry

| Field | Notes |
|---|---|
| `entry_date` | the date relevant for profit (payment date in cash basis) |
| `description` | |
| `source_type`, `source_id` | `allocation`, `receipt`, `document`, `fixed_asset`, `manual`, `opening`, `import` |
| `status` | `draft`, `posted` |
| `reverses_entry_id` | set on reversal entries |
| `fiscal_period_id` | |
| `posted_at`, `posted_by_actor` | |
| `created_by_actor_type`, `created_by_grant_id`, `created_by_agent_program`, `created_by_agent_model` | who made it; program and model are an agent's own statement (migrations 0121, 0127); frozen |
| `sequence_no` | gapless per organization, assigned at posting |

### journal_line

| Field | Notes |
|---|---|
| `account_id` | |
| `amount` | signed: positive = debit, negative = credit; lines of an entry sum to zero. Always in the base currency (a `currency` column holds it) |
| `original_amount`, `original_currency` | both or none: a category line made from a document in a foreign currency keeps the line net in that currency, signed as the tax base (ADR-0026) |
| `tax_code`, `tax_rate_snapshot` | on income/expense lines |
| `tax_base_amount`, `tax_amount` | |
| `tax_point_date` | the date deciding the VAT period; set by the country module |
| `contact_id?`, `receipt_id?`, `document_id?`, `fixed_asset_id?` | drill-down |
| `tags[]` | e.g. project or job, optional |

Example, cash basis, standard VAT, a paid supplier invoice of 120 with 20 tax
(numbers are illustrative only):

| Account | Amount |
|---|---|
| Expense: equipment | +100 |
| Input VAT | +20 |
| Bank | −120 |

The user only chose "equipment" and confirmed the match with the bank line.
The VAT and bank lines were added by the posting rules.

### Posting policies
A posting policy turns business events into entries. It is core code, selected
by `tax_profile_period.profit_method`:

- `cash_basis`: entries are created when money moves (from `allocation`).
  Issuing an invoice creates no entry; open items are derived from documents
  minus allocations.
- `double_entry` (later): issuing an invoice posts to receivables; an
  allocation clears the open item.

Where VAT timing differs from profit timing, `tax_point_date` carries the VAT
date independently of `entry_date`.

### fixed_asset
`name`, `acquisition_date`, `in_service_date`, `cost`, `useful_life_months`,
`method`, `receipt_id`, `account_id`, `disposal_date?`, `disposal_proceeds?`.
Depreciation schedule rows are generated by the country module's depreciation
rule and posted as entries at period end.

### fiscal_period
`kind` (`year`, `quarter`, `month`), `start`, `end`, `status` (`open`,
`closed`, `locked`). Closing a period blocks new entries dated inside it;
late changes go into the next open period or need an explicit, logged reopen.

## 9. Filings and reports

### filing
A prepared or submitted official return.

| Field | Notes |
|---|---|
| `form_key`, `form_version` | e.g. `AT:U30` for a given year |
| `period_start`, `period_end` | |
| `status` | `draft`, `prepared`, `submitted`, `corrected` |
| `export_file_id` | generated upload file, if the module supports one |
| `submitted_at`, `submission_reference` | |
| `corrects_filing_id?` | |

### filing_line
`line_key`, `amount`, and the list of contributing `journal_line` ids, so every
number on a form can be opened down to the receipts behind it.

Marking a filing `submitted` locks the period for the tax codes involved.

Reports (profit and loss, open items, VAT overview, asset register) are
queries over `journal_line`, `document` and `allocation`; they are not stored.

## 10. Audit and agent actions

### audit_event
Append-only, hash-chained per organization.

| Field | Notes |
|---|---|
| `seq`, `occurred_at` | |
| `actor_type` | `user`, `agent`, `system`, `import` |
| `actor_id`, `on_behalf_of_user_id`, `agent_grant_id` | |
| `channel` | `ui`, `api`, `mcp`, `mail`, `job` |
| `command`, `input` | the command and its arguments |
| `entity_refs[]`, `diff` | what changed |
| `confirmation_id?` | the human confirmation that released it |
| `reverts_event_seq?` | set when this event undoes another |
| `prev_hash`, `hash` | tamper evidence |

### pending_action
An agent's proposed command waiting for a human.

| Field | Notes |
|---|---|
| `command`, `input`, `preview` | preview = the effect as a diff |
| `requested_by_grant_id` | |
| `status` | `pending`, `approved`, `rejected`, `expired`, `executed` |
| `decided_by_user_id`, `decided_at` | |

## 11. How this grows into double-entry

| Needed for double-entry | Already present | To add later |
|---|---|---|
| Accounts of all five types | `account.type`, hidden system accounts | Country module ships a full chart template; UI shows all accounts |
| Balanced entries | `journal_line` amounts sum to zero from day one | Free manual entries in the UI |
| Receivables and payables | Derived open items; system accounts exist | `double_entry` posting policy posts them |
| Accrual VAT | `tax_point_date`, `vat_basis` | Policy switch per tax profile period |
| Opening balances | `source_type = opening` | Opening-balance assistant |
| Balance sheet | Asset, liability, equity accounts carry balances | Report definitions from the country module |
| Change of method | `tax_profile_period.profit_method` is dated | Transition entries at the switch date (country-specific) |

No table needs to be reshaped. The switch is a new tax profile period with
`profit_method = double_entry` plus transition entries.

## 12. Things deliberately not modelled in the MVP

Inventory, payroll, cost centres beyond simple tags, multiple base currencies,
recurring invoices, dunning levels, travel-expense per-diems, cash-register
signing. Each is listed with its reason in [ROADMAP.md](ROADMAP.md) or
[OPEN_QUESTIONS.md](OPEN_QUESTIONS.md).
