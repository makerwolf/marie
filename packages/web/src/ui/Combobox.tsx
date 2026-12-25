import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { FieldHead, isShown } from './FieldHead';
import { useI18n } from '../i18n';
import styles from './Combobox.module.css';

export interface ComboOption {
  readonly value: string;
  readonly label: string;
  /** Second line: a key, a number. Also searched. */
  readonly hint?: string;
  readonly keywords?: string;
}

const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Every word of the query must be found in the label, hint or keywords; letters and accents folded. Keeps the order of the options. */
export function filterOptions(options: readonly ComboOption[], query: string): readonly ComboOption[] {
  const words = fold(query).split(/\s+/u).filter(Boolean);
  if (words.length === 0) return options;
  return options.filter((option) => {
    const haystack = fold(`${option.label} ${option.hint ?? ''} ${option.keywords ?? ''}`);
    return words.every((word) => haystack.includes(word));
  });
}

/**
 * A searchable choice (the category of a line). The ARIA combobox with a listbox: type to narrow, arrow keys move, Enter
 * chooses, Escape closes, an empty field clears the choice. Tab leaves the field without choosing what was only highlighted:
 * what is shown in the field is always what is stored. Enter chooses only an option that is shown: while the options are
 * still loading, or when nothing matches, it keeps the typed text and the open list, so a fast typist loses nothing and
 * chooses once the options are there.
 */
export function Combobox({
  label,
  options,
  value,
  onChange,
  error,
  hint,
  disabled = false,
  placeholder,
  describedBy,
  mark,
  info,
  loading = false,
  inputRef,
}: {
  label: string;
  options: readonly ComboOption[];
  value: string | null;
  onChange: (value: string | null) => void;
  error?: string | undefined;
  hint?: string;
  disabled?: boolean;
  placeholder?: string;
  describedBy?: string;
  /** The mark of a proposal and the explanation behind an "i", in the row of the label (see `Field`). */
  mark?: ReactNode;
  info?: ReactNode;
  /** The options are still being fetched: the list says so, and nothing can be chosen yet. */
  loading?: boolean;
  /** The text field, for a caller that moves the focus to it. */
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  const { t } = useI18n();
  const id = useId();
  const listId = `${id}-list`;
  const own = useRef<HTMLInputElement>(null);
  const input = inputRef ?? own;
  const selected = options.find((option) => option.value === value);
  const [query, setQuery] = useState<string | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const results = useMemo(() => (query === undefined ? options : filterOptions(options, query)), [options, query]);
  const shown = query ?? selected?.label ?? '';
  // The highlighted option, kept inside the results: they change while the person types and when the options arrive.
  const current = results.length === 0 ? -1 : Math.min(active, results.length - 1);

  useEffect(() => setActive(0), [query]);

  const choose = (option: ComboOption | undefined): void => {
    if (option !== undefined) onChange(option.value);
    setQuery(undefined);
    setOpen(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) setOpen(true);
      else setActive(Math.min(current + 1, Math.max(results.length - 1, 0)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(Math.max(current - 1, 0));
    } else if (event.key === 'Enter' && open) {
      event.preventDefault();
      if (current >= 0) choose(results[current]);
    } else if (event.key === 'Escape' && open) {
      // Closes the list only; the page's own Escape handling must not see it.
      event.preventDefault();
      event.stopPropagation();
      setQuery(undefined);
      setOpen(false);
    }
  };

  const activeId = open && current >= 0 ? `${id}-option-${current}` : undefined;
  return (
    <div className="field">
      <FieldHead htmlFor={id} label={label} mark={mark} markId={`${id}-mark`} info={info} infoId={`${id}-info`} />
      <div className={styles['wrap']}>
        <input
          ref={input}
          id={id}
          className="input"
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          placeholder={placeholder}
          value={shown}
          {...(activeId !== undefined && { 'aria-activedescendant': activeId })}
          {...(error !== undefined && { 'aria-invalid': true })}
          {...((describedBy !== undefined || error !== undefined || hint !== undefined || isShown(mark) || isShown(info)) && { 'aria-describedby': [describedBy, isShown(mark) ? `${id}-mark` : undefined, isShown(info) ? `${id}-info` : undefined, hint !== undefined ? `${id}-hint` : undefined, error !== undefined ? `${id}-error` : undefined].filter(Boolean).join(' ') })}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
          onFocus={(event) => event.target.select()}
          onClick={() => setOpen(true)}
          onKeyDown={onKeyDown}
          onBlur={() => {
            // An emptied field clears the choice; anything else that was typed but not chosen is dropped.
            if (query !== undefined && query.trim() === '' && value !== null) onChange(null);
            setQuery(undefined);
            setOpen(false);
          }}
        />
        {open && (
          <ul id={listId} role="listbox" aria-label={label} className={styles['list']} onMouseDown={(event) => event.preventDefault()}>
            {results.map((option, index) => (
              <li
                key={option.value}
                id={`${id}-option-${index}`}
                role="option"
                aria-selected={option.value === value}
                data-active={index === current}
                className={styles['option']}
                onMouseMove={() => setActive(index)}
                onClick={() => choose(option)}
              >
                <span>{option.label}</span>
                {option.hint !== undefined && option.hint !== '' && <span className={styles['hint']}>{option.hint}</span>}
              </li>
            ))}
            {results.length === 0 && (
              <li role="presentation" className={styles['empty']}>
                {loading ? t('combobox.loading') : t('combobox.empty')}
              </li>
            )}
          </ul>
        )}
      </div>
      <div className="visually-hidden" role="status">
        {open ? (results.length === 0 ? (loading ? t('combobox.loading') : t('combobox.empty')) : t('combobox.count', { count: results.length })) : ''}
      </div>
      {hint !== undefined && (
        <div className="hint" id={`${id}-hint`}>
          {hint}
        </div>
      )}
      {error !== undefined && (
        <div className="field-error" id={`${id}-error`}>
          {error}
        </div>
      )}
    </div>
  );
}
