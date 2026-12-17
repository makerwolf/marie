# Spike 0004: VAT pre-return (U 30) as FinanzOnline XML

- Date: 2026-11-25
- Question: can MARIE produce the U 30 as an XML file that is valid against the
  official BMF XSD for periods from 07/2026?
- **Result: yes, with limits.** Three sample returns and one return with every
  line validate against the XSD with `xmllint`. What FinanzOnline checks beyond
  the XSD (the content checks, test upload) was **not** tried: it needs a
  FinanzOnline account. Nothing here is reviewed by a tax advisor.

Marking used below: **[read]** = stated in an official document I read;
**[inferred]** = my conclusion, not stated.

## Sources (all downloaded on 2026-11-25 into `.tools/finanzonline/`, git-ignored)

| Short name | Document |
|---|---|
| Page | <https://www.bmf.gv.at/services/finanzonline/informationen-fuer-softwarehersteller/softwarehersteller-erklarungen-und-antraege.html> (links for "Umsatzsteuervoranmeldung ab 07/2026") |
| XSD | <https://www.bmf.gv.at/dam/jcr:2e90eb5d-ef76-48a8-922b-dbf62cc2f230/BMF_ERKLAERUNGS_UEBERMITTLUNG_U30_07_2026.xsd> ("Stand: 24.04.2026") |
| Sample | `BMF_ERKLAERUNGS_UEBERMITTLUNG_U30_07_2026.xml` (page link "XML-Struktur"), `/dam/jcr:3f623d28-613a-4bdd-90b7-9a62d452ff23/` |
| Structure | `BMF_Allgemeines_UVA_07_2026.pdf`, `/dam/jcr:52749d8a-c16f-4a4f-9fb2-2a8d6441fdb4/` (Stand 24.04.2026) |
| Rules | `BMF_Pruefungen_UVA_ab_07_2026.pdf`, `/dam/jcr:4180aed7-d33e-4949-b0ca-5999aaa185c6/` (Stand 24.04.2026) |
| Versions | `BMF_Dokumentenversion_UVA ab_07_2026.pdf`, `/dam/jcr:922a2cf9-e758-40c4-a671-1674044cced1/` (Stand 08.07.2026) |
| Form | U 30-PDF-2026, Version vom 13.03.2026, <https://formulare.bmf.gv.at/service/formulare/inter-Steuern/pdfs/2026/U30.pdf?open=download> (the link without `?open=download` and the `pdfd/2026/U30.pdf` path return an error page; the form page is <https://service.bmf.gv.at/service/anwend/formulare/show_det.asp?Typ=SD&MIdVal=47086&s=U30>) |
| U 30a | <https://formulare.bmf.gv.at/service/formulare/inter-Steuern/pdfd/2026/U30a.pdf> (Version vom 20.08.2025) |
| U 1a | <https://formulare.bmf.gv.at/service/formulare/inter-Steuern/pdfd/2025/U1a.pdf> (Ausfüllhilfe Umsatzsteuererklärung 2025; the 2026 one returns an error page) |
| File upload | <https://www.bmf.gv.at/dam/jcr:7f3258d4-5d58-455d-9bfe-a352a4effd73/BMF_File_Upload_Webservice_2.pdf> |
| Data stream | <https://www.bmf.gv.at/services/finanzonline/informationen-fuer-softwarehersteller/datenstromuebermittlung.html> |

The "Versions" document lists two blocks for the 124/125 change. The second is
headed "Vorläufige Veröffentlichung da das Gesetz noch nicht beschlossen ist!";
the document is dated 08.07.2026. **[read]** The XSD and the rules are dated
24.04.2026, i.e. before that date; re-check them before relying on them.

## Answers

### 1. Lines, element names, types, labels

All 45 lines of the XSD are in the table below. The label is the literal
wording of the form U 30-PDF-2026 (item number in the first column); the XSD
gives element names and types. **[read]** For lines 006, 008, 012, 015, 016,
018 the form settles it:

