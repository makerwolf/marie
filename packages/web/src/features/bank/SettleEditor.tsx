import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n, type Translator } from '../../i18n';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { taxCodeLabel, type TaxCodeInfo } from '../receipts/taxCodes';
import { useDebounced } from '../receipts/useDebounced';
import type { Transaction } from './bankModel';
import { SettleProposals } from './SettleProposals';
import { SettleSearch } from './SettleSearch';
import {
  addParts,
  changePart,
  derivedByKey,
  deriveInputOf,
  documentIdsOf,
  focusAfterRemove,
  movementPart,
  previewByKey,
  removePart,
  requestOf,
  summaryOf,
  type Derived,
  type DraftPart,
  type InvoicePart,
  type ReceiptPart,
  type LocalProblem,
  type MovementPart,
  type PreviewPart,
  type SettlePreview,
} from './settleModel';
import styles from './Bank.module.css';

export type SettleResult = CommandOutput<'bank_transaction.settle'>;

/** The text of a problem: the editor's own sentence for a code it knows, else what the server said. */
function problemText(i18n: Translator, prefix: 'settle.problem.' | 'settle.whole.', problem: { code: string; message: string }): string {
  const key = `${prefix}${problem.code}`;
  return i18n.has(key) ? i18n.t(key) : problem.message;
}

function partName(i18n: Translator, part: DraftPart, movementNumber: number): string {
  if (part.kind === 'movement') return i18n.t('settle.move.name', { n: movementNumber });
  const number = part.number ?? i18n.t('settle.noNumber');
  return part.name === '' ? number : `${number} ${part.name}`;
}

/** What the part moves on the bank account, in words (the sign is a word, not a colour). */
function Effect({ preview, currency }: { preview: PreviewPart | undefined; currency: string }) {
  const { t, money } = useI18n();
  if (preview === undefined || preview.bankAmount === null) return <p className="muted" data-testid="settle-effect">{t('settle.effect.none')}</p>;
  const amount = money(Math.abs(preview.bankAmount), currency);
  return (
    <p className="num" data-testid="settle-effect" data-amount={preview.bankAmount}>
      {preview.bankAmount >= 0 ? t('settle.effect.in', { amount }) : t('settle.effect.out', { amount })}
    </p>
  );
}

interface RowProps {
  part: DraftPart;
  movementNumber: number;
  transaction: Transaction;
  preview: PreviewPart | undefined;
  local: LocalProblem | undefined;
  accounts: readonly { id: string; name: string; kind: string; defaultTaxCode: string | null }[];
  taxCodes: readonly TaxCodeInfo[];
  onChange: (key: string, change: Partial<InvoicePart> | Partial<ReceiptPart> | Partial<MovementPart>) => void;
  onRemove: (key: string) => void;
  register: (key: string, element: HTMLElement | null) => void;
}

