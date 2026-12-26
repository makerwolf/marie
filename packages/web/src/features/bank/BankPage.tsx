import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { LIST_FILTER_KEYS, listFiltersToSearch, parseListFilters, type ListFilterSearch, type ListFilters } from '../filters';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Icon } from '../../ui/Icon';
import { PageHeader } from '../../ui/PageHeader';
import { BANK_FILTER_OPTIONS, BANK_VIEWS, coveredPeriod, latestImportWarnings, pickAccount, type BankAccount, type BankView, type TxFilter } from './bankModel';
import { useBankAccounts } from './bankQueries';
import { bankSortToSearch, parseBankSort, type BankSort, type BankSortDirection } from './bankSort';
import { isBatchOfXml } from './batchModel';
import { BankConnectionPanel, BankFetchButton, BankFetchResult, useBankConnection, useBankFetch } from './BankConnection';
import { StatementBatchImport } from './StatementBatchImport';
import { StatementImport, WarningList, type ImportSource } from './StatementImport';
import { StatementList } from './StatementList';
import { TaxAccountTransferButton } from './TaxAccountTransfer';
import { TransactionDetail } from './TransactionDetail';
import { NoteJump } from '../notes/NoteJump';
import { TransactionList } from './TransactionList';
import { useRowAnchor } from './rowAnchor';
import { useArrival } from './useArrival';
import styles from './Bank.module.css';

export interface BankSearch extends ListFilterSearch {
  account?: string;
  view?: BankView;
  state?: TxFilter;
  q?: string;
  tx?: string;
  /** Any string here (another list has other columns under the same key); `parseBankSort` reads it. */
  sort?: string;
  order?: BankSortDirection;
  /** Set by the command palette: the upload button takes the focus. */
  upload?: true;
}

const ACCEPT = '.xml,.csv,.txt,text/csv,text/xml,application/xml,text/plain';
/** Side by side from here; narrower, a transaction is a page of its own. */
const WIDE_QUERY = '(min-width: 72rem)';

function hasFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

function useWide(): boolean {
  const [wide, setWide] = useState(() => (typeof window.matchMedia === 'function' ? window.matchMedia(WIDE_QUERY).matches : true));
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(WIDE_QUERY);
    const onChange = (): void => setWide(media.matches);
    onChange();
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return wide;
}

/** The head strip of one bank account: what is open and prepared, what the statements cover, and what the last import noticed. */
function HeadStrip({ bankAccountId, currency }: { bankAccountId: string; currency: string }) {
  const { t, money, date } = useI18n();
  const summary = useQuery(commandQuery('bank_transaction.list', { bankAccountId, limit: 1 }, 10_000));
  const statements = useQuery(commandQuery('bank_statement.list', { bankAccountId }, 10_000));
  if (summary.isError) return <ErrorNotice error={summary.error} />;
  const figures = summary.data?.accounts.find((entry) => entry.bankAccountId === bankAccountId);
  const covered = statements.data === undefined ? undefined : coveredPeriod(statements.data.statements);
  const warned = statements.data === undefined ? undefined : latestImportWarnings(statements.data.statements);
  return (
    <section className="stack" aria-label={t('bank.strip')} data-testid="bank-strip">
      <div className={styles['strip']}>
        <div className={`card ${styles['figure']}`} data-testid="strip-open">
          <h2 className={styles['figureTitle']}>{t('bank.strip.open')}</h2>
          {figures === undefined ? (
            <p className="muted">{t('common.loading')}</p>
          ) : (
            <dl className={styles['figureList']}>
              <dt>{t('bank.strip.credits')}</dt>
              <dd className="num">{t('bank.strip.count', { count: figures.openCredits.count })} · {money(figures.openCredits.sum, currency)}</dd>
              <dt>{t('bank.strip.debits')}</dt>
              <dd className="num">{t('bank.strip.count', { count: figures.openDebits.count })} · {money(figures.openDebits.sum, currency)}</dd>
            </dl>
          )}
        </div>
        <div className={`card ${styles['figure']}`} data-testid="strip-drafted">
          <h2 className={styles['figureTitle']}>{t('bank.strip.drafted')}</h2>
          {figures === undefined ? (
            <p className="muted">{t('common.loading')}</p>
          ) : (
            <dl className={styles['figureList']}>
              <dt>{t('bank.strip.credits')}</dt>
              <dd className="num">{t('bank.strip.count', { count: figures.draftedCredits.count })} · {money(figures.draftedCredits.sum, currency)}</dd>
              <dt>{t('bank.strip.debits')}</dt>
              <dd className="num">{t('bank.strip.count', { count: figures.draftedDebits.count })} · {money(figures.draftedDebits.sum, currency)}</dd>
            </dl>
          )}
        </div>
        <div className={`card ${styles['figure']}`} data-testid="strip-covered">
          <h2 className={styles['figureTitle']}>{t('bank.strip.covered')}</h2>
          <p>{covered === undefined ? <span className="muted">{statements.isPending ? t('common.loading') : t('bank.strip.coveredNone')}</span> : `${date(covered.from)} – ${date(covered.to)}`}</p>
        </div>
      </div>
      {warned !== undefined && (
        <Alert kind="warn" title={t('bank.strip.warnings', { name: warned.statement.fileName })}>
          <WarningList warnings={warned.warnings} testId="strip-warnings" />
        </Alert>
      )}
    </section>
  );
}

