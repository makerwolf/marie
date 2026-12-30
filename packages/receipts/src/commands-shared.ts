import { COMMIT_HOOKS, type CountryRegistry, type HandlerContext } from '@marie/core';
import { OutsideKnowledgeError, type TaxCode } from '@marie/country-api';
import { IMPORT_STORE, LEDGER_STORE, TAX_PROFILE_STORE, organizationOf } from '@marie/ledger';
import { z } from 'zod';
import { checkReceipt, type CheckContext, type ReceiptCheck } from './checks.js';
import { DUPLICATE_REASONS, findDuplicates, type DuplicateMatch } from './duplicates.js';
import { EXTRACTION_SETTING_STORE, hostOf, viewOf, type ProbeResult, type ProviderCheckRequest, type ProviderCheckResult } from './extraction-setting.js';
import { sha256Hex } from '@marie/files';
import { networkOfHost, type ExtractionNetwork } from './extraction-destinations.js';
import { EXTRACTION_TOKEN_STORE, type ExtractionTokenSealer } from './extraction-token.js';
import { FIELD_LEVELS, fieldLevel, fieldUnchanged, heldLinePositions, type ModelFailureCode, type ModelPrediction, type PausingFailureCode } from './extraction.js';
import {
  EXTRACTION_FIELD_NAMES,
  EXTRACTION_OUTCOMES,
  FILE_SOURCES,
  RECEIPT_DIRECTIONS,
  RECEIPT_FILE_ROLES,
  RECEIPT_KINDS,
  RECEIPT_ORIGINS,
  RECEIPT_STATUSES,
  RECEIPT_STORE,
  KINDS_BY_DIRECTION,
  ReceiptError,
  SERIES_KINDS,
  type ExtractionSummary,
  type ReceiptDetail,
  type ReceiptDirection,
  type ReceiptFileRole,
  type ReceiptKind,
  type ReceiptRecord,
  type ReceiptRepository,
} from './repository.js';
import type { StructuredInvoice } from './structured.js';
import { resolveSupplierName, type ResolvedName } from './supplier-name.js';

export const id = z.uuid();
export const isoDate = z.iso.date();
export const currency = z.string().regex(/^[A-Z]{3}$/, 'ISO 4217 code, upper case');
export const minorUnits = z.int();
/** The hint of the person for the model reading (trimmed, at most 200 characters; empty counts as none, see `hintOf`). */
export const extractionHintInput = z.string().trim().max(200);
/** Empty (after trimming) is none. */
export const hintOf = (value: string | null | undefined): string | null => (value === undefined || value === null || value.trim() === '' ? null : value.trim());
export const actorOutput = z.object({ type: z.string(), id: z.string() });

export const status = z.enum(RECEIPT_STATUSES);
export const origin = z.enum(RECEIPT_ORIGINS);
export const kind = z.enum(RECEIPT_KINDS);
export const direction = z.enum(RECEIPT_DIRECTIONS);

export const paymentHints = z
  .object({
    iban: z.string().min(1).max(34),
    reference: z.string().min(1).max(140),
    alreadyPaid: z.boolean(),
    note: z.string().min(1).max(300),
  })
  .partial()
  .strict();

