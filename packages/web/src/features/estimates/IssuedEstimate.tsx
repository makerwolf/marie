import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { fetchFileBytes } from '../../api/files';
import { callCommand, type CommandOutput } from '../../api/client';
import { useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { downloadBlob } from '../../lib/hooks';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Icon } from '../../ui/Icon';
import { PageHeader } from '../../ui/PageHeader';
import { InquiryPanel } from '../inquiries/InquiryPanel';
import { addressLines } from '../contacts/model';
import { DiscountTotalsRows } from '../invoices/DocumentDiscount';
import type { Doc } from '../invoices/model';
import { Deliveries } from '../mail/Deliveries';
import { SendAction } from '../mail/SendDialog';
import { DocumentViewer } from '../receipts/viewer/DocumentViewer';
import { LineText } from '../invoices/LineText';
import { useIssuedPdfShown } from '../invoices/useIssuedPdfShown';
import styles from '../invoices/Invoices.module.css';

function StatusWord({ doc }: { doc: Doc }) {
  const { t } = useI18n();
  const klass = doc.status === 'accepted' ? 'status-posted' : doc.status === 'declined' ? 'status-r-rejected' : 'status-draft';
  return (
    <>
      <span className={`status ${klass}`}>{t(`estimates.state.${doc.status === 'accepted' || doc.status === 'declined' ? doc.status : 'issued'}`)}</span>
      {doc.expired && <span className="status status-r-rejected" data-testid="expired-marker"> {t('estimates.state.expired')}</span>}
    </>
  );
}

