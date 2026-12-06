/**
 * `estimate.import_link` over in-memory stores with the real Austrian module (docs/spikes/0017-import-sevdesk-notes.md, "Estimates"): an estimate and an invoice that
 * were both brought in from another system are linked (`converted_to`), the estimate keeps its status, a second call changes nothing, several invoices may
 * come from one estimate, and documents of MARIE or of the wrong type are refused. The database guard is in packages/db/src/estimate-import-link.db.test.ts.
 */
import { type Account } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, austria, refused, run, setup, user, type Env } from './invoicing-setup.js';

const pdf = (marker: string): string => Buffer.from(`%PDF-1.4\n% original of ${marker}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`).toString('base64');

describe('estimate.import_link (in memory, Austrian module)', () => {
  let env: Env;
  let incomeId: string;
  let contactId: string;
  let nextSource = 1;
  const importer = { ...user, scopes: new Set([...user.scopes, 'import:write']) };
  const line = () => ({ description: 'Fotoshooting', quantityMilli: 1000, unit: 'piece', unitPrice: 100_00, discountBp: null, discountAmount: null, accountId: incomeId, taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 100_00, tax: 20_00 });
  const importEstimate = async (number: string, status = 'issued'): Promise<string> =>
    (
      await run(
        env,
        'estimate.import_issued',
        {
          sourceSystem: 'sevdesk', sourceKind: 'estimate', sourceId: `order-${nextSource++}`, number, contactId, buyerAddress: null, issueDate: '2019-04-02', currency: 'EUR', headerText: null, footerText: null, status,
          lines: [line()], totals: { net: 100_00, tax: 20_00, gross: 120_00 }, rateDate: '2026-05-01', pdfBase64: pdf(number),
        },
        importer,
      )
    )['id'] as string;
  const importInvoice = async (number: string): Promise<string> =>
    (
      await run(
        env,
        'invoice.import_issued',
        {
          sourceSystem: 'sevdesk', sourceKind: 'invoice', sourceId: `inv-${nextSource++}`, number, contactId, buyerAddress: null, issueDate: '2026-04-02', serviceFrom: '2026-04-01', serviceTo: '2026-04-01', dueDate: '2026-04-16',
          currency: 'EUR', headerText: null, footerText: null, lines: [line()], totals: { net: 100_00, tax: 20_00, gross: 120_00 }, relatesTo: '2026-04-02', pdfBase64: pdf(number),
        },
        importer,
      )
    )['id'] as string;
  const linksOf = async (id: string) => ((await run(env, 'estimate.get', { id }))['document'] as { links: Array<Record<string, string>> }).links.filter((link) => link['relation'] === 'converted_to');

  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    incomeId = ((await env.ledger.listAccounts({ activeOnly: false })) as Account[]).find((account) => account.templateKey === 'AT:ea.revenue_services')?.id as string;
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    contactId = ((await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'] as { id: string }).id;
  });

  it('links an imported estimate to an imported invoice, keeps its status, and changes nothing when it runs again', async () => {
    const estimateId = await importEstimate('AN-2019-0007', 'declined');
    const invoiceId = await importInvoice('RE-2026-0042');
    expect(await run(env, 'estimate.import_link', { estimateId, invoiceId }, importer)).toEqual({ estimateId, invoiceId, created: true });
    expect(await run(env, 'estimate.import_link', { estimateId, invoiceId }, importer)).toEqual({ estimateId, invoiceId, created: false });
    expect(await linksOf(estimateId)).toHaveLength(1);
    expect(((await run(env, 'estimate.get', { id: estimateId }))['document'] as { status: string }).status).toBe('declined');
    expect(((await run(env, 'invoice.get', { id: invoiceId }))['document'] as { status: string }).status).toBe('issued');
  });

  it('links several invoices to one estimate', async () => {
    const estimateId = await importEstimate('AN-2019-0008');
    await run(env, 'estimate.import_link', { estimateId, invoiceId: await importInvoice('RE-2026-0043') }, importer);
    await run(env, 'estimate.import_link', { estimateId, invoiceId: await importInvoice('RE-2026-0044') }, importer);
    expect(await linksOf(estimateId)).toHaveLength(2);
  });

  it('refuses a document of MARIE, a draft and the wrong types', async () => {
    const estimateId = await importEstimate('AN-2019-0009');
    const invoiceId = await importInvoice('RE-2026-0045');
    const ownEstimate = (await run(env, 'estimate.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ description: 'Fotoshooting', quantity: '2', unit: 'day', unitPrice: 500_00 }] }))['id'] as string;
    const ownDraft = (await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ description: 'Fotoshooting', quantity: '2', unit: 'day', unitPrice: 500_00 }] }))['id'] as string;
    expect(await refused(env, 'estimate.import_link', { estimateId: ownEstimate, invoiceId }, importer)).toMatchObject({ code: 'invalid_input' });
    expect(await refused(env, 'estimate.import_link', { estimateId, invoiceId: ownDraft }, importer)).toMatchObject({ code: 'invalid_input' });
    expect(await refused(env, 'estimate.import_link', { estimateId: invoiceId, invoiceId: estimateId }, importer)).toMatchObject({ code: 'invalid_input' });
    expect(await refused(env, 'estimate.import_link', { estimateId, invoiceId: '00000000-0000-7000-8000-0000000000ff' }, importer)).toMatchObject({ code: 'not_found' });
    expect(await linksOf(estimateId)).toHaveLength(0);
  });

  it('needs the import scope', async () => {
    const estimateId = await importEstimate('AN-2019-0010');
    const invoiceId = await importInvoice('RE-2026-0046');
    expect(await refused(env, 'estimate.import_link', { estimateId, invoiceId })).toMatchObject({ reason: 'forbidden' });
  });
});
