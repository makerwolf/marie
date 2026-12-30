/**
 * Country module for Austria: first slice.
 *
 * Every number here was read in the consolidated law text at RIS on the
 * `checkedOn` date (docs/REQUIREMENTS_AT.md, entries marked [V]). Nothing in
 * this module has been reviewed by a tax advisor yet; `reviewedByTaxAdvisor`
 * says so on every rule and must only be changed after that review.
 */
import {
  FormError,
  NotSupportedYetError,
  OutsideKnowledgeError,
  type ConformanceFixture,
  type CountryModule,
  type FormVersion,
  type IsoDate,
  type MinorUnits,
  type RateDateInput,
  type RateDateResult,
  type RecordType,
  type SourceRef,
  type TaxCode,
  type TaxPointInput,
  type TaxPointResult,
  type TaxReportLine,
  type MonitorInput,
  type VatScheme,
  returnPeriodDates,
} from '@marie/country-api';
import { KNOWLEDGE_UNTIL } from './knowledge.js';
import { BMR_URL, bgbl2026I37, bmfXsd, ustg2027, E1A_2025_URL, ESTG_URL, USTG_URL, E2_URL, U30_URL, e2Note, source as source26, u1aNote, u30Item } from './sources.js';
import { U30_FORM_KEY, exportU30, finalizeU30, u30LineLabels, u30Parameters } from './uva/form.js';
import { dueDateOf } from './due-dates.js';
import { parseTaxOfficeRemittance, recogniseTaxOffice } from './tax-office.js';
import { E1A, FORM_YEAR, PARKING_WITHOUT_TAX, SERVICE_FROM_THIRD_COUNTRY, chartTemplate, systemAccounts } from './chart.js';
import { NOTE_EXEMPTION, NOTE_INTRA_COMMUNITY, NOTE_RECIPIENT_LIABLE, NOTE_SMALL_BUSINESS, invoiceLabels, invoiceRules, resolveTax, validateIdentifier } from './invoicing.js';
import { assetRules } from './assets.js';
import { rzl } from './rzl.js';
import { annualProfitForm } from './annual-profit-form.js';
import { SMALL_BUSINESS_MONITOR, createThresholds } from './monitors.js';
import { invoiceFixtures } from './invoicing-fixtures.js';
import { AT_RECAPITULATIVE_STATEMENT } from './recapitulative.js';

export { E1A } from './chart.js';
export { AT_TAX_CODES, EU_MEMBER_STATES, invoiceSources } from './invoicing.js';

const ris = (lawNumber: number, paragraph: string) =>
  `https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=${lawNumber}&Paragraf=${paragraph}`;

const USTG = 10004873;
const BAO = 10003940;

const source = (citation: string, url: string): SourceRef => ({
  citation,
  url,
  checkedOn: '2026-11-24',
  reviewedByTaxAdvisor: false,
});

/**
 * The module answers for 2025, 2026 and 2027. The rules for rates, thresholds, tax
 * points and retention were read at RIS for 2025 (Fassung 2025-01-01 and
 * 2025-12-31), 2026 and 2027 (Fassung 2027-01-01, read 2026-12-05) and are the
 * same; the 4.9 % rate starts on 2026-07-01 and has no end date (Anlage 3 UStG,
 * BGBl I 37/2026). For 2025 the module knows form E 1a only: periodic VAT returns
 * (U 30) are not computed for 2025, those periods were filed elsewhere. The U 30
 * and E 1a of 2027 are assumed: neither was published on 2026-12-05 (the BMF XSD
 * "ab 07/2026" is open-ended). Later years are added with their own verified data;
 * the end of the range is `KNOWLEDGE_UNTIL` in `knowledge.ts`.
 */
const KNOWLEDGE_FROM: IsoDate = '2025-01-01';

/** § 132 Abs 1 BAO: seven years, counted from the end of the calendar year. */
const RETENTION_YEARS = 7;

const smallBusinessSource = source('§ 6 Abs 1 Z 27 UStG', ris(USTG, '6'));
const ratesSource = (paragraph: string) => source(`§ 10 ${paragraph} UStG`, ris(USTG, '10'));
const retentionSource = source('§ 132 Abs 1 BAO', ris(BAO, '132'));

const schemes: readonly VatScheme[] = [
  {
    key: 'AT:standard',
    chargesVat: true,
    mayDeductInputVat: true,
    source: source('§ 10, § 12 UStG', ris(USTG, '10')),
  },
  {
    key: 'AT:small_business',
    chargesVat: false,
    mayDeductInputVat: false,
    // docs/REQUIREMENTS_AT.md 2.3: if all turnover is exempt without input-tax deduction, the gross method must be ticked.
    forcedProfitVatTreatment: {
      value: 'gross',
      source: source26('E 2 (Ausfüllhilfe E 1/E 1a 2025, Version 14.11.2025), Anm. 4', E2_URL),
    },
    source: smallBusinessSource,
  },
];

const U30_YEAR_FROM: IsoDate = '2026-01-01';

const formVersions: readonly FormVersion[] = [
  {
    formKey: E1A,
    version: '2025',
    validFrom: '2025-01-01',
    validUntil: '2025-12-31',
    status: 'published',
    source: { citation: 'E 1a-PDF-2025 (Version vom 24.10.2025)', url: E1A_2025_URL, checkedOn: '2026-11-30', reviewedByTaxAdvisor: false },
  },
  {
    formKey: E1A,
    version: FORM_YEAR,
    validFrom: '2026-01-01',
    validUntil: '2026-12-31',
    // No E 1a form for 2026 had been published on 2026-11-26: the line numbers of
    // the 2025 guide are carried over. Re-check them when the BMF publishes the 2026 form.
    status: 'assumed',
    assumedFrom: '2025',
    source: source26('E 2 (Ausfüllhilfe E 1/E 1a 2025, Version 14.11.2025); no 2026 form published on 2026-11-26', E2_URL),
  },
  {
    formKey: 'AT:U30',
    version: FORM_YEAR,
    validFrom: '2026-01-01',
    validUntil: '2026-12-31',
    purpose: 'periodic_vat_return',
    status: 'published',
    source: source26('U 30-PDF-2026 (Version 13.03.2026)', U30_URL),
  },
  {
    formKey: E1A,
    version: '2027',
    validFrom: '2027-01-01',
    validUntil: '2027-12-31',
    // No E 1a form for 2027 (and none for 2026) was published on 2026-12-05: the line numbers of the 2025 guide are carried over.
    status: 'assumed',
    assumedFrom: '2025',
    source: source26('E 2 (Ausfüllhilfe E 1/E 1a 2025, Version 14.11.2025); no 2026 or 2027 form published on 2026-12-05', E2_URL),
  },
  {
    formKey: 'AT:U30',
    version: '2027',
    validFrom: '2027-01-01',
    validUntil: '2027-12-31',
    purpose: 'periodic_vat_return',
    // The U 30 PDF for 2027 was not published on 2026-12-05. The BMF UVA XSD "ab 07/2026" is the newest and has no end date, so
    // the line keys of 2026 are carried over. Re-check them when the BMF publishes the 2027 form.
    status: 'assumed',
    assumedFrom: '2026',
    source: bmfXsd('BMF, UVA-XSD "ab 07/2026" (open-ended); no U 30-PDF 2027 published on 2026-12-05'),
  },
];

const U30 = 'AT:U30';
/** The versions of the U 30 whose lines the tax codes carry; 2027 has the line keys of 2026. */
const U30_VERSIONS: readonly string[] = [FORM_YEAR, '2027'];
const out = (lineKey: string, amount: 'base' | 'tax'): TaxReportLine => ({ formKey: U30, formVersion: FORM_YEAR, lineKey, side: 'output', amount });
const inp = (lineKey: string, amount: 'base' | 'tax'): TaxReportLine => ({ formKey: U30, formVersion: FORM_YEAR, lineKey, side: 'input', amount });

/**
 * Sales at a rate: the base is in line 000 (all taxable supplies, exempt ones
 * included) and in the line of its rate; input tax from domestic invoices is
 * in line 060. FinanzOnline computes the tax per rate line itself.
 */
const domesticLines = (rateLine: string): readonly TaxReportLine[] => [out('000', 'base'), out(rateLine, 'base'), inp('060', 'tax')];
const domesticSource = (rateLine: string, item: string) =>
  u30Item(`4.1 and ${item}; 5.1`, `000, ${rateLine}, 060`);

/**
 * The rates of an intra-Community acquisition: the suffix of the key, the rate, the line of the U 30 for the base at this rate, the first
 * day, and the paragraph of § 10 UStG. 19 % applies in Jungholz and Mittelberg (§ 10 Abs 4). The 20 % code keeps the key without a suffix.
 */
const ACQUISITION_RATES = [
  { suffix: '', rate: 2000, percent: ['20 %', '20%'], line: '072', item: '4.29', from: KNOWLEDGE_FROM, paragraph: 'Abs 1' },
  { suffix: '_10', rate: 1000, percent: ['10 %', '10%'], line: '073', item: '4.31', from: KNOWLEDGE_FROM, paragraph: 'Abs 2' },
  { suffix: '_13', rate: 1300, percent: ['13 %', '13%'], line: '008', item: '4.32', from: KNOWLEDGE_FROM, paragraph: 'Abs 3' },
  { suffix: '_4_9', rate: 490, percent: ['4,9 %', '4.9%'], line: '125', item: '4.30', from: '2026-07-01', paragraph: 'Abs 1a' },
  { suffix: '_19', rate: 1900, percent: ['19 %', '19%'], line: '088', item: '4.33', from: KNOWLEDGE_FROM, paragraph: 'Abs 4' },
] as const;

