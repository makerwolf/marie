import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok } from '../../test/mockApi';
import { renderIn } from '../../test/render';
import { ExtractionHintField, filterHints } from './ExtractionHintField';

const HINTS = [
  { text: 'Parkbeleg', count: 4 },
  { text: 'Tankrechnung Firmenauto', count: 2 },
  { text: 'Straßenmaut', count: 1 },
  { text: 'Büromaterial', count: 1 },
  { text: 'Parkhaus', count: 1 },
];

function Harness({ onSubmit = () => undefined, onEscape = () => undefined }: { onSubmit?: () => void; onEscape?: () => void }) {
  const [value, setValue] = useState('');
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
      onKeyDown={(event) => event.key === 'Escape' && onEscape()}
    >
      <ExtractionHintField value={value} onChange={setValue} label="Hinweis" help="Hilfe" testId="hint" />
      <button type="submit">Senden</button>
    </form>
  );
}

const withHints = (hints: unknown = HINTS) => mockApi({ 'POST /api/commands/receipt.extraction_hints': () => ok({ hints }) });

describe('the hint field with the hints used before', () => {
  it('filters ignoring case, accents and ß, and keeps every word', () => {
    const texts = HINTS.map((hint) => hint.text);
    expect(filterHints(texts, '')).toEqual(texts);
    expect(filterHints(texts, 'PARK')).toEqual(['Parkbeleg', 'Parkhaus']);
    expect(filterHints(texts, 'strassenmaut')).toEqual(['Straßenmaut']);
    expect(filterHints(texts, 'firmen tank')).toEqual(['Tankrechnung Firmenauto']);
    expect(filterHints(texts, 'Parkbeleg')).toEqual([]);
    expect(filterHints(texts, 'xyz')).toEqual([]);
  });

  it('offers the four used most as buttons: a press fills the field and keeps the focus, a second one takes it back', async () => {
    withHints();
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderIn(<Harness onSubmit={onSubmit} />);
    const field = screen.getByTestId('hint');
    await user.click(field);
    const group = await screen.findByRole('group', { name: 'Häufig verwendete Hinweise' });
    expect(within(group).getAllByRole('button').map((button) => button.textContent)).toEqual(['Parkbeleg', 'Tankrechnung Firmenauto', 'Straßenmaut', 'Büromaterial']);
    const button = within(group).getByRole('button', { name: 'Parkbeleg' });
    await user.click(button);
    expect(field).toHaveValue('Parkbeleg');
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(field).toHaveFocus();
    await user.click(button);
    expect(field).toHaveValue('');
    expect(button).toHaveAttribute('aria-pressed', 'false');
    await user.keyboard('{Enter}');
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('opens the list only once something is typed, narrows it, and a click takes one', async () => {
    withHints();
    const user = userEvent.setup();
    renderIn(<Harness />);
    const field = screen.getByTestId('hint');
    await user.click(field);
    await screen.findByRole('group', { name: 'Häufig verwendete Hinweise' });
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.type(field, 'a');
    expect(screen.getByRole('listbox', { name: 'Bereits verwendete Hinweise' })).toBeInTheDocument();
    await user.clear(field);
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.type(field, 'tank');
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Tankrechnung Firmenauto']);
    await user.click(screen.getByRole('option'));
    expect(field).toHaveValue('Tankrechnung Firmenauto');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('takes a suggestion with the arrow keys and Enter, and Escape closes the list only', async () => {
    withHints();
    const user = userEvent.setup();
    const onEscape = vi.fn();
    renderIn(<Harness onEscape={onEscape} />);
    const field = screen.getByTestId('hint');
    await user.click(field);
    await screen.findByRole('group', { name: 'Häufig verwendete Hinweise' });
    await user.keyboard('{ArrowDown}');
    expect(screen.getAllByRole('option')).toHaveLength(5);
    expect(screen.getAllByRole('option').every((option) => option.getAttribute('aria-selected') === 'false')).toBe(true);
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(field).toHaveAttribute('aria-activedescendant', screen.getAllByRole('option')[1]?.id);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onEscape).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    expect(onEscape).toHaveBeenCalledTimes(1);
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{Enter}');
    expect(field).toHaveValue('Tankrechnung Firmenauto');
  });

  it('keeps free text that matches nothing, and Enter without a highlighted suggestion submits the form', async () => {
    withHints();
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderIn(<Harness onSubmit={onSubmit} />);
    const field = screen.getByTestId('hint');
    await user.click(field);
    await screen.findByRole('group', { name: 'Häufig verwendete Hinweise' });
    await user.type(field, 'Park');
    expect(screen.getAllByRole('option')).toHaveLength(2);
    await user.keyboard('{Enter}');
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(field).toHaveValue('Park');
    await user.type(field, 'haus Garage');
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.keyboard('{Enter}');
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(field).toHaveValue('Parkhaus Garage');
  });

  it('is a plain field without hints and when they cannot be loaded', async () => {
    const user = userEvent.setup();
    withHints([]);
    const first = renderIn(<Harness />);
    await user.type(screen.getByTestId('hint'), 'Hosting');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByTestId('hint')).toHaveValue('Hosting');
    first.unmount();
    mockApi({ 'POST /api/commands/receipt.extraction_hints': () => fail(500, 'internal', 'boom') });
    renderIn(<Harness />);
    await user.type(screen.getByTestId('hint'), 'Miete');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByTestId('hint')).toHaveValue('Miete');
    expect(screen.getByTestId('hint')).toHaveAttribute('maxlength', '200');
  });
});
