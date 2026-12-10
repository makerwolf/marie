import type { ConformanceFixture, InvoiceContext, InvoiceFacts, InvoiceLineFacts, InvoiceParty } from '@marie/country-api';
import { AT_TAX_CODES, NOTE_EXEMPTION, NOTE_RECIPIENT_LIABLE, NOTE_SMALL_BUSINESS, invoiceSources } from './invoicing.js';
import { taxOn } from './uva/u30.js';

const seller: InvoiceParty = {
  name: 'Foto Muster',
  address: { line1: 'Hauptstraße 1', postCode: '1010', city: 'Wien', countryCode: 'AT' },
  vatId: 'ATU12345678',
  taxNumber: '12-345/6789',
};

const domesticBuyer: InvoiceParty = {
  name: 'Kunde GmbH',
  address: { line1: 'Ringstraße 2', postCode: '4020', city: 'Linz', countryCode: 'AT' },
  vatId: 'ATU87654321',
  isBusiness: true,
};

const euBuyer: InvoiceParty = {
  name: 'Client SARL',
  address: { line1: '1 Rue Exemple', postCode: '75001', city: 'Paris', countryCode: 'FR' },
  vatId: 'FR12345678901',
  isBusiness: true,
};

const line = (net: number, code: keyof typeof AT_TAX_CODES = 'standard'): InvoiceLineFacts => {
  const rate = code === 'standard' ? 2000 : 0;
  const category = code === 'standard' ? 'taxable' : code === 'smallBusiness' ? 'small_business' : 'outside_scope';
  return {
    description: 'Fotoshooting',
    quantityMilli: 1000,
    taxCodeKey: AT_TAX_CODES[code],
    rateBp: rate,
    category,
    net,
    tax: taxOn(net, rate),
  };
};

function invoice(options: { seller?: InvoiceParty; buyer?: InvoiceParty; net?: number; code?: keyof typeof AT_TAX_CODES; issueDate?: string; serviceTo?: string; lines?: readonly InvoiceLineFacts[] }): InvoiceFacts {
  const lines = options.lines ?? [line(options.net ?? 1000_00, options.code ?? 'standard')];
  const net = lines.reduce((sum, l) => sum + l.net, 0);
  const tax = lines.reduce((sum, l) => sum + l.tax, 0);
  return {
    type: 'invoice',
    number: '2026-0001',
    issueDate: options.issueDate ?? '2026-05-10',
    serviceFrom: '2026-05-02',
    serviceTo: options.serviceTo ?? '2026-05-02',
    currency: 'EUR',
    seller: options.seller ?? seller,
    buyer: options.buyer ?? domesticBuyer,
    lines,
    netTotal: net,
    taxTotal: tax,
    grossTotal: net + tax,
  };
}

const standard: InvoiceContext = { sellerScheme: 'AT:standard', on: '2026-05-10' };
const small: InvoiceContext = { sellerScheme: 'AT:small_business', on: '2026-05-10' };
const smallSeller: InvoiceParty = { ...seller, vatId: undefined };

