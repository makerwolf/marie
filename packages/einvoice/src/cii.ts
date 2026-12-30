/**
 * Writes an invoice as UN/CEFACT Cross Industry Invoice XML in the EN 16931
 * profile, the syntax ZUGFeRD and Factur-X embed. Element order follows the
 * CII schema; do not reorder.
 */
import { computeTotals, formatAmount, formatQuantity, formatRate, type Invoice, type IsoDate, type Party } from './model.js';

/** The specification identifier (BT-24) of the EN 16931 profile. */
export const EN16931_GUIDELINE = 'urn:cen.eu:en16931:2017';

function escapeXml(text: string): string {
  // XML 1.0 forbids control characters other than tab (0x09), LF (0x0A), and CR (0x0D), plus 0xFFFE/0xFFFF.
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function el(name: string, content: string | undefined, attributes = ''): string {
  if (content === undefined || content === '') return '';
  return `<${name}${attributes}>${content}</${name}>`;
}

const text = (name: string, value: string | undefined, attributes = '') =>
  el(name, value === undefined ? undefined : escapeXml(value), attributes);

function date(value: IsoDate, prefix: 'udt' | 'qdt' = 'udt'): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new RangeError(`Not an ISO date: ${value}`);
  return `<${prefix}:DateTimeString format="102">${value.replace(/-/g, '')}</${prefix}:DateTimeString>`;
}

function party(name: string, p: Party): string {
  const address = p.electronicAddress ?? (p.email === undefined ? undefined : { address: p.email, scheme: 'EM' });
  return el(
    name,
    text('ram:ID', p.identifier) +
      text('ram:Name', p.name) +
      el(
        'ram:DefinedTradeContact',
        text('ram:PersonName', p.contact?.personName) +
          text('ram:DepartmentName', p.contact?.departmentName) +
          el('ram:TelephoneUniversalCommunication', text('ram:CompleteNumber', p.contact?.phone)) +
          el('ram:EmailURIUniversalCommunication', text('ram:URIID', p.contact?.email)),
      ) +
      el(
        'ram:PostalTradeAddress',
        text('ram:PostcodeCode', p.address.postCode) +
          text('ram:LineOne', p.address.line1) +
          text('ram:LineTwo', p.address.line2) +
          text('ram:CityName', p.address.city) +
          text('ram:CountryID', p.address.countryCode),
      ) +
      el('ram:URIUniversalCommunication', text('ram:URIID', address?.address, ` schemeID="${escapeXml(address?.scheme ?? 'EM')}"`)) +
      el('ram:SpecifiedTaxRegistration', text('ram:ID', p.vatId, ' schemeID="VA"')) +
      el('ram:SpecifiedTaxRegistration', text('ram:ID', p.taxNumber, ' schemeID="FC"')),
  );
}

