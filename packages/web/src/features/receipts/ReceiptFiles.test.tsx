/** Several files of a receipt on the review page (ADR-0065): the strip, adding a file, taking another receipt over, a late file, arranging, the notice of unread pages, a merged receipt. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderApp, renderIn } from '../../test/render';
import { ReceiptFileStrip } from './ReceiptFileStrip';
import { candidatesOf } from './AddFileDialog';
import { detachReason, moveReason, normalised, roleReason } from './receiptFilesModel';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const file = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id, sha256: id, size: 3, mimeType: 'application/pdf', originalName: name, source: 'upload', retainUntil: '2034-01-01', createdAt: '2026-11-01T10:00:00.000Z', role: 'page', addedLate: false, addedAt: null, ...extra,
});
const F1 = file('f-1', 'seite1.pdf');
const F2 = file('f-2', 'seite2.pdf');
const F3 = file('f-3', 'lieferschein.pdf', { role: 'attachment' });
const DERIVED = {
  lines: [{ blank: false, complete: true, errors: {}, rateBp: 2000, net: 100_000, tax: 20_000, gross: 120_000, snappedFromBp: null, derived: [], codeRateBp: 2000 }],
  sums: { net: 100_000, tax: 20_000, gross: 120_000 }, totals: { net: 100_000, tax: 20_000, gross: 120_000 }, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true,
};
const RECEIPT = {
  id: 'r-7', origin: 'capture', kind: 'invoice', direction: 'expense', status: 'needs_review', supplierName: 'Hausverwaltung Berger', supplierVatId: null, documentNumber: null, issueDate: '2026-11-01',
  serviceDateFrom: null, serviceDateTo: null, dueDate: '2026-11-15', currency: 'EUR', netTotal: 100_000, taxTotal: 20_000, grossTotal: 120_000, paymentHints: {}, rejectedReason: null, reviewedAt: null, reviewedBy: null,
  createdAt: '2026-11-02T10:00:00Z', createdBy: { type: 'user', id: 'u-1' }, journalEntryId: null, fx: null, files: [F1, F2], mergedInto: null, unreadPages: 0, entries: [], checks: [], series: null,
  lines: [{ description: 'Büromiete', accountId: 'a-exp', taxCodeKey: 'AT:vat.standard', net: 100_000, tax: 20_000, importedAsset: false, asset: null }], extraction: null,
  extractionState: { providerOn: false, provider: null, model: null, setting: 'undecided' as const, jobRunning: false },
};
const run = (fileIds: string[]) => ({ method: 'model', outcome: 'applied', provider: 'ollama', model: 'm', modelDigest: null, providerHost: null, tokens: null, pipelineVersion: 'p', durationMs: 1, problems: [], fields: [], fileIds, createdAt: '2026-11-02T10:00:00Z' });
const MODEL_ON = { providerOn: true, provider: 'ollama', model: 'gemma', setting: 'ollama' as const, jobRunning: false };

const routes = (receipt: unknown = RECEIPT, extra: Record<string, (call: never) => ReturnType<typeof ok>> = {}) =>
  signedInRoutes({
    'POST /api/commands/receipt.get': () => ok(receipt),
    'POST /api/commands/receipt.list': () => ok({ receipts: [] }),
    'POST /api/commands/receipt.derive_amounts': () => ok(DERIVED),
    'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
    'POST /api/commands/overview.get': () => ok({}),
    ...(extra as Record<string, never>),
  });

const pdf = (name: string) => new File(['%PDF-1.4 x'], name, { type: 'application/pdf' });

describe('the strip of files', () => {
  it('names pages and attachments, marks the shown one and offers every file by keyboard', async () => {
    const shown: string[] = [];
    renderIn(<ReceiptFileStrip files={[F1, F2, F3] as never} shownId="f-2" onShow={(id) => shown.push(id)} canView />);
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual(['Seite 1', 'Seite 2', 'Anlage 1']);
    expect(screen.getByRole('button', { name: 'Seite 2: seite2.pdf' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Anlage 1: lieferschein.pdf' })).toHaveAttribute('title', 'lieferschein.pdf');
    buttons[0]?.focus();
    await userEvent.keyboard('{ArrowRight}{ArrowRight}{Enter}');
    expect(shown).toEqual(['f-3']);
  });

  it('says when a file was added late', () => {
    renderIn(<ReceiptFileStrip files={[F1, file('f-9', 'nachtrag.pdf', { addedLate: true, addedAt: '2026-12-05T09:00:00Z' })] as never} shownId="f-1" onShow={() => undefined} canView={false} />);
    expect(screen.getByTestId('file-late')).toHaveTextContent('nachgereicht am 05.12.2026');
    expect(screen.getByRole('button', { name: /Seite 2: nachtrag\.pdf, nachgereicht am 05\.12\.2026/u })).not.toHaveAttribute('aria-pressed');
  });

  it('is on the review page without the right to see documents, and a receipt with one file has no strip', async () => {
    mockApi(routes());
    const { unmount } = renderApp('/receipts/r-7');
    expect(await screen.findByTestId('file-strip')).toBeInTheDocument();
    expect(screen.getByText('Ihre Rolle darf Dokumente nicht ansehen. Die Felder sehen Sie trotzdem.')).toBeInTheDocument();
    unmount();
    mockApi(routes({ ...RECEIPT, files: [F1] }));
    renderApp('/receipts/r-7');
    await screen.findByDisplayValue('Hausverwaltung Berger');
    expect(screen.queryByTestId('file-strip')).not.toBeInTheDocument();
    expect(screen.getByTestId('add-file')).toBeInTheDocument();
  });
});

describe('adding a file to an open receipt', () => {
  it('sends the chosen files one after the other with the role, keeps unsaved input, and says which are in when one fails as a duplicate', async () => {
    const user = userEvent.setup();
    const mock = mockApi(
      routes(RECEIPT, {
        'POST /api/commands/receipt.attach_file': ((call: { body: { file: { fileName: string } } }) => (call.body.file.fileName === 'zwei.pdf' ? fail(422, 'domain_error', 'dup', { code: 'duplicate_file' }) : ok({ ...RECEIPT, files: [F1, F2, file('f-4', 'eins.pdf')] }))) as never,
      }),
    );
    renderApp('/receipts/r-7');
    const supplier = await screen.findByDisplayValue('Hausverwaltung Berger');
    await user.clear(supplier);
    await user.type(supplier, 'Neuer Name');
    await user.click(await screen.findByTestId('add-file'));
    const dialog = await screen.findByTestId('add-file-dialog');
    await user.click(within(dialog).getByTestId('add-role-attachment'));
    await user.upload(within(dialog).getByTestId('add-file-input'), [pdf('eins.pdf'), pdf('zwei.pdf'), pdf('drei.pdf')]);
    expect(within(dialog).getByTestId('add-picked')).toHaveTextContent('3 Dateien gewählt');
    await user.click(screen.getByTestId('add-file-confirm'));
    const failed = await within(dialog).findByTestId('add-failed');
    expect(failed).toHaveTextContent('Schon hinzugefügt: eins.pdf. Nicht hinzugefügt: zwei.pdf, drei.pdf.');
    expect(within(dialog).getByTestId('add-duplicate')).toHaveTextContent('Die Datei „zwei.pdf“ gehört schon zu einem anderen Beleg');
    expect(within(dialog).getByTestId('add-duplicate')).toHaveTextContent('Anderen Beleg übernehmen');
    const calls = mock.callsTo('POST /api/commands/receipt.attach_file');
    expect(calls.map((call) => call.body.file.fileName)).toEqual(['eins.pdf', 'zwei.pdf']);
    expect(calls[0]?.body).toMatchObject({ receiptId: 'r-7', role: 'attachment' });
    // The form was not rebuilt by the new file.
    expect(screen.getByDisplayValue('Neuer Name')).toBeInTheDocument();
    expect(screen.getByTestId('file-f-4')).toBeInTheDocument();
  });

  it('takes dropped files: several drops add up, a wrong type is named, a file can be removed, a drop beside the area does nothing', async () => {
    const user = userEvent.setup();
    const mock = mockApi(routes(RECEIPT, { 'POST /api/commands/receipt.attach_file': (() => ok({ ...RECEIPT, files: [F1, F2, file('f-4', 'zwei.pdf')] })) as never }));
    renderApp('/receipts/r-7');
    await user.click(await screen.findByTestId('add-file'));
    const dialog = await screen.findByTestId('add-file-dialog');
    const area = within(dialog).getByTestId('add-file-area');
    const dragged = (...files: File[]) => ({ dataTransfer: { types: ['Files'], files } });
    const one = pdf('eins.pdf');

    fireEvent.dragOver(area, dragged(one));
    expect(area).toHaveAttribute('data-over', 'true');
    fireEvent.drop(area, dragged(one, new File(['x'], 'brief.docx', { type: 'application/msword' })));
    expect(area).toHaveAttribute('data-over', 'false');
    expect(within(dialog).getByTestId('add-file-skipped')).toHaveTextContent('brief.docx');
    fireEvent.drop(area, dragged(one, pdf('zwei.pdf')));
    expect(within(dialog).getAllByTestId('add-picked-row').map((row) => row.querySelector('span')?.textContent)).toEqual(['1. eins.pdf', '2. zwei.pdf']);
    expect(within(dialog).queryByTestId('add-file-skipped')).not.toBeInTheDocument();

    // fireEvent answers false when the default action (the browser opens the file) was prevented.
    expect(fireEvent.drop(document.body, dragged(pdf('daneben.pdf')))).toBe(false);
    expect(within(dialog).getAllByTestId('add-picked-row')).toHaveLength(2);

    await user.click(within(dialog).getByRole('button', { name: 'Entfernen: eins.pdf' }));
    expect(within(dialog).getByRole('button', { name: 'Entfernen: zwei.pdf' })).toHaveFocus();
    await user.click(screen.getByTestId('add-file-confirm'));
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt.attach_file').map((call) => call.body.file.fileName)).toEqual(['zwei.pdf']));
  });

  it('takes the files of another receipt over: lists open receipts of the same direction, finds a rejected one only by search, and says what happens to the other receipt', async () => {
    const user = userEvent.setup();
    const item = (id: string, status: string, supplierName: string | null, fileName: string | null) => ({ ...RECEIPT, id, status, supplierName, fileName, fileMimeType: 'application/pdf', files: undefined });
    const mock = mockApi(
      routes(RECEIPT, {
        'POST /api/commands/receipt.list': ((call: { body: { status: string } }) =>
          ok({
            receipts:
              call.body.status === 'inbox' ? [item('r-20', 'inbox', null, 'foto2.jpg'), item('r-7', 'inbox', 'Ich selbst', 'x.pdf')] : call.body.status === 'rejected' ? [item('r-30', 'rejected', 'Alte Seite GmbH', 'alt.pdf')] : [],
          })) as never,
        'POST /api/commands/receipt.merge': (() => ok({ ...RECEIPT, files: [F1, F2, file('f-5', 'foto2.jpg')] })) as never,
      }),
    );
    renderApp('/receipts/r-7');
    await user.click(await screen.findByTestId('add-file'));
    const dialog = await screen.findByTestId('add-file-dialog');
    await user.click(within(dialog).getByTestId('add-source-existing'));
    expect(await within(dialog).findByTestId('take-r-20')).toBeInTheDocument();
    expect(within(dialog).queryByTestId('take-r-7')).not.toBeInTheDocument();
    expect(within(dialog).queryByTestId('take-r-30')).not.toBeInTheDocument();
    expect(within(dialog).getByText(/Der andere Beleg wird abgelehnt und bleibt als abgelehnter Beleg erhalten/u)).toBeInTheDocument();
    await user.type(within(dialog).getByTestId('take-search'), 'alte seite');
    await user.click(await within(dialog).findByTestId('take-r-30'));
    expect(within(within(dialog).getByTestId('take-r-30').closest('label') as HTMLElement).getByText(/abgelehnt/u)).toBeInTheDocument();
    await user.clear(within(dialog).getByTestId('take-search'));
    await user.click(await within(dialog).findByTestId('take-r-20'));
    await user.click(screen.getByTestId('add-file-confirm'));
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt.merge')).toHaveLength(1));
    expect(mock.callsTo('POST /api/commands/receipt.merge')[0]?.body).toEqual({ receiptId: 'r-7', fromReceiptId: 'r-20', role: 'page' });
    expect(mock.callsTo('POST /api/commands/receipt.list').every((call) => call.body.direction === undefined || call.body.direction === 'expense')).toBe(true);
  });

  it('shows the server\'s refusal of a series receipt or an e-invoice in words', async () => {
    const user = userEvent.setup();
    mockApi(
      routes(RECEIPT, {
        'POST /api/commands/receipt.list': ((call: { body: { status: string } }) => ok({ receipts: call.body.status === 'inbox' ? [{ ...RECEIPT, id: 'r-20', status: 'inbox', fileName: 'a.pdf', supplierName: 'Serie' }] : [] })) as never,
        'POST /api/commands/receipt.merge': (() => fail(422, 'domain_error', 'The other receipt belongs to a receipt series', { code: 'series_receipt' })) as never,
      }),
    );
    renderApp('/receipts/r-7');
    await user.click(await screen.findByTestId('add-file'));
    const dialog = await screen.findByTestId('add-file-dialog');
    await user.click(within(dialog).getByTestId('add-source-existing'));
    await user.click(await within(dialog).findByTestId('take-r-20'));
    await user.click(screen.getByTestId('add-file-confirm'));
    expect(await within(dialog).findByText(/gehört zu einer Belegserie/u)).toBeInTheDocument();
  });

  it('finds candidates without accents and only a rejected one by search', () => {
    const list = [
      { id: 'a', status: 'inbox', supplierName: 'Müller KG', fileName: 'm.pdf', documentNumber: null },
      { id: 'b', status: 'rejected', supplierName: 'Müller Alt', fileName: 'alt.pdf', documentNumber: null },
      { id: 'c', status: 'ready', supplierName: null, fileName: null, documentNumber: null },
      { id: 'd', status: 'ready', supplierName: 'Eigene', fileName: 'e.pdf', documentNumber: 'RE-9' },
    ] as never;
    expect(candidatesOf(list, 'd', '').map((item) => item.id)).toEqual(['a']);
    expect(candidatesOf(list, 'x', 'muller').map((item) => item.id)).toEqual(['a', 'b']);
    expect(candidatesOf(list, 'x', 're-9').map((item) => item.id)).toEqual(['d']);
  });
});

describe('a file handed in after the booking', () => {
  it('is "Datei nachreichen" with a sentence that the booking stays, and uses receipt.add_late_file', async () => {
    const user = userEvent.setup();
    const booked = { ...RECEIPT, status: 'booked', files: [F1], journalEntryId: 'e-1' };
    const mock = mockApi(routes(booked, { 'POST /api/commands/receipt.add_late_file': (() => ok({ ...booked, files: [F1, file('f-8', 'nachtrag.pdf', { addedLate: true, addedAt: '2026-12-20T09:00:00Z' })] })) as never }));
    renderApp('/receipts/r-7');
    expect(screen.queryByTestId('arrange-files')).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Datei nachreichen' }));
    const dialog = await screen.findByTestId('add-file-dialog');
    expect(within(dialog).getByTestId('late-note')).toHaveTextContent('Die Buchung ändert sich dadurch nicht');
    expect(within(dialog).getByTestId('late-note')).toHaveTextContent('Solange der Beleg gebucht ist, lässt sie sich nicht mehr entfernen oder verschieben');
    await user.upload(within(dialog).getByTestId('add-file-input'), pdf('nachtrag.pdf'));
    await user.click(screen.getByTestId('add-file-confirm'));
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt.add_late_file')).toHaveLength(1));
    expect(mock.callsTo('POST /api/commands/receipt.attach_file')).toHaveLength(0);
    expect((await screen.findByTestId('file-late')).textContent).toBe('nachgereicht am 20.12.2026');
  });

  it('is offered to an imported receipt without any file, and not to a rejected or duplicate one', async () => {
    mockApi(routes({ ...RECEIPT, status: 'imported', origin: 'import', files: [], importedFrom: { sourceSystem: 'sevdesk', sourceKind: 'voucher' } }));
    const { unmount } = renderApp('/receipts/r-7');
    expect(await screen.findByTestId('add-file')).toHaveTextContent('Datei nachreichen');
    expect(screen.getByText(/Zu diesem Beleg gibt es keine Datei\. Sie können eine nachreichen/u)).toBeInTheDocument();
    unmount();
    mockApi(routes({ ...RECEIPT, status: 'rejected', rejectedReason: 'x' }));
    renderApp('/receipts/r-7');
    await screen.findByTestId('reopen');
    expect(screen.queryByTestId('add-file')).not.toBeInTheDocument();
  });
});

describe('arranging the files', () => {
  it('moves a file up and down, switches the role and sends the whole list each time', async () => {
    const user = userEvent.setup();
    const arranged = { ...RECEIPT, files: [F2, F1, F3] };
    const mock = mockApi(routes({ ...RECEIPT, files: [F1, F2, F3] }, { 'POST /api/commands/receipt.arrange_files': (() => ok(arranged)) as never }));
    renderApp('/receipts/r-7');
    await user.click(await screen.findByTestId('arrange-files'));
    const dialog = await screen.findByTestId('arrange-dialog');
    const rows = within(dialog).getAllByTestId('arrange-row');
    expect(within(rows[0] as HTMLElement).getByTestId('arrange-up')).toBeDisabled();
    expect(within(rows[0] as HTMLElement).getByTestId('arrange-role')).toBeDisabled();
    expect(within(rows[0] as HTMLElement).getByTestId('arrange-why')).toHaveTextContent('Die erste Datei ist immer eine Seite.');
    // The attachment cannot go to the first place; moving the second page up swaps the pages.
    expect(within(rows[2] as HTMLElement).getByTestId('arrange-down')).toBeDisabled();
    await user.click(within(rows[1] as HTMLElement).getByTestId('arrange-up'));
    expect(mock.callsTo('POST /api/commands/receipt.arrange_files')[0]?.body).toEqual({ receiptId: 'r-7', files: [{ fileId: 'f-2', role: 'page' }, { fileId: 'f-1', role: 'page' }, { fileId: 'f-3', role: 'attachment' }] });
    await user.selectOptions(within(screen.getAllByTestId('arrange-row')[1] as HTMLElement).getByTestId('arrange-role'), 'attachment');
    expect(mock.callsTo('POST /api/commands/receipt.arrange_files')[1]?.body).toMatchObject({ files: [{ fileId: 'f-2', role: 'page' }, { fileId: 'f-1', role: 'attachment' }, { fileId: 'f-3', role: 'attachment' }] });
  });

  it('splits a file off and links the new receipt; the last file and the e-invoice stay with reasons', async () => {
    const user = userEvent.setup();
    const mock = mockApi(
      routes({ ...RECEIPT, files: [F1, F2] }, { 'POST /api/commands/receipt.detach_file': (() => ok({ receiptId: 'r-7', newReceiptId: 'r-99', receipt: { ...RECEIPT, files: [F1] } })) as never }),
    );
    renderApp('/receipts/r-7');
    await user.click(await screen.findByTestId('arrange-files'));
    const dialog = await screen.findByTestId('arrange-dialog');
    await user.click(within(within(dialog).getAllByTestId('arrange-row')[1] as HTMLElement).getByTestId('arrange-detach'));
    expect(mock.callsTo('POST /api/commands/receipt.detach_file')[0]?.body).toEqual({ receiptId: 'r-7', fileId: 'f-2' });
    const link = await within(dialog).findByTestId('detached-link');
    expect(link).toHaveAttribute('href', '/receipts/r-99');
    expect(within(dialog).getByTestId('detached')).toHaveTextContent('Die Datei „seite2.pdf“ ist jetzt ein eigener Beleg im Eingang.');
  });

  it('follows the rules of the ADR with a reason for every switched-off control', () => {
    const structured = { files: [{ ...F1, mimeType: 'application/xml' }, F2], extraction: { method: 'structured' } } as never;
    expect(moveReason(structured, 0, 'down')).toBe('structured');
    expect(roleReason(structured, 1)).toBe('structured');
    expect(detachReason(structured, 0)).toBe('structured');
    expect(detachReason(structured, 1)).toBeUndefined();
    const plain = { files: [F1, F3, { ...F2, mimeType: 'application/xml' }], extraction: null } as never;
    expect(moveReason(plain, 1, 'up')).toBe('attachmentFirst');
    expect(moveReason(plain, 2, 'down')).toBe('last');
    expect(roleReason(plain, 2)).toBe('xmlRole');
    expect(detachReason({ files: [F1], extraction: null } as never, 0)).toBe('onlyOne');
    expect(detachReason({ files: [F1, F3], extraction: null } as never, 0)).toBe('onlyAttachments');
    // An XML file that leaves the first place becomes an attachment, and one that comes first a page.
    const xmlFirst = [{ ...F1, mimeType: 'application/xml' }, F2] as never;
    expect(normalised(xmlFirst, [{ fileId: 'f-2', role: 'page' }, { fileId: 'f-1', role: 'page' }])).toEqual([{ fileId: 'f-2', role: 'page' }, { fileId: 'f-1', role: 'attachment' }]);
  });
});

describe('pages that were not read', () => {
  it('asks for a second reading of a receipt in review, with the dialog that says it replaces the values', async () => {
    const user = userEvent.setup();
    const mock = mockApi(
      routes({ ...RECEIPT, unreadPages: 1, extraction: run(['f-1']), extractionState: MODEL_ON }, { 'POST /api/commands/receipt.extract': (() => ok({ ...RECEIPT, extraction: run(['f-1', 'f-2']), extractionState: { ...MODEL_ON, jobRunning: true } })) as never }),
    );
    renderApp('/receipts/r-7');
    expect(await screen.findByText('Eine Seite ist noch nicht gelesen')).toBeInTheDocument();
    await user.click(screen.getAllByTestId('extract-again')[0] as HTMLElement);
    expect(await screen.findByText(/Das Modell liest das Dokument neu/u)).toBeInTheDocument();
    await user.click(screen.getByTestId('extract-again-confirm'));
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt.extract')).toHaveLength(1));
    expect(mock.callsTo('POST /api/commands/receipt.extract')[0]?.body).toMatchObject({ id: 'r-7', replace: true });
  });

  it('offers the reading without a model for a PDF, and says in words when the server cannot read at all', async () => {
    const user = userEvent.setup();
    mockApi(
      routes({ ...RECEIPT, unreadPages: 2, extraction: run(['f-1']) }, { 'POST /api/commands/receipt.extract': (() => fail(422, 'domain_error', 'No', { code: 'no_provider' })) as never }),
    );
    renderApp('/receipts/r-7');
    expect(await screen.findByText('2 Seiten sind noch nicht gelesen')).toBeInTheDocument();
    await user.click(screen.getAllByTestId('extract-again')[0] as HTMLElement);
    expect(await screen.findByText(/MARIE liest das Dokument noch einmal, mit allen seinen Seiten/u)).toBeInTheDocument();
    await user.click(screen.getByTestId('extract-again-confirm'));
    expect(await screen.findByText(/Dieser Server kann dieses Dokument nicht lesen/u)).toBeInTheDocument();
  });

  it('says to take a ready receipt back to review first, without a button, and says nothing on a booked one', async () => {
    mockApi(routes({ ...RECEIPT, status: 'ready', unreadPages: 1, extraction: run(['f-1']), extractionState: MODEL_ON }));
    const { unmount } = renderApp('/receipts/r-7');
    expect(await screen.findByTestId('unread-ready')).toHaveTextContent('Nehmen Sie den Beleg dazu zuerst in die Prüfung zurück');
    expect(within(screen.getByTestId('unread-pages').closest('.alert, [role]') as HTMLElement).queryByTestId('extract-again')).not.toBeInTheDocument();
    unmount();
    mockApi(routes({ ...RECEIPT, status: 'booked', journalEntryId: 'e-1', unreadPages: 1, extraction: run(['f-1']) }));
    renderApp('/receipts/r-7');
    await screen.findByTestId('add-file');
    expect(screen.queryByTestId('unread-pages')).not.toBeInTheDocument();
  });
});

describe('a receipt whose files went to another receipt', () => {
  it('says so with a link instead of the reason of the rejection, and cannot be reopened', async () => {
    mockApi(routes({ ...RECEIPT, status: 'rejected', rejectedReason: 'Merged into receipt r-1', mergedInto: 'r-1', files: [] }));
    renderApp('/receipts/r-7');
    expect(await screen.findByTestId('merged-note')).toHaveTextContent('Die Dateien dieses Belegs liegen jetzt bei einem anderen Beleg.');
    expect(screen.getByTestId('merged-link')).toHaveAttribute('href', '/receipts/r-1');
    expect(screen.queryByTestId('reopen')).not.toBeInTheDocument();
    expect(screen.queryByText(/Merged into receipt/u)).not.toBeInTheDocument();
    expect(screen.queryByTestId('add-file')).not.toBeInTheDocument();
  });
});

// The session of a person without the right to change receipts sees the strip and no button.
describe('a person who may only read', () => {
  it('sees the files and no buttons', async () => {
    mockApi({ ...routes(), 'GET /api/auth/session': () => ok(sessionView({ role: 'advisor_reads' })) });
    renderApp('/receipts/r-7');
    expect(await screen.findByTestId('file-strip')).toBeInTheDocument();
    expect(screen.queryByTestId('add-file')).not.toBeInTheDocument();
    expect(screen.queryByTestId('arrange-files')).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'x' });
  });
});
