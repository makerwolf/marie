import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState, type FormEvent } from 'react';
import { callCommand, type CommandInput } from '../../api/client';
import { commandQuery, useCan, useCommandMutation, useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { basisPointsToInput } from '../../lib/moneyInput';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Field, TextField } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { SettingsBreadcrumb } from '../../ui/SettingsBreadcrumb';
import { countriesText, externalCodeKey, parseBaseUrl, type Destination } from '../extraction/extractionSetupModel';
import styles from './Calculator.module.css';
import { KINDS, calculatorSettingQuery, parseRate, parseRules, type Kind, type Setting } from './model';
import { useKindsText } from './notices';

/** How a business calculates (ADR-0079 sections 4, 6 and 7): the model, a tick for each kind of data it may see, the consent for a public host, surcharge, reserve and rules. */
export function CalculatorSettingsPage() {
  const { t } = useI18n();
  const setting = useQuery({ ...calculatorSettingQuery(), staleTime: 0 });
  const canChange = useCan('calculation_settings:write');
  return (
    <>
      <SettingsBreadcrumb current={t('calcSetup.title')} />
      <PageHeader title={t('calcSetup.title')} lead={t('calcSetup.lead')} />
      {setting.isError && <ErrorNotice error={setting.error} />}
      {setting.data === undefined ? (
        !setting.isError && (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        )
      ) : (
        <div className={`stack-lg ${styles['setup']}`}>
          <StateCard setting={setting.data} canChange={canChange} />
          {canChange && <ModelCard key={`${setting.data.providerAvailable?.url ?? ''}`} setting={setting.data} />}
          <BasisCard setting={setting.data} canChange={canChange} />
        </div>
      )}
    </>
  );
}

function useRefresh(): () => Promise<void> {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ['command', 'calculation_settings.get'] });
}

const hostOf = (url: string | null): string => (url === null ? '' : (parseBaseUrl(url)?.host ?? ''));

function StateCard({ setting, canChange }: { setting: Setting; canChange: boolean }) {
  const { t, number } = useI18n();
  const kindsText = useKindsText();
  const id = useId();
  const { usageThisMonth: usage } = setting;
  return (
    <section className="card stack" aria-labelledby={id}>
      <h2 id={id} className="h3">
        {t('calcSetup.state.title')}
      </h2>
      <p data-testid="calc-setup-state">{setting.state === 'on' ? t('calcSetup.state.on', { model: setting.model ?? '', host: hostOf(setting.url) }) : t('calcSetup.state.off')}</p>
      {setting.state === 'on' && <p>{setting.send.length === 0 ? t('calc.where.seesNothing') : t('calcSetup.state.sees', { kinds: kindsText(setting.send) })}</p>}
      {setting.notAsked !== null && setting.notAsked !== 'calculator_off' && <Alert kind="warn">{t(`calc.notAsked.${setting.notAsked}`)}</Alert>}
      {setting.measured !== null && <p data-testid="calc-setup-measured">{t(`calcSetup.measured.${setting.measured}`)}</p>}
      {(usage.runs > 0 || setting.state === 'on') && <p className="muted">{t('calcSetup.state.usage', { runs: usage.runs, tokensIn: number(usage.tokensIn), tokensOut: number(usage.tokensOut) })}</p>}
      {!canChange && <p className="muted">{t('calcSetup.state.notOwner')}</p>}
    </section>
  );
}

function ModelCard({ setting }: { setting: Setting }) {
  const { t } = useI18n();
  const id = useId();
  const provider = setting.providerAvailable;
  if (provider !== null) return <ModelForm setting={setting} provider={provider} />;
  return (
    <section className="card stack" aria-labelledby={id}>
      <h2 id={id} className="h3">
        {t('calcSetup.model.title')}
      </h2>
      <p data-testid="calc-setup-no-provider">{t('calcSetup.model.noProvider')}</p>
      <div>
        <Link to="/settings/extraction" className="btn">
          {t('calcSetup.model.toExtraction')}
        </Link>
      </div>
      {setting.state === 'on' && <TurnOff />}
    </section>
  );
}

/** The provider for receipts is gone, the calculator still has its own: at least the way out stays. */
function TurnOff() {
  const { t } = useI18n();
  const refresh = useRefresh();
  const off = useCommandMutation('calculation_settings.set', { onSuccess: refresh });
  return (
    <div className="stack-sm">
      {off.isError && <ErrorNotice error={off.error} />}
      <div>
        <button type="button" className="btn" disabled={off.isPending} onClick={() => off.mutate({ state: 'off' })}>
          {t('calcSetup.model.off')}
        </button>
      </div>
    </div>
  );
}