/**
 * The base is in line 070 and in the line of its rate. With deduction the acquisition tax is in line 065 too. Without (Art. 12 Abs 4 BMR:
 * § 12 Abs 2 Z 2 UStG does not exclude such a purchase from the acquisition, so it is taxed; Art. 12 Abs 1 Z 1 second sentence: this
 * tax cannot be deducted; UStR Rz 4060 and 4061) line 065 is not fed. Not reviewed by a tax advisor (ADR-0070).
 */
function acquisitionCodes(deductible: boolean): TaxCode[] {
  return ACQUISITION_RATES.map(({ suffix, rate, percent, line, item, from, paragraph }) => ({
    key: `AT:vat.intra_community_acquisition${suffix}${deductible ? '' : '_non_deductible'}`,
    labels: {
      'de-AT': `Innergemeinschaftlicher Erwerb (${percent[0]})${deductible ? '' : ', Vorsteuer nicht abziehbar'}`,
      en: `Intra-community acquisition (${percent[1]})${deductible ? '' : ', input tax not deductible'}`,
    },
    direction: 'both',
    category: 'intra_community',
    rate,
    inputDeductible: deductible,
    validFrom: from,
    source: source26(
      deductible ? `Art. 1 Abs 1 und 2 BMR; Art. 12 Abs 1 BMR; § 10 ${paragraph} UStG` : `Art. 1 Abs 1 und 2 BMR; Art. 12 Abs 1 Z 1 und Abs 4 BMR iVm § 12 Abs 2 Z 2 UStG; UStR Rz 4060, 4061; § 10 ${paragraph} UStG`,
      BMR_URL,
    ),
    reportLines: [out('070', 'base'), out(line, 'base'), ...(deductible ? [inp('065', 'tax')] : [])],
    reportLinesSource: u1aNote(`21, 22, 23${deductible ? ' and 29' : ''} (lines 070, ${line}${deductible ? ', 065' : ''}); U 30-PDF-2026 Ziffer 4.26, ${item}${deductible ? ' and 5.4' : ''}`),
  }));
}

