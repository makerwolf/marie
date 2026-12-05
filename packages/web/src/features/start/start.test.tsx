import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '../../app/App';
import { sessionQuery } from '../../api/hooks';
import { SETUP_DISMISSED, fail, mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderApp, renderIn } from '../../test/render';
import { OrganizationStartPage } from './OrganizationStart';
import { startLaterIsSet, startLaterSet } from './startLater';

afterEach(() => vi.unstubAllGlobals());

const standard = {
  key: 'AT:standard', chargesVat: true, mayDeductInputVat: true, forcedProfitVatTreatment: null,
  defaults: { vatBasis: 'cash', vatFilingFrequency: 'monthly', profitMethod: 'cash_basis', profitVatTreatment: 'net' },
};
const small = {
  key: 'AT:small_business', chargesVat: false, mayDeductInputVat: false, forcedProfitVatTreatment: 'gross',
  defaults: { vatBasis: 'cash', vatFilingFrequency: 'none', profitMethod: 'cash_basis', profitVatTreatment: 'gross' },
};
const OPTIONS = { country: 'AT', knowledgeFrom: '2026-01-01', knowledgeUntil: '2027-12-31', schemes: [standard, small] };

function render(onDone = () => undefined, onSevdesk = () => undefined, onLater = () => undefined) {
  const client = createAppQueryClient();
  client.setQueryData(sessionQuery.queryKey, sessionView());
  return renderIn(<OrganizationStartPage onDone={onDone} onSevdesk={onSevdesk} onLater={onLater} />, { client });
}

const ORIGIN = { 'POST /api/commands/setup.set_origin': () => ok({ origin: 'new', listDismissed: false }) };

async function chooseNew(): Promise<void> {
  await userEvent.click(await screen.findByRole('button', { name: 'Neu beginnen' }));
}

