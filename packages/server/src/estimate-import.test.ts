/**
 * `estimate.import_issued` over in-memory stores with the real Austrian module (docs/spikes/0017-import-sevdesk-notes.md, "Estimates"): an issued estimate of origin
 * import with the number of the other system, the status the other system had, no validity, the tax codes checked on the date the caller gives, one estimate per
 * source record, a number that exists is refused. The database rules are in packages/db/src/estimate-import.db.test.ts.
 */
import { decodeBase64 } from '@marie/files';
import { type Account } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, austria, refused, run, setup, user, type Env } from './invoicing-setup.js';

const pdf = (marker: string): Uint8Array => new TextEncoder().encode(`%PDF-1.4\n% original of ${marker}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`);

describe('estimate.import_issued (in memory, Austrian module)', () => {
  let env: Env;
  let incomeId: string;
  let contactId: string;
  let nextSource = 1;
  const importer = { ...user, scopes: new Set([...user.scopes, 'import:write']) };
  const input = (number: string, extra: Record<string, unknown> = {}) => ({
    sourceSystem: 'sevdesk',
    sourceKind: 'estimate',
    sourceId: `order-${nextSource++}`,
    number,
    contactId,
    buyerAddress: 'Beispiel Handels GmbH\nMusterstraße 12\n1010 Wien',
    issueDate: '2019-04-02',
    currency: 'EUR',
    headerText: null,
    footerText: null,
    status: 'issued',
    lines: [{ description: 'Fotoshooting', quantityMilli: 1000, unit: 'piece', unitPrice: 100_00, discountBp: null, discountAmount: null, accountId: incomeId, taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 100_00, tax: 20_00 }],
    totals: { net: 100_00, tax: 20_00, gross: 120_00 },
    rateDate: '2026-05-01',
    pdfBase64: Buffer.from(pdf('x')).toString('base64'),
    ...extra,
  });

  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    incomeId = ((await env.ledger.listAccounts({ activeOnly: false })) as Account[]).find((account) => account.templateKey === 'AT:ea.revenue_services')?.id as string;
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    contactId = ((await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'] as { id: string }).id;
  });

  it('makes an issued estimate with the old number and the original bytes, no snapshot and no validity; the status comes from the caller', async () => {
    const made = await run(env, 'estimate.import_issued', input('AN-2019-0007'), importer);
    expect(made).toMatchObject({ created: true, number: 'AN-2019-0007', status: 'issued', fileStored: true, fileShared: false, retentionBasis: 'record_date' });
    const got = (await run(env, 'estimate.get', { id: made['id'] }))['document'];
    expect(got).toMatchObject({ type: 'estimate', origin: 'import', number: 'AN-2019-0007', status: 'issued', validUntil: null, expired: false, issueDate: '2019-04-02', buyerAddress: 'Beispiel Handels GmbH\nMusterstraße 12\n1010 Wien', totals: { net: 100_00, tax: 20_00, gross: 120_00 } });
    expect(got['contactSnapshot']).toBeNull();
    expect(decodeBase64((await run(env, 'invoice.get_file', { id: made['id'] }))['contentBase64'], 10_000_000)).toEqual(pdf('x'));
    for (const [status, number] of [['accepted', 'AN-2019-0008'], ['declined', 'AN-2019-0009']] as const) {
      expect((await run(env, 'estimate.import_issued', input(number, { status }), importer))['status']).toBe(status);
    }
  });

  it('changes nothing when it runs again for the same source record', async () => {
    const first = input('AN-2019-0010');
    const made = await run(env, 'estimate.import_issued', first, importer);
    const again = await run(env, 'estimate.import_issued', first, importer);
    expect(again).toMatchObject({ created: false, id: made['id'], number: 'AN-2019-0010' });
    expect(((await run(env, 'estimate.list', {}))['documents'] as unknown[]).length).toBe(1);
  });

  it('refuses a number that exists, a tax code the rate date does not know, a total that is not the sum and a foreign currency', async () => {
    await run(env, 'estimate.import_issued', input('AN-2019-0007'), importer);
    expect(await refused(env, 'estimate.import_issued', input('AN-2019-0007'), importer)).toMatchObject({ code: 'number_conflict' });
    expect(await refused(env, 'estimate.import_issued', input('AN-2019-0011', { rateDate: undefined }), importer)).toMatchObject({ code: 'outside_knowledge' });
    expect(await refused(env, 'estimate.import_issued', input('AN-2019-0012', { lines: [{ ...input('x').lines[0], taxCodeKey: 'AT:no.such' }] }), importer)).toMatchObject({ code: 'tax_code_not_allowed' });
    expect(await refused(env, 'estimate.import_issued', input('AN-2019-0013', { totals: { net: 100_00, tax: 20_00, gross: 130_00 } }), importer)).toMatchObject({ code: 'validation_failed' });
    expect(await refused(env, 'estimate.import_issued', input('AN-2019-0014', { currency: 'USD' }), importer)).toMatchObject({ code: 'foreign_currency_unsupported' });
    expect(await refused(env, 'estimate.import_issued', input('AN-2019-0015', { pdfBase64: Buffer.from('not a pdf').toString('base64') }), importer)).toMatchObject({ code: expect.any(String) });
  });

  it('finds the numbers that exist, with their origin and reference', async () => {
    await run(env, 'estimate.import_issued', input('AN-2019-0007'), importer);
    const found = (await run(env, 'estimate.find_by_number', { numbers: ['AN-2019-0007', 'AN-2019-0008'] }))['found'];
    expect(found).toEqual([expect.objectContaining({ number: 'AN-2019-0007', origin: 'import', reference: { sourceSystem: 'sevdesk', sourceKind: 'estimate', sourceId: expect.any(String) } })]);
  });

  it('comes in without a contact and without a file, with the printed address', async () => {
    const made = await run(env, 'estimate.import_issued', input('AN-2019-0016', { contactId: null, pdfBase64: undefined }), importer);
    expect(made).toMatchObject({ created: true, fileStored: false, retentionBasis: null });
    expect((await run(env, 'estimate.get', { id: made['id'] }))['document']).toMatchObject({ contactId: null, pdfFileId: null });
  });
  it('takes a discount on the whole document: the lines are before it, the totals after it, and the tax is that of the reduced net', async () => {
    const made = await run(env, 'estimate.import_issued', input('AN-2019-0030', { discount: { amount: 10_00 }, totals: { net: 90_00, tax: 18_00, gross: 108_00 } }), importer);
    const got = (await run(env, 'estimate.get', { id: made['id'] }))['document'];
    expect(got).toMatchObject({ discount: { amount: 10_00 }, totals: { discountNet: 10_00, net: 90_00, tax: 18_00, gross: 108_00 } });
    expect(got['lines'][0]).toMatchObject({ documentDiscountNet: 10_00, net: 90_00, tax: 18_00, gross: 108_00 });
    // totals that are not what the discount gives are refused, as totals that do not match the lines are
    expect(await refused(env, 'estimate.import_issued', input('AN-2019-0031', { discount: { amount: 10_00 }, totals: { net: 100_00, tax: 20_00, gross: 120_00 } }), importer)).toMatchObject({ code: 'validation_failed' });
    expect(await refused(env, 'estimate.import_issued', input('AN-2019-0032', { discount: { amount: 200_00 }, totals: { net: 0, tax: 0, gross: 0 } }), importer)).toMatchObject({ code: 'invalid_input' });
  });
});
