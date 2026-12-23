import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { callCommand, type CommandInput } from '../../api/client';
import { useI18n } from '../../i18n';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { readStored, writeStored } from '../../lib/storage';
import { ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Field, TextField } from '../../ui/Field';
import { MARIE_STANDARD, useLayoutChoices } from '../layouts/LayoutChoice';
import { IdentifierHint } from './IdentifierHint';
import { COUNTRIES, countryName, type Contact } from './model';

type Input = CommandInput<'contact.create'>;
type Scheme = NonNullable<Input['eInvoiceAddressScheme']>;

/** The schemes the server takes (EN 16931 EAS codes), each with its name in the messages. */
const SCHEMES = { EM: 'contact.eInvoiceScheme.EM', '0204': 'contact.eInvoiceScheme.0204', '9914': 'contact.eInvoiceScheme.9914', '9930': 'contact.eInvoiceScheme.9930', '0088': 'contact.eInvoiceScheme.0088' } as const satisfies Record<Scheme, string>;

interface FormState {
  kind: 'company' | 'person';
  isBusiness: boolean;
  /** The person changed the business flag: it no longer follows the kind. */
  businessTouched: boolean;
  name: string;
  addressLine1: string;
  addressLine2: string;
  postalCode: string;
  city: string;
  country: string;
  vatId: string;
  email: string;
  phone: string;
  paymentDays: string;
  language: '' | 'de-AT' | 'en';
  /** The default layout: '' (the standard), `marie_standard` or a layout id. */
  layoutRef: string;
  isCustomer: boolean;
  isSupplier: boolean;
  consent: boolean;
  consentDate: string;
  notes: string;
  eInvoiceAddress: string;
  eInvoiceAddressScheme: Scheme;
  buyerReference: string;
}

/** What the person chose last for a new contact (only a convenience: the first contact starts as a business). */
export const LAST_KIND_KEY = 'marie.contact.lastKind';

function lastKind(): 'company' | 'person' {
  return readStored(LAST_KIND_KEY) === 'person' ? 'person' : 'company';
}

const blank = (text: string): string | null => (text.trim() === '' ? null : text.trim());

function initialState(contact: Contact | undefined, defaults: { isCustomer: boolean; isSupplier: boolean }): FormState {
  const kind = contact?.kind ?? lastKind();
  return {
    kind,
    isBusiness: contact?.isBusiness ?? kind === 'company',
    businessTouched: contact !== undefined && contact.isBusiness !== (contact.kind === 'company'),
    name: contact?.name ?? '',
    addressLine1: contact?.addressLine1 ?? '',
    addressLine2: contact?.addressLine2 ?? '',
    postalCode: contact?.postalCode ?? '',
    city: contact?.city ?? '',
    country: contact?.country ?? 'AT',
    vatId: contact?.vatId ?? '',
    email: contact?.email ?? '',
    phone: contact?.phone ?? '',
    paymentDays: contact?.defaultPaymentDays === null || contact?.defaultPaymentDays === undefined ? '' : String(contact.defaultPaymentDays),
    language: contact?.defaultLanguage ?? '',
    layoutRef: contact?.defaultLayoutRef ?? '',
    isCustomer: contact?.isCustomer ?? defaults.isCustomer,
    isSupplier: contact?.isSupplier ?? defaults.isSupplier,
    consent: contact?.eInvoiceConsent ?? false,
    consentDate: contact?.eInvoiceConsentDate === null || contact?.eInvoiceConsentDate === undefined ? '' : isoToInput(contact.eInvoiceConsentDate),
    notes: contact?.notes ?? '',
    eInvoiceAddress: contact?.eInvoiceAddress ?? '',
    eInvoiceAddressScheme: contact?.eInvoiceAddressScheme ?? 'EM',
    buyerReference: contact?.buyerReference ?? '',
  };
}

/**
 * Create or change a contact. Used on its own page and inside the dialog of the invoice editor ("new contact without leaving
 * the draft"). The business flag follows the kind (a company is a business, a person is not) until the person sets it: a sole
 * proprietor is a person and a business, and the tax rules of the invoice read the flag.
 */
