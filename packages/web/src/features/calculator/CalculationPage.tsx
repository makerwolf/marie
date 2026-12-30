import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { callCommand } from '../../api/client';
import { useCan, useCommandMutation, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { basisPointsToInput } from '../../lib/moneyInput';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { Field, TextField } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { ContactPicker } from '../contacts/ContactPicker';
import { ItemNameField } from '../items/ItemNameField';
import { useItemChoices } from '../items/model';
import styles from './Calculator.module.css';
import { CommitInput, type Parsed } from './CommitInput';
import { LineRow } from './LineRow';
import { LineGoneError, UnsavedContext, asNewLine, calculatorSettingQuery, isAsking, parseRate, segmentsOf, useCalculation, useCalculationSaver, wordsOf, type Calculation, type LineChange, type Saver, type Setting } from './model';
import { NotAskedNotice, useKindsText } from './notices';

/** One calculation (ADR-0079): the told text beside the lines, the questions, the sum, and the draft made from it. */
export function CalculationPage({ calculationId }: { calculationId: string }) {
  const { t } = useI18n();
  const query = useCalculation(calculationId);
  if (query.isError && query.data === undefined) {
    return (
      <>
        <PageHeader title={t('calc.view.untitled')} />
        <ErrorNotice error={query.error} />
      </>
    );
  }
  if (query.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  return <View calculation={query.data.calculation} />;
}

function View({ calculation }: { calculation: Calculation }) {
  const { t } = useI18n();
  const canWrite = useCan('estimates:write');
  const setting = useQuery(calculatorSettingQuery());
  const saver = useCalculationSaver(calculation.id);
  const unsaved = useRef(new Set<string>());
  const canAsk = setting.data !== undefined && setting.data.notAsked === null;
  const asking = isAsking(calculation.run);
  const run = (): void =>
    void saver.exclusive(async () => {
      await saver.store((await callCommand('calculation.run', { id: calculation.id })).calculation);
    });
  return (
    <UnsavedContext value={unsaved.current}>
      <PageHeader
        title={calculation.title ?? t('calc.view.untitled')}
        lead={<Link to="/calculator">{t('calc.view.back')}</Link>}
        actions={canWrite ? <DeleteButton id={calculation.id} /> : undefined}
      />
      <div className={styles['page']}>
        <TextCard calculation={calculation} saver={saver} canAsk={canAsk} canWrite={canWrite} />
        <div className={`stack ${styles['main']}`}>
          <RunNotice calculation={calculation} setting={setting.data} canAsk={canAsk && canWrite} onRun={run} />
          {calculation.questions.length > 0 && <Questions calculation={calculation} saver={saver} canAsk={canAsk} disabled={!canWrite || asking} />}
          <Lines calculation={calculation} saver={saver} disabled={!canWrite} />
          <Sum calculation={calculation} saver={saver} disabled={!canWrite} />
          {canWrite && <ToEstimate calculation={calculation} saver={saver} unsaved={unsaved.current} />}
          <Sent calculation={calculation} />
        </div>
      </div>
    </UnsavedContext>
  );
}

function DeleteButton({ id }: { id: string }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const client = useQueryClient();
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const remove = useCommandMutation('calculation.delete', {
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['command', 'calculation.list'] });
      await navigate({ to: '/calculator' });
    },
  });
  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)} data-testid="calc-delete">
        {t('calc.view.delete')}
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        labelledBy={titleId}
        footer={
          <div className="cluster">
            <button type="button" className="btn btn-danger" disabled={remove.isPending} onClick={() => remove.mutate({ id })} data-testid="calc-delete-confirm">
              {t('calc.delete.confirm')}
            </button>
            <button type="button" className="btn" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </button>
          </div>
        }
      >
        <div className="stack">
          <h2 id={titleId}>{t('calc.delete.title')}</h2>
          <p>{t('calc.delete.body')}</p>
          {remove.isError && <ErrorNotice error={remove.error} />}
        </div>
      </Dialog>
    </>
  );
}

