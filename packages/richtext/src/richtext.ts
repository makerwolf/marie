/**
 * The formatted text of a line description (ADR-0054): a list of blocks, each with runs of text that carry marks. It is the one structure the editor, the
 * command API, the PDF and the plain text of the e-invoice read. No HTML and no Markdown is stored.
 *
 * A `\n` inside a run's text is a soft line break (the same paragraph goes on in a new line).
 */
export const RICH_TEXT_MAX_CHARS = 4000;
export const RICH_TEXT_MAX_BLOCKS = 200;
export const RICH_TEXT_MAX_BYTES = 32 * 1024;

export interface Run {
  readonly text: string;
  readonly bold?: true;
  readonly italic?: true;
  readonly underline?: true;
  readonly size?: 'small' | 'large';
  /** `#rrggbb`, lower case. */
  readonly color?: string;
}

export interface ListItem {
  readonly runs: readonly Run[];
}

export type Block =
  | { readonly type: 'paragraph'; readonly runs: readonly Run[] }
  | { readonly type: 'bulletList' | 'numberedList'; readonly items: readonly ListItem[] };

export interface RichText {
  readonly blocks: readonly Block[];
}

export const blocksOf = (text: { readonly blocks: readonly Block[] }): readonly (readonly Run[])[] =>
  text.blocks.flatMap((block) => (block.type === 'paragraph' ? [block.runs] : block.items.map((item) => item.runs)));

/** The characters of all runs together (a soft line break counts as one). */
export function richTextLength(text: RichText): number {
  let total = 0;
  for (const runs of blocksOf(text)) for (const run of runs) total += run.text.length;
  return total;
}

const sameMarks = (a: Run, b: Run): boolean =>
  a.bold === b.bold && a.italic === b.italic && a.underline === b.underline && a.size === b.size && a.color === b.color;

function normalizeRuns(runs: readonly Run[]): Run[] {
  const out: Run[] = [];
  for (const run of runs) {
    if (run.text === '') continue;
    const clean: Run = {
      text: run.text,
      ...(run.bold === true && { bold: true as const }),
      ...(run.italic === true && { italic: true as const }),
      ...(run.underline === true && { underline: true as const }),
      ...(run.size !== undefined && { size: run.size }),
      ...(run.color !== undefined && { color: run.color.toLowerCase() }),
    };
    const last = out[out.length - 1];
    if (last !== undefined && sameMarks(last, clean)) out[out.length - 1] = { ...last, text: last.text + clean.text };
    else out.push(clean);
  }
  return out;
}

const isBlankRuns = (runs: readonly Run[]): boolean => runs.every((run) => run.text.trim() === '');

/**
 * The canonical form: neighbouring runs with equal marks are merged, empty runs and empty list entries are dropped, empty lists are dropped, and empty
 * paragraphs at the start and the end are cut (one between two texts stays). An empty document has no blocks: that is "no description".
 */
export function normalizeRichText(text: RichText): RichText {
  const blocks: Block[] = [];
  for (const block of text.blocks) {
    if (block.type === 'paragraph') {
      blocks.push({ type: 'paragraph', runs: normalizeRuns(block.runs) });
    } else {
      const items = block.items.map((item) => ({ runs: normalizeRuns(item.runs) })).filter((item) => !isBlankRuns(item.runs));
      if (items.length > 0) blocks.push({ type: block.type, items });
    }
  }
  const blank = (block: Block | undefined): boolean => block !== undefined && block.type === 'paragraph' && isBlankRuns(block.runs);
  while (blank(blocks[blocks.length - 1])) blocks.pop();
  while (blank(blocks[0])) blocks.shift();
  return { blocks };
}

export function isEmptyRichText(text: RichText | null | undefined): boolean {
  return text === null || text === undefined || normalizeRichText(text).blocks.length === 0;
}

/**
 * A plain string as paragraphs: one paragraph per line (a line break starts a paragraph, a blank line makes an empty one between two texts), no marks. Nothing
 * of the text is lost except white space at its start and end. An empty or blank string gives an empty document.
 */
export function richTextFromPlain(plain: string): RichText {
  const lines = plain.replace(/\r\n?/g, '\n').trim().split('\n');
  return normalizeRichText({ blocks: lines.map((line): Block => ({ type: 'paragraph', runs: [{ text: line.replace(/\s+$/, '') }] })) });
}

/**
 * The text without formatting: one line per paragraph and list entry, a bullet list entry with "• ", a numbered one with "1. ", "2. " and so on. A soft line
 * break stays a line break. Empty paragraphs between texts stay as empty lines.
 */
export function richTextToPlain(text: RichText | null | undefined): string {
  if (text === null || text === undefined) return '';
  const lines: string[] = [];
  for (const block of normalizeRichText(text).blocks) {
    if (block.type === 'paragraph') lines.push(block.runs.map((run) => run.text).join(''));
    else block.items.forEach((item, index) => lines.push(`${block.type === 'bulletList' ? '•' : `${index + 1}.`} ${item.runs.map((run) => run.text).join('')}`));
  }
  return lines.join('\n');
}

/** The name at most 300 characters long and what did not fit: cut at the last word end before the limit (ADR-0054 section 8). A name that fits is returned as it is, trailing white space cut.. */
export function clipLineName(first: string, limit = 300): { readonly name: string; readonly overflow: string } {
  const line = first.replace(/\s+$/, '');
  if (line.length <= limit) return { name: line, overflow: '' };
  let cut = limit;
  if (!/\s/.test(line.charAt(limit))) {
    const head = /^(.*\S)\s+\S*$/.exec(line.slice(0, limit))?.[1];
    if (head !== undefined && head.length > 0) cut = head.length;
  }
  return { name: line.slice(0, cut).replace(/\s+$/, ''), overflow: line.slice(cut).trim() };
}
