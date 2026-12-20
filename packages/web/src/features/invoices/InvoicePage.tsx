import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { ContactPicker } from '../contacts/ContactPicker';
import { AutoBookedNotice } from '../bank/AutoBookedNotice';
import { InvoiceEditor } from './InvoiceEditor';
import { IssuedInvoice } from './IssuedInvoice';

/** A draft opens in the editor, anything else as the frozen invoice. The route decides by the status the server reports. */
export function InvoicePage({ invoiceId, fromTransaction }: { invoiceId: string; fromTransaction?: string | undefined }) {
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
  const editing = document.status === 'draft' || document.reopened;
  return (
    <>
      <AutoBookedNotice kind="invoice" id={document.id} />
      {fromTransaction !== undefined && document.kind === 'advance' && <CreditFromBankNote transactionId={fromTransaction} draft={editing} />}
      {editing ? <InvoiceEditor key={document.id} doc={document} detail={invoice.data} /> : <IssuedInvoice key={document.id} doc={document} detail={invoice.data} />}
    </>
  );
}

/** The reminder on the advance invoice of a customer credit: its rest on the bank transaction is still to be matched (ADR-0047, section 4). */
function CreditFromBankNote({ transactionId, draft }: { transactionId: string; draft: boolean }) {
  const { t, date, money } = useI18n();
  const query = useQuery(commandQuery('bank_transaction.get', { id: transactionId }, 0));
  const transaction = query.data?.transaction;
  if (transaction === undefined || transaction.openAmount <= 0) return null;
  const values = { date: date(transaction.bookingDate), amount: money(transaction.openAmount, transaction.currency) };
  return (
    <Alert kind="info" live={false}>
      <span data-testid="credit-from-bank-note">{t(draft ? 'bankCredit.note.draft' : 'bankCredit.note', values)}</span>{' '}
      <Link to="/bank" search={{ account: transaction.bankAccountId, tx: transaction.id }} data-testid="credit-from-bank-link">
        {t('bankCredit.note.link')}
      </Link>
    </Alert>
  );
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
