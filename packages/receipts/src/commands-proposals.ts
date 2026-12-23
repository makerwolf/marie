import { defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { OutsideKnowledgeError, type CountryModule, type TaxCode } from '@marie/country-api';
import { LEDGER_STORE, organizationOf, type Account } from '@marie/ledger';
import { z } from 'zod';
import { codesOwedByRecipient, id, inputTaxCodesOf, repository, requireReceipt, today } from './commands-shared.js';
import { documentLines, type ReceiptDirection } from './repository.js';
import { vatCategoryOfLine } from './structured.js';
import { proposeFromHistory, supplierKeyOf, type ProposalEnvironment, type SupplierHistoryReceipt } from './supplier-history.js';


/** The rates, in basis points, of the tax codes a receipt of this direction can carry on a date, by key; empty outside the knowledge of the module. */
export async function taxCodeRatesOf(context: HandlerContext, countries: CountryRegistry, direction: ReceiptDirection, on: string): Promise<ReadonlyMap<string, number>> {
  const organization = await organizationOf(context);
  const side = direction === 'income' ? 'output' : 'input';
  const rates = new Map<string, number>();
  try {
    for (const code of countries.get(organization.country).tax.codes(on)) if (code.direction === side || code.direction === 'both') rates.set(code.key, code.rate);
  } catch (error) {
    if (!(error instanceof OutsideKnowledgeError)) throw error;
  }
  return rates;
}

/**
 * The tax code of a purchase from another EU member state's exempt supply (category `intra_community`): the one acquisition code the earlier receipts of
 * the supplier agree on for their lines without tax, because a person chose it; else the deductible one with the highest rate, because the document says
 * no rate. Null when the country has none. No key is named here: the country module decides (ADR-0057, ADR-0070 section 1).
 */
export function intraCommunityPurchaseCodeOf(codes: readonly TaxCode[], history: readonly SupplierHistoryReceipt[]): { readonly taxCodeKey: string; readonly fromHistory: boolean } | null {
  const acquisitions = codes.filter((code) => code.category === 'intra_community');
  const earlier = new Set(
    history.flatMap((entry) => entry.lines.filter((line) => line.tax === 0 && line.net !== 0).map((line) => line.taxCodeKey)).filter((key) => acquisitions.some((code) => code.key === key)),
  );
  const [agreed] = [...earlier];
  if (earlier.size === 1 && agreed !== undefined && agreed !== null) return { taxCodeKey: agreed, fromHistory: true };
  const [highest] = acquisitions.filter((code) => code.inputDeductible !== false).sort((a, b) => b.rate - a.rate);
  return highest === undefined ? null : { taxCodeKey: highest.key, fromHistory: false };
}

/**
 * The code a line with a category takes in place of `key` (ADR-0070 section 2): where the category's default tax code is not deductible, the sibling
 * without deduction of the same tax category and rate, when the country has one; else `key` itself. Only for codes with which the recipient owes the tax.
 */
export function owedCodeForCategory(codes: readonly TaxCode[], key: string, categoryDefault: string | null): string {
  const chosen = codes.find((code) => code.key === key);
  if (chosen === undefined || (chosen.category !== 'reverse_charge' && chosen.category !== 'intra_community')) return key;
  if (codes.find((code) => code.key === categoryDefault)?.inputDeductible !== false) return key;
  return codes.find((code) => code.category === chosen.category && code.rate === chosen.rate && code.inputDeductible === false)?.key ?? key;
}

/** The country module of the organization. */
export async function countryModuleOf(context: HandlerContext, countries: CountryRegistry): Promise<CountryModule> {
  return countries.get((await organizationOf(context)).country);
}

/** The checks of a proposal against the books: which categories may be proposed, their default tax codes, the rates of the codes. */
export function proposalEnvironmentOf(accounts: ReadonlyMap<string, Account>, direction: ReceiptDirection, rates: ReadonlyMap<string, number>, owed: ReadonlySet<string>): ProposalEnvironment {
  const wantedKind = direction === 'income' ? 'income' : 'expense';
  return {
    categoryUsable: (accountId) => {
      const account = accounts.get(accountId);
      return account !== undefined && account.active && account.kind === wantedKind;
    },
    defaultTaxCodeOf: (accountId) => accounts.get(accountId)?.defaultTaxCode ?? null,
    taxCodeRate: (key) => rates.get(key),
    taxCodeOwed: (key) => owed.has(key),
  };
}

/**
 * The tax code for a line without tax by the VAT category a supplier's e-invoice states for it: `AE` (reverse charge) and `K` (intra-Community
 * supply); every other category gives none. No key is named here: the country module and the history decide.
 */
function codeOfVatCategory(category: string, codes: readonly TaxCode[], history: readonly SupplierHistoryReceipt[], usualReverseCharge: string | undefined): string | null {
  if (category === 'K') return intraCommunityPurchaseCodeOf(codes, history)?.taxCodeKey ?? null;
  if (category !== 'AE') return null;
  const earlier = new Set(history.flatMap((entry) => entry.lines.filter((line) => line.tax === 0 && line.net !== 0 && line.taxCodeKey !== null).map((line) => line.taxCodeKey)));
  const [agreed] = [...earlier];
  if (earlier.size === 1 && codes.some((code) => code.key === agreed && code.category === 'reverse_charge')) return agreed ?? null;
  return codes.some((code) => code.key === usualReverseCharge) ? (usualReverseCharge ?? null) : null;
}

/** Receipt commands that propose values (ADR-0057). Nothing they answer is stored. */
export function registerReceiptProposalCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'receipt.line_proposals',
      description:
        'Proposals for the category (accountId) and the tax code (taxCodeKey) of the lines of a receipt, from the SUPPLIER HISTORY: the booked and imported receipts ' +
        'of the same supplier and direction (the last five; the same supplier is the VAT id, or without one the name without case, accents and legal form). ' +
        'The category is proposed when the earlier receipts agree (one or two: all; three or more: at least three and the newest among them), per line by the line of the same rate, else the largest. An earlier receipt whose category cannot be proposed today (archived, or not of the receipt\'s direction) does not vote; one without a category still does. ' +
        'The tax code is the one earlier lines with that category and rate had, else the default code of the category when its rate fits the line; the history never gives one for a line without tax (taxCodeSource history). ' +
        'A line without tax of an EXPENSE receipt read from a structured E-INVOICE can take a code from the VAT category the file states for it (taxCodeSource document), also without any history: ' +
        'only for a supplier VAT id of another country, only for AE (reverse charge: the one reverse-charge code the earlier receipts agree on, else the country\'s usual code for a service from abroad) ' +
        'and K (intra-Community supply: an acquisition code); where the default code of the category does not deduct input tax, the code without deduction. Other categories give none. ' +
        'These are proposals only: NOTHING IS STORED, the receipt is not changed. Apply them with receipt.update if you agree; a field of a line that already holds a value should keep it. ' +
        'The lines are those stored on the receipt, matched by position; accountId, taxCodeKey and taxCodeSource are null where nothing is proposed. source is null for a receipt of a receipt series ' +
        '(its template decides), for a receipt without supplier VAT id and name, and when no earlier receipt of the supplier counts; lines is then empty unless the e-invoice gives a code. ' +
        'mixed says that earlier receipts of the supplier had different categories. Read-only.',
      input: z.object({ receiptId: id }),
      output: z.object({
        source: z.enum(['history']).nullable(),
        supplierReceipts: z.int().min(0),
        mixed: z.boolean(),
        lines: z.array(z.object({ position: z.int(), accountId: id.nullable(), taxCodeKey: z.string().nullable(), taxCodeSource: z.enum(['history', 'document']).nullable() })),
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
        const lines = documentLines(receipt.lines);
        // What the e-invoice states for the lines without tax: for a purchase from a supplier with the VAT id of another country only.
        const vatId = (receipt.supplierVatId ?? '').trim().toUpperCase();
        const foreign = receipt.direction === 'expense' && vatId !== '' && !vatId.startsWith((await organizationOf(context)).country.toUpperCase());
        const invoice = foreign ? await repository(context).structuredResult(receipt.id) : null;
        const stated = lines.map((line) => (invoice !== null && line.tax === 0 && line.net !== 0 ? vatCategoryOfLine(invoice, line) : null));
        const telling = stated.some((category) => category === 'AE' || category === 'K');
        if (history.length === 0 && !telling) return none;

        const accounts = new Map((await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false })).map((account) => [account.id, account]));
        // the codes the receipt can carry on the date its booking takes them (service end or document date), as the tax code list for receipts offers them
        const on = receipt.serviceDateTo ?? receipt.issueDate ?? today(context);
        const rates = await taxCodeRatesOf(context, countries, receipt.direction, on);
        const proposals = proposeFromHistory(lines, history, proposalEnvironmentOf(accounts, receipt.direction, rates, await codesOwedByRecipient(context, countries, on)));
        const codes = telling ? await inputTaxCodesOf(context, countries, on) : [];
        const usual = telling ? (await countryModuleOf(context, countries)).chart.serviceFromThirdCountry?.taxCodeKey : undefined;
        const proposed = proposals.lines.map((proposal, index) => {
          if (proposal.taxCodeKey !== null) return { ...proposal, taxCodeSource: 'history' as const };
          const category = stated[index];
          const key = category == null ? null : codeOfVatCategory(category, codes, history, usual);
          if (key === null) return { ...proposal, taxCodeSource: null };
          // the category the line will have: the stored one stays on the page, else the proposed one (ADR-0070 section 2)
          const accountId = lines[index]?.accountId ?? proposal.accountId;
          return { ...proposal, taxCodeKey: owedCodeForCategory(codes, key, accountId === null ? null : (accounts.get(accountId)?.defaultTaxCode ?? null)), taxCodeSource: 'document' as const };
        });
        if (history.length === 0) {
          return proposed.some((line) => line.taxCodeKey !== null) ? { ...none, lines: proposed } : none;
        }
        return { source: 'history' as const, supplierReceipts: proposals.supplierReceipts, mixed: proposals.mixed, lines: proposed };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.extraction_hints',
      description:
        'The hints of the person for the reading of a document ("Was ist das für ein Beleg?") that receipts of the organization hold, each text once with the number of receipts that hold it: ' +
        'most used first, ties by the newest receipt, at most 100 (`limit` asks for fewer). The web app offers them as suggestions while a person types a hint. ' +
        'Nothing is stored: a hint no receipt holds any more is gone from the list. The audit log keeps the count only, never the texts.',
      input: z.object({ limit: z.number().int().min(1).max(100).optional() }),
      output: z.object({ hints: z.array(z.object({ text: z.string(), count: z.number().int() })) }),
      scope: 'receipts:read',
      risk: 'read',
      // The hints are text written by the person: the audit log keeps how many there were.
      auditOutput: (output) => ({ hintCount: output.hints.length }),
      handler: async ({ limit }, context) => ({ hints: [...(await repository(context).extractionHints(limit ?? 100))] }),
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.category_candidates',
      description:
        'For the extraction job of the server only (channel job): the categories a model may choose from when it assigns what was bought to a category (ADR-0057 section 3): ' +
        'the active accounts of the receipt\'s direction (expense accounts for an expense receipt, income accounts for an income receipt) that are no system accounts, with the name ' +
        'and, for an account of the country template, its plain-language examples. A template account without examples (depreciation, book value of a disposed asset) is left out. ' +
        'Holds no content of the document; the categories are the same for every receipt of the organization and direction. It also returns the person\'s hint of the receipt (extractionHint, null when none), which the assigning step uses as context.',
      input: z.object({ receiptId: id }),
      output: z.object({ categories: z.array(z.object({ id, name: z.string(), examples: z.string().nullable() })), extractionHint: z.string().nullable() }),
      scope: 'receipts:read',
      risk: 'read',
      channels: ['job'],
      // The hint is the person's text about the document: the audit log keeps that there was one.
      auditOutput: (output) => ({ categoryCount: output.categories.length, hasExtractionHint: output.extractionHint !== null }),
      handler: async ({ receiptId }, context) => {
        const receipt = await requireReceipt(context, receiptId);
        const organization = await organizationOf(context);
        const wantedKind = receipt.direction === 'income' ? 'income' : 'expense';
        const accounts = (await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: true })).filter((account) => account.active && account.kind === wantedKind && account.systemRole === null);
        // the examples of the template accounts, in the first language of the module
        const examples = new Map<string, string>();
        try {
          const module = countries.get(organization.country);
          const locale = module.meta.locales[0] as string;
          const on = today(context);
          for (const scheme of module.taxProfile.schemes()) {
            for (const template of module.chart.template(scheme.key, on)) {
              const text = template.examples?.[locale];
              if (text !== undefined && !examples.has(template.key)) examples.set(template.key, text);
            }
          }
        } catch (error) {
          if (!(error instanceof OutsideKnowledgeError)) throw error;
        }
        const categories = accounts
          .filter((account) => account.templateKey === null || examples.has(account.templateKey))
          .map((account) => ({ id: account.id, name: account.name, examples: account.templateKey === null ? null : (examples.get(account.templateKey) ?? null) }));
        return { categories, extractionHint: receipt.extractionHint };
      },
    }),
  );
}
