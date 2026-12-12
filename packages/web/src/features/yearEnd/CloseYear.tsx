import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useCan, useCommandMutation, useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { Icon } from '../../ui/Icon';
import { PageHeader } from '../../ui/PageHeader';
import { YearChooser } from './YearChooser';
import { YearEndTabs } from './YearEndTabs';
import { defaultCloseYear, earlierYearOf, openShould, periodsText, waitingFor, type CloseCheck, type CloseItem, type ShouldKey } from './closeModel';
import styles from './YearEnd.module.css';

/** Where an open point is solved. Only the year-end page and the targets that know a year or a filter get it in the address. */
function ItemLink({ item, year }: { item: CloseItem; year: number }) {
  const { t } = useI18n();
  const y = String(year);
  switch (item.key) {
    case 'year_not_over':
      return null;
    case 'depreciation_missing':
      return (
        <Link to="/assets" search={{ year }}>
          {t('yearEnd.close.link.depreciation_missing', { year: y })}
        </Link>
      );
    case 'earlier_year_open': {
      const earlier = Number(item.detail);
      if (!Number.isInteger(earlier)) return null;
      return (
        <Link to="/year-end/close" search={{ year: earlier }}>
          {t('yearEnd.close.link.earlier_year_open', { earlier: String(earlier) })}
        </Link>
      );
    }
    case 'draft_entries':
      return (
        <Link to="/journal" search={{ status: 'draft' }}>
          {t('yearEnd.close.link.draft_entries')}
        </Link>
      );
    case 'receipts_unbooked':
      return (
        <Link to="/receipts" search={{ status: 'needs_review' }}>
          {t('yearEnd.close.link.receipts_unbooked')}
        </Link>
      );
    case 'bank_transactions_open':
      return <Link to="/bank">{t('yearEnd.close.link.bank_transactions_open')}</Link>;
    case 'vat_periods_unfiled':
      return (
        <Link to="/vat" search={{ year }}>
          {t('yearEnd.close.link.vat_periods_unfiled', { year: y })}
        </Link>
      );
    case 'inquiries_open':
      return (
        <Link to="/inquiries" search={{ filter: 'open' }}>
          {t('yearEnd.close.link.inquiries_open')}
        </Link>
      );
    case 'suspense_balance':
      return <Link to="/journal">{t('yearEnd.close.link.suspense_balance')}</Link>;
    case 'accounts_without_line':
      return (
        <Link to="/year-end" search={{ year }}>
          {t('yearEnd.close.link.accounts_without_line')}
        </Link>
      );
  }
}

function itemSentence(item: CloseItem, year: number, t: ReturnType<typeof useI18n>['t'], date: ReturnType<typeof useI18n>['date']): string {
  const key = `yearEnd.close.item.${item.key}.${item.open ? 'open' : 'done'}` as const;
  return t(key, {
    year: String(year),
    count: item.count,
    date: date(`${year + 1}-01-01`, 'long'),
    earlier: item.detail ?? '',
    periods: periodsText(item.detail),
  });
}

function ItemRow({ item, year, children }: { item: CloseItem; year: number; children?: ReactNode }) {
  const { t, date } = useI18n();
  return (
    <li className={styles['closeItem']} data-testid="close-item" data-key={item.key} data-open={item.open}>
      <span className={`${styles['state']} ${item.open ? styles['stateOpen'] : styles['stateDone']}`} data-testid="close-state">
        <Icon name={item.open ? 'warning' : 'check'} size={16} />
        {t(item.open ? 'yearEnd.close.state.open' : 'yearEnd.close.state.done')}
      </span>
      <div className="stack-sm">
        <p>{itemSentence(item, year, t, date)}</p>
        {item.open && <ItemLink item={item} year={year} />}
        {children}
      </div>
    </li>
  );
}

/** What a closed year no longer allows: said before and after the close. */
function Locks({ year, title }: { year: number; title: string }) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="stack-sm" data-testid="close-locks">
      <h2 id={titleId}>{title}</h2>
      <ul>
        {[1, 2, 3].map((number) => (
          <li key={number}>{t(`yearEnd.close.locks.${number as 1 | 2 | 3}`, { year: String(year) })}</li>
        ))}
      </ul>
    </section>
  );
}

