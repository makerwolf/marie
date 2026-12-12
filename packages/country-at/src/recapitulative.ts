/**
 * Austria: the recapitulative statement ("Zusammenfassende Meldung", ZM; ADR-0051 slice 5) as data and pure functions. Read at RIS on
 * 2026-12-12 (UStG Anhang, Binnenmarktregelung, Art. 21 Abs. 3 to 10; Fassung 12.12.2026) and in the UStR (Wartungserlass 2025, Rz 2807 and
 * Rz 4171, as quoted in docs/spikes/0043-year-end-notes.md part 2 section E). Nothing here was reviewed by a tax advisor (Q-81).
 */
import type { IsoDate, RecapitulativeKind, RecapitulativePeriod, RecapitulativeStatementRules, SourceRef } from '@marie/country-api';
import { OutsideKnowledgeError } from '@marie/country-api';
import { KNOWLEDGE_UNTIL } from './knowledge.js';
import { BMR_URL } from './sources.js';

// The statement is built on issued invoices, whose rules start in 2026 (see invoicing.ts).
const KNOWLEDGE_FROM: IsoDate = '2026-01-01';

function assertKnown(on: IsoDate): void {
  if (on < KNOWLEDGE_FROM || on > KNOWLEDGE_UNTIL) throw new OutsideKnowledgeError('AT', on, KNOWLEDGE_FROM, KNOWLEDGE_UNTIL);
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** The last day of a month (`month` 1 to 12; a month above 12 runs into the next year). */
function lastDayOf(year: number, month: number): IsoDate {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

function periodContaining(kind: 'month' | 'quarter', date: IsoDate): RecapitulativePeriod {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return { kind, year, number: kind === 'month' ? month : Math.ceil(month / 3) };
}

const earlier = (a: RecapitulativePeriod, b: RecapitulativePeriod): RecapitulativePeriod => (a.year !== b.year ? (a.year < b.year ? a : b) : a.number <= b.number ? a : b);

function periodDates(period: RecapitulativePeriod): { from: IsoDate; to: IsoDate } {
  const limit = period.kind === 'month' ? 12 : 4;
  if (!Number.isInteger(period.year) || period.year < 1000 || period.year > 9999) throw new RangeError(`Invalid year: ${period.year}`);
  if (!Number.isInteger(period.number) || period.number < 1 || period.number > limit) throw new RangeError(`Invalid ${period.kind}: ${period.number}`);
  const firstMonth = period.kind === 'month' ? period.number : (period.number - 1) * 3 + 1;
  const lastMonth = period.kind === 'month' ? period.number : firstMonth + 2;
  return { from: `${period.year}-${pad(firstMonth)}-01`, to: lastDayOf(period.year, lastMonth) };
}

const CHECKED_ON = '2026-12-12';
const ris = (citation: string): SourceRef => ({ citation, url: BMR_URL, checkedOn: CHECKED_ON, reviewedByTaxAdvisor: false });
/** UStR, Wartungserlass 2025 (BMF Findok PDF), where Rz 2807 and Rz 4171 stand; as read for docs/spikes/0043-year-end-notes.md. */
const USTR_URL = 'https://findok.bmf.gv.at/findok/resources/pdf/1eb7ad5c-3fcc-434a-902c-e59c52daebd2/84008.1.1.pdf';

/**
 * The VAT ID prefixes of the 27 EU member states as the VAT identification numbers carry them (Greece is `EL`, not the ISO code `GR`).
 * Source: Council Directive 2006/112/EC Art. 214 (identification numbers by member state) and the VIES list of country codes of the European
 * Commission. Compared on 2026-12-12 with the table of https://en.wikipedia.org/wiki/VAT_identification_number only (a secondary source, the
 * 27 prefixes agree); not read at the Commission's own list.
 */
const EU_MEMBER_STATE_VAT_PREFIXES: ReadonlySet<string> = new Set([
  'AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'EL', 'ES', 'FI', 'FR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK',
]);
/**
 * `XI` is the prefix of Northern Ireland after the withdrawal of the United Kingdom: for supplies of goods (Protocol on Ireland/Northern Ireland,
 * Annex 3) the ZM is filed under it, for services it is not an EU VAT ID. That `XI` is used in trade with the EU agrees with the page above;
 * that it counts for goods only was NOT checked at a source.
 */
const NORTHERN_IRELAND_PREFIX = 'XI';

export const AT_RECAPITULATIVE_STATEMENT: RecapitulativeStatementRules = {
  formName: { 'de-AT': 'Zusammenfassende Meldung (ZM)', en: 'Recapitulative statement (ZM)' },
  portal: { 'de-AT': 'FinanzOnline', en: 'FinanzOnline' },
  // UStR Rz 2807 (Wartungserlass 2025) and the U 13a guide: "Leermeldungen sind nicht einzureichen", "Nullmeldungen sind nicht abzugeben".
  emptyPeriodFiled: false,

  periodKind(profile) {
    // Art. 21 Abs. 3: whoever has the quarter as the VAT return period reports by the quarter. UStR Rz 2807: "Meldezeitraum für einen
    // meldepflichtigen Kleinunternehmer ist das Quartal". A small business with a monthly return option does not exist; the scheme decides first.
    if (profile.schemeKey === 'AT:small_business') return 'quarter';
    return profile.vatFilingFrequency === 'quarterly' ? 'quarter' : 'month';
  },

  periodOf({ kind, periodKind, issueDate, supplyDate }: { kind: RecapitulativeKind; periodKind: 'month' | 'quarter'; issueDate: IsoDate; supplyDate: IsoDate }) {
    assertKnown(supplyDate);
    if (kind === 'service') {
      // Art. 21 Abs. 7: services "für den Meldezeitraum ..., in dem die steuerpflichtige sonstige Leistung ausgeführt wird"; the invoice date does not matter.
      return periodContaining(periodKind, supplyDate);
    }
    // Art. 21 Abs. 7: goods (and the triangular transactions of Abs. 6 Z 1) "für den Meldezeitraum ..., in dem die Rechnung ... ausgestellt wird,
    // spätestens jedoch für den Meldezeitraum, in dem der auf die Ausführung folgende Monat endet."
    const supplyMonth = Number(supplyDate.slice(5, 7));
    const supplyYear = Number(supplyDate.slice(0, 4));
    const followingMonthEnd = lastDayOf(supplyYear, supplyMonth + 1);
    return earlier(periodContaining(periodKind, issueDate), periodContaining(periodKind, followingMonthEnd));
  },

  periodDates,

  // UStR Rz 4171: "In der ZM können nur Eurobeträge angegeben werden; ... es ist nicht zu runden." Example 2.708.892,75 -> 2.708.892.
  wholeUnits: (minor) => Math.trunc(minor / 100),

  dueDate(period) {
    // Art. 21 Abs. 3: "bis zum Ablauf des auf jeden Kalendermonat (Meldezeitraum) folgenden Kalendermonates"; for a quarter "des auf jedes
    // Kalendervierteljahr (Meldezeitraum) folgenden Kalendermonates". A deadline that falls on a weekend or holiday is not moved here (§ 108 BAO is not modelled).
    const { to } = periodDates(period);
    return lastDayOf(Number(to.slice(0, 4)), Number(to.slice(5, 7)) + 1);
  },

  isReportableVatIdPrefix(prefix, kind) {
    const upper = prefix.toUpperCase();
    return EU_MEMBER_STATE_VAT_PREFIXES.has(upper) || (upper === NORTHERN_IRELAND_PREFIX && kind === 'goods');
  },

  sources: [
    ris('Art. 21 Abs. 3 bis 10 Binnenmarktregelung (UStG Anhang): Meldezeitraum, Inhalt (Abs. 6), Zeitraum der Angaben (Abs. 7), Berichtigung (Abs. 8), Verspätungszuschlag (Abs. 9), FinanzOnline (Abs. 10)'),
    { citation: 'UStR Rz 2807 (Meldezeitraum Quartal, keine Leermeldungen) und Rz 4171 (nur Eurobeträge, nicht runden); Wartungserlass 2025', url: USTR_URL, checkedOn: CHECKED_ON, reviewedByTaxAdvisor: false },
  ],
};
