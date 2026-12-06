/**
 * The proposals of the account mapping (ADR-0038, sections 3 and 4): what MARIE fills into a combination before a person has decided
 * anything. Pure; computed when the mapping is read and never stored, so a newer export recomputes them and a decision is never touched.
 *
 *  - Origin `standard`: the combination's booking account is one of the old system's built-in chart and the standard table has an entry for
 *    it (same id, same `translationCode`). The table replaces the name search for such accounts.
 *  - Origin `rule`: the name search (`proposedTarget`, `proposedVehicleChoice`) for the customer's own accounts and for built-in accounts the
 *    table does not list (an entry without a target proposes nothing), and the single tax code that fits a combination of tax type `default`.
 *
 * Nothing here is a legal or tax statement; none of it was reviewed by a tax advisor. The proposals are the usual mapping, not the correct one.
 */
import { proposedTarget, proposedVehicleChoice, type AccountCombination, type AccountMappingRowTarget } from './account-mapping.js';
import type { MappingOrigin, RowProposal } from './provenance.js';
import { STANDARD_ACCOUNTS_AT } from './standard-accounts-at.data.js';
import type { StandardAccountEntry } from './standard-accounts.js';

/** A proposal for a row of the account mapping: the target, too. */
export interface AccountRowProposal extends RowProposal {
  readonly target: AccountMappingRowTarget;
}

const byId = new WeakMap<readonly StandardAccountEntry[], ReadonlyMap<string, StandardAccountEntry>>();

/**
 * The entry of the standard table that applies to a combination: its account is built in, the export's `translationCode` is the entry's (a changed
 * id is noticed: no entry then). An entry without a target says on purpose that nothing is proposed for the account. `undefined`: none.
 */
export function standardEntryFor(combination: Pick<AccountCombination, 'accountId' | 'builtIn' | 'translationCode'>, table: readonly StandardAccountEntry[] = STANDARD_ACCOUNTS_AT): StandardAccountEntry | undefined {
  if (!combination.builtIn || combination.translationCode === null) return undefined;
  let index = byId.get(table);
  if (index === undefined) {
    index = new Map(table.map((entry) => [entry.id, entry]));
    byId.set(table, index);
  }
  const entry = index.get(combination.accountId);
  return entry !== undefined && entry.translationCode === combination.translationCode ? entry : undefined;
}

/** Whether a proposal of the standard table may be confirmed together with others: the owner has looked at its entry. */
export const standardEntryGroupable = (entry: StandardAccountEntry): boolean => entry.state === 'checked';

/**
 * Whether a proposal that a file holds (not confirmed) may be confirmed together with others of its kind: origin `rule`, or origin `standard` while the
 * entry of the table that applies to the combination is checked. A proposal of an agent never is.
 */
export function proposalGroupable(origin: MappingOrigin, combination: Pick<AccountCombination, 'accountId' | 'builtIn' | 'translationCode'>, table: readonly StandardAccountEntry[] = STANDARD_ACCOUNTS_AT): boolean {
  if (origin === 'rule') return true;
  if (origin !== 'standard') return false;
  const entry = standardEntryFor(combination, table);
  return entry !== undefined && standardEntryGroupable(entry);
}

interface CategoryChoice {
  readonly key: string;
  readonly defaultTaxCode?: string | null;
}

/** The key of the country's list ends with the key of the table, after the prefix of the country (`:`) or of the group (`.`). */
const keyEndsWith = (key: string, suffix: string): boolean => key === suffix || key.endsWith(`.${suffix}`) || key.endsWith(`:${suffix}`);

/** The tax code of a category the chart gives it by default, when the combination may take it, else the only code that fits. */
function fallbackTaxCode(category: CategoryChoice | undefined, taxCodes: readonly { readonly key: string }[]): string | null {
  const own = category?.defaultTaxCode;
  if (own !== undefined && own !== null && taxCodes.some((code) => code.key === own)) return own;
  return taxCodes.length === 1 ? (taxCodes[0] as { key: string }).key : null;
}

/**
 * What a combination is proposed with, or `null`. `categories` and `taxCodes` are the lists the combination may take (`categoriesFor`,
 * `taxCodesFor`): a value the country does not offer for it is not proposed. The entry's category and tax code are keys without the country
 * prefix and match as a suffix. A proposal of a receipt row may be partial (the category or the tax code open).
 */
export function proposeAccountRow(
  combination: Pick<AccountCombination, 'accountId' | 'accountName' | 'accountNumber' | 'builtIn' | 'translationCode' | 'taxType'>,
  categories: readonly CategoryChoice[],
  taxCodes: readonly { readonly key: string }[],
  table: readonly StandardAccountEntry[] = STANDARD_ACCOUNTS_AT,
): AccountRowProposal | null {
  const entry = standardEntryFor(combination, table);
  if (entry !== undefined && entry.target !== null) {
    const reason = `standard_${entry.state}`;
    const groupable = standardEntryGroupable(entry);
    if (entry.target === 'not_an_expense' || entry.target === 'tax_office_vat') return { origin: 'standard', reason, target: entry.target, category: null, taxCodeKey: null, groupable, complete: true };
    const category = entry.category === null ? undefined : categories.find((candidate) => keyEndsWith(candidate.key, entry.category as string));
    const own = entry.taxCodeKey === null ? undefined : taxCodes.find((candidate) => keyEndsWith(candidate.key, entry.taxCodeKey as string));
    const taxCodeKey = own?.key ?? fallbackTaxCode(category, taxCodes);
    if (category === undefined && taxCodeKey === null) return null;
    return { origin: 'standard', reason, target: 'receipt', category: category?.key ?? null, taxCodeKey, groupable, complete: category !== undefined && taxCodeKey !== null };
  }
  // the name search: the customer's own accounts and the built-in accounts the table does not list (an entry without a target proposes nothing)
  if (entry === undefined && proposedTarget(combination) === 'tax_office_vat') return { origin: 'rule', reason: 'rule_name_vat_payment', target: 'tax_office_vat', category: null, taxCodeKey: null, groupable: true, complete: true };
  const vehicle = entry === undefined ? proposedVehicleChoice(combination, categories, taxCodes) : null;
  if (vehicle !== null) return { origin: 'rule', reason: 'rule_name_vehicle', target: 'receipt', category: vehicle.category, taxCodeKey: vehicle.taxCodeKey, groupable: true, complete: true };
  if (combination.taxType === 'default' && taxCodes.length === 1) return { origin: 'rule', reason: 'rule_single_tax_code', target: 'receipt', category: null, taxCodeKey: (taxCodes[0] as { key: string }).key, groupable: true, complete: false };
  return null;
}
