import { useId, useState, type DragEvent, type KeyboardEvent } from 'react';
import { useI18n } from '../../i18n';
import { localized } from '../contacts/model';
import { RichTextField } from '../../ui/richtext/RichTextField';
import { ItemNameField } from '../items/ItemNameField';
import { rowPatchFromItem, type Item } from '../items/model';
import { UNITS, type DocLine, type Row, type RowProblem, type Suggestion } from './model';
import { RowMenu } from './RowMenu';
import styles from './Invoices.module.css';

const NO_ITEMS: readonly Item[] = [];

export interface AccountOption {
  readonly id: string;
  readonly name: string;
}

/**
 * One position of the invoice as a row of the table, in the order the printed invoice has: description, quantity, unit, unit
 * price, tax, discount, amount. The amount is the server's answer to the last save, as text: the net amount on one line and the
 * tax and gross of the line in a small second line. The tax select shows only the rate (the option list has the labels); a dot
 * marks "MARIE's suggestion". The discount is one control: a value and its unit (% or the currency). The income category is not a
 * column: it has a default and sits behind "Einzelheiten" in the "…" menu, marked when a line uses another. Move up and down are
 * buttons, duplicate and remove are in the menu. Reorder by keyboard with Alt+arrows from any field of the row. In a narrower
 * form pane the row is two lines, on a phone a card (CSS only).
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
  items = NO_ITEMS,
  itemsLoading = false,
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
  /** The active items of the catalogue, for the choice in the description. */
  items?: readonly Item[];
  itemsLoading?: boolean;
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
  const [detailsOpen, setDetailsOpen] = useState(row.accountId !== '');
  const rateText = (code: { rateBp: number }): string => percentBp(code.rateBp);
  const chosenCode = codes.find((code) => code.key === (row.taxCodeKey === '' ? defaultCode : row.taxCodeKey));
  const chosenLabel = chosenCode === undefined ? '' : localized(chosenCode.labels, locale) || chosenCode.key;
  const suggested = row.taxCodeKey === '' && defaultCode !== undefined;

  // An item is a template: its values are copied into the row and stay editable. The tax code of the item counts only when the resolver offers it.
  const chooseItem = (item: Item): void => {
    const offered = item.taxCodeKey !== null && (suggestion?.suggestions.some((entry) => entry.taxCodeKey === item.taxCodeKey) ?? false);
    const effectiveKey = offered && item.taxCodeKey !== null ? item.taxCodeKey : row.taxCodeKey === '' ? defaultCode : row.taxCodeKey;
    const rateBp = codes.find((code) => code.key === effectiveKey)?.rateBp;
    const patch = rowPatchFromItem(item, { priceMode, rateBp, locale, taxCodeOffered: offered });
    if (patch.taxCodeKey !== undefined && patch.taxCodeKey === defaultCode) patch.taxCodeKey = '';
    onChange(patch);
    if (patch.accountId !== undefined) setDetailsOpen(true);
  };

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
    <>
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
          {number}
        </span>
        <span className="visually-hidden">{t('invoice.line.title', { number })}</span>
      </td>
      <td className={styles['descCell']} data-label={t('invoice.line.name')}>
        <label className="visually-hidden" htmlFor={`${base}-name`}>
          {t('invoice.line.name')}
        </label>
        <ItemNameField
          id={`${base}-name`}
          value={row.name}
          disabled={disabled}
          invalid={has('name')}
          describedBy={has('name') ? errorId : undefined}
          onChange={(name) => onChange({ name })}
          onChoose={chooseItem}
          items={items}
          loading={itemsLoading}
        />
        {has('name') && (
          <div className="field-error" id={errorId}>
            {t('invoice.line.name.missing')}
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
      <td data-label={t('invoice.line.taxCode')} className={styles['taxCell']}>
        <label className="visually-hidden" htmlFor={`${base}-taxCode`}>
          {t('invoice.line.taxCode')}
        </label>
        <div className={styles['taxPair']}>
          <select
            id={`${base}-taxCode`}
            className="select"
            value={row.taxCodeKey}
            disabled={disabled}
            title={chosenLabel === '' ? undefined : chosenLabel}
            aria-invalid={has('taxCode') ? true : undefined}
            aria-describedby={chosenLabel === '' ? undefined : `${base}-taxLabel`}
            onChange={(event) => onChange({ taxCodeKey: event.target.value })}
          >
            <option value="">{defaultCode === undefined ? t('invoice.line.taxCode.choose.short') : defaultRate === undefined ? '' : suggested ? percentBp(defaultRate) : t('invoice.line.taxCode.suggestedRate', { rate: percentBp(defaultRate) })}</option>
            {codes.map((code) => (
              <option key={code.key} value={code.key}>
                {code.key === row.taxCodeKey ? rateText(code) : localized(code.labels, locale) || code.key}
              </option>
            ))}
          </select>
          {suggested && (
            <span className={styles['suggestDot']} title={t('invoice.line.taxCode.marker')}>
              <span className="visually-hidden">{t('invoice.line.taxCode.marker')}</span>
            </span>
          )}
        </div>
        {chosenLabel !== '' && (
          <span id={`${base}-taxLabel`} className="visually-hidden">
            {chosenLabel}
          </span>
        )}
        {has('taxCode') && <div className="field-error">{t('invoice.line.taxCode.required')}</div>}
      </td>
      <td data-label={t('invoice.line.discount')} className={styles['discountCell']}>
        <div className={styles['discountPair']}>
          <label className="visually-hidden" htmlFor={`${base}-discount`}>
            {t(row.discountMode === 'amount' ? 'invoice.line.discount.amountValue' : 'invoice.line.discount.percentValue')}
          </label>
          <input id={`${base}-discount`} className="input" inputMode="decimal" value={row.discount} disabled={disabled} aria-invalid={has('discount') ? true : undefined} onChange={(event) => onChange(row.discountMode === 'none' ? { discount: event.target.value, discountMode: 'percent' } : { discount: event.target.value })} />
          <label className="visually-hidden" htmlFor={`${base}-discountMode`}>
            {t('invoice.line.discount.unit')}
          </label>
          <select id={`${base}-discountMode`} className="select" value={row.discountMode === 'amount' ? 'amount' : 'percent'} disabled={disabled} onChange={(event) => onChange({ discountMode: event.target.value as Row['discountMode'] })}>
            <option value="percent">%</option>
            <option value="amount">{currency === 'EUR' ? '€' : currency}</option>
          </select>
        </div>
        {has('discount') && <div className="field-error">{t('invoice.line.discount.invalid')}</div>}
      </td>
      <td data-label={t('invoice.line.amount')} className={styles['amountCell']}>
        <div data-testid={`line-result-${index}`} aria-live="polite">
          {computed === undefined || unsaved ? (
            <span className="muted">{t('invoice.line.result.pending')}</span>
          ) : (
            <>
              <span className={styles['net']}>
                <span className="visually-hidden">{t('invoice.line.result.netWord')} </span>
                {money(computed.net, currency)}
              </span>
              <span className={`muted ${styles['vatGross']}`}>{t('invoice.line.result.vatGross', { tax: money(computed.tax, currency), gross: money(computed.gross, currency) })}</span>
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
          <RowMenu
            label={t('invoice.line.more', { number })}
            marker={row.accountId !== ''}
            markerLabel={t('invoice.line.account.changed')}
            items={[
              { key: 'duplicate', label: t('invoice.line.duplicate', { number }), onSelect: onDuplicate, disabled },
              { key: 'details', label: t('invoice.line.details'), onSelect: () => setDetailsOpen(true) },
              { key: 'remove', label: t('invoice.line.remove', { number }), onSelect: onRemove, danger: true, disabled },
            ]}
          />
        </div>
      </td>
    </tr>
    <tr className={styles['descRow']} data-description-index={index} data-dragging={dragging} {...dragProps}>
      <td className={styles['descSpacer']} aria-hidden="true" />
      <td colSpan={8} className={styles['descFieldCell']}>
        <RichTextField
          id={`${base}-description`}
          label={t('invoice.line.description')}
          hideLabel
          compact
          placeholder={t('invoice.line.description.placeholder')}
          value={row.description}
          disabled={disabled}
          onChange={(description) => onChange({ description })}
        />
      </td>
    </tr>
    {detailsOpen && (
      <tr className={styles['detailsRow']}>
        <td colSpan={9}>
          <div className={styles['detailsBox']}>
            <label htmlFor={`${base}-account`}>{t('invoice.line.account')}</label>
            <select id={`${base}-account`} className="select" value={row.accountId} disabled={disabled} onChange={(event) => onChange({ accountId: event.target.value })}>
              <option value="">{t('invoice.line.account.default')}</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-sm btn-quiet" onClick={() => setDetailsOpen(false)}>
              {t('invoice.line.details.close')}
            </button>
          </div>
        </td>
      </tr>
    )}
    </>
  );
}
