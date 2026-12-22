/**
 * Booking commands: record an expense that was paid or income that was
 * received as a draft journal entry with the VAT lines the organization's tax
 * profile calls for (posting policy `cash_basis`, see `posting.ts`).
 *
 * The commands resolve the organization's country module through the
 * `CountryRegistry` and its tax profile period on the payment date; the tax
 * codes are those of the date the module's `tax.rateDate` names (the supply
 * date where the country ties rates to it); they
 * contain no country rule themselves. Posting stays `journal.post`, which
 * agents need a human confirmation for.
 */
import { defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { NotSupportedYetError, OutsideKnowledgeError } from '@marie/country-api';
import { z } from 'zod';
import { entryOutput } from './commands.js';
import { PostingError, postCashBasis, postOwedTax, type BookingEvent, type BookingKind, type OwedTaxEvent, type OwedTaxPosting, type PostingContext, type PostingResult } from './posting.js';
import { resolveBankAccount } from './bank-account.js';
import { LEDGER_STORE, TAX_PROFILE_STORE } from './repository.js';
import { organizationOf } from './tax-profile.js';

const isoDate = z.iso.date();

/**
 * How far before the payment date a supply is plausibly dated when the caller
 * gives none. Heuristic: a missing supply date is only worth a warning when the
 * line's tax code is not the same (offered, same rate) a month before payment.
 */
const SUPPLY_LOOKBACK_MONTHS = 1;

function monthsBefore(date: string, months: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(year, month - 1 - months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.toISOString().slice(0, 10);
}

const bookingLine = z.object({
  /** The category: an expense account for an expense, an income account for income. */
  accountId: z.uuid(),
  taxCodeKey: z.string().min(1).max(100),
  /** Net amount on the document, integer minor units. */
  net: z.int(),
  /** Tax amount on the document; 0 where there is none. Under reverse charge the document shows none and MARIE computes it. */
  tax: z.int().default(0),
});

const bookingOutput = z.object({
  entry: entryOutput,
  warnings: z.array(
    z.object({ code: z.enum(['tax_differs_from_rate', 'tax_point_assumed', 'rate_date_assumed']), lineIndex: z.int().min(0), message: z.string() }),
  ),
});

function bookingInput(paymentNote: string) {
  return z.object({
    /** The day the money moved. The tax profile period is the one valid on this day. */
    paymentDate: isoDate,
    /**
     * Date of the supply or end of the service period. The country module decides
     * with it which tax codes and rates apply (`tax.rateDate`) and the tax point
     * of reverse-charge purchases. Without it the payment date stands in.
     */
    supplyDate: isoDate.optional(),
    /**
     * Date of the invoice or credit note. Used for purchases (booking.record_expense): on the cash basis input tax
     * belongs to the later of invoice date and payment date, and the tax point of an intra-community acquisition or of
     * a credit note on a reverse-charge purchase depends on it. Without it the payment date stands in and the booking
     * carries a warning. Ignored for income.
     */
    invoiceDate: isoDate.optional(),
    paymentAccount: z.enum(['bank', 'cash', 'private']).describe(paymentNote),
    /**
     * Which bank account the money moved on, when the organization has more than one. Only together with the payment
     * account "bank"; the bank account must exist and be active. Without it "bank" is the account with the system role bank.
     */
    bankAccountId: z.uuid().optional(),
    /** Must be the organization's currency; defaults to it. */
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    description: z.string().min(1).max(500),
    lines: z.array(bookingLine).min(1).max(100),
  });
}

/** What a booking command computes before it stores anything: the lines of the entry and what the user should look at. */
export interface BookingPlan {
  readonly result: PostingResult;
  readonly warnings: ReadonlyArray<{ code: 'tax_differs_from_rate' | 'tax_point_assumed' | 'rate_date_assumed'; lineIndex: number; message: string }>;
}

/**
 * Applies the posting policy `cash_basis` to a booking event for the organization of the unit of work: finds the
 * country module, the tax profile period of the payment date and the tax codes of the date the module's rate rule
 * names, and turns the event into the lines of one entry. Stores nothing. Shared by the booking commands and by
 * commands that book a document (`receipt.book`), so both apply the same rules.
 */
export async function planBooking(
  context: HandlerContext,
  countries: CountryRegistry,
  given: BookingEvent,
  bankAccountId?: string | undefined,
): Promise<BookingPlan> {
  const paymentAccountId = await resolveBankAccount(context, given.paymentRole, bankAccountId);
  const event: BookingEvent = paymentAccountId === undefined ? given : { ...given, paymentAccountId };
  const organization = await organizationOf(context);
  const module = countries.get(organization.country);
  const profile = await context.tx.get(TAX_PROFILE_STORE).at(event.paymentDate);
  if (profile === undefined) {
    throw new PostingError('no_tax_profile', `No tax profile period covers ${event.paymentDate}; set one with tax_profile.set.`);
  }
  if (profile.profitMethod !== 'cash_basis') {
    throw new PostingError('unsupported_profit_method', `Profit method ${profile.profitMethod} is not supported yet.`);
  }
  const scheme = module.taxProfile.schemes().find((candidate) => candidate.key === profile.vatScheme);
  if (scheme === undefined) {
    throw new PostingError('unknown_scheme', `Scheme ${profile.vatScheme} of the tax profile is not offered by the country module.`);
  }
  const accounts = await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false });
  let result;
  let rateWarnings: Array<{ code: 'rate_date_assumed'; lineIndex: number; message: string }> = [];
  try {
    const rateDate = module.tax.rateDate({ paymentDate: event.paymentDate, ...(event.supplyDate !== undefined && { supplyDate: event.supplyDate }) });
    const taxCodes = module.tax.codes(rateDate.date);
    if (rateDate.assumed) {
      const earlier = monthsBefore(event.paymentDate, SUPPLY_LOOKBACK_MONTHS);
      const before = module.tax.codes(earlier < module.meta.knowledgeFrom ? module.meta.knowledgeFrom : earlier);
      rateWarnings = event.lines.flatMap((line, lineIndex) => {
        const now = taxCodes.find((candidate) => candidate.key === line.taxCodeKey);
        const then = before.find((candidate) => candidate.key === line.taxCodeKey);
        if (now === undefined || (then !== undefined && then.rate === now.rate)) return [];
        return [
          {
            code: 'rate_date_assumed' as const,
            lineIndex,
            message: `Line ${lineIndex + 1}: the supply date is missing, so tax code ${line.taxCodeKey} is taken as valid on ${rateDate.date}; it differs from the month before. Give the date of the supply to get the right rate.`,
          },
        ];
      });
    }
    result = postCashBasis(event, {
      baseCurrency: organization.baseCurrency,
      accounts,
      scheme,
      vatBasis: profile.vatBasis,
      taxCodes,
      taxPointDate: (point) => module.tax.taxPointDate(point),
    });
  } catch (error) {
    if (error instanceof OutsideKnowledgeError) throw new PostingError('outside_knowledge', error.message);
    if (error instanceof NotSupportedYetError) throw new PostingError('not_supported_yet', error.message);
    throw error;
  }
  return { result, warnings: [...result.warnings, ...rateWarnings] };
}

