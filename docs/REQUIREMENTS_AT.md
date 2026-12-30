# MARIE – Requirements Austria

Status: planning draft. Research date **2026-11-24**. This document is the
basis for the Austrian country module. It is **not tax or legal advice**, and
every rule in it must be reviewed by an Austrian tax advisor before the module
is released (see [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md)).

## 0. How to read this document

### Sources and confidence

Every statement carries a source and a confidence mark:

| Mark | Meaning |
|---|---|
| **[V]** | Verified by the main planning session directly in the consolidated law text at RIS on 2026-11-24 ("tagesaktuelle Fassung"). |
| **[L]** | Read by a research agent in the RIS law text or in an official PDF extracted as plain text. Not re-checked by the main session. |
| **[W]** | From an official or chamber web page read through a summarising fetch tool. Wording may be paraphrased. |
| **[S]** | Secondary source only (chamber opinion, consultancy, search snippet). |
| **[G]** | From the BMF VAT guidelines (UStR 2000) in the version of **10 December 2025** (GZ 2025-0.986.432), supplied by the project owner as a PDF and read directly as extracted text. Exact wording, but an interpretation aid of the administration, not law. See section 13. |
| **[?]** | Not verified. Treated as open. |

RIS links follow one pattern, abbreviated below as `RIS <law> § n`:

`https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=<no>&Paragraf=<n>`

| Law | Gesetzesnummer |
|---|---|
| UStG 1994 (VAT act) | 10004873 |
| EStG 1988 (income tax act) | 10004570 |
| BAO (federal fiscal code) | 10003940 |
| UGB (commercial code) | 10001702 |
| ABGB (civil code) | 10001622 |
| KSchG (consumer protection act) | 10002462 |
| E-Rechnung-UStV | 20003090 |

Frequently used official documents:

| Short name | Document |
|---|---|
| E2 2025 | BMF guide to forms E 1 and E 1a for 2025, version 14.11.2025: <https://formulare.bmf.gv.at/service/formulare/inter-Steuern/pdfd/2025/E2.pdf> |
| U30a 2026 | BMF guide to the VAT pre-return 2026, version 20.08.2025: <https://formulare.bmf.gv.at/service/formulare/inter-Steuern/pdfd/2026/U30a.pdf> |
| U1a 2025 | BMF guide to the annual VAT return 2025, version 03.10.2025 (cited by note number) |
| RK-Erlass 2026 | BMF decree BMF-AV Nr. 175/2026 (29.9.2026; replaces 2/2026 and 122/2026) on single recording, cash registers and receipts: <https://findok.bmf.gv.at/findok/iwg/84/84683/84683.1.pdf> |
| WKO e-invoice 2026 | WKO brochure of 31.3.2026: <https://www.wko.at/oe/news/e-rechnung-umsatzsteuer-detailinfos-31-3-2026.pdf> |
| USP | Unternehmensserviceportal, <https://www.usp.gv.at> |

German legal terms are kept in German on first use because they are the
terms users and forms use.

### Numbers

All thresholds, deadlines and rates below were read on a source page on the
research date. None is from memory. They change; the country module stores
each with its validity period and source.

---

## 0a. Profile of the first user

The first user is the project owner himself. As stated by him on
2026-11-25:

| Fact | Value | Consequence |
|---|---|---|
| VAT status | standard taxation (not Kleinunternehmer) | UVA is real from day one; Kleinunternehmer mode is tested with constructed data |
| VAT rate | 20 %; artist rules do not apply | default tax code |
| Customers | Austrian businesses, EU businesses, public bodies including federal | reverse-charge sales in the MVP; government e-invoice in phase 2 |
| Private customers | none stated | consumer rules for estimates are low priority |
| Goods | none; services and usage rights only | no goods-received book |
| Cash or card on site | rare, small amounts | payment method and simple cash receipt suffice; no cash register |
| Bank | Erste Bank / Sparkasse | File import of camt.053 statements; EBICS was declined for its price on 2026-12-04 ([ADR-0031](adr/0031-no-ebics-file-import-is-the-bank-connection.md)) |
| Filing today | UVA himself; annual return through a tax advisor | UVA file export is the right MVP scope; a tax advisor exists for the annual return and is the natural reviewer |
| sevdesk | plan "Buchhaltung Pro" with API | importer uses the API first |
| Hosting | NAS or mini PC (Proxmox or TrueNAS), or a Mac with Apple silicon; both equally | two supported deployment targets |

## 1. Summary: what the MVP really needs

| Area | MVP must | Can wait |
|---|---|---|
| Tax profile | VAT status as dated history (Kleinunternehmer / standard), VAT cash basis, gross or net method for profit, filing frequency | flat-rate schemes, accrual VAT |
| VAT | rates 20 / 13 / 10 % and exempt; reverse charge on purchased foreign services; reverse-charge invoices to EU business customers; recapitulative statement figures as a list; tax codes mapped to UVA lines | 4,9 % and 19 % rates, intra-community goods, imports, building services, recapitulative statement file |
| Kleinunternehmer | invoices without VAT, turnover monitor against the threshold and the tolerance, warning and guided switch | EU-wide scheme in other member states |
| Invoices | mandatory contents check, simplified invoice rule, numbering at issue, correction and cancellation documents, PDF, consent note for electronic delivery | deposit and final invoices, foreign-currency invoices, dunning |
| E-invoices | read ZUGFeRD/Factur-X, XRechnung, UBL, CII, ebInterface; write one EN 16931 format | Peppol sending, invoices to federal agencies, ViDA reporting (2030) |
| Receipts | checks of mandatory contents for input-tax deduction, storage of originals, retention | goods-received book |
| Profit (E/A) | cash-basis income and expense by category, asset register with depreciation, low-value assets, mapping to E 1a lines | E 1a-K, flat-rate schemes, investment allowances |
| UVA | computation per period with drill-down, internal UVA record, due-date reminder, XML export for FinanzOnline upload | web-service submission, annual return U 1, recapitulative statement |
| Annual | E 1a figures as a report with drill-down | XML transmission of the annual return |
| Records | immutability, change log, retention periods, complete export | |
| Cash | payment method on each payment, cash-turnover monitor with warning | cash-register functions (out of scope) |

Details and sources follow.

---

## 2. Cash-basis accounting (Einnahmen-Ausgaben-Rechnung)

### 2.1 Who may use it

- The surplus of business income over business expenses may be used as
  profit under § 4 Abs 3 EStG when no bookkeeping duty exists and books are
  not kept voluntarily. **[L]** RIS EStG § 4 (the exact conditional clause
  was not captured; re-read before quoting).
- Bookkeeping duty under tax law: businesses whose turnover exceeded
  **700 000 Euro in each of two consecutive calendar years** must keep books.
  **[V]** RIS BAO § 125 Abs 1: "dessen Umsatz (Abs. 2) in zwei aufeinander
  folgenden Kalenderjahren jeweils 700 000 Euro überstiegen hat".
