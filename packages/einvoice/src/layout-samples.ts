/**
 * Sample documents for the layout editor (ADR-0050, slice 2): invented recipients and lines, drawn with the seller data of the
 * organization so that a person sees their own letterhead and footer on a page of every shape that matters. Deterministic: the
 * same input gives the same bytes. The caller resolves the words (`labels`) and the seller as it does for a real document.
 */
import { richTextToPlain, type RichText } from '@marie/richtext';
import type { DocumentKind } from './layout.js';
import type { IsoDate } from './model.js';
import type { PrintableAdvanceFinal, PrintableInvoice, PrintableLine, PrintableRateTotal, PrintableSeller, PrintLabels } from './printable.js';

export const LAYOUT_SAMPLE_IDS = ['short', 'several_pages', 'discount_advance', 'payment_code', 'long_recipient', 'estimate'] as const;
export type LayoutSampleId = (typeof LAYOUT_SAMPLE_IDS)[number];

export type SampleLanguage = 'de-AT' | 'en';

export interface LayoutSampleInput {
  readonly sample: LayoutSampleId;
  readonly language: SampleLanguage;
  /** The organization's own data as a real document gets it. */
  readonly seller: PrintableSeller;
  readonly footerText?: string | undefined;
  /** The fixed words of the page in the language (and the `title.*` and `unit.*` keys). */
  readonly labels: PrintLabels;
  /** The tax rate of the sample lines, in basis points (the standard rate of the organization's country). */
  readonly rateBp: number;
  /** The day the sample is made on: dates are derived from it, so a sample is the same on the same day. */
  readonly today: IsoDate;
  /** The currency of the amounts; the payment code prints only in EUR. Default EUR. */
  readonly currency?: string | undefined;
  /**
   * Draw the sample as this kind of document (ADR-0050 slice 5): the title, the labels and the block of the kind, so that a deviation of the layout for it shows.
   * Absent: the `estimate` sample is an estimate, every other sample an invoice.
   */
  readonly documentKind?: DocumentKind | undefined;
}

const addDays = (date: IsoDate, days: number): IsoDate => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

interface SampleLine {
  readonly description: string;
  /** A formatted description below the name (ADR-0054), so the preview shows one. */
  readonly details?: RichText;
  readonly quantityMilli: number;
  readonly unit: string;
  readonly unitPrice: number;
}

const SHORT_LINES: Record<SampleLanguage, readonly SampleLine[]> = {
  'de-AT': [
    {
      description: 'Beratung und Konzeption',
      details: {
        blocks: [
          { type: 'paragraph', runs: [{ text: 'Workshop vor Ort, ' }, { text: 'Auswertung', bold: true }, { text: ' und ' }, { text: 'schriftliches Konzept', italic: true }] },
          { type: 'bulletList', items: [{ runs: [{ text: 'Zwei Termine zu je drei Stunden' }] }, { runs: [{ text: 'Unterlagen als PDF' }] }] },
        ],
      },
      quantityMilli: 6_500,
      unit: 'hour',
      unitPrice: 9_500,
    },
    { description: 'Pauschale für Reisekosten', quantityMilli: 1_000, unit: 'flat', unitPrice: 12_000 },
  ],
  en: [
    {
      description: 'Consulting and concept',
      details: {
        blocks: [
          { type: 'paragraph', runs: [{ text: 'Workshop on site, ' }, { text: 'evaluation', bold: true }, { text: ' and ' }, { text: 'written concept', italic: true }] },
          { type: 'bulletList', items: [{ runs: [{ text: 'Two sessions of three hours each' }] }, { runs: [{ text: 'Documents as PDF' }] }] },
        ],
      },
      quantityMilli: 6_500,
      unit: 'hour',
      unitPrice: 9_500,
    },
    { description: 'Flat rate for travel costs', quantityMilli: 1_000, unit: 'flat', unitPrice: 12_000 },
  ],
};

const MANY_LINES = (language: SampleLanguage): SampleLine[] =>
  Array.from({ length: 45 }, (_, index) => ({
    description: language === 'en' ? `Work package ${index + 1}: planning, execution and documentation of the agreed deliverables` : `Arbeitspaket ${index + 1}: Planung, Durchführung und Dokumentation der vereinbarten Leistungen`,
    quantityMilli: (1 + (index % 5)) * 1_000,
    unit: index % 3 === 0 ? 'hour' : 'piece',
    unitPrice: 4_000 + index * 250,
  }));

const rateTotalsOf = (lines: readonly PrintableLine[], rateBp: number, discountNet: number): { byRate: PrintableRateTotal[]; net: number; tax: number; gross: number; linesNet: number } => {
  const linesNet = lines.reduce((sum, line) => sum + line.amount, 0);
  const net = linesNet - discountNet;
  const tax = Math.round((net * rateBp) / 10_000);
  return { byRate: [{ rateBp, net, tax }], net, tax, gross: net + tax, linesNet };
};

const TITLE_KEY: Record<DocumentKind, string> = { invoice: 'title.invoice', estimate: 'title.estimate', cancellation: 'title.cancellation', advance: 'title.advance', final: 'title.final' };
const TITLE_FALLBACK: Record<DocumentKind, string> = { invoice: 'Invoice', estimate: 'Estimate', cancellation: 'Cancellation', advance: 'Advance invoice', final: 'Final invoice' };

