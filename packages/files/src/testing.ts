/**
 * Tiny byte sequences for tests, built from code: the repository holds no
 * documents or images (scripts/check-files.mjs). They have the beginning a
 * real file has, and nothing else.
 */
import { crc32, deflateSync } from 'node:zlib';

const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

/** A PDF-looking file; `salt` makes the bytes (and the hash) differ. */
export const samplePdf = (salt = ''): Uint8Array => text(`%PDF-1.7\n% sample ${salt}\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`);

export const samplePng = (salt = 0): Uint8Array =>
  concat(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), text('IHDR sample'), Uint8Array.from([salt & 0xff]));

/** A real, decodable PNG (8-bit RGB, one colour); `shade` changes the colour and so the hash. */
export const sampleImagePng = (width = 4, height = 2, shade = 0x33): Uint8Array => {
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
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, shade)]);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return new Uint8Array(Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk('IEND', Buffer.alloc(0))]));
};

/** A JPEG that starts like a CMYK one: four colour components in its frame header. */
export const sampleCmykJpeg = (): Uint8Array =>
  Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x14, 0x08, 0x00, 0x10, 0x00, 0x10, 0x04, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9]);

export const sampleJpeg = (salt = 0): Uint8Array =>
  concat(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]), text('JFIF sample'), Uint8Array.from([salt & 0xff, 0xff, 0xd9]));

export const sampleXml = (salt = ''): Uint8Array =>
  text(`<?xml version="1.0" encoding="UTF-8"?>\n<rsm:CrossIndustryInvoice xmlns:rsm="urn:example:invoice"><!-- ${salt} --></rsm:CrossIndustryInvoice>\n`);

export { concat as concatBytes, text as textBytes };
