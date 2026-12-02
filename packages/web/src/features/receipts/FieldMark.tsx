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
