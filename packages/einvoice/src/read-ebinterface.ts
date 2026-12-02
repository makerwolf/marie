/**
 * Reads ebInterface 4.0 to 6.1 (the Austrian invoice format). Paths follow the
 * published XSDs (austriapro/ebinterface-standards) and their sample
 * instances. The versions differ where it matters here:
 *
 * - 4p0:        `Tax/VAT/Item` (TaxedAmount, TaxRate, Amount) or one
 *               `Tax/VAT/TaxExemption`; the line rate is `TaxRate`.
 * - 4p1 to 4p3: `Tax/VAT/VATItem` (TaxedAmount, VATRate or TaxExemption,
 *               Amount); the line rate is `VATRate` or `TaxExemption`.
 * - 5p0 to 6p1: `Tax/TaxItem` (TaxableAmount, TaxPercent with
 *               `TaxCategoryCode`, TaxAmount, Comment), also on each line;
 *               `PrepaidAmount` and `RoundingAmount` exist from 5p0.
 *
 * Namespace prefixes (`eb:`) and namespace-qualified attributes (`n1:Unit`)
 * are removed by the parser.
 */
import { attr, all, address, Collector, first, str, strs, textOf, type Draft, type XNode } from './read-xml.js';
import type { ReadLine, ReadTotals, ReadVatBreakdown } from './read-types.js';

/** `4p3` from `http://www.ebinterface.at/schema/4p3/`; null for other namespaces and for versions before 4.0. */
export function ebInterfaceVersion(namespace: string | null): string | null {
  const version = /^http:\/\/www\.ebinterface\.at\/schema\/(\d+p\d+)\/$/.exec(namespace ?? '')?.[1];
  return version !== undefined && /^[4-9]p/.test(version) ? version : null;
}

/** UNCL 5305 categories that carry a reason for the missing tax (E exempt, AE reverse charge, K intra-community, G export, O outside scope, Z zero-rated). */
const EXEMPT_CATEGORIES = new Set(['E', 'AE', 'K', 'G', 'O', 'Z']);

function party(node: unknown) {
  const place = first(node, 'Address');
  const country = first(place, 'Country');
  return {
    name: str(place, 'Name'),
    vatId: str(node, 'VATIdentificationNumber'),
    taxNumber: null,
    email: str(place, 'Email'),
    address: address({
      line1: str(place, 'Street'),
      line2: null,
      postCode: str(place, 'ZIP'),
      city: str(place, 'Town'),
      countryCode: attr(country, 'CountryCode'),
    }),
  };
}

/** Sum of values; null when the list is empty or one value is missing. */
function sumOf(values: readonly (number | null)[]): number | null {
  if (values.length === 0 || values.some((v) => v === null)) return null;
  return values.reduce<number>((total, v) => total + (v ?? 0), 0);
}

