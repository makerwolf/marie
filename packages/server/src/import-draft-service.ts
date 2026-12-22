/**
 * The plan service of the import draft (ADR-0024, sections 1 and 3): from the directory of exports on the server, the export a
 * person chose, and the draft of an organization (years, mappings, decisions) it builds the import plan, as the command line does,
 * and keeps the last plan of an organization in memory. The commands (`import-draft-commands.ts`) and the route of the original
 * files ask it; it knows no database.
 *
 * What it holds in memory are names and amounts of documents (the plan's list of exceptions): one entry per organization, replaced
 * when the draft changes, never written anywhere.
 */
import { lstat, mkdir, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { austria } from '@marie/country-at';
import { DEFAULT_MAX_FILE_BYTES } from '@marie/files';
import {
  AccountMappingError,
  BankMappingError,
  COMPANY_RECORD_FILE,
  InvoiceMappingError,
  PlanOptionsError,
  RESOURCE_FILES,
  RESOURCE_NAMES,
  STANDARD_ACCOUNTS_AT,
  accountCombinations,
  accountMappingContext,
  accountMappingPositions,
  invoiceMappingContext,
  applyAccountMapping,
  applyBankMapping,
  applyDecisions,
  applyInvoiceMapping,
  buildAccountMappingTemplate,
  buildBankMappingTemplate,
  buildPlan,
  checkAccountsUsedBy,
  checkFileBytes,
  inspectFiles,
  invoiceCombinations,
  loadExport,
  parseAccountMapping,
  parseBankMapping,
  parseInvoiceMapping,
  summarizeCheckAccounts,
  verifyManifest,
  type AccountCombination,
  type AccountMappingFile,
  type CombinationContext,
  type CombinationPositions,
  type BankMappingFile,
  type ContactChecks,
  type ExportData,
  type ImportDecision,
  type ImportPlan,
  type InvoiceCombination,
  type OpenYearCountry,
  type PlanOptions,
  type ReasonCode,
  type StandardAccountEntry,
} from '@marie/import-sevdesk';
import { DomainError } from '@marie/core';
import type { ImportDraft, StoredImportDecision } from '@marie/ledger';
import { contactChecksOf } from './import-contact-checks.js';
import { openYearCountryOf } from './import-open-year-country.js';

export type ImportDraftErrorCode =
  | 'import_not_configured'
  | 'import_tax_profile_missing'
  | 'import_directory_unavailable'
  | 'import_source_invalid'
  | 'import_source_unknown'
  | 'import_source_changed'
  | 'import_seal_mismatch'
  | 'import_source_missing'
  | 'import_scope_missing'
  | 'import_scope_invalid'
  | 'import_draft_changed'
  | 'import_proposal_invalid'
  | 'import_mapping_unusable'
  | 'import_plan_failed'
  | 'import_cursor_invalid'
  | 'import_decision_input'
  | 'import_decision_refused'
  | 'import_decision_waiting_for_foreign_currency'
  | 'import_group_unknown'
  | 'import_run_unsealed'
  | 'import_run_mapping_not_ready'
  | 'import_run_blocking_resources'
  | 'import_run_undecided'
  | 'import_archive_needs_run'
  | 'import_archive_scope_differs'
  | 'import_foreign_currency_choice_missing'
  | 'import_run_closed_year_differs'
  | 'import_run_busy'
  | 'import_run_needs_person'
  | 'import_fetch_needs_person'
  | 'import_fetch_busy'
  | 'import_fetch_not_running'
  | 'import_fetch_disk'
  | 'import_fetch_unauthorized'
  | 'import_fetch_rate_limited'
  | 'import_fetch_network'
  | 'import_fetch_unexpected_response'
  | 'import_fetch_cancelled'
  | 'import_company_record_unreadable';

/** A refusal of an import draft command. The message holds no value of the export; the code says what is missing or wrong. */
export class ImportDraftError extends DomainError<ImportDraftErrorCode> {
  constructor(code: ImportDraftErrorCode, message: string) {
    super(code, message);
    this.name = 'ImportDraftError';
  }
}

/** The company record is one object; anything bigger than this is not one. */
const COMPANY_RECORD_MAX_BYTES = 1024 * 1024;

/** Maximum number of organization import plans held in memory at once; least recently used entries are evicted first. */
export const IMPORT_DRAFT_CACHE_MAX_ENTRIES = 16;

/** Time to live (milliseconds) for a cached import plan before it is rebuilt and re-verified from disk. */
export const IMPORT_DRAFT_CACHE_TTL_MS = 15 * 60_000;

/** A directory name below the import folder; never a path. */
export const EXPORT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** Each organization's exports live under `<root>/<organizationId>` (ADR-0002). */
export const ORGANIZATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MappingState = 'missing' | 'incomplete' | 'ok' | 'unchecked';

export interface MappingProblem {
  readonly code: string;
  readonly count: number;
}

export interface MappingStatus {
  readonly state: MappingState;
  readonly problems: readonly MappingProblem[];
  /** Check accounts (bank) or combinations in use (accounts, invoices) the mapping has to cover; null while no plan can be built. */
  readonly rows: number | null;
}

export type SealState = 'ok' | 'missing' | 'mismatch';

export interface SealCheck {
  readonly state: SealState;
  readonly manifestSha256: string | null;
  /** Counts by kind (`file_changed` ...); `manifest_changed` when the seal is intact but another export than the one chosen. */
  readonly problems: readonly MappingProblem[];
}

export interface SourceListing {
  readonly name: string;
  readonly hasManifest: boolean;
}

/** What the draft needs for a plan: the export and the years. */
export type PlanBlocker = 'source_missing' | 'scope_missing';

/** A plan built from the draft, with what the commands need beside it. */
export interface DraftPlan {
  /** The plan with the mappings that are ok and the decisions applied. */
  readonly plan: ImportPlan;
  /** The same without the decisions: what a new decision is checked against. */
  readonly base: ImportPlan;
  /** The plan after the bank mapping, before the account mapping (what its template is made from). */
  readonly afterBank: ImportPlan;
  readonly country: OpenYearCountry;
  /** The standard table the proposals of the account mapping are made from (ADR-0038). */
  readonly standardTable: readonly StandardAccountEntry[];
  readonly seal: { readonly state: 'ok' | 'missing'; readonly manifestSha256: string | null };
  readonly bankTemplate: BankMappingFile;
  readonly accountCombinations: readonly AccountCombination[];
  readonly accountTemplate: AccountMappingFile;
  readonly invoiceCombinations: readonly InvoiceCombination[];
  /** The names and position texts per combination (ADR-0038, section 7), computed when asked: what an agent may read. Keys as in `combinationKey` and `invoiceCombinationKey`. */
  readonly mappingContext: { readonly account: () => ReadonlyMap<string, CombinationContext>; readonly invoice: () => ReadonlyMap<string, CombinationContext>; readonly accountPositions: (key: string) => CombinationPositions };
  readonly mappings: { readonly bank: MappingStatus; readonly account: MappingStatus; readonly invoice: MappingStatus };
  /** Stored decisions that do not count (the reason changed, the choice is not offered) and that name no document on the list. */
  readonly stale: number;
  readonly unknown: number;
  readonly decisions: number;
}

export interface ImportDraftServiceOptions {
  /** The directory the exports are put in (`MARIE_IMPORT_DIR`). */
  readonly root: string;
  readonly today?: () => string;
  /** For tests: another country for open years / another check of a VAT number. */
  readonly openYearCountry?: OpenYearCountry;
  /** For tests: another standard table of the old system's built-in accounts than the real one. */
  readonly standardAccounts?: readonly StandardAccountEntry[];
  readonly contactChecks?: ContactChecks;
  readonly maxFileBytes?: number;
  /** Maximum cached plans kept in memory (LRU eviction). Defaults to `IMPORT_DRAFT_CACHE_MAX_ENTRIES`. */
  readonly maxCacheEntries?: number;
  /** Time to live for cached plans in milliseconds. Defaults to `IMPORT_DRAFT_CACHE_TTL_MS`. */
  readonly cacheTtlMs?: number;
  /** Clock in milliseconds for cache TTL; defaults to `Date.now`. */
  readonly nowMs?: () => number;
}

const stateOf = (problems: readonly MappingProblem[], raw: unknown, rows: number): MappingStatus => (raw === null || raw === undefined ? { state: 'missing', problems: [], rows } : { state: problems.length === 0 ? 'ok' : 'incomplete', problems, rows });

const SERVED_TYPES: ReadonlySet<string> = new Set(['application/pdf', 'image/jpeg', 'image/png', 'application/xml']);

const emptyExport = (): ExportData => ({
  rows: Object.fromEntries(RESOURCE_NAMES.map((name) => [name, []])) as unknown as ExportData['rows'],
  missing: [],
  unreadable: [],
  voucherFiles: new Map(),
  invoiceFiles: new Map(),
  orderFiles: new Map(),
});

/** Whether a cut-over date and a last closed year pass the checks of the plan; throws `ImportDraftError`. */
export function validateScope(options: { readonly cutover: string; readonly closedThroughYear: number | null; readonly today: string }): void {
  try {
    buildPlan(emptyExport(), new Map(), options);
  } catch (error) {
    if (error instanceof PlanOptionsError) throw new ImportDraftError('import_scope_invalid', error.message);
    throw error;
  }
}

export class ImportDraftService {
  readonly root: string;
  readonly #options: ImportDraftServiceOptions;
  readonly #country: OpenYearCountry;
  readonly #maxCacheEntries: number;
  readonly #cacheTtlMs: number;
  readonly #nowMs: () => number;
  readonly #cache = new Map<string, { readonly key: string; readonly built: Promise<DraftPlan>; readonly expiresAt: number }>();

  constructor(options: ImportDraftServiceOptions) {
    this.root = options.root;
    this.#options = options;
    this.#country = options.openYearCountry ?? openYearCountryOf(austria);
    this.#maxCacheEntries = options.maxCacheEntries ?? IMPORT_DRAFT_CACHE_MAX_ENTRIES;
    this.#cacheTtlMs = options.cacheTtlMs ?? IMPORT_DRAFT_CACHE_TTL_MS;
    this.#nowMs = options.nowMs ?? (() => Date.now());
  }

  today(): string {
    return this.#options.today?.() ?? new Date().toISOString().slice(0, 10);
  }

  /** The real path of the import folder; refuses when it cannot be read. */
  realRoot(): Promise<string> {
    return this.#realRoot();
  }

  async #realRoot(): Promise<string> {
    try {
      const real = await realpath(this.root);
      if (!(await stat(real)).isDirectory()) throw new Error('not a directory');
      return real;
    } catch {
      throw new ImportDraftError('import_directory_unavailable', 'The import folder (MARIE_IMPORT_DIR) cannot be read.');
    }
  }

  async #orgRoot(organizationId: string, options: { readonly create?: boolean } = {}): Promise<string | undefined> {
    if (!ORGANIZATION_ID.test(organizationId)) {
      throw new ImportDraftError('import_source_invalid', 'Invalid organization identifier.');
    }
    const root = await this.#realRoot();
    const candidate = join(root, organizationId);
    if (options.create === true) {
      let existing: Awaited<ReturnType<typeof lstat>> | undefined;
      try {
        existing = await lstat(candidate);
      } catch (error) {
        if ((error as { code?: unknown }).code !== 'ENOENT') {
          throw new ImportDraftError('import_directory_unavailable', 'The organization import folder cannot be read.');
        }
      }
      if (existing === undefined) {
        try {
          await mkdir(candidate, { mode: 0o700 });
        } catch (error) {
          if ((error as { code?: unknown }).code !== 'EEXIST') throw error;
          const concurrent = await lstat(candidate);
          if (concurrent.isSymbolicLink() || !concurrent.isDirectory()) {
            throw new ImportDraftError('import_source_invalid', 'The organization import folder must be a real directory.');
          }
        }
      } else if (existing.isSymbolicLink() || !existing.isDirectory()) {
        throw new ImportDraftError('import_source_invalid', 'The organization import folder must be a real directory.');
      }
    }
    let real: string;
    try {
      real = await realpath(candidate);
    } catch (error) {
      if ((error as { code?: unknown }).code === 'ENOENT' && options.create !== true) return undefined;
      throw new ImportDraftError('import_directory_unavailable', 'The organization import folder cannot be read.');
    }
    if (!real.startsWith(`${root}${sep}`)) throw new ImportDraftError('import_source_invalid', 'The organization import folder lies outside the import folder.');
    if (!(await stat(real)).isDirectory()) throw new ImportDraftError('import_source_invalid', 'The organization import folder is not a directory.');
    return real;
  }

  /** Ensures `<root>/<organizationId>` exists as a real directory inside the import folder. */
  async ensureOrgRoot(organizationId: string): Promise<string> {
    return (await this.#orgRoot(organizationId, { create: true })) as string;
  }

  /** The directories below the organization's folder that look like an export. No hashing. */
  async listSources(organizationId: string): Promise<SourceListing[]> {
    const orgDir = await this.#orgRoot(organizationId);
    if (orgDir === undefined) return [];
    const found: SourceListing[] = [];
    for (const entry of await readdir(orgDir, { withFileTypes: true })) {
      if (!EXPORT_NAME.test(entry.name)) continue;
      let directory: string;
      try {
        directory = await this.exportDirectory(organizationId, entry.name);
      } catch {
        continue; // not a directory, or it leaves the organization's folder
      }
      const names = new Set(await readdir(directory));
      const hasManifest = names.has('manifest.json');
      if (hasManifest || Object.values(RESOURCE_FILES).some((file) => names.has(file))) found.push({ name: entry.name, hasManifest });
    }
    return found.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  /** The real path of an export directory for one organization; refuses a name that is not one, one that does not exist and one that leaves the organization's folder (also through a symbolic link). */
  async exportDirectory(organizationId: string, exportName: string): Promise<string> {
    if (!EXPORT_NAME.test(exportName)) throw new ImportDraftError('import_source_invalid', 'The name of an export is the name of a directory in the import folder: letters, digits, ".", "_" and "-".');
    const orgDir = await this.#orgRoot(organizationId);
    if (orgDir === undefined) throw new ImportDraftError('import_source_unknown', 'There is no such export in the import folder.');
    let real: string;
    try {
      real = await realpath(join(orgDir, exportName));
    } catch {
      throw new ImportDraftError('import_source_unknown', 'There is no such export in the import folder.');
    }
    if (!real.startsWith(`${orgDir}${sep}`)) throw new ImportDraftError('import_source_invalid', 'The export lies outside the organization import folder.');
    if (!(await stat(real)).isDirectory()) throw new ImportDraftError('import_source_unknown', 'There is no such export in the import folder.');
    return real;
  }

  /** The seal of an export against its manifest; reads and hashes every file. */
  async verifySeal(organizationId: string, exportName: string): Promise<SealCheck> {
    const check = await verifyManifest(await this.exportDirectory(organizationId, exportName));
    if (check.status === 'missing') return { state: 'missing', manifestSha256: null, problems: [] };
    if (check.status === 'mismatch') return { state: 'mismatch', manifestSha256: null, problems: Object.entries(check.problems).map(([code, count]) => ({ code, count: count as number })) };
    return { state: 'ok', manifestSha256: check.manifestSha256, problems: [] };
  }

  /**
   * The plan of a draft. Needs the export and the years; checks the seal of the export against the manifest (a mismatch, or another
   * export than the one chosen, is refused); applies the mappings that are ok, then the decisions. Cached per organization for the name
   * of the export, the hash of its manifest, the version of the draft and the day.
   */
  async planFor(organizationId: string, draft: ImportDraft, decisions: readonly StoredImportDecision[]): Promise<DraftPlan> {
    const blocker = this.blockerOf(draft);
    if (blocker === 'source_missing') throw new ImportDraftError('import_source_missing', 'Choose the export first.');
    if (blocker === 'scope_missing') throw new ImportDraftError('import_scope_missing', 'Choose the cut-over date and the last closed year first.');
    const today = this.today();
    const now = this.#nowMs();
    const key = [draft.exportName, draft.manifestSha256 ?? 'none', draft.version, today].join('|');
    const cached = this.#cache.get(organizationId);
    if (cached !== undefined) {
      if (cached.key === key && cached.expiresAt > now) {
        // Refresh recency for LRU eviction.
        this.#cache.delete(organizationId);
        this.#cache.set(organizationId, cached);
        return cached.built;
      }
      this.#cache.delete(organizationId);
    }
    const built = this.#build(organizationId, draft, decisions, today);
    if (this.#maxCacheEntries > 0 && this.#cacheTtlMs > 0) {
      for (const [id, entry] of this.#cache) {
        if (entry.expiresAt <= now) this.#cache.delete(id);
      }
      while (this.#cache.size >= this.#maxCacheEntries) {
        const oldest = this.#cache.keys().next().value;
        if (oldest === undefined) break;
        this.#cache.delete(oldest);
      }
      this.#cache.set(organizationId, { key, built, expiresAt: now + this.#cacheTtlMs });
    }
    try {
      return await built;
    } catch (error) {
      if (this.#cache.get(organizationId)?.built === built) this.#cache.delete(organizationId);
      throw error;
    }
  }

  blockerOf(draft: ImportDraft | undefined): PlanBlocker | null {
    if (draft === undefined || draft.exportName === null) return 'source_missing';
    if (draft.cutoverDate === null || !draft.closedThroughChosen) return 'scope_missing';
    return null;
  }

  forget(organizationId: string): void {
    this.#cache.delete(organizationId);
  }

  async #build(organizationId: string, draft: ImportDraft, stored: readonly StoredImportDecision[], today: string): Promise<DraftPlan> {
    const exportName = draft.exportName as string;
    const cutover = draft.cutoverDate as string;
    const directory = await this.exportDirectory(organizationId, exportName);

    const seal = await verifyManifest(directory);
    if (seal.status === 'mismatch') throw new ImportDraftError('import_seal_mismatch', 'The files of the export are not what the manifest sealed. Fetch the export again.');
    const manifestSha256 = seal.status === 'ok' ? seal.manifestSha256 : null;
    if (manifestSha256 !== draft.manifestSha256) throw new ImportDraftError('import_source_changed', 'The export is not the one that was chosen (its manifest changed). Choose it again.');

    const options: PlanOptions = { cutover, closedThroughYear: draft.closedThroughYear, today, assumeBaseCurrencyWhenMissing: draft.assumeBaseCurrency, ...(draft.foreignCurrencyOpenYears !== null && { foreignCurrencyOpenYears: draft.foreignCurrencyOpenYears }), contactChecks: this.#options.contactChecks ?? contactChecksOf(austria) };
    const country = this.#country;
    const maxBytes = this.#options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    let data: ExportData;
    let base: ImportPlan;
    try {
      data = await loadExport(directory);
      const checks = await inspectFiles(directory, data.voucherFiles, maxBytes);
      for (const [id, check] of await inspectFiles(directory, data.invoiceFiles, maxBytes, 'invoice:')) checks.set(id, check);
      for (const [id, check] of await inspectFiles(directory, data.orderFiles, maxBytes, 'order:')) checks.set(id, check);
      base = buildPlan(data, checks, options);
    } catch (error) {
      if (error instanceof PlanOptionsError) throw new ImportDraftError('import_scope_invalid', error.message);
      throw new ImportDraftError('import_plan_failed', `The export could not be read (${error instanceof Error ? error.name : 'unknown error'}).`);
    }
    const parseOptions = { until: cutover, closedThroughYear: draft.closedThroughYear };

    // The mappings, in the order of the command line; one that is not ok is not applied and says why.
    let plan = base;
    let bank: MappingStatus;
    const bankTemplate = buildBankMappingTemplate(data, cutover);
    if (draft.bankMapping === null || draft.bankMapping === undefined) bank = stateOf([], null, bankTemplate.checkAccounts.length);
    else {
      try {
        plan = applyBankMapping(plan, parseBankMapping(draft.bankMapping, summarizeCheckAccounts(data, cutover), { ...parseOptions, usedByPayments: checkAccountsUsedBy(plan) }));
        bank = stateOf([], draft.bankMapping, bankTemplate.checkAccounts.length);
      } catch (error) {
        if (!(error instanceof BankMappingError)) throw error;
        bank = stateOf(error.problems, draft.bankMapping, bankTemplate.checkAccounts.length);
      }
    }
    const afterBank = plan;

    const accountCombos = accountCombinations(plan, country);
    const accountTemplate = buildAccountMappingTemplate(plan, country);
    let account: MappingStatus;
    if (draft.accountMapping === null || draft.accountMapping === undefined) account = stateOf([], null, accountCombos.length);
    else {
      try {
        plan = applyAccountMapping(plan, parseAccountMapping(draft.accountMapping, accountCombos, country, parseOptions), country);
        account = stateOf([], draft.accountMapping, accountCombos.length);
      } catch (error) {
        if (!(error instanceof AccountMappingError)) throw error;
        account = stateOf(error.problems, draft.accountMapping, accountCombos.length);
      }
    }

    const planForInvoices = plan;
    const invoiceCombos = invoiceCombinations(plan, country);
    let invoice: MappingStatus;
    if (draft.invoiceMapping === null || draft.invoiceMapping === undefined) invoice = stateOf([], null, invoiceCombos.length);
    else {
      try {
        plan = applyInvoiceMapping(plan, parseInvoiceMapping(draft.invoiceMapping, invoiceCombos, country, parseOptions), country);
        invoice = stateOf([], draft.invoiceMapping, invoiceCombos.length);
      } catch (error) {
        if (!(error instanceof InvoiceMappingError)) throw error;
        invoice = stateOf(error.problems, draft.invoiceMapping, invoiceCombos.length);
      }
    }

    const decisions: ImportDecision[] = stored.map((decision) => ({ sourceKind: decision.sourceKind, sourceId: decision.sourceId, reason: decision.reason as ReasonCode, choice: decision.choice }));
    const applied = applyDecisions(plan, decisions, country);
    return {
      plan: applied.plan,
      base: plan,
      afterBank,
      country,
      standardTable: this.#options.standardAccounts ?? STANDARD_ACCOUNTS_AT,
      seal: { state: seal.status === 'ok' ? 'ok' : 'missing', manifestSha256 },
      bankTemplate,
      accountCombinations: accountCombos,
      accountTemplate,
      invoiceCombinations: invoiceCombos,
      mappingContext: { account: () => accountMappingContext(afterBank, country), invoice: () => invoiceMappingContext(planForInvoices, country), accountPositions: (key) => accountMappingPositions(afterBank, country, key) },
      mappings: { bank, account, invoice },
      stale: applied.stale,
      unknown: applied.unknown,
      decisions: stored.length,
    };
  }

  /**
   * The answer of `/SevClient` as the export holds it (`undocumented_SevClient.json`), for the company proposal. The export is the one the
   * draft chose, read under the rules of the plan: a seal that does not hold is refused (`import_seal_mismatch`), a manifest that is not the
   * chosen one is refused (`import_source_changed`), the file is read from inside the export's real path only and only when it is a plain,
   * small file. `undefined`: the export has no such file (an export fetched before the endpoint was part of it, or the old system refused it).
   */
  async readCompanyRecord(organizationId: string, draft: ImportDraft): Promise<unknown | undefined> {
    if (draft.exportName === null) throw new ImportDraftError('import_source_missing', 'Choose the export first.');
    const directory = await this.exportDirectory(organizationId, draft.exportName);
    const seal = await verifyManifest(directory);
    if (seal.status === 'mismatch') throw new ImportDraftError('import_seal_mismatch', 'The files of the export are not what the manifest sealed. Fetch the export again.');
    if ((seal.status === 'ok' ? seal.manifestSha256 : null) !== draft.manifestSha256) throw new ImportDraftError('import_source_changed', 'The export is not the one that was chosen (its manifest changed). Choose it again.');
    let real: string;
    try {
      real = await realpath(join(directory, COMPANY_RECORD_FILE));
    } catch {
      return undefined;
    }
    if (!real.startsWith(`${directory}${sep}`)) return undefined;
    try {
      const info = await stat(real);
      if (!info.isFile() || info.size > COMPANY_RECORD_MAX_BYTES) throw new ImportDraftError('import_company_record_unreadable', 'The company record of the export cannot be read.');
      return JSON.parse(await readFile(real, 'utf8')) as unknown;
    } catch {
      throw new ImportDraftError('import_company_record_unreadable', 'The company record of the export cannot be read.');
    }
  }

  /**
   * The original file of a document of the export, for a person who has to decide about it. Only a PDF, a JPEG, a PNG or an XML file is
   * given, found by the document's id in the `files` folder of the export (the way the plan found it), and only from inside the export's
   * real path. `undefined`: there is no usable file.
   */
  async readSourceFile(organizationId: string, exportName: string, kind: 'voucher' | 'invoice', sourceId: string): Promise<{ readonly bytes: Uint8Array; readonly mimeType: string; readonly name: string } | undefined> {
    const directory = await this.exportDirectory(organizationId, exportName);
    const pattern = new RegExp(`^${kind}-${sourceId.replace(/[^A-Za-z0-9_-]/g, '\\$&')}\\.[A-Za-z0-9]+$`);
    let names: string[];
    try {
      names = await readdir(join(directory, 'files'));
    } catch {
      return undefined;
    }
    const name = names.sort().find((entry) => pattern.test(entry));
    if (name === undefined) return undefined;
    let real: string;
    try {
      real = await realpath(join(directory, 'files', name));
    } catch {
      return undefined;
    }
    if (!real.startsWith(`${directory}${sep}`)) return undefined;
    let bytes: Uint8Array;
    try {
      if (!(await stat(real)).isFile()) return undefined;
      bytes = await readFile(real);
    } catch {
      return undefined;
    }
    const check = checkFileBytes(bytes, this.#options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES);
    if (!check.ok || !SERVED_TYPES.has(check.mimeType)) return undefined;
    return { bytes, mimeType: check.mimeType, name };
  }
}
