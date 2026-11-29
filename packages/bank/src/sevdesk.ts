/**
 * The `sevdesk` statement format (ADR-0022, section 5): the transaction file of a sevdesk export, `{ total, objects: [...] }`
 * with one `CheckAccountTransaction` per object, read for ONE check account (sevdesk's word for a payment account). No
 * database access: bytes and the id of the check account in, a `ParsedStatement` out.
 *
 * Rules (spike 0030, "Transactions from the old system and the seam"):
 *  - the calendar date is read as printed (the first ten characters of an ISO datetime with an offset), never converted;
 *  - the booking date is `valueDate`, else `entryDate`; the value date is `valueDate`. Which of the two is the bank's
 *    booking date is not verified against a real account;
 *  - the amount is signed, a JSON number or a numeric string, turned into minor units by string arithmetic;
 *  - the bank reference (and so the dedupe key of the import) is `sevdesk:<id>`;
 *  - no balances, no period check; every status is kept (a row is a bank movement whatever the old system did with it);
 *  - a row that cannot be read is skipped and counted by a reason; rows of other check accounts are not counted.
 */
import { BankParseError } from './errors.js';
import type { ParsedEntry, ParsedStatement } from './types.js';
import { collapse, normalizeIban, parseMinorUnits } from './values.js';

export const SEVDESK_SKIP_REASONS = ['no_id', 'no_date', 'bad_date', 'bad_amount', 'zero_amount', 'wrong_currency'] as const;
export type SevdeskSkipReason = (typeof SEVDESK_SKIP_REASONS)[number];

export const SEVDESK_REFERENCE_PREFIX = 'sevdesk:';

const IBAN_LAYOUT = /^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/;
const ID_TEXT = /^[A-Za-z0-9._-]{1,100}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `2025-03-14T00:00:00+01:00` to `2025-03-14`: the date as printed. Null when the text is not such a date. */
function printedDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(text);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const real = new Date(Date.UTC(year, month - 1, day));
  if (real.getUTCFullYear() !== year || real.getUTCMonth() !== month - 1 || real.getUTCDate() !== day) return null;
  return text.slice(0, 10);
}

const isAbsent = (value: unknown): boolean => value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

/** A JSON number or a numeric string to signed minor units; null when it is neither or has more than two decimals. */
function minorUnitsOf(value: unknown): number | null {
  let text: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    // The shortest text that reads back as the same double: 19.99 stays 19.99; 0.1 + 0.2 shows its error and is refused.
    text = String(value);
  } else if (typeof value === 'string') {
    text = value.trim();
  } else {
    return null;
  }
  if (!/^[+-]?\d+(\.\d+)?$/.test(text)) return null;
  try {
    return parseMinorUnits(text, '.', 'amount');
  } catch {
    return null;
  }
}

function idOf(value: unknown): string | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
  if (typeof value === 'string') return ID_TEXT.test(value.trim()) ? value.trim() : null;
  return null;
}

function checkAccountIdOf(row: Record<string, unknown>): string | null {
  const reference = row['checkAccount'];
  return isRecord(reference) ? idOf(reference['id']) : null;
}

export interface SevdeskOptions {
  /** The sevdesk id of the check account whose rows are read. */
  readonly checkAccountId: string;
  /** The currency of the bank account; a row that names another one is skipped. */
  readonly currency: string;
}

/** Reads the rows of one check account. Throws `BankParseError` when the file is not a transaction file of the export at all. */
export function parseSevdeskTransactions(bytes: Uint8Array, options: SevdeskOptions): ParsedStatement {
  const wanted = options.checkAccountId.trim();
  if (!ID_TEXT.test(wanted)) throw new BankParseError('bad_option', 'The id of the check account is missing or is not an id.');
  let text: string;
  try {
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    text = raw.startsWith('﻿') ? raw.slice(1) : raw;
  } catch {
    throw new BankParseError('bad_encoding', 'The file is not valid UTF-8, as a JSON file has to be.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new BankParseError('not_json', 'The file is not valid JSON.');
  }
  const objects = isRecord(parsed) ? parsed['objects'] : undefined;
  if (!Array.isArray(objects)) {
    throw new BankParseError('wrong_file_shape', 'The file is not a transaction file of the export: expected a JSON object with the list "objects".');
  }

  const skipped: Record<SevdeskSkipReason, number> = { no_id: 0, no_date: 0, bad_date: 0, bad_amount: 0, zero_amount: 0, wrong_currency: 0 };
  const entries: ParsedEntry[] = [];
  const currency = options.currency.toUpperCase();
  for (const row of objects) {
    // Not a row of this check account (or not a row at all): not counted, it is nobody's skipped row.
    if (!isRecord(row) || checkAccountIdOf(row) !== wanted) continue;
    const id = idOf(row['id']);
    if (id === null) {
      skipped.no_id += 1;
      continue;
    }
    const valueDate = isAbsent(row['valueDate']) ? null : printedDate(row['valueDate']);
    const entryDate = isAbsent(row['entryDate']) ? null : printedDate(row['entryDate']);
    if ((!isAbsent(row['valueDate']) && valueDate === null) || (valueDate === null && !isAbsent(row['entryDate']) && entryDate === null)) {
      skipped.bad_date += 1;
      continue;
    }
    const bookingDate = valueDate ?? entryDate;
    if (bookingDate === null) {
      skipped.no_date += 1;
      continue;
    }
    const amount = minorUnitsOf(row['amount']);
    if (amount === null) {
      skipped.bad_amount += 1;
      continue;
    }
    if (amount === 0) {
      skipped.zero_amount += 1;
      continue;
    }
    const named = row['currency'];
    if (!isAbsent(named) && (typeof named !== 'string' || named.trim().toUpperCase() !== currency)) {
      skipped.wrong_currency += 1;
      continue;
    }
    const iban = typeof row['payeePayerAcctNo'] === 'string' ? normalizeIban(row['payeePayerAcctNo']) : null;
    entries.push({
      bookingDate,
      valueDate,
      amount,
      currency,
      counterpartyName: typeof row['payeePayerName'] === 'string' ? collapse(row['payeePayerName']) : null,
      counterpartyIban: iban !== null && IBAN_LAYOUT.test(iban) ? iban : null,
      remittance: typeof row['paymtPurpose'] === 'string' ? collapse(row['paymtPurpose']) : null,
      endToEndId: null,
      bankReference: `${SEVDESK_REFERENCE_PREFIX}${id}`,
      details: [],
    });
  }
  const dates = entries.map((entry) => entry.bookingDate).sort();
  return {
    format: 'sevdesk',
    accountIban: null,
    currency,
    from: dates[0] ?? null,
    to: dates.at(-1) ?? null,
    openingBalance: null,
    closingBalance: null,
    entries,
    skippedPending: 0,
    unreadable: skipped,
  };
}

/** The reasons with a count above zero, as a plain record (what the commands report). */
export function unreadableCounts(statement: ParsedStatement): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [reason, count] of Object.entries(statement.unreadable ?? {})) if (count > 0) out[reason] = count;
  return out;
}
