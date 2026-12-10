/**
 * The port of the plan for open years (`OpenYearCountry` of `@marie/import-sevdesk`) filled from a country module. The import
 * package knows no country; this is the one place that reads the module for it (docs/spikes/0017-import-sevdesk-notes.md,
 * "Open years"). The category identifier is the template key of the chart (`AT:ea.office_supplies`): the organization's account
 * carries it as `templateKey`, so the apply step finds the real account by it.
 */
import { vehicleKnowledge, type austria } from '@marie/country-at';
import type { OpenYearCategory, OpenYearCountry, OpenYearTaxCode } from '@marie/import-sevdesk';

/** A country module (the type of the Austrian one is the interface `CountryModule`). */
type Module = typeof austria;

export function openYearCountryOf(module: Module): OpenYearCountry {
  const locale = module.meta.locales[0] as string;
  return {
    knowledgeFrom: module.meta.knowledgeFrom,
    knowledgeUntil: module.meta.knowledgeUntil,
    vehicles: vehicleKnowledge,
    taxCodes: (on): readonly OpenYearTaxCode[] =>
      module.tax.codes(on).filter(
        // The exempt output codes of § 6 Abs 1 UStG (ADR-0046) are not offered as targets of the invoice mapping: an imported invoice
        // would need the exemption note and the check of the code against the activity, which the import does not do.
        (code) => !(code.category === 'exempt' && code.direction === 'output'),
      ).map((code) => taxCodeOf(code, locale)),
    // An income receipt (a revenue voucher of an open year, ADR-0045 slice 4) is a document of another party: the exempt codes are for it, so all codes are offered.
    incomeTaxCodes: (on): readonly OpenYearTaxCode[] => module.tax.codes(on).map((code) => taxCodeOf(code, locale)),
    rateDate: (input) => module.tax.rateDate({ paymentDate: input.paymentDate, ...(input.supplyDate !== undefined && { supplyDate: input.supplyDate }) }).date,
    // Every scheme of the module: the expense categories of the template do not differ between them for a person who buys.
    expenseCategories: (on): readonly OpenYearCategory[] => categoriesOf(module, on, locale, 'expense'),
    // The income categories of the template, for the issued invoices (the system accounts are left out).
    incomeCategories: (on): readonly OpenYearCategory[] => categoriesOf(module, on, locale, 'income'),
  };
}

function taxCodeOf(code: ReturnType<Module['tax']['codes']>[number], locale: string): OpenYearTaxCode {
  return {
    key: code.key,
    direction: code.direction,
    rateBp: code.rate,
    // The document shows no tax and the booking computes it (posting policy: category reverse_charge or intra_community).
    reverseCharge: code.category === 'reverse_charge' || code.category === 'intra_community',
    inputDeductible: code.inputDeductible ?? true,
    validFrom: code.validFrom,
    validUntil: code.validUntil ?? null,
    label: code.labels?.[locale] ?? null,
  };
}

function categoriesOf(module: Module, on: string, locale: string, kind: 'expense' | 'income'): readonly OpenYearCategory[] {
  const found = new Map<string, OpenYearCategory>();
  for (const scheme of module.taxProfile.schemes()) {
    for (const account of module.chart.template(scheme.key, on)) {
      if (account.kind === kind && account.systemRole === undefined && !found.has(account.key)) found.set(account.key, { key: account.key, label: account.labels[locale] ?? null, examples: account.examples?.[locale] ?? null, defaultTaxCode: account.defaultTaxCode ?? null });
    }
  }
  return [...found.values()];
}
