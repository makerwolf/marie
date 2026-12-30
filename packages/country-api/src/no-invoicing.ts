import { NotSupportedYetError, type CountryModule } from './index.js';

const unsupported = (what: string): never => {
  throw new NotSupportedYetError(`This country module does not support ${what} yet.`);
};

/**
 * For test doubles and modules that cannot issue invoices yet: every call refuses with `NotSupportedYetError`, the
 * resolver suggests nothing.
 */
export const NO_INVOICING: Pick<CountryModule, 'invoiceRules' | 'identifiers' | 'invoiceTexts'> & { readonly resolve: CountryModule['tax']['resolve'] } = {
  invoiceRules: {
    validate: () => unsupported('invoice rules'),
    validateEstimate: () => [],
    requiredNotes: () => unsupported('invoice rules'),
    simplified: () => unsupported('invoice rules'),
    advanceFinalSupport: () => ({ supported: false, reason: { en: 'This country module does not support advance and final invoices.' } }),
    numbering: () => unsupported('invoice rules'),
    // Nothing is known, so nothing is demanded: a layout is then checked against no statement.
    requiredSellerStatements: () => [],
    defaultIncomeAccount: () => undefined,
  },
  identifiers: { validate: () => unsupported('identifier checks') },
  invoiceTexts: { labels: () => unsupported('invoice texts') },
  resolve: () => ({ suggestions: [], noSuggestionReason: { en: 'This country module has no tax code rules for invoices.' } }),
};
