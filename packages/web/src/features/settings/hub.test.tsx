import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { createTranslator } from '../../i18n/translator';
import { SETTINGS_ROWS, shownGroups } from './settingsRows';

const OWNER_SCOPES = ['ledger:read', 'bank:read', 'receipts:read', 'import:read', 'handover:export', 'members:read', 'mail_settings:read', 'bank_fetch_key:read', 'file_access:read', 'setup:write'];

function owner(extra: Parameters<typeof signedInRoutes>[0] = {}) {
  return mockApi(signedInRoutes({ 'GET /api/auth/session': () => ok(sessionView({ scopes: OWNER_SCOPES })), ...extra }));
}

describe('the settings overview', () => {
  it('shows four groups in order, each a list of links that keep their test ids', async () => {
    owner();
    renderApp('/settings');
    const groups = ['Unternehmen', 'Bank und Belege', 'Daten', 'Mein Konto'];
    for (const name of groups) expect(await screen.findByRole('heading', { name, level: 2 })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(groups);
    for (const name of groups) expect(within(screen.getByRole('region', { name })).getAllByRole('link').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('region')).toHaveLength(4);
    for (const id of ['company-link', 'layouts-link', 'categories-link', 'vehicles-link', 'members-link', 'bank-accounts-link', 'bank-fetch-link', 'extraction-link', 'mail-link', 'import-link', 'opening-balances-link', 'handover-link', 'backup-link', 'access-log-link', 'account-link', 'appearance-link', 'security-link', 'sessions-link']) {
      expect(screen.getByTestId(id).tagName).toBe('A');
    }
    expect(screen.getByTestId('account-link')).toHaveTextContent('Maria Muster');
  });

  it('shows only what the scopes allow, and drops a group with nothing in it', async () => {
    mockApi(signedInRoutes({ 'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read'] })) }));
    renderApp('/settings');
    await screen.findByTestId('company-link');
    expect(screen.getByTestId('categories-link')).toBeInTheDocument();
    for (const id of ['members-link', 'mail-link', 'bank-accounts-link', 'bank-fetch-link', 'extraction-link', 'import-link', 'handover-link', 'access-log-link', 'opening-balances-link']) {
      expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    }
    // Without any bank scope the group "Bank und Belege" has no row and is not drawn.
    expect(screen.queryByRole('heading', { name: 'Bank und Belege' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Mein Konto' })).toBeInTheDocument();
  });

  it('the set-up list has a row with a button only while it is dismissed', async () => {
    const api = owner({ 'POST /api/commands/setup.get': () => ok({ listDismissed: true }), 'POST /api/commands/setup.set_list_dismissed': () => ok({}) });
    const user = userEvent.setup();
    renderApp('/settings');
    const row = await screen.findByTestId('setup-list-row');
    expect(within(row).queryByRole('link')).not.toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Einrichtungsliste wieder anzeigen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/setup.set_list_dismissed')).toHaveLength(1));
  });

  it('search narrows the rows by title, description and keywords, announces the count and clears with Escape', async () => {
    owner();
    const user = userEvent.setup();
    renderApp('/settings');
    const field = await screen.findByRole('searchbox', { name: 'Einstellungen durchsuchen' });
    await user.type(field, 'passwort');
    expect(screen.getByTestId('security-link')).toBeInTheDocument();
    expect(screen.queryByTestId('company-link')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Unternehmen' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Eine Einstellung gefunden.');
    await user.clear(field);
    await user.type(field, 'EROFFNUNG');
    expect(screen.getByTestId('opening-balances-link')).toBeInTheDocument();
    await user.clear(field);
    await user.type(field, 'qqqq');
    expect(screen.getByText('Keine Einstellung gefunden für „qqqq“.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Keine Einstellung gefunden.');
    await user.keyboard('{Escape}');
    expect(field).toHaveValue('');
    expect(screen.getByTestId('company-link')).toBeInTheDocument();
  });

  it('every row has a German and an English text of at most 60 characters', () => {
    for (const locale of ['de-AT', 'en'] as const) {
      const { t } = createTranslator(locale);
      for (const row of SETTINGS_ROWS) {
        expect(t(row.description).length, `${locale} ${row.id}`).toBeLessThanOrEqual(60);
      }
    }
  });

  it('shownGroups finds by any word of the keywords in both languages', () => {
    const { t } = createTranslator('en');
    const names = (query: string) => shownGroups({ scopes: OWNER_SCOPES, setupDismissed: false, query, text: t }).flatMap((entry) => entry.rows.map((row) => row.id));
    expect(names('dark')).toEqual(['appearance']);
    expect(names('sevdesk')).toEqual(['import']);
    expect(names('')).not.toContain('setup-list');
  });
});
