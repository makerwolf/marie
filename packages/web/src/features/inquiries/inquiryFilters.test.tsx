import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const summary = {
  id: 'q-1', state: 'open', subject: null, askedBy: { id: 'u-1', name: 'Maria Muster' }, askingSide: 'organization', createdAt: '2026-12-01T09:00:00.000Z', doneAt: null, firstLines: 'Warum 10 %?',
  postCount: 1, lastPostAt: '2026-12-01T09:00:00.000Z', lastPostSide: 'organization', unread: 0, hasDraft: false, activityAt: '2026-12-01T09:00:00.000Z',
};

function routes(inquiries: unknown[] = [summary], overrides: Record<string, Handler> = {}) {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'inquiries:read', 'inquiries:write'] })),
    'POST /api/commands/inquiry.counts': () => ok({ unreadInquiries: 0, waiting: 0 }),
    'POST /api/commands/inquiry.list': () => ok({ inquiries, nextBefore: null, nextBeforeId: null }),
    ...overrides,
  });
}
const calls = (api: ReturnType<typeof mockApi>) => api.callsTo('POST /api/commands/inquiry.list').map((call) => call.body as Record<string, unknown>);

describe('the period of the inquiries', () => {
  it('sends the days of the period as instants, from inclusive and to exclusive, and offers no amount or direction', async () => {
    const api = mockApi(routes());
    renderApp('/inquiries?filter=all&period=custom&from=2026-12-01&to=2026-12-02');
    await screen.findByText('Warum 10 %?');
    const body = calls(api)[0] as { from: string; to: string };
    expect(body.from).toBe(new Date(2026, 11, 1).toISOString());
    expect(body.to).toBe(new Date(2026, 11, 3).toISOString());
    expect(screen.queryByRole('button', { name: 'Weitere Filter' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Richtung')).not.toBeInTheDocument();
  });

  it('keeps the period when the tab changes, and the tab when the period is removed', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    const view = renderApp('/inquiries?period=2026-12');
    await screen.findByText('Warum 10 %?');
    await user.click(screen.getByRole('tab', { name: 'Alle' }));
    await waitFor(() => expect(view.history.location.search).toContain('filter=all'));
    expect(view.history.location.search).toContain('period=2026-12');
    await user.click(screen.getByRole('button', { name: /Filter entfernen/u }));
    await waitFor(() => expect(view.history.location.search).not.toContain('period='));
    expect(view.history.location.search).toContain('filter=all');
  });

  it('says it is the filter that left the list empty', async () => {
    mockApi(routes([]));
    renderApp('/inquiries?filter=all&period=2020-01');
    expect(await screen.findByTestId('filtered-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('inquiries-empty')).not.toBeInTheDocument();
  });
});
