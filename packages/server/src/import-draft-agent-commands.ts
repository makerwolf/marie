/**
 * What an external agent (MCP) may do for the import mappings (ADR-0038, section 7): read the context of the combinations (the names of suppliers or
 * customers and the texts of positions, never an amount) and write proposals, never decisions.
 *
 * - `import_draft.account_mapping_context` / `import_draft.invoice_mapping_context`: scope `import:read`. The names are personal data of third parties
 *   that a model provider will see, so every call is recorded in the file access log (kind `import_context`, no content).
 * - `import_draft.account_mapping_positions`: scope `import:read`, the single positions of one combination (names, texts, amounts) for the person
 *   who decides it (the web dialog) and for agents; recorded in the file access log like the context.
 * - `import_draft.propose_account_mapping` / `import_draft.propose_invoice_mapping`: scope `import:write`, risk `draft`. A row is written as origin
 *   `agent`, `confirmed: false`, only into a combination that is open or holds a proposal; a combination that holds a decision is skipped and reported.
 *   All or nothing for the values: one invalid row refuses the call and nothing is stored. The rest of the stored mapping is kept as it is.
 *
 * The audit log holds counts only, never an account or a customer name.
 */
import { defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import {
  MAX_REASON_LENGTH,
  accountMappingRowProblems,
  accountMappingTemplateRow,
  combinationKey,
  keyOfCombination,
  hasValue,
  inspectAccountMapping,
  invoiceCombinationKey,
  invoiceMappingRowProblems,
  noContext,
  readProvenance,
  type AccountCombination,
  type InvoiceCombination,
} from '@marie/import-sevdesk';
import { FILE_ACCESS_LOG } from '@marie/files';
import { IMPORT_DRAFT_STORE, type ImportDraft } from '@marie/ledger';
import { z } from 'zod';
import { ImportDraftError, type DraftPlan, type ImportDraftService } from './import-draft-service.js';
import { isObject, mappingStatusSchema, mappingsOf, needPlan, percent, planStateOf, planStateSchema, problemSchema, readDraft, service, SOURCE_SYSTEM, tryPlan, withSavedState } from './import-draft-schemas.js';

/** Rows of one call: more than the combinations of any real export. */
const MAX_ROWS = 500;
const MAX_REASON = 200;

const frequentSchema = z.object({ text: z.string(), count: z.int() });
const contextFields = {
  /** The most frequent names (at most five): suppliers for the account mapping, customers for the invoice mapping. With the number of positions they occur in. */
  names: z.array(frequentSchema),
  /** The most frequent position texts (at most five). */
  positionTexts: z.array(frequentSchema),
};
const expectedVersionField = z.int().min(0).describe('The `draft.version` of import_draft.get (0 while there is no draft) the mapping was read at. Required: if the draft changed since, the call is refused with import_draft_changed and nothing is stored.');
const reasonField = z.string().trim().min(1).max(MAX_REASON).describe(`Why, in one or two sentences the person can check (at most ${MAX_REASON} characters). Shown beside the row.`);

const accountIdentity = {
  accountId: z.string().min(1),
  taxType: z.string().min(1),
  taxSetId: z.string().nullable(),
  ratePercent: z.number(),
  /** `income`: the row of a revenue voucher (ADR-0045 slice 4); absent: the expense row of the same booking account. An account used in both directions has two rows. */
  direction: z.literal('income').optional(),
};
const invoiceIdentity = { taxType: z.string().min(1), taxSetId: z.string().nullable(), smallSettlement: z.boolean(), ratePercent: z.number() };

/** Reading names and texts of third parties is an access to personal data: it goes into the file access log, without the content. */
async function recordContextRead(context: HandlerContext): Promise<void> {
  const { actor } = context;
  await context.tx.get(FILE_ACCESS_LOG).record({
    kind: 'import_context',
    actorType: actor.type,
    actorId: actor.id,
    ...(actor.onBehalfOfUserId !== undefined && { onBehalfOfUserId: actor.onBehalfOfUserId }),
    ...(actor.grantId !== undefined && { grantId: actor.grantId }),
    channel: context.channel,
  });
}

const rateBpOf = (ratePercent: number): number | null => {
  const bp = Math.round(ratePercent * 100);
  return Number.isFinite(bp) && Math.abs(ratePercent * 100 - bp) <= 1e-6 ? bp : null;
};

function accountEntryKey(entry: Record<string, unknown>): string | null {
  const bp = typeof entry['ratePercent'] === 'number' ? rateBpOf(entry['ratePercent']) : null;
  const taxSet = entry['taxSetId'] === undefined ? null : entry['taxSetId'];
  if (typeof entry['accountId'] !== 'string' || typeof entry['taxType'] !== 'string' || bp === null || !(taxSet === null || typeof taxSet === 'string')) return null;
  return combinationKey(entry['accountId'].trim(), entry['taxType'], taxSet, bp, entry['direction'] === 'income' ? 'income' : 'expense');
}

function invoiceEntryKey(entry: Record<string, unknown>): string | null {
  const bp = typeof entry['ratePercent'] === 'number' ? rateBpOf(entry['ratePercent']) : null;
  const taxSet = entry['taxSetId'] === undefined ? null : entry['taxSetId'];
  if (typeof entry['taxType'] !== 'string' || bp === null || !(taxSet === null || typeof taxSet === 'string')) return null;
  return invoiceCombinationKey(entry['taxType'], taxSet, entry['smallSettlement'] === true, bp);
}

interface BaseFile {
  readonly version: number;
  readonly entries: Record<string, unknown>[];
  /** The other fields of the file (`help`), kept as they are. */
  readonly keep: Record<string, unknown>;
}

/** The stored mapping to merge into: its rows as they are, or an empty file. A stored mapping that is not readable or was made for other years is not replaced. */
function baseFile(raw: unknown, until: string, closedThrough: number | null): BaseFile {
  if (raw === null || raw === undefined) return { version: 2, entries: [], keep: {} };
  if (!isObject(raw) || !Array.isArray(raw['combinations']) || (raw['version'] !== 1 && raw['version'] !== 2) || raw['until'] !== until || raw['closedThrough'] !== closedThrough || !(raw['combinations'] as unknown[]).every(isObject)) {
    throw new ImportDraftError('import_mapping_unusable', 'The saved mapping cannot be extended: it is not readable or was made for other years. Open the page of the mapping in the web app and save it first.');
  }
  const { combinations, version, ...keep } = raw;
  return { version: version as number, entries: (combinations as Record<string, unknown>[]).map((entry) => ({ ...entry })), keep };
}

async function checkVersion(context: HandlerContext, expectedVersion: number): Promise<void> {
  if (expectedVersion !== ((await context.tx.get(IMPORT_DRAFT_STORE).find(SOURCE_SYSTEM))?.version ?? 0)) {
    throw new ImportDraftError('import_draft_changed', 'The import draft was changed by someone else since it was read. Read it again (import_draft.get) and decide anew.');
  }
}

interface Merge<Identity> {
  readonly source: ImportDraftService;
  readonly context: HandlerContext;
  readonly draft: ImportDraft;
  readonly field: 'accountMapping' | 'invoiceMapping';
  readonly kind: 'account' | 'invoice';
  readonly file: BaseFile;
  readonly until: string;
  readonly closedThrough: number | null;
  readonly writes: ReadonlyMap<string, Record<string, unknown>>;
  readonly keyOfEntry: (entry: Record<string, unknown>) => string | null;
  readonly decided: readonly Identity[];
  readonly unknown: readonly Identity[];
}

/** Merges the proposals into the stored rows (a row of the same combination is replaced, the others are appended), saves, and answers with the state of the mapping. */
async function merge<Identity>(options: Merge<Identity>) {
  const { context, source, writes } = options;
  const skipped = (rows: readonly Identity[]) => ({ count: rows.length, rows: [...rows] });
  let saved = options.draft;
  if (writes.size > 0) {
    const replaced = new Set<string>();
    const entries = options.file.entries.map((entry) => {
      const key = options.keyOfEntry(entry);
      const write = key === null ? undefined : writes.get(key);
      if (write === undefined) return entry;
      replaced.add(key as string);
      return { ...write };
    });
    for (const [key, write] of writes) if (!replaced.has(key)) entries.push({ ...write });
    const mapping = { ...options.file.keep, version: 2, until: options.until, closedThrough: options.closedThrough, combinations: entries };
    saved = await context.tx.get(IMPORT_DRAFT_STORE).save(SOURCE_SYSTEM, { [options.field]: mapping });
  }
  const { decisions } = await readDraft(context);
  const outcome = await tryPlan(source, context, saved, decisions);
  const status = withSavedState(saved, mappingsOf(outcome), outcome)[options.kind];
  return { written: writes.size, skippedDecided: skipped(options.decided), skippedUnknown: skipped(options.unknown), state: status.state, problems: [...status.problems], plan: planStateOf(source, saved, outcome), version: saved.version };
}

const proposeOutput = <Identity extends z.ZodType>(identity: Identity) =>
  z.object({
    /** How many rows were stored as proposals. */
    written: z.int(),
    /** Combinations that hold a decision (a confirmed value): not touched. */
    skippedDecided: z.object({ count: z.int(), rows: z.array(identity) }),
    /** Rows that name no combination of the draft. */
    skippedUnknown: z.object({ count: z.int(), rows: z.array(identity) }),
    state: mappingStatusSchema.shape.state,
    problems: z.array(problemSchema),
    plan: planStateSchema,
    /** The `draft.version` after the call (unchanged when nothing was written). */
    version: z.int(),
  });

const refusal = (refused: readonly string[]): ImportDraftError => new ImportDraftError('import_proposal_invalid', `No row was stored. ${refused.join('; ')}`);

export function registerImportDraftAgentCommands(registry: CommandRegistry, importer: ImportDraftService | undefined): void {
  // -- context --------------------------------------------------------------------------------------------------------------------------
  registry.register(
    defineCommand({
      name: 'import_draft.account_mapping_context',
      description:
        'What helps to propose the account mapping (ADR-0038): per combination (the same fields as import_draft.account_mapping: accountId, taxType, taxSetId, ratePercent) up to five most frequent supplier names and up to five most frequent position texts of the expense vouchers of open years, ' +
        'each with the number of positions it occurs in. No amounts, no numbers, no dates. These are names and texts of third parties: the call is recorded in the file access log (kind import_context, without the content), and the model you run on sees them. Needs the export and the years. Read-only.',
      input: z.object({}),
      output: z.object({ rows: z.array(z.object({ ...accountIdentity, ...contextFields })) }),
      scope: 'import:read',
      risk: 'read',
      handler: async (_input, context) => {
        const { built } = await needPlan(service(importer), context);
        const found = built.mappingContext.account();
        await recordContextRead(context);
        return {
          rows: built.accountCombinations.map((combination: AccountCombination) => {
            const own = found.get(keyOfCombination(combination)) ?? noContext;
            return { ...(combination.direction === 'income' && { direction: 'income' as const }), accountId: combination.accountId, taxType: combination.taxType, taxSetId: combination.taxSetId, ratePercent: percent(combination.rateBp), names: [...own.names], positionTexts: [...own.positionTexts] };
          }),
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import_draft.account_mapping_positions',
      description:
        'The single voucher positions behind one combination of the account mapping (the identity as in import_draft.account_mapping: accountId, taxType, taxSetId, ratePercent), newest first, at most 500 (`truncated`; `total` counts all): ' +
        'voucher date, supplier name, voucher number, position text, net, tax and gross amount in minor units with the currency, whether the payments the export knows cover the voucher (paid, partly, none), whether the export has an original file, the template of recurring vouchers it was made from (the file of such a voucher hangs on the template: `template.hasFile`), and a stable `sourceId`. ' +
        'An unknown combination gives an empty list. These are names, texts and amounts of third parties: the call is recorded in the file access log (kind import_context, without the content). Needs the export and the years. Read-only.',
      input: z.object(accountIdentity),
      output: z.object({
        total: z.int(),
        truncated: z.boolean(),
        positions: z.array(
          z.object({
            sourceId: z.string(),
            voucherId: z.string(),
            date: z.string(),
            supplierName: z.string().nullable(),
            documentNumber: z.string().nullable(),
            text: z.string(),
            net: z.int(),
            tax: z.int(),
            gross: z.int(),
            currency: z.string(),
            payment: z.enum(['paid', 'partly', 'none']),
            hasFile: z.boolean(),
            template: z.object({ voucherId: z.string(), name: z.string(), intervalMonths: z.int().nullable(), hasFile: z.boolean() }).nullable(),
          }),
        ),
      }),
      scope: 'import:read',
      risk: 'read',
      handler: async (input, context) => {
        const { built } = await needPlan(service(importer), context);
        const bp = rateBpOf(input.ratePercent);
        const found = bp === null ? { total: 0, positions: [] } : built.mappingContext.accountPositions(combinationKey(input.accountId.trim(), input.taxType, input.taxSetId, bp, input.direction ?? 'expense'));
        await recordContextRead(context);
        return { total: found.total, truncated: found.total > found.positions.length, positions: found.positions.map((position) => ({ ...position })) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import_draft.invoice_mapping_context',
      description:
        'What helps to propose the invoice mapping (ADR-0038): per combination (the same fields as import_draft.invoice_mapping: taxType, taxSetId, smallSettlement, ratePercent) up to five most frequent customer names and up to five most frequent position texts of the issued invoices and estimates of open years, ' +
        'each with the number of positions it occurs in. No amounts, no numbers, no dates. These are names and texts of third parties: the call is recorded in the file access log (kind import_context, without the content), and the model you run on sees them. Needs the export and the years. Read-only.',
      input: z.object({}),
      output: z.object({ rows: z.array(z.object({ ...invoiceIdentity, ...contextFields })) }),
      scope: 'import:read',
      risk: 'read',
      handler: async (_input, context) => {
        const { built } = await needPlan(service(importer), context);
        const found = built.mappingContext.invoice();
        await recordContextRead(context);
        return {
          rows: built.invoiceCombinations.map((combination: InvoiceCombination) => {
            const own = found.get(invoiceCombinationKey(combination.taxType, combination.taxSetId, combination.smallSettlement, combination.rateBp)) ?? noContext;
            return { taxType: combination.taxType, taxSetId: combination.taxSetId, smallSettlement: combination.smallSettlement, ratePercent: percent(combination.rateBp), names: [...own.names], positionTexts: [...own.positionTexts] };
          }),
        };
      },
    }),
  );

  // -- proposals ------------------------------------------------------------------------------------------------------------------------
  const accountRow = z.object({
    ...accountIdentity,
    target: z.enum(['receipt', 'not_an_expense', 'tax_office_vat', 'private', 'income_tax', 'expense_refund']).optional().describe('Default "receipt". "private": private withdrawals and deposits; "income_tax": income tax or its refund. "expense_refund" (only for a row with direction "income"): the revenue voucher is the refund of an expense (goods sent back, a credit note of a supplier on an expense account); it comes in as a credit note with an EXPENSE category and an INPUT tax code (`refundCategories` and `refundTaxCodes` of the row in import_draft.account_mapping). For every target but "receipt" and "expense_refund" leave category and taxCodeKey out (null).'),
    category: z.string().nullable().optional().describe('A category key of `categories` of the row in import_draft.account_mapping (required for target "receipt").'),
    taxCodeKey: z.string().nullable().optional().describe('A tax code key of `taxCodes` of the row (required for target "receipt").'),
    reason: reasonField,
  });
  registry.register(
    defineCommand({
      name: 'import_draft.propose_account_mapping',
      description:
        'Propose targets for combinations of the account mapping (ADR-0038). Each row is stored as origin "agent", confirmed false, with your reason: a proposal that only a person confirms (the import run is refused while one is open). ' +
        'Written only into combinations that are open or hold a proposal; a combination that holds a decision is skipped and listed in `skippedDecided`, a row that names no combination in `skippedUnknown`. Category and tax code are checked as the mapping check does (receipt rows need both): ' +
        'one invalid row refuses the call (import_proposal_invalid, with row numbers and codes) and nothing is stored. Other rows of the stored mapping are kept. `expectedVersion` is required. Read the form first (import_draft.account_mapping, import_draft.account_mapping_context). The audit log keeps counts only.',
      input: z.object({ rows: z.array(accountRow).min(1).max(MAX_ROWS), expectedVersion: expectedVersionField }),
      output: proposeOutput(z.object(accountIdentity)),
      scope: 'import:write',
      risk: 'draft',
      inverse: 'import_draft.set_account_mapping',
      auditInput: (input) => ({ rows: input.rows.length, expectedVersion: input.expectedVersion }),
      auditOutput: (output) => ({ written: output.written, skippedDecided: output.skippedDecided.count, skippedUnknown: output.skippedUnknown.count, version: output.version }),
      handler: async (input, context) => {
        const source = service(importer);
        await checkVersion(context, input.expectedVersion);
        const { draft, built } = await needPlan(source, context);
        const options = { until: built.plan.cutover, closedThroughYear: built.plan.closedThroughYear };
        const file = baseFile(draft.accountMapping, options.until, options.closedThroughYear);
        const inspection = inspectAccountMapping(draft.accountMapping, built.accountCombinations, built.country, options);
        const known = new Map(built.accountCombinations.map((combination) => [keyOfCombination(combination), combination]));
        const identityOf = (row: (typeof input.rows)[number]) => ({ accountId: row.accountId, taxType: row.taxType, taxSetId: row.taxSetId, ratePercent: row.ratePercent, ...(row.direction === 'income' && { direction: 'income' as const }) });
        const decided: ReturnType<typeof identityOf>[] = [];
        const unknown: ReturnType<typeof identityOf>[] = [];
        const refused: string[] = [];
        const writes = new Map<string, Record<string, unknown>>();
        input.rows.forEach((row, index) => {
          const bp = rateBpOf(row.ratePercent);
          const key = bp === null ? null : combinationKey(row.accountId.trim(), row.taxType, row.taxSetId, bp, row.direction === 'income' ? 'income' : 'expense');
          const combination = key === null ? undefined : known.get(key);
          if (key === null || combination === undefined) return void unknown.push(identityOf(row));
          if (writes.has(key)) return void refused.push(`row ${index + 1}: duplicate_row`);
          const saved = inspection.rows.get(key);
          if (saved !== undefined && !saved.undecided && !saved.proposal) return void decided.push(identityOf(row));
          const target = row.target ?? 'receipt';
          if (combination.direction === 'income' && target !== 'receipt' && target !== 'not_an_expense' && target !== 'expense_refund') return void refused.push(`row ${index + 1}: account_mapping_target_invalid`);
          const category = hasValue(row.category) ? (row.category as string).trim() : null;
          const taxCodeKey = hasValue(row.taxCodeKey) ? (row.taxCodeKey as string).trim() : null;
          if (combination.direction !== 'income' && target === 'expense_refund') return void refused.push(`row ${index + 1}: account_mapping_target_invalid`);
          const codes: string[] = [];
          if (target === 'receipt' || target === 'expense_refund') {
            if (category === null || taxCodeKey === null) codes.push('proposal_incomplete');
            else codes.push(...accountMappingRowProblems(combination, category, taxCodeKey, built.country, target));
          } else if (category !== null || taxCodeKey !== null) codes.push('account_mapping_target_conflict');
          if (codes.length > 0) return void refused.push(`row ${index + 1}: ${codes.join(', ')}`);
          writes.set(key, { ...accountMappingTemplateRow(combination), target, category, taxCodeKey, origin: 'agent', reason: row.reason.slice(0, MAX_REASON_LENGTH), confirmed: false });
        });
        if (refused.length > 0) throw refusal(refused);
        return merge({ source, context, draft, field: 'accountMapping', kind: 'account', file, until: options.until, closedThrough: options.closedThroughYear, writes, keyOfEntry: accountEntryKey, decided, unknown });
      },
    }),
  );

  const invoiceRow = z.object({
    ...invoiceIdentity,
    category: z.string().describe('An income category key of `categories` of the row in import_draft.invoice_mapping.'),
    taxCodeKey: z.string().describe('An output tax code key of `taxCodes` of the row.'),
    reason: reasonField,
  });
  registry.register(
    defineCommand({
      name: 'import_draft.propose_invoice_mapping',
      description:
        'Propose category and tax code for combinations of the invoice mapping (ADR-0038). Each row is stored as origin "agent", confirmed false, with your reason: a proposal that only a person confirms (the import run is refused while one is open). ' +
        'Written only into combinations that are open or hold a proposal; a combination that holds a decision is skipped and listed in `skippedDecided`, a row that names no combination in `skippedUnknown`. Category and tax code are checked as the mapping check does: ' +
        'one invalid row refuses the call (import_proposal_invalid, with row numbers and codes) and nothing is stored. Other rows of the stored mapping are kept. `expectedVersion` is required. Read the form first (import_draft.invoice_mapping, import_draft.invoice_mapping_context). The audit log keeps counts only.',
      input: z.object({ rows: z.array(invoiceRow).min(1).max(MAX_ROWS), expectedVersion: expectedVersionField }),
      output: proposeOutput(z.object(invoiceIdentity)),
      scope: 'import:write',
      risk: 'draft',
      inverse: 'import_draft.set_invoice_mapping',
      auditInput: (input) => ({ rows: input.rows.length, expectedVersion: input.expectedVersion }),
      auditOutput: (output) => ({ written: output.written, skippedDecided: output.skippedDecided.count, skippedUnknown: output.skippedUnknown.count, version: output.version }),
      handler: async (input, context) => {
        const source = service(importer);
        await checkVersion(context, input.expectedVersion);
        const { draft, built }: { draft: ImportDraft; built: DraftPlan } = await needPlan(source, context);
        const until = built.plan.cutover;
        const closedThrough = built.plan.closedThroughYear;
        const file = baseFile(draft.invoiceMapping, until, closedThrough);
        const known = new Map(built.invoiceCombinations.map((combination) => [invoiceCombinationKey(combination.taxType, combination.taxSetId, combination.smallSettlement, combination.rateBp), combination]));
        // a row holds a decision when it is confirmed and has both values (the reading of import_draft.invoice_mapping)
        const holdsDecision = new Set<string>();
        for (const entry of file.entries) {
          const key = invoiceEntryKey(entry);
          const provenance = readProvenance(entry, file.version) ?? { origin: 'person' as const, reason: null, confirmed: true };
          if (key !== null && provenance.confirmed && hasValue(entry['category']) && hasValue(entry['taxCodeKey'])) holdsDecision.add(key);
        }
        const identityOf = (row: (typeof input.rows)[number]) => ({ taxType: row.taxType, taxSetId: row.taxSetId, smallSettlement: row.smallSettlement, ratePercent: row.ratePercent });
        const decided: ReturnType<typeof identityOf>[] = [];
        const unknown: ReturnType<typeof identityOf>[] = [];
        const refused: string[] = [];
        const writes = new Map<string, Record<string, unknown>>();
        input.rows.forEach((row, index) => {
          const bp = rateBpOf(row.ratePercent);
          const key = bp === null ? null : invoiceCombinationKey(row.taxType, row.taxSetId, row.smallSettlement, bp);
          const combination = key === null ? undefined : known.get(key);
          if (key === null || combination === undefined) return void unknown.push(identityOf(row));
          if (writes.has(key)) return void refused.push(`row ${index + 1}: duplicate_row`);
          if (holdsDecision.has(key)) return void decided.push(identityOf(row));
          const category = row.category.trim();
          const taxCodeKey = row.taxCodeKey.trim();
          const codes: string[] = category === '' || taxCodeKey === '' ? ['proposal_incomplete'] : [...invoiceMappingRowProblems(combination, category, taxCodeKey, built.country)];
          if (codes.length > 0) return void refused.push(`row ${index + 1}: ${codes.join(', ')}`);
          writes.set(key, {
            taxType: combination.taxType,
            taxSetId: combination.taxSetId,
            smallSettlement: combination.smallSettlement,
            ratePercent: percent(combination.rateBp),
            positions: combination.positions,
            firstDate: combination.firstDate,
            lastDate: combination.lastDate,
            category,
            taxCodeKey,
            origin: 'agent',
            reason: row.reason.slice(0, MAX_REASON_LENGTH),
            confirmed: false,
          });
        });
        if (refused.length > 0) throw refusal(refused);
        return merge({ source, context, draft, field: 'invoiceMapping', kind: 'invoice', file, until, closedThrough, writes, keyOfEntry: invoiceEntryKey, decided, unknown });
      },
    }),
  );
}
