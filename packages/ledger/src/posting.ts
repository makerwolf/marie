/**
 * Posting policy `cash_basis` (docs/DATA_MODEL.md 8, "Posting policies"): turns
 * "money was paid for an expense" or "money was received for income" into the
 * lines of one balanced journal entry. A pure function: no I/O, no clock, no
 * country knowledge. What a country decides arrives as data (the VAT scheme,
 * the tax codes valid on the date) or as a function (`taxPointDate`) through
 * the context.
 *
 * VAT is always posted on accounts of its own, whatever the profit calculation
 * treats as gross or net: the net presentation of the profit is a report that
 * leaves the VAT accounts out, and the gross presentation puts the VAT back
 * into income and expenses. Every category line therefore carries code, rate,
 * net base, tax and tax point, so both views can be computed
 * (docs/REQUIREMENTS_AT.md 2.3). The VAT account lines carry no tax fields, so
 * no amount is counted twice by a VAT return.
 *
 * Sign conventions: line amounts are signed minor units (debit positive). The
 * tax fields of a line are signed as on the document: a normal document has
 * positive base and tax for income and expenses alike, a credit note negative
 * ones; a reversal negates them together with the line.
 *
 * Postings (D debit, C credit; `tax` is the VAT of the document line):
 *
 * | Case                                              | Lines                                                                   |
 * |---------------------------------------------------|-------------------------------------------------------------------------|
 * | expense, VAT deductible                           | D category net, D vat_input tax, C payment net + tax                    |
 * | expense, VAT not deductible                       | D category net + tax, C payment net + tax                               |
 * | expense, reverse charge / intra-community, deductible | D category net, D vat_input tax, C vat_payable tax, C payment net  |
 * | same, not deductible                              | D category net + tax, C vat_payable tax, C payment net                  |
 * | income, taxable                                   | D payment net + tax, C category net, C vat_payable tax                  |
 * | income, no VAT (zero rate, exempt, outside scope) | D payment net, C category net                                           |
 *
 * Deductible means: the scheme may deduct input VAT and the tax code is
 * input-deductible. The deductibility cap of an account (`deductibleBp`, for
 * example meals) is a matter of the profit report and does not change a posting.
 */
import { DomainError, applyBasisPoints } from '@marie/core';
import type { TaxCode, TaxPointInput, TaxPointResult, VatBasis, VatScheme } from '@marie/country-api';
import { balancedPerCurrency } from './balance.js';
import type { Account, JournalLine } from './repository.js';

export type PaymentRole = 'bank' | 'cash' | 'private';
export type BookingKind = 'expense_paid' | 'income_received';

/** One line of the document as it stands on it. */
export interface BookingLine {
  /** The category (an expense or income account). */
  readonly accountId: string;
  readonly taxCodeKey: string;
  /** Net amount, minor units. */
  readonly net: number;
  /** Tax amount as shown on the document; 0 where the code has no tax. Ignored for reverse charge, where the document shows none. */
  readonly tax: number;
}

export interface BookingEvent {
  readonly kind: BookingKind;
  /** The day the money moved; also the date of the entry. */
  readonly paymentDate: string;
  /** Date of the supply (or the end of the service period), if known. */
  readonly supplyDate?: string | undefined;
  /** Date of the invoice or credit note, if known. The input-tax side needs it for the tax point (ADR-0021). */
  readonly invoiceDate?: string | undefined;
  /** Which system account the money moved on. */
  readonly paymentRole: PaymentRole;
  /**
   * The account the money moved on, when it is not the one the role names (a second bank account). It must be an
   * active asset account; the role is then only what the caller said it was.
   */
  readonly paymentAccountId?: string | undefined;
  readonly currency: string;
  readonly description: string;
  readonly lines: readonly BookingLine[];
}

export interface PostingContext {
  /** Currency of the organization; the only one supported for now. */
  readonly baseCurrency: string;
  /** All accounts of the organization (archived ones included); system roles are found here. */
  readonly accounts: readonly Account[];
  /** The scheme of the tax profile period valid on the payment date. */
  readonly scheme: VatScheme;
  readonly vatBasis: VatBasis;
  /** Tax codes valid on the date the booking relies on. */
  readonly taxCodes: readonly TaxCode[];
  taxPointDate(input: TaxPointInput): TaxPointResult;
}

