/** A document names its contact person and the customer's reference (ADR-0071, slice 2), over in-memory stores. */
import { beforeEach, describe, expect, it } from 'vitest';
import type { RenderInput } from '@marie/invoicing';
import { einvoiceRenderer } from './commands.js';
import { PROFILE, austria, refused, run, setup, type Env } from './invoicing-setup.js';

type Out = Record<string, any>;

describe('contact person and buyer reference on documents (in memory)', () => {
  let env: Env;
  let rendered: RenderInput[];
  let contact: Out;
  let anna: Out;
  let stranger: Out;
  const lines = [{ name: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: 1000_00 }];
  const draft = async (extra: Out = {}) => run(env, 'invoice.draft.create', { contactId: contact['id'], issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines, ...extra });
  const newContact = async (extra: Out = {}) => (await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', kind: 'company', isBusiness: true, addressLine1: 'Weg 1', postalCode: '1010', city: 'Wien', country: 'AT', ...extra }))['contact'] as Out;
  const newPerson = async (contactId: string, fields: Out) => (await run(env, 'contact_person.create', { contactId, ...fields }))['person'] as Out;

  beforeEach(async () => {
    rendered = [];
    env = setup({ renderer: { render: (input) => (rendered.push(input), einvoiceRenderer.render(input)) } });
    const template = { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') };
    await run(env, 'chart.install_template', template);
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', { ...PROFILE, invoiceContactName: 'Erika Muster', phone: '+43 662 1' });
    contact = await newContact({ buyerReference: 'KST 1', email: 'post@beispiel.example' });
    anna = await newPerson(contact['id'], { name: 'Anna Berger', email: 'anna@beispiel.example', phone: '+43 1 5' });
    stranger = await newPerson((await newContact({ name: 'Andere AG' }))['id'], { name: 'Fremd' });
  });

  it('takes a person of the contact only, and keeps an archived one that the draft already names', async () => {
    expect((await refused(env, 'invoice.draft.create', { contactId: contact['id'], contactPersonId: stranger['id'], lines })).code).toBe('contact_person_not_of_contact');
    expect((await refused(env, 'estimate.draft.create', { contactId: contact['id'], contactPersonId: stranger['id'], lines })).code).toBe('contact_person_not_of_contact');
    const invoice = await draft({ contactPersonId: anna['id'] });
    expect(invoice).toMatchObject({ contactPersonId: anna['id'], contactPersonName: 'Anna Berger' });
    const other = await newContact({ name: 'Dritte KG' });
    expect((await refused(env, 'invoice.draft.update', { id: invoice['id'], contactId: other['id'] })).code).toBe('contact_person_not_of_contact');
    await run(env, 'contact_person.archive', { id: anna['id'] });
    expect(await run(env, 'invoice.draft.update', { id: invoice['id'], contactPersonId: anna['id'] })).toMatchObject({ contactPersonId: anna['id'] });
    expect((await refused(env, 'invoice.draft.create', { contactId: contact['id'], contactPersonId: anna['id'], lines })).code).toBe('contact_person_archived');
    expect(await run(env, 'invoice.draft.update', { id: invoice['id'], contactId: other['id'], contactPersonId: null })).toMatchObject({ contactPersonId: null });
  });

  it("takes the contact's reference when the field is left out, null means none, and an update leaves it alone", async () => {
    const taken = await draft();
    expect(taken['buyerReference']).toBe('KST 1');
    expect((await draft({ buyerReference: null }))['buyerReference']).toBeNull();
    expect((await draft({ buyerReference: 'Auftrag 7' }))['buyerReference']).toBe('Auftrag 7');
    expect((await run(env, 'invoice.draft.update', { id: taken['id'], title: 'Mai' }))['buyerReference']).toBe('KST 1');
    expect((await run(env, 'invoice.draft.update', { id: taken['id'], buyerReference: null }))['buyerReference']).toBeNull();
  });

  it('freezes the buyer at the issue, writes the fields, and refuses to delete a person a document names', async () => {
    const invoice = await draft({ contactPersonId: anna['id'] });
    expect((await refused(env, 'contact_person.delete', { id: anna['id'] })).code).toBe('contact_person_in_use');
    await run(env, 'invoice.preview', { id: invoice['id'] });
    expect(rendered.at(-1)?.printable).toMatchObject({ buyerReference: 'KST 1', buyer: { attention: 'Anna Berger' } });

    const issued = await run(env, 'invoice.issue', { id: invoice['id'] });
    expect(issued['contactSnapshot']).toMatchObject({ contactPerson: { id: anna['id'], name: 'Anna Berger', email: 'anna@beispiel.example', phone: '+43 1 5' }, electronicAddress: { address: 'post@beispiel.example', scheme: 'EM' } });
    expect(rendered.at(-1)?.en16931).toMatchObject({
      buyerReference: 'KST 1',
      seller: { contact: { personName: 'Erika Muster', phone: '+43 662 1', email: PROFILE.email } },
      buyer: { electronicAddress: { address: 'post@beispiel.example', scheme: 'EM' }, contact: { personName: 'Anna Berger', phone: '+43 1 5' } },
    });

    await run(env, 'contact_person.update', { id: anna['id'], name: 'Anna Huber' });
    await run(env, 'contact.update', { id: contact['id'], name: contact['name'], eInvoiceAddress: '991-1', eInvoiceAddressScheme: '0204' });
    const later = (await run(env, 'invoice.get', { id: invoice['id'] }))['document'] as Out;
    expect(later).toMatchObject({ contactPersonName: 'Anna Berger', buyerReference: 'KST 1' });
    expect(later['contactSnapshot'].electronicAddress.scheme).toBe('EM');
    expect((await refused(env, 'contact_person.delete', { id: anna['id'] })).code).toBe('contact_person_in_use');

    await run(env, 'invoice.cancel', { id: invoice['id'] });
    expect(rendered.at(-1)?.printable).toMatchObject({ buyerReference: 'KST 1', buyer: { attention: 'Anna Berger' } });
  });

  it('writes the electronic address of the e-invoice field before the e-mail address, and none without both', async () => {
    const routed = await newContact({ name: 'Amt', email: 'a@amt.example', eInvoiceAddress: '991-1', eInvoiceAddressScheme: '0204' });
    await run(env, 'invoice.issue', { id: (await draft({ contactId: routed['id'] }))['id'] });
    expect(rendered.at(-1)?.en16931?.buyer.electronicAddress).toEqual({ address: '991-1', scheme: '0204' });
    const bare = await newContact({ name: 'Ohne' });
    const issued = await run(env, 'invoice.issue', { id: (await draft({ contactId: bare['id'] }))['id'] });
    expect(issued['contactSnapshot']).not.toHaveProperty('electronicAddress');
    expect(issued['contactSnapshot']).not.toHaveProperty('contactPerson');
  });

  it('carries person and reference from an estimate to the invoice and to a copy', async () => {
    const estimate = await run(env, 'estimate.draft.create', { contactId: contact['id'], contactPersonId: anna['id'], lines });
    const copy = await run(env, 'estimate.duplicate', { id: estimate['id'] });
    expect(copy).toMatchObject({ contactPersonId: anna['id'] });
    await run(env, 'estimate.issue', { id: estimate['id'] });
    const converted = await run(env, 'estimate.convert', { id: estimate['id'] });
    expect(converted['invoice'] ?? converted).toMatchObject({ contactPersonId: anna['id'], buyerReference: 'KST 1' });
    expect((await refused(env, 'contact_person.delete', { id: anna['id'] })).code).toBe('contact_person_in_use');
  });

  it('warns about a business customer in Germany without electronic address or reference, and nowhere else', async () => {
    const codes = async (contactId: string, extra: Out = {}) => ((await run(env, 'invoice.validate', { id: (await draft({ contactId, ...extra }))['id'] }))['issues'] as Out[]).filter((issue) => issue['id'].startsWith('buyer_electronic') || issue['id'].startsWith('buyer_reference'));
    const german = await newContact({ name: 'Kunde GmbH', country: 'DE', city: 'Berlin', postalCode: '10115', vatId: 'DE123456789' });
    expect((await codes(german['id'])).map((issue) => [issue['id'], issue['severity']])).toEqual([
      ['buyer_electronic_address_missing@buyer', 'warning'],
      ['buyer_reference_missing@buyerReference', 'warning'],
    ]);
    // for information only: the issue goes through without acknowledging them
    await run(env, 'invoice.issue', { id: (await draft({ contactId: german['id'] }))['id'] });
    const complete = await newContact({ name: 'Voll GmbH', country: 'DE', city: 'Berlin', postalCode: '10115', vatId: 'DE123456789', email: 'r@voll.example' });
    expect(await codes(complete['id'], { buyerReference: 'PO 1' })).toEqual([]);
    expect(await codes(contact['id'], { buyerReference: null })).toEqual([]);
  });
});