const taxCodes: readonly TaxCode[] = [
  {
    key: 'AT:vat.standard',
    // Rate-based supply: category S ("Standard rate" of the EN 16931 code list, used for every rate above zero).
    en16931Category: 'S',
    labels: { 'de-AT': '20 % Normalsteuersatz', en: '20% standard rate' },
    direction: 'both',
    category: 'taxable',
    rate: 2000,
    countsForSmallBusinessLimit: true,
    validFrom: KNOWLEDGE_FROM,
    source: ratesSource('Abs 1'),
    reportLines: domesticLines('022'),
    reportLinesSource: domesticSource('022', '4.14'),
  },
  {
    key: 'AT:vat.reduced_13',
    // Rate-based supply: category S ("Standard rate" of the EN 16931 code list, used for every rate above zero).
    en16931Category: 'S',
    labels: { 'de-AT': '13 % ermäßigter Satz', en: '13% reduced rate' },
    direction: 'both',
    category: 'taxable',
    rate: 1300,
    countsForSmallBusinessLimit: true,
    validFrom: KNOWLEDGE_FROM,
    source: ratesSource('Abs 3'),
    reportLines: domesticLines('006'),
    reportLinesSource: domesticSource('006', '4.17'),
  },
  {
    key: 'AT:vat.reduced_10',
    // Rate-based supply: category S ("Standard rate" of the EN 16931 code list, used for every rate above zero).
    en16931Category: 'S',
    labels: { 'de-AT': '10 % ermäßigter Satz', en: '10% reduced rate' },
    direction: 'both',
    category: 'taxable',
    rate: 1000,
    countsForSmallBusinessLimit: true,
    validFrom: KNOWLEDGE_FROM,
    source: ratesSource('Abs 2'),
    reportLines: domesticLines('029'),
    reportLinesSource: domesticSource('029', '4.16'),
  },
  {
    key: 'AT:vat.reduced_4_9',
    // Rate-based supply: category S ("Standard rate" of the EN 16931 code list, used for every rate above zero).
    en16931Category: 'S',
    labels: { 'de-AT': '4,9 % Sondersatz', en: '4.9% special rate' },
    direction: 'both',
    category: 'taxable',
    rate: 490,
    countsForSmallBusinessLimit: true,
    validFrom: '2026-07-01',
    source: ratesSource('Abs 1a'),
    reportLines: domesticLines('124'),
    reportLinesSource: domesticSource('124', '4.15'),
  },
  {
    key: 'AT:vat.special_19',
    // Rate-based supply: category S ("Standard rate" of the EN 16931 code list, used for every rate above zero).
    en16931Category: 'S',
    labels: { 'de-AT': '19 % Sondersatz', en: '19% special rate' },
    direction: 'both',
    category: 'taxable',
    rate: 1900,
    countsForSmallBusinessLimit: true,
    validFrom: KNOWLEDGE_FROM,
    source: ratesSource('Abs 4'),
    reportLines: domesticLines('037'),
    reportLinesSource: domesticSource('037', '4.18'),
  },
  {
    key: 'AT:vat.exempt.small_business',
    // Validated technically in docs/spikes/0001-hybrid-invoice.md (sample 3); the tax classification is to be confirmed (Q-13).
    en16931Category: 'E',
    invoiceNoteKey: NOTE_SMALL_BUSINESS,
    labels: { 'de-AT': 'Steuerfrei – Kleinunternehmer', en: 'Exempt – small business' },
    direction: 'output',
    category: 'small_business',
    rate: 0,
    countsForSmallBusinessLimit: true,
    validFrom: KNOWLEDGE_FROM,
    source: smallBusinessSource,
    // Exempt supplies are taxable supplies (line 000) shown again as exempt without input-tax deduction (line 016).
    reportLines: [out('000', 'base'), out('016', 'base')],
    reportLinesSource: u1aNote('1 and 10 (lines 000 and 016); U 30-PDF-2026 Ziffer 4.1 and 4.11'),
  },
  {
    // Export delivery (§ 6 Abs 1 Z 1 iVm § 7). With input tax deduction. Not for invoices yet: it needs proof of export and its own e-invoice category. Read at RIS on 2026-12-10 by the main session (§ 6 Abs 1 and 2, § 11 Abs 1 Z 3 lit e, § 12 Abs 3 to 5 UStG); UStR not read; not reviewed by a tax advisor (Q-74; ADR-0046).
    key: 'AT:vat.exempt.export',
    labels: { 'de-AT': 'Steuerfrei – Ausfuhrlieferung', en: 'Exempt – export delivery' },
    direction: 'output',
    category: 'exempt',
    rate: 0,
    forInvoices: false,
    countsForSmallBusinessLimit: true,
    validFrom: KNOWLEDGE_FROM,
    source: source26('§ 6 Abs 1 Z 1 iVm § 7 UStG', USTG_URL('6')),
    reportLines: [out('000', 'base'), out('011', 'base')],
    reportLinesSource: u30Item('4.1 and 4.5', '000, 011'),
  },
  {
    // Processing of goods for export (§ 6 Abs 1 Z 1 iVm § 8). With input tax deduction. Not for invoices yet. Read at RIS on 2026-12-10 by the main session (§ 6 Abs 1 and 2, § 11 Abs 1 Z 3 lit e, § 12 Abs 3 to 5 UStG); UStR not read; not reviewed by a tax advisor (Q-74; ADR-0046).
    key: 'AT:vat.exempt.export_processing',
    labels: { 'de-AT': 'Steuerfrei – Lohnveredelung an Ausfuhrgegenständen', en: 'Exempt – processing of goods for export' },
    direction: 'output',
    category: 'exempt',
    rate: 0,
    forInvoices: false,
    countsForSmallBusinessLimit: true,
    validFrom: KNOWLEDGE_FROM,
    source: source26('§ 6 Abs 1 Z 1 iVm § 8 UStG', USTG_URL('6')),
    reportLines: [out('000', 'base'), out('012', 'base')],
    reportLinesSource: u30Item('4.1 and 4.6', '000, 012'),
  },
  {
    // Supplies of § 6 Abs 1 Z 2 to 6 (sea and air transport, cross-border passenger transport and the like; the wording of U 30 item 4.7). Not for invoices yet. Read at RIS on 2026-12-10 by the main session (§ 6 Abs 1 and 2, § 11 Abs 1 Z 3 lit e, § 12 Abs 3 to 5 UStG); UStR not read; not reviewed by a tax advisor (Q-74; ADR-0046).
    key: 'AT:vat.exempt.international',
    labels: { 'de-AT': 'Steuerfrei – § 6 Abs 1 Z 2 bis 6 (z. B. grenzüberschreitende Beförderung)', en: 'Exempt – § 6 Abs 1 Z 2 to 6 (e.g. cross-border transport)' },
    direction: 'output',
    category: 'exempt',
    rate: 0,
    forInvoices: false,
    countsForSmallBusinessLimit: true,
    validFrom: KNOWLEDGE_FROM,
    source: source26('§ 6 Abs 1 Z 2 bis 6 UStG', USTG_URL('6')),
    reportLines: [out('000', 'base'), out('015', 'base')],
    reportLinesSource: u30Item('4.1 and 4.7', '000, 015'),
  },
  {
    // Supply of real estate (§ 6 Abs 1 Z 9 lit a). No input tax deduction on the expenses that belong to it (MARIE does not exclude or apportion them: ADR-0046). The option to tax (§ 6 Abs 2) is the plain rate code and is not checked. Read at RIS on 2026-12-10 by the main session (§ 6 Abs 1 and 2, § 11 Abs 1 Z 3 lit e, § 12 Abs 3 to 5 UStG); UStR not read; not reviewed by a tax advisor (Q-74; ADR-0046).
    key: 'AT:vat.exempt.real_estate_supply',
    en16931Category: 'E',
    invoiceNoteKey: NOTE_EXEMPTION,
    labels: { 'de-AT': 'Steuerfrei – Grundstückslieferung', en: 'Exempt – supply of real estate' },
    direction: 'output',
    category: 'exempt',
    rate: 0,
    noInputDeduction: true,
    countsForSmallBusinessLimit: true,
    validFrom: KNOWLEDGE_FROM,
    source: source26('§ 6 Abs 1 Z 9 lit a UStG', USTG_URL('6')),
    reportLines: [out('000', 'base'), out('019', 'base')],
    reportLinesSource: u30Item('4.1 and 4.10', '000, 019'),
  },
  {
    // Other exempt supplies without input tax deduction that count towards the small-business limit. Read at RIS on 2026-12-10 by the main session (§ 6 Abs 1 and 2, § 11 Abs 1 Z 3 lit e, § 12 Abs 3 to 5 UStG); UStR not read; not reviewed by a tax advisor (Q-74; ADR-0046).
    key: 'AT:vat.exempt.no_deduction_counted',
    en16931Category: 'E',
    invoiceNoteKey: NOTE_EXEMPTION,
    labels: { 'de-AT': 'Steuerfrei ohne Vorsteuerabzug – zählt zur Kleinunternehmergrenze (z. B. Vermietung von Geschäftsräumen, Kreditgewährung)', en: 'Exempt without input tax deduction – counts towards the small-business limit (e.g. letting of business premises, lending)' },
    direction: 'output',
    category: 'exempt',
    rate: 0,
    noInputDeduction: true,
    countsForSmallBusinessLimit: true,
    validFrom: KNOWLEDGE_FROM,
    source: source26('§ 6 Abs 1 Z 7, Z 8 lit a bis c und e bis i, Z 9 lit c, Z 16 UStG', USTG_URL('6')),
    reportLines: [out('000', 'base'), out('020', 'base')],
    reportLinesSource: u30Item('4.1 and 4.12', '000, 020'),
  },
  {
    // Other exempt supplies without input tax deduction that § 6 Abs 1 Z 27 leaves out of the small-business limit. Read at RIS on 2026-12-10 by the main session (§ 6 Abs 1 and 2, § 11 Abs 1 Z 3 lit e, § 12 Abs 3 to 5 UStG); UStR not read; not reviewed by a tax advisor (Q-74; ADR-0046).
    key: 'AT:vat.exempt.no_deduction_not_counted',
    en16931Category: 'E',
    invoiceNoteKey: NOTE_EXEMPTION,
    labels: { 'de-AT': 'Steuerfrei ohne Vorsteuerabzug – zählt nicht zur Kleinunternehmergrenze (z. B. Privatlehrer, Versicherungsvertreter)', en: 'Exempt without input tax deduction – does not count towards the small-business limit (e.g. private tutor, insurance agent)' },
    direction: 'output',
    category: 'exempt',
    rate: 0,
    noInputDeduction: true,
    countsForSmallBusinessLimit: false,
    validFrom: KNOWLEDGE_FROM,
    source: source26('§ 6 Abs 1 Z 8 lit d und j, Z 9 lit b und d, Z 10 bis 15, Z 17 bis 26, Z 28 UStG', USTG_URL('6')),
    reportLines: [out('000', 'base'), out('020', 'base')],
    reportLinesSource: u30Item('4.1 and 4.12', '000, 020'),
  },
  {
    // Intra-Community supply of goods (Art. 6 Abs 1 with Art. 7 Abs 1 BMR, UStG Anhang): exempt, with input tax deduction, to a business (or a legal person) in another member
    // state that gave its VAT ID; reported in the recapitulative statement as goods (ADR-0051 slice 5). Art. 7 Abs 1 Z 5 makes the exemption depend on filing that statement.
    // The invoice names both VAT IDs and the exemption (Art. 11 Abs 1 Z 1 and Abs 2 BMR) and is no simplified invoice (Art. 11 Abs 5). U 30: line 000 (taxable supplies) and 017
    // (Art. 6 Abs 1 supplies without the vehicle lines). New vehicles, transfers of own goods (Art. 7 Abs 2), consignment stock and triangular transactions are not covered.
    // [uncertain] A small business is not offered the code (its supplies are exempt under § 6 Abs 1 Z 27; whether Art. 6 BMR applies next to it, UStR Rz 995 counts them
    // towards the limit, was not read). Read at RIS on 2026-12-12 (Art. 6, 7, 11 BMR); UStR not read; not reviewed by a tax advisor.
    key: 'AT:vat.exempt.intra_community_supply',
    en16931Category: 'K',
    invoiceNoteKey: NOTE_INTRA_COMMUNITY,
    labels: { 'de-AT': 'Steuerfrei – innergemeinschaftliche Lieferung', en: 'Exempt – intra-Community supply of goods' },
    direction: 'output',
    category: 'exempt',
    rate: 0,
    recapitulativeKind: 'goods',
    countsForSmallBusinessLimit: true,
    validFrom: KNOWLEDGE_FROM,
    source: source26('Art. 6 Abs 1 iVm Art. 7 Abs 1 BMR (UStG Anhang); Art. 11 Abs 1 Z 1 und Abs 2 BMR', BMR_URL),
    reportLines: [out('000', 'base'), out('017', 'base')],
    reportLinesSource: u30Item('4.1 and 4.8', '000, 017'),
  },
  {
    // Input tax shown on an invoice that may not be deducted (passenger cars, expenses that
    // are mostly not deductible for income tax). The tax is part of the cost. The rate is the
    // standard rate; other rates on such invoices are an open point (notes, section "Open").
    // Not for cars and motorcycles with a CO2 value of 0 g/km: § 12 Abs 2 Z 2a UStG is an exception
    // (deduction under the general rules of § 12; its cost limits are not checked, see Q-31).
    key: 'AT:vat.input.non_deductible',
    labels: { 'de-AT': 'Vorsteuer nicht abziehbar', en: 'Input tax not deductible' },
    direction: 'input',
    category: 'taxable',
    rate: 2000,
    inputDeductible: false,
    validFrom: KNOWLEDGE_FROM,
    source: source26('§ 12 Abs 2 Z 2 lit a und lit b UStG (exception: Z 2a, vehicles with 0 g CO2/km)', USTG_URL('12')),
  },
  {
    // A purchase whose invoice shows no VAT: bank fees, insurance, interest, wages, suppliers under the
    // small-business rule. Input tax is the tax shown separately on an invoice (§ 12 Abs 1 Z 1 lit a UStG:
    // "die von anderen Unternehmern in einer Rechnung (§ 11) an ihn gesondert ausgewiesene Steuer", wording
    // read at RIS on 2026-11-29); nothing shown, nothing to deduct. The category is 'exempt': the posting
    // policy refuses a tax amount other than 0 (tax_not_allowed) and books no VAT line, and the code has
    // no report lines, so it feeds no U 30 figure. Not reviewed by a tax advisor.
    // Also for a document that shows foreign VAT: it is not deductible input tax, because § 12 Abs 1 Z 1 lit a UStG covers only supplies
    // "im Inland" (read at RIS on 2026-12-26). The whole amount is then recorded as net.
    key: 'AT:vat.input.none',
    labels: { 'de-AT': 'Ohne Vorsteuer (keine oder ausländische Umsatzsteuer)', en: 'No input tax (no VAT or foreign VAT)' },
    direction: 'input',
    category: 'exempt',
    rate: 0,
    validFrom: KNOWLEDGE_FROM,
    source: source26('§ 12 Abs 1 Z 1 lit a UStG', USTG_URL('12')),
  },
  {
    // Foreign supplier without a business seat or establishment in Austria, recipient a business:
    // the recipient owes the tax (§ 19 Abs 1 zweiter Satz). The law and the U 30 make no difference
    // between EU and third-country suppliers, so there is one code. Tax owed: line 057;
    // the same tax deducted: line 066 (when the scheme and the code allow deduction).
    // The base has no line: line 000 is for the taxpayer's own supplies.
    key: 'AT:vat.reverse_charge.foreign_service',
    labels: { 'de-AT': 'Reverse Charge – Auslandsleistung', en: 'Reverse charge – service from abroad' },
    direction: 'both',
    category: 'reverse_charge',
    rate: 2000,
    inputDeductible: true,
    validFrom: KNOWLEDGE_FROM,
    source: source26('§ 19 Abs 1 zweiter Satz UStG; § 12 Abs 1 Z 3 UStG', `${USTG_URL('19')} ; ${USTG_URL('12')}`),
    reportLines: [out('057', 'tax'), inp('066', 'tax')],
    reportLinesSource: u1aNote('19 and 30 (lines 057 and 066); U 30-PDF-2026 Ziffer 4.22 and 5.5'),
  },
  {
    // As above at a reduced rate: § 19 Abs 1 UStG names no rate, so the rate of § 10 UStG applies
    // (e.g. electronic publications, § 10 Abs 2 Z 9). Same lines (057 owed, 066 deducted). Read at RIS and in UStR idF 10.12.2025 on
    // 2026-12-01; not reviewed by a tax advisor.
    key: 'AT:vat.reverse_charge.foreign_service_10',
    labels: { 'de-AT': 'Reverse Charge – Auslandsleistung (10 %)', en: 'Reverse charge – service from abroad (10 %)' },
    direction: 'both',
    category: 'reverse_charge',
    rate: 1000,
    inputDeductible: true,
    validFrom: KNOWLEDGE_FROM,
    source: source26('§ 19 Abs 1 zweiter Satz UStG; § 10 Abs 2 Z 9 UStG; § 12 Abs 1 Z 3 UStG', `${USTG_URL('19')} ; ${USTG_URL('10')} ; ${USTG_URL('12')}`),
    reportLines: [out('057', 'tax'), inp('066', 'tax')],
    reportLinesSource: u1aNote('19 and 30 (lines 057 and 066); U 30-PDF-2026 Ziffer 4.22 and 5.5'),
  },
  {
    // As above at a reduced rate: § 19 Abs 1 UStG names no rate, so the rate of § 10 UStG applies
    // (e.g. an artist granting rights to their own work, § 10 Abs 3 Z 4, UStR Rz 1389). Same lines (057 owed, 066 deducted). Read at RIS and in UStR idF 10.12.2025 on
    // 2026-12-01; not reviewed by a tax advisor.
    key: 'AT:vat.reverse_charge.foreign_service_13',
    labels: { 'de-AT': 'Reverse Charge – Auslandsleistung (13 %)', en: 'Reverse charge – service from abroad (13 %)' },
    direction: 'both',
    category: 'reverse_charge',
    rate: 1300,
    inputDeductible: true,
    validFrom: KNOWLEDGE_FROM,
    source: source26('§ 19 Abs 1 zweiter Satz UStG; § 10 Abs 3 Z 4 UStG; UStR Rz 1389; § 12 Abs 1 Z 3 UStG', `${USTG_URL('19')} ; ${USTG_URL('10')} ; ${USTG_URL('12')}`),
    reportLines: [out('057', 'tax'), inp('066', 'tax')],
    reportLinesSource: u1aNote('19 and 30 (lines 057 and 066); U 30-PDF-2026 Ziffer 4.22 and 5.5'),
  },
  // Goods delivered from another EU member state to a business (Art. 1 BMR), one code per rate and per deduction (ADR-0070).
  ...acquisitionCodes(true),
  ...acquisitionCodes(false),
  {
    // As `reverse_charge.foreign_service`, but the input tax may not be deducted (for example the leasing of a passenger car from abroad):
    // tax owed in line 057, nothing in line 066. § 19 UStG has no list of its own, the exclusions of § 12 Abs 2 Z 2 UStG apply to
    // the tax owed as the recipient too. Not reviewed by a tax advisor (ADR-0070).
    key: 'AT:vat.reverse_charge.foreign_service_non_deductible',
    labels: { 'de-AT': 'Reverse Charge – Auslandsleistung (20 %), Vorsteuer nicht abziehbar', en: 'Reverse charge – service from abroad (20 %), input tax not deductible' },
    direction: 'both',
    category: 'reverse_charge',
    rate: 2000,
    inputDeductible: false,
    validFrom: KNOWLEDGE_FROM,
    source: source26('§ 19 Abs 1 zweiter Satz UStG; § 12 Abs 2 Z 2 UStG', `${USTG_URL('19')} ; ${USTG_URL('12')}`),
    reportLines: [out('057', 'tax')],
    reportLinesSource: u1aNote('19 (line 057); U 30-PDF-2026 Ziffer 4.22'),
  },
  {
    // Service to a business in another EU member state: the place of supply is the recipient's
    // seat (§ 3a Abs 6), so the supply is not taxable in Austria and appears in no U 30 line.
    // The invoice names the recipient's VAT ID and says the recipient owes the tax (§ 11 Abs 1a).
    key: 'AT:vat.out_of_scope.eu_b2b_service',
    labels: { 'de-AT': 'Nicht steuerbar – EU-Leistung', en: 'Outside the scope – EU service' },
    direction: 'output',
    category: 'outside_scope',
    rate: 0,
    invoiceNoteKey: NOTE_RECIPIENT_LIABLE,
    // Validated technically in docs/spikes/0001-hybrid-invoice.md (sample 2); the tax classification is to be confirmed (Q-13).
    en16931Category: 'AE',
    // Reported in the recapitulative statement as a service (Art. 21 Abs 3 BMR; ADR-0051 slice 5).
    recapitulativeKind: 'service',
    countsForSmallBusinessLimit: false,
    validFrom: KNOWLEDGE_FROM,
    source: source26('§ 3a Abs 6 UStG; § 11 Abs 1a UStG', `${USTG_URL('3a')} ; ${USTG_URL('11')}`),
  },
  {
    // Service whose place of supply is in a third country: to a business there (§ 3a Abs 6 makes no difference between
    // the rest of the EU and a third country), or the grant of rights under copyright law to a non-business there
    // (§ 3a Abs 14 Z 1). Not taxable in Austria, in no U 30 line (U 1a note 3) and not in the recapitulative statement
    // (Art. 21 Abs 3 BMR names the rest of the EU only). § 11 Abs 1a asks for no note here. OPEN: any other service to a
    // non-business in a third country is taxable in Austria (§ 3a Abs 7): this code must not be used for it, and nothing
    // checks that. It has no EN 16931 category yet (O was not checked against the rules), so an invoice issued with it is
    // a plain PDF; the rules for issuing (invoicing.ts) do not resolve to it. Read at RIS in the versions of 2025-01-01,
    // 2025-06-01 and 2026-11-30 on 2026-11-30. Not reviewed by a tax advisor.
    key: 'AT:vat.out_of_scope.third_country_service',
    labels: { 'de-AT': 'Nicht steuerbar – Drittlandsleistung', en: 'Outside the scope – third-country service' },
    direction: 'output',
    category: 'outside_scope',
    rate: 0,
    countsForSmallBusinessLimit: false,
    validFrom: KNOWLEDGE_FROM,
    source: source26('§ 3a Abs 6 UStG; § 3a Abs 14 Z 1 UStG; U 1a Anm. 3', USTG_URL('3a')),
  },
  {
    // Money received without a supply in return (ADR-0045): a genuine grant (echter Zuschuss), damages (Schadenersatz). No exchange of
    // supplies, so no turnover tax (§ 1 Abs 1 Z 1 UStG: the tax is on supplies and services made for consideration). In no U 30 line.
    // Meant for an income receipt only: invoices and estimates never offer it (`forInvoices: false`). Whether a given payment is a
    // grant or a payment for a supply is the person's call and not checked. The small-business monitor (turnover by supply date)
    // leaves it out of the turnover, as the other out-of-scope codes (`countsForSmallBusinessLimit: false`).
    // Read at RIS on 2026-12-10 by the main session; UStR not read; not reviewed by a tax advisor.
    key: 'AT:vat.out_of_scope.no_supply',
    labels: { 'de-AT': 'Nicht steuerbar – kein Leistungsaustausch', en: 'Outside the scope – no supply' },
    direction: 'output',
    category: 'outside_scope',
    rate: 0,
    forInvoices: false,
    countsForSmallBusinessLimit: false,
    validFrom: KNOWLEDGE_FROM,
    source: source26('§ 1 Abs 1 Z 1 UStG', USTG_URL('1')),
  },
];

