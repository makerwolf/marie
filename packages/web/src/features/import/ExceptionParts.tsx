import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { fetchBytes } from '../../api/files';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { DocumentViewer } from '../receipts/viewer/DocumentViewer';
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
  /** The group form of `import_draft.decide`: every open document of a reason and/or of the alternative kind. */
  readonly decideGroup: (input: { readonly choice: Choice; readonly reason?: string; readonly alternative?: boolean; readonly waiting?: true }) => void;
  readonly undecideStay: () => void;
  /** The way back of the group form: every document of a reason that offers the choice and was decided with `choice`. */
  readonly undecideGroup: (input: { readonly reason: string; readonly choice: Choice }) => void;
  /** The way back of the documents that wait for a mapping and were left out knowingly. */
  readonly undecideWaiting: () => void;
}

const PAGE = 50;
/** An opened list with more documents than this gets filters. */
export const FILTER_FROM = 10;

/** The original file of the export for a document, shown with the viewer of the receipts. The bytes stay in the memory of this component only. */
export function OriginalFile({ item }: { item: { sourceKind: string; sourceId: string } }) {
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

/** The state tag of a read-only row: a document that waits says for what; the others say whether staying is confirmed. */
function stateKey(item: ExceptionItem): 'import.exceptions.waiting.state.foreign_currency' | 'import.exceptions.waiting.state.mapping' | 'import.exceptions.stay.state.open' | 'import.exceptions.stay.state.confirmed' {
  if (item.waitsFor === 'foreign_currency') return 'import.exceptions.waiting.state.foreign_currency';
  if (item.decision !== null) return 'import.exceptions.stay.state.confirmed';
  return item.waitsFor === null ? 'import.exceptions.stay.state.open' : 'import.exceptions.waiting.state.mapping';
}

function ExceptionRow({ item, actions, readOnly, shown, onToggleOriginal }: { item: ExceptionItem; actions: Actions; readOnly: boolean; shown: boolean; onToggleOriginal: () => void }) {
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
            {readOnly
              ? t(stateKey(item))
              : item.decision === null
                ? t('import.exceptions.decision.none')
                : t(`import.exceptions.decision.${item.decision}`)}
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
          !readOnly &&
          item.choices.map((choice) => (
            <button key={choice} type="button" className="btn btn-sm" aria-pressed={item.decision === choice} disabled={actions.busy || item.decision === choice} onClick={() => actions.decide(item, choice)}>
              {t(`import.exceptions.choice.${choice}.short`)}
            </button>
          ))}
        {actions.canWrite && !readOnly && item.decision !== null && (
          <button type="button" className="btn btn-sm btn-quiet" disabled={actions.busy} onClick={() => actions.undecide(item)}>
            {t('import.exceptions.takeBack')}
          </button>
        )}
        {item.hasFile || item.template?.hasFile === true ? (
          <button type="button" className="btn btn-sm" aria-expanded={shown} onClick={onToggleOriginal}>
            {shown ? t('import.exceptions.hideOriginal') : item.hasFile ? t('import.exceptions.showOriginal') : t('import.exceptions.showTemplateOriginal')}
          </button>
        ) : (
          <span className="muted">{t('import.exceptions.noFile')}</span>
        )}
      </div>
      {item.template !== null && (
        <p className="hint" data-testid="import-exception-template">
          {t('import.exceptions.template', { name: item.template.name })}
        </p>
      )}
      {shown && item.hasFile && <OriginalFile item={item} />}
      {shown && !item.hasFile && item.template?.hasFile === true && <OriginalFile item={{ sourceKind: 'voucher', sourceId: item.template.voucherId }} />}
    </li>
  );
}

/** One select of the filters of an opened list. */
function FilterSelect({ id, label, value, options, onChange }: { id: string; label: string; value: string; options: readonly { value: string; label: string }[]; onChange: (value: string) => void }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} className="select" value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * The documents of one reason and one kind of choice (`alternative`: they offer the receipt for review, or leave out is all they have and they fall out for good;
 * `waiting`: the ones that only wait for an input of the person).
 * With more than `FILTER_FROM` documents the list can be narrowed (state and kind); with fewer there is nothing to narrow.
 */
export function DocumentList({ reason, alternative, waiting, count, readOnly, actions, labelledBy }: { reason: string; alternative?: boolean; waiting?: boolean; count: number; readOnly: boolean; actions: Actions; labelledBy: string }) {
  const { t, number } = useI18n();
  const base = useId();
  const [shown, setShown] = useState<string | null>(null);
  const [decided, setDecided] = useState<DecidedFilter>('all');
  const [kind, setKind] = useState<KindFilter>('all');
  const filtered = count > FILTER_FROM;
  const input = { reason, ...(alternative !== undefined && { alternative }), ...(waiting !== undefined && { waiting }), limit: PAGE, ...(filtered && decided !== 'all' && { decided: decided === 'decided' }), ...(filtered && kind !== 'all' && { sourceKind: kind }) };
  // The pages are refetched together after a decision (`useRefreshImport`); the old pages stay on the screen until the new ones are there.
  const query = useInfiniteQuery({
    queryKey: ['command', 'import_draft.list_exceptions', 'pages', input] as const,
    queryFn: ({ pageParam, signal }) => callCommand('import_draft.list_exceptions', { ...input, ...(pageParam !== undefined && { after: pageParam }) }, { signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: 0,
  });
  const decidedOptions = (['all', 'undecided', 'decided'] as const).map((value) => ({ value, label: t(`import.exceptions.filter.decided.${value}`) }));
  const kindOptions = (['all', 'voucher', 'invoice'] as const).map((value) => ({ value, label: t(`import.exceptions.filter.kind.${value}`) }));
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
      {filtered && (
        <div className="cluster" data-testid="import-exceptions-filters">
          <FilterSelect id={`${base}-decided`} label={t('import.exceptions.filter.decided')} value={decided} options={decidedOptions} onChange={(value) => setDecided(value as DecidedFilter)} />
          <FilterSelect id={`${base}-kind`} label={t('import.exceptions.filter.kind')} value={kind} options={kindOptions} onChange={(value) => setKind(value as KindFilter)} />
        </div>
      )}
      {query.isError && <ErrorNotice error={query.error} />}
      {items.length === 0 ? (
        <p className="muted">{t('import.exceptions.empty')}</p>
      ) : (
        <ul className={styles['exList']} aria-labelledby={labelledBy}>
          {items.map((item) => (
            <ExceptionRow key={itemKey(item)} item={item} actions={actions} readOnly={readOnly} shown={shown === itemKey(item)} onToggleOriginal={() => setShown((current) => (current === itemKey(item) ? null : itemKey(item)))} />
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
