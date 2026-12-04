/**
 * Uploaded files are hostile (docs/ARCHITECTURE.md 8). The type of a file is
 * decided here, from its first bytes, and nowhere else: the name and the type
 * the client claims are never consulted. Nothing is parsed, rendered or run;
 * the sniffer only looks at the beginning of the bytes (and, for XML, at the
 * text of the prologue).
 *
 * Allowed for now: PDF, JPEG, PNG, XML (structured e-invoices and bank
 * statements, stored but not parsed here) and CSV text (bank statements: plain
 * text with a separator in its first line, no control characters, nothing that
 * starts like markup, JSON or a script). XML and CSV in UTF-16 with a byte order mark are accepted only where the caller asks
 * for it (bank statements: some banks export that way); the same checks then run on the decoded text.
 * Everything else is refused, including HTML, SVG, scripts,
 * archives (a ZIP can be a Word or Excel file, a ZUGFeRD attachment bundle or
 * an executable payload) and executables.
 *
 * This is a gate against disguise, not a proof of harmlessness: a file that
 * starts like a PDF can still be a malformed or malicious PDF. The server
 * parses PDFs only in a single-use child process with a memory limit
 * (@marie/isolate, docs/spikes/0039); images are not covered by that.
 */
import { FileError } from './errors.js';

export type AllowedMimeType = 'application/pdf' | 'image/jpeg' | 'image/png' | 'application/xml' | 'text/csv' | 'application/json';

export const ALLOWED_MIME_TYPES: readonly AllowedMimeType[] = ['application/pdf', 'image/jpeg', 'image/png', 'application/xml', 'text/csv', 'application/json'];

const startsWith = (bytes: Uint8Array, signature: readonly number[], offset = 0): boolean =>
  bytes.length >= offset + signature.length && signature.every((byte, index) => bytes[offset + index] === byte);

const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];

/** Longest stretch of an XML file looked at for the prologue and the root element. */
const XML_HEAD_BYTES = 4096;
/** Root elements (checked by both QName and local name) that make an XML file active content or markup for a browser: refused. */
const FORBIDDEN_XML_ROOTS = new Set(['html', 'svg', 'script', 'stylesheet', 'transform', 'xhtml', 'schema']);
const FORBIDDEN_XML_NAMESPACES = new Set(['http://www.w3.org/2000/svg', 'http://www.w3.org/1999/xhtml']);

const hasUtf16Bom = (bytes: Uint8Array): boolean => bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));

/** The head of a UTF-16 file with a byte order mark as text (without the mark), or `undefined` when it is not valid UTF-16. */
function decodeUtf16Head(bytes: Uint8Array, limit: number): string | undefined {
  const decoder = new TextDecoder(bytes[0] === 0xff ? 'utf-16le' : 'utf-16be', { fatal: true });
  // Whole code units only. The cut of a long file may fall inside a surrogate pair: give one unit back.
  for (const cut of bytes.length > limit ? [0, 2] : [0]) {
    const end = 2 + Math.floor((Math.min(bytes.length, limit) - 2 - cut) / 2) * 2;
    try {
      return decoder.decode(bytes.subarray(2, Math.max(2, end)));
    } catch {
      // try the shorter cut
    }
  }
  return undefined;
}

function sniffXml(bytes: Uint8Array, utf16: boolean): boolean {
  if (hasUtf16Bom(bytes)) {
    if (!utf16) return false;
    const decoded = decodeUtf16Head(bytes, XML_HEAD_BYTES);
    return decoded !== undefined && xmlTextAllowed(decoded);
  }
  // Otherwise strict UTF-8 only: a file in another encoding, or with stray bytes, is not accepted as XML.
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
  return text !== undefined && xmlTextAllowed(text);
}

