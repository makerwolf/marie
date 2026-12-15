import type { CommandRegistry, CountryRegistry } from '@marie/core';
import { registerMailCommands } from './commands-mail.js';
import { registerEstimateCommands } from './commands-estimates.js';
import { registerDocumentCommands, type InvoiceCommandOptions } from './commands-documents.js';
import { registerContactImportCommands, registerItemImportCommands } from './commands-import.js';
import { registerInvoiceImportCommands, type InvoiceImportOptions } from './commands-import-invoice.js';
import { registerItemCommands } from './commands-items.js';
import { registerFontCommands } from './commands-fonts.js';
import { registerLayoutCommands } from './commands-layouts.js';
import { registerMasterDataCommands } from './commands-master.js';
import { registerReopenCommands } from './commands-reopen.js';
import { noMail, type MailCommandOptions } from './mail.js';
import { registerPaymentCommands } from './commands-payments.js';

export * from './advance.js';
export * from './commands-documents.js';
export * from './commands-estimates.js';
export * from './commands-import.js';
export * from './commands-import-invoice.js';
export * from './commands-items.js';
export * from './commands-fonts.js';
export * from './commands-layouts.js';
export * from './commands-mail.js';
export * from './commands-master.js';
export * from './commands-payments.js';
export * from './commands-reopen.js';
export * from './reopen.js';
export * from './deductions.js';
export * from './errors.js';
export * from './layouts.js';
export * from './layout-file.js';
export * from './line-text.js';
export * from './mail.js';
export * from './mail-templates.js';
export * from './memory.js';
export * from './memory-layouts.js';
export * from './memory-fonts.js';
export * from './numbering.js';
export * from './repository.js';
export * from './schemas.js';
export * from './snapshot.js';
export * from './totals.js';

/** Registers every invoicing command: profile, contacts, number sequences, estimates, invoices, payments. */
export function registerInvoicingCommands(registry: CommandRegistry, countries: CountryRegistry, options: InvoiceCommandOptions & InvoiceImportOptions & { readonly mail?: MailCommandOptions }): void {
  registerMasterDataCommands(registry, countries);
  registerFontCommands(registry);
  registerLayoutCommands(registry, countries, options);
  registerItemCommands(registry);
  registerContactImportCommands(registry, countries);
  registerItemImportCommands(registry);
  registerInvoiceImportCommands(registry, countries, options);
  registerDocumentCommands(registry, countries, options);
  registerEstimateCommands(registry, countries, options);
  registerPaymentCommands(registry, countries);
  registerReopenCommands(registry);
  registerMailCommands(registry, options.mail ?? noMail);
}
