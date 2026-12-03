/**
 * Receipt commands (docs/DATA_MODEL.md 6, docs/spikes/0016-receipts-files-notes.md).
 * Country-neutral: the retention period, the tax codes and the posting rules come
 * from the country module of the organization through the `CountryRegistry`; the
 * bytes of files live behind the `FileStore` port.
 *
 * Scopes: `receipts:read` (list, get), `receipts:write` (capture, update, review,
 * book), `files:read` (the original document itself). The last one is separate on
 * purpose: giving an agent the document means giving it to whatever model the agent
 * runs on (docs/AI.md), which is a different decision from letting it see the
 * extracted fields.
 *
 *   inbox --update--> needs_review --mark_ready--> ready --book (draft entry)--> ready + draft
 *      \                  \                           \--journal.post--> booked
 *       \-----------------\--reject--> rejected --reopen--> needs_review | inbox
 *
 * The step from `ready` to `booked` is not a command: it is the posting of the
 * entry (see the migration), and it is undone by discarding the draft or
 * reversing the posted entry.
 */
import { COMMIT_HOOKS, defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import {
  FILE_ACCESS_LOG,
  FILE_STORE,
  FileError,
  base64Length,
  checkUpload,
  decodeBase64,
  DEFAULT_MAX_FILE_BYTES,
  FILE_ACCESS_KINDS,
  encodeBase64,
  sanitizeFileName,
  sha256Hex,
} from '@marie/files';
import { OutsideKnowledgeError } from '@marie/country-api';
import {
  ASSET_STORE,
  IMPORT_STORE,
  LEDGER_STORE,
  LedgerError,
  assetRulesOf,
  checkAssetChoice,
  ensureSystemAccount,
  entryOutput,
  findFxRate,
  normalizeRate,
  organizationOf,
  planBooking,
  type BookingLine,
  type BookingPlan,
} from '@marie/ledger';
import { z } from 'zod';
import { checkReceipt, type ReceiptCheck } from './checks.js';
import { evalBlock } from './derive-amounts.js';
import { FIELD_LEVELS, MODEL_FAILURE_CODES, fieldLevel, fieldUnchanged, problemOf, proposeFromPrediction, type ModelPrediction } from './extraction.js';
import { readStoredFile } from './file-content.js';
import {
  EXTRACTION_FIELD_NAMES,
  EXTRACTION_OUTCOMES,
  FILE_SOURCES,
  RECEIPT_KINDS,
  RECEIPT_ORIGINS,
  RECEIPT_STATUSES,
  RECEIPT_STORE,
  ReceiptError,
  type ExtractionSummary,
  type FileSource,
  type NewFileRecord,
  type NewReceiptLine,
  type ReceiptDetail,
  type ReceiptFxSnapshot,
  type ReceiptPatch,
  type ReceiptRecord,
  type ReceiptRepository,
} from './repository.js';
import { BUYER_NOT_ORGANIZATION, buyerIsNotOrganization, proposeFromStructured, type StructuredInvoice } from './structured.js';

const id = z.uuid();
const isoDate = z.iso.date();
const currency = z.string().regex(/^[A-Z]{3}$/, 'ISO 4217 code, upper case');
const minorUnits = z.int();
const actorOutput = z.object({ type: z.string(), id: z.string() });

const status = z.enum(RECEIPT_STATUSES);
const origin = z.enum(RECEIPT_ORIGINS);
const kind = z.enum(RECEIPT_KINDS);

const paymentHints = z
  .object({
    iban: z.string().min(1).max(34),
    reference: z.string().min(1).max(140),
    alreadyPaid: z.boolean(),
    note: z.string().min(1).max(300),
  })
  .partial()
  .strict();

const fileOutput = z.object({
  id,
  sha256: z.string(),
  size: z.int(),
  /** Decided from the content, never from the claim of the client. */
  mimeType: z.string(),
  originalName: z.string(),
  source: z.enum(FILE_SOURCES),
  retainUntil: isoDate,
  createdAt: z.string(),
});

const assetChoice = z.object({
  designation: z.string().min(1).max(200),
  /** Key of an asset class of the country module (asset.classes). */
  assetClass: z.string().min(1).max(100),
  /** The day the asset is put into service; its year starts the depreciation (half-year rule). */
  inServiceDate: isoDate,
  /** Useful life in whole years; not below the minimum of the class. */
  usefulLifeYears: z.int().min(1).max(100),
  /** Address of the supplier for the register, if the person wants it there; the receipt has no address field. */
  supplierAddress: z.string().min(1).max(300).nullable().optional(),
});

const lineOutput = z.object({
  position: z.int(),
  description: z.string(),
  accountId: id.nullable(),
  taxCodeKey: z.string().nullable(),
  net: minorUnits,
  tax: minorUnits,
  rateBpSnapshot: z.int().nullable(),
  /** Set: the line is capitalised as an asset when the receipt is booked (ADR-0028). */
  asset: assetChoice.nullable(),
  /** The old system marked the position as an asset (an import; ADR-0027 section 4). Only a hint for the person: it capitalises nothing. */
  importedAsset: z.boolean(),
});

const entryRefOutput = z.object({
  id,
  entryDate: isoDate,
  status: z.enum(['draft', 'posted']),
  sequenceNo: z.int().nullable(),
  reversesEntryId: id.nullable(),
});

const checkOutput = z.object({ code: z.string(), severity: z.enum(['error', 'warning']), message: z.string(), line: z.int().optional() });

const receiptOutput = z.object({
  id,
  status,
  /** `import`: brought in as booked from another system; frozen, with any number of entries (also none). */
  origin,
  kind,
  supplierName: z.string().nullable(),
  supplierVatId: z.string().nullable(),
  documentNumber: z.string().nullable(),
  issueDate: isoDate.nullable(),
  serviceDateFrom: isoDate.nullable(),
  serviceDateTo: isoDate.nullable(),
  dueDate: isoDate.nullable(),
  currency: currency.nullable(),
  netTotal: minorUnits.nullable(),
  taxTotal: minorUnits.nullable(),
  grossTotal: minorUnits.nullable(),
  paymentHints,
  rejectedReason: z.string().nullable(),
  reviewedAt: z.string().nullable(),
  reviewedBy: actorOutput.nullable(),
  createdAt: z.string(),
  createdBy: actorOutput,
  /** The entry `receipt.book` made: a draft while the receipt is `ready`, posted once it is `booked`. */
  journalEntryId: id.nullable(),
  /**
   * How a receipt in a foreign currency was converted when it was booked (ADR-0026), while the booking stands: `vatRate` (units of the
   * receipt's currency for 1 unit of the base currency) converted the tax base, it is the rate of `vatRateDate` from `vatRateSource`,
   * and `paidBase` is the amount of the base currency that moved for the whole document. Null for a receipt in the base currency and
   * for a receipt without a booking.
   */
  fx: z.object({ vatRate: z.string(), vatRateDate: isoDate, vatRateSource: z.enum(['ecb', 'manual']), paidBase: z.int() }).nullable(),
});

const problemsOutput = z.array(z.object({ code: z.string(), message: z.string() }));

const structuredExtractionOutput = z.object({
  method: z.literal('structured'),
  syntax: z.enum(['cii', 'ubl', 'ebinterface']),
  /** BT-24 (CII, UBL) or the ebInterface version, as the file says. */
  specification: z.string().nullable(),
  /** `pdf`: the e-invoice was an attachment of the PDF. */
  container: z.enum(['xml', 'pdf']),
  /** What the reader doubted; the parsed document itself is not part of any output (it is document content). */
  problems: problemsOutput,
  createdAt: z.string(),
});

const extractionFieldOutput = z.object({
  /** The field of the receipt the value was proposed for (`servicePeriod`: both service dates; `lines`: the lines taken from the tax breakdown). */
  name: z.enum(EXTRACTION_FIELD_NAMES),
  /** A rule value from 0 to 1 that the extractor computed from checks of the document (found in its text, role, arithmetic, format). It is NOT a probability: 0.95 does not mean "right 95 times in 100". Null: none was given. */
  confidence: z.number().min(0).max(1).nullable(),
  /** `supported` (0.90 or more), `check` (look at it), `doubt` (under 0.50). The page shows the level, never the number. */
  level: z.enum(FIELD_LEVELS),
  /** The checks behind the confidence, as codes (`grounded`, `not_grounded`, `arithmetic_failed`, `role_conflict`, `no_text_layer`, ...). */
  reasons: z.array(z.string()),
  /** The receipt still holds the value the model proposed for this field (not changed by a person since). The value itself is never output. */
  unchanged: z.boolean(),
});

const modelExtractionOutput = z.object({
  method: z.literal('model'),
  /** `applied`: the values went into the receipt (a proposal). `not_applied`: the receipt had been changed meanwhile and was left alone. `failed`: no values. */
  outcome: z.enum(EXTRACTION_OUTCOMES),
  provider: z.string(),
  model: z.string(),
  modelDigest: z.string().nullable(),
  /** The version of the extractor's prompt, schema and post-processing. */
  pipelineVersion: z.string(),
  durationMs: z.int(),
  problems: problemsOutput,
  /** One entry per value the model proposed. The proposed values are document content and are not output. */
  fields: z.array(extractionFieldOutput),
  createdAt: z.string(),
});

const extractionOutput = z.discriminatedUnion('method', [structuredExtractionOutput, modelExtractionOutput]);

/** The summary of the latest run as output: for a model run, the level and `unchanged` per field; never the proposed values. */
function toExtractionOutput(detail: ReceiptDetail): z.output<typeof extractionOutput> | null {
  const run: ExtractionSummary | null = detail.extraction;
  if (run === null) return null;
  if (run.method === 'structured') return { ...run, problems: [...run.problems] };
  return {
    ...run,
    problems: [...run.problems],
    fields: run.fields.map((field) => ({
      name: field.name,
      confidence: field.confidence,
      level: fieldLevel(field.confidence, field.reasons),
      reasons: [...field.reasons],
      unchanged: fieldUnchanged(detail, field),
    })),
  };
}

const receiptDetailOutput = receiptOutput.extend({
  files: z.array(fileOutput),
  lines: z.array(lineOutput),
  /** The booking and, if it was reversed, the reversal: every entry whose lines carry this receipt. */
  entries: z.array(entryRefOutput),
  /** The latest run that read values out of the file (ADR-0029); null when none did. */
  extraction: extractionOutput.nullable(),
  /** What stands in the way of `mark_ready` (errors) and what to look at (warnings). */
  checks: z.array(checkOutput),
});

/** Whether a model can read documents on this installation and whether it is reading this receipt now. */
const extractionStateOutput = z.object({
  providerOn: z.boolean(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  /** A job is queued or working for this receipt. When it ends the receipt has a new run (the page asks again until then). */
  jobRunning: z.boolean(),
});

const receiptWithStateOutput = receiptDetailOutput.extend({ extractionState: extractionStateOutput });

type DetailOutput = z.output<typeof receiptDetailOutput>;

const lineInput = z.object({
  description: z.string().min(1).max(300),
  /** The category: an expense account. Needed before the receipt is marked ready. */
  accountId: id.nullable().default(null),
  /** Needed before the receipt is marked ready. */
  taxCodeKey: z.string().min(1).max(100).nullable().default(null),
  /** Net amount as on the document, minor units (a credit note: the positive amount credited). */
  net: minorUnits,
  /** Tax as shown on the document; 0 where there is none. Under reverse charge the document shows none. */
  tax: minorUnits.default(0),
  /**
   * Capitalise the line as an asset instead of booking it as an expense (ADR-0028): its cost (net plus input tax that is not deductible) goes to
   * the account "Anlagevermögen" when the receipt is booked, and the asset register gets an entry that follows the booking. The category may then
   * be left out. Not for a credit note. Refused above the low-value limit when it is not set and the category is "low-value assets".
   */
  asset: assetChoice.nullable().default(null),
});

const reasonCode = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'a reason is a code, not text');
/** A predicted value as the extractor gives it; `null` says the document does not have it. Fields of the extractor that a receipt has no use for are dropped. */
const predicted = <T extends z.ZodType>(value: T) =>
  z.object({ value: value.nullable(), confidence: z.number().min(0).max(1).optional(), reasons: z.array(reasonCode).max(16).optional() });

const predictionInput = z.object({
  fields: z.object({
    supplierName: predicted(z.string().max(2000)).optional(),
    supplierVatId: predicted(z.string().max(200)).optional(),
    documentNumber: predicted(z.string().max(500)).optional(),
    issueDate: predicted(isoDate).optional(),
    serviceDate: predicted(z.object({ from: isoDate, to: isoDate })).optional(),
    dueDate: predicted(isoDate).optional(),
    currency: predicted(currency).optional(),
    net: predicted(minorUnits).optional(),
    tax: predicted(minorUnits).optional(),
    gross: predicted(minorUnits).optional(),
    taxBreakdown: predicted(z.array(z.object({ rateBp: z.int().min(0).max(10_000), base: minorUnits, tax: minorUnits })).max(50)).optional(),
    iban: predicted(z.string().max(200)).optional(),
    paymentReference: predicted(z.string().max(1000)).optional(),
    documentKind: predicted(kind).optional(),
  }),
}) satisfies z.ZodType<ModelPrediction>;

function repository(context: HandlerContext): ReceiptRepository {
  return context.tx.get(RECEIPT_STORE);
}

async function toDetailOutput(context: HandlerContext, detail: ReceiptDetail): Promise<DetailOutput> {
  const organization = await organizationOf(context);
  // The checks are about booking a receipt; an imported one is kept as booked elsewhere and is never booked here.
  const checks: ReceiptCheck[] = detail.status === 'imported' ? [] : checkReceipt(detail, { baseCurrency: organization.baseCurrency });
  return receiptDetailOutput.parse({ ...detail, extraction: toExtractionOutput(detail), checks });
}

/** The receipt with what a page needs to know about the model: is a provider on, is a job reading this receipt (`asking`: one was asked for in this command). Every command that answers with the receipt uses it. */
async function toDetailWithState(context: HandlerContext, extraction: ReceiptCommandOptions['extraction'], detail: ReceiptDetail, asking = false) {
  const provider = extraction?.provider();
  return {
    ...(await toDetailOutput(context, detail)),
    extractionState: {
      providerOn: provider !== undefined,
      provider: provider?.provider ?? null,
      model: provider?.model ?? null,
      jobRunning: asking || (extraction?.isBusy(context.organizationId, detail.id) ?? false),
    },
  };
}

function toRecordOutput(record: ReceiptRecord): z.output<typeof receiptOutput> {
  return receiptOutput.parse(record);
}

const today = (context: HandlerContext): string => context.now.toISOString().slice(0, 10);

/** Receipts that may still be edited, reviewed or rejected: not booked, no booking draft. */
function assertEditable(receipt: ReceiptDetail): void {
  if (receipt.status === 'imported') {
    throw new ReceiptError('frozen', 'The receipt was imported as booked from another system and cannot be changed.');
  }
  if (receipt.status === 'booked' || receipt.journalEntryId !== null) {
    throw new ReceiptError('frozen', 'The receipt is booked or has a booking draft; discard the draft (or reverse the entry) before changing it.');
  }
  if (receipt.status === 'rejected' || receipt.status === 'duplicate') {
    throw new ReceiptError('wrong_status', `The receipt is ${receipt.status}; reopen it first.`);
  }
}

async function requireReceipt(context: HandlerContext, receiptId: string): Promise<ReceiptDetail> {
  const receipt = await repository(context).get(receiptId);
  if (receipt === undefined) throw new ReceiptError('not_found', `No receipt ${receiptId}.`);
  return receipt;
}

/** The last day the country module says the record must be kept, for a record that relates to this date. */
function retainUntil(countries: CountryRegistry, country: string, date: string): string {
  return countries.get(country).retention.retainUntil('receipt', date);
}

/** Retention date for `date`, falling back to `fallbackDate` when `date` lies outside the country module's knowledge range. */
function retainUntilSafe(countries: CountryRegistry, country: string, date: string, fallbackDate: string): string {
  try {
    return retainUntil(countries, country, date);
  } catch (error) {
    if (!(error instanceof OutsideKnowledgeError)) throw error;
    return retainUntil(countries, country, fallbackDate);
  }
}

/** Non-content receipt metadata for audit outputs on capture/extract (ADR-0030). */
function redactReceiptForAudit(receipt: z.output<typeof receiptWithStateOutput>) {
  return {
    id: receipt.id,
    status: receipt.status,
    kind: receipt.kind,
    origin: receipt.origin,
    currency: receipt.currency,
    fileIds: receipt.files.map((file) => file.id),
    lineCount: receipt.lines.length,
    extraction:
      receipt.extraction === null
        ? null
        : receipt.extraction.method === 'structured'
          ? { method: receipt.extraction.method, syntax: receipt.extraction.syntax, container: receipt.extraction.container }
          : { method: receipt.extraction.method, outcome: receipt.extraction.outcome, provider: receipt.extraction.provider, model: receipt.extraction.model },
    extractionState: receipt.extractionState,
  };
}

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
}

