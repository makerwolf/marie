# ADR-0023: Advance invoices and final invoices

- Status: Accepted
- Date: 2026-11-30
- Decided by: project owner (drafted by the main session)

Nothing here was reviewed by a tax advisor.

## Context

A business asks for money before it delivers: an advance invoice
(Anzahlungsrechnung). When the work is done it issues a final invoice
(Schlussrechnung, Endrechnung) for the whole supply, on which what was
received in advance is taken off. MARIE has neither. An advance invoice
issued in another system comes in as an ordinary invoice with a mark
([ADR-0022](0022-open-years-from-another-system.md), status of
implementation), and nothing can deduct it.

What the sources say. **[L]** means read at RIS on 2026-11-30; **[S]** means
read on a secondary page that reproduces the Umsatzsteuerrichtlinien, because
the official site (findok.bmf.gv.at) could not be read by the tools; every
**[S]** has to be read at the source before it is relied on.

- The rules on invoices apply to a payment received for a supply that is
  not carried out yet: "so gelten die Vorschriften dieses Bundesgesetzes
  über die Rechnungsausstellung sinngemäß" (§ 11 Abs 1 Z 4 UStG). **[L]**
- A final invoice deducts what was received: "Wird eine Endrechnung erteilt,
  so sind in ihr die vor Ausführung der Lieferung oder sonstigen Leistung
  vereinnahmten Teilentgelte und die auf sie entfallenden Steuerbeträge
  abzusetzen, wenn über die Teilentgelte Rechnungen im Sinne dieses Absatzes
  ausgestellt worden sind" (§ 11 Abs 1 Z 4 UStG). **[L]** The deduction is by
  payments received, not by amounts invoiced, and it is owed only where
  advance invoices were issued.
- Tax shown that is not owed for the supply is owed because of the invoice
  until the invoice is corrected (§ 11 Abs 12 UStG). **[L]** A final invoice
  without the deduction shows the tax of the advance a second time; the
  Richtlinien name this consequence (UStR 2000 Rz 1526). **[S]**
- An advance invoice must show beyond doubt that it bills a payment in
  advance, and name the agreed time of the supply, or say that none is
  agreed (UStR Rz 1524). **[S]** It may be issued before the payment arrives
  (Rz 1523). **[S]** If less is received than invoiced, tax is owed for the
  part received, and the advance invoice need not be corrected (Rz 1523).
  **[S]**
- The tax on an advance arises when it is received, under both ways of
  taxation: § 19 Abs 2 Z 1 lit a (payment before the supply) and lit b
  (taxation by received payments, § 17) UStG. **[L]**
- EN 16931: document type code 386 is the prepayment invoice, 380 the
  commercial invoice; BT-113 is "the sum of amounts which have been paid in
  advance"; BG-3 refers to preceding invoices (Peppol BIS 3.0 code list and
  syntax pages). **[S]** That a final invoice is a 380 with BT-113 and BG-3
  is the reading here, not a sentence of a source.

Not found: what a final invoice has to say about an advance invoice that was
issued and never paid; whether tax is owed because of an advance invoice
that shows tax and is not paid (§ 11 Abs 12 and 14); anything on a change of
the tax rate between the advance and the supply.

The first user is taxed by received payments and keeps cash-basis accounts.
The posting policy already books income and output tax when a payment of an
invoice is posted, whatever the invoice is for.

## Decision

### 1. One document type, three kinds

- An invoice gets a kind: `regular`, `advance` or `final`. The kind is
  chosen in the draft and frozen with the issue. Advance and final invoices
  are invoices: one number series, the same states, the same commands for
  payments, refunds, sending, cancelling and reopening.
- A partial invoice for a part that was delivered (Teilrechnung) is a
  regular invoice. It is not part of this decision.
- The kind replaces the import mark `imported_as`: an advance invoice from
  another system comes in as kind `advance` and can be deducted like one of
  MARIE's own.

