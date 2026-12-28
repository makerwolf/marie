import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { ApiError } from '../../api/errors';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { FileDrop } from './FileDrop';
import { refreshAfterFiles, type FileRole, type FileMode } from './receiptFilesModel';
import type { ReceiptDetail, ReceiptListItem } from './receiptModel';
import { readPickedFile } from './seriesForm';
import styles from './ReceiptFiles.module.css';

type Source = 'new' | 'existing';

/** The same file chosen or dropped twice is one file. */
const fileKey = (file: File): string => `${file.name}/${file.size}/${file.lastModified}`;

/** The words a search matches: lower case, without accents. */
const fold = (text: string): string => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

const candidateName = (item: ReceiptListItem): string => item.supplierName !== null && item.supplierName !== '' ? item.supplierName : (item.fileName ?? '');

/** The receipts that can give their files to this one: open ones of the same direction (newest first), and a rejected one only when the search finds it. */
export function candidatesOf(items: readonly ReceiptListItem[], selfId: string, search: string): ReceiptListItem[] {
  const words = fold(search).split(/\s+/u).filter((word) => word !== '');
  const matches = (item: ReceiptListItem): boolean => {
    const haystack = fold([item.supplierName, item.fileName, item.documentNumber].filter((part) => part !== null).join(' '));
    return words.every((word) => haystack.includes(word));
  };
  return items.filter((item) => item.id !== selfId && item.fileName !== null && (item.status === 'rejected' ? words.length > 0 && matches(item) : matches(item)));
}

/**
 * "Datei hinzufügen" of an open receipt and "Datei nachreichen" of a booked, imported or booking one (ADR-0065): a new file (several at once, sent one after the other in the
 * order of the choice) or all files of another receipt. The role says whether the file is another page (read with the document) or an attachment (only kept).
 */