function CloseDialog({ year, accepted, pending, error, onConfirm, onClose }: { year: number; accepted: readonly CloseItem[]; pending: boolean; error: unknown; onConfirm: () => void; onClose: () => void }) {
  const { t, date } = useI18n();
  const titleId = useId();
  const formId = useId();
  const fieldId = useId();
  const [typed, setTyped] = useState('');
  const field = useRef<HTMLInputElement>(null);
  // The year field is where the person goes on. The native dialog also focuses the first field when it opens; this covers the order of effects.
  useEffect(() => {
    const timer = setTimeout(() => field.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);
  const valid = typed.trim() === String(year);
  return (
    <Dialog
      open
      onClose={onClose}
      labelledBy={titleId}
      wide
      footer={
        <div className="cluster">
          <button type="submit" form={formId} className="btn btn-primary" disabled={!valid || pending} data-testid="close-year-confirm">
            {pending ? t('yearEnd.close.dialog.working') : t('yearEnd.close.dialog.confirm', { year: String(year) })}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={pending} data-testid="close-year-cancel">
            {t('common.cancel')}
          </button>
        </div>
      }
    >
      <form
        id={formId}
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && !pending) onConfirm();
        }}
      >
        <h2 id={titleId}>{t('yearEnd.close.dialog.title', { year: String(year) })}</h2>
        <p>{t('yearEnd.close.dialog.lead', { year: String(year) })}</p>
        <section className="stack-sm" data-testid="close-dialog-accepted">
          {accepted.length === 0 ? (
            <p className="muted">{t('yearEnd.close.dialog.nothingOpen')}</p>
          ) : (
            <>
              <p>
                <strong>{t('yearEnd.close.dialog.accepted')}</strong>
              </p>
              <ul>
                {accepted.map((item) => (
                  <li key={item.key}>{itemSentence(item, year, t, date)}</li>
                ))}
              </ul>
            </>
          )}
        </section>
        <div className="field">
          <label htmlFor={fieldId}>{t('yearEnd.close.dialog.type', { year: String(year) })}</label>
          <input id={fieldId} className="input" inputMode="numeric" autoComplete="off" ref={field} value={typed} onChange={(event) => setTyped(event.target.value)} data-testid="close-year-field" />
          {typed.trim() !== '' && !valid && <small className="field-error">{t('yearEnd.close.dialog.wrongYear', { year: String(year) })}</small>}
        </div>
        {error !== null && error !== undefined && <ErrorNotice error={error} />}
      </form>
    </Dialog>
  );
}

function ClosedView({ check, year, justClosed }: { check: CloseCheck; year: number; justClosed: boolean }) {
  const { t, date } = useI18n();
  const stored = useCommandQuery('fiscal_year.list', {}, { staleTime: 0 }).data?.years.find((entry) => entry.year === year);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (justClosed) heading.current?.focus({ preventScroll: true });
  }, [justClosed]);
  return (
    <div className="stack" data-testid="year-closed">
      {justClosed && <Alert kind="ok">{t('yearEnd.close.done', { year: String(year) })}</Alert>}
      <section className="stack-sm">
        <h2 ref={heading} tabIndex={-1}>
          {t('yearEnd.close.title.closed', { year: String(year) })}
        </h2>
        {stored?.closedAt != null && <p>{t('yearEnd.closed.when', { date: date(stored.closedAt.slice(0, 10), 'long') })}</p>}
        {check.imported && <p>{t('yearEnd.closed.imported')}</p>}
      </section>
      <Locks year={year} title={t('yearEnd.closed.locked')} />
      <p>
        <Link to="/year-end" search={{ year }}>
          {t('yearEnd.close.report.after', { year: String(year) })}
        </Link>
      </p>
    </div>
  );
}

const AFFECTED = ['fiscal_year.', 'overview.', 'journal.', 'asset.', 'vat_return.', 'annual_report.'];

