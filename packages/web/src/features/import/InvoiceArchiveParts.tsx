import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { useCommandMutation } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { domainText, num, rec, type Draft, type RunStatus } from './importModel';
import styles from './Import.module.css';

/**
 * The invoices of closed years, for an import that was run before the archive existed (ADR-0067, section 3). Offered while the plan holds more of
 * them than are in the archive; writing them is a run of its own that creates nothing else.
 */
export function ArchiveOffer({ draft, unsealed, onStarted }: { draft: Draft; unsealed: boolean; onStarted: () => Promise<void> }) {
  const { t, number } = useI18n();
  const titleId = useId();
  const [asking, setAsking] = useState(false);
  const [allowUnsealed, setAllowUnsealed] = useState(false);
  const start = useCommandMutation('import_draft.archive_invoices', {
    onSuccess: async () => {
      setAsking(false);
      await onStarted();
    },
  });
  const { available, planned, archived } = draft.invoiceArchive;
  if (!available || planned === null || planned <= archived) return null;
  return (
    <section className="card stack" aria-labelledby="import-archive" data-testid="import-archive-offer">
      <h3 id="import-archive" className="h4">
        {t('import.archive.title')}
      </h3>
      <p>{t('import.archive.body')}</p>
      <p className="muted">{t('import.archive.count', { missing: number(planned - archived), planned: number(planned) })}</p>
      <div>
        <button type="button" className="btn" onClick={() => setAsking(true)} data-testid="import-archive-start">
          {t('import.archive.button')}
        </button>
      </div>
      {asking && (
        <Dialog
          open
          onClose={() => setAsking(false)}
          labelledBy={`${titleId}-dialog`}
          footer={
            <div className="cluster">
              <button type="button" className="btn btn-primary" disabled={start.isPending || (unsealed && !allowUnsealed)} onClick={() => start.mutate(unsealed ? { allowUnsealed: true } : {})} data-testid="import-archive-confirm">
                {t('import.archive.confirm')}
              </button>
              <button type="button" className="btn" onClick={() => setAsking(false)}>
                {t('common.cancel')}
              </button>
            </div>
          }
        >
          <div className="stack">
            <h2 id={`${titleId}-dialog`}>{t('import.archive.title')}</h2>
            <p>{t('import.archive.irreversible')}</p>
            {unsealed && (
              <label className="check">
                <input type="checkbox" checked={allowUnsealed} onChange={(event) => setAllowUnsealed(event.target.checked)} />
                <span>{t('import.run.unsealed.label')}</span>
              </label>
            )}
            {start.error !== null && <ErrorNotice error={start.error} />}
          </div>
        </Dialog>
      )}
    </section>
  );
}

/** The end of an archive run. It is not shown as an import run: it wrote archived invoices and nothing else. */
export function ArchiveOutcome({ status }: { status: RunStatus }) {
  const i18n = useI18n();
  const { t, number, dateTime } = i18n;
  if (status.state === 'failed') {
    const code = status.failure?.code ?? null;
    return (
      <Alert kind="error" title={t('import.archive.failed.title')}>
        {code !== null && <span>{domainText(i18n, code)}</span>}
        <span>{t('import.archive.failed.body')}</span>
        {code !== null && <small>{t('import.run.failed.code', { code })}</small>}
        {status.failure?.message != null && <small className="mono">{status.failure.message}</small>}
      </Alert>
    );
  }
  const applied = rec((status.report as { applied?: Record<string, unknown> } | null)?.applied?.['invoiceArchive']);
  const refused = Object.values(rec(applied?.['refused']) ?? {}).reduce<number>((sum, value) => sum + (num(value) ?? 0), 0);
  const rows: readonly (readonly [string, number | undefined])[] = [
    [t('import.archive.result.created'), num(applied?.['created'])],
    [t('import.archive.result.existing'), num(applied?.['existing'])],
    [t('import.archive.result.withFile'), num(applied?.['withFile'])],
    [t('import.archive.result.refused'), refused > 0 ? refused : undefined],
  ];
  return (
    <div className="stack" data-testid="import-archive-result">
      <Alert kind="ok" title={t('import.archive.finished.title')}>
        {status.finishedAt !== null && <span>{t('import.run.finished.when', { when: dateTime(status.finishedAt) })}</span>}
        <Link to="/invoices" search={{ tab: 'archive' }}>
          {t('import.archive.finished.link')}
        </Link>
      </Alert>
      <dl className={styles['facts']}>
        {rows.map(([label, value]) =>
          value === undefined ? null : (
            <div key={label} style={{ display: 'contents' }}>
              <dt>{label}</dt>
              <dd>{number(value)}</dd>
            </div>
          ),
        )}
      </dl>
    </div>
  );
}
