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
  const { available, planned, archived, titlesMissing, assetDetailsMissing } = draft.invoiceArchive;
  if (!available || planned === null) return null;
  const missing = Math.max(planned - archived, 0);
  const titles = titlesMissing ?? 0;
  const assets = assetDetailsMissing ?? 0;
  if (missing === 0 && titles === 0 && assets === 0) return null;
  // The texts name what is missing: invoices, titles (ADR-0068), details of assets, or several of them.
  const part = assets > 0 ? (missing === 0 && titles === 0 ? '.assets' : '.several') : missing === 0 ? '.titles' : titles > 0 ? '.both' : '';
  // What the dialog says about writing: invoices are final; titles and details are not.
  const effect = missing > 0 ? '' : assets === 0 ? '.titles' : titles === 0 ? '.assets' : '.several';
  return (
    <section className="card stack" aria-labelledby="import-archive" data-testid="import-archive-offer">
      <h3 id="import-archive" className="h4">
        {t(`import.archive.title${part}`)}
      </h3>
      {missing > 0 && <p>{t('import.archive.body')}</p>}
      {titles > 0 && <p>{t('import.archive.body.titles')}</p>}
      {assets > 0 && <p>{t('import.archive.body.assets')}</p>}
      {missing > 0 && <p className="muted">{t('import.archive.count', { missing: number(missing), planned: number(planned) })}</p>}
      {titles > 0 && <p className="muted">{t('import.archive.count.titles', { count: titles })}</p>}
      {assets > 0 && <p className="muted">{t('import.archive.count.assets', { count: assets })}</p>}
      <div>
        <button type="button" className="btn" onClick={() => setAsking(true)} data-testid="import-archive-start">
          {t(`import.archive.button${part}`)}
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
                {t(`import.archive.confirm${effect}`)}
              </button>
              <button type="button" className="btn" onClick={() => setAsking(false)}>
                {t('common.cancel')}
              </button>
            </div>
          }
        >
          <div className="stack">
            <h2 id={`${titleId}-dialog`}>{t(`import.archive.title${part}`)}</h2>
            <p>{t(`import.archive.irreversible${effect}`)}</p>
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
  const titles = num(rec(rec((status.report as { applied?: Record<string, unknown> } | null)?.applied)?.['titles'])?.['added']);
  const created = num(applied?.['created']) ?? 0;
  const invoices = created + (num(applied?.['existing']) ?? 0);
  const details = rec(rec((status.report as { applied?: Record<string, unknown> } | null)?.applied)?.['assetDetails']);
  const assets = details === undefined ? undefined : (num(details['added']) ?? 0) + (num(details['updated']) ?? 0);
  // invoices in the archive are the headline; without new ones the run says what it did add
  const outcome = created > 0 ? '' : (assets ?? 0) > 0 ? ((titles ?? 0) > 0 ? '.several' : '.assets') : (titles ?? 0) > 0 ? '.titles' : '';
  const rows: readonly (readonly [string, number | undefined])[] = [
    [t('import.archive.result.created'), num(applied?.['created'])],
    [t('import.archive.result.existing'), num(applied?.['existing'])],
    [t('import.archive.result.withFile'), num(applied?.['withFile'])],
    [t('import.archive.result.refused'), refused > 0 ? refused : undefined],
    [t('import.archive.result.titles'), titles],
    [t('import.archive.result.assets'), assets],
  ];
  return (
    <div className="stack" data-testid="import-archive-result">
      <Alert kind="ok" title={t(`import.archive.finished.title${outcome}`)}>
        {status.finishedAt !== null && <span>{t('import.run.finished.when', { when: dateTime(status.finishedAt) })}</span>}
        {invoices > 0 && (
          <Link to="/invoices" search={{ tab: 'archive' }}>
            {t('import.archive.finished.link')}
          </Link>
        )}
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
