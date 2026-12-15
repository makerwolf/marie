/**
 * Made-up invoices for tests and for the validation script. All names,
 * addresses, VAT IDs and bank details are invented.
 */
import type { Invoice, InvoiceLabels } from '../src/index.js';

export const labelsDeAt: InvoiceLabels = {
  title: 'Rechnung',
  number: 'Rechnungsnummer',
  issueDate: 'Rechnungsdatum',
  deliveryDate: 'Leistungsdatum',
  dueDate: 'Zahlbar bis',
  vatId: 'UID',
  position: 'Pos.',
  description: 'Beschreibung',
  quantity: 'Menge',
  unitPrice: 'Einzelpreis',
  amount: 'Betrag',
  net: 'Nettobetrag',
  vat: 'Umsatzsteuer',
  total: 'Gesamtbetrag',
  iban: 'IBAN',
  paymentReference: 'Zahlungsreferenz',
};

const seller = {
  name: 'Muster Fotografie e.U.',
  address: { line1: 'Beispielgasse 1', postCode: '5020', city: 'Salzburg', countryCode: 'AT' },
  vatId: 'ATU12345678',
  email: 'office@muster-fotografie.example',
} as const;

/** Domestic invoice to a business, 20 % VAT, two lines. */
export const domesticStandard: Invoice = {
  number: '2026-0042',
  typeCode: '380',
  issueDate: '2026-11-25',
  deliveryDate: '2026-11-20',
  dueDate: '2026-12-09',
  currency: 'EUR',
  buyerReference: 'PO-7781',
  seller,
  buyer: {
    name: 'Beispiel Handels GmbH',
    address: { line1: 'Musterstraße 12', line2: '2. Stock', postCode: '1010', city: 'Wien', countryCode: 'AT' },
    vatId: 'ATU87654321',
    email: 'rechnung@beispiel-handel.example',
  },
  iban: 'AT61 1904 3002 3457 3201',
  paymentReference: '2026-0042',
  paymentTerms: 'Zahlbar innerhalb von 14 Tagen ohne Abzug.',
  notes: ['Vielen Dank für Ihren Auftrag.'],
  lines: [
    {
      id: '1',
      name: 'Produktfotografie',
      description: 'Halbtägiges Shooting im Studio',
      quantityMilli: 4500,
      unitCode: 'HUR',
      unitPrice: 120_00,
      vatCategory: 'S',
      vatRate: 2000,
    },
    {
      id: '2',
      name: 'Nutzungsrechte Online, 1 Jahr',
      quantityMilli: 12000,
      unitCode: 'C62',
      unitPrice: 35_00,
      vatCategory: 'S',
      vatRate: 2000,
    },
  ],
};

/** Service to a business in another EU member state: the recipient owes the tax. */
export const euReverseCharge: Invoice = {
  number: '2026-0043',
  typeCode: '380',
  issueDate: '2026-11-25',
  deliveryDate: '2026-11-22',
  dueDate: '2026-12-25',
  currency: 'EUR',
  buyerReference: 'n/a',
  seller,
  buyer: {
    name: 'Beispiel Verlag GmbH',
    address: { line1: 'Musterallee 5', postCode: '80331', city: 'München', countryCode: 'DE' },
    vatId: 'DE123456789',
    email: 'buchhaltung@beispiel-verlag.example',
  },
  iban: 'AT61 1904 3002 3457 3201',
  paymentReference: '2026-0043',
  exemptionReasons: { AE: 'Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge)' },
  lines: [
    {
      id: '1',
      name: 'Reportage',
      quantityMilli: 1000,
      unitCode: 'DAY',
      unitPrice: 950_00,
      vatCategory: 'AE',
      vatRate: 0,
    },
  ],
};

/** Intra-Community supply of goods to a business in another EU member state: category K, both VAT IDs, a delivery date, the exemption reason. */
export const euIntraCommunitySupply: Invoice = {
  number: '2026-0044',
  typeCode: '380',
  issueDate: '2026-11-25',
  deliveryDate: '2026-11-22',
  dueDate: '2026-12-25',
  currency: 'EUR',
  buyerReference: 'n/a',
  seller,
  buyer: {
    name: 'Beispiel Handels GmbH',
    address: { line1: 'Musterallee 7', postCode: '80331', city: 'München', countryCode: 'DE' },
    vatId: 'DE123456789',
    email: 'einkauf@beispiel-handels.example',
  },
  iban: 'AT61 1904 3002 3457 3201',
  paymentReference: '2026-0044',
  exemptionReasons: { K: 'Steuerfreie innergemeinschaftliche Lieferung gemäß Art. 6 Abs. 1 iVm Art. 7 Binnenmarktregelung (UStG Anhang).' },
  lines: [
    {
      id: '1',
      name: 'Fotodrucke, gerahmt',
      quantityMilli: 12_000,
      unitCode: 'C62',
      unitPrice: 85_00,
      vatCategory: 'K',
      vatRate: 0,
    },
  ],
};

/** Invoice of a small business: no VAT, with the exemption note. */
export const smallBusiness: Invoice = {
  number: '2026-0007',
  typeCode: '380',
  issueDate: '2026-03-02',
  deliveryDate: '2026-02-27',
  currency: 'EUR',
  buyerReference: 'n/a',
  // No VAT ID: the tax number takes its place in the structured data, both
  // as tax registration (BT-32) and as seller identifier (BT-29).
  seller: {
    identifier: '91 123/4567',
    name: 'Klein Fotografie',
    address: seller.address,
    taxNumber: '91 123/4567',
    email: 'office@klein-fotografie.example',
  },
  buyer: {
    name: 'Beispiel Café OG',
    address: { line1: 'Marktplatz 3', postCode: '4020', city: 'Linz', countryCode: 'AT' },
    email: 'office@beispiel-cafe.example',
  },
  iban: 'AT61 1904 3002 3457 3201',
  exemptionReasons: { E: 'Umsatzsteuerfrei aufgrund der Kleinunternehmerregelung' },
  lines: [
    {
      id: '1',
      name: 'Porträtfotografie',
      quantityMilli: 2000,
      unitCode: 'HUR',
      unitPrice: 90_00,
      vatCategory: 'E',
      vatRate: 0,
    },
  ],
};

/** Two rates, a line discount and a service period: what the invoice commands produce for a mixed order. */
export const discountedWithPeriod: Invoice = {
  ...domesticStandard,
  number: '2026-0044',
  servicePeriod: { from: '2026-11-02', to: '2026-11-20' },
  lines: [
    { id: '1', name: 'Reportage', description: 'Drei Tage, mit Nachbearbeitung', quantityMilli: 3000, unitCode: 'DAY', unitPrice: 333_33, vatCategory: 'S', vatRate: 2000, allowance: 99_99 },
    { id: '2', name: 'Fotobuch', quantityMilli: 2000, unitCode: 'C62', unitPrice: 45_45, vatCategory: 'S', vatRate: 1000 },
  ],
};

/** The cancellation of the first sample: a credit note (381) with positive amounts that names the invoice it cancels. */
export const cancellation: Invoice = {
  ...domesticStandard,
  number: 'ST-2026-0001',
  typeCode: '381',
  precedingInvoice: { number: domesticStandard.number, issueDate: domesticStandard.issueDate },
};

export const samples = { domesticStandard, euReverseCharge, euIntraCommunitySupply, smallBusiness, discountedWithPeriod, cancellation };
