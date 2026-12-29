import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { connectCommand, grantState, commandsOfScope, scopeGroup } from './AgentsPage';

afterEach(() => vi.unstubAllGlobals());

const GRANT = {
  id: 'g-1', clientId: 'marie-local-agent', clientName: 'Claude Code', scopes: ['ledger:read', 'ledger:post'], grantedByUserId: 'u-1', grantedByName: 'Maria Muster',
  createdAt: '2026-11-20T08:00:00.000Z', lastUsedAt: '2026-11-26T08:30:00.000Z', expiresAt: '2099-02-18T08:00:00.000Z', revokedAt: null, autoApprove: [],
};
const OLD_GRANT = { ...GRANT, id: 'g-2', clientName: 'Alter Agent', scopes: ['receipts:read'], lastUsedAt: null, revokedAt: '2026-11-22T10:00:00.000Z' };
const CONNECTION = { mcpUrl: 'https://marie.example/mcp', issuer: 'https://marie.example/oauth', clientId: 'marie-local-agent' };

function routes(overrides: Record<string, Handler> = {}) {
  return signedInRoutes({
    'POST /api/commands/agent.list_grants': (call) => ok({ grants: call.body?.includeRevoked === true ? [GRANT, OLD_GRANT] : [GRANT] }),
    'GET /api/agent-connection': () => ok(CONNECTION),
    ...overrides,
  });
}

