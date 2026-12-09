import type { HandlerContext } from '@marie/core';
import {
  taxCodeFits,
  undecidedExceptions,
  type InvoiceCombination,
  type OpenYearCountry,
  type PlanException,
} from '@marie/import-sevdesk';
import { IMPORT_DRAFT_STORE, type ImportDraft, type StoredImportDecision } from '@marie/ledger';
import { z } from 'zod';
import type { ExternalCallGate } from './external-calls.js';
import { ImportDraftError, type DraftPlan, type ImportDraftService, type MappingStatus } from './import-draft-service.js';

export const SOURCE_SYSTEM = 'sevdesk';

export const problemSchema = z.object({ code: z.string(), count: z.int() });
export const mappingStatusSchema = z.object({
  /** `missing`: nothing saved. `incomplete`: saved, but the check of the module refuses it (or rows are undecided). `ok`: applied to the plan. `unchecked`: there is no plan to check it against yet. */
  state: z.enum(['missing', 'incomplete', 'ok', 'unchecked']),
  problems: z.array(problemSchema),
  /** The check accounts or combinations in use the mapping has to cover; null without a plan. */
  rows: z.int().nullable(),
});
export const planStateSchema = z.object({
  state: z.enum(['ready', 'not_configured', 'source_missing', 'scope_missing', 'failed']),
  /** The code of the refusal when `failed` (`import_seal_mismatch` ...). */
  code: z.string().nullable(),
});
export const mappingsSchema = z.object({ bank: mappingStatusSchema, account: mappingStatusSchema, invoice: mappingStatusSchema });
export const mappingBody = z.record(z.string(), z.unknown());
export const isoDate = z.iso.date();
export const sourceKind = z.enum(['voucher', 'invoice']);
export const choice = z.enum(['leave_out', 'as_receipt_for_review']);
export const sourceId = z.string().min(1).max(200);

export const exceptionSchema = z.object({
  sourceKind,
  sourceId,
  reason: z.string(),
  year: z.int().nullable(),
  date: z.string().nullable(),
  number: z.string().nullable(),
  contactName: z.string().nullable(),
  gross: z.int().nullable(),
  currency: z.string().nullable(),
  direction: z.enum(['expense', 'income']).nullable(),
  hasFile: z.boolean(),
  template: z.object({ voucherId: z.string(), name: z.string(), intervalMonths: z.int().nullable(), hasFile: z.boolean() }).nullable(),
  choices: z.array(choice),
  decision: choice.nullable(),
});

export const reportSchema = z.object({
  sourceSystem: z.string(),
  mode: z.enum(['dry_run', 'applied']),
  cutover: isoDate,
  closedThroughYear: z.int().nullable(),
  rowsRead: z.record(z.string(), z.int()),
  missingResources: z.array(z.string()),
  blockingResources: z.array(z.string()),
  blockingTaxYears: z.array(z.int()),
  /** The counts of what would be imported, as the report of the command line has them (accounts, receipts, entries, years, bank, open years ...). */
  planned: z.record(z.string(), z.unknown()),
  problems: z.array(z.object({ reason: z.string(), kind: z.string(), count: z.int(), disposition: z.enum(['skipped', 'flagged', 'info']) })),
});

export type Mappings = DraftPlan['mappings'];

const EMPTY_STATUS: MappingStatus = { state: 'unchecked', problems: [], rows: null };

export function service(options: ImportDraftService | undefined): ImportDraftService {
  if (options === undefined) throw new ImportDraftError('import_not_configured', 'The import is not set up on this server (MARIE_IMPORT_DIR).');
  return options;
}

export async function readDraft(context: HandlerContext): Promise<{ readonly draft: ImportDraft | undefined; readonly decisions: readonly StoredImportDecision[] }> {
  const store = context.tx.get(IMPORT_DRAFT_STORE);
  const draft = await store.find(SOURCE_SYSTEM);
  return { draft, decisions: draft === undefined ? [] : await store.listDecisions(draft.id) };
}

/** A plan for what the draft holds now, or the code of the refusal. Anything but a refusal of the import module is not caught. */
export async function tryPlan(importer: ImportDraftService, context: HandlerContext, draft: ImportDraft | undefined, decisions: readonly StoredImportDecision[]): Promise<{ readonly built: DraftPlan } | { readonly code: string }> {
  try {
    if (draft === undefined) throw new ImportDraftError('import_source_missing', 'Choose the export first.');
    return { built: await importer.planFor(context.organizationId, draft, decisions) };
  } catch (error) {
    if (error instanceof ImportDraftError) return { code: error.code };
    throw error;
  }
}

