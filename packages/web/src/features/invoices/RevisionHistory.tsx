import { useId, useState } from 'react';
import { fetchFileBytes } from '../../api/files';
import { useI18n } from '../../i18n';
import { downloadBlob } from '../../lib/hooks';
import { ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { Icon } from '../../ui/Icon';
import { DocumentViewer } from '../receipts/viewer/DocumentViewer';
import { useActorLabel, useHowLeft, type Detail, type Revision } from './reopen';
import styles from './Invoices.module.css';

/**
 * Every revision of an issued invoice, newest first: when it was issued and by whom, whether and how it was replaced (when, by
 * whom, why), the policy in force at the time, whether and how it left MARIE, and its PDF to view and to download. The current
 * one is marked. A download asks the server for `?download=1`, which is what the access log records as a download.
 */
export function RevisionHistory({ detail }: { detail: Detail }) {
  const { t, date, dateTime } = useI18n();
  const who = useActorLabel();
  const how = useHowLeft();
  const titleId = useId();
  const [viewing, setViewing] = useState<Revision | undefined>(undefined);
  const [failed, setFailed] = useState<unknown>(undefined);
  const [busy, setBusy] = useState<number | undefined>(undefined);
  const number = detail.document.number ?? '';
  const nameOf = (revision: Revision): string => t('revisions.pdfName', { number: revision.number, revision: revision.revision });
  const rows = [...detail.revisions].sort((a, b) => b.revision - a.revision);

  const download = async (revision: Revision): Promise<void> => {
    setBusy(revision.revision);
    setFailed(undefined);
    try {
      const { bytes } = await fetchFileBytes(revision.pdfFileId, undefined, { download: true });
      downloadBlob(nameOf(revision), new Blob([bytes], { type: 'application/pdf' }));
    } catch (error) {
      setFailed(error);
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <section className="card stack" aria-labelledby={titleId} data-testid="revisions">
      <div className="stack-sm">
        <h2 id={titleId} className="h3">
          {t('revisions.title')}
        </h2>
        <p className="muted">{t('revisions.lead')}</p>
      </div>
      <div className="table-wrap" role="region" tabIndex={0} aria-label={t('revisions.title')}>
        <table>
          <thead>
            <tr>
              <th scope="col">{t('revisions.col.revision')}</th>
              <th scope="col">{t('revisions.col.issued')}</th>
              <th scope="col">{t('revisions.col.superseded')}</th>
              <th scope="col">{t('revisions.col.policy')}</th>
              <th scope="col">{t('revisions.col.left')}</th>
              <th scope="col">{t('revisions.col.pdf')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((revision) => (
              <tr key={revision.revision} data-revision={revision.revision} data-current={revision.isCurrent}>
                <th scope="row">
                  {revision.revision}
                  {revision.isCurrent && (
                    <span className="status status-posted" data-testid="revision-current">
                      {' '}
                      {t('revisions.current')}
                    </span>
                  )}
                </th>
                <td>
                  {date(revision.issueDate)}
                  <div className="muted">{t('revisions.issuedBy', { when: dateTime(revision.issuedAt), who: who(revision.issuedBy) })}</div>
                </td>
                <td>
                  {revision.supersededAt === null || revision.supersededBy === null ? (
                    t('revisions.notSuperseded')
                  ) : (
                    <>
                      {t('revisions.supersededBy', { when: dateTime(revision.supersededAt), revision: revision.supersededByRevision ?? revision.revision + 1, who: who(revision.supersededBy) })}
                      {revision.reason !== null && <div className="muted">{t('revisions.supersededReason', { reason: revision.reason })}</div>}
                    </>
                  )}
                </td>
                <td>{revision.policy === null ? '–' : t(`policy.${revision.policy}.name`)}</td>
                <td>{revision.leftMarie.left && revision.leftMarie.at !== null ? t('revisions.left.yes', { when: dateTime(revision.leftMarie.at), how: how(revision.leftMarie.kind) }) : t('revisions.left.no')}</td>
                <td>
                  <div className="cluster">
                    <button type="button" className="btn btn-sm" onClick={() => setViewing(revision)} aria-label={t('revisions.view', { revision: revision.revision })} data-testid={`view-revision-${revision.revision}`}>
                      <Icon name="eye" size={16} />
                    </button>
                    <button type="button" className="btn btn-sm" disabled={busy === revision.revision} onClick={() => void download(revision)} aria-label={t('revisions.download', { revision: revision.revision })} data-testid={`download-revision-${revision.revision}`}>
                      <Icon name="download" size={16} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {failed !== undefined && <ErrorNotice error={failed} />}
      {viewing !== undefined && (
        <Dialog
          open
          wide
          onClose={() => setViewing(undefined)}
          labelledBy={`${titleId}-view`}
          footer={
            <button type="button" className="btn" onClick={() => setViewing(undefined)}>
              {t('revisions.hide')}
            </button>
          }
        >
          <div className="stack-sm">
            <h2 id={`${titleId}-view`}>{t('revisions.viewing', { revision: viewing.revision, number })}</h2>
            <div className={styles['revisionViewer']}>
              <DocumentViewer fileId={viewing.pdfFileId} mimeType="application/pdf" fileName={nameOf(viewing)} defaultFit="width" />
            </div>
          </div>
        </Dialog>
      )}
    </section>
  );
}
