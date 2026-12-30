import { minorUnitExponent, type CountryRegistry, type HandlerContext } from '@marie/core';
import { OutsideKnowledgeError } from '@marie/country-api';
import { FILE_STORE, checkUpload, decodeBase64, sanitizeFileName } from '@marie/files';
import {
  ASSET_STORE,
  LEDGER_STORE,
  LedgerError,
  TAX_PROFILE_STORE,
  assetRulesOf,
  ensureSystemAccount,
  entryOutput,
  findFxRate,
  owedTaxWaiting,
  normalizeRate,
  organizationOf,
  planBooking,
  type BookingLine,
  type BookingPlan,
} from '@marie/ledger';
import {
  codesOwedByRecipient,
  receiptChecks,
  repository,
  requireReceipt,
  retainUntil,
  retainUntilSafe,
  toDetailOutput,
  today,
} from './commands-shared.js';
import { ReceiptError, type NewFileRecord, type ReceiptDetail, type ReceiptFxSnapshot } from './repository.js';

export interface BookReceiptInput {
  readonly id: string;
  readonly paymentDate: string;
  readonly paymentAccount: 'bank' | 'cash' | 'private';
  readonly bankAccountId?: string | undefined;
  readonly supplyDate?: string | undefined;
  /**
   * The payment date alone selects the tax codes (the module's rate date without a supply date); the date of the document and the end of its
   * service period are not used for it. Only for a receipt of origin `import` (a document of another system, dated before what the country module
   * knows, whose rate is the one the other system booked): any other receipt is refused. Not together with `supplyDate`.
   */
  readonly rateByPaymentDate?: boolean | undefined;
  /**
   * A receipt in a foreign currency only (ADR-0026): the amount of the base currency that moved for the whole document, positive minor
   * units. Required for it, refused for a receipt in the base currency.
   */
  readonly baseAmount?: number | undefined;
  /**
   * A receipt in a foreign currency only: the rate for the tax base (units of the receipt's currency for 1 unit of the base currency, up
   * to 8 decimals), instead of the rate looked up for the day of the supply. It is stored with the source `manual`.
   */
  readonly vatRate?: string | undefined;
  /**
   * `import` with `vatRate`: the rate is the one another system used (the import of a foreign-currency voucher as it was booked, ADR-0041); stored
   * with the source `import`. Refused unless the receipt came from an import.
   */
  readonly vatRateSource?: 'import' | undefined;
  /** The booking text of the entry, 1 to 500 characters. Absent: supplier and document number, else the name of the file. */
  readonly description?: string | undefined;
}

/** What the booking of a receipt makes of it: the posting plan, with the warnings of the receipt layer (`stated_tax_differs`) among the posting's. */
export type ReceiptPlan = Omit<BookingPlan, 'warnings'> & { readonly warnings: ReadonlyArray<{ code: string; lineIndex: number; message: string }> };

/** A booking worked out but not stored: what `receipt.book` would make of a ready receipt. */
export interface ReceiptBookingPlan {
  readonly receipt: ReceiptDetail;
  readonly plan: ReceiptPlan;
  readonly input: BookReceiptInput;
  /** The conversion of a foreign-currency receipt, stored with the link to the entry. */
  readonly fx?: ReceiptFxSnapshot | undefined;
}

/**
 * A line that is not capitalised may not sit on the low-value category above the limit of the country (ADR-0028). The cost the limit
 * is compared with is that of the whole line: net where the input tax is deductible, gross otherwise. A private share does not reduce
 * it (EStR Rz 3894); a line that is private as a whole deducts nothing and is not checked.
 */
async function assertLowValueWithinLimit(context: HandlerContext, countries: CountryRegistry, receipt: ReceiptDetail, plan: BookingPlan, on: string): Promise<void> {
  const organization = await organizationOf(context);
  const assets = countries.get(organization.country).assets;
  if (assets === undefined) return;
  let rules;
  try {
    rules = assets.rules(on);
  } catch (error) {
    if (error instanceof OutsideKnowledgeError) throw new LedgerError('outside_knowledge', error.message);
    throw error;
  }
  const accounts = await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false });
  receipt.lines.forEach((line, index) => {
    if (line.asset !== null || line.paymentDifference) return;
    const account = accounts.find((candidate) => candidate.id === line.accountId);
    if (account?.templateKey !== rules.lowValueCategoryKey) return;
    const category = plan.result.categories[index];
    if (category?.lineIndex === undefined) return;
    const cost = Math.abs(category.cost);
    const suggestion = rules.suggestCapitalise(cost, category.inputTaxDeductible);
    if (suggestion.suggestion === 'capitalise') {
      throw new LedgerError(
        'capitalise_required',
        `Line ${line.position}: the cost ${cost} is above the low-value limit ${suggestion.limit} (${suggestion.basis}, ${rules.lowValueSource.citation}); capitalise the line as an asset or choose another category.${(line.privateShareBp ?? 0) > 0 ? ' The private share does not reduce this cost, and a line with a private share cannot be capitalised yet.' : ''}`,
      );
    }
  });
}

