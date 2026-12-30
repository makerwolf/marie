/**
 * The annual profit report of one calendar year (ADR-0051, slice 1), built from the posted entries by entry date and the annual form of the
 * country module. Nothing country-specific is in here: which line a category feeds is `chart.template(...)[].reportLines`, the residual lines,
 * the correction lines, the VAT presentation and the allowance come from `AnnualProfitForm`.
 *
 * Signs: an amount is positive as it is typed into the form (income positive, expense positive, a correction that raises the profit positive).
 *
 * What lands where:
 *  - an income or expense account goes to the line of its template category (`templateKey`), else of the category it reports as
 *    (`reportsAs`), else it is "unassigned";
 *  - an expense account with a deductible share below 100 % is shown in full in its line; the part the law does not allow
 *    (`amount * (10000 - share) / 10000`, rounded half up per account and year) is added to the correction line of that line;
 *  - under the gross treatment of the VAT, per posted entry that carries tax fields (a sale or a purchase, not a payment to the tax office) the
 *    lines on `vat_payable` and `vat_input` are netted: a credit remainder is VAT received, a debit remainder VAT paid; the VAT lines of an
 *    entry without tax fields (a payment to the tax office, a credit from it) are a payment (debit) or a credit (credit) of the tax office.
 *    So a reverse charge with deduction, which carries both lines, nets to zero.
 *  - under the gross treatment tax owed as the recipient (reverse charge, intra-community acquisition) that is not deducted is neither VAT
 *    received nor VAT paid to a supplier, and no part of the category: it counts when it is paid to the tax office, in the line of that payment
 *    (the guide says tax the recipient owes is left out, Q-78; ADR-0070, 2026-12-30). So it is taken out of the category and off the VAT lines
 *    of its entry, also where it waited on the account `owed_tax` for the payment. Income and expenses are both smaller by it, the result is not.
 *  - under the gross treatment the input tax that was not deducted and sits in an expense line (the line is net plus tax, its tax snapshot
 *    says how much) moves from the line of its account to the line of VAT paid (E 2 note 24: "die verausgabte (abzugsfähige oder nicht
 *    abzugsfähige) USt in Kennzahl 9233"), part `vat_paid_non_deductible`. Only the distribution over lines changes, no total; the correction
 *    share of a partly deductible account still comes from the whole amount of the account. Accounts without a line stay as they are.
 *
 * Totals, defined so that `result` equals `profitOfRange` under both treatments:
 *   income   = income accounts (assigned or not) + VAT received + credits from the tax office
 *   expenses = expense accounts (assigned or not) + VAT paid + payments to the tax office
 *   result   = income - expenses;  corrections = the non-deductible shares;  resultAfterCorrections = result + corrections.
 */
import { OutsideKnowledgeError, type AnnualProfitForm, type ChartTemplateAccount, type CountryModule, type TaxCode } from '@marie/country-api';
import type { HandlerContext } from '@marie/core';
import { isOwedTaxCode } from './posting.js';
import { LEDGER_STORE, TAX_PROFILE_STORE, type Account, type ProfitVatTreatment, type NonDeductibleTaxLine, type TaxProfilePeriod, type VatLine } from './repository.js';

export type ReportPart = 'category' | 'non_deductible_share' | 'vat_received' | 'vat_paid' | 'vat_paid_non_deductible' | 'tax_office_payment' | 'tax_office_credit';
export const REPORT_PARTS: readonly ReportPart[] = ['category', 'non_deductible_share', 'vat_received', 'vat_paid', 'vat_paid_non_deductible', 'tax_office_payment', 'tax_office_credit'];

/** An amount that lands in a form line, from one account (a system VAT account for the VAT parts). */
export interface Piece {
  readonly lineKey: string;
  readonly accountId: string;
  readonly part: ReportPart;
  readonly amount: number;
}

/** A line of a system VAT account with what the report makes of it; `part` null: it nets to zero in its entry and does not count. */
export interface ClassifiedVatLine {
  readonly line: VatLine;
  readonly part: ReportPart | null;
  /** What the line adds to its part, in the sign of the report. */
  readonly amount: number;
}

