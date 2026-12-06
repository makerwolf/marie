import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { ItemForm } from './ItemForm';

/** One item: its form, archive or restore, and delete while no document line uses it (otherwise archive is the way). */
export function ItemPage({ itemId }: { itemId: string }) {
  const { t } = useI18n();
  const canWrite = useCan('items:write');
  const client = useQueryClient();
  const navigate = useNavigate();
  const query = useQuery(commandQuery('item.get', { id: itemId }, 0));
  const [saved, setSaved] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const refresh = async (): Promise<void> => {
    await client.invalidateQueries({ queryKey: ['command', 'item.get'] });
    await client.invalidateQueries({ queryKey: ['command', 'item.list'] });
  };
  const archive = useMutation({
    mutationFn: (archived: boolean) => callCommand(archived ? 'item.archive' : 'item.restore', { id: itemId }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => callCommand('item.delete', { id: itemId }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['command', 'item.list'] });
      void navigate({ to: '/items' });
    },
  });
  if (query.isError) return <ErrorNotice error={query.error} />;
  if (query.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const { item, inUse } = query.data;
  const archived = item.archivedAt !== null;
  return (
    <>
      <PageHeader
        title={item.name}
        lead={archived ? t('items.archived') : undefined}
        actions={
          <>
            {canWrite && (
              <button type="button" className="btn" disabled={archive.isPending} onClick={() => archive.mutate(!archived)}>
                {archived ? t('items.restore') : t('items.archive')}
              </button>
            )}
            <Link to="/items" className="btn btn-sm">
              {t('items.back')}
            </Link>
          </>
        }
      />
      <div className="stack-lg">
        {archive.error !== null && <ErrorNotice error={archive.error} />}
        <section className="card stack" aria-labelledby="item-data">
          <h2 id="item-data" className="h3">
            {t('item.data')}
          </h2>
          {saved && <p role="status">{t('item.saved')}</p>}
          {canWrite ? (
            // A new version of the item (after a save, archive or reload) starts the form again from what the server holds.
            <ItemForm key={item.version} item={item} onSaved={() => setSaved(true)} onReload={() => void refresh()} />
          ) : (
            <p className="muted">{t('item.readonly')}</p>
          )}
        </section>
        {canWrite && (
          <section className="stack" aria-labelledby="item-delete">
            <h2 id="item-delete" className="h3">
              {t('item.delete.title')}
            </h2>
            {inUse ? (
              <Alert kind="info" live={false}>
                {t('item.delete.inUse')}
              </Alert>
            ) : confirmDelete ? (
              <div className="stack-sm">
                <p>{t('item.delete.confirm', { name: item.name })}</p>
                {remove.error !== null && <ErrorNotice error={remove.error} />}
                <div className="cluster">
                  <button type="button" className="btn btn-danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
                    {t('item.delete.yes')}
                  </button>
                  <button type="button" className="btn" onClick={() => setConfirmDelete(false)}>
                    {t('common.cancel')}
                  </button>
                </div>
              </div>
            ) : (
              <div>
                <button type="button" className="btn" onClick={() => setConfirmDelete(true)}>
                  {t('item.delete')}
                </button>
              </div>
            )}
          </section>
        )}
      </div>
    </>
  );
}
