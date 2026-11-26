import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { useDebounced } from '../receipts/useDebounced';
import { ContactForm } from './ContactForm';
import { countryName, type Contact } from './model';

export type RoleFilter = 'all' | 'customer' | 'supplier';

export function ContactsPage() {
  const { t, locale } = useI18n();
  const canWrite = useCan('contacts:write');
  const client = useQueryClient();
  const [search, setSearch] = useState('');
  const [role, setRole] = useState<RoleFilter>('all');
  const [archived, setArchived] = useState(false);
  const settled = useDebounced(search.trim(), 300);
  const query = useInfiniteQuery({
    queryKey: ['command', 'contact.list', 'pages', settled, role, archived],
    initialPageParam: undefined as { name: string; id: string } | undefined,
    queryFn: ({ pageParam, signal }) =>
      callCommand(
        'contact.list',
        {
          limit: 50,
          includeArchived: archived,
          ...(settled !== '' && { search: settled }),
          ...(role === 'customer' && { isCustomer: true }),
          ...(role === 'supplier' && { isSupplier: true }),
          ...(pageParam !== undefined && { after: pageParam }),
        },
        { signal },
      ),
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: 10_000,
  });
  const archive = useMutation({
    mutationFn: (input: { id: string; archived: boolean }) => callCommand('contact.archive', input),
    onSuccess: () => client.invalidateQueries({ queryKey: ['command', 'contact.list'] }),
  });
  const contacts = query.data?.pages.flatMap((page) => page.contacts) ?? [];

  return (
    <>
      <PageHeader
        title={t('contacts.title')}
        lead={t('contacts.lead')}
        actions={
          canWrite ? (
            <Link to="/contacts/new" className="btn btn-primary">
              {t('contacts.new')}
            </Link>
          ) : undefined
        }
      />
      <div className="stack">
        <div className="cluster">
          <div className="field">
            <label htmlFor="contact-search">{t('contacts.search')}</label>
            <input id="contact-search" className="input" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t('contacts.search.placeholder')} autoComplete="off" />
          </div>
          <fieldset>
            <legend>{t('contacts.filter')}</legend>
            <div className="cluster">
              {(['all', 'customer', 'supplier'] as const).map((value) => (
                <label key={value} className="choice">
                  <input type="radio" name="contact-role" checked={role === value} onChange={() => setRole(value)} />
                  <span>{t(`contacts.filter.${value}`)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="check">
            <input type="checkbox" checked={archived} onChange={(event) => setArchived(event.target.checked)} />
            <span>{t('contacts.showArchived')}</span>
          </label>
        </div>
        {query.isError && <ErrorNotice error={query.error} />}
        {archive.error !== null && <ErrorNotice error={archive.error} />}
        {query.data === undefined && !query.isError ? (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        ) : contacts.length === 0 ? (
          <section className="card stack" aria-labelledby="contacts-empty">
            <h2 id="contacts-empty" className="h3">
              {t('contacts.empty.title')}
            </h2>
            <p>{t('contacts.empty.text')}</p>
          </section>
        ) : (
          <div className="table-wrap" role="region" tabIndex={0} aria-label={t('contacts.caption')}>
            <table data-testid="contact-table">
              <caption className="visually-hidden">{t('contacts.caption')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('contacts.col.name')}</th>
                  <th scope="col">{t('contacts.col.vatId')}</th>
                  <th scope="col">{t('contacts.col.place')}</th>
                  <th scope="col">{t('contacts.col.roles')}</th>
                  <th scope="col">
                    <span className="visually-hidden">{t('contacts.col.actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {contacts.map((contact) => (
                  <tr key={contact.id} data-contact-id={contact.id}>
                    <th scope="row">
                      <Link to="/contacts/$contactId" params={{ contactId: contact.id }}>
                        {contact.name}
                      </Link>
                      {contact.archivedAt !== null && <span className="muted"> · {t('contacts.archived')}</span>}
                    </th>
                    <td className="mono">{contact.vatId ?? '–'}</td>
                    <td>{[contact.city, contact.country === null ? null : countryName(contact.country, locale)].filter(Boolean).join(', ') || '–'}</td>
                    <td>{[contact.isCustomer ? t('contacts.role.customer') : null, contact.isSupplier ? t('contacts.role.supplier') : null].filter(Boolean).join(', ') || '–'}</td>
                    <td>
                      {canWrite && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={archive.isPending}
                          aria-label={t(contact.archivedAt === null ? 'contacts.archive.label' : 'contacts.restore.label', { name: contact.name })}
                          onClick={() => archive.mutate({ id: contact.id, archived: contact.archivedAt === null })}
                        >
                          <span aria-hidden="true">{t(contact.archivedAt === null ? 'contacts.archive' : 'contacts.restore')}</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {query.hasNextPage && (
          <div>
            <button type="button" className="btn" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
              {query.isFetchingNextPage ? t('common.loading') : t('contacts.more')}
            </button>
          </div>
        )}
      </div>
    </>
  );
}

export function NewContactPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  return (
    <>
      <PageHeader title={t('contacts.new')} actions={<Link to="/contacts" className="btn btn-sm">{t('contacts.back')}</Link>} />
      <div className="card">
        <ContactForm onSaved={(saved) => void navigate({ to: '/contacts/$contactId', params: { contactId: saved.id } })} onCancel={() => void navigate({ to: '/contacts' })} />
      </div>
    </>
  );
}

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
