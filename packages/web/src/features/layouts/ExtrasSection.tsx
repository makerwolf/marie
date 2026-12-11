import { Field } from '../../ui/Field';
import { useI18n } from '../../i18n';
import { CheckInput, Group, NumberInput, SelectInput } from './controls';
import { ImageControl } from './ImageControl';
import { alignedImages, extraHeadingId, extrasOf, nextExtraId, problemWords, withExtras, type Extra, type ExtraArea, type LayoutOptions, type Problem, type Working } from './model';
import styles from './Layouts.module.css';

const AREAS: readonly ExtraArea[] = ['letterhead', 'footer', 'bodyEnd'];
const within = (value: number, range: { min: number; max: number }): number => Math.min(Math.max(value, range.min), range.max);
const free = (extra: Extra): boolean => extra.area !== 'bodyEnd';
/** The extra moved to another area: a free frame near the top of the letterhead or the footer area, or the place at the end of the body; size and content stay inside the ranges. */
export function inArea(extra: Extra, area: ExtraArea, options: LayoutOptions, working: Working, pageWidthMm: number): Extra {
  const { anchor, xMm: _x, yMm: _y, place: _place, spaceAboveMm: _space, ...rest } = extra;
  const { ranges } = options;
  const margin = working.layout.page.marginMm;
  if (area === 'bodyEnd') {
    return { ...rest, area, place: anchor === 'right' ? 'right' : 'left', widthMm: within(extra.widthMm, { min: ranges.extraBodyWidthMm.min, max: Math.min(ranges.extraBodyWidthMm.max, pageWidthMm - 2 * margin) }), maxHeightMm: within(extra.maxHeightMm, ranges.extraBodyMaxHeightMm), spaceAboveMm: 6 };
  }
  const room = options.areas[working.layout.addressField.form][area];
  const yMm = area === 'letterhead' ? room.yMm + 2 : room.yMm + 1;
  return {
    ...rest,
    area,
    anchor: 'left',
    xMm: margin,
    yMm,
    widthMm: within(extra.widthMm, { min: ranges.frameWidthMm.min, max: Math.min(ranges.frameWidthMm.max, pageWidthMm - 2 * margin) }),
    maxHeightMm: within(extra.maxHeightMm, { min: ranges.frameMaxHeightMm.min, max: Math.max(ranges.frameMaxHeightMm.min, room.yMm + room.heightMm - yMm - 1) }),
  };
}

/**
 * The group "Zusätzliche Elemente": free text fields and further images (ADR-0050 slice 6). Each element is a card with its fields; the image files
 * belong to the working copy, keyed by the element's id, and stay aligned with the elements. It decides nothing: what is wrong is what the server's check says.
 */
