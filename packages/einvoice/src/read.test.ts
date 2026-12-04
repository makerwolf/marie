import { deflateSync } from 'node:zlib';
import PDFDocument from 'pdfkit';
import { describe, expect, it } from 'vitest';
import { advanceDated, advanceNoTime, finalCovered, finalTwoAdvances } from '../samples/advance-final.js';
import { cancellation, discountedWithPeriod, domesticStandard, euReverseCharge, labelsDeAt, smallBusiness } from '../samples/invoices.js';
import { computeTotals, formatAmount, formatQuantity, readEInvoice, renderHybridInvoice, writeCii, type Invoice, type ReadInvoice } from './index.js';
import { verifyPdfEmbeddedFiles } from './pdf-streams.js';
import { MAX_EINVOICE_XML_BYTES, decodeXml, normalizeDecimal, scaleDecimal } from './read-xml.js';
import { MAX_ATTACHMENT_BYTES, readPdfAttachments } from './read-pdf.js';

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

async function readXml(xml: string): Promise<ReadInvoice> {
  const result = await readEInvoice(encode(xml), 'application/xml');
  if (!result.found) throw new Error('not recognised as an e-invoice');
  return result.invoice;
}

const withoutTrailingZeros = (minor: number): string => String(Number(formatAmount(minor)));

const roundTripSamples: Record<string, Invoice> = {
  domesticStandard,
  euReverseCharge,
  smallBusiness,
  discountedWithPeriod,
  cancellation,
  advanceDated,
  advanceNoTime,
  finalTwoAdvances: finalTwoAdvances.invoice,
  finalCovered: finalCovered.invoice,
};

function expectMatches(read: ReadInvoice, invoice: Invoice): void {
  const totals = computeTotals(invoice);
  expect(read.syntax).toBe('cii');
  expect(read.specification).toBe('urn:cen.eu:en16931:2017');
  expect(read.typeCode).toBe(invoice.typeCode);
  expect(read.creditNote).toBe(invoice.typeCode === '381');
  expect(read.number).toBe(invoice.number);
  expect(read.issueDate).toBe(invoice.issueDate);
  expect(read.currency).toBe(invoice.currency);
  expect(read.seller).toEqual({
    name: invoice.seller.name,
    vatId: invoice.seller.vatId ?? null,
    taxNumber: invoice.seller.taxNumber ?? null,
    email: invoice.seller.email ?? null,
    address: {
      line1: invoice.seller.address.line1,
      line2: invoice.seller.address.line2 ?? null,
      postCode: invoice.seller.address.postCode,
      city: invoice.seller.address.city,
      countryCode: invoice.seller.address.countryCode,
    },
  });
  expect(read.buyer).toEqual({ name: invoice.buyer.name, vatId: invoice.buyer.vatId ?? null });
  expect(read.deliveryDate).toBe(invoice.deliveryDate ?? null);
  const period = invoice.servicePeriod;
  expect(read.servicePeriod).toEqual(period === undefined || period.from === period.to ? null : period);
  expect(read.dueDate).toBe(invoice.dueDate ?? null);
  expect(read.payment).toEqual({
    iban: invoice.iban === undefined ? null : invoice.iban.replace(/\s+/g, ''),
    reference: invoice.paymentReference ?? null,
    terms: invoice.paymentTerms ?? null,
  });
  expect(read.buyerReference).toBe(invoice.buyerReference ?? null);
  expect(read.notes).toEqual(invoice.notes ?? []);
  expect(read.lines.map((line) => line.net)).toEqual(totals.lineNets);
  expect(read.lines.map((line) => line.quantity)).toEqual(invoice.lines.map((line) => formatQuantity(line.quantityMilli)));
  expect(read.lines.map((line) => line.unitPrice)).toEqual(invoice.lines.map((line) => withoutTrailingZeros(line.unitPrice)));
  expect(read.lines.map((line) => [line.id, line.name, line.unitCode, line.vatCategory, line.vatRateBp])).toEqual(
    invoice.lines.map((line) => [line.id, line.name, line.unitCode, line.vatCategory, line.vatRate]),
  );
  expect(read.vatBreakdown).toEqual(
    totals.vatBreakdown.map((row) => ({ category: row.category, rateBp: row.rate, basis: row.basis, tax: row.tax, exemptionReason: row.exemptionReason ?? null })),
  );
  expect(read.totals).toEqual({
    lineTotal: totals.lineTotal,
    allowances: null,
    charges: null,
    net: totals.taxBasisTotal,
    tax: totals.taxTotal,
    gross: totals.grandTotal,
    prepaid: invoice.prepaidAmount === undefined ? null : totals.prepaid,
    rounding: null,
    payable: totals.duePayable,
  });
  expect(read.problems).toEqual([]);
}

describe('round trip through our own writer', () => {
  for (const [name, invoice] of Object.entries(roundTripSamples)) {
    it(`reads the CII of ${name}`, async () => {
      const read = await readXml(writeCii(invoice));
      expect(read.container).toBe('xml');
      expect(read.attachmentName).toBeNull();
      expectMatches(read, invoice);
    });
  }

  for (const [name, invoice] of Object.entries(roundTripSamples)) {
    it(`reads the hybrid PDF of ${name}`, async () => {
      const pdf = await renderHybridInvoice(invoice, { labels: labelsDeAt, createdAt: new Date('2026-11-25T12:00:00Z'), producer: 'test' });
      const result = await readEInvoice(pdf, 'application/pdf');
      if (!result.found) throw new Error('no e-invoice found in the PDF');
      expect(result.invoice.container).toBe('pdf');
      expect(result.invoice.attachmentName).toBe('factur-x.xml');
      expectMatches(result.invoice, invoice);
    });
  }

  it('is JSON-serialisable without loss and has no undefined', async () => {
    const read = await readXml(writeCii(domesticStandard));
    expect(JSON.parse(JSON.stringify(read))).toEqual(read);
  });
});

