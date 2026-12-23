import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { ContactForm } from './ContactForm';
import { ContactPersons } from './ContactPersons';
import { type Contact } from './model';

type Invoice = CommandOutput<'invoice.list'>['documents'][number];

export function ContactPage({ contactId }: { contactId: string }) {
  const { t, money, date } = useI18n();
  const canWrite = useCan('contacts:write');
  const canInvoice = useCan('invoices:write');
  const client = useQueryClient();
  const contact = useQuery(commandQuery('contact.get', { id: contactId }, 10_000));
  const invoices = useQuery(commandQuery('invoice.list', { contactId, type: 'invoice', limit: 100 }, 10_000));
  const [saved, setSaved] = useState(false);
  const archive = useMutation({
    mutationFn: (archived: boolean) => callCommand('contact.archive', { id: contactId, archived }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['command', 'contact.get'] });
      await client.invalidateQueries({ queryKey: ['command', 'contact.list'] });
    },
  });
  if (contact.isError) return <ErrorNotice error={contact.error} />;
  if (contact.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const data = contact.data.contact;
  const rows: Invoice[] = invoices.data?.documents ?? [];
  const open = rows.filter((row) => row.status === 'issued' || row.status === 'partly_paid');
  const currency = rows[0]?.currency ?? 'EUR';
  return (
    <>
      <PageHeader
        title={data.name}
        lead={data.archivedAt === null ? undefined : t('contacts.archived')}
        actions={
          <>
            {canInvoice && data.archivedAt === null && (
              <Link to="/invoices/new" search={{ contactId }} className="btn btn-primary">
                {t('contacts.newInvoice')}
              </Link>
            )}
            {canWrite && (
              <button type="button" className="btn" disabled={archive.isPending} onClick={() => archive.mutate(data.archivedAt === null)}>
                {data.archivedAt === null ? t('contacts.archive') : t('contacts.restore')}
              </button>
            )}
            <Link to="/contacts" className="btn btn-sm">
              {t('contacts.back')}
            </Link>
          </>
        }
      />
      <div className="stack-lg">
        <section className="stack" aria-labelledby="contact-invoices">
          <h2 id="contact-invoices" className="h3">
            {t('contact.invoices')}
          </h2>
          {invoices.isError && <ErrorNotice error={invoices.error} />}
          {rows.length === 0 ? (
            <p className="muted">{t('contact.invoices.none')}</p>
          ) : (
            <>
              <div className="table-wrap" role="region" tabIndex={0} aria-label={t('contact.invoices')}>
                <table data-testid="contact-invoices">
                  <thead>
                    <tr>
                      <th scope="col">{t('invoices.col.number')}</th>
                      <th scope="col">{t('invoices.col.date')}</th>
                      <th scope="col">{t('invoices.col.status')}</th>
                      <th scope="col" className="num">
                        {t('invoices.col.gross')}
                      </th>
                      <th scope="col" className="num">
                        {t('invoices.col.open')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.id}>
                        <th scope="row">
                          <Link to="/invoices/$invoiceId" params={{ invoiceId: row.id }}>
                            {row.number ?? t('invoices.draft')}
                          </Link>
                        </th>
                        <td>{date(row.issueDate)}</td>
                        <td>{t(row.overdue ? 'invoices.state.overdue' : `invoices.state.${row.status}`)}</td>
                        <td className="num">{money(row.totals.gross, row.currency)}</td>
                        <td className="num">{row.status === 'issued' || row.status === 'partly_paid' ? money(row.openAmount, row.currency) : '–'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p data-testid="contact-open-total">{t('contact.invoices.open', { count: open.length, amount: money(open.reduce((sum, row) => sum + row.openAmount, 0), currency) })}</p>
            </>
          )}
        </section>
        <ContactPersons contactId={contactId} canWrite={canWrite} />
        <section className="card stack" aria-labelledby="contact-data">
          <h2 id="contact-data" className="h3">
            {t('contact.data')}
          </h2>
          {saved && <p role="status">{t('contact.saved')}</p>}
          {canWrite ? (
            <ContactForm contact={data as Contact} onSaved={() => setSaved(true)} />
          ) : (
            <p className="muted">{t('contact.readonly')}</p>
          )}
        </section>
      </div>
    </>
  );
}
