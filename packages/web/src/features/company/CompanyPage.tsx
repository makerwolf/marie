import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { uploadLogo } from '../../api/files';
import { commandQuery, useCan, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { Field, TextField } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { SettingsBreadcrumb } from '../../ui/SettingsBreadcrumb';
import { IdentifierHint } from '../contacts/IdentifierHint';
import { COUNTRIES, countryName, localized } from '../contacts/model';
import { useDebounced } from '../receipts/useDebounced';
import { CompanyFromOldSystem, type Taken, type TakeableField } from './CompanyFromOldSystem';
import { InvoicePolicySection } from './InvoicePolicySection';

type Profile = NonNullable<CommandOutput<'organization_profile.get'>['current']>;
type Sequence = CommandOutput<'number_sequence.list'>['sequences'][number];

const FIELDS = ['legalName', 'addressLine1', 'addressLine2', 'postalCode', 'city', 'country', 'vatId', 'taxNumber', 'email', 'phone', 'web', 'bankAccountHolder', 'iban', 'bic', 'companyRegisterNumber', 'invoiceFooterText', 'defaultPaymentDays', 'defaultIncomeAccountId', 'invoiceContactName'] as const;
type FieldName = (typeof FIELDS)[number];
type Form = Record<FieldName, string>;

function formOf(profile: Profile | null | undefined, country: string): Form {
  const form = {} as Form;
  for (const name of FIELDS) {
    const value = profile?.[name];
    form[name] = value === null || value === undefined ? '' : String(value);
  }
  if (form.country === '') form.country = country;
  return form;
}

const orNull = (text: string): string | null => (text.trim() === '' ? null : text.trim());

function ProfileForm() {
  const { t, locale } = useI18n();
  const session = useSession();
  const canWrite = useCan('invoices:write');
  const client = useQueryClient();
  const profile = useQuery(commandQuery('organization_profile.get', {}, 10_000));
  const accounts = useQuery(commandQuery('account.list', { activeOnly: true }, 5 * 60_000));
  const [form, setForm] = useState<Form | undefined>(undefined);
  const [saved, setSaved] = useState(false);
  // The payment code "Zahlen mit Code" (ADR-0039): undefined until the person changes it, then it follows the stored setting.
  const [scanToPayChoice, setScanToPayChoice] = useState<boolean | undefined>(undefined);
  // The owner's private IBANs (ADR-0040): undefined until the person changes the list, then the rows as typed.
  const [privateRows, setPrivateRows] = useState<readonly string[] | undefined>(undefined);
  const [showMissing, setShowMissing] = useState(false);
  // Fields filled from the old system that are not saved yet; the mark stays until the form is saved.
  const [taken, setTaken] = useState<ReadonlySet<TakeableField>>(new Set());
  useEffect(() => {
    if (profile.data !== undefined && form === undefined) setForm(formOf(profile.data.current, session.organization.country));
  }, [profile.data, form, session.organization.country]);

  const save = useMutation({
    mutationFn: (state: Form) =>
      callCommand('organization_profile.set', {
        legalName: state.legalName.trim(),
        addressLine1: state.addressLine1.trim(),
        addressLine2: orNull(state.addressLine2),
        postalCode: state.postalCode.trim(),
        city: state.city.trim(),
        country: state.country,
        vatId: orNull(state.vatId),
        taxNumber: orNull(state.taxNumber),
        email: orNull(state.email),
        phone: orNull(state.phone),
        web: orNull(state.web),
        bankAccountHolder: orNull(state.bankAccountHolder),
        iban: orNull(state.iban),
        bic: orNull(state.bic),
        companyRegisterNumber: orNull(state.companyRegisterNumber),
        invoiceFooterText: orNull(state.invoiceFooterText),
        defaultPaymentDays: state.defaultPaymentDays.trim() === '' ? null : Number(state.defaultPaymentDays),
        defaultIncomeAccountId: orNull(state.defaultIncomeAccountId),
        invoiceContactName: orNull(state.invoiceContactName),
        // The logo has its own section; saving the form keeps the one that is set now.
        logoFileId: profile.data?.current?.logoFileId ?? null,
        privateIbans: (privateRows ?? profile.data?.current?.privateIbans ?? []).map((row) => row.trim()).filter((row) => row !== ''),
        scanToPay: orNull(state.iban) !== null && (scanToPayChoice ?? profile.data?.current?.scanToPay === true),
      }),
    onSuccess: async () => {
      setSaved(true);
      setScanToPayChoice(undefined);
      setPrivateRows(undefined);
      setTaken(new Set());
      await client.invalidateQueries({ queryKey: ['command', 'organization_profile.get'] });
    },
  });

  if (profile.isError) return <ErrorNotice error={profile.error} />;
  if (profile.data === undefined || form === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const set = (name: FieldName, value: string): void => {
    setSaved(false);
    setForm((current) => (current === undefined ? current : { ...current, [name]: value }));
  };
  const take = (values: Taken): void => {
    setSaved(false);
    setForm((current) => (current === undefined ? current : { ...current, ...values }));
    setTaken((current) => new Set([...current, ...(Object.keys(values) as TakeableField[])]));
  };
  const marked = (name: TakeableField, base?: ReactNode): ReactNode =>
    taken.has(name) ? (
      <>
        <strong data-testid={`taken-${name}`}>{t('company.fromOld.marked')}</strong>
        {base !== undefined && base !== null && <> {base}</>}
      </>
    ) : (
      base
    );
  const required = (name: FieldName): string | undefined => (showMissing && form[name].trim() === '' ? t('form.required') : undefined);
  const daysOk = form.defaultPaymentDays.trim() === '' || (/^\d{1,3}$/u.test(form.defaultPaymentDays.trim()) && Number(form.defaultPaymentDays) <= 365);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowMissing(true);
    if (['legalName', 'addressLine1', 'postalCode', 'city'].some((name) => form[name as FieldName].trim() === '') || !daysOk) return;
    save.mutate(form);
  };
  const hasIban = form.iban.trim() !== '';
  const scanToPayOn = scanToPayChoice ?? profile.data.current?.scanToPay === true;
  const privateIbanRows = privateRows ?? profile.data.current?.privateIbans ?? [];
  const changePrivateRows = (rows: readonly string[]): void => {
    setSaved(false);
    setPrivateRows(rows);
  };
  const incomeAccounts = (accounts.data?.accounts ?? []).filter((account) => account.kind === 'income');
  const missing = profile.data.missing;

  return (
    <>
    <CompanyFromOldSystem
      values={{ legalName: form.legalName, addressLine1: form.addressLine1, postalCode: form.postalCode, city: form.city, vatId: form.vatId, taxNumber: form.taxNumber, companyRegisterNumber: form.companyRegisterNumber, email: form.email, phone: form.phone, web: form.web, iban: form.iban, bic: form.bic, defaultPaymentDays: form.defaultPaymentDays, invoiceFooterText: form.invoiceFooterText }}
      onTake={take}
    />
    <form className="stack" onSubmit={submit} noValidate data-testid="company-form">
      <Alert kind="info" live={false} title={t('company.printed.title')}>
        <span>{t('company.printed.body')}</span>
      </Alert>
      {profile.data.current === null && <Alert kind="warn" live={false}><span>{t('company.missing.none')}</span></Alert>}
      {profile.data.current !== null && missing.length > 0 && (
        <Alert kind="warn" live={false} title={t('company.missing.title')}>
          <span>{missing.join(', ')}</span>
        </Alert>
      )}
      {save.error !== null && <ErrorNotice error={save.error} />}
      <fieldset className="stack" id="company-identity">
        <legend>{t('company.group.identity')}</legend>
        <TextField label={t('company.legalName')} hint={marked('legalName')} value={form.legalName} onChange={(event) => set('legalName', event.target.value)} error={required('legalName')} required autoComplete="organization" disabled={!canWrite} />
        <TextField label={t('contact.address1')} hint={marked('addressLine1')} value={form.addressLine1} onChange={(event) => set('addressLine1', event.target.value)} error={required('addressLine1')} required autoComplete="address-line1" disabled={!canWrite} />
        <TextField label={t('contact.address2')} value={form.addressLine2} onChange={(event) => set('addressLine2', event.target.value)} autoComplete="address-line2" disabled={!canWrite} />
        <div className="cluster">
          <TextField label={t('contact.postalCode')} hint={marked('postalCode')} value={form.postalCode} onChange={(event) => set('postalCode', event.target.value)} error={required('postalCode')} required autoComplete="postal-code" disabled={!canWrite} />
          <TextField label={t('contact.city')} hint={marked('city')} value={form.city} onChange={(event) => set('city', event.target.value)} error={required('city')} required autoComplete="address-level2" disabled={!canWrite} />
        </div>
        <Field label={t('contact.country')}>
          {(aria) => (
            <select className="select" {...aria} value={form.country} onChange={(event) => set('country', event.target.value)} disabled={!canWrite}>
              {!COUNTRIES.includes(form.country) && <option value={form.country}>{countryName(form.country, locale)}</option>}
              {COUNTRIES.map((code) => (
                <option key={code} value={code}>
                  {countryName(code, locale)}
                </option>
              ))}
            </select>
          )}
        </Field>
      </fieldset>
      <fieldset className="stack">
        <legend>{t('company.group.tax')}</legend>
        <TextField label={t('company.vatId')} value={form.vatId} onChange={(event) => set('vatId', event.target.value)} hint={marked('vatId', <IdentifierHint kind="vat_id" value={form.vatId} country={form.country} />)} spellCheck={false} autoComplete="off" disabled={!canWrite} />
        <TextField label={t('company.taxNumber')} value={form.taxNumber} onChange={(event) => set('taxNumber', event.target.value)} hint={marked('taxNumber', <IdentifierHint kind="tax_number" value={form.taxNumber} country={form.country} />)} spellCheck={false} autoComplete="off" disabled={!canWrite} />
        <p className="hint">{t('company.identifiers.note')}</p>
        <TextField label={t('company.register')} hint={marked('companyRegisterNumber')} value={form.companyRegisterNumber} onChange={(event) => set('companyRegisterNumber', event.target.value)} autoComplete="off" disabled={!canWrite} />
      </fieldset>
      <fieldset className="stack">
        <legend>{t('company.group.contact')}</legend>
        <TextField label={t('company.invoiceContact')} hint={t('company.invoiceContact.hint')} value={form.invoiceContactName} onChange={(event) => set('invoiceContactName', event.target.value)} autoComplete="off" maxLength={200} disabled={!canWrite} />
        <TextField label={t('contact.email')} hint={marked('email')} type="email" value={form.email} onChange={(event) => set('email', event.target.value)} autoComplete="email" disabled={!canWrite} />
        <TextField label={t('contact.phone')} hint={marked('phone')} type="tel" value={form.phone} onChange={(event) => set('phone', event.target.value)} autoComplete="tel" disabled={!canWrite} />
        <TextField label={t('company.web')} hint={marked('web')} value={form.web} onChange={(event) => set('web', event.target.value)} autoComplete="url" disabled={!canWrite} />
      </fieldset>
      <fieldset className="stack">
        <legend>{t('company.group.bank')}</legend>
        <TextField label={t('company.bankHolder')} value={form.bankAccountHolder} onChange={(event) => set('bankAccountHolder', event.target.value)} autoComplete="off" disabled={!canWrite} />
        <TextField label={t('company.iban')} hint={marked('iban')} value={form.iban} onChange={(event) => set('iban', event.target.value)} spellCheck={false} autoComplete="off" disabled={!canWrite} />
        <TextField label={t('company.bic')} hint={marked('bic')} value={form.bic} onChange={(event) => set('bic', event.target.value)} spellCheck={false} autoComplete="off" disabled={!canWrite} />
      </fieldset>
      <fieldset className="stack">
        <legend>{t('company.group.invoices')}</legend>
        <TextField label={t('company.paymentDays')} inputMode="numeric" value={form.defaultPaymentDays} onChange={(event) => set('defaultPaymentDays', event.target.value)} error={daysOk ? undefined : t('contact.paymentDays.invalid')} hint={marked('defaultPaymentDays', t('company.paymentDays.hint'))} autoComplete="off" disabled={!canWrite} />
        <Field label={t('company.incomeAccount')} hint={t('company.incomeAccount.hint')}>
          {(aria) => (
            <select className="select" {...aria} value={form.defaultIncomeAccountId} onChange={(event) => set('defaultIncomeAccountId', event.target.value)} disabled={!canWrite}>
              <option value="">{t('company.incomeAccount.default')}</option>
              {incomeAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <label className="check">
          <input
            type="checkbox"
            checked={hasIban && scanToPayOn}
            disabled={!canWrite || !hasIban}
            aria-describedby="company-scanToPay-hint"
            onChange={(event) => {
              setSaved(false);
              setScanToPayChoice(event.target.checked);
            }}
            data-testid="company-scan-to-pay"
          />
          <span>{t('company.scanToPay')}</span>
        </label>
        <p className="hint" id="company-scanToPay-hint">
          {hasIban ? t('company.scanToPay.hint') : t('company.scanToPay.noIban')}
        </p>
        <Field label={t('company.footer')} hint={marked('invoiceFooterText', t('company.footer.hint'))}>
          {(aria) => <textarea className="input" rows={3} {...aria} value={form.invoiceFooterText} onChange={(event) => set('invoiceFooterText', event.target.value)} maxLength={500} disabled={!canWrite} />}
        </Field>
      </fieldset>
      <fieldset className="stack" data-testid="company-private-ibans">
        <legend>{t('company.privateIbans')}</legend>
        <p className="hint">{t('company.privateIbans.hint')}</p>
        {privateIbanRows.map((row, index) => (
          <div className="cluster" key={index}>
            <TextField
              label={t('company.privateIbans.row', { n: index + 1 })}
              value={row}
              onChange={(event) => changePrivateRows(privateIbanRows.map((value, at) => (at === index ? event.target.value : value)))}
              spellCheck={false}
              autoComplete="off"
              disabled={!canWrite}
            />
            {canWrite && (
              <button type="button" className="btn btn-sm" onClick={() => changePrivateRows(privateIbanRows.filter((_, at) => at !== index))}>
                {t('company.privateIbans.remove')}
              </button>
            )}
          </div>
        ))}
        {canWrite && privateIbanRows.length < 10 && (
          <div>
            <button type="button" className="btn btn-sm" onClick={() => changePrivateRows([...privateIbanRows, ''])} data-testid="company-private-iban-add">
              {t('company.privateIbans.add')}
            </button>
          </div>
        )}
      </fieldset>
      {canWrite && (
        <div className="cluster">
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            {t('common.save')}
          </button>
          {saved && <span role="status">{t('company.saved')}</span>}
        </div>
      )}
      {save.data !== undefined && save.data.hints.length > 0 && (
        <ul className="stack-sm" data-testid="company-hints">
          {save.data.hints.map((hint) => (
            <li key={hint.path}>{localized(hint.message, locale)}</li>
          ))}
        </ul>
      )}
    </form>
    </>
  );
}

/** The logo printed top left on new documents. Setting or removing it is a new version of the company data, like any change. */
function LogoSection() {
  const { t } = useI18n();
  const canWrite = useCan('invoices:write');
  const client = useQueryClient();
  const inputId = useId();
  const profile = useQuery(commandQuery('organization_profile.get', {}, 10_000));
  const change = useMutation({
    mutationFn: async (file: File | null) => {
      const current = profile.data?.current;
      if (current === null || current === undefined) throw new Error('no profile');
      const logoFileId = file === null ? null : await uploadLogo(file);
      const { id: _id, validFrom: _validFrom, createdBy: _createdBy, ...fields } = current;
      return callCommand('organization_profile.set', { ...fields, logoFileId });
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['command', 'organization_profile.get'] });
    },
  });
  if (profile.isError) return <ErrorNotice error={profile.error} />;
  if (profile.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const current = profile.data.current;
  const logoFileId = current?.logoFileId ?? null;
  return (
    <div className="stack">
      <p className="muted">{t('company.logo.lead')}</p>
      {change.error !== null && <ErrorNotice error={change.error} />}
      {current === null && <p>{t('company.logo.needsProfile')}</p>}
      {logoFileId !== null && <img src={`/api/organization/logo/${encodeURIComponent(logoFileId)}`} alt={t('company.logo.alt')} data-testid="company-logo" style={{ maxWidth: '60mm', maxHeight: '20mm' }} />}
      {logoFileId === null && current !== null && <p data-testid="company-logo-none">{t('company.logo.none')}</p>}
      {canWrite && current !== null && (
        <div className="cluster">
          <label htmlFor={inputId}>{t('company.logo.upload')}</label>
          <input
            id={inputId}
            type="file"
            accept="image/png,image/jpeg"
            disabled={change.isPending}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file !== undefined) change.mutate(file);
            }}
          />
          {logoFileId !== null && (
            <button type="button" className="btn" disabled={change.isPending} onClick={() => change.mutate(null)}>
              {t('company.logo.remove')}
            </button>
          )}
        </div>
      )}
      <p className="hint">{t('company.logo.hint')}</p>
    </div>
  );
}