export function AddFileDialog({ receipt, mode, open, onClose }: { receipt: ReceiptDetail; mode: Exclude<FileMode, 'none'>; open: boolean; onClose: () => void }) {
  const i18n = useI18n();
  const { t, date, money } = i18n;
  const client = useQueryClient();
  const titleId = useId();
  const searchId = useId();
  const late = mode === 'late';
  const hasFiles = receipt.files.length > 0;
  const [source, setSource] = useState<Source>('new');
  const [role, setRole] = useState<FileRole>('page');
  const [picked, setPicked] = useState<File[]>([]);
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const [progress, setProgress] = useState<{ current: number; total: number } | undefined>(undefined);
  const [outcome, setOutcome] = useState<{ done: string[]; failed: string[]; error: unknown; duplicate?: string } | undefined>(undefined);
  const pickButton = useRef<HTMLButtonElement>(null);
  const pickedList = useRef<HTMLOListElement>(null);
  const refocus = useRef<number | undefined>(undefined);
  const failure = useRef<HTMLDivElement>(null);
  const command = late ? 'receipt.add_late_file' : 'receipt.attach_file';

  // Every opening starts clean.
  useEffect(() => {
    if (!open) return;
    setSource('new');
    setRole('page');
    setPicked([]);
    setSearch('');
    setChosen(undefined);
    setProgress(undefined);
    setOutcome(undefined);
  }, [open]);

  const lists = useQueries({
    queries: (['inbox', 'needs_review', 'ready', 'rejected'] as const).map((status) => ({
      queryKey: ['command', 'receipt.list', 'merge-candidates', receipt.direction, status] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) => callCommand('receipt.list', { status, direction: receipt.direction, order: 'newest', limit: 200 }, { signal }),
      enabled: open && source === 'existing',
      staleTime: 0,
    })),
  });
  const loading = lists.some((list) => list.isPending && list.fetchStatus !== 'idle');
  const listError = lists.find((list) => list.isError)?.error;
  const candidates = useMemo(() => candidatesOf(lists.flatMap((list) => list.data?.receipts ?? []), receipt.id, search).slice(0, 50), [lists, receipt.id, search]);
  const chosenItem = candidates.find((item) => item.id === chosen);

  const sendFiles = useMutation({
    mutationFn: async () => {
      const done: string[] = [];
      let last: Parameters<typeof refreshAfterFiles>[2];
      for (const [index, file] of picked.entries()) {
        setProgress({ current: index + 1, total: picked.length });
        try {
          const read = await readPickedFile(file);
          last = await callCommand(command, { receiptId: receipt.id, role: hasFiles ? role : 'page', file: { fileName: read.name, contentBase64: read.contentBase64 } });
          done.push(file.name);
          await refreshAfterFiles(client, receipt.id, last);
        } catch (error: unknown) {
          const duplicate = error instanceof ApiError && error.code === 'duplicate_file' ? file.name : undefined;
          // What is in is in: a second attempt sends only the rest.
          setPicked(picked.slice(index));
          setOutcome({ done, failed: picked.slice(index).map((rest) => rest.name), error, ...(duplicate !== undefined && { duplicate }) });
          return false;
        }
      }
      return true;
    },
    onSuccess: (allIn) => {
      setProgress(undefined);
      if (allIn) onClose();
    },
    onError: () => setProgress(undefined),
  });

  const take = useMutation({
    mutationFn: async (fromReceiptId: string) =>
      late ? callCommand('receipt.add_late_file', { receiptId: receipt.id, role, fromReceiptId }) : callCommand('receipt.merge', { receiptId: receipt.id, fromReceiptId, role }),
    onSuccess: async (updated, fromReceiptId) => {
      await refreshAfterFiles(client, receipt.id, updated, [fromReceiptId]);
      onClose();
    },
  });

  // The buttons stay in view while the content scrolls: a refusal must come into view by itself.
  useEffect(() => {
    if (outcome !== undefined || take.error !== null) failure.current?.scrollIntoView?.({ block: 'nearest' });
  }, [outcome, take.error]);

  const busy = sendFiles.isPending || take.isPending;
  // Several drops and choices add up, in their order; a wrong file goes again with its button.
  const addPicked = (files: File[]): void => {
    setOutcome(undefined);
    setPicked((current) => [...new Map([...current, ...files].map((file) => [fileKey(file), file])).values()]);
  };
  const removePicked = (index: number): void => {
    setOutcome(undefined);
    refocus.current = index;
    setPicked(picked.filter((_, at) => at !== index));
  };
  // The button that was pressed is gone: the focus goes to the next file, or to the choice when none is left.
  useEffect(() => {
    const index = refocus.current;
    if (index === undefined) return;
    refocus.current = undefined;
    const rest = pickedList.current?.querySelectorAll<HTMLButtonElement>('button') ?? [];
    (rest[Math.min(index, rest.length - 1)] ?? pickButton.current)?.focus();
  }, [picked]);
  const submit = (): void => {
    if (source === 'new') {
      setOutcome(undefined);
      sendFiles.mutate();
    } else if (chosen !== undefined) {
      take.mutate(chosen);
    }
  };
  const canSubmit = !busy && (source === 'new' ? picked.length > 0 : chosen !== undefined && chosenItem !== undefined);

  const footer = (
    <div className="stack-sm">
      {progress !== undefined && (
        <p role="status" data-testid="add-progress">
          {t('rfiles.add.busy', progress)}
        </p>
      )}
      {take.isPending && (
        <p role="status" data-testid="add-progress">
          {t('rfiles.add.busyTake')}
        </p>
      )}
      <div className="cluster">
        <button type="button" className="btn btn-primary" disabled={!canSubmit} onClick={submit} data-testid="add-file-confirm">
          {t(source === 'existing' ? 'rfiles.add.confirmTake' : late ? 'rfiles.add.confirmLate' : 'rfiles.add.confirm')}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );

  return (
    <Dialog open={open} onClose={() => !busy && onClose()} labelledBy={titleId} footer={footer} wide>
      <div className="stack" data-testid="add-file-dialog">
        <h2 id={titleId}>{t(late ? 'rfiles.addLate.title' : 'rfiles.add.title')}</h2>
        {late && (
          <Alert kind="info" live={false}>
            <span data-testid="late-note">{t('rfiles.addLate.note')}</span>
          </Alert>
        )}

        {hasFiles && (
          <fieldset className={styles['choices']}>
            <legend>{t('rfiles.add.role.legend')}</legend>
            {(['page', 'attachment'] as const).map((value) => (
              <label key={value} className={styles['choice']}>
                <input type="radio" name="add-role" checked={role === value} onChange={() => setRole(value)} data-testid={`add-role-${value}`} />
                <span>
                  <strong>{t(`rfiles.add.role.${value}`)}</strong>
                  <br />
                  <span className="muted">{t(`rfiles.add.role.${value}.hint`)}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}

        <fieldset className={styles['choices']}>
          <legend>{t('rfiles.add.source.legend')}</legend>
          <label className={styles['choice']}>
            <input type="radio" name="add-source" checked={source === 'new'} onChange={() => setSource('new')} data-testid="add-source-new" />
            <span>
              <strong>{t('rfiles.add.source.new')}</strong>
            </span>
          </label>
          <label className={styles['choice']}>
            <input type="radio" name="add-source" checked={source === 'existing'} onChange={() => setSource('existing')} data-testid="add-source-existing" />
            <span>
              <strong>{t('rfiles.add.source.existing')}</strong>
              <br />
              <span className="muted">{t('rfiles.add.source.existing.hint')}</span>
            </span>
          </label>
        </fieldset>

        {source === 'new' ? (
          <div className="stack-sm">
            <FileDrop multiple disabled={busy} buttonLabel={t('rfiles.add.pick')} onFiles={addPicked} buttonRef={pickButton} testId="add-file" />
            <p className="muted">{t('rfiles.add.picked.hint')}</p>
            {picked.length > 0 && (
              <>
                <p role="status" data-testid="add-picked">
                  {t('rfiles.add.picked', { count: picked.length })}
                </p>
                <ol ref={pickedList} className={styles['pickedList']}>
                  {picked.map((file, index) => (
                    <li key={fileKey(file)} className={styles['pickedRow']} data-testid="add-picked-row">
                      <span>
                        {index + 1}. {file.name}
                      </span>
                      <button type="button" className="btn btn-sm" disabled={busy} aria-label={t('rfiles.add.remove.for', { name: file.name })} onClick={() => removePicked(index)} data-testid="add-picked-remove">
                        {t('rfiles.add.remove')}
                      </button>
                    </li>
                  ))}
                </ol>
              </>
            )}
            {hasFiles && <p className="muted">{t('rfiles.add.xmlNote')}</p>}
          </div>
        ) : (
          <div className="stack-sm">
            <label htmlFor={searchId}>{t('rfiles.take.search')}</label>
            <input id={searchId} className="input" type="search" value={search} onChange={(event) => setSearch(event.target.value)} data-testid="take-search" autoComplete="off" />
            <p className="muted">
              {t('rfiles.take.search.hint')} {t('rfiles.take.sameDirection', { direction: t(`rfiles.take.direction.${receipt.direction}`) })}
            </p>
            {listError !== undefined && <ErrorNotice error={listError} />}
            {loading ? (
              <p role="status" className="muted">
                {t('rfiles.take.loading')}
              </p>
            ) : candidates.length === 0 ? (
              <p role="status" className="muted" data-testid="take-empty">
                {t('rfiles.take.empty')}
              </p>
            ) : (
              <fieldset className={styles['candidates']} data-testid="take-list">
                <legend className="visually-hidden">{t('rfiles.take.list')}</legend>
                {candidates.map((item) => {
                  const parts = [item.issueDate === null ? null : date(item.issueDate), item.grossTotal === null ? null : money(item.grossTotal, item.currency ?? 'EUR')].filter((part) => part !== null);
                  const name = candidateName(item) || t('rfiles.take.noName');
                  return (
                    <div key={item.id} className={styles['candidate']}>
                      <label className={styles['choice']}>
                        <input type="radio" name="take-receipt" checked={chosen === item.id} onChange={() => setChosen(item.id)} data-testid={`take-${item.id}`} />
                        <span>
                          <strong>{name}</strong>
                          {item.supplierName !== null && item.supplierName !== '' && item.fileName !== null && <span className="muted"> · {item.fileName}</span>}
                          {item.status === 'rejected' && <span className="muted"> · {t('rfiles.take.rejected')}</span>}
                          {parts.length > 0 && (
                            <>
                              <br />
                              <span className="muted">{parts.join(' · ')}</span>
                            </>
                          )}
                        </span>
                      </label>
                    </div>
                  );
                })}
              </fieldset>
            )}
            <p>{chosenItem === undefined ? t('rfiles.take.none') : t('rfiles.take.chosen', { name: candidateName(chosenItem) || t('rfiles.take.noName') })}</p>
            <Alert kind="info" live={false}>
              <span>{t('rfiles.take.note')}</span>
            </Alert>
          </div>
        )}

        <div ref={failure} className="stack-sm">
          {outcome !== undefined && (
            <div className="stack-sm" data-testid="add-failed">
              <Alert kind="error">
                <span>{outcome.done.length === 0 ? t('rfiles.add.partial.none') : t('rfiles.add.partial', { done: outcome.done.join(', '), failed: outcome.failed.join(', ') })}</span>
              </Alert>
              {outcome.duplicate !== undefined ? (
                <Alert kind="warn">
                  <span data-testid="add-duplicate">{t('rfiles.add.duplicate', { name: outcome.duplicate })}</span>
                </Alert>
              ) : (
                <ErrorNotice error={outcome.error} />
              )}
            </div>
          )}
          {take.error !== null && <ErrorNotice error={take.error} />}
        </div>
      </div>
    </Dialog>
  );
}
