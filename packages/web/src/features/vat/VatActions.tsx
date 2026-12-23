import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { callCommand } from '../../api/client';
import { useI18n } from '../../i18n';
import { todayIso } from '../../i18n/format';
import { downloadBlob } from '../../lib/hooks';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { nextDay } from './vatModel';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Dialog } from '../../ui/Dialog';
import { TextField } from '../../ui/Field';
import { OpenInPeriodHint } from '../inquiries/OpenInquiryHint';
import { commandPeriod, type FilingSummary, type PeriodRef, type State } from './vatModel';

type Dialogs = 'export' | 'submit' | 'correct' | 'discard' | 'record' | 'withdraw' | undefined;

/** Strips the separators of a tax number (`12-345/6789`); the server wants nine digits. */
export function cleanTaxNumber(text: string): string {
  return text.replace(/[\s/-]/gu, '');
}

function ExportForm({ period, active, parameters, onDone }: { period: PeriodRef; active: FilingSummary | undefined; parameters: Readonly<Record<string, string>>; onDone: () => void }) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [touched, setTouched] = useState(false);
  const [name, setName] = useState<string | undefined>(undefined);
  const valid = /^\d{9}$/u.test(cleanTaxNumber(text));
  const mutation = useMutation({
    mutationFn: () =>
      callCommand('vat_return.export', {
        ...(active === undefined ? { period: commandPeriod(period), ...(Object.keys(parameters).length > 0 && { parameters: { ...parameters } }) } : { filingId: active.id }),
        taxNumber: cleanTaxNumber(text),
      }),
    onSuccess: (file) => {
      downloadBlob(file.fileName, new Blob([file.content], { type: file.mediaType }));
      setName(file.fileName);
      // The tax number was only for this file: gone from the form as soon as it is made.
      setText('');
    },
  });
  const which = active === undefined ? 'live' : active.status;
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setTouched(true);
    if (valid) mutation.mutate();
  };
  return (
    <form id="vat-export-form" className="stack" onSubmit={submit} noValidate>
      <h2 id="vat-export-title">{t('vat.export.title')}</h2>
      <p>{t('vat.export.lead', { which: t(`vat.export.which.${which as 'live' | 'prepared' | 'submitted'}`) })}</p>
      {mutation.error !== null && <ErrorNotice error={mutation.error} />}
      {name !== undefined && <Alert kind="ok">{t('vat.export.done', { name })}</Alert>}
      <TextField
        label={t('vat.export.taxNumber')}
        hint={t('vat.export.taxNumber.hint')}
        value={text}
        onChange={(event) => setText(event.target.value)}
        error={touched && !valid && text !== '' ? t('vat.export.taxNumber.error') : touched && text === '' && name === undefined ? t('form.required') : undefined}
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        name="taxNumber"
      />
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={mutation.isPending}>
          {t('vat.export.submit')}
        </button>
        <button type="button" className="btn" onClick={onDone}>
          {t('common.close')}
        </button>
      </div>
    </form>
  );
}

function SubmitForm({ range, active, onDone }: { range: { from: string; to: string }; active: FilingSummary; onDone: () => void }) {
  const { t, date } = useI18n();
  const client = useQueryClient();
  const [text, setText] = useState(isoToInput(todayIso()));
  const [reference, setReference] = useState('');
  const read = parseDateText(text);
  const mutation = useMutation({
    mutationFn: () => callCommand('vat_return.mark_submitted', { filingId: active.id, submittedOn: read.ok ? read.iso : todayIso(), ...(reference.trim() !== '' && { reference: reference.trim() }) }),
    onSuccess: async () => {
      await client.invalidateQueries({ predicate: (query) => String(query.queryKey[1] ?? '').startsWith('vat_return') });
      onDone();
    },
  });
  return (
    <form
      className="stack"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (read.ok) mutation.mutate();
      }}
    >
      <h2 id="vat-submit-title">{t('vat.submit.title')}</h2>
      <p>{t('vat.submit.lead')}</p>
      <Alert kind="warn" live={false}>
        <span>{t('vat.submit.locks', { from: date(range.from), to: date(range.to) })}</span>
      </Alert>
      {mutation.error !== null && <ErrorNotice error={mutation.error} />}
      <DateField label={t('vat.submit.date')} text={text} onTextChange={setText} hint={t('vat.submit.date.hint')} min={nextDay(range.to)} max={todayIso()} required />
      <TextField label={t('vat.submit.reference')} hint={t('vat.submit.reference.hint')} value={reference} onChange={(event) => setReference(event.target.value)} autoComplete="off" name="reference" />
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={mutation.isPending || !read.ok} data-testid="confirm-submit">
          {t('vat.submit.confirm')}
        </button>
        <button type="button" className="btn" onClick={onDone}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

