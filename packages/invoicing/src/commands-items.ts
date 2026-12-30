/**
 * The items catalogue (ADR-0036): items are templates for document lines, never binding prices. Scopes: `items:read` / `items:write`.
 * Risk `draft` (the class below `book`: an agent may act alone), audited like every command.
 */
import { defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { LEDGER_STORE } from '@marie/ledger';
import { z } from 'zod';
import { unitNameOf } from './engine.js';
import { InvoicingError } from './errors.js';
import { ITEM_STORE, type ItemFields } from './repository.js';
import { id, itemFieldsInput, itemOutput } from './schemas.js';

/** The income account of an item must exist and be an active income account. */
async function checkAccount(context: HandlerContext, accountId: string | null): Promise<void> {
  if (accountId === null) return;
  const account = (await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false })).find((candidate) => candidate.id === accountId);
  if (account === undefined) throw new InvoicingError('account_not_found', `No account ${accountId}.`);
  if (account.kind !== 'income' || !account.active) throw new InvoicingError('invalid_input', `Account ${account.key} must be an active income account.`);
}

const fieldsOf = (input: z.output<typeof itemFieldsInput>): ItemFields => ({
  number: input.number,
  name: input.name,
  description: input.description,
  unit: input.unit,
  unitName: unitNameOf(input, 'invalid_input'),
  unitPriceNet: input.unitPriceNet,
  accountId: input.accountId,
  taxCodeKey: input.taxCodeKey,
});

export function registerItemCommands(registry: CommandRegistry): void {
  registry.register(
    defineCommand({
      name: 'item.create',
      description:
        'Create an item of the catalogue: a template for invoice and estimate lines (number, name, description, unit, net unit price, income account, preferred tax code). A line copies what you send; the item changes no document.',
      input: itemFieldsInput,
      output: z.object({ item: itemOutput }),
      scope: 'items:write',
      risk: 'draft',
      inverse: 'item.delete',
      handler: async (input, context) => {
        await checkAccount(context, input.accountId);
        return { item: itemOutput.parse(await context.tx.get(ITEM_STORE).create(fieldsOf(input))) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'item.update',
      description: 'Change an item. Give the whole item as it should be (as item.create) and the version you read (`expectedVersion`); a changed item changes no draft and no issued document.',
      input: itemFieldsInput.extend({ id, expectedVersion: z.int().min(1) }),
      output: z.object({ item: itemOutput }),
      scope: 'items:write',
      risk: 'draft',
      inverse: 'item.update',
      handler: async ({ id: itemId, expectedVersion, ...fields }, context) => {
        const repo = context.tx.get(ITEM_STORE);
        if ((await repo.get(itemId)) === undefined) throw new InvoicingError('item_not_found', `No item ${itemId}.`);
        await checkAccount(context, fields.accountId);
        return { item: itemOutput.parse(await repo.update(itemId, fieldsOf(fields), expectedVersion)) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'item.archive',
      description: 'Archive an item: it is no longer offered for new lines; documents that use it are not touched. Bring it back with item.restore.',
      input: z.object({ id }),
      output: z.object({ item: itemOutput }),
      scope: 'items:write',
      risk: 'draft',
      inverse: 'item.restore',
      handler: async (input, context) => ({ item: itemOutput.parse(await context.tx.get(ITEM_STORE).setArchived(input.id, true)) }),
    }),
  );

  registry.register(
    defineCommand({
      name: 'item.restore',
      description: 'Bring an archived item back.',
      input: z.object({ id }),
      output: z.object({ item: itemOutput }),
      scope: 'items:write',
      risk: 'draft',
      inverse: 'item.archive',
      handler: async (input, context) => ({ item: itemOutput.parse(await context.tx.get(ITEM_STORE).setArchived(input.id, false)) }),
    }),
  );

  registry.register(
    defineCommand({
      name: 'item.delete',
      description: 'Delete an item that no document line uses (`item_in_use` otherwise: archive it instead).',
      input: z.object({ id }),
      output: z.object({ id }),
      scope: 'items:write',
      risk: 'draft',
      inverse: 'item.create',
      handler: async (input, context) => {
        await context.tx.get(ITEM_STORE).delete(input.id);
        return { id: input.id };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'item.get',
      description: 'One item, with whether any document line uses it.',
      input: z.object({ id }),
      output: z.object({ item: itemOutput, inUse: z.boolean() }),
      scope: 'items:read',
      risk: 'read',
      handler: async ({ id: itemId }, context) => {
        const repo = context.tx.get(ITEM_STORE);
        const item = await repo.get(itemId);
        if (item === undefined) throw new InvoicingError('item_not_found', `No item ${itemId}.`);
        return { item: itemOutput.parse(item), inUse: await repo.inUse(itemId) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'item.list',
      description:
        'List items by name. `search` finds a part of the number, the name or the description (accents and case ignored). Archived items are left out unless asked for. Page with `after` (the name and id of the last item of the previous page).',
      input: z.object({
        search: z.string().trim().min(1).max(200).optional(),
        includeArchived: z.boolean().default(false),
        limit: z.int().min(1).max(200).default(50),
        after: z.object({ name: z.string(), id }).optional(),
      }),
      output: z.object({ items: z.array(itemOutput), next: z.object({ name: z.string(), id }).nullable() }),
      scope: 'items:read',
      risk: 'read',
      handler: async (input, context) => {
        const rows = await context.tx.get(ITEM_STORE).list({ search: input.search, includeArchived: input.includeArchived, limit: input.limit, after: input.after });
        const last = rows.at(-1);
        return { items: rows.map((row) => itemOutput.parse(row)), next: rows.length === input.limit && last !== undefined ? { name: last.name, id: last.id } : null };
      },
    }),
  );
}
