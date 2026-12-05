/**
 * The tax account at the tax office, split into parts (docs/spikes/0030-bank-notes.md, "Tax account in parts"). One payment or refund can
 * cover several taxes, and a set-off on the account (`tax_account.transfer`) moves a credit from one part to another without any bank
 * movement. The rules behind the four parts and their sources are in that note; this package stays country-neutral.
 * - `vat`: the VAT payable account.
 * - `vat_charges`: surcharges and interest on the VAT, a business expense: the category the country module names (`taxOffice`).
 * - `income_tax`, `income_tax_charges`: private, on the private account, the line carries the part as its `purpose`.
 */
import { defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { assertPaymentPeriodOpen } from '@marie/invoicing';
import { LEDGER_STORE, LedgerError, ensureTemplateCategory, entryOutput, organizationOf, type JournalEntry, type JournalLine, type LinePurpose } from '@marie/ledger';
import { z } from 'zod';
import { BankError } from './repository.js';

export const TAX_PARTS = ['vat', 'vat_charges', 'income_tax', 'income_tax_charges'] as const;
export type TaxPart = (typeof TAX_PARTS)[number];

export const taxPartSchema = z.object({ part: z.enum(TAX_PARTS), amount: z.int().min(1).describe('Positive minor units.') }).strict();
export type TaxPartAmount = z.output<typeof taxPartSchema>;

/** The parts as one text for the descriptions that agents read. */
export const TAX_PARTS_TEXT =
  'The parts: "vat" (the VAT itself: on the VAT payable account, neither income nor expense under the net method), ' +
  '"vat_charges" (surcharges and deferral interest on the VAT: a business expense on the category of the country module, for Austria "Säumniszuschläge und Stundungszinsen zur Umsatzsteuer"), ' +
  '"income_tax" (income tax and its prepayments: private, on the private account, the line carries purpose "income_tax"), ' +
  '"income_tax_charges" (surcharges, interest and other ancillary charges of the income tax: private as well, purpose "income_tax_charges"). ' +
  'The legal basis was read through a secondary source and not checked at the source (docs/spikes/0030-bank-notes.md); not reviewed by a tax advisor. ';

/** What a part books: the account and the purpose of the line. `private` is the old rest of a payment, without a purpose. */
type Target = TaxPart | 'private';

const PURPOSE: Readonly<Partial<Record<Target, LinePurpose>>> = { income_tax: 'income_tax', income_tax_charges: 'income_tax_charges' };

/** The parts of a booking of kind `tax_office`, checked against what is left: `parts`, or the shorthand `vatAmount` (the rest is private). */
export function taxPartsOf(
  booking: { readonly vatAmount?: number | undefined; readonly parts?: readonly TaxPartAmount[] | undefined },
  absolute: number,
  what: string,
  currency: string,
): ReadonlyArray<{ readonly part: Target; readonly amount: number }> {
  const money = (minor: number) => `${(minor / 100).toFixed(2)} ${currency}`;
  if (booking.parts !== undefined) {
    if (booking.vatAmount !== undefined) throw new BankError('tax_parts_invalid', 'Give either parts or vatAmount, not both.');
    const seen = new Set<string>();
    for (const { part } of booking.parts) {
      if (seen.has(part)) throw new BankError('tax_parts_invalid', `The part "${part}" is given twice; each part appears at most once.`);
      seen.add(part);
    }
    const sum = booking.parts.reduce((total, { amount }) => total + amount, 0);
    if (sum !== absolute) {
      throw new BankError('amount_mismatch', `The parts come to ${money(sum)}, but ${money(absolute)} ${what}: they must add up to exactly that.`);
    }
    return booking.parts;
  }
  const vat = booking.vatAmount ?? absolute;
  if (vat > absolute) {
    throw new BankError('amount_mismatch', `The VAT part of ${money(vat)} is more than the ${money(absolute)} ${what}; it must be between 0 and that amount.`);
  }
  return [...(vat > 0 ? [{ part: 'vat' as const, amount: vat }] : []), ...(absolute - vat > 0 ? [{ part: 'private' as const, amount: absolute - vat }] : [])];
}

async function accountOf(context: HandlerContext, countries: CountryRegistry, target: Target, on: string): Promise<string> {
  if (target !== 'vat_charges') {
    const role = target === 'vat' ? 'vat_payable' : 'private';
    const account = (await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false })).find((candidate) => candidate.systemRole === role);
    if (account === undefined) throw new BankError('missing_system_account', `The chart has no account with the system role "${role}".`);
    return account.id;
  }
  const key = countries.get((await organizationOf(context)).country).taxOffice?.vatChargesCategoryKey;
  if (key === undefined) {
    throw new LedgerError('tax_office_charges_missing', 'The country module of the organization has no category for surcharges and interest on the VAT.');
  }
  return (await ensureTemplateCategory(context, countries, key, on, 'tax_office_charges_missing')).id;
}