export const fileOutput = z.object({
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

/** A file as one receipt holds it (ADR-0065). */
export const receiptFileOutput = fileOutput.extend({
  /** `page`: a part of the document, read with the other pages. `attachment`: kept with the receipt, never read. The first file is always a page. */
  role: z.enum(RECEIPT_FILE_ROLES),
  /** The file was added after the receipt was booked, imported or had a booking draft (`receipt.add_late_file`); it cannot be moved or changed. */
  addedLate: z.boolean(),
  /** When the file was added to this receipt; null for a file stored before this was recorded. */
  addedAt: z.string().nullable(),
  /** The pages of the file that belong to this receipt (1-based, inclusive; a PDF only; ADR-0066): the same file can be the document of several receipts. Both null: the whole file. */
  pageFrom: z.int().min(1).nullable(),
  pageTo: z.int().min(1).nullable(),
});

/** A range of pages of a file (1-based, inclusive). */
export const pageRangeOutput = z.object({ pageFrom: z.int().min(1), pageTo: z.int().min(1) });

export const assetChoice = z.object({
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

export const lineOutput = z.object({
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
  /** The private part of the line in basis points (0 to 10000), applied when the receipt is booked (ADR-0051). */
  privateShareBp: z.int().min(0).max(10000),
  /** How the share was found, for example "geschätzt"; null without a note. */
  privateShareNote: z.string().nullable(),
  /** The line is not part of the document: it is what the payment differs from the document's gross total (positive: more was paid). */
  paymentDifference: z.boolean(),
});

export const entryRefOutput = z.object({
  id,
  entryDate: isoDate,
  status: z.enum(['draft', 'posted']),
  sequenceNo: z.int().nullable(),
  reversesEntryId: id.nullable(),
  /** The entry of the tax of the unpaid purchase (`receipt.book_owed_tax`), or its reversal: not a booking of a payment. */
  owedTax: z.boolean(),
});

export const checkOutput = z.object({ code: z.string(), severity: z.enum(['error', 'warning']), message: z.string(), line: z.int().optional() });

export const receiptOutput = z.object({
  id,
  status,
  /** `import`: brought in as booked from another system; frozen, with any number of entries (also none). */
  origin,
  kind,
  /** `expense`: a document about money paid out. `income`: a document of another party about money received (booked as income, ADR-0045). */
  direction,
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
  /** What the payment of the document moves: grossTotal plus the payment-difference line, if there is one; null without a gross total. */
  paidTotal: minorUnits.nullable(),
  /**
   * The tax the document states in the base currency (minor units), for a receipt in a foreign currency; null otherwise (ADR-0045, slice 3).
   * Booking an income receipt warns when MARIE's own conversion gives another amount and books its own; an expense receipt ignores it.
   */
  statedTaxBase: minorUnits.nullable(),
  /** What the person says this document is (at most 200 characters), for the assigning step of the model reading only; never booked, never a line text. */
  extractionHint: z.string().nullable(),
  paymentHints,
  rejectedReason: z.string().nullable(),
  reviewedAt: z.string().nullable(),
  reviewedBy: actorOutput.nullable(),
  createdAt: z.string(),
  createdBy: actorOutput,
  /** The entry `receipt.book` made: a draft while the receipt is `ready`, posted once it is `booked`. */
  journalEntryId: id.nullable(),
  /**
   * The posted entry of the tax the recipient owes on this receipt, booked before the payment (`receipt.book_owed_tax`); while it is set the receipt is frozen
   * and only the booking of the payment may follow. Null otherwise.
   */
  owedTaxEntryId: id.nullable(),
  /**
   * How a receipt in a foreign currency was converted when it was booked (ADR-0026), while the booking stands: `vatRate` (units of the
   * receipt's currency for 1 unit of the base currency) converted the tax base, it is the rate of `vatRateDate` from `vatRateSource`,
   * and `paidBase` is the amount of the base currency that moved for the whole document. Null for a receipt in the base currency and
   * for a receipt without a booking.
   */
  fx: z.object({ vatRate: z.string(), vatRateDate: isoDate, vatRateSource: z.enum(['ecb', 'manual', 'import']), paidBase: z.int() }).nullable(),
  /** The receipt series (the recurring bill of another system) the receipt was made from; null for any other receipt. */
  series: z.object({ id, name: z.string() }).nullable(),
});

export const seriesOutput = z.object({
  id,
  name: z.string(),
  supplierName: z.string().nullable(),
  description: z.string().nullable(),
  /** The interval of the template in whole months (a year is 12). */
  intervalMonths: z.int().min(1),
  startDate: isoDate,
  endDate: isoDate.nullable(),
  /** `import`: brought in from another system. `manual`: made in MARIE. */
  origin: z.enum(['import', 'manual']),
  /** `per_period`: every period has its own document; `standing`: one document for all periods (a contract, a prescription). Null: no template yet, the series makes nothing. */
  kind: z.enum(SERIES_KINDS).nullable(),
  /** The first period the series makes receipts for (a date on its grid); null with no kind. */
  firstPeriod: isoDate.nullable(),
  createdAt: z.string(),
  /** How many receipts name the series. */
  receiptCount: z.int().min(0),
  /** How many template versions the series has. */
  versionCount: z.int().min(0),
  /** The series makes receipts: it has a kind, a first period and a template, and has not ended. */
  running: z.boolean(),
});

export const seriesVersionOutput = z.object({
  id,
  /** The template holds for the periods from this date on, until the next version. */
  validFrom: isoDate,
  supplierName: z.string().nullable(),
  supplierVatId: z.string().nullable(),
  currency,
  paymentHints,
  /** The due date of a receipt is its period plus this many days. */
  dueDays: z.int().min(0),
  lines: z.array(z.object({ position: z.int(), description: z.string(), accountId: id.nullable(), taxCodeKey: z.string().nullable(), net: minorUnits, tax: minorUnits })),
  hasFile: z.boolean(),
  /** The document of this version (a contract, a prescription); null when it has none. */
  file: fileOutput.nullable(),
  createdAt: z.string(),
  createdBy: actorOutput,
  /** How many receipts were made from this version. */
  receiptCount: z.int().min(0),
});

export const problemsOutput = z.array(z.object({ code: z.string(), message: z.string() }));

export const structuredExtractionOutput = z.object({
  method: z.literal('structured'),
  syntax: z.enum(['cii', 'ubl', 'ebinterface']),
  /** BT-24 (CII, UBL) or the ebInterface version, as the file says. */
  specification: z.string().nullable(),
  /** `pdf`: the e-invoice was an attachment of the PDF. */
  container: z.enum(['xml', 'pdf']),
  /** What the reader doubted; the parsed document itself is not part of any output (it is document content). */
  problems: problemsOutput,
  /** The files the run read: the first file (a structured e-invoice is one file). */
  fileIds: z.array(id),
  createdAt: z.string(),
});

export const extractionFieldOutput = z.object({
  /** The field of the receipt the value was proposed for (`servicePeriod`: both service dates; `lines`: the lines taken from the tax breakdown). */
  name: z.enum(EXTRACTION_FIELD_NAMES),
  /** A rule value from 0 to 1 that the extractor computed from checks of the document (found in its text, role, arithmetic, format). It is NOT a probability: 0.95 does not mean "right 95 times in 100". Null: none was given. */
  confidence: z.number().min(0).max(1).nullable(),
  /** `supported` (0.90 or more), `check` (look at it), `doubt` (under 0.50). The page shows the level, never the number. */
  level: z.enum(FIELD_LEVELS),
  /** The checks behind the confidence, as codes (`grounded`, `not_grounded`, `arithmetic_failed`, `role_conflict`, `no_text_layer`; `ocr_grounded` and `ocr_not_found` when the text of a scan or photo came from the text recognition, ...). */
  reasons: z.array(z.string()),
  /** The receipt still holds the value the model proposed for this field (not changed by a person since). The value itself is never output. */
  unchanged: z.boolean(),
  /** `lineCategories` and `lineTaxCodes` only: the lines (by position, from 1) that still hold what the run proposed, with the code of where it came from (`assigned_from_subject`, `from_history`, `category_default`, `from_document_note`, `no_tax_shown`). The values themselves are never output. */
  held: z.array(z.object({ position: z.int(), reason: z.string() })).optional(),
});

export const modelExtractionOutput = z.object({
  method: z.literal('model'),
  /** `applied`: the values went into the receipt (a proposal). `not_applied`: the receipt had been changed meanwhile and was left alone. `failed`: no values. */
  outcome: z.enum(EXTRACTION_OUTCOMES),
  provider: z.string(),
  model: z.string(),
  modelDigest: z.string().nullable(),
  /** The host of the OpenAI-compatible provider that answered (where the document was read); null for a local Ollama and for runs before ADR-0063. */
  providerHost: z.string().nullable(),
  /** The token counts the provider reported for this run (reading and assigning together); null when it reported none. */
  tokens: z.object({ prompt: z.int().nullable(), cached: z.int().nullable(), completion: z.int().nullable(), reasoning: z.int().nullable() }).nullable(),
  /** The version of the extractor's prompt, schema and post-processing. */
  pipelineVersion: z.string(),
  durationMs: z.int(),
  problems: problemsOutput,
  /** One entry per value the model proposed. The proposed values are document content and are not output. */
  fields: z.array(extractionFieldOutput),
  /** The files the run read, the first file first; the pages of a longer document after it (ADR-0065). */
  fileIds: z.array(id),
  createdAt: z.string(),
});

/** A run of the rules that read the text layer of a PDF or the recognised text of a scan or photo (ADR-0060): no provider, no model, no network. */
export const rulesExtractionOutput = z.object({
  method: z.literal('rules'),
  /** `applied`: the values went into the receipt (a proposal). `not_applied`: the receipt had been changed meanwhile and was left alone. A run that read nothing is not stored. */
  outcome: z.enum(EXTRACTION_OUTCOMES),
  /** The version of the rules (their labels, checks and confidences). */
  pipelineVersion: z.string(),
  durationMs: z.int(),
  problems: problemsOutput,
  /** One entry per value the rules proposed. The proposed values are document content and are not output. */
  fields: z.array(extractionFieldOutput),
  /** The files the run read, the first file first (ADR-0065). */
  fileIds: z.array(id),
  /**
   * The file holds several documents (ADR-0066 section 4): the pages of each, in order, at least two. Present only on a run that found them; such a first reading stored no values and the
   * receipt waits in the inbox (outcome not_applied). `receipt.split` with these ranges cuts the receipt; `receipt.extract` with asOneDocument reads the file as one document.
   */
  documentRanges: z.array(pageRangeOutput).min(2).optional(),
  createdAt: z.string(),
});

export const extractionOutput = z.discriminatedUnion('method', [structuredExtractionOutput, modelExtractionOutput, rulesExtractionOutput]);

/** The summary of the latest run as output: for a model run, the level and `unchanged` per field; never the proposed values. */
export function toExtractionOutput(detail: ReceiptDetail): z.output<typeof extractionOutput> | null {
  const run: ExtractionSummary | null = detail.extraction;
  if (run === null) return null;
  if (run.method === 'structured') return { ...run, problems: [...run.problems], fileIds: [...run.fileIds] };
  const { documentRanges, ...rest } = run as typeof run & { documentRanges?: readonly { pageFrom: number; pageTo: number }[] };
  return {
    ...rest,
    ...(documentRanges !== undefined && documentRanges.length >= 2 && { documentRanges: documentRanges.map((range) => ({ pageFrom: range.pageFrom, pageTo: range.pageTo })) }),
    problems: [...run.problems],
    fileIds: [...run.fileIds],
    fields: run.fields.map((field) => ({
      name: field.name,
      confidence: field.confidence,
      level: fieldLevel(field.confidence, field.reasons),
      reasons: [...field.reasons],
      unchanged: fieldUnchanged(detail, field),
      ...(field.name === 'lineCategories' || field.name === 'lineTaxCodes' ? { held: heldLinePositions(detail, field) } : {}),
    })),
  };
}

export const receiptDetailOutput = receiptOutput.extend({
  /** In order; the first is the document itself (a page). Up to 20. */
  files: z.array(receiptFileOutput),
  /** The receipt that took the files of this one (`receipt.merge`); only a rejected receipt has one. Null otherwise. */
  mergedInto: id.nullable(),
  /**
   * How many page files (a PDF, JPEG or PNG) the latest run did not read, because they came after it. 0 without a run and for a structured e-invoice.
   * Above 0: `receipt.extract` with replace reads the document again with all its pages.
   */
  unreadPages: z.int().min(0),
  lines: z.array(lineOutput),
  /** The booking and, if it was reversed, the reversal: every entry whose lines carry this receipt. */
  entries: z.array(entryRefOutput),
  /** The latest run that read values out of the file (ADR-0029); null when none did. */
  extraction: extractionOutput.nullable(),
  /** What stands in the way of `mark_ready` (errors) and what to look at (warnings). */
  checks: z.array(checkOutput),
  /**
   * Other receipts that may be the same document in another file (a scan, a photo, a newly downloaded PDF): computed from the values when the receipt is
   * shown, never stored. Empty for a rejected, duplicate or imported receipt. Newest first, at most 20. The same bytes are found by `receipt.capture` (`duplicateOf`).
   */
  duplicates: z.array(z.object({
    receiptId: id,
    reason: z.enum(DUPLICATE_REASONS),
    status,
    supplierName: z.string().nullable(),
    documentNumber: z.string().nullable(),
    issueDate: z.string().nullable(),
    grossTotal: z.number().int().nullable(),
    currency: z.string().nullable(),
  })),
  /** The system the receipt was imported from (a code such as `sevdesk`) and the kind of record it was made of (`voucher`, or `invoice_receipt`: an issued invoice of the old system, not an invoice of MARIE), for a receipt of origin `import`; null for any other, or when the import store does not know the receipt. */
  importedFrom: z.object({ sourceSystem: z.string(), sourceKind: z.string() }).nullable(),
});

/** Whether a model reads documents for this organization (its setting, ADR-0056) and whether it is reading this receipt now. */
export const extractionStateOutput = z.object({
  /** True when the organization's setting is `ollama` or `openai_compatible` and this server can run a job. */
  providerOn: z.boolean(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  /** For `openai_compatible`: the host (with port) the pages would go to, as a model run records it in `providerHost`; null otherwise. */
  providerHost: z.string().nullable(),
  /** The organization's setting: `undecided` (nothing was chosen yet), `off` (chosen), `ollama` or `openai_compatible`. */
  setting: z.enum(['undecided', 'off', 'ollama', 'openai_compatible']),
  /** A job is queued or working for this receipt. When it ends the receipt has a new run (the page asks again until then). */
  jobRunning: z.boolean(),
});

export const receiptWithStateOutput = receiptDetailOutput.extend({ extractionState: extractionStateOutput });

export type DetailOutput = z.output<typeof receiptDetailOutput>;

export const lineInput = z.object({
  description: z.string().min(1).max(300),
  /** The category: an expense account (an income account on an income receipt). Needed before the receipt is marked ready. */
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
   * be left out. Not for a credit note and not on an income receipt. Refused above the low-value limit when it is not set and the category is "low-value assets".
   */
  asset: assetChoice.nullable().default(null),
  /**
   * The private part of the line in basis points: 0 all business, 10000 all private. When the receipt is booked the line is split: the
   * business part goes to the category (and only its input tax is deducted), the private part to the private account (ADR-0051). Expense receipts only;
   * not together with an asset; a line without a category needs 10000. Left out: the line takes the default private share of its category when the
   * category is set or changed (account.set_private_share_default) and keeps its stored share when the category stays; give 0 (or null) for "no share".
   */
  privateShareBp: z.int().min(0).max(10000).nullable().optional(),
  /** How the share was found, for example "geschätzt" (at most 200 characters); only with a share above 0. Left out with a share left out: the note of the category's default. */
  privateShareNote: z.string().min(1).max(200).nullable().optional(),
  /**
   * The line is not part of the document: net is what the payment differs from the document's gross total (positive: more was paid,
   * negative: less). At most one, on an expense receipt in the base currency that is not a credit note; tax 0, no asset, no private
   * share; it needs a category and a tax code. The sums of the document leave it out. Left out: false.
   */
  paymentDifference: z.boolean().default(false),
});

const reasonCode = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'a reason is a code, not text');
/** A predicted value as the extractor gives it; `null` says the document does not have it. Fields of the extractor that a receipt has no use for are dropped. */
const predicted = <T extends z.ZodType>(value: T) =>
  z.object({ value: value.nullable(), confidence: z.number().min(0).max(1).optional(), reasons: z.array(reasonCode).max(16).optional() });

export const predictionInput = z.object({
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
    taxBreakdown: predicted(z.array(z.object({ rateBp: z.int().min(0).max(10_000), base: minorUnits, tax: minorUnits, subject: z.string().min(1).max(300).optional() })).max(50)).optional(),
    iban: predicted(z.string().max(200)).optional(),
    paymentReference: predicted(z.string().max(1000)).optional(),
    documentKind: predicted(kind).optional(),
    /** What was bought, for the whole document (ADR-0057 section 3). Document content. */
    subject: predicted(z.string().min(1).max(300)).optional(),
    /** A note of the text layer: what kind of supply the document says it is (ADR-0057 "A tax note on the document"). */
    taxNote: predicted(z.enum(['intra_community_supply', 'parking_without_tax', 'third_country_without_tax'])).optional(),
    /** The text names a credit note ("Gutschrift") somewhere; decides the kind of an income receipt only (ADR-0045). */
    creditWord: predicted(z.literal(true)).optional(),
  }),
}) satisfies z.ZodType<ModelPrediction>;

/**
 * What the commands need of the job that reads a document with a model (ADR-0030 section 3, ADR-0056). The server owns the job: this package knows no
 * extractor and no HTTP. Which model reads, and where, is the setting of the organization (`EXTRACTION_SETTING_STORE`): a request carries the
 * address and the model of that setting at the time it was asked for. The queue is in memory; `reserve` takes the place of a receipt
 * synchronously, `start` runs after the commit of the command that reserved it, `release` gives the place back when that command was rolled back
 * (the same pattern as the import run).
 */
export interface ExtractionPort {
  /** A job is queued or working for this receipt. */
  isBusy(organizationId: string, receiptId: string): boolean;
  /** Takes the place of the receipt; false when it has one already (or the job no longer takes work). */
  reserve(organizationId: string, receiptId: string): boolean;
  release(organizationId: string, receiptId: string): void;
  /** Starts the reserved job; returns at once, the work goes on in the background and ends in `receipt.store_extraction`. */
  start(request: ExtractionRequest): void;
  /**
   * Asks the Ollama at `url` which models it has that are local and read images. Writes nothing; gives up after a few seconds (it runs inside the
   * transaction of a command, so it is short on purpose). Never throws for what a provider does: a refusal is a `failed` result with a code.
   */
  probe(url: string): Promise<ProbeResult>;
  /** Whether scans and photos are read by the server's own text recognition too, so that the values of the model can be checked (ADR-0059). Absent: no. */
  textRecognition?(): Promise<boolean>;
  /** The setting of the organization changed: the requests of it that still wait are dropped and their receipts stay in the inbox. The one being read finishes. */
  drop(organizationId: string): void;
  /**
   * One check of an OpenAI-compatible provider (ADR-0063): the model list, the model in it, and one reading of a small invented page. Runs inside the transaction of a command, so it
   * takes a slot of the gate for calls to other servers and gives up after a minute. Never throws for what a provider does: a failure is a code. A check that passes lifts the pause.
   */
  checkProvider?(request: ProviderCheckRequest): Promise<ProviderCheckResult>;
  /** Why the model lane of the organization is paused, and since when (ADR-0063 point 5); null: it is not. In the server's memory: a restart lifts it. */
  paused?(organizationId: string): { readonly code: PausingFailureCode; readonly since: string } | null;
  /** Lifts the pause (the setting was saved, a token was set or a check passed). */
  liftPause?(organizationId: string): void;
}

/** What the organization knows about itself, handed to a reading by rules so that its own VAT id, IBANs and names are never taken for the supplier's. Memory only: never logged, audited or stored. */
export interface OwnIdentity {
  readonly vatIds: readonly string[];
  readonly ibans: readonly string[];
  readonly names: readonly string[];
}

/** A file of a receipt that a reading takes as a page (or pages) of the document. */
export interface ReadingFile {
  readonly fileId: string;
  readonly storageKey: string;
  readonly mimeType: string;
  /** The pages of the file that belong to the receipt (ADR-0066); absent: all. */
  readonly pageFrom?: number | null | undefined;
  readonly pageTo?: number | null | undefined;
}

interface ExtractionRequestBase {
  readonly organizationId: string;
  readonly receiptId: string;
  readonly fileId: string;
  /** Where the store keeps the bytes (internal). */
  readonly storageKey: string;
  readonly mimeType: string;
  /** The person the job acts as: the one who captured, or the user an agent acts for. */
  readonly userId: string;
  /** The further pages of the document, after the first file and in order (ADR-0065): all are read as one document. Absent or empty: the document is one file. */
  readonly furtherPages?: readonly ReadingFile[];
  /** The pages of the first file that belong to the receipt (ADR-0066); absent: all. Only these pages are read, counted through the receipt's pages. */
  readonly pageFrom?: number;
  readonly pageTo?: number;
  /** The person asked for the file to be read as one document: the job does not look for several documents in it (ADR-0066 section 4). */
  readonly asOneDocument?: boolean;
}

/** A reading by a local model (ADR-0030). */
export interface ModelExtractionRequest extends ExtractionRequestBase {
  readonly kind: 'model';
  /** The provider the setting named when the read was asked for. */
  readonly provider: 'ollama' | 'openai_compatible';
  /** The address of Ollama (or the base URL of the OpenAI-compatible provider) and the tag of the model, from the setting of the organization when the read was asked for. */
  readonly url: string;
  readonly model: string;
  /** For `openai_compatible` only. The token is in memory only for as long as the request waits: never logged, audited or stored; a new token or a cleared one drops the waiting requests. */
  readonly openai?: OpenAiReadingSetting;
  /**
   * The organization's own identifiers for the reading of the text by rules that runs together with the model (ADR-0060 slices 3 and 4: the text layer of a PDF, or
   * the recognised text of a scan or photo); memory only, never logged, audited or stored.
   */
  readonly own: OwnIdentity;
  /**
   * Set when the run replaces the proposal of a receipt that was read before (`receipt.extract` with `replace`): the state of the receipt when it was asked
   * for (`receiptStateOf`). The run is applied only while the receipt still has this state and is in `needs_review`.
   */
  readonly replaces?: string;
}

/** What a reading through an OpenAI-compatible provider needs besides address and model (ADR-0063). */
export interface OpenAiReadingSetting {
  readonly network: ExtractionNetwork;
  readonly reasoningEffort: string | null;
  /** The opened token; absent for a server in the own network that needs none. */
  readonly token: string | undefined;
  /** When the token was stored: part of the key of the extractor, so a new token makes a new client. */
  readonly tokenSetAt: string | null;
}

/** A reading of the text of a PDF, a scan or a photo by rules (ADR-0060): no network, no model; it waits behind no model reading. */
export interface RulesExtractionRequest extends ExtractionRequestBase {
  readonly kind: 'rules';
  /** The organization's own identifiers, gathered in the command. */
  readonly own: OwnIdentity;
  /** The model lane of the organization is paused for this cause (ADR-0063 point 5): the run of the rules says why the model did not read. */
  readonly modelFailure?: ModelFailureCode;
  /** As `replaces` of a model request: a second reading without a model (ADR-0065 section 4). */
  readonly replaces?: string;
}

export type ExtractionRequest = ModelExtractionRequest | RulesExtractionRequest;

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
  /** The job that reads a document with a model (ADR-0030) or its text layer by rules (ADR-0060); absent: nothing is ever extracted. */
  readonly extraction?: ExtractionPort | undefined;
  /** What the organization knows about itself (VAT ids, names, own and private IBANs) for the reading by rules; absent: nothing is known, nothing is excluded. */
  readonly ownIdentity?: ((context: HandlerContext) => Promise<OwnIdentity>) | undefined;
  /**
   * The number of pages of a PDF (read in the isolated PDF process by the server); undefined when it cannot be told. Needed by `receipt.split` to check the ranges (without it the command is
   * refused with `page_count_unavailable`); `receipt.merge` uses it to drop a range that covers the whole file again.
   */
  readonly pageCount?: ((bytes: Uint8Array, mimeType: string) => Promise<number | undefined>) | undefined;
  /** The contacts of the organization (name and VAT id, not archived) for the supplier name that a reading by rules looks up; absent: no contacts. */
  readonly knownContacts?: ((context: HandlerContext) => Promise<readonly { readonly name: string; readonly vatId: string | null }[]>) | undefined;
  /** Seals the token of an OpenAI-compatible provider for storage (ADR-0063); absent: `extraction_token.set` is refused with `extraction_token_unavailable`. */
  readonly tokenSealer?: ExtractionTokenSealer | undefined;
}

/** Types a model can read: pages as images. An XML file without a structured invoice is not one. */
export const MODEL_READABLE = /^(application\/pdf|image\/(jpeg|png))$/;
export const MODEL_READABLE_TYPES: readonly string[] = ['application/pdf', 'image/jpeg', 'image/png'];

/** What a request for the model carries from the setting: the provider, the address, the model and, for an OpenAI-compatible provider, its extras. */
export interface ReadingSetting {
  readonly provider: 'ollama' | 'openai_compatible';
  readonly url: string;
  readonly model: string;
  readonly openai?: OpenAiReadingSetting;
}

/**
 * The provider, address and model a document is read with: the setting of the organization when this server runs a job; otherwise undefined (no document is read by a model).
 * For `openai_compatible` the model reads only when the model lane is not paused, a public host has a consent for exactly its host and a token that opens (a server in the own network
 * needs no token), and the extractor of the provider is there. Read inside the transaction of the command, so a request carries the setting of its time.
 */
export async function readingSetting(context: HandlerContext, options: ReceiptCommandOptions): Promise<ReadingSetting | undefined> {
  const extraction = options.extraction;
  if (extraction === undefined) return undefined;
  const setting = await context.tx.tryGet?.(EXTRACTION_SETTING_STORE)?.current();
  if (setting === undefined || setting.url === null || setting.model === null) return undefined;
  if (setting.state === 'ollama') return { provider: 'ollama', url: setting.url, model: setting.model };
  if (setting.state !== 'openai_compatible') return undefined;
  if (extraction.paused?.(context.organizationId) != null) return undefined;
  const host = hostOf(setting.url);
  if (host === null) return undefined;
  const network = networkOfHost(host, setting.trustedNetwork);
  if (network === 'public' && setting.externalConsent?.host !== host) return undefined;
  const opened = await openedToken(context, options);
  if (opened === 'unreadable' || (network === 'public' && opened === undefined)) return undefined;
  return {
    provider: 'openai_compatible',
    url: setting.url,
    model: setting.model,
    openai: { network, reasoningEffort: setting.reasoningEffort, token: opened?.token, tokenSetAt: opened?.setAt ?? null },
  };
}

/** The token of the organization, opened: undefined when none is stored, `unreadable` when it does not open (another key) or this server has no sealer. */
export async function openedToken(context: HandlerContext, options: ReceiptCommandOptions): Promise<{ readonly token: string; readonly setAt: string } | 'unreadable' | undefined> {
  const record = await context.tx.tryGet?.(EXTRACTION_TOKEN_STORE)?.current();
  if (record === undefined) return undefined;
  if (options.tokenSealer === undefined) return 'unreadable';
  try {
    return { token: options.tokenSealer.open(record.sealed, context.organizationId), setAt: record.setAt };
  } catch {
    return 'unreadable';
  }
}

/** The token for another use of the same provider (the calculator); undefined when there is none that opens. */
export async function openedProviderToken(context: HandlerContext, options: Pick<ReceiptCommandOptions, 'tokenSealer'>): Promise<string | undefined> {
  const opened = await openedToken(context, options);
  return opened === undefined || opened === 'unreadable' ? undefined : opened.token;
}

/** The sentence of a refusal when no model reads: the setting is not on, or the model lane is paused for a cause. */
export async function noProviderMessage(context: HandlerContext, extraction: ReceiptCommandOptions['extraction']): Promise<string> {
  const setting = await context.tx.tryGet?.(EXTRACTION_SETTING_STORE)?.current();
  const paused = setting?.state === 'openai_compatible' ? extraction?.paused?.(context.organizationId) : null;
  if (paused != null) {
    return `The provider is paused since ${paused.since} (${paused.code}): documents are read by the rules only. Saving the setting, storing a token or a check that passes (extraction_settings.check) lifts the pause.`;
  }
  return 'Reading documents with a model is not turned on for this organization (extraction_settings.get says its state).';
}

/** What a reading needs of a receipt. */
export interface ReadableReceipt {
  readonly id: string;
  readonly status: string;
  readonly series: unknown;
  readonly extraction: unknown;
  readonly files: readonly { readonly id: string; readonly storageKey: string; readonly mimeType: string; readonly role?: string; readonly pageFrom?: number | null; readonly pageTo?: number | null }[];
}

/** How a reading was asked for: `replaces` (the state of a receipt in needs_review that the reading may replace), `asOneDocument` (do not look for several documents in the file). */
export interface ReadingAsked {
  readonly replaces?: string;
  readonly asOneDocument?: boolean;
}

/** The pages of the first file of a receipt, for a request: nothing when the receipt takes the whole file. */
export function firstRangeOf(file: { readonly pageFrom?: number | null; readonly pageTo?: number | null }): { pageFrom?: number; pageTo?: number } {
  return file.pageFrom != null && file.pageTo != null ? { pageFrom: file.pageFrom, pageTo: file.pageTo } : {};
}

/**
 * Asks for a reading by rules (ADR-0060) after the command has committed: of the text layer of a PDF, or of the text that the server's recognition reads from a scan or photo
 * (slice 4, only when the port says the recognition is there). For a receipt in the inbox without a run, when the caller acts
 * for a person and this organization has no model set up (the setting is undecided or off; with a model the model reads, ADR-0060 slice 3). The rules read no
 * network and no model, so they do not wait for the question of `readLater`. Returns whether a job was asked for (the page then says it is reading).
 */
export async function askForRulesReading(
  context: HandlerContext,
  options: ReceiptCommandOptions,
  receipt: ReadableReceipt,
  /** Set when the person asked for the reading (`receipt.extract`): a receipt that was read before is read again, and `replaces` (the state of a receipt in needs_review) is handed to the request. */
  asked?: ReadingAsked,
): Promise<boolean> {
  const extraction = options.extraction;
  const file = receipt.files[0];
  const userId = personOf(context);
  if (extraction === undefined || file === undefined || userId === undefined) return false;
  if (asked === undefined && (receipt.status !== 'inbox' || receipt.extraction !== null)) return false;
  if (receipt.series !== null || !MODEL_READABLE.test(file.mimeType)) return false;
  // A scan or photo is read by the rules only through the server's own text recognition (ADR-0060 slice 4): without its model files nothing would read it.
  if (file.mimeType !== 'application/pdf' && (await extraction.textRecognition?.()) !== true) return false;
  if ((await readingSetting(context, options)) !== undefined) return false;
  const setting = await context.tx.tryGet?.(EXTRACTION_SETTING_STORE)?.current();
  const paused = setting?.state === 'openai_compatible' ? extraction.paused?.(context.organizationId) : null;
  if (!extraction.reserve(context.organizationId, receipt.id)) return false;
  const own = await ownIdentityOf(context, options);
  const further = furtherPagesOf(receipt.files);
  const request: RulesExtractionRequest = {
    kind: 'rules',
    organizationId: context.organizationId,
    receiptId: receipt.id,
    fileId: file.id,
    storageKey: file.storageKey,
    mimeType: file.mimeType,
    userId,
    own,
    ...(further.length > 0 && { furtherPages: further }),
    ...firstRangeOf(file),
    ...(asked?.asOneDocument === true && { asOneDocument: true }),
    ...(paused != null && { modelFailure: paused.code }),
    ...(asked?.replaces !== undefined && { replaces: asked.replaces }),
  };
  const organizationId = context.organizationId;
  context.tx.get(COMMIT_HOOKS).add(
    () => extraction.start(request),
    () => extraction.release(organizationId, receipt.id),
  );
  return true;
}

/**
 * Asks for the reading of a receipt after the command has committed, the way a newly captured receipt is read: by the model of the organization when one is set up, else by the rules.
 * `asked` lifts the condition of a first reading (a receipt in the inbox without a run): the receipt is read now, and `replaces` lets a reading replace what a person entered
 * (a receipt in needs_review). Returns whether a job was asked for. Used after a split (ADR-0066 section 2).
 */
export async function askForReading(context: HandlerContext, options: ReceiptCommandOptions, receipt: ReadableReceipt, asked: ReadingAsked = {}): Promise<boolean> {
  const extraction = options.extraction;
  const file = receipt.files[0];
  const userId = personOf(context);
  if (extraction === undefined || file === undefined || userId === undefined || receipt.series !== null || !MODEL_READABLE.test(file.mimeType)) return false;
  const reading = await readingSetting(context, options);
  if (reading === undefined) return askForRulesReading(context, options, receipt, asked);
  if (!extraction.reserve(context.organizationId, receipt.id)) return false;
  const further = furtherPagesOf(receipt.files);
  const request: ModelExtractionRequest = {
    kind: 'model',
    organizationId: context.organizationId,
    receiptId: receipt.id,
    fileId: file.id,
    storageKey: file.storageKey,
    mimeType: file.mimeType,
    userId,
    own: await ownIdentityOf(context, options),
    ...(further.length > 0 && { furtherPages: further }),
    ...firstRangeOf(file),
    ...(asked.asOneDocument === true && { asOneDocument: true }),
    ...reading,
    ...(asked.replaces !== undefined && { replaces: asked.replaces }),
  };
  const organizationId = context.organizationId;
  context.tx.get(COMMIT_HOOKS).add(
    () => extraction.start(request),
    () => extraction.release(organizationId, receipt.id),
  );
  return true;
}

/** Most earlier supplier names a rules run reads from the books. */
const SUPPLIER_NAMES_LIMIT = 2000;

/** The supplier name the books give a document that was read by rules (ADR-0060 section 5); null when there is none or it is not unique. */
export async function supplierNameOf(
  context: HandlerContext,
  options: ReceiptCommandOptions,
  receipt: { readonly id: string; readonly direction: ReceiptDirection },
  vatId: string | null,
  guess: string | null,
): Promise<ResolvedName | null> {
  if (vatId === null && guess === null) return null;
  const contacts = (await options.knownContacts?.(context)) ?? [];
  const earlier = await repository(context).supplierNames({ direction: receipt.direction, excludeReceiptId: receipt.id, limit: SUPPLIER_NAMES_LIMIT });
  return resolveSupplierName({ vatId, guess, contacts, receipts: earlier.map((known) => ({ name: known.supplierName, vatId: known.supplierVatId })) });
}

/** The organization's own identifiers (VAT ids, IBANs, names) for a reading by rules; empty when nothing is known. Memory only. */
export async function ownIdentityOf(context: HandlerContext, options: ReceiptCommandOptions): Promise<OwnIdentity> {
  return (await options.ownIdentity?.(context)) ?? { vatIds: [], ibans: [], names: [] };
}

export function personOf(context: HandlerContext): string | undefined {
  return context.actor.type === 'user' ? context.actor.id : context.actor.onBehalfOfUserId;
}

export function repository(context: HandlerContext): ReceiptRepository {
  return context.tx.get(RECEIPT_STORE);
}

/**
 * The codes of a day that a payment difference cannot take: taxable above 0 %, or tax owed as the recipient. Outside the knowledge of the
 * country module none is named: the code is not judged here.
 */
export async function codesWithTax(context: HandlerContext, countries: CountryRegistry, on: string): Promise<ReadonlySet<string>> {
  const organization = await organizationOf(context);
  const keys = new Set<string>();
  try {
    for (const code of countries.get(organization.country).tax.codes(on)) {
      if (code.category === 'reverse_charge' || code.category === 'intra_community' || (code.category === 'taxable' && code.rate > 0)) keys.add(code.key);
    }
  } catch (error) {
    if (!(error instanceof OutsideKnowledgeError)) throw error;
  }
  return keys;
}

/**
 * The codes of a day with which the recipient owes the tax (reverse charge, intra-community). A day before what the country module knows is
 * judged by its first known day: the kind of a code is what counts here, not its rate. After the knowledge none is named (the booking refuses).
 */
export async function codesOwedByRecipient(context: HandlerContext, countries: CountryRegistry, on: string): Promise<ReadonlySet<string>> {
  const module = countries.get((await organizationOf(context)).country);
  const keys = new Set<string>();
  try {
    for (const code of module.tax.codes(on < module.meta.knowledgeFrom ? module.meta.knowledgeFrom : on)) {
      if (code.category === 'reverse_charge' || code.category === 'intra_community') keys.add(code.key);
    }
  } catch (error) {
    if (!(error instanceof OutsideKnowledgeError)) throw error;
  }
  return keys;
}

/**
 * The codes of a day that carry no tax and that the recipient does not owe under: with one of them the VAT a document shows is not deducted. A day
 * before what the country module knows is judged by its first known day, as for the owed codes; after the knowledge none is named.
 */
export async function codesWithoutTax(context: HandlerContext, countries: CountryRegistry, on: string): Promise<ReadonlySet<string>> {
  const module = countries.get((await organizationOf(context)).country);
  const keys = new Set<string>();
  try {
    for (const code of module.tax.codes(on < module.meta.knowledgeFrom ? module.meta.knowledgeFrom : on)) {
      if (code.category !== 'reverse_charge' && code.category !== 'intra_community' && !(code.category === 'taxable' && code.rate > 0)) keys.add(code.key);
    }
  } catch (error) {
    if (!(error instanceof OutsideKnowledgeError)) throw error;
  }
  return keys;
}

/** The tax codes a purchase of this date can carry, as the country module knows them; empty outside its knowledge. */
export async function inputTaxCodesOf(context: HandlerContext, countries: CountryRegistry, on: string): Promise<readonly TaxCode[]> {
  const organization = await organizationOf(context);
  try {
    return countries.get(organization.country).tax.codes(on).filter((code) => code.direction === 'input' || code.direction === 'both');
  } catch (error) {
    if (!(error instanceof OutsideKnowledgeError)) throw error;
    return [];
  }
}

/**
 * The part of the checks' context that says a line deducts owed tax where the category excludes it (ADR-0070 section 2). Empty when no line has a
 * deductible owed code, or when the VAT scheme of the day deducts no input tax at all.
 */
async function deductionExclusionOf(context: HandlerContext, countries: CountryRegistry, detail: ReceiptDetail, on: string): Promise<Pick<CheckContext, 'deductionExclusion'>> {
  const module = countries.get((await organizationOf(context)).country);
  const day = on < module.meta.knowledgeFrom ? module.meta.knowledgeFrom : on;
  const codes = await inputTaxCodesOf(context, countries, day);
  const deductibleOwedCodes = new Set(codes.filter((code) => (code.category === 'reverse_charge' || code.category === 'intra_community') && code.inputDeductible !== false).map((code) => code.key));
  if (!detail.lines.some((line) => line.taxCodeKey !== null && deductibleOwedCodes.has(line.taxCodeKey))) return {};
  const profile = await context.tx.get(TAX_PROFILE_STORE).at(on);
  if (profile !== undefined && module.taxProfile.schemes().find((scheme) => scheme.key === profile.vatScheme)?.mayDeductInputVat === false) return {};
  const excluding = new Set(codes.filter((code) => code.inputDeductible === false).map((code) => code.key));
  const accounts = await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false });
  const excludedCategories = new Set(accounts.filter((account) => account.defaultTaxCode != null && excluding.has(account.defaultTaxCode)).map((account) => account.id));
  return { deductionExclusion: { deductibleOwedCodes, excludedCategories } };
}

