import { useId, type DragEvent, type KeyboardEvent } from 'react';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import { localized } from '../contacts/model';
import { UNITS, type DocLine, type Row, type RowProblem, type Suggestion } from './model';
import styles from './Invoices.module.css';

export interface AccountOption {
  readonly id: string;
  readonly name: string;
}

/**
 * One position of the invoice as a row of the table, in the order the printed invoice has: description, quantity, unit, unit
 * price, tax, discount, amount. The amount is the server's answer to the last save, as text. The income category is not a
 * column: it has a default and sits behind "Einzelheiten", marked when a line uses another. Row actions (move, duplicate,
 * remove) are real buttons that show on hover and whenever the focus is in the row. Reorder by keyboard with Alt+arrows from any
 * field of the row, or by dragging the handle. On a phone each row is a card.
 */
export function LineEditor({
  row,
  index,
  count,
  computed,
  problems,
  unsaved,
  currency,
  priceMode,
  suggestion,
  accounts,
  disabled,
  onChange,
  onMove,
  onDuplicate,
  onRemove,
  dragging,
  onDragStart,
  onDrop,
}: {
  row: Row;
  index: number;
  count: number;
  /** What the server computed for this line at the last save; undefined while the row is not saved yet. */
  computed: DocLine | undefined;
  problems: readonly RowProblem[];
  /** The line has edits the server has not seen. */
  unsaved: boolean;
  currency: string;
  priceMode: 'net' | 'gross';
  suggestion: Suggestion | undefined;
  accounts: readonly AccountOption[];
  disabled: boolean;
  onChange: (patch: Partial<Row>) => void;
  onMove: (delta: -1 | 1) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  dragging: boolean;
  onDragStart: () => void;
  onDrop: () => void;
}) {
  const { t, money, percentBp, locale } = useI18n();
  const base = `line-${index}`;
  const number = index + 1;
  const errorId = useId();
  const has = (problem: RowProblem): boolean => problems.includes(problem);
  const defaultEntry = suggestion?.suggestions.find((entry) => entry.isDefault);
  const defaultCode = defaultEntry?.taxCodeKey;
  const defaultRate = suggestion?.allowedCodes.find((code) => code.key === defaultCode)?.rateBp;
  const codes = suggestion?.allowedCodes ?? [];

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      onMove(event.key === 'ArrowUp' ? -1 : 1);
    }
  };
  const dragProps = {
    onDragOver: (event: DragEvent) => event.preventDefault(),
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      onDrop();
    },
  };

  return (
    <tr className={styles['lineRow']} data-line-index={index} data-dragging={dragging} onKeyDown={onKeyDown} {...dragProps}>
      <td className={styles['posCell']} data-label={t('invoice.view.pos')}>
        <span
          className={styles['handle']}
          draggable={!disabled}
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = 'move';
            onDragStart();
          }}
          title={t('invoice.line.drag')}
          aria-hidden="true"
        >
          <Icon name="more" size={16} />
        </span>
        <span className={styles['posNumber']}>{number}</span>
        <span className="visually-hidden">{t('invoice.line.title', { number })}</span>
      </td>
      <td className={styles['descCell']} data-label={t('invoice.line.description')}>
        <label className="visually-hidden" htmlFor={`${base}-description`}>
          {t('invoice.line.description')}
        </label>
        <textarea
          id={`${base}-description`}
          className="input"
          rows={1}
          value={row.description}
          disabled={disabled}
          aria-invalid={has('description') ? true : undefined}
          aria-describedby={has('description') ? errorId : undefined}
          onChange={(event) => onChange({ description: event.target.value })}
        />
        {has('description') && (
          <div className="field-error" id={errorId}>
            {t('invoice.line.description.missing')}
          </div>
        )}
      </td>
      <td data-label={t('invoice.line.quantity')} className={styles['numCell']}>
        <label className="visually-hidden" htmlFor={`${base}-quantity`}>
          {t('invoice.line.quantity')}
        </label>
        <input id={`${base}-quantity`} className="input" inputMode="decimal" value={row.quantity} disabled={disabled} aria-invalid={has('quantity') ? true : undefined} onChange={(event) => onChange({ quantity: event.target.value })} />
        {has('quantity') && <div className="field-error">{t('invoice.line.quantity.invalid')}</div>}
      </td>
      <td data-label={t('invoice.line.unit')}>
        <label className="visually-hidden" htmlFor={`${base}-unit`}>
          {t('invoice.line.unit')}
        </label>
        <select id={`${base}-unit`} className="select" value={row.unit} disabled={disabled} onChange={(event) => onChange({ unit: event.target.value as Row['unit'] })}>
          {UNITS.map((unit) => (
            <option key={unit} value={unit}>
              {t(`invoice.unit.${unit}`)}
            </option>
          ))}
        </select>
      </td>
      <td data-label={t(priceMode === 'net' ? 'invoice.line.price.net' : 'invoice.line.price.gross')} className={styles['numCell']}>
        <label className="visually-hidden" htmlFor={`${base}-price`}>
          {t(priceMode === 'net' ? 'invoice.line.price.net' : 'invoice.line.price.gross')}
        </label>
        <input id={`${base}-price`} className="input" inputMode="decimal" value={row.price} disabled={disabled} aria-invalid={has('price') || has('priceAmbiguous') ? true : undefined} onChange={(event) => onChange({ price: event.target.value })} />
        {has('price') && <div className="field-error">{t('invoice.line.price.invalid')}</div>}
        {has('priceAmbiguous') && <div className="field-error">{t('invoice.line.price.ambiguous')}</div>}
      </td>
      <td data-label={t('invoice.line.taxCode')}>
        <label className="visually-hidden" htmlFor={`${base}-taxCode`}>
          {t('invoice.line.taxCode')}
        </label>
        <select id={`${base}-taxCode`} className="select" value={row.taxCodeKey} disabled={disabled} aria-invalid={has('taxCode') ? true : undefined} onChange={(event) => onChange({ taxCodeKey: event.target.value })}>
          <option value="">{defaultCode === undefined ? t('invoice.line.taxCode.choose') : t('invoice.line.taxCode.suggestedRate', { rate: defaultRate === undefined ? '' : percentBp(defaultRate) })}</option>
          {codes.map((code) => (
            <option key={code.key} value={code.key}>
              {localized(code.labels, locale) || code.key}
            </option>
          ))}
        </select>
        {has('taxCode') && <div className="field-error">{t('invoice.line.taxCode.required')}</div>}
      </td>
      <td data-label={t('invoice.line.discount')} className={styles['discountCell']}>
        <label className="visually-hidden" htmlFor={`${base}-discountMode`}>
          {t('invoice.line.discount')}
        </label>
        <div className={styles['discountPair']}>
          <select id={`${base}-discountMode`} className="select" value={row.discountMode} disabled={disabled} onChange={(event) => onChange({ discountMode: event.target.value as Row['discountMode'], discount: '' })}>
            <option value="none">{t('invoice.line.discount.none.short')}</option>
            <option value="percent">%</option>
            <option value="amount">{currency === 'EUR' ? '€' : currency}</option>
          </select>
          {row.discountMode !== 'none' && (
            <>
              <label className="visually-hidden" htmlFor={`${base}-discount`}>
                {t(row.discountMode === 'percent' ? 'invoice.line.discount.percentValue' : 'invoice.line.discount.amountValue')}
              </label>
              <input id={`${base}-discount`} className="input" inputMode="decimal" value={row.discount} disabled={disabled} aria-invalid={has('discount') ? true : undefined} onChange={(event) => onChange({ discount: event.target.value })} />
            </>
          )}
        </div>
        {has('discount') && <div className="field-error">{t('invoice.line.discount.invalid')}</div>}
      </td>
      <td data-label={t('invoice.line.amount')} className={styles['amountCell']}>
        <div data-testid={`line-result-${index}`} aria-live="polite">
          {computed === undefined || unsaved ? (
            <span className="muted">{t('invoice.line.result.pending')}</span>
          ) : (
            <>
              <span>{t('invoice.line.result.net', { net: money(computed.net, currency) })}</span>
              <span className="muted">{t('invoice.line.result.tax', { tax: money(computed.tax, currency), rate: percentBp(computed.rateBp) })}</span>
              <span className="muted">{t('invoice.line.result.gross', { gross: money(computed.gross, currency) })}</span>
            </>
          )}
        </div>
      </td>
      <td className={styles['actionsCell']} data-label={t('invoice.line.actions')}>
        <div className={styles['rowActions']}>
          <button type="button" className="btn btn-sm btn-quiet" disabled={disabled || index === 0} onClick={() => onMove(-1)} aria-label={t('invoice.line.up', { number })}>
            <span aria-hidden="true">↑</span>
          </button>
          <button type="button" className="btn btn-sm btn-quiet" disabled={disabled || index === count - 1} onClick={() => onMove(1)} aria-label={t('invoice.line.down', { number })}>
            <span aria-hidden="true">↓</span>
          </button>
          <button type="button" className="btn btn-sm btn-quiet" disabled={disabled} onClick={onDuplicate} aria-label={t('invoice.line.duplicate', { number })}>
            <span aria-hidden="true">⧉</span>
          </button>
          <button type="button" className="btn btn-sm btn-quiet" disabled={disabled} onClick={onRemove} aria-label={t('invoice.line.remove', { number })}>
            <span aria-hidden="true">✕</span>
          </button>
        </div>
        <details className={styles['detailsBox']}>
          <summary>
            {t('invoice.line.details')}
            {row.accountId !== '' && <span className={styles['marker']}> · {t('invoice.line.account.changed')}</span>}
          </summary>
          <label htmlFor={`${base}-account`}>{t('invoice.line.account')}</label>
          <select id={`${base}-account`} className="select" value={row.accountId} disabled={disabled} onChange={(event) => onChange({ accountId: event.target.value })}>
            <option value="">{t('invoice.line.account.default')}</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </details>
      </td>
    </tr>
  );
}
