import type { Archive, Job, RecoverySheet, StorageUse } from '../../api/backup';
import type { useI18n } from '../../i18n';

type I18n = ReturnType<typeof useI18n>;

/** The steps of a restore on an empty machine, as the sheet lists them. */
export function restoreSteps(t: I18n['t'], archive: string): readonly string[] {
  return [
    t('backup.sheet.restore.1'),
    t('backup.sheet.restore.2', { archive }),
    t('backup.sheet.restore.3'),
    t('backup.sheet.restore.4', { archive }),
  ];
}

/** The whole sheet as plain text, for a password manager. */
export function sheetAsText(sheet: RecoverySheet, i18n: Pick<I18n, 't' | 'date'>): string {
  const { t, date } = i18n;
  const current = sheet.backupKeys.find((entry) => entry.current) ?? sheet.backupKeys[0];
  const earlier = sheet.backupKeys.filter((entry) => entry !== current);
  const lines: string[] = [t('backup.sheet.heading'), '', `${t('backup.sheet.date')}: ${date(sheet.createdAt.slice(0, 10))}`];
  if (sheet.origin !== null) lines.push(`${t('backup.sheet.address')}: ${sheet.origin}`);
  lines.push('', `${t('backup.sheet.secretKey')}:`, sheet.secretKey);
  if (current !== undefined) lines.push('', `${t('backup.sheet.backupKey')} (${t('backup.sheet.fingerprint', { fingerprint: current.fingerprint })}):`, current.key);
  if (earlier.length > 0) {
    lines.push('', `${t('backup.sheet.earlier')}:`);
    for (const entry of earlier) lines.push(t('backup.sheet.earlierEntry', { date: date(entry.createdAt.slice(0, 10)), fingerprint: entry.fingerprint }), entry.key);
  }
  lines.push('', `${t('backup.sheet.restore.title')}:`);
  restoreSteps(t, `<${t('backup.sheet.archive')}>`).forEach((step, index) => lines.push(`${index + 1}. ${step}`));
  lines.push('', t('backup.sheet.onceAgain'));
  return `${lines.join('\n')}\n`;
}

/** Steps of a backup and of a restore, in the order the server runs them. */
export const BACKUP_STEPS = ['dump', 'files', 'import', 'encrypt', 'verify'] as const;

/** Whether a backup takes the exports of the old system along: remembered in this browser, on by default. */
export const INCLUDE_IMPORT_STORAGE = 'marie.backupIncludeImport';
export function readIncludeImport(): boolean {
  try {
    return window.localStorage.getItem(INCLUDE_IMPORT_STORAGE) !== 'false';
  } catch {
    return true;
  }
}
export function writeIncludeImport(value: boolean): void {
  try {
    window.localStorage.setItem(INCLUDE_IMPORT_STORAGE, value ? 'true' : 'false');
  } catch {
    // storage is off: the choice is for this visit only
  }
}
export const RESTORE_STEPS = ['open', 'safety_backup', 'database', 'migrate', 'files', 'waiting_for_server', 'swap'] as const;

/** The restore of the first-run setup makes no backup of the empty installation. */
export const SETUP_RESTORE_STEPS = RESTORE_STEPS.filter((step) => step !== 'safety_backup');

/** A backup key or the MARIE_SECRET_KEY as the recovery sheet prints it: base64 of 32 bytes, whitespace aside. Returns the key without whitespace, or undefined. */
export function cleanKey(value: string): string | undefined {
  const compact = value.replace(/\s+/gu, '');
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/u.test(compact)) return undefined;
  const standard = compact.replace(/-/gu, '+').replace(/_/gu, '/').replace(/=+$/u, '');
  if (standard.length % 4 === 1) return undefined;
  try {
    const padded = standard + '='.repeat((4 - (standard.length % 4)) % 4);
    return atob(padded).length === 32 ? compact : undefined;
  } catch {
    return undefined;
  }
}

export const POLL_MS = 2000;
export const RESTORE_JOB_STORAGE = 'marie.restoreJob';

export function jobActive(job: Job | null | undefined): job is Job {
  return job !== null && job !== undefined && (job.status === 'queued' || job.status === 'running');
}

