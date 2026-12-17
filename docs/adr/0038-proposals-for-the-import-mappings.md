# ADR-0038: Proposals for the import mappings

- Status: Accepted, built (slice 1 2026-12-06, slices 2 and 3 2026-12-07)
- Date: 2026-12-06
- Decided by: project owner (2026-12-06: MARIE is built for other people
  moving from sevdesk too, so the move must be as easy as possible)

## Context

- The account mapping and the invoice mapping (ADR-0022 section 3,
  ADR-0024, terms in `CONTEXT.md`) ask a person, for every combination of
  an old booking account, tax type, tax set and rate, for a category and a
  tax code. Today nothing is proposed except the single tax code that fits
  and a vehicle guess by account name (Q-68). A person who is not a tax
  advisor cannot answer most of these rows alone.
- The owner's filled mapping (shares only): the category depends almost
  only on the account (3 % of accounts end in more than one category);
  43 % of the rows use a tax set of their own (`custom`); vehicle costs are
  the largest group (21 %).
- The export holds more than the import reads (structure probe of
  2026-12-06, field names and shares only):
  - `undocumented_AccountingType.json`: 99 % of the accounts carry no
    `sevClient`; they are sevdesk's built-in chart, presumably with the same
    `id` for every customer (seen in one export only), with `skrAt`,
    `translationCode` and `taxCodeType`. The import reads name and `skrAt`.
  - `undocumented_TaxSet.json`: every tax set belongs to the customer, but
    carries the field of the VAT return (`vatReportFieldNet`,
    `vatReportFieldTax`), `taxSetCode` and `untdidTaxCategoryCode`. The
    import fetches the file and does not read it.
- The mapping commands `import_draft.set_*` are of risk `draft`: an agent
  may write a mapping without approval; the import run needs one.

## Decision

1. **Scope.** The account mapping and the invoice mapping. The bank
   mapping stays as it is.
2. **Proposal and decision.** Every value of a combination is a proposal
   or a decision and carries its origin: *standard*, *rule*, *agent* or
   *person*. Only decisions are imported; the run is refused while a
   combination holds a proposal. A confirmed proposal keeps its origin
   ("agent, confirmed").