/**
 * A code with only those report lines whose form version is valid on the date. For 2025 the U 30 lines drop out (no U 30 is
 * computed), so the code carries no lines and no line source.
 */
function withKnownLines(code: TaxCode, known: ReadonlySet<string>): TaxCode {
  if (code.reportLines === undefined) return code;
  const carried = code.reportLines.flatMap((line) => (line.formKey === U30 && line.formVersion === FORM_YEAR ? U30_VERSIONS.map((formVersion) => ({ ...line, formVersion })) : [line]));
  const lines = carried.filter((line) => known.has(`${line.formKey}@${line.formVersion}`));
  if (lines.length === carried.length) return { ...code, reportLines: lines };
  const { reportLines: _lines, reportLinesSource: _source, ...rest } = code;
  return lines.length === 0 || code.reportLinesSource === undefined ? rest : { ...rest, reportLines: lines, reportLinesSource: code.reportLinesSource };
}

function assertKnown(on: IsoDate): void {
  if (on < KNOWLEDGE_FROM || on > KNOWLEDGE_UNTIL) {
    throw new OutsideKnowledgeError('AT', on, KNOWLEDGE_FROM, KNOWLEDGE_UNTIL);
  }
}

/** The module computes periodic VAT returns from 2026 on; 2025 was filed elsewhere. */
function assertU30Period(from: IsoDate): void {
  if (from < U30_YEAR_FROM) {
    throw new FormError('period_not_supported', `This module computes no periodic VAT return (U 30) before ${U30_YEAR_FROM}; the period starting ${from} was filed elsewhere.`);
  }
}

