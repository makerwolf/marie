import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { callCommand } from '../../api/client';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import type { LedgerLine, ReportPart } from './yearEndModel';
import styles from './YearEnd.module.css';

const PAGE = 50;

/** Where a ledger line leads: the receipt, the invoice, else the journal entry. */
function Origin({ line }: { line: LedgerLine }) {
  const { t } = useI18n();
  if (line.receiptId !== null) return <Link to="/receipts/$receiptId" params={{ receiptId: line.receiptId }}>{t('yearEnd.lines.receipt')}</Link>;
  if (line.documentId !== null) return <Link to="/invoices/$invoiceId" params={{ invoiceId: line.documentId }}>{t('yearEnd.lines.invoice')}</Link>;
  return <Link to="/journal/$entryId" params={{ entryId: line.entryId }}>{t('yearEnd.lines.entry')}</Link>;
}

/** The ledger lines behind one account of a report line, paged ("Weitere laden"). */
export function LedgerLines({ year, accountId, part, name, currency }: { year: number; accountId: string; part: ReportPart | null; name: string; currency: string }) {
  const { t, date, money } = useI18n();
  const query = useInfiniteQuery({
    queryKey: ['command', 'annual_report.lines', { year, accountId, part }] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => callCommand('annual_report.lines', { year, accountId, ...(part !== null && { part }), limit: PAGE, ...(pageParam !== undefined && { cursor: pageParam }) }, { signal }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 0,
  });
  if (query.isError) return <ErrorNotice error={query.error} />;
  if (query.isPending) {
    return (
      <p role="status" className="muted">
        {t('yearEnd.lines.loading')}
      </p>
    );
  }
  const lines = query.data.pages.flatMap((page) => page.lines);
  const count = query.data.pages[0]?.total.count ?? lines.length;
  if (lines.length === 0) return <p className="muted">{t('yearEnd.lines.empty')}</p>;
  return (
    <div className="stack-sm">
      {part === 'non_deductible_share' && <p className={styles['sub']}>{t('yearEnd.lines.shareNote')}</p>}
      <ul className={styles['ledger']} aria-label={t('yearEnd.lines.caption', { name })} data-testid="ledger-lines">
        {lines.map((line, index) => (
          <li key={`${line.entryId}-${index}`} className={styles['ledgerLine']} data-testid="ledger-line">
            <span>{date(line.entryDate)}</span>
            <span className={styles['text']}>{line.description === '' ? t('journal.noDescription') : line.description}</span>
            <span className={line.amount < 0 ? 'num neg' : 'num'}>{money(line.amount, currency)}</span>
            <Origin line={line} />
          </li>
        ))}
      </ul>
      <p className={styles['sub']}>{t('yearEnd.lines.count', { shown: String(lines.length), count: String(count) })}</p>
      {query.hasNextPage && (
        <button type="button" className="btn btn-sm" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          {t('yearEnd.lines.more')}
        </button>
      )}
    </div>
  );
}
