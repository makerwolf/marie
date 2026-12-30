/**
 * The import of contacts from another system (docs/spikes/0017-import-sevdesk-notes.md, "Contacts"). Country-neutral and independent
 * of the source: the source system is a name the caller gives, the ids are the ones the source used.
 *
 * `contact.import` makes an ordinary contact: it goes through `createContactRecord`, which is what `contact.create` runs, and takes
 * the same input (`contactFieldsInput`), so no check of `contact.create` is bypassed. The contact is editable, archivable and usable
 * on documents like any other. What the command adds is the external reference, written in the same transaction, which makes the
 * command idempotent: asking again for a source record that was imported changes nothing (even if the person edited the contact).
 * A contact that exists in MARIE already is never touched or merged; if another contact has the same VAT ID, the new one is still
 * made and the result says so (`matchesExisting`).
 */
import { defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { IMPORT_STORE } from '@marie/ledger';
import { richTextInput } from '@marie/richtext';
import { z } from 'zod';
import { InvoicingError } from './errors.js';
import { createContactRecord } from './commands-master.js';
import { unitNameOf } from './engine.js';
import { CONTACT_STORE, ITEM_STORE, UNITS } from './repository.js';
import { contactFieldsInput, contactOutput, hintOutput, id, itemOutput, lineName, unitName } from './schemas.js';

const name = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lower case letters, digits and "_"');

/**
 * The import of items (ADR-0036 slice 3): `item.import` makes an ordinary item (the same fields as `item.create`, without account and
 * tax code, which the other system's parts do not carry) with an external reference written in the same transaction; asking again
 * for a source record that was imported changes nothing. A number that another item holds already is dropped (`numberDropped`).
 */
export function registerItemImportCommands(registry: CommandRegistry): void {
  registry.register(
    defineCommand({
      name: 'item.import',
      description:
        'Import an item (a part) of another system as an ordinary item of the catalogue (editable, archivable, usable on documents), with an external reference written in the same transaction. ' +
        'If the source record was imported before, nothing changes and the existing item is returned (created: false). A number that another item holds already is not used (numberDropped: true). archived: true imports it archived.',
      input: z.object({
        runId: id.optional(),
        sourceSystem: name,
        sourceKind: name,
        sourceId: z.string().min(1).max(200),
        sourceNumber: z.string().min(1).max(100).optional(),
        sourceFingerprint: z.string().regex(/^[0-9a-f]{64}$/, '64 lower-case hex digits').optional(),
        number: z.string().trim().min(1).max(50).nullable(),
        name: lineName,
        /** The description: the structure or a plain string (ADR-0054). */
        description: richTextInput,
        unit: z.enum(UNITS),
        /** The name of the unit `own` (at most 20 characters); with no other unit. */
        unitName: unitName.nullable().optional(),
        unitPriceNet: z.int().min(0),
        archived: z.boolean(),
      }),
      output: z.object({ item: itemOutput, created: z.boolean(), numberDropped: z.boolean() }),
      scope: 'import:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        const { runId, sourceSystem, sourceKind, sourceId, sourceNumber, sourceFingerprint, archived, ...fields } = input;
        const imports = context.tx.get(IMPORT_STORE);
        const items = context.tx.get(ITEM_STORE);
        const existing = await imports.findReference({ sourceSystem, sourceKind, sourceId });
        if (existing !== undefined) {
          const found = await items.get(existing.targetId);
          if (found === undefined) throw new InvoicingError('item_not_found', 'The item of this reference does not exist.');
          return { item: itemOutput.parse(found), created: false, numberDropped: false };
        }
        let number = fields.number;
        let numberDropped = false;
        if (number !== null) {
          const wanted = number;
          const taken = (await items.list({ search: wanted, includeArchived: true, limit: 50 })).some((other) => other.number === wanted);
          if (taken) {
            number = null;
            numberDropped = true;
          }
        }
        let item = await items.create({ number, name: fields.name, description: fields.description, unit: fields.unit, unitName: unitNameOf(fields, 'invalid_input'), unitPriceNet: fields.unitPriceNet, accountId: null, taxCodeKey: null });
        if (archived) item = await items.setArchived(item.id, true);
        await imports.addReference({
          sourceSystem,
          sourceKind,
          sourceId,
          sourceNumber: sourceNumber ?? null,
          sourceFingerprint: sourceFingerprint ?? null,
          targetType: 'item',
          targetId: item.id,
          importRunId: runId ?? null,
        });
        return { item: itemOutput.parse(item), created: true, numberDropped };
      },
    }),
  );
}

/** The kinds of the references of ADR-0071: a person of an organisation taken as a contact person, a further address, a person that stays a contact. */
export const PERSON_REF = 'contact_person';
export const ADDRESS_REF = 'contact_address';
export const PERSON_KEPT = 'contact_person_kept';

const email = z.string().trim().min(1).max(200).nullable();
const phone = z.string().trim().min(1).max(50).nullable();