function PartRow({ part, movementNumber, transaction, preview, local, accounts, taxCodes, onChange, onRemove, register }: RowProps) {
  const i18n = useI18n();
  const { t, money } = i18n;
  const id = useId();
  const name = partName(i18n, part, movementNumber);
  const problem = preview?.problem ?? null;
  const problemMessage = local !== undefined ? t(`settle.local.${local}`) : problem !== null ? problemText(i18n, 'settle.problem.', problem) : undefined;
  const calculating = local === 'calculating';
  const describedBy = problemMessage === undefined ? undefined : `${id}-problem`;

  return (
    <li className={styles['settlePart']} data-testid="settle-part" data-kind={part.kind} data-problem={problemMessage === undefined || calculating ? undefined : 'true'}>
      <div className={styles['settlePartBody']}>
        <p className="cluster">
          <span className={styles['kind']}>{t(`settle.kind.${part.kind}`)}</span>
          {part.kind === 'receipt' && part.direction === 'income' && <span className={styles['incomeMark']}>{t('settle.income')}</span>}
          <strong>{name}</strong>
        </p>

        {part.kind === 'invoice' && (
          <div className="field">
            <label htmlFor={`${id}-amount`}>{t('settle.amount')}</label>
            <input
              id={`${id}-amount`}
              ref={(element) => register(part.key, element)}
              className={`input ${styles['settleAmount']}`}
              inputMode="decimal"
              autoComplete="off"
              value={part.amountText}
              aria-label={t('settle.amount.label', { name })}
              onChange={(event) => onChange(part.key, { amountText: event.target.value })}
              {...(problemMessage !== undefined && !calculating && { 'aria-invalid': true })}
              {...(describedBy !== undefined && { 'aria-describedby': describedBy })}
            />
            <div className="hint">{t('settle.openOnInvoice', { amount: money(part.openAmount, part.currency) })}</div>
          </div>
        )}

        {part.kind === 'receipt' && <p className="muted">{t('settle.receipt.whole', { amount: part.gross === null ? '–' : money(part.gross, part.currency) })}</p>}

        {part.kind === 'receipt' && part.foreign && (
          <div className="field">
            <label htmlFor={`${id}-amount`}>{t('settle.bankAmount', { currency: transaction.currency })}</label>
            <input
              id={`${id}-amount`}
              ref={(element) => register(part.key, element)}
              className={`input ${styles['settleAmount']}`}
              inputMode="decimal"
              autoComplete="off"
              value={part.amountText}
              aria-label={t('settle.bankAmount.label', { name })}
              onChange={(event) => onChange(part.key, { amountText: event.target.value })}
              {...(problemMessage !== undefined && !calculating && { 'aria-invalid': true })}
              {...(describedBy !== undefined && { 'aria-describedby': describedBy })}
            />
            <div className="hint">{t('settle.bankAmount.hint', { currency: part.currency })}</div>
          </div>
        )}

        {part.kind === 'movement' && (
          <MovementFields part={part} id={id} accounts={accounts} taxCodes={taxCodes} describedBy={describedBy} invalid={problemMessage !== undefined && !calculating} onChange={(change) => onChange(part.key, change)} register={register} name={name} />
        )}

        <Effect preview={preview} currency={transaction.currency} />
        {problemMessage !== undefined && (
          <p id={`${id}-problem`} className={calculating ? 'muted' : 'field-error'} data-testid="settle-part-problem">
            {problemMessage}
          </p>
        )}
      </div>
      <button
        type="button"
        className="btn btn-quiet btn-sm"
        ref={part.kind === 'receipt' && !part.foreign ? (element) => register(part.key, element) : undefined}
        aria-label={t('settle.remove.label', { name })}
        onClick={() => onRemove(part.key)}
        data-testid="settle-remove"
      >
        {t('settle.remove')}
      </button>
    </li>
  );
}

