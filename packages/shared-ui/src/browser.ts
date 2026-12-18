/** The part of the package that has no Node dependency: the browser app imports this entry, not the main one. */
export { SUPPORTED_LOCALES, isLocale, negotiateLocale, type Locale } from './locale.js';
export { describeRisk, describeScope, type RiskKey, type ScopeText } from './scope-messages.js';
export * from './theme.js';
