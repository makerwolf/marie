/**
 * Chart template for Austrian cash-basis accounting (Einnahmen-Ausgaben-Rechnung).
 *
 * The categories are derived from the lines of form E 1a (BMF guide E 2, 2025)
 * and from common kinds of expense of a service-providing sole proprietor; they
 * do not follow any account-numbering scheme. Every income and expense
 * category feeds exactly one E 1a line. Where the form takes a correction for
 * partly deductible expenses (line 9280 for line 9200), the correction is
 * derived from `deductibleBasisPoints` by the form engine, not stored as a line.
 *
 * Nothing here has been reviewed by a tax advisor.
 */
import type {
  ChartAccountKind,
  ChartTemplateAccount,
  ReportLineRef,
  SourceRef,
  SystemRole,
} from '@marie/country-api';
import { ESTG_URL, e2Note, source } from './sources.js';

export const E1A = 'AT:E1a';
/** Form version of the U 30 lines and of the E 1a lines of business year 2026. */
export const FORM_YEAR = '2026';

/** E 1a version of the year of a date; the module knows 2025 and 2026 and both use the same line keys. */
export const e1aVersionOn = (on: string): string => on.slice(0, 4);

const TAX_STANDARD = 'AT:vat.standard';
const TAX_NON_DEDUCTIBLE = 'AT:vat.input.non_deductible';
const TAX_NONE = 'AT:vat.input.none';
const TAX_SMALL_BUSINESS = 'AT:vat.exempt.small_business';

const line = (lineKey: string, formVersion: string): readonly ReportLineRef[] => [{ formKey: E1A, formVersion, lineKey }];

interface CategorySpec {
  readonly key: string;
  readonly kind: 'income' | 'expense';
  readonly de: string;
  readonly line: string;
  /** Note number in the E 2 guide that defines the line. */
  readonly note: string;
  /** For small-business profiles the tax code is dropped; this is the code for the standard profile. */
  readonly tax?: string;
  readonly deductibleBasisPoints?: number;
  readonly deductibilitySource?: SourceRef;
}

/** § 20 Abs 1 Z 3 EStG: hospitality is not deductible, half of it if advertising is proven and the business reason clearly predominates. */
const HOSPITALITY_SOURCE = source('§ 20 Abs 1 Z 3 EStG', ESTG_URL('20'));

