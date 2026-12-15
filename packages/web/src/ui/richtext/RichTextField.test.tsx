import { useState } from 'react';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Editor } from '@tiptap/core';
import { describe, expect, it, vi } from 'vitest';
import type { RichText } from '@marie/richtext/plain';
import { renderIn } from '../../test/render';
import { RichTextField } from './RichTextField';
import { RichTextView } from './RichTextView';

const STORED: RichText = { blocks: [{ type: 'paragraph', runs: [{ text: 'Vorhanden ' }, { text: 'fett', bold: true }, { text: ' und rot', color: '#b91c1c' }] }] };

function Harness({ initial, onChange, error, disabled }: { initial: RichText | null; onChange?: (value: RichText | null) => void; error?: string; disabled?: boolean }) {
  const [value, setValue] = useState<RichText | null>(initial);
  return (
    <>
      <RichTextField
        label="Beschreibung"
        value={value}
        error={error}
        disabled={disabled === true}
        onChange={(next) => {
          setValue(next);
          onChange?.(next);
        }}
      />
      <output data-testid="value">{JSON.stringify(value)}</output>
      <button type="button">danach</button>
    </>
  );
}

async function editorOf(): Promise<{ box: HTMLElement; editor: Editor }> {
  const box = await screen.findByRole('textbox', { name: 'Beschreibung' });
  return { box, editor: (box as unknown as { editor: Editor }).editor };
}

