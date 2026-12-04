/**
 * Pre-verifies embedded PDF attachment streams before passing a PDF to pdfjs's
 * unbounded `getAttachmentContent()` (which decodes full FlateDecode streams in
 * memory before returning bytes).
 *
 * Uses bounded decoding (`zlib.inflateSync` with `maxOutputLength`) so a
 * compressed bomb aborts at `maxAttachmentBytes + 1` bytes in milliseconds, and
 * fails closed (omits or marks `{ ok: false }`) for unknown filters, encrypted
 * PDFs, or unparseable stream layouts.
 */
import { inflateSync } from 'node:zlib';

export interface StreamLimitResult {
  readonly ok: boolean;
  readonly byteLength?: number;
}

type PdfDict = Map<string, PdfVal>;
interface PdfRef {
  readonly ref: readonly [number, number];
}
interface PdfStr {
  readonly bytes: Uint8Array;
}
type PdfVal = null | boolean | number | string | PdfRef | PdfStr | PdfVal[] | PdfDict;

interface ParsedObject {
  readonly objNum: number;
  readonly genNum: number;
  readonly value: PdfVal;
  readonly streamStart?: number;
  readonly streamEnd?: number;
}

const isRef = (v: PdfVal | undefined): v is PdfRef => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Map) && 'ref' in v;
const isStr = (v: PdfVal | undefined): v is PdfStr => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Map) && 'bytes' in v;
const isDict = (v: PdfVal | undefined): v is PdfDict => v instanceof Map;

const isPdfWs = (ch: number): boolean => ch === 0x00 || ch === 0x09 || ch === 0x0a || ch === 0x0c || ch === 0x0d || ch === 0x20;
const isDelimiter = (ch: number): boolean =>
  ch === 0x28 || ch === 0x29 || ch === 0x3c || ch === 0x3e || ch === 0x5b || ch === 0x5d || ch === 0x7b || ch === 0x7d || ch === 0x2f || ch === 0x25;

class Reader {
  readonly text: string;
  readonly raw: Uint8Array;
  pos: number;
  readonly end: number;

  constructor(text: string, raw: Uint8Array, start = 0, end = text.length) {
    this.text = text;
    this.raw = raw;
    this.pos = start;
    this.end = end;
  }

  skipWs(): void {
    while (this.pos < this.end) {
      const ch = this.text.charCodeAt(this.pos);
      if (isPdfWs(ch)) {
        this.pos += 1;
        continue;
      }
      if (ch === 0x25) {
        while (this.pos < this.end) {
          const c = this.text.charCodeAt(this.pos);
          this.pos += 1;
          if (c === 0x0a || c === 0x0d) break;
        }
        continue;
      }
      break;
    }
  }

  peek(): number {
    this.skipWs();
    return this.pos < this.end ? this.text.charCodeAt(this.pos) : -1;
  }

  readName(): string {
    this.pos += 1; // skip '/'
    let out = '';
    while (this.pos < this.end) {
      const ch = this.text.charCodeAt(this.pos);
      if (isPdfWs(ch) || isDelimiter(ch)) break;
      if (ch === 0x23 && this.pos + 2 < this.end) {
        const hex = this.text.slice(this.pos + 1, this.pos + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          this.pos += 3;
          continue;
        }
      }
      out += this.text[this.pos];
      this.pos += 1;
    }
    return out;
  }

