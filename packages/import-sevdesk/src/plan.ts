/**
 * The mapping core: an export in memory in, a neutral import plan out. No file system, no clock (today is passed in),
 * no database; every decision is a rule listed in docs/spikes/0017-import-sevdesk-notes.md.
 *
 * What this is, and is not: sevdesk (bookkeeping system 1.0, cash basis) has no journal. A booking there is a voucher
 * or an invoice with positions per booking account, marked as paid by bank transactions. The entries of the plan are a
 * RECONSTRUCTION of what sevdesk reported, derived per payment, and not a copy of a journal.
 *
 * Tolerance: unknown fields are ignored, missing or odd values never throw. A record that cannot be mapped is counted
 * under a reason code and skipped, or imported and flagged; nothing is guessed. Counts and codes are all the plan
 * remembers about problems: never a value of a record.
 */
import { subtractAmounts, sumAmounts, takePayment, type Amounts } from './allocate.js';
import { calendarDate, cleanText, compareIds, flag, idOf, parseBasisPoints, parseMinorUnits, scalarText } from './decimal.js';
import type { ExportData, FileCheck, ResourceName } from './export-reader.js';
import { ESSENTIAL_RESOURCES } from './export-reader.js';
import { Problems, type ProblemCount, type ReasonCode, type RecordKind } from './reasons.js';

export const SOURCE_SYSTEM = 'sevdesk';
/** Booking accounts are created once per direction: an accounting type used for expenses and for revenue gives two. */
export type Direction = 'expense' | 'income';
export type AccountSourceKind = 'booking_account' | 'check_account' | 'technical_account';

export interface AccountRef {
  readonly kind: AccountSourceKind;
  /** Booking accounts: `<accounting type id>:<direction>`. Check accounts: the id. Technical accounts: a fixed name. */
  readonly id: string;
}
export const refKey = (ref: AccountRef): string => `${ref.kind}:${ref.id}`;

export interface PlannedAccount {
  readonly ref: AccountRef;
  /** The MARIE account key. */
  readonly key: string;
  readonly name: string;
  readonly accountKind: 'asset' | 'liability' | 'income' | 'expense';
  readonly sourceNumber: string | null;
}

export interface PlannedReceiptLine {
  readonly description: string;
  readonly accountRef: AccountRef;
  readonly net: number;
  readonly tax: number;
  readonly rateBp: number;
}

export interface PlannedReceipt {
  /** The voucher id. */
  readonly sourceId: string;
  readonly kind: 'invoice' | 'other';
  readonly supplierName: string | null;
  readonly supplierVatId: string | null;
  readonly documentNumber: string | null;
  readonly issueDate: string;
  readonly dueDate: string | null;
  readonly currency: string;
  readonly netTotal: number;
  readonly taxTotal: number;
  readonly grossTotal: number;
  readonly iban: string | null;
  readonly lines: readonly PlannedReceiptLine[];
  /** Name of the file under `files/`, when the export has a usable one that no other receipt has. */
  readonly fileName: string | null;
  /** The date the record relates to for retention: the latest of its own date and its imported payments. */
  readonly relatesTo: string;
}

export interface PlannedEntryLine {
  readonly accountRef: AccountRef;
  /** Signed minor units, debit positive. */
  readonly amount: number;
  readonly tax?: { readonly rateBp: number; readonly baseAmount: number; readonly amount: number };
}

export interface PlannedEntry {
  /** Whether the document is an expense (voucher `C`) or revenue (voucher `D`, invoice). */
  readonly direction: 'expense' | 'revenue';
  readonly sourceKind: 'payment_link' | 'unlinked_payment';
  /** The id of the payment link (`CheckAccountTransactionLog`); for a payment without a link, `<voucher|invoice>:<id>`. */
  readonly sourceId: string;
  readonly documentKind: 'voucher' | 'invoice';
  readonly entryDate: string;
  readonly description: string;
  readonly lines: readonly PlannedEntryLine[];
  /** The voucher id of the receipt that carries the lines, if the entry belongs to a voucher. */
  readonly receiptSourceId: string | null;
}

/**
 * Something that is not in the entries, with what can be said about its size without guessing: the calendar year of the
 * date it belongs to and the amount (always positive for payments), each `null` where the export does not give it.
 * Only the reconciliation totals read this; the report never does.
 */
export interface ExcludedItem {
  readonly reason: ReasonCode;
  readonly kind: RecordKind;
  readonly year: number | null;
  readonly amount: number | null;
}

export interface YearSummary {
  readonly year: number;
  readonly receipts: number;
  readonly receiptsWithFile: number;
  readonly entries: number;
}