export type PostingWarningCode = 'tax_differs_from_rate' | 'tax_point_assumed' | 'rate_date_assumed';

/** Something the user should look at; never blocks the booking. */
export interface PostingWarning {
  readonly code: PostingWarningCode;
  readonly lineIndex: number;
  readonly message: string;
}

export interface PostingResult {
  readonly entryDate: string;
  readonly description: string;
  readonly lines: readonly JournalLine[];
  readonly warnings: readonly PostingWarning[];
}

export type PostingErrorCode =
  | 'foreign_currency_unsupported'
  | 'no_lines'
  | 'invalid_amount'
  | 'inconsistent_signs'
  | 'unknown_account'
  | 'invalid_payment_account'
  | 'wrong_category_kind'
  | 'tax_code_not_valid'
  | 'wrong_direction'
  | 'scheme_does_not_charge_vat'
  | 'tax_not_allowed'
  | 'reverse_charge_on_income'
  | 'missing_system_account'
  | 'no_tax_profile'
  | 'unknown_scheme'
  | 'unsupported_profit_method'
  | 'not_supported_yet'
  | 'outside_knowledge';

/** The booking cannot be turned into an entry. Nothing is stored. */
export class PostingError extends DomainError<PostingErrorCode> {
  constructor(code: PostingErrorCode, message: string) {
    super(code, message);
    this.name = 'PostingError';
  }
}

/** A difference of one minor unit per line is rounding; more is reported. */
const TAX_TOLERANCE = 1;

const isReverse = (code: TaxCode): boolean => code.category === 'reverse_charge' || code.category === 'intra_community';