  readLiteralString(): PdfStr {
    this.pos += 1; // skip '('
    const out: number[] = [];
    let depth = 1;
    while (this.pos < this.end && depth > 0) {
      const ch = this.text.charCodeAt(this.pos);
      this.pos += 1;
      if (ch === 0x28) {
        depth += 1;
        out.push(ch);
      } else if (ch === 0x29) {
        depth -= 1;
        if (depth > 0) out.push(ch);
      } else if (ch === 0x5c) {
        if (this.pos >= this.end) break;
        const esc = this.text.charCodeAt(this.pos);
        this.pos += 1;
        if (esc === 0x6e) out.push(0x0a);
        else if (esc === 0x72) out.push(0x0d);
        else if (esc === 0x74) out.push(0x09);
        else if (esc === 0x62) out.push(0x08);
        else if (esc === 0x66) out.push(0x0c);
        else if (esc === 0x0d) {
          if (this.pos < this.end && this.text.charCodeAt(this.pos) === 0x0a) this.pos += 1;
        } else if (esc === 0x0a) {
          // line continuation
        } else if (esc >= 0x30 && esc <= 0x37) {
          let oct = String.fromCharCode(esc);
          for (let i = 0; i < 2 && this.pos < this.end; i += 1) {
            const next = this.text.charCodeAt(this.pos);
            if (next < 0x30 || next > 0x37) break;
            oct += String.fromCharCode(next);
            this.pos += 1;
          }
          out.push(parseInt(oct, 8) & 0xff);
        } else {
          out.push(esc);
        }
      } else if (ch === 0x0d) {
        out.push(0x0a);
        if (this.pos < this.end && this.text.charCodeAt(this.pos) === 0x0a) this.pos += 1;
      } else {
        out.push(ch);
      }
    }
    return { bytes: new Uint8Array(out) };
  }

  readHexString(): PdfStr {
    this.pos += 1; // skip '<'
    const hex: string[] = [];
    while (this.pos < this.end) {
      const ch = this.text.charCodeAt(this.pos);
      this.pos += 1;
      if (ch === 0x3e) break;
      if (isPdfWs(ch)) continue;
      hex.push(String.fromCharCode(ch));
    }
    if (hex.length % 2 === 1) hex.push('0');
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i += 1) {
      const pair = (hex[i * 2] as string) + (hex[i * 2 + 1] as string);
      const byte = parseInt(pair, 16);
      out[i] = Number.isNaN(byte) ? 0 : byte;
    }
    return { bytes: out };
  }

  readToken(): string {
    this.skipWs();
    const start = this.pos;
    while (this.pos < this.end) {
      const ch = this.text.charCodeAt(this.pos);
      if (isPdfWs(ch) || isDelimiter(ch)) break;
      this.pos += 1;
    }
    return this.text.slice(start, this.pos);
  }

  readValue(depth = 0): PdfVal | undefined {
    if (depth > 48) return undefined;
    const ch = this.peek();
    if (ch < 0) return undefined;
    if (ch === 0x2f) return this.readName();
    if (ch === 0x28) return this.readLiteralString();
    if (ch === 0x3c) {
      if (this.pos + 1 < this.end && this.text.charCodeAt(this.pos + 1) === 0x3c) {
        return this.readDict(depth + 1);
      }
      return this.readHexString();
    }
    if (ch === 0x5b) {
      this.pos += 1;
      const items: PdfVal[] = [];
      for (;;) {
        const next = this.peek();
        if (next < 0) break;
        if (next === 0x5d) {
          this.pos += 1;
          break;
        }
        const item = this.readValue(depth + 1);
        if (item === undefined) {
          this.pos += 1;
          break;
        }
        items.push(item);
      }
      return items;
    }
    if (ch === 0x3e || ch === 0x5d) return undefined;

    const saved = this.pos;
    const tok = this.readToken();
    if (tok === '') return undefined;
    if (tok === 'true') return true;
    if (tok === 'false') return false;
    if (tok === 'null') return null;
    if (/^\d+$/.test(tok)) {
      const afterFirst = this.pos;
      const tok2 = this.readToken();
      if (/^\d+$/.test(tok2)) {
        const tok3 = this.readToken();
        if (tok3 === 'R') return { ref: [Number(tok), Number(tok2)] };
      }
      this.pos = afterFirst;
      return Number(tok);
    }
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(tok)) {
      return Number(tok);
    }
    this.pos = saved;
    return undefined;
  }

  readDict(depth = 0): PdfDict {
    this.pos += 2; // skip '<<'
    const map: PdfDict = new Map();
    for (;;) {
      const next = this.peek();
      if (next < 0) break;
      if (next === 0x3e && this.pos + 1 < this.end && this.text.charCodeAt(this.pos + 1) === 0x3e) {
        this.pos += 2;
        break;
      }
      if (next !== 0x2f) {
        const tok = this.readToken();
        if (tok === '') this.pos += 1;
        continue;
      }
      const key = this.readName();
      const value = this.readValue(depth + 1);
      if (value !== undefined) map.set(key, value);
    }
    return map;
  }
}

