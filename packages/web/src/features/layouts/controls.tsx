import { useEffect, useState, type ReactNode } from 'react';
import { Field } from '../../ui/Field';
import styles from './Layouts.module.css';

/** A number typed in a field. What is typed stays as typed; a value that is a number goes to the layout, and the server's check says if it is in range. */
export function NumberInput({ label, value, onChange, min, max, step = 1, disabled, error, hint }: { label: string; value: number; onChange: (value: number) => void; min?: number; max?: number; step?: number; disabled?: boolean; error?: string | undefined; hint?: ReactNode }) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    if (Number(text.replace(',', '.')) !== value) setText(String(value));
    // Only when the layout's value changes (another version, discard): not on every key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <Field label={label} error={error} hint={hint}>
      {(aria) => (
        <input
          className="input"
          type="number"
          inputMode="decimal"
          step={step}
          {...(min !== undefined && { min })}
          {...(max !== undefined && { max })}
          {...aria}
          value={text}
          disabled={disabled}
          onChange={(event) => {
            setText(event.target.value);
            const parsed = Number(event.target.value.replace(',', '.'));
            if (event.target.value.trim() !== '' && Number.isFinite(parsed)) onChange(parsed);
          }}
          onBlur={() => setText(String(value))}
        />
      )}
    </Field>
  );
}

export interface Choice {
  readonly value: string;
  readonly label: string;
  /** Choices with the same group stand together under its name (a group of options in the select). */
  readonly group?: string;
}

export function SelectInput({ label, value, onChange, choices, disabled, error, hint }: { label: string; value: string; onChange: (value: string) => void; choices: readonly Choice[]; disabled?: boolean; error?: string | undefined; hint?: ReactNode }) {
  return (
    <Field label={label} error={error} hint={hint}>
      {(aria) => (
        <select className="select" {...aria} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
          {choices
            .filter((choice) => choice.group === undefined)
            .map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          {[...new Set(choices.map((choice) => choice.group).filter((group): group is string => group !== undefined))].map((group) => (
            <optgroup key={group} label={group}>
              {choices
                .filter((choice) => choice.group === group)
                .map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
      )}
    </Field>
  );
}

export function CheckInput({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

/** A button with a short visible sign and the full action as its name. */
export function SignButton({ sign, label, onClick, disabled }: { sign: string; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className={`btn btn-sm ${styles['sign']}`} disabled={disabled} onClick={onClick}>
      <span aria-hidden="true">{sign}</span>
      <span className="visually-hidden">{label}</span>
    </button>
  );
}

/** One group of the panel: a heading and what belongs to it. */
export function Group({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className={`card stack ${styles['group']}`} aria-labelledby={id}>
      <h3 id={id} className="h3" tabIndex={-1}>
        {title}
      </h3>
      {children}
    </section>
  );
}
