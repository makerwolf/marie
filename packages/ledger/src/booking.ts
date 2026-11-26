/**
 * Booking commands: record an expense that was paid or income that was
 * received as a draft journal entry with the VAT lines the organization's tax
 * profile calls for (posting policy `cash_basis`, see `posting.ts`).
 *
 * The commands resolve the organization's country module through the
 * `CountryRegistry` and its tax profile period on the payment date; they
 * contain no country rule themselves. Posting stays `journal.post`, which
 * agents need a human confirmation for.
 */
import { defineCommand, type CommandRegistry, type CountryRegistry } from '@marie/core';
import { NotSupportedYetError, OutsideKnowledgeError } from '@marie/country-api';
import { z } from 'zod';
import { entryOutput } from './commands.js';
import { PostingError, postCashBasis, type BookingEvent, type BookingKind } from './posting.js';
import { LEDGER_STORE, TAX_PROFILE_STORE } from './repository.js';
import { organizationOf } from './tax-profile.js';

const isoDate = z.iso.date();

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
    z.object({ code: z.enum(['tax_differs_from_rate', 'tax_point_assumed']), lineIndex: z.int().min(0), message: z.string() }),
  ),
});

function bookingInput(paymentNote: string) {
  return z.object({
    /** The day the money moved. The tax profile period and the tax codes are the ones valid on this day. */
    paymentDate: isoDate,
    /** Date of the supply or end of the service period; needed for the tax point of reverse-charge purchases. */
    supplyDate: isoDate.optional(),
    paymentAccount: z.enum(['bank', 'cash', 'private']).describe(paymentNote),
    /** Must be the organization's currency; defaults to it. */
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    description: z.string().min(1).max(500),
    lines: z.array(bookingLine).min(1).max(100),
  });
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
        const module = countries.get(organization.country);
        const profile = await context.tx.get(TAX_PROFILE_STORE).at(input.paymentDate);
        if (profile === undefined) {
          throw new PostingError('no_tax_profile', `No tax profile period covers ${input.paymentDate}; set one with tax_profile.set.`);
        }
        if (profile.profitMethod !== 'cash_basis') {
          throw new PostingError('unsupported_profit_method', `Profit method ${profile.profitMethod} is not supported yet.`);
        }
        const scheme = module.taxProfile.schemes().find((candidate) => candidate.key === profile.vatScheme);
        if (scheme === undefined) {
          throw new PostingError('unknown_scheme', `Scheme ${profile.vatScheme} of the tax profile is not offered by the country module.`);
        }
        const repository = context.tx.get(LEDGER_STORE);
        const accounts = await repository.listAccounts({ activeOnly: false });
        const event: BookingEvent = {
          kind,
          paymentDate: input.paymentDate,
          supplyDate: input.supplyDate,
          paymentRole: input.paymentAccount,
          currency: input.currency ?? organization.baseCurrency,
          description: input.description,
          lines: input.lines,
        };
        let result;
        try {
          result = postCashBasis(event, {
            baseCurrency: organization.baseCurrency,
            accounts,
            scheme,
            vatBasis: profile.vatBasis,
            taxCodes: module.tax.codes(input.paymentDate),
            taxPointDate: (point) => module.tax.taxPointDate(point),
          });
        } catch (error) {
          if (error instanceof OutsideKnowledgeError) throw new PostingError('outside_knowledge', error.message);
          if (error instanceof NotSupportedYetError) throw new PostingError('not_supported_yet', error.message);
          throw error;
        }
        const entry = await repository.createDraft({
          entryDate: result.entryDate,
          description: result.description,
          sourceType: 'manual',
          lines: result.lines,
        });
        return { entry: entryOutput.parse(entry), warnings: [...result.warnings] };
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