/** Records a period as filed in another system: the date, an optional reference and note. MARIE then locks the period and computes nothing for it. */
function RecordExternalForm({ period, range, onDone }: { period: PeriodRef; range: { from: string; to: string }; onDone: () => void }) {
  const { t, date } = useI18n();
  const client = useQueryClient();
  const [text, setText] = useState('');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const read = parseDateText(text);
  const valid = read.ok && read.iso >= nextDay(range.to) && read.iso <= todayIso();
  const mutation = useMutation({
    mutationFn: () =>
      callCommand('vat_return.record_external', {
        period: commandPeriod(period),
        submittedOn: read.ok ? read.iso : todayIso(),
        ...(reference.trim() !== '' && { reference: reference.trim() }),
        ...(note.trim() !== '' && { note: note.trim() }),
      }),
    onSuccess: async () => {
      await client.invalidateQueries({ predicate: (query) => String(query.queryKey[1] ?? '').startsWith('vat_return') });
      onDone();
    },
  });
  return (
    <form
      className="stack"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (valid) mutation.mutate();
      }}
    >
      <h2 id="vat-record-title">{t('vat.recordExternal.title')}</h2>
      <p>{t('vat.recordExternal.lead')}</p>
      <Alert kind="warn" live={false}>
        <span>{t('vat.recordExternal.locks', { from: date(range.from), to: date(range.to) })}</span>
      </Alert>
      {mutation.error !== null && <ErrorNotice error={mutation.error} />}
      <DateField
        label={t('vat.recordExternal.date')}
        text={text}
        onTextChange={setText}
        hint={t('vat.recordExternal.date.hint')}
        min={nextDay(range.to)}
        max={todayIso()}
        error={touched && text.trim() === '' ? t('form.required') : undefined}
        required
      />
      <TextField label={t('vat.recordExternal.reference')} hint={t('vat.recordExternal.reference.hint')} value={reference} onChange={(event) => setReference(event.target.value)} autoComplete="off" maxLength={200} name="reference" />
      <TextField label={t('vat.recordExternal.note')} hint={t('vat.recordExternal.note.hint')} value={note} onChange={(event) => setNote(event.target.value)} autoComplete="off" maxLength={2000} name="note" />
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={mutation.isPending} data-testid="confirm-record-external">
          {t('vat.recordExternal.confirm')}
        </button>
        <button type="button" className="btn" onClick={onDone}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

/** Withdraws the record of a period filed in another system, with the reason. The period is an ordinary one again. */
function WithdrawExternalForm({ range, active, onDone }: { range: { from: string; to: string }; active: FilingSummary; onDone: () => void }) {
  const { t, date } = useI18n();
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const mutation = useMutation({
    mutationFn: () => callCommand('vat_return.withdraw_external', { filingId: active.id, reason: reason.trim() }),
    onSuccess: async () => {
      await client.invalidateQueries({ predicate: (query) => String(query.queryKey[1] ?? '').startsWith('vat_return') });
      onDone();
    },
  });
  return (
    <form
      className="stack"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (reason.trim() !== '') mutation.mutate();
      }}
    >
      <h2 id="vat-withdraw-title">{t('vat.withdraw.title')}</h2>
      <p>{t('vat.withdraw.lead')}</p>
      <Alert kind="info" live={false}>
        <span>{t('vat.withdraw.unlocks', { from: date(range.from), to: date(range.to) })}</span>
      </Alert>
      {mutation.error !== null && <ErrorNotice error={mutation.error} />}
      <TextField
        label={t('vat.withdraw.reason')}
        hint={t('vat.withdraw.reason.hint')}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        error={touched && reason.trim() === '' ? t('form.required') : undefined}
        autoComplete="off"
        maxLength={2000}
        required
        name="reason"
      />
      <div className="cluster">
        <button type="submit" className="btn btn-danger" disabled={mutation.isPending} data-testid="confirm-withdraw-external">
          {t('vat.withdraw.confirm')}
        </button>
        <button type="button" className="btn" onClick={onDone}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

