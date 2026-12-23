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
import { defineCommand, type CommandRegistry } from '@marie/core';
import {
  accountMappingTemplateRow,
  hasValue,
  proposalGroupable,
  proposeAccountRow,
  proposeExpenseRefund,
  isVehicleCategory,
  proposeInvoiceRow,
  readProvenance,
  isVehicleCostAccount,
  categoriesFor,
  inspectAccountMapping,
  invoiceCombinationKey,
  invoiceMappingRowProblems,
  taxCodesFor,
  keyOfCombination,
  type AccountCombination,
  type InvoiceCombination,
} from '@marie/import-sevdesk';
import { IMPORT_DRAFT_STORE, VEHICLE_STORE } from '@marie/ledger';
import { z } from 'zod';
import type { ImportFetchJob } from './import-fetch-job.js';
import type { ImportRunJob } from './import-run-job.js';
import { ImportDraftError, validateScope, type ImportDraftService } from './import-draft-service.js';
import { registerImportDraftAgentCommands } from './import-draft-agent-commands.js';
import { registerImportDraftExecutionCommands } from './import-draft-execution-commands.js';
import {
  incomeCategoriesFor,
  isObject,
  isoDate,
  categoryOption,
  mappingBody,
  mappingsOf,
  mappingsSchema,
  mappingStatusSchema,
  needPlan,
  outputTaxCodesFor,
  percent,
  plainMappings,
  planStateOf,
  planStateSchema,
  problemSchema,
  readDraft,
  service,
  SOURCE_SYSTEM,
  stringOrNull,
  tryPlan,
  undecidedOf,
  withSavedState,
  type CompanyFetchOptions,
} from './import-draft-schemas.js';
import { invoiceArchiveOf, invoiceArchiveSchema } from './import-draft-archive.js';

export type { CompanyFetchOptions };

/** The reason code of the plan (ADR-0041). */
export const FOREIGN_CHOICE_MISSING = 'currency_foreign_choice_missing';

/** ADR-0041: the question is asked while the plan counts foreign-currency vouchers without an answer, and stays once answered. */
function foreignCurrencyNeeded(draft: { readonly foreignCurrencyOpenYears: string | null } | undefined, built: { readonly plan: { readonly problems: readonly { readonly reason: string }[] } } | undefined): boolean {
  if (draft?.foreignCurrencyOpenYears != null) return true;
  return built?.plan.problems.some((problem) => problem.reason === FOREIGN_CHOICE_MISSING) ?? false;
}

