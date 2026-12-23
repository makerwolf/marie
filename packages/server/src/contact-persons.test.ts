/**
 * Contact persons of a contact and the contact's address for e-invoices (ADR-0071, slice 1), over in-memory stores.
 * Tenant isolation and the database rules are in packages/db/src/contact-persons.db.test.ts.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { ORG, agent, refused, run, setup, type Env } from './invoicing-setup.js';

describe('contact persons and e-invoice fields (in memory)', () => {
  let env: Env;
  let contactId: string;
  const create = async (extra: Record<string, unknown> = {}) => (await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', ...extra }))['contact'] as Record<string, any>;
  const person = async (fields: Record<string, unknown>) => (await run(env, 'contact_person.create', { contactId, ...fields }))['person'] as Record<string, any>;
  const listNames = async (search: string) => ((await run(env, 'contact.list', { search }))['contacts'] as Array<Record<string, any>>).map((c) => c['name']);

  beforeEach(async () => {
    env = setup();
    contactId = (await create())['id'];
  });

  it('adds, changes, archives, restores and deletes a person; contact.get returns the ones not archived', async () => {
    const anna = await person({ name: 'Anna Berger', function: 'Einkauf', email: 'anna@beispiel.example', forEstimates: true });
    const accounts = await person({ department: 'Buchhaltung', forInvoices: true });
    expect(anna).toMatchObject({ contactId, name: 'Anna Berger', department: null, forInvoices: false, forEstimates: true, archivedAt: null });

    const changed = await run(env, 'contact_person.update', { id: anna['id'], name: 'Anna Berger-Huber', email: 'anna@beispiel.example' });
    expect(changed['person']).toMatchObject({ name: 'Anna Berger-Huber', function: null, forEstimates: false });
    expect(changed['changedFields']).toEqual(['name', 'function', 'forEstimates']);

    await run(env, 'contact_person.archive', { id: anna['id'] });
    const names = async (name: string, input: Record<string, unknown>) => ((await run(env, name, input))['persons'] as Array<Record<string, any>>).map((p) => p['name'] ?? p['department']);
    expect(await names('contact.get', { id: contactId })).toEqual(['Buchhaltung']);
    expect(await names('contact_person.list', { contactId })).toEqual(['Buchhaltung']);
    expect(await names('contact_person.list', { contactId, includeArchived: true })).toEqual(['Anna Berger-Huber', 'Buchhaltung']);
    expect((await run(env, 'contact_person.restore', { id: anna['id'] }))['person']).toMatchObject({ archivedAt: null });

    await run(env, 'contact_person.delete', { id: accounts['id'] });
    expect(await names('contact_person.list', { contactId, includeArchived: true })).toEqual(['Anna Berger-Huber']);
  });

  it('refuses a person without name and department, an unknown contact and an unknown person', async () => {
    expect((await refused(env, 'contact_person.create', { contactId, function: 'Einkauf' })).code).toBe('contact_person_unnamed');
    const anna = await person({ name: 'Anna' });
    expect((await refused(env, 'contact_person.update', { id: anna['id'] })).code).toBe('contact_person_unnamed');
    const unknown = '00000000-0000-7000-8000-00000000dead';
    expect((await refused(env, 'contact_person.create', { contactId: unknown, name: 'X' })).code).toBe('contact_not_found');
    expect((await refused(env, 'contact_person.list', { contactId: unknown })).code).toBe('contact_not_found');
    for (const command of ['contact_person.archive', 'contact_person.restore', 'contact_person.delete']) {
      expect((await refused(env, command, { id: unknown })).code).toBe('contact_person_not_found');
    }
  });

  it('keeps names, addresses and telephone numbers of persons out of the audit log', async () => {
    const anna = await person({ name: 'Anna Berger', department: 'Einkauf', email: 'anna@beispiel.example', phone: '+43 1 555', notes: 'geheim' });
    await run(env, 'contact_person.update', { id: anna['id'], name: 'Berta Neu', email: 'berta@beispiel.example' }, agent);
    await run(env, 'contact_person.archive', { id: anna['id'] });
    await run(env, 'contact_person.restore', { id: anna['id'] });
    await run(env, 'contact_person.delete', { id: anna['id'] });
    const events = (await env.audit.events(ORG)).filter((event) => event.command.startsWith('contact_person.'));
    expect(events).toHaveLength(5);
    const logged = JSON.stringify(events.map((event) => [event.input, event.output]));
    for (const secret of ['Anna', 'Berger', 'Berta', 'Einkauf', 'beispiel.example', '555', 'geheim']) expect(logged).not.toContain(secret);
    expect(events[0]).toMatchObject({ input: { contactId, fields: ['name', 'department', 'email', 'phone', 'notes'] }, output: { id: anna['id'], contactId } });
    expect(events[1]?.output).toMatchObject({ changedFields: ['name', 'department', 'email', 'phone', 'notes'] });
  });

  it('finds a contact by name, department or e-mail of a person that is not archived, without accents', async () => {
    const anna = await person({ name: 'Zoë Müller', department: 'Lohnbüro', email: 'zoe@anderswo.example' });
    for (const search of ['zoe muller', 'lohnburo', 'anderswo']) expect(await listNames(search)).toEqual(['Beispiel Handels GmbH']);
    await run(env, 'contact_person.archive', { id: anna['id'] });
    expect(await listNames('anderswo')).toEqual([]);
  });

  it('stores the e-invoice address with scheme EM by default and the buyer reference', async () => {
    expect(await create()).toMatchObject({ eInvoiceAddress: null, eInvoiceAddressScheme: null, buyerReference: null });
    expect(await create({ eInvoiceAddress: 'rechnung@beispiel.example', buyerReference: 'KST 4711' })).toMatchObject({ eInvoiceAddress: 'rechnung@beispiel.example', eInvoiceAddressScheme: 'EM', buyerReference: 'KST 4711' });
    const routed = await create({ eInvoiceAddress: '991-12345-67', eInvoiceAddressScheme: '0204' });
    expect(routed).toMatchObject({ eInvoiceAddress: '991-12345-67', eInvoiceAddressScheme: '0204' });
    const updated = await run(env, 'contact.update', { id: routed['id'], name: routed['name'] });
    expect(updated['contact']).toMatchObject({ eInvoiceAddress: null, eInvoiceAddressScheme: null });
  });

  it('refuses a scheme without an address and an e-mail scheme with something else', async () => {
    expect((await refused(env, 'contact.create', { name: 'X', eInvoiceAddressScheme: 'EM' })).code).toBe('e_invoice_address_invalid');
    expect((await refused(env, 'contact.create', { name: 'X', eInvoiceAddress: 'keine Adresse' })).code).toBe('e_invoice_address_invalid');
    expect((await refused(env, 'contact.update', { id: contactId, name: 'X', eInvoiceAddress: 'x', eInvoiceAddressScheme: 'EM' })).code).toBe('e_invoice_address_invalid');
  });
});
