import { useI18n } from '../../i18n';
import { Icon, type IconName } from '../../ui/Icon';
import type { FieldMarkInfo } from './extractionModel';

const ICON: Record<FieldMarkInfo['level'], IconName> = { supported: 'check', check: 'eye', doubt: 'warning' };

/**
 * What the model's proposal for one field is worth (ADR-0030 section 7): a shape and words, never colour alone, and never the number.
 * `supported` is quiet (one short phrase); `check` and `doubt` add the most telling reason as a sentence. The field wires the
 * element to its input (`aria-describedby`), so a screen reader hears it with the field.
 */
export function FieldMark({ info }: { info: FieldMarkInfo }) {
  const { t } = useI18n();
  return (
    <span className="field-mark" data-level={info.level} data-testid="field-mark">
      <span className="mark-badge">
        <Icon name={ICON[info.level]} size={16} />
        <span className="visually-hidden">{t('extraction.mark.prefix')}</span>
        <span>{t(`extraction.mark.${info.level}`)}</span>
      </span>
      {info.reason !== undefined && <span className="mark-reason">{t(`extraction.reason.${info.reason}`)}</span>}
    </span>
  );
}

/**
 * The quiet mark of a value proposed from the supplier history (ADR-0057 section 6): a kind of its own, not one of the three levels of the
 * model's proposal. Those speak about the document, this one about the books. Wired to its field by `aria-describedby` through `id`.
 */
export function HistoryMark({ id }: { id: string }) {
  const { t } = useI18n();
  return (
    <span id={id} className="field-mark" data-source="history" data-testid="history-mark">
      <span className="mark-badge">
        <Icon name="history" size={16} />
        <span className="visually-hidden">{t('amounts.history.prefix')}</span>
        <span>{t('amounts.history.mark')}</span>
      </span>
    </span>
  );
}
