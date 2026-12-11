/**
 * Own fonts in memory (ADR-0050 slice 6): the upload, the checks of a font file, the commands, a layout that names an own font, what an issued
 * document freezes of it and that it is drawn again with the same files after the font record was deleted. Real renderer.
 */
import { readFileSync } from 'node:fs';
import { LAYOUT_FONTS, MARIE_STANDARD_LAYOUT, type DocumentLayout } from '@marie/einvoice';
import { encodeBase64 } from '@marie/files';
import type { InvoiceRenderer, RenderInput } from '@marie/invoicing';
import { beforeEach, describe, expect, it } from 'vitest';
import { einvoiceRenderer } from './commands.js';
import { PROFILE, agent, austria, refused, run, setup, type Env } from './invoicing-setup.js';

type Font = { id: string; name: string; files: Record<string, string | null>; styles: string[]; scripts: string[]; tabularFigures: boolean; fsType: number; usedBy: Array<{ id: string; name: string }> };

const bytesOf = (path: string): Buffer => readFileSync(path);
/** A copy of a TrueType file with another OS/2 `fsType` (what an uploaded file with other embedding flags looks like). */
function withFsType(file: Buffer, fsType: number): Buffer {
  const copy = Buffer.from(file);
  const tables = copy.readUInt16BE(4);
  for (let index = 0; index < tables; index += 1) {
    const at = 12 + index * 16;
    if (copy.toString('latin1', at, at + 4) === 'OS/2') copy.writeUInt16BE(fsType, copy.readUInt32BE(at + 8) + 8);
  }
  return copy;
}