/**
 * What the checks of a receipt need. An income receipt is also checked against the chart (its categories are income accounts) and, where the
 * country registry is at hand, against the tax codes (their direction is output or both); an expense receipt needs only the base currency.
 */
export async function checkContextOf(context: HandlerContext, detail: ReceiptDetail, countries?: CountryRegistry): Promise<CheckContext> {
  const organization = await organizationOf(context);
  if (detail.direction !== 'income') {
    const on = detail.serviceDateTo ?? detail.issueDate ?? today(context);
    return {
      baseCurrency: organization.baseCurrency,
      ...(countries !== undefined && detail.lines.some((line) => line.paymentDifference) && { taxedCodes: await codesWithTax(context, countries, on) }),
      ...(countries !== undefined && detail.lines.some((line) => line.tax !== 0) && { owedTaxCodes: await codesOwedByRecipient(context, countries, on) }),
      ...(countries !== undefined && detail.taxTotal !== null && detail.lines.some((line) => line.taxCodeKey !== null) && { untaxedCodes: await codesWithoutTax(context, countries, on) }),
      ...(countries !== undefined && detail.lines.some((line) => line.taxCodeKey !== null && line.accountId !== null) && (await deductionExclusionOf(context, countries, detail, on))),
    };
  }
  const accounts = await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false });
  const accountKinds = new Map(accounts.map((account) => [account.id, account.kind as string]));
  const taxDirections = new Map<string, 'input' | 'output' | 'both'>();
  if (countries !== undefined) {
    try {
      const on = detail.serviceDateTo ?? detail.issueDate ?? today(context);
      for (const code of countries.get(organization.country).tax.codes(on)) taxDirections.set(code.key, code.direction);
    } catch (error) {
      if (!(error instanceof OutsideKnowledgeError)) throw error;
    }
  }
  return { baseCurrency: organization.baseCurrency, accountKinds, taxDirections };
}