export function postCashBasis(event: BookingEvent, context: PostingContext): PostingResult {
  if (event.currency !== context.baseCurrency) {
    throw new PostingError('foreign_currency_unsupported', `Foreign currency not supported yet (${event.currency}, the organization books in ${context.baseCurrency}).`);
  }
  if (event.lines.length === 0) throw new PostingError('no_lines', 'A booking needs at least one line.');

  const expense = event.kind === 'expense_paid';
  const role = (name: string): Account => {
    const account = context.accounts.find((candidate) => candidate.systemRole === name);
    if (account === undefined) throw new PostingError('missing_system_account', `The organization has no account with the system role "${name}".`);
    return account;
  };

  const paymentAccount = (given: BookingEvent): Account => {
    if (given.paymentAccountId === undefined) return role(given.paymentRole);
    const account = context.accounts.find((candidate) => candidate.id === given.paymentAccountId);
    if (account === undefined) throw new PostingError('unknown_account', `No payment account ${given.paymentAccountId}.`);
    if (account.kind !== 'asset' || !account.active) {
      throw new PostingError('invalid_payment_account', `The payment account ${account.key} must be an active asset account.`);
    }
    return account;
  };

  const warnings: PostingWarning[] = [];
  const categoryLines: JournalLine[] = [];
  let inputVat = 0;
  let owedVat = 0;
  let paid = 0;

  event.lines.forEach((line, index) => {
    const at = `Line ${index + 1}`;
    if (!Number.isSafeInteger(line.net) || !Number.isSafeInteger(line.tax) || line.net === 0) {
      throw new PostingError('invalid_amount', `${at}: net must be a non-zero integer and tax an integer, in minor units.`);
    }
    if (line.tax !== 0 && Math.sign(line.tax) !== Math.sign(line.net)) {
      throw new PostingError('inconsistent_signs', `${at}: net and tax must have the same sign.`);
    }
    const account = context.accounts.find((candidate) => candidate.id === line.accountId);
    if (account === undefined) throw new PostingError('unknown_account', `${at}: no account ${line.accountId}.`);
    if (account.kind !== (expense ? 'expense' : 'income')) {
      throw new PostingError('wrong_category_kind', `${at}: account ${account.key} is ${account.kind}, expected ${expense ? 'expense' : 'income'}.`);
    }
    const code = context.taxCodes.find((candidate) => candidate.key === line.taxCodeKey);
    if (code === undefined) {
      throw new PostingError('tax_code_not_valid', `${at}: tax code ${line.taxCodeKey} is not valid on the date of this booking.`);
    }
    if (code.direction !== 'both' && code.direction !== (expense ? 'input' : 'output')) {
      throw new PostingError('wrong_direction', `${at}: tax code ${code.key} is for ${code.direction} tax and does not fit ${expense ? 'an expense' : 'income'}.`);
    }
    const reverse = isReverse(code);
    if (reverse && !expense) {
      throw new PostingError('reverse_charge_on_income', `${at}: tax code ${code.key} applies to purchases only.`);
    }
    if (!expense && code.category === 'taxable' && !context.scheme.chargesVat) {
      throw new PostingError('scheme_does_not_charge_vat', `${at}: scheme ${context.scheme.key} does not charge VAT; ${code.key} is a taxable code.`);
    }
    if (!reverse && line.tax !== 0 && (code.category !== 'taxable' || code.rate === 0)) {
      throw new PostingError('tax_not_allowed', `${at}: tax code ${code.key} carries no tax, but the line shows ${line.tax}.`);
    }

    const expected = applyBasisPoints(line.net, code.rate);
    // Under reverse charge the document shows no tax: the tax is computed. Otherwise the document's tax stands.
    const tax = reverse ? expected : line.tax;
    if ((!reverse || line.tax !== 0) && Math.abs(line.tax - expected) > TAX_TOLERANCE) {
      warnings.push({
        code: 'tax_differs_from_rate',
        lineIndex: index,
        message: `${at}: tax ${line.tax} differs from ${code.rate / 100} % of ${line.net} (${expected}) by more than 1 minor unit.`,
      });
    }

    const point = context.taxPointDate({
      category: code.category,
      vatBasis: context.vatBasis,
      side: expense ? 'input' : 'output',
      paymentDate: event.paymentDate,
      ...(event.supplyDate !== undefined && { supplyDate: event.supplyDate }),
      ...(event.invoiceDate !== undefined && { invoiceDate: event.invoiceDate }),
      ...(line.net < 0 && { considerationChange: true }),
    });
    if (point.assumed) {
      const names = (point.missing ?? []).map((m) => (m === 'supply_date' ? 'the date of the supply' : 'the date of the invoice'));
      const need = names.length > 0 ? names.join(' and ') : 'the dates of the document';
      warnings.push({
        code: 'tax_point_assumed',
        lineIndex: index,
        message: `${at}: the tax point is assumed to be ${point.date}; give ${need} to get it right.`,
      });
    }

    const deductible = expense && context.scheme.mayDeductInputVat && (code.inputDeductible ?? true);
    const sign = expense ? 1 : -1;
    categoryLines.push({
      accountId: account.id,
      amount: sign * (expense && !deductible ? line.net + tax : line.net),
      currency: event.currency,
      tax: { code: code.key, rateBp: code.rate, baseAmount: line.net, amount: tax, pointDate: point.date },
    });
    if (expense) {
      if (deductible) inputVat += tax;
      if (reverse) owedVat += tax;
      paid += reverse ? line.net : line.net + tax;
    } else {
      owedVat += tax;
      paid += line.net + tax;
    }
  });

  const lines: JournalLine[] = [...categoryLines];
  const push = (accountId: string, amount: number) => {
    if (amount !== 0) lines.push({ accountId, amount, currency: event.currency });
  };
  if (inputVat !== 0) push(role('vat_input').id, inputVat);
  if (owedVat !== 0) push(role('vat_payable').id, -owedVat);
  push(paymentAccount(event).id, expense ? -paid : paid);

  if (!balancedPerCurrency(lines)) throw new Error('Posting policy produced an unbalanced entry; this is a bug.');
  return { entryDate: event.paymentDate, description: event.description, lines, warnings };
}