/** The checks on the decoded head of an XML file: prologue, root element and its namespaces. */
function xmlTextAllowed(text: string): boolean {
  if (text.includes('\u0000')) return false;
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
  const qname = root[1].toLowerCase();
  const colon = qname.indexOf(':');
  const local = colon >= 0 ? qname.slice(colon + 1) : qname;
  if (FORBIDDEN_XML_ROOTS.has(qname) || FORBIDDEN_XML_ROOTS.has(local)) return false;
  const startTag = /^<[^\s/>]+(?:[^>"']|"[^"]*"|'[^']*')*[/>]?/.exec(rest)?.[0] ?? rest;
  for (const ns of startTag.matchAll(/\bxmlns(?::[\w.-]+)?\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const uri = (ns[1] ?? ns[2] ?? '').trim().toLowerCase();
    if (FORBIDDEN_XML_NAMESPACES.has(uri)) return false;
  }
  // An entity declaration anywhere in the head, even without a DOCTYPE the parser would reject, is a red flag.
  if (/<!ENTITY/i.test(text)) return false;
  return true;
}

/** Longest stretch of a CSV file looked at. */
const CSV_HEAD_BYTES = 64 * 1024;

/**
 * Plain text that looks like a delimited table: no control characters except tab and line breaks, a separator in the first
 * non-blank line, and a first character that is not markup, JSON or the start of a script. UTF-8 (with or without a BOM) or
 * a single-byte encoding such as windows-1252 (bank exports often use it); the encoding is the parser's business later.
 */
function sniffCsv(bytes: Uint8Array, utf16: boolean): boolean {
  if (hasUtf16Bom(bytes)) {
    if (!utf16) return false;
    const decoded = decodeUtf16Head(bytes, CSV_HEAD_BYTES);
    // The same control characters as below, on code units.
    return decoded !== undefined && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(decoded) && csvTextAllowed(decoded);
  }
  const head = bytes.subarray(0, Math.min(bytes.length, CSV_HEAD_BYTES));
  for (const byte of head) {
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) return false;
    if (byte === 0x7f) return false;
  }
  // A UTF-8 BOM, else the bytes as latin1 (never fails): the checks below only look at ASCII characters.
  const offset = head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf ? 3 : 0;
  return csvTextAllowed(new TextDecoder('latin1').decode(head.subarray(offset)));
}

/** The checks on the decoded head of a delimited text file. */
function csvTextAllowed(text: string): boolean {
  const firstLine = text.split(/\r\n|\n|\r/).find((line) => line.trim() !== '');
  if (firstLine === undefined || !/[;,\t]/.test(firstLine)) return false;
  const lead = firstLine.trimStart();
  if (/^[<{[]/.test(lead) || lead.startsWith('#!') || lead.startsWith('%')) return false;
  // Markup that a browser would run, wherever it sits in the head.
  if (/<\s*(!doctype|html|head|body|script|svg|iframe|object|embed|img|link|meta|style|form|a\s)/i.test(text)) return false;
  return true;
}

/**
 * A JSON object document (the transaction file of an old system's export): after an optional byte order mark and white space
 * an opening brace, then the first key, and strict UTF-8 over the head. Deliberately NOT part of `sniffMimeType`: JSON is
 * accepted only where the caller asks for it (`allowJson`), and a stored JSON file is served as an opaque download, never
 * inline. Only the beginning is looked at; the parser of the format checks the rest.
 */
export function sniffJsonDocument(bytes: Uint8Array): boolean {
  let text: string | undefined;
  for (let cut = 0; cut <= 3 && text === undefined; cut += 1) {
    const end = bytes.length > XML_HEAD_BYTES ? XML_HEAD_BYTES - cut : bytes.length;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end));
    } catch {
      if (bytes.length <= XML_HEAD_BYTES) return false;
    }
  }
  if (text === undefined || text.includes('\u0000')) return false;
  const rest = (text.startsWith('\uFEFF') ? text.slice(1) : text).replace(/^\s+/, '');
  return /^\{\s*"[^"\\]{1,100}"\s*:/.test(rest);
}

/**
 * The allowed type the bytes start like, or `undefined`. XML and CSV in UTF-16 (with a byte order mark) count only with
 * `utf16`; without it such a file is no allowed type, so a stored one is served as an opaque download.
 */
export function sniffMimeType(bytes: Uint8Array, options: { readonly utf16?: boolean } = {}): AllowedMimeType | undefined {
  const utf16 = options.utf16 === true;
  if (startsWith(bytes, PDF)) return 'application/pdf';
  if (startsWith(bytes, PNG)) return 'image/png';
  if (startsWith(bytes, JPEG)) return 'image/jpeg';
  if (sniffXml(bytes, utf16)) return 'application/xml';
  if (sniffCsv(bytes, utf16)) return 'text/csv';
  return undefined;
}

export const DEFAULT_MAX_FILE_BYTES = 20 * 1024 * 1024;

/**
 * Size and type checks of an upload. Throws `FileError`; returns the sniffed type. Delimited text (`text/csv`) is accepted
 * only where the caller says so (`allowCsv`: bank statements); receipts and the other uploads refuse it. The same holds
 * for XML and CSV in UTF-16 (`allowUtf16`).
 */
export function checkUpload(
  bytes: Uint8Array,
  options: { readonly maxBytes?: number; readonly allowCsv?: boolean; readonly allowJson?: boolean; readonly allowUtf16?: boolean } = {},
): AllowedMimeType {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_FILE_BYTES;
  if (bytes.length === 0) throw new FileError('empty_file', 'The file is empty.');
  if (bytes.length > maxBytes) {
    throw new FileError('file_too_large', `The file is ${bytes.length} bytes; the limit is ${maxBytes} bytes.`);
  }
  const mime = sniffMimeType(bytes, { utf16: options.allowUtf16 === true });
  if (mime === undefined && options.allowJson === true && sniffJsonDocument(bytes)) return 'application/json';
  if (mime === undefined || (mime === 'text/csv' && options.allowCsv !== true)) {
    throw new FileError(
      'unsupported_file_type',
      options.allowCsv === true
        ? 'Only PDF, JPEG, PNG, XML and CSV text files are accepted; the content of this file is none of them.'
        : 'Only PDF, JPEG, PNG and XML files are accepted; the content of this file is none of them.',
    );
  }
  return mime;
}