export function ContactForm({
  contact,
  defaults = { isCustomer: true, isSupplier: false },
  onSaved,
  onCancel,
  formId = 'contact-form',
  hideActions = false,
  onBusyChange,
}: {
  contact?: Contact | undefined;
  defaults?: { isCustomer: boolean; isSupplier: boolean };
  onSaved: (contact: Contact) => void;
  onCancel?: () => void;
  formId?: string;
  /** The dialog puts the buttons in its own footer (they submit this form by its id). */
  hideActions?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const client = useQueryClient();
  const [state, setState] = useState<FormState>(() => initialState(contact, defaults));
  const [showMissing, setShowMissing] = useState(false);
  const set = <K extends keyof FormState>(key: K, value: FormState[K]): void => setState((current) => ({ ...current, [key]: value }));
  const consent = parseDateText(state.consentDate);
  const layoutChoices = useLayoutChoices();
  // a layout that was deleted meanwhile is not sent back (the server would refuse it); the standard stays shown with a hint
  const layoutGone = state.layoutRef !== '' && layoutChoices.loaded && !layoutChoices.exists(state.layoutRef);

  const save = useMutation({
    mutationFn: async (): Promise<Contact> => {
      const days = state.paymentDays.trim() === '' ? null : Number(state.paymentDays);
      const input: Input = {
        kind: state.kind,
        isBusiness: state.isBusiness,
        name: state.name.trim(),
        addressLine1: blank(state.addressLine1),
        addressLine2: blank(state.addressLine2),
        postalCode: blank(state.postalCode),
        city: blank(state.city),
        country: state.country === '' ? null : state.country,
        email: blank(state.email),
        phone: blank(state.phone),
        vatId: blank(state.vatId),
        isCustomer: state.isCustomer,
        isSupplier: state.isSupplier,
        defaultPaymentDays: days,
        defaultLanguage: state.language === '' ? null : state.language,
        defaultLayoutRef: state.layoutRef === '' || layoutGone ? null : state.layoutRef,
        eInvoiceConsent: state.consent,
        eInvoiceConsentDate: state.consent && consent.ok ? consent.iso : null,
        notes: blank(state.notes),
        eInvoiceAddress: blank(state.eInvoiceAddress),
        eInvoiceAddressScheme: blank(state.eInvoiceAddress) === null ? null : state.eInvoiceAddressScheme,
        buyerReference: blank(state.buyerReference),
      };
      const result = contact === undefined ? await callCommand('contact.create', input) : await callCommand('contact.update', { ...input, id: contact.id });
      return result.contact;
    },
    onSuccess: async (saved) => {
      await client.invalidateQueries({ queryKey: ['command', 'contact.list'] });
      await client.invalidateQueries({ queryKey: ['command', 'contact.get'] });
      onSaved(saved);
    },
  });
  useEffect(() => onBusyChange?.(save.isPending), [save.isPending, onBusyChange]);

  const daysValid = state.paymentDays.trim() === '' || (/^\d{1,3}$/u.test(state.paymentDays.trim()) && Number(state.paymentDays) <= 365);
  const nameError = showMissing && state.name.trim() === '' ? t('form.required') : undefined;
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowMissing(true);
    if (state.name.trim() === '' || !daysValid || (state.consent && state.consentDate.trim() !== '' && !consent.ok)) return;
    save.mutate();
  };

  return (
    <form id={formId} className="stack" onSubmit={submit} noValidate data-testid="contact-form">
      {save.error !== null && <ErrorNotice error={save.error} />}
      <fieldset>
        <legend>{t('contact.kind')}</legend>
        <div className="stack-sm">
          {(['company', 'person'] as const).map((value) => (
            <label key={value} className="choice">
              <input
                type="radio"
                name="contact-kind"
                value={value}
                checked={state.kind === value}
                onChange={() => {
                  if (contact === undefined) writeStored(LAST_KIND_KEY, value);
                  setState((current) => ({ ...current, kind: value, isBusiness: current.businessTouched ? current.isBusiness : value === 'company' }));
                }}
              />
              <span>{t(`contact.kind.${value}`)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="check">
        <input type="checkbox" checked={state.isBusiness} onChange={(event) => setState((current) => ({ ...current, isBusiness: event.target.checked, businessTouched: true }))} />
        <span>
          {t('contact.isBusiness')}
          <span className="hint"> {t('contact.isBusiness.hint')}</span>
        </span>
      </label>
      <TextField label={t('contact.name')} value={state.name} onChange={(event) => set('name', event.target.value)} error={nameError} required autoComplete="off" maxLength={200} />
      <div className="stack-sm">
        <TextField label={t('contact.address1')} value={state.addressLine1} onChange={(event) => set('addressLine1', event.target.value)} autoComplete="off" />
        <TextField label={t('contact.address2')} value={state.addressLine2} onChange={(event) => set('addressLine2', event.target.value)} autoComplete="off" />
        <div className="cluster">
          <TextField label={t('contact.postalCode')} value={state.postalCode} onChange={(event) => set('postalCode', event.target.value)} autoComplete="off" />
          <TextField label={t('contact.city')} value={state.city} onChange={(event) => set('city', event.target.value)} autoComplete="off" />
        </div>
        <Field label={t('contact.country')}>
          {(aria) => (
            <select className="select" {...aria} value={state.country} onChange={(event) => set('country', event.target.value)}>
              {!COUNTRIES.includes(state.country) && state.country !== '' && <option value={state.country}>{countryName(state.country, locale)}</option>}
              <option value="">{t('contact.country.none')}</option>
              {COUNTRIES.map((code) => (
                <option key={code} value={code}>
                  {countryName(code, locale)}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <TextField
        label={t('contact.vatId')}
        value={state.vatId}
        onChange={(event) => set('vatId', event.target.value)}
        autoComplete="off"
        spellCheck={false}
        hint={<IdentifierHint kind="vat_id" value={state.vatId} country={state.country} />}
      />
      <p className="hint">{t('contact.vatId.note')}</p>
      <TextField label={t('contact.email')} type="email" value={state.email} onChange={(event) => set('email', event.target.value)} autoComplete="off" />
      <TextField label={t('contact.phone')} type="tel" value={state.phone} onChange={(event) => set('phone', event.target.value)} autoComplete="off" />
      <fieldset>
        <legend>{t('contact.roles')}</legend>
        <div className="stack-sm">
          <label className="check">
            <input type="checkbox" checked={state.isCustomer} onChange={(event) => set('isCustomer', event.target.checked)} />
            <span>{t('contact.isCustomer')}</span>
          </label>
          <label className="check">
            <input type="checkbox" checked={state.isSupplier} onChange={(event) => set('isSupplier', event.target.checked)} />
            <span>{t('contact.isSupplier')}</span>
          </label>
        </div>
      </fieldset>
      <TextField
        label={t('contact.paymentDays')}
        inputMode="numeric"
        value={state.paymentDays}
        onChange={(event) => set('paymentDays', event.target.value)}
        error={daysValid ? undefined : t('contact.paymentDays.invalid')}
        hint={t('contact.paymentDays.hint')}
        autoComplete="off"
      />
      <Field label={t('contact.language')} hint={t('contact.language.hint')}>
        {(aria) => (
          <select className="select" {...aria} value={state.language} onChange={(event) => set('language', event.target.value as FormState['language'])}>
            <option value="">{t('contact.language.default')}</option>
            <option value="de-AT">{t('contact.language.de')}</option>
            <option value="en">{t('contact.language.en')}</option>
          </select>
        )}
      </Field>
      {layoutChoices.loaded && layoutChoices.hasOwn && (
        <Field label={t('contact.layout.label')} hint={layoutGone ? t('contact.layout.gone') : t('contact.layout.hint')}>
          {(aria) => (
            <select className="select" data-testid="contact-form-layout" {...aria} value={layoutGone ? '' : state.layoutRef} onChange={(event) => set('layoutRef', event.target.value)}>
              <option value="">{t('contact.layout.standard', { name: layoutChoices.standardName ?? '' })}</option>
              {layoutChoices.layouts.map((layout) => {
                const key = layout.builtIn ? (layout.key ?? MARIE_STANDARD) : (layout.id ?? '');
                return (
                  <option key={key} value={key}>
                    {layout.name}
                  </option>
                );
              })}
            </select>
          )}
        </Field>
      )}
      <label className="check">
        <input type="checkbox" checked={state.consent} onChange={(event) => set('consent', event.target.checked)} />
        <span>
          {t('contact.consent')}
          <span className="hint"> {t('contact.consent.hint')}</span>
        </span>
      </label>
      {state.consent && <DateField label={t('contact.consentDate')} text={state.consentDate} onTextChange={(text) => set('consentDate', text)} />}
      <fieldset>
        <legend>{t('contact.eInvoice')}</legend>
        <div className="stack-sm">
          <Field label={t('contact.eInvoiceScheme')}>
            {(aria) => (
              <select className="select" {...aria} value={state.eInvoiceAddressScheme} onChange={(event) => set('eInvoiceAddressScheme', event.target.value as Scheme)}>
                {(Object.keys(SCHEMES) as Scheme[]).map((scheme) => (
                  <option key={scheme} value={scheme}>
                    {t(SCHEMES[scheme])}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <TextField
            label={t('contact.eInvoiceAddress')}
            type={state.eInvoiceAddressScheme === 'EM' ? 'email' : 'text'}
            value={state.eInvoiceAddress}
            onChange={(event) => set('eInvoiceAddress', event.target.value)}
            hint={t('contact.eInvoiceAddress.hint')}
            autoComplete="off"
            spellCheck={false}
            maxLength={200}
          />
          <TextField
            label={t('contact.buyerReference')}
            value={state.buyerReference}
            onChange={(event) => set('buyerReference', event.target.value)}
            hint={t('contact.buyerReference.hint')}
            autoComplete="off"
            maxLength={200}
          />
        </div>
      </fieldset>
      <Field label={t('contact.notes')}>{(aria) => <textarea className="input" rows={3} {...aria} value={state.notes} onChange={(event) => set('notes', event.target.value)} maxLength={2000} />}</Field>
      {!hideActions && (
        <div className="cluster">
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            {t('common.save')}
          </button>
          {onCancel !== undefined && (
            <button type="button" className="btn" onClick={onCancel}>
              {t('common.cancel')}
            </button>
          )}
        </div>
      )}
    </form>
  );
}
