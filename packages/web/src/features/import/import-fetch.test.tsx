import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok } from '../../test/mockApi';
import { renderIn } from '../../test/render';
import { FetchExport, tokenMayTravel } from './FetchExport';

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

// An invented string; it must not occur anywhere but in the request body of the one command that carries it.
const TOKEN = 'invented-token-0123456789abcdef';

const IDLE = { state: 'idle', startedAt: null, finishedAt: null, progress: null, failureCode: null, exportName: null };
const RUNNING = (progress: Record<string, unknown> = { resource: 'vouchers', resourcesDone: 3, resourcesTotal: 22, filesDone: 0, filesTotal: null }) => ({
  ...IDLE,
  state: 'running',
  startedAt: '2026-12-01T08:00:00.000Z',
  progress,
});

const STATUS = 'POST /api/commands/import_draft.fetch_status';
const START = 'POST /api/commands/import_draft.fetch_export';
const CANCEL = 'POST /api/commands/import_draft.cancel_fetch';

const SECURE = { protocol: 'https:', hostname: 'marie.example.test' };

function field(): HTMLInputElement {
  return screen.getByLabelText('Token des alten Systems') as HTMLInputElement;
}

/** Everything a test can reach that could hold the token: the query cache, the mutation cache, both storages. */
function leaks(client: ReturnType<typeof renderIn>['client']): string[] {
  const found: string[] = [];
  for (const query of client.getQueryCache().getAll()) if (JSON.stringify([query.queryKey, query.state.data]).includes(TOKEN)) found.push(`query ${JSON.stringify(query.queryKey)}`);
  for (const mutation of client.getMutationCache().getAll()) if (JSON.stringify([mutation.options.mutationKey ?? null, mutation.state.variables ?? null]).includes(TOKEN)) found.push('mutation');
  for (const storage of [window.localStorage, window.sessionStorage]) for (let index = 0; index < storage.length; index += 1) if (`${storage.key(index)}${storage.getItem(storage.key(index) ?? '')}`.includes(TOKEN)) found.push('storage');
  return found;
}

