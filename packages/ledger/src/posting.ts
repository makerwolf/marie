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
 * A private share (ADR-0051, `BookingLine.privateShareBp`, expenses only) splits a line when it is booked. With p the share in basis
 * points, the business part is round(net x (10000 - p) / 10000) (half away from zero), likewise its tax; the private part is the rest of the
 * line's gross, so the parts add up exactly. The category line carries the business part only (its tax fields too, so the VAT return deducts
 * the business tax only and the profit report shows the business part) and one debit line per document line goes to the system account `private`
 * with the purpose `private_share` and no tax fields. A line that is all private (10000) has no category line and no input tax. Not
 * supported, and refused: a line with an asset choice, income, and tax owed as the recipient (reverse charge, intra-community acquisition):
 * the tax owed is that of the whole supply while the tax fields of the category line would carry the business part only, so the VAT return
 * and the VAT accounts would disagree.
 *
 * Tax owed as the recipient of a purchase that is not paid yet (ADR-0070) is booked on its own, at the tax point (`postOwedTax`):
 *
 * | Case                      | Lines                                                  |
 * |---------------------------|--------------------------------------------------------|
 * | owed tax, deductible      | C vat_payable tax (tax fields), D vat_input tax        |
 * | owed tax, not deductible  | C vat_payable tax (tax fields), D owed_tax tax         |
 *
 * The two lines of a document line stand next to each other. The payment booking of such a line (`BookingLine.owedTaxBooked`) then
 * carries the net on the category and the payment, without tax fields: the figures of the return come from the first entry alone.
 * Tax that could not be deducted waited on the system account `owed_tax` until now and becomes an expense with the payment
 * (`BookingLine.owedTaxWaiting`): D category tax, C owed_tax tax, again next to each other, by which the annual report knows the
 * part of a category that is such tax. Cash-basis profit counts nothing before it is paid (in Austria § 19 Abs 2 EStG).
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
  /** Tax amount as shown on the document; 0 where the code has no tax, and for reverse charge and intra-community, where the document shows none (else refused). */
  readonly tax: number;
  /**
   * A purchase that is capitalised (ADR-0028): the cost (net plus any input tax that is not deductible) is posted to the system
   * account `fixed_assets` instead of the category, which then need not be given; the tax fields stay on the line, so the VAT
   * return sees it as before. Paid expenses only.
   */
  readonly capitalise?: boolean | undefined;
  /** The private part of the line in basis points, 0 to 10000 (ADR-0051); default 0. Expenses only; see the policy above. */
  readonly privateShareBp?: number | undefined;
  /**
   * The tax of this purchase was booked already (ADR-0070): the category gets the net that was paid, without tax fields and without
   * VAT lines. Only for a code under which the recipient owes the tax.
   */
  readonly owedTaxBooked?: boolean | undefined;
  /** With `owedTaxBooked`: what waits on the account `owed_tax` for this line (`owedTaxWaiting`), signed as the tax; default 0. */
  readonly owedTaxWaiting?: number | undefined;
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
  readonly categories: ReadonlyArray<{
    readonly inputTaxDeductible: boolean;
    /**
     * What the whole line cost in the base currency, before a private share is taken off: the net, plus the tax where it is not
     * deductible. The low-value limit is compared with it (EStR Rz 3894: private use does not reduce the cost).
     */
    readonly cost: number;
    /** Index in `lines` of the category line of this booking line; undefined when the whole line is private (no category line). */
    readonly lineIndex: number | undefined;
    /** Index in `lines` of the private-share line of this booking line; undefined without a private part. */
    readonly privateLineIndex: number | undefined;
    /** The rate of the tax code of the line, basis points. */
    readonly rateBp: number;
    /** The tax point the booking gives the line (also where its tax was booked before and the line carries no tax fields). */
    readonly taxPointDate: string;
  }>;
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
  | 'tax_on_recipient_owed'
  | 'owed_tax_not_owed_code'
  | 'owed_tax_on_asset_without_deduction'
  | 'owed_tax_nothing_to_book'
  | 'private_share_on_income'
  | 'private_share_not_supported_for_asset'
  | 'private_share_not_supported_for_tax_code'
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

/** Whether the recipient owes the tax of a purchase under this code (reverse charge, intra-community acquisition). */
export const isOwedTaxCode = isReverse;

const mayDeduct = (scheme: VatScheme, code: TaxCode): boolean => scheme.mayDeductInputVat && (code.inputDeductible ?? true);

interface TaxPointSource {
  readonly paymentDate: string;
  readonly supplyDate?: string | undefined;
  readonly invoiceDate?: string | undefined;
}

