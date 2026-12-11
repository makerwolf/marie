import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { ActivitySubjectLink } from '../agents/ActivitySubject';
import { isWordedCommand } from './activityWords';

type Entry = CommandOutput<'member.list_activity'>['entries'][number];

const PAGE = 50;

/** What a command did, in words; a command without a sentence of its own shows its technical name. */
export function CommandWords({ command }: { command: string }) {
  const { t } = useI18n();
  return isWordedCommand(command) ? <>{t(`members.activity.do.${command}`)}</> : <code>{command}</code>;
}

/**
 * What a member (above all a tax advisor who books) did, and what their agents did, newest first (ADR-0048 section 4). Opening the page marks the
 * newest entry as seen once the first page is there; the entries that were new stay marked until the person leaves the page.
 */
export function MemberActivityPage({ memberId }: { memberId: string }) {
  const { t, dateTime } = useI18n();
  const client = useQueryClient();
  const members = useCommandQuery('member.list', {}, { staleTime: 0 });
  const member = members.data?.members.find((candidate) => candidate.id === memberId);
  const query = useInfiniteQuery({
    queryKey: ['command', 'member.list_activity', memberId] as const,
    queryFn: ({ pageParam }) => callCommand('member.list_activity', { memberId, limit: PAGE, ...(pageParam !== undefined && { beforeSeq: pageParam }) }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => last.nextBeforeSeq ?? undefined,
    staleTime: 0,
  });
  const mark = useMutation({
    mutationFn: (seq: number) => callCommand('member.mark_activity_seen', { memberId, seq }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['command', 'member.list'] }),
  });
  // What was new when the page opened: the mark of the first answer. It stays while the page is open, although the page raises the mark itself.
  const [seenBefore, setSeenBefore] = useState<number | undefined>(undefined);
  const marked = useRef(false);
  const first = query.data?.pages[0];
  useEffect(() => {
    if (first === undefined || marked.current) return;
    marked.current = true;
    setSeenBefore(first.seenSeq);
    const newest = first.entries[0]?.seq;
    if (newest !== undefined && newest > first.seenSeq) mark.mutate(newest);
    // The mutation object changes on every render; the page marks once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first]);

  const rows: Entry[] = query.data?.pages.flatMap((page) => page.entries) ?? [];
  const name = member?.name ?? '';
  return (
    <>
      <PageHeader title={name === '' ? t('members.activity.title.plain') : t('members.activity.title', { name })} lead={t('members.activity.lead')} />
      <div className="stack">
        <p>
          <Link to="/settings/members" className="btn btn-quiet btn-sm">
            {t('members.activity.back')}
          </Link>
        </p>
        {query.isError && query.data === undefined ? (
          <ErrorNotice error={query.error} />
        ) : query.data === undefined ? (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        ) : rows.length === 0 ? (
          <p>{t('members.activity.empty')}</p>
        ) : (
          <div className="table-wrap" role="region" tabIndex={0} aria-label={t('members.activity.caption', { name })}>
            <table data-testid="member-activity">
              <caption className="visually-hidden">{t('members.activity.caption', { name })}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('agents.activity.col.time')}</th>
                  <th scope="col">{t('members.activity.col.what')}</th>
                  <th scope="col">{t('agents.activity.col.how')}</th>
                  <th scope="col">{t('agents.activity.col.target')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((entry) => {
                  const fresh = seenBefore !== undefined && entry.seq > seenBefore;
                  return (
                    <tr key={entry.seq} data-activity-seq={entry.seq} data-new={fresh}>
                      <td>
                        {dateTime(entry.occurredAt)}
                        {fresh && (
                          <>
                            {' '}
                            <span className="status status-r-ready">{t('members.activity.new')}</span>
                          </>
                        )}
                      </td>
                      <td>
                        <CommandWords command={entry.command} />
                      </td>
                      <td>{entry.viaAgent ? (entry.clientName === null ? t('members.activity.viaAgent') : t('members.activity.viaAgentNamed', { client: entry.clientName })) : t('members.activity.self')}</td>
                      <td>
                        <ActivitySubjectLink subject={entry.subject} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {query.hasNextPage && (
          <div>
            <button type="button" className="btn btn-sm" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
              {query.isFetchingNextPage ? t('common.loading') : t('members.activity.more')}
            </button>
          </div>
        )}
      </div>
    </>
  );
}