/** The checks of a receipt (the same list `receipt.get` shows and `receipt.mark_ready` and `receipt.book` stop at). */
export async function receiptChecks(context: HandlerContext, detail: ReceiptDetail, countries?: CountryRegistry, duplicates?: readonly DuplicateMatch[]): Promise<ReceiptCheck[]> {
  const found = duplicates ?? (await duplicatesOf(context, detail));
  return checkReceipt(detail, { ...(await checkContextOf(context, detail, countries)), possibleDuplicates: found.length });
}

/** Statuses whose receipt is not looked at for a second copy: it was set aside or comes from another system as booked. */
const NO_DUPLICATE_LOOKUP: readonly string[] = ['rejected', 'duplicate', 'imported'];

/** The other receipts that may be the same document, from the values of this one (one query; never run per row of a list). */
export async function duplicatesOf(context: HandlerContext, detail: ReceiptDetail): Promise<DuplicateMatch[]> {
  if (NO_DUPLICATE_LOOKUP.includes(detail.status)) return [];
  return findDuplicates(detail, await repository(context).duplicateCandidates(detail));
}

/** The page files (of a type a reading takes) after the first that the newest run did not read; 0 without a run and with a structured one. */
export function unreadPagesOf(detail: ReceiptDetail): number {
  const run = detail.extraction;
  if (run === null || run.method === 'structured') return 0;
  return detail.files.filter((file) => file.role === 'page' && MODEL_READABLE.test(file.mimeType) && !run.fileIds.includes(file.id)).length;
}

