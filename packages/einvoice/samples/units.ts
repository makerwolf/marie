/** A made-up invoice with a line in every unit MARIE has a code for, and one in a unit of its own (ADR-0079 slice 0), for the tests and the validation script. */
import type { Invoice, InvoiceLine, PrintableInvoice } from '../src/index.js';
import { domesticStandard } from './invoices.js';
import { toPrintable } from './printable.js';

/** The code and how it is printed. */
export const UNIT_SAMPLES: readonly (readonly [code: string, label: string])[] = [
  ['C62', 'Stk.'], ['HUR', 'Std.'], ['DAY', 'Tag(e)'], ['MON', 'Monat(e)'], ['LS', 'pauschal'], ['KMT', 'km'], ['SET', 'Set'], ['MIN', 'Min.'], ['WEE', 'Woche(n)'], ['ANN', 'Jahr(e)'],
  ['MTR', 'm'], ['LM', 'lfm'], ['MTK', 'm²'], ['MTQ', 'm³'], ['GRM', 'g'], ['KGM', 'kg'], ['TNE', 't'], ['LTR', 'l'],
];
/** As long as the name of a unit may be. */
export const OWN_UNIT = 'Übernachtung (2 P.)';

const line = (index: number, unitCode: string, label: string): InvoiceLine => ({ id: String(index + 1), name: `Leistung je ${label}`, quantityMilli: 2500, unitCode, unitPrice: 10_00, vatCategory: 'S', vatRate: 2000 });

export const everyUnit: Invoice = {
  ...domesticStandard,
  number: '2026-0091',
  lines: [
    ...UNIT_SAMPLES.map(([code, label], index) => line(index, code, label)),
    { ...line(UNIT_SAMPLES.length, 'C62', OWN_UNIT), properties: [{ name: 'Einheit', value: OWN_UNIT }] },
  ],
};

export const everyUnitPrintable: PrintableInvoice = {
  ...toPrintable(everyUnit),
  lines: toPrintable(everyUnit).lines.map((printed, index) => ({ ...printed, unitLabel: UNIT_SAMPLES[index]?.[1] ?? OWN_UNIT })),
};
