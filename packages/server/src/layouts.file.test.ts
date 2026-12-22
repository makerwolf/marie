/**
 * A layout as a file to pass on (ADR-0050 slice 6): `layout.export` and `layout.import` in memory with the real renderer. Two environments stand for two
 * organizations (or two installations): the file is all that passes between them.
 */
import { readFileSync } from 'node:fs';
import { LAYOUT_FONTS, MARIE_STANDARD_LAYOUT, type DocumentLayout } from '@marie/einvoice';
import { encodeBase64, sha256Hex } from '@marie/files';
import { sampleCmykJpeg, sampleImagePng } from '@marie/files/testing';
import type { InvoiceRenderer, RenderInput } from '@marie/invoicing';
import { beforeEach, describe, expect, it } from 'vitest';
import { einvoiceRenderer } from './commands.js';
import { PROFILE, ORG, austria, refused, run, setup, user, type Env } from './invoicing-setup.js';

type Summary = { id: string | null; name: string; versionNo: number | null; isStandard: boolean; logoFileId: string | null; letterPaperFileId: string | null; letterPaperFollowingFileId: string | null; extraImageFileIds: Record<string, string> };
type Imported = { created: boolean; layout: Summary | null; replacedFonts: string[]; problems: Array<{ severity: string; code: string; path: string; subject?: string }> };
type ExportedFile = { format: string; formatVersion: number; name: string; layout: DocumentLayout & { type: { baseFont: string; headingFont?: string } }; files: Record<string, any>; fonts: Record<string, { name: string; styles: string[] }> };

const textExtra = { id: 'slogan', area: 'letterhead', anchor: 'left', xMm: 82, yMm: 3, widthMm: 40, maxHeightMm: 8, kind: 'text', text: 'Beratung mit Handschlag', size: 'normal', bold: false, color: 'text', align: 'left' };
const imageExtra = { id: 'seal', area: 'bodyEnd', place: 'right', widthMm: 50, maxHeightMm: 30, spaceAboveMm: 8, kind: 'image' };

async function prepare(env: Env): Promise<void> {
  await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
  await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
  await run(env, 'organization_profile.set', PROFILE);
}

const encodeFile = (file: unknown): string => encodeBase64(new TextEncoder().encode(JSON.stringify(file)));
const decodeFile = (base64: string): ExportedFile => JSON.parse(Buffer.from(base64, 'base64').toString('utf8')) as ExportedFile;
const embedded = (bytes: Uint8Array, mimeType = 'image/png') => ({ mimeType, contentBase64: encodeBase64(bytes), sha256: sha256Hex(bytes) });

