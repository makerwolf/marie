import { ApiError } from '../../api/errors';
import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';

/** The warning the server raises at issue when a text does not fit the frame of a freely placed element of the layout (ADR-0050 slice 4). */
export const LAYOUT_OVERFLOW_WARNING = 'layout_content_overflows@layout';

/**
 * True when issuing was refused only until this warning is acknowledged. The server checks it after it has drawn the page, so it is not among
 * the warnings of the editor's check: the dialog asks when the refusal comes, and sends the id with the next try.
 */
export const needsLayoutOverflowAck = (error: unknown): boolean => error instanceof ApiError && error.code === 'warnings_not_acknowledged' && error.message.includes(LAYOUT_OVERFLOW_WARNING);

export function LayoutOverflowNotice() {
  const { t } = useI18n();
  return (
    <Alert kind="warn" title={t('invoice.issue.layoutOverflow.title')}>
      <span data-testid="layout-overflow-notice">{t('invoice.issue.layoutOverflow.body')}</span>
    </Alert>
  );
}