const categories: readonly CategorySpec[] = [
  // Income
  { key: 'revenue_services', kind: 'income', de: 'Erlöse aus Leistungen', line: '9040', note: '18', tax: TAX_STANDARD },
  { key: 'revenue_services_109a', kind: 'income', de: 'Erlöse mit Mitteilung nach § 109a EStG', line: '9050', note: '19', tax: TAX_STANDARD },
  // Sale of a fixed asset (ADR-0028, slice 3): income of the E 1a line 9060. [uncertain] the note number: E 2 note 23.3 names 9060 beside 9040 and 9050.
  { key: 'asset_sale_proceeds', kind: 'income', de: 'Erlöse aus Anlagenverkauf', line: '9060', note: '20 to 23', tax: TAX_STANDARD },
  { key: 'revenue_other', kind: 'income', de: 'Sonstige Betriebseinnahmen', line: '9090', note: '23', tax: TAX_STANDARD },

  // Expenses with a line of their own
  { key: 'goods_materials', kind: 'expense', de: 'Waren, Roh- und Hilfsstoffe', line: '9100', note: '25', tax: TAX_STANDARD },
  { key: 'external_services', kind: 'expense', de: 'Fremdleistungen und Fremdpersonal (Subunternehmer)', line: '9110', note: '26', tax: TAX_STANDARD },
  { key: 'wages', kind: 'expense', de: 'Löhne, Gehälter und Lohnnebenkosten', line: '9120', note: '27', tax: TAX_NONE },
  { key: 'depreciation', kind: 'expense', de: 'Abschreibungen (AfA)', line: '9130', note: '28' },
  { key: 'low_value_assets', kind: 'expense', de: 'Geringwertige Wirtschaftsgüter (sofort abgesetzt)', line: '9130', note: '28', tax: TAX_STANDARD },
  // Book value of a disposed asset (ADR-0028, slice 3): E 1a line 9210, E 2 note 40 ("Buchwert abgegangener Anlagen"). No tax code: the sale is taxed on its proceeds.
  { key: 'asset_book_value_disposed', kind: 'expense', de: 'Buchwert ausgeschiedener Anlagen', line: '9210', note: '40' },
  { key: 'building_maintenance', kind: 'expense', de: 'Instandhaltung von Betriebsräumen (Gebäude)', line: '9150', note: '33', tax: TAX_STANDARD },
  { key: 'travel', kind: 'expense', de: 'Reisekosten, Fahrtspesen und Kilometergeld', line: '9160', note: '34', tax: TAX_STANDARD },
  // Cars and motorcycles with CO2 emissions: no input-tax deduction (§ 12 Abs 2 Z 2 lit a und lit b UStG).
  { key: 'vehicle_costs', kind: 'expense', de: 'Kfz-Kosten (tatsächliche Kosten, mit CO2-Ausstoß)', line: '9170', note: '36', tax: TAX_NON_DEDUCTIBLE },
  // Cars and motorcycles with a CO2 value of 0 g/km: § 12 Abs 2 Z 2a UStG makes the input tax deductible
  // "nach den allgemeinen Vorschriften des § 12" (RIS, Q-31 in docs/spikes/0030). OPEN: further conditions
  // of Z 2a (cost limits) were not read; nothing here checks them. Not reviewed by a tax advisor.
  { key: 'vehicle_costs_zero_emission', kind: 'expense', de: 'Kfz-Kosten Elektrofahrzeug (0 g CO2/km)', line: '9170', note: '36', tax: TAX_STANDARD },
  { key: 'rent_leasing', kind: 'expense', de: 'Miete, Pacht und Leasing', line: '9180', note: '37', tax: TAX_STANDARD },
  { key: 'commissions', kind: 'expense', de: 'Provisionen an Dritte', line: '9190', note: '38', tax: TAX_STANDARD },
  { key: 'license_fees', kind: 'expense', de: 'Lizenzgebühren', line: '9190', note: '38', tax: TAX_STANDARD },
  { key: 'advertising', kind: 'expense', de: 'Werbung und Marketing', line: '9200', note: '39', tax: TAX_STANDARD },
  {
    key: 'hospitality',
    kind: 'expense',
    de: 'Bewirtung von Geschäftspartnern',
    line: '9200',
    note: '39',
    deductibleBasisPoints: 5000,
    deductibilitySource: HOSPITALITY_SOURCE,
  },
  { key: 'interest', kind: 'expense', de: 'Zinsen und ähnliche Aufwendungen', line: '9220', note: '45', tax: TAX_NONE },
  { key: 'own_social_insurance', kind: 'expense', de: 'Eigene Sozialversicherung (SVS-Beiträge)', line: '9225', note: '47', tax: TAX_NONE },

  // Everything else is the balance line 9230 (E 2 note 17.5 and 53)
  { key: 'office_supplies', kind: 'expense', de: 'Büromaterial', line: '9230', note: '53', tax: TAX_STANDARD },
  { key: 'software_subscriptions', kind: 'expense', de: 'Software und Online-Dienste', line: '9230', note: '53', tax: TAX_STANDARD },
  { key: 'telecom', kind: 'expense', de: 'Telefon und Internet', line: '9230', note: '53', tax: TAX_STANDARD },
  { key: 'insurance', kind: 'expense', de: 'Betriebsversicherungen', line: '9230', note: '53', tax: TAX_NONE },
  { key: 'professional_services', kind: 'expense', de: 'Steuer-, Rechts- und Beratungskosten', line: '9230', note: '53', tax: TAX_STANDARD },
  { key: 'training', kind: 'expense', de: 'Aus- und Fortbildung', line: '9230', note: '53', tax: TAX_STANDARD },
  { key: 'books_media', kind: 'expense', de: 'Fachliteratur und Zeitschriften', line: '9230', note: '53' },
  { key: 'memberships', kind: 'expense', de: 'Mitgliedsbeiträge und Kammerumlagen', line: '9230', note: '53', tax: TAX_NONE },
  { key: 'postage', kind: 'expense', de: 'Porto und Versand', line: '9230', note: '53', tax: TAX_STANDARD },
  { key: 'repairs', kind: 'expense', de: 'Reparaturen und Wartung von Geräten', line: '9230', note: '53', tax: TAX_STANDARD },
  { key: 'utilities', kind: 'expense', de: 'Betriebskosten, Energie und Reinigung', line: '9230', note: '53', tax: TAX_STANDARD },
  { key: 'bank_fees', kind: 'expense', de: 'Bankspesen und Kontoführung', line: '9230', note: '53', tax: TAX_NONE },
  { key: 'other_expenses', kind: 'expense', de: 'Sonstige Betriebsausgaben', line: '9230', note: '53', tax: TAX_STANDARD },
];

