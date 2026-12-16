import { useEffect, useRef } from 'react';
import { useI18n } from '../../i18n';
import { CheckInput, Group, NumberInput } from './controls';
import { addedAt } from './guides';
import { guidesOf, problemAt, problemWords, withGuides, type Guide, type LayoutOptions, type Problem, type Working } from './model';
import type { Selection } from './sections';
import styles from './Layouts.module.css';

/**
 * The section "Hilfslinien" of the panel: the way to every guide without a pointer (add, list, change the place, delete), the one switch that shows or
 * hides them on the page (a view setting of the editor, not saved) and the sentence on the rulers. It also works in a narrow window, where the page
 * has no rulers.
 */
export function GuidesSection({ working, options, problems, disabled, wide, selection, show, onShow, onChange, onSelect }: { working: Working; options: LayoutOptions; problems: readonly Problem[]; disabled: boolean; wide: boolean; selection: Selection | undefined; show: boolean; onShow: (show: boolean) => void; onChange: (next: Working) => void; onSelect: (index: number | undefined, focus: boolean) => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const guides = guidesOf(working.layout);
  const { ranges } = options;
  const selected = selection?.section === 'guides' ? selection.guide : undefined;
  const root = useRef<HTMLDivElement>(null);
  const focusNext = useRef<{ index: number; axis: Guide['axis'] } | undefined>(undefined);
  const full = guides.length >= ranges.guidesMax;
  // The page is A4: its extent is what a guide may reach.
  const pageMm = { width: ranges.guideXMm.max, height: ranges.guideYMm.max };
  const set = (next: readonly Guide[]): void => onChange({ ...working, layout: withGuides(working.layout, next) });

  // After a guide is deleted the focus goes to the delete button of the row that took its place, or to the add button of its direction.
  useEffect(() => {
    const next = focusNext.current;
    if (next === undefined) return;
    focusNext.current = undefined;
    const target = next.index < guides.length ? root.current?.querySelector<HTMLElement>(`[data-guide-delete="${next.index}"]`) : root.current?.querySelector<HTMLElement>(`[data-guide-add="${next.axis}"]`);
    target?.focus();
  }, [guides]);
  // A guide chosen on the page comes into view in the list (only when it is out of view).
  useEffect(() => {
    if (selected !== undefined) root.current?.querySelector<HTMLElement>(`[data-guide-row="${selected}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);

  const add = (axis: Guide['axis']): void => {
    if (full) return;
    set([...guides, { axis, atMm: addedAt(guides, axis, pageMm) }]);
    // Adding one shows them, or the new one would not be seen.
    onShow(true);
    onSelect(guides.length, false);
  };
  const remove = (index: number): void => {
    const gone = guides[index];
    if (gone === undefined) return;
    focusNext.current = { index, axis: gone.axis };
    set(guides.filter((_, position) => position !== index));
    onSelect(undefined, false);
  };
  const removeAll = (): void => {
    focusNext.current = { index: 0, axis: 'vertical' };
    set([]);
    onSelect(undefined, false);
  };
  const counted = guides.map((guide, index) => ({ guide, index, n: guides.slice(0, index + 1).filter((entry) => entry.axis === guide.axis).length }));

  return (
    <Group section="guides" title={t('layouts.group.guides')}>
      <div ref={root} className="stack">
        <p className="muted">{t('layouts.guides.lead')}</p>
        {wide && <p className="hint">{t('layouts.guides.rulers')}</p>}
        <CheckInput label={t('layouts.guides.show')} checked={show} onChange={onShow} />
        {!disabled && (
          <div className="cluster">
            <button type="button" className="btn" disabled={full} data-guide-add="vertical" onClick={() => add('vertical')}>
              {t('layouts.guides.addVertical')}
            </button>
            <button type="button" className="btn" disabled={full} data-guide-add="horizontal" onClick={() => add('horizontal')}>
              {t('layouts.guides.addHorizontal')}
            </button>
            {guides.length >= 2 && (
              <button type="button" className="btn btn-danger" onClick={removeAll} data-testid="guides-remove-all">
                {t('layouts.guides.removeAll')}
              </button>
            )}
          </div>
        )}
        {full && !disabled && <p className="hint">{t('layouts.guides.full', { max: ranges.guidesMax })}</p>}
        {guides.length === 0 ? (
          <p className="muted" data-testid="guides-none">
            {t('layouts.guides.none')}
          </p>
        ) : (
          <ol className={styles['columns']} aria-label={t('layouts.guides.list')} data-testid="guides-list">
            {counted.map(({ guide, index, n }) => {
              const problem = problemAt(problems, `guides.${index}.atMm`);
              const range = guide.axis === 'vertical' ? ranges.guideXMm : ranges.guideYMm;
              return (
                <li key={index} className={styles['columnRow']} data-guide-row={index} data-selected={selected === index ? 'true' : undefined} onFocus={() => selected !== index && onSelect(index, false)}>
                  <div className={styles['columnName']}>
                    <NumberInput
                      label={t(guide.axis === 'vertical' ? 'layouts.guides.rowVertical' : 'layouts.guides.rowHorizontal', { n })}
                      value={guide.atMm}
                      min={range.min}
                      max={range.max}
                      step={0.1}
                      disabled={disabled}
                      error={problem === undefined ? undefined : problemWords(problem, i18n)}
                      onChange={(atMm) => set(guides.map((entry, position) => (position === index ? { ...entry, atMm } : entry)))}
                    />
                  </div>
                  {!disabled && (
                    <button type="button" className="btn btn-sm" data-guide-delete={index} onClick={() => remove(index)}>
                      {t('layouts.guides.delete')}{' '}
                      <span className="visually-hidden">{t(guide.axis === 'vertical' ? 'layouts.guides.nameVertical' : 'layouts.guides.nameHorizontal', { n })}</span>
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </Group>
  );
}
