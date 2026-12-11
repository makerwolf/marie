import { useId } from 'react';
import { useI18n } from '../../i18n';
import { NumberInput, SelectInput } from './controls';
import type { Box } from './freePosition';
import type { LayoutOptions } from './model';
import styles from './Layouts.module.css';

/**
 * "Platz" or "Freie Position" for one element, and with a free position its fields: anchor side, distances and, for a text frame, width and
 * largest height. It decides nothing: it hands a changed box to `onChange`, and the server's check says what is wrong (`notes`).
 */
export function PositionControl({
  name,
  free,
  sized,
  disabled,
  locked,
  ranges,
  pageWidthMm,
  notes,
  onSwitch,
  onChange,
}: {
  /** The name of the element, as the other labels of the panel say it ("Logo", "Fußzeile, Spalte 2"). */
  name: string;
  /** The free box now, or undefined while the element has its place. */
  free: Box | undefined;
  /** Width and largest height can be set (the contact block and footer columns); the logo has its own size fields. */
  sized: boolean;
  disabled: boolean;
  /** The element cannot be changed now (a hidden contact block): the choice is shown, not offered. */
  locked?: boolean;
  ranges: LayoutOptions['ranges'];
  /** The page width (mm), to measure from the other side when the anchor changes. */
  pageWidthMm: number;
  notes: readonly string[];
  onSwitch: (toFree: boolean) => void;
  onChange: (next: Box) => void;
}) {
  const { t } = useI18n();
  const group = useId();
  const off = disabled || locked === true;
  const set = (change: Partial<Box['point']>): void => {
    if (free !== undefined) onChange({ ...free, point: { ...free.point, ...change } });
  };
  return (
    <fieldset className={styles['position']} data-testid={`position-${name}`}>
      <legend>{t('layouts.free.mode', { name })}</legend>
      <div className="cluster">
        <label className="check">
          <input type="radio" name={group} checked={free === undefined} disabled={off} onChange={() => onSwitch(false)} />
          <span>{t('layouts.free.place')}</span>
        </label>
        <label className="check">
          <input type="radio" name={group} checked={free !== undefined} disabled={off} onChange={() => onSwitch(true)} />
          <span>{t('layouts.free.free')}</span>
        </label>
      </div>
      {free !== undefined && (
        <div className="stack-sm">
          <SelectInput
            label={t('layouts.free.anchor', { name })}
            value={free.point.anchor}
            choices={[
              { value: 'left', label: t('layouts.place.left') },
              { value: 'right', label: t('layouts.place.right') },
            ]}
            disabled={off}
            hint={t('layouts.free.anchorHint')}
            onChange={(anchor) => {
              if (anchor === free.point.anchor) return;
              // The element stays where it is: the distance is measured from the other side now.
              set({ anchor: anchor === 'right' ? 'right' : 'left', xMm: Math.round((pageWidthMm - free.point.xMm - free.widthMm) * 10) / 10 });
            }}
          />
          <div className={styles['pair']}>
            <NumberInput label={t('layouts.free.x', { name })} value={free.point.xMm} step={0.5} min={ranges.freeXMm.min} max={ranges.freeXMm.max} disabled={off} onChange={(xMm) => set({ xMm })} />
            <NumberInput label={t('layouts.free.y', { name })} value={free.point.yMm} step={0.5} min={ranges.freeYMm.min} max={ranges.freeYMm.max} disabled={off} onChange={(yMm) => set({ yMm })} />
          </div>
          {sized && (
            <div className={styles['pair']}>
              <NumberInput label={t('layouts.free.width', { name })} value={free.widthMm} step={0.5} min={ranges.frameWidthMm.min} max={ranges.frameWidthMm.max} disabled={off} onChange={(widthMm) => onChange({ ...free, widthMm })} />
              <NumberInput label={t('layouts.free.maxHeight', { name })} value={free.heightMm} step={0.5} min={ranges.frameMaxHeightMm.min} max={ranges.frameMaxHeightMm.max} disabled={off} onChange={(heightMm) => onChange({ ...free, heightMm })} />
            </div>
          )}
        </div>
      )}
      {notes.map((note, index) => (
        <div key={index} className="field-error">
          {note}
        </div>
      ))}
    </fieldset>
  );
}
