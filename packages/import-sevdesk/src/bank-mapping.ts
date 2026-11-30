/**
 * The bank mapping (ADR-0022, section 5; spike notes 0017, "Bank"): which check account of the old system is which bank
 * account of MARIE. The person fills in a JSON file; the import reads it strictly and refuses it as a whole when anything
 * in it is wrong. Two halves:
 *
 *  - `buildBankMappingTemplate` lists every check account of the export with what is known about it and the fields to fill in;
 *  - `parseBankMapping` validates a filled file against the export, and `applyBankMapping` turns a plan made without a
 *    mapping into the plan with it: payments of a mapped check account move the ledger account of its bank account.
 *
 * The file holds names and IBANs of real accounts. Nothing of it is ever returned in a message: a refusal is a list of
 * codes with counts (`BankMappingProblem`).
 */
import { calendarDate, cleanText, idOf } from './decimal.js';
import type { ExportData } from './export-reader.js';
import type { AccountRef, ImportPlan, PlannedBankAccount, PlannedEntryLine } from './plan.js';

export const BANK_MAPPING_VERSION = 1;

/** What a refusal of a mapping says: a code and how many places it was found in. Never a value of the file or the export. */
export const BANK_MAPPING_PROBLEMS = {
  bank_mapping_unreadable: 'The file is not JSON of the expected shape (an object with "version" 1, "until" and the list "checkAccounts").',
  bank_mapping_wrong_until: 'The "until" of the file is not the --until of this run: the template was made for another cut-over date.',
  bank_mapping_unknown_field: 'A field the mapping does not have (a typo would otherwise be ignored).',
  bank_mapping_target_invalid: 'The target is not "bank_account", "cash", "none" or null.',
  bank_mapping_duplicate_account: 'A check account is listed twice.',
  bank_mapping_unknown_account: 'A check account that is not in the export is listed.',
  bank_mapping_undecided: 'A check account that has transactions before --until, or that a payment in scope uses, has no target yet (null).',
  bank_mapping_bank_account_invalid: 'The bank account of a mapped check account has no name, or its IBAN is not valid.',
  bank_mapping_iban_duplicate: 'Two check accounts are mapped to bank accounts with the same IBAN.',
  bank_mapping_no_transactions: 'A check account mapped to a bank account has no transaction in the export.',
  bank_mapping_seam_missing: 'A mapped check account has no seam date.',
  bank_mapping_seam_not_before_until: 'A seam date is not before --until.',
  bank_mapping_seam_after_last_transaction: 'A seam date is later than the last transaction of the check account in the export.',
} as const;
export type BankMappingProblemCode = keyof typeof BANK_MAPPING_PROBLEMS;

export interface BankMappingProblem {
  readonly code: BankMappingProblemCode;
  readonly count: number;
}

export class BankMappingError extends Error {
  constructor(readonly problems: readonly BankMappingProblem[]) {
    super('The bank mapping was refused.');
    this.name = 'BankMappingError';
  }
}

export const formatBankMappingProblems = (problems: readonly BankMappingProblem[]): string => problems.map((problem) => `${problem.code}: ${problem.count}`).join(', ');

/**
 * `bank_account`: becomes a bank account of MARIE (name, IBAN and seam date are read). `cash`: is the cash box: no bank account is made, no
 * transaction is stored, `bankAccount` and `seamDate` are ignored; its payments move the cash account of the organization (system role
 * `cash`). `none`: nothing is imported for it.
 */
export type BankMappingTarget = 'bank_account' | 'cash' | 'none';

/** One check account in the file. The first six fields are information from the export and are not read back. */
export interface BankMappingAccount {
  readonly id: string;
  readonly name: string | null;
  readonly iban: string | null;
  readonly type: string | null;
  readonly transactionsBeforeUntil: number;
  readonly firstTransaction: string | null;
  readonly lastTransaction: string | null;
  /** `null` is "not decided yet" and is refused for an account that has transactions or is used by a payment. */
  readonly target: BankMappingTarget | null;
  readonly bankAccount: { readonly name: string | null; readonly iban: string | null };
  readonly seamDate: string | null;
}

export interface BankMappingFile {
  readonly version: typeof BANK_MAPPING_VERSION;
  readonly until: string;
  readonly checkAccounts: readonly BankMappingAccount[];
}

/** What the export says about a check account's transactions. */
export interface CheckAccountSummary {
  readonly id: string;
  readonly name: string | null;
  readonly iban: string | null;
  readonly type: string | null;
  /** Transactions before `until` (the date as sevdesk.ts reads it: the value date, else the entry date). */
  readonly before: number;
  readonly firstBefore: string | null;
  readonly lastBefore: string | null;
  /** Over the whole export, whatever the date. */
  readonly total: number;
  readonly firstOverall: string | null;
  readonly lastOverall: string | null;
}

const isRow = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Upper case, no spaces; null for nothing. The layout is tested by the caller. */
const ibanText = (value: unknown): string | null => {
  const text = cleanText(value);
  return text === null ? null : text.replace(/\s+/g, '').toUpperCase();
};

