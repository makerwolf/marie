/**
 * Reads UN/CEFACT Cross Industry Invoice D16B (ZUGFeRD 2.x, Factur-X,
 * XRechnung CII). Paths follow the EN 16931 CII syntax binding (CEN/TS
 * 16931-3-3) and the element order of the D16B schema; namespace prefixes are
 * removed by the parser, so `rsm:`, `ram:` and others need no special care.
 */
import { address, attr, all, Collector, first, nullIfEmpty, str, strs, textOf, type Draft, type XNode } from './read-xml.js';
import type { ReadLine, ReadTotals, ReadVatBreakdown } from './read-types.js';

/** CII dates are `<udt:DateTimeString format="102">YYYYMMDD</udt:DateTimeString>`. */
function dateOf(node: unknown, problems: Collector, label: string): string | null {
  const stringNode = first(node, 'DateTimeString');
  const raw = textOf(stringNode);
  if (raw === null) return null;
  const format = attr(stringNode, 'format');
  if (format !== null && format !== '102') {
    problems.add('date_invalid', `${label}: the date format "${format}" is not read (only 102, YYYYMMDD).`);
    return null;
  }
  return problems.date(raw, label);
}

function party(node: unknown) {
  const registrations = all(node, 'SpecifiedTaxRegistration', 'ID').map((id) => ({ scheme: attr(id, 'schemeID'), value: textOf(id) }));
  const vatId = registrations.find((r) => r.scheme === 'VA')?.value ?? null;
  const taxNumber = registrations.find((r) => r.scheme === 'FC')?.value ?? null;
  const emailNode = all(node, 'URIUniversalCommunication', 'URIID').find((id) => (attr(id, 'schemeID') ?? 'EM') === 'EM');
  const email = textOf(emailNode) ?? str(node, 'DefinedTradeContact', 'EmailURIUniversalCommunication', 'URIID');
  const place = first(node, 'PostalTradeAddress');
  return {
    name: str(node, 'Name'),
    vatId,
    taxNumber,
    email,
    address: address({
      line1: str(place, 'LineOne'),
      line2: str(place, 'LineTwo'),
      postCode: str(place, 'PostcodeCode'),
      city: str(place, 'CityName'),
      countryCode: str(place, 'CountryID'),
    }),
  };
}

