import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import type { Preview, Statement } from './bankModel';
import { isBatchOfXml, isImportable, rowState, runImports, sortRows, summarizePreview, type BatchRow } from './batchModel';

const upload = vi.hoisted(() => ({ uploadBankStatement: vi.fn() }));
vi.mock('../../api/files', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../api/files')>()), uploadBankStatement: upload.uploadBankStatement }));

afterEach(() => {
  vi.unstubAllGlobals();
  upload.uploadBankStatement.mockReset();
});

const BANK_SCOPES = ['ledger:read', 'bank:read', 'bank:write'];
const ACCOUNT = { id: 'ba-1', name: 'Girokonto', iban: 'AT611904300234573201', currency: 'EUR', ledgerAccountId: 'a-bank', startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-02T08:00:00.000Z' };

function statement(id: string, fileName: string, overrides: Record<string, unknown> = {}): Statement {
  return { id, bankAccountId: 'ba-1', fileId: `f-${id}`, fileName, format: 'camt.053.001.02', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, entryCount: null, addedCount: null, duplicateCount: null, skippedPending: null, skippedBeforeSeam: null, skippedAfterSeam: null, sourceAccountRef: null, status: 'uploaded', warnings: [], createdAt: '2026-04-01T08:00:00.000Z', createdBy: { type: 'user', id: 'u-1' }, ...overrides } as Statement;
}

function part(from: string | null, to: string | null, opening: number | null, closing: number | null, entryCount: number, balanceCheck: 'ok' | 'failed' | 'not_checked' = 'ok') {
  return { accountIban: ACCOUNT.iban, currency: 'EUR', periodFrom: from, periodTo: to, openingBalance: opening, closingBalance: closing, entryCount, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, unreadable: {}, balanceCheck, balanceDifference: null, ibanMatches: true };
}

function camtPreview(...parts: ReturnType<typeof part>[]): Preview {
  return { format: 'camt.053.001.02', csv: null, statements: parts } as Preview;
}

function row(id: number, fileName: string, preview: Preview, options: { created?: boolean; status?: 'uploaded' | 'imported' } = {}): BatchRow {
  return { id, fileName, upload: { kind: 'uploaded', statement: statement(`st-${id}`, fileName, { status: options.status ?? 'uploaded' }), preview, created: options.created ?? true } };
}

describe('the batch model', () => {
  it('takes the batch flow for several XML files only', () => {
    const file = (name: string): File => new File(['x'], name);
    expect(isBatchOfXml([file('a.xml'), file('B.XML')])).toBe(true);
    expect(isBatchOfXml([file('a.xml')])).toBe(false);
    expect(isBatchOfXml([file('a.xml'), file('b.csv')])).toBe(false);
  });

  it('sorts by the period start of the first statement, files without a period last, then by name', () => {
    const rows = [
      row(1, 'z.xml', camtPreview(part(null, null, null, null, 0))),
      row(2, 'b.xml', camtPreview(part('2026-07-02', '2026-07-02', 0, 0, 1))),
      row(3, 'a.xml', camtPreview(part(null, null, null, null, 0))),
      row(4, 'c.xml', camtPreview(part('2026-07-01', '2026-07-01', 0, 0, 1))),
      { id: 5, fileName: 'broken.xml', upload: { kind: 'failed', error: new Error('x') } } as BatchRow,
    ];
    expect(sortRows(rows).map((entry) => entry.fileName)).toEqual(['c.xml', 'b.xml', 'a.xml', 'broken.xml', 'z.xml']);
  });

  it('names the state of each row', () => {
    const csv = { format: 'csv', csv: { separator: ';', encoding: 'utf-8', rows: [], suggestedMapping: null, savedMapping: null }, statements: [] } as unknown as Preview;
    const plain = camtPreview(part('2026-07-01', '2026-07-01', 0, 0, 1));
    expect(rowState(row(1, 'a.xml', plain).upload)).toBe('new');
    expect(rowState(row(2, 'a.xml', plain, { created: false }).upload)).toBe('seen');
    expect(rowState(row(3, 'a.xml', plain, { created: false, status: 'imported' }).upload)).toBe('imported');
    expect(rowState(row(4, 'a.csv', csv).upload)).toBe('single');
    expect(rowState({ kind: 'failed', error: new Error('x') })).toBe('failed');
    expect([1, 2, 3, 4].map((id) => isImportable(row(id, 'a.xml', id === 4 ? csv : plain, { created: id !== 2, status: id === 3 ? 'imported' : 'uploaded' })))).toEqual([true, true, false, false]);
  });

  it('sums a file with several statements: first start to last end, first opening, last closing, worst check', () => {
    const summary = summarizePreview(camtPreview(part('2026-07-01', '2026-07-01', 100, 150, 2), part('2026-07-02', '2026-07-03', 150, 120, 3, 'failed'), part('2026-07-04', '2026-07-04', 120, 120, 0, 'not_checked')));
    expect(summary).toMatchObject({ periodFrom: '2026-07-01', periodTo: '2026-07-04', openingBalance: 100, closingBalance: 120, entryCount: 5, balanceCheck: 'failed' });
  });

  it('imports one after another in the order given and goes on after a failure in the middle', async () => {
    const rows = ['a', 'b', 'c'].map((name, index) => row(index, `${name}.xml`, camtPreview(part('2026-07-01', '2026-07-01', 0, 0, 1))));
    const log: string[] = [];
    const settled: string[] = [];
    await runImports(
      rows,
      async (entry) => {
        log.push(`start ${entry.fileName}`);
        await Promise.resolve();
        if (entry.fileName === 'b.xml') throw new Error('refused');
        log.push(`end ${entry.fileName}`);
        return entry.fileName;
      },
      { onSettled: (entry, outcome) => settled.push(`${entry.fileName}:${outcome.ok}`) },
    );
    expect(log).toEqual(['start a.xml', 'end a.xml', 'start b.xml', 'start c.xml', 'end c.xml']);
    expect(settled).toEqual(['a.xml:true', 'b.xml:false', 'c.xml:true']);
    // a screen that was left stops the run before the next row
    const stopped: string[] = [];
    let left = false;
    await runImports(
      rows,
      async (entry) => {
        stopped.push(entry.fileName);
        left = true;
        return entry.fileName;
      },
      { shouldStop: () => left },
    );
    expect(stopped).toEqual(['a.xml']);
  });
});

function routes(overrides: Record<string, Handler> = {}): Record<string, Handler> {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: BANK_SCOPES })),
    'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [ACCOUNT] }),
    'POST /api/commands/bank_statement.list': () => ok({ statements: [] }),
    'POST /api/commands/bank_transaction.list': () => ok({ transactions: [], nextAfterId: null, accounts: [] }),
    ...overrides,
  });
}

