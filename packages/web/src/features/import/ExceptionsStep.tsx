import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useCommandMutation, useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { GroupSection, type Actions, type DecidedFilter, type KindFilter } from './ExceptionParts';
import type { Draft } from './importModel';
import { useRefreshImport } from './importQueries';
import { PlanGate } from './MappingParts';

const DECIDED: readonly DecidedFilter[] = ['all', 'undecided', 'decided'];
const KINDS: readonly KindFilter[] = ['all', 'voucher', 'invoice'];

function Filters({ decided, kind, onDecided, onKind }: { decided: DecidedFilter; kind: KindFilter; onDecided: (value: DecidedFilter) => void; onKind: (value: KindFilter) => void }) {
  const { t } = useI18n();
  return (
    <div className="cluster" data-testid="import-exceptions-filters">
      <div className="field">
        <label htmlFor="import-exceptions-decided">{t('import.exceptions.filter.decided')}</label>
        <select id="import-exceptions-decided" className="select" value={decided} onChange={(event) => onDecided(event.target.value as DecidedFilter)}>
          {DECIDED.map((value) => (
            <option key={value} value={value}>
              {t(`import.exceptions.filter.decided.${value}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="import-exceptions-kind">{t('import.exceptions.filter.kind')}</label>
        <select id="import-exceptions-kind" className="select" value={kind} onChange={(event) => onKind(event.target.value as KindFilter)}>
          {KINDS.map((value) => (
            <option key={value} value={value}>
              {t(`import.exceptions.filter.kind.${value}`)}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

function ExceptionsBody({ canWrite }: { canWrite: boolean }) {
  const { t, number } = useI18n();
  const refresh = useRefreshImport();
  // The groups come with every answer, whatever the filter; one document is enough to get them.
  const overview = useCommandQuery('import_draft.list_exceptions', { limit: 1 }, { staleTime: 0 });
  const decide = useCommandMutation('import_draft.decide', { onSuccess: () => refresh() });
  const undecide = useCommandMutation('import_draft.undecide', { onSuccess: () => refresh() });
  const [decided, setDecided] = useState<DecidedFilter>('all');
  const [kind, setKind] = useState<KindFilter>('all');
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  if (overview.isError) return <ErrorNotice error={overview.error} />;
  if (overview.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const groups = overview.data.groups;
  const total = groups.reduce((sum, group) => sum + group.total, 0);
  const undecided = groups.reduce((sum, group) => sum + group.undecided, 0);
  const actions: Actions = {
    canWrite,
    busy: decide.isPending || undecide.isPending,
    decide: (item, choice) => decide.mutate({ decisions: [{ sourceKind: item.sourceKind, sourceId: item.sourceId, reason: item.reason, choice }] }),
    undecide: (item) => undecide.mutate({ keys: [{ sourceKind: item.sourceKind, sourceId: item.sourceId }] }),
    leaveOutGroup: (reason) => decide.mutate({ reason, choice: 'leave_out' }),
  };
  const toggle = (reason: string): void =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(reason)) next.add(reason);
      return next;
    });

  return (
    <div className="stack">
      <section className="stack-sm" aria-labelledby="import-exceptions-summary" data-testid="import-exceptions-summary">
        <h3 id="import-exceptions-summary" className="h4">
          {t('import.exceptions.summary.title')}
        </h3>
        {total === 0 ? (
          <p>{t('import.exceptions.summary.none')}</p>
        ) : (
          <p>{t('import.exceptions.summary.counts', { total, undecided, totalText: number(total), undecidedText: number(undecided) })}</p>
        )}
        {undecided > 0 ? (
          <p className="muted">{t('import.exceptions.summary.needAll')}</p>
        ) : (
          <p>
            {t('import.exceptions.summary.allDecided')}{' '}
            <Link to="/settings/import" search={{ step: 'run' }}>
              {t('import.exceptions.summary.toRun')}
            </Link>
          </p>
        )}
      </section>
      {decide.error !== null && <ErrorNotice error={decide.error} />}
      {undecide.error !== null && <ErrorNotice error={undecide.error} />}
      {total > 0 && (
        <>
          <Filters decided={decided} kind={kind} onDecided={setDecided} onKind={setKind} />
          <div className="stack">
            {groups.map((group) => (
              <GroupSection key={group.reason} group={group} open={open.has(group.reason)} onToggle={() => toggle(group.reason)} decided={decided} kind={kind} actions={actions} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** The documents that fall out of the import, and what to do with each (ADR-0024, sections 4 and 5). */
export function ExceptionsStep({ draft, canWrite }: { draft: Draft; canWrite: boolean }) {
  const { t } = useI18n();
  return (
    <div className="stack">
      <p className="muted">{t('import.exceptions.lead')}</p>
      <Alert kind="info" live={false}>
        <span>{t('import.exceptions.privacy')}</span>
      </Alert>
      <PlanGate draft={draft}>
        <ExceptionsBody canWrite={canWrite} />
      </PlanGate>
    </div>
  );
}