/** A booking worked out but not stored: what `receipt.book` would make of a ready receipt. */
export interface ReceiptBookingPlan {
  readonly receipt: ReceiptDetail;
  readonly plan: BookingPlan;
  readonly input: BookReceiptInput;
  /** The conversion of a foreign-currency receipt, stored with the link to the entry. */
  readonly fx?: ReceiptFxSnapshot | undefined;
}

/**
 * A line that is not capitalised may not sit on the low-value category above the limit of the country (ADR-0028). The cost the limit
 * is compared with is what the booking puts on the category: net where the input tax is deductible, gross otherwise.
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
    if (line.asset !== null) return;
    const account = accounts.find((candidate) => candidate.id === line.accountId);
    if (account?.templateKey !== rules.lowValueCategoryKey) return;
    const cost = Math.abs(plan.result.lines[index]?.amount ?? 0);
    const suggestion = rules.suggestCapitalise(cost, plan.result.categories[index]?.inputTaxDeductible ?? true);
    if (suggestion.suggestion === 'capitalise') {
      throw new LedgerError(
        'capitalise_required',
        `Line ${line.position}: the cost ${cost} is above the low-value limit ${suggestion.limit} (${suggestion.basis}, ${rules.lowValueSource.citation}); capitalise the line as an asset or choose another category.`,
      );
    }
  });
}

/**
 * The first half of `receipt.book`: checks that the receipt can be booked and works out the entry (posting policy, nothing stored).
 * Commands that book a receipt for a reason of their own (a bank transaction) look at the plan before they store it.
 */