/** Last day of the month of an ISO date, e.g. 2026-02-10 gives 2026-02-28. */
function endOfMonth(date: IsoDate): IsoDate {
  const [year, month] = date.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${date.slice(0, 8)}${String(last).padStart(2, '0')}`;
}

const outputTaxPointSource = source26('§ 19 Abs 2 Z 1 lit b UStG (Istbesteuerung)', USTG_URL('19'));
const inputTaxPointSource = source26(
  '§ 12 Abs 1 Z 1 lit a und lit b UStG (Rechnung und Zahlung); UStR 2000 Rz 1818; spike 0030 Q-04',
  USTG_URL('12'),
);
const reverseChargeTaxPointSource = u1aNote('19');
const reverseChargePrepaidSource = source26(
  '§ 19 Abs 2 Z 1 lit b UStG: only consideration not yet paid when the service is performed takes the month of the supply; what was paid before takes the month of payment; UStR 2000 Rz 1875; Q-06 (d)',
  USTG_URL('19'),
);
const considerationChangeSource = source26(
  '§ 16 Abs 1 und 3 UStG (Berichtigung für den Zeitraum der Änderung des Entgeltes); UStR 2000 Rz 2386; ADR-0021; spike 0030 Q-37',
  USTG_URL('16'),
);
const acquisitionTaxPointSource = source26(
  'Art. 19 Abs 2 Z 1 BMR (Ausstellung der Rechnung, spätestens der 15. Tag des folgenden Kalendermonats); spike 0030 Q-09',
  `${BMR_URL}&Artikel=19`,
);

/** The 15th of the month after the date, e.g. 2026-03-20 gives 2026-04-15. */
function fifteenthOfNextMonth(date: IsoDate): IsoDate {
  const [year, month] = date.split('-').map(Number) as [number, number];
  const next = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 };
  return `${String(next.y).padStart(4, '0')}-${String(next.m).padStart(2, '0')}-15`;
}

const later = (a: IsoDate, b: IsoDate): IsoDate => (a >= b ? a : b);
const earlier = (a: IsoDate, b: IsoDate): IsoDate => (a <= b ? a : b);

/**
 * ADR-0021 section 2 and spike 0030 (Q-04, Q-09, Q-37). On the cash basis:
 * - Output: the payment date (for a refund, the day the money went back).
 * - Input, ordinary invoices: the later of invoice date and payment date
 *   (§ 12 Abs 1 Z 1 lit a, b UStG; UStR Rz 1818). No invoice date: the
 *   payment date, flagged as assumed.
 * - Reverse charge: the end of the month of the supply (payment date, assumed,
 *   without a supply date); paid in a month before that of the supply: the end
 *   of the month of payment (§ 19 Abs 2 Z 1 lit b UStG, Q-06 d); a change of the consideration: the credit note
 *   date (§ 16 Abs 1 UStG; UStR Rz 2386), else the payment date, assumed.
 * - Intra-community acquisition: the earlier of the invoice date and the 15th
 *   of the month after the acquisition (Art. 19 Abs 2 Z 1 BMR); a change of
 *   the consideration: the credit note date, else the payment date, assumed.
 * Nothing here was reviewed by a tax advisor.
 */
function taxPointDate(input: TaxPointInput): TaxPointResult {
  assertKnown(input.paymentDate);
  if (input.vatBasis === 'accrual') {
    throw new NotSupportedYetError('AT: the tax point under the accrual basis is not supported yet.');
  }
  const { category, paymentDate, supplyDate, invoiceDate } = input;
  if (input.side === 'output') {
    return { date: paymentDate, assumed: false, source: input.considerationChange === true ? considerationChangeSource : outputTaxPointSource };
  }
  if (category === 'reverse_charge') {
    if (input.considerationChange === true) {
      return invoiceDate === undefined
        ? { date: paymentDate, assumed: true, missing: ['invoice_date'], source: considerationChangeSource }
        : { date: invoiceDate, assumed: false, source: considerationChangeSource };
    }
    if (supplyDate === undefined) return { date: paymentDate, assumed: true, missing: ['supply_date'], source: reverseChargeTaxPointSource };
    // The month of the supply holds only for what was not yet paid when the service was performed; a payment of an earlier month is taxed in its own month.
    return paymentDate.slice(0, 7) < supplyDate.slice(0, 7)
      ? { date: endOfMonth(paymentDate), assumed: false, source: reverseChargePrepaidSource }
      : { date: endOfMonth(supplyDate), assumed: false, source: reverseChargeTaxPointSource };
  }
  if (category === 'intra_community') {
    if (input.considerationChange === true) {
      return invoiceDate === undefined
        ? { date: paymentDate, assumed: true, missing: ['invoice_date'], source: considerationChangeSource }
        : { date: invoiceDate, assumed: false, source: considerationChangeSource };
    }
    if (invoiceDate !== undefined && supplyDate !== undefined) {
      return { date: earlier(invoiceDate, fifteenthOfNextMonth(supplyDate)), assumed: false, source: acquisitionTaxPointSource };
    }
    if (invoiceDate !== undefined) {
      return { date: invoiceDate, assumed: true, missing: ['supply_date'], source: acquisitionTaxPointSource };
    }
    if (supplyDate !== undefined) {
      return { date: fifteenthOfNextMonth(supplyDate), assumed: true, missing: ['invoice_date'], source: acquisitionTaxPointSource };
    }
    return { date: paymentDate, assumed: true, missing: ['invoice_date', 'supply_date'], source: acquisitionTaxPointSource };
  }
  if (invoiceDate === undefined) {
    return { date: paymentDate, assumed: true, missing: ['invoice_date'], source: inputTaxPointSource };
  }
  return { date: later(invoiceDate, paymentDate), assumed: false, source: inputTaxPointSource };
}

const rateDateSource = source(
  '§ 28 Abs 69 UStG (§ 10 Abs 1a, 2, 3, 4 und Anlage 3 anzuwenden auf Umsätze, die nach dem 30. Juni 2026 ausgeführt werden); BMF-Info Umsatzsteuersenkung auf ausgewählte Nahrungsmittel, Frage 2',
  `${USTG_URL('28')} ; https://www.bmf.gv.at/rechtsnews/steuern-rechtsnews/aktuelle-infos-und-erlaesse/fachinformationen---umsatzsteuer/umsatzsteuersenkung-auf-ausgewaehlte-nahrungsmittel.html`,
);

/**
 * docs/spikes/0012-cash-basis-posting-notes.md, "Rate date": the rate change of
 * 2026-07-01 applies to supplies carried out after 2026-06-30 (§ 28 Abs 69
 * UStG), so the supply date selects the tax codes; the payment date only
 * decides when the tax arises (§ 19 Abs 2 Z 1 lit b). Without a supply date the
 * payment date stands in and the result is flagged as assumed. Whether the
 * supply date is the right date for every kind of supply (service periods
 * across the change, advance payments) is not settled; see the spike.
 */
function rateDate(input: RateDateInput): RateDateResult {
  assertKnown(input.paymentDate);
  if (input.supplyDate === undefined) return { date: input.paymentDate, assumed: true, source: rateDateSource };
  assertKnown(input.supplyDate);
  return { date: input.supplyDate, assumed: false, source: rateDateSource };
}

const thresholds = createThresholds(taxCodes);

/** The measures of a small-business profile whose only turnover is `amount` (gross) in January of the year of `on`. */
function smallBusinessInput(amount: MinorUnits, on: IsoDate): MonitorInput {
  const year = Number(on.slice(0, 4));
  return {
    on,
    currency: 'EUR',
    schemeKey: 'AT:small_business',
    vatFilingFrequency: 'none',
    taxProfileYears: [year - 2, year - 1, year],
    turnover: [{ year, month: 1, taxCode: 'AT:vat.exempt.small_business', categoryKey: null, net: amount, gross: amount, basis: 'supply' }],
    cash: [],
    foreignCurrencyDocuments: 0,
  };
}

function retainUntil(_recordType: RecordType, relatesTo: IsoDate): IsoDate {
  const year = Number(relatesTo.slice(0, 4));
  if (!Number.isInteger(year)) throw new RangeError(`Not an ISO date: ${relatesTo}`);
  return `${year + RETENTION_YEARS}-12-31`;
}

/** UStG as in force on 2025-01-01 (dated RIS version); the 2025 rules read there are the same as in 2026. */
const ustg2025 = (citation: string): SourceRef => ({
  citation,
  url: 'https://www.ris.bka.gv.at/GeltendeFassung.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10004873&FassungVom=2025-01-01',
  checkedOn: '2026-11-30',
  reviewedByTaxAdvisor: false,
});

function formatRatePercent(bp: number): string {
  const value = BigInt(bp);
  const whole = value / 100n;
  const frac = value % 100n;
  if (frac === 0n) return String(whole);
  return `${whole}.${String(frac).padStart(2, '0').replace(/0+$/, '')}`;
}

function fixtures2025(): readonly ConformanceFixture[] {
  const on = '2025-06-15';
  const rate = (key: string, expectRate: number | null, citation: string): ConformanceFixture => ({
    kind: 'tax_code_rate',
    name: `2025: ${key} ${expectRate === null ? 'does not exist' : `is ${formatRatePercent(expectRate)} %`}`,
    on,
    taxCodeKey: key,
    expectRate,
    source: ustg2025(citation),
  });
  return [
    rate('AT:vat.standard', 2000, '§ 10 Abs 1 UStG'),
    rate('AT:vat.reduced_13', 1300, '§ 10 Abs 3 UStG'),
    rate('AT:vat.reduced_10', 1000, '§ 10 Abs 2 UStG'),
    rate('AT:vat.special_19', 1900, '§ 10 Abs 4 UStG'),
    rate('AT:vat.reduced_4_9', null, '§ 10 Abs 1a UStG (from 2026-07-01)'),
    {
      kind: 'tax_code_lines',
      name: '2025: no U 30 is computed, so the standard-rate code carries no U 30 lines',
      on,
      taxCodeKey: 'AT:vat.standard',
      expectLines: [],
      expectInputDeductible: true,
      source: ustg2025('§ 10 Abs 1 UStG; no U 30 for 2025 in this module'),
    },
    {
      kind: 'chart_account_line',
      name: '2025: revenue from services is E 1a 2025 line 9040',
      schemeKey: 'AT:standard',
      on,
      accountKey: 'AT:ea.revenue_services',
      expectLines: [{ formKey: E1A, formVersion: '2025', lineKey: '9040' }],
      source: source26('E 1a-PDF-2025 (Version vom 24.10.2025), Kennzahl 9040', E1A_2025_URL),
    },
    {
      kind: 'form_version',
      name: '2025: E 1a is the published 2025 form',
      on,
      formKey: E1A,
      expectVersion: '2025',
      expectStatus: 'published',
      source: source26('E 1a-PDF-2025 (Version vom 24.10.2025)', E1A_2025_URL),
    },
    {
      kind: 'form_version',
      name: '2025: no U 30 version',
      on,
      formKey: U30,
      expectVersion: null,
      source: source26('U 30-PDF-2026 (Version 13.03.2026): form valid from 2026', U30_URL),
    },
    {
      kind: 'threshold',
      name: '2025: 60 500 Euro is still within the 10 % tolerance',
      monitorKey: SMALL_BUSINESS_MONITOR,
      input: smallBusinessInput(60_500_00, '2025-11-01'),
      expectState: 'tolerance',
      source: ustg2025('§ 6 Abs 1 Z 27 UStG'),
    },
    {
      kind: 'tax_point_date',
      name: '2025: cash basis, output: a sale falls on the payment date',
      input: { category: 'taxable', side: 'output', vatBasis: 'cash', paymentDate: '2025-03-15', supplyDate: '2025-02-10', invoiceDate: '2025-02-12' },
      expectDate: '2025-03-15',
      expectAssumed: false,
      source: ustg2025('§ 19 Abs 2 Z 1 lit b UStG (Istbesteuerung)'),
    },
  ];
}

