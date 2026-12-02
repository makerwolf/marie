import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useCan, useCommandMutation, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { invalidateAfterTakeOver, TakeOverDialog, type Candidate } from './TakeOverDialog';
import styles from './Assets.module.css';

/**
 * "Vorschläge aus dem Import": the voucher positions the old system marked as assets, in the receipts that were imported as booked.
 * Each can be taken over (the form is filled from it) or dismissed (a low-value asset that was expensed at once). A dismissed one
 * stays in a collapsed list with its undo; a taken-over one links to its asset.
 */
export function TakeOverCandidates({ candidates, carryOverDate }: { candidates: readonly Candidate[]; carryOverDate: string | null }) {
  const { t, money, date } = useI18n();
  const { baseCurrency } = useSession().organization;
  const canPost = useCan('ledger:post');
  const client = useQueryClient();
  const [taking, setTaking] = useState<Candidate | null>(null);
  const settle = { onSuccess: () => invalidateAfterTakeOver(client) };
  const dismiss = useCommandMutation('asset.dismiss_candidate', settle);
  const undo = useCommandMutation('asset.undo_dismiss_candidate', settle);
  if (candidates.length === 0) return null;
  const open = candidates.filter((candidate) => candidate.status === 'open');
  const taken = candidates.filter((candidate) => candidate.status === 'taken_over');
  const dismissed = candidates.filter((candidate) => candidate.status === 'dismissed');

  const row = (candidate: Candidate) => (
    <tr key={candidate.key} data-testid="candidate-row" data-status={candidate.status}>
      <th scope="row">{candidate.description}</th>
      <td>{candidate.date === null ? '–' : date(candidate.date)}</td>
      <td className="num">{money(candidate.net, candidate.currency ?? baseCurrency)}</td>
      <td>{candidate.supplierName ?? <span className="muted">–</span>}</td>
      <td>
        <div className={styles['links']}>
          <Link to="/receipts/$receiptId" params={{ receiptId: candidate.receiptId }} className="btn btn-sm" aria-label={t('asset.candidates.receiptLabel', { description: candidate.description })}>
            {t('assets.receipt.open')}
          </Link>
          {candidate.status === 'open' && canPost && carryOverDate !== null && (
            <>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => setTaking(candidate)} aria-label={t('asset.candidates.takeLabel', { description: candidate.description })}>
                {t('asset.candidates.take')}
              </button>
              <button type="button" className="btn btn-sm" disabled={dismiss.isPending} onClick={() => dismiss.mutate({ key: candidate.key })} aria-label={t('asset.candidates.dismissLabel', { description: candidate.description })}>
                {t('asset.candidates.dismiss')}
              </button>
            </>
          )}
          {candidate.status === 'taken_over' && (
            <>
              <span className="status status-r-booked">{t('asset.candidates.takenOver')}</span>
              {candidate.assetId !== null && (
                <Link to="/assets/$assetId" params={{ assetId: candidate.assetId }} className="btn btn-sm">
                  {t('asset.candidates.openAsset')}
                </Link>
              )}
            </>
          )}
          {candidate.status === 'dismissed' && canPost && (
            <button type="button" className="btn btn-sm" disabled={undo.isPending} onClick={() => undo.mutate({ key: candidate.key })} aria-label={t('asset.candidates.undoLabel', { description: candidate.description })}>
              {t('asset.candidates.undo')}
            </button>
          )}
        </div>
      </td>
    </tr>
  );

  const table = (rows: readonly Candidate[], caption: string) => (
    <div className="table-wrap" role="region" tabIndex={0} aria-label={caption}>
      <table className={styles['table']}>
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{t('assets.col.designation')}</th>
            <th scope="col">{t('asset.candidates.date')}</th>
            <th scope="col" className="num">
              {t('asset.candidates.net')}
            </th>
            <th scope="col">{t('assets.col.supplier')}</th>
            <th scope="col">{t('assets.col.links')}</th>
          </tr>
        </thead>
        <tbody>{rows.map(row)}</tbody>
      </table>
    </div>
  );

  return (
    <section className="stack-sm" aria-labelledby="asset-candidates" data-testid="asset-candidates">
      <h2 id="asset-candidates" className="h3">
        {t('asset.candidates.heading')}
      </h2>
      <p className="hint">{t('asset.candidates.lead')}</p>
      <p className="hint">{t('asset.candidates.dismissHint')}</p>
      {dismiss.isError && <ErrorNotice error={dismiss.error} />}
      {undo.isError && <ErrorNotice error={undo.error} />}
      {open.length > 0 && table(open, t('asset.candidates.caption.open'))}
      {taken.length > 0 && table(taken, t('asset.candidates.caption.taken'))}
      {dismissed.length > 0 && (
        <details data-testid="candidates-dismissed">
          <summary>{t('asset.candidates.dismissed', { count: dismissed.length })}</summary>
          {table(dismissed, t('asset.candidates.caption.dismissed'))}
        </details>
      )}
      {taking !== null && carryOverDate !== null && <TakeOverDialog carryOverDate={carryOverDate} candidate={taking} onClose={() => setTaking(null)} />}
    </section>
  );
}