export function readEbInterface(root: XNode, version: string, problems: Collector): Draft {
  const body = root['Invoice'];
  const money = (value: unknown, label: string): number | null => problems.money(textOf(value), label);
  const documentType = attr(body, 'DocumentType');
  const modern = !/^4p/.test(version);

  const lines = all(body, 'Details', 'ItemList', 'ListLineItem').map((line, index): ReadLine => {
    const descriptions = strs(line, 'Description');
    const quantity = first(line, 'Quantity');
    let category: string | null = null;
    let rateText: string | null;
    const taxItem = first(line, 'TaxItem');
    if (taxItem !== undefined) {
      const percent = first(taxItem, 'TaxPercent');
      category = attr(percent, 'TaxCategoryCode');
      rateText = textOf(percent);
    } else {
      // 4p0 calls it TaxRate, 4p1 to 4p3 VATRate; a line may carry a TaxExemption instead (no rate).
      rateText = str(line, 'VATRate') ?? str(line, 'TaxRate');
    }
    return {
      id: str(line, 'PositionNumber') ?? String(index + 1),
      name: descriptions[0] ?? null,
      description: descriptions.length > 1 ? descriptions.slice(1).join('\n') : null,
      quantity: problems.decimal(textOf(quantity), 'Line quantity'),
      unitCode: attr(quantity, 'Unit'),
      unitPrice: problems.decimal(str(line, 'UnitPrice'), 'Line unit price'),
      net: money(first(line, 'LineItemAmount'), 'Line total'),
      vatCategory: category,
      vatRateBp: problems.rate(rateText, 'Line VAT rate'),
    };
  });

  const tax = first(body, 'Tax');
  let vatBreakdown: ReadVatBreakdown[];
  if (modern) {
    vatBreakdown = all(tax, 'TaxItem').map((item) => {
      const percent = first(item, 'TaxPercent');
      const category = attr(percent, 'TaxCategoryCode');
      return {
        category,
        rateBp: problems.rate(textOf(percent), 'VAT breakdown rate'),
        basis: money(first(item, 'TaxableAmount'), 'VAT breakdown basis'),
        tax: money(first(item, 'TaxAmount'), 'VAT breakdown tax'),
        // 5p0 and later have no field for the reason of an exemption; the item comment is where it is written.
        exemptionReason: category !== null && EXEMPT_CATEGORIES.has(category) ? str(item, 'Comment') : null,
      };
    });
  } else {
    const vat = first(tax, 'VAT');
    const items = [...all(vat, 'VATItem'), ...all(vat, 'Item')];
    vatBreakdown = items.map((item) => ({
      category: null,
      rateBp: problems.rate(str(item, 'VATRate') ?? str(item, 'TaxRate'), 'VAT breakdown rate'),
      basis: money(first(item, 'TaxedAmount'), 'VAT breakdown basis'),
      tax: money(first(item, 'Amount'), 'VAT breakdown tax'),
      exemptionReason: str(item, 'TaxExemption'),
    }));
    // 4p0: one exemption for the whole invoice, without amounts.
    const whole = str(vat, 'TaxExemption');
    if (whole !== null) vatBreakdown.push({ category: null, rateBp: null, basis: null, tax: null, exemptionReason: whole });
  }

  const reductions = all(body, 'ReductionAndSurchargeDetails', 'Reduction');
  const surcharges = all(body, 'ReductionAndSurchargeDetails', 'Surcharge');

  // The format has no net and no VAT total of its own: both come from the breakdown.
  const totals: ReadTotals = {
    lineTotal: sumOf(lines.map((l) => l.net)),
    allowances: sumOf(reductions.map((r) => money(first(r, 'Amount'), 'Reduction amount'))),
    charges: sumOf(surcharges.map((s) => money(first(s, 'Amount'), 'Surcharge amount'))),
    net: sumOf(vatBreakdown.map((row) => row.basis)),
    // A breakdown row of rate 0 without a tax amount (categories E, O) carries no tax.
    tax: sumOf(vatBreakdown.map((row) => row.tax ?? (row.rateBp === 0 ? 0 : null))),
    gross: money(first(body, 'TotalGrossAmount'), 'Gross total'),
    prepaid: money(first(body, 'PrepaidAmount'), 'Prepaid amount'),
    rounding: money(first(body, 'RoundingAmount'), 'Rounding amount'),
    payable: money(first(body, 'PayableAmount'), 'Amount due'),
  };

  const delivery = first(body, 'Delivery');
  const from = problems.date(str(delivery, 'Period', 'FromDate'), 'Service period start');
  const to = problems.date(str(delivery, 'Period', 'ToDate'), 'Service period end');
  const bank = first(body, 'PaymentMethod', 'UniversalBankTransaction');
  const iban = all(bank, 'BeneficiaryAccount', 'IBAN').map(textOf).find((v) => v !== null) ?? null;

  return {
    syntax: 'ebinterface',
    specification: version,
    typeCode: documentType,
    creditNote: documentType === 'CreditMemo',
    number: str(body, 'InvoiceNumber'),
    issueDate: problems.date(str(body, 'InvoiceDate'), 'Issue date'),
    currency: attr(body, 'InvoiceCurrency'),
    seller: party(first(body, 'Biller')),
    buyer: (() => {
      const buyer = party(first(body, 'InvoiceRecipient'));
      return { name: buyer.name, vatId: buyer.vatId };
    })(),
    deliveryDate: problems.date(str(delivery, 'Date'), 'Delivery date'),
    servicePeriod: from !== null && to !== null ? { from, to } : null,
    dueDate: problems.date(str(body, 'PaymentConditions', 'DueDate'), 'Due date'),
    payment: {
      iban: iban === null ? null : iban.replace(/\s+/g, ''),
      reference: str(bank, 'PaymentReference'),
      terms: str(body, 'PaymentConditions', 'Comment'),
    },
    buyerReference: null,
    notes: [str(body, 'Comment'), str(body, 'Details', 'HeaderDescription'), str(body, 'Details', 'FooterDescription')].filter((v): v is string => v !== null),
    lines,
    vatBreakdown,
    totals,
  };
}

/** Whether the document carries taxes besides VAT (then net plus VAT is not the gross total). */
export function hasOtherTaxes(root: XNode): boolean {
  const body = root['Invoice'];
  return all(body, 'Tax', 'OtherTax').length + all(body, 'ReductionAndSurchargeDetails', 'OtherVATableTax').length > 0;
}
