/**
 * The commands of the import draft (ADR-0024): choose the export, the years and the three mappings, look at the dry-run report, see the
 * documents that fall out and decide about them. They live in the composition root because they need the import module, the country
 * module and the directory of exports together. Every command is reachable from the web app and over MCP like any other.
 *
 * Scopes: `import:read` (everything that reads, a scope of its own because the documents carry names and amounts), `import:write` (what
 * changes the draft). Nothing here imports anything: the draft is a working copy, so its commands are `draft` (a person or an agent may
 * change them; the run is the irreversible step and comes later).
 *
 * The audit log holds ids, reason codes, choices, states and counts; never a name, an amount or the body of a mapping (it holds names
 * and IBANs of real accounts). A command that does not fit to the audit log says so in `auditInput`.
 */
import { COMMIT_HOOKS, defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import {
  accountMappingTemplateRow,
  buildReport,
  companyProposal,
  fetchCompanyRecord,
  FetchExportError,
  categoriesFor,
  inspectAccountMapping,
  invoiceCombinationKey,
  invoiceMappingRowProblems,
  taxCodeFits,
  taxCodesFor,
  taxProfileGapMessage,
  taxProfileGapsOf,
  TAX_PROFILE_MISSING,
  undecidedExceptions,
  applyDecisions,
  combinationKey,
  type AccountCombination,
  type ImportDecision,
  type InvoiceCombination,
  type OpenYearCountry,
  type PlanException,
  type ProblemCount,
} from '@marie/import-sevdesk';
import { IMPORT_DRAFT_STORE, IMPORT_STORE, TAX_PROFILE_STORE, type ImportDraft, type NewImportDecision, type StoredImportDecision } from '@marie/ledger';
import { z } from 'zod';
import type { ImportFetchJob, TokenBox } from './import-fetch-job.js';
import type { ImportRunJob } from './import-run-job.js';
import { ImportDraftError, validateScope, type DraftPlan, type ImportDraftService, type MappingStatus } from './import-draft-service.js';

const SOURCE_SYSTEM = 'sevdesk';

// ---- shapes -------------------------------------------------------------------------------------------------------------------------

const problemSchema = z.object({ code: z.string(), count: z.int() });
const mappingStatusSchema = z.object({
  /** `missing`: nothing saved. `incomplete`: saved, but the check of the module refuses it (or rows are undecided). `ok`: applied to the plan. `unchecked`: there is no plan to check it against yet. */
  state: z.enum(['missing', 'incomplete', 'ok', 'unchecked']),
  problems: z.array(problemSchema),
  /** The check accounts or combinations in use the mapping has to cover; null without a plan. */
  rows: z.int().nullable(),
});
const planStateSchema = z.object({
  state: z.enum(['ready', 'not_configured', 'source_missing', 'scope_missing', 'failed']),
  /** The code of the refusal when `failed` (`import_seal_mismatch` ...). */
  code: z.string().nullable(),
});
const mappingsSchema = z.object({ bank: mappingStatusSchema, account: mappingStatusSchema, invoice: mappingStatusSchema });
const mappingBody = z.record(z.string(), z.unknown());
const isoDate = z.iso.date();
const sourceKind = z.enum(['voucher', 'invoice']);
const choice = z.enum(['leave_out', 'as_receipt_for_review']);
const sourceId = z.string().min(1).max(200);

const exceptionSchema = z.object({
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
  choices: z.array(choice),
  decision: choice.nullable(),
});

const reportSchema = z.object({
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
  problems: z.array(z.object({ reason: z.string(), kind: z.string(), count: z.int() })),
});

type Mappings = DraftPlan['mappings'];

// ---- helpers ------------------------------------------------------------------------------------------------------------------------

const EMPTY_STATUS: MappingStatus = { state: 'unchecked', problems: [], rows: null };

function service(options: ImportDraftService | undefined): ImportDraftService {
  if (options === undefined) throw new ImportDraftError('import_not_configured', 'The import is not set up on this server (MARIE_IMPORT_DIR).');
  return options;
}

async function readDraft(context: HandlerContext): Promise<{ readonly draft: ImportDraft | undefined; readonly decisions: readonly StoredImportDecision[] }> {
  const store = context.tx.get(IMPORT_DRAFT_STORE);
  const draft = await store.find(SOURCE_SYSTEM);
  return { draft, decisions: draft === undefined ? [] : await store.listDecisions(draft.id) };
}

/** A plan for what the draft holds now, or the code of the refusal. Anything but a refusal of the import module is not caught. */
async function tryPlan(importer: ImportDraftService, context: HandlerContext, draft: ImportDraft | undefined, decisions: readonly StoredImportDecision[]): Promise<{ readonly built: DraftPlan } | { readonly code: string }> {
  try {
    if (draft === undefined) throw new ImportDraftError('import_source_missing', 'Choose the export first.');
    return { built: await importer.planFor(context.organizationId, draft, decisions) };
  } catch (error) {
    if (error instanceof ImportDraftError) return { code: error.code };
    throw error;
  }
}

/** The plan the command needs, or the refusal. */
async function needPlan(importer: ImportDraftService, context: HandlerContext): Promise<{ readonly draft: ImportDraft; readonly decisions: readonly StoredImportDecision[]; readonly built: DraftPlan }> {
  const { draft, decisions } = await readDraft(context);
  const blocker = importer.blockerOf(draft);
  if (draft === undefined || blocker === 'source_missing') throw new ImportDraftError('import_source_missing', 'Choose the export first.');
  if (blocker === 'scope_missing') throw new ImportDraftError('import_scope_missing', 'Choose the cut-over date and the last closed year first.');
  return { draft, decisions, built: await importer.planFor(context.organizationId, draft, decisions) };
}

const planStateOf = (importer: ImportDraftService | undefined, draft: ImportDraft | undefined, outcome: { readonly built: DraftPlan } | { readonly code: string } | undefined): z.output<typeof planStateSchema> => {
  if (importer === undefined) return { state: 'not_configured', code: null };
  const blocker = importer.blockerOf(draft);
  if (blocker !== null) return { state: blocker, code: null };
  if (outcome === undefined || 'built' in outcome) return { state: 'ready', code: null };
  return { state: 'failed', code: outcome.code };
};

const plainStatus = (status: MappingStatus) => ({ state: status.state, problems: status.problems.map((problem) => ({ ...problem })), rows: status.rows });
const plainMappings = (mappings: Mappings) => ({ bank: plainStatus(mappings.bank), account: plainStatus(mappings.account), invoice: plainStatus(mappings.invoice) });

const mappingsOf = (outcome: { readonly built: DraftPlan } | { readonly code: string } | undefined): Mappings => (outcome !== undefined && 'built' in outcome ? outcome.built.mappings : { bank: EMPTY_STATUS, account: EMPTY_STATUS, invoice: EMPTY_STATUS });

/** Saved but not checkable: `unchecked`; nothing saved: `missing`. */
function withSavedState(draft: ImportDraft | undefined, mappings: Mappings, outcome: { readonly built: DraftPlan } | { readonly code: string } | undefined): Mappings {
  if (outcome !== undefined && 'built' in outcome) return mappings;
  const of = (saved: unknown): MappingStatus => (saved === null || saved === undefined ? { state: 'missing', problems: [], rows: null } : EMPTY_STATUS);
  return { bank: of(draft?.bankMapping), account: of(draft?.accountMapping), invoice: of(draft?.invoiceMapping) };
}

const percent = (rateBp: number): number => rateBp / 100;
const label = (entry: { readonly key: string; readonly label: string | null }) => ({ key: entry.key, label: entry.label });
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const stringOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function undecidedOf(plan: { readonly exceptions: readonly PlanException[] }): number {
  return undecidedExceptions(plan);
}

// ---- the commands -------------------------------------------------------------------------------------------------------------------

/** What the fetch of the company record needs from outside: for tests only (the host itself is fixed in the fetch module). */
export interface CompanyFetchOptions {
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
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
const companyProposalSchema = z.object({
  proposal: z.object(companyFieldSchemas),
  notTaken: z.array(z.object({ field: z.string(), code: z.string() })),
});

export function registerImportDraftCommands(registry: CommandRegistry, importer: ImportDraftService | undefined, job?: ImportRunJob, fetchJob?: ImportFetchJob, companyFetch: CompanyFetchOptions = {}): void {
  // -- get --------------------------------------------------------------------------------------------------------------------------
  registry.register(
    defineCommand({
      name: 'import_draft.get',
      description:
        'The import draft of the organization (import from sevdesk): the export chosen and its seal, the cut-over date and the last closed year, the state of the three mappings ' +
        '(bank, booking accounts, issued invoices: missing, incomplete with problem codes and counts, ok, or unchecked while there is no plan) and how many documents that fall out are still undecided (null without a plan). ' +
        '`configured` is false when the server has no import folder (MARIE_IMPORT_DIR). The seal is checked against the files only when `checkSeal` is true (it reads every file of the export). Mapping bodies are not part of it. Read-only.',
      input: z.object({ checkSeal: z.boolean().default(false) }),
      output: z.object({
        configured: z.boolean(),
        draft: z.object({ id: z.uuid(), version: z.int(), updatedAt: z.string() }).nullable(),
        source: z.object({
          exportName: z.string().nullable(),
          manifestSha256: z.string().nullable(),
          /** `unchecked`: not looked at in this call and no plan was built; `missing`: the export has no manifest. */
          seal: z.enum(['unchecked', 'ok', 'missing', 'mismatch']),
          sealProblems: z.array(problemSchema),
        }),
        scope: z.object({ cutoverDate: isoDate.nullable(), closedThroughYear: z.int().nullable(), closedThroughChosen: z.boolean(), assumeBaseCurrency: z.boolean() }),
        plan: planStateSchema,
        mappings: mappingsSchema,
        undecided: z.int().nullable(),
        decisions: z.object({ stored: z.int(), stale: z.int().nullable(), unknown: z.int().nullable() }),
      }),
      scope: 'import:read',
      risk: 'read',
      handler: async (input, context) => {
        const { draft, decisions } = await readDraft(context);
        const outcome = importer === undefined || importer.blockerOf(draft) !== null ? undefined : await tryPlan(importer, context, draft, decisions);
        const built = outcome !== undefined && 'built' in outcome ? outcome.built : undefined;
        let seal: 'unchecked' | 'ok' | 'missing' | 'mismatch' = built === undefined ? 'unchecked' : built.seal.state;
        let sealProblems: { code: string; count: number }[] = [];
        if (input.checkSeal && importer !== undefined && draft?.exportName != null) {
          try {
            const checked = await importer.verifySeal(context.organizationId, draft.exportName);
            seal = checked.state;
            sealProblems = [...checked.problems];
            if (checked.state !== 'mismatch' && checked.manifestSha256 !== draft.manifestSha256) {
              seal = 'mismatch';
              sealProblems.push({ code: 'manifest_changed', count: 1 });
            }
          } catch (error) {
            if (!(error instanceof ImportDraftError)) throw error;
            seal = 'mismatch';
            sealProblems = [{ code: error.code, count: 1 }];
          }
        }
        return {
          configured: importer !== undefined,
          draft: draft === undefined ? null : { id: draft.id, version: draft.version, updatedAt: draft.updatedAt },
          source: { exportName: draft?.exportName ?? null, manifestSha256: draft?.manifestSha256 ?? null, seal, sealProblems },
          scope: { cutoverDate: draft?.cutoverDate ?? null, closedThroughYear: draft?.closedThroughYear ?? null, closedThroughChosen: draft?.closedThroughChosen ?? false, assumeBaseCurrency: draft?.assumeBaseCurrency ?? false },
          plan: planStateOf(importer, draft, outcome),
          mappings: plainMappings(withSavedState(draft, mappingsOf(outcome), outcome)),
          undecided: built === undefined ? null : undecidedOf(built.plan),
          decisions: { stored: decisions.length, stale: built?.stale ?? null, unknown: built?.unknown ?? null },
        };
      },
    }),
  );

  // -- sources ----------------------------------------------------------------------------------------------------------------------
  registry.register(
    defineCommand({
      name: 'import_draft.list_sources',
      description: 'The directories in the import folder of the server that look like an export (they have the resource files or a manifest), with whether each has a manifest. Nothing is hashed here. Refused without MARIE_IMPORT_DIR. Read-only.',
      input: z.object({}),
      output: z.object({ sources: z.array(z.object({ name: z.string(), hasManifest: z.boolean() })) }),
      scope: 'import:read',
      risk: 'read',
      handler: async (_input, context) => ({ sources: await service(importer).listSources(context.organizationId) }),
    }),
  );

  registry.register(
    defineCommand({
      name: 'import_draft.set_source',
      description:
        'Choose the export of the import draft by the name of its directory in the import folder (a name, never a path). The seal is checked first: files that do not match the manifest are refused; an export without a manifest is accepted and reported as seal missing. ' +
        'The name and the hash of the manifest are stored. A new export makes the mappings and decisions of the old one count only where they still fit.',
      input: z.object({ exportName: z.string().min(1).max(100) }),
      output: z.object({ exportName: z.string(), seal: z.enum(['ok', 'missing']), manifestSha256: z.string().nullable(), version: z.int() }),
      scope: 'import:write',
      risk: 'draft',
      inverse: 'import_draft.set_source',
      handler: async (input, context) => {
        const checked = await service(importer).verifySeal(context.organizationId, input.exportName);
        if (checked.state === 'mismatch') throw new ImportDraftError('import_seal_mismatch', 'The files of the export are not what the manifest sealed. Fetch the export again.');
        const saved = await context.tx.get(IMPORT_DRAFT_STORE).save(SOURCE_SYSTEM, { exportName: input.exportName, manifestSha256: checked.manifestSha256 });
        return { exportName: input.exportName, seal: checked.state, manifestSha256: checked.manifestSha256, version: saved.version };
      },
    }),
  );

  // -- scope ------------------------------------------------------------------------------------------------------------------------
  registry.register(
    defineCommand({
      name: 'import_draft.set_scope',
      description:
        'Set the cut-over date (records dated on or after it stay in the old system), the last year to import as CLOSED (a year imported as closed can never be opened again; null: none is closed, and that is a choice too), and whether a document without a currency is taken as the base currency. ' +
        'The same checks as the command line: a calendar date, a year from 2000 whose 31 December lies before the cut-over date.',
      input: z.object({ cutoverDate: isoDate, closedThroughYear: z.int().nullable(), assumeBaseCurrency: z.boolean() }),
      output: z.object({ cutoverDate: isoDate, closedThroughYear: z.int().nullable(), assumeBaseCurrency: z.boolean(), version: z.int() }),
      scope: 'import:write',
      risk: 'draft',
      inverse: 'import_draft.set_scope',
      handler: async (input, context) => {
        const source = service(importer);
        validateScope({ cutover: input.cutoverDate, closedThroughYear: input.closedThroughYear, today: source.today() });
        const saved = await context.tx.get(IMPORT_DRAFT_STORE).save(SOURCE_SYSTEM, {
          cutoverDate: input.cutoverDate,
          closedThroughYear: input.closedThroughYear,
          closedThroughChosen: true,
          assumeBaseCurrency: input.assumeBaseCurrency,
        });
        return { cutoverDate: input.cutoverDate, closedThroughYear: input.closedThroughYear, assumeBaseCurrency: input.assumeBaseCurrency, version: saved.version };
      },
    }),
  );

  // -- the mappings: save ------------------------------------------------------------------------------------------------------------
  const setOutput = z.object({ state: mappingStatusSchema.shape.state, problems: z.array(problemSchema), rows: z.int().nullable(), plan: planStateSchema, version: z.int() });
  const rowsOf = (mapping: Record<string, unknown>, field: string): number | null => (Array.isArray(mapping[field]) ? (mapping[field] as unknown[]).length : null);

  const registerSetMapping = (kind: 'bank' | 'account' | 'invoice', field: 'bankMapping' | 'accountMapping' | 'invoiceMapping', rowsField: string, description: string): void => {
    const name = `import_draft.set_${kind}_mapping`;
    registry.register(
      defineCommand({
        name,
        description,
        input: z.object({
          mapping: mappingBody,
          expectedVersion: z
            .int()
            .min(0)
            .optional()
            .describe('The `draft.version` of import_draft.get (0 while there is no draft) the mapping was read at. If the draft changed since, the command is refused with import_draft_changed and nothing is saved. Leave it out to skip the check.'),
        }),
        output: setOutput,
        scope: 'import:write',
        risk: 'draft',
        inverse: name,
        // The body holds names and IBANs of real accounts: the log says that a mapping was set and how long it is.
        auditInput: (input) => ({ mapping: { rows: rowsOf(input.mapping, rowsField) }, ...(input.expectedVersion !== undefined && { expectedVersion: input.expectedVersion }) }),
        handler: async (input, context) => {
          const source = service(importer);
          const store = context.tx.get(IMPORT_DRAFT_STORE);
          if (input.expectedVersion !== undefined && input.expectedVersion !== ((await store.find(SOURCE_SYSTEM))?.version ?? 0)) {
            throw new ImportDraftError('import_draft_changed', 'The import draft was changed by someone else since it was read. Read it again (import_draft.get) and decide anew.');
          }
          const saved = await store.save(SOURCE_SYSTEM, { [field]: input.mapping });
          const { decisions } = await readDraft(context);
          const outcome = await tryPlan(source, context, saved, decisions);
          const status = withSavedState(saved, mappingsOf(outcome), outcome)[kind];
          return { state: status.state, problems: [...status.problems], rows: status.rows, plan: planStateOf(source, saved, outcome), version: saved.version };
        },
      }),
    );
  };
  registerSetMapping(
    'bank',
    'bankMapping',
    'checkAccounts',
    'Save the bank mapping of the import draft: the same JSON as the file of the command line (version 1, until, checkAccounts with id, target "bank_account" / "cash" / "none" / null, bankAccount {name, iban}, seamDate). ' +
      'It is stored even when it is not complete; the answer says its state (ok or incomplete) and the problem codes with counts, checked against the export. Names and IBANs of the mapping are not copied to the audit log.',
  );
  registerSetMapping(
    'account',
    'accountMapping',
    'combinations',
    'Save the account mapping (expense vouchers of open years) of the import draft: the same JSON as the file of the command line (version 1, until, closedThrough, combinations with target, category, taxCodeKey). ' +
      'It is stored even when it is not complete (a person fills it in over time); the answer says its state and the problem codes with counts. Names of booking accounts are not copied to the audit log.',
  );
  registerSetMapping(
    'invoice',
    'invoiceMapping',
    'combinations',
    'Save the invoice mapping (issued invoices of open years) of the import draft: the same JSON as the file of the command line (version 1, until, closedThrough, combinations with category, taxCodeKey). ' +
      'It is stored even when it is not complete; the answer says its state and the problem codes with counts.',
  );

  // -- the mappings: read ------------------------------------------------------------------------------------------------------------
  registry.register(
    defineCommand({
      name: 'import_draft.bank_mapping',
      description:
        'The bank mapping of the import draft as a form: every check account of the export (name, IBAN, type, number and dates of its transactions before the cut-over date), what the template proposes (bank account name and IBAN, seam date) merged with what is saved, ' +
        'and the state of the saved mapping with its problem codes and counts. Needs the export and the years. Send the `mapping` back to `import_draft.set_bank_mapping` after changes. Read-only.',
      input: z.object({}),
      output: z.object({
        state: mappingStatusSchema.shape.state,
        problems: z.array(problemSchema),
        mapping: z.object({
          version: z.literal(1),
          until: isoDate,
          checkAccounts: z.array(
            z.object({
              id: z.string(),
              name: z.string().nullable(),
              iban: z.string().nullable(),
              type: z.string().nullable(),
              transactionsBeforeUntil: z.int(),
              firstTransaction: z.string().nullable(),
              lastTransaction: z.string().nullable(),
              target: z.enum(['bank_account', 'cash', 'none']).nullable(),
              bankAccount: z.object({ name: z.string().nullable(), iban: z.string().nullable() }),
              seamDate: z.string().nullable(),
            }),
          ),
        }),
      }),
      scope: 'import:read',
      risk: 'read',
      handler: async (_input, context) => {
        const { draft, built } = await needPlan(service(importer), context);
        const saved = new Map<string, Record<string, unknown>>();
        const raw = draft.bankMapping;
        if (isObject(raw) && Array.isArray(raw['checkAccounts'])) for (const entry of raw['checkAccounts']) if (isObject(entry) && typeof entry['id'] === 'string') saved.set(entry['id'].trim(), entry);
        return {
          state: built.mappings.bank.state,
          problems: [...built.mappings.bank.problems],
          mapping: {
            version: 1 as const,
            until: built.bankTemplate.until,
            checkAccounts: built.bankTemplate.checkAccounts.map((account) => {
              const entry = saved.get(account.id);
              if (entry === undefined) return { ...account, bankAccount: { ...account.bankAccount } };
              const target = entry['target'];
              const bankAccount = isObject(entry['bankAccount']) ? entry['bankAccount'] : undefined;
              return {
                ...account,
                target: target === 'bank_account' || target === 'cash' || target === 'none' ? target : account.target,
                bankAccount: bankAccount === undefined ? { ...account.bankAccount } : { name: stringOrNull(bankAccount['name']), iban: stringOrNull(bankAccount['iban']) },
                seamDate: entry['seamDate'] === null || typeof entry['seamDate'] === 'string' ? (entry['seamDate'] as string | null) : account.seamDate,
              };
            }),
          },
        };
      },
    }),
  );

  const optionTax = z.object({ key: z.string(), ratePercent: z.number().nullable(), reverseCharge: z.boolean(), label: z.string().nullable() });
  const optionCategory = z.object({ key: z.string(), label: z.string().nullable() });
  const rowState = z.enum(['undecided', 'decided', 'invalid']);

  registry.register(
    defineCommand({
      name: 'import_draft.account_mapping',
      description:
        'The account mapping of the import draft as a form: every combination (booking account, tax type, tax set, rate) that the expense vouchers of open years use, ' +
        'with what is saved for it (target "receipt" or "not_an_expense", category, taxCodeKey), whether the row is decided, and the targets it may take: ' +
        'only the expense categories valid on both dates and the tax codes that pass the check. Also the state of the saved mapping as a whole with its problem codes. Needs the export and the years. Send the rows back to `import_draft.set_account_mapping`. Read-only.',
      input: z.object({}),
      output: z.object({
        state: mappingStatusSchema.shape.state,
        problems: z.array(problemSchema),
        until: isoDate,
        closedThroughYear: z.int().nullable(),
        openYears: z.array(z.object({ year: z.int(), inside: z.boolean() })),
        rows: z.array(
          z.object({
            row: z.object({
              accountId: z.string(),
              accountNumber: z.string().nullable(),
              accountName: z.string().nullable(),
              taxType: z.string(),
              taxSetId: z.string().nullable(),
              ratePercent: z.number(),
              positions: z.int(),
              firstDate: isoDate,
              lastDate: isoDate,
              target: z.enum(['receipt', 'not_an_expense']),
              category: z.string().nullable(),
              taxCodeKey: z.string().nullable(),
            }),
            state: rowState,
            problems: z.array(z.string()),
            categories: z.array(optionCategory),
            taxCodes: z.array(optionTax),
          }),
        ),
      }),
      scope: 'import:read',
      risk: 'read',
      handler: async (_input, context) => {
        const { draft, built } = await needPlan(service(importer), context);
        const options = { until: built.plan.cutover, closedThroughYear: built.plan.closedThroughYear };
        const inspection = inspectAccountMapping(draft.accountMapping, built.accountCombinations, built.country, options);
        return {
          state: built.mappings.account.state,
          problems: [...built.mappings.account.problems],
          until: options.until,
          closedThroughYear: options.closedThroughYear,
          openYears: built.accountTemplate.help.openYears.map((year) => ({ ...year })),
          rows: built.accountCombinations.map((combination: AccountCombination) => {
            const saved = inspection.rows.get(combinationKey(combination.accountId, combination.taxType, combination.taxSetId, combination.rateBp));
            const template = accountMappingTemplateRow(combination);
            return {
              row: saved === undefined ? template : { ...template, target: saved.target, category: saved.category, taxCodeKey: saved.taxCodeKey },
              state: saved === undefined || saved.undecided ? ('undecided' as const) : saved.problems.length > 0 ? ('invalid' as const) : ('decided' as const),
              problems: saved === undefined ? [] : [...saved.problems],
              categories: categoriesFor(built.country, combination).map(label),
              taxCodes: taxCodesFor(built.country, combination).map((code) => ({ key: code.key, ratePercent: code.rateBp === null ? null : percent(code.rateBp), reverseCharge: code.reverseCharge, label: code.label })),
            };
          }),
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import_draft.invoice_mapping',
      description:
        'The invoice mapping of the import draft as a form: every combination (tax type, tax set, small-settlement flag, rate) that the issued invoices of open years use, with what is saved for it (category, taxCodeKey), whether the row is decided, ' +
        'and the targets it may take: only the income categories valid on both dates and the output tax codes that pass the check. Also the state of the saved mapping as a whole with its problem codes. Needs the export and the years. Send the rows back to `import_draft.set_invoice_mapping`. Read-only.',
      input: z.object({}),
      output: z.object({
        state: mappingStatusSchema.shape.state,
        problems: z.array(problemSchema),
        until: isoDate,
        closedThroughYear: z.int().nullable(),
        openYears: z.array(z.object({ year: z.int(), inside: z.boolean() })),
        rows: z.array(
          z.object({
            row: z.object({
              taxType: z.string(),
              taxSetId: z.string().nullable(),
              smallSettlement: z.boolean(),
              ratePercent: z.number(),
              positions: z.int(),
              firstDate: isoDate,
              lastDate: isoDate,
              category: z.string().nullable(),
              taxCodeKey: z.string().nullable(),
            }),
            state: rowState,
            problems: z.array(z.string()),
            categories: z.array(optionCategory),
            taxCodes: z.array(optionTax),
          }),
        ),
      }),
      scope: 'import:read',
      risk: 'read',
      handler: async (_input, context) => {
        const { draft, built } = await needPlan(service(importer), context);
        const saved = new Map<string, { readonly category: string | null; readonly taxCodeKey: string | null }>();
        const raw = draft.invoiceMapping;
        if (isObject(raw) && Array.isArray(raw['combinations'])) {
          for (const entry of raw['combinations']) {
            if (!isObject(entry) || typeof entry['taxType'] !== 'string' || typeof entry['ratePercent'] !== 'number') continue;
            const taxSet = entry['taxSetId'] === undefined ? null : entry['taxSetId'];
            if (taxSet !== null && typeof taxSet !== 'string') continue;
            saved.set(invoiceCombinationKey(entry['taxType'], taxSet, entry['smallSettlement'] === true, Math.round(entry['ratePercent'] * 100)), { category: stringOrNull(entry['category']), taxCodeKey: stringOrNull(entry['taxCodeKey']) });
          }
        }
        const country = built.country;
        return {
          state: built.mappings.invoice.state,
          problems: [...built.mappings.invoice.problems],
          until: built.plan.cutover,
          closedThroughYear: built.plan.closedThroughYear,
          openYears: built.accountTemplate.help.openYears.map((year) => ({ ...year })),
          rows: built.invoiceCombinations.map((combination: InvoiceCombination) => {
            const entry = saved.get(invoiceCombinationKey(combination.taxType, combination.taxSetId, combination.smallSettlement, combination.rateBp));
            const decided = entry !== undefined && entry.category !== null && entry.taxCodeKey !== null && entry.category.trim() !== '' && entry.taxCodeKey.trim() !== '';
            const problems = decided ? invoiceMappingRowProblems(combination, entry.category as string, entry.taxCodeKey as string, country) : [];
            return {
              row: {
                taxType: combination.taxType,
                taxSetId: combination.taxSetId,
                smallSettlement: combination.smallSettlement,
                ratePercent: percent(combination.rateBp),
                positions: combination.positions,
                firstDate: combination.firstDate,
                lastDate: combination.lastDate,
                category: entry?.category ?? null,
                taxCodeKey: entry?.taxCodeKey ?? null,
              },
              state: !decided ? ('undecided' as const) : problems.length > 0 ? ('invalid' as const) : ('decided' as const),
              problems,
              categories: incomeCategoriesFor(country, combination).map(label),
              taxCodes: outputTaxCodesFor(country, combination).map((code) => ({ key: code.key, ratePercent: code.rateBp === null ? null : percent(code.rateBp), reverseCharge: code.reverseCharge, label: code.label })),
            };
          }),
        };
      },
    }),
  );

  // -- preview ----------------------------------------------------------------------------------------------------------------------
  registry.register(
    defineCommand({
      name: 'import_draft.preview',
      description:
        'The dry-run report of the import draft: what a run would import (counts of accounts, receipts, entries, years, bank, open years), the problems by reason code and record kind, the state of the mappings, ' +
        'how many documents that fall out are undecided, and how many stored decisions no longer count (stale: the reason changed or the choice is not offered) or name no document. Counts and codes only. Needs the export and the years. Read-only.',
      input: z.object({}),
      output: z.object({
        report: reportSchema,
        seal: z.enum(['ok', 'missing']),
        mappings: mappingsSchema,
        undecided: z.int(),
        decisions: z.object({ stored: z.int(), stale: z.int(), unknown: z.int() }),
      }),
      scope: 'import:read',
      risk: 'read',
      handler: async (_input, context) => {
        const { built } = await needPlan(service(importer), context);
        // as the command line adds them: no manifest, no bank mapping
        const extra: ProblemCount[] = [];
        if (built.seal.state === 'missing') extra.push({ reason: 'manifest_missing', kind: 'resource', count: 1 });
        if (built.mappings.bank.state !== 'ok') extra.push({ reason: 'bank_mapping_missing', kind: 'resource', count: 1 });
        const periods = await context.tx.get(TAX_PROFILE_STORE).list();
        const report = buildReport(built.plan, 'dry_run', undefined, extra, taxProfileGapsOf(built.plan, periods));
        return {
          report: { ...report, missingResources: [...report.missingResources], blockingResources: [...report.blockingResources], blockingTaxYears: [...report.blockingTaxYears], rowsRead: { ...report.rowsRead }, planned: { ...report.planned }, problems: report.problems.map((problem) => ({ ...problem })) },
          seal: built.seal.state,
          mappings: plainMappings(built.mappings),
          undecided: undecidedOf(built.plan),
          decisions: { stored: built.decisions, stale: built.stale, unknown: built.unknown },
        };
      },
    }),
  );

  // -- the documents that fall out ---------------------------------------------------------------------------------------------------
  registry.register(
    defineCommand({
      name: 'import_draft.list_exceptions',
      description:
        'The documents (vouchers and issued invoices) of the export that are not imported, one entry each, in the order of the plan (year, date, kind, id): the reason code, the year, date, number, contact name, gross amount (minor units, signed), its currency (as the export names it, null if it names none), direction, whether the export has a file, ' +
        'the choices offered and the decision made, if any. Filter by reason, by sourceKind and by decided; page with `after` (the `next` of the page before). ' +
        '`groups` counts per reason the documents in all and the undecided ones, with the choices offered. The entries carry names and amounts of the documents: for the person who decides, never for a log. Needs the export and the years. Read-only.',
      input: z.object({ reason: z.string().max(100).optional(), decided: z.boolean().optional(), sourceKind: sourceKind.optional(), after: z.string().max(300).optional(), limit: z.int().min(1).max(500).default(100) }),
      output: z.object({
        total: z.int(),
        items: z.array(exceptionSchema),
        next: z.string().nullable(),
        groups: z.array(z.object({ reason: z.string(), total: z.int(), undecided: z.int(), choices: z.array(choice) })),
      }),
      scope: 'import:read',
      risk: 'read',
      handler: async (input, context) => {
        const { built } = await needPlan(service(importer), context);
        const all = built.plan.exceptions;
        let start = 0;
        if (input.after !== undefined) {
          const index = all.findIndex((exception) => `${exception.sourceKind}:${exception.sourceId}` === input.after);
          if (index < 0) throw new ImportDraftError('import_cursor_invalid', 'The page cursor does not name a document of the list any more. Start from the first page.');
          start = index + 1;
        }
        const matches = (exception: PlanException): boolean =>
          (input.reason === undefined || exception.reason === input.reason) &&
          (input.sourceKind === undefined || exception.sourceKind === input.sourceKind) &&
          (input.decided === undefined || (exception.decision !== null) === input.decided);
        const filtered = all.filter(matches);
        const page: PlanException[] = [];
        let more = false;
        for (let index = start; index < all.length; index += 1) {
          const exception = all[index] as PlanException;
          if (!matches(exception)) continue;
          if (page.length === input.limit) {
            more = true;
            break;
          }
          page.push(exception);
        }
        const last = page.at(-1);
        const next = more && last !== undefined ? `${last.sourceKind}:${last.sourceId}` : null;
        const groups = new Map<string, { total: number; undecided: number; choices: Set<string> }>();
        for (const exception of all) {
          const group = groups.get(exception.reason) ?? { total: 0, undecided: 0, choices: new Set<string>() };
          group.total += 1;
          if (exception.decision === null) group.undecided += 1;
          for (const offered of exception.choices) group.choices.add(offered);
          groups.set(exception.reason, group);
        }
        return {
          total: filtered.length,
          items: page.map((exception) => ({ ...exception, choices: [...exception.choices] })),
          next,
          groups: [...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([reason, group]) => ({ reason, total: group.total, undecided: group.undecided, choices: [...group.choices].sort() as ('leave_out' | 'as_receipt_for_review')[] })),
        };
      },
    }),
  );

  // -- the run -----------------------------------------------------------------------------------------------------------------------
  const runStateSchema = z.enum(['idle', 'running', 'finished', 'failed', 'unknown_after_restart']);
  const appliedReportSchema = reportSchema.extend({ applied: z.record(z.string(), z.unknown()).optional() });
  const importRunSchema = z.object({
    id: z.uuid(),
    status: z.enum(['running', 'completed', 'failed', 'abandoned']),
    cutoverDate: isoDate,
    closedThroughYear: z.int().nullable(),
    startedAt: z.string(),
    finishedAt: z.string().nullable(),
    /** Counts by record kind and reason code, never values of the source. */
    counts: z.record(z.string(), z.unknown()),
  });
  // a plain copy (no readonly arrays) for the output
  const plain = (value: unknown): any => JSON.parse(JSON.stringify(value)); // eslint-disable-line @typescript-eslint/no-explicit-any

  registry.register(
    defineCommand({
      name: 'import_draft.start_run',
      description:
        'Start the import from the import draft: the plan (export, years, the mappings that are ok, the decisions) is applied in the background, as the person who asked, through the same commands as the command line. ' +
        'IRREVERSIBLE: a year imported as closed never opens again, so a person confirms it; `confirmClosedThroughYear` must be the last closed year of the draft (null: no year is closed) and says that the person looked at it. ' +
        'Refused while the seal of the export does not hold (it is checked again now), while an export without a manifest is not allowed with `allowUnsealed`, while a saved mapping is incomplete, while essential resources are missing, while a document of the list is undecided, and while a run of this organization is working. ' +
        'It answers at once; ask `import_draft.run_status` for the progress. A run that stops keeps what it imported, and starting again continues.',
      input: z.object({ confirmClosedThroughYear: z.int().nullable(), allowUnsealed: z.boolean().optional() }),
      output: z.object({ started: z.literal(true) }),
      scope: 'import:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        const source = service(importer);
        if (job === undefined) throw new ImportDraftError('import_not_configured', 'The import is not set up on this server (MARIE_IMPORT_DIR).');
        const { draft, built } = await needPlan(source, context);
        const exportName = draft.exportName as string;
        // the seal, read from the files now and never from the cache
        const checked = await source.verifySeal(context.organizationId, exportName);
        if (checked.state === 'mismatch') throw new ImportDraftError('import_seal_mismatch', 'The files of the export are not what the manifest sealed. Fetch the export again.');
        if (checked.manifestSha256 !== draft.manifestSha256) throw new ImportDraftError('import_source_changed', 'The export is not the one that was chosen (its manifest changed). Choose it again.');
        if (checked.state === 'missing' && input.allowUnsealed !== true) {
          throw new ImportDraftError('import_run_unsealed', 'The export has no manifest, so nobody can tell whether it is unchanged. Fetch it again with the current export script, or start the run with allowUnsealed.');
        }
        const notReady = (['bank', 'account', 'invoice'] as const).filter((kind) => built.mappings[kind].state === 'incomplete' || built.mappings[kind].state === 'unchecked');
        if (notReady.length > 0) throw new ImportDraftError('import_run_mapping_not_ready', `A saved mapping is not complete or cannot be checked yet (${notReady.join(', ')}). Finish it or save an empty one first.`);
        if (built.plan.blockingResources.length > 0) {
          throw new ImportDraftError('import_run_blocking_resources', `Essential resources of the export are missing (${built.plan.blockingResources.join(', ')}).`);
        }
        const periods = await context.tx.get(TAX_PROFILE_STORE).list();
        const uncovered = taxProfileGapsOf(built.plan, periods);
        if (uncovered.length > 0) throw new ImportDraftError(TAX_PROFILE_MISSING, taxProfileGapMessage(uncovered, periods));
        const undecided = undecidedOf(built.plan);
        if (undecided > 0) throw new ImportDraftError('import_run_undecided', `${undecided} document(s) that fall out of the import are not decided yet.`);
        if (input.confirmClosedThroughYear !== draft.closedThroughYear) {
          throw new ImportDraftError('import_run_closed_year_differs', 'The year that was confirmed is not the last closed year of the draft. Look at the draft again.');
        }
        const userId = context.actor.type === 'user' ? context.actor.id : context.actor.onBehalfOfUserId;
        if (userId === undefined) throw new ImportDraftError('import_run_needs_person', 'The import runs as a person; this caller acts for none.');
        const organizationId = context.organizationId;
        const previous = job.status(organizationId);
        if (!job.reserve(organizationId)) throw new ImportDraftError('import_run_busy', 'A run of this organization is working. Wait for it to finish.');
        // as the dry run adds them: no manifest, no bank mapping
        const extraProblems: ProblemCount[] = [];
        if (built.seal.state === 'missing') extraProblems.push({ reason: 'manifest_missing', kind: 'resource', count: 1 });
        if (built.mappings.bank.state !== 'ok') extraProblems.push({ reason: 'bank_mapping_missing', kind: 'resource', count: 1 });
        // the work starts when the transaction of this command is over, not inside it
        context.tx.get(COMMIT_HOOKS).add(
          () => void job.launch({ organizationId, userId, exportName, manifestSha256: draft.manifestSha256 ?? null, plan: built.plan, country: built.country, extraProblems }),
          () => job.release(organizationId, previous),
        );
        return { started: true as const };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import_draft.run_status',
      description:
        'The state of the import run of this organization: idle, running, finished or failed, when it started and finished, the last progress lines of the runner (counts only), the report of a finished run and, for a failed one, a short code. ' +
        'The state is in the memory of the server process. After a restart it is answered from the newest import run of the source system in the database: `unknown_after_restart` when that run is still marked running (it was interrupted or is not known to be working), otherwise finished or failed, with its counts and without progress lines. Read-only.',
      input: z.object({}),
      output: z.object({
        state: runStateSchema,
        /** `memory`: this process ran it; `database`: answered from the newest import run; `none`: nothing was run. */
        origin: z.enum(['memory', 'database', 'none']),
        startedAt: z.string().nullable(),
        finishedAt: z.string().nullable(),
        progress: z.array(z.string()),
        report: appliedReportSchema.nullable(),
        failure: z.object({ code: z.string(), message: z.string().nullable() }).nullable(),
        /** The newest import run of the source system in the database. */
        run: importRunSchema.nullable(),
      }),
      scope: 'import:read',
      risk: 'read',
      handler: async (_input, context) => {
        service(importer);
        const newest = (await context.tx.get(IMPORT_STORE).listRuns({ sourceSystem: SOURCE_SYSTEM, limit: 1 }))[0];
        const run = newest === undefined ? null : { id: newest.id, status: newest.status, cutoverDate: newest.cutoverDate, closedThroughYear: newest.closedThroughYear, startedAt: newest.startedAt, finishedAt: newest.finishedAt, counts: plain({ ...newest.counts }) };
        const memory = job?.status(context.organizationId);
        if (memory !== undefined) {
          return { state: memory.state, origin: 'memory' as const, startedAt: memory.startedAt, finishedAt: memory.finishedAt, progress: [...memory.progress], report: memory.report === null ? null : plain(memory.report), failure: memory.failure === null ? null : { ...memory.failure }, run };
        }
        if (newest === undefined) return { state: 'idle' as const, origin: 'none' as const, startedAt: null, finishedAt: null, progress: [], report: null, failure: null, run };
        const state = newest.status === 'running' ? ('unknown_after_restart' as const) : newest.status === 'completed' ? ('finished' as const) : ('failed' as const);
        return { state, origin: 'database' as const, startedAt: newest.startedAt, finishedAt: newest.finishedAt, progress: [], report: null, failure: null, run };
      },
    }),
  );

  // -- the fetch of the export (ADR-0024, step 4a) ------------------------------------------------------------------------------------
  const fetchStateSchema = z.enum(['idle', 'running', 'finished', 'failed', 'cancelled']);
  const needFetchJob = (): ImportFetchJob => {
    if (fetchJob === undefined || importer === undefined) throw new ImportDraftError('import_not_configured', 'The import is not set up on this server (MARIE_IMPORT_DIR).');
    return fetchJob;
  };

  registry.register(
    defineCommand({
      name: 'import_draft.fetch_export',
      description:
        'Fetch the export from the old system (sevdesk) with an API token the person types in, into the import folder of the server. The server sends the token only as the Authorization header of GET requests to the old system, ' +
        'holds it in memory for the time of the fetch and stores it nowhere (not in the audit log, not in a file). A PERSON starts it: an agent is refused, because a token must not pass through a model. ' +
        'It answers at once; ask `import_draft.fetch_status` for the progress. The export gets a new directory name (sevdesk-YYYY-MM-DD-HHMM) and is sealed with a manifest; nothing is overwritten. It does not choose the export for the draft: choose it in the source step, where the seal is checked. ' +
        'Refused without the import folder, while a fetch or an import run of this organization works, and when the server cannot write to the import folder.',
      input: z.object({ token: z.string().regex(/^[\x21-\x7e]{8,200}$/, 'The token is 8 to 200 visible characters without spaces.') }),
      output: z.object({ started: z.literal(true) }),
      scope: 'import:write',
      // It changes no books. It writes files into the import folder (like an upload: `draft`) and it sends a secret to one fixed host, but only on the
      // person's own call and never as a pending action: an agent is refused by the handler and by `preview`, so no input is ever held for confirmation.
      risk: 'draft',
      inverse: 'import_draft.cancel_fetch',
      auditInput: () => ({ tokenGiven: true }),
      preview: () => {
        throw new ImportDraftError('import_fetch_needs_person', 'A person types the token in; an agent may not start the fetch.');
      },
      handler: async (input, context) => {
        const fetching = needFetchJob();
        if (context.actor.type !== 'user') throw new ImportDraftError('import_fetch_needs_person', 'A person types the token in; an agent may not start the fetch.');
        const organizationId = context.organizationId;
        if (job?.isRunning(organizationId) === true) throw new ImportDraftError('import_fetch_busy', 'An import run of this organization is working. Wait for it to finish.');
        await fetching.checkWritable(organizationId);
        const previous = fetching.status(organizationId);
        if (!fetching.reserve(organizationId)) throw new ImportDraftError('import_fetch_busy', 'A fetch of this organization is working. Wait for it to finish.');
        const box: TokenBox = { token: input.token };
        // the work starts when the transaction of this command is over, not inside it
        context.tx.get(COMMIT_HOOKS).add(
          () => void fetching.launch(organizationId, box),
          () => {
            box.token = '';
            fetching.release(organizationId, previous);
          },
        );
        return { started: true as const };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import_draft.fetch_status',
      description:
        'The state of the fetch of the export of this organization: idle, running, finished, failed or cancelled; when it started and finished; the progress (the fixed name of the resource being fetched, how many resources and files are done; no names and no amounts of the account); ' +
        'the code of a failure (import_fetch_unauthorized, import_fetch_rate_limited, import_fetch_network, import_fetch_unexpected_response, import_fetch_disk) and, for a finished fetch, the name of the export in the import folder. ' +
        'The state is in the memory of the server process: after a restart it is idle. Read-only.',
      input: z.object({}),
      output: z.object({
        state: fetchStateSchema,
        startedAt: z.string().nullable(),
        finishedAt: z.string().nullable(),
        progress: z.object({ resource: z.string().nullable(), resourcesDone: z.int(), resourcesTotal: z.int(), filesDone: z.int(), filesTotal: z.int().nullable() }).nullable(),
        failureCode: z.string().nullable(),
        exportName: z.string().nullable(),
      }),
      scope: 'import:read',
      risk: 'read',
      handler: (_input, context) => {
        const status = needFetchJob().status(context.organizationId);
        return { ...status, progress: status.progress === null ? null : { ...status.progress } };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import_draft.cancel_fetch',
      description: 'Cancel the fetch of the export that is working: the request in flight is aborted and what was written is removed. Refused when no fetch works. The state becomes cancelled.',
      input: z.object({}),
      output: z.object({ cancelling: z.literal(true) }),
      scope: 'import:write',
      risk: 'draft',
      inverse: 'import_draft.fetch_export',
      handler: (_input, context) => {
        const fetching = needFetchJob();
        const organizationId = context.organizationId;
        if (!fetching.isRunning(organizationId)) throw new ImportDraftError('import_fetch_not_running', 'No fetch of this organization is working.');
        context.tx.get(COMMIT_HOOKS).add(() => void fetching.cancel(organizationId), () => undefined);
        return { cancelling: true as const };
      },
    }),
  );

  // -- the company data of the old system (a proposal for the company profile) -----------------------------------------------------------
  registry.register(
    defineCommand({
      name: 'import_draft.company_proposal',
      description:
        'A proposal for the company profile ("Meine Firma") from the company record of the export chosen in the import draft (the file of the old system\'s `/SevClient`): the fields it can fill (name, address, VAT and tax number, contact, IBAN and BIC, register number, days to pay, plain-text footer) ' +
        'and, per field it did not take, a code (never a value): the country and the small-business flag are never taken, a value that is empty, too long or of another shape is not. The seal of the export is checked as for the plan (a mismatch is refused). ' +
        '`available` is false with a code when no export is chosen (`import_source_missing`), the import is off (`import_not_configured`) or the export has no company record (`company_record_missing`). It changes nothing: saving is `organization_profile.set`, by a person, after looking. Read-only.',
      input: z.object({}),
      output: companyProposalSchema.extend({ available: z.boolean(), code: z.string().nullable(), exportName: z.string().nullable() }),
      scope: 'import:read',
      risk: 'read',
      handler: async (_input, context) => {
        const none = (code: string, exportName: string | null) => ({ available: false, code, exportName, proposal: {}, notTaken: [] });
        if (importer === undefined) return none('import_not_configured', null);
        const { draft } = await readDraft(context);
        if (draft === undefined || draft.exportName === null) return none('import_source_missing', null);
        const record = await importer.readCompanyRecord(context.organizationId, draft);
        if (record === undefined) return none('company_record_missing', draft.exportName);
        return { available: true, code: null, exportName: draft.exportName, ...companyProposal(record) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import_draft.fetch_company_proposal',
      description:
        'The same proposal for the company profile, fetched from the old system (sevdesk) with an API token the person types in: one GET of the company record, with the network rules of the export fetch ' +
        '(fixed host, GET only, no redirect, the token only in the Authorization header). Nothing is written to disk or stored, and it works without the import folder. ' +
        'A PERSON calls it: an agent is refused, because a token must not pass through a model. It answers when the request is over (at most 15 seconds); a failure is a code (import_fetch_unauthorized, import_fetch_rate_limited, import_fetch_network, import_fetch_unexpected_response). ' +
        'It changes nothing in the books or in the profile: saving is `organization_profile.set`, by a person, after looking.',
      input: z.object({ token: z.string().regex(/^[\x21-\x7e]{8,200}$/, 'The token is 8 to 200 visible characters without spaces.') }),
      output: companyProposalSchema,
      scope: 'import:write',
      // It changes no books and writes nothing. It is `draft` (not `read`) only so that the call reaches the audit log, as "a token was given", and because it
      // sends a secret to one fixed host. An agent is refused by the handler and by `preview`, so no input is ever held for confirmation. It is its own inverse: there is nothing to undo.
      risk: 'draft',
      inverse: 'import_draft.fetch_company_proposal',
      auditInput: () => ({ tokenGiven: true }),
      preview: () => {
        throw new ImportDraftError('import_fetch_needs_person', 'A person types the token in; an agent may not fetch the company data.');
      },
      handler: async (input, context) => {
        if (context.actor.type !== 'user') throw new ImportDraftError('import_fetch_needs_person', 'A person types the token in; an agent may not fetch the company data.');
        // One request inside the transaction of this command (there is no pattern here to leave it): the timeout bounds how long the connection is held.
        let record: unknown;
        try {
          record = await fetchCompanyRecord({ token: input.token, fetch: companyFetch.fetch ?? globalThis.fetch, ...(companyFetch.timeoutMs !== undefined && { timeoutMs: companyFetch.timeoutMs }) });
        } catch (error) {
          if (error instanceof FetchExportError) throw new ImportDraftError(error.code, error.message);
          throw new ImportDraftError('import_fetch_network', 'The old system could not be reached.');
        }
        return companyProposal(record);
      },
    }),
  );

  const decisionKey = z.object({ sourceKind, sourceId });
  const decisionOutput = z.object({ sourceKind, sourceId, reason: z.string(), choice });
  registry.register(
    defineCommand({
      name: 'import_draft.decide',
      description:
        'Decide what happens to documents that fall out of the import. Either `decisions` (each: sourceKind, sourceId, the reason it answers, the choice), or, for a whole group, `reason` with `choice` "leave_out": every undecided document of that reason is left out. ' +
        'Every decision is checked against the current plan (the document is on the list with that reason and the choice is offered, and for "as_receipt_for_review" the voucher can be planned as a receipt): one that does not fit refuses all of them. ' +
        '"leave_out": the document is not imported (it stays in the sealed export). "as_receipt_for_review": an expense voucher whose payment is the hold comes in as a receipt in review, not booked. A choice never makes a tax treatment. Replaces an earlier decision for the same document.',
      input: z.object({
        decisions: z.array(z.object({ sourceKind, sourceId, reason: z.string().min(1).max(100), choice })).min(1).max(5000).optional(),
        reason: z.string().min(1).max(100).optional(),
        choice: z.literal('leave_out').optional(),
      }),
      output: z.object({ decided: z.array(decisionOutput), undecided: z.int() }),
      scope: 'import:write',
      risk: 'draft',
      inverse: 'import_draft.undecide',
      handler: async (input, context) => {
        const { draft, built } = await needPlan(service(importer), context);
        const byGroup = input.reason !== undefined || input.choice !== undefined;
        if ((input.decisions === undefined) === !byGroup || (byGroup && (input.reason === undefined || input.choice === undefined))) {
          throw new ImportDraftError('import_decision_input', 'Give either decisions, or reason with choice for a whole group.');
        }
        let proposed: NewImportDecision[];
        if (input.decisions !== undefined) {
          const last = new Map<string, NewImportDecision>();
          for (const decision of input.decisions) last.set(`${decision.sourceKind}:${decision.sourceId}`, decision);
          proposed = [...last.values()];
          // the same check as when the plan applies stored decisions, against the plan without them
          const checked = applyDecisions(built.base, proposed as ImportDecision[], built.country);
          if (checked.stale > 0 || checked.unknown > 0) {
            throw new ImportDraftError('import_decision_refused', `${checked.unknown} decision(s) name no document of the list and ${checked.stale} do not fit its reason or the choices offered. Nothing was stored.`);
          }
        } else {
          const group = built.plan.exceptions.filter((exception) => exception.reason === input.reason);
          if (group.length === 0) throw new ImportDraftError('import_group_unknown', 'No document of the list has that reason.');
          proposed = group.filter((exception) => exception.decision === null).map((exception) => ({ sourceKind: exception.sourceKind, sourceId: exception.sourceId, reason: exception.reason, choice: 'leave_out' as const }));
        }
        if (proposed.length > 0) await context.tx.get(IMPORT_DRAFT_STORE).putDecisions(draft.id, proposed);
        const touched = new Set(proposed.map((decision) => `${decision.sourceKind}:${decision.sourceId}`));
        const undecided = built.plan.exceptions.filter((exception) => exception.decision === null && !touched.has(`${exception.sourceKind}:${exception.sourceId}`)).length;
        return { decided: proposed.map((decision) => ({ sourceKind: decision.sourceKind, sourceId: decision.sourceId, reason: decision.reason, choice: decision.choice })), undecided };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import_draft.undecide',
      description: 'Take back decisions about documents that fall out of the import: the documents are undecided again. A document without a decision is skipped. The answer lists the ones that were taken back.',
      input: z.object({ keys: z.array(decisionKey).min(1).max(5000) }),
      output: z.object({ removed: z.array(decisionKey) }),
      scope: 'import:write',
      risk: 'draft',
      inverse: 'import_draft.decide',
      handler: async (input, context) => {
        service(importer);
        const { draft, decisions } = await readDraft(context);
        if (draft === undefined) return { removed: [] };
        const stored = new Set(decisions.map((decision) => `${decision.sourceKind}:${decision.sourceId}`));
        const seen = new Set<string>();
        const removed = input.keys.filter((key) => {
          const id = `${key.sourceKind}:${key.sourceId}`;
          if (!stored.has(id) || seen.has(id)) return false;
          seen.add(id);
          return true;
        });
        if (removed.length > 0) await context.tx.get(IMPORT_DRAFT_STORE).removeDecisions(draft.id, removed);
        return { removed: removed.map((key) => ({ sourceKind: key.sourceKind, sourceId: key.sourceId })) };
      },
    }),
  );
}

// ---- targets of the invoice mapping ---------------------------------------------------------------------------------------------------

const safe = <T>(read: () => readonly T[]): readonly T[] => {
  try {
    return read();
  } catch {
    return [];
  }
};

/** The income categories valid on both dates of a combination. */
function incomeCategoriesFor(country: OpenYearCountry, combination: InvoiceCombination) {
  const last = new Set(safe(() => country.incomeCategories(combination.lastDate)).map((category) => category.key));
  return safe(() => country.incomeCategories(combination.firstDate)).filter((category) => last.has(category.key));
}

/** The output tax codes that would pass the check: valid for output tax on both dates and fitting the rate and the tax of the source. */
function outputTaxCodesFor(country: OpenYearCountry, combination: InvoiceCombination) {
  const last = new Map(safe(() => country.taxCodes(combination.lastDate)).map((code) => [code.key, code]));
  const source = { rateBp: combination.rateBp, taxZero: combination.taxAllZero };
  return safe(() => country.taxCodes(combination.firstDate)).filter((code) => {
    const other = last.get(code.key);
    return code.direction !== 'input' && other !== undefined && other.direction !== 'input' && taxCodeFits(code, source) && taxCodeFits(other, source);
  });
}
