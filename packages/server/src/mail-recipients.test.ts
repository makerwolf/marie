/** The recipients `document.send.defaults` proposes (ADR-0071 section 5), over in-memory stores. */
import { austria } from '@marie/country-at';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, run, setup, type Env } from './invoicing-setup.js';

type Out = Record<string, any>;

describe('proposed recipients of a document (in memory)', () => {
  let env: Env;
  const lines = [{ name: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: 1000_00 }];
  const newContact = async (extra: Out = {}) => (await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', kind: 'company', email: 'post@beispiel.example', addressLine1: 'Weg 1', postalCode: '1010', city: 'Wien', country: 'AT', ...extra }))['contact'] as Out;
  const newPerson = async (contactId: string, fields: Out) => (await run(env, 'contact_person.create', { contactId, ...fields }))['person'] as Out;
  const invoice = async (contactId: string, extra: Out = {}) => {
    const draft = await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines, ...extra });
    return run(env, 'invoice.issue', { id: draft['id'] });
  };
  const estimate = async (contactId: string, extra: Out = {}) => {
    const draft = await run(env, 'estimate.draft.create', { contactId, issueDate: '2026-05-10', validUntil: '2026-09-09', lines, ...extra });
    return run(env, 'estimate.issue', { id: draft['id'] });
  };
  const defaults = async (document: Out) => run(env, 'document.send.defaults', { id: document['id'] });

  beforeEach(async () => {
    env = setup();
    const template = { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') };
    await run(env, 'chart.install_template', template);
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
  });

  it("an invoice goes to the e-invoice address, with the document's person in copy", async () => {
    const contact = await newContact({ eInvoiceAddress: 'rechnung@beispiel.example', eInvoiceAddressScheme: 'EM' });
    const anna = await newPerson(contact['id'], { name: 'Anna Berger', function: 'Einkauf', email: 'anna@beispiel.example' });
    await newPerson(contact['id'], { department: 'Buchhaltung', email: 'buchhaltung@beispiel.example', forInvoices: true });
    const result = await defaults(await invoice(contact['id'], { contactPersonId: anna['id'] }));
    expect(result).toMatchObject({ to: ['rechnung@beispiel.example'], cc: ['anna@beispiel.example'], toSource: 'e_invoice_address' });
    expect(result['choices']).toEqual([
      { email: 'rechnung@beispiel.example', label: 'Beispiel Handels GmbH', detail: null, source: 'e_invoice_address' },
      { email: 'post@beispiel.example', label: 'Beispiel Handels GmbH', detail: null, source: 'contact' },
      { email: 'anna@beispiel.example', label: 'Anna Berger', detail: 'Einkauf', source: 'person' },
      { email: 'buchhaltung@beispiel.example', label: 'Buchhaltung', detail: null, source: 'person' },
    ]);
  });

  it('an e-invoice address of another scheme is no recipient; the persons marked for invoices are, each address once', async () => {
    const contact = await newContact({ eInvoiceAddress: '991-1', eInvoiceAddressScheme: '0204' });
    const anna = await newPerson(contact['id'], { name: 'Anna Berger', email: 'Anna@Beispiel.example', forInvoices: true });
    await newPerson(contact['id'], { name: 'Berta', email: 'anna@beispiel.example', forInvoices: true });
    await newPerson(contact['id'], { name: 'Carl', email: 'carl@beispiel.example', forEstimates: true });
    await newPerson(contact['id'], { name: 'Dora', forInvoices: true });
    const result = await defaults(await invoice(contact['id'], { contactPersonId: anna['id'] }));
    expect(result).toMatchObject({ to: ['Anna@Beispiel.example'], cc: [], toSource: 'marked_persons' });
    expect(result['choices'].map((choice: Out) => choice.email)).toEqual(['post@beispiel.example', 'Anna@Beispiel.example', 'carl@beispiel.example']);
  });

  it("without a marked person an invoice goes to the document's person, else to the contact", async () => {
    const contact = await newContact();
    const anna = await newPerson(contact['id'], { name: 'Anna Berger', email: 'anna@beispiel.example' });
    expect(await defaults(await invoice(contact['id'], { contactPersonId: anna['id'] }))).toMatchObject({ to: ['anna@beispiel.example'], cc: [], toSource: 'document_person' });
    expect(await defaults(await invoice(contact['id']))).toMatchObject({ to: ['post@beispiel.example'], cc: [], toSource: 'contact' });
    const nobody = await newContact({ name: 'Ohne Adresse', email: null });
    expect(await defaults(await invoice(nobody['id']))).toMatchObject({ to: [], cc: [], toSource: null, choices: [] });
  });

  it('a cancellation follows the rules of an invoice', async () => {
    const contact = await newContact({ eInvoiceAddress: 'rechnung@beispiel.example', eInvoiceAddressScheme: 'EM' });
    const anna = await newPerson(contact['id'], { name: 'Anna Berger', email: 'anna@beispiel.example' });
    const issued = await invoice(contact['id'], { contactPersonId: anna['id'] });
    const { cancellation } = await run(env, 'invoice.cancel', { id: issued['id'], issueDate: '2026-05-12' });
    expect(await defaults(cancellation)).toMatchObject({ to: ['rechnung@beispiel.example'], cc: ['anna@beispiel.example'] });
  });

  it("an estimate goes to the document's person, else to the persons marked for estimates, else to the contact, never in copy", async () => {
    const contact = await newContact({ eInvoiceAddress: 'rechnung@beispiel.example', eInvoiceAddressScheme: 'EM' });
    const anna = await newPerson(contact['id'], { name: 'Anna Berger', email: 'anna@beispiel.example' });
    expect(await defaults(await estimate(contact['id']))).toMatchObject({ to: ['post@beispiel.example'], toSource: 'contact' });
    const carl = await newPerson(contact['id'], { name: 'Carl', email: 'carl@beispiel.example', forEstimates: true, forInvoices: false });
    expect(await defaults(await estimate(contact['id']))).toMatchObject({ to: ['carl@beispiel.example'], cc: [], toSource: 'marked_persons' });
    expect(await defaults(await estimate(contact['id'], { contactPersonId: anna['id'] }))).toMatchObject({ to: ['anna@beispiel.example'], cc: [], toSource: 'document_person' });
    await run(env, 'contact_person.archive', { id: carl['id'] });
    expect(await defaults(await estimate(contact['id']))).toMatchObject({ to: ['post@beispiel.example'] });
  });

  it("takes the person's address of today, and never the one of the issue: a person without an address or archived is not proposed", async () => {
    const contact = await newContact({ email: 'post@beispiel.example' });
    const anna = await newPerson(contact['id'], { name: 'Anna Berger', email: 'anna@beispiel.example' });
    const issued = await invoice(contact['id'], { contactPersonId: anna['id'] });
    await run(env, 'contact_person.update', { id: anna['id'], name: 'Anna Berger', email: 'neu@beispiel.example' });
    expect((await defaults(issued))['to']).toEqual(['neu@beispiel.example']);
    await run(env, 'contact_person.update', { id: anna['id'], name: 'Anna Berger' });
    expect(await defaults(issued)).toMatchObject({ to: ['post@beispiel.example'], cc: [], toSource: 'contact' });
    await run(env, 'contact_person.update', { id: anna['id'], name: 'Anna Berger', email: 'neu@beispiel.example' });
    await run(env, 'contact_person.archive', { id: anna['id'] });
    expect(await defaults(issued)).toMatchObject({ to: ['post@beispiel.example'], cc: [], toSource: 'contact' });
  });

  it('proposes at most ten recipients, the rest stay among the choices', async () => {
    const contact = await newContact();
    for (let index = 0; index < 11; index += 1) await newPerson(contact['id'], { name: `Person ${String(index).padStart(2, '0')}`, email: `p${index}@beispiel.example`, forInvoices: true });
    const result = await defaults(await invoice(contact['id']));
    expect(result['to']).toHaveLength(10);
    expect(result['choices']).toHaveLength(12);
  });
});
