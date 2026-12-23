import type { ReactNode } from 'react';
import { useI18n, type Translator } from '../../i18n';
import { Icon, type IconName } from '../../ui/Icon';
import type { FieldMarkInfo } from './extractionModel';

const ICON: Record<FieldMarkInfo['level'], IconName> = { supported: 'check', check: 'eye', doubt: 'warning' };

/**
 * What the proposal (of the model or of the rules that read the text) for one field is worth (ADR-0030 section 7): a shape and words, never colour alone, and never the number.
 * `supported` is quiet; the most telling reason of `check` and `doubt` stands behind the "i" of the field (`fieldInfo`). The field wires both
 * to its input (`aria-describedby`), so a screen reader hears it with the field.
 */
export function FieldMark({ info }: { info: FieldMarkInfo }) {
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
    </span>
  );
}

/** What stands behind the "i" of a field of the review: why its mark asks for a look, then what the field is for. Undefined when there is neither. */
export function fieldInfo(mark: FieldMarkInfo | undefined, help: string | undefined, t: Translator['t']): ReactNode {
  return infoParts(mark?.reason === undefined ? undefined : t(`extraction.reason.${mark.reason}`), help);
}

/** Several sentences behind one "i", each a paragraph of its own; undefined when there is none. */
export function infoParts(...texts: readonly (string | undefined)[]): ReactNode {
  const present = texts.filter((text): text is string => text !== undefined);
  if (present.length === 0) return undefined;
  return (
    <>
      {present.map((text) => (
        <span key={text} className="info-tip-part">
          {text}{' '}
        </span>
      ))}
    </>
  );
}

/**
 * The quiet mark of a value proposed from the supplier history (ADR-0057 section 6): a kind of its own, not one of the three levels of the
 * model's proposal. Those speak about the document, this one about the books. What it means stands behind the "i" (`lineMark`).
 */
function HistoryMark() {
  const { t } = useI18n();
  return (
    <span className="field-mark" data-source="history" data-testid="history-mark">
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
function ContentMark({ source }: { source: LineMarkSource }) {
  const { t } = useI18n();
  return (
    <span className="field-mark" data-level="check" data-source={source} data-testid="field-mark">
      <span className="mark-badge">
        <Icon name="eye" size={16} />
        <span className="visually-hidden">{t('extraction.mark.prefix')}</span>
        <span>{t('extraction.mark.check')}</span>
      </span>
    </span>
  );
}

/** Where the category or the tax code of a line was proposed from: the earlier receipts of the supplier, or something that asks for a look. */
type LineMarkSource = 'content' | 'category' | 'document' | 'noTax' | 'foreign' | 'einvoice';

/**
 * The mark of a category or tax code and the sentence behind the "i" of its field that says where the proposal comes from. `rate`: the rate of the
 * proposed code, named where the document does not state it (`document`).
 */
export function lineMark(source: 'history' | LineMarkSource | undefined, t: Translator['t'], rate?: string): { mark: ReactNode; info: string | undefined } {
  if (source === undefined) return { mark: undefined, info: undefined };
  if (source === 'history') return { mark: <HistoryMark />, info: t('amounts.history.info') };
  const info = source === 'document' && rate !== undefined ? t('extraction.mark.documentRate', { rate }) : t(`extraction.mark.${source}`);
  return { mark: <ContentMark source={source} />, info };
}
