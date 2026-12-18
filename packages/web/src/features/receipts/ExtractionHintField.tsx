import { useQuery } from '@tanstack/react-query';
import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Field } from '../../ui/Field';
import styles from '../../ui/Combobox.module.css';
import { useFloatingList } from '../../ui/useFloatingList';

/** Case, accents and "ß" folded: "Müll" is found by "mull", "Straße" by "strasse". */
const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ß', 'ss');

/** The hints used before that contain what is typed (every word of it), in the order given (most used first). */
export function filterHints(hints: readonly string[], typed: string): readonly string[] {
  const words = fold(typed).split(/\s+/u).filter(Boolean);
  const found = words.length === 0 ? hints : hints.filter((hint) => words.every((word) => fold(hint).includes(word)));
  // A list that offers only what the field already says is no help.
  return found.length === 1 && found[0] === typed.trim() ? [] : found;
}

/**
 * The hint of the person for the Belegerkennung (what kind of document this is): one short line, at most 200 characters; it helps the model choose the
 * category and is never booked. A text field with suggestions: the hints receipts of the organization hold already, most used first, narrowed while
 * typing. Arrow keys move, Enter or a click takes the highlighted one (Enter with none highlighted does what it does in any field), Escape closes the
 * list only. Free text stays free; without hints, or when they cannot be loaded, it is a plain field.
 */
export function ExtractionHintField({
  value,
  onChange,
  label,
  help,
  testId,
  readOnly = false,
  autoFocus = false,
  onEnter,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  help: string;
  testId?: string;
  readOnly?: boolean;
  autoFocus?: boolean;
  /** Enter with no suggestion highlighted, for a field that stands in no form (a dialog with its own confirm button): it confirms as the button would. */
  onEnter?: () => void;
}) {
  const { t } = useI18n();
  const used = useQuery({ ...commandQuery('receipt.extraction_hints', {}, 0), refetchOnMount: 'always' });
  const hints = useMemo(() => (used.data?.hints ?? []).map((hint) => hint.text), [used.data]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const results = useMemo(() => filterHints(hints, value), [hints, value]);
  const shown = open && !readOnly && results.length > 0;
  // The list hangs over the edge of a dialog instead of making its body scroll.
  const wrapRef = useRef<HTMLDivElement>(null);
  const floating = useFloatingList(wrapRef, shown);
  const current = shown ? Math.min(active, results.length - 1) : -1;

  const choose = (text: string | undefined): void => {
    if (text !== undefined) onChange(text);
    setOpen(false);
    setActive(-1);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (readOnly) return;
    if (event.key === 'ArrowDown') {
      if (results.length === 0) return;
      event.preventDefault();
      if (!shown) setOpen(true);
      else setActive(Math.min(current + 1, results.length - 1));
    } else if (event.key === 'ArrowUp' && shown) {
      event.preventDefault();
      setActive(Math.max(current - 1, -1));
    } else if (event.key === 'Enter' && shown && current >= 0) {
      event.preventDefault();
      choose(results[current]);
    } else if (event.key === 'Enter' && onEnter !== undefined && !event.nativeEvent.isComposing) {
      event.preventDefault();
      setOpen(false);
      onEnter();
    } else if (event.key === 'Escape' && shown) {
      // Closes the list only: a dialog around the field must not close with it.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      setActive(-1);
    }
  };

  return (
    <div style={{ maxWidth: '52rem' }}>
      <Field label={label} hint={help}>
        {(aria) => {
          const listId = `${aria.id}-list`;
          return (
            <div className={styles['wrap']} ref={wrapRef}>
              <input
                className="input"
                {...aria}
                type="text"
                role="combobox"
                aria-expanded={shown}
                aria-controls={listId}
                aria-autocomplete="list"
                {...(current >= 0 && { 'aria-activedescendant': `${aria.id}-option-${current}` })}
                value={value}
                onChange={(event) => {
                  onChange(event.target.value);
                  setOpen(true);
                  setActive(-1);
                }}
                onFocus={() => {
                  setOpen(true);
                  void used.refetch();
                }}
                onClick={() => setOpen(true)}
                onBlur={() => {
                  setOpen(false);
                  setActive(-1);
                }}
                onKeyDown={onKeyDown}
                maxLength={200}
                autoComplete="off"
                readOnly={readOnly}
                autoFocus={autoFocus}
                name="extractionHint"
                data-testid={testId}
              />
              {shown && (
                <ul id={listId} role="listbox" aria-label={t('receipts.hint.used')} className={styles['list']} {...(floating !== null && { style: floating })} onMouseDown={(event) => event.preventDefault()}>
                  {results.map((text, index) => (
                    <li key={text} id={`${aria.id}-option-${index}`} role="option" aria-selected={index === current} data-active={index === current} className={styles['option']} onMouseMove={() => setActive(index)} onClick={() => choose(text)}>
                      <span>{text}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        }}
      </Field>
    </div>
  );
}
