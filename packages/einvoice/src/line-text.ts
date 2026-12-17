/**
 * The formatted description of a line as visual lines (ADR-0054 section 6): the text is broken at the width of the column, mixed styles share a line,
 * lists hang their text behind a marker. The result is plain data with its own measures, so the renderer draws exactly what was measured: it breaks
 * the lines itself instead of leaving that to the PDF library, because only then the height of a row is known before a page break is decided.
 */
import type { Block, Run, RichText } from '@marie/richtext';

export type FaceKey = 'regular' | 'bold' | 'italic' | 'boldItalic';

/** What the text breaker needs to know about the fonts. Points in, points out. */
export interface TextMeasurer {
  width(text: string, face: FaceKey, size: number): number;
  /** The distance of the baseline from the top of a line, the part below the baseline and the gap the font asks for between lines. */
  metrics(face: FaceKey, size: number): { readonly ascent: number; readonly descent: number; readonly gap: number };
}

export interface RichTextSizes {
  readonly normal: number;
  readonly small: number;
  readonly large: number;
  /** Added to every line (the renderer's line gap). */
  readonly lineGap: number;
  /** Space above a block that follows another one, and above a list entry that follows another. */
  readonly blockGap: number;
  readonly itemGap: number;
  /** The default colour of text. */
  readonly ink: string;
}

/**
 * The three sizes of a description are steps from the size of the line text: small is 1.5 pt below it, large is 2 pt above it (scaled with the layout's
 * base size like every other size of the page, `scale` = base size / 9).
 */
export function richTextSizes(scale: number, ink: string): RichTextSizes {
  return { normal: 9 * scale, small: 7.5 * scale, large: 11 * scale, lineGap: 1 * scale, blockGap: 3 * scale, itemGap: 1 * scale, ink };
}

export interface LineFragment {
  readonly text: string;
  readonly face: FaceKey;
  readonly size: number;
  readonly color: string;
  readonly underline: boolean;
  /** From the left edge of the text area (the indent of a list is part of it). */
  readonly x: number;
  readonly width: number;
  readonly ascent: number;
}

export interface TextLine {
  /** Space above the line (between blocks and list entries). */
  readonly pre: number;
  /** The height of the line itself (the tallest fragment and the line gap). */
  readonly height: number;
  /** The baseline, from the top of the line. */
  readonly ascent: number;
  readonly fragments: readonly LineFragment[];
  /** A list marker (`•` or `3.`) drawn at `x` from the left edge in the normal size. */
  readonly marker?: { readonly text: string; readonly x: number; readonly size: number };
}

interface Token {
  readonly text: string;
  readonly kind: 'word' | 'space' | 'break';
  readonly face: FaceKey;
  readonly size: number;
  readonly color: string;
  readonly underline: boolean;
}

export const richFaceOf = (run: Run): FaceKey => (run.bold === true ? (run.italic === true ? 'boldItalic' : 'bold') : run.italic === true ? 'italic' : 'regular');

function tokensOf(runs: readonly Run[], sizes: RichTextSizes): Token[] {
  const tokens: Token[] = [];
  for (const run of runs) {
    const style = {
      face: richFaceOf(run),
      size: run.size === 'small' ? sizes.small : run.size === 'large' ? sizes.large : sizes.normal,
      color: run.color ?? sizes.ink,
      underline: run.underline === true,
    };
    for (const part of run.text.split(/(\n|[^\S\n]+)/)) {
      if (part === '') continue;
      tokens.push({ text: part, kind: part === '\n' ? 'break' : /^\s+$/.test(part) ? 'space' : 'word', ...style });
    }
  }
  return tokens;
}

