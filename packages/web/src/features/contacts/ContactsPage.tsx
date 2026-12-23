import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { ListToolbar } from '../filters';
import { useDebounced } from '../receipts/useDebounced';
import { ContactForm } from './ContactForm';
import { countryName, type Contact } from './model';
import { MoreButton } from '../../ui/MoreButton';
import { SortHeader } from '../../ui/SortHeader';
import { keepWhileSorting } from '../../lib/listSort';
import { contactSort, type ContactSort, type ContactSortKey } from './contactSort';

export type RoleFilter = 'all' | 'customer' | 'supplier';

export function ContactsPage({ sort = contactSort.defaultSort, onSort = () => undefined }: { sort?: ContactSort; onSort?: (next: ContactSort) => void } = {}) {
  const { t, locale } = useI18n();
  const canWrite = useCan('contacts:write');
  const client = useQueryClient();
  const [search, setSearch] = useState('');
  const [role, setRole] = useState<RoleFilter>('all');
  const [archived, setArchived] = useState(false);
  const settled = useDebounced(search.trim(), 300);
  // The sort stands last in the key (`keepWhileSorting`).
  const queryKey = ['command', 'contact.list', 'pages', settled, role, archived, sort];
  const query = useInfiniteQuery({
    queryKey,
    placeholderData: keepWhileSorting(queryKey),
    initialPageParam: undefined as { name: string; id: string } | undefined,
    queryFn: ({ pageParam, signal }) =>
      callCommand(
        'contact.list',
        {
          limit: 50,
          ...contactSort.params(sort),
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

  const header = (key: ContactSortKey, label: string) => <SortHeader sortKey={key} label={label} active={sort.key === key} dir={sort.dir} onClick={() => onSort(contactSort.click(sort, key))} />;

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
        <ListToolbar
          search={{ id: 'contact-search', label: t('contacts.search'), placeholder: t('contacts.search.placeholder'), value: search, onChange: setSearch }}
          views={
            <>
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
            </>
          }
        />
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
                  {header('name', t('contacts.col.name'))}
                  {header('vatId', t('contacts.col.vatId'))}
                  {header('place', t('contacts.col.place'))}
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
        {query.hasNextPage && !query.isPlaceholderData && (
          <div>
            <MoreButton query={query} label={t('contacts.more')} />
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
