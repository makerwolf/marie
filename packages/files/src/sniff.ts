/**
 * Uploaded files are hostile (docs/ARCHITECTURE.md 8). The type of a file is
 * decided here, from its first bytes, and nowhere else: the name and the type
 * the client claims are never consulted. Nothing is parsed, rendered or run;
 * the sniffer only looks at the beginning of the bytes (and, for XML, at the
 * text of the prologue).
 *
 * Allowed for now: PDF, JPEG, PNG and XML (structured e-invoices, stored but
 * not parsed). Everything else is refused, including HTML, SVG, scripts,
 * archives (a ZIP can be a Word or Excel file, a ZUGFeRD attachment bundle or
 * an executable payload) and executables.
 *
 * This is a gate against disguise, not a proof of harmlessness: a file that
 * starts like a PDF can still be a malformed or malicious PDF. Parsers
 * for such files belong in isolated services (a later slice).
 */
import { FileError } from './errors.js';

export type AllowedMimeType = 'application/pdf' | 'image/jpeg' | 'image/png' | 'application/xml';

export const ALLOWED_MIME_TYPES: readonly AllowedMimeType[] = ['application/pdf', 'image/jpeg', 'image/png', 'application/xml'];

const startsWith = (bytes: Uint8Array, signature: readonly number[], offset = 0): boolean =>
  bytes.length >= offset + signature.length && signature.every((byte, index) => bytes[offset + index] === byte);

const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];

/** Longest stretch of an XML file looked at for the prologue and the root element. */
const XML_HEAD_BYTES = 4096;
/** Root elements that make an XML file active content or markup for a browser: refused. */
const FORBIDDEN_XML_ROOTS = new Set(['html', 'svg', 'script', 'xsl:stylesheet', 'xsl:transform', 'xhtml', 'xs:schema']);

function sniffXml(bytes: Uint8Array): boolean {
  // Strict UTF-8 only: a file in another encoding, or with stray bytes, is not accepted as XML.
  let text: string | undefined;
  // The cut of a long file may fall inside a multi-byte character: give up to three bytes back.
  for (let cut = 0; cut <= 3 && text === undefined; cut += 1) {
    const end = bytes.length > XML_HEAD_BYTES ? XML_HEAD_BYTES - cut : bytes.length;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end));
    } catch {
      if (bytes.length <= XML_HEAD_BYTES) return false;
    }
  }
  if (text === undefined || text.includes('\u0000')) return false;
  let rest = text.startsWith('﻿') ? text.slice(1) : text;
  rest = rest.replace(/^\s+/, '');
  if (!rest.startsWith('<')) return false;
  // Declaration, comments and processing instructions may precede the root element.
  for (;;) {
    if (rest.startsWith('<?')) {
      const end = rest.indexOf('?>');
      if (end < 0) return false;
      // A stylesheet instruction would make a browser transform the file.
      if (/^<\?xml-stylesheet/i.test(rest)) return false;
      rest = rest.slice(end + 2).replace(/^\s+/, '');
    } else if (rest.startsWith('<!--')) {
      const end = rest.indexOf('-->');
      if (end < 0) return false;
      rest = rest.slice(end + 3).replace(/^\s+/, '');
    } else {
      break;
    }
  }
  // No document type declaration at all: e-invoice formats have none, and it is where entities are declared.
  if (/^<!/.test(rest)) return false;
  const root = /^<([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)[\s/>]/.exec(rest);
  if (root?.[1] === undefined) return false;
  if (FORBIDDEN_XML_ROOTS.has(root[1].toLowerCase())) return false;
  // An entity declaration anywhere in the head, even without a DOCTYPE the parser would reject, is a red flag.
  if (/<!ENTITY/i.test(text)) return false;
  return true;
}

/** The allowed type the bytes start like, or `undefined`. */
export function sniffMimeType(bytes: Uint8Array): AllowedMimeType | undefined {
  if (startsWith(bytes, PDF)) return 'application/pdf';
  if (startsWith(bytes, PNG)) return 'image/png';
  if (startsWith(bytes, JPEG)) return 'image/jpeg';
  if (sniffXml(bytes)) return 'application/xml';
  return undefined;
}

export const DEFAULT_MAX_FILE_BYTES = 20 * 1024 * 1024;

/** Size and type checks of an upload. Throws `FileError`; returns the sniffed type. */
export function checkUpload(bytes: Uint8Array, options: { readonly maxBytes?: number } = {}): AllowedMimeType {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_FILE_BYTES;
  if (bytes.length === 0) throw new FileError('empty_file', 'The file is empty.');
  if (bytes.length > maxBytes) {
    throw new FileError('file_too_large', `The file is ${bytes.length} bytes; the limit is ${maxBytes} bytes.`);
  }
  const mime = sniffMimeType(bytes);
  if (mime === undefined) {
    throw new FileError('unsupported_file_type', 'Only PDF, JPEG, PNG and XML files are accepted; the content of this file is none of them.');
  }
  return mime;
}
