/**
 * The state logic of the settlement editor (ADR-0025): one bank transaction explained by several parts that are booked as one entry.
 * Pure: no React, no requests. The figures (what a part moves on the bank account, what is left of the transaction, what stops it) come
 * from `bank_transaction.settle_preview`; the browser only reads typed amounts (`parseMoneyText`) and puts the parts into the input of
 * the command.
 */
import type { CommandInput, CommandOutput } from '../../api/client';
import { minorToInput, parseMoneyText } from '../../lib/moneyInput';

export type SettleInput = CommandInput<'bank_transaction.settle'>;
export type SettleRequestPart = SettleInput['parts'][number];
export type SettlePreview = CommandOutput<'bank_transaction.settle_preview'>;
export type PreviewPart = SettlePreview['parts'][number];
export type Derived = CommandOutput<'receipt.derive_amounts'>;

/** The most parts one settlement takes (the server's limit). */
export const MAX_PARTS = 100;

export interface InvoicePart {
  readonly key: string;
  readonly kind: 'invoice';
  readonly invoiceId: string;
  readonly number: string | null;
  readonly name: string;
  readonly openAmount: number;
  readonly currency: string;
  /** What is paid on this invoice, as typed. */
  readonly amountText: string;
}

export interface ReceiptPart {
  readonly key: string;
  readonly kind: 'receipt';
  readonly receiptId: string;
  readonly number: string | null;
  readonly name: string;
  readonly gross: number | null;
  readonly currency: string;
  readonly direction: 'expense' | 'income';
  /** A receipt in another currency than the bank account: what the bank account pays or receives for the whole document, as typed (required). */
  readonly foreign: boolean;
  readonly amountText: string;
}

/**
 * A movement without a document, booked to a category (a fee). `direction` is the way the money moves on the bank account. `refund`: the money
 * comes back, so money in takes back an expense and money out takes back income.
 */
export interface MovementPart {
  readonly key: string;
  readonly kind: 'movement';
  readonly direction: 'out' | 'in';
  readonly refund: boolean;
  readonly accountId: string | null;
  readonly taxCodeKey: string | null;
  /** The gross amount as typed, without sign. */
  readonly amountText: string;
  readonly description: string;
}

export type DraftPart = InvoicePart | ReceiptPart | MovementPart;

let counter = 0;
const newKey = (): string => `part-${(counter += 1)}`;

export interface InvoiceRow {
  readonly id: string;
  readonly number: string | null;
  readonly contactName: string;
  readonly openAmount: number;
  readonly currency: string;
}

export interface ReceiptRow {
  readonly id: string;
  readonly documentNumber: string | null;
  readonly supplierName: string | null;
  readonly grossTotal: number | null;
  readonly currency: string | null;
  readonly direction: 'expense' | 'income';
}

export function invoicePart(row: InvoiceRow, locale: string): InvoicePart {
  return { key: newKey(), kind: 'invoice', invoiceId: row.id, number: row.number, name: row.contactName, openAmount: row.openAmount, currency: row.currency, amountText: minorToInput(row.openAmount, locale) };
}

export function receiptPart(row: ReceiptRow, baseCurrency: string): ReceiptPart {
  return { key: newKey(), kind: 'receipt', receiptId: row.id, number: row.documentNumber, name: row.supplierName ?? '', gross: row.grossTotal, currency: row.currency ?? baseCurrency, direction: row.direction, foreign: (row.currency ?? baseCurrency) !== baseCurrency, amountText: '' };
}

/** A fee goes against the direction of the transaction: money out of a payout, money in beside a payment made. */
export function movementPart(transactionAmount: number): MovementPart {
  return { key: newKey(), kind: 'movement', direction: transactionAmount > 0 ? 'out' : 'in', refund: false, accountId: null, taxCodeKey: null, amountText: '', description: '' };
}

export type SettleProposal = CommandOutput<'bank_transaction.suggest_settlement'>['proposals'][number];

/** The parts a proposal starts the editor with: every document with what is open on it (the person changes nothing before booking). */
export function proposalParts(proposal: SettleProposal, currency: string, locale: string): DraftPart[] {
  return proposal.documents.map((document) =>
    document.kind === 'invoice'
      ? invoicePart({ id: document.id, number: document.number, contactName: document.name ?? '', openAmount: document.openAmount, currency }, locale)
      : receiptPart({ id: document.id, documentNumber: document.number, supplierName: document.name, grossTotal: document.openAmount, currency, direction: document.receiptDirection ?? 'expense' }, currency),
  );
}

/** The parts of a collective payment settled as it stands: one per document, no amounts (each takes what is open on it). */
export function settleRequestParts(proposal: Pick<SettleProposal, 'documents'>): Array<{ invoiceId: string } | { receiptId: string }> {
  return proposal.documents.map((document) => (document.kind === 'invoice' ? { invoiceId: document.id } : { receiptId: document.id }));
}