describe('import: fetching the export with a token', () => {
  it('has a password field without autocomplete or spellcheck, and sends the token in the body only', async () => {
    const api = mockApi({ [STATUS]: () => ok(IDLE), [START]: () => ok({ started: true }) });
    const user = userEvent.setup();
    const view = renderIn(<FetchExport canWrite where={SECURE} />);
    await screen.findByRole('button', { name: 'Abruf starten' });
    expect(field()).toHaveAttribute('type', 'password');
    expect(field()).toHaveAttribute('autocomplete', 'off');
    expect(field()).toHaveAttribute('spellcheck', 'false');
    expect(screen.getByRole('button', { name: 'Abruf starten' })).toBeDisabled();

    await user.type(field(), TOKEN);
    await user.click(screen.getByRole('button', { name: 'Abruf starten' }));
    await waitFor(() => expect(api.callsTo(START)).toHaveLength(1));
    expect(api.callsTo(START)[0]?.body).toEqual({ token: TOKEN });
    expect(field().value).toBe('');
    // nowhere else: not in a URL, not in a query key, not in the caches, not in a storage
    expect(api.calls.filter((call) => call.path.includes(TOKEN) || call.query.toString().includes(TOKEN))).toHaveLength(0);
    expect(api.calls.filter((call) => call !== api.callsTo(START)[0] && JSON.stringify(call.body ?? null).includes(TOKEN))).toHaveLength(0);
    await waitFor(() => expect(view.client.isMutating()).toBe(0));
    expect(leaks(view.client)).toEqual([]);
    expect(document.body.innerHTML).not.toContain(TOKEN);
  });

  it('empties the field also when the server refuses, and says why in words', async () => {
    const api = mockApi({ [STATUS]: () => ok(IDLE), [START]: () => fail(409, 'domain_error', 'busy', { code: 'import_fetch_busy' }) });
    const user = userEvent.setup();
    const view = renderIn(<FetchExport canWrite where={SECURE} />);
    await user.type(await screen.findByLabelText('Token des alten Systems'), TOKEN);
    await user.click(screen.getByRole('button', { name: 'Abruf starten' }));
    expect(await screen.findByText('Ein Abruf oder ein Import läuft bereits. Warten Sie, bis er fertig ist.')).toBeInTheDocument();
    expect(field().value).toBe('');
    expect(api.callsTo(START)).toHaveLength(1);
    expect(leaks(view.client)).toEqual([]);
    expect(document.body.innerHTML).not.toContain(TOKEN);
  });

  it('says what the other refusals mean', async () => {
    mockApi({ [STATUS]: () => ok(IDLE), [START]: () => fail(409, 'domain_error', 'x', { code: 'import_fetch_disk' }) });
    const user = userEvent.setup();
    renderIn(<FetchExport canWrite where={SECURE} />);
    await user.type(await screen.findByLabelText('Token des alten Systems'), TOKEN);
    await user.click(screen.getByRole('button', { name: 'Abruf starten' }));
    expect(await screen.findByText('Der Export lässt sich nicht in den Importordner des Servers schreiben.')).toBeInTheDocument();
  });

  it('shows the progress with readable names and cancels', async () => {
    let state: unknown = RUNNING();
    const api = mockApi({
      [STATUS]: () => ok(state),
      [CANCEL]: () => {
        state = { ...IDLE, state: 'cancelled', startedAt: '2026-12-01T08:00:00.000Z', finishedAt: '2026-12-01T08:05:00.000Z' };
        return ok({ cancelling: true });
      },
    });
    const user = userEvent.setup();
    renderIn(<FetchExport canWrite where={SECURE} />);
    const progress = await screen.findByTestId('import-fetch-progress');
    expect(progress).toHaveTextContent('Belege');
    expect(progress).toHaveTextContent('3 von 22');
    expect(progress).toHaveTextContent('0 (Gesamtzahl noch nicht bekannt)');
    // while it runs there is no second start
    expect(field()).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Abruf abbrechen' }));
    await waitFor(() => expect(api.callsTo(CANCEL)).toHaveLength(1));
    expect(await screen.findByText(/Der Abruf wurde abgebrochen/u)).toBeInTheDocument();
    expect(screen.queryByTestId('import-fetch-progress')).not.toBeInTheDocument();
  });

  it('asks again while it runs and ends as finished', async () => {
    let state: unknown = RUNNING({ resource: 'files', resourcesDone: 20, resourcesTotal: 22, filesDone: 5, filesTotal: 40 });
    mockApi({ [STATUS]: () => ok(state) });
    renderIn(<FetchExport canWrite where={SECURE} />);
    expect(await screen.findByTestId('import-fetch-progress')).toHaveTextContent('5 von 40');
    state = { ...IDLE, state: 'finished', startedAt: '2026-12-01T08:00:00.000Z', finishedAt: '2026-12-01T09:00:00.000Z', exportName: 'sevdesk-2026-12-01-0800' };
    expect(await screen.findByTestId('import-fetch-finished', undefined, { timeout: 6000 })).toHaveTextContent('sevdesk-2026-12-01-0800');
  }, 10_000);

  it('ends as failed with the sentence for the code', async () => {
    mockApi({ [STATUS]: () => ok({ ...IDLE, state: 'failed', failureCode: 'import_fetch_unauthorized' }) });
    renderIn(<FetchExport canWrite where={SECURE} />);
    expect(await screen.findByTestId('import-fetch-failed')).toHaveTextContent('Das alte System hat den Token nicht angenommen.');
  });

  it('is read-only without the right to change the import: an explanation, no field', async () => {
    mockApi({ [STATUS]: () => ok(IDLE) });
    renderIn(<FetchExport canWrite={false} where={SECURE} />);
    expect(await screen.findByText(/Für den Abruf brauchen Sie das Recht, den Import zu ändern/u)).toBeInTheDocument();
    expect(screen.queryByLabelText('Token des alten Systems')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Abruf starten' })).not.toBeInTheDocument();
  });

  it('warns on a page that is not HTTPS (and not local) and keeps the start disabled', async () => {
    const api = mockApi({ [STATUS]: () => ok(IDLE) });
    renderIn(<FetchExport canWrite where={{ protocol: 'http:', hostname: 'marie.example.test' }} />);
    expect(await screen.findByTestId('import-fetch-insecure')).toHaveTextContent('nicht über HTTPS');
    expect(field()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Abruf starten' })).toBeDisabled();
    expect(api.callsTo(START)).toHaveLength(0);
  });

  it('knows which addresses may carry a token', () => {
    expect(tokenMayTravel({ protocol: 'https:', hostname: 'marie.example.test' })).toBe(true);
    for (const hostname of ['localhost', '127.0.0.1', '[::1]']) expect(tokenMayTravel({ protocol: 'http:', hostname })).toBe(true);
    expect(tokenMayTravel({ protocol: 'http:', hostname: '192.168.1.5' })).toBe(false);
    expect(tokenMayTravel({ protocol: 'http:', hostname: 'localhost.example.test' })).toBe(false);
  });

  it('speaks English as well', async () => {
    mockApi({ [STATUS]: () => ok(IDLE) });
    renderIn(<FetchExport canWrite where={SECURE} />, { locale: 'en' });
    expect(await screen.findByLabelText('Token of the old system')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Fetch the export from the old system' })).toBeInTheDocument();
  });
});