export function registerImportDraftCommands(registry: CommandRegistry, importer: ImportDraftService | undefined, job?: ImportRunJob, fetchJob?: ImportFetchJob, companyFetch: CompanyFetchOptions = {}): void {
  // -- get --------------------------------------------------------------------------------------------------------------------------
  registry.register(
    defineCommand({
      name: 'import_draft.get',
      description:
        'The import draft of the organization (import from sevdesk): the export chosen and its seal, the cut-over date and the last closed year, the state of the three mappings ' +
        '(bank, booking accounts, issued invoices: missing, incomplete with problem codes and counts, ok, or unchecked while there is no plan) and how many documents that fall out are still undecided (null without a plan). ' +
        '`configured` is false when the server has no import folder (MARIE_IMPORT_DIR). The seal is checked against the files only when `checkSeal` is true (it reads every file of the export). Mapping bodies are not part of it. `invoiceArchive`: how many invoices the plan puts into the invoice archive, how many of them are there, and whether `import_draft.archive_invoices` can write it alone; `titlesMissing`: how many imported records lack the title that command would add; `assetDetailsMissing`: how many asset proposals lack the details of the old asset register that command would store. Read-only.',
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
        scope: z.object({ cutoverDate: isoDate.nullable(), closedThroughYear: z.int().nullable(), closedThroughChosen: z.boolean(), assumeBaseCurrency: z.boolean(),
          /** ADR-0041: the answer for foreign-currency vouchers of open years (null: not answered). */
          foreignCurrencyOpenYears: z.enum(['as_booked', 'marie']).nullable(),
          /** True when the plan holds such vouchers without an answer, or an answer is stored: the screen asks the question. */
          foreignCurrencyNeeded: z.boolean(),
        }),
        plan: planStateSchema,
        mappings: mappingsSchema,
        undecided: z.int().nullable(),
        decisions: z.object({ stored: z.int(), stale: z.int().nullable(), unknown: z.int().nullable() }),
        /** The invoice archive (ADR-0067). */
        invoiceArchive: invoiceArchiveSchema,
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
          scope: { cutoverDate: draft?.cutoverDate ?? null, closedThroughYear: draft?.closedThroughYear ?? null, closedThroughChosen: draft?.closedThroughChosen ?? false, assumeBaseCurrency: draft?.assumeBaseCurrency ?? false, foreignCurrencyOpenYears: draft?.foreignCurrencyOpenYears ?? null, foreignCurrencyNeeded: foreignCurrencyNeeded(draft, built) },
          plan: planStateOf(importer, draft, outcome),
          mappings: plainMappings(withSavedState(draft, mappingsOf(outcome), outcome)),
          undecided: built === undefined ? null : undecidedOf(built),
          decisions: { stored: decisions.length, stale: built?.stale ?? null, unknown: built?.unknown ?? null },
          invoiceArchive: await invoiceArchiveOf(context, draft, built?.plan),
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

  registry.register(
    defineCommand({
      name: 'import_draft.set_foreign_currency',
      description:
        'Answer the question about foreign-currency vouchers of open years (ADR-0041): `as_booked` takes the rate and the Euro amounts of the old system, `marie` converts by the rules of MARIE (VAT with the ECB rate of the day of the supply, profit with the Euro amount paid). ' +
        'null takes the answer back. The bank fees stay a receipt of their own in both cases. A run does not start while there are such vouchers and no answer.',
      input: z.object({ foreignCurrencyOpenYears: z.enum(['as_booked', 'marie']).nullable() }),
      output: z.object({ foreignCurrencyOpenYears: z.enum(['as_booked', 'marie']).nullable(), version: z.int() }),
      scope: 'import:write',
      risk: 'draft',
      inverse: 'import_draft.set_foreign_currency',
      handler: async (input, context) => {
        service(importer);
        const saved = await context.tx.get(IMPORT_DRAFT_STORE).save(SOURCE_SYSTEM, { foreignCurrencyOpenYears: input.foreignCurrencyOpenYears });
        return { foreignCurrencyOpenYears: input.foreignCurrencyOpenYears, version: saved.version };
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
    'Save the account mapping (expense vouchers of open years) of the import draft: the same JSON as the file of the command line (version 2, until, closedThrough, combinations with target, category, taxCodeKey, origin, reason, confirmed; version 1 is read as decisions of the person). A row with confirmed false and a value is a proposal: it is stored, but the import run is refused while one is open. ' +
      'It is stored even when it is not complete (a person fills it in over time); the answer says its state and the problem codes with counts. Names of booking accounts are not copied to the audit log.',
  );
  registerSetMapping(
    'invoice',
    'invoiceMapping',
    'combinations',
    'Save the invoice mapping (issued invoices of open years) of the import draft: the same JSON as the file of the command line (version 2, until, closedThrough, combinations with category, taxCodeKey, origin, reason, confirmed; version 1 is read as decisions of the person). A row with confirmed false and a value is a proposal: it is stored, but the import run is refused while one is open. ' +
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
  const optionCategory = z.object({ key: z.string(), label: z.string().nullable(), examples: z.string().nullable(), defaultTaxCodeKey: z.string().nullable() });
  /** `proposal`: the row holds a value that is not confirmed (ADR-0038); only a confirmed value is a decision. */
  const rowState = z.enum(['undecided', 'proposal', 'decided', 'invalid']);
  const provenanceFields = { origin: z.enum(['standard', 'rule', 'agent', 'person']), reason: z.string().nullable(), confirmed: z.boolean() };
  const proposalFields = {
    /** The proposal may be confirmed together with others of its kind (origin rule, or standard from a checked entry). */
    groupable: z.boolean(),
    /** The proposal was computed when the mapping was read and is not stored; it is stored when the person confirms or changes it. */
    computed: z.boolean(),
  };

  registry.register(
    defineCommand({
      name: 'import_draft.account_mapping',
      description:
        'The account mapping of the import draft as a form: every combination (booking account, tax type, tax set, rate, direction) that the vouchers of open years use, ' +
        'with what is saved for it (a row of a revenue voucher has direction "income": it comes in as an income receipt, with an income category, an output tax code and the targets "receipt" or "not_an_expense", or as the refund of an expense with the target "expense_refund" (a credit note of a supplier: an expense category and an input tax code, listed in refundCategories and refundTaxCodes of the row); target "receipt", "not_an_expense", "tax_office_vat" for VAT paid to or refunded by the tax office, "private" for private withdrawals and deposits, "income_tax" for income tax or its refund; category, taxCodeKey; origin, reason and confirmed: where the value came from), whether the row is decided, and the targets it may take: ' +
        'A combination without a saved value is filled with the usual mapping where MARIE has one (origin "standard" from the table of the old system\'s built-in accounts, or "rule"), as a proposal (state "proposal", confirmed false, computed true): it is computed again at every read, and only a person confirms it (send the row back with confirmed true). ' +
        'A combination whose category is one of the vehicle categories is a vehicle combination (ADR-0038, section 8): when exactly one vehicle of the organization (vehicle.list) covers its dates, its category and tax code follow the kind of the vehicle (origin "rule", reason rule_vehicle_<kind>); with no or several vehicles the tax code stays open (vehicle "none" or "several"). ' +
        '`vehicleQuestion` says that vehicle combinations occur: the person is asked for the vehicles (vehicle.create); the proposals follow them at the next read. ' +
        'Only the categories (a row with direction "income": income categories) valid on both dates and the tax codes that pass the check. Also the state of the saved mapping as a whole with its problem codes. Needs the export and the years. Send the rows back to `import_draft.set_account_mapping`. Read-only.',
      input: z.object({}),
      output: z.object({
        state: mappingStatusSchema.shape.state,
        problems: z.array(problemSchema),
        until: isoDate,
        closedThroughYear: z.int().nullable(),
        openYears: z.array(z.object({ year: z.int(), inside: z.boolean() })),
        /** Vehicle combinations occur (the country knows vehicles and a row is of a vehicle category): the screen asks for the vehicles. */
        vehicleQuestion: z.boolean(),
        vehicles: z.array(z.object({ id: z.uuid(), name: z.string(), kind: z.enum(['passenger_car', 'zero_emission', 'light_truck', 'motorcycle']), acquisitionCostGross: z.number().int().positive().nullable(), from: isoDate, until: isoDate.nullable() })),
        rows: z.array(
          z.object({
            row: z.object({
              /** `income`: a revenue voucher that comes in as an income receipt (ADR-0045 slice 4): income categories, output tax codes, the targets `receipt` and `not_an_expense` only. Absent: `expense`. */
              direction: z.literal('income').optional(),
              accountId: z.string(),
              accountNumber: z.string().nullable(),
              accountName: z.string().nullable(),
              taxType: z.string(),
              taxSetId: z.string().nullable(),
              ratePercent: z.number(),
              positions: z.int(),
              firstDate: isoDate,
              lastDate: isoDate,
              target: z.enum(['receipt', 'not_an_expense', 'tax_office_vat', 'private', 'income_tax', 'expense_refund']),
              category: z.string().nullable(),
              taxCodeKey: z.string().nullable(),
              ...provenanceFields,
            }),
            state: rowState,
            problems: z.array(z.string()),
            ...proposalFields,
            categories: z.array(optionCategory),
            taxCodes: z.array(optionTax),
            /** Only a row with direction "income": the EXPENSE categories and INPUT tax codes the target `expense_refund` takes (valid on both dates, the codes that pass the check). */
            refundCategories: z.array(optionCategory).optional(),
            refundTaxCodes: z.array(optionTax).optional(),
            /** The booking account looks like a vehicle account and the source rate is 0 %: the screen says the receipt probably shows 20 % tax. */
            vehicleZeroRate: z.boolean(),
            /** The row is a vehicle combination: null when it is none, else what the vehicles of the organization say for its dates. */
            vehicle: z.enum(['covered', 'none', 'several']).nullable(),
          }),
        ),
      }),
      scope: 'import:read',
      risk: 'read',
      handler: async (_input, context) => {
        const { draft, built } = await needPlan(service(importer), context);
        const options = { until: built.plan.cutover, closedThroughYear: built.plan.closedThroughYear };
        const inspection = inspectAccountMapping(draft.accountMapping, built.accountCombinations, built.country, options);
        const knowledge = built.country.vehicles;
        const vehicles = knowledge === undefined ? [] : await context.tx.get(VEHICLE_STORE).list();
        const vehicleContext = knowledge === undefined ? undefined : { knowledge, vehicles };
        let vehicleQuestion = false;
        const rows = built.accountCombinations.map((combination: AccountCombination) => {
            const saved = inspection.rows.get(keyOfCombination(combination));
            const template = accountMappingTemplateRow(combination);
            const categories = categoriesFor(built.country, combination);
            const taxCodes = taxCodesFor(built.country, combination);
            // a combination without a stored value gets the usual mapping, computed now and never stored (ADR-0038, section 6); a revenue voucher gets none: the standard table has no target for an income account
            const open = saved === undefined || (saved.undecided && !hasValue(saved.category) && !hasValue(saved.taxCodeKey));
            // a row of a revenue voucher: the expense side's lists and, when that side proposes a receipt for the same account, the refund of an expense as the proposal (ADR-0045, expense refund target)
            const expenseView = combination.direction === 'income' ? { ...combination, direction: 'expense' as const } : null;
            const refundCategories = expenseView === null ? undefined : categoriesFor(built.country, expenseView);
            const refundTaxCodes = expenseView === null ? undefined : taxCodesFor(built.country, expenseView);
            const proposal =
              open && expenseView === null
                ? proposeAccountRow(combination, categories, taxCodes, built.standardTable, vehicleContext)
                : open && expenseView !== null
                  ? proposeExpenseRefund(expenseView, refundCategories ?? [], refundTaxCodes ?? [], built.standardTable)
                  : null;
            const kept = saved !== undefined && !open ? saved : undefined;
            const shownCategory = kept !== undefined ? kept.category : (proposal?.category ?? null);
            const isVehicleRow = isVehicleCategory(shownCategory, knowledge);
            if (isVehicleRow) vehicleQuestion = true;
            return {
              row:
                kept !== undefined
                  ? { ...template, target: kept.target, category: kept.category, taxCodeKey: kept.taxCodeKey, ...kept.provenance }
                  : proposal !== null
                    ? { ...template, target: proposal.target, category: proposal.category, taxCodeKey: proposal.taxCodeKey, origin: proposal.origin, reason: proposal.reason, confirmed: false }
                    : template,
              state: kept !== undefined ? (kept.proposal ? ('proposal' as const) : kept.undecided ? ('undecided' as const) : kept.problems.length > 0 ? ('invalid' as const) : ('decided' as const)) : proposal !== null ? ('proposal' as const) : ('undecided' as const),
              problems: kept === undefined ? [] : [...kept.problems],
              groupable: kept !== undefined ? kept.proposal && proposalGroupable(kept.provenance.origin, combination, built.standardTable) : proposal?.groupable === true,
              computed: kept === undefined && proposal !== null,
              categories: categories.map(categoryOption),
              taxCodes: taxCodes.map((code) => ({ key: code.key, ratePercent: code.rateBp === null ? null : percent(code.rateBp), reverseCharge: code.reverseCharge, label: code.label })),
              ...(refundCategories !== undefined && refundTaxCodes !== undefined && {
                refundCategories: refundCategories.map(categoryOption),
                refundTaxCodes: refundTaxCodes.map((code) => ({ key: code.key, ratePercent: code.rateBp === null ? null : percent(code.rateBp), reverseCharge: code.reverseCharge, label: code.label })),
              }),
              vehicleZeroRate: combination.rateBp === 0 && combination.taxAllZero && isVehicleCostAccount({ name: combination.accountName, number: combination.accountNumber }),
              vehicle: isVehicleRow ? (proposal?.vehicle ?? null) : null,
            };
          });
        return {
          state: built.mappings.account.state,
          problems: [...built.mappings.account.problems],
          until: options.until,
          closedThroughYear: options.closedThroughYear,
          openYears: built.accountTemplate.help.openYears.map((year) => ({ ...year })),
          vehicleQuestion,
          vehicles: vehicles.map((vehicle) => ({ id: vehicle.id, name: vehicle.name, kind: vehicle.kind, acquisitionCostGross: vehicle.acquisitionCostGross, from: vehicle.from, until: vehicle.until })),
          rows,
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
              ...provenanceFields,
            }),
            state: rowState,
            problems: z.array(z.string()),
            ...proposalFields,
            categories: z.array(optionCategory),
            taxCodes: z.array(optionTax),
          }),
        ),
      }),
      scope: 'import:read',
      risk: 'read',
      handler: async (_input, context) => {
        const { draft, built } = await needPlan(service(importer), context);
        const saved = new Map<string, { readonly category: string | null; readonly taxCodeKey: string | null; readonly origin: 'standard' | 'rule' | 'agent' | 'person'; readonly reason: string | null; readonly confirmed: boolean }>();
        const raw = draft.invoiceMapping;
        if (isObject(raw) && Array.isArray(raw['combinations'])) {
          const version = typeof raw['version'] === 'number' ? raw['version'] : 1;
          for (const entry of raw['combinations']) {
            if (!isObject(entry) || typeof entry['taxType'] !== 'string' || typeof entry['ratePercent'] !== 'number') continue;
            const taxSet = entry['taxSetId'] === undefined ? null : entry['taxSetId'];
            if (taxSet !== null && typeof taxSet !== 'string') continue;
            const provenance = readProvenance(entry, version) ?? { origin: 'person' as const, reason: null, confirmed: true };
            saved.set(invoiceCombinationKey(entry['taxType'], taxSet, entry['smallSettlement'] === true, Math.round(entry['ratePercent'] * 100)), { category: stringOrNull(entry['category']), taxCodeKey: stringOrNull(entry['taxCodeKey']), ...provenance });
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
            const stored = saved.get(invoiceCombinationKey(combination.taxType, combination.taxSetId, combination.smallSettlement, combination.rateBp));
            const categories = incomeCategoriesFor(country, combination);
            const taxCodes = outputTaxCodesFor(country, combination);
            // a combination without a stored value gets the usual mapping, computed now and never stored (ADR-0038, section 6)
            const open = stored === undefined || (!hasValue(stored.category) && !hasValue(stored.taxCodeKey));
            const proposal = open ? proposeInvoiceRow(combination, categories, taxCodes) : null;
            const entry = open ? undefined : stored;
            const isProposal = entry !== undefined && !entry.confirmed;
            const decided = entry !== undefined && !isProposal && entry.category !== null && entry.taxCodeKey !== null && entry.category.trim() !== '' && entry.taxCodeKey.trim() !== '';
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
                category: entry?.category ?? proposal?.category ?? null,
                taxCodeKey: entry?.taxCodeKey ?? proposal?.taxCodeKey ?? null,
                ...(entry !== undefined ? { origin: entry.origin, reason: entry.reason, confirmed: entry.confirmed } : proposal !== null ? { origin: proposal.origin, reason: proposal.reason, confirmed: false } : { origin: 'person' as const, reason: null, confirmed: true }),
              },
              state: isProposal || (entry === undefined && proposal !== null) ? ('proposal' as const) : !decided ? ('undecided' as const) : problems.length > 0 ? ('invalid' as const) : ('decided' as const),
              problems,
              groupable: entry !== undefined ? isProposal && entry.origin === 'rule' : proposal?.groupable === true,
              computed: entry === undefined && proposal !== null,
              categories: categories.map(categoryOption),
              taxCodes: taxCodes.map((code) => ({ key: code.key, ratePercent: code.rateBp === null ? null : percent(code.rateBp), reverseCharge: code.reverseCharge, label: code.label })),
            };
          }),
        };
      },
    }),
  );

  registerImportDraftAgentCommands(registry, importer);
  registerImportDraftExecutionCommands(registry, importer, job, fetchJob, companyFetch);
}
