/** Type sizes per block and the information block with a frame of its own (ADR-0050, refinement of 2026-12-15). */
import PDFDocument from 'pdfkit';
import { describe, expect, it, vi } from 'vitest';
import { domesticStandard } from '../samples/invoices.js';
import { toPrintable } from '../samples/printable.js';
import { MARIE_STANDARD_LAYOUT, SIZED_BLOCKS, BLOCK_SIZE_STANDARD_PT, checkLayout, frameOverflows, infoBlockGrows, renderInvoicePdf, type DocumentLayoutV1, type FreeFrame, type LayoutFrame, type LayoutFrameReport } from './index.js';

const invoice = { ...toPrintable(domesticStandard), reference: 'Ihre Bestellung 4711', headerText: 'Vielen Dank für Ihren Auftrag.' };
const options = { createdAt: new Date('2026-12-15T12:00:00Z'), producer: 'MARIE layout test' };
const draw = async (layout: DocumentLayoutV1): Promise<{ report: LayoutFrameReport; bytes: Uint8Array }> => {
  const report: LayoutFrameReport = { frames: [], pageWidthMm: 0, pageHeightMm: 0, pageCount: 0 };
  return { bytes: await renderInvoicePdf(invoice, { ...options, layout, report }), report };
};
const only = (report: LayoutFrameReport, element: string): LayoutFrame => {
  const found = report.frames.find((frame) => frame.element === element);
  if (found === undefined) throw new Error(`no frame ${element}`);
  return found;
};
const sized = (sizes: NonNullable<DocumentLayoutV1['type']['sizes']>, baseSizePt = 9): DocumentLayoutV1 => ({ ...MARIE_STANDARD_LAYOUT, type: { ...MARIE_STANDARD_LAYOUT.type, baseSizePt, sizes } });
const info = (free: FreeFrame | undefined, arrangement?: 'above' | 'beside' | 'spread', captionSizePt?: number): DocumentLayoutV1 => ({ ...MARIE_STANDARD_LAYOUT, infoBlock: { sellerIdsOnce: true, ...(arrangement !== undefined && { arrangement }), ...(captionSizePt !== undefined && { captionSizePt }), ...(free !== undefined && { free }) } });
const same = (a: Uint8Array, b: Uint8Array): boolean => Buffer.from(a).equals(Buffer.from(b));
const context = { requiredSellerStatements: ['name', 'address', 'vatId'] as const, hasLogo: true };
const codes = (layout: unknown, hasLogo = true): string[] => checkLayout(layout, { ...context, hasLogo }).map((problem) => `${problem.severity}:${problem.code}:${problem.path}`);

describe('type sizes per block', () => {
  it('draws the same bytes when every block has the size it has anyway', async () => {
    const same = await draw(sized({ ...BLOCK_SIZE_STANDARD_PT }));
    expect(Buffer.from(same.bytes).equals(Buffer.from((await draw(MARIE_STANDARD_LAYOUT)).bytes))).toBe(true);
  });

  it('changes the block it names, at any base size', async () => {
    const heights = { contact: 'contact', recipient: 'addressField', infoBlock: 'infoBlock', title: 'title', text: 'text', table: 'table', totals: 'totals', payment: 'payment', footer: 'footerColumn', businessName: 'logo' } as const;
    const standard = (await draw(MARIE_STANDARD_LAYOUT)).report;
    for (const [block, element] of Object.entries(heights) as [keyof typeof heights, string][]) {
      const size = BLOCK_SIZE_STANDARD_PT[block] * 1.2;
      const at9 = only((await draw(sized({ [block]: size }))).report, element).heightMm;
      const ratio = at9 / only(standard, element).heightMm;
      // A description of the table wraps earlier in larger type, so the table grows by more.
      if (block === 'table') expect(ratio).toBeGreaterThan(1.15);
      else expect(ratio, block).toBeCloseTo(1.2, 1);
      // The size is the one on paper: another base size does not change the block.
      if (block !== 'text' && block !== 'table') expect(only((await draw(sized({ [block]: size }, 11))).report, element).heightMm, block).toBeCloseTo(at9, 1);
    }
  });

  it('refuses a size out of range and an unknown block', () => {
    expect(codes(sized(Object.fromEntries(SIZED_BLOCKS.map((block) => [block, BLOCK_SIZE_STANDARD_PT[block]]))))).toEqual([]);
    expect(codes(sized({ table: 14 }))).toEqual(['error:value_out_of_range:type.sizes.table']);
    expect(codes(sized({ heading: 9 } as never))).toEqual(['error:unknown_value:type.sizes.heading']);
  });
});

