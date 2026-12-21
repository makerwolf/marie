import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok } from '../../test/mockApi';
import { renderIn } from '../../test/render';
import { ExtractionNote } from './ExtractionNote';

afterEach(() => vi.unstubAllGlobals());

const run = { method: 'structured' as const, syntax: 'cii' as const, specification: 'urn:cen.eu:en16931:2017', container: 'xml' as const, problems: [], fileIds: [] as string[], createdAt: '2026-12-02T10:00:00Z' };

describe('ExtractionNote', () => {
  it('names the format and the source, and has no problem list when there is none', () => {
    renderIn(<ExtractionNote extraction={run} />);
    expect(screen.getByText('Aus der E-Rechnung gelesen')).toBeInTheDocument();
    expect(screen.getByTestId('extraction-from')).toHaveTextContent('CII / ZUGFeRD · Factur-X');
    expect(screen.queryByTestId('extraction-problems')).not.toBeInTheDocument();
  });

  it('says that the invoice was attached to a PDF, and the ebInterface version', () => {
    renderIn(<ExtractionNote extraction={{ ...run, syntax: 'ebinterface', specification: '6p1', container: 'pdf' }} />);
    expect(screen.getByTestId('extraction-from')).toHaveTextContent('ebInterface 6.1');
    expect(screen.getByTestId('extraction-from')).toHaveTextContent('PDF-Datei');
  });

  it('puts the problems in German for known codes and shows the message of an unknown one', () => {
    renderIn(
      <ExtractionNote
        extraction={{
          ...run,
          problems: [
            { code: 'breakdown_differs_from_totals', message: 'raw one' },
            { code: 'lines_not_taken', message: 'raw two' },
            { code: 'something_new', message: 'The reader says this.' },
          ],
        }}
      />,
    );
    const list = within(screen.getByTestId('extraction-problems'));
    expect(list.getByText('Die Summe der Steuerzeilen stimmt nicht mit den Gesamtbeträgen überein.')).toBeInTheDocument();
    expect(list.getByText(/Die Zeilen wurden nicht übernommen/u)).toBeInTheDocument();
    expect(list.getByText('The reader says this.')).toBeInTheDocument();
    expect(list.queryByText('raw one')).not.toBeInTheDocument();
  });

  it('shows BT-24 for CII and UBL, not for ebInterface (its version is in the format name)', () => {
    const { unmount } = renderIn(<ExtractionNote extraction={run} />);
    expect(screen.getByTestId('extraction-specification')).toHaveTextContent('Profil laut Datei (BT-24): urn:cen.eu:en16931:2017');
    unmount();
    renderIn(<ExtractionNote extraction={{ ...run, syntax: 'ebinterface', specification: '6p1' }} />);
    expect(screen.queryByTestId('extraction-specification')).not.toBeInTheDocument();
  });

  it('says in both languages that the buyer VAT id differs', () => {
    const problems = [{ code: 'buyer_not_organization', message: 'raw' }];
    const { unmount } = renderIn(<ExtractionNote extraction={{ ...run, problems }} />);
    expect(screen.getByText(/UID des Empfängers in der Datei weicht/u)).toBeInTheDocument();
    unmount();
    renderIn(<ExtractionNote extraction={{ ...run, problems }} />, { locale: 'en' });
    expect(screen.getByText(/buyer VAT id in the file differs/u)).toBeInTheDocument();
  });

  it('speaks English', () => {
    renderIn(<ExtractionNote extraction={{ ...run, syntax: 'ubl', problems: [{ code: 'gross_differs', message: 'x' }] }} />, { locale: 'en' });
    expect(screen.getByText('Read from the e-invoice')).toBeInTheDocument();
    expect(screen.getByTestId('extraction-from')).toHaveTextContent('UBL');
    expect(screen.getByText('Net plus tax does not equal the gross amount of the file.')).toBeInTheDocument();
  });

  it('shows nothing without a run', () => {
    renderIn(<ExtractionNote extraction={null} />);
    expect(screen.queryByText('Aus der E-Rechnung gelesen')).not.toBeInTheDocument();
  });
});

const field = (name: string, level: 'supported' | 'check' | 'doubt', reasons: string[] = [], unchanged = true) => ({ name, confidence: level === 'supported' ? 0.95 : 0.4, level, reasons, unchanged });
const model = (overrides: Record<string, unknown> = {}) =>
  ({
    method: 'model' as const,
    outcome: 'applied' as const,
    provider: 'ollama',
    model: 'qwen-vision:7b',
    modelDigest: null,
    pipelineVersion: 'prompt2-schema1-post1',
    durationMs: 1200,
    problems: [],
    fields: [field('supplierName', 'supported'), field('issueDate', 'check', ['role_unknown']), field('grossTotal', 'doubt', ['arithmetic_failed']), field('dueDate', 'doubt', ['not_grounded'], false)],
    createdAt: '2026-12-02T10:00:00Z',
    ...overrides,
  }) as never;
