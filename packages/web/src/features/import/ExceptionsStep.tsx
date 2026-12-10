import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { useCommandMutation, useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import type { Actions } from './ExceptionParts';
import { ChoiceBlock, choiceCount, StayBlock, StayConfirmation, stayCount, waitingCount, WaitingBlock } from './ExceptionSections';
import { foreignChoiceMissing, type Draft } from './importModel';
import { useRefreshImport } from './importQueries';
import { PlanGate } from './MappingParts';

function ExceptionsBody({ draft, canWrite }: { draft: Draft; canWrite: boolean }) {
  const { t } = useI18n();
  const refresh = useRefreshImport();
  const ids = useId();
  // The groups come with every answer, whatever the filter; one document is enough to get them.
  const overview = useCommandQuery('import_draft.list_exceptions', { limit: 1 }, { staleTime: 0 });
  const decide = useCommandMutation('import_draft.decide', { onSuccess: () => refresh() });
  const undecide = useCommandMutation('import_draft.undecide', { onSuccess: () => refresh() });
  // Lists that differ from their default (a short list of section A is open, everything else is closed), by `a:` or `b:` and the reason.
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());

  if (overview.isError) return <ErrorNotice error={overview.error} />;
  if (overview.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const groups = overview.data.groups;
  const choiceGroups = groups.filter((group) => choiceCount(group).total > 0);
  const stayGroups = groups.filter((group) => stayCount(group).total > 0);
  const waitingGroups = groups.filter((group) => waitingCount(group).total > 0);
  const sum = (counts: { total: number; undecided: number }[]) => ({ total: counts.reduce((all, one) => all + one.total, 0), undecided: counts.reduce((all, one) => all + one.undecided, 0) });
  const waiting = sum(groups.map(waitingCount));
  // what falls out for good; the documents that wait are counted on their own line
  const total = groups.reduce((all, group) => all + group.total, 0) - waiting.total;
  const undecided = groups.reduce((all, group) => all + group.undecided, 0);
  const choice = sum(groups.map(choiceCount));
  const stay = sum(groups.map(stayCount));
  const actions: Actions = {
    canWrite,
    busy: decide.isPending || undecide.isPending,
    decide: (item, picked) => decide.mutate({ decisions: [{ sourceKind: item.sourceKind, sourceId: item.sourceId, reason: item.reason, choice: picked }] }),
    undecide: (item) => undecide.mutate({ keys: [{ sourceKind: item.sourceKind, sourceId: item.sourceId }] }),
    decideGroup: (input) => decide.mutate(input),
    undecideStay: () => undecide.mutate({ alternative: false }),
    undecideWaiting: () => undecide.mutate({ waiting: true }),
  };
  const toggle = (key: string): void =>
    setToggled((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const accountsApplied = draft.mappings.account.state === 'ok';
  const currencyMissing = foreignChoiceMissing(draft);

  return (
    <div className="stack">
      <section className="stack-sm" aria-labelledby={`${ids}-summary`} data-testid="import-exceptions-summary">
        <h3 id={`${ids}-summary`} className="h4">
          {t('import.exceptions.summary.title')}
        </h3>
        {total === 0 && waiting.total === 0 && <p>{t('import.exceptions.summary.none')}</p>}
        {waiting.total > 0 && <p data-testid="import-exceptions-summary-waiting">{t('import.exceptions.summary.waiting', { total: waiting.total })}</p>}
        {total > 0 && (
          <>
            <p>{t('import.exceptions.summary.total', { total })}</p>
            {choice.total > 0 && <p>{t('import.exceptions.summary.choice', { total: choice.total, open: choice.undecided })}</p>}
            {stay.total > 0 && <p>{t(stay.undecided > 0 ? 'import.exceptions.summary.stayOpen' : 'import.exceptions.summary.stayConfirmed', { total: stay.total })}</p>}
          </>
        )}
        {currencyMissing && <p className="muted">{t('import.exceptions.summary.needCurrency')}</p>}
        {total + waiting.total > 0 &&
          !currencyMissing &&
          (undecided > 0 ? (
            <p className="muted">{t('import.exceptions.summary.needAll')}</p>
          ) : (
            <p>
              {t('import.exceptions.summary.allDecided')}{' '}
              <Link to="/settings/import" search={{ step: 'run' }}>
                {t('import.exceptions.summary.toRun')}
              </Link>
            </p>
          ))}
      </section>
      {decide.error !== null && <ErrorNotice error={decide.error} />}
      {undecide.error !== null && <ErrorNotice error={undecide.error} />}
      {waitingGroups.length > 0 && (
        <section className="stack" aria-labelledby={`${ids}-waiting`} data-testid="import-exceptions-waiting">
          <h3 id={`${ids}-waiting`} className="h3">
            {t('import.exceptions.waiting.title')}
          </h3>
          <p className="muted">{t('import.exceptions.waiting.intro')}</p>
          {waitingGroups.map((group) => (
            <WaitingBlock key={group.reason} group={group} draft={draft} toggled={toggled.has(`c:${group.reason}`)} onToggle={() => toggle(`c:${group.reason}`)} actions={actions} />
          ))}
        </section>
      )}
      {choiceGroups.length > 0 && (
        <section className="stack" aria-labelledby={`${ids}-choice`} data-testid="import-exceptions-choice">
          <h3 id={`${ids}-choice`} className="h3">
            {t('import.exceptions.choice.title')}
          </h3>
          <p className="muted">{t('import.exceptions.choice.intro')}</p>
          {choiceGroups.map((group) => (
            <ChoiceBlock key={group.reason} group={group} toggled={toggled.has(`a:${group.reason}`)} onToggle={() => toggle(`a:${group.reason}`)} actions={actions} />
          ))}
        </section>
      )}
      {stayGroups.length > 0 && (
        <section className="stack" aria-labelledby={`${ids}-stay`} data-testid="import-exceptions-stay">
          <h3 id={`${ids}-stay`} className="h3">
            {t('import.exceptions.stay.title')}
          </h3>
          <p className="muted">{t('import.exceptions.stay.intro')}</p>
          {stayGroups.map((group) => (
            <StayBlock key={group.reason} group={group} toggled={toggled.has(`b:${group.reason}`)} onToggle={() => toggle(`b:${group.reason}`)} actions={actions} accountsApplied={accountsApplied} />
          ))}
          <StayConfirmation total={stay.total} undecided={stay.undecided} actions={actions} />
        </section>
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
        <ExceptionsBody draft={draft} canWrite={canWrite} />
      </PlanGate>
    </div>
  );
}