function ConfirmForm({ kind, range, active, onDone }: { kind: 'correct' | 'discard'; range: { from: string; to: string }; active: FilingSummary; onDone: () => void }) {
  const { t, date } = useI18n();
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => (kind === 'correct' ? callCommand('vat_return.start_correction', { filingId: active.id }) : callCommand('vat_return.discard', { filingId: active.id })),
    onSuccess: async () => {
      await client.invalidateQueries({ predicate: (query) => String(query.queryKey[1] ?? '').startsWith('vat_return') });
      onDone();
    },
  });
  return (
    <div className="stack">
      <h2 id={`vat-${kind}-title`}>{t(`vat.${kind}.title`)}</h2>
      <p>{t(`vat.${kind}.lead`)}</p>
      {kind === 'correct' && (
        <Alert kind="info" live={false}>
          <span>{t('vat.correct.unlocks', { from: date(range.from), to: date(range.to) })}</span>
        </Alert>
      )}
      {mutation.error !== null && <ErrorNotice error={mutation.error} />}
      <div className="cluster">
        <button type="button" className={`btn ${kind === 'correct' ? 'btn-primary' : 'btn-danger'}`} disabled={mutation.isPending} onClick={() => mutation.mutate()} data-testid={`confirm-${kind}`}>
          {t(`vat.${kind}.confirm`)}
        </button>
        <button type="button" className="btn" onClick={onDone}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}

/**
 * What can be done with a period, by its state, for a person who may file. Prepare stores the figures; export hands out the file
 * (the tax number is asked for in the dialog and kept nowhere); marking as submitted and starting a correction say what they lock and unlock.
 * Every action changes the state shown (the queries of the period are fetched again).
 */
