import { Link } from '@tanstack/react-router';
import { useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { DepreciationCell, StateMark, Supplier } from './AssetRegister';
import { useAssetClassName } from './assetModel';
import styles from './Assets.module.css';

/** One asset with its whole plan: for every year the planned depreciation and what is left at its end. */
export function AssetDetail({ assetId }: { assetId: string }) {
  const { t, money, date } = useI18n();
  const { baseCurrency } = useSession().organization;
  const className = useAssetClassName();
  const query = useCommandQuery('asset.get', { id: assetId }, { staleTime: 0 });
  const asset = query.data;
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
          <PageHeader title={asset.designation} lead={className(asset.assetClass)} actions={<StateMark state={asset.state} />} />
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
            <p className="hint">{t('asset.detail.plan.note')}</p>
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
        </div>
      )}
    </>
  );
}
