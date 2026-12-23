/**
 * Printable versions of the made-up sample invoices, for the layout tests and the validation script. The words are
 * German here only because the samples are Austrian; the renderer itself knows no language.
 */
import { computeTotals, formatAmount, type Invoice, type PrintableInvoice, type PrintableLine, type PrintLabels } from '../src/index.js';
import { domesticStandard } from './invoices.js';

export const printLabelsDe: PrintLabels = {
  number: 'Rechnungsnummer', issueDate: 'Rechnungsdatum', serviceDate: 'Leistungsdatum', servicePeriod: 'Leistungszeitraum', dueDate: 'Zahlbar bis',
  attention: 'z. Hd.', yourReference: 'Ihre Referenz', customerVatId: 'UID Kunde', sellerVatId: 'UID', sellerTaxNumber: 'Steuernr.', position: 'Pos.', description: 'Bezeichnung', quantity: 'Menge',
  unit: 'Einheit', unitPrice: 'Einzelpreis', vatRate: 'USt', amount: 'Betrag', lineTotal: 'Gesamtpreis', net: 'Nettobetrag', vat: 'Umsatzsteuer', total: 'Gesamtbetrag',
  netByRate: 'Entgelt', iban: 'IBAN', bic: 'BIC', accountHolder: 'Kontoinhaber', paymentReference: 'Zahlungsreferenz', page: 'Seite',
  carriedForward: 'Übertrag', carriedOver: 'Übertrag von Seite', phone: 'Tel.', email: 'E-Mail', web: 'Web', draft: 'ENTWURF',
  companyRegister: 'Firmenbuchnr.', scanToPay: 'Zahlen mit Code',
};

export const printLabelsEn: PrintLabels = {
  ...printLabelsDe,
  number: 'Invoice no.', issueDate: 'Invoice date', serviceDate: 'Date of supply', servicePeriod: 'Service period', dueDate: 'Due date',
  attention: 'Attn.', yourReference: 'Your reference', customerVatId: 'Customer VAT ID', position: 'No.', description: 'Description', quantity: 'Qty', unit: 'Unit', unitPrice: 'Unit price',
  vatRate: 'VAT', amount: 'Amount', lineTotal: 'Total price', net: 'Net amount', vat: 'VAT', total: 'Total', netByRate: 'Net', accountHolder: 'Account holder',
  paymentReference: 'Payment reference', page: 'Page', carriedForward: 'Carried forward', carriedOver: 'Brought forward from page', draft: 'DRAFT', scanToPay: 'Scan to pay',
};

/** The printed form of an EN 16931 sample (net prices, German). */
export function toPrintable(invoice: Invoice, options: { locale?: string; isDraft?: boolean; notes?: readonly string[] } = {}): PrintableInvoice {
  const locale = options.locale ?? 'de-AT';
  const totals = computeTotals(invoice);
  const lines: PrintableLine[] = invoice.lines.map((line, index) => ({
    position: index + 1,
    description: line.description === undefined ? line.name : `${line.name} – ${line.description}`,
    quantityMilli: line.quantityMilli,
    unitLabel: line.unitCode === 'HUR' ? 'Std.' : 'Stk.',
    unitPrice: line.unitPrice,
    rateBp: line.vatRate,
    amount: totals.lineNets[index] ?? 0,
  }));
  const address = (p: Invoice['seller']): string[] => [p.address.line1, ...(p.address.line2 === undefined ? [] : [p.address.line2]), `${p.address.postCode} ${p.address.city}`];
  return {
    title: locale === 'en' ? 'Invoice' : 'Rechnung',
    ...(options.isDraft === true ? {} : { number: invoice.number }),
    isDraft: options.isDraft === true,
    locale,
    currency: invoice.currency,
    labels: locale === 'en' ? printLabelsEn : printLabelsDe,
    issueDate: invoice.issueDate,
    serviceFrom: invoice.servicePeriod?.from ?? invoice.deliveryDate ?? invoice.issueDate,
    serviceTo: invoice.servicePeriod?.to ?? invoice.deliveryDate ?? invoice.issueDate,
    ...(invoice.dueDate === undefined ? {} : { dueDate: invoice.dueDate }),
    seller: {
      name: invoice.seller.name,
      addressLines: address(invoice.seller),
      ...(invoice.seller.vatId === undefined ? {} : { vatId: invoice.seller.vatId }),
      ...(invoice.seller.taxNumber === undefined ? {} : { taxNumber: invoice.seller.taxNumber }),
      ...(invoice.seller.email === undefined ? {} : { email: invoice.seller.email }),
      phone: '+43 662 123456',
      bank: { accountHolder: invoice.seller.name, iban: invoice.iban ?? 'AT611904300234573201', bic: 'BKAUATWW' },
    },
    buyer: { name: invoice.buyer.name, addressLines: address(invoice.buyer), ...(invoice.buyer.vatId === undefined ? {} : { vatId: invoice.buyer.vatId }) },
    headerText: 'Vielen Dank für Ihren Auftrag. Die Leistungen stellen wir wie folgt in Rechnung.',
    lines,
    byRate: totals.vatBreakdown.map((group) => ({ rateBp: group.rate, net: group.basis, tax: group.tax })),
    netTotal: totals.lineTotal,
    taxTotal: totals.taxTotal,
    grossTotal: totals.grandTotal,
    notes: options.notes ?? totals.vatBreakdown.flatMap((group) => (group.exemptionReason === undefined ? [] : [group.exemptionReason])),
    paymentTerms: 'Zahlbar innerhalb von 14 Tagen ohne Abzug.',
    footerText: 'Gerichtsstand Salzburg.',
  };
}

/** Sixty-odd lines, to force page breaks: the same invoice repeated with growing prices. */
export function longInvoice(count = 64): Invoice {
  const base = domesticStandard.lines[0]!;
  const lines = Array.from({ length: count }, (_, index) => ({
    ...base,
    id: String(index + 1),
    name: `Aufnahme ${index + 1}`,
    description: index % 7 === 0 ? 'Mit Nachbearbeitung, Retusche und Lieferung als hochauflösende Dateien über einen Download-Link, drei Wochen gültig.' : undefined,
    quantityMilli: 1000 + (index % 5) * 500,
    unitPrice: 12_34 + index * 17,
  }));
  return { ...domesticStandard, number: '2026-0099', lines: lines.map(({ description, ...rest }) => (description === undefined ? rest : { ...rest, description })) };
}

export const amountText = formatAmount;