const UBL_BODY = (opts: { root: 'Invoice' | 'CreditNote'; typeCode: string; taxTotal: string; payable: string }): string => {
  const credit = opts.root === 'CreditNote';
  const ns = credit ? 'urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2' : 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2';
  return `<?xml version="1.0" encoding="UTF-8"?>
<${opts.root} xmlns="${ns}" xmlns:c="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:b="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <b:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</b:CustomizationID>
  <b:ID>UBL-1</b:ID>
  <b:IssueDate>2026-05-04</b:IssueDate>
  ${credit ? '' : '<b:DueDate>2026-05-18</b:DueDate>'}
  <b:${credit ? 'CreditNoteTypeCode' : 'InvoiceTypeCode'}>${opts.typeCode}</b:${credit ? 'CreditNoteTypeCode' : 'InvoiceTypeCode'}>
  <b:Note>#ADU#Ein Hinweis</b:Note>
  <b:DocumentCurrencyCode>EUR</b:DocumentCurrencyCode>
  <b:BuyerReference>LW-99</b:BuyerReference>
  <c:InvoicePeriod><b:StartDate>2026-04-01</b:StartDate><b:EndDate>2026-04-30</b:EndDate></c:InvoicePeriod>
  <c:AccountingSupplierParty><c:Party>
    <b:EndpointID schemeID="EM">info@alpha.example</b:EndpointID>
    <c:PartyName><b:Name>Alpha Handelsname</b:Name></c:PartyName>
    <c:PostalAddress><b:StreetName>Alphagasse 1</b:StreetName><b:AdditionalStreetName>Hof 2</b:AdditionalStreetName><b:CityName>Graz</b:CityName><b:PostalZone>8010</b:PostalZone><c:Country><b:IdentificationCode>AT</b:IdentificationCode></c:Country></c:PostalAddress>
    <c:PartyTaxScheme><b:CompanyID>ATU11111111</b:CompanyID><c:TaxScheme><b:ID>VAT</b:ID></c:TaxScheme></c:PartyTaxScheme>
    <c:PartyTaxScheme><b:CompanyID>12 345/6789</b:CompanyID><c:TaxScheme><b:ID>TAX</b:ID></c:TaxScheme></c:PartyTaxScheme>
    <c:PartyLegalEntity><b:RegistrationName>Alpha Testfirma GmbH</b:RegistrationName></c:PartyLegalEntity>
  </c:Party></c:AccountingSupplierParty>
  <c:AccountingCustomerParty><c:Party>
    <c:PartyTaxScheme><b:CompanyID>ATU22222222</b:CompanyID><c:TaxScheme><b:ID>VAT</b:ID></c:TaxScheme></c:PartyTaxScheme>
    <c:PartyLegalEntity><b:RegistrationName>Beta Kundin e.U.</b:RegistrationName></c:PartyLegalEntity>
  </c:Party></c:AccountingCustomerParty>
  <c:PaymentMeans><b:PaymentMeansCode>58</b:PaymentMeansCode>${credit ? '<b:PaymentDueDate>2026-05-19</b:PaymentDueDate>' : ''}<b:PaymentID>REF-77</b:PaymentID><c:PayeeFinancialAccount><b:ID>AT61 1904 3002 3457 3201</b:ID></c:PayeeFinancialAccount></c:PaymentMeans>
  <c:PaymentTerms><b:Note>14 Tage netto</b:Note></c:PaymentTerms>
  <c:TaxTotal>
    <b:TaxAmount currencyID="EUR">${opts.taxTotal}</b:TaxAmount>
    <c:TaxSubtotal><b:TaxableAmount currencyID="EUR">200.00</b:TaxableAmount><b:TaxAmount currencyID="EUR">40.00</b:TaxAmount><c:TaxCategory><b:ID>S</b:ID><b:Percent>20</b:Percent><c:TaxScheme><b:ID>VAT</b:ID></c:TaxScheme></c:TaxCategory></c:TaxSubtotal>
  </c:TaxTotal>
  <c:LegalMonetaryTotal>
    <b:LineExtensionAmount currencyID="EUR">200.00</b:LineExtensionAmount>
    <b:TaxExclusiveAmount currencyID="EUR">200.00</b:TaxExclusiveAmount>
    <b:TaxInclusiveAmount currencyID="EUR">240.00</b:TaxInclusiveAmount>
    <b:PayableAmount currencyID="EUR">${opts.payable}</b:PayableAmount>
  </c:LegalMonetaryTotal>
  <c:${credit ? 'CreditNoteLine' : 'InvoiceLine'}>
    <b:ID>1</b:ID>
    <b:${credit ? 'CreditedQuantity' : 'InvoicedQuantity'} unitCode="HUR">2.5</b:${credit ? 'CreditedQuantity' : 'InvoicedQuantity'}>
    <b:LineExtensionAmount currencyID="EUR">200.00</b:LineExtensionAmount>
    <c:Item><b:Description>Beratung, Teil 1</b:Description><b:Name>Beratung</b:Name><c:ClassifiedTaxCategory><b:ID>S</b:ID><b:Percent>20</b:Percent><c:TaxScheme><b:ID>VAT</b:ID></c:TaxScheme></c:ClassifiedTaxCategory></c:Item>
    <c:Price><b:PriceAmount currencyID="EUR">80.00</b:PriceAmount></c:Price>
  </c:${credit ? 'CreditNoteLine' : 'InvoiceLine'}>
</${opts.root}>`;
};