describe('a layout as a file (in memory, real renderer)', () => {
  let a: Env;
  let b: Env;
  let seenB: RenderInput[];
  const spy: InvoiceRenderer = { render: async (input) => (seenB.push(input), einvoiceRenderer.render(input)) };
  const store = async (env: Env, bytes: Uint8Array, purpose = 'logo', fileName = 'image.png') => (await run(env, 'organization_logo.store', { fileName, contentBase64: encodeBase64(bytes), purpose }))['fileId'] as string;
  const loraRegular = readFileSync(LAYOUT_FONTS.lora.files.regular);
  const loraBold = readFileSync(LAYOUT_FONTS.lora.files.bold);
  const ownFont = async (env: Env, name: string): Promise<string> =>
    (await run(env, 'font.create', { name, regularFileId: await store(env, loraRegular, 'font', 'r.ttf'), boldFileId: await store(env, loraBold, 'font', 'b.ttf'), licenceConfirmed: true }))['id'] as string;
  const layoutOf = (over: object = {}): DocumentLayout => ({ ...MARIE_STANDARD_LAYOUT, extras: [textExtra, imageExtra], ...over }) as DocumentLayout;
  const logoBytes = sampleImagePng(60, 30, 0x44);
  const sealBytes = sampleImagePng(80, 40, 0x66);
  const paperBytes = sampleImagePng(210, 297, 0xee);

  /** A rich layout in A: logo, letter paper (two images), an image extra and an own font as base font. */
  const richLayout = async (name = 'Reich'): Promise<{ id: string; fontId: string; layout: DocumentLayout }> => {
    const fontId = await ownFont(a, 'Hausschrift');
    const own = (await run(a, 'layout.create', { name })) as Summary;
    const layout = layoutOf({
      type: { ...MARIE_STANDARD_LAYOUT.type, baseFont: `own:${fontId}`, headingFont: 'lora' },
      letterPaper: { followingPages: 'own', statesSeller: true },
    });
    await run(a, 'layout.update', {
      id: own.id,
      layout,
      logoFileId: await store(a, logoBytes),
      letterPaperFileId: await store(a, paperBytes, 'letter_paper'),
      letterPaperFollowingFileId: await store(a, sampleImagePng(210, 297, 0xdd), 'letter_paper'),
      extraImageFileIds: { seal: await store(a, sealBytes) },
      expectedVersion: 1,
    });
    return { id: own.id as string, fontId, layout };
  };
  const exported = async (env: Env, id: string) => (await run(env, 'layout.export', { id })) as { fileName: string; contentBase64: string };
  const imported = async (env: Env, contentBase64: string, name?: string) => (await run(env, 'layout.import', { contentBase64, ...(name !== undefined && { name }) })) as Imported;
  const names = async (env: Env) => ((await run(env, 'layout.list', {}))['layouts'] as Summary[]).map((layout) => layout.name);

  beforeEach(async () => {
    a = setup();
    seenB = [];
    b = setup({ renderer: spy });
    await prepare(a);
    await prepare(b);
  });

  it('exports and imports a layout with its images into another organization; own font not in the file, replaced by Inter', async () => {
    const { id, fontId, layout } = await richLayout();
    const file = await exported(a, id);
    expect(file.fileName).toBe('Reich.marie-layout.json');
    const content = decodeFile(file.contentBase64);
    expect(content).toMatchObject({ format: 'marie-layout', formatVersion: 1, name: 'Reich' });
    // the own font is named, not carried
    expect(content.layout.type.baseFont).toBe('font:Hausschrift');
    expect(content.fonts).toEqual({ 'font:Hausschrift': { name: 'Hausschrift', styles: ['regular', 'bold'] } });
    expect(file.contentBase64.length).toBeLessThan(2_000_000);
    expect(JSON.stringify(content)).not.toContain(Buffer.from(loraRegular).toString('base64').slice(2000, 2200));
    // no data of the organization
    const text = Buffer.from(file.contentBase64, 'base64').toString('utf8');
    for (const secret of [ORG, id, fontId, PROFILE.legalName, PROFILE.iban, PROFILE.vatId]) expect(text).not.toContain(secret);

    const result = await imported(b, file.contentBase64);
    expect(result).toMatchObject({ created: true, replacedFonts: ['Hausschrift'], layout: { name: 'Reich', versionNo: 1, isStandard: false } });
    const made = await run(b, 'layout.get', { id: result.layout?.id });
    expect(made['layout']).toEqual({ ...layout, type: { baseSizePt: layout.type.baseSizePt, accentColor: layout.type.accentColor, baseFont: 'inter', headingFont: 'lora', nameBold: true } });
    expect(made['versions']).toHaveLength(1);

    // the same image bytes, and a preview that renders
    const preview = await run(b, 'layout.preview', { layout: made['layout'], logoFileId: made['logoFileId'], letterPaperFileId: made['letterPaperFileId'], letterPaperFollowingFileId: made['letterPaperFollowingFileId'], extraImageFileIds: made['extraImageFileIds'] });
    expect(preview['contentBase64']).not.toBeNull();
    expect(Buffer.from(seenB.at(-1)?.logo?.bytes ?? []).equals(Buffer.from(logoBytes))).toBe(true);
    expect(Buffer.from(seenB.at(-1)?.letterPaper?.bytes ?? []).equals(Buffer.from(paperBytes))).toBe(true);
    expect(Buffer.from(seenB.at(-1)?.extraImages?.['seal']?.bytes ?? []).equals(Buffer.from(sealBytes))).toBe(true);
    // never the standard
    expect(((await run(b, 'layout.list', {}))['layouts'] as Summary[]).filter((layoutEntry) => layoutEntry.isStandard).map((layoutEntry) => layoutEntry.name)).toEqual(['MARIE Standard']);
  });

  it('gives the same layout data back without an own font, and uses an own font of the same name', async () => {
    const plain = (await run(a, 'layout.create', { name: 'Schlicht' })) as Summary;
    await run(a, 'layout.update', { id: plain.id, layout: layoutOf({ extras: [textExtra] }), expectedVersion: 1 });
    const made = await imported(b, (await exported(a, plain.id as string)).contentBase64);
    expect(made).toMatchObject({ created: true, replacedFonts: [], problems: [] });
    expect((await run(b, 'layout.get', { id: made.layout?.id }))['layout']).toEqual((await run(a, 'layout.get', { id: plain.id }))['layout']);

    const { id } = await richLayout();
    const fontInB = await ownFont(b, 'Hausschrift');
    const second = await imported(b, (await exported(a, id)).contentBase64);
    expect(second).toMatchObject({ created: true, replacedFonts: [] });
    expect(((await run(b, 'layout.get', { id: second.layout?.id }))['layout'] as ExportedFile['layout']).type.baseFont).toBe(`own:${fontInB}`);
    // a font of another name does not match; deleted fonts are not used
    const other = await run(b, 'font.list', {});
    expect(other['fonts']).toHaveLength(1);
  });

  it('removes a replaced heading font so that headings follow the base font', async () => {
    const fontId = await ownFont(a, 'Titelschrift');
    const own = (await run(a, 'layout.create', { name: 'Titel' })) as Summary;
    await run(a, 'layout.update', { id: own.id, layout: layoutOf({ extras: [], type: { ...MARIE_STANDARD_LAYOUT.type, baseFont: 'lora', headingFont: `own:${fontId}` } }), expectedVersion: 1 });
    const result = await imported(b, (await exported(a, own.id as string)).contentBase64);
    expect(result.replacedFonts).toEqual(['Titelschrift']);
    const type = ((await run(b, 'layout.get', { id: result.layout?.id }))['layout'] as ExportedFile['layout']).type;
    expect(type.baseFont).toBe('lora');
    expect(type.headingFont).toBeUndefined();
  });

  it('exports the built-in layout with the logo of the profile, and nothing of the profile otherwise', async () => {
    await run(a, 'organization_profile.set', { ...PROFILE, logoFileId: await store(a, logoBytes) });
    const file = await exported(a, 'marie_standard');
    expect(file.fileName).toBe('MARIE Standard.marie-layout.json');
    const content = decodeFile(file.contentBase64);
    expect(content.files['logo'].sha256).toBe(sha256Hex(logoBytes));
    expect(content.layout).toEqual(MARIE_STANDARD_LAYOUT);
    // imported where "MARIE Standard" is taken by the built-in layout: another name
    expect((await imported(b, file.contentBase64)).layout?.name).toBe('MARIE Standard (2)');
  });

  it('makes a unique name: the given one, or the name in the file with (2), (3) ...', async () => {
    const plain = (await run(a, 'layout.create', { name: 'Doppelt' })) as Summary;
    const file = (await exported(a, plain.id as string)).contentBase64;
    expect((await imported(b, file)).layout?.name).toBe('Doppelt');
    expect((await imported(b, file)).layout?.name).toBe('Doppelt (2)');
    expect((await imported(b, file)).layout?.name).toBe('Doppelt (3)');
    expect((await imported(b, file, 'doppelt')).layout?.name).toBe('doppelt (4)');
    expect((await imported(b, file, 'Eigener Name')).layout?.name).toBe('Eigener Name');
    expect(await names(b)).toEqual(['MARIE Standard', 'Doppelt', 'Doppelt (2)', 'Doppelt (3)', 'Eigener Name', 'doppelt (4)']);
  });

  describe('a refused file', () => {
    let put: number;
    let file: ExportedFile;
    beforeEach(async () => {
      put = 0;
      const original = b.files.put.bind(b.files);
      b.files.put = async (...args: Parameters<typeof original>) => (put += 1, original(...args));
      const { id } = await richLayout();
      file = decodeFile((await exported(a, id)).contentBase64);
    });
    const code = async (content: unknown) => ((await refused(b, 'layout.import', { contentBase64: typeof content === 'string' ? content : encodeFile(content) })) as { code?: string }).code;

    it('refuses a wrong format, a wrong version, broken JSON and a wrong shape', async () => {
      expect(await code({ ...file, format: 'something-else' })).toBe('layout_file_unsupported');
      expect(await code({ ...file, formatVersion: 2 })).toBe('layout_file_unsupported');
      expect(await code(encodeBase64(Buffer.from('{ not json')))).toBe('layout_file_invalid');
      expect(await code(encodeBase64(Buffer.from('[1,2]')))).toBe('layout_file_invalid');
      expect(await code({ ...file, files: { ...file.files, logo: { ...file.files['logo'], extra: 1 } } })).toBe('layout_file_invalid');
      expect(await code({ ...file, organizationId: ORG })).toBe('layout_file_invalid');
      const { layout: _layout, ...without } = file;
      expect(await code(without)).toBe('layout_file_invalid');
      expect(put).toBe(0);
      expect(await names(b)).toEqual(['MARIE Standard']);
    });

    it('refuses an image whose checksum differs, that is no image, or that is too large', async () => {
      expect(await code({ ...file, files: { ...file.files, logo: { ...file.files['logo'], sha256: 'f'.repeat(64) } } })).toBe('layout_file_invalid');
      // a "PNG" by its stated type that is none by content
      expect(await code({ ...file, files: { ...file.files, logo: embedded(Buffer.from('this is not an image'), 'image/png') } })).toBe('unsupported_file_type');
      // a CMYK JPEG is refused as in an upload
      expect(await code({ ...file, files: { ...file.files, logo: embedded(sampleCmykJpeg(), 'image/jpeg') } })).toBe('unsupported_logo');
      // larger than a logo may be
      expect(await code({ ...file, files: { ...file.files, logo: embedded(Buffer.concat([sampleImagePng(), Buffer.alloc(1024 * 1024 + 1)])) } })).toBe('file_too_large');
      // a letter paper with too many pixels
      expect(await code({ ...file, files: { ...file.files, letterPaper: embedded(sampleImagePng(6000, 5000)) } })).toBe('letter_paper_too_large');
      // an image in a file of an extra
      expect(await code({ ...file, files: { ...file.files, extraImages: { seal: embedded(Buffer.from('GIF89a')) } } })).toBe('unsupported_file_type');
      expect(put).toBe(0);
      expect(await names(b)).toEqual(['MARIE Standard']);
    });

    it('returns the problems of a layout with an error and creates nothing, stores no file', async () => {
      const broken = { ...file, layout: { ...file.layout, extras: [{ ...textExtra, xMm: 900 }, imageExtra] } };
      const result = (await run(b, 'layout.import', { contentBase64: encodeFile(broken) })) as Imported;
      expect(result.created).toBe(false);
      expect(result.layout).toBeNull();
      expect(result.problems.some((problem) => problem.severity === 'error')).toBe(true);
      expect(put).toBe(0);
      expect(await names(b)).toEqual(['MARIE Standard']);
      // an image extra without a file is an error too
      const missing = (await run(b, 'layout.import', { contentBase64: encodeFile({ ...file, files: { ...file.files, extraImages: {} } }) })) as Imported;
      expect(missing).toMatchObject({ created: false, problems: expect.arrayContaining([expect.objectContaining({ code: 'extra_image_missing' })]) });
      expect(put).toBe(0);
    });

    it('checks the layout against the statements of THIS organization: a layout that drops the footer statements is refused', async () => {
      const bare = { ...file, files: {}, fonts: {}, layout: { ...MARIE_STANDARD_LAYOUT, addressField: { ...MARIE_STANDARD_LAYOUT.addressField, returnAddressLine: false }, letterhead: { ...MARIE_STANDARD_LAYOUT.letterhead, contact: { visible: false, place: 'right' } }, footer: { ...MARIE_STANDARD_LAYOUT.footer, columns: [[{ field: 'phone' }]] } } };
      const result = (await run(b, 'layout.import', { contentBase64: encodeFile(bare) })) as Imported;
      expect(result.created).toBe(false);
      expect(result.problems.map((problem) => problem.code)).toContain('seller_statement_missing');
      expect(put).toBe(0);
    });

    it('does not believe a font reference that is not neutral: an own id of another organization is unknown', async () => {
      const foreign = { ...file, layout: { ...file.layout, type: { ...file.layout.type, baseFont: 'own:00000000-0000-7000-8000-0000000000ff' } } };
      const result = (await run(b, 'layout.import', { contentBase64: encodeFile(foreign) })) as Imported;
      expect(result.created).toBe(false);
      expect(result.problems).toContainEqual(expect.objectContaining({ code: 'unknown_value', path: 'type.baseFont' }));
    });

    it('drops the image of an id that is no image extra, as layout.update does', async () => {
      const extra = { ...file, files: { ...file.files, extraImages: { ...file.files['extraImages'], ghost: embedded(sealBytes) } } };
      const result = await imported(b, encodeFile(extra));
      expect(Object.keys(result.layout?.extraImageFileIds ?? {})).toEqual(['seal']);
    });

    it('caps files.extraImages at 12 and rejects layout.extras > 12 before decoding embedded images (H-8)', async () => {
      const thirteenImages = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`e${i}`, embedded(sealBytes)]));
      expect(await code({ ...file, files: { ...file.files, extraImages: thirteenImages } })).toBe('layout_file_invalid');

      const thirteenExtras = Array.from({ length: 13 }, (_, i) => ({ ...imageExtra, id: `e${i}` }));
      // Corrupted embedded image would throw layout_file_invalid if decoded before checking extras count.
      const tooManyExtras = {
        ...file,
        layout: { ...file.layout, extras: thirteenExtras },
        files: {
          ...file.files,
          logo: { mimeType: 'image/png', contentBase64: encodeBase64(Buffer.from('not-matching-hash')), sha256: 'f'.repeat(64) },
          extraImages: { e0: { mimeType: 'image/png', contentBase64: encodeBase64(Buffer.from('GIF89a')), sha256: sha256Hex(Buffer.from('GIF89a')) } },
        },
      };
      const result = (await run(b, 'layout.import', { contentBase64: encodeFile(tooManyExtras) })) as Imported;
      expect(result.created).toBe(false);
      expect(result.problems).toContainEqual(expect.objectContaining({ severity: 'error', code: 'value_out_of_range', path: 'extras' }));
      expect(put).toBe(0);
    });
  });

  it('needs invoices:write to import and invoices:read to export', async () => {
    const plain = (await run(a, 'layout.create', { name: 'Schlicht' })) as Summary;
    const file = (await exported(a, plain.id as string)).contentBase64;
    const reader = { ...user, scopes: new Set(['invoices:read']) };
    expect(await refused(b, 'layout.import', { contentBase64: file }, reader)).toMatchObject({ reason: 'forbidden' });
    const none = { ...user, scopes: new Set(['contacts:read']) };
    expect(await refused(a, 'layout.export', { id: plain.id }, none)).toMatchObject({ reason: 'forbidden' });
    expect((await run(a, 'layout.export', { id: plain.id }, reader))['fileName']).toBe('Schlicht.marie-layout.json');
    expect(await refused(a, 'layout.export', { id: '00000000-0000-7000-8000-00000000dead' })).toMatchObject({ code: 'layout_not_found' });
  });
});
