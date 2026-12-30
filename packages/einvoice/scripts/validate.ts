/**
 * Renders the sample invoices and checks them with the Mustang validator
 * (PDF/A-3 through veraPDF, XML against the EN 16931 rules).
 *
 * Needs Java and the Mustang CLI jar in `.tools/` at the repository root; see
 * docs/spikes/0001-hybrid-invoice.md. Not part of `pnpm check`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { domesticStandard, euReverseCharge, labelsDeAt, samples } from '../samples/invoices.js';
import type { Invoice } from '../src/index.js';
import { renderHybridInvoice, renderInvoicePdf, writeCii } from '../src/index.js';
import { longInvoice, toPrintable } from '../samples/printable.js';
import { advanceDated, advanceNoTime, advancePrintable, finalCovered, finalLong, finalPrintable, finalTwoAdvances } from '../samples/advance-final.js';
import { LAYOUT_FONTS, MARIE_STANDARD_LAYOUT, type DocumentLayout, type OwnFontFiles, type PrintableInvoice } from '../src/index.js';
import { everyUnit, everyUnitPrintable } from '../samples/units.js';
import { discountAmountGrossMode, discountCancellation, discountPercentTwoRates, discountPrintable } from '../samples/discount.js';

const root = join(import.meta.dirname, '..', '..', '..', '..');
// MARIE_TOOLS_DIR points at a directory with the Mustang CLI jar (default: .tools at the repository root).
const tools = process.env['MARIE_TOOLS_DIR'] ?? join(root, '.tools');
const jar = existsSync(tools) ? readdirSync(tools).find((name) => /^Mustang-CLI-.*\.jar$/.test(name)) : undefined;
if (jar === undefined) {
  console.error(`No Mustang-CLI jar found in ${tools}.`);
  process.exit(2);
}

const out = process.env['MARIE_VALIDATE_OUT'] ?? join(tools, 'out');
mkdirSync(out, { recursive: true });

// The spike's plain layout, and the invoice layout of the product (window envelope, page breaks, footer) for the same data.
// Advance and final invoices (ADR-0023): the page of the product only.
const advanceFinalCases: Array<[string, Invoice, PrintableInvoice]> = [
  ['advance-dated', advanceDated, advancePrintable(advanceDated, 'dated')],
  ['advance-no-time', advanceNoTime, advancePrintable(advanceNoTime, 'none_agreed')],
  ['final-two-advances', finalTwoAdvances.invoice, finalPrintable(finalTwoAdvances)],
  ['final-covered', finalCovered.invoice, finalPrintable(finalCovered, { locale: 'en' })],
  ['final-long', finalLong().invoice, finalPrintable(finalLong(), { lines: finalLong().lines })],
];

// A discount on the whole document (ADR-0037): BG-20 per rate, a percentage and an amount, and the credit note of the first.
/** Every unit with its code, and a unit of one's own (ADR-0079 slice 0). */
const unitCases: Array<[string, Invoice, PrintableInvoice, DocumentLayout]> = [['units', everyUnit, everyUnitPrintable, MARIE_STANDARD_LAYOUT]];
const discountCases: Array<[string, Invoice, PrintableInvoice]> = [
  ['discount-percent-two-rates', discountPercentTwoRates, discountPrintable(discountPercentTwoRates, { percentBp: 1000 })],
  ['discount-amount-gross-mode', discountAmountGrossMode, discountPrintable(discountAmountGrossMode, { locale: 'en' })],
  ['discount-cancellation', discountCancellation, discountPrintable(discountCancellation, { percentBp: 1000 })],
];

