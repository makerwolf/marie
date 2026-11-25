/**
 * The layout families. Each builder returns a render spec from a seeded RNG;
 * the truth is derived from the spec (truth.ts), so print and truth cannot drift.
 */
import { addDays, lastDayOfMonth } from './format.js';
import { makeCustomer, makeIbanFor, makeSupplier, type Region } from './identity.js';
import type { Rng } from './prng.js';
import type { DateStyle, InvoiceLine, InvoiceSpec, Language, TillLine, TillSpec } from './spec.js';

export type FamilyId = 'plain' | 'two_rates' | 'subscription' | 'till' | 'long' | 'credit_note' | 'de_invoice';

export interface PlannedDocument {
  readonly id: string;
  readonly family: FamilyId;
  readonly tags: readonly string[];
  readonly spec: InvoiceSpec | TillSpec;
}

const GOODS_DE = [
  'Druckerpapier A4, 500 Blatt',
  'Toner schwarz',
  'Ordner breit',
  'Wartungsvertrag, Quartal',
  'Beratung, pro Stunde',
  'Montage vor Ort',
  'Anfahrtspauschale',
  'Verpackungsmaterial',
  'Schulung, Halbtag',
  'Etikettenrolle',
  'Notizblock kariert',
  'Kabelbinder 100 Stk',
];
const GOODS_EN = ['Team plan, per seat', 'Extra storage, 100 GB', 'Premium support', 'API calls, 1M block'];
const TILL_FOOD = ['Brot', 'Milch 1 L', 'Semmel', 'Mineralwasser', 'Apfel lose', 'Joghurt natur', 'Kaffee gemahlen'];
const TILL_OTHER = ['Notizblock', 'Kugelschreiber', 'Batterien AA', 'Klebeband', 'Tragetasche'];

const ACCENTS = ['#1f3a5f', '#2d5a3d', '#5a2d3d', '#333333', '#4a3f6b'];

function isoDate(rng: Rng, lastDayIndex: number): string {
  // day index 0 = 2026-01-01; kept early enough that due dates stay in 2026
  return addDays('2026-01-01', rng.int(0, lastDayIndex));
}

function look(rng: Rng): Pick<InvoiceSpec, 'headerAlign' | 'accent' | 'dateStyle' | 'labelVariant'> {
  return {
    headerAlign: rng.pick(['left', 'right'] as const),
    accent: rng.pick(ACCENTS),
    dateStyle: rng.pick(['dot', 'iso', 'slash'] as const satisfies readonly DateStyle[]),
    labelVariant: rng.pick([0, 1] as const),
  };
}

function money(rng: Rng): number {
  return rng.int(150, 18_000);
}

function goodsLines(rng: Rng, count: number, rates: readonly number[], pool: readonly string[]): InvoiceLine[] {
  return Array.from({ length: count }, (_, i) => ({
    description: count > 12 ? `${rng.pick(pool)} ${String(i + 1).padStart(2, '0')}` : rng.pick(pool),
    quantity: rng.int(1, 10),
    unitPrice: money(rng),
    // the first rate is guaranteed to appear on the first line, the others on the following ones
    rateBp: i < rates.length ? (rates[i] as number) : rng.pick(rates),
  }));
}

function referenceNumber(rng: Rng): string {
  return rng.digits(10);
}

function invoiceBase(rng: Rng, region: Region, language: Language): Omit<InvoiceSpec, 'lines' | 'kind' | 'notes' | 'showCustomerVatId' | 'number' | 'servicePeriod' | 'dueDate' | 'issueDate' | 'currency' | 'iban' | 'paymentReference'> {
  return { family: 'invoice', language, ...look(rng), supplier: makeSupplier(rng, region), customer: makeCustomer(rng, false) };
}