function taxPointOf(
  taxPointDate: PostingContext['taxPointDate'],
  dates: TaxPointSource,
  code: TaxCode,
  side: 'input' | 'output',
  vatBasis: VatBasis,
  net: number,
): TaxPointResult {
  return taxPointDate({
    category: code.category,
    vatBasis,
    side,
    paymentDate: dates.paymentDate,
    ...(dates.supplyDate !== undefined && { supplyDate: dates.supplyDate }),
    ...(dates.invoiceDate !== undefined && { invoiceDate: dates.invoiceDate }),
    ...(net < 0 && { considerationChange: true }),
  });
}

function assumedPointWarning(point: TaxPointResult, index: number): PostingWarning {
  const names = (point.missing ?? []).map((m) => (m === 'supply_date' ? 'the date of the supply' : 'the date of the invoice'));
  const need = names.length > 0 ? names.join(' and ') : 'the dates of the document';
  return { code: 'tax_point_assumed', lineIndex: index, message: `Line ${index + 1}: the tax point is assumed to be ${point.date}; give ${need} to get it right.` };
}

export interface OwedTaxFigures {
  /** The net of the line in the base currency: the tax base. */
  readonly base: number;
  readonly tax: number;
  readonly point: TaxPointResult;
}

/**
 * What an unpaid purchase owes for one line with an owed code. `vatRate` converts a document in a foreign currency (units of its
 * currency for 1 unit of the base currency). `paymentDate` stands for the payment that has not happened: give the later of the date
 * of the supply and of the invoice.
 */
export function owedTaxOfLine(
  line: Pick<BookingLine, 'net'>,
  code: TaxCode,
  document: TaxPointSource & { readonly currency: string; readonly vatRate?: string | undefined },
  context: Pick<PostingContext, 'baseCurrency' | 'vatBasis' | 'taxPointDate'>,
): OwedTaxFigures {
  const base = document.currency === context.baseCurrency ? line.net : convertToBase(line.net, document.currency, context.baseCurrency, document.vatRate ?? '');
  return { base, tax: applyBasisPoints(base, code.rate), point: taxPointOf(context.taxPointDate, document, code, 'input', context.vatBasis, line.net) };
}

export interface OwedTaxEvent extends TaxPointSource {
  readonly currency: string;
  /** Required for a foreign currency, refused otherwise. */
  readonly vatRate?: string | undefined;
  readonly description: string;
  /** The lines of the document; only those with an owed code are booked. */
  readonly lines: readonly BookingLine[];
}

export interface OwedTaxPosting {
  /** The tax point (the latest, if the lines have several). */
  readonly entryDate: string;
  readonly description: string;
  readonly lines: readonly JournalLine[];
  readonly warnings: readonly PostingWarning[];
}

/** The entry that books the tax an unpaid purchase owes (ADR-0070): no expense of the net, no payment. */
export function postOwedTax(event: OwedTaxEvent, context: PostingContext): OwedTaxPosting {
  const base = context.baseCurrency;
  const foreign = event.currency !== base;
  if (foreign !== (event.vatRate !== undefined)) {
    throw new PostingError('invalid_amount', `A rate is needed exactly for a document in a foreign currency (${event.currency}, the organization books in ${base}).`);
  }
  const role = (name: string): Account => {
    const account = context.accounts.find((candidate) => candidate.systemRole === name);
    if (account === undefined) throw new PostingError('missing_system_account', `The organization has no account with the system role "${name}".`);
    return account;
  };
  const lines: JournalLine[] = [];
  const warnings: PostingWarning[] = [];
  let entryDate: string | undefined;
  event.lines.forEach((line, index) => {
    const at = `Line ${index + 1}`;
    const code = context.taxCodes.find((candidate) => candidate.key === line.taxCodeKey);
    if (code === undefined) throw new PostingError('tax_code_not_valid', `${at}: tax code ${line.taxCodeKey} is not valid on the date of this booking.`);
    if (!isReverse(code)) return;
    if (code.direction !== 'both' && code.direction !== 'input') throw new PostingError('wrong_direction', `${at}: tax code ${code.key} is for ${code.direction} tax and does not fit an expense.`);
    if (!Number.isSafeInteger(line.net) || line.net === 0) throw new PostingError('invalid_amount', `${at}: net must be a non-zero integer, in minor units.`);
    if (line.tax !== 0) throw new PostingError('tax_on_recipient_owed', `${at}: with tax code ${code.key} the recipient owes the tax, so the line must give tax 0.`);
    if ((line.privateShareBp ?? 0) > 0) throw new PostingError('private_share_not_supported_for_tax_code', `${at}: a private share on tax code ${code.key} is not supported.`);
    const deductible = mayDeduct(context.scheme, code);
    if (line.capitalise === true && !deductible) {
      throw new PostingError('owed_tax_on_asset_without_deduction', `${at}: the tax of an asset without input-tax deduction belongs to its cost; book the receipt when it is paid.`);
    }
    const figures = owedTaxOfLine(line, code, event, context);
    // A tax that rounds to 0 has no amount to hang its figures on (a journal line cannot be 0).
    if (figures.tax === 0) return;
    if (figures.point.assumed) warnings.push(assumedPointWarning(figures.point, index));
    if (entryDate === undefined || figures.point.date > entryDate) entryDate = figures.point.date;
    lines.push({
      accountId: role('vat_payable').id,
      amount: -figures.tax,
      currency: base,
      tax: { code: code.key, rateBp: code.rate, baseAmount: figures.base, amount: figures.tax, pointDate: figures.point.date },
      ...(foreign && { original: { amount: line.net, currency: event.currency } }),
    });
    // One line per line of the document, never a sum: lines with opposite signs could add up to 0, and the return reads from the line on
    // `vat_input` that the tax was deducted.
    lines.push({ accountId: role(deductible ? 'vat_input' : 'owed_tax').id, amount: figures.tax, currency: base });
  });
  if (entryDate === undefined) throw new PostingError('owed_tax_nothing_to_book', 'No line of this document owes a tax that could be booked.');
  if (!balancedPerCurrency(lines)) throw new Error('Posting policy produced an unbalanced entry; this is a bug.');
  return { entryDate, description: event.description, lines, warnings };
}

