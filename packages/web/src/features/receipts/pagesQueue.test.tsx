import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/errors';
import type { CaptureResult } from '../../api/files';
import { useUploadQueue, type Attacher, type Follower, type Reader, type Uploader } from './useUploadQueue';

const file = (name: string, type = 'image/jpeg'): File => new File([name], name, { type });

const receipt = (over: Record<string, unknown> = {}) => ({ id: 'r-1', status: 'inbox', extraction: null, series: null, extractionHint: null, files: [{ id: 'f', mimeType: 'image/jpeg' }], extractionState: { providerOn: false, jobRunning: false, setting: 'undecided' }, ...over });
const captured = (over: Record<string, unknown> = {}, rest: Partial<CaptureResult> = {}): CaptureResult => ({ created: true, duplicateOf: null, receipt: receipt(over), ...rest }) as unknown as CaptureResult;
const refused = (code: string) => new ApiError(422, { reason: 'domain_error', code, message: code });

function setup(parts: { upload?: Uploader; attach?: Attacher; read?: Reader; follow?: Follower } = {}) {
  const upload = vi.fn<Uploader>(parts.upload ?? (async () => captured()));
  const attach = vi.fn<Attacher>(parts.attach ?? (async () => receipt() as never));
  const read = vi.fn<Reader>(parts.read ?? (async () => ({})));
  const follow = vi.fn<Follower>(parts.follow ?? (async () => ({ status: 'needs_review', jobRunning: false })));
  const hook = renderHook(() => useUploadQueue(undefined, upload, read, follow, attach));
  return { hook, upload, attach, read, follow };
}
const settle = (hook: ReturnType<typeof setup>['hook']) => waitFor(() => expect(hook.result.current.busy).toBe(false));

