import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n';
import { CommandPalette } from './CommandPalette';
import { PaletteProvider, filterPalette, usePalette, usePaletteItems, type PaletteItem } from './palette';

const item = (id: string, label: string, extra: Partial<PaletteItem> = {}): PaletteItem => ({ id, group: 'navigate', label, run: () => undefined, ...extra });

describe('filterPalette', () => {
  const items = [item('a', 'Umsatzsteuer', { keywords: 'vat' }), item('b', 'Journal', { keywords: 'bookings buchungen' }), item('c', 'Einstellungen')];
  it('no query lists everything in order', () => expect(filterPalette(items, '  ').map((i) => i.id)).toEqual(['a', 'b', 'c']));
  it('finds by label, ignoring case and accents', () => expect(filterPalette(items, 'UMSATZ').map((i) => i.id)).toEqual(['a']));
  it('finds by keyword, in the other language too', () => expect(filterPalette(items, 'vat').map((i) => i.id)).toEqual(['a']));
  it('every word must match', () => {
    expect(filterPalette(items, 'journal buchungen').map((i) => i.id)).toEqual(['b']);
    expect(filterPalette(items, 'journal vat')).toEqual([]);
  });
});

/** A screen that contributes its own items, as later steps will do with commands. */
function Contributor({ run }: { run: () => void }) {
  const { setOpen } = usePalette();
  usePaletteItems('test', [{ id: 'command:vat_return.prepare', group: 'command', label: 'USt-Voranmeldung vorbereiten', hint: 'Entwurf', run }]);
  return (
    <button type="button" onClick={() => setOpen(true)}>
      open
    </button>
  );
}

describe('the palette lists what screens register', () => {
  it('a registered command shows up under "Befehle", with its risk class, and runs on Enter', async () => {
    const run = vi.fn();
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="de-AT">
        <PaletteProvider>
          <Contributor run={run} />
          <CommandPalette />
        </PaletteProvider>
      </I18nProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'open' }));
    await user.type(await screen.findByRole('combobox', { name: 'Suchen oder Befehl eingeben' }), 'voranmeld');
    const option = screen.getByRole('option', { name: /USt-Voranmeldung vorbereiten/u });
    expect(option).toHaveTextContent('Entwurf');
    expect(screen.getByText('Befehle')).toBeInTheDocument();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  });

  it('says so when nothing matches, in a live region', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="de-AT">
        <PaletteProvider>
          <Contributor run={() => undefined} />
          <CommandPalette />
        </PaletteProvider>
      </I18nProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'open' }));
    const input = await screen.findByRole('combobox', { name: 'Suchen oder Befehl eingeben' });
    expect(input).toHaveAttribute('aria-activedescendant');
    await user.type(input, 'x');
    expect(input).not.toHaveAttribute('aria-activedescendant');
    expect(screen.getByText('Nichts gefunden.', { selector: '[role=status]' })).toBeInTheDocument();
  });
});
