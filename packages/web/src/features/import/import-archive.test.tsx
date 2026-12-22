import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const MAPPING = { state: 'ok', problems: [], rows: 1 };
const DRAFT = (invoiceArchive: Record<string, unknown>) => ({
  configured: true,
  draft: { id: 'd-1', version: 3, updatedAt: '2026-12-01T08:00:00.000Z' },
  source: { exportName: 'export-1', manifestSha256: 'a'.repeat(64), seal: 'ok', sealProblems: [] },
  scope: { cutoverDate: '2026-11-30', closedThroughYear: 2025, closedThroughChosen: true, assumeBaseCurrency: false, foreignCurrencyOpenYears: null, foreignCurrencyNeeded: false },
  plan: { state: 'ready', code: null },
  mappings: { bank: MAPPING, account: MAPPING, invoice: MAPPING },
  undecided: 0,
  decisions: { stored: 0, stale: null, unknown: null },
  invoiceArchive,
});

const RUN = (extra: Record<string, unknown>) => ({ state: 'idle', task: 'import', origin: 'none', startedAt: null, finishedAt: null, progress: [], report: null, failure: null, run: null, ...extra });

const routes = (invoiceArchive: Record<string, unknown>, extra: Record<string, Handler> = {}) =>
  signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'import:read', 'import:write'] })),
    'POST /api/commands/import_draft.get': () => ok(DRAFT(invoiceArchive)),
    'POST /api/commands/import_draft.preview': () => ok({ report: { sourceSystem: 'sevdesk', mode: 'dry_run', cutover: '2026-11-30', closedThroughYear: 2025, rowsRead: {}, missingResources: [], blockingResources: [], blockingTaxYears: [], planned: {}, problems: [] }, seal: 'ok', startDate: { proposed: null, latest: null }, mappings: { bank: MAPPING, account: MAPPING, invoice: MAPPING }, undecided: 0, decisions: { stored: 0, stale: 0, unknown: 0 } }),
    'POST /api/commands/import_draft.run_status': () => ok(RUN({})),
    ...extra,
  });

describe('the offer to add the invoices of closed years to the archive', () => {
  it('explains itself, asks before it writes, then shows the result as an archive run, not as an import', async () => {
    let state = RUN({});
    const api = mockApi(
      routes(
        { planned: 3, archived: 1, available: true },
        {
          'POST /api/commands/import_draft.run_status': () => ok(state),
          'POST /api/commands/import_draft.archive_invoices': () => {
            state = RUN({ state: 'finished', task: 'invoice_archive', origin: 'memory', finishedAt: '2026-12-22T10:00:00.000Z', report: { applied: { invoiceArchive: { planned: 3, created: 2, existing: 1, withFile: 2, skipped: 0, refused: {} } } } });
            return ok({ started: true });
          },
        },
      ),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=run');
    const offer = await screen.findByTestId('import-archive-offer');
    expect(offer).toHaveTextContent('Noch nicht im Archiv: 2 von 3 Rechnungen.');
    await user.click(within(offer).getByTestId('import-archive-start'));
    expect(api.callsTo('POST /api/commands/import_draft.archive_invoices')).toHaveLength(0);
    await user.click(screen.getByTestId('import-archive-confirm'));
    const result = await screen.findByTestId('import-archive-result');
    expect(result).toHaveTextContent('Neu im Archiv');
    expect(within(result).getByRole('link', { name: 'Zum Archiv der Rechnungen' })).toHaveAttribute('href', '/invoices?tab=archive');
    expect(screen.queryByText('Der Import ist abgeschlossen')).not.toBeInTheDocument();
    expect(screen.queryByText('Was der Import gemacht hat')).not.toBeInTheDocument();
  });

  it('offers the titles alone when only titles are missing, and counts them afterwards (ADR-0068)', async () => {
    let state = RUN({});
    mockApi(
      routes(
        { planned: 3, archived: 3, titlesMissing: 2, available: true },
        {
          'POST /api/commands/import_draft.run_status': () => ok(state),
          'POST /api/commands/import_draft.archive_invoices': () => {
            state = RUN({ state: 'finished', task: 'invoice_archive', origin: 'memory', finishedAt: '2026-12-22T10:00:00.000Z', report: { applied: { invoiceArchive: { planned: 3, created: 0, existing: 3, withFile: 0, skipped: 0, refused: {} }, titles: { added: 2, existing: 0 } } } });
            return ok({ started: true });
          },
        },
      ),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=run');
    const offer = await screen.findByTestId('import-archive-offer');
    expect(offer).toHaveTextContent('Titel aus dem alten System nachholen');
    expect(offer).toHaveTextContent('Bei 2 Rechnungen und Angeboten fehlt der Titel noch.');
    expect(offer).not.toHaveTextContent('Noch nicht im Archiv');
    await user.click(within(offer).getByRole('button', { name: 'Titel nachholen' }));
    await user.click(screen.getByTestId('import-archive-confirm'));
    const result = await screen.findByTestId('import-archive-result');
    expect(result).toHaveTextContent('Die Titel sind nachgeholt');
    expect(result).toHaveTextContent('Nachgeholte Titel2');
  });

  it('names both when invoices and titles are missing', async () => {
    mockApi(routes({ planned: 3, archived: 1, titlesMissing: 1, available: true }));
    renderApp('/settings/import?step=run');
    const offer = await screen.findByTestId('import-archive-offer');
    expect(offer).toHaveTextContent('Noch nicht im Archiv: 2 von 3 Rechnungen.');
    expect(offer).toHaveTextContent('Bei 1 Rechnung oder Angebot fehlt der Titel noch.');
    expect(within(offer).getByRole('button', { name: 'Rechnungen und Titel nachholen' })).toBeInTheDocument();
  });

  it.each([
    ['nothing is missing', { planned: 3, archived: 3, available: true }],
    ['no import was completed', { planned: 3, archived: 0, available: false }],
    ['there is no plan', { planned: null, archived: 0, available: true }],
  ])('is not there when %s', async (_name, invoiceArchive) => {
    mockApi(routes(invoiceArchive));
    renderApp('/settings/import?step=run');
    await screen.findByTestId('import-run-form');
    await waitFor(() => expect(screen.queryByTestId('import-archive-offer')).not.toBeInTheDocument());
  });
});
