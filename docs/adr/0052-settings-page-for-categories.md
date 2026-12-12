# ADR-0052: A settings page for categories: the default private share and the place in the annual report

- Status: Accepted (2026-12-12); built
- Decided by: the owner (2026-12-12, eight questions answered one by one),
  written by the main session
- Date: 2026-12-12

Builds on [ADR-0051](0051-year-end-for-cash-basis-accounting.md) (slice 1:
`account.set_report_category`; slice 3: the private share of a receipt
line and `account.set_private_share_default`) and
[ADR-0048](0048-tax-advisor-access.md) (roles, the list of what a member
did).

## Context

Read from the code on 2026-12-12:

- The default private share of an expense category can be set on the
  review page of a receipt only. No page lists the defaults.
- An own or imported account gets its category of the annual report under
  "Jahresabschluss, In keiner Kennzahl" only, and only while it has none
  and an amount in the year: a choice once made cannot be changed or
  taken back in the web app, though the command can (`reportsAs: null`).
- No page of the web app creates, renames or archives an account.
  `account.create` and `account.set_active` are for agents; no command
  renames.
- `account.list` gives per account: key, name, kind, `active`, `imported`,
  `templateKey`, `systemRole`, `defaultTaxCode`, `deductibleBp`,
  `defaultPrivateShareBp`, `defaultPrivateShareNote`, `reportsAs`. It gives
  no line number of the annual form: that depends on the form of a year
  and comes through `annual_report.get` only.

## Decision

### 1. Scope

A page "Kategorien" ("Categories") at `/settings/categories` lists the
expense accounts that are no system accounts: exactly the accounts on
which the server allows a default private share. Income categories and
other accounts are not on it. Creating, renaming and archiving a category
are not part of this page yet.

### 2. What a row shows

A list, not a wide table: one row per category with name, key (the
account number), the marks "Eigene" (no template key), "Importiert" and
"Archiviert", and a short summary ("Privatanteil 40 %", "zählt als …").
A row opens (a button with `aria-expanded`) into sections:

- **Privatanteil**: percentage, "Wie ermittelt?", save, "Vorgabe
  entfernen" (`account.set_private_share_default`). The sentence that the
  default is for later receipts and changes no receipt that exists stands
  at the top of the page and in this section.
- **Jahresabschluss**, for an account without a template key only: the
  category it counts under, to choose, change and take back
  (`account.set_report_category`, the same choices as under "In keiner
  Kennzahl"), and a link to the annual report. An account of the template
  shows nothing here: it is its own category. No line number of the form.
- Display only: the usual tax code (its name from `tax_code.list`) when
  one is set, and the deductible share when it is below 100 %.

One command per button; nothing is saved for several categories at once.
A later setting of a category is a further section.

### 3. Filters and archived categories

A search field (name and key, accents folded as in the other filters of
the web app) and "nur mit Vorgabe". Archived categories are hidden; a
switch "Archivierte anzeigen", shown only when there are any, puts them
into the same list. Next to it the page says how many archived categories
have a default. Archiving removes nothing: an archived category keeps its
default, which can be set, changed and removed as on any other, with a
sentence that it works again once the category is active.

### 4. Who may change

Unchanged: both commands need `ledger:post` and are risk `draft` (owner,
member, advisor who books; an agent with the scope, without an approval).
A person with `ledger:read` only sees the list without fields. The two
commands get words of their own, with the name of the category, in the
list of what a member did.

### 5. Ways to the page

A card on "Einstellungen" after "Fahrzeuge", an entry in the command
palette, a link at the hints about a category's default on the receipt
review, and a sentence under "Jahresabschluss, In keiner Kennzahl" that a
choice can be changed here. No entry in the side navigation.

## Left out on purpose

- Creating, renaming and archiving a category in the web app (renaming
  needs a command and a decision about names in old entries and exports).
- Income categories and all other accounts.
- The line number of the annual form per category (depends on the year;
  would need a read command).
- The examples of the chart template (German only, not read by the owner
  or a tax advisor, not in `account.list`) and a count of entries.
- A changeable usual tax code per category.
- The full assignment of § 12 Abs 2 Z 1 UStG (full input tax deduction
  and taxed private use): open as Q-80 (a); the section "Privatanteil"
  has room for it.
- No new command and no new tax statement.

## As built (2026-12-12)

- Web only: `packages/web/src/features/categories/` (page, model, tests),
  route `/settings/categories`, the card on "Einstellungen", the entry of
  the command palette (`app/Shell.tsx`), the links on the receipt review
  (`PrivateShareFields.tsx`) and the sentence under "In keiner Kennzahl".
  No command, no migration. Handbook: einstellungen.md ("Kategorien"),
  belege.md, jahresabschluss.md, journal.md.
- The page reads `account.list` with `activeOnly: false` and
  `tax_code.list` of today. The choices of the section "Jahresabschluss"
  are the active expense accounts of the template, without the "usual
  choice" mark of the annual report page. Saving refreshes `account.list`
  and the queries of the annual report.
- Tests: a component test of the page and `e2e/categories.spec.ts` (set,
  change, remove, filters, archived switch, assign and take back, phone,
  keyboard only, the link from the receipt review).
- Limits: the words in the list of what a member did name no category
  (that list links receipts, entries, invoices and contacts only);
  unsaved input of a row is gone after a reload or on leaving the page;
  all accounts are loaded at once; a usual tax code that is not valid
  today shows its key; the search does not fold "ß" to "ss" (as the
  other filters of the web app); no test asserts the sentence under "In
  keiner Kennzahl"; the page was seen in e2e screenshots at most, not by
  the owner, not on a real phone; the sentences were not read by the
  owner.
