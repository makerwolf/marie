import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId } from 'react';
import { useCommandMutation, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import type { RegisterAsset } from './AssetRegister';
import styles from './Assets.module.css';

/** The assets a run for the year would post now: active, with an amount in the plan, and no depreciation in force for the year yet. */
export function assetsToPost(assets: readonly RegisterAsset[]): RegisterAsset[] {
  return assets.filter((asset) => asset.state === 'active' && asset.depreciation > 0 && asset.posted === null);
}

/**
 * Posting the depreciation of a year (ADR-0028): first what a run would post (the assets and amounts, the total, the entry date),
 * then, after the person confirms, what it did. Nothing is posted before the button. A run is undone entry by entry in the journal.
 */
export function PostDepreciationDialog({ year, assets, onClose }: { year: number; assets: readonly RegisterAsset[]; onClose: () => void }) {
  const { t, money, date } = useI18n();
  const titleId = useId();
  const client = useQueryClient();
  const { baseCurrency } = useSession().organization;
  const post = useCommandMutation('asset.post_depreciation', {
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['command', 'asset.list'] });
      await client.invalidateQueries({ queryKey: ['command', 'asset.get'] });
      await client.invalidateQueries({ queryKey: ['command', 'overview.get'] });
      await client.invalidateQueries({ queryKey: ['command', 'journal.list'] });
    },
  });
  const result = post.data;
  const entryDate = `${year}-12-31`;
  const total = assets.reduce((sum, asset) => sum + asset.depreciation, 0);
  const caption = t('assets.post.preview.caption', { year: String(year) });

  return (
    <Dialog
      open
      onClose={onClose}
      labelledBy={titleId}
      wide
      footer={
        <div className="cluster">
          {result === undefined && (
            <button type="button" className="btn btn-primary" disabled={post.isPending} onClick={() => post.mutate({ year })} data-testid="confirm-post-depreciation">
              {post.isPending ? t('assets.post.working') : t('assets.post.confirm')}
            </button>
          )}
          <button type="button" className="btn" onClick={onClose} disabled={post.isPending}>
            {result === undefined ? t('common.cancel') : t('common.close')}
          </button>
        </div>
      }
    >
      <div className="stack">
        <h2 id={titleId}>{t('assets.post.title', { year: String(year) })}</h2>
        {result === undefined ? (
          <>
            <p>{t('assets.post.lead', { date: date(entryDate) })}</p>
            <div className="table-wrap" role="region" tabIndex={0} aria-label={caption}>
              <table data-testid="post-depreciation-preview">
                <caption className="visually-hidden">{caption}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('assets.col.designation')}</th>
                    <th scope="col" className="num">
                      {t('assets.post.col.amount')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {assets.map((asset) => (
                    <tr key={asset.id}>
                      <th scope="row">{asset.designation}</th>
                      <td className="num">{money(asset.depreciation, baseCurrency)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className={styles['sum']}>
                    <th scope="row">{t('assets.totals')}</th>
                    <td className="num" data-testid="post-depreciation-total">
                      {money(total, baseCurrency)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <p className="hint">{t('assets.post.undo')}</p>
          </>
        ) : (
          <div className="stack" data-testid="post-depreciation-result">
            <Alert kind="ok" title={t('assets.post.done', { posted: result.posted, skipped: result.skipped })}>
              <span>{t('assets.post.done.amount', { amount: money(result.postedAmount, baseCurrency), date: date(result.entryDate) })}</span>
            </Alert>
            <ul className="stack-sm">
              {result.entries.map((entry) => (
                <li key={entry.assetId}>
                  {entry.designation}: {money(entry.amount, baseCurrency)}{' '}
                  {entry.entryId !== null ? (
                    <Link to="/journal/$entryId" params={{ entryId: entry.entryId }}>
                      {entry.status === 'posted' ? t('assets.post.entry') : t('assets.post.entryAlready')}
                    </Link>
                  ) : (
                    <span className="muted">{t('assets.post.already')}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        {post.isError && <ErrorNotice error={post.error} />}
      </div>
    </Dialog>
  );
}
