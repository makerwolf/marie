/**
 * Text layout of a digital PDF: the positioned text items of pdfjs grouped
 * into lines, as input for the role check (roles.ts).
 *
 * Heuristics (kept simple on purpose; see the notes, "Confidence v2"):
 *  - Items belong to the same line when their vertical extents
 *    [baseline, baseline + height] overlap by at least half of the smaller
 *    height. Lines are ordered top to bottom, items left to right.
 *  - Neighbouring items on a line whose gap is below `MERGE_GAP` times the line
 *    height (about a third of a space) are joined without a gap, otherwise with
 *    one space; so a label split into two items ("Rechnungs", "datum") reads as one word.
 *  - The line text joins its segments (runs of merged items) with two spaces.
 *    The x position of every character is interpolated linearly inside its
 *    segment (exact for monospaced text, a few points off for proportional text);
 *    it is used only for distances and column overlap, never for matching.
 */
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export interface TextItem {
  readonly str: string;
  /** Left edge and baseline, PDF points (y grows upwards). */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface LayoutLine {
  readonly page: number;
  /** Baseline of the line (mean of its items). */
  readonly y: number;
  /** Largest item height on the line, in points. */
  readonly height: number;
  readonly text: string;
  /** x of the left edge of each character, plus the right end of the text as last element (length = text.length + 1). */
  readonly xs: readonly number[];
}

export const MERGE_GAP = 0.35;
export const DEFAULT_MAX_LAYOUT_PAGES = 20;
const LINE_OVERLAP = 0.5;
const SEGMENT_SEPARATOR = '  ';

interface Segment {
  text: string;
  x0: number;
  x1: number;
}

/** Pure: items of one page to lines, top to bottom. Exported for tests. */
export function buildLines(items: readonly TextItem[], page = 1): LayoutLine[] {
  const usable = items.filter((i) => i.str.trim() !== '').map((i) => ({ ...i, height: i.height > 0 ? i.height : 10 }));
  usable.sort((a, b) => b.y + b.height - (a.y + a.height) || a.x - b.x);
  type Group = { bottom: number; top: number; items: TextItem[] };
  // Items arrive sorted descending by top edge (y + height). Any group whose bottom edge is
  // at or above the current item's top cannot overlap this item or any later item, so we move
  // finished groups out of the active window to keep scanning O(1) amortized per item.
  let active: Group[] = [];
  const finished: Group[] = [];
  for (const item of usable) {
    const bottom = item.y;
    const top = item.y + item.height;
    let target: Group | undefined;
    if (active.length > 0) {
      const nextActive: Group[] = [];
      for (const group of active) {
        if (group.bottom >= top) {
          finished.push(group);
          continue;
        }
        nextActive.push(group);
        if (target === undefined) {
          const overlap = Math.min(top, group.top) - Math.max(bottom, group.bottom);
          if (overlap >= LINE_OVERLAP * Math.min(item.height, group.top - group.bottom)) {
            target = group;
          }
        }
      }
      active = nextActive;
    }
    if (target === undefined) active.push({ bottom, top, items: [item] });
    else {
      target.items.push(item);
      target.bottom = Math.min(target.bottom, bottom);
      target.top = Math.max(target.top, top);
    }
  }
  const groups = [...finished, ...active];
  groups.sort((a, b) => b.top - a.top);
  return groups.map((group) => toLine(group.items, page));
}

function toLine(items: TextItem[], page: number): LayoutLine {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  const height = Math.max(...sorted.map((i) => i.height));
  const segments: Segment[] = [];
  for (const item of sorted) {
    const text = item.str.replace(/\s+/g, ' ');
    const last = segments[segments.length - 1];
    if (last !== undefined && item.x - last.x1 < MERGE_GAP * height) {
      const gap = item.x - last.x1;
      const glue = last.text.endsWith(' ') || text.startsWith(' ') || gap < 0.1 * height ? '' : ' ';
      last.text += glue + text;
      last.x1 = Math.max(last.x1, item.x + item.width);
    } else segments.push({ text, x0: item.x, x1: item.x + item.width });
  }
  const chunks: string[] = [];
  const xs: number[] = [];
  segments.forEach((segment, index) => {
    if (index > 0) {
      const previous = segments[index - 1] as Segment;
      chunks.push(SEGMENT_SEPARATOR);
      for (let i = 0; i < SEGMENT_SEPARATOR.length; i++) {
        xs.push(previous.x1 + ((segment.x0 - previous.x1) * i) / SEGMENT_SEPARATOR.length);
      }
    }
    const n = segment.text.length;
    chunks.push(segment.text);
    for (let i = 0; i < n; i++) {
      xs.push(segment.x0 + ((segment.x1 - segment.x0) * i) / n);
    }
  });
  const last = segments[segments.length - 1] as Segment;
  xs.push(last.x1);
  return { page, y: sorted.reduce((s, i) => s + i.y, 0) / sorted.length, height, text: chunks.join(''), xs };
}

/** Extract positioned TextItems from pdfjs getTextContent().items. */
export function layoutItemsFromContent(rawItems: readonly unknown[]): TextItem[] {
  const items: TextItem[] = [];
  for (const item of rawItems) {
    if (item === null || typeof item !== 'object' || !('str' in item) || !('transform' in item)) continue;
    const raw = item as { str: unknown; transform: number[]; width?: number; height?: number };
    if (typeof raw.str !== 'string') continue;
    items.push({ str: raw.str, x: raw.transform[4] ?? 0, y: raw.transform[5] ?? 0, width: raw.width ?? 0, height: raw.height ?? 0 });
  }
  return items;
}

/** Layout lines of up to `maxPages` pages (default 20). Throws if the PDF cannot be read. */
export async function extractLayout(bytes: Uint8Array, options?: { readonly maxPages?: number }): Promise<LayoutLine[]> {
  const maxPages = Math.max(1, options?.maxPages ?? DEFAULT_MAX_LAYOUT_PAGES);
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise.catch(async (error: unknown) => {
    await task.destroy().catch(() => undefined);
    throw error;
  });
  const lines: LayoutLine[] = [];
  try {
    const count = Math.min(pdf.numPages, maxPages);
    for (let pageNumber = 1; pageNumber <= count; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        lines.push(...buildLines(layoutItemsFromContent(content.items), pageNumber));
      } finally {
        page.cleanup();
      }
    }
  } finally {
    await task.destroy();
  }
  return lines;
}

/**
 * Layout lines for plain strings (tests, fixtures): line i sits at the top left with a
 * pitch of 14 pt, characters are 5 pt wide, and runs separated by two or more spaces
 * become separate text items at their column position.
 */
export function layoutFromStrings(lines: readonly string[], page = 1): LayoutLine[] {
  const items: TextItem[] = [];
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/\S(?:.*?\S)?(?=\s{2,}|\s*$)/g)) items.push({ str: m[0], x: 50 + 5 * m.index, y: 800 - 14 * i, width: 5 * m[0].length, height: 10 });
  });
  return buildLines(items, page);
}
