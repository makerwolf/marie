/**
 * The command line of the sevdesk import (docs/spikes/0017-import-sevdesk-notes.md). It lives in the composition root
 * because it needs the database, the file store and the command registry together; the mapping and the runner are in
 * `@marie/import-sevdesk`.
 *
 *   pnpm import:sevdesk -- --export-dir <dir> --until <YYYY-MM-DD> --closed-through <YYYY|none> [--dry-run] [--report <file>]
 *
 * `--dry-run` reads the export, builds and checks the plan and prints the report; it needs no database and writes
 * nothing. Without it the plan is applied through the command layer as the importing user: the database URL
 * (application role) comes from `--database-url` or MARIE_DATABASE_URL, the file store directory from `--file-dir` or
 * MARIE_FILE_DIR, the organization and user from `--organization-id` and `--user-id` (required). The schema must be up to date.
 *
 * Console output and report hold reason codes, record kinds, field names, counts and year labels only.
 */
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, assertApplicationRole, checkSchemaVersion, createDatabase, createPool, describeSchemaCheck, organizationExists } from '@marie/db';
import { FILE_STORE, type FileStore } from '@marie/files';
import { IMPORT_STORE, ORGANIZATION_STORE } from '@marie/ledger';
import {
  AccountMappingError,
  BankMappingError,
  InvoiceMappingError,
  PlanOptionsError,
  RunnerError,
  TAX_PROFILE_MISSING,
  taxProfileGapsOf,
  type TreatmentSpan,
  applyDecisions,
  applyInvoiceArchiveOnly,
  applyPlan,
  buildReport,
  bankMappingTemplateFromDirectory,
  buildAccountMappingTemplate,
  buildInvoiceMappingTemplate,
  buildTotals,
  formatAccountMappingProblems,
  formatBankMappingProblems,
  formatInvoiceMappingProblems,
  formatReport,
  formatManifestProblems,
  planFromDirectory,
  readTransactionFile,
  readVoucherFile,
  totalsRowCount,
  totalsToCsv,
  totalsToJson,
  verifyManifest,
  type ImportDecision,
  type ImportPlan,
  type ImportReport,
  type ContactChecks,
  type OpenYearCountry,
  type ProblemCount,
} from '@marie/import-sevdesk';
import { austria } from '@marie/country-at';
import { DiskFileStore } from '@marie/storage-disk';
import { createCommandRegistry } from './commands.js';
import { contactChecksOf } from './import-contact-checks.js';
import { openYearCountryOf } from './import-open-year-country.js';
import { decisionCounts } from './import-run-job.js';
import { fillAccountMappingFile, type Terminal } from './import-fill-account-mapping.js';
import { mayWriteSecrets } from './totals-guard.js';