- Commercial-law threshold: also 700 000 Euro revenue, effective from the
  second following year, or from the next year if exceeded by at least
  300 000 Euro. **[L]** RIS UGB § 189 Abs 1 Z 3, Abs 2.
- Open: whether and how these thresholds apply to income from independent
  professional work (§ 22 EStG). **[?]**

**MARIE:** monitor yearly turnover and warn when the threshold is approached
or exceeded; point to the future double-entry mode.

### 2.2 Cash principle and its exceptions

- Income counts in the calendar year it is received; expenses in the year
  they are paid. **[L]** RIS EStG § 19 Abs 1 and 2.
- Regularly recurring income and expenses received or paid "kurze Zeit"
  before or after the turn of the year belong to the year they economically
  relate to. **[L]** RIS EStG § 19 Abs 1 Z 1. The law gives no number of
  days; the commonly cited number of days comes from the administration's
  guidelines and was **not verified**. **[?]**
- Certain prepayments (among others rent, consulting, administration costs)
  must be spread over the period they cover unless they concern only the
  current and the following year. **[L]** RIS EStG (locator uncertain:
  § 4 Abs 6 or § 19 Abs 3). **[?]**
- Depreciable fixed assets are not expensed when paid but through
  depreciation (2.4). **[L]** RIS EStG § 4 Abs 3, § 7.
- Pass-through amounts collected and paid on behalf of someone else are
  neither income nor expense. **[L]** RIS EStG § 4 Abs 3.
- Private withdrawals and contributions are not business income or expense.
  **[L]** as above.

**MARIE:** `entry_date` is the payment date; a period-assignment override
exists for the recurring-payment rule and for spreading prepayments; assets
go through the asset register.

### 2.3 VAT inside the profit calculation: gross or net method

- The taxpayer chooses whether VAT is treated as a pass-through item.
  **[L]** RIS EStG § 4 Abs 3.
- Gross method: VAT charged is income when received, VAT paid to the tax
  office is an expense when paid; income and expenses are recorded including
  VAT. **[L]** E2 2025, note 18.3.
- Net method: VAT is in neither income nor expenses. **[L]** BMF form aid
  E 1a-K-EN 2025, footnote 2.
- If all turnover is VAT-exempt without input-tax deduction (for example
  Kleinunternehmer), the gross method must be ticked. **[L]** E2 2025, note 4.
- The choice must be stated on form E 1a every year. **[L]** E2 2025, note 4.

**MARIE:** `profit_vat_treatment` on the tax profile period; forced to gross
for Kleinunternehmer; every line stores net, tax and gross so both views can
be computed.

### 2.4 Fixed assets, depreciation, low-value assets

- An asset register is required for cash-basis taxpayers, with: exact
  designation, acquisition date, cost, supplier name and address, expected
  useful life, yearly depreciation amount, remaining value. **[L]** RIS EStG
  § 7 Abs 3.
- Straight-line depreciation over the usual useful life; declining-balance
  depreciation at a fixed rate of at most 30 % is allowed; half the yearly
  amount if the asset is used six months or less in the year. **[L]** RIS
  EStG § 7 Abs 1, 1a, 2.
- Low-value assets (geringwertige Wirtschaftsgüter): cost per asset up to
  **1 000 Euro** may be expensed immediately (an option). **[V]** RIS EStG
  § 13: "1 000 Euro nicht übersteigen (geringwertige Wirtschaftsgüter)".
  Whether the limit is measured net or gross for taxpayers without input-tax
  deduction was not verified. **[?]**
- Special rules for cars (deduction limits, no input tax) exist and were not
  researched in detail. **[?]**

**MARIE:** asset register in the MVP (a photographer's equipment makes this
unavoidable); straight-line with the half-year rule first; the "expense now
or capitalise" suggestion comes from the country module.

### 2.5 Flat-rate schemes (not in the MVP, but the model must allow them)

| Scheme | Rule | Source |
|---|---|---|
| Basispauschalierung | from assessment year 2026: 15 % of turnover, at most 63 000 Euro; 6 % for certain activities, at most 25 200 Euro; previous year's turnover at most 420 000 Euro | **[V]** RIS EStG § 17 Abs 1, Abs 2 Z 2 |
| same, assessment year 2025 | 13,5 % and a turnover limit of 320 000 Euro | **[L]** E2 2025, note 54 |
| Kleinunternehmerpauschalierung | 45 % of business income, at most 24 750 Euro; 20 %, at most 11 000 Euro, for service businesses; requires the VAT small-business exemption | **[V]** (45 % / 24 750) and **[L]** (20 % / 11 000) RIS EStG § 17 Abs 3a |
| Artists and writers | separate regulation, flat rate for certain expenses | **[L]** E2 2025, note 8; applicability to photographers **[?]** |

The example of two different values for 2025 and 2026 shows why every rule in
the module is versioned by year.

### 2.6 Basic allowance on profit (Grundfreibetrag)

15 % of profit on the first 33 000 Euro, at most 4 950 Euro per person and
year, granted without investment. **[L]** RIS EStG § 10 Abs 1; E2 2025,
note 83. Computed at tax-return level (E 1a line 9221), not in the books.

### 2.7 Record-keeping duties

- Taxpayers without books must record business income and expenses and total
  them at year end. **[L]** RIS BAO § 126 Abs 2.
- VAT records: payments received (for cash-basis VAT), separated by tax rate
  and exempt turnover, reverse-charge turnover separately, with totals per
  filing period. **[L]** RIS UStG § 18 Abs 1–3.
- Goods-received book (Wareneingangsbuch) for commercial businesses buying
  goods for resale or processing. **[L]** RIS BAO § 127, § 128. Whether the
  first user needs one depends on his classification. **[?]**
- Entries should be made in time order, completely, correctly and promptly;
  the stated limit is one month and 15 days after the end of the month
  (quarter, for quarterly VAT filers). **[L]** RIS BAO § 131 Abs 1 Z 2.

### 2.8 Social insurance (SVS)

No interface is needed. The final contribution base is taken from the income
tax assessment. **[L]** SVS information sheet, <https://www.svs.at/PVNZ>.
MARIE needs a category for own compulsory insurance contributions (E 1a line
9225).

---

## 3. VAT (Umsatzsteuer)

### 3.1 Rates

**[V]** RIS UStG § 10, version in force since 01.07.2026:

| Rate | Scope (abbreviated) | Paragraph |
|---|---|---|
| 20 % | standard rate | Abs 1 |
| 4,9 % | supplies and imports of goods listed in Anlage 3; new since 01.07.2026 | Abs 1a |
| 10 % | reduced rate (Anlage 1 goods and other listed supplies) | Abs 2 |
| 13 % | reduced rate, among others "die Umsätze aus der Tätigkeit als Künstler" (Abs 3 Z 4) | Abs 3 |
| 19 % | supplies in Jungholz and Mittelberg | Abs 4 |

