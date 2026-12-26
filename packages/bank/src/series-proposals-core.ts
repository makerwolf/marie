/**
 * The bank proposes for the receipts of a series (ADR-0044, slice 2). A series made in MARIE has a receipt for every due period, made by the job
 * of the server and waiting (`needs_review`, no booking). An open outgoing transaction whose counterparty IBAN is the payment hint of such a
 * receipt, in the same currency, is proposed for it; confirming books the receipt as paid by the transaction through the very path
 * `bank_transaction.match` uses for a receipt (`bookReceiptOnTransaction`), and links the transaction. Nothing here books by itself.
 *
 * The assignment is deterministic, so a list, the single proposal on a transaction and the confirmation agree: transactions in date order
 * (oldest first); for each, among the receipts with the same IBAN and currency that no earlier transaction took, first those whose gross equals
 * what is left of the transaction (oldest period first), else the oldest period, proposed with the difference.
 *
 *   exact                the amount is equal and the receipt can be booked (a series of one document for all periods needs no file of its own)
 *   differs              the amount differs: shown with the difference, never confirmed through the proposal (the person opens the receipt)
 *   waits_for_document   the series wants a document per period and the receipt has none yet: shown, not confirmed
 */
import type { HandlerContext } from '@marie/core';
import { RECEIPT_STORE, type ReceiptDetail, type ReceiptSeriesRecord } from '@marie/receipts';
import { z } from 'zod';
import type { BankTransactionRecord } from './repository.js';
import { deriveState } from './state.js';
import { linksOf, repo, startDatesOf } from './transactions.js';
import { transferBasisOf, transferProposalOf } from './transfer-proposals.js';

const id = z.uuid();
const isoDate = z.iso.date();
const minor = z.int();

export const SERIES_PROPOSAL_STATES = ['exact', 'differs', 'waits_for_document'] as const;
export type SeriesProposalState = (typeof SERIES_PROPOSAL_STATES)[number];

/** The proposal of a receipt of a series for a transaction, as the single proposal of `bank_transaction.suggest` carries it. */
export const seriesProposalOutput = z.object({
  receiptId: id,
  seriesId: id,
  seriesName: z.string(),
  seriesKind: z.enum(['per_period', 'standing']),
  /** The period (a date) the receipt was made for. */
  period: isoDate,
  state: z.enum(SERIES_PROPOSAL_STATES),
  /** What paying the receipt moves, positive: its gross total plus a payment-difference line, if it has one. */
  receiptGross: minor,
  currency: z.string(),
  /** What the transaction pays minus the gross amount of the receipt (positive: paid more); null when the amounts are equal. */
  difference: minor.nullable(),
  iban: z.string(),
});
export type SeriesProposal = z.output<typeof seriesProposalOutput>;

export const listedSeriesProposalOutput = seriesProposalOutput.extend({
  transactionId: id,
  bankAccountId: id,
  bookingDate: isoDate,
  counterpartyName: z.string().nullable(),
  /** What is left of the transaction, signed (money out is negative). */
  openAmount: minor,
});

export const normalisedIban = (iban: string | null | undefined): string | null => (iban === undefined || iban === null || iban.trim() === '' ? null : iban.replace(/\s+/gu, '').toUpperCase());

interface Candidate {
  readonly receiptId: string;
  readonly seriesId: string;
  readonly seriesName: string;
  readonly seriesKind: 'per_period' | 'standing';
  readonly period: string;
  readonly gross: number;
  readonly currency: string;
  readonly iban: string;
  readonly hasFile: boolean;
}

/** The unbooked receipts of the series made for a period, with an IBAN hint and an amount. */
async function candidatesOf(context: HandlerContext): Promise<Candidate[]> {
  const receipts = context.tx.get(RECEIPT_STORE);
  const found: Candidate[] = [];
  let afterId: string | undefined;
  for (let page = 0; page < 50; page += 1) {
    const batch: readonly ReceiptSeriesRecord[] = await receipts.listSeries({ limit: 200, afterId });
    for (const series of batch) {
      if (series.kind === null || series.receiptCount === 0) continue;
      const detail = await receipts.getSeries(series.id);
      for (const member of detail?.receipts ?? []) {
        if (member.seriesPeriod === null || (member.status !== 'needs_review' && member.status !== 'ready')) continue;
        const receipt: ReceiptDetail | undefined = await receipts.get(member.id);
        if (receipt === undefined || receipt.journalEntryId !== null || receipt.kind === 'credit_note') continue;
        const iban = normalisedIban(receipt.paymentHints.iban);
        if (iban === null || receipt.paidTotal === null || receipt.paidTotal <= 0 || receipt.currency === null) continue;
        found.push({ receiptId: receipt.id, seriesId: series.id, seriesName: series.name, seriesKind: series.kind, period: member.seriesPeriod, gross: receipt.paidTotal, currency: receipt.currency, iban, hasFile: receipt.files.length > 0 });
      }
    }
    if (batch.length < 200) break;
    afterId = batch.at(-1)?.id;
  }
  return found;
}