const formatBase = (amount: number, currency: string): string => {
  const exponent = minorUnitExponent(currency);
  return `${(amount / 10 ** exponent).toFixed(exponent)} ${currency}`;
};

/**
 * The tax a document in a foreign currency states in the base currency against the tax the conversion gave (ADR-0045 section 6, Q-72 e).
 * More than one minor unit per line apart is a warning; the entry keeps the amount of the method either way.
 */
function statedTaxWarning(receipt: ReceiptDetail, plan: BookingPlan, base: string): { code: 'stated_tax_differs'; lineIndex: number; message: string } | undefined {
  if (receipt.statedTaxBase === null) return undefined;
  const converted = plan.result.lines.slice(0, receipt.lines.length).reduce((total, line) => total + Math.abs(line.tax?.amount ?? 0), 0);
  if (Math.abs(receipt.statedTaxBase - converted) <= receipt.lines.length) return undefined;
  return {
    code: 'stated_tax_differs',
    lineIndex: 0,
    message: `The document states a tax of ${formatBase(receipt.statedTaxBase, base)}; the conversion gives ${formatBase(converted, base)}. The entry takes ${formatBase(converted, base)}.`,
  };
}

/** The payment would give another tax point than the one the tax was booked with (ADR-0070 section 3): said, the entry of the tax stays. */
async function owedTaxPointWarning(context: HandlerContext, receipt: ReceiptDetail, lines: readonly BookingLine[], plan: BookingPlan): Promise<{ code: 'owed_tax_point_differs'; lineIndex: number; message: string } | undefined> {
  if (receipt.owedTaxEntryId === null) return undefined;
  const booked = await context.tx.get(LEDGER_STORE).getEntry(receipt.owedTaxEntryId);
  const points = new Set(booked?.lines.flatMap((line) => (line.tax?.pointDate === undefined ? [] : [line.tax.pointDate])));
  const lineIndex = lines.findIndex((line, index) => line.owedTaxBooked === true && !points.has(plan.result.categories[index]?.taxPointDate ?? ''));
  if (lineIndex < 0) return undefined;
  return {
    code: 'owed_tax_point_differs',
    lineIndex,
    message: `The tax of this receipt was booked with the tax point ${[...points].join(', ')}; with this payment it would be ${plan.result.categories[lineIndex]?.taxPointDate}. The entry of the tax stays; if it is wrong, discard this booking, reverse the entry of the tax and book again.`,
  };
}

/** What the entry of the tax left waiting for this payment, per line of the receipt (ADR-0070, 2026-12-30). */
async function waitingTax(context: HandlerContext, receipt: ReceiptDetail, entryId: string, sign: number): Promise<readonly number[]> {
  const ledger = context.tx.get(LEDGER_STORE);
  const entry = await ledger.getEntry(entryId);
  const account = (await ledger.listAccounts({ activeOnly: false })).find((candidate) => candidate.systemRole === 'owed_tax');
  return owedTaxWaiting(entry?.lines ?? [], account?.id, receipt.lines.map((line) => ({ taxCodeKey: line.taxCodeKey as string, net: sign * line.net })));
}

/**
 * The first half of `receipt.book`: checks that the receipt can be booked and works out the entry (posting policy, nothing stored).
 * Commands that book a receipt for a reason of their own (a bank transaction) look at the plan before they store it.
 */
