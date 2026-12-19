import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useId, useRef, useState, type FormEvent } from 'react';
import { callCommand } from '../../api/client';
import { importLayoutFile, type LayoutImportResult } from '../../api/files';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { Field, TextField } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { SettingsBreadcrumb } from '../../ui/SettingsBreadcrumb';
import { FontsSection } from './FontsSection';
import { problemWords, warningsOf, type LayoutSummary } from './model';
import styles from './Layouts.module.css';

const refOf = (layout: LayoutSummary): string => layout.id ?? layout.key ?? '';

/** What the page tells after a layout was made from a file: the new layout, the fonts that were replaced and the warnings of the check. */
interface ImportNotice {
  readonly id: string;
  readonly name: string;
  readonly replacedFonts: readonly string[];
  readonly warnings: LayoutImportResult['problems'];
}

/** Settings: the layouts of outgoing documents (ADR-0050, slice 2). */
export function LayoutsPage() {
  const i18n = useI18n();
  const { t } = i18n;
  const canWrite = useCan('invoices:write');
  const client = useQueryClient();
  const list = useQuery(commandQuery('layout.list', {}, 0));
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<ImportNotice | undefined>(undefined);
  const [renaming, setRenaming] = useState<LayoutSummary | undefined>(undefined);
  const [deleting, setDeleting] = useState<LayoutSummary | undefined>(undefined);
  const changed = async (): Promise<void> => {
    await client.invalidateQueries({ queryKey: ['command', 'layout.list'] });
  };
  const standard = useMutation({ mutationFn: (layout: LayoutSummary) => callCommand('layout.set_standard', { id: refOf(layout) }), onSuccess: changed });
  const layouts = list.data?.layouts ?? [];
  return (
    <>
      <SettingsBreadcrumb current={t('layouts.title')} />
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
            {canWrite && (
              <button type="button" className="btn" onClick={() => setImporting(true)} data-testid="layout-import">
                {t('layouts.file.import')}
              </button>
            )}
          </>
        }
      />
      <div className="stack">
        {!canWrite && <Alert kind="info" live={false}>{t('layouts.readOnlyRole')}</Alert>}
        <p className="muted">{t('layouts.standardNote')}</p>
        {notice !== undefined && (
          <Alert kind="ok">
            <span data-testid="layout-import-notice">{t('layouts.file.done', { name: notice.name })}</span>
            <Link to="/settings/layouts/$layoutId" params={{ layoutId: notice.id }}>
              {t('layouts.file.done.open', { name: notice.name })}
            </Link>
            {notice.replacedFonts.map((name) => (
              <span key={name} data-testid="layout-import-font">
                {t('layouts.file.replacedFont', { name })}
              </span>
            ))}
            {warningsOf(notice.warnings).length > 0 && (
              <>
                <strong>{t('layouts.file.warnings')}</strong>
                <ul>
                  {warningsOf(notice.warnings).map((problem, index) => (
                    <li key={`${problem.code}-${problem.path}-${index}`}>{problemWords(problem, i18n)}</li>
                  ))}
                </ul>
              </>
            )}
            <button type="button" className="btn btn-sm" onClick={() => setNotice(undefined)}>
              {t('layouts.file.dismiss')}
            </button>
          </Alert>
        )}
        {list.isError && <ErrorNotice error={list.error} />}
        {standard.error !== null && <ErrorNotice error={standard.error} />}
        {list.isPending && (
          <p role="status" className="muted">
            {t('layouts.list.loading')}
          </p>
        )}
        {list.data !== undefined && <p className="muted">{t('layouts.file.exportHint')}</p>}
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
                        <a className="btn btn-sm" href={`/api/layouts/${encodeURIComponent(refOf(layout))}/export`} download aria-label={t('layouts.file.action.export', { name: layout.name })} data-testid="layout-export">
                          {t('layouts.file.export')}
                        </a>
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
      {importing && (
        <ImportDialog
          onClose={() => setImporting(false)}
          onDone={async (result) => {
            await changed();
            setImporting(false);
            if (result.layout?.id != null) setNotice({ id: result.layout.id, name: result.layout.name, replacedFonts: result.replacedFonts, warnings: result.problems });
          }}
        />
      )}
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

function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: (result: LayoutImportResult) => Promise<void> }) {
  const i18n = useI18n();
  const { t } = i18n;
  const titleId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | undefined>(undefined);
  const [refused, setRefused] = useState<LayoutImportResult['problems'] | undefined>(undefined);
  const upload = useMutation({
    mutationFn: (chosen: File) => importLayoutFile(chosen, name),
    onSuccess: async (result) => {
      if (result.created) await onDone(result);
      else setRefused(result.problems);
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (file !== undefined) {
      setRefused(undefined);
      upload.mutate(file);
    }
  };
  return (
    <Dialog open onClose={onClose} labelledBy={titleId}>
      <form className="stack" onSubmit={submit} data-testid="layout-import-form">
        <h2 id={titleId}>{t('layouts.file.import.title')}</h2>
        <p className="muted">{t('layouts.file.import.lead')}</p>
        {upload.error !== null && <ErrorNotice error={upload.error} />}
        {refused !== undefined && (
          <Alert kind="error">
            <span>{t('layouts.file.refused')}</span>
            <ul data-testid="layout-import-problems">
              {refused.map((problem, index) => (
                <li key={`${problem.code}-${problem.path}-${index}`}>{problemWords(problem, i18n)}</li>
              ))}
            </ul>
          </Alert>
        )}
        <Field label={t('layouts.file.import.file')}>
          {(aria) => <input ref={fileInput} type="file" className="input" accept=".json,application/json" {...aria} onChange={(event) => setFile(event.target.files?.[0])} />}
        </Field>
        <TextField label={t('layouts.file.import.name')} value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
        <div className="cluster">
          <button type="submit" className="btn btn-primary" disabled={upload.isPending || file === undefined}>
            {t('layouts.file.import.submit')}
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