/** The year 2027 (Fassung 2027-01-01 read at RIS on 2026-12-05): rates and tax points as in 2026; the forms are assumed. */
function fixtures2027(): readonly ConformanceFixture[] {
  const on = '2027-03-15';
  const rate = (key: string, expectRate: number, citation: string, bgbl = false): ConformanceFixture => ({
    kind: 'tax_code_rate',
    name: `2027: ${key} is ${formatRatePercent(expectRate)} %`,
    on,
    taxCodeKey: key,
    expectRate,
    source: bgbl ? bgbl2026I37(citation) : ustg2027(citation),
  });
  return [
    rate('AT:vat.standard', 2000, '§ 10 Abs 1 UStG'),
    rate('AT:vat.reduced_13', 1300, '§ 10 Abs 3 UStG'),
    rate('AT:vat.reduced_10', 1000, '§ 10 Abs 2 UStG'),
    rate('AT:vat.special_19', 1900, '§ 10 Abs 4 UStG'),
    rate('AT:vat.reduced_4_9', 490, '§ 10 Abs 1a und Anlage 3 UStG (BGBl. I Nr. 37/2026, no end date)', true),
    {
      kind: 'tax_code_lines',
      name: '2027: the standard-rate code feeds the lines of U 30 version 2027',
      on,
      taxCodeKey: 'AT:vat.standard',
      expectLines: [
        { formKey: U30, formVersion: '2027', lineKey: '000', side: 'output', amount: 'base' },
        { formKey: U30, formVersion: '2027', lineKey: '022', side: 'output', amount: 'base' },
        { formKey: U30, formVersion: '2027', lineKey: '060', side: 'input', amount: 'tax' },
      ],
      expectInputDeductible: true,
      source: bmfXsd('UVA-XSD "ab 07/2026" (open-ended): line keys of 2026 carried over to 2027'),
    },
    {
      kind: 'form_version',
      name: 'U 30 for 2027 is assumed from 2026 (no 2027 PDF published on 2026-12-05)',
      on,
      formKey: U30,
      expectVersion: '2027',
      expectStatus: 'assumed',
      source: bmfXsd('UVA-XSD "ab 07/2026" (open-ended); no U 30-PDF 2027 published on 2026-12-05'),
    },
    {
      kind: 'form_version',
      name: 'E 1a for 2027 is the 2025 guide carried over',
      on,
      formKey: E1A,
      expectVersion: '2027',
      expectStatus: 'assumed',
      source: source26('E 2 (Ausfüllhilfe E 1/E 1a 2025, Version 14.11.2025); no 2026 or 2027 form published on 2026-12-05', E2_URL),
    },
    {
      kind: 'chart_account_line',
      name: '2027: revenue from services is E 1a 2027 line 9040',
      schemeKey: 'AT:standard',
      on,
      accountKey: 'AT:ea.revenue_services',
      expectLines: [{ formKey: E1A, formVersion: '2027', lineKey: '9040' }],
      source: e2Note('18', '9040'),
    },
    {
      kind: 'tax_point_date',
      name: '2027: cash basis, output: a supply of December 2026 paid in January 2027 falls on the payment date',
      input: { category: 'taxable', side: 'output', vatBasis: 'cash', paymentDate: '2027-01-10', supplyDate: '2026-12-20', invoiceDate: '2026-12-22' },
      expectDate: '2027-01-10',
      expectAssumed: false,
      source: ustg2027('§ 19 Abs 2 Z 1 lit b UStG (Istbesteuerung)'),
    },
    {
      kind: 'threshold',
      name: '2027: 60 500 Euro is still within the 10 % tolerance',
      monitorKey: SMALL_BUSINESS_MONITOR,
      input: smallBusinessInput(60_500_00, '2027-11-01'),
      expectState: 'tolerance',
      source: ustg2027('§ 6 Abs 1 Z 27 UStG'),
    },
    {
      kind: 'retention',
      name: 'a receipt of March 2027 is kept until the end of 2034',
      recordType: 'receipt',
      relatesTo: '2027-03-15',
      expectRetainUntil: '2034-12-31',
      source: retentionSource,
    },
  ];
}