export function VatActions({
  period,
  range,
  state,
  active,
  errorCount,
  parameters = {},
  drift,
  canFile,
  notice,
  onNotice,
}: {
  period: PeriodRef;
  range: { from: string; to: string };
  state: State;
  active: FilingSummary | undefined;
  errorCount: number;
  /** The extra parameters of the form that apply to the figures shown (e.g. the number of the exemption provision); kept in the prepared filing. */
  parameters?: Readonly<Record<string, string>>;
  drift: boolean;
  canFile: boolean;
  /** The sentence about what was just done, kept by the page: recording or withdrawing swaps the whole view, which would lose it. */
  notice?: string | undefined;
  onNotice?: ((message: string | undefined) => void) | undefined;
}) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [dialog, setDialog] = useState<Dialogs>(undefined);
  const [localMessage, setLocalMessage] = useState<string | undefined>(undefined);
  const message = onNotice === undefined ? localMessage : notice;
  const setMessage = onNotice ?? setLocalMessage;
  const headingId = useId();
  const refresh = (): Promise<void> => client.invalidateQueries({ predicate: (query) => String(query.queryKey[1] ?? '').startsWith('vat_return') });
  const prepare = useMutation({
    mutationFn: () => callCommand('vat_return.prepare', { period: commandPeriod(period), ...(Object.keys(parameters).length > 0 && { parameters: { ...parameters } }) }),
    onSuccess: async () => {
      setMessage(t('vat.done.prepared'));
      await refresh();
    },
  });
  const close = (done?: string): void => {
    setDialog(undefined);
    if (done !== undefined) setMessage(done);
  };

  if (!canFile) {
    return (
      <Alert kind="info" live={false}>
        <span>{t('vat.readonly')}</span>
      </Alert>
    );
  }
  const exportable = state === 'prepared' || state === 'submitted' || state === 'figures' || state === 'correction';
  const canPrepare = state === 'figures' || state === 'prepared' || state === 'correction' || state === 'empty';
  const titles: Record<Exclude<Dialogs, undefined>, string> = { export: 'vat-export-title', submit: 'vat-submit-title', correct: 'vat-correct-title', discard: 'vat-discard-title', record: 'vat-record-title', withdraw: 'vat-withdraw-title' };
  const external = state === 'external';
  return (
    <section className="stack-sm" aria-labelledby={headingId}>
      <h2 id={headingId} className="visually-hidden">
        {t('vat.actions')}
      </h2>
      {message !== undefined && <Alert kind="ok">{message}</Alert>}
      {prepare.error !== null && <ErrorNotice error={prepare.error} />}
      {state === 'correction' && (
        <Alert kind="info" live={false}>
          <span>{t('vat.correction.hint')}</span>
        </Alert>
      )}
      {canPrepare && <OpenInPeriodHint from={range.from} to={range.to} />}
      <div className="cluster" role="group" aria-label={t('vat.actions')}>
        {canPrepare && (
          <button type="button" className="btn btn-primary" disabled={prepare.isPending || errorCount > 0} onClick={() => prepare.mutate()} data-testid="prepare">
            {state === 'prepared' ? t('vat.action.prepareAgain') : t('vat.action.prepare')}
          </button>
        )}
        {state === 'prepared' && active !== undefined && (
          <button type="button" className="btn btn-primary" onClick={() => setDialog('submit')} disabled={drift} data-testid="submit">
            {t('vat.action.submit')}
          </button>
        )}
        {exportable && (
          <button type="button" className="btn" onClick={() => setDialog('export')} disabled={errorCount > 0 && active === undefined} data-testid="export">
            {t('vat.action.export')}
          </button>
        )}
        {state === 'prepared' && active !== undefined && (
          <button type="button" className="btn btn-quiet" onClick={() => setDialog('discard')} data-testid="discard">
            {t('vat.action.discard')}
          </button>
        )}
        {state === 'submitted' && active !== undefined && (
          <button type="button" className="btn btn-danger" onClick={() => setDialog('correct')} data-testid="correct">
            {t('vat.action.correct')}
          </button>
        )}
        {(state === 'figures' || state === 'empty') && (
          <button type="button" className="btn" onClick={() => setDialog('record')} data-testid="record-external">
            {t('vat.action.recordExternal')}
          </button>
        )}
        {external && active !== undefined && (
          <button type="button" className="btn btn-danger" onClick={() => setDialog('withdraw')} data-testid="withdraw-external">
            {t('vat.action.withdrawExternal')}
          </button>
        )}
      </div>
      {errorCount > 0 && canPrepare && <p className="hint">{t('vat.prepare.blocked')}</p>}
      {(state === 'figures' || state === 'empty') && <p className="hint">{t('vat.prepare.hint')}</p>}
      {(state === 'figures' || state === 'empty') && <p className="hint">{t('vat.hint.recordExternal')}</p>}
      <Dialog open={dialog !== undefined} onClose={() => setDialog(undefined)} labelledBy={dialog === undefined ? titles.export : titles[dialog]}>
        {dialog === 'export' && <ExportForm period={period} active={active} parameters={parameters} onDone={() => close()} />}
        {dialog === 'submit' && active !== undefined && <SubmitForm range={range} active={active} onDone={() => close(t('vat.done.submitted'))} />}
        {dialog === 'correct' && active !== undefined && <ConfirmForm kind="correct" range={range} active={active} onDone={() => close(t('vat.done.corrected'))} />}
        {dialog === 'discard' && active !== undefined && <ConfirmForm kind="discard" range={range} active={active} onDone={() => close(t('vat.done.discarded'))} />}
        {dialog === 'record' && <RecordExternalForm period={period} range={range} onDone={() => close(t('vat.done.recordedExternal'))} />}
        {dialog === 'withdraw' && active !== undefined && <WithdrawExternalForm range={range} active={active} onDone={() => close(t('vat.done.withdrawnExternal'))} />}
      </Dialog>
    </section>
  );
}
