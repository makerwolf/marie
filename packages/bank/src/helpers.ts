import { createHash } from 'node:crypto';
import { messageIdOf } from './camt.js';
import type { ParsedEntry, ParsedStatement, StatementFormat } from './types.js';
import { MAX_FILE_BYTES } from './values.js';

/** What a file is. A camt message of another type or version is `{ unsupported }`, naming it. Plain text with separators is 'csv'. */
export function detectFormat(bytes: Uint8Array): StatementFormat | 'unknown' | { unsupported: string } {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_FILE_BYTES) return 'unknown';
  let text: string;
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    const end = 2 + Math.floor((Math.min(bytes.byteLength, 8194) - 2) / 2) * 2;
    text = new TextDecoder('utf-16le').decode(bytes.subarray(2, end));
    if (text.includes('\u0000')) return 'unknown';
  } else if (bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const end = 2 + Math.floor((Math.min(bytes.byteLength, 8194) - 2) / 2) * 2;
    text = new TextDecoder('utf-16be').decode(bytes.subarray(2, end));
    if (text.includes('\u0000')) return 'unknown';
  } else {
    const head = bytes.subarray(0, 4096);
    if (head.includes(0)) return 'unknown';
    text = new TextDecoder('windows-1252').decode(head);
  }
  const { xml, id } = messageIdOf(text);
  if (xml) {
    if (id === 'camt.053.001.02' || id === 'camt.053.001.08') return id;
    return id === null ? 'unknown' : { unsupported: id };
  }
  const firstLine = text.replace(/^ï»¿/, '').split(/\r?\n/).find((line) => line.trim() !== '');
  return firstLine !== undefined && /[;,\t]/.test(firstLine) ? 'csv' : 'unknown';
}

/** Opening balance plus the entries against the closing balance. `difference` is the stated closing balance minus the computed one. */
export function checkBalance(statement: ParsedStatement): { ok: true } | { ok: false; difference: number } | { ok: null } {
  if (statement.openingBalance === null || statement.closingBalance === null) return { ok: null };
  const computed = statement.entries.reduce((sum, entry) => sum + entry.amount, statement.openingBalance);
  const difference = statement.closingBalance - computed;
  return difference === 0 ? { ok: true } : { ok: false, difference };
}

/**
 * The key a transaction is stored under so that an overlapping import adds only what is new:
 * a SHA-256 over account, booking date, amount, counterparty IBAN, remittance, the bank's reference and the position
 * among identical rows (0 for the first, 1 for the second, ...). The reference alone is not the key: nothing makes a
 * bank keep it unique over the years, and a reused one would silently drop a real transaction.
 */
export function dedupeKey(accountId: string, entry: ParsedEntry, positionAmongIdentical: number): string {
  const parts = [accountId, entry.bookingDate, String(entry.amount), entry.counterpartyIban ?? '', entry.remittance ?? '', entry.bankReference ?? '', String(positionAmongIdentical)];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** What makes two entries of one file "identical" for `dedupeKey`'s position. */
export function identityOf(entry: ParsedEntry): string {
  return JSON.stringify([entry.bookingDate, entry.amount, entry.counterpartyIban, entry.remittance, entry.bankReference]);
}

/** A text with everything but letters and digits removed, lower-cased: two spellings of one remittance text are the same (ADR-0032, section 3). */
export function squashText(text: string | null): string {
  return (text ?? '').normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();
}

/** The key of a fetched transaction that has the provider's reference: over the bank account and the reference only, apart from every other key. */
export function fetchedReferenceKey(accountId: string, entryReference: string): string {
  return createHash('sha256').update(JSON.stringify([accountId, 'ref', entryReference])).digest('hex');
}

/**
 * The key of a fetched transaction without a reference: account, booking date, amount, counterparty IBAN, the remittance squashed and the
 * position among identical entries of the same fetch. No bank reference: the bank's own may be missing or not stable.
 */
export function fetchedContentKey(accountId: string, entry: ParsedEntry, positionAmongIdentical: number): string {
  const parts = [accountId, 'content', entry.bookingDate, String(entry.amount), entry.counterpartyIban ?? '', squashText(entry.remittance), String(positionAmongIdentical)];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** What makes two fetched entries without a reference "identical" for `fetchedContentKey`'s position. */
export function fetchedIdentityOf(entry: ParsedEntry): string {
  return JSON.stringify([entry.bookingDate, entry.amount, entry.counterpartyIban, squashText(entry.remittance)]);
}
