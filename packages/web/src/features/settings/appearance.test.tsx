import { BUILTIN_THEMES, BUILTIN_THEME_KEYS, contrastProblems, resolveTheme, type Palette, type ThemeFile } from '@marie/shared-ui/browser';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ThemeView } from '../../api/themes';
import { fail, mockApi, ok, signedInRoutes, type Call } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  for (const name of ['style', 'data-theme', 'data-theme-chosen']) document.documentElement.removeAttribute(name);
});

function viewOf(id: string, builtin: boolean, file: ThemeFile): ThemeView {
  const { name: _name, ...resolved } = resolveTheme(file);
  return { id, builtin, name: file.name, file, resolved, contrastProblems: contrastProblems(resolveTheme(file)), createdAt: builtin ? null : '2026-12-18T10:00:00.000Z' };
}
const BUILTINS = BUILTIN_THEME_KEYS.map((key) => viewOf(`builtin:${key}`, true, BUILTIN_THEMES[key]));
const OWN_ID = '11111111-1111-4111-8111-111111111111';
const OWN_FILE: ThemeFile = { format: 'marie-theme', version: 1, name: 'Mein Blau', light: { accent: '#1f4fa3' } };
const accent = (): string => document.documentElement.style.getPropertyValue('--accent');

function routes(state: { themes: ThemeView[]; choice: string | null }, extra: Record<string, any> = {}) {
  return signedInRoutes({
    'GET /api/me/themes': () => ok({ themes: state.themes, choice: state.choice }),
    'PUT /api/me/theme-choice': (call) => {
      state.choice = call.body.choice;
      return ok({ choice: state.choice });
    },
    ...extra,
  });
}

const uploadFile = (text: string, name = 'theme.json'): File => new File([text], name, { type: 'application/json' });

