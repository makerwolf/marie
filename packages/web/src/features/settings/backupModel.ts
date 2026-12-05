import type { RecoverySheet } from '../../api/backup';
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
