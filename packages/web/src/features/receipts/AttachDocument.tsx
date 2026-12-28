import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useRef } from 'react';
import { callCommand } from '../../api/client';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { FileDrop, RECEIPT_ACCEPT } from './FileDrop';
import { readPickedFile } from './seriesForm';
import { keepNote } from '../notes/noteCache';

/**
 * "Dokument hinzufügen": the first document of a receipt that has none (the receipt a series made on its due day waits for it), sent inside
 * `receipt.attach_file`. Nothing is read from the document; the values stay as they are (ADR-0044, slice 3). The pages that show the receipt ask
 * again afterwards. With `area` it is an area that takes a dropped file too (the empty document pane), else a small button (a row of a table).
 */
export function AttachDocument({ receiptId, label, ariaLabel, area = false, testId = 'attach-document' }: { receiptId: string; label?: string; ariaLabel?: string; area?: boolean; testId?: string }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const attach = useMutation({
    mutationFn: async (file: File) => {
      const picked = await readPickedFile(file);
      return callCommand('receipt.attach_file', { receiptId, file: { fileName: picked.name, contentBase64: picked.contentBase64 } });
    },
    onSuccess: async (updated) => {
      keepNote(client, 'receipt.get', receiptId, updated);
      await client.invalidateQueries({ queryKey: ['command', 'receipt_series.get'] });
      await client.invalidateQueries({ queryKey: ['command', 'receipt_series.hints'] });
      await client.invalidateQueries({ queryKey: ['command', 'overview.get'] });
      await client.invalidateQueries({ queryKey: ['command', 'receipt.list'] });
    },
  });
  if (area) {
    return (
      <div className="stack-sm">
        <FileDrop
          disabled={attach.isPending}
          buttonLabel={attach.isPending ? t('attach.busy') : (label ?? t('attach.action'))}
          onFiles={([file]) => {
            if (file !== undefined) attach.mutate(file);
          }}
          testId={testId}
          buttonTestId={testId}
        />
        {attach.error !== null && <ErrorNotice error={attach.error} />}
      </div>
    );
  }
  return (
    <div className="stack-sm">
      <input
        ref={input}
        id={inputId}
        type="file"
        className="visually-hidden"
        accept={RECEIPT_ACCEPT}
        tabIndex={-1}
        aria-label={ariaLabel ?? label ?? t('attach.action')}
        data-testid={`${testId}-input`}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file !== undefined) attach.mutate(file);
        }}
      />
      <div>
        <button type="button" className="btn btn-sm" disabled={attach.isPending} aria-label={ariaLabel} onClick={() => input.current?.click()} data-testid={testId}>
          {attach.isPending ? t('attach.busy') : (label ?? t('attach.action'))}
        </button>
      </div>
      {attach.error !== null && <ErrorNotice error={attach.error} />}
    </div>
  );
}
