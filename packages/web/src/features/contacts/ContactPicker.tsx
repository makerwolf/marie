import { useId, useMemo, useState } from 'react';
import { useI18n } from '../../i18n';
import { Combobox, type ComboOption } from '../../ui/Combobox';
import { Dialog } from '../../ui/Dialog';
import { ContactForm } from './ContactForm';
import { useCustomers, type Contact } from './model';

export function contactOptions(contacts: readonly Contact[], current?: { id: string; name: string }): ComboOption[] {
  const options = contacts.map((contact): ComboOption => ({
    value: contact.id,
    label: contact.name,
    hint: [contact.vatId, contact.city].filter((part): part is string => part !== null && part !== '').join(' · '),
    keywords: [contact.vatId, contact.email, contact.city].filter(Boolean).join(' '),
  }));
  if (current !== undefined && !options.some((option) => option.value === current.id)) options.unshift({ value: current.id, label: current.name });
  return options;
}

/**
 * The customer of an invoice: type to narrow (by name, VAT ID, city), arrows and Enter to choose, and "Neuer Kontakt" opens
 * the contact form in a dialog, so a customer can be created without leaving the draft; the new contact is chosen at once.
 */
export function ContactPicker({
  value,
  onChange,
  current,
  error,
  disabled = false,
  canCreate = true,
}: {
  value: string | null;
  onChange: (contactId: string) => void;
  /** The contact of the draft, shown even when it is not in the list (archived). */
  current?: { id: string; name: string } | undefined;
  error?: string | undefined;
  disabled?: boolean;
  canCreate?: boolean;
}) {
  const { t } = useI18n();
  const customers = useCustomers();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const titleId = useId();
  const options = useMemo(() => contactOptions(customers.data?.contacts ?? [], current), [customers.data, current]);
  return (
    <div className="stack-sm">
      <Combobox label={t('invoice.customer')} options={options} value={value} onChange={(next) => next !== null && onChange(next)} error={error} disabled={disabled} placeholder={t('invoice.customer.placeholder')} loading={customers.isPending} />
      {canCreate && !disabled && (
        <div>
          <button type="button" className="btn btn-sm" onClick={() => setOpen(true)} data-testid="new-contact">
            {t('invoice.customer.new')}
          </button>
        </div>
      )}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        labelledBy={titleId}
        wide
        footer={
          <div className="cluster">
            <button type="submit" form="inline-contact-form" className="btn btn-primary" disabled={busy}>
              {t('common.save')}
            </button>
            <button type="button" className="btn" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </button>
          </div>
        }
      >
        <div className="stack">
          <h2 id={titleId}>{t('contacts.new')}</h2>
          <ContactForm
            formId="inline-contact-form"
            hideActions
            onBusyChange={setBusy}
            onSaved={(contact) => {
              setOpen(false);
              onChange(contact.id);
            }}
          />
        </div>
      </Dialog>
    </div>
  );
}
