import { useId, type DragEvent, type KeyboardEvent } from 'react';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import { localized } from '../contacts/model';
import { UNITS, type DocLine, type Row, type RowProblem, type Suggestion } from './model';

export interface AccountOption {
  readonly id: string;
  readonly name: string;
}

/**
 * One line of the draft: description, quantity, unit, unit price, discount, income category and tax code; the net, the tax and
 * the gross under it are the server's (what the last save returned), shown as text. Reorder by keyboard (Alt+arrows on a field of
 * the line, or the buttons) or by dragging the handle; duplicate and remove are buttons with the line's number in their name.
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
  const defaultCode = suggestion?.suggestions.find((entry) => entry.isDefault)?.taxCodeKey;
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
    <li className="card stack-sm" data-line-index={index} data-dragging={dragging} onKeyDown={onKeyDown} {...dragProps} style={{ opacity: dragging ? 0.6 : 1 }}>
      <div className="cluster-between">
        <h3 className="h3" id={`${base}-title`}>
          {t('invoice.line.title', { number })}
        </h3>
        <div className="cluster">
          <span
            className="btn btn-sm btn-quiet"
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
          <button type="button" className="btn btn-sm" disabled={disabled || index === 0} onClick={() => onMove(-1)} aria-label={t('invoice.line.up', { number })}>
            <span aria-hidden="true">↑</span>
          </button>
          <button type="button" className="btn btn-sm" disabled={disabled || index === count - 1} onClick={() => onMove(1)} aria-label={t('invoice.line.down', { number })}>
            <span aria-hidden="true">↓</span>
          </button>
          <button type="button" className="btn btn-sm" disabled={disabled} onClick={onDuplicate} aria-label={t('invoice.line.duplicate', { number })}>
            {t('invoice.line.duplicate.short')}
          </button>
          <button type="button" className="btn btn-sm btn-danger" disabled={disabled} onClick={onRemove} aria-label={t('invoice.line.remove', { number })}>
            {t('invoice.line.remove.short')}
          </button>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${base}-description`}>{t('invoice.line.description')}</label>
        <textarea
          id={`${base}-description`}
          className="input"
          rows={2}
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
      </div>
      <div className="cluster">
        <div className="field">
          <label htmlFor={`${base}-quantity`}>{t('invoice.line.quantity')}</label>
          <input id={`${base}-quantity`} className="input" inputMode="decimal" value={row.quantity} disabled={disabled} aria-invalid={has('quantity') ? true : undefined} onChange={(event) => onChange({ quantity: event.target.value })} style={{ maxWidth: '7rem' }} />
          {has('quantity') && <div className="field-error">{t('invoice.line.quantity.invalid')}</div>}
        </div>
        <div className="field">
          <label htmlFor={`${base}-unit`}>{t('invoice.line.unit')}</label>
          <select id={`${base}-unit`} className="select" value={row.unit} disabled={disabled} onChange={(event) => onChange({ unit: event.target.value as Row['unit'] })}>
            {UNITS.map((unit) => (
              <option key={unit} value={unit}>
                {t(`invoice.unit.${unit}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${base}-price`}>{t(priceMode === 'net' ? 'invoice.line.price.net' : 'invoice.line.price.gross')}</label>
          <input id={`${base}-price`} className="input" inputMode="decimal" value={row.price} disabled={disabled} aria-invalid={has('price') || has('priceAmbiguous') ? true : undefined} onChange={(event) => onChange({ price: event.target.value })} style={{ maxWidth: '9rem' }} />
          {has('price') && <div className="field-error">{t('invoice.line.price.invalid')}</div>}
          {has('priceAmbiguous') && <div className="field-error">{t('invoice.line.price.ambiguous')}</div>}
        </div>
      </div>
      <div className="cluster">
        <div className="field">
          <label htmlFor={`${base}-discountMode`}>{t('invoice.line.discount')}</label>
          <select id={`${base}-discountMode`} className="select" value={row.discountMode} disabled={disabled} onChange={(event) => onChange({ discountMode: event.target.value as Row['discountMode'], discount: '' })}>
            <option value="none">{t('invoice.line.discount.none')}</option>
            <option value="percent">{t('invoice.line.discount.percent')}</option>
            <option value="amount">{t('invoice.line.discount.amount')}</option>
          </select>
        </div>
        {row.discountMode !== 'none' && (
          <div className="field">
            <label htmlFor={`${base}-discount`}>{t(row.discountMode === 'percent' ? 'invoice.line.discount.percentValue' : 'invoice.line.discount.amountValue')}</label>
            <input id={`${base}-discount`} className="input" inputMode="decimal" value={row.discount} disabled={disabled} aria-invalid={has('discount') ? true : undefined} onChange={(event) => onChange({ discount: event.target.value })} style={{ maxWidth: '8rem' }} />
            {has('discount') && <div className="field-error">{t('invoice.line.discount.invalid')}</div>}
          </div>
        )}
      </div>
      <div className="cluster">
        <div className="field">
          <label htmlFor={`${base}-account`}>{t('invoice.line.account')}</label>
          <select id={`${base}-account`} className="select" value={row.accountId} disabled={disabled} onChange={(event) => onChange({ accountId: event.target.value })}>
            <option value="">{t('invoice.line.account.default')}</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${base}-taxCode`}>{t('invoice.line.taxCode')}</label>
          <select id={`${base}-taxCode`} className="select" value={row.taxCodeKey} disabled={disabled} aria-invalid={has('taxCode') ? true : undefined} onChange={(event) => onChange({ taxCodeKey: event.target.value })}>
            <option value="">{defaultCode === undefined ? t('invoice.line.taxCode.choose') : t('invoice.line.taxCode.suggested')}</option>
            {codes.map((code) => (
              <option key={code.key} value={code.key}>
                {localized(code.labels, locale) || code.key}
              </option>
            ))}
          </select>
          {has('taxCode') && <div className="field-error">{t('invoice.line.taxCode.required')}</div>}
        </div>
      </div>
      <p className="muted" data-testid={`line-result-${index}`} aria-live="polite">
        {computed === undefined || unsaved ? (
          t('invoice.line.result.pending')
        ) : (
          <>
            {t('invoice.line.result', { net: money(computed.net, currency), tax: money(computed.tax, currency), gross: money(computed.gross, currency), rate: percentBp(computed.rateBp) })}
          </>
        )}
      </p>
    </li>
  );
}