const idle = { providerOn: true, provider: 'ollama', model: 'qwen-vision:7b', providerHost: null, setting: 'ollama' as const, jobRunning: false };

describe('ExtractionNote, run of a local model', () => {
  it('names the model, says every value is a proposal and counts the fields that ask for a look and still hold the proposed value', () => {
    renderIn(<ExtractionNote extraction={model()} state={idle} receiptId="r-1" status="needs_review" mimeType="application/pdf" canWrite />);
    expect(screen.getByText('Von einem lokalen Modell gelesen')).toBeInTheDocument();
    expect(screen.getByTestId('extraction-from')).toHaveTextContent('qwen-vision:7b');
    expect(screen.getByTestId('extraction-from')).toHaveTextContent('Jeder Wert ist ein Vorschlag');
    // two fields ask for a look; the third was changed by a person and does not count
    expect(screen.getByTestId('extraction-look')).toHaveTextContent('Bitte prüfen Sie 2 Felder.');
    expect(screen.queryByTestId('extraction-no-text')).not.toBeInTheDocument();
    expect(screen.queryByTestId('extract')).not.toBeInTheDocument();
  });

  it('counts one in the singular and says so when no field is marked', () => {
    const { unmount } = renderIn(<ExtractionNote extraction={model({ fields: [field('supplierName', 'check')] })} />);
    expect(screen.getByTestId('extraction-look')).toHaveTextContent('Bitte prüfen Sie ein Feld.');
    unmount();
    renderIn(<ExtractionNote extraction={model({ fields: [field('supplierName', 'supported')] })} />);
    expect(screen.getByTestId('extraction-look')).toHaveTextContent('Kein Feld ist besonders gekennzeichnet.');
  });

  it('says once that the document has no readable text when every field has that reason', () => {
    renderIn(<ExtractionNote extraction={model({ fields: [field('supplierName', 'check', ['no_text_layer']), field('grossTotal', 'check', ['no_text_layer'])] })} />);
    expect(screen.getAllByTestId('extraction-no-text')).toHaveLength(1);
    expect(screen.getByTestId('extraction-no-text')).toHaveTextContent('keinen lesbaren Text');
  });

  it('says that a scan was checked by the text recognition', () => {
    renderIn(<ExtractionNote extraction={model({ fields: [field('supplierName', 'supported', ['ocr_grounded']), field('grossTotal', 'check', ['ocr_not_found'])] })} />);
    expect(screen.getByTestId('extraction-ocr')).toHaveTextContent('Scan oder Foto');
    expect(screen.queryByTestId('extraction-no-text')).not.toBeInTheDocument();
    expect(screen.getByTestId('extraction-look')).toHaveTextContent('Bitte prüfen Sie ein Feld.');
  });

  it('puts the problems of the run in words', () => {
    renderIn(<ExtractionNote extraction={model({ problems: [{ code: 'lines_not_taken', message: 'x' }, { code: 'nothing_found', message: 'y' }] })} />);
    const list = within(screen.getByTestId('extraction-problems'));
    expect(list.getByText(/Die Zeilen wurden nicht übernommen/u)).toBeInTheDocument();
    expect(list.getByText('Im Dokument wurde kein Wert gefunden.')).toBeInTheDocument();
  });

  it('says why there are no lines: no breakdown, or a breakdown whose arithmetic did not pass', () => {
    renderIn(<ExtractionNote extraction={model({ problems: [{ code: 'lines_no_breakdown', message: 'x' }, { code: 'lines_breakdown_failed', message: 'y' }] })} />);
    const list = within(screen.getByTestId('extraction-problems'));
    expect(list.getByText(/keine Steueraufteilung gefunden, und aus den Summen ließ sich keine Zeile bilden/u)).toBeInTheDocument();
    expect(list.getByText(/Steueraufteilung gefunden, aber ihre Rechnung ging nicht auf/u)).toBeInTheDocument();
  });

  it('counts the marks the page draws: the service period once, the totals with their fields', () => {
    renderIn(<ExtractionNote extraction={model({ fields: [field('servicePeriod', 'check'), field('netTotal', 'check'), field('grossTotal', 'check')] })} />);
    expect(screen.getByTestId('extraction-look')).toHaveAttribute('data-count', '3');
  });

  it('a run that was not applied says that nothing went into the receipt and gives no count', () => {
    renderIn(<ExtractionNote extraction={model({ outcome: 'not_applied', problems: [{ code: 'not_applied', message: 'z' }] })} />);
    expect(screen.getByTestId('extraction-from')).toHaveTextContent('Es wurde nichts in den Beleg übernommen.');
    expect(screen.queryByTestId('extraction-look')).not.toBeInTheDocument();
    expect(screen.getByText(/Die gelesenen Werte wurden nicht übernommen/u)).toBeInTheDocument();
  });

  it('Enter in the hint field confirms as the button does, once, also while suggestions show; a highlighted suggestion is taken first', async () => {
    const api = mockApi({
      'POST /api/commands/receipt.extract': () => ok({ id: 'r-1', extractionState: { ...idle, jobRunning: true } }),
      'POST /api/commands/receipt.list': () => ok({ receipts: [] }),
      'POST /api/commands/receipt.extraction_hints': () => ok({ hints: [{ text: 'Parkbeleg', count: 3 }, { text: 'Parkhaus Flughafen', count: 1 }] }),
    });
    renderIn(<ExtractionNote extraction={null} state={idle} receiptId="r-1" status="inbox" mimeType="application/pdf" canWrite />);
    await userEvent.click(screen.getByRole('button', { name: 'Dokument lesen lassen' }));
    const dialog = await screen.findByRole('dialog');
    const field = within(dialog).getByRole('combobox', { name: /Wofür ist dieser Beleg/u });
    await userEvent.type(field, 'Park');
    await within(dialog).findByRole('option', { name: 'Parkbeleg' });
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(field).toHaveValue('Parkbeleg');
    expect(api.callsTo('POST /api/commands/receipt.extract')).toHaveLength(0);
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.extract').map((call) => call.body)).toEqual([{ id: 'r-1', extractionHint: 'Parkbeleg' }]));
  });

  it('the first reading asks what the receipt is for before the model runs, and replaces nothing', async () => {
    const api = mockApi({ 'POST /api/commands/receipt.extract': () => ok({ id: 'r-1', extractionState: { ...idle, jobRunning: true } }), 'POST /api/commands/receipt.list': () => ok({ receipts: [] }) });
    renderIn(<ExtractionNote extraction={null} state={idle} receiptId="r-1" status="inbox" mimeType="application/pdf" canWrite />);
    await userEvent.click(screen.getByRole('button', { name: 'Dokument lesen lassen' }));
    const dialog = await screen.findByRole('dialog');
    expect(api.callsTo('POST /api/commands/receipt.extract')).toHaveLength(0);
    await userEvent.type(within(dialog).getByRole('combobox', { name: /Wofür ist dieser Beleg/u }), 'Hosting');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Lesen lassen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.extract').map((call) => call.body)).toEqual([{ id: 'r-1', extractionHint: 'Hosting' }]));
  });

  it('a failed run says so and offers to try again for a receipt in the inbox, which asks for a new run', async () => {
    const api = mockApi({ 'POST /api/commands/receipt.extract': () => ok({ id: 'r-1', extractionState: { ...idle, jobRunning: true } }), 'POST /api/commands/receipt.list': () => ok({ receipts: [] }) });
    renderIn(<ExtractionNote extraction={model({ outcome: 'failed', fields: [], problems: [{ code: 'timeout', message: 'q' }] })} state={idle} receiptId="r-1" status="inbox" mimeType="application/pdf" canWrite />);
    expect(screen.getByText('Das Modell konnte das Dokument nicht lesen')).toBeInTheDocument();
    expect(within(screen.getByTestId('extraction-problems')).getByText('Das Modell hat nicht rechtzeitig geantwortet.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Noch einmal versuchen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.extract')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/receipt.extract')[0]?.body).toEqual({ id: 'r-1' });
  });

  it('offers no retry when no model is on, the receipt is past review, or the person may not write', () => {
    for (const props of [
      { state: { ...idle, providerOn: false }, status: 'inbox' as const, canWrite: true },
      { state: idle, status: 'ready' as const, canWrite: true },
      { state: idle, status: 'inbox' as const, canWrite: false },
    ]) {
      const { unmount } = renderIn(<ExtractionNote extraction={model({ outcome: 'failed', fields: [] })} receiptId="r-1" mimeType="application/pdf" {...props} />);
      expect(screen.getByText('Das Modell konnte das Dokument nicht lesen')).toBeInTheDocument();
      expect(screen.queryByTestId('extract')).not.toBeInTheDocument();
      expect(screen.queryByTestId('extract-again')).not.toBeInTheDocument();
      unmount();
    }
  });

  it('without a run: a receipt in the inbox with a model on offers to have the document read', () => {
    renderIn(<ExtractionNote extraction={null} state={idle} receiptId="r-1" status="inbox" mimeType="application/pdf" canWrite />);
    expect(screen.getByText('Das Dokument wurde noch nicht gelesen')).toBeInTheDocument();
    expect(screen.getByText('Ein lokales Modell (qwen-vision:7b) kann die Werte als Vorschlag eintragen.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dokument lesen lassen' })).toBeInTheDocument();
  });

  it('without a run: nothing for an XML file, no model, or a receipt past the inbox', () => {
    const cases = [
      { state: idle, status: 'inbox' as const, mimeType: 'application/xml' },
      { state: { ...idle, providerOn: false }, status: 'inbox' as const, mimeType: 'application/pdf' },
      { state: idle, status: 'ready' as const, mimeType: 'application/pdf' },
    ];
    for (const props of cases) {
      const { container, unmount } = renderIn(<ExtractionNote extraction={null} receiptId="r-1" canWrite {...props} />);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it('while a job runs it says so as a status and offers no button', () => {
    renderIn(<ExtractionNote extraction={model({ outcome: 'failed', fields: [] })} state={{ ...idle, jobRunning: true }} receiptId="r-1" status="inbox" mimeType="application/pdf" canWrite />);
    expect(screen.getByRole('status')).toHaveTextContent('Das Dokument wird gelesen');
    expect(screen.queryByTestId('extract')).not.toBeInTheDocument();
    expect(screen.queryByText('Das Modell konnte das Dokument nicht lesen')).not.toBeInTheDocument();
  });

  it('speaks English', () => {
    renderIn(<ExtractionNote extraction={model()} />, { locale: 'en' });
    expect(screen.getByText('Read by a local model')).toBeInTheDocument();
    expect(screen.getByTestId('extraction-look')).toHaveTextContent('2 fields ask for a look.');
  });
});

describe('ExtractionNote, reading a receipt in review once more', () => {
  const props = { state: idle, receiptId: 'r-1', status: 'needs_review' as const, mimeType: 'application/pdf', canWrite: true };
  const button = () => screen.queryByRole('button', { name: 'Noch einmal lesen lassen' });

  it('is offered after an applied run, a run that was not applied and a failed run', () => {
    for (const extraction of [model(), model({ outcome: 'not_applied' }), model({ outcome: 'failed', fields: [] })]) {
      const { unmount } = renderIn(<ExtractionNote extraction={extraction} {...props} />);
      expect(button()).toBeEnabled();
      unmount();
    }
  });

  it('says "Dokument lesen lassen", not "noch einmal", where no run exists yet, and still replaces', async () => {
    const api = mockApi({ 'POST /api/commands/receipt.extract': () => ok({ id: 'r-1', extractionState: { ...idle, jobRunning: true } }), 'POST /api/commands/receipt.list': () => ok({ receipts: [] }) });
    renderIn(<ExtractionNote extraction={null} {...props} />);
    expect(button()).not.toBeInTheDocument();
    expect(screen.getByText('Das Dokument wurde noch nicht gelesen')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Dokument lesen lassen' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Dokument lesen lassen?' })).toBeInTheDocument();
    expect(within(dialog).getByText(/auch die, die Sie eingetragen haben/u)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Lesen lassen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.extract').map((call) => call.body)).toEqual([{ id: 'r-1', replace: true }]));
  });

  it('names the fields to look at under "Mehr dazu", in the order of the form', () => {
    renderIn(<ExtractionNote extraction={model({ fields: [field('supplierName', 'check'), field('issueDate', 'supported'), field('grossTotal', 'check')] })} {...props} />);
    const list = within(screen.getByTestId('extraction-look-list'));
    expect(screen.getByTestId('extraction-more')).toContainElement(screen.getByTestId('extraction-look-list'));
    expect(list.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Lieferant', 'Brutto laut Dokument']);
  });

  it('shows title, fields to look at and the button at once, and folds the rest open under "Mehr dazu"', async () => {
    renderIn(<ExtractionNote extraction={model({ problems: [{ code: 'nothing_found', message: 'y' }] })} {...props} />);
    const more = screen.getByTestId('extraction-more');
    expect(more).not.toHaveAttribute('open');
    expect(within(more).getByText('Mehr dazu, eine Auffälligkeit')).toBeInTheDocument();
    expect(more).toContainElement(screen.getByTestId('extraction-from'));
    expect(more).not.toContainElement(screen.getByTestId('extraction-look'));
    expect(more).not.toContainElement(button());
    await userEvent.click(within(more).getByText('Mehr dazu, eine Auffälligkeit'));
    expect(more).toHaveAttribute('open');
  });

  it('is not offered for a structured e-invoice, a receipt of a series, an unreadable file, no model, no right to write or a receipt outside review', () => {
    const cases: [Record<string, unknown>, unknown][] = [
      [{}, run],
      [{ inSeries: true }, model()],
      [{ mimeType: 'application/xml' }, model()],
      [{ state: { ...idle, providerOn: false } }, model()],
      [{ canWrite: false }, model()],
      [{ status: 'ready' }, model()],
      [{ status: 'booked' }, model()],
      [{ status: 'rejected' }, model()],
      [{ status: 'inbox' }, model()],
    ];
    for (const [change, extraction] of cases) {
      const { unmount } = renderIn(<ExtractionNote extraction={extraction as never} {...props} {...change} />);
      expect(button()).not.toBeInTheDocument();
      unmount();
    }
  });

  it('asks for a confirmation that says what the new run replaces, and asks with replace only after it', async () => {
    const api = mockApi({ 'POST /api/commands/receipt.extract': () => ok({ id: 'r-1', extractionState: { ...idle, jobRunning: true } }), 'POST /api/commands/receipt.list': () => ok({ receipts: [] }) });
    renderIn(<ExtractionNote extraction={model()} {...props} />);
    await userEvent.click(button()!);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Beleg noch einmal lesen lassen?' })).toBeInTheDocument();
    expect(within(dialog).getByText(/Das Modell liest das Dokument neu\. Was es liest, ersetzt die Werte und die Zeilen dieses Belegs, auch die, die Sie geändert haben\. Was es nicht liest, bleibt stehen\./u)).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/receipt.extract')).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Lesen lassen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.extract')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/receipt.extract')[0]?.body).toEqual({ id: 'r-1', replace: true });
  });

  it('shows the stored hint in the dialog and saves a changed or cleared one with the reading; an unchanged one is not sent', async () => {
    const api = mockApi({ 'POST /api/commands/receipt.extract': () => ok({ id: 'r-1', extractionState: { ...idle, jobRunning: true } }), 'POST /api/commands/receipt.list': () => ok({ receipts: [] }) });
    renderIn(<ExtractionNote extraction={model()} {...props} extractionHint="Tankrechnung" />);
    await userEvent.click(button()!);
    let field = within(await screen.findByRole('dialog')).getByLabelText('Hinweis für die Belegerkennung (freiwillig)');
    expect(field).toHaveValue('Tankrechnung');
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lesen lassen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.extract')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/receipt.extract')[0]?.body).toEqual({ id: 'r-1', replace: true });

    await userEvent.click(button()!);
    field = within(await screen.findByRole('dialog')).getByLabelText('Hinweis für die Belegerkennung (freiwillig)');
    await userEvent.clear(field);
    await userEvent.type(field, '  Hosting  ');
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lesen lassen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.extract')).toHaveLength(2));
    expect(api.callsTo('POST /api/commands/receipt.extract')[1]?.body).toEqual({ id: 'r-1', replace: true, extractionHint: 'Hosting' });

    await userEvent.click(button()!);
    field = within(await screen.findByRole('dialog')).getByLabelText('Hinweis für die Belegerkennung (freiwillig)');
    await userEvent.clear(field);
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lesen lassen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.extract')).toHaveLength(3));
    expect(api.callsTo('POST /api/commands/receipt.extract')[2]?.body).toEqual({ id: 'r-1', replace: true, extractionHint: null });
  });

  it('asks nothing when the person cancels', async () => {
    const api = mockApi({ 'POST /api/commands/receipt.extract': () => ok({ id: 'r-1' }) });
    renderIn(<ExtractionNote extraction={model()} {...props} />);
    await userEvent.click(button()!);
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Beleg noch einmal lesen lassen?' })).not.toBeInTheDocument());
    expect(api.callsTo('POST /api/commands/receipt.extract')).toHaveLength(0);
  });

  it('is disabled with unsaved input and says why', () => {
    renderIn(<ExtractionNote extraction={model()} {...props} unsaved />);
    expect(button()).toBeDisabled();
    expect(button()).toHaveAccessibleDescription('Speichern oder verwerfen Sie zuerst Ihre Änderungen.');
  });

  it('shows the running state instead of the button while a job reads', () => {
    renderIn(<ExtractionNote extraction={model()} {...props} state={{ ...idle, jobRunning: true }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Das Dokument wird gelesen');
    expect(button()).not.toBeInTheDocument();
  });

  it('speaks English', async () => {
    renderIn(<ExtractionNote extraction={model()} {...props} />, { locale: 'en' });
    await userEvent.click(screen.getByRole('button', { name: 'Have it read again' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Have the receipt read again?' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Have it read' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });
});

const rules = (overrides: Record<string, unknown> = {}) =>
  ({
    method: 'rules' as const,
    outcome: 'applied' as const,
    pipelineVersion: 'text-rules-8',
    durationMs: 8,
    problems: [],
    fields: [field('documentNumber', 'supported'), field('issueDate', 'check', ['role_unknown']), field('grossTotal', 'supported')],
    createdAt: '2026-12-17T10:00:00Z',
    ...overrides,
  }) as never;
const noModel = { providerOn: false, provider: null, model: null, providerHost: null, setting: 'undecided' as const, jobRunning: false };

describe('ExtractionNote, run of the rules over the text of a PDF (ADR-0060)', () => {
  it('says where the values come from, that nothing left the server and no model was used, and that the person checks', () => {
    renderIn(<ExtractionNote extraction={rules()} state={noModel} receiptId="r-1" status="needs_review" mimeType="application/pdf" canWrite canSetUp />);
    expect(screen.getByText('Aus dem Text des PDFs gelesen')).toBeInTheDocument();
    const from = screen.getByTestId('extraction-from');
    expect(from).toHaveTextContent('Nichts hat den Server verlassen');
    expect(from).toHaveTextContent('kein Modell');
    expect(from).toHaveTextContent('Jeder Wert ist ein Vorschlag');
    expect(screen.getByTestId('extraction-look')).toHaveTextContent('Bitte prüfen Sie ein Feld.');
    // no model is set up: nothing to read again with, and no claim that nothing can be read
    expect(screen.queryByTestId('extract-again')).not.toBeInTheDocument();
    expect(screen.queryByTestId('extraction-hint')).not.toBeInTheDocument();
    expect(screen.queryByText(/lokalen Modell gelesen/u)).not.toBeInTheDocument();
  });

  it('offers a second reading by a model once one is set up', () => {
    renderIn(<ExtractionNote extraction={rules()} state={idle} receiptId="r-1" status="needs_review" mimeType="application/pdf" canWrite />);
    expect(screen.getByRole('button', { name: 'Noch einmal lesen lassen' })).toBeInTheDocument();
  });

  it('says that nothing went into the receipt when it was changed meanwhile', () => {
    renderIn(<ExtractionNote extraction={rules({ outcome: 'not_applied' })} state={noModel} />);
    expect(screen.getByTestId('extraction-from')).toHaveTextContent('Es wurde nichts in den Beleg übernommen');
    expect(screen.queryByTestId('extraction-look')).not.toBeInTheDocument();
  });

  it('while the rules read it says so in plain words, without a model', () => {
    renderIn(<ExtractionNote extraction={null} state={{ ...noModel, jobRunning: true }} receiptId="r-1" status="inbox" mimeType="application/pdf" canWrite />);
    expect(screen.getByRole('status')).toHaveTextContent('MARIE liest den Text des Dokuments');
    expect(screen.queryByText(/lokales Modell liest/u)).not.toBeInTheDocument();
  });

  it('keeps the hint to set up a model for an unread receipt, and it does not claim that nothing can be read', async () => {
    renderIn(<ExtractionNote extraction={null} state={{ ...noModel }} receiptId="r-1" status="inbox" mimeType="image/jpeg" canWrite canSetUp />, { router: true });
    expect(await screen.findByTestId('extraction-hint')).toHaveTextContent('PDFs mit Text liest MARIE auch ohne Modell');
    expect(screen.getByTestId('extraction-hint')).toHaveTextContent('Fotos und Scans');
  });

  it('speaks English', () => {
    renderIn(<ExtractionNote extraction={rules()} state={noModel} />, { locale: 'en' });
    expect(screen.getByText('Read from the text of the PDF')).toBeInTheDocument();
    expect(screen.getByTestId('extraction-from')).toHaveTextContent('Nothing left the server, and no model was used');
  });
});

describe('ExtractionNote, a model next to the rules (ADR-0060 slice 3)', () => {
  const joint = (reasons: string[]) => model({ fields: [field('documentNumber', 'supported', ['grounded', ...reasons]), field('supplierName', 'supported')] });

  it('says that MARIE also read the text of the PDF and compared both, only when a field carries a reason of the rules', () => {
    const { unmount } = renderIn(<ExtractionNote extraction={joint(['readers_agree'])} state={idle} />);
    expect(screen.getByTestId('extraction-joint')).toHaveTextContent('auch den Text selbst gelesen und beides verglichen');
    unmount();
    const second = renderIn(<ExtractionNote extraction={joint(['read_by_rules'])} state={idle} />);
    expect(screen.getByTestId('extraction-joint')).toBeInTheDocument();
    second.unmount();
    renderIn(<ExtractionNote extraction={joint([])} state={idle} />);
    expect(screen.queryByTestId('extraction-joint')).not.toBeInTheDocument();
  });

  it('says it in English', () => {
    renderIn(<ExtractionNote extraction={joint(['readers_differ'])} state={idle} />, { locale: 'en' });
    expect(screen.getByTestId('extraction-joint')).toHaveTextContent('also read the text itself and compared both');
  });

  describe('the model failed and the values are those of the rules', () => {
    const failed = (code = 'provider_unreachable') => rules({ problems: [{ code, message: 'raw' }] });

    it('does not claim that no model was in use, names the cause, and offers reading again', () => {
      renderIn(<ExtractionNote extraction={failed()} state={idle} receiptId="r-1" status="needs_review" mimeType="application/pdf" canWrite />);
      expect(screen.getByText('Aus dem Text des PDFs gelesen, das Modell konnte nicht lesen')).toBeInTheDocument();
      const from = screen.getByTestId('extraction-from');
      expect(from).toHaveTextContent('Das Modell konnte dieses Dokument nicht lesen');
      expect(from).toHaveTextContent('Text des PDFs');
      expect(from).not.toHaveTextContent('kein Modell im Einsatz');
      expect(within(screen.getByTestId('extraction-problems')).getByText('Das Modell war nicht erreichbar.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Noch einmal lesen lassen' })).toBeInTheDocument();
    });

    it('links to the settings for a problem of the provider, for a person who may set up, and not for another cause', async () => {
      const { unmount } = renderIn(<ExtractionNote extraction={failed('provider_refused')} state={idle} receiptId="r-1" status="needs_review" mimeType="application/pdf" canWrite canSetUp />, { router: true });
      expect(await screen.findByTestId('extraction-settings-link')).toBeInTheDocument();
      unmount();
      const second = renderIn(<ExtractionNote extraction={failed('provider_refused')} state={idle} canWrite />, { router: true });
      expect(screen.queryByTestId('extraction-settings-link')).not.toBeInTheDocument();
      second.unmount();
      renderIn(<ExtractionNote extraction={failed('timeout')} state={idle} canWrite canSetUp />, { router: true });
      expect(await screen.findByTestId('extraction-problems')).toBeInTheDocument();
      expect(screen.queryByTestId('extraction-settings-link')).not.toBeInTheDocument();
      expect(within(screen.getByTestId('extraction-problems')).getByText('Das Modell hat nicht rechtzeitig geantwortet.')).toBeInTheDocument();
    });

    it('keeps the ordinary note of the rules when there is no failure, and speaks English', () => {
      const { unmount } = renderIn(<ExtractionNote extraction={rules()} state={noModel} />);
      expect(screen.getByText('Aus dem Text des PDFs gelesen')).toBeInTheDocument();
      unmount();
      renderIn(<ExtractionNote extraction={failed('timeout')} state={idle} />, { locale: 'en' });
      expect(screen.getByText('Read from the text of the PDF, the model could not read')).toBeInTheDocument();
      expect(screen.getByTestId('extraction-from')).toHaveTextContent('The model could not read this document');
      expect(screen.getByTestId('extraction-from')).not.toHaveTextContent('no model was used');
    });
  });
});

describe('ExtractionNote, text recognised from a photo or scan (ADR-0060 slice 4)', () => {
  const scan = (overrides: Record<string, unknown> = {}) =>
    rules({ fields: [field('grossTotal', 'check', ['ocr_grounded', 'only_on_document', 'recognised_once']), field('issueDate', 'check', ['ocr_grounded', 'role_unknown', 'recognised_once'])], ...overrides });

  it('says that the text was recognised in the picture on the server, without a model, and that single characters can be wrong', () => {
    renderIn(<ExtractionNote extraction={scan()} state={noModel} receiptId="r-1" status="needs_review" mimeType="image/jpeg" canWrite />);
    expect(screen.getByText('Aus dem Foto oder Scan gelesen')).toBeInTheDocument();
    const from = screen.getByTestId('extraction-from');
    expect(from).toHaveTextContent('im Bild auf Ihrem Server erkannt');
    expect(from).toHaveTextContent('Nichts hat den Server verlassen');
    expect(from).toHaveTextContent('kein Modell');
    expect(from).toHaveTextContent('Einzelne Zeichen können falsch erkannt sein');
    expect(from).toHaveTextContent('Jeder Wert ist ein Vorschlag');
    expect(from).not.toHaveTextContent('PDF');
    expect(screen.getByTestId('extraction-look')).toHaveTextContent('Bitte prüfen Sie 2 Felder.');
  });

  it('has the variant for a model that failed, and speaks English', () => {
    const failed = scan({ problems: [{ code: 'timeout', message: 'raw' }] });
    const { unmount } = renderIn(<ExtractionNote extraction={failed} state={idle} />);
    expect(screen.getByText('Aus dem Foto oder Scan gelesen, das Modell konnte nicht lesen')).toBeInTheDocument();
    expect(screen.getByTestId('extraction-from')).toHaveTextContent('Text im Bild');
    expect(screen.getByTestId('extraction-from')).not.toHaveTextContent('kein Modell im Einsatz');
    unmount();
    renderIn(<ExtractionNote extraction={scan()} state={noModel} />, { locale: 'en' });
    expect(screen.getByText('Read from the photo or scan')).toBeInTheDocument();
    expect(screen.getByTestId('extraction-from')).toHaveTextContent('Single characters can be recognised wrongly');
  });

  it('says one sentence for a model next to rules over a scan: not the one about the text of a PDF, not both', () => {
    const joint = model({ fields: [field('documentNumber', 'supported', ['ocr_grounded', 'readers_agree']), field('grossTotal', 'check', ['ocr_grounded', 'recognised_once', 'read_by_rules'])] });
    const { unmount } = renderIn(<ExtractionNote extraction={joint} state={idle} />);
    expect(screen.getAllByTestId('extraction-ocr')).toHaveLength(1);
    expect(screen.getByTestId('extraction-ocr')).toHaveTextContent('MARIE hat seinen Text selbst erkannt, die Werte daraus gelesen und beides verglichen');
    expect(screen.queryByTestId('extraction-joint')).not.toBeInTheDocument();
    unmount();
    // a text PDF keeps its sentence, a scan without values of the rules keeps the older one
    renderIn(<ExtractionNote extraction={model({ fields: [field('documentNumber', 'supported', ['grounded', 'readers_agree'])] })} state={idle} />);
    expect(screen.getByTestId('extraction-joint')).toBeInTheDocument();
    expect(screen.queryByTestId('extraction-ocr')).not.toBeInTheDocument();
  });

  it('says in the running state what is true for a photo: some seconds, not only a moment', () => {
    renderIn(<ExtractionNote extraction={null} state={{ ...noModel, jobRunning: true }} receiptId="r-1" status="inbox" mimeType="image/jpeg" canWrite />);
    const running = screen.getByRole('status');
    expect(running).toHaveTextContent('Foto oder Scan einige Sekunden');
    expect(running).not.toHaveTextContent('nur einen Moment');
  });
});

describe('ExtractionNote, run at an external provider', () => {
  const external = { providerOn: true, provider: 'openai_compatible', model: 'zai-org/GLM-5.3-Flash', providerHost: 'inference.hetzner.com', setting: 'openai_compatible' as const, jobRunning: false };
  it('says where the receipt was read when the run names a host', () => {
    renderIn(<ExtractionNote extraction={model({ provider: 'openai_compatible', model: 'zai-org/GLM-5.3-Flash', providerHost: 'inference.hetzner.com' })} state={external} receiptId="r-1" status="needs_review" mimeType="application/pdf" canWrite />);
    expect(screen.getByText('Von einem externen Modell gelesen')).toBeInTheDocument();
    expect(screen.getByTestId('extraction-from')).toHaveTextContent('Gelesen von zai-org/GLM-5.3-Flash bei inference.hetzner.com.');
  });

  it('an unread receipt names the provider, not a local model, in both languages', () => {
    const { unmount } = renderIn(<ExtractionNote extraction={null} state={external} receiptId="r-1" status="inbox" mimeType="application/pdf" canWrite />);
    expect(screen.getByText('Das Modell zai-org/GLM-5.3-Flash bei inference.hetzner.com kann die Werte als Vorschlag eintragen. Die Bilder der Seiten gehen dafür an diesen Anbieter.')).toBeInTheDocument();
    expect(screen.queryByText(/lokales Modell/u)).not.toBeInTheDocument();
    unmount();
    renderIn(<ExtractionNote extraction={null} state={external} receiptId="r-1" status="inbox" mimeType="application/pdf" canWrite />, { locale: 'en' });
    expect(screen.getByText(/The model zai-org\/GLM-5.3-Flash at inference.hetzner.com can fill in the values/u)).toBeInTheDocument();
  });

  it('keeps the sentence of a local model without a host', () => {
    renderIn(<ExtractionNote extraction={model({ providerHost: null })} state={idle} />);
    expect(screen.getByText('Von einem lokalen Modell gelesen')).toBeInTheDocument();
  });

  it('has a sentence for each new code of a failed run, in both languages, and links the setting for the three that pause', async () => {
    const codes = ['provider_auth', 'model_unavailable', 'provider_budget', 'rate_limited', 'request_too_large'];
    const failed = model({ outcome: 'failed', provider: 'openai_compatible', providerHost: 'inference.hetzner.com', fields: [], problems: codes.map((code) => ({ code, message: `raw ${code}` })) });
    const { unmount } = renderIn(<ExtractionNote extraction={failed} state={external} canSetUp />, { router: true });
    await screen.findByTestId('extraction-settings-link');
    const list = within(screen.getByTestId('extraction-problems'));
    for (const code of codes) expect(list.queryByText(`raw ${code}`)).not.toBeInTheDocument();
    expect(list.getByText(/Anbieter hat das Token nicht angenommen/u)).toBeInTheDocument();
    expect(list.getByText(/Das Modell gibt es beim Anbieter nicht mehr/u)).toBeInTheDocument();
    expect(list.getByText(/Limit Ihres Tokens/u)).toBeInTheDocument();
    expect(list.getByText(/zu viele Anfragen gebremst/u)).toBeInTheDocument();
    expect(list.getByText(/zu groß/u)).toBeInTheDocument();
    expect(screen.getByTestId('extraction-from')).toHaveTextContent('bei inference.hetzner.com');
    expect(screen.getByTestId('extraction-settings-link')).toBeInTheDocument();
    unmount();
    renderIn(<ExtractionNote extraction={failed} state={external} />, { locale: 'en' });
    expect(screen.getByText(/did not accept the token/u)).toBeInTheDocument();
  });

  describe('the first reading of a receipt in the inbox without a model (ADR-0065 section 6)', () => {
    const off = { providerOn: false, setting: 'undecided', jobRunning: false } as never;
    const note = (extra: Record<string, unknown>) => <ExtractionNote extraction={null} state={off} receiptId="r-1" status="inbox" mimeType="image/jpeg" canWrite {...extra} />;

    it('offers it in words of the rules when they can read the document', () => {
      renderIn(note({ rulesCanRead: true }));
      expect(screen.getByText('MARIE kann den Text dieses Dokuments selbst lesen und die Werte als Vorschlag eintragen.')).toBeInTheDocument();
      expect(screen.getByTestId('extract')).toBeInTheDocument();
    });

    it('offers nothing when the rules cannot read it, or the person may not write', () => {
      renderIn(note({}));
      expect(screen.queryByTestId('extract')).not.toBeInTheDocument();
      renderIn(note({ rulesCanRead: true, canWrite: false }));
      expect(screen.queryByTestId('extract')).not.toBeInTheDocument();
    });
  });
});
