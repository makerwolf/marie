import { useEffect, useId, useRef } from 'react';
import { useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { parseMoneyText } from '../../lib/moneyInput';
import { Combobox, type ComboOption } from '../../ui/Combobox';
import styles from './Amounts.module.css';
import { carriesNoTax, differenceCodeFor, newDifference, rememberCategory, rememberedCategory, type DifferenceForm } from './paymentDifferenceModel';
import { taxCodeLabel, taxCodeLabelOf, type TaxCodeInfo } from './taxCodes';

/** Above this share of the document's gross total a difference is more than a small one. */
const LARGE_SHARE = 0.1;

export interface PaymentDifferenceProps {
  readonly value: DifferenceForm | null;
  readonly onChange: (value: DifferenceForm | null) => void;
  /** The gross total of the document as the server calculates it; null until there are lines. */
  readonly gross: number | null;
  readonly accounts: readonly { readonly id: string; readonly key: string; readonly name: string; readonly defaultTaxCode: string | null }[];
  readonly accountsLoading: boolean;
  readonly taxCodes: readonly TaxCodeInfo[];
  readonly labelCodes: readonly TaxCodeInfo[];
  readonly currency: string;
  readonly readOnly: boolean;
  /** A difference may be entered on this receipt (`differenceAllowed`); a stored one is shown either way, so that it can be removed. */
  readonly allowed: boolean;
  readonly error: string | undefined;
  readonly warning: string | undefined;
  /** A new number: the paid amount takes the focus (the block was opened from elsewhere). */
  readonly focusKey: number;
}

/** "Zahlung weicht vom Beleg ab": what was really paid, under the lines of the document; in a booked receipt one line of text. */
export function PaymentDifference(props: PaymentDifferenceProps) {
  const i18n = useI18n();
  const { t, money } = i18n;
  const organizationId = useSession().organization.id;
  const { value, onChange, gross, accounts, taxCodes, currency, readOnly, focusKey } = props;
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const opened = useRef(false);

  // A block opened on this page takes the category last chosen for a difference and a tax code without tax, once both lists are there.
  useEffect(() => {
    if (value?.preselect !== true || props.accountsLoading || taxCodes.length === 0) return;
    const remembered = accounts.find((account) => account.id === rememberedCategory(organizationId));
    const accountId = value.accountId ?? remembered?.id ?? null;
    const account = accounts.find((candidate) => candidate.id === accountId);
    onChange({ ...value, accountId, taxCodeKey: value.taxCodeKey ?? differenceCodeFor(taxCodes, account?.defaultTaxCode), preselect: false });
  }, [value, props.accountsLoading, accounts, taxCodes, organizationId, onChange]);

  // Opened from the button here, from the payment card, the booking dialog or the address: the keyboard goes to the paid amount.
  // A timeout, because a dialog that closes meanwhile gives the focus back to its opener.
  const wanted = useRef(0);
  useEffect(() => {
    if (focusKey === wanted.current && !opened.current) return;
    wanted.current = focusKey;
    opened.current = false;
    const timer = setTimeout(() => field.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [focusKey, value === null]);

  const parsed = value === null ? undefined : parseMoneyText(value.paid);
  const paid = parsed?.ok === true ? parsed.minor : null;
  const difference = paid === null || gross === null ? null : paid - gross;
  const effect =
    difference === null ? undefined : difference === 0 ? t('payDiff.equal') : t(difference > 0 ? 'payDiff.more' : 'payDiff.less', { amount: money(Math.abs(difference), currency) });
  const account = accounts.find((candidate) => candidate.id === value?.accountId);

  if (readOnly) {
    if (value === null || difference === null) return null;
    return (
      <div data-testid="payment-difference">
        <p data-testid="paid-total">
          <strong>{t('payDiff.paidTotal', { amount: money(paid ?? 0, currency) })}</strong>
        </p>
        <p className="hint">{account === undefined ? t('payDiff.line', { effect: effect ?? '' }) : t('payDiff.lineCategory', { effect: effect ?? '', category: account.name })}</p>
      </div>
    );
  }

  if (value === null) {
    if (!props.allowed) return null;
    return (
      <div>
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          onClick={() => {
            opened.current = true;
            onChange(newDifference(''));
          }}
          data-testid="payment-difference-open"
        >
          {t('payDiff.open')}
        </button>
      </div>
    );
  }

  const fitting = taxCodes.filter(carriesNoTax);
  const code = value.taxCodeKey;
  const stray = code !== null && !fitting.some((candidate) => candidate.key === code);
  const paidError = parsed !== undefined && !parsed.ok && parsed.code !== 'empty' ? t(parsed.code === 'ambiguous' ? 'amounts.error.ambiguousAmount' : 'amounts.error.invalidAmount') : undefined;
  const options: ComboOption[] = accounts.map((entry) => ({ value: entry.id, label: entry.name, keywords: entry.key }));

  return (
    <fieldset className={styles['line']} data-testid="payment-difference">
      <legend className={styles['lineTitle']}>{t('payDiff.title')}</legend>
      {props.error !== undefined && (
        <p className="field-error" role="alert">
          {props.error}
        </p>
      )}
      {props.warning !== undefined && <p className={styles['warn']}>{props.warning}</p>}
      <div className={styles['lineGrid']}>
        <div className="field">
          <label htmlFor={`${id}-paid`}>{t('payDiff.paid')}</label>
          <input
            ref={field}
            id={`${id}-paid`}
            className="input num"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            placeholder="0,00"
            value={value.paid}
            onChange={(event) => onChange({ ...value, paid: event.target.value })}
            aria-describedby={`${id}-effect`}
            {...(paidError !== undefined && { 'aria-invalid': true })}
          />
          <div id={`${id}-effect`} role="status">
            {paidError !== undefined ? <span className="field-error">{paidError}</span> : <span data-testid="difference-effect">{effect}</span>}
          </div>
        </div>
        <div>
          <Combobox
            label={t('payDiff.category')}
            options={options}
            loading={props.accountsLoading}
            value={value.accountId}
            onChange={(accountId) => {
              rememberCategory(organizationId, accountId);
              const chosen = accounts.find((candidate) => candidate.id === accountId);
              const taxCodeKey = chosen?.defaultTaxCode != null && fitting.some((candidate) => candidate.key === chosen.defaultTaxCode) ? chosen.defaultTaxCode : (value.taxCodeKey ?? differenceCodeFor(taxCodes, null));
              onChange({ ...value, accountId, taxCodeKey });
            }}
            placeholder={t('amounts.category.placeholder')}
          />
        </div>
        {(fitting.length > 1 || stray) && (
          <div className="field">
            <label htmlFor={`${id}-code`}>{t('amounts.taxCode')}</label>
            <select id={`${id}-code`} className="select" value={code ?? ''} onChange={(event) => onChange({ ...value, taxCodeKey: event.target.value === '' ? null : event.target.value })}>
              <option value="">{t('amounts.taxCode.none')}</option>
              {stray && <option value={code}>{taxCodeLabelOf(i18n, props.labelCodes, code)}</option>}
              {fitting.map((entry) => (
                <option key={entry.key} value={entry.key}>
                  {taxCodeLabel(i18n, entry)}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {difference !== null && difference > 0 && gross !== null && difference > Math.abs(gross) * LARGE_SHARE && (
        <p className="hint" data-testid="difference-large">
          {t('payDiff.large')}
        </p>
      )}
      {difference !== null && difference < 0 && (
        <p className="hint" data-testid="difference-negative">
          {t('payDiff.negative')}
        </p>
      )}
      {paid !== null && difference !== null && difference !== 0 && (
        <p data-testid="paid-total">
          <strong>{t('payDiff.paidTotal', { amount: money(paid, currency) })}</strong>
        </p>
      )}
      <div>
        <button type="button" className="btn btn-quiet btn-sm" onClick={() => onChange(null)} data-testid="payment-difference-remove">
          {t('payDiff.remove')}
        </button>
      </div>
    </fieldset>
  );
}
