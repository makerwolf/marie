/**
 * Who a document is proposed to be sent to (ADR-0071 section 5), and the addresses a person may choose from. Pure: the caller reads the records.
 *
 * Only addresses that are not empty count, archived persons never do, and no address appears twice (compared without case).
 */
import type { ContactPersonRecord, ContactRecord } from './repository.js';

export const PROPOSAL_SOURCES = ['e_invoice_address', 'marked_persons', 'document_person', 'contact'] as const;
export type ProposalSource = (typeof PROPOSAL_SOURCES)[number];

export const CHOICE_SOURCES = ['e_invoice_address', 'contact', 'person'] as const;

export interface AddressChoice {
  readonly email: string;
  /** The contact's name, or the person's name (else department). */
  readonly label: string;
  /** The person's function, else department where the label is the name. */
  readonly detail: string | null;
  readonly source: (typeof CHOICE_SOURCES)[number];
}

export interface Recipients {
  readonly to: string[];
  readonly cc: string[];
  /** Which rule gave `to`; null without a proposal. */
  readonly toSource: ProposalSource | null;
  readonly choices: AddressChoice[];
}

/** `document.send` takes no more per field; further addresses stay among the choices. */
const MAX_PER_FIELD = 10;

const filled = (value: string | null | undefined): string => value?.trim() ?? '';

function unique<T>(items: readonly T[], addressOf: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = addressOf(item).toLowerCase();
    if (key === '' || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function recipientsOf(input: {
  readonly estimate: boolean;
  readonly contact: ContactRecord | undefined;
  /** The persons of the contact; archived ones are left out here. */
  readonly persons: readonly ContactPersonRecord[];
  /** The address of the person the document names: the live one, or the one frozen at the issue (the caller decides). */
  readonly documentPersonEmail: string | null;
}): Recipients {
  const { estimate, contact } = input;
  const persons = input.persons.filter((person) => person.archivedAt === null);
  const eInvoice = contact?.eInvoiceAddressScheme === 'EM' ? filled(contact.eInvoiceAddress) : '';
  const general = filled(contact?.email);
  const documentPerson = filled(input.documentPersonEmail);
  const marked = persons.filter((person) => (estimate ? person.forEstimates : person.forInvoices)).map((person) => filled(person.email));

  const rules: readonly (readonly [ProposalSource, readonly string[]])[] = estimate
    ? [['document_person', [documentPerson]], ['marked_persons', marked], ['contact', [general]]]
    : [['e_invoice_address', [eInvoice]], ['marked_persons', marked], ['document_person', [documentPerson]], ['contact', [general]]];
  let to: string[] = [];
  let toSource: ProposalSource | null = null;
  for (const [source, addresses] of rules) {
    to = unique(addresses, (address) => address).slice(0, MAX_PER_FIELD);
    if (to.length > 0) {
      toSource = source;
      break;
    }
  }
  const inTo = new Set(to.map((address) => address.toLowerCase()));
  const cc = !estimate && documentPerson !== '' && !inTo.has(documentPerson.toLowerCase()) ? [documentPerson] : [];

  const own: AddressChoice[] =
    contact === undefined
      ? []
      : [
          { email: eInvoice, label: contact.name, detail: null, source: 'e_invoice_address' },
          { email: general, label: contact.name, detail: null, source: 'contact' },
        ];
  const theirs: AddressChoice[] = persons.map((person) => ({
    email: filled(person.email),
    label: person.name ?? person.department ?? '',
    detail: person.function ?? (person.name === null ? null : person.department),
    source: 'person',
  }));
  return { to, cc, toSource, choices: unique([...own, ...theirs], (choice) => choice.email) };
}
