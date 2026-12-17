import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { Field } from '../../ui/Field';
import { followedSize, problemAt, problemWords, withBlockSize, type Layout, type LayoutOptions, type Problem } from './model';
import { bodyIdOf, headingIdOf, type Mark, type SectionId } from './sections';
import styles from './Layouts.module.css';

/** A number typed in a field. What is typed stays as typed; a value that is a number goes to the layout, and the server's check says if it is in range. */
export function NumberInput({ label, value, onChange, min, max, step = 1, disabled, error, hint }: { label: string; value: number; onChange: (value: number) => void; min?: number; max?: number; step?: number; disabled?: boolean; error?: string | undefined; hint?: ReactNode }) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    if (Number(text.replace(',', '.')) !== value) setText(String(value));
    // Only when the layout's value changes (another version, discard): not on every key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <Field label={label} error={error} hint={hint}>
      {(aria) => (
        <input
          className="input"
          type="number"
          inputMode="decimal"
          step={step}
          {...(min !== undefined && { min })}
          {...(max !== undefined && { max })}
          {...aria}
          value={text}
          disabled={disabled}
          onChange={(event) => {
            setText(event.target.value);
            const parsed = Number(event.target.value.replace(',', '.'));
            if (event.target.value.trim() !== '' && Number.isFinite(parsed)) onChange(parsed);
          }}
          onBlur={() => setText(String(value))}
        />
      )}
    </Field>
  );
}

/**
 * A size in points. An empty field follows something else and shows as a placeholder what that comes to; a number is the size on paper.
 * `value` is the size set now (undefined: it follows), `followed` the text of the size it follows.
 */
export function PointSizeField({ label, value, followed, followsHint, ownHint, min, max, error, disabled, testId, onChange }: { label: string; value: number | undefined; followed: string; followsHint: string; ownHint: string; min: number; max: number; error: string | undefined; disabled: boolean; testId: string; onChange: (value: number | undefined) => void }) {
  const [text, setText] = useState(value === undefined ? '' : String(value));
  useEffect(() => {
    setText((current) => {
      const typed = current.trim() === '' ? undefined : Number(current.replace(',', '.'));
      return typed === value ? current : value === undefined ? '' : String(value);
    });
  }, [value]);
  return (
    <Field label={label} error={error} hint={value === undefined ? followsHint : ownHint}>
      {(aria) => (
        <input
          className="input"
          type="number"
          inputMode="decimal"
          step={0.5}
          min={min}
          max={max}
          {...aria}
          value={text}
          placeholder={followed}
          disabled={disabled}
          data-testid={testId}
          onChange={(event) => {
            setText(event.target.value);
            if (event.target.value.trim() === '') return onChange(undefined);
            const parsed = Number(event.target.value.replace(',', '.'));
            if (Number.isFinite(parsed)) onChange(parsed);
          }}
        />
      )}
    </Field>
  );
}

/**
 * The type size of one block. An empty field follows the base size, and shows as a placeholder what that comes to; a number is the size on paper.
 * `label` is the whole label of the field; without it the label is "<name>: type size (pt)".
 */
export function BlockSizeInput({ block, name, label, layout, options, problems, disabled, onChange }: { block: string; name: string; label?: string; layout: Layout; options: LayoutOptions; problems: readonly Problem[]; disabled: boolean; onChange: (next: Layout) => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const range = options.blockSizes.find((entry) => entry.block === block);
  if (range === undefined) return null;
  const followed = i18n.number(followedSize(range.standardPt, layout.type.baseSizePt));
  const problem = problemAt(problems, `type.sizes.${block}`);
  return (
    <PointSizeField
      label={label ?? t('layouts.size.label', { name })}
      value={layout.type.sizes?.[block]}
      followed={followed}
      followsHint={t('layouts.size.follows', { size: followed })}
      ownHint={t('layouts.size.own', { size: followed })}
      min={range.min}
      max={range.max}
      error={problem === undefined ? undefined : problemWords(problem, i18n)}
      disabled={disabled}
      testId={`block-size-${block}`}
      onChange={(size) => onChange(withBlockSize(layout, block, size))}
    />
  );
}

export interface Choice {
  readonly value: string;
  readonly label: string;
  /** Choices with the same group stand together under its name (a group of options in the select). */
  readonly group?: string;
}

export function SelectInput({ label, value, onChange, choices, disabled, error, hint }: { label: string; value: string; onChange: (value: string) => void; choices: readonly Choice[]; disabled?: boolean; error?: string | undefined; hint?: ReactNode }) {
  return (
    <Field label={label} error={error} hint={hint}>
      {(aria) => (
        <select className="select" {...aria} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
          {choices
            .filter((choice) => choice.group === undefined)
            .map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          {[...new Set(choices.map((choice) => choice.group).filter((group): group is string => group !== undefined))].map((group) => (
            <optgroup key={group} label={group}>
              {choices
                .filter((choice) => choice.group === group)
                .map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
      )}
    </Field>
  );
}

export function CheckInput({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

/** A button with a short visible sign and the full action as its name. */
export function SignButton({ sign, label, onClick, disabled }: { sign: string; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className={`btn btn-sm ${styles['sign']}`} disabled={disabled} onClick={onClick}>
      <span aria-hidden="true">{sign}</span>
      <span className="visually-hidden">{label}</span>
    </button>
  );
}

/** What the sections of the panel share: the one that is open (at most one), how to toggle it, and the problem marks of the headings. */
export interface AccordionState {
  readonly open: SectionId | undefined;
  readonly onToggle: (section: SectionId) => void;
  readonly marks: ReadonlyMap<SectionId, Mark>;
}
export const AccordionContext = createContext<AccordionState>({ open: undefined, onToggle: () => undefined, marks: new Map() });

/**
 * One section of the panel: a heading with a button that opens and closes it (solo mode: the state lives in the editor, where the
 * selection on the page is too), and what belongs to it. The body stays in the document while closed, so typed values are kept.
 */
export function Group({ section, title, children }: { section: SectionId; title: string; children: ReactNode }) {
  const { t } = useI18n();
  const { open, onToggle, marks } = useContext(AccordionContext);
  const isOpen = open === section;
  const mark = marks.get(section);
  const id = headingIdOf(section);
  return (
    <div className={styles['group']} data-section={section} data-open={isOpen ? 'true' : 'false'}>
      <h3 className={`h3 ${styles['sectionHeading']}`}>
        <button type="button" id={id} className={styles['sectionButton']} aria-expanded={isOpen} aria-controls={bodyIdOf(section)} onClick={() => onToggle(section)}>
          <span className={styles['chevron']} aria-hidden="true" />
          <span className={styles['sectionTitle']}>{title}</span>
          {mark !== undefined && (
            <>
              <span className={`${styles['mark']} ${styles[mark === 'error' ? 'markError' : 'markHint']}`} aria-hidden="true" data-testid={`section-mark-${section}`} data-mark={mark} />
              <span className="visually-hidden">{`, ${t(mark === 'error' ? 'layouts.section.markError' : 'layouts.section.markHint')}`}</span>
            </>
          )}
        </button>
      </h3>
      <div id={bodyIdOf(section)} className={styles['sectionBody']} hidden={!isOpen}>
        <div className="stack">{children}</div>
      </div>
    </div>
  );
}