/** The date a transaction is booked on, as the bank statement format reads it: the value date, else the entry date. */
function transactionDate(row: Record<string, unknown>): string | null {
  const value = row['valueDate'];
  if (value !== undefined && value !== null && value !== '') return calendarDate(value);
  return calendarDate(row['entryDate']);
}

export function summarizeCheckAccounts(data: ExportData, until: string): CheckAccountSummary[] {
  const accounts = new Map<string, { name: string | null; iban: string | null; type: string | null }>();
  for (const raw of data.rows.checkAccounts) {
    const id = isRow(raw) ? idOf(raw['id']) : null;
    if (id === null || !isRow(raw)) continue;
    accounts.set(id, { name: cleanText(raw['name']), iban: ibanText(raw['iban']), type: cleanText(raw['type']) });
  }
  const dates = new Map<string, string[]>();
  for (const raw of data.rows.checkAccountTransactions) {
    if (!isRow(raw)) continue;
    const accountId = idOf(raw['checkAccount']);
    const date = transactionDate(raw);
    if (accountId === null || date === null || !accounts.has(accountId)) continue;
    dates.set(accountId, [...(dates.get(accountId) ?? []), date]);
  }
  return [...accounts.entries()]
    .sort(([a], [b]) => (a.length !== b.length ? a.length - b.length : a < b ? -1 : a > b ? 1 : 0))
    .map(([id, account]) => {
      const all = (dates.get(id) ?? []).sort();
      const before = all.filter((date) => date < until);
      return {
        id,
        ...account,
        before: before.length,
        firstBefore: before[0] ?? null,
        lastBefore: before.at(-1) ?? null,
        total: all.length,
        firstOverall: all[0] ?? null,
        lastOverall: all.at(-1) ?? null,
      };
    });
}

/** The file the person edits: every check account of the export, nothing decided. */
export function buildBankMappingTemplate(data: ExportData, until: string): BankMappingFile {
  return {
    version: BANK_MAPPING_VERSION,
    until,
    checkAccounts: summarizeCheckAccounts(data, until).map((account) => ({
      id: account.id,
      name: account.name,
      iban: account.iban,
      type: account.type,
      transactionsBeforeUntil: account.before,
      firstTransaction: account.firstBefore,
      lastTransaction: account.lastBefore,
      target: null,
      bankAccount: { name: account.name, iban: account.iban },
      seamDate: account.lastBefore,
    })),
  };
}

/** A mapping that was checked: the check accounts that become bank accounts. */
export interface BankMapping {
  readonly accounts: readonly PlannedBankAccount[];
  /** The check accounts mapped to the cash box (several are possible). */
  readonly cashAccounts: readonly string[];
}

const ENTRY_KEYS = new Set(['id', 'name', 'iban', 'type', 'transactionsBeforeUntil', 'firstTransaction', 'lastTransaction', 'target', 'bankAccount', 'seamDate']);
const FILE_KEYS = new Set(['version', 'until', 'checkAccounts']);
const IBAN_LAYOUT = /^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/;

