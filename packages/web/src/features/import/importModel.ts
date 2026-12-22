import type { CommandOutput } from '../../api/client';
import type { MessageKey, Translator } from '../../i18n';

/** The nine steps of ADR-0024, section 6, and ADR-0033 (the start date after the years), in the order a person goes through them. */
export const IMPORT_STEPS = ['source', 'scope', 'start', 'bank', 'accounts', 'invoices', 'report', 'exceptions', 'run'] as const;
export type ImportStep = (typeof IMPORT_STEPS)[number];
export const isImportStep = (value: unknown): value is ImportStep => typeof value === 'string' && (IMPORT_STEPS as readonly string[]).includes(value);

export type Draft = CommandOutput<'import_draft.get'>;
export type Preview = CommandOutput<'import_draft.preview'>;
export type RunStatus = CommandOutput<'import_draft.run_status'>;
export type Report = Preview['report'];
export type MappingState = Draft['mappings']['bank']['state'];
export type MappingKey = keyof Draft['mappings'];

export const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
export const rec = (value: unknown): Record<string, unknown> | undefined => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);
export const list = (value: unknown): readonly Record<string, unknown>[] => (Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => rec(item) !== undefined) : []);

/** The sentence for a reason code of the import where there is one; the raw code otherwise. */
export function reasonText(i18n: Translator, code: string): string {
  const key = `import.reason.${code}`;
  return i18n.has(key) ? i18n.t(key) : code;
}

/**
 * The name of a tax type of the old system. Only values the import code itself knows are named: `custom` (the voucher
 * refers to a tax set) and `unspecified` (the voucher has no tax type). Every other value is shown as it is.
 */
export function taxTypeText(i18n: Translator, taxType: string): string {
  if (taxType === 'custom') return i18n.t('import.taxType.custom');
  if (taxType === 'unspecified') return i18n.t('import.taxType.unspecified');
  return taxType;
}

/** The sentence for a code of a refusal (`error.domain.<code>`), or the code. */
export function domainText(i18n: Translator, code: string | null): string {
  if (code === null) return '';
  const key = `error.domain.${code}`;
  return i18n.has(key) ? i18n.t(key) : code;
}

/** Foreign-currency vouchers of open years are in the export and the way to convert them is not chosen (ADR-0041). */
export const foreignChoiceMissing = (draft: Draft): boolean => draft.scope.foreignCurrencyNeeded && draft.scope.foreignCurrencyOpenYears === null;

export type Blocker =
  | { readonly kind: 'plan'; readonly code: string | null; readonly state: Draft['plan']['state'] }
  | { readonly kind: 'mapping'; readonly mapping: MappingKey; readonly state: 'incomplete' | 'unchecked' }
  | { readonly kind: 'undecided'; readonly count: number }
  | { readonly kind: 'foreignCurrency' }
  | { readonly kind: 'blocking' }
  | { readonly kind: 'taxYears'; readonly years: readonly number[] }
  | { readonly kind: 'running' };

/**
 * What still stops `import_draft.start_run`, as far as the screen can tell from the draft, the preview and the job. The server
 * decides in the end (it checks the seal again at that moment); this list only says why the button waits.
 */
export function blockersOf(draft: Draft, preview: Preview | undefined, running: boolean): readonly Blocker[] {
  const found: Blocker[] = [];
  if (draft.plan.state !== 'ready') found.push({ kind: 'plan', code: draft.plan.code, state: draft.plan.state });
  for (const mapping of ['bank', 'account', 'invoice'] as const) {
    const state = draft.mappings[mapping].state;
    if (state === 'incomplete' || state === 'unchecked') found.push({ kind: 'mapping', mapping, state });
  }
  if (draft.undecided !== null && draft.undecided > 0) found.push({ kind: 'undecided', count: draft.undecided });
  // the documents that wait for it are no "undecided" ones (they take no decision), the run is refused all the same
  if (foreignChoiceMissing(draft)) found.push({ kind: 'foreignCurrency' });
  if (preview !== undefined && preview.report.blockingResources.length > 0) found.push({ kind: 'blocking' });
  if (preview !== undefined && preview.report.blockingTaxYears.length > 0) found.push({ kind: 'taxYears', years: preview.report.blockingTaxYears });
  if (running) found.push({ kind: 'running' });
  return found;
}

/** `profileFrom`: the start date of the first tax profile period, null while none exists (unknown counts as none). */
export function stepStateKey(step: ImportStep, draft: Draft, run: RunStatus | undefined, date: (iso: string) => string = (iso) => iso, profileFrom: string | null = null): { key: MessageKey; values?: Record<string, string | number> } {
  switch (step) {
    case 'source':
      return draft.source.exportName === null ? { key: 'import.state.source.none' } : { key: 'import.state.source.chosen', values: { name: draft.source.exportName } };
    case 'scope':
      if (draft.scope.cutoverDate === null || !draft.scope.closedThroughChosen) return { key: 'import.state.scope.none' };
      return draft.scope.closedThroughYear === null
        ? { key: 'import.state.scope.noYear', values: { date: date(draft.scope.cutoverDate) } }
        : { key: 'import.state.scope.year', values: { date: date(draft.scope.cutoverDate), year: draft.scope.closedThroughYear } };
    case 'start':
      return profileFrom === null ? { key: 'import.state.start.none' } : { key: 'import.state.start.set', values: { date: date(profileFrom) } };
    case 'bank':
      return { key: `import.state.mapping.${draft.mappings.bank.state}` };
    case 'accounts':
      return { key: `import.state.mapping.${draft.mappings.account.state}` };
    case 'invoices':
      return { key: `import.state.mapping.${draft.mappings.invoice.state}` };
    case 'exceptions':
      if (draft.undecided === null) return { key: 'import.state.exceptions.unknown' };
      if (foreignChoiceMissing(draft)) return { key: 'import.state.exceptions.currency' };
      return draft.undecided === 0 ? { key: 'import.state.exceptions.done' } : { key: 'import.state.exceptions.open', values: { count: draft.undecided } };
    case 'report':
      return { key: draft.plan.state === 'ready' ? 'import.state.report.ready' : 'import.state.report.waiting' };
    case 'run':
      // An archive run that is over says nothing about the import itself, which was completed before it.
      return { key: `import.state.run.${run?.task === 'invoice_archive' && run.state !== 'running' ? 'finished' : (run?.state ?? 'idle')}` };
  }
}