describe('UBL', () => {
  it('reads an Invoice', async () => {
    const read = await readXml(UBL_BODY({ root: 'Invoice', typeCode: '380', taxTotal: '40.00', payable: '240.00' }));
    expect(read).toMatchObject({
      syntax: 'ubl',
      specification: 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0',
      container: 'xml',
      typeCode: '380',
      creditNote: false,
      number: 'UBL-1',
      issueDate: '2026-05-04',
      currency: 'EUR',
      dueDate: '2026-05-18',
      servicePeriod: { from: '2026-04-01', to: '2026-04-30' },
      deliveryDate: null,
      buyerReference: 'LW-99',
      notes: ['#ADU#Ein Hinweis'],
      payment: { iban: 'AT611904300234573201', reference: 'REF-77', terms: '14 Tage netto' },
      buyer: { name: 'Beta Kundin e.U.', vatId: 'ATU22222222' },
      seller: {
        name: 'Alpha Testfirma GmbH',
        vatId: 'ATU11111111',
        taxNumber: '12 345/6789',
        email: 'info@alpha.example',
        address: { line1: 'Alphagasse 1', line2: 'Hof 2', postCode: '8010', city: 'Graz', countryCode: 'AT' },
      },
      lines: [{ id: '1', name: 'Beratung', description: 'Beratung, Teil 1', quantity: '2.5', unitCode: 'HUR', unitPrice: '80', net: 20000, vatCategory: 'S', vatRateBp: 2000 }],
      vatBreakdown: [{ category: 'S', rateBp: 2000, basis: 20000, tax: 4000, exemptionReason: null }],
      totals: { lineTotal: 20000, net: 20000, tax: 4000, gross: 24000, payable: 24000, allowances: null, charges: null, prepaid: null, rounding: null },
      problems: [],
    });
  });

  it('reads a CreditNote by its root, with the due date of the payment means', async () => {
    const read = await readXml(UBL_BODY({ root: 'CreditNote', typeCode: '381', taxTotal: '40.00', payable: '240.00' }));
    expect(read.syntax).toBe('ubl');
    expect(read.creditNote).toBe(true);
    expect(read.typeCode).toBe('381');
    expect(read.dueDate).toBe('2026-05-19');
    expect(read.lines[0]).toMatchObject({ quantity: '2.5', unitCode: 'HUR', net: 20000 });
  });

  it('treats a CreditNote root as a credit note even without a type code of 381', async () => {
    const read = await readXml(UBL_BODY({ root: 'CreditNote', typeCode: '380', taxTotal: '40.00', payable: '240.00' }));
    expect(read.creditNote).toBe(true);
  });
});

const CII_BODY = (opts: { lineTotal: string; basis: string; tax: string; taxTotal: string; gross: string }): string => `<?xml version="1.0" encoding="UTF-8"?>
<CrossIndustryInvoice xmlns="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:a="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:u="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <ExchangedDocumentContext><a:GuidelineSpecifiedDocumentContextParameter><a:ID>urn:cen.eu:en16931:2017</a:ID></a:GuidelineSpecifiedDocumentContextParameter></ExchangedDocumentContext>
  <ExchangedDocument><a:ID>CII-9</a:ID><a:TypeCode>380</a:TypeCode><a:IssueDateTime><u:DateTimeString format="102">20260610</u:DateTimeString></a:IssueDateTime><a:IncludedNote><a:Content>Notiz eins</a:Content></a:IncludedNote></ExchangedDocument>
  <SupplyChainTradeTransaction>
    <a:IncludedSupplyChainTradeLineItem>
      <a:AssociatedDocumentLineDocument><a:LineID>1</a:LineID></a:AssociatedDocumentLineDocument>
      <a:SpecifiedTradeProduct><a:Name>Schrauben</a:Name></a:SpecifiedTradeProduct>
      <a:SpecifiedLineTradeAgreement><a:NetPriceProductTradePrice><a:ChargeAmount>0.0333</a:ChargeAmount></a:NetPriceProductTradePrice></a:SpecifiedLineTradeAgreement>
      <a:SpecifiedLineTradeDelivery><a:BilledQuantity unitCode="C62">3000</a:BilledQuantity></a:SpecifiedLineTradeDelivery>
      <a:SpecifiedLineTradeSettlement>
        <a:ApplicableTradeTax><a:TypeCode>VAT</a:TypeCode><a:CategoryCode>S</a:CategoryCode><a:RateApplicablePercent>20.00</a:RateApplicablePercent></a:ApplicableTradeTax>
        <a:SpecifiedTradeSettlementLineMonetarySummation><a:LineTotalAmount>${opts.lineTotal}</a:LineTotalAmount></a:SpecifiedTradeSettlementLineMonetarySummation>
      </a:SpecifiedLineTradeSettlement>
    </a:IncludedSupplyChainTradeLineItem>
    <a:ApplicableHeaderTradeAgreement>
      <a:SellerTradeParty><a:Name>Gamma Handel GmbH</a:Name><a:PostalTradeAddress><a:PostcodeCode>1030</a:PostcodeCode><a:LineOne>Gammastraße 3</a:LineOne><a:CityName>Wien</a:CityName><a:CountryID>AT</a:CountryID></a:PostalTradeAddress><a:SpecifiedTaxRegistration><a:ID schemeID="VA">ATU33333333</a:ID></a:SpecifiedTaxRegistration></a:SellerTradeParty>
      <a:BuyerTradeParty><a:Name>Delta Käufer e.U.</a:Name></a:BuyerTradeParty>
    </a:ApplicableHeaderTradeAgreement>
    <a:ApplicableHeaderTradeDelivery><a:ActualDeliverySupplyChainEvent><a:OccurrenceDateTime><u:DateTimeString format="102">20260608</u:DateTimeString></a:OccurrenceDateTime></a:ActualDeliverySupplyChainEvent></a:ApplicableHeaderTradeDelivery>
    <a:ApplicableHeaderTradeSettlement>
      <a:InvoiceCurrencyCode>EUR</a:InvoiceCurrencyCode>
      <a:ApplicableTradeTax><a:CalculatedAmount>${opts.tax}</a:CalculatedAmount><a:TypeCode>VAT</a:TypeCode><a:BasisAmount>${opts.basis}</a:BasisAmount><a:CategoryCode>S</a:CategoryCode><a:RateApplicablePercent>20.00</a:RateApplicablePercent></a:ApplicableTradeTax>
      <a:SpecifiedTradeSettlementHeaderMonetarySummation>
        <a:LineTotalAmount>${opts.lineTotal}</a:LineTotalAmount><a:TaxBasisTotalAmount>${opts.basis}</a:TaxBasisTotalAmount>
        <a:TaxTotalAmount currencyID="EUR">${opts.taxTotal}</a:TaxTotalAmount><a:GrandTotalAmount>${opts.gross}</a:GrandTotalAmount><a:DuePayableAmount>${opts.gross}</a:DuePayableAmount>
      </a:SpecifiedTradeSettlementHeaderMonetarySummation>
    </a:ApplicableHeaderTradeSettlement>
  </SupplyChainTradeTransaction>
</CrossIndustryInvoice>`;