3. **Standard table.** A data file in `packages/import-sevdesk`, for
   sevdesk's Austrian chart only: sevdesk account `id`, `translationCode`
   (checked against the export, so a changed id is noticed), the target
   (`receipt` with a category key and optionally a tax code,
   `not_an_expense`, `tax_office_vat`; the invoice mapping has no booking
   account in its combinations, so the table serves the account mapping only) and a state *checked* or
   *unchecked*. The table holds the chart that carries `skrAt` numbers
   (one of several built-in charts of the export; 91 % of the accounts the
   owner's vouchers use). An *unchecked* entry is proposed too, but is
   confirmed row by row like an agent's proposal. Its first draft is extracted by a script from the built-in
   accounts of the owner's export (those without `sevClient`: sevdesk's
   chart, not the owner's bookkeeping) and checked by the owner. It
   replaces the name search (`isVatPaymentAccount`, `vehicleAccountKind`)
   for built-in accounts; the name search stays for accounts of the
   customer. A test checks that every category key exists in the country
   template. Other charts (SKR03, SKR04, Switzerland) get no table.
4. **Tax set rule.** Dropped (owner, 2026-12-06). The structure probe of
   the owner's export found `vatReportFieldNet`, `vatReportFieldTax`,
   `taxSetCode`, `accountingExportVatField` and `specialCase` empty in
   every tax set; a tax set carries only the customer's own text, a short
   code and a rate. Nothing can be derived from it without guessing.
   Combinations with a tax set of their own stay open (or get an agent's
   proposal, slice 2). For tax type `default` the rate decides, as today
   (origin *rule*).
5. **Grouped confirmation.** Proposals of origin *standard* (checked
   entries only) and *rule* are shown filled in and grouped; one action
   confirms a group, single rows can be set otherwise. Proposals of origin
   *agent* are confirmed row by row. The screen says "usual mapping", not
   "correct".
6. **When proposals are made.** When the draft reads the export. A newer
   export proposes for new combinations and recomputes proposals; it never
   touches a decision.
7. **Agent.** MARIE has no model of its own for the mappings in this step;
   a person may let an external agent (MCP) help.
   - A read command gives per combination, besides what
     `import_draft.account_mapping` gives today, up to five most frequent
     supplier names and up to five position texts, no amounts. It uses the
     existing read scope of the import and is recorded in the file access
     log.
   - A new command `import_draft.propose_account_mapping` (and its invoice
     counterpart), risk `draft`, writes proposals with a short reason per
     row, only into combinations that are open or hold a proposal, never
     over a decision. `expectedVersion` is required.
   - The pages "Buchungskonten zuordnen" and the invoice mapping open with
     a box that can be folded: an agent can propose, the person confirms
     each row, the agent's provider sees account names, suppliers and
     position texts; a link to a help page with the `claude mcp add`
     command for this installation and a request to copy. It stays until
     every row is decided.
   - A skill "Import begleiten" in the repository, like `marie-booking`:
     what the agent asks (vehicles first) and what it never does (confirm,
     start the run).
8. **Vehicles.** A vehicle is a fact of the organization: kind (passenger
   car, zero-emission, light truck, motorcycle), from, until, a name. A
   plain list in the organization settings; the account mapping asks for
   it at the top when vehicle accounts occur. When exactly one vehicle
   covers the dates of a combination its tax code is proposed (origin
   *rule*); otherwise the row stays open. No link to the asset register
   (ADR-0028) yet; the cost limits of zero-emission vehicles (Q-31) stay
   out.
9. **Other fact questions** are not stored. § 109a is not asked: the
   standard table proposes `revenue_services`, agent or person set
   `revenue_services_109a` per account.
10. **Mapping file.** Version 2 with `origin` and `reason` per combination;
    version 1 is still read, every value in it counts as a decision of the
    person. `--fill-account-mapping` offers proposals as its default.
11. **Tax advisor.** The standard table is a tax
    statement: a question in `docs/TAX_ADVISOR_QUESTIONS.md` presents
    it; none of it was reviewed by a tax advisor.

## Slices

1. Proposal, decision and origin in the draft and the screens; standard
   table; mapping file version 2. (The tax set rule was dropped, section 4.)
2. Agent: read command, `propose_*`, the box, the help page, the skill.
3. Vehicles: the fact, the settings list, the question in the import, the
   proposed tax code. Independent of slice 2.

## Considered options

- **One fixed mapping for everybody.** Refused: a third of the decisions
  depend on facts outside the export (vehicles, private use, foreign
  suppliers).
- **A model inside MARIE (ADR-0030 provider) in the first step.** Later:
  the provider has not run through the server yet, and an external agent
  works today.
- **The agent writes through `set_*_mapping`.** Refused: it replaces the
  whole mapping and could overwrite a person's decision.
- **One vehicle answer instead of a list.** Refused: a change of vehicle
  inside the open years cannot be said with it.

## Consequences

- The import reads `TaxSet` and more of `AccountingType`; the field names
  were seen in one export only.
- An agent's provider receives account names, supplier names and position
  texts of the open years, on the person's choice.
- Whether sevdesk account ids are the same for every customer is an
  assumption until a second export is seen; the `translationCode` check
  turns a wrong assumption into an open row, not a wrong proposal.

## As built (2026-12-06, slice 1)

- A combination carries `origin`, `reason` and `confirmed`
  (`packages/import-sevdesk/src/provenance.ts`); an unconfirmed row with a
  value is a proposal, and the run refuses with
  `account_mapping_proposal_open` / `invoice_mapping_proposal_open`.
  Mapping files are version 2; version 1 is read as decisions of the
  person. A changed value becomes origin *person*, confirmed.
- Proposals of origin *standard* and *rule* are computed at every read
  for combinations without a stored value and never stored by the
  screens; unconfirmed computed rows count as undecided in the saved
  mapping. Reasons are codes (`standard_checked`, `rule_name_vehicle`,
  ...); the web gives them texts.
- The standard table (`standard-accounts-at.data.ts`, generated by
  `scripts/extract-sevdesk-standard-accounts.mjs`) is used when the
  account is built in and the export's `translationCode` is the entry's.
  An entry without a target proposes nothing, also not by name. An entry
  without a tax code takes the category's default code, else the only
  code that fits. The name search stays for the customer's own accounts
  and for built-in accounts not in the table (origin *rule*).
- Origin *rule* also proposes the only tax code that fits a `default`
  combination (category open), and in the invoice mapping
  `revenue_services` with the only fitting output code.
- The first draft of the table was filled by a model from account names
  and corrected in four places by the main session; every entry is
  *unchecked*, so nothing is confirmed in groups until the owner checks.
  A test in `packages/server` keeps its keys inside the Austrian chart.

Limits: the e2e exports use tax type `custom`, so no proposal is shown
end to end; the screens were not looked at by eye or on a phone; a row
stays in its group after a local change; the command-line dialogue
names origin and reason in English; no real export was mapped with it.

## As built (2026-12-07, slice 3)

- A vehicle (`name`, `kind`, `from`, `until`) is stored per organization
  (migration 0060, commands `vehicle.list/create/update/delete`, risk
  `draft`) and edited on the settings page "Fahrzeuge" and in a box at
  the top of the account mapping, shown when vehicle combinations occur.
- The country module says per kind whether input tax is deductible and
  which category the costs go to (`packages/country-at/src/vehicles.ts`,
  § 12 Abs 2 Z 2 lit b and Z 2a UStG and BGBl II 2002/193 § 1, read at
  RIS on 2026-12-07). A light truck goes to `vehicle_costs` with the
  deductible code (an assumption, marked there).
- A combination with a vehicle category and a code with a rate gets the
  kind's category and code (origin *rule*, `rule_vehicle_<kind>`) when
  exactly one vehicle covers its dates; with none or several the tax code
  stays open and the row says why. A code without a rate (insurance,
  vehicle tax) stays as proposed.

Limits: `--fill-account-mapping` knows no vehicles and keeps the
non-deductible default; a change of the vehicles reloads the form and
drops unsaved row input; no e2e of the settings page or the box; the
exceptions of lit b, the cost limits (Q-31) and whether a vehicle is a
light truck are not checked; the read command gives vehicle names to
every holder of `import:read`; no link to the asset register; not looked
at by eye or on a phone.

## As built (2026-12-07, slice 2)

- `import_draft.account_mapping_context` and `invoice_mapping_context`
  (scope `import:read`) give per combination up to five names (supplier
  or customer) and five position texts with counts, no amounts; each
  call writes an access log entry of kind `import_context` without file
  or content (migration 0061).
- `import_draft.propose_account_mapping` and `propose_invoice_mapping`
  (risk `draft`, `expectedVersion` required, `reason` up to 200
  characters, at most 500 rows) write rows of origin *agent*,
  unconfirmed, into open combinations or ones holding a proposal; decided
  and unknown combinations are skipped and reported; one invalid row
  refuses the call. They merge into the stored mapping.
- A foldable box on both mapping pages and the page
  `/settings/import/agent` with the connect line (client id from the
  server) and the request for the skill `.claude/skills/marie-import`
  ("Import begleiten").

Limits: the access log entry does not say which mapping or how many
rows, and is also written for a person calling the API; never tried
with a real MCP client, real sign-in or the real export; the skill was
not run by an agent; the command line knows no agent commands; the box
and help page were not looked at by eye or on a phone.

## As built (2026-12-18, acquisition cost of a vehicle)

- A vehicle may state its acquisition cost, gross (including VAT), in cents
  of the base currency (`acquisitionCostGross`, null: not stated; migration
  0100, `vehicle.create`/`vehicle.update`, a positive whole number, null
  clears it). The settings page asks for it for a zero-emission vehicle only.
- The country module decides (`vehicleTreatment(kind, cost)` in
  `packages/country-at/src/vehicles.ts`, UStR 2000 Rz 1985 idF 10.12.2025,
  read 2026-12-17 at Findok; § 12 Abs 2 Z 2 lit a UStG and BGBl II 466/2004
  give the amounts): up to 40 000 Euro (inclusive) full deduction
  (`costBand` `full`); above that up to 80 000 (inclusive) the deduction
  stays and self-supply tax (UStR Rz 59) is due on the part above 40 000,
  which MARIE names and does not book (`self_supply`, `selfSupplyExcess`);
  above 80 000 no deduction, category `vehicle_costs` (`none`); no cost:
  deductible as before, `not_stated`. The other kinds ignore the cost.
- The import proposals use it: a zero-emission car above 80 000 is proposed
  like a passenger car (reason `rule_vehicle_zero_emission_none`), one in the
  middle band keeps the deductible code and says so
  (`rule_vehicle_zero_emission_self_supply`). `vehicle.list` gives each
  vehicle a `costBand` from the country (the web page shows one sentence per
  band; the browser computes nothing).

Limits: whether the limits apply to leasing and rental is not settled (the
form says so); the self-supply is not booked; a cost in a foreign currency
is not possible; the cost is not linked to the asset register; not read by a
tax advisor; the sentences were not read by the owner.
