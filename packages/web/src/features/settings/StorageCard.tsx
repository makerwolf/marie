import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { BACKUP_STATUS_KEY, STORAGE_KEY, backupApi, type BackupServer, type BackupStatus, type StorageUse } from '../../api/backup';
import { ApiError } from '../../api/errors';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { TextField } from '../../ui/Field';
import { KEEP_DAYS_DEFAULT, almostFull, archivesToRemove, parseKeepDays, sizeLabel, storageSummary } from './backupModel';
import styles from './Backup.module.css';

/** The disk as one bar (backups, everything else, free) and every part with its size in a table below: the table holds the values, the bar the proportion. */
function StorageUseView({ use, archives }: { use: StorageUse; archives: number | null }) {
  const { t, locale, dateTime, date } = useI18n();
  const size = (bytes: number): string => sizeLabel(bytes, locale);
  const { disk, parts, nightly } = use;
  const summary = storageSummary(use);
  const percent = (value: number): string => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);
  const nightlyLow = nightly?.disk != null && nightly.sameDisk !== true && almostFull(nightly.disk) ? nightly.disk : null;
  const nightlyNotes =
    nightly === null
      ? []
      : [
          t('backup.storage.count', { count: nightly.archives }),
          ...(nightly.oldestAt !== null && nightly.archives > 1 ? [t('backup.storage.nightly.oldest', { when: date(nightly.oldestAt.slice(0, 10)) })] : []),
          ...(nightly.sameDisk === false && nightly.disk !== null ? [t('backup.storage.nightly.elsewhere', { free: size(nightly.disk.freeBytes) })] : []),
          ...(nightly.sameDisk === null ? [t('backup.storage.nightly.unknownDisk')] : []),
          t('backup.storage.nightly.asOf', { when: dateTime(nightly.measuredAt) }),
        ];
  const rows: ReadonlyArray<{ id: string; label: string; note?: string; bytes: number | null; mark?: 'backups' | 'rest' | 'free' }> = [
    { id: 'backups', label: t('backup.storage.row.backups'), ...(archives !== null && { note: t('backup.storage.count', { count: archives }) }), bytes: parts.backups, mark: 'backups' },
    { id: 'nightly', label: t('backup.storage.row.nightly'), note: nightlyNotes.join(' · '), bytes: nightly?.bytes ?? null, ...(nightly?.sameDisk === true && { mark: 'backups' as const }) },
    { id: 'files', label: t('backup.storage.row.files'), bytes: parts.files, mark: 'rest' },
    { id: 'database', label: t('backup.storage.row.database'), bytes: parts.database, mark: 'rest' },
    { id: 'imports', label: t('backup.storage.row.imports'), bytes: parts.imports, mark: 'rest' },
    { id: 'diagnostics', label: t('backup.storage.row.diagnostics'), bytes: parts.diagnostics === 0 ? null : parts.diagnostics, mark: 'rest' },
    { id: 'other', label: t('backup.storage.row.other'), note: t('backup.storage.row.other.note'), bytes: summary.otherBytes, mark: 'rest' },
    { id: 'free', label: t('backup.storage.row.free'), bytes: disk?.freeBytes ?? null, mark: 'free' },
  ];
  return (
    <div className="stack" data-testid="backup-storage">
      <div className="stack-sm">
        {disk !== null && (
          <p className={styles['headline']} data-testid="backup-storage-free">
            {t('backup.storage.free', { free: size(disk.freeBytes), total: size(disk.totalBytes) })}
          </p>
        )}
        <p data-testid="backup-storage-backups">{t('backup.storage.backups', { size: size(summary.backupBytes) })}</p>
        {disk !== null && summary.bar !== null && (
          <div
            className={styles['bar']}
            role="img"
            aria-label={t('backup.storage.bar', { total: size(disk.totalBytes), free: size(disk.freeBytes), backups: percent(summary.bar.backups), rest: percent(summary.bar.rest) })}
            data-testid="backup-storage-bar"
          >
            {summary.bar.backups > 0 && <span data-mark="backups" style={{ flexBasis: `${summary.bar.backups}%` }} />}
            <span data-mark="rest" style={{ flexBasis: `${summary.bar.rest}%` }} />
          </div>
        )}
      </div>
      {summary.low && (
        <Alert kind="warn" live={false}>
          <span data-testid="backup-storage-low">{t('backup.storage.low')}</span>
        </Alert>
      )}
      {nightlyLow !== null && (
        <Alert kind="warn" live={false}>
          <span data-testid="backup-storage-nightly-low">{t('backup.storage.nightlyLow', { free: size(nightlyLow.freeBytes), total: size(nightlyLow.totalBytes) })}</span>
        </Alert>
      )}
      <div className="table-wrap">
        <table data-testid="backup-storage-table">
          <caption className="visually-hidden">{t('backup.storage.table')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('backup.storage.col.what')}</th>
              <th scope="col" className="num">
                {t('backup.storage.col.size')}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows
              .filter((row) => row.bytes !== null)
              .map((row) => (
                <tr key={row.id} data-testid={`backup-storage-row-${row.id}`}>
                  <th scope="row">
                    <span className={styles['part']}>
                      <span aria-hidden="true" className={styles['swatch']} data-mark={row.mark ?? 'none'} />
                      <span>
                        {row.label}
                        {row.note !== undefined && <small className={styles['note']}>{row.note}</small>}
                      </span>
                    </span>
                  </th>
                  <td className="num">{size(row.bytes ?? 0)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {nightly === null && (
        <small className="muted" data-testid="backup-storage-nightly-none">
          {t('backup.storage.nightly.none')}
        </small>
      )}
    </div>
  );
}

/** After how many days old backups go. What a shorter time would delete is said before it is saved: a deleted backup does not come back. */
function KeepDaysForm({ status, server, use }: { status: BackupStatus; server: BackupServer; use: StorageUse | undefined }) {
  const { t, locale } = useI18n();
  const client = useQueryClient();
  const saved = status.keepDays ?? null;
  const [on, setOn] = useState(saved !== null && saved > 0);
  const [text, setText] = useState(String(saved !== null && saved > 0 ? saved : KEEP_DAYS_DEFAULT));
  const [invalid, setInvalid] = useState(false);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [asking, setAsking] = useState<number | null>(null);
  const changed = (): void => {
    setDone(false);
    setError(null);
    setInvalid(false);
  };
  const save = (days: number): void => {
    setPending(true);
    setError(null);
    setDone(false);
    backupApi
      .setKeepDays(days)
      .then(() => client.invalidateQueries({ queryKey: BACKUP_STATUS_KEY }))
      .then(() => setDone(true))
      .catch((caught: unknown) => setError(caught))
      .finally(() => {
        setPending(false);
        setAsking(null);
      });
  };
  const nightlyInForce = use?.nightly?.keepDays ?? KEEP_DAYS_DEFAULT;
  const nightlyAffected = (days: number): boolean => use?.nightly?.oldestAt != null && use.nightly.archives > 1 && Date.now() - Date.parse(use.nightly.oldestAt) > days * 86_400_000;
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (pending) return;
    if (!on) return save(0);
    const days = parseKeepDays(text);
    if (days === undefined) return setInvalid(true);
    if (days !== saved && (archivesToRemove(server.archives, days, Date.now()).length > 0 || nightlyAffected(days))) return setAsking(days);
    save(days);
  };
  const doomed = asking === null ? [] : archivesToRemove(server.archives, asking, Date.now());
  const state =
    saved === null
      ? nightlyInForce === 0
        ? t('backup.keep.state.unsetNever')
        : t('backup.keep.state.unset', { days: nightlyInForce })
      : saved === 0
        ? t('backup.keep.state.never')
        : t('backup.keep.state.days', { days: saved });
  return (
    <form className="stack-sm" onSubmit={submit} noValidate aria-labelledby="backup-keep-title" data-testid="backup-keep">
      <h3 id="backup-keep-title" className="h3">
        {t('backup.keep.title')}
      </h3>
      <p data-testid="backup-keep-state">{state}</p>
      <label className="check">
        <input
          type="checkbox"
          checked={on}
          aria-describedby="backup-keep-hint"
          onChange={(event) => {
            setOn(event.target.checked);
            changed();
          }}
          data-testid="backup-keep-switch"
        />
        <span>{t('backup.keep.switch')}</span>
      </label>
      {on && (
        <div className={styles['days']}>
          <TextField
            label={t('backup.keep.days')}
            inputMode="numeric"
            autoComplete="off"
            maxLength={4}
            value={text}
            error={invalid ? t('backup.keep.error') : undefined}
            onChange={(event) => {
              setText(event.target.value);
              changed();
            }}
            data-testid="backup-keep-days"
          />
        </div>
      )}
      <small id="backup-keep-hint" className="muted">
        {t('backup.keep.hint')}
      </small>
      {error !== null && <ErrorNotice error={error} />}
      <div className="cluster">
        <button type="submit" className="btn" disabled={pending} aria-busy={pending} data-testid="backup-keep-save">
          {t('backup.keep.save')}
        </button>
        <span role="status" data-testid="backup-keep-saved">
          {done ? t('backup.keep.saved') : ''}
        </span>
      </div>
      <Dialog open={asking !== null} onClose={() => setAsking(null)} labelledBy="backup-keep-confirm-title">
        {asking !== null && (
          <div className="stack" data-testid="backup-keep-dialog">
            <h2 id="backup-keep-confirm-title">{t('backup.keep.confirm.title')}</h2>
            {doomed.length > 0 && <p>{t('backup.keep.confirm.body', { count: doomed.length, days: asking, size: sizeLabel(doomed.reduce((sum, a) => sum + a.sizeBytes, 0), locale) })}</p>}
            {nightlyAffected(asking) && <p>{t('backup.keep.confirm.nightly', { days: asking })}</p>}
            <p>{t('backup.keep.confirm.final')}</p>
            <div className="cluster">
              <button type="button" className="btn" onClick={() => setAsking(null)}>
                {t('backup.srv.cancel')}
              </button>
              <button type="button" className="btn btn-danger" disabled={pending} aria-busy={pending} onClick={() => save(asking)} data-testid="backup-keep-confirm">
                {t('backup.keep.confirm.submit')}
              </button>
            </div>
          </div>
        )}
      </Dialog>
    </form>
  );
}

/** "Speicherplatz": what the backups and the rest take, and after how many days old backups go. For the installation owner. */
export function StorageCard({ status }: { status: BackupStatus }) {
  const { t } = useI18n();
  const server = status.server ?? null;
  // Measured anew when the list of archives changes (a finished backup shows up there).
  const storage = useQuery({ queryKey: [...STORAGE_KEY, server?.archives.length ?? null], queryFn: ({ signal }) => backupApi.storage(signal), staleTime: 60_000, placeholderData: keepPreviousData, retry: false });
  const absent = storage.error instanceof ApiError && storage.error.status === 404;
  if (absent && server === null) return null;
  return (
    <section className="card stack" aria-labelledby="backup-storage-title" data-testid="backup-storage-card">
      <h2 id="backup-storage-title" className="h3">
        {t('backup.storage.title')}
      </h2>
      {storage.isPending && (
        <p role="status" className="muted">
          {t('backup.storage.loading')}
        </p>
      )}
      {storage.isError && !absent && <ErrorNotice error={storage.error} />}
      {storage.data !== undefined && <StorageUseView use={storage.data} archives={server === null ? null : server.archives.length} />}
      {server !== null && <KeepDaysForm status={status} server={server} use={storage.data} />}
    </section>
  );
}