export function ExtrasSection({ working, options, problems, disabled, pageWidthMm, onChange }: { working: Working; options: LayoutOptions; problems: readonly Problem[]; disabled: boolean; pageWidthMm: number; onChange: (next: Working) => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { layout } = working;
  const extras = extrasOf(layout);
  const { ranges } = options;
  const set = (next: readonly Extra[], files: Readonly<Record<string, string>> = working.extraImageFileIds): void => onChange({ ...working, layout: withExtras(layout, next), extraImageFileIds: alignedImages(next, files) });
  const update = (id: string, change: (extra: Extra) => Extra): void => set(extras.map((extra) => (extra.id === id ? change(extra) : extra)));
  const full = extras.length >= ranges.extrasMax;
  const add = (kind: 'text' | 'image'): void => {
    const base = { id: nextExtraId(layout), area: 'bodyEnd', place: 'left', widthMm: kind === 'text' ? 100 : 40, maxHeightMm: kind === 'text' ? 20 : 25, spaceAboveMm: 6 } as const;
    set([...extras, kind === 'text' ? { ...base, kind, text: t('layouts.extras.defaultText'), size: 'normal', bold: false, color: 'text', align: 'left' } : { ...base, kind }]);
  };
  const placeChoices = (['left', 'center', 'right'] as const).map((value) => ({ value, label: t(`layouts.place.${value}`) }));
  const sideChoices = (['left', 'right'] as const).map((value) => ({ value, label: t(`layouts.place.${value}`) }));
  const groupNotes = problems.filter((problem) => problem.path === 'extras').map((problem) => problemWords(problem, i18n));

  return (
    <Group id="layout-g-extras" title={t('layouts.group.extras')}>
      <p className="muted">{t('layouts.extras.lead', { max: ranges.extrasMax })}</p>
      {groupNotes.map((note, index) => (
        <div key={index} className="field-error">
          {note}
        </div>
      ))}
      {!disabled && (
        <div className="cluster">
          <button type="button" className="btn" disabled={full} onClick={() => add('text')} data-testid="extras-add-text">
            {t('layouts.extras.addText')}
          </button>
          <button type="button" className="btn" disabled={full} onClick={() => add('image')} data-testid="extras-add-image">
            {t('layouts.extras.addImage')}
          </button>
          <span className="muted" data-testid="extras-count">
            {t('layouts.extras.count', { n: extras.length, max: ranges.extrasMax })}
          </span>
        </div>
      )}
      {extras.length === 0 && <p className="muted">{t('layouts.extras.none')}</p>}
      {extras.map((extra, index) => {
        const number = extras.slice(0, index + 1).filter((other) => other.kind === extra.kind).length;
        const name = t(extra.kind === 'text' ? 'layouts.extras.titleText' : 'layouts.extras.titleImage', { n: number });
        const notes = problems.filter((problem) => problem.path === `extras.${index}` || problem.path.startsWith(`extras.${index}.`)).map((problem) => problemWords(problem, i18n));
        const field = (path: string): string | undefined => {
          const problem = problems.find((entry) => entry.path === `extras.${index}.${path}`);
          return problem === undefined ? undefined : problemWords(problem, i18n);
        };
        const text = extra.text ?? '';
        const heading = extraHeadingId(extra.id);
        return (
          <section key={extra.id} className={styles['extraCard']} aria-labelledby={heading} data-testid={`extra-card-${extra.id}`} data-kind={extra.kind}>
            <div className={styles['extraHead']}>
              <h4 id={heading} className="h4" tabIndex={-1}>
                {name}
              </h4>
              {!disabled && (
                <button type="button" className="btn btn-sm" onClick={() => set(extras.filter((other) => other.id !== extra.id))} data-testid={`extra-remove-${extra.id}`}>
                  {t('layouts.extras.remove', { name })}
                </button>
              )}
            </div>
            {notes.map((note, at) => (
              <div key={at} className="field-error" data-testid="extra-problem">
                {note}
              </div>
            ))}
            <SelectInput
              label={t('layouts.extras.area', { name })}
              value={extra.area}
              choices={AREAS.map((area) => ({ value: area, label: t(`layouts.extras.area.${area}`) }))}
              disabled={disabled}
              error={field('area')}
              onChange={(area) => update(extra.id, (current) => inArea(current, area as ExtraArea, options, working, pageWidthMm))}
            />
            {free(extra) ? (
              <>
                <SelectInput
                  label={t('layouts.free.anchor', { name })}
                  value={extra.anchor ?? 'left'}
                  choices={sideChoices}
                  disabled={disabled}
                  error={field('anchor')}
                  hint={t('layouts.free.anchorHint')}
                  onChange={(anchor) => {
                    if (anchor === (extra.anchor ?? 'left')) return;
                    // The element stays where it is: the distance is measured from the other side now.
                    update(extra.id, (current) => ({ ...current, anchor: anchor === 'right' ? 'right' : 'left', xMm: Math.round((pageWidthMm - (current.xMm ?? 0) - current.widthMm) * 10) / 10 }));
                  }}
                />
                <div className={styles['pair']}>
                  <NumberInput label={t('layouts.free.x', { name })} value={extra.xMm ?? 0} step={0.5} min={ranges.freeXMm.min} max={ranges.freeXMm.max} disabled={disabled} error={field('xMm')} onChange={(xMm) => update(extra.id, (current) => ({ ...current, xMm }))} />
                  <NumberInput label={t('layouts.free.y', { name })} value={extra.yMm ?? 0} step={0.5} min={ranges.freeYMm.min} max={ranges.freeYMm.max} disabled={disabled} error={field('yMm')} onChange={(yMm) => update(extra.id, (current) => ({ ...current, yMm }))} />
                </div>
                <div className={styles['pair']}>
                  <NumberInput label={t('layouts.free.width', { name })} value={extra.widthMm} step={0.5} min={ranges.frameWidthMm.min} max={ranges.frameWidthMm.max} disabled={disabled} error={field('widthMm')} onChange={(widthMm) => update(extra.id, (current) => ({ ...current, widthMm }))} />
                  <NumberInput label={t('layouts.free.maxHeight', { name })} value={extra.maxHeightMm} step={0.5} min={ranges.frameMaxHeightMm.min} max={ranges.frameMaxHeightMm.max} disabled={disabled} error={field('maxHeightMm')} onChange={(maxHeightMm) => update(extra.id, (current) => ({ ...current, maxHeightMm }))} />
                </div>
              </>
            ) : (
              <>
                <SelectInput label={t('layouts.extras.place', { name })} value={extra.place ?? 'left'} choices={placeChoices} disabled={disabled} error={field('place')} hint={t('layouts.extras.bodyEndHint')} onChange={(place) => update(extra.id, (current) => ({ ...current, place: place === 'center' ? 'center' : place === 'right' ? 'right' : 'left' }))} />
                <div className={styles['pair']}>
                  <NumberInput label={t('layouts.free.width', { name })} value={extra.widthMm} step={0.5} min={ranges.extraBodyWidthMm.min} max={ranges.extraBodyWidthMm.max} disabled={disabled} error={field('widthMm')} onChange={(widthMm) => update(extra.id, (current) => ({ ...current, widthMm }))} />
                  <NumberInput label={t('layouts.free.maxHeight', { name })} value={extra.maxHeightMm} step={0.5} min={ranges.extraBodyMaxHeightMm.min} max={ranges.extraBodyMaxHeightMm.max} disabled={disabled} error={field('maxHeightMm')} onChange={(maxHeightMm) => update(extra.id, (current) => ({ ...current, maxHeightMm }))} />
                </div>
                <NumberInput label={t('layouts.extras.spaceAbove', { name })} value={extra.spaceAboveMm ?? 0} step={0.5} min={ranges.extraSpaceAboveMm.min} max={ranges.extraSpaceAboveMm.max} disabled={disabled} error={field('spaceAboveMm')} onChange={(spaceAboveMm) => update(extra.id, (current) => ({ ...current, spaceAboveMm }))} />
              </>
            )}
            {extra.kind === 'text' ? (
              <>
                <Field label={t('layouts.extras.text', { name })} error={field('text')} hint={`${t('layouts.extras.textHint', { max: ranges.extraTextLength.max })} ${t('layouts.extras.textCount', { n: text.length, max: ranges.extraTextLength.max })}`}>
                  {(aria) => <textarea className="input" rows={3} {...aria} value={text} maxLength={ranges.extraTextLength.max} disabled={disabled} onChange={(event) => update(extra.id, (current) => ({ ...current, text: event.target.value }))} />}
                </Field>
                <div className={styles['pair']}>
                  <SelectInput label={t('layouts.extras.size', { name })} value={extra.size ?? 'normal'} choices={(['smaller', 'normal', 'larger'] as const).map((value) => ({ value, label: t(`layouts.extras.size.${value}`) }))} disabled={disabled} error={field('size')} onChange={(size) => update(extra.id, (current) => ({ ...current, size: size === 'smaller' ? 'smaller' : size === 'larger' ? 'larger' : 'normal' }))} />
                  <SelectInput label={t('layouts.extras.color', { name })} value={extra.color ?? 'text'} choices={(['text', 'accent'] as const).map((value) => ({ value, label: t(`layouts.extras.color.${value}`) }))} disabled={disabled} error={field('color')} onChange={(color) => update(extra.id, (current) => ({ ...current, color: color === 'accent' ? 'accent' : 'text' }))} />
                </div>
                <div className={styles['pair']}>
                  <SelectInput label={t('layouts.extras.align', { name })} value={extra.align ?? 'left'} choices={(['left', 'center', 'right'] as const).map((value) => ({ value, label: t(`layouts.extras.align.${value}`) }))} disabled={disabled} error={field('align')} onChange={(align) => update(extra.id, (current) => ({ ...current, align: align === 'center' ? 'center' : align === 'right' ? 'right' : 'left' }))} />
                  <CheckInput label={t('layouts.extras.bold', { name })} checked={extra.bold === true} disabled={disabled} onChange={(bold) => update(extra.id, (current) => ({ ...current, bold }))} />
                </div>
              </>
            ) : (
              <>
                <ImageControl
                  fileId={working.extraImageFileIds[extra.id] ?? null}
                  disabled={disabled}
                  onFileId={(fileId) => {
                    const { [extra.id]: _old, ...others } = working.extraImageFileIds;
                    set(extras, fileId === null ? others : { ...others, [extra.id]: fileId });
                  }}
                  purpose="logo"
                  testId={`extra-image-${extra.id}`}
                  labels={{ title: t('layouts.extras.image', { name }), none: t('layouts.extras.imageNone'), alt: t('layouts.extras.imageAlt', { n: index + 1 }), upload: t('layouts.extras.imageUpload'), remove: t('layouts.extras.imageRemove'), uploading: t('layouts.extras.imageUploading') }}
                />
                <p className="hint">{t('layouts.extras.imageHint')}</p>
              </>
            )}
          </section>
        );
      })}
    </Group>
  );
}