export const contactDetailsInput = z.object({
  sourceSystem: name,
  runId: id.optional(),
  contacts: z
    .array(
      z.object({
        contactId: id,
        entries: z.array(z.object({ sourceId: z.string().min(1).max(200), department: z.string().trim().min(1).max(200), email, phone })).max(100).default([]),
        /** Set only where the contact has no address for e-invoices (scheme `EM`). */
        eInvoiceAddress: z.email().max(200).optional(),
        /** Set only where the contact has no buyer reference. */
        buyerReference: z.string().trim().min(1).max(200).optional(),
      }),
    )
    .max(500)
    .default([]),
  persons: z.array(z.object({ sourceId: z.string().min(1).max(200), contactId: id, name: z.string().trim().min(1).max(200), email, phone })).max(500).default([]),
});

export const contactDetailsOutput = z.object({ persons: z.int(), addresses: z.int(), eInvoiceAddresses: z.int(), buyerReferences: z.int() });

const sameMail = (value: string): string => value.toLowerCase();
const samePhone = (value: string): string => value.replace(/[\s\-/().]/gu, '');

/**
 * What `import.add_contact_details` adds (`write`), or would add (ADR-0071, section 6). Only adds: an entry of a contact, or one of the two fields
 * where it is empty. An entry taken once is remembered by its reference and not made again, also when a person deleted it since.
 */
export async function addContactDetails(context: HandlerContext, input: z.output<typeof contactDetailsInput>, write: boolean): Promise<z.output<typeof contactDetailsOutput>> {
  const { sourceSystem, runId } = input;
  const imports = context.tx.get(IMPORT_STORE);
  const contacts = context.tx.get(CONTACT_STORE);
  const counts = { persons: 0, addresses: 0, eInvoiceAddresses: 0, buyerReferences: 0 };
  const refer = (sourceKind: string, sourceId: string, targetId: string) =>
    imports.addReference({ sourceSystem, sourceKind, sourceId, sourceNumber: null, sourceFingerprint: null, targetType: 'contact_person', targetId, importRunId: runId ?? null });
  const taken = async (sourceKind: string, sourceId: string) => (await imports.findReference({ sourceSystem, sourceKind, sourceId })) !== undefined;
  const fields = (personName: string | null, department: string | null, mail: string | null, number: string | null) => ({ name: personName, department, function: null, email: mail, phone: number, forInvoices: false, forEstimates: false, notes: null });

  // the persons first: their addresses are then on the organisation and are not repeated as entries without a name
  const added = new Map<string, Array<{ email: string | null; phone: string | null }>>();
  for (const person of input.persons) {
    if ((await taken(PERSON_REF, person.sourceId)) || (await taken(PERSON_KEPT, person.sourceId))) continue;
    if ((await contacts.get(person.contactId)) === undefined) continue;
    // an entry of that name that a person made by hand is this person
    const same = (await contacts.persons(person.contactId, true)).find((entry) => entry.name !== null && entry.name.toLowerCase() === person.name.toLowerCase());
    if (same !== undefined && (await imports.findReferenceByTarget({ targetType: 'contact_person', targetId: same.id })) === undefined) {
      if (write) await refer(PERSON_REF, person.sourceId, same.id);
      continue;
    }
    counts.persons += 1;
    added.set(person.contactId, [...(added.get(person.contactId) ?? []), person]);
    if (write) await refer(PERSON_REF, person.sourceId, (await contacts.createPerson(person.contactId, fields(person.name, null, person.email, person.phone))).id);
  }

  for (const target of input.contacts) {
    const contact = await contacts.get(target.contactId);
    if (contact === undefined) continue;
    const eInvoiceAddress = contact.eInvoiceAddress === null ? target.eInvoiceAddress : undefined;
    const buyerReference = contact.buyerReference === null ? target.buyerReference : undefined;
    if (eInvoiceAddress !== undefined) counts.eInvoiceAddresses += 1;
    if (buyerReference !== undefined) counts.buyerReferences += 1;
    if (write && (eInvoiceAddress !== undefined || buyerReference !== undefined)) {
      const { id: _id, archivedAt: _archived, createdAt: _created, updatedAt: _updated, ...current } = contact;
      await contacts.update(contact.id, { ...current, ...(eInvoiceAddress !== undefined && { eInvoiceAddress, eInvoiceAddressScheme: 'EM' as const }), ...(buyerReference !== undefined && { buyerReference }) });
    }
    if (target.entries.length === 0) continue;
    const existing = [contact, ...(await contacts.persons(contact.id, true)), ...(added.get(contact.id) ?? [])];
    const mails = new Set(existing.flatMap((entry) => (entry.email === null ? [] : [sameMail(entry.email)])));
    const phones = new Set(existing.flatMap((entry) => (entry.phone === null ? [] : [samePhone(entry.phone)])));
    const invoiceAddress = contact.eInvoiceAddress ?? eInvoiceAddress;
    if (invoiceAddress !== undefined && invoiceAddress !== null) mails.add(sameMail(invoiceAddress));
    for (const entry of target.entries) {
      if (await taken(ADDRESS_REF, entry.sourceId)) continue;
      const mail = entry.email === null || mails.has(sameMail(entry.email)) ? null : entry.email;
      const number = entry.phone === null || phones.has(samePhone(entry.phone)) ? null : entry.phone;
      if (mail === null && number === null) continue;
      if (mail !== null) mails.add(sameMail(mail));
      if (number !== null) phones.add(samePhone(number));
      counts.addresses += 1;
      if (write) await refer(ADDRESS_REF, entry.sourceId, (await contacts.createPerson(contact.id, fields(null, entry.department, mail, number))).id);
    }
  }
  return counts;
}

