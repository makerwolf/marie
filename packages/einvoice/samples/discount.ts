/**
 * Made-up invoices with a discount on the whole document (ADR-0037) for the tests and the validation script. The
 * EN 16931 form carries the discount as a document-level allowance (BG-20) per tax category and rate; the printed form shows
 * the lines before it and the totals after it. All names and amounts are invented.
 */
import { computeTotals, type Invoice, type PrintableInvoice } from '../src/index.js';
import { domesticStandard } from './invoices.js';
import { printLabelsDe, printLabelsEn, toPrintable } from './printable.js';

const { deliveryDate: _delivery, ...base } = domesticStandard;

/** 10 % off a document with two rates: 1000.00 at 20 % and 500.00 at 10 %; the allowances are 100.00 and 50.00. */
export const discountPercentTwoRates: Invoice = {
  ...base,
  number: '2026-0061',
  deliveryDate: '2026-11-20',
  lines: [
    { id: '1', name: 'Reportage', quantityMilli: 1000, unitCode: 'DAY', unitPrice: 1000_00, vatCategory: 'S', vatRate: 2000 },
    { id: '2', name: 'Fotobuch', quantityMilli: 1000, unitCode: 'C62', unitPrice: 500_00, vatCategory: 'S', vatRate: 1000 },
  ],
  documentAllowances: [
    { amount: 100_00, baseAmount: 1000_00, percentBp: 1000, vatCategory: 'S', vatRate: 2000, reason: 'Rabatt' },
    { amount: 50_00, baseAmount: 500_00, percentBp: 1000, vatCategory: 'S', vatRate: 1000, reason: 'Rabatt' },
  ],
};

/** A gross amount of 120.00 off one line of 1200.00 gross (1000.00 net at 20 %): the allowance is the net 100.00, without a percentage. */
export const discountAmountGrossMode: Invoice = {
  ...base,
  number: '2026-0062',
  deliveryDate: '2026-11-20',
  lines: [{ id: '1', name: 'Beratung', quantityMilli: 1000, unitCode: 'DAY', unitPrice: 1000_00, vatCategory: 'S', vatRate: 2000 }],
  documentAllowances: [{ amount: 100_00, vatCategory: 'S', vatRate: 2000, reason: 'Rabatt' }],
};

/** The cancellation of the first: a credit note (381) with positive amounts, as the lines of a cancellation are written. */
export const discountCancellation: Invoice = {
  ...discountPercentTwoRates,
  number: 'ST-2026-0003',
  typeCode: '381',
  precedingInvoice: { number: discountPercentTwoRates.number, issueDate: discountPercentTwoRates.issueDate },
};

/** The printed form: the lines show their amount before the discount, the totals are after it. */
export function discountPrintable(invoice: Invoice, options: { locale?: string; percentBp?: number } = {}): PrintableInvoice {
  const totals = computeTotals(invoice);
  const printable = toPrintable(invoice, options.locale === undefined ? {} : { locale: options.locale });
  return {
    ...printable,
    labels: { ...(options.locale === 'en' ? printLabelsEn : printLabelsDe), linesTotal: options.locale === 'en' ? 'Sum of the lines (net)' : 'Summe der Positionen (netto)', netAfterDiscount: options.locale === 'en' ? 'Net amount after discount' : 'Nettobetrag nach Rabatt', discount: options.locale === 'en' ? 'Discount' : 'Rabatt' },
    netTotal: totals.taxBasisTotal,
    documentDiscount: { linesNet: totals.lineTotal, discountNet: totals.allowanceTotal, ...(options.percentBp === undefined ? {} : { percentBp: options.percentBp }) },
  };
}