- **006** is "13% ermäßigter Steuersatz", base, item 4.17. **[read]**
- **008** is "13% ermäßigter Steuersatz" of the intra-community acquisitions, item 4.32. **[read]**
- **012** is "§ 6 Abs. 1 Z 1 iVm § 8 (Lohnveredelungen)", item 4.6. **[read]**
- **015** is "§ 6 Abs. 1 Z 2 bis 6 sowie § 23 Abs. 5 (Seeschiffahrt, Luftfahrt, grenzüberschreitende Personenbeförderung, Diplomaten, Reisevorleistungen im Drittlandsgebiet usw.)", item 4.7. **[read]**
- **016** is "§ 6 Abs. 1 Z 27 (Kleinunternehmer)", item 4.11, exempt without input tax deduction. **[read]**
- **018** is "Art. 6 Abs. 1, sofern Lieferungen neuer Fahrzeuge an Abnehmer ohne UID-Nummer bzw. durch Fahrzeuglieferer gemäß Art. 2 erfolgten.", item 4.9. **[read]**

The 4,9 % rate is **124** (supplies, item 4.15) and **125** (acquisitions, item
4.30). **[read]** Page "Allgemeines": "KZ124: 4,9 % ermäßigter Steuersatz NEU!".

Only the bases appear in the XSD. The form has a second column, "Umsatzsteuer",
for the rate lines (items 4.14 to 4.20 and 4.29 to 4.33); those fields carry
no line number and are **not** in the XSD: FinanzOnline computes them. **[read]**
The same holds for line 095 (items 7.1/7.2). **[read]**

What the amount in 056, 057, 048, 044, 032 and 065 means (tax or base): the
documents do not say it in one place. U 30a: "Unter der Kennzahl 057 ist auch
die auf Sie als Leistungsempfänger übergegangene Steuerschuld ... einzutragen",
and "die diesbezüglich übergegangene Steuer unter der Kennzahl 032 einzutragen";
U 1a note 29: "Unter der Kennzahl 065 ist die Summe der Erwerbsteuerbeträge laut
Kennzahlen 072 bis 088 anzugeben". The Prüfregel sum of the bases does not
contain them. So they are tax amounts. **[inferred]** (the form's column
placement of 056/057/048/044/032 is not visible in the text I extracted).

XSD types: `kz` = decimal 0.01 to 9999999999999.99; `kznull` = 0 to the same
(lines 000 and 070); `kzvorz` = signed (lines 063, 067, 090). **[read]**