describe('CII with another set of prefixes', () => {
  it('reads a file whose root has no prefix and whose other namespaces are a: and u:', async () => {
    const read = await readXml(CII_BODY({ lineTotal: '99.90', basis: '99.90', tax: '19.98', taxTotal: '19.98', gross: '119.88' }));
    expect(read).toMatchObject({
      syntax: 'cii',
      number: 'CII-9',
      issueDate: '2026-06-10',
      deliveryDate: '2026-06-08',
      notes: ['Notiz eins'],
      seller: { name: 'Gamma Handel GmbH', vatId: 'ATU33333333', address: { line1: 'Gammastraße 3', city: 'Wien', countryCode: 'AT' } },
      buyer: { name: 'Delta Käufer e.U.', vatId: null },
      // The unit price has four places: it stays a decimal string.
      lines: [{ quantity: '3000', unitPrice: '0.0333', net: 9990, vatRateBp: 2000 }],
      totals: { net: 9990, tax: 1998, gross: 11988 },
      problems: [],
    });
  });

  it('does not round an amount with three decimals: the field is null and a problem says so', async () => {
    const read = await readXml(CII_BODY({ lineTotal: '99.905', basis: '99.90', tax: '19.98', taxTotal: '19.98', gross: '119.88' }));
    expect(read.lines[0]?.net).toBeNull();
    expect(read.totals.lineTotal).toBeNull();
    expect(read.totals.net).toBe(9990);
    expect(read.problems.map((p) => p.code)).toContain('amount_precision');
    // A trailing zero beyond two places is no precision problem.
    const zero = await readXml(CII_BODY({ lineTotal: '99.900', basis: '99.90', tax: '19.98', taxTotal: '19.98', gross: '119.88' }));
    expect(zero.problems).toEqual([]);
  });

  it('reports a VAT breakdown that disagrees with the totals', async () => {
    const read = await readXml(CII_BODY({ lineTotal: '99.90', basis: '99.90', tax: '25.00', taxTotal: '19.98', gross: '119.88' }));
    expect(read.problems.map((p) => p.code)).toEqual(['breakdown_differs_from_totals']);
  });

  it('allows a difference of one minor unit per breakdown row and rejects two', async () => {
    const ok = await readXml(CII_BODY({ lineTotal: '99.90', basis: '99.90', tax: '19.99', taxTotal: '19.98', gross: '119.88' }));
    expect(ok.problems).toEqual([]);
    const tooFar = await readXml(CII_BODY({ lineTotal: '99.90', basis: '99.90', tax: '20.00', taxTotal: '19.98', gross: '119.88' }));
    expect(tooFar.problems.map((p) => p.code)).toEqual(['breakdown_differs_from_totals']);
  });

  it('requires net plus tax to equal gross with zero tolerance (EN 16931 BR-CO-15)', async () => {
    const exact = await readXml(CII_BODY({ lineTotal: '99.90', basis: '99.90', tax: '19.98', taxTotal: '19.98', gross: '119.88' }));
    expect(exact.problems).toEqual([]);

    const plusOne = await readXml(CII_BODY({ lineTotal: '99.90', basis: '99.90', tax: '19.98', taxTotal: '19.98', gross: '119.89' }));
    expect(plusOne.problems.map((p) => p.code)).toEqual(['gross_differs']);

    const minusOne = await readXml(CII_BODY({ lineTotal: '99.90', basis: '99.90', tax: '19.98', taxTotal: '19.98', gross: '119.87' }));
    expect(minusOne.problems.map((p) => p.code)).toEqual(['gross_differs']);

    // Even with two VAT breakdown rows (breakdown tolerance 2), gross = net + tax stays exact.
    const twoRatesXml = CII_BODY({ lineTotal: '99.90', basis: '99.90', tax: '19.98', taxTotal: '19.98', gross: '119.89' }).replace(
      '<a:ApplicableTradeTax>',
      '<a:ApplicableTradeTax><a:CalculatedAmount>0.00</a:CalculatedAmount><a:TypeCode>VAT</a:TypeCode><a:BasisAmount>0.00</a:BasisAmount><a:CategoryCode>E</a:CategoryCode><a:RateApplicablePercent>0</a:RateApplicablePercent></a:ApplicableTradeTax><a:ApplicableTradeTax>',
    );
    const twoRates = await readXml(twoRatesXml);
    expect(twoRates.problems.map((p) => p.code)).toEqual(['gross_differs']);
  });

  it('reports a gross total that is not net plus tax', async () => {
    const read = await readXml(CII_BODY({ lineTotal: '99.90', basis: '99.90', tax: '19.98', taxTotal: '19.98', gross: '130.00' }));
    expect(read.problems.map((p) => p.code)).toEqual(['gross_differs']);
  });
});

