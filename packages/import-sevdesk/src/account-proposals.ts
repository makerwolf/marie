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
import { proposedTarget, proposedVehicleChoice, type AccountCombination, type AccountMappingRowTarget, type MappingVehicle, type OpenYearVehicles } from './account-mapping.js';
import type { MappingOrigin, RowProposal } from './provenance.js';
import { STANDARD_ACCOUNTS_AT } from './standard-accounts-at.data.js';
import type { StandardAccountEntry } from './standard-accounts.js';

/** A proposal for a row of the account mapping: the target, too. */
export interface AccountRowProposal extends RowProposal {
  readonly target: AccountMappingRowTarget;
  /**
   * Set for a vehicle combination whose tax code was decided by the vehicles (ADR-0038, section 8): `covered` (exactly one vehicle covers its dates, reason
   * `rule_vehicle_<kind>`), `none` or `several` (no guess: the tax code stays open).
   */
  readonly vehicle?: 'covered' | 'none' | 'several';
}

/** What the vehicle part of a proposal needs: the country's knowledge and the vehicles of the organization. */
export interface VehicleContext {
  readonly knowledge: OpenYearVehicles;
  readonly vehicles: readonly MappingVehicle[];
}

/** Whether a category is one of the vehicle categories of the country. */
export const isVehicleCategory = (category: string | null, knowledge: OpenYearVehicles | undefined): boolean => category !== null && knowledge !== undefined && knowledge.categoryKeys.includes(category);

/** A tax code the combination may take (`taxCodesFor`); the fields besides the key are what the vehicle part reads. */
interface TaxCodeChoice {
  readonly key: string;
  readonly rateBp?: number | null;
  readonly inputDeductible?: boolean;
  readonly reverseCharge?: boolean;
  readonly direction?: 'input' | 'output' | 'both';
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
  combination: Pick<AccountCombination, 'accountId' | 'accountName' | 'accountNumber' | 'builtIn' | 'translationCode' | 'taxType' | 'firstDate' | 'lastDate'>,
  categories: readonly CategoryChoice[],
  taxCodes: readonly TaxCodeChoice[],
  table: readonly StandardAccountEntry[] = STANDARD_ACCOUNTS_AT,
  vehicles?: VehicleContext,
): AccountRowProposal | null {
  const base = baseProposal(combination, categories, taxCodes, table);
  return vehicles === undefined ? base : withVehicles(base, combination, categories, taxCodes, vehicles);
}

/**
 * A vehicle combination (its proposed category is a vehicle category) whose proposed tax code is one of deductibility (it has a rate: not the code for no input
 * tax of an insurance) is decided by the vehicles: exactly one vehicle covers its dates -> the category and the tax code of its kind, origin `rule`; none or
 * several -> the category stays, the tax code stays open (no guess). A code that fails the check of the combination (`taxCodes`) is not proposed.
 */
function withVehicles(
  base: AccountRowProposal | null,
  combination: Pick<AccountCombination, 'firstDate' | 'lastDate'>,
  categories: readonly CategoryChoice[],
  taxCodes: readonly TaxCodeChoice[],
  context: VehicleContext,
): AccountRowProposal | null {
  if (base === null || base.target !== 'receipt' || !isVehicleCategory(base.category, context.knowledge)) return base;
  const proposed = base.taxCodeKey === null ? undefined : taxCodes.find((code) => code.key === base.taxCodeKey);
  if (proposed !== undefined && (proposed.rateBp === null || proposed.rateBp === undefined)) return base; // no input tax shown (insurance): stays as it is
  const covering = context.vehicles.filter((vehicle) => vehicle.from <= combination.firstDate && (vehicle.until === null || vehicle.until >= combination.lastDate));
  const only = covering.length === 1 ? (covering[0] as MappingVehicle) : undefined;
  if (only === undefined) return { ...base, taxCodeKey: null, complete: false, vehicle: covering.length === 0 ? 'none' : 'several' };
  const treatment = context.knowledge.treatment(only.kind, only.acquisitionCostGross ?? null);
  const category = categories.find((candidate) => candidate.key === treatment.categoryKey);
  if (category === undefined) return { ...base, taxCodeKey: null, complete: false, vehicle: 'none' };
  const fitting = taxCodes.filter(
    (code) => code.rateBp !== null && code.rateBp !== undefined && code.rateBp > 0 && code.reverseCharge !== true && code.direction !== 'output' && (code.inputDeductible ?? true) === treatment.inputTaxDeductible,
  );
  const taxCodeKey = fitting.length === 1 ? (fitting[0] as TaxCodeChoice).key : null;
  return { origin: 'rule', reason: vehicleReason(only.kind, treatment.costBand), target: 'receipt', category: category.key, taxCodeKey, groupable: true, complete: taxCodeKey !== null, vehicle: 'covered' };
}

/** `rule_vehicle_<kind>`; a stated cost above a limit of the country adds its band (`_self_supply`, `_none`). */
function vehicleReason(kind: string, costBand: string | null | undefined): string {
  return costBand === 'self_supply' || costBand === 'none' ? `rule_vehicle_${kind}_${costBand}` : `rule_vehicle_${kind}`;
}

function baseProposal(
  combination: Pick<AccountCombination, 'accountId' | 'accountName' | 'accountNumber' | 'builtIn' | 'translationCode' | 'taxType'>,
  categories: readonly CategoryChoice[],
  taxCodes: readonly { readonly key: string }[],
  table: readonly StandardAccountEntry[],
): AccountRowProposal | null {
  const entry = standardEntryFor(combination, table);
  if (entry !== undefined && entry.target !== null) {
    const reason = `standard_${entry.state}`;
    const groupable = standardEntryGroupable(entry);
    if (entry.target !== 'receipt') return { origin: 'standard', reason, target: entry.target, category: null, taxCodeKey: null, groupable, complete: true };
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

/**
 * The proposal for a row of the direction `income` whose booking account is an expense account (the refund of an expense, ADR-0045 "expense refund target"):
 * what the expense side would propose for the same booking account, tax type, tax set and rate, as the target `expense_refund`. `categories` and `taxCodes`
 * are the lists of the EXPENSE side for the combination (`categoriesFor`, `taxCodesFor` of the combination with the direction `expense`). `null` when the
 * expense side proposes no receipt target with a category (a tax office, private or income tax account, "not an expense", nothing). Origin `rule`, reason
 * `rule_expense_account_refund`; never groupable: a person looks at each, the voucher may as well be income.
 */
export function proposeExpenseRefund(
  combination: Pick<AccountCombination, 'accountId' | 'accountName' | 'accountNumber' | 'builtIn' | 'translationCode' | 'taxType' | 'firstDate' | 'lastDate'>,
  categories: readonly CategoryChoice[],
  taxCodes: readonly TaxCodeChoice[],
  table: readonly StandardAccountEntry[] = STANDARD_ACCOUNTS_AT,
): AccountRowProposal | null {
  const base = proposeAccountRow(combination, categories, taxCodes, table);
  if (base === null || base.target !== 'receipt' || base.category === null) return null;
  return { origin: 'rule', reason: 'rule_expense_account_refund', target: 'expense_refund', category: base.category, taxCodeKey: base.taxCodeKey, groupable: false, complete: base.taxCodeKey !== null };
}
