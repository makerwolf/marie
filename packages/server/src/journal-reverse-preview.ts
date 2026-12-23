/**
 * `journal.reverse_preview`: what `journal.reverse` would do with a posted entry, and what stops it, as one read command. It lives in the
 * composition root because the answer comes from several areas that do not know each other (ledger, filings, assets, receipts, invoices,
 * bank). Read-only. It does not decide anything: the database triggers (and `reverseEntry`) stay the ones that refuse. The blockers repeat
 * their rules so that a person sees the refusal before pressing the button; the tests run the real `journal.reverse` for each blocker.
 *
 * Rules mirrored: `journal_entry_filing_lock` (0026), `journal_entry_asset_posted` (0044, in its order), `document_payment_guard` (0071),
 * the closed fiscal year, one reversal per entry, no reversal of a reversal.
 */
import { BANK_STATEMENT_STORE } from '@marie/bank';
import { defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { DOCUMENT_STORE, receivedBelow, receivedByRate, type DocumentDetail } from '@marie/invoicing';
import { ASSET_STORE, FILING_STORE, LEDGER_STORE, LedgerError, entryOutput, type FixedAsset, type Filing, type JournalEntry } from '@marie/ledger';
import { RECEIPT_STORE } from '@marie/receipts';
import { z } from 'zod';

const id = z.uuid();
const isoDate = z.iso.date();
const minor = z.int();

const BLOCKER_CODES = [
  'not_posted',
  'reversal_not_reversible',
  'already_reversed',
  'period_closed',
  'period_filed',
  'asset_has_depreciation',
  'asset_disposed',
  'overrefund',
  'settled_by_final_invoice',
  'refund_of_cancelled_invoice',
  'advance_credit_held',
  'owed_tax_in_use',
] as const;

const blockerOutput = z.object({
  code: z.enum(BLOCKER_CODES),
  /** `reversal_not_reversible`: the entry this one reverses. */
  reversesEntryId: id.nullable(),
  /** `already_reversed`: the entry that reverses this one. */
  reversedByEntryId: id.nullable(),
  /** `period_closed`: the closed fiscal year, and whether it was imported as booked. */
  year: z.int().nullable(),
  imported: z.boolean().nullable(),
  /** `period_filed`: the submitted filing whose period holds a tax line of the reversal (tax point, else the entry date). */
  filingId: id.nullable(),
  periodKind: z.enum(['month', 'quarter']).nullable(),
  periodFrom: isoDate.nullable(),
  periodTo: isoDate.nullable(),
  origin: z.enum(['marie', 'external']).nullable(),
  submittedOn: isoDate.nullable(),
  /** `asset_has_depreciation`, `asset_disposed`: the asset. */
  assetId: id.nullable(),
  designation: z.string().nullable(),
  /** `asset_has_depreciation`: the depreciation entries that stand (reverse them first). */
  depreciationEntryIds: z.array(id),
  /** `overrefund`, `settled_by_final_invoice`, `refund_of_cancelled_invoice`, `advance_credit_held`: the invoice. */
  documentId: id.nullable(),
});

const ownRouteOutput = z.object({
  route: z.enum(['asset_undo_disposal', 'asset_remove_taken_over', 'opening']),
  /** The asset for `asset_undo_disposal` and `asset_remove_taken_over`; null for `opening`. */
  assetId: id.nullable(),
});

const previewOutput = z.object({
  /** The original entry. */
  entry: entryOutput,
  /** The reversal's lines: the signs of the original's lines turned (account, amount, currency). */
  mirroredLines: z.array(z.object({ accountId: id, amount: minor, currency: z.string() })),
  /** The date the reversal gets (the original's). */
  entryDate: isoDate,
  /** What stops the reversal; empty when it would go through. Several can apply; the database names the first one it meets. */
  blockers: z.array(blockerOutput),
  /** What a person should use instead of a reversal, when the entry has an own way back; otherwise null. */
  ownRoute: ownRouteOutput.nullable(),
  effects: z.object({
    /** Booked receipts that become `ready` again (null without receipts:read). */
    receipts: z.array(z.object({ id, label: z.string().nullable() })).nullable(),
    /** Assets whose cost this entry holds: they become void. */
    assets: z.array(z.object({ id, designation: z.string() })),
    /** Invoice payments of this entry that are retired (null without invoices:read); `amount` is the size of the payment or refund; `invoiceStatusAfter` is the status the invoice gets from its remaining posted payments, absent for a status outside issued, partly paid and paid. */
    payments: z
      .array(z.object({ documentId: id, documentNumber: z.string().nullable(), amount: minor, kind: z.enum(['payment', 'refund']), invoiceStatusAfter: z.enum(['issued', 'partly_paid', 'paid']).nullable() }))
      .nullable(),
    /** Bank transactions linked to the entry: they are open again (null without bank:read). `amount` is the transaction's, `linkedAmount` what the link covers. */
    bankTransactions: z.array(z.object({ id, bankAccountId: id, bookingDate: isoDate, amount: minor, currency: z.string(), linkedAmount: minor })).nullable(),
    /** Set when the entry is a depreciation entry in force; `laterYearStands`: a depreciation of a later year of the same asset stands. */
    depreciation: z.object({ assetId: id, designation: z.string(), year: z.int(), laterYearStands: z.boolean() }).nullable(),
  }),
  /**
   * Allowed, but worth saying. `untaxed_in_filed_period`: the entry has no tax line, yet its date lies in a submitted VAT period (a tax
   * office payment, say): the lock does not stop it, the filed return stays as it is.
   */
  notes: z.array(z.enum(['untaxed_in_filed_period'])),
});

type Blocker = z.input<typeof blockerOutput>;
const blocker = (code: Blocker['code'], detail: Partial<Blocker> = {}): Blocker => ({
  code,
  reversesEntryId: null,
  reversedByEntryId: null,
  year: null,
  imported: null,
  filingId: null,
  periodKind: null,
  periodFrom: null,
  periodTo: null,
  origin: null,
  submittedOn: null,
  assetId: null,
  designation: null,
  depreciationEntryIds: [],
  documentId: null,
  ...detail,
});

function emptyEffects(): z.input<typeof previewOutput>['effects'] {
  return { receipts: [], assets: [], payments: [], bankTransactions: [], depreciation: null };
}

/** The asset blockers in the order of `journal_entry_asset_posted` (0044): only the first group that applies is raised by the database. */
function assetBlockers(entry: JournalEntry, assets: readonly FixedAsset[], standing: ReadonlyMap<string, readonly string[]>): Blocker[] {
  const disposedOf = assets.filter(
    (asset) =>
      asset.disposal !== null &&
      (entry.id === asset.disposal.depreciationEntryId || entry.id === asset.disposal.bookValueEntryId || (entry.sourceType === 'fixed_asset' && entry.sourceId === asset.id)),
  );
  if (disposedOf.length > 0) {
    return disposedOf.map((asset) => blocker('asset_disposed', { assetId: asset.id, designation: asset.designation }));
  }
  const withDepreciation = assets.filter((asset) => asset.journalEntryId === entry.id && asset.state === 'active' && (standing.get(asset.id)?.length ?? 0) > 0);
  if (withDepreciation.length > 0) {
    return withDepreciation.map((asset) => blocker('asset_has_depreciation', { assetId: asset.id, designation: asset.designation, depreciationEntryIds: [...(standing.get(asset.id) ?? [])] }));
  }
  return assets.filter((asset) => asset.disposal !== null && asset.journalEntryId === entry.id).map((asset) => blocker('asset_disposed', { assetId: asset.id, designation: asset.designation }));
}

/** The status an invoice gets from its posted payments (`document_expected_status`, 0030), for a status in which it follows them. */
function statusAfter(document: DocumentDetail, withoutEntryId: string): 'issued' | 'partly_paid' | 'paid' | null {
  if (document.status !== 'issued' && document.status !== 'partly_paid' && document.status !== 'paid') return null;
  const paid = document.payments.filter((payment) => payment.state === 'posted' && payment.journalEntryId !== withoutEntryId).reduce((sum, payment) => sum + payment.amount, 0);
  const deducted = document.deductions.reduce((sum, row) => sum + row.net + row.tax, 0);
  return paid + deducted >= document.grossTotal ? 'paid' : paid <= 0 ? 'issued' : 'partly_paid';
}

async function preview(entryId: string, context: HandlerContext): Promise<z.input<typeof previewOutput>> {
  const scopes = context.actor.scopes;
  const ledger = context.tx.get(LEDGER_STORE);
  const entry = await ledger.getEntry(entryId);
  if (entry === undefined) throw new LedgerError('not_found', `No journal entry ${entryId}.`);
  const base = {
    entry: entryOutput.parse(entry),
    mirroredLines: entry.lines.map((line) => ({ accountId: line.accountId, amount: -line.amount, currency: line.currency })),
    entryDate: entry.entryDate,
    ownRoute: null,
    effects: emptyEffects(),
    notes: [] as 'untaxed_in_filed_period'[],
  };
  // The checks of reverseEntry that come before anything is written; nothing else is worth computing then.
  if (entry.status !== 'posted') return { ...base, blockers: [blocker('not_posted')] };
  if (entry.reversesEntryId !== null) return { ...base, blockers: [blocker('reversal_not_reversible', { reversesEntryId: entry.reversesEntryId })] };
  if (entry.reversedByEntryId !== null) return { ...base, blockers: [blocker('already_reversed', { reversedByEntryId: entry.reversedByEntryId })] };

  const blockers: Blocker[] = [];

  // The fiscal year of the reversal's date.
  const year = Number(entry.entryDate.slice(0, 4));
  const fiscalYear = (await ledger.listFiscalYears()).find((candidate) => candidate.year === year);
  if (fiscalYear?.status === 'closed') blockers.push(blocker('period_closed', { year, imported: fiscalYear.imported }));

  // The lock of filed periods: a line with a tax code whose tax point (else the entry date) lies in a submitted filing.
  const taxDates = entry.lines.flatMap((line) => (line.tax === undefined ? [] : [line.tax.pointDate ?? entry.entryDate]));
  // All submitted filings, page by page: an older one beyond the first page must still lock its period.
  const submitted: Filing[] = [];
  for (let afterId: string | undefined; ; ) {
    const page: readonly Filing[] = await context.tx.get(FILING_STORE).list({ status: 'submitted', limit: 200, ...(afterId !== undefined && { afterId }) });
    submitted.push(...page);
    if (page.length < 200) break;
    afterId = page[page.length - 1]?.id;
  }
  const covering = (date: string): Filing | undefined => submitted.find((filing) => filing.periodStart <= date && date <= filing.periodEnd);
  for (const date of taxDates) {
    const filing = covering(date);
    if (filing !== undefined) {
      blockers.push(blocker('period_filed', { filingId: filing.id, periodKind: filing.periodKind, periodFrom: filing.periodStart, periodTo: filing.periodEnd, origin: filing.origin, submittedOn: filing.submittedOn }));
      break;
    }
  }
  const notes: 'untaxed_in_filed_period'[] = [];
  if (taxDates.length === 0 && covering(entry.entryDate) !== undefined) notes.push('untaxed_in_filed_period');

  // Assets.
  const assetStore = context.tx.get(ASSET_STORE);
  const assets = await assetStore.list({});
  const standing = new Map<string, string[]>();
  const standingYears = new Map<string, number[]>();
  for (const depreciation of await assetStore.depreciationInForce()) {
    standing.set(depreciation.assetId, [...(standing.get(depreciation.assetId) ?? []), depreciation.entryId]);
    standingYears.set(depreciation.assetId, [...(standingYears.get(depreciation.assetId) ?? []), Number(depreciation.entryDate.slice(0, 4))]);
  }
  blockers.push(...assetBlockers(entry, assets, standing));

  // Invoice payments: the rules of document_payment_guard for the transition posted -> reversed.
  const documentIds = new Set<string>();
  if (entry.sourceType === 'document' && entry.sourceId !== undefined) documentIds.add(entry.sourceId);
  for (const line of entry.lines) if (line.documentId !== undefined) documentIds.add(line.documentId);
  const payments: NonNullable<z.input<typeof previewOutput>['effects']['payments']> = [];
  for (const documentId of documentIds) {
    const document = await context.tx.get(DOCUMENT_STORE).get(documentId);
    if (document === undefined) continue;
    for (const payment of document.payments.filter((candidate) => candidate.journalEntryId === entry.id && candidate.state === 'posted')) {
      payments.push({
        documentId,
        documentNumber: document.number,
        amount: Math.abs(payment.amount),
        kind: payment.amount < 0 ? 'refund' : 'payment',
        invoiceStatusAfter: statusAfter(document, entry.id),
      });
      if (document.status === 'settled') {
        blockers.push(blocker('settled_by_final_invoice', { documentId }));
      } else if (payment.amount < 0 && document.status === 'cancelled') {
        blockers.push(blocker('refund_of_cancelled_invoice', { documentId }));
      } else if (payment.amount > 0) {
        const remaining = document.payments.filter((other) => other.state === 'posted' || (other.state === 'draft' && other.amount < 0)).reduce((sum, other) => sum + other.amount, 0);
        if (remaining - payment.amount < 0) blockers.push(blocker('overrefund', { documentId }));
        else if (document.kind === 'advance' && document.deductedBy.length > 0) {
          // invoices deduct from this advance invoice: what stays received must still cover what they deducted (document_payment_guard, 0074)
          const staying = document.payments.filter((other) => other.id !== payment.id && (other.state === 'posted' || (other.state === 'draft' && other.amount < 0))).map((other) => ({ state: 'posted' as const, allocation: other.allocation }));
          if (receivedBelow(receivedByRate(document.lines, staying), document.deductedBy)) blockers.push(blocker('advance_credit_held', { documentId }));
        }
      }
    }
  }

  // Receipts: a booked receipt that points at this entry becomes ready again.
  let receipts: z.input<typeof previewOutput>['effects']['receipts'] = null;
  if (scopes.has('receipts:read')) {
    receipts = [];
    const receiptIds = new Set<string>();
    if (entry.sourceType === 'receipt' && entry.sourceId !== undefined) receiptIds.add(entry.sourceId);
    for (const line of entry.lines) if (line.receiptId !== undefined) receiptIds.add(line.receiptId);
    for (const receiptId of receiptIds) {
      const receipt = await context.tx.get(RECEIPT_STORE).get(receiptId);
      if (receipt === undefined) continue;
      // The entry of a tax booked before the payment (ADR-0070): the receipt is released, unless its payment is booked on top of it.
      const owed = receipt.owedTaxEntryId === entry.id;
      if (owed && receipt.journalEntryId !== null) {
        blockers.push(blocker('owed_tax_in_use'));
        continue;
      }
      if (!owed && (receipt.status !== 'booked' || receipt.journalEntryId !== entry.id)) continue;
      const label = [receipt.supplierName, receipt.documentNumber].filter((part): part is string => part !== null && part !== '').join(' · ');
      receipts.push({ id: receipt.id, label: label === '' ? null : label });
    }
  }

  // Bank transactions linked to the entry become open again.
  let bankTransactions: z.input<typeof previewOutput>['effects']['bankTransactions'] = null;
  if (scopes.has('bank:read')) {
    bankTransactions = (await context.tx.get(BANK_STATEMENT_STORE).transactionsLinkedToEntry(entry.id)).map((link) => ({
      id: link.transaction.id,
      bankAccountId: link.transaction.bankAccountId,
      bookingDate: link.transaction.bookingDate,
      amount: link.transaction.amount,
      currency: link.transaction.currency,
      linkedAmount: link.amount,
    }));
  }

  // The depreciation this entry is, and whether a later year stands.
  let depreciation: z.input<typeof previewOutput>['effects']['depreciation'] = null;
  if (entry.sourceType === 'fixed_asset' && entry.sourceId !== undefined && (standing.get(entry.sourceId) ?? []).includes(entry.id)) {
    const asset = assets.find((candidate) => candidate.id === entry.sourceId);
    if (asset !== undefined) {
      depreciation = { assetId: asset.id, designation: asset.designation, year, laterYearStands: (standingYears.get(asset.id) ?? []).some((other) => other > year) };
    }
  }

  // The own way back.
  let ownRoute: z.input<typeof ownRouteOutput> | null = null;
  const takenOver = assets.find((asset) => asset.carriedOver !== null && asset.journalEntryId === entry.id);
  // a disposal's own entries, and the cost entry of a disposed asset
  const disposed = assets.find(
    (asset) =>
      asset.disposal !== null &&
      (asset.journalEntryId === entry.id || entry.id === asset.disposal.depreciationEntryId || entry.id === asset.disposal.bookValueEntryId || (entry.sourceType === 'fixed_asset' && entry.sourceId === asset.id)),
  );
  if (disposed !== undefined) ownRoute = { route: 'asset_undo_disposal', assetId: disposed.id };
  else if (takenOver !== undefined) ownRoute = { route: 'asset_remove_taken_over', assetId: takenOver.id };
  else if (entry.sourceType === 'opening') ownRoute = { route: 'opening', assetId: null };

  return {
    ...base,
    blockers,
    ownRoute,
    effects: {
      receipts,
      assets: assets.filter((asset) => asset.journalEntryId === entry.id && (asset.state === 'draft' || asset.state === 'active')).map((asset) => ({ id: asset.id, designation: asset.designation })),
      payments: scopes.has('invoices:read') ? payments : null,
      bankTransactions,
      depreciation,
    },
    notes,
  };
}

export function registerJournalReversePreviewCommands(registry: CommandRegistry): void {
  registry.register(
    defineCommand({
      name: 'journal.reverse_preview',
      description:
        'What journal.reverse would do with a posted entry, and what stops it. Changes nothing. The server stays the one that decides: blockers repeat the rules of the database, in the codes journal.reverse refuses with. ' +
        'entry and mirroredLines: the original and the lines of the reversal (signs turned); entryDate: the date the reversal gets (the original\'s). ' +
        'blockers: empty when the reversal would go through; each has a code (not_posted, reversal_not_reversible, already_reversed, period_closed, period_filed, asset_has_depreciation, asset_disposed, overrefund, settled_by_final_invoice, refund_of_cancelled_invoice, advance_credit_held, owed_tax_in_use) ' +
        'and the details of that code (reversesEntryId; reversedByEntryId; year and imported; filingId with periodKind, periodFrom, periodTo, origin, submittedOn; assetId, designation, depreciationEntryIds; documentId), the other fields null or empty. ' +
        'ownRoute: null, or what to use instead of a reversal: asset_undo_disposal (the entry belongs to a disposal), asset_remove_taken_over (the opening entry of a taken-over asset), opening (an opening balance or VAT carry-over entry: opening.set_balance, opening.set_vat_carry_over). ' +
        'effects: receipts that become ready again (or, for the entry of a tax booked before the payment, can be changed again), assets that become void, invoice payments that are retired (kind payment or refund, the invoice status afterwards), bank transactions that are open again, and depreciation (when the entry is a depreciation entry in force; laterYearStands: a later year of the asset stands). ' +
        'A list of effects is null when the caller lacks its scope (receipts:read, invoices:read, bank:read). notes: untaxed_in_filed_period (no tax line, but the entry date lies in a submitted VAT period: allowed, the filed return stays as it is).',
      input: z.object({ id }),
      output: previewOutput,
      scope: 'ledger:read',
      risk: 'read',
      handler: async ({ id: entryId }, context) => previewOutput.parse(await preview(entryId, context)),
    }),
  );
}
