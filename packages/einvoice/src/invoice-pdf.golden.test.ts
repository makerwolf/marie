/**
 * Golden hashes of the legacy rendering (no layout), recorded from the renderer BEFORE it was made to draw from a layout
 * (ADR-0050 slice 1). A document issued before layouts is rendered again from its snapshot and must give the same bytes,
 * or reopening it reports a change where there is none. NEVER update a hash here: a difference is a bug in the renderer.
 */
import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { advanceDated, advanceNoTime, advancePrintable, finalCovered, finalLong, finalPrintable, finalTwoAdvances } from '../samples/advance-final.js';
import { discountAmountGrossMode, discountPercentTwoRates, discountPrintable } from '../samples/discount.js';
import { cancellation, discountedWithPeriod, domesticStandard, euReverseCharge, smallBusiness } from '../samples/invoices.js';
import { longInvoice, toPrintable } from '../samples/printable.js';
import { renderInvoicePdf, writeCii, type PrintableInvoice } from './index.js';

const createdAt = new Date('2026-11-25T12:00:00Z');
const options = { createdAt, producer: 'MARIE golden' };
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function tinyPng(width: number, height: number): Uint8Array {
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
  header[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x33)]);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return new Uint8Array(Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk('IEND', Buffer.alloc(0))]));
}
const logo = { bytes: tinyPng(120, 40), mimeType: 'image/png' };

const estimateLabels = { ...toPrintable(domesticStandard).labels, estimateNumber: 'Angebotsnummer', estimateDate: 'Angebotsdatum', validUntil: 'Gültig bis' };
const withScan = (printable: PrintableInvoice): PrintableInvoice => ({ ...printable, scanToPay: true });
const finalLongSample = finalLong();

interface Case {
  readonly printable: PrintableInvoice;
  readonly extra?: { logo?: typeof logo; embeddedXml?: string };
  readonly hash: string;
}

