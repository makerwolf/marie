import { useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';

/** The built-in layout's key as the commands take it. */
export const MARIE_STANDARD = 'marie_standard';

/** What the layouts of the organization say about one draft's choice. */
export function useLayoutChoices() {
  const list = useQuery(commandQuery('layout.list', {}, 60_000));
  const layouts = list.data?.layouts ?? [];
  const hasOwn = layouts.some((layout) => !layout.builtIn);
  const standard = layouts.find((layout) => layout.isStandard) ?? layouts.find((layout) => layout.builtIn);
  const exists = (ref: string | null): boolean => ref !== null && layouts.some((layout) => (layout.builtIn ? layout.key === ref : layout.id === ref));
  const standardRef = standard === undefined ? null : standard.builtIn ? standard.key : standard.id;
  return { loaded: list.data !== undefined, layouts, hasOwn, standardName: standard?.name, standardRef, exists };
}

interface Props {
  /** The draft's choice: null (the standard), `marie_standard` or a layout id. */
  value: string | null;
  /** What the draft is drawn with now (`effectiveLayout.name`): named for a reopened document. */
  effectiveName: string;
  reopened: boolean;
  /** Where the document's layout comes from now (`effectiveLayout.source`): `contact` names the contact's default as the first option. */
  source?: 'draft' | 'snapshot' | 'contact' | 'standard' | undefined;
  disabled: boolean;
  onChange: (ref: string | null) => void;
}

/**
 * "Layout" on the draft of an invoice or an estimate (ADR-0050 slice 5). Shown only when the organization has an own layout: without one
 * the standard is the only choice and the screen stays as it was. A layout that was deleted since shows the standard, with a hint.
 */
export function LayoutChoice({ value, effectiveName, reopened, source, disabled, onChange }: Props) {
  const { t } = useI18n();
  const { loaded, layouts, hasOwn, standardName, exists } = useLayoutChoices();
  // The server names the contact's layout only while the draft follows it; once a layout is picked the first option keeps the name it had.
  const contactName = useRef<string | undefined>(undefined);
  if (value === null) contactName.current = source === 'contact' && !reopened ? effectiveName : undefined;
  if (!loaded || !hasOwn) return null;
  const gone = value !== null && !exists(value);
  const shown = gone ? '' : (value ?? '');
  const first =
    value === null && source === 'contact' && !reopened
      ? t('layout.choice.fromContact', { name: effectiveName })
      : value !== null && !reopened && contactName.current !== undefined
        ? t('layout.choice.fromContact', { name: contactName.current })
      : reopened
        ? t('layout.choice.asIssued', { name: effectiveName })
        : t('layout.choice.standard', { name: standardName ?? effectiveName });
  return (
    <div className="field" data-testid="layout-choice">
      <label htmlFor="doc-layout">{t('layout.choice.label')}</label>
      <select id="doc-layout" className="select" value={shown} disabled={disabled} aria-describedby={gone ? 'doc-layout-gone' : undefined} onChange={(event) => onChange(event.target.value === '' ? null : event.target.value)}>
        <option value="">{first}</option>
        {layouts.map((layout) => {
          const key = layout.builtIn ? (layout.key ?? MARIE_STANDARD) : (layout.id ?? '');
          return (
            <option key={key} value={key}>
              {layout.name}
            </option>
          );
        })}
      </select>
      {gone && (
        <div className="hint" id="doc-layout-gone" data-testid="layout-choice-gone">
          {t('layout.choice.gone')}
        </div>
      )}
    </div>
  );
}
