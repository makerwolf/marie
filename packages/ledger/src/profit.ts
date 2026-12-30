import type { LedgerRepository, ProfitVatTreatment, TaxProfileRepository } from './repository.js';

/** The profit of a date range under the VAT treatment of the tax profile (cash-basis profit calculation). */
export interface Profit {
  readonly income: number;
  readonly expenses: number;
  /**
   * `income - expenses`, less the signed sum of the VAT lines under the gross treatment: VAT received (credit on
   * `vat_payable`) raises it, VAT and input tax paid (debit) lowers it.
   */
  readonly result: number;
  /** The treatment that applies on the last day of the range (net when no tax profile period covers it). */
  readonly profitVatTreatment: ProfitVatTreatment;
}

/**
 * The profit of the cash-basis profit calculation (in Austria § 4 Abs 3 of the income tax act) for the entry dates in `[from, to]`, in one
 * currency: income minus expenses on the accounts of kind `income` and `expense` of posted entries.
 *
 * Postings are made on the payment date (`posting.ts`), so the VAT lines lie in the year of payment. What the VAT lines mean for
 * the profit depends on the treatment of the tax profile period valid on the entry date (`profitVatTreatment`), applied per
 * period; nothing is stored on the categories:
 *
 * - `gross` (brutto): VAT received is income and VAT or input tax paid is an expense, a VAT credit from the tax office is
 *   income (EStR 2000 Rz 745). The signed sum (debit positive) of all posted lines on the system accounts `vat_payable`,
 *   `vat_input` and `owed_tax` is subtracted from `income - expenses`. A paid invoice therefore counts gross; a payment to the tax office
 *   lowers the profit, a credit raises it. A reverse-charge entry carries both lines in one entry and nets to zero;
 *   owed tax without deduction counts when it is paid to the tax office (ADR-0070).
 * - `net` (netto): VAT payments and credits are neither income nor expense (Rz 753, 759); the VAT lines are not touched.
 *   Surcharges for late payment on VAT (Saeumniszuschlaege) stay expenses (Rz 755): they are posted on an expense account.
 *
 * Entries of source type `opening` (the VAT carried over from the old system) are left out: they are no business event of
 * the range. A private line (income-tax prepayment, bank against `private`) touches no income, expense or VAT account and
 * changes the profit under neither treatment.
 *
 * Not checked at the source: the EStR wording was read through a secondary source (Linde), not yet checked in Findok.
 */
export async function profitOfRange(
  ledger: LedgerRepository,
  profiles: TaxProfileRepository,
  range: { readonly from: string; readonly to: string },
  currency: string,
): Promise<Profit> {
  const accounts = await ledger.listAccounts({ activeOnly: false });
  const kindOf = new Map(accounts.map((account) => [account.id, account.kind]));
  let income = 0;
  let expenses = 0;
  for (const movement of await ledger.accountMovements(range)) {
    if (movement.currency !== currency) continue;
    const kind = kindOf.get(movement.accountId);
    if (kind === 'income') income -= movement.balance;
    else if (kind === 'expense') expenses += movement.balance;
  }

  // The gross periods that overlap the range, clipped to it (`validTo` of a period is exclusive).
  let vatLines = 0;
  for (const period of await profiles.list()) {
    if (period.profitVatTreatment !== 'gross') continue;
    const from = period.validFrom > range.from ? period.validFrom : range.from;
    let to = range.to;
    if (period.validTo !== null) {
      const lastDay = previousDay(period.validTo);
      if (lastDay < to) to = lastDay;
    }
    if (from > to) continue;
    for (const movement of await ledger.vatMovements({ from, to })) {
      if (movement.currency === currency) vatLines += movement.balance;
    }
  }

  const treatment = (await profiles.at(range.to))?.profitVatTreatment ?? 'net';
  return { income, expenses, result: income - expenses - vatLines, profitVatTreatment: treatment };
}

function previousDay(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}
