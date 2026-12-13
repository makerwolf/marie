import { defineCommand, type CommandRegistry, type CountryRegistry } from '@marie/core';
import { OutsideKnowledgeError } from '@marie/country-api';
import { LEDGER_STORE, organizationOf } from '@marie/ledger';
import { z } from 'zod';
import { id, repository, requireReceipt, today } from './commands-shared.js';
import { proposeFromHistory, supplierKeyOf } from './supplier-history.js';

/** Receipt commands that propose values (ADR-0057). Nothing they answer is stored. */
export function registerReceiptProposalCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'receipt.line_proposals',
      description:
        'Proposals for the category (accountId) and the tax code (taxCodeKey) of the lines of a receipt, from the SUPPLIER HISTORY: the booked and imported receipts ' +
        'of the same supplier and direction (the last five; the same supplier is the VAT id, or without one the name without case, accents and legal form). ' +
        'The category is proposed when the earlier receipts agree (one or two: all; three or more: at least three and the newest among them), per line by the line of the same rate, else the largest. ' +
        'The tax code is the one earlier lines with that category and rate had, else the default code of the category when its rate fits the line; never for a line without tax. ' +
        'These are proposals only: NOTHING IS STORED, the receipt is not changed. Apply them with receipt.update if you agree; a field of a line that already holds a value should keep it. ' +
        'The lines are those stored on the receipt, matched by position; accountId and taxCodeKey are null where nothing is proposed. source is null (and lines empty) for a receipt of a receipt series ' +
        '(its template decides), for a receipt without supplier VAT id and name, and when no earlier receipt of the supplier counts; mixed says that earlier receipts of the supplier had different categories. Read-only.',
      input: z.object({ receiptId: id }),
      output: z.object({
        source: z.enum(['history']).nullable(),
        supplierReceipts: z.int().min(0),
        mixed: z.boolean(),
        lines: z.array(z.object({ position: z.int(), accountId: id.nullable(), taxCodeKey: z.string().nullable() })),
      }),
      scope: 'receipts:read',
      risk: 'read',
      handler: async ({ receiptId }, context) => {
        const none = { source: null, supplierReceipts: 0, mixed: false, lines: [] };
        const receipt = await requireReceipt(context, receiptId);
        if (receipt.series !== null) return none;
        const supplier = supplierKeyOf(receipt);
        if (supplier === null) return none;
        const history = await repository(context).supplierHistory({ direction: receipt.direction, excludeReceiptId: receipt.id, supplier });
        if (history.length === 0) return none;

        const organization = await organizationOf(context);
        const accounts = new Map((await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false })).map((account) => [account.id, account]));
        // the codes the receipt can carry on the date its booking takes them (service end or document date), as the tax code list for receipts offers them
        const on = receipt.serviceDateTo ?? receipt.issueDate ?? today(context);
        const side = receipt.direction === 'income' ? 'output' : 'input';
        const rates = new Map<string, number>();
        try {
          for (const code of countries.get(organization.country).tax.codes(on)) if (code.direction === side || code.direction === 'both') rates.set(code.key, code.rate);
        } catch (error) {
          if (!(error instanceof OutsideKnowledgeError)) throw error;
        }
        const wantedKind = receipt.direction === 'income' ? 'income' : 'expense';
        const proposals = proposeFromHistory(receipt.lines, history, {
          categoryUsable: (accountId) => {
            const account = accounts.get(accountId);
            return account !== undefined && account.active && account.kind === wantedKind;
          },
          defaultTaxCodeOf: (accountId) => accounts.get(accountId)?.defaultTaxCode ?? null,
          taxCodeRate: (key) => rates.get(key),
        });
        return { source: 'history' as const, supplierReceipts: proposals.supplierReceipts, mixed: proposals.mixed, lines: [...proposals.lines] };
      },
    }),
  );
}