const CASES: Record<string, Case> = {
  'domestic standard': { printable: toPrintable(domesticStandard), hash: 'a22883beea5f7e81e64042ae3e174d3dc8ab5b274288a51f2b00d497457fb451'},
  'domestic standard with logo and xml': { printable: toPrintable(domesticStandard), extra: { logo, embeddedXml: writeCii(domesticStandard) }, hash: '10b65f864c78cfbe63bf2ee46f3f827de8631bdd939d179ab3fc909fb81eb4d7'},
  'two rates with xml': { printable: toPrintable(discountedWithPeriod), extra: { embeddedXml: writeCii(discountedWithPeriod) }, hash: '7ae58a370f3709d3606d7df09b29734aa58fcdbe9723acde495f91337b8ca3f1'},
  'eu reverse charge': { printable: toPrintable(euReverseCharge), hash: 'ac1670f0580a3cc7e9ca53ac8d5aafc2ad8ea9a3a3da8e4feeede04ec4a2ae33'},
  'small business': { printable: toPrintable(smallBusiness), hash: 'cf32491f749efb62843e6d3a0548d3826ee9a5d18df603a2df9af47db1495601'},
  'draft': { printable: toPrintable(domesticStandard, { isDraft: true }), hash: 'ba16c82391efe677af44129a28a9a9ae711e9c1bf0622a511d49f82134fe3e4e'},
  'draft with logo': { printable: toPrintable(domesticStandard, { isDraft: true }), extra: { logo }, hash: '0390ded00347df594066557b195095602874184773616ac2938b45c2d3c0e54f'},
  'english': { printable: toPrintable(domesticStandard, { locale: 'en' }), hash: '416422290576c27758d3f9b5e1c949e222dbed37a40690382ccacfa6ea30b31e'},
  'estimate': {
    printable: { ...toPrintable(domesticStandard), title: 'Angebot', kind: 'estimate', validUntil: '2026-12-31', labels: estimateLabels },
    hash: '600d48d378497fc18e369834c659044e3a7a2cb184cf93beaf6aed1bc715b910'
  },
  'cancellation with reference': { printable: { ...toPrintable(cancellation), reference: 'Storno zu Rechnung 2026-0001 vom 10.05.2026', priceModeText: 'Preise netto' }, hash: '83516af0913ed2769932a1267e9cc89c3ecd10f193a30cf04426c799f745898d'},
  'many notes and payment terms': { printable: { ...toPrintable(domesticStandard), notes: Array.from({ length: 5 }, (_, i) => `Hinweis ${i + 1}`) }, hash: '373237c6024200ebee471cd82d887ff93c449cb691cca19775282f17931fbf59'},
  'document discount percent, two rates': { printable: discountPrintable(discountPercentTwoRates, { percentBp: 1000 }), hash: 'ec63ce73a6e97770bed732242f5c947e3d35c6cede2ad05b49725af249c1900f'},
  'document discount amount, english': { printable: discountPrintable(discountAmountGrossMode, { locale: 'en' }), hash: '2f8984e2ebed14b6cbeb2e53950cf80ed7a3ecbc8fe5e6f8eb72b464a3e0a701'},
  'advance dated': { printable: advancePrintable(advanceDated, 'dated'), extra: { embeddedXml: writeCii(advanceDated) }, hash: '3562346d54923e5f43dcd2a8148b8a8278a599e326f9ea49f0e5e848c4a9a57c'},
  'advance, no time agreed': { printable: advancePrintable(advanceNoTime, 'none_agreed'), hash: 'e43d96863de6c6c58c2d2c09cb16d01c8ee928b30c1c2a779c38c45ff2df097b'},
  'final, two advances': { printable: finalPrintable(finalTwoAdvances), extra: { embeddedXml: writeCii(finalTwoAdvances.invoice) }, hash: '082410a95a9a8ebdb183de2a7f9808507002b559e739ac74748a5946e7ec45fc'},
  'final, covered, english': { printable: finalPrintable(finalCovered, { locale: 'en' }), hash: '76a7f5cbea2e386c93ec2ef955f8cd3ee3306e8d02ef0d21dffbf9edad34dc30'},
  'final, long': { printable: finalPrintable(finalLongSample, { lines: finalLongSample.lines }), hash: 'f93be5b7ec25f453f36048737df080a0a3867781bf887dfc2423bd36d35cf80a'},
  'sixty lines': { printable: toPrintable(longInvoice(60)), hash: '4f30ba4367f1c51c6a17ad2459839db341a11f38511f0dfaa31e396d02e37db7'},
  'sixty lines with logo': { printable: toPrintable(longInvoice(60)), extra: { logo }, hash: 'e03a4a8b24e15d8b03c4e4b35ee23c6af21929514a01b4beab837db51ae0e535'},
  'scan to pay': { printable: withScan(toPrintable(domesticStandard)), hash: 'dfa30693772154ed20af9ca607b969b58b4e78b26f8866e7c67fcaf0a66d3b4e'},
  'scan to pay, english': { printable: withScan(toPrintable(domesticStandard, { locale: 'en' })), hash: '411c880aba64af1f973ae869f35549854de5a8e8d3c18172bac2800f716f9670'},
  'scan to pay, long': { printable: withScan(toPrintable(longInvoice(64))), hash: '4e46c7d2e63d9ac8b0d07038c97ab465b321a9fe1a3131388572d129b926a059'},
  'scan to pay, crowded': { printable: withScan({ ...toPrintable(domesticStandard), notes: Array.from({ length: 12 }, (_, i) => `Hinweis ${i + 1}`) }), hash: 'e63b03c556bb9c7460ed34fa764372ff9b319bf8b3a4ade88669c31be9a75633'},
  'scan to pay, final': { printable: withScan(finalPrintable(finalTwoAdvances)), hash: '8d1aefa9c791f9266a24acad6e44c221d22daeab8acfc6957d9d8e131bb9dd06'},
  'footer text and logo, english': { printable: { ...toPrintable(domesticStandard, { locale: 'en' }), footerText: 'Jurisdiction Salzburg. '.repeat(6) }, extra: { logo }, hash: 'da38569b87110f0ebcf01ef65afbbdef34b6e0cf1b1c4232eaa560b3986696b2'},
};

describe('the legacy rendering (no layout) keeps its bytes', () => {
  for (const [name, entry] of Object.entries(CASES)) {
    it(name, async () => {
      const bytes = await renderInvoicePdf(entry.printable, { ...options, ...entry.extra });
      if (process.env['MARIE_PRINT_GOLDEN'] === '1') console.log(`GOLDEN ${JSON.stringify(name)}: '${sha(bytes)}'`);
      else expect(sha(bytes)).toBe(entry.hash);
    });
  }
});
