# ADR-0047: Money received beyond an invoice: overpayment and customer credit

- Status: Accepted (2026-12-10); built (slices 1 to 3)
- Decided by: main session (2026-12-10), on the owner's decisions of that
  day: the import takes an overpaid invoice; a customer credit is built as
  one possibility; an overpayment is ordinary income with VAT
- Date: 2026-12-10

Builds on [ADR-0023](0023-advance-and-final-invoices.md) (advance and final
invoices, the table of deductions), [ADR-0025](0025-settlements-on-one-bank-transaction.md)
(a bank transaction may keep a rest) and [ADR-0021](0021-tax-period-of-corrections.md)
(the tax period of a refund).

## Context

A customer transfers more than the invoice says. Three things can be meant:

1. The customer gives more on purpose and the business keeps it (a tip).
2. The money is for later work: the customer has a credit that later
   invoices use up. The same state arises when a customer pays in advance
   on an advance invoice and the work is then invoiced in several later
   invoices (the owner had this case).
3. A mistake, and the business pays the excess back.

Before this decision:

- An invoice cannot take more than is open on it (`overpayment`, in the
  command, in the bank matching and in a database trigger).
- A bank transaction matched to an invoice takes the smaller of its rest
  and the open amount; the rest of the transaction stays open and "Ohne
  Beleg buchen" books it, for instance as income in a category. Case 1 was
  therefore possible by hand.
- The sevdesk import refused a payment larger than the open amount, and an
  invoice of an open year with such a payment was not planned at all.
- Nothing knew a credit of a customer. An advance invoice is settled as a
  whole by exactly one final invoice (ADR-0023, section 4).
- A refund is limited to what was paid on the invoice, so the excess could
  not be paid back as such.

## Decision

### 1. An invoice is never overpaid

The refusal stays. A payment covers what is open on the invoice; what the
customer paid beyond it is a booking of its own on the rest of the bank
transaction. The person says which of the three cases it is.

### 2. The import takes the payment up to the open amount (slice 1)

- A payment larger than what is open on its document counts up to the open
  amount. The document comes in as paid. The reason
  `payment_exceeds_document` is a note, no longer a refusal.
- In an open year the stored bank transaction is matched for the capped
  amount, so its rest stays open and the person books it in MARIE. The
  import does not guess which of the three cases it is.
- In a closed year the entry is planned for the capped amount. The excess
  is booked nowhere, as in the old system.
- A further payment of a document that is already paid in full is not
  imported and does not hold the document.

### 3. The rest kept as income (exists)

"Ohne Beleg buchen" on the rest, with a category and a tax code. The tax
is owed with the receipt, like any income under taxation by received
payments.

### 4. A customer credit is a paid advance invoice (slice 3)

Decided on 2026-12-10 after slice 2 was built; it replaces the first draft
of this section, which planned a credit record of its own.

- **Tax and income at the receipt.** The owner's statement (2026-12-10): an
  overpayment is ordinary income with VAT. A credit is therefore not a
  liability account: the money is booked as income and output tax when it
  arrives, exactly as the payment of an advance invoice is (ADR-0023,
  section 2). Not reviewed by a tax advisor (Q-75).
- **No second kind of credit.** Money a customer leaves for later work is
  put on an advance invoice: the person issues one over the amount and
  matches the rest of the bank transaction to it. From there everything of
  section 6 holds: later invoices deduct it in parts, the advance invoice
  shows what is left, a final invoice closes it. The customer holds a
  document for the money given in advance. Whether such a document is
  owed, or right, for an overpayment is part of Q-75.
- **The guided way.** On the bank page the rest of a credit transaction
  offers "Guthaben des Kunden": it opens the draft of an advance invoice
  with the customer (of the invoice the transaction paid, when there is
  one), the amount of the rest and the tax code of that invoice. The
  person looks at it, issues it and matches the rest to it. MARIE issues
  nothing by itself.