function MovementFields({
  part,
  id,
  accounts,
  taxCodes,
  describedBy,
  invalid,
  onChange,
  register,
  name,
}: {
  part: MovementPart;
  id: string;
  name: string;
  accounts: RowProps['accounts'];
  taxCodes: readonly TaxCodeInfo[];
  describedBy: string | undefined;
  invalid: boolean;
  onChange: (change: Partial<MovementPart>) => void;
  register: RowProps['register'];
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const expense = (part.direction === 'out') !== part.refund;
  const kind = expense ? 'expense' : 'income';
  const side = expense ? 'input' : 'output';
  const categories = accounts.filter((account) => account.kind === kind);
  const codes = taxCodes.filter((code) => code.direction === 'both' || code.direction === side);
  return (
    <div className={styles['settleFields']}>
      <div className="field">
        <label htmlFor={`${id}-direction`}>{t('settle.move.direction')}</label>
        <select id={`${id}-direction`} className="select" value={part.refund ? `${part.direction}-refund` : part.direction} onChange={(event) => onChange({ direction: event.target.value.startsWith('out') ? 'out' : 'in', refund: event.target.value.endsWith('-refund'), accountId: null, taxCodeKey: null })}>
          <option value="out">{t('settle.move.out')}</option>
          <option value="in">{t('settle.move.in')}</option>
          <option value="in-refund">{t('settle.move.inRefund')}</option>
          <option value="out-refund">{t('settle.move.outRefund')}</option>
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${id}-category`}>{t('settle.move.category')}</label>
        <select
          id={`${id}-category`}
          ref={(element) => register(part.key, element)}
          className="select"
          value={part.accountId ?? ''}
          onChange={(event) => {
            const accountId = event.target.value === '' ? null : event.target.value;
            const fallback = accounts.find((account) => account.id === accountId)?.defaultTaxCode ?? null;
            const usable = fallback !== null && codes.some((code) => code.key === fallback);
            onChange({ accountId, ...(part.taxCodeKey === null && usable && { taxCodeKey: fallback }) });
          }}
        >
          <option value="">{t('settle.move.category.placeholder')}</option>
          {categories.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${id}-tax`}>{t('settle.move.tax')}</label>
        <select id={`${id}-tax`} className="select" value={part.taxCodeKey ?? ''} onChange={(event) => onChange({ taxCodeKey: event.target.value === '' ? null : event.target.value })}>
          <option value="">{t('settle.move.tax.placeholder')}</option>
          {codes.map((code) => (
            <option key={code.key} value={code.key}>
              {taxCodeLabel(i18n, code)}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${id}-amount`}>{t('settle.amount')}</label>
        <input
          id={`${id}-amount`}
          className={`input ${styles['settleAmount']}`}
          inputMode="decimal"
          autoComplete="off"
          value={part.amountText}
          aria-label={t('settle.amount.label', { name })}
          onChange={(event) => onChange({ amountText: event.target.value })}
          {...(invalid && { 'aria-invalid': true })}
          {...(describedBy !== undefined && { 'aria-describedby': describedBy })}
        />
        <div className="hint">{t('settle.move.hint')}</div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-description`}>{t('settle.move.description')}</label>
        <input id={`${id}-description`} className="input" autoComplete="off" value={part.description} onChange={(event) => onChange({ description: event.target.value })} />
      </div>
    </div>
  );
}

/**
 * The settlement editor (ADR-0025), in place on the bank page: one transaction explained by several parts and booked as one entry. The
 * figures are the server's (`settle_preview`, asked after a pause in typing, the last answer stays while it recalculates); the browser
 * reads typed amounts and keeps the list of parts (`settleModel.ts`).
 */
export function SettleEditor({ transaction, onSettled, onClose, initialParts }: { transaction: Transaction; onSettled: (result: SettleResult) => void; onClose: () => void; initialParts?: readonly DraftPart[] }) {
  const i18n = useI18n();
  const { t, money } = i18n;
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const targets = useRef(new Map<string, HTMLElement>());
  const pendingFocus = useRef<string | 'search' | undefined>(undefined);
  const [parts, setParts] = useState<readonly DraftPart[]>(initialParts ?? []);
  const [announcement, setAnnouncement] = useState('');
  const [dateText, setDateText] = useState(isoToInput(transaction.bookingDate));
  const date = parseDateText(dateText);
  const dateOk = date.ok;
  const paymentDate = date.ok && date.iso !== transaction.bookingDate ? date.iso : undefined;

  useEffect(() => {
    heading.current?.focus({ preventScroll: false });
  }, []);
  useEffect(() => {
    const wanted = pendingFocus.current;
    if (wanted === undefined) return;
    pendingFocus.current = undefined;
    (wanted === 'search' ? searchInput.current : targets.current.get(wanted))?.focus();
  }, [parts]);

  const accountsQuery = useQuery(commandQuery('account.list', { activeOnly: true }, 5 * 60_000));
  const codesQuery = useQuery({ ...commandQuery('tax_code.list', { on: transaction.bookingDate }, 10 * 60_000), placeholderData: keepPreviousData });
  const accounts = accountsQuery.data?.accounts ?? [];
  const taxCodes = codesQuery.data?.codes ?? [];

  // The server calculates net and tax of a fee (one call for all fees).
  const derivation = deriveInputOf(parts, transaction.bookingDate, transaction.currency, (key) => {
    const code = taxCodes.find((candidate) => candidate.key === key);
    return code === undefined ? undefined : i18n.number(code.rateBp / 100, { maximumFractionDigits: 2 });
  });
  const deriveText = JSON.stringify(derivation);
  const deriveDebounced = useDebounced(deriveText, 300);
  const deriveNow = JSON.parse(deriveDebounced) as typeof derivation;
  const derived = useQuery({
    queryKey: ['command', 'receipt.derive_amounts', deriveDebounced],
    queryFn: async ({ signal }) => ({ keys: deriveNow.keys, derived: await callCommand('receipt.derive_amounts', deriveNow.input, { signal }) }),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    enabled: deriveNow.keys.length > 0,
  });
  // The answer carries the keys it was asked for: a recalculation in flight never puts a figure on another part.
  const derivedMap = useMemo(() => derivedByKey(derived.data?.keys ?? [], derived.data?.derived as Derived | undefined), [derived.data]);
  const derivedCurrent = deriveDebounced === deriveText && (derivation.keys.length === 0 || (derived.data !== undefined && !derived.isPlaceholderData));

  const request = requestOf(parts, derivedMap, true);
  const requestText = JSON.stringify({ parts: request.parts, keys: request.keys, paymentDate: paymentDate ?? null });
  const requestDebounced = useDebounced(requestText, 300);
  const requestNow = JSON.parse(requestDebounced) as { parts: typeof request.parts; keys: string[]; paymentDate: string | null };
  const previewQuery = useQuery({
    queryKey: ['command', 'bank_transaction.settle_preview', transaction.id, requestDebounced],
    queryFn: async ({ signal }) => ({
      keys: requestNow.keys,
      preview: await callCommand('bank_transaction.settle_preview', { id: transaction.id, parts: requestNow.parts, ...(requestNow.paymentDate !== null && { paymentDate: requestNow.paymentDate }) }, { signal }),
    }),
    placeholderData: keepPreviousData,
    staleTime: 0,
    gcTime: 5_000,
    enabled: requestNow.parts.length > 0,
  });
  const previewData = request.parts.length === 0 ? undefined : previewQuery.data;
  const preview: SettlePreview | undefined = previewData?.preview;
  const previews = useMemo(() => previewByKey(previewData?.keys ?? [], preview), [previewData, preview]);
  const calculating = requestDebounced !== requestText || previewQuery.isFetching || !derivedCurrent;

  const summary = summaryOf(preview, request, parts.length);
  const wholeProblems = (preview?.problems ?? []).filter((problem) => !(problem.code === 'too_few_parts' && parts.length < 2));
  const canBook = !calculating && dateOk && summary.status !== 'start' && summary.status !== 'blocked' && summary.status !== 'over' && preview?.canSettle === true && request.incomplete.size === 0;

  const book = useMutation({
    mutationFn: () => callCommand('bank_transaction.settle', { id: transaction.id, parts: request.parts, ...(paymentDate !== undefined && { paymentDate }) }),
    onSuccess: onSettled,
  });

  const add = (added: DraftPart[]): void => {
    const next = addParts(parts, added);
    const first = next.find((part) => !parts.some((old) => old.key === part.key));
    pendingFocus.current = first?.key;
    setAnnouncement(t('settle.added', { count: next.length - parts.length }));
    setParts(next);
  };
  const addMovement = (): void => {
    const part = movementPart(transaction.amount);
    pendingFocus.current = part.key;
    setAnnouncement(t('settle.added', { count: 1 }));
    setParts([...parts, part]);
  };
  const remove = (key: string): void => {
    pendingFocus.current = focusAfterRemove(parts, key) ?? 'search';
    setAnnouncement(t('settle.removed'));
    setParts(removePart(parts, key));
  };
  const change = (key: string, patch: Partial<InvoicePart> | Partial<ReceiptPart> | Partial<MovementPart>): void => setParts((current) => changePart(current, key, patch));
  const register = (key: string, element: HTMLElement | null): void => {
    if (element === null) targets.current.delete(key);
    else targets.current.set(key, element);
  };

  const taken = documentIdsOf(parts);
  let movementCount = 0;
  const restAmount = summary.rest === null ? undefined : Math.abs(summary.rest);

  return (
    <div className="stack-lg" data-testid="settle-editor">
      <div className="cluster-between">
        <h3 id={headingId} ref={heading} tabIndex={-1} className="h3">
          {t('settle.title')}
        </h3>
        <button type="button" className="btn btn-sm" onClick={onClose} data-testid="settle-close">
          {t('settle.close')}
        </button>
      </div>

      <Alert kind="info" live={false}>
        <span data-testid="settle-how">{t('settle.how')}</span>
        <small>
          <strong>{t('settle.limits.title')}:</strong> {t('settle.limit.receipt')} {t('settle.limit.discount')}
        </small>
      </Alert>

      <section className="stack" aria-label={t('settle.parts', { count: parts.length })}>
        <h4 className={styles['subhead']}>{t('settle.parts', { count: parts.length })}</h4>
        {parts.length === 0 ? (
          <p className="muted" data-testid="settle-no-parts">
            {t('settle.parts.none')}
          </p>
        ) : (
          <ol className={styles['settleParts']} data-testid="settle-parts">
            {parts.map((part) => {
              if (part.kind === 'movement') movementCount += 1;
              return (
                <PartRow
                  key={part.key}
                  part={part}
                  movementNumber={movementCount}
                  transaction={transaction}
                  preview={previews.get(part.key)}
                  local={request.incomplete.get(part.key)}
                  accounts={accounts}
                  taxCodes={taxCodes}
                  onChange={change}
                  onRemove={remove}
                  register={register}
                />
              );
            })}
          </ol>
        )}
      </section>

      <SettleSearch transaction={transaction} taken={taken} onAdd={add} inputRef={searchInput} />

      <div>
        <button type="button" className="btn" onClick={addMovement} data-testid="settle-add-movement">
          {t('settle.move.add')}
        </button>
      </div>

      <DateField label={t('settle.date.label')} text={dateText} onTextChange={setDateText} hint={t('settle.date.hint')} required />

      <div className={styles['settleSummary']} data-testid="settle-summary" data-status={summary.status} aria-busy={calculating}>
        <h4 className={styles['subhead']}>{t('settle.sum.title')}</h4>
        <dl className={styles['settleFigures']}>
          <div>
            <dt>{t('settle.sum.transaction')}</dt>
            <dd className="num" data-testid="settle-open">
              {money(Math.abs(transaction.openAmount), transaction.currency)}
            </dd>
          </div>
          <div>
            <dt>{t('settle.sum.explained')}</dt>
            <dd className="num" data-testid="settle-explained">
              {preview === undefined ? t('settle.sum.none') : money(Math.abs(preview.explained), transaction.currency)}
            </dd>
          </div>
          <div>
            <dt>{summary.status === 'over' ? t('settle.sum.over') : t('settle.sum.rest')}</dt>
            <dd className="num" data-testid="settle-rest">
              {restAmount === undefined ? t('settle.sum.none') : money(restAmount, transaction.currency)}
            </dd>
          </div>
        </dl>
        {wholeProblems.length > 0 && (
          <div className="stack-sm" data-testid="settle-problems">
            <strong>{t('settle.whole.problems')}</strong>
            <ul>
              {wholeProblems.map((problem) => (
                <li key={problem.code}>{problemText(i18n, 'settle.whole.', problem)}</li>
              ))}
            </ul>
          </div>
        )}
        {/* The only live region of the summary: a sentence about the state, without figures, so typing does not make it chatter. */}
        <p role="status" aria-live="polite" data-testid="settle-status">
          {calculating && parts.length > 0 ? t('settle.status.calculating') : t(`settle.status.${summary.status}`)}
        </p>
        {summary.status === 'rest' && <p className="hint">{t('settle.rest.note')}</p>}
        {previewQuery.error !== null && request.parts.length > 0 && <ErrorNotice error={previewQuery.error} />}
        {book.error !== null && <ErrorNotice error={book.error} />}
        <p className="hint">{t('settle.book.note')}</p>
        <div className="cluster">
          <button type="button" className="btn btn-primary" disabled={!canBook || book.isPending} onClick={() => book.mutate()} data-testid="settle-book">
            {book.isPending ? t('settle.book.pending') : t('settle.book')}
          </button>
        </div>
      </div>

      <p role="status" className="visually-hidden" data-testid="settle-announce">
        {announcement}
      </p>
    </div>
  );
}

/** The section on the bank page: a short lead and the button; the editor opens in its place. */
export function SettleSection({ transaction, onSettled }: { transaction: Transaction; onSettled: (result: SettleResult) => void }) {
  const { t } = useI18n();
  const bank = useCan('bank:write');
  const ledger = useCan('ledger:write');
  const receipts = useCan('receipts:write');
  const [open, setOpen] = useState(false);
  const [initial, setInitial] = useState<readonly DraftPart[] | undefined>(undefined);
  const opener = useRef<HTMLButtonElement>(null);
  const allowed = bank && ledger && receipts;
  if (open) {
    return (
      <section data-testid="settle-section" aria-label={t('settle.title')}>
        <SettleEditor
          transaction={transaction}
          {...(initial !== undefined && { initialParts: initial })}
          onSettled={(result) => {
            setOpen(false);
            setInitial(undefined);
            onSettled(result);
          }}
          onClose={() => {
            setOpen(false);
            setInitial(undefined);
            // The editor is gone; the keyboard goes back to the button that opened it.
            setTimeout(() => opener.current?.focus(), 0);
          }}
        />
      </section>
    );
  }
  return (
    <section className="stack" aria-labelledby="settle-title" data-testid="settle-section">
      <h3 id="settle-title" className="h3">
        {t('settle.title')}
      </h3>
      <p className="muted">{allowed ? t('settle.lead') : t('settle.noRights')}</p>
      {allowed && <SettleProposals transaction={transaction} onTake={(parts) => { setInitial(parts); setOpen(true); }} />}
      {allowed && (
        <div>
          <button ref={opener} type="button" className="btn" onClick={() => setOpen(true)} aria-expanded={false} data-testid="settle-open-editor">
            {t('settle.open')}
          </button>
        </div>
      )}
    </section>
  );
}
