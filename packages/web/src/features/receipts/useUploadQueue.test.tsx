import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/errors';
import type { CaptureResult } from '../../api/files';
import { followDelayMs, FOLLOW_UNTIL_MS, useUploadQueue, type Uploader } from './useUploadQueue';

const file = (name: string): File => new File([name], name, { type: 'application/pdf' });
const captured = (id: string, created = true, duplicateOf: string | null = null) => ({ created, duplicateOf, receipt: { id } }) as unknown as CaptureResult;

describe('the upload queue', () => {
  it('uploads one file after another, each with its own result: new, already there, refused', async () => {
    const started: string[] = [];
    const uploader: Uploader = async (upload, { onProgress }) => {
      started.push(upload.name);
      onProgress(0.5);
      if (upload.name === 'dup.pdf') return captured('r-new', false, 'r-existing');
      if (upload.name === 'bad.pdf') throw new ApiError(422, { reason: 'domain_error', code: 'unsupported_file_type', message: 'No.' });
      return captured(`r-${upload.name}`);
    };
    const settled = vi.fn();
    const { result } = renderHook(() => useUploadQueue(settled, uploader));
    act(() => result.current.add([file('a.pdf'), file('dup.pdf'), file('bad.pdf'), file('b.pdf')]));
    expect(result.current.busy).toBe(true);
    await waitFor(() => expect(result.current.busy).toBe(false));

    expect(started).toEqual(['a.pdf', 'dup.pdf', 'bad.pdf', 'b.pdf']);
    expect(result.current.items.map((item) => [item.name, item.state, item.receiptId])).toEqual([
      ['a.pdf', 'new', 'r-a.pdf'],
      ['dup.pdf', 'duplicate', 'r-existing'],
      ['bad.pdf', 'refused', undefined],
      ['b.pdf', 'new', 'r-b.pdf'],
    ]);
    expect(result.current.items[2]?.error).toBeInstanceOf(ApiError);
    expect(settled).toHaveBeenCalledTimes(4);
  });

  it('follows a reading by rules: the file says it is being read, then where the receipt is, and the list is asked again', async () => {
    const uploader: Uploader = async (upload) =>
      ({ created: true, duplicateOf: null, receipt: { id: upload.name, status: 'inbox', extractionState: { providerOn: false, jobRunning: upload.name !== 'photo.png' } } }) as unknown as CaptureResult;
    const answers = [{ status: 'inbox', jobRunning: true }, { status: 'needs_review', jobRunning: false }];
    const follower = vi.fn(async (id: string) => (id === 'empty.pdf' ? { status: 'inbox', jobRunning: false } : (answers.shift() ?? { status: 'needs_review', jobRunning: false })));
    const settled = vi.fn();
    const { result } = renderHook(() => useUploadQueue(settled, uploader, undefined, follower));
    act(() => result.current.add([file('a.pdf'), file('empty.pdf'), file('photo.png')]));
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.items.map((item) => item.textReading)).toEqual(['running', 'running', undefined]);
    await waitFor(() => expect(result.current.items.map((item) => item.textReading)).toEqual(['read', undefined, undefined]), { timeout: 4000 });
    expect(follower).not.toHaveBeenCalledWith('photo.png');
    expect(settled).toHaveBeenCalledTimes(4);
    expect(settled).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'a.pdf', textReading: 'read' }));
  });

  it('sends the hint given when the files were added with every one of them, trimmed, and none when it is empty', async () => {
    const seen: string[] = [];
    const uploader: Uploader = async (upload, options) => {
      seen.push(`${upload.name}:${options.extractionHint ?? '-'}`);
      return captured(`r-${upload.name}`);
    };
    const { result } = renderHook(() => useUploadQueue(undefined, uploader));
    act(() => result.current.add([file('a.pdf'), file('b.pdf')], 'expense', '  Tankrechnung Firmenauto '));
    act(() => result.current.add([file('c.pdf')], 'expense', '   '));
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(seen).toEqual(['a.pdf:Tankrechnung Firmenauto', 'b.pdf:Tankrechnung Firmenauto', 'c.pdf:-']);
  });

  it('says of each file whether the receipt took its hint: not a known document, not one that came back without it', async () => {
    const uploader: Uploader = async (upload) => {
      const hint = upload.name === 'a.pdf' || upload.name === 'dup.pdf' ? 'Tankrechnung' : null;
      return { created: upload.name !== 'dup.pdf', duplicateOf: upload.name === 'dup.pdf' ? 'r-old' : null, receipt: { id: upload.name, extractionHint: hint } } as unknown as CaptureResult;
    };
    const { result } = renderHook(() => useUploadQueue(undefined, uploader));
    act(() => result.current.add([file('a.pdf'), file('dup.pdf'), file('e-invoice.xml')], 'expense', 'Tankrechnung'));
    act(() => result.current.add([file('b.pdf')]));
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.items.map((item) => item.hintTaken)).toEqual([true, false, false, undefined]);
  });

  it('uploads each file with the direction chosen when it was added', async () => {
    const seen: string[] = [];
    const uploader: Uploader = async (upload, { direction }) => {
      seen.push(`${upload.name}:${direction}`);
      return captured(`r-${upload.name}`);
    };
    const { result } = renderHook(() => useUploadQueue(undefined, uploader));
    act(() => result.current.add([file('a.pdf')]));
    act(() => result.current.add([file('b.pdf')], 'income'));
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(seen).toEqual(['a.pdf:expense', 'b.pdf:income']);
    expect(result.current.items.map((item) => item.direction)).toEqual(['expense', 'income']);
  });

  it('never runs two uploads at once', async () => {
    let running = 0;
    let most = 0;
    const uploader: Uploader = async (upload) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return captured(upload.name);
    };
    const { result } = renderHook(() => useUploadQueue(undefined, uploader));
    act(() => result.current.add([file('1.pdf'), file('2.pdf'), file('3.pdf')]));
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(most).toBe(1);
  });

  it('files added while one is running join the queue', async () => {
    const uploader: Uploader = async (upload) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return captured(upload.name);
    };
    const { result } = renderHook(() => useUploadQueue(undefined, uploader));
    act(() => result.current.add([file('1.pdf')]));
    act(() => result.current.add([file('2.pdf')]));
    await waitFor(() => expect(result.current.items.filter((item) => item.state === 'new')).toHaveLength(2));
  });

  it('finished entries can be dismissed or cleared; running ones stay', async () => {
    const uploader: Uploader = async (upload) => captured(upload.name);
    const { result } = renderHook(() => useUploadQueue(undefined, uploader));
    act(() => result.current.add([file('1.pdf'), file('2.pdf')]));
    await waitFor(() => expect(result.current.busy).toBe(false));
    act(() => result.current.dismiss(result.current.items[0]?.id ?? 0));
    expect(result.current.items).toHaveLength(1);
    act(() => result.current.clearFinished());
    expect(result.current.items).toHaveLength(0);
  });
});

