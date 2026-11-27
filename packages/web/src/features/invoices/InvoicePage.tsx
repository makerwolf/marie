import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { ContactPicker } from '../contacts/ContactPicker';
import { InvoiceEditor } from './InvoiceEditor';
import { IssuedInvoice } from './IssuedInvoice';

/** A draft opens in the editor, anything else as the frozen invoice. The route decides by the status the server reports. */
export function InvoicePage({ invoiceId }: { invoiceId: string }) {
  const { t } = useI18n();
  const invoice = useQuery(commandQuery('invoice.get', { id: invoiceId }, 0));
  if (invoice.isError) {
    return (
      <>
        <PageHeader title={t('invoice.view.title')} />
        <div className="stack">
          <ErrorNotice error={invoice.error} />
          <p>
            <Link to="/invoices">{t('invoice.back')}</Link>
          </p>
        </div>
      </>
    );
  }
  if (invoice.data === undefined) {
    return (
      <>
        <PageHeader title={t('invoice.view.title')} />
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      </>
    );
  }
  const document = invoice.data.document;
  // A draft, and an issued invoice that was reopened for correction, are edited; anything else is shown as issued.
  return document.status === 'draft' || document.reopened ? <InvoiceEditor key={document.id} doc={document} detail={invoice.data} /> : <IssuedInvoice key={document.id} doc={document} detail={invoice.data} />;
}

/** "Neue Rechnung": choose the customer, and the draft exists. With a customer in the address it is created at once. */
export function NewInvoicePage({ contactId }: { contactId: string | undefined }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [chosen, setChosen] = useState<string | null>(contactId ?? null);
  const started = useRef(false);
  const create = useMutation({
    mutationFn: (id: string) => callCommand('invoice.draft.create', { contactId: id }),
    onSuccess: (document) => navigate({ to: '/invoices/$invoiceId', params: { invoiceId: document.id }, replace: true }),
  });
  useEffect(() => {
    if (chosen !== null && !started.current) {
      started.current = true;
      create.mutate(chosen);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen]);
  return (
    <>
      <PageHeader title={t('invoices.new')} lead={t('invoices.new.lead')} actions={<Link to="/invoices" className="btn btn-sm">{t('invoice.back')}</Link>} />
      <div className="card stack" style={{ maxWidth: 'var(--measure)' }}>
        {create.error !== null ? (
          <>
            <ErrorNotice error={create.error} />
            <button
              type="button"
              className="btn"
              onClick={() => {
                started.current = false;
                create.reset();
                setChosen(null);
              }}
            >
              {t('invoices.new.again')}
            </button>
          </>
        ) : create.isPending ? (
          <p role="status">{t('invoices.new.creating')}</p>
        ) : (
          <ContactPicker value={chosen} onChange={(id) => setChosen(id)} />
        )}
      </div>
    </>
  );
}