/** The plan the command needs, or the refusal. */
export async function needPlan(importer: ImportDraftService, context: HandlerContext): Promise<{ readonly draft: ImportDraft; readonly decisions: readonly StoredImportDecision[]; readonly built: DraftPlan }> {
  const { draft, decisions } = await readDraft(context);
  const blocker = importer.blockerOf(draft);
  if (draft === undefined || blocker === 'source_missing') throw new ImportDraftError('import_source_missing', 'Choose the export first.');
  if (blocker === 'scope_missing') throw new ImportDraftError('import_scope_missing', 'Choose the cut-over date and the last closed year first.');
  return { draft, decisions, built: await importer.planFor(context.organizationId, draft, decisions) };
}

export const planStateOf = (importer: ImportDraftService | undefined, draft: ImportDraft | undefined, outcome: { readonly built: DraftPlan } | { readonly code: string } | undefined): z.output<typeof planStateSchema> => {
  if (importer === undefined) return { state: 'not_configured', code: null };
  const blocker = importer.blockerOf(draft);
  if (blocker !== null) return { state: blocker, code: null };
  if (outcome === undefined || 'built' in outcome) return { state: 'ready', code: null };
  return { state: 'failed', code: outcome.code };
};

export const plainStatus = (status: MappingStatus) => ({ state: status.state, problems: status.problems.map((problem) => ({ ...problem })), rows: status.rows });
export const plainMappings = (mappings: Mappings) => ({ bank: plainStatus(mappings.bank), account: plainStatus(mappings.account), invoice: plainStatus(mappings.invoice) });

export const mappingsOf = (outcome: { readonly built: DraftPlan } | { readonly code: string } | undefined): Mappings => (outcome !== undefined && 'built' in outcome ? outcome.built.mappings : { bank: EMPTY_STATUS, account: EMPTY_STATUS, invoice: EMPTY_STATUS });

/** Saved but not checkable: `unchecked`; nothing saved: `missing`. */
export function withSavedState(draft: ImportDraft | undefined, mappings: Mappings, outcome: { readonly built: DraftPlan } | { readonly code: string } | undefined): Mappings {
  if (outcome !== undefined && 'built' in outcome) return mappings;
  const of = (saved: unknown): MappingStatus => (saved === null || saved === undefined ? { state: 'missing', problems: [], rows: null } : EMPTY_STATUS);
  return { bank: of(draft?.bankMapping), account: of(draft?.accountMapping), invoice: of(draft?.invoiceMapping) };
}

export const percent = (rateBp: number): number => rateBp / 100;
export const categoryOption = (entry: { readonly key: string; readonly label: string | null; readonly examples?: string | null; readonly defaultTaxCode?: string | null }) => ({ key: entry.key, label: entry.label, examples: entry.examples ?? null, defaultTaxCodeKey: entry.defaultTaxCode ?? null });
export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
export const stringOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

export function undecidedOf(plan: { readonly exceptions: readonly PlanException[] }): number {
  return undecidedExceptions(plan);
}

/** What the fetch of the company record needs from outside: for tests only (the host itself is fixed in the fetch module). */
export interface CompanyFetchOptions {
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  /** How long after the request's own timeout the gate ends the call (default 2 s). */
  readonly deadlineMarginMs?: number;
  /** A gate of its own instead of the one of the process. */
  readonly gate?: ExternalCallGate;
}

const companyFieldSchemas = {
  legalName: z.string().optional(),
  addressLine1: z.string().optional(),
  postalCode: z.string().optional(),
  city: z.string().optional(),
  vatId: z.string().optional(),
  taxNumber: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  web: z.string().optional(),
  iban: z.string().optional(),
  bic: z.string().optional(),
  companyRegisterNumber: z.string().optional(),
  defaultPaymentDays: z.int().optional(),
  invoiceFooterText: z.string().optional(),
};

/** The proposal for the company profile and what was not taken (codes only). Neither command changes the profile. */
export const companyProposalSchema = z.object({
  proposal: z.object(companyFieldSchemas),
  notTaken: z.array(z.object({ field: z.string(), code: z.string() })),
});

const safe = <T>(read: () => readonly T[]): readonly T[] => {
  try {
    return read();
  } catch {
    return [];
  }
};

/** The income categories valid on both dates of a combination. */
export function incomeCategoriesFor(country: OpenYearCountry, combination: InvoiceCombination) {
  const last = new Set(safe(() => country.incomeCategories(combination.lastDate)).map((category) => category.key));
  return safe(() => country.incomeCategories(combination.firstDate)).filter((category) => last.has(category.key));
}

/** The output tax codes that would pass the check: valid for output tax on both dates and fitting the rate and the tax of the source. */
export function outputTaxCodesFor(country: OpenYearCountry, combination: InvoiceCombination) {
  const last = new Map(safe(() => country.taxCodes(combination.lastDate)).map((code) => [code.key, code]));
  const source = { rateBp: combination.rateBp, taxZero: combination.taxAllZero };
  return safe(() => country.taxCodes(combination.firstDate)).filter((code) => {
    const other = last.get(code.key);
    return code.direction !== 'input' && other !== undefined && other.direction !== 'input' && taxCodeFits(code, source) && taxCodeFits(other, source);
  });
}
