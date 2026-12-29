import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState, type FormEvent } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { YAXI_ARCHIVES_KEY, yaxiArchivesApi } from '../../api/yaxiArchives';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { PasswordField, TextField } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { SettingsBreadcrumb } from '../../ui/SettingsBreadcrumb';
import { sizeLabel } from '../settings/backupModel';
import { useRefreshBank } from './bankQueries';
import { ErsteConnectSection } from './ErsteConnectSection';
import type { KeyBackTarget } from './connectionModel';
import styles from './Bank.module.css';

type KeyState = CommandOutput<'bank_fetch_key.get'>;

/** The key id and the secret. The secret field is never prefilled; saving makes one check call at the provider. */
function KeyForm({ replacing, onDone, onCancel }: { replacing: boolean; onDone: () => void; onCancel?: () => void }) {
  const { t } = useI18n();
  const refresh = useRefreshBank();
  const [keyId, setKeyId] = useState('');
  const [secret, setSecret] = useState('');
  const [showMissing, setShowMissing] = useState(false);
  const save = useMutation({
    mutationFn: (input: { keyId: string; secret: string }) => callCommand('bank_fetch_key.set', input),
    onSuccess: async () => {
      setSecret('');
      await refresh();
      onDone();
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowMissing(true);
    if (keyId.trim() === '' || secret.trim() === '' || save.isPending) return;
    save.mutate({ keyId: keyId.trim(), secret: secret.trim() });
  };
  return (
    <form className="stack" onSubmit={submit} noValidate data-testid="bank-key-form">
      <h4 className="h3">{replacing ? t('bankKey.form.title.replace') : t('bankKey.form.title.new')}</h4>
      <TextField label={t('bankKey.form.keyId')} value={keyId} onChange={(event) => setKeyId(event.target.value)} error={showMissing && keyId.trim() === '' ? t('form.required') : undefined} required autoComplete="off" spellCheck={false} name="bank-key-id" />
      <PasswordField
        label={t('bankKey.form.secret')}
        hint={t('bankKey.form.secret.hint')}
        value={secret}
        onChange={(event) => setSecret(event.target.value)}
        error={showMissing && secret.trim() === '' ? t('form.required') : undefined}
        required
        autoComplete="new-password"
        name="bank-key-secret"
      />
      <p className="muted">{t('bankKey.form.checkNote')}</p>
      {save.error !== null && <ErrorNotice error={save.error} />}
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={save.isPending} aria-busy={save.isPending} data-testid="bank-key-save">
          {save.isPending ? t('bankKey.form.saving') : t('bankKey.form.save')}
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

/** Dialog "Schlüssel entfernen?": the connections stay, the fetch pauses. */
function RemoveDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const titleId = useId();
  const refresh = useRefreshBank();
  const remove = useMutation({
    mutationFn: () => callCommand('bank_fetch_key.remove', {}),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  return (
    <Dialog open={open} onClose={onClose} labelledBy={titleId}>
      <div className="stack" data-testid="bank-key-remove-dialog">
        <h2 id={titleId}>{t('bankKey.remove.title')}</h2>
        <p>{t('bankKey.remove.body')}</p>
        {remove.error !== null && <ErrorNotice error={remove.error} />}
        <div className="cluster">
          <button type="button" className="btn btn-danger" disabled={remove.isPending} onClick={() => !remove.isPending && remove.mutate()} data-testid="bank-key-remove-confirm">
            {t('bankKey.remove.confirm')}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function About() {
  const { t } = useI18n();
  return (
    <section className="card stack-sm" aria-labelledby="bank-key-about">
      <h3 id="bank-key-about" className="h3">
        {t('bankKey.about.title')}
      </h3>
      <ul className="stack-sm">
        <li>{t('bankKey.about.passes')}</li>
        <li>{t('bankKey.about.account')}</li>
        <li>{t('bankKey.about.scope')}</li>
        <li>{t('bankKey.about.privacy')}</li>
        <li>{t('bankKey.about.free')}</li>
      </ul>
    </section>
  );
}

function KeyCard({ state, canWrite }: { state: KeyState; canWrite: boolean }) {
  const { t, dateTime } = useI18n();
  const [replacing, setReplacing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [saved, setSaved] = useState(false);
  return (
    <section className="card stack" aria-labelledby="bank-key-status" data-testid="bank-key-card">
      <h3 id="bank-key-status" className="h3">
        {t('bankKey.status.title')}
      </h3>
      {state.configured ? (
        <>
          <dl className={styles['facts']}data-testid="bank-key-facts">
            <dt>{t('bankKey.keyId')}</dt>
            <dd data-testid="bank-key-id">{state.keyId}</dd>
            <dt>{t('bankKey.secret')}</dt>
            <dd>{t('bankKey.secret.stored')}</dd>
            {state.setAt !== null && (
              <>
                <dt>{t('bankKey.setAt')}</dt>
                <dd>{dateTime(state.setAt)}</dd>
              </>
            )}
          </dl>
          {saved && !replacing && (
            <Alert kind="ok">
              <span data-testid="bank-key-saved">{t('bankKey.form.saved')}</span>
            </Alert>
          )}
          {canWrite && !replacing && (
            <div className="cluster">
              <button type="button" className="btn" onClick={() => { setSaved(false); setReplacing(true); }} data-testid="bank-key-replace">
                {t('bankKey.replace')}
              </button>
              <button type="button" className="btn" onClick={() => setRemoving(true)} data-testid="bank-key-remove">
                {t('bankKey.remove')}
              </button>
            </div>
          )}
          {canWrite && replacing && (
            <KeyForm
              replacing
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
          <p data-testid="bank-key-none">{t('bankKey.none')}</p>
          {canWrite ? <KeyForm replacing={false} onDone={() => setSaved(true)} /> : <p className="muted">{t('bankKey.noPermission')}</p>}
        </>
      )}
      <RemoveDialog open={removing} onClose={() => setRemoving(false)} />
    </section>
  );
}

/**
 * The diagnostic archives of failed calls (ADR-0032, section 5): the person downloads one and sends it to YAXI's support themselves. Nothing is shown
 * where the server keeps none, or while there is neither a key nor an archive.
 */
function ArchivesCard({ configured }: { configured: boolean }) {
  const { t, dateTime, locale } = useI18n();
  const query = useQuery({ queryKey: YAXI_ARCHIVES_KEY, queryFn: ({ signal }) => yaxiArchivesApi.list(signal), staleTime: 0 });
  if (query.isError) return <ErrorNotice error={query.error} />;
  if (query.data === undefined || !query.data.available) return null;
  const { archives } = query.data;
  if (archives.length === 0 && !configured) return null;
  return (
    <section className="card stack" aria-labelledby="bank-archives" data-testid="yaxi-archives">
      <h3 id="bank-archives" className="h3">
        {t('bankKey.archives.title')}
      </h3>
      {archives.length === 0 ? (
        <p className="muted" data-testid="yaxi-archives-none">
          {t('bankKey.archives.none')}
        </p>
      ) : (
        <>
          <p>{t('bankKey.archives.lead')}</p>
          <p className="muted">{t('bankKey.archives.privacy')}</p>
          <ul className={styles['archives']} aria-labelledby="bank-archives">
            {archives.map((archive) => (
              <li key={archive.name} className={styles['archive']} data-testid="yaxi-archive">
                <span>
                  <strong>{dateTime(archive.keptAt)}</strong> <span className="muted">· {sizeLabel(archive.sizeBytes, locale)}</span>
                </span>
                <a className="btn btn-sm" href={yaxiArchivesApi.downloadUrl(archive.name)} download={archive.name} aria-label={t('bankKey.archives.downloadLabel', { date: dateTime(archive.keptAt) })}>
                  {t('bankKey.archives.download')}
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/**
 * "Bankabruf": the two ways to fetch from the bank, one or both (ADR-0077): the key of the organization's own YAXI account
 * (ADR-0032, section 1) and its credentials of Erste Connect. People only; no secret is ever shown.
 */
export function BankFetchKeyPage({ back }: { back?: KeyBackTarget | undefined }) {
  const { t } = useI18n();
  const canWrite = useCan('bank_fetch_key:write');
  const state = useQuery(commandQuery('bank_fetch_key.get', {}, 0));
  return (
    <>
      <SettingsBreadcrumb current={t('bankKey.title')} />
      <PageHeader
        title={t('bankKey.title')}
        lead={t('bankKey.lead')}
        actions={
          <>
            {back === 'import' && (
              <Link to="/settings/import" search={{ step: 'run' }} className="btn btn-sm" data-testid="bank-key-back-to">
                {t('bankKey.backTo.import')}
              </Link>
            )}
            {back === 'bank-accounts' && (
              <Link to="/settings/bank-accounts" className="btn btn-sm" data-testid="bank-key-back-to">
                {t('bankKey.backTo.bank-accounts')}
              </Link>
            )}
          </>
        }
      />
      {state.isError && <ErrorNotice error={state.error} />}
      {state.data === undefined && !state.isError && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      <div className="stack-lg">
        {state.data !== undefined && (
          <section className="stack" aria-labelledby="bank-yaxi" data-testid="bank-yaxi-section">
            <h2 id="bank-yaxi">YAXI</h2>
            {state.data.environment === 'integration' && (
              <Alert kind="warn" live={false}>
                <span data-testid="bank-key-integration">{t('bankKey.env.integration')}</span>
              </Alert>
            )}
            <About />
            <KeyCard state={state.data} canWrite={canWrite} />
            {canWrite && <ArchivesCard configured={state.data.configured} />}
          </section>
        )}
        <ErsteConnectSection canWrite={canWrite} />
      </div>
    </>
  );
}