function ModelForm({ setting, provider }: { setting: Setting; provider: NonNullable<Setting['providerAvailable']> }) {
  const { t, dateTime, locale } = useI18n();
  const id = useId();
  const refresh = useRefresh();
  const kindsText = useKindsText();
  const { publicHost } = provider;
  // Ticks belong to a host: another one starts with its own (all in the own network, none for a public one).
  const here = setting.url === provider.url;
  const consent = setting.consent !== null && setting.consent.host === provider.host ? setting.consent : null;
  const starting: readonly Kind[] = here || consent !== null ? setting.send : publicHost ? [] : setting.state === 'off' && setting.send.length > 0 ? setting.send : KINDS;
  const [state, setState] = useState<'on' | 'off'>(setting.state);
  const [model, setModel] = useState(here ? (setting.model ?? '') : '');
  const [effort, setEffort] = useState(here ? (setting.reasoningEffort ?? '') : '');
  const [send, setSend] = useState<readonly Kind[]>(starting);
  const [agreed, setAgreed] = useState(false);
  const [facts, setFacts] = useState({ providerName: '', country: '', storageStatement: '' });
  const [problem, setProblem] = useState<'model' | 'consent' | 'facts' | undefined>(undefined);
  const [saved, setSaved] = useState<'on' | 'off' | undefined>(undefined);
  const [error, setError] = useState<unknown>(undefined);
  const [busy, setBusy] = useState(false);

  const list = useCommandQuery('calculation_settings.check', {}, { enabled: state === 'on', staleTime: 60_000 });
  // What the provider says about storage stands with the receipts already, for the hosts MARIE knows.
  const reading = useQuery({ ...commandQuery('extraction_settings.get', {}, 60_000), enabled: publicHost });
  const known: Destination | undefined = reading.data?.destinations.find((destination) => destination.host === provider.host);
  const needsConsent = state === 'on' && publicHost && (consent === null || send.some((kind) => !consent.send.includes(kind)));
  const withdraw = useCommandMutation('calculation_consent.withdraw', {
    onSuccess: async () => {
      setState('off');
      setSend([]);
      setSaved(undefined);
      await refresh();
    },
  });

  const touched = (): void => {
    setSaved(undefined);
    setProblem(undefined);
  };
  const tick = (kind: Kind, on: boolean): void => {
    touched();
    // What was agreed named the kinds: with another tick it has to be read again.
    setAgreed(false);
    setSend(KINDS.filter((one) => (one === kind ? on : send.includes(one))));
  };
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    touched();
    const ownFacts = known === undefined;
    const wanted = model.trim();
    if (state === 'on') {
      if (wanted === '') return setProblem('model');
      if (needsConsent && !agreed) return setProblem('consent');
      if (needsConsent && ownFacts && Object.values(facts).some((fact) => fact.trim() === '')) return setProblem('facts');
    }
    setBusy(true);
    setError(undefined);
    try {
      if (needsConsent) {
        // A consent is for one host: a calculator that still asks another one is turned off first.
        if (setting.state === 'on' && !here) await callCommand('calculation_settings.set', { state: 'off' });
        await callCommand('calculation_consent.give', {
          host: provider.host,
          agreementConcluded: true,
          send: [...send],
          ...(ownFacts && { providerName: facts.providerName.trim(), country: facts.country.trim(), storageStatement: facts.storageStatement.trim() }),
        });
      }
      const change: CommandInput<'calculation_settings.set'> =
        state === 'off' ? { state } : { state, model: wanted, send: [...send], ...(provider.provider === 'openai_compatible' && { reasoningEffort: effort.trim() === '' ? null : effort.trim() }) };
      await callCommand('calculation_settings.set', change);
      setAgreed(false);
      setSaved(state);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
      await refresh();
    }
  };

  const models = list.data?.status === 'ok' ? list.data.models : [];
  const names = models.some((one) => one.name === model) || model === '' ? models : [{ name: model, measured: 'not_measured' as const }, ...models];
  const listFailed = list.data?.status === 'failed' ? list.data.reason : undefined;
  return (
    <section className="card" aria-labelledby={id} data-testid="calc-setup-model">
      <form className="stack" onSubmit={(event) => void submit(event)}>
        <h2 id={id} className="h3">
          {t('calcSetup.model.title')}
        </h2>
        <fieldset className="stack-sm">
          <legend>{t('calcSetup.model.choice')}</legend>
          {(['on', 'off'] as const).map((value) => (
            <label key={value} className="choice">
              <input
                type="radio"
                name={`${id}-state`}
                checked={state === value}
                onChange={() => {
                  touched();
                  setState(value);
                }}
              />
              <span className="stack-sm">
                <strong>{t(`calcSetup.model.${value}`)}</strong>
                <span className="hint">{value === 'on' ? t('calcSetup.model.on.hint', { host: hostOf(provider.url) }) : t('calcSetup.model.off.hint')}</span>
              </span>
            </label>
          ))}
        </fieldset>

        {state === 'on' && (
          <>
            {listFailed !== undefined && (
              <Alert kind="warn" title={t('calcSetup.model.failed')}>
                <span data-testid="calc-setup-list-failed">{t(externalCodeKey(listFailed))}</span>
                <div>
                  <button type="button" className="btn btn-sm" disabled={list.isFetching} onClick={() => void list.refetch()}>
                    {t('calcSetup.model.retry')}
                  </button>
                </div>
              </Alert>
            )}
            {list.isError && <ErrorNotice error={list.error} />}
            <Field label={t('calcSetup.model.label')} hint={t('calcSetup.model.hint')} error={problem === 'model' ? t('calcSetup.model.needed') : undefined}>
              {(aria) =>
                listFailed !== undefined || list.isError ? (
                  <input
                    className="input"
                    {...aria}
                    value={model}
                    maxLength={300}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => {
                      touched();
                      setModel(event.target.value);
                    }}
                  />
                ) : (
                  <select
                    className="select"
                    {...aria}
                    value={model}
                    disabled={list.isPending}
                    data-testid="calc-setup-models"
                    onChange={(event) => {
                      touched();
                      setModel(event.target.value);
                    }}
                  >
                    <option value="" disabled>
                      {t(list.isPending ? 'calcSetup.model.loading' : 'calcSetup.model.choose')}
                    </option>
                    {names.map((one) => (
                      <option key={one.name} value={one.name}>
                        {one.measured === 'passed' ? t('calcSetup.model.passed', { name: one.name }) : one.name}
                      </option>
                    ))}
                  </select>
                )
              }
            </Field>
            {provider.provider === 'openai_compatible' && (
              <TextField
                label={t('calcSetup.effort.label')}
                hint={t('calcSetup.effort.hint')}
                value={effort}
                maxLength={32}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                onChange={(event) => {
                  touched();
                  setEffort(event.target.value);
                }}
              />
            )}

            <fieldset className="stack-sm">
              <legend>{t('calcSetup.sees.title')}</legend>
              <p className="muted">{t('calcSetup.sees.always')}</p>
              <div className={styles['ticks']}>
                {KINDS.map((kind) => {
                  const idle = (kind === 'item_descriptions' || kind === 'item_prices') && send.includes(kind) && !send.includes('item_names');
                  return (
                    <div key={kind} className={styles['tick']}>
                      <label className="check">
                        <input type="checkbox" checked={send.includes(kind)} aria-describedby={`${id}-${kind}`} onChange={(event) => tick(kind, event.target.checked)} data-testid={`calc-sees-${kind}`} />
                        <span>{t(`calc.kind.${kind}`)}</span>
                      </label>
                      <p className="hint" id={`${id}-${kind}`}>
                        {t(`calcSetup.sees.${kind}`)}
                        {idle && <strong> {t('calcSetup.sees.needsNames')}</strong>}
                      </p>
                    </div>
                  );
                })}
              </div>
              <p className="hint">{t('calcSetup.sees.never')}</p>
            </fieldset>
          </>
        )}

        {consent !== null && (
          <div className="stack-sm" data-testid="calc-setup-consent-stored">
            <p>{t('calcSetup.consent.stored', { provider: consent.providerName, when: dateTime(consent.givenAt) })}</p>
            <p className="hint">{t('calcSetup.consent.withdraw.note')}</p>
            {withdraw.isError && <ErrorNotice error={withdraw.error} />}
            <div>
              <button type="button" className="btn btn-sm" disabled={withdraw.isPending || busy} onClick={() => withdraw.mutate({})}>
                {t('calcSetup.consent.withdraw')}
              </button>
            </div>
          </div>
        )}
        {needsConsent && (
          <fieldset className="stack-sm" data-testid="calc-setup-consent">
            <legend>{t('calcSetup.consent.title')}</legend>
            <p>{t('calcSetup.consent.why')}</p>
            {known !== undefined ? (
              <dl className="facts">
                <dt>{t('extractionSetup.ext.facts.provider')}</dt>
                <dd>{known.providerName}</dd>
                <dt>{t('extractionSetup.ext.facts.host')}</dt>
                <dd>{known.host}</dd>
                <dt>{t('extractionSetup.ext.facts.countries')}</dt>
                <dd>{countriesText(known.countries, locale)}</dd>
                <dt>{t('calcSetup.consent.storage')}</dt>
                <dd lang="en">{known.storageStatement}</dd>
              </dl>
            ) : reading.data === undefined ? (
              reading.isError ? (
                <ErrorNotice error={reading.error} />
              ) : (
                <p className="muted">{t('common.loading')}</p>
              )
            ) : (
              <>
                <TextField label={t('extractionSetup.ext.facts.provider')} value={facts.providerName} maxLength={200} onChange={(event) => setFacts({ ...facts, providerName: event.target.value })} />
                <TextField label={t('extractionSetup.ext.facts.countries')} value={facts.country} maxLength={100} onChange={(event) => setFacts({ ...facts, country: event.target.value })} />
                <TextField label={t('calcSetup.consent.storage')} value={facts.storageStatement} maxLength={1000} onChange={(event) => setFacts({ ...facts, storageStatement: event.target.value })} />
              </>
            )}
            <label className="check">
              <input
                type="checkbox"
                checked={agreed}
                onChange={(event) => {
                  touched();
                  setAgreed(event.target.checked);
                }}
                data-testid="calc-setup-agree"
              />
              <span>{t('calcSetup.consent.checkbox', { host: provider.host, kinds: send.length === 0 ? t('calcSetup.consent.nothingMore') : kindsText(send) })}</span>
            </label>
            {(problem === 'consent' || problem === 'facts') && (
              <p className="field-error" role="alert">
                {t(problem === 'consent' ? 'calcSetup.consent.needed' : 'calcSetup.consent.factsNeeded')}
              </p>
            )}
          </fieldset>
        )}

        {error !== undefined && <ErrorNotice error={error} />}
        {saved !== undefined && (
          <Alert kind="ok">
            <span data-testid="calc-setup-saved">{saved === 'on' ? t('calcSetup.model.saved.on', { model: setting.model ?? model }) : t('calcSetup.model.saved.off')}</span>
          </Alert>
        )}
        <div>
          <button type="submit" className="btn btn-primary" disabled={busy || (needsConsent && reading.data === undefined)} data-testid="calc-setup-save">
            {t('calcSetup.model.save')}
          </button>
        </div>
      </form>
    </section>
  );
}

