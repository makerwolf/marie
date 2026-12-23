/**
 * "Ansprechpersonen nachholen" (ADR-0071, section 6), for an import that was run before persons of an organisation came in as contact persons:
 * `import_draft.contact_persons` says what is missing and which separate contacts of those persons can be archived, `import_draft.add_contact_persons`
 * adds what is missing. Both read the export of the draft. Nothing is archived here.
 */
import { defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { contactDetailTargets, noContactDetails, type ImportPlan } from '@marie/import-sevdesk';
import { ARCHIVED_INVOICE_STORE, CONTACT_STORE, DOCUMENT_STORE, addContactDetails, contactDetailsInput, contactDetailsOutput } from '@marie/invoicing';
import { IMPORT_STORE } from '@marie/ledger';
import { z } from 'zod';
import { refTargets } from './import-draft-archive.js';
import { needPlan, service, SOURCE_SYSTEM } from './import-draft-schemas.js';
import { ImportDraftError, type ImportDraftService } from './import-draft-service.js';

const BATCH = 500;

async function details(context: HandlerContext, plan: ImportPlan, write: boolean): Promise<z.output<typeof contactDetailsOutput>> {
  const targets = contactDetailTargets(plan, await refTargets(context, 'contact'), { fields: true });
  const total = { ...noContactDetails };
  for (let offset = 0; offset < Math.max(targets.contacts.length, targets.persons.length); offset += BATCH) {
    const input = contactDetailsInput.parse({ sourceSystem: SOURCE_SYSTEM, contacts: targets.contacts.slice(offset, offset + BATCH), persons: targets.persons.slice(offset, offset + BATCH) });
    const counts = await addContactDetails(context, input, write);
    for (const key of Object.keys(total) as Array<keyof typeof total>) total[key] += counts[key];
  }
  return total;
}

const standaloneSchema = z.object({
  /** The separate contact of the person, made by an earlier run. */
  contactId: z.string(),
  name: z.string(),
  organisationId: z.string(),
  organisationName: z.string(),
  /** A draft or an issued document of MARIE (invoice or estimate) names the contact. */
  usedByDocument: z.boolean(),
  /** An invoice of the archive of closed years names it. */
  usedByArchive: z.boolean(),
});

/** Persons of an organisation that are a contact person by now and still have their separate contact (not archived). */
async function standalonePersons(context: HandlerContext, plan: ImportPlan): Promise<z.output<typeof standaloneSchema>[]> {
  const contactIds = await refTargets(context, 'contact');
  const entries = await refTargets(context, 'contact_person');
  const imports = context.tx.get(IMPORT_STORE);
  const contacts = context.tx.get(CONTACT_STORE);
  const found: z.output<typeof standaloneSchema>[] = [];
  for (const person of plan.contacts) {
    if (person.organisationSourceId === null || !entries.has(person.sourceId)) continue;
    const own = contactIds.get(person.sourceId);
    const organisationId = contactIds.get(person.organisationSourceId);
    if (own === undefined || organisationId === undefined) continue;
    if ((await imports.findReference({ sourceSystem: SOURCE_SYSTEM, sourceKind: 'contact_person_kept', sourceId: person.sourceId })) !== undefined) continue;
    const contact = await contacts.get(own);
    const organisation = await contacts.get(organisationId);
    if (contact === undefined || organisation === undefined || contact.archivedAt !== null) continue;
    found.push({
      contactId: own,
      name: contact.name,
      organisationId,
      organisationName: organisation.name,
      usedByDocument: await context.tx.get(DOCUMENT_STORE).contactInUse(own),
      usedByArchive: (await context.tx.get(ARCHIVED_INVOICE_STORE).list({ contactId: own, limit: 1 })).total > 0,
    });
  }
  return found.sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

export function registerImportDraftContactCommands(registry: CommandRegistry, importer: ImportDraftService | undefined): void {
  registry.register(
    defineCommand({
      name: 'import_draft.contact_persons',
      description:
        'For an import that was run before (ADR-0071): what `import_draft.add_contact_persons` would add to the contacts earlier runs made, as counts, and the separate contacts of earlier runs that are persons of an organisation and are a contact person of it by now, each with whether a document or the invoice archive names it (one that nothing names can be archived with contact.archive). Read-only.',
      input: z.object({}),
      output: z.object({ missing: contactDetailsOutput, standalone: z.array(standaloneSchema) }),
      scope: 'contacts:read',
      risk: 'read',
      handler: async (_input, context) => {
        const { built } = await needPlan(service(importer), context);
        return { missing: await details(context, built.plan, false), standalone: await standalonePersons(context, built.plan) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import_draft.add_contact_persons',
      description:
        'Add to the contacts an earlier import made what the export of the draft holds beyond them (ADR-0071): persons of an organisation as its contact persons, further e-mail addresses and telephone numbers as entries without a name, ' +
        'and the address for e-invoices and the buyer reference where the contact has none. Changes nothing else and archives nothing; running it again adds only what is missing. ' +
        'Refused while the seal of the export does not hold and, without `allowUnsealed`, for an export without a manifest.',
      input: z.object({ allowUnsealed: z.boolean().optional() }),
      output: contactDetailsOutput,
      scope: 'import:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        const source = service(importer);
        const { draft, built } = await needPlan(source, context);
        const checked = await source.verifySeal(context.organizationId, draft.exportName as string);
        if (checked.state === 'mismatch') throw new ImportDraftError('import_seal_mismatch', 'The files of the export are not what the manifest sealed. Fetch the export again.');
        if (checked.manifestSha256 !== draft.manifestSha256) throw new ImportDraftError('import_source_changed', 'The export is not the one that was chosen (its manifest changed). Choose it again.');
        if (checked.state === 'missing' && input.allowUnsealed !== true) {
          throw new ImportDraftError('import_run_unsealed', 'The export has no manifest, so nobody can tell whether it is unchanged. Fetch it again with the current export script, or pass allowUnsealed.');
        }
        return details(context, built.plan, true);
      },
    }),
  );
}
