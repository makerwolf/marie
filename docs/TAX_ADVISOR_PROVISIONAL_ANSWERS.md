# Provisional answers to the questions for the tax advisor

Date: 2026-12-17. Answers to [TAX_ADVISOR_QUESTIONS.md](TAX_ADVISOR_QUESTIONS.md),
found by research in the sources. **No tax advisor has read them. They are no
tax advice**, every rule of the Austrian module stays
`reviewedByTaxAdvisor: false`, and no question is closed by this document.

## How the answers came about

- Sources: UStG 1994 and EStG 1988 as of 2026-12-09 (RIS), UStR 2000 idF
  10.12.2025, EStR 2000 idF 21.04.2026, LStR 2002 idF 18.12.2025, BMF forms and
  their guides (U 30, U 30a, U 1a, E 1a, E 1a-K, E 2), BAO, UGB and the
  Binnenmarktregelung at RIS. The BAO was partly read through a tool that
  summarises.
- Four research agents wrote them. `[read]` means that the agent opened the
  passage for this answer, `[not read]` that it did not.
- The main session read at the source: § 12 Abs 2, § 17, § 19 UStG; § 6 Abs 1
  Z 27 UStG (the auxiliary transactions); UStR Rz 995, 1523, 1528, 1533,
  1819a, 1875, 1902, 1903, 1985; E 2-2025 note 24; the BMF note
  "Entgeltsänderungen in der Umsatzsteuervoranmeldung". Where it corrected or
  completed an answer, a line "Main session" says so. The rest was not checked
  a second time.
- "MARIE" says whether the program does what the answer says. Most agents
  judged this by the question text, not by the code.

## Where MARIE differs from the sources

Found or confirmed on 2026-12-17. The rows Q-18, Q-06 (d), Q-31, Q-80 and Q-78 (b) were built on 2026-12-18; the
rest is unchanged in the program.

| Question | What the sources say | What MARIE does | Checked by the main session |
|---|---|---|---|
| Q-18, Q-17 | a negative input tax goes into line 067 of the U 30 as a **positive** amount (BMF example 2.2) | wrote it negative, so the amount payable came out too low; **fixed 2026-12-18** | source and code |
| Q-06 (d) | a foreign supplier paid before the month of the supply: the tax arises in the month of payment (§ 19 Abs 2 Z 1 lit b UStG) | always took the month of the supply; **fixed 2026-12-18** (a payment in an earlier month takes the end of its own month) | source and code |
| Q-31 | zero-emission car: full deduction up to 40 000 Euro, with self-supply up to 80 000, none above (UStR Rz 1985) | knew no limit; **built 2026-12-18** (limits by the stated acquisition cost of the vehicle; the self-supply is named, not booked) | source |
| Q-80 | a split of the input tax must be notified to the tax office in writing by the end of the year (§ 12 Abs 2 Z 1 lit b UStG) | splits; names the notice at the switch and in the booking dialog since 2026-12-18 (writes none, keeps no record of it) | source |
| Q-78 (b) | gross method: input tax that is not deductible goes into line 9233 of the E 1a (E 2 note 24) | left it in the line of the cost (same profit); **fixed 2026-12-18** | source |
| Q-79 (b) | the sale of a fixed asset does not count for the small-business limit | counts it and says so | source and code |
| Q-30 | business meals: full input tax with proof of the advertising purpose, none without (UStR Rz 1925 to 1927) | offers no default tax code | no |
| Q-57 | a copy of an invoice must be marked as a duplicate (UStR Rz 1528) | sends the same file again unmarked | source |
| Q-48 | a corrected invoice must refer to the original one, and its delivery must be provable (UStR Rz 1533); no source lets it keep the number | an optional policy keeps the number | source |
| Q-81 (b) | no source for the period of a later cancellation in the recapitulative statement | reduces the original period | no |
| Q-24 | E 2 note 18.2 speaks of revenue "im Inland" for line 9040; foreign revenue could belong in 9090 | 9040; same profit | no |

Q-71 (an error in a closed year) has no way forward in MARIE; the answer names
the routes the law knows.

## What no source settled

Send these first: Q-71 (route and deadlines for a closed year), Q-48 (same
number on a corrected invoice), Q-36 (section 3.1.3.3 of the decree on cash
registers was not read), Q-50 and Q-49 (day of payment for the VAT at a set-off
or a card payment), Q-07 (reverse charge under the gross method), Q-20 (how a
corrected UVA is marked), Q-22 (a return without a result above 55 000 Euro),
Q-24 and Q-25 (E 1a line of foreign revenue and of software), Q-67 (the U 30 of
2027), Q-81 (b) and (c), Q-75 (b) and (d).

## 3. Classification and bookkeeping basics

### Q-01 Income type of a photographer, and the artist rules
- **Provisional answer.** Classification is a question of fact. The guideline lists a photographer as "idR Gewerbebetrieb, in Ausnahmefällen künstlerische Tätigkeit". An artist (13 %, § 10 Abs 3 Z 4 UStG) is someone with "persönliche eigenschöpferische Tätigkeit in einem umfassenden (anerkannten) Kunstfach"; the way of design decides, not the person's title. So MARIE's planning assumption (commercial, 20 %) is consistent with the rule, and the owner's decision not to use the artist rules is possible. Cash-basis VAT holds either way: § 17 Abs 1 (freiberuflich) or, for commercial income, § 17 Abs 2 Z 1 (not buchführungspflichtig); it ends with the start of the bookkeeping duty (§ 17 Abs 3), and the Finanzamt allows Sollbesteuerung on request.
- **Basis.** § 10 Abs 3 Z 4 UStG 1994 (13 %, "Umsätze aus der Tätigkeit als Künstler") [read]; § 17 Abs 1 to 3 UStG [read]; § 22 Z 1 lit a EStG 1988 [read]; EStR Rz 5237, 5238 (artist, design principles) [read]; EStR ABC entry "Fotograf" (two places, near Rz 5417 and in 16.2) [read]; UStR Rz 1386, 1387, 1389 (idF 10.12.2025) [read].
- **Confidence.** medium (the rule is clear, whether this person is an artist is a fact).
- **MARIE.** agrees. A note: the default of cash-basis VAT rests on § 17 Abs 2 Z 1 for commercial income, so it must end when a bookkeeping duty starts (see Q-02); the tax code can be set per item, which suits artists.
- **Stays for the advisor.** Whether the owner's work meets the artist test (case-by-case), nothing more.

### Q-02 Bookkeeping thresholds
- **Provisional answer.** (a) The question names the wrong norm. § 125 BAO reaches only agriculture/forestry and the "wirtschaftlicher Geschäftsbetrieb" (700 000 Euro in two consecutive years). A sole trader with commercial income falls under § 189 Abs 1 Z 3 UGB: more than 700 000 Euro Umsatzerlöse per Betrieb; the effects start in the second following year if exceeded in two consecutive years (§ 189 Abs 2 Z 1). (b) § 189 Abs 4 UGB excludes "Angehörige der freien Berufe"; the term follows the Verkehrsauffassung and does not coincide with § 22 Z 1 EStG (Rz 430h). A photographer is not named there. (c) Turnover = Umsatzerlöse (§ 232 UGB), not the § 125 BAO turnover; no own-consumption, no sales of fixed assets (Rz 430l).
- **Basis.** § 125 Abs 1, 2 BAO [read, RIS]; § 189 Abs 1 Z 3, Abs 2 Z 1, Abs 4 UGB (RIS, in force since 19.02.2026) [read]; EStR Rz 430g, 430h, 430l [read]. The RIS text shows 700 000 Euro; a raise to 1 000 000 is announced only (BMF press release of 2026-04-16, cited in `monitors.ts`).
- **Confidence.** high for the norms and the numbers; medium for the person (the Freiberufler test is open).
- **MARIE.** agrees with the plan (warning near the limit); the monitor of ADR-0051 already follows § 189 UGB.
- **Stays for the advisor.** Whether the owner counts as "Angehöriger der freien Berufe" under the UGB.

### Q-03 Goods-received book
- **Provisional answer.** No, for a service-only business. § 127 BAO binds "gewerbliche Unternehmer" (and releases those who must keep books or do so voluntarily); § 128 BAO lists only goods bought "zur gewerblichen Weiterveräußerung" (also after processing). Services and usage rights are no such goods.
- **Basis.** §§ 127, 128 BAO [read, RIS].
- **Confidence.** high for a profile with no goods; medium for the edge (prints or albums handed over as part of the service: "nach vorheriger Bearbeitung ... Weiterveräußerung" might reach resale of bought prints). Not decided by the source.
- **MARIE.** agrees (no function).
- **Stays for the advisor.** Only the print/album edge, if the owner ever buys goods for resale.

## 4. VAT timing and rates

### Q-04 Cash-basis VAT: tax and input tax
- **Provisional answer.** (a) Output tax: end of the month in which the payment is received (§ 19 Abs 2 Z 1 lit b, also for advance payments). (b) Input tax from an ordinary invoice needs the invoice and, for an Istbesteuerer, also the payment (§ 12 Abs 1 Z 1 lit a); it belongs to the period in which both conditions are met, so the later of the two. A payment before the supply: deductible once invoice and payment exist (lit b). Partial payments give a proportional deduction (the amount paid including tax is split; Rz 1819a example: pay 1 000 of 1 200, deduction at most 166,67). (c) Exceptions: previous year's turnover over 2 000 000 Euro, utilities (§ 17 Abs 1 second sentence), Überrechnung under § 215 Abs 4 BAO. The date of the invoice counts, not the date of receipt (Rz 1816; a late-arriving invoice may be taken in the period of receipt only in a narrow case at year end).
- **Basis.** § 12 Abs 1 Z 1 lit a, b UStG [read]; § 17 Abs 1, 2 UStG [read]; § 19 Abs 2 Z 1 lit b UStG [read]; UStR Rz 1816, 1818, 1819, 1819a [read].
- **Confidence.** high.
- **MARIE.** agrees (later of invoice date and payment date, without an invoice date the payment date, flagged). Not modelled: the 2 000 000 Euro and Überrechnung exceptions and the proportional deduction for part payments (check that a part payment deducts only its share of tax).
- **Stays for the advisor.** A confirmation; whether the flagged fallback (payment date without an invoice date) is acceptable.

