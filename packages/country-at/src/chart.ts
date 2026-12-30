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
  PurchaseProposal,
  ReportLineRef,
  SourceRef,
  SystemRole,
} from '@marie/country-api';
import { ESTG_URL, USTG_URL, e2Note, source } from './sources.js';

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
  /**
   * Plain-language examples of what belongs to the category, shown when a person chooses (German). They are illustrations,
   * not a legal statement, and were not reviewed by a tax advisor.
   */
  readonly examples?: string;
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

// The `examples` texts are plain illustrations for people who choose a category, not a statement of tax law, and were not
// reviewed by a tax advisor.
const categories: readonly CategorySpec[] = [
  // Income
  { key: 'revenue_services', kind: 'income', de: 'Erlöse aus Leistungen', examples: 'Ihre Rechnungen an Kundinnen und Kunden', line: '9040', note: '18', tax: TAX_STANDARD },
  { key: 'revenue_services_109a', kind: 'income', de: 'Erlöse mit Mitteilung nach § 109a EStG', examples: 'Honorare, die Ihr Auftraggeber dem Finanzamt meldet', line: '9050', note: '19', tax: TAX_STANDARD },
  // Sale of a fixed asset (ADR-0028, slice 3): income of the E 1a line 9060. [uncertain] the note number: E 2 note 23.3 names 9060 beside 9040 and 9050.
  { key: 'asset_sale_proceeds', kind: 'income', de: 'Erlöse aus Anlagenverkauf', line: '9060', note: '20 to 23', tax: TAX_STANDARD },
  { key: 'revenue_other', kind: 'income', de: 'Sonstige Betriebseinnahmen', examples: 'Einnahmen, die zu keiner anderen Kategorie passen', line: '9090', note: '23', tax: TAX_STANDARD },

  // Expenses with a line of their own
  { key: 'goods_materials', kind: 'expense', de: 'Waren, Roh- und Hilfsstoffe', examples: 'z. B. Handelsware, Material, Verpackung', line: '9100', note: '25', tax: TAX_STANDARD },
  { key: 'external_services', kind: 'expense', de: 'Fremdleistungen und Fremdpersonal (Subunternehmer)', examples: 'Leistungen anderer Unternehmen für Ihre Aufträge, z. B. Subunternehmer', line: '9110', note: '26', tax: TAX_STANDARD },
  { key: 'wages', kind: 'expense', de: 'Löhne, Gehälter und Lohnnebenkosten', examples: 'Löhne und Gehälter Ihrer Angestellten, Lohnabgaben', line: '9120', note: '27', tax: TAX_NONE },
  { key: 'depreciation', kind: 'expense', de: 'Abschreibungen (AfA)', line: '9130', note: '28' },
  { key: 'low_value_assets', kind: 'expense', de: 'Geringwertige Wirtschaftsgüter (sofort abgesetzt)', examples: 'kleinere Anschaffungen, z. B. Monitor, Drucker, Bürostuhl', line: '9130', note: '28', tax: TAX_STANDARD },
  // Book value of a disposed asset (ADR-0028, slice 3): E 1a line 9210, E 2 note 40 ("Buchwert abgegangener Anlagen"). No tax code: the sale is taxed on its proceeds.
  { key: 'asset_book_value_disposed', kind: 'expense', de: 'Buchwert ausgeschiedener Anlagen', line: '9210', note: '40' },
  { key: 'building_maintenance', kind: 'expense', de: 'Instandhaltung von Betriebsräumen (Gebäude)', examples: 'z. B. Ausmalen, Reparaturen an Büro oder Werkstatt', line: '9150', note: '33', tax: TAX_STANDARD },
  { key: 'travel', kind: 'expense', de: 'Reisekosten, Fahrtspesen und Kilometergeld', examples: 'z. B. Bahn, Flug, Taxi, Hotel, Taggeld, Kilometergeld', line: '9160', note: '34', tax: TAX_STANDARD },
  // Cars and motorcycles with CO2 emissions: no input-tax deduction (§ 12 Abs 2 Z 2 lit a und lit b UStG).
  { key: 'vehicle_costs', kind: 'expense', de: 'Kfz-Kosten (tatsächliche Kosten, mit CO2-Ausstoß)', examples: 'z. B. Treibstoff, Service, Reparatur, Versicherung, Vignette, Parken, Maut', line: '9170', note: '36', tax: TAX_NON_DEDUCTIBLE },
  // Cars and motorcycles with a CO2 value of 0 g/km: § 12 Abs 2 Z 2a UStG makes the input tax deductible
  // "nach den allgemeinen Vorschriften des § 12" (RIS, Q-31 in docs/spikes/0030). The cost limits by the vehicle's
  // acquisition cost (UStR Rz 1985: 40 000 / 80 000 Euro, gross) are in `vehicles.ts`; they act on the import proposals
  // only, nothing is booked from them (a vehicle above 80 000 Euro goes to `vehicle_costs`). Not reviewed by a tax advisor.
  { key: 'vehicle_costs_zero_emission', kind: 'expense', de: 'Kfz-Kosten Elektrofahrzeug (0 g CO2/km)', examples: 'z. B. Ladestrom, Service, Reparatur, Versicherung, Vignette, Parken, Maut', line: '9170', note: '36', tax: TAX_STANDARD },
  { key: 'rent_leasing', kind: 'expense', de: 'Miete, Pacht und Leasing', examples: 'z. B. Büromiete, Coworking, Leasingraten für Geräte', line: '9180', note: '37', tax: TAX_STANDARD },
  { key: 'commissions', kind: 'expense', de: 'Provisionen an Dritte', examples: 'z. B. Vermittlungsprovisionen, Verkaufsprovisionen von Plattformen', line: '9190', note: '38', tax: TAX_STANDARD },
  { key: 'license_fees', kind: 'expense', de: 'Lizenzgebühren', examples: 'z. B. Nutzungsrechte an Bildern, Schriften, Musik, Marken', line: '9190', note: '38', tax: TAX_STANDARD },
  { key: 'advertising', kind: 'expense', de: 'Werbung und Marketing', examples: 'z. B. Anzeigen, Online-Werbung, Flyer, Visitenkarten, Website', line: '9200', note: '39', tax: TAX_STANDARD },
  {
    key: 'hospitality',
    kind: 'expense',
    de: 'Bewirtung von Geschäftspartnern',
    examples: 'Geschäftsessen mit Kunden oder Geschäftspartnern',
    line: '9200',
    note: '39',
    deductibleBasisPoints: 5000,
    deductibilitySource: HOSPITALITY_SOURCE,
  },
  { key: 'interest', kind: 'expense', de: 'Zinsen und ähnliche Aufwendungen', examples: 'z. B. Kreditzinsen, Überziehungszinsen', line: '9220', note: '45', tax: TAX_NONE },
  { key: 'own_social_insurance', kind: 'expense', de: 'Eigene Sozialversicherung (SVS-Beiträge)', examples: 'Ihre eigenen Beiträge zur Pensions-, Kranken- und Unfallversicherung', line: '9225', note: '47', tax: TAX_NONE },

  // Everything else is the balance line 9230 (E 2 note 17.5 and 53)
  { key: 'office_supplies', kind: 'expense', de: 'Büromaterial', examples: 'z. B. Papier, Stifte, Druckerpatronen, Ordner', line: '9230', note: '53', tax: TAX_STANDARD },
  { key: 'software_subscriptions', kind: 'expense', de: 'Software und Online-Dienste', examples: 'z. B. Programme, Cloud-Speicher, Hosting, Domains', line: '9230', note: '53', tax: TAX_STANDARD },
  { key: 'telecom', kind: 'expense', de: 'Telefon und Internet', examples: 'z. B. Handyvertrag, Festnetz, Internetanschluss', line: '9230', note: '53', tax: TAX_STANDARD },
  { key: 'insurance', kind: 'expense', de: 'Betriebsversicherungen', examples: 'z. B. Betriebshaftpflicht, Rechtsschutz, Geräteversicherung', line: '9230', note: '53', tax: TAX_NONE },
  { key: 'professional_services', kind: 'expense', de: 'Steuer-, Rechts- und Beratungskosten', examples: 'z. B. Steuerberatung, Rechtsanwalt, Notar, Unternehmensberatung', line: '9230', note: '53', tax: TAX_STANDARD },
  { key: 'training', kind: 'expense', de: 'Aus- und Fortbildung', examples: 'z. B. Kurse, Seminare, Konferenzen, Prüfungsgebühren', line: '9230', note: '53', tax: TAX_STANDARD },
  { key: 'books_media', kind: 'expense', de: 'Fachliteratur und Zeitschriften', examples: 'z. B. Fachbücher, Fachzeitschriften, E-Books', line: '9230', note: '53' },
  { key: 'memberships', kind: 'expense', de: 'Mitgliedsbeiträge und Kammerumlagen', examples: 'z. B. Wirtschaftskammer, Berufsverbände', line: '9230', note: '53', tax: TAX_NONE },
  { key: 'postage', kind: 'expense', de: 'Porto und Versand', examples: 'z. B. Briefmarken, Pakete, Kurier', line: '9230', note: '53', tax: TAX_STANDARD },
  { key: 'repairs', kind: 'expense', de: 'Reparaturen und Wartung von Geräten', examples: 'z. B. Reparatur von Computer, Maschinen, Werkzeug; Wartungsverträge', line: '9230', note: '53', tax: TAX_STANDARD },
  { key: 'utilities', kind: 'expense', de: 'Betriebskosten, Energie und Reinigung', examples: 'z. B. Strom, Heizung, Wasser, Reinigung der Betriebsräume', line: '9230', note: '53', tax: TAX_STANDARD },
  // Share of the costs of a work room at home (E 1a line 9275, E 2 note 41; § 20 Abs 1 Z 2 lit d EStG). MARIE does not check the conditions: the
  // room must be the centre of the activity and used (almost) only for it (LStR Rz 324), and the input tax follows the same condition (UStR Rz 1923).
  // The person books the share of the rent, power and heating that belongs to the room, on a receipt line or with a private share.
  { key: 'home_office', kind: 'expense', de: 'Arbeitszimmer (anteilige Kosten)', examples: 'z. B. anteilige Miete, Strom, Heizung für ein Arbeitszimmer, das die Voraussetzungen erfüllt', line: '9275', note: '41', tax: TAX_STANDARD },
  { key: 'bank_fees', kind: 'expense', de: 'Bankspesen und Kontoführung', examples: 'z. B. Kontoführung, Kartengebühren, Gebühren von Zahlungsdiensten', line: '9230', note: '53', tax: TAX_NONE },
  // Late-payment surcharges and deferral interest on the VAT: a business expense (EStR 2000 Rz 755), read through a secondary source, not checked in Findok.
  // [uncertain] the line: the E 1a has no line of its own for it, so the balance line 9230 (E 2 note 53) is assumed.
  { key: 'tax_office_charges', kind: 'expense', de: 'Säumniszuschläge und Stundungszinsen zur Umsatzsteuer', examples: 'z. B. Säumniszuschlag zur Umsatzsteuer, Stundungszinsen zur Umsatzsteuer; nicht: Einkommensteuer und deren Nebengebühren (privat)', line: '9230', note: '53', tax: TAX_NONE },
  { key: 'other_expenses', kind: 'expense', de: 'Sonstige Betriebsausgaben', examples: 'Ausgaben, die zu keiner anderen Kategorie passen', line: '9230', note: '53', tax: TAX_STANDARD },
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
  // Tax owed as the recipient that cannot be deducted, from its tax point until the purchase is paid (ADR-0070): no expense yet, hidden.
  { role: 'owed_tax', kind: 'asset', de: 'Geschuldete Umsatzsteuer unbezahlter Einkäufe' },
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
      ...(spec.examples !== undefined && { examples: { 'de-AT': spec.examples } }),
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

/**
 * A parking ticket that shows no tax, such as that of a municipal short-stay zone: a cost of the car, and nothing to deduct, because only
 * a tax shown on the invoice is input tax (§ 12 Abs 1 Z 1 lit a UStG). That holds whatever the reason is why no tax is shown. Both
 * vehicle categories feed the same E 1a line; the general one is proposed. Not reviewed by a tax advisor.
 */
export const PARKING_WITHOUT_TAX: PurchaseProposal = {
  categoryKey: 'AT:ea.vehicle_costs',
  taxCodeKey: TAX_NONE,
  source: source('§ 12 Abs 1 Z 1 lit a UStG', USTG_URL('12')),
};

/**
 * An invoice of a supplier outside the EU that shows no tax, taken as a service: it is supplied where the recipient runs the business
 * (§ 3a Abs 6 UStG), and the recipient, also a small business, owes the tax (§ 19 Abs 1 zweiter Satz UStG; UStR Rz 2601), at 20 % unless a
 * reduced rate applies. Not for goods (an import) and the exceptions of § 3a Abs 8 to 16. Read at RIS and in the UStR idF 10.12.2025 on
 * 2026-12-20; not reviewed by a tax advisor.
 */
export const SERVICE_FROM_THIRD_COUNTRY = {
  taxCodeKey: 'AT:vat.reverse_charge.foreign_service',
  source: source('§ 3a Abs 6 UStG; § 19 Abs 1 zweiter Satz UStG', `${USTG_URL('3a')} ; ${USTG_URL('19')}`),
} as const;

export function systemAccounts(schemeKey: string): Readonly<Partial<Record<SystemRole, string>>> {
  assertScheme(schemeKey);
  return Object.fromEntries(rolesFor(schemeKey).map((spec) => [spec.role, systemKey(spec.role)]));
}
