import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const PROFILE = (logoFileId: string | null) => ({
  id: 'p-1', validFrom: '2026-11-01T00:00:00.000Z', createdBy: { type: 'user', id: 'u-1' },
  legalName: 'Muster e.U.', addressLine1: 'Gasse 1', addressLine2: null, postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: null, taxNumber: null, email: null, phone: null, web: null,
  bankAccountHolder: null, iban: null, bic: null, companyRegisterNumber: null, invoiceFooterText: null, defaultPaymentDays: null, defaultIncomeAccountId: null, logoFileId,
});

function routes(state: { logo: string | null }, overrides: Record<string, Handler> = {}) {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView()),
    'POST /api/commands/organization_profile.get': () => ok({ current: PROFILE(state.logo), history: [], missing: [] }),
    'POST /api/commands/number_sequence.list': () => ok({ sequences: [], defaults: {} }),
    'POST /api/commands/invoice_policy.get': () => ok({ policy: 'strict', history: [] }),
    ...overrides,
  });
}

describe('the logo on the company page', () => {
  it('shows the logo that is set, uploads a new one as a new profile version, and removes it', async () => {
    const state: { logo: string | null } = { logo: null };
    const user = userEvent.setup();
    const api = mockApi(
      routes(state, {
        'POST /api/files/logo': () => ok({ fileId: 'f-1' }),
        'POST /api/commands/organization_profile.set': (call) => {
          state.logo = call.body.logoFileId;
          return ok({ profile: PROFILE(state.logo), hints: [] });
        },
      }),
    );
    renderApp('/settings/company');
    const section = (await screen.findByRole('heading', { level: 2, name: 'Logo' })).closest('section') as HTMLElement;
    expect(await within(section).findByTestId('company-logo-none')).toBeInTheDocument();
    expect(within(section).getByText(/höchstens 1 MB/u)).toBeInTheDocument();

    await user.upload(within(section).getByLabelText('Logo hochladen'), new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', { type: 'image/png' }));
    const image = await within(section).findByTestId('company-logo');
    expect(image).toHaveAttribute('src', '/api/organization/logo/f-1');
    const set = api.callsTo('POST /api/commands/organization_profile.set');
    expect(set).toHaveLength(1);
    expect(set[0]?.body).toMatchObject({ legalName: 'Muster e.U.', logoFileId: 'f-1' });
    expect(set[0]?.body).not.toHaveProperty('id');
    expect(api.callsTo('POST /api/files/logo')[0]?.headers.get('X-Marie-Request')).toBe('1');

    await user.click(within(section).getByRole('button', { name: 'Logo entfernen' }));
    await waitFor(() => expect(within(section).getByTestId('company-logo-none')).toBeInTheDocument());
    expect(api.callsTo('POST /api/commands/organization_profile.set')[1]?.body.logoFileId).toBeNull();
  });

  it('shows what the server says when the file is refused, and keeps the logo that was set', async () => {
    const user = userEvent.setup({ applyAccept: false });
    mockApi(routes({ logo: 'f-0' }, { 'POST /api/files/logo': () => fail(422, 'domain_error', 'A logo must be a PNG or JPEG image.', { code: 'unsupported_file_type' }) }));
    renderApp('/settings/company');
    const section = (await screen.findByRole('heading', { level: 2, name: 'Logo' })).closest('section') as HTMLElement;
    expect(await within(section).findByTestId('company-logo')).toHaveAttribute('src', '/api/organization/logo/f-0');
    await user.upload(within(section).getByLabelText('Logo hochladen'), new File([new Uint8Array([1, 2, 3])], 'logo.gif', { type: 'image/gif' }));
    expect(await within(section).findByText('Diesen Dateityp nimmt MARIE nicht an.')).toBeInTheDocument();
    expect(within(section).getByTestId('company-logo')).toBeInTheDocument();
  });
});
