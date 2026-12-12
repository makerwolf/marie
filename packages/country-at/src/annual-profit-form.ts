/**
 * The annual profit form of Austria for a cash-basis taxpayer: the E 1a (point 4 "Gewinnermittlung" and point 5 "Korrekturen und
 * Ergänzungen"), in form order, as ADR-0051 slice 1 needs it. Read from the BMF guide E 2 for 2025 (version 14.11.2025) and the English
 * form E 1a 2025 (version 24.10.2025); nothing here was reviewed by a tax advisor.
 *
 * `kept` is true for a line the books fill: a category of the chart template feeds it (`chart.ts`), or it is derived (9280 from the
 * deductible share of an account, 9093 and 9233 from the VAT lines under the gross method). Every other line is listed with its label so
 * that a person sees what is still to be thought of; MARIE computes none of them. Lines of the balance sheet (9070, 9080, 9140, 9142)
 * and of the sale of a business (9020, 9021, 9030), of a partnership share (9237, 9249) and the flat-rate line 9259 (which "must not be
 * filled in", E 2 note 3) are left out.
 *
 * The labels are the headings of the E 2 notes; English wording is a plain translation of MARIE's own, not the official one.
 */
import type { AnnualProfitForm, AnnualProfitLine, AnnualProfitSection, SourceRef } from '@marie/country-api';
import { E1A, FORM_YEAR } from './chart.js';
import { E2_URL, e2Note, source } from './sources.js';

type Spec = readonly [lineKey: string, section: AnnualProfitSection, de: string, en: string, kept: boolean, note: string];