/**
 * What the entry of the tax (`postOwedTax`) left waiting on the account `owed_tax`, per line of the document. An entry made before that
 * account existed has the tax on the category already: 0. `lines` are the lines the entry was made from (the receipt is frozen since).
 */
export function owedTaxWaiting(entry: readonly JournalLine[], accountId: string | undefined, lines: readonly Pick<BookingLine, 'taxCodeKey' | 'net'>[]): readonly number[] {
  let at = 0;
  return lines.map((line) => {
    // The lines come in the order of the document; one whose tax rounded to 0 has none.
    const owed = entry[at];
    if (owed?.tax === undefined || owed.tax.code !== line.taxCodeKey || (owed.original?.amount ?? owed.tax.baseAmount) !== line.net) return 0;
    const other = entry[at + 1];
    at += 1;
    if (other === undefined || other.tax !== undefined) return 0;
    at += 1;
    return other.accountId === accountId ? other.amount : 0;
  });
}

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
  const privateLines: JournalLine[] = [];
  const waitingLines: JournalLine[] = [];
  const categories: Array<{ rateBp: number; taxPointDate: string; inputTaxDeductible: boolean; cost: number; categoryIndex: number | undefined; privateIndex: number | undefined }> = [];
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
    const share = line.privateShareBp ?? 0;
    if (!Number.isSafeInteger(share) || share < 0 || share > 10_000) {
      throw new PostingError('invalid_amount', `${at}: the private share must be a whole number of basis points from 0 to 10000.`);
    }
    if (share > 0 && !expense) throw new PostingError('private_share_on_income', `${at}: income has no private share.`);
    if (share > 0 && line.capitalise === true) {
      throw new PostingError('private_share_not_supported_for_asset', `${at}: the private use of a capitalised asset is not supported (Q-56); a line has either an asset choice or a private share.`);
    }
    const allPrivate = share === 10_000;
    const account = line.capitalise === true ? role('fixed_assets') : context.accounts.find((candidate) => candidate.id === line.accountId);
    if (account === undefined && !allPrivate) throw new PostingError('unknown_account', `${at}: no account ${line.accountId}.`);
    if (account !== undefined && line.capitalise !== true && account.kind !== (expense ? 'expense' : 'income')) {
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
    const booked = line.owedTaxBooked === true;
    if (booked && !reverse) throw new PostingError('owed_tax_not_owed_code', `${at}: the tax of this line was booked before, but tax code ${code.key} is not one under which the recipient owes it.`);
    const waiting = line.owedTaxWaiting ?? 0;
    if (!Number.isSafeInteger(waiting) || (waiting !== 0 && !booked)) throw new PostingError('invalid_amount', `${at}: tax that waits on the account of owed tax needs the entry that booked it.`);
    if (share > 0 && reverse) {
      throw new PostingError(
        'private_share_not_supported_for_tax_code',
        `${at}: a private share on tax code ${code.key} is not supported: the tax owed as the recipient is that of the whole supply, the input tax only that of the business part.`,
      );
    }
    if (reverse && !expense) {
      throw new PostingError('reverse_charge_on_income', `${at}: tax code ${code.key} applies to purchases only.`);
    }
    if (reverse && line.tax !== 0) {
      // The owed tax is computed from the rate; tax on the line would take it out of the amount that was paid.
      throw new PostingError(
        'tax_on_recipient_owed',
        `${at}: with tax code ${code.key} the recipient owes the tax, so the line must give tax 0 (the owed VAT is computed); if the document does show VAT, choose another tax code.`,
      );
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
    if (!reverse && Math.abs(line.tax - expected) > TAX_TOLERANCE) {
      warnings.push({
        code: 'tax_differs_from_rate',
        lineIndex: index,
        message: `${at}: tax ${line.tax} differs from ${code.rate / 100} % of ${line.net} (${expected}) by more than 1 minor unit.`,
      });
    }

    const point = taxPointOf(context.taxPointDate, event, code, expense ? 'input' : 'output', context.vatBasis, line.net);
    // Where the tax was booked before, its tax point was said then.
    if (point.assumed && !booked) warnings.push(assumedPointWarning(point, index));

    const deductible = expense && mayDeduct(context.scheme, code);
    if (booked && line.capitalise === true && !deductible) {
      throw new PostingError('owed_tax_on_asset_without_deduction', `${at}: the tax of an asset without input-tax deduction belongs to its cost; reverse the entry of the tax first.`);
    }
    const sign = expense ? 1 : -1;
    // The business part of the line (ADR-0051): everything below works on it; the rest goes to the private account.
    const keep = 10_000 - share;
    const part = (amount: number): number => (share === 0 ? amount : applyBasisPoints(amount, keep));
    const moneyB = part(money);
    const taxB = part(tax);
    const privateAmount = money + tax - (moneyB + taxB);
    let categoryIndex: number | undefined;
    let privateIndex: number | undefined;
    // Booked before: the tax is in the entry of the tax; here what was paid and, on lines of its own below, the tax that waited for it.
    const categoryAmount = sign * (expense && !deductible && !booked ? moneyB + taxB : moneyB);
    if (categoryAmount === 0 && taxB !== 0) {
      throw new PostingError('invalid_amount', `${at}: the business part of the line is too small to split (its tax would have no amount to hang on).`);
    }
    if (categoryAmount !== 0 && foreign && part(line.net) === 0) {
      throw new PostingError('invalid_amount', `${at}: the business part of the line is too small to split: its amount in ${event.currency} would be 0 while the line still carries an amount in the ledger currency.`);
    }
    if (categoryAmount !== 0) {
      categoryIndex = categoryLines.length;
      categoryLines.push({
        accountId: (account as Account).id,
        amount: categoryAmount,
        currency: base,
        ...(!booked && { tax: { code: code.key, rateBp: code.rate, baseAmount: part(vatBase), amount: taxB, pointDate: point.date } }),
        ...(foreign && { original: { amount: part(line.net), currency: event.currency } }),
      });
    }
    if (waiting !== 0) {
      waitingLines.push({ accountId: (account as Account).id, amount: waiting, currency: base }, { accountId: role('owed_tax').id, amount: -waiting, currency: base });
    }
    if (privateAmount !== 0) {
      privateIndex = privateLines.length;
      privateLines.push({ accountId: role('private').id, amount: privateAmount, currency: base, purpose: 'private_share' });
    }
    categories.push({ rateBp: code.rate, taxPointDate: point.date, inputTaxDeductible: deductible, cost: expense && !deductible ? money + tax : money, categoryIndex, privateIndex });
    if (expense) {
      if (deductible && !booked) inputVat += taxB;
      if (reverse && !booked) owedVat += tax;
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
  lines.push(...waitingLines);
  const privateStart = lines.length;
  lines.push(...privateLines);
  push(paymentAccount(event).id, expense ? -paid : paid);

  if (!balancedPerCurrency(lines)) throw new Error('Posting policy produced an unbalanced entry; this is a bug.');
  return {
    entryDate: event.paymentDate,
    description: event.description,
    lines,
    categories: categories.map((category) => ({
      inputTaxDeductible: category.inputTaxDeductible,
      cost: category.cost,
      rateBp: category.rateBp,
      taxPointDate: category.taxPointDate,
      lineIndex: category.categoryIndex,
      privateLineIndex: category.privateIndex === undefined ? undefined : privateStart + category.privateIndex,
    })),
    warnings,
  };
}
