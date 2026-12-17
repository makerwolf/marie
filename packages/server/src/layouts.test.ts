/**
 * Layouts of outgoing documents in memory (ADR-0050, slice 1): the commands, the rules of the store, the layout frozen at issue and what
 * a re-issue and a cancellation take over. The database rules (write-once versions, isolation) are in layouts.db.test.ts.
 */
import { MARIE_STANDARD_LAYOUT, layoutAreas, type DocumentLayout } from '@marie/einvoice';
import { encodeBase64 } from '@marie/files';
import { sampleImagePng } from '@marie/files/testing';
import type { InvoiceRenderer, RenderInput } from '@marie/invoicing';
import { beforeEach, describe, expect, it } from 'vitest';
import { einvoiceRenderer } from './commands.js';
import { PROFILE, agent, austria, refused, run, setup, type Env } from './invoicing-setup.js';

type Summary = { builtIn: boolean; key: string | null; id: string | null; name: string; versionNo: number | null; isStandard: boolean; logoFileId: string | null; letterPaperFileId: string | null; letterPaperFollowingFileId: string | null; extraImageFileIds: Record<string, string> };

describe('document layouts (in memory, real renderer)', () => {
  let env: Env;
  let seen: RenderInput[];
  let contactId: string;
  const spy: InvoiceRenderer = { render: async (input) => (seen.push(input), einvoiceRenderer.render(input)), draw: async (input) => (seen.push(input), einvoiceRenderer.draw!(input)) };
  const layouts = async () => (await run(env, 'layout.list', {}))['layouts'] as Summary[];
  const withSize = (size: number): DocumentLayout => ({ ...MARIE_STANDARD_LAYOUT, type: { ...MARIE_STANDARD_LAYOUT.type, baseSizePt: size } });
  const draft = () => run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', unitPrice: 1000_00 }] });
  const rendering = async (documentId: string) => (await env.stores.documents.get(documentId))?.rendering;
  const make = async (name: string, copyFrom?: string) => (await run(env, 'layout.create', { name, ...(copyFrom !== undefined && { copyFrom }) })) as Summary;

  beforeEach(async () => {
    env = setup({ renderer: spy });
    seen = [];
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    contactId = ((await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'] as { id: string }).id;
  });

  describe('the commands', () => {
    it('lists the built-in layout first and exactly one standard', async () => {
      const before = await layouts();
      expect(before).toEqual([{ builtIn: true, key: 'marie_standard', id: null, name: 'MARIE Standard', versionNo: null, isStandard: true, logoFileId: null, letterPaperFileId: null, letterPaperFollowingFileId: null, extraImageFileIds: {} }]);
      const copy = await make('Mit Akzent');
      expect(copy).toMatchObject({ builtIn: false, name: 'Mit Akzent', versionNo: 1, isStandard: false });
      const after = await layouts();
      expect(after.map((entry) => entry.name)).toEqual(['MARIE Standard', 'Mit Akzent']);
      expect(after.filter((entry) => entry.isStandard)).toHaveLength(1);
      expect((await run(env, 'layout.get', { id: 'marie_standard' }))['layout']).toEqual(MARIE_STANDARD_LAYOUT);
    });

    it('takes the logo of the profile into a copy of the built-in layout, and a layout takes a logo without the profile changing', async () => {
      const profileLogo = (await run(env, 'organization_logo.store', { fileName: 'logo.png', contentBase64: encodeBase64(sampleImagePng()) }))['fileId'] as string;
      await run(env, 'organization_profile.set', { ...PROFILE, logoFileId: profileLogo });
      const copy = await make('Mit Logo');
      expect(copy.logoFileId).toBe(profileLogo);
      const other = (await run(env, 'organization_logo.store', { fileName: 'other.png', contentBase64: encodeBase64(Buffer.concat([sampleImagePng(), Buffer.from([0])])) }))['fileId'] as string;
      const updated = await run(env, 'layout.update', { id: copy.id, layout: withSize(10), logoFileId: other, expectedVersion: 1 });
      expect(updated).toMatchObject({ versionNo: 2, logoFileId: other });
      expect((await run(env, 'organization_profile.get', {}))['current']).toMatchObject({ logoFileId: profileLogo });
      // left out: the logo stays; null: it goes
      expect(await run(env, 'layout.update', { id: copy.id, layout: withSize(9), expectedVersion: 2 })).toMatchObject({ versionNo: 3, logoFileId: other });
      expect(await run(env, 'layout.update', { id: copy.id, layout: withSize(9), logoFileId: null, expectedVersion: 3 })).toMatchObject({ versionNo: 4, logoFileId: null });
      expect(await refused(env, 'layout.update', { id: copy.id, layout: withSize(9), logoFileId: '00000000-0000-7000-8000-00000000dead', expectedVersion: 4 })).toMatchObject({ code: 'file_not_found' });
      const versions = (await run(env, 'layout.get', { id: copy.id }))['versions'] as Array<{ versionNo: number }>;
      expect(versions.map((version) => version.versionNo)).toEqual([4, 3, 2, 1]);
    });

    it('takes type sizes per block and a frame of the information block, and says when the block grows', async () => {
      const layout = (maxHeightMm: number): DocumentLayout => ({
        ...MARIE_STANDARD_LAYOUT,
        type: { ...MARIE_STANDARD_LAYOUT.type, sizes: { infoBlock: 11, title: 20 } },
        infoBlock: { arrangement: 'beside', free: { anchor: 'right', xMm: 20, yMm: 50, widthMm: 65, maxHeightMm } },
      });
      const fits = await run(env, 'layout.preview', { layout: layout(60), sample: 'short' });
      expect(fits['problems']).toEqual([]);
      expect((fits['frames'] as { element: string }[]).map((frame) => frame.element)).toEqual(expect.arrayContaining(['infoBlock', 'title', 'totals']));
      const grown = await run(env, 'layout.preview', { layout: layout(8), sample: 'short' });
      expect(grown['problems']).toEqual([{ severity: 'warning', code: 'content_grows', path: 'infoBlock.free', subject: 'infoBlock' }]);
      const options = await run(env, 'layout.options', {});
      expect(options['blockSizes']).toContainEqual({ block: 'infoBlock', standardPt: 9, min: 6, max: 14 });
      expect(options['ranges']).toMatchObject({ infoCaptionSizePt: { min: 5, max: 14 }, infoCaptionStandardPt: 7.5 });
      const copy = await make('Eigene Größen');
      expect(await run(env, 'layout.update', { id: copy.id, layout: layout(60), expectedVersion: 1 })).toMatchObject({ versionNo: 2 });
      expect((await run(env, 'layout.get', { id: copy.id }))['layout']).toMatchObject({ infoBlock: layout(60).infoBlock, type: { sizes: { infoBlock: 11, title: 20 } } });
    });

    it('refuses a layout that leaves out a statement of the business, with the problems in the message', async () => {
      const copy = await make('Knapp');
      const logo = (await run(env, 'organization_logo.store', { fileName: 'logo.png', contentBase64: encodeBase64(sampleImagePng()) }))['fileId'] as string;
      // with a logo the letterhead does not print the name; the footer names neither, the address field has no return address line, the contact block is off
      const bare = {
        ...MARIE_STANDARD_LAYOUT,
        addressField: { ...MARIE_STANDARD_LAYOUT.addressField, returnAddressLine: false },
        letterhead: { ...MARIE_STANDARD_LAYOUT.letterhead, contact: { visible: false, place: 'right' } },
        footer: { ...MARIE_STANDARD_LAYOUT.footer, columns: [[{ field: 'phone' }]] },
      };
      const refusal = await refused(env, 'layout.update', { id: copy.id, layout: bare, logoFileId: logo, expectedVersion: 1 });
      expect(refusal).toMatchObject({ code: 'layout_invalid' });
      const details = String((refusal as { details?: string }).details);
      expect(JSON.parse(details.slice(details.indexOf('[')))).toEqual([
        { severity: 'error', code: 'seller_statement_missing', path: 'footer.columns', subject: 'name' },
        { severity: 'error', code: 'seller_statement_missing', path: 'footer.columns', subject: 'address' },
      ]);
      expect(await refused(env, 'layout.update', { id: copy.id, layout: { schemaVersion: 2 }, expectedVersion: 1 })).toMatchObject({ code: 'layout_invalid' });
      expect(await layouts()).toHaveLength(2);
      expect((await run(env, 'layout.get', { id: copy.id }))['versionNo']).toBe(1);
    });

    it('previews a sample as a draw list: the same problems, frames and page as the PDF, the images once and the known ones without bytes', async () => {
      const logo = (await run(env, 'organization_logo.store', { fileName: 'logo.png', contentBase64: encodeBase64(sampleImagePng()) }))['fileId'] as string;
      const input = { layout: withSize(10), sample: 'several_pages', logoFileId: logo };
      const pdf = await run(env, 'layout.preview', input);
      const fast = await run(env, 'layout.preview', { ...input, output: 'drawing' });
      expect(pdf['drawing']).toBeNull();
      expect(fast['contentBase64']).toBeNull();
      for (const key of ['problems', 'areas', 'frames', 'pageWidthMm', 'pageHeightMm', 'pageCount', 'letterPaper']) expect(fast[key], key).toEqual(pdf[key]);
      const drawing = fast['drawing'] as { widthPt: number; pages: Array<{ ops: Array<{ t: string }> }>; glyphs: Record<string, string>; images: Record<string, { mimeType: string; contentBase64: string | null }> };
      expect(drawing.pages).toHaveLength(pdf['pageCount'] as number);
      expect(drawing.widthPt).toBeCloseTo(595.28, 1);
      expect(Object.keys(drawing.glyphs).length).toBeGreaterThan(20);
      const hashes = Object.keys(drawing.images);
      expect(hashes).toHaveLength(1);
      expect(drawing.images[hashes[0]!]).toMatchObject({ mimeType: 'image/png', contentBase64: expect.any(String) });
      const again = await run(env, 'layout.preview', { ...input, output: 'drawing', knownImages: hashes });
      expect((again['drawing'] as typeof drawing).images[hashes[0]!]).toEqual({ mimeType: 'image/png', contentBase64: null });
      // a layout with problems has no drawing either, and a hash that is none is refused
      expect(await run(env, 'layout.preview', { layout: { ...withSize(9), page: { marginMm: 99 } }, output: 'drawing' })).toMatchObject({ drawing: null, contentBase64: null });
      expect(await refused(env, 'layout.preview', { layout: withSize(9), knownImages: ['nope'] })).toMatchObject({ reason: 'invalid_input' });
    });

    it('previews a sample with an unsaved layout, stores nothing, and gives no page for a layout with problems', async () => {
      const before = await layouts();
      const result = await run(env, 'layout.preview', { layout: withSize(10), sample: 'discount_advance', language: 'en' });
      expect(result['problems']).toEqual([]);
      const bytes = Buffer.from(result['contentBase64'] as string, 'base64');
      expect(bytes.subarray(0, 4).toString()).toBe('%PDF');
      expect(seen.at(-1)?.layout).toEqual(withSize(10));
      expect(result['pageCount']).toBeGreaterThan(0);
      expect(result['pageWidthMm']).toBeCloseTo(210, 0);
      expect(result['pageHeightMm']).toBeCloseTo(297, 0);
      expect((result['frames'] as { element: string }[]).map((f) => f.element)).toEqual(expect.arrayContaining(['logo', 'addressField', 'infoBlock', 'table', 'footer', 'footerColumn']));
      expect(seen.at(-1)?.printable).toMatchObject({ isDraft: true, locale: 'en', seller: { name: PROFILE.legalName } });
      expect(await layouts()).toEqual(before);
      // the logo: the profile's when left out, none for null, a refusal for a file that is not stored
      const logo = (await run(env, 'organization_logo.store', { fileName: 'logo.png', contentBase64: encodeBase64(sampleImagePng()) }))['fileId'] as string;
      await run(env, 'layout.preview', { layout: withSize(9), logoFileId: logo });
      expect(seen.at(-1)?.logo).toBeDefined();
      await run(env, 'layout.preview', { layout: withSize(9), logoFileId: null });
      expect(seen.at(-1)?.logo).toBeUndefined();
      expect(await refused(env, 'layout.preview', { layout: withSize(9), logoFileId: '00000000-0000-7000-8000-00000000dead' })).toMatchObject({ code: 'file_not_found' });
      for (const sample of ['short', 'several_pages', 'payment_code', 'long_recipient', 'estimate']) {
        expect(((await run(env, 'layout.preview', { layout: withSize(9), sample }))['contentBase64'] as string).length).toBeGreaterThan(100);
      }
      const rendered = seen.length;
      const bad = await run(env, 'layout.preview', { layout: { ...withSize(9), page: { marginMm: 99 } } });
      expect(bad).toEqual({ problems: [{ severity: 'error', code: 'value_out_of_range', path: 'page.marginMm' }], areas: layoutAreas('B'), contentBase64: null, drawing: null, frames: [], pageWidthMm: null, pageHeightMm: null, pageCount: 0, letterPaper: false });
      expect(seen).toHaveLength(rendered);
      expect(await run(env, 'layout.preview', { layout: { schemaVersion: 2 } })).toMatchObject({ contentBase64: null, problems: [{ code: 'schema_version_unknown' }] });
      expect(await refused(env, 'layout.preview', { layout: withSize(9) }, { ...agent, scopes: new Set(['contacts:read']) })).toMatchObject({ reason: 'forbidden', details: 'missing scope invoices:read' });
    });

    it('offers the editor its options', async () => {
      const options = await run(env, 'layout.options', {});
      expect((options['fonts'] as Array<{ id: string }>).map((font) => font.id)).toContain('inter');
      expect(options).toMatchObject({
        ranges: { marginMm: { min: 10, max: 30 }, baseSizePt: { min: 8, max: 11 }, footerColumns: { min: 1, max: 4 }, footerItemsPerColumnMax: 8, minAccentContrast: 4.5 },
        lockedTableColumns: ['description', 'quantityUnit', 'unitPrice', 'amount'],
        optionalTableColumns: ['position'],
        samples: ['short', 'several_pages', 'discount_advance', 'payment_code', 'long_recipient', 'estimate'],
        documentKinds: ['invoice', 'estimate', 'cancellation', 'advance', 'final'],
        areas: { A: layoutAreas('A'), B: layoutAreas('B') },
      });
      expect((options['ranges'] as Record<string, unknown>)['frameWidthMm']).toEqual({ min: 20, max: 210 });
      expect((options['ranges'] as Record<string, unknown>)['frameMaxHeightMm']).toEqual({ min: 5, max: 297 });
      expect(options['footerFields']).toContain('iban');
      expect(Array.isArray(options['requiredSellerStatements'])).toBe(true);
      expect(await refused(env, 'layout.options', {}, { ...agent, scopes: new Set(['contacts:read']) })).toMatchObject({ reason: 'forbidden', details: 'missing scope invoices:read' });
    });

    describe('free positions', () => {
      const letterhead = (contact: object, logo: object = MARIE_STANDARD_LAYOUT.letterhead.logo): DocumentLayout => ({ ...MARIE_STANDARD_LAYOUT, letterhead: { logo, contact } } as DocumentLayout);
      const contactFrame = (maxHeightMm: number): DocumentLayout => letterhead({ visible: true, place: 'right', free: { anchor: 'right', xMm: 20, yMm: 10, widthMm: 40, maxHeightMm } });
      // an error: the logo leaves the page; a warning: the contact block frame lies over the logo
      const outside = letterhead({ visible: false, place: 'right' }, { place: 'left', widthMm: 60, heightMm: 20, free: { anchor: 'left', xMm: 170, yMm: 10 } });
      const overlapping = letterhead({ visible: true, place: 'right', free: { anchor: 'left', xMm: 20, yMm: 10, widthMm: 50, maxHeightMm: 20 } });

      it('refuses an update on an error and accepts one that has only a warning', async () => {
        const copy = await make('Frei');
        const refusal = await refused(env, 'layout.update', { id: copy.id, layout: outside, expectedVersion: 1 });
        expect(refusal).toMatchObject({ code: 'layout_invalid' });
        expect(String((refusal as { details?: string }).details)).toContain('outside_area');
        expect((await run(env, 'layout.get', { id: copy.id }))['versionNo']).toBe(1);
        expect(await run(env, 'layout.update', { id: copy.id, layout: overlapping, expectedVersion: 1 })).toMatchObject({ versionNo: 2 });
        const restored = await run(env, 'layout.restore_version', { id: copy.id, versionNo: 2, expectedVersion: 2 });
        expect(restored).toMatchObject({ versionNo: 3 });
      });

      it('previews with warnings and a page, and with an error and no page', async () => {
        const warned = await run(env, 'layout.preview', { layout: overlapping });
        expect(warned['problems']).toEqual([{ severity: 'warning', code: 'elements_overlap', path: 'letterhead.contact.free', subject: 'logo+contact' }]);
        expect(Buffer.from(warned['contentBase64'] as string, 'base64').subarray(0, 4).toString()).toBe('%PDF');
        expect(warned['areas']).toEqual(layoutAreas('B'));
        const refused = await run(env, 'layout.preview', { layout: outside });
        expect(refused).toMatchObject({ problems: [{ severity: 'error', code: 'outside_area', path: 'letterhead.logo.free' }], contentBase64: null, frames: [], pageCount: 0 });
      });

      it('warns when the content of a frame does not fit, and says which frame overflows', async () => {
        const fits = await run(env, 'layout.preview', { layout: contactFrame(30) });
        expect(fits['problems']).toEqual([]);
        const cut = await run(env, 'layout.preview', { layout: contactFrame(5) });
        expect(cut['problems']).toEqual([{ severity: 'warning', code: 'content_overflows', path: 'letterhead.contact.free', subject: 'contact' }]);
        expect((cut['frames'] as Array<{ element: string; overflow?: boolean }>).find((frame) => frame.element === 'contact')).toMatchObject({ overflow: true });
        expect(cut['contentBase64']).not.toBeNull();
      });

      it('refuses to issue an invoice or an estimate whose text does not fit a frame until the warning is acknowledged', async () => {
        const own = await make('Knapp');
        await run(env, 'layout.update', { id: own.id, layout: contactFrame(5), expectedVersion: 1 });
        await run(env, 'layout.set_standard', { id: own.id });
        const invoiceDraft = await draft();
        expect(await refused(env, 'invoice.issue', { id: invoiceDraft['id'] })).toMatchObject({ code: 'warnings_not_acknowledged', details: expect.stringContaining('layout_content_overflows@layout') });
        expect((await env.stores.documents.get(invoiceDraft['id'] as string))?.status).toBe('draft');
        const issued = await run(env, 'invoice.issue', { id: invoiceDraft['id'], acknowledgedWarnings: ['layout_content_overflows@layout'] });
        expect(issued['acknowledgedWarnings']).toEqual(['layout_content_overflows@layout']);
        // the cancellation document draws the same layout and takes what its original acknowledged
        expect(await run(env, 'invoice.cancel', { id: issued['id'] })).toBeDefined();

        const estimate = await run(env, 'estimate.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ name: 'Angebot', unitPrice: 500_00 }] });
        expect(await refused(env, 'estimate.issue', { id: estimate['id'] })).toMatchObject({ code: 'warnings_not_acknowledged' });
        expect(await run(env, 'estimate.issue', { id: estimate['id'], acknowledgedWarnings: ['layout_content_overflows@layout'] })).toMatchObject({ status: expect.any(String) });
      });
    });

    it('refuses a stale expectedVersion, and cannot change the built-in layout', async () => {
      const copy = await make('Eins');
      await run(env, 'layout.update', { id: copy.id, layout: withSize(10), expectedVersion: 1 });
      expect(await refused(env, 'layout.update', { id: copy.id, layout: withSize(11), expectedVersion: 1 })).toMatchObject({ code: 'layout_version_conflict' });
      expect(await refused(env, 'layout.update', { id: 'marie_standard', layout: withSize(11), expectedVersion: 1 })).toMatchObject({ code: 'layout_built_in' });
      expect(await refused(env, 'layout.rename', { id: 'marie_standard', name: 'Anders' })).toMatchObject({ code: 'layout_built_in' });
      expect(await refused(env, 'layout.delete', { id: 'marie_standard' })).toMatchObject({ code: 'layout_built_in' });
      expect(await refused(env, 'layout.update', { id: copy.id, layout: withSize(11) })).toMatchObject({ reason: 'invalid_input' });
    });

    it('brings an old version back as a new one, which leaves the old one as it was', async () => {
      const copy = await make('Zeit');
      await run(env, 'layout.update', { id: copy.id, layout: withSize(10), expectedVersion: 1 });
      const restored = await run(env, 'layout.restore_version', { id: copy.id, versionNo: 1, expectedVersion: 2 });
      expect(restored).toMatchObject({ versionNo: 3 });
      expect((await run(env, 'layout.get', { id: copy.id }))['layout']).toEqual(MARIE_STANDARD_LAYOUT);
      expect(await refused(env, 'layout.restore_version', { id: copy.id, versionNo: 9, expectedVersion: 3 })).toMatchObject({ code: 'layout_not_found' });
      expect(await refused(env, 'layout.restore_version', { id: copy.id, versionNo: 1, expectedVersion: 2 })).toMatchObject({ code: 'layout_version_conflict' });
    });

    it('keeps one standard, names a layout once among the layouts that are not deleted, and refuses to delete the standard', async () => {
      const first = await make('Eins');
      const second = await make('Zwei');
      expect(await refused(env, 'layout.create', { name: 'Eins' })).toMatchObject({ code: 'layout_name_taken' });
      expect(await refused(env, 'layout.create', { name: 'marie standard' })).toMatchObject({ code: 'layout_name_taken' });
      expect(await refused(env, 'layout.rename', { id: second.id, name: 'Eins' })).toMatchObject({ code: 'layout_name_taken' });
      expect(await run(env, 'layout.rename', { id: second.id, name: 'Zwei neu' })).toMatchObject({ name: 'Zwei neu' });

      await run(env, 'layout.set_standard', { id: first.id });
      const switched = (await run(env, 'layout.set_standard', { id: second.id }))['layouts'] as Summary[];
      expect(switched.filter((entry) => entry.isStandard).map((entry) => entry.id)).toEqual([second.id]);
      expect(await refused(env, 'layout.delete', { id: second.id })).toMatchObject({ code: 'layout_is_standard' });

      expect(await run(env, 'layout.delete', { id: first.id })).toMatchObject({ deleted: true });
      expect((await layouts()).map((entry) => entry.id)).not.toContain(first.id);
      // the name is free again; a deleted layout comes back only when its name is still free
      const again = await make('Eins');
      expect(await refused(env, 'layout.delete', { id: first.id, deleted: false })).toMatchObject({ code: 'layout_name_taken' });
      await run(env, 'layout.delete', { id: again.id });
      expect(await run(env, 'layout.delete', { id: first.id, deleted: false })).toMatchObject({ deleted: false });

      const back = (await run(env, 'layout.set_standard', { id: 'marie_standard' }))['layouts'] as Summary[];
      expect(back.filter((entry) => entry.isStandard).map((entry) => entry.key)).toEqual(['marie_standard']);
    });
  });

  describe('the layout of a document', () => {
    it('freezes the built-in layout with the profile logo at the first issue and draws the page with it', async () => {
      const issued = await run(env, 'invoice.issue', { id: (await draft())['id'] });
      expect(await rendering(issued['id'])).toMatchObject({ layout: { key: 'marie_standard', data: MARIE_STANDARD_LAYOUT, logoFileId: null } });
      expect(seen.at(-1)?.layout).toEqual(MARIE_STANDARD_LAYOUT);
    });

    it('freezes the standard layout of the day (id and version) and keeps it when the layout changes later', async () => {
      const own = await make('Eigen');
      await run(env, 'layout.update', { id: own.id, layout: withSize(10), expectedVersion: 1 });
      await run(env, 'layout.set_standard', { id: own.id });
      const first = await run(env, 'invoice.issue', { id: (await draft())['id'] });
      expect(await rendering(first['id'])).toMatchObject({ layout: { layoutId: own.id, versionNo: 2, data: withSize(10) } });

      await run(env, 'layout.update', { id: own.id, layout: withSize(8), expectedVersion: 2 });
      expect(await rendering(first['id'])).toMatchObject({ layout: { layoutId: own.id, versionNo: 2, data: withSize(10) } });
      const second = await run(env, 'invoice.issue', { id: (await draft())['id'] });
      expect(await rendering(second['id'])).toMatchObject({ layout: { layoutId: own.id, versionNo: 3, data: withSize(8) } });
    });

    it('previews a draft with the standard layout, and an estimate gets the layout frozen like an invoice', async () => {
      const own = await make('Vorschau');
      await run(env, 'layout.update', { id: own.id, layout: withSize(10), expectedVersion: 1 });
      await run(env, 'layout.set_standard', { id: own.id });
      const plain = await draft();
      await run(env, 'invoice.preview', { id: plain['id'] });
      expect(seen.at(-1)?.layout).toEqual(withSize(10));

      const estimate = await run(env, 'estimate.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ name: 'Angebot', unitPrice: 500_00 }] });
      await run(env, 'estimate.preview', { id: estimate['id'] });
      expect(seen.at(-1)?.layout).toEqual(withSize(10));
      const issuedEstimate = await run(env, 'estimate.issue', { id: estimate['id'] });
      expect(await rendering(issuedEstimate['id'])).toMatchObject({ layout: { layoutId: own.id, versionNo: 2 } });
      expect(seen.at(-1)?.layout).toEqual(withSize(10));
    });

    it('gives the cancellation document the layout of the invoice it cancels, not the standard of today', async () => {
      const own = await make('Alt');
      await run(env, 'layout.update', { id: own.id, layout: withSize(10), expectedVersion: 1 });
      await run(env, 'layout.set_standard', { id: own.id });
      const invoice = await run(env, 'invoice.issue', { id: (await draft())['id'] });
      await run(env, 'layout.set_standard', { id: 'marie_standard' });
      const cancelled = await run(env, 'invoice.cancel', { id: invoice['id'], issueDate: '2026-05-12' });
      const cancellation = (cancelled['cancellation'] as { id: string }).id;
      expect(await rendering(cancellation)).toMatchObject({ layout: { layoutId: own.id, versionNo: 2, data: withSize(10) } });
      expect(seen.at(-1)?.layout).toEqual(withSize(10));
    });

    it('gives the cancellation of a document without a layout none', async () => {
      const invoice = await run(env, 'invoice.issue', { id: (await draft())['id'] });
      delete (await rendering(invoice['id']) as { layout?: unknown }).layout;
      const cancelled = await run(env, 'invoice.cancel', { id: invoice['id'], issueDate: '2026-05-12' });
      expect((await rendering((cancelled['cancellation'] as { id: string }).id))?.layout).toBeUndefined();
      expect(seen.at(-1)?.layout).toBeUndefined();
    });

    it('draws a re-issue with the layout of its snapshot, whatever the standard is by then', async () => {
      const own = await make('Erstausgabe');
      await run(env, 'layout.set_standard', { id: own.id });
      const invoice = await run(env, 'invoice.issue', { id: (await draft())['id'] });
      await run(env, 'layout.update', { id: own.id, layout: withSize(8), expectedVersion: 1 });
      await run(env, 'layout.set_standard', { id: 'marie_standard' });
      await run(env, 'invoice.reopen', { id: invoice['id'], reason: 'Tippfehler' });
      await run(env, 'invoice.draft.update', { id: invoice['id'], lines: [{ name: 'Fotoshooting (Studio)', unitPrice: 1100_00 }] });
      await run(env, 'invoice.preview', { id: invoice['id'] });
      expect(seen.at(-1)?.layout).toEqual(MARIE_STANDARD_LAYOUT);
      await run(env, 'invoice.issue', { id: invoice['id'] });
      expect(seen.at(-1)?.layout).toEqual(MARIE_STANDARD_LAYOUT);
      expect(await rendering(invoice['id'])).toMatchObject({ layout: { layoutId: own.id, versionNo: 1 } });
    });

    it('re-issues a document of before layouts with NO layout, so that its page stays what it was and nothing_changed still works', async () => {
      const invoice = await run(env, 'invoice.issue', { id: (await draft())['id'] });
      // an invoice issued before layouts: its snapshot has none
      delete (await rendering(invoice['id']) as { layout?: unknown }).layout;
      const own = await make('Neu');
      await run(env, 'layout.set_standard', { id: own.id });
      await run(env, 'invoice.reopen', { id: invoice['id'], reason: 'Tippfehler' });
      await run(env, 'invoice.preview', { id: invoice['id'] });
      expect(seen.at(-1)?.layout).toBeUndefined();
      // nothing changed: the page is the old page, byte for byte, so the check finds it
      expect(await refused(env, 'invoice.issue', { id: invoice['id'] })).toMatchObject({ code: 'nothing_changed' });
      await run(env, 'invoice.draft.update', { id: invoice['id'], lines: [{ name: 'Fotoshooting (Studio)', unitPrice: 1100_00 }] });
      await run(env, 'invoice.issue', { id: invoice['id'] });
      expect(seen.at(-1)?.layout).toBeUndefined();
      expect((await rendering(invoice['id']))?.layout).toBeUndefined();
    });
  });

  describe('the choice on the draft (slice 5)', () => {
    type Out = { id: string; layoutRef: string | null; effectiveLayout: { ref: string | null; name: string; versionNo: number | null } };
    const estimateDraft = (extra: object = {}) => run(env, 'estimate.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ name: 'Angebot', unitPrice: 500_00 }], ...extra }) as Promise<Out>;
    const invoiceDraft = (extra: object = {}) => run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', unitPrice: 1000_00 }], ...extra }) as Promise<Out>;
    const chosen = async (name: string, size: number): Promise<Summary> => {
      const own = await make(name);
      await run(env, 'layout.update', { id: own.id, layout: withSize(size), expectedVersion: 1 });
      return own;
    };

    it('previews and issues an invoice with the layout the draft chose, whatever the standard is', async () => {
      const own = await chosen('Gewählt', 10);
      const standard = await chosen('Standard', 8);
      await run(env, 'layout.set_standard', { id: standard.id });
      const created = await invoiceDraft({ layoutRef: own.id });
      expect(created).toMatchObject({ layoutRef: own.id, effectiveLayout: { ref: own.id, name: 'Gewählt', versionNo: 2 } });
      await run(env, 'invoice.preview', { id: created.id });
      expect(seen.at(-1)?.layout).toEqual(withSize(10));
      const issued = await run(env, 'invoice.issue', { id: created.id });
      expect(await rendering(created.id)).toMatchObject({ layout: { layoutId: own.id, versionNo: 2, data: withSize(10) } });
      expect(seen.at(-1)?.layout).toEqual(withSize(10));
      // issued: the choice is spent, the output names the frozen layout
      expect(issued).toMatchObject({ layoutRef: null, effectiveLayout: { ref: own.id, name: 'Gewählt', versionNo: 2 } });
      expect((await run(env, 'invoice.get', { id: created.id }))['document']).toMatchObject({ layoutRef: null, effectiveLayout: { ref: own.id, versionNo: 2 } });
    });

    it('offers the built-in layout by its key, follows the standard for null, and changes with draft_update', async () => {
      const standard = await chosen('Standard', 8);
      await run(env, 'layout.set_standard', { id: standard.id });
      const plain = await invoiceDraft();
      expect(plain).toMatchObject({ layoutRef: null, effectiveLayout: { ref: standard.id, name: 'Standard' } });
      const builtIn = (await run(env, 'invoice.draft.update', { id: plain.id, layoutRef: 'marie_standard' })) as Out;
      expect(builtIn).toMatchObject({ layoutRef: 'marie_standard', effectiveLayout: { ref: 'marie_standard', name: 'MARIE Standard', versionNo: null } });
      await run(env, 'invoice.preview', { id: plain.id });
      expect(seen.at(-1)?.layout).toEqual(MARIE_STANDARD_LAYOUT);
      // another field leaves the choice alone; null takes it back
      expect(await run(env, 'invoice.draft.update', { id: plain.id, headerText: 'Hallo' })).toMatchObject({ layoutRef: 'marie_standard' });
      expect(await run(env, 'invoice.draft.update', { id: plain.id, layoutRef: null })).toMatchObject({ layoutRef: null, effectiveLayout: { ref: standard.id } });
    });

    it('refuses a layout that is unknown or deleted with layout_not_found, on drafts of both kinds', async () => {
      const gone = await make('Weg');
      await run(env, 'layout.delete', { id: gone.id });
      const unknown = '00000000-0000-7000-8000-00000000dead';
      for (const layoutRef of [unknown, gone.id]) {
        expect(await refused(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ name: 'x', unitPrice: 100 }], layoutRef })).toMatchObject({ code: 'layout_not_found' });
        expect(await refused(env, 'estimate.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ name: 'x', unitPrice: 100 }], layoutRef })).toMatchObject({ code: 'layout_not_found' });
      }
      const invoice = await invoiceDraft();
      const estimate = await estimateDraft();
      expect(await refused(env, 'invoice.draft.update', { id: invoice.id, layoutRef: gone.id })).toMatchObject({ code: 'layout_not_found' });
      expect(await refused(env, 'estimate.draft.update', { id: estimate.id, layoutRef: unknown })).toMatchObject({ code: 'layout_not_found' });
    });

    it('falls back to the standard when the chosen layout was deleted meanwhile, in the preview and at the issue', async () => {
      const own = await chosen('Kurzlebig', 10);
      const created = await invoiceDraft({ layoutRef: own.id });
      const estimate = await estimateDraft({ layoutRef: own.id });
      await run(env, 'layout.delete', { id: own.id });
      expect((await run(env, 'invoice.get', { id: created.id }))['document']).toMatchObject({ layoutRef: own.id, effectiveLayout: { ref: 'marie_standard', name: 'MARIE Standard' } });
      await run(env, 'invoice.preview', { id: created.id });
      expect(seen.at(-1)?.layout).toEqual(MARIE_STANDARD_LAYOUT);
      await run(env, 'invoice.issue', { id: created.id });
      expect(await rendering(created.id)).toMatchObject({ layout: { key: 'marie_standard' } });
      await run(env, 'estimate.issue', { id: estimate.id });
      expect(await rendering(estimate.id)).toMatchObject({ layout: { key: 'marie_standard' } });
    });

    it('gives an estimate the same: its preview and its frozen layout are the chosen one', async () => {
      const own = await chosen('Angebote', 10);
      const standard = await chosen('Standard', 8);
      await run(env, 'layout.set_standard', { id: standard.id });
      const estimate = await estimateDraft({ layoutRef: own.id });
      expect((await run(env, 'estimate.get', { id: estimate.id }))['document']).toMatchObject({ layoutRef: own.id, effectiveLayout: { ref: own.id, name: 'Angebote' } });
      await run(env, 'estimate.preview', { id: estimate.id });
      expect(seen.at(-1)?.layout).toEqual(withSize(10));
      await run(env, 'estimate.issue', { id: estimate.id });
      expect(await rendering(estimate.id)).toMatchObject({ layout: { layoutId: own.id, versionNo: 2 } });
      expect(seen.at(-1)?.layout).toEqual(withSize(10));
    });

    it('carries the layout from an estimate to the invoice draft made from it, and to a duplicate; a deleted layout is not carried', async () => {
      const own = await chosen('Mitgenommen', 10);
      const estimate = await estimateDraft({ layoutRef: own.id });
      await run(env, 'estimate.issue', { id: estimate.id });
      const converted = (await run(env, 'estimate.convert', { id: estimate.id }))['invoice'] as Out;
      expect(converted).toMatchObject({ layoutRef: own.id, effectiveLayout: { ref: own.id, name: 'Mitgenommen' } });
      const duplicate = (await run(env, 'estimate.duplicate', { id: estimate.id })) as Out;
      expect(duplicate.layoutRef).toBe(own.id);
      // an issued estimate of the built-in layout gives the key; a duplicate of a draft keeps the draft's choice
      const builtIn = await estimateDraft({ layoutRef: 'marie_standard' });
      expect(((await run(env, 'estimate.duplicate', { id: builtIn.id })) as Out).layoutRef).toBe('marie_standard');
      await run(env, 'estimate.issue', { id: builtIn.id });
      expect((((await run(env, 'estimate.convert', { id: builtIn.id }))['invoice']) as Out).layoutRef).toBe('marie_standard');
      // the layout is deleted: later copies follow the standard
      await run(env, 'layout.delete', { id: own.id });
      expect(((await run(env, 'estimate.duplicate', { id: estimate.id })) as Out).layoutRef).toBeNull();
      expect((((await run(env, 'estimate.convert', { id: estimate.id }))['invoice']) as Out).layoutRef).toBeNull();
    });

    it('keeps the layout of the snapshot on a reopened invoice unless a layout is chosen', async () => {
      const first = await chosen('Erstausgabe', 10);
      const other = await chosen('Neuwahl', 9);
      const created = await invoiceDraft({ layoutRef: first.id });
      await run(env, 'invoice.issue', { id: created.id });
      await run(env, 'layout.set_standard', { id: other.id });
      await run(env, 'invoice.reopen', { id: created.id, reason: 'Tippfehler' });
      const reopened = (await run(env, 'invoice.get', { id: created.id }))['document'];
      expect(reopened).toMatchObject({ layoutRef: null, effectiveLayout: { ref: first.id, versionNo: 2 } });
      await run(env, 'invoice.preview', { id: created.id });
      expect(seen.at(-1)?.layout).toEqual(withSize(10));
      // a person chooses another layout for the new revision
      await run(env, 'invoice.draft.update', { id: created.id, layoutRef: other.id });
      await run(env, 'invoice.preview', { id: created.id });
      expect(seen.at(-1)?.layout).toEqual(withSize(9));
      await run(env, 'invoice.issue', { id: created.id });
      expect(await rendering(created.id)).toMatchObject({ layout: { layoutId: other.id, versionNo: 2 } });
      expect((await run(env, 'invoice.get', { id: created.id }))['document']).toMatchObject({ layoutRef: null, effectiveLayout: { ref: other.id } });
    });

    it('keeps the cancellation on the layout of its original, whatever the draft of the original once chose', async () => {
      const own = await chosen('Original', 10);
      const created = await invoiceDraft({ layoutRef: own.id });
      await run(env, 'invoice.issue', { id: created.id });
      const cancelled = await run(env, 'invoice.cancel', { id: created.id, issueDate: '2026-05-12' });
      expect(await rendering((cancelled['cancellation'] as { id: string }).id)).toMatchObject({ layout: { layoutId: own.id, versionNo: 2 } });
    });
  });

  describe('a default layout per contact (slice 6)', () => {
    type Out = { id: string; layoutRef: string | null; effectiveLayout: { ref: string | null; name: string; versionNo: number | null; source: string } };
    const invoiceDraft = (extra: object = {}) => run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', unitPrice: 1000_00 }], ...extra }) as Promise<Out>;
    const chosen = async (name: string, size: number): Promise<Summary> => {
      const own = await make(name);
      await run(env, 'layout.update', { id: own.id, layout: withSize(size), expectedVersion: 1 });
      return own;
    };
    const contactOf = async (fields: object) => ((await run(env, 'contact.update', { id: contactId, name: 'Beispiel Handels GmbH', kind: 'company', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321', ...fields }))['contact'] as { defaultLayoutRef: string | null });

    it('stores the default layout on the contact, returns it from contact.get, and refuses an unknown or deleted layout', async () => {
      const own = await chosen('Für Kunden', 10);
      expect(await contactOf({ defaultLayoutRef: own.id })).toMatchObject({ defaultLayoutRef: own.id });
      expect(((await run(env, 'contact.get', { id: contactId }))['contact'] as { defaultLayoutRef: string | null }).defaultLayoutRef).toBe(own.id);
      expect(await contactOf({ defaultLayoutRef: 'marie_standard' })).toMatchObject({ defaultLayoutRef: 'marie_standard' });
      expect(await contactOf({})).toMatchObject({ defaultLayoutRef: null });
      expect(await refused(env, 'contact.update', { id: contactId, name: 'X', kind: 'company', defaultLayoutRef: '0198c1f0-0000-7000-8000-000000000000' })).toMatchObject({ code: 'layout_not_found' });
      expect(await refused(env, 'contact.create', { name: 'Neu', defaultLayoutRef: '0198c1f0-0000-7000-8000-000000000000' })).toMatchObject({ code: 'layout_not_found' });
      await run(env, 'layout.delete', { id: own.id });
      expect(await refused(env, 'contact.update', { id: contactId, name: 'X', kind: 'company', defaultLayoutRef: own.id })).toMatchObject({ code: 'layout_not_found' });
      const created = (await run(env, 'contact.create', { name: 'Mit Layout', defaultLayoutRef: 'marie_standard' }))['contact'] as { defaultLayoutRef: string | null };
      expect(created.defaultLayoutRef).toBe('marie_standard');
    });

    it('resolves draft, then snapshot, then contact, then standard, and says where the choice comes from', async () => {
      const standard = await chosen('Standard', 8);
      const forContact = await chosen('Für Kunden', 10);
      const own = await chosen('Eigene Wahl', 9);
      await run(env, 'layout.set_standard', { id: standard.id });
      // no default on the contact: the standard
      expect(await invoiceDraft()).toMatchObject({ effectiveLayout: { ref: standard.id, source: 'standard' } });
      await contactOf({ defaultLayoutRef: forContact.id });
      // the contact's default wins over the standard; the draft's own choice wins over the contact
      const followed = await invoiceDraft();
      expect(followed).toMatchObject({ layoutRef: null, effectiveLayout: { ref: forContact.id, name: 'Für Kunden', source: 'contact' } });
      expect(await invoiceDraft({ layoutRef: own.id })).toMatchObject({ layoutRef: own.id, effectiveLayout: { ref: own.id, source: 'draft' } });
      await run(env, 'invoice.preview', { id: followed.id });
      expect(seen.at(-1)?.layout).toEqual(withSize(10));
      // a later change of the default is followed by the draft until it is issued; the issue freezes what the preview showed
      const issued = await run(env, 'invoice.issue', { id: followed.id });
      expect(await rendering(followed.id)).toMatchObject({ layout: { layoutId: forContact.id, data: withSize(10) } });
      expect(issued).toMatchObject({ layoutRef: null, effectiveLayout: { ref: forContact.id, source: 'snapshot' } });
      await contactOf({ defaultLayoutRef: own.id });
      expect((await run(env, 'invoice.get', { id: followed.id }))['document']).toMatchObject({ effectiveLayout: { ref: forContact.id, source: 'snapshot' } });
      // the built-in layout as the contact's default
      await contactOf({ defaultLayoutRef: 'marie_standard' });
      const builtIn = await invoiceDraft();
      expect(builtIn).toMatchObject({ effectiveLayout: { ref: 'marie_standard', name: 'MARIE Standard', source: 'contact' } });
      await run(env, 'invoice.preview', { id: builtIn.id });
      expect(seen.at(-1)?.layout).toEqual(MARIE_STANDARD_LAYOUT);
    });

    it('keeps the snapshot of a reopened invoice before the contact default', async () => {
      const first = await chosen('Erstausgabe', 10);
      const forContact = await chosen('Für Kunden', 9);
      const created = await invoiceDraft({ layoutRef: first.id });
      await run(env, 'invoice.issue', { id: created.id });
      await contactOf({ defaultLayoutRef: forContact.id });
      await run(env, 'invoice.reopen', { id: created.id, reason: 'Tippfehler' });
      expect((await run(env, 'invoice.get', { id: created.id }))['document']).toMatchObject({ effectiveLayout: { ref: first.id, source: 'snapshot' } });
      await run(env, 'invoice.preview', { id: created.id });
      expect(seen.at(-1)?.layout).toEqual(withSize(10));
    });

    it('falls back to the standard when the contact\'s layout was deleted, and the estimate follows the contact too', async () => {
      const standard = await chosen('Standard', 8);
      const forContact = await chosen('Für Kunden', 10);
      await run(env, 'layout.set_standard', { id: standard.id });
      await contactOf({ defaultLayoutRef: forContact.id });
      const estimate = (await run(env, 'estimate.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ name: 'Angebot', unitPrice: 500_00 }] })) as Out;
      expect(estimate).toMatchObject({ effectiveLayout: { ref: forContact.id, source: 'contact' } });
      await run(env, 'estimate.preview', { id: estimate.id });
      expect(seen.at(-1)?.layout).toEqual(withSize(10));
      await run(env, 'layout.delete', { id: forContact.id });
      expect((await run(env, 'estimate.get', { id: estimate.id }))['document']).toMatchObject({ effectiveLayout: { ref: standard.id, source: 'standard' } });
      await run(env, 'estimate.preview', { id: estimate.id });
      expect(seen.at(-1)?.layout).toEqual(withSize(8));
    });
  });

  describe('deviations per document kind (slice 5)', () => {
    const slim = ['description', 'quantityUnit', 'unitPrice', 'amount'];
    const withDeviation = { ...MARIE_STANDARD_LAYOUT, deviations: { estimate: { table: { columns: slim } } } };

    it('stores a layout with deviations, refuses a bad one with its path, and freezes the deviations with the layout', async () => {
      const own = await make('Mit Abweichung');
      await run(env, 'layout.update', { id: own.id, layout: withDeviation, expectedVersion: 1 });
      expect((await run(env, 'layout.get', { id: own.id }))['layout']).toEqual(withDeviation);
      const bad = { ...MARIE_STANDARD_LAYOUT, deviations: { receipt: { table: { columns: slim } }, estimate: { table: { columns: ['description'] } } } };
      const refusal = await refused(env, 'layout.update', { id: own.id, layout: bad, expectedVersion: 2 });
      expect(refusal).toMatchObject({ code: 'layout_invalid' });
      const details = String((refusal as { details?: string }).details);
      expect(JSON.parse(details.slice(details.indexOf('[')))).toEqual([
        { severity: 'error', code: 'unknown_value', path: 'deviations.receipt' },
        { severity: 'error', code: 'column_missing', path: 'deviations.estimate.table.columns', subject: 'quantityUnit' },
        { severity: 'error', code: 'column_missing', path: 'deviations.estimate.table.columns', subject: 'unitPrice' },
        { severity: 'error', code: 'column_missing', path: 'deviations.estimate.table.columns', subject: 'amount' },
      ]);
      await run(env, 'layout.set_standard', { id: own.id });
      const estimate = await run(env, 'estimate.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ name: 'Angebot', unitPrice: 500_00 }] });
      await run(env, 'estimate.issue', { id: estimate['id'] });
      expect(await rendering(estimate['id'] as string)).toMatchObject({ layout: { layoutId: own.id, data: withDeviation } });
    });

    it('previews a sample as the chosen kind: its title and block, with the layout and its deviations', async () => {
      const as = async (documentKind?: string): Promise<{ title: string; kind?: string | undefined; documentKind?: string | undefined; advance?: string | undefined }> => {
        const result = await run(env, 'layout.preview', { layout: withDeviation, sample: 'short', ...(documentKind !== undefined && { documentKind }) });
        expect(result['problems']).toEqual([]);
        expect(typeof result['contentBase64']).toBe('string');
        const input = seen.at(-1) as RenderInput;
        expect(input.layout).toEqual(withDeviation);
        return { title: input.printable.title, kind: input.printable.kind, documentKind: input.printable.documentKind, advance: input.printable.advanceFinal?.kind };
      };
      expect(await as()).toMatchObject({ title: 'Rechnung', kind: undefined });
      expect(await as('estimate')).toMatchObject({ title: 'Angebot', kind: 'estimate' });
      expect(await as('cancellation')).toMatchObject({ title: 'Stornorechnung', documentKind: 'cancellation' });
      expect(await as('advance')).toMatchObject({ advance: 'advance' });
      expect(await as('final')).toMatchObject({ advance: 'final' });
      expect(await refused(env, 'layout.preview', { layout: withDeviation, documentKind: 'receipt' })).toMatchObject({ reason: 'invalid_input' });
    });
  });

  describe('letter paper (slice 6)', () => {
    const storePaper = async (image: Uint8Array = sampleImagePng(210, 297, 0xee)): Promise<string> =>
      (await run(env, 'organization_logo.store', { fileName: 'paper.png', contentBase64: encodeBase64(image), purpose: 'letter_paper' }))['fileId'] as string;
    const paperLayout = (followingPages: 'same' | 'own' | 'none' = 'same', statesSeller = true): DocumentLayout => ({ ...MARIE_STANDARD_LAYOUT, letterPaper: { followingPages, statesSeller } });
    const frames = (result: Record<string, unknown>): string[] => (result['frames'] as Array<{ element: string }>).map((frame) => frame.element);

    it('stores the image with a larger limit than a logo and only as PNG or JPEG, and judges its pixels', async () => {
      const big = Buffer.concat([sampleImagePng(210, 297), Buffer.alloc(2 * 1024 * 1024)]);
      expect(await refused(env, 'organization_logo.store', { fileName: 'big.png', contentBase64: encodeBase64(big) })).toMatchObject({ code: 'file_too_large' });
      expect(await storePaper(big)).toMatch(/^[0-9a-f-]{36}$/);
      expect(await refused(env, 'organization_logo.store', { fileName: 'a4.pdf', purpose: 'letter_paper', contentBase64: encodeBase64(new TextEncoder().encode('%PDF-1.7\n')) })).toMatchObject({ code: 'unsupported_file_type' });
      expect(await refused(env, 'organization_logo.store', { fileName: 'huge.png', purpose: 'letter_paper', contentBase64: encodeBase64(sampleImagePng(6000, 5000)) })).toMatchObject({ code: 'letter_paper_too_large' });
    });

    it('refuses a letter paper that is too large for a logo when it is chosen as a logo, not only when it is drawn', async () => {
      const paper = await storePaper(sampleImagePng(5000, 3000, 0xee));
      const own = await make('Zu gross als Logo');
      expect(await refused(env, 'layout.update', { id: own.id, layout: MARIE_STANDARD_LAYOUT, logoFileId: paper, expectedVersion: 1 })).toMatchObject({ code: 'unsupported_logo' });
      expect(await refused(env, 'layout.preview', { layout: MARIE_STANDARD_LAYOUT, logoFileId: paper })).toMatchObject({ code: 'unsupported_logo' });
      expect(await run(env, 'layout.update', { id: own.id, layout: paperLayout(), letterPaperFileId: paper, expectedVersion: 1 })).toMatchObject({ versionNo: 2, letterPaperFileId: paper });
    });

    it('carries the files through update, get, copy and restore, and keeps them when update leaves them out', async () => {
      const first = await storePaper();
      const following = await storePaper(sampleImagePng(210, 297, 0xcc));
      const own = await make('Briefpapier');
      const updated = await run(env, 'layout.update', { id: own.id, layout: paperLayout('own'), letterPaperFileId: first, letterPaperFollowingFileId: following, expectedVersion: 1 });
      expect(updated).toMatchObject({ versionNo: 2, letterPaperFileId: first, letterPaperFollowingFileId: following });
      expect(await run(env, 'layout.get', { id: own.id })).toMatchObject({ letterPaperFileId: first, letterPaperFollowingFileId: following, layout: paperLayout('own') });
      expect(await run(env, 'layout.update', { id: own.id, layout: paperLayout('own'), expectedVersion: 2 })).toMatchObject({ versionNo: 3, letterPaperFileId: first, letterPaperFollowingFileId: following });
      expect(await run(env, 'layout.update', { id: own.id, layout: paperLayout('same'), letterPaperFollowingFileId: null, expectedVersion: 3 })).toMatchObject({ versionNo: 4, letterPaperFileId: first, letterPaperFollowingFileId: null });
      const copy = await make('Kopie', own.id as string);
      expect(copy).toMatchObject({ letterPaperFileId: first, letterPaperFollowingFileId: null });
      expect(await run(env, 'layout.restore_version', { id: own.id, versionNo: 2, expectedVersion: 4 })).toMatchObject({ versionNo: 5, letterPaperFileId: first, letterPaperFollowingFileId: following });
      // the built-in layout has none, and a file that is not stored is refused
      expect(await run(env, 'layout.get', { id: 'marie_standard' })).toMatchObject({ letterPaperFileId: null, letterPaperFollowingFileId: null });
      expect(await refused(env, 'layout.update', { id: own.id, layout: paperLayout(), letterPaperFileId: '00000000-0000-7000-8000-00000000dead', expectedVersion: 5 })).toMatchObject({ code: 'file_not_found' });
    });

    it('refuses a paper without the statement of the person, and warns of a ratio that is not A4', async () => {
      const paper = await storePaper();
      const own = await make('Pflicht');
      const bare = { ...paperLayout('same', false), addressField: { ...MARIE_STANDARD_LAYOUT.addressField, returnAddressLine: false } };
      const refusal = await refused(env, 'layout.update', { id: own.id, layout: bare, letterPaperFileId: paper, expectedVersion: 1 });
      expect(refusal).toMatchObject({ code: 'layout_invalid' });
      expect(String((refusal as { details?: string }).details)).toContain('seller_statement_missing');
      expect(await run(env, 'layout.update', { id: own.id, layout: { ...bare, letterPaper: { followingPages: 'same', statesSeller: true } }, letterPaperFileId: paper, expectedVersion: 1 })).toMatchObject({ versionNo: 2 });
      const square = await storePaper(sampleImagePng(100, 100));
      const preview = await run(env, 'layout.preview', { layout: paperLayout(), letterPaperFileId: square });
      expect(preview['problems']).toEqual([{ severity: 'warning', code: 'letter_paper_ratio', path: 'letterPaper', subject: 'first' }]);
      expect(preview['contentBase64']).not.toBeNull();
    });

    it('previews with the paper: no logo, contact or footer frames, the paper given to the renderer, and none when left out', async () => {
      const paper = await storePaper();
      const result = await run(env, 'layout.preview', { layout: paperLayout(), letterPaperFileId: paper, sample: 'several_pages' });
      expect(result['problems']).toEqual([]);
      expect(result['letterPaper']).toBe(true);
      expect(frames(result)).not.toEqual(expect.arrayContaining(['logo']));
      for (const gone of ['logo', 'contact', 'footer', 'footerColumn']) expect(frames(result)).not.toContain(gone);
      expect(seen.at(-1)?.letterPaper).toBeDefined();
      const without = await run(env, 'layout.preview', { layout: paperLayout() });
      expect(without['letterPaper']).toBe(false);
      expect(frames(without)).toContain('footerColumn');
      expect(seen.at(-1)?.letterPaper).toBeUndefined();
    });

    it('freezes the files at the issue and draws the issued document with them, also after the layout changed', async () => {
      const paper = await storePaper();
      const following = await storePaper(sampleImagePng(210, 297, 0xcc));
      const own = await make('Papier');
      await run(env, 'layout.update', { id: own.id, layout: paperLayout('own'), letterPaperFileId: paper, letterPaperFollowingFileId: following, expectedVersion: 1 });
      await run(env, 'layout.set_standard', { id: own.id });
      const issued = await run(env, 'invoice.issue', { id: (await draft())['id'] });
      expect(await rendering(issued['id'])).toMatchObject({ layout: { layoutId: own.id, versionNo: 2, letterPaperFileId: paper, letterPaperFollowingFileId: following } });
      expect(seen.at(-1)?.letterPaper).toBeDefined();
      expect(seen.at(-1)?.letterPaperFollowing).toBeDefined();
      await run(env, 'layout.update', { id: own.id, layout: withSize(8), letterPaperFileId: null, letterPaperFollowingFileId: null, expectedVersion: 2 });
      expect(await rendering(issued['id'])).toMatchObject({ layout: { versionNo: 2, letterPaperFileId: paper } });
      // a cancellation document takes the frozen layout of its original, paper included
      await run(env, 'invoice.cancel', { id: issued['id'], issueDate: '2026-05-12' });
      expect(seen.at(-1)?.letterPaper).toBeDefined();
    });
  });

  describe('free text fields and further images (slice 6)', () => {
    const storeImage = async (image: Uint8Array = sampleImagePng(80, 40, 0x33)): Promise<string> => (await run(env, 'organization_logo.store', { fileName: 'seal.png', contentBase64: encodeBase64(image) }))['fileId'] as string;
    const textExtra = (over: object = {}) => ({ id: 'slogan', area: 'letterhead', anchor: 'left', xMm: 82, yMm: 3, widthMm: 40, maxHeightMm: 8, kind: 'text', text: 'Beratung mit Handschlag', size: 'normal', bold: false, color: 'text', align: 'left', ...over });
    const imageExtra = { id: 'seal', area: 'bodyEnd', place: 'right', widthMm: 50, maxHeightMm: 30, spaceAboveMm: 8, kind: 'image' };
    const layoutWith = (...extras: object[]): DocumentLayout => ({ ...MARIE_STANDARD_LAYOUT, extras } as DocumentLayout);

    it('refuses an image extra without a file, and a file that is not stored', async () => {
      const own = await make('Siegel');
      const refusal = await refused(env, 'layout.update', { id: own.id, layout: layoutWith(imageExtra), expectedVersion: 1 });
      expect(refusal).toMatchObject({ code: 'layout_invalid' });
      expect(String((refusal as { details?: string }).details)).toContain('extra_image_missing');
      expect(await refused(env, 'layout.update', { id: own.id, layout: layoutWith(imageExtra), extraImageFileIds: { seal: '00000000-0000-7000-8000-00000000dead' }, expectedVersion: 1 })).toMatchObject({ code: 'file_not_found' });
      const preview = await run(env, 'layout.preview', { layout: layoutWith(imageExtra) });
      expect(preview).toMatchObject({ problems: [{ severity: 'error', code: 'extra_image_missing', path: 'extras.0', subject: 'seal' }], contentBase64: null });
    });

    it('carries the image map through update, get, copy and restore, and keeps it when update leaves it out', async () => {
      const file = await storeImage();
      const own = await make('Mit Siegel');
      const updated = await run(env, 'layout.update', { id: own.id, layout: layoutWith(textExtra(), imageExtra), extraImageFileIds: { seal: file }, expectedVersion: 1 });
      expect(updated).toMatchObject({ versionNo: 2, extraImageFileIds: { seal: file } });
      expect(await run(env, 'layout.get', { id: own.id })).toMatchObject({ extraImageFileIds: { seal: file }, layout: { extras: [{ id: 'slogan' }, { id: 'seal' }] } });
      // left out keeps it
      expect(await run(env, 'layout.update', { id: own.id, layout: layoutWith(textExtra({ text: 'Neu' }), imageExtra), expectedVersion: 2 })).toMatchObject({ versionNo: 3, extraImageFileIds: { seal: file } });
      // an entry of an id that is no image extra is dropped, and the layout without the image extra keeps no file
      expect(await run(env, 'layout.update', { id: own.id, layout: layoutWith(textExtra()), extraImageFileIds: { seal: file, ghost: file }, expectedVersion: 3 })).toMatchObject({ versionNo: 4, extraImageFileIds: {} });
      const copy = await make('Kopie', own.id as string);
      expect(copy.extraImageFileIds).toEqual({});
      expect(await run(env, 'layout.restore_version', { id: own.id, versionNo: 2, expectedVersion: 4 })).toMatchObject({ versionNo: 5, extraImageFileIds: { seal: file } });
      expect((await make('Zweite Kopie', own.id as string)).extraImageFileIds).toEqual({ seal: file });
      expect(await run(env, 'layout.get', { id: 'marie_standard' })).toMatchObject({ extraImageFileIds: {} });
    });

    it('offers the ranges and previews with the image and with a warning for cut text', async () => {
      const options = await run(env, 'layout.options', {});
      expect((options['ranges'] as Record<string, unknown>)['extrasMax']).toBe(12);
      expect((options['ranges'] as Record<string, unknown>)['extraTextLength']).toEqual({ min: 1, max: 500 });
      const file = await storeImage();
      const preview = await run(env, 'layout.preview', { layout: layoutWith(textExtra({ text: 'a\nb\nc\nd\ne\nf', size: 'larger', maxHeightMm: 6 }), imageExtra), extraImageFileIds: { seal: file } });
      expect(preview['problems']).toEqual([{ severity: 'warning', code: 'content_overflows', path: 'extras.0', subject: 'extra.slogan' }]);
      const frames = preview['frames'] as Array<{ element: string; id?: string; kind?: string; overflow?: boolean }>;
      expect(frames.find((frame) => frame.element === 'extra' && frame.id === 'seal')).toMatchObject({ kind: 'image' });
      expect(frames.find((frame) => frame.element === 'extra' && frame.id === 'slogan')).toMatchObject({ kind: 'text', overflow: true });
      expect(seen.at(-1)?.extraImages).toMatchObject({ seal: { mimeType: 'image/png' } });
    });

    it('freezes the image map at the issue, draws the issued document with it, and does not refuse an extra whose text is cut', async () => {
      const file = await storeImage();
      const own = await make('Mit Text');
      await run(env, 'layout.update', { id: own.id, layout: layoutWith(textExtra({ text: 'a\nb\nc\nd\ne\nf', size: 'larger', maxHeightMm: 6 }), imageExtra), extraImageFileIds: { seal: file }, expectedVersion: 1 });
      await run(env, 'layout.set_standard', { id: own.id });
      const issued = await run(env, 'invoice.issue', { id: (await draft())['id'] });
      expect(issued['acknowledgedWarnings'] ?? []).toEqual([]);
      expect(await rendering(issued['id'])).toMatchObject({ layout: { layoutId: own.id, versionNo: 2, extraImageFileIds: { seal: file } } });
      expect(seen.at(-1)?.extraImages).toMatchObject({ seal: { mimeType: 'image/png' } });
      // the layout changes later: the issued document keeps its image map
      await run(env, 'layout.update', { id: own.id, layout: layoutWith(), extraImageFileIds: {}, expectedVersion: 2 });
      expect(await rendering(issued['id'])).toMatchObject({ layout: { versionNo: 2, extraImageFileIds: { seal: file } } });
      await run(env, 'invoice.cancel', { id: issued['id'], issueDate: '2026-05-12' });
      expect(seen.at(-1)?.extraImages).toMatchObject({ seal: { mimeType: 'image/png' } });
      // an estimate is issued with the cut text too
      const estimate = await run(env, 'estimate.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ name: 'Angebot', unitPrice: 500_00 }] });
      expect(await run(env, 'estimate.issue', { id: estimate['id'] })).toMatchObject({ status: expect.any(String) });
    });

    it('caps extraImageFileIds at 12, aligns them in preview, and deduplicates image reads per render (H-8)', async () => {
      const file = await storeImage();
      const own = await make('Begrenzt');
      const thirteen = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`img${i}`, file]));
      expect(await refused(env, 'layout.preview', { layout: layoutWith(), extraImageFileIds: thirteen })).toMatchObject({ reason: 'invalid_input' });
      expect(await refused(env, 'layout.update', { id: own.id, layout: layoutWith(), extraImageFileIds: thirteen, expectedVersion: 1 })).toMatchObject({ reason: 'invalid_input' });

      // Unaligned keys in layout.preview are stripped before file lookup and rendering.
      const ghostId = '00000000-0000-7000-8000-00000000dead';
      const alignedPreview = await run(env, 'layout.preview', { layout: layoutWith(imageExtra), extraImageFileIds: { seal: file, ghost: ghostId } });
      expect(alignedPreview['contentBase64']).not.toBeNull();
      expect(Object.keys(seen.at(-1)?.extraImages ?? {})).toEqual(['seal']);

      // Reusing the same fileId across logo and multiple image extras reads/inflates the blob only once per render.
      const extras = [
        { ...imageExtra, id: 'seal1' },
        { ...imageExtra, id: 'seal2' },
        { ...imageExtra, id: 'seal3' },
      ];
      let reads = 0;
      const originalRead = env.files.read.bind(env.files);
      env.files.read = async (...args) => ((reads += 1), originalRead(...args));
      try {
        const dedupPreview = await run(env, 'layout.preview', {
          layout: layoutWith(...extras),
          logoFileId: file,
          extraImageFileIds: { seal1: file, seal2: file, seal3: file },
        });
        expect(dedupPreview['contentBase64']).not.toBeNull();
        // once when the choice is checked (header only, nothing inflated) and once for the render, however often the file is named
        expect(reads).toBe(2);
        expect(Object.keys(seen.at(-1)?.extraImages ?? {}).sort()).toEqual(['seal1', 'seal2', 'seal3']);
      } finally {
        env.files.read = originalRead;
      }
    });
  });
});
