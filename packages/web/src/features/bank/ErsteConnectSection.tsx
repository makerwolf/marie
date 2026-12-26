import { useMutation, useQuery } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { PasswordField, TextField } from '../../ui/Field';
import { useRefreshBank } from './bankQueries';
import { certificateState, PEM_KINDS, PEM_MAX_CHARACTERS, todayIso, type ErsteConnectState } from './connectionModel';
import styles from './Bank.module.css';

type Environment = 'sandbox' | 'production';
type PemError = 'noBegin' | 'tooLong' | 'unreadable';

/** A certificate or a private key as the form holds it: its text is never shown, only where it came from. */
interface PemValue {
  readonly text: string;
  readonly fileName: string | null;
  readonly error: PemError | undefined;
}
const EMPTY: PemValue = { text: '', fileName: null, error: undefined };

function pemValue(kind: keyof typeof PEM_KINDS, text: string, fileName: string | null): PemValue {
  const error: PemError | undefined = text.length > PEM_MAX_CHARACTERS ? 'tooLong' : PEM_KINDS[kind].test(text) ? undefined : 'noBegin';
  return { text: error === undefined ? text : '', fileName: error === undefined ? fileName : null, error };
}

/**
 * One PEM text, from a file read in the browser or pasted. The box to paste into stays empty: a private key must not stand on
 * the screen. Typing into it does nothing; only a text that arrives in one piece is taken.
 */
function PemInput({ kind, value, onChange, missing }: { kind: keyof typeof PEM_KINDS; value: PemValue; onChange: (value: PemValue) => void; missing: boolean }) {
  const { t } = useI18n();
  const id = useId();
  const name = t(`bankErste.${kind}`);
  const error = value.error === 'noBegin' ? t(`bankErste.form.error.noBegin.${kind}`) : value.error !== undefined ? t(`bankErste.form.error.${value.error}`) : missing && value.text === '' ? t('form.required') : undefined;
  const describedBy = error === undefined ? undefined : `${id}-error`;
  const read = async (file: File): Promise<void> => {
    // A character takes at most four bytes: a larger file is too long whatever it holds, and is not read.
    if (file.size > PEM_MAX_CHARACTERS * 4) {
      onChange({ ...EMPTY, error: 'tooLong' });
      return;
    }
    try {
      onChange(pemValue(kind, await file.text(), file.name));
    } catch {
      onChange({ ...EMPTY, error: 'unreadable' });
    }
  };
  return (
    <fieldset className="stack-sm" data-testid={`erste-${kind}`}>
      <legend>{name}</legend>
      <div className="field">
        <label htmlFor={`${id}-file`}>{t('bankErste.form.file', { name })}</label>
        <input
          id={`${id}-file`}
          className="input"
          type="file"
          accept=".pem,.crt,.key"
          aria-describedby={describedBy}
          aria-invalid={error === undefined ? undefined : true}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file !== undefined) void read(file);
          }}
        />
      </div>
      <div className="field">
        <label htmlFor={`${id}-paste`}>{t('bankErste.form.paste', { name })}</label>
        <textarea
          id={`${id}-paste`}
          className="input"
          rows={2}
          value=""
          autoComplete="off"
          spellCheck={false}
          aria-describedby={[`${id}-hint`, describedBy].filter(Boolean).join(' ')}
          onChange={(event) => {
            if (event.target.value.length > 1) onChange(pemValue(kind, event.target.value, null));
          }}
        />
        <div className="hint" id={`${id}-hint`}>
          {t('bankErste.form.paste.hint')}
        </div>
      </div>
      <div role="status" aria-live="polite">
        {value.text !== '' && <p data-testid={`erste-${kind}-taken`}>{value.fileName === null ? t('bankErste.form.pasted') : t('bankErste.form.chosenFile', { file: value.fileName })}</p>}
      </div>
      {value.text !== '' && (
        <div className="cluster">
          <button type="button" className="btn btn-sm" onClick={() => onChange(EMPTY)}>
            {t('bankErste.form.clear', { name })}
          </button>
        </div>
      )}
      {error !== undefined && (
        <div className="field-error" id={`${id}-error`} role="alert">
          {error}
        </div>
      )}
    </fieldset>
  );
}

