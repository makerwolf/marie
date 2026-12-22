import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { mockApi, ok } from '../../test/mockApi';
import { renderIn } from '../../test/render';
import { UploadPanel } from './UploadPanel';
import { useUploadQueue, type Reader, type UploadItem, type Uploader } from './useUploadQueue';

const item = (extra: Partial<UploadItem>): UploadItem => ({ id: 1, name: 'a.pdf', size: 10, state: 'duplicate', progress: 1, direction: 'expense', receiptId: 'r-1', extractionHint: 'Tankrechnung', ...extra });
const show = (one: UploadItem) => renderIn(<UploadPanel items={[one]} onDismiss={() => undefined} onClear={() => undefined} onAnswer={() => undefined} onRead={async () => true} />, { router: true });

describe('the hint line of an uploaded file', () => {
  it('says the hint was not used for a duplicate that was sent with it', async () => {
    show(item({ hintTaken: false }));
    expect(await screen.findByTestId('upload-item-hint')).toHaveTextContent('Hinweis nicht übernommen, der Beleg war schon da');
  });

  it('says the hint was saved for a duplicate whose question was answered after the upload', async () => {
    show(item({ hintTaken: true, question: 'reading' }));
    expect(await screen.findByTestId('upload-item-hint')).toHaveTextContent('Hinweis beim Beleg gespeichert: „Tankrechnung“');
  });
});

describe('a hint used before, in the question after the upload', () => {
  const stored = { created: true, duplicateOf: null, receipt: { id: 'r-9', status: 'inbox', extraction: null, series: null, extractionHint: null, extractionState: { providerOn: true, jobRunning: false }, files: [{ mimeType: 'application/pdf' }] } };

  function Harness({ reader }: { reader: Reader }) {
    const queue = useUploadQueue(undefined, (async () => stored) as unknown as Uploader, reader);
    return (
      <>
        <button type="button" onClick={() => queue.add([new File(['x'], 'a.pdf', { type: 'application/pdf' })])}>
          Hinzufügen
        </button>
        <UploadPanel items={queue.items} onDismiss={queue.dismiss} onClear={queue.clearFinished} onAnswer={queue.setAnswer} onRead={queue.read} />
      </>
    );
  }

  it('starts the reading with that hint at one press, and again after a failure', async () => {
    mockApi({ 'POST /api/commands/receipt.extraction_hints': () => ok({ hints: [{ text: 'Diesel', count: 3 }, { text: 'Maut', count: 1 }] }) });
    const calls: string[][] = [];
    const reader: Reader = async (id, hint) => {
      calls.push([id, hint]);
      if (calls.length === 1) throw new Error('offline');
    };
    const user = userEvent.setup();
    renderIn(<Harness reader={reader} />, { router: true });
    await user.click(await screen.findByRole('button', { name: 'Hinzufügen' }));
    const group = await screen.findByRole('group', { name: 'Gleich lesen als:' });
    await user.click(within(group).getByRole('button', { name: 'Diesel' }));
    await waitFor(() => expect(calls).toEqual([['r-9', 'Diesel']]));
    await waitFor(() => expect(screen.getByTestId('upload-question-hint')).toHaveValue('Diesel'));
    await user.click(await screen.findByRole('button', { name: 'Diesel' }));
    await waitFor(() => expect(calls).toEqual([['r-9', 'Diesel'], ['r-9', 'Diesel']]));
    expect(await screen.findByTestId('upload-item-hint')).toHaveTextContent('Hinweis beim Beleg gespeichert: „Diesel“');
    expect(screen.queryByTestId('upload-question')).toBeNull();
  });
});
