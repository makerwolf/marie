import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import type { ExtraFilter } from '../filters';
import { useRefreshBank } from './bankQueries';
import type { StrongRow } from './listProposals';
import styles from './Bank.module.css';

/**
 * The clearest proposals booked by themselves (ADR-0020, amendment of 2026-12-20): the setting of the organization, the filter and mark of
 * the list, and the quiet line that points to the setting while it is off.
 */

/** The setting; undefined while it loads or when the person may not read it. */
export function useAutoBookSetting(): { readonly on: boolean | undefined } {
  const canRead = useCan('bank:read');
  const query = useQuery({ ...commandQuery('bank_settings.get', {}, 30_000), enabled: canRead });
  return { on: query.data === undefined ? undefined : query.data.autoBookClear };
}

/** The switch on the page of the bank accounts. */
export function AutoBookSwitch() {
  const { t } = useI18n();
  const id = useId();
  const canWrite = useCan('bank:write');
  const query = useQuery(commandQuery('bank_settings.get', {}, 30_000));
  const refresh = useRefreshBank();
  const save = useMutation({
    mutationFn: (change: { autoBookClear: boolean } | { autoBookTransfers: boolean }) => callCommand('bank_settings.set', change),
    onSuccess: () => refresh(),
  });
  if (query.isError) return <ErrorNotice error={query.error} />;
  if (query.data === undefined) return null;
  // While a change is on its way its own box shows the new value.
  const shown = { ...query.data, ...(save.isPending && save.variables) };
  return (
    <section className="card stack" aria-labelledby={`${id}-title`} id="auto-book" data-testid="auto-book-setting">
      <h2 id={`${id}-title`} className="h3">
        {t('bankAuto.title')}
      </h2>
      {save.error !== null && <ErrorNotice error={save.error} />}
      <label className="check">
        <input type="checkbox" checked={shown.autoBookClear} disabled={!canWrite || save.isPending} onChange={(event) => save.mutate({ autoBookClear: event.target.checked })} aria-describedby={`${id}-hint`} data-testid="auto-book-switch" />
        <span className="stack-sm">
          <strong>{t('bankAuto.switch')}</strong>
          <span className="hint" id={`${id}-hint`}>
            {t('bankAuto.explain')}
          </span>
        </span>
      </label>
      <ul className="stack-sm" aria-label={t('bankAuto.rules.label')}>
        <li>{t('bankAuto.rule.clear')}</li>
        <li>{t('bankAuto.rule.documents')}</li>
        <li>{t('bankAuto.rule.reverse')}</li>
        <li>{t('bankAuto.rule.off')}</li>
      </ul>
      <label className={`check ${styles['autoSecond']}`}>
        <input type="checkbox" checked={shown.autoBookTransfers} disabled={!canWrite || save.isPending} onChange={(event) => save.mutate({ autoBookTransfers: event.target.checked })} aria-describedby={`${id}-transfers`} data-testid="auto-transfer-switch" />
        <span className="stack-sm">
          <strong>{t('bankTransfer.switch')}</strong>
          <span className="hint" id={`${id}-transfers`}>
            {t('bankTransfer.explain')}
          </span>
        </span>
      </label>
      {!canWrite && <p className="hint">{t('bankAuto.readOnly')}</p>}
    </section>
  );
}

/** The choice "Automatisch gebucht" among the filters of the list of transactions. */
export function useAutomaticExtra(checked: boolean, onChange: (value: boolean) => void): ExtraFilter {
  const { t } = useI18n();
  return {
    key: 'automatic',
    control: <AutomaticFilter checked={checked} onChange={onChange} />,
    chip: checked ? t('bankAuto.filter') : undefined,
    onRemove: () => onChange(false),
  };
}

function AutomaticFilter({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) {
  const { t } = useI18n();
  const id = useId();
  return (
    <div className="field">
      <label className={styles['filterCheck']} htmlFor={id}>
        <input id={id} type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} data-testid="automatic-filter" />
        <span>{t('bankAuto.filter')}</span>
      </label>
    </div>
  );
}

/** The small mark of a row that the rule booked. */
export function AutomaticMark() {
  const { t } = useI18n();
  return (
    <span className={`status status-r-ready ${styles['autoMark']}`} data-testid="bank-automatic-mark">
      {t('bankAuto.mark')}
    </span>
  );
}

/** One quiet line above the list while the setting is off and a proposal shown is clear. */
export function AutoBookNote({ rows }: { rows: readonly StrongRow[] }) {
  const { t } = useI18n();
  const { on } = useAutoBookSetting();
  if (on !== false || !rows.some((row) => row.clear)) return null;
  return (
    <p className="hint" data-testid="auto-book-note">
      {t('bankAuto.note')}{' '}
      <Link to="/settings/bank-accounts" hash="auto-book">
        {t('bankAuto.note.link')}
      </Link>
    </p>
  );
}
