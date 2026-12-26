/**
 * Plausibility checks of a receipt before it is booked. Pure: no I/O, no clock,
 * no country knowledge. An `error` stops `receipt.mark_ready` (the booking could
 * not be made or would be nonsense); a `warning` is shown and never stops
 * anything, like the warnings of the posting policy: a person decides.
 */
import { documentLines, type ReceiptDetail } from './repository.js';
import { BUYER_NOT_ORGANIZATION } from './structured.js';

export interface ReceiptCheck {
  readonly code: string;
  readonly severity: 'error' | 'warning';
  readonly message: string;
  /** Position of the line the check is about, from 1; absent for the header. */
  readonly line?: number;
}

export interface CheckContext {
  /** Currency of the organization. A document in another currency can be booked when its lines show no tax (ADR-0026). */
  readonly baseCurrency: string;
  /** Account id to its kind (`income`, `expense`, ...). Given for an income receipt: its categories must be income accounts. */
  readonly accountKinds?: ReadonlyMap<string, string> | undefined;
  /** Tax code key to its direction, for the codes valid on the day of the receipt. Given for an income receipt: a code of the input direction is refused. A code not in the map is not judged here (the booking decides). */
  readonly taxDirections?: ReadonlyMap<string, 'input' | 'output' | 'both'> | undefined;
  /**
   * The tax codes that carry tax or make the recipient owe it, for the day of the receipt (`codesWithTax`). Given where a payment
   * difference is judged and the country registry is at hand: the difference line takes none of them.
   */
  readonly taxedCodes?: ReadonlySet<string> | undefined;
  /**
   * The tax codes of the day that carry no tax and do not make the recipient owe it (`codesWithoutTax`). Given for an expense receipt with a
   * stated tax: VAT on the document that is not deducted stays in the amount, so it is no difference.
   */
  readonly untaxedCodes?: ReadonlySet<string> | undefined;
  /** The tax codes of the day of the receipt that make the recipient owe the tax: a line with one of them carries no tax. */
  readonly owedTaxCodes?: ReadonlySet<string> | undefined;
  /**
   * Given for an expense receipt where input tax may be deducted at all: the owed codes of the day that deduct it, and the categories whose default
   * tax code does not (ADR-0070 section 2).
   */
  readonly deductionExclusion?: { readonly deductibleOwedCodes: ReadonlySet<string>; readonly excludedCategories: ReadonlySet<string> } | undefined;
  /** How many other receipts may be the same document in another file (`duplicates` of the detail output). A warning when above zero. */
  readonly possibleDuplicates?: number | undefined;
}

export interface DifferenceProblem {
  readonly code:
    | 'payment_difference_repeated'
    | 'payment_difference_not_expense'
    | 'payment_difference_foreign_currency'
    | 'payment_difference_tax'
    | 'payment_difference_tax_code'
    | 'payment_difference_asset'
    | 'payment_difference_private_share'
    | 'payment_difference_zero';
  readonly message: string;
  readonly line: number;
}

/**
 * What is wrong with the payment-difference lines of a receipt (the amount the payment differs from the document's total). One rule for
 * the checks and for `receipt.update`. A missing category or tax code is a matter of the checks only, as for any line.
 */
export function paymentDifferenceProblems(
  receipt: { readonly direction: string; readonly kind: string; readonly currency: string | null },
  lines: ReadonlyArray<{ readonly paymentDifference: boolean; readonly taxCodeKey: string | null; readonly net: number; readonly tax: number; readonly asset: unknown; readonly privateShareBp: number }>,
  baseCurrency: string,
  taxedCodes?: ReadonlySet<string>,
): DifferenceProblem[] {
  const problems: DifferenceProblem[] = [];
  let seen = 0;
  lines.forEach((entry, index) => {
    if (!entry.paymentDifference) return;
    const line = index + 1;
    const problem = (code: DifferenceProblem['code'], message: string) => problems.push({ code, message: `Line ${line}: ${message}`, line });
    seen += 1;
    if (seen > 1) problem('payment_difference_repeated', 'a receipt has at most one line for a payment difference.');
    if (receipt.direction !== 'expense' || receipt.kind === 'credit_note') problem('payment_difference_not_expense', 'a payment difference is for an expense receipt that is not a credit note.');
    if (receipt.currency !== null && receipt.currency !== baseCurrency) problem('payment_difference_foreign_currency', `a payment difference is for a receipt in ${baseCurrency} only.`);
    if (entry.tax !== 0) problem('payment_difference_tax', 'a payment difference carries no tax.');
    if (entry.taxCodeKey !== null && taxedCodes?.has(entry.taxCodeKey) === true) {
      problem('payment_difference_tax_code', `tax code ${entry.taxCodeKey} carries tax or makes you owe it; a payment difference needs a code without tax.`);
    }
    if (entry.asset !== null) problem('payment_difference_asset', 'a payment difference cannot be capitalised.');
    if (entry.privateShareBp !== 0) problem('payment_difference_private_share', 'a payment difference has no private share.');
    if (entry.net === 0) problem('payment_difference_zero', 'the payment difference is zero; leave the line out.');
  });
  return problems;
}

