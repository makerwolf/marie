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

  it('hides the select from people who may not read the agents', async () => {
    mockApi(signedInRoutes({ 'GET /api/auth/session': () => ok(sessionView({ scopes: ['file_access:read'] })), ...LOG }));
    renderApp('/settings/access-log');
    await screen.findByTestId('access-filters');
    expect(screen.queryByLabelText('Agent')).not.toBeInTheDocument();
  });
});
