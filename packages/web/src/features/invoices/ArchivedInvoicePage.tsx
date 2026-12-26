import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { fetchFileBytes } from '../../api/files';
import { useCan, useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { downloadBlob } from '../../lib/hooks';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Icon } from '../../ui/Icon';
import { PageHeader } from '../../ui/PageHeader';
import { NoteJump } from '../notes/NoteJump';
import { RecordNote } from '../notes/RecordNote';
import { DocumentViewer } from '../receipts/viewer/DocumentViewer';
import { archiveAmount, archiveTypeWord } from './archiveModel';
import { TitleEditor } from './TitleEditor';
import { useIssuedPdfShown } from './useIssuedPdfShown';
import styles from './Invoices.module.css';

function Back() {
  const { t } = useI18n();
  return (
    <Link to="/invoices" search={{ tab: 'archive' }} className="btn btn-sm">
      {t('archive.back')}
    </Link>
  );
}

/** One invoice of the old system (ADR-0067): what it said, its PDF and the entries of its payments. Nothing on this page changes the record; only its title, beside it (ADR-0068). */
export function ArchivedInvoicePage({ archivedId }: { archivedId: string }) {
  const i18n = useI18n();
  const { t, money, date, percentBp } = i18n;
  const baseCurrency = useSession().organization.baseCurrency;
  const query = useCommandQuery('archived_invoice.get', { id: archivedId }, { staleTime: 30_000 });
  const [pdfShown, setPdfShown] = useIssuedPdfShown();
  const [downloading, setDownloading] = useState(false);
  const [downloadFailed, setDownloadFailed] = useState<unknown>(undefined);
  const pdfRegionId = useId();
  const noteId = useId();
  const canWrite = useCan('invoices:write');

  if (query.isError || query.data === undefined) {
    return (
      <>
        <PageHeader title={t('archive.page.title')} actions={<Back />} />
        {query.isError ? (
          <ErrorNotice error={query.error} />
        ) : (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        )}
      </>
    );
  }
  const { invoice, entries } = query.data;
  const type = archiveTypeWord(i18n, invoice.sourceType);
  const fileName = `${invoice.number ?? 'rechnung'}.pdf`;
  const amount = (value: number | null): string => archiveAmount(i18n, value, invoice.currency);
  const customer = invoice.contactName ?? invoice.customerName ?? '–';
  const service = invoice.serviceFrom === null ? null : invoice.serviceTo === null || invoice.serviceTo === invoice.serviceFrom ? date(invoice.serviceFrom) : `${date(invoice.serviceFrom)} – ${date(invoice.serviceTo)}`;
  const download = async (fileId: string): Promise<void> => {
    setDownloading(true);
    setDownloadFailed(undefined);
    try {
      const { bytes } = await fetchFileBytes(fileId, undefined, { download: true });
      downloadBlob(fileName, new Blob([bytes], { type: 'application/pdf' }));
    } catch (error) {
      setDownloadFailed(error);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <>
      <PageHeader
        title={invoice.number ?? t('archive.page.titleNoNumber')}
        mark={<NoteJump text={invoice.note?.text} target={noteId} />}
        below={<TitleEditor id={invoice.id} kind="archived_invoice" title={invoice.title} />}
        lead={
          <>
            <span className="status status-draft">{t('archive.tag')}</span>
            {type !== null && (
              <span className="status status-draft" data-testid="archive-type">
                {' '}
                {type}
              </span>
            )}
          </>
        }
        actions={<Back />}
      />
      <div className={styles['issued']} data-pdf={pdfShown && invoice.fileId !== null ? 'shown' : 'hidden'}>
        <div className="stack-lg">
          <Alert kind="info" live={false}>
            <span data-testid="archive-note">{t('archive.page.note')}</span>
          </Alert>
          <section className="card stack" aria-labelledby="archive-facts">
            <h2 id="archive-facts" className="h3">
              {t('invoice.view.facts')}
            </h2>
            <dl className={styles['facts']}>
              <div>
                <dt>{t('invoice.customer')}</dt>
                <dd>
                  {invoice.contactId === null ? (
                    <span>{customer}</span>
                  ) : (
                    <Link to="/contacts/$contactId" params={{ contactId: invoice.contactId }}>
                      {customer}
                    </Link>
                  )}
                  {invoice.buyerAddress !== null && (
                    <div data-testid="buyer-address" style={{ whiteSpace: 'pre-line' }}>
                      <span className="muted">{t('invoice.imported.address')}</span>
                      {'\n'}
                      {invoice.buyerAddress}
                    </div>
                  )}
                </dd>
              </div>
              <div>
                <dt>{t('invoice.issueDate')}</dt>
                <dd>{date(invoice.issueDate, 'long')}</dd>
              </div>
              {service !== null && (
                <div>
                  <dt>{t('invoice.view.service')}</dt>
                  <dd>{service}</dd>
                </div>
              )}
              <div>
                <dt>{t('invoice.dueDate')}</dt>
                <dd>{invoice.dueDate === null ? '–' : date(invoice.dueDate)}</dd>
              </div>
            </dl>
          </section>

          <section className="card stack" aria-labelledby="archive-lines">
            <h2 id="archive-lines" className="h3">
              {t('invoice.lines')}
            </h2>
            {invoice.headerText !== null && <p style={{ whiteSpace: 'pre-line' }}>{invoice.headerText}</p>}
            {invoice.lines.length === 0 ? (
              <p className="muted">{t('archive.lines.none')}</p>
            ) : (
              <div className="table-wrap" role="region" tabIndex={0} aria-label={t('invoice.lines')}>
                <table data-testid="archive-lines">
                  <caption className="visually-hidden">{t('invoice.lines')}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{t('archive.lines.description')}</th>
                      <th scope="col" className="num">
                        {t('archive.lines.net')}
                      </th>
                      <th scope="col" className="num">
                        {t('archive.lines.tax')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoice.lines.map((line, index) => (
                      <tr key={index}>
                        <th scope="row" style={{ whiteSpace: 'pre-line', fontWeight: 'normal' }}>
                          {line.description}
                        </th>
                        <td className="num">{amount(line.net)}</td>
                        <td className="num">
                          {amount(line.tax)}
                          {line.rateBp !== null && <div className="muted">{percentBp(line.rateBp)}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <dl className={styles['totals']}>
              <div>
                <dt>{t('archive.totals.net')}</dt>
                <dd className="num">{amount(invoice.netTotal)}</dd>
              </div>
              <div>
                <dt>{t('archive.totals.tax')}</dt>
                <dd className="num">{amount(invoice.taxTotal)}</dd>
              </div>
              <div className={styles['grand']}>
                <dt>{t('invoice.totals.gross')}</dt>
                <dd className="num" data-testid="archive-gross">
                  {amount(invoice.grossTotal)}
                </dd>
              </div>
            </dl>
            {invoice.footerText !== null && <p style={{ whiteSpace: 'pre-line' }}>{invoice.footerText}</p>}
          </section>

          <section className="card stack" aria-labelledby="archive-entries">
            <h2 id="archive-entries" className="h3">
              {t('archive.entries.title')}
            </h2>
            {entries.length === 0 ? (
              <p className="muted">{t('archive.entries.none')}</p>
            ) : (
              <div className="table-wrap" role="region" tabIndex={0} aria-label={t('archive.entries.title')}>
                <table data-testid="archive-entries">
                  <caption className="visually-hidden">{t('archive.entries.title')}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{t('journal.col.date')}</th>
                      <th scope="col" className="num">
                        {t('payment.amount')}
                      </th>
                      <th scope="col">{t('payment.entry')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {entries.map((entry) => (
                      <tr key={entry.id}>
                        <td>{date(entry.date)}</td>
                        <td className="num">{money(entry.amount, baseCurrency)}</td>
                        <td>
                          <Link to="/journal/$entryId" params={{ entryId: entry.id }}>
                            {entry.sequenceNo === null ? t('payment.entry.open') : t('journal.detail.numbered', { number: entry.sequenceNo })}
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>

        <div className={styles['issuedPdf']} data-pdf={pdfShown && invoice.fileId !== null ? 'shown' : 'hidden'}>
          {invoice.fileId === null ? (
            <p className="muted" data-testid="archive-no-pdf">
              {t('archive.page.noPdf')}
            </p>
          ) : (
            <div className="stack-sm" style={pdfShown ? { height: '100%' } : undefined}>
              <div className={pdfShown ? 'cluster' : 'stack-sm'}>
                <button type="button" className="btn" disabled={downloading} onClick={() => void download(invoice.fileId as string)} data-testid="download-pdf">
                  <Icon name="download" />
                  <span>{t('invoice.view.download')}</span>
                </button>
                <button type="button" className="btn" aria-expanded={pdfShown} aria-controls={pdfRegionId} onClick={() => setPdfShown(!pdfShown)} data-testid="toggle-pdf">
                  {pdfShown ? t('invoice.preview.hide') : t('invoice.preview.show')}
                </button>
              </div>
              {downloadFailed !== undefined && <ErrorNotice error={downloadFailed} />}
              <div id={pdfRegionId} style={{ flex: 1, minHeight: 0 }}>
                {pdfShown && <DocumentViewer fileId={invoice.fileId} mimeType="application/pdf" fileName={fileName} />}
              </div>
            </div>
          )}
        </div>
      </div>
      <div id={noteId} hidden={!canWrite && invoice.note === null} style={{ marginTop: 'var(--space-5)' }}>
        <RecordNote kind="archived_invoice" id={invoice.id} note={invoice.note ?? null} noteVersion={invoice.noteVersion ?? 0} />
      </div>
    </>
  );
}
