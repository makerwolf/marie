import { useId, type ReactNode } from 'react';
import { parseDateText, isoToInput } from '../lib/dateInput';
import { useI18n } from '../i18n';
import { DatePicker } from './DatePicker';
import { FieldHead, isShown } from './FieldHead';

/**
 * A date typed as text in the Austrian way (`15.3.2026`, `15.03.26`, `1503`), with the reading shown at once: "Sunday,
 * 15 March 2026" or why it cannot be read. On leaving the field a readable date is written in full (`15.03.2026`).
 * A button in the field opens a calendar (`DatePicker`) for whoever would rather choose the day; a field that is only read has none.
 * The value is the text; `parseDateText(text)` gives the ISO date for the server. One component for every date of the app.
 */
const shownErrorless = (error: string | undefined, problem: string | undefined): boolean => error === undefined && problem === undefined;

export function DateField({
  label,
  text,
  onTextChange,
  hint,
  error,
  required = false,
  readOnly = false,
  mark,
  info,
  min,
  max,
  name,
  id: idProp,
  onPick,
}: {
  label: ReactNode;
  text: string;
  onTextChange: (text: string) => void;
  hint?: string;
  /** An error from elsewhere (the server, a rule between fields); the reading of the text itself is checked here. */
  error?: string | undefined;
  required?: boolean;
  readOnly?: boolean;
  /** The mark of a proposal (ADR-0030): beside the label, part of the description of the input. */
  mark?: ReactNode;
  /** An explanation behind an "i" beside the label (see `Field`). */
  info?: ReactNode;
  /** ISO dates: the reading is refused outside them, with the range named. */
  min?: string;
  max?: string;
  name?: string;
  /** A fixed id, for a place that links to the field (the validation panel). */
  id?: string;
  /** A day chosen in the calendar (after `onTextChange`), for a form that takes a typed date over only when the field is left. */
  onPick?: (iso: string) => void;
}) {
  const { t, date } = useI18n();
  const generated = useId();
  const id = idProp ?? generated;
  const parsed = parseDateText(text);
  let problem: string | undefined;
  if (parsed.ok) {
    if ((min !== undefined && parsed.iso < min) || (max !== undefined && parsed.iso > max)) {
      problem = t('date.error.range', { from: min === undefined ? '…' : date(min), until: max === undefined ? '…' : date(max) });
    }
  } else if (parsed.code !== 'empty') {
    problem = parsed.code === 'impossible' ? t('date.error.impossible') : t('date.error.invalid');
  }
  const shownError = error ?? problem;
  // The reading is shown only while the typed text is not yet the normal form (a short or ambiguous entry); the format lives in
  // the placeholder and in the help overlay, so a finished date carries no helper sentence.
  const showReading = parsed.ok && shownErrorless(error, problem) && text !== isoToInput(parsed.iso);
  const describedBy = [isShown(mark) ? `${id}-mark` : undefined, isShown(info) ? `${id}-info` : undefined, hint === undefined ? undefined : `${id}-hint`, showReading ? `${id}-reading` : undefined, shownError === undefined ? undefined : `${id}-error`].filter(Boolean).join(' ');
  const input = (
    <input
      id={id}
      className="input"
      type="text"
      inputMode="numeric"
      autoComplete="off"
      spellCheck={false}
      placeholder={t('date.placeholder')}
      value={text}
      readOnly={readOnly}
      {...(name !== undefined && { name })}
      {...(shownError !== undefined && { 'aria-invalid': true })}
      aria-describedby={describedBy}
      aria-required={required}
      onChange={(event) => onTextChange(event.target.value)}
      onBlur={() => {
        const result = parseDateText(text);
        if (result.ok && text !== isoToInput(result.iso)) onTextChange(isoToInput(result.iso));
      }}
    />
  );
  return (
    <div className="field">
      <FieldHead htmlFor={id} label={label} info={info} infoId={`${id}-info`} mark={mark} markId={`${id}-mark`} />
      {!readOnly ? (
        <DatePicker
          about={label}
          iso={parsed.ok ? parsed.iso : undefined}
          min={min}
          max={max}
          onPick={(iso) => {
            onTextChange(isoToInput(iso));
            onPick?.(iso);
          }}
        >
          {input}
        </DatePicker>
      ) : (
        input
      )}
      {hint !== undefined && (
        <div className="hint" id={`${id}-hint`}>
          {hint}
        </div>
      )}
      <div className="hint hint-float" id={`${id}-reading`} aria-live="polite">
        {showReading && parsed.ok ? <span>{t('date.reads', { date: date(parsed.iso, 'full') })}</span> : ''}
      </div>
      {shownError !== undefined && (
        <div className="field-error" id={`${id}-error`}>
          {shownError}
        </div>
      )}
    </div>
  );
}