export async function planReceiptBooking(context: HandlerContext, countries: CountryRegistry, input: BookReceiptInput): Promise<ReceiptBookingPlan> {
  const receipt = await requireReceipt(context, input.id);
  if (receipt.status === 'booked') throw new ReceiptError('already_booked', 'The receipt is booked already; reverse its entry to book it again.');
  if (receipt.journalEntryId !== null) {
    throw new ReceiptError('already_booked', `The receipt already has a booking draft (entry ${receipt.journalEntryId}); post it, or discard it to book again.`);
  }
  if (receipt.status !== 'ready') throw new ReceiptError('wrong_status', `The receipt is ${receipt.status}; only a ready receipt can be booked.`);

  const organization = await organizationOf(context);
  const errors = checkReceipt(receipt, { baseCurrency: organization.baseCurrency }).filter((check) => check.severity === 'error');
  if (errors.length > 0) throw new ReceiptError('not_ready', `The receipt cannot be booked: ${errors.map((check) => check.message).join(' ')}`);

  const foreign = receipt.currency !== organization.baseCurrency;
  if (foreign) {
    if (input.baseAmount === undefined) {
      throw new ReceiptError('invalid_input', `The receipt is in ${receipt.currency}: give baseAmount, the amount in ${organization.baseCurrency} that was paid for the whole document.`);
    }
  } else if (input.baseAmount !== undefined || input.vatRate !== undefined) {
    throw new ReceiptError('invalid_input', `baseAmount and vatRate are for a receipt in a foreign currency; this one is in ${organization.baseCurrency}.`);
  }
  const sign = receipt.kind === 'credit_note' ? -1 : 1;
  if (input.rateByPaymentDate === true) {
    if (receipt.origin !== 'import') throw new ReceiptError('invalid_input', 'rateByPaymentDate is for a receipt that was imported from another system; the rate of any other receipt follows the date of its supply.');
    if (input.supplyDate !== undefined) throw new ReceiptError('invalid_input', 'Give either supplyDate or rateByPaymentDate, not both.');
  }
  const supplyDate = input.rateByPaymentDate === true ? undefined : (input.supplyDate ?? receipt.serviceDateTo ?? receipt.issueDate ?? undefined);
  // Data, not interface text: supplier and document number as they are on the document (the entry's source type says it came from a
  // receipt; the screens put that in the user's language). Without both, the name of the file.
  const named = [receipt.supplierName, receipt.documentNumber].filter((part): part is string => part !== null && part !== '').join(' ');
  const description = (named !== '' ? named : (receipt.files[0]?.originalName ?? receipt.id)).slice(0, 500);
  const lines: BookingLine[] = receipt.lines.map((line) => ({
    accountId: line.accountId ?? undefined,
    taxCodeKey: line.taxCodeKey as string,
    net: sign * line.net,
    tax: sign * line.tax,
    ...(line.asset !== null && { capitalise: true }),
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
    // The day of the supply decides the rate; a supply after the payment (a prepayment) cannot be looked up before it is made: the payment day.
    const day = supplyDate !== undefined && supplyDate <= input.paymentDate ? supplyDate : input.paymentDate;
    if (input.vatRate !== undefined) {
      const vatRate = normalizeRate(input.vatRate);
      if (vatRate === undefined) throw new ReceiptError('invalid_input', `"${input.vatRate}" is not a rate: give a number greater than zero with at most 8 decimals, such as 1.0850.`);
      fx = { vatRate, vatRateDate: day, vatRateSource: 'manual', paidBase: input.baseAmount };
    } else {
      const found = await findFxRate(context, receipt.currency as string, day);
      fx = { vatRate: found.rate, vatRateDate: found.date, vatRateSource: found.source, paidBase: input.baseAmount };
    }
  }

  const plan = await planBooking(
    context,
    countries,
    {
      kind: 'expense_paid',
      paymentDate: input.paymentDate,
      supplyDate,
      // The date on the document (a credit note's own date included) decides the tax point of the input tax (ADR-0021).
      invoiceDate: receipt.issueDate ?? undefined,
      paymentRole: input.paymentAccount,
      currency: receipt.currency as string,
      description,
      lines,
      ...(fx !== undefined && { fx: { vatRate: fx.vatRate, paidBase: fx.paidBase } }),
    },
    input.bankAccountId,
  );
  await assertLowValueWithinLimit(context, countries, receipt, plan, input.paymentDate);
  return { receipt, plan, input, fx };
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
    receipt.lines.map((_line, index) => plan.result.lines[index]?.tax?.rateBp ?? 0),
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
      cost: plan.result.lines[index]?.amount ?? 0,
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
async function prepareImportedFile(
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

/**
 * What the commands need of the job that reads a document with a model (ADR-0030 section 3). The server owns the job: this package knows no
 * extractor and no HTTP. The queue is in memory; `reserve` takes the place of a receipt synchronously, `start` runs after the commit of the
 * command that reserved it, `release` gives the place back when that command was rolled back (the same pattern as the import run).
 */
export interface ExtractionPort {
  /** The provider that is on, or undefined when none is: the "no AI" mode. */
  provider(): { readonly provider: string; readonly model: string } | undefined;
  /** A job is queued or working for this receipt. */
  isBusy(organizationId: string, receiptId: string): boolean;
  /** Takes the place of the receipt; false when it has one already. */
  reserve(organizationId: string, receiptId: string): boolean;
  release(organizationId: string, receiptId: string): void;
  /** Starts the reserved job; returns at once, the work goes on in the background and ends in `receipt.store_extraction`. */
  start(request: ExtractionRequest): void;
}

export interface ExtractionRequest {
  readonly organizationId: string;
  readonly receiptId: string;
  readonly fileId: string;
  /** Where the store keeps the bytes (internal). */
  readonly storageKey: string;
  readonly mimeType: string;
  /** The person the job acts as: the one who captured, or the user an agent acts for. */
  readonly userId: string;
}

export interface ReceiptCommandOptions {
  /** Largest file accepted, in bytes. Default 20 MB. */
  readonly maxFileBytes?: number;
  /**
   * Reads a structured e-invoice (XML, or a PDF with an attached one) out of the bytes of a new file (ADR-0029); undefined when there
   * is none. The server passes it: this package has no parser. An error from it never stops a capture.
   */
  readonly readStructured?: ((bytes: Uint8Array, mimeType: string) => Promise<StructuredInvoice | undefined>) | undefined;
  /**
   * The VAT id of the organization, to compare with the buyer of a read e-invoice (`buyer_not_organization`); null or absent:
   * nothing is compared.
   */
  readonly ownVatId?: ((context: HandlerContext) => Promise<string | null>) | undefined;
  /** The job that reads a document with a model (ADR-0030); absent: nothing is ever extracted by a model. */
  readonly extraction?: ExtractionPort | undefined;
}

/** Types a model can read: pages as images. An XML file without a structured invoice is not one. */
const MODEL_READABLE = /^(application\/pdf|image\/(jpeg|png))$/;

function personOf(context: HandlerContext): string | undefined {
  return context.actor.type === 'user' ? context.actor.id : context.actor.onBehalfOfUserId;
}

export function registerReceiptCommands(registry: CommandRegistry, countries: CountryRegistry, options: ReceiptCommandOptions = {}): void {
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const extraction = options.extraction;

  const withState = (context: HandlerContext, detail: ReceiptDetail, asking = false) => toDetailWithState(context, extraction, detail, asking);

  registry.register(
    defineCommand({
      name: 'receipt.capture',
      description:
        'Store an incoming document (PDF, JPEG, PNG or XML, base64) as a receipt in the inbox. The type is decided from the content, ' +
        'not from the name. If the same bytes were captured before, nothing is stored again and the result points to the existing receipt (duplicateOf). ' +
        'If the file is or contains a structured e-invoice (CII/ZUGFeRD/Factur-X, UBL, ebInterface; XML, or a PDF with an attached XML), its values ' +
        'are proposed: the receipt then starts in needs_review with header, payment hints and one line per VAT breakdown row (no category, no tax code), ' +
        'and the result says where they came from (extraction). Otherwise, when a local model is on (extractionState.providerOn), a job reads the document in the background after this command: the receipt stays in the inbox until the job ends (extractionState.jobRunning), then it is in needs_review with the values the model read as a proposal, each with a level (see receipt.get), or it has a failed run and stays in the inbox. Without a model nothing is extracted: enter the values with receipt.update. Nothing is ever ready or booked by capture.',
      input: z.object({
        /** Metadata only: shortened and cleaned, never used as a path. */
        fileName: z.string().min(1).max(1000),
        contentBase64: z.string().min(1).max(base64Length(maxFileBytes)).optional(),
        /** Defaults from the channel the call came in on. */
        source: z.enum(FILE_SOURCES).optional(),
        kind: kind.default('invoice'),
      }),
      output: z.object({
        /** False when the bytes existed already. */
        created: z.boolean(),
        /** The receipt that holds these bytes already, if any. Then `receipt` is that one. */
        duplicateOf: id.nullable(),
        receipt: receiptWithStateOutput,
      }),
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.reject',
      // The audit log says what was offered, not the document again.
      auditInput: (input, context) => {
        const bytes =
          context?.rawUpload !== undefined
            ? context.rawUpload
            : input.contentBase64 !== undefined
              ? Buffer.from(input.contentBase64, 'base64')
              : new Uint8Array();
        return { fileName: input.fileName, source: input.source ?? null, kind: input.kind, size: bytes.length, sha256: sha256Hex(bytes) };
      },
      auditOutput: (output) => ({ created: output.created, duplicateOf: output.duplicateOf, receipt: redactReceiptForAudit(output.receipt) }),
      handler: async (input, context) => {
        if (context.rawUpload !== undefined && context.rawUpload.length > maxFileBytes) {
          throw new FileError('file_too_large', `The file is larger than the limit of ${maxFileBytes} bytes.`);
        }
        const bytes =
          context.rawUpload ?? (input.contentBase64 !== undefined ? decodeBase64(input.contentBase64, maxFileBytes) : undefined);
        if (bytes === undefined || bytes.length === 0) {
          throw new FileError('empty_file', 'Either contentBase64 or a raw upload is required.');
        }
        const mimeType = checkUpload(bytes, { maxBytes: maxFileBytes });
        const sha256 = sha256Hex(bytes);
        const repo = repository(context);

        const existing = await repo.findByContent(sha256);
        if (existing !== undefined) {
          // Nothing new is recorded. But if the store lost the bytes (a disk that was restored from an old backup),
          // this upload is the chance to put them back: the same hash, the same key, written without overwriting.
          const store = context.tx.get(FILE_STORE);
          const known = existing.files.find((file) => file.sha256 === sha256);
          if (known !== undefined && !(await store.exists(context.organizationId, known.storageKey))) {
            await store.put(context.organizationId, bytes);
          }
          return { created: false, duplicateOf: existing.id, receipt: await withState(context, existing) };
        }

        const organization = await organizationOf(context);
        const source: FileSource = input.source ?? (context.channel === 'mcp' ? 'mcp' : context.channel === 'mail' ? 'mail' : 'upload');
        // Bytes first: the database refuses nothing about them, and a rolled-back command leaves at most a harmless orphan.
        const blob = await context.tx.get(FILE_STORE).put(context.organizationId, bytes);
        let invoice: StructuredInvoice | undefined;
        if (options.readStructured !== undefined) {
          try {
            invoice = await options.readStructured(bytes, mimeType);
          } catch {
            invoice = undefined; // a reader that fails never stops the capture
          }
        }
        const proposal = invoice === undefined ? undefined : proposeFromStructured(invoice, input.kind);
        let notForUs = false;
        if (invoice !== undefined && invoice.buyer?.vatId != null && options.ownVatId !== undefined) {
          try {
            notForUs = buyerIsNotOrganization(invoice, await options.ownVatId(context));
          } catch {
            notForUs = false; // a lookup that fails never stops a capture
          }
        }
        const { receipt, duplicate } = await repo.createFromFile({
          file: {
            sha256: blob.sha256,
            size: blob.size,
            mimeType,
            originalName: sanitizeFileName(input.fileName),
            storageKey: blob.storageKey,
            source,
            retainUntil: retainUntil(countries, organization.country, today(context)),
          },
          kind: proposal?.kind ?? input.kind,
          ...(invoice !== undefined &&
            proposal !== undefined && {
              proposal: { patch: proposal.patch, lines: proposal.lines },
              extraction: {
                method: 'structured' as const,
                syntax: invoice.syntax,
                specification: invoice.specification,
                container: invoice.container,
                result: invoice,
                problems: [
                  ...invoice.problems,
                  ...proposal.extraProblems,
                  ...(notForUs ? [{ code: BUYER_NOT_ORGANIZATION, message: 'The buyer VAT id of the e-invoice differs from the VAT id of the organization.' }] : []),
                ].map((problem) => ({ code: problem.code, message: problem.message })),
              },
            }),
        });
        if (!duplicate && proposal?.patch.issueDate !== undefined && proposal.patch.issueDate !== null) {
          // As receipt.update does: the file is kept for the period that follows the date of the document.
          await repo.extendRetention(receipt.id, retainUntilSafe(countries, organization.country, proposal.patch.issueDate, today(context)));
        }
        // No structured values and a model is on: it reads the document after this command has committed, never inside it.
        let asking = false;
        const file = receipt.files[0];
        const userId = personOf(context);
        if (!duplicate && proposal === undefined && extraction?.provider() !== undefined && MODEL_READABLE.test(mimeType) && file !== undefined && userId !== undefined) {
          if (extraction.reserve(context.organizationId, receipt.id)) {
            asking = true;
            const request = { organizationId: context.organizationId, receiptId: receipt.id, fileId: file.id, storageKey: file.storageKey, mimeType, userId };
            context.tx.get(COMMIT_HOOKS).add(
              () => extraction.start(request),
              () => extraction.release(context.organizationId, receipt.id),
            );
          }
        }
        return { created: !duplicate, duplicateOf: duplicate ? receipt.id : null, receipt: await withState(context, (await repo.get(receipt.id)) ?? receipt, asking) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.extract',
      description:
        'Ask a local model to read the document of a receipt that is still in the inbox (a retry after a failed run, or a receipt captured before the model was turned on). ' +
        'The command returns at once; a job reads the document in the background (minutes at most) and then moves the receipt to needs_review with the values as a proposal, ' +
        'or stores a failed run. Poll receipt.get: extractionState.jobRunning is true meanwhile. Refused: no_provider (no model is on in this installation), wrong_status ' +
        '(the receipt is not in the inbox), structured_run (its values were read from a structured e-invoice: the model is never used for those), job_running (a job is working for this receipt already).',
      input: z.object({ id }),
      output: receiptWithStateOutput,
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.reject',
      auditOutput: (output) => redactReceiptForAudit(output),
      handler: async ({ id: receiptId }, context) => {
        if (extraction === undefined || extraction.provider() === undefined) throw new ReceiptError('no_provider', 'No extraction provider is on in this installation.');
        const receipt = await requireReceipt(context, receiptId);
        if (receipt.status !== 'inbox') throw new ReceiptError('wrong_status', `The receipt is ${receipt.status}; only a receipt in the inbox can be read by a model.`);
        if (receipt.extraction?.method === 'structured') throw new ReceiptError('structured_run', 'The values of this receipt were read from a structured e-invoice; a model is not used for it.');
        const file = receipt.files[0];
        if (file === undefined) throw new ReceiptError('file_not_found', 'The receipt has no file.');
        if (!MODEL_READABLE.test(file.mimeType)) throw new ReceiptError('invalid_input', `A model reads PDF, JPEG and PNG documents, not ${file.mimeType}.`);
        const userId = personOf(context);
        if (userId === undefined) throw new ReceiptError('invalid_input', 'The model reads as a person; this caller acts for none.');
        if (!extraction.reserve(context.organizationId, receiptId)) throw new ReceiptError('job_running', 'A job is reading this receipt already.');
        const request = { organizationId: context.organizationId, receiptId, fileId: file.id, storageKey: file.storageKey, mimeType: file.mimeType, userId };
        context.tx.get(COMMIT_HOOKS).add(
          () => extraction.start(request),
          () => extraction.release(context.organizationId, receiptId),
        );
        return withState(context, receipt, true);
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.store_extraction',
      description:
        'For the extraction job of the server only (channel job; every other caller is refused with job_only): stores a run of a local model for the file of a receipt and, ' +
        'when the receipt is still in the inbox, proposes its values (header, payment hints, one line per row of the tax breakdown whose arithmetic passed; no category, no tax code) ' +
        'and moves it to needs_review. If the receipt was changed meanwhile, the run is kept and the receipt is left alone (outcome not_applied). A failed run (result.status failed) ' +
        'stores a problem code and no values. The confidence in the input is a rule value, not a probability. Neither the proposed values nor the receipt are part of the audit log or of the output; read the result with receipt.get.',
      input: z.object({
        receiptId: id,
        fileId: id,
        provider: z.string().min(1).max(50),
        model: z.string().min(1).max(200),
        modelDigest: z.string().min(1).max(200).nullable(),
        pipelineVersion: z.string().min(1).max(100),
        durationMs: z.int().min(0).max(86_400_000),
        result: z.discriminatedUnion('status', [
          z.object({ status: z.literal('read'), prediction: predictionInput }),
          z.object({ status: z.literal('failed'), failure: z.enum(MODEL_FAILURE_CODES) }),
        ]),
      }),
      // Not the receipt: the audit log keeps the output too, and the values of a proposal are document content.
      output: z.object({ outcome: z.enum(EXTRACTION_OUTCOMES), fieldsStored: z.int() }),
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.update',
      channels: ['job'],
      // What was offered, not what was read: the audit log is kept for good and the proposed values are document content.
      auditInput: (input) => ({
        receiptId: input.receiptId,
        fileId: input.fileId,
        provider: input.provider,
        model: input.model,
        pipelineVersion: input.pipelineVersion,
        durationMs: input.durationMs,
        status: input.result.status,
        ...(input.result.status === 'failed' && { failure: input.result.failure }),
        ...(input.result.status === 'read' && { fieldsGiven: Object.entries(input.result.prediction.fields).filter(([, field]) => field?.value != null).map(([name]) => name) }),
      }),
      handler: async (input, context) => {
        if (context.channel !== 'job') throw new ReceiptError('job_only', 'Only the extraction job of the server stores a model run.');
        const repo = repository(context);
        await repo.lockForUpdate(input.receiptId);
        const receipt = await requireReceipt(context, input.receiptId);
        if (!receipt.files.some((file) => file.id === input.fileId)) throw new ReceiptError('file_not_found', 'No such file.');
        const run = { receiptId: input.receiptId, fileId: input.fileId, provider: input.provider, model: input.model, modelDigest: input.modelDigest, pipelineVersion: input.pipelineVersion, durationMs: input.durationMs };

        if (input.result.status === 'failed') {
          await repo.addModelRun({ ...run, outcome: 'failed', problems: [problemOf(input.result.failure)], fields: [] });
          return { outcome: 'failed' as const, fieldsStored: 0 };
        }
        const proposal = proposeFromPrediction(input.result.prediction, receipt.kind);
        const open = receipt.status === 'inbox' && receipt.journalEntryId === null;
        if (!open) {
          await repo.addModelRun({ ...run, outcome: 'not_applied', problems: [...proposal.problems, problemOf('not_applied')], fields: proposal.fields });
          return { outcome: 'not_applied' as const, fieldsStored: proposal.fields.length };
        }
        if (Object.values(proposal.patch).some((value) => value !== undefined)) await repo.updateHeader(input.receiptId, proposal.patch);
        if (proposal.lines.length > 0) await repo.replaceLines(input.receiptId, proposal.lines);
        await repo.setStatus(input.receiptId, { status: 'needs_review', reviewedBy: null, rejectedReason: null });
        await repo.addModelRun({ ...run, outcome: 'applied', problems: proposal.problems, fields: proposal.fields });
        if (proposal.patch.issueDate !== undefined && proposal.patch.issueDate !== null) {
          const organization = await organizationOf(context);
          await repo.extendRetention(input.receiptId, retainUntilSafe(countries, organization.country, proposal.patch.issueDate, today(context)));
        }
        return { outcome: 'applied' as const, fieldsStored: proposal.fields.length };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.update',
      description:
        'Enter or correct the data of a receipt by hand: header fields (null clears one) and, if given, all lines (replacing the earlier ones). ' +
        'Moves a ready receipt back to needs_review. Not possible once the receipt has a booking draft or is booked.',
      input: z
        .object({
          id,
          kind: kind.optional(),
          supplierName: z.string().min(1).max(300).nullable().optional(),
          supplierVatId: z.string().min(1).max(50).nullable().optional(),
          documentNumber: z.string().min(1).max(100).nullable().optional(),
          issueDate: isoDate.nullable().optional(),
          serviceDateFrom: isoDate.nullable().optional(),
          serviceDateTo: isoDate.nullable().optional(),
          dueDate: isoDate.nullable().optional(),
          currency: currency.nullable().optional(),
          netTotal: minorUnits.nullable().optional(),
          taxTotal: minorUnits.nullable().optional(),
          grossTotal: minorUnits.nullable().optional(),
          paymentHints: paymentHints.optional(),
          lines: z.array(lineInput).max(100).optional(),
        })
        .refine((value) => Object.keys(value).some((key) => key !== 'id'), { message: 'Give at least one field to change.' }),
      output: receiptWithStateOutput,
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.update',
      handler: async (input, context) => {
        const repo = repository(context);
        const receipt = await requireReceipt(context, input.id);
        assertEditable(receipt);
        const { id: receiptId, lines, ...fields } = input;

        const from = fields.serviceDateFrom === undefined ? receipt.serviceDateFrom : fields.serviceDateFrom;
        const to = fields.serviceDateTo === undefined ? receipt.serviceDateTo : fields.serviceDateTo;
        if (from !== null && to !== null && to < from) throw new ReceiptError('invalid_input', 'The service period ends before it starts.');

        if (lines !== undefined) {
          const accounts = await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false });
          if (lines.some((line) => line.asset !== null)) {
            const kindNow = fields.kind ?? receipt.kind;
            const rules = await assetRulesOf(context, countries, fields.issueDate ?? receipt.issueDate ?? today(context));
            lines.forEach((line, index) => {
              if (line.asset === null) return;
              if (kindNow === 'credit_note') throw new LedgerError('asset_on_credit_note', `Line ${index + 1}: a credit note cannot be capitalised.`);
              checkAssetChoice(rules, line.asset, `Line ${index + 1}`);
            });
          }
          lines.forEach((line, index) => {
            if (line.accountId === null) return;
            const account = accounts.find((candidate) => candidate.id === line.accountId);
            if (account === undefined) throw new ReceiptError('unknown_account', `Line ${index + 1}: no account ${line.accountId}.`);
            if (!account.active) throw new ReceiptError('inactive_account', `Line ${index + 1}: account ${account.key} is archived.`);
            if (account.kind !== 'expense') throw new ReceiptError('invalid_input', `Line ${index + 1}: account ${account.key} is ${account.kind}; a receipt line needs an expense category.`);
          });
        }

        const patch: ReceiptPatch = fields;
        if (Object.values(patch).some((value) => value !== undefined)) await repo.updateHeader(receiptId, patch);
        if (lines !== undefined) {
          const newLines: NewReceiptLine[] = lines.map((line) => ({ description: line.description, accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: line.net, tax: line.tax, asset: line.asset }));
          await repo.replaceLines(receiptId, newLines);
        }
        // Data changed: whatever review there was no longer covers it.
        await repo.setStatus(receiptId, { status: 'needs_review', reviewedBy: null, rejectedReason: null });
        if (fields.issueDate !== undefined && fields.issueDate !== null) {
          const organization = await organizationOf(context);
          await repo.extendRetention(receiptId, retainUntilSafe(countries, organization.country, fields.issueDate, today(context)));
        }
        return withState(context, await requireReceipt(context, receiptId));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.mark_ready',
      description:
        'Declare the entered data complete and consistent: the receipt becomes ready to book, and who said so is recorded. ' +
        'Refused with the list of problems when something needed for booking is missing. Warnings (sums that differ by more than one minor unit per line) do not stop it.',
      input: z.object({ id }),
      output: receiptWithStateOutput,
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.update',
      handler: async ({ id: receiptId }, context) => {
        const receipt = await requireReceipt(context, receiptId);
        if (receipt.status === 'ready') return withState(context, receipt);
        assertEditable(receipt);
        const organization = await organizationOf(context);
        const errors = checkReceipt(receipt, { baseCurrency: organization.baseCurrency }).filter((check) => check.severity === 'error');
        if (errors.length > 0) {
          throw new ReceiptError('not_ready', `The receipt cannot be marked ready: ${errors.map((check) => check.message).join(' ')}`);
        }
        await repository(context).setStatus(receiptId, { status: 'ready', reviewedBy: { type: context.actor.type, id: context.actor.id }, rejectedReason: null });
        return withState(context, await requireReceipt(context, receiptId));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.reject',
      description: 'Set a receipt aside with a reason (not a business document, wrong organization, unreadable). It is kept; receipt.reopen brings it back.',
      input: z.object({ id, reason: z.string().min(1).max(500) }),
      output: receiptWithStateOutput,
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.reopen',
      handler: async ({ id: receiptId, reason }, context) => {
        assertEditable(await requireReceipt(context, receiptId));
        await repository(context).setStatus(receiptId, { status: 'rejected', reviewedBy: null, rejectedReason: reason });
        return withState(context, await requireReceipt(context, receiptId));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.reopen',
      description: 'Take a rejected receipt back: it returns to needs_review (to inbox if nothing was entered).',
      input: z.object({ id }),
      output: receiptWithStateOutput,
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.reject',
      handler: async ({ id: receiptId }, context) => {
        const receipt = await requireReceipt(context, receiptId);
        if (receipt.status !== 'rejected') throw new ReceiptError('wrong_status', `The receipt is ${receipt.status}, not rejected.`);
        const touched = receipt.lines.length > 0 || receipt.issueDate !== null || receipt.supplierName !== null || receipt.documentNumber !== null;
        await repository(context).setStatus(receiptId, { status: touched ? 'needs_review' : 'inbox', reviewedBy: null, rejectedReason: null });
        return withState(context, await requireReceipt(context, receiptId));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.book',
      description:
        'Book a ready receipt as an expense that was paid: creates a DRAFT journal entry (posting policy cash basis, as booking.record_expense) ' +
        'whose lines point back to the receipt. Post it with journal.post; the receipt becomes booked when the entry is posted, and returns to ready ' +
        'if the draft is discarded or the posted entry reversed. A credit note is booked with reversed signs (money received). Without supplyDate the end of the service period, else the issue date, is used. ' +
        'A receipt in a foreign currency (only one that shows no tax: reverse charge, intra-community, tax-free) needs baseAmount, the amount of the base currency that was paid for the whole document; ' +
        'the tax base is converted with the rate of the supply day (stored or fetched; fx_rate_missing if there is none, or give vatRate), the money side books baseAmount.',
      input: z.object({
        id,
        /** The day the money moved; the entry date. */
        paymentDate: isoDate,
        paymentAccount: z.enum(['bank', 'cash', 'private']).describe('Where the money came from (a credit note: where it went).'),
        bankAccountId: id.optional().describe('Which bank account, when there is more than one; only with the payment account "bank". Without it: the account with the system role bank.'),
        supplyDate: isoDate.optional(),
        rateByPaymentDate: z.literal(true).optional().describe('Select the tax codes by the payment date alone (no supply date): for a receipt imported from another system whose own date lies before what the country module knows. Refused for any other receipt and together with supplyDate.'),
        baseAmount: z.int().positive().optional().describe('A receipt in a foreign currency only, and then required: the amount of the base currency that was paid for the whole document, positive minor units. Refused for a receipt in the base currency.'),
        vatRate: z.string().max(30).optional().describe('A receipt in a foreign currency only: the rate for the tax base (units of the receipt currency for 1 unit of the base currency, up to 8 decimals, such as 1.0850) instead of the stored or fetched rate of the supply day. Kept with the source manual.'),
      }),
      output: z.object({
        receipt: receiptWithStateOutput,
        entry: entryOutput,
        warnings: z.array(z.object({ code: z.string(), lineIndex: z.int().min(0), message: z.string() })),
      }),
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'journal.draft.discard',
      handler: async (input, context) => {
        const booked = await bookReceipt(context, countries, input);
        return { ...booked, receipt: await withState(context, await requireReceipt(context, input.id)) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.import',
      description:
        'Import one receipt of another system as booked: its header data, its lines (on the imported accounts they were booked on) and its original file, ' +
        'stored once and never changed (status imported, origin import). It is not booked or reviewed by MARIE and has no entry of its own: the imported ' +
        'entries carry it on their lines, any number of them, also none. If the source receipt was imported before, nothing changes. ' +
        'The retention period comes from the country module for the date the record relates to; where the module cannot answer for that date, the ' +
        'file keeps the period of today and the result says so (retentionBasis capture_date).',
      input: z.object({
        runId: id.optional(),
        sourceSystem: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
        sourceKind: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
        sourceId: z.string().min(1).max(200),
        kind,
        supplierName: z.string().min(1).max(300).nullable(),
        supplierVatId: z.string().min(1).max(50).nullable(),
        documentNumber: z.string().min(1).max(100).nullable(),
        issueDate: isoDate.nullable(),
        dueDate: isoDate.nullable(),
        currency: currency.nullable(),
        netTotal: minorUnits.nullable(),
        taxTotal: minorUnits.nullable(),
        grossTotal: minorUnits.nullable(),
        paymentHints,
        lines: z
          .array(
            z.object({
              description: z.string().min(1).max(300),
              accountId: id.nullable(),
              net: minorUnits,
              tax: minorUnits,
              rateBp: z.int().min(0).max(100_000).nullable(),
              /** The old system marked the position as an asset: kept, so that asset.take_over_candidates can propose it. */
              isAsset: z.boolean().optional(),
            }),
          )
          .max(200),
        /** The date the record relates to, for the retention period: the latest of its own date and its payments. */
        relatesTo: isoDate,
        file: z.object({ fileName: z.string().min(1).max(1000), contentBase64: z.string().min(1).max(base64Length(maxFileBytes)) }).optional(),
      }),
      output: z.object({
        id,
        /** False when the source receipt was imported before. */
        created: z.boolean(),
        fileStored: z.boolean(),
        /** The bytes belong to another receipt already; this one has no file. */
        fileShared: z.boolean(),
        /** Whether the retention period came from the date of the record or, where the country module could not answer for it, from today. */
        retentionBasis: z.enum(['record_date', 'capture_date']).nullable(),
        /** The period ended before the import. */
        retentionExpired: z.boolean(),
      }),
      scope: 'import:write',
      risk: 'irreversible',
      auditInput: (input) => {
        const { file, ...rest } = input;
        const bytes = file === undefined ? undefined : Buffer.from(file.contentBase64, 'base64');
        return { ...rest, file: file === undefined || bytes === undefined ? null : { fileName: file.fileName, size: bytes.length, sha256: sha256Hex(bytes) } };
      },
      handler: async (input, context) => {
        const imports = context.tx.get(IMPORT_STORE);
        const existing = await imports.findReference(input);
        if (existing !== undefined) {
          return { id: existing.targetId, created: false, fileStored: false, fileShared: false, retentionBasis: null, retentionExpired: false };
        }
        const { file, retentionBasis, retentionExpired } = await prepareImportedFile(context, countries, maxFileBytes, input.file, input.relatesTo);
        const { receipt, fileShared } = await repository(context).createImported({
          kind: input.kind,
          supplierName: input.supplierName,
          supplierVatId: input.supplierVatId,
          documentNumber: input.documentNumber,
          issueDate: input.issueDate,
          dueDate: input.dueDate,
          currency: input.currency,
          netTotal: input.netTotal,
          taxTotal: input.taxTotal,
          grossTotal: input.grossTotal,
          paymentHints: input.paymentHints,
          lines: input.lines.map(({ isAsset, ...line }) => ({ ...line, importedAsset: isAsset === true })),
          ...(file !== undefined && { file }),
        });
        await imports.addReference({
          sourceSystem: input.sourceSystem,
          sourceKind: input.sourceKind,
          sourceId: input.sourceId,
          targetType: 'receipt',
          targetId: receipt.id,
          importRunId: input.runId ?? null,
        });
        const fileStored = file !== undefined && !fileShared;
        return {
          id: receipt.id,
          created: true,
          fileStored,
          fileShared,
          retentionBasis: fileStored ? retentionBasis : null,
          retentionExpired: fileStored && retentionExpired,
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.import_open',
      description:
        'Import one receipt of another system as an ORDINARY receipt (ADR-0022, section 3: a voucher of an open year): its header data, its lines ' +
        '(category, tax code, net, tax as the document shows it) and its original file, stored once. Origin import, but not frozen: it is checked like ' +
        'any receipt by receipt.mark_ready and becomes ready if it passes, otherwise it stays in needs_review with the problems listed (with leaveInReview ' +
        'it stays in needs_review in every case, for a person to look at). Nothing is booked. ' +
        'It can then be edited, rejected, booked and posted like any other receipt. If the source receipt was imported before, nothing changes and the current status is returned. ' +
        'Retention as for receipt.import.',
      input: z.object({
        runId: id.optional(),
        sourceSystem: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
        sourceKind: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
        sourceId: z.string().min(1).max(200),
        kind,
        supplierName: z.string().min(1).max(300).nullable(),
        supplierVatId: z.string().min(1).max(50).nullable(),
        documentNumber: z.string().min(1).max(100).nullable(),
        issueDate: isoDate.nullable(),
        dueDate: isoDate.nullable(),
        currency: currency.nullable(),
        netTotal: minorUnits.nullable(),
        taxTotal: minorUnits.nullable(),
        grossTotal: minorUnits.nullable(),
        paymentHints,
        lines: z.array(lineInput.extend({ importedAsset: z.boolean().default(false) })).max(100),
        /** The date the record relates to, for the retention period: the latest of its own date and its payment. */
        relatesTo: isoDate,
        /** True: the receipt stays in needs_review even when it passes the checks (a person decided it comes in for review). */
        leaveInReview: z.boolean().default(false),
        file: z.object({ fileName: z.string().min(1).max(1000), contentBase64: z.string().min(1).max(base64Length(maxFileBytes)) }).optional(),
      }),
      output: z.object({
        id,
        /** False when the source receipt was imported before. */
        created: z.boolean(),
        /** `ready` if the receipt passed the checks of receipt.mark_ready, else `needs_review`; for an earlier import, the status it has now. */
        status,
        /** The codes of the errors that keep a new receipt in needs_review (receipt.get lists them with their texts). */
        problems: z.array(z.string()),
        fileStored: z.boolean(),
        fileShared: z.boolean(),
        retentionBasis: z.enum(['record_date', 'capture_date']).nullable(),
        retentionExpired: z.boolean(),
      }),
      scope: 'import:write',
      risk: 'irreversible',
      auditInput: (input) => {
        const { file, ...rest } = input;
        const bytes = file === undefined ? undefined : Buffer.from(file.contentBase64, 'base64');
        return { ...rest, file: file === undefined || bytes === undefined ? null : { fileName: file.fileName, size: bytes.length, sha256: sha256Hex(bytes) } };
      },
      handler: async (input, context) => {
        const imports = context.tx.get(IMPORT_STORE);
        const repo = repository(context);
        const existing = await imports.findReference(input);
        if (existing !== undefined) {
          const current = await repo.get(existing.targetId);
          if (current === undefined) throw new ReceiptError('not_found', 'The receipt of this source record is gone.');
          return { id: current.id, created: false, status: current.status, problems: [], fileStored: false, fileShared: false, retentionBasis: null, retentionExpired: false };
        }
        const accounts = await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false });
        input.lines.forEach((line, index) => {
          if (line.accountId === null) return;
          const account = accounts.find((candidate) => candidate.id === line.accountId);
          if (account === undefined) throw new ReceiptError('unknown_account', `Line ${index + 1}: no account ${line.accountId}.`);
          if (!account.active) throw new ReceiptError('inactive_account', `Line ${index + 1}: account ${account.key} is archived.`);
          if (account.kind !== 'expense') throw new ReceiptError('invalid_input', `Line ${index + 1}: account ${account.key} is ${account.kind}; a receipt line needs an expense category.`);
        });
        const { file, retentionBasis, retentionExpired } = await prepareImportedFile(context, countries, maxFileBytes, input.file, input.relatesTo);
        const { receipt, fileShared } = await repo.createImported({
          kind: input.kind,
          supplierName: input.supplierName,
          supplierVatId: input.supplierVatId,
          documentNumber: input.documentNumber,
          issueDate: input.issueDate,
          dueDate: input.dueDate,
          currency: input.currency,
          netTotal: input.netTotal,
          taxTotal: input.taxTotal,
          grossTotal: input.grossTotal,
          paymentHints: input.paymentHints,
          lines: input.lines.map((line) => ({ description: line.description, accountId: line.accountId, net: line.net, tax: line.tax, rateBp: null, taxCodeKey: line.taxCodeKey, importedAsset: line.importedAsset })),
          frozen: false,
          ...(file !== undefined && { file }),
        });
        await imports.addReference({
          sourceSystem: input.sourceSystem,
          sourceKind: input.sourceKind,
          sourceId: input.sourceId,
          targetType: 'receipt',
          targetId: receipt.id,
          importRunId: input.runId ?? null,
        });
        // The ordinary check of receipt.mark_ready, no other: a receipt that does not pass stays in review for a person.
        const organization = await organizationOf(context);
        const errors = checkReceipt(receipt, { baseCurrency: organization.baseCurrency }).filter((check) => check.severity === 'error');
        const makeReady = errors.length === 0 && !input.leaveInReview;
        if (makeReady) {
          await repo.setStatus(receipt.id, { status: 'ready', reviewedBy: { type: context.actor.type, id: context.actor.id }, rejectedReason: null });
        }
        const fileStored = file !== undefined && !fileShared;
        return {
          id: receipt.id,
          created: true,
          status: makeReady ? ('ready' as const) : ('needs_review' as const),
          problems: [...new Set(errors.map((check) => check.code))],
          fileStored,
          fileShared,
          retentionBasis: fileStored ? retentionBasis : null,
          retentionExpired: fileStored && retentionExpired,
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.list',
      description:
        'List receipts, oldest first (order newest: newest first), optionally by status. Page with afterId. Each receipt carries the type and name of its ' +
        'original file (fileMimeType, fileName; no bytes).',
      input: z.object({
        status: status.optional(),
        limit: z.int().min(1).max(200).default(50),
        afterId: id.optional(),
        order: z.enum(['oldest', 'newest']).default('oldest'),
      }),
      output: z.object({
        receipts: z.array(receiptOutput.extend({ fileMimeType: z.string().nullable(), fileName: z.string().nullable() })),
        nextAfterId: id.nullable(),
      }),
      scope: 'receipts:read',
      risk: 'read',
      handler: async (input, context) => {
        const repo = repository(context);
        const receipts = await repo.list({ limit: input.limit, status: input.status, afterId: input.afterId, order: input.order });
        const listed = [];
        for (const receipt of receipts) {
          const file = await repo.getFile(receipt.id);
          listed.push({ ...toRecordOutput(receipt), fileMimeType: file?.mimeType ?? null, fileName: file?.originalName ?? null });
        }
        return { receipts: listed, nextAfterId: receipts.length === input.limit ? (receipts.at(-1)?.id ?? null) : null };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.get',
      description:
        'Get one receipt with its file metadata (not the bytes), lines, checks and the entries that carry it (the booking, and its reversal if any). ' +
        'extraction says what read values out of the file: a structured e-invoice (method structured), or a local model (method model: provider, model, ' +
        'pipelineVersion, durationMs, outcome applied / not_applied / failed, problems, and per proposed field its name, confidence, level, reasons and unchanged). ' +
        'The confidence is a rule value from 0 to 1, computed from checks of the document (found in its text, role on the page, arithmetic, format): it is NOT a probability ' +
        'and must not be reported as one. The level (supported, check, doubt) is derived from it and is what a person sees; reasons are codes of the checks. ' +
        'unchanged is true while the receipt still holds the value the model proposed. A proposed value is never part of the output. ' +
        'extractionState says whether a model is on (providerOn) and whether a job is reading this receipt now (jobRunning).',
      input: z.object({ id }),
      output: receiptWithStateOutput,
      scope: 'receipts:read',
      risk: 'read',
      handler: async ({ id: receiptId }, context) => withState(context, await requireReceipt(context, receiptId)),
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.derive_amounts',
      description:
        'Calculate the amount block of a receipt from what a person typed, without changing anything: one entry per tax rate with the amount as printed ' +
        '(gross or net) and one side of the linked pair tax rate / tax. Returns net, tax and gross per line and the totals (always the sums of the lines; ' +
        'a printed total in override is only compared). Accepts plain numbers with optional leading sign, spaces, dot or comma decimal separator ' +
        '(1 to 2 decimal places), optional opposite-character 3-digit thousands grouping, and—when currency is given—at most one leading or trailing ' +
        'matching ISO 4217 code or currency symbol (other currencies are refused); a bare "1.234" or "1,234" is refused as ambiguous. ' +
        'Rounding: half away from zero on integer minor units. With on (a date) and a taxCodeKey per line, a rate that differs from the code\'s is reported as a warning.',
      input: z.object({
        on: isoDate.optional(),
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/)
          .optional()
          .describe('Three-letter ISO 4217 currency code of the receipt; when given, a single leading or trailing matching code or symbol is accepted, while other currencies are refused.'),
        lines: z
          .array(
            z.object({
              amount: z.string().max(100),
              mode: z.enum(['gross', 'net']),
              rate: z.string().max(100),
              rateTyped: z.boolean(),
              tax: z.string().max(100),
              taxTyped: z.boolean(),
              taxCodeKey: z.string().max(100).nullable().optional(),
            }),
          )
          .max(50),
        override: z.object({ net: z.string().max(100), tax: z.string().max(100), gross: z.string().max(100) }).optional(),
      }),
      output: z.object({
        lines: z.array(
          z.object({
            blank: z.boolean(),
            complete: z.boolean(),
            errors: z.object({ amount: z.string().optional(), rate: z.string().optional(), tax: z.string().optional() }),
            rateBp: z.int().nullable(),
            net: minorUnits.nullable(),
            tax: minorUnits.nullable(),
            gross: minorUnits.nullable(),
            snappedFromBp: z.int().nullable(),
            derived: z.array(z.enum(['net', 'rate', 'tax'])),
            /** The rate of the line's tax code on the date, when both are known. */
            codeRateBp: z.int().nullable(),
          }),
        ),
        sums: z.object({ net: minorUnits, tax: minorUnits, gross: minorUnits }).nullable(),
        totals: z.object({ net: minorUnits, tax: minorUnits, gross: minorUnits }).nullable(),
        overrideDiff: z.object({ net: minorUnits, tax: minorUnits, gross: minorUnits }),
        overrideErrors: z.object({ net: z.string().optional(), tax: z.string().optional(), gross: z.string().optional() }),
        warnings: z.array(z.object({ code: z.enum(['rate_differs_from_code', 'rate_snapped', 'total_differs']), line: z.int().min(0).optional(), field: z.enum(['net', 'tax', 'gross']).optional() })),
        ok: z.boolean(),
      }),
      scope: 'receipts:read',
      risk: 'read',
      handler: async (input, context) => {
        const block = evalBlock({ lines: input.lines, override: input.override, currency: input.currency });
        let codes = new Map<string, number>();
        if (input.on !== undefined) {
          const organization = await organizationOf(context);
          try {
            codes = new Map(countries.get(organization.country).tax.codes(input.on).map((code) => [code.key, code.rate]));
          } catch (error) {
            if (!(error instanceof OutsideKnowledgeError)) throw error;
          }
        }
        const warnings: Array<{ code: 'rate_differs_from_code' | 'rate_snapped' | 'total_differs'; line?: number; field?: 'net' | 'tax' | 'gross' }> = [];
        const lines = block.lines.map((line, index) => {
          const key = input.lines[index]?.taxCodeKey;
          const codeRateBp = key === undefined || key === null ? null : (codes.get(key) ?? null);
          if (line.complete && codeRateBp !== null && line.rateBp !== codeRateBp) warnings.push({ code: 'rate_differs_from_code', line: index });
          if (line.complete && line.snappedFromBp !== null) warnings.push({ code: 'rate_snapped', line: index });
          return { ...line, derived: [...line.derived], errors: { ...line.errors }, codeRateBp };
        });
        // A printed total that does not equal the sum of the lines: a hint, never a block (real documents are sometimes inconsistent).
        const tolerance = Math.max(block.lines.filter((line) => line.complete).length, 1);
        for (const field of ['net', 'tax', 'gross'] as const) if (Math.abs(block.overrideDiff[field]) > tolerance) warnings.push({ code: 'total_differs', field });
        return { lines, sums: block.sums, totals: block.totals, overrideDiff: block.overrideDiff, overrideErrors: block.overrideErrors, warnings, ok: block.ok };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.get_file',
      description:
        'The original document as base64 with its type and SHA-256. Needs the scope files:read: whoever receives the document (an agent, ' +
        'and the model it runs on) sees everything on it, including personal data of third parties. Every call is written to the file access log.',
      input: z.object({ receiptId: id, fileId: id.optional() }),
      output: z.object({ fileId: id, name: z.string(), mimeType: z.string(), sha256: z.string(), size: z.int(), contentBase64: z.string() }),
      scope: 'files:read',
      risk: 'read',
      handler: async (input, context) => {
        // Reads the bytes and writes the access log entry in this unit of work (see file-content.ts).
        const { file, bytes } = await readStoredFile(context, { receiptId: input.receiptId, fileId: input.fileId });
        return { fileId: file.id, name: file.originalName, mimeType: file.mimeType, sha256: file.sha256, size: file.size, contentBase64: encodeBase64(bytes) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'file_access.list',
      description:
        'The file access log, newest first: who read the content of which file, when, on which channel. Filter by document, receipt, kind, subject, person (actorId), agent grant (grantId) and period. Page with beforeId. ' +
        'Reading the log is not itself logged.',
      input: z.object({
        limit: z.int().min(1).max(200).default(50),
        beforeId: id.optional(),
        /** Only the reads of one issued document (its PDF files, every revision). */
        documentId: id.optional(),
        receiptId: id.optional(),
        bankStatementId: id.optional(),
        /** Only one kind of read: view, download, agent, export or send. */
        kind: z.enum(FILE_ACCESS_KINDS).optional(),
        /** Only the reads of issued documents (`document`), of receipts (`receipt`) or of bank statement files (`bank_statement`). */
        subject: z.enum(['document', 'receipt', 'bank_statement']).optional(),
        /** Only the reads by one person or agent (the actor id of an entry). */
        actorId: z.string().min(1).max(100).optional(),
        /** Only the reads made through one agent grant (the id from agent.list_grants). */
        grantId: z.string().min(1).max(100).optional(),
        /** Period: from this instant (inclusive) to this instant (exclusive), ISO 8601. */
        from: z.iso.datetime({ offset: true }).optional(),
        to: z.iso.datetime({ offset: true }).optional(),
      }),
      output: z.object({
        entries: z.array(
          z.object({
            id,
            occurredAt: z.string(),
            /** For display: the person's name, or the client name of the agent's grant; null when unknown. */
            actorName: z.string().nullable(),
            /** For display: the number of the issued document the file belongs to, and the revision whose PDF it is. */
            documentNumber: z.string().nullable(),
            documentRevision: z.int().nullable(),
            /** For display: the supplier or the number of the receipt the file belongs to. */
            receiptLabel: z.string().nullable(),
            /** For display: the name under which the bank statement file the read belongs to was uploaded. */
            bankStatementLabel: z.string().nullable(),
            actorType: z.enum(['user', 'agent', 'system']),
            actorId: z.string(),
            onBehalfOfUserId: z.string().nullable(),
            grantId: z.string().nullable(),
            channel: z.enum(['ui', 'api', 'mcp', 'mail', 'job']),
            fileId: id,
            /** How the bytes were read; everything but `view` means the file left MARIE. */
            kind: z.enum(FILE_ACCESS_KINDS),
            /** The file belongs to a receipt, an issued document or a bank statement: exactly one of the three is set. */
            receiptId: id.nullable(),
            documentId: id.nullable(),
            bankStatementId: id.nullable(),
          }),
        ),
        nextBeforeId: id.nullable(),
      }),
      // A scope of its own so that it can be given to owners only (and to no agent by accident).
      scope: 'file_access:read',
      risk: 'read',
      handler: async (input, context) => {
        const records = await context.tx.get(FILE_ACCESS_LOG).list({ limit: input.limit, beforeId: input.beforeId, documentId: input.documentId, receiptId: input.receiptId, bankStatementId: input.bankStatementId, kind: input.kind, subject: input.subject, actorId: input.actorId, grantId: input.grantId, from: input.from, to: input.to });
        return {
          entries: records.map((record) => ({
            id: record.id,
            occurredAt: record.occurredAt,
            actorName: record.actorName ?? null,
            documentNumber: record.documentNumber ?? null,
            documentRevision: record.documentRevision ?? null,
            receiptLabel: record.receiptLabel ?? null,
            bankStatementLabel: record.bankStatementLabel ?? null,
            actorType: record.actorType,
            actorId: record.actorId,
            onBehalfOfUserId: record.onBehalfOfUserId ?? null,
            grantId: record.grantId ?? null,
            channel: record.channel,
            fileId: record.fileId,
            kind: record.kind,
            receiptId: record.receiptId ?? null,
            documentId: record.documentId ?? null,
            bankStatementId: record.bankStatementId ?? null,
          })),
          nextBeforeId: records.length === input.limit ? (records.at(-1)?.id ?? null) : null,
        };
      },
    }),
  );
}
