import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useI18n } from '../../i18n';
import styles from './Asset.module.css';
import type { SplitProblem } from './privateSplit';
import { LINE_DESCRIPTION_MAX } from './reviewForm';

export interface PrivateSplitProps {
  readonly number: number;
  /** The lines are being calculated: the split would take an old result. */
  readonly pending: boolean;
  /** Splits, or says why not; on success the caller takes the focus to the new line. */
  readonly onSplit: (amount: string, description: string) => SplitProblem | 'pending' | null;
}

/** The action of a line "Privaten Teil abspalten" with its two small fields (`privateSplit.ts` does the work). */
export function PrivateSplit({ number, pending, onSplit }: PrivateSplitProps) {
  const { t } = useI18n();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<SplitProblem | 'pending' | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const returnFocus = useRef(false);

  useEffect(() => {
    if (open) field.current?.focus();
    else if (returnFocus.current) trigger.current?.focus();
    returnFocus.current = false;
  }, [open]);

  const close = (focusTrigger: boolean): void => {
    returnFocus.current = focusTrigger;
    setOpen(false);
    setAmount('');
    setName('');
    setProblem(null);
  };
  const confirm = (): void => {
    const found = pending ? 'pending' : onSplit(amount, name);
    if (found === null) close(false);
    else {
      setProblem(found);
      field.current?.focus();
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    // Ctrl or Cmd with Enter stays the shortcut of the page.
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      confirm();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  };

  if (!open) {
    return (
      <button ref={trigger} type="button" className="btn btn-sm" onClick={() => setOpen(true)}>
        {t('privateShare.split.open')}
      </button>
    );
  }
  return (
    <fieldset className={styles['fields']} aria-label={t('privateShare.split.group', { number })}>
      <div className="field">
        <label htmlFor={`${id}-amount`}>{t('privateShare.split.amount')}</label>
        <input
          ref={field}
          id={`${id}-amount`}
          className="input num"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          placeholder="0,00"
          value={amount}
          onChange={(event) => {
            setAmount(event.target.value);
            setProblem(null);
          }}
          onKeyDown={onKeyDown}
          {...(problem !== null && { 'aria-invalid': true, 'aria-describedby': `${id}-error` })}
        />
        {problem !== null && (
          <div className="field-error" id={`${id}-error`} role="alert">
            {t(`privateShare.split.error.${problem}`)}
          </div>
        )}
      </div>
      <div className="field">
        <label htmlFor={`${id}-name`}>{t('privateShare.split.name')}</label>
        <input id={`${id}-name`} className="input" autoComplete="off" maxLength={LINE_DESCRIPTION_MAX} placeholder={t('privateShare.split.defaultName')} value={name} onChange={(event) => setName(event.target.value)} onKeyDown={onKeyDown} />
      </div>
      <div className="cluster">
        <button type="button" className="btn btn-sm" onClick={confirm}>
          {t('privateShare.split.confirm')}
        </button>
        <button type="button" className="btn btn-sm btn-quiet" onClick={() => close(true)}>
          {t('privateShare.split.cancel')}
        </button>
      </div>
    </fieldset>
  );
}