export async function planReceiptBooking(context: HandlerContext, countries: CountryRegistry, input: BookReceiptInput): Promise<ReceiptBookingPlan> {
  // Before it is read: a booking of its tax (receipt.book_owed_tax) that runs at the same time must be seen here, or the tax is booked twice.
  await repository(context).lockForUpdate(input.id);
  const receipt = await requireReceipt(context, input.id);
  if (receipt.status === 'booked') throw new ReceiptError('already_booked', 'The receipt is booked already; reverse its entry to book it again.');
  if (receipt.journalEntryId !== null) {
    throw new ReceiptError('already_booked', `The receipt already has a booking draft (entry ${receipt.journalEntryId}); post it, or discard it to book again.`);
  }
  if (receipt.status !== 'ready') throw new ReceiptError('wrong_status', `The receipt is ${receipt.status}; only a ready receipt can be booked.`);

  const organization = await organizationOf(context);
  const income = receipt.direction === 'income';
  const errors = (await receiptChecks(context, receipt, countries)).filter((check) => check.severity === 'error');
  if (errors.length > 0) throw new ReceiptError('not_ready', `The receipt cannot be booked: ${errors.map((check) => check.message).join(' ')}`);

  const foreign = receipt.currency !== organization.baseCurrency;
  if (foreign) {
    if (input.baseAmount === undefined) {
      throw new ReceiptError('invalid_input', `The receipt is in ${receipt.currency}: give baseAmount, the amount in ${organization.baseCurrency} that was paid for the whole document.`);
    }
  } else if (input.baseAmount !== undefined || input.vatRate !== undefined || input.vatRateSource !== undefined) {
    throw new ReceiptError('invalid_input', `baseAmount and vatRate are for a receipt in a foreign currency; this one is in ${organization.baseCurrency}.`);
  }
  if (input.vatRateSource !== undefined && input.vatRate === undefined) throw new ReceiptError('invalid_input', 'vatRateSource needs a vatRate.');
  const sign = receipt.kind === 'credit_note' ? -1 : 1;
  if (input.rateByPaymentDate === true) {
    // Allowed for an imported receipt, and for any receipt whose own supply date lies before what the country module knows: there the
    // payment date stands in. A date the module knows decides by the supply, so there it is refused.
    const knownFrom = countries.get(organization.country).meta.knowledgeFrom;
    const ownDate = receipt.serviceDateTo ?? receipt.issueDate;
    if (receipt.origin !== 'import' && !(ownDate !== null && ownDate < knownFrom)) {
      throw new ReceiptError('invalid_input', `rateByPaymentDate is for a receipt whose own date lies before ${knownFrom}, the first day the country module knows tax codes for, or that was imported from another system; the rate of any other receipt follows the date of its supply.`);
    }
    if (input.supplyDate !== undefined) throw new ReceiptError('invalid_input', 'Give either supplyDate or rateByPaymentDate, not both.');
    if (input.paymentDate < knownFrom) {
      throw new ReceiptError('payment_date_unknown_to_country', `The payment date ${input.paymentDate} lies before ${knownFrom}: the country module knows no tax codes for that day, so the receipt cannot be booked by its payment date.`);
    }
  }
  const supplyDate = input.rateByPaymentDate === true ? undefined : (input.supplyDate ?? receipt.serviceDateTo ?? receipt.issueDate ?? undefined);
  // Data, not interface text: supplier and document number as they are on the document (the entry's source type says it came from a
  // receipt; the screens put that in the user's language). Without both, the name of the file.
  const named = [receipt.supplierName, receipt.documentNumber].filter((part): part is string => part !== null && part !== '').join(' ');
  const description = input.description ?? (named !== '' ? named : (receipt.files[0]?.originalName ?? receipt.id)).slice(0, 500);
  // The tax of these lines is in the ledger already (ADR-0070): the payment books what was paid, without it.
  const owedBooked = receipt.owedTaxEntryId === null ? undefined : await codesOwedByRecipient(context, countries, supplyDate ?? input.paymentDate);
  const waiting = receipt.owedTaxEntryId === null ? [] : await waitingTax(context, receipt, receipt.owedTaxEntryId, sign);
  const lines: BookingLine[] = receipt.lines.map((line, index) => ({
    accountId: line.accountId ?? undefined,
    taxCodeKey: line.taxCodeKey as string,
    net: sign * line.net,
    tax: sign * line.tax,
    ...(line.asset !== null && { capitalise: true }),
    ...(line.privateShareBp > 0 && { privateShareBp: line.privateShareBp }),
    ...(owedBooked?.has(line.taxCodeKey as string) === true && { owedTaxBooked: true, owedTaxWaiting: waiting[index] ?? 0 }),
  }));
  const capitalised = receipt.lines.some((line) => line.asset !== null);
  if (capitalised) {
    // The country must support it, a credit note cannot be capitalised, and an organization whose chart predates the account gets it now.
    await assetRulesOf(context, countries, input.paymentDate);
    if (receipt.kind === 'credit_note') throw new LedgerError('asset_on_credit_note', 'A credit note cannot be capitalised.');
    await ensureSystemAccount(context, countries, 'fixed_assets', input.paymentDate, 'asset_account_missing');
  }

  let fx: ReceiptFxSnapshot | undefined;
  if (foreign && input.baseAmount !== undefined) {
    // An expense, and income whose VAT follows the supply: the day of the supply decides the rate; a supply after the payment (a prepayment)
    // cannot be looked up before it is made: the payment day. Income under cash-basis VAT: the day the money was received (ADR-0026 section 3,
    // ADR-0045 section 6); the tax profile of the payment day says which basis applies.
    const cashBasis = income && (await context.tx.get(TAX_PROFILE_STORE).at(input.paymentDate))?.vatBasis === 'cash';
    const day = !cashBasis && supplyDate !== undefined && supplyDate <= input.paymentDate ? supplyDate : input.paymentDate;
    if (input.vatRate !== undefined) {
      const vatRate = normalizeRate(input.vatRate);
      if (vatRate === undefined) throw new ReceiptError('invalid_input', `"${input.vatRate}" is not a rate: give a number greater than zero with at most 8 decimals, such as 1.0850.`);
      if (input.vatRateSource === 'import' && receipt.origin !== 'import') {
        throw new ReceiptError('invalid_input', 'The rate source import is for a receipt that was imported from another system.');
      }
      fx = { vatRate, vatRateDate: day, vatRateSource: input.vatRateSource === 'import' ? 'import' : 'manual', paidBase: input.baseAmount };
    } else {
      const found = await findFxRate(context, receipt.currency as string, day);
      fx = { vatRate: found.rate, vatRateDate: found.date, vatRateSource: found.source, paidBase: input.baseAmount };
    }
  }

  const plan = await planBooking(
    context,
    countries,
    {
      kind: income ? 'income_received' : 'expense_paid',
      paymentDate: input.paymentDate,
      supplyDate,
      // The date on the document (a credit note's own date included) decides the tax point of the input tax (ADR-0021); income has no input tax.
      invoiceDate: income ? undefined : (receipt.issueDate ?? undefined),
      paymentRole: input.paymentAccount,
      currency: receipt.currency as string,
      description,
      lines,
      ...(fx !== undefined && { fx: { vatRate: fx.vatRate, paidBase: fx.paidBase } }),
    },
    input.bankAccountId,
  );
  if (!income) await assertLowValueWithinLimit(context, countries, receipt, plan, input.paymentDate);
  const stated = fx !== undefined && income ? statedTaxWarning(receipt, plan, organization.baseCurrency) : undefined;
  const differs = await owedTaxPointWarning(context, receipt, lines, plan);
  const added = [stated, differs].filter((warning) => warning !== undefined);
  return { receipt, plan: added.length === 0 ? plan : { ...plan, warnings: [...plan.warnings, ...added] }, input, fx };
}

