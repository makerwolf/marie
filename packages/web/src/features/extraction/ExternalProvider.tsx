import { useId, useState, type FormEvent } from 'react';
import { useCommandMutation } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { PasswordField, TextField } from '../../ui/Field';
import { countriesText, destinationOfUrl, externalCodeKey, networkOfAddress, parseBaseUrl, proposedModel, type Destination, type ExternalCheck, type Setting, type StepResult } from './extractionSetupModel';
import { useRefreshAfterChange } from './refresh';

const OWN = 'own';

/** The sources of a provider's statement: links that open in a new tab, named by their address. */
function Sources({ sources }: { sources: readonly string[] }) {
  return (
    <ul className="stack-sm">
      {sources.map((source) => (
        <li key={source}>
          <a href={source} target="_blank" rel="noreferrer noopener">
            {source}
          </a>
        </li>
      ))}
    </ul>
  );
}

/** What a stored setting at an external service says about the reading: the state card of the page (ADR-0063 section 5, points 5 to 7). */
export function ExternalState({ setting }: { setting: Setting }) {
  const { t, dateTime, number } = useI18n();
  const destination = destinationOfUrl(setting.destinations, setting.url);
  const host = setting.url === null ? '' : (parseBaseUrl(setting.url)?.host ?? '');
  const network = setting.url === null ? 'invalid' : networkOfAddress(setting.url);
  const effort = setting.reasoningEffort;
  return (
    <>
      <dl className="facts">
        <dt>{t('extractionSetup.state.provider')}</dt>
        <dd data-testid="extraction-state-provider">{destination?.providerName ?? setting.externalConsent?.providerName ?? host}</dd>
        <dt>{t('extractionSetup.state.address')}</dt>
        <dd data-testid="extraction-state-url">{setting.url}</dd>
        <dt>{t('extractionSetup.state.model')}</dt>
        <dd data-testid="extraction-state-model">{setting.model}</dd>
        {effort !== null && (
          <>
            <dt>{t('extractionSetup.state.effort')}</dt>
            <dd>{effort}</dd>
          </>
        )}
        <dt>{t('extractionSetup.state.token')}</dt>
        <dd data-testid="extraction-state-token">
          {setting.tokenConfigured && setting.tokenSetAt !== null ? t('extractionSetup.state.token.set', { date: dateTime(setting.tokenSetAt) }) : t('extractionSetup.state.token.none')}
        </dd>
      </dl>
      <p className="muted">{network === 'loopback' ? t('extractionSetup.state.here') : network === 'private' ? t('extractionSetup.ext.state.network') : t('extractionSetup.ext.state.public', { host })}</p>
      {setting.paused !== null && (
        <Alert kind="warn" title={t('extractionSetup.ext.paused.title')}>
          <span data-testid="extraction-paused" data-code={setting.paused.code}>
            {t(externalCodeKey(setting.paused.code))} {t('extractionSetup.ext.paused.since', { when: dateTime(setting.paused.since) })} {t('extractionSetup.ext.paused.lifts')}
          </span>
        </Alert>
      )}
      {setting.usageThisMonth !== null && (
        <div className="stack-sm" data-testid="extraction-usage">
          <h3 className="h4">{t('extractionSetup.ext.usage.title')}</h3>
          <p>
            {t('extractionSetup.ext.usage.body', {
              runs: setting.usageThisMonth.runs,
              prompt: number(setting.usageThisMonth.prompt),
              completion: number(setting.usageThisMonth.completion),
            })}
            {setting.usageThisMonth.cached > 0 && ` ${t('extractionSetup.ext.usage.cached', { cached: number(setting.usageThisMonth.cached) })}`}
            {setting.usageThisMonth.reasoning > 0 && ` ${t('extractionSetup.ext.usage.reasoning', { reasoning: number(setting.usageThisMonth.reasoning) })}`}
          </p>
          <p className="muted">{t('extractionSetup.ext.usage.note')}</p>
        </div>
      )}
    </>
  );
}

function StepLine({ label, result }: { label: string; result: StepResult }) {
  const { t } = useI18n();
  return (
    <li data-testid={`extraction-step-${label}`} data-result={result}>
      <strong>{t(`extractionSetup.ext.step.${label}` as 'extractionSetup.ext.step.models')}</strong>: {result === 'ok' ? t('extractionSetup.ext.step.ok') : result === 'skipped' ? t('extractionSetup.ext.step.skipped') : t('extractionSetup.ext.step.failed')}
    </li>
  );
}

