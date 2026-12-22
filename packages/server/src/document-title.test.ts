/**
 * The title of a document (ADR-0068), over in-memory stores with the Austrian module and the real renderer. The database rules are in
 * packages/db/src/document-title.db.test.ts.
 */
import { decodeBase64 } from '@marie/files';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, context, refused, run, setup, user, type Env } from './invoicing-setup.js';

describe('the title of a document (in memory)', () => {
  let env: Env;
  let contactId: string;

  beforeEach(async () => {
    env = setup();
    const { austria } = await import('@marie/country-at');
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    contactId = ((await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'] as { id: string }).id;
  });

  const lines = [{ name: 'Fotoshooting', unitPrice: 1000_00 }];
  const draft = (extra: Record<string, unknown> = {}) => run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines, ...extra });
  const found = async (command: 'invoice.list' | 'estimate.list', search: string) => ((await run(env, command, { search }))['documents'] as Array<{ id: string }>).map((row) => row.id);

  it('is set on a draft, trimmed, kept by an update that does not name it, and refused with a line break', async () => {
    const made = await draft({ title: '  Sommerfest  ' });
    expect(made['title']).toBe('Sommerfest');
    expect((await run(env, 'invoice.draft.update', { id: made['id'], headerText: 'x' }))['title']).toBe('Sommerfest');
    expect((await run(env, 'invoice.draft.update', { id: made['id'], title: '' }))['title']).toBeNull();
    expect(await refused(env, 'invoice.draft.update', { id: made['id'], title: 'a\nb' })).toMatchObject({ status: 'rejected' });
    expect(await refused(env, 'document.set_title', { id: made['id'], title: 'x'.repeat(201) })).toMatchObject({ status: 'rejected' });
  });

  it('is printed at the issue, changes later without changing the PDF, and is found by the search', async () => {
    const made = await draft({ title: 'Café Sommerfest' });
    const plain = await draft();
    expect((await run(env, 'invoice.preview', { id: made['id'] }))['sha256']).not.toBe((await run(env, 'invoice.preview', { id: plain['id'] }))['sha256']);
    const issued = await run(env, 'invoice.issue', { id: made['id'] });
    expect(issued).toMatchObject({ title: 'Café Sommerfest', printedTitle: 'Café Sommerfest' });
    expect(await run(env, 'document.set_title', { id: made['id'], title: 'Winterfest' })).toEqual({ id: made['id'], title: 'Winterfest' });
    const after = (await run(env, 'invoice.get', { id: made['id'] }))['document'];
    expect(after).toMatchObject({ title: 'Winterfest', printedTitle: 'Café Sommerfest', contentHash: issued['contentHash'] });
    expect(await found('invoice.list', 'winterfest')).toEqual([made['id']]);
    expect(await found('invoice.list', 'sommerfest')).toEqual([]);
    expect(await found('invoice.list', 'fotoshooting winterfest')).toEqual([made['id']]);
  });

  it('counts as a change of a reopened invoice, and a restore keeps it', async () => {
    const issued = await run(env, 'invoice.issue', { id: (await draft())['id'] });
    const id = issued['id'] as string;
    await run(env, 'invoice.reopen', { id });
    expect(await env.executor.execute('invoice.issue', { id }, context(user, 'api', '2026-05-21T10:00:00Z'))).toMatchObject({ status: 'rejected', code: 'nothing_changed' });
    await run(env, 'document.set_title', { id, title: 'Restored' });
    await run(env, 'invoice.reopen.cancel', { id });
    expect((await run(env, 'invoice.get', { id }))['document']).toMatchObject({ title: 'Restored', printedTitle: null });
    await run(env, 'invoice.reopen', { id });
    const second = await run(env, 'invoice.issue', { id }, user, '2026-05-21T10:00:00Z');
    expect(second).toMatchObject({ revision: 2, printedTitle: 'Restored' });
    expect(decodeBase64((await run(env, 'invoice.get_file', { id }))['contentBase64'], 10_000_000).length).toBeGreaterThan(0);
  });

  it('goes with an estimate into the invoice made from it and into its copy, not onto a cancellation document', async () => {
    const estimate = await run(env, 'estimate.draft.create', { contactId, issueDate: '2026-05-10', lines, title: 'Messestand' });
    expect((await run(env, 'estimate.duplicate', { id: estimate['id'] }))['title']).toBe('Messestand');
    await run(env, 'estimate.issue', { id: estimate['id'] });
    expect(await found('estimate.list', 'messestand')).toContain(estimate['id']);
    const { invoice } = await run(env, 'estimate.convert', { id: estimate['id'], issueDate: '2026-05-11' });
    expect(invoice.title).toBe('Messestand');
    await run(env, 'invoice.issue', { id: invoice.id });
    const { cancellation } = await run(env, 'invoice.cancel', { id: invoice.id });
    expect(cancellation).toMatchObject({ title: null, printedTitle: null });
  });
});