/** Breaks the runs of one paragraph or list entry at `available` points. At least one line is returned (an empty paragraph is one empty line). */
function breakRuns(runs: readonly Run[], available: number, offset: number, sizes: RichTextSizes, measure: TextMeasurer): Omit<TextLine, 'pre' | 'marker'>[] {
  const lines: Omit<TextLine, 'pre' | 'marker'>[] = [];
  let pieces: Array<{ text: string; face: FaceKey; size: number; color: string; underline: boolean; space: boolean }> = [];
  let used = 0;

  const finish = (): void => {
    while (pieces.length > 0 && pieces[pieces.length - 1]?.space === true) pieces.pop();
    // Neighbouring pieces of one style are drawn as one string, and measured as one: the width of the string is what the drawing advances by.
    const merged: typeof pieces = [];
    for (const piece of pieces) {
      const last = merged[merged.length - 1];
      if (last !== undefined && last.face === piece.face && last.size === piece.size && last.color === piece.color && last.underline === piece.underline) last.text += piece.text;
      else merged.push({ ...piece });
    }
    let x = offset;
    let ascent = 0;
    let descent = 0;
    let gap = 0;
    const fragments: LineFragment[] = merged.map((piece) => {
      const m = measure.metrics(piece.face, piece.size);
      ascent = Math.max(ascent, m.ascent);
      descent = Math.max(descent, m.descent);
      gap = Math.max(gap, m.gap);
      const width = measure.width(piece.text, piece.face, piece.size);
      const fragment: LineFragment = { text: piece.text, face: piece.face, size: piece.size, color: piece.color, underline: piece.underline, x, width, ascent: m.ascent };
      x += width;
      return fragment;
    });
    if (fragments.length === 0) {
      const m = measure.metrics('regular', sizes.normal);
      ascent = m.ascent;
      descent = m.descent;
      gap = m.gap;
    }
    lines.push({ height: ascent + descent + gap + sizes.lineGap, ascent, fragments });
    pieces = [];
    used = 0;
  };

  for (const token of tokensOf(runs, sizes)) {
    if (token.kind === 'break') {
      finish();
      continue;
    }
    if (token.kind === 'space') {
      if (pieces.length > 0) {
        pieces.push({ ...token, space: true });
        used += measure.width(token.text, token.face, token.size);
      }
      continue;
    }
    const width = measure.width(token.text, token.face, token.size);
    if (used + width > available && pieces.some((piece) => !piece.space)) finish();
    if (width <= available) {
      pieces.push({ ...token, space: false });
      used += width;
      continue;
    }
    // A word wider than the column is cut where the column ends, one character at a time (never inside a surrogate pair).
    let rest = Array.from(token.text);
    while (rest.length > 0) {
      let count = 0;
      let taken = 0;
      while (count < rest.length) {
        const next = measure.width(rest.slice(0, count + 1).join(''), token.face, token.size);
        if (next > available && count > 0) break;
        taken = next;
        count += 1;
      }
      pieces.push({ ...token, text: rest.slice(0, count).join(''), space: false });
      used += taken;
      rest = rest.slice(count);
      if (rest.length > 0) finish();
    }
  }
  finish();
  return lines;
}

/** The lines of a description in a column `width` points wide. */
export function layoutRichText(text: RichText, width: number, sizes: RichTextSizes, measure: TextMeasurer): TextLine[] {
  const out: TextLine[] = [];
  text.blocks.forEach((block: Block, blockIndex) => {
    const blockGap = blockIndex === 0 ? 0 : sizes.blockGap;
    if (block.type === 'paragraph') {
      breakRuns(block.runs, width, 0, sizes, measure).forEach((line, index) => out.push({ ...line, pre: index === 0 ? blockGap : 0 }));
      return;
    }
    const markers = block.items.map((_, index) => (block.type === 'bulletList' ? '•' : `${index + 1}.`));
    const widest = Math.max(...markers.map((marker) => measure.width(marker, 'regular', sizes.normal)));
    const indent = Math.min(Math.max(widest + 4 * (sizes.normal / 9), 12 * (sizes.normal / 9)), width / 2);
    block.items.forEach((item, itemIndex) => {
      breakRuns(item.runs, Math.max(1, width - indent), indent, sizes, measure).forEach((line, index) =>
        out.push({
          ...line,
          pre: index === 0 ? (itemIndex === 0 ? blockGap : sizes.itemGap) : 0,
          ...(index === 0 && { marker: { text: markers[itemIndex] ?? '•', x: 0, size: sizes.normal } }),
        }),
      );
    });
  });
  return out;
}