/** The lines of the given parts: each moves `direction * amount` (1 debits it, as a payment does; -1 credits it, as a refund does). */
export async function taxPartLines(
  context: HandlerContext,
  countries: CountryRegistry,
  parts: ReadonlyArray<{ readonly part: Target; readonly amount: number }>,
  direction: 1 | -1,
  currency: string,
  on: string,
): Promise<JournalLine[]> {
  const lines: JournalLine[] = [];
  for (const { part, amount } of parts) {
    const purpose = PURPOSE[part];
    lines.push({ accountId: await accountOf(context, countries, part, on), amount: direction * amount, currency, ...(purpose !== undefined && { purpose }) });
  }
  return lines;
}

export function registerTaxAccountCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'tax_account.transfer',
      description:
        'Umbuchung am Abgabenkonto: a set-off on the tax account at the tax office, with no bank movement (for example a VAT credit used for the income-tax prepayment). ' +
        'Creates a DRAFT journal entry on `date` (post it with journal.post); source type manual. `amount` is positive minor units of the base currency; `from` is the part whose credit is used, `to` the part that is paid by it; they must differ. ' +
        'The `to` side is booked as a payment to the tax office would be (debit), the `from` side as a refund from it would be (credit). ' +
        TAX_PARTS_TEXT +
        'No tax lines and no tax code: the entry never enters a VAT return figure. Refused when the date lies in a closed year or in a submitted VAT period. ' +
        'Not checked: on which day the inflow takes place for such a set-off (the date of the notice or the due date) and what that means for the cash basis; not reviewed by a tax advisor. ' +
        'Undo with journal.draft.discard or journal.reverse.',
      input: z.object({
        date: z.iso.date(),
        amount: z.int().min(1).describe('Positive minor units.'),
        from: z.enum(TAX_PARTS),
        to: z.enum(TAX_PARTS),
        description: z.string().min(1).max(500).optional(),
      }),
      output: z.object({ entry: entryOutput }),
      scope: 'ledger:write',
      risk: 'draft',
      inverse: 'journal.draft.discard',
      handler: async (input, context) => {
        if (input.from === input.to) throw new BankError('tax_parts_invalid', 'A set-off goes from one part of the tax account to another: from and to must differ.');
        const currency = (await organizationOf(context)).baseCurrency;
        const lines = [
          ...(await taxPartLines(context, countries, [{ part: input.to, amount: input.amount }], 1, currency, input.date)),
          ...(await taxPartLines(context, countries, [{ part: input.from, amount: input.amount }], -1, currency, input.date)),
        ];
        await assertPaymentPeriodOpen(context, countries, [input.date]);
        const entry: JournalEntry = await context.tx.get(LEDGER_STORE).createDraft({
          entryDate: input.date,
          description: input.description ?? `Umbuchung am Abgabenkonto: ${input.from} → ${input.to}`,
          sourceType: 'manual',
          lines,
        });
        return { entry: entryOutput.parse(entry) };
      },
    }),
  );
}
