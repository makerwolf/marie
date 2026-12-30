import { describe, expect, it } from 'vitest';
import { addContactDetailsInBatches, contactDetailBatches, type ContactDetailTargets } from './runner-contact-persons.js';
import { Refused } from './runner-open.js';

const targets = (contacts: number, persons: number): ContactDetailTargets => ({
  contacts: Array.from({ length: contacts }, (_, index) => ({ contactId: `c${index}`, entries: [] })),
  persons: Array.from({ length: persons }, (_, index) => ({ sourceId: `p${index}`, contactId: `c${index}`, name: 'N', email: null, phone: null })),
});

describe('the batches of the contact persons', () => {
  it('keeps what fits in one call together, and else takes all persons before the contacts', () => {
    expect(contactDetailBatches(targets(2, 1))).toHaveLength(1);
    expect(contactDetailBatches(targets(0, 0))).toEqual([]);
    expect(contactDetailBatches(targets(2, 501)).map((batch) => [batch.persons.length, batch.contacts.length])).toEqual([[500, 0], [1, 0], [0, 2]]);
  });

  it('takes a refused batch row by row and goes on', async () => {
    const refused: Array<string | undefined> = [];
    const call = async (name: string, input: unknown) => {
      const batch = input as ContactDetailTargets;
      if (batch.persons.some((person) => person.sourceId === 'p1')) throw new Refused('invalid_input');
      const persons = name === 'import.add_contact_details' ? batch.persons.length : 1;
      return { persons, addresses: 0, eInvoiceAddresses: 0, buyerReferences: 0 };
    };
    const applied = await addContactDetailsInBatches(targets(0, 3), call, (code) => refused.push(code));
    expect(applied).toMatchObject({ persons: 2 });
    expect(refused).toEqual(['invalid_input']);
  });
});
