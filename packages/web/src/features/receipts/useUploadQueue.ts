import { useCallback, useEffect, useRef, useState } from 'react';
import { uploadReceipt, type CaptureResult, type ReceiptDirection } from '../../api/files';

export type UploadState = 'waiting' | 'uploading' | 'new' | 'duplicate' | 'refused';

export interface UploadItem {
  readonly id: number;
  readonly name: string;
  readonly size: number;
  readonly state: UploadState;
  /** 0 to 1 while uploading. */
  readonly progress: number;
  /** What the file was uploaded as: a document about money paid out (default) or money received. */
  readonly direction: ReceiptDirection;
  /** What the person said about these documents (Belegerkennung); empty or absent: nothing. Sent with the file, in a header. */
  readonly extractionHint?: string;
  /** Whether the receipt took that hint: not a document that was there already (it keeps its own), not a structured e-invoice (no model reads it). Absent until the file is done. */
  readonly hintTaken?: boolean;
  /** The receipt that was made, or the one that already had these bytes. */
  readonly receiptId?: string;
  readonly error?: unknown;
}

export type Uploader = (file: File, options: { onProgress: (fraction: number) => void; direction: ReceiptDirection; extractionHint?: string }) => Promise<CaptureResult>;

/**
 * Files are uploaded one after another, each with its own progress and result: new (a receipt in the inbox), already there
 * (the same bytes were stored before: the link goes to the existing receipt), or refused (with the server's reason).
 * One at a time because the server holds a file in memory while it stores it, and because a failure of one must not hide
 * the result of the others.
 */
export function useUploadQueue(onSettled?: (item: UploadItem) => void, uploader: Uploader = (file, options) => uploadReceipt(file, options)): {
  items: readonly UploadItem[];
  /** The direction is the person's choice at the time the files are added; it holds for all of them. */
  add: (files: readonly File[], direction?: ReceiptDirection, extractionHint?: string) => void;
  dismiss: (id: number) => void;
  clearFinished: () => void;
  busy: boolean;
} {
  const [items, setItems] = useState<readonly UploadItem[]>([]);
  const files = useRef(new Map<number, File>());
  const next = useRef(1);
  const running = useRef(false);
  const settled = useRef(onSettled);
  settled.current = onSettled;
  const upload = useRef(uploader);
  upload.current = uploader;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The list lives in a ref (the loop below reads it between awaits) and is mirrored into state for rendering.
  const itemsRef = useRef<readonly UploadItem[]>([]);
  const commit = useCallback((change: (current: readonly UploadItem[]) => readonly UploadItem[]) => {
    itemsRef.current = change(itemsRef.current);
    if (alive.current) setItems(itemsRef.current);
  }, []);
  const patch = useCallback((id: number, change: Partial<UploadItem>) => commit((current) => current.map((item) => (item.id === id ? { ...item, ...change } : item))), [commit]);

  const run = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      for (;;) {
        const waiting = itemsRef.current.find((item) => item.state === 'waiting');
        if (waiting === undefined || !alive.current) break;
        const file = files.current.get(waiting.id);
        if (file === undefined) {
          patch(waiting.id, { state: 'refused' });
          continue;
        }
        patch(waiting.id, { state: 'uploading', progress: 0 });
        try {
          const result = await upload.current(file, { onProgress: (fraction) => patch(waiting.id, { progress: fraction }), direction: waiting.direction, ...(waiting.extractionHint !== undefined && { extractionHint: waiting.extractionHint }) });
          const duplicate = result.created === false || (result.duplicateOf ?? null) !== null;
          const receiptId = duplicate ? (result.duplicateOf ?? result.receipt.id) : result.receipt.id;
          const change = {
            state: duplicate ? 'duplicate' : 'new',
            progress: 1,
            receiptId,
            ...(waiting.extractionHint !== undefined && { hintTaken: !duplicate && (result.receipt.extractionHint ?? null) !== null }),
          } as const;
          const done: UploadItem = { ...waiting, ...change };
          patch(waiting.id, change);
          settled.current?.(done);
        } catch (error) {
          patch(waiting.id, { state: 'refused', error });
          settled.current?.({ ...waiting, state: 'refused', error });
        }
        files.current.delete(waiting.id);
      }
    } finally {
      running.current = false;
    }
  }, [patch]);

  const add = useCallback(
    (list: readonly File[], direction: ReceiptDirection = 'expense', extractionHint?: string) => {
      const hint = extractionHint?.trim() ?? '';
      if (list.length === 0) return;
      const added: UploadItem[] = list.map((file) => {
        const id = next.current++;
        files.current.set(id, file);
        return { id, name: file.name, size: file.size, state: 'waiting', progress: 0, direction, ...(hint !== '' && { extractionHint: hint }) };
      });
      commit((current) => [...current, ...added]);
      void run();
    },
    [run, commit],
  );

  return {
    items,
    add,
    dismiss: (id) => commit((current) => current.filter((item) => item.id !== id)),
    clearFinished: () => commit((current) => current.filter((item) => item.state === 'waiting' || item.state === 'uploading')),
    busy: items.some((item) => item.state === 'waiting' || item.state === 'uploading'),
  };
}
