/**
 * Records that come from another system, as booked (docs/adr/0017-rules-by-date-and-imported-years.md).
 * Country-neutral and independent of the source: the source system is a name the caller gives, the ids are the
 * ones the source used. What the commands guarantee:
 *
 *  - every imported account and entry (and, in the receipts package, receipt) gets an external reference in the
 *    same transaction, unique per organization, so the same source record is imported once; asking again
 *    returns what exists (`created: false`) and changes nothing;
 *  - imported entries are posted with `sourceType` `import`. Their lines keep the original rate, base and tax of
 *    the source under the tax code `imported`, which no country module knows, and the queries that feed a filing
 *    leave entries of that source type out. Original tax information stays visible; nothing is computed from it;
 *  - imported accounts keep their original names, are created hidden from the simple mode and are archived by the
 *    caller (`account.set_active`) when the import is done;
 *  - a run record says when, by whom, from which system and up to which cut-over date, and how many records of
 *    each kind it made.
 *
 * Scopes: `import:write` (everything that writes), `ledger:read` (lists), `ledger:post` (closing a year).
 */
import { defineCommand, storeKey, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { z } from 'zod';
import { unpostedDepreciation } from './assets.js';
import { balancedPerCurrency } from './balance.js';
import { bankAccountOutput, createBankAccountRecord, normalizeIban } from './bank-account.js';
import { BANK_ACCOUNT_STORE, LEDGER_STORE, LedgerError } from './repository.js';

/** The tax code of every line of an imported entry. No country module has it, so no filing can pick the line up. */
export const IMPORTED_TAX_CODE = 'imported';

export type ImportTargetType = 'account' | 'receipt' | 'journal_entry' | 'bank_account' | 'contact' | 'document' | 'item' | 'receipt_series';
export type ImportRunStatus = 'running' | 'completed' | 'failed' | 'abandoned';

export interface ImportRun {
  readonly id: string;
  readonly sourceSystem: string;
  readonly cutoverDate: string;
  readonly status: ImportRunStatus;
  readonly startedAt: string;
  readonly startedBy: { readonly type: string; readonly id: string };
  readonly finishedAt: string | null;
  /** Counts by record kind and reason code. Never values of the source. */
  readonly counts: Readonly<Record<string, unknown>>;
  /** SHA-256 of the manifest of the export the run read; null when the export was not sealed. Set at the start, never changed. */
  readonly manifestSha256: string | null;
  /** The last year the run imports as closed (ADR-0022, section 1); null when none is closed or the run did not say. Set at the start, never changed. */
  readonly closedThroughYear: number | null;
}

export interface ExternalReference {
  readonly id: string;
  readonly sourceSystem: string;
  readonly sourceKind: string;
  readonly sourceId: string;
  readonly sourceNumber: string | null;
  /** A SHA-256 (hex) of the source record as the import read it, for records a person may edit afterwards (contacts); `null` where none was kept. */
  readonly sourceFingerprint: string | null;
  readonly targetType: ImportTargetType;
  readonly targetId: string;
}

export interface NewExternalReference {
  readonly sourceSystem: string;
  readonly sourceKind: string;
  readonly sourceId: string;
  readonly sourceNumber?: string | null | undefined;
  readonly sourceFingerprint?: string | null | undefined;
  readonly targetType: ImportTargetType;
  readonly targetId: string;
  readonly importRunId?: string | null | undefined;
}

/** Transaction-scoped; implicitly scoped to the organization of the unit of work. */
export interface ImportRepository {
  /** Starts a run. Runs of the same system that are still `running` were interrupted: they become `abandoned`. */
  startRun(input: { readonly sourceSystem: string; readonly cutoverDate: string; readonly manifestSha256?: string | undefined; readonly closedThroughYear?: number | null | undefined }): Promise<ImportRun>;
  finishRun(id: string, input: { readonly status: 'completed' | 'failed'; readonly counts: Readonly<Record<string, unknown>> }): Promise<ImportRun>;
  /** Newest first. */
  listRuns(filter: { readonly sourceSystem?: string | undefined; readonly limit: number }): Promise<readonly ImportRun[]>;
  findReference(ref: { readonly sourceSystem: string; readonly sourceKind: string; readonly sourceId: string }): Promise<ExternalReference | undefined>;
  /** The reference of a record of MARIE, if it was made by an import (any source). */
  findReferenceByTarget(target: { readonly targetType: ImportTargetType; readonly targetId: string }): Promise<ExternalReference | undefined>;
  /** Throws `import_conflict` when the source record or the target has a reference already. */
  addReference(input: NewExternalReference): Promise<ExternalReference>;
  /** Oldest first, keyset-paged by `afterId`. */
  listReferences(filter: { readonly sourceSystem: string; readonly sourceKind?: string | undefined; readonly afterId?: string | undefined; readonly limit: number }): Promise<readonly ExternalReference[]>;
}

export const IMPORT_STORE = storeKey<ImportRepository>('import');

const id = z.uuid();
const isoDate = z.iso.date();
const name = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lower case letters, digits and "_"');
const sourceId = z.string().min(1).max(200);

const runOutput = z.object({
  id,
  sourceSystem: z.string(),
  cutoverDate: isoDate,
  status: z.enum(['running', 'completed', 'failed', 'abandoned']),
  startedAt: z.string(),
  startedBy: z.object({ type: z.string(), id: z.string() }),
  finishedAt: z.string().nullable(),
  counts: z.record(z.string(), z.unknown()),
  manifestSha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  closedThroughYear: z.int().nullable(),
});

/** The last year imported as closed: a plausible calendar year (the database checks the same range). */
const closedThroughYear = z.int().min(2000).max(2100);

const referenceOutput = z.object({
  id,
  sourceSystem: z.string(),
  sourceKind: z.string(),
  sourceId: z.string(),
  sourceNumber: z.string().nullable(),
  sourceFingerprint: z.string().nullable(),
  targetType: z.enum(['account', 'receipt', 'journal_entry', 'bank_account', 'contact', 'document', 'item', 'receipt_series']),
  targetId: id,
});

const importedLine = z.object({
  accountId: id,
  /** Signed minor units: positive = debit, negative = credit. */
  amount: z.int().refine((amount) => amount !== 0, 'A line amount cannot be zero.'),
  currency: z.string().regex(/^[A-Z]{3}$/),
  /** The tax information of the source, as it stood: rate, base and tax. The code is always `imported`. */
  tax: z.object({ rateBp: z.int().min(0).max(100_000), baseAmount: z.int(), amount: z.int() }).optional(),
  receiptId: id.optional(),
  /** ADR-0040: a line on an income tax account of the old system carries the purpose `income_tax`. */
  purpose: z.literal('income_tax').optional(),
});

function repository(context: HandlerContext) {
  return context.tx.get(IMPORT_STORE);
}

/**
 * `countries` is what `fiscal_year.close` needs to look at the asset register (ADR-0028): a year is not closed while an asset
 * has depreciation planned for it that is not posted. Without it the command closes as before.
 */
export function registerImportCommands(registry: CommandRegistry, countries?: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'import.start_run',
      description:
        'Record the start of an import from another system: source system, cut-over date (records before it are imported), who and when. ' +
        'Earlier runs of the same system that never finished are marked abandoned. manifestSha256 is the SHA-256 of the manifest that sealed the export; it is kept with the run and never changes. closedThroughYear is the last year the run imports as closed (null: none); it is kept with the run and never changes.',
      input: z.object({ sourceSystem: name, cutoverDate: isoDate, manifestSha256: z.string().regex(/^[0-9a-f]{64}$/, '64 lower-case hex digits').optional(),
        closedThroughYear: closedThroughYear.nullable().optional(),
      }),
      output: runOutput,
      scope: 'import:write',
      risk: 'irreversible',
      handler: (input, context) => repository(context).startRun(input),
    }),
  );

  registry.register(
    defineCommand({
      name: 'import.finish_run',
      description: 'Finish an import run with its status and the counts of what it made, by record kind. Counts only, never values of the source.',
      input: z.object({ id, status: z.enum(['completed', 'failed']), counts: z.record(z.string(), z.unknown()) }),
      output: runOutput,
      scope: 'import:write',
      risk: 'irreversible',
      handler: ({ id: runId, status, counts }, context) => repository(context).finishRun(runId, { status, counts }),
    }),
  );

  registry.register(
    defineCommand({
      name: 'import.list_runs',
      description: 'List import runs, newest first.',
      input: z.object({ sourceSystem: name.optional(), limit: z.int().min(1).max(100).default(20) }),
      output: z.object({ runs: z.array(runOutput) }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => ({ runs: [...(await repository(context).listRuns(input))] }),
    }),
  );

  registry.register(
    defineCommand({
      name: 'import.list_refs',
      description: 'List the external references of a source system (what was imported from it), optionally of one kind. Page with afterId.',
      input: z.object({ sourceSystem: name, sourceKind: name.optional(), afterId: id.optional(), limit: z.int().min(1).max(1000).default(500) }),
      output: z.object({ references: z.array(referenceOutput), nextAfterId: id.nullable() }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const references = await repository(context).listReferences(input);
        return { references: [...references], nextAfterId: references.length === input.limit ? (references.at(-1)?.id ?? null) : null };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import.account',
      description:
        'Import an account of another system under its original name: created imported and hidden from the simple mode, with an external reference. ' +
        'If the source account was imported before, nothing changes and the existing account is returned. Archive it with account.set_active when the import is done.',
      input: z.object({
        runId: id.optional(),
        sourceSystem: name,
        sourceKind: name,
        sourceId,
        /** The number the source knew the account by. */
        sourceNumber: z.string().min(1).max(100).optional(),
        key: z.string().regex(/^[a-z0-9][a-z0-9_.:-]{0,63}$/, 'lower case letters, digits, "_", ".", ":" or "-"'),
        name: z.string().min(1).max(200),
        kind: z.enum(['asset', 'liability', 'equity', 'income', 'expense']),
        /** The parent account (ADR-0040: the account of closed years that is private is created below the system account `private`). */
        parentId: id.optional(),
      }),
      output: z.object({ id, created: z.boolean() }),
      scope: 'import:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        const existing = await repository(context).findReference(input);
        if (existing !== undefined) return { id: existing.targetId, created: false };
        const account = await context.tx.get(LEDGER_STORE).createAccount({
          key: input.key,
          name: input.name,
          kind: input.kind,
          visibleInSimpleMode: false,
          imported: true,
          ...(input.parentId !== undefined && { parentId: input.parentId }),
        });
        await repository(context).addReference({
          sourceSystem: input.sourceSystem,
          sourceKind: input.sourceKind,
          sourceId: input.sourceId,
          sourceNumber: input.sourceNumber ?? null,
          targetType: 'account',
          targetId: account.id,
          importRunId: input.runId ?? null,
        });
        return { id: account.id, created: true };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import.bank_account',
      description:
        'Make sure a payment account of another system has a bank account in MARIE, and remember which one (an external reference, source kind of the caller, target type bank_account). ' +
        'In this order: the bank account the reference names; else the existing bank account with the same IBAN (the reference is added to it); else a new bank account is created (name, IBAN, start date, as bank_account.create does, with its own ledger account for every one after the first). ' +
        'Asking again changes nothing. The seam date is not set here: set it with bank_account.update. The bank account and its ledger account are not imported accounts and are never archived by an import.',
      input: z.object({
        runId: id.optional(),
        sourceSystem: name,
        sourceKind: name,
        sourceId,
        name: z.string().min(1).max(200),
        iban: z.string().max(60).nullable().optional(),
        startDate: isoDate,
      }),
      output: z.object({ bankAccount: bankAccountOutput, created: z.boolean(), foundBy: z.enum(['reference', 'iban']).nullable() }),
      scope: 'import:write',
      risk: 'irreversible',
      // The audit log keeps the references and the date, not the name and the IBAN of a real account.
      auditInput: (input) => ({
        ...(input.runId !== undefined && { runId: input.runId }),
        sourceSystem: input.sourceSystem,
        sourceKind: input.sourceKind,
        sourceId: input.sourceId,
        startDate: input.startDate,
        nameGiven: true,
        ibanGiven: input.iban !== null && input.iban !== undefined && input.iban.trim() !== '',
      }),
      auditOutput: (output) => ({ bankAccountId: output.bankAccount.id, ledgerAccountId: output.bankAccount.ledgerAccountId, created: output.created, foundBy: output.foundBy }),
      handler: async (input, context) => {
        const imports = repository(context);
        const banks = context.tx.get(BANK_ACCOUNT_STORE);
        const existing = await imports.findReference(input);
        if (existing !== undefined) {
          const found = await banks.get(existing.targetId);
          if (found === undefined) throw new LedgerError('unknown_bank_account', 'The bank account of this reference does not exist.');
          return { bankAccount: bankAccountOutput.parse(found), created: false, foundBy: 'reference' as const };
        }
        const iban = input.iban === null || input.iban === undefined || input.iban.trim() === '' ? null : normalizeIban(input.iban);
        const sameIban = iban === null ? undefined : (await banks.list()).find((account) => account.iban === iban);
        let target = sameIban;
        if (target === undefined) target = (await createBankAccountRecord(context, { name: input.name, iban, startDate: input.startDate, seamDate: null })).account;
        await imports.addReference({
          sourceSystem: input.sourceSystem,
          sourceKind: input.sourceKind,
          sourceId: input.sourceId,
          targetType: 'bank_account',
          targetId: target.id,
          importRunId: input.runId ?? null,
        });
        return { bankAccount: bankAccountOutput.parse(target), created: sameIban === undefined, foundBy: sameIban === undefined ? null : ('iban' as const) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import.entry',
      description:
        'Import one booking of another system as a posted entry (source type import) with an external reference. Lines are signed integer minor units and ' +
        'must balance; their tax information (rate, base, tax) is kept as the source had it under the tax code "imported" and feeds no filing. ' +
        'If the source booking was imported before, nothing changes. Posting into a closed year is refused.',
      input: z
        .object({
          runId: id.optional(),
          sourceSystem: name,
          sourceKind: name,
          sourceId,
          entryDate: isoDate,
          description: z.string().min(1).max(500),
          lines: z.array(importedLine).min(2).max(200),
        })
        .refine((value) => balancedPerCurrency(value.lines), { message: 'Lines must sum to zero for every currency.', path: ['lines'] }),
      output: z.object({ id, sequenceNo: z.int().nullable(), created: z.boolean() }),
      scope: 'import:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        const imports = repository(context);
        const existing = await imports.findReference(input);
        if (existing !== undefined) return { id: existing.targetId, sequenceNo: null, created: false };
        const ledger = context.tx.get(LEDGER_STORE);
        const draft = await ledger.createDraft({
          entryDate: input.entryDate,
          description: input.description,
          sourceType: 'import',
          lines: input.lines.map((line) => ({
            accountId: line.accountId,
            amount: line.amount,
            currency: line.currency,
            ...(line.tax !== undefined && { tax: { code: IMPORTED_TAX_CODE, ...line.tax } }),
            ...(line.receiptId !== undefined && { receiptId: line.receiptId }),
            ...(line.purpose !== undefined && { purpose: line.purpose }),
          })),
        });
        const posted = await ledger.postEntry(draft.id);
        await imports.addReference({
          sourceSystem: input.sourceSystem,
          sourceKind: input.sourceKind,
          sourceId: input.sourceId,
          targetType: 'journal_entry',
          targetId: posted.id,
          importRunId: input.runId ?? null,
        });
        return { id: posted.id, sequenceNo: posted.sequenceNo, created: true };
      },
    }),
  );

  const yearOutput = z.object({ year: z.int(), status: z.enum(['open', 'closed']), imported: z.boolean() });

  registry.register(
    defineCommand({
      name: 'fiscal_year.close',
      description:
        'Close a fiscal year for good: nothing can be posted into it any more and it never opens again. `imported` marks a year that came from another ' +
        'system as booked: MARIE shows it and computes no filings for it. Closing a year again with the same mark changes nothing. ' +
        'Refused with depreciation_missing (the message names how many assets) while an active asset has depreciation planned for the year ' +
        'and none posted: run asset.post_depreciation first. A year marked as imported is not checked.',
      input: z.object({ year: z.int().min(1900).max(9999), imported: z.boolean().default(false) }),
      output: yearOutput,
      scope: 'ledger:post',
      risk: 'irreversible',
      handler: async ({ year, imported }, context) => {
        const ledger = context.tx.get(LEDGER_STORE);
        await ledger.lockLedger();
        const already = (await ledger.listFiscalYears()).some((entry) => entry.year === year && entry.status === 'closed');
        if (!imported && !already && countries !== undefined) {
          const open = await unpostedDepreciation(context, countries, year, `${year}-12-31`);
          if (open.assets > 0) {
            throw new LedgerError(
              'depreciation_missing',
              `Fiscal year ${year} has depreciation that is not posted for ${open.assets} asset${open.assets === 1 ? '' : 's'}; post it first (asset.post_depreciation).`,
            );
          }
        }
        return ledger.closeFiscalYear(year, { imported });
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'fiscal_year.list',
      description: 'List the fiscal years that have been closed or marked, with whether each was imported. A year not listed is open.',
      input: z.object({}),
      output: z.object({ years: z.array(yearOutput) }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (_input, context) => ({ years: [...(await context.tx.get(LEDGER_STORE).listFiscalYears())] }),
    }),
  );
}
