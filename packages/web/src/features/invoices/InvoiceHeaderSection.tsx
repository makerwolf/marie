import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import { isoToInput } from '../../lib/dateInput';
import { addDaysIso } from '../../lib/dates';
import { DateField } from '../../ui/DateField';
import { Field } from '../../ui/Field';
import { ContactPersonChoice } from '../contacts/ContactPersonChoice';
import { ContactPicker } from '../contacts/ContactPicker';
import { addressLines } from '../contacts/model';
import { KINDS, type Doc, type Kind } from './model';
import type { Header } from './invoiceEditorState';
import styles from './Invoices.module.css';

interface Props {
  doc: Doc;
  initialNumber: string | null;
  reopened: boolean;
  header: Header;
  canWrite: boolean;
  hasPeriod: boolean;
  kindHint: string | undefined;
  recipient: (Parameters<typeof addressLines>[0] & { readonly vatId: string | null }) | undefined;
  numberToBe: string | null | undefined;
  issueDateOk: boolean;
  issueDateIso: string;
  dueDays: string;
  setH: <K extends keyof Header>(patch: Pick<Header, K>) => void;
  setIssue: (text: string) => void;
  setContact: (contactId: string) => void;
  setKind: (kind: Kind) => void;
  setPeriodOpen: (open: boolean) => void;
}