describe('Erscheinungsbild', () => {
  it('lists none, the built-in and the own themes; choosing applies at once and saves', async () => {
    const state = { themes: [...BUILTINS, viewOf(OWN_ID, false, OWN_FILE)], choice: null as string | null };
    const api = mockApi(routes(state));
    const user = userEvent.setup();
    renderApp('/settings/appearance');
    const select = await screen.findByLabelText('Farbschema');
    await waitFor(() => expect(select).toBeEnabled());
    const options = within(select).getAllByRole('option').map((option) => option.textContent);
    expect(options).toEqual([expect.stringContaining('Keine Wahl'), 'Standard', 'Hoher Kontrast', 'Wald', 'Graphit', 'Mein Blau']);
    expect(document.documentElement.hasAttribute('data-theme-chosen')).toBe(false);

    await user.selectOptions(select, 'Wald');
    expect(accent()).toBe(((BUILTINS[2] as ThemeView).resolved.light as Palette).accent);
    expect(document.documentElement.hasAttribute('data-theme-chosen')).toBe(true);
    await waitFor(() => expect(api.callsTo('PUT /api/me/theme-choice')[0]?.body).toEqual({ choice: 'builtin:forest' }));
    expect(api.callsTo('PUT /api/me/theme-choice')[0]?.headers.get('X-Marie-Request')).toBe('1');
    expect(JSON.parse(localStorage.getItem('marie.themeColors') as string).light.accent).toBe(accent());

    await user.selectOptions(select, 'Standard');
    expect(accent()).toBe('');
    expect(localStorage.getItem('marie.themeColors')).toBe('standard');

    await user.selectOptions(select, select.querySelector('option[value=""]') as HTMLOptionElement);
    expect(document.documentElement.hasAttribute('data-theme-chosen')).toBe(false);
    expect(localStorage.getItem('marie.themeColors')).toBeNull();
  });

  it('applies the chosen theme after sign-in and disables the mode for a theme with one palette', async () => {
    const state = { themes: [...BUILTINS, viewOf(OWN_ID, false, OWN_FILE)], choice: OWN_ID as string | null };
    mockApi(routes(state));
    renderApp('/settings/appearance');
    const mode = await screen.findByLabelText('Hell / Dunkel');
    await waitFor(() => expect(mode).toBeDisabled());
    expect(screen.getByText(/nur in einer Variante: Hell/)).toBeInTheDocument();
    expect(mode).toHaveValue('light');
    expect(accent()).toBe('#1f4fa3');
    expect(document.documentElement.dataset['theme']).toBe('light');
  });

  it('names the pairs of a chosen theme that no longer passes', async () => {
    const weak: ThemeFile = { format: 'marie-theme', version: 1, name: 'Blass', light: { 'text-muted': '#cccccc' } };
    const state = { themes: [...BUILTINS, viewOf(OWN_ID, false, weak)], choice: OWN_ID as string | null };
    mockApi(routes(state));
    renderApp('/settings/appearance');
    expect(await screen.findByText('Dieses Farbschema ist schwer lesbar')).toBeInTheDocument();
    expect(screen.getAllByText(/Hell: text-muted auf bg, gefunden \d,\d\d : 1, nötig 4,5 : 1/).length).toBe(1);
  });

  it('uploads a valid file, and shows the three refusals and a file that is no JSON in words', async () => {
    const state = { themes: [...BUILTINS], choice: null as string | null };
    const api = mockApi(
      routes(state, {
        'POST /api/me/themes': (call: Call) => {
          if (call.body.name === 'Zu blass') {
            return fail(400, 'invalid_input', 'too hard to read', { code: 'theme_contrast', problems: [{ mode: 'light', foreground: 'text-muted', background: 'bg', ratio: 1.6, needed: 4.5 }] });
          }
          if (call.body.name === 'Kaputt') {
            return fail(400, 'invalid_input', 'invalid', { code: 'theme_invalid', problems: [{ code: 'unknown_key', path: 'light.fancy', message: 'x' }, { code: 'bad_color', path: 'dark.accent', message: 'x' }] });
          }
          if (call.body.name === 'Voll') return fail(400, 'invalid_input', 'limit', { code: 'theme_limit', limit: 20 });
          const view = viewOf(OWN_ID, false, call.body);
          state.themes.push(view);
          return { status: 201, body: { theme: view, choice: state.choice } };
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/appearance');
    const input = (await screen.findByLabelText('Farbschema hochladen')) as HTMLInputElement;

    await user.upload(input, uploadFile('{ nope'));
    expect(await screen.findByText('Die Datei ist keine gültige JSON-Datei.')).toBeInTheDocument();

    await user.upload(input, uploadFile(JSON.stringify({ ...OWN_FILE, pad: 'x'.repeat(17_000) })));
    expect(await screen.findByText('Die Datei ist größer als 16 KB.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/me/themes')).toHaveLength(0);

    await user.upload(input, uploadFile(JSON.stringify({ ...OWN_FILE, name: 'Zu blass' })));
    const contrast = await screen.findByText('Die Farben sind zu schwer lesbar. Die Datei wurde nicht hinzugefügt.');
    expect(contrast.closest('[role="alert"]')).not.toBeNull();
    expect(screen.getByText('Hell: text-muted auf bg, gefunden 1,60 : 1, nötig 4,5 : 1')).toBeInTheDocument();

    await user.upload(input, uploadFile(JSON.stringify({ ...OWN_FILE, name: 'Kaputt' })));
    expect(await screen.findByText('„light.fancy“ gibt es in einem Farbschema nicht.')).toBeInTheDocument();
    expect(screen.getByText(/Der Wert bei „dark.accent“ ist keine gültige Farbe/)).toBeInTheDocument();

    await user.upload(input, uploadFile(JSON.stringify({ ...OWN_FILE, name: 'Voll' })));
    expect(await screen.findByText(/Sie haben schon 20 Farbschemata/)).toBeInTheDocument();

    await user.upload(input, uploadFile(JSON.stringify(OWN_FILE)));
    expect(await screen.findByText('Das Farbschema „Mein Blau“ wurde hinzugefügt. Wählen Sie es oben aus.')).toBeInTheDocument();
    const list = await screen.findByRole('list', { name: 'Ihre Farbschemata' });
    expect(within(list).getByText('Mein Blau')).toBeInTheDocument();
    expect(screen.getByText('1 von 20 eigenen Farbschemata')).toBeInTheDocument();
  });

  it('renames, offers the file and deletes after asking; deleting the chosen one chooses nothing', async () => {
    const state = { themes: [...BUILTINS, viewOf(OWN_ID, false, OWN_FILE)], choice: OWN_ID as string | null };
    const api = mockApi(
      routes(state, {
        [`PATCH /api/me/themes/${OWN_ID}`]: (call: Call) => ok({ theme: viewOf(OWN_ID, false, { ...OWN_FILE, name: call.body.name }) }),
        [`DELETE /api/me/themes/${OWN_ID}`]: () => {
          state.themes = BUILTINS;
          state.choice = null;
          return ok({ choice: null });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/appearance');
    const list = await screen.findByRole('list', { name: 'Ihre Farbschemata' });
    expect(within(list).getByText('Gewählt')).toBeInTheDocument();
    expect(within(list).getByRole('link', { name: 'Farbschema „Mein Blau“ herunterladen' })).toHaveAttribute('href', `/api/me/themes/${OWN_ID}/export`);
    expect(screen.getByRole('link', { name: 'Vorlage „Wald“ herunterladen' })).toHaveAttribute('href', '/api/me/themes/builtin%3Aforest/export');

    await user.click(within(list).getByRole('button', { name: 'Farbschema „Mein Blau“ umbenennen' }));
    const name = screen.getByLabelText('Neuer Name');
    await user.clear(name);
    await user.type(name, 'Himmel');
    await user.click(within(list).getByRole('button', { name: 'Speichern' }));
    expect(await within(list).findByText('Himmel')).toBeInTheDocument();
    expect(api.callsTo(`PATCH /api/me/themes/${OWN_ID}`)[0]?.body).toEqual({ name: 'Himmel' });

    await user.click(screen.getByRole('button', { name: 'Farbschema „Himmel“ löschen' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Farbschema „Himmel“ löschen?')).toBeInTheDocument();
    expect(within(dialog).getByText(/Es ist gerade gewählt/)).toBeInTheDocument();
    expect(api.callsTo(`DELETE /api/me/themes/${OWN_ID}`)).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Löschen' }));
    await waitFor(() => expect(screen.getByText('Sie haben noch kein eigenes Farbschema.')).toBeInTheDocument());
    await waitFor(() => expect(document.documentElement.hasAttribute('data-theme-chosen')).toBe(false));
    expect(accent()).toBe('');
  });

  it('English', async () => {
    mockApi(routes({ themes: [...BUILTINS], choice: null }));
    renderApp('/settings/appearance', { locale: 'en' });
    expect(await screen.findByLabelText('Colour theme')).toBeInTheDocument();
    expect(screen.getByLabelText('Light / dark')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Appearance' })).toBeInTheDocument();
    expect(await screen.findByRole('option', { name: 'Forest' })).toBeInTheDocument();
  });
});