export interface CliOptions {
  readonly exportDir: string;
  readonly until: string;
  /** The last year imported as closed; null: none. */
  readonly closedThrough: number | null;
  readonly dryRun: boolean;
  readonly report: string | undefined;
  readonly totals: string | undefined;
  /** Write a template of the bank mapping here (needs --dry-run). */
  readonly writeBankMapping: string | undefined;
  /** Read the bank mapping from here. */
  readonly bankMapping: string | undefined;
  /** Write a template of the account mapping for open years here (needs --dry-run). */
  readonly writeAccountMapping: string | undefined;
  /** Read the account mapping for open years from here. */
  readonly accountMapping: string | undefined;
  /** Fill in a template of the account mapping written before, row by row, in the terminal (needs --dry-run). */
  readonly fillAccountMapping: string | undefined;
  /** Write a template of the invoice mapping for open years here (needs --dry-run). */
  readonly writeInvoiceMapping: string | undefined;
  /** Read the invoice mapping for open years from here. */
  readonly invoiceMapping: string | undefined;
  /** A JSON file with decisions about the documents that fall out of the import (`[{sourceKind, sourceId, reason, choice}]`). */
  readonly decisions: string | undefined;
  /** The person states that every document on the list that has no decision is left out. */
  readonly leaveOutUndecided: boolean;
  readonly assumeBaseCurrency: boolean;
  /** How an expense voucher in a foreign currency of an open year is converted (ADR-0041); `undefined`: not chosen, such vouchers are not planned. */
  readonly foreignCurrencyOpenYears: 'as_booked' | 'marie' | undefined;
  /** Apply an export that has no manifest (it is flagged). */
  readonly allowUnsealed: boolean;
  /** Write the invoice archive only (ADR-0067), for an organization whose import was completed with the same dates. */
  readonly onlyInvoiceArchive: boolean;
  readonly databaseUrl: string | undefined;
  readonly fileDir: string | undefined;
  readonly organizationId: string;
  readonly userId: string;
  readonly maxFileMb: number;
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export const USAGE = `Usage: pnpm import:sevdesk -- --export-dir <dir> --until <YYYY-MM-DD> --closed-through <YYYY|none> [--dry-run] [--report <file>]
  --export-dir <dir>               the directory scripts/sevdesk-export.mjs wrote
  --until <YYYY-MM-DD>             the day up to which the old system was used: records dated on or after it are out of scope
  --closed-through <YYYY|none>     the last year imported as CLOSED (required, no default). A year imported as closed can never be
                                   opened again. Its 31 December must lie before --until. Every later year up to the year of the last
                                   day before --until is OPEN: recognised and counted, not imported yet. "none": no year is closed
  --dry-run                        build and check the plan, print the report, touch no database and no file store
  --report <file>                  also write the report (counts and reason codes only) as JSON
  --totals <file>                  write the sums per year for reconciliation: <file> as CSV and <file>.json. They hold AMOUNTS
                                   of the account, so the path must be ignored by git (or outside any repository); mode 0600
  --write-bank-mapping <file>      with --dry-run: write a template that lists every check account of the export (id, name, IBAN, type, number and dates
                                   of its transactions before --until) and the fields to fill in: target ("bank_account", "cash", "none"), the bank account (name, IBAN) and the
                                   seam date. "cash" marks the cash box: no bank account is made and no transaction is stored, name, IBAN and seam date are ignored, its
                                   payments move the cash account of the organization (system role cash); several check accounts may be "cash". It holds names and IBANs of real accounts: the path must be ignored by git (or outside any repository), mode 0600,
                                   an existing file is not overwritten, and nothing of it goes to the console or the report
  --bank-mapping <file>            read the filled-in mapping: each check account with the target "bank_account" becomes a bank account of MARIE, its transactions are stored (up to
                                   its seam date) and its payments are linked to them; a check account with the target "cash" makes none: its entries move the cash account,
                                   an expense voucher paid on it is booked with receipt.book (cash) on the payment date and an issued invoice paid on it with invoice.record_payment (cash). Refused as a whole when a check account with transactions or payments is undecided, an id
                                   is unknown, a seam is missing, not before --until or later than the last transaction. Without it nothing of the old bank transactions is imported
  --write-account-mapping <file>   with --dry-run: write a template that lists every combination (booking account, tax type, tax set, rate) that the expense vouchers of open
                                   years use, with a help block (the tax codes and expense categories the country knows) and the fields to fill in: target ("receipt", the default, or
                                   "not_an_expense" for a booking account that is not an expense at all, "tax_office_vat" for VAT paid to the tax office, "private" for private withdrawals and deposits, "income_tax" for income tax), category and
                                   taxCodeKey (both null for every target but "receipt"). It holds names of booking accounts: the path must be ignored by git (or outside any repository), mode 0600, an existing file is not
                                   overwritten, and nothing of it goes to the console or the report
  --account-mapping <file>         read the filled-in mapping: the expense vouchers of open years are PLANNED as receipts (unpaid, or paid once on a check account
                                   that is mapped to a bank account); a dry run only plans them, a run APPLIES them after the closed part as ordinary receipts: ready or
                                   in review, the paid ones booked and posted through their stored bank transaction (or, when paid on a check account mapped to "cash", with receipt.book on the cash account).
                                   A voucher with a line whose combination is "not_an_expense" is not planned at all (flagged open_receipt_not_an_expense): its bank transaction stays open and is
                                   booked in MARIE through bank matching. Refused as a whole when a combination has no target (or a "not_an_expense" row has a category or tax code),
                                   a category is not in the country template, a tax code is not valid on a date it is used on or has another rate than the source (a
                                   reverse-charge code fits a source with rate 0 and tax 0). The run also checks the categories against the real chart and stops the open
                                   part, with codes, if one is missing or archived. Without it open years are only counted
  --fill-account-mapping <file>    with --dry-run, in a terminal: ask, row by row, for every combination of a template that --write-account-mapping wrote and that is not
                                   decided yet (or is decided invalidly), offering only the categories valid on both dates and the tax codes that pass the check, and write the
                                   answers into the same file after every row (commands: n not an expense, s skip, b back, q save and quit, ? help). Needs a terminal on stdin and stdout, because
                                   the names of booking accounts are shown: it refuses otherwise. The path must be ignored by git (or outside any repository). Cannot be combined
                                   with --write-account-mapping or --account-mapping. The console says only counts; no report is printed. Exit 0 when every row is decided and
                                   the file passes the check, 3 when rows are left
  --write-invoice-mapping <file>   with --dry-run: write a template that lists every combination (tax type, tax set, small-settlement flag, tax rate) that the issued invoices of open
                                   years use, with a help block (the output tax codes and income categories the country knows) and the fields to fill in: category and taxCodeKey.
                                   It is a file of its own, apart from the account mapping. It holds tax types and dates of the account: the path must be ignored by version
                                   control (or outside any repository), mode 0600, an existing file is not overwritten, and nothing of it goes to the console or the report
  --invoice-mapping <file>         read the filled-in mapping: the issued invoices of open years (dated in an open year, or dated before the first open year and not paid at all
                                   before it) are PLANNED, with their contacts and the highest invoice numbers; a dry run only plans them, a run APPLIES them after the receipts of
                                   open years: each becomes an ISSUED invoice of MARIE with its number as it is and its ORIGINAL PDF (MARIE does not render it), its payments are booked
                                   through the stored bank transaction and posted, and the invoice number series of MARIE moves past the highest old number if it has the format of the
                                   old numbers (else a flagged reason says so). The run checks the categories, the tax codes and the numbers before anything of the invoices is written
                                   and stops this part, with codes, if one fails. Cancellations, cancelled, advance and final invoices, credits, refunds, payments that cannot be used
                                   and invoices without a number are not planned (flagged, with a reason code). Refused as a whole when a combination has no target, a category is not an
                                   income category of the country template, a tax code is not valid for output tax on a date it is used on or has another rate than the source. Without it
                                   they are only counted
  --decisions <file>               read the decisions about the documents that fall out of the import: a JSON array of {sourceKind ("voucher"|"invoice"), sourceId, reason, choice
                                   ("leave_out"|"as_receipt_for_review")}. Applied after the mappings; a decision counts only when the document is on the list with that reason and offers
                                   the choice. The console says only how many were applied, stale (another reason, choice not offered) or unknown (not on the list)
  --leave-out-undecided            the documents on the list without a decision are left out (they stay in the sealed export). The console says how many, by reason code.
                                   A real run is refused while documents are undecided and neither this flag nor --decisions covers them; a dry run prints how many there are
  --allow-unsealed                 apply an export that has no manifest.json (flagged as manifest_missing); without it only a dry run accepts one.
                                   An export whose files do not match its manifest is always refused
  --only-invoice-archive           write only the invoice archive (the invoices of closed years, ADR-0067) of an import that was completed with the same --until and
                                   --closed-through; no entry, account or contact is created and no year changes. Needs no mapping, decision or tax profile
  --assume-eur-if-currency-missing take EUR for documents without a currency (default: skip them)
  --foreign-currency-open-years <as_booked|marie>
                                   how an expense voucher in a foreign currency of an open year is converted: "as_booked" with the rate and the Euro amount of the old
                                   system, "marie" by MARIE's rules (rate of the day, amount of the bank). No default: without it such vouchers are skipped
                                   (currency_foreign_choice_missing). Vouchers of closed years come in as booked either way
  --database-url <url>             application role (default: MARIE_DATABASE_URL); not needed with --dry-run
  --file-dir <dir>                 file store directory (default: MARIE_FILE_DIR or .data/files)
  --organization-id <uuid>         the organization to import into (required unless --dry-run)
  --user-id <uuid>                 the importing user (required unless --dry-run)
  --max-file-mb <n>                largest file a receipt takes, default 20
Every contact of the export is planned, whatever the years and mappings; a real run imports them as ordinary contacts (after the closed part, before the
receipts and invoices of open years). A contact that an earlier run made is never changed or overwritten. A dry run only plans them.
Every part of the export becomes an item of the catalogue in the same way (ADR-0036); invoice lines that point at a part carry its item. The report counts the
items and the parts with stock keeping (the stock is not taken over). A dry run only plans them.
`;

export function parseArguments(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): CliOptions {
  const args = argv.filter((arg, index) => !(arg === '--' && index === 0));
  const values = new Map<string, string>();
  const flags = new Set<string>();
  const valued = new Set(['--export-dir', '--until', '--closed-through', '--report', '--totals', '--write-bank-mapping', '--bank-mapping', '--write-account-mapping', '--account-mapping', '--fill-account-mapping', '--write-invoice-mapping', '--invoice-mapping', '--decisions', '--foreign-currency-open-years', '--database-url', '--file-dir', '--organization-id', '--user-id', '--max-file-mb']);
  const boolean = new Set(['--dry-run', '--assume-eur-if-currency-missing', '--allow-unsealed', '--leave-out-undecided', '--only-invoice-archive']);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (boolean.has(arg)) flags.add(arg);
    else if (valued.has(arg)) {
      const value = args[index + 1];
      if (value === undefined || value.startsWith('--')) throw new UsageError(`${arg} needs a value.`);
      values.set(arg, value);
      index += 1;
    } else throw new UsageError(`Unknown argument ${arg.startsWith('--') ? arg : '(not an option)'}.`);
  }
  const exportDir = values.get('--export-dir');
  const until = values.get('--until');
  if (exportDir === undefined) throw new UsageError('--export-dir is required.');
  if (until === undefined) throw new UsageError('--until is required.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || Number.isNaN(Date.parse(`${until}T00:00:00Z`)) || new Date(`${until}T00:00:00Z`).toISOString().slice(0, 10) !== until) {
    throw new UsageError('--until must be a calendar date (YYYY-MM-DD).');
  }
  const closedThroughText = values.get('--closed-through');
  if (closedThroughText === undefined) {
    throw new UsageError('--closed-through is required: name the last year to import as closed (YYYY), or "none". A year imported as closed can never be opened again, so there is no default.');
  }
  let closedThrough: number | null = null;
  if (closedThroughText !== 'none') {
    if (!/^\d{4}$/.test(closedThroughText)) throw new UsageError('--closed-through must be a year (YYYY) or "none".');
    closedThrough = Number(closedThroughText);
    if (closedThrough < 2000) throw new UsageError('--closed-through must be a year from 2000 on, or "none".');
    if (`${closedThroughText}-12-31` >= until) throw new UsageError('--closed-through: 31 December of that year must lie before --until; a year that is not over cannot be imported as closed.');
  }
  if (values.has('--write-bank-mapping') && !flags.has('--dry-run')) throw new UsageError('--write-bank-mapping needs --dry-run: the template is written before anything is imported.');
  if (values.has('--write-bank-mapping') && values.has('--bank-mapping')) throw new UsageError('--write-bank-mapping and --bank-mapping are two steps: write the template, fill it in, then run with --bank-mapping.');
  if (values.has('--write-account-mapping') && !flags.has('--dry-run')) throw new UsageError('--write-account-mapping needs --dry-run: the template is written before anything is imported.');
  if (values.has('--write-account-mapping') && values.has('--account-mapping')) throw new UsageError('--write-account-mapping and --account-mapping are two steps: write the template, fill it in, then run with --account-mapping.');
  if (values.has('--write-invoice-mapping') && !flags.has('--dry-run')) throw new UsageError('--write-invoice-mapping needs --dry-run: the template is written before anything is imported.');
  if (values.has('--write-invoice-mapping') && values.has('--invoice-mapping')) throw new UsageError('--write-invoice-mapping and --invoice-mapping are two steps: write the template, fill it in, then run with --invoice-mapping.');
  if (values.has('--fill-account-mapping') && !flags.has('--dry-run')) throw new UsageError('--fill-account-mapping needs --dry-run: the file is filled in before anything is imported.');
  if (values.has('--fill-account-mapping') && (values.has('--write-account-mapping') || values.has('--account-mapping'))) {
    throw new UsageError('--fill-account-mapping works on a template that was written before: it cannot be combined with --write-account-mapping or --account-mapping.');
  }
  const foreignChoice = values.get('--foreign-currency-open-years');
  if (foreignChoice !== undefined && foreignChoice !== 'as_booked' && foreignChoice !== 'marie') throw new UsageError('--foreign-currency-open-years must be "as_booked" or "marie".');
  const organizationId = values.get('--organization-id') ?? '';
  const userId = values.get('--user-id') ?? '';
  const maxFileMb = Number(values.get('--max-file-mb') ?? 20);
  if (!Number.isFinite(maxFileMb) || maxFileMb <= 0 || maxFileMb > 200) throw new UsageError('--max-file-mb must be a number above 0, at most 200.');
  return {
    exportDir: resolve(exportDir),
    until,
    closedThrough,
    dryRun: flags.has('--dry-run'),
    report: values.get('--report'),
    totals: values.get('--totals'),
    writeBankMapping: values.get('--write-bank-mapping'),
    bankMapping: values.get('--bank-mapping'),
    writeAccountMapping: values.get('--write-account-mapping'),
    accountMapping: values.get('--account-mapping'),
    fillAccountMapping: values.get('--fill-account-mapping'),
    writeInvoiceMapping: values.get('--write-invoice-mapping'),
    invoiceMapping: values.get('--invoice-mapping'),
    decisions: values.get('--decisions'),
    leaveOutUndecided: flags.has('--leave-out-undecided'),
    assumeBaseCurrency: flags.has('--assume-eur-if-currency-missing'),
    foreignCurrencyOpenYears: foreignChoice,
    allowUnsealed: flags.has('--allow-unsealed'),
    onlyInvoiceArchive: flags.has('--only-invoice-archive'),
    databaseUrl: values.get('--database-url') ?? env['MARIE_DATABASE_URL'],
    fileDir: values.get('--file-dir') ?? env['MARIE_FILE_DIR'],
    organizationId,
    userId,
    maxFileMb,
  };
}