const COUNTS = { duplicates: 0, skippedPending: 0, skippedZero: 0, beforeStartDate: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, unreadable: {} };

describe('several statement files on the Bank screen', () => {
  it('uploads all, shows them oldest first, imports in that order, and goes on after a failing file', async () => {
    const byName: Record<string, { statement: Statement; preview: Preview; created: boolean }> = {
      'tag-3.xml': { statement: statement('st-3', 'tag-3.xml'), preview: camtPreview(part('2026-07-03', '2026-07-03', 200, 250, 1)), created: true },
      'tag-1.xml': { statement: statement('st-1', 'tag-1.xml'), preview: camtPreview(part('2026-07-01', '2026-07-01', 100, 150, 2)), created: true },
      'tag-2.xml': { statement: statement('st-2', 'tag-2.xml'), preview: camtPreview(part('2026-07-02', '2026-07-02', 150, 200, 1)), created: true },
      'alt.xml': { statement: statement('st-0', 'alt.xml', { status: 'imported' }), preview: camtPreview(part('2026-06-30', '2026-06-30', 90, 100, 1)), created: false },
    };
    upload.uploadBankStatement.mockImplementation(async (file: File) => byName[file.name]);
    const order: string[] = [];
    const api = mockApi(
      routes({
        'POST /api/commands/bank_statement.import': (call) => {
          const id = (call.body as { id: string }).id;
          order.push(id);
          if (id === 'st-2') return fail(422, 'domain_error', 'The file does not add up.', { code: 'balance_mismatch' });
          return ok({ statement: statement(id, id, { status: 'imported', warnings: id === 'st-3' ? [{ code: 'statement_gap', message: 'gap' }] : [] }), counts: { ...COUNTS, added: id === 'st-1' ? 2 : 1 }, csvMappingSaved: false, autoTransfers: id === 'st-1' ? 2 : 0 });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank');
    const input = await screen.findByTestId('statement-input');
    await user.upload(input, ['tag-3.xml', 'tag-1.xml', 'tag-2.xml', 'alt.xml'].map((name) => new File(['<x/>'], name, { type: 'application/xml' })));

    const table = await screen.findByTestId('batch-table');
    const rows = within(table).getAllByTestId('batch-row');
    expect(rows.map((entry) => within(entry).getByRole('rowheader').textContent)).toEqual(['alt.xml', 'tag-1.xml', 'tag-2.xml', 'tag-3.xml']);
    expect(within(rows[0] as HTMLElement).getByTestId('batch-state')).toHaveTextContent('Schon eingelesen');
    expect(within(rows[1] as HTMLElement).getByTestId('batch-state')).toHaveTextContent('Neu');
    expect(table.querySelector('caption')).not.toBeNull();
    expect(screen.getByRole('heading', { name: 'Mehrere Kontoauszüge einlesen' })).toHaveFocus();
    const run = screen.getByTestId('batch-run');
    expect(run).toHaveTextContent('Alle einlesen (3)');

    await user.click(run);
    const result = await screen.findByTestId('batch-result');
    expect(order).toEqual(['st-1', 'st-2', 'st-3']);
    const resultRows = within(result).getAllByTestId('batch-result-row');
    expect(resultRows).toHaveLength(3);
    expect(resultRows[1]).toHaveTextContent('tag-2.xml');
    expect(resultRows[1]).toHaveTextContent('Der Kontoauszug geht nicht auf');
    expect(resultRows[2]).toHaveTextContent('fehlt ein Zeitraum');
    expect(screen.getByTestId('batch-total')).toHaveTextContent('2 Dateien eingelesen: 3 neue Bewegungen');
    expect(screen.getByTestId('batch-auto-transfers')).toHaveTextContent('2 Umbuchungen automatisch gebucht');
    expect(screen.getByTestId('batch-failed-count')).toHaveTextContent('1 Datei wurde nicht eingelesen');
    expect(screen.getByRole('heading', { name: 'Mehrere Kontoauszüge einlesen' })).toHaveFocus();
    expect(api.callsTo('POST /api/commands/bank_statement.import')).toHaveLength(3);
    await user.click(within(result).getByRole('button', { name: 'Schließen' }));
    await waitFor(() => expect(screen.queryByTestId('statement-batch')).not.toBeInTheDocument());
  });

  it('keeps the first file and says why when the files are not all XML', async () => {
    upload.uploadBankStatement.mockResolvedValue({ statement: statement('st-1', 'a.xml'), preview: camtPreview(part('2026-07-01', '2026-07-01', 0, 0, 1)), created: true });
    mockApi(routes());
    const user = userEvent.setup();
    renderApp('/bank');
    await user.upload(await screen.findByTestId('statement-input'), [new File(['<x/>'], 'a.xml', { type: 'application/xml' }), new File(['a;b'], 'b.csv', { type: 'text/csv' })]);
    expect(await screen.findByTestId('statement-import')).toBeInTheDocument();
    expect(screen.getByText(/nur bei Kontoauszügen im Format camt\.053/u)).toBeInTheDocument();
    expect(screen.queryByTestId('statement-batch')).not.toBeInTheDocument();
    expect(upload.uploadBankStatement).toHaveBeenCalledTimes(1);
  });
});