/**
 * The role a file gets that is added to a receipt (ADR-0065 section 1): the first file is a page; an XML file is a page only in the first place, so on a receipt that has a file it is an attachment;
 * and a receipt whose values come from a structured e-invoice keeps that file first and holds every other file as an attachment.
 */
export function roleOfAddedFile(receipt: { readonly files: readonly unknown[]; readonly extraction: ReceiptDetail['extraction'] }, mimeType: string, requested: ReceiptFileRole): ReceiptFileRole {
  if (receipt.files.length === 0) return 'page';
  if (mimeType === 'application/xml' || receipt.extraction?.method === 'structured') return 'attachment';
  return requested;
}

/** The pages of a document after the first file, as a reading takes them: files with the role page and a type a reading takes, in order. */
export function furtherPagesOf(files: readonly { readonly id: string; readonly storageKey: string; readonly mimeType: string; readonly role?: string; readonly pageFrom?: number | null; readonly pageTo?: number | null }[]): ReadingFile[] {
  return files
    .slice(1)
    .filter((file) => (file.role ?? 'page') === 'page' && MODEL_READABLE.test(file.mimeType))
    .map((file) => ({ fileId: file.id, storageKey: file.storageKey, mimeType: file.mimeType, ...firstRangeOf(file) }));
}

