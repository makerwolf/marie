/**
 * Made-up advance and final invoices (ADR-0023) for the layout tests and the validation script: the EN 16931 form and the
 * printed form of each, built from the same numbers. All names and amounts are invented.
 */
import { computeTotals, type Invoice, type InvoiceLine, type PrintableAdvanceFinal, type PrintableDeduction, type PrintableInvoice, type PrintLabels } from '../src/index.js';
import { domesticStandard } from './invoices.js';
import { longInvoice, printLabelsDe, printLabelsEn, toPrintable } from './printable.js';

export const advanceFinalLabelsDe: PrintLabels = {
  ...printLabelsDe,
  'title.advance': 'Anzahlungsrechnung',
  'title.final': 'Schlussrechnung',
  expectedSupply: 'Voraussichtliche Leistung',
  noSupplyTimeAgreed: 'Ein Zeitpunkt der Leistung ist nicht vereinbart.',
  deductionsHeading: 'Abzug erhaltener Anzahlungen',
  advanceInvoice: 'Anzahlungsrechnung',
  deductedTotal: 'Abzüglich erhaltener Anzahlungen (brutto)',
  amountDue: 'Noch zu zahlen',
};

export const advanceFinalLabelsEn: PrintLabels = {
  ...printLabelsEn,
  'title.advance': 'Advance invoice',
  'title.final': 'Final invoice',
  expectedSupply: 'Expected supply',
  noSupplyTimeAgreed: 'No time of supply has been agreed.',
  deductionsHeading: 'Deduction of advance payments received',
  advanceInvoice: 'Advance invoice',
  deductedTotal: 'Less advance payments received (gross)',
  amountDue: 'Amount due',
};

const { deliveryDate: _delivery, dueDate: _due, ...base } = domesticStandard;

const line = (id: string, name: string, net: number, rate: number): InvoiceLine => ({ id, name, quantityMilli: 1000, unitCode: 'C62', unitPrice: net, vatCategory: 'S', vatRate: rate });

/** An advance invoice with an expected period of supply. */
export const advanceDated: Invoice = {
  ...base,
  number: '2026-0011',
  typeCode: '386',
  issueDate: '2026-09-01',
  deliveryDate: '2027-01-31',
  servicePeriod: { from: '2026-12-01', to: '2027-01-31' },
  dueDate: '2026-09-15',
  paymentReference: '2026-0011',
  lines: [line('1', 'Anzahlung Fotoprojekt Katalog', 1000_00, 2000), line('2', 'Anzahlung Nutzungsrechte', 400_00, 1000)],
};

/** An advance invoice with no agreed time of supply: no delivery date, no period. */
export const advanceNoTime: Invoice = (() => {
  const { deliveryDate: _d, servicePeriod: _p, ...rest } = advanceDated;
  return { ...rest, number: '2026-0012' };
})();

const received = (number: string, issueDate: string, byRate: readonly { rateBp: number; net: number }[]): PrintableDeduction => {
  const rows = byRate.map((row) => ({ rateBp: row.rateBp, net: row.net, tax: Math.round((row.net * row.rateBp) / 10000) }));
  const net = rows.reduce((sum, row) => sum + row.net, 0);
  const tax = rows.reduce((sum, row) => sum + row.tax, 0);
  return { number, issueDate, byRate: rows, net, tax, gross: net + tax };
};

function advanceFinalOf(invoice: Invoice, deductions: readonly PrintableDeduction[]): PrintableAdvanceFinal {
  const deductedNet = deductions.reduce((sum, d) => sum + d.net, 0);
  const deductedTax = deductions.reduce((sum, d) => sum + d.tax, 0);
  const deductedGross = deductedNet + deductedTax;
  return { kind: 'final', deductions, deductedNet, deductedTax, deductedGross, amountDue: computeTotals(invoice).grandTotal - deductedGross };
}

function finalInvoice(number: string, lines: readonly InvoiceLine[], deductions: readonly PrintableDeduction[]): { invoice: Invoice; advanceFinal: PrintableAdvanceFinal } {
  const advanceFinal = advanceFinalOf({ ...base, number, typeCode: '380', issueDate: '2026-11-25', lines } as Invoice, deductions);
  const invoice: Invoice = {
    ...base,
    number,
    typeCode: '380',
    issueDate: '2026-11-25',
    deliveryDate: '2026-11-20',
    dueDate: '2026-12-09',
    paymentReference: number,
    precedingInvoices: deductions.map((d) => ({ number: d.number, issueDate: d.issueDate })),
    prepaidAmount: advanceFinal.deductedGross,
    lines,
  };
  return { invoice, advanceFinal };
}

const twoRates = [line('1', 'Fotoprojekt Katalog', 1000_00, 2000), line('2', 'Nutzungsrechte Print, 2 Jahre', 500_00, 1000)];

/** A final invoice for two rates (20 % and 10 %), deducting two advance invoices. */
export const finalTwoAdvances = finalInvoice('2026-0030', twoRates, [
  received('2026-0011', '2026-09-01', [{ rateBp: 1000, net: 200_00 }, { rateBp: 2000, net: 400_00 }]),
  received('2026-0014', '2026-10-05', [{ rateBp: 2000, net: 250_00 }]),
]);

/** A final invoice the deductions cover in full (amount due 0); a third advance invoice has nothing received on it. */
export const finalCovered = finalInvoice('2026-0031', [line('1', 'Fotoprojekt Katalog', 1000_00, 2000)], [
  received('2026-0015', '2026-10-12', [{ rateBp: 2000, net: 700_00 }]),
  received('2026-0016', '2026-10-20', [{ rateBp: 2000, net: 300_00 }]),
  received('2026-0017', '2026-10-21', []),
]);

/** The printed form: the sample's data under the title of the kind, with the labels of the country module. */
export function advancePrintable(invoice: Invoice, expectedSupply: 'dated' | 'none_agreed', options: { locale?: string } = {}): PrintableInvoice {
  const locale = options.locale ?? 'de-AT';
  const labels = locale === 'en' ? advanceFinalLabelsEn : advanceFinalLabelsDe;
  const printable = toPrintable(invoice, { locale });
  return {
    ...printable,
    title: labels['title.advance'] ?? '',
    labels,
    advanceFinal: { kind: 'advance', expectedSupply, deductions: [], deductedNet: 0, deductedTax: 0, deductedGross: 0, amountDue: printable.grossTotal },
    ...(expectedSupply === 'none_agreed' && { hideServiceDate: true }),
  };
}

export function finalPrintable(sample: { invoice: Invoice; advanceFinal: PrintableAdvanceFinal }, options: { locale?: string; lines?: readonly InvoiceLine[] } = {}): PrintableInvoice {
  const locale = options.locale ?? 'de-AT';
  const labels = locale === 'en' ? advanceFinalLabelsEn : advanceFinalLabelsDe;
  const printable = toPrintable(options.lines === undefined ? sample.invoice : { ...sample.invoice, lines: options.lines }, { locale });
  return { ...printable, title: labels['title.final'] ?? '', labels, advanceFinal: sample.advanceFinal };
}

/** Many lines and so many advance invoices that the table and the deduction block both break over pages. */
export function finalLong(): { invoice: Invoice; advanceFinal: PrintableAdvanceFinal; lines: readonly InvoiceLine[] } {
  const lines = longInvoice(64).lines;
  const deductions = Array.from({ length: 30 }, (_, index) => received(`2026-${String(100 + index)}`, '2026-03-01', [{ rateBp: 2000, net: 10_00 + index }]));
  const sample = finalInvoice('2026-0099', lines, deductions);
  return { ...sample, lines };
}