/** What was told, with the words the quantities came from. A number that was forgotten or corrected shows here and nowhere else. */
function TextCard({ calculation, saver, canAsk, canWrite }: { calculation: Calculation; saver: Saver; canAsk: boolean; canWrite: boolean }) {
  const { t } = useI18n();
  const id = useId();
  const [draft, setDraft] = useState<{ title: string; text: string } | undefined>(undefined);
  const segments = useMemo(() => segmentsOf(calculation.text, wordsOf(calculation.lines)), [calculation.text, calculation.lines]);
  const asking = isAsking(calculation.run);
  const store = async (again: boolean): Promise<void> => {
    if (draft === undefined || draft.text.trim() === '') return;
    const saved = await saver.save(() => ({ title: draft.title.trim() === '' ? null : draft.title.trim(), text: draft.text }));
    if (!saved) return;
    setDraft(undefined);
    if (again) await saver.exclusive(async () => saver.store((await callCommand('calculation.run', { id: calculation.id })).calculation));
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    void store(canAsk);
  };
  return (
    <section className={`card stack ${styles['text']}`} aria-labelledby={id}>
      <h2 id={id} className="h3">
        {t('calc.text.title')}
      </h2>
      {draft === undefined ? (
        <>
          <div className={styles['words']} role="region" aria-labelledby={id} tabIndex={0} data-testid="calc-told">
            {segments.map((segment, at) => (segment.marked ? <mark key={at}>{segment.text}</mark> : <span key={at}>{segment.text}</span>))}
          </div>
          {segments.some((segment) => segment.marked) && <p className="hint">{t('calc.text.marked')}</p>}
          {canWrite && (
            <div className="cluster">
              <button type="button" className="btn btn-sm" disabled={asking} onClick={() => setDraft({ title: calculation.title ?? '', text: calculation.text })} data-testid="calc-edit-text">
                {t('calc.text.edit')}
              </button>
            </div>
          )}
        </>
      ) : (
        <form className="stack" onSubmit={submit}>
          <TextField label={t('calc.new.title.label')} hint={t('calc.new.title.hint')} maxLength={200} autoComplete="off" value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
          <Field label={t('calc.text.label')}>
            {(aria) => <textarea className={`input ${styles['told']}`} {...aria} rows={12} maxLength={8000} required value={draft.text} onChange={(event) => setDraft({ ...draft, text: event.target.value })} />}
          </Field>
          {canAsk && calculation.lines.length > 0 && <p className="hint">{t('calc.text.rerun.hint')}</p>}
          <div className="cluster">
            {canAsk && (
              <button type="submit" className="btn btn-primary" disabled={saver.pending}>
                {t('calc.text.saveRun')}
              </button>
            )}
            <button type={canAsk ? 'button' : 'submit'} className={canAsk ? 'btn' : 'btn btn-primary'} disabled={saver.pending} {...(canAsk && { onClick: () => void store(false) })}>
              {t('calc.text.save')}
            </button>
            <button type="button" className="btn" onClick={() => setDraft(undefined)}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

function RunNotice({ calculation, setting, canAsk, onRun }: { calculation: Calculation; setting: Setting | undefined; canAsk: boolean; onRun: () => void }) {
  const { t, has } = useI18n();
  const { run } = calculation;
  if (run !== null && isAsking(run)) {
    return (
      <div className="alert alert-info" role="status" data-testid="calc-asking">
        <span className="spinner" aria-hidden="true" />
        <div className="alert-body">
          <strong>{t(run.state === 'waiting' ? 'calc.run.waiting' : 'calc.run.working')}</strong>
          <span>{t('calc.run.leave')}</span>
        </div>
      </div>
    );
  }
  const again = canAsk && (
    <button type="button" className="btn btn-sm" onClick={onRun} data-testid="calc-run">
      {t(run?.state === 'failed' ? 'calc.run.again' : 'calc.text.rerun')}
    </button>
  );
  if (run?.state === 'failed') {
    const key = `calc.failure.${run.failure ?? 'other'}`;
    const settled = `calc.notAsked.${run.failure ?? ''}`;
    return (
      <Alert kind="warn" title={t('calc.run.failed')}>
        <span data-testid="calc-run-failed" data-code={run.failure ?? ''}>
          {has(key) ? t(key) : has(settled) ? t(settled) : t('calc.failure.other')} {t('calc.run.failed.text')}
        </span>
        {again !== false && <div>{again}</div>}
      </Alert>
    );
  }
  if (setting !== undefined && setting.notAsked !== null && run === null) return <NotAskedNotice reason={setting.notAsked} />;
  if (again === false) return null;
  return (
    <div className="cluster">
      {again}
      {calculation.lines.length > 0 && <span className="hint">{t('calc.text.rerun.hint')}</span>}
    </div>
  );
}

function Questions({ calculation, saver, canAsk, disabled }: { calculation: Calculation; saver: Saver; canAsk: boolean; disabled: boolean }) {
  const { t } = useI18n();
  const id = useId();
  const [answers, setAnswers] = useState<Readonly<Record<string, string>>>({});
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const given = calculation.questions.map((question) => ({ questionId: question.id, answer: (answers[question.id] ?? question.answer ?? '').trim() || null }));
    void saver
      .exclusive(async () => saver.store((await callCommand('calculation.answer', { id: calculation.id, answers: given, ask: canAsk })).calculation))
      .then((done) => done && setAnswers({}));
  };
  return (
    <section className="card" aria-labelledby={id} data-testid="calc-questions">
      <form className="stack" onSubmit={submit}>
        <h2 id={id} className="h3">
          {t('calc.questions.title')}
        </h2>
        <p className="muted">{t('calc.questions.lead')}</p>
        {calculation.questions.map((question) => (
          <TextField
            key={question.id}
            label={question.question}
            hint={question.assumed === null ? undefined : t('calc.questions.assumed', { assumed: question.assumed })}
            value={answers[question.id] ?? question.answer ?? ''}
            maxLength={1000}
            autoComplete="off"
            disabled={disabled}
            onChange={(event) => setAnswers({ ...answers, [question.id]: event.target.value })}
          />
        ))}
        {!disabled && (
          <div>
            <button type="submit" className="btn" disabled={saver.pending} data-testid="calc-answer">
              {t(canAsk ? 'calc.questions.run' : 'calc.questions.save')}
            </button>
          </div>
        )}
      </form>
    </section>
  );
}

function SaveState({ saver }: { saver: Saver }) {
  const { t } = useI18n();
  const state = saver.pending ? 'saving' : saver.error !== undefined ? 'failed' : 'saved';
  return (
    <span role="status" className="muted" data-testid="calc-save-state" data-state={state}>
      {t(`calc.view.${state}`)}
    </span>
  );
}

function Lines({ calculation, saver, disabled }: { calculation: Calculation; saver: Saver; disabled: boolean }) {
  const { t } = useI18n();
  const id = useId();
  const newId = useId();
  const choices = useItemChoices();
  const [name, setName] = useState('');
  const [removed, setRemoved] = useState<{ readonly line: LineChange; readonly at: number; readonly name: string } | undefined>(undefined);
  const add = async (line: LineChange): Promise<void> => {
    if (await saver.save((current) => ({ lines: [...current.lines.map(({ id: lineId }) => ({ id: lineId })), line] }))) setName('');
  };
  const remove = (lineId: string): void => {
    const at = calculation.lines.findIndex((line) => line.id === lineId);
    const line = calculation.lines[at];
    if (line === undefined) return;
    void saver
      .save((current) => (current.lines.some((one) => one.id === lineId) ? { lines: current.lines.filter((one) => one.id !== lineId).map((one) => ({ id: one.id })) } : undefined))
      .then((done) => done && setRemoved({ line: asNewLine(line), at, name: line.name }));
  };
  const undo = (): void => {
    if (removed === undefined) return;
    void saver
      .save((current) => {
        const lines: LineChange[] = current.lines.map((line) => ({ id: line.id }));
        lines.splice(removed.at, 0, removed.line);
        return { lines };
      })
      .then((done) => done && setRemoved(undefined));
  };
  return (
    <section className="stack" aria-labelledby={id}>
      <div className="cluster-between">
        <h2 id={id} className="h3">
          {t('calc.lines.title')}
        </h2>
        {!disabled && <SaveState saver={saver} />}
      </div>
      {saver.error !== undefined && (saver.error instanceof LineGoneError ? <Alert kind="warn">{t('calc.view.replaced')}</Alert> : <ErrorNotice error={saver.error} />)}
      {calculation.leftOut.length > 0 && (
        <p className="hint" data-testid="calc-left-out">
          {t('calc.lines.leftOut', { names: calculation.leftOut.join(', ') })}
        </p>
      )}
      {calculation.lines.length === 0 ? (
        <p className="muted">{t('calc.lines.empty')}</p>
      ) : (
        <ol className={styles['lines']}>
          {calculation.lines.map((line, at) => (
            <LineRow key={line.id} line={line} number={at + 1} calculation={calculation} saver={saver} disabled={disabled} items={choices.items} itemsLoading={choices.loading} onRemove={() => remove(line.id)} />
          ))}
        </ol>
      )}
      <div role="status">
        {removed !== undefined && (
          <p className={styles['proposal']} data-testid="calc-removed">
            <span>{t('calc.lines.removed', { name: removed.name })}</span>
            <button type="button" className="btn btn-sm" onClick={undo}>
              {t('calc.lines.undo')}
            </button>
          </p>
        )}
      </div>
      {!disabled && calculation.lines.length < 100 && (
        <form
          className={styles['add']}
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim() !== '') void add({ name: name.trim() });
          }}
        >
          <div className="field">
            <label htmlFor={newId}>{t('calc.lines.add')}</label>
            <ItemNameField id={newId} value={name} onChange={setName} onChoose={(item) => void add({ name: item.name, itemId: item.id })} disabled={false} invalid={false} describedBy={`${newId}-hint`} items={choices.items} loading={choices.loading} />
            <div className="hint" id={`${newId}-hint`}>
              {t('calc.lines.add.hint')}
            </div>
          </div>
          <button type="submit" className="btn" disabled={name.trim() === '' || saver.pending} data-testid="calc-add-line">
            {t('calc.lines.add.button')}
          </button>
        </form>
      )}
    </section>
  );
}