export const invoiceFixtures: readonly ConformanceFixture[] = [
  {
    kind: 'invoice_rules',
    name: 'a complete domestic invoice of 1 200 Euro needs no note and is not simplified',
    document: invoice({}),
    context: standard,
    expectIssues: [],
    expectNoteKeys: [],
    expectSimplified: false,
    source: invoiceSources.nameAddressSeller,
  },
  {
    kind: 'invoice_rules',
    name: 'an invoice of up to 400 Euro may be simplified (§ 11 Abs 6)',
    document: invoice({ net: 300_00 }),
    context: standard,
    expectIssues: [],
    expectNoteKeys: [],
    expectSimplified: true,
    source: invoiceSources.simplified,
  },
  {
    kind: 'invoice_rules',
    name: '401 Euro gross is not simplified',
    document: invoice({ lines: [{ ...line(334_00), tax: 66_80 }] }),
    context: standard,
    expectIssues: [],
    expectNoteKeys: [],
    expectSimplified: false,
    source: invoiceSources.simplified,
  },
  {
    kind: 'invoice_rules',
    name: 'a small business: exemption note, simplified, no VAT ID needed',
    document: invoice({ seller: smallSeller, code: 'smallBusiness', net: 900_00 }),
    context: small,
    expectIssues: [],
    expectNoteKeys: [NOTE_SMALL_BUSINESS],
    expectSimplified: true,
    source: invoiceSources.smallBusiness,
  },
  {
    kind: 'invoice_rules',
    name: 'an exempt supply without input tax deduction (§ 6 Abs 1 UStG): exemption note, no tax',
    document: invoice({ lines: [{ ...line(500_00, 'smallBusiness'), taxCodeKey: 'AT:vat.exempt.no_deduction_counted', category: 'exempt' }] }),
    context: standard,
    expectIssues: [],
    expectNoteKeys: [NOTE_EXEMPTION],
    expectSimplified: false,
    source: invoiceSources.netAndRate,
  },
  {
    kind: 'invoice_rules',
    name: 'a small business must not show tax (§ 11 Abs 12)',
    document: invoice({ seller: smallSeller, lines: [{ ...line(100_00, 'smallBusiness'), tax: 20_00 }] }),
    context: small,
    expectIssues: ['error lines[0].tax'],
    expectNoteKeys: [NOTE_SMALL_BUSINESS],
    expectSimplified: true,
    source: invoiceSources.taxShownNotOwed,
  },
  {
    kind: 'invoice_rules',
    name: 'a service to an EU business: recipient-liability note with the recipient VAT ID, never simplified',
    document: invoice({ buyer: euBuyer, code: 'euB2bService', net: 50_00 }),
    context: standard,
    expectIssues: [],
    expectNoteKeys: [NOTE_RECIPIENT_LIABLE],
    expectSimplified: false,
    source: invoiceSources.recipientLiable,
  },
  {
    kind: 'invoice_rules',
    name: 'a service to an EU business without its VAT ID cannot be issued (§ 11 Abs 1a)',
    document: invoice({ buyer: { ...euBuyer, vatId: undefined }, code: 'euB2bService', net: 500_00 }),
    context: standard,
    expectIssues: ['error buyer.vatId'],
    expectNoteKeys: [NOTE_RECIPIENT_LIABLE],
    expectSimplified: false,
    source: invoiceSources.recipientLiable,
  },
  {
    kind: 'invoice_rules',
    name: 'missing seller address, lines and dates are errors',
    document: { ...invoice({ lines: [] }), seller: { ...seller, address: { ...seller.address, city: '' } }, serviceFrom: undefined, serviceTo: undefined, issueDate: undefined },
    context: standard,
    expectIssues: ['error seller.address', 'error lines', 'error service', 'error issueDate'],
    expectNoteKeys: [],
    expectSimplified: true,
    source: invoiceSources.nameAddressSeller,
  },
  {
    kind: 'invoice_rules',
    name: 'above 10 000 Euro to a business without a VAT ID: a warning (§ 11 Abs 1 Z 3 lit b)',
    document: invoice({ buyer: { ...domesticBuyer, vatId: undefined }, net: 9000_00 }),
    context: standard,
    expectIssues: ['warning buyer.vatId'],
    expectNoteKeys: [],
    expectSimplified: false,
    source: invoiceSources.buyerVatId10000,
  },
  {
    kind: 'invoice_rules',
    name: 'taxable supplies to a business without the seller VAT ID are an error (lit i)',
    document: invoice({ seller: { ...seller, vatId: undefined } }),
    context: standard,
    expectIssues: ['error seller.vatId'],
    expectNoteKeys: [],
    expectSimplified: false,
    source: invoiceSources.sellerVatId,
  },
  {
    kind: 'invoice_rules',
    name: 'an invoice issued more than six months after the supply is flagged',
    document: invoice({ issueDate: '2026-12-01', serviceTo: '2026-05-31' }),
    context: { sellerScheme: 'AT:standard', on: '2026-12-01' },
    expectIssues: ['warning issueDate'],
    expectNoteKeys: [],
    expectSimplified: false,
    source: invoiceSources.deadline,
  },
  {
    kind: 'tax_resolution',
    name: 'domestic supply under standard taxation: 20 %',
    context: { sellerScheme: 'AT:standard', supplyDate: '2026-05-02', buyerCountry: 'AT', buyerIsBusiness: true, buyerHasVatId: true, kind: 'service' },
    expectDefault: AT_TAX_CODES.standard,
    expectNoteKeys: [],
    source: invoiceSources.rates,
  },
  {
    kind: 'tax_resolution',
    name: 'small-business scheme: the exemption code for domestic and foreign B2C services',
    context: { sellerScheme: 'AT:small_business', supplyDate: '2026-05-02', buyerCountry: 'DE', buyerIsBusiness: false, buyerHasVatId: false, kind: 'service' },
    expectDefault: AT_TAX_CODES.smallBusiness,
    expectNoteKeys: [NOTE_SMALL_BUSINESS],
    source: invoiceSources.smallBusiness,
  },
  {
    kind: 'tax_resolution',
    name: 'small-business scheme: cross-border B2B service in EU with VAT ID suggests EU reverse charge',
    context: { sellerScheme: 'AT:small_business', supplyDate: '2026-05-02', buyerCountry: 'DE', buyerIsBusiness: true, buyerHasVatId: true, kind: 'service' },
    expectDefault: AT_TAX_CODES.euB2bService,
    expectNoteKeys: [NOTE_RECIPIENT_LIABLE],
    source: invoiceSources.placeOfService,
  },
  {
    kind: 'tax_resolution',
    name: 'small-business scheme: cross-border goods have no automatic suggestion',
    context: { sellerScheme: 'AT:small_business', supplyDate: '2026-05-02', buyerCountry: 'DE', buyerIsBusiness: false, buyerHasVatId: false, kind: 'goods' },
    expectDefault: null,
    source: invoiceSources.smallBusiness,
  },
  {
    kind: 'tax_resolution',
    name: 'service to a business with a VAT ID in another EU state',
    context: { sellerScheme: 'AT:standard', supplyDate: '2026-05-02', buyerCountry: 'FR', buyerIsBusiness: true, buyerHasVatId: true, kind: 'service' },
    expectDefault: AT_TAX_CODES.euB2bService,
    expectNoteKeys: [NOTE_RECIPIENT_LIABLE],
    source: invoiceSources.placeOfService,
  },
  {
    kind: 'tax_resolution',
    name: 'private customer in another EU state: no verified rule',
    context: { sellerScheme: 'AT:standard', supplyDate: '2026-05-02', buyerCountry: 'FR', buyerIsBusiness: false, buyerHasVatId: false, kind: 'service' },
    expectDefault: null,
    source: invoiceSources.placeOfService,
  },
  {
    kind: 'tax_resolution',
    name: 'goods to another EU state: no verified rule',
    context: { sellerScheme: 'AT:standard', supplyDate: '2026-05-02', buyerCountry: 'DE', buyerIsBusiness: true, buyerHasVatId: true, kind: 'goods' },
    expectDefault: null,
    source: invoiceSources.placeOfService,
  },
  {
    kind: 'tax_resolution',
    name: 'customer outside the EU: no verified rule',
    context: { sellerScheme: 'AT:standard', supplyDate: '2026-05-02', buyerCountry: 'US', buyerIsBusiness: true, buyerHasVatId: false, kind: 'service' },
    expectDefault: null,
    source: invoiceSources.placeOfService,
  },
  {
    kind: 'tax_resolution',
    name: 'EU business without a VAT ID on record: no suggestion',
    context: { sellerScheme: 'AT:standard', supplyDate: '2026-05-02', buyerCountry: 'IT', buyerIsBusiness: true, buyerHasVatId: false, kind: 'service' },
    expectDefault: null,
    source: invoiceSources.placeOfService,
  },
  { kind: 'identifier', name: 'Austrian VAT ID: ATU and eight digits', identifierKind: 'vat_id', value: 'ATU 1234 5678', country: 'AT', expectValid: true, source: invoiceSources.sellerVatId },
  { kind: 'identifier', name: 'Austrian VAT ID with seven digits is rejected', identifierKind: 'vat_id', value: 'ATU1234567', country: 'AT', expectValid: false, source: invoiceSources.sellerVatId },
  { kind: 'identifier', name: 'a French VAT ID passes the general pattern', identifierKind: 'vat_id', value: 'FR12345678901', country: 'FR', expectValid: true, source: invoiceSources.recipientLiable },
  { kind: 'identifier', name: 'a Greek VAT ID uses the prefix EL', identifierKind: 'vat_id', value: 'EL123456789', country: 'GR', expectValid: true, source: invoiceSources.recipientLiable },
  { kind: 'identifier', name: 'the prefix must match the country', identifierKind: 'vat_id', value: 'DE123456789', country: 'FR', expectValid: false, source: invoiceSources.recipientLiable },
  {
    kind: 'retention',
    name: 'an issued invoice of May 2026 is kept until the end of 2033',
    recordType: 'issued_invoice',
    relatesTo: '2026-05-10',
    expectRetainUntil: '2033-12-31',
    source: invoiceSources.retention,
  },
];
