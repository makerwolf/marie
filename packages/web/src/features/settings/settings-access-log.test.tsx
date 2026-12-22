import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const GRANT = { id: 'g-1', clientName: 'Claude Code', revokedAt: null, expiresAt: '2099-02-18T08:00:00.000Z' };
const OLD_GRANT = { id: 'g-2', clientName: 'Alter Agent', revokedAt: '2026-11-22T10:00:00.000Z', expiresAt: null };
const LOG = { 'POST /api/commands/file_access.list': () => ok({ entries: [], nextBeforeId: null }) };

describe('the access log agent filter', () => {
  it('offers all agents, revoked ones marked, and sends the chosen grant id', async () => {
    const api = mockApi(
      signedInRoutes({
        'GET /api/auth/session': () => ok(sessionView({ scopes: ['file_access:read', 'agents:read'] })),
        'POST /api/commands/agent.list_grants': () => ok({ grants: [GRANT, OLD_GRANT] }),
        ...LOG,
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/access-log');
    const select = await screen.findByLabelText('Agent');
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(3));
    expect(within(select).getByRole('option', { name: 'Alle' })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'Claude Code' })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'Alter Agent (Beendet)' })).toBeInTheDocument();
    await user.selectOptions(select, 'g-2');
    await user.click(screen.getByTestId('access-apply'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/file_access.list').some((call) => (call.body as { grantId?: string } | undefined)?.grantId === 'g-2')).toBe(true));
  });

  it('offers recurring receipts as a subject and sends it', async () => {
    const api = mockApi(
      signedInRoutes({
        'GET /api/auth/session': () => ok(sessionView({ scopes: ['file_access:read'] })),
        ...LOG,
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/access-log');
    const select = await screen.findByLabelText('Worauf');
    await user.selectOptions(select, 'Nur wiederkehrende Belege');
    await user.click(screen.getByTestId('access-apply'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/file_access.list').some((call) => (call.body as { subject?: string } | undefined)?.subject === 'receipt_series')).toBe(true));
  });

  it('offers bank statements as a subject and sends it', async () => {
    const api = mockApi(
      signedInRoutes({
        'GET /api/auth/session': () => ok(sessionView({ scopes: ['file_access:read'] })),
        ...LOG,
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/access-log');
    const select = await screen.findByLabelText('Worauf');
    await user.selectOptions(select, 'Nur Kontoauszüge');
    await user.click(screen.getByTestId('access-apply'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/file_access.list').some((call) => (call.body as { subject?: string } | undefined)?.subject === 'bank_statement')).toBe(true));
  });

  it('shows the read of the import context as an entry without a file', async () => {
    const entry = { id: 'a-1', occurredAt: '2026-12-07T08:00:00.000Z', actorName: 'Claude Code', documentNumber: null, documentRevision: null, receiptLabel: null, bankStatementLabel: null, actorType: 'agent', actorId: 'c-1', onBehalfOfUserId: null, grantId: 'g-1', channel: 'mcp', fileId: null, kind: 'import_context', receiptId: null, documentId: null, bankStatementId: null };
    mockApi(signedInRoutes({ 'GET /api/auth/session': () => ok(sessionView({ scopes: ['file_access:read'] })), 'POST /api/commands/file_access.list': () => ok({ entries: [entry], nextBeforeId: null }) }));
    renderApp('/settings/access-log');
    const table = await screen.findByTestId('access-table');
    expect(within(table).getByText(/Lieferanten, Kunden und Positionstexte der Zuordnung beim Import \(ohne Beträge\)/u)).toBeInTheDocument();
    expect(within(table).getByText('Namen und Texte des Imports gelesen')).toBeInTheDocument();
  });

  it('hides the select from people who may not read the agents', async () => {
    mockApi(signedInRoutes({ 'GET /api/auth/session': () => ok(sessionView({ scopes: ['file_access:read'] })), ...LOG }));
    renderApp('/settings/access-log');
    await screen.findByTestId('access-filters');
    expect(screen.queryByLabelText('Agent')).not.toBeInTheDocument();
  });

  it('names and links a read of an archived invoice and offers it as a subject', async () => {
    const entry = { id: 'f-1', occurredAt: '2026-12-22T10:00:00.000Z', actorName: 'Maria Muster', documentNumber: 'RE-2019-0007', documentRevision: null, receiptLabel: null, bankStatementLabel: null, actorType: 'user', actorId: 'u-1', onBehalfOfUserId: null, grantId: null, channel: 'ui', fileId: 'file-1', kind: 'view', receiptId: null, documentId: null, bankStatementId: null, receiptSeriesId: null, archivedInvoiceId: 'ar-1' };
    const api = mockApi(
      signedInRoutes({
        'GET /api/auth/session': () => ok(sessionView({ scopes: ['file_access:read'] })),
        'POST /api/commands/file_access.list': () => ok({ entries: [entry], nextBeforeId: null }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/access-log');
    expect(await screen.findByRole('link', { name: 'Rechnung aus dem Archiv RE-2019-0007' })).toHaveAttribute('href', '/invoices/archive/ar-1');
    await user.selectOptions(screen.getByLabelText('Worauf'), 'Nur Rechnungen aus dem Archiv');
    await user.click(screen.getByTestId('access-apply'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/file_access.list').some((call) => (call.body as { subject?: string } | undefined)?.subject === 'archived_invoice')).toBe(true));
  });
});