describe('the rich-text field', () => {
  it('shows the plain text while the editor loads and then a labelled text box', async () => {
    renderIn(<Harness initial={STORED} />);
    expect(screen.getByText('Vorhanden fett und rot')).toBeInTheDocument();
    const { box } = await editorOf();
    expect(box).toHaveAttribute('aria-multiline', 'true');
    expect(box).toHaveTextContent('Vorhanden fett und rot');
  });

  it('sends nothing for a value that was only read and focused', async () => {
    const onChange = vi.fn();
    renderIn(<Harness initial={STORED} onChange={onChange} />);
    const { box } = await editorOf();
    await userEvent.click(box);
    await userEvent.tab();
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('value')).toHaveTextContent(JSON.stringify(STORED));
  });

  it('toggles bold with its button and reports the structure', async () => {
    const onChange = vi.fn();
    renderIn(<Harness initial={null} onChange={onChange} />);
    const { editor } = await editorOf();
    act(() => {
      editor.commands.insertContent('Hallo Welt');
      editor.commands.selectAll();
    });
    const bold = screen.getByRole('button', { name: 'Fett' });
    expect(bold).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(bold);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fett' })).toHaveAttribute('aria-pressed', 'true'));
    expect(onChange).toHaveBeenLastCalledWith({ blocks: [{ type: 'paragraph', runs: [{ text: 'Hallo Welt', bold: true }] }] });
    await userEvent.click(bold);
    expect(onChange).toHaveBeenLastCalledWith({ blocks: [{ type: 'paragraph', runs: [{ text: 'Hallo Welt' }] }] });
  });

  it('applies bold with Ctrl+B', async () => {
    const onChange = vi.fn();
    renderIn(<Harness initial={null} onChange={onChange} />);
    const { box, editor } = await editorOf();
    await userEvent.click(box);
    act(() => {
      editor.commands.insertContent('Text');
      editor.commands.selectAll();
    });
    await userEvent.keyboard('{Control>}b{/Control}');
    expect(onChange).toHaveBeenLastCalledWith({ blocks: [{ type: 'paragraph', runs: [{ text: 'Text', bold: true }] }] });
  });

  it('makes a bulleted list and a numbered list, and size and colour', async () => {
    const onChange = vi.fn();
    renderIn(<Harness initial={null} onChange={onChange} />);
    const { editor } = await editorOf();
    act(() => {
      editor.commands.insertContent('eins');
      editor.commands.selectAll();
    });
    await userEvent.click(screen.getByRole('button', { name: 'Aufzählung' }));
    expect(onChange).toHaveBeenLastCalledWith({ blocks: [{ type: 'bulletList', items: [{ runs: [{ text: 'eins' }] }] }] });
    await userEvent.click(screen.getByRole('button', { name: 'Nummerierte Liste' }));
    expect(onChange).toHaveBeenLastCalledWith({ blocks: [{ type: 'numberedList', items: [{ runs: [{ text: 'eins' }] }] }] });
    act(() => {
      editor.commands.selectAll();
    });
    await userEvent.click(screen.getByRole('button', { name: 'Groß' }));
    expect(onChange).toHaveBeenLastCalledWith({ blocks: [{ type: 'numberedList', items: [{ runs: [{ text: 'eins', size: 'large' }] }] }] });
    await userEvent.click(screen.getByRole('button', { name: 'Textfarbe' }));
    await userEvent.click(screen.getByRole('button', { name: 'Rot' }));
    expect(onChange).toHaveBeenLastCalledWith({ blocks: [{ type: 'numberedList', items: [{ runs: [{ text: 'eins', size: 'large', color: '#b91c1c' }] }] }] });
  });

  it('warns about a colour with too little contrast and still takes it', async () => {
    const onChange = vi.fn();
    renderIn(<Harness initial={null} onChange={onChange} />);
    const { editor } = await editorOf();
    act(() => {
      editor.commands.insertContent('blass');
      editor.commands.selectAll();
      editor.commands.setTextColor('#ffff99');
    });
    await userEvent.click(screen.getByRole('button', { name: 'Textfarbe' }));
    expect(await screen.findByText(/schwer zu lesen/u)).toHaveAttribute('role', 'status');
    expect(onChange).toHaveBeenLastCalledWith({ blocks: [{ type: 'paragraph', runs: [{ text: 'blass', color: '#ffff99' }] }] });
  });

  it('is none when the text is deleted', async () => {
    const onChange = vi.fn();
    renderIn(<Harness initial={STORED} onChange={onChange} />);
    const { editor } = await editorOf();
    act(() => {
      editor.commands.clearContent(true);
    });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('follows a value that is changed from outside', async () => {
    function Outer() {
      const [value, setValue] = useState<RichText | null>(null);
      return (
        <>
          <button type="button" onClick={() => setValue(STORED)}>
            setzen
          </button>
          <RichTextField label="Beschreibung" value={value} onChange={setValue} />
        </>
      );
    }
    renderIn(<Outer />);
    const { box } = await editorOf();
    await userEvent.click(screen.getByRole('button', { name: 'setzen' }));
    await waitFor(() => expect(box).toHaveTextContent('Vorhanden fett und rot'));
  });

  it('reduces pasted content to what the structure knows', async () => {
    const onChange = vi.fn();
    renderIn(<Harness initial={null} onChange={onChange} />);
    const { editor } = await editorOf();
    act(() => {
      editor.view.pasteHTML(
        '<h1>Titel</h1><p>Ein <a href="https://example.org">Link</a>, <span style="font-size: 24px">groß</span>, <span style="font-size: 8pt">klein</span>, <span style="color: rgb(29, 78, 216)">blau</span> und <img src="x.png"></p><table><tr><td>Zelle</td></tr></table><ul><li>eins<ul><li>innen</li></ul></li></ul>',
        new Event('paste') as ClipboardEvent,
      );
    });
    const value = JSON.parse(screen.getByTestId('value').textContent ?? 'null') as RichText;
    const text = JSON.stringify(value);
    expect(text).not.toContain('example.org');
    expect(text).not.toContain('href');
    expect(value.blocks.some((block) => block.type === 'paragraph' && block.runs.some((run) => run.text.includes('Link')))).toBe(true);
    expect(text).toContain('"size":"large"');
    expect(text).toContain('"size":"small"');
    expect(text).toContain('"color":"#1d4ed8"');
    expect(text).toContain('Zelle');
    // Lists stay flat.
    for (const block of value.blocks) if (block.type !== 'paragraph') for (const item of block.items) expect(item).not.toHaveProperty('items');
  });

  it('counts near the limit and reports a text over it', async () => {
    renderIn(<Harness initial={{ blocks: [{ type: 'paragraph', runs: [{ text: 'x'.repeat(4001) }] }] }} />);
    expect(await screen.findByText('Der Text ist länger als 4000 Zeichen. Bitte kürzen Sie ihn.')).toBeInTheDocument();
    expect(screen.getByText('4001 von 4000 Zeichen')).toBeInTheDocument();
    const { box } = await editorOf();
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(box).toHaveAccessibleDescription(/länger als 4000/u);
  });

  it('announces the server\'s refusal as an error of the field', async () => {
    renderIn(<Harness initial={null} error="Die Beschreibung ist zu lang." />);
    const { box } = await editorOf();
    await waitFor(() => expect(box).toHaveAccessibleDescription('Die Beschreibung ist zu lang.'));
    expect(box).toHaveAttribute('aria-invalid', 'true');
  });

  it('lets Tab leave the editor and reaches the toolbar by keyboard', async () => {
    renderIn(<Harness initial={STORED} />);
    const { box } = await editorOf();
    await userEvent.click(box);
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'danach' })).toHaveFocus();
    // Shift+Tab from the text goes to the toolbar's single tab stop, the arrow keys move inside it.
    await userEvent.click(box);
    await userEvent.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Fett' })).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('button', { name: 'Kursiv' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Kursiv' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('does not edit while disabled', async () => {
    renderIn(<Harness initial={STORED} disabled />);
    const { box } = await editorOf();
    expect(box).toHaveAttribute('contenteditable', 'false');
    expect(screen.getByRole('button', { name: 'Fett' })).toBeDisabled();
  });
});

describe('the view of a description', () => {
  it('builds the text from React elements, with no HTML taken from the text', () => {
    const text: RichText = {
      blocks: [
        { type: 'paragraph', runs: [{ text: '<img src=x onerror=alert(1)>', bold: true }, { text: ' rot\nzweite Zeile', color: '#b91c1c', size: 'large', italic: true, underline: true }] },
        { type: 'bulletList', items: [{ runs: [{ text: 'a' }] }, { runs: [{ text: 'b' }] }] },
        { type: 'numberedList', items: [{ runs: [{ text: 'c' }] }] },
      ],
    };
    const { container } = renderIn(<RichTextView text={text} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('strong')?.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(container.querySelectorAll('ul > li')).toHaveLength(2);
    expect(container.querySelectorAll('ol > li')).toHaveLength(1);
    expect(container.querySelector('br')).not.toBeNull();
    const span = container.querySelector<HTMLElement>('[data-size="large"]');
    expect(span?.style.color).toBe('rgb(185, 28, 28)');
    expect(container.querySelector('em u, u em')).not.toBeNull();
  });
});
