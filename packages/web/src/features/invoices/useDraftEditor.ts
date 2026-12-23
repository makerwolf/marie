import { useCallback, useEffect, useRef, useState } from 'react';
import type { SaveState } from './invoiceEditorState';
import type { Row } from './model';

/** What a person has typed into a draft: the fields of the document and its lines. */
export interface DraftInput<Header> {
  readonly header: Header;
  readonly rows: Row[];
}

/** One save, made from the input of one moment. */
export interface DraftSave<Result> {
  readonly send: () => Promise<Result>;
  /** Takes the answer over: what the server computed, never the typed input. */
  readonly received: (result: Result) => void;
  /** What has to be read again after the save. */
  readonly refresh: (result: Result) => Promise<void>;
}

const AUTOSAVE_MS = 800;

/**
 * The input and the autosave of the two draft editors (invoice and estimate).
 *
 * The input and its version change together, in `edit`, and a save reads both from here. React draws a change later than it is
 * made (the formatted description reports its changes outside of an event React knows), so the rendered state is never what a save
 * may read: it would send the text of before under the version of now, and call the new text saved.
 */
export function useDraftEditor<Header, Result>({
  initial,
  canWrite,
  prepare,
}: {
  initial: () => DraftInput<Header>;
  canWrite: boolean;
  /** Makes the save of an input; undefined while the input cannot be saved (a date that cannot be read, no customer). */
  prepare: (input: DraftInput<Header>) => DraftSave<Result> | undefined;
}) {
  const [input, setInput] = useState(initial);
  /** The newest input, also before it is rendered. Written by `edit` only. */
  const latest = useRef(input);
  const version = useRef(0);
  const savedVersion = useRef(0);
  const failedVersion = useRef<number | null>(null);
  const [changeTick, setChangeTick] = useState(0);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [saveError, setSaveError] = useState<unknown>(undefined);
  const saving = useRef(false);
  const again = useRef(false);
  const prepareRef = useRef(prepare);
  prepareRef.current = prepare;

  /** The draft has to be saved (again), whether or not the input changed. */
  const touch = useCallback(() => {
    version.current += 1;
    failedVersion.current = null;
    setChangeTick((n) => n + 1);
    setSaveState((state) => (state === 'saving' ? state : 'dirty'));
  }, []);
  const edit = useCallback(
    (change: (current: DraftInput<Header>) => DraftInput<Header>): void => {
      latest.current = change(latest.current);
      setInput(latest.current);
      touch();
    },
    [touch],
  );
  const editHeader = useCallback((change: (header: Header) => Header): void => edit((current) => ({ ...current, header: change(current.header) })), [edit]);
  const editRows = useCallback((change: (rows: Row[]) => Row[]): void => edit((current) => ({ ...current, rows: change(current.rows) })), [edit]);

  const save = useCallback(async (): Promise<void> => {
    if (saving.current) {
      again.current = true;
      return;
    }
    const started = version.current;
    const attempt = prepareRef.current(latest.current);
    if (attempt === undefined) {
      setSaveState('invalid');
      return;
    }
    failedVersion.current = null;
    saving.current = true;
    setSaveState('saving');
    try {
      const result = await attempt.send();
      attempt.received(result);
      savedVersion.current = started;
      failedVersion.current = null;
      setSaveError(undefined);
      setSaveState(version.current === started ? 'saved' : 'dirty');
      if (version.current > started) setChangeTick((n) => n + 1);
      await attempt.refresh(result);
    } catch (error) {
      failedVersion.current = started;
      setSaveError(error);
      setSaveState('error');
    } finally {
      saving.current = false;
      if (again.current) {
        again.current = false;
        void save();
      }
    }
  }, []);

  // Autosave: shortly after the last change, skipping the current version once it failed until another change or explicit retry.
  useEffect(() => {
    if (version.current === savedVersion.current || failedVersion.current === version.current || !canWrite) return;
    const timer = setTimeout(() => void save(), AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [changeTick, canWrite, save]);

  // Leaving: what is not saved is saved first, and the browser asks before the page is closed with unsaved work.
  useEffect(() => {
    const onBefore = (event: BeforeUnloadEvent): void => {
      if (version.current !== savedVersion.current || saving.current) event.preventDefault();
    };
    window.addEventListener('beforeunload', onBefore);
    return () => {
      window.removeEventListener('beforeunload', onBefore);
      if (version.current !== savedVersion.current) void save();
    };
  }, [save]);

  // Ctrl+S saves at once.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void save();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [save]);

  return {
    header: input.header,
    rows: input.rows,
    latest,
    editHeader,
    editRows,
    touch,
    save,
    saveState,
    saveError,
    unsaved: version.current !== savedVersion.current,
    /** Says whether there is unsaved input at this moment (not at the last rendering). */
    isUnsaved: useCallback(() => version.current !== savedVersion.current, []),
    /** The draft is gone (discarded, issued): nothing is left to save. */
    settle: useCallback(() => {
      savedVersion.current = version.current;
    }, []),
  };
}
