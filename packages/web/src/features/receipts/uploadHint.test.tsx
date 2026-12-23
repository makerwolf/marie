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

const routes = (extract: () => unknown = () => ok({ id: 'r' })) =>
  signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: ['receipts:read', 'receipts:write', 'ledger:read'] })),
    'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null, withoutDate: 0, withoutAmount: 0 }),
    'POST /api/commands/receipt.extract': extract as never,
  });

const dragged = (...names: string[]) => ({ dataTransfer: { types: ['Files'], files: names.map(file) } });
const dropOn = (direction: 'expense' | 'income', ...names: string[]) => {
  fireEvent.dragEnter(document.body, dragged(...names));
  fireEvent.drop(screen.getByTestId(`drop-${direction}`), dragged(...names));
};

describe('expense or income on the page "Belege"', () => {
  const start = async () => {
    mockApi(routes());
    vi.mocked(uploadReceipt).mockImplementation(async () => ({ created: true, duplicateOf: null, receipt: { id: 'r-1', extractionHint: null, files: [] } }) as unknown as CaptureResult);
    renderApp('/receipts');
    await screen.findByTestId('file-input');
  };
  const directions = () => vi.mocked(uploadReceipt).mock.calls.map(([, options]) => options?.direction);

  it('asks nothing while no file is there', async () => {
    await start();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /Beleg/u })).not.toBeInTheDocument();
    expect(screen.queryByText(/Was laden Sie hoch|Was ist das für ein Beleg/u)).not.toBeInTheDocument();
    expect(screen.queryByTestId('drop-overlay')).not.toBeInTheDocument();
  });

  it.each(['expense', 'income'] as const)('a drop on the zone of %s uploads as that and the zones go', async (direction) => {
    await start();
    dropOn(direction, 'neu.pdf');
    await waitFor(() => expect(directions()).toEqual([direction]));
    expect(screen.queryByTestId('drop-overlay')).not.toBeInTheDocument();
  });

  it('marks the zone under the pointer and closes when the drag leaves', async () => {
    await start();
    fireEvent.dragEnter(document.body, dragged('a.pdf'));
    fireEvent.dragOver(screen.getByTestId('drop-income'), dragged('a.pdf'));
    expect(screen.getByTestId('drop-income')).toHaveAttribute('data-over', 'true');
    expect(screen.getByTestId('drop-expense')).toHaveAttribute('data-over', 'false');
    fireEvent.dragLeave(document.body, dragged('a.pdf'));
    expect(screen.queryByTestId('drop-overlay')).not.toBeInTheDocument();
  });

  it('the two buttons share the file picker, each with its direction', async () => {
    const user = userEvent.setup();
    await start();
    await user.click(screen.getByTestId('upload-income'));
    await user.upload(screen.getByTestId('file-input'), file('a.pdf'));
    await user.click(screen.getByRole('button', { name: 'Beleg hochladen' }));
    await user.upload(screen.getByTestId('file-input'), file('b.pdf'));
    await waitFor(() => expect(directions()).toEqual(['income', 'expense']));
  });
});

describe('the question what a receipt is for', () => {
  describe('without a hint, while a local model is on', () => {
    const unread = (id: string, mimeType = 'application/pdf', providerOn = true) =>
      ({
        created: true,
        duplicateOf: null,
        receipt: { id, status: 'inbox', extraction: null, series: null, extractionHint: null, files: [{ id: 'f', mimeType }], extractionState: { providerOn, provider: 'ollama', model: 'm', setting: 'ollama', jobRunning: false } },
      }) as unknown as CaptureResult;
    const start = async (extract: () => unknown = () => ok({ id: 'r' })) => {
      const api = mockApi(routes(extract));
      renderApp('/receipts');
      await screen.findByTestId('file-input');
      return api;
    };
    const drop = (...names: string[]) => fireEvent.drop(document.body, { dataTransfer: { types: ['Files'], files: names.map(file) } });

    it('asks what the receipt is for, with the focus in the field, and starts the model with the answer only then', async () => {
      const user = userEvent.setup();
      vi.mocked(uploadReceipt).mockImplementation(async () => unread('r-1'));
      const api = await start();
      drop('neu.pdf');
      const field = await screen.findByTestId('upload-question-hint');
      expect(vi.mocked(uploadReceipt).mock.calls[0]?.[1]).toMatchObject({ readLater: true });
      expect(field).toHaveFocus();
      expect(api.callsTo('POST /api/commands/receipt.extract')).toHaveLength(0);
      await user.type(field, 'Tankrechnung{Enter}');
      await waitFor(() => expect(screen.queryByTestId('upload-question')).not.toBeInTheDocument());
      expect(api.callsTo('POST /api/commands/receipt.extract').map((call) => call.body)).toEqual([{ id: 'r-1', extractionHint: 'Tankrechnung' }]);
      expect(screen.getByTestId('upload-item-hint')).toHaveTextContent('Hinweis beim Beleg gespeichert: „Tankrechnung“');
      expect(screen.getByTestId('upload-item-reading')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Beleg öffnen' })).toHaveFocus();
    });

    it('reads without an answer too, and one button starts all files with what was typed for each', async () => {
      const user = userEvent.setup();
      vi.mocked(uploadReceipt).mockImplementation(async (sent) => unread(sent.name));
      const api = await start();
      drop('a.pdf', 'b.pdf');
      await user.click(await screen.findByTestId('pages-each'));
      await waitFor(() => expect(screen.getAllByTestId('upload-question')).toHaveLength(2));
      expect(screen.queryByRole('button', { name: 'Fertige entfernen' })).not.toBeInTheDocument();
      await user.type(screen.getAllByTestId('upload-question-hint')[1]!, 'Hosting');
      await user.click(screen.getByRole('button', { name: 'Alle 2 Belege lesen lassen' }));
      await waitFor(() => expect(screen.queryAllByTestId('upload-question')).toHaveLength(0));
      expect(api.callsTo('POST /api/commands/receipt.extract').map((call) => call.body)).toEqual([{ id: 'a.pdf' }, { id: 'b.pdf', extractionHint: 'Hosting' }]);
    });

    it('keeps the question and the text when the model cannot be started', async () => {
      const user = userEvent.setup();
      vi.mocked(uploadReceipt).mockImplementation(async () => unread('r-1'));
      await start(() => ({ status: 422, body: { error: { reason: 'domain_error', code: 'no_provider', message: 'No.' } } }));
      drop('a.pdf');
      await user.type(await screen.findByTestId('upload-question-hint'), 'Hosting{Enter}');
      await waitFor(() => expect(screen.getByTestId('upload-question').querySelector('[role="alert"]')).not.toBeNull());
      expect(screen.getByTestId('upload-question-hint')).toHaveValue('Hosting');
    });

    it('asks nothing when no model is on or the file is not for a model', async () => {
      vi.mocked(uploadReceipt).mockImplementation(async (sent) => (sent.name === 'a.pdf' ? unread('r-1', 'application/pdf', false) : unread('r-2', 'application/xml')));
      await start();
      drop('a.pdf', 'b.xml');
      await userEvent.click(await screen.findByTestId('pages-each'));
      await waitFor(() => expect(screen.getAllByText(/Neu im Eingang/u)).toHaveLength(2));
      expect(screen.queryByTestId('upload-question')).not.toBeInTheDocument();
    });
  });
});
