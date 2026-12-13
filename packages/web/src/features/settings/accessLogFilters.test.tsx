import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const routes = () =>
  signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: ['file_access:read'] })),
    'POST /api/commands/file_access.list': () => ok({ entries: [], nextBeforeId: null }),
  });
const calls = (api: ReturnType<typeof mockApi>) => api.callsTo('POST /api/commands/file_access.list').map((call) => call.body as Record<string, unknown>);

describe('the period of the access log', () => {
  it('reads the period from the address and sends instants with the end exclusive', async () => {
    const api = mockApi(routes());
    renderApp('/settings/access-log?period=custom&from=2026-12-01&to=2026-12-02');
    await waitFor(() => expect(calls(api).length).toBeGreaterThan(0));
    expect(calls(api)[0]).toMatchObject({ from: new Date(2026, 11, 1).toISOString(), to: new Date(2026, 11, 3).toISOString() });
    expect(screen.queryByLabelText('Von')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Bis (einschließlich)')).not.toBeInTheDocument();
  });

  it('puts a chosen period into the address and applies it at once, keeping the other filters apart', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    const view = renderApp('/settings/access-log');
    await user.selectOptions(await screen.findByLabelText('Zeitraum'), 'lastYear');
    await waitFor(() => expect(view.history.location.search).toContain('period=last-year'));
    const year = new Date().getFullYear() - 1;
    await waitFor(() => expect(calls(api).some((body) => body['from'] === new Date(year, 0, 1).toISOString())).toBe(true));
  });

  it('shows the filtered empty state and clears the period', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    const view = renderApp('/settings/access-log?period=2020-01');
    await user.click(await screen.findByRole('button', { name: 'Alle Filter entfernen' }));
    await waitFor(() => expect(view.history.location.search).not.toContain('period='));
  });
});
