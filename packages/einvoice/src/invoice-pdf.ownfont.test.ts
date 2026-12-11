/** Own fonts and the glyph fallback in the renderer (ADR-0050 slice 6). The "own" fonts are the shipped TTFs read as bytes. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { domesticStandard } from '../samples/invoices.js';
import { toPrintable } from '../samples/printable.js';
import { LAYOUT_FONTS, MARIE_STANDARD_LAYOUT, checkLayout, renderInvoicePdf, type DocumentLayoutV1, type OwnFontFiles } from './index.js';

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
