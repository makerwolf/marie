import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { hardNavigation, isSafeRedirect } from '../../lib/navigation';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Dialog } from '../../ui/Dialog';
import { TextField } from '../../ui/Field';
import type { BankAccount } from './bankModel';
import { useRefreshBank } from './bankQueries';
import { consentState, failureKey, fetchFromTooFarBack, FETCH_HISTORY_DAYS, MIN_SEARCH_CHARACTERS, OWN_MESSAGE_REASONS, proposeFetchFrom, todayIso, fetchParts, PROVIDER_NAMES, type BankConnectionInfo, type BankListing, type BankProvider, type ConnectFailure, type FetchResult } from './connectionModel';
import styles from './Bank.module.css';

/** What went wrong in a step of connecting: MARIE's sentence, and the bank's own words below it where there are some. */
export function FailureNotice({ failure }: { failure: { reason: Parameters<typeof failureKey>[0]; message: string | null } }) {
  const { t } = useI18n();
  const words = failure.message !== null && failure.message.trim() !== '' && !OWN_MESSAGE_REASONS.includes(failure.reason) ? failure.message : undefined;
  return (
    <Alert kind="error">
      <span>{t(failureKey(failure.reason))}</span>
      {words !== undefined && (
        <small>
          {t('bankReturn.bankSays')}: <q>{words}</q>
        </small>
      )}
    </Alert>
  );
}

/**
 * The bank of a flow that does not lead back (ADR-0077, section 3): a real link that opens it in a new tab, while this tab
 * goes to the return page, which waits. The address stays in this link: it goes neither into MARIE's address nor into storage.
 */
function NewTabBank({ url, accountId, focus = false }: { url: string; accountId: string; focus?: boolean }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const link = useRef<HTMLAnchorElement>(null);
  const noteId = useId();
  useEffect(() => {
    if (focus) link.current?.focus();
  }, [focus]);
  return (
    <div className="stack-sm" data-testid="bank-new-tab">
      <p id={noteId} role="status">
        {t('bankConn.newTab.note')}
      </p>
      <div className="cluster">
        <a
          ref={link}
          className="btn btn-primary"
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          aria-describedby={noteId}
          onClick={() => void navigate({ to: '/bank/connection/return', search: { account: accountId, wait: true } })}
          data-testid="bank-new-tab-link"
        >
          {t('bankConn.newTab.button')}
        </a>
      </div>
    </div>
  );
}

/** Dialog "Bank verbinden": search, choose, from which day, then on to the bank. */
export function ConnectDialog({ account, statements, onClose }: { account: BankAccount | undefined; statements: Parameters<typeof proposeFetchFrom>[0]; onClose: () => void }) {
  const titleId = useId();
  return (
    <Dialog open={account !== undefined} onClose={onClose} labelledBy={titleId} wide>
      {account !== undefined && <ConnectForm key={account.id} account={account} statements={statements} titleId={titleId} onClose={onClose} />}
    </Dialog>
  );
}