### 5. Paying a credit back

The refund of the advance invoice (`invoice.record_refund`, or a debit
bank transaction matched to it as a refund), limited to what is left of it
(section 6). It books negative income and tax on the day of the refund
(ADR-0021). Built with slice 2.

### 6. Deducting an advance invoice in parts (slice 2, design)

The owner's decision (2026-12-10): any invoice may deduct. A final invoice
stays what ADR-0023 says; a regular invoice gets a deduction of its own.

- **A regular invoice names advance invoices with an amount.** The draft
  holds a list `advanceDeductions`: the advance invoice and an optional
  gross amount. Without an amount it is all that is left. Kind `advance`
  and cancellation documents deduct nothing. A document discount and a
  deduction on the same invoice are refused.
- **What is left of an advance invoice** is, per tax code and rate, what
  was received on it (posted payments less refunds) less what issued
  invoices that are not cancelled have deducted.
- **How an amount is taken.** From what is left, in the order rate, tax
  code, only at the tax codes and rates the invoice has lines of, each
  limited by the room of those lines, until the amount is reached. Within
  one tax code and rate the tax is the share of the tax left (rounded half
  up), the net is the rest; an amount that takes all that is left there
  takes its net and tax exactly. An amount that cannot be taken in full is
  a problem of the draft, not a smaller deduction.
- **Frozen at the issue**, in the same table of deductions, with the link
  `deducts_from`. Income and tax are booked once, as for a final invoice.
- **A regular invoice never settles an advance invoice.** The advance
  invoice keeps its state; it can still be paid, and what is paid later is
  left for a later invoice. Only a final invoice settles (ADR-0023,
  section 4), and it deducts all that is left, no longer all that was
  received.
- **What a deduction holds fast.** While an issued invoice deducts from an
  advance invoice, the advance invoice cannot be cancelled or reopened, a
  refund on it is limited to what is left, and a payment of it cannot be
  reversed below what was deducted. Cancelling or reopening the deducting
  invoice releases its deductions.
- **Printed and sent** as on a final invoice: the block of deductions and
  the amount still due, the advance invoices as preceding invoices and the
  prepaid amount in the e-invoice data. The title stays "Rechnung".
- The advance invoice shows which invoices deducted how much and what is
  left.

### 7. Slices

1. Import (section 2). Built 2026-12-10.
2. A regular invoice deducts advance invoices in parts (section 6): 2a
   model, commands, database; 2b documents and screens. Built 2026-12-10.
3. "Guthaben des Kunden" on the bank page (section 4). Built 2026-12-10.

## Consequences

- Money a customer paid in advance is taxed when it arrives; a year's
  profit holds advance money of work done later (the nature of cash basis).
- Deductions serve only schemes where the receipt is the tax point
  (`advanceFinalSupport`). The Austrian module knows no other today.
- Section 6 changes one rule of ADR-0023: a final invoice deducts what is
  left of an advance invoice, not all that was received. Its other rules
  stand.

## Open

- Q-75 (tax advisor): the tip and the credit; whether a document is owed
  for a credit that no advance invoice names (see also Q-52, last part);
  the mistaken payment that is returned.
- An advance invoice that will not be paid further and has nothing left
  is closed only by a final invoice that names it.
- The excess on a payment in cash, on an expense document (the business
  overpaid a supplier), and a credit in a foreign currency.
- A credit at the end of the business, and one that the customer never
  uses.

## Alternatives considered

- **A liability account "Kundenguthaben"**, cleared when the invoice comes.
  Refused: under cash basis and taxation by received payments the money is
  income and taxed at the receipt; a liability would move both to the later
  invoice. It would also need a new kind of booking target (a category
  booking takes income and expense accounts only).
- **Allowing an invoice to be overpaid.** Refused: income and tax of the
  excess would be spread over the lines of an invoice that does not name
  them, and every check of "paid in full" would need a second meaning.
