/**
 * The editor's document (ProseMirror JSON as Tiptap gives it) and MARIE's own structure (`RichText`, ADR-0054) in both directions. Pure functions: nothing here
 * imports the editor, so the conversion is tested without a browser. The structure is always normalised (`normalizeRichText`); an empty document is `null`.
 */
import type { JSONContent } from '@tiptap/core';
import { normalizeRichText, type Block, type ListItem, type RichText, type Run } from '@marie/richtext/plain';

export type DocNode = JSONContent;
export type DocMark = NonNullable<JSONContent['marks']>[number];

const marksOfRun = (run: Run): DocMark[] => [
  ...(run.bold === true ? [{ type: 'bold' }] : []),
  ...(run.italic === true ? [{ type: 'italic' }] : []),
  ...(run.underline === true ? [{ type: 'underline' }] : []),
  ...(run.size !== undefined ? [{ type: 'size', attrs: { size: run.size } }] : []),
  ...(run.color !== undefined ? [{ type: 'color', attrs: { color: run.color } }] : []),
];

/** The inline content of a paragraph: a `\n` in a run is a hard break that carries the marks of its run. */
function inlineOf(runs: readonly Run[]): DocNode[] {
  const nodes: DocNode[] = [];
  for (const run of runs) {
    const marks = marksOfRun(run);
    run.text.split('\n').forEach((part, index) => {
      if (index > 0) nodes.push({ type: 'hardBreak', ...(marks.length > 0 && { marks }) });
      if (part !== '') nodes.push({ type: 'text', text: part, ...(marks.length > 0 && { marks }) });
    });
  }
  return nodes;
}

const paragraphOf = (runs: readonly Run[]): DocNode => {
  const content = inlineOf(runs);
  return { type: 'paragraph', ...(content.length > 0 && { content }) };
};

/** The editor's document for a structure (`null` is an empty paragraph). */
export function docOfRichText(text: RichText | null | undefined): DocNode {
  const blocks = text === null || text === undefined ? [] : normalizeRichText(text).blocks;
  const content: DocNode[] = blocks.map((block): DocNode =>
    block.type === 'paragraph'
      ? paragraphOf(block.runs)
      : { type: block.type === 'bulletList' ? 'bulletList' : 'orderedList', content: block.items.map((item) => ({ type: 'listItem', content: [paragraphOf(item.runs)] })) },
  );
  return { type: 'doc', content: content.length > 0 ? content : [{ type: 'paragraph' }] };
}

function runsOf(nodes: readonly DocNode[] | undefined): Run[] {
  const runs: Run[] = [];
  for (const node of nodes ?? []) {
    if (node.type !== 'text' && node.type !== 'hardBreak') continue;
    const text = node.type === 'hardBreak' ? '\n' : (node.text ?? '');
    let bold = false;
    let italic = false;
    let underline = false;
    let size: 'small' | 'large' | undefined;
    let color: string | undefined;
    for (const mark of node.marks ?? []) {
      if (mark.type === 'bold') bold = true;
      else if (mark.type === 'italic') italic = true;
      else if (mark.type === 'underline') underline = true;
      else if (mark.type === 'size' && (mark.attrs?.['size'] === 'small' || mark.attrs?.['size'] === 'large')) size = mark.attrs['size'];
      else if (mark.type === 'color' && typeof mark.attrs?.['color'] === 'string' && /^#[0-9a-f]{6}$/iu.test(mark.attrs['color'])) color = mark.attrs['color'].toLowerCase();
    }
    runs.push({ text, ...(bold && { bold: true as const }), ...(italic && { italic: true as const }), ...(underline && { underline: true as const }), ...(size !== undefined && { size }), ...(color !== undefined && { color }) });
  }
  return runs;
}

/** The structure of the editor's document, in normal form; `null` when nothing is left (no description). Nodes the structure does not know are ignored. */
export function richTextOfDoc(doc: DocNode): RichText | null {
  const blocks: Block[] = [];
  for (const node of doc.content ?? []) {
    if (node.type === 'paragraph') blocks.push({ type: 'paragraph', runs: runsOf(node.content) });
    else if (node.type === 'bulletList' || node.type === 'orderedList') {
      const items: ListItem[] = (node.content ?? []).map((item) => ({ runs: (item.content ?? []).flatMap((child) => runsOf(child.content)) }));
      blocks.push({ type: node.type === 'bulletList' ? 'bulletList' : 'numberedList', items });
    }
  }
  const text = normalizeRichText({ blocks });
  return text.blocks.length === 0 ? null : text;
}

/** A CSS colour as `#rrggbb` in lower case (hex with 3 or 6 digits, `rgb()`/`rgba()`); `undefined` for a name or anything else. Pure black is the default colour and is dropped too. */
export function hexOfCssColor(value: string): string | undefined {
  const text = value.trim().toLowerCase();
  let hex: string | undefined;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/u.exec(text);
  if (short !== null) hex = `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  else if (/^#[0-9a-f]{6}$/u.test(text)) hex = text;
  else {
    const rgb = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/u.exec(text);
    if (rgb !== null) hex = `#${[rgb[1], rgb[2], rgb[3]].map((part) => Math.min(255, Number(part)).toString(16).padStart(2, '0')).join('')}`;
  }
  return hex === undefined || hex === '#000000' ? undefined : hex;
}

/**
 * A pasted font size falls to the nearest step: below 12 px small, above 16 px large, else normal (`undefined`). Units: px, pt, em, rem, % and the size words.
 * The base is a browser's 16 px; what is wider or narrower than that is a guess, not a measurement.
 */
export function sizeOfCssFontSize(value: string): 'small' | 'large' | undefined {
  const text = value.trim().toLowerCase();
  const words: Record<string, 'small' | 'large' | undefined> = { 'xx-small': 'small', 'x-small': 'small', small: 'small', smaller: 'small', medium: undefined, large: 'large', 'x-large': 'large', 'xx-large': 'large', larger: 'large' };
  if (text in words) return words[text];
  const match = /^(\d*\.?\d+)(px|pt|em|rem|%)$/u.exec(text);
  if (match === null) return undefined;
  const amount = Number(match[1]);
  const px = match[2] === 'px' ? amount : match[2] === 'pt' ? (amount * 4) / 3 : match[2] === '%' ? amount * 0.16 : amount * 16;
  return px < 12 ? 'small' : px > 16 ? 'large' : undefined;
}