/** An estimate that has a number: its facts, positions, the invoices made from it, and the stored PDF. */
export function IssuedEstimate({ doc, deliveries }: { doc: Doc; deliveries?: CommandOutput<'estimate.get'>['deliveries'] }) {
  const { t, money, date, dateTime, percentBp } = useI18n();
  const client = useQueryClient();
  const navigate = useNavigate();
  const canWrite = useCan('estimates:write');
  const canConvert = useCan('invoices:write');
  const [downloading, setDownloading] = useState(false);
  const [pdfShown, setPdfShown] = useIssuedPdfShown();
  const pdfRegionId = useId();
  const [downloadFailed, setDownloadFailed] = useState<unknown>(undefined);
  const refresh = async (): Promise<void> => {
    await client.invalidateQueries({ queryKey: ['command', 'estimate.get'] });
    await client.invalidateQueries({ queryKey: ['command', 'estimate.list'] });
  };
  const mark = useMutation({
    mutationFn: (status: 'accepted' | 'declined' | 'issued') => callCommand('estimate.mark', { id: doc.id, status }),
    onSuccess: refresh,
  });
  const convert = useMutation({
    mutationFn: () => callCommand('estimate.convert', { id: doc.id }),
    onSuccess: async (result) => {
      await refresh();
      await client.invalidateQueries({ queryKey: ['command', 'invoice.list'] });
      await navigate({ to: '/invoices/$invoiceId', params: { invoiceId: result.invoice.id } });
    },
  });
  const duplicate = useMutation({
    mutationFn: () => callCommand('estimate.duplicate', { id: doc.id }),
    onSuccess: async (created) => {
      await client.invalidateQueries({ queryKey: ['command', 'estimate.list'] });
      await navigate({ to: '/estimates/$estimateId', params: { estimateId: created.id } });
    },
  });
  const fileName = `${doc.number ?? 'angebot'}.pdf`;
  const download = async (): Promise<void> => {
    if (doc.pdfFileId === null) return;
    setDownloading(true);
    setDownloadFailed(undefined);
    try {
      const { bytes } = await fetchFileBytes(doc.pdfFileId, undefined, { download: true });
      downloadBlob(fileName, new Blob([bytes], { type: 'application/pdf' }));
    } catch (error) {
      setDownloadFailed(error);
    } finally {
      setDownloading(false);
    }
  };
  const imported = doc.origin === 'import';
  // an estimate of another system without a contact cannot be converted or duplicated: both start from the contact
  const hasContact = doc.contactId !== null;
  const busy = mark.isPending || convert.isPending || duplicate.isPending;
  const made = doc.links.filter((link) => link.relation === 'converted_to' && link.fromDocumentId === doc.id);
  const error = mark.error ?? convert.error ?? duplicate.error;

  return (
    <>
      <PageHeader
        title={doc.number ?? t('estimate.view.title')}
        lead={<StatusWord doc={doc} />}
        actions={
          <>
            {doc.pdfFileId !== null && <SendAction id={doc.id} number={doc.number} kind="estimate" />}
            {canWrite && doc.status !== 'accepted' && (
              <button type="button" className="btn" disabled={busy} onClick={() => mark.mutate('accepted')} data-testid="mark-accepted">
                {t('estimate.mark.accepted')}
              </button>
            )}
            {canWrite && doc.status !== 'declined' && (
              <button type="button" className="btn" disabled={busy} onClick={() => mark.mutate('declined')} data-testid="mark-declined">
                {t('estimate.mark.declined')}
              </button>
            )}
            {canWrite && (doc.status === 'accepted' || doc.status === 'declined') && (
              <button type="button" className="btn" disabled={busy} onClick={() => mark.mutate('issued')} data-testid="mark-issued">
                {t('estimate.mark.issued')}
              </button>
            )}
            {canConvert && hasContact && (doc.status === 'issued' || doc.status === 'accepted') && (
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => convert.mutate()} data-testid="convert-estimate">
                {convert.isPending ? t('estimate.convert.working') : t('estimate.convert')}
              </button>
            )}
            {canWrite && hasContact && (
              <button type="button" className="btn" disabled={busy} onClick={() => duplicate.mutate()} data-testid="duplicate-estimate">
                {t('estimate.duplicate')}
              </button>
            )}
            <Link to="/estimates" className="btn btn-sm">
              {t('estimate.back')}
            </Link>
          </>
        }
      />
      {error !== null && <ErrorNotice error={error} />}
      <div className={styles['issued']} data-pdf={pdfShown ? 'shown' : 'hidden'}>
        <div className="stack-lg">
          {imported && (
            <Alert kind="info" live={false} title={t('estimate.imported.title')}>
              <div className="stack-sm" data-testid="imported-note">
                <span>{t(doc.pdfFileId === null ? 'estimate.imported.bodyNoPdf' : 'estimate.imported.body')}</span>
                {!hasContact && <span data-testid="imported-no-contact">{t('estimate.imported.noContact')}</span>}
              </div>
            </Alert>
          )}
          <section className="card stack" aria-labelledby="estimate-facts">
            <h2 id="estimate-facts" className="h3">
              {t('estimate.view.facts')}
            </h2>
            <dl className={styles['facts']}>
              <div>
                <dt>{t('invoice.customer')}</dt>
                <dd>
                  {doc.contactId === null ? (
                    <span>{doc.contactSnapshot?.name ?? doc.contactName}</span>
                  ) : (
                    <Link to="/contacts/$contactId" params={{ contactId: doc.contactId }}>
                      {doc.contactSnapshot?.name ?? doc.contactName}
                    </Link>
                  )}
                  {doc.contactSnapshot !== null && addressLines(doc.contactSnapshot).map((line) => <div key={line}>{line}</div>)}
                  {doc.contactSnapshot?.vatId != null && <div className="mono">{doc.contactSnapshot.vatId}</div>}
                  {imported && doc.buyerAddress !== null && (
                    <div data-testid="buyer-address" style={{ whiteSpace: 'pre-line' }}>
                      <span className="muted">{t('estimate.imported.address')}</span>
                      {'\n'}
                      {doc.buyerAddress}
                    </div>
                  )}
                </dd>
              </div>
              <div>
                <dt>{t('estimate.issueDate')}</dt>
                <dd>{date(doc.issueDate, 'long')}</dd>
              </div>
              <div>
                <dt>{t('estimate.validUntil')}</dt>
                <dd>{doc.validUntil === null ? t('estimate.issue.unlimited') : date(doc.validUntil)}</dd>
              </div>
              <div>
                <dt>{t('estimate.language')}</dt>
                <dd>{t(doc.language === 'en' ? 'invoice.language.en' : 'invoice.language.de')}</dd>
              </div>
              {doc.issuedAt !== null && (
                <div>
                  <dt>{t('estimate.view.issuedAt')}</dt>
                  <dd>{dateTime(doc.issuedAt)}</dd>
                </div>
              )}
            </dl>
            <p className="muted">{t('estimate.view.frozen')}</p>
          </section>

          <section className="card stack" aria-labelledby="estimate-lines-title">
            <h2 id="estimate-lines-title" className="h3">
              {t('invoice.lines')}
            </h2>
            <div className="table-wrap" role="region" tabIndex={0} aria-label={t('invoice.lines')}>
              <table data-testid="issued-lines">
                <thead>
                  <tr>
                    <th scope="col">{t('invoice.view.pos')}</th>
                    <th scope="col">{t('invoice.line.name')}</th>
                    <th scope="col" className="num">{t('invoice.line.quantity')}</th>
                    <th scope="col" className="num">{t('invoices.col.net')}</th>
                    <th scope="col" className="num">{t('invoice.totals.tax')}</th>
                    <th scope="col" className="num">{t('invoices.col.gross')}</th>
                  </tr>
                </thead>
                <tbody>
                  {doc.lines.map((line) => (
                    <tr key={line.position}>
                      <td>{line.position}</td>
                      <th scope="row">
                        <LineText name={line.name} description={line.description} />
                      </th>
                      <td className="num">{line.quantity} {t(`invoice.unit.${line.unit}`)}</td>
                      <td className="num">{money(line.net, doc.currency)}</td>
                      <td className="num">{money(line.tax, doc.currency)} ({percentBp(line.rateBp)})</td>
                      <td className="num">{money(line.gross, doc.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <dl className={styles['totals']}>
              <DiscountTotalsRows doc={doc} />
              {doc.totals.byRate.map((rate) => (
                <div key={rate.taxCodeKey}>
                  <dt>{t('invoice.totals.rateOnly', { rate: percentBp(rate.rateBp) })}</dt>
                  <dd>{t('invoice.totals.rateValue', { net: money(rate.net, doc.currency), tax: money(rate.tax, doc.currency) })}</dd>
                </div>
              ))}
              <div className={styles['grand']}>
                <dt>{t('invoice.totals.gross')}</dt>
                <dd className="num" data-testid="issued-gross">{money(doc.totals.gross, doc.currency)}</dd>
              </div>
            </dl>
          </section>

          <section className="card stack" aria-labelledby="estimate-invoices-title">
            <h2 id="estimate-invoices-title" className="h3">
              {t('estimate.invoices')}
            </h2>
            {made.length === 0 ? (
              <p className="muted">{t('estimate.invoices.none')}</p>
            ) : (
              <ul className="stack-sm" data-testid="estimate-invoices">
                {made.map((link) => (
                  <li key={link.toDocumentId}>
                    <Link to="/invoices/$invoiceId" params={{ invoiceId: link.toDocumentId }}>
                      {link.toNumber ?? t('estimate.invoices.draft')}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <Deliveries deliveries={deliveries} showRevision={false} />

          <InquiryPanel subject={{ kind: 'estimate', id: doc.id }} />
        </div>

        <div className={styles['issuedPdf']} data-pdf={pdfShown ? 'shown' : 'hidden'}>
          {doc.pdfFileId === null ? (
            <p className="muted">{t('estimate.view.noPdf')}</p>
          ) : (
            <div className="stack-sm" style={pdfShown ? { height: '100%' } : undefined}>
              <div className={pdfShown ? 'cluster' : 'stack-sm'}>
                <button type="button" className="btn" disabled={downloading} onClick={() => void download()} data-testid="download-pdf">
                  <Icon name="download" />
                  <span>{t('estimate.view.download')}</span>
                </button>
                <button type="button" className="btn" aria-expanded={pdfShown} aria-controls={pdfRegionId} onClick={() => setPdfShown(!pdfShown)} data-testid="toggle-pdf">
                  {pdfShown ? t('invoice.preview.hide') : t('invoice.preview.show')}
                </button>
              </div>
              {downloadFailed !== undefined && <ErrorNotice error={downloadFailed} />}
              <div id={pdfRegionId} style={{ flex: 1, minHeight: 0 }}>
                {pdfShown && <DocumentViewer fileId={doc.pdfFileId} mimeType="application/pdf" fileName={fileName} />}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
