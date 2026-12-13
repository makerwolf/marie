import { lazy, Suspense, useId, type ReactNode } from 'react';
import { richTextLength, RICH_TEXT_MAX_CHARS, type RichText } from '@marie/richtext/plain';
import { useI18n } from '../../i18n';
import { plainOf, type Description } from '../../lib/descriptionText';
import type { ColorChoice } from './RichTextToolbar';
import styles from './RichText.module.css';

// The editor (Tiptap, ProseMirror) is a chunk of its own: the first file of the app does not carry it.
const RichTextEditor = lazy(() => import('./RichTextEditor'));

/** From this share of the limit on, the field shows how many characters are used. */
const COUNT_FROM = 0.8;

export interface RichTextFieldProps {
  readonly label: ReactNode;
  /** The label is for assistive technology only (a table cell). */
  readonly hideLabel?: boolean;
  readonly hint?: ReactNode;
  /** An error from outside (the server's refusal); a text over the limit is reported by the field itself. */
  readonly error?: string | undefined;
  readonly value: RichText | null;
  readonly onChange: (value: Description | null) => void;
  readonly disabled?: boolean;
  readonly placeholder?: string;
  /** The colours of the layout, offered before the fixed palette. */
  readonly layoutColors?: readonly ColorChoice[];
  readonly id?: string;
  /** The toolbar shows only while the focus is in the field (a narrow table cell). */
  readonly compact?: boolean;
}

const NO_COLORS: readonly ColorChoice[] = [];

/**
 * The formatted description of a line or an item (ADR-0054): bold, italic, underline, three sizes, a colour, bulleted and numbered lists. The value is MARIE's
 * structure, `null` for none. While the editor loads, the plain text shows.
 */
export function RichTextField({ label, hideLabel = false, hint, error, value, onChange, disabled = false, placeholder = '', layoutColors = NO_COLORS, id, compact = false }: RichTextFieldProps) {
  const { t } = useI18n();
  const own = useId();
  const fieldId = id ?? own;
  const labelId = `${fieldId}-label`;
  const hintId = `${fieldId}-hint`;
  const countId = `${fieldId}-count`;
  const errorId = `${fieldId}-error`;
  const length = value === null ? 0 : richTextLength(value);
  const tooLong = length > RICH_TEXT_MAX_CHARS;
  const shownError = error ?? (tooLong ? t('richtext.tooLong', { max: RICH_TEXT_MAX_CHARS }) : undefined);
  const showCount = length >= RICH_TEXT_MAX_CHARS * COUNT_FROM;
  const hasHint = hint !== undefined && hint !== null && hint !== false;
  const describedBy = [hasHint ? hintId : undefined, showCount ? countId : undefined, shownError !== undefined ? errorId : undefined].filter(Boolean).join(' ');
  return (
    <div className="field">
      <div className={hideLabel ? 'visually-hidden' : 'label'} id={labelId}>
        {label}
      </div>
      <div className={styles['box']} data-invalid={shownError !== undefined} data-disabled={disabled} data-compact={compact}>
        <Suspense fallback={<div className={styles['fallback']} aria-busy="true">{plainOf(value) === '' ? placeholder : plainOf(value)}</div>}>
          <RichTextEditor
            value={value}
            onChange={onChange}
            id={fieldId}
            labelledBy={labelId}
            describedBy={describedBy === '' ? undefined : describedBy}
            invalid={shownError !== undefined}
            disabled={disabled}
            placeholder={placeholder}
            layoutColors={layoutColors}
          />
        </Suspense>
      </div>
      {hasHint && (
        <div className="hint" id={hintId}>
          {hint}
        </div>
      )}
      {showCount && (
        <div className="hint" id={countId}>
          {t('richtext.count', { count: length, max: RICH_TEXT_MAX_CHARS })}
        </div>
      )}
      {shownError !== undefined && (
        <div className="field-error" id={errorId}>
          {shownError}
        </div>
      )}
    </div>
  );
}