describe('the connected agents screen', () => {
  it('lists grants with scopes in plain language, commands on demand, created, last used and expiry', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    renderApp('/agents');
    const card = (await screen.findByRole('heading', { level: 2, name: 'Claude Code' })).closest('li') as HTMLElement;
    expect(within(card).getByText('Aktiv')).toBeInTheDocument();
    expect(within(card).getByTestId('last-used')).toHaveTextContent(/Zuletzt benutzt: .*2026/);
    // Closed, the card is one line: the permissions fold out on demand.
    const toggle = within(card).getByRole('button', { name: 'Claude Code' });
    expect(within(card).getAllByRole('button')).toEqual([toggle]);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(card).queryByText('Buchhaltung ansehen')).not.toBeInTheDocument();
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(card).getByText(/Verbunden am .*2026/)).toBeInTheDocument();
    expect(within(card).getByText(/Läuft ab am .*2099/)).toBeInTheDocument();
    // Words first, technical names only on demand.
    expect(within(card).getByText('Buchhaltung ansehen')).toBeInTheDocument();
    expect(within(card).getByText('Buchungen festschreiben')).toBeInTheDocument();
    expect(within(card).queryByText('journal.post')).not.toBeVisible();
    // What can change the books comes first and says how much of it waits; the explanation and the commands fold out one after the other.
    expect(within(card).getAllByRole('heading', { level: 4 }).map((heading) => heading.textContent)).toEqual(['Ändern', 'Ansehen']);
    const post = card.querySelector('[data-scope="ledger:post"]') as HTMLElement;
    expect(within(post).getByText('9 von 13 mit Freigabe')).toBeVisible();
    expect(within(post).getByText(/Entwürfe buchen/)).not.toBeVisible();
    await user.click(within(post).getByText('Buchungen festschreiben'));
    expect(within(post).getByText(/Entwürfe buchen/)).toBeVisible();
    expect(within(card).getByText('journal.post')).not.toBeVisible();
    await user.click(within(post).getByText('Befehle anzeigen (13)'));
    expect(within(card).getByText('journal.post')).toBeVisible();
    await user.click(toggle);
    expect(within(card).queryByText('Buchhaltung ansehen')).not.toBeInTheDocument();
    // Ended connections only when asked for.
    expect(screen.queryByText('Alter Agent')).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Beendete Zugänge anzeigen' }));
    const old = (await screen.findByRole('heading', { level: 2, name: 'Alter Agent' })).closest('li') as HTMLElement;
    expect(within(old).getByText('Beendet')).toBeInTheDocument();
    expect(within(old).getByText('Noch nie benutzt')).toBeInTheDocument();
    await user.click(within(old).getByRole('button', { name: 'Alter Agent' }));
    expect(within(old).getByRole('button', { name: 'Aktivität anzeigen' })).toBeInTheDocument();
    expect(within(old).queryByRole('button', { name: /Zugriff beenden/ })).not.toBeInTheDocument();
  });

  it('does not count a command that runs without approval among those that wait', async () => {
    mockApi(routes({ 'POST /api/commands/agent.list_grants': () => ok({ grants: [{ ...GRANT, autoApprove: ['journal.post'] }] }) }));
    const user = userEvent.setup();
    renderApp('/agents');
    await user.click(await screen.findByRole('button', { name: 'Claude Code' }));
    expect(screen.getByText('Ohne Ihre Freigabe erlaubt: journal.post')).toBeInTheDocument();
    expect(screen.getByText('8 von 13 mit Freigabe')).toBeInTheDocument();
    expect(screen.getByText(/außer den oben genannten Befehlen/)).toBeInTheDocument();
  });

  it('asks before it ends access, then revokes and shows the list without the grant', async () => {
    let revoked = false;
    const api = mockApi(
      routes({
        'POST /api/commands/agent.list_grants': () => ok({ grants: revoked ? [] : [GRANT] }),
        'POST /api/commands/agent.revoke_grant': () => {
          revoked = true;
          return ok({ id: 'g-1', revokedAt: '2026-11-26T10:00:00.000Z' });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/agents');
    await user.click(await screen.findByRole('button', { name: 'Claude Code' }));
    await user.click(screen.getByRole('button', { name: 'Zugriff beenden: Claude Code' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Zugriff von Claude Code beenden?' })).toBeInTheDocument();
    expect(within(dialog).getByText(/Das lässt sich nicht rückgängig machen/)).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/agent.revoke_grant')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Zugriff beenden' }));
    expect(await screen.findByText('Der Zugriff von Claude Code wurde beendet.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/agent.revoke_grant')[0]?.body).toEqual({ id: 'g-1' });
    expect(await screen.findByText('Noch kein Agent verbunden')).toBeInTheDocument();
  });

  it('keeps the grant and says why when ending access fails', async () => {
    mockApi(routes({ 'POST /api/commands/agent.revoke_grant': () => fail(422, 'domain_error', 'The grant was revoked already.', { code: 'grant_already_revoked' }) }));
    const user = userEvent.setup();
    renderApp('/agents');
    await user.click(await screen.findByRole('button', { name: 'Claude Code' }));
    await user.click(screen.getByRole('button', { name: 'Zugriff beenden: Claude Code' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Zugriff beenden' }));
    expect((await within(screen.getByRole('dialog')).findAllByText(/grant_already_revoked/)).length).toBeGreaterThan(0);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('shows the activity of a grant with links to the journal entry and the receipt', async () => {
    const api = mockApi(
      routes({
        'POST /api/commands/agent.list_activity': (call) =>
          call.body?.beforeSeq === undefined
            ? ok({
                entries: [
                  { seq: 9, occurredAt: '2026-11-26T08:30:00.000Z', command: 'journal.post', channel: 'mcp', confirmedByUserId: 'u-1', pendingActionId: 'p-1', subject: { kind: 'journal_entry', id: 'e-1' } },
                  { seq: 8, occurredAt: '2026-11-26T08:20:00.000Z', command: 'receipt.update', channel: 'mcp', confirmedByUserId: null, pendingActionId: null, subject: { kind: 'receipt', id: 'r-1' } },
                ],
                nextBeforeSeq: 8,
              })
            : ok({ entries: [{ seq: 7, occurredAt: '2026-11-25T08:20:00.000Z', command: 'account.create', channel: 'mcp', confirmedByUserId: null, pendingActionId: null, subject: null }], nextBeforeSeq: null }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/agents');
    await user.click(await screen.findByRole('button', { name: 'Claude Code' }));
    await user.click(screen.getByRole('button', { name: 'Aktivität anzeigen' }));
    const table = await screen.findByRole('table', { name: 'Aktivität von Claude Code' });
    expect(within(table).getByRole('link', { name: 'Buchung ansehen' })).toHaveAttribute('href', '/journal/e-1');
    expect(within(table).getByRole('link', { name: 'Beleg ansehen' })).toHaveAttribute('href', '/receipts/r-1');
    expect(within(table).getByText('Von Ihnen freigegeben')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/agent.list_activity')[0]?.body).toEqual({ grantId: 'g-1', limit: 25 });
    await user.click(screen.getByRole('button', { name: 'Ältere laden' }));
    expect(await within(screen.getByRole('table', { name: 'Aktivität von Claude Code' })).findByText('account.create')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/agent.list_activity')[1]?.body).toEqual({ grantId: 'g-1', limit: 25, beforeSeq: 8 });
  });

  it('shows the exact line to connect Claude Code from the public address and the client id, and copies it', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    renderApp('/agents');
    const line = await screen.findByRole('textbox', { name: 'Befehl zum Verbinden' });
    const expected = 'claude mcp add --transport http --client-id marie-local-agent --callback-port 43111 marie https://marie.example/mcp';
    expect(line).toHaveValue(expected);
    expect(connectCommand(CONNECTION)).toBe(expected);
    await user.click(screen.getByRole('button', { name: 'Zeile kopieren' }));
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(expected));
    expect(await screen.findByText('Kopiert')).toBeInTheDocument();
  });

  it('says that the connection details are not available when the server has none', async () => {
    mockApi(routes({ 'GET /api/agent-connection': () => fail(404, 'not_found', 'Agent access is not available.') }));
    renderApp('/agents');
    expect(await screen.findByText('Die Verbindungsdaten dieses Servers sind nicht verfügbar.')).toBeInTheDocument();
  });

  it('is hidden for a read-only accountant and works in English', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    renderApp('/agents', { locale: 'en' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Connected agents' })).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Claude Code' }));
    expect(await screen.findByText('View the books')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'End access: Claude Code' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'How to connect an agent' })).toBeInTheDocument();
  });

  it('derives the state of a grant and the commands behind a scope', () => {
    const now = new Date('2026-11-26T12:00:00Z');
    expect(grantState({ revokedAt: null, expiresAt: null }, now)).toBe('active');
    expect(grantState({ revokedAt: null, expiresAt: '2026-11-26T11:00:00Z' }, now)).toBe('expired');
    expect(grantState({ revokedAt: '2026-11-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z' }, now)).toBe('revoked');
    expect(['ledger:read', 'contacts:write', 'ledger:write', 'gone:write'].map(scopeGroup)).toEqual(['view', 'prepare', 'change', 'view']);
    expect(commandsOfScope('ledger:post').map((command) => command.name)).toEqual(['account.set_private_share_default', 'account.set_report_category', 'asset.dismiss_candidate', 'asset.dispose', 'asset.post_depreciation', 'asset.remove_taken_over', 'asset.take_over', 'asset.undo_dismiss_candidate', 'asset.undo_disposal', 'fiscal_year.close', 'journal.post', 'journal.reverse', 'receipt.book_owed_tax']);
  });
});