export interface YearModel {
  readonly year: number;
  readonly form: AnnualProfitForm | undefined;
  readonly treatment: ProfitVatTreatment;
  readonly accounts: ReadonlyMap<string, Account>;
  /** The form line an income or expense account is counted under; absent: unassigned. */
  readonly lineOfAccount: ReadonlyMap<string, string>;
  /** Amount per income or expense account in the year (report sign), for accounts with movements; without `owedLines`. */
  readonly accountAmounts: ReadonlyMap<string, number>;
  readonly pieces: readonly Piece[];
  /** Accounts with an amount and no line. */
  readonly unassigned: ReadonlyMap<string, number>;
  readonly vatLines: readonly ClassifiedVatLine[];
  /**
   * Under the gross treatment: the lines of expense accounts (assigned to a line) in a gross window whose input tax was not deducted. Their tax
   * is counted in the line of VAT paid (part `vat_paid_non_deductible`), their net in the line of the account (part `category`).
   */
  readonly nonDeductibleLines: readonly NonDeductibleTaxLine[];
  /** Under the gross treatment: the lines of expense accounts that hold tax owed as the recipient; that part counts nowhere here (see above). */
  readonly owedLines: readonly NonDeductibleTaxLine[];
  readonly vat: { readonly received: number; readonly paid: number; readonly taxOfficePayment: number; readonly taxOfficeCredit: number };
  /** An expense account with a deductible share below 100 % whose line has no correction line in the form. */
  readonly uncorrectedShares: readonly string[];
  readonly totals: { readonly income: number; readonly expenses: number; readonly result: number; readonly corrections: number; readonly resultAfterCorrections: number };
}

/** The scheme of the tax profile valid on a date; failing that the nearest period, failing that the first scheme of the country. */
export function schemeKeyAt(periods: readonly TaxProfilePeriod[], module: CountryModule, date: string): string {
  const covering = periods.find((period) => period.validFrom <= date && (period.validTo === null || date < period.validTo));
  const found = covering ?? periods.filter((period) => period.validFrom <= date).at(-1) ?? periods[0];
  return found?.vatScheme ?? module.taxProfile.schemes()[0]?.key ?? '';
}

/** The chart template on a date, empty outside the module's knowledge range. */
export function templateOn(module: CountryModule, schemeKey: string, on: string): readonly ChartTemplateAccount[] {
  try {
    return module.chart.template(schemeKey, on);
  } catch (error) {
    if (error instanceof OutsideKnowledgeError) return [];
    throw error;
  }
}