/** The connection to the bank of one account; it reads the statements for the proposal of the first day. */
function ConnectionSection({ id, hidden, account }: { id: string; hidden: boolean; account: BankAccount }) {
  const statements = useQuery(commandQuery('bank_statement.list', { bankAccountId: account.id }, 10_000));
  return <BankConnectionPanel id={id} hidden={hidden} account={account} statements={statements.data?.statements} />;
}

/** "Bank": statements in, transactions to work through, one transaction beside the list. */
export function BankPage({ search }: { search: BankSearch }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const canWrite = useCan('bank:write');
  const canTransfer = useCan('ledger:write');
  const wide = useWide();
  const { accounts, isPending, isError, error } = useBankAccounts();
  const picker = useRef<HTMLInputElement>(null);
  const uploadButton = useRef<HTMLButtonElement>(null);
  const [flow, setFlow] = useState<{ id: number; source: ImportSource } | { id: number; files: readonly File[] } | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
  const [note, setNote] = useState<'one' | undefined>(undefined);
  const counter = useRef(0);
  const panel = useRef<HTMLElement>(null);
  const anchor = useRowAnchor();

  const account = pickAccount(accounts, search.account);
  // A running import belongs to the account it started on: switching the account ends it instead of carrying it over.
  const shownAccountId = account?.id;
  useEffect(() => setFlow(undefined), [shownAccountId]);
  // The block "Verbindung zur Bank" is closed unless the person opens it or the connection needs them. The choice belongs to
  // one account. Opening by itself counts as open from then on: the block does not vanish under a person who has just renewed.
  const connectionId = useId();
  const connection = useBankConnection(shownAccountId);
  const bankFetch = useBankFetch(shownAccountId);
  const [connectionChoice, setConnectionChoice] = useState<{ accountId: string | undefined; open?: boolean }>({ accountId: shownAccountId });
  if (connectionChoice.accountId !== shownAccountId) setConnectionChoice({ accountId: shownAccountId });
  else if (connectionChoice.open === undefined && connection?.attention === true) setConnectionChoice({ accountId: shownAccountId, open: true });
  const connectionShown = connectionChoice.accountId === shownAccountId && (connectionChoice.open ?? connection?.attention ?? false);
  const view: BankView = search.view ?? 'transactions';
  const filter: TxFilter = search.state ?? 'open';

  /** Changes the address: a key set to `null` is removed. */
  const update = useCallback(
    (patch: { [K in keyof BankSearch]?: BankSearch[K] | null }, options: { replace?: boolean } = {}): Promise<void> => {
      return navigate({
        to: '/bank',
        replace: options.replace ?? false,
        resetScroll: false,
        search: (previous: BankSearch) => {
          const next: Record<string, unknown> = { ...previous, ...patch };
          for (const key of Object.keys(next)) if (next[key] === null || next[key] === undefined) delete next[key];
          return next as BankSearch;
        },
      });
    },
    [navigate],
  );
  const applyArrival = useCallback((patch: { state?: TxFilter; account?: string }) => update(patch, { replace: true }), [update]);
  const { resolving, arrivedWith } = useArrival(search, shownAccountId, applyArrival);

  const start = useCallback(
    (files: readonly File[]): void => {
      const first = files[0];
      if (first === undefined) return;
      counter.current += 1;
      // Several camt.053 (XML) files: the batch flow. Any other mix: the first file, with a note.
      if (isBatchOfXml(files)) {
        setNote(undefined);
        setFlow({ id: counter.current, files });
        return;
      }
      setNote(files.length > 1 ? 'one' : undefined);
      setFlow({ id: counter.current, source: { kind: 'file', file: first } });
    },
    [],
  );

  // A statement file dropped anywhere on the page.
  const accountId = account?.id;
  useEffect(() => {
    if (!canWrite || accountId === undefined) return;
    let depth = 0;
    const enter = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      depth += 1;
      setDragging(true);
    };
    const over = (event: DragEvent): void => {
      if (hasFiles(event)) event.preventDefault();
    };
    const leave = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const drop = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDragging(false);
      start(Array.from(event.dataTransfer?.files ?? []));
    };
    document.addEventListener('dragenter', enter);
    document.addEventListener('dragover', over);
    document.addEventListener('dragleave', leave);
    document.addEventListener('drop', drop);
    return () => {
      document.removeEventListener('dragenter', enter);
      document.removeEventListener('dragover', over);
      document.removeEventListener('dragleave', leave);
      document.removeEventListener('drop', drop);
    };
  }, [canWrite, accountId, start]);

  // A transaction chosen from the list takes the keyboard to its panel; closing it gives the row its focus back.
  const selected = search.tx;
  useEffect(() => {
    if (selected === undefined) return;
    panel.current?.focus({ preventScroll: true });
    if (panel.current !== null) panel.current.scrollTop = 0;
  }, [selected]);
  const closePanel = useCallback((): void => {
    const id = search.tx;
    const index = anchor.rememberForClose(id);
    void update({ tx: null }).then(() => {
      // The row it was; if the transaction has left this list (it is matched now), the row now at its place, else the search.
      (anchor.rowAfterClose(id, index) ?? document.getElementById('bank-search'))?.focus({ preventScroll: true });
    });
  }, [search.tx, update, anchor]);

  // From the command palette: the person lands on the upload button and presses it.
  useEffect(() => {
    if (search.upload === true && uploadButton.current !== null) {
      uploadButton.current.focus();
      update({ upload: null }, { replace: true });
    }
  }, [search.upload, account, update]);

  // Tabs: arrows move between them.
  const onTabKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const current = BANK_VIEWS.indexOf((event.target as HTMLElement).id.replace('bank-tab-', '') as BankView);
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (delta === 0 && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? BANK_VIEWS.length - 1 : (Math.max(current, 0) + delta + BANK_VIEWS.length) % BANK_VIEWS.length;
    const value = BANK_VIEWS[next] as BankView;
    void navigate({ to: '/bank', resetScroll: false, search: (previous: BankSearch) => ({ ...previous, ...(value === 'transactions' ? {} : { view: value }) }) }).then(() => document.getElementById(`bank-tab-${value}`)?.focus());
  };

  if (isError) {
    return (
      <>
        <PageHeader title={t('nav.bank')} />
        <ErrorNotice error={error} />
      </>
    );
  }
  if (isPending) {
    return (
      <>
        <PageHeader title={t('nav.bank')} />
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      </>
    );
  }
  if (account === undefined) {
    return (
      <>
        <PageHeader title={t('nav.bank')} lead={t('bank.lead')} />
        <section className="card stack" aria-labelledby="bank-empty" data-testid="bank-empty">
          <h2 id="bank-empty" className="h3">
            {t('bank.empty.title')}
          </h2>
          <p>{t('bank.empty.body')}</p>
          <p>
            <Link to="/settings/bank-accounts" className="btn btn-primary" data-testid="bank-empty-create">
              {t('bank.empty.action')}
            </Link>
          </p>
        </section>
      </>
    );
  }

  // A transaction on a narrow screen is a page of its own.
  if (search.tx !== undefined && !wide) {
    return (
      <>
        <PageHeader title={t('bankTx.page')} mark={<PageNoteJump transactionId={search.tx} />} />
        <div className="stack">
          <p>
            <Link to="/bank" resetScroll={false} search={(previous: BankSearch) => omitKey(previous, 'tx')} data-testid="tx-back">
              ‹ {t('bankTx.back')}
            </Link>
          </p>
          <TransactionDetail key={search.tx} transactionId={search.tx} bankAccounts={accounts} showHeader={false} noteTarget={PAGE_NOTE} onClose={() => void update({ tx: null })} />
        </div>
      </>
    );
  }

  const showPanel = search.tx !== undefined && wide && view === 'transactions';
  return (
    <>
      <PageHeader
        title={t('nav.bank')}
        lead={t('bank.lead')}
        actions={
          canWrite || connection !== undefined ? (
            <>
              {canWrite && (
                <>
                  <input
                    ref={picker}
                    type="file"
                    accept={ACCEPT}
                    multiple
                    className="visually-hidden"
                    tabIndex={-1}
                    aria-hidden="true"
                    data-testid="statement-input"
                    onChange={(event) => {
                      start(Array.from(event.target.files ?? []));
                      event.target.value = '';
                    }}
                  />
                  <button ref={uploadButton} type="button" className="btn btn-primary" onClick={() => picker.current?.click()} data-testid="statement-upload">
                    <Icon name="download" />
                    <span>{t('bank.upload')}</span>
                  </button>
                  {canTransfer && <TaxAccountTransferButton />}
                </>
              )}
              <BankFetchButton fetch={bankFetch} />
              {connection !== undefined && (
                <button
                  type="button"
                  className="btn"
                  aria-expanded={connectionShown}
                  aria-controls={connectionId}
                  onClick={() => setConnectionChoice({ accountId: shownAccountId, open: !connectionShown })}
                  data-testid="connection-toggle"
                >
                  {t('bankConn.title')}
                </button>
              )}
            </>
          ) : undefined
        }
      />
      {dragging && (
        <div className={styles['drop']} role="presentation" data-testid="drop-overlay">
          <p>{t('bank.drop')}</p>
        </div>
      )}
      <div className="stack">
        {accounts.length > 1 && (
          <div className={`field ${styles['accountChoice']}`}>
            <label htmlFor="bank-account-choice">{t('bank.account')}</label>
            <select id="bank-account-choice" className="select" value={account.id} onChange={(event) => update({ account: event.target.value, tx: null, q: null })} data-testid="bank-account-choice">
              {accounts.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.active ? candidate.name : t('bank.account.inactive', { name: candidate.name })}
                </option>
              ))}
            </select>
          </div>
        )}
        {!account.active && (
          <Alert kind="info" live={false}>
            <span>{t('bank.inactive')}</span>
          </Alert>
        )}
        <BankFetchResult key={`fetch-${account.id}`} fetch={bankFetch} currency={account.currency} />
        <ConnectionSection key={account.id} id={connectionId} hidden={!connectionShown} account={account} />
        <HeadStrip bankAccountId={account.id} currency={account.currency} />
        {note === 'one' && (
          <Alert kind="info" live={false}>
            <span>{t('bankImport.oneAtATime')}</span>
          </Alert>
        )}
        {flow !== undefined && 'files' in flow && (
          <StatementBatchImport
            key={flow.id}
            account={account}
            files={flow.files}
            onClose={() => setFlow(undefined)}
            onShowOpen={() => update({ view: null, state: null, q: null, tx: null })}
          />
        )}
        {flow !== undefined && 'source' in flow && (
          <StatementImport
            key={flow.id}
            account={account}
            source={flow.source}
            onClose={() => setFlow(undefined)}
            onShowOpen={() => update({ view: null, state: null, q: null, tx: null })}
          />
        )}
        <div role="tablist" aria-label={t('bank.tabs')} className={styles['tabs']} onKeyDown={onTabKey}>
          {BANK_VIEWS.map((value) => (
            <Link
              key={value}
              id={`bank-tab-${value}`}
              role="tab"
              aria-selected={value === view}
              aria-controls="bank-panel"
              tabIndex={value === view ? 0 : -1}
              to="/bank"
              resetScroll={false}
              search={(previous: BankSearch) => omitKey({ ...previous, ...(value === 'transactions' ? {} : { view: value }) }, value === 'transactions' ? 'view' : 'tx')}
              className={styles['tab']}
              data-active={value === view}
            >
              {t(`bank.tab.${value}`)}
            </Link>
          ))}
        </div>
        <div id="bank-panel" role="tabpanel" aria-labelledby={`bank-tab-${view}`}>
          {view === 'statements' ? (
            <StatementList bankAccountId={account.id} onResume={(statementId) => {
              counter.current += 1;
              setFlow({ id: counter.current, source: { kind: 'statement', statementId } });
            }} />
          ) : (
            <div className={showPanel ? styles['split'] : undefined}>
              {resolving ? (
                <p role="status" className="muted">
                  {t('common.loading')}
                </p>
              ) : (
                <TransactionList
                  bankAccountId={account.id}
                  filter={filter}
                  search={search.q ?? ''}
                  filters={parseListFilters({ ...search }, BANK_FILTER_OPTIONS)}
                  currency={account.currency}
                  selectedId={search.tx}
                  seekId={search.tx === arrivedWith ? arrivedWith : undefined}
                  wide={wide}
                  anchor={anchor}
                  onFilters={(next: ListFilters) => update({ ...Object.fromEntries(LIST_FILTER_KEYS.map((key) => [key, null])), ...listFiltersToSearch(next), tx: null } as Parameters<typeof update>[0])}
                  onFilter={(next) => update({ state: next === 'open' ? null : next, tx: null })}
                  onSearch={(text) => update({ q: text === '' ? null : text }, { replace: true })}
                  sort={parseBankSort({ ...search })}
                  onSort={(next: BankSort) => {
                    const { sort = null, order = null } = bankSortToSearch(next);
                    void update({ sort, order });
                  }}
                />
              )}
              {showPanel && search.tx !== undefined && (
                <aside
                  ref={panel}
                  tabIndex={-1}
                  className={`card ${styles['panel']}`}
                  aria-label={t('bankTx.panel')}
                  data-testid="tx-panel"
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && !event.defaultPrevented && document.querySelector('dialog[open]') === null) closePanel();
                  }}
                >
                  <TransactionDetail key={search.tx} transactionId={search.tx} bankAccounts={accounts} onClose={closePanel} />
                </aside>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

const PAGE_NOTE = 'bank-page-note';

/** The sign of the note where one movement is the whole page: it reads what the movement below reads. */
function PageNoteJump({ transactionId }: { transactionId: string }) {
  const query = useQuery(commandQuery('bank_transaction.get', { id: transactionId }, 0));
  return <NoteJump text={query.data?.transaction.note?.text} target={PAGE_NOTE} />;
}

function omitKey(search: BankSearch, key: keyof BankSearch): BankSearch {
  const next = { ...search };
  delete next[key];
  return next;
}