export function readCii(tree: XNode, problems: Collector): Draft {
  const root = tree['CrossIndustryInvoice'];
  const document = first(root, 'ExchangedDocument');
  const transaction = first(root, 'SupplyChainTradeTransaction');
  const agreement = first(transaction, 'ApplicableHeaderTradeAgreement');
  const delivery = first(transaction, 'ApplicableHeaderTradeDelivery');
  const settlement = first(transaction, 'ApplicableHeaderTradeSettlement');
  const summation = first(settlement, 'SpecifiedTradeSettlementHeaderMonetarySummation');

  const typeCode = str(document, 'TypeCode');
  const currency = str(settlement, 'InvoiceCurrencyCode');
  const money = (value: unknown, label: string): number | null => problems.money(textOf(value), label);
  const sum = (key: string, label: string): number | null => money(first(summation, key), label);

  // BT-110 may be given once per currency; the one in the invoice currency counts.
  const taxTotals = all(summation, 'TaxTotalAmount');
  const taxTotal = taxTotals.find((node) => attr(node, 'currencyID') === currency) ?? taxTotals[0];

  const lines = all(transaction, 'IncludedSupplyChainTradeLineItem').map((line): ReadLine => {
    const tax = first(line, 'SpecifiedLineTradeSettlement', 'ApplicableTradeTax');
    const quantity = first(line, 'SpecifiedLineTradeDelivery', 'BilledQuantity');
    return {
      id: str(line, 'AssociatedDocumentLineDocument', 'LineID'),
      name: str(line, 'SpecifiedTradeProduct', 'Name'),
      description: str(line, 'SpecifiedTradeProduct', 'Description'),
      quantity: problems.decimal(textOf(quantity), 'Line quantity'),
      unitCode: attr(quantity, 'unitCode'),
      unitPrice: problems.decimal(str(line, 'SpecifiedLineTradeAgreement', 'NetPriceProductTradePrice', 'ChargeAmount'), 'Line unit price'),
      net: money(first(line, 'SpecifiedLineTradeSettlement', 'SpecifiedTradeSettlementLineMonetarySummation', 'LineTotalAmount'), 'Line total'),
      vatCategory: str(tax, 'CategoryCode'),
      vatRateBp: problems.rate(str(tax, 'RateApplicablePercent'), 'Line VAT rate'),
    };
  });

  const vatBreakdown = all(settlement, 'ApplicableTradeTax').map(
    (tax): ReadVatBreakdown => ({
      category: str(tax, 'CategoryCode'),
      rateBp: problems.rate(str(tax, 'RateApplicablePercent'), 'VAT breakdown rate'),
      basis: money(first(tax, 'BasisAmount'), 'VAT breakdown basis'),
      tax: money(first(tax, 'CalculatedAmount'), 'VAT breakdown tax'),
      exemptionReason: str(tax, 'ExemptionReason'),
    }),
  );

  const totals: ReadTotals = {
    lineTotal: sum('LineTotalAmount', 'Line total (BT-106)'),
    allowances: sum('AllowanceTotalAmount', 'Allowance total (BT-107)'),
    charges: sum('ChargeTotalAmount', 'Charge total (BT-108)'),
    net: sum('TaxBasisTotalAmount', 'Net total (BT-109)'),
    tax: money(taxTotal, 'Tax total (BT-110)'),
    gross: sum('GrandTotalAmount', 'Gross total (BT-112)'),
    prepaid: sum('TotalPrepaidAmount', 'Prepaid amount (BT-113)'),
    rounding: sum('RoundingAmount', 'Rounding amount (BT-114)'),
    payable: sum('DuePayableAmount', 'Amount due (BT-115)'),
  };

  const period = first(settlement, 'BillingSpecifiedPeriod');
  const from = dateOf(first(period, 'StartDateTime'), problems, 'Service period start');
  const to = dateOf(first(period, 'EndDateTime'), problems, 'Service period end');

  const terms = all(settlement, 'SpecifiedTradePaymentTerms');
  const dueDate = terms.map((term) => dateOf(first(term, 'DueDateDateTime'), problems, 'Due date')).find((d) => d !== null) ?? null;
  const termTexts = terms.flatMap((term) => strs(term, 'Description'));
  const iban = all(settlement, 'SpecifiedTradeSettlementPaymentMeans', 'PayeePartyCreditorFinancialAccount', 'IBANID')
    .map(textOf)
    .find((value) => value !== null);

  return {
    syntax: 'cii',
    specification: str(root, 'ExchangedDocumentContext', 'GuidelineSpecifiedDocumentContextParameter', 'ID'),
    typeCode,
    creditNote: typeCode === '381',
    number: str(document, 'ID'),
    issueDate: dateOf(first(document, 'IssueDateTime'), problems, 'Issue date'),
    currency,
    seller: party(first(agreement, 'SellerTradeParty')),
    buyer: (() => {
      const buyer = party(first(agreement, 'BuyerTradeParty'));
      return { name: buyer.name, vatId: buyer.vatId };
    })(),
    deliveryDate: dateOf(first(delivery, 'ActualDeliverySupplyChainEvent', 'OccurrenceDateTime'), problems, 'Delivery date'),
    servicePeriod: from !== null && to !== null ? { from, to } : null,
    dueDate,
    payment: {
      iban: nullIfEmpty(iban === undefined || iban === null ? null : iban.replace(/\s+/g, '')),
      reference: str(settlement, 'PaymentReference'),
      terms: termTexts.length === 0 ? null : termTexts.join('\n'),
    },
    buyerReference: str(agreement, 'BuyerReference'),
    notes: strs(document, 'IncludedNote', 'Content'),
    lines,
    vatBreakdown,
    totals,
  };
}
