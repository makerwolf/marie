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
 * A document in a foreign currency (ADR-0026) is booked in the base currency only, with two Euro amounts: the VAT side
 * (tax base and tax) converts every line net with `fx.vatRate`; the money side splits `fx.paidBase`, the amount that
 * really moved, over the lines in proportion to their net (largest remainder, so the shares add up exactly). The table
 * above holds with "net" meaning that share. Two cases are supported (every journal line carries the base currency, and
 * each category line also carries the line net in the document's currency (`original`), signed as the tax base):
 *
 * - An expense whose lines show no tax on the document (reverse charge, intra-community, or codes without tax).
 * - Income (ADR-0045, slice 3), with or without tax shown. `fx.paidBase` is what arrived for the whole document, tax
 *   included. The tax of a line is the tax shown on the document converted with `fx.vatRate` (0 for a code without
 *   tax); the income categories get `paidBase` minus all the tax, split over the lines in proportion to their net.
 *   D payment `paidBase`, C vat_payable the sum of the converted taxes, C categories the rest. A rest that is not
 *   positive, or a line whose share is 0, is refused. The warning `tax_differs_from_rate` compares in the document's
 *   currency. Reverse charge on income stays refused.
 *
 * Deductible means: the scheme may deduct input VAT and the tax code is
 * input-deductible. The deductibility cap of an account (`deductibleBp`, for
 * example meals) is a matter of the profit report and does not change a posting.
 */
import { DomainError, apportion, applyBasisPoints, convertToBase } from '@marie/core';
import type { TaxCode, TaxPointInput, TaxPointResult, VatBasis, VatScheme } from '@marie/country-api';
import { balancedPerCurrency } from './balance.js';
import type { Account, JournalLine } from './repository.js';

export type PaymentRole = 'bank' | 'cash' | 'private';
export type BookingKind = 'expense_paid' | 'income_received';

/** One line of the document as it stands on it. */
export interface BookingLine {
  /** The category (an expense or income account). */
  readonly accountId: string | undefined;
  readonly taxCodeKey: string;
  /** Net amount, minor units. */
  readonly net: number;
  /** Tax amount as shown on the document; 0 where the code has no tax. Ignored for reverse charge, where the document shows none. */
  readonly tax: number;
  /**
   * A purchase that is capitalised (ADR-0028): the cost (net plus any input tax that is not deductible) is posted to the system
   * account `fixed_assets` instead of the category, which then need not be given; the tax fields stay on the line, so the VAT
   * return sees it as before. Paid expenses only.
   */
  readonly capitalise?: boolean | undefined;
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
  /**
   * Required when `currency` is not the base currency (ADR-0026), and only then. `vatRate`: units of the document's
   * currency for 1 unit of the base currency, as a decimal string; it converts the tax base. `paidBase`: the positive
   * amount of the base currency that moved for the whole document, minor units.
   */
  readonly fx?: { readonly vatRate: string; readonly paidBase: number } | undefined;
}

export interface PostingContext {
  /** Currency of the organization; the ledger is kept in it. */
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
  /** One per booking line, in order (they are also the first lines of `lines`): whether its input tax was deductible. */
  readonly categories: ReadonlyArray<{ readonly inputTaxDeductible: boolean }>;
  readonly warnings: readonly PostingWarning[];
}

export type PostingErrorCode =
  | 'foreign_currency_unsupported'
  | 'foreign_currency_tax_on_document'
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
  const foreign = event.currency !== context.baseCurrency;
  if (foreign && event.fx === undefined) {
    throw new PostingError('foreign_currency_unsupported', `Foreign currency not supported here (${event.currency}, the organization books in ${context.baseCurrency}); only a document with the amounts in ${context.baseCurrency} that moved is.`);
  }
  if (!foreign && event.fx !== undefined) {
    throw new PostingError('invalid_amount', `The conversion data is for a foreign currency; the document is in ${event.currency}, the currency of the organization.`);
  }
  if (event.lines.length === 0) throw new PostingError('no_lines', 'A booking needs at least one line.');
  const base = context.baseCurrency;
  // The money side of a foreign-currency document: what moved, split over the lines in proportion to their net.
  let shares: number[] | undefined;
  let vatRate = '';
  if (foreign && event.fx !== undefined) {
    vatRate = event.fx.vatRate;
    if (!Number.isSafeInteger(event.fx.paidBase) || event.fx.paidBase <= 0) {
      throw new PostingError('invalid_amount', 'The amount that moved (paidBase) must be a positive integer in minor units of the base currency.');
    }
    if (event.lines.some((line) => !Number.isSafeInteger(line.net) || line.net === 0)) {
      throw new PostingError('invalid_amount', 'Net must be a non-zero integer, in minor units.');
    }
    if (new Set(event.lines.map((line) => Math.sign(line.net))).size > 1) {
      throw new PostingError('inconsistent_signs', 'The lines of a document in a foreign currency must all be positive or all negative.');
    }
    try {
      convertToBase(1, event.currency, base, vatRate);
    } catch (error) {
      throw new PostingError('invalid_amount', error instanceof Error ? error.message : 'Invalid rate.');
    }
    if (event.kind === 'expense_paid') {
      shares = apportion(event.fx.paidBase, event.lines.map((line) => Math.abs(line.net)));
    } else {
      // Income: the tax shown on the document comes out of what arrived; the income categories share the rest.
      if (event.lines.some((line) => !Number.isSafeInteger(line.tax))) {
        throw new PostingError('invalid_amount', 'Tax must be an integer, in minor units.');
      }
      const taxTotal = event.lines.reduce((total, line) => total + Math.abs(convertToBase(line.tax, event.currency, base, vatRate)), 0);
      const rest = event.fx.paidBase - taxTotal;
      if (rest <= 0) {
        throw new PostingError(
          'invalid_amount',
          `The amount that arrived (${event.fx.paidBase}) is not more than the tax of the document converted to ${base} (${taxTotal}); check the amount, the rate and the tax.`,
        );
      }
      shares = apportion(rest, event.lines.map((line) => Math.abs(line.net)));
    }
  }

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
  const categories: Array<{ inputTaxDeductible: boolean }> = [];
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
    if (line.capitalise === true && !expense) throw new PostingError('wrong_category_kind', `${at}: only a purchase can be capitalised.`);
    const account = line.capitalise === true ? role('fixed_assets') : context.accounts.find((candidate) => candidate.id === line.accountId);
    if (account === undefined) throw new PostingError('unknown_account', `${at}: no account ${line.accountId}.`);
    if (line.capitalise !== true && account.kind !== (expense ? 'expense' : 'income')) {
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
    if (foreign && expense && (line.tax !== 0 || (!reverse && code.category === 'taxable' && code.rate !== 0))) {
      throw new PostingError(
        'foreign_currency_tax_on_document',
        `${at}: a document in ${event.currency} that shows tax (or whose tax code ${code.key} charges tax) is not supported yet; only reverse-charge, intra-community and tax-free lines are.`,
      );
    }
    if (!reverse && line.tax !== 0 && (code.category !== 'taxable' || code.rate === 0)) {
      throw new PostingError('tax_not_allowed', `${at}: tax code ${code.key} carries no tax, but the line shows ${line.tax}.`);
    }

    // The VAT side works on the base-currency value of the line net; the money side on its share of what was paid.
    const vatBase = foreign ? convertToBase(line.net, event.currency, base, vatRate) : line.net;
    const money = shares === undefined ? line.net : Math.sign(line.net) * (shares[index] as number);
    if (money === 0) {
      throw new PostingError('invalid_amount', `${at}: the line is too small to carry a share of the amount that moved.`);
    }
    // Income in a foreign currency: the tax shown on the document, converted; the comparison with the rate is in the document's currency.
    const incomeForeign = foreign && !expense;
    const expected = applyBasisPoints(incomeForeign ? line.net : vatBase, code.rate);
    // Under reverse charge the document shows no tax: the tax is computed. Otherwise the document's tax stands.
    const tax = reverse ? expected : incomeForeign ? convertToBase(line.tax, event.currency, base, vatRate) : line.tax;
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
      amount: sign * (expense && !deductible ? money + tax : money),
      currency: base,
      tax: { code: code.key, rateBp: code.rate, baseAmount: vatBase, amount: tax, pointDate: point.date },
      ...(foreign && { original: { amount: line.net, currency: event.currency } }),
    });
    categories.push({ inputTaxDeductible: deductible });
    if (expense) {
      if (deductible) inputVat += tax;
      if (reverse) owedVat += tax;
      paid += reverse ? money : money + tax;
    } else {
      owedVat += tax;
      paid += money + tax;
    }
  });

  const lines: JournalLine[] = [...categoryLines];
  const push = (accountId: string, amount: number) => {
    if (amount !== 0) lines.push({ accountId, amount, currency: base });
  };
  if (inputVat !== 0) push(role('vat_input').id, inputVat);
  if (owedVat !== 0) push(role('vat_payable').id, -owedVat);
  push(paymentAccount(event).id, expense ? -paid : paid);

  if (!balancedPerCurrency(lines)) throw new Error('Posting policy produced an unbalanced entry; this is a bug.');
  return { entryDate: event.paymentDate, description: event.description, lines, categories, warnings };
}