const idOf = (part: DraftPart): string | undefined => (part.kind === 'invoice' ? part.invoiceId : part.kind === 'receipt' ? part.receiptId : undefined);

/** The ids of the documents that are parts already: the search leaves them out. */
export function documentIdsOf(parts: readonly DraftPart[]): Set<string> {
  return new Set(parts.map(idOf).filter((id): id is string => id !== undefined));
}

/** Adds parts, each document once. */
export function addParts(parts: readonly DraftPart[], added: readonly DraftPart[]): DraftPart[] {
  const taken = documentIdsOf(parts);
  const result = [...parts];
  for (const part of added) {
    const id = idOf(part);
    if (id !== undefined) {
      if (taken.has(id)) continue;
      taken.add(id);
    }
    if (result.length < MAX_PARTS) result.push(part);
  }
  return result;
}

export const removePart = (parts: readonly DraftPart[], key: string): DraftPart[] => parts.filter((part) => part.key !== key);

export function changePart<T extends DraftPart>(parts: readonly DraftPart[], key: string, change: Partial<Omit<T, 'key' | 'kind'>>): DraftPart[] {
  return parts.map((part) => (part.key === key ? ({ ...part, ...change } as DraftPart) : part));
}

/** Where the keyboard goes after a part was removed: the part that took its place, else the one before it, else nothing. */
export function focusAfterRemove(parts: readonly DraftPart[], key: string): string | undefined {
  const index = parts.findIndex((part) => part.key === key);
  if (index < 0) return undefined;
  return (parts[index + 1] ?? parts[index - 1])?.key;
}

// --- reading what is typed ------------------------------------------------------------------------------------------------

export type AmountProblem = 'empty' | 'invalid' | 'ambiguous' | 'positive';

export function readAmountText(text: string): { readonly minor: number } | { readonly problem: AmountProblem } {
  const parsed = parseMoneyText(text);
  if (!parsed.ok) return { problem: parsed.code === 'empty' ? 'empty' : parsed.code === 'ambiguous' ? 'ambiguous' : 'invalid' };
  if (parsed.minor <= 0) return { problem: 'positive' };
  return { minor: parsed.minor };
}

/** What the browser can say about a part before the server is asked. */
export type LocalProblem = AmountProblem | 'category' | 'tax_code' | 'calculating' | 'cannot_calculate';

/** The lines to ask `receipt.derive_amounts` about: one per movement, in order (the server calculates net and tax of a gross amount). */
export function deriveInputOf(parts: readonly DraftPart[], on: string, currency: string, rateOf: (taxCodeKey: string) => string | undefined = () => undefined): { readonly input: CommandInput<'receipt.derive_amounts'>; readonly keys: readonly string[] } {
  const movements = parts.filter((part): part is MovementPart => part.kind === 'movement');
  return {
    keys: movements.map((part) => part.key),
    input: { on, currency, lines: movements.map((part) => {
        // The rate of the chosen code, typed as the receipt form does: the server then calculates net and tax of the gross amount.
        const rate = part.taxCodeKey === null ? undefined : rateOf(part.taxCodeKey);
        return { amount: part.amountText, mode: 'gross' as const, rate: rate ?? '', rateTyped: rate !== undefined, tax: '', taxTyped: false, taxCodeKey: part.taxCodeKey };
      }),
    },
  };
}

type DerivedLine = Derived['lines'][number];

/** The server's calculation of each movement, by the key of the part. Undefined while none is known. */
export function derivedByKey(keys: readonly string[], derived: Derived | undefined): ReadonlyMap<string, DerivedLine> {
  const result = new Map<string, DerivedLine>();
  if (derived === undefined) return result;
  keys.forEach((key, index) => {
    const line = derived.lines[index];
    if (line !== undefined) result.set(key, line);
  });
  return result;
}

export function localProblem(part: DraftPart, derived: ReadonlyMap<string, DerivedLine>, derivedCurrent: boolean): LocalProblem | undefined {
  if (part.kind === 'receipt') {
    if (!part.foreign) return undefined;
    const read = readAmountText(part.amountText);
    return 'problem' in read ? read.problem : undefined;
  }
  if (part.kind === 'invoice') {
    const read = readAmountText(part.amountText);
    return 'problem' in read ? read.problem : undefined;
  }
  if (part.accountId === null) return 'category';
  if (part.taxCodeKey === null) return 'tax_code';
  if (part.amountText.trim() === '') return 'empty';
  const line = derived.get(part.key);
  if (line === undefined || !derivedCurrent) return 'calculating';
  if (!line.complete || line.net === null || line.tax === null || line.gross === null || line.gross <= 0) return line.errors.amount === undefined ? 'cannot_calculate' : 'invalid';
  return undefined;
}

