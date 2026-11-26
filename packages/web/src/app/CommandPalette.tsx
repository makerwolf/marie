import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { Dialog } from '../ui/Dialog';
import styles from './CommandPalette.module.css';
import { filterPalette, usePalette, type PaletteItem } from './palette';

const GROUP_ORDER: readonly PaletteItem['group'][] = ['navigate', 'action', 'command'];

/** Ctrl/Cmd+K: type to find a place or an action, arrows to choose, Enter to go, Escape to leave. A combobox with a listbox, as the ARIA authoring practices describe it. */
export function CommandPalette() {
  const { t } = useI18n();
  const { open, setOpen, items } = usePalette();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const listId = useId();

  const results = useMemo(() => {
    const found = filterPalette(items, query);
    return [...found].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
  }, [items, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
      // The dialog is shown by an effect of Dialog; focus the field on the next frame.
      requestAnimationFrame(() => input.current?.focus());
    }
  }, [open]);
  useEffect(() => setActive(0), [query]);

  const run = (item: PaletteItem | undefined): void => {
    if (item === undefined) return;
    setOpen(false);
    // After the dialog has closed, so that focus lands where the action puts it.
    setTimeout(item.run, 0);
  };

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((index) => (results.length === 0 ? 0 : (index + 1) % results.length));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((index) => (results.length === 0 ? 0 : (index - 1 + results.length) % results.length));
    } else if (event.key === 'Home' && event.ctrlKey) {
      setActive(0);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(results[active]);
    }
  };

  const groupLabel: Record<PaletteItem['group'], string> = { navigate: t('palette.group.navigate'), action: t('palette.group.action'), command: t('palette.group.command') };
  const activeId = results[active] === undefined ? undefined : `${listId}-${active}`;

  return (
    <Dialog open={open} onClose={() => setOpen(false)} labelledBy={titleId}>
      <div data-top className={styles['palette']}>
        <h2 id={titleId} className="visually-hidden">
          {t('palette.title')}
        </h2>
        <input
          ref={input}
          className={styles['input']}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          {...(activeId !== undefined && { 'aria-activedescendant': activeId })}
          aria-label={t('palette.label')}
          placeholder={t('palette.placeholder')}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <ul id={listId} role="listbox" aria-label={t('palette.results')} className={styles['list']}>
          {results.map((item, index) => {
            const first = index === 0 || results[index - 1]?.group !== item.group;
            return (
              <li key={item.id} role="presentation">
                {first && <div className={styles['group']} aria-hidden="true">{groupLabel[item.group]}</div>}
                <div
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={index === active}
                  className={styles['option']}
                  onMouseMove={() => setActive(index)}
                  onClick={() => run(item)}
                >
                  <span>{item.label}</span>
                  {item.hint !== undefined && <span className={styles['hint']}>{item.hint}</span>}
                </div>
              </li>
            );
          })}
        </ul>
        <p className="visually-hidden" role="status">
          {results.length === 0 ? t('palette.empty') : t('palette.count', { count: results.length })}
        </p>
        {results.length === 0 && (
          <p className={styles['empty']} aria-hidden="true">
            {t('palette.empty')}
          </p>
        )}
        <p className={styles['footer']}>{t('palette.footer')}</p>
      </div>
    </Dialog>
  );
}