describe('following a reading of a photo or scan (ADR-0060 slice 4)', () => {
  it('asks every 700 ms at first, then more slowly, and gives up after about ten minutes', () => {
    expect(followDelayMs(0)).toBe(700);
    expect(followDelayMs(9_999)).toBe(700);
    expect(followDelayMs(10_000)).toBe(2000);
    expect(followDelayMs(60_000)).toBe(5000);
    let elapsed = 0;
    let asks = 0;
    while (elapsed < FOLLOW_UNTIL_MS) {
      elapsed += followDelayMs(elapsed);
      asks += 1;
    }
    expect(FOLLOW_UNTIL_MS).toBe(600_000);
    expect(elapsed).toBeLessThan(FOLLOW_UNTIL_MS + 5000);
    expect(asks).toBeGreaterThan(100);
    expect(asks).toBeLessThan(200);
  });

  it('keeps asking while the job runs, longer than half a minute, and says where the receipt is when it ended', async () => {
    vi.useFakeTimers();
    try {
      const uploader: Uploader = async (upload) => ({ created: true, duplicateOf: null, receipt: { id: upload.name, status: 'inbox', extractionState: { providerOn: false, jobRunning: true } } }) as unknown as CaptureResult;
      let asked = 0;
      const follower = vi.fn(async () => {
        asked += 1;
        return asked < 30 ? { status: 'inbox', jobRunning: true } : { status: 'needs_review', jobRunning: false };
      });
      const { result } = renderHook(() => useUploadQueue(undefined, uploader, undefined, follower));
      act(() => result.current.add([new File(['x'], 'photo.jpg', { type: 'image/jpeg' })]));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(result.current.items[0]?.textReading).toBe('running');
      // the old limit (40 questions of 700 ms) ended after 28 seconds; 29 questions here take 15 x 700 ms and 14 x 2 s, 38 s
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      expect(result.current.items[0]?.textReading).toBe('running');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(result.current.items[0]?.textReading).toBe('read');
      expect(asked).toBe(30);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops asking when the page is left', async () => {
    vi.useFakeTimers();
    try {
      const uploader: Uploader = async (upload) => ({ created: true, duplicateOf: null, receipt: { id: upload.name, status: 'inbox', extractionState: { providerOn: false, jobRunning: true } } }) as unknown as CaptureResult;
      const follower = vi.fn(async () => ({ status: 'inbox', jobRunning: true }));
      const { result, unmount } = renderHook(() => useUploadQueue(undefined, uploader, undefined, follower));
      act(() => result.current.add([new File(['x'], 'photo.jpg', { type: 'image/jpeg' })]));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      const before = follower.mock.calls.length;
      expect(before).toBeGreaterThan(0);
      unmount();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(follower.mock.calls.length).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });
});
