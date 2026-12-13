/**
 * Renders an invoice as a hybrid PDF: a PDF/A-3 file a person can read, with
 * the same invoice embedded as EN 16931 XML (ZUGFeRD / Factur-X). One file,
 * so the PDF and the XML can never be sent apart (UStR 2000 Rz 1565).
 */
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import { writeCii } from './cii.js';
import { computeTotals, formatAmount, formatQuantity, formatRate, type Invoice, type Party } from './model.js';

const require = createRequire(import.meta.url);
export const FONT_REGULAR = require.resolve('@fontsource/inter/files/inter-latin-400-normal.woff');
export const FONT_BOLD = require.resolve('@fontsource/inter/files/inter-latin-700-normal.woff');
export const FONT_ITALIC = require.resolve('@fontsource/inter/files/inter-latin-400-italic.woff');
export const FONT_BOLD_ITALIC = require.resolve('@fontsource/inter/files/inter-latin-700-italic.woff');

/** The file name the Factur-X specification prescribes for the embedded XML. */
export const XML_FILE_NAME = 'factur-x.xml';

/** Texts printed on the PDF. They come from the country module and the user's language. */
export interface InvoiceLabels {
  readonly title: string;
  readonly number: string;
  readonly issueDate: string;
  readonly deliveryDate: string;
  readonly dueDate: string;
  readonly vatId: string;
  readonly position: string;
  readonly description: string;
  readonly quantity: string;
  readonly unitPrice: string;
  readonly amount: string;
  readonly net: string;
  readonly vat: string;
  readonly total: string;
  readonly iban: string;
  readonly paymentReference: string;
}

export interface RenderOptions {
  readonly labels: InvoiceLabels;
  /** Creation time written into the PDF. Pass a fixed value for reproducible output. */
  readonly createdAt: Date;
  /** Name of the producing software, written into the PDF metadata. */
  readonly producer: string;
}

/**
 * XMP block that declares the embedded XML to PDF/A validators and to
 * Factur-X readers: an extension schema description plus the four properties.
 */
export function facturXMetadata(): string {
  const property = (name: string, description: string) => `
          <rdf:li rdf:parseType="Resource">
            <pdfaProperty:name>${name}</pdfaProperty:name>
            <pdfaProperty:valueType>Text</pdfaProperty:valueType>
            <pdfaProperty:category>external</pdfaProperty:category>
            <pdfaProperty:description>${description}</pdfaProperty:description>
          </rdf:li>`;
  return `
    <rdf:Description rdf:about=""
        xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/"
        xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#"
        xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#">
      <pdfaExtension:schemas>
        <rdf:Bag>
          <rdf:li rdf:parseType="Resource">
            <pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema>
            <pdfaSchema:namespaceURI>urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI>
            <pdfaSchema:prefix>fx</pdfaSchema:prefix>
            <pdfaSchema:property>
              <rdf:Seq>${property('DocumentFileName', 'The name of the embedded XML document')}${property(
                'DocumentType',
                'The type of the hybrid document in capital letters, e.g. INVOICE or ORDER',
              )}${property('Version', 'The actual version of the standard applying to the embedded XML document')}${property(
                'ConformanceLevel',
                'The conformance level of the embedded XML document',
              )}
              </rdf:Seq>
            </pdfaSchema:property>
          </rdf:li>
        </rdf:Bag>
      </pdfaExtension:schemas>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#">
      <fx:DocumentType>INVOICE</fx:DocumentType>
      <fx:DocumentFileName>${XML_FILE_NAME}</fx:DocumentFileName>
      <fx:Version>1.0</fx:Version>
      <fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>
    </rdf:Description>`;
}

const LEFT = 56;
const RIGHT = 539;
const WIDTH = RIGHT - LEFT;

function partyLines(party: Party, vatIdLabel: string): string[] {
  return [
    party.name,
    party.address.line1,
    ...(party.address.line2 === undefined ? [] : [party.address.line2]),
    `${party.address.postCode} ${party.address.city}`,
    party.address.countryCode,
    ...(party.vatId === undefined ? [] : [`${vatIdLabel}: ${party.vatId}`]),
  ];
}

function displayDate(iso: string): string {
  const [year, month, day] = iso.split('-');
  return `${day}.${month}.${year}`;
}

