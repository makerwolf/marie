/** The company logo in memory: storing, setting and removing it, what is refused, and that an issued invoice keeps the logo of its day. */
import { base64Length, decodeBase64, encodeBase64 } from '@marie/files';
import { MAX_LETTER_PAPER_BYTES } from '@marie/invoicing';
import { sampleCmykJpeg, sampleImagePng, samplePdf } from '@marie/files/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { ORG, PROFILE, austria, refused, run, setup, type Env } from './invoicing-setup.js';

const hasImage = (bytes: Uint8Array): boolean => Buffer.from(bytes).toString('latin1').includes('/Subtype /Image');

describe('company logo (in memory, real renderer)', () => {
  let env: Env;
  const store = (bytes: Uint8Array, fileName = 'logo.png') => run(env, 'organization_logo.store', { fileName, contentBase64: encodeBase64(bytes) });
  const draft = async () => {
    const contact = ((await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'] as { id: string }).id;
    return run(env, 'invoice.draft.create', { contactId: contact, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ description: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: 1000_00 }] });
  };

  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
  });

  it('sets and removes the logo as new profile versions', async () => {
    const { fileId } = await store(sampleImagePng());
    expect((await store(sampleImagePng(), 'again.png'))['fileId']).toBe(fileId);
    const set = await run(env, 'organization_profile.set', { ...PROFILE, logoFileId: fileId });
    expect(set['profile']).toMatchObject({ logoFileId: fileId });
    expect((await run(env, 'organization_profile.get', {}))['current']).toMatchObject({ logoFileId: fileId });
    const removed = await run(env, 'organization_profile.set', { ...PROFILE, logoFileId: null });
    expect(removed['profile']).toMatchObject({ logoFileId: null });
    const history = (await run(env, 'organization_profile.get', { includeHistory: true }))['history'] as Array<{ logoFileId: string | null }>;
    expect(history.map((version) => version.logoFileId)).toEqual([null, fileId, null]);
  });

  it('refuses other types, a CMYK JPEG, too many bytes, an unknown file and a logo set without being stored first', async () => {
    expect(await refused(env, 'organization_logo.store', { fileName: 'a.pdf', contentBase64: encodeBase64(samplePdf()) })).toMatchObject({ code: 'unsupported_file_type' });
    expect(await refused(env, 'organization_logo.store', { fileName: 'a.jpg', contentBase64: encodeBase64(sampleCmykJpeg()) })).toMatchObject({ code: 'unsupported_logo' });
    expect(await refused(env, 'organization_logo.store', { fileName: 'big.png', contentBase64: encodeBase64(Buffer.concat([sampleImagePng(), Buffer.alloc(1024 * 1024)])) })).toMatchObject({ code: 'file_too_large' });
    expect(await refused(env, 'organization_profile.set', { ...PROFILE, logoFileId: '00000000-0000-7000-8000-00000000dead' })).toMatchObject({ code: 'file_not_found' });
    // a real JPEG (three components) is fine
    const rgb = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x10, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
    expect(await store(rgb, 'logo.jpg')).toHaveProperty('fileId');
  });

  it('prints the logo on the preview and on the issued invoice, and the issued invoice keeps the logo id when the profile changes', async () => {
    const plain = await draft();
    const without = decodeBase64((await run(env, 'invoice.preview', { id: plain['id'] }))['contentBase64'], 10_000_000);
    expect(hasImage(without)).toBe(false);

    const { fileId } = await store(sampleImagePng());
    await run(env, 'organization_profile.set', { ...PROFILE, logoFileId: fileId });
    const withLogo = decodeBase64((await run(env, 'invoice.preview', { id: plain['id'] }))['contentBase64'], 10_000_000);
    expect(hasImage(withLogo)).toBe(true);

    const issued = await run(env, 'invoice.issue', { id: plain['id'] });
    expect(issued['organizationSnapshot']).toMatchObject({ logoFileId: fileId });
    const issuedBytes = decodeBase64((await run(env, 'invoice.get_file', { id: issued['id'] }))['contentBase64'], 10_000_000);
    expect(hasImage(issuedBytes)).toBe(true);

    await run(env, 'organization_profile.set', { ...PROFILE, legalName: 'Neuer Name e.U.', logoFileId: null });
    const after = (await run(env, 'invoice.get', { id: issued['id'] }))['document'];
    expect(after['organizationSnapshot']).toMatchObject({ logoFileId: fileId, legalName: PROFILE.legalName });
  });

  it('rejects oversized contentBase64 at schema validation before audit hashing', async () => {
    const before = env.audit.events(ORG).length;
    const tooLong = 'A'.repeat(base64Length(MAX_LETTER_PAPER_BYTES) + 4);
    await expect(refused(env, 'organization_logo.store', { fileName: 'huge.png', contentBase64: tooLong })).resolves.toMatchObject({
      status: 'rejected',
      reason: 'invalid_input',
    });
    expect(env.audit.events(ORG)).toHaveLength(before);
  });
});
