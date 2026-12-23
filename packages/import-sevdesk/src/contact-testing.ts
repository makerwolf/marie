/**
 * Support for the tests that run the contacts through the command layer with in-memory stores and a toy country (not exported from
 * the package). The toy check of a VAT number: two upper-case letters and eight to ten letters or digits.
 */
import type { IdentifierCheck, CountryModule } from '@marie/country-api';
import { createInMemoryInvoicing } from '@marie/invoicing';
import type { ContactChecks } from './contacts.js';

const validate: CountryModule['identifiers']['validate'] = (kind, value): IdentifierCheck => {
  const normalized = value.toUpperCase().replace(/[\s.-]/gu, '');
  const valid = kind === 'vat_id' ? /^[A-Z]{2}[A-Z0-9]{8,10}$/u.test(normalized) : normalized.length >= 3;
  return valid ? { valid, level: 'format', normalized, formatVerified: false } : { valid, level: 'format', formatVerified: false };
};

/** The identifiers of a toy country (the command `contact.import` asks the organization's country module, as `contact.create` does). */
export const toyIdentifiers: CountryModule['identifiers'] = { validate };

/** The port of the plan for contacts, with the same toy check. */
export const toyContactChecks: ContactChecks = { vatId: (value) => validate('vat_id', value, 'XX') };

/** The in-memory contact store of the invoicing package. */
export const inMemoryContactStore = () => inMemoryInvoicing().contacts;

/** The in-memory stores of the invoicing package that the contact commands read. */
export const inMemoryInvoicing = () => createInMemoryInvoicing({ entryState: async () => 'gone', constraints: {} as never });
