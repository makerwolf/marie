/** Types and small helpers of the bank screens. No arithmetic on money here: the server's numbers are shown as they are. */
import type { CommandInput, CommandOutput } from '../../api/client';
import type { ListFilterOptions } from '../filters';

export type BankAccount = CommandOutput<'bank_account.list'>['bankAccounts'][number];
export type Statement = CommandOutput<'bank_statement.list'>['statements'][number];
export type Transaction = CommandOutput<'bank_transaction.list'>['transactions'][number];
export type AccountSummary = CommandOutput<'bank_transaction.list'>['accounts'][number];
export type Suggestion = CommandOutput<'bank_transaction.suggest'>['suggestions'][number];
export type EntrySuggestion = CommandOutput<'bank_transaction.suggest_entries'>['entries'][number];
export type Preview = CommandOutput<'bank_statement.preview'>['preview'];
export type CsvMapping = NonNullable<CommandInput<'bank_statement.import'>['csvMapping']>;
export type StatementWarning = Statement['warnings'][number];
export type TransactionLink = Transaction['links'][number];

/**
 * The reasons of a suggestion. The generated type puts the array brackets on the last member of the union only; the server
 * sends a list of these.
 */
export type Reason = Exclude<Suggestion['reasons'], readonly unknown[]> | Extract<Suggestion['reasons'], readonly unknown[]>[number];
export const reasonsOf = (suggestion: Suggestion | EntrySuggestion): readonly Reason[] => suggestion.reasons as unknown as readonly Reason[];

export const TX_STATES = ['open', 'drafted', 'matched', 'ignored', 'before_start'] as const;
export type TxState = (typeof TX_STATES)[number];
export const TX_FILTERS = ['open', 'drafted', 'matched', 'ignored', 'before_start', 'all'] as const;
export type TxFilter = (typeof TX_FILTERS)[number];
/** What the bank list can be narrowed by (ADR-0053): the booking date, incoming or outgoing, the amount. */
export const BANK_FILTER_OPTIONS: ListFilterOptions = { directions: ['in', 'out'], amount: true };

export const isTxFilter = (value: unknown): value is TxFilter => typeof value === 'string' && (TX_FILTERS as readonly string[]).includes(value);

export const BANK_VIEWS = ['transactions', 'statements'] as const;
export type BankView = (typeof BANK_VIEWS)[number];
export const isBankView = (value: unknown): value is BankView => typeof value === 'string' && (BANK_VIEWS as readonly string[]).includes(value);

/** The bank account to work with: the one in the address if it exists, else the first active one, else the first. */
export function pickAccount(accounts: readonly BankAccount[], id: string | undefined): BankAccount | undefined {
  return accounts.find((account) => account.id === id) ?? accounts.find((account) => account.active) ?? accounts[0];
}

/** The account's CSV mapping: whether one is saved (the mapping itself is read when a CSV statement is imported). */
export const hasSavedMapping = (account: BankAccount): boolean => account.csvMapping !== null && Object.keys(account.csvMapping).length > 0;

// --- CSV column mapping -------------------------------------------------------------------------------------------------

export const COLUMN_ROLES = ['ignore', 'bookingDate', 'valueDate', 'amount', 'debit', 'credit', 'currency', 'counterpartyName', 'counterpartyIban', 'remittance', 'bankReference'] as const;
export type ColumnRole = (typeof COLUMN_ROLES)[number];

export const SEPARATORS = [';', ',', '\t'] as const;
export const ENCODINGS = ['utf-8', 'windows-1252'] as const;
export const DATE_FORMATS = ['DD.MM.YYYY', 'YYYY-MM-DD', 'DD/MM/YYYY'] as const;
export const DECIMALS = [',', '.'] as const;

/** The mapping as the person edits it: one role per column, and the settings that read the text. */
export interface MappingForm {
  readonly roles: readonly ColumnRole[];
  readonly separator: CsvMapping['separator'];
  readonly encoding: CsvMapping['encoding'];
  readonly headerRows: string;
  readonly dateFormat: CsvMapping['dateFormat'];
  readonly decimal: CsvMapping['decimal'];
}

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === 'string' && (list as readonly string[]).includes(value);
const isIndex = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

const SINGLE_ROLES = ['bookingDate', 'valueDate', 'amount', 'debit', 'credit', 'currency', 'counterpartyName', 'counterpartyIban', 'bankReference'] as const;

/**
 * The form for a CSV file: what the server saved or suggested (a saved mapping wins), as far as it can be read, over the
 * columns of the preview. Anything unreadable is left out and shows as "ignore".
 */