export function plainInvoice(rng: Rng, index: number): PlannedDocument {
  const issueDate = isoDate(rng, 320);
  const base = invoiceBase(rng, 'AT', 'de');
  const spec: InvoiceSpec = {
    ...base,
    kind: 'invoice',
    number: `RE-2026-${String(rng.int(1, 999)).padStart(4, '0')}`,
    issueDate,
    dueDate: addDays(issueDate, rng.pick([14, 30])),
    servicePeriod: rng.chance(0.5) ? { from: issueDate, to: issueDate } : null,
    currency: 'EUR',
    lines: goodsLines(rng, rng.int(1, 5), [rng.pick([2000, 2000, 1300])], GOODS_DE),
    iban: makeIbanFor('AT', rng),
    paymentReference: referenceNumber(rng),
    notes: [],
    showCustomerVatId: false,
  };
  return { id: `plain-${index}`, family: 'plain', tags: ['digital_pdf'], spec };
}

export function twoRatesInvoice(rng: Rng, index: number): PlannedDocument {
  const issueDate = isoDate(rng, 320);
  const spec: InvoiceSpec = {
    ...invoiceBase(rng, 'AT', 'de'),
    kind: 'invoice',
    number: `${rng.pick(['R', 'RE', 'FA'])}-${rng.int(1000, 9999)}`,
    issueDate,
    dueDate: addDays(issueDate, rng.pick([14, 21, 30])),
    servicePeriod: null,
    currency: 'EUR',
    lines: goodsLines(rng, rng.int(3, 7), [2000, 1000], GOODS_DE),
    iban: makeIbanFor('AT', rng),
    paymentReference: referenceNumber(rng),
    notes: [],
    showCustomerVatId: false,
  };
  return { id: `two-rates-${index}`, family: 'two_rates', tags: ['digital_pdf', 'two_rates'], spec };
}

/** EU (or US) software subscription in English: 0 % tax, reverse charge. `usd` makes a US vendor billing in dollars. */
export function subscriptionInvoice(rng: Rng, index: number, usd: boolean): PlannedDocument {
  const month = rng.int(1, 11);
  const from = `2026-${String(month).padStart(2, '0')}-01`;
  const supplier = makeSupplier(rng, usd ? 'US' : 'IE');
  const seats = rng.int(1, 12);
  const lines: InvoiceLine[] = [
    { description: `Team plan, ${seats} seat(s)`, quantity: seats, unitPrice: rng.pick([900, 1200, 1500, 2400]), rateBp: 0 },
    ...(rng.chance(0.6) ? [{ description: rng.pick(GOODS_EN.slice(1)), quantity: rng.int(1, 3), unitPrice: rng.pick([500, 1000, 2000]), rateBp: 0 }] : []),
  ];
  const spec: InvoiceSpec = {
    family: 'invoice',
    language: 'en',
    ...look(rng),
    supplier,
    customer: makeCustomer(rng, true),
    kind: 'invoice',
    number: `${rng.pick(['INV', 'SUB'])}-${rng.digits(6)}`,
    issueDate: from,
    dueDate: addDays(from, 14),
    servicePeriod: { from, to: lastDayOfMonth(2026, month) },
    currency: usd ? 'USD' : 'EUR',
    lines,
    iban: usd ? null : rng.chance(0.5) ? makeIbanFor('IE', rng) : null,
    paymentReference: null,
    notes: usd
      ? ['No VAT charged. Reverse charge: the recipient accounts for the tax.', 'Paid by card on the issue date.']
      : ['VAT 0 % - reverse charge. The recipient is liable for the VAT (Article 196 of Directive 2006/112/EC).'],
    showCustomerVatId: true,
  };
  const tags = ['digital_pdf', 'reverse_charge', 'foreign_supplier', ...(usd ? ['foreign_currency'] : [])];
  return { id: usd ? `subscription-usd-${index}` : `subscription-${index}`, family: 'subscription', tags, spec };
}

