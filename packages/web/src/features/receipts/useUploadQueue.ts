import { useCallback, useEffect, useRef, useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { ApiError } from '../../api/errors';
import { uploadReceipt, type CaptureResult, type ReceiptDirection } from '../../api/files';
import { modelReadable } from './extractionModel';
import { readPickedFile } from './seriesForm';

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
  /** The file was stored already and several receipts hold it (ADR-0066: parts of one PDF): all of them. Absent for one holder. */
  readonly receiptIds?: readonly string[];
  readonly error?: unknown;
  /** The file came without a hint and a local model would read it: the person is asked first (`open`), the answer is on its way (`asking`), the model was started (`reading`). */
  readonly question?: 'open' | 'asking' | 'reading';
  /** The text of the document is being read by rules (ADR-0060, no model; slice 4: also the text recognised from a photo or scan): `running`, then `read` when the receipt moved on to "to review"; absent when nothing was read. */
  readonly textReading?: 'running' | 'read';
  /** Several files that are one receipt (ADR-0065 section 6): how many. The name is the first file's, the size the sum. Absent for a single file. */
  readonly pages?: number;
  /** The first page belongs to a receipt that exists already: the other pages were not sent. */
  readonly pagesNotSent?: boolean;
  /** Pages that could not be added (the receipt was made with the others). */
  readonly pagesFailed?: readonly { readonly name: string; readonly error: unknown }[];
  /** The first page is a structured e-invoice: nothing is read, the other files are attachments. */
  readonly structured?: boolean;
  /** The reading of the pages could not be started (other than: nothing here can read them). */
  readonly readError?: unknown;
  /** What the person typed as the answer so far. */
  readonly answer?: string;
  /** Why the model could not be started; the question is open again. */
  readonly questionError?: unknown;
}

/** The receipts that hold a file that was stored before, when it is more than one (ADR-0066). Older answers lack the field. */
export function holdersOf(result: CaptureResult): { receiptIds?: readonly string[] } {
  const all = (result as { duplicateOfAll?: string[] }).duplicateOfAll ?? [];
  return all.length > 1 ? { receiptIds: all } : {};
}

export type Uploader = (file: File, options: { onProgress: (fraction: number) => void; direction: ReceiptDirection; extractionHint?: string; readLater?: boolean; morePages?: boolean }) => Promise<CaptureResult>;
/** Adds a further page to a receipt (receipt.attach_file, role page). */
export type Attacher = (receiptId: string, file: File) => Promise<CommandOutput<'receipt.attach_file'>>;

const attachPage: Attacher = async (receiptId, file) => {
  const read = await readPickedFile(file);
  return callCommand('receipt.attach_file', { receiptId, role: 'page', file: { fileName: read.name, contentBase64: read.contentBase64 } });
};
/** Starts the model for a stored receipt, with the hint of the person if there is one. */
export type Reader = (receiptId: string, hint: string) => Promise<unknown>;

const startReading: Reader = (receiptId, hint) => callCommand('receipt.extract', { id: receiptId, ...(hint !== '' && { extractionHint: hint }) });

/** Asks how far the reading of a receipt is: its status, and whether a job still works. */
export type Follower = (receiptId: string) => Promise<{ readonly status: string; readonly jobRunning: boolean }>;

const followReading: Follower = async (receiptId) => {
  const receipt = await callCommand('receipt.get', { id: receiptId });
  return { status: receipt.status, jobRunning: receipt.extractionState.jobRunning };
};

/**
 * A text layer is read in well under a second, a scan or photo in 3 to 20 seconds, longer on a small machine and behind others in the lane (ADR-0060 slice 4):
 * the page asks every 700 ms at first, then more slowly, and gives up after about ten minutes (the list is right at its next load). It also stops when the page is left.
 */
export const FOLLOW_UNTIL_MS = 600_000;
/** The pause before the next question when the reading has run for `elapsedMs` already. */
export function followDelayMs(elapsedMs: number): number {
  return elapsedMs < 10_000 ? 700 : elapsedMs < 60_000 ? 2000 : 5000;
}

/** The rules read this receipt now: a job works and no model is set up. */
function readByRulesNow({ receipt }: CaptureResult): boolean {
  return receipt.extractionState?.providerOn === false && receipt.extractionState.jobRunning;
}

/** A model is on and would read this receipt, and nothing has read it yet (also when the same file was uploaded before and the question stayed open). */
function waitsForReading({ receipt }: CaptureResult): boolean {
  const state = receipt.extractionState;
  return state?.providerOn === true && !state.jobRunning && receipt.status === 'inbox' && (receipt.extraction ?? null) === null && (receipt.series ?? null) === null && modelReadable(receipt.files[0]?.mimeType);
}

/**
 * Files are uploaded one after another, each with its own progress and result: new (a receipt in the inbox), already there
 * (the same bytes were stored before: the link goes to the existing receipt), or refused (with the server's reason).
 * One at a time because the server holds a file in memory while it stores it, and because a failure of one must not hide
 * the result of the others.
 * A file without a hint is stored only: the model does not start before the person was asked what the document is for (`question`).
 */
