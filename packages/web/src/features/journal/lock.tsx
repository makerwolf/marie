/**
 * Why an entry cannot be changed, said where the entry is shown. The server locks every entry that has VAT in the period of
 * a submitted return, or a period the person filed in another system (no reversal, no posting into the period, see `period_filed`): here the person sees that, and which
 * period it is, with a link. The information is the read-only list of submitted returns (`vat_return.list`); the browser
 * only compares dates, the server remains the one that decides.
 */
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { CommandOutput } from '../../api/client';
import { commandQuery } from '../../api/hooks';
import { useI18n, type Translator } from '../../i18n';
import { Alert } from '../../ui/Alert';
import { periodName, periodParams, type PeriodRef } from '../vat/vatModel';
import { useEntry, type Entry } from './shared';

type SubmittedFiling = CommandOutput<'vat_return.list'>['filings'][number];

export interface EntryLockInfo {
  readonly filingId: string;
  readonly from: string;
  readonly to: string;
  readonly submittedOn: string | null;
  /** `external`: the person filed the period in another system; MARIE has no figures for it. */
  readonly origin: 'marie' | 'external';
  readonly ref: PeriodRef;
}

/** The period of a filing as the VAT screens name it: a month, or a quarter. */
export function periodRefOf(filing: Pick<SubmittedFiling, 'period'>): PeriodRef {
  const year = Number(filing.period.from.slice(0, 4));
  const month = Number(filing.period.from.slice(5, 7));
  return filing.period.kind === 'month' ? { kind: 'month', year, number: month } : { kind: 'quarter', year, number: Math.ceil(month / 3) };
}

/**
 * The submitted returns whose period holds a tax line of the entry: the tax point of the line, or the entry date without one
 * (the rule of the database). An entry with no tax line is never locked by a return.
 */
export function locksOf(entry: Pick<Entry, 'entryDate' | 'lines'>, filings: readonly SubmittedFiling[]): EntryLockInfo[] {
  const dates = entry.lines.flatMap((line) => (line.tax === undefined ? [] : [line.tax.pointDate ?? entry.entryDate]));
  if (dates.length === 0) return [];
  return filings
    .filter((filing) => filing.status === 'submitted' && dates.some((date) => filing.period.from <= date && date <= filing.period.to))
    .map((filing) => ({ filingId: filing.id, from: filing.period.from, to: filing.period.to, submittedOn: filing.submittedOn, origin: filing.origin, ref: periodRefOf(filing) }));
}

export function useSubmittedFilings() {
  return useQuery(commandQuery('vat_return.list', { status: 'submitted', limit: 200 }, 10_000));
}

function PeriodLink({ lock, i18n }: { lock: EntryLockInfo; i18n: Translator }) {
  const name = periodName(i18n, lock.ref, lock.from);
  return (
    <Link to="/vat/$kind/$year/$number" params={periodParams(lock.ref)}>
      {i18n.t('lock.openPeriod', { period: name })}
    </Link>
  );
}

/** The notice on the entry page. Nothing for an entry that no submitted return locks. */
export function EntryLock({ entry }: { entry: Entry }) {
  const i18n = useI18n();
  const { t, date } = i18n;
  const filings = useSubmittedFilings();
  if (entry.status === 'draft' && entry.lines.every((line) => line.tax === undefined)) return null;
  const locks = locksOf(entry, filings.data?.filings ?? []);
  if (locks.length === 0) return null;
  return (
    <Alert kind="info" title={locks.every((lock) => lock.origin === 'external') ? t('lock.title.external') : t('lock.title')} live={false}>
      {locks.map((lock) => (
        <p key={lock.filingId} data-testid="entry-lock">
          {t(entry.status === 'posted' ? (lock.origin === 'external' ? 'lock.posted.external' : 'lock.posted') : lock.origin === 'external' ? 'lock.draft.external' : 'lock.draft', {
            period: periodName(i18n, lock.ref, lock.from),
            from: date(lock.from),
            to: date(lock.to),
            submittedOn: lock.submittedOn === null ? '–' : date(lock.submittedOn),
          })}{' '}
          <PeriodLink lock={lock} i18n={i18n} />
        </p>
      ))}
    </Alert>
  );
}

/** One line under an entry in a list (the receipt page): loads the entry and says only what matters. */
export function EntryLockNote({ entryId }: { entryId: string }) {
  const i18n = useI18n();
  const entry = useEntry(entryId);
  const filings = useSubmittedFilings();
  if (entry.data === undefined) return null;
  const locks = locksOf(entry.data, filings.data?.filings ?? []);
  if (locks.length === 0) return null;
  return (
    <>
      {locks.map((lock) => (
        <span key={lock.filingId} className="muted" data-testid="entry-lock-note">
          {' · '}
          {i18n.t(lock.origin === 'external' ? 'lock.note.external' : 'lock.note', { period: periodName(i18n, lock.ref, lock.from) })} <PeriodLink lock={lock} i18n={i18n} />
        </span>
      ))}
    </>
  );
}
