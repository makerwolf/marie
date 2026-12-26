/**
 * `bank_settings.get` and `bank_settings.set`: the settings of the bank page of one organization. Whether the clear proposals (ADR-0020, amendment of 2026-12-20)
 * and the clear transfers between own accounts (ADR-0076) are booked by themselves after an import or a fetch. Off until a person switches it on; an agent's change waits for a person.
 */
import { defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { z } from 'zod';
import { BANK_SETTING_STORE, type BankSettingRepository } from './bank-setting.js';
import { BankError } from './repository.js';

const settingOutput = z.object({
  autoBookClear: z.boolean().describe('Clear proposals are matched and posted by themselves after an import or a fetch.'),
  autoBookTransfers: z.boolean().describe('Clear transfers between own bank accounts are booked and posted by themselves after an import or a fetch.'),
  /** Null while nobody ever changed it (the default, off). */
  changedAt: z.string().nullable(),
  changedBy: z.object({ type: z.string(), id: z.string() }).nullable(),
});

const store = (context: HandlerContext): BankSettingRepository => {
  const found = context.tx.tryGet?.(BANK_SETTING_STORE);
  if (found === undefined) throw new BankError('not_supported_yet', 'This installation does not store bank settings.');
  return found;
};

const viewOf = (record: Awaited<ReturnType<BankSettingRepository['current']>>): z.output<typeof settingOutput> =>
  record === undefined
    ? { autoBookClear: false, autoBookTransfers: false, changedAt: null, changedBy: null }
    : { autoBookClear: record.autoBookClear, autoBookTransfers: record.autoBookTransfers, changedAt: record.updatedAt, changedBy: { ...record.updatedBy } };

export function registerBankSettingsCommands(registry: CommandRegistry): void {
  registry.register(
    defineCommand({
      name: 'bank_settings.get',
      description:
        'The settings of the bank page of the organization: autoBookClear, whether a clear proposal (a document whose number stands in the text of the movement, the same amount, no other candidate, the books\' currency, the movement untouched) ' +
        'is matched and posted by itself after an import or a fetch (ADR-0020); autoBookTransfers, whether a clear transfer between own bank accounts is (ADR-0076, bank_transaction.transfer_proposals). Both off by default.',
      input: z.object({}),
      output: settingOutput,
      scope: 'bank:read',
      risk: 'read',
      handler: async (_input, context) => viewOf(await store(context).current()),
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_settings.set',
      description:
        'Switch the automatic booking of clear proposals (autoBookClear) and of clear transfers between own bank accounts (autoBookTransfers, ADR-0076) on or off for the organization; give one or both, the other keeps its value. autoBookClear on: after bank_statement.import and bank_connection.fetch, and by bank_transaction.book_clear_proposals, ' +
        'every clear proposal is matched with its ready receipt or issued invoice and the entry is posted, marked `automatic` on the link; a refused posting leaves the movement open. ' +
        'With autoBookTransfers on, the clear transfers are booked and posted before that. Never for an agent\'s own import or fetch. An agent\'s change of the setting waits for a person to confirm. The change is in the audit log.',
      input: z
        .object({ autoBookClear: z.boolean().optional(), autoBookTransfers: z.boolean().optional() })
        .refine((input) => input.autoBookClear !== undefined || input.autoBookTransfers !== undefined, { message: 'Give autoBookClear, autoBookTransfers or both.' }),
      output: settingOutput.extend({ previous: z.boolean().describe('autoBookClear before the change.'), previousTransfers: z.boolean().describe('autoBookTransfers before the change.') }),
      scope: 'bank:write',
      risk: 'irreversible',
      inverse: 'bank_settings.set',
      handler: async (input, context) => {
        const repository = store(context);
        const current = await repository.current();
        const previous = current?.autoBookClear === true;
        const previousTransfers = current?.autoBookTransfers === true;
        const saved = await repository.save({ autoBookClear: input.autoBookClear ?? previous, autoBookTransfers: input.autoBookTransfers ?? previousTransfers });
        return { ...viewOf(saved), previous, previousTransfers };
      },
    }),
  );
}