### Q-05 Which date decides the rate at a change of rates
- **Provisional answer.** The rate follows the date of the supply ("Umsätze ..., die nach dem 30. Juni 2026 ausgeführt werden", § 28 Abs 69); the payment date decides the period only. (a) Buyer's side: the source says nothing. Input tax is limited to the tax "gesondert ausgewiesen" in the invoice (§ 12 Abs 1 Z 1 lit a), so the buyer deducts what the supplier's prepayment invoice shows when paid (lit b); the supplier must correct that invoice and tax at the supplier's side (Rz 1476), and a changed invoice amount leads to a correction under § 16 Abs 1 in the period of the change. This is an inference. (b) Continuing services: Rz 2619 says services that give rise to successive payments count as performed at the end of the period to which the payments relate (written for Sollbesteuerung, EuGH baumgarten); by analogy a period spanning the change would be treated at its end, but the source does not say so for the rate. (c) No source for the one-month look-back; it is a MARIE heuristic.
- **Basis.** § 28 Abs 69 UStG [read]; § 12 Abs 1 Z 1 lit a, b [read]; § 16 Abs 1 [read]; UStR Rz 1476 (supplier's prepayments), Rz 2619 [read].
- **Confidence.** high for the main line; low for (a); medium-low for (b); none for (c).
- **MARIE.** agrees on the main line; (a) to (c) unsourced. The 20 % of the first user does not change.
- **Stays for the advisor.** (a) buyer's input tax on a prepayment at the old rate; (b) periods spanning 2026-07-01.

## 5. Reverse charge and EU transactions

### Q-06 Reverse charge on purchased foreign services
- **Provisional answer.** (a) Yes. Under § 19 Abs 1 second sentence the recipient owes the tax if the supplier has no business or participating establishment in Austria and the recipient is a business. For these cases the tax arises at the end of the month in which the service was performed, also for an Istbesteuerer, and a later invoice does not move it ("ausgenommen in den Fällen des § 19 Abs. 1 zweiter Satz"). (b) Yes: deduction in the same period, independent of payment (Rz 1875; no proper invoice needed, Rz 1876). (c) Same for EU and third-country suppliers (the wording says "im Inland weder ... noch Betriebsstätte"); only where the place of supply is in Austria. (d) Prepayment: the first sentence of lit b makes the tax arise at the end of the month in which the consideration is received; the special rule (end of month of the supply) is only for "vereinbarte, im Zeitpunkt der Leistungserbringung noch nicht vereinnahmte" amounts. So a payment before the month of the supply moves the tax (and, by Rz 1875 "zum selben Zeitpunkt", the deduction) to the month of payment. For construction services Rz 2602h confirms deduction on payment; for other services the same follows by analogy.
- **Basis.** § 19 Abs 1 and Abs 2 Z 1 lit b UStG [read] (the question and earlier notes name lit a or b; the current text of lit b holds the rule for Istbesteuerer); § 12 Abs 1 Z 3 UStG [read]; UStR Rz 1875, 1876, 2602h [read]; U 1a 2025 note 19 ("entsteht ... generell mit Ablauf des Kalendermonates, in dem die Leistung ausgeführt wurde"; no deduction if the recipient has no full right) [read].
- **Confidence.** high for (a) to (c); medium-high for (d) (wording of lit b, no example).
- **MARIE.** agrees for (a) to (c). For (d) differs if MARIE uses the end of the month of the supply for a payment made earlier: the tax and deduction go to the earlier payment month. Without a right to deduct (unechte Befreiung, Kleinunternehmer) line 066 must not be filled.
- **Stays for the advisor.** (d) a confirmation.
- **Main session, 2026-12-17.** (d) read in the law: lit b lets the tax of the recipient arise with the supply only for consideration "im Zeitpunkt der Leistungserbringung noch nicht vereinnahmte"; the first sentence (month of receipt) holds for the rest. `taxPointDate` in `packages/country-at/src/index.ts` takes the end of the month of the supply whatever the payment date: differs.

### Q-07 Reverse-charge purchases in the profit calculation
- **Provisional answer.** Net method: the VAT is "durchlaufender Posten"; all income and expenses are shown net, amounts resulting from the settlement with the tax office are left out (Rz 753, 759); the expense is the net amount paid to the supplier. Where the tax has no pass-through character (no right to deduct) it is an expense (Rz 757), and non-deductible input tax on fixed assets is part of the cost (Rz 737, 756). Gross method: the guideline speaks of tax "in Rechnung gestellt" (Rz 745); for a reverse charge nothing is invoiced. Inference: the tax owed is part of the payable balance and the deducted tax is a credit in the same return, so income and expense net to nil and the expense is again the net amount. No source speaks of reverse charge in the gross method.
- **Basis.** § 4 Abs 3 EStG (durchlaufender Posten, third sentence) [not read; cited by Rz 753]; EStR Rz 737, 745, 753, 756, 757, 759 [read]; E 2 note 18.3/18.4 and the BMF form aid [not read].
- **Confidence.** high for net; low for gross.
- **MARIE.** agrees for net. Since 2026-12-30 (ADR-0070) tax owed as the recipient is no expense of the line under the gross method; without a deduction it counts with the payment to the tax office (Rz 745). Until then: for gross, MARIE (net plus tax of the line) is right only if the tax shows as expense and an equal deduction shows as income; if it adds the tax to the expense alone, it overstates the expense. Check this in the gross view.
- **Stays for the advisor.** The gross method for reverse charge.

### Q-08 Reverse-charge tax owed by a Kleinunternehmer
- **Provisional answer.** The tax is owed by the Kleinunternehmer (a Kleinunternehmer who owes tax by transfer of liability must pay and file for it, Rz 2807 footnote, Rz 994) and the tax point is the same (§ 19 Abs 2, no distinction). Input tax is excluded: the supplies are exempt under § 6 Abs 1 Z 27 and § 12 Abs 3 Z 1 and 2 excludes tax on services used for exempt supplies; the exceptions in lit a to c do not name Z 27. That the tax is then part of the cost follows from Rz 757 (tax without pass-through character is an expense) but no source says it for this case. The Kleinunternehmer limit is 55 000 Euro (not 35 000); tax owed by transfer of liability does not count towards the limit (Rz 1002/1003 text, old version: same wording, idF until 2024).
- **Basis.** § 6 Abs 1 Z 27, § 12 Abs 1 Z 3, § 12 Abs 3, § 19 Abs 1, 2 UStG [read]; UStR Rz 994, 1002 (the passage on limit and transfer, partly old version), Rz 2807 [read]; EStR Rz 757 [read].
- **Confidence.** high for "owed, not deducted"; low for "part of the cost".
- **MARIE.** agrees.
- **Main session, 2026-12-30.** The day: § 19 Abs 2 EStG counts an expense when it is paid. MARIE takes the payment of the purchase (net method) in place of the payment to the tax office; no source says so.
- **Stays for the advisor.** Cost treatment in the profit calculation, and the day.

### Q-09 Tax point and lines of intra-community acquisitions
- **Provisional answer.** The tax arises "mit Ausstellung der Rechnung, spätestens jedoch am 15. Tag des dem Erwerb folgenden Kalendermonates" (Art 19 Abs 2 Z 1 BMR). That is the earlier of the invoice date and the 15th of the next month; a payment date is irrelevant. The input tax is deductible next to § 12 Abs 1 Z 1 and 2 (Art 12 Abs 1 Z 1), without a payment condition. Credit notes: the BMF note says changes of the consideration go into line 000 and the corresponding lines; a negative base is entered as 0 and the negative amount as a correction (067 for input tax, 090 for tax owed); changes for acquisitions (070 to 075) "sind analog darzustellen!" The note itself has no example for acquisitions. Services are not acquisitions (goods only).
- **Basis.** Art 19 Abs 2 Z 1, Art 12 Abs 1 Z 1, Art 1 Abs 1, 2, Art 4 Abs 3 BMR (RIS 10004929) [read]; BMF note "Entgeltsänderungen in der Umsatzsteuervoranmeldung" [read]; U 1a 2025 note 1 (acquisitions go to 070, not 000) [read]. Art 4 Abs 3 only extends § 4 Abs 9; I found no passage extending § 16 to acquisitions (the wording of § 16 Abs 1 names "§ 1 Abs 1 Z 1 und 2").
- **Confidence.** high for the tax point; medium for credit notes (administrative note, analogy).
- **MARIE.** agrees (earlier of invoice date and the 15th; "analog" handling with 0/090/067).
- **Stays for the advisor.** The "analog" treatment of credit notes for acquisitions and the period of the correction.

### Q-10 Services to EU business customers
- **Provisional answer.** (a) Place of supply is the recipient's seat (§ 3a Abs 6). The supply is in no line of the U 30: "Nicht steuerbare Umsätze (z.B. Umsätze, deren Leistungsort im Ausland liegt), sind weder unter der Kennzahl 000 noch unter der Kennzahl 021 einzutragen" (U 1a note 3); such services go "nur in der ZM" (Rz 2687, 4166). (b) The invoice carries the recipient's UID and a reference to the recipient's liability, without a separate tax line (§ 11 Abs 1a first sentence, applied also to supplies in the rest of the Community). The wording of the reference is not prescribed. (c) The invoice must be issued by the 15th day of the month after the supply (§ 11 Abs 1 Z 2, Rz 1501a, also example 1); a small-amount invoice (§ 11 Abs 6) is not possible. If the customer settles by credit note the duty falls away.
- **Basis.** § 3a Abs 6, § 11 Abs 1 Z 2, Z 3 and Abs 1a UStG [read]; UStR Rz 1501a, 2687, 4166 [read]; U 1a 2025 note 3 [read].
- **Confidence.** high.
- **MARIE.** agrees. "Note text not written yet": a plain reference to the recipient's liability (e.g. "Reverse charge – tax liability of the recipient") with the recipient's UID is enough by the wording.
- **Stays for the advisor.** Nothing but the choice of the note's words.

### Q-11 Customers outside the EU
- **Provisional answer.** (a) Place of supply is the recipient's seat (§ 3a Abs 6, no EU restriction). (b) Not taxable in Austria, so in neither line 000 nor 021 (U 1a note 3 names "Leistungsort im Ausland"); no ZM (it covers services whose tax the recipient owes under Art 196 of the VAT Directive, i.e. rest of the Community). (c) Invoice: an invoice under the UStG is required (§ 11 Abs 1 Z 2, last paragraph: service in the third country to a business) but the 15th-day deadline does not apply (Rz 1501a, bullet two and example 2); the contents of § 11 Abs 1 Z 3 apply. § 11 Abs 1a, the UID and the liability note, is written for the rest of the Community only, so a note is not required by the wording; a hint is optional.
- **Basis.** § 3a Abs 6, § 11 Abs 1 Z 2, 3, Abs 1a UStG [read]; UStR Rz 1501a [read]; U 1a 2025 note 3 [read]; UStR Rz 4154 (ZM scope) [read].
- **Confidence.** high for (a), (c); medium-high for (b) (U 1a names the principle; no text names third-country customers).
- **MARIE.** agrees (no special code needed beyond one that is out of scope with no U 30 line and no ZM); nothing built.
- **Stays for the advisor.** Nothing but a confirmation; whether a note is advisable.

### Q-12 Zusammenfassende Meldung
- **Provisional answer.** Reportable: intra-community supplies of goods and services taxable in another member state where the recipient owes the tax under Art 196 of the Directive (Art 21 Abs 3 BMR, Rz 4154). Period: month or quarter following the UVA period; filing by the end of the month after the period; periods may not be combined (Rz 4186). The service goes into the period of its performance (Rz 4193). No empty report unless the authority asks (Rz 4155). Each recipient: UID and the sum of the bases (Rz 4166).
- **Basis.** Art 21 Abs 3, 4, 6 BMR (RIS) [read]; UStR Rz 4154, 4155, 4166, 4186, 4193 [read].
- **Confidence.** high.
- **MARIE.** agrees (selection by the code `eu_b2b_service`); periods and due dates then follow the UVA period: a later build needs the quarter/month from the tax profile.
- **Stays for the advisor.** Confirmation.

### Q-13 EN 16931 VAT category on outgoing invoices
- **Provisional answer.** (a) S for a sale at a rate. (b) For a small-business invoice a tax-exempt category: E with an exemption reason, or O; the source does not decide it. (c) For a service to an EU business with the recipient's liability: AE (reverse charge). The Austrian law demands the recipient's UID on that invoice (§ 11 Abs 1a), and the Peppol rule BR-O-02 forbids seller, representative and buyer VAT identifiers on lines coded O, so O is out; K is for intra-community supplies (goods), with the buyer's VAT id. For AE, BR-AE-02 requires seller and buyer identifiers; VATEX-EU-AE pairs with AE. The Austrian assignment itself is not found in an Austrian source.
- **Basis.** § 11 Abs 1a UStG [read]; Peppol BIS Billing 3.0 rules BR-O-02, BR-AE-02, BR-IC-02 and the code pairing VATEX-EU-AE with AE, VATEX-EU-IC with K, VATEX-EU-O with O, VATEX-EU-G with G (docs.peppol.eu) [read]; EN 16931 itself and ebInterface [not read].
- **Confidence.** medium for (c); low for (b).
- **MARIE.** agrees (the sample uses AE).
- **Stays for the advisor.** Not a tax question; a confirmation from the recipient's side or the e-invoice authority only if a validation fails.

### Q-14 Goods supplies abroad and import VAT
- **Provisional answer.** Export (line 011): the supplier or an agent ships to the third country, or a foreign buyer does, with proof in the books and an export proof (§ 7 Abs 1, 4, 5 UStG; the proof may follow within six months if the exemption is claimed earlier; shipping documents, forwarder certificate or customs exit certificate). Intra-community supply (line 017): shipped to another member state, buyer is a business or legal person, acquisition taxable there, buyer's UID from another member state, and the filed ZM (Art 7 Abs 1 Z 1 to 5 BMR; Art 6 Abs 1 withdraws the exemption if the supplier knew or should have known of VAT fraud). Both give full input tax deduction (U 1a note 4: "echte Steuerbefreiung"). Import VAT: line 061 for the import VAT paid to customs; line 083 for the amount booked on the Finanzamt account instead (§ 12 Abs 1 Z 2 lit a, b; U 1a notes 27, 28).
- **Basis.** § 7 Abs 1, 4, 5, § 12 Abs 1 Z 2 UStG [read]; Art 6 Abs 1, Art 7 Abs 1 BMR [read]; U 1a 2025 notes 4, 27, 28 [read]. The rest of § 7 Abs 5 (customs certificate) was only read in part.
- **Confidence.** high for the list; the first user supplies no goods.
- **MARIE.** nothing built; the list in the question lacks the ZM condition (Art 7 Abs 1 Z 5) and the "proof in the books" condition.
- **Stays for the advisor.** Nothing now; priority C.

## 6. UVA lines, periods, corrections

### Q-15 Mapping of tax codes to U 30 lines
- **Provisional answer.** The mapping is consistent with the form. Domestic sales: base in 000 and in the rate line (022 for 20 %), input tax in 060. Reverse charge as recipient (services of a foreign supplier): tax in 057, deduction in 066, no base line, because the form has only a "Steuerschuld" line (item 4.22) and 066 is the matching input tax (item 5.5). Small business: 000 and 016. Service to an EU business: no line in the U 30; it goes to the ZM only.
- **Basis.** U 30-PDF-2026 items 4.1, 4.11, 4.14, 4.22, 5.1, 5.5 [read]; U 1a-2025 notes 1, 25, 30 [read]; UStR Rz 2687 (last paragraph: such services are "weder in die Umsatzsteuervoranmeldung (U 30) noch in die ... U 1 aufzunehmen, sondern nur in der ZM"), Rz 4166 [read]. Not read: the 016 rule of § 6 Abs 1 Z 27 UStG itself.
- **Confidence.** high for the EU service (Rz 2687 states it), high for 057/066 (form layout), medium for "no other line needed" (depends on the owner's cases, not checkable from sources).
- **MARIE.** agrees.
- **Stays for the advisor.** A confirmation; and whether line 021 or other lines come up for a case the first user does not have today.

### Q-16 Tax lines versus base lines; rounding
- **Provisional answer.** (a) Yes: on the form the rate lines have a base column (the tax column is computed by FinanzOnline), and 056, 057, 048, 044, 032 are single "Steuerschuld" lines; 065 is "Summe der Erwerbsteuerbeträge". (b) The sources have no rounding rule for the UVA. The only text, UStR Rz 1516, says the tax must be "genau berechnet" and has no special rounding rules (it is about invoices). Per document line half away from zero to the cent is MARIE's own choice; nothing contradicts it, nothing supports it.
- **Basis.** U 30-PDF-2026 items 4.14 to 4.25 [read]; U 1a-2025 note 29 [read]; UStR Rz 1516 [read]; XSD amounts with two decimals [read].
- **Confidence.** high for (a); low for (b) (no source found).
- **MARIE.** agrees on (a); (b) nothing in the sources either way.
- **Stays for the advisor.** (b) only: rounding of the tax per line, per invoice or per period, and any rounding difference against the FinanzOnline result.

### Q-17 Amount payable (095) and the correction lines
- **Provisional answer.** The formula structure is legal: tax of the period minus deductible input tax (§ 21 Abs 1 refers to § 20 Abs 1 and 2 and § 16). 062 reduces the deductible input tax (it names the part of 060 to 089 that belongs to exempt-without-deduction supplies). The form has no line for 095 or for the total input tax (5.13); FinanzOnline computes them. The sign of 063 and 067 is not stated in words. The BMF example shows 067 with the opposite sign to 090 (see Q-18), so the direction is open.
- **Basis.** § 20 Abs 2 Z 1 and § 21 Abs 1 UStG [read]; U 1a-2025 notes 32, 33, 34 [read]; U 30-PDF-2026 items 5.10 to 5.13, 7 and footnote 2 [read].
- **Confidence.** medium for the formula and 062; low for the signs of 063/067/090 and for rounding.
- **MARIE.** agrees on the formula; the estimate refusing when 063, 067 or 090 are used is the right caution, since the signs are not settled.
- **Stays for the advisor.** The sign convention of 063 and 067 (confirm with the real FinanzOnline result of a test return).
- **Main session, 2026-12-17.** The signs can be read from the BMF note "Entgeltsänderungen", example 2.2: line 082 has the fixed sign "-", line 048 the fixed sign "+", and the same reduction is entered as 067 = +1 000 and 090 = -1 000. So all signs point towards the amount payable: a positive 067 raises it (less input tax), a negative 090 lowers it. Line 063 stands beside 067 on the form; no example was found for it.

### Q-18 Negative base on a rate line
- **Provisional answer.** Yes. The BMF note and U 30a say: a negative base is entered as 0 in that line and the negative amount is entered as a correction of the tax, in 090 for output tax and in 067 for input tax. Line 000 keeps the change but only up to the existing base: in the BMF example 000 falls by 18 000 although the 10 % line had a correction of 15 000 on a base of 10 000 (000 = 200 000 - 8 000 - 10 000), and 090 = -500 (5 000 x 10 %). This matches MARIE's rule "000 reduced only up to the existing bases".
  Open: sign of 067. In the BMF example for a recipient of construction services, 090 is -1 000 and 067 is +1 000 for the same case ("-(2.000 - [15.000 * 20%]) = 1.000"). The two net to zero only if 067 positive means a reduction of the deductible input tax. MARIE keeps the computed sign, so it would write 067 = -1 000 (negative).
- **Basis.** U 30a-2026 section 3 [read]; BMF note "Entgeltsänderungen" examples 1 and 2.2 [read]; U 1a-2025 notes 34, 35 [read].
- **Confidence.** high for the zero rule and for 000; medium for 090's sign (natural sign, one example); low for the sign of 067.
- **MARIE.** agrees on the rule and on 000 and 090; probably differs on the sign of 067 (compare `form.ts` lines 98 to 121 and `u30.ts` correction067): per the BMF example a negative input tax would be entered as a positive 067. What would have to change: the sign of 067 when it comes from a negative 060 or 065, after a test transmission confirms it.
- **Stays for the advisor.** The sign of 067 (and 063), and for acquisitions (the note says "analog", without an example).
- **Main session, 2026-12-17.** Read in the BMF note: the sign of 067 is not open. MARIE moves a negative 060 or 065 into 067 with its negative sign (`applyFormRules` in `packages/country-at/src/uva/form.ts`, `deriveU30Lines` in `u30.ts`), which lowers the amount payable where it must raise it. This is a fault, met only when the input tax of a whole period is negative. Until it is fixed, such a return must be corrected by hand.

### Q-19 Correcting a filed UVA; credit notes and errors
- **Provisional answer.** Two cases. A change of the consideration (credit note, discount, uncollectable debt) is corrected in the period in which the change occurs, not in the original period; an omitted correction cannot be made up later. U 30a adds "ohne Unterscheidung zwischen laufendem oder vorangegangenem Voranmeldungszeitraum". Real errors are corrected in the original period; the law has a correction only as UVA filed by the due date, after that the tax office may assess (§ 21 Abs 3). The UStR do not say how the taxpayer corrects after the due date. Inference (not stated): such an error ends up in the annual return (§ 21 Abs 4), which covers all periods of the year.
- **Basis.** § 16 Abs 1 last sentence UStG: "Die Berichtigungen sind für den Veranlagungszeitraum vorzunehmen, in dem die Änderung des Entgeltes eingetreten ist" [read]; § 16 Abs 3, § 21 Abs 1, 3, 4 [read]; UStR Rz 2386 (with VwGH 27.9.2024, Ra 2023/15/0075) [read]; U 30a-2026 section 3 [read]. BAO routes (§ 201, § 303) [not read].
- **Confidence.** high for credit notes; medium for the error route (inference).
- **MARIE.** agrees (ADR-0021).
- **Stays for the advisor.** The route for an error found after the due date (corrected UVA, annual return, or voluntary disclosure under FinStrG).

### Q-20 What identifies a UVA; how a correction is marked
- **Provisional answer.** The sources give no identifier beyond tax number and period. The XML schema has no correction flag; its only flags are ARE (use the surplus for debts) and REPO (copies of invoices). The paper form U 30 has a field "Berichtigte Umsatzsteuervoranmeldung". How a second upload for the same period is treated in FinanzOnline is not documented in the local BMF documents.
- **Basis.** XSD U30 07/2026 (elements ARE, REPO, KUNDENINFO) [read]; U 30-PDF-2026 heading [read]; BMF "Allgemeines" and "Prüfungen" 07/2026 contain nothing on corrections [read, grep].
- **Confidence.** low (no source found for the correction route).
- **MARIE.** agrees (date and free reference, no flag); nothing contradicts it.
- **Stays for the advisor.** What FinanzOnline does with a second transmission for the same period and whether the transmission confirmation is the proof to keep.

### Q-21 Change of filing frequency during the year
- **Provisional answer.** No change within a year. The quarter applies if the previous year's turnover did not exceed 100 000 Euro; the monthly period can be chosen by timely filing for the first month, "mit Wirkung für den ganzen Veranlagungszeitraum". So a submitted month and a quarter cannot legitimately overlap for the same year (new businesses: first-year rule, Rz 2777). A taxpayer who need not file can choose monthly by paying on time (Rz 2776).
- **Basis.** § 21 Abs 2 UStG [read]; UStR Rz 2776 [read]; Rz 2777 [read, first lines].
- **Confidence.** high.
- **MARIE.** agrees.
- **Stays for the advisor.** A confirmation; the edge case of a period that straddles the start of the business.

### Q-22 Return with all lines at zero
- **Provisional answer.** If the result is neither a payment nor a surplus, UStR Rz 2759 says "Keine Verpflichtung zur Erstellung einer UVA", and § 21 Abs 1 UStG has the same exception for the internal statement. Rz 2751 and U 30a say that above 55 000 Euro previous-year turnover there is a duty to file. The two are not reconciled in the text. Filing a zero UVA (000 = 0) is not forbidden. For the first user (outgoing EU services only in a period) the safe reading is to file or to keep an internal statement; which of the two is required is open.
- **Basis.** § 21 Abs 1 UStG (sentence on the internal statement "es sei denn, es ergibt sich ... weder eine Vorauszahlung noch ein Überschuss") [read]; UStR Rz 2751, 2759 [read]; U 30a-2026 section 1 [read].
- **Confidence.** medium (guidelines contradict in tone, not in letter: Rz 2759 speaks of preparing, Rz 2751 of filing).
- **MARIE.** agrees (a filing like any other).
- **Stays for the advisor.** Whether Rz 2759 frees a taxpayer over 55 000 Euro from filing a period without a payment or surplus.

### Q-23 Entries without tax fields and the lock
- **Provisional answer.** The sources do not define a "lock"; it is MARIE's design. The tax is computed from the turnover and input tax of the period (§ 20 Abs 1, 2 UStG), so an entry without tax lines changes no UVA figure and does not need to be locked for the UVA. Inference only.
- **Basis.** § 20 Abs 1, 2 UStG [read]; no source on locks.
- **Confidence.** low to medium (inference).
- **MARIE.** agrees.
- **Stays for the advisor.** Nothing but a confirmation.

## 7. E 1a categories and lines

### Q-24 Revenue from EU and non-EU customers in E 1a line 9040
- **Provisional answer.** Not settled. E 2 note 18.2 says that cash-basis taxpayers enter "im Inland erzielte (zugeflossene) Umsatzerlöse" in 9040; note 23.3 makes 9090 the residual line ("Summe aller ... Betriebseinnahmen mit Ausnahme der in den Kennzahlen 9040, 9050 und 9060"). Read literally, foreign revenue would go to 9090. The E 1a form itself names 9040 "Waren-/Leistungserlöse" without "Inland" and note 18.1 (for balance-sheet taxpayers) does not say "im Inland". The profit is the same either way, and the E 1a-K limit adds 9040 + 9050 + 9090, so only the line differs. MARIE's choice is 9040.
- **Basis.** E 2-2025 notes 18.1, 18.2, 18.5, 23.3 [read]; E 1a-PDF-2025 lines 18, 23 [read]; E 1a-K conditions [read].
- **Confidence.** low (the wording leans to 9090 for foreign revenue; the form to 9040).
- **MARIE.** agrees with the form, differs from the literal guide; a switch would mean a revenue category for foreign customers mapped to 9090.
- **Stays for the advisor.** Which line for revenue from EU and third-country customers.

### Q-25 Software subscriptions and licence fees: 9230 or 9190
- **Provisional answer.** Not settled. 9190 is "Provisionen an Dritte, Lizenzgebühren" (EKR 754 to 757, 748 to 749); 9230 is the residual of all operating expenses not named in earlier lines. The guide does not mention software or cloud services anywhere. A rental-like cloud or SaaS fee is arguably a service in 9230; a licence for a right (for example a licence for photos) is a licence fee in 9190. 9210 is only "Buchwert abgegangener Anlagen" (note 40, EKR 782); extraordinary depreciation goes to 9130.
- **Basis.** E 2-2025 notes 38, 40, 53 [read]; E 1a-PDF-2025 [read]; grep for "Software" in E 2: only in a list of industry codes [read].
- **Confidence.** low for software (no source), high for the wording of 9190 and 9210.
- **MARIE.** agrees (software 9230, licence fees 9190); the split is MARIE's judgement.
- **Stays for the advisor.** Where software and cloud subscriptions go.

### Q-26 Equipment rental (studio, lighting)
- **Provisional answer.** Probably 9180: rent, lease and leasing of movable and immovable assets; the guide does not name equipment, but the prepayment rule in EStR Rz 1387 treats movable and immovable assets, leasing and tenant-paid operating costs alike. Careful: E 2 note 37 says "Nicht hier einzutragen sind Aufwendungen/Ausgaben für Beheizung, Beleuchtung, für die Reinigung gemieteter Räume sowie Betriebskosten" (they go to 9230); so a studio invoice with operating costs is split.
- **Basis.** E 2-2025 note 37 [read]; EStR Rz 1387 [read].
- **Confidence.** medium.
- **MARIE.** agrees for the rent; nothing built for the split of operating costs on a rent receipt (the category maps whole receipts to 9180).
- **Stays for the advisor.** Equipment rental in 9180 and whether operating costs are separated.

### Q-27 Year-end amounts without a category (9165, 9215, 9217)
- **Provisional answer.** Yes for 9215 and 9217: they are flat amounts for a full year (300 and 1 200 Euro), pro-rated by month, with conditions on the person's facts (no other room available; other active income above 13 308 Euro for the small one; no working-room deduction at the same time). 9165 is different: 50 % of the real cost of a transferable-excluded weekly, monthly or annual pass, so it needs the booked cost and a statement that the pass was also used for business trips.
- **Basis.** E 2-2025 notes 35, 42 (and 44) [read, 44 not fully]; E 1a-PDF-2025 [read].
- **Confidence.** high for the amounts and the conditions of 9215; medium for 9217 (read in part).
- **MARIE.** agrees (form engine, not a category); 9165 needs the cost, so a category or a marker for the pass cost would be needed once the form engine does it.
- **Stays for the advisor.** Nothing but a confirmation.

### Q-28 E 1a for 2026; the short form E 1a-K
- **Provisional answer.** (a) Cannot be answered: no 2026 E 1a or E 2 was found (a guessed BMF URL returned 404; the project's note says "not published" as of 2026-12-01). (b) E 1a-K may be used if profit is by a complete cash-basis calculation or a flat rate and the sum of 9040, 9050 and 9090 did not exceed 55 000 Euro (VAT net method) or 66 000 Euro (gross method), plus seven more conditions (no sale or closure, no investment-related profit allowance, no foreign capital income and so on). XML transmission of E 1a-K is not mentioned in the form; it says submission by FinanzOnline.
- **Basis.** E 1a-K-PDF-2025 points 1 to 8 [read]; no 2026 form [read: not found].
- **Confidence.** high for the 2025 limit; low for 2026.
- **MARIE.** agrees (2025 numbers assumed for 2026; E 1a only). A first user above 55 000 Euro cannot use E 1a-K.
- **Stays for the advisor.** Whether the 2026 line numbers are unchanged (to be checked against the 2026 form when published).

### Q-29 Recurring payments around the year end; prepayments
- **Provisional answer.** (a) "Kurze Zeit" means up to 15 days. Conditions: recurring at least three times at equal or nearly equal intervals; due at the start or end of the year they belong to but paid a few days before or after; a payment made at its due date in the other year is not covered. (b) § 4 Abs 6 EStG is the rule for the profit calculation (§ 19 Abs 3 only for Werbungskosten). Prepayments of consulting, guarantee, rental, trustee, brokerage, distribution and administration costs, and borrowing costs, must be spread evenly over the period unless they cover only the current and the following year. The list is exhaustive.
- **Basis.** § 19 Abs 1 Z 1, Abs 3, § 4 Abs 6 EStG [read]; EStR Rz 4630, 4631, 4632, 1381, 1382, 1396, 4628 [read].
- **Confidence.** high.
- **MARIE.** agrees (payment date with override); the 15 days and the spreading are not encoded.
- **Stays for the advisor.** A confirmation.

## 8. Deductibility and fixed assets

### Q-30 Business meals: income tax and input tax
- **Provisional answer.** (a) Yes. Under the version of § 20 Abs 1 Z 3 EStG of 1.1.1995, which UStR Rz 1925 applies, such expenses are either deductible in full (they serve advertising, business reason far outweighs) or excluded in full for input tax. With proof: full input tax and half the expense for income tax. Without proof: no input tax and no deduction. (b) Proof is needed for each expense (Rz 4823): which transaction was concluded or seriously sought; plausibility under § 138 BAO is not enough. (c) No evidence: no input tax (Rz 1926: no deduction where the exclusion is certain at purchase); Rz 1927 gives the full deduction with self-supply when the purpose is open. (d) Other partly deductible expenses: § 12 Abs 2 Z 2 lit a excludes input tax where the cost is "überwiegend" non-deductible; so it is all or nothing by whether more than half is non-deductible (inference; Rz 1985 applies the same idea to cars above 80 000 Euro).
- **Basis.** § 20 Abs 1 Z 3 EStG [read]; § 12 Abs 2 Z 2 lit a UStG [read]; UStR Rz 1925 to 1927 [read]; EStR Rz 4823 [read]; E 2-2025 note 39 [read].
- **Confidence.** high for (a) to (c); medium for (d).
- **MARIE.** agrees on the 50 % cap; differs only in that the template offers no default tax code: the guidelines give the rule (deductible with proof, none without), so a default "no input tax" for a receipt without proof, and the standard code with proof, could be encoded.
- **Stays for the advisor.** Which default the template should offer when evidence is missing.

### Q-31 Non-deductible input tax: cars; presentation in E 1a
- **Provisional answer.** (a) Input tax on passenger cars, combination cars and motorcycles (purchase, rental, operation) is excluded (lit b), except driving-school, demonstration and resale vehicles and vehicles used at least 80 % for passenger transport or rental. Exception § 12 Abs 2 Z 2a: vehicles with 0 g CO2/km (also motorcycles, e-bikes with motors; not hybrids) follow the general rules; lit a stays untouched. Per Rz 1985: acquisition cost up to 40 000 Euro, full deduction; above 40 000 up to 80 000 Euro, the deduction stays but self-supply tax applies on the excess (Rz 59); above 80 000 Euro, no deduction (lit a; VwGH 19.5.2020, Ra 2018/13/0091). The 40 000 Euro in Rz 1985 are gross in its example (45 000 incl. VAT, excess 5 000). The income-tax limit is also gross (EStR Rz 4771) but converted to 33 333,33 Euro net where input tax is deductible. Mixing the two would be wrong. (b) Yes, it is part of the cost: on capitalised assets (EStR Rz 737), and for current expenses E 2 note 18.4 says that where the VAT has no pass-through character (example: operating a car) it is deducted as an expense when paid; so it is inside the category amount. (c) The law ties the exclusion to the vehicle, not to a rate; a reduced rate can occur (for example a service at 10 %), so the code can carry its own rate. That MARIE uses one rate per code is its own design.
- **Basis.** § 12 Abs 2 Z 2 lit a, b, Z 2a UStG [read]; UStR Rz 1984, 1985 [read]; EStR Rz 737, 4771 [read]; E 2-2025 note 18.4 [read]; BGBl. II 466/2004 [not read]. Leasing under Z 2a: not settled by the text I read.
- **Confidence.** high for (a) and (b); medium for (c).
- **MARIE.** differs: the category `vehicle_costs_zero_emission` knows no 40 000 / 80 000 Euro limits (full deduction up to 40 000, deduction plus self-supply up to 80 000, none above). What would have to change: a cost limit with the gross figure of Rz 1985 and the self-supply entry.
- **Stays for the advisor.** Leasing and rental of zero-emission cars against the limits; self-supply base.
- **Main session, 2026-12-17.** Rz 1985 read; the figures are right. The law itself has no Euro limits: they follow from § 12 Abs 2 Z 2 lit a (more than half not deductible) and the decree BGBl. II 466/2004.

### Q-32 Low-value assets: net or gross
- **Provisional answer.** The 1 000 Euro limit is measured on the acquisition or production cost. Deductible input tax is not part of the cost (so the limit is net); non-deductible input tax is part of the cost (so the limit is gross for such a taxpayer or such an asset). The choice is per asset and per year. Private use does not reduce the cost; it counts as a withdrawal. Assets destined for paid use by others (rental) are excluded.
- **Basis.** § 13 EStG [read]; EStR Rz 737, 740, 3894, 3895, 3897 [read].
- **Confidence.** high.
- **MARIE.** agrees.
- **Stays for the advisor.** A confirmation.

## 9. Retention, integrity, cash

### Q-33 Retention: start and length
- **Provisional answer.** Seven years. The period runs for receipts "vom Schluß des Kalenderjahres, auf das sie sich beziehen" (not from the document date or the payment day); for books and records from the end of the year of the entry. It lasts longer while it matters for a pending tax proceeding. 22 years for records on property under § 6 Abs 1 Z 9 lit a UStG, 12 years for the transfer cases under § 15c WGG. The law does not ask for a "legal hold": it says "as long as of significance for pending proceedings", so deletion must simply wait (MARIE deletes nothing).
- **Basis.** § 132 Abs 1 BAO [read, RIS, current version]; § 18 Abs 10 UStG 1994 [read, 22 and 12 years]; § 11 Abs 2 UStG (copies of invoices seven years) [read]; UStR Rz 1569 (also 12 years for property outside the 1. StabG 2012; "Rz 1569" wording differs a little from the UStG text) [read].
- **Confidence.** high (wording settles start and length); medium for how to read "auf das sie sich beziehen" for a receipt paid in another year (the supply year is the natural reading; MARIE's latest-date rule is on the safe side).
- **MARIE.** agrees (end of year plus seven, moved later when another date gives a later result).
- **Stays for the advisor.** Only a confirmation of which year a receipt "relates to" if supply and payment year differ.

### Q-34 Scanned or received documents as the original
- **Provisional answer.** (a) Yes in principle: § 132 Abs 2 BAO allows keeping books, records and the vouchers belonging to them on data media if full, orderly, same-content and original-faithful reproduction is guaranteed for the whole retention period; where a document exists only as data, original-faithful reproduction is not needed. UStR Rz 1566 names three ways to secure unchangeability: technical (WORM and the like), technical plus organisational (an audit-proof archive that allows no intervention by the keeper), or an internal control procedure with a reliable audit trail between invoice and supply (Rz 1564f: invoice matched with order, bank statement, etc.). MARIE's write-once store with hash and the invoice -> payment -> entry link fits the third way; self-hosting is not addressed anywhere, the test is the same. (b) Non-invoice receipts: § 132 Abs 1 and 2 speak of "Belege, Geschäftspapiere und sonstige Unterlagen" generally, so the same rule applies; no separate guideline. (c) A derived file (converted format): "aus den aufbewahrten Daten zweifelsfrei hervorgehen, dass ... keine inhaltlichen Änderungen erfolgt sind" (Rz 1570). The original received file stays, so a derived file added later is fine if linked by hash. (d) What to record about arrival (channel, who, when): no legal list; the audit trail of Rz 1564f is the measure.
- **Basis.** § 132 Abs 1, 2 BAO [read]; UStR Rz 1566, 1564f, 1570 [read]; § 11 Abs 2 UStG (copy kept seven years; § 132 Abs 2 BAO applies to copies) [read]; WKO [not read].
- **Confidence.** medium (invoices: wording of the guideline; other receipts and self-hosting: inference).
- **MARIE.** agrees; keep not telling users that paper may be destroyed until the advisor confirms the self-hosted setup, or say it with the three conditions of Rz 1566 named. Paper originals that matter outside tax law (contracts, guarantees) are not covered by this answer.
- **Stays for the advisor.** Self-hosted software with a privileged database user as "audit-proof archive" (route 2) versus route 3 (control procedure): which one the office accepts.

### Q-35 Integrity of the records (§ 131 BAO)
- **Provisional answer.** § 131 Abs 1 Z 6 lit b BAO says that on data media entries "sollen ... nicht in einer Weise verändert werden können, dass der ursprüngliche Inhalt nicht mehr ersichtlich ist"; Abs 2 asks for clear links between entries and between entries and vouchers and traceable sums; Abs 3 for reproduction at any time during the retention period. Reversal instead of edit, the hash-chained log, gapless numbers and receipt links match these points. Beyond that no text asks for an exported chain head, a certification or a "GoBD"; none was found in the BAO, UStR or EStR (grep for GoBD and certification of bookkeeping software: no hit; only cash registers have a technical regime, RKSV). Legal effect: records that follow §§ 131 and 131b BAO are presumed correct (§ 163 Abs 1 BAO).
- **Basis.** § 131 Abs 1 Z 6, Abs 2, Abs 3 BAO [read]; § 163 Abs 1 BAO [read, opening words]; UStR Rz 1566 [read]; absence of any GoBD-like text in UStR/EStR [grep, absence of evidence].
- **Confidence.** medium (the wording is soft: "sollen"; sufficiency of tamper evidence for a self-hoster with database rights is judgement).
- **MARIE.** agrees.
- **Stays for the advisor.** Whether a periodically exported chain head is wanted in practice by an audit; otherwise nothing.

### Q-36 Cash payments and the cash-register rules
- **Provisional answer.** (a) The duty to record cash takings with an electronic system (§ 131b Abs 1 Z 1, 2 BAO) applies only when the business turnover is 15 000 Euro or more a year and its Barumsätze exceed 7 500 Euro a year; Barumsatz includes payment by bank or credit card (Z 3). Payment by bank transfer is not a Barumsatz. Whether MARIE is such a system depends on the function: the RKSV defines a Registrierkasse as any electronic data processing system that "elektronische Aufzeichnungen zur Losungsermittlung und Dokumentation von einzelnen Barumsätzen erstellt" (including server-based systems). A program that only books what the bank statement shows is not that; a program in which a person records, at the moment of sale, a cash or on-site card payment (receipt or invoice plus cash button) can be. So "MARIE is not a cash register" is no safe statement; it holds only for the way it is used. (b) For rare small cash payments of an owner under the thresholds: no register, but every cash transaction must be recorded individually (§ 131 Abs 1 Z 2 lit c: "alle Bargeschäfte einzeln festhalten") and a receipt must be given for each cash or card payment (§ 132a BAO, from 1.10.2026 also electronic; the duty is not limited to payments recorded in a register).
- **Basis.** § 131b Abs 1 Z 1 to 3 BAO [read, RIS page showed "Fassung vom 01.04.2017"; recheck for later amendments]; § 131 Abs 1 Z 2 lit c BAO [read]; § 132a Abs 1 BAO (valid from 1.10.2026) [read, summary]; RKSV § 3 Z 21 [read, 2017 consolidated text; a 2026 draft exists, not read]; Erlass section 3.1.3.3 (BMF-AV 175/2026) on invoicing programs [not read: Findok not reachable; only secondary news pages on the 29.09.2026 update, which say nothing on 3.1.3.3].
- **Confidence.** medium for (b) and the thresholds; low for whether an invoicing function that books "paid in cash" is an "electronic recording system" (no source read).
- **MARIE.** partly differs: "MARIE is not a cash register" should be rephrased as "MARIE does not take cash at the till; do not use the cash method to record point-of-sale takings". The planned monitor of 15 000 / 7 500 Euro is on the right limits. Question for the code: does a person ever record a cash or card payment of a customer on the spot (invoice marked paid in cash)? That is the only case of risk.
- **Stays for the advisor.** Section 3.1.3.3 of the Erlass (not read here) and whether the owner's rare cash cases need a receipt beyond the invoice.

## 10. Booking incoming receipts

### Q-37 Credit notes and refunds received
- **Provisional answer.** VAT: a change of the consideration is corrected "für den Veranlagungszeitraum ..., in dem die Änderung des Entgeltes eingetreten ist" (§ 16 Abs 1 last sentence); a missed correction cannot be caught up in a later period (Rz 2386). Booking as the reverse of the expense, dated at the change (refund or settlement), fits. If the original invoice was never paid, an Istbesteuerer deducted nothing (§ 12 Abs 1 Z 1 lit a second sentence), so there is nothing to correct and the credit note is handled in the calculation of the period (Rz 2387, by inference). Set-off against another invoice: no source; by analogy to EStR Rz 1026 (set-off flows at the time it takes effect) the day of the set-off is the day of the change. Income tax: the repayment of an operating expense "führt zu Einnahmen" (EStR Rz 1058), in the year of repayment.
- **Basis.** § 16 Abs 1 UStG [read]; UStR Rz 2386, 2387 [read]; UStG § 12 Abs 1 Z 1 lit a [read]; EStR Rz 1058, 1026 [read].
- **Confidence.** high for the period rule; medium for unpaid invoices and set-off (inference).
- **MARIE.** agrees on dating. Small point: EStR Rz 1058 calls the refund an income; booking it as negative expense gives the same profit but may put it on another line of the E 1a (not checked which).
- **Stays for the advisor.** Whether a refund is shown as negative expense or as income in the E 1a; the set-off case.

### Q-38 Payment date of a receipt paid by card or in cash
- **Provisional answer.** Not the document date. Cash: the day it is handed over. Credit card: the outflow happens at the debit of the payer's account, not at the card swipe (EStR Rz 4624, VwGH 26.3.2025, Ro 2021/13/0003). A debit card or a transfer: the day the account is debited (inference; Rz 4625 accepts the value date for transfers). VAT: § 12 Abs 1 Z 1 lit a second sentence needs that "die Zahlung geleistet worden ist" but no guideline text says when a card payment counts as paid; by analogy to the income-tax rule it is the debit.
- **Basis.** EStR Rz 4624, 4625 [read]; § 12 Abs 1 Z 1 lit a UStG [read]; § 19 Abs 2 Z 1 lit b UStG [read]; § 19 EStG [not re-read].
- **Confidence.** medium (credit card: Rz 4624; debit card, cash and VAT: inference).
- **MARIE.** agrees (the user enters the payment date; "payment hints are stored, not used"). A card statement date, where there is one, is the better default for a credit-card receipt.
- **Stays for the advisor.** VAT side for credit cards: debit day or swipe day.

### Q-39 One entry per receipt or per tax rate
- **Provisional answer.** No provision prescribes either. The VAT return needs the amounts per rate and the input tax per rate; one entry per receipt with lines per rate keeps the link between entry and voucher that § 131 Abs 2 BAO asks for ("Zusammenhang zwischen den Buchungen und den Belegen klar nachgewiesen").
- **Basis.** § 131 Abs 2 BAO [read]; § 11, § 12 UStG [not read for this point].
- **Confidence.** medium (no source on the question; the BAO link requirement supports one entry per receipt).
- **MARIE.** agrees.
- **Stays for the advisor.** Nothing but a confirmation.

### Q-49 Which date of a bank movement is the day of payment
- **Provisional answer.** Income tax: an amount that flows in counts when the taxpayer has the disposal of it, at "der Gutschrift durch die Bank" (EStR Rz 4601); an outflow by transfer counts at the debit, and "es bestehen keine Bedenken, auf den Valutatag abzustellen" (Rz 4625; also Rz 1347b). For inflows nothing allows the value date; the credit (booking) date is the safe choice, a later value date is not read against the taxpayer in any text found. For recurring items (rent, insurance, regular payments) paid within 15 days before or after the turn of the year, the year they economically belong to counts (§ 19 Abs 1 Z 1 EStG; Rz 4629 to 4631: "kurze Zeit" = up to 15 days). VAT: § 19 Abs 2 Z 1 lit b UStG says "vereinnahmt" and § 12 Abs 1 Z 1 lit a "Zahlung geleistet"; the UStR give no text on booking against value date.
- **Basis.** EStR Rz 4601, 4625, 4629, 4631, 1347b [read]; § 19 Abs 1 Z 1 EStG [read, opening words]; § 19 Abs 2 Z 1 lit b, § 12 Abs 1 Z 1 lit a UStG [read].
- **Confidence.** medium (income tax: guideline; VAT: no source).
- **MARIE.** agrees on the booking date as default. Not covered in the question: the 15-day rule for regularly recurring items at the turn of the year; check whether MARIE offers it (not checked here).
- **Stays for the advisor.** May the booking date be used throughout for VAT; is a late value date at a turn of the year accepted for inflows.

### Q-50 Bank fees deducted from an incoming payment
- **Provisional answer.** (a) Fee withheld by the payee's own bank or payment service: the customer paid the full amount. The consideration is "alles, was der Empfänger ... aufzuwenden hat" (§ 4 Abs 1 UStG) and "das Entgelt ist nicht um Aufwendungen des Unternehmers zu kürzen" (Rz 644), so output tax follows the full invoice amount. Income tax: the claim is settled in full when received; the fee is a separate operating expense when charged (a debit for bank charges is an outflow, Rz 4626). Booking the full amount as received and the fee as an expense in one entry is the legal result. (b) Fee as an expense without VAT: bank charges of the payment traffic are exempt (§ 6 Abs 1 Z 8 lit e; Rz 764a "Überweisungsgebühren, Bankomat- und Kreditkartengebühren"), so no input tax. A payment service provider whose service is separable (collecting funds, passing on data) can be taxable instead (Rz 764d); a foreign provider then raises a reverse-charge question; not settled here. (c) A fee deducted by the customer's bank from the transfer, or an amount the customer simply keeps back: then less was paid; the tax follows what was received (Istbesteuerung), the rest stays open, unless the deduction is an agreed discount (Skonto reduces the consideration, Rz 2383, 1756). (d) Set-off: income tax, the claim flows at "Wirksamwerden" of the set-off (EStR Rz 1026). VAT: no UStR text on set-off was found (grep: none); by analogy the set-off is a receipt of the consideration on that day, and the customer's own invoice to the business is a payment made on the same day (input tax then also allowed, § 12 Abs 1 Z 1 lit a).
- **Basis.** § 4 Abs 1 UStG [read]; UStR Rz 644, 764a, 764d, 1756, 2383 [read]; EStR Rz 1026, 4626 [read]; § 19 Abs 2 Z 1 lit b UStG [read]; § 6 Abs 1 Z 8 lit e UStG [not read, cited by Rz 764a/764d].
- **Confidence.** medium for (a) and (b) (the wording supports it, but no text covers exactly "fee withheld from a payment"); low for the VAT side of set-off.
- **MARIE.** agrees with the intended design (full amount received, fee as expense without VAT, one entry; set-off in full on both sides). Add: a fee from a payment service provider is not always VAT free (Payoneer, PayPal, Stripe); the fee row should allow a tax code.
- **Stays for the advisor.** Fees of foreign payment service providers (exempt or reverse charge); the VAT day of a set-off.
- **Main session, 2026-12-17.** The fee row of a settlement already takes a tax code (`SettleEditor.tsx`, tested in `settle.test.tsx`): no difference.

### Q-51 Payments to and refunds from the tax office
- **Provisional answer.** (a) Net method: all items from VAT settlement with the tax office are left out, "Umsatzsteuergutschriften sind keine Einnahmen, die an das Finanzamt entrichteten Zahlungen keine Ausgaben" (EStR Rz 759), including the special prepayment. So clearing the two VAT accounts against the bank so that the payment touches neither income nor expense is right. Gross method: the paid VAT is an expense when paid, a credit an income (Rz 745). Late-payment surcharges and deferment interest on VAT stay deductible expenses even under the net method (Rz 755). (b) Income tax is not deductible (§ 20 Abs 1 Z 6 EStG; Rz 4847), nor are its ancillary charges such as late-filing surcharge and interest on arrears (Rz 4852; credit interest not taxable). The income tax part of one transfer is therefore private. The split follows the purpose named on the payment (§ 214 Abs 4 BAO: "dem ... auf dem Zahlungsbeleg bekannt gegebenen Verwendungszweck entsprechend"). (c) A credit on the tax account is set off against due debts (§ 215 Abs 1 BAO), transferred or set off on request (Abs 4) or refunded (§ 239); a use for another tax is a payment of that tax from that day, and (net method, VAT credit) neither income nor expense on the VAT side, with the other tax treated by its own rule (income tax: private).
- **Basis.** EStR Rz 745, 755, 759, 4847, 4852 [read]; § 20 Abs 1 Z 6 EStG [read]; § 214 Abs 4, § 215 Abs 1, 4 BAO [read, quotes by the fetch tool; § 239 BAO not read].
- **Confidence.** high for (a) and (b) (the guideline wording settles them); medium for (c) (timing of the set-off, no example found).
- **MARIE.** agrees (ADR-0035).
- **Stays for the advisor.** The day an automatic set-off of a VAT credit against income tax prepayments counts; nothing else.

## 11. Invoices

### Q-40 Gaps in the invoice number series
- **Provisional answer.** The law asks for "eine fortlaufende Nummer mit einer oder mehreren Zahlenreihen, die zur Identifizierung der Rechnung einmalig vergeben wird" (§ 11 Abs 1 Z 3 lit h). The guidelines allow several series (Rz 1552), separate numbering for credit notes (Rz 1549), a free start of the sequence if systematic (Rz 1551). Gaps are not addressed anywhere. A number assigned at issue and never reused, with cancelled invoices keeping theirs, satisfies "einmalig" and keeps the sequence explainable; a gap is a risk of explanation, not a stated violation.
- **Basis.** § 11 Abs 1 Z 3 lit h UStG [read]; UStR Rz 1548 to 1553 [read].
- **Confidence.** high that gaps are not addressed; low on how an audit treats them.
- **MARIE.** agrees. Rz 1553: a foreign entrepreneur and group members without Organschaft need their own series (not relevant here).
- **Stays for the advisor.** Nothing but a confirmation (priority C).

### Q-48 Correcting an invoice after creation: reopening instead of cancelling
- **Provisional answer.** (a) Before the invoice reaches the customer: yes, in principle. The tax shown on an invoice is owed on account of the invoice only from "die Rechnung ausgefolgt worden ist" (§ 19 Abs 3 UStG; Rz 2651), and the rule against a second invoice for the same supply (Rz 1527) bites when an invoice was issued. What matters is that the earlier version and the change stay ascertainable and logged (§ 131 Abs 1 Z 6 lit b BAO). Whether the number may be reused is not addressed; § 11 Abs 1 Z 3 lit h asks only that a number be given "einmalig" to identify an invoice. (b) After the invoice reached the customer: a cancellation document plus a new invoice is not required. Rz 1533: a correction is made either by a document that refers to the original invoice with the needed amendments, or by a corrected invoice "zur ursprünglichen Rechnung"; the issuer must prove that the corrected invoice reached the recipient; the corrected invoice must refer to the original, otherwise a liability under § 11 Abs 14 for a second invoice can arise. The correction has effect from its date on (ex nunc, § 11 Abs 12 with § 16 Abs 1). Same number or new number: no source. By the wording of lit h (a number identifies one invoice), a corrected invoice that reaches the customer is safer with its own number, naming the number and date of the invoice it replaces. (c) Wording: no prescribed text; what is needed is the reference to the original invoice (number and date) and a clear mark as correction ("Berichtigung zur Rechnung Nr. ... vom ..."), and for copies "Duplikat/Zweitschrift" (Rz 1528).
- **Basis.** § 11 Abs 1 Z 3 lit h, Abs 2, Abs 12, 14 UStG [read]; § 19 Abs 3 UStG [read]; UStR Rz 1527, 1528, 1533, 1735, 2651 [read]; § 131 Abs 1 Z 6 BAO [read].
- **Confidence.** medium for (a) and (b) as to the correction route (the guideline wording settles that a correction with reference is valid); low for the same-number question (no source).
- **MARIE.** partly differs: the default policy (a) is fine. The optional policy (b) "same number, replaces the earlier version" is not shown to be wrong, but is the weak spot: Rz 1533 knows corrections by reference to the original and by a corrected invoice to the original; it does not say the number stays. Consider: a new number for a corrected invoice that was sent, plus the reference and the correction mark, keeping the same-number reopening for a document that was never handed over. Also needed from Rz 1533: proof of delivery of the corrected invoice (the send log); and the mark "replaces" must not allow two valid invoices for one supply to reach the customer without the reference.
- **Stays for the advisor.** Whether a corrected invoice may carry the old number; nothing else.

### Q-52 Advance invoices and the final invoice
- **Provisional answer.** (a) The advance invoice need not be cancelled or corrected when less (or nothing) was received: "Ist das im Voraus vereinnahmte Teilentgelt niedriger als in der Rechnung angegeben, so entsteht die Umsatzsteuerschuld nur insoweit, als sie auf das tatsächlich vereinnahmte Entgelt ... entfällt. Einer Berichtigung der Rechnung bedarf es in diesem Falle nicht" (Rz 1523). The final invoice deducts only what was received and the tax on it. (b) Tax is owed because of such an invoice only on what was received (Rz 1523), provided the document clearly shows it is an advance invoice: a "Vorausrechnung" that is not clearly one makes the shown tax owed on account of the invoice (Rz 1524); a final invoice that does not deduct the received parts and their tax makes the tax owed under § 11 Abs 12 until corrected (Rz 1526). (c) The final invoice must deduct the part payments received and the tax on them if advance invoices with tax were issued (§ 11 Abs 1 Z 4); either each one or the sum (Rz 1525); the rest-amount form (tax shown only on the rest) is also accepted (Rz 1526). A payment per advance invoice with number and date is the clean way. (d) A payment received without an advance invoice: the deduction duty of § 11 Abs 1 Z 4 is tied to advance invoices that were issued; so the final invoice shows the full price. The tax on the prepayment was owed at receipt (§ 19 Abs 2 Z 1 lit a second sentence, lit b), so an information line about the payment received avoids a second declaration by the customer; no source prescribes it. (e) Rate change between advance and supply: prepayments are taxed at the law of the day of receipt, then corrected in the first return period after the change, with a correction of the advance invoices issued; the final invoice follows the law of the supply (Rz 1476); alternatively the advance invoice already shows the future rate. So refusing a rate change is a limit of MARIE, not law.
- **Basis.** § 11 Abs 1 Z 4, Abs 12, 14; § 19 Abs 2 Z 1 lit a, b UStG [read]; UStR Rz 1521 to 1526, 1476 [read].
- **Confidence.** high for (a) to (c); medium for (d) (inference from the wording of Z 4); high for (e) as to the rule, which MARIE does not model.
- **MARIE.** agrees on (a) to (c) (settling an unpaid advance invoice by the final invoice; the warning when nothing was paid). Differs on (e) only as a limit to be lifted later. Ensure the advance invoice is labelled as such (Rz 1524) and states the expected date or period of the supply (Rz 1524).
- **Stays for the advisor.** Nothing but a confirmation, plus the case of payments received before the supply without an advance invoice (d).

## 12. Kleinunternehmer

### Q-41 Small-business threshold: switch logic
- **Provisional answer.** Confirmed in all four points. The test uses the supplies "die im Kalenderjahr ausgeführt wurden", by date of supply, not payment (Rz 995); "nicht auf die Bemessungsgrundlage bei unterstellter Steuerpflicht" (§ 6 Abs 1 Z 27), i.e. the amounts as invoiced; supplies on which the customer owes the tax and intra-Community acquisitions do not count; only supplies taxable in Austria count (Rz 995), so supplies with place abroad are not part of the 55 000 (the research line "unclear" is answered by that wording). Up to 10 % over: exemption until year end, not in the next year; over 10 %: exemption ends with the supply that crosses the limit, "für jenen Umsatz, mit dem die 10% Toleranzgrenze überschritten wird" already taxable (Rz 996, Example 2).
- **Basis.** § 6 Abs 1 Z 27 UStG [read]; UStR Rz 994, 995, 996 [read]; Rz 998 (EU-wide 100 000 Euro excludes supplies with place in a third country) [read].
- **Confidence.** high.
- **MARIE.** agrees. A warning before the crossing invoice is issued is in line with Example 2 of Rz 996.
- **Stays for the advisor.** Nothing but a confirmation.

### Q-42 EU-wide small-business scheme
- **Provisional answer.** An Austrian small business registers electronically ("Vorabmitteilung") in the portal; condition: EU-wide turnover not above 100 000 Euro in the previous year and not yet in the current year, and the application of the exemption confirmed in at least one other member state. If the other state does not refuse within 35 working days it counts as confirmed; the business gets a number with suffix "-EX". The exemption there applies from the day the number is communicated. Then a report per calendar quarter within a month, a report within 15 working days when the 100 000 is crossed, voluntary end at quarter end, exclusion by the authority.
- **Basis.** § 6 Abs 1 Z 27 UStG (Art. 6a referred) [read]; UStR Rz 999 and 3972 to 3979 [read]; Art. 6a UStG itself (Anhang Binnenmarkt) [not read].
- **Confidence.** high for the procedure as the guideline states it; the article itself was not read.
- **MARIE.** nothing built (consistent with priority C).
- **Stays for the advisor.** Nothing.

## 13. Migration from sevdesk

### Q-43 Does the import satisfy the retention duty?
- **Provisional answer.** Receipts and issued-invoice copies must be kept for seven years from the end of the year they relate to, in a form that allows reproduction (§ 132 Abs 1, 2 BAO; § 11 Abs 2 UStG). Entries reconstructed from payments are a new derivation, not the records as made; the unchanged export of the old system (and its PDFs of issued invoices, which are the "Abschrift" of § 11 Abs 2) is the original record of the years. No source says that the reconstruction may replace the export; keeping both is the safe side.
- **Basis.** § 132 Abs 1, 2 BAO [read]; § 11 Abs 2 UStG [read]; EStG § 4 Abs 3 [not read].
- **Confidence.** medium (inference; no direct source on migrations).
- **MARIE.** agrees (keeps both).
- **Stays for the advisor.** Whether the office would accept the export as "Aufzeichnungen" of the imported years in an audit.

### Q-44 Reconstruction by payment: same split of tax as filed? (legal part only)
- **Provisional answer.** Under Istbesteuerung the tax arises "mit Ablauf des Kalendermonates, in dem die Entgelte vereinnahmt worden sind" (§ 19 Abs 2 Z 1 lit b UStG), and for a part payment of a gross amount the tax is the proportional part; the guideline shows it on the input side: Rz 1819 (30 instalments of 1 200 Euro of 36 000 gross: input tax 200 per instalment) and Rz 1819a (1 000 paid of 1 200: at most 166,67 of 200). The reconstruction by proportional share is therefore the legal rule. A voucher dated before the cut-over and paid after it belongs, on a cash basis, to the period and year of payment (§ 19 EStG; § 19 Abs 2 Z 1 lit b UStG), so leaving it out of the imported years and booking its payment in MARIE is correct. Whether sevdesk's reports gave the same split is a fact of the old system, not answered here; the filed returns prevail.
- **Basis.** § 19 Abs 2 Z 1 lit b UStG [read]; UStR Rz 1819, 1819a [read, input side; output side by symmetry]; § 19 EStG [not read].
- **Confidence.** medium (proportional split derived from the input-side examples).
- **MARIE.** agrees.
- **Stays for the advisor.** Comparison with the filed figures (a fact question).

### Q-45 Recurring vouchers in the old account (legal part only)
- **Provisional answer.** In law only a real expense or income counts: an operating expense when paid (cash basis), input tax only with a proper invoice and payment (§ 12 Abs 1 Z 1 lit a UStG; Rz 1818, 1819). A template that was never paid or invoiced is no expense. Whether a given `RV` voucher is a real booking is a fact of the old data.
- **Basis.** § 12 Abs 1 Z 1 lit a UStG [read]; UStR Rz 1818, 1819 [read].
- **Confidence.** high for the legal part.
- **MARIE.** agrees (booking only what has a payment is the cash-basis rule; flagging is right).
- **Stays for the advisor.** Nothing legal.

### Q-46 Refunds, repayments and credits in the old account (legal part only)
- **Provisional answer.** A refund received of an expense: income in the year of repayment (EStR Rz 1058); VAT corrected in the period of the change (§ 16 Abs 1; UStR Rz 2386). A repayment to a customer is the same on the other side, with the output tax corrected in the period of the repayment; no guideline sentence on the income-tax side of "Rückzahlung von Betriebseinnahmen" was found (inference: an operating expense of the year of repayment). Documents with negative totals are credit notes or corrections and follow § 16 UStG, not the date of the original supply.
- **Basis.** EStR Rz 1058 [read]; § 16 Abs 1 UStG [read]; UStR Rz 2386 [read]; the customer-refund income-tax rule [no source found].
- **Confidence.** high for refunds of expenses; low for repayments to customers (income-tax side).
- **MARIE.** agrees in principle; "skipped, not interpreted" means they need the web-app flow (ADR-0021) to be booked right.
- **Stays for the advisor.** Customer repayments on the income-tax side.

### Q-47 What must be carried over at the year boundary
- **Provisional answer.** (a) Fixed assets: yes, explicitly. § 7 Abs 3 EStG obliges a cash-basis taxpayer to keep a register with purchase date, cost, supplier, useful life, yearly depreciation and "den noch absetzbaren Betrag (Restbuchwert)"; without it MARIE cannot continue the depreciation. (b) Open items: nothing to carry in the books of a cash-basis taxpayer (a claim is no income until paid, EStR Rz 1026 / § 19 EStG); they are carried only so that a later payment can be matched. (c) VAT of the last period of the old year, paid in the new year: under the net method it is neither income nor expense (EStR Rz 759); under the gross method it is an expense when paid (Rz 745). Under Istbesteuerung output tax arises at receipt and is declared in the period of receipt (§ 19 Abs 2 Z 1 lit b UStG). (d) Positions marked as assets and imported as expensed without depreciation: for an asset the expense is the depreciation, not the full cost (EStR Rz 746 and 756: asset capitalised at net cost); so the old E 1a and MARIE differ in years with purchases; the filed returns prevail, the register must give the remaining value from the first MARIE year.
- **Basis.** § 7 Abs 3 EStG [read]; EStR Rz 745, 746, 756, 759 [read]; § 19 Abs 2 Z 1 lit b UStG [read].
- **Confidence.** high for (a) and (c); medium for (d).
- **MARIE.** agrees (explicit takeover of the three items).
- **Stays for the advisor.** Treatment of assets that sevdesk expensed in full but the E 1a showed depreciated (or the other way round).

## 16 to 23. Later questions

### Q-53 Usage rights on photographs and films
- **Provisional answer.** (a) Yes, 20 %, also as a separate item: the reduced rate exists only for "Umsätze aus der Tätigkeit als Künstler" and for rights in artistic works granted by the artist; EStR treat a photographer as a trade ("idR Gewerbebetrieb, in Ausnahmefällen künstlerische Tätigkeit"). Only a photographer who is an artist in the sense of § 22 Z 1 lit a EStG gets the reduced rate. (b) Yes, for a business customer abroad the place is the recipient's seat (§ 3a Abs 6); the "Katalogleistung" rule for copyright is only for non-business customers outside the EU (§ 3a Abs 14 Z 1).
- **Basis.** § 10 Abs 3 Z 4 UStG [read]; § 3a Abs 6, Abs 14 Z 1 UStG [read]; UStR Rz 1386, 1389, 640r [read]; EStR Rz 5254 and the activity list at Rz 5417 [read].
- **Confidence.** high for the rule; medium that the owner is not "künstlerisch" (a question of fact).
- **MARIE.** agrees (20 % for both, § 3a Abs 6).
- **Stays for the advisor.** Whether the owner's work counts as artistic photography (would give the reduced rate); otherwise only a confirmation.

### Q-54 Gewinnfreibetrag in E 1a
- **Provisional answer.** Basic allowance (Grundfreibetrag): 15 % of the profit, at most 15 % of 33 000 = 4 950 Euro, once per year, no investment needed; above 33 000 an investment-based part is allowed only to the extent of acquisition cost of qualifying assets. Software may compute the basic allowance, but the person has to be able to waive it (the form has a "Verzicht" tick per MARIE's note). Immediate write-off of a low-value asset (§ 13) excludes that asset from the investment-based part.
- **Basis.** § 10 Abs 1 Z 2 to 4, Abs 3, Abs 4 (3rd dash), Abs 7 EStG [read]; EStR Rz 3701, 3711 [read], Rz 3898 [read]; Rz 3729 (report in the return, rule since 2023: list of assets in the asset register) [read]. E 1a lines 9221/9227/9229 [not read at the form; from `docs/spikes/0043-year-end-notes.md`].
- **Confidence.** high for the law; medium for E 1a lines.
- **MARIE.** nothing built. To build: the allowance as a computed line of the E 1a plus an asset flag "covers investment-based allowance" (law requires the register, § 10 Abs 7); a 4-year holding period and clawback (§ 10 Abs 5). Note: the allowance applies only to physical depreciable assets with useful life of at least four years, no cars (§ 10 Abs 3, 4).
- **Stays for the advisor.** Nothing but the choice of whether the owner uses the investment-based part.

### Q-55 The proprietor's own business trips
- **Provisional answer.** For the self-employed the rules of LStR Rz 278 to 318 apply by analogy (not the "Dienstreise" parts). Without proof of the amount: daily allowance up to 30 Euro per 24 h (for trips over 3 hours one twelfth per started hour) and overnight allowance up to 17 Euro (incl. breakfast) if no higher cost is proven; higher food costs are not deductible. A trip needs at least 25 km distance from the centre of activity and more than 3 hours (LStR Rz 278). Mileage allowance for a private car (not in business assets): 0.50 Euro per km for car/combi, at most 30 000 km, as an alternative to actual cost; it covers all running costs. Input tax: on domestic trips only from the flat amounts (daily allowance at 10 % rate; overnight either from the flat amount or from the invoice, § 13 UStG); the flat amounts of the Rz are dated, see below. A record needs travel day, duration, destination, purpose, and km.
- **Basis.** § 4 Abs 5 EStG, § 26 Z 4 EStG [read]; § 13 UStG [read]; EStR Rz 1378, 1613 [read]; LStR Rz 278, 285 to 289, 383d [read]; UStR Rz 2201, 3545 [read].
- **Confidence.** high for amounts and rules; medium for the VAT figures: UStR Rz 2201 still computes the overnight flat input tax from 15 Euro (1.36), the law now says 17 Euro in § 26 Z 4 lit c, so the Rz is probably outdated (inference).
- **MARIE.** nothing built (agrees that flat amounts are missing). To build: trip record (date, hours, destination, purpose), flat amounts, mileage allowance, with VAT from the flat amounts for domestic trips only and none from the mileage allowance (no invoice; inferred).
- **Stays for the advisor.** Input tax of the mileage allowance and the overnight flat amount base (15 or 17 Euro).

### Q-56 Private use of business assets and private shares of costs
- **Provisional answer.** Assets: if the asset was assigned to the business and gave full or partial input tax deduction, private use is a "Verwendungseigenverbrauch" (§ 3a Abs 1a Z 1) taxed on the costs of the use (§ 4 Abs 8 lit b); the alternative is to assign only the business part of the asset (written notice to the Finanzamt by the end of the assessment period; no input tax and no self-supply for the private part; at least 10 % business use needed). Income tax: private use is a withdrawal of use ("Nutzungsentnahme") valued with the private share of the costs (depreciation, repairs, running costs); sale of a mostly business asset is fully income. For cars, for a zero-emission car the non-deductible-for-income-tax part is self-supply under § 1 Abs 1 Z 2 lit a (UStR Rz 59). Telephone: only the business part is deductible; a private share is to be sorted out, estimates allowed if no records (see Q-80).
- **Basis.** § 3a Abs 1a, § 4 Abs 8, § 12 Abs 2 Z 1 UStG [read]; UStR Rz 59, 475, 1902, 1903 [read]; EStR Rz 480, 1657 [read]. U 30 / E 1a lines for self-supply: [not read] (the U 30a explanation I could read names no line for it); E 2 note says Nutzungsentnahmen have no own E 1a line, reduce the expense or go in 9290 (note 0043, [not read at the form]).
- **Confidence.** high for the principles; low for the lines.
- **MARIE.** nothing built for assets; the private share of costs is built (Q-80). Self-supply for assets would need: assignment choice per asset (with a date for the notice), yearly self-supply entry at cost share, lines in U 30 and E 1a.
- **Stays for the advisor.** Which U 30 line takes self-supply of assets, the cost method for a drone/camera, and whether to assign the business share only (a one-way decision, UStR Rz 1903).

### Q-57 Copies of an invoice
- **Provisional answer.** A second invoice for the same supply can cause a second tax liability (§ 11 Abs 14); a copy ("Duplikat"/"Zweitschrift") avoids this only if it is clearly marked as such. The rule speaks of copies; it does not say whether sending the identical original file again counts as a second invoice. Safe practice: mark every copy after the first dispatch.
- **Basis.** § 11 Abs 14 UStG [read]; UStR Rz 1527, 1528 [read].
- **Confidence.** high for "copy must be marked"; low for "the same file sent twice".
- **MARIE.** differs slightly: it assumes the same file is the same invoice; the Rz makes marking the safe course for any download or resend after the first.
- **Stays for the advisor.** Whether an unchanged resend of the original e-mail attachment is a "copy".

### Q-58 Flat-rate profit (Basispauschalierung)
- **Provisional answer.** Probably available: § 17 Abs 1 applies to § 22 and § 23 income (freelance/trade) under cash-basis accounting, if no bookkeeping duty and no voluntary books, and previous-year turnover (§ 125 BAO sense) at most 420 000 Euro from 2026. Expenses are 15 % of turnover (max 63 000 Euro) from 2026, 6 % (max 25 200) for advice, writing, teaching and similar. Beside the flat rate only: goods, wages, social insurance contributions (§ 4 Abs 4 Z 1), certain training costs and re-charged travel; the investment-based allowance is lost (basic allowance stays). Whether a photographer falls under the 6 % list is open; probably 15 %. The small-business flat rate (§ 17 Abs 3a, 45 %/20 %) needs the small-business exemption and is not for the owner.
- **Basis.** § 17 Abs 1 to 3a, § 10 Abs 1 Z 6 EStG [read]; EStR Rz 4100 to 4102 [read] (turnover limit, claim in the return).
- **Confidence.** high for the law; low for the rate class of photography (no source).
- **MARIE.** nothing built; a second mode would need turnover per year and the short list of deductible items; a switch back is locked for five years (§ 17 Abs 3).
- **Stays for the advisor.** Which rate class applies to photography; whether it pays.

### Q-59 The amount on the bank statement as the rate of the day for VAT
- **Provisional answer.** The law gives three ways: monthly average rate of the ministry, the last ECB rate, or, with proof by bank notices or rate slips, the rate of the day. The relevant moment is that of the supply (for reverse charge, since the tax arises at the supply; for cash-basis receipts at the receipt). A card charge on the day of the supply is covered by the wording ("Tageskurs ... belegt durch Bankmitteilungen"); the law is silent on a charge in a later month and on a margin in the bank rate. By analogy the Euro amount charged is a bank notice of the Euro value; but the period stays that of the supply.
- **Basis.** § 20 Abs 6 UStG [read]; UStR Rz 2731 [read]; § 19 Abs 2 Z 1 lit a UStG [read].
- **Confidence.** medium for the same-month case; low for later payment and margin.
- **MARIE.** agrees with the ECB rate at the supply day as default. Using the statement amount only if the charge falls in the month of the supply is the safe form.
- **Stays for the advisor.** The margin and a payment in a later month.

### Q-60 The expense in Euro under the cash basis
- **Provisional answer.** Under the cash basis the expense is what is actually paid: the Euro amount charged to the account; a gain or loss from the rate shows in the payment (EStR Rz 671: "Kursgewinne ... beim Zahlungsvorgang ... höhere Einnahme/geringere Ausgabe"). A margin inside the rate is part of that amount. A conversion fee shown separately is a bank charge (an expense of its own); for an asset it is not part of the acquisition cost (Rz 2187). Not found: a rule naming a rate for current expenses.
- **Basis.** § 19 Abs 2 EStG [not read]; EStR Rz 671, 2184, 2187 [read].
- **Confidence.** medium (guideline by analogy for the balance sheet; Rz 671 is for cash basis).
- **MARIE.** agrees (bank amount; fee separate).
- **Stays for the advisor.** Only a confirmation; the margin question.

### Q-61 Issued invoices in a foreign currency under cash-basis VAT
- **Provisional answer.** The invoice must show the tax also in Euro, converted by a method like § 20 Abs 6; if the Euro amount is not yet known, it must state traceably which § 20 Abs 6 method is used (no wording prescribed). Under cash-basis VAT the rate is that of the period of receipt, or the last ECB rate, or the daily rate if proven by bank notices. A missing statement does not lose the customer's input tax: the customer deducts from the lowest Euro amount the methods give, no correction needed.
- **Basis.** § 11 Abs 1 Z 3 lit f UStG [read]; § 20 Abs 6 UStG [read]; UStR Rz 1517 [read].
- **Confidence.** high for the rules; the sentence itself is free wording.
- **MARIE.** nothing built; a sentence like "Umrechnung des Steuerbetrags nach dem letzten von der EZB veröffentlichten Kurs am Tag der Vereinnahmung" would match the rule (inference).
- **Stays for the advisor.** One method for invoice and return; the exact sentence.

### Q-62 Depreciation in the year an asset leaves the business
- **Provisional answer.** (a) Probably yes, but not settled: § 7 Abs 2 says full yearly amount if the asset is used more than six months of the business year, else half; EStR Rz 674 gives the remaining book value after "AfA für das Jahr der Veräußerung" as expense; Rz 3131 applies the half-year rule to a disposal only inside a short business year. (b) For cars: on leaving the business (sale, withdrawal, destruction, total loss) the book value is written off as expense; this is the only case where more than the minimum life is allowed. (c) Yes, depreciation starts with putting the asset into service; no depreciation in a year of payment without service.
- **Basis.** § 7 Abs 2, § 8 Abs 6 Z 1 EStG [read]; EStR Rz 674, 3129, 3131, 3221 [read].
- **Confidence.** (b) and (c) high; (a) medium (inference from Rz 674 and § 7 Abs 2).
- **MARIE.** agrees on (a) to (c).
- **Stays for the advisor.** (a): half-year rule in the year of disposal of a whole-year business.

### Q-63 Change between gross and net method
- **Provisional answer.** The guideline gives the transition: no change during the year; on moving gross to net, tax payments/credits of the gross period that fall into the next year (usually Nov/Dec or Q4) are still expense/income, and later receipts and payments of earlier transactions stay gross. Four cases: input tax credited after the turn is income at the credit; VAT received before and paid after is expense at payment; and similar for agreed-fee taxation. The reverse switch is treated alike (Rz 762). So the transition can be computed: MARIE's refusal is the conservative choice.
- **Basis.** EStR Rz 759 to 762 [read].
- **Confidence.** high.
- **MARIE.** agrees (refuses a change once posted); could be built from Rz 760/761 later.
- **Stays for the advisor.** Nothing but a confirmation of the four cases.

### Q-64 A UVA liability paid in January under the gross method
- **Provisional answer.** Under the gross method the payment date decides: "Die Zahllast des Voranmeldungszeitraumes ist somit bei Bezahlung eine Betriebsausgabe ... praktisch immer Periodenverschiebungen" (Rz 745), and Rz 760 treats the November/December prepayments as expense of the following year. The 15-day "short time" rule needs regular payments due at the beginning or end of the year; a VAT due on 15 January is not "grundsätzlich mit Beginn des Kalenderjahres fällig" (Rz 4630) and in Rz 4632 an invoice due and paid on 5 January goes to the year of the due date. So the expense is of the year of payment. Not found: a Rz that names VAT in the short-time rule.
- **Basis.** § 19 Abs 2 EStG [read]; EStR Rz 745, 760, 4629 to 4632 [read].
- **Confidence.** medium to high.
- **MARIE.** agrees (payment date).
- **Stays for the advisor.** Confirmation.

### Q-65 Surcharges and interest on the tax account
- **Provisional answer.** (a) Surcharges and deferral interest on VAT are business expenses: ancillary claims follow the main tax (Rz 1647) and Rz 755 says explicitly they stay deductible under the net method; the E 1a line is not settled in my sources (9230 per MARIE's note, [not read at the form]). (b) Not found; by the same logic a refund of such a surcharge reduces the expense or is income of the year of refund (inference). (c) Not found: § 215 Abs 1 BAO uses a credit to pay due debts; it does not name the day in the text I could read; the guidelines for the cash basis give no day.
- **Basis.** EStR Rz 755, 1647 [read]; § 215 Abs 1 and 4 BAO [read, no date rule]; E 1a line [not read].
- **Confidence.** (a) high that deductible, low for the line; (b), (c) low.
- **MARIE.** agrees in substance.
- **Stays for the advisor.** (b), (c) and the line.

### Q-66 Imported closed years with VAT payments counted as expense
- **Provisional answer.** Under the net method VAT payments to the tax office and credits are not expenses or income: "Alle Einnahmen- und Ausgabenpositionen, die aus der Umsatzsteuerverrechnung mit dem Finanzamt resultieren, bleiben unberücksichtigt." If the filed year was netto and the old system counted account 3500 as expense, the profit was too low: this is an error of that year. Route: for cash basis there is no balance-sheet correction (Rz 638); errors in returns can be corrected until final assessment; after that a reopening (§ 303 BAO) or, for errors that can no longer be corrected, an addition or deduction ("Zu-/Abschlag") in the first open year (§ 4 Abs 2 Z 2, Abs 3 last sentence EStG, Rz 651). If the year used the gross method, the payments are a correct expense.
- **Basis.** EStR Rz 753, 759, 638, 651 [read]; § 4 Abs 2 Z 2 EStG [read]; § 303 BAO [read].
- **Confidence.** high that payments are no expense under net; medium for the route.
- **MARIE.** agrees (shows the difference, does not correct).
- **Stays for the advisor.** Which method each year used and whether to correct.

### Q-67 VAT returns of 2027 before the U 30 2027 is published
- **Provisional answer.** Not settled in my sources. The law fixes the due date (§ 21 Abs 1) and electronic filing; the U 30a for 2026 describes its forms by year. I found no U 30 for 2027 on 2026-12-17 (search only). Filing with the 2026 Kennzahlen is likely what everybody does, but no source says that a 2026 form or schema may be used for 2027.
- **Basis.** § 21 Abs 1 UStG [read]; U 30a-2026 [read]; U 30 2027: [not found].
- **Confidence.** low.
- **MARIE.** agrees as an assumption.
- **Stays for the advisor.** Ask the advisor/FinanzOnline help; re-check the BMF page in January.

### Q-68 Fuel receipts that show 20 % VAT, booked at 0 %
- **Provisional answer.** Input tax on fuel, repair and running costs of a car with CO2 emissions is not deductible (§ 12 Abs 2 Z 2 lit b); non-deductible input tax is part of the cost. For current expenses "führt die Bezahlung insgesamt zu Betriebsausgaben" (Rz 749): the gross amount is the expense; no line of the U 30. So MARIE's treatment gives the same profit and the same return as a 0 % booking. What the advisor changed in a case is a fact I cannot know.
- **Basis.** § 12 Abs 2 Z 2 lit b UStG [read]; EStR Rz 737, 748, 749 [read]; the self-supply of Z 2 lit a does not apply to non-deductible input tax of this kind (§ 1 Abs 1 Z 2 lit a needs an expense non-deductible for income tax; not read in detail).
- **Confidence.** high for the principle.
- **MARIE.** agrees.
- **Stays for the advisor.** What the advisor changed; zero-emission cars and vans excepted (Q-31).

### Q-69 The standard table of sevdesk's Austrian accounts
- **Provisional answer.** Not answerable from the law; it is a plain mapping question. Points from the sources: wage accounts (not for a sole proprietor's own wage), "Kleingeräte" as low-value assets (deductible immediately if the cost is within the limit of § 13), vehicle costs (input tax rules, Q-31/Q-68), taxes (income tax is not deductible, § 20 Abs 1 Z 6; VAT payments depend on the method; ancillary charges follow their tax, Rz 1647).
- **Basis.** § 13, § 20 Abs 1 Z 6 EStG [not read in full]; EStR Rz 1647, 753 [read].
- **Confidence.** low (no source for the table).
- **MARIE.** nothing to compare.
- **Stays for the advisor.** The whole table, or only the doubtful entries named in the roadmap.

### Q-70 A contract as the invoice of every period (recurring receipts)
- **Provisional answer.** (a) Yes in substance: for rent, lease, maintenance and similar services billed for future periods, input tax is deducted according to the payments made (analogy to § 12 Abs 1 Z 1 lit b); no deduction without payment. A contract is not an invoice only if it says so itself, so a contract with the invoice particulars can be one. (b) The invoice needs the particulars of § 11 Abs 1 Z 3 (names and addresses, quantity and kind of service, time of service, net amount, rate and tax); the recipient's UID only above 10 000 Euro total (§ 11 Abs 1 Z 3 lit b); up to 400 Euro the simplified invoice (Abs 6) suffices; the service period may be given as "starts on ... until a new bill" (Rz 1524a). How to measure "Gesamtbetrag" of an open-ended contract is not settled. (c) Not settled; the wording "bis zum Ergehen einer neuen Vorschreibung" suggests a changed amount or rate needs a new bill (inference).
- **Basis.** UStR Rz 1524a, 1557 [read]; § 11 Abs 1 Z 3, Abs 6 UStG [read].
- **Confidence.** high for (a); medium for (b); low for (c).
- **MARIE.** agrees on (a) and (c) (new document per change: hint only).
- **Stays for the advisor.** (b) the total for the 10 000 / 400 Euro limits; (c) indexation.

### Q-71 An error found in a booking of a year that is already closed
- **Provisional answer.** (a) For cash-basis taxpayers there is no "Bilanzberichtigung": errors in returns can be corrected until final assessment (EStR Rz 638). After that the closed year is corrected by reopening (§ 303 BAO: new facts), or by a correction in the first year not time-barred when the error can no longer be corrected for time-bar reasons (§ 4 Abs 2 Z 2, Abs 3 last sentence EStG: "Zu- oder Abschläge"). A plain reversal in the open year is therefore not the legally right route for an error unless it is a Zu-/Abschlag. (b) Route: amended return before assessment is final; reopening at the Finanzamt otherwise; after time-bar the Zu-/Abschlag. Time limits of § 303/304 BAO: [not read in full]; § 304 allows reopening after time-bar only within three years of the final assessment. (c) A real error belongs to the original period; only a change of the consideration belongs to the period of the change (§ 16 Abs 1 last sentence, UStR Rz 2386; the U 30a also says changes of consideration go into the current return). A self-calculated VAT can be assessed (§ 201 BAO) within one year of the self-calculation or by analogy to reopening. Books: entries must not be changed so that the original is unreadable, and changes must be logged (§ 131 Abs 1 Z 6 BAO) – a reversal plus new entry is compatible.
- **Basis.** EStR Rz 638, 651 [read]; § 4 Abs 2 Z 2 EStG [read]; § 303, 304, 201, 131, 293b BAO [read via fetch tool; no deadline for § 303 shown]; UStR Rz 2386 [read]; U 30a 2026 [read].
- **Confidence.** medium (structure clear; deadlines and the choice of route not checked at full text).
- **MARIE.** differs: "correct in the open year" is not a general answer; MARIE needs a "correction of a closed year" workflow (amended-return list) next to reversal, and for the profit a Zu-/Abschlag line (E 1a 9247 per note 0043, [not read]).
- **Stays for the advisor.** The route per case and deadlines.

### Q-72 Income settled by a document of the payer (credit note, payout statement)
- **Provisional answer.** (a) A document is a credit note ("Gutschrift") that counts as the supplier's invoice if: the supplier may show tax; both parties agree to settle by credit note; the document is called "Gutschrift" and has all invoice particulars; it was sent to the supplier. Then no own invoice is needed (§ 11 Abs 7, 8); the credit note carries the payer's number (no sequential number needed at the recipient, Rz 1549). (b) Keep the payer's document as the record: books, records and vouchers are kept seven years (§ 132 Abs 1 BAO). (c) The supplier may object ("widersprechen") to the tax shown; then the credit note loses the effect of an invoice to that extent, which shields from tax due solely by showing it (§ 11 Abs 12, 14); the objection works from receipt (ex nunc, Rz 1643). (d) For a business payer abroad: place of supply § 3a Abs 6 (no Austrian VAT); with a payer in another member state a ZM entry follows (Art 21 Abs 3, Abs 6 Z 3); U 30 line: not found in the sources (the U 30a gives none). (e) If Austrian tax is shown that is not owed it is owed anyway (§ 11 Abs 12) unless corrected; the amount of a conversion by § 20 Abs 6 is what is owed for a real taxable supply; the excess is the stated tax not owed (inference).
- **Basis.** § 11 Abs 7, 8, 12 UStG [read]; UStR Rz 1505, 1549, 1642, 1643 [read]; § 132 BAO [read]; Art 21 Abs 3, 6 [read].
- **Confidence.** high for (a)-(c); medium for (e); low for the U 30 line in (d).
- **MARIE.** agrees; (e) the warning is right and an objection route would be a natural addition (an "Widerspruch" note).
- **Stays for the advisor.** U 30 line for payouts from abroad; (e).

### Q-73 Money received without a supply in return (grant, damages)
- **Provisional answer.** (a) Yes: true damages (paid because of a duty to compensate) and true grants (not tied to a specific supply, e.g. for cost cover or purchase of assets) are no consideration and not taxable; they are in no turnover line. Whether line 000 excludes them is not stated in the U 30a (it speaks of "Entgeltsänderungen" in 000); inference: yes. (b) The small-business limit counts only "Umsätze nach § 1 Abs 1 Z 1 und 2", so no. (c) Check whether the payment is (additional) consideration for a supply to the grantor or to a third party ("unechter Zuschuss"), a payment dependent on volume or on a specific output is consideration; a payment for a specific purchase or cost cover is not.
- **Basis.** § 1 Abs 1 Z 1 UStG [read]; § 6 Abs 1 Z 27 [read]; UStR Rz 9, 10, 22, 26 [read]; Rz 995 [read].
- **Confidence.** high for the principle; medium for line 000.
- **MARIE.** agrees (code without tax, no line).
- **Stays for the advisor.** The doubtful cases only.

### Q-74 Exempt supplies of § 6 Abs 1 UStG: lines, note, precedence, input tax
- **Provisional answer.** (a) The line assignment is not in my sources (the U 30a does not list them); not settled. (b) The law asks for a note that an exemption applies (§ 11 Abs 1 Z 3 lit e); the Ziffer is not required by the wording I read; naming it is safer; not further checked in the UStR. (c) The small-business exemption (Z 27) has precedence over the "real" exemptions (UStR Rz 997; Z 27 itself leaves Z 8 lit d and j, Z 9 lit b and d, Z 10 to 15, Z 17 to 26 and 28 out of its limit). (d) The list of exemptions that count towards the limit is the law's: all except the ones named in Z 27 second sentence, auxiliary transactions and sales of a whole business; MARIE's split (leaving out those) agrees with the wording. (e) Input tax is excluded for the part used for exempt supplies (§ 12 Abs 3); a split by the methods of § 12 Abs 4 and 5 (Abs 4: only if the excluded part is not below a limit, "Geringfügigkeitsgrenze"): not read in full.
- **Basis.** § 6 Abs 1 Z 27, § 11 Abs 1 Z 3 lit e, § 12 Abs 3 UStG [read]; UStR Rz 995, 997 [read].
- **Confidence.** high for (c), (d); low for (a), (e).
- **MARIE.** agrees on (c), (d); (a) open.
- **Stays for the advisor.** (a), (e).

### Q-75 A customer pays more than the invoice says (tip, credit, mistake)
- **Provisional answer.** (a) Yes: what the customer spends voluntarily on top "(zB Trinkgelder)" is part of the consideration, taxed at the rate of the supply; under cash-basis VAT tax arises at the end of the month of receipt; no document is owed for it by the passage read. (c) A mistaken overpayment is part of the consideration if it is made to settle the supposed debt in connection with a supply, so it raises the base; if it is paid back it reduces the base from then on (§ 16). (b) and (d): not found; for a credit that is held for later supplies the rules on payments in advance apply (tax at receipt, § 19 Abs 2 Z 1 lit a, lit b under cash basis); whether a later ordinary invoice may deduct it or a final invoice is needed: not read.
- **Basis.** UStR Rz 651 [read]; § 19 Abs 2 Z 1 lit a, b UStG [read]; § 16 Abs 1 [not read].
- **Confidence.** high for (a), (c); low for (b), (d).
- **MARIE.** agrees (income with VAT at receipt; refund reduces).
- **Stays for the advisor.** (b), (d).

### Q-76 An invoice of the old system as the document of an income booked in the new one
- **Provisional answer.** Under cash-basis VAT, tax arises with the receipt of the fee (§ 19 Abs 2 Z 1 lit b), income tax under cash basis at receipt (§ 19 EStG), so booking income and VAT at the payment fits (a)-(c). The invoice of the old system stays a valid invoice with its own number; keeping its PDF and the export satisfies the seven-year duty (§ 132 BAO). (b) Nothing more is owed for the part already paid and reported earlier; (c) advances were taxed at receipt, the final invoice deducts them, so only what is still paid is booked. Advance payments under cash basis are taxed at receipt anyway.
- **Basis.** § 19 Abs 2 Z 1 lit b UStG [read]; § 132 BAO [read]; EStR Rz 745 [read]; no passage found for the specific import case.
- **Confidence.** medium (inference).
- **MARIE.** agrees.
- **Stays for the advisor.** Confirmation.

### Q-77 One purchase with a private part; one transfer to the tax office for several taxes
- **Provisional answer.** (a) Yes. Goods wholly for the household are outside the business: no expense (§ 20 Abs 1 Z 1 EStG), no input tax, no self-supply (UStR Rz 1902 "zur Gänze dem nichtunternehmerischen Bereich ... kein Vorsteuerabzug, kein Eigenverbrauch"); the business positions give an expense and input tax. A receipt up to 400 Euro needs only the simplified particulars (§ 11 Abs 6) with tax rate; one document for a mixed purchase is enough as long as each position and rate is readable (inference). (b) Yes: ancillary claims "unterliegen der gleichen Regelung wie die zu Grunde liegende Steuer" (Rz 1647): a surcharge on VAT is deductible, one on income tax is not (income tax is not deductible), so the surcharge must be separated by tax.
- **Basis.** § 12 Abs 2 Z 1 UStG [read]; UStR Rz 1902 [read]; § 11 Abs 6 UStG [read]; EStR Rz 1647 [read]; § 20 Abs 1 Z 1, Z 6 EStG [not read in full].
- **Confidence.** high for (b); medium to high for (a).
- **MARIE.** agrees.
- **Stays for the advisor.** Confirmation.

### Q-78 E 1a under the gross method: net presentation and the tax that is not deductible
- **Provisional answer.** The EStR give the method rules; the lines come from the E 2 form note (quoted: "Die vereinnahmte USt wird in Kennzahl 9093, die verausgabte (abzugsfähige oder nicht abzugsfähige) USt in Kennzahl 9233 eingetragen. Die USt-Zahllast ... 9230, ... Gutschrift ... 9090"). (a) Consistent with the EStR (gross method: tax received is income, tax paid is expense, Zahllast and credits are expense/income at payment, Rz 745). (b) Differs: the quoted note says 9233 takes deductible and non-deductible input tax; MARIE puts non-deductible tax into the cost line (EStR Rz 737/749 treat it as part of the cost). The profit is the same; the line differs: this should be changed to the form's wording. (c) Reverse-charge tax is both tax owed and input tax; whether it appears in 9093/9233 is not settled in my sources. (d) Surcharges: deductible (Rz 755, 1647); line 9230 as ordinary expense is plausible.
- **Basis.** EStR Rz 745, 737, 749, 755 [read]; E 2-2025 note 24 [read by the main session].
- **Confidence.** medium for (a), (d); low for (b), (c).
- **MARIE.** differs on (b) (non-deductible input tax goes into 9233, not the cost line).
- **Stays for the advisor.** (b), (c): compare with a filed E 1a.
- **Main session, 2026-12-17.** (b) E 2-2025 note 24 read: "die verausgabte (abzugsfähige oder nicht abzugsfähige) USt in Kennzahl 9233". The quote is right, so (b) differs for certain (gross method only). Confidence of (b): high.

### Q-79 Which income counts for the turnover limits
- **Provisional answer.** (a) By the day of supply (not payment): UStR Rz 995; for a payer's credit note the amount is the net consideration. (b) No: sales of assets are auxiliary transactions and are left out of the small-business limit ("außer Hilfsgeschäfte ... einschließlich Geschäftsveräußerungen", Rz 995, § 6 Abs 1 Z 27). MARIE counts them, which is too narrow on the safe side only: it can wrongly end the exemption. Also only supplies taxable in Austria count (Rz 995), so services to a business abroad (place abroad) are not in the small-business limit. (c) § 131b BAO says only "Jahresumsatz" and "Barumsätze" without net or gross; § 125 BAO ties "Umsätze" to § 1 Abs 1 Z 1, 2 UStG (net by nature); net is likely; no official source said so. (d) First year: expected turnover of the year of start, converted to a year if shorter (Rz 2777), against 100 000 Euro (§ 21 Abs 2).
- **Basis.** UStR Rz 995, 996, 2751, 2776, 2777 [read]; § 6 Abs 1 Z 27, § 21 Abs 2 UStG [read]; § 131b, § 125 BAO [read via fetch tool].
- **Confidence.** high for (a), (b), (d); medium for (c).
- **MARIE.** differs on (b) (counts, should leave out) and on (d) (nothing; should use the forecast).
- **Stays for the advisor.** (c).
- **Main session, 2026-12-17.** (b) read in § 6 Abs 1 Z 27 UStG and Rz 995. MARIE counts such a sale knowingly and says so on the monitor (`auxiliary_transactions_counted`).

### Q-80 The private share of telephone, internet and similar costs
- **Provisional answer.** (a) The split of input tax at booking is allowed: a service may be assigned to the business only in the part actually used for it, if at least 10 % is business use, with a written notice to the Finanzamt by the end of the assessment period; the alternative is full assignment with the private use taxed as self-supply (§ 3a Abs 1a Z 2). UStR Rz 1902 gives a computer as example and names no telephone; the rule is general. The written notice is the point MARIE does not model. (b) An estimate is allowed where records are missing: Rz 1657 accepts estimates and a private share to be sorted out; for a home telephone line the business calls must be proven by records or estimated. (c) Income tax: the expense is reduced by the private share, or the private use is a withdrawal of use (Rz 480); no specific line was found; E 2 note 17.3 (per MARIE's note) allows entering the tax-relevant value without correction line, so "line simply lower" is fine.
- **Basis.** § 12 Abs 2 Z 1 lit b, § 3a Abs 1a Z 2 UStG [read]; UStR Rz 1902, 1903 [read]; EStR Rz 480, 1564, 1657 [read]; E 2 note 17.3 [not read].
- **Confidence.** medium (no Rz for telephone/internet in VAT).
- **MARIE.** agrees on (a), (b), (c); should add a reminder of the written notice for the split (or document the assignment in the company data).
- **Stays for the advisor.** Whether to let the person prove the share, and the notice.
- **Main session, 2026-12-17.** Read in the law: § 12 Abs 2 Z 1 lit b covers supplies and services and ends "Diese Zuordnung hat der Unternehmer bis zum Ablauf des Veranlagungszeitraumes dem Finanzamt schriftlich mitzuteilen." For costs of 2026 the notice is due by 2026-12-31. What follows from a missing notice was not looked up.

### Q-81 The recapitulative statement: period of a service invoiced in advance, cancellations
- **Provisional answer.** (a) The statement for a service is made for the period in which the service is performed ("in dem die steuerpflichtige sonstige Leistung ausgeführt wird"); an advance invoice or payment does not move it. (b) The law only requires correcting a statement that was wrong or incomplete, within one month; a later cancellation or reduction of a statement that was right is not mentioned in the passages read. Neither the original nor the later period is supported by a source. (c) Not found: no passage on an invalid UID on the supply day; the law asks for the UID "unter der die Leistungen erbracht worden sind".
- **Basis.** Art 21 Abs 3, 6 Z 3, 7, 8 UStG (Anhang) [read at RIS]; UStR Rz 4186, 4188 [read]; BMF information on ZM [not read].
- **Confidence.** high for (a); low for (b), (c).
- **MARIE.** agrees on (a); (b) the assumption has no source; by analogy to § 16 Abs 1 UStG the later period would take the change (inference).
- **Stays for the advisor.** (b), (c).

### Q-82 Intra-Community supplies of goods: the small business, the place of delivery, the period
- **Provisional answer.** (a) The small-business exemption has precedence over the "real" exemptions including the intra-Community supply (not for new vehicles), so no intra-Community supply and no ZM entry; the turnover counts towards the limit. (b) The law requires the proof "buchmäßig" (Art 7 Abs 3) and leaves the form of the transport proof to a regulation (not read); the buyer's country as place of delivery is a gap: the destination Member State is part of the proof; a delivery address would be safer. (c) Yes: the period of the invoice, at the latest the period of the month after the supply (Art 21 Abs 7).
- **Basis.** UStR Rz 997 [read]; Art 6 Abs 1, Art 7 Abs 1, 3, Art 21 Abs 3, 7 UStG (Anhang) [read at RIS]; regulation on proof [not read].
- **Confidence.** high for (a), (c); medium for (b).
- **MARIE.** agrees on (a), (c); (b): consider a delivery address field for goods.
- **Stays for the advisor.** (b) which transport proofs are acceptable.
