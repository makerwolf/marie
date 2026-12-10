/**
 * The payments to and from the tax office of open years: applies `plan.taxOfficePayments` through the command layer, after the receipts. They
 * are the payments of vouchers whose booking account the account mapping calls `tax_office_vat` (for example "bezahlte Umsatzsteuer", DATEV
 * 3500): no receipt exists for such a voucher, its payment on the stored bank transaction `sevdesk:<id>` is booked with
 * `bank_transaction.book`, kind `tax_office`, one part `vat` (the amount of the transaction without its sign; a payment for money out, a refund
 * for money in), on the payment date, and the entry is posted. A transfer that pays both taxes (kind `parts`, ADR-0049) is booked with its parts.
 * The private lines of a voucher that also has receipt lines (`share`, ADR-0049) are booked on the same transaction after the receipt: only when exactly
 * their amount is left of the transaction.
 *
 * Resumable in every state: a transaction that is covered by a posted entry is left alone; one with a draft entry (an earlier run stopped before
 * posting) gets that entry posted; an open one is booked; anything else (set aside, before the start date, partly covered) is skipped and counted,
 * never forced. What the entry moves on the bank account is checked against the planned amount: if it differs the draft is discarded.
 *
 * Counts, codes and year labels only: nothing of a record is ever put into a problem or a summary.
 */
import type { ImportPlan } from './plan.js';
import { Problems, rejectedReason } from './reasons.js';
import type { AppliedTaxOffice, AppliedTaxOfficeYear } from './report.js';
import { Refused, type OpenPartPorts } from './runner-open.js';

export interface TaxOfficeContext {
  readonly problems: Problems;
  /** The bank account of MARIE per check account of the old system. */
  readonly bankAccountOf: ReadonlyMap<string, string>;
  readonly log: (line: string) => void;
}

interface TransactionView {
  readonly state: string;
  readonly matchedAmount: number;
  /** The amount less the matched amount, signed like the transaction. */
  readonly openAmount: number;
  readonly links: ReadonlyArray<{ readonly entryId: string; readonly entryStatus: string; readonly amount: number; readonly receiptId: string | null; readonly invoice: unknown }>;
}

export async function applyTaxOfficePayments(plan: ImportPlan, ports: OpenPartPorts, context: TaxOfficeContext): Promise<AppliedTaxOffice | undefined> {
  const planned = plan.taxOfficePayments;
  if (planned.length === 0) return undefined;
  const { problems } = context;
  const years = new Map<number, { booked: number; existing: number; skipped: number; refused: Record<string, number> }>();
  for (const payment of planned) if (!years.has(payment.year)) years.set(payment.year, { booked: 0, existing: 0, skipped: 0, refused: {} });
  const bankLedgerOf = new Map<string, string>(
    ((await ports.call('bank_account.list', {}))['bankAccounts'] as Array<{ id: string; ledgerAccountId: string }>).map((account) => [account.id, account.ledgerAccountId]),
  );

  for (const payment of [...planned].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.sourceId < b.sourceId ? -1 : 1))) {
    const year = years.get(payment.year) as NonNullable<ReturnType<typeof years.get>>;
    const refuse = (code: string | undefined): void => {
      const reason = rejectedReason(code);
      problems.add(reason, 'payment');
      year.refused[reason] = (year.refused[reason] ?? 0) + 1;
    };
    const skip = (reason: 'open_tax_office_not_booked' | 'bank_match_transaction_missing' | 'dependency_failed'): void => {
      problems.add(reason, 'payment');
      if (reason !== 'open_tax_office_not_booked') problems.add('open_tax_office_not_booked', 'payment');
      year.skipped += 1;
    };
    const post = async (entryId: string): Promise<boolean> => {
      try {
        await ports.call('journal.post', { id: entryId });
        return true;
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        refuse(error.code);
        return false;
      }
    };

    const bankAccountId = context.bankAccountOf.get(payment.checkAccountId);
    if (bankAccountId === undefined) {
      skip('dependency_failed');
      continue;
    }
    const found = await ports.call('import.find_bank_transaction', { bankAccountId, transactionKey: `sevdesk:${payment.transactionId}` });
    const transactionId = found['transactionId'] as string | null;
    if (transactionId === null) {
      skip('bank_match_transaction_missing');
      continue;
    }
    const view = (await ports.call('bank_transaction.get', { id: transactionId }))['transaction'] as TransactionView;
    if (payment.share === true) {
      // ADR-0049: the private lines of a voucher whose receipt lines were booked on the same transaction. Only what is left of the transaction counts:
      // a link of exactly the private amount that no receipt or invoice owns is this booking (post it if it is still a draft); otherwise the
      // transaction must have exactly the planned private amount left (the receipt part was booked, nothing else is on it), or nothing is forced.
      const own = view.links.find((link) => link.entryStatus !== 'reversed' && link.receiptId === null && link.invoice === null && link.amount === payment.amount);
      if (own !== undefined) {
        if (own.entryStatus === 'draft') {
          if (await post(own.entryId)) year.booked += 1;
        } else year.existing += 1;
        continue;
      }
      if (view.state !== 'open' || view.openAmount !== payment.amount) {
        skip('open_tax_office_not_booked');
        continue;
      }
    } else if (view.state === 'matched') {
      year.existing += 1;
      continue;
    }
    if (payment.share !== true) {
      if (view.state === 'drafted') {
        // an earlier run made the entry and did not post it
        const draft = view.links.find((link) => link.entryStatus === 'draft');
        if (draft === undefined) skip('open_tax_office_not_booked');
        else if (await post(draft.entryId)) year.booked += 1;
        continue;
      }
      if (view.state !== 'open' || view.matchedAmount !== 0) {
        skip('open_tax_office_not_booked');
        continue;
      }
    }

    let booked: Record<string, any>;
    try {
      booked = await ports.call('bank_transaction.book', {
        id: transactionId,
        paymentDate: payment.date,
        booking:
          payment.kind === 'private'
            ? { kind: 'private' }
            : { kind: 'tax_office', parts: payment.kind === 'parts' ? (payment.parts ?? []).map((part) => ({ part: part.part, amount: part.amount })) : [{ part: payment.kind === 'income_tax' ? 'income_tax' : 'vat', amount: Math.abs(payment.amount) }] },
      });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      refuse(error.code);
      continue;
    }
    const entry = booked['entry'] as { id: string; lines: Array<{ accountId: string; amount: number }> };
    const ledgerAccountId = bankLedgerOf.get(bankAccountId);
    const moved = entry.lines.filter((line) => line.accountId === ledgerAccountId).reduce((sum, line) => sum + line.amount, 0);
    if (ledgerAccountId === undefined || moved !== payment.amount) {
      // another amount moves on the bank account than the payment of the old system: not posted, the draft is discarded, a person looks at it
      problems.add('open_tax_office_amount_differs', 'payment');
      year.skipped += 1;
      try {
        await ports.call('journal.draft.discard', { id: entry.id });
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        refuse(error.code);
      }
      continue;
    }
    if (await post(entry.id)) year.booked += 1;
  }

  const result: AppliedTaxOfficeYear[] = [...years].sort(([a], [b]) => a - b).map(([year, counts]) => ({ year, ...counts }));
  context.log(`tax office payments: ${result.map((year) => `${year.year}: ${year.booked} booked, ${year.existing} already there, ${year.skipped} skipped`).join('; ')}`);
  return { years: result };
}
