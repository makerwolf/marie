/**
 * The lines (Kennzahlen) of the Austrian VAT pre-return U 30 for periods from
 * 2026-07, as defined by the BMF XSD `BMF_ERKLAERUNGS_UEBERMITTLUNG_U30_07_2026.xsd`
 * (Stand 24.04.2026) and labelled by the official form U 30-PDF-2026
 * (Version vom 13.03.2026). See docs/spikes/0004-finanzonline-uva-notes.md.
 *
 * Labels are the literal wording of the form. Nothing here has been reviewed by
 * a tax advisor.
 */
import type { BasisPoints, SourceRef } from '@marie/country-api';

const FORM_URL = 'https://formulare.bmf.gv.at/service/formulare/inter-Steuern/pdfs/2026/U30.pdf?open=download';
const XSD_URL =
  'https://www.bmf.gv.at/dam/jcr:2e90eb5d-ef76-48a8-922b-dbf62cc2f230/BMF_ERKLAERUNGS_UEBERMITTLUNG_U30_07_2026.xsd';

/** Where a line is placed in the XML (the element that wraps it, `ERKLAERUNG` for none). */
export type U30Group =
  | 'LIEFERUNGEN_LEISTUNGEN_EIGENVERBRAUCH'
  | 'STEUERFREI'
  | 'VERSTEUERT'
  | 'INNERGEMEINSCHAFTLICHE_ERWERBE'
  | 'VERSTEUERT_IGE'
  | 'VORSTEUER';

/**
 * - `base`: a tax base (Bemessungsgrundlage), net of VAT.
 * - `tax`: a tax amount. Inferred, not stated in the documents read: the lines
 *   056, 057, 048, 044, 032 and 065 carry tax amounts, because the BMF check
 *   "KZ006+007+022+029+037+052+124 = ..." sums bases without them.
 * - `input_tax`: input tax (Vorsteuer).
 * - `correction`: a signed correction amount.
 */
export type U30LineKind = 'base' | 'tax' | 'input_tax' | 'correction';

/** The XSD simple type: `kz` 0.01..max, `kznull` 0..max, `kzvorz` signed. */
export type U30XsdType = 'kz' | 'kznull' | 'kzvorz';

export interface U30Line {
  readonly kz: string;
  readonly group: U30Group;
  readonly kind: U30LineKind;
  readonly xsdType: U30XsdType;
  /** Item number on the form U 30-PDF-2026. */
  readonly formItem: string;
  /** Literal wording of the form. */
  readonly label: string;
  /** Rate for lines that are the base of a rate (basis points). */
  readonly rate?: BasisPoints;
  readonly source: SourceRef;
}

const src = (formItem: string, kz: string): SourceRef => ({
  citation: `U 30-PDF-2026 Ziffer ${formItem}; XSD element KZ${kz}`,
  url: `${FORM_URL} ; ${XSD_URL}`,
  checkedOn: '2026-11-25',
  reviewedByTaxAdvisor: false,
});

const line = <K extends string>(
  kz: K,
  group: U30Group,
  kind: U30LineKind,
  formItem: string,
  label: string,
  extra: { xsdType?: U30XsdType; rate?: BasisPoints } = {},
): U30Line & { readonly kz: K } => ({
  kz,
  group,
  kind,
  xsdType: extra.xsdType ?? 'kz',
  formItem,
  label,
  ...(extra.rate === undefined ? {} : { rate: extra.rate }),
  source: src(formItem, kz),
});

const SUP = 'LIEFERUNGEN_LEISTUNGEN_EIGENVERBRAUCH';
const IGE = 'INNERGEMEINSCHAFTLICHE_ERWERBE';