function Sum({ calculation, saver, disabled }: { calculation: Calculation; saver: Saver; disabled: boolean }) {
  const currency = useSession().organization.baseCurrency;
  const { t, money, locale } = useI18n();
  const id = useId();
  const parse = (text: string): Parsed<number> => {
    const rate = parseRate(text);
    return rate === undefined ? { ok: false, error: t('calc.input.percent') } : { ok: true, value: rate };
  };
  const difference = calculation.toldTotal === null ? 0 : calculation.sum - calculation.toldTotal;
  return (
    <section className="card stack" aria-labelledby={id}>
      <h2 id={id} className="h3">
        {t('calc.sum.title')}
      </h2>
      <div className={styles['total']}>
        <span>{t('calc.sum.net')}</span>
        <strong className="num" data-testid="calc-sum">
          {money(calculation.sum, currency)}
        </strong>
      </div>
      {calculation.open > 0 && (
        <p className={styles['doubt']} data-testid="calc-open">
          {t('calc.sum.open', { count: calculation.open })}
        </p>
      )}
      {calculation.toldTotal !== null && (
        <Alert kind="info" live={false}>
          <span data-testid="calc-told-total">
            {difference === 0 ? t('calc.sum.toldSame') : t('calc.sum.told', { amount: money(calculation.toldTotal, currency), difference: money(Math.abs(difference), currency), direction: difference > 0 ? 'above' : 'below' })}
          </span>
        </Alert>
      )}
      <div className={styles['rates']}>
        <CommitInput numeric label={t('calc.sum.surcharge')} value={basisPointsToInput(calculation.surchargeBp, locale)} parse={parse} onCommit={(surchargeBp) => saver.save(() => ({ surchargeBp }))} disabled={disabled} />
        <CommitInput numeric label={t('calc.sum.reserve')} value={basisPointsToInput(calculation.reserveBp, locale)} parse={parse} onCommit={(reserveBp) => saver.save(() => ({ reserveBp }))} disabled={disabled} />
      </div>
      <p className="hint">{t('calc.sum.inside')}</p>
    </section>
  );
}