/** Ids and counts only: no name and no address goes into the audit log. */
const auditContactDetails = (input: z.output<typeof contactDetailsInput>) => ({
  sourceSystem: input.sourceSystem,
  runId: input.runId,
  contactIds: [...new Set([...input.contacts, ...input.persons].map((entry) => entry.contactId))],
  persons: input.persons.length,
  entries: input.contacts.reduce((sum, contact) => sum + contact.entries.length, 0),
});

export function registerContactImportCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'import.contact_details_missing',
      description: 'What `import.add_contact_details` would add for the same input, as counts (ADR-0071). Writes nothing.',
      input: contactDetailsInput,
      output: contactDetailsOutput,
      scope: 'ledger:read',
      risk: 'read',
      handler: (input, context) => addContactDetails(context, input, false),
    }),
  );

  registry.register(
    defineCommand({
      name: 'import.add_contact_details',
      description:
        'Add to contacts what another system holds beyond their own fields (ADR-0071): persons of an organisation as contact persons, further e-mail addresses and telephone numbers as entries without a name, ' +
        'and the address for e-invoices and the buyer reference where the contact has none. Changes nothing else; what was added once is not added again. At most 500 contacts and 500 persons per call.',
      input: contactDetailsInput,
      output: contactDetailsOutput,
      scope: 'import:write',
      risk: 'irreversible',
      auditInput: auditContactDetails,
      handler: (input, context) => addContactDetails(context, input, true),
    }),
  );

  registry.register(
    defineCommand({
      name: 'contact.import',
      description:
        'Import a contact of another system as an ordinary contact (editable, archivable, usable on documents), with an external reference (source kind of the caller, target type contact) written in the same transaction. ' +
        'The same checks as contact.create. If the source contact was imported before, nothing changes and the existing contact is returned (created: false), whatever was edited since. ' +
        'A contact that exists already is never touched or merged; if another contact has the same VAT ID the new one is still made and matchesExisting says so. ' +
        'sourceNumber is the number the source knew the contact by (the customer number); sourceFingerprint is a SHA-256 of the source record as read, kept to notice later changes of the source.',
      input: contactFieldsInput.extend({
        runId: id.optional(),
        sourceSystem: name,
        sourceKind: name,
        sourceId: z.string().min(1).max(200),
        sourceNumber: z.string().min(1).max(100).optional(),
        sourceFingerprint: z.string().regex(/^[0-9a-f]{64}$/, '64 lower-case hex digits').optional(),
        /** The record is a person of an organisation that stays a contact of its own: `import.add_contact_details` never makes it a contact person. */
        personKept: z.boolean().optional(),
      }),
      output: z.object({ contact: contactOutput, created: z.boolean(), matchesExisting: z.boolean(), hints: z.array(hintOutput) }),
      scope: 'import:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        const { runId, sourceSystem, sourceKind, sourceId, sourceNumber, sourceFingerprint, personKept, ...fields } = input;
        const imports = context.tx.get(IMPORT_STORE);
        const contacts = context.tx.get(CONTACT_STORE);
        const existing = await imports.findReference({ sourceSystem, sourceKind, sourceId });
        if (existing !== undefined) {
          const found = await contacts.get(existing.targetId);
          if (found === undefined) throw new InvoicingError('contact_not_found', 'The contact of this reference does not exist.');
          return { contact: contactOutput.parse(found), created: false, matchesExisting: false, hints: [] };
        }
        const { contact, hints } = await createContactRecord(context, countries, fields);
        // a contact that was in MARIE before (not made by an import) with the same VAT ID, as stored; the one just made, and twins an import made, are left out
        const vatId = contact.vatId;
        let matchesExisting = false;
        if (vatId !== null) {
          for (const other of await contacts.list({ search: vatId, includeArchived: true, limit: 50 })) {
            if (other.id === contact.id || other.vatId?.toLowerCase() !== vatId.toLowerCase()) continue;
            if ((await imports.findReferenceByTarget({ targetType: 'contact', targetId: other.id })) === undefined) matchesExisting = true;
          }
        }
        await imports.addReference({
          sourceSystem,
          sourceKind,
          sourceId,
          sourceNumber: sourceNumber ?? null,
          sourceFingerprint: sourceFingerprint ?? null,
          targetType: 'contact',
          targetId: contact.id,
          importRunId: runId ?? null,
        });
        if (personKept === true) {
          await imports.addReference({ sourceSystem, sourceKind: PERSON_KEPT, sourceId, sourceNumber: null, sourceFingerprint: null, targetType: PERSON_KEPT, targetId: contact.id, importRunId: runId ?? null });
        }
        return { contact: contactOutput.parse(contact), created: true, matchesExisting, hints };
      },
    }),
  );
}