- **The import books the excess as income by itself.** Refused: the import
  cannot know which of the three cases it is.

- **A credit record of its own** (contact, currency, the entry of the
  booked rest), deducted beside advance invoices. Refused after slice 2:
  every guard of the deductions would need a second source, and the
  customer would hold no document for the money.

## As built (slice 2a)

Model, commands, in-memory store and database of section 6 are built (migration 0074). Not built: the PDF, the e-invoice data, the web screens and the
handbook (slice 2b). Nothing here was reviewed by a tax advisor.

- A draft of kind `regular` carries `advanceDeductions: [{advanceInvoiceId, amount?}]` (gross, minor units; absent amount: all that is left). A final
  invoice keeps `advanceInvoiceIds`. Both on one draft, the field on another kind, and a discount on the whole document together with deductions are
  refused. Issuing freezes the rows in `document_deduction` and a `deducts_from` link; the advance invoice is not settled. Reissuing a reopened invoice
  rewrites `document.advance_deductions` to explicit amounts per advance invoice.
- What is left (per tax code and rate): received less the rows of invoices in status issued, partly paid or paid. A cancelled, reopened or draft invoice
  holds nothing, so cancelling or reopening releases its amount without deleting rows (rows go only at the next issue). SQL: `document_credit_left_by_rate`,
  `document_deducted_live_by_rate`, `document_advance_credit_short`, `document_advance_deducted`, `document_paid_by_own_deductions`. Domain: `leftByRate`,
  `takeDeductions` (`deductions.ts`).
- A final invoice deducts what is left of each advance invoice it names and settles it; a final invoice with nothing left to deduct is still allowed
  (the warning of ADR-0023 stands); a regular invoice with nothing left is refused (`advance_nothing_left`).
- Holding fast: cancelling or reopening an advance invoice with live deductions is refused (`advance_deducted`; a settled advance invoice keeps
  `settled_by_final_invoice`); a refund or the reversal of a payment that would leave less received than deducted at any tax code and rate is refused
  (`advance_credit_held`; also in `journal.reverse_preview`). A regular invoice fully covered by deductions is issued as paid with no entry and can be
  cancelled and reopened like a final invoice.
- Outputs: `advanceDeductions`, `advancePlan`, `deductions` for regular; an advance invoice shows `creditLeft` and `deductedBy`; `invoice.advance_candidates`
  takes `for` (or the draft) and lists the advance invoices with something left and `left*` fields.

Decisions beyond the text of section 6, and known limits:

- A refund is split proportionally over the rates and refused when any rate would drop below its deductions, also where the total room would still allow it.
- Restoring a reopened invoice (`invoice.reopen.cancel`) is refused (`advance_credit_held`) if its amount was used meanwhile.
- `creditLeft` is null in list rows. The reversal check is not mirrored in the in-memory store (the ledger side has none).
- An issued regular invoice with deductions prints without a deduction block and its e-invoice data carries none until slice 2b.
- The three e2e-level paths and the screens do not exist yet; the web app only compiles against the new fields.

## As built (slice 2b)

The printed invoice, the e-invoice data, the screens and the handbook of section 6 are built. Nothing here was reviewed by a tax advisor.

- Print and e-invoice: `advanceFinalOf` (`snapshot.ts`) gives a regular invoice with deductions the block of a final invoice (`PrintableAdvanceFinal.kind`
  `regular`; the PDF draws it for every kind but `advance`, and the ScanToPay amount is the amount due). The title stays "Rechnung"; the e-invoice stays type 380 with
  the advance invoices as preceding invoices (BG-3) and the deducted gross as prepaid amount (BT-113). The country module needed no change: the warning
  `advance_not_paid` reads `advances` of the facts, which only a final invoice carries.