type Obstacle = 'needsContact' | 'needsLines' | 'needsComplete' | 'needsValid' | 'busy';

function ToEstimate({ calculation, saver, unsaved }: { calculation: Calculation; saver: Saver; unsaved: ReadonlySet<string> }) {
  const { t } = useI18n();
  const id = useId();
  const navigate = useNavigate();
  const client = useQueryClient();
  const canCreateContact = useCan('contacts:write');
  const [contactId, setContactId] = useState<string | null>(null);
  const [form, setForm] = useState<'lines' | 'fixed'>('lines');
  const [flatName, setFlatName] = useState('');
  const [obstacle, setObstacle] = useState<{ readonly kind: Obstacle; readonly open: number } | undefined>(undefined);
  const make = useCommandMutation('calculation.to_estimate', {
    onSuccess: async ({ estimateId }) => {
      void client.invalidateQueries({ queryKey: ['command', 'estimate.list'] });
      void client.invalidateQueries({ queryKey: ['command', 'calculation.get', { id: calculation.id }] });
      await navigate({ to: '/estimates/$estimateId', params: { estimateId } });
    },
  });
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    // The field the person comes from may still be saving: its value belongs to the draft.
    const current = await saver.settled();
    if (current === undefined) return;
    const kind: Obstacle | undefined = isAsking(current.run) ? 'busy' : unsaved.size > 0 ? 'needsValid' : current.lines.length === 0 ? 'needsLines' : current.open > 0 ? 'needsComplete' : contactId === null ? 'needsContact' : undefined;
    setObstacle(kind === undefined ? undefined : { kind, open: current.open });
    if (kind !== undefined || contactId === null) return;
    make.mutate({ id: current.id, expectedVersion: current.version, contactId, form, ...(form === 'fixed' && flatName.trim() !== '' && { flatName: flatName.trim() }), another: current.estimate !== null });
  };
  const { estimate } = calculation;
  return (
    <section className="card" aria-labelledby={id} data-testid="calc-to-estimate">
      <form className="stack" onSubmit={(event) => void submit(event)}>
        <h2 id={id} className="h3">
          {t('calc.estimate.title')}
        </h2>
        {estimate !== null && (
          <Alert kind="ok" live={false}>
            <span data-testid="calc-estimate-link">
              {t('calc.estimate.exists')}{' '}
              <Link to="/estimates/$estimateId" params={{ estimateId: estimate.id }}>
                {estimate.number === null ? t('calc.estimate.exists.draft') : t('calc.estimate.exists.number', { number: estimate.number })}
              </Link>
              . {t('calc.estimate.exists.note')}
            </span>
          </Alert>
        )}
        <ContactPicker value={contactId} onChange={setContactId} canCreate={canCreateContact} />
        <fieldset className="stack-sm">
          <legend>{t('calc.estimate.form')}</legend>
          {(['lines', 'fixed'] as const).map((value) => (
            <label key={value} className="choice">
              <input type="radio" name={`${id}-form`} checked={form === value} onChange={() => setForm(value)} />
              <span className="stack-sm">
                <strong>{t(`calc.estimate.form.${value}`)}</strong>
                <span className="hint">{t(`calc.estimate.form.${value}.hint`)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {form === 'fixed' && <TextField label={t('calc.estimate.flatName')} value={flatName} maxLength={300} autoComplete="off" placeholder={calculation.title ?? ''} onChange={(event) => setFlatName(event.target.value)} />}
        <div role="status">
          {obstacle !== undefined && (
            <p className="field-error" data-testid="calc-obstacle" data-kind={obstacle.kind}>
              {obstacle.kind === 'busy' ? t('calc.estimate.busy') : t(`calc.estimate.${obstacle.kind}`, { count: obstacle.open })}
            </p>
          )}
        </div>
        {make.isError && <ErrorNotice error={make.error} />}
        <div>
          <button type="submit" className="btn btn-primary" disabled={make.isPending} data-testid="calc-make-estimate">
            {make.isPending ? t('calc.estimate.working') : t(estimate === null ? 'calc.estimate.button' : 'calc.estimate.another')}
          </button>
        </div>
      </form>
    </section>
  );
}

/** What the last question took along, in the words of the setting. */
function Sent({ calculation }: { calculation: Calculation }) {
  const { t, number } = useI18n();
  const kindsText = useKindsText();
  const { run } = calculation;
  if (run === null || run.host === null || run.state === 'waiting') return null;
  return (
    <details className={styles['more']} data-testid="calc-sent">
      <summary>{t('calc.run.sent.title')}</summary>
      <div className="stack-sm">
        <p>{t('calc.run.sent.body', { model: run.model ?? '–', host: run.host, kinds: run.sent.length === 0 ? t('calc.run.sent.nothing') : kindsText(run.sent) })}</p>
        {run.itemsSent > 0 && run.itemsSent < run.itemsTotal && <p>{t('calc.run.sent.items', { sent: run.itemsSent, total: run.itemsTotal })}</p>}
        <p className="muted">{t('calc.run.sent.tokens', { tokensIn: number(run.tokensIn), tokensOut: number(run.tokensOut) })}</p>
      </div>
    </details>
  );
}