/** The later of the dates of a document; it stands for the payment an unpaid purchase has not had (ADR-0070). */
export function unpaidPaymentDate(dates: { readonly supplyDate?: string | undefined; readonly invoiceDate?: string | undefined }): string | undefined {
  const { supplyDate, invoiceDate } = dates;
  if (supplyDate === undefined) return invoiceDate;
  return invoiceDate !== undefined && invoiceDate > supplyDate ? invoiceDate : supplyDate;
}

/**
 * The posting context of the tax of an unpaid purchase (ADR-0070): the codes of the date the module's rate rule names for the
 * supply, and the tax profile period valid on `on`.
 */
export async function owedTaxContext(
  context: HandlerContext,
  countries: CountryRegistry,
  dates: { readonly supplyDate?: string | undefined; readonly invoiceDate?: string | undefined },
  on: string,
): Promise<PostingContext> {
  const paymentDate = unpaidPaymentDate(dates);
  if (paymentDate === undefined) throw new PostingError('owed_tax_nothing_to_book', 'The document has neither a date of the supply nor an issue date, so its tax point is not known.');
  const organization = await organizationOf(context);
  const module = countries.get(organization.country);
  const profile = await context.tx.get(TAX_PROFILE_STORE).at(on);
  if (profile === undefined) throw new PostingError('no_tax_profile', `No tax profile period covers ${on}; set one with tax_profile.set.`);
  if (profile.profitMethod !== 'cash_basis') throw new PostingError('unsupported_profit_method', `Profit method ${profile.profitMethod} is not supported yet.`);
  const scheme = module.taxProfile.schemes().find((candidate) => candidate.key === profile.vatScheme);
  if (scheme === undefined) throw new PostingError('unknown_scheme', `Scheme ${profile.vatScheme} of the tax profile is not offered by the country module.`);
  const accounts = await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false });
  try {
    const taxCodes = module.tax.codes(module.tax.rateDate({ paymentDate, ...(dates.supplyDate !== undefined && { supplyDate: dates.supplyDate }) }).date);
    return { baseCurrency: organization.baseCurrency, accounts, scheme, vatBasis: profile.vatBasis, taxCodes, taxPointDate: (point) => module.tax.taxPointDate(point) };
  } catch (error) {
    if (error instanceof OutsideKnowledgeError) throw new PostingError('outside_knowledge', error.message);
    throw error;
  }
}

