import { useId } from 'react';
import { useI18n } from '../../i18n';
import { parsePercentText } from '../../lib/moneyInput';
import { TextField } from '../../ui/Field';
import styles from './Asset.module.css';
import { splitShare } from './privateShareModel';
import type { Derived, LineForm } from './reviewForm';

type DerivedLine = Derived['lines'][number];

export interface PrivateShareFieldsProps {
  readonly index: number;
  readonly line: LineForm;
  readonly result: DerivedLine | undefined;
  readonly currency: string;
  /** The receipt cannot be changed: a share that is set is shown as text, nothing is offered. */
  readonly disabled: boolean;
  readonly error: (field: string) => string | undefined;
  readonly onChange: (change: Partial<LineForm>) => void;
}

/**
 * The private share of one expense line (ADR-0051 section 3): a switch, and when it is on the percentage, how it was determined, and
 * what follows for the books in figures (display only: the server splits the line when the receipt is booked). A default share of a
 * category would only fill `line.privateShare`; nothing here depends on where the value came from.
 */
export function PrivateShareFields({ index, line, result, currency, disabled, error, onChange }: PrivateShareFieldsProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const id = useId();
  const share = line.privateShare;
  const parsed = share === null ? undefined : parsePercentText(share.percent);
  const bp = parsed?.ok === true ? parsed.basisPoints : undefined;
  const complete = result !== undefined && result.complete && result.net !== null && result.tax !== null && result.gross !== null;
  const split = bp !== undefined && complete ? splitShare(result.net as number, result.tax as number, bp) : undefined;
  const refusal = error('privateShare');
  const hasAsset = line.asset !== null;

  if (disabled) {
    if (share === null) return null;
    return (
      <div className={styles['asset']} data-testid="private-share-line">
        <p>
          <strong>{t('privateShare.readonly', { percent: share.percent })}</strong>
          {share.note.trim() !== '' && <> · {t('privateShare.readonly.note', { note: share.note })}</>}
        </p>
        {split !== undefined && <PrivateShareEffect split={split} currency={currency} />}
      </div>
    );
  }

  return (
    <div className={styles['asset']} data-testid="private-share-line">
      <label className={styles['toggle']}>
        <input
          type="checkbox"
          checked={share !== null}
          disabled={hasAsset && share === null}
          aria-describedby={`${id}-hint`}
          onChange={(event) => onChange({ privateShare: event.target.checked ? { percent: '', note: '' } : null })}
        />
        <span>{t('privateShare.toggle')}</span>
      </label>
      <p className="hint" id={`${id}-hint`}>
        {hasAsset && share === null ? t('privateShare.blockedByAsset') : t('privateShare.toggle.hint')}
      </p>
      {refusal !== undefined && (
        <p className="field-error" role="alert" data-testid="private-share-refusal">
          {refusal}
        </p>
      )}
      {share !== null && (
        <>
          <fieldset className={styles['fields']} aria-label={t('privateShare.group', { number: index + 1 })}>
            <TextField
              label={t('privateShare.percent')}
              value={share.percent}
              onChange={(event) => onChange({ privateShare: { ...share, percent: event.target.value } })}
              error={parsed !== undefined && !parsed.ok && share.percent.trim() !== '' ? t(`privateShare.error.${parsed.code}` as 'privateShare.error.invalid') : undefined}
              hint={t('privateShare.percent.hint')}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              name={`private-share-percent-${index}`}
              style={{ maxWidth: '10rem' }}
            />
            <TextField
              label={t('privateShare.note')}
              value={share.note}
              onChange={(event) => onChange({ privateShare: { ...share, note: event.target.value } })}
              hint={t('privateShare.note.hint')}
              autoComplete="off"
              maxLength={200}
              name={`private-share-note-${index}`}
            />
          </fieldset>
          {split !== undefined && bp !== undefined && <PrivateShareEffect split={split} currency={currency} all={bp === 10_000} />}
          <p className="hint">{t('privateShare.effect.hint')}</p>
        </>
      )}
    </div>
  );
}

function PrivateShareEffect({ split, currency, all = false }: { split: ReturnType<typeof splitShare>; currency: string; all?: boolean }) {
  const { t, money } = useI18n();
  return (
    <div aria-live="polite" data-testid="private-share-effect">
      <p>
        {all
          ? t('privateShare.effect.allPrivate')
          : t('privateShare.effect.business', { net: money(split.businessNet, currency), tax: money(split.businessTax, currency) })}
      </p>
      <p>{t('privateShare.effect.private', { amount: money(split.privateGross, currency) })}</p>
      {all && <p className="hint">{t('privateShare.effect.noCategory')}</p>}
    </div>
  );
}
