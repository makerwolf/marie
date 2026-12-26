import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import type { CommandOutput } from '../../api/client';
import { ApiError } from '../../api/errors';
import { useCommandMutation, useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { todayIso } from '../../i18n/format';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { parseMoneyText } from '../../lib/moneyInput';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Dialog } from '../../ui/Dialog';
import styles from './Assets.module.css';

type Asset = CommandOutput<'asset.get'>;

/** Refreshes everything a disposal or its undoing changes. */
export async function invalidateAfterDisposal(client: ReturnType<typeof useQueryClient>): Promise<void> {
  for (const name of ['asset.get', 'asset.list', 'asset.dispose_preview', 'overview.get', 'journal.list']) await client.invalidateQueries({ queryKey: ['command', name] });
}

/**
 * Disposing of an asset (ADR-0028, section 4): date, sold, scrapped or returned to the supplier, the net proceeds of a sale or the net refund. Before the person confirms,
 * the figures of what would be posted come from `asset.dispose_preview` on the server (including carried-over assets).
 * Afterwards the result with links to the entries. A withdrawal into private assets is not built (Q-56) and says so.
 */
export function DisposeDialog({ asset, onClose }: { asset: Asset; onClose: () => void }) {
  const { t, money, date } = useI18n();
  const titleId = useId();
  const client = useQueryClient();
  const { baseCurrency } = useSession().organization;
  const [dateText, setDateText] = useState(isoToInput(todayIso()));
  const [kind, setKind] = useState<'sold' | 'scrapped' | 'returned'>('sold');
  const [proceedsText, setProceedsText] = useState('');
  const [tried, setTried] = useState(false);
  const dispose = useCommandMutation('asset.dispose', { onSuccess: () => invalidateAfterDisposal(client) });

  const parsedDate = parseDateText(dateText);
  const isoDate = parsedDate.ok ? parsedDate.iso : undefined;
  // goods can go back before they were ever used
  const returned = kind === 'returned';
  const dateBeforeService = isoDate !== undefined && isoDate < (returned ? asset.acquisitionDate : asset.inServiceDate);
  const withProceeds = kind !== 'scrapped';
  const proceeds = proceedsText.trim() === '' ? undefined : parseMoneyText(proceedsText);
  const proceedsBad = withProceeds && proceeds !== undefined && !proceeds.ok;
  const previewValid = isoDate !== undefined && !dateBeforeService;
  const previewQuery = useCommandQuery(
    'asset.dispose_preview',
    { id: asset.id, date: isoDate ?? asset.inServiceDate, kind },
    { enabled: previewValid },
  );
  const preview = previewValid ? (previewQuery.data ?? null) : null;
  const year = preview !== null ? String(preview.year) : (isoDate?.slice(0, 4) ?? '');
  const result = dispose.data;

  const submit = (): void => {
    setTried(true);
    if (isoDate === undefined || dateBeforeService || proceedsBad) return;
    const minor = withProceeds && proceeds?.ok === true ? proceeds.minor : undefined;
    dispose.mutate({ id: asset.id, date: isoDate, kind, ...(minor !== undefined && { proceeds: minor }) });
  };

  const activeError = dispose.isError ? dispose.error : (previewValid && previewQuery.isError ? previewQuery.error : null);
  const code = activeError instanceof ApiError ? activeError.code : undefined;

  return (
    <Dialog
      open
      onClose={onClose}
      labelledBy={titleId}
      wide
      footer={
        <div className="cluster">
          {result === undefined && (
            <button type="submit" form="dispose-form" className="btn btn-primary" disabled={dispose.isPending} data-testid="confirm-dispose">
              {dispose.isPending ? t('asset.dispose.working') : t('asset.dispose.confirm')}
            </button>
          )}
          <button type="button" className="btn" onClick={onClose} disabled={dispose.isPending}>
            {result === undefined ? t('common.cancel') : t('common.close')}
          </button>
        </div>
      }
    >
      <div className="stack">
        <h2 id={titleId}>{t('asset.dispose.title', { designation: asset.designation })}</h2>
        {result === undefined ? (
          <form
            id="dispose-form"
            className="stack"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <DateField
              label={t('asset.dispose.date')}
              text={dateText}
              onTextChange={setDateText}
              required
              error={tried && dateBeforeService ? t(returned ? 'asset.dispose.date.error.returned' : 'asset.dispose.date.error') : tried && !parsedDate.ok ? t('form.required') : undefined}
            />
            <fieldset>
              <legend>{t('asset.dispose.kind')}</legend>
              <div className="stack-sm">
                {(['sold', 'scrapped', 'returned'] as const).map((value) => (
                  <label key={value} className="choice">
                    <input type="radio" name="disposal-kind" value={value} checked={kind === value} onChange={() => setKind(value)} />
                    <span>
                      <strong>{t(`asset.dispose.kind.${value}`)}</strong>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            {withProceeds && (
              <div className="field">
                <label htmlFor="dispose-proceeds">{t(returned ? 'asset.dispose.proceeds.returned' : 'asset.dispose.proceeds')}</label>
                <input
                  id="dispose-proceeds"
                  className="input"
                  inputMode="decimal"
                  autoComplete="off"
                  value={proceedsText}
                  onChange={(event) => setProceedsText(event.target.value)}
                  aria-invalid={proceedsBad ? true : undefined}
                  aria-describedby="dispose-proceeds-hint"
                  style={{ maxWidth: '12rem' }}
                />
                <div id="dispose-proceeds-hint" className="hint">
                  {t('asset.dispose.proceeds.hint')}
                </div>
                {proceedsBad && <div className="field-error">{t('asset.dispose.proceeds.error')}</div>}
              </div>
            )}
            <p className="hint">{t('asset.dispose.withdrawal')}</p>
            <p className="hint">{t(returned ? 'asset.dispose.refund' : 'asset.dispose.income')}</p>
            {preview !== null && isoDate !== undefined && (
              <section className="stack-sm" aria-labelledby="dispose-preview" data-testid="dispose-preview">
                <h3 id="dispose-preview" className="h3">
                  {t('asset.dispose.preview')}
                </h3>
                <dl className={styles['facts']}>
                  <div>
                    <dt>{preview.depreciationPosted ? t('asset.dispose.preview.depreciationPosted', { year }) : t('asset.dispose.preview.depreciation', { year, date: date(isoDate) })}</dt>
                    <dd className="num" data-testid="dispose-preview-depreciation">
                      {preview.depreciationPosted ? '–' : money(preview.depreciation, baseCurrency)}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('asset.dispose.preview.bookValue')}</dt>
                    <dd className="num" data-testid="dispose-preview-book-value">
                      {money(preview.bookValue, baseCurrency)}
                    </dd>
                  </div>
                </dl>
                <p className="hint">{t(returned ? 'asset.dispose.preview.assumption.returned' : 'asset.dispose.preview.assumption')}</p>
              </section>
            )}
            {activeError !== null && (
              <div className="stack-sm">
                <ErrorNotice error={activeError} />
                {(code === 'depreciation_after_disposal' || code === 'depreciation_missing') && (
                  <p className="hint" data-testid="dispose-hint">
                    {t(`asset.dispose.hint.${code}`)}{' '}
                    {code === 'depreciation_after_disposal' && (
                      <Link to="/assets/$assetId" params={{ assetId: asset.id }}>
                        {t('asset.dispose.hint.assetLink')}
                      </Link>
                    )}
                    {code === 'depreciation_missing' && (
                      <Link to="/assets" search={{ year: Number(year) || new Date().getFullYear() }}>
                        {t('asset.dispose.hint.link')}
                      </Link>
                    )}
                  </p>
                )}
              </div>
            )}
          </form>
        ) : (
          <div className="stack" data-testid="dispose-result">
            <Alert kind="ok" title={t('asset.dispose.done', { kind: t(`asset.disposal.kind.${result.kind}`), date: date(result.date) })} />
            <ul className="stack-sm">
              <li>
                {t('asset.dispose.done.depreciation', { amount: money(result.depreciation, baseCurrency) })} <EntryLink id={result.depreciationEntryId} />
              </li>
              <li>
                {t('asset.dispose.done.bookValue', { amount: money(result.bookValue, baseCurrency) })} <EntryLink id={result.bookValueEntryId} />
              </li>
            </ul>
          </div>
        )}
      </div>
    </Dialog>
  );
}

export function EntryLink({ id }: { id: string | null }) {
  const { t } = useI18n();
  if (id === null) return <span className="muted">{t('asset.dispose.done.noEntry')}</span>;
  return (
    <Link to="/journal/$entryId" params={{ entryId: id }}>
      {t('asset.dispose.done.entry')}
    </Link>
  );
}