export interface CliDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly today?: () => string;
  /** The time of the run, for the header of the totals file. */
  readonly now?: () => Date;
  /** For tests: a country for the plan of open years instead of the Austrian module. */
  readonly openYearCountry?: OpenYearCountry;
  /** For tests: the check of a VAT number of a contact instead of the Austrian module's. */
  readonly contactChecks?: ContactChecks;
  /**
   * The terminal of the person for --fill-account-mapping: `null` (or absent) when stdin and stdout are not both a terminal, so that
   * the names of booking accounts never reach a log or a pipe.
   */
  readonly terminal?: () => Terminal | null;
  /** For tests: a file store instead of the directory. */
  readonly fileStore?: FileStore;
}

/** The documents of the list without a decision, by reason code. */
function undecidedByReason(plan: ImportPlan): Map<string, number> {
  const counts = new Map<string, number>();
  for (const exception of plan.exceptions) if (exception.decision === null) counts.set(exception.reason, (counts.get(exception.reason) ?? 0) + 1);
  return counts;
}

const formatByReason = (counts: ReadonlyMap<string, number>): string => (counts.size === 0 ? '' : ` (${[...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([reason, count]) => `${reason}: ${count}`).join(', ')})`);

/** The decisions of a file, or undefined when it is not an array of well-formed decisions. */
function parseDecisionsFile(raw: unknown): ImportDecision[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const parsed: ImportDecision[] = [];
  for (const item of raw as unknown[]) {
    if (typeof item !== 'object' || item === null) return undefined;
    const { sourceKind, sourceId, reason, choice } = item as Record<string, unknown>;
    if ((sourceKind !== 'voucher' && sourceKind !== 'invoice') || typeof sourceId !== 'string' || sourceId === '' || typeof reason !== 'string' || reason === '' || (choice !== 'leave_out' && choice !== 'as_receipt_for_review')) return undefined;
    parsed.push({ sourceKind, sourceId, reason: reason as ImportDecision['reason'], choice });
  }
  return parsed;
}