export function writeCii(invoice: Invoice): string {
  const totals = computeTotals(invoice);
  const currency = escapeXml(invoice.currency);

  const lines = invoice.lines
    .map((line, index) =>
      el(
        'ram:IncludedSupplyChainTradeLineItem',
        el('ram:AssociatedDocumentLineDocument', text('ram:LineID', line.id)) +
          el('ram:SpecifiedTradeProduct', text('ram:Name', line.name) + text('ram:Description', line.description) + (line.properties ?? []).map((property) => el('ram:ApplicableProductCharacteristic', text('ram:Description', property.name) + text('ram:Value', property.value))).join('')) +
          el(
            'ram:SpecifiedLineTradeAgreement',
            el('ram:NetPriceProductTradePrice', el('ram:ChargeAmount', formatAmount(line.unitPrice))),
          ) +
          el(
            'ram:SpecifiedLineTradeDelivery',
            el('ram:BilledQuantity', formatQuantity(line.quantityMilli), ` unitCode="${escapeXml(line.unitCode)}"`),
          ) +
          el(
            'ram:SpecifiedLineTradeSettlement',
            el(
              'ram:ApplicableTradeTax',
              el('ram:TypeCode', 'VAT') +
                el('ram:CategoryCode', line.vatCategory) +
                el('ram:RateApplicablePercent', formatRate(line.vatRate)),
            ) +
              (line.allowance === undefined || line.allowance === 0
                ? ''
                : el(
                    'ram:SpecifiedTradeAllowanceCharge',
                    el('ram:ChargeIndicator', '<udt:Indicator>false</udt:Indicator>') +
                      el('ram:ActualAmount', formatAmount(line.allowance)) +
                      // UNCL 5189 code 95: discount.
                      el('ram:ReasonCode', '95') +
                      el('ram:Reason', 'Discount'),
                  )) +
              el(
                'ram:SpecifiedTradeSettlementLineMonetarySummation',
                el('ram:LineTotalAmount', formatAmount(totals.lineNets[index] ?? 0)),
              ),
          ),
      ),
    )
    .join('');

  const taxes = totals.vatBreakdown
    .map((group) =>
      el(
        'ram:ApplicableTradeTax',
        el('ram:CalculatedAmount', formatAmount(group.tax)) +
          el('ram:TypeCode', 'VAT') +
          text('ram:ExemptionReason', group.exemptionReason) +
          el('ram:BasisAmount', formatAmount(group.basis)) +
          el('ram:CategoryCode', group.category) +
          el('ram:RateApplicablePercent', formatRate(group.rate)),
      ),
    )
    .join('');

  // BG-20, in the order of the schema: indicator, percentage, base, amount, reason code, reason, category and rate.
  const allowances = (invoice.documentAllowances ?? [])
    .map((allowance) =>
      el(
        'ram:SpecifiedTradeAllowanceCharge',
        el('ram:ChargeIndicator', '<udt:Indicator>false</udt:Indicator>') +
          (allowance.percentBp === undefined ? '' : el('ram:CalculationPercent', formatRate(allowance.percentBp))) +
          (allowance.baseAmount === undefined ? '' : el('ram:BasisAmount', formatAmount(allowance.baseAmount))) +
          el('ram:ActualAmount', formatAmount(allowance.amount)) +
          // UNCL 5189 code 95: discount.
          el('ram:ReasonCode', '95') +
          text('ram:Reason', allowance.reason) +
          el('ram:CategoryTradeTax', el('ram:TypeCode', 'VAT') + el('ram:CategoryCode', allowance.vatCategory) + el('ram:RateApplicablePercent', formatRate(allowance.vatRate))),
      ),
    )
    .join('');

  const document =
    el(
      'rsm:ExchangedDocumentContext',
      el('ram:GuidelineSpecifiedDocumentContextParameter', el('ram:ID', EN16931_GUIDELINE)),
    ) +
    el(
      'rsm:ExchangedDocument',
      text('ram:ID', invoice.number) +
        el('ram:TypeCode', invoice.typeCode) +
        el('ram:IssueDateTime', date(invoice.issueDate)) +
        (invoice.notes ?? []).map((note) => el('ram:IncludedNote', text('ram:Content', note))).join(''),
    ) +
    el(
      'rsm:SupplyChainTradeTransaction',
      lines +
        el(
          'ram:ApplicableHeaderTradeAgreement',
          text('ram:BuyerReference', invoice.buyerReference) +
            party('ram:SellerTradeParty', invoice.seller) +
            party('ram:BuyerTradeParty', invoice.buyer),
        ) +
        // The element itself is mandatory in the syntax; without a delivery date it is empty (BT-72 is optional).
        // BR-IC-12: with a category K line the deliver-to country (BT-80) is mandatory. Known limit: MARIE's documents
        // have no delivery address of their own, so the buyer's country stands in; goods delivered to another country
        // than the buyer's seat cannot be expressed. Other documents are written as before (no ShipToTradeParty).
        (() => {
          const shipTo = invoice.lines.some((line) => line.vatCategory === 'K')
            ? el('ram:ShipToTradeParty', el('ram:PostalTradeAddress', text('ram:CountryID', invoice.buyer.address.countryCode)))
            : '';
          const event = invoice.deliveryDate === undefined ? '' : el('ram:ActualDeliverySupplyChainEvent', el('ram:OccurrenceDateTime', date(invoice.deliveryDate)));
          return shipTo + event === '' ? '<ram:ApplicableHeaderTradeDelivery/>' : el('ram:ApplicableHeaderTradeDelivery', shipTo + event);
        })() +
        el(
          'ram:ApplicableHeaderTradeSettlement',
          text('ram:PaymentReference', invoice.paymentReference) +
            el('ram:InvoiceCurrencyCode', currency) +
            (invoice.iban === undefined
              ? ''
              : el(
                  'ram:SpecifiedTradeSettlementPaymentMeans',
                  // 58 = SEPA credit transfer (UNCL 4461).
                  el('ram:TypeCode', '58') +
                    el('ram:PayeePartyCreditorFinancialAccount', text('ram:IBANID', invoice.iban.replace(/\s+/g, ''))),
                )) +
            taxes +
            (invoice.servicePeriod === undefined || invoice.servicePeriod.from === invoice.servicePeriod.to
              ? ''
              : el('ram:BillingSpecifiedPeriod', el('ram:StartDateTime', date(invoice.servicePeriod.from)) + el('ram:EndDateTime', date(invoice.servicePeriod.to)))) +
            allowances +
            el(
              'ram:SpecifiedTradePaymentTerms',
              text('ram:Description', invoice.paymentTerms) +
                (invoice.dueDate === undefined ? '' : el('ram:DueDateDateTime', date(invoice.dueDate))),
            ) +
            el(
              'ram:SpecifiedTradeSettlementHeaderMonetarySummation',
              el('ram:LineTotalAmount', formatAmount(totals.lineTotal)) +
                (invoice.documentAllowances === undefined || invoice.documentAllowances.length === 0 ? '' : el('ram:AllowanceTotalAmount', formatAmount(totals.allowanceTotal))) +
                el('ram:TaxBasisTotalAmount', formatAmount(totals.taxBasisTotal)) +
                el('ram:TaxTotalAmount', formatAmount(totals.taxTotal), ` currencyID="${currency}"`) +
                el('ram:GrandTotalAmount', formatAmount(totals.grandTotal)) +
                (invoice.prepaidAmount === undefined ? '' : el('ram:TotalPrepaidAmount', formatAmount(totals.prepaid))) +
                el('ram:DuePayableAmount', formatAmount(totals.duePayable)),
            ) +
            [...(invoice.precedingInvoice === undefined ? [] : [invoice.precedingInvoice]), ...(invoice.precedingInvoices ?? [])]
              .map((preceding) =>
                el(
                  'ram:InvoiceReferencedDocument',
                  text('ram:IssuerAssignedID', preceding.number) + el('ram:FormattedIssueDateTime', date(preceding.issueDate, 'qdt')),
                ),
              )
              .join(''),
        ),
    );

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<rsm:CrossIndustryInvoice' +
    ' xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"' +
    ' xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"' +
    ' xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100"' +
    ' xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100">' +
    document +
    '</rsm:CrossIndustryInvoice>\n'
  );
}
