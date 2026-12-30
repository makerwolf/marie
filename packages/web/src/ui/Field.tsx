import { useId, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { useI18n } from '../i18n';
import { FieldHead, isShown } from './FieldHead';
import { Icon } from './Icon';

interface FieldFrameProps {
  /** Only where something else has to find the control (the way from a warning to its field). */
  readonly id?: string;
  readonly label: ReactNode;
  readonly hint?: ReactNode;
  readonly error?: string | undefined;
  /** Something that qualifies the value (the mark of a proposal): shown beside the label and part of the description of the control. */
  readonly mark?: ReactNode;
  /** An explanation behind an "i" beside the label, for what nobody needs to read every time. `hint` stands under the control all the time. */
  readonly info?: ReactNode;
  readonly children: (aria: { id: string; 'aria-describedby': string | undefined; 'aria-invalid': true | undefined }) => ReactNode;
}

/** Label, hint and error of one control, wired together: the label is a real `label`, hint and error are in `aria-describedby`. */
export function Field({ id: givenId, label, hint, error, mark, info, children }: FieldFrameProps) {
  const ownId = useId();
  const id = givenId ?? ownId;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const markId = `${id}-mark`;
  const infoId = `${id}-info`;
  const describedBy = [isShown(mark) ? markId : undefined, isShown(info) ? infoId : undefined, hint !== undefined && hint !== null ? hintId : undefined, error !== undefined ? errorId : undefined].filter(Boolean).join(' ');
  return (
    <div className="field">
      <FieldHead htmlFor={id} label={label} info={info} infoId={infoId} mark={mark} markId={markId} />
      {children({ id, 'aria-describedby': describedBy === '' ? undefined : describedBy, 'aria-invalid': error === undefined ? undefined : true })}
      {hint !== undefined && hint !== null && (
        <div className="hint" id={hintId}>
          {hint}
        </div>
      )}
      {error !== undefined && (
        <div className="field-error" id={errorId}>
          {error}
        </div>
      )}
    </div>
  );
}

type TextFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'className'> & {
  readonly label: ReactNode;
  readonly hint?: ReactNode;
  readonly error?: string | undefined;
  readonly mark?: ReactNode;
  readonly info?: ReactNode;
};

export function TextField({ label, hint, error, mark, info, ...input }: TextFieldProps) {
  return (
    <Field label={label} hint={hint} error={error} mark={mark} info={info}>
      {(aria) => <input className="input" {...aria} {...input} />}
    </Field>
  );
}

/** A password with a button that shows it. The button says what it does and whether it is on. */
export function PasswordField({ label, hint, error, ...input }: Omit<TextFieldProps, 'type'>) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  return (
    <Field label={label} hint={hint} error={error}>
      {(aria) => (
        <div className="input-with-button">
          <input className="input" {...aria} {...input} type={visible ? 'text' : 'password'} spellCheck={false} autoCapitalize="none" />
          <button type="button" className="btn btn-quiet" aria-pressed={visible} onClick={() => setVisible((value) => !value)}>
            <Icon name={visible ? 'eyeOff' : 'eye'} />
            <span>{visible ? t('field.password.hide') : t('field.password.show')}</span>
          </button>
        </div>
      )}
    </Field>
  );
}

/**
 * The account's e-mail address for password managers, in a form without a visible e-mail field. Without it a password
 * manager takes the first text field (the code) for the user name and fills the address there.
 */
export function UsernameHint({ email }: { email: string }) {
  return <input type="email" name="username" autoComplete="username" value={email} readOnly tabIndex={-1} aria-hidden="true" className="visually-hidden" />;
}

/**
 * The 6-digit code of the authenticator app, or a recovery code. `inputMode` stays text because a recovery code has
 * letters; the browser still offers the one-time-code autofill.
 */
export function CodeField({ label, hint, error, recovery = false, ...input }: Omit<TextFieldProps, 'type' | 'inputMode'> & { recovery?: boolean }) {
  return (
    <TextField
      label={label}
      hint={hint}
      error={error}
      autoComplete="one-time-code"
      autoCapitalize="none"
      spellCheck={false}
      {...(recovery ? {} : { inputMode: 'numeric' as const, pattern: '[0-9 ]*', maxLength: 7 })}
      {...input}
    />
  );
}