function CloseYear({ year }: { year: number }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const client = useQueryClient();
  const canPost = useCan('ledger:post');
  const reasonId = useId();
  const check = useCommandQuery('fiscal_year.close_check', { year }, { staleTime: 0 });
  const [accepted, setAccepted] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState(false);
  const [justClosed, setJustClosed] = useState(false);
  const close = useCommandMutation('fiscal_year.close', {
    onSuccess: async () => {
      setJustClosed(true);
      setDialog(false);
      await client.invalidateQueries({ predicate: (query) => query.queryKey[0] === 'command' && typeof query.queryKey[1] === 'string' && AFFECTED.some((prefix) => (query.queryKey[1] as string).startsWith(prefix)) });
    },
    // A refusal means the list is not what the person saw: it is read again, and the dialog says why.
    onError: () => client.invalidateQueries({ queryKey: ['command', 'fiscal_year.close_check'] }),
  });
  const go = (next: number): void => void navigate({ to: '/year-end/close', search: { year: next } });
  const data = check.data;
  const yearText = String(year);
  const toggle = (key: string, on: boolean): void =>
    setAccepted((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const acceptedItems = data === undefined ? [] : openShould(data).filter((item) => accepted.has(item.key));
  const waiting = data === undefined ? 'blocks' : waitingFor(data, accepted);
  const closed = data?.status === 'closed';
  const section = (weight: 'blocks' | 'should'): CloseItem[] => (data?.items ?? []).filter((item) => item.weight === weight);

  return (
    <>
      <PageHeader title={closed ? t('yearEnd.close.title.closed', { year: yearText }) : t('yearEnd.close.title', { year: yearText })} lead={closed ? undefined : t('yearEnd.close.lead')} />
      <YearEndTabs year={year} current="close" />
      <div className={styles['toolbar']}>
        <YearChooser year={year} onChange={go} />
      </div>
      {check.isError && <ErrorNotice error={check.error} />}
      {check.isPending && (
        <p role="status" className="muted">
          {t('yearEnd.close.loading')}
        </p>
      )}
      {data !== undefined && closed && <ClosedView check={data} year={year} justClosed={justClosed} />}
      {data !== undefined && !closed && (
        <div className="stack" data-testid="year-close">
          <p>
            <Link to="/year-end" search={{ year }}>
              {t('yearEnd.close.report', { year: yearText })}
            </Link>
          </p>
          {(['blocks', 'should'] as const).map((weight) => (
            <section key={weight} aria-labelledby={`close-${weight}`} className="stack-sm" data-testid={`close-${weight}`}>
              <h2 id={`close-${weight}`}>{t(`yearEnd.close.${weight}.title`)}</h2>
              <p className="muted">{t(`yearEnd.close.${weight}.lead`)}</p>
              <ul className={styles['closeItems']}>
                {section(weight).map((item) => (
                  <ItemRow key={item.key} item={item} year={year}>
                    {weight === 'should' && item.open && canPost && (
                      <label className="check">
                        <input type="checkbox" checked={accepted.has(item.key)} onChange={(event) => toggle(item.key, event.target.checked)} />
                        <span>{t(`yearEnd.close.accept.${item.key as ShouldKey}`)}</span>
                      </label>
                    )}
                  </ItemRow>
                ))}
              </ul>
            </section>
          ))}
          <Locks year={year} title={t('yearEnd.close.locks.title')} />
          <section aria-labelledby="close-noreturn" className="stack-sm">
            <h2 id="close-noreturn">{t('yearEnd.close.noreturn.title')}</h2>
            <p>{t('yearEnd.close.noreturn.body')}</p>
          </section>
          {canPost ? (
            <div className="stack-sm">
              <div>
                <button type="button" className="btn btn-primary" disabled={waiting !== null} {...(waiting !== null && { 'aria-describedby': reasonId })} onClick={() => setDialog(true)} data-testid="close-year-open">
                  {t('yearEnd.close.action', { year: yearText })}
                </button>
              </div>
              {waiting !== null && (
                <p id={reasonId} className="hint" data-testid="close-year-reason">
                  {t(waiting === 'blocks' ? 'yearEnd.close.action.reason.blocks' : 'yearEnd.close.action.reason.accept')}
                </p>
              )}
            </div>
          ) : (
            <Alert kind="info" live={false}>
              {t('yearEnd.close.need.post')}
            </Alert>
          )}
        </div>
      )}
      {dialog && data !== undefined && (
        <CloseDialog
          year={year}
          accepted={acceptedItems}
          pending={close.isPending}
          error={close.error}
          onConfirm={() => close.mutate({ year, accepted: acceptedItems.map((item) => item.key) })}
          onClose={() => {
            setDialog(false);
            close.reset();
          }}
        />
      )}
    </>
  );
}

/** The page "Jahr abschließen" (ADR-0051, slice 2). Without a year in the address it opens on the earliest year that is still open and has ended, else the previous year. */
export function CloseYearPage({ year }: { year: number | undefined }) {
  const { t } = useI18n();
  const base = defaultCloseYear(new Date());
  const probe = useCommandQuery('fiscal_year.close_check', { year: base }, { enabled: year === undefined, staleTime: 0 });
  if (year === undefined && probe.isPending) {
    return (
      <>
        <PageHeader title={t('yearEnd.close.title', { year: String(base) })} lead={t('yearEnd.close.lead')} />
        <p role="status" className="muted">
          {t('yearEnd.close.loading')}
        </p>
      </>
    );
  }
  const resolved = year ?? earlierYearOf(probe.data) ?? base;
  return <CloseYear key={resolved} year={resolved} />;
}
