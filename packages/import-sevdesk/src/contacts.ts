/**
 * The contacts of the export, planned (ADR-0022, section 3; spike notes 0017, "Contacts"): every contact of the export, whatever
 * years are open or closed and whether an invoice refers to it. Read from `contacts.json`, `contactAddresses.json` and
 * `communicationWays.json` alone; the only outside knowledge is the port `ContactChecks`, which the server fills from the country
 * module (this package knows no country).
 *
 * Tolerant like the rest of the plan: an unreadable detail is dropped and flagged, never guessed. In particular the country of an
 * address is NOT guessed: the export holds a reference to a table it does not hold (see `countrySourceId`), so a planned contact has
 * no country. Names of fields of the export that are assumed (not verified against a real account) are listed in the spike notes.
 * Nothing here holds a statement of law, and nothing here is printed: a planned contact holds names and addresses of the account.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { cleanText, compareIds, flag, idOf, scalarText } from './decimal.js';
import { clipText, multilineText } from './open-invoices.js';
import type { Problems } from './reasons.js';

type Row = Record<string, unknown>;

/** What the plan may ask of the country: does a VAT number pass MARIE's check, and how does it look normalised. */
export interface ContactChecks {
  /** `valid: false`: the check refuses it. `normalized`: the form MARIE stores (upper case, no spaces) where the check gives one. */
  vatId(value: string): { readonly valid: boolean; readonly normalized?: string | undefined };
}

/** A contact of the export as MARIE's contact model takes it (the fields the export has and the model holds). */
export interface PlannedContact {
  /** The contact id in the export. */
  readonly sourceId: string;
  readonly kind: 'company' | 'person';
  readonly name: string;
  /** Kept on the external reference as the number the source knew the contact by (MARIE's contact has no field for it). */
  readonly customerNumber: string | null;
  /** Only a number that passed the check (normalised); `null` where there is none or the check refused it. */
  readonly vatId: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly addressLine1: string | null;
  readonly addressLine2: string | null;
  readonly postalCode: string | null;
  readonly city: string | null;
  /** The country of the address is a reference to a table the export does not hold: it is carried, not resolved, and not guessed. */
  readonly countrySourceId: string | null;
  readonly defaultPaymentDays: number | null;
  /** The address the old system marks for invoices (an e-mail address, scheme `EM`); `null`: none. */
  readonly eInvoiceAddress: string | null;
  /** `buyerReference` of the contact (the field of the public API description of the old system; not seen in a real export). */
  readonly buyerReference: string | null;
  /** A person whose `parent` is a planned organisation: that organisation's source id; else `null`. */
  readonly organisationSourceId: string | null;
  /** A person with a `parent` that is not a planned organisation: it stays a contact of its own. */
  readonly orphanedPerson: boolean;
  /** The person comes in as a contact person of its organisation and not as a contact of its own (`settleContactPersons`). */
  readonly becomesPerson: boolean;
  /** The further e-mail addresses and telephone numbers: contact persons without a name. */
  readonly entries: readonly PlannedContactEntry[];
  /** How many fax numbers and web addresses of the contact are left out, and further addresses beyond the number MARIE takes. */
  readonly waysLeftOut: number;
  /** A SHA-256 of the fields read from the source record (before the VAT check), to notice that a newer export has another row. */
  readonly fingerprint: string;
}

/** A further address of a contact: one e-mail address and one telephone number of one kind, without a name. */
export interface PlannedContactEntry {
  /** `<contact id>:<id of its first communication way>`: what the import remembers the entry by. */
  readonly sourceId: string;
  /** The kind as the old system names it, else a neutral word. */
  readonly department: string;
  readonly email: string | null;
  readonly phone: string | null;
}

/** The label of a further address whose kind the export does not name. */
export const UNNAMED_KIND = 'Weitere Adresse';

/** The longest e-mail address MARIE stores (a longer one is left out: cut off it would be another address) and the most further addresses per contact. */
const EMAIL_MAX = 200;
const ENTRIES_MAX = 100;
const emailFits = (value: string): boolean => value.length <= EMAIL_MAX;

export interface ContactPlan {
  /** Every planned contact, by source id. */
  readonly contacts: readonly PlannedContact[];
  /** A planned contact by its source id; `null` for one that is not in the export, or not planned. */
  readonly find: (id: string) => PlannedContact | null;
}

const asRow = (value: unknown): Row | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : null);