/** The credentials of Erste Connect. No secret is prefilled; saving signs in at the bank once and stores nothing on failure. */
function CredentialsForm({ stored, onDone, onCancel }: { stored: { environment: Environment | null; clientId: string | null } | undefined; onDone: () => void; onCancel?: () => void }) {
  const { t } = useI18n();
  const refresh = useRefreshBank();
  const id = useId();
  const [environment, setEnvironment] = useState<Environment | null>(stored?.environment ?? null);
  const [clientId, setClientId] = useState(stored?.clientId ?? '');
  const [clientSecret, setClientSecret] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [certificate, setCertificate] = useState<PemValue>(EMPTY);
  const [privateKey, setPrivateKey] = useState<PemValue>(EMPTY);
  const [showMissing, setShowMissing] = useState(false);
  const save = useMutation({
    // The secrets must not stay in the cache of calls.
    gcTime: 0,
    mutationFn: (input: { environment: Environment; clientId: string; clientSecret: string; apiKey: string; certificate: string; privateKey: string }) => callCommand('bank_erste_connect.set', input),
    onSuccess: async () => {
      setClientSecret('');
      setApiKey('');
      setCertificate(EMPTY);
      setPrivateKey(EMPTY);
      save.reset();
      await refresh();
      onDone();
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowMissing(true);
    if (environment === null || [clientId, clientSecret, apiKey].some((text) => text.trim() === '') || certificate.text === '' || privateKey.text === '' || save.isPending) return;
    save.mutate({ environment, clientId: clientId.trim(), clientSecret: clientSecret.trim(), apiKey: apiKey.trim(), certificate: certificate.text, privateKey: privateKey.text });
  };
  const required = (text: string): string | undefined => (showMissing && text.trim() === '' ? t('form.required') : undefined);
  const environmentMissing = showMissing && environment === null;
  return (
    <form className="stack" onSubmit={submit} noValidate data-testid="erste-form">
      <h4 className="h3">{t(stored === undefined ? 'bankErste.form.title.new' : 'bankErste.form.title.replace')}</h4>
      <fieldset className="stack-sm" aria-describedby={environmentMissing ? `${id}-environment` : undefined}>
        <legend>{t('bankErste.environment')}</legend>
        {(['sandbox', 'production'] as const).map((value) => (
          <label key={value} className="check">
            <input type="radio" name={`${id}-environment`} checked={environment === value} onChange={() => setEnvironment(value)} />
            <span>{t(`bankErste.environment.${value}`)}</span>
          </label>
        ))}
        {environmentMissing && (
          <div className="field-error" id={`${id}-environment`} role="alert">
            {t('bankErste.form.environment.missing')}
          </div>
        )}
        {environment === 'sandbox' && <p className="hint">{t('bankErste.sandboxNote')}</p>}
      </fieldset>
      <TextField label={t('bankErste.clientId')} value={clientId} onChange={(event) => setClientId(event.target.value)} error={required(clientId)} required autoComplete="off" spellCheck={false} name="erste-client-id" />
      <PasswordField label={t('bankErste.clientSecret')} hint={t('bankErste.form.secretHint')} value={clientSecret} onChange={(event) => setClientSecret(event.target.value)} error={required(clientSecret)} required autoComplete="new-password" name="erste-client-secret" />
      <PasswordField label={t('bankErste.apiKey')} hint={t('bankErste.form.secretHint')} value={apiKey} onChange={(event) => setApiKey(event.target.value)} error={required(apiKey)} required autoComplete="new-password" name="erste-api-key" />
      <PemInput kind="certificate" value={certificate} onChange={setCertificate} missing={showMissing} />
      <PemInput kind="privateKey" value={privateKey} onChange={setPrivateKey} missing={showMissing} />
      <p className="muted">{t('bankErste.form.checkNote')}</p>
      {save.error !== null && <ErrorNotice error={save.error} />}
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={save.isPending} aria-busy={save.isPending} data-testid="erste-save">
          {save.isPending ? t('bankErste.form.saving') : t('bankErste.form.save')}
        </button>
        {onCancel !== undefined && (
          <button type="button" className="btn" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        )}
      </div>
    </form>
  );
}

function RemoveDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const titleId = useId();
  const refresh = useRefreshBank();
  const remove = useMutation({
    mutationFn: () => callCommand('bank_erste_connect.remove', {}),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  return (
    <Dialog open={open} onClose={onClose} labelledBy={titleId}>
      <div className="stack" data-testid="erste-remove-dialog">
        <h2 id={titleId}>{t('bankErste.remove.title')}</h2>
        <p>{t('bankErste.remove.body')}</p>
        {remove.error !== null && <ErrorNotice error={remove.error} />}
        <div className="cluster">
          <button type="button" className="btn btn-danger" disabled={remove.isPending} onClick={() => !remove.isPending && remove.mutate()} data-testid="erste-remove-confirm">
            {t('bankErste.remove.confirm')}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function CertificateWarning({ until }: { until: string }) {
  const { t } = useI18n();
  const state = certificateState(until, todayIso());
  if (state.kind === 'ok') return null;
  return (
    <Alert kind="warn" live={false}>
      <span data-testid={`erste-certificate-${state.kind}`}>{state.kind === 'over' ? t('bankErste.certificate.over') : t('bankErste.certificate.soon', { days: state.days })}</span>
    </Alert>
  );
}

function CredentialsCard({ state, canWrite }: { state: ErsteConnectState; canWrite: boolean }) {
  const { t, date, dateTime } = useI18n();
  const [replacing, setReplacing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [saved, setSaved] = useState(false);
  return (
    <section className="card stack" aria-labelledby="erste-status" data-testid="erste-card">
      <h3 id="erste-status" className="h3">
        {t('bankErste.status.title')}
      </h3>
      {state.configured ? (
        <>
          <dl className={styles['facts']} data-testid="erste-facts">
            {state.environment !== null && (
              <>
                <dt>{t('bankErste.environment')}</dt>
                <dd>{t(`bankErste.environment.${state.environment}`)}</dd>
              </>
            )}
            <dt>{t('bankErste.clientId')}</dt>
            <dd>{state.clientId}</dd>
            {state.certificateUntil !== null && (
              <>
                <dt>{t('bankErste.certificateUntil')}</dt>
                <dd>{date(state.certificateUntil)}</dd>
              </>
            )}
            {state.setAt !== null && (
              <>
                <dt>{t('bankErste.setAt')}</dt>
                <dd>{dateTime(state.setAt)}</dd>
              </>
            )}
          </dl>
          {state.environment === 'sandbox' && (
            <Alert kind="warn" live={false}>
              <span data-testid="erste-sandbox">{t('bankErste.sandboxNote')}</span>
            </Alert>
          )}
          {state.certificateUntil !== null && <CertificateWarning until={state.certificateUntil} />}
          {saved && !replacing && (
            <Alert kind="ok">
              <span data-testid="erste-saved">{t('bankErste.form.saved')}</span>
            </Alert>
          )}
          {canWrite && !replacing && (
            <div className="cluster">
              <button type="button" className="btn" onClick={() => { setSaved(false); setReplacing(true); }} data-testid="erste-replace">
                {t('bankErste.replace')}
              </button>
              <button type="button" className="btn" onClick={() => setRemoving(true)} data-testid="erste-remove">
                {t('bankErste.remove')}
              </button>
            </div>
          )}
          {canWrite && replacing && (
            <CredentialsForm
              stored={{ environment: state.environment, clientId: state.clientId }}
              onDone={() => {
                setReplacing(false);
                setSaved(true);
              }}
              onCancel={() => setReplacing(false)}
            />
          )}
        </>
      ) : (
        <>
          <p data-testid="erste-none">{t('bankErste.none')}</p>
          {canWrite ? <CredentialsForm stored={undefined} onDone={() => setSaved(true)} /> : <p className="muted">{t('bankErste.noPermission')}</p>}
        </>
      )}
      <RemoveDialog open={removing} onClose={() => setRemoving(false)} />
    </section>
  );
}

/** The section "Erste Connect" of the page "Bankabruf" (ADR-0077); nothing where the installation does not offer it. */
export function ErsteConnectSection({ canWrite }: { canWrite: boolean }) {
  const { t } = useI18n();
  const state = useQuery(commandQuery('bank_erste_connect.get', {}, 0));
  if (state.isError) return <ErrorNotice error={state.error} />;
  if (state.data === undefined || !state.data.available) return null;
  return (
    <section className="stack" aria-labelledby="bank-erste" data-testid="bank-erste-section">
      <h2 id="bank-erste">Erste Connect</h2>
      <section className="card stack-sm" aria-labelledby="erste-about">
        <h3 id="erste-about" className="h3">
          {t('bankErste.about.title')}
        </h3>
        <ul className="stack-sm">
          {(['accounts', 'direct', 'contract', 'interfaces', 'savings', 'ip', 'year'] as const).map((key) => (
            <li key={key}>{t(`bankErste.about.${key}`)}</li>
          ))}
        </ul>
      </section>
      <CredentialsCard state={state.data} canWrite={canWrite} />
    </section>
  );
}