export type StepState = 'done' | 'running' | 'open' | 'failed';

/** The state of every step of a restore job: before the current step done, the current one running (or failed), after it open. */
export function restoreStepStates(job: Job, steps: readonly (typeof RESTORE_STEPS)[number][] = RESTORE_STEPS): readonly { step: (typeof RESTORE_STEPS)[number]; state: StepState }[] {
  const at = job.step === null ? -1 : steps.indexOf(job.step as (typeof RESTORE_STEPS)[number]);
  return steps.map((step, index) => {
    let state: StepState;
    if (job.status === 'done') state = 'done';
    else if (index < at) state = 'done';
    else if (index === at) state = job.status === 'failed' ? 'failed' : 'running';
    else state = 'open';
    return { step, state };
  });
}

export const KEEP_DAYS_MAX = 3650;
export const KEEP_DAYS_DEFAULT = 30;

/** The days a person typed, or undefined if that is no whole number from 1 to 3650. */
export function parseKeepDays(value: string): number | undefined {
  const text = value.trim();
  if (!/^\d{1,4}$/u.test(text)) return undefined;
  const days = Number(text);
  return days >= 1 && days <= KEEP_DAYS_MAX ? days : undefined;
}

/** The archives of this page the backup service would remove with this setting: what is older, except the newest one made here (`expiredArchives` of the server). */
export function archivesToRemove(archives: readonly Archive[], keepDays: number, now: number): readonly Archive[] {
  if (keepDays < 1) return [];
  const newest = archives.filter((a) => a.kind !== 'upload').reduce<Archive | undefined>((best, a) => (best === undefined || a.createdAt > best.createdAt ? a : best), undefined);
  return archives.filter((a) => a !== newest && now - Date.parse(a.createdAt) > keepDays * 86_400_000);
}

export interface StorageSummary {
  /** Everything all backups take, wherever they lie. */
  readonly backupBytes: number;
  /** The bar: shares of the disk in percent; null without a disk. */
  readonly bar: { readonly backups: number; readonly rest: number } | null;
  /** What is used on the disk and is none of the parts; null without a disk. */
  readonly otherBytes: number | null;
  /** The disk is almost full (`almostFull`). */
  readonly low: boolean;
}

/** Less than a tenth is free and less than 20 GB: a tenth of a large disk is still plenty. */
export const almostFull = (disk: { readonly totalBytes: number; readonly freeBytes: number }): boolean => disk.freeBytes < disk.totalBytes / 10 && disk.freeBytes < 20 * 1024 ** 3;

/** The nightly folder counts on the disk of the data only if the host says it lies there. */
export function storageSummary(use: StorageUse): StorageSummary {
  const { backups, files, database, imports, diagnostics } = use.parts;
  const nightly = use.nightly?.bytes ?? 0;
  const backupBytes = (backups ?? 0) + nightly;
  if (use.disk === null || use.disk.totalBytes <= 0) return { backupBytes, bar: null, otherBytes: null, low: false };
  const { totalBytes, freeBytes } = use.disk;
  const used = Math.max(0, totalBytes - freeBytes);
  const here = Math.min(used, (backups ?? 0) + (use.nightly?.sameDisk === true ? nightly : 0));
  const otherBytes = Math.max(0, used - here - (files ?? 0) - (database ?? 0) - (imports ?? 0) - (diagnostics ?? 0));
  return { backupBytes, bar: { backups: (here / totalBytes) * 100, rest: ((used - here) / totalBytes) * 100 }, otherBytes, low: almostFull(use.disk) };
}

/** A size in MB or GB with the locale's separator. */
export function sizeLabel(bytes: number, locale: string): string {
  const format = (value: number): string => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);
  if (bytes >= 1024 ** 4) return `${format(bytes / 1024 ** 4)} TB`;
  if (bytes >= 1024 ** 3) return `${format(bytes / 1024 ** 3)} GB`;
  if (bytes >= 1024 ** 2) return `${format(bytes / 1024 ** 2)} MB`;
  return `${format(Math.max(bytes, 1) / 1024)} KB`;
}