/** The oldest period first; the id only makes a tie deterministic. */
const byPeriod = (a: Candidate, b: Candidate): number => a.period.localeCompare(b.period) || a.receiptId.localeCompare(b.receiptId);

interface Assigned {
  readonly transaction: BankTransactionRecord;
  readonly openAmount: number;
  readonly proposal: SeriesProposal;
}

/**
 * The proposals for the given open transactions, in date order. `transactions` must hold every open outgoing transaction that could compete for
 * a receipt of the IBANs involved, or the assignment would differ from the list's.
 */
function assign(candidates: readonly Candidate[], transactions: readonly { transaction: BankTransactionRecord; openAmount: number }[]): Assigned[] {
  const taken = new Set<string>();
  const result: Assigned[] = [];
  const ordered = [...transactions].sort((a, b) => a.transaction.bookingDate.localeCompare(b.transaction.bookingDate) || a.transaction.id.localeCompare(b.transaction.id));
  for (const { transaction, openAmount } of ordered) {
    const iban = normalisedIban(transaction.counterpartyIban);
    if (iban === null || openAmount >= 0) continue;
    const wanted = Math.abs(openAmount);
    const pool = candidates.filter((candidate) => candidate.iban === iban && candidate.currency === transaction.currency && !taken.has(candidate.receiptId)).sort(byPeriod);
    const chosen = pool.find((candidate) => candidate.gross === wanted) ?? pool[0];
    if (chosen === undefined) continue;
    taken.add(chosen.receiptId);
    const equal = chosen.gross === wanted;
    const state: SeriesProposalState = !equal ? 'differs' : chosen.seriesKind === 'per_period' && !chosen.hasFile ? 'waits_for_document' : 'exact';
    result.push({
      transaction,
      openAmount,
      proposal: {
        receiptId: chosen.receiptId,
        seriesId: chosen.seriesId,
        seriesName: chosen.seriesName,
        seriesKind: chosen.seriesKind,
        period: chosen.period,
        state,
        receiptGross: chosen.gross,
        currency: chosen.currency,
        difference: equal ? null : wanted - chosen.gross,
        iban,
      },
    });
  }
  return result;
}

/**
 * Every proposal for the open transactions that carry one of the IBANs of the unbooked receipts of the series, oldest transaction first.
 * `include` adds a transaction the text search would not find (an IBAN stored with spaces). `bankAccountId` limits what is returned, not what competes.
 */
export async function proposalsOf(context: HandlerContext, options: { bankAccountId?: string | undefined; include?: BankTransactionRecord | undefined } = {}): Promise<Assigned[]> {
  const candidates = await candidatesOf(context);
  if (candidates.length === 0) return [];
  const { startDates } = await startDatesOf(context);
  const found = new Map<string, BankTransactionRecord>();
  for (const iban of new Set(candidates.map((candidate) => candidate.iban))) {
    // Without the bank account filter: a receipt can be paid from any account, and the older transaction on another account competes for it.
    const batch = await repo(context).listTransactions({ state: 'open', startDates, text: iban, limit: 200, order: 'oldest' });
    for (const transaction of batch) found.set(transaction.id, transaction);
  }
  if (options.include !== undefined) found.set(options.include.id, options.include);
  const open: { transaction: BankTransactionRecord; openAmount: number }[] = [];
  const basis = await transferBasisOf(context);
  for (const transaction of found.values()) {
    const derived = deriveState(transaction, startDates, await linksOf(context, transaction.id));
    // a transfer between own accounts competes for no receipt (ADR-0076)
    if (derived.state === 'open' && derived.openAmount < 0 && (await transferProposalOf(context, transaction, basis)) === null) open.push({ transaction, openAmount: derived.openAmount });
  }
  const all = assign(candidates, open);
  return options.bankAccountId === undefined ? all : all.filter((item) => item.transaction.bankAccountId === options.bankAccountId);
}

/** The proposal of one transaction (the same as the list gives it), or null: ignored, covered, before the start date, no IBAN or no receipt. */
export async function seriesProposalFor(context: HandlerContext, transaction: BankTransactionRecord): Promise<SeriesProposal | null> {
  if (normalisedIban(transaction.counterpartyIban) === null || transaction.amount >= 0) return null;
  const all = await proposalsOf(context, { include: transaction });
  return all.find((item) => item.transaction.id === transaction.id)?.proposal ?? null;
}

