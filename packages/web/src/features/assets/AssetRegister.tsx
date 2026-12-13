import { Link, useNavigate } from '@tanstack/react-router';
import { useMutation } from '@tanstack/react-query';
import { useId, useState } from 'react';
import type { CommandOutput } from '../../api/client';
import { callCommand } from '../../api/client';
import { useCan, useCommandQuery, useSession } from '../../api/hooks';
import { downloadBlob } from '../../lib/hooks';
import { useI18n } from '../../i18n';
import { todayIso } from '../../i18n/format';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { AmountFields } from '../filters/ListFilterBar';
import { FilteredEmpty, ListFilterChips, emptyListFilters, type ListFilterBarOptions, type ListFilters } from '../filters';
import { MarkOf, OpenInquiryFilter, useInquiryMarks, useOpenInquiryIds } from '../inquiries/marks';
import { ASSET_FILTER_OPTIONS, useAssetClassName, yearChoices } from './assetModel';
import { PostDepreciationDialog, assetsToPost } from './PostDepreciationDialog';
import { TakeOverCandidates } from './TakeOverCandidates';
import { TakeOverDialog } from './TakeOverDialog';
import styles from './Assets.module.css';

export type RegisterAsset = CommandOutput<'asset.list'>['assets'][number];

/** The register of the year as a file: PDF or CSV in the language of the screen (ADR-0028 section 5). The server draws it; the browser saves it. */
export function ExportButtons({ year }: { year: number }) {
  const { t, locale } = useI18n();
  const mutation = useMutation({
    mutationFn: (format: 'pdf' | 'csv') => callCommand('asset.register_export', { year, format, locale: locale === 'en' ? 'en' : 'de' }),
    onSuccess: (file) => {
      const bytes = Uint8Array.from(atob(file.contentBase64), (char) => char.charCodeAt(0));
      downloadBlob(file.fileName, new Blob([bytes], { type: file.mimeType }));
    },
  });
  return (
    <div className="cluster" role="group" aria-label={t('assets.export.label', { year: String(year) })} title={t('assets.export.note')}>
      {(['pdf', 'csv'] as const).map((format) => (
        <button key={format} type="button" className="btn btn-sm" disabled={mutation.isPending} onClick={() => mutation.mutate(format)} data-testid={`export-${format}`}>
          {t(`assets.export.${format}`)}
        </button>
      ))}
      {mutation.isError && <ErrorNotice error={mutation.error} />}
    </div>
  );
}

/** Name and address of the supplier as the register needs them: the name, and below it the address when there is one. */
export function Supplier({ name, address }: { name: string | null; address: string | null }) {
  if (name === null && address === null) return <span className="muted">–</span>;
  return (
    <div className={styles['supplier']}>
      {name !== null && <span>{name}</span>}
      {address !== null && <span className="muted">{address}</span>}
    </div>
  );
}

/** The depreciation of one year: the amount and, next to it, "gebucht" as a link to the entry, or "geplant". */
export function DepreciationCell({ amount, posted, label }: { amount: number; posted: { entryId: string; amount: number } | null; label: string }) {
  const { t, money } = useI18n();
  const { baseCurrency } = useSession().organization;
  if (posted === null) {
    return (
      <>
        {money(amount, baseCurrency)} <span className={styles['planned']}>{t('assets.planned')}</span>
      </>
    );
  }
  return (
    <>
      {money(posted.amount, baseCurrency)}{' '}
      <Link to="/journal/$entryId" params={{ entryId: posted.entryId }} className={styles['postedLink']} aria-label={label}>
        {t('assets.posted')}
      </Link>
    </>
  );
}

/** A draft or a void asset is marked; an active one needs no mark. */
export function StateMark({ state }: { state: RegisterAsset['state'] }) {
  const { t } = useI18n();
  if (state === 'active') return null;
  return <span className={`status ${state === 'void' ? 'status-r-rejected' : 'status-r-needs_review'}`}>{t(`assets.state.${state}`)}</span>;
}

/**
 * The asset register of a year (ADR-0028, § 7 Abs 3 EStG): every asset with its acquisition, cost, supplier, useful life, the
 * depreciation of the year and the remaining value at its end. The depreciation is either posted (linked to its entry) or still planned: each is marked.
 * From 1 December of the year, with the right to post, the depreciation of the year can be posted from here.
 */