export function layoutSampleInvoice(input: LayoutSampleInput): PrintableInvoice {
  const { sample, language, labels, rateBp } = input;
  const en = language === 'en';
  const kind: DocumentKind = input.documentKind ?? (sample === 'estimate' ? 'estimate' : 'invoice');
  const estimate = kind === 'estimate';
  const sourceLines = sample === 'several_pages' ? MANY_LINES(language) : SHORT_LINES[language];
  const lines: PrintableLine[] = sourceLines.map((line, index) => ({
    position: index + 1,
    // Lines of the new model: the name, and for the first short line a formatted description; `description` is their plain form.
    description: line.details === undefined ? line.description : `${line.description}\n${richTextToPlain(line.details)}`,
    name: line.description,
    richDescription: line.details ?? null,
    quantityMilli: line.quantityMilli,
    unitLabel: labels[`unit.${line.unit}`] ?? line.unit,
    unitPrice: line.unitPrice,
    rateBp,
    amount: Math.round((line.quantityMilli * line.unitPrice) / 1_000),
  }));
  const discounted = sample === 'discount_advance';
  const linesNet = lines.reduce((sum, line) => sum + line.amount, 0);
  const discountNet = discounted ? Math.round(linesNet / 10) : 0;
  const totals = rateTotalsOf(lines, rateBp, discountNet);

  let advanceFinal: PrintableAdvanceFinal | undefined;
  if (kind === 'advance') {
    advanceFinal = { kind: 'advance', expectedSupply: 'dated', deductions: [], deductedNet: 0, deductedTax: 0, deductedGross: 0, amountDue: totals.gross };
  } else if (discounted || kind === 'final') {
    const advanceNet = 50_000;
    const advanceTax = Math.round((advanceNet * rateBp) / 10_000);
    advanceFinal = {
      kind: kind === 'final' ? 'final' : 'regular',
      deductions: [{ number: 'MUSTER-0001', issueDate: addDays(input.today, -30), byRate: [{ rateBp, net: advanceNet, tax: advanceTax }], net: advanceNet, tax: advanceTax, gross: advanceNet + advanceTax }],
      deductedNet: advanceNet,
      deductedTax: advanceTax,
      deductedGross: advanceNet + advanceTax,
      amountDue: totals.gross - advanceNet - advanceTax,
    };
  }

  const buyer =
    sample === 'long_recipient'
      ? {
          name: 'Łukasz Wiśniewski-Kowalczyk Beratungs- und Beteiligungsgesellschaft mit beschränkter Haftung & Co. KG',
          attention: 'Frau Dr. Małgorzata Żółkiewska-Przybylski',
          addressLines: ['Gebäudekomplex Süd, Zweites Obergeschoss, Zimmer 2.114', 'Ośrodek Przemysłowy Wschodni-Nordwest-Straße 1234a', '1010 Wien'],
          vatId: 'ATU00000000',
        }
      : { name: 'Muster GmbH', attention: en ? 'Erika Sample' : 'Erika Muster', addressLines: ['Musterstraße 1', '1010 Wien'], vatId: 'ATU00000000' };

  return {
    title: labels[TITLE_KEY[kind]] ?? TITLE_FALLBACK[kind],
    number: estimate ? 'ANG-0001' : 'MUSTER-0002',
    // The payment code is drawn on an issued document only; every other sample carries the draft mark.
    isDraft: sample !== 'payment_code',
    locale: language,
    currency: input.currency ?? 'EUR',
    labels,
    issueDate: input.today,
    serviceFrom: addDays(input.today, -14),
    serviceTo: addDays(input.today, -1),
    ...(!estimate && { dueDate: addDays(input.today, 14) }),
    ...(estimate && { kind: 'estimate' as const, validUntil: addDays(input.today, 30) }),
    ...(kind === 'cancellation' && { documentKind: 'cancellation' as const, reference: `${labels['cancelsInvoice'] ?? 'Cancels invoice'} MUSTER-0001 (${addDays(input.today, -20)})` }),
    seller: input.seller,
    buyer,
    ...(!estimate && { buyerReference: 'MUSTER-4711' }),
    priceModeText: labels['priceNet'] ?? (en ? 'Prices net' : 'Preise netto'),
    ...(sample === 'short' || estimate ? { headerText: en ? 'Thank you for your trust. All amounts are fictitious.' : 'Vielen Dank für Ihr Vertrauen. Alle Beträge sind erfunden.' } : {}),
    lines,
    byRate: totals.byRate,
    netTotal: totals.net,
    taxTotal: totals.tax,
    grossTotal: totals.gross,
    ...(discounted && { documentDiscount: { linesNet: totals.linesNet, discountNet, percentBp: 1_000 } }),
    ...(advanceFinal !== undefined && { advanceFinal }),
    notes: [],
    ...(sample === 'short' || estimate ? { closingText: en ? 'We look forward to working with you.' : 'Wir freuen uns auf die Zusammenarbeit.' } : {}),
    ...(!estimate && { paymentTerms: en ? 'Payable within 14 days without deduction.' : 'Zahlbar innerhalb von 14 Tagen ohne Abzug.' }),
    ...(input.footerText !== undefined && { footerText: input.footerText }),
    ...(sample === 'payment_code' && { scanToPay: true }),
  };
}