const OBJ_HEADER_RE = /(?:^|[\s\x00-\x20()<>[\]{}/%])(\d+)\s+(\d+)\s+obj(?=[\s\x00-\x20/<\[(%])/gu;

function hasEncryption(text: string, raw: Uint8Array, objects: ReadonlyMap<number, ParsedObject>): boolean {
  for (const obj of objects.values()) {
    if (isDict(obj.value) && obj.value.get('Type') === 'XRef') {
      const enc = obj.value.get('Encrypt');
      if (enc !== undefined && enc !== null) return true;
    }
  }
  const trailerRe = /trailer\s*<</gu;
  let match: RegExpExecArray | null;
  while ((match = trailerRe.exec(text)) !== null) {
    const reader = new Reader(text, raw, match.index + match[0].length - 2);
    const dict = reader.readValue();
    if (isDict(dict)) {
      const enc = dict.get('Encrypt');
      if (enc !== undefined && enc !== null) return true;
    }
  }
  return false;
}

function resolveInt(val: PdfVal | undefined, objects: ReadonlyMap<number, ParsedObject>): number | undefined {
  if (typeof val === 'number' && Number.isInteger(val)) return val;
  if (isRef(val)) {
    const target = objects.get(val.ref[0]);
    if (target !== undefined && typeof target.value === 'number' && Number.isInteger(target.value)) return target.value;
  }
  return undefined;
}

function decodeAsciiHex(bytes: Uint8Array, maxBytes: number): Uint8Array | null {
  const out: number[] = [];
  let hi = -1;
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i] as number;
    if (b === 0x3e) break; // '>' EOD
    if (b <= 0x20) continue;
    const nibble =
      b >= 0x30 && b <= 0x39 ? b - 0x30 : b >= 0x41 && b <= 0x46 ? b - 0x37 : b >= 0x61 && b <= 0x66 ? b - 0x57 : -1;
    if (nibble < 0) return null;
    if (hi < 0) {
      hi = nibble;
    } else {
      if (out.length >= maxBytes) return null;
      out.push((hi << 4) | nibble);
      hi = -1;
    }
  }
  if (hi >= 0) {
    if (out.length >= maxBytes) return null;
    out.push(hi << 4);
  }
  return new Uint8Array(out);
}

function decodeAscii85(bytes: Uint8Array, maxBytes: number): Uint8Array | null {
  const out: number[] = [];
  let tuple = 0;
  let count = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i] as number;
    if (b <= 0x20) continue;
    if (b === 0x7e && i + 1 < bytes.length && bytes[i + 1] === 0x3e) break; // '~>
    if (b === 0x7a && count === 0) {
      if (out.length + 4 > maxBytes) return null;
      out.push(0, 0, 0, 0);
      continue;
    }
    if (b < 0x21 || b > 0x75) return null;
    tuple = tuple * 85 + (b - 0x21);
    count += 1;
    if (count === 5) {
      if (out.length + 4 > maxBytes) return null;
      out.push((tuple >>> 24) & 0xff, (tuple >>> 16) & 0xff, (tuple >>> 8) & 0xff, tuple & 0xff);
      tuple = 0;
      count = 0;
    }
  }
  if (count > 0) {
    if (count === 1) return null;
    for (let i = count; i < 5; i += 1) tuple = tuple * 85 + 84;
    const take = count - 1;
    if (out.length + take > maxBytes) return null;
    for (let i = 0; i < take; i += 1) out.push((tuple >>> (24 - i * 8)) & 0xff);
  }
  return new Uint8Array(out);
}