/**
 * The state of a receipt as a short hash: its header, payment hints, status and lines, never the run or the files. A second reading
 * (`receipt.extract` with `replace`) remembers it when it is asked for and is applied only while the receipt still has it, so a change made while
 * the model read (also a change back) is never written over. The value is a hash of document content: it is not output and not audited.
 */
export function receiptStateOf(receipt: ReceiptDetail): string {
  const { files: _files, mergedIntoId: _mergedIntoId, entries: _entries, extraction: _extraction, reviewedAt: _reviewedAt, extractionHint: _extractionHint, ...rest } = receipt;
  return sha256Hex(new TextEncoder().encode(JSON.stringify(rest)));
}

export async function toDetailOutput(context: HandlerContext, detail: ReceiptDetail, countries?: CountryRegistry): Promise<DetailOutput> {
  // The checks are about booking a receipt; an imported one is kept as booked elsewhere and is never booked here.
  const duplicates = await duplicatesOf(context, detail);
  const checks: ReceiptCheck[] = detail.status === 'imported' ? [] : await receiptChecks(context, detail, countries, duplicates);
  const reference = detail.origin === 'import' ? await context.tx.tryGet?.(IMPORT_STORE)?.findReferenceByTarget({ targetType: 'receipt', targetId: detail.id }) : undefined;
  return receiptDetailOutput.parse({ ...detail, mergedInto: detail.mergedIntoId, unreadPages: unreadPagesOf(detail), extraction: toExtractionOutput(detail), checks, duplicates, importedFrom: reference === undefined ? null : { sourceSystem: reference.sourceSystem, sourceKind: reference.sourceKind } });
}