describe('the information block', () => {
  const right: FreeFrame = { anchor: 'right', xMm: 20, yMm: 50, widthMm: 65, maxHeightMm: 45 };

  it('is lower with the captions beside the values', async () => {
    const above = only((await draw(MARIE_STANDARD_LAYOUT)).report, 'infoBlock');
    const beside = only((await draw(info(undefined, 'beside'))).report, 'infoBlock');
    expect(beside).toMatchObject({ xMm: above.xMm, yMm: above.yMm, widthMm: above.widthMm });
    expect(beside.heightMm).toBeLessThan(above.heightMm * 0.75);
  });

  it('has a third arrangement with caption and value on one line, in the size of the values', async () => {
    const above = only((await draw(MARIE_STANDARD_LAYOUT)).report, 'infoBlock');
    const spread = await draw(info(undefined, 'spread'));
    expect(only(spread.report, 'infoBlock')).toMatchObject({ xMm: above.xMm, yMm: above.yMm, widthMm: above.widthMm });
    expect(only(spread.report, 'infoBlock').heightMm).toBeLessThan(above.heightMm * 0.75);
    expect(same(spread.bytes, (await draw(info(undefined, 'beside'))).bytes)).toBe(false);
    expect(same(spread.bytes, (await draw(MARIE_STANDARD_LAYOUT)).bytes)).toBe(false);
    // In a free frame the facts flow as for `beside`, and a larger block size makes the block higher.
    const strip: FreeFrame = { anchor: 'left', xMm: 20, yMm: 92, widthMm: 170, maxHeightMm: 10 };
    expect(only((await draw(info(strip, 'spread'))).report, 'infoBlock')).toMatchObject({ widthMm: 170, heightMm: 10 });
    expect(infoBlockGrows((await draw(info(right, 'spread'))).report)).toBe(false);
    const bigger = await draw({ ...info(undefined, 'spread'), type: { ...MARIE_STANDARD_LAYOUT.type, sizes: { infoBlock: 12 } } });
    expect(only(bigger.report, 'infoBlock').heightMm).toBeGreaterThan(only(spread.report, 'infoBlock').heightMm * 1.25);
    expect(codes(info(undefined, 'spread'))).toEqual([]);
    // Too narrow for both on one line: the value goes below its caption, so the block is higher than lines of one row each.
    const free = (widthMm: number): FreeFrame => ({ anchor: 'right', xMm: 20, yMm: 50, widthMm, maxHeightMm: 36 });
    expect(infoBlockGrows((await draw(info(free(65), 'spread'))).report)).toBe(false);
    expect(infoBlockGrows((await draw(info(free(30), 'spread'))).report)).toBe(true);
  });

  it('gives the small caption a size of its own (above and beside), and a layout without one draws as it did', async () => {
    const standard = await draw(MARIE_STANDARD_LAYOUT);
    expect(same((await draw(info(undefined, undefined))).bytes, standard.bytes)).toBe(true);
    const base = only(standard.report, 'infoBlock').heightMm;
    const large = await draw(info(undefined, 'above', 12));
    const small = await draw(info(undefined, 'above', 6));
    expect(only(large.report, 'infoBlock').heightMm).toBeGreaterThan(base);
    expect(only(small.report, 'infoBlock').heightMm).toBeLessThan(base);
    const beside = only((await draw(info(undefined, 'beside'))).report, 'infoBlock').heightMm;
    expect(only((await draw(info(undefined, 'beside', 12))).report, 'infoBlock').heightMm).toBeGreaterThan(beside);
    expect(same((await draw(info(undefined, 'beside', 6))).bytes, (await draw(info(undefined, 'beside'))).bytes)).toBe(false);
    // In a free frame too; `spread` ignores it.
    const strip: FreeFrame = { anchor: 'left', xMm: 20, yMm: 92, widthMm: 170, maxHeightMm: 10 };
    expect(same((await draw(info(strip, 'above', 12))).bytes, (await draw(info(strip, 'above'))).bytes)).toBe(false);
    expect(same((await draw(info(undefined, 'spread', 12))).bytes, (await draw(info(undefined, 'spread'))).bytes)).toBe(true);
  });

  it('refuses a caption size out of range', () => {
    expect(codes(info(undefined, 'above', 5))).toEqual([]);
    expect(codes(info(undefined, 'above', 14))).toEqual([]);
    expect(codes(info(undefined, 'above', 4.9))).toEqual(['error:value_out_of_range:infoBlock.captionSizePt']);
    expect(codes(info(undefined, 'above', 14.1))).toEqual(['error:value_out_of_range:infoBlock.captionSizePt']);
    expect(codes({ ...MARIE_STANDARD_LAYOUT, infoBlock: { captionSizePt: 'big' } })).toEqual(['error:value_out_of_range:infoBlock.captionSizePt']);
  });

  it('stands in its frame and goes on in further columns when the frame is low and wide', async () => {
    const strip: FreeFrame = { anchor: 'left', xMm: 20, yMm: 92, widthMm: 170, maxHeightMm: 10 };
    const { report } = await draw(info(strip));
    expect(only(report, 'infoBlock')).toMatchObject({ xMm: 20, yMm: 92, widthMm: 170, heightMm: 10 });
    expect(infoBlockGrows(report)).toBe(false);
    // The title stands below the strip.
    expect(only(report, 'title').yMm).toBeGreaterThan(98.5);
    expect(codes(info(strip))).toEqual([]);
  });

  it('grows and leaves nothing out when even the columns do not hold the facts, and moves the title down', async () => {
    const { report } = await draw(info({ ...right, yMm: 90, widthMm: 30, maxHeightMm: 5 }));
    expect(infoBlockGrows(report)).toBe(true);
    expect(frameOverflows(report)).toEqual([]);
    expect(only(report, 'title').yMm).toBeGreaterThan(125);
  });

  it('may not stand in the window, above it or on the logo', () => {
    expect(codes(info(right))).toEqual([]);
    expect(codes(info({ ...right, anchor: 'left', yMm: 60 }))).toEqual(['error:covers_required:infoBlock.free']);
    // Above the window it could grow into it.
    expect(codes({ ...info({ ...right, anchor: 'left', yMm: 2, maxHeightMm: 8 }) })).toEqual(['error:covers_required:infoBlock.free']);
    expect(codes(info({ ...right, yMm: 20, maxHeightMm: 20 }))).toEqual(['error:covers_required:infoBlock.free']);
    expect(codes(info({ ...right, yMm: 140 }))).toEqual(['error:outside_area:infoBlock.free']);
    expect(codes({ ...MARIE_STANDARD_LAYOUT, infoBlock: { arrangement: 'diagonal' } })).toEqual(['error:unknown_value:infoBlock.arrangement']);
  });
});