export function mappingFormFrom(csv: NonNullable<Preview['csv']>): MappingForm {
  const columnCount = csv.rows.reduce((most, row) => Math.max(most, row.length), 0);
  const roles: ColumnRole[] = Array.from({ length: columnCount }, () => 'ignore');
  const source = (csv.savedMapping ?? csv.suggestedMapping) as Record<string, unknown>;
  const columns = (typeof source['columns'] === 'object' && source['columns'] !== null ? source['columns'] : {}) as Record<string, unknown>;
  for (const role of SINGLE_ROLES) {
    const index = columns[role];
    if (isIndex(index) && index < columnCount) roles[index] = role;
  }
  const remittance = columns['remittance'];
  if (Array.isArray(remittance)) for (const index of remittance) if (isIndex(index) && index < columnCount) roles[index] = 'remittance';
  const headerRows = source['headerRows'];
  return {
    roles,
    separator: isOneOf(SEPARATORS, source['separator']) ? source['separator'] : isOneOf(SEPARATORS, csv.separator) ? csv.separator : ';',
    encoding: isOneOf(ENCODINGS, source['encoding']) ? source['encoding'] : isOneOf(ENCODINGS, csv.encoding) ? csv.encoding : 'utf-8',
    headerRows: isIndex(headerRows) ? String(headerRows) : '1',
    dateFormat: isOneOf(DATE_FORMATS, source['dateFormat']) ? source['dateFormat'] : 'DD.MM.YYYY',
    decimal: isOneOf(DECIMALS, source['decimal']) ? source['decimal'] : ',',
  };
}

/**
 * The form again after the preview was read anew (another separator or encoding): what the person set stays (header rows,
 * formats, the role of every column that still exists); a role on a column the new preview does not have is dropped, a new
 * column starts as "ignore".
 */
export function fitFormToPreview(form: MappingForm, csv: Pick<NonNullable<Preview['csv']>, 'rows'>): MappingForm {
  const columns = csv.rows.reduce((most, row) => Math.max(most, row.length), 0);
  return { ...form, roles: Array.from({ length: columns }, (_unused, index) => form.roles[index] ?? 'ignore') };
}

export type MappingProblem = 'bookingDate' | 'amount' | 'amountAndSplit' | 'oneOfDebitCredit' | 'twice' | 'headerRows';

/** What is wrong with the choices, as keys the screen translates; the server checks the same again. */
export function mappingProblems(form: MappingForm): MappingProblem[] {
  const problems: MappingProblem[] = [];
  const count = (role: ColumnRole): number => form.roles.filter((candidate) => candidate === role).length;
  if (count('bookingDate') === 0) problems.push('bookingDate');
  const hasAmount = count('amount') > 0;
  const hasSplit = count('debit') > 0 || count('credit') > 0;
  if (!hasAmount && !hasSplit) problems.push('amount');
  if (hasAmount && hasSplit) problems.push('amountAndSplit');
  if (!hasAmount && hasSplit && (count('debit') === 0 || count('credit') === 0)) problems.push('oneOfDebitCredit');
  if (SINGLE_ROLES.some((role) => count(role) > 1)) problems.push('twice');
  if (!/^\d{1,3}$/u.test(form.headerRows.trim())) problems.push('headerRows');
  return problems;
}

/** The mapping the import command takes. Call only when `mappingProblems` is empty. */
export function toCsvMapping(form: MappingForm): CsvMapping {
  const at = (role: ColumnRole): number | undefined => {
    const index = form.roles.indexOf(role);
    return index < 0 ? undefined : index;
  };
  const columns: CsvMapping['columns'] = { bookingDate: at('bookingDate') ?? 0 };
  const optional = ['valueDate', 'amount', 'debit', 'credit', 'currency', 'counterpartyName', 'counterpartyIban', 'bankReference'] as const;
  for (const role of optional) {
    const index = at(role);
    if (index !== undefined) columns[role] = index;
  }
  const remittance = form.roles.flatMap((role, index) => (role === 'remittance' ? [index] : []));
  if (remittance.length > 0) columns.remittance = remittance;
  return { separator: form.separator, encoding: form.encoding, headerRows: Number(form.headerRows.trim()), dateFormat: form.dateFormat, decimal: form.decimal, columns };
}

/** Dates the statements of an account cover: the earliest start and the latest end of the imported ones. */
export function coveredPeriod(statements: readonly Statement[]): { from: string; to: string } | undefined {
  let from: string | undefined;
  let to: string | undefined;
  for (const statement of statements) {
    if (statement.status !== 'imported') continue;
    if (statement.periodFrom !== null && (from === undefined || statement.periodFrom < from)) from = statement.periodFrom;
    if (statement.periodTo !== null && (to === undefined || statement.periodTo > to)) to = statement.periodTo;
  }
  return from !== undefined && to !== undefined ? { from, to } : undefined;
}

/** The newest imported statement's warnings (a gap between statements): what the head strip shows. */
export function latestImportWarnings(statements: readonly Statement[]): { statement: Statement; warnings: readonly StatementWarning[] } | undefined {
  const latest = statements.find((statement) => statement.status === 'imported');
  return latest !== undefined && latest.warnings.length > 0 ? { statement: latest, warnings: latest.warnings } : undefined;
}

/** A credit has a positive amount. */
export const isCredit = (transaction: Pick<Transaction, 'amount'>): boolean => transaction.amount > 0;

/** The text of a counterparty for a list: the name, else the IBAN, else nothing. Plain text only. */
export const counterpartyOf = (transaction: Pick<Transaction, 'counterpartyName' | 'counterpartyIban'>): string | null =>
  transaction.counterpartyName !== null && transaction.counterpartyName !== '' ? transaction.counterpartyName : transaction.counterpartyIban;
