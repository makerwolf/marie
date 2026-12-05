import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';

/** Says that the form of a return was not published yet and the lines of an earlier version were carried over; nothing for a published form. */
export function AssumedFormNotice({ version, status, assumedFrom }: { version: string; status: string | undefined; assumedFrom: string | undefined }) {
  const { t } = useI18n();
  if (status !== 'assumed') return null;
  return (
    <Alert kind="warn" live={false}>
      {t('vat.form.assumed', { version, assumedFrom: assumedFrom ?? '?' })}
    </Alert>
  );
}