const SPECS: readonly Spec[] = [
  // Betriebseinnahmen (E 2 notes 18 to 24)
  ['9040', 'income', 'Erlöse ohne Mitteilung nach § 109a EStG', 'Revenue without a notification under § 109a EStG', true, '18'],
  ['9050', 'income', 'Erlöse mit Mitteilung nach § 109a EStG', 'Revenue with a notification under § 109a EStG', true, '19'],
  ['9060', 'income', 'Anlagenerträge und Entnahmewerte von Anlagevermögen', 'Income from fixed assets and withdrawal values', true, '20'],
  ['9090', 'income', 'Übrige Betriebseinnahmen (inklusive Finanzerträge)', 'Other operating income (including financial income)', true, '23'],
  ['9093', 'income', 'Vereinnahmte Umsatzsteuer (Bruttosystem, Nettodarstellung)', 'VAT received (gross method, net presentation)', true, '24'],
  // Betriebsausgaben (E 2 notes 25 to 53)
  ['9100', 'expense', 'Waren, Rohstoffe, Hilfsstoffe', 'Goods, raw materials, supplies', true, '25'],
  ['9110', 'expense', 'Fremdpersonal und Fremdleistungen', 'External staff and services', true, '26'],
  ['9120', 'expense', 'Personalaufwand (eigenes Personal)', 'Staff costs (own staff)', true, '27'],
  ['9130', 'expense', 'Abschreibungen auf das Anlagevermögen (AfA, geringwertige Wirtschaftsgüter)', 'Depreciation of fixed assets (including low-value assets)', true, '28'],
  ['9134', 'expense', 'Degressive Absetzung für Abnutzung', 'Declining-balance depreciation', false, '29'],
  ['9135', 'expense', 'Beschleunigte Gebäudeabschreibung', 'Accelerated depreciation of buildings', false, '30'],
  ['9150', 'expense', 'Instandhaltungen (Erhaltungsaufwand) für Gebäude', 'Maintenance of buildings', true, '33'],
  ['9160', 'expense', 'Reise- und Fahrtspesen inklusive Kilometergeld und Diäten', 'Travel costs including mileage allowance and per diems', true, '34'],
  ['9165', 'expense', 'Pauschale von 50 % der Kosten einer Wochen-, Monats- oder Jahreskarte', 'Flat amount of 50 % of a weekly, monthly or annual public-transport ticket', false, '35'],
  ['9170', 'expense', 'Kfz-Kosten (ohne AfA, Leasing und Kilometergeld)', 'Vehicle costs (without depreciation, leasing and mileage allowance)', true, '36'],
  ['9180', 'expense', 'Miet- und Pachtaufwand, Leasing', 'Rent, lease and leasing', true, '37'],
  ['9190', 'expense', 'Provisionen an Dritte, Lizenzgebühren', 'Commissions to third parties, licence fees', true, '38'],
  ['9200', 'expense', 'Werbe- und Repräsentationsaufwendungen, Spenden, Trinkgelder', 'Advertising and representation costs, donations, tips', true, '39'],
  ['9210', 'expense', 'Buchwert abgegangener Anlagen', 'Book value of disposed assets', true, '40'],
  ['9275', 'expense', 'Arbeitszimmer', 'Work room at home', false, '41'],
  ['9215', 'expense', 'Kleines Arbeitsplatzpauschale', 'Small flat amount for a workplace at home', false, '42'],
  ['9216', 'expense', 'Ausgaben für ergonomisch geeignetes Mobiliar', 'Costs of ergonomic furniture', false, '43'],
  ['9217', 'expense', 'Großes Arbeitsplatzpauschale', 'Large flat amount for a workplace at home', false, '44'],
  ['9220', 'expense', 'Zinsen und ähnliche Aufwendungen', 'Interest and similar expenses', true, '45'],
  ['9258', 'expense', 'Gewinnanteile echter stiller Gesellschafter', 'Profit shares of silent partners', false, '46'],
  ['9225', 'expense', 'Eigene Pflichtversicherung, Beiträge zu Versorgungs- und Unterstützungseinrichtungen, Selbständigenvorsorge', 'Own compulsory insurance, contributions to provident institutions, self-employed provision', true, '47'],
  ['9243', 'expense', 'Betriebliche Spenden (Kennzahl 9243)', 'Business donations (line 9243)', false, '48'],
  ['9244', 'expense', 'Betriebliche Spenden (Kennzahl 9244)', 'Business donations (line 9244)', false, '48'],
  ['9245', 'expense', 'Betriebliche Spenden (Kennzahl 9245)', 'Business donations (line 9245)', false, '48'],
  ['9246', 'expense', 'Betriebliche Spenden (Kennzahl 9246)', 'Business donations (line 9246)', false, '48'],
  ['9206', 'expense', 'Betriebliche Spenden (Kennzahl 9206)', 'Business donations (line 9206)', false, '48'],
  ['9207', 'expense', 'Betriebliche Spenden (Kennzahl 9207)', 'Business donations (line 9207)', false, '48'],
  ['9208', 'expense', 'Betriebliche Spenden (Kennzahl 9208)', 'Business donations (line 9208)', false, '48'],
  ['9209', 'expense', 'Betriebliche Spenden (Kennzahl 9209)', 'Business donations (line 9209)', false, '48'],
  ['9261', 'expense', 'Zuwendungen an eine gemeinnützige Stiftung', 'Endowments to a non-profit foundation', false, '49'],
  ['9279', 'expense', 'Im Vorjahr noch nicht berücksichtigte Zuwendungen an eine gemeinnützige Stiftung', 'Endowments to a non-profit foundation not yet taken into account in the previous year', false, '50'],
  ['9262', 'expense', 'Zuwendungen an die Innovationsstiftung für Bildung', 'Endowments to the Innovationsstiftung für Bildung', false, '51'],
  ['9339', 'expense', 'Im Vorjahr noch nicht berücksichtigte Zuwendungen an die Innovationsstiftung für Bildung', 'Endowments to the Innovationsstiftung für Bildung not yet taken into account in the previous year', false, '52'],
  ['9230', 'expense', 'Übrige Betriebsausgaben (Saldo)', 'Other operating expenses (balance)', true, '53'],
  ['9233', 'expense', 'Verausgabte Umsatzsteuer (Bruttosystem, Nettodarstellung)', 'VAT paid on purchases (gross method, net presentation)', true, '24'],
  // Korrekturen und Ergänzungen (point 5, E 2 notes 56 to 81); profit-increasing without a sign, profit-reducing with a minus sign
  ['9276', 'correction', 'Investitionsfreibetrag (10 %)', 'Investment allowance (10 %)', false, '57'],
  ['9277', 'correction', 'Investitionsfreibetrag (15 %)', 'Investment allowance (15 %)', false, '58'],
  ['9344', 'correction', 'Befristet erhöhter Investitionsfreibetrag (20 %)', 'Temporarily increased investment allowance (20 %)', false, '59'],
  ['9345', 'correction', 'Befristet erhöhter Investitionsfreibetrag, ökologisch (22 %)', 'Temporarily increased investment allowance, ecological (22 %)', false, '60'],
  ['9337', 'correction', 'Nachzuversteuernder Investitionsfreibetrag', 'Investment allowance to be taxed afterwards', false, '61'],
  ['9338', 'correction', 'Öko-Zuschlag', 'Ecological surcharge', false, '62'],
  ['9240', 'correction', 'Korrekturen zu Abschreibungen auf das Anlagevermögen (Kennzahl 9130)', 'Corrections to depreciation of fixed assets (line 9130)', false, '63'],
  ['9269', 'correction', 'Korrekturen zur beschleunigten Gebäudeabschreibung (Kennzahl 9135)', 'Corrections to accelerated depreciation of buildings (line 9135)', false, '63'],
  ['9268', 'correction', 'Korrekturen zur degressiven Absetzung für Abnutzung (Kennzahl 9134)', 'Corrections to declining-balance depreciation (line 9134)', false, '63'],
  ['9273', 'correction', 'Wertberichtigungsfünftelbetrag (Forderungsaltbestand)', 'Fifth of the old bad-debt allowance', false, '64'],
  ['9274', 'correction', 'Rückstellungsfünftelbetrag (Altbeträge)', 'Fifth of the old provisions', false, '65'],
  ['9260', 'correction', 'Korrekturen zu Kfz-Kosten', 'Corrections to vehicle costs', false, '66'],
  ['9270', 'correction', 'Korrekturen zu Miet- und Pachtaufwand, Leasing (Kennzahl 9180)', 'Corrections to rent, lease and leasing (line 9180)', false, '67'],
  ['9280', 'correction', 'Korrekturen zu Werbe- und Repräsentationsaufwendungen, Spenden, Trinkgeldern (Kennzahl 9200)', 'Corrections to advertising and representation costs, donations, tips (line 9200)', true, '68'],
  ['9317', 'correction', 'Korrekturen zu betrieblichen Spenden (Kennzahlen 9243 bis 9209)', 'Corrections to business donations (lines 9243 to 9209)', false, '48'],
  ['9322', 'correction', 'Korrekturen zu Zuwendungen an eine gemeinnützige Stiftung', 'Corrections to endowments to a non-profit foundation', false, '49'],
  ['9325', 'correction', 'Korrekturen zu Zuwendungen an die Innovationsstiftung für Bildung', 'Corrections to endowments to the Innovationsstiftung für Bildung', false, '51'],
  ['9257', 'correction', 'Korrekturen betreffend Entgelt für Arbeits- und Werkleistungen (§ 20 Abs 1 Z 7 und 8 EStG)', 'Corrections to pay for work and services (§ 20 (1) no. 7 and 8 EStG)', false, '69'],
  ['9283', 'correction', 'Ausscheiden von Einkünften aus betrieblicher Kapitalüberlassung mit besonderem Steuersatz', 'Income from business capital lending taxed at a special rate', false, '70'],
  ['9305', 'correction', 'Korrekturen zu Substanzgewinnen und -verlusten (betriebliches Kapitalvermögen)', 'Corrections to capital gains and losses (business capital assets)', false, '72'],
  ['9289', 'correction', 'Ausgleich und Ausscheiden realisierter Wertsteigerungen und Derivate', 'Netting and removal of realised gains and derivatives', false, '73'],
  ['9285', 'correction', 'Korrekturen zu Substanzgewinnen und -verlusten (Betriebsgrundstücke)', 'Corrections to capital gains and losses (business land)', false, '75'],
  ['9316', 'correction', 'Ausgleich und Ausscheiden von Substanzgewinnen und -verlusten (Betriebsgrundstücke)', 'Netting and removal of gains and losses on business land', false, '76'],
  ['9326', 'correction', 'Einkünfte bei Ausübung der Regelbesteuerungsoption', 'Income when the option for regular taxation is used', false, '77'],
  ['9010', 'correction', 'Wechsel der Gewinnermittlung (Übergangsgewinn, Übergangsverlust)', 'Change of profit calculation (transition profit or loss)', false, '78'],
  ['9242', 'correction', 'Siebentelbeträge aus einem Übergangsverlust', 'Seventh parts of a transition loss', false, '79'],
  ['9247', 'correction', 'Zu- oder Abschlag gemäß § 4 Abs 2 EStG', 'Addition or deduction under § 4 (2) EStG', false, '80'],
  ['9290', 'correction', 'Sonstige Änderungen (Saldo)', 'Other changes (balance)', false, '81'],
  // Gewinnfreibetrag (E 2 notes 82 to 87)
  ['9221', 'allowance', 'Grundfreibetrag', 'Basic allowance', false, '83'],
  ['9227', 'allowance', 'Investitionsbedingter Gewinnfreibetrag für körperliche Wirtschaftsgüter', 'Investment-related profit allowance for physical assets', false, '85'],
  ['9229', 'allowance', 'Investitionsbedingter Gewinnfreibetrag für Wertpapiere', 'Investment-related profit allowance for securities', false, '86'],
  ['9234', 'allowance', 'Nachzuversteuernder Gewinnfreibetrag', 'Profit allowance to be taxed afterwards', false, '87'],
];

