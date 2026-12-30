import { useI18n, type MessageKey } from '../../i18n';
import type { Unit } from './model';

/** The units in the order of the list, by group. `own` is a unit the person names. */
const GROUPS: readonly { readonly label: MessageKey; readonly units: readonly Unit[] }[] = [
  { label: 'invoice.unit.group.count', units: ['piece', 'set', 'flat'] },
  { label: 'invoice.unit.group.time', units: ['minute', 'hour', 'day', 'week', 'month', 'year'] },
  { label: 'invoice.unit.group.length', units: ['m', 'lfm', 'km', 'm2', 'm3'] },
  { label: 'invoice.unit.group.weight', units: ['g', 'kg', 't', 'l'] },
  { label: 'invoice.unit.group.own', units: ['own'] },
];

/** As many characters as the server takes. */
const UNIT_NAME_MAX = 20;

/** What a unit is called on the screen: an own unit by its name. */
export function useUnitText(): (of: { readonly unit: Unit; readonly unitName?: string | null | undefined }) => string {
  const { t } = useI18n();
  return ({ unit, unitName }) => (unit === 'own' && unitName != null && unitName !== '' ? unitName : t(`invoice.unit.${unit}`));
}

/** The choice of a unit, and below it the name when the person's own unit is chosen. The label of the choice is the caller's; the name has one of its own. */
export function UnitField({
  unit,
  unitName,
  unset,
  invalid,
  disabled = false,
  id,
  onChange,
  ...aria
}: {
  /** Null while none is chosen, where that can be (then `unset` says so). */
  unit: Unit | null;
  unitName: string;
  unset?: string;
  /** The own unit has no name yet and the person was told so. */
  invalid: boolean;
  disabled?: boolean;
  id: string;
  'aria-describedby'?: string | undefined;
  'aria-invalid'?: true | undefined;
  onChange: (patch: { unit?: Unit; unitName?: string }) => void;
}) {
  const { t } = useI18n();
  const nameId = `${id}-name`;
  const errorId = `${id}-name-error`;
  return (
    <>
      <select id={id} className="select" {...aria} value={unit ?? ''} disabled={disabled} onChange={(event) => onChange({ unit: event.target.value as Unit })}>
        {unit === null && (
          <option value="" disabled>
            {unset}
          </option>
        )}
        {GROUPS.map((group) => (
          <optgroup key={group.label} label={t(group.label)}>
            {group.units.map((key) => (
              <option key={key} value={key}>
                {t(`invoice.unit.${key}`)}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {unit === 'own' && (
        <>
          <label className="visually-hidden" htmlFor={nameId}>
            {t('invoice.unit.name')}
          </label>
          <input
            id={nameId}
            className="input"
            value={unitName}
            title={unitName}
            maxLength={UNIT_NAME_MAX}
            placeholder={t('invoice.unit.name.placeholder')}
            autoComplete="off"
            disabled={disabled}
            aria-invalid={invalid ? true : undefined}
            aria-describedby={invalid ? errorId : undefined}
            onChange={(event) => onChange({ unitName: event.target.value })}
          />
          {invalid && (
            <div className="field-error" id={errorId}>
              {t('invoice.unit.name.missing')}
            </div>
          )}
        </>
      )}
    </>
  );
}