/** The receipt with what a page needs to know about the model: is a provider on, is a job reading this receipt (`asking`: one was asked for in this command). Every command that answers with the receipt uses it. */
export async function toDetailWithState(context: HandlerContext, extraction: ReceiptCommandOptions['extraction'], detail: ReceiptDetail, asking = false, countries?: CountryRegistry) {
  const setting = await context.tx.tryGet?.(EXTRACTION_SETTING_STORE)?.current();
  const on = extraction !== undefined && (setting?.state === 'ollama' || setting?.state === 'openai_compatible');
  return {
    ...(await toDetailOutput(context, detail, countries)),
    extractionState: {
      providerOn: on,
      provider: on ? setting.state : null,
      model: on ? setting.model : null,
      providerHost: on && setting.state === 'openai_compatible' ? providerHostOf(setting.url) : null,
      setting: viewOf(setting),
      jobRunning: asking || (extraction?.isBusy(context.organizationId, detail.id) ?? false),
    },
  };
}

/** The host with port of a provider address, as the extraction job records it on a run; null for text that is no URL. */
function providerHostOf(url: string | null): string | null {
  if (url === null) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

export function toRecordOutput(record: ReceiptRecord): z.output<typeof receiptOutput> {
  return receiptOutput.parse(record);
}

export const today = (context: HandlerContext): string => context.now.toISOString().slice(0, 10);

/** The kind has to be one of those the direction offers (ADR-0045 section 2). */
export function assertKindFits(receiptDirection: ReceiptDirection, receiptKind: ReceiptKind): void {
  if (KINDS_BY_DIRECTION[receiptDirection].includes(receiptKind)) return;
  throw new ReceiptError(
    'kind_not_for_direction',
    `The kind ${receiptKind} is not for ${receiptDirection === 'income' ? 'an income receipt' : 'an expense receipt'}; ${receiptDirection} takes ${KINDS_BY_DIRECTION[receiptDirection].join(', ')}.`,
  );
}

/** Receipts that may still be edited, reviewed or rejected: not booked, no booking draft. */
export function assertEditable(receipt: ReceiptDetail): void {
  if (receipt.status === 'imported') {
    throw new ReceiptError('frozen', 'The receipt was imported as booked from another system and cannot be changed.');
  }
  if (receipt.status === 'booked' || receipt.journalEntryId !== null) {
    throw new ReceiptError('frozen', 'The receipt is booked or has a booking draft; discard the draft (or reverse the entry) before changing it.');
  }
  if (receipt.owedTaxEntryId !== null) {
    throw new ReceiptError('frozen', 'The tax of this receipt is booked; reverse the tax entry first (journal.reverse), then change the receipt.');
  }
  if (receipt.status === 'rejected' || receipt.status === 'duplicate') {
    throw new ReceiptError('wrong_status', `The receipt is ${receipt.status}; reopen it first.`);
  }
}

export async function requireReceipt(context: HandlerContext, receiptId: string): Promise<ReceiptDetail> {
  const receipt = await repository(context).get(receiptId);
  if (receipt === undefined) throw new ReceiptError('not_found', `No receipt ${receiptId}.`);
  return receipt;
}

/** The last day the country module says the record must be kept, for a record that relates to this date. */
export function retainUntil(countries: CountryRegistry, country: string, date: string): string {
  return countries.get(country).retention.retainUntil('receipt', date);
}

/** Retention date for `date`, falling back to `fallbackDate` when `date` lies outside the country module's knowledge range. */
export function retainUntilSafe(countries: CountryRegistry, country: string, date: string, fallbackDate: string): string {
  try {
    return retainUntil(countries, country, date);
  } catch (error) {
    if (!(error instanceof OutsideKnowledgeError)) throw error;
    return retainUntil(countries, country, fallbackDate);
  }
}

/** A receipt output for the audit log without the list of possible duplicates (it names other receipts and is recomputed at every read): only its count stays. */
export function auditWithoutDuplicates<T extends { readonly duplicates: readonly unknown[] }>(output: T): Omit<T, 'duplicates'> & { readonly duplicateCount: number } {
  const { duplicates, ...rest } = output;
  return { ...rest, duplicateCount: duplicates.length };
}

/** Non-content receipt metadata for audit outputs on capture/extract (ADR-0030). */
export function redactReceiptForAudit(receipt: z.output<typeof receiptWithStateOutput>) {
  return {
    id: receipt.id,
    status: receipt.status,
    kind: receipt.kind,
    direction: receipt.direction,
    origin: receipt.origin,
    currency: receipt.currency,
    fileIds: receipt.files.map((file) => file.id),
    lineCount: receipt.lines.length,
    duplicateCount: receipt.duplicates.length,
    extraction:
      receipt.extraction === null
        ? null
        : receipt.extraction.method === 'structured'
          ? { method: receipt.extraction.method, syntax: receipt.extraction.syntax, container: receipt.extraction.container }
          : receipt.extraction.method === 'rules'
            ? { method: receipt.extraction.method, outcome: receipt.extraction.outcome }
            : { method: receipt.extraction.method, outcome: receipt.extraction.outcome, provider: receipt.extraction.provider, model: receipt.extraction.model },
    extractionState: receipt.extractionState,
  };
}

/** A line of `receipt.update` after the private share was resolved: share and note are always given. */
export type ResolvedLine = Omit<z.output<typeof lineInput>, 'privateShareBp' | 'privateShareNote'> & { readonly privateShareBp: number; readonly privateShareNote: string | null };

/**
 * Settles the private share of every line (ADR-0051, slice 3, default per category). A line that gives a share (also 0 or null) keeps what it gives.
 * A line that leaves the share out takes the default of its category when the category is set or changed (the line at the same position had another
 * one), keeps the stored share when the category stays, and has none otherwise. No default goes to a line of an income receipt, to an asset line or
 * to a tax code that is refused with a share (tax owed as the recipient): those lines get none, without an error. The default is read here and
 * stored on the line; booking reads the line only.
 */
export async function resolvePrivateShares(
  context: HandlerContext,
  countries: CountryRegistry,
  lines: ReadonlyArray<z.output<typeof lineInput>>,
  where: { readonly receipt: ReceiptDetail; readonly income: boolean; readonly on: string; readonly accounts: readonly { readonly id: string; readonly defaultPrivateShareBp: number | null; readonly defaultPrivateShareNote: string | null }[] },
): Promise<ResolvedLine[]> {
  let noShareTaxCodes: ReadonlySet<string> | undefined;
  const refusedTaxCodes = async (): Promise<ReadonlySet<string>> => {
    if (noShareTaxCodes !== undefined) return noShareTaxCodes;
    const keys = new Set<string>();
    try {
      for (const code of countries.get((await organizationOf(context)).country).tax.codes(where.on)) {
        if (code.category === 'reverse_charge' || code.category === 'intra_community') keys.add(code.key);
      }
    } catch (error) {
      if (!(error instanceof OutsideKnowledgeError)) throw error;
    }
    noShareTaxCodes = keys;
    return keys;
  };
  const resolved: ResolvedLine[] = [];
  for (const [index, line] of lines.entries()) {
    const { privateShareBp, privateShareNote, ...rest } = line;
    // A payment difference never takes the category's default share; a share given for it is refused by the caller.
    if (line.paymentDifference) {
      resolved.push({ ...rest, privateShareBp: privateShareBp ?? 0, privateShareNote: privateShareNote ?? null });
      continue;
    }
    if (privateShareBp !== undefined) {
      // Explicit: null is "no share".
      resolved.push({ ...rest, privateShareBp: privateShareBp ?? 0, privateShareNote: privateShareNote ?? null });
      continue;
    }
    const before = where.receipt.lines[index];
    const categoryStays = before !== undefined && before.accountId !== null && before.accountId === line.accountId && line.asset === null && !where.income;
    if (categoryStays) {
      resolved.push({ ...rest, privateShareBp: before.privateShareBp, privateShareNote: privateShareNote === undefined ? before.privateShareNote : privateShareNote });
      continue;
    }
    const account = line.accountId === null ? undefined : where.accounts.find((candidate) => candidate.id === line.accountId);
    const wanted = account?.defaultPrivateShareBp ?? null;
    const allowed = wanted !== null && !where.income && line.asset === null && !(line.taxCodeKey !== null && (await refusedTaxCodes()).has(line.taxCodeKey));
    if (allowed) resolved.push({ ...rest, privateShareBp: wanted, privateShareNote: privateShareNote === undefined ? (account?.defaultPrivateShareNote ?? null) : privateShareNote });
    else resolved.push({ ...rest, privateShareBp: 0, privateShareNote: privateShareNote ?? null });
  }
  return resolved;
}