describe('the information block at the bottom (2026-12-23)', () => {
  const MM = 72 / 25.4;
  type Drawn = { text: string; x: number; top: number; bottom: number };
  /** Where each text of the document is drawn (millimetres), read from the calls of the renderer. */
  const texts = async (layout: DocumentLayoutV1, printed = invoice): Promise<{ drawn: Drawn[]; report: LayoutFrameReport }> => {
    const report: LayoutFrameReport = { frames: [], pageWidthMm: 0, pageHeightMm: 0, pageCount: 0 };
    const drawn: Drawn[] = [];
    const text = PDFDocument.prototype.text;
    const spy = vi.spyOn(PDFDocument.prototype, 'text').mockImplementation(function (this: PDFKit.PDFDocument, ...args: unknown[]) {
      const [value, x, y, o] = args as [string, number, number, PDFKit.Mixins.TextOptions];
      if (typeof x === 'number') drawn.push({ text: value, x: x / MM, top: y / MM, bottom: (y + this.heightOfString(value, o)) / MM });
      return (text as (...all: unknown[]) => PDFKit.PDFDocument).apply(this, args);
    } as never);
    try {
      await renderInvoicePdf(printed, { ...options, layout, report });
    } finally {
      spy.mockRestore();
    }
    return { drawn, report };
  };
  const bottom = (free: FreeFrame | undefined, arrangement?: 'above' | 'beside' | 'spread'): DocumentLayoutV1 => {
    const layout = info(free, arrangement);
    return { ...layout, infoBlock: { ...layout.infoBlock, verticalAlign: 'bottom' } };
  };
  /** The values of the facts of the block: the number first, then the dates and the ids. */
  const values = [invoice.number as string, invoice.buyer.vatId, invoice.seller.vatId, invoice.seller.taxNumber].filter((value): value is string => value !== undefined);
  const facts = (drawn: Drawn[], inside: (entry: Drawn) => boolean): Drawn[] => drawn.filter((entry) => values.includes(entry.text) && inside(entry));
  const lowest = (entries: Drawn[]): number => Math.max(...entries.map((entry) => entry.bottom));
  const highest = (entries: Drawn[]): number => Math.min(...entries.map((entry) => entry.top));
  const right: FreeFrame = { anchor: 'right', xMm: 20, yMm: 50, widthMm: 65, maxHeightMm: 80 };
  const inFrame = (entry: Drawn): boolean => entry.x > 120;

  it('is checked and leaves the bytes alone with top', async () => {
    expect(codes(bottom(undefined))).toEqual([]);
    expect(codes({ ...MARIE_STANDARD_LAYOUT, infoBlock: { verticalAlign: 'top' } })).toEqual([]);
    expect(codes({ ...MARIE_STANDARD_LAYOUT, infoBlock: { verticalAlign: 'middle' } })).toEqual(['error:unknown_value:infoBlock.verticalAlign']);
    expect(same((await draw({ ...MARIE_STANDARD_LAYOUT, infoBlock: { sellerIdsOnce: true, verticalAlign: 'top' } })).bytes, (await draw(MARIE_STANDARD_LAYOUT)).bytes)).toBe(true);
  });

  it('ends at the lower edge of a free frame', async () => {
    const top = await texts(info(right));
    const low = await texts(bottom(right));
    expect(highest(facts(low.drawn, inFrame))).toBeGreaterThan(highest(facts(top.drawn, inFrame)) + 5);
    expect(only(low.report, 'infoBlock')).toMatchObject({ yMm: 50, heightMm: 80 });
    // The frame reaches below the title: the title stays where it stands with `top`, and the facts end just above it.
    const title = only(low.report, 'title').yMm;
    expect(title).toBeCloseTo(only(top.report, 'title').yMm, 5);
    expect(lowest(facts(low.drawn, inFrame))).toBeLessThan(title);
    expect(lowest(facts(low.drawn, inFrame))).toBeGreaterThan(title - 3);
  });

  // Draws 26 pages: over 5 s on a slow CI machine.
  it('never moves what follows the block (the owner, 2026-12-23)', { timeout: 20_000 }, async () => {
    // A frame that ends shortly above the title and is not full: the facts end at its lower edge.
    const short: FreeFrame = { ...right, yMm: 40, maxHeightMm: 57 };
    const top = await texts(info(short, 'spread'));
    const low = await texts(bottom(short, 'spread'));
    expect(lowest(facts(low.drawn, inFrame))).toBeCloseTo(97, 1);
    for (const element of ['title', 'table']) expect(only(low.report, element).yMm).toBeCloseTo(only(top.report, element).yMm, 5);
    // In its place, and with frames that are full, too small, or reach far down.
    for (const free of [undefined, { ...right, maxHeightMm: 10 }, { ...right, yMm: 92, maxHeightMm: 30 }, right]) {
      for (const arrangement of ['above', 'beside', 'spread'] as const) {
        const a = await texts(info(free, arrangement));
        const b = await texts(bottom(free, arrangement));
        expect(only(b.report, 'title').yMm).toBeCloseTo(only(a.report, 'title').yMm, 5);
      }
    }
  });

  it('ends every column at the lower edge', async () => {
    const strip: FreeFrame = { anchor: 'left', xMm: 20, yMm: 92, widthMm: 170, maxHeightMm: 20 };
    const { drawn } = await texts(bottom(strip));
    const entries = facts(drawn, (entry) => entry.top > 90 && entry.top < 113);
    const columns = new Map<number, number>();
    for (const entry of drawn.filter((one) => one.top >= 92 && one.bottom <= 112.01)) columns.set(Math.round(entry.x), Math.max(columns.get(Math.round(entry.x)) ?? 0, entry.bottom));
    expect(entries.length).toBeGreaterThan(1);
    expect(columns.size).toBeGreaterThan(1);
    // All columns end on one line: at the lower edge, or (here, the frame is nearly full) just above the title, which does not move.
    const ends = [...columns.values()];
    for (const end of ends) expect(end).toBeCloseTo(ends[0] as number, 1);
    expect(ends[0]).toBeGreaterThan(111);
    expect(ends[0]).toBeLessThanOrEqual(112.01);
  });

  it('grows upwards when it does not fit, but not into the address field or off the page', async () => {
    const low: FreeFrame = { anchor: 'right', xMm: 20, yMm: 140, widthMm: 30, maxHeightMm: 5 };
    const up = await texts(bottom(low));
    expect(infoBlockGrows(up.report)).toBe(true);
    expect(lowest(facts(up.drawn, (entry) => entry.x > 150))).toBeCloseTo(145, 1);
    expect(highest(facts(up.drawn, (entry) => entry.x > 150))).toBeLessThan(140);
    // Below the window (20 to 105 mm from the left): it stops at the lower edge of the address field (90 mm) and grows down from there.
    const under = await texts(bottom({ anchor: 'left', xMm: 30, yMm: 92, widthMm: 30, maxHeightMm: 5 }));
    const inBlock = under.drawn.filter((entry) => Math.abs(entry.x - 30) < 0.01 && entry.top >= 89.9 && entry.top < 140);
    expect(highest(inBlock)).toBeCloseTo(90, 1);
    expect(lowest(facts(inBlock, () => true))).toBeGreaterThan(97);
    // Above the window: it stops at the top of the page.
    const high = await texts(bottom({ anchor: 'right', xMm: 20, yMm: 5, widthMm: 30, maxHeightMm: 5 }));
    expect(high.drawn.some((entry) => Math.abs(entry.top) < 0.01)).toBe(true);
    expect(Math.min(...high.drawn.map((entry) => entry.top))).toBeGreaterThanOrEqual(-0.01);
  });

  it('ends at the lower edge of the address field in its place when there is room, else starts as with top', async () => {
    // The standard arrangement of a full set of facts is higher than the room: nothing moves.
    const tall = only((await draw(MARIE_STANDARD_LAYOUT)).report, 'infoBlock');
    expect(only((await draw(bottom(undefined))).report, 'infoBlock')).toEqual(tall);
    const above = only((await draw(info(undefined, 'spread'))).report, 'infoBlock');
    const low = await texts(bottom(undefined, 'spread'));
    const box = only(low.report, 'infoBlock');
    expect(box.yMm + box.heightMm).toBeCloseTo(90, 1);
    expect(box.yMm).toBeGreaterThan(above.yMm + 2);
    expect(box.heightMm).toBeCloseTo(above.heightMm, 1);
    expect(lowest(facts(low.drawn, (entry) => entry.x > 119 && entry.top < 100))).toBeCloseTo(90, 0);
    expect(only(low.report, 'title').yMm).toBeGreaterThanOrEqual(98.5);
  });
});
