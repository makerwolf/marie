# MARIE – Questions for the tax advisor

Date: 2026-11-26, research added 2026-11-29, second check 2026-12-01. Status: consolidated from the
project's notes; nothing in this document is an answer, and nothing in it is
tax or legal advice.

Provisional answers to every question, found in the sources on 2026-12-17 and
read by no tax advisor, are in
[TAX_ADVISOR_PROVISIONAL_ANSWERS.md](TAX_ADVISOR_PROVISIONAL_ANSWERS.md).

### Research of 2026-11-29

Each question now carries a line "Research 2026-11-29" with what the
primary sources say (RIS, UStR 2000 idF 10.12.2025, EStR 2000 idF
21.04.2026, BMF forms); the quotes and sources are in
[spikes/0030-tax-advisor-research-notes.md](spikes/0030-tax-advisor-research-notes.md).
The research answers no question for the advisor; it narrows them. The
sources contradicted what MARIE assumed or did in five places. All five
were fixed on 2026-11-29 (the rules stay `reviewedByTaxAdvisor: false` and
now cite the new sources); the last column is what stays for the advisor:

| Question | MARIE assumed | The sources say | Fixed 2026-11-29 | Still open for the advisor |
|---|---|---|---|---|
| Q-19, Q-37 | a credit note or correction of a filed period belongs to the original period | changes of the consideration go into the period in which the change occurs (§ 16 Abs 1 last sentence UStG; UStR Rz 2386); only real errors go into the original period | [ADR-0021](adr/0021-tax-period-of-corrections.md): a booking with negative lines (received credit note, refund) takes the date of the change as tax point; `journal.reverse` corrects an error and keeps the original tax point (the lock applies). New `invoice.record_refund`: a refund to a customer falls into the period of the refund; a fully refunded invoice can be cancelled | which date is "the change" (credit note, refund, set-off); a credit note against an unpaid invoice; the filing route for errors after the due date; a negative reverse-charge total in a period (reported as an error) |
| Q-09 | tax point of an intra-community acquisition = payment date; credit notes an error | invoice date, at the latest the 15th of the following month (Art. 19 Abs 2 Z 1 BMR); credit notes "analog" (BMF note) | earlier of invoice date and the 15th of the month after the acquisition, a missing date flagged; a negative acquisition base reported as 0, its tax in 090, a negative 065 in 067, with a warning | the "analog" treatment (the BMF note has no example); which date is the acquisition |
| Q-04 | input tax at the payment date | at the later of invoice and payment (§ 12 Abs 1 Z 1 lit a, b UStG; UStR Rz 1818, 1819) | input tax at the later of invoice date and payment date; without an invoice date the payment date, flagged; reverse charge unchanged (no payment needed, Rz 1875) | the 2 000 000 EUR and Überrechnung exceptions are not modelled; what counts as the payment day (Q-38, Q-49) |
| Q-31 | vehicle costs: input tax not deductible | deductible for vehicles with 0 g CO2 per km (§ 12 Abs 2 Z 2a UStG) | new category `vehicle_costs_zero_emission` (standard rate, deductible); `vehicle_costs` is for vehicles with CO2 emissions; the non-deductible code names Z 2a as the exception | further conditions and cost limits of Z 2a; the E 1a line |
| Q-36 | cites decree BMF-AV Nr. 2/2026; "not a cash register" | decree superseded (175/2026); invoicing programs that record cash sales must meet § 131b BAO (section 3.1.3.3) | docs cite BMF-AV Nr. 175/2026; REQUIREMENTS_AT 8 and OPEN_QUESTIONS T4 quote 3.1.3.3 (docs only) | whether MARIE falls under 3.1.3.3 |

The research also settles two tensions: Q-06 (reverse-charge input tax
needs no payment, UStR Rz 1875) and Q-32 (the low-value limit is net when
input tax is deductible, EStR Rz 737 and 740). Not researched: Q-44 to Q-46, which
concern the old system's data.

### Second check of 2026-12-01

The questions were read again against the full text of the guidelines
(UStR 2000 idF 10.12.2025, EStR 2000 idF 21.04.2026, as published by Findok)
and, for a sample, the law at RIS. Each question that changed carries a line
"Second check 2026-12-01". Research agents read the text; the main session
re-read UStR Rz 640r, 1389, 1523, 1525, 1528, 1533, 1925 to 1927, 1985, 2386,
2687, 2759, 4186, EStR Rz 737, 740, 1026, 4628 to 4632 and § 16 Abs 1 UStG.
Anything else from an agent says so. Nothing here is an answer of a tax
advisor.

- **Wrong citations, corrected.** The period of a change of the consideration
  is the last sentence of § 16 Abs 1 UStG, not "Z 2" (Q-19, Q-37).
  Non-deductible input tax as part of the cost is EStR Rz 737, not Rz 740
  (Q-31, Q-32). The EU small-business scheme is Art. 6a UStG, not § 6a
  (Q-42). The passage of the UStR that Q-08 relies on describes the law
  until 31.12.2024.
- **Answered by the guidelines, a confirmation is enough.** Q-04 (later of
  invoice and payment), Q-10 (no U 30 line: UStR Rz 2687), Q-12 (ZM), Q-29,
  Q-30 (a) to (c) (input tax on business meals is all or nothing: UStR
  Rz 1925), Q-32, most of Q-52.
- **Narrower.** Q-02 (the UGB, not § 125 BAO), Q-06 (new: prepayment to a
  foreign supplier), Q-11, Q-19 (only: an error found after the due date),
  Q-22 (Rz 2751 against Rz 2759), Q-37 (only: set-off), Q-49, Q-50.
- **Where MARIE does less than the sources say.** Q-31: a zero-emission car
  gives the full deduction up to 40 000 Euro, the deduction with self-supply
  up to 80 000 Euro and none above (UStR Rz 1985); the category knows no
  limit. Q-30: the template has no default tax code for business meals
  although the guidelines give the rule. Q-48: copies of an invoice must be
  marked as duplicates (UStR Rz 1528; Q-57).
- **New questions.** Q-53 to Q-58 in section 16: topics of the first user
  that no question covered.
- **Unchanged.** Q-07, Q-13, Q-15, Q-18, Q-20, Q-23, Q-25, Q-27, Q-28, Q-35,
  and Q-44 to Q-46 (data of the old system).

## 1. What this document is

MARIE is open-source bookkeeping software for Austrian sole proprietors. Its
Austrian country module encodes tax rules (VAT rates, tax codes, lines of the
VAT pre-return U 30 and of the income tax form E 1a, retention periods,
thresholds). Every rule in it was read by the project from the law text, a
BMF form guide or a secondary source, and **none has been reviewed by a tax
advisor yet** (`reviewedByTaxAdvisor: false` on every rule). This document
collects, in one place, every question the project's notes put to a tax
advisor, so that they can be answered once and the module can then be
released.

### The first user

The first user is the project owner, a sole proprietor in Austria:

- photographer; services and usage rights only, no goods;
- standard VAT at 20 %, not Kleinunternehmer; the owner decided that the
  artist rules (13 % rate, artists' flat rate) do not apply to him;
- cash-basis accounting (Einnahmen-Ausgaben-Rechnung), VAT on payments
  received (Istbesteuerung), net method for VAT in the profit calculation;
- buys services from foreign suppliers (reverse charge, UVA lines 057/066);
- invoices businesses in other EU member states (services, no VAT shown),
  Austrian businesses and public bodies;
- cash or card payments on site are rare;
- files the VAT pre-return (UVA) himself and the annual return through his
  tax advisor;
- migrates from the accounting software sevdesk; earlier closed years are
  imported as booked.

### How to read the list

- Questions are grouped by topic. Each has a stable id (`Q-01` ...), so
  answers can refer to them.
- **Priority.** `A`: a wrong answer makes a filing or booking wrong today.
  `B`: affects a feature that exists but is rarely hit, or a default.
  `C`: affects something not built yet.
- **Confidence markers** are those of `docs/REQUIREMENTS_AT.md` section 0:
  **[V]** checked verbatim in the RIS law text by the project's main session;
  **[L]** read by a research agent in the law text or an official PDF;
  **[W]** from an official or chamber web page read through a summarising
  tool; **[S]** secondary source only; **[G]** BMF VAT guidelines (UStR 2000,
  version of 10 December 2025), exact wording but an interpretation aid;
  **[?]** not verified. `[inferred]` means the project's own conclusion that
  no document states.
- "Where from" names the file and section in the repository.
- Where two notes say different things, the question says so
  (**Contradiction** / **Tension**).
- Section 15 lists every rule that is encoded and awaiting review, so that
  they can be confirmed wholesale. Section 14 lists points that are
  settled by testing, not by the advisor.
- No figures of the owner's real account appear anywhere in this document.

## 2. Index

| Section | Topic | Questions |
|---|---|---|
| 3 | Classification and bookkeeping basics | Q-01 to Q-03 |
| 4 | VAT timing and rates | Q-04, Q-05 |
| 5 | Reverse charge and EU transactions | Q-06 to Q-14 |
| 6 | UVA lines, periods, corrections | Q-15 to Q-23 |
| 7 | E 1a categories and lines | Q-24 to Q-29 |
| 8 | Deductibility and fixed assets | Q-30 to Q-32 |
| 9 | Retention, integrity, scanned originals, cash | Q-33 to Q-36 |
| 10 | Booking incoming receipts and bank movements | Q-37 to Q-39, Q-49 to Q-51 |
| 11 | Invoices | Q-40, Q-48, Q-52, Q-75 |
| 12 | Kleinunternehmer | Q-41, Q-42 |
| 13 | Migration from sevdesk and imported years | Q-43 to Q-47 |
| 14 | Points settled by testing, not by the advisor | |
| 15 | Encoded rules awaiting review | |
| 16 | Questions added on 2026-12-01 | Q-53 to Q-58 |
| 17 | Foreign currency | Q-59 to Q-61 |
| 18 | Asset register | Q-62 |
| 19 | Tax account and the VAT treatment of the profit | Q-63 to Q-66 |
| 23 | The year-end (ADR-0051) | Q-78 to Q-82 |

## 3. Classification and bookkeeping basics

### Q-01 Income type of a photographer, and the artist rules

- **Question.** Is a photographer's income to be treated as commercial income
  (§ 23 EStG) or as income from independent work (§ 22 EStG), and does the
  artist classification (§ 22 Z 1 lit a EStG, with the 13 % rate of § 10
  Abs 3 Z 4 UStG and the artists' flat rate) apply to the first user's
  activity?
- **Why it matters.** MARIE's default tax code (20 %), the cash-basis VAT
  default and the chart template rest on this classification.
- **MARIE assumes.** Commercial income (planning assumption); artist rules do
  not apply (owner's decision of 2026-11-25); 20 % standard rate; cash-basis
  VAT (Istbesteuerung). The tax code can be chosen per item because other
  users may be artists.
- **Relies on.** § 10 Abs 3 Z 4 UStG [V]; UStR 2000 Rz 1386, 1387 [G]
  (artist = § 22 Z 1 lit a EStG; only turnover from the artistic activity);
  E 2 2025 note 8 [L] (artists' flat rate; applicability to photographers
  [?]); § 17 Abs 1 and 2 UStG [V] (conditions of cash-basis VAT).
- **Where from.** `docs/OPEN_QUESTIONS.md` section 1 and section 3 (T1);
  `docs/REQUIREMENTS_AT.md` 2.5, 3.1, 12 item 1, 13.
- **Research 2026-11-29.** Confirms. EStR Rz 5417: photographer "idR Gewerbebetrieb, in Ausnahmefällen künstlerische Tätigkeit"; UStR Rz 1386 ties the 13 % rate to § 22 Z 1 lit a EStG. Whether the owner's work is artistic is a case-by-case question (EStR Rz 5237, 5238) [L]. Documents supplied by the owner: VwGH 89/13/0038 and 88/13/0063: a photographer can be an artist when the artistic part outweighs the craft part, judged by the design as in painting or architecture; personal style and skill alone do not suffice; evidence: expert opinions, works, exhibitions. A question of fact for the owner. [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Confirms. New: UStR Rz 1389 allows the reduced
  rate for granting rights under copyright law only for rights in artistic
  works granted by the artist; Rz 640r treats usage rights granted to a
  business as a catalogue service with the place of supply under § 3a Abs 6
  UStG. The UStR have no rule for photographs. The rate for usage rights of a
  non-artist is the new Q-53 [G].
- **Priority.** A

### Q-02 Bookkeeping thresholds for independent professionals

- **Question.** Do the thresholds that oblige a business to keep books
  (700 000 Euro turnover in each of two consecutive years, § 125 BAO;
  § 189 UGB) apply to income from independent professional work under
  § 22 EStG, and if so how is the turnover measured?
- **Why it matters.** MARIE plans to warn when the cash-basis method may no
  longer be used and to point to a double-entry mode.
- **MARIE assumes.** The thresholds apply as read in the law; not built yet.
- **Relies on.** § 125 Abs 1 BAO [V]; § 189 Abs 1 Z 3, Abs 2 UGB [L]; the
  applicability to § 22 EStG income is [?].
- **Where from.** `docs/REQUIREMENTS_AT.md` 2.1, 12 item 12.
- **Research 2026-11-29.** Partly. § 189 Abs 4 UGB and EStR Rz 430g/430h exempt freie Berufe from the 700 000 Euro rule; § 125 BAO reaches only agriculture and forestry and non-profit business activities. "Freie Berufe" in the UGB is not the same as § 22 Z 1 EStG, photographers are not named, and two turnover definitions exist (Rz 430l) [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** The question is put on the wrong rule. § 125
  Abs 1 BAO names only agriculture and forestry and the wirtschaftlicher
  Geschäftsbetrieb; with commercial income (MARIE's own assumption, Q-01) the
  rule is § 189 UGB, and the exemption of freie Berufe (EStR Rz 430g, 430h)
  would not apply. Ask first whether the first user is a Freiberufler in the
  sense of the UGB, then which turnover counts (Rz 430l) [G]; § 189 UGB itself
  was not re-read.
- **Priority.** C

### Q-03 Goods-received book

- **Question.** Does the first user (services and usage rights only, no
  goods) need a goods-received book (Wareneingangsbuch, §§ 127, 128 BAO)?
- **Why it matters.** Decides whether MARIE needs a goods-received-book
  function for this profile.
- **MARIE assumes.** No goods-received book; no such function exists.
- **Relies on.** §§ 127, 128 BAO [L]; whether it applies depends on the
  classification (Q-01) [?].
- **Where from.** `docs/REQUIREMENTS_AT.md` 2.7, 12 item 1, 0a ("Goods: none").
- **Research 2026-11-29.** Confirms for a profile without goods: § 127 BAO covers commercial businesses only, § 128 only goods bought for resale or processing. Open edge: prints or albums handed to customers [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Confirms; depends on Q-01 (§ 127 BAO:
  "Gewerbliche Unternehmer"). The edge case of prints and albums stays.
- **Priority.** C

## 4. VAT timing and rates

### Q-04 Cash-basis VAT: when tax and input tax fall due for ordinary sales and purchases

- **Question.** For a taxpayer who computes VAT on payments received
  (§ 17 UStG), is it correct that output tax belongs to the period in which
  the payment is received (§ 19 Abs 2 Z 1 lit b UStG) and that input tax on
  ordinary purchases may be deducted only in the period in which the
  purchase was paid (§ 12 UStG)? Is a purchase paid before or long after the
  invoice placed on the payment date in every case?
- **Why it matters.** Every domestic booking is placed in a UVA period by
  this date; a wrong rule moves tax between periods.
- **MARIE assumes.** Since 2026-11-29: the tax point of sales is the payment
  date; input tax on ordinary invoices falls on the later of invoice date and
  payment date (without an invoice date the payment date, flagged). The UVA
  places every line by tax point date. Before: the payment date on both
  sides.
- **Relies on.** § 17 Abs 1 and 2 UStG [V]; § 12 UStG [V] ("zusätzliche
  Voraussetzung, dass die Zahlung geleistet worden ist"); § 19 Abs 2 Z 1
  lit b UStG [V].
- **Where from.** `docs/REQUIREMENTS_AT.md` 3.3; `docs/spikes/0012-cash-basis-posting-notes.md`
  sections 3 and 7; `docs/spikes/0014-uva-report-notes.md` Q1 (first half).
- **Research 2026-11-29.** Partly. Output tax at the payment month is confirmed. Input tax needs the invoice **and** the payment (§ 12 Abs 1 Z 1 lit a, checked at RIS; UStR Rz 1818, 1819): it belongs to the later of the two, not to the payment date alone. Exceptions: previous-year turnover over 2 000 000 Euro, utilities, Überrechnung under § 215 Abs 4 BAO (Rz 1819a); instalments give a pro-rata deduction [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Confirms the rule "later of invoice and
  payment": UStR Rz 1818 ("in dem beide Voraussetzungen erfüllt sind"), Rz
  1819 (payment as a further condition for supplies after 31.12.2012;
  instalments pro rata, with an example), Rz 1819a (Überrechnung). The part
  "in every case" is answered by the guidelines; what stays for the advisor is
  whether he sees a trap, and the exceptions MARIE does not model [G].
- **Priority.** A

### Q-05 Which date decides the rate, at a change of rates

- **Question.** For a cash-basis taxpayer, does the rate follow the date of
  the supply (§ 28 Abs 69 UStG: "Umsätze ..., die nach dem 30. Juni 2026
  ausgeführt werden") while the payment date only decides the period? In
  particular: (a) a purchase paid before 2026-07-01 for a supply on or after
  it: is the input tax deducted in the payment period at the old rate with a
  later correction, or at the new rate directly (UStR Rz 1476)? (b) which
  date counts for service periods that span the change and for continuing
  supplies? (c) is a one-month look-back a reasonable trigger for a warning
  when the supply date is missing?
- **Why it matters.** MARIE selects the tax codes by the supply date; the
  4,9 % code starts on 2026-07-01. The first user's 20 % does not change, so
  this is rarely hit.
- **MARIE assumes.** The supply date selects the tax codes (payment date,
  flagged as assumed, if no supply date is given); the payment date selects
  the tax profile and the period. A warning appears when the supply date is
  missing and a code that changed within one month before the payment date is
  used.
- **Relies on.** § 28 Abs 69 UStG [V]; § 19 Abs 2 Z 1 lit b UStG [V]; BMF
  page on the VAT cut for food, question 2, and USP page [L] (about advance
  payments of goods; UStR Rz 1476 itself was not opened).
- **Where from.** `docs/spikes/0012-cash-basis-posting-notes.md` section 6
  Q1 and section 7 (findings, "What stays open", questions 1 to 4);
  `docs/spikes/0014-uva-report-notes.md` Q6. (Open point 1 of spike 0012 is
  superseded by its own section 7.)
- **Research 2026-11-29.** Confirms the main line: the rate follows the supply date (§ 28 Abs 69 UStG; UStR Rz 1476 for advance payments). (a) the buyer's side, (b) periods spanning the change and (c) the warning have no source [L]/[?]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** UStR Rz 1476 is now read: it covers the
  supplier's advance payments only (taxed at the rate at receipt, corrected in
  the first period after the change, or the future rate shown from the start).
  Nothing on the buyer's side (a), on periods spanning the change (b) or on
  the warning (c); these stay open [G].
- **Priority.** B

## 5. Reverse charge and EU transactions

### Q-06 Reverse charge on purchased foreign services: tax point and deduction

- **Question.** For services bought from a supplier without a seat or
  establishment in Austria (§ 19 Abs 1 zweiter Satz UStG): (a) does the tax
  owed arise at the end of the month in which the service was performed,
  independent of invoice date and payment, also for a taxpayer who is on the
  cash basis for his own sales? (b) may the same tax be deducted as input tax
  (§ 12 Abs 1 Z 3 UStG) in the same period without the service having been
  paid, so that lines 057 and 066 fall into the same period? (c) is the
  treatment the same for EU and for third-country suppliers?
- **Why it matters.** The first user buys foreign services regularly; the
  UVA lines 057 and 066 of every period depend on this.
- **MARIE assumes.** Tax point = last day of the month of the supply (payment
  date, flagged as assumed, if no supply date is known); tax computed as
  base x rate (20 %), shown in line 057 and deducted in line 066 in the same
  period regardless of payment; one tax code for EU and third-country
  suppliers; the base appears in no line.
- **Relies on.** § 19 Abs 1 zweiter Satz UStG [W]/[V] (wording of the
  recipient's liability read at RIS by the main session); U 1a 2025 notes 19
  and 30 [L]; § 12 Abs 1 Z 3 UStG [W].
- **Contradiction / tension.** `docs/REQUIREMENTS_AT.md` 3.3 states in
  general that, for cash-basis businesses, input-tax deduction "additionally
  requires that the payment has been made" ([V], § 12 UStG).
  `docs/spikes/0011-at-chart-tax-codes-notes.md` F5 limits that condition to
  ordinary invoices (§ 12 Abs 1 Z 1 lit a) and says reverse-charge deduction
  falls under Z 3; the module deducts at the end-of-month tax point without a
  payment. The notes do not resolve this; spike 0011 U6 marks it as read
  only from a paraphrase.
- **Where from.** `docs/spikes/0011-at-chart-tax-codes-notes.md` F4 to F6, U6;
  `docs/spikes/0012-cash-basis-posting-notes.md` section 6 Q4;
  `docs/spikes/0014-uva-report-notes.md` Q1 (second half);
  `docs/REQUIREMENTS_AT.md` 3.3, 3.4.
- **Research 2026-11-29.** Confirms (a) to (c): tax at the end of the month of the supply (§ 19 Abs 2 Z 1 lit b; U 1a note 19); deduction in the same period "unabhängig vom Zeitpunkt der Bezahlung" (UStR Rz 1875; no proper invoice needed, Rz 1876); same for EU and third countries. This resolves the tension with section 3.3: the payment condition is in Z 1 lit a only. Open: payment before the month of the supply [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Confirms (UStR Rz 1875, 1876). Citation: the
  tax point rests on § 19 Abs 2 Z 1 lit a UStG (the shift to the invoice date
  is excluded for § 19 Abs 1 zweiter Satz) together with lit b; the question
  names lit b alone. New sub-question (d): the sentence of lit a on
  consideration received before the supply has no exception for § 19 Abs 1
  zweiter Satz, so a foreign supplier paid before the month of the supply may
  move the tax to the month of payment; UStR Rz 2602h and 2602j speak of
  construction services only [G]/[?].
- **Priority.** A

### Q-07 Reverse-charge purchases in the profit calculation (net and gross method)

- **Question.** Under the net method, confirm that the tax owed (line 057)
  and the tax deducted (line 066) never touch income or expenses and that the
  expense entered in E 1a is the net amount paid to the supplier. Under the
  gross method, is the tax shown in income and expenses correctly derived
  from the net/tax/gross split when the supplier was paid net and the tax is
  owed and deducted internally?
- **Why it matters.** The E 1a figure for every reverse-charge purchase
  depends on it; the first user uses the net method.
- **MARIE assumes.** VAT is always posted on VAT accounts; the net view
  uses the net amount of the category line; the gross view uses net plus
  tax of the category line's tax snapshot. Tax owed as the recipient is in
  neither figure (gross: only its payment to the tax office is).
- **Relies on.** E 2 2025 note 18.3, 18.4 [L]; BMF form aid E 1a-K-EN 2025,
  footnote 2 [L]; § 4 Abs 3 EStG [L].
- **Where from.** `docs/spikes/0011-at-chart-tax-codes-notes.md` U5;
  `docs/spikes/0012-cash-basis-posting-notes.md` section 2 item 9 and
  section 6 Q6; `docs/REQUIREMENTS_AT.md` 2.3.
- **Research 2026-11-29.** Partly. Net method consistent with § 4 Abs 3 EStG, E 2 note 18.4 and EStR Rz 744 ff. No source covers the gross method for reverse charge [L]/[?]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Priority.** A

### Q-08 Reverse-charge tax owed by a Kleinunternehmer

- **Question.** For a Kleinunternehmer who owes reverse-charge tax: is it
  correct to treat the tax as part of the cost (no deduction), and is the tax
  point the end of the month of the supply as for other taxpayers?
- **Why it matters.** Decides the postings and the internal UVA of a
  Kleinunternehmer profile; the first user is not one, but MARIE supports the
  profile and tests it with constructed data.
- **MARIE assumes.** The tax is owed and not deducted; the small-business
  chart keeps a VAT liability account and has no input-tax account. When it
  becomes an expense (the owner, 2026-12-30, ADR-0070): net method, with the
  payment of the purchase, in place of the payment to the tax office; gross
  method, with the payment to the tax office (9230). Is the first acceptable
  when the two fall into different years?
- **Relies on.** UStR 2000 section 6.1.27 (before 6.1.27.2.2) [G]; taken from
  the main session, not re-read by the research agent.
- **Where from.** `docs/spikes/0012-cash-basis-posting-notes.md` section 6
  Q3; `docs/spikes/0011-at-chart-tax-codes-notes.md` section 2 item 4 and
  section 7; `docs/REQUIREMENTS_AT.md` 3.2, 13.
- **Research 2026-11-29.** Confirms "owed, not deducted" (§ 12 Abs 3, Art. 12 BMR; WKO [S]). That the tax becomes part of the cost is not stated anywhere. Side finding: E 2 2025 still says 35 000 Euro for Kleinunternehmer, § 6 Abs 1 Z 27 says 55 000 [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Citation: the passage of UStR section 6.1.27
  the question relies on (Rz 1002) stands under "Bis 31.12.2024". For the
  current law a research agent names the overview in Rz 2807 (a
  Kleinunternehmer pays and files when a tax liability passes to him); not
  re-read by the main session. That the tax becomes part of the cost still has
  no source [G]/[?].
- **Priority.** B

### Q-09 Tax point and lines of intra-community acquisitions

- **Question.** What is the tax point of an intra-community acquisition for a
  taxpayer on the cash basis (payment date, the 15th of the month after the
  supply, invoice date?), and how are credit notes on acquisitions (negative
  bases in lines 070/072) to be reported?
- **Why it matters.** The code exists and feeds lines 070, 072 and 065, but
  its tax point is only an assumption. The first user buys services, not
  goods, so it is rarely hit.
- **Also to confirm (2026-12-23, ADR-0070).** That cash-basis VAT
  (Istbesteuerung) does not move this tax point to the payment is MARIE's
  reading of Art. 19 Abs 2 Z 1 BMR; no passage of the UStR says so. MARIE now
  books the tax of an unpaid acquisition in the period of the tax point. What
  is the tax point when the invoice comes before the delivery?
- **MARIE assumes.** Since 2026-11-29: the earlier of the invoice date and the
  15th of the month after the acquisition (Art. 19 Abs 2 Z 1 BMR), a missing
  date flagged; a credit note on an acquisition takes its own date and is
  reported "analog" (negative base as 0, tax in 090, negative 065 in 067,
  with a warning). Before: payment date, flagged; credit notes an error.
- **Relies on.** Art. 1 Abs 1 and 2, Art. 12 Abs 1 BMR [W]; U 1a 2025 notes
  21 to 23 and 29 [L]; the tax point is not covered by any source read.
- **Where from.** `docs/spikes/0012-cash-basis-posting-notes.md` section 5
  point 3 and section 6 Q2; `docs/spikes/0014-uva-report-notes.md` Q5 and
  "Limits".
- **Research 2026-11-29.** **Contradicts.** The tax on an acquisition arises "mit Ausstellung der Rechnung, spätestens jedoch am 15. Tag des dem Erwerb folgenden Kalendermonates" (Art. 19 Abs 2 Z 1 BMR, RIS 10004929), not at payment. Credit notes on acquisitions are reported "analog" to domestic ones (BMF note "Entgeltsänderungen in der Umsatzsteuervoranmeldung"), so refusing them is not required [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Art. 19 Abs 2 Z 1 BMR confirmed again at RIS.
  The UStR say nothing on credit notes for acquisitions; the "analog"
  treatment stays the question [L]/[?].
- **Priority.** B

### Q-10 Services invoiced to EU business customers: UVA lines and invoice contents

- **Question.** For a service to a business in another member state (place of
  supply at the recipient's seat, § 3a Abs 6 UStG): confirm that the supply
  appears in neither line 000 nor line 021 of the U 30 and in no other line,
  and that an invoice with the recipient's VAT ID and a reference to the
  recipient's liability (§ 11 Abs 1a UStG), without VAT, is complete. Is the
  invoice due by the 15th of the following month?
- **Why it matters.** The first user invoices EU business customers; if the
  supply belonged in a line, every UVA would omit it.
- **MARIE assumes.** Tax code `AT:vat.out_of_scope.eu_b2b_service`: rate 0,
  no U 30 line; the invoice carries the recipient's VAT ID and a note that
  the recipient owes the tax (note text not written yet).
- **Relies on.** U 1a 2025 note 3 [L]; § 3a Abs 6 UStG [W]; § 11 Abs 1a UStG
  [L]/[W].
- **Where from.** `docs/OPEN_QUESTIONS.md` section 3 (T6, "lines for EU
  services"); `docs/spikes/0011-at-chart-tax-codes-notes.md` F7, F8 and
  section 6; `docs/REQUIREMENTS_AT.md` 3.5, 6.1.
- **Research 2026-11-29.** Confirms: no U 30 line (U 1a note 3); invoice with the recipient's VAT ID and a reference to the recipient's liability, without VAT (§ 11 Abs 1a). The 15th-day deadline is in § 11 Abs 1 Z 2, not in Abs 1a. The wording of the note is not prescribed [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** The sub-point "no line" is answered by the
  guidelines: UStR Rz 2687 says such services are "weder in die
  Umsatzsteuervoranmeldung (U 30) noch in die Umsatzsteuerjahreserklärung (U
  1) aufzunehmen, sondern nur in der ZM" (also Rz 4166). Rz 1501a confirms the
  15th-day deadline for a recipient in another member state. What stays: the
  wording of the note [G].
- **Priority.** A

### Q-11 Customers outside the EU

- **Question.** For a service to a business outside the EU: is the place of
  supply also the recipient's seat (§ 3a Abs 6 has no EU restriction), is
  the supply also absent from every U 30 line, and what must the invoice
  say (§ 11 Abs 1a UStG applies to recipients in "other member states")?
- **Why it matters.** MARIE has no code for third-country customers yet.
- **MARIE assumes.** Nothing; no code was added.
- **Relies on.** § 3a Abs 6 UStG [W]; § 11 Abs 1a UStG for non-EU recipients
  not checked [?].
- **Where from.** `docs/spikes/0011-at-chart-tax-codes-notes.md` section 7
  ("Third-country customers").
- **Research 2026-11-29.** Partly. § 3a Abs 6 has no EU restriction; no U 30 line and no ZM. The duties of § 11 Abs 1a name other member states only, so the invoice note for non-EU customers stays open [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Partly answered. UStR Rz 1501a: for a service
  to a business in a third country the invoice duty of § 11 UStG applies, the
  15th-day deadline does not. § 11 Abs 1a speaks of the rest of the Community
  only, so the note on the recipient's liability is not required by its
  wording. No text on U 30 lines for third-country services. The question can
  be put as a confirmation: no line, no ZM, no 15th-day deadline, ordinary
  invoice contents; is a note advisable? [G]
- **Priority.** C

### Q-12 Recapitulative statement (Zusammenfassende Meldung): scope, periods, deadlines

- **Question.** Which supplies go into the Zusammenfassende Meldung (are
  services under § 3a Abs 6 UStG included), what is the legal basis (Art. 21
  BMR), which reporting period (month or quarter, by which criteria) and which
  deadline apply?
- **Why it matters.** MARIE will show the figures as a list for manual entry;
  the file and its submission follow later. The first user must file the
  statement today, outside MARIE.
- **MARIE assumes.** The later report selects all lines with the code
  `AT:vat.out_of_scope.eu_b2b_service`; periods and deadlines are not encoded.
- **Relies on.** USP page "Zusammenfassende Meldung (ZM)" [W] (read in
  summary); secondary sources (month of performance, filing by the end of
  the following month, monthly or quarterly) [S]; RIS § 21 UStG contains no
  ZM rule.
- **Where from.** `docs/OPEN_QUESTIONS.md` section 3 (T6, T7);
  `docs/REQUIREMENTS_AT.md` 3.5, 12 item 10;
  `docs/spikes/0011-at-chart-tax-codes-notes.md` section 7 ("Recapitulative
  statement").
- **Research 2026-11-29.** Confirms and fills in: Art. 21 Abs 3 BMR (not § 21 UStG) covers services with recipient liability under Art. 196 of the Directive; the period follows the UVA period (month or quarter), deadline end of the following month; UStR Rz 4193 [L]/[W]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Confirms from the full text: UStR Rz 4186
  (deadline end of the following month; period follows the UVA period; periods
  may not be combined), Rz 4193 (period of performance), Rz 4154 (scope), Rz
  4155 (no empty statement unless asked for). Art. 21 BMR was found at RIS
  (Gesetzesnummer 10004929, Artikel 21). The question needs a confirmation
  only [G]/[L].
- **Priority.** C

### Q-13 EN 16931 VAT category for outgoing invoices

- **Question.** Which EN 16931 VAT category code does an Austrian invoice
  use for (a) a sale at a rate (S is the obvious one), (b) a
  small-business invoice (E or O), (c) a service to an EU business customer
  where the recipient owes the tax (AE, K or O)?
- **Why it matters.** The invoice writer (hybrid PDF with embedded XML)
  exists; MARIE sets no category on any tax code until this is settled, and a
  wrong category fails validation or misstates the invoice.
- **MARIE assumes.** Nothing in the tax codes. The invoice sample of spike
  0001 for a service to an EU business uses category AE.
- **Relies on.** Peppol BIS Billing 3.0 pages on the meaning of the letters
  [W] (O lines carry no VAT identifiers; AE and K require the buyer's VAT ID);
  the Austrian assignment was not found.
- **Tension.** `docs/spikes/0001-hybrid-invoice.md` validates a reverse-charge
  sample with category AE; `docs/spikes/0011-at-chart-tax-codes-notes.md`
  section 7 says the category for this case is not verified at a primary
  source (AE, K or O).
- **Where from.** `docs/spikes/0011-at-chart-tax-codes-notes.md` section 2
  item 9 and section 7; `docs/spikes/0001-hybrid-invoice.md`.
- **Research 2026-11-29.** Partly. Peppol: AE with VATEX-EU-AE for reverse charge; K requires delivery data and is meant for intra-community supplies of goods; O forbids the buyer's VAT ID. This supports AE for the EU service, but no Austrian source assigns the code [W]. Documents supplied by the owner: The e-Rechnung.gv.at page on ebInterface has no VAT category mapping; unchanged. [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Priority.** B

### Q-14 Goods supplies abroad and import VAT

- **Question.** What are the conditions (§ 7 UStG; Art. 6 and 7 BMR; proof,
  buyer's VAT ID) for tax-free exports (line 011) and intra-community
  supplies (line 017), and for deducting import VAT (lines 061, 083)?
- **Why it matters.** The lines exist in MARIE's line table but no tax code
  feeds them. The first user supplies no goods.
- **MARIE assumes.** Nothing; not encoded.
- **Relies on.** U 1a 2025 notes 4, 7 [L] for the lines; the conditions were
  not read.
- **Where from.** `docs/spikes/0011-at-chart-tax-codes-notes.md` section 6
  ("Exports and intra-community supplies", "Import VAT").
- **Research 2026-11-29.** Conditions exist as listed (§ 7 UStG, Art. 7 BMR, § 12 Abs 1 Z 2); § 7 and § 12 Abs 1 Z 2 read only in summary. Priority C stands [L]/[W]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Art. 7 Abs 1 BMR (RIS, read by a research
  agent) also makes the filed ZM a condition of the exemption; the list in the
  question lacks it [L].
- **Priority.** C

## 6. UVA lines, periods, corrections

### Q-15 Mapping of tax codes to the lines of form U 30

- **Question.** Please confirm the complete mapping of MARIE's tax codes to
  the lines of the U 30 shown in sections 15.2 and 15.5 (domestic sales: base in 000 and
  in the rate line, input tax in 060; reverse charge: tax in 057, deduction in
  066, no base line; acquisitions: 070, 072, 065; small business: 000 and
  016; service to an EU business: no line), and that no other line is needed
  for the first user's cases.
- **Why it matters.** Every UVA the module computes and every XML file it
  writes rests on this mapping.
- **MARIE assumes.** The mapping of section 15. The tax per rate line and the
  amount payable are computed by FinanzOnline, so only bases and a few tax
  amounts are transmitted.
- **Relies on.** U 30-PDF-2026 (version 13.03.2026) items and the BMF XSD
  "ab 07/2026" [L]; U 1a 2025 notes [L]; WKO UVA page for lines 022 and 029
  [S].
- **Where from.** `docs/OPEN_QUESTIONS.md` section 3 (T6);
  `docs/REQUIREMENTS_AT.md` 4.3, 12 item 6 (the gap in the label table is
  closed by spike 0004, which `REQUIREMENTS_AT.md` 12 item 6 does not yet
  reflect); `docs/spikes/0004-finanzonline-uva-notes.md` section 1;
  `docs/spikes/0011-at-chart-tax-codes-notes.md` F11, section 6.
- **Research 2026-11-29.** Confirms the mapping (U 30 2026 form, U 1a notes 29, 30). That the EU business service has no line follows from § 1 Abs 1 Z 1 (not taxable in Austria); no sentence states it [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Priority.** A

### Q-16 Which lines carry tax and which carry bases; rounding

- **Question.** (a) Confirm that lines 056, 057, 048, 044, 032 and 065 take
  the tax amount, and the rate lines 022, 124, 029, 006, 037, 052, 007 and
  the acquisition lines take the base, with the tax computed by
  FinanzOnline. (b) How is the tax rounded: per document line, per invoice or
  per period? MARIE rounds base x rate per line half away from zero.
- **Why it matters.** The amounts in the uploaded XML file (057 and 066 in
  particular) are computed this way for every reverse-charge purchase.
- **MARIE assumes.** The above; both points are the project's inference.
- **Relies on.** `[inferred]`: U 30a 2026 ("unter der Kennzahl 057 ist auch
  die ... übergegangene Steuerschuld einzutragen") and U 1a 2025 note 29
  ("Summe der Erwerbsteuerbeträge") [L]; the BMF validation rule sums only
  bases. No document states the rounding rule.
- **Where from.** `docs/spikes/0004-finanzonline-uva-notes.md` "Inferred" and
  section 1; `packages/country-at/src/uva/lines.ts` (type `tax` is inferred).
- **Research 2026-11-29.** Partly. Tax versus base lines confirmed by the XSD, the form layout and a BMF example. No rounding rule was found [L]/[?]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Rounding: the only text found is UStR Rz 1516,
  on invoices (no special rules in tax law; the tax must be computed exactly);
  read by a research agent. Nothing on the UVA [G]/[?].
- **Priority.** A

### Q-17 Amount payable (line 095) and the correction lines

- **Question.** How is line 095 computed (formula, rounding)? What is the sign
  of line 062 ("davon nicht abzugsfähig") in it, and do the correction lines
  063, 067 and 090 add to or reduce the payable amount?
- **Why it matters.** MARIE shows an estimate of the payable amount; it is
  never written to the file and the estimate refuses when a correction line is
  used.
- **MARIE assumes.** Payable = tax of the rate and acquisition lines plus the
  tax lines, minus (060 + 061 + 083 + 065 + 066 + 082 + 087 + 089 + 064 -
  062), rounded half away from zero per line; sign of 062 as stated.
- **Relies on.** `[inferred]`; no BMF document read defines the formula or the
  sign.
- **Where from.** `docs/OPEN_QUESTIONS.md` section 3 (T6);
  `docs/spikes/0004-finanzonline-uva-notes.md` section 5, "Open";
  `docs/spikes/0014-uva-report-notes.md` "What the estimate is", Q4 and open
  points.
- **Research 2026-11-29.** Partly. The formula follows § 20 Abs 1, 2 and § 21 Abs 1 UStG; 062 reduces the deductible input tax (U 1a note 32). The sign of 063 and 067 is only inferable from one BMF example; rounding open [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Citation: the deduction of input tax is in § 20
  Abs 2 Z 1 UStG, not in Abs 1 (research agent, RIS). Signs and rounding stay
  open [L].
- **Priority.** B

### Q-18 Negative base on a rate line

- **Question.** When a credit note makes the base on a rate line negative,
  is it correct to report zero in that line, remove the base from line 000
  and enter the tax as a correction in line 090 (and, for a negative input
  tax, to report zero in 060 and the amount in 067)? Or does line 000 keep
  the negative base?
- **Why it matters.** Affects the UVA of any period in which credit notes
  exceed sales (or input tax is negative).
- **MARIE assumes.** The first reading (it also satisfies the BMF check
  formula); the sign of the tax in 090 is kept as computed; negative exempt
  or acquisition bases are refused.
- **Relies on.** U 30a 2026 section 3, "Kennzahlen 000, 067 und 090" [L]; U 1a
  2025 notes 34, 35 [L]; that the "negative amount" is the tax on the
  negative base is `[inferred]`.
- **Where from.** `docs/spikes/0004-finanzonline-uva-notes.md` section 6;
  `docs/spikes/0014-uva-report-notes.md` Q2; `docs/REQUIREMENTS_AT.md` 4.3.
- **Research 2026-11-29.** Confirms (U 30a 2026 section 3; BMF note "Entgeltsänderungen"). Detail: line 000 is reduced only up to the existing bases [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Priority.** B

### Q-19 Correcting a filed UVA; credit notes and reversals of earlier periods

- **Question.** Is the correct route for a mistake or credit note affecting
  an already filed period always a corrected UVA for that period, so that a
  later reversal belongs to the filed period? Or may the correction be booked
  in the current period in some cases (small amounts, errors found later,
  Vorsteuerberichtigung under § 12 / § 16 UStG)? If current-period booking is
  allowed, which tax point does the correcting entry get?
- **Why it matters.** MARIE locks a filed period: a booking or reversal that
  would change it is refused until the user starts a correction. If the rule
  is "current period" in some cases, a separate command and tax-point rule
  are needed.
- **MARIE assumes.** Since 2026-11-29 ([ADR-0021](adr/0021-tax-period-of-corrections.md)):
  a change of the consideration (credit note, refund, booked with negative
  lines or `invoice.record_refund`) goes into the period of the change; an
  error is corrected by `journal.reverse`, which keeps the original tax point,
  so a filed period needs a correction of the return. Before: original period
  for everything.
- **Relies on.** UStR Rz 1533 [G] (how an invoice is corrected, not how the
  UVA is); § 12 Abs 10, 11 and § 16 UStG as named on the form (lines 063,
  067) [L]; no source on the UVA correction route.
- **Note.** Spike 0014 listed "a reversal or new booking with a past tax
  point changes a filed period silently" as a limit; spike 0015 closed that
  with the lock. The question is unchanged.
- **Where from.** `docs/spikes/0014-uva-report-notes.md` Q3 and "Limits";
  `docs/spikes/0015-filings-notes.md` Q1.
- **Research 2026-11-29.** **Contradicts.** Credit notes and other changes of the consideration are corrected "für den Veranlagungszeitraum ..., in dem die Änderung des Entgeltes eingetreten ist" (§ 16 Abs 1 last sentence UStG, checked at RIS), in the UVA of the period of the change; an omitted correction cannot be made up later (UStR Rz 2386); U 30a and the BMF note say the same "ohne Unterscheidung zwischen laufendem oder vorangegangenem Voranmeldungszeitraum". Only real errors are corrected in the original period. Open: the route for errors found after the due date [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Citation corrected: the period rule is the
  closing sentence of § 16 Abs 1 UStG ("Die Berichtigungen sind für den
  Veranlagungszeitraum vorzunehmen, in dem die Änderung des Entgeltes
  eingetreten ist", re-read at RIS on 2026-12-01); Z 1 and Z 2 name the
  supplier and the recipient. UStR Rz 2386 confirmed in the full text; Rz 2382
  lists what a change is (non-payment alone is none). New for errors: under §
  21 Abs 1 UStG a corrected UVA counts as a UVA only when filed by the due
  date; after that § 21 Abs 3 lets the tax office assess. The UStR do not say
  how the taxpayer corrects after the due date; the question narrows to that
  [L]/[G].
- **Priority.** A

### Q-20 What identifies a submitted UVA; how a correction is marked

- **Question.** What identifies a UVA towards the authority besides the
  period (transmission confirmation, reference), and what does a later
  correction have to refer to? How is a corrected return marked in the
  FinanzOnline upload (the XML structure shows no field for it)?
- **Why it matters.** MARIE stores a user-entered submission date and a free
  reference; a correction flow cannot be completed without this.
- **MARIE assumes.** The date the user says; a free-text reference; no
  correction flag in the XML.
- **Relies on.** Nothing; the BMF documents read only say "ARE nicht möglich
  bei einer Berichtigung".
- **Where from.** `docs/spikes/0015-filings-notes.md` Q2;
  `docs/spikes/0004-finanzonline-uva-notes.md` sections 2 and "Open";
  `docs/REQUIREMENTS_AT.md` 4.4.
- **Research 2026-11-29.** Partly. No correction flag exists in the XML (confirmed); `REPO` means invoice copies by post. How a corrected UVA is marked in the upload is not documented [L]/[?]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Priority.** B

### Q-21 Change of filing frequency during the year

- **Question.** When a taxpayer moves from quarterly to monthly filing (or the
  reverse), can a submitted month and a prepared quarter legitimately overlap?
  Which periods are filed after the change?
- **Why it matters.** MARIE refuses to submit a period that overlaps a
  submitted one and only warns when the period kind differs from the profile.
- **MARIE assumes.** No overlap is allowed.
- **Relies on.** § 21 Abs 2 UStG [V] (quarter if the previous year's turnover
  did not exceed 100 000 Euro, otherwise month, monthly filing may be chosen).
- **Where from.** `docs/spikes/0015-filings-notes.md` Q3;
  `docs/REQUIREMENTS_AT.md` 4.1.
- **Research 2026-11-29.** Confirms: the period kind is fixed per year; the monthly option applies "für den ganzen Veranlagungszeitraum" (§ 21 Abs 2 UStG; UStR Rz 2776). Late use of the option is open [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** UStR Rz 2776: a taxpayer who need not file can
  use the monthly option by paying on time for the first month. Otherwise as
  before [G].
- **Priority.** B

### Q-22 Return with all lines at zero (Nullmeldung)

- **Question.** Is a return for a period with all lines at zero something the
  user files and marks as submitted like any other? When is it required (for
  example for the first user with only outgoing EU services in a period)?
- **Why it matters.** MARIE writes line 000 at zero and treats such a return
  like any other filing.
- **MARIE assumes.** It is a filing like any other.
- **Relies on.** § 21 Abs 1 UStG [V]; BGBl. II 206/1998 § 1 [L] (non-filing
  rule below 55 000 Euro previous-year turnover when payment is made on time).
- **Where from.** `docs/spikes/0015-filings-notes.md` Q4; `docs/REQUIREMENTS_AT.md` 4.2.
- **Research 2026-11-29.** Partly. Line 000 at zero is accepted. UStR Rz 2759 and U 30a: no UVA is required when nothing is payable or refundable (the 55 000 Euro rule of BGBl. II 206/1998). Whether a zero return is mandatory above that limit is open [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Narrower. UStR Rz 2751: above the limit the
  duty to file exists. Rz 2759: "Keine Verpflichtung zur Erstellung einer UVA
  besteht, wenn sich ... weder eine Vorauszahlung noch ein Überschuss ergibt."
  Rz 2759 speaks of preparing, Rz 2751 of filing; § 21 Abs 1 UStG has the
  exception in the sentence on the internal statement. Ask: does Rz 2759 free
  the first user from filing for a period with outgoing EU services only? [G]
- **Priority.** B

### Q-23 Which entries belong to a filed period's lock

- **Question.** Do entries without tax fields ever belong to the VAT period
  lock (for example a reversal of a purely private transfer)?
- **Why it matters.** Decides what MARIE refuses to post after a filing.
- **MARIE assumes.** They do not; only lines with a tax code are locked.
- **Relies on.** Nothing.
- **Where from.** `docs/spikes/0015-filings-notes.md` Q5.
- **Research 2026-11-29.** No source; a design question of MARIE [?]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Priority.** C

## 7. E 1a categories and lines

### Q-24 Revenue from EU and non-EU customers in E 1a line 9040

- **Question.** Is revenue from EU customers (reverse-charge invoices) and
  from non-EU customers entered in line 9040 like domestic revenue, although
  note 18.2 of the guide speaks of "im Inland erzielte" revenue?
- **Why it matters.** The chart template maps all service revenue to 9040
  (and 9050 for § 109a EStG); the guide has no separate foreign-revenue line.
- **MARIE assumes.** Line 9040.
- **Relies on.** E 2 2025 notes 18, 18.2 [L].
- **Where from.** `docs/spikes/0011-at-chart-tax-codes-notes.md` U1 and
  section 7 ("Whether line 9040 covers revenue from foreign (EU) customers").
- **Research 2026-11-29.** Open. E 2 note 18.2 says "im Inland erzielte" revenue; note 23.3 makes 9090 the residual line. No source confirms 9040 for foreign customers [L]. Documents supplied by the owner: The forms E 1a and E 1a-K 2025 do not limit 9040 to domestic revenue ("Waren-/Leistungserlöse ... EKR 40-44"), and 9090 is for other revenue such as financial income; the form text points to 9040. "Im Inland erzielte" appears only in E 2. [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Weak support only: EStR Rz 4139f (flat-rate
  profit) counts foreign turnover as business income (research agent). Nothing
  on the line [G].
- **Priority.** B

### Q-25 Software subscriptions and licence fees: line 9230 or 9190; wording of 9190 and 9210

- **Question.** Do software and cloud subscriptions (SaaS, cloud storage,
  Adobe-type subscriptions) belong to the balance line 9230 or to line 9190
  (commissions, licence fees)? What exactly is covered by line 9190 and by
  line 9210 (book value of disposed assets)?
- **Why it matters.** The template puts software in 9230 and licence fees in
  9190; the texts of 9190 and 9210 were not read in full.
- **MARIE assumes.** Software and online services: 9230; licence fees and
  commissions: 9190.
- **Relies on.** E 2 2025 notes 38, 53 [L]; the full text of 9190 and 9210 is
  [?].
- **Where from.** `docs/spikes/0011-at-chart-tax-codes-notes.md` U3 and
  section 7; `docs/REQUIREMENTS_AT.md` 5.2, 12 item 11.
- **Research 2026-11-29.** Partly. Wording of notes 38 (9190) and 40 (9210) now read and consistent with the template. Software is not mentioned anywhere, so 9230 stays an unconfirmed default [L]. Documents supplied by the owner: Form E 1a 2025: 9190 "Provisionen an Dritte, Lizenzgebühren", 9210 "Buchwert abgegangener Anlagen"; software still not named. E 1a-K has no 9170, 9190, 9200 or 9210. [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Priority.** B

### Q-26 Equipment rental (studio, lighting)

- **Question.** Is the rental of photographic equipment, a studio or
  lighting E 1a line 9180 (rent and leasing)?
- **Why it matters.** The category `rent_leasing` maps to 9180 by default.
- **MARIE assumes.** Line 9180 (note 37).
- **Relies on.** E 2 2025 note 37 [L]; also the prepayment-spreading rule of
  § 4 Abs 6 EStG (Q-29).
- **Where from.** `docs/spikes/0011-at-chart-tax-codes-notes.md` U4.
- **Research 2026-11-29.** Confirms 9180 for rent and leasing (note 37, Betriebskosten excluded); equipment and studios are not named [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** EStR Rz 1387: rent covers movable and immovable
  assets and leasing (for the prepayment rule; research agent). The line is
  not named [G].
- **Priority.** B

### Q-27 Year-end amounts without a category (public-transport pass, home-workplace flat amounts)

- **Question.** Confirm that the public-transport pass flat amount (9165) and
  the home-workplace flat amounts (9215, 9217) are year-end amounts that the
  annual form computes and not categories users book during the year.
- **Why it matters.** MARIE has no category for them; the form engine is to
  handle them.
- **MARIE assumes.** The form engine, not a category.
- **Relies on.** E 2 2025 notes for lines 9165, 9215, 9217 [L].
- **Where from.** `docs/spikes/0011-at-chart-tax-codes-notes.md` U7.
- **Research 2026-11-29.** Confirms for 9215 and 9217 (flat amounts on the return). Line 9165 is 50 % of a real ticket expense, so the form engine needs the booked cost [L]. Documents supplied by the owner: E 1a-K notes 25, 28, 30 add conditions for 9165, 9215, 9217 (pro-rata monthly amounts, once across businesses). [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Priority.** C

### Q-28 E 1a for 2026 and the short form E 1a-K

- **Question.** (a) Do the line numbers of the 2025 guide (E 2, version
  14.11.2025) apply unchanged to the 2026 form once it is published? (b)
  Where exactly is the turnover limit that allows E 1a-K for a complete
  cash-basis calculation, and may E 1a-K be transmitted as XML (as the E 1
  with E 1a can)?
- **Why it matters.** MARIE's E 1a mapping for 2026 is marked `assumed` from
  2025 and reports built on it say so; E 1a-K is not mapped.
- **MARIE assumes.** 2025 line numbers for 2026; E 1a only.
- **Relies on.** E 2 2025 [L]; BMF form aid E 1a-K-EN 2025 [L] (an English
  translation aid; limits to be read in the German form); BMF annual-return
  structure 2026 (dated 04.11.2026) [L]; no 2026 form had been published on
  2026-11-26.
- **Where from.** `docs/REQUIREMENTS_AT.md` 5.1, 5.3, 12 item 11;
  `docs/adr/0017-rules-by-date-and-imported-years.md` point 4;
  `docs/spikes/0011-at-chart-tax-codes-notes.md` section 3;
  `docs/OPEN_QUESTIONS.md` section 4.
- **Research 2026-11-29.** Partly. No 2026 E 2 or E 1a exists yet; the structure document of 04.11.2026 lists additions only and has no own E 1a-K block. E 1a-K limit: 9040 + 9050 + 9090 at most 55 000 Euro (net) or 66 000 Euro (gross), read in the English aid only [L]. Documents supplied by the owner: German form E 1a-K 2025 confirms the limit: 9040 + 9050 + 9090 at most 55 000 Euro (net) or 66 000 Euro (gross), with eight conditions; no correction lines; transmission via FinanzOnline, XML not mentioned. [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Priority.** B

### Q-29 Recurring payments around the year end; prepayments

- **Question.** (a) How many days before or after the turn of the year may
  regularly recurring income or expense still be assigned to the year it
  economically relates to (§ 19 Abs 1 Z 1 EStG gives no number)? (b) In which
  provision are prepayments (rent, consulting, administration costs) that
  must be spread over the period they cover (§ 4 Abs 6 or § 19 Abs 3 EStG)
  and what are the exact conditions?
- **Why it matters.** MARIE assigns by payment date and offers a
  period-assignment override for these two rules; the days and the locator
  are not encoded.
- **MARIE assumes.** Payment date; override by the user.
- **Relies on.** § 19 Abs 1 Z 1 EStG [L] (number of days from the
  administration's guidelines, not verified [?]); prepayment rule locator
  uncertain [?].
- **Where from.** `docs/REQUIREMENTS_AT.md` 2.2, 12 item 4;
  `docs/spikes/0011-at-chart-tax-codes-notes.md` section 5 (`rent_leasing`).
- **Research 2026-11-29.** Partly. (a) "kurze Zeit" is 15 days (EStR Rz 4631, conditions in Rz 4630, 4632). (b) Prepayments: § 4 Abs 6 and § 19 Abs 3 EStG, EStR Rz 1381 to 1396 [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** (a) confirmed in the full text: 15 days (EStR
  Rz 4631); the payments must occur at least three times at about equal
  intervals and be due at the beginning or end of the year they belong to (Rz
  4630); a payment at its due date in the other year is not covered (Rz 4632).
  (b) answered: § 4 Abs 6 EStG is the rule for the profit calculation, § 19
  Abs 3 concerns Werbungskosten only (Rz 4628); spreading starts only when the
  prepayment reaches beyond the current and the following year (Rz 1396,
  research agent). The question needs a confirmation only [G].
- **Priority.** B

## 8. Deductibility and fixed assets

### Q-30 Business meals: income tax and input tax

- **Question.** (a) Is input VAT fully deductible when half of a business
  meal is deductible for income tax (§ 20 Abs 1 Z 3 EStG), given that
  § 12 Abs 2 Z 2 lit a UStG excludes input tax where costs are "mostly" not
  deductible? (b) What evidence is needed for the half (Bewirtungsbeleg,
  advertising purpose)? (c) Which default should the template offer when no
  evidence exists (deductible share 0)? (d) How are other partly deductible
  expenses to be treated?
- **Why it matters.** The category "business meals" carries a 50 % cap on
  the income tax side and **no default tax code** because the VAT side is
  open; the template cannot express the condition for the half.
- **MARIE assumes.** Deductible share capped at 50 % (5000 basis points) for
  income tax; the form engine derives E 1a line 9280 from the cap; no default
  tax code for input VAT.
- **Relies on.** § 20 Abs 1 Z 3 EStG [V] (main session read the half-deduction
  with proof of advertising purpose at RIS); § 12 Abs 2 Z 2 lit a UStG [W];
  U 1a 2025 note 25 [L]; E 2 2025 notes 39, 68 [L]; adviser web snippets that
  input tax is fully deductible [S] (not encoded).
- **Where from.** `docs/spikes/0011-at-chart-tax-codes-notes.md` U2, F1, F3,
  section 7; `docs/REQUIREMENTS_AT.md` 5.2 ("partly deductible expenses"),
  12 item 11.
- **Research 2026-11-29.** Partly. 50 % cap and proof of the advertising purpose confirmed (§ 20 Abs 1 Z 3 EStG; EStR Rz 4808 ff). UStR Rz 1925 to 1927 tie the input tax to the advertising purpose. "Full input tax at half deductibility" has only secondary support [L]/[S]. Documents supplied by the owner: Form E 1a: 9200 "Werbe- und Repräsentationsaufwendungen" and 9280 "Korrekturen ... Kennzahl 9200" confirm booked amount plus correction; nothing on input tax. [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Answers (a) to (c) from the guidelines. UStR Rz
  1925: for the input tax the law as at 1.1.1995 counts, under which the cost
  was either deductible in full (advertising purpose, business reason far
  outweighing) or excluded in full; the proof follows EStR Rz 4823 (for each
  expense; research agent). Rz 1926: no deduction when the exclusion is
  certain at the purchase; Rz 1927: full deduction when the purpose is open,
  then self-supply. So with proof: full input tax and half the expense;
  without proof: none of either. "Full input tax at half deductibility" is
  therefore primary, not secondary. Open: (d), and the default for MARIE [G].
- **Priority.** B

### Q-31 Non-deductible input tax: passenger cars and presentation in E 1a

- **Question.** (a) Confirm the exclusion of input tax on passenger cars,
  combination cars and motorcycles (§ 12 Abs 2 Z 2 lit b UStG; exceptions) and
  the rule for expenses wholly or mostly non-deductible for income tax
  (lit a), and the special income-tax rules for cars (deduction limits).
  (b) Where non-deductible input tax is part of the cost, is it part of the
  category amount in E 1a, or is there a case where it is a separate expense
  line? (c) May non-deductible input tax also arise at reduced rates, and does
  the code then need to carry that rate?
- **Why it matters.** The default tax code of the vehicle category is
  "input tax not deductible"; the E 1a amount for such an expense is gross.
- **MARIE assumes.** Tax code `AT:vat.input.non_deductible` (20 %), tax part of
  the category amount; one rate per code (owner's decision, 2026-11-26).
  Since 2026-11-29 a separate category `vehicle_costs_zero_emission` for
  vehicles with 0 g CO2 per km, standard rate, input tax deductible (§ 12
  Abs 2 Z 2a UStG).
- **Relies on.** § 12 Abs 2 Z 2 lit a, lit b and Z 2a UStG [W]; U 1a 2025 note
  25 [L]; E 2 2025 notes 18.4, 36 [L]; car rules in general [?].
- **Where from.** `docs/spikes/0012-cash-basis-posting-notes.md` section 6 Q5
  and section 5 point 4; `docs/spikes/0011-at-chart-tax-codes-notes.md` F2,
  F3, F13, section 7, section 10; `docs/REQUIREMENTS_AT.md` 2.4 ("cars").
- **Research 2026-11-29.** Partly, **one contradiction.** lit a and lit b as read. § 12 Abs 2 Z 2a UStG (checked at RIS): vehicles with 0 g CO2 per km "berechtigen nach den allgemeinen Vorschriften des § 12 zum Vorsteuerabzug" (UStR Rz 1984, 1985), so the default "not deductible" is wrong for electric cars. Non-deductible input tax is part of the cost (EStR Rz 737) [L]. Documents supplied by the owner: BGBl. II 466/2004 § 1: cars are appropriate up to 40 000 Euro "inklusive Umsatzsteuer und Normverbrauchsabgabe" (income tax only, no link to § 12 Abs 2 Z 2a UStG); E 1a corrections for cars are 9240, 9260, 9270. [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Citation corrected: non-deductible input tax as
  part of the cost is EStR Rz 737, not Rz 740. New, UStR Rz 1985: a
  zero-emission car up to 40 000 Euro gives the full deduction; above 40 000
  and up to 80 000 Euro the deduction with self-supply on the excess (§ 1 Abs
  1 Z 2 lit a UStG, Rz 59); above 80 000 Euro no deduction (VwGH 19.5.2020, Ra
  2018/13/0091). From a research agent, not re-read: Rz 1984 (hybrids do not
  qualify; zero-emission motorcycles do), EStR Rz 4771 (the 40 000 Euro are
  net where input tax is deducted). MARIE's category
  `vehicle_costs_zero_emission` knows none of these limits. Leasing stays open
  [G].
- **Priority.** B

### Q-32 Low-value assets: limit net or gross

- **Question.** Is the 1 000 Euro limit for immediate expensing of
  low-value assets (§ 13 EStG) measured net or gross for a taxpayer
  without input-tax deduction (or with non-deductible input tax)? May the
  taxpayer choose between immediate expensing and depreciation per asset?
- **Why it matters.** MARIE offers the category `low_value_assets` (E 1a
  9130) and the planned asset register suggests "expense now or capitalise".
- **MARIE assumes.** Up to 1 000 Euro per asset may be expensed at once or
  depreciated (option). Net or gross is not decided.
- **Relies on.** § 13 EStG [V]; E 2 2025 note 28.2 [L]; net/gross for
  taxpayers without input-tax deduction [?].
- **Where from.** `docs/REQUIREMENTS_AT.md` 2.4, 12 item 5;
  `docs/spikes/0011-at-chart-tax-codes-notes.md` F14, section 7.
- **Research 2026-11-29.** Confirms. EStR Rz 737, 740: deductible input tax is not part of the cost, so the 1 000 Euro limit is net for a taxpayer with deduction and gross otherwise; choice per asset (Rz 3897) [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Citation: the answer follows from EStR Rz 737
  and Rz 740 together. A confirmation is enough [G].
- **Priority.** B

## 9. Retention, integrity, scanned originals, cash

### Q-33 Retention: start and length for received documents

- **Question.** From which date does the seven-year retention period
  (§ 132 Abs 1 BAO) run for a received document: the document date, the end
  of the calendar year of the booking, the payment, the end of the service?
  Which longer periods apply (22 years for documents on real estate,
  § 18 Abs 10 UStG; others listed by the WKO), and does the extension for
  pending proceedings need a legal hold that blocks deletion?
- **Why it matters.** The country module returns `retain_until` for every
  stored file; the module currently gives the end of the calendar year of the
  date a record relates to plus seven years. MARIE moves the date later when
  issue date, service end or payment date gives a later result; deletion
  after the period is not built.
- **MARIE assumes.** Seven years from the end of the calendar year; the same
  answer for every record type and for every date, also for imported years
  (not verified for old years).
- **Relies on.** § 132 Abs 1 BAO [V]/[L]; § 18 Abs 10 UStG [L]; WKO list of
  longer periods [S].
- **Where from.** `docs/spikes/0016-receipts-files-notes.md` Q1 and
  "Retention"; `docs/spikes/0017-import-sevdesk-notes.md` section 11 Q2;
  `docs/REQUIREMENTS_AT.md` 7.2.
- **Research 2026-11-29.** Confirms seven years from the end of the calendar year, longer while proceedings are pending (§ 132 Abs 1 BAO); 22 years only for property (§ 18 Abs 10 UStG). Which year a receipt "relates to" is not defined; MARIE's latest-date choice is on the safe side [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** UStR Rz 1569 also names 12 years for some
  property cases (research agent). Whether pending proceedings need a block on
  deletion is not in the law [G].
- **Priority.** B

### Q-34 Storing scanned or received documents as the original

- **Question.** Does MARIE's storage meet the conditions under which paper
  invoices need not be kept (UStR Rz 1566, § 132 Abs 2 BAO), also when the
  software is self-hosted? Does the same hold for receipts that are not
  invoices? Is storing a received PDF as the original, with a derived file
  added later, enough as the "scan", and what must be recorded about how the
  document came in (channel, who, when) beyond the audit log and the file's
  hash?
- **Why it matters.** MARIE does **not** tell users that paper may be
  destroyed; it will say so only after this answer.
- **MARIE assumes.** Originals are stored write-once with SHA-256, capture
  metadata and audit trail; a stored file is never changed or deleted; the
  link invoice -> payment -> entry is the audit trail (internal control
  procedure).
- **Relies on.** UStR Rz 1566 [G] (immutability by technical means, by
  technical and organisational measures with an audit-proof archive, or by an
  internal control procedure with a reliable audit trail); Rz 1564f, 1570
  [G]; § 132 Abs 2 BAO [V]; WKO statements (FAQ 2018 under revision;
  "scan and save to a USB stick" not sufficient) [S]. No statute or BMF
  guidance found for receipts that are not invoices.
- **Where from.** `docs/OPEN_QUESTIONS.md` section 3 (T3);
  `docs/REQUIREMENTS_AT.md` 7.3, 12 item 8, 13 (Rz 1566);
  `docs/spikes/0016-receipts-files-notes.md` Q2.
- **Research 2026-11-29.** Partly. § 132 Abs 2 BAO and UStR Rz 1566, 1570 match the three routes MARIE names; paper need not be kept for invoices stored that way. Nothing official on non-invoice receipts, self-hosting or replacing scans [L]/[?]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** UStR Rz 1570, last paragraph: for a converted
  format it must be beyond doubt from the stored data that the content was not
  changed; this is the rule for a derived file (research agent) [G].
- **Priority.** B

### Q-35 Integrity of the records (§ 131 BAO) with immutable entries, audit log and self-hosting

- **Question.** Do MARIE's immutable entries (reversal instead of edit),
  hash-chained change log, gapless posting numbers, receipt links and complete
  export meet § 131 BAO? The guidelines name a self-hoster with database
  access as the weak point: is tamper evidence by the hash chain sufficient,
  or is more required (for example an exported chain head)? Is there an
  Austrian expectation comparable to the German GoBD or a certification of
  bookkeeping software?
- **Why it matters.** Every guarantee in ADR-0010/ADR-0016 serves this
  provision; a privileged database user can still disable triggers.
- **MARIE assumes.** The listed guarantees suffice; no equivalent of the
  German GoBD and no certification requirement was found.
- **Relies on.** § 131 BAO [L] (Abs 1 Z 6 lit a and b, Abs 2, Abs 3); UStR
  Rz 1566 [G]; "no Austrian equivalent found" is absence of evidence [?].
- **Where from.** `docs/REQUIREMENTS_AT.md` 7.1, 13 (Rz 1566, "weak point to
  discuss with the advisor"); `docs/adr/0016-persistence.md` consequences
  (superuser can disable triggers; chain head export is a later step);
  `docs/OPEN_QUESTIONS.md` T3.
- **Research 2026-11-29.** Confirms the legal basis (§ 131 Abs 1 Z 6 lit a, b, Abs 2, 3 BAO). No Austrian GoBD equivalent or certification found (absence of evidence). Whether the guarantees suffice is open [L]/[?]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Priority.** B

### Q-36 Cash payments and the cash-register rules

- **Question.** Does recording occasional cash or on-site card payments in
  MARIE (payment method on every payment, a cash account, a simple receipt
  for a cash payment) make MARIE an "electronic recording system" within the
  cash-register rules (§ 131b BAO)? What does the first user have to do for
  rare, small cash payments (single recording, receipt, § 131 Abs 1 Z 2
  lit c, § 132a BAO)?
- **Why it matters.** MARIE states it is not a cash register; the payment
  method exists and a cash system account exists.
- **MARIE assumes.** MARIE is not a cash register; every payment has a
  method; a monitor against 15 000 Euro and 7 500 Euro is planned. Since
  2026-11-29 the docs cite BMF-AV Nr. 175/2026 and note that section 3.1.3.3
  makes "not a cash register" no safe harbour by itself.
- **Relies on.** § 131b Abs 1 Z 2 and Z 3 BAO [V]/[L]; RK-Erlass 2026 sections
  2.4.14 and 3.8 [L]; § 131 Abs 1 Z 2 lit c, § 132a BAO [L]; whether an
  invoicing application that records cash payments is such a system [?].
- **Where from.** `docs/OPEN_QUESTIONS.md` section 3 (T4);
  `docs/REQUIREMENTS_AT.md` 8, 12 item 9, 0a.
- **Research 2026-11-29.** Partly, **needs an update.** Limits 15 000 / 7 500 Euro and "card on site counts as cash" confirmed. The cited decree BMF-AV Nr. 2/2026 is superseded (Erlass 175/2026); its section 3.1.3.3 says invoicing programs that record cash sales must meet § 131b BAO, so "MARIE is not a cash register" is no safe harbour by itself [L]. Documents supplied by the owner: BMF page on electronic receipts: from 1.10.2026 § 132a BAO allows receipts by e-mail, app or screen, for cash payments recorded in a cash register. Registrierkassen handbook (Stand 7.1.2021): a cash register is any system that records single cash receipts. Nothing on invoicing software or card payments; the caution stands. [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** To check before it is quoted: by its wording §
  132a Abs 1 BAO (version from 1.10.2026) does not limit the electronic
  receipt to payments recorded in a cash register, other than the research
  line says (research agent, RIS through a summarising tool) [?].
- **Priority.** B

## 10. Booking incoming receipts

### Q-37 Credit notes and refunds received

- **Question.** Is booking a received credit note as the reverse of the
  expense, dated at the refund or settlement, with the tax point of its own
  supply date, correct for a cash-basis taxpayer? What if it is settled
  against another invoice and no money moves? How does a refund received for
  an expense appear on the return?
- **Why it matters.** `receipt.book` books credit notes with negated net and
  tax; the date is the payment date.
- **MARIE assumes.** Since 2026-11-29: booked as the reverse of the expense,
  dated at the refund or settlement; the tax point is the later of the credit
  note's date and the refund (reverse charge and acquisitions: the credit
  note's date), no longer its supply date; the supply date still selects the
  rate. Amounts of a credit note are entered positive.
- **Also (2026-12-26).** A refund without a document is booked the same way, as a negative expense in the period of the refund. EStR 2000
  Rz 1058 says that an expense paid back "führt zu Einnahmen": is a negative expense in its own line of the E 1a accepted, or must it stand
  among the income lines? The profit is the same.
- **Relies on.** Nothing; no legal fact is encoded.
- **Where from.** `docs/spikes/0016-receipts-files-notes.md` Q3 and "Booking
  details"; `docs/spikes/0012-cash-basis-posting-notes.md` section 5 point 11.
- **Research 2026-11-29.** Partly. The correction belongs to the period in which the change occurs (§ 16 Abs 1 last sentence; UStR Rz 2386), not to the supply date. If the invoice was not yet paid, no input tax was deducted, so nothing needs correcting (inferred) [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Citation corrected as in Q-19 (closing sentence
  of § 16 Abs 1). UStR Rz 1819 supports the inference on unpaid invoices: only
  what was paid gave a deduction. A credit note set off against another
  invoice has no source; the question narrows to that [G].
- **Priority.** B

### Q-38 Payment date of a receipt paid by card or in cash

- **Question.** For a receipt marked as already paid by card or cash, is the
  payment date for the cash-basis entry the document date, or must it be the
  booking on the card statement?
- **Why it matters.** The payment date decides the VAT period and the income
  tax year.
- **MARIE assumes.** Payment hints are stored but not used; the user enters
  the payment date.
- **Relies on.** § 19 Abs 1, 2 EStG [L]; § 19 Abs 2 Z 1 lit b UStG [V].
- **Where from.** `docs/spikes/0016-receipts-files-notes.md` Q4.
- **Research 2026-11-29.** Income tax: a card payment flows out at "die Abbuchung vom Konto des Zahlers" (EStR Rz 4624, VwGH 26.3.2025), a card receipt is received at the credit (Rz 4617); not the document date. VAT side open [L]. Documents supplied by the owner: VwGH 26.3.2025, Ro 2021/13/0003 (full text): a credit-card payment flows out at the debit of the giro account, not at the card payment. [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** EStR Rz 4624 and 4617 concern credit cards;
  debit cards are not named. The UStR have no text on when a card payment
  counts as paid (Rz 2495 to 2505 are vacant; research agent) [G]/[?].
- **Priority.** B

### Q-39 One entry per receipt or one per tax rate

- **Question.** Is a receipt with several lines of different tax codes
  (supermarket type) best booked as one entry per receipt, or one per tax
  rate?
- **Why it matters.** Decides how entries and the receipt link are
  structured; the UVA drill-down reaches the receipt through the lines.
- **MARIE assumes.** One entry per receipt.
- **Relies on.** Nothing.
- **Where from.** `docs/spikes/0016-receipts-files-notes.md` Q5.
- **Research 2026-11-29.** No source; one entry per receipt with lines per rate is compatible with § 11 and § 12 UStG [?]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Priority.** B

### Q-49 Which date of a bank movement is the day of payment

- **Question.** For cash-basis accounting and the VAT tax point under
  Istbesteuerung: is the day a payment counts the booking date or the value
  date on the bank statement, where the two differ (for example a transfer
  booked on a Friday with value date Monday, or around the turn of a month
  or year)?
- **Why it matters.** MARIE imports bank statements and creates the
  payment entries from them (ADR-0020). The date decides the VAT period
  and, at the turn of the year, the income year.
- **What MARIE currently assumes.** The booking date; both dates are
  shown, and the person can change the payment date before posting.
- **Source MARIE relies on.** None checked. The inflow principle of § 19
  EStG and the tax point of § 19 Abs 2 Z 1 lit b UStG were not re-read for
  this question **[?]**.
- **Where it comes from.** `docs/adr/0020-bank-statements-and-matching.md`.
- **Research 2026-11-29.** Open. EStR Rz 4625 accepts the value date for outflows; nothing for inflows or for VAT [L]/[?]. Documents supplied by the owner: The same VwGH decision speaks of the "Abbuchung" without separating booking date and value date; still open. [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Narrower. Outflows: EStR Rz 4625 tolerates the
  value date; inflows: Rz 4603 and 4617 point to the credit on the account;
  VAT: no text in the UStR (research agent). Ask: may the booking date be
  taken throughout? [G]/[?]
- **Priority.** A

### Q-50 Bank fees deducted from an incoming payment

- **Question.** A customer pays an invoice and the bank (or a payment
  service) deducts a fee, so less arrives than the invoice total. Is it
  right to book the full invoice amount as received, with the fee as an
  expense in the same entry, so that the VAT owed follows the full invoice
  amount? Or is the invoice only partly paid, with VAT owed on what arrived?
  The same question for a set-off: the customer keeps back a claim of their
  own (an invoice of theirs to the business) and pays the difference. Is the
  invoice received in full and the expense paid in full on that day, each
  with its VAT, on a cash basis?
- **Why it matters.** Matching a bank transaction to an invoice needs one
  rule for this case (ADR-0020).
- **What MARIE currently assumes.** Nothing is built yet. Until it is, the
  amount that arrived is a part payment and the rest stays open. Intended:
  full amount received, fee as an expense without VAT, one entry.
- **Source MARIE relies on.** None checked **[?]**.
- **Where it comes from.** `docs/adr/0020-bank-statements-and-matching.md`,
  `docs/adr/0025-settlements-on-one-bank-transaction.md`.
- **Research 2026-11-29.** Partly, inferred: UStR Rz 644 says the consideration is not reduced by the supplier's own costs, which points to the full amount with the fee as an expense. No source covers fees withheld from a payment [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Set-off, income tax: EStR Rz 1026: "Bei einer
  Aufrechnung fließt der Forderungsbetrag im Zeitpunkt des Wirksamwerdens zu."
  The VAT side of a set-off and fees withheld by a bank have no source; the
  inference from UStR Rz 644 is weak [G]/[?].
- **Priority.** B

### Q-51 Booking payments to and refunds from the tax office

- **Question.** MARIE keeps VAT owed and input VAT on two accounts that
  are no income and no expense. (a) When the amount of a UVA is paid, is
  it right to clear both accounts for that period against the bank, so
  that the payment touches neither income nor expense? (b) One transfer to
  the tax office can cover VAT and income tax prepayments: is the income
  tax part a private withdrawal? (c) How is a credit on the tax account
  that is used for another tax, and never paid out, to be shown?
- **Why it matters.** Without a rule, transfers to the tax office stay
  unbooked when bank statements are matched (ADR-0020).
- **What MARIE currently assumes.** Since 2026-11-29: the VAT part of a
  transfer is booked on `vat_payable` without touching income or expense,
  the rest as a private withdrawal or deposit; `vat_input` is not cleared
  separately (ADR-0020). The gross method is not reflected yet.
- **Source MARIE relies on.** None checked **[?]**.
- **Where it comes from.** `docs/adr/0020-bank-statements-and-matching.md`.
- **Research 2026-11-29.** Partly. (a) Net method: VAT payments and refunds are neither income nor expense (§ 4 Abs 3 EStG; EStR Rz 759); gross method: they are. (b) Income tax is not deductible (§ 20 Abs 1 Z 6 EStG; EStR Rz 4847 ff); prepayments are not named. The split of one transfer follows the stated purpose (§ 214 Abs 4 BAO). (c) A credit is set off against due debts (§ 215 Abs 1 BAO) [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Addition to (c): § 215 Abs 4 BAO (transfer or
  set-off on request) and § 239 BAO (refund) belong next to § 215 Abs 1
  (research agent, RIS) [L].
- **Built 2026-12-05 (ADR-0035).** The profit follows the method of the
  tax profile (gross counts the VAT accounts, Rz 745); a transfer is split
  into VAT, charges on VAT (expense, Rz 755), income tax and charges on
  income tax (private, EStR Rz 4852 in the numbering of 2009); a set-off
  without a bank movement is a command of its own. (b) is settled by these
  sources; (a) and (c) still wait for the advisor. EStR wording read at
  Linde and in the Findok PDF of 2009 only [S].
- **Priority.** A

## 11. Invoices

### Q-40 Gaps in the invoice number series

- **Question.** May invoice numbers have gaps (a number assigned but not used,
  a cancelled invoice)? Neither the law nor the guidelines address it.
- **Why it matters.** MARIE assigns numbers at issue, never reuses them, gives
  drafts none and keeps cancelled invoices' numbers; the issued-invoice
  document model is not built yet.
- **MARIE assumes.** Gaps are avoided by assigning at issue; separate
  sequences per document type and yearly reset are fine (UStR Rz 1548 to
  1552).
- **Relies on.** § 11 Abs 1 Z 3 lit h UStG [L]/[V]; UStR Rz 1548 to 1552 [G]
  ("not addressed" for gaps).
- **Where from.** `docs/OPEN_QUESTIONS.md` section 3 (T5);
  `docs/REQUIREMENTS_AT.md` 6.4, 12 item 7, 13.
- **Research 2026-11-29.** Confirms several series, separate sequences and a free start (UStR Rz 1548 to 1552). Gaps are still not addressed [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** UStR Rz 1548 to 1552 read in the full text;
  nothing on gaps [G].
- **Priority.** C

### Q-48 Correcting an invoice after it was created: reopening instead of cancelling

- **Question.** (a) May an invoice that was created and numbered, but has
  not yet been handed or sent to the customer, be corrected under the same
  number if the earlier version stays stored and the change is logged?
  (b) After the invoice has reached the customer: is a corrected version
  under the same number, marked as replacing the version of the earlier date
  and sent to the customer, a valid correction, or must it be a cancellation
  document plus a new invoice with a new number? (c) What wording should a
  replacing version carry?
- **Why it matters.** MARIE lets the organization choose between three
  policies (ADR-0019); the default allows (a), an optional one allows (b).
- **What MARIE currently assumes.** (a) is allowed; (b) is allowed only when
  the user opts in, with a warning, a mandatory reason and a note printed on
  the new version. Every version and every download is logged in all cases.
- **Source MARIE relies on.** § 131 Abs 1 Z 6 BAO **[L]** (changes must
  leave the original content ascertainable; later changes logged); § 11
  Abs 12 UStG **[L]** (tax shown is owed until the invoice is corrected
  towards the recipient); § 11 Abs 2 UStG (copy kept seven years, sentence
  re-read at RIS on 2026-11-26); WKO page on correcting invoices **[W]**.
  No provision on the form of a correction was found **[?]**.
- **Where it comes from.** `docs/adr/0019-reopening-issued-invoices.md`;
  REQUIREMENTS_AT 6.5.
- **Research 2026-11-29.** Partly. The frame is § 131 Abs 1 Z 6 BAO, § 11 Abs 12 and § 19 Abs 3 UStG (liability arises when the invoice is handed over) and UStR Rz 1533. No source says whether a corrected version may keep its number; no wording is prescribed [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** UStR Rz 1533 read in the full text: a
  correction is made either with a reference to the original invoice or as a
  corrected invoice to the original one; the issuer must prove that it reached
  the recipient; a second invoice without the reference can create a liability
  under § 11 Abs 14 UStG. Whether the number may stay is not addressed. New:
  Rz 1528 on duplicates, see Q-57 [G].
- **Priority.** A

### Q-52 Advance invoices and the final invoice

- **Question.** (a) An advance invoice was issued with tax shown and was
  not paid, or paid in part, when the final invoice is issued: must it be
  cancelled or corrected, or is it enough that the final invoice deducts
  only what was received? (b) Is tax owed because of an advance invoice
  that shows tax while nothing is paid (§ 11 Abs 12 or 14 UStG)? (c) What
  must the deduction on the final invoice show: per advance invoice its
  number and date, the net and the tax received? (d) A payment was received
  in advance without an advance invoice: how is it shown on the invoice for
  the supply? (e) The tax rate changes between the advance and the supply:
  what is deducted and what is corrected?
- **Why it matters.** MARIE is to get advance and final invoices
  (ADR-0023, proposed). A final invoice that deducts wrongly shows tax
  twice.
- **What MARIE currently assumes.** Nothing is built. The proposal: the
  final invoice deducts the payments received on the named advance
  invoices and their tax, per rate; an advance invoice that was not paid in
  full is settled by the final invoice without a cancellation document,
  with a warning when nothing was paid; a rate change is refused.
- **Source MARIE relies on.** § 11 Abs 1 Z 4 and Abs 12 UStG, § 19 Abs 2
  Z 1 lit a and b UStG **[L]** (read at RIS on 2026-11-30); UStR 2000
  Rz 1521 to 1527, 1476 **[G]** (read in the full text on 2026-12-01).
- **Where it comes from.** `docs/adr/0023-advance-and-final-invoices.md`;
  REQUIREMENTS_AT 6.6.
- **Second check 2026-12-01.** UStR Rz 1521 to 1527 read at the source. (a),
  (b): Rz 1523: when less is received than the advance invoice states, the tax
  arises only on what was received; "Einer Berichtigung der Rechnung bedarf es
  in diesem Falle nicht." Nothing received at all is not named. (c): Rz 1525:
  the final invoice deducts the part payments received and their tax when
  advance invoices with tax were issued; each one or one sum. Rz 1526
  (research agent): without the deduction the tax is owed under § 11 Abs 12
  until corrected. (d): no source. (e): Rz 1476 describes the correction at a
  rate change, so refusing it is a limit of MARIE, not law. Rz 1734 (research
  agent): the liability under § 11 Abs 12 for supplies to final consumers [G].
- **Priority.** B (A before the feature is built)

## 12. Kleinunternehmer

### Q-41 Switch logic at the small-business threshold

- **Question.** Confirm MARIE's switch logic at the 55 000 Euro threshold:
  turnover measured by the date of supply (Rz 995, not payment, gross as
  invoiced, reverse-charge and intra-community purchases excluded); up to 10 %
  over: exemption until year end and not in the following year; more than
  10 % over: exemption ends with the supply that crosses the limit; the
  crossing supply itself is already taxable, so a warning appears before
  the invoice is issued.
- **Why it matters.** The three-state monitor (below, within tolerance,
  exceeded) exists; the first user is not a Kleinunternehmer, but other users
  may be.
- **MARIE assumes.** As stated; the monitor is computed on service dates of
  issued invoices.
- **Relies on.** § 6 Abs 1 Z 27 UStG [V]; UStR Rz 994, 995, 996, 1000 and
  section 6.1.27 [G]; WKO page (gross threshold) [W].
- **Where from.** `docs/OPEN_QUESTIONS.md` section 3 (T2);
  `docs/REQUIREMENTS_AT.md` 3.2, 12 item 2, 13.
- **Research 2026-11-29.** Confirms all four points (§ 6 Abs 1 Z 27 UStG; UStR Rz 995, 996). Additions: some exempt supplies and auxiliary transactions do not count; whether supplies with place abroad count is unclear [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Confirms (UStR Rz 994 to 996). Rz 1000 concerns
  businesses of other member states in Austria and is cited for that only [G].
- **Priority.** B

### Q-42 EU-wide small-business scheme

- **Question.** What is the procedure for an Austrian business to use the
  small-business exemption in other member states (union-wide threshold
  100 000 Euro)?
- **Why it matters.** Not built; listed in the requirements as unverified.
- **MARIE assumes.** Nothing.
- **Relies on.** § 6 Abs 1 Z 27 UStG [L] (the scheme exists); the procedure
  [?].
- **Where from.** `docs/REQUIREMENTS_AT.md` 3.2.
- **Research 2026-11-29.** Fills the gap: prior notification in FinanzOnline (Art. 6a UStG), an "-EX" number and quarterly reports (RIS; USP [W]). Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** Citation corrected: Art. 6a UStG 1994
  (Binnenmarktregelung), not § 6a. The procedure is in UStR Rz 3972 to 3979
  (research agent); the article itself was not read at RIS [G]/[?].
- **Priority.** C

## 13. Migration from sevdesk and imported years

### Q-43 Does the import satisfy the retention duty for the imported years?

- **Question.** Does keeping the receipts and the entries reconstructed from
  payments (the import), together with the unchanged export of the old
  system, meet the retention duty for the imported years, or must the export
  be kept as the primary record?
- **Why it matters.** Closed years are imported as booked and no filings are
  recomputed; the unchanged export is kept as the safe side until this is
  answered.
- **MARIE assumes.** Both are kept: imported entries and receipts, plus the
  unchanged export.
- **Relies on.** § 132 BAO [V]; nothing specific to imports.
- **Where from.** `docs/adr/0017-rules-by-date-and-imported-years.md`
  consequences; `docs/REQUIREMENTS_AT.md` 11;
  `docs/spikes/0017-import-sevdesk-notes.md` section 11 Q1.
- **Research 2026-11-29.** No source allows the reconstruction to replace the old export; keeping both is the cautious choice. Open [?]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** An argument, not a source: § 132 Abs 2 BAO asks
  for a reproduction with the same content, which a reconstruction by payment
  is not; this supports keeping the export (research agent) [?].
- **Priority.** B

### Q-44 Is the reconstruction by payment the split of tax that sevdesk reported?

- **Question.** Is the reconstruction by payment (cash basis, proportional for
  partial payments) the same split of tax that the old system reported to the
  returns of the imported years? Is it acceptable that vouchers dated before
  the cut-over and paid after it are not part of the imported entries (they
  belong to the open items at the cut-over)?
- **Why it matters.** sevdesk had no journal; the imported entries are derived
  from payment links, and the filed returns are the truth where they differ.
  A comparison with filed figures has not been done yet.
- **MARIE assumes.** Reconstruction as described; filed returns prevail.
- **Relies on.** Nothing legal.
- **Where from.** `docs/spikes/0017-import-sevdesk-notes.md` sections 2, 9a
  and 11 Q3; `docs/spikes/0005-sevdesk-export.md` (filed returns are not
  obtainable from sevdesk).
- **Priority.** B

### Q-45 Recurring vouchers in the old account

- **Question.** Are vouchers of the recurring type (`RV`) in the old account
  real bookings or templates?
- **Why it matters.** They are imported like any voucher and flagged; if they
  are templates they would be booked twice.
- **MARIE assumes.** Bookings.
- **Relies on.** Nothing.
- **Where from.** `docs/spikes/0017-import-sevdesk-notes.md` section 11 Q4.
- **Priority.** B

### Q-46 Refunds, repayments and credits in the old account

- **Question.** Which side of the books do refunds and repayments (payment
  links with the opposite bank sign) belong to, and how are credits (documents
  with negative totals) treated as paid in the old system's reports?
- **Why it matters.** The import skips them and counts them; they are not in
  the reconstructed sums.
- **MARIE assumes.** Skipped, not interpreted.
- **Relies on.** Nothing.
- **Where from.** `docs/spikes/0017-import-sevdesk-notes.md` sections 10 and
  11 Q5.
- **Priority.** B

### Q-47 What must be carried over at the year boundary

- **Question.** What must be taken over explicitly when the switch to MARIE
  happens at a year boundary: fixed assets (cost, date, remaining value),
  open items at the cut-over, the VAT of the last period of the old year that
  is paid in the new one? How are voucher positions the old system marked as
  assets (imported as booked, without depreciation) to be treated, given that
  expenses then differ from a filed E 1a in years with asset purchases?
- **Why it matters.** Determines the first MARIE year's UVA and E 1a; the
  carry-over slice is not built.
- **MARIE assumes.** The three items are taken over explicitly (design).
- **Relies on.** Nothing legal; § 7 Abs 3 EStG [L] for the asset register.
- **Where from.** `docs/adr/0017-rules-by-date-and-imported-years.md` points 5
  to 7; `docs/spikes/0017-import-sevdesk-notes.md` sections 6, 9a and 10.
- **Research 2026-11-29.** Partly. § 7 Abs 3 EStG requires an asset register with cost, date, useful life and remaining value, which supports an explicit carry-over. Open items and the last VAT period have no source beyond § 19 EStG [L]. Details: `docs/spikes/0030-tax-advisor-research-notes.md`.
- **Second check 2026-12-01.** EStR Rz 744: the VAT paid to the tax office is
  an expense when paid under the gross method; under the net method see Q-51.
  Open items: taxed at receipt (§ 19 Abs 2 Z 1 lit b UStG); research agent
  [G].
- **Priority.** C

## 14. Points settled by testing, not by the advisor

These are open in the notes but are for the owner's test transmission or
research, not for the advisor. They are listed so that nothing is lost.

- FinanzOnline: test upload of a U 30 file; menu path; encoding (the XSD and
  BMF sample declare ISO-8859-1, the web-service document asks for UTF-8:
  `docs/REQUIREMENTS_AT.md` 4.4 calls this a contradiction, spike 0004
  reads it as transport UTF-8 versus the embedded file); encoding of a
  quarter in the period fields (inferred: first to last month); the BMF
  checks that need FinanzOnline state.
- `herstellerid` of the web-service login for a project without its own VAT
  ID (`docs/OPEN_QUESTIONS.md` Q1; to the BMF, phase 2).
- Status of the 4,9 % change: the BMF "Versions" document (08.07.2026) calls
  the 124/125 publication preliminary because the law was "noch nicht
  beschlossen" (spike 0004), while § 10 Abs 1a UStG and § 28 Abs 69 UStG
  were read as in force from 2026-07-01 ([V] in `REQUIREMENTS_AT.md` 3.1 and
  spike 0012). The XSD and rules are dated 24.04.2026; re-read the BMF page
  before a release.
- sevdesk API availability and export completeness for the Austrian account
  (`docs/REQUIREMENTS_AT.md` 11, 12 item 14).
- EN 16931:2026 artefacts and migration period; accepted formats for invoices
  to federal agencies; absence of a domestic B2B e-invoicing mandate; scope of
  ViDA for small businesses (`docs/REQUIREMENTS_AT.md` 10, 12 items 15, 16).

## 15. Encoded rules awaiting review

Everything below sits in `packages/country-at/src` with
`reviewedByTaxAdvisor: false`. The citation is the one stored with the rule.
"Question" points to the question above where the rule is put in doubt;
"-" means no source raises a question, so the rule is listed for wholesale
confirmation only. Rules checked by the project at the law text are marked
as in section 1.

### 15.1 Module scope, schemes, form versions

| Rule | Citation as encoded | Question |
|---|---|---|
| The module answers for 2026-01-01 to 2026-12-31 only; other dates are refused | small-business change 2025-01-01 and 4,9 % rate from 2026-07-01 | - |
| Scheme `AT:standard`: charges VAT, may deduct input tax | § 10, § 12 UStG | Q-04 |
| Scheme `AT:small_business`: no VAT charged, no input-tax deduction | § 6 Abs 1 Z 27 UStG | Q-08, Q-41 |
| Small business forces the gross profit method | E 2 (Ausfüllhilfe E 1/E 1a 2025, Version 14.11.2025), Anm. 4 | - |
| Form `AT:E1a` 2026 is `assumed` from the 2025 guide | E 2 (Ausfüllhilfe E 1/E 1a 2025, Version 14.11.2025); no 2026 form published on 2026-11-26 | Q-28 |
| Form `AT:U30` 2026 is `published` | U 30-PDF-2026 (Version 13.03.2026) | Q-15 |

### 15.2 Tax codes and their U 30 lines

| Tax code | Rule | Citation as encoded | Question |
|---|---|---|---|
| `AT:vat.standard` | 20 %; sales: 000 + 022 (base); input tax 060 | § 10 Abs 1 UStG; U 30-PDF-2026 Ziffer 4.1, 4.14, 5.1 | Q-15 |
| `AT:vat.reduced_13` | 13 %; 000 + 006; 060 | § 10 Abs 3 UStG; Ziffer 4.1, 4.17, 5.1 | Q-01, Q-15 |
| `AT:vat.reduced_10` | 10 %; 000 + 029; 060 | § 10 Abs 2 UStG; Ziffer 4.1, 4.16, 5.1 | Q-15 |
| `AT:vat.reduced_4_9` | 4,9 % from 2026-07-01; 000 + 124; 060 | § 10 Abs 1a UStG; Ziffer 4.1, 4.15, 5.1 | Q-05 |
| `AT:vat.special_19` | 19 % (Jungholz, Mittelberg); 000 + 037; 060 | § 10 Abs 4 UStG; Ziffer 4.1, 4.18, 5.1 | - |
| `AT:vat.exempt.small_business` | output, rate 0; lines 000 + 016 | § 6 Abs 1 Z 27 UStG; U 1a Anm. 1, 10; Ziffer 4.1, 4.11 | Q-41 |
| `AT:vat.input.non_deductible` | input, 20 % default, input tax not deductible, no line | § 12 Abs 2 Z 2 lit a und lit b UStG | Q-31 |
| `AT:vat.reverse_charge.foreign_service` | both, 20 %, deductible; tax owed 057, deducted 066, no base line | § 19 Abs 1 zweiter Satz UStG; § 12 Abs 1 Z 3 UStG; U 1a Anm. 19, 30; Ziffer 4.22, 5.5 | Q-06, Q-07, Q-08 |
| `AT:vat.intra_community_acquisition` | both, 20 %, deductible; bases 070 + 072, deduction 065 | Art. 1 Abs. 1 und 2 BMR; Art. 12 Abs. 1 BMR; U 1a Anm. 21, 22, 23, 29; Ziffer 4.26, 4.29, 5.4 | Q-09 |
| `AT:vat.out_of_scope.eu_b2b_service` | output, rate 0, no U 30 line, invoice note "recipient liable" | § 3a Abs 6 UStG; § 11 Abs 1a UStG | Q-10, Q-12, Q-13 |

### 15.3 Tax point, rate date, thresholds, retention

| Rule | Citation as encoded | Question |
|---|---|---|
| Cash basis, sales: tax point = payment date (a refund: the day the money went back) | § 19 Abs 2 Z 1 lit b UStG (Istbesteuerung) | Q-04 |
| Cash basis, purchases: tax point = later of invoice date and payment date; without an invoice date the payment date, flagged `assumed` | § 12 Abs 1 Z 1 lit a und lit b UStG; UStR 2000 Rz 1818 | Q-04 |
| Reverse charge: tax point = last day of the month of the supply; without a supply date, payment date flagged `assumed` | U 1a Anm. 19 | Q-06 |
| Intra-community acquisition: tax point = earlier of invoice date and the 15th of the month after the acquisition; a missing date flagged `assumed` | Art. 19 Abs 2 Z 1 BMR | Q-09 |
| Change of the consideration (negative line) on a reverse-charge purchase or an acquisition: tax point = date of the credit note; without it the payment date, flagged `assumed` | § 16 Abs 1 und 3 UStG; UStR 2000 Rz 2386 | Q-19, Q-37 |
| Negative acquisition base in a period: reported as 0, its tax in line 090, a negative line 065 in 067 (warning) | BMF "Entgeltsänderungen in der Umsatzsteuervoranmeldung" ("analog") | Q-09 |
| Accrual basis (Sollbesteuerung): not supported | - | - |
| Rate date = supply date (payment date flagged `assumed` if missing) | § 28 Abs 69 UStG; BMF-Info Umsatzsteuersenkung auf ausgewählte Nahrungsmittel, Frage 2 | Q-05 |
| Small-business threshold 55 000 Euro, measured by supply date, calendar year | § 6 Abs 1 Z 27 UStG; UStR Rz 995 | Q-41 |
| Tolerance: up to 10 % over (60 500 Euro) still "tolerance"; beyond it "exceeded" | § 6 Abs 1 Z 27 UStG; UStR Rz 996 | Q-41 |
| Retention: seven years from the end of the calendar year the record relates to, for every record type | § 132 Abs 1 BAO | Q-33 |

### 15.4 Chart template: category to E 1a line

Source of each row: E 2 (Ausfüllhilfe E 1/E 1a 2025, Version 14.11.2025), the
note shown, form assumed for 2026 (see Q-28). "Default tax" is a usability
proposal of the project (std = `AT:vat.standard`, nd = non-deductible, - none;
small-business profile: no default expense tax code, income = small-business
code).

| Category | E 1a line | E 2 note | Default tax | Question |
|---|---|---|---|---|
| `revenue_services` | 9040 | 18 | std | Q-24 |
| `revenue_services_109a` | 9050 | 19 | std | - |
| `revenue_other` | 9090 | 23 | std | - |
| `goods_materials` | 9100 | 25 | std | Q-03 |
| `external_services` | 9110 | 26 | std | - |
| `wages` | 9120 | 27 | - | - |
| `depreciation` | 9130 | 28 | - | - |
| `low_value_assets` | 9130 | 28 | std | Q-32 |
| `building_maintenance` | 9150 | 33 | std | - |
| `travel` | 9160 | 34 | std | Q-27 |
| `vehicle_costs` | 9170 | 36 | nd | Q-31 |
| `vehicle_costs_zero_emission` (0 g CO2/km, § 12 Abs 2 Z 2a UStG; cost limits open) | 9170 | 36 | std | Q-31 |
| `rent_leasing` | 9180 | 37 | std | Q-26, Q-29 |
| `commissions` | 9190 | 38 | std | Q-25 |
| `license_fees` | 9190 | 38 | std | Q-25 |
| `advertising` | 9200 | 39 | std | - |
| `hospitality` (deductible cap 50 %, § 20 Abs 1 Z 3 EStG) | 9200 | 39 | none | Q-30 |
| `interest` | 9220 | 45 | - | - |
| `own_social_insurance` | 9225 | 47 | - | - |
| `office_supplies` | 9230 | 53 | std | - |
| `software_subscriptions` | 9230 | 53 | std | Q-25 |
| `telecom` | 9230 | 53 | std | - |
| `insurance` | 9230 | 53 | - | - |
| `professional_services` | 9230 | 53 | std | - |
| `training` | 9230 | 53 | std | - |
| `books_media` | 9230 | 53 | - | - |
| `memberships` | 9230 | 53 | - | - |
| `postage` | 9230 | 53 | std | - |
| `repairs` | 9230 | 53 | std | - |
| `utilities` | 9230 | 53 | std | - |
| `bank_fees` | 9230 | 53 | - | - |
| `other_expenses` | 9230 | 53 | std | - |

System accounts (no form line): bank, cash, VAT payable, input tax (standard
profile only), private withdrawals and contributions, suspense. Line 9280
(non-deductible share of 9200) is derived from the cap, not stored as an
account line. Lines 9093 and 9233 (gross method with net presentation) are
not modelled.

### 15.5 Lines of form U 30

Citation of every row: "U 30-PDF-2026 Ziffer <item>; XSD element KZ<line>",
form version 13.03.2026, XSD "ab 07/2026" of 24.04.2026, checked 2026-11-25.
Kind: base, tax (an amount of tax; inferred, see Q-16), input tax, correction.
Question for the whole table: Q-15, Q-16.

| KZ | Item | Meaning | Kind |
|---|---|---|---|
| 000 | 4.1 | total base of supplies and services incl. advance payments (mandatory, may be 0) | base |
| 001 | 4.2 | self-consumption | base |
| 021 | 4.3 | supplies where the recipient owes the tax (§ 19 Abs 1 zweiter Satz, 1a to 1e) | base |
| 011 | 4.5 | exempt with deduction: exports, § 6 Abs 1 Z 1 iVm § 7 | base |
| 012 | 4.6 | § 6 Abs 1 Z 1 iVm § 8 (Lohnveredelung) | base |
| 015 | 4.7 | § 6 Abs 1 Z 2 bis 6, § 23 Abs 5 | base |
| 017 | 4.8 | Art. 6 Abs 1 (intra-community supplies) | base |
| 018 | 4.9 | Art. 6 Abs 1, new vehicles | base |
| 019 | 4.10 | exempt without deduction: § 6 Abs 1 Z 9 lit a | base |
| 016 | 4.11 | § 6 Abs 1 Z 27 (Kleinunternehmer) | base |
| 020 | 4.12 | other exempt without deduction (with `VST`) | base |
| 022 | 4.14 | 20 % | base |
| 124 | 4.15 | 4,9 % | base |
| 029 | 4.16 | 10 % | base |
| 006 | 4.17 | 13 % | base |
| 037 | 4.18 | 19 % Jungholz, Mittelberg | base |
| 052 | 4.19 | 10 % additional tax, flat-rate farms | base |
| 007 | 4.20 | 7 % additional tax, flat-rate farms | base |
| 056 | 4.21 | tax owed under § 11 Abs 12, 14, § 16 Abs 2, Art. 7 Abs 4 | tax |
| 057 | 4.22 | tax owed under § 19 Abs 1 zweiter Satz, 1c, 1e, Art. 25 Abs 5 | tax |
| 048 | 4.23 | tax owed under § 19 Abs 1a (construction services) | tax |
| 044 | 4.24 | tax owed under § 19 Abs 1b | tax |
| 032 | 4.25 | tax owed under § 19 Abs 1d (scrap, consoles, laptops, ...) | tax |
| 070 | 4.26 | total base of intra-community acquisitions (may be 0) | base |
| 071 | 4.27 | of which exempt under Art. 6 Abs 2 | base |
| 072 | 4.29 | acquisitions at 20 % | base |
| 125 | 4.30 | acquisitions at 4,9 % | base |
| 073 | 4.31 | acquisitions at 10 % | base |
| 008 | 4.32 | acquisitions at 13 % | base |
| 088 | 4.33 | acquisitions at 19 % | base |
| 076 | 4.34 | acquisitions taxed in the destination state (Art. 3 Abs 8) | base |
| 077 | 4.35 | acquisitions deemed taxed domestically (Art. 25 Abs 2) | base |
| 060 | 5.1 | total input tax | input tax |
| 061 | 5.2 | import VAT paid (§ 12 Abs 1 Z 2 lit a) | input tax |
| 083 | 5.3 | import VAT on the tax account (§ 12 Abs 1 Z 2 lit b) | input tax |
| 065 | 5.4 | input tax on intra-community acquisitions | input tax |
| 066 | 5.5 | input tax for the tax owed in 057 | input tax |
| 082 | 5.6 | input tax for 048 | input tax |
| 087 | 5.7 | input tax for 044 | input tax |
| 089 | 5.8 | input tax for 032 | input tax |
| 064 | 5.9 | input tax, intra-community supplies of new vehicles by vehicle suppliers | input tax |
| 062 | 5.10 | of which not deductible, § 12 Abs 3 iVm 4 and 5 | input tax |
| 063 | 5.11 | correction § 12 Abs 10 and 11 (signed) | correction |
| 067 | 5.12 | correction § 16 (signed) | correction |
| 090 | 6 | other corrections (signed) | correction |

Line 095 is not in the XSD; FinanzOnline computes it (Q-17).

### 15.6 U 30 computation and checks

| Rule | Citation or basis | Question |
|---|---|---|
| A rate line with a negative base is written as zero, leaves line 000, and its tax goes to line 090; a negative line 060 becomes line 067 | U 30a 2026 section 3, "Kennzahlen 000, 067 und 090" | Q-18 |
| Tax of a rate line = base x rate, rounded half away from zero | inferred | Q-16 |
| Estimated payable amount (line 095) and its refusal when 063, 067 or 090 is used | inferred | Q-17 |
| Acquisition tax (065) = sum of tax of the acquisition rate lines | U 1a 2025 note 29 (inferred use) | Q-16 |
| BMF validation rules (sum of bases = 000 + 001 - 021 - exempt lines; 066 only with 057 and not higher, likewise 082/048, 087/044, 089/032; 065 and 071 only with 070; 070 >= 071; 020 only with `VST`; 124/125 only from 07/2026; period limits) | BMF "Prüfungen Umsatzsteuervoranmeldung ab 7/2026", Stand 24.04.2026 | - |
| Only periods from 2026-07 can be exported; the period end must be before the current month (applied literally, inferred) | XSD "ab 07/2026"; BMF rules | Section 14 |
| XML: ASCII only, declared ISO-8859-1; quarter = first to last month (inferred); one return per file | XSD and sample XML | Section 14 |

## 16. Questions added on 2026-12-01

Topics of the first user's profile that no question above covers. The
sources were found by a research agent in the full text of the guidelines;
the main session re-read the paragraphs named in "Second check" at the top
and the first lines of EStR Rz 1378, 1657, 3701 and UStR Rz 59, 475.

### Q-53 Usage rights on photographs and films: rate and place of supply

- **Question.** For a photographer with commercial income who is not an
  artist: is the fee for granting usage rights on photographs or films
  taxed at 20 % like the photographic service, also when it is invoiced as a
  separate item? Is the place of supply for both the recipient's seat
  (§ 3a Abs 6 UStG) when the customer is a business abroad?
- **Why it matters.** The first user invoices services and usage rights;
  MARIE's default tax code is 20 % for both, and the code for EU business
  customers is used for both.
- **MARIE assumes.** 20 % and § 3a Abs 6 for both.
- **Relies on.** UStR Rz 1386, 1389 [G] (reduced rate only for rights in
  artistic works granted by the artist); Rz 640r [G] (usage rights to a
  business: place of supply under § 3a Abs 6); § 10 Abs 3 Z 4 UStG [V]. No
  text names photographs.
- **Where from.** Second check 2026-12-01; follows Q-01.
- **Priority.** A

### Q-54 Gewinnfreibetrag in E 1a

- **Question.** How are the basic allowance and the investment-based
  allowance (§ 10 EStG) claimed in E 1a, and may software compute the basic
  allowance by itself? Does the immediate write-off of a low-value asset
  exclude it from the investment-based allowance?
- **Why it matters.** The E 1a report of MARIE ends before the allowance;
  the profit it shows is not the taxable one.
- **MARIE assumes.** Nothing; not encoded.
- **Relies on.** EStR Rz 3701 [G] (no investment needed for profits up to
  33 000 Euro), Rz 3898 [G] (research agent); § 10 EStG not read at RIS [?].
- **Where from.** Second check 2026-12-01.
- **Priority.** C

### Q-55 The proprietor's own business trips

- **Question.** Which amounts may the proprietor deduct for his own
  business trips (daily allowances, overnight stays, mileage allowance for
  a private car), and how is the input tax on them computed (§ 13 UStG)?
  What must a record of a trip contain?
- **Why it matters.** The category `travel` (E 1a 9160) takes booked costs
  only; flat amounts have no receipt and no input-tax rule in MARIE.
- **MARIE assumes.** Nothing; flat amounts are not encoded.
- **Relies on.** EStR Rz 1378 [G] (LStR 2002 Rz 278 to 318 apply to trips of
  the self-employed); § 4 Abs 5 EStG, § 13 UStG and the LStR not read [?].
- **Where from.** Second check 2026-12-01.
- **Priority.** B

### Q-56 Private use of business assets and private shares of costs

- **Question.** How are the private share of the telephone and the private
  use of business assets (camera, drone, car) to be shown: as a reduced
  expense, as a withdrawal, and in the UVA as self-supply (§ 3a Abs 1a,
  § 1 Abs 1 Z 2 lit a UStG)? In which U 30 and E 1a lines?
- **Why it matters.** MARIE has no private share on a category and feeds
  no line for self-supply (U 30 line 001 exists in the table only).
- **MARIE assumes.** Nothing; not encoded.
- **Relies on.** UStR Rz 59, 475 [G]; EStR Rz 1657 [G] (telephone costs are
  deductible to the extent of business use).
- **Where from.** Second check 2026-12-01; Q-31 for the car.
- **Priority.** B

### Q-57 Copies of an invoice

- **Question.** MARIE lets an issued invoice be downloaded and sent again.
  Must every further copy be marked as a duplicate so that no tax is owed a
  second time, also for the same file sent twice by e-mail?
- **Why it matters.** Download and resend exist and are logged; whether the
  copy is marked was not checked for this document.
- **MARIE assumes.** The same file is the same invoice.
- **Relies on.** UStR Rz 1528 [G]: a copy must be marked clearly as
  "Duplikat" or "Zweitschrift" so that no liability arises from showing the
  tax again; § 11 Abs 14 UStG.
- **Where from.** Second check 2026-12-01; follows Q-48.
- **Priority.** B

### Q-58 Flat-rate profit (Basispauschalierung) as an alternative

- **Question.** May the first user use the flat-rate profit calculation of
  § 17 EStG, and what would software have to keep for it (which expenses
  stay deductible next to the flat rate)?
- **Why it matters.** Not built; decides whether E 1a needs a second mode.
- **MARIE assumes.** Nothing.
- **Relies on.** EStR Rz 4100 ff [G] (research agent; limits not re-read).
- **Where from.** Second check 2026-12-01.
- **Priority.** C

## 17. Foreign currency

Asked for [ADR-0026](adr/0026-foreign-currency.md). Checked on 2026-12-01 with the Austrian tax skill: the main session
read § 20 Abs 6, § 11 Abs 1 Z 3 lit f and § 19 Abs 2 Z 1 lit b UStG verbatim
in the RIS, and UStR Rz 696, 1517, 2731 and EStR Rz 671, 2184, 2187 in the
full text (UStR version of 10 December 2025, EStR version of 21 April 2026).
§ 19 EStG was read by a fetch agent only.

### Q-59 The amount on the bank statement as the rate of the day for VAT

- **Question.** A supplier abroad invoices a service in US dollars; the tax
  is owed by the recipient; the card is charged in Euro. May the Euro amount
  of the bank transaction be the tax base (rate of the day proven by a bank
  notice), also when the payment falls in another month than the supply and
  when the bank's rate contains a margin? Or must the base be converted with
  the ECB rate or the monthly average rate at the supply?
- **Why it matters.** Decides whether a document has one Euro amount or two.
- **MARIE assumes.** Nothing built. ADR-0026 proposes the last ECB rate at
  the day of the supply for VAT.
- **Relies on.** § 20 Abs 6 UStG [V]; UStR 2000 Rz 2731 [G]; § 19 Abs 2 Z 1
  lit b UStG [V]. That the moment for the recipient is the supply is
  `[inferred]`.
- **Check 2026-12-01.** Partly. The rate of the day is a right with one
  condition: the single amounts are proven by bank notices or rate slips
  (§ 20 Abs 6 third sentence [V]). The statute does not say of which day;
  the period stays that of the first sentence (supply, or receipt)
  `[inferred]`. So a card charge on the day of the supply is covered by the
  wording; a charge in another month is not answered by it. Nothing found on
  a margin inside the bank's rate: UStR Rz 2731 [G] treats the average rates
  and the ECB rate only and does not mention the rate of the day. The
  question stays, narrowed to: payment on another day than the supply, and
  the margin.
- **Where from.** ADR-0026.
- **Priority.** C

### Q-60 The expense in Euro under the cash basis

- **Question.** Is the expense for a document in a foreign currency the
  Euro amount charged to the account, including a conversion margin inside
  the bank's rate? Is a conversion fee shown separately a bank charge or
  part of the expense of the document?
- **Why it matters.** The amount in E 1a for every such document.
- **MARIE assumes.** Nothing built. ADR-0026 proposes the amount of the bank
  transaction, and a separate fee as an entry of its own.
- **Relies on.** § 19 Abs 1 and 2 EStG [L]; EStR 2000 Rz 671 (version of
  21 April 2026, exact wording, an interpretation aid). No rule naming a
  rate was found `[inferred]`.
- **Check 2026-12-01.** Partly, by analogy. EStR Rz 671 is the only
  paragraph on foreign currency in the part on the cash basis; it gives no
  rate. For acquisition cost, EStR Rz 2184 (written for the balance sheet):
  with advance and cash payments the price is the foreign amount actually
  paid, at the rate of the day of the payment; getting the currency is a
  transaction of its own. EStR Rz 2187: costs of getting the currency (bank
  fees) are not part of the acquisition cost. Both support the proposal;
  that they carry over to a current expense under the cash basis is
  `[inferred]`. The margin inside a rate is not treated. For an asset the
  split matters (the fee is not capitalised); for a current expense only the
  category differs.
- **Where from.** ADR-0026.
- **Priority.** C

### Q-61 Issued invoices in a foreign currency under cash-basis VAT

- **Question.** The Euro tax amount is known only when the customer pays.
  Which sentence on the invoice satisfies the duty to name the conversion
  method, and is the tax then converted with the rate at the day of the
  payment received, or is it the Euro amount that arrives?
- **Why it matters.** Mandatory invoice content; the second slice of
  ADR-0026 waits for it.
- **MARIE assumes.** Nothing built.
- **Relies on.** § 11 Abs 1 Z 3 lit f UStG [V]; § 20 Abs 6 UStG [V].
- **Check 2026-12-01.** Partly. The law asks for the method to be stated
  traceably and gives no wording (§ 11 Abs 1 Z 3 lit f third sentence [V]).
  Under cash-basis VAT the rate is that of the period of the receipt (§ 20
  Abs 6 first sentence [V]); the Euro amount that arrives is the rate of the
  day only with a bank notice (third sentence), as in Q-59. UStR Rz 1517
  [G]: if the invoice has neither the Euro amount nor the method, the
  recipient may still deduct, from the lowest Euro amount the methods give;
  no correction of the invoice is needed. So a missing statement costs the
  customer part of the deduction at most. Open: the wording, and one method
  for the invoice and the return.
- **Where from.** ADR-0026.
- **Priority.** C

## 18. Asset register

### Q-62 Depreciation in the year an asset leaves the business

- **Question.** (a) Does the half-year rule of § 7 Abs 2 EStG also apply in
  the year an asset is sold, scrapped or withdrawn (used more than six
  months of that year → full yearly amount, otherwise half), with the
  remaining value then an expense (E 1a line 9210)? (b) For a car, what does
  "Eine höhere Absetzung ist nur bei Ausscheiden des Fahrzeuges zulässig"
  (§ 8 Abs 6 Z 1) allow beyond that? (c) When an asset is paid in one year
  and put into service in the next, does depreciation start with the
  service date?
- **Why it matters.** ADR-0028 section 4 and section 3 post depreciation
  and the book value of disposed assets by these rules.
- **MARIE assumes.** (a) yes; (b) nothing beyond the remaining value as an
  expense; (c) the service date.
- **Relies on.** § 7 Abs 2 EStG [L] (read at RIS 2026-12-01; silent on the
  year of disposal), § 8 Abs 6 Z 1 EStG [L]; for (a) and (c) [?].
- **Where from.** ADR-0028.
- **Priority.** B

## 19. Tax account and the VAT treatment of the profit

Added 2026-12-05 with ADR-0035. EStR wording read at Linde and in the
Findok PDF of 2009 only.

### Q-63 Change between gross and net method

- **Question.** How is the transition of EStR Rz 760 to 762 to be computed
  in practice (VAT of November and December of a gross year paid in
  January of a net year; invoices of the old year paid after the change)?
- **Why it matters.** MARIE refuses a change of method once anything is
  posted, because it does not compute the transition.
- **MARIE assumes.** No change after the first posting; a change only on
  1 January.
- **Relies on.** EStR 2000 Rz 760 to 762 [L 2009 / S 2025].
- **Priority.** B

### Q-64 A UVA liability paid in January under the gross method

- **Question.** Is the VAT liability of November or December, due on
  15 January or 15 February and paid then, an expense of the earlier year
  as a regularly recurring expense (§ 19 Abs 2 EStG, EStR Rz 4630 f.)?
- **Why it matters.** Under the gross method it moves the expense
  between years.
- **MARIE assumes.** The payment date decides (cash basis). The EStR name
  no VAT payment in Rz 4630 to 4632, and the due date is not the turn of
  the year.
- **Relies on.** § 19 Abs 2 EStG [S]; EStR Rz 4630, 4631 [L 2009]; [?].
- **Priority.** B

### Q-65 Surcharges and interest on the tax account

- **Question.** (a) Which E 1a line takes surcharges and deferral interest
  on VAT (MARIE: 9230)? (b) Is a refund or reduction of such a surcharge
  income or a reduction of the expense? (c) On which day does a set-off
  of a VAT credit against the income-tax prepayment (§ 215 BAO) count as
  paid and received for the cash basis?
- **Why it matters.** ADR-0035 sections 3 and 4.
- **MARIE assumes.** (a) 9230 [uncertain]; (b) a reduction of the
  expense; (c) the day the person enters.
- **Relies on.** EStR Rz 755 [L 2009 / S]; § 215 BAO [S]; (a) to (c) [?].
- **Priority.** C

### Q-66 Imported closed years with VAT payments counted as expense

- **Question.** The old system counted payments on its account 3500
  "bezahlte Umsatzsteuer" as expenses. If a filed year used the net method,
  what is to be done about the difference?
- **Why it matters.** The import shows the difference per year
  (`closed_year_vat_payment_as_expense`) and corrects nothing.
- **MARIE assumes.** Nothing is changed in the import; the person clears
  it with the advisor.
- **Relies on.** EStR Rz 753, 759 [S].
- **Priority.** A (before the first real import)

## 20. The year 2027

Added 2026-12-06 with spike notes 0041. RIS read in the version of
2027-01-01.

### Q-67 VAT returns of 2027 before the U 30 2027 is published

- **Question.** May the monthly returns of 2027 be filed with the
  Kennzahlen of the U 30 2026 and the XML schema "ab 07/2026" as long as
  the BMF has published no U 30 for 2027?
- **Why it matters.** The January return is due on 2027-03-15; the U 30
  of 2026 was published on 13.03.2026 only.
- **MARIE assumes.** Yes: the schema is open-ended and FinanzOnline checks
  the file; the page says that the form is carried over.
- **Relies on.** BMF, UVA XSD "ab 07/2026" [S]; U 30 2027 not found on
  2026-12-05 [S]; the assumption itself [?].
- **Priority.** B


## 21. Vehicle receipts booked at 0 % in the old system

Added 2026-12-06 with the vehicle proposal of the import mapping.

### Q-68 Fuel receipts that show 20 % VAT, booked at 0 %

- **Question.** The owner booked fuel and other car receipts (no 0 g CO2
  car) in the old system at 0 % although the receipt shows 20 % VAT; the
  advisor corrected them. Is taking them over as "input tax not
  deductible, 20 %" with the gross amount unchanged (net and tax split
  off the gross) the same as the advisor's correction? Did the advisor
  change any amount, or the tax code only?
- **Why it matters.** The import proposes this for accounts whose name
  speaks of fuel or vehicles (not insurance or a tax) and leaves each
  such receipt in review with a note.
- **MARIE assumes.** The gross amount is the expense (E 1a line 9170) and
  the non-deductible tax reaches no line of the VAT return, so the
  profit and the returns do not change.
- **Relies on.** § 12 Abs 2 Z 2 lit b UStG [S]; that the tax is part of
  the expense [?].
- **Priority.** A (before the first real import)

## 22. The usual mapping of the old system's built-in accounts

Added 2026-12-06 with the standard table of the import mappings (ADR-0038).

### Q-69 The standard table of sevdesk's Austrian accounts

- **Question.** MARIE proposes, for each built-in account of sevdesk's
  Austrian chart (127 accounts), the usual target in MARIE: an expense
  category of the E 1a, "not an expense" (private, equity, loans,
  income tax) or "VAT paid to the tax office", for some vehicle
  accounts also the tax code "input tax not deductible". Is the table
  (`packages/import-sevdesk/src/standard-accounts-at.data.ts`, one line
  per account) the usual mapping for a sole proprietor under cash-basis
  accounting? Which entries would you change?
- **Why it matters.** People moving from sevdesk confirm checked entries
  in groups; a wrong entry would be taken over by many of them.
- **MARIE assumes.** The account name and its SKR number say enough about
  what was booked on it; the person still confirms every row and can
  change it.
- **Relies on.** The account names of sevdesk's chart and the E 1a
  lines of the country module [?]; no entry was checked at a source.
- **Priority.** B (before other people use the import)


### Q-70 A contract as the invoice of every period (recurring receipts)

- **Question.** A rental, leasing or maintenance contract (or a
  prescription "valid until a new one is issued") shows the VAT and the
  invoice particulars; the single payments have no invoice of their own.
  (a) Is the input tax of each period deductible from this one document
  with the payment, as MARIE reads Rz 1524a and Rz 1557? (b) Which
  particulars of § 11 Abs. 1 UStG 1994 must it hold, and is a contract
  without the recipient's VAT id enough below the limit of that
  paragraph? (c) Does a change of the amount (indexation) or of the tax
  rate need a new document before input tax of the new amount is
  deducted?
- **Why it matters.** MARIE makes the receipts of such a series by
  itself, without a file per period (ADR-0044).
- **MARIE assumes.** Yes to (a); for (c) a new document per change, which
  MARIE asks for with a hint and does not enforce; it does not check the
  particulars of the contract.
- **Relies on.** UStR 2000 Rz 1524a and Rz 1557 (version of 10 December
  2025, read in the text); § 11 Abs. 1 UStG 1994 [?] not read again.
- **Priority.** B (before series without a file per period book input
  tax)


### Q-71 An error found in a booking of a year that is already closed

- **Question.** MARIE keeps cash-basis accounts (§ 4 Abs 3 EStG). An
  error in a booking (a wrong amount, a wrong account, a receipt booked
  twice) is found after the year of that booking is closed and filed.
  (a) May the correction (a reversal and a new booking) be booked in the
  open year, or must the closed year be corrected? (b) If the closed year
  must be corrected: by which route, and with which effect on the income
  tax return already filed? (c) What follows for the VAT of that booking
  when its period was filed: is the correction a change of the
  consideration of the later period or an error of the original one?
- **Why it matters.** MARIE refuses any booking in a closed year, also a
  reversal, and has no command that reopens a year. A person who finds
  such an error has no next step in the program (spike
  [0042](spikes/0042-journal-reverse-notes.md)).
- **MARIE assumes.** Nothing. It only refuses (`period_closed`) and says
  so in the reversal dialog. For a booking in a filed VAT period the
  correction goes through the correction of that period (ADR-0021).
- **Relies on.** Nothing read yet [?].
- **Priority.** B (before the first year is closed in MARIE itself)

### Q-72 Income settled by a document of the payer (credit note, payout statement)

- **Question.** A platform or a customer settles what it owes the
  business by its own document (a payout statement, a credit note in
  place of an invoice), partly in US dollars, and the business issues no
  invoice of its own. (a) When is such a document a credit note of § 11
  Abs 7 and 8 UStG, and does the business then need an invoice or a
  number of its own for the same supply? (b) Is it enough to keep the
  payer's document as the record of the income (§ 132 BAO), without an
  invoice number of the business? (c) If the document shows Austrian tax
  that is wrong: what must the business do (objection under § 11 Abs 7,
  last sentence)? (d) For a payer abroad: which tax treatment and which
  line of the U 30 apply to such payouts, and does a ZM entry follow?
  (e) The document is in a foreign currency and shows Austrian tax, with
  or without the tax amount in Euro: is the tax owed the amount the
  method of § 20 Abs 6 UStG gives at the receipt of the money, or the
  Euro amount stated in the document, and what follows when the stated
  amount is higher?
- **Why it matters.** ADR-0045 stores such a document as an income
  receipt and books it like income without a document; it checks none of
  the conditions and gives the document no invoice number.
- **MARIE assumes.** Nothing about (a) to (d). The person chooses the
  income category and the tax code. For (e): the amount of the method,
  with a warning when the document states another one.
- **Relies on.** § 11 Abs 7 and 8 UStG [L] (RIS, read 2026-12-09); § 132
  Abs 1 BAO [L] (RIS, read 2026-12-09); the UStR were not read [?].
- **Priority.** B (before income receipts are built)

### Q-73 Money received without a supply in return (grant, damages)

- **Question.** The business receives money for which it supplies
  nothing: a genuine grant, damages. (a) Is it right that such money is
  outside the scope of VAT and appears in no line of the U 30, also not
  in line 000? (b) Does it count towards the turnover limit of the small
  business rule (§ 6 Abs 1 Z 27 UStG)? (c) Which signs tell a genuine
  grant from one that is consideration for a supply (to the grantor or
  to a third party)?
- **Why it matters.** An income receipt (ADR-0045) needs a tax code for
  such money; without one a person would choose a rate or a code of
  another case.
- **MARIE assumes.** The code "Nicht steuerbar – kein Leistungsaustausch"
  (`AT:vat.out_of_scope.no_supply`): no tax, no line of the U 30. The
  person decides whether a payment is such a case; MARIE checks nothing.
- **Relies on.** § 1 Abs 1 Z 1 UStG [L] (RIS, read 2026-12-10: only
  supplies "gegen Entgelt" are taxable); that a genuine grant and
  damages are no consideration: `[inferred]`; the UStR were not
  read [?].
- **Priority.** B

### Q-74 Exempt supplies of § 6 Abs 1 UStG: lines, note, precedence, input tax

- **Question.** (a) Is the assignment of exemptions to U 30 lines right:
  export (§ 6 Abs 1 Z 1 iVm § 7) to line 011, processing for export
  (iVm § 8) to 012, Z 2 to 6 to 015, real estate (Z 9 lit a) to 019, and
  the other exemptions without input tax deduction to 020 (with which
  number in the field `VST` when several apply in one period)? (b) Is
  "Für diese Leistung gilt eine Steuerbefreiung nach § 6 Abs. 1 UStG." a
  sufficient note on an invoice (§ 11 Abs 1 Z 3 lit e UStG), or must the
  Ziffer be named? (c) A business with supplies of Z 7 to 26 that is also
  below the limit of Z 27: which exemption applies, and does it matter for
  the invoice, the U 30 and the input tax? (d) Which of the exemptions
  count towards the small-business limit; is the split of the six codes
  (Z 27 leaves out Z 8 lit d and j, Z 9 lit b and d, Z 10 to 15, Z 17 to
  26, Z 28 and auxiliary transactions) right? (e) Expenses that belong
  partly to exempt supplies without input tax deduction: how is the input
  tax excluded or apportioned (§ 12 Abs 3 to 5), and from which size does
  it matter for a sole proprietor?
- **Why it matters.** ADR-0046 gives six codes. A wrong line makes the U 30
  wrong; the note and the precedence decide what an invoice says; MARIE
  does not apportion input tax and hints only.
- **MARIE assumes.** The assignment and split of ADR-0046; the note text
  above; a small business uses its own code; the person excludes input tax
  by choosing "Vorsteuer nicht abziehbar".
- **Relies on.** § 6 Abs 1 and 2, § 11 Abs 1 Z 3 lit e, § 12 Abs 3 to 5
  UStG [L] (RIS, read 2026-12-10); the line texts of the U 30-PDF-2026
  [L]; the UStR were not read [?].
- **Priority.** B

### Q-75 A customer pays more than the invoice says (tip, credit, mistake)

- **Question.** A customer transfers more than the invoice amount.
  (a) The business keeps the excess as a tip: is it consideration for
  the same supply, taxed at its rate, in the month of the receipt, and
  must any document be issued for it? (b) The excess stays as a credit
  for later work and later invoices deduct it: is it taxed at the
  receipt like a payment in advance, at which rate when the later work
  is not known yet, and is a document owed for it (compare Q-52, last
  part)? May a later ordinary invoice deduct it, or must that be a
  final invoice? (c) The excess was a mistake and is paid back: is it
  income and consideration at all between receipt and return? (d) A
  credit that the customer never uses.
- **Why it matters.** ADR-0047: the import takes an overpaid invoice as
  paid and leaves the rest of the bank transaction open; a customer
  credit is planned as income and tax at the receipt, remembered per
  contact and deducted on later invoices.
- **MARIE assumes.** The excess is income with VAT when it arrives (the
  owner's statement, 2026-12-10); the person chooses category and tax
  code; no document is made for it; paying it back books negative income
  and tax on the day of the refund.
- **Relies on.** The owner's statement; for payments in advance the
  sources of ADR-0023; nothing was read at the source for the tip and
  the mistaken payment [?].
- **Priority.** B

### Q-76 An invoice of the old system as the document of an income booked in the new one

- **Question.** An invoice was issued with the old software and is not
  taken over as an invoice of the new one (issued in a closed year and
  paid after the switch, a number the new system cannot take, a partial
  or final invoice). The new system keeps its PDF as the document of the
  income and books income and VAT at the payment (Istbesteuerung, cash
  basis). (a) Is that enough as the record of the income, with the
  invoice itself kept in the sealed export of the old system? (b) For an
  invoice partly paid before the switch only the rest is booked: is
  anything else owed? (c) For a final invoice only what is still paid is
  booked, the advances were taxed at their receipt: correct?
- **Why it matters.** ADR-0045, "An issued invoice of the old system as
  an income receipt": the person may bring such an invoice in as an
  income receipt in review; without it the income is booked at the bank
  transaction without a document.
- **MARIE assumes.** Yes to (a) to (c); nothing is booked by the import,
  the person chooses category and tax code and books with the payment.
- **Relies on.** No source was read for this [?]; the tax point at the
  receipt follows the sources of the tax profile (§ 17 UStG).
- **Priority.** B

### Q-77 One purchase with a private part; one transfer to the tax office for several taxes

- **Question.** (a) One shop receipt paid from the business account holds
  positions for the business and positions for the household. Is it right
  to book the business positions as an expense with their input tax and
  the amount of the private positions as a withdrawal of money, with no
  expense and no input tax for them? Is the one document enough for the
  business part although it shows the private positions too? (b) One
  transfer to the tax office pays VAT and income tax and the old system
  booked a late-payment surcharge on the same account as the tax: must
  the surcharge be taken apart afterwards for the years taken over?
- **Why it matters.** ADR-0049: the import from the old system books
  both vouchers this way and does not recognise surcharges.
- **MARIE assumes.** Yes to (a). For (b): the surcharge stays in the part
  of its line until a person corrects it.
- **Relies on.** § 20 Abs 1 Z 6 EStG and § 214 Abs 4 BAO as read for
  ADR-0035 and ADR-0040; for (a) nothing was read at the source [?]
  (§ 4, § 20 Abs 1 Z 1 and Z 2 lit a EStG, § 12 Abs 1 Z 1 UStG are where
  to look).
- **Priority.** B

## 23. The year-end (ADR-0051)

Sources and quotes: [spike notes 0043](spikes/0043-year-end-notes.md).

### Q-78 E 1a under the gross method: net presentation and the tax that is not deductible

- **Question.** MARIE shows a year under the gross method in the net
  presentation of the E 1a: income and expenses net, VAT received in
  line 9093, VAT paid on purchases in 9233, payments to the tax office in
  9230, credits in 9090. (a) Is that presentation right for a cash-basis
  taxpayer who books net amounts and VAT lines? (b) Input tax that is not
  deductible (a car, for example) is booked as part of the cost and so
  stands in the line of the cost, not in 9233: is that acceptable? (c)
  Tax owed as the recipient (reverse charge, acquisitions) is left out of
  9093 and 9233 where it is deducted in the same return, and since
  2026-12-30 also where it is not (it counts in 9230 when it is paid):
  right? (d)
  Late-payment surcharges on VAT are in 9230: right?
- **Why it matters.** The E 1a report (ADR-0051 section 1) is built that
  way; the sum is the same either way, the lines differ.
- **MARIE assumes.** Yes to all four.
- **Relies on.** E 2 2025 note 24 [L] (read by the main session): "Die
  vereinnahmte USt wird in Kennzahl 9093, die verausgabte (abzugsfähige
  oder nicht abzugsfähige) USt in Kennzahl 9233 eingetragen. Die
  USt-Zahllast wird in Kennzahl 9230, eine allfällige USt-Gutschrift in
  Kennzahl 9090 eingetragen."
- **Priority.** A (before the first E 1a is typed from MARIE)

### Q-79 Which income counts for the turnover limits

- **Question.** The monitors (small-business limit of § 6 Abs 1 Z 27
  UStG, the return period of § 21 Abs 2 UStG, the cash register of
  § 131b BAO, bookkeeping of § 189 UGB) count issued invoices and income
  receipts by the day of the supply. (a) Income settled by a document of
  the payer (payout statement, credit note): by which day and with which
  amount? (b) Does the sale of a fixed asset count as an auxiliary
  transaction for the small-business limit? (c) Are the 15 000 and
  7 500 Euro of § 131b BAO net or gross amounts? (d) Which turnover
  decides the return period in the first year of a business?
- **Why it matters.** ADR-0051 section 4; the monitors say what they do
  not know.
- **MARIE assumes.** (a) the service date on the receipt, else its
  document date; (b) it counts (the safe side); (c) net; (d) nothing.
- **Relies on.** UStR Rz 995, 996, 2751 [G]; § 131b BAO [L]; (b), (c),
  (d) not found [?].
- **Priority.** B

### Q-80 The private share of telephone, internet and similar costs: income tax and input tax

- **Question.** A cost that serves the business and the household
  (telephone, internet) is booked with a private share. MARIE splits the
  receipt line when it is booked: the business part is the expense with
  its input tax, the private part goes to the private account with no
  input tax. (a) Is the split of the input tax at booking right for such
  running costs (§ 12 Abs 2 Z 1 UStG, second alternative), or must the
  input tax be deducted in full and the private use be taxed? (b) Is an
  estimated share enough, and what must be kept as its proof? (c) Where
  does the reduced expense show in the E 1a: is the line simply lower, or
  is a correction line needed (9290)?
- **Why it matters.** ADR-0051 section 3. Replaces the part of Q-56 that
  concerns costs; the private use and withdrawal of an asset stay Q-56.
- **MARIE assumes.** (a) the split; (b) an estimate the person types,
  with a note; (c) the line is lower (E 2 note 17.3, first way).
- **Relies on.** EStR Rz 480, 1657, 1564, 4110 [G]; § 12 Abs 2 Z 1 UStG,
  UStR Rz 1902 [G] (a computer as the example; no Rz names telephone or
  internet [?]).
- **Priority.** A (before slice 3 is used with real receipts)

### Q-81 The recapitulative statement: period of a service invoiced in advance, cancellations

- **Question.** MARIE lists services to EU businesses for the statement
  by the day the service was performed (the service date of the invoice,
  else its issue date). (a) An invoice issued and paid before the
  service: in which period is it reported? (b) A cancellation or a
  reduction in a later period: is the earlier statement corrected or is
  the later period reduced? (c) A recipient whose VAT id was not valid
  on the day of the supply: what is reported?
- **Why it matters.** ADR-0051 section 5.
- **MARIE assumes.** (a) the period of the service date; (b) the
  cancellation reduces the period of the original invoice, and the list
  says that the earlier statement must be corrected; (c) nothing is
  checked, the row is listed.
- **Relies on.** Art 21 Abs 3, 6 to 8 UStG (Anhang Binnenmarkt) [L]:
  services in the period they were performed, a correction within one
  month; UStR Rz 4171 [G].
- **Priority.** B

### Q-82 Intra-Community supplies of goods: the small business, the place of delivery, the period

- **Question.** (a) A small business (§ 6 Abs 1 Z 27 UStG) that sells
  goods to a business in another member state: is that an
  intra-Community supply (Art 6, 7 UStG) to be reported in the
  recapitulative statement, or a supply exempt under Z 27 that is not
  reported? (b) MARIE keeps no delivery address: is the buyer's country
  acceptable as the country of delivery on the e-invoice, and which proof
  of the transport must be kept (Art 7 Abs 3)? (c) Goods are reported in
  the period of the invoice, at the latest the period of the month after
  the supply: confirmed?
- **Why it matters.** ADR-0051 slice 5: the tax code
  `AT:vat.exempt.intra_community_supply` is not offered to a small
  business, and the list follows (c).
- **MARIE assumes.** (a) not an intra-Community supply; (b) yes, the
  proof is outside MARIE; (c) yes.
- **Relies on.** Art 6 Abs 1, Art 7, Art 11, Art 21 Abs 7 UStG (Anhang
  Binnenmarkt), read at RIS on 2026-12-12 [L]; (a) not found [?].
- **Priority.** B


### Q-83 A payment that differs from the invoice by a few cents

- **Case.** The bank debits 2 cents more (or less) than the invoice states: a rounding of the supplier or of a card
  scheme, a cash rounding abroad. MARIE books the difference as its own line without input tax on a category the person
  chooses (ADR-0020, "As built (2026-12-22)").
- **Question.** Is the difference an expense of its own (which category, Kennzahl 9230?) or part of the cost of the
  purchase? Does a payment below the invoice by a rounding change the input tax (§ 16 UStG 1994), or only a real
  reduction of the consideration?
- **Read 2026-12-21.** § 19 Abs 2 EStG 1988 (expenses in the year paid) and § 12 Abs 1 Z 1 lit a UStG 1994 (input tax as
  shown in the invoice), both at RIS. No statement on small differences was found; § 16 UStG and the guidelines were not
  read for it.

### Q-84 A supplier of another member state that charges VAT on goods

- **Case.** A business in Austria with full input tax deduction buys goods from a business in another member state, which sends them to Austria. The
  invoice shows VAT (the supplier's or the Austrian rate) and no VAT id of the buyer. MARIE books it with the code without input tax
  (`AT:vat.input.none`): the gross amount is the expense, nothing stands in the U 30.
- **Question.** Is the purchase an intra-Community acquisition all the same, to be declared with its input tax, although the
  invoice shows VAT? What is its tax base then: the net or the gross amount of the invoice? Does it matter whether the seller treated the sale as a
  distance sale to a consumer and charged Austrian VAT? Is a corrected invoice needed before the expense is booked?
- **Read 2026-12-26.** § 12 Abs 1 Z 1 lit a UStG 1994 at RIS: input tax from supplies "im Inland" only. UStR 2000 (version December 2025):
  Rz 1824 (VAT shown wrongly is not deductible), Rz 3583 and 3591 (the acquisition from a business of another member state). Not reviewed by a
  tax advisor.

### Q-85 An asset that is returned to the supplier

- **Case.** A camera is bought, capitalised and sent back; the supplier pays the price back, in the same year or in a later one, after
  depreciation was posted.
- **Question.** (a) Is there no depreciation for the year of the return, or half or all of it as for a sale (Q-62 a)? The profit of the year is
  the same, the lines 9130 and 9210 differ. (b) Is depreciation of earlier years made good in the year of the return, by the refund that is
  higher than the remaining value, and are the earlier returns left as they were? (c) Does the refund belong in line 9210 as a
  negative amount, or in the income lines? (d) What happens to an investment allowance or an investment-based profit allowance
  claimed for the asset?
- **MARIE assumes.** (a) none; (b) yes; (c) a negative expense on 9210; (d) nothing, it does not know them. `[uncertain]`
- **Read 2026-12-26.** EStR 2000 Rz 1058 (an expense that is undone or paid back leads to income), Rz 2190 f. (price reductions lower the
  acquisition cost), § 16 UStG 1994 and UStR 2000 Rz 2382 and 2387b (a supply that is undone: input tax corrected). No statement
  on the depreciation of a returned asset was found; (d) was not read.

### Q-86 The tax keys of the booking file for RZL

- **Case.** MARIE writes the entries of a period for the import of RZL and sets key, code and special code itself (ADR-0080; the table is in
  `packages/country-at/src/rzl.ts`).
- **Question.** (a) Is the table right, above all for income without VAT: export 1/2, small business 1/2/22, exempt without
  deduction 1/2/13, supply in the EU 2/2, service in the EU 3/2, and for owed tax: foreign service 20/1/5, acquisition 20/3? (b) How should
  owed tax be written when there is no input tax deduction, and when it falls due before the payment? MARIE leaves both
  out and lists them. (c) Should a purchase without deductible input tax be written gross without a key, as MARIE does?
- **Read 2026-12-30.** RZL, "RZL FIBU Import Schnittstelle", state November 2026, chapters 2.2.2 and 2.3. Not reviewed by a tax advisor.