export const U30_LINES = [
  line('000', SUP, 'base', '4.1', 'Gesamtbetrag der Bemessungsgrundlage für Lieferungen und sonstige Leistungen (ohne den nachstehend angeführten Eigenverbrauch) einschließlich Anzahlungen (jeweils ohne Umsatzsteuer)', { xsdType: 'kznull' }),
  line('001', SUP, 'base', '4.2', 'zuzüglich Eigenverbrauch (§ 1 Abs. 1 Z 2, § 3 Abs. 2 und § 3a Abs. 1a)'),
  line('021', SUP, 'base', '4.3', 'abzüglich Umsätze, für die die Steuerschuld gemäß § 19 Abs. 1 zweiter Satz sowie gemäß § 19 Abs. 1a, 1b, 1c, 1d und 1e auf den Leistungsempfänger übergegangen ist.'),
  line('011', 'STEUERFREI', 'base', '4.5', 'Davon steuerfrei MIT Vorsteuerabzug bzw. Nullsatz gemäß § 6 Abs. 1 Z 1 iVm § 7 (Ausfuhrlieferungen)'),
  line('012', 'STEUERFREI', 'base', '4.6', '§ 6 Abs. 1 Z 1 iVm § 8 (Lohnveredelungen)'),
  line('015', 'STEUERFREI', 'base', '4.7', '§ 6 Abs. 1 Z 2 bis 6 sowie § 23 Abs. 5 (Seeschiffahrt, Luftfahrt, grenzüberschreitende Personenbeförderung, Diplomaten, Reisevorleistungen im Drittlandsgebiet usw.)'),
  line('017', 'STEUERFREI', 'base', '4.8', 'Art. 6 Abs. 1 (innergemeinschaftliche Lieferungen ohne die nachstehend gesondert anzuführenden Fahrzeuglieferungen)'),
  line('018', 'STEUERFREI', 'base', '4.9', 'Art. 6 Abs. 1, sofern Lieferungen neuer Fahrzeuge an Abnehmer ohne UID-Nummer bzw. durch Fahrzeuglieferer gemäß Art. 2 erfolgten.'),
  line('019', 'STEUERFREI', 'base', '4.10', 'Davon steuerfrei OHNE Vorsteuerabzug gemäß § 6 Abs. 1 Z 9 lit. a (Grundstücksumsätze)'),
  line('016', 'STEUERFREI', 'base', '4.11', '§ 6 Abs. 1 Z 27 (Kleinunternehmer)'),
  line('020', 'STEUERFREI', 'base', '4.12', '§ 6 Abs. 1 Z (übrige steuerfreie Umsätze ohne Vorsteuerabzug)'),
  line('022', 'VERSTEUERT', 'base', '4.14', '20% Normalsteuersatz', { rate: 2000 }),
  line('124', 'VERSTEUERT', 'base', '4.15', '4,9% ermäßigter Steuersatz', { rate: 490 }),
  line('029', 'VERSTEUERT', 'base', '4.16', '10% ermäßigter Steuersatz', { rate: 1000 }),
  line('006', 'VERSTEUERT', 'base', '4.17', '13% ermäßigter Steuersatz', { rate: 1300 }),
  line('037', 'VERSTEUERT', 'base', '4.18', '19% für Jungholz und Mittelberg', { rate: 1900 }),
  line('052', 'VERSTEUERT', 'base', '4.19', '10% Zusatzsteuer für pauschalierte land- und forstwirtschaftliche Betriebe', { rate: 1000 }),
  line('007', 'VERSTEUERT', 'base', '4.20', '7% Zusatzsteuer für pauschalierte land- und forstwirtschaftliche Betriebe', { rate: 700 }),
  line('056', 'VERSTEUERT', 'tax', '4.21', 'Steuerschuld gemäß § 11 Abs. 12 und 14, § 16 Abs. 2 sowie gemäß Art. 7 Abs. 4'),
  line('057', 'VERSTEUERT', 'tax', '4.22', 'Steuerschuld gemäß § 19 Abs. 1 zweiter Satz, § 19 Abs. 1c, 1e sowie gemäß Art. 25 Abs. 5'),
  line('048', 'VERSTEUERT', 'tax', '4.23', 'Steuerschuld gemäß § 19 Abs. 1a (Bauleistungen)'),
  line('044', 'VERSTEUERT', 'tax', '4.24', 'Steuerschuld gemäß § 19 Abs. 1b (Sicherungseigentum, Vorbehaltseigentum und Grundstücke im Zwangsversteigerungsverfahren)'),
  line('032', 'VERSTEUERT', 'tax', '4.25', 'Steuerschuld gemäß § 19 Abs. 1d (Schrott und Abfallstoffe, Verordnung BGBl. II Nr. 129/2007; Videospielkonsolen, Laptops, Tablet-Computer, Gas und Elektrizität, Gas- und Elektrizitätszertifikate, Metalle, Anlagegold, Verordnung BGBl. II Nr. 369/2013)'),
  line('070', IGE, 'base', '4.26', 'Gesamtbetrag der Bemessungsgrundlagen für innergemeinschaftlichen Erwerbe', { xsdType: 'kznull' }),
  line('071', IGE, 'base', '4.27', 'Davon steuerfrei gemäß Art. 6 Abs. 2'),
  line('072', 'VERSTEUERT_IGE', 'base', '4.29', '20% Normalsteuersatz', { rate: 2000 }),
  line('125', 'VERSTEUERT_IGE', 'base', '4.30', '4,9% ermäßigter Steuersatz', { rate: 490 }),
  line('073', 'VERSTEUERT_IGE', 'base', '4.31', '10% ermäßigter Steuersatz', { rate: 1000 }),
  line('008', 'VERSTEUERT_IGE', 'base', '4.32', '13% ermäßigter Steuersatz', { rate: 1300 }),
  line('088', 'VERSTEUERT_IGE', 'base', '4.33', '19% für Jungholz und Mittelberg', { rate: 1900 }),
  line('076', 'VERSTEUERT_IGE', 'base', '4.34', 'Nicht zu versteuernde Erwerbe: Erwerbe gemäß Art. 3 Abs. 8 zweiter Satz, die im Mitgliedstaat des Bestimmungslandes besteuert worden sind'),
  line('077', 'VERSTEUERT_IGE', 'base', '4.35', 'Erwerbe gemäß Art. 3 Abs. 8 zweiter Satz, die gemäß Art. 25 Abs. 2 im Inland als besteuert gelten'),
  line('060', 'VORSTEUER', 'input_tax', '5.1', 'Gesamtbetrag der Vorsteuern (ohne die nachstehend gesondert anzuführenden Beträge)'),
  line('061', 'VORSTEUER', 'input_tax', '5.2', 'Vorsteuern betreffend die entrichtete Einfuhrumsatzsteuer (§ 12 Abs. 1 Z 2 lit. a)'),
  line('083', 'VORSTEUER', 'input_tax', '5.3', 'Vorsteuern betreffend die geschuldete, auf dem Abgabenkonto verbuchte Einfuhrumsatzsteuer (§ 12 Abs. 1 Z 2 lit. b)'),
  line('065', 'VORSTEUER', 'input_tax', '5.4', 'Vorsteuern aus dem innergemeinschaftlichen Erwerb'),
  line('066', 'VORSTEUER', 'input_tax', '5.5', 'Vorsteuern betreffend die Steuerschuld gemäß § 19 Abs. 1 zweiter Satz, § 19 Abs. 1c, 1e sowie gemäß Art. 25 Abs. 5'),
  line('082', 'VORSTEUER', 'input_tax', '5.6', 'Vorsteuern betreffend die Steuerschuld gemäß § 19 Abs. 1a (Bauleistungen)'),
  line('087', 'VORSTEUER', 'input_tax', '5.7', 'Vorsteuern betreffend die Steuerschuld gemäß § 19 Abs. 1b (Sicherungseigentum, Vorbehaltseigentum und Grundstücke im Zwangsversteigerungsverfahren)'),
  line('089', 'VORSTEUER', 'input_tax', '5.8', 'Vorsteuern betreffend die Steuerschuld gemäß § 19 Abs. 1d (Schrott und Abfallstoffe, Verordnung BGBl. II Nr. 129/2007; Videospielkonsolen, Laptops, Tablet-Computer, Gas und Elektrizität, Gas- und Elektrizitätszertifikate, Metalle, Anlagegold, Verordnung BGBl. II Nr. 369/2013)'),
  line('064', 'VORSTEUER', 'input_tax', '5.9', 'Vorsteuern für innergemeinschaftliche Lieferungen neuer Fahrzeuge von Fahrzeuglieferern gemäß Art. 2'),
  line('062', 'VORSTEUER', 'input_tax', '5.10', 'Davon nicht abzugsfähig gemäß § 12 Abs. 3 iVm Abs. 4 und 5'),
  line('063', 'VORSTEUER', 'correction', '5.11', 'Berichtigung gemäß § 12 Abs. 10 und 11', { xsdType: 'kzvorz' }),
  line('067', 'VORSTEUER', 'correction', '5.12', 'Berichtigung gemäß § 16', { xsdType: 'kzvorz' }),
  line('090', 'VORSTEUER', 'correction', '6', 'Sonstige Berichtigungen', { xsdType: 'kzvorz' }),
] as const satisfies readonly U30Line[];

