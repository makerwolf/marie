import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { fetchBytes } from '../../api/files';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { DocumentViewer } from '../receipts/viewer/DocumentViewer';
import { reasonText } from './importModel';
import styles from './Import.module.css';

export type ExceptionData = CommandOutput<'import_draft.list_exceptions'>;
export type ExceptionItem = ExceptionData['items'][number];
export type ExceptionGroup = ExceptionData['groups'][number];
export type Choice = ExceptionItem['choices'][number];
export type DecidedFilter = 'all' | 'undecided' | 'decided';
export type KindFilter = 'all' | 'voucher' | 'invoice';

export const itemKey = (item: { sourceKind: string; sourceId: string }): string => `${item.sourceKind}:${item.sourceId}`;

/** What the person does with the documents of the screen. The mutations live in the step, so a list that is rebuilt does not lose them. */
export interface Actions {
  readonly canWrite: boolean;
  readonly busy: boolean;
  readonly decide: (item: ExceptionItem, choice: Choice) => void;
  readonly undecide: (item: ExceptionItem) => void;
  readonly leaveOutGroup: (reason: string) => void;
}

const PAGE = 50;

/** The original file of the export for a document, shown with the viewer of the receipts. The bytes stay in the memory of this component only. */
function OriginalFile({ item }: { item: ExceptionItem }) {
  const { t } = useI18n();
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; bytes: ArrayBuffer; contentType: string }>({ status: 'loading' });
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });
    fetchBytes(`/api/import/sevdesk/files/${item.sourceKind}/${encodeURIComponent(item.sourceId)}`, controller.signal).then(
      ({ bytes, contentType }) => setState({ status: 'ready', bytes, contentType: contentType.split(';')[0]?.trim() ?? contentType }),
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ status: 'error', error });
      },
    );
    return () => controller.abort();
  }, [item.sourceKind, item.sourceId]);
  if (state.status === 'loading') {
    return (
      <p role="status" className="muted">
        {t('viewer.loading')}
      </p>
    );
  }
  if (state.status === 'error') return <ErrorNotice error={state.error} />;
  return (
    <div className={styles['original']} data-testid="import-exception-original">
      <DocumentViewer fileId={`import:${itemKey(item)}`} mimeType={state.contentType} fileName={t('import.exceptions.fileName')} bytes={state.bytes} defaultFit="width" />
    </div>
  );
}

function ExceptionRow({ item, actions, shown, onToggleOriginal }: { item: ExceptionItem; actions: Actions; shown: boolean; onToggleOriginal: () => void }) {
  const { t, date, amount, money } = useI18n();
  const titleId = useId();
  // The export names the currency of a document where it has one. Without a name, a document of a foreign or missing currency gets no euro sign.
  const foreign = item.reason === 'currency_foreign' || item.reason === 'currency_missing';
  const gross =
    item.gross === null
      ? '–'
      : item.currency === 'EUR'
        ? money(item.gross, 'EUR')
        : item.currency !== null
          ? `${amount(item.gross, item.currency)} ${item.currency}`
          : foreign
            ? t('import.exceptions.grossForeign', { amount: amount(item.gross, 'EUR') })
            : money(item.gross, 'EUR');
  return (
    <li className={styles['exItem']} data-testid={`import-exception-${item.sourceKind}-${item.sourceId}`} data-decision={item.decision ?? 'none'} aria-labelledby={titleId}>
      <div className={styles['exHead']}>
        <strong id={titleId}>{item.number ?? t('import.exceptions.noNumber')}</strong>
        <span className={styles['tags']}>
          <span className={styles['tag']}>{t(`import.exceptions.kind.${item.sourceKind}`)}</span>
          <span className={`${styles['tag']} ${item.decision !== null ? styles['tag-decided'] : ''}`} data-testid="import-exception-decision">
            {item.decision === null ? t('import.exceptions.decision.none') : t(`import.exceptions.decision.${item.decision}`)}
          </span>
        </span>
      </div>
      <dl className={styles['facts']}>
        <dt>{t('import.exceptions.date')}</dt>
        <dd>{item.date === null ? '–' : date(item.date)}</dd>
        <dt>{t('import.exceptions.contact')}</dt>
        <dd>{item.contactName ?? t('import.exceptions.noContact')}</dd>
        <dt>{t('import.exceptions.gross')}</dt>
        <dd>{gross}</dd>
        <dt>{t('import.exceptions.direction')}</dt>
        <dd>{item.direction === null ? '–' : t(`import.exceptions.direction.${item.direction}`)}</dd>
      </dl>
      <div className="cluster">
        {actions.canWrite &&
          item.choices.map((choice) => (
            <button key={choice} type="button" className="btn btn-sm" aria-pressed={item.decision === choice} disabled={actions.busy || item.decision === choice} onClick={() => actions.decide(item, choice)}>
              {t(`import.exceptions.choice.${choice}.short`)}
            </button>
          ))}
        {actions.canWrite && item.decision !== null && (
          <button type="button" className="btn btn-sm btn-quiet" disabled={actions.busy} onClick={() => actions.undecide(item)}>
            {t('import.exceptions.takeBack')}
          </button>
        )}
        {item.hasFile ? (
          <button type="button" className="btn btn-sm" aria-expanded={shown} onClick={onToggleOriginal}>
            {shown ? t('import.exceptions.hideOriginal') : t('import.exceptions.showOriginal')}
          </button>
        ) : (
          <span className="muted">{t('import.exceptions.noFile')}</span>
        )}
      </div>
      {shown && item.hasFile && <OriginalFile item={item} />}
    </li>
  );
}

