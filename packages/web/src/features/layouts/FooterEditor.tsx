import { useState } from 'react';
import { useI18n } from '../../i18n';
import { CheckInput, SelectInput, SignButton } from './controls';
import { PositionControl } from './FreeControls';
import type { Box } from './freePosition';
import { columnAlignOf, footerFieldName, moved, withColumnAligns, withColumns, type ColumnAlign, type FooterItem, type Layout, type LayoutOptions } from './model';
import styles from './Layouts.module.css';

type Columns = Layout['footer']['columns'];
const ALIGNS: readonly ColumnAlign[] = ['left', 'center', 'right'];

/**
 * The footer: one to four columns; per column an ordered list of items, each a field of the company data or free text. Every move is a
 * button, so the whole editor works with the keyboard (no dragging).
 */
export function FooterEditor({
  footer,
  options,
  disabled,
  selectedColumn,
  pageWidthMm,
  freeOf,
  notesOf,
  onSwitchFree,
  onFree,
  onChange,
}: {
  footer: Layout['footer'];
  options: LayoutOptions;
  disabled: boolean;
  /** The column chosen on the page (its frame was clicked): marked in the list. */
  selectedColumn?: number | undefined;
  pageWidthMm: number;
  /** The free box of a column, or undefined while it has its place. */
  freeOf: (index: number) => Box | undefined;
  notesOf: (index: number) => string[];
  onSwitchFree: (index: number, toFree: boolean) => void;
  onFree: (index: number, box: Box) => void;
  onChange: (footer: Layout['footer']) => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const [chosen, setChosen] = useState<Record<number, string>>({});
  const columns = footer.columns;
  const identity = columns.map((_, at) => at);
  /** The columns changed in number or order: the free frames go along with their columns. */
  const restructure = (next: Columns, order: readonly (number | undefined)[]): void => onChange(withColumns(footer, next, order));
  const set = (next: Columns): void => onChange({ ...footer, columns: next });
  const setColumn = (index: number, items: readonly FooterItem[]): void => set(columns.map((column, at) => (at === index ? items : column)));
  const moveToColumn = (from: number, item: number, to: number): void => {
    const source = columns[from] ?? [];
    const moving = source[item];
    if (moving === undefined || columns[to] === undefined) return;
    set(columns.map((column, at) => (at === from ? source.filter((_, position) => position !== item) : at === to ? [...column, moving] : column)));
  };
  const itemsMax = options.ranges.footerItemsPerColumnMax;
  return (
    <div className="stack">
      <p className="muted">{t('layouts.footer.lead')}</p>
      <div className={styles['footerColumns']}>
        {columns.map((column, index) => {
          const n = index + 1;
          return (
            <fieldset key={index} className={styles['footerColumn']} data-testid={`footer-column-${n}`} data-selected={selectedColumn === index ? 'true' : undefined}>
              <legend>{t('layouts.footer.column', { n })}</legend>
              {!disabled && columns.length > 1 && (
                <span className={styles['footerMoves']}>
                  <SignButton sign="←" label={t('layouts.footer.columnLeft', { n })} disabled={index === 0} onClick={() => restructure(moved(columns, index, -1), moved(identity, index, -1))} />
                  <SignButton sign="→" label={t('layouts.footer.columnRight', { n })} disabled={index === columns.length - 1} onClick={() => restructure(moved(columns, index, 1), moved(identity, index, 1))} />
                </span>
              )}
              <PositionControl name={t('layouts.frames.name.footerColumn', { n })} free={freeOf(index)} sized disabled={disabled} ranges={options.ranges} pageWidthMm={pageWidthMm} notes={notesOf(index)} onSwitch={(toFree) => onSwitchFree(index, toFree)} onChange={(box) => onFree(index, box)} />
              <SelectInput
                label={t('layouts.footer.align', { n })}
                value={columnAlignOf(footer, index)}
                disabled={disabled}
                choices={ALIGNS.map((align) => ({ value: align, label: t(`layouts.footer.align.${align}`) }))}
                onChange={(align) => onChange(withColumnAligns(footer, columns.map((_, at) => (at === index ? (align as ColumnAlign) : (footer.columnAlign?.[at] ?? null)))))}
              />
              {column.length === 0 && <p className="muted">{t('layouts.footer.columnEmpty')}</p>}
              <ol className={styles['footerItems']}>
                {column.map((item, at) => {
                  const itemNo = at + 1;
                  const args = { n, item: itemNo };
                  return (
                    <li key={at} className={styles['footerItem']}>
                      {'field' in item ? (
                        <span className={styles['footerItemName']}>{footerFieldName(item.field, i18n)}</span>
                      ) : (
                        <input
                          className="input"
                          aria-label={t('layouts.footer.text', args)}
                          value={item.text}
                          maxLength={options.ranges.footerTextLength.max}
                          disabled={disabled}
                          onChange={(event) => setColumn(index, column.map((entry, position) => (position === at ? { text: event.target.value } : entry)))}
                        />
                      )}
                      {!disabled && (
                        <span className={styles['footerMoves']}>
                          <SignButton sign="↑" label={t('layouts.footer.up', args)} disabled={at === 0} onClick={() => setColumn(index, moved(column, at, -1))} />
                          <SignButton sign="↓" label={t('layouts.footer.down', args)} disabled={at === column.length - 1} onClick={() => setColumn(index, moved(column, at, 1))} />
                          <SignButton sign="←" label={t('layouts.footer.left', args)} disabled={index === 0} onClick={() => moveToColumn(index, at, index - 1)} />
                          <SignButton sign="→" label={t('layouts.footer.right', args)} disabled={index === columns.length - 1} onClick={() => moveToColumn(index, at, index + 1)} />
                          <SignButton sign="×" label={t('layouts.footer.remove', args)} onClick={() => setColumn(index, column.filter((_, position) => position !== at))} />
                        </span>
                      )}
                    </li>
                  );
                })}
              </ol>
              {!disabled && (
                <div className="stack-sm">
                  <SelectInput
                    label={t('layouts.footer.addField', { n })}
                    value={chosen[index] ?? ''}
                    disabled={column.length >= itemsMax}
                    choices={[{ value: '', label: t('layouts.footer.addFieldChoose') }, ...options.footerFields.map((field) => ({ value: field, label: footerFieldName(field, i18n) }))]}
                    onChange={(field) => {
                      if (field === '') return;
                      setColumn(index, [...column, { field }]);
                      setChosen({ ...chosen, [index]: '' });
                    }}
                  />
                  <div className="cluster">
                    <button type="button" className="btn btn-sm" disabled={column.length >= itemsMax} onClick={() => setColumn(index, [...column, { text: '' }])}>
                      {t('layouts.footer.addText', { n })}
                    </button>
                    <button type="button" className="btn btn-sm" disabled={columns.length <= options.ranges.footerColumns.min} onClick={() => restructure(columns.filter((_, position) => position !== index), identity.filter((position) => position !== index))}>
                      {t('layouts.footer.removeColumn', { n })}
                    </button>
                  </div>
                </div>
              )}
            </fieldset>
          );
        })}
      </div>
      {!disabled && (
        <div>
          <button type="button" className="btn" disabled={columns.length >= options.ranges.footerColumns.max} onClick={() => restructure([...columns, []], [...identity, undefined])}>
            {t('layouts.footer.addColumn')}
          </button>
        </div>
      )}
      <CheckInput label={t('layouts.footer.onEveryPage')} checked={footer.onEveryPage} disabled={disabled} onChange={(onEveryPage) => onChange({ ...footer, onEveryPage })} />
      <CheckInput label={t('layouts.footer.pageNumbers')} checked={footer.pageNumbers} disabled={disabled} onChange={(pageNumbers) => onChange({ ...footer, pageNumbers })} />
    </div>
  );
}
