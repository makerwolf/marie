/**
 * Unpacks some entries of a ZIP file from an upload. The sizes that a ZIP file declares are not believed: each entry is inflated with a limit on what really
 * comes out, so a small file cannot make the server work through gigabytes. Reads the central directory; stored and deflated entries only.
 */
import { inflateRawSync } from 'node:zlib';

/** More entries to unpack than a workbook has sheets. */
const MAX_ENTRIES = 200;

/**
 * The wanted entries by name, or `too_large` when they are together larger than `maxBytes` (or too many, or overlap each other).
 * Throws when the file is not a ZIP file that can be read.
 */
export function unzipBounded(bytes: Uint8Array, wanted: (name: string) => boolean, maxBytes: number): Record<string, Uint8Array> | 'too_large' {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end record is the last 22 bytes, or lies before a comment of at most 65 535.
  let end = data.length - 22;
  while (end >= 0 && end >= data.length - 22 - 0xffff && data.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0 || data.readUInt32LE(end) !== 0x06054b50) throw new Error('no end of central directory');
  let count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  if ((count === 0xffff || at === 0xffffffff) && end >= 20 && data.readUInt32LE(end - 20) === 0x07064b50) {
    const end64 = Number(data.readBigUInt64LE(end - 12));
    if (data.readUInt32LE(end64) !== 0x06064b50) throw new Error('no zip64 end record');
    count = Number(data.readBigUInt64LE(end64 + 32));
    at = Number(data.readBigUInt64LE(end64 + 48));
  }

  const files: Record<string, Uint8Array> = {};
  let entries = 0;
  let packed = 0;
  let unpacked = 0;
  for (let index = 0; index < count; index += 1) {
    if (data.readUInt32LE(at) !== 0x02014b50) throw new Error('bad central directory');
    const method = data.readUInt16LE(at + 10);
    let size = data.readUInt32LE(at + 20);
    const originalSize = data.readUInt32LE(at + 24);
    const nameLength = data.readUInt16LE(at + 28);
    const extraLength = data.readUInt16LE(at + 30);
    let offset = data.readUInt32LE(at + 42);
    const name = data.toString('utf8', at + 46, at + 46 + nameLength);
    const extra = at + 46 + nameLength;
    at = extra + extraLength + data.readUInt16LE(at + 32);
    if (!wanted(name)) continue;
    // zip64: the values that did not fit stand in the extra field 1, in this order
    for (let field = extra; field + 4 <= extra + extraLength; field += 4 + data.readUInt16LE(field + 2)) {
      if (data.readUInt16LE(field) !== 1) continue;
      let value = field + 4 + (originalSize === 0xffffffff ? 8 : 0);
      if (size === 0xffffffff) {
        size = Number(data.readBigUInt64LE(value));
        value += 8;
      }
      if (offset === 0xffffffff) offset = Number(data.readBigUInt64LE(value));
      break;
    }
    if (data.readUInt32LE(offset) !== 0x04034b50) throw new Error('bad local header');
    const start = offset + 30 + data.readUInt16LE(offset + 26) + data.readUInt16LE(offset + 28);
    if (start + size > data.length) throw new Error('an entry reaches beyond the file');
    // Entries that overlap would have the same input read again and again.
    entries += 1;
    packed += size;
    if (entries > MAX_ENTRIES || packed > data.length) return 'too_large';
    const content = data.subarray(start, start + size);
    let out: Buffer;
    if (method === 0) out = content;
    else if (method === 8) {
      try {
        out = inflateRawSync(content, { maxOutputLength: Math.max(1, maxBytes - unpacked) });
      } catch (error) {
        if ((error as { code?: unknown }).code === 'ERR_BUFFER_TOO_LARGE') return 'too_large';
        throw error;
      }
    } else throw new Error('unknown compression');
    unpacked += out.length;
    if (unpacked > maxBytes) return 'too_large';
    files[name] = out;
  }
  return files;
}
