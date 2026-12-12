/**
 * `invoice.import_issued` with a discount on the whole document (ADR-0037, "As built (2026-12-12)"), over in-memory stores with the real Austrian
 * module: the lines are before the discount, the totals after it, the tax is worked out again; totals that are not what the discount gives are refused;
 * an advance invoice takes none.
 */
import { type Account } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, austria, refused, run, setup, user, type Env } from './invoicing-setup.js';

describe('invoice.import_issued with a discount on the whole document (in memory, Austrian module)', () => {
  let env: Env;
  let incomeId: string;
  let nextSource = 1;
  const importer = { ...user, scopes: new Set([...user.scopes, 'import:write']) };
  const line = (net: number) => ({ description: 'Leistung', quantityMilli: 1000, unit: 'piece', unitPrice: net, discountBp: null, discountAmount: null, accountId: incomeId, taxCodeKey: 'AT:vat.standard', rateBp: 2000, net, tax: Math.round(net / 5) });
  const input = (number: string, extra: Record<string, unknown> = {}) => ({
    sourceSystem: 'sevdesk',
    sourceKind: 'invoice',
    sourceId: `inv-${nextSource++}`,
    number,
    contactId: null,
    buyerAddress: 'Beispiel Handels GmbH\nMusterstraße 12\n1010 Wien',
    issueDate: '2026-04-02',
    serviceFrom: '2026-04-01',
    serviceTo: '2026-04-01',
    dueDate: '2026-04-16',
    currency: 'EUR',
    headerText: null,
    footerText: null,
    lines: [line(450_00), line(250_00)],
    totals: { net: 600_00, tax: 120_00, gross: 720_00 },
    relatesTo: '2026-04-02',
    ...extra,
  });

  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    incomeId = ((await env.ledger.listAccounts({ activeOnly: false })) as Account[]).find((account) => account.templateKey === 'AT:ea.revenue_services')?.id as string;
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
  });

  it('keeps the lines before the discount and the totals after it', async () => {
    const made = await run(env, 'invoice.import_issued', input('RE-2026-0101', { discount: { amount: 100_00 } }), importer);
    const got = (await run(env, 'invoice.get', { id: made['id'] }))['document'];
    expect(got).toMatchObject({ discount: { amount: 100_00 }, totals: { discountNet: 100_00, net: 600_00, tax: 120_00, gross: 720_00 } });
    expect((got['lines'] as Array<Record<string, number>>).map((l) => l['documentDiscountNet'])).toEqual([64_29, 35_71]);
  });

  it('refuses totals that are not what the discount gives, a discount above the lines, and a discount on an advance invoice', async () => {
    expect(await refused(env, 'invoice.import_issued', input('RE-2026-0102', { discount: { amount: 100_00 }, totals: { net: 700_00, tax: 140_00, gross: 840_00 } }), importer)).toMatchObject({ code: 'validation_failed' });
    expect(await refused(env, 'invoice.import_issued', input('RE-2026-0103', { discount: { amount: 900_00 }, totals: { net: 0, tax: 0, gross: 0 } }), importer)).toMatchObject({ code: 'invalid_input' });
    expect(await refused(env, 'invoice.import_issued', input('RE-2026-0104', { discount: { amount: 100_00 }, importedAs: 'advance_invoice' }), importer)).toMatchObject({ code: 'document_discount_not_allowed' });
  });

  it('imports an invoice without a discount as before', async () => {
    const made = await run(env, 'invoice.import_issued', input('RE-2026-0105', { totals: { net: 700_00, tax: 140_00, gross: 840_00 } }), importer);
    expect(((await run(env, 'invoice.get', { id: made['id'] }))['document'] as Record<string, unknown>)['discount']).toBeNull();
  });
});