const fixtures: readonly ConformanceFixture[] = [
  ...fixtures2025(),
  ...fixtures2027(),
  {
    kind: 'tax_code_rate',
    name: 'standard rate is 20 %',
    on: '2026-03-15',
    taxCodeKey: 'AT:vat.standard',
    expectRate: 2000,
    source: ratesSource('Abs 1'),
  },
  {
    kind: 'tax_code_rate',
    name: '4.9 % rate does not exist before 2026-07-01',
    on: '2026-06-30',
    taxCodeKey: 'AT:vat.reduced_4_9',
    expectRate: null,
    source: ratesSource('Abs 1a'),
  },
  {
    kind: 'tax_code_rate',
    name: '4.9 % rate exists from 2026-07-01',
    on: '2026-07-01',
    taxCodeKey: 'AT:vat.reduced_4_9',
    expectRate: 490,
    source: ratesSource('Abs 1a'),
  },
  {
    kind: 'tax_code_lines',
    name: 'standard-rate sales feed lines 000 and 022, input tax line 060',
    on: '2026-03-15',
    taxCodeKey: 'AT:vat.standard',
    expectLines: [out('000', 'base'), out('022', 'base'), inp('060', 'tax')],
    expectInputDeductible: true,
    source: u30Item('4.1, 4.14 and 5.1', '000, 022, 060'),
  },
  {
    kind: 'tax_code_lines',
    name: 'reverse charge on a foreign service: tax owed in line 057, deducted in line 066, no base line',
    on: '2026-03-15',
    taxCodeKey: 'AT:vat.reverse_charge.foreign_service',
    expectLines: [out('057', 'tax'), inp('066', 'tax')],
    expectInputDeductible: true,
    source: u1aNote('19 and 30'),
  },
  {
    kind: 'tax_code_rate',
    name: 'reverse charge on a foreign service is at the standard rate',
    on: '2026-03-15',
    taxCodeKey: 'AT:vat.reverse_charge.foreign_service',
    expectRate: 2000,
    source: source26('§ 19 Abs 1 zweiter Satz UStG', USTG_URL('19')),
  },
  {
    kind: 'tax_code_lines',
    name: 'reverse charge on a foreign service at 10 %: tax owed in line 057, deducted in line 066, no base line',
    on: '2026-03-15',
    taxCodeKey: 'AT:vat.reverse_charge.foreign_service_10',
    expectLines: [out('057', 'tax'), inp('066', 'tax')],
    expectInputDeductible: true,
    source: u1aNote('19 and 30'),
  },
  {
    kind: 'tax_code_rate',
    name: 'reverse charge on a foreign service at the reduced rate of 10 %',
    on: '2026-03-15',
    taxCodeKey: 'AT:vat.reverse_charge.foreign_service_10',
    expectRate: 1000,
    source: source26('§ 19 Abs 1 zweiter Satz UStG; § 10 Abs 2 Z 9 UStG', `${USTG_URL('19')} ; ${USTG_URL('10')}`),
  },
  {
    kind: 'tax_code_lines',
    name: 'reverse charge on a foreign service at 13 %: tax owed in line 057, deducted in line 066, no base line',
    on: '2026-03-15',
    taxCodeKey: 'AT:vat.reverse_charge.foreign_service_13',
    expectLines: [out('057', 'tax'), inp('066', 'tax')],
    expectInputDeductible: true,
    source: u1aNote('19 and 30'),
  },
  {
    kind: 'tax_code_rate',
    name: 'reverse charge on a foreign service at the reduced rate of 13 %',
    on: '2026-03-15',
    taxCodeKey: 'AT:vat.reverse_charge.foreign_service_13',
    expectRate: 1300,
    source: source26('§ 19 Abs 1 zweiter Satz UStG; § 10 Abs 3 Z 4 UStG; UStR Rz 1389', `${USTG_URL('19')} ; ${USTG_URL('10')}`),
  },
  {
    kind: 'tax_code_lines',
    name: 'intra-community acquisition: bases in lines 070 and 072, tax deducted in line 065',
    on: '2026-03-15',
    taxCodeKey: 'AT:vat.intra_community_acquisition',
    expectLines: [out('070', 'base'), out('072', 'base'), inp('065', 'tax')],
    expectInputDeductible: true,
    source: u1aNote('21, 22, 23 and 29'),
  },
  ...ACQUISITION_RATES.flatMap(({ suffix, rate, line, from }): ConformanceFixture[] => {
    const on = from > '2026-03-15' ? from : '2026-03-15';
    const key = `AT:vat.intra_community_acquisition${suffix}`;
    return [
      { kind: 'tax_code_rate', name: `intra-community acquisition at ${formatRatePercent(rate)} %`, on, taxCodeKey: key, expectRate: rate, source: ratesSource('Abs 1 bis 4') },
      {
        kind: 'tax_code_lines',
        name: `intra-community acquisition without deduction at ${formatRatePercent(rate)} %: bases in lines 070 and ${line}, nothing in line 065`,
        on,
        taxCodeKey: `${key}_non_deductible`,
        expectLines: [out('070', 'base'), out(line, 'base')],
        expectInputDeductible: false,
        source: source26('Art. 12 Abs 4 BMR; UStR Rz 4060, 4061', BMR_URL),
      },
      ...(suffix === ''
        ? []
        : [
            {
              kind: 'tax_code_lines' as const,
              name: `intra-community acquisition at ${formatRatePercent(rate)} %: bases in lines 070 and ${line}, tax deducted in line 065`,
              on,
              taxCodeKey: key,
              expectLines: [out('070', 'base'), out(line, 'base'), inp('065', 'tax')],
              expectInputDeductible: true,
              source: u1aNote('21, 22, 23 and 29'),
            },
          ]),
    ];
  }),
  {
    kind: 'tax_code_lines',
    name: 'reverse charge on a foreign service without deduction: tax owed in line 057 only',
    on: '2026-03-15',
    taxCodeKey: 'AT:vat.reverse_charge.foreign_service_non_deductible',
    expectLines: [out('057', 'tax')],
    expectInputDeductible: false,
    source: source26('§ 12 Abs 2 Z 2 UStG', USTG_URL('12')),
  },
  {
    kind: 'tax_code_lines',
    name: 'a service to an EU business is not taxable in Austria and appears in no U 30 line',
    on: '2026-03-15',
    taxCodeKey: 'AT:vat.out_of_scope.eu_b2b_service',
    expectLines: [],
    expectInputDeductible: true,
    source: u1aNote('3'),
  },
  {
    kind: 'tax_code_lines',
    name: 'a service with its place of supply in a third country is not taxable in Austria and appears in no U 30 line',
    on: '2026-03-15',
    taxCodeKey: 'AT:vat.out_of_scope.third_country_service',
    expectLines: [],
    expectInputDeductible: true,
    source: u1aNote('3'),
  },
  {
    kind: 'tax_code_lines',
    name: 'input tax that may not be deducted feeds no line',
    on: '2026-03-15',
    taxCodeKey: 'AT:vat.input.non_deductible',
    expectLines: [],
    expectInputDeductible: false,
    source: u1aNote('25'),
  },
  {
    kind: 'tax_point_date',
    name: 'cash basis, output: a sale falls on the payment date',
    input: { category: 'taxable', side: 'output', vatBasis: 'cash', paymentDate: '2026-03-15', supplyDate: '2026-02-10', invoiceDate: '2026-02-12' },
    expectDate: '2026-03-15',
    expectAssumed: false,
    source: outputTaxPointSource,
  },
  {
    kind: 'tax_point_date',
    name: 'cash basis, output: a refund to the customer falls on the day the money went back',
    input: { category: 'taxable', side: 'output', vatBasis: 'cash', paymentDate: '2026-05-20', considerationChange: true },
    expectDate: '2026-05-20',
    expectAssumed: false,
    source: considerationChangeSource,
  },
  {
    kind: 'tax_point_date',
    name: 'cash basis, input: invoice before payment, the payment date',
    input: { category: 'taxable', side: 'input', vatBasis: 'cash', paymentDate: '2026-03-15', supplyDate: '2026-02-10', invoiceDate: '2026-02-12' },
    expectDate: '2026-03-15',
    expectAssumed: false,
    source: inputTaxPointSource,
  },
  {
    kind: 'tax_point_date',
    name: 'cash basis, input: paid before the invoice, the invoice date',
    input: { category: 'taxable', side: 'input', vatBasis: 'cash', paymentDate: '2026-02-01', invoiceDate: '2026-02-12' },
    expectDate: '2026-02-12',
    expectAssumed: false,
    source: inputTaxPointSource,
  },
  {
    kind: 'tax_point_date',
    name: 'cash basis, input: no invoice date, the payment date, flagged as assumed',
    input: { category: 'taxable', side: 'input', vatBasis: 'cash', paymentDate: '2026-03-15' },
    expectDate: '2026-03-15',
    expectAssumed: true,
    expectMissing: ['invoice_date'],
    source: inputTaxPointSource,
  },
  {
    kind: 'tax_point_date',
    name: 'cash basis, input: a credit note on an ordinary purchase, the later of its date and the refund',
    input: { category: 'taxable', side: 'input', vatBasis: 'cash', paymentDate: '2026-05-02', invoiceDate: '2026-05-10', considerationChange: true },
    expectDate: '2026-05-10',
    expectAssumed: false,
    source: inputTaxPointSource,
  },
  {
    kind: 'tax_point_date',
    name: 'cash basis, input: exempt and small-business purchases follow the same rule',
    input: { category: 'small_business', side: 'input', vatBasis: 'cash', paymentDate: '2026-05-02', invoiceDate: '2026-04-20' },
    expectDate: '2026-05-02',
    expectAssumed: false,
    source: inputTaxPointSource,
  },
  {
    kind: 'tax_point_date',
    name: 'reverse charge: the end of the month of the supply, whatever the payment date',
    input: { category: 'reverse_charge', side: 'input', vatBasis: 'cash', paymentDate: '2026-04-03', supplyDate: '2026-02-10', invoiceDate: '2026-03-01' },
    expectDate: '2026-02-28',
    expectAssumed: false,
    source: reverseChargeTaxPointSource,
  },
  {
    kind: 'tax_point_date',
    name: 'reverse charge paid in a month before the supply: the end of the month of payment',
    input: { category: 'reverse_charge', side: 'input', vatBasis: 'cash', paymentDate: '2026-01-20', supplyDate: '2026-03-10', invoiceDate: '2026-01-15' },
    expectDate: '2026-01-31',
    expectAssumed: false,
    source: reverseChargePrepaidSource,
  },
  {
    kind: 'tax_point_date',
    name: 'reverse charge paid in the month of the supply, before its day: the end of that month',
    input: { category: 'reverse_charge', side: 'input', vatBasis: 'cash', paymentDate: '2026-03-02', supplyDate: '2026-03-10' },
    expectDate: '2026-03-31',
    expectAssumed: false,
    source: reverseChargeTaxPointSource,
  },
  {
    kind: 'tax_point_date',
    name: 'reverse charge: the end of a 31-day month',
    input: { category: 'reverse_charge', side: 'input', vatBasis: 'cash', paymentDate: '2026-04-03', supplyDate: '2026-03-31' },
    expectDate: '2026-03-31',
    expectAssumed: false,
    source: reverseChargeTaxPointSource,
  },
  {
    kind: 'tax_point_date',
    name: 'reverse charge without a supply date: the payment date, flagged as assumed',
    input: { category: 'reverse_charge', side: 'input', vatBasis: 'cash', paymentDate: '2026-04-03' },
    expectDate: '2026-04-03',
    expectAssumed: true,
    expectMissing: ['supply_date'],
    source: reverseChargeTaxPointSource,
  },
  {
    kind: 'tax_point_date',
    name: 'reverse charge, credit note: the credit note date',
    input: { category: 'reverse_charge', side: 'input', vatBasis: 'cash', paymentDate: '2026-06-03', supplyDate: '2026-02-10', invoiceDate: '2026-05-20', considerationChange: true },
    expectDate: '2026-05-20',
    expectAssumed: false,
    source: considerationChangeSource,
  },
  {
    kind: 'tax_point_date',
    name: 'reverse charge, credit note without a date: the payment date, flagged as assumed',
    input: { category: 'reverse_charge', side: 'input', vatBasis: 'cash', paymentDate: '2026-06-03', supplyDate: '2026-02-10', considerationChange: true },
    expectDate: '2026-06-03',
    expectAssumed: true,
    expectMissing: ['invoice_date'],
    source: considerationChangeSource,
  },
  {
    kind: 'tax_point_date',
    name: 'intra-community acquisition: the invoice date when it is before the 15th of the next month',
    input: { category: 'intra_community', side: 'input', vatBasis: 'cash', paymentDate: '2026-06-03', supplyDate: '2026-03-20', invoiceDate: '2026-04-05' },
    expectDate: '2026-04-05',
    expectAssumed: false,
    source: acquisitionTaxPointSource,
  },
  {
    kind: 'tax_point_date',
    name: 'intra-community acquisition: the 15th of the next month when the invoice comes later',
    input: { category: 'intra_community', side: 'input', vatBasis: 'cash', paymentDate: '2026-06-03', supplyDate: '2026-03-20', invoiceDate: '2026-05-05' },
    expectDate: '2026-04-15',
    expectAssumed: false,
    source: acquisitionTaxPointSource,
  },
  {
    kind: 'tax_point_date',
    name: 'intra-community acquisition in December: the 15th of January',
    input: { category: 'intra_community', side: 'input', vatBasis: 'cash', paymentDate: '2026-12-31', supplyDate: '2026-12-20', invoiceDate: '2027-01-20' },
    expectDate: '2027-01-15',
    expectAssumed: false,
    source: acquisitionTaxPointSource,
  },
  {
    kind: 'tax_point_date',
    name: 'intra-community acquisition with only the invoice date: it is used, flagged as assumed',
    input: { category: 'intra_community', side: 'input', vatBasis: 'cash', paymentDate: '2026-06-03', invoiceDate: '2026-04-05' },
    expectDate: '2026-04-05',
    expectAssumed: true,
    expectMissing: ['supply_date'],
    source: acquisitionTaxPointSource,
  },
  {
    kind: 'tax_point_date',
    name: 'intra-community acquisition with only the supply date: the 15th of the next month, flagged as assumed',
    input: { category: 'intra_community', side: 'input', vatBasis: 'cash', paymentDate: '2026-06-03', supplyDate: '2026-03-20' },
    expectDate: '2026-04-15',
    expectAssumed: true,
    expectMissing: ['invoice_date'],
    source: acquisitionTaxPointSource,
  },
  {
    kind: 'tax_point_date',
    name: 'intra-community acquisition without dates: the payment date, flagged as assumed',
    input: { category: 'intra_community', side: 'input', vatBasis: 'cash', paymentDate: '2026-06-03' },
    expectDate: '2026-06-03',
    expectAssumed: true,
    expectMissing: ['invoice_date', 'supply_date'],
    source: acquisitionTaxPointSource,
  },
  {
    kind: 'tax_point_date',
    name: 'intra-community acquisition, credit note: the credit note date',
    input: { category: 'intra_community', side: 'input', vatBasis: 'cash', paymentDate: '2026-06-03', supplyDate: '2026-03-20', invoiceDate: '2026-05-12', considerationChange: true },
    expectDate: '2026-05-12',
    expectAssumed: false,
    source: considerationChangeSource,
  },
  {
    kind: 'tax_point_date',
    name: 'intra-community acquisition, credit note without a date: the payment date, flagged as assumed',
    input: { category: 'intra_community', side: 'input', vatBasis: 'cash', paymentDate: '2026-06-03', considerationChange: true },
    expectDate: '2026-06-03',
    expectAssumed: true,
    expectMissing: ['invoice_date'],
    source: considerationChangeSource,
  },
  {
    kind: 'form_version',
    name: 'E 1a for 2026 is the 2025 guide carried over',
    on: '2026-03-15',
    formKey: E1A,
    expectVersion: '2026',
    expectStatus: 'assumed',
    source: source26('E 2 (Ausfüllhilfe E 1/E 1a 2025, Version 14.11.2025)', E2_URL),
  },
  {
    kind: 'form_version',
    name: 'U 30 for 2026 is published',
    on: '2026-03-15',
    formKey: 'AT:U30',
    expectVersion: '2026',
    expectStatus: 'published',
    source: source26('U 30-PDF-2026 (Version 13.03.2026)', U30_URL),
  },
  {
    kind: 'tax_code_lines',
    name: 'small-business supplies feed lines 000 and 016',
    on: '2026-03-15',
    taxCodeKey: 'AT:vat.exempt.small_business',
    expectLines: [out('000', 'base'), out('016', 'base')],
    expectInputDeductible: true,
    source: u1aNote('1 and 10'),
  },
  ...(['AT:standard', 'AT:small_business'] as const).flatMap((schemeKey): readonly ConformanceFixture[] => [
    {
      kind: 'chart_report_coverage',
      name: `${schemeKey}: every income and expense category feeds exactly one E 1a line`,
      schemeKey,
      on: '2026-03-15',
      kinds: ['income', 'expense'],
      formKey: E1A,
      source: e2Note('17.5, 18 to 53', '9040 to 9230'),
    },
    {
      kind: 'chart_account_line',
      name: `${schemeKey}: revenue from services is E 1a line 9040`,
      schemeKey,
      on: '2026-03-15',
      accountKey: 'AT:ea.revenue_services',
      expectLines: [{ formKey: E1A, formVersion: FORM_YEAR, lineKey: '9040' }],
      source: e2Note('18', '9040'),
    },
    {
      kind: 'chart_account_line',
      name: `${schemeKey}: licence fees are E 1a line 9190`,
      schemeKey,
      on: '2026-03-15',
      accountKey: 'AT:ea.license_fees',
      expectLines: [{ formKey: E1A, formVersion: FORM_YEAR, lineKey: '9190' }],
      source: e2Note('38', '9190'),
    },
    {
      kind: 'chart_account_line',
      name: `${schemeKey}: expenses without a line of their own are E 1a line 9230`,
      schemeKey,
      on: '2026-03-15',
      accountKey: 'AT:ea.software_subscriptions',
      expectLines: [{ formKey: E1A, formVersion: FORM_YEAR, lineKey: '9230' }],
      source: e2Note('17.5 and 53', '9230'),
    },
    {
      kind: 'chart_account_deductible',
      name: `${schemeKey}: business meals are deductible at most by half (§ 20 Abs 1 Z 3 EStG)`,
      schemeKey,
      on: '2026-03-15',
      accountKey: 'AT:ea.hospitality',
      expectBasisPoints: 5000,
      source: source26('§ 20 Abs 1 Z 3 EStG', ESTG_URL('20')),
    },
    {
      kind: 'chart_account_deductible',
      name: `${schemeKey}: office supplies have no deductibility cap`,
      schemeKey,
      on: '2026-03-15',
      accountKey: 'AT:ea.office_supplies',
      expectBasisPoints: null,
      source: e2Note('53', '9230'),
    },
  ]),
  {
    kind: 'threshold',
    name: 'exactly 55 000 Euro is within the small-business threshold',
    monitorKey: SMALL_BUSINESS_MONITOR,
    input: smallBusinessInput(55_000_00, '2026-10-01'),
    expectState: 'near',
    source: smallBusinessSource,
  },
  {
    kind: 'threshold',
    name: '55 500 Euro is within the 10 % tolerance (UStR Rz 996, example 1)',
    monitorKey: SMALL_BUSINESS_MONITOR,
    input: smallBusinessInput(55_500_00, '2026-12-31'),
    expectState: 'tolerance',
    source: smallBusinessSource,
  },
  {
    kind: 'threshold',
    name: 'exactly 60 500 Euro is still within the tolerance',
    monitorKey: SMALL_BUSINESS_MONITOR,
    input: smallBusinessInput(60_500_00, '2026-11-01'),
    expectState: 'tolerance',
    source: smallBusinessSource,
  },
  {
    kind: 'threshold',
    name: '61 800 Euro exceeds the tolerance (UStR Rz 996, example 2)',
    monitorKey: SMALL_BUSINESS_MONITOR,
    input: smallBusinessInput(61_800_00, '2026-11-01'),
    expectState: 'exceeded',
    source: smallBusinessSource,
  },
  {
    kind: 'rate_date',
    name: 'supply on 2026-06-30 paid on 2026-07-05 gets the rates of the supply: no 4.9 % code',
    input: { paymentDate: '2026-07-05', supplyDate: '2026-06-30' },
    expectDate: '2026-06-30',
    expectAssumed: false,
    taxCodeKey: 'AT:vat.reduced_4_9',
    expectRate: null,
    source: rateDateSource,
  },
  {
    kind: 'rate_date',
    name: 'supply on 2026-07-01 paid earlier gets the 4.9 % code',
    input: { paymentDate: '2026-06-20', supplyDate: '2026-07-01' },
    expectDate: '2026-07-01',
    expectAssumed: false,
    taxCodeKey: 'AT:vat.reduced_4_9',
    expectRate: 490,
    source: rateDateSource,
  },
  {
    kind: 'rate_date',
    name: 'without a supply date the payment date stands in and is flagged as assumed',
    input: { paymentDate: '2026-07-05' },
    expectDate: '2026-07-05',
    expectAssumed: true,
    taxCodeKey: 'AT:vat.reduced_4_9',
    expectRate: 490,
    source: rateDateSource,
  },
  {
    kind: 'retention',
    name: 'a receipt of March 2026 is kept until the end of 2033',
    recordType: 'receipt',
    relatesTo: '2026-03-15',
    expectRetainUntil: '2033-12-31',
    source: retentionSource,
  },
];

