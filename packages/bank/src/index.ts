import { createHash } from 'node:crypto';
import { messageIdOf } from './camt.js';
import type { ParsedEntry, ParsedStatement, StatementFormat } from './types.js';
import { MAX_FILE_BYTES } from './values.js';

export { BankParseError, type BankParseErrorCode } from './errors.js';
export { parseCamt053 } from './camt.js';
export { previewCsv, parseCsv, type CsvPreview } from './csv.js';
export { MAX_FILE_BYTES } from './values.js';
export type { CsvMapping, ParsedEntry, ParsedEntryDetail, ParsedStatement, StatementFormat } from './types.js';

/** What a file is. A camt message of another type or version is `{ unsupported }`, naming it. Plain text with separators is 'csv'. */
export function detectFormat(bytes: Uint8Array): StatementFormat | 'unknown' | { unsupported: string } {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_FILE_BYTES) return 'unknown';
  const head = bytes.subarray(0, 4096);
  if (head.includes(0) && !(head[0] === 0xff || head[0] === 0xfe)) return 'unknown';
  const text = new TextDecoder('windows-1252').decode(head);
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
 * the bank's reference when the file has one, else a SHA-256 over account, booking date, amount, counterparty IBAN,
 * remittance and the position among identical rows (0 for the first, 1 for the second, ...).
 */
export function dedupeKey(accountId: string, entry: ParsedEntry, positionAmongIdentical: number): string {
  if (entry.bankReference !== null && entry.bankReference !== '') return entry.bankReference;
  const parts = [accountId, entry.bookingDate, String(entry.amount), entry.counterpartyIban ?? '', entry.remittance ?? '', String(positionAmongIdentical)];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