export type Kz = (typeof U30_LINES)[number]['kz'];

/** Line 095 (Vorauszahlung/Überschuss, form items 7.1/7.2) is on the form but not in the XSD: FinanzOnline computes it. */
export const KZ_NOT_TRANSMITTED = '095';

const byKz: ReadonlyMap<string, U30Line> = new Map(U30_LINES.map((l) => [l.kz, l]));

export function isKz(value: string): value is Kz {
  return byKz.has(value);
}

export function lineOf(kz: string): U30Line {
  const found = byKz.get(kz);
  if (found === undefined) {
    throw new RangeError(
      kz === KZ_NOT_TRANSMITTED
        ? 'Line 095 is not part of the XSD: FinanzOnline computes it from the other lines.'
        : `Unknown or unverified U 30 line: ${kz}`,
    );
  }
  return found;
}

/** Child order inside each wrapper element, exactly as in the XSD sequences. */
export const XSD_ORDER = {
  STEUERFREI: ['011', '012', '015', '017', '018', '019', '016', 'VST', '020'],
  VERSTEUERT: ['022', '124', '029', '006', '037', '052', '007', '056', '057', '048', '044', '032'],
  VERSTEUERT_IGE: ['072', '125', '073', '008', '088', '076', '077'],
  VORSTEUER: ['060', '061', '083', '065', '066', '082', '087', '089', '064', '062', '063', '067', '090', 'ARE', 'REPO'],
} as const;
