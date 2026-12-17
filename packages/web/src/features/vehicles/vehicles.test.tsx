import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const VEHICLE = { id: '0198f0a0-0000-7000-8000-000000000001', name: 'Kombi', kind: 'passenger_car', acquisitionCostGross: null, costBand: null, from: '2024-03-01', until: null, createdAt: '2026-12-07T08:00:00.000Z' };

function routes(overrides: Record<string, Handler> = {}, scopes = ['ledger:read', 'ledger:write', 'import:read', 'import:write']) {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes })),
    ...overrides,
  });
}

describe('settings: vehicles', () => {
  it('is linked from the settings and says in one sentence what the kind decides', async () => {
    mockApi(routes({ 'POST /api/commands/vehicle.list': () => ok({ vehicles: [] }) }));
    const user = userEvent.setup();
    renderApp('/settings');
    await user.click(await screen.findByTestId('vehicles-link'));
    expect(await screen.findByText(/entscheidet, ob die Vorsteuer aus seinen Kosten abgezogen werden darf/u)).toBeInTheDocument();
    expect(await screen.findByText('Noch kein Fahrzeug.')).toBeInTheDocument();
  });

  it('lists the vehicles, adds one, changes one and deletes one after asking', async () => {
    let list = [VEHICLE];
    const sent: Record<string, unknown>[] = [];
    mockApi(
      routes({
        'POST /api/commands/vehicle.list': () => ok({ vehicles: list }),
        'POST /api/commands/vehicle.create': (call) => {
          sent.push({ command: 'create', ...call.body });
          const created = { ...VEHICLE, id: '0198f0a0-0000-7000-8000-000000000002', ...call.body };
          list = [...list, created];
          return ok({ vehicle: created });
        },
        'POST /api/commands/vehicle.update': (call) => {
          sent.push({ command: 'update', ...call.body });
          list = list.map((vehicle) => (vehicle.id === call.body.id ? { ...vehicle, ...call.body } : vehicle));
          return ok({ vehicle: list[0] });
        },
        'POST /api/commands/vehicle.delete': (call) => {
          sent.push({ command: 'delete', ...call.body });
          list = list.filter((vehicle) => vehicle.id !== call.body.id);
          return ok({ deleted: true });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/vehicles');
    const rows = await screen.findAllByTestId('vehicle-row');
    expect(rows).toHaveLength(1);
    expect(within(rows[0] as HTMLElement).getByText('Kombi')).toBeInTheDocument();

    await user.click(screen.getByTestId('vehicle-new'));
    const form = screen.getByTestId('vehicle-form');
    await user.type(within(form).getByLabelText(/Bezeichnung/u), 'Transporter');
    await user.selectOptions(within(form).getByLabelText('Art'), 'light_truck');
    await user.type(within(form).getByLabelText(/Genutzt ab/u), '1.5.2026');
    await user.click(within(form).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(sent).toContainEqual({ command: 'create', name: 'Transporter', kind: 'light_truck', acquisitionCostGross: null, from: '2026-05-01', until: null }));
    await waitFor(() => expect(screen.getAllByTestId('vehicle-row')).toHaveLength(2));

    await user.click(screen.getByRole('button', { name: 'Fahrzeug „Kombi“ ändern' }));
    const editForm = screen.getByTestId('vehicle-form');
    await user.type(within(editForm).getByLabelText(/Genutzt bis/u), '31.12.2025');
    await user.click(within(editForm).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(sent).toContainEqual({ command: 'update', id: VEHICLE.id, name: 'Kombi', kind: 'passenger_car', acquisitionCostGross: null, from: '2024-03-01', until: '2025-12-31' }));

    await user.click(screen.getByRole('button', { name: 'Fahrzeug „Kombi“ löschen' }));
    expect(sent.some((entry) => entry['command'] === 'delete')).toBe(false);
    await user.click(screen.getByTestId('vehicle-delete-yes'));
    await waitFor(() => expect(sent).toContainEqual({ command: 'delete', id: VEHICLE.id }));
    await waitFor(() => expect(screen.getAllByTestId('vehicle-row')).toHaveLength(1));
  });

  it('asks the acquisition cost of a zero-emission vehicle only, sends it in cents and shows the sentence of its band', async () => {
    let list: unknown[] = [{ ...VEHICLE, kind: 'zero_emission', name: 'Tesla', acquisitionCostGross: 4_500_000, costBand: 'self_supply' }];
    const sent: Record<string, unknown>[] = [];
    mockApi(
      routes({
        'POST /api/commands/vehicle.list': () => ok({ vehicles: list }),
        'POST /api/commands/vehicle.create': (call) => {
          sent.push(call.body);
          const created = { ...VEHICLE, id: '0198f0a0-0000-7000-8000-000000000003', ...call.body, costBand: 'full' };
          list = [...list, created];
          return ok({ vehicle: created });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/vehicles');
    const row = (await screen.findAllByTestId('vehicle-row'))[0] as HTMLElement;
    expect(within(row).getByTestId('vehicle-cost-band')).toHaveTextContent(/Eigenverbrauchsbesteuerung.*MARIE bucht sie nicht/u);

    await user.click(screen.getByTestId('vehicle-new'));
    const form = screen.getByTestId('vehicle-form');
    expect(within(form).queryByLabelText(/Anschaffungskosten/u)).not.toBeInTheDocument();
    await user.type(within(form).getByLabelText(/Bezeichnung/u), 'Zoe');
    await user.selectOptions(within(form).getByLabelText('Art'), 'zero_emission');
    await user.type(within(form).getByLabelText(/Anschaffungskosten \(brutto\)/u), '39.900,00');
    await user.type(within(form).getByLabelText(/Genutzt ab/u), '1.5.2026');
    await user.click(within(form).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(sent).toContainEqual({ name: 'Zoe', kind: 'zero_emission', acquisitionCostGross: 3_990_000, from: '2026-05-01', until: null }));
  });

  it('shows no buttons to change without the right to write', async () => {
    mockApi(routes({ 'POST /api/commands/vehicle.list': () => ok({ vehicles: [VEHICLE] }) }, ['ledger:read']));
    renderApp('/settings/vehicles');
    await screen.findAllByTestId('vehicle-row');
    expect(screen.queryByTestId('vehicle-new')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /ändern/u })).not.toBeInTheDocument();
  });
});