export function useUploadQueue(onSettled?: (item: UploadItem) => void, uploader: Uploader = (file, options) => uploadReceipt(file, options), reader: Reader = startReading, follower: Follower = followReading, attacher: Attacher = attachPage): {
  items: readonly UploadItem[];
  /** The direction is the person's choice at the time the files are added; it holds for all of them. */
  add: (files: readonly File[], direction?: ReceiptDirection, extractionHint?: string) => void;
  /** Several files that are one receipt: pages in the order given, sent one after the other, read once at the end. */
  addAsOne: (files: readonly File[], direction?: ReceiptDirection, extractionHint?: string) => void;
  dismiss: (id: number) => void;
  /** Takes the finished files out of the list; one with an open question stays. */
  clearFinished: () => void;
  setAnswer: (id: number, answer: string) => void;
  /** Starts the model for a file with an open question, with what was typed. Resolves with whether it started. */
  read: (id: number) => Promise<boolean>;
  busy: boolean;
} {
  const [items, setItems] = useState<readonly UploadItem[]>([]);
  const files = useRef(new Map<number, readonly File[]>());
  const next = useRef(1);
  const running = useRef(false);
  const settled = useRef(onSettled);
  settled.current = onSettled;
  const upload = useRef(uploader);
  upload.current = uploader;
  const start = useRef(reader);
  start.current = reader;
  const ask = useRef(follower);
  ask.current = follower;
  const attach = useRef(attacher);
  attach.current = attacher;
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

  // Runs beside the uploads: the receipt leaves the inbox when it was read, so the list is asked again and the file says where the receipt is now.
  const follow = useCallback(
    async (item: UploadItem, receiptId: string) => {
      let read = false;
      for (let elapsed = 0; elapsed < FOLLOW_UNTIL_MS && alive.current; ) {
        const pause = followDelayMs(elapsed);
        elapsed += pause;
        await new Promise((resolve) => setTimeout(resolve, pause));
        if (!alive.current) return;
        const now = await ask.current(receiptId).catch(() => undefined);
        if (now === undefined || now.jobRunning) continue;
        read = now.status === 'needs_review';
        break;
      }
      const textReading = read ? ('read' as const) : undefined;
      commit((current) => current.map((one) => {
        if (one.id !== item.id) return one;
        const { textReading: _before, ...rest } = one;
        return textReading === undefined ? rest : { ...rest, textReading };
      }));
      if (read && alive.current) settled.current?.({ ...item, textReading: 'read' });
    },
    [commit],
  );

  /** One item, several files: the first with `morePages`, the others as pages, then one reading of all of them. */
  const sendPages = useCallback(
    async (waiting: UploadItem, list: readonly File[]) => {
      const total = list.length;
      const first = list[0] as File;
      patch(waiting.id, { state: 'uploading', progress: 0 });
      let result: CaptureResult;
      try {
        result = await upload.current(first, { onProgress: (fraction) => patch(waiting.id, { progress: fraction / total }), direction: waiting.direction, morePages: true, ...(waiting.extractionHint !== undefined && { extractionHint: waiting.extractionHint }) });
      } catch (error) {
        patch(waiting.id, { state: 'refused', error });
        settled.current?.({ ...waiting, state: 'refused', error });
        return;
      }
      const duplicate = result.created === false || (result.duplicateOf ?? null) !== null;
      const receiptId = duplicate ? (result.duplicateOf ?? result.receipt.id) : result.receipt.id;
      if (duplicate) {
        const change = { state: 'duplicate', progress: 1, receiptId, pagesNotSent: true, ...holdersOf(result) } as const;
        patch(waiting.id, change);
        settled.current?.({ ...waiting, ...change });
        return;
      }
      let latest: { readonly extraction?: unknown; readonly extractionState?: CaptureResult['receipt']['extractionState']; readonly files: CaptureResult['receipt']['files'] } = result.receipt;
      const failed: { name: string; error: unknown }[] = [];
      for (const [index, page] of list.slice(1).entries()) {
        if (!alive.current) return;
        patch(waiting.id, { progress: (index + 1) / total });
        try {
          latest = await attach.current(receiptId, page);
        } catch (error) {
          failed.push({ name: page.name, error });
        }
      }
      if (!alive.current) return;
      const structured = (result.receipt.extraction as { method?: string } | null | undefined)?.method === 'structured' || (latest.extraction as { method?: string } | null | undefined)?.method === 'structured';
      const modelOn = latest.extractionState?.providerOn === true;
      let change: Partial<UploadItem> = { state: 'new', progress: 1, receiptId, ...(failed.length > 0 && { pagesFailed: failed }), ...(structured && { structured: true }) };
      if (waiting.extractionHint !== undefined) change = { ...change, hintTaken: (result.receipt.extractionHint ?? null) !== null };
      if (!structured) {
        if (modelOn && waiting.extractionHint === undefined) {
          // The question comes after the last page, as for a single file.
          change = { ...change, question: 'open', answer: '' };
        } else {
          try {
            await start.current(receiptId, '');
            change = modelOn ? { ...change, question: 'reading' } : { ...change, textReading: 'running' };
          } catch (error) {
            // Nothing here can read these files: the receipt stays in the inbox as it is, that is no fault of the person.
            if (!(error instanceof ApiError && error.code === 'no_provider')) change = { ...change, readError: error };
          }
        }
      }
      patch(waiting.id, change);
      const done = { ...waiting, ...change } as UploadItem;
      settled.current?.(done);
      if (done.textReading === 'running') void follow(done, receiptId);
    },
    [patch, follow],
  );

  const run = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      for (;;) {
        const waiting = itemsRef.current.find((item) => item.state === 'waiting');
        if (waiting === undefined || !alive.current) break;
        const list = files.current.get(waiting.id);
        const file = list?.[0];
        if (list === undefined || file === undefined) {
          patch(waiting.id, { state: 'refused' });
          continue;
        }
        if (waiting.pages !== undefined) {
          await sendPages(waiting, list);
          files.current.delete(waiting.id);
          continue;
        }
        patch(waiting.id, { state: 'uploading', progress: 0 });
        try {
          const result = await upload.current(file, { onProgress: (fraction) => patch(waiting.id, { progress: fraction }), direction: waiting.direction, ...(waiting.extractionHint === undefined ? { readLater: true } : { extractionHint: waiting.extractionHint }) });
          const duplicate = result.created === false || (result.duplicateOf ?? null) !== null;
          const receiptId = duplicate ? (result.duplicateOf ?? result.receipt.id) : result.receipt.id;
          const change = {
            state: duplicate ? 'duplicate' : 'new',
            progress: 1,
            receiptId,
            ...(duplicate && holdersOf(result)),
            ...(waiting.extractionHint !== undefined && { hintTaken: !duplicate && (result.receipt.extractionHint ?? null) !== null }),
            ...(waiting.extractionHint === undefined && waitsForReading(result) && { question: 'open' as const, answer: '' }),
            ...(readByRulesNow(result) && { textReading: 'running' as const }),
          } as const;
          const done: UploadItem = { ...waiting, ...change };
          patch(waiting.id, change);
          settled.current?.(done);
          if (done.textReading === 'running') void follow(done, receiptId);
        } catch (error) {
          patch(waiting.id, { state: 'refused', error });
          settled.current?.({ ...waiting, state: 'refused', error });
        }
        files.current.delete(waiting.id);
      }
    } finally {
      running.current = false;
    }
  }, [patch, follow, sendPages]);

  const add = useCallback(
    (list: readonly File[], direction: ReceiptDirection = 'expense', extractionHint?: string) => {
      const hint = extractionHint?.trim() ?? '';
      if (list.length === 0) return;
      const added: UploadItem[] = list.map((file) => {
        const id = next.current++;
        files.current.set(id, [file]);
        return { id, name: file.name, size: file.size, state: 'waiting', progress: 0, direction, ...(hint !== '' && { extractionHint: hint }) };
      });
      commit((current) => [...current, ...added]);
      void run();
    },
    [run, commit],
  );

  const addAsOne = useCallback(
    (list: readonly File[], direction: ReceiptDirection = 'expense', extractionHint?: string) => {
      const hint = extractionHint?.trim() ?? '';
      const first = list[0];
      if (first === undefined) return;
      const id = next.current++;
      files.current.set(id, list);
      const item: UploadItem = { id, name: first.name, size: list.reduce((sum, file) => sum + file.size, 0), state: 'waiting', progress: 0, direction, pages: list.length, ...(hint !== '' && { extractionHint: hint }) };
      commit((current) => [...current, item]);
      void run();
    },
    [run, commit],
  );

  const read = useCallback(
    async (id: number): Promise<boolean> => {
      const item = itemsRef.current.find((one) => one.id === id);
      if (item?.question !== 'open' || item.receiptId === undefined) return false;
      const hint = item.answer?.trim() ?? '';
      commit((current) => current.map((one) => (one.id === id ? { ...one, question: 'asking', questionError: undefined } : one)));
      try {
        await start.current(item.receiptId, hint);
      } catch (error) {
        patch(id, { question: 'open', questionError: error });
        return false;
      }
      const started: Partial<UploadItem> = { question: 'reading', ...(hint !== '' && { extractionHint: hint, hintTaken: true }) };
      patch(id, started);
      settled.current?.({ ...item, ...started });
      return true;
    },
    [commit, patch],
  );

  return {
    items,
    setAnswer: (id, answer) => patch(id, { answer }),
    read,
    add,
    addAsOne,
    dismiss: (id) => commit((current) => current.filter((item) => item.id !== id)),
    clearFinished: () => commit((current) => current.filter((item) => item.state === 'waiting' || item.state === 'uploading' || item.question === 'open' || item.question === 'asking')),
    busy: items.some((item) => item.state === 'waiting' || item.state === 'uploading'),
  };
}