function SequenceEditor({ sequence, onClose }: { sequence: Sequence; onClose: () => void }) {
  const { t, locale } = useI18n();
  const client = useQueryClient();
  const titleId = useId();
  const [pattern, setPattern] = useState(sequence.pattern);
  const [reset, setReset] = useState<'never' | 'yearly'>(sequence.reset);
  const [nextText, setNextText] = useState(String(sequence.nextValue));
  const next = /^\d{1,9}$/u.test(nextText.trim()) ? Number(nextText.trim()) : undefined;
  const settled = useDebounced({ pattern, reset, next }, 350);
  const preview = useQuery({
    ...commandQuery('number_sequence.preview', { scope: sequence.scope, pattern: settled.pattern, reset: settled.reset, nextValue: settled.next ?? 1 }, 0),
    enabled: settled.next !== undefined && settled.pattern.length >= 3,
  });
  const save = useMutation({
    mutationFn: () => callCommand('number_sequence.set', { scope: sequence.scope, pattern, reset, nextValue: next ?? 1 }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['command', 'number_sequence.list'] });
      onClose();
    },
  });
  const unsettled = settled.pattern !== pattern || settled.reset !== reset || settled.next !== next;
  return (
    <Dialog
      open
      onClose={onClose}
      labelledBy={titleId}
      wide
      footer={
        <div className="cluster">
          <button type="button" className="btn btn-primary" disabled={save.isPending || next === undefined || unsettled || preview.data?.valid !== true} onClick={() => save.mutate()}>
            {t('sequence.save')}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      }
    >
      <div className="stack">
        <h2 id={titleId}>{t('sequence.edit', { scope: t(`sequence.scope.${sequence.scope}`) })}</h2>
        {preview.data !== undefined && (
          <Alert kind="warn" live={false} title={t('sequence.warning.title')}>
            <span data-testid="sequence-warning">{localized(preview.data.warning, locale)}</span>
          </Alert>
        )}
        {save.error !== null && <ErrorNotice error={save.error} />}
        <TextField label={t('sequence.pattern')} value={pattern} onChange={(event) => setPattern(event.target.value)} hint={t('sequence.pattern.hint')} spellCheck={false} autoComplete="off" />
        <fieldset>
          <legend>{t('sequence.reset')}</legend>
          <div className="stack-sm">
            {(['yearly', 'never'] as const).map((value) => (
              <label key={value} className="choice">
                <input type="radio" name="sequence-reset" checked={reset === value} onChange={() => setReset(value)} />
                <span>{t(`sequence.reset.${value}`)}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <TextField label={t('sequence.next')} inputMode="numeric" value={nextText} onChange={(event) => setNextText(event.target.value)} error={next === undefined ? t('sequence.next.invalid') : undefined} hint={t('sequence.next.hint')} autoComplete="off" />
        <p aria-live="polite" data-testid="sequence-example">
          {preview.data?.valid === true && !unsettled ? (
            <>
              {t('sequence.example')} <strong className="mono">{preview.data.example}</strong>
            </>
          ) : preview.data?.valid === false && !unsettled ? (
            <span className="field-error">{preview.data.problem === null ? '' : localized(preview.data.problem, locale)}</span>
          ) : (
            <span className="muted">{t('common.loading')}</span>
          )}
        </p>
      </div>
    </Dialog>
  );
}

function Sequences() {
  const { t } = useI18n();
  const canIssue = useCan('invoices:issue');
  const list = useQuery(commandQuery('number_sequence.list', {}, 10_000));
  const [editing, setEditing] = useState<Sequence | undefined>(undefined);
  if (list.isError) return <ErrorNotice error={list.error} />;
  if (list.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  // A series that has no row yet is shown with its default: it is created with the first document of its kind.
  const rows = (['invoice', 'estimate', 'cancellation'] as const).map((scope) => ({ scope, sequence: list.data.sequences.find((sequence) => sequence.scope === scope), fallback: list.data.defaults[scope] }));
  return (
    <div className="stack">
      <p className="muted">{t('sequence.lead')}</p>
      <ul className="stack" data-testid="sequences">
        {rows.map(({ scope, sequence, fallback }) => (
          <li key={scope} className="card stack-sm" data-scope={scope}>
            <h3 className="h3">{t(`sequence.scope.${scope}`)}</h3>
            <p>
              {t('sequence.pattern')}: <code className="mono">{sequence?.pattern ?? fallback?.pattern}</code> · {t(`sequence.reset.${sequence?.reset ?? fallback?.reset ?? 'yearly'}`)}
            </p>
            <p>
              {sequence === undefined ? t('sequence.notStarted') : t('sequence.nextIs', { example: sequence.example ?? '–' })}
            </p>
            {canIssue && (
              <div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setEditing(sequence ?? { id: '', scope, pattern: fallback?.pattern ?? '{YYYY}-{seq:4}', nextValue: 1, reset: fallback?.reset ?? 'yearly', lastYear: null, example: null })}
                >
                  {t('sequence.change')}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {editing !== undefined && <SequenceEditor sequence={editing} onClose={() => setEditing(undefined)} />}
    </div>
  );
}

export function CompanyPage() {
  const { t } = useI18n();
  return (
    <>
      <SettingsBreadcrumb current={t('company.title')} />
      <PageHeader title={t('company.title')} lead={t('company.lead')} />
      <div className="stack-lg">
        <section className="card" aria-labelledby="company-profile">
          <h2 id="company-profile" className="h3">
            {t('company.profile')}
          </h2>
          <ProfileForm />
        </section>
        <section className="card stack" aria-labelledby="company-logo">
          <h2 id="company-logo" className="h3">
            {t('company.logo.title')}
          </h2>
          <LogoSection />
        </section>
        <section className="card stack" aria-labelledby="company-sequences">
          <h2 id="company-sequences" className="h3">
            {t('sequence.title')}
          </h2>
          <Sequences />
        </section>
        <InvoicePolicySection />
        <p>
          <Link to="/settings/access-log">{t('accessLog.link')}</Link>
        </p>
      </div>
    </>
  );
}
