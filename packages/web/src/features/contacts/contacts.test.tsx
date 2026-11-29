import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.localStorage.clear();
});

describe('the new contact form', () => {
  it('starts with business for the first contact and afterwards with what the person chose last', async () => {
    mockApi(signedInRoutes());
    const user = userEvent.setup();
    const first = renderApp('/contacts/new');
    expect(await screen.findByRole('radio', { name: 'Unternehmen' })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: 'Person' }));
    expect(screen.getByRole('radio', { name: 'Person' })).toBeChecked();
    first.unmount();

    renderApp('/contacts/new');
    expect(await screen.findByRole('radio', { name: 'Person' })).toBeChecked();
  });
});
