import { useMutation, useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import type { Statement } from './bankModel';
import { useRefreshBank } from './bankQueries';
import { WarningList } from './StatementImport';
import styles from './Bank.module.css';

/** A fetch has no file name worth showing (the server makes it up): the list calls it by what it is. */
const statementName = (statement: Statement, t: (key: 'statements.name.fetched') => string): string => (statement.format === 'fetched' ? t('statements.name.fetched') : statement.fileName);

const STATUS_CLASS = { imported: 'status-posted', uploaded: 'status-r-ready', discarded: 'status-draft' } as const;

function DiscardDialog({ statement, onClose }: { statement: Statement | undefined; onClose: () => void }) {
  const { t } = useI18n();
  const titleId = useId();
  const refresh = useRefreshBank();
  const [removed, setRemoved] = useState<number | undefined>(undefined);
  const discard = useMutation({
    mutationFn: (id: string) => callCommand('bank_statement.discard', { id }),
    onSuccess: async (result) => {
      setRemoved(result.deletedTransactions);
      await refresh();
    },
  });
  const close = (): void => {
    discard.reset();
    setRemoved(undefined);
    onClose();
  };
  return (
    <Dialog open={statement !== undefined} onClose={close} labelledBy={titleId}>
      {statement !== undefined && (
        <div className="stack" data-testid="discard-dialog">
          <h2 id={titleId}>{t('statements.discard.title', { name: statementName(statement, t) })}</h2>
          {removed === undefined ? (
            <>
              <p>{statement.status === 'imported' ? t('statements.discard.body') : t('statements.discard.bodyUploaded')}</p>
              <p className="hint">{statement.format === 'fetched' ? t('statements.discard.fetchedFile') : t('statements.discard.file')}</p>
              {discard.error !== null && <ErrorNotice error={discard.error} />}
              <div className="cluster">
                <button type="button" className="btn btn-danger" disabled={discard.isPending} onClick={() => discard.mutate(statement.id)} data-testid="discard-confirm">
                  {t('statements.discard.confirm')}
                </button>
                <button type="button" className="btn" onClick={close}>
                  {t('common.cancel')}
                </button>
              </div>
            </>
          ) : (
            <>
              <Alert kind="ok">
                <span data-testid="discard-done">{t('statements.discard.done', { count: removed })}</span>
              </Alert>
              <div>
                <button type="button" className="btn" onClick={close}>
                  {t('common.close')}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** The files imported for one bank account, newest first, with what each added and a way to take an import back as a whole. */
export function StatementList({ bankAccountId, onResume }: { bankAccountId: string; onResume: (statementId: string) => void }) {
  const { t, date, dateTime } = useI18n();
  const canWrite = useCan('bank:write');
  const list = useQuery(commandQuery('bank_statement.list', { bankAccountId }, 10_000));
  const [toDiscard, setToDiscard] = useState<Statement | undefined>(undefined);
  if (list.isError) return <ErrorNotice error={list.error} />;
  if (list.isPending) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const statements = list.data.statements;
  if (statements.length === 0) {
    return (
      <section className="card stack" aria-labelledby="statements-empty" data-testid="statements-empty">
        <h2 id="statements-empty" className="h3">
          {t('statements.empty.title')}
        </h2>
        <p>{t('statements.empty.body')}</p>
      </section>
    );
  }
  return (
    <div className="stack">
      <ul className={styles['statementList']} aria-label={t('statements.title')} data-testid="statement-list">
        {statements.map((statement) => (
          <li key={statement.id} className={`card ${styles['statementCard']}`} data-status={statement.status} data-testid="statement-row">
            <div className="stack-sm">
              <div className="cluster">
                <strong className={styles['fileName']}>{statementName(statement, t)}</strong>
                <span className={`status ${STATUS_CLASS[statement.status]}`}>{t(`statements.status.${statement.status}`)}</span>
              </div>
              <dl className={styles['facts']}>
                <dt>{t('statements.format')}</dt>
                <dd>{statement.format === 'csv' ? 'CSV' : statement.format === 'sevdesk' ? t('statements.format.sevdesk') : statement.format === 'fetched' ? t('statements.format.fetched') : statement.format}</dd>
                <dt>{t('statements.period')}</dt>
                <dd>{statement.periodFrom !== null && statement.periodTo !== null ? `${date(statement.periodFrom)} – ${date(statement.periodTo)}` : '–'}</dd>
                <dt>{statement.format === 'fetched' ? t('statements.fetchedAt') : t('statements.uploaded')}</dt>
                <dd>{dateTime(statement.createdAt)}</dd>
                {statement.status === 'imported' && (
                  <>
                    <dt>{t('statements.counts')}</dt>
                    <dd>
                      {t('statements.counts.value', { added: statement.addedCount ?? 0, duplicates: statement.duplicateCount ?? 0, pending: statement.skippedPending ?? 0 })}
                    </dd>
                    {((statement.skippedBeforeSeam ?? 0) > 0 || (statement.skippedAfterSeam ?? 0) > 0) && (
                      <>
                        <dt>{t('statements.seam')}</dt>
                        <dd data-testid="statement-seam">{t('statements.seam.value', { before: statement.skippedBeforeSeam ?? 0, after: statement.skippedAfterSeam ?? 0 })}</dd>
                      </>
                    )}
                  </>
                )}
              </dl>
              {statement.warnings.length > 0 && statement.status !== 'discarded' && <WarningList warnings={statement.warnings} />}
            </div>
            {canWrite && statement.status !== 'discarded' && (
              <div className="cluster">
                {statement.status === 'uploaded' && (
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => onResume(statement.id)} aria-label={t('statements.resume.label', { name: statementName(statement, t) })}>
                    {t('statements.resume')}
                  </button>
                )}
                <button type="button" className="btn btn-sm btn-danger" onClick={() => setToDiscard(statement)} aria-label={t('statements.discard.label', { name: statementName(statement, t) })}>
                  {t('statements.discard')}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <DiscardDialog statement={toDiscard} onClose={() => setToDiscard(undefined)} />
    </div>
  );
}
