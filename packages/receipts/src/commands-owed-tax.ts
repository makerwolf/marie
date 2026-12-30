/**
 * The tax of purchases that are not paid yet (ADR-0070 sections 3 and 4). Under reverse charge and for an intra-community acquisition
 * the tax arises with the supply and the invoice, not with the payment: `receipt.owed_tax_open` names the unpaid purchases whose tax
 * belongs into a period, `receipt.book_owed_tax` books and posts the tax of one of them.
 */
import { applyBasisPoints, defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { NotSupportedYetError, OutsideKnowledgeError } from '@marie/country-api';
import {
  FX_RATE_STORE,
  LEDGER_STORE,
  LedgerError,
  MAX_RATE_AGE_DAYS,
  PostingError,
  TAX_PROFILE_STORE,
  daysBefore,
  ensureSystemAccount,
  entryOutput,
  findFxRate,
  normalizeRate,
  organizationOf,
  owedTaxOfLine,
  planOwedTax,
  unpaidPaymentDate,
  type BookingLine,
  type OwedTaxPort,
  type OwedTaxPosting,
} from '@marie/ledger';
import { z } from 'zod';
import {
  auditWithoutDuplicates,
  codesOwedByRecipient,
  id,
  isoDate,
  minorUnits,
  receiptChecks,
  receiptWithStateOutput,
  repository,
  requireReceipt,
  retainUntilSafe,
  today,
  toDetailWithState,
  type ReceiptCommandOptions,
} from './commands-shared.js';
import { ReceiptError, type ReceiptDetail } from './repository.js';

/** Receipts `receipt.owed_tax_open` returns at most. */
export const OWED_TAX_OPEN_LIMIT = 200;

/** The dates the tax of an unpaid purchase follows from: the supply (the end of the service period, else the issue date) and the invoice. */
function datesOf(receipt: ReceiptDetail): { supplyDate?: string; invoiceDate?: string } {
  const supplyDate = receipt.serviceDateTo ?? receipt.issueDate;
  return { ...(supplyDate !== null && { supplyDate }), ...(receipt.issueDate !== null && { invoiceDate: receipt.issueDate }) };
}

function linesOf(receipt: ReceiptDetail): BookingLine[] {
  const sign = receipt.kind === 'credit_note' ? -1 : 1;
  return receipt.lines.map((line) => ({
    accountId: line.accountId ?? undefined,
    taxCodeKey: line.taxCodeKey ?? '',
    net: sign * line.net,
    tax: sign * line.tax,
    ...(line.asset !== null && { capitalise: true }),
    ...(line.privateShareBp > 0 && { privateShareBp: line.privateShareBp }),
  }));
}

export interface OwedTaxOpen {
  readonly receiptId: string;
  readonly supplierName: string | null;
  readonly documentNumber: string | null;
  readonly status: 'needs_review' | 'ready';
  readonly taxPointDate: string;
  readonly assumed: boolean;
  /** In the base currency; null for a document in a foreign currency without a stored rate. */
  readonly base: number | null;
  readonly tax: number | null;
}

/** The unpaid expense receipts whose tax is not booked and arises in the range, by tax point. Reads only. */
async function openOwedTax(context: HandlerContext, countries: CountryRegistry, range: { readonly from: string; readonly to: string }): Promise<OwedTaxOpen[]> {
  const organization = await organizationOf(context);
  const module = countries.get(organization.country);
  const keys = new Set<string>();
  for (const on of [module.meta.knowledgeFrom, today(context), module.meta.knowledgeUntil]) {
    for (const key of await codesOwedByRecipient(context, countries, on)) keys.add(key);
  }
  if (keys.size === 0) return [];
  const profiles = context.tx.get(TAX_PROFILE_STORE);
  const repo = repository(context);
  const found: OwedTaxOpen[] = [];
  for (const receiptId of await repo.listOwedTaxCandidates([...keys])) {
    const receipt = await repo.get(receiptId);
    if (receipt === undefined || (receipt.status !== 'ready' && receipt.status !== 'needs_review') || receipt.currency === null) continue;
    const dates = datesOf(receipt);
    const paymentDate = unpaidPaymentDate(dates);
    if (paymentDate === undefined) continue;
    const foreign = receipt.currency !== organization.baseCurrency;
    let rate: string | undefined;
    if (foreign && dates.supplyDate !== undefined) {
      rate = (await context.tx.tryGet?.(FX_RATE_STORE)?.latest(receipt.currency, daysBefore(dates.supplyDate, MAX_RATE_AGE_DAYS), dates.supplyDate))?.rate;
    }
    const vatBasis = (await profiles.at(paymentDate))?.vatBasis ?? 'cash';
    let point: string | undefined;
    let assumed = false;
    let base = 0;
    let tax = 0;
    try {
      const codes = module.tax.codes(module.tax.rateDate({ paymentDate, ...(dates.supplyDate !== undefined && { supplyDate: dates.supplyDate }) }).date);
      for (const line of linesOf(receipt)) {
        const code = codes.find((candidate) => candidate.key === line.taxCodeKey);
        if (code === undefined || !keys.has(code.key) || line.net === 0) continue;
        // Without a rate the tax point is still known; the amounts are not.
        const figures = owedTaxOfLine(
          line,
          code,
          { ...dates, paymentDate, currency: foreign && rate === undefined ? organization.baseCurrency : receipt.currency, ...(rate !== undefined && { vatRate: rate }) },
          { baseCurrency: organization.baseCurrency, vatBasis, taxPointDate: (input) => module.tax.taxPointDate(input) },
        );
        if (applyBasisPoints(figures.base, code.rate) === 0) continue;
        if (figures.point.date < range.from || figures.point.date > range.to) continue;
        if (point === undefined || figures.point.date > point) point = figures.point.date;
        assumed ||= figures.point.assumed || receipt.serviceDateTo === null;
        base += figures.base;
        tax += figures.tax;
      }
    } catch (error) {
      // A receipt the country module cannot date is not guessed at.
      if (error instanceof OutsideKnowledgeError || error instanceof NotSupportedYetError) continue;
      throw error;
    }
    if (point === undefined) continue;
    const known = !foreign || rate !== undefined;
    found.push({
      receiptId: receipt.id,
      supplierName: receipt.supplierName,
      documentNumber: receipt.documentNumber,
      status: receipt.status,
      taxPointDate: point,
      assumed,
      base: known ? base : null,
      tax: known ? tax : null,
    });
  }
  return found.sort((a, b) => a.taxPointDate.localeCompare(b.taxPointDate) || (a.supplierName ?? '').localeCompare(b.supplierName ?? '') || a.receiptId.localeCompare(b.receiptId));
}

/** What the VAT return asks for its warning (`OWED_TAX_PORT` of the ledger). */
export function owedTaxPort(countries: CountryRegistry): OwedTaxPort {
  return { countOpen: async (context, range) => (await openOwedTax(context, countries, range)).length };
}

interface OwedTaxPlan {
  readonly receipt: ReceiptDetail;
  readonly posting: OwedTaxPosting;
  readonly description: string;
}

/** Checks that the tax of the receipt can be booked and works out the entry; stores nothing but a fetched rate and a missing system account. */
async function planReceiptOwedTax(context: HandlerContext, countries: CountryRegistry, input: { id: string; vatRate?: string | undefined; description?: string | undefined }): Promise<OwedTaxPlan> {
  const receipt = await requireReceipt(context, input.id);
  if (receipt.direction !== 'expense') throw new ReceiptError('invalid_input', 'Only an expense receipt owes a tax as the recipient.');
  if (receipt.owedTaxEntryId !== null) throw new ReceiptError('already_booked', `The tax of this receipt is booked already (entry ${receipt.owedTaxEntryId}).`);
  if (receipt.status === 'booked' || receipt.journalEntryId !== null) {
    throw new ReceiptError('already_booked', 'The receipt is booked or has a booking draft: the booking of the payment holds its tax.');
  }
  if (receipt.status !== 'ready') throw new ReceiptError('wrong_status', `The receipt is ${receipt.status}; only a ready receipt has its tax booked.`);
  const errors = (await receiptChecks(context, receipt, countries)).filter((check) => check.severity === 'error');
  if (errors.length > 0) throw new ReceiptError('not_ready', `The tax of the receipt cannot be booked: ${errors.map((check) => check.message).join(' ')}`);

  const organization = await organizationOf(context);
  const dates = datesOf(receipt);
  const currency = receipt.currency as string;
  const foreign = currency !== organization.baseCurrency;
  let vatRate: string | undefined;
  if (input.vatRate !== undefined) {
    if (!foreign) throw new ReceiptError('invalid_input', `vatRate is for a receipt in a foreign currency; this one is in ${organization.baseCurrency}.`);
    vatRate = normalizeRate(input.vatRate);
    if (vatRate === undefined) throw new ReceiptError('invalid_input', `"${input.vatRate}" is not a rate: give a number greater than zero with at most 8 decimals, such as 1.0850.`);
  } else if (foreign && dates.supplyDate !== undefined) {
    vatRate = (await findFxRate(context, currency, dates.supplyDate)).rate;
  }
  const named = [receipt.supplierName, receipt.documentNumber].filter((part): part is string => part !== null && part !== '').join(' ');
  // Data, not interface text, as the description of the payment booking.
  const description = input.description ?? `Tax owed, not yet paid: ${named !== '' ? named : (receipt.files[0]?.originalName ?? receipt.id)}`.slice(0, 500);
  // An organization whose chart is older than the account gets it now.
  try {
    await ensureSystemAccount(context, countries, 'owed_tax', dates.supplyDate ?? today(context), 'owed_tax_account_missing');
  } catch (error) {
    if (error instanceof OutsideKnowledgeError) throw new LedgerError('outside_knowledge', error.message);
    throw error;
  }
  const posting = await planOwedTax(context, countries, { ...dates, currency, ...(vatRate !== undefined && { vatRate }), description, lines: linesOf(receipt) });
  // As planBooking: a date that stands in for the supply is said, not taken silently.
  if (receipt.serviceDateTo === null && !posting.warnings.some((warning) => warning.code === 'tax_point_assumed')) {
    return {
      receipt,
      description,
      posting: {
        ...posting,
        warnings: [...posting.warnings, { code: 'tax_point_assumed', lineIndex: 0, message: `The receipt has no date of the supply; the issue date stands in, the tax point is ${posting.entryDate}.` }],
      },
    };
  }
  return { receipt, description, posting };
}

const openOutput = z.object({
  receipts: z.array(
    z.object({
      receiptId: id,
      supplierName: z.string().nullable(),
      documentNumber: z.string().nullable(),
      status: z.enum(['needs_review', 'ready']),
      taxPointDate: isoDate,
      /** A date of the document is missing and another one stands in. */
      assumed: z.boolean(),
      base: minorUnits.nullable(),
      tax: minorUnits.nullable(),
    }),
  ),
  /** There are more receipts than the ones returned. */
  cut: z.boolean(),
});

export function registerReceiptOwedTaxCommands(registry: CommandRegistry, countries: CountryRegistry, options: ReceiptCommandOptions): void {
  registry.register(
    defineCommand({
      name: 'receipt.owed_tax_open',
      description:
        'The unpaid expense receipts (needs_review or ready, without a booking) whose tax the recipient owes (reverse charge, intra-community acquisition) and whose tax point lies from `from` to `to`, not booked yet. ' +
        'That tax belongs into the VAT return of the tax point, whether the receipt is paid or not. base and tax are in the base currency (null in a foreign currency without a stored rate); assumed: a date of the document is missing and another stands in. ' +
        `At most ${OWED_TAX_OPEN_LIMIT}, oldest tax point first; cut says there are more. Book a ready one with receipt.book_owed_tax; a receipt in needs_review is for the person to check first. ` +
        'A receipt without the owed tax code, or one never captured, cannot be found. Read-only.',
      input: z.object({ from: isoDate, to: isoDate }),
      output: openOutput,
      scope: 'receipts:read',
      risk: 'read',
      handler: async (input, context) => {
        const all = await openOwedTax(context, countries, input);
        return { receipts: all.slice(0, OWED_TAX_OPEN_LIMIT), cut: all.length > OWED_TAX_OPEN_LIMIT };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.book_owed_tax',
      description:
        'Book and post the tax of a ready expense receipt that is not paid yet and whose tax the recipient owes (reverse charge, intra-community acquisition): the tax owed, the input tax where it may be deducted ' +
        '(else the tax waits on the system account owed_tax), dated at the tax point. No expense and no payment: receipt.book books those once the receipt is paid, with the tax that waits as part of the expense. ' +
        'The receipt is frozen while this entry stands; journal.reverse of the entry releases it (refused with owed_tax_in_use while the receipt has a booking of its payment). ' +
        'Refused: already_booked, wrong_status, not_ready, owed_tax_nothing_to_book (no line owes a tax), owed_tax_on_asset_without_deduction, period_filed (the period of the tax point is submitted: correct it first). ' +
        'Warnings: tax_point_assumed. A receipt in a foreign currency uses the rate of the day of the supply (or vatRate).',
      input: z.object({
        id,
        vatRate: z.string().max(30).optional().describe('A receipt in a foreign currency only: units of the receipt currency for 1 unit of the base currency, instead of the stored or fetched rate of the supply day.'),
        description: z.string().min(1).max(500).optional().describe('The text of the entry, in the language of the books; default an English one with supplier and number.'),
      }),
      output: z.object({ receipt: receiptWithStateOutput, entry: entryOutput, warnings: z.array(z.object({ code: z.string(), lineIndex: z.int().min(0), message: z.string() })) }),
      auditOutput: (output) => ({ ...output, receipt: auditWithoutDuplicates(output.receipt) }),
      scope: 'ledger:post',
      risk: 'book',
      inverse: 'journal.reverse',
      handler: async (input, context) => {
        const repo = repository(context);
        await repo.lockForUpdate(input.id);
        const { receipt, posting } = await planReceiptOwedTax(context, countries, input);
        const ledger = context.tx.get(LEDGER_STORE);
        const draft = await ledger.createDraft({
          entryDate: posting.entryDate,
          description: posting.description,
          sourceType: 'receipt',
          sourceId: receipt.id,
          lines: posting.lines.map((line) => ({ ...line, receiptId: receipt.id })),
        });
        const entry = await ledger.postEntry(draft.id);
        await repo.setOwedTaxEntry(receipt.id, entry.id);
        const organization = await organizationOf(context);
        const latest = [posting.entryDate, receipt.issueDate, receipt.serviceDateTo].filter((date): date is string => date !== null).reduce((a, b) => (a > b ? a : b));
        await repo.extendRetention(receipt.id, retainUntilSafe(countries, organization.country, latest, today(context)));
        return {
          receipt: await toDetailWithState(context, options.extraction, await requireReceipt(context, receipt.id), false, countries),
          entry: entryOutput.parse(entry),
          warnings: posting.warnings.map(({ code, lineIndex, message }) => ({ code, lineIndex, message })),
        };
      },
      // Read-only: the entry as it would be posted. Throws when booking would fail.
      preview: async (input, context) => {
        const { posting } = await planReceiptOwedTax(context, countries, input);
        return { wouldBook: { entryDate: posting.entryDate, description: posting.description, sourceType: 'receipt', status: 'draft', lines: posting.lines } };
      },
    }),
  );
}