describe('own fonts (in memory, real renderer)', () => {
  let env: Env;
  let seen: RenderInput[];
  let contactId: string;
  const spy: InvoiceRenderer = { render: async (input) => (seen.push(input), einvoiceRenderer.render(input)) };
  const store = async (bytes: Uint8Array, fileName = 'font.ttf', purpose = 'font') => (await run(env, 'organization_logo.store', { fileName, contentBase64: encodeBase64(bytes), purpose }))['fileId'] as string;
  const loraRegular = bytesOf(LAYOUT_FONTS.lora.files.regular);
  const loraBold = bytesOf(LAYOUT_FONTS.lora.files.bold);
  const create = async (name: string, files: { regular: Uint8Array; bold?: Uint8Array } = { regular: loraRegular, bold: loraBold }) =>
    (await run(env, 'font.create', {
      name,
      regularFileId: await store(files.regular, 'regular.ttf'),
      ...(files.bold !== undefined && { boldFileId: await store(files.bold, 'bold.ttf') }),
      licenceConfirmed: true,
    })) as unknown as Font;
  const fonts = async () => (await run(env, 'font.list', {}))['fonts'] as Font[];
  const layoutWith = (ref: string): DocumentLayout => ({ ...MARIE_STANDARD_LAYOUT, type: { ...MARIE_STANDARD_LAYOUT.type, baseFont: ref as 'inter' } });
  const draft = () => run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ description: 'Fotoshooting', unitPrice: 1000_00 }] });
  const rendering = async (documentId: string) => (await env.stores.documents.get(documentId))?.rendering;
  const layoutWithFont = async (name: string, fontId: string) => {
    const own = (await run(env, 'layout.create', { name })) as { id: string };
    await run(env, 'layout.update', { id: own.id, layout: layoutWith(`own:${fontId}`), expectedVersion: 1 });
    return own.id;
  };

  beforeEach(async () => {
    env = setup({ renderer: spy });
    seen = [];
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    contactId = ((await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'] as { id: string }).id;
  });

  describe('the font record', () => {
    it('makes a font from stored files, measures it and lists it', async () => {
      const made = await create('Hausschrift');
      expect(made).toMatchObject({ name: 'Hausschrift', styles: ['regular', 'bold'], fsType: 0, tabularFigures: true, usedBy: [] });
      expect(made.scripts).toEqual(expect.arrayContaining(['latin', 'latin-ext', 'cyrillic']));
      expect(made.files['italic']).toBeNull();
      expect(await fonts()).toHaveLength(1);
      expect((await fonts())[0]).toMatchObject({ id: made.id, name: 'Hausschrift' });
    });

    it('stores a font file with its purpose and refuses a file that is no font or too large', async () => {
      await expect(store(Buffer.from('not a font'), 'x.ttf')).rejects.toThrow();
      expect(await refused(env, 'organization_logo.store', { fileName: 'x.ttf', contentBase64: encodeBase64(Buffer.from('not a font')), purpose: 'font' })).toMatchObject({ code: 'unsupported_file_type' });
      expect(await refused(env, 'organization_logo.store', { fileName: 'big.ttf', contentBase64: encodeBase64(Buffer.concat([Buffer.from([0, 1, 0, 0]), Buffer.alloc(5 * 1024 * 1024)])), purpose: 'font' })).toMatchObject({ reason: 'invalid_input' });
      // a font is no image: it cannot be a logo or a letter paper
      const fontFile = await store(loraRegular);
      const layout = (await run(env, 'layout.create', { name: 'X' })) as { id: string };
      expect(await refused(env, 'layout.update', { id: layout.id, layout: MARIE_STANDARD_LAYOUT, logoFileId: fontFile, expectedVersion: 1 })).toMatchObject({ code: 'unsupported_logo' });
    });

    it('needs the statement that the font may be embedded', async () => {
      const regularFileId = await store(loraRegular);
      expect(await refused(env, 'font.create', { name: 'Ohne', regularFileId, licenceConfirmed: false })).toMatchObject({ code: 'font_licence_not_confirmed' });
      expect(await fonts()).toEqual([]);
    });

    it('refuses a file that is not a readable font and names the style', async () => {
      const bad = await store(Buffer.concat([Buffer.from([0, 1, 0, 0]), Buffer.alloc(40)]), 'bad.ttf');
      const good = await store(loraRegular);
      const refusal = await refused(env, 'font.create', { name: 'Kaputt', regularFileId: good, boldFileId: bad, licenceConfirmed: true });
      expect(refusal).toMatchObject({ code: 'font_unreadable' });
      expect(String((refusal as { details?: string }).details)).toContain('"style":"bold"');
    });

    it('refuses a file whose embedding flags forbid what MARIE does', async () => {
      for (const [fsType, code] of [[0x0002, 'font_embedding_restricted'], [0x0100, 'font_no_subsetting'], [0x0200, 'font_bitmap_only']] as const) {
        const regularFileId = await store(withFsType(loraRegular, fsType), `flags-${fsType}.ttf`);
        expect(await refused(env, 'font.create', { name: `Flags ${fsType}`, regularFileId, licenceConfirmed: true }), String(fsType)).toMatchObject({ code });
      }
      // preview and print (4) and editable (8) are fine
      const ok = await store(withFsType(loraRegular, 0x0004), 'print.ttf');
      expect(await run(env, 'font.create', { name: 'Nur Vorschau', regularFileId: ok, licenceConfirmed: true })).toMatchObject({ fsType: 4 });
    });

    it('keeps a name once among the fonts that are not deleted', async () => {
      const first = await create('Eins');
      const regularFileId = await store(loraBold, 'other.ttf');
      expect(await refused(env, 'font.create', { name: 'Eins', regularFileId, licenceConfirmed: true })).toMatchObject({ code: 'font_name_taken' });
      await run(env, 'font.delete', { id: first.id });
      expect(await run(env, 'font.create', { name: 'Eins', regularFileId, licenceConfirmed: true })).toMatchObject({ name: 'Eins' });
    });

    it('is a write for the person and a read for the list', async () => {
      const readOnly = { ...agent, scopes: new Set(['invoices:read']) };
      expect(await refused(env, 'font.create', { name: 'X', regularFileId: await store(loraRegular), licenceConfirmed: true }, readOnly)).toMatchObject({ reason: 'forbidden' });
      expect(await run(env, 'font.list', {}, readOnly)).toEqual({ fonts: [] });
    });
  });

  describe('a layout that names an own font', () => {
    it('offers own fonts after the shipped ones in layout.options', async () => {
      const made = await create('Hausschrift');
      const options = (await run(env, 'layout.options', {}))['fonts'] as Array<{ id: string; kind: string; label: string; styles: string[] }>;
      expect(options.at(-1)).toMatchObject({ id: `own:${made.id}`, kind: 'own', label: 'Hausschrift', styles: ['regular', 'bold'] });
      expect(options[0]).toMatchObject({ id: 'inter', kind: 'sans' });
    });

    it('saves a layout with an own font, refuses an unknown or deleted one and warns about a missing bold file', async () => {
      const made = await create('Hausschrift');
      const own = (await run(env, 'layout.create', { name: 'Eigen' })) as { id: string };
      expect(await refused(env, 'layout.update', { id: own.id, layout: layoutWith('own:00000000-0000-7000-8000-00000000dead'), expectedVersion: 1 })).toMatchObject({ code: 'layout_invalid' });
      expect(await run(env, 'layout.update', { id: own.id, layout: layoutWith(`own:${made.id}`), expectedVersion: 1 })).toMatchObject({ versionNo: 2 });
      expect(((await run(env, 'font.list', {}))['fonts'] as Font[])[0]?.usedBy).toEqual([{ id: own.id, name: 'Eigen' }]);

      const regularOnly = await create('Nur normal', { regular: loraRegular.subarray(0, loraRegular.length) });
      const preview = await run(env, 'layout.preview', { layout: layoutWith(`own:${regularOnly.id}`) });
      expect(preview['problems']).toEqual([{ severity: 'warning', code: 'font_style_missing', path: 'type.baseFont', subject: 'bold' }]);
      expect(typeof preview['contentBase64']).toBe('string');
      expect(seen.at(-1)?.ownFonts?.[`own:${regularOnly.id}`]?.bold).toBeUndefined();
      expect(seen.at(-1)?.ownFonts?.[`own:${regularOnly.id}`]?.regular).toBeInstanceOf(Uint8Array);
      expect(Buffer.from(preview['contentBase64'] as string, 'base64').toString('latin1')).toContain('Lora-Regular');
    });

    it('refuses to delete a font while the current version of a layout names it', async () => {
      const made = await create('Hausschrift');
      const layoutId = await layoutWithFont('Eigen', made.id);
      const refusal = await refused(env, 'font.delete', { id: made.id });
      expect(refusal).toMatchObject({ code: 'font_in_use' });
      expect(String((refusal as { details?: string }).details)).toContain('Eigen');
      // another version without it frees the font, an older version that names it does not hold it
      await run(env, 'layout.update', { id: layoutId, layout: MARIE_STANDARD_LAYOUT, expectedVersion: 2 });
      expect(await run(env, 'font.delete', { id: made.id })).toMatchObject({ deleted: true });
      expect(await fonts()).toEqual([]);
      // the old version cannot be brought back, the font is gone
      expect(await refused(env, 'layout.restore_version', { id: layoutId, versionNo: 2, expectedVersion: 3 })).toMatchObject({ code: 'layout_invalid' });
      expect(await refused(env, 'font.delete', { id: made.id })).toMatchObject({ code: 'font_not_found' });
    });

    it('does not hold a font with a layout that was deleted, and brings that layout back only with its font', async () => {
      const made = await create('Hausschrift');
      const layoutId = await layoutWithFont('Eigen', made.id);
      await run(env, 'layout.delete', { id: layoutId });
      expect(await run(env, 'font.delete', { id: made.id })).toMatchObject({ deleted: true });
      expect(await refused(env, 'layout.delete', { id: layoutId, deleted: false })).toMatchObject({ code: 'layout_invalid' });
    });
  });

  describe('the document', () => {
    it('freezes the file ids of the font at the issue and draws again with the same files after the font was deleted', async () => {
      const made = await create('Hausschrift');
      const ref = `own:${made.id}`;
      const layoutId = await layoutWithFont('Eigen', made.id);
      await run(env, 'layout.set_standard', { id: layoutId });

      const issued = await run(env, 'invoice.issue', { id: (await draft())['id'] });
      expect(await rendering(issued['id'] as string)).toMatchObject({ layout: { layoutId, fonts: { [ref]: { regular: made.files['regular'], bold: made.files['bold'] } } } });
      expect(Object.keys((await rendering(issued['id'] as string))?.layout?.fonts?.[ref] ?? {}).sort()).toEqual(['bold', 'regular']);
      expect(seen.at(-1)?.ownFonts?.[ref]?.regular).toBeInstanceOf(Uint8Array);

      // the layout stops using the font, the font is deleted: its files stay
      await run(env, 'layout.update', { id: layoutId, layout: MARIE_STANDARD_LAYOUT, expectedVersion: 2 });
      await run(env, 'font.delete', { id: made.id });
      expect(await fonts()).toEqual([]);

      // the reopened document keeps the layout of its snapshot, with the font: the same bytes, so nothing changed
      await run(env, 'invoice.reopen', { id: issued['id'], reason: 'Tippfehler' });
      await run(env, 'invoice.preview', { id: issued['id'] });
      expect(seen.at(-1)?.ownFonts?.[ref]?.regular).toBeInstanceOf(Uint8Array);
      expect(await refused(env, 'invoice.issue', { id: issued['id'] })).toMatchObject({ code: 'nothing_changed' });
    });

    it('gives the same bytes for the same snapshot', async () => {
      const made = await create('Hausschrift');
      const layoutId = await layoutWithFont('Eigen', made.id);
      await run(env, 'layout.set_standard', { id: layoutId });
      const one = await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ description: 'Fotoshooting', unitPrice: 1000_00 }] });
      const a = await run(env, 'invoice.preview', { id: one['id'] });
      const b = await run(env, 'invoice.preview', { id: one['id'] });
      expect(a['contentBase64']).toBe(b['contentBase64']);
      expect(Buffer.from(a['contentBase64'] as string, 'base64').toString('latin1')).toContain('Lora-Bold');
    });

    it('freezes the fonts of an estimate too and gives a cancellation the fonts of its original', async () => {
      const made = await create('Hausschrift');
      const layoutId = await layoutWithFont('Eigen', made.id);
      await run(env, 'layout.set_standard', { id: layoutId });
      const ref = `own:${made.id}`;
      const estimate = await run(env, 'estimate.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ description: 'Angebot', unitPrice: 500_00 }] });
      const issuedEstimate = await run(env, 'estimate.issue', { id: estimate['id'] });
      expect((await rendering(issuedEstimate['id'] as string))?.layout?.fonts?.[ref]).toMatchObject({ regular: made.files['regular'] });

      const invoice = await run(env, 'invoice.issue', { id: (await draft())['id'] });
      await run(env, 'layout.update', { id: layoutId, layout: MARIE_STANDARD_LAYOUT, expectedVersion: 2 });
      await run(env, 'font.delete', { id: made.id });
      const cancelled = await run(env, 'invoice.cancel', { id: invoice['id'], issueDate: '2026-05-12' });
      const cancellation = (cancelled['cancellation'] as { id: string }).id;
      expect((await rendering(cancellation))?.layout?.fonts?.[ref]).toMatchObject({ regular: made.files['regular'] });
      expect(seen.at(-1)?.ownFonts?.[ref]).toBeDefined();
    });
  });
});