function previousDay(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** The date ranges of the year that lie in a gross period, as `profitOfRange` clips them. */
function grossWindows(periods: readonly TaxProfilePeriod[], year: number): { from: string; to: string }[] {
  const windows: { from: string; to: string }[] = [];
  const yearFrom = `${year}-01-01`;
  const yearTo = `${year}-12-31`;
  for (const period of periods) {
    if (period.profitVatTreatment !== 'gross') continue;
    const from = period.validFrom > yearFrom ? period.validFrom : yearFrom;
    let to = yearTo;
    if (period.validTo !== null) {
      const lastDay = previousDay(period.validTo);
      if (lastDay < to) to = lastDay;
    }
    if (from <= to) windows.push({ from, to });
  }
  return windows;
}

/** `amount * share / 10000` rounded half up (towards plus infinity), in integers. */
export function shareOf(amount: number, basisPoints: number): number {
  return Math.floor((amount * basisPoints + 5000) / 10_000);
}

/** Whether what a line holds is tax owed as the recipient that was not deducted (`NonDeductibleTaxLine`). */
function isOwedLine(line: NonDeductibleTaxLine, module: CountryModule): boolean {
  if (line.source === 'waited') return true;
  const code = codeOf(line.taxCode, line.entryDate, module);
  if (code === undefined || !isOwedTaxCode(code)) return false;
  return line.source === 'gross' || !line.entryHasInputVat || code.inputDeductible === false;
}

/** A tax code by its key: as offered on the date, else on the first or the last day the module knows. */
function codeOf(key: string | null, on: string, module: CountryModule): TaxCode | undefined {
  for (const date of [on, module.meta.knowledgeUntil, module.meta.knowledgeFrom]) {
    try {
      const code = module.tax.codes(date).find((candidate) => candidate.key === key);
      if (code !== undefined) return code;
    } catch (error) {
      if (!(error instanceof OutsideKnowledgeError)) throw error;
    }
  }
  return undefined;
}

/** `owed`: per entry the tax owed as the recipient that was taken out of its expense lines. */
function classifyVat(lines: readonly VatLine[], accounts: ReadonlyMap<string, Account>, owed: ReadonlyMap<string, number>): { classified: ClassifiedVatLine[]; pieces: Omit<Piece, 'lineKey'>[] } {
  const classified: ClassifiedVatLine[] = [];
  const pieces: Omit<Piece, 'lineKey'>[] = [];
  const taxedByEntry = new Map<string, VatLine[]>();
  const order: VatLine[][] = [];
  // The payment of a purchase whose tax was booked before has no tax fields, but a line on the account the tax waited on.
  const withWaiting = new Set(lines.filter((line) => line.role === 'owed_tax').map((line) => line.entryId));
  for (const line of lines) {
    if (!line.entryHasTax && !withWaiting.has(line.entryId)) {
      const part: ReportPart = line.amount > 0 ? 'tax_office_payment' : 'tax_office_credit';
      const amount = line.amount > 0 ? line.amount : -line.amount;
      classified.push({ line, part, amount: line.amount > 0 ? line.amount : -line.amount });
      pieces.push({ accountId: line.accountId, part, amount });
      continue;
    }
    let group = taxedByEntry.get(line.entryId);
    if (group === undefined) {
      group = [];
      taxedByEntry.set(line.entryId, group);
      order.push(group);
    }
    group.push(line);
  }
  for (const group of order) {
    // The owed tax comes off the line it is part of: the largest one on the other side.
    const off = owed.get(group[0]?.entryId ?? '') ?? 0;
    const bearer = off === 0 ? undefined : [...group].sort((a, b) => Math.sign(off) * (a.amount - b.amount))[0];
    const amountOf = (line: VatLine): number => line.amount + (line === bearer ? off : 0);
    const net = group.reduce((sum, line) => sum + amountOf(line), 0);
    if (net === 0) {
      for (const line of group) classified.push({ line, part: null, amount: 0 });
      continue;
    }
    const part: ReportPart = net < 0 ? 'vat_received' : 'vat_paid';
    for (const line of group) classified.push({ line, part, amount: net < 0 ? -amountOf(line) : amountOf(line) });
    // The account that carries the remainder: the one whose own sum has the sign of the remainder and is largest (a tie: the first).
    const perAccount = new Map<string, number>();
    for (const line of group) perAccount.set(line.accountId, (perAccount.get(line.accountId) ?? 0) + amountOf(line));
    let chosen: string | undefined;
    for (const [accountId, sum] of perAccount) {
      if (chosen === undefined || (net < 0 ? sum < (perAccount.get(chosen) ?? 0) : sum > (perAccount.get(chosen) ?? 0))) chosen = accountId;
    }
    if (chosen !== undefined && accounts.has(chosen)) pieces.push({ accountId: chosen, part, amount: Math.abs(net) });
  }
  classified.sort((a, b) => a.line.entryDate.localeCompare(b.line.entryDate) || a.line.sequenceNo - b.line.sequenceNo || a.line.position - b.line.position);
  return { classified, pieces };
}

export async function buildYearModel(context: HandlerContext, module: CountryModule, year: number, baseCurrency: string): Promise<YearModel> {
  const ledger = context.tx.get(LEDGER_STORE);
  const periods = await context.tx.get(TAX_PROFILE_STORE).list();
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const form = module.annualReport?.form(year);
  const accountList = await ledger.listAccounts({ activeOnly: false });
  const accounts = new Map(accountList.map((account) => [account.id, account]));

  const amounts = new Map<string, number>();
  for (const movement of await ledger.accountMovements({ from, to })) {
    if (movement.currency !== baseCurrency) continue;
    const account = accounts.get(movement.accountId);
    if (account?.kind === 'income') amounts.set(account.id, (amounts.get(account.id) ?? 0) - movement.balance);
    else if (account?.kind === 'expense') amounts.set(account.id, (amounts.get(account.id) ?? 0) + movement.balance);
  }

  // The line each category of the template feeds in the form version of this year.
  const lineOfCategory = new Map<string, string>();
  if (form !== undefined) {
    for (const category of templateOn(module, schemeKeyAt(periods, module, to), to)) {
      const ref = (category.reportLines ?? []).find((candidate) => candidate.formKey === form.formKey && candidate.formVersion === form.version);
      if (ref !== undefined) lineOfCategory.set(category.key, ref.lineKey);
    }
  }
  const sectionOf = new Map((form?.lines ?? []).map((line) => [line.lineKey, line.section]));

  const lineOfAccount = new Map<string, string>();
  const pieces: Piece[] = [];
  const windows = grossWindows(periods, year);
  const paidLineKey = form?.vatNetPresentation?.paid;
  // The input tax inside expense lines that was not deducted, per window; only where the form has a line of VAT paid.
  const nonDeductibleAll: NonDeductibleTaxLine[] = [];
  const owedLines: NonDeductibleTaxLine[] = [];
  const owedOfAccount = new Map<string, number>();
  const owedOfEntry = new Map<string, number>();
  for (const window of windows) {
    for (const line of await ledger.nonDeductibleTaxLines(window)) {
      if (line.currency !== baseCurrency) continue;
      if (isOwedLine(line, module)) {
        owedLines.push(line);
        owedOfAccount.set(line.accountId, (owedOfAccount.get(line.accountId) ?? 0) + line.nonDeductibleTax);
        owedOfEntry.set(line.entryId, (owedOfEntry.get(line.entryId) ?? 0) + line.nonDeductibleTax);
      } else if (line.source === 'gross' && paidLineKey !== undefined) nonDeductibleAll.push(line);
    }
  }
  for (const [accountId, tax] of owedOfAccount) amounts.set(accountId, (amounts.get(accountId) ?? 0) - tax);
  const unassigned = new Map<string, number>();
  const uncorrected: string[] = [];
  const movedLines: NonDeductibleTaxLine[] = [];
  let corrections = 0;
  for (const account of accountList) {
    if (account.kind !== 'income' && account.kind !== 'expense') continue;
    const categoryKey = account.templateKey ?? account.reportsAs;
    const lineKey = categoryKey === null ? undefined : lineOfCategory.get(categoryKey);
    if (lineKey !== undefined && sectionOf.get(lineKey) === account.kind) lineOfAccount.set(account.id, lineKey);
    const amount = amounts.get(account.id) ?? 0;
    const assigned = lineOfAccount.get(account.id);
    const accountTaxLines = assigned === undefined ? [] : nonDeductibleAll.filter((line) => line.accountId === account.id);
    const moved = accountTaxLines.reduce((sum, line) => sum + line.nonDeductibleTax, 0);
    const owed = owedOfAccount.get(account.id) ?? 0;
    if (amount === 0 && moved === 0 && owed === 0) continue;
    if (assigned === undefined) {
      unassigned.set(account.id, amount);
      continue;
    }
    if (paidLineKey !== undefined && moved !== 0) {
      movedLines.push(...accountTaxLines);
      pieces.push({ lineKey: paidLineKey, accountId: account.id, part: 'vat_paid_non_deductible', amount: moved });
    }
    // The whole amount of the account (net plus the tax that moves or is owed) is what the correction share is taken from.
    if (amount - moved !== 0) pieces.push({ lineKey: assigned, accountId: account.id, part: 'category', amount: amount - moved });
    if (account.kind === 'expense' && account.deductibleBp < 10_000) {
      const rule = form?.nonDeductibleCorrections.find((candidate) => candidate.lineKey === assigned);
      if (rule === undefined) {
        uncorrected.push(account.id);
        continue;
      }
      const share = shareOf(amount + owed, 10_000 - account.deductibleBp);
      if (share !== 0) {
        pieces.push({ lineKey: rule.correctionLineKey, accountId: account.id, part: 'non_deductible_share', amount: share });
        corrections += share;
      }
    }
  }

  // The VAT under the gross treatment.
  const vatLines: VatLine[] = [];
  for (const window of windows) {
    for (const line of await ledger.vatLines(window)) if (line.currency === baseCurrency) vatLines.push(line);
  }
  const { classified, pieces: vatPieces } = classifyVat(vatLines, accounts, owedOfEntry);
  const vat = { received: 0, paid: 0, taxOfficePayment: 0, taxOfficeCredit: 0 };
  const presentation = form?.vatNetPresentation;
  const vatLineOf: Record<ReportPart, string | undefined> = {
    category: undefined,
    non_deductible_share: undefined,
    vat_paid_non_deductible: undefined,
    vat_received: presentation?.received,
    vat_paid: presentation?.paid,
    tax_office_payment: presentation?.taxOfficePayment,
    tax_office_credit: presentation?.taxOfficeCredit,
  };
  for (const piece of vatPieces) {
    if (piece.part === 'vat_received') vat.received += piece.amount;
    else if (piece.part === 'vat_paid') vat.paid += piece.amount;
    else if (piece.part === 'tax_office_payment') vat.taxOfficePayment += piece.amount;
    else if (piece.part === 'tax_office_credit') vat.taxOfficeCredit += piece.amount;
    const lineKey = vatLineOf[piece.part];
    if (lineKey !== undefined) pieces.push({ ...piece, lineKey });
  }

  let income = vat.received + vat.taxOfficeCredit;
  let expenses = vat.paid + vat.taxOfficePayment;
  for (const [accountId, amount] of amounts) {
    if (accounts.get(accountId)?.kind === 'income') income += amount;
    else expenses += amount;
  }
  const treatment = periods.find((period) => period.validFrom <= to && (period.validTo === null || to < period.validTo))?.profitVatTreatment ?? 'net';
  const result = income - expenses;
  return {
    year,
    form,
    treatment,
    accounts,
    lineOfAccount,
    accountAmounts: amounts,
    pieces,
    unassigned,
    vatLines: classified,
    nonDeductibleLines: movedLines,
    owedLines,
    vat,
    uncorrectedShares: uncorrected,
    totals: { income, expenses, result, corrections, resultAfterCorrections: result + corrections },
  };
}