// Layouts (ADR-0050): another font family for the text and for the headings, form A with the window on the right and a margin of 25 mm,
// a table without position and unit, four footer columns with free text, a larger base size and an accent colour; and the page of a final invoice.
const fontLayout: DocumentLayout = {
  ...MARIE_STANDARD_LAYOUT,
  page: { marginMm: 25 },
  type: { baseFont: 'lora', headingFont: 'source-sans-3', baseSizePt: 10, accentColor: '#0b3d91' },
  // Form A with the window on the right: the contact block stands on the left, away from the window, and the logo box is 12 mm high.
  letterhead: { logo: { place: 'right', widthMm: 50, heightMm: 12 }, contact: { visible: true, place: 'left' } },
  addressField: { form: 'A', window: 'right', returnAddressLine: true, foldMarks: true },
  table: { columns: ['description', 'quantityUnit', 'unitPrice', 'amount'] },
};
const footerLayoutCase: DocumentLayout = {
  ...MARIE_STANDARD_LAYOUT,
  type: { baseFont: 'ibm-plex-sans-condensed', baseSizePt: 8, accentColor: '#7a1f1f' },
  footer: {
    columns: [[{ field: 'name' }, { field: 'address' }], [{ field: 'phone' }, { field: 'email' }], [{ text: 'Łukasz Kovač, Yılmaz Őri' }, { field: 'iban' }, { field: 'bic' }], [{ field: 'vatId' }, { field: 'taxNumber' }, { field: 'footerText' }]],
    onEveryPage: false,
    pageNumbers: true,
  },
  followingPages: { logo: false },
};
// Free positions (ADR-0050 slice 4): the business name in a free box on the right, the contact block in a free frame on the left, the middle footer column in a free frame.
const freeLayoutCase: DocumentLayout = {
  ...MARIE_STANDARD_LAYOUT,
  letterhead: {
    logo: { place: 'left', widthMm: 70, heightMm: 15, free: { anchor: 'right', xMm: 20, yMm: 12 } },
    contact: { visible: true, place: 'right', free: { anchor: 'left', xMm: 20, yMm: 12, widthMm: 60, maxHeightMm: 25 } },
  },
  footer: { ...MARIE_STANDARD_LAYOUT.footer, columnFrames: [null, { anchor: 'right', xMm: 20, yMm: 262, widthMm: 60, maxHeightMm: 25 }, null] },
};
/** A PNG of the proportions of A4 with a colour gradient; `alpha` adds a transparency channel (letter paper made with a transparent background). */
function paperPng(width: number, height: number, alpha: boolean): Uint8Array {
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = alpha ? 6 : 2;
  const channels = alpha ? 4 : 3;
  const rows = Array.from({ length: height }, (_, y) => {
    const row = Buffer.alloc(1 + width * channels);
    for (let x = 0; x < width; x += 1) {
      // a pale band along the top and the bottom, as a printed letterhead and footer
      const band = y < height * 0.12 || y > height * 0.9;
      row[1 + x * channels] = band ? 0xd8 : 0xff;
      row[2 + x * channels] = band ? 0xe8 : 0xff;
      row[3 + x * channels] = band ? 0xf4 : 0xff;
      if (alpha) row[4 + x * channels] = band ? 0xff : 0x80;
    }
    return row;
  });
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return new Uint8Array(Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]));
}
// Letter paper as JPEG (ADR-0050 slice 6): 42 x 60 pixels (the A4 ratio, scaled up on the page), one baseline RGB file and one grayscale file (one component), made once
// and embedded here; PDFKit passes a JPEG on as it is (DCTDecode), so these are the shapes a person's upload can have.
const PAPER_JPEG_RGB = new Uint8Array(Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAA8ACoDASIAAhEBAxEB/8QAFwABAQEBAAAAAAAAAAAAAAAAAAUDCP/EABkQAQACAwAAAAAAAAAAAAAAAAABAxNTkv/EABUBAQEAAAAAAAAAAAAAAAAAAAAD/8QAFhEBAQEAAAAAAAAAAAAAAAAAAAET/9oADAMBAAIRAxEAPwDovBdqs5kwXarOZXhXSpZxBwXarOZMF2qzmV4NKZxBwXarOZMF2qzmV4NKZwASVAAAAAAAAAAZ56dtfUGenbX1CCLZxHSr2enbX1Bnp219QghnDSr2enbX1Bnp219QghnDSv/Z', 'base64'));
const PAPER_JPEG_GRAY = new Uint8Array(Buffer.from('/9j/4AAQSkZJRgABAQAASABIAAD/4QBARXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAAqACAAQAAAABAAAAKqADAAQAAAABAAAAPAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/+IH9ElDQ19QUk9GSUxFAAEBAAAH5GFwcGwCIAAAbW50ckdSQVlYWVogB9AAAgAOAAwAAAAAYWNzcEFQUEwAAAAAbm9uZQAAAAAAAAAAAAAAAAAAAAAAAPbWAAEAAAAA0y1hcHBsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFZGVzYwAAAMAAAABvZHNjbQAAATAAAAZWY3BydAAAB4gAAAA4d3RwdAAAB8AAAAAUa1RSQwAAB9QAAAAOZGVzYwAAAAAAAAAVR2VuZXJpYyBHcmF5IFByb2ZpbGUAAAAAAAAAAAAAABVHZW5lcmljIEdyYXkgUHJvZmlsZQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAG1sdWMAAAAAAAAAHwAAAAxza1NLAAAAKgAAAYRkYURLAAAAJAAAAa5jYUVTAAAALAAAAdJ2aVZOAAAALAAAAf5wdEJSAAAAKgAAAip1a1VBAAAALAAAAlRmckZVAAAAKgAAAoBodUhVAAAALgAAAqp6aFRXAAAAEAAAAthrb0tSAAAAGAAAAuhuYk5PAAAALAAAAwBjc0NaAAAAJAAAAyxoZUlMAAAAIAAAA1Byb1JPAAAAJAAAA3BkZURFAAAAOgAAA5RpdElUAAAALgAAA85zdlNFAAAALgAAA/x6aENOAAAAEAAABCpqYUpQAAAAFgAABDplbEdSAAAAJAAABFBwdFBPAAAAOAAABHRubE5MAAAAKgAABKxlc0VTAAAAKAAABNZ0aFRIAAAAJAAABP50clRSAAAAIgAABSJmaUZJAAAALAAABURockhSAAAAOgAABXBwbFBMAAAANgAABapydVJVAAAAJgAABeBlblVTAAAAKAAABgZhckVHAAAAKAAABi4AVgFhAGUAbwBiAGUAYwBuAP0AIABzAGkAdgD9ACAAcAByAG8AZgBpAGwARwBlAG4AZQByAGUAbAAgAGcAcgDlAC0AcAByAG8AZgBpAGwAUABlAHIAZgBpAGwAIABkAGUAIABnAHIAaQBzACAAZwBlAG4A6AByAGkAYwBDHqUAdQAgAGgA7ABuAGgAIABNAOAAdQAgAHgA4QBtACAAQwBoAHUAbgBnAFAAZQByAGYAaQBsACAAQwBpAG4AegBhACAARwBlAG4A6QByAGkAYwBvBBcEMAQzBDAEOwRMBD0EOAQ5ACAEPwRABD4ERAQwBDkEOwAgAEcAcgBhAHkAUAByAG8AZgBpAGwAIABnAOkAbgDpAHIAaQBxAHUAZQAgAGcAcgBpAHMAwQBsAHQAYQBsAOEAbgBvAHMAIABzAHoA/AByAGsAZQAgAHAAcgBvAGYAaQBskBp1KHBwlo6Ccl9pY8+P8Md8vBgAIABHAHIAYQB5ACDVBLhc0wzHfABHAGUAbgBlAHIAaQBzAGsAIABnAHIA5QB0AG8AbgBlAHAAcgBvAGYAaQBsAE8AYgBlAGMAbgD9ACABYQBlAGQA/QAgAHAAcgBvAGYAaQBsBeQF6AXVBeQF2QXcACAARwByAGEAeQAgBdsF3AXcBdkAUAByAG8AZgBpAGwAIABnAHIAaQAgAGcAZQBuAGUAcgBpAGMAQQBsAGwAZwBlAG0AZQBpAG4AZQBzACAARwByAGEAdQBzAHQAdQBmAGUAbgAtAFAAcgBvAGYAaQBsAFAAcgBvAGYAaQBsAG8AIABnAHIAaQBnAGkAbwAgAGcAZQBuAGUAcgBpAGMAbwBHAGUAbgBlAHIAaQBzAGsAIABnAHIA5QBzAGsAYQBsAGUAcAByAG8AZgBpAGxmbpAacHBepmPPj/Blh072TgCCLDCwMOwwpDDXMO0w1TChMKQw6wOTA7UDvQO5A7oDzAAgA8ADwQO/A8YDrwO7ACADswO6A8EDuQBQAGUAcgBmAGkAbAAgAGcAZQBuAOkAcgBpAGMAbwAgAGQAZQAgAGMAaQBuAHoAZQBuAHQAbwBzAEEAbABnAGUAbQBlAGUAbgAgAGcAcgBpAGoAcwBwAHIAbwBmAGkAZQBsAFAAZQByAGYAaQBsACAAZwByAGkAcwAgAGcAZQBuAOkAcgBpAGMAbw5CDhsOIw5EDh8OJQ5MDioONQ5ADhcOMg4XDjEOSA4nDkQOGwBHAGUAbgBlAGwAIABHAHIAaQAgAFAAcgBvAGYAaQBsAGkAWQBsAGUAaQBuAGUAbgAgAGgAYQByAG0AYQBhAHAAcgBvAGYAaQBpAGwAaQBHAGUAbgBlAHIAaQENAGsAaQAgAHAAcgBvAGYAaQBsACAAcwBpAHYAaQBoACAAdABvAG4AbwB2AGEAVQBuAGkAdwBlAHIAcwBhAGwAbgB5ACAAcAByAG8AZgBpAGwAIABzAHoAYQByAG8BWwBjAGkEHgQxBEkEOAQ5ACAEQQQ1BEAESwQ5ACAEPwRABD4ERAQ4BDsETABHAGUAbgBlAHIAaQBjACAARwByAGEAeQAgAFAAcgBvAGYAaQBsAGUGRQZEBkEAIAYqBjkGMQZKBkEAIABHAHIAYQB5ACAGJwZEBjkGJwZFAAB0ZXh0AAAAAENvcHlyaWdodCAyMDA3IEFwcGxlIEluYy4sIGFsbCByaWdodHMgcmVzZXJ2ZWQuAFhZWiAAAAAAAADzUQABAAAAARbMY3VydgAAAAAAAAABAc0AAP/AAAsIADwAKgEBEQD/xAAfAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgv/xAC1EAACAQMDAgQDBQUEBAAAAX0BAgMABBEFEiExQQYTUWEHInEUMoGRoQgjQrHBFVLR8CQzYnKCCQoWFxgZGiUmJygpKjQ1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4eLj5OXm5+jp6vHy8/T19vf4+fr/2wBDAAICAgICAgMCAgMEAwMDBAUEBAQEBQcFBQUFBQcIBwcHBwcHCAgICAgICAgKCgoKCgoLCwsLCw0NDQ0NDQ0NDQ3/3QAEAAb/2gAIAQEAAD8A/YX+yNW/58rn/v0/+FH9kat/z5XP/fp/8KP7I1b/AJ8rn/v0/wDhR/ZGrf8APlc/9+n/AMKP7I1b/nyuf+/T/wCFH9kat/z5XP8A36f/AAr/0P38ooooor//0f38ooooor//0v38ooooor//0/38ooooor//1P38ooooor//1f3r/tfSf+f23/7+p/jR/a+k/wDP7b/9/U/xo/tfSf8An9t/+/qf40f2vpP/AD+2/wD39T/Gj+19J/5/bf8A7+p/jR/a+k/8/tv/AN/U/wAa/9b9dKKKKKK//9k=', 'base64'));
const paperLayout = (followingPages: 'same' | 'own' | 'none'): DocumentLayout => ({ ...MARIE_STANDARD_LAYOUT, letterPaper: { followingPages, statesSeller: true } });
const paperExtras: Record<string, { letterPaper: { bytes: Uint8Array; mimeType: string }; letterPaperFollowing?: { bytes: Uint8Array; mimeType: string } }> = {
  'layout-letter-paper': { letterPaper: { bytes: paperPng(210, 297, false), mimeType: 'image/png' } },
  'layout-letter-paper-jpeg-rgb': { letterPaper: { bytes: PAPER_JPEG_RGB, mimeType: 'image/jpeg' } },
  'layout-letter-paper-jpeg-gray-own-following': { letterPaper: { bytes: PAPER_JPEG_GRAY, mimeType: 'image/jpeg' }, letterPaperFollowing: { bytes: PAPER_JPEG_RGB, mimeType: 'image/jpeg' } },
  'layout-letter-paper-alpha-own-following': { letterPaper: { bytes: paperPng(210, 297, true), mimeType: 'image/png' }, letterPaperFollowing: { bytes: paperPng(420, 594, false), mimeType: 'image/png' } },
};

// Free text fields and further images (ADR-0050 slice 6): a text and an image with alpha in the letterhead, a bold accent text on every footer, an image with alpha
// and a text at the end of the body of a long document (several pages); the images are PNG (RGBA) made here.
const extrasLayout: DocumentLayout = {
  ...MARIE_STANDARD_LAYOUT,
  extras: [
    { id: 'slogan', area: 'letterhead', anchor: 'left', xMm: 82, yMm: 3, widthMm: 40, maxHeightMm: 8, kind: 'text', text: 'Beratung mit Handschlag', size: 'smaller', bold: false, color: 'text', align: 'left' },
    { id: 'seal', area: 'letterhead', anchor: 'right', xMm: 20, yMm: 2, widthMm: 25, maxHeightMm: 9, kind: 'image' },
    { id: 'member', area: 'footer', anchor: 'left', xMm: 20, yMm: 253, widthMm: 80, maxHeightMm: 8, kind: 'text', text: 'Mitglied der Wirtschaftskammer', size: 'normal', bold: true, color: 'accent', align: 'left' },
    { id: 'signature', area: 'bodyEnd', place: 'right', widthMm: 50, maxHeightMm: 25, spaceAboveMm: 10, kind: 'image' },
    { id: 'thanks', area: 'bodyEnd', place: 'center', widthMm: 100, maxHeightMm: 20, spaceAboveMm: 6, kind: 'text', text: 'Vielen Dank für Ihr Vertrauen!\nŁukasz Kovač', size: 'larger', bold: false, color: 'accent', align: 'center' },
  ],
};
const extraImages = { seal: { bytes: paperPng(60, 20, true), mimeType: 'image/png' }, signature: { bytes: paperPng(100, 50, true), mimeType: 'image/png' } };

// An own font (ADR-0050 slice 6): the Lora files read as bytes stand for an uploaded font (regular and bold; no italic), used as base font and as heading font.
// The buyer's name is Greek, which Lora lacks: that run is drawn in Inter, so the document embeds a second family and must still be PDF/A.
const ownFontRef = 'own:00000000-0000-7000-8000-000000000001';
const ownFonts: OwnFontFiles = { [ownFontRef]: { regular: new Uint8Array(readFileSync(LAYOUT_FONTS.lora.files.regular)), bold: new Uint8Array(readFileSync(LAYOUT_FONTS.lora.files.bold)) } };
const ownFontLayout: DocumentLayout = { ...MARIE_STANDARD_LAYOUT, type: { ...MARIE_STANDARD_LAYOUT.type, baseFont: ownFontRef as 'inter', headingFont: ownFontRef as 'inter' } };
const greekBuyer = { ...toPrintable(domesticStandard), buyer: { ...toPrintable(domesticStandard).buyer, name: 'Ελληνικά Ωμέγα Beratung' } };
const ownFontExtras: Record<string, { ownFonts: OwnFontFiles }> = { 'layout-own-font': { ownFonts }, 'layout-own-font-glyph-fallback-long': { ownFonts } };

// An own font with CFF outlines (OpenType, `OTTO`): no such font is in the repository, so a person gives the path of one (it needs the characters of REQUIRED_FONT_CHARACTERS) in
// MARIE_VALIDATE_OTF; without it the case is skipped. The one file stands for regular and bold. Do not commit the font.
const otfPath = process.env['MARIE_VALIDATE_OTF'];
const otfRef = 'own:00000000-0000-7000-8000-000000000002';
const otfCases: Array<[string, Invoice, PrintableInvoice, DocumentLayout]> = [];
if (otfPath === undefined || !existsSync(otfPath)) {
  console.log('skipped layout-own-font-otf: set MARIE_VALIDATE_OTF to the path of an OpenType (CFF) font file');
} else {
  const otf = new Uint8Array(readFileSync(otfPath));
  ownFontExtras['layout-own-font-otf'] = { ownFonts: { [otfRef]: { regular: otf, bold: otf } } };
  otfCases.push(['layout-own-font-otf', domesticStandard, toPrintable(domesticStandard), { ...MARIE_STANDARD_LAYOUT, type: { ...MARIE_STANDARD_LAYOUT.type, baseFont: otfRef as 'inter', headingFont: otfRef as 'inter' } }]);
}

/** A type size of its own for every block, at the upper end, and the block with the number and the dates as a strip below the address field. */
const blockLayoutCase: DocumentLayout = {
  ...MARIE_STANDARD_LAYOUT,
  type: { ...MARIE_STANDARD_LAYOUT.type, sizes: { businessName: 18, contact: 10, returnAddress: 7, recipient: 12, infoBlock: 10, title: 24, text: 11, table: 11, totals: 11, payment: 10, footer: 9 } },
  infoBlock: { free: { anchor: 'left', xMm: 20, yMm: 92, widthMm: 170, maxHeightMm: 19 } },
};

/** A closing text of a person: several paragraphs over more than one page, and a note of the XML (BT-22) next to the legal note. */
const closingText = Array.from({ length: 40 }, (_, index) => `${index + 1}. Danke für den Auftrag & bis bald: „Wir freuen uns auf die Zusammenarbeit.“ <Zahlung> bitte mit Rechnungsnummer.`).join('\n\n');

const layoutCases: Array<[string, Invoice, PrintableInvoice, DocumentLayout]> = [
  ['layout-closing-text', { ...euReverseCharge, notes: ['Rechtlicher Hinweis', closingText] }, { ...toPrintable(euReverseCharge), closingText }, MARIE_STANDARD_LAYOUT],
  ['layout-own-font', domesticStandard, toPrintable(domesticStandard), ownFontLayout],
  ['layout-own-font-glyph-fallback-long', longInvoice(64), { ...toPrintable(longInvoice(64)), buyer: { ...toPrintable(longInvoice(64)).buyer, name: greekBuyer.buyer.name } }, ownFontLayout],
  ['layout-extras-long', longInvoice(64), toPrintable(longInvoice(64)), extrasLayout],
  ['layout-letter-paper', domesticStandard, toPrintable(domesticStandard), paperLayout('same')],
  ['layout-letter-paper-jpeg-rgb', domesticStandard, toPrintable(domesticStandard), paperLayout('same')],
  ['layout-letter-paper-jpeg-gray-own-following', longInvoice(64), toPrintable(longInvoice(64)), paperLayout('own')],
  ['layout-letter-paper-alpha-own-following', longInvoice(64), toPrintable(longInvoice(64)), paperLayout('own')],
  ['layout-lora-form-a-window-right', domesticStandard, toPrintable(domesticStandard), fontLayout],
  ['layout-lora-long', longInvoice(64), toPrintable(longInvoice(64)), fontLayout],
  ['layout-footer-four-columns', domesticStandard, { ...toPrintable(domesticStandard), buyer: { ...toPrintable(domesticStandard).buyer, name: 'Łukasz Kovač' } }, footerLayoutCase],
  ['layout-free-positions', domesticStandard, toPrintable(domesticStandard), freeLayoutCase],
  ['layout-info-spread', domesticStandard, toPrintable(domesticStandard), { ...MARIE_STANDARD_LAYOUT, infoBlock: { arrangement: 'spread' } }],
  ['layout-block-sizes-info-strip', finalTwoAdvances.invoice, finalPrintable(finalTwoAdvances), blockLayoutCase],
  ['layout-footer-final-invoice', finalTwoAdvances.invoice, finalPrintable(finalTwoAdvances), footerLayoutCase],
];

// Contact persons and electronic addresses (ADR-0071): BT-10, BG-6, BG-9 and BT-49 with a scheme other than EM; a person, and a department only.
const withContacts = (person: boolean): Invoice => ({
  ...domesticStandard,
  buyerReference: '04011000-12345-67',
  seller: { ...domesticStandard.seller, contact: { personName: 'Erika Muster', phone: '+43 1 234567', email: 'rechnung@example.com' } },
  buyer: {
    ...domesticStandard.buyer,
    electronicAddress: person ? { address: '04011000-12345-67', scheme: '0204' } : { address: 'DE123456789', scheme: '9930' },
    contact: person ? { personName: 'Łukasz Wiśniewski', phone: '+49 30 123456', email: 'lukasz@example.org' } : { departmentName: 'Einkauf', email: 'einkauf@example.org' },
  },
});
const contactCases: Array<[string, Invoice, PrintableInvoice]> = [true, false].map((person) => {
  const invoice = withContacts(person);
  const printable = toPrintable(invoice);
  return [person ? 'contact-person' : 'contact-department', invoice, { ...printable, buyerReference: invoice.buyerReference, buyer: { ...printable.buyer, attention: person ? 'Łukasz Wiśniewski' : 'Einkauf' } }];
});

const cases: Array<[string, Invoice, 'spike' | 'layout' | PrintableInvoice]> = [
  ...Object.entries(samples).map(([name, invoice]): [string, Invoice, 'spike' | 'layout'] => [name, invoice, 'spike']),
  ...Object.entries(samples).map(([name, invoice]): [string, Invoice, 'spike' | 'layout'] => [`layout-${name}`, invoice, 'layout']),
  ['layout-long', longInvoice(64), 'layout'],
];

let failed = false;
const everything: Array<[string, Invoice, 'spike' | 'layout' | PrintableInvoice, DocumentLayout?]> = [...cases, ...advanceFinalCases, ...discountCases, ...unitCases, ...contactCases, ...layoutCases, ...otfCases];
for (const [name, invoice, kind, layout] of everything) {
  const pdfPath = join(out, `${name}.pdf`);
  const xmlPath = join(out, `${name}.xml`);
  writeFileSync(xmlPath, writeCii(invoice));
  const createdAt = new Date('2026-11-25T12:00:00Z');
  writeFileSync(
    pdfPath,
    kind === 'spike'
      ? await renderHybridInvoice(invoice, { labels: labelsDeAt, createdAt, producer: 'MARIE (spike)' })
      : await renderInvoicePdf(typeof kind === 'string' ? toPrintable(invoice) : kind, { createdAt, producer: 'MARIE', embeddedXml: writeCii(invoice), ...(layout !== undefined && { layout }), ...paperExtras[name], ...ownFontExtras[name], ...(name === 'layout-extras-long' && { extraImages }) }),
  );

  let report: string;
  try {
    report = execFileSync('java', ['-jar', join(tools, jar), '--action', 'validate', '--source', pdfPath, '--disable-file-logging'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    report = String((error as { stdout?: string }).stdout ?? error);
  }
  writeFileSync(join(out, `${name}.report.xml`), report);

  const valid = /<summary status="valid"\s*\/>\s*<\/validation>/.test(report);
  failed ||= !valid;
  console.log(`${valid ? 'valid  ' : 'INVALID'} ${name}`);
  if (!valid) {
    for (const match of report.matchAll(/<(error|exception)[^>]*>([\s\S]*?)<\/\1>/g)) {
      console.log(`  ${match[0].replace(/\s+/g, ' ').slice(0, 400)}`);
    }
  }
}
process.exit(failed ? 1 : 0);