/** What may be said about an unexpected error: its class and code, never its message (it might carry a value). */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  const code = (error as { code?: unknown }).code;
  return `${error.name}${typeof code === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(code) ? ` [${code}]` : ''}`;
}

/**
 * The open years a run would book into that no tax profile covers, for the dry run. Only when a database and an organization are given
 * (a dry run needs neither); a database that cannot be read says nothing here: the real run checks again before it writes.
 */
async function taxGapsForDryRun(plan: ImportPlan, options: CliOptions): Promise<{ readonly years: number[]; readonly periods: TreatmentSpan[] }> {
  const none = { years: [], periods: [] };
  if (options.databaseUrl === undefined || options.databaseUrl === '' || options.organizationId === '' || options.userId === '') return none;
  const pool = createPool(options.databaseUrl, { max: 1, applicationName: 'marie-import-sevdesk' });
  try {
    const db = createDatabase(pool);
    if (!(await organizationExists(db, options.organizationId))) return none;
    const { registry } = createCommandRegistry({ maxFileBytes: 1 });
    const executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(db, []) });
    const actor: Actor = { type: 'user', id: options.userId, scopes: new Set(registry.list().map((command) => command.scope)) };
    const result = await executor.execute('tax_profile.list', {}, { actor, channel: 'job', organizationId: options.organizationId, now: new Date() });
    if (result.status !== 'executed') return none;
    const periods = (result.output as { periods: Array<{ validFrom: string; validTo: string | null; profitVatTreatment: 'net' | 'gross' }> }).periods;
    return { years: taxProfileGapsOf(plan, periods), periods };
  } catch {
    return none;
  } finally {
    await pool.end();
  }
}