export function AssetRegister({ year, filters = emptyListFilters(), onFilters = () => undefined }: { year: number; filters?: ListFilters; onFilters?: (next: ListFilters) => void }) {
  const i18n = useI18n();
  const { t, money, date, locale } = i18n;
  const amountSet = filters.amountFrom !== undefined || filters.amountTo !== undefined;
  const navigate = useNavigate();
  const yearId = useId();
  const { baseCurrency } = useSession().organization;
  const barOptions: ListFilterBarOptions = { ...ASSET_FILTER_OPTIONS, dateLabel: t('assets.col.acquired'), currency: baseCurrency };
  const className = useAssetClassName();
  const list = useCommandQuery('asset.list', { year, includeDrafts: true, ...(filters.amountFrom !== undefined && { amountFrom: filters.amountFrom }), ...(filters.amountTo !== undefined && { amountTo: filters.amountTo }) }, { staleTime: 0 });
  const go = (next: number): void => void navigate({ to: '/assets', search: ((previous: Record<string, unknown>) => ({ ...previous, year: next })) as never });
  const years = yearChoices(year, new Date().getFullYear());
  // The register of a year comes whole, so "with an open inquiry" drops the other rows here; the server names the ids (up to 500).
  const [withInquiry, setWithInquiry] = useState(false);
  const openInquiries = useOpenInquiryIds('asset', withInquiry);
  const withOpen = new Set(openInquiries.data?.ids ?? []);
  const registered = list.data?.assets ?? [];
  const assets = withInquiry ? registered.filter((asset) => withOpen.has(asset.id)) : registered;
  const marks = useInquiryMarks('asset', registered.map((asset) => asset.id));
  const caption = t('assets.table.caption', { year: String(year) });
  const canPost = useCan('ledger:post');
  const [posting, setPosting] = useState(false);
  const [takingOver, setTakingOver] = useState(false);
  const proposals = useCommandQuery('asset.take_over_candidates', {}, { staleTime: 0 });
  const carryOverDate = proposals.data?.carryOverDate ?? null;
  const open = assetsToPost(registered);
  const reached = todayIso() >= `${year}-12-01`;
  const anyPosted = registered.some((asset) => asset.posted !== null);

  return (
    <>
      <PageHeader title={t('assets.title')} lead={t('assets.lead')} />
      <div className={styles['toolbar']}>
        <div className="cluster">
          <button type="button" className="btn btn-sm" onClick={() => go(year - 1)} aria-label={t('assets.year.prev')}>
            ‹
          </button>
          <div className="field">
            <label htmlFor={yearId} className="visually-hidden">
              {t('assets.year')}
            </label>
            <select id={yearId} className="select" value={year} onChange={(event) => go(Number(event.target.value))}>
              {years.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => go(year + 1)} aria-label={t('assets.year.next')}>
            ›
          </button>
        </div>
        {list.data !== undefined && registered.some((asset) => asset.state === 'active') && <ExportButtons year={year} />}
        <OpenInquiryFilter checked={withInquiry} onChange={setWithInquiry} capped={openInquiries.data?.capped === true} />
        {proposals.data !== undefined && canPost && carryOverDate !== null && (
          <button type="button" className="btn" onClick={() => setTakingOver(true)} data-testid="take-over-asset">
            {t('asset.takeOver.button')}
          </button>
        )}
        {list.data !== undefined && canPost && open.length > 0 && reached && (
          <button type="button" className="btn btn-primary" onClick={() => setPosting(true)} data-testid="post-depreciation">
            {t('assets.post.button', { year: String(year) })}
          </button>
        )}
      </div>
      <section className="stack-sm" aria-label={t('assets.filter.label')} data-testid="asset-filters">
        <AmountFields value={filters} onChange={onFilters} locale={locale} />
        <ListFilterChips value={filters} onChange={onFilters} options={barOptions} />
      </section>
      {proposals.data !== undefined && canPost && carryOverDate === null && (
        <p className="hint" data-testid="take-over-unavailable">
          {t('asset.takeOver.unavailable')}
        </p>
      )}
      {list.data !== undefined && canPost && open.length > 0 && !reached && (
        <p className="hint" data-testid="post-depreciation-later">
          {t('assets.post.later', { year: String(year) })}
        </p>
      )}
      {list.data !== undefined && open.length === 0 && anyPosted && (
        <p className="hint" data-testid="post-depreciation-done">
          {t('assets.post.allDone', { year: String(year) })}
        </p>
      )}
      {takingOver && carryOverDate !== null && <TakeOverDialog carryOverDate={carryOverDate} onClose={() => setTakingOver(false)} />}
      {posting && <PostDepreciationDialog year={year} assets={open} onClose={() => setPosting(false)} />}
      {openInquiries.isError && <ErrorNotice error={openInquiries.error} />}
      {list.isError && <ErrorNotice error={list.error} />}
      {proposals.data !== undefined && <TakeOverCandidates candidates={proposals.data.candidates} carryOverDate={carryOverDate} />}
      {list.isPending && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {list.data !== undefined && (
        <div className="stack">
          <p className="hint" data-testid="assets-planned-note">
            {t('assets.note.planned')}
          </p>
          {assets.length === 0 && amountSet && !withInquiry ? (
            <FilteredEmpty onClear={() => onFilters(emptyListFilters())} />
          ) : assets.length === 0 ? (
            <p className="muted" data-testid="assets-empty">
              {registered.length > 0 ? t('inq.filter.none') : t('assets.empty', { year: String(year) })}
            </p>
          ) : (
            <div className="table-wrap" role="region" tabIndex={0} aria-label={caption}>
              <table className={styles['table']}>
                <caption className="visually-hidden">{caption}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('assets.col.designation')}</th>
                    <th scope="col">{t('assets.col.class')}</th>
                    <th scope="col">{t('assets.col.acquired')}</th>
                    <th scope="col">{t('assets.col.inService')}</th>
                    <th scope="col">{t('assets.col.supplier')}</th>
                    <th scope="col" className="num">
                      {t('assets.col.cost')}
                    </th>
                    <th scope="col" className="num">
                      {t('assets.col.life')}
                    </th>
                    <th scope="col" className="num">
                      {t('assets.col.depreciation', { year: String(year) })}
                    </th>
                    <th scope="col" className="num">
                      {t('assets.col.remaining', { year: String(year) })}
                    </th>
                    <th scope="col">{t('assets.col.links')}</th>
                  </tr>
                </thead>
                <tbody>
                  {assets.map((asset) => (
                    <tr key={asset.id} data-testid="asset-row">
                      <th scope="row">
                        <div className={styles['name']}>
                          <Link to="/assets/$assetId" params={{ assetId: asset.id }}>
                            {asset.designation}
                          </Link>
                          <MarkOf marks={marks} id={asset.id} />
                          <StateMark state={asset.state} />
                          {asset.carriedOver !== null && (
                            <span className="status status-r-imported" data-testid="asset-taken-over">
                              {t('asset.takenOver.mark')}
                            </span>
                          )}
                        </div>
                        {asset.disposal !== null && (
                          <div className={styles['disposed']} data-testid="asset-disposed">
                            <span className="status status-r-needs_review">{t(`asset.disposed.${asset.disposal.kind}`, { date: date(asset.disposal.date) })}</span>
                            <span className="muted">{t('asset.disposed.bookValue', { amount: money(asset.disposal.bookValue, baseCurrency) })}</span>
                          </div>
                        )}
                      </th>
                      <td>{className(asset.assetClass)}</td>
                      <td>{date(asset.acquisitionDate)}</td>
                      <td>{date(asset.inServiceDate)}</td>
                      <td>
                        <Supplier name={asset.supplierName} address={asset.supplierAddress} />
                      </td>
                      <td className="num">{money(asset.cost, baseCurrency)}</td>
                      <td className="num">{t('assets.life.years', { years: asset.usefulLifeYears })}</td>
                      <td className="num">
                        <DepreciationCell amount={asset.depreciation} posted={asset.posted} label={t('assets.posted.link', { designation: asset.designation })} />
                      </td>
                      <td className="num">{money(asset.remainingValue, baseCurrency)}</td>
                      <td>
                        <div className={styles['links']}>
                          {asset.receiptId !== null && (
                            <Link to="/receipts/$receiptId" params={{ receiptId: asset.receiptId }} className="btn btn-sm" aria-label={t('assets.receipt.openLabel', { designation: asset.designation })}>
                              {t('assets.receipt.open')}
                            </Link>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
                {!withInquiry && (
                <tfoot>
                  <tr className={styles['sum']} data-testid="asset-totals">
                    <th scope="row" colSpan={5}>
                      {t('assets.totals')}
                      {amountSet && <span data-testid="asset-totals-filtered"> ({t('assets.filtered')})</span>}
                    </th>
                    <td className="num">{money(list.data.totals.cost, baseCurrency)}</td>
                    <td />
                    <td className="num">
                      {money(list.data.totals.depreciation, baseCurrency)} <span className={styles['planned']}>{t('assets.planned')}</span>
                      {list.data.totals.posted > 0 && (
                        <>
                          <br />
                          <span className={styles['planned']} data-testid="asset-totals-posted">
                            {t('assets.totals.posted', { amount: money(list.data.totals.posted, baseCurrency) })}
                          </span>
                        </>
                      )}
                    </td>
                    <td className="num">{money(list.data.totals.remainingValue, baseCurrency)}</td>
                    <td />
                  </tr>
                </tfoot>
                )}
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}
