/**
 * The contact persons and further addresses of contacts that are in MARIE (ADR-0071, section 6). The same targets serve a run of the import (entries
 * only; a new contact got its address for e-invoices and buyer reference with `contact.import`) and the catch-up for an installation that imported
 * before (those two fields too). What was taken once is remembered by its reference, so a second run adds nothing.
 */
import type { ImportPlan } from './plan.js';
import type { AppliedContactDetails } from './report.js';

export interface ContactDetailTargets {
  /** Further addresses (and, for the catch-up, the two fields) per contact of MARIE. */
  readonly contacts: Array<{
    contactId: string;
    entries: Array<{ sourceId: string; department: string; email: string | null; phone: string | null }>;
    eInvoiceAddress?: string;
    buyerReference?: string;
  }>;
  /** Persons of an organisation, with the organisation's contact of MARIE. The command leaves out those that were decided before. */
  readonly persons: Array<{ sourceId: string; contactId: string; name: string; email: string | null; phone: string | null }>;
}

/** `contactIds`: source id of a contact to its id in MARIE, from the references. */
export function contactDetailTargets(plan: ImportPlan, contactIds: ReadonlyMap<string, string>, options: { readonly fields: boolean }): ContactDetailTargets {
  const targets: ContactDetailTargets = { contacts: [], persons: [] };
  for (const contact of plan.contacts) {
    const own = contactIds.get(contact.sourceId);
    const organisation = contact.organisationSourceId === null ? undefined : contactIds.get(contact.organisationSourceId);
    // a person that stays a contact and is not in MARIE is not the business of this step: nothing here makes a contact
    if (organisation !== undefined && (contact.becomesPerson || own !== undefined)) {
      targets.persons.push({ sourceId: contact.sourceId, contactId: organisation, name: contact.name, email: contact.email, phone: contact.phone });
    }
    if (contact.becomesPerson || own === undefined) continue;
    const fields = {
      ...(options.fields && contact.eInvoiceAddress !== null && { eInvoiceAddress: contact.eInvoiceAddress }),
      ...(options.fields && contact.buyerReference !== null && { buyerReference: contact.buyerReference }),
    };
    if (contact.entries.length > 0 || Object.keys(fields).length > 0) targets.contacts.push({ contactId: own, entries: contact.entries.map((entry) => ({ ...entry })), ...fields });
  }
  return targets;
}

const BATCH = 500;

export const noContactDetails: AppliedContactDetails = { persons: 0, addresses: 0, eInvoiceAddresses: 0, buyerReferences: 0 };

export async function addContactDetailsInBatches(targets: ContactDetailTargets, call: (name: string, input: unknown) => Promise<Record<string, any>>): Promise<AppliedContactDetails | undefined> {
  const total = { ...noContactDetails };
  for (let offset = 0; offset < Math.max(targets.contacts.length, targets.persons.length); offset += BATCH) {
    const input = { sourceSystem: 'sevdesk', contacts: targets.contacts.slice(offset, offset + BATCH), persons: targets.persons.slice(offset, offset + BATCH) };
    const missing = (await call('import.contact_details_missing', input)) as AppliedContactDetails;
    if (Object.values(missing).every((count) => count === 0)) continue;
    const added = (await call('import.add_contact_details', input)) as AppliedContactDetails;
    for (const key of Object.keys(total) as Array<keyof AppliedContactDetails>) total[key] += added[key];
  }
  return Object.values(total).every((count) => count === 0) ? undefined : total;
}