/** ISO 13616 mod-97, as the ledger checks it when it makes the bank account. */
function ibanChecks(iban: string): boolean {
  if (!IBAN_LAYOUT.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = char >= 'A' ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

export interface ParseBankMappingOptions {
  readonly until: string;
  /** The last year imported as closed; null: none. Decides the start date of a bank account that has to be made. */
  readonly closedThroughYear: number | null;
  /** Check accounts that a payment of the plan (before the boundary) uses. */
  readonly usedByPayments: ReadonlySet<string>;
}

/**
 * Checks a mapping file against the export. Returns the mapped accounts, or throws `BankMappingError` with every problem
 * found (codes and counts). Nothing of the file is in the error.
 */
export function parseBankMapping(raw: unknown, summaries: readonly CheckAccountSummary[], options: ParseBankMappingOptions): BankMapping {
  const found = new Map<BankMappingProblemCode, number>();
  const problem = (code: BankMappingProblemCode, count = 1): void => {
    found.set(code, (found.get(code) ?? 0) + count);
  };
  const fail = (): never => {
    throw new BankMappingError(
      [...found.entries()].map(([code, count]) => ({ code, count })).sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)),
    );
  };

  if (!isRow(raw) || raw['version'] !== BANK_MAPPING_VERSION || typeof raw['until'] !== 'string' || !Array.isArray(raw['checkAccounts'])) {
    problem('bank_mapping_unreadable');
    return fail();
  }
  if (raw['until'] !== options.until) problem('bank_mapping_wrong_until');
  for (const key of Object.keys(raw)) if (!FILE_KEYS.has(key)) problem('bank_mapping_unknown_field');

  const known = new Map(summaries.map((summary) => [summary.id, summary]));
  const seen = new Set<string>();
  const mapped: PlannedBankAccount[] = [];
  const cash: string[] = [];
  const ibans = new Map<string, number>();
  for (const entry of raw['checkAccounts'] as unknown[]) {
    if (!isRow(entry)) {
      problem('bank_mapping_unreadable');
      continue;
    }
    for (const key of Object.keys(entry)) if (!ENTRY_KEYS.has(key)) problem('bank_mapping_unknown_field');
    const id = typeof entry['id'] === 'string' ? entry['id'].trim() : null;
    if (id === null || id === '') {
      problem('bank_mapping_unreadable');
      continue;
    }
    if (seen.has(id)) {
      problem('bank_mapping_duplicate_account');
      continue;
    }
    seen.add(id);
    const summary = known.get(id);
    if (summary === undefined) {
      problem('bank_mapping_unknown_account');
      continue;
    }
    const target = entry['target'];
    if (target !== null && target !== 'bank_account' && target !== 'cash' && target !== 'none') {
      problem('bank_mapping_target_invalid');
      continue;
    }
    if (target === null) {
      if (summary.before > 0 || options.usedByPayments.has(id)) problem('bank_mapping_undecided');
      continue;
    }
    if (target === 'none') continue;
    if (target === 'cash') {
      cash.push(id);
      continue;
    }

    // target: bank_account
    const bankAccount = entry['bankAccount'];
    const name = isRow(bankAccount) && typeof bankAccount['name'] === 'string' ? cleanText(bankAccount['name']) : null;
    const rawIban = isRow(bankAccount) ? bankAccount['iban'] : undefined;
    const iban = rawIban === null || rawIban === undefined ? null : typeof rawIban === 'string' ? ibanText(rawIban) : 'invalid';
    let ok = true;
    if (name === null || [...name].length > 200 || iban === 'invalid' || (iban !== null && !ibanChecks(iban))) {
      problem('bank_mapping_bank_account_invalid');
      ok = false;
    } else if (iban !== null) {
      ibans.set(iban, (ibans.get(iban) ?? 0) + 1);
    }
    if (summary.total === 0) {
      problem('bank_mapping_no_transactions');
      ok = false;
    }
    const seamText = entry['seamDate'];
    const seam = seamText === null || seamText === undefined ? null : typeof seamText === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(seamText) ? calendarDate(seamText) : 'invalid';
    if (seam === null) {
      problem('bank_mapping_seam_missing');
      ok = false;
    } else if (seam === 'invalid') {
      problem('bank_mapping_unreadable');
      ok = false;
    } else {
      if (seam >= options.until) {
        problem('bank_mapping_seam_not_before_until');
        ok = false;
      }
      if (summary.lastOverall !== null && seam > summary.lastOverall) {
        problem('bank_mapping_seam_after_last_transaction');
        ok = false;
      }
    }
    if (!ok || name === null || iban === 'invalid' || seam === null || seam === 'invalid') continue;
    const startDate = options.closedThroughYear !== null ? `${options.closedThroughYear + 1}-01-01` : (summary.firstOverall as string);
    mapped.push({ checkAccountId: id, name, iban, seamDate: seam, startDate });
  }
  // a check account the file does not list at all is undecided, too
  for (const summary of summaries) {
    if (!seen.has(summary.id) && (summary.before > 0 || options.usedByPayments.has(summary.id))) problem('bank_mapping_undecided');
  }
  for (const count of ibans.values()) if (count > 1) problem('bank_mapping_iban_duplicate', count);
  if (found.size > 0) return fail();
  return { accounts: mapped, cashAccounts: cash };
}

/** The check accounts that an entry of the plan books on. */
export function checkAccountsUsedBy(plan: ImportPlan): Set<string> {
  const used = new Set<string>();
  for (const entry of plan.entries) for (const line of entry.lines) if (line.accountRef.kind === 'check_account') used.add(line.accountRef.id);
  return used;
}

/**
 * The plan with the mapping applied: the counter line of every payment of a mapped check account names the ledger account
 * of the bank account instead (`bank_ledger`), and the check account is no planned account any more, so no imported
 * account is made for it. The same for a check account mapped to the cash box: its lines name the cash account of the
 * organization (`cash_ledger`). Pure; nothing else of the plan changes.
 */
export function applyBankMapping(plan: ImportPlan, mapping: BankMapping): ImportPlan {
  const banks = new Set(mapping.accounts.map((account) => account.checkAccountId));
  const cash = new Set(mapping.cashAccounts);
  const mapped = new Set([...banks, ...cash]);
  const swap = (line: PlannedEntryLine): PlannedEntryLine =>
    line.accountRef.kind === 'check_account' && mapped.has(line.accountRef.id)
      ? { ...line, accountRef: { kind: banks.has(line.accountRef.id) ? 'bank_ledger' : 'cash_ledger', id: line.accountRef.id } satisfies AccountRef }
      : line;
  return {
    ...plan,
    accounts: plan.accounts.filter((account) => !(account.ref.kind === 'check_account' && mapped.has(account.ref.id))),
    bankMapping: true,
    bankAccounts: mapping.accounts,
    cashAccounts: mapping.cashAccounts,
    entries: plan.entries.map((entry) => (entry.lines.some((line) => line.accountRef.kind === 'check_account' && mapped.has(line.accountRef.id)) ? { ...entry, lines: entry.lines.map(swap) } : entry)),
  };
}