### 2. The advance invoice

- Lines as on any invoice: what is asked for in advance, with its category,
  tax code and rate. The tax code and the rate are those of the supply it
  is for.
- The country module adds what the document needs: the title
  ("Anzahlungsrechnung"), and the expected time of the supply. The draft
  takes an expected date or period, or the statement that none is agreed;
  the issue check refuses a draft with neither.
- A payment of an advance invoice is booked by the ordinary commands. Under
  cash basis and taxation by received payments that is income and output
  tax in the month of the payment. An advance invoice that is not paid has
  no entry.
- E-invoice data: type code 386.

### 3. The final invoice

- The lines are the whole supply, as on a regular invoice.
- The draft names the advance invoices it settles: issued invoices of kind
  `advance`, same contact, same currency, not cancelled, not settled by
  another final invoice. The link is `final_for` in `document_link` (the
  relation exists, unused, since the first invoicing schema).
- **What is deducted is what was received.** At the issue MARIE takes the
  posted payments of each named advance invoice, less posted refunds, per
  tax rate, as net and tax, and freezes them on the final invoice (a table
  of deductions: final invoice, advance invoice, rate, net, tax). The
  printed invoice shows the total of the supply, then per advance invoice
  its number and date with the net and the tax received, then the amount
  still due.
- The amount open on a final invoice is its gross total less the deductions
  less its own payments. A payment of the final invoice books the rest
  only: the deductions are spread over the lines of the same rate, and a
  payment takes what is left of each line. Income and tax of the supply are
  thus booked once: the advance when it came in, the rest when it comes in.
- The rate of a deduction must be a rate of the final invoice, and the
  deduction per rate must not exceed the lines of that rate. Otherwise the
  issue is refused. A change of the rate between the advance and the supply
  is therefore not handled, and MARIE says so instead of computing
  something.
- A final invoice whose deductions cover everything is issued as paid, with
  no entry of its own.
- E-invoice data: type code 380, the advance invoices as preceding invoices
  (BG-3), the deducted gross as the prepaid amount (BT-113), the rest as
  the amount due.

### 4. An advance invoice that is not paid in full when the final invoice is issued

- The final invoice deducts what was received, which may be nothing.
- Every advance invoice that an issued final invoice names is settled, paid
  in full or not: a state of its own (`settled`), reached only through the
  link of an issued final invoice.
  Nothing is open on it any more, no further payment can be recorded on it,
  and a bank transaction that names its number is suggested for the final
  invoice.
- No cancellation document is made for the unpaid part. The Richtlinien say
  an advance invoice need not be corrected when less is received (Rz 1523,
  **[S]**); whether that holds when nothing was received is a question for
  the tax advisor (Q-52). Until it is answered the issue of the final
  invoice warns when a named advance invoice was not paid at all, and the
  person can cancel that advance invoice first by the ordinary command.

### 5. Corrections

- An advance invoice with payments is cancelled like any invoice: after the
  payments are refunded ([ADR-0021](0021-tax-period-of-corrections.md)).
- Once a final invoice names it, an advance invoice cannot be cancelled,
  reopened or refunded on its own. The final invoice is corrected first.
- Cancelling a final invoice follows the ordinary rule (no payments of its
  own left). The cancellation releases the advance invoices: they return to
  the state their payments give them, and a new final invoice can name
  them. The money received in advance stays booked where it is.
- Reopening a final invoice ([ADR-0019](0019-reopening-issued-invoices.md))
  takes the deductions anew at the next issue.

### 6. Where the rules live

- `packages/invoicing` knows kinds, links, deductions and the arithmetic.
- The country module decides the title, the mandatory extra content, the
  wording of the deduction block, the warnings, and through the posting
  policy the tax point of each payment, as today. The Austrian module is
  written for taxation by received payments; for taxation by agreed
  consideration it refuses advance and final invoices until that case is
  researched.

## Consequences