**First user:** the project owner stated on 2026-11-25 that the rules for
artists do not apply to the photographer. His services are therefore taxed
at the standard rate of 20 %; the 13 % artist rate and the artists'
flat-rate regulation are not used. The module still lets the user choose the
tax code per item, because other users may be artists.

### 3.2 Small-business exemption (Kleinunternehmerregelung)

**[V]** RIS UStG § 6 Abs 1 Z 27:

- Threshold: turnover of **55 000 Euro** not exceeded in the previous
  calendar year and not yet in the current one ("die Umsatzgrenze von
  55 000 Euro (Kleinunternehmergrenze)").
- Certain auxiliary and exempt turnover is left out of the calculation.
- When the threshold is exceeded, the exemption no longer applies from that
  point. If it is exceeded by **not more than 10 %**, the exemption may still
  be used until the end of the calendar year.
- The threshold is not computed on a notional net basis ("nicht auf die
  Bemessungsgrundlage bei unterstellter Steuerpflicht abzustellen"); the WKO
  describes it as a gross limit. **[W]**
  <https://www.wko.at/steuern/kleinunternehmerregelung-umsatzsteuer>
  (Stand 01.06.2026).

Further rules:

- No input-tax deduction. **[W]** USP, "Kleinunternehmen".
- Waiver (option for standard taxation): only from the start of a calendar
  year, binding for at least five calendar years. **[L]** RIS UStG § 6 Abs 3.
- Invoices: no VAT may be shown. VAT shown anyway on an invoice to a business
  is owed until the invoice is corrected. **[L]** RIS UStG § 11 Abs 12;
  **[W]** WKO page above.
- Note on the invoice: the law prescribes no wording. § 11 Abs 1 Z 3 lit e
  requires a note for tax exemptions in general; the WKO recommends
  "Umsatzsteuerfrei aufgrund der Kleinunternehmerregelung". The guidelines
  say a reference to the exemption suffices and the legal provision need not
  be cited (Rz 1546). **[G]** MARIE prints the note by default.
- EU-wide scheme: exists since 2025 with a union-wide turnover threshold of
  100 000 Euro. **[L]** RIS UStG § 6 Abs 1 Z 27. The procedure for an
  Austrian business to use the exemption in other member states was not
  researched. **[?]**
- Reverse charge on purchased foreign services when the buyer is a
  Kleinunternehmer: the tax is owed, without deduction. **[G]** Important
  for the first user if he is a Kleinunternehmer buying foreign software
  subscriptions: such periods need an internal UVA and a payment.

How the threshold is measured and what happens on exceeding it, per the
guidelines **[G]**:

- Turnover counts by the **date the supply was performed, not the date of
  payment** (Rz 995). Reverse-charge purchases and intra-community
  acquisitions do not count (Rz 995).
- Exceeded by not more than 10 %: the exemption continues until the end of
  the calendar year and cannot be used from 1 January of the next year
  (Rz 996, example 1).
- Exceeded by more than 10 %: the exemption ends immediately, for the supply
  that crosses the tolerance limit and all later ones (Rz 996, example 2).
  Earlier supplies of the year stay exempt.
- A small business still owes import VAT, acquisition tax, tax shown on
  invoices, and the tax owed as recipient under reverse charge (section
  "6.1.27", paragraph before 6.1.27.2.2; Rz 994 area).
- The exemption applies automatically, without application (Rz 994 area).

**MARIE:** turnover monitor with three states (below, within tolerance,
exceeded), computed on **service dates** of issued invoices, which is a
different basis from the cash-basis profit and VAT figures; a guided switch
that ends the current tax profile period and starts a standard one from the
supply that crosses the tolerance limit, or from 1 January after a year
within the tolerance; invoice templates and tax codes follow the profile
valid on the service date. Because the crossing supply itself is already
taxable, MARIE must warn **before** an invoice is issued that would cross
the limit.

### 3.3 When VAT is due: cash basis (Istbesteuerung)

- Businesses carrying out activities of the kind in § 22 Z 1 EStG, and
  businesses not obliged to keep books for commercial or agricultural
  activities, and others with total turnover up to 110 000 Euro in one of the
  two preceding years, compute VAT on payments received. **[V]** RIS UStG
  § 17 Abs 1 and 2.
- For such businesses, input-tax deduction additionally requires that the
  payment has been made (not for businesses above 2 000 000 Euro turnover).
  **[V]** RIS UStG § 12 (text: "zusätzliche Voraussetzung, dass die Zahlung
  geleistet worden ist").
- Tax owed by the recipient under reverse charge arises at the end of the
  month in which the service was performed, independent of invoice or
  payment. **[L]** U1a 2025, note 19.

**MARIE:** `vat_basis = cash` is the MVP default for Austria; `tax_point_date`
equals the payment date for ordinary sales and purchases, and the service
month for reverse-charge purchases. This is the reason the model separates
`entry_date` and `tax_point_date`.

### 3.4 Foreign services purchased (reverse charge)

- Place of supply for services to a business is where the recipient runs the
  business. **[L]** RIS UStG § 3a Abs 6.
- If the supplier has no business seat in Austria, the recipient owes the
  tax. **[L]** RIS UStG § 19 Abs 1.
- The tax is declared in UVA line 057 and deducted as input tax in line 066
  where deduction is allowed. **[L]** U1a 2025, notes 19 and 30.

**MARIE:** a tax code "reverse charge, foreign service" that creates both
sides; suggested by the resolver when the supplier is foreign and the
receipt shows no Austrian VAT.

### 3.5 Outgoing services to EU businesses, recapitulative statement

- Invoices for services where the EU recipient owes the tax must show the
  recipient's VAT ID and a reference to the recipient's liability; no tax is
  shown. **[L]** RIS UStG § 11 Abs 1a.
- Such supplies must be reported in a Zusammenfassende Meldung, filed
  electronically. **[W]** USP, "Zusammenfassende Meldung (ZM)". Periods and
  deadlines were read only in summary and must be checked. **[?]**

The first user has EU business customers. Decided on 2026-11-25: the MVP
issues these invoices correctly and shows the recapitulative statement
figures as a list for manual entry; file and submission follow in phase 2.
Periods and deadlines of the statement must be verified before that.

---

## 4. VAT pre-return (UVA) and FinanzOnline

### 4.1 Periods and deadlines

- Due on the **15th day of the second month following** the filing period;
  payment due the same day. **[V]** RIS UStG § 21 Abs 1.
- Filing period is the calendar quarter if the previous year's turnover did
  not exceed **100 000 Euro**, otherwise the month; monthly filing may be
  chosen. **[V]** RIS UStG § 21 Abs 2.
- The pre-return counts as a tax return and must be transmitted
  electronically. **[L]** RIS UStG § 21 Abs 1.

### 4.2 When it must be filed

- Businesses whose previous year's turnover did not exceed **55 000 Euro**
  need not file if the computed payment is made in full by the due date or no
  payment arises. **[L]** Regulation BGBl. II 206/1998 § 1,
  <https://www.ris.bka.gv.at/eli/bgbl/ii/1998/206/P1/NOR40267483>; U30a 2026.
- In that case an internal pre-return must be prepared and kept with the
  records. **[L]** U30a 2026.
- A surplus (refund) can only be claimed by filing. **[L]** U30a 2026.
- Kleinunternehmer do not file pre-returns unless tax is payable in a period
  or the tax office asks. **[W]** WKO page on the small-business scheme.

**MARIE:** always compute the UVA per period and store it as an internal
record (`filing` with status `prepared`); tell the user whether filing is
mandatory, optional or needed to claim a refund; remind of the due date.

### 4.3 Form U 30 and its lines (Kennzahlen)

The module needs the mapping from tax codes to lines. Lines relevant for the
MVP:

| Line | Meaning | Confidence |
|---|---|---|
| 000 | total taxable supplies and services | **[L]** U1a 2025, note 1 |
| 001 | self-supply (Eigenverbrauch) | **[L]** note 2 |
| 021 | part of 000 where the recipient owes the tax | **[L]** U30a 2026 |
| 011, 017 | exempt exports; exempt intra-community supplies | **[L]** note 4 |
| 019, 020 | exempt turnover without input-tax deduction | **[L]** notes 9, 11 |
| 022 | taxed at 20 % | **[S]** WKO UVA page |
| 029 | taxed at 10 % | **[S]** WKO UVA page |
| 006 | taxed at 13 % | **[L]** form U 30 2026, item 4.17 |
| 037 | taxed at 19 % | **[L]** note 15 |
| 124 | taxed at 4,9 % (new from 07/2026) | **[L]** BMF UVA structure 07/2026 |
| 056 | tax owed because shown on an invoice | **[L]** note 18 |
| 057 | tax owed as recipient (foreign supplier) | **[L]** note 19 |
| 070, 071, 072 … | intra-community acquisitions | **[L]** notes 21–24 |
| 060 | total input tax | **[L]** note 25 |
| 061, 083 | import VAT | **[L]** notes 27, 28 |
| 065 | input tax on intra-community acquisitions | **[L]** note 29 |
| 066 | input tax for line 057 | **[L]** notes 19, 30 |
| 062, 063, 067, 090 | input tax not deductible; corrections | **[L]** notes 32–35 |

The complete line table, read from the official form U 30 for 2026 and the
XSD "ab 07/2026", is in
[spikes/0004-finanzonline-uva-notes.md](spikes/0004-finanzonline-uva-notes.md).
It settles the lines that were unverified here: 006 (13 %), 008 (13 %,
intra-community acquisitions), 012 (Lohnveredelungen), 015, 016
(Kleinunternehmer), 018 (new vehicles), 125 (4,9 %, acquisitions). **[L]**
The XML carries bases and a few tax amounts; the tax per rate line and the
payable amount (line 095) are computed by FinanzOnline. **[L]** XSD.

Rule to implement: if a line's base becomes negative, the line is reported
as zero and the amount goes into the correction line. **[L]** U30a 2026.

### 4.4 Electronic submission

Three ways exist; the MVP implements the second.

1. **FinanzOnline web form.** Manual entry. MARIE supports it by showing the
   values line by line.
2. **XML file upload.** The BMF publishes the structure, an XSD and
   validation rules for the U 30 ("ab 07/2026", dated 24.04.2026) on
   <https://www.bmf.gv.at/services/finanzonline/informationen-fuer-softwarehersteller/softwarehersteller-erklarungen-und-antraege.html>.
   **[L]** XSD:
   <https://www.bmf.gv.at/dam/jcr:2e90eb5d-ef76-48a8-922b-dbf62cc2f230/BMF_ERKLAERUNGS_UEBERMITTLUNG_U30_07_2026.xsd>.
   A test transmission exists whose data "nicht als eingebracht gelten".
   **[W]**
   <https://www.bmf.gv.at/services/finanzonline/informationen-fuer-softwarehersteller/datenstromuebermittlung.html>
3. **Web service.** The File Upload web service accepts the same XML
   (`art=U30`; also `JAHR_ERKL` for annual returns and `U13` for the
   recapitulative statement) with a parameter for production or test. It
   needs a FinanzOnline participant, a dedicated web-service user created by
   the participant, and a session from the Session web service, whose login
   takes a `herstellerid` defined as the software producer's VAT ID. **[L]**
   <https://www.bmf.gv.at/dam/jcr:7f3258d4-5d58-455d-9bfe-a352a4effd73/BMF_File_Upload_Webservice_2.pdf>
   (Stand 04.03.2026),
   <https://www.bmf.gv.at/dam/jcr:570753b2-d511-4194-a03e-33f0ac7371ec/BMF_Session_Webservice_2.pdf>.

Open points: **[?]**

- No separate sandbox and no registration procedure for software producers
  was found; only the test flag. What an open-source project without its own
  VAT ID enters as `herstellerid` is unclear.
- The documents contradict each other on character encoding (UTF-8 versus
  ISO-8859-1).
- How a quarter is expressed in the period fields is still inferred (first
  to last month); the test transmission will show.
- The validation-rules PDF has been read (spike 0004); how the payable
  amount is computed and rounded is defined in none of the documents.
- How a corrected return is marked in the XML was not found.

**MARIE:** MVP generates the XML file and validates it against the XSD; the
user uploads it in FinanzOnline (first with the test transmission).
Web-service submission is a later phase and is never available to agents.

### 4.5 Annual VAT return (U 1)

Assessed after the calendar year; transmitted electronically. **[L]** RIS
UStG § 21 Abs 4. Deadline: end of April of the following year, end of June
when transmitted electronically. **[L]** RIS BAO § 134 Abs 1. Kleinunternehmer
within the threshold with no tax payable need not file. **[L]** RIS UStG
§ 21 Abs 6. After the MVP: MARIE shows the yearly totals per line.

---

## 5. Income tax form E 1a

### 5.1 Forms

- E 1a is the supplement to the income tax return E 1 for sole proprietors,
  one per business and per financial year. **[L]** E2 2025, part B, notes
  1.1–1.6.
- **E 1a-K** is the shorter variant for small entrepreneurs (the name is
  E 1a-K, not E 1a-1). It must be used when profit is determined only by the
  small-entrepreneur flat rate, and may be used for a complete cash-basis
  calculation below a turnover limit. **[L]** BMF form aid E 1a-K-EN 2025
  (an English translation aid; the limits must be read in the German form).
- The latest published forms and guide found are for 2025. Forms for 2026
  were not yet available on the research date; the XML structure for the
  2026 annual return is published (dated 04.11.2026). **[L]**
  <https://www.bmf.gv.at/dam/jcr:01c68863-08e0-490d-8270-5014a5dc0a2c/BMF_Allgemeines_Jahreserklaerung_2026.pdf>

### 5.2 Lines for cash-basis taxpayers

Source for all: **[L]** E2 2025, part B, notes 17–56.

Income:

| Line | Meaning |
|---|---|
| 9040 | revenue from goods and services (mandatory field) |
| 9050 | income for which a § 109a notification was issued (mandatory field) |
| 9060 | income from fixed assets, withdrawal values |
| 9090 | other business income |
| 9093 | VAT collected (gross method with net presentation only) |

Expenses:

| Line | Meaning |
|---|---|
| 9100 | goods, raw and auxiliary materials |
| 9110 | external staff and third-party services |
| 9120 | own staff |
| 9130 | depreciation including low-value assets expensed immediately |
| 9134 | declining-balance depreciation |
| 9150 | maintenance |
| 9160 | travel expenses including mileage and per diems |
| 9165 | flat amount for public-transport passes |
| 9170 | vehicle costs (without depreciation, leasing, mileage) |
| 9180 | rent and leasing |
| 9190 | commissions, licence fees |
| 9200 | advertising and representation, donations, tips |
| 9210 | book value of disposed assets |
| 9215 / 9217 | small / large home-workplace flat amount |
| 9216 | ergonomic furniture |
| 9220 | interest and similar expenses |
| 9225 | own compulsory insurance contributions |
| 9230 | other business expenses (balance) |
| 9233 | VAT paid (gross method with net presentation only) |
| 9259 | flat-rate business expenses |

Profit-level: 9221 basic allowance; 9227 / 9229 investment-related allowance.

Every income not belonging to 9040–9080 goes to 9090; every expense without
its own line goes to 9230. **[L]** E2 2025, note 17.5.

**MARIE:** the Austrian chart template is built so that every category maps
to exactly one E 1a line; the E 1a view shows each line with drill-down. The
texts for lines 9190 and 9210 and the rules for partly deductible expenses
(for example business meals) were not read in full and must be completed
from the guide. **[?]**

### 5.3 Deadlines and transmission

- Income tax return: end of April of the following year on paper, end of
  June electronically. **[L]** RIS BAO § 134 Abs 1.
- E 1 with E 1a can be transmitted as XML (annual return, `JAHR_ERKL`).
  **[L]** BMF annual-return structure 2026. Whether E 1a-K can be transmitted
  this way is not stated. **[?]**

MVP: report only. Transmission of the annual return is a later phase; the
income tax return contains personal matters outside MARIE's scope.

---

## 6. Invoices (Rechnungsmerkmale)

### 6.1 Duty and deadline

- A business must issue invoices for supplies to other businesses and to
  legal persons; for other supplies it is entitled to. **[L]** RIS UStG § 11
  Abs 1 Z 1.
- Deadline: within **six months** after the supply. **[V]** RIS UStG § 11
  Abs 1 Z 1. For services in other EU states where the recipient owes the
  tax: by the 15th of the following month. **[L]** § 11 Abs 1 Z 2.

### 6.2 Mandatory contents

**[L]** RIS UStG § 11 Abs 1 Z 3 lit a–i (lit b and h also **[V]**):

| | Content |
|---|---|
| a | name and address of the supplier |
| b | name and address of the recipient; for invoices with a total above **10 000 Euro** also the recipient's VAT ID, if the supplier is established in Austria and the supply is to a business |
| c | quantity and usual designation of goods, or kind and scope of the service |
| d | day of supply or period of the service |
| e | the consideration (net amount) and the tax rate; for an exemption, a note that an exemption applies |
| f | the tax amount; for invoices in another currency additionally in Euro |
| g | issue date |
| h | a consecutive number "mit einer oder mehreren Zahlenreihen, die zur Identifizierung der Rechnung einmalig vergeben wird" |
| i | the supplier's VAT ID, where supplies give the right to input-tax deduction |

Supplies at different rates must be separated by rate. **[L]** § 11 Abs 5.

### 6.3 Simplified invoice (Kleinbetragsrechnung)

**[V]** RIS UStG § 11 Abs 6: for invoices whose total does not exceed
**400 Euro**, or which are issued by a business using the small-business
exemption, these contents suffice besides the issue date: supplier name and
address; quantity and designation or kind and scope; day or period of
supply; consideration and tax in one sum; the tax rate. **[L]** for the list.
Not available where an invoice duty exists for supplies in other EU states.
The USP describes the 400 Euro as a gross amount. **[W]**

### 6.4 Numbering

Several number series are allowed (6.2 h). The law says nothing about gaps;
the administration's guidelines could not be read. **[?]**

**MARIE:** numbers are assigned at issue, never reused, drafts have none;
cancelled invoices keep their number.

### 6.5 Corrections and cancellations

- In the VAT act, "Gutschrift" means self-billing by the recipient, not a
  cancellation. **[L]** RIS UStG § 11 Abs 7, 8. MARIE therefore does not call
  correction documents "Gutschrift" in Austrian German without care; naming
  comes from the country module.
- Incorrectly shown tax is owed until the invoice is corrected towards the
  recipient. **[L]** § 11 Abs 12; tax shown by someone who makes no supply
  or is not a business is owed. **[L]** § 11 Abs 14.
- A correction is made by a correction note or a new invoice; a new number
  must reference the original invoice and its number. **[W]** WKO,
  <https://www.wko.at/service/steuern/Berichtigung_von_Rechnungen.html>
  (Stand 01.10.2026). No statutory rule on the form was found. **[?]**

### 6.6 Deposit and final invoices

Invoicing rules apply to payments received before the supply; a final
invoice must deduct the partial payments and the tax on them. **[L]** RIS
UStG § 11 Abs 1 Z 4. Built: [ADR-0023](adr/0023-advance-and-final-invoices.md).

### 6.7 Electronic invoices under current Austrian law

- An electronic invoice counts as an invoice if the recipient agrees, and
  only if authenticity of origin, integrity of content and legibility are
  ensured; these must be ensured for seven years. **[L]** RIS UStG § 11
  Abs 2.
- These are in any case ensured by, among others, an internal control
  procedure creating a reliable audit trail between invoice and supply, or by
  transmission via the Unternehmensserviceportal or Peppol. **[L]**
  E-Rechnung-UStV § 1.
- A PDF by e-mail is an electronic invoice needing the recipient's consent;
  consent needs no particular form. **[W]** USP, "E-Rechnung"; WKO FAQ (2018,
  under revision).

**MARIE:** consent note per customer; issued invoice files are stored
unchanged with a hash; the link invoice → payment → entry is the audit trail.

### 6.8 Retention of issued invoices

A copy of each issued invoice must be kept for **seven years**. **[V]** RIS
UStG § 11 Abs 2.

---

## 7. Record integrity and retention

### 7.1 Integrity (BAO § 131)

**[L]** RIS BAO § 131:

- Records must allow an expert third party to get an overview of the
  transactions within a reasonable time; individual transactions should be
  traceable from origin to settlement (Abs 1).
- The original content of an entry should not be made illegible; no changes
  whose nature leaves uncertain whether they were made originally or later
  (Abs 1 Z 6 lit a).
- Where data carriers are used, entries should not be changeable in a way
  that the original content is no longer visible; complete and correct
  recording should be verifiable through logging of data entry and of later
  changes (Abs 1 Z 6 lit b).
- The link between entries and between entries and receipts must be clearly
  demonstrable; totals must be traceable (Abs 2).
- Data carriers may be used if complete, ordered, content-identical
  reproduction is guaranteed until the end of the retention period; data
  must be provided on data carriers on request (Abs 3).

No Austrian equivalent of the German GoBD and no certification requirement
for bookkeeping software was found. This is absence of evidence. **[?]**

**MARIE:** this is the legal basis of
[ADR-0010](adr/0010-immutability-and-audit-log.md): immutable entries,
reversal instead of edit, change log, receipt links, complete export.

### 7.2 Retention (BAO § 132)

**[V]** RIS BAO § 132:

- Books, records and the related receipts must be kept for **seven years**,
  and longer while relevant for pending proceedings (Abs 1).
- The period runs from the end of the calendar year the entries were made
  for, or to which the documents relate (Abs 1). **[L]**
- Storage on data carriers is allowed if "die vollständige, geordnete,
  inhaltsgleiche und urschriftgetreue Wiedergabe" is guaranteed at all times
  until the period ends; for documents that exist only on data carriers the
  requirement of true-to-original reproduction does not apply (Abs 2).

Longer periods exist for special cases, for example 22 years for documents
concerning real estate. **[L]** RIS UStG § 18 Abs 10. Other longer periods
listed by the WKO were not verified in the law. **[S]**

### 7.3 Scanning paper receipts and destroying the originals

No statute or BMF guidance on this was found. The only statements are from
the WKO: destruction is permissible with an audit-proof archive and a
documented digitisation process (FAQ of 2018, marked as under revision), and
"scan and save to a USB stick" is not sufficient (page of 30.03.2026). **[S]**
<https://www.wko.at/steuern/aufbewahrungspflichten>

**MARIE:** stores originals write-once with hash and capture metadata, and
documents the capture process; it does **not** tell users that paper may be
destroyed. That statement needs a tax advisor's confirmation.

### 7.4 GDPR and retention

The right to erasure does not apply where processing is necessary to comply
with a legal obligation. **[L]** GDPR Art. 17(3)(b),
<https://eur-lex.europa.eu/legal-content/DE/TXT/HTML/?uri=CELEX:32016R0679>.
The Austrian data protection authority treated § 132 BAO as such an
obligation. **[L]** DSB, Datenschutzbericht 2018, p. 25,
<https://dsb.gv.at/sites/site0344/media/downloads/datenschutzbericht_2018.pdf>.

**MARIE:** bookkeeping records are retained until `retain_until`; data that
is not part of the records (for example contacts never invoiced) can be
deleted earlier.

---

## 8. Cash payments, receipts, cash registers

- Cash turnover includes payment by debit or credit card on site; not bank
  transfer, PayPal or online card payment not made in the presence of the
  supplier. **[L]** RIS BAO § 131b Abs 1 Z 3; RK-Erlass 2026, section 2.4.14.
- A cash register (electronic recording system with tamper protection) is
  mandatory from a yearly turnover of **15 000 Euro per business** if cash
  turnover exceeds **7 500 Euro**. **[V]** RIS BAO § 131b Abs 1 Z 2. Both are
  net amounts. **[L]** RK-Erlass 2026, section 3.8.
- Independent of these limits: cash transactions are recorded individually,
  also by cash-basis taxpayers, **[L]** RIS BAO § 131 Abs 1 Z 2 lit c, and a
  receipt must be issued for cash payments received. **[L]** RIS BAO § 132a.
- The decree, section 3.1.3.3 ("Sonstige Einrichtung"): "Sonstige
  Einrichtungen wie zB Fakturierungsprogramme, branchenspezifische
  Softwareprogramme, die der Erfassung der Barumsätze und Rechnungserstellung
  dienen, müssen ebenso den Vorgaben des § 131b BAO ... entsprechen und
  gemäß § 132a BAO Belege ausstellen können." **[L]** RK-Erlass 2026, section
  3.1.3.3.
- Whether MARIE falls under this (cash only as a payment method, no cash
  register function, owner below 15 000 / 7 500 Euro) is **open**: the text
  names programs that serve to record cash sales, and MARIE does not clearly
  fit, but the text does not exclude it. **[?]** Tax advisor, Q-36 in
  `docs/TAX_ADVISOR_QUESTIONS.md`.

**MARIE is not a cash register and says so.** This statement alone is no
safe harbour: section 3.1.3.3 looks at what a program does, not at what it
is called. MVP: every payment has a
method (transfer, cash, card on site, other); a monitor shows yearly turnover
and cash turnover against the two limits and warns early; a simple receipt
for a cash payment referring to the invoice number can be produced. Cash
register functions are out of scope.

---

## 9. Estimates and payment reminders

### 9.1 Estimates

- No formal content requirements were found.
- An offer binds the offeror during the acceptance period set. **[L]** RIS
  ABGB § 862.
- Towards consumers, the correctness of a cost estimate is deemed guaranteed
  unless the contrary is expressly stated, and a fee for preparing it is
  owed only if the consumer was told beforehand. **[L]** RIS KSchG § 5;
  RIS ABGB § 1170a.

**MARIE:** "valid until" on estimates; the Austrian module warns when nothing
printed on an estimate to a consumer says that it is non-binding (built
2026-12-30, ADR-0079). It offers no clause: the wording needs a lawyer. Unclear:
when an "Angebot" is a "Kostenvoranschlag" in this sense, and consumers abroad.

### 9.2 Late payment (after the MVP)

- Between businesses: statutory interest 9,2 percentage points above the
  base rate, and a flat 40 Euro for collection costs. **[L]** RIS UGB § 456,
  § 458.
- Otherwise 4 % per year. **[L]** RIS ABGB § 1000 Abs 1.
- The base rate changes; the current value was found only on a WKO page.
  **[S]** It must be configurable data, not a constant.

---

## 10. E-invoicing

### 10.1 EN 16931

- The European standard defines a semantic data model for the core of an
  invoice; two syntaxes are supported: UBL 2.1 and UN/CEFACT Cross Industry
  Invoice. **[W]** European Commission,
  <https://ec.europa.eu/digital-building-blocks/sites/spaces/DIGITAL/pages/467108926/Compliance%2Bwith%2BeInvoicing%2Bstandard>.
- A revised EN 16931-1:2026 has been published and the 2017 version formally
  withdrawn, but it remains compliant during a migration period. **[W]**
  <https://ec.europa.eu/digital-building-blocks/sites/spaces/DIGITAL/pages/467108661/European+Standard+and+Specifications>
  (page updated 24 June 2026). Sources disagree on the dates, and syntax
  bindings and validation rules for the 2026 version were described as
  pending in September 2026. **[?]**
- Official validation artefacts (Schematron) are published at
  <https://github.com/ConnectingEurope/eInvoicing-EN16931> under EUPL-1.2
  per the README. **[L]**

**MARIE:** implement against EN 16931:2017 artefacts now, keep the version of
the standard as a parameter.

### 10.2 Formats

| Format | Status read | Source |
|---|---|---|
| ZUGFeRD 2.5.2 / Factur-X 1.09.2 | published 4 August 2026; PDF/A-3 with embedded CII XML; profiles MINIMUM, BASIC WL, BASIC, EN 16931, EXTENDED, XRECHNUNG | **[W]** <https://fnfe-mpe.org/factur-x/factur-x_en/> |
| XRechnung 3.0 (bundle 3.0.2) | in force until at least 31.07.2027; 4.0 pre-release September 2026 | **[W]** <https://xeinkauf.de/xrechnung/versionen-und-bundles/> |
| ebInterface 6.1 | Austrian XML standard, not a usage specification of EN 16931 but mapped to it; 7.0 in preparation | **[W]** WKO/AUSTRIAPRO; <https://github.com/austriapro/ebinterface-standards> |
| Peppol BIS Billing 3.0 | a usage specification of EN 16931 in UBL; release 3.0.22 of 2026-10-28 | **[W]** <https://docs.peppol.eu/poacc/billing/3.0/> |

### 10.3 Austria today

- **No B2B obligation.** Structured electronic invoices are mandatory only
  for invoices to federal agencies; otherwise PDF invoices dominate, and
  electronic invoices need the recipient's consent. **[L]** WKO e-invoice
  2026; RIS UStG § 11 Abs 2.
- **Invoices to the federal government:** mandatory since 1.1.2014 on the
  basis of § 5 IKTKonG and the e-invoice regulation; channels are the
  Unternehmensserviceportal, a web service and Peppol. **[W]**
  <https://www.erechnung.gv.at/erb/de_AT/legal>. Accepted formats beyond
  ebInterface and UBL were not confirmed. **[?]**
- No announcement or draft law for a domestic B2B mandate was found. This is
  absence of evidence; the Ministry's site and the parliamentary consultation
  portal were not checked directly. **[?]**

### 10.4 EU: ViDA

**[L]** Council Directive (EU) 2025/516 of 11 March 2025,
<https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=OJ:L_202500516>:

| From | What |
|---|---|
| 14 April 2025 | member states may require electronic invoices for domestic supplies without the recipient's acceptance |
| 1 July 2030 | electronic invoices in a structured format complying with the European standard become the rule for the intra-EU business transactions subject to digital reporting; issuing them no longer depends on the recipient's acceptance |
| 1 January 2035 | existing national reporting systems must be aligned |

For an Austrian sole proprietor: affected from 2030 for cross-border EU
business transactions; domestic invoices unchanged unless Austria legislates.
Scope for Kleinunternehmer is unverified. **[?]**

### 10.5 Germany (relevant for incoming invoices and for the DE phase)

- Businesses must be able to receive e-invoices since 1 January 2025.
  **[W]** German Federal Ministry of Finance FAQ (29.10.2026),
  <https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html>.
- Issuing: paper or other formats with consent remain allowed until
  31 December 2026, and until 31 December 2027 for issuers with previous-year
  turnover up to 800 000 Euro. **[L]**
  <https://www.gesetze-im-internet.de/ustg_1980/__27.html>, Abs. 38.
- ZUGFeRD from 2.0.1 (except profiles MINIMUM and BASIC-WL) and XRechnung
  qualify. **[W]** same FAQ.

Consequence for Austria-first: Austrian users will receive e-invoices from
German suppliers. Reading them is an MVP feature.

### 10.6 Peppol

- End users connect through certified service providers; they need not be
  members. **[W]** <https://peppol.org/join/membership/>.
- Becoming a provider requires membership and certification with fees in the
  range of several thousand Euro per year. **[W]**
  <https://peppol.org/join/fees/>.

**MARIE:** a self-hosted instance cannot be its own access point. Peppol
sending is a later phase through a provider's API, behind a port.

### 10.7 What the MVP does

1. **Read** structured invoices: CII and UBL (XRechnung, Peppol BIS),
   ZUGFeRD/Factur-X PDFs, ebInterface; validate; no OCR.
2. **Write** one EN 16931 format for outgoing invoices: proposed
   ZUGFeRD/Factur-X profile EN 16931 (a PDF a human can read, with the
   structured data embedded), so one file serves all customers.
   A seller without VAT ID (the usual case for a Kleinunternehmer) must
   state a tax number and a seller identifier in the structured data,
   otherwise the invoice fails EN 16931 rules BR-E-02 and BR-CO-26 (found in
   [spike 0001](spikes/0001-hybrid-invoice.md)).
3. ebInterface writing, Peppol transport and invoices to federal agencies
   are phase 2 (decided 2026-11-25). The first user does invoice public
   bodies; until then he enters those invoices in the government portal by
   hand and records them in MARIE.

---

## 11. Migration from sevdesk

- The sevdesk API (OpenAPI version 2.0.0, token in the `Authorization`
  header) exposes contacts, invoices, offers, credit notes, vouchers, bank
  accounts and transactions, and export operations for invoices, vouchers
  (ZIP), transactions and contacts. **[L]**
  <https://api.sevdesk.de/openapi.yaml>
- sevdesk states the API is included in the plan "Buchhaltung Pro", with a
  footnote limiting this to the German system version. **[W]**
  <https://intercom.help/sevdesk/de/articles/9374668-sevdesk-api>.
  Availability for Austrian accounts is unverified. **[?]**
- sevdesk offers cash-basis accounting and an Austrian chart of accounts for
  Austrian customers. **[W]**
  <https://intercom.help/sevdesk/de/articles/9382213-einstellung-zu-buchhaltung-steuer>
- Not verified: rate limits, whether the voucher ZIP contains the original
  uploaded files, existence of a complete account export. **[?]**

**MARIE:** an importer package with two paths (API, and CSV/ZIP export files
as fallback); imported entries are marked `source = import`; a mapping
screen from sevdesk accounts to MARIE categories. The first step is a test
export from the first user's real account.

Decided on 2026-11-26 ([ADR-0017](adr/0017-rules-by-date-and-imported-years.md)):
closed years are imported as booked, with their sevdesk accounts as archived
accounts and without recomputing filings; the switch happens at a year
boundary with fixed assets, open items and the last VAT period taken over
explicitly; the mapping to MARIE categories becomes optional. Whether the
import alone satisfies the retention duty is a question for the tax advisor;
until then the unchanged export is kept as well. **[?]**

---

## 12. Consolidated list of unverified points

Tax classification of the first user (decides several defaults):

1. Photographer: decided by the owner on 2026-11-25 that the artist rules do
   not apply (20 % standard rate). Still open: goods-received book, and
   confirmation of the income type (commercial, § 23 EStG, is the planning
   assumption that follows from this).

Rules to confirm with a tax advisor or at the primary source:

2. (answered by the guidelines, section 13) Date logic when the
   small-business threshold is exceeded; invoice note.
3. (answered by the guidelines, section 13) Reverse charge on foreign
   services bought by a Kleinunternehmer.
4. Number of days for the recurring-payment rule at year end; locator of the
   prepayment rule.
5. Low-value asset limit net or gross without input-tax deduction; car rules.
6. Complete official label table of form U 30; lines for 13 %.
7. Invoice-number gaps: not addressed by law or guidelines. Correction
   documents are answered in section 13.
8. Destroying paper originals after scanning: answered for invoices in
   section 13 (Rz 1566); confirm that MARIE's storage meets the conditions
   and whether the same holds for receipts that are not invoices.
9. Whether recording cash payments makes MARIE a recording system under the
   cash-register rules.
10. Recapitulative statement: periods and deadlines.
11. E 1a-K limits in the German form; E 1a lines 9190 and 9210; partly
    deductible expenses; forms for 2026.
12. Bookkeeping thresholds for independent professionals.

Technical points to test:

13. FinanzOnline: `herstellerid` for an open-source project, encoding,
    quarterly period encoding, validation rules, test transmission.
14. sevdesk: API access for the Austrian account, export completeness.
15. EN 16931:2026 artefacts and migration period.
16. Formats accepted for invoices to the federal government.

Not researched at all: travel-expense rules beyond the form guide, home-office
rules in detail, income tax rates, anything about employees.

Method caveat: research agents read web pages through a summarising tool.
Statements marked [W] and [S] must be re-read at the source before any
wording is used in the product. Statements marked [V] were checked verbatim.

---

## 13. Findings from the VAT guidelines (UStR 2000, version of 10 December 2025)

Source: PDF supplied by the project owner, header "UStR 2000, GZ 09
4501/58-IV/9/00 idF GZ 2025-0.986.432 vom 10. Dezember 2025", 919 pages,
read as extracted text and cited by margin number (Rz). Two older versions
(2012 and 2023) were also supplied; only the 2025 version is used here,
because the older ones describe the small-business rule as it was before
2025.

The guidelines are the tax administration's interpretation aid. They bind
neither courts nor taxpayers, but they describe how tax offices apply the
law, and they are exact text rather than a summary. Still to do: a tax
advisor's confirmation, and a check whether a version newer than December
2025 exists.

| Topic | What the guidelines say | Rz | Effect on MARIE |
|---|---|---|---|
| Small-business threshold: basis | All supplies performed in the calendar year count, to businesses and private customers; the time of performance decides, not receipt of payment | 995 | the monitor uses service dates, not payments |
| Small-business threshold: gross | Unlike the rule until 31.12.2024, the threshold is not computed on a notional tax liability | 995 | amounts are taken as invoiced |
| Tolerance | Up to 10 % over: exemption until year end, not in the following year. More than 10 % over: exemption ends at once for the crossing supply and all later ones | 996, 1000 | switch logic in section 3.2; warning before the crossing invoice |
| Automatic application | For businesses run in Austria the exemption applies by law, without application; opting for taxation is possible | 994 | profile default for new organizations |
| Taxes a small business still owes | Import VAT, acquisition tax, tax owed because shown on invoices, tax owed as recipient under § 19 Abs 1 second sentence and Abs 1a–1e | 6.1.27, before 6.1.27.2.2 | reverse-charge tax code also for Kleinunternehmer, without deduction |
| Exemption note | A reference to the tax rate and the exemption suffices; the legal provision need not be cited | 1546 | short note text |
| Invoice number | Letters allowed if the consecutive designation is ensured; start freely chosen but systematic (even daily); several number ranges allowed if assignment is unambiguous; simplified invoices may be included | 1548–1552 | prefixes, yearly reset and separate sequences per document type are fine |
| Invoice number gaps | Not addressed | | MARIE avoids gaps by assigning numbers at issue |
| Correcting an invoice | Either a document referring to the original invoice that states the corrections, or a corrected invoice for the original one. The issuer must be able to prove that the recipient received it. A second invoice for the same supply without reference to the first can create tax liability under § 11 Abs 14 | 1533 | correction documents always reference the original; delivery of corrections is logged; re-issuing without reference is impossible |
| Collective corrections | Corrections for several invoices in one document are allowed | 1534 | later feature |
| Electronic invoice | Any electronic format (e-mail, PDF, text file, structured file); no particular transmission prescribed | 1564c | confirms section 6.7 |
| Consent | No form required; framework agreement, later consent or tacit practice suffices | 1564e | consent note stays optional |
| Internal control procedure | Matching the invoice against the payment claim or obligation, creating a reliable audit trail | 1564f | MARIE's link invoice → payment → entry; describe it in the user documentation |
| Same invoice in several formats | Issuing one electronic invoice in several formats (for example PDF and XML) triggers the same consequence as an unmarked copy, unless copies identical in their invoice contents are sent together (one e-mail with PDF and XML; simultaneous sending to several addresses, including the recipient's tax advisor) | 1565 | hybrid PDF, or PDF and XML in one message; never separately |
| Copies | Copies handed out must be marked as such, otherwise the tax shown is owed again | 1565 | re-sending marks the document as a copy |
| Paper invoices kept electronically | Allowed under § 132 Abs 2 BAO; then the paper invoice need not be kept. Immutability by technical means (examples: scanning to write-once media) or by technical and organisational measures together, which requires an audit-proof archive that by design allows the business no interference with immutability and undeletability. That requirement falls away if authenticity and integrity are ensured by an internal control procedure with a reliable audit trail | 1566 | supports capture and archive of supplier invoices; MARIE's write-once file store, hashes and audit trail are designed for this; a self-hoster with database access is the weak point to discuss with the advisor |
| Keeping electronic invoices | Authenticity, integrity and legibility from issue to the end of the retention period, for issuer and recipient; true-to-original reproduction not required | 1570 | store the received file unchanged |
| Artists | "Künstler" in § 10 Abs 3 Z 4 has the meaning of § 22 Z 1 lit a EStG; only turnover from the artistic activity itself is covered | 1386, 1387 | not applicable to the first user (owner's statement, 2026-11-25); kept for other users |
