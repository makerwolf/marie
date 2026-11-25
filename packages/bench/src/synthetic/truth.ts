import { ReceiptSchema, type Receipt } from '../schema.js';
import { formatAddress } from './identity.js';
import { totalsFromGross, totalsFromNet } from './money.js';
import type { InvoiceSpec, TillSpec } from './spec.js';

export function truthOfInvoice(spec: InvoiceSpec): Receipt {
  const lines = spec.lines.map((l) => ({ description: l.description, amount: l.quantity * l.unitPrice, rateBp: l.rateBp, basis: 'net' as const }));
  const totals = totalsFromNet(lines);
  return ReceiptSchema.parse({
    supplierName: spec.supplier.name,
    supplierVatId: spec.supplier.vatId,
    supplierAddress: formatAddress(spec.supplier),
    documentNumber: spec.number,
    issueDate: spec.issueDate,
    serviceDate: spec.servicePeriod,
    dueDate: spec.dueDate,
    currency: spec.currency,
    net: totals.net,
    tax: totals.tax,
    gross: totals.gross,
    taxBreakdown: totals.taxBreakdown,
    iban: spec.iban,
    paymentReference: spec.paymentReference,
    documentKind: spec.kind,
    lines,
  });
}

export function truthOfTill(spec: TillSpec): Receipt {
  const lines = spec.lines.map((l) => ({ description: l.description, amount: l.quantity * l.unitPrice, rateBp: l.rateBp, basis: 'gross' as const }));
  const totals = totalsFromGross(lines);
  return ReceiptSchema.parse({
    supplierName: spec.supplier.name,
    supplierVatId: spec.supplier.vatId,
    supplierAddress: formatAddress(spec.supplier),
    documentNumber: spec.receiptNumber,
    issueDate: spec.issueDate,
    serviceDate: null,
    dueDate: null,
    currency: spec.currency,
    net: totals.net,
    tax: totals.tax,
    gross: totals.gross,
    taxBreakdown: totals.taxBreakdown,
    iban: null,
    paymentReference: null,
    documentKind: 'till_receipt',
    lines,
  });
}