describe('several files as one receipt (ADR-0065 section 6)', () => {
  it('stores the first page with morePages, attaches the others in order, reads once with the stored hint only', async () => {
    const { hook, upload, attach, read } = setup();
    act(() => hook.result.current.addAsOne([file('a.jpg'), file('b.jpg'), file('c.jpg')], 'expense', 'Parkbeleg'));
    await settle(hook);
    expect(upload.mock.calls.map(([sent, options]) => [sent.name, options.morePages, options.extractionHint, options.readLater])).toEqual([['a.jpg', true, 'Parkbeleg', undefined]]);
    expect(attach.mock.calls.map(([id, sent]) => [id, sent.name])).toEqual([['r-1', 'b.jpg'], ['r-1', 'c.jpg']]);
    expect(read.mock.calls).toEqual([['r-1', '']]);
    const [item] = hook.result.current.items;
    expect(item).toMatchObject({ name: 'a.jpg', pages: 3, state: 'new', receiptId: 'r-1', textReading: 'running' });
    expect(item?.size).toBe(15);
    await waitFor(() => expect(hook.result.current.items[0]?.textReading).toBe('read'));
  });

  it('with two files of the same name (a phone) sends both', async () => {
    const { hook, attach } = setup();
    act(() => hook.result.current.addAsOne([file('image.jpg'), file('image.jpg')]));
    await settle(hook);
    expect(attach).toHaveBeenCalledTimes(1);
  });

  it('a refused first page refuses the item and sends nothing else', async () => {
    const { hook, attach, read } = setup({ upload: async () => { throw refused('unsupported_file'); } });
    act(() => hook.result.current.addAsOne([file('a.jpg'), file('b.jpg')]));
    await settle(hook);
    expect(hook.result.current.items[0]?.state).toBe('refused');
    expect(attach).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('a first page that is a duplicate leaves the others unsent and says so', async () => {
    const { hook, attach, read } = setup({ upload: async () => captured({ id: 'r-9' }, { created: false, duplicateOf: 'r-9' }) });
    act(() => hook.result.current.addAsOne([file('a.jpg'), file('b.jpg'), file('c.jpg')]));
    await settle(hook);
    expect(hook.result.current.items[0]).toMatchObject({ state: 'duplicate', receiptId: 'r-9', pagesNotSent: true, pages: 3 });
    expect(attach).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('a page that fails is named, the rest goes on and what is there is read', async () => {
    const { hook, attach, read } = setup({
      attach: async (_id, sent) => {
        if (sent.name === 'b.jpg') throw refused('duplicate_file');
        return receipt() as never;
      },
    });
    act(() => hook.result.current.addAsOne([file('a.jpg'), file('b.jpg'), file('c.jpg')]));
    await settle(hook);
    expect(attach).toHaveBeenCalledTimes(2);
    const [item] = hook.result.current.items;
    expect(item?.state).toBe('new');
    expect(item?.pagesFailed?.map((page) => page.name)).toEqual(['b.jpg']);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('a structured e-invoice in the first file is not read again', async () => {
    const { hook, read } = setup({ upload: async () => captured({ status: 'needs_review', extraction: { method: 'structured' } }) });
    act(() => hook.result.current.addAsOne([file('a.pdf', 'application/pdf'), file('b.jpg')]));
    await settle(hook);
    expect(read).not.toHaveBeenCalled();
    expect(hook.result.current.items[0]).toMatchObject({ structured: true, state: 'new' });
  });

  it('nothing can read the pictures here: no error, the receipt stays in the inbox', async () => {
    const { hook } = setup({ read: async () => { throw refused('no_provider'); } });
    act(() => hook.result.current.addAsOne([file('a.jpg'), file('b.jpg')]));
    await settle(hook);
    const [item] = hook.result.current.items;
    expect(item).toMatchObject({ state: 'new' });
    expect(item?.readError).toBeUndefined();
    expect(item?.textReading).toBeUndefined();
  });

  it('another failure to start the reading is kept for the page', async () => {
    const { hook } = setup({ read: async () => { throw refused('job_running'); } });
    act(() => hook.result.current.addAsOne([file('a.jpg'), file('b.jpg')]));
    await settle(hook);
    expect(hook.result.current.items[0]?.readError).toBeDefined();
  });

  describe('with a model on', () => {
    const on = { providerOn: true, jobRunning: false, setting: 'ollama', model: 'm' };
    it('without a hint asks the question after the last page and reads only when answered', async () => {
      const { hook, read } = setup({ upload: async () => captured({ extractionState: on }), attach: async () => receipt({ extractionState: on }) as never });
      act(() => hook.result.current.addAsOne([file('a.jpg'), file('b.jpg')]));
      await settle(hook);
      expect(hook.result.current.items[0]).toMatchObject({ question: 'open' });
      expect(read).not.toHaveBeenCalled();
      await act(async () => {
        hook.result.current.setAnswer(hook.result.current.items[0]!.id, 'Tanken');
      });
      await act(async () => {
        await hook.result.current.read(hook.result.current.items[0]!.id);
      });
      expect(read.mock.calls).toEqual([['r-1', 'Tanken']]);
    });

    it('with a hint starts the model once and says so', async () => {
      const { hook, read } = setup({ upload: async () => captured({ extractionState: on, extractionHint: 'Tanken' }), attach: async () => receipt({ extractionState: on }) as never });
      act(() => hook.result.current.addAsOne([file('a.jpg'), file('b.jpg')], 'expense', 'Tanken'));
      await settle(hook);
      expect(read.mock.calls).toEqual([['r-1', '']]);
      expect(hook.result.current.items[0]).toMatchObject({ question: 'reading', hintTaken: true });
    });
  });

  it('single files behave as before', async () => {
    const { hook, upload, attach } = setup();
    act(() => hook.result.current.add([file('a.jpg'), file('b.jpg')]));
    await settle(hook);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(attach).not.toHaveBeenCalled();
    expect(upload.mock.calls.every(([, options]) => options.morePages === undefined)).toBe(true);
  });
});