function displayAmount(minor: number, currency: string): string {
  const [whole = '0', cents = '00'] = formatAmount(minor).split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${cents} ${currency}`;
}

export function renderHybridInvoice(invoice: Invoice, options: RenderOptions): Promise<Uint8Array> {
  const { labels } = options;
  const totals = computeTotals(invoice);
  const xml = writeCii(invoice);

  const doc = new PDFDocument({
    size: 'A4',
    margin: LEFT,
    pdfVersion: '1.7',
    subset: 'PDF/A-3b',
    tagged: false,
    lang: 'de-AT',
    info: {
      Title: `${labels.title} ${invoice.number}`,
      Author: invoice.seller.name,
      Subject: `${labels.title} ${invoice.number}`,
      Creator: options.producer,
      Producer: options.producer,
      CreationDate: options.createdAt,
      ModDate: options.createdAt,
    },
  });

  const chunks: Buffer[] = [];
  const finished = new Promise<Uint8Array>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
    doc.on('error', reject);
  });

  doc.registerFont('regular', FONT_REGULAR);
  doc.registerFont('bold', FONT_BOLD);

  // `relationship` (the PDF/A-3 AFRelationship entry) is supported by pdfkit
  // but missing from its type definitions.
  const attachment = {
    name: XML_FILE_NAME,
    type: 'text/xml',
    description: 'Factur-X invoice',
    relationship: 'Alternative',
    creationDate: options.createdAt,
    modifiedDate: options.createdAt,
  };
  doc.file(Buffer.from(xml, 'utf8'), attachment as PDFKit.Mixins.PDFAttachmentOptions);
  // pdfkit exposes the XMP writer on the document but does not type it.
  (doc as unknown as { appendXML(xml: string): void }).appendXML(facturXMetadata());

  // Seller, top right.
  doc.font('bold').fontSize(10).text(invoice.seller.name, LEFT, 56, { width: WIDTH, align: 'right' });
  doc.font('regular').fontSize(9);
  for (const line of partyLines(invoice.seller, labels.vatId).slice(1)) {
    doc.text(line, { width: WIDTH, align: 'right' });
  }

  // Buyer, address window position.
  doc.font('regular').fontSize(10);
  let y = 150;
  for (const line of partyLines(invoice.buyer, labels.vatId)) {
    doc.text(line, LEFT, y, { width: 260 });
    y += 13;
  }

  // Title and dates.
  doc.font('bold').fontSize(18).text(`${labels.title} ${invoice.number}`, LEFT, 260, { width: WIDTH });
  doc.font('regular').fontSize(9);
  const facts: [string, string][] = [
    [labels.issueDate, displayDate(invoice.issueDate)],
    ...(invoice.deliveryDate === undefined ? [] : ([[labels.deliveryDate, displayDate(invoice.deliveryDate)]] as [string, string][])),
    ...(invoice.dueDate === undefined ? [] : ([[labels.dueDate, displayDate(invoice.dueDate)]] as [string, string][])),
  ];
  y = 292;
  for (const [label, value] of facts) {
    doc.text(`${label}: ${value}`, LEFT, y, { width: WIDTH });
    y += 12;
  }

  // Lines.
  const columns = { position: LEFT, description: LEFT + 30, quantity: 330, unitPrice: 390, amount: 465 };
  y += 16;
  doc.font('bold').fontSize(9);
  doc.text(labels.position, columns.position, y);
  doc.text(labels.description, columns.description, y);
  doc.text(labels.quantity, columns.quantity, y, { width: 50, align: 'right' });
  doc.text(labels.unitPrice, columns.unitPrice, y, { width: 65, align: 'right' });
  doc.text(labels.amount, columns.amount, y, { width: RIGHT - columns.amount, align: 'right' });
  y += 14;
  doc.moveTo(LEFT, y).lineTo(RIGHT, y).lineWidth(0.5).stroke();
  y += 6;

  doc.font('regular');
  invoice.lines.forEach((line, index) => {
    const description = line.description === undefined ? line.name : `${line.name}\n${line.description}`;
    const height = doc.heightOfString(description, { width: columns.quantity - columns.description - 10 });
    doc.text(line.id, columns.position, y);
    doc.text(description, columns.description, y, { width: columns.quantity - columns.description - 10 });
    doc.text(formatQuantity(line.quantityMilli).replace('.', ','), columns.quantity, y, { width: 50, align: 'right' });
    doc.text(displayAmount(line.unitPrice, invoice.currency), columns.unitPrice, y, { width: 65, align: 'right' });
    doc.text(displayAmount(totals.lineNets[index] ?? 0, invoice.currency), columns.amount, y, {
      width: RIGHT - columns.amount,
      align: 'right',
    });
    y += height + 8;
  });

  doc.moveTo(LEFT, y).lineTo(RIGHT, y).stroke();
  y += 10;

  // Totals.
  const totalRow = (label: string, amount: number, bold = false) => {
    doc.font(bold ? 'bold' : 'regular');
    doc.text(label, 300, y, { width: 150, align: 'right' });
    doc.text(displayAmount(amount, invoice.currency), columns.amount, y, { width: RIGHT - columns.amount, align: 'right' });
    y += 14;
  };
  totalRow(labels.net, totals.lineTotal);
  for (const group of totals.vatBreakdown) {
    totalRow(`${labels.vat} ${formatRate(group.rate).replace('.', ',')} %`, group.tax);
  }
  totalRow(labels.total, totals.grandTotal, true);

  // Notes, exemption reasons and payment details.
  doc.font('regular').fontSize(9);
  y += 16;
  const paragraphs = [
    ...totals.vatBreakdown.flatMap((group) => (group.exemptionReason === undefined ? [] : [group.exemptionReason])),
    ...(invoice.notes ?? []),
    ...(invoice.paymentTerms === undefined ? [] : [invoice.paymentTerms]),
    ...(invoice.iban === undefined ? [] : [`${labels.iban}: ${invoice.iban}`]),
    ...(invoice.paymentReference === undefined ? [] : [`${labels.paymentReference}: ${invoice.paymentReference}`]),
  ];
  for (const paragraph of paragraphs) {
    doc.text(paragraph, LEFT, y, { width: WIDTH });
    y += doc.heightOfString(paragraph, { width: WIDTH }) + 4;
  }

  doc.end();
  return finished;
}
