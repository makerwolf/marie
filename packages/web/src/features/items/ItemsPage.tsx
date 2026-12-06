import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { callCommand } from '../../api/client';
import { useCan, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { useDebounced } from '../receipts/useDebounced';
import { ItemForm } from './ItemForm';

export type StateFilter = 'active' | 'archived';

/**
 * The catalogue of items (ADR-0036): templates for invoice and estimate lines. The list searches number, name and text;
 * "archived" shows only the archived ones, so they can be brought back.
 */
export function ItemsPage() {
  const { t, money } = useI18n();
  const canWrite = useCan('items:write');
  const currency = useSession().organization.baseCurrency;
  const client = useQueryClient();
  const [search, setSearch] = useState('');
  const [state, setState] = useState<StateFilter>('active');
  const settled = useDebounced(search.trim(), 300);
  const query = useInfiniteQuery({
    queryKey: ['command', 'item.list', 'pages', settled, state],
    initialPageParam: undefined as { name: string; id: string } | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const input = { limit: 50, includeArchived: state === 'archived', ...(settled !== '' && { search: settled }), ...(pageParam !== undefined && { after: pageParam }) };
      const result = await callCommand('item.list', input, { signal });
      // The server lists archived items with the active ones when asked; the screen shows one kind at a time.
      return { ...result, items: result.items.filter((item) => (state === 'archived') === (item.archivedAt !== null)) };
    },
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: 10_000,
  });
  const archive = useMutation({
    mutationFn: (input: { id: string; archived: boolean }) => callCommand(input.archived ? 'item.archive' : 'item.restore', { id: input.id }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['command', 'item.list'] }),
  });
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <>
      <PageHeader
        title={t('items.title')}
        lead={t('items.lead')}
        actions={
          canWrite ? (
            <Link to="/items/new" className="btn btn-primary">
              {t('items.new')}
            </Link>
          ) : undefined
        }
      />
      <div className="stack">
        <div className="cluster">
          <div className="field">
            <label htmlFor="item-search">{t('items.search')}</label>
            <input id="item-search" className="input" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t('items.search.placeholder')} autoComplete="off" />
          </div>
          <fieldset>
            <legend>{t('items.filter')}</legend>
            <div className="cluster">
              {(['active', 'archived'] as const).map((value) => (
                <label key={value} className="choice">
                  <input type="radio" name="item-state" checked={state === value} onChange={() => setState(value)} />
                  <span>{t(`items.filter.${value}`)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        </div>
        {query.isError && <ErrorNotice error={query.error} />}
        {archive.error !== null && <ErrorNotice error={archive.error} />}
        {query.data === undefined && !query.isError ? (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        ) : items.length === 0 ? (
          <section className="card stack" aria-labelledby="items-empty">
            <h2 id="items-empty" className="h3">
              {t(state === 'archived' ? 'items.empty.archived.title' : 'items.empty.title')}
            </h2>
            <p>{t(state === 'archived' ? 'items.empty.archived.text' : 'items.empty.text')}</p>
          </section>
        ) : (
          <div className="table-wrap" role="region" tabIndex={0} aria-label={t('items.caption')}>
            <table data-testid="item-table">
              <caption className="visually-hidden">{t('items.caption')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('items.col.number')}</th>
                  <th scope="col">{t('items.col.name')}</th>
                  <th scope="col">{t('items.col.unit')}</th>
                  <th scope="col" className="num">
                    {t('items.col.price')}
                  </th>
                  <th scope="col">
                    <span className="visually-hidden">{t('items.col.actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} data-item-id={item.id}>
                    <td className="mono">{item.number ?? '–'}</td>
                    <th scope="row">
                      <Link to="/items/$itemId" params={{ itemId: item.id }}>
                        {item.name}
                      </Link>
                    </th>
                    <td>{t(`invoice.unit.${item.unit}`)}</td>
                    <td className="num">{money(item.unitPriceNet, currency)}</td>
                    <td>
                      {canWrite && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={archive.isPending}
                          aria-label={t(item.archivedAt === null ? 'items.archive.label' : 'items.restore.label', { name: item.name })}
                          onClick={() => archive.mutate({ id: item.id, archived: item.archivedAt === null })}
                        >
                          <span aria-hidden="true">{t(item.archivedAt === null ? 'items.archive' : 'items.restore')}</span>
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
              {query.isFetchingNextPage ? t('common.loading') : t('items.more')}
            </button>
          </div>
        )}
      </div>
    </>
  );
}

export function NewItemPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  return (
    <>
      <PageHeader title={t('items.new')} actions={<Link to="/items" className="btn btn-sm">{t('items.back')}</Link>} />
      <div className="card">
        <ItemForm onSaved={() => void navigate({ to: '/items' })} onCancel={() => void navigate({ to: '/items' })} />
      </div>
    </>
  );
}
