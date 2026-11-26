import { useQueryClient } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sessionQuery } from '../../api/hooks';
import { fail, mockApi, ok, sessionView } from '../../test/mockApi';
import { renderIn } from '../../test/render';
import { OrganizationStartPage } from './OrganizationStart';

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

function Seeded({ onDone }: { onDone: () => void }) {
  const client = useQueryClient();
  useEffect(() => {
    client.setQueryData(sessionQuery.queryKey, sessionView());
  }, [client]);
  return <OrganizationStartPage onDone={onDone} />;
}

function render(onDone = () => undefined) {
  const view = renderIn(<Seeded onDone={onDone} />);
  view.client.setQueryData(sessionQuery.queryKey, sessionView());
  return view;
}

describe('the first organization settings', () => {
  it('offers the schemes of the country module, the default start and the defaults it will use', async () => {
    mockApi({ 'POST /api/commands/tax_profile.options': () => ok(OPTIONS) });
    render();
    expect(await screen.findByRole('radio', { name: /Regelbesteuerung/u })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Kleinunternehmer/u })).not.toBeChecked();
    expect(screen.getByLabelText('Gilt ab')).toHaveValue('01.01.2026');
    expect(screen.getByText('Muster Beratung')).toBeInTheDocument();
    const defaults = screen.getByRole('region', { name: 'Voreinstellungen' });
    expect(within(defaults).getByText('Einnahmen-Ausgaben-Rechnung')).toBeInTheDocument();
    expect(within(defaults).getByText('Monatlich')).toBeInTheDocument();
  });

  it('shows the consequences of the other scheme when it is chosen', async () => {
    mockApi({ 'POST /api/commands/tax_profile.options': () => ok(OPTIONS) });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole('radio', { name: /Kleinunternehmer/u }));
    const defaults = screen.getByRole('region', { name: 'Voreinstellungen' });
    expect(within(defaults).getByText('Keine Voranmeldung')).toBeInTheDocument();
    expect(within(defaults).getByText(/Brutto.*durch die Regelung vorgegeben/u)).toBeInTheDocument();
  });

  it('installs the chart, then sets the profile with the server’s defaults and the chosen date', async () => {
    const onDone = vi.fn();
    const api = mockApi({
      'POST /api/commands/tax_profile.options': () => ok(OPTIONS),
      'POST /api/commands/chart.install_country_template': () => ok({ created: 40, existing: 0 }),
      'POST /api/commands/tax_profile.set': () => ok({ id: 'p' }),
    });
    const user = userEvent.setup();
    render(onDone);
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
    const api = mockApi({ 'POST /api/commands/tax_profile.options': () => ok(OPTIONS) });
    const user = userEvent.setup();
    render();
    const date = await screen.findByLabelText('Gilt ab');
    await user.clear(date);
    await user.type(date, '2025-06-01');
    await user.click(screen.getByRole('button', { name: 'Einrichtung abschließen' }));
    expect(await screen.findByText(/MARIE kennt die Regeln nur von 01\.01\.2026 bis 31\.12\.2027/u)).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/chart.install_country_template')).toHaveLength(0);
  });

  it('a refused profile is shown in words and the step can be repeated', async () => {
    mockApi({
      'POST /api/commands/tax_profile.options': () => ok(OPTIONS),
      'POST /api/commands/chart.install_country_template': () => ok({ created: 0, existing: 40 }),
      'POST /api/commands/tax_profile.set': () => fail(422, 'domain_error', 'A period starting 2026-01-01 exists.', { code: 'tax_profile_overlap' }),
    });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole('button', { name: 'Einrichtung abschließen' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Periode');
    expect(screen.getByRole('button', { name: 'Einrichtung abschließen' })).toBeEnabled();
  });
});