const EB_ADDRESS = (name: string, extra = ''): string => `<Address><Name>${name}</Name><Street>Teststraße 1</Street><Town>Linz</Town><ZIP>4020</ZIP><Country CountryCode="AT">Österreich</Country>${extra}</Address>`;

describe('ebInterface', () => {
  it('reads 4p3 (Tax/VAT/VATItem, namespace-qualified attributes)', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="http://www.ebinterface.at/schema/4p3/" xmlns:n1="http://www.ebinterface.at/schema/4p3/" n1:GeneratingSystem="Test" n1:DocumentType="Invoice" n1:InvoiceCurrency="EUR">
  <InvoiceNumber>EB43-1</InvoiceNumber><InvoiceDate>2016-03-01</InvoiceDate>
  <Delivery><Date>2016-02-28</Date></Delivery>
  <Biller><VATIdentificationNumber>ATU44444444</VATIdentificationNumber>${EB_ADDRESS('Epsilon Test GmbH', '<Email>epsilon@test.example</Email>')}</Biller>
  <InvoiceRecipient><VATIdentificationNumber>ATU55555555</VATIdentificationNumber>${EB_ADDRESS('Zeta Test OG')}</InvoiceRecipient>
  <Details><ItemList>
    <ListLineItem><PositionNumber>1</PositionNumber><Description>Arbeit</Description><Quantity n1:Unit="HUR">4.00</Quantity><UnitPrice>50.00</UnitPrice><VATRate n1:TaxCode="AT022">20</VATRate><LineItemAmount>200.00</LineItemAmount></ListLineItem>
    <ListLineItem><PositionNumber>2</PositionNumber><Description>Befreit</Description><Quantity n1:Unit="C62">1</Quantity><UnitPrice>10.00</UnitPrice><TaxExemption n1:TaxExemptionCode="S69">Steuerfrei</TaxExemption><LineItemAmount>10.00</LineItemAmount></ListLineItem>
  </ItemList></Details>
  <Tax><VAT>
    <VATItem><TaxedAmount>200.00</TaxedAmount><VATRate n1:TaxCode="AT022">20</VATRate><Amount>40.00</Amount></VATItem>
    <VATItem><TaxedAmount>10.00</TaxedAmount><TaxExemption n1:TaxExemptionCode="S69">Steuerfrei</TaxExemption><Amount>0.00</Amount></VATItem>
  </VAT></Tax>
  <TotalGrossAmount>250.00</TotalGrossAmount><PayableAmount>250.00</PayableAmount>
  <PaymentMethod><UniversalBankTransaction><BeneficiaryAccount><IBAN>AT611904300234573201</IBAN></BeneficiaryAccount><PaymentReference>EB43-1</PaymentReference></UniversalBankTransaction></PaymentMethod>
  <PaymentConditions><DueDate>2016-03-15</DueDate><Comment>Zahlbar in 14 Tagen</Comment></PaymentConditions>
</Invoice>`;
    const read = await readXml(xml);
    expect(read).toMatchObject({
      syntax: 'ebinterface',
      specification: '4p3',
      typeCode: 'Invoice',
      creditNote: false,
      number: 'EB43-1',
      issueDate: '2016-03-01',
      currency: 'EUR',
      deliveryDate: '2016-02-28',
      dueDate: '2016-03-15',
      seller: { name: 'Epsilon Test GmbH', vatId: 'ATU44444444', email: 'epsilon@test.example', address: { line1: 'Teststraße 1', city: 'Linz', postCode: '4020', countryCode: 'AT' } },
      buyer: { name: 'Zeta Test OG', vatId: 'ATU55555555' },
      payment: { iban: 'AT611904300234573201', reference: 'EB43-1', terms: 'Zahlbar in 14 Tagen' },
      lines: [
        { id: '1', name: 'Arbeit', quantity: '4', unitCode: 'HUR', unitPrice: '50', net: 20000, vatRateBp: 2000 },
        { id: '2', name: 'Befreit', net: 1000, vatRateBp: null },
      ],
      vatBreakdown: [
        { rateBp: 2000, basis: 20000, tax: 4000, exemptionReason: null },
        { rateBp: null, basis: 1000, tax: 0, exemptionReason: 'Steuerfrei' },
      ],
      totals: { lineTotal: 21000, net: 21000, tax: 4000, gross: 25000, payable: 25000 },
      problems: [],
    });
  });

  it('reads 5p0 (Tax/TaxItem with a category code, prepaid amount)', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="http://www.ebinterface.at/schema/5p0/" GeneratingSystem="Test" DocumentType="Invoice" InvoiceCurrency="EUR">
  <InvoiceNumber>EB50-1</InvoiceNumber><InvoiceDate>2019-05-02</InvoiceDate>
  <Delivery><Period><FromDate>2019-04-01</FromDate><ToDate>2019-04-30</ToDate></Period></Delivery>
  <Biller><VATIdentificationNumber>ATU44444444</VATIdentificationNumber>${EB_ADDRESS('Epsilon Test GmbH')}</Biller>
  <InvoiceRecipient><VATIdentificationNumber>ATU55555555</VATIdentificationNumber>${EB_ADDRESS('Zeta Test OG')}</InvoiceRecipient>
  <Details><ItemList>
    <ListLineItem><Description>Dienst</Description><Quantity Unit="C62">1</Quantity><UnitPrice>100.00</UnitPrice><TaxItem><TaxableAmount>100.00</TaxableAmount><TaxPercent TaxCategoryCode="S">20</TaxPercent><TaxAmount>20.00</TaxAmount></TaxItem><LineItemAmount>100.00</LineItemAmount></ListLineItem>
    <ListLineItem><Description>Exportteil</Description><Quantity Unit="C62">1</Quantity><UnitPrice>50.00</UnitPrice><TaxItem><TaxableAmount>50.00</TaxableAmount><TaxPercent TaxCategoryCode="E">0</TaxPercent></TaxItem><LineItemAmount>50.00</LineItemAmount></ListLineItem>
  </ItemList></Details>
  <Tax>
    <TaxItem><TaxableAmount>100.00</TaxableAmount><TaxPercent TaxCategoryCode="S">20</TaxPercent><TaxAmount>20.00</TaxAmount></TaxItem>
    <TaxItem><TaxableAmount>50.00</TaxableAmount><TaxPercent TaxCategoryCode="E">0</TaxPercent><Comment>Befreit nach Paragraf 6</Comment></TaxItem>
  </Tax>
  <TotalGrossAmount>170.00</TotalGrossAmount><PrepaidAmount>50.00</PrepaidAmount><PayableAmount>120.00</PayableAmount>
</Invoice>`;
    const read = await readXml(xml);
    expect(read).toMatchObject({
      specification: '5p0',
      deliveryDate: null,
      servicePeriod: { from: '2019-04-01', to: '2019-04-30' },
      lines: [
        { id: '1', vatCategory: 'S', vatRateBp: 2000 },
        { id: '2', vatCategory: 'E', vatRateBp: 0 },
      ],
      vatBreakdown: [
        { category: 'S', rateBp: 2000, basis: 10000, tax: 2000, exemptionReason: null },
        { category: 'E', rateBp: 0, basis: 5000, tax: null, exemptionReason: 'Befreit nach Paragraf 6' },
      ],
      totals: { lineTotal: 15000, net: 15000, tax: 2000, gross: 17000, prepaid: 5000, payable: 12000 },
      problems: [],
    });
  });

  it('reads 6p1 with a prefix, a credit memo and a gross total that does not add up', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<eb:Invoice xmlns:eb="http://www.ebinterface.at/schema/6p1/" eb:GeneratingSystem="Test" eb:DocumentType="CreditMemo" eb:InvoiceCurrency="EUR">
  <eb:InvoiceNumber>EB61-1</eb:InvoiceNumber><eb:InvoiceDate>2022-07-01</eb:InvoiceDate>
  <eb:Biller><eb:VATIdentificationNumber>ATU44444444</eb:VATIdentificationNumber>${EB_ADDRESS('Epsilon Test GmbH').replace(/<(\/?)([A-Za-z]+)/g, '<$1eb:$2')}</eb:Biller>
  <eb:InvoiceRecipient>${EB_ADDRESS('Zeta Test OG').replace(/<(\/?)([A-Za-z]+)/g, '<$1eb:$2')}</eb:InvoiceRecipient>
  <eb:Details><eb:ItemList><eb:ListLineItem><eb:Description>Gutschrift</eb:Description><eb:Quantity eb:Unit="C62">2</eb:Quantity><eb:UnitPrice>25.00</eb:UnitPrice><eb:TaxItem><eb:TaxableAmount>50.00</eb:TaxableAmount><eb:TaxPercent eb:TaxCategoryCode="S">20</eb:TaxPercent><eb:TaxAmount>10.00</eb:TaxAmount></eb:TaxItem><eb:LineItemAmount>50.00</eb:LineItemAmount></eb:ListLineItem></eb:ItemList></eb:Details>
  <eb:Tax><eb:TaxItem><eb:TaxableAmount>50.00</eb:TaxableAmount><eb:TaxPercent eb:TaxCategoryCode="S">20</eb:TaxPercent><eb:TaxAmount>10.00</eb:TaxAmount></eb:TaxItem></eb:Tax>
  <eb:TotalGrossAmount>75.00</eb:TotalGrossAmount><eb:PayableAmount>75.00</eb:PayableAmount>
</eb:Invoice>`;
    const read = await readXml(xml);
    expect(read).toMatchObject({ specification: '6p1', typeCode: 'CreditMemo', creditNote: true, number: 'EB61-1', totals: { net: 5000, tax: 1000, gross: 7500 } });
    expect(read.seller.name).toBe('Epsilon Test GmbH');
    expect(read.problems.map((p) => p.code)).toEqual(['gross_differs']);
  });

  it('does not read ebInterface 3.x', async () => {
    const xml = '<Invoice xmlns="http://www.ebinterface.at/schema/3p0/"><InvoiceNumber>X</InvoiceNumber></Invoice>';
    expect(await readEInvoice(encode(xml), 'application/xml')).toEqual({ found: false });
  });
});

describe('files that are no e-invoice', () => {
  it('refuses a document type declaration and an entity definition', async () => {
    const dtd = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>\n${CII_BODY({ lineTotal: '99.90', basis: '99.90', tax: '19.98', taxTotal: '19.98', gross: '119.88' }).replace(/^<\?xml[^>]*>\n/, '')}`;
    expect(await readEInvoice(encode(dtd), 'application/xml')).toEqual({ found: false });
    const entity = CII_BODY({ lineTotal: '99.90', basis: '99.90', tax: '19.98', taxTotal: '19.98', gross: '119.88' }).replace('<ExchangedDocumentContext>', '<!ENTITY a "b"><ExchangedDocumentContext>');
    expect(await readEInvoice(encode(entity), 'application/xml')).toEqual({ found: false });
  });

  it('answers found: false for bytes that are not XML', async () => {
    expect(await readEInvoice(encode('hello, this is not xml'), 'text/plain')).toEqual({ found: false });
    expect(await readEInvoice(new Uint8Array([0, 1, 2, 255, 254, 3]), 'application/octet-stream')).toEqual({ found: false });
    expect(await readEInvoice(new Uint8Array(0), 'application/xml')).toEqual({ found: false });
  });

  it('answers found: false for broken XML and for XML of another kind', async () => {
    expect(await readEInvoice(encode('<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"><cbc:ID>'), 'application/xml')).toEqual({ found: false });
    expect(await readEInvoice(encode('<note><to>x</to></note>'), 'application/xml')).toEqual({ found: false });
    // The right element name in the wrong namespace is not an e-invoice.
    expect(await readEInvoice(encode('<CrossIndustryInvoice xmlns="urn:example"/>'), 'application/xml')).toEqual({ found: false });
  });

  it('answers found: false for a PDF without an attachment and for a broken PDF', async () => {
    const doc = new PDFDocument({ size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    const done = new Promise<void>((resolve) => doc.on('end', () => resolve()));
    doc.text('A plain letter.');
    doc.end();
    await done;
    expect(await readEInvoice(new Uint8Array(Buffer.concat(chunks)), 'application/pdf')).toEqual({ found: false });
    expect(await readEInvoice(encode('%PDF-1.7\nthis is not a pdf'), 'application/pdf')).toEqual({ found: false });
  });

  it('answers found: false for an image', async () => {
    expect(await readEInvoice(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), 'image/png')).toEqual({ found: false });
  });
});