function canonicalFilter(name: string): string {
  if (name === 'Fl') return 'FlateDecode';
  if (name === 'AHx') return 'ASCIIHexDecode';
  if (name === 'A85') return 'ASCII85Decode';
  return name;
}

function hasUnsupportedDecodeParms(parms: PdfVal | undefined): boolean {
  if (parms === undefined || parms === null) return false;
  if (Array.isArray(parms)) return parms.some((item) => hasUnsupportedDecodeParms(item));
  if (!isDict(parms)) return true;
  const predictor = parms.get('Predictor');
  return typeof predictor === 'number' && predictor !== 1;
}

function decodeStreamBounded(
  obj: ParsedObject,
  raw: Uint8Array,
  objects: ReadonlyMap<number, ParsedObject>,
  maxBytes: number,
): Uint8Array | null {
  if (obj.streamStart === undefined || obj.streamEnd === undefined || !isDict(obj.value)) return null;
  const declaredLength = resolveInt(obj.value.get('Length'), objects);
  let data: Uint8Array;
  if (declaredLength !== undefined) {
    if (declaredLength < 0 || obj.streamStart + declaredLength > raw.byteLength) return null;
    data = raw.subarray(obj.streamStart, obj.streamStart + declaredLength);
  } else {
    data = raw.subarray(obj.streamStart, obj.streamEnd);
  }

  if (hasUnsupportedDecodeParms(obj.value.get('DecodeParms') ?? obj.value.get('DP'))) return null;

  const filterVal = obj.value.get('Filter') ?? obj.value.get('F');
  const filters: string[] = [];
  if (typeof filterVal === 'string') {
    filters.push(canonicalFilter(filterVal));
  } else if (Array.isArray(filterVal)) {
    for (const entry of filterVal) {
      if (typeof entry !== 'string') return null;
      filters.push(canonicalFilter(entry));
    }
  } else if (filterVal !== undefined && filterVal !== null) {
    return null;
  }

  if (filters.length === 0) {
    return data.byteLength <= maxBytes ? data : null;
  }

  let current = data;
  for (const filter of filters) {
    if (filter === 'FlateDecode') {
      try {
        const inflated = inflateSync(current, { maxOutputLength: maxBytes + 1 });
        if (inflated.byteLength > maxBytes) return null;
        current = inflated;
      } catch {
        return null;
      }
    } else if (filter === 'ASCIIHexDecode') {
      const decoded = decodeAsciiHex(current, maxBytes);
      if (decoded === null) return null;
      current = decoded;
    } else if (filter === 'ASCII85Decode') {
      const decoded = decodeAscii85(current, maxBytes);
      if (decoded === null) return null;
      current = decoded;
    } else {
      return null;
    }
  }
  return current.byteLength <= maxBytes ? current : null;
}

function decodePdfString(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode(((bytes[i] as number) << 8) | (bytes[i + 1] as number));
    }
    return out;
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(3));
  }
  return Buffer.from(bytes).toString('latin1');
}

function normalizePdfFilename(rawName: string): string {
  const slashed = rawName.replaceAll('\\\\', '\\').replaceAll('\\/', '/').replaceAll('\\', '/');
  return slashed.split('/').at(-1) || 'unnamed';
}

function pickPlatformItem(dict: PdfDict, objects: ReadonlyMap<number, ParsedObject>): PdfVal | undefined {
  for (const key of ['UF', 'F', 'Unix', 'Mac', 'DOS']) {
    if (dict.has(key)) {
      const raw = dict.get(key);
      if (isRef(raw)) return objects.get(raw.ref[0])?.value;
      return raw;
    }
  }
  return undefined;
}

function pickPlatformRef(dict: PdfDict): PdfRef | undefined {
  for (const key of ['UF', 'F', 'Unix', 'Mac', 'DOS']) {
    const val = dict.get(key);
    if (isRef(val)) return val;
  }
  return undefined;
}

