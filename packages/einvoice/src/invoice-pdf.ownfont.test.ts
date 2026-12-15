/** Own fonts and the glyph fallback in the renderer (ADR-0050 slice 6). The "own" fonts are the shipped TTFs read as bytes. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { RichText } from '@marie/richtext';
import { describe, expect, it } from 'vitest';
import { domesticStandard } from '../samples/invoices.js';
import { toPrintable } from '../samples/printable.js';
import { LAYOUT_FONTS, MARIE_STANDARD_LAYOUT, checkLayout, renderInvoicePdf, type DocumentLayoutV1, type LayoutFrameReport, type OwnFontFiles } from './index.js';

const options = { createdAt: new Date('2026-11-25T12:00:00Z'), producer: 'MARIE layout test' };
const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const bytesOf = (path: string): Uint8Array => new Uint8Array(readFileSync(path));
const invoice = toPrintable(domesticStandard);
const OWN = 'own:0190a7e0-0000-7000-8000-000000000001';
const own = (layout: DocumentLayoutV1 = MARIE_STANDARD_LAYOUT, ref: string = OWN): DocumentLayoutV1 => ({ ...layout, type: { ...layout.type, baseFont: ref as 'inter' } });
const lora: OwnFontFiles = { [OWN]: { regular: bytesOf(LAYOUT_FONTS.lora.files.regular), bold: bytesOf(LAYOUT_FONTS.lora.files.bold) } };
const loraRegularOnly: OwnFontFiles = { [OWN]: { regular: bytesOf(LAYOUT_FONTS.lora.files.regular) } };
const draw = (printable: typeof invoice, layout: DocumentLayoutV1, ownFonts?: OwnFontFiles) => renderInvoicePdf(printable, { ...options, layout, ...(ownFonts !== undefined && { ownFonts }) });
/** The names of the embedded fonts, without their subset tag. */
const fontNames = (bytes: Uint8Array): string[] => [...new Set([...Buffer.from(bytes).toString('latin1').matchAll(/\/FontName \/[A-Z]{6}\+([A-Za-z0-9-]+)/g)].map((match) => match[1] as string))].sort();

describe('an own font', () => {
  it('is drawn from its bytes, differs from Inter and gives the same bytes again', async () => {
    const inter = await draw(invoice, MARIE_STANDARD_LAYOUT);
    const first = await draw(invoice, own(), lora);
    const again = await draw(invoice, own(), lora);
    expect(hash(first)).toBe(hash(again));
    expect(hash(first)).not.toBe(hash(inter));
    expect(fontNames(first)).toEqual(['Lora-Bold', 'Lora-Regular']);
    // the same bytes under a shipped id give the same page (the font is the file, not the name)
    const shipped = await draw(invoice, { ...MARIE_STANDARD_LAYOUT, type: { ...MARIE_STANDARD_LAYOUT.type, baseFont: 'lora' } });
    expect(hash(first)).toBe(hash(shipped));
  });

  it('draws a missing bold style with the regular file of the same font, and a heading font from its bold file', async () => {
    const regularOnly = await draw(invoice, own(), loraRegularOnly);
    expect(fontNames(regularOnly)).toEqual(['Lora-Regular']);
    const withBold = await draw(invoice, own(), lora);
    expect(hash(regularOnly)).not.toBe(hash(withBold));
    const heading = await draw(invoice, { ...own(), type: { ...own().type, headingFont: 'source-serif-4' } }, lora);
    expect(fontNames(heading)).toEqual(expect.arrayContaining(['Lora-Bold', 'SourceSerif4-Bold']));
  });

  it('is drawn in Inter when its files are not given (a caller that only needs the geometry)', async () => {
    const missing = await draw(invoice, own());
    expect(hash(missing)).toBe(hash(await draw(invoice, MARIE_STANDARD_LAYOUT)));
  });
});

describe('a text run with a character the font lacks', () => {
  // IBM Plex Sans Condensed has no Greek; Inter has.
  const condensed: DocumentLayoutV1 = { ...MARIE_STANDARD_LAYOUT, type: { ...MARIE_STANDARD_LAYOUT.type, baseFont: 'ibm-plex-sans-condensed' } };
  const greek = { ...invoice, seller: { ...invoice.seller, name: 'Ωmega Αθήνα Beratung' } };

  it('is drawn whole in Inter and the page still renders', async () => {
    const plain = await draw(invoice, condensed);
    expect(fontNames(plain)).toEqual(['IBMPlexSansCond-Bold', 'IBMPlexSansCond-Regular']);
    const mixed = await draw(greek, condensed);
    expect(fontNames(mixed)).toEqual(expect.arrayContaining(['IBMPlexSansCond-Regular', 'Inter-Bold']));
    expect(hash(mixed)).toBe(hash(await draw(greek, condensed)));
  });

  it('applies to an own font and to a run of a free text in the footer', async () => {
    const plexOnly: OwnFontFiles = { [OWN]: { regular: bytesOf(LAYOUT_FONTS['ibm-plex-sans-condensed'].files.regular), bold: bytesOf(LAYOUT_FONTS['ibm-plex-sans-condensed'].files.bold) } };
    const layout = own({ ...MARIE_STANDARD_LAYOUT, footer: { ...MARIE_STANDARD_LAYOUT.footer, columns: [[{ text: 'Ελληνικά Ωμέγα' }], MARIE_STANDARD_LAYOUT.footer.columns[1] ?? []] } });
    const mixed = await draw(invoice, layout, plexOnly);
    expect(fontNames(mixed)).toEqual(expect.arrayContaining(['IBMPlexSansCond-Regular', 'Inter-Regular']));
    const without = await draw(invoice, own(), plexOnly);
    expect(fontNames(without)).not.toContain('Inter-Regular');
  });

  it('changes nothing for the built-in look, which has Inter and no fallback', async () => {
    const standard = await draw(greek, MARIE_STANDARD_LAYOUT);
    expect(fontNames(standard)).toEqual(['Inter-Bold', 'Inter-Regular']);
  });
});