export function InvoiceHeaderSection({
  doc,
  initialNumber,
  reopened,
  header,
  canWrite,
  hasPeriod,
  kindHint,
  recipient,
  numberToBe,
  issueDateOk,
  issueDateIso,
  dueDays,
  setH,
  setIssue,
  setContact,
  setKind,
  setPeriodOpen,
}: Props) {
  const { t } = useI18n();
  return (
    <>
      <div className={styles['kindRow']}>
        <fieldset className={styles['kindGroup']} data-testid="kind-group" aria-describedby={kindHint === undefined ? undefined : 'invoice-kind-hint'}>
          <legend>{t('invoice.kind.legend')}</legend>
          {KINDS.map((value) => (
            <label key={value} className={styles['segment']}>
              <input type="radio" name="invoiceKind" value={value} checked={header.kind === value} disabled={!canWrite || initialNumber !== null} onChange={() => setKind(value)} />
              <span>{t(`invoice.kind.${value}`)}</span>
            </label>
          ))}
        </fieldset>
        {kindHint !== undefined && (
          <p className="hint" id="invoice-kind-hint" data-testid="kind-hint">
            {kindHint}
          </p>
        )}
      </div>
      <section className={styles['topRow']} aria-label={t('invoice.head')}>
        <div className={styles['recipient']} id="invoice-contact">
          <ContactPicker value={header.contactId} current={{ id: doc.contactId ?? '', name: doc.contactName }} onChange={setContact} disabled={!canWrite} />
          {recipient !== undefined && (
            <address className={styles['address']} data-testid="recipient-address">
              {addressLines(recipient).map((line) => (
                <span key={line}>{line}</span>
              ))}
              {recipient.vatId !== null && <span className="mono">{recipient.vatId}</span>}
              <Link to="/contacts/$contactId" params={{ contactId: doc.contactId ?? '' }} className={styles['editContact']}>
                {t('invoice.recipient.edit')}
              </Link>
            </address>
          )}
          <ContactPersonChoice contactId={header.contactId} value={header.contactPersonId} onChange={(contactPersonId) => setH({ contactPersonId })} disabled={!canWrite} />
        </div>
        <div className={styles['info']} aria-label={t('invoice.info')} role="group">
          <div className={styles['numberRow']}>
            <Field label={t('invoice.number')}>
              {(aria) => <input className="input" {...aria} aria-describedby={reopened ? undefined : 'invoice-number-hint'} readOnly value={reopened ? (initialNumber ?? '') : (numberToBe ?? '–')} data-testid="number-to-be" />}
            </Field>
            <DateField id="invoice-issueDate" label={t('invoice.issueDate')} text={header.issueDate} onTextChange={(text) => setIssue(text)} required readOnly={!canWrite} />
            {!reopened && (
              <div className="hint" id="invoice-number-hint">
                {t('invoice.number.hint')}
              </div>
            )}
          </div>
          {header.kind === 'advance' ? (
            <div className={styles['serviceBlock']} role="group" aria-labelledby="invoice-supply-title" data-testid="advance-supply">
              <p id="invoice-supply-title" className={styles['supplyTitle']}>
                {t('invoice.advance.supply')}
              </p>
              {!header.noSupply && (
                <>
                  <DateField id="invoice-serviceFrom" label={hasPeriod ? t('invoice.advance.serviceFromPeriod') : t('invoice.advance.serviceDate')} text={header.serviceFrom} onTextChange={(text) => setH({ serviceFrom: text })} required readOnly={!canWrite} />
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={hasPeriod}
                      disabled={!canWrite}
                      onChange={(event) => {
                        setPeriodOpen(event.target.checked);
                        if (!event.target.checked) setH({ serviceTo: '' });
                      }}
                    />
                    <span>{t('invoice.period')}</span>
                  </label>
                  {hasPeriod && <DateField id="invoice-serviceTo" label={t('invoice.advance.serviceTo')} text={header.serviceTo} onTextChange={(text) => setH({ serviceTo: text })} readOnly={!canWrite} />}
                </>
              )}
              <label className="check">
                <input type="checkbox" checked={header.noSupply} disabled={!canWrite} aria-describedby={header.noSupply ? 'invoice-noSupply-hint' : undefined} onChange={(event) => setH({ noSupply: event.target.checked })} data-testid="no-supply" />
                <span>{t('invoice.advance.noSupply')}</span>
              </label>
              {header.noSupply && (
                <div className="hint" id="invoice-noSupply-hint">
                  {t('invoice.advance.noSupply.hint')}
                </div>
              )}
            </div>
          ) : (
            <div className={styles['serviceBlock']}>
              <DateField id="invoice-serviceFrom" label={hasPeriod ? t('invoice.serviceFromPeriod') : t('invoice.serviceDate')} text={header.serviceFrom} onTextChange={(text) => setH({ serviceFrom: text })} required readOnly={!canWrite} />
              <label className="check">
                <input
                  type="checkbox"
                  checked={hasPeriod}
                  disabled={!canWrite}
                  onChange={(event) => {
                    setPeriodOpen(event.target.checked);
                    if (!event.target.checked) setH({ serviceTo: '' });
                  }}
                />
                <span>{t('invoice.period')}</span>
              </label>
              {hasPeriod && <DateField id="invoice-serviceTo" label={t('invoice.serviceTo')} text={header.serviceTo} onTextChange={(text) => setH({ serviceTo: text })} readOnly={!canWrite} />}
            </div>
          )}
          <div className={styles['dueBlock']}>
            <DateField id="invoice-dueDate" label={t('invoice.dueDate')} text={header.dueDate} onTextChange={(text) => setH({ dueDate: text, dueSource: 'date' })} readOnly={!canWrite} />
            <div className="field">
              <label htmlFor="invoice-paymentDays">
                <span className="visually-hidden">{t('invoice.paymentDays.prefix')} </span>
                {t('invoice.paymentDays.unit')}
              </label>
              <input
                id="invoice-paymentDays"
                className="input"
                inputMode="numeric"
                value={dueDays}
                disabled={!canWrite || !issueDateOk}
                onChange={(event) => {
                  const days = Number(event.target.value);
                  if (/^\d{1,3}$/u.test(event.target.value.trim()) && issueDateOk && days <= 365) setH({ dueDate: isoToInput(addDaysIso(issueDateIso, days)), dueSource: 'date' });
                }}
              />
            </div>
          </div>
          <Field label={t('invoice.buyerReference')}>
            {(aria) => <input className="input" {...aria} data-testid="buyer-reference" data-field="invoice-buyerReference" value={header.buyerReference} disabled={!canWrite} onChange={(event) => setH({ buyerReference: event.target.value })} maxLength={200} autoComplete="off" />}
          </Field>
          <Field label={t('invoice.language')}>
            {(aria) => (
              <select className="select" {...aria} value={header.language} disabled={!canWrite} onChange={(event) => setH({ language: event.target.value as Header['language'] })}>
                <option value="de-AT">{t('invoice.language.de')}</option>
                <option value="en">{t('invoice.language.en')}</option>
              </select>
            )}
          </Field>
        </div>
      </section>
    </>
  );
}