| Line | Element | Type | Form | Label (form) |
|---|---|---|---|---|
| 000 | KZ000 | kznull | 4.1 | Gesamtbetrag der Bemessungsgrundlage für Lieferungen und sonstige Leistungen (ohne den nachstehend angeführten Eigenverbrauch) einschließlich Anzahlungen (jeweils ohne Umsatzsteuer) |
| 001 | KZ001 | kz | 4.2 | zuzüglich Eigenverbrauch (§ 1 Abs. 1 Z 2, § 3 Abs. 2 und § 3a Abs. 1a) |
| 021 | KZ021 | kz | 4.3 | abzüglich Umsätze, für die die Steuerschuld gemäß § 19 Abs. 1 zweiter Satz sowie gemäß § 19 Abs. 1a, 1b, 1c, 1d und 1e auf den Leistungsempfänger übergegangen ist. |
| 011 | KZ011 | kz | 4.5 | steuerfrei mit Vorsteuerabzug: § 6 Abs. 1 Z 1 iVm § 7 (Ausfuhrlieferungen) |
| 012 | KZ012 | kz | 4.6 | § 6 Abs. 1 Z 1 iVm § 8 (Lohnveredelungen) |
| 015 | KZ015 | kz | 4.7 | § 6 Abs. 1 Z 2 bis 6 sowie § 23 Abs. 5 (Seeschiffahrt, Luftfahrt, ...) |
| 017 | KZ017 | kz | 4.8 | Art. 6 Abs. 1 (innergemeinschaftliche Lieferungen ohne die ... Fahrzeuglieferungen) |
| 018 | KZ018 | kz | 4.9 | Art. 6 Abs. 1, sofern Lieferungen neuer Fahrzeuge ... |
| 019 | KZ019 | kz | 4.10 | steuerfrei ohne Vorsteuerabzug: § 6 Abs. 1 Z 9 lit. a (Grundstücksumsätze) |
| 016 | KZ016 | kz | 4.11 | § 6 Abs. 1 Z 27 (Kleinunternehmer) |
| 020 | KZ020 (+ `VST`) | kz | 4.12 | § 6 Abs. 1 Z (übrige steuerfreie Umsätze ohne Vorsteuerabzug) |
| 022 | KZ022 | kz | 4.14 | 20% Normalsteuersatz (base) |
| 124 | KZ124 | kz | 4.15 | 4,9% ermäßigter Steuersatz (base) |
| 029 | KZ029 | kz | 4.16 | 10% ermäßigter Steuersatz (base) |
| 006 | KZ006 | kz | 4.17 | 13% ermäßigter Steuersatz (base) |
| 037 | KZ037 | kz | 4.18 | 19% für Jungholz und Mittelberg (base) |
| 052 | KZ052 | kz | 4.19 | 10% Zusatzsteuer für pauschalierte land- und forstwirtschaftliche Betriebe (base) |
| 007 | KZ007 | kz | 4.20 | 7% Zusatzsteuer für pauschalierte land- und forstwirtschaftliche Betriebe (base) |
| 056 | KZ056 | kz | 4.21 | Steuerschuld gemäß § 11 Abs. 12 und 14, § 16 Abs. 2 sowie gemäß Art. 7 Abs. 4 |
| 057 | KZ057 | kz | 4.22 | Steuerschuld gemäß § 19 Abs. 1 zweiter Satz, § 19 Abs. 1c, 1e sowie gemäß Art. 25 Abs. 5 |
| 048 | KZ048 | kz | 4.23 | Steuerschuld gemäß § 19 Abs. 1a (Bauleistungen) |
| 044 | KZ044 | kz | 4.24 | Steuerschuld gemäß § 19 Abs. 1b (Sicherungseigentum, ...) |
| 032 | KZ032 | kz | 4.25 | Steuerschuld gemäß § 19 Abs. 1d (Schrott und Abfallstoffe, ...) |
| 070 | KZ070 | kznull | 4.26 | Gesamtbetrag der Bemessungsgrundlagen für innergemeinschaftlichen Erwerbe |
| 071 | KZ071 | kz | 4.27 | Davon steuerfrei gemäß Art. 6 Abs. 2 |
| 072 | KZ072 | kz | 4.29 | 20% Normalsteuersatz (acquisitions) |
| 125 | KZ125 | kz | 4.30 | 4,9% ermäßigter Steuersatz (acquisitions) |
| 073 | KZ073 | kz | 4.31 | 10% ermäßigter Steuersatz (acquisitions) |
| 008 | KZ008 | kz | 4.32 | 13% ermäßigter Steuersatz (acquisitions) |
| 088 | KZ088 | kz | 4.33 | 19% für Jungholz und Mittelberg (acquisitions) |
| 076 | KZ076 | kz | 4.34 | Nicht zu versteuernde Erwerbe: Art. 3 Abs. 8 zweiter Satz, im Bestimmungsland besteuert |
| 077 | KZ077 | kz | 4.35 | Erwerbe gemäß Art. 3 Abs. 8 zweiter Satz, die gemäß Art. 25 Abs. 2 im Inland als besteuert gelten |
| 060 | KZ060 | kz | 5.1 | Gesamtbetrag der Vorsteuern (ohne die nachstehend gesondert anzuführenden Beträge) |
| 061 | KZ061 | kz | 5.2 | Vorsteuern betreffend die entrichtete Einfuhrumsatzsteuer (§ 12 Abs. 1 Z 2 lit. a) |
| 083 | KZ083 | kz | 5.3 | Vorsteuern betreffend die geschuldete, auf dem Abgabenkonto verbuchte Einfuhrumsatzsteuer (§ 12 Abs. 1 Z 2 lit. b) |
| 065 | KZ065 | kz | 5.4 | Vorsteuern aus dem innergemeinschaftlichen Erwerb |
| 066 | KZ066 | kz | 5.5 | Vorsteuern betreffend die Steuerschuld gemäß § 19 Abs. 1 zweiter Satz, § 19 Abs. 1c, 1e sowie gemäß Art. 25 Abs. 5 |
| 082 | KZ082 | kz | 5.6 | Vorsteuern betreffend die Steuerschuld gemäß § 19 Abs. 1a (Bauleistungen) |
| 087 | KZ087 | kz | 5.7 | Vorsteuern betreffend die Steuerschuld gemäß § 19 Abs. 1b |
| 089 | KZ089 | kz | 5.8 | Vorsteuern betreffend die Steuerschuld gemäß § 19 Abs. 1d |
| 064 | KZ064 | kz | 5.9 | Vorsteuern für innergemeinschaftliche Lieferungen neuer Fahrzeuge von Fahrzeuglieferern gemäß Art. 2 |
| 062 | KZ062 | kz | 5.10 | Davon nicht abzugsfähig gemäß § 12 Abs. 3 iVm Abs. 4 und 5 |
| 063 | KZ063 | kzvorz | 5.11 | Berichtigung gemäß § 12 Abs. 10 und 11 |
| 067 | KZ067 | kzvorz | 5.12 | Berichtigung gemäß § 16 |
| 090 | KZ090 | kzvorz | 6 | Sonstige Berichtigungen |
| 095 | not in XSD | | 7.1/7.2 | Vorauszahlung (Zahllast) / Überschuss (Gutschrift); the form says "Ich beantrage die Verwendung des unter der Kennzahl 095 ausgewiesenen Überschusses zur Entrichtung von Abgaben." |