/** Whether a text is longer than the limit (in characters), for the truncation flag. */
const tooLong = (text: string | null, max: number): boolean => text !== null && [...text].length > max;

/** The compact form of a VAT number for comparing two of them. */
const compact = (value: string): string => value.toUpperCase().replace(/[\s.-]/gu, '');

export function planContacts(
  rows: {
    readonly contacts: readonly unknown[];
    readonly contactAddresses: readonly unknown[];
    readonly communicationWays: readonly unknown[];
    /** The table of the kinds of communication ways; absent in an export without the list. */
    readonly communicationWayKeys?: readonly unknown[] | undefined;
  },
  problems: Problems,
  checks?: ContactChecks,
): ContactPlan {
  // rows by id; identical repeats merge, different rows with one id are all dropped
  const groups = new Map<string, Row[]>();
  for (const raw of rows.contacts) {
    const row = asRow(raw);
    const id = row === null ? null : idOf(row['id']);
    if (row === null || id === null) {
      problems.add('row_unreadable', 'contact');
      continue;
    }
    groups.set(id, [...(groups.get(id) ?? []), row]);
  }
  const contacts = new Map<string, Row>();
  for (const [id, group] of groups) {
    const first = group[0] as Row;
    const json = JSON.stringify(first);
    if (group.every((row) => JSON.stringify(row) === json)) {
      if (group.length > 1) problems.add('row_duplicate_merged', 'contact', group.length - 1);
      contacts.set(id, first);
    } else {
      problems.add('row_conflicting_duplicate', 'contact', group.length);
    }
  }

  const firstBy = (list: readonly unknown[], pick: (row: Row) => boolean): Map<string, Row> => {
    const found = new Map<string, Row>();
    for (const raw of [...list].sort((a, b) => compareIds(idOf(asRow(a)?.['id']) ?? '', idOf(asRow(b)?.['id']) ?? ''))) {
      const row = asRow(raw);
      const contact = row === null ? null : idOf(row['contact']);
      if (row !== null && contact !== null && pick(row) && !found.has(contact)) found.set(contact, row);
    }
    return found;
  };
  const typeIs = (row: Row, ...types: string[]): boolean => types.includes(scalarText(row['type'])?.toUpperCase() ?? '');
  const addresses = firstBy(rows.contactAddresses, () => true);
  const mainEmail = firstBy(rows.communicationWays, (row) => typeIs(row, 'EMAIL') && flag(row['main']));
  const anyEmail = firstBy(rows.communicationWays, (row) => typeIs(row, 'EMAIL'));
  const mainPhone = firstBy(rows.communicationWays, (row) => typeIs(row, 'PHONE') && flag(row['main']));
  const anyPhone = firstBy(rows.communicationWays, (row) => typeIs(row, 'PHONE'));
  const mobile = firstBy(rows.communicationWays, (row) => typeIs(row, 'MOBILE'));

  // the kinds of the ways: a name ("Arbeit") and a code; which one is for invoices or for fax is told by these, never by an id
  const keys = new Map<string, Row>();
  for (const raw of rows.communicationWayKeys ?? []) {
    const row = asRow(raw);
    const id = row === null ? null : idOf(row['id']);
    if (row !== null && id !== null) keys.set(id, row);
  }
  const waysOf = new Map<string, Way[]>();
  for (const raw of [...rows.communicationWays].sort((a, b) => compareIds(idOf(asRow(a)?.['id']) ?? '', idOf(asRow(b)?.['id']) ?? ''))) {
    const row = asRow(raw);
    const contact = row === null ? null : idOf(row['contact']);
    const value = row === null ? null : cleanText(row['value']);
    if (row === null || contact === null || value === null) continue;
    const keyId = idOf(row['key']);
    const key = (keyId === null ? undefined : keys.get(keyId)) ?? asRow(row['key']) ?? {};
    const name = cleanText(key['name']);
    const words = `${name ?? ''} ${cleanText(key['translationCode']) ?? ''}`;
    const type = scalarText(row['type'])?.toUpperCase() ?? '';
    const way: Way = {
      id: idOf(row['id']) ?? '',
      kind: keyId ?? '',
      // a code in place of a name is no name
      label: name === null || /^[A-Z0-9]+(_[A-Z0-9]+)+$/u.test(name) ? UNNAMED_KIND : (clipText(name, 200) as string),
      channel: type === 'WEB' || /fax/iu.test(words) ? 'other' : type === 'EMAIL' ? 'email' : type === 'PHONE' || type === 'MOBILE' ? 'phone' : 'other',
      forInvoices: /rechnung|invoic/iu.test(words),
      main: flag(row['main']),
      value,
    };
    waysOf.set(contact, [...(waysOf.get(contact) ?? []), way]);
  }

  const planned: PlannedContact[] = [];
  for (const id of [...contacts.keys()].sort(compareIds)) {
    const row = contacts.get(id) as Row;
    const organisation = cleanText(row['name']);
    const person = [cleanText(row['surename']), cleanText(row['familyname'])].filter((part) => part !== null).join(' ');
    const fullName = organisation ?? (person === '' ? null : person);
    if (fullName === null) {
      problems.add('contact_name_missing', 'contact');
      continue;
    }
    const kind = organisation !== null ? 'company' : 'person';
    const address = addresses.get(id);
    const streetLines = multilineText(address?.['street'])?.split('\n') ?? [];
    const line1 = streetLines[0] ?? null;
    const line2 = streetLines.length > 1 ? streetLines.slice(1).join(', ') : null;
    const emailText = cleanText((mainEmail.get(id) ?? anyEmail.get(id))?.['value']);
    const phoneText = cleanText((mainPhone.get(id) ?? anyPhone.get(id) ?? mobile.get(id))?.['value']);
    const zip = cleanText(address?.['zip']);
    const city = cleanText(address?.['city']);
    const customerNumber = cleanText(row['customerNumber']);
    const days = scalarText(row['defaultTimeToPay']);
    const rawVat = cleanText(row['vatNumber']);
    const countrySourceId = idOf(address?.['country']);

    if ([fullName, line1, line2, zip, city, phoneText, customerNumber].some((text, index) => tooLong(text, [200, 200, 200, 20, 100, 50, 100][index] as number))) problems.add('field_truncated', 'contact');

    // the VAT number: only what MARIE's check accepts comes in
    let vatId: string | null = null;
    if (rawVat !== null) {
      const check = checks === undefined ? { valid: true, normalized: rawVat } : checks.vatId(rawVat);
      const normalized = check.normalized ?? rawVat;
      if (check.valid && [...normalized].length <= 30) vatId = normalized;
      else problems.add('contact_vat_id_refused', 'contact');
    }
    if (line1 !== null || zip !== null || city !== null) problems.add('contact_country_unresolved', 'contact');

    const defaultPaymentDays = days !== null && /^\d{1,3}$/.test(days) && Number(days) <= 365 ? Number(days) : null;
    const fields = {
      kind,
      name: clipText(fullName, 200) as string,
      customerNumber: clipText(customerNumber, 100),
      email: emailText !== null && emailFits(emailText) ? emailText : null,
      phone: clipText(phoneText, 50),
      addressLine1: clipText(line1, 200),
      addressLine2: clipText(line2, 200),
      postalCode: clipText(zip, 20),
      city: clipText(city, 100),
      countrySourceId,
      defaultPaymentDays,
    } as const;
    const ways = waysOf.get(id) ?? [];
    const invoiceWays = ways.filter((way) => way.channel === 'email' && way.forInvoices && z.email().max(EMAIL_MAX).safeParse(way.value).success);
    const eInvoiceAddress = (invoiceWays.find((way) => way.main) ?? invoiceWays[0])?.value ?? null;
    problems.add('contact_email_too_long', 'contact', new Set(ways.filter((way) => way.channel === 'email' && !emailFits(way.value)).map((way) => emailKey(way.value))).size);
    const parent = kind === 'person' ? idOf(row['parent']) : null;
    const parentRow = parent === null ? undefined : contacts.get(parent);
    const { entries, leftOut } = furtherAddresses(id, ways, [emailText, eInvoiceAddress], [phoneText]);
    planned.push({
      sourceId: id,
      ...fields,
      eInvoiceAddress,
      buyerReference: clipText(cleanText(row['buyerReference']), 200),
      organisationSourceId: parentRow !== undefined && cleanText(parentRow['name']) !== null ? parent : null,
      orphanedPerson: parent !== null && (parentRow === undefined || cleanText(parentRow['name']) === null),
      becomesPerson: false,
      entries,
      waysLeftOut: leftOut,
      vatId,
      fingerprint: createHash('sha256').update(JSON.stringify([id, fields, rawVat])).digest('hex'),
    });
  }

  // twins: nothing is merged, both are imported, and each one says so
  const flagTwins = (key: (contact: PlannedContact) => string | null, reason: 'contact_vat_id_shared' | 'contact_name_shared'): void => {
    const counts = new Map<string, number>();
    for (const contact of planned) {
      const value = key(contact);
      if (value !== null) counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    for (const contact of planned) {
      const value = key(contact);
      if (value !== null && (counts.get(value) ?? 0) > 1) problems.add(reason, 'contact');
    }
  };
  flagTwins((contact) => (contact.vatId === null ? null : compact(contact.vatId)), 'contact_vat_id_shared');
  flagTwins((contact) => contact.name, 'contact_name_shared');

  const byId = new Map(planned.map((contact) => [contact.sourceId, contact]));
  return { contacts: planned, find: (id) => byId.get(id) ?? null };
}

interface Way {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  /** `other`: fax, web address or a type that is neither. */
  readonly channel: 'email' | 'phone' | 'other';
  readonly forInvoices: boolean;
  readonly main: boolean;
  readonly value: string;
}

const emailKey = (value: string): string => value.toLowerCase();
const phoneKey = (value: string): string => value.replace(/[\s\-/().]/gu, '');

/** The ways the contact's own fields do not take, one entry per kind and pair of an e-mail address and a telephone number; repeats are dropped. */
function furtherAddresses(contactId: string, ways: readonly Way[], takenEmails: readonly (string | null)[], takenPhones: readonly (string | null)[]): { entries: PlannedContactEntry[]; leftOut: number } {
  const emails = new Set(takenEmails.filter((value) => value !== null).map(emailKey));
  const phones = new Set(takenPhones.filter((value) => value !== null).map(phoneKey));
  const byKind = new Map<string, { label: string; email: Way[]; phone: Way[] }>();
  let leftOut = 0;
  for (const way of ways) {
    if (way.channel === 'other') {
      // a fax number that is the contact's telephone number is not left out
      if (!phones.has(phoneKey(way.value))) leftOut += 1;
      continue;
    }
    if (way.channel === 'email' && !emailFits(way.value)) continue;
    const seen = way.channel === 'email' ? emails : phones;
    const key = way.channel === 'email' ? emailKey(way.value) : phoneKey(way.value);
    if (seen.has(key)) continue;
    seen.add(key);
    const group = byKind.get(way.kind) ?? { label: way.label, email: [], phone: [] };
    group[way.channel].push(way);
    byKind.set(way.kind, group);
  }
  const entries: PlannedContactEntry[] = [];
  for (const group of byKind.values()) {
    for (let index = 0; index < Math.max(group.email.length, group.phone.length); index += 1) {
      const email = group.email[index];
      const phone = group.phone[index];
      const first = [email?.id, phone?.id].filter((id) => id !== undefined).sort(compareIds)[0] as string;
      entries.push({ sourceId: `${contactId}:${first}`, department: group.label, email: email?.value ?? null, phone: clipText(phone?.value ?? null, 50) });
    }
  }
  leftOut += Math.max(0, entries.length - ENTRIES_MAX);
  return { entries: entries.slice(0, ENTRIES_MAX), leftOut };
}

/**
 * Decides which persons of an organisation become its contact persons (ADR-0071, section 6): every one that nothing the plan brings in names as its
 * contact (`named`: source ids). Says what happens to persons and further addresses, as counts.
 */
export function settleContactPersons(contacts: readonly PlannedContact[], named: ReadonlySet<string>, problems: Problems): readonly PlannedContact[] {
  return contacts.map((contact) => {
    const becomesPerson = contact.organisationSourceId !== null && !named.has(contact.sourceId);
    if (contact.organisationSourceId !== null) problems.add(becomesPerson ? 'contact_person_entry' : 'contact_person_kept_named', 'contact');
    else if (contact.orphanedPerson) problems.add('contact_person_kept_no_organisation', 'contact');
    if (becomesPerson) {
      problems.add('contact_person_address_left_out', 'contact', contact.entries.length);
    } else {
      problems.add('contact_further_address', 'contact', contact.entries.length);
      if (contact.eInvoiceAddress !== null) problems.add('contact_e_invoice_address', 'contact');
    }
    problems.add('contact_way_left_out', 'contact', contact.waysLeftOut);
    return { ...contact, becomesPerson };
  });
}
