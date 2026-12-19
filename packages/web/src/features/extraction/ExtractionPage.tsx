import { useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { useCan, useCommandMutation, useCommandQuery } from '../../api/hooks';
import type { CommandOutput } from '../../api/client';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { TextField } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { SettingsBreadcrumb } from '../../ui/SettingsBreadcrumb';
import { ExternalSetup, ExternalState } from './ExternalProvider';
import { DEFAULT_OLLAMA_URL, failureKey, type CheckAnswer } from './extractionSetupModel';
import { useRefreshAfterChange } from './refresh';

type Setting = CommandOutput<'extraction_settings.get'>;

function stateKey(setting: Setting) {
  if (setting.state === 'ollama') return 'extractionSetup.state.ollama' as const;
  if (setting.state === 'openai_compatible') return 'extractionSetup.state.external' as const;
  if (setting.state === 'off') return setting.textRecognition ? ('extractionSetup.state.offOcr' as const) : ('extractionSetup.state.off' as const);
  return setting.textRecognition ? ('extractionSetup.state.undecidedOcr' as const) : ('extractionSetup.state.undecided' as const);
}

function StateCard({ setting, canCheck }: { setting: Setting; canCheck: boolean }) {
  const { t } = useI18n();
  // Opening the page checks the stored address and shows the result; it changes nothing.
  const stored = useCommandQuery('extraction_settings.check', {}, { enabled: canCheck && setting.state === 'ollama', staleTime: 0 });
  return (
    <section className="card stack-sm" aria-labelledby="extraction-state" data-testid="extraction-state">
      <h2 id="extraction-state" className="h3">
        {t('extractionSetup.state.title')}
      </h2>
      <p data-testid="extraction-state-text">{t(stateKey(setting))}</p>
      {setting.state === 'ollama' && (
        <dl className="facts">
          <dt>{t('extractionSetup.state.address')}</dt>
          <dd data-testid="extraction-state-url">{setting.url}</dd>
          <dt>{t('extractionSetup.state.model')}</dt>
          <dd data-testid="extraction-state-model">{setting.model}</dd>
        </dl>
      )}
      {setting.state === 'ollama' && <p className="muted">{setting.onThisMachine ? t('extractionSetup.state.here') : t('extractionSetup.state.network')}</p>}
      {setting.state === 'ollama' && (
        <p className="muted" data-testid="extraction-ocr-state">
          {setting.textRecognition ? t('extractionSetup.state.ocrOn') : t('extractionSetup.state.ocrOff')}
        </p>
      )}
      {setting.state === 'openai_compatible' && <ExternalState setting={setting} />}
      {canCheck && setting.state === 'ollama' && <StoredCheck stored={stored} model={setting.model ?? ''} />}
    </section>
  );
}

function StoredCheck({ stored, model }: { stored: ReturnType<typeof useCommandQuery<'extraction_settings.check'>>; model: string }) {
  const { t } = useI18n();
  if (stored.isPending) {
    return (
      <p role="status" className="muted">
        {t('extractionSetup.stored.checking')}
      </p>
    );
  }
  if (stored.isError) return <ErrorNotice error={stored.error} />;
  const answer = stored.data;
  if (answer.status === 'failed') {
    return (
      <Alert kind="warn" title={t('extractionSetup.stored.failed')}>
        <span data-testid="extraction-stored-failed">{t(failureKey(answer.reason, answer.onThisMachine))}</span>
      </Alert>
    );
  }
  if (answer.storedModelUsable === false) {
    return (
      <Alert kind="warn">
        <span data-testid="extraction-stored-missing">{t('extractionSetup.stored.modelMissing', { model })}</span>
      </Alert>
    );
  }
  return (
    <Alert kind="ok">
      <span data-testid="extraction-stored-ok">{t('extractionSetup.stored.ok', { model })}</span>
    </Alert>
  );
}

/** What one check of an address found: kept with the address it was asked for, so that another address drops it. */
interface Checked {
  readonly url: string;
  readonly answer: CheckAnswer;
}

function SetupForm({ setting, canProvider }: { setting: Setting; canProvider: boolean }) {
  const { t } = useI18n();
  const id = useId();
  const refresh = useRefreshAfterChange();
  const [choice, setChoice] = useState<'ollama' | 'external' | 'off'>(setting.state === 'off' ? 'off' : setting.state === 'openai_compatible' ? 'external' : 'ollama');
  const [url, setUrl] = useState(setting.state === 'ollama' && setting.url !== null ? setting.url : DEFAULT_OLLAMA_URL);
  const [checked, setChecked] = useState<Checked | undefined>();
  const [model, setModel] = useState('');
  const [trusted, setTrusted] = useState(false);
  const [problem, setProblem] = useState<{ field: 'model' | 'trust'; text: string } | undefined>();
  const [saved, setSaved] = useState<'ollama' | 'off' | undefined>();
  const check = useCommandMutation('extraction_settings.check');
  const save = useCommandMutation('extraction_settings.set', {
    onSuccess: async (_, variables) => {
      setSaved(variables.state === 'off' ? 'off' : 'ollama');
      await refresh();
    },
  });

  // A check belongs to the address it was asked for: after any change of the address its models are gone.
  const current = checked !== undefined && checked.url === url.trim() ? checked.answer : undefined;
  const okAnswer = current?.status === 'ok' ? current : undefined;
  const remote = okAnswer !== undefined && !okAnswer.onThisMachine;

  const onUrl = (value: string): void => {
    setUrl(value);
    setModel('');
    setTrusted(false);
    setProblem(undefined);
    setSaved(undefined);
    check.reset();
  };
  const runCheck = (): void => {
    const asked = url.trim();
    setSaved(undefined);
    setProblem(undefined);
    save.reset();
    check.mutate(
      { url: asked },
      {
        onSuccess: (answer) => {
          setChecked({ url: asked, answer });
          if (answer.status === 'ok') {
            const stored = setting.state === 'ollama' && setting.url === asked ? setting.model : null;
            const keep = answer.models.find((item) => item.name === stored) ?? answer.models[0];
            setModel(keep?.name ?? '');
          } else setModel('');
        },
      },
    );
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setSaved(undefined);
    if (choice === 'external') return;
    if (choice === 'off') {
      setProblem(undefined);
      save.mutate({ state: 'off' });
      return;
    }
    if (okAnswer === undefined || model === '') {
      setProblem({ field: 'model', text: t('extractionSetup.model.needed') });
      return;
    }
    if (remote && !trusted) {
      setProblem({ field: 'trust', text: t('extractionSetup.trust.needed') });
      return;
    }
    setProblem(undefined);
    save.mutate({ state: 'ollama', url: url.trim(), model, ...(remote && { trustedNetwork: true }) });
  };

  const choices = ['ollama', 'external', 'off'] as const;
  return (
    <>
    <form className="card stack" onSubmit={submit} noValidate aria-labelledby={`${id}-title`} data-testid="extraction-form">
      <h2 id={`${id}-title`} className="h3">
        {t('extractionSetup.form.title')}
      </h2>
      <fieldset className="stack-sm">
        <legend className="h4">{t('extractionSetup.choice.legend')}</legend>
        {choices.map((value) => (
          <label key={value} className="choice">
            <input type="radio" name={`${id}-choice`} value={value} checked={choice === value} disabled={value === 'external' && !canProvider} onChange={() => setChoice(value)} data-testid={`extraction-choice-${value}`} />
            <span className="stack-sm">
              <strong>{t(`extractionSetup.choice.${value}`)}</strong>
              <span className="hint">{value === 'external' && !canProvider ? t('extractionSetup.choice.external.noScope') : t(`extractionSetup.choice.${value}.hint`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {choice === 'ollama' && (
        <div className="stack" data-testid="extraction-ollama">
          <TextField label={t('extractionSetup.url.label')} name="url" value={url} onChange={(event) => onUrl(event.target.value)} hint={t('extractionSetup.url.hint')} autoComplete="off" spellCheck={false} inputMode="url" />
          <div>
            <button type="button" className="btn" onClick={runCheck} disabled={check.isPending || url.trim() === ''} data-testid="extraction-check">
              {check.isPending ? t('extractionSetup.check.busy') : t('extractionSetup.check.button')}
            </button>
          </div>
          {check.error !== null && <ErrorNotice error={check.error} />}
          {current?.status === 'failed' && (
            <Alert kind="error">
              <span data-testid="extraction-check-failed" data-reason={current.reason}>
                {t(failureKey(current.reason, current.onThisMachine))}
              </span>
            </Alert>
          )}
          {okAnswer !== undefined && (
            <>
              <Alert kind="ok">
                <span data-testid="extraction-check-ok">{t('extractionSetup.check.ok', { count: okAnswer.models.length })}</span>
              </Alert>
              <div className="field">
                <label htmlFor={`${id}-model`}>{t('extractionSetup.model.label')}</label>
                <select
                  id={`${id}-model`}
                  className="select"
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                  aria-describedby={`${id}-model-hint`}
                  {...(problem?.field === 'model' && { 'aria-invalid': true })}
                  data-testid="extraction-model"
                >
                  {model === '' && <option value="">{t('extractionSetup.model.choose')}</option>}
                  {okAnswer.models.map((item) => (
                    <option key={item.name} value={item.name}>
                      {item.name}
                    </option>
                  ))}
                </select>
                <div className="hint" id={`${id}-model-hint`}>
                  {t('extractionSetup.model.hint')}
                </div>
              </div>
              {okAnswer.onThisMachine ? (
                <p className="muted" data-testid="extraction-here">
                  {t('extractionSetup.here')}
                </p>
              ) : (
                <div className="stack-sm" data-testid="extraction-remote">
                  <h3 className="h4">{t('extractionSetup.remote.title')}</h3>
                  <p>{t('extractionSetup.remote.plain')}</p>
                  <p>{t('extractionSetup.remote.noLogin')}</p>
                  <label className="choice">
                    <input
                      type="checkbox"
                      checked={trusted}
                      onChange={(event) => {
                        setTrusted(event.target.checked);
                        setProblem(undefined);
                      }}
                      {...(problem?.field === 'trust' && { 'aria-invalid': true, 'aria-describedby': `${id}-trust-error` })}
                      data-testid="extraction-trust"
                    />
                    <span>{t('extractionSetup.trust.label')}</span>
                  </label>
                  {problem?.field === 'trust' && (
                    <div className="field-error" id={`${id}-trust-error`}>
                      {problem.text}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
          {problem?.field === 'model' && (
            <div className="field-error" role="alert">
              {problem.text}
            </div>
          )}
        </div>
      )}
      {save.error !== null && <ErrorNotice error={save.error} />}
      {saved !== undefined && (
        <Alert kind="ok">
          <span data-testid="extraction-saved">{t(`extractionSetup.saved.${saved}`)}</span>
        </Alert>
      )}
      {choice !== 'external' && (
        <div>
          <button type="submit" className="btn btn-primary" disabled={save.isPending} data-testid="extraction-save">
            {t('extractionSetup.save')}
          </button>
        </div>
      )}
    </form>
    {choice === 'external' && canProvider && <ExternalSetup setting={setting} />}
    </>
  );
}

/** After the setting is `ollama`: the receipts that wait in the inbox are read only when the person asks for it (ADR-0056, section 3). */
function InboxOffer({ waiting }: { waiting: number }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const queue = useCommandMutation('receipt.extract_inbox', {
    onSuccess: async () => {
      await Promise.all([client.invalidateQueries({ queryKey: ['command', 'extraction_settings.get'] }), client.invalidateQueries({ queryKey: ['command', 'receipt.list'] })]);
    },
  });
  if (waiting === 0 && !queue.isSuccess) return null;
  return (
    <section className="card stack-sm" aria-labelledby="extraction-inbox" data-testid="extraction-inbox">
      <h2 id="extraction-inbox" className="h3">
        {t('extractionSetup.inbox.offer', { count: waiting })}
      </h2>
      {waiting > 0 && (
        <>
          <p className="muted">{t('extractionSetup.inbox.hint')}</p>
          <div>
            <button type="button" className="btn" disabled={queue.isPending} onClick={() => queue.mutate({})} data-testid="extraction-inbox-read">
              {t('extractionSetup.inbox.offer', { count: waiting })}
            </button>
          </div>
        </>
      )}
      {queue.error !== null && <ErrorNotice error={queue.error} />}
      {queue.isSuccess && (
        <Alert kind="ok">
          <span data-testid="extraction-queued">{t('extractionSetup.inbox.queued', { count: queue.data.queued })}</span>
          {queue.data.left > 0 && <span data-testid="extraction-left">{t('extractionSetup.inbox.left', { count: queue.data.left })}</span>}
        </Alert>
      )}
    </section>
  );
}

/** "Belegerkennung": the state for everybody who reads receipts; the setup for the owner (ADR-0056). */
export function ExtractionPage() {
  const { t } = useI18n();
  const canWrite = useCan('extraction_settings:write');
  const canProvider = useCan('extraction_provider:write');
  const canQueue = useCan('receipts:write');
  const setting = useCommandQuery('extraction_settings.get', {}, { staleTime: 0 });
  return (
    <>
      <SettingsBreadcrumb current={t('extractionSetup.title')} />
      <PageHeader title={t('extractionSetup.title')} lead={t('extractionSetup.lead')} />
      {setting.isError && <ErrorNotice error={setting.error} />}
      {setting.isPending && (
        <p role="status" className="muted">
          {t('extractionSetup.state.loading')}
        </p>
      )}
      {setting.data !== undefined && (
        <div className="stack-lg">
          <StateCard setting={setting.data} canCheck={canWrite} />
          {canWrite ? (
            <SetupForm setting={setting.data} canProvider={canProvider} />
          ) : (
            <p className="muted" data-testid="extraction-not-owner">
              {t('extractionSetup.state.notOwner')}
            </p>
          )}
          {canQueue && (setting.data.state === 'ollama' || setting.data.state === 'openai_compatible') && <InboxOffer waiting={setting.data.inboxWaiting} />}
        </div>
      )}
    </>
  );
}