/** A difference of one minor unit per line is rounding; more is reported (as in the posting policy). */
const TOLERANCE_PER_LINE = 1;

export function checkReceipt(receipt: ReceiptDetail, context: CheckContext): ReceiptCheck[] {
  const checks: ReceiptCheck[] = [];
  const error = (code: string, message: string, line?: number) => checks.push({ code, severity: 'error', message, ...(line !== undefined && { line }) });
  const warning = (code: string, message: string, line?: number) => checks.push({ code, severity: 'warning', message, ...(line !== undefined && { line }) });

  if (receipt.issueDate === null) error('missing_issue_date', 'The issue date of the document is missing.');
  if (receipt.currency === null) {
    error('missing_currency', 'The currency is missing.');
  }
  const foreign = receipt.currency !== null && receipt.currency !== context.baseCurrency;
  const income = receipt.direction === 'income';
  const ofDocument = documentLines(receipt.lines);
  if (ofDocument.length === 0) error('no_lines', 'The receipt has no lines: split the document into the parts that go to one category and one tax code each.');

  for (const line of receipt.lines) {
    // A capitalised line goes to the asset account, not to a category.
    if (line.accountId === null && line.asset === null && line.privateShareBp !== 10000) error('line_missing_account', `Line ${line.position}: no category chosen.`, line.position);
    if (line.privateShareBp > 0) {
      if (income) error('private_share_on_income', `Line ${line.position}: an income receipt has no private share.`, line.position);
      if (line.asset !== null) {
        error('private_share_on_asset', `Line ${line.position}: the private use of a capitalised asset is not built yet; give the line either an asset choice or a private share.`, line.position);
      }
    }
    if (line.taxCodeKey === null) error('line_missing_tax_code', `Line ${line.position}: no tax code chosen.`, line.position);
    if (line.tax !== 0 && line.taxCodeKey !== null && !line.paymentDifference && context.owedTaxCodes?.has(line.taxCodeKey) === true) {
      error(
        'line_tax_on_recipient_owed',
        `Line ${line.position}: with tax code ${line.taxCodeKey} the recipient owes the tax, but the line holds tax; if the document shows no VAT, set the tax to 0, and if it does show VAT, choose another tax code.`,
        line.position,
      );
    }
    if (line.taxCodeKey !== null && line.accountId !== null && context.deductionExclusion?.deductibleOwedCodes.has(line.taxCodeKey) === true && context.deductionExclusion.excludedCategories.has(line.accountId)) {
      warning(
        'owed_tax_deducted_on_excluded_category',
        `Line ${line.position}: tax code ${line.taxCodeKey} deducts the owed tax as input tax, but the category says input tax of such a purchase is not deducted; choose the code without deduction, unless this purchase is an exception (for example a light truck).`,
        line.position,
      );
    }
    if (line.net === 0 && !line.paymentDifference) error('line_zero_net', `Line ${line.position}: the net amount is zero.`, line.position);
    if (income) {
      const accountKind = line.accountId === null ? undefined : context.accountKinds?.get(line.accountId);
      if (accountKind !== undefined && accountKind !== 'income') {
        error('line_account_not_income', `Line ${line.position}: the category is ${accountKind}; a line of an income receipt needs an income category.`, line.position);
      }
      const taxDirection = line.taxCodeKey === null ? undefined : context.taxDirections?.get(line.taxCodeKey);
      if (taxDirection === 'input') {
        error('line_tax_code_not_output', `Line ${line.position}: tax code ${line.taxCodeKey} is for input tax; a line of an income receipt needs a code for output tax.`, line.position);
      }
      if (line.asset !== null) {
        error('asset_on_income_receipt', `Line ${line.position}: an income receipt cannot be capitalised as an asset.`, line.position);
      }
    }
    if (foreign && !income && line.tax !== 0) {
      error(
        'foreign_currency_tax_on_document',
        `Line ${line.position}: a document in ${receipt.currency} that shows tax cannot be booked yet; only documents without tax on them can (reverse charge, intra-community, tax-free).`,
        line.position,
      );
    }
    if (line.tax !== 0 && Math.sign(line.tax) !== Math.sign(line.net)) {
      error('line_sign_mismatch', `Line ${line.position}: net and tax must have the same sign.`, line.position);
    }
    if (receipt.kind === 'credit_note' && line.asset !== null) {
      error('asset_on_credit_note', `Line ${line.position}: a credit note cannot be capitalised. For an asset that went back to the supplier, record asset.dispose {kind: returned} and give this line the category for the book value of disposed assets.`, line.position);
    }
    if (receipt.kind === 'credit_note' && (line.net < 0 || line.tax < 0)) {
      error('credit_note_negative', `Line ${line.position}: enter the amounts of a credit note as the positive amounts credited; booking reverses them.`, line.position);
    }
  }

  for (const problem of paymentDifferenceProblems(receipt, receipt.lines, context.baseCurrency, context.taxedCodes)) error(problem.code, problem.message, problem.line);

  if (receipt.supplierName === null) warning('missing_supplier', 'The supplier is missing.');
  if (receipt.documentNumber === null && receipt.kind !== 'till_receipt') warning('missing_document_number', 'The document number is missing.');
  if (receipt.dueDate !== null && receipt.issueDate !== null && receipt.dueDate < receipt.issueDate) {
    warning('due_before_issue', 'The due date is before the issue date.');
  }

  // Found when the e-invoice was read (the own VAT id was known then); the person confirms that the document is meant for this organization.
  if (!income && receipt.extraction?.method === 'structured' && receipt.extraction.problems.some((problem) => problem.code === BUYER_NOT_ORGANIZATION)) {
    warning('buyer_not_organization', 'The e-invoice names another buyer VAT id than this organization has. Check that the document is meant for you.');
  }

  if ((context.possibleDuplicates ?? 0) > 0) {
    warning('possible_duplicate', 'Another receipt may be the same document (same supplier and number, or same date and amount); if it is, set this one aside.');
  }

  // The sums compare the document with its lines: a payment difference is not part of it.
  const tolerance = Math.max(ofDocument.length, 1) * TOLERANCE_PER_LINE;
  const sum = (pick: (line: ReceiptDetail['lines'][number]) => number) => ofDocument.reduce((total, line) => total + pick(line), 0);
  const lineNet = sum((line) => line.net);
  const lineTax = sum((line) => line.tax);
  // The document shows more tax than is deducted, a line has a code without tax, and what was paid is all there: the rest is part of the amount.
  const taxNotDeducted =
    !income &&
    receipt.grossTotal !== null &&
    Math.abs(receipt.grossTotal - (lineNet + lineTax)) <= tolerance &&
    receipt.taxTotal !== null &&
    Math.abs(receipt.taxTotal) - Math.abs(lineTax) > tolerance &&
    ofDocument.some((line) => line.taxCodeKey !== null && context.untaxedCodes?.has(line.taxCodeKey) === true);
  if (ofDocument.length > 0 && !taxNotDeducted) {
    if (receipt.netTotal !== null && Math.abs(receipt.netTotal - lineNet) > tolerance) {
      warning('net_total_differs', `The net total ${receipt.netTotal} differs from the sum of the lines ${lineNet} by more than ${tolerance} minor unit(s).`);
    }
    if (receipt.taxTotal !== null && Math.abs(receipt.taxTotal - lineTax) > tolerance) {
      warning('tax_total_differs', `The tax total ${receipt.taxTotal} differs from the sum of the lines ${lineTax} by more than ${tolerance} minor unit(s).`);
    }
    if (receipt.grossTotal !== null && Math.abs(receipt.grossTotal - (lineNet + lineTax)) > tolerance) {
      warning('gross_total_differs', `The gross total ${receipt.grossTotal} differs from net plus tax of the lines ${lineNet + lineTax} by more than ${tolerance} minor unit(s).`);
    }
  }
  return checks;
}