describe('the check of a layout with an own font', () => {
  const ownFonts = { [OWN]: { styles: ['regular', 'bold'] as const }, 'own:other': { styles: ['regular'] as const } };
  const context = { requiredSellerStatements: [], hasLogo: true, ownFonts } as const;

  it('knows the own fonts it is given and refuses an unknown or deleted one', () => {
    expect(checkLayout(own(), context)).toEqual([]);
    expect(checkLayout(own(MARIE_STANDARD_LAYOUT, 'own:missing'), context)).toEqual([{ severity: 'error', code: 'unknown_value', path: 'type.baseFont' }]);
    expect(checkLayout(own(), { ...context, ownFonts: undefined })).toEqual([{ severity: 'error', code: 'unknown_value', path: 'type.baseFont' }]);
    expect(checkLayout({ ...own(), type: { ...own().type, headingFont: 'own:missing' } }, context)).toEqual([{ severity: 'error', code: 'unknown_value', path: 'type.headingFont' }]);
  });

  it('warns that a font without a bold file draws headings and totals in its regular file', () => {
    expect(checkLayout(own(MARIE_STANDARD_LAYOUT, 'own:other'), context)).toEqual([{ severity: 'warning', code: 'font_style_missing', path: 'type.baseFont', subject: 'bold' }]);
    expect(checkLayout({ ...own(), type: { ...own().type, headingFont: 'own:other' } }, context)).toEqual([{ severity: 'warning', code: 'font_style_missing', path: 'type.headingFont', subject: 'bold' }]);
  });
});

describe('the formatted description of a line (ADR-0054) with the fonts of a layout', () => {
  const withDescription = (richDescription: RichText): typeof invoice => ({ ...invoice, lines: invoice.lines.map((line, index) => (index === 0 ? { ...line, name: 'Beratung', description: 'Beratung', richDescription } : line)) });
  const styled = (word: string): RichText => ({ blocks: [{ type: 'paragraph', runs: [{ text: `${word} ` }, { text: 'kursiv', italic: true }, { text: ' beides', bold: true, italic: true }] }] });
  const lfiles = LAYOUT_FONTS.lora.files;
  const loraAll: OwnFontFiles = { [OWN]: { regular: bytesOf(lfiles.regular), bold: bytesOf(lfiles.bold), italic: bytesOf(lfiles.italic), boldItalic: bytesOf(lfiles.boldItalic) } };

  it('draws the italic files of an own font, and its upright ones where it has no italic', async () => {
    expect(fontNames(await draw(withDescription(styled('Text')), own(), loraAll))).toEqual(['Lora-Bold', 'Lora-BoldItalic', 'Lora-Italic', 'Lora-Regular']);
    expect(fontNames(await draw(withDescription(styled('Text')), own(), lora))).toEqual(['Lora-Bold', 'Lora-Regular']);
  });

  it('sets a description with a character the font lacks in Inter as a whole', async () => {
    const names = fontNames(await draw(withDescription(styled('Αθήνα')), own(), loraAll));
    expect(names).toEqual(expect.arrayContaining(['Inter-Regular', 'Inter-Italic', 'Inter-BoldItalic']));
    expect(names).not.toContain('Lora-Italic');
  });

  it('follows the type size of the table', async () => {
    const long: RichText = { blocks: Array.from({ length: 6 }, (_, index) => ({ type: 'paragraph' as const, runs: [{ text: `Absatz ${index}` }] })) };
    const heightAt = async (table: number): Promise<number> => {
      const report: LayoutFrameReport = { frames: [], pageWidthMm: 0, pageHeightMm: 0, pageCount: 0 };
      // One line only: the other lines wrap earlier in larger type, which would grow the table by more.
      const printable = withDescription(long);
      await renderInvoicePdf({ ...printable, lines: printable.lines.slice(0, 1) }, { ...options, report, layout: { ...MARIE_STANDARD_LAYOUT, type: { ...MARIE_STANDARD_LAYOUT.type, sizes: { table } } } });
      return report.frames.find((frame) => frame.element === 'table')?.heightMm ?? 0;
    };
    expect((await heightAt(11)) / (await heightAt(9))).toBeCloseTo(11 / 9, 1);
  });
});
