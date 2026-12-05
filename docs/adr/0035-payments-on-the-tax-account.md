# ADR-0035: Payments on the tax account and the VAT treatment of the profit

- Status: Accepted (built 2026-12-05; not tried with a real statement or a real export)
- Date: 2026-12-05
- Decided by: project owner (2026-12-05), after a review of the plan
  by the owner ("Prüfung Umsetzungsplan Abgabenkonto")

Amends ADR-0020 (bank statements and matching, booking kind
`tax_office`) and ADR-0024 (import in the web app, account mapping).
Answers part of Q-51.

## Context

- Payments to and from the tax account at the Finanzamt (UVA liabilities,
  VAT credits, income-tax prepayments, surcharges and interest) were booked
  through the bank kind `tax_office`: a VAT part on `vat_payable`, the rest
  on `private`. Surcharges had no place of their own; an income-tax part
  could not be told apart from other private movements.
- The tax profile already stored `profitVatTreatment` (`net` or `gross`)
  per dated period; a small business has `gross` forced by the country
  module. Nothing used it: the profit on the overview was always the net
  view (income and expense accounts).
- The sevdesk account 3500 "bezahlte Umsatzsteuer" had no target in the
  import mapping, and most tax-office payments in an export have no
  voucher at all.

## Sources

Read on 2026-12-05. [L] at the primary source, [S] through a secondary
source. The current wording of the EStR was read at Linde only; the
Findok PDF read is the version of 2009. **Check against the current
Findok text (EStR 2000, Dok.-Nr. 19973) before a release.**

- EStR 2000 Rz 744 (choice between gross and net), Rz 745 (gross: VAT
  received is income, VAT paid to the tax office and input tax paid are
  expenses, a credit is income), Rz 753 and 754 (net: VAT as a
  pass-through item; not for unecht exempt turnover such as a small
  business), Rz 755 (surcharges and deferral interest on VAT stay
  deductible under net), Rz 759 (net: everything from the VAT settlement
  with the tax office stays out), Rz 760 to 762 (a change of method is
  allowed between years, not during a year, with a transition rule:
  later flows that relate to the time before the change keep the old
  method). [L 2009 / S 2025]
- EStR 2000 Rz 4852 (2009 numbering): interest under § 205 BAO and
  ancillary charges of the income taxes are not deductible; VwGH
  26.11.1996, 92/14/0078 (surcharge). [L 2009]
- EStR 2000 Rz 4630, 4631 (regularly recurring payments, "kurze Zeit" =
  up to 15 days): no statement about VAT payments. [L 2009]
- § 214 Abs 4 BAO (Verrechnungsweisung); § 215 BAO (credit used for due
  debts). [S]