export interface PlanStats {
  /** Rows read per resource. */
  readonly rows: Readonly<Record<string, number>>;
  readonly vouchersConsidered: number;
  readonly invoicesConsidered: number;
  readonly paymentLinksRead: number;
}

export interface ImportPlan {
  readonly sourceSystem: typeof SOURCE_SYSTEM;
  readonly cutover: string;
  readonly accounts: readonly PlannedAccount[];
  readonly receipts: readonly PlannedReceipt[];
  readonly entries: readonly PlannedEntry[];
  /** Years that lie wholly before the cut-over and carry imported records (and those between): closed after the import. */
  readonly closeYears: readonly number[];
  readonly years: readonly YearSummary[];
  readonly problems: readonly ProblemCount[];
  /** Skipped or unpaid records with year and amount where known (for the reconciliation totals). */
  readonly excluded: readonly ExcludedItem[];
  /** Documents without a currency were taken as the base currency. */
  readonly assumedBaseCurrency: boolean;
  /** Resources that were not in the export; essential ones make a run that applies the plan refuse to start. */
  readonly missingResources: readonly ResourceName[];
  readonly blockingResources: readonly ResourceName[];
  readonly stats: PlanStats;
}

export interface PlanOptions {
  /** `YYYY-01-01`: bookings dated before it are imported. */
  readonly cutover: string;
  /** `YYYY-MM-DD`; the upper end of the plausible date range is the end of the next year. */
  readonly today: string;
  readonly baseCurrency?: string;
  /** Take the base currency for documents that have none. Off by default: a missing currency is not guessed. */
  readonly assumeBaseCurrencyWhenMissing?: boolean;
}

export class PlanOptionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlanOptionsError';
  }
}

export const FIRST_PLAUSIBLE_YEAR = 2000;
const DRAFT_VOUCHER = '50';
const DRAFT_INVOICE = '100';
const PAID = '1000';
const PARTLY_PAID = '750';

type Row = Record<string, unknown>;

