import { Fragment, useId, useState } from 'react';
import { useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { OriginalFile } from './ExceptionParts';

/** The identity of a combination of the account mapping, as the form and the commands have it. */
export interface PositionsIdentity {
  readonly accountId: string;
  readonly taxType: string;
  readonly taxSetId: string | null;
  readonly ratePercent: number;
  /** `income`: the row of a revenue voucher (ADR-0045 slice 4); absent: the expense row. */
  readonly direction?: 'income';
}

const COLUMNS = 9;

/**
 * The single voucher positions behind a combination of the account mapping, in a dialog: loaded when it opens, read-only. Opening it
 * changes nothing in the form behind it, which keeps its unsaved choices.
 */
export function PositionsDialog({ title, identity, onClose }: { title: string; identity: PositionsIdentity; onClose: () => void }) {
  const { t, date, amount, money } = useI18n();
  const { baseCurrency } = useSession().organization;
  const titleId = useId();
  const read = useCommandQuery('import_draft.account_mapping_positions', identity, { staleTime: 0 });
  const [shown, setShown] = useState<string | null>(null);
  const caption = t('import.positions.caption', { title });
  // The currency is named only when it is not the base currency.
  const show = (currency: string, minor: number): string => (currency === baseCurrency ? amount(minor, currency) : money(minor, currency));
  return (
    <Dialog
      open
      onClose={onClose}
      labelledBy={titleId}
      wide="table"
      footer={
        <div className="cluster">
          <button type="button" className="btn" onClick={onClose} data-testid="import-positions-close">
            {t('common.close')}
          </button>
        </div>
      }
    >
      <div className="stack" data-testid="import-positions">
        <h2 id={titleId} className="h3">
          {title}
        </h2>
        {read.isError && <ErrorNotice error={read.error} />}
        {read.isPending && (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        )}
        {read.data !== undefined && read.data.positions.length === 0 && <p className="muted">{t('import.positions.empty')}</p>}
        {read.data !== undefined && read.data.positions.length > 0 && (
          <>
            <p className="muted">{read.data.truncated ? t('import.positions.truncated', { shown: read.data.positions.length, total: read.data.total }) : t('import.positions.count', { count: read.data.total })}</p>
            <div className="table-wrap" role="region" tabIndex={0} aria-label={caption}>
              <table>
                <caption className="visually-hidden">{caption}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('import.positions.col.date')}</th>
                    <th scope="col">{t('import.positions.col.supplier')}</th>
                    <th scope="col">{t('import.positions.col.number')}</th>
                    <th scope="col">{t('import.positions.col.text')}</th>
                    <th scope="col" className="num">
                      {t('import.positions.col.net')}
                    </th>
                    <th scope="col" className="num">
                      {t('import.positions.col.tax')}
                    </th>
                    <th scope="col" className="num">
                      {t('import.positions.col.gross')}
                    </th>
                    <th scope="col">{t('import.positions.col.payment')}</th>
                    <th scope="col">{t('import.positions.col.original')}</th>
                  </tr>
                </thead>
                <tbody>
                  {read.data.positions.map((position) => (
                    <Fragment key={position.sourceId}>
                      <tr data-testid="import-position">
                        <td>{date(position.date)}</td>
                        <td>{position.supplierName ?? <span className="muted">–</span>}</td>
                        <td>{position.documentNumber ?? <span className="muted">–</span>}</td>
                        <td>{position.text === '' ? <span className="muted">–</span> : position.text}</td>
                        <td className="num">{show(position.currency, position.net)}</td>
                        <td className="num">{show(position.currency, position.tax)}</td>
                        <td className="num">{show(position.currency, position.gross)}</td>
                        <td>{t(`import.positions.payment.${position.payment}`)}</td>
                        <td>
                          {position.hasFile ? (
                            <button type="button" className="btn btn-sm" aria-expanded={shown === position.sourceId} onClick={() => setShown((current) => (current === position.sourceId ? null : position.sourceId))}>
                              {shown === position.sourceId ? t('import.positions.hideOriginal') : t('import.positions.showOriginal')}
                            </button>
                          ) : position.template?.hasFile === true ? (
                            // the voucher has no file of its own: the document hangs on the recurring voucher it was made from
                            <button type="button" className="btn btn-sm" aria-expanded={shown === position.sourceId} onClick={() => setShown((current) => (current === position.sourceId ? null : position.sourceId))}>
                              {shown === position.sourceId ? t('import.positions.hideTemplateOriginal') : t('import.positions.showTemplateOriginal')}
                            </button>
                          ) : (
                            <span className="muted">{t('import.positions.noFile')}</span>
                          )}
                          {position.template !== null && (
                            <p className="hint" data-testid="import-position-template">
                              {t('import.positions.template', { name: position.template.name })}
                            </p>
                          )}
                        </td>
                      </tr>
                      {shown === position.sourceId && (position.hasFile || position.template?.hasFile === true) && (
                        <tr>
                          <td colSpan={COLUMNS}>
                            <OriginalFile item={{ sourceKind: 'voucher', sourceId: position.hasFile ? position.voucherId : (position.template as { voucherId: string }).voucherId }} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
