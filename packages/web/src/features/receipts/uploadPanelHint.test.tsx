import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderIn } from '../../test/render';
import { UploadPanel } from './UploadPanel';
import type { UploadItem } from './useUploadQueue';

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