- A migration: the kind and the expected time of supply on `document`, the
  state `settled`, the table of deductions, guards for the link, and
  `imported_as` folded into the kind.
- The payment allocation ("what a payment takes of each line") has to know
  the deductions. This is the part where a mistake books income twice or
  not at all; it needs tests against whole cases (advance, part payment,
  final, rest; refund; cancellation of the final invoice).
- The PDF template and the e-invoice writer gain the deduction block, the
  type code 386 and the prepaid amount. The validators of the e-invoice
  package must pass both documents.
- The VAT return needs nothing new: it reads the entries of the payments.
- The screens (MARIE's own, [ADR-0018](0018-web-app-first-slice.md)): the
  kind in the editor, the expected time of supply, choosing the advance
  invoices on a final invoice with what was received on each, the settled
  state. To be designed with the implementation.
- The import of final invoices from another system stays out until an
  export shows one (spike notes 0017, rule 40).

## Open

- Q-52 (tax advisor): the unpaid advance invoice at the final invoice; tax
  owed because of an advance invoice that shows tax and is not paid; the
  wording of the deduction block; a final invoice when no advance invoice
  was issued for a payment received in advance.
- The passages of the Richtlinien marked **[S]** have to be read at
  findok.bmf.gv.at.
- A change of the tax rate between the advance and the supply.
- Whether a customer who is a private person changes anything (§ 11 Abs 12
  speaks of an invoice to a business).
- Whether advance invoices should have a number series of their own. This
  draft says no: one series, as few series as possible.

## Status of implementation

Built on 2026-11-30 (migration 0030; spike notes 0024, "advance and final
invoices"; spike notes 0025, section 8). Settled while building, beyond the
text above:

- A final invoice names at least one advance invoice; without one the issue
  is refused.
- A final invoice that its deductions cover in full can still be cancelled
  and reopened, so that its advance invoices can be released.
- The expected time of supply uses the service period of the document, with
  a field of its own for "dated" or "none agreed".
- E-invoice data of an advance invoice without an agreed time of supply is
  valid EN 16931 but draws a Peppol warning and XRechnung notices (no
  delivery date); with a line of VAT category K no e-invoice data is
  written for it.

Known limits: an expected time of supply after the last day the country
module knows is refused when the draft is saved, and the editor does not
explain it; the problems of a final draft reach the screen with a general
sentence and the server's English detail; an expected period cannot be
taken back once saved; the approvals page does not show the kind or the
deductions of a held issue; the cancellation document of a final invoice
shows no deductions; the documents were looked at as images, not on paper.
Not reviewed by a tax advisor.

Changed by [ADR-0047](0047-overpayment-and-customer-credit.md) (2026-12-10):
a regular invoice may deduct a part of an advance invoice without settling
it, and a final invoice deducts what is then left, not all that was
received.

## Alternatives considered

- **Deduct the amounts invoiced in advance instead of the payments
  received:** simpler arithmetic and no dependence on payments; contradicts
  the wording of § 11 Abs 1 Z 4 and shows a deduction for money that never
  came.
- **The advance invoice as a document type of its own with its own series:**
  keeps regular invoices untouched; doubles states, payment rules, lists and
  import paths for a document that behaves like an invoice in everything
  but its title and one field.
- **Negative lines on the final invoice for each advance:** needs no new
  table; MARIE's lines cannot be negative, the deduction would enter the
  totals of the supply, and the e-invoice would lose the prepaid amount.
- **Cancel every unpaid advance invoice automatically when the final
  invoice is issued:** leaves no open document; issues cancellation
  documents nobody asked for, and cannot handle a part payment (an invoice
  with payments is not cancelled).
- **Record a payment in advance without any invoice and deduct it later:**
  what many do in practice; the deduction duty of § 11 Abs 1 Z 4 is tied to
  advance invoices, and income booked without a document is what MARIE
  avoids everywhere else.
