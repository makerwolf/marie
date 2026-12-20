import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '../../app/App';
import { mockApi, ok, signedInRoutes } from '../../test/mockApi';
import { renderIn } from '../../test/render';
import { AutoBookedNotice } from './AutoBookedNotice';

afterEach(() => vi.unstubAllGlobals());

const transaction = { id: 'tx-1', bankAccountId: 'ba-1', bookingDate: '2026-05-13', amount: -12_000, currency: 'EUR' };

describe('the notice of a payment that was on the account already (ADR-0020, when a document becomes available)', () => {
  it.each([
    ['receipt', 'hat den Beleg der Kontobewegung vom'],
    ['invoice', 'hat die Rechnung der Kontobewegung vom'],
  ] as const)('names the %s, the date of the movement and the way back, with a link to the transaction', async (kind, words) => {
    mockApi(signedInRoutes({ 'POST /api/commands/bank_transaction.get': () => ok({ transaction }) }));
    const client = createAppQueryClient();
    client.setQueryData(['auto-booked', kind, 'd-1'], { booked: [{ transactionId: 'tx-1', entryId: 'e-1' }], refused: 0 });
    renderIn(<AutoBookedNotice kind={kind} id="d-1" />, { client, router: true });
    const notice = await screen.findByTestId('auto-booked-notice');
    await vi.waitFor(() => expect(notice).toHaveTextContent('13.05.2026'));
    expect(notice).toHaveTextContent('Die Zahlung war schon auf dem Konto: MARIE');
    expect(notice).toHaveTextContent(words);
    expect(notice).toHaveTextContent('zugeordnet und gebucht.');
    expect(notice).toHaveTextContent('stornieren');
    expect(screen.getByTestId('auto-booked-link').getAttribute('href')).toContain('tx=tx-1');
  });

  it('says that a clear match was refused, and shows nothing without an answer', async () => {
    mockApi(signedInRoutes({}));
    const client = createAppQueryClient();
    client.setQueryData(['auto-booked', 'receipt', 'd-2'], { booked: [], refused: 1 });
    renderIn(
      <>
        <AutoBookedNotice kind="receipt" id="d-2" />
        <AutoBookedNotice kind="receipt" id="d-3" />
      </>,
      { client, router: true },
    );
    expect(await screen.findByTestId('auto-refused-notice')).toHaveTextContent('nicht gebucht');
    expect(screen.queryByTestId('auto-booked-notice')).not.toBeInTheDocument();
  });
});