function BasisCard({ setting, canChange }: { setting: Setting; canChange: boolean }) {
  const { t, locale } = useI18n();
  const id = useId();
  const refresh = useRefresh();
  const [surcharge, setSurcharge] = useState(() => basisPointsToInput(setting.surchargeBp, locale));
  const [reserve, setReserve] = useState(() => basisPointsToInput(setting.reserveBp, locale));
  const [rules, setRules] = useState(() => setting.rules.join('\n'));
  const [checked, setChecked] = useState(false);
  const save = useCommandMutation('calculation_settings.set', { onSuccess: refresh });
  const surchargeBp = parseRate(surcharge);
  const reserveBp = parseRate(reserve);
  const parsedRules = parseRules(rules);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setChecked(true);
    save.reset();
    if (surchargeBp === undefined || reserveBp === undefined || parsedRules === undefined) return;
    save.mutate({ surchargeBp, reserveBp, rules: [...parsedRules] });
  };
  const typed = (set: (text: string) => void) => (text: string) => {
    if (save.isSuccess) save.reset();
    set(text);
  };
  return (
    <section className="card" aria-labelledby={id} data-testid="calc-setup-basis">
      <form className="stack" onSubmit={submit}>
        <h2 id={id} className="h3">
          {t('calcSetup.basis.title')}
        </h2>
        <p className="muted">{t('calcSetup.basis.lead')}</p>
        <TextField label={t('calcSetup.basis.surcharge')} hint={t('calcSetup.basis.surcharge.hint')} error={checked && surchargeBp === undefined ? t('calc.input.percent') : undefined} inputMode="decimal" autoComplete="off" value={surcharge} disabled={!canChange} onChange={(event) => typed(setSurcharge)(event.target.value)} />
        <TextField label={t('calcSetup.basis.reserve')} hint={t('calcSetup.basis.reserve.hint')} error={checked && reserveBp === undefined ? t('calc.input.percent') : undefined} inputMode="decimal" autoComplete="off" value={reserve} disabled={!canChange} onChange={(event) => typed(setReserve)(event.target.value)} />
        <Field label={t('calcSetup.basis.rules')} hint={t('calcSetup.basis.rules.hint')} error={checked && parsedRules === undefined ? t('calcSetup.basis.rules.tooMany') : undefined}>
          {(aria) => <textarea className="input" {...aria} rows={5} value={rules} disabled={!canChange} onChange={(event) => typed(setRules)(event.target.value)} />}
        </Field>
        {save.isError && <ErrorNotice error={save.error} />}
        {save.isSuccess && (
          <Alert kind="ok">
            <span data-testid="calc-basis-saved">{t('calcSetup.basis.saved')}</span>
          </Alert>
        )}
        {canChange && (
          <div>
            <button type="submit" className="btn btn-primary" disabled={save.isPending} data-testid="calc-basis-save">
              {t('calcSetup.basis.save')}
            </button>
          </div>
        )}
      </form>
    </section>
  );
}
