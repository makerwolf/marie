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
import { defineCommand, type CommandRegistry, type CountryRegistry } from '@marie/core';
import { IMPORT_STORE } from '@marie/ledger';
import { z } from 'zod';
import { InvoicingError } from './errors.js';
import { createContactRecord } from './commands-master.js';
import { CONTACT_STORE } from './repository.js';
import { contactFieldsInput, contactOutput, hintOutput, id } from './schemas.js';

const name = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lower case letters, digits and "_"');

export function registerContactImportCommands(registry: CommandRegistry, countries: CountryRegistry): void {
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
      }),
      output: z.object({ contact: contactOutput, created: z.boolean(), matchesExisting: z.boolean(), hints: z.array(hintOutput) }),
      scope: 'import:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        const { runId, sourceSystem, sourceKind, sourceId, sourceNumber, sourceFingerprint, ...fields } = input;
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
        return { contact: contactOutput.parse(contact), created: true, matchesExisting, hints };
      },
    }),
  );
}