- BMF, Verzeichnis der Abgabenarten, 11/2025 (xlsx, linked from
  https://www.bmf.gv.at/themen/steuern/fristen-verfahren/steuerzahlungen.html):
  U Umsatzsteuer MM/JJJJ, E Einkommensteuer KVJ, SZA/SZB/SZC
  Säumniszuschlag JJJJ, ST Stundungszinsen JJJJ, ZI Anspruchszinsen JJJJ.
  The same page lists the IBAN of every Dienststelle (BIC BUNDATWW), one
  table until 2026-12-31 and one from 2027-01-01. [L]
- No source gives the layout of the remittance text of a transfer. The
  BMF handbook on eps payments has separate fields only. [?]
- USP, Einnahmen-Ausgaben-Rechnung: a small business ticks "Bruttosystem"
  in E 1a. [S]

## Decision

1. **The profit follows the method, nothing is stored on a category**
   (`packages/ledger/src/profit.ts`). Postings are made on the payment
   date (`posting.ts`), so the VAT lines lie in the year of payment. Net:
   income minus expenses. Gross: in addition the signed sum of all posted
   lines on `vat_payable` and `vat_input`, except opening entries of the
   carry-over. That makes a paid invoice count gross, input tax an expense
   when paid, a UVA payment an expense and a credit income; reverse charge
   nets out in its entry. The method of the tax profile period valid on
   the entry date applies. The overview shows the method with the profit.
2. **The method changes only between years, and not yet once anything is
   posted.** `tax_profile.set` refuses a change with a start other than
   1 January (`profit_vat_treatment_change_mid_year`, Rz 760) and any
   change once a posted entry exists
   (`profit_vat_treatment_change_unsupported`): the transition rule of
   Rz 760 to 762 is not computed. This replaces the owner's first wish
   (warn, do not block), after the review showed that a plain change
   would count amounts twice or not at all.
3. **The tax office booking has four parts**: `vat` (on `vat_payable`),
   `vat_charges` (the expense category `AT:ea.tax_office_charges`,
   "Säumniszuschläge und Stundungszinsen zur Umsatzsteuer"), `income_tax`
   and `income_tax_charges` (both on `private`, the line carries the
   part as `purpose`, migration 0054). One transfer can be split. The
   old `vatAmount` stays as a shorthand. A small business may book a
   `vat` part (VAT owed under reverse charge). The category cannot be
   archived; it reaches an existing organization on first use.
4. **A set-off on the tax account without a bank movement**:
   `tax_account.transfer` (from one part to another, a draft entry on
   the day the person names), with a dialog on the bank page.
5. **Recognition only proposes.** A transaction is a tax office movement
   by the name "Finanzamt" or an IBAN of the BMF list (or the form
   `AT.. 0100 0000 05.. ....`). The remittance parser reads the codes;
   a period only from an unambiguous pattern. U proposes `vat`, E
   `income_tax`, ZI `income_tax_charges`; surcharges and deferral
   interest are never proposed as `vat_charges` (the code does not say
   which tax they belong to). A submitted VAT return with the same
   payable amount is a further signal. Nothing is booked automatically.
6. **sevdesk import**: the mapping target `tax_office_vat` (proposed for
   3500 and accounts named like a VAT payment) books the payment of an
   open year as a tax office payment with a `vat` part. Closed years
   stay as booked; where the old system counted VAT payments as an
   expense in a year whose profile says `net`, the report lists a
   deviation (`closed_year_vat_payment_as_expense`) for the tax advisor
   and corrects nothing. Tax office transactions without such a voucher
   are listed as `probably_tax_account`.

## Consequences

- E 1a: the profile's method is the cross for "Bruttosystem/Nettosystem"
  once an E 1a report exists; the report itself is not built.
- The import of the account information from FinanzOnline (field `ATEXT`
  holds tax type and period per booking, BMF "Allgemeines
  Kontoinformationen") becomes the next slice: it splits payments exactly
  and finds set-offs that never reach the bank. Not built.
- Known limits (also in the backlog of `CLAUDE.md`):
  - The transition correction of a change of method (Rz 760 to 762).
  - Whether a UVA liability paid in January is a regularly recurring
    expense of the earlier year (§ 19 Abs 2 EStG); MARIE takes the
    payment date (question to the tax advisor).
  - The E 1a line 9230 of the charges category is an assumption; a
    refund of such charges reduces the expense.
  - On which day the inflow of a set-off takes place.
  - The remittance layout is not verified; the period is mostly null.
  - The VAT return signal does not check whether a period was paid.
  - Closed years: the gross view counts only the system accounts, not the
    technical VAT accounts of an imported year; the reverse deviation
    (gross year, payments not counted by the old system) is not found.
  - No e2e test of the parts form and the set-off dialog; the import step
    did not run against PostgreSQL in an e2e and never with a real export.

## Alternatives considered

- **Profit effect stored on a category** (a "VAT payment" category that
  is an expense): refused by the owner; wrong as soon as the method
  differs by year.
- **New private sub-accounts for income tax**: refused; a `purpose` on the
  line keeps the books as they are (see the roadmap, phase 2, private
  breakdown).
- **Only warn on a change of method**: refused after the review (see 2).
- **Automatic booking of recognised transfers**: refused; the remittance
  format is not verified and a surcharge cannot be assigned from its code.
