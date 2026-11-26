import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { callCommand } from '../../api/client';
import { useI18n } from '../../i18n';
import { todayIso } from '../../i18n/format';
import { downloadBlob } from '../../lib/hooks';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Dialog } from '../../ui/Dialog';
import { TextField } from '../../ui/Field';
import { commandPeriod, type FilingSummary, type PeriodRef, type State } from './vatModel';

type Dialogs = 'export' | 'submit' | 'correct' | 'discard' | undefined;

/** Strips the separators of a tax number (`12-345/6789`); the server wants nine digits. */
export function cleanTaxNumber(text: string): string {
  return text.replace(/[\s/-]/gu, '');
}

function ExportForm({ period, active, onDone }: { period: PeriodRef; active: FilingSummary | undefined; onDone: () => void }) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [touched, setTouched] = useState(false);
  const [name, setName] = useState<string | undefined>(undefined);
  const valid = /^\d{9}$/u.test(cleanTaxNumber(text));
  const mutation = useMutation({
    mutationFn: () =>
      callCommand('vat_return.export', { ...(active === undefined ? { period: commandPeriod(period) } : { filingId: active.id }), taxNumber: cleanTaxNumber(text) }),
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
      <DateField label={t('vat.submit.date')} text={text} onTextChange={setText} hint={t('vat.submit.date.hint')} required />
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
  drift,
  canFile,
}: {
  period: PeriodRef;
  range: { from: string; to: string };
  state: State;
  active: FilingSummary | undefined;
  errorCount: number;
  drift: boolean;
  canFile: boolean;
}) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [dialog, setDialog] = useState<Dialogs>(undefined);
  const [message, setMessage] = useState<string | undefined>(undefined);
  const headingId = useId();
  const refresh = (): Promise<void> => client.invalidateQueries({ predicate: (query) => String(query.queryKey[1] ?? '').startsWith('vat_return') });
  const prepare = useMutation({
    mutationFn: () => callCommand('vat_return.prepare', { period: commandPeriod(period) }),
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
  const titles: Record<Exclude<Dialogs, undefined>, string> = { export: 'vat-export-title', submit: 'vat-submit-title', correct: 'vat-correct-title', discard: 'vat-discard-title' };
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
      </div>
      {errorCount > 0 && canPrepare && <p className="hint">{t('vat.prepare.blocked')}</p>}
      {(state === 'figures' || state === 'empty') && <p className="hint">{t('vat.prepare.hint')}</p>}
      <Dialog open={dialog !== undefined} onClose={() => setDialog(undefined)} labelledBy={dialog === undefined ? titles.export : titles[dialog]}>
        {dialog === 'export' && <ExportForm period={period} active={active} onDone={() => close()} />}
        {dialog === 'submit' && active !== undefined && <SubmitForm range={range} active={active} onDone={() => close(t('vat.done.submitted'))} />}
        {dialog === 'correct' && active !== undefined && <ConfirmForm kind="correct" range={range} active={active} onDone={() => close(t('vat.done.corrected'))} />}
        {dialog === 'discard' && active !== undefined && <ConfirmForm kind="discard" range={range} active={active} onDone={() => close(t('vat.done.discarded'))} />}
      </Dialog>
    </section>
  );
}
