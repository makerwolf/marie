import { Link } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { callCommand } from '../../api/client';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { useFileName } from './ReceiptFileStrip';
import { detachReason, labelFiles, moveReason, normalised, refreshAfterFiles, roleOf, roleReason, type ArrangeFile, type ArrangeReason } from './receiptFilesModel';
import type { ReceiptDetail } from './receiptModel';
import styles from './ReceiptFiles.module.css';

/**
 * "Dateien ordnen" (ADR-0065 section 2): the files of an open receipt one under the other. Each change is its own command (`receipt.arrange_files` with the whole
 * list, or `receipt.detach_file`), so nothing waits for a "save" and the keyboard needs no dragging: up, down, page or attachment, split off. A control that the rules of
 * the ADR switch off says why. The receipt's own form is not touched; splitting off waits while the form holds unsaved input.
 */
export function ArrangeFilesDialog({ receipt, open, onClose, unsaved }: { receipt: ReceiptDetail; open: boolean; onClose: () => void; unsaved: boolean }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const titleId = useId();
  const name = useFileName();
  const labels = labelFiles(receipt.files);
  const [detached, setDetached] = useState<{ fileName: string; receiptId: string } | undefined>(undefined);
  // Where the focus goes once the list is drawn again: the moved button keeps it although its row moved.
  const refocus = useRef<{ fileId: string; control: string } | undefined>(undefined);
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    if (open) setDetached(undefined);
  }, [open]);

  const arrange = useMutation({
    mutationFn: (files: ArrangeFile[]) => callCommand('receipt.arrange_files', { receiptId: receipt.id, files }),
    onSuccess: (updated) => refreshAfterFiles(client, receipt.id, updated),
  });
  const detach = useMutation({
    mutationFn: (fileId: string) => callCommand('receipt.detach_file', { receiptId: receipt.id, fileId }),
    onSuccess: async (result, fileId) => {
      const fileName = receipt.files.find((file) => file.id === fileId)?.originalName ?? '';
      setDetached({ fileName, receiptId: result.newReceiptId });
      await refreshAfterFiles(client, receipt.id, result.receipt);
    },
  });
  const busy = arrange.isPending || detach.isPending;
  // Only once the controls are enabled again: a disabled button takes no focus.
  useEffect(() => {
    const target = refocus.current;
    if (busy || target === undefined) return;
    refocus.current = undefined;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-file-id="${target.fileId}"]`);
    const control = row?.querySelector<HTMLElement>(`[data-control="${target.control}"]:not(:disabled)`) ?? row?.querySelector<HTMLElement>('button:not(:disabled), select:not(:disabled)');
    control?.focus();
  }, [receipt.files, busy]);
  const current: ArrangeFile[] = receipt.files.map((file) => ({ fileId: file.id, role: roleOf(file) }));

  const move = (index: number, direction: 'up' | 'down'): void => {
    const order = [...current];
    const other = direction === 'up' ? index - 1 : index + 1;
    const moved = order[index];
    const swapped = order[other];
    if (moved === undefined || swapped === undefined) return;
    order[index] = swapped;
    order[other] = moved;
    refocus.current = { fileId: moved.fileId, control: direction };
    arrange.mutate(normalised(receipt.files, order));
  };
  const setRole = (index: number, role: ArrangeFile['role']): void => {
    refocus.current = { fileId: current[index]?.fileId ?? '', control: 'role' };
    arrange.mutate(normalised(receipt.files, current.map((entry, at) => (at === index ? { ...entry, role } : entry))));
  };
  const why = (reason: ArrangeReason | undefined): string | undefined => (reason === undefined ? undefined : t(`rfiles.arrange.why.${reason}`));

  return (
    <Dialog open={open} onClose={onClose} labelledBy={titleId} wide>
      <div className="stack" data-testid="arrange-dialog">
        <h2 id={titleId}>{t('rfiles.arrange.title')}</h2>
        <p>{t('rfiles.arrange.lead')}</p>
        {unsaved && (
          <Alert kind="info" live={false}>
            <span>{t('rfiles.arrange.unsaved')}</span>
          </Alert>
        )}
        <ol ref={listRef} className={styles['arrangeList']} aria-label={t('rfiles.arrange.list')}>
          {labels.map((label, index) => {
            const label1 = `${name(label)}: ${label.file.originalName}`;
            const up = why(moveReason(receipt, index, 'up'));
            const down = why(moveReason(receipt, index, 'down'));
            const roleWhy = why(roleReason(receipt, index));
            const detachWhy = why(detachReason(receipt, index));
            const whyId = `${titleId}-why-${label.file.id}`;
            const reasons = [...new Set([up, down, roleWhy, detachWhy].filter((text): text is string => text !== undefined))];
            return (
              <li key={label.file.id} className={styles['arrangeRow']} data-file-id={label.file.id} data-testid="arrange-row">
                <span className={styles['arrangeName']}>
                  <strong>{name(label)}</strong> <span className="muted">{label.file.originalName}</span>
                </span>
                <button type="button" className="btn btn-sm" data-control="up" disabled={busy || up !== undefined} aria-describedby={reasons.length > 0 ? whyId : undefined} aria-label={t('rfiles.arrange.up.for', { name: label1 })} title={up ?? t('rfiles.arrange.up')} onClick={() => move(index, 'up')} data-testid="arrange-up">
                  ↑ {t('rfiles.arrange.up')}
                </button>
                <button type="button" className="btn btn-sm" data-control="down" disabled={busy || down !== undefined} aria-describedby={reasons.length > 0 ? whyId : undefined} aria-label={t('rfiles.arrange.down.for', { name: label1 })} title={down ?? t('rfiles.arrange.down')} onClick={() => move(index, 'down')} data-testid="arrange-down">
                  ↓ {t('rfiles.arrange.down')}
                </button>
                <select
                  className={`input ${styles['roleSelect']}`}
                  data-control="role"
                  value={roleOf(label.file)}
                  disabled={busy || roleWhy !== undefined}
                  aria-label={t('rfiles.arrange.role.for', { name: label1 })}
                  aria-describedby={reasons.length > 0 ? whyId : undefined}
                  title={roleWhy}
                  onChange={(event) => setRole(index, event.target.value === 'attachment' ? 'attachment' : 'page')}
                  data-testid="arrange-role"
                >
                  <option value="page">{t('rfiles.arrange.role.page')}</option>
                  <option value="attachment">{t('rfiles.arrange.role.attachment')}</option>
                </select>
                <button
                  type="button"
                  className="btn btn-sm"
                  data-control="detach"
                  disabled={busy || detachWhy !== undefined || unsaved}
                  aria-describedby={reasons.length > 0 ? whyId : undefined}
                  aria-label={t('rfiles.arrange.detach.for', { name: label1 })}
                  title={detachWhy}
                  onClick={() => detach.mutate(label.file.id)}
                  data-testid="arrange-detach"
                >
                  {t('rfiles.arrange.detach')}
                </button>
                {reasons.length > 0 && (
                  <p id={whyId} className={`muted ${styles['why']}`} data-testid="arrange-why">
                    {reasons.join(' ')}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
        {detached !== undefined && (
          <Alert kind="ok">
            <span data-testid="detached">
              {t('rfiles.arrange.detached', { name: detached.fileName })}{' '}
              <Link to="/receipts/$receiptId" params={{ receiptId: detached.receiptId }} data-testid="detached-link">
                {t('rfiles.arrange.detached.link')}
              </Link>
            </span>
          </Alert>
        )}
        {arrange.error !== null && <ErrorNotice error={arrange.error} />}
        {detach.error !== null && <ErrorNotice error={detach.error} />}
        <div className="cluster">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            {t('rfiles.arrange.close')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