describe('the first question', () => {
  it('asks where the data comes from, with a quiet third way', async () => {
    mockApi({});
    render();
    expect(await screen.findByRole('heading', { level: 1, name: 'Woher kommen Ihre Daten?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Von sevdesk umziehen' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Neu beginnen' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Später entscheiden' })).toBeInTheDocument();
  });

  it('"move from sevdesk" stores the answer and leaves for the import, without asking for a date', async () => {
    const onSevdesk = vi.fn();
    const api = mockApi({ 'POST /api/commands/setup.set_origin': () => ok({ origin: 'sevdesk', listDismissed: false }) });
    render(() => undefined, onSevdesk);
    await userEvent.click(await screen.findByRole('button', { name: 'Von sevdesk umziehen' }));
    await waitFor(() => expect(onSevdesk).toHaveBeenCalled());
    expect(api.callsTo('POST /api/commands/setup.set_origin')[0]?.body).toEqual({ origin: 'sevdesk' });
    expect(screen.queryByLabelText('Gilt ab')).not.toBeInTheDocument();
  });

  it('"start new" stores the answer and shows the form, with a way back to the question', async () => {
    const api = mockApi({ ...ORIGIN, 'POST /api/commands/tax_profile.options': () => ok(OPTIONS) });
    render();
    await chooseNew();
    expect(await screen.findByLabelText('Gilt ab')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/setup.set_origin')[0]?.body).toEqual({ origin: 'new' });
    await userEvent.click(screen.getByRole('button', { name: 'Zurück zur Frage' }));
    expect(await screen.findByRole('button', { name: 'Von sevdesk umziehen' })).toBeInTheDocument();
  });

  it('"decide later" stores nothing on the server, only a flag of the browser session', async () => {
    window.sessionStorage.clear();
    const onLater = vi.fn();
    const api = mockApi({});
    render(() => undefined, () => undefined, onLater);
    await userEvent.click(await screen.findByRole('button', { name: 'Später entscheiden' }));
    expect(onLater).toHaveBeenCalled();
    expect(api.calls).toHaveLength(0);
    expect(startLaterIsSet('org-1')).toBe(true);
    window.sessionStorage.clear();
  });
});

describe('the first organization settings', () => {
  it('offers the schemes of the country module, the default start and the defaults it will use', async () => {
    mockApi({ ...ORIGIN, 'POST /api/commands/tax_profile.options': () => ok(OPTIONS) });
    render();
    await chooseNew();
    expect(await screen.findByRole('radio', { name: /Regelbesteuerung/u })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Kleinunternehmer/u })).not.toBeChecked();
    expect(screen.getByLabelText('Gilt ab')).toHaveValue('01.01.2026');
    expect(screen.getByText('Muster Beratung')).toBeInTheDocument();
    const defaults = screen.getByRole('region', { name: 'Voreinstellungen' });
    expect(within(defaults).getByText('Einnahmen-Ausgaben-Rechnung')).toBeInTheDocument();
    expect(within(defaults).getByText('Monatlich')).toBeInTheDocument();
  });

  it('shows the consequences of the other scheme when it is chosen', async () => {
    mockApi({ ...ORIGIN, 'POST /api/commands/tax_profile.options': () => ok(OPTIONS) });
    const user = userEvent.setup();
    render();
    await chooseNew();
    await user.click(await screen.findByRole('radio', { name: /Kleinunternehmer/u }));
    const defaults = screen.getByRole('region', { name: 'Voreinstellungen' });
    expect(within(defaults).getByText('Keine Voranmeldung')).toBeInTheDocument();
    expect(within(defaults).getByText(/Brutto.*durch die Regelung vorgegeben/u)).toBeInTheDocument();
  });

  it('installs the chart, then sets the profile with the server’s defaults and the chosen date', async () => {
    const onDone = vi.fn();
    const api = mockApi({
      ...ORIGIN,
      'POST /api/commands/tax_profile.options': () => ok(OPTIONS),
      'POST /api/commands/chart.install_country_template': () => ok({ created: 40, existing: 0 }),
      'POST /api/commands/tax_profile.set': () => ok({ id: 'p' }),
    });
    const user = userEvent.setup();
    render(onDone);
    await chooseNew();
    await user.click(await screen.findByRole('radio', { name: /Kleinunternehmer/u }));
    const date = screen.getByLabelText('Gilt ab');
    await user.clear(date);
    await user.type(date, '2026-03-01');
    await user.click(screen.getByRole('button', { name: 'Einrichtung abschließen' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(api.callsTo('POST /api/commands/chart.install_country_template')[0]?.body).toEqual({ vatScheme: 'AT:small_business', on: '2026-03-01', locale: 'de-AT' });
    expect(api.callsTo('POST /api/commands/tax_profile.set')[0]?.body).toEqual({ validFrom: '2026-03-01', vatScheme: 'AT:small_business', ...small.defaults });
    // In this order: the chart can be repeated, the profile cannot be taken back.
    const order = api.calls.map((call) => call.path);
    expect(order.indexOf('/api/commands/chart.install_country_template')).toBeLessThan(order.indexOf('/api/commands/tax_profile.set'));
  });

  it('a date outside what the module knows is refused before anything is sent', async () => {
    const api = mockApi({ ...ORIGIN, 'POST /api/commands/tax_profile.options': () => ok(OPTIONS) });
    const user = userEvent.setup();
    render();
    await chooseNew();
    const date = await screen.findByLabelText('Gilt ab');
    await user.clear(date);
    await user.type(date, '2025-06-01');
    await user.click(screen.getByRole('button', { name: 'Einrichtung abschließen' }));
    expect(await screen.findByText(/MARIE kennt die Regeln nur von 01\.01\.2026 bis 31\.12\.2027/u)).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/chart.install_country_template')).toHaveLength(0);
  });

  it('a refused profile is shown in words and the step can be repeated', async () => {
    mockApi({
      ...ORIGIN,
      'POST /api/commands/tax_profile.options': () => ok(OPTIONS),
      'POST /api/commands/chart.install_country_template': () => ok({ created: 0, existing: 40 }),
      'POST /api/commands/tax_profile.set': () => fail(422, 'domain_error', 'A period starting 2026-01-01 exists.', { code: 'tax_profile_overlap' }),
    });
    const user = userEvent.setup();
    render();
    await chooseNew();
    await user.click(await screen.findByRole('button', { name: 'Einrichtung abschließen' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Periode');
    expect(screen.getByRole('button', { name: 'Einrichtung abschließen' })).toBeEnabled();
  });
});

describe('the guard of the shell and the notice', () => {
  const NO_PROFILE = (origin: 'sevdesk' | 'new' | null, extra: Record<string, () => ReturnType<typeof ok>> = {}) =>
    signedInRoutes({
      'POST /api/commands/tax_profile.list': () => ok({ periods: [] }),
      'POST /api/commands/setup.get': () => ok({ ...SETUP_DISMISSED, origin, taxProfile: false, listDismissed: false }),
      'POST /api/commands/overview.get': () => fail(500, 'internal', 'not needed here'),
      ...extra,
    });

  afterEach(() => window.sessionStorage.clear());

  it('sends a person who may write, without a tax profile and without an answer, to the first question', async () => {
    mockApi(NO_PROFILE(null));
    const { history } = renderApp('/');
    expect(await screen.findByRole('heading', { level: 1, name: 'Woher kommen Ihre Daten?' })).toBeInTheDocument();
    expect(history.location.pathname).toBe('/start');
  });

  it('lets a person who chose the move work on, with a notice on the page that leads to the import', async () => {
    mockApi(NO_PROFILE('sevdesk'));
    const { history } = renderApp('/journal');
    const notice = await screen.findByText('Die Einrichtung ist nicht abgeschlossen');
    expect(history.location.pathname).toBe('/journal');
    expect(await within(notice.closest('[role="note"]') as HTMLElement).findByRole('link', { name: 'Steuerprofil im Import festlegen' })).toHaveAttribute('href', '/settings/import?step=start');
  });

  it('lets a person who decided later work on in this session, with a notice that leads to the question', async () => {
    startLaterSet('org-1');
    mockApi(NO_PROFILE(null));
    const { history } = renderApp('/journal');
    const notice = await screen.findByText('Die Einrichtung ist nicht abgeschlossen');
    expect(history.location.pathname).toBe('/journal');
    expect(await within(notice.closest('[role="note"]') as HTMLElement).findByRole('link', { name: 'Einrichtung fortsetzen' })).toHaveAttribute('href', '/start');
  });

  it('does not send a person who may not write; the notice is still there', async () => {
    mockApi({ ...NO_PROFILE('new'), 'GET /api/auth/session': () => ok(sessionView({ role: 'accountant_readonly' })) });
    const { history } = renderApp('/journal');
    expect(await screen.findByText('Die Einrichtung ist nicht abgeschlossen')).toBeInTheDocument();
    expect(history.location.pathname).toBe('/journal');
  });

  it('shows no notice once a tax profile exists, and /start leads to the overview then', async () => {
    mockApi(signedInRoutes({ 'POST /api/commands/overview.get': () => fail(500, 'internal', 'not needed here') }));
    const { history } = renderApp('/start');
    await waitFor(() => expect(history.location.pathname).toBe('/'));
    expect(screen.queryByText('Die Einrichtung ist nicht abgeschlossen')).not.toBeInTheDocument();
  });

  it('keeps /start reachable while no tax profile exists, even after the answer', async () => {
    mockApi(NO_PROFILE('sevdesk'));
    const { history } = renderApp('/start');
    expect(await screen.findByRole('button', { name: 'Neu beginnen' })).toBeInTheDocument();
    expect(history.location.pathname).toBe('/start');
  });
});