/** The entry of the tax of an unpaid purchase, by the tax profile period valid on its tax point. Stores nothing. */
export async function planOwedTax(context: HandlerContext, countries: CountryRegistry, given: Omit<OwedTaxEvent, 'paymentDate'>): Promise<OwedTaxPosting> {
  const paymentDate = unpaidPaymentDate(given) ?? '';
  const event: OwedTaxEvent = { ...given, paymentDate };
  const run = async (on: string): Promise<OwedTaxPosting> => {
    const posting = await owedTaxContext(context, countries, given, on);
    try {
      return postOwedTax(event, posting);
    } catch (error) {
      if (error instanceof OutsideKnowledgeError) throw new PostingError('outside_knowledge', error.message);
      if (error instanceof NotSupportedYetError) throw new PostingError('not_supported_yet', error.message);
      throw error;
    }
  };
  // The tax point follows from the dates; the scheme is the one valid on it.
  const first = await run(paymentDate);
  return first.entryDate === paymentDate ? first : run(first.entryDate);
}

function registerBooking(registry: CommandRegistry, countries: CountryRegistry, kind: BookingKind, name: string, description: string, paymentNote: string): void {
  registry.register(
    defineCommand({
      name,
      description,
      input: bookingInput(paymentNote),
      output: bookingOutput,
      scope: 'ledger:write',
      risk: 'draft',
      inverse: 'journal.draft.discard',
      handler: async (input, context) => {
        const organization = await organizationOf(context);
        const plan = await planBooking(
          context,
          countries,
          {
            kind,
            paymentDate: input.paymentDate,
            supplyDate: input.supplyDate,
            ...(kind === 'expense_paid' && { invoiceDate: input.invoiceDate }),
            paymentRole: input.paymentAccount,
            currency: input.currency ?? organization.baseCurrency,
            description: input.description,
            lines: input.lines,
          },
          input.bankAccountId,
        );
        const entry = await context.tx.get(LEDGER_STORE).createDraft({
          entryDate: plan.result.entryDate,
          description: plan.result.description,
          sourceType: 'manual',
          lines: plan.result.lines,
        });
        return { entry: entryOutput.parse(entry), warnings: [...plan.warnings] };
      },
    }),
  );
}

export function registerBookingCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registerBooking(
    registry,
    countries,
    'expense_paid',
    'booking.record_expense',
    'Record an expense that was paid: creates a draft entry with the expense on the category, input VAT where it may be deducted, ' +
      'and the payment on the bank, cash or private account. Reverse-charge and intra-community purchases also post the tax owed. ' +
      'Amounts are as on the document. The draft is posted with journal.post.',
    'Where the money came from.',
  );
  registerBooking(
    registry,
    countries,
    'income_received',
    'booking.record_income',
    'Record income that was received: creates a draft entry with the income on the category, VAT owed where the scheme charges it, ' +
      'and the receipt on the bank, cash or private account. Amounts are as on the document. The draft is posted with journal.post.',
    'Where the money went.',
  );
}