export interface Request {
  /** What goes to the server: the parts that are complete, in order. */
  readonly parts: SettleRequestPart[];
  /** The keys of those parts, the same order (the preview answers by index). */
  readonly keys: readonly string[];
  /** The parts that cannot be sent yet, with what is missing. */
  readonly incomplete: ReadonlyMap<string, LocalProblem>;
}

/** The input of the preview and the command from the parts as they are now. */
export function requestOf(parts: readonly DraftPart[], derived: ReadonlyMap<string, DerivedLine>, derivedCurrent: boolean): Request {
  const sent: SettleRequestPart[] = [];
  const keys: string[] = [];
  const incomplete = new Map<string, LocalProblem>();
  for (const part of parts) {
    const problem = localProblem(part, derived, derivedCurrent);
    if (problem !== undefined) {
      incomplete.set(part.key, problem);
      continue;
    }
    keys.push(part.key);
    if (part.kind === 'invoice') {
      const read = readAmountText(part.amountText);
      sent.push({ invoiceId: part.invoiceId, amount: 'minor' in read ? read.minor : 0 });
    } else if (part.kind === 'receipt') {
      if (part.foreign) {
        const read = readAmountText(part.amountText);
        sent.push({ receiptId: part.receiptId, amount: 'minor' in read ? read.minor : 0 });
      } else sent.push({ receiptId: part.receiptId });
    } else {
      const line = derived.get(part.key) as DerivedLine;
      const gross = line.gross as number;
      const sign = part.refund ? -1 : 1;
      const text = part.description.trim();
      sent.push({
        booking: { kind: 'category', lines: [{ accountId: part.accountId as string, taxCodeKey: part.taxCodeKey as string, net: sign * (line.net as number), tax: line.tax === 0 ? 0 : sign * (line.tax as number) }], ...(text === '' ? {} : { description: text }) },
        amount: part.direction === 'out' ? -gross : gross,
      });
    }
  }
  return { parts: sent, keys, incomplete };
}

/** The same parts and date give the same key: the preview is asked again only when it changes. */
export const requestKey = (request: Request, paymentDate: string | undefined): string => JSON.stringify({ parts: request.parts, paymentDate: paymentDate ?? null });

// --- reading the preview --------------------------------------------------------------------------------------------------------

/** What the preview says about a part, by the key of the part. */
export function previewByKey(keys: readonly string[], preview: SettlePreview | undefined): ReadonlyMap<string, PreviewPart> {
  const result = new Map<string, PreviewPart>();
  if (preview === undefined) return result;
  keys.forEach((key, index) => {
    const part = preview.parts[index];
    if (part !== undefined) result.set(key, part);
  });
  return result;
}

export type SummaryStatus =
  /** Fewer than two parts, or nothing to say yet. */
  | 'start'
  /** A part is not finished or has a problem, or the whole has one. */
  | 'blocked'
  /** Explains the transaction to the cent. */
  | 'balanced'
  /** Can be booked; a rest of the transaction stays open. */
  | 'rest'
  /** More than the transaction holds. */
  | 'over';

export interface Summary {
  readonly status: SummaryStatus;
  /** What is still missing of the transaction (positive) or too much (negative), as an amount of the transaction's own direction. Null without a preview. */
  readonly rest: number | null;
}

/**
 * The state of the whole. `rest` follows the direction of the transaction: with `left = open - explained` a credit has a positive
 * rest when something is missing, a debit a negative `left`; the sign is turned so that a rest is always positive here.
 */
export function summaryOf(preview: SettlePreview | undefined, request: Request, partCount: number): Summary {
  if (preview === undefined) return { status: partCount < 2 ? 'start' : 'blocked', rest: null };
  const rest = preview.transactionOpen >= 0 ? preview.left : -preview.left;
  if (request.incomplete.size > 0) return { status: 'blocked', rest };
  if (preview.canSettle) return { status: rest === 0 ? 'balanced' : 'rest', rest };
  if (partCount < 2 && preview.parts.every((part) => part.problem === null)) return { status: 'start', rest };
  if (rest < 0 && preview.parts.every((part) => part.problem === null)) return { status: 'over', rest };
  return { status: 'blocked', rest };
}

/** The codes of whole-problems that the editor words itself; any other code is shown with the server's text. */
export const KNOWN_PROBLEMS = ['too_few_parts', 'duplicate_document', 'settlement_dates_differ', 'wrong_direction', 'amount_exceeds_remaining', 'period_filed', 'bank_account_inactive'] as const;
export const KNOWN_PART_PROBLEMS = ['unknown_invoice', 'amount_mismatch', 'wrong_status', 'not_ready', 'wrong_direction'] as const;
