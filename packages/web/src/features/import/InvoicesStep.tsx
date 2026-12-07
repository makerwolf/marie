import { useCommandMutation } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { CombinationsForm, type CombinationRow } from './CombinationsForm';
import { taxTypeText, type Draft } from './importModel';
import { useInvoiceMapping, useRefreshImport } from './importQueries';
import { AgentBox } from './AgentBox';
import { PlanGate } from './MappingParts';

/** Issued invoices of open years: one row per combination of tax type, tax set and rate; category and output tax code (ADR-0024, section 6). */
export function InvoicesStep({ draft, canWrite }: { draft: Draft; canWrite: boolean }) {
  const i18n = useI18n();
  const { t, date, number } = i18n;
  const refresh = useRefreshImport();
  const read = useInvoiceMapping(draft.plan.state === 'ready');
  const save = useCommandMutation('import_draft.set_invoice_mapping', { onSuccess: () => refresh(), onError: () => refresh() });
  const mutation = { mutate: (mapping: Record<string, unknown>) => save.mutate({ mapping, expectedVersion: draft.draft?.version ?? 0 }), isPending: save.isPending, isSuccess: save.isSuccess, error: save.error };

  const rows: CombinationRow[] =
    read.data?.rows.map((entry) => {
      const row = entry.row;
      return {
        id: [row.taxType, row.taxSetId ?? '', row.smallSettlement, row.ratePercent].join('|'),
        title: t('import.invoices.rowTitle', { taxType: taxTypeText(i18n, row.taxType), rate: number(row.ratePercent) }),
        facts: [
          { label: t('import.mapping.taxType'), value: taxTypeText(i18n, row.taxType) },
          { label: t('import.mapping.rate'), value: `${number(row.ratePercent)} %` },
          { label: t('import.invoices.smallSettlement'), value: row.smallSettlement ? t('import.invoices.smallSettlement.yes') : t('common.no') },
          { label: t('import.mapping.positions'), value: number(row.positions) },
          { label: t('import.mapping.dates'), value: row.firstDate === row.lastDate ? date(row.firstDate) : `${date(row.firstDate)} – ${date(row.lastDate)}` },
        ],
        payload: { ...row },
        hasTarget: false,
        target: 'receipt',
        category: row.category,
        taxCodeKey: row.taxCodeKey,
        origin: row.origin,
        reason: row.reason,
        confirmed: row.confirmed,
        groupable: entry.groupable,
        computed: entry.computed,
        state: entry.state,
        problems: entry.problems,
        categories: entry.categories,
        taxCodes: entry.taxCodes,
      };
    }) ?? [];

  return (
    <div className="stack">
      <p className="muted">{t('import.invoices.lead')}</p>
      <PlanGate draft={draft}>
        {read.isError && <ErrorNotice error={read.error} />}
        {read.data === undefined && !read.isError && (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        )}
        {read.data !== undefined && read.data.rows.some((entry) => entry.state !== 'decided') && <AgentBox kind="invoice" />}
        {read.data !== undefined && (
          <CombinationsForm
            key={JSON.stringify(read.data.rows.map((entry) => [entry.row.category, entry.row.taxCodeKey, entry.row.origin, entry.row.confirmed, entry.state]))}
            kind="invoice"
            data={{ state: read.data.state, problems: read.data.problems, savedRows: draft.mappings.invoice.rows, until: read.data.until, closedThroughYear: read.data.closedThroughYear, rows }}
            canWrite={canWrite}
            mutation={mutation}
          />
        )}
      </PlanGate>
    </div>
  );
}