function scanPdfObjects(bytes: Uint8Array): { text: string; objects: Map<number, ParsedObject>; objStmFailed: boolean } {
  const text = Buffer.from(bytes).toString('latin1');
  const objects = new Map<number, ParsedObject>();
  OBJ_HEADER_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = OBJ_HEADER_RE.exec(text)) !== null) {
    const objNum = Number(match[1]);
    const genNum = Number(match[2]);
    const headerEnd = match.index + match[0].length;
    const reader = new Reader(text, bytes, headerEnd);
    const value = reader.readValue();
    if (value === undefined) continue;

    reader.skipWs();
    if (isDict(value) && text.startsWith('stream', reader.pos)) {
      const afterStream = reader.pos + 6;
      const c1 = text.charCodeAt(afterStream);
      const c2 = text.charCodeAt(afterStream + 1);
      if (c1 === 0x0d && c2 === 0x0a) {
        const streamStart = afterStream + 2;
        const len = typeof value.get('Length') === 'number' ? (value.get('Length') as number) : undefined;
        let streamEnd = -1;
        if (len !== undefined && len >= 0 && streamStart + len <= bytes.byteLength) {
          const tail = text.slice(streamStart + len, Math.min(text.length, streamStart + len + 16));
          if (/^[\r\n]*endstream(?=[\s\x00-\x20]|$)/.test(tail)) streamEnd = streamStart + len;
        }
        if (streamEnd < 0) {
          const endIdx = text.indexOf('endstream', streamStart);
          if (endIdx < 0) continue;
          streamEnd = endIdx;
          if (streamEnd > streamStart && text.charCodeAt(streamEnd - 1) === 0x0a) streamEnd -= 1;
          if (streamEnd > streamStart && text.charCodeAt(streamEnd - 1) === 0x0d) streamEnd -= 1;
        }
        objects.set(objNum, { objNum, genNum, value, streamStart, streamEnd });
        const afterEndStream = text.indexOf('endstream', Math.max(streamStart, streamEnd));
        if (afterEndStream >= 0) OBJ_HEADER_RE.lastIndex = afterEndStream + 9;
        continue;
      }
      if (c1 === 0x0a || c1 === 0x0d) {
        const streamStart = afterStream + 1;
        const len = typeof value.get('Length') === 'number' ? (value.get('Length') as number) : undefined;
        let streamEnd = -1;
        if (len !== undefined && len >= 0 && streamStart + len <= bytes.byteLength) {
          const tail = text.slice(streamStart + len, Math.min(text.length, streamStart + len + 16));
          if (/^[\r\n]*endstream(?=[\s\x00-\x20]|$)/.test(tail)) streamEnd = streamStart + len;
        }
        if (streamEnd < 0) {
          const endIdx = text.indexOf('endstream', streamStart);
          if (endIdx < 0) continue;
          streamEnd = endIdx;
          if (streamEnd > streamStart && text.charCodeAt(streamEnd - 1) === 0x0a) streamEnd -= 1;
          if (streamEnd > streamStart && text.charCodeAt(streamEnd - 1) === 0x0d) streamEnd -= 1;
        }
        objects.set(objNum, { objNum, genNum, value, streamStart, streamEnd });
        const afterEndStream = text.indexOf('endstream', Math.max(streamStart, streamEnd));
        if (afterEndStream >= 0) OBJ_HEADER_RE.lastIndex = afterEndStream + 9;
        continue;
      }
    }

    objects.set(objNum, { objNum, genNum, value });
    OBJ_HEADER_RE.lastIndex = Math.max(OBJ_HEADER_RE.lastIndex, reader.pos);
  }

  return { text, objects, objStmFailed: false };
}

