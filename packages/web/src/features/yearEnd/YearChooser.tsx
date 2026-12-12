import { useId } from 'react';
import { useI18n } from '../../i18n';
import { yearChoices } from '../assets/AssetRegister';

/** The choice of a year on the pages of the year-end: one step back, the list, one step on. */
export function YearChooser({ year, onChange }: { year: number; onChange: (year: number) => void }) {
  const { t } = useI18n();
  const yearId = useId();
  const years = yearChoices(year, new Date().getFullYear());
  return (
    <div className="cluster">
      <button type="button" className="btn btn-sm" onClick={() => onChange(year - 1)} aria-label={t('yearEnd.year.prev')}>
        ‹
      </button>
      <div className="field">
        <label htmlFor={yearId} className="visually-hidden">
          {t('yearEnd.year')}
        </label>
        <select id={yearId} className="select" value={year} onChange={(event) => onChange(Number(event.target.value))}>
          {years.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </div>
      <button type="button" className="btn btn-sm" onClick={() => onChange(year + 1)} aria-label={t('yearEnd.year.next')}>
        ›
      </button>
    </div>
  );
}
