import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { commandQuery, useCommandQuery, useSession } from '../../api/hooks';
import { useI18n, type Translator } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { AuthPage } from '../auth/AuthPage';
import authStyles from '../auth/Auth.module.css';
import { SetupProgress } from '../auth/Setup';

type Options = CommandOutput<'tax_profile.options'>;
type Scheme = Options['schemes'][number];

/** Name of a scheme in the current language; a scheme this app has no name for is shown by its key. */
export function schemeName(i18n: Translator, key: string): string {
  const messageKey = `vat.scheme.${key}`;
  return i18n.has(messageKey) ? i18n.t(messageKey) : key;
}

function yesNo(i18n: Translator, value: boolean): string {
  return value ? i18n.t('common.yes') : i18n.t('common.no');
}

/** The settings the first tax profile starts with. They come from the server; the person changes the scheme and the date only. */
function DefaultsList({ scheme }: { scheme: Scheme }) {
  const i18n = useI18n();
  const { t } = i18n;
  const named = (prefix: string, value: string): string => {
    const key = `${prefix}.${value}`;
    return i18n.has(key) ? i18n.t(key) : value;
  };
  return (
    <dl className={authStyles['defaults']}>
      <dt>{t('start.defaults.chargesVat')}</dt>
      <dd>{yesNo(i18n, scheme.chargesVat)}</dd>
      <dt>{t('start.defaults.deductsInput')}</dt>
      <dd>{yesNo(i18n, scheme.mayDeductInputVat)}</dd>
      <dt>{t('start.defaults.vatBasis')}</dt>
      <dd>{named('tax.vatBasis', scheme.defaults.vatBasis)}</dd>
      <dt>{t('start.defaults.filing')}</dt>
      <dd>{named('tax.filing', scheme.defaults.vatFilingFrequency)}</dd>
      <dt>{t('start.defaults.profitMethod')}</dt>
      <dd>{named('tax.profitMethod', scheme.defaults.profitMethod)}</dd>
      <dt>{t('start.defaults.profitVat')}</dt>
      <dd>
        {named('tax.profitVat', scheme.defaults.profitVatTreatment)}
        {scheme.forcedProfitVatTreatment !== null && ` (${t('start.defaults.forced')})`}
      </dd>
    </dl>
  );
}

function StartForm({ options, onDone }: { options: Options; onDone: () => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const session = useSession();
  const client = useQueryClient();
  const first = options.schemes[0];
  const [schemeKey, setSchemeKey] = useState(options.schemes.find((scheme) => scheme.key.endsWith(':standard'))?.key ?? first?.key ?? '');
  // The module's first valid day: the same start the development bootstrap uses.
  const [dateText, setDateText] = useState(isoToInput(options.knowledgeFrom));
  const [dateError, setDateError] = useState<string | undefined>();
  const read = parseDateText(dateText);
  const validFrom = read.ok ? read.iso : options.knowledgeFrom;
  const scheme = options.schemes.find((candidate) => candidate.key === schemeKey);

  const mutation = useMutation({
    mutationFn: async () => {
      if (scheme === undefined) return;
      // The chart first: it can be run again without harm, so a failed second step is repeatable. The tax profile cannot be taken back.
      await callCommand('chart.install_country_template', { vatScheme: scheme.key, on: validFrom, locale: i18n.locale === 'en' ? 'en' : 'de-AT' });
      await callCommand('tax_profile.set', { validFrom, vatScheme: scheme.key, ...scheme.defaults });
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['command'] });
      onDone();
    },
  });

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!read.ok) {
      setDateError(t(read.code === 'impossible' ? 'date.error.impossible' : read.code === 'empty' ? 'form.required' : 'date.error.invalid'));
      return;
    }
    if (validFrom < options.knowledgeFrom || validFrom > options.knowledgeUntil) {
      setDateError(t('start.date.range', { from: i18n.date(options.knowledgeFrom), until: i18n.date(options.knowledgeUntil) }));
      return;
    }
    setDateError(undefined);
    mutation.mutate();
  };

  return (
    <form className="stack-lg" onSubmit={submit} noValidate>
      {mutation.error !== null && <ErrorNotice error={mutation.error} />}
      <p>
        {t('start.organization')}: <strong>{session.organization.name}</strong>
      </p>
      <fieldset>
        <legend>{t('start.scheme.legend')}</legend>
        <div className={authStyles['choices']}>
          {options.schemes.map((candidate) => (
            <label key={candidate.key} className="choice">
              <input type="radio" name="vatScheme" value={candidate.key} checked={candidate.key === schemeKey} onChange={() => setSchemeKey(candidate.key)} />
              <span className="stack-sm">
                <strong>{schemeName(i18n, candidate.key)}</strong>
                <span className="hint">{candidate.chargesVat ? t('start.scheme.charges') : t('start.scheme.noCharge')}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <DateField
        label={t('start.date.label')}
        text={dateText}
        onTextChange={(text) => {
          setDateText(text);
          setDateError(undefined);
        }}
        hint={t('start.date.hint', { from: i18n.date(options.knowledgeFrom) })}
        error={dateError}
        required
        min={options.knowledgeFrom}
        max={options.knowledgeUntil}
        name="validFrom"
      />
      {scheme !== undefined && (
        <section className="stack-sm" aria-labelledby="start-defaults">
          <h2 id="start-defaults" className="h3">
            {t('start.defaults.title')}
          </h2>
          <p className="muted">{t('start.defaults.lead')}</p>
          <DefaultsList scheme={scheme} />
        </section>
      )}
      <Alert kind="warn" live={false}>{t('start.irreversible')}</Alert>
      <div>
        <button type="submit" className="btn btn-primary" disabled={mutation.isPending || scheme === undefined}>
          {t('start.submit')}
        </button>
      </div>
    </form>
  );
}

/** Last step of the first set-up: the VAT scheme, the start date, the chart of accounts. Shown until a tax profile exists. */
export function OrganizationStartPage({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const options = useCommandQuery('tax_profile.options', {}, { staleTime: 5 * 60_000 });
  return (
    <AuthPage title={t('start.title')} lead={t('start.lead')}>
      <div className="stack-lg">
        <SetupProgress current="organization" />
        {options.isError && <ErrorNotice error={options.error} />}
        {options.isPending && <p role="status">{t('common.loading')}</p>}
        {options.data !== undefined && <StartForm options={options.data} onDone={onDone} />}
      </div>
    </AuthPage>
  );
}

export const taxProfilesQuery = () => commandQuery('tax_profile.list', {}, 5 * 60_000);
