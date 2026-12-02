import { useState } from 'react';
import { useCommandMutation, useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { FetchExport } from './FetchExport';
import { useImportDraft, useRefreshImport } from './importQueries';
import type { Draft } from './importModel';
import { UnsavedGuard } from './UnsavedGuard';
import styles from './Import.module.css';

/** What the seal check found, in plain words. */
function SealResult({ seal, problems }: { seal: Draft['source']['seal']; problems: Draft['source']['sealProblems'] }) {
  const { t, number } = useI18n();
  const kind = seal === 'ok' ? 'ok' : seal === 'mismatch' ? 'error' : seal === 'missing' ? 'warn' : 'info';
  return (
    <section className="stack-sm" aria-labelledby="import-seal" data-testid="import-seal">
      <h3 id="import-seal" className="h4">
        {t('import.source.sealTitle')}
      </h3>
      <Alert kind={kind} live={false}>
        <span>{t(`import.source.seal.${seal}`)}</span>
        {problems.length > 0 && (
          <ul className={styles['list']}>
            {problems.map((problem) => (
              <li key={problem.code}>
                <code>{t('import.source.seal.problem', { code: problem.code, count: number(problem.count) })}</code>
              </li>
            ))}
          </ul>
        )}
      </Alert>
    </section>
  );
}

export function SourceStep({ draft, canWrite }: { draft: Draft; canWrite: boolean }) {
  const { t } = useI18n();
  const refresh = useRefreshImport();
  const sources = useCommandQuery('import_draft.list_sources', {}, { staleTime: 0 });
  const chosen = draft.source.exportName;
  // The seal is hashed over every file of the export, so it is asked for here only, and only when an export is chosen.
  const checked = useImportDraft({ checkSeal: true, enabled: chosen !== null });
  const [selected, setSelected] = useState<string | undefined>(chosen ?? undefined);
  const choose = useCommandMutation('import_draft.set_source', { onSuccess: () => refresh() });

  const seal = chosen === null ? 'unchecked' : (checked.data?.source.seal ?? 'unchecked');
  const problems = chosen === null ? [] : (checked.data?.source.sealProblems ?? []);

  return (
    <div className="stack">
      <p className="muted">{t('import.source.lead')}</p>
      {sources.isError && <ErrorNotice error={sources.error} />}
      {sources.isPending && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {sources.data !== undefined &&
        (sources.data.sources.length === 0 ? (
          <Alert kind="info" live={false}>
            {t('import.source.none')}
          </Alert>
        ) : (
          <fieldset>
            <legend>{t('import.source.listLabel')}</legend>
            <div className={styles['sources']}>
              {sources.data.sources.map((source) => (
                <label key={source.name} className="choice">
                  <input type="radio" name="import-source" value={source.name} checked={selected === source.name} disabled={!canWrite} onChange={() => setSelected(source.name)} />
                  <span className="stack-sm">
                    <strong>{source.name}</strong>
                    <span className={styles['sourceMeta']}>{source.hasManifest ? t('import.source.withManifest') : t('import.source.noManifest')}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      {choose.error !== null && <ErrorNotice error={choose.error} />}
      {choose.isSuccess && <Alert kind="ok">{t('import.source.saved', { name: choose.data.exportName })}</Alert>}
      <div className="cluster">
        {canWrite && (
          <button type="button" className="btn btn-primary" disabled={selected === undefined || choose.isPending} onClick={() => selected !== undefined && choose.mutate({ exportName: selected })}>
            {t('import.source.choose')}
          </button>
        )}
        <button type="button" className="btn" onClick={() => void sources.refetch()}>
          {t('import.refresh')}
        </button>
      </div>
      <UnsavedGuard dirty={canWrite && selected !== undefined && selected !== (chosen ?? undefined)} />
      <SealResult seal={seal} problems={problems} />
      <FetchExport canWrite={canWrite} />
    </div>
  );
}
