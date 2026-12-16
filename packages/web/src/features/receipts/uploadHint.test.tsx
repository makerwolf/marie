import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { uploadReceipt, type CaptureResult } from '../../api/files';
import { mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';

vi.mock('../../api/files', async (original) => ({ ...(await original<typeof import('../../api/files')>()), uploadReceipt: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(uploadReceipt).mockReset();
});

const file = (name: string): File => new File([name], name, { type: 'application/pdf' });

describe('the hint of an upload on the page "Belege"', () => {
  it('goes with a dropped file, empties the field and is shown at the file', async () => {
    const user = userEvent.setup();
    mockApi(
      signedInRoutes({
        'GET /api/auth/session': () => ok(sessionView({ scopes: ['receipts:read', 'receipts:write', 'ledger:read'] })),
        'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null, withoutDate: 0, withoutAmount: 0 }),
      }),
    );
    vi.mocked(uploadReceipt).mockImplementation(async (sent, options) => {
      const known = sent.name === 'alt.pdf';
      return { created: !known, duplicateOf: known ? 'r-0' : null, receipt: { id: 'r-1', extractionHint: known ? null : options?.extractionHint } } as unknown as CaptureResult;
    });
    renderApp('/receipts');
    const field = await screen.findByTestId('upload-hint');
    await user.type(field, 'Tankrechnung Firmenauto');
    fireEvent.drop(document.body, { dataTransfer: { types: ['Files'], files: [file('neu.pdf'), file('alt.pdf')] } });

    await waitFor(() => expect(screen.getAllByTestId('upload-item-hint').map((node) => node.textContent)).toEqual([
      'Hinweis beim Beleg gespeichert: „Tankrechnung Firmenauto“',
      'Hinweis nicht übernommen, der Beleg war schon da: „Tankrechnung Firmenauto“',
    ]));
    expect(vi.mocked(uploadReceipt).mock.calls.map(([, options]) => options?.extractionHint)).toEqual(['Tankrechnung Firmenauto', 'Tankrechnung Firmenauto']);
    expect(field).toHaveValue('');
  });
});