interface SystemSpec {
  readonly role: SystemRole;
  readonly kind: ChartAccountKind;
  readonly de: string;
}

const systemAccountSpecs: readonly SystemSpec[] = [
  { role: 'bank', kind: 'asset', de: 'Bank' },
  { role: 'cash', kind: 'asset', de: 'Kassa' },
  { role: 'vat_payable', kind: 'liability', de: 'Umsatzsteuer (Zahllast)' },
  { role: 'vat_input', kind: 'asset', de: 'Vorsteuer' },
  { role: 'private', kind: 'equity', de: 'Privatentnahmen und Privateinlagen' },
  { role: 'suspense', kind: 'asset', de: 'Zu klärende Buchungen' },
  // Counter account of the opening entries (ADR-0027): equity, no E 1a line, no tax code, hidden.
  { role: 'opening_balance', kind: 'equity', de: 'Eröffnungssalden' },
  // Cost of capitalised purchases (ADR-0028): asset kind, no E 1a line, no tax code, hidden. Depreciation moves it to `depreciation`.
  { role: 'fixed_assets', kind: 'asset', de: 'Anlagevermögen' },
];

const systemKey = (role: SystemRole): string => `AT:sys.${role}`;

/** A small business pays no input tax it could deduct; it can still owe reverse-charge tax, so it keeps `vat_payable`. */
function rolesFor(schemeKey: string): readonly SystemSpec[] {
  return schemeKey === 'AT:small_business' ? systemAccountSpecs.filter((s) => s.role !== 'vat_input') : systemAccountSpecs;
}

function assertScheme(schemeKey: string): void {
  if (schemeKey !== 'AT:standard' && schemeKey !== 'AT:small_business') {
    throw new RangeError(`Unknown VAT scheme: ${schemeKey}`);
  }
}

export function chartTemplate(schemeKey: string, on: string): readonly ChartTemplateAccount[] {
  assertScheme(schemeKey);
  const formVersion = e1aVersionOn(on);
  const smallBusiness = schemeKey === 'AT:small_business';
  const visible: ChartTemplateAccount[] = categories.map((spec) => {
    const defaultTaxCode = smallBusiness ? (spec.kind === 'income' ? TAX_SMALL_BUSINESS : undefined) : spec.tax;
    return {
      key: `AT:ea.${spec.key}`,
      kind: spec.kind,
      labels: { 'de-AT': spec.de },
      ...(defaultTaxCode !== undefined && { defaultTaxCode }),
      ...(spec.deductibleBasisPoints !== undefined && {
        deductibleBasisPoints: spec.deductibleBasisPoints,
        ...(spec.deductibilitySource !== undefined && { deductibilitySource: spec.deductibilitySource }),
      }),
      visibleInSimpleMode: true,
      reportLines: line(spec.line, formVersion),
      source: e2Note(spec.note, spec.line),
    };
  });
  const system: ChartTemplateAccount[] = rolesFor(schemeKey).map((spec) => ({
    key: systemKey(spec.role),
    kind: spec.kind,
    labels: { 'de-AT': spec.de },
    systemRole: spec.role,
    visibleInSimpleMode: false,
  }));
  return [...system, ...visible];
}

export function systemAccounts(schemeKey: string): Readonly<Partial<Record<SystemRole, string>>> {
  assertScheme(schemeKey);
  return Object.fromEntries(rolesFor(schemeKey).map((spec) => [spec.role, systemKey(spec.role)]));
}
