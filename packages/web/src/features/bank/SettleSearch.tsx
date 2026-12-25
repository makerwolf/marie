import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useId, useMemo, useState, type Ref } from 'react';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { useDebounced } from '../receipts/useDebounced';
import type { Transaction } from './bankModel';
import { invoicePart, receiptPart, type DraftPart } from './settleModel';
import styles from './Bank.module.css';

/** How many hits are listed at once; the rest asks for a narrower search. */
const SHOWN = 50;

interface Hit {
  readonly id: string;
  readonly kind: 'invoice' | 'receipt';
  readonly number: string | null;
  readonly name: string;
  readonly date: string | null;
  readonly amount: number | null;
  readonly currency: string;
  readonly income: boolean;
  readonly foreign: boolean;
}

const fold = (value: string): string => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * The search of the settlement editor: open invoices and ready receipts in both directions (a settlement goes both ways), the ones that
 * are parts already left out. Tick any number of hits, add them at once; "all shown" ticks the whole list. Two reads for the invoices (the
 * server searches), one for the receipts (searched here), no request per hit.
 */
export function SettleSearch({ transaction, taken, onAdd, inputRef }: { transaction: Transaction; taken: ReadonlySet<string>; onAdd: (parts: DraftPart[]) => void; inputRef: Ref<HTMLInputElement> }) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const inputId = useId();
  const [text, setText] = useState('');
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const debounced = useDebounced(text.trim(), 250);
  const search = debounced === '' ? {} : { search: debounced };
  const issued = useQuery({ ...commandQuery('invoice.list', { status: 'issued', type: 'invoice', limit: 100, ...search }, 5_000), placeholderData: keepPreviousData });
  const partly = useQuery({ ...commandQuery('invoice.list', { status: 'partly_paid', type: 'invoice', limit: 100, ...search }, 5_000), placeholderData: keepPreviousData });
  const receipts = useQuery({ ...commandQuery('receipt.list', { status: 'ready', bookingDraft: false, limit: 100, order: 'newest' }, 5_000), placeholderData: keepPreviousData });

  const hits = useMemo((): Hit[] => {
    const words = fold(text).split(/\s+/u).filter(Boolean);
    const invoices: Hit[] = [...(issued.data?.documents ?? []), ...(partly.data?.documents ?? [])]
      .filter((document) => document.openAmount > 0 && !taken.has(document.id))
      .sort((a, b) => (a.issueDate ?? '').localeCompare(b.issueDate ?? '') || (a.number ?? '').localeCompare(b.number ?? ''))
      .map((document) => ({ id: document.id, kind: 'invoice', number: document.number, name: document.contactName, date: document.issueDate, amount: document.openAmount, currency: document.currency, income: false, foreign: false }));
    const slips: Hit[] = (receipts.data?.receipts ?? [])
      .filter((receipt) => !taken.has(receipt.id) && words.every((word) => fold(`${receipt.documentNumber ?? ''} ${receipt.supplierName ?? ''}`).includes(word)))
      .map((receipt) => ({
        id: receipt.id,
        kind: 'receipt',
        number: receipt.documentNumber,
        name: receipt.supplierName ?? '',
        date: receipt.issueDate,
        amount: receipt.paidTotal ?? receipt.grossTotal,
        currency: receipt.currency ?? transaction.currency,
        income: receipt.direction === 'income',
        foreign: (receipt.currency ?? transaction.currency) !== transaction.currency,
      }));
    return [...invoices, ...slips];
  }, [text, issued.data, partly.data, receipts.data, taken, transaction.currency]);
  const shown = hits.slice(0, SHOWN);
  const error = issued.error ?? partly.error ?? receipts.error;
  // The answer of an earlier search is not shown for the new text (a tick on it would add the wrong documents).
  const stale = debounced !== text.trim() || issued.isPlaceholderData || partly.isPlaceholderData;
  const loading = ((issued.isPending || partly.isPending || receipts.isPending) && hits.length === 0) || stale;
  const tickedHits = hits.filter((hit) => ticked.has(`${hit.kind}:${hit.id}`));
  const allTicked = shown.length > 0 && shown.every((hit) => ticked.has(`${hit.kind}:${hit.id}`));

  const toggle = (key: string, on: boolean): void =>
    setTicked((previous) => {
      const next = new Set(previous);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const toggleAll = (on: boolean): void => setTicked(on ? new Set(shown.map((hit) => `${hit.kind}:${hit.id}`)) : new Set());

  const add = (): void => {
    const parts = tickedHits.map((hit) => {
      if (hit.kind === 'invoice') return invoicePart({ id: hit.id, number: hit.number, contactName: hit.name, openAmount: hit.amount ?? 0, currency: hit.currency }, i18n.locale);
      const receipt = receipts.data?.receipts.find((candidate) => candidate.id === hit.id);
      return receiptPart({ id: hit.id, documentNumber: hit.number, supplierName: hit.name === '' ? null : hit.name, grossTotal: hit.amount, currency: receipt?.currency ?? null, direction: hit.income ? 'income' : 'expense' }, transaction.currency);
    });
    setTicked(new Set());
    onAdd(parts);
  };

  return (
    <section className="stack" aria-labelledby={`${inputId}-title`} data-testid="settle-search">
      <h4 id={`${inputId}-title`} className={styles['subhead']}>
        {t('settle.add.title')}
      </h4>
      <div className="field">
        <label htmlFor={inputId}>{t('settle.add.search')}</label>
        <input id={inputId} ref={inputRef} className="input" type="search" autoComplete="off" value={text} onChange={(event) => setText(event.target.value)} placeholder={t('settle.add.placeholder')} aria-describedby={`${inputId}-hint`} onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()} />
        <div id={`${inputId}-hint`} className="hint">
          {t('settle.add.hint')}
        </div>
      </div>
      {error !== null && <ErrorNotice error={error} />}
      {loading ? (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      ) : shown.length === 0 ? (
        <p className="muted" data-testid="settle-none">
          {t('settle.add.none')}
        </p>
      ) : (
        <>
          <label className={styles['settleAll']}>
            <input type="checkbox" checked={allTicked} onChange={(event) => toggleAll(event.target.checked)} data-testid="settle-select-all" />
            <span>{t('settle.add.selectAll', { count: shown.length })}</span>
          </label>
          <ul className={styles['settleHits']} aria-label={t('settle.add.results')} data-testid="settle-hits">
            {shown.map((hit) => {
              const key = `${hit.kind}:${hit.id}`;
              const label = hit.number ?? hit.name;
              return (
                <li key={key} className={styles['settleHit']} data-testid="settle-hit">
                  <label className={styles['settleHitLabel']}>
                    <input type="checkbox" checked={ticked.has(key)} onChange={(event) => toggle(key, event.target.checked)} aria-label={`${t(`settle.kind.${hit.kind}`)} ${label}`} />
                    <span className="stack-sm">
                      <span className="cluster">
                        <span className={styles['kind']}>{t(`settle.kind.${hit.kind}`)}</span>
                        {hit.income && <span className={styles['incomeMark']}>{t('settle.income')}</span>}
                        <strong>{hit.number ?? t('settle.noNumber')}</strong>
                        {hit.name !== '' && <span>{hit.name}</span>}
                      </span>
                      <span className="muted">
                        {hit.amount !== null && (hit.kind === 'invoice' ? t('settle.add.openInvoice', { amount: money(hit.amount, hit.currency) }) : t('settle.add.receiptGross', { amount: money(hit.amount, hit.currency) }))}
                        {hit.date !== null && ` · ${date(hit.date)}`}
                      </span>
                      {hit.foreign && <span className="hint">{t(hit.kind === 'invoice' ? 'settle.add.foreignInvoice' : 'settle.add.foreign', { currency: hit.currency })}</span>}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          {hits.length > shown.length && <p className="hint">{t('settle.add.more', { count: hits.length - shown.length })}</p>}
          <div>
            <button type="button" className="btn" disabled={tickedHits.length === 0} onClick={add} data-testid="settle-add">
              {t('settle.add.button', { count: tickedHits.length })}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