export const austria: CountryModule = {
  meta: {
    code: 'AT',
    name: 'Österreich',
    defaultCurrency: 'EUR',
    locales: ['de-AT', 'en'],
    moduleVersion: '0.0.0',
    knowledgeFrom: KNOWLEDGE_FROM,
    knowledgeUntil: KNOWLEDGE_UNTIL,
  },

  taxProfile: {
    schemes: () => schemes,
    profitVatTreatmentRuleSource: 'EStR 2000 Rz 760 to 762; read at Linde and the 2009 Findok PDF, the current wording is not checked in Findok',
  },

  tax: {
    codes(on) {
      assertKnown(on);
      const known = new Set(formVersions.filter((v) => v.validFrom <= on && on <= v.validUntil).map((v) => `${v.formKey}@${v.version}`));
      return taxCodes
        .filter((code) => code.validFrom <= on && (code.validUntil === undefined || on <= code.validUntil))
        .map((code) => withKnownLines(code, known));
    },
    taxPointDate,
    rateDate,
    resolve: resolveTax,
  },

  assets: {
    rules(on) {
      assertKnown(on);
      return assetRules;
    },
  },

  bookingFiles: { programs: () => [rzl] },

  bankCharges: { accountTemplateKey: 'AT:ea.bank_fees', taxCodeKey: 'AT:vat.input.none' },

  taxOffice: { vatChargesCategoryKey: 'AT:ea.tax_office_charges', recognition: { recognise: recogniseTaxOffice, parseRemittance: parseTaxOfficeRemittance } },

  invoiceRules,

  identifiers: { validate: validateIdentifier },

  invoiceTexts: { labels: invoiceLabels },

  forms: {
    versions(on) {
      assertKnown(on);
      return formVersions.filter((v) => v.validFrom <= on && on <= v.validUntil);
    },
    finalize(input) {
      const { from, to } = returnPeriodDates(input.period);
      assertKnown(from);
      assertKnown(to);
      assertU30Period(from);
      return finalizeU30(input);
    },
    parameters: (formKey, formVersion) => (formKey === U30_FORM_KEY && (formVersion === '2026' || formVersion === '2027') ? u30Parameters() : []),
    lineLabels: (formKey, formVersion) => (formKey === U30_FORM_KEY && (formVersion === '2026' || formVersion === '2027') ? u30LineLabels() : {}),
    exportFile(input) {
      const { from, to } = returnPeriodDates(input.period);
      assertKnown(from);
      assertKnown(to);
      assertU30Period(from);
      return exportU30(input);
    },
    dueDate: (formKey, period) => (formKey === U30_FORM_KEY ? dueDateOf(period) : undefined),
  },

  annualReport: {
    form: (year) => annualProfitForm(year, (version) => formVersions.find((candidate) => candidate.formKey === E1A && candidate.version === version)),
  },

  recapitulativeStatement: AT_RECAPITULATIVE_STATEMENT,

  thresholds,

  chart: {
    template(schemeKey, on) {
      assertKnown(on);
      return chartTemplate(schemeKey, on);
    },
    systemAccounts,
    parkingWithoutTax: PARKING_WITHOUT_TAX,
    serviceFromThirdCountry: SERVICE_FROM_THIRD_COUNTRY,
  },

  retention: {
    retainUntil,
  },

  conformance: {
    fixtures: () => [...fixtures, ...invoiceFixtures],
  },
};
export * from "./uva/index.js";
export * from './vehicles.js';
