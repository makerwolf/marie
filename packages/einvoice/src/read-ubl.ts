/**
 * Reads UBL 2.1 `Invoice` and `CreditNote` (XRechnung UBL, Peppol BIS Billing
 * 3.0). Paths follow the EN 16931 UBL syntax binding (CEN/TS 16931-3-2) and
 * were checked against the XRechnung test suite samples. Namespace prefixes
 * are removed by the parser.
 */
import { attr, all, Collector, first, str, strs, textOf, address, type Draft, type XNode } from './read-xml.js';
import type { ReadLine, ReadTotals, ReadVatBreakdown } from './read-types.js';

function schemeIs(node: unknown, id: string): boolean {
  return str(node, 'TaxScheme', 'ID')?.toUpperCase() === id;
}

function party(node: unknown) {
  const schemes = all(node, 'PartyTaxScheme');
  // BT-31 is the company ID of the VAT scheme, BT-32 the one of any other scheme.
  const vatId = schemes.filter((s) => schemeIs(s, 'VAT')).map((s) => str(s, 'CompanyID')).find((v) => v !== null) ?? null;
  const taxNumber = schemes.filter((s) => !schemeIs(s, 'VAT')).map((s) => str(s, 'CompanyID')).find((v) => v !== null) ?? null;
  const endpoint = all(node, 'EndpointID').find((e) => attr(e, 'schemeID') === 'EM');
  const place = first(node, 'PostalAddress');
  return {
    // BT-27 / BT-44 is the registration name; the trading name (BT-28) is the fallback.
    name: str(node, 'PartyLegalEntity', 'RegistrationName') ?? str(node, 'PartyName', 'Name'),
    vatId,
    taxNumber,
    email: textOf(endpoint) ?? str(node, 'Contact', 'ElectronicMail'),
    address: address({
      line1: str(place, 'StreetName'),
      line2: str(place, 'AdditionalStreetName'),
      postCode: str(place, 'PostalZone'),
      city: str(place, 'CityName'),
      countryCode: str(place, 'Country', 'IdentificationCode'),
    }),
  };
}

export function readUbl(root: XNode, rootName: 'Invoice' | 'CreditNote', problems: Collector): Draft {
  const body = root[rootName];
  const creditNote = rootName === 'CreditNote';
  const typeCode = str(body, creditNote ? 'CreditNoteTypeCode' : 'InvoiceTypeCode');
  const currency = str(body, 'DocumentCurrencyCode');
  const money = (value: unknown, label: string): number | null => problems.money(textOf(value), label);

  const taxTotals = all(body, 'TaxTotal');
  const taxTotal = taxTotals.find((t) => attr(first(t, 'TaxAmount'), 'currencyID') === currency) ?? taxTotals[0];
  const monetary = first(body, 'LegalMonetaryTotal');

  const lines = all(body, creditNote ? 'CreditNoteLine' : 'InvoiceLine').map((line): ReadLine => {
    const quantity = first(line, creditNote ? 'CreditedQuantity' : 'InvoicedQuantity');
    const category = first(line, 'Item', 'ClassifiedTaxCategory');
    return {
      id: str(line, 'ID'),
      name: str(line, 'Item', 'Name'),
      description: str(line, 'Item', 'Description'),
      quantity: problems.decimal(textOf(quantity), 'Line quantity'),
      unitCode: attr(quantity, 'unitCode'),
      unitPrice: problems.decimal(str(line, 'Price', 'PriceAmount'), 'Line unit price'),
      net: money(first(line, 'LineExtensionAmount'), 'Line total'),
      vatCategory: str(category, 'ID'),
      vatRateBp: problems.rate(str(category, 'Percent'), 'Line VAT rate'),
    };
  });

  const vatBreakdown = all(taxTotal, 'TaxSubtotal').map((sub): ReadVatBreakdown => {
    const category = first(sub, 'TaxCategory');
    return {
      category: str(category, 'ID'),
      rateBp: problems.rate(str(category, 'Percent'), 'VAT breakdown rate'),
      basis: money(first(sub, 'TaxableAmount'), 'VAT breakdown basis'),
      tax: money(first(sub, 'TaxAmount'), 'VAT breakdown tax'),
      exemptionReason: str(category, 'TaxExemptionReason'),
    };
  });

  const totals: ReadTotals = {
    lineTotal: money(first(monetary, 'LineExtensionAmount'), 'Line total (BT-106)'),
    allowances: money(first(monetary, 'AllowanceTotalAmount'), 'Allowance total (BT-107)'),
    charges: money(first(monetary, 'ChargeTotalAmount'), 'Charge total (BT-108)'),
    net: money(first(monetary, 'TaxExclusiveAmount'), 'Net total (BT-109)'),
    tax: money(first(taxTotal, 'TaxAmount'), 'Tax total (BT-110)'),
    gross: money(first(monetary, 'TaxInclusiveAmount'), 'Gross total (BT-112)'),
    prepaid: money(first(monetary, 'PrepaidAmount'), 'Prepaid amount (BT-113)'),
    rounding: money(first(monetary, 'PayableRoundingAmount'), 'Rounding amount (BT-114)'),
    payable: money(first(monetary, 'PayableAmount'), 'Amount due (BT-115)'),
  };

  const from = problems.date(str(body, 'InvoicePeriod', 'StartDate'), 'Service period start');
  const to = problems.date(str(body, 'InvoicePeriod', 'EndDate'), 'Service period end');
  // BT-9 is `DueDate` in an Invoice and `PaymentMeans/PaymentDueDate` in a CreditNote.
  const due = str(body, 'DueDate') ?? str(body, 'PaymentMeans', 'PaymentDueDate');
  const means = all(body, 'PaymentMeans');
  const iban = means.map((m) => str(m, 'PayeeFinancialAccount', 'ID')).find((v) => v !== null) ?? null;
  const reference = means.map((m) => str(m, 'PaymentID')).find((v) => v !== null) ?? null;
  const terms = strs(body, 'PaymentTerms', 'Note');

  return {
    syntax: 'ubl',
    specification: str(body, 'CustomizationID'),
    typeCode,
    creditNote: creditNote || typeCode === '381',
    number: str(body, 'ID'),
    issueDate: problems.date(str(body, 'IssueDate'), 'Issue date'),
    currency,
    seller: party(first(body, 'AccountingSupplierParty', 'Party')),
    buyer: (() => {
      const buyer = party(first(body, 'AccountingCustomerParty', 'Party'));
      return { name: buyer.name, vatId: buyer.vatId };
    })(),
    deliveryDate: problems.date(str(body, 'Delivery', 'ActualDeliveryDate'), 'Delivery date'),
    servicePeriod: from !== null && to !== null ? { from, to } : null,
    dueDate: problems.date(due, 'Due date'),
    payment: {
      iban: iban === null ? null : iban.replace(/\s+/g, ''),
      reference,
      terms: terms.length === 0 ? null : terms.join('\n'),
    },
    buyerReference: str(body, 'BuyerReference'),
    notes: strs(body, 'Note'),
    lines,
    vatBreakdown,
    totals,
  };
}
