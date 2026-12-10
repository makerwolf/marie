import { useCommandMutation } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { CombinationsForm, type CombinationRow } from './CombinationsForm';
import { taxTypeText, type Draft } from './importModel';
import { useAccountMapping, useRefreshImport } from './importQueries';
import { AgentBox } from './AgentBox';
import { PlanGate } from './MappingParts';
import { VehiclesEditor } from '../vehicles/VehiclesEditor';

/** Booking accounts of the expense vouchers of open years: one row per combination of account, tax type and rate (ADR-0024, section 6). */
export function AccountsStep({ draft, canWrite }: { draft: Draft; canWrite: boolean }) {
  const i18n = useI18n();
  const { t, date, number } = i18n;
  const refresh = useRefreshImport();
  const read = useAccountMapping(draft.plan.state === 'ready');
  const save = useCommandMutation('import_draft.set_account_mapping', { onSuccess: () => refresh(), onError: () => refresh() });
  const mutation = { mutate: (mapping: Record<string, unknown>) => save.mutate({ mapping, expectedVersion: draft.draft?.version ?? 0 }), isPending: save.isPending, isSuccess: save.isSuccess, error: save.error };

  const rows: CombinationRow[] =
    read.data?.rows.map((entry) => {
      const row = entry.row;
      const account = [row.accountNumber, row.accountName].filter((part): part is string => part !== null && part !== '').join(' ');
      // a revenue voucher (income receipt) has its own row, also for an account that expenses use (ADR-0045 slice 4); a row of the expense side is sent back as it always was
      const { direction, ...base } = row;
      const income = direction === 'income';
      return {
        id: [row.accountId, row.taxType, row.taxSetId ?? '', row.ratePercent, ...(income ? ['income'] : [])].join('|'),
        ...(income && { section: 'income' as const }),
        title: account === '' ? t('import.accounts.noName') : account,
        facts: [
          { label: t('import.mapping.taxType'), value: taxTypeText(i18n, row.taxType) },
          { label: t('import.mapping.rate'), value: `${number(row.ratePercent)} %` },
          { label: t('import.mapping.positions'), value: number(row.positions) },
          { label: t('import.mapping.dates'), value: row.firstDate === row.lastDate ? date(row.firstDate) : `${date(row.firstDate)} – ${date(row.lastDate)}` },
        ],
        payload: income ? { ...base, direction } : { ...base },
        hasTarget: true,
        target: row.target,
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
        ...(entry.refundCategories !== undefined && entry.refundTaxCodes !== undefined && { refund: { categories: entry.refundCategories, taxCodes: entry.refundTaxCodes } }),
        vehicleZeroRate: entry.vehicleZeroRate,
        vehicle: entry.vehicle,
        positionsView: { identity: { accountId: row.accountId, taxType: row.taxType, taxSetId: row.taxSetId, ratePercent: row.ratePercent, ...(income && { direction }) }, count: row.positions },
      };
    }) ?? [];

  return (
    <div className="stack">
      <p className="muted">{t('import.accounts.lead')}</p>
      <PlanGate draft={draft}>
        {read.isError && <ErrorNotice error={read.error} />}
        {read.data === undefined && !read.isError && (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        )}
        {read.data !== undefined && read.data.vehicleQuestion && (
          <section className="card stack" aria-labelledby="import-vehicles-title" data-testid="import-vehicles">
            <h2 id="import-vehicles-title" className="h3">
              {t('import.vehicles.title')}
            </h2>
            <p className="muted">{t('import.vehicles.lead')}</p>
            <p className="muted">{t('vehicles.lead')}</p>
            <VehiclesEditor />
          </section>
        )}
        {read.data !== undefined && read.data.rows.some((entry) => entry.state !== 'decided') && <AgentBox kind="account" />}
        {read.data !== undefined && (
          <CombinationsForm
            key={JSON.stringify(read.data.rows.map((entry) => [entry.row.target, entry.row.category, entry.row.taxCodeKey, entry.row.origin, entry.row.confirmed, entry.state]))}
            kind="account"
            data={{ state: read.data.state, problems: read.data.problems, savedRows: draft.mappings.account.rows, until: read.data.until, closedThroughYear: read.data.closedThroughYear, rows }}
            canWrite={canWrite}
            mutation={mutation}
          />
        )}
      </PlanGate>
    </div>
  );
}