/** The confirmation before every undecided document of a reason is left out. */
function LeaveAllDialog({ open, reason, count, busy, onConfirm, onClose }: { open: boolean; reason: string; count: number; busy: boolean; onConfirm: () => void; onClose: () => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const titleId = useId();
  return (
    <Dialog open={open} onClose={onClose} labelledBy={titleId}>
      <div className="stack">
        <h2 id={titleId} className="h3">
          {t('import.exceptions.leaveAll.title')}
        </h2>
        <p>{t('import.exceptions.leaveAll.body', { reason: reasonText(i18n, reason), code: reason, count })}</p>
        <p className="muted">{t('import.exceptions.choice.leave_out.body')}</p>
        <div className="cluster">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={onConfirm} data-testid="import-exceptions-leave-confirm">
            {t('import.exceptions.leaveAll.confirm', { count })}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function GroupList({ group, decided, kind, actions }: { group: ExceptionGroup; decided: DecidedFilter; kind: KindFilter; actions: Actions }) {
  const { t, number } = useI18n();
  const [shown, setShown] = useState<string | null>(null);
  const input = { reason: group.reason, limit: PAGE, ...(decided !== 'all' && { decided: decided === 'decided' }), ...(kind !== 'all' && { sourceKind: kind }) };
  // The pages are refetched together after a decision (`useRefreshImport`); the old pages stay on the screen until the new ones are there.
  const query = useInfiniteQuery({
    queryKey: ['command', 'import_draft.list_exceptions', 'pages', input] as const,
    queryFn: ({ pageParam, signal }) => callCommand('import_draft.list_exceptions', { ...input, ...(pageParam !== undefined && { after: pageParam }) }, { signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: 0,
  });
  if (query.isError && query.data === undefined) return <ErrorNotice error={query.error} />;
  if (query.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const items = query.data.pages.flatMap((page) => page.items);
  const total = query.data.pages[0]?.total ?? 0;
  return (
    <div className="stack-sm">
      {query.isError && <ErrorNotice error={query.error} />}
      {items.length === 0 ? (
        <p className="muted">{t('import.exceptions.empty')}</p>
      ) : (
        <ul className={styles['blocks']} aria-label={t('import.exceptions.list', { reason: group.reason })}>
          {items.map((item) => (
            <ExceptionRow key={itemKey(item)} item={item} actions={actions} shown={shown === itemKey(item)} onToggleOriginal={() => setShown((current) => (current === itemKey(item) ? null : itemKey(item)))} />
          ))}
        </ul>
      )}
      <p className="hint" role="status">
        {t('import.exceptions.shown', { shown: number(items.length), total: number(total) })}
      </p>
      {query.hasNextPage && (
        <div>
          <button type="button" className="btn" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
            {t('import.exceptions.more')}
          </button>
        </div>
      )}
    </div>
  );
}

/** One reason: what it says, how many documents, what may be done with them, and (opened) the documents. */
export function GroupSection({ group, open, onToggle, decided, kind, actions }: { group: ExceptionGroup; open: boolean; onToggle: () => void; decided: DecidedFilter; kind: KindFilter; actions: Actions }) {
  const i18n = useI18n();
  const { t, number } = i18n;
  const base = useId();
  const [confirm, setConfirm] = useState(false);
  const canLeaveAll = actions.canWrite && group.choices.includes('leave_out') && group.undecided > 0;
  return (
    <section className={styles['block']} aria-labelledby={`${base}-title`} data-testid={`import-exception-group-${group.reason}`} data-open={open}>
      <div className="stack-sm">
        <div className={styles['blockHead']}>
          <h3 id={`${base}-title`} className="h4">
            {reasonText(i18n, group.reason)} <code className={styles['code']}>{group.reason}</code>
          </h3>
          <span className={styles['tags']}>
            <span className={styles['tag']}>{t('import.exceptions.group.total', { count: group.total, number: number(group.total) })}</span>
            <span className={`${styles['tag']} ${group.undecided === 0 ? styles['tag-decided'] : ''}`} data-testid="import-exception-group-undecided">
              {t('import.exceptions.group.undecided', { count: group.undecided, number: number(group.undecided) })}
            </span>
          </span>
        </div>
        <div>
          <p className="h5">{t('import.exceptions.choices.title')}</p>
          <ul className={styles['list']}>
            {group.choices.map((choice) => (
              <li key={choice}>
                <strong>{t(`import.exceptions.choice.${choice}.title`)}</strong>: {t(`import.exceptions.choice.${choice}.body`)}
              </li>
            ))}
          </ul>
          {group.choices.length === 1 && <p className="hint">{t('import.exceptions.choices.onlyLeaveOut')}</p>}
        </div>
        <div className="cluster">
          {canLeaveAll && (
            <button type="button" className="btn" disabled={actions.busy} onClick={() => setConfirm(true)} data-testid="import-exceptions-leave-all">
              {t('import.exceptions.leaveAll.button', { count: group.undecided })}
            </button>
          )}
          <button type="button" className="btn" aria-expanded={open} aria-controls={`${base}-list`} onClick={onToggle}>
            {open ? t('import.exceptions.group.hide') : t('import.exceptions.group.show')}
          </button>
        </div>
      </div>
      <div id={`${base}-list`} hidden={!open}>
        {open && <GroupList group={group} decided={decided} kind={kind} actions={actions} />}
      </div>
      <LeaveAllDialog
        open={confirm}
        reason={group.reason}
        count={group.undecided}
        busy={actions.busy}
        onClose={() => setConfirm(false)}
        onConfirm={() => {
          actions.leaveOutGroup(group.reason);
          setConfirm(false);
        }}
      />
    </section>
  );
}
