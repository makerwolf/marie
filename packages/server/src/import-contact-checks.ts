/**
 * The port of the plan for contacts (`ContactChecks` of `@marie/import-sevdesk`) filled from a country module: does a VAT number
 * pass MARIE's check (`identifiers.validate`, the check `contact.create` runs). The import package knows no country; this is the one
 * place that reads the module for it (docs/spikes/0017-import-sevdesk-notes.md, "Contacts").
 *
 * The country of the address is not known from the export (it is a reference to a table the export does not hold), so the number is
 * checked against the country its own prefix names, not against the organization's: a German number is checked as a German one. The
 * prefix is only used for the check; no country is stored on the contact. A number without a letter prefix is checked against the
 * country of the module, as `contact.create` does for a contact without a country. The check is a syntax check, nothing more.
 */
import type { austria } from '@marie/country-at';
import type { ContactChecks } from '@marie/import-sevdesk';

/** A country module (the type of the Austrian one is the interface `CountryModule`). */
type Module = typeof austria;

export function contactChecksOf(module: Module): ContactChecks {
  return {
    vatId: (value) => {
      const compact = value.toUpperCase().replace(/[\s.-]/gu, '');
      const prefix = /^[A-Z]{2}/u.exec(compact)?.[0];
      // the prefix of a Greek number is EL, the country code is GR
      const country = prefix === undefined ? module.meta.code : prefix === 'EL' ? 'GR' : prefix;
      const check = module.identifiers.validate('vat_id', value, country);
      return { valid: check.valid, normalized: check.normalized };
    },
  };
}
