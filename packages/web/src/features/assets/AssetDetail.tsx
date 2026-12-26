import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useCan, useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { DepreciationCell, StateMark, Supplier } from './AssetRegister';
import { DisposeDialog, EntryLink } from './DisposeDialog';
import { RemoveTakenOverDialog } from './RemoveTakenOverDialog';
import { UndoDisposalDialog } from './UndoDisposalDialog';
import { InquiryPanel } from '../inquiries/InquiryPanel';
import { useAssetClassName, yearsText } from './assetModel';
import styles from './Assets.module.css';

/** One asset with its whole plan: for every year the planned depreciation and what is left at its end. */
export function AssetDetail({ assetId }: { assetId: string }) {
  const { t, money, date, locale } = useI18n();
  const { baseCurrency } = useSession().organization;
  const className = useAssetClassName();
  const query = useCommandQuery('asset.get', { id: assetId }, { staleTime: 0 });
  const asset = query.data;
  const canPost = useCan('ledger:post');
  const [dialog, setDialog] = useState<'dispose' | 'undo' | 'removeTakenOver' | null>(null);
  const caption = asset === undefined ? '' : t('asset.detail.plan.caption', { designation: asset.designation });

  return (
    <>
      <p className="back">
        <Link to="/assets">{t('asset.detail.back')}</Link>
      </p>
      {query.isError && <ErrorNotice error={query.error} />}
      {query.isPending && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {asset !== undefined && (
        <div className="stack">
          <PageHeader title={asset.designation} lead={className(asset.assetClass)} actions={
              <>
                <StateMark state={asset.state} />
                {canPost && asset.state === 'active' && asset.disposal === null && (
                  <button type="button" className="btn" onClick={() => setDialog('dispose')} data-testid="dispose-asset">
                    {t('asset.dispose.button')}
                  </button>
                )}
                {canPost && asset.carriedOver !== null && asset.state === 'active' && asset.disposal === null && (
                  <button type="button" className="btn" onClick={() => setDialog('removeTakenOver')} data-testid="remove-taken-over">
                    {t('asset.removeTakenOver.button')}
                  </button>
                )}
                {canPost && asset.disposal !== null && (
                  <button type="button" className="btn" onClick={() => setDialog('undo')} data-testid="undo-disposal">
                    {t('asset.undo.button')}
                  </button>
                )}
              </>
            }
          />
          {dialog === 'dispose' && <DisposeDialog asset={asset} onClose={() => setDialog(null)} />}
          {dialog === 'undo' && <UndoDisposalDialog assetId={asset.id} onClose={() => setDialog(null)} />}
          {dialog === 'removeTakenOver' && <RemoveTakenOverDialog assetId={asset.id} onClose={() => setDialog(null)} />}
          {asset.carriedOver !== null && (
            <section className="stack-sm" aria-labelledby="asset-taken-over" data-testid="asset-taken-over-block">
              <h2 id="asset-taken-over" className="h3">
                {t('asset.takenOver.heading')}
              </h2>
              <dl className={styles['facts']}>
                <div>
                  <dt>{t('asset.takenOver.on')}</dt>
                  <dd>{date(asset.carriedOver.on)}</dd>
                </div>
                <div>
                  <dt>{t('asset.takenOver.value')}</dt>
                  <dd className="num" data-testid="taken-over-value">
                    {money(asset.carriedOver.value, baseCurrency)}
                  </dd>
                </div>
                {asset.carriedOver.computedValue !== asset.carriedOver.value && (
                  <div>
                    <dt>{t('asset.takenOver.computed')}</dt>
                    <dd className="num" data-testid="taken-over-computed">
                      {money(asset.carriedOver.computedValue, baseCurrency)}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>{t('asset.takenOver.life')}</dt>
                  <dd>
                    {t('assets.life.years', { years: yearsText(asset.carriedOver.remainingLifeYears, locale) })}{' '}
                    <span className="muted">{asset.carriedOver.remainingLifeTyped ? t('asset.takenOver.life.typed') : t('asset.takenOver.life.derived')}</span>
                  </dd>
                </div>
                {asset.journalEntryId !== null && (
                  <div>
                    <dt>{t('asset.takenOver.entry')}</dt>
                    <dd>
                      <EntryLink id={asset.journalEntryId} />
                    </dd>
                  </div>
                )}
              </dl>
              {asset.carriedOver.computedValue !== asset.carriedOver.value && <p className="hint">{t('asset.takenOver.differs')}</p>}
              <p className="hint">{t('asset.takenOver.planNote', { year: asset.carriedOver.on.slice(0, 4) })}</p>
            </section>
          )}
          {asset.disposal !== null && (
            <section className="stack-sm" aria-labelledby="asset-disposal" data-testid="asset-disposal">
              <h2 id="asset-disposal" className="h3">
                {t('asset.disposal.heading')}
              </h2>
              <dl className={styles['facts']}>
                <div>
                  <dt>{t('asset.disposal.date')}</dt>
                  <dd>{date(asset.disposal.date)}</dd>
                </div>
                <div>
                  <dt>{t('asset.disposal.kind')}</dt>
                  <dd>{t(`asset.disposal.kind.${asset.disposal.kind}`)}</dd>
                </div>
                {(asset.disposal.kind === 'sold' || asset.disposal.kind === 'returned') && (
                  <div>
                    <dt>{t(asset.disposal.kind === 'returned' ? 'asset.disposal.refund' : 'asset.disposal.proceeds')}</dt>
                    <dd className="num">{money(asset.disposal.proceeds, baseCurrency)}</dd>
                  </div>
                )}
                <div>
                  <dt>{t('asset.disposal.bookValue')}</dt>
                  <dd className="num">{money(asset.disposal.bookValue, baseCurrency)}</dd>
                </div>
                <div>
                  <dt>{t('asset.disposal.entries')}</dt>
                  <dd>
                    <ul className="stack-sm">
                      <li>
                        {t('asset.disposal.entry.depreciation')} <EntryLink id={asset.disposal.depreciationEntryId} />
                      </li>
                      <li>
                        {t('asset.disposal.entry.bookValue')} <EntryLink id={asset.disposal.bookValueEntryId} />
                      </li>
                    </ul>
                  </dd>
                </div>
              </dl>
            </section>
          )}
          <section className="stack-sm" aria-labelledby="asset-facts">
            <h2 id="asset-facts" className="h3">
              {t('asset.detail.facts')}
            </h2>
            <dl className={styles['facts']}>
              <div>
                <dt>{t('assets.col.acquired')}</dt>
                <dd>{date(asset.acquisitionDate)}</dd>
              </div>
              <div>
                <dt>{t('assets.col.inService')}</dt>
                <dd>{date(asset.inServiceDate)}</dd>
              </div>
              <div>
                <dt>{t('assets.col.cost')}</dt>
                <dd className="num">{money(asset.cost, baseCurrency)}</dd>
              </div>
              <div>
                <dt>{t('assets.col.life')}</dt>
                <dd>{t('assets.life.years', { years: asset.usefulLifeYears })}</dd>
              </div>
              <div>
                <dt>{t('asset.detail.method')}</dt>
                <dd>{t(`asset.detail.method.${asset.method}`)}</dd>
              </div>
              <div>
                <dt>{t('asset.detail.supplier')}</dt>
                <dd>
                  <Supplier name={asset.supplierName} address={asset.supplierAddress} />
                </dd>
              </div>
              {asset.receiptId !== null && (
                <div>
                  <dt>{t('asset.detail.receipt')}</dt>
                  <dd>
                    <Link to="/receipts/$receiptId" params={{ receiptId: asset.receiptId }}>
                      {asset.receiptLine === null ? t('assets.receipt.open') : t('asset.detail.receiptLine', { line: asset.receiptLine })}
                    </Link>
                  </dd>
                </div>
              )}
            </dl>
          </section>
          <section className="stack-sm" aria-labelledby="asset-plan">
            <h2 id="asset-plan" className="h3">
              {t('asset.detail.plan')}
            </h2>
            <p className="hint">
              {t('asset.detail.plan.note')}
              {asset.disposal !== null && ` ${t('asset.disposal.planNote')}`}
            </p>
            <div className="table-wrap" role="region" tabIndex={0} aria-label={caption}>
              <table data-testid="asset-plan">
                <caption className="visually-hidden">{caption}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('asset.detail.plan.year')}</th>
                    <th scope="col" className="num">
                      {t('asset.detail.plan.amount')}
                    </th>
                    <th scope="col" className="num">
                      {t('asset.detail.plan.remaining')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {asset.plan.map((row) => (
                    <tr key={row.year}>
                      <th scope="row">{row.year}</th>
                      <td className="num">
                        <DepreciationCell amount={row.amount} posted={row.posted} label={t('asset.detail.plan.posted.link', { year: row.year })} />
                      </td>
                      <td className="num">{money(row.remainingValue, baseCurrency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <InquiryPanel subject={{ kind: 'asset', id: asset.id }} />
        </div>
      )}
    </>
  );
}