describe('PDF attachments', () => {
  async function pdfWith(files: readonly { name: string; content: string }[]): Promise<Uint8Array> {
    const doc = new PDFDocument({ size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    const done = new Promise<void>((resolve) => doc.on('end', () => resolve()));
    for (const file of files) doc.file(Buffer.from(file.content, 'utf8'), { name: file.name, type: 'text/xml' });
    doc.text('Cover page.');
    doc.end();
    await done;
    return new Uint8Array(Buffer.concat(chunks));
  }

  it('takes the first attachment that is a known e-invoice syntax, whatever its name', async () => {
    const ubl = UBL_BODY({ root: 'Invoice', typeCode: '380', taxTotal: '40.00', payable: '240.00' });
    const pdf = await pdfWith([
      { name: 'order.xml', content: '<order><id>1</id></order>' },
      { name: 'details.xml', content: ubl },
    ]);
    const result = await readEInvoice(pdf, 'application/pdf');
    expect(result.found && [result.invoice.container, result.invoice.attachmentName, result.invoice.syntax, result.invoice.number]).toEqual(['pdf', 'details.xml', 'ubl', 'UBL-1']);
  });

  it('looks at factur-x.xml before other files', async () => {
    const ubl = UBL_BODY({ root: 'Invoice', typeCode: '380', taxTotal: '40.00', payable: '240.00' });
    const cii = CII_BODY({ lineTotal: '99.90', basis: '99.90', tax: '19.98', taxTotal: '19.98', gross: '119.88' });
    const pdf = await pdfWith([
      { name: 'a-other.xml', content: ubl },
      { name: 'Factur-X.xml', content: cii },
    ]);
    const result = await readEInvoice(pdf, 'application/pdf');
    expect(result.found && [result.invoice.attachmentName, result.invoice.syntax]).toEqual(['Factur-X.xml', 'cii']);
  });

  it('finds nothing when no attachment is an e-invoice', async () => {
    expect(await readEInvoice(await pdfWith([{ name: 'order.xml', content: '<order/>' }]), 'application/pdf')).toEqual({ found: false });
  });

  it('ignores oversized XML input and oversized PDF attachments', async () => {
    const padding = ' '.repeat(MAX_EINVOICE_XML_BYTES + 1024);
    const hugeXml = `<?xml version="1.0" encoding="UTF-8"?>${padding}<Invoice/>`;
    expect(() => decodeXml(encode(hugeXml))).toThrow(/byte limit/);
    expect(await readEInvoice(encode(hugeXml), 'application/xml')).toEqual({ found: false });

    const doc = new PDFDocument({ size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    const done = new Promise<void>((resolve) => doc.on('end', () => resolve()));
    // Highly compressible XML slightly larger than MAX_ATTACHMENT_BYTES (tests FlateDecode bomb protection).
    const ubl = UBL_BODY({ root: 'Invoice', typeCode: '380', taxTotal: '40.00', payable: '240.00' });
    const hugeUbl = ubl.replace('</Invoice>', `<!-- ${'A'.repeat(MAX_ATTACHMENT_BYTES + 1024)} --></Invoice>`);
    doc.file(Buffer.from(hugeUbl, 'utf8'), { name: 'factur-x.xml', type: 'text/xml' });
    doc.text('Cover page.');
    doc.end();
    await done;
    const hugePdf = new Uint8Array(Buffer.concat(chunks));
    expect(await readPdfAttachments(hugePdf)).toEqual([]);
    expect(await readEInvoice(hugePdf, 'application/pdf')).toEqual({ found: false });
  });

  it('caps total decompressed attachment bytes per PDF', async () => {
    const chunkSize = 4 * 1024 * 1024;
    const filler = `<order>${'B'.repeat(chunkSize)}</order>`;
    const doc = new PDFDocument({ size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    const done = new Promise<void>((resolve) => doc.on('end', () => resolve()));
    doc.file(Buffer.from(filler, 'utf8'), { name: 'a.xml', type: 'text/xml' });
    doc.file(Buffer.from(filler, 'utf8'), { name: 'b.xml', type: 'text/xml' });
    doc.file(Buffer.from(filler, 'utf8'), { name: 'c.xml', type: 'text/xml' });
    doc.text('Cover page.');
    doc.end();
    await done;
    const pdf = new Uint8Array(Buffer.concat(chunks));
    const attachments = await readPdfAttachments(pdf);
    expect(attachments).toHaveLength(2);
  });

  function buildPdfWithEmbeddedStreams(files: readonly { name: string; compressed: Uint8Array; filter: string }[]): Uint8Array {
    const chunks: Buffer[] = [];
    const offsets: number[] = [];
    let pos = 0;
    const push = (part: string | Uint8Array): void => {
      const buf = typeof part === 'string' ? Buffer.from(part, 'latin1') : Buffer.from(part);
      chunks.push(buf);
      pos += buf.byteLength;
    };
    push('%PDF-1.4\n');
    const namePairs: string[] = [];
    const objs: { id: number; write: () => void }[] = [
      { id: 2, write: () => push('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n') },
      { id: 3, write: () => push('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\n') },
    ];
    let nextId = 4;
    for (const file of files) {
      const specId = nextId++;
      const streamId = nextId++;
      namePairs.push(`(${file.name}) ${specId} 0 R`);
      objs.push({
        id: specId,
        write: () => push(`${specId} 0 obj\n<< /Type /Filespec /F (${file.name}) /UF (${file.name}) /EF << /F ${streamId} 0 R >> >>\nendobj\n`),
      });
      objs.push({
        id: streamId,
        write: () => {
          push(`${streamId} 0 obj\n<< /Type /EmbeddedFile /Subtype /text#2Fxml /Filter ${file.filter} /Length ${file.compressed.byteLength} >>\nstream\n`);
          push(file.compressed);
          push('\nendstream\nendobj\n');
        },
      });
    }
    objs.unshift({
      id: 1,
      write: () => push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [${namePairs.join(' ')}] >> >> >>\nendobj\n`),
    });
    objs.sort((a, b) => a.id - b.id);
    for (const obj of objs) {
      offsets[obj.id] = pos;
      obj.write();
    }
    const xrefStart = pos;
    push(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`);
    for (let id = 1; id <= objs.length; id += 1) {
      push(`${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`);
    }
    push(`trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);
    return new Uint8Array(Buffer.concat(chunks));
  }

  it('aborts a 100 MB FlateDecode bomb before full inflation and skips to valid siblings', async () => {
    const bombPlain = Buffer.alloc(100 * 1024 * 1024, 0x41);
    const bombCompressed = deflateSync(bombPlain, { level: 9 });
    const bombPdf = buildPdfWithEmbeddedStreams([{ name: 'factur-x.xml', compressed: bombCompressed, filter: '/FlateDecode' }]);

    expect(verifyPdfEmbeddedFiles(bombPdf, { maxAttachmentBytes: MAX_ATTACHMENT_BYTES }).get('factur-x.xml')).toEqual({ ok: false });
    expect(await readPdfAttachments(bombPdf)).toEqual([]);
    expect(await readEInvoice(bombPdf, 'application/pdf')).toEqual({ found: false });

    const validUbl = Buffer.from(UBL_BODY({ root: 'Invoice', typeCode: '380', taxTotal: '40.00', payable: '240.00' }), 'utf8');
    const mixedPdf = buildPdfWithEmbeddedStreams([
      { name: 'factur-x.xml', compressed: bombCompressed, filter: '/FlateDecode' },
      { name: 'other.xml', compressed: deflateSync(validUbl), filter: '/FlateDecode' },
    ]);
    const extracted = await readEInvoice(mixedPdf, 'application/pdf');
    expect(extracted).toMatchObject({ found: true, invoice: { container: 'pdf', attachmentName: 'other.xml' } });
  });

  it('rejects a chained double-FlateDecode bomb before full inflation', async () => {
    const bombPlain = Buffer.alloc(20 * 1024 * 1024, 0x42);
    const inner = deflateSync(bombPlain, { level: 9 });
    const outer = deflateSync(inner, { level: 9 });
    const doubleBombPdf = buildPdfWithEmbeddedStreams([{ name: 'factur-x.xml', compressed: outer, filter: '[/FlateDecode /FlateDecode]' }]);

    expect(verifyPdfEmbeddedFiles(doubleBombPdf, { maxAttachmentBytes: MAX_ATTACHMENT_BYTES }).get('factur-x.xml')).toEqual({ ok: false });
    expect(await readPdfAttachments(doubleBombPdf)).toEqual([]);
  });
});

describe('decimals', () => {
  it('scales by string arithmetic', () => {
    expect(scaleDecimal('0.1', 2)).toEqual({ ok: true, value: 10 });
    expect(scaleDecimal('1234.50', 2)).toEqual({ ok: true, value: 123450 });
    expect(scaleDecimal('-0.005', 2)).toEqual({ ok: false, reason: 'precision' });
    expect(scaleDecimal('12,50', 2)).toEqual({ ok: false, reason: 'invalid' });
    expect(scaleDecimal('90071992547409.93', 2)).toEqual({ ok: false, reason: 'invalid' });
    expect(scaleDecimal('19.5', 2)).toEqual({ ok: true, value: 1950 });
  });

  it('normalises quantities and prices', () => {
    expect(normalizeDecimal('+01.500')).toBe('1.5');
    expect(normalizeDecimal('100.00')).toBe('100');
    expect(normalizeDecimal('-0.00')).toBe('0');
    expect(normalizeDecimal('.5')).toBe('0.5');
    expect(normalizeDecimal('abc')).toBeNull();
  });
});
