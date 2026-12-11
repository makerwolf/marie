import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useId, useState, type FormEvent } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { Field, TextField } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { FontsSection } from './FontsSection';
import type { LayoutSummary } from './model';
import styles from './Layouts.module.css';

const refOf = (layout: LayoutSummary): string => layout.id ?? layout.key ?? '';

/** Settings: the layouts of outgoing documents (ADR-0050, slice 2). */
export function LayoutsPage() {
  const { t } = useI18n();
  const canWrite = useCan('invoices:write');
  const client = useQueryClient();
  const list = useQuery(commandQuery('layout.list', {}, 0));
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<LayoutSummary | undefined>(undefined);
  const [deleting, setDeleting] = useState<LayoutSummary | undefined>(undefined);
  const changed = async (): Promise<void> => {
    await client.invalidateQueries({ queryKey: ['command', 'layout.list'] });
  };
  const standard = useMutation({ mutationFn: (layout: LayoutSummary) => callCommand('layout.set_standard', { id: refOf(layout) }), onSuccess: changed });
  const layouts = list.data?.layouts ?? [];
  return (
    <>
      <PageHeader
        title={t('layouts.title')}
        lead={t('layouts.lead')}
        actions={
          <>
            {canWrite && (
              <button type="button" className="btn btn-primary" onClick={() => setCreating(true)} data-testid="layout-new">
                {t('layouts.new')}
              </button>
            )}
            <Link to="/settings" className="btn btn-sm">
              {t('layouts.back')}
            </Link>
          </>
        }
      />
      <div className="stack">
        {!canWrite && <Alert kind="info" live={false}>{t('layouts.readOnlyRole')}</Alert>}
        <p className="muted">{t('layouts.standardNote')}</p>
        {list.isError && <ErrorNotice error={list.error} />}
        {standard.error !== null && <ErrorNotice error={standard.error} />}
        {list.isPending && (
          <p role="status" className="muted">
            {t('layouts.list.loading')}
          </p>
        )}
        {list.data !== undefined && (
          <div className="table-wrap">
            <table data-testid="layouts-table">
              <caption className="visually-hidden">{t('layouts.list.caption')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('layouts.col.name')}</th>
                  <th scope="col">{t('layouts.col.version')}</th>
                  <th scope="col">{t('layouts.col.state')}</th>
                  <th scope="col">{t('layouts.col.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {layouts.map((layout) => (
                  <tr key={refOf(layout)} data-layout={refOf(layout)}>
                    <th scope="row">
                      <span className={styles['nameCell']}>{layout.name}</span>
                    </th>
                    <td>{layout.versionNo === null ? '–' : t('layouts.version', { n: layout.versionNo })}</td>
                    <td>
                      <span className={styles['actions']}>
                        {layout.isStandard && <span className="status status-posted">{t('layouts.standard')}</span>}
                        {layout.builtIn && <span className="status status-draft">{t('layouts.builtIn')}</span>}
                      </span>
                    </td>
                    <td>
                      <span className={styles['actions']}>
                        <Link to="/settings/layouts/$layoutId" params={{ layoutId: refOf(layout) }} className="btn btn-sm" aria-label={t(layout.builtIn || !canWrite ? 'layouts.action.view' : 'layouts.action.edit', { name: layout.name })}>
                          {layout.builtIn || !canWrite ? t('layouts.view') : t('layouts.edit')}
                        </Link>
                        {canWrite && !layout.builtIn && (
                          <button type="button" className="btn btn-sm" aria-label={t('layouts.action.rename', { name: layout.name })} onClick={() => setRenaming(layout)}>
                            {t('layouts.rename')}
                          </button>
                        )}
                        {canWrite && !layout.isStandard && (
                          <button type="button" className="btn btn-sm" disabled={standard.isPending} aria-label={t('layouts.action.setStandard', { name: layout.name })} onClick={() => standard.mutate(layout)}>
                            {t('layouts.setStandard')}
                          </button>
                        )}
                        {canWrite && !layout.builtIn && !layout.isStandard && (
                          <button type="button" className="btn btn-sm btn-danger" aria-label={t('layouts.action.delete', { name: layout.name })} onClick={() => setDeleting(layout)}>
                            {t('layouts.delete')}
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <FontsSection />
      </div>
      {creating && <NewLayoutDialog layouts={layouts} onClose={() => setCreating(false)} onDone={changed} />}
      {renaming !== undefined && <RenameDialog layout={renaming} onClose={() => setRenaming(undefined)} onDone={changed} />}
      {deleting !== undefined && <DeleteDialog layout={deleting} onClose={() => setDeleting(undefined)} onDone={changed} />}
    </>
  );
}

function NewLayoutDialog({ layouts, onClose, onDone }: { layouts: readonly LayoutSummary[]; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const titleId = useId();
  const standard = layouts.find((layout) => layout.isStandard);
  const [name, setName] = useState('');
  const [copyFrom, setCopyFrom] = useState(standard === undefined ? 'marie_standard' : refOf(standard));
  const create = useMutation({
    mutationFn: () => callCommand('layout.create', { name: name.trim(), copyFrom }),
    onSuccess: async (summary) => {
      await onDone();
      onClose();
      if (summary.id !== null) await navigate({ to: '/settings/layouts/$layoutId', params: { layoutId: summary.id } });
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (name.trim() !== '') create.mutate();
  };
  return (
    <Dialog open onClose={onClose} labelledBy={titleId}>
      <form className="stack" onSubmit={submit} data-testid="layout-new-form">
        <h2 id={titleId}>{t('layouts.new.title')}</h2>
        <p className="muted">{t('layouts.new.lead')}</p>
        {create.error !== null && <ErrorNotice error={create.error} />}
        <TextField label={t('layouts.new.name')} value={name} maxLength={80} required autoFocus onChange={(event) => setName(event.target.value)} />
        <Field label={t('layouts.new.copyFrom')}>
          {(aria) => (
            <select className="select" {...aria} value={copyFrom} onChange={(event) => setCopyFrom(event.target.value)}>
              {layouts.map((layout) => (
                <option key={refOf(layout)} value={refOf(layout)}>
                  {layout.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <div className="cluster">
          <button type="submit" className="btn btn-primary" disabled={create.isPending || name.trim() === ''}>
            {t('layouts.new.create')}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('layouts.cancel')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function RenameDialog({ layout, onClose, onDone }: { layout: LayoutSummary; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useI18n();
  const titleId = useId();
  const [name, setName] = useState(layout.name);
  const rename = useMutation({
    mutationFn: () => callCommand('layout.rename', { id: refOf(layout), name: name.trim() }),
    onSuccess: async () => {
      await onDone();
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} labelledBy={titleId}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() !== '') rename.mutate();
        }}
      >
        <h2 id={titleId}>{t('layouts.rename.title')}</h2>
        {rename.error !== null && <ErrorNotice error={rename.error} />}
        <TextField label={t('layouts.new.name')} value={name} maxLength={80} required autoFocus onChange={(event) => setName(event.target.value)} />
        <div className="cluster">
          <button type="submit" className="btn btn-primary" disabled={rename.isPending || name.trim() === '' || name.trim() === layout.name}>
            {t('layouts.save.name')}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('layouts.cancel')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function DeleteDialog({ layout, onClose, onDone }: { layout: LayoutSummary; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useI18n();
  const titleId = useId();
  const remove = useMutation({
    mutationFn: () => callCommand('layout.delete', { id: refOf(layout) }),
    onSuccess: async () => {
      await onDone();
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} labelledBy={titleId}>
      <div className="stack">
        <h2 id={titleId}>{t('layouts.delete.title', { name: layout.name })}</h2>
        <p>{t('layouts.delete.body')}</p>
        {remove.error !== null && <ErrorNotice error={remove.error} />}
        <div className="cluster">
          <button type="button" className="btn btn-danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
            {t('layouts.delete.confirm')}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('layouts.cancel')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