const asRow = (value: unknown): Row | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : null);
/** The first of the fields that has a value. */
const pick = (row: Row, ...names: string[]): unknown => {
  for (const name of names) {
    const value = row[name];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
};

/** Rows by id; identical repeats merge, different rows with one id are all dropped. */
function byId(rows: readonly unknown[], kind: 'voucher' | 'invoice', problems: Problems): Map<string, Row> {
  const groups = new Map<string, Row[]>();
  for (const raw of rows) {
    const row = asRow(raw);
    const id = row === null ? null : idOf(row['id']);
    if (row === null || id === null) {
      problems.add('row_unreadable', kind);
      continue;
    }
    groups.set(id, [...(groups.get(id) ?? []), row]);
  }
  const result = new Map<string, Row>();
  for (const [id, group] of groups) {
    const first = group[0] as Row;
    const json = JSON.stringify(first);
    if (group.every((row) => JSON.stringify(row) === json)) {
      if (group.length > 1) problems.add('row_duplicate_merged', kind, group.length - 1);
      result.set(id, first);
    } else {
      problems.add('row_conflicting_duplicate', kind, group.length);
    }
  }
  return result;
}

/** Positions grouped by the id of their parent; positions without a usable parent are counted. */
function positionsByParent(rows: readonly unknown[], parentField: 'voucher' | 'invoice', parents: ReadonlyMap<string, Row>, problems: Problems): Map<string, Row[]> {
  const seen = new Map<string, string>();
  const result = new Map<string, Row[]>();
  for (const raw of rows) {
    const row = asRow(raw);
    const parent = row === null ? null : idOf(row[parentField]);
    if (row === null) {
      problems.add('row_unreadable', 'position');
      continue;
    }
    if (parent === null || !parents.has(parent)) {
      problems.add('position_parent_missing', 'position');
      continue;
    }
    const id = idOf(row['id']);
    if (id !== null) {
      const json = JSON.stringify(row);
      const earlier = seen.get(id);
      if (earlier === json) {
        problems.add('row_duplicate_merged', 'position');
        continue;
      }
      seen.set(id, json);
    }
    result.set(parent, [...(result.get(parent) ?? []), row]);
  }
  return result;
}

interface ParsedPosition {
  readonly amounts: Amounts;
  readonly rateBp: number;
  /** The accounting type (vouchers) or the tax type bucket (invoices) the position belongs to. */
  readonly bucket: string | null;
  readonly comment: string | null;
  readonly asset: boolean;
}

type ParseResult = { readonly positions: readonly ParsedPosition[] } | { readonly skip: ReasonCode };

function parsePositions(rows: readonly Row[], kind: 'voucher' | 'invoice', bucketOf: (row: Row, rateBp: number) => string | null, problems: Problems): ParseResult {
  const positions: ParsedPosition[] = [];
  for (const row of rows) {
    let net = parseMinorUnits(pick(row, 'sumNet', 'sumNetAccounting'));
    let tax = parseMinorUnits(pick(row, 'sumTax', 'sumTaxAccounting'));
    let gross = parseMinorUnits(pick(row, 'sumGross', 'sumGrossAccounting'));
    // Invoice positions are not documented to carry all three sums: one missing sum follows from the identity.
    if (kind === 'invoice') {
      if (tax === null && net !== null && gross !== null) tax = gross - net;
      if (gross === null && net !== null && tax !== null) gross = net + tax;
      if (net === null && tax !== null && gross !== null) net = gross - tax;
    }
    if (net === null || tax === null || gross === null) return { skip: 'position_amount_unreadable' };
    if (net + tax !== gross) return { skip: 'position_amount_inconsistent' };
    if (net === 0 && tax === 0 && gross === 0) {
      problems.add('position_empty', 'position');
      continue;
    }
    const rateBp = parseBasisPoints(pick(row, 'taxRate'));
    if (rateBp === null) return { skip: 'position_rate_unreadable' };
    const bucket = bucketOf(row, rateBp);
    if (bucket === null) return { skip: 'position_account_missing' };
    positions.push({ amounts: { net, tax, gross }, rateBp, bucket, comment: cleanText(row['comment'] ?? row['name'] ?? row['text']), asset: flag(row['isAsset']) });
  }
  return { positions };
}

interface Link {
  readonly id: string;
  readonly transactionId: string | null;
  readonly documentKind: 'voucher' | 'invoice' | 'other';
  readonly documentId: string | null;
  readonly amount: unknown;
  readonly bookingDate: unknown;
  readonly toStatus: string | null;
}

const NOT_THE_OBJECT = new Set(['checkAccountTransaction', 'checkAccount', 'sevClient', 'createUser', 'updateUser']);

function parseLink(raw: unknown): Link | null {
  const row = asRow(raw);
  const id = row === null ? null : idOf(row['id']);
  if (row === null || id === null) return null;
  let documentKind: Link['documentKind'] = 'other';
  let documentId: string | null = null;
  for (const [field, value] of Object.entries(row)) {
    const reference = asRow(value);
    if (NOT_THE_OBJECT.has(field) || reference === null || typeof reference['objectName'] !== 'string') continue;
    documentKind = reference['objectName'] === 'Voucher' ? 'voucher' : reference['objectName'] === 'Invoice' ? 'invoice' : 'other';
    documentId = idOf(reference);
    break;
  }
  return { id, transactionId: idOf(row['checkAccountTransaction']), documentKind, documentId, amount: row['amountPaid'], bookingDate: row['bookingDate'], toStatus: scalarText(row['toStatus']) };
}

const technical = {
  paymentUnknown: { kind: 'technical_account', id: 'payment_unknown' },
  vatInput: { kind: 'technical_account', id: 'vat_input' },
  vatOutput: { kind: 'technical_account', id: 'vat_output' },
} as const satisfies Record<string, AccountRef>;

const TECHNICAL_ACCOUNTS: Readonly<Record<string, Omit<PlannedAccount, 'ref'>>> = {
  payment_unknown: { key: 'sevdesk:tech:payment_unknown', name: 'Payment account unknown (imported)', accountKind: 'asset', sourceNumber: null },
  vat_input: { key: 'sevdesk:tech:vat_input', name: 'Input tax (imported)', accountKind: 'asset', sourceNumber: null },
  vat_output: { key: 'sevdesk:tech:vat_output', name: 'Output tax (imported)', accountKind: 'liability', sourceNumber: null },
};

const safe = (text: string): string => text.toLowerCase().replace(/[^a-z0-9_.-]/g, '_').slice(0, 24);
const clip = (text: string | null, max: number): string | null => (text === null ? null : [...text].slice(0, max).join(''));

/** Problems of one document, kept apart until the document is known to be kept; with year and amount for the totals. */
class Local {
  readonly problems = new Problems();
  readonly excluded: ExcludedItem[] = [];

  add(reason: ReasonCode, kind: RecordKind, info?: { readonly date: string | null; readonly amount: number | null }): void {
    this.problems.add(reason, kind);
    if (info !== undefined) this.excluded.push({ reason, kind, year: info.date === null ? null : Number(info.date.slice(0, 4)), amount: info.amount === null ? null : Math.abs(info.amount) });
  }
}

export function buildPlan(data: ExportData, fileChecks: ReadonlyMap<string, FileCheck>, options: PlanOptions): ImportPlan {
  if (!/^\d{4}-01-01$/.test(options.cutover) || calendarDate(options.cutover) === null) {
    throw new PlanOptionsError('The cut-over date must be the first of January of a year (YYYY-01-01): the switch happens at a year boundary.');
  }
  const baseCurrency = options.baseCurrency ?? 'EUR';
  const cutover = options.cutover;
  const lastPlausibleYear = Number(options.today.slice(0, 4)) + 1;
  const problems = new Problems();
  const excluded: ExcludedItem[] = [];
  const exclude = (reason: ReasonCode, kind: RecordKind, date: string | null, amount: number | null): void => {
    problems.add(reason, kind);
    excluded.push({ reason, kind, year: date === null ? null : Number(date.slice(0, 4)), amount: amount === null ? null : Math.abs(amount) });
  };

  for (const resource of data.missing) problems.add('resource_missing', 'resource');
  for (const resource of data.unreadable) problems.add('resource_unreadable', 'resource');

  // --- the export, indexed -----------------------------------------------------------------------------------
  const vouchers = byId(data.rows.vouchers, 'voucher', problems);
  const invoices = byId(data.rows.invoices, 'invoice', problems);
  const voucherPositions = positionsByParent(data.rows.voucherPositions, 'voucher', vouchers, problems);
  const invoicePositions = positionsByParent(data.rows.invoicePositions, 'invoice', invoices, problems);

  const accountingTypes = new Map<string, { name: string | null; number: string | null }>();
  for (const raw of data.rows.accountingTypes) {
    const row = asRow(raw);
    const id = row === null ? null : idOf(row['id']);
    if (row !== null && id !== null) accountingTypes.set(id, { name: cleanText(row['name']), number: scalarText(row['skrAt']) });
  }
  const checkAccounts = new Map<string, { name: string | null }>();
  for (const raw of data.rows.checkAccounts) {
    const row = asRow(raw);
    const id = row === null ? null : idOf(row['id']);
    if (row !== null && id !== null) checkAccounts.set(id, { name: cleanText(row['name']) });
  }
  const transactions = new Map<string, { checkAccountId: string | null; valueDate: unknown }>();
  for (const raw of data.rows.checkAccountTransactions) {
    const row = asRow(raw);
    const id = row === null ? null : idOf(row['id']);
    if (row !== null && id !== null) transactions.set(id, { checkAccountId: idOf(row['checkAccount']), valueDate: row['valueDate'] ?? row['entryDate'] });
  }

  const linksByDocument = new Map<string, Link[]>();
  const linkKeys = new Set<string>();
  let linksRead = 0;
  for (const raw of data.rows.transactionLog) {
    const link = parseLink(raw);
    if (link === null) {
      problems.add('row_unreadable', 'payment');
      continue;
    }
    linksRead += 1;
    if (link.documentKind === 'other' || link.documentId === null) {
      problems.add('payment_link_unsupported_object', 'payment');
      continue;
    }
    const dedupe = `${link.transactionId}|${link.documentKind}|${link.documentId}|${scalarText(link.amount)}|${scalarText(link.bookingDate)}`;
    if (linkKeys.has(dedupe)) {
      problems.add('payment_link_duplicate_merged', 'payment');
      continue;
    }
    linkKeys.add(dedupe);
    // What the status after the link means is not known (the notes list it as a question): both are imported, the difference is shown.
    if (link.toStatus === '200') problems.add('payment_link_status_200', 'payment');
    else if (link.toStatus !== '400') problems.add('payment_link_status_other', 'payment');
    const key = `${link.documentKind}:${link.documentId}`;
    linksByDocument.set(key, [...(linksByDocument.get(key) ?? []), link]);
  }

  // --- accounts, created when something refers to them -------------------------------------------------------
  const accounts = new Map<string, PlannedAccount>();
  const use = (ref: AccountRef): AccountRef => {
    const key = refKey(ref);
    if (accounts.has(key)) return ref;
    let account: PlannedAccount;
    if (ref.kind === 'technical_account') {
      account = { ref, ...(TECHNICAL_ACCOUNTS[ref.id] as Omit<PlannedAccount, 'ref'>) };
    } else if (ref.kind === 'check_account') {
      const name = checkAccounts.get(ref.id)?.name ?? null;
      if (name === null) problems.add('account_name_missing', 'account');
      account = { ref, key: `sevdesk:chk:${safe(ref.id)}`, name: clip(name, 200) ?? `Check account ${ref.id}`, accountKind: 'asset', sourceNumber: null };
    } else if (ref.id.startsWith('invoice:')) {
      // revenue of issued invoices: one account per tax type and rate, named by us (the export has no account for it)
      const [, taxType = 'unspecified', rate = '0'] = ref.id.split(':') as [string, string?, string?];
      account = {
        ref,
        key: `sevdesk:inv:${safe(taxType)}:${rate}`,
        name: `Invoice revenue (${taxType}, ${Number(rate) / 100} %), imported`,
        accountKind: 'income',
        sourceNumber: null,
      };
    } else {
      const [typeId = '', direction = 'expense'] = ref.id.split(':');
      const type = accountingTypes.get(typeId);
      if (type === undefined) problems.add('account_unresolved', 'account');
      else if (type.name === null) problems.add('account_name_missing', 'account');
      account = {
        ref,
        key: `sevdesk:ba:${safe(typeId)}:${direction === 'income' ? 'i' : 'e'}`,
        name: clip(type?.name ?? null, 200) ?? `Booking account ${typeId}`,
        accountKind: direction === 'income' ? 'income' : 'expense',
        sourceNumber: clip(type?.number ?? null, 100),
      };
    }
    accounts.set(key, account);
    return ref;
  };

  // --- shared by vouchers and invoices -----------------------------------------------------------------------
  const plausible = (date: string): boolean => Number(date.slice(0, 4)) >= FIRST_PLAUSIBLE_YEAR && Number(date.slice(0, 4)) <= lastPlausibleYear;
  const dateProblem = (value: unknown): { date: string } | { reason: 'date_missing' | 'date_implausible' } => {
    const date = calendarDate(value);
    if (date === null) return { reason: 'date_missing' };
    return plausible(date) ? { date } : { reason: 'date_implausible' };
  };

  const entries: PlannedEntry[] = [];
  const receipts: PlannedReceipt[] = [];
  /** Documents whose payment links were looked at; links of any other document point at nothing that is imported. */
  const consumedLinks = new Set<string>();
  const seenFiles = new Set<string>();

  interface DocumentContext {
    readonly kind: 'voucher' | 'invoice';
    readonly id: string;
    readonly row: Row;
    /** The date of the document. */
    readonly date: string;
    readonly positions: readonly ParsedPosition[];
    /** `+1` for expenses (debit the category), `-1` for revenue. */
    readonly sign: 1 | -1;
    readonly description: string;
    readonly receiptSourceId: string | null;
    readonly accountOf: (position: ParsedPosition) => AccountRef;
  }

  /** The payments of a document as entries, in the order sevdesk's cash basis saw them. */
  function paymentsOf(doc: DocumentContext): { readonly entries: PlannedEntry[]; readonly local: Local } {
    const local = new Local();
    consumedLinks.add(`${doc.kind}:${doc.id}`);
    const result: PlannedEntry[] = [];
    let open: Amounts[] = doc.positions.map((position) => position.amounts);
    const total = sumAmounts(open).gross;
    if (total === 0) {
      local.add('document_total_zero', doc.kind);
      return { entries: result, local };
    }

    interface Payment {
      readonly sourceKind: PlannedEntry['sourceKind'];
      readonly sourceId: string;
      /** Minor units, signed as given; null when unreadable. */
      readonly amount: number | null;
      /** The amount of a payment link is signed from the bank's point of view; a payment without a link is signed like the document. */
      readonly bank: boolean;
      readonly date: unknown;
      readonly counter: AccountRef | null;
      /** The check account could not be resolved from the link. */
      readonly unresolved: boolean;
    }
    const payments: Payment[] = [];
    const links = linksByDocument.get(`${doc.kind}:${doc.id}`) ?? [];
    const status = scalarText(doc.row['status']);
    if (links.length > 0) {
      for (const link of links) {
        const transaction = link.transactionId === null ? undefined : transactions.get(link.transactionId);
        const checkAccountId = transaction?.checkAccountId ?? null;
        const resolved = checkAccountId !== null && checkAccounts.has(checkAccountId);
        payments.push({
          sourceKind: 'payment_link',
          sourceId: link.id,
          amount: parseMinorUnits(link.amount),
          bank: true,
          date: link.bookingDate ?? transaction?.valueDate,
          counter: resolved ? { kind: 'check_account', id: checkAccountId } : null,
          unresolved: !resolved,
        });
      }
      const linked = links.reduce((sum, link) => sum + Math.abs(parseMinorUnits(link.amount) ?? 0), 0);
      const paidAmount = parseMinorUnits(doc.row['paidAmount']);
      if (paidAmount !== null && Math.abs(paidAmount) > linked) local.add('paid_amount_not_linked', doc.kind);
    } else {
      const paidAmount = parseMinorUnits(doc.row['paidAmount']);
      const paid = status === PAID || status === PARTLY_PAID || (paidAmount !== null && paidAmount !== 0);
      if (!paid) {
        local.add('document_unpaid', doc.kind, { date: doc.date, amount: total });
        return { entries: result, local };
      }
      payments.push({
        sourceKind: 'unlinked_payment',
        sourceId: `${doc.kind}:${doc.id}`,
        amount: paidAmount !== null && paidAmount !== 0 ? paidAmount : total,
        bank: false,
        date: doc.row['payDate'],
        counter: null,
        unresolved: false,
      });
      local.add('payment_without_link', 'payment');
    }

    const dated = payments.map((payment) => ({ payment, checked: dateProblem(payment.date) }));
    dated.sort((a, b) => {
      const [x, y] = ['date' in a.checked ? a.checked.date : '', 'date' in b.checked ? b.checked.date : ''];
      return x < y ? -1 : x > y ? 1 : compareIds(a.payment.sourceId, b.payment.sourceId);
    });

    for (const { payment, checked } of dated) {
      let amount = payment.amount;
      const info = { date: 'date' in checked ? checked.date : null, amount };
      if (amount === null || amount === 0) {
        local.add('payment_amount_invalid', 'payment', info);
        continue;
      }
      if (payment.bank) {
        // Money leaving the bank pays an expense document, money entering pays a revenue document. The opposite is a refund.
        // What the bank sign is for a document with a negative total is not in the documented structure: not guessed.
        if (total < 0) {
          local.add('payment_negative_total', 'payment', info);
          continue;
        }
        if (Math.sign(amount) !== (doc.sign === 1 ? -1 : 1)) {
          local.add('payment_opposite_direction', 'payment', info);
          continue;
        }
        amount = Math.abs(amount);
      } else if (Math.sign(amount) !== Math.sign(total)) {
        local.add('payment_amount_invalid', 'payment', info);
        continue;
      }
      if ('reason' in checked) {
        local.add(checked.reason, 'payment', info);
        continue;
      }
      const date = checked.date;
      const parts = takePayment(open, amount);
      if (parts === null) {
        local.add(Math.abs(amount) > Math.abs(sumAmounts(open).gross) ? 'payment_exceeds_document' : 'payment_mixed_sign_partial', 'payment', info);
        continue;
      }
      open = subtractAmounts(open, parts);
      if (date >= cutover) {
        local.add('payment_after_cutover', 'payment', info);
        continue;
      }
      if (payment.unresolved) local.add('payment_transaction_unresolved', 'payment');
      const counter = use(payment.counter ?? technical.paymentUnknown);

      const lines: PlannedEntryLine[] = [];
      let taxTotal = 0;
      let grossTotal = 0;
      doc.positions.forEach((position, index) => {
        const part = parts[index] as Amounts;
        taxTotal += part.tax;
        grossTotal += part.gross;
        if (part.net === 0) return;
        lines.push({
          accountRef: use(doc.accountOf(position)),
          amount: doc.sign * part.net,
          tax: { rateBp: position.rateBp, baseAmount: part.net, amount: part.tax },
        });
      });
      if (taxTotal !== 0) lines.push({ accountRef: use(doc.sign === 1 ? technical.vatInput : technical.vatOutput), amount: doc.sign * taxTotal });
      lines.push({ accountRef: counter, amount: -doc.sign * grossTotal });
      if (lines.length < 2) continue;
      result.push({
        direction: doc.sign === 1 ? 'expense' : 'revenue',
        sourceKind: payment.sourceKind,
        sourceId: payment.sourceId,
        documentKind: doc.kind,
        entryDate: date,
        description: clip(doc.description, 500) ?? 'Imported payment',
        lines,
        receiptSourceId: doc.receiptSourceId,
      });
    }
    return { entries: result, local };
  }

  /** Checks shared by both kinds. Returns what is needed to go on, or the reason to skip. */
  function prepare(
    kind: 'voucher' | 'invoice',
    row: Row,
    positionRows: readonly Row[] | undefined,
    bucketOf: (row: Row, rateBp: number) => string | null,
  ): { readonly skip: ReasonCode } | { readonly date: string; readonly positions: readonly ParsedPosition[]; readonly currency: string } {
    const status = scalarText(row['status']);
    if (status === (kind === 'voucher' ? DRAFT_VOUCHER : DRAFT_INVOICE)) return { skip: 'document_draft' };
    const checked = dateProblem(row[kind === 'voucher' ? 'voucherDate' : 'invoiceDate']);
    if ('reason' in checked) return { skip: checked.reason };
    let currency = cleanText(row['currency']);
    if (currency === null) {
      if (options.assumeBaseCurrencyWhenMissing !== true) return { skip: 'currency_missing' };
      problems.add('currency_assumed_base_currency', kind);
      currency = baseCurrency;
    }
    if (currency !== baseCurrency) return { skip: 'currency_foreign' };
    if (positionRows === undefined || positionRows.length === 0) return { skip: 'document_without_positions' };
    const parsed = parsePositions(positionRows, kind, bucketOf, problems);
    if ('skip' in parsed) return { skip: parsed.skip };
    const totals = sumAmounts(parsed.positions.map((position) => position.amounts));
    const header = [parseMinorUnits(row['sumNet']), parseMinorUnits(row['sumTax']), parseMinorUnits(row['sumGross'])];
    if (header.every((value) => value !== null) && (header[0] !== totals.net || header[1] !== totals.tax || header[2] !== totals.gross)) return { skip: 'sums_mismatch' };
    return { date: checked.date, positions: parsed.positions, currency };
  }

  // --- vouchers ----------------------------------------------------------------------------------------------
  const voucherIds = [...vouchers.keys()].sort(compareIds);
  let vouchersConsidered = 0;
  for (const id of voucherIds) {
    const row = vouchers.get(id) as Row;
    vouchersConsidered += 1;
    const direction = scalarText(row['creditDebit']);
    const typeIdOf = (position: Row): string | null => idOf(position['accountingType']);
    const dirName: Direction = direction === 'D' ? 'income' : 'expense';
    const prepared = prepare('voucher', row, voucherPositions.get(id), (position) => {
      const typeId = typeIdOf(position);
      return typeId === null ? null : `${typeId}:${dirName}`;
    });
    if ('skip' in prepared) {
      exclude(prepared.skip, 'voucher', calendarDate(row['voucherDate']), null);
      continue;
    }
    if (direction !== 'C' && direction !== 'D') {
      exclude('document_direction_unknown', 'voucher', prepared.date, null);
      continue;
    }
    const supplierName = cleanText(row['supplierName']);
    const documentNumber = cleanText(row['description']);
    const vatId = cleanText(row['vatNumber']);
    const description = ['Imported payment:', supplierName, documentNumber].filter((part) => part !== null).join(' ');
    const doc: DocumentContext = {
      kind: 'voucher',
      id,
      row,
      date: prepared.date,
      positions: prepared.positions,
      sign: direction === 'C' ? 1 : -1,
      description,
      receiptSourceId: id,
      accountOf: (position) => ({ kind: 'booking_account', id: position.bucket as string }),
    };
    const payments = paymentsOf(doc);
    const issueDate = prepared.date;
    if (issueDate >= cutover && payments.entries.length === 0) {
      exclude('document_after_cutover', 'voucher', prepared.date, sumAmounts(prepared.positions.map((position) => position.amounts)).gross);
      continue;
    }
    problems.merge(payments.local.problems.list());
    excluded.push(...payments.local.excluded);
    if (scalarText(row['voucherType']) === 'RV') problems.add('voucher_recurring', 'voucher');
    problems.add('position_asset', 'position', prepared.positions.filter((position) => position.asset).length);

    // the receipt: the voucher as booked, with every position
    const totals = sumAmounts(prepared.positions.map((position) => position.amounts));
    const lines: PlannedReceiptLine[] = prepared.positions.map((position, index) => ({
      description: clip(position.comment, 300) ?? `Position ${index + 1}`,
      accountRef: use(doc.accountOf(position)),
      net: position.amounts.net,
      tax: position.amounts.tax,
      rateBp: position.rateBp,
    }));
    const iban = clip(cleanText(row['iban'])?.replace(/\s+/g, '') ?? null, 34);
    let truncated = false;
    const fit = (text: string | null, max: number): string | null => {
      if (text !== null && [...text].length > max) truncated = true;
      return clip(text, max);
    };
    const receiptBase = {
      sourceId: id,
      kind: direction === 'C' ? ('invoice' as const) : ('other' as const),
      supplierName: fit(supplierName, 300),
      supplierVatId: fit(vatId, 50),
      documentNumber: fit(documentNumber, 100),
      issueDate,
      dueDate: calendarDate(row['paymentDeadline']),
      currency: prepared.currency,
      netTotal: totals.net,
      taxTotal: totals.tax,
      grossTotal: totals.gross,
      iban,
      lines,
    };
    if (truncated) problems.add('field_truncated', 'voucher');

    // the file
    let fileName: string | null = null;
    const exported = data.voucherFiles.get(id);
    const hasReference = idOf(row['document']) !== null;
    if (exported === undefined) {
      problems.add(hasReference ? 'file_not_in_export' : 'file_no_document_reference', 'file');
    } else {
      const check = fileChecks.get(id);
      if (check === undefined || !check.ok) {
        problems.add(check === undefined ? 'file_unreadable' : check.reason, 'file');
      } else if (seenFiles.has(check.sha256)) {
        problems.add('file_content_shared', 'file');
      } else {
        seenFiles.add(check.sha256);
        fileName = exported;
      }
    }

    const latest = [issueDate, ...payments.entries.map((entry) => entry.entryDate)].reduce((a, b) => (a > b ? a : b));
    receipts.push({ ...receiptBase, fileName, relatesTo: latest });
    entries.push(...payments.entries);
  }

  // --- invoices ----------------------------------------------------------------------------------------------
  const invoiceIds = [...invoices.keys()].sort(compareIds);
  let invoicesConsidered = 0;
  for (const id of invoiceIds) {
    const row = invoices.get(id) as Row;
    invoicesConsidered += 1;
    const taxType = safe(scalarText(row['taxType']) ?? 'unspecified');
    const prepared = prepare('invoice', row, invoicePositions.get(id), (_position, rateBp) => `invoice:${taxType}:${rateBp}`);
    if ('skip' in prepared) {
      exclude(prepared.skip, 'invoice', calendarDate(row['invoiceDate']), null);
      continue;
    }
    const number = cleanText(row['invoiceNumber']);
    const doc: DocumentContext = {
      kind: 'invoice',
      id,
      row,
      date: prepared.date,
      positions: prepared.positions,
      sign: -1,
      description: number === null ? 'Imported payment: invoice' : `Imported payment: invoice ${number}`,
      receiptSourceId: null,
      accountOf: (position) => ({ kind: 'booking_account', id: position.bucket as string }),
    };
    const payments = paymentsOf(doc);
    if (prepared.date >= cutover && payments.entries.length === 0) {
      exclude('document_after_cutover', 'invoice', prepared.date, sumAmounts(prepared.positions.map((position) => position.amounts)).gross);
      continue;
    }
    problems.merge(payments.local.problems.list());
    excluded.push(...payments.local.excluded);
    problems.add('invoice_document_not_stored', 'invoice');
    entries.push(...payments.entries);
  }

  for (const [key, links] of linksByDocument) {
    if (consumedLinks.has(key)) continue;
    for (const link of links) exclude('payment_link_document_missing', 'payment', calendarDate(link.bookingDate), parseMinorUnits(link.amount));
  }

  // --- what the plan comes to --------------------------------------------------------------------------------
  const years = new Map<number, { receipts: number; receiptsWithFile: number; entries: number }>();
  const yearOf = (date: string): { receipts: number; receiptsWithFile: number; entries: number } => {
    const year = Number(date.slice(0, 4));
    const found = years.get(year) ?? { receipts: 0, receiptsWithFile: 0, entries: 0 };
    years.set(year, found);
    return found;
  };
  for (const receipt of receipts) {
    const year = yearOf(receipt.issueDate);
    year.receipts += 1;
    if (receipt.fileName !== null) year.receiptsWithFile += 1;
  }
  for (const entry of entries) yearOf(entry.entryDate).entries += 1;

  const cutoverYear = Number(cutover.slice(0, 4));
  const first = years.size === 0 ? null : Math.min(...years.keys());
  const closeYears = first === null ? [] : Array.from({ length: Math.max(0, cutoverYear - first) }, (_, index) => first + index);

  const blockingResources = ESSENTIAL_RESOURCES.filter((name) => data.missing.includes(name) || data.unreadable.includes(name));
  return {
    sourceSystem: SOURCE_SYSTEM,
    cutover,
    accounts: [...accounts.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    receipts,
    entries,
    closeYears,
    years: [...years.entries()].sort(([a], [b]) => a - b).map(([year, counts]) => ({ year, ...counts })),
    problems: problems.list(),
    excluded,
    assumedBaseCurrency: options.assumeBaseCurrencyWhenMissing === true,
    missingResources: [...data.missing, ...data.unreadable],
    blockingResources,
    stats: {
      rows: Object.fromEntries(Object.entries(data.rows).map(([name, rows]) => [name, rows.length])),
      vouchersConsidered,
      invoicesConsidered,
      paymentLinksRead: linksRead,
    },
  };
}