/**
 * What follows once the entry that holds the lines of a planned booking is stored: the rates, the link of the receipt to the entry and
 * the retention. The entry is the receipt's own (`storeReceiptBooking`) or one that several documents share (a settlement on a bank
 * transaction); its lines must carry the id of the receipt.
 */
export async function attachReceiptBooking(context: HandlerContext, countries: CountryRegistry, planned: ReceiptBookingPlan, entryId: string) {
  const { receipt, plan, input } = planned;
  const repo = repository(context);
  const organization = await organizationOf(context);
  // The category lines come first and in the order of the receipt's lines.
  await repo.snapshotRates(
    receipt.id,
    receipt.lines.map((line, index) => {
      const category = plan.result.categories[index];
      // A line whose tax was booked before carries no tax fields; its rate is that of its code all the same.
      return category?.lineIndex === undefined ? 0 : category.rateBp;
    }),
  );
  await repo.linkEntry(receipt.id, entryId, planned.fx);
  // A capitalised line becomes an asset that follows the entry (draft, active when posted, void when discarded or reversed).
  for (const [index, line] of receipt.lines.entries()) {
    if (line.asset === null) continue;
    await context.tx.get(ASSET_STORE).create({
      designation: line.asset.designation,
      assetClass: line.asset.assetClass,
      supplierName: receipt.supplierName,
      supplierAddress: line.asset.supplierAddress ?? null,
      acquisitionDate: input.supplyDate ?? receipt.serviceDateTo ?? receipt.issueDate ?? input.paymentDate,
      inServiceDate: line.asset.inServiceDate,
      cost: plan.result.lines[plan.result.categories[index]?.lineIndex ?? -1]?.amount ?? 0,
      usefulLifeYears: line.asset.usefulLifeYears,
      receiptId: receipt.id,
      receiptLine: line.position,
      journalEntryId: entryId,
    });
  }

  // Retention runs from the end of the year of the record: the later of the dates this receipt relates to.
  const dates = [input.paymentDate, receipt.issueDate, receipt.serviceDateTo].filter((date): date is string => date !== null);
  const latest = dates.reduce((a, b) => (a > b ? a : b));
  await repo.extendRetention(receipt.id, retainUntilSafe(countries, organization.country, latest, today(context)));

  return {
    receipt: await toDetailOutput(context, await requireReceipt(context, receipt.id)),
    warnings: plan.warnings.map(({ code, lineIndex, message }) => ({ code, lineIndex, message })),
  };
}

