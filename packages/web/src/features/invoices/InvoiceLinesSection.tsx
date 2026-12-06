import type { CSSProperties } from 'react';
import { useI18n } from '../../i18n';
import type { Item } from '../items/model';
import { LineEditor, type AccountOption } from './LineEditor';
import { TaxSuggestionNote } from './TaxSuggestionNote';
import type { Header } from './invoiceEditorState';
import { DiscountTotalsRows, DocumentDiscountField } from './DocumentDiscount';
import { blankRow, readRow, type DiscountMode, type Doc, type DocLine, type Row, type Suggestion } from './model';
import styles from './Invoices.module.css';

interface Props {
  doc: Doc;
  priceMode: Header['priceMode'];
  onPriceMode: (priceMode: Header['priceMode']) => void;
  rows: readonly Row[];
  problemsByRow: readonly ReturnType<typeof readRow>[];
  sentKeys: readonly string[];
  computed: ReadonlyMap<string, DocLine>;
  unsaved: boolean;
  amountChars: number;
  suggestion: Suggestion | undefined;
  suggestionLoading: boolean;
  incomeAccounts: readonly AccountOption[];
  items: readonly Item[];
  itemsLoading: boolean;
  canWrite: boolean;
  dragFrom: number | undefined;
  ratesCode: ReadonlyMap<string, string>;
  /** The discount on the whole document (ADR-0037); `show` is false for advance and final invoices. */
  discount: { show: boolean; mode: DiscountMode; text: string; invalid: boolean; onChange: (patch: { discountMode?: DiscountMode; discountText?: string }) => void };
  onRowChange: (index: number, patch: Partial<Row>) => void;
  onMoveRow: (from: number, to: number) => void;
  onDuplicateRow: (index: number, row: Row) => void;
  onRemoveRow: (index: number) => void;
  onAddRow: () => void;
  onDragStart: (index: number) => void;
  onDropRow: (index: number) => void;
}

export function InvoiceLinesSection({
  doc,
  priceMode,
  onPriceMode,
  rows,
  problemsByRow,
  sentKeys,
  computed,
  unsaved,
  amountChars,
  suggestion,
  suggestionLoading,
  incomeAccounts,
  items,
  itemsLoading,
  canWrite,
  dragFrom,
  ratesCode,
  discount,
  onRowChange,
  onMoveRow,
  onDuplicateRow,
  onRemoveRow,
  onAddRow,
  onDragStart,
  onDropRow,
}: Props) {
  const { t, money, percentBp } = useI18n();
  return (
    <section className="stack" aria-labelledby="invoice-lines">
      <div className={styles['tableHead']}>
        <h2 id="invoice-lines" className="h3">
          {t('invoice.lines')}
        </h2>
        <fieldset className={styles['segmented']}>
          <legend className="visually-hidden">{t('invoice.priceMode')}</legend>
          {(['net', 'gross'] as const).map((value) => (
            <label key={value} className={styles['segment']}>
              <input type="radio" name="priceMode" checked={priceMode === value} disabled={!canWrite} onChange={() => onPriceMode(value)} />
              <span>{t(`invoice.priceMode.${value}.short`)}</span>
            </label>
          ))}
        </fieldset>
      </div>
      <p className="hint">{t(priceMode === 'net' ? 'invoice.priceMode.net.explain' : 'invoice.priceMode.gross.explain')}</p>
      <div className={styles['tableWrap']}>
        <table className={styles['lineTable']} data-testid="invoice-lines" style={{ '--amount-ch': amountChars } as CSSProperties}>
          <caption className="visually-hidden">{t('invoice.lines')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('invoice.view.pos')}</th>
              <th scope="col">{t('invoice.line.description')}</th>
              <th scope="col">{t('invoice.line.quantity')}</th>
              <th scope="col">{t('invoice.line.unit')}</th>
              <th scope="col">{t(priceMode === 'net' ? 'invoice.line.price.net.head' : 'invoice.line.price.gross.head')}</th>
              <th scope="col">{t('invoice.line.taxCode')}</th>
              <th scope="col">{t('invoice.line.discount')}</th>
              <th scope="col">{t('invoice.line.amount')}</th>
              <th scope="col">
                <span className="visually-hidden">{t('invoice.line.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const entry = problemsByRow[index];
              const sent = sentKeys.includes(row.key);
              return (
                <LineEditor
                  key={row.key}
                  row={row}
                  index={index}
                  count={rows.length}
                  computed={computed.get(row.key)}
                  problems={entry?.blank === true ? [] : (entry?.problems ?? [])}
                  unsaved={unsaved || !sent}
                  currency={doc.currency}
                  priceMode={priceMode}
                  suggestion={suggestion}
                  accounts={incomeAccounts}
                  items={items}
                  itemsLoading={itemsLoading}
                  disabled={!canWrite}
                  dragging={dragFrom === index}
                  onChange={(patch) => onRowChange(index, patch)}
                  onMove={(delta) => onMoveRow(index, index + delta)}
                  onDuplicate={() => onDuplicateRow(index, { ...row, key: blankRow().key })}
                  onRemove={() => onRemoveRow(index)}
                  onDragStart={() => onDragStart(index)}
                  onDrop={() => onDropRow(index)}
                />
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={9} className="muted">
                  {t('invoice.lines.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <TaxSuggestionNote suggestion={suggestion} loading={suggestionLoading} />
      <div className={styles['belowTable']}>
        <div>
          {canWrite && (
            <button type="button" className="btn" data-testid="add-line" onClick={onAddRow}>
              {t('invoice.line.add')}
            </button>
          )}
          {discount.show && (canWrite || discount.text.trim() !== '') && (
            <DocumentDiscountField idPrefix="invoice" mode={discount.mode} text={discount.text} currency={doc.currency} priceMode={priceMode} disabled={!canWrite} invalid={discount.invalid} onChange={discount.onChange} />
          )}
        </div>
        <section className={styles['totalsBox']} aria-labelledby="invoice-totals" data-testid="invoice-totals">
          <h3 id="invoice-totals" className="visually-hidden">
            {t('invoice.totals')}
          </h3>
          {unsaved ? (
            <p className="muted">{t('invoice.totals.pending')}</p>
          ) : (
            <dl className={styles['totals']}>
              <DiscountTotalsRows doc={doc} />
              {doc.totals.byRate.map((rate) => (
                <div key={`${rate.taxCodeKey}`}>
                  <dt>{t('invoice.totals.rate', { rate: percentBp(rate.rateBp), code: ratesCode.get(rate.taxCodeKey) ?? rate.taxCodeKey })}</dt>
                  <dd>{t('invoice.totals.rateValue', { net: money(rate.net, doc.currency), tax: money(rate.tax, doc.currency) })}</dd>
                </div>
              ))}
              <div>
                <dt>{t('invoice.totals.net')}</dt>
                <dd className="num">{money(doc.totals.net, doc.currency)}</dd>
              </div>
              <div>
                <dt>{t('invoice.totals.tax')}</dt>
                <dd className="num">{money(doc.totals.tax, doc.currency)}</dd>
              </div>
              <div className={styles['grand']}>
                <dt>{t('invoice.totals.gross')}</dt>
                <dd className="num" data-testid="total-gross">
                  {money(doc.totals.gross, doc.currency)}
                </dd>
              </div>
            </dl>
          )}
        </section>
      </div>
    </section>
  );
}
