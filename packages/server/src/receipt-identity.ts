/**
 * What the reading of a PDF by rules needs to know about the organization (ADR-0060): its own identifiers, so that they are never taken for the supplier's,
 * and its contacts, which the supplier's name is looked up in. Read inside the transaction of a command; the values go into a request in memory and are
 * never logged, audited or stored.
 */
import { ORGANIZATION_PROFILE_STORE, CONTACT_STORE } from '@marie/invoicing';
import { BANK_ACCOUNT_STORE, ORGANIZATION_STORE } from '@marie/ledger';
import type { ReceiptCommandOptions } from '@marie/receipts';

const present = (values: readonly (string | null | undefined)[]): string[] => [...new Set(values.filter((value): value is string => value !== null && value !== undefined && value.trim() !== '').map((value) => value.trim()))];

/** The VAT id, the names, the IBANs of the organization's bank accounts and the private IBANs. */
export const ownIdentityOf: NonNullable<ReceiptCommandOptions['ownIdentity']> = async (context) => {
  const profile = await context.tx.get(ORGANIZATION_PROFILE_STORE).current();
  const organization = await context.tx.get(ORGANIZATION_STORE).get();
  const accounts = await context.tx.tryGet?.(BANK_ACCOUNT_STORE)?.list();
  return {
    vatIds: present([profile?.vatId]),
    names: present([profile?.legalName, organization?.name, profile?.bankAccountHolder]),
    ibans: present([profile?.iban, ...(profile?.privateIbans ?? []), ...(accounts ?? []).map((account) => account.iban)]),
  };
};

/** Contacts read at most (a sole proprietor's book is far below it). */
const CONTACT_LIMIT = 5000;
const PAGE = 500;

/** Name and VAT id of every contact that is not archived. */
export const knownContactsOf: NonNullable<ReceiptCommandOptions['knownContacts']> = async (context) => {
  const store = context.tx.tryGet?.(CONTACT_STORE);
  if (store === undefined) return [];
  const found: { name: string; vatId: string | null }[] = [];
  let after: { name: string; id: string } | undefined;
  while (found.length < CONTACT_LIMIT) {
    const page = await store.list({ includeArchived: false, limit: PAGE, ...(after !== undefined && { after }) });
    for (const contact of page) found.push({ name: contact.name, vatId: contact.vatId });
    const last = page.at(-1);
    if (page.length < PAGE || last === undefined) break;
    after = { name: last.name, id: last.id };
  }
  return found;
};
