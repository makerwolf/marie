import type { ReactNode } from 'react';
import { useI18n, type Translator } from '../../i18n';
import { Icon, type IconName } from '../../ui/Icon';
import type { FieldMarkInfo } from './extractionModel';

const ICON: Record<FieldMarkInfo['level'], IconName> = { supported: 'check', check: 'eye', doubt: 'warning' };

/**
 * What the proposal (of the model or of the rules that read the text) for one field is worth (ADR-0030 section 7): a shape and words, never colour alone, and never the number.
 * `supported` is quiet (one short phrase); `check` and `doubt` add the most telling reason as a sentence. The field wires the
 * element to its input (`aria-describedby`), so a screen reader hears it with the field.
 */
export function FieldMark({ info, reasonElsewhere = false }: { info: FieldMarkInfo; /** The place shows the reason itself (`fieldInfo` behind the "i" of the field). */ reasonElsewhere?: boolean }) {
  const { t } = useI18n();
  // A name from the books was not found in the document: the quiet badge says where it comes from instead.
  const badge = info.source === 'books' && info.level === 'supported' ? t('extraction.mark.books') : t(`extraction.mark.${info.level}`);
  return (
    <span className="field-mark" data-level={info.level} data-testid="field-mark">
      <span className="mark-badge">
        <Icon name={ICON[info.level]} size={16} />
        <span className="visually-hidden">{t('extraction.mark.prefix')}</span>
        <span>{badge}</span>
      </span>
      {info.reason !== undefined && !reasonElsewhere && <span className="mark-reason">{t(`extraction.reason.${info.reason}`)}</span>}
    </span>
  );
}

/** What stands behind the "i" of a field of the review: why its mark asks for a look, then what the field is for. Undefined when there is neither. */
export function fieldInfo(mark: FieldMarkInfo | undefined, help: string | undefined, t: Translator['t']): ReactNode {
  const reason = mark?.reason === undefined ? undefined : t(`extraction.reason.${mark.reason}`);
  if (reason === undefined) return help;
  return (
    <>
      <span className="info-tip-part">{reason}</span>
      {help !== undefined && <span className="info-tip-part"> {help}</span>}
    </>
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

/**
 * The mark of a category proposed from what the document says was bought, and of the tax code proposed with it from the default of the
 * category (ADR-0057 section 6): level `check` (words and an eye, never quiet), a kind of its own for the source. Counted by the note like
 * any other mark that asks for a look; the quiet history mark stands instead when the history proposes the same category.
 */
export function ContentMark({ id, source, rate = '' }: {
  id: string;
  source: 'content' | 'category' | 'document' | 'noTax' | 'foreign';
  /** `document` only: the rate of the proposed code, which the document does not state. */
  rate?: string;
}) {
  const { t } = useI18n();
  return (
    <span id={id} className="field-mark" data-level="check" data-source={source} data-testid="field-mark">
      <span className="mark-badge">
        <Icon name="eye" size={16} />
        <span className="visually-hidden">{t('extraction.mark.prefix')}</span>
        <span>{t(source === 'content' ? 'extraction.mark.content' : source === 'document' ? (rate === '' ? 'extraction.mark.document' : 'extraction.mark.documentRate') : source === 'noTax' ? 'extraction.mark.noTax' : source === 'foreign' ? 'extraction.mark.foreign' : 'extraction.mark.category', { rate })}</span>
      </span>
    </span>
  );
}