const LINES: readonly AnnualProfitLine[] = SPECS.map(([lineKey, section, de, en, kept, note]) => ({
  lineKey,
  section,
  labels: { 'de-AT': de, en },
  kept,
  source: e2Note(note, lineKey),
}));

const grossSource: SourceRef = source('E 2 (Ausfüllhilfe E 1/E 1a 2025, Version 14.11.2025), Anm. 24', E2_URL);
const correctionSource: SourceRef = source('E 2 (Ausfüllhilfe E 1/E 1a 2025, Version 14.11.2025), Anm. 39 und 68; § 20 Abs 1 Z 3 EStG', E2_URL);
const allowanceSource: SourceRef = source('E 2 (Ausfüllhilfe E 1/E 1a 2025, Version 14.11.2025), Anm. 83; § 10 Abs 1 Z 3 EStG', E2_URL);

/** Years whose form MARIE describes: 2025 is the published form, 2026 and 2027 carry its lines (`assumed`). */
const YEARS = [2025, 2026, 2027] as const;

/**
 * The form of a calendar year, or undefined for another year. The status and sources of the year come from the version records of the
 * module (`formVersions` in index.ts), which are passed in so that there is one place to change them.
 */
export function annualProfitForm(year: number, versionRecord: (version: string) => { readonly status: 'published' | 'assumed'; readonly assumedFrom?: string; readonly source: SourceRef } | undefined): AnnualProfitForm | undefined {
  if (!(YEARS as readonly number[]).includes(year)) return undefined;
  const version = year === 2026 ? FORM_YEAR : String(year);
  const record = versionRecord(version);
  if (record === undefined) return undefined;
  return {
    formKey: E1A,
    version,
    status: record.status,
    ...(record.assumedFrom !== undefined && { assumedFrom: record.assumedFrom }),
    source: record.source,
    filingPortal: 'FinanzOnline',
    lines: LINES,
    residualLines: { income: '9090', expense: '9230' },
    residualCategories: { income: 'AT:ea.revenue_other', expense: 'AT:ea.other_expenses' },
    // The lines 9040 and 9050 are mandatory fields (E 2 notes 18 and 19).
    mandatoryLines: ['9040', '9050'],
    nonDeductibleCorrections: [{ lineKey: '9200', correctionLineKey: '9280', source: correctionSource }],
    vatNetPresentation: { received: '9093', paid: '9233', taxOfficePayment: '9230', taxOfficeCredit: '9090', source: grossSource },
    // 15 % of the profit, at most 4 950 Euro per person and year (E 2 note 83); the same for 2025 to 2027 [uncertain for 2026 and 2027: assumed].
    allowance: { lineKey: '9221', rateBp: 1500, capAmount: 495_000, source: allowanceSource },
  };
}