/** The second half of `receipt.book`: stores the draft entry, links it to the receipt and extends the retention. */
export async function storeReceiptBooking(context: HandlerContext, countries: CountryRegistry, planned: ReceiptBookingPlan) {
  const { receipt, plan } = planned;
  const entry = await context.tx.get(LEDGER_STORE).createDraft({
    entryDate: plan.result.entryDate,
    description: plan.result.description,
    sourceType: 'receipt',
    sourceId: receipt.id,
    lines: plan.result.lines.map((line) => ({ ...line, receiptId: receipt.id })),
  });
  return { ...(await attachReceiptBooking(context, countries, planned, entry.id)), entry: entryOutput.parse(entry) };
}

/** The logic of `receipt.book`: a draft entry for a ready receipt that was paid. Shared with the commands that book it for a bank transaction. */
export async function bookReceipt(context: HandlerContext, countries: CountryRegistry, input: BookReceiptInput) {
  return storeReceiptBooking(context, countries, await planReceiptBooking(context, countries, input));
}

export interface ImportedFileInput {
  readonly fileName: string;
  readonly contentBase64: string;
}

/**
 * The file of an imported receipt, ready to store: checked, written to the store, with its retention period. The period comes from
 * the country module for the date the record relates to; where the module cannot answer, the file keeps what a capture today
 * would get and the result says so. Shared by the receipts of closed years and of open years.
 */
export async function prepareImportedFile(
  context: HandlerContext,
  countries: CountryRegistry,
  maxFileBytes: number,
  given: ImportedFileInput | undefined,
  relatesTo: string,
): Promise<{ file: NewFileRecord | undefined; retentionBasis: 'record_date' | 'capture_date' | null; retentionExpired: boolean }> {
  if (given === undefined) return { file: undefined, retentionBasis: null, retentionExpired: false };
  const bytes = decodeBase64(given.contentBase64, maxFileBytes);
  const mimeType = checkUpload(bytes, { maxBytes: maxFileBytes });
  const organization = await organizationOf(context);
  let until: string;
  let retentionBasis: 'record_date' | 'capture_date';
  try {
    until = retainUntil(countries, organization.country, relatesTo);
    retentionBasis = 'record_date';
  } catch (error) {
    // Never invent a rule: where the module cannot answer, the file keeps what a capture today would get.
    if (!(error instanceof OutsideKnowledgeError)) throw error;
    until = retainUntil(countries, organization.country, today(context));
    retentionBasis = 'capture_date';
  }
  const blob = await context.tx.get(FILE_STORE).put(context.organizationId, bytes);
  return {
    file: {
      sha256: blob.sha256,
      size: blob.size,
      mimeType,
      originalName: sanitizeFileName(given.fileName),
      storageKey: blob.storageKey,
      source: 'import' as const,
      retainUntil: until,
    },
    retentionBasis,
    retentionExpired: until < today(context),
  };
}
