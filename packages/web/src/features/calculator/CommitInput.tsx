import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { Field } from '../../ui/Field';
import { useUnsaved } from './model';

export type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

/**
 * A field that saves when a person leaves it or presses Enter. What was typed stays until it is saved: a number that cannot be read, or a save that failed, is never replaced by
 * the old value behind the person's back.
 */
export function CommitInput<T>({
  label,
  value,
  parse,
  onCommit,
  hint,
  missing,
  disabled = false,
  numeric = false,
  id,
}: {
  label: ReactNode;
  /** The stored value as text. */
  value: string;
  parse: (text: string) => Parsed<T>;
  /** True: it is stored. */
  onCommit: (value: T) => Promise<boolean>;
  hint?: ReactNode;
  /** What is said while the field is empty and must not stay so. */
  missing?: string | undefined;
  disabled?: boolean;
  numeric?: boolean;
  id?: string;
}) {
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const text = draft ?? value;
  useUnsaved(draft !== undefined && draft !== value);

  const commit = async (): Promise<void> => {
    if (draft === undefined) return;
    if (draft.trim() === value) {
      setDraft(undefined);
      setError(undefined);
      return;
    }
    const parsed = parse(draft);
    setError(parsed.ok ? undefined : parsed.error);
    if (parsed.ok && (await onCommit(parsed.value))) setDraft((now) => (now === draft ? undefined : now));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    void commit();
  };
  return (
    <Field {...(id !== undefined && { id })} label={label} hint={hint} error={error ?? (text.trim() === '' ? missing : undefined)}>
      {(aria) => (
        <input
          className={numeric ? 'input num' : 'input'}
          {...aria}
          value={text}
          disabled={disabled}
          autoComplete="off"
          {...(numeric && { inputMode: 'decimal' as const })}
          onChange={(event) => {
            setDraft(event.target.value);
            setError(undefined);
          }}
          onBlur={() => void commit()}
          onKeyDown={onKeyDown}
        />
      )}
    </Field>
  );
}