Full labels are in `packages/country-at/src/uva/lines.ts`. Lines 009 and 010
exist in older versions only: the rules say "Die Kennzahlen 009 und 010 sind
nur für Zeiträume bis 12/2021 bzw. 10-12/2021 zulässig." **[read]**

Other XML elements: `ARE` (value `J`: "Antrag für die Verwendung des
Überschusses zur Abdeckung von Abgaben") and `REPO` (`J`: "wenn ... am Postweg
Rechnungen in Kopie an das zuständige Finanzamt übermittelt werden"), both
inside `VORSTEUER`; `VST` inside `STEUERFREI` ("die nähere Erläuterung zum § 6
Abs. 1 Z"). **[read]** (Page "Allgemeines").

### 2. Header fields

Source: XSD, Sample, Structure. **[read]**

| Element | Required | Format and meaning |
|---|---|---|
| `INFO_DATEN/ART_IDENTIFIKATIONSBEGRIFF` | yes | fixed `FASTNR` |
| `IDENTIFIKATIONSBEGRIFF` | yes | "Die gültige Steuernummer des Übermittlers (FON-Teilnehmer)"; nine digits, 010000010 to 989999999 |
| `PAKET_NR` | yes | up to 9 digits, 1 to 999999999, chosen by the submitter |
| `DATUM_ERSTELLUNG type="datum"` | yes | xs:date |
| `UHRZEIT_ERSTELLUNG type="uhrzeit"` | yes | xs:time (`HH:MM:SS`) |
| `ANZAHL_ERKLAERUNGEN` | yes | 1 to 9999, number of `ERKLAERUNG` blocks |
| `ERKLAERUNG art="U30"` | yes | attribute `art` required (any string by the XSD) |
| `SATZNR` | yes | positive integer, up to 9 digits, chosen by the submitter |
| `ANBRINGEN` | yes | fixed `U30` |
| `ZRVON`, `ZRBIS` `type="jahrmonat"` | yes | xs:gYearMonth, `JJJJ-MM` |
| `FASTNR` | yes | taxpayer's tax number, same pattern. "Wird die UVA für den FON-Teilnehmer in eigener Sache eingereicht, so ist der Inhalt der Felder IDENTIFIKATIONSBEGRIFF und FASTNR ident." |
| `KUNDENINFO` | no | up to 50 characters, echoed in the result protocol |

There is no producer or software field in the U 30 XSD. **[read]** (the
`herstellerid` belongs to the session web service login, see REQUIREMENTS_AT 4.4).

Declaration type: there is exactly one, `U30`. The XSD has no field for a
correction ("Berichtigte Umsatzsteuervoranmeldung" is a checkbox on the paper
form; the rules mention "ARE nicht möglich bei einer Berichtigung" without
saying how a correction is marked). Left open.

Period: month = `ZRVON` and `ZRBIS` both `JJJJ-MM` of that month. Quarter =
`ZRVON` first month, `ZRBIS` last month of the quarter (e.g. 2026-07 and
2026-09). **[inferred]** No document states it; the XSD and the Sample only show
`JJJJ-MM` for both, the form has "2.2 für das Kalendervierteljahr ... bis ...",
the rules speak of "Kalendermonat/Kalendervierteljahr" and the file name says
"ab 7/2026 bzw. 3. Quartal 2026". Only FinanzOnline can confirm it.

### 3. Character encoding

- XSD line 1 and Sample line 1: `<?xml version="1.0" encoding="iso-8859-1"?>`. **[read]**
- File Upload web service, section 2: "Alle Request müssen in UTF-8 geschickt werden."; and "Mit dem neuen Webservice werden grundsätzlich sämtliche Zeichen in UTF-8 übermittelt."; the SOAP example has `Content-Type: text/xml;charset=UTF-8`. The XML inside its `CDATA` has `encoding="iso-8859-1"` in the first example and `encoding="UTF-8"` in the second (art `VAT`). **[read]**
- The Page (data stream) says nothing about encoding. **[read]**

So the documents do not contradict if read as: the transport request is UTF-8,
the embedded data file may declare either. Which one FinanzOnline accepts for a
manual file upload is not documented. **[open]** The writer therefore emits
pure ASCII (all other characters as numeric references) and declares
`iso-8859-1` as the XSD does; ASCII is identical in both encodings.
**[inferred]**, untested against FinanzOnline.

### 4. Number format

**[read]** XSD: decimal with at most two fraction digits, at most 15 digits in
total, range 0.01 to 9999999999999.99 (signed for 063, 067, 090). Sample:
`9999999999999.99` and `-9999999999999.99`: dot as decimal separator, no
thousands separator, leading `-`. Amounts have no currency. The XSD does not
require exactly two decimals; the writer always writes two. **[inferred]**

Zero lines: the minimum of `kz` is 0.01, so a `kz` line with `0.00` is invalid;
a line without value is left out (all lines are `minOccurs="0"`). Only `KZ000`
is required and may be `0` ("Der Wert Null ist zulässig."). **[read]** Empty
wrapper elements (`VERSTEUERT` etc.) are allowed by the XSD; the writer omits
them.

### 5. Validation rules that matter for a simple case

Source: Rules (page 1 and 2). Conditions with their literal text:

- "KZ000 muss vorhanden sein" ("Der Wert Null ist zulässig.").
- "KZ011+012+015+016+017+018+019+020 <= KZ000+001-021".
- "KZ006+007+022+029+037+052+124 = KZ(000+001-021)–(KZ011+012+015+016+017+018+019+020)".
- "KZ065 und KZ071 nur zusammen mit KZ070"; "KZ070 >= KZ071"; "KZ008+072+073+088+125 = KZ070-071".
- "KZ066 nur zusammen mit KZ057 und KZ066 <= KZ057"; likewise 082/048, 087/044, 089/032.
- "KZ020 nur zusammen mit VST" and "VST nur zusammen mit KZ020".
- "ARE nicht möglich bei einer Berichtigung".
- "Die Kennzahlen 124 und 125 sind erst für Zeiträume ab 07/2026 bzw. 07-09/2026 zulässig."
- Period: ">= lfd. Jahr minus 5 und <= lfd. Jahr" gives "Unzulässiger Zeitraum"; "ZRBIS > lfd. Monat" gives "Kalendermonat/Kalendervierteljahr muss vor dem laufenden Zeitraum sein."
- Checks against FinanzOnline state: valid VAT signal ("Kein Umsatzsteuersignal vorhanden"), return already filed for the period, already assessed by notice, annual assessment already issued.

**Payable amount / line 095, and rounding: not defined in any document I
read.** The form shows 095 as a result field (7.1 Vorauszahlung or 7.2
Überschuss) and has the "Gesamtbetrag der abziehbaren Vorsteuer" in item 5.13
without a line number. The XSD has no field for either, so FinanzOnline
computes them. **[read]** MARIE's `estimatePayable` computes
`sum(tax on 022, 124, 029, 006, 037, 052, 007, 072, 125, 073, 008, 088) + 056 + 057 + 048 + 044 + 032 - (060 + 061 + 083 + 065 + 066 + 082 + 087 + 089 + 064 - 062)`
with each tax = base x rate rounded half away from zero to the cent.
**[inferred]**, including the sign of 062 and the rounding. Since 2026-12-18
line 090 is added to the tax and line 067 is taken off the input tax (section
6, "Signs"); it refuses to compute only when 063 is set, because its effect on
095 is not stated. The result is for display only and never written to the XML.

Not implemented: the three FinanzOnline-state checks, and the "ARE" rule for
corrections (the model has no correction flag).

### 6. Negative bases and the correction lines

U 30a 2026, section 3, "Kennzahlen 000, 067 und 090" **[read]**: "Ergibt sich
rechnerisch bei einer Kennzahl eine negative Bemessungsgrundlage, so ist bei
dieser Kennzahl der Wert Null einzutragen und der negative Betrag als
Berichtigung des Steuerbetrages zu erfassen. Für die Berichtigung von Vorsteuer
steht die Kennzahl 067, für die Berichtigung von Umsatzsteuer die Kennzahl 090
zur Verfügung." Also: "Entgeltsänderungen sind ... grundsätzlich in der
Kennzahl 000 sowie in den korrespondierenden Kennzahlen der steuerfreien und
steuerpflichtigen Umsätze zu berücksichtigen." U 1a note 34: 067 is for
corrections under § 16 Abs 1 and 3; note 35: 090 is for other corrections,
"wobei der Steuerbetrag (und nicht die Bemessungsgrundlage) einzutragen ist".

Implemented as: a negative rate base becomes no line, and `tax(base)` (negative)
goes to 090; a negative input tax (060) becomes no line and goes to 067. **[inferred]**
as an application of the quoted rule: that the "negative amount" is the tax on
the negative base.

Signs (2026-12-18, Q-17 and Q-18): the BMF note "Entgeltsänderungen in der
Umsatzsteuervoranmeldung", example 2.2 **[read]**, shows line 082 with the fixed
sign "-" and line 048 with "+", and enters one reduction as 067 = +1 000 and
090 = -1 000. So both correction lines point towards the amount payable: a
negative 090 lowers the tax, a positive 067 lowers the deductible input tax.
Until 2026-12-18 MARIE wrote a negative input tax into 067 with its negative
sign, which would have lowered the amount payable instead of raising it; now
067 = -(negative 060 or 065). A return prepared before keeps its stored lines.
No example was found for line 063. Negative exempt or
acquisition bases throw: no rule found.

### 7. Test transmission by file upload

Page (data stream), section "Testübermittlung" **[read]**: "Die Testübermittlung
dient zur Überprüfung von XML-Files, die von einer externen Software erstellt
wurden. Wenn beim Absenden eines Test-Files eine Bestätigungsmeldung angezeigt
wird, wurden die Daten zur Prüfung übernommen. Das Ergebnis der Prüfung wird im
Protokoll in den Nachrichten angezeigt. Bitte beachten sie, dass diese Daten
nicht als eingebracht gelten!" Further: "Es kann immer nur eine Test- oder
Produktionsübermittlung durchgeführt werden.", "Pro Datenpaket soll die Größe
von 5 MB nicht überschritten werden.", packages of at most 50 declarations
recommended; formal check at once, content check at processing, result in the
"Übermittlungsprotokoll in den Nachrichten".

The **menu path** in FinanzOnline is **not documented** in any document I read
(the page names no menu entries). The web service has `uebermittlung` = `P` or
`T` (production or test) and `art` `U30`. **[read]** (File Upload, section 3.)

## What was verified by XSD validation

Command (needs `/usr/bin/xmllint` and the XSD in `.tools/finanzonline/`):

```bash
pnpm --filter @marie/country-at validate:uva
```

Output of the run on 2026-11-25:

```text
valid   monthly-20-10 (estimated 095: 1000 EUR)
  .../.tools/finanzonline/out/U30-monthly-20-10.xml validates
valid   quarterly-reverse-charge (estimated 095: 1000 EUR)
  .../.tools/finanzonline/out/U30-quarterly-reverse-charge.xml validates
valid   credit-refund (estimated 095: -4800 EUR)
  .../.tools/finanzonline/out/U30-credit-refund.xml validates
```

Also run once, by hand (not part of the script): a return with all 45 lines,
`VST`, `ARE`, `REPO`, `KUNDENINFO` and negative 063/067/090 for period 2026-07:
`xmllint --schema <xsd> --noout all.xml` printed "validates", exit 0. A
deliberately broken file (three decimals; an unknown attribute) failed with
exit 3, so the validation is not vacuous. With the XSD removed the script
prints "XSD not found" and exits 2.

What this proves: element names, order, types, ranges, required elements.
What it does not prove: the Prüfregeln (implemented separately in `checks.ts`
and unit-tested, but never run against FinanzOnline), the quarter encoding,
the encoding choice, acceptance of the made-up tax number.

The BMF sample XML cannot be validated as is: it holds placeholders such as
`JJJJ-MM`.

## Inferred (not in any document)

- Quarter encoding in `ZRVON`/`ZRBIS`.
- 056, 057, 048, 044, 032 and 065 carry tax amounts.
- Formula of the payable amount, the sign of 062, rounding half away from zero.
- Tax of rate lines = base x rate; 065 = acquisition tax of 072..125.
- Which sign convention the correction 063 has in the XML (the XSD allows both signs; 067 and 090: section 6, "Signs").
- ASCII-only output with `iso-8859-1` declaration is accepted by FinanzOnline.
- "ZRBIS > lfd. Monat" is applied literally (period end after the current month is an error).

## Open

- Menu path and acceptance of a manual test upload in FinanzOnline (needs an account).
- Encoding FinanzOnline expects for a file upload.
- Quarter encoding; how a correction of an earlier return is marked in the XML.
- Official sample XML with real values, and the BMF checks that depend on FinanzOnline state.
- `herstellerid` for a project without its own VAT ID (REQUIREMENTS_AT 4.4).
- Whether 063 is added to or subtracted from the payable amount.
- Preliminary status of the 124/125 change (law "noch nicht beschlossen" in the Versions document); re-read the BMF page before a release.
- Rates before 07/2026 and the 01/2022 XSD: not implemented (periods before 2026-07 are refused).

## Shortcuts taken

- Everything lives in `packages/country-at/src/uva/`; `@marie/country-api` and `packages/core` are untouched.
- To hold the validation script, `packages/country-at/tsconfig.json` now has `rootDir: "."` and includes `scripts`; the package entry moved to `dist/src/index.js` (as in `packages/einvoice`). No consumer of the package exists yet.
- The model writes one `ERKLAERUNG` per file and always sets `SATZNR` and `PAKET_NR` to 1 unless given; the submitter equals the taxpayer unless given.
- No business logic maps ledger tax codes to lines yet; `deriveU30Lines` takes bases per rate.
- All lines have `reviewedByTaxAdvisor: false`; the source URL field of each line holds the form and XSD URLs separated by ` ; `.
- Output goes to `.tools/finanzonline/out/`, already git-ignored via `/.tools/`.