- Editor: for kind "Rechnung" the section "Anzahlung abziehen" (`PartDeductionSection`, `AdvanceSection.tsx`) lists `invoice.advance_candidates` with `for: 'regular'`
  and shows nothing when the customer has none. A chosen advance invoice shows an amount field (empty: all that is left). The plan and its problems use `DeductionBlock`
  with its own lead and title. While a discount on the whole document is entered, the section shows a note instead and the draft is saved with no deductions (the
  choice stays on the screen and comes back when the discount is removed). An amount that is not a positive amount marks the draft `invalid` and is not saved.
- Issued page: a regular invoice with deductions shows the block and "Noch zu zahlen nach Abzug"; an advance invoice shows "Davon abgezogen" (linked) and "Noch übrig".
  The approvals preview shows the deductions of any invoice whose plan names advance invoices. The sentences for `advance_deducted` and `advance_credit_held` were reworded.
- Tests: `advance.test.tsx`, `invoice-pdf.test.ts`, `advance-part-deduction.test.ts` (server) and `packages/web/e2e/advance-part.spec.ts`.

Known limits: the plan problem texts for `deduction_amount_too_large` name no rate; "Noch übrig" per rate is not shown on the advance invoice page (total only); the
section and the page show amounts in the currency of the advance invoice; the PDF, the e-invoice XML and the screens were not looked at by eye or on a phone, and in
dark mode not at all; the invoice editor does not warn when the amount typed is more than what is left before the server's plan answers; no e2e of the keyboard path,
of the issue by an agent or of cancelling the deducting invoice.

## As built (slice 3)

The guided way of section 4 is built in the web app; no server change. Nothing here was reviewed by a tax advisor (Q-75).

- Bank page: on a credit transaction with an open rest (also one with nothing matched), the section "Guthaben des Kunden" (`CustomerCredit.tsx`, next to "Ohne Beleg buchen")
  opens a dialog: customer (`ContactPicker`), category (income accounts) and tax code (output side), each preset from the first line of the one invoice the
  transaction is matched to (`invoice.get`); with none or several matched invoices the customer is chosen, category and tax code stay "Standard".
- Confirming calls `invoice.draft.create` with kind `advance`, `noSupplyTimeAgreed: true`, `priceMode: 'gross'` and one line whose unit price is the open rest. The gross price mode is
  the answer to the rounding question: the line's gross is the rest to the cent at every rate, so no net has to be found. The description is "Guthaben aus Überzahlung" or
  "Credit from overpayment" by the language of the matched invoice (`language` is passed on only then; otherwise the server's default language applies and the text is German).
  The draft opens in the editor at `/invoices/<id>?fromTx=<transaction>`; nothing is issued.
- The page of that advance invoice (draft and issued) shows a note "Ordnen Sie jetzt den Rest der Banktransaktion vom … zu" with a link back to the transaction while the
  transaction has an open rest. The existing search "Rechnung oder Beleg suchen" and the suggestions already offer an advance invoice (`invoice.list` with `type: invoice` covers all kinds), so no
  matching code changed.
- Tests: `customerCredit.test.tsx` (unit), `packages/web/e2e/bank-credit.spec.ts` (invoice 120,00, transaction 170,00, credit draft, issue, match of the rest, 50,00 left).
- Handbook: "Der Kunde hat zu viel überwiesen" in `bank.md`, a pointer in `anzahlungs-und-schlussrechnungen.md`.

Known limits: the paying back is not offered on the bank screen (a debit transaction cannot be matched to an invoice there; the command `bank_transaction.match` with `refund: true` and
the refund on the invoice page work); the section is shown to a person with `invoices:write` and not checked against the base currency (a foreign-currency transaction is refused by the server
when matched); the note on the invoice page appears for any `fromTx` in the address, also for an advance invoice that did not come from the credit; the customer cannot be created in the
dialog; the matched invoice is read for its first line only (a mixed-rate invoice presets the rate of line 1); the screens were not looked at on a phone or in dark mode, only in e2e
screenshots (German, light); the matching of the rest is not guided beyond the note (the person searches the advance invoice by number).
