import type { CommandRegistry, CountryRegistry } from '@marie/core';
import { registerMailCommands } from './commands-mail.js';
import { registerEstimateCommands } from './commands-estimates.js';
import { registerDocumentCommands, type InvoiceCommandOptions } from './commands-documents.js';
import { registerContactImportCommands } from './commands-import.js';
import { registerMasterDataCommands } from './commands-master.js';
import { registerReopenCommands } from './commands-reopen.js';
import { noMail, type MailCommandOptions } from './mail.js';
import { registerPaymentCommands } from './commands-payments.js';

export * from './commands-documents.js';
export * from './commands-estimates.js';
export * from './commands-import.js';
export * from './commands-mail.js';
export * from './commands-master.js';
export * from './commands-payments.js';
export * from './commands-reopen.js';
export * from './reopen.js';
export * from './errors.js';
export * from './mail.js';
export * from './mail-templates.js';
export * from './memory.js';
export * from './numbering.js';
export * from './repository.js';
export * from './schemas.js';
export * from './snapshot.js';
export * from './totals.js';

/** Registers every invoicing command: profile, contacts, number sequences, estimates, invoices, payments. */
export function registerInvoicingCommands(registry: CommandRegistry, countries: CountryRegistry, options: InvoiceCommandOptions & { readonly mail?: MailCommandOptions }): void {
  registerMasterDataCommands(registry, countries);
  registerContactImportCommands(registry, countries);
  registerDocumentCommands(registry, countries, options);
  registerEstimateCommands(registry, countries, options);
  registerPaymentCommands(registry, countries);
  registerReopenCommands(registry);
  registerMailCommands(registry, options.mail ?? noMail);
}
