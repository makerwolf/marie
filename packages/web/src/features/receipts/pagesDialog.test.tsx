import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { uploadReceipt, type CaptureResult } from '../../api/files';
import { mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { asksAboutPages, pageKindOf } from './pagesModel';

vi.mock('../../api/files', async (original) => ({ ...(await original<typeof import('../../api/files')>()), uploadReceipt: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(uploadReceipt).mockReset();
});

const jpeg = (name: string): File => new File([name], name, { type: 'image/jpeg' });
const pdf = (name: string): File => new File([name], name, { type: 'application/pdf' });

const stored = (id: string): CaptureResult =>
  ({ created: true, duplicateOf: null, receipt: { id, status: 'inbox', extraction: null, series: null, extractionHint: null, files: [{ id: 'f', mimeType: 'image/jpeg' }], extractionState: { providerOn: false, setting: 'undecided', jobRunning: false } } }) as unknown as CaptureResult;

async function start() {
  const api = mockApi(
    signedInRoutes({
      'GET /api/auth/session': () => ok(sessionView({ scopes: ['receipts:read', 'receipts:write', 'ledger:read'] })),
      'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null, withoutDate: 0, withoutAmount: 0 }),
      'POST /api/commands/receipt.attach_file': () => ok({ id: 'r-1', status: 'inbox', extraction: null, files: [], extractionState: { providerOn: false, setting: 'undecided', jobRunning: false } }),
      'POST /api/commands/receipt.extract': () => ok({ id: 'r-1' }),
      'POST /api/commands/receipt.get': () => ok({ status: 'needs_review', extractionState: { jobRunning: false } }),
    }),
  );
  renderApp('/receipts');
  await screen.findByTestId('upload-hint');
  return api;
}
const drop = (...files: File[]) => fireEvent.drop(document.body, { dataTransfer: { types: ['Files'], files } });

describe('which files raise the question', () => {
  it('two to twenty readable files, or one photo with the finger', () => {
    expect(asksAboutPages([jpeg('a.jpg'), pdf('b.pdf')], false)).toBe(true);
    expect(asksAboutPages([jpeg('a.jpg')], false)).toBe(false);
    expect(asksAboutPages([jpeg('a.jpg')], true)).toBe(true);
    expect(asksAboutPages([pdf('a.pdf')], true)).toBe(false);
    expect(asksAboutPages([jpeg('a.jpg'), new File(['x'], 'e.xml', { type: 'application/xml' })], false)).toBe(false);
    expect(asksAboutPages(Array.from({ length: 21 }, (_, index) => jpeg(`${index}.jpg`)), false)).toBe(false);
    expect(asksAboutPages(Array.from({ length: 20 }, (_, index) => jpeg(`${index}.jpg`)), false)).toBe(true);
  });
  it('judges by type, else by the ending', () => {
    expect(pageKindOf({ name: 'IMG_1.JPG', type: '' })).toBe('image');
    expect(pageKindOf({ name: 'x.pdf', type: 'application/octet-stream' })).toBe('pdf');
    expect(pageKindOf({ name: 'x.pdf', type: 'text/plain' })).toBeUndefined();
  });
});

describe('the question before the upload', () => {
  it('asks first, sends nothing on cancel and keeps the hint', async () => {
    const user = userEvent.setup();
    await start();
    await user.type(screen.getByTestId('upload-hint'), 'Parken');
    drop(jpeg('a.jpg'), jpeg('b.jpg'), jpeg('c.jpg'));
    expect(await screen.findByRole('heading', { name: '3 Dateien: ein Beleg oder mehrere?' })).toBeInTheDocument();
    expect(screen.getByTestId('pages-title')).toHaveFocus();
    expect(screen.getByTestId('pages-one')).toHaveTextContent('Ein Beleg mit 3 Seiten');
    expect(screen.getByTestId('pages-each')).toHaveTextContent('3 einzelne Belege');
    await user.click(screen.getByTestId('pages-cancel'));
    await waitFor(() => expect(screen.queryByTestId('pages-dialog')).not.toBeInTheDocument());
    expect(uploadReceipt).not.toHaveBeenCalled();
    expect(screen.getByTestId('upload-hint')).toHaveValue('Parken');
  });

  it('one receipt: the pages in the order shown, the first with morePages, then one reading; the hint is emptied', async () => {
    const user = userEvent.setup();
    vi.mocked(uploadReceipt).mockImplementation(async (sent) => stored(sent.name));
    const api = await start();
    await user.type(screen.getByTestId('upload-hint'), 'Parken');
    drop(jpeg('a.jpg'), jpeg('b.jpg'));
    await screen.findByTestId('pages-dialog');
    // b moves to the top; the focus stays with the moved row
    await user.click(screen.getAllByTestId('pages-up')[1]!);
    expect(within(screen.getAllByTestId('pages-row')[0]!).getByText('b.jpg')).toBeInTheDocument();
    await waitFor(() => expect(within(screen.getAllByTestId('pages-row')[0]!).getByTestId('pages-down')).toHaveFocus());
    await user.click(screen.getByTestId('pages-one'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.extract')).toHaveLength(1));
    expect(vi.mocked(uploadReceipt).mock.calls.map(([sent, options]) => [sent.name, options?.morePages, options?.extractionHint])).toEqual([['b.jpg', true, 'Parken']]);
    expect(api.callsTo('POST /api/commands/receipt.attach_file').map((call) => (call.body as { file: { fileName: string } }).file.fileName)).toEqual(['a.jpg']);
    expect(screen.getByTestId('upload-hint')).toHaveValue('');
    expect(await screen.findByTestId('upload-item-pages')).toHaveTextContent('Beleg mit 2 Seiten');
  });

  it('a receipt each: as before, one upload per file', async () => {
    const user = userEvent.setup();
    vi.mocked(uploadReceipt).mockImplementation(async (sent) => stored(sent.name));
    const api = await start();
    drop(pdf('a.pdf'), pdf('b.pdf'));
    await user.click(await screen.findByTestId('pages-each'));
    await waitFor(() => expect(uploadReceipt).toHaveBeenCalledTimes(2));
    expect(vi.mocked(uploadReceipt).mock.calls.every(([, options]) => options?.morePages === undefined)).toBe(true);
    expect(api.callsTo('POST /api/commands/receipt.attach_file')).toHaveLength(0);
  });

  it('files with the same name (a phone) can be moved and removed one by one', async () => {
    const user = userEvent.setup();
    await start();
    drop(jpeg('image.jpg'), jpeg('image.jpg'), jpeg('image.jpg'));
    await screen.findByTestId('pages-dialog');
    await user.click(screen.getAllByTestId('pages-remove')[1]!);
    expect(screen.getAllByTestId('pages-row')).toHaveLength(2);
    expect(screen.getByTestId('pages-title')).toHaveTextContent('2 Dateien: ein Beleg oder mehrere?');
    await user.click(screen.getAllByTestId('pages-remove')[0]!);
    // one left: it asks whether another page follows, and nothing can be removed
    expect(screen.getByTestId('pages-title')).toHaveTextContent('Gehört noch eine Seite dazu?');
    expect(screen.queryByTestId('pages-remove')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('pages-add')).toHaveFocus());
    expect(screen.getByTestId('pages-done')).toBeInTheDocument();
  });

  it('a drop while the question is open changes nothing', async () => {
    await start();
    drop(jpeg('a.jpg'), jpeg('b.jpg'));
    await screen.findByTestId('pages-dialog');
    drop(jpeg('c.jpg'), jpeg('d.jpg'));
    expect(screen.getAllByTestId('pages-row')).toHaveLength(2);
  });

  it('on a phone one photo opens it: another page, then one receipt; "Fertig" alone uploads as before', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)', media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, onchange: null, dispatchEvent: () => false }));
    vi.mocked(uploadReceipt).mockImplementation(async (sent) => stored(sent.name));
    const api = await start();
    await user.upload(screen.getByTestId('file-input'), jpeg('image.jpg'));
    expect(await screen.findByTestId('pages-title')).toHaveTextContent('Gehört noch eine Seite dazu?');
    expect(screen.queryByTestId('pages-one')).not.toBeInTheDocument();
    await user.upload(screen.getByTestId('pages-input'), jpeg('image.jpg'));
    expect(screen.getByTestId('pages-one')).toHaveTextContent('Ein Beleg mit 2 Seiten');
    await user.click(screen.getAllByTestId('pages-remove')[1]!);
    // back to one file: "Fertig" sends it as a single file
    expect(screen.getByTestId('pages-done')).toBeInTheDocument();
    await user.click(screen.getByTestId('pages-done'));
    await waitFor(() => expect(uploadReceipt).toHaveBeenCalledTimes(1));
    expect(vi.mocked(uploadReceipt).mock.calls[0]?.[1]?.morePages).toBeUndefined();
    expect(api.callsTo('POST /api/commands/receipt.attach_file')).toHaveLength(0);
  });

  it('adds pages up to 20 and says so', async () => {
    const user = userEvent.setup();
    await start();
    drop(jpeg('a.jpg'), jpeg('b.jpg'));
    await screen.findByTestId('pages-dialog');
    await user.upload(screen.getByTestId('pages-input'), Array.from({ length: 20 }, (_, index) => jpeg(`p${index}.jpg`)));
    expect(screen.getAllByTestId('pages-row')).toHaveLength(20);
    expect(screen.getByTestId('pages-add')).toBeDisabled();
    expect(screen.getByText(/höchstens 20 Seiten/u)).toBeInTheDocument();
    expect(screen.getByText(/Nicht aufgenommen: p18\.jpg, p19\.jpg/u)).toBeInTheDocument();
  });

  it('a tap beside the dialog keeps the photos: only "Abbrechen" (or Escape) gives them up', async () => {
    await start();
    drop(jpeg('image.jpg'), jpeg('image.jpg'));
    const dialog = (await screen.findByTestId('pages-dialog')).closest('dialog') as HTMLDialogElement;
    fireEvent.click(dialog);
    expect(screen.getAllByTestId('pages-row')).toHaveLength(2);
    await userEvent.click(screen.getByTestId('pages-cancel'));
    await waitFor(() => expect(screen.queryByTestId('pages-dialog')).not.toBeInTheDocument());
  });
});
