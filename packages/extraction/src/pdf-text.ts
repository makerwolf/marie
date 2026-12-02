import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

interface PositionedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

/** Text lines of all pages, top to bottom, left to right. */
export async function extractTextLines(bytes: Uint8Array): Promise<string[]> {
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise.catch(async (error: unknown) => {
    await task.destroy().catch(() => undefined);
    throw error;
  });
  const lines: string[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const items: PositionedText[] = [];
      for (const item of content.items) {
        if (!('str' in item) || item.str.trim() === '') continue;
        const transform = item.transform as number[];
        items.push({ text: item.str, x: transform[4] ?? 0, y: transform[5] ?? 0 });
      }
      items.sort((a, b) => b.y - a.y || a.x - b.x);
      let current: PositionedText[] = [];
      const flush = (): void => {
        if (current.length > 0) lines.push(current.sort((a, b) => a.x - b.x).map((i) => i.text.trim()).join('  '));
        current = [];
      };
      for (const item of items) {
        const first = current[0];
        if (first !== undefined && Math.abs(first.y - item.y) > 2) flush();
        current.push(item);
      }
      flush();
    }
  } finally {
    await task.destroy();
  }
  return lines;
}
