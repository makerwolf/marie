/**
 * The items catalogue over in-memory stores (ADR-0036 slice 1): the commands, the search, the version check, the delete refusal and what a line
 * does with `itemId`. The PostgreSQL repository and the database rules are in packages/db/src/items.db.test.ts.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, agent, austria, refused, run, setup, type Env } from './invoicing-setup.js';
import { type Account } from '@marie/ledger';

describe('items catalogue (in memory)', () => {
  let env: Env;
  let incomeId: string;

  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    const list = await env.ledger.listAccounts({ activeOnly: false });
    incomeId = (list.find((account: Account) => account.templateKey === 'AT:ea.revenue_services') as Account).id;
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
  });

  const newItem = async (extra: Record<string, unknown> = {}) =>
    (await run(env, 'item.create', { name: 'Fotoshooting', unit: 'hour', unitPriceNet: 120_00, ...extra }))['item'] as Record<string, any>;
  const newContact = async (extra: Record<string, unknown> = {}) =>
    (await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321', ...extra }))['contact'] as Record<string, any>;
  const draftWith = async (contactId: string, line: Record<string, unknown>) =>
    run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', unitPrice: 100_00, ...line }] });

  it('creates, reads, changes with the version, archives and restores an item; the agent may do it alone (risk draft)', async () => {
    const created = await newItem({ number: 'A-1', description: 'Zwei Stunden vor Ort', accountId: incomeId, taxCodeKey: 'AT:vat.standard' });
    expect(created).toMatchObject({ number: 'A-1', name: 'Fotoshooting', unit: 'hour', unitPriceNet: 120_00, accountId: incomeId, version: 1, archivedAt: null });
    expect(await run(env, 'item.get', { id: created['id'] })).toMatchObject({ item: { id: created['id'] }, inUse: false });
    const changed = (await run(env, 'item.update', { id: created['id'], expectedVersion: 1, number: 'A-1', name: 'Fotoshooting groß', unit: 'day', unitPriceNet: 900_00 }))['item'];
    expect(changed).toMatchObject({ name: 'Fotoshooting groß', unit: 'day', unitPriceNet: 900_00, accountId: null, taxCodeKey: null, description: null, version: 2 });
    expect(await refused(env, 'item.update', { id: created['id'], expectedVersion: 1, name: 'x', unitPriceNet: 1 })).toMatchObject({ code: 'item_version_conflict' });
    const archived = (await run(env, 'item.archive', { id: created['id'] }))['item'];
    expect(archived).toMatchObject({ version: 3 });
    expect(archived['archivedAt']).not.toBeNull();
    expect((await run(env, 'item.list', {}))['items']).toEqual([]);
    expect((await run(env, 'item.list', { includeArchived: true }))['items']).toHaveLength(1);
    expect((await run(env, 'item.restore', { id: created['id'] }))['item']).toMatchObject({ archivedAt: null });
    const byAgent = await env.executor.execute('item.create', { name: 'Agentenartikel', unitPriceNet: 5_00 }, { actor: agent, channel: 'mcp', organizationId: '00000000-0000-7000-8000-000000000001', now: new Date('2026-05-20T10:00:00Z') });
    expect(byAgent.status).toBe('executed');
  });

  it('takes a unit the person names, on an item and on a line, and refuses a name without it and it without a name', async () => {
    const night = await newItem({ name: 'Ferienwohnung', unit: 'own', unitName: ' Nacht ' });
    expect(night).toMatchObject({ unit: 'own', unitName: 'Nacht' });
    expect(await newItem({ name: 'Parkett', unit: 'm2' })).toMatchObject({ unit: 'm2', unitName: null });
    expect((await run(env, 'item.update', { id: night['id'], expectedVersion: 1, name: 'Ferienwohnung', unit: 'week', unitPriceNet: 1 }))['item']).toMatchObject({ unit: 'week', unitName: null });
    expect(await refused(env, 'item.create', { name: 'x', unitPriceNet: 1, unit: 'own' })).toMatchObject({ code: 'invalid_input' });
    expect(await refused(env, 'item.create', { name: 'x', unitPriceNet: 1, unit: 'm2', unitName: 'Nacht' })).toMatchObject({ code: 'invalid_input' });
    expect(await refused(env, 'item.create', { name: 'x', unitPriceNet: 1, unit: 'own', unitName: 'x'.repeat(21) })).toMatchObject({ reason: 'invalid_input' });

    const contact = await newContact();
    const draft = await draftWith(contact['id'], { unit: 'own', unitName: 'Nacht', quantity: '3' });
    expect(draft['lines'][0]).toMatchObject({ unit: 'own', unitName: 'Nacht', net: 300_00 });
    // a change of the header computes the lines again from what is stored
    expect((await run(env, 'invoice.draft.update', { id: draft['id'], serviceTo: '2026-05-03' }))['lines'][0]).toMatchObject({ unit: 'own', unitName: 'Nacht' });
    expect(await refused(env, 'invoice.draft.create', { contactId: contact['id'], lines: [{ name: 'x', unitPrice: 1, unit: 'own' }] })).toMatchObject({ code: 'invalid_line' });
    expect(await refused(env, 'invoice.draft.create', { contactId: contact['id'], lines: [{ name: 'x', unitPrice: 1, unitName: 'Nacht' }] })).toMatchObject({ code: 'invalid_line' });

    // an estimate, its copy and the invoice made from it
    const estimate = await run(env, 'estimate.draft.create', { contactId: contact['id'], issueDate: '2026-05-10', lines: [{ name: 'Ferienwohnung', unitPrice: 80_00, unit: 'own', unitName: 'Nacht' }, { name: 'Parkett', unitPrice: 45_00, unit: 'm2', quantity: '12,5' }] });
    const units = (lines: Array<{ unit: string; unitName: string | null }>) => lines.map((line) => [line.unit, line.unitName]);
    const both = [['own', 'Nacht'], ['m2', null]];
    expect(units(estimate['lines'])).toEqual(both);
    expect(units((await run(env, 'estimate.duplicate', { id: estimate['id'] }))['lines'])).toEqual(both);
    await run(env, 'estimate.issue', { id: estimate['id'] });
    expect(units((await run(env, 'estimate.convert', { id: estimate['id'] }))['invoice']['lines'])).toEqual(both);
  });

  it('keeps the number unique among items, refuses an unknown or non-income account and an unknown item', async () => {
    await newItem({ number: 'A-1' });
    expect(await refused(env, 'item.create', { name: 'Zweiter', unitPriceNet: 1, number: 'A-1' })).toMatchObject({ code: 'item_number_taken' });
    const other = await newItem({ name: 'Anderer', number: 'A-2' });
    expect(await refused(env, 'item.update', { id: other['id'], expectedVersion: 1, name: 'Anderer', unitPriceNet: 1, number: 'A-1' })).toMatchObject({ code: 'item_number_taken' });
    // no number is not a clash
    await newItem({ name: 'Ohne Nummer 1' });
    await newItem({ name: 'Ohne Nummer 2' });
    expect(await refused(env, 'item.create', { name: 'x', unitPriceNet: 1, accountId: crypto.randomUUID() })).toMatchObject({ code: 'account_not_found' });
    const expense = (await env.ledger.listAccounts({ activeOnly: true })).find((account: Account) => account.kind === 'expense') as Account;
    expect(await refused(env, 'item.create', { name: 'x', unitPriceNet: 1, accountId: expense.id })).toMatchObject({ code: 'invalid_input' });
    expect(await refused(env, 'item.get', { id: crypto.randomUUID() })).toMatchObject({ code: 'item_not_found' });
    expect(await refused(env, 'item.archive', { id: crypto.randomUUID() })).toMatchObject({ code: 'item_not_found' });
  });

  it('searches number, name and description without regard to accents or case, and pages by name', async () => {
    await newItem({ name: 'Müller Beratung', number: 'B-10' });
    await newItem({ name: 'Porträt', description: 'Studio, Beleuchtung inklusive' });
    await newItem({ name: 'Zeitaufwand' });
    const names = async (input: Record<string, unknown>) => ((await run(env, 'item.list', input))['items'] as Array<{ name: string }>).map((item) => item.name);
    expect(await names({ search: 'muller' })).toEqual(['Müller Beratung']);
    expect(await names({ search: 'b-10' })).toEqual(['Müller Beratung']);
    expect(await names({ search: 'BELEUCHTUNG' })).toEqual(['Porträt']);
    expect(await names({ search: 'nichts' })).toEqual([]);
    const page = await run(env, 'item.list', { limit: 2 });
    expect(page['items']).toHaveLength(2);
    expect(page['next']).not.toBeNull();
    expect(await names({ limit: 2, after: page['next'] })).toEqual(['Zeitaufwand']);
  });

  it('a line remembers its item, which changes no amount; the item is not copied; the line survives the header being changed and a cancellation copy', async () => {
    const item = await newItem({ unitPriceNet: 120_00 });
    const contact = await newContact();
    const draft = await draftWith(contact['id'], { itemId: item['id'], unitPrice: 77_00 });
    expect(draft['lines'][0]).toMatchObject({ itemId: item['id'], unitPrice: 77_00, net: 77_00, taxCodeKey: 'AT:vat.standard', name: 'Fotoshooting' });
    expect(await run(env, 'item.get', { id: item['id'] })).toMatchObject({ inUse: true });
    // a line without an item has itemId null
    const plain = await draftWith(contact['id'], {});
    expect(plain['lines'][0]['itemId']).toBeNull();
    // the header changes: lines are computed again and keep the item
    const moved = await run(env, 'invoice.draft.update', { id: draft['id'], serviceTo: '2026-05-03' });
    expect(moved['lines'][0]['itemId']).toBe(item['id']);
    // an archived item stays on a line that is kept, but cannot be put on a new one
    await run(env, 'item.archive', { id: item['id'] });
    const again = await run(env, 'invoice.draft.update', { id: draft['id'], serviceTo: '2026-05-04' });
    expect(again['lines'][0]['itemId']).toBe(item['id']);
    expect(await refused(env, 'invoice.draft.create', { contactId: contact['id'], lines: [{ name: 'x', unitPrice: 1_00, itemId: item['id'] }] })).toMatchObject({ code: 'item_archived' });
    expect(await refused(env, 'invoice.draft.create', { contactId: contact['id'], lines: [{ name: 'x', unitPrice: 1_00, itemId: crypto.randomUUID() }] })).toMatchObject({ code: 'item_not_found' });
    // issued, then cancelled: the cancellation document keeps the item on its lines
    const issued = await run(env, 'invoice.issue', { id: draft['id'] });
    expect(issued['lines'][0]['itemId']).toBe(item['id']);
    const cancelled = await run(env, 'invoice.cancel', { id: issued['id'] });
    expect(cancelled['cancellation']['lines'][0]).toMatchObject({ itemId: item['id'], net: -77_00 });
  });

  it('refuses to delete an item a line uses, also an archived one, and deletes an unused item', async () => {
    const used = await newItem({ name: 'Benutzt' });
    const unused = await newItem({ name: 'Unbenutzt' });
    await draftWith((await newContact())['id'], { itemId: used['id'] });
    expect(await refused(env, 'item.delete', { id: used['id'] })).toMatchObject({ code: 'item_in_use' });
    await run(env, 'item.archive', { id: used['id'] });
    expect(await refused(env, 'item.delete', { id: used['id'] })).toMatchObject({ code: 'item_in_use' });
    expect(await run(env, 'item.delete', { id: unused['id'] })).toEqual({ id: unused['id'] });
    expect(await refused(env, 'item.get', { id: unused['id'] })).toMatchObject({ code: 'item_not_found' });
  });

  it('uses the preferred tax code only where the resolver offers it (ADR-0036 point 4): the line code wins, then the preferred, then the resolver default', async () => {
    const contact = await newContact();
    const suggestion = await run(env, 'invoice.tax_suggestion', { contactId: contact['id'], serviceTo: '2026-05-02' });
    const offered = (suggestion['suggestions'] as Array<{ taxCodeKey: string; isDefault: boolean }>).map((entry) => entry.taxCodeKey);
    expect(offered).toContain('AT:vat.standard');
    const standard = await newItem({ name: 'Standard', taxCodeKey: 'AT:vat.standard' });
    expect((await draftWith(contact['id'], { itemId: standard['id'] }))['lines'][0]['taxCodeKey']).toBe('AT:vat.standard');
    // a code the resolver does not offer for this customer is ignored: an EU business customer gets the cross-border code whatever the item says
    const eu = await newContact({ name: 'Société Exemple', country: 'FR', vatId: 'FR12345678901', isBusiness: true });
    const euOffered = ((await run(env, 'invoice.tax_suggestion', { contactId: eu['id'], serviceTo: '2026-05-02' }))['suggestions'] as Array<{ taxCodeKey: string }>).map((entry) => entry.taxCodeKey);
    expect(euOffered).not.toContain('AT:vat.standard');
    expect((await draftWith(eu['id'], { itemId: standard['id'] }))['lines'][0]).toMatchObject({ taxCodeKey: 'AT:vat.out_of_scope.eu_b2b_service', tax: 0 });
    // the code on the line beats the item, the item's code beats the default when it is offered
    expect(offered).toContain('AT:vat.reduced_10');
    const reduced = await newItem({ name: 'Ermäßigt', taxCodeKey: 'AT:vat.reduced_10' });
    expect((await draftWith(contact['id'], { itemId: reduced['id'] }))['lines'][0]).toMatchObject({ taxCodeKey: 'AT:vat.reduced_10', rateBp: 1000 });
    expect((await draftWith(contact['id'], { itemId: reduced['id'], taxCodeKey: 'AT:vat.standard' }))['lines'][0]['taxCodeKey']).toBe('AT:vat.standard');
    // a preferred code that is not offered falls back to the default
    expect(offered).not.toContain('AT:vat.reverse_charge.foreign_service');
    const foreign = await newItem({ name: 'Fremd', taxCodeKey: 'AT:vat.reverse_charge.foreign_service' });
    expect((await draftWith(contact['id'], { itemId: foreign['id'] }))['lines'][0]['taxCodeKey']).toBe('AT:vat.standard');
  });
});
