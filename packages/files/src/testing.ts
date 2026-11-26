/**
 * Tiny byte sequences for tests, built from code: the repository holds no
 * documents or images (scripts/check-files.mjs). They have the beginning a
 * real file has, and nothing else.
 */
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

export const sampleJpeg = (salt = 0): Uint8Array =>
  concat(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]), text('JFIF sample'), Uint8Array.from([salt & 0xff, 0xff, 0xd9]));

export const sampleXml = (salt = ''): Uint8Array =>
  text(`<?xml version="1.0" encoding="UTF-8"?>\n<rsm:CrossIndustryInvoice xmlns:rsm="urn:example:invoice"><!-- ${salt} --></rsm:CrossIndustryInvoice>\n`);

export { concat as concatBytes, text as textBytes };
