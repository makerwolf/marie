/** Contact persons, the customer's reference and electronic addresses (ADR-0071 slice 2): what the XML holds and what the page shows. */
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { domesticStandard } from '../samples/invoices.js';
import { toPrintable } from '../samples/printable.js';
import { MARIE_STANDARD_LAYOUT, checkLayout, renderInvoicePdf, writeCii, type DocumentLayoutV1, type Invoice, type PrintableInvoice } from './index.js';

const invoice: Invoice = {
  ...domesticStandard,
  buyerReference: 'KST 4711',
  seller: { ...domesticStandard.seller, contact: { personName: 'Erika Muster', phone: '+43 1 234567', email: 'rechnung@example.com' } },
  buyer: { ...domesticStandard.buyer, electronicAddress: { address: '991-12345-67', scheme: '0204' }, contact: { departmentName: 'Einkauf', email: 'einkauf@example.org' } },
};
const printable: PrintableInvoice = { ...toPrintable(domesticStandard), buyerReference: 'KST 4711', buyer: { ...toPrintable(domesticStandard).buyer, attention: 'Zoë Berger' } };

async function textOf(value: PrintableInvoice, layout: DocumentLayoutV1): Promise<string> {
  const bytes = await renderInvoicePdf(value, { createdAt: new Date('2026-11-25T12:00:00Z'), producer: 'MARIE', layout });
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: false, disableFontFace: true });
  const page = await (await task.promise).getPage(1);
  const text = (await page.getTextContent()).items.map((item) => ('str' in item ? item.str : '')).join(' ');
  await task.destroy();
  return text.replace(/\s+/g, ' ');
}

describe('the XML', () => {
  const xml = writeCii(invoice);
  const seller = xml.slice(xml.indexOf('<ram:SellerTradeParty>'), xml.indexOf('</ram:SellerTradeParty>'));
  const buyer = xml.slice(xml.indexOf('<ram:BuyerTradeParty>'), xml.indexOf('</ram:BuyerTradeParty>'));

  it('holds the buyer reference and both contacts, before the postal address', () => {
    expect(xml).toContain('<ram:BuyerReference>KST 4711</ram:BuyerReference>');
    expect(seller).toContain('<ram:DefinedTradeContact><ram:PersonName>Erika Muster</ram:PersonName><ram:TelephoneUniversalCommunication><ram:CompleteNumber>+43 1 234567</ram:CompleteNumber></ram:TelephoneUniversalCommunication><ram:EmailURIUniversalCommunication><ram:URIID>rechnung@example.com</ram:URIID></ram:EmailURIUniversalCommunication></ram:DefinedTradeContact><ram:PostalTradeAddress>');
    expect(buyer).toContain('<ram:DefinedTradeContact><ram:DepartmentName>Einkauf</ram:DepartmentName><ram:EmailURIUniversalCommunication><ram:URIID>einkauf@example.org</ram:URIID></ram:EmailURIUniversalCommunication></ram:DefinedTradeContact><ram:PostalTradeAddress>');
  });

  it('holds the electronic address of the buyer with its scheme', () => {
    expect(buyer).toContain('<ram:URIUniversalCommunication><ram:URIID schemeID="0204">991-12345-67</ram:URIID></ram:URIUniversalCommunication>');
  });

  it('writes no contact without the data', () => {
    expect(writeCii(domesticStandard)).not.toContain('DefinedTradeContact');
  });
});

describe('the page', () => {
  it('prints the person below the name and the reference in the information block', async () => {
    const text = await textOf(printable, MARIE_STANDARD_LAYOUT);
    expect(text).toContain('z. Hd. Zoë Berger');
    expect(text).toContain('Ihre Referenz');
    expect(text).toContain('KST 4711');
  });

  it('leaves out each with its switch', async () => {
    const off: DocumentLayoutV1 = { ...MARIE_STANDARD_LAYOUT, addressField: { ...MARIE_STANDARD_LAYOUT.addressField, contactPerson: false }, infoBlock: { ...MARIE_STANDARD_LAYOUT.infoBlock, buyerReference: false } };
    expect(checkLayout(off, { requiredSellerStatements: ['name', 'address', 'vatId'], hasLogo: true })).toEqual([]);
    const text = await textOf(printable, off);
    expect(text).not.toContain('Zoë Berger');
    expect(text).not.toContain('KST 4711');
  });
});