/** Exit code: 0 done, 1 failed or refused, 2 usage, 3 done but some records were refused or years left open. */
export async function runImportCli(argv: readonly string[], deps: CliDeps): Promise<number> {
  let options: CliOptions;
  try {
    options = parseArguments(argv, deps.env);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    deps.err(`${error.message}\n\n${USAGE}`);
    return 2;
  }

  // The totals hold amounts: refuse before anything is read if they could end up in a commit.
  if (options.totals !== undefined && !(mayWriteSecrets(options.totals) && mayWriteSecrets(`${options.totals}.json`))) {
    deps.err('Refusing to write the totals: they hold amounts of the account, so the file must be git-ignored (or outside any git repository).\n');
    return 2;
  }

  // The fill-in shows names of booking accounts: only into a terminal, and only into a file git cannot commit.
  let terminal: Terminal | null = null;
  if (options.fillAccountMapping !== undefined) {
    terminal = deps.terminal?.() ?? null;
    if (terminal === null) {
      deps.err('Refusing --fill-account-mapping: stdin and stdout must both be a terminal. The names of booking accounts are shown, and they must not end up in a log or a pipe.\n');
      return 2;
    }
    if (!mayWriteSecrets(options.fillAccountMapping)) {
      terminal.close();
      deps.err('Refusing --fill-account-mapping: the file holds names of booking accounts, so it must be git-ignored (or outside any git repository).\n');
      return 2;
    }
    if (!existsSync(options.fillAccountMapping)) {
      terminal.close();
      deps.err('Refusing --fill-account-mapping: the file does not exist. Write the template first with --write-account-mapping.\n');
      return 2;
    }
  }

  // The mapping template holds names and IBANs of the account: the same guards as for the totals, and a file that is there is kept.
  if (options.writeBankMapping !== undefined) {
    if (!mayWriteSecrets(options.writeBankMapping)) {
      deps.err('Refusing to write the bank mapping template: it holds names and IBANs of the account, so the file must be git-ignored (or outside any git repository).\n');
      return 2;
    }
    if (existsSync(options.writeBankMapping)) {
      deps.err('Refusing to write the bank mapping template: the file exists already and is not overwritten. Choose another path or remove it yourself.\n');
      return 2;
    }
  }

  if (options.writeAccountMapping !== undefined) {
    if (!mayWriteSecrets(options.writeAccountMapping)) {
      deps.err('Refusing to write the account mapping template: it holds names of booking accounts of the account, so the file must be git-ignored (or outside any git repository).\n');
      return 2;
    }
    if (existsSync(options.writeAccountMapping)) {
      deps.err('Refusing to write the account mapping template: the file exists already and is not overwritten. Choose another path or remove it yourself.\n');
      return 2;
    }
  }

  if (options.writeInvoiceMapping !== undefined) {
    if (!mayWriteSecrets(options.writeInvoiceMapping)) {
      deps.err('Refusing to write the invoice mapping template: it holds tax types and dates of the account, so the file must be git-ignored (or outside any git repository).\n');
      return 2;
    }
    if (existsSync(options.writeInvoiceMapping)) {
      deps.err('Refusing to write the invoice mapping template: the file exists already and is not overwritten. Choose another path or remove it yourself.\n');
      return 2;
    }
  }

  // The seal comes first: nothing of the export is read before it is known that it is unchanged.
  const manifest = await verifyManifest(options.exportDir);
  let manifestSha256: string | undefined;
  const manifestProblems: ProblemCount[] = [];
  if (manifest.status === 'mismatch') {
    deps.err(`Refusing to read the export: manifest_mismatch (${formatManifestProblems(manifest.problems)}). The files are not what the manifest sealed; fetch the export again.\n`);
    return 1;
  }
  if (manifest.status === 'missing') {
    if (!options.dryRun && !options.allowUnsealed) {
      deps.err('Refusing to import an export without a manifest (manifest_missing): nobody can tell whether it is unchanged since it was fetched. Fetch it again with the current scripts/sevdesk-export.mjs, or pass --allow-unsealed to import it anyway.\n');
      return 1;
    }
    manifestProblems.push({ reason: 'manifest_missing', kind: 'resource', count: 1 });
  } else {
    manifestSha256 = manifest.manifestSha256;
    deps.out(`Manifest: ok (${manifest.fileCount} files unchanged since they were fetched).\n`);
  }

  if (options.writeBankMapping !== undefined) {
    try {
      const template = await bankMappingTemplateFromDirectory(options.exportDir, options.until);
      await mkdir(dirname(resolve(options.writeBankMapping)), { recursive: true });
      await writeFile(options.writeBankMapping, `${JSON.stringify(template, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      await chmod(options.writeBankMapping, 0o600);
      // nothing of the template goes to the console
      deps.out(`Bank mapping template written: ${template.checkAccounts.length} check accounts to decide.\n`);
    } catch (error) {
      deps.err(`The bank mapping template could not be written (${describeError(error)}).\n`);
      return 1;
    }
  }

  let bankMapping: unknown;
  if (options.bankMapping !== undefined) {
    try {
      bankMapping = JSON.parse(await readFile(options.bankMapping, 'utf8'));
    } catch {
      deps.err('Refusing the bank mapping: bank_mapping_unreadable: 1 (the file cannot be read or is not JSON).\n');
      return 1;
    }
  } else {
    manifestProblems.push({ reason: 'bank_mapping_missing', kind: 'resource', count: 1 });
  }

  let accountMapping: unknown;
  if (options.accountMapping !== undefined) {
    try {
      accountMapping = JSON.parse(await readFile(options.accountMapping, 'utf8'));
    } catch {
      deps.err('Refusing the account mapping: account_mapping_unreadable: 1 (the file cannot be read or is not JSON).\n');
      return 1;
    }
  }
  let invoiceMapping: unknown;
  if (options.invoiceMapping !== undefined) {
    try {
      invoiceMapping = JSON.parse(await readFile(options.invoiceMapping, 'utf8'));
    } catch {
      deps.err('Refusing the invoice mapping: invoice_mapping_unreadable: 1 (the file cannot be read or is not JSON).\n');
      return 1;
    }
  }
  let decisions: readonly ImportDecision[] = [];
  if (options.decisions !== undefined) {
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(options.decisions, 'utf8'));
    } catch {
      deps.err('Refusing the decisions: decisions_unreadable: 1 (the file cannot be read or is not JSON).\n');
      return 1;
    }
    const parsed = parseDecisionsFile(raw);
    if (parsed === undefined) {
      deps.err('Refusing the decisions: decisions_invalid: 1 (the file must be an array of {sourceKind, sourceId, reason, choice}).\n');
      return 1;
    }
    decisions = parsed;
  }
  const openYearCountry = deps.openYearCountry ?? openYearCountryOf(austria);

  let plan: ImportPlan;
  try {
    plan = await planFromDirectory(options.exportDir, {
      ...(bankMapping !== undefined && { bankMapping }),
      ...(accountMapping !== undefined && { accountMapping }),
      ...(invoiceMapping !== undefined && { invoiceMapping }),
      ...((accountMapping !== undefined || invoiceMapping !== undefined) && { openYearCountry }),
      contactChecks: deps.contactChecks ?? contactChecksOf(austria),
      cutover: options.until,
      closedThroughYear: options.closedThrough,
      today: deps.today?.() ?? new Date().toISOString().slice(0, 10),
      assumeBaseCurrencyWhenMissing: options.assumeBaseCurrency,
      ...(options.foreignCurrencyOpenYears !== undefined && { foreignCurrencyOpenYears: options.foreignCurrencyOpenYears }),
      maxFileBytes: Math.floor(options.maxFileMb * 1024 * 1024),
    });
  } catch (error) {
    if (error instanceof AccountMappingError) {
      deps.err(`Refusing the account mapping (${formatAccountMappingProblems(error.problems)}). Nothing was imported; fix the file and run again.\n`);
      return 1;
    }
    if (error instanceof InvoiceMappingError) {
      deps.err(`Refusing the invoice mapping (${formatInvoiceMappingProblems(error.problems)}). Nothing was imported; fix the file and run again.\n`);
      return 1;
    }
    if (error instanceof BankMappingError) {
      deps.err(`Refusing the bank mapping (${formatBankMappingProblems(error.problems)}). Nothing was imported; fix the file and run again.\n`);
      return 1;
    }
    deps.err(error instanceof PlanOptionsError ? `${error.message}\n` : `The export could not be read (${describeError(error)}).\n`);
    return 1;
  }

  if (options.writeAccountMapping !== undefined) {
    try {
      const template = buildAccountMappingTemplate(plan, openYearCountry);
      await mkdir(dirname(resolve(options.writeAccountMapping)), { recursive: true });
      await writeFile(options.writeAccountMapping, `${JSON.stringify(template, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      await chmod(options.writeAccountMapping, 0o600);
      // nothing of the template goes to the console
      deps.out(`Account mapping template written: ${template.combinations.length} combinations to decide.\n`);
    } catch (error) {
      deps.err(`The account mapping template could not be written (${describeError(error)}).\n`);
      return 1;
    }
  }

  if (options.writeInvoiceMapping !== undefined) {
    try {
      const template = buildInvoiceMappingTemplate(plan, openYearCountry);
      await mkdir(dirname(resolve(options.writeInvoiceMapping)), { recursive: true });
      await writeFile(options.writeInvoiceMapping, `${JSON.stringify(template, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      await chmod(options.writeInvoiceMapping, 0o600);
      // nothing of the template goes to the console
      deps.out(`Invoice mapping template written: ${template.combinations.length} combinations to decide.\n`);
    } catch (error) {
      deps.err(`The invoice mapping template could not be written (${describeError(error)}).\n`);
      return 1;
    }
  }

  if (options.fillAccountMapping !== undefined && terminal !== null) {
    try {
      const filled = await fillAccountMappingFile({ path: options.fillAccountMapping, plan, country: openYearCountry, closedThrough: options.closedThrough, until: options.until, terminal });
      (filled.code === 0 || filled.code === 3 ? deps.out : deps.err)(`${filled.message}\n`);
      return filled.code;
    } finally {
      terminal.close();
    }
  }

  if (options.decisions !== undefined) {
    const applied = applyDecisions(plan, decisions, openYearCountry);
    plan = applied.plan;
    deps.out(`Decisions: ${decisions.length - applied.stale - applied.unknown} applied, ${applied.stale} stale, ${applied.unknown} unknown.\n`);
  }
  if (options.leaveOutUndecided) {
    const left = undecidedByReason(plan);
    plan = { ...plan, exceptions: plan.exceptions.map((exception) => (exception.decision === null ? { ...exception, decision: 'leave_out' as const } : exception)) };
    deps.out(`Left out without a decision: ${[...left.values()].reduce((sum, count) => sum + count, 0)}${formatByReason(left)}.\n`);
  }

  const writeReport = async (report: ImportReport): Promise<void> => {
    if (options.report === undefined) return;
    await mkdir(dirname(resolve(options.report)), { recursive: true });
    await writeFile(options.report, `${JSON.stringify(report, null, 2)}\n`);
  };

  if (options.totals !== undefined) {
    const totals = buildTotals(plan, deps.now?.() ?? new Date());
    await mkdir(dirname(resolve(options.totals)), { recursive: true });
    await writeFile(options.totals, totalsToCsv(totals), { mode: 0o600 });
    await writeFile(`${options.totals}.json`, totalsToJson(totals), { mode: 0o600 });
    await chmod(options.totals, 0o600);
    await chmod(`${options.totals}.json`, 0o600);
    // nothing of the totals goes to the console
    deps.out(`Totals written (CSV and JSON): ${totals.years.length} years, ${totalsRowCount(totals)} rows.\n`);
  }

  if (options.dryRun) {
    const { years: taxYears, periods: taxPeriods } = await taxGapsForDryRun(plan, options);
    const report = buildReport(plan, 'dry_run', undefined, manifestProblems, taxYears, taxPeriods);
    deps.out(formatReport(report));
    const undecided = undecidedByReason(plan);
    deps.out(`Undecided documents that fall out of the import: ${[...undecided.values()].reduce((sum, count) => sum + count, 0)}${formatByReason(undecided)}.\n`);
    await writeReport(report);
    return plan.blockingResources.length > 0 || taxYears.length > 0 ? 1 : 0;
  }

  if (plan.blockingResources.length > 0) {
    deps.out(formatReport(buildReport(plan, 'dry_run', undefined, manifestProblems)));
    deps.err(`Refusing to import: essential resources of the export are missing (${plan.blockingResources.join(', ')}).\n`);
    return 1;
  }
  const undecided = undecidedByReason(plan);
  if (undecided.size > 0 && !options.onlyInvoiceArchive) {
    deps.err(
      `Refusing to import: ${[...undecided.values()].reduce((sum, count) => sum + count, 0)} document(s) that fall out of the import have no decision${formatByReason(undecided)}. ` +
        'Decide about them with --decisions <file>, or state that all of them are left out with --leave-out-undecided. A dry run lists the counts.\n',
    );
    return 1;
  }
  if (options.organizationId === '' || options.userId === '') {
    deps.err('--organization-id and --user-id are required (the ids are in the database; a dry run needs neither).\n');
    return 2;
  }
  if (options.databaseUrl === undefined || options.databaseUrl === '') {
    deps.err('The database URL (application role) is needed: --database-url or MARIE_DATABASE_URL. Use --dry-run to look at the plan without one.\n');
    return 2;
  }
  const fileDirectory = resolve(options.fileDir ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '.data', 'files'));
  const fileStore = deps.fileStore ?? new DiskFileStore({ root: fileDirectory });
  if (deps.fileStore === undefined) {
    try {
      await (fileStore as DiskFileStore).ensureRoot();
    } catch (error) {
      deps.err(`The file directory cannot be used (${describeError(error)}).\n`);
      return 1;
    }
  }

  const pool = createPool(options.databaseUrl, { max: 4, applicationName: 'marie-import-sevdesk' });
  try {
    const db = createDatabase(pool);
    await assertApplicationRole(db);
    // Code and database must belong together: a command that expects a table of a migration that has not been applied fails on every record.
    const schemaProblem = describeSchemaCheck(await checkSchemaVersion(db));
    if (schemaProblem !== undefined) {
      deps.err(`${schemaProblem}\n`);
      return 1;
    }
    if (!(await organizationExists(db, options.organizationId))) {
      deps.err('The organization does not exist in this database (--organization-id).\n');
      return 1;
    }

    const { registry } = createCommandRegistry({ maxFileBytes: Math.floor(options.maxFileMb * 1024 * 1024) });
    const unitOfWork = new PgUnitOfWork(db, [[FILE_STORE, fileStore]]);
    const executor = new CommandExecutor({ registry, unitOfWork });
    const actor: Actor = { type: 'user', id: options.userId, scopes: new Set(registry.list().map((command) => command.scope)) };
    const context = (): CommandContext => ({ actor, channel: 'job', organizationId: options.organizationId, now: new Date() });
    const organization = await unitOfWork.run(context(), (uow) => uow.tx.get(ORGANIZATION_STORE).get());

    if (options.onlyInvoiceArchive) {
      const runs = await unitOfWork.run(context(), (uow) => uow.tx.get(IMPORT_STORE).listRuns({ sourceSystem: plan.sourceSystem, limit: 100 }));
      const completed = runs.find((run) => run.status === 'completed');
      if (completed === undefined || completed.cutoverDate !== plan.cutover || completed.closedThroughYear !== plan.closedThroughYear) {
        deps.err(
          completed === undefined
            ? 'Refusing to write the invoice archive: no import of this organization was completed yet (the import writes the archive itself).\n'
            : 'Refusing to write the invoice archive: --until or --closed-through differ from the completed import. Give the same dates.\n',
        );
        return 1;
      }
    }

    const apply = options.onlyInvoiceArchive ? applyInvoiceArchiveOnly : applyPlan;
    const applied = await apply(
      plan,
      {
        execute: (name, input) => executor.execute(name, input, context()),
        readFile: (name) => readVoucherFile(options.exportDir, name),
        readTransactionFile: () => readTransactionFile(options.exportDir),
        openYearCountry,
        ...(organization !== undefined && { baseCurrency: organization.baseCurrency }),
      },
      { log: (line) => deps.out(`${line}\n`), manifestSha256, runCounts: { decisions: decisionCounts(plan) } },
    );
    const report = buildReport(plan, 'applied', applied, manifestProblems);
    deps.out(formatReport(report));
    await writeReport(report);
    const refused = applied.problems.some((problem) => problem.reason.startsWith('rejected:') || problem.reason === 'dependency_failed') || applied.open?.stopped === true || applied.openInvoices?.stopped === true;
    return refused || applied.yearsLeftOpen.length > 0 ? 3 : 0;
  } catch (error) {
    if (error instanceof RunnerError && error.code === TAX_PROFILE_MISSING) {
      deps.err(`Refusing to import: ${TAX_PROFILE_MISSING}: ${error.message} Nothing was written.\n`);
      return 1;
    }
    deps.err(`The import stopped (${describeError(error)}). Everything imported so far is kept; run the same command again to continue.\n`);
    return 1;
  } finally {
    await pool.end();
  }
}
