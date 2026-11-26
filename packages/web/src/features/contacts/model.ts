import { useQuery } from '@tanstack/react-query';
import type { CommandOutput } from '../../api/client';
import { commandQuery } from '../../api/hooks';
import type { Locale } from '../../i18n';

export type Contact = CommandOutput<'contact.list'>['contacts'][number];
export type Hint = CommandOutput<'contact.create'>['hints'][number];

/** The countries a contact is likely to be in: Austria first, the other member states of the EU, and the usual others. */
export const COUNTRIES: readonly string[] = [
  'AT', 'DE', 'CH', 'IT', 'CZ', 'SK', 'HU', 'SI', 'LI', 'FR', 'NL', 'BE', 'LU', 'ES', 'PT', 'PL', 'DK', 'SE', 'FI', 'IE', 'GR', 'BG', 'RO', 'HR', 'CY', 'MT', 'EE', 'LV', 'LT', 'GB', 'US',
];

export function countryName(code: string, locale: Locale): string {
  try {
    return new Intl.DisplayNames([locale === 'en' ? 'en' : 'de-AT'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** The text of a hint or issue in the person's language; the server's English text is the fallback. */
export function localized(texts: Readonly<Record<string, string>>, locale: Locale): string {
  return texts[locale] ?? texts['en'] ?? Object.values(texts)[0] ?? '';
}

/** Customers for the invoice picker: not archived, up to 200 (a small business has fewer). */
export function useCustomers() {
  return useQuery(commandQuery('contact.list', { isCustomer: true, limit: 200 }, 30_000));
}

export function addressLines(contact: Pick<Contact, 'addressLine1' | 'addressLine2' | 'postalCode' | 'city' | 'country'>): string[] {
  const place = [contact.postalCode, contact.city].filter((part): part is string => part !== null && part !== '').join(' ');
  return [contact.addressLine1, contact.addressLine2, place, contact.country].filter((line): line is string => line !== null && line !== '');
}
