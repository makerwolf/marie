import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const MAPPING = { state: 'ok', problems: [], rows: 1 };
const DRAFT = {
  configured: true,
  draft: { id: 'd-1', version: 3, updatedAt: '2026-12-01T08:00:00.000Z' },
  source: { exportName: 'export-1', manifestSha256: 'a'.repeat(64), seal: 'ok', sealProblems: [] },
  scope: { cutoverDate: '2026-11-30', closedThroughYear: 2025, closedThroughChosen: true, assumeBaseCurrency: false, foreignCurrencyOpenYears: null, foreignCurrencyNeeded: false },
  plan: { state: 'ready', code: null },
  mappings: { bank: MAPPING, account: MAPPING, invoice: MAPPING },
  undecided: 0,
  decisions: { stored: 0, stale: null, unknown: null },
  invoiceArchive: { planned: 0, archived: 0, titlesMissing: 0, assetDetailsMissing: 0, available: false },
};
const NONE = { persons: 0, addresses: 0, eInvoiceAddresses: 0, buyerReferences: 0 };
const person = (contactId: string, name: string, usedByDocument: boolean) => ({ contactId, name, organisationId: 'o-1', organisationName: 'Thud Handels GmbH', usedByDocument, usedByArchive: false });

describe('adding the contact persons of an earlier import', () => {
  it('says what is missing, adds it, and offers to archive only the contact that nothing names', async () => {
    let found: unknown = { missing: { ...NONE, persons: 2 }, standalone: [] };
    const api = mockApi(
      signedInRoutes({
        'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'import:read', 'import:write', 'contacts:read', 'contacts:write'] })),
        'POST /api/commands/import_draft.get': () => ok(DRAFT),
        'POST /api/commands/import_draft.preview': () => ok({ report: { sourceSystem: 'sevdesk', mode: 'dry_run', cutover: '2026-11-30', closedThroughYear: 2025, rowsRead: {}, missingResources: [], blockingResources: [], blockingTaxYears: [], planned: {}, problems: [] }, seal: 'ok', startDate: { proposed: null, latest: null }, mappings: { bank: MAPPING, account: MAPPING, invoice: MAPPING }, undecided: 0, decisions: { stored: 0, stale: 0, unknown: 0 } }),
        'POST /api/commands/import_draft.run_status': () => ok({ state: 'idle', task: 'import', origin: 'none', startedAt: null, finishedAt: null, progress: [], report: null, failure: null, run: null }),
        'POST /api/commands/import_draft.contact_persons': () => ok(found),
        'POST /api/commands/import_draft.add_contact_persons': () => {
          found = { missing: NONE, standalone: [person('c-1', 'Wibble Zork', false), person('c-2', 'Anna Berger', true)] };
          return ok({ ...NONE, persons: 2 });
        },
        'POST /api/commands/contact.archive': () => {
          found = { missing: NONE, standalone: [person('c-2', 'Anna Berger', true)] };
          return ok({});
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=run');
    const block = await screen.findByTestId('import-persons');
    expect(block).toHaveTextContent('Personen als Ansprechperson: 2');
    await user.click(within(block).getByTestId('import-persons-add'));
    await screen.findByText('Ansprechpersonen nachgeholt');
    expect(await screen.findByText(/Bleibt, weil eine Rechnung oder ein Angebot/u)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Wibble Zork' })).toHaveAttribute('href', '/contacts/c-1');
    expect(screen.getAllByRole('button', { name: /archivieren/iu })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: /Wibble Zork.*archivieren|archivieren.*Wibble Zork/iu }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Wibble Zork' })).not.toBeInTheDocument());
    expect(api.callsTo('POST /api/commands/contact.archive')).toHaveLength(1);
  });
});
