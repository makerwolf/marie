import type { Job, RecoverySheet } from '../../api/backup';
import type { useI18n } from '../../i18n';

type I18n = ReturnType<typeof useI18n>;

/** The steps of a restore on an empty machine, as the sheet lists them. */
export function restoreSteps(t: I18n['t'], archive: string): readonly string[] {
  return [
    t('backup.sheet.restore.1'),
    t('backup.sheet.restore.2'),
    t('backup.sheet.restore.3', { archive }),
    t('backup.sheet.restore.4'),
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
export const BACKUP_STEPS = ['dump', 'files', 'encrypt', 'verify'] as const;
export const RESTORE_STEPS = ['open', 'safety_backup', 'database', 'migrate', 'files', 'waiting_for_server', 'swap'] as const;

export const POLL_MS = 2000;
export const RESTORE_JOB_STORAGE = 'marie.restoreJob';

export function jobActive(job: Job | null | undefined): job is Job {
  return job !== null && job !== undefined && (job.status === 'queued' || job.status === 'running');
}

export type StepState = 'done' | 'running' | 'open' | 'failed';

/** The state of every step of a restore job: before the current step done, the current one running (or failed), after it open. */
export function restoreStepStates(job: Job): readonly { step: (typeof RESTORE_STEPS)[number]; state: StepState }[] {
  const at = job.step === null ? -1 : RESTORE_STEPS.indexOf(job.step as (typeof RESTORE_STEPS)[number]);
  return RESTORE_STEPS.map((step, index) => {
    let state: StepState;
    if (job.status === 'done') state = 'done';
    else if (index < at) state = 'done';
    else if (index === at) state = job.status === 'failed' ? 'failed' : 'running';
    else state = 'open';
    return { step, state };
  });
}

/** A size in MB or GB with the locale's separator. */
export function sizeLabel(bytes: number, locale: string): string {
  const format = (value: number): string => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);
  if (bytes >= 1024 ** 3) return `${format(bytes / 1024 ** 3)} GB`;
  if (bytes >= 1024 ** 2) return `${format(bytes / 1024 ** 2)} MB`;
  return `${format(Math.max(bytes, 1) / 1024)} KB`;
}
