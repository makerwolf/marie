/**
 * What the editor knows (ADR-0054 section 3): paragraph, bulleted and numbered list (flat), hard break, bold, italic, underline, size and colour. Nothing else: no
 * link, heading, table, image, font or code, so pasted content is reduced to this by the schema.
 *
 * The server's content security policy allows no inline style attribute. Size is a data attribute drawn by the style sheet; a colour is set through the
 * element's style object (allowed), never through an attribute.
 */
import { Extension, Mark, mergeAttributes, type Editor } from '@tiptap/core';
import { Bold } from '@tiptap/extension-bold';
import { Document } from '@tiptap/extension-document';
import { HardBreak } from '@tiptap/extension-hard-break';
import { Italic } from '@tiptap/extension-italic';
import { BulletList, ListItem, OrderedList } from '@tiptap/extension-list';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Text } from '@tiptap/extension-text';
import { Underline } from '@tiptap/extension-underline';
import { Placeholder, UndoRedo } from '@tiptap/extensions';
import { hexOfCssColor, sizeOfCssFontSize } from './convert';

export type TextSize = 'small' | 'normal' | 'large';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    size: { setTextSize: (size: TextSize) => ReturnType };
    color: { setTextColor: (color: string | null) => ReturnType };
  }
}

const sizeOfFontTag = (value: string): 'small' | 'large' | false => {
  const step = Number(value);
  return step <= 2 ? 'small' : step >= 5 ? 'large' : false;
};

export const SizeMark = Mark.create({
  name: 'size',
  addAttributes: () => ({
    size: {
      default: 'large',
      parseHTML: (element: HTMLElement) => element.getAttribute('data-size'),
      renderHTML: (attributes: Record<string, unknown>) => ({ 'data-size': attributes['size'] as string }),
    },
  }),
  parseHTML: () => [
    { tag: 'span[data-size]', getAttrs: (element) => (['small', 'large'].includes((element as HTMLElement).getAttribute('data-size') ?? '') ? null : false) },
    // Pasted: a font size falls to the nearest of the steps; the normal size is no mark.
    {
      style: 'font-size',
      getAttrs: (value) => {
        const size = sizeOfCssFontSize(String(value));
        return size === undefined ? false : { size };
      },
    },
    { tag: 'font[size]', getAttrs: (element) => { const size = sizeOfFontTag((element as HTMLElement).getAttribute('size') ?? ''); return size === false ? false : { size }; } },
  ],
  renderHTML: ({ HTMLAttributes }) => ['span', mergeAttributes(HTMLAttributes), 0],
  addCommands: () => ({
    setTextSize:
      (size: TextSize) =>
      ({ commands }) =>
        size === 'normal' ? commands.unsetMark('size') : commands.setMark('size', { size }),
  }),
});

export const ColorMark = Mark.create({
  name: 'color',
  addAttributes: () => ({
    color: {
      default: null,
      parseHTML: (element: HTMLElement) => element.getAttribute('data-color'),
      renderHTML: (attributes: Record<string, unknown>) => (typeof attributes['color'] === 'string' ? { 'data-color': attributes['color'] } : {}),
    },
  }),
  parseHTML: () => [
    { tag: 'span[data-color]', getAttrs: (element) => { const color = hexOfCssColor((element as HTMLElement).getAttribute('data-color') ?? ''); return color === undefined ? false : { color }; } },
    // Pasted: a colour is kept when it is a hex or rgb colour; a colour name and plain black are dropped.
    { style: 'color', getAttrs: (value) => { const color = hexOfCssColor(String(value)); return color === undefined ? false : { color }; } },
  ],
  renderHTML: ({ HTMLAttributes }) => ['span', mergeAttributes(HTMLAttributes), 0],
  addMarkView: () => ({ mark }) => {
    const dom = document.createElement('span');
    const color = mark.attrs['color'];
    if (typeof color === 'string') dom.style.color = color;
    dom.setAttribute('data-color', typeof color === 'string' ? color : '');
    return { dom, contentDOM: dom };
  },
  addCommands: () => ({
    setTextColor:
      (color: string | null) =>
      ({ commands }) =>
        color === null ? commands.unsetMark('color') : commands.setMark('color', { color: color.toLowerCase() }),
  }),
});

/** A list entry holds one paragraph (a hard break gives a second line): lists are flat. Tab leaves the editor, it does not indent. */
const FlatListItem = ListItem.extend({
  content: 'paragraph',
  addKeyboardShortcuts() {
    return { Enter: () => this.editor.commands.splitListItem(this.name) };
  },
});

export function editorExtensions(placeholder: string): Extension[] | unknown[] {
  return [
    Document,
    Paragraph,
    Text,
    Bold,
    Italic,
    Underline,
    HardBreak,
    BulletList,
    OrderedList,
    FlatListItem,
    SizeMark,
    ColorMark,
    UndoRedo,
    Placeholder.configure({ placeholder }),
  ];
}

export type { Editor };