function CheckResult({ answer }: { answer: ExternalCheck }) {
  const { t, number } = useI18n();
  const ok = answer.status === 'ok';
  return (
    <div className="stack-sm" data-testid="extraction-ext-check-result">
      <ol className="stack-sm">
        <StepLine label="models" result={answer.steps.models} />
        <StepLine label="model" result={answer.steps.model} />
        <StepLine label="reading" result={answer.steps.reading} />
      </ol>
      {ok ? (
        <Alert kind="ok">
          <span data-testid="extraction-ext-check-ok">{t('extractionSetup.ext.check.ok')}</span>
        </Alert>
      ) : (
        <Alert kind="error">
          <span data-testid="extraction-ext-check-failed" data-reason={answer.reason ?? ''}>
            {t(externalCodeKey(answer.reason ?? 'provider_error'))}
          </span>
        </Alert>
      )}
      {answer.usage !== null && answer.usage.prompt !== null && (
        <p className="muted">{t('extractionSetup.ext.check.usage', { prompt: number(answer.usage.prompt), completion: number(answer.usage.completion ?? 0) })}</p>
      )}
      {answer.models.length > 0 && (
        <details data-testid="extraction-ext-models">
          <summary>{t('extractionSetup.ext.models.title', { count: answer.models.length })}</summary>
          <ul className="stack-sm">
            {answer.models.map((model) => (
              <li key={model.name} className="mono">
                {model.name}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/**
 * The setup of an external reading service (ADR-0063), in the order a person needs: where, what leaves, the consent, the token, the model and
 * the save, the check. Every step has a form of its own, so that Enter does what the field is for.
 */
export function ExternalSetup({ setting }: { setting: Setting }) {
  const { t, dateTime, date, locale } = useI18n();
  const id = useId();
  const refresh = useRefreshAfterChange();
  const stored = setting.state === 'openai_compatible';
  const storedDestination = destinationOfUrl(setting.destinations, stored ? setting.url : null);
  const [destId, setDestId] = useState<string>(stored ? (storedDestination?.id ?? OWN) : (setting.destinations[0]?.id ?? OWN));
  const destination: Destination | undefined = setting.destinations.find((item) => item.id === destId);
  const [ownUrl, setOwnUrl] = useState(stored && storedDestination === undefined && setting.url !== null ? setting.url : '');
  const [model, setModel] = useState(stored && setting.model !== null ? setting.model : destination === undefined ? '' : (proposedModel(destination)?.id ?? ''));
  const [effort, setEffort] = useState(stored && storedDestination === undefined ? (setting.reasoningEffort ?? '') : '');
  const [trusted, setTrusted] = useState(stored && setting.trustedNetwork);
  const [token, setToken] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [ownFacts, setOwnFacts] = useState({ providerName: '', country: '', storageStatement: '' });
  const [factsProblem, setFactsProblem] = useState(false);
  const [saved, setSaved] = useState(false);
  const [checkAnswer, setCheckAnswer] = useState<ExternalCheck | undefined>();

  const baseUrl = destination?.baseUrl ?? ownUrl.trim();
  const parsed = parseBaseUrl(baseUrl);
  const host = parsed?.host ?? '';
  const network = destination !== undefined ? 'public' : networkOfAddress(baseUrl);
  const consent = setting.externalConsent;
  const consentHere = consent !== null && consent.host === parsed?.hostname;
  const effortToSend = destination !== undefined ? (destination.models.find((item) => item.id === model)?.reasoningEffort ?? null) : effort.trim() === '' ? null : effort.trim();
  const dirty = !stored || setting.url !== baseUrl || setting.model !== model || (setting.reasoningEffort ?? null) !== effortToSend;

  const changed = (): void => {
    setSaved(false);
    setCheckAnswer(undefined);
  };
  const giveConsent = useCommandMutation('extraction_consent.give', {
    onSuccess: async () => {
      setAgreed(false);
      await refresh();
    },
  });
  const withdraw = useCommandMutation('extraction_consent.withdraw', {
    onSuccess: async () => {
      changed();
      await refresh();
    },
  });
  const setTokenCommand = useCommandMutation('extraction_token.set', {
    onSuccess: async () => {
      setToken('');
      changed();
      await refresh();
    },
  });
  const clearToken = useCommandMutation('extraction_token.clear', {
    onSuccess: async () => {
      changed();
      await refresh();
    },
  });
  const save = useCommandMutation('extraction_settings.set', {
    onSuccess: async () => {
      setSaved(true);
      setCheckAnswer(undefined);
      await refresh();
    },
  });
  const check = useCommandMutation('extraction_settings.check', {
    onSuccess: async (answer) => {
      if ('provider' in answer && answer.provider === 'openai_compatible') setCheckAnswer(answer);
      await refresh();
    },
  });

  const chooseDestination = (value: string): void => {
    setDestId(value);
    const next = setting.destinations.find((item) => item.id === value);
    setModel(next === undefined ? '' : (proposedModel(next)?.id ?? ''));
    setTrusted(false);
    changed();
    save.reset();
  };
  const submitConsent = (event: FormEvent): void => {
    event.preventDefault();
    if (!agreed || parsed === undefined) return;
    if (destination === undefined && (ownFacts.providerName.trim() === '' || ownFacts.country.trim() === '' || ownFacts.storageStatement.trim() === '')) {
      setFactsProblem(true);
      return;
    }
    setFactsProblem(false);
    giveConsent.mutate({
      host: parsed.hostname,
      agreementConcluded: true,
      ...(destination === undefined && { providerName: ownFacts.providerName.trim(), country: ownFacts.country.trim(), storageStatement: ownFacts.storageStatement.trim() }),
    });
  };
  const submitToken = (event: FormEvent): void => {
    event.preventDefault();
    if (token === '') return;
    setTokenCommand.mutate({ token });
  };
  const submitSave = (event: FormEvent): void => {
    event.preventDefault();
    setSaved(false);
    if (parsed === undefined || model.trim() === '') return;
    save.mutate({
      state: 'openai_compatible',
      url: baseUrl,
      model: model.trim(),
      ...(effortToSend !== null && { reasoningEffort: effortToSend }),
      ...(network === 'private' && { trustedNetwork: true }),
    });
  };

  const readyModels = destination?.models.filter((item) => item.readsImages) ?? [];
  const tokenHere = setting.tokenConfigured && setting.tokenSetAt !== null;
  const needsConsent = network === 'public';

  return (
    <section className="card stack" aria-labelledby={`${id}-title`} data-testid="extraction-external">
      <h2 id={`${id}-title`} className="h3">
        {t('extractionSetup.ext.title')}
      </h2>
      <p>{t('extractionSetup.ext.lead')}</p>

      <fieldset className="stack-sm">
        <legend className="h4">{t('extractionSetup.ext.where.legend')}</legend>
        {setting.destinations.map((item) => (
          <label key={item.id} className="choice">
            <input type="radio" name={`${id}-dest`} value={item.id} checked={destId === item.id} onChange={() => chooseDestination(item.id)} data-testid={`extraction-dest-${item.id}`} />
            <span className="stack-sm">
              <strong>{item.providerName}</strong>
              <span className="hint">{t('extractionSetup.ext.where.known', { host: item.host, countries: countriesText(item.countries, locale) })}</span>
            </span>
          </label>
        ))}
        <label className="choice">
          <input type="radio" name={`${id}-dest`} value={OWN} checked={destId === OWN} onChange={() => chooseDestination(OWN)} data-testid="extraction-dest-own" />
          <span className="stack-sm">
            <strong>{t('extractionSetup.ext.where.own')}</strong>
            <span className="hint">{t('extractionSetup.ext.where.own.hint')}</span>
          </span>
        </label>
        {destId === OWN && (
          <TextField
            label={t('extractionSetup.ext.url.label')}
            name="base-url"
            value={ownUrl}
            onChange={(event) => {
              setOwnUrl(event.target.value);
              changed();
            }}
            hint={t('extractionSetup.ext.url.hint')}
            autoComplete="off"
            spellCheck={false}
            inputMode="url"
          />
        )}
      </fieldset>

      <div className="stack-sm" data-testid="extraction-leaves">
        <h3 className="h4">{t('extractionSetup.ext.leaves.title')}</h3>
        <ul className="stack-sm">
          <li>{t('extractionSetup.ext.leaves.pages')}</li>
          <li>{t('extractionSetup.ext.leaves.assign')}</li>
        </ul>
        {network === 'loopback' && <p className="muted">{t('extractionSetup.ext.leaves.here')}</p>}
        {network === 'private' && <p className="muted">{t('extractionSetup.ext.leaves.network')}</p>}
      </div>

      {needsConsent && parsed !== undefined && (
        <form className="stack" onSubmit={submitConsent} noValidate aria-labelledby={`${id}-consent`} data-testid="extraction-consent">
          <h3 id={`${id}-consent`} className="h4">
            {t('extractionSetup.ext.consent.title')}
          </h3>
          {consent !== null && !consentHere && <Alert kind="info">{t('extractionSetup.ext.consent.other', { host: consent.host })}</Alert>}
          {destination !== undefined ? (
            <dl className="facts" data-testid="extraction-facts">
              <dt>{t('extractionSetup.ext.facts.provider')}</dt>
              <dd>{destination.providerName}</dd>
              <dt>{t('extractionSetup.ext.facts.host')}</dt>
              <dd>{destination.host}</dd>
              <dt>{t('extractionSetup.ext.facts.countries')}</dt>
              <dd>{countriesText(destination.countries, locale)}</dd>
              <dt>{t('extractionSetup.ext.facts.storage', { date: date(destination.checkedOn, 'long') })}</dt>
              <dd lang="en">{destination.storageStatement}</dd>
              <dt>{t('extractionSetup.ext.facts.sources')}</dt>
              <dd>
                <Sources sources={destination.sources} />
              </dd>
            </dl>
          ) : (
            <div className="stack-sm">
              <p>{t('extractionSetup.ext.facts.own')}</p>
              <TextField label={t('extractionSetup.ext.facts.provider')} value={ownFacts.providerName} onChange={(event) => setOwnFacts({ ...ownFacts, providerName: event.target.value })} autoComplete="off" />
              <TextField label={t('extractionSetup.ext.facts.countries')} value={ownFacts.country} onChange={(event) => setOwnFacts({ ...ownFacts, country: event.target.value })} autoComplete="off" hint={t('extractionSetup.ext.facts.country.hint')} />
              <TextField label={t('extractionSetup.ext.facts.storageOwn')} value={ownFacts.storageStatement} onChange={(event) => setOwnFacts({ ...ownFacts, storageStatement: event.target.value })} autoComplete="off" hint={t('extractionSetup.ext.facts.storage.hint')} />
              <p className="muted">{t('extractionSetup.ext.facts.host')}: {host}</p>
              {factsProblem && (
                <div className="field-error" role="alert">
                  {t('extractionSetup.ext.facts.needed')}
                </div>
              )}
            </div>
          )}
          <p className="muted">{t('extractionSetup.ext.consent.theirs')}</p>
          <p>{t('extractionSetup.ext.consent.agreement')}</p>
          <label className="choice">
            <input type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} data-testid="extraction-agreement" />
            <span>{t('extractionSetup.ext.consent.checkbox')}</span>
          </label>
          {giveConsent.error !== null && <ErrorNotice error={giveConsent.error} />}
          {withdraw.error !== null && <ErrorNotice error={withdraw.error} />}
          {consentHere && consent !== null && (
            <Alert kind="ok">
              <span data-testid="extraction-consent-stored">{t('extractionSetup.ext.consent.stored', { provider: consent.providerName, when: dateTime(consent.givenAt) })}</span>
            </Alert>
          )}
          <div className="cluster">
            <button type="submit" className="btn" disabled={giveConsent.isPending || !agreed} data-testid="extraction-consent-give">
              {consentHere ? t('extractionSetup.ext.consent.renew') : t('extractionSetup.ext.consent.give')}
            </button>
            {consent !== null && (
              <button type="button" className="btn" disabled={withdraw.isPending} onClick={() => withdraw.mutate({})} data-testid="extraction-consent-withdraw">
                {t('extractionSetup.ext.consent.withdraw')}
              </button>
            )}
          </div>
          {consent !== null && <p className="muted">{t('extractionSetup.ext.consent.withdraw.note')}</p>}
        </form>
      )}

      <form className="stack" onSubmit={submitToken} noValidate aria-labelledby={`${id}-token`} data-testid="extraction-token">
        <h3 id={`${id}-token`} className="h4">
          {t('extractionSetup.ext.token.title')}
        </h3>
        <p>{needsConsent ? t('extractionSetup.ext.token.lead') : t('extractionSetup.ext.token.optional')}</p>
        {needsConsent && <p className="muted">{t('extractionSetup.ext.token.advice')}</p>}
        {tokenHere && setting.tokenSetAt !== null && (
          <Alert kind="ok">
            <span data-testid="extraction-token-stored">{t('extractionSetup.ext.token.stored', { when: dateTime(setting.tokenSetAt) })}</span>
          </Alert>
        )}
        <PasswordField
          label={tokenHere ? t('extractionSetup.ext.token.labelNew') : t('extractionSetup.ext.token.label')}
          name="token"
          value={token}
          onChange={(event) => setToken(event.target.value)}
          hint={t('extractionSetup.ext.token.hint')}
          autoComplete="off"
        />
        {setTokenCommand.error !== null && <ErrorNotice error={setTokenCommand.error} />}
        {clearToken.error !== null && <ErrorNotice error={clearToken.error} />}
        <div className="cluster">
          <button type="submit" className="btn" disabled={setTokenCommand.isPending || token === ''} data-testid="extraction-token-save">
            {tokenHere ? t('extractionSetup.ext.token.replace') : t('extractionSetup.ext.token.save')}
          </button>
          {tokenHere && (
            <button type="button" className="btn" disabled={clearToken.isPending} onClick={() => clearToken.mutate({})} data-testid="extraction-token-clear">
              {t('extractionSetup.ext.token.clear')}
            </button>
          )}
        </div>
      </form>

      <form className="stack" onSubmit={submitSave} noValidate aria-labelledby={`${id}-model`} data-testid="extraction-ext-form">
        <h3 id={`${id}-model`} className="h4">
          {t('extractionSetup.ext.model.title')}
        </h3>
        {destination !== undefined ? (
          <div className="field">
            <label htmlFor={`${id}-model-select`}>{t('extractionSetup.model.label')}</label>
            <select
              id={`${id}-model-select`}
              className="select"
              value={model}
              onChange={(event) => {
                setModel(event.target.value);
                changed();
              }}
              aria-describedby={`${id}-model-hint`}
              data-testid="extraction-ext-model"
            >
              {readyModels.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                  {item === proposedModel(destination) ? ` ${t('extractionSetup.ext.model.proposed')}` : ''}
                </option>
              ))}
            </select>
            <div className="hint" id={`${id}-model-hint`}>
              {t('extractionSetup.ext.model.hint.known')}
            </div>
          </div>
        ) : (
          <>
            <TextField
              label={t('extractionSetup.model.label')}
              name="model"
              value={model}
              onChange={(event) => {
                setModel(event.target.value);
                changed();
              }}
              hint={t('extractionSetup.ext.model.hint.own')}
              autoComplete="off"
              spellCheck={false}
              list={`${id}-models`}
              data-testid="extraction-ext-model"
            />
            {checkAnswer !== undefined && (
              <datalist id={`${id}-models`}>
                {checkAnswer.models.map((item) => (
                  <option key={item.name} value={item.name} />
                ))}
              </datalist>
            )}
            <TextField
              label={t('extractionSetup.ext.effort.label')}
              name="reasoning-effort"
              value={effort}
              onChange={(event) => {
                setEffort(event.target.value);
                changed();
              }}
              hint={t('extractionSetup.ext.effort.hint')}
              autoComplete="off"
              spellCheck={false}
            />
          </>
        )}
        {network === 'private' && (
          <div className="stack-sm" data-testid="extraction-ext-remote">
            <p>{t('extractionSetup.remote.plain')}</p>
            <label className="choice">
              <input type="checkbox" checked={trusted} onChange={(event) => setTrusted(event.target.checked)} data-testid="extraction-ext-trust" />
              <span>{t('extractionSetup.trust.label')}</span>
            </label>
          </div>
        )}
        {network === 'invalid' && baseUrl !== '' && (
          <div className="field-error" role="alert">
            {t('extractionSetup.ext.url.invalid')}
          </div>
        )}
        {save.error !== null && <ErrorNotice error={save.error} />}
        {saved && (
          <Alert kind="ok">
            <span data-testid="extraction-ext-saved">{t('extractionSetup.ext.saved', { host })}</span>
          </Alert>
        )}
        <div>
          <button type="submit" className="btn btn-primary" disabled={save.isPending || parsed === undefined || model.trim() === '' || (network === 'private' && !trusted)} data-testid="extraction-ext-save">
            {t('extractionSetup.save')}
          </button>
        </div>
      </form>

      {stored && (
        <div className="stack" data-testid="extraction-ext-check">
          <h3 className="h4">{t('extractionSetup.ext.check.title')}</h3>
          <p>{t('extractionSetup.ext.check.lead')}</p>
          {dirty && <p className="muted">{t('extractionSetup.ext.check.saveFirst')}</p>}
          <div>
            <button type="button" className="btn" disabled={check.isPending || dirty} onClick={() => check.mutate({})} data-testid="extraction-ext-check-button">
              {check.isPending ? t('extractionSetup.check.busy') : t('extractionSetup.ext.check.button')}
            </button>
          </div>
          {check.error !== null && <ErrorNotice error={check.error} />}
          {checkAnswer !== undefined && <CheckResult answer={checkAnswer} />}
        </div>
      )}
    </section>
  );
}
