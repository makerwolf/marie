import { useQuery } from '@tanstack/react-query';
import { useId } from 'react';
import { callCommand } from '../../api/client';
import { useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import type { ExtraFilter } from '../filters';
import styles from './Inquiries.module.css';
import type { InquirySubjectKind } from './inquiryModel';

/** The most things `inquiry.for_subjects` takes at once. */
const CHUNK = 200;

const EMPTY: ReadonlyMap<string, number> = new Map();

/** Whether the person may read inquiries: marks, filters and hints show only then. */
export function useCanReadInquiries(): boolean {
  return useSession().scopes.includes('inquiries:read');
}

/**
 * For the things a list shows: how many inquiries about each are not done (ADR-0048 section 5). One call per 200 ids, only with `inquiries:read`;
 * a failed call shows no marks (an inquiry holds nothing up). The list commands themselves stay as they are.
 */
export function useInquiryMarks(kind: InquirySubjectKind, ids: readonly string[]): ReadonlyMap<string, number> {
  const enabled = useCanReadInquiries() && ids.length > 0;
  const key = [...new Set(ids)].sort();
  const query = useQuery({
    queryKey: ['command', 'inquiry.for_subjects', 'marks', kind, key],
    enabled,
    staleTime: 10_000,
    queryFn: async ({ signal }) => {
      const found = new Map<string, number>();
      for (let start = 0; start < key.length; start += CHUNK) {
        const result = await callCommand('inquiry.for_subjects', { kind, ids: key.slice(start, start + CHUNK) }, { signal });
        for (const subject of result.subjects) found.set(subject.id, subject.open);
      }
      return found;
    },
  });
  return enabled ? (query.data ?? EMPTY) : EMPTY;
}

/** The ids of the things of one kind with an inquiry that is not done; only asked for while `enabled` (the filter is on). */
export function useOpenInquiryIds(kind: InquirySubjectKind, enabled: boolean) {
  const can = useCanReadInquiries();
  return useQuery({
    queryKey: ['command', 'inquiry.open_subjects', kind],
    enabled: enabled && can,
    staleTime: 0,
    queryFn: ({ signal }) => callCommand('inquiry.open_subjects', { kind }, { signal }),
  });
}

/** The small mark of a row: a speech-bubble icon with its count in words for assistive technology and as a tooltip, never colour alone. */
export function InquiryMark({ count }: { count: number }) {
  const { t } = useI18n();
  const label = t('inq.mark', { count });
  return (
    <span className={styles['listMark']} title={label} data-testid="inquiry-mark">
      <Icon name="inquiry" size={14} />
      <span className="visually-hidden">{label}</span>
    </span>
  );
}

/** The mark of one thing in a list, or nothing. */
export function MarkOf({ marks, id }: { marks: ReadonlyMap<string, number>; id: string }) {
  const count = marks.get(id);
  return count === undefined ? null : <InquiryMark count={count} />;
}

/** The choice "Mit offener Rückfrage" next to the other filters of a list; nothing without `inquiries:read`. */
export function OpenInquiryFilter({ checked, onChange, capped = false }: { checked: boolean; onChange: (value: boolean) => void; capped?: boolean }) {
  const { t } = useI18n();
  const id = useId();
  const can = useCanReadInquiries();
  if (!can) return null;
  return (
    <div className="field">
      <label className={styles['filterCheck']} htmlFor={id}>
        <input id={id} type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} data-testid="open-inquiry-filter" />
        <span>{t('inq.filter.open')}</span>
      </label>
      {checked && capped && (
        <p className="hint" data-testid="open-inquiry-capped">
          {t('inq.filter.capped')}
        </p>
      )}
    </div>
  );
}

/** The choice "Mit offener Rückfrage" as a filter of the list toolbar (ADR-0055); undefined without `inquiries:read`. */
export function useOpenInquiryExtra(checked: boolean, onChange: (value: boolean) => void, capped = false): ExtraFilter | undefined {
  const { t } = useI18n();
  const can = useCanReadInquiries();
  if (!can) return undefined;
  return {
    key: 'open-inquiry',
    control: <OpenInquiryFilter checked={checked} onChange={onChange} capped={capped} />,
    chip: checked ? t('inq.filter.open') : undefined,
    onRemove: () => onChange(false),
  };
}