function expandObjectStreams(bytes: Uint8Array, objects: Map<number, ParsedObject>, maxBytes: number): boolean {
  const initial = [...objects.values()];
  for (const obj of initial) {
    if (!isDict(obj.value) || obj.value.get('Type') !== 'ObjStm') continue;
    const count = resolveInt(obj.value.get('N'), objects);
    const first = resolveInt(obj.value.get('First'), objects);
    if (count === undefined || first === undefined || count < 0 || first < 0) return false;
    const decoded = decodeStreamBounded(obj, bytes, objects, maxBytes);
    if (decoded === null || first > decoded.byteLength) return false;
    const headerText = Buffer.from(decoded).toString('latin1');
    const headerReader = new Reader(headerText, decoded, 0, first);
    const entries: { id: number; offset: number }[] = [];
    for (let i = 0; i < count; i += 1) {
      const id = headerReader.readValue();
      const offset = headerReader.readValue();
      if (typeof id !== 'number' || typeof offset !== 'number') return false;
      entries.push({ id, offset: first + offset });
    }
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i] as { id: number; offset: number };
      const limit = i + 1 < entries.length ? (entries[i + 1] as { offset: number }).offset : decoded.byteLength;
      if (entry.offset < first || entry.offset > decoded.byteLength) return false;
      const objReader = new Reader(headerText, decoded, entry.offset, Math.min(decoded.byteLength, limit));
      const parsed = objReader.readValue();
      if (parsed !== undefined && !objects.has(entry.id)) {
        objects.set(entry.id, { objNum: entry.id, genNum: 0, value: parsed });
      }
    }
  }
  return true;
}

function collectFileSpecs(value: PdfVal, out: PdfDict[], seen: Set<PdfVal>): void {
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) collectFileSpecs(item, out, seen);
    return;
  }
  if (isDict(value)) {
    if (value.has('EF')) out.push(value);
    for (const child of value.values()) collectFileSpecs(child, out, seen);
  }
}

/**
 * Inspects every FileSpec `/EF` stream in `bytes` using bounded filter decoding.
 * Returns a map keyed by normalized filename (and raw filename) indicating whether
 * its decoded size is within `maxAttachmentBytes`. Encrypted PDFs or failed
 * `/ObjStm` streams return an empty map (fail closed).
 */
export function verifyPdfEmbeddedFiles(
  bytes: Uint8Array,
  limits: { readonly maxAttachmentBytes: number },
): ReadonlyMap<string, StreamLimitResult> {
  const results = new Map<string, StreamLimitResult>();
  const { text, objects } = scanPdfObjects(bytes);
  if (hasEncryption(text, bytes, objects)) return results;
  if (!expandObjectStreams(bytes, objects, limits.maxAttachmentBytes)) return results;

  const specs: PdfDict[] = [];
  const seen = new Set<PdfVal>();
  for (const obj of objects.values()) collectFileSpecs(obj.value, specs, seen);

  const record = (key: string, outcome: StreamLimitResult): void => {
    const prev = results.get(key);
    if (prev !== undefined && !prev.ok) return;
    results.set(key, outcome);
  };

  for (const spec of specs) {
    const rawNameVal = pickPlatformItem(spec, objects);
    const efVal = spec.get('EF');
    const efDict = isRef(efVal) ? objects.get(efVal.ref[0])?.value : efVal;
    if (!isDict(efDict)) continue;
    const efRef = pickPlatformRef(efDict);
    if (efRef === undefined) continue;
    const streamObj = objects.get(efRef.ref[0]);

    const outcome: StreamLimitResult = (() => {
      if (streamObj === undefined) return { ok: false };
      const decoded = decodeStreamBounded(streamObj, bytes, objects, limits.maxAttachmentBytes);
      return decoded === null ? { ok: false } : { ok: true, byteLength: decoded.byteLength };
    })();

    if (isStr(rawNameVal)) {
      const rawName = decodePdfString(rawNameVal.bytes);
      const normalized = normalizePdfFilename(rawName);
      record(normalized, outcome);
      if (rawName !== normalized) record(rawName, outcome);
    }
  }
  return results;
}
