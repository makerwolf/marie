/** Type sizes per block and the information block with a frame of its own (ADR-0050, refinement of 2026-12-15). */
import { describe, expect, it } from 'vitest';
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
