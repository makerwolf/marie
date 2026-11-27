import type { CommandRegistry, CountryRegistry } from '@marie/core';
import { registerDocumentCommands, type InvoiceCommandOptions } from './commands-documents.js';
import { registerMasterDataCommands } from './commands-master.js';
import { registerReopenCommands } from './commands-reopen.js';
import { registerPaymentCommands } from './commands-payments.js';

export * from './commands-documents.js';
export * from './commands-master.js';
export * from './commands-payments.js';
export * from './commands-reopen.js';
export * from './reopen.js';
export * from './errors.js';
export * from './memory.js';
export * from './numbering.js';
export * from './repository.js';
export * from './schemas.js';
export * from './snapshot.js';
export * from './totals.js';

/** Registers every invoicing command: profile, contacts, number sequences, invoices, payments. */
export function registerInvoicingCommands(registry: CommandRegistry, countries: CountryRegistry, options: InvoiceCommandOptions): void {
  registerMasterDataCommands(registry, countries);
  registerDocumentCommands(registry, countries, options);
  registerPaymentCommands(registry, countries);
  registerReopenCommands(registry);
}
