/**
 * The three items of the close checklist of a year that only the composition root can count (ADR-0051, slice 2): receipts that are not booked,
 * bank transactions that are open, inquiries that are not done. `fiscal_year.close_check` and `fiscal_year.close` (ledger package) call this
 * through `registerImportCommands(..., { closeExtras })`; the ledger knows nothing of those areas. A store the unit of work lacks counts 0.
 */
import { BANK_STATEMENT_STORE } from '@marie/bank';
import type { HandlerContext } from '@marie/core';
import { INQUIRY_STORE } from '@marie/core';
import { BANK_ACCOUNT_STORE, type CloseExtras } from '@marie/ledger';
import { RECEIPT_STORE, type ReceiptStatus } from '@marie/receipts';

const PAGE = 500;
/** Not booked, not rejected, not imported: the receipt still waits for someone. */
const UNBOOKED: readonly ReceiptStatus[] = ['inbox', 'needs_review', 'ready'];

async function receiptsUnbooked(context: HandlerContext, year: number): Promise<number> {
  const store = context.tx.tryGet?.(RECEIPT_STORE);
  if (store === undefined) return 0;
  let count = 0;
  for (const status of UNBOOKED) {
    let afterId: string | undefined;
    for (;;) {
      const page = await store.list({ status, limit: PAGE, ...(afterId !== undefined && { afterId }) });
      count += page.filter((receipt) => receipt.issueDate !== null && receipt.issueDate.startsWith(`${year}-`)).length;
      const last = page.at(-1);
      if (page.length < PAGE || last === undefined) break;
      afterId = last.id;
    }
  }
  return count;
}

async function bankTransactionsOpen(context: HandlerContext, year: number): Promise<number> {
  const bank = context.tx.tryGet?.(BANK_STATEMENT_STORE);
  const accounts = context.tx.tryGet?.(BANK_ACCOUNT_STORE);
  if (bank === undefined || accounts === undefined) return 0;
  const startDates = new Map((await accounts.list()).map((account) => [account.id, account.startDate]));
  let count = 0;
  let afterId: string | undefined;
  for (;;) {
    const page = await bank.listTransactions({ state: 'open', startDates, from: `${year}-01-01`, to: `${year}-12-31`, limit: PAGE, order: 'oldest', ...(afterId !== undefined && { afterId }) });
    count += page.length;
    const last = page.at(-1);
    if (page.length < PAGE || last === undefined) return count;
    afterId = last.id;
  }
}

/** The open inquiries about things dated in the year, as `inquiry.open_in_period` counts them (it misses assets, estimates, VAT returns and a receipt without a document date). */
async function inquiriesOpen(context: HandlerContext, year: number): Promise<number> {
  const store = context.tx.tryGet?.(INQUIRY_STORE);
  if (store === undefined) return 0;
  const person = context.actor.type === 'agent' ? context.actor.onBehalfOfUserId : context.actor.id;
  if (person === undefined) return 0;
  return (await store.openInPeriod(person, `${year}-01-01`, `${year}-12-31`, 0)).count;
}

export const closeExtras: CloseExtras = async (context, year) => {
  const [receipts, bankTransactions, inquiries] = [await receiptsUnbooked(context, year), await bankTransactionsOpen(context, year), await inquiriesOpen(context, year)];
  return { receipts_unbooked: { count: receipts }, bank_transactions_open: { count: bankTransactions }, inquiries_open: { count: inquiries } };
};