export function tillReceipt(rng: Rng, index: number, twoRates: boolean): PlannedDocument {
  const food = Array.from({ length: rng.int(2, 5) }, (): TillLine => ({ description: rng.pick(TILL_FOOD), quantity: rng.int(1, 3), unitPrice: rng.int(79, 899), rateBp: 1000 }));
  const other: TillLine[] = twoRates ? Array.from({ length: rng.int(1, 2) }, (): TillLine => ({ description: rng.pick(TILL_OTHER), quantity: 1, unitPrice: rng.int(149, 1999), rateBp: 2000 })) : [];
  const spec: TillSpec = {
    family: 'till',
    supplier: makeSupplier(rng, 'AT'),
    receiptNumber: rng.chance(0.75) ? rng.digits(6) : null,
    issueDate: isoDate(rng, 360),
    time: `${String(rng.int(7, 20)).padStart(2, '0')}:${String(rng.int(0, 59)).padStart(2, '0')}`,
    currency: 'EUR',
    lines: rng.shuffle([...food, ...other]),
    payment: rng.pick(['cash', 'card'] as const),
    dateStyle: rng.pick(['dot', 'slash'] as const),
  };
  return { id: `till-${index}`, family: 'till', tags: ['digital_pdf', 'till_receipt', ...(twoRates ? ['two_rates'] : [])], spec };
}

/** Many lines, so that the totals land on page 2. */
export function longInvoice(rng: Rng, index: number, twoRates: boolean): PlannedDocument {
  const issueDate = isoDate(rng, 320);
  const spec: InvoiceSpec = {
    ...invoiceBase(rng, 'AT', 'de'),
    kind: 'invoice',
    number: `RE-2026-${String(rng.int(1, 999)).padStart(4, '0')}`,
    issueDate,
    dueDate: addDays(issueDate, 30),
    servicePeriod: null,
    currency: 'EUR',
    lines: goodsLines(rng, rng.int(32, 38), twoRates ? [2000, 1000] : [2000], GOODS_DE),
    iban: makeIbanFor('AT', rng),
    paymentReference: referenceNumber(rng),
    notes: [],
    showCustomerVatId: false,
  };
  return { id: `long-${index}`, family: 'long', tags: ['digital_pdf', 'multi_page', ...(twoRates ? ['two_rates'] : [])], spec };
}

export function creditNote(rng: Rng, index: number, twoRates: boolean): PlannedDocument {
  const issueDate = isoDate(rng, 320);
  const positive = goodsLines(rng, rng.int(1, 4), twoRates ? [2000, 1000] : [2000], GOODS_DE);
  const spec: InvoiceSpec = {
    ...invoiceBase(rng, 'AT', 'de'),
    kind: 'credit_note',
    number: `GS-2026-${String(rng.int(1, 999)).padStart(4, '0')}`,
    issueDate,
    dueDate: null,
    servicePeriod: null,
    currency: 'EUR',
    lines: positive.map((l) => ({ ...l, unitPrice: -l.unitPrice })),
    iban: makeIbanFor('AT', rng),
    paymentReference: null,
    notes: ['Der Betrag wird mit Ihrer nächsten Rechnung verrechnet.'],
    showCustomerVatId: false,
  };
  return { id: `credit-note-${index}`, family: 'credit_note', tags: ['digital_pdf', 'credit_note', ...(twoRates ? ['two_rates'] : [])], spec };
}

export function germanInvoice(rng: Rng, index: number, twoRates: boolean): PlannedDocument {
  const issueDate = isoDate(rng, 320);
  const spec: InvoiceSpec = {
    ...invoiceBase(rng, 'DE', 'de'),
    kind: 'invoice',
    number: `${rng.int(2026000, 2026999)}`,
    issueDate,
    dueDate: addDays(issueDate, 14),
    servicePeriod: rng.chance(0.5) ? { from: issueDate, to: issueDate } : null,
    currency: 'EUR',
    lines: goodsLines(rng, rng.int(2, 6), twoRates ? [1900, 700] : [1900], GOODS_DE),
    iban: makeIbanFor('DE', rng),
    paymentReference: referenceNumber(rng),
    notes: [],
    showCustomerVatId: false,
  };
  return { id: `de-invoice-${index}`, family: 'de_invoice', tags: ['digital_pdf', 'foreign_supplier', ...(twoRates ? ['two_rates'] : [])], spec };
}
