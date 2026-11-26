import { CommandRegistry, CountryRegistry, registerAgentCommands } from '@marie/core';
import { austria } from '@marie/country-at';
import { registerBookingCommands, registerImportCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { registerReceiptCommands, type ReceiptCommandOptions } from '@marie/receipts';

/**
 * The country modules and the command registry of this installation: every
 * ledger command and every receipt command, with the country modules they
 * resolve through the registry. This is the one place that knows both the
 * country module and the ledger.
 */
export function createCommandRegistry(options: ReceiptCommandOptions = {}): { readonly countries: CountryRegistry; readonly registry: CommandRegistry } {
  const countries = new CountryRegistry();
  countries.register(austria);
  const registry = new CommandRegistry();
  registerLedgerCommands(registry);
  registerTaxProfileCommands(registry, countries);
  registerBookingCommands(registry, countries);
  registerVatReturnCommands(registry, countries);
  registerReceiptCommands(registry, countries, options);
  registerImportCommands(registry);
  registerAgentCommands(registry);
  const problems = registry.problems();
  if (problems.length > 0) throw new Error(`The command registry is inconsistent:\n${problems.join('\n')}`);
  return { countries, registry };
}