function ConnectForm({ account, statements, titleId, onClose }: { account: BankAccount; statements: Parameters<typeof proposeFetchFrom>[0]; titleId: string; onClose: () => void }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const refresh = useRefreshBank();
  const [term, setTerm] = useState('');
  const [chosen, setChosen] = useState<BankListing | undefined>(undefined);
  const [fromText, setFromText] = useState(() => isoToInput(proposeFetchFrom(statements, account.seamDate, todayIso())));
  const [showMissing, setShowMissing] = useState(false);
  const [failure, setFailure] = useState<ConnectFailure | undefined>(undefined);
  const [done, setDone] = useState<BankConnectionInfo | undefined>(undefined);
  const [bankPage, setBankPage] = useState<string | undefined>(undefined);
  const list = useQuery(commandQuery('bank_connection.list', {}, 10_000));
  const providers: readonly BankProvider[] = list.data?.providers ?? [];
  const from = parseDateText(fromText);
  const legend = useId();

  const search = useMutation({
    mutationFn: (text: string) => callCommand('bank_connection.search_banks', { term: text }),
    onSuccess: () => setChosen(undefined),
  });
  const start = useMutation({
    mutationFn: (input: { bank: BankListing; fetchedFrom: string }) => callCommand('bank_connection.start', { bankAccountId: account.id, provider: input.bank.provider, bankId: input.bank.id, fetchedFrom: input.fetchedFrom }),
    onSuccess: async (step) => {
      if (step.status === 'redirect' && step.redirectUrl !== null) {
        if (!isSafeRedirect(step.redirectUrl)) setFailure({ reason: 'provider_error', message: null });
        else if (step.personReturns) hardNavigation.go(step.redirectUrl);
        else setBankPage(step.redirectUrl);
        return;
      }
      if (step.status === 'waiting') {
        await navigate({ to: '/bank/connection/return', search: { account: account.id, ...(!step.personReturns && { wait: true }) } });
        return;
      }
      if (step.status === 'connected' && step.connection !== null) {
        setDone(step.connection);
        await refresh();
        return;
      }
      setFailure(step.failure ?? { reason: 'provider_error', message: null });
    },
  });

  const trimmed = term.trim();
  const runSearch = (event: FormEvent): void => {
    event.preventDefault();
    if (trimmed.length < MIN_SEARCH_CHARACTERS || search.isPending) return;
    search.mutate(trimmed);
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowMissing(true);
    setFailure(undefined);
    if (chosen === undefined || !from.ok || start.isPending) return;
    start.mutate({ bank: chosen, fetchedFrom: from.iso });
  };

  if (done !== undefined) {
    return (
      <div className="stack" data-testid="connect-done">
        <h2 id={titleId}>{t('bankReturn.connected.title')}</h2>
        <ConnectedNote connection={done} />
        <div className="cluster">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      </div>
    );
  }

  if (bankPage !== undefined) {
    return (
      <div className="stack" data-testid="connect-new-tab">
        <h2 id={titleId}>{t('bankConn.connect.title', { name: account.name })}</h2>
        <NewTabBank url={bankPage} accountId={account.id} focus />
        <div className="cluster">
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    );
  }

  const banks = search.data?.banks ?? [];
  const provider = chosen?.provider ?? (providers.length === 1 ? providers[0] : undefined);
  return (
    <div className="stack" data-testid="connect-dialog">
      <h2 id={titleId}>{t('bankConn.connect.title', { name: account.name })}</h2>
      <p data-testid="bank-privacy">{t(`bankConn.privacy.${provider ?? 'both'}`)}</p>
      <form className="stack" onSubmit={runSearch} noValidate>
        <TextField
          label={t('bankConn.search')}
          hint={t('bankConn.search.hint')}
          value={term}
          onChange={(event) => setTerm(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          data-testid="bank-search-term"
        />
        <div className="cluster">
          <button type="submit" className="btn" disabled={trimmed.length < MIN_SEARCH_CHARACTERS || search.isPending} data-testid="bank-search-submit">
            {t('bankConn.search.button')}
          </button>
        </div>
      </form>
      <div role="status" aria-live="polite" className="stack-sm">
        {search.isPending && <p className="muted">{t('bankConn.search.searching')}</p>}
        {search.data !== undefined && (search.data.failure === null || banks.length > 0) && <p className={banks.length === 0 ? undefined : 'muted'}>{banks.length === 0 ? t('bankConn.search.none') : t('bankConn.search.count', { count: banks.length })}</p>}
      </div>
      {search.error !== null && <ErrorNotice error={search.error} />}
      {search.data?.failure != null && <FailureNotice failure={search.data.failure} />}
      {banks.length > 0 && (
        <fieldset className="stack-sm">
          <legend id={legend}>{t('bankConn.results')}</legend>
          <ul className={styles['bankResults']} aria-labelledby={legend} data-testid="bank-results">
            {banks.map((bank) => {
              const key = `${bank.provider}:${bank.id}`;
              const noteId = `${legend}-${key}-note`;
              return (
                <li key={key} className={styles['bankResult']}>
                  <label className="check">
                    <input
                      type="radio"
                      name="bank"
                      checked={chosen?.id === bank.id && chosen.provider === bank.provider}
                      disabled={!bank.redirect}
                      onChange={() => setChosen(bank)}
                      {...(!bank.redirect && { 'aria-describedby': noteId })}
                    />
                    <span>
                      <strong>{bank.name}</strong>
                      {bank.country !== null && <span className="muted"> · {bank.country}</span>}
                      {providers.length > 1 && <span className="muted"> · {PROVIDER_NAMES[bank.provider]}</span>}
                      {bank.beta && <span className={styles['betaMark']}>{t('bankConn.beta')}</span>}
                    </span>
                  </label>
                  {!bank.redirect && (
                    <span id={noteId} className={styles['bankResultNote']}>
                      {t('bankConn.noRedirect')}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </fieldset>
      )}
      <form className="stack" onSubmit={submit} noValidate data-testid="connect-form">
        {chosen !== undefined && <p data-testid="bank-chosen">{t('bankConn.picked', { name: chosen.name })}</p>}
        <DateField label={t('bankConn.fetchFrom')} text={fromText} onTextChange={setFromText} hint={t('bankConn.fetchFrom.hint')} required error={showMissing && !from.ok && from.code === 'empty' ? t('form.required') : undefined} />
        {from.ok && fetchFromTooFarBack(from.iso, todayIso()) && (
          <p className="hint" data-testid="fetch-from-far-back">
            {t('bankConn.fetchFrom.farBack', { days: FETCH_HISTORY_DAYS })}
          </p>
        )}
        {showMissing && chosen === undefined && (
          <p className="field-error" role="alert">
            {t('bankConn.pickFirst')}
          </p>
        )}
        {start.error !== null && <ErrorNotice error={start.error} />}
        {failure !== undefined && <FailureNotice failure={failure} />}
        <div className="cluster">
          <button type="submit" className="btn btn-primary" disabled={start.isPending} data-testid="connect-confirm">
            {start.isPending ? t('bankConn.starting') : t('bankConn.confirm')}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </form>
    </div>
  );
}

/**
 * "Verbindung erneuern": goes to the bank like connecting does, for the connection that exists (ADR-0032, section 5). The bank sends the person
 * back to the return page, which finishes it (with Erste Connect they do not: the link to a new tab stands next to the button).
 * A refusal or a failed start is shown next to the button.
 */
function RenewAction({ account }: { account: BankAccount }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const refresh = useRefreshBank();
  const [failure, setFailure] = useState<ConnectFailure | undefined>(undefined);
  const [bankPage, setBankPage] = useState<string | undefined>(undefined);
  const renew = useMutation({
    mutationFn: () => callCommand('bank_connection.renew', { bankAccountId: account.id }),
    onSuccess: async (step) => {
      if (step.status === 'redirect' && step.redirectUrl !== null) {
        if (!isSafeRedirect(step.redirectUrl)) setFailure({ reason: 'provider_error', message: null });
        else if (step.personReturns) hardNavigation.go(step.redirectUrl);
        else setBankPage(step.redirectUrl);
        return;
      }
      if (step.status === 'waiting') {
        await navigate({ to: '/bank/connection/return', search: { account: account.id, ...(!step.personReturns && { wait: true }) } });
        return;
      }
      if (step.status === 'connected') {
        await refresh();
        return;
      }
      setFailure(step.failure ?? { reason: 'provider_error', message: null });
    },
  });
  return (
    <div className="stack-sm">
      <div className="cluster">
        <button
          type="button"
          className="btn btn-primary"
          disabled={renew.isPending}
          aria-busy={renew.isPending}
          onClick={() => {
            if (renew.isPending) return;
            setFailure(undefined);
            setBankPage(undefined);
            renew.mutate();
          }}
          data-testid="connection-renew"
        >
          {renew.isPending ? t('bankConn.renewing') : t('bankConn.renew')}
        </button>
      </div>
      {bankPage !== undefined && <NewTabBank url={bankPage} accountId={account.id} />}
      {renew.error !== null && <ErrorNotice error={renew.error} />}
      {failure !== undefined && <FailureNotice failure={failure} />}
    </div>
  );
}

/** "ABC Bank is connected, the fetch starts on …". */
export function ConnectedNote({ connection }: { connection: BankConnectionInfo }) {
  const { t, date } = useI18n();
  return <p data-testid="connected-note">{t('bankReturn.connected.body', { bank: connection.bankName, date: date(connection.fetchedFrom) })}</p>;
}

/** "The connection to ABC Bank is renewed, the consent runs until …". */
export function RenewedNote({ connection }: { connection: BankConnectionInfo }) {
  const { t, date } = useI18n();
  return <p data-testid="renewed-note">{t('bankReturn.renewed.body', { bank: connection.bankName, date: date(connection.consentUntil) })}</p>;
}

/** Dialog "Verbindung beenden": the last day, and that it cannot be undone. */
function EndDialog({ account, connection, onClose }: { account: BankAccount | undefined; connection: BankConnectionInfo | undefined; onClose: () => void }) {
  const titleId = useId();
  return (
    <Dialog open={account !== undefined && connection !== undefined} onClose={onClose} labelledBy={titleId}>
      {account !== undefined && connection !== undefined && <EndForm key={connection.id} account={account} connection={connection} titleId={titleId} onClose={onClose} />}
    </Dialog>
  );
}

function EndForm({ account, connection, titleId, onClose }: { account: BankAccount; connection: BankConnectionInfo; titleId: string; onClose: () => void }) {
  const { t } = useI18n();
  const refresh = useRefreshBank();
  const [dayText, setDayText] = useState(() => isoToInput(todayIso()));
  const [showMissing, setShowMissing] = useState(false);
  const day = parseDateText(dayText);
  const end = useMutation({
    mutationFn: (lastDay: string) => callCommand('bank_connection.end', { bankAccountId: account.id, lastDay }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowMissing(true);
    if (!day.ok || end.isPending) return;
    end.mutate(day.iso);
  };
  return (
    <form className="stack" onSubmit={submit} noValidate data-testid="end-dialog">
      <h2 id={titleId}>{t('bankConn.end.title', { bank: connection.bankName })}</h2>
      <p>{t('bankConn.end.body')}</p>
      {end.error !== null && <ErrorNotice error={end.error} />}
      <DateField label={t('bankConn.end.lastDay')} text={dayText} onTextChange={setDayText} hint={t('bankConn.end.lastDay.hint')} required error={showMissing && !day.ok && day.code === 'empty' ? t('form.required') : undefined} />
      <div className="cluster">
        <button type="submit" className="btn btn-danger" disabled={end.isPending} data-testid="end-confirm">
          {t('bankConn.end.confirm')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

/** The result of a fetch as one plain sentence, and the notices that belong to it. */
function FetchOutcome({ result, currency }: { result: FetchResult; currency: string }) {
  const { t, money } = useI18n();
  const parts = fetchParts(result.counts).map((part) => t(part.key, { count: part.count }));
  const tail = parts.length === 0 ? '' : ` (${parts.join(', ')})`;
  const auto = result.autoBooked > 0 ? ` ${t('bankAuto.result', { count: result.autoBooked })}.` : '';
  const transfers = result.autoTransfers > 0 ? ` ${t('bankTransfer.result', { count: result.autoTransfers })}.` : '';
  const failure = result.failure;
  const sentence =
    result.status === 'fetched' ? `${t('bankFetch.fetched', { count: result.counts.new })}${tail}.${transfers}${auto}` : result.status === 'nothing_new' ? `${t('bankFetch.nothingNew')}${tail}.${transfers}${auto}` : failure === null ? '' : t('bankFetch.failed', { reason: t(failureKey(failure.reason)) });
  const words = failure !== null && failure.message !== null && failure.message.trim() !== '' && !OWN_MESSAGE_REASONS.includes(failure.reason) ? failure.message : undefined;
  const difference = result.balance.status === 'differs' ? result.balance.difference : null;
  const notices = result.warnings.filter((warning) => warning.code === 'possible_duplicate' || (warning.code === 'balance_differs' && difference !== null));
  return (
    <>
      <p data-testid="fetch-result" data-status={result.status}>
        {sentence}
      </p>
      {words !== undefined && (
        <small>
          {t('bankFetch.bankSays')}: <q>{words}</q>
        </small>
      )}
      {notices.map((warning) => (
        <Alert key={warning.code} kind="warn" live={false}>
          <span data-testid={`fetch-warning-${warning.code}`}>{warning.code === 'balance_differs' ? t('bankFetch.warning.balance_differs', { amount: money(difference ?? 0, currency) }) : t('bankFetch.warning.possible_duplicate')}</span>
        </Alert>
      ))}
    </>
  );
}

/** "Letzter Abruf: <when> – <result in words>"; nothing before the first fetch. */
function LastFetch({ connection }: { connection: BankConnectionInfo }) {
  const { t, dateTime, has } = useI18n();
  if (connection.lastFetchAt === null || connection.lastFetchResult === null) return null;
  const key = `bankConn.lastFetch.result.${connection.lastFetchResult}`;
  return (
    <p className="muted" data-testid="connection-last-fetch">
      {t('bankConn.lastFetch', { when: dateTime(connection.lastFetchAt), result: has(key) ? t(key) : connection.lastFetchResult })}
    </p>
  );
}

/**
 * What the installation and one bank account have to show about a connection; undefined while the list is not read (or could
 * not be read: the connection is a side feature, and the page stays as it was). `attention`: the connection needs the person.
 */
export function useBankConnection(bankAccountId: string | undefined) {
  const list = useQuery(commandQuery('bank_connection.list', {}, 10_000));
  if (list.data === undefined || bankAccountId === undefined) return undefined;
  const connection = list.data.accounts.find((entry) => entry.bankAccountId === bankAccountId)?.connection ?? null;
  const available = list.data.available;
  const open = connection !== null && connection.status !== 'ended';
  const consent = connection !== null && connection.status === 'active' ? consentState(connection, todayIso()) : ({ kind: 'ok' } as const);
  // Without the credentials of ITS provider the fetch is paused (ADR-0032, section 1; ADR-0077): fetching and renewing would be refused.
  const paused = connection !== null && connection.status !== 'ended' && !(list.data.providers ?? []).includes(connection.provider);
  const attention = connection?.status === 'needs_person' || consent.kind !== 'ok' || paused;
  return { connection, available, open, consent, paused, attention };
}

/**
 * "Jetzt abrufen" of one bank account. The button stands in the page header and the result on the page, so the page holds
 * the call. `shown`: the connection is active, the fetch is available and the person may write connections.
 */
export function useBankFetch(bankAccountId: string | undefined) {
  const canWrite = useCan('bank_connections:write');
  const state = useBankConnection(bankAccountId);
  const refresh = useRefreshBank();
  const fetchNow = useMutation({
    // Another account is another call: the change of the key drops what the call before showed.
    mutationKey: ['bank_connection.fetch', bankAccountId],
    mutationFn: (id: string) => callCommand('bank_connection.fetch', { bankAccountId: id }),
    // Also after a refusal: the connection may have changed (needs the person), and the lists show what the bank gave.
    onSettled: async () => {
      await refresh();
    },
  });
  // The reset after a change of the key comes one render late.
  const own = bankAccountId !== undefined && fetchNow.variables === bankAccountId;
  const pending = own && fetchNow.isPending;
  return {
    shown: canWrite && state !== undefined && !state.paused && state.connection?.status === 'active',
    pending,
    run: () => {
      if (bankAccountId !== undefined && !pending) fetchNow.mutate(bankAccountId);
    },
    result: own && !pending ? fetchNow.data : undefined,
    error: own ? fetchNow.error : null,
  };
}

export type BankFetch = ReturnType<typeof useBankFetch>;

export function BankFetchButton({ fetch }: { fetch: BankFetch }) {
  const { t } = useI18n();
  if (!fetch.shown) return null;
  return (
    <button type="button" className="btn" disabled={fetch.pending} aria-busy={fetch.pending} onClick={fetch.run} data-testid="connection-fetch">
      {fetch.pending ? t('bankFetch.running') : t('bankFetch.now')}
    </button>
  );
}

/**
 * The result of a fetch on the page. The live region is there before the first fetch, so the result is announced; while it
 * is empty it takes no room. A result stays where the fetch itself took the button away (the connection needs the person).
 */
export function BankFetchResult({ fetch, currency }: { fetch: BankFetch; currency: string }) {
  return (
    <>
      {(fetch.shown || fetch.result !== undefined) && (
        <div role="status" aria-live="polite" className={`stack-sm ${styles['fetchResult']}`}>
          {fetch.result !== undefined && <FetchOutcome result={fetch.result} currency={currency} />}
        </div>
      )}
      {fetch.error !== null && <ErrorNotice error={fetch.error} />}
    </>
  );
}

/**
 * The connection of one bank account to its bank, on the bank page. It shows nothing where the installation has no fetch
 * set up and the account never had a connection, so the page stays as it was. While `hidden` it stays mounted, so an open
 * dialog or a running renewal is not lost.
 */
export function BankConnectionPanel({ id, hidden, account, statements }: { id: string; hidden: boolean; account: BankAccount; statements: Parameters<typeof proposeFetchFrom>[0] }) {
  const { t, date } = useI18n();
  const canWrite = useCan('bank_connections:write');
  const canReadKey = useCan('bank_fetch_key:read');
  const state = useBankConnection(account.id);
  const [connecting, setConnecting] = useState<BankAccount | undefined>(undefined);
  const [ending, setEnding] = useState<BankAccount | undefined>(undefined);
  const headingId = useId();
  if (state === undefined) return null;
  const { connection, available, consent, paused } = state;
  // Said again here, not taken from the state: TypeScript narrows `connection` through this constant.
  const open = connection !== null && connection.status !== 'ended';
  const canConnect = available && canWrite && !open;
  const canAct = canWrite && !paused;

  return (
    <section id={id} hidden={hidden} className="card stack" aria-labelledby={headingId} data-testid="bank-connection">
      <h2 id={headingId} className="h3">
        {t('bankConn.title')}
      </h2>
      {connection === null && available && <p>{t('bankConn.none')}</p>}
      {!available && !open && (
        <p data-testid="connection-unavailable">
          {t('bankConn.unavailable')} {canReadKey && <Link to="/settings/bank-fetch">{t('bankConn.keyLink')}</Link>}
        </p>
      )}
      {connection !== null && connection.status === 'ended' && <p className="muted" data-testid="connection-ended">{t('bankConn.ended', { date: connection.lastDay === null ? '' : date(connection.lastDay) })}</p>}
      {open && (
        <dl className={styles['facts']} data-testid="connection-facts">
          <dt>{t('bankConn.bank')}</dt>
          <dd>{connection.bankName}</dd>
          <dt>{t('bankConn.from')}</dt>
          <dd>{date(connection.fetchedFrom)}</dd>
          <dt>{t('bankConn.until')}</dt>
          <dd>{date(connection.consentUntil)}</dd>
        </dl>
      )}
      {paused && (
        <Alert kind="warn" live={false}>
          <span data-testid="connection-paused">
            {t(`bankConn.paused.${connection?.provider ?? 'yaxi'}`)} {canReadKey && <Link to="/settings/bank-fetch">{t('bankConn.keyLink')}</Link>}
          </span>
        </Alert>
      )}
      {connection !== null && connection.status === 'needs_person' && (
        <Alert kind="warn" title={t('bankConn.needsPerson.title')}>
          <span>{t('bankConn.needsPerson.body')}</span>
          {canAct && <RenewAction account={account} />}
        </Alert>
      )}
      {open && connection !== null && <LastFetch connection={connection} />}
      {consent.kind === 'soon' && (
        <Alert kind="warn" live={false}>
          <span data-testid="consent-soon">{t('bankConn.consent.soon', { days: consent.days })}</span>
          {canAct && <RenewAction account={account} />}
        </Alert>
      )}
      {consent.kind === 'over' && (
        <Alert kind="warn" live={false}>
          <span data-testid="consent-over">{t('bankConn.consent.over')}</span>
          {canAct && <RenewAction account={account} />}
        </Alert>
      )}
      {!open && available && account.iban === null && (
        <p data-testid="connection-no-iban">
          {t('bankConn.noIban')} <Link to="/settings/bank-accounts">{t('bankAccounts.open')}</Link>
        </p>
      )}
      {(open && canWrite) || (canConnect && account.iban !== null) ? (
        <div className="cluster">
          {open && canWrite && connection !== null && (
            <button type="button" className="btn" onClick={() => setEnding(account)} aria-label={t('bankConn.endLabel', { bank: connection.bankName })} data-testid="connection-end">
              {t('bankConn.end')}
            </button>
          )}
          {canConnect && account.iban !== null && (
            <button type="button" className="btn btn-primary" onClick={() => setConnecting(account)} data-testid="connection-connect">
              {t('bankConn.connect')}
            </button>
          )}
        </div>
      ) : null}
      <ConnectDialog account={connecting} statements={statements} onClose={() => setConnecting(undefined)} />
      <EndDialog account={ending} connection={connection ?? undefined} onClose={() => setEnding(undefined)} />
    </section>
  );
}
