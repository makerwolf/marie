/**
 * Booking accounts and bank payments that belong to the tax office (ADR-0022, section 3; the import of VAT payments). Pure text checks
 * on what the old system exports; nothing here is a legal or tax statement, and nothing was reviewed by a tax advisor.
 *
 *  - A booking account is a VAT payment account when its name is "bezahlte Umsatzsteuer" (or one of the few names of the same kind) or its
 *    DATEV number is 3500 (the number of the old export).
 *  - A bank transaction probably belongs to the tax account when its payee is a "Finanzamt" or its IBAN has the form of the tax offices'
 *    accounts at the federal computing centre (`AT.. 0100 0000 05.. ....`; the BMF list of 2026-12-05 has 0550 to 0557 and 0580). Only a hint: the person looks at it.
 */

import type { ImportPlan } from './plan.js';

/** The DATEV number of the account "bezahlte Umsatzsteuer". */
export const VAT_PAYMENT_ACCOUNT_NUMBER = '3500';

const VAT_PAYMENT_NAME = /bezahlte\s+umsatzsteuer|umsatzsteuer[-\s]?(?:vor|voraus)?zahlung|umsatzsteuer[-\s]?zahllast|zahllast/iu;

/** Whether a booking account (by its name and number in the export) is one on which payments of VAT to the tax office are booked. */
export function isVatPaymentAccount(account: { readonly name: string | null; readonly number: string | null }): boolean {
  if (account.number !== null && account.number.trim() === VAT_PAYMENT_ACCOUNT_NUMBER) return true;
  return account.name !== null && VAT_PAYMENT_NAME.test(account.name);
}

/** The built-in accounts of the old system that hold private withdrawals, private deposits and income tax (the standard table of ADR-0038 names them). */
const PRIVATE_OR_INCOME_TAX_CODES = new Set(['ACCOUNTING_TYPE_PERSONAL_DRAWINGS', 'ACCOUNTING_TYPE_PRIVATE_DEPOSIT', 'ACCOUNTING_TYPE_PRIVATE', 'ACCOUNTING_TYPE_INCOME_TAX']);
/**
 * How a closed year's booking account is classified by the code of a built-in account (ADR-0040, section 3): `income_tax` for income tax,
 * `private` for private withdrawals and deposits, `null` for any other. By code only; a name alone does not decide here.
 */
export function privateAccountKind(account: { readonly translationCode?: string | null }): 'private' | 'income_tax' | null {
  const code = account.translationCode;
  if (code === undefined || code === null || !PRIVATE_OR_INCOME_TAX_CODES.has(code)) return null;
  return code === 'ACCOUNTING_TYPE_INCOME_TAX' ? 'income_tax' : 'private';
}

const PRIVATE_OR_INCOME_TAX_NAME = /^\s*(?:privatentnahmen?|privateinlagen?|einkommensteuer)\s*$/iu;

/**
 * Whether a booking account is a private or an income tax account of the old system (ADR-0040), by the code of a built-in account or by an exact
 * name. Only decides that a revenue voucher on it (a deposit, a refund of income tax) is kept as a candidate, so that the account mapping can
 * route it; the target itself is the person's decision.
 */
export function isPrivateOrIncomeTaxAccount(account: { readonly name: string | null; readonly translationCode?: string | null }): boolean {
  if (account.translationCode !== undefined && account.translationCode !== null && PRIVATE_OR_INCOME_TAX_CODES.has(account.translationCode)) return true;
  return account.name !== null && PRIVATE_OR_INCOME_TAX_NAME.test(account.name);
}

const VEHICLE_COST_NAME = /treibstoff|kraftstoff|benzin|diesel|tanken|inspektion|\bkfz\b|\bpkw\b|fahrzeug|\bauto(?:\b|reparatur|service|wartung|kosten)/iu;
/**
 * Repair and service words count only together with a vehicle word or "Inspektion" (already in `VEHICLE_COST_NAME`): alone they also name
 * the repair of an office or an IT service, whose input tax is deductible.
 */
/** Names that say the account is about a vehicle (for insurance, where the word of the cost itself is "Versicherung"). */
const VEHICLE_WORD = /\bkfz\b|\bpkw\b|fahrzeug|\bauto(?:\b|versicherung)/iu;
const INSURANCE_NAME = /versicherung/iu;
/** Vehicle accounts whose costs carry no VAT at all in the way of fuel: the motor-related insurance tax and the vehicle tax are never proposed. */
const VEHICLE_TAX_NAME = /steuer/iu;

/** `costs`: fuel, car, repair or service (input tax possible); `insurance`: a vehicle insurance (carries no VAT); `null`: neither. */
export type VehicleAccountKind = 'costs' | 'insurance';

/**
 * What kind of vehicle account a booking account looks like (by its name in the export). Only a proposal for the account mapping: the person
 * decides, and nothing here is a tax statement (not reviewed by a tax advisor). The number is not used: the numbers of the old export differ
 * between charts. A plain insurance (no vehicle word) and every name with "Steuer" (Kfz-Steuer, motor-related insurance tax) give `null`.
 */
export function vehicleAccountKind(account: { readonly name: string | null; readonly number: string | null }): VehicleAccountKind | null {
  const name = account.name;
  if (name === null || VEHICLE_TAX_NAME.test(name)) return null;
  if (INSURANCE_NAME.test(name)) return VEHICLE_WORD.test(name) ? 'insurance' : null;
  return VEHICLE_COST_NAME.test(name) ? 'costs' : null;
}

/** Whether a booking account looks like one for the costs of a vehicle that can show VAT (fuel, car, repair, service); insurance is not one. */
export function isVehicleCostAccount(account: { readonly name: string | null; readonly number: string | null }): boolean {
  return vehicleAccountKind(account) === 'costs';
}

const TAX_OFFICE_NAME = /finanzamt/iu;
const TAX_OFFICE_IBAN = /^AT\d{2}0100000005\d{6}$/u;

/** Whether a payee name or IBAN looks like a tax office (a hint, not a finding). */
export function looksLikeTaxOffice(payee: { readonly name: string | null; readonly iban: string | null }): boolean {
  if (payee.name !== null && TAX_OFFICE_NAME.test(payee.name)) return true;
  return payee.iban !== null && TAX_OFFICE_IBAN.test(payee.iban.replace(/\s+/gu, '').toUpperCase());
}

/** The part of a tax profile period the comparison needs (`validTo` is exclusive; null: open-ended). */
export interface TreatmentSpan {
  readonly validFrom: string;
  readonly validTo: string | null;
  readonly profitVatTreatment: 'net' | 'gross';
}

/**
 * A closed year in which the old system counted payments to or from the tax office as an expense (or as income) while the tax profile of that
 * year uses the net treatment (EStR 2000 Rz 753, 759: VAT payments and credits are neither expense nor income; a secondary source, not checked at
 * Findok, not reviewed by a tax advisor). The import does not change a closed year: it only says so. Minor units, positive.
 */
export interface ClosedYearVatDeviation {
  readonly year: number;
  readonly kind: 'expense' | 'income';
  readonly amount: number;
}

/**
 * The closed years whose VAT payment lines the profit counts differently from the treatment of the tax profile (see `ClosedYearVatDeviation`).
 * Only years with a known treatment: the period that is valid on 31 December of the year (as the profit of MARIE reads it). Under the gross
 * treatment there is no deviation of this kind: a VAT payment counted as an expense and a refund counted as income is what that treatment
 * does; the reverse (payments the old system did not count) cannot be seen in the export.
 */
export function closedYearVatDeviations(plan: Pick<ImportPlan, 'closedVatPayments'>, periods: readonly TreatmentSpan[]): ClosedYearVatDeviation[] {
  const found: ClosedYearVatDeviation[] = [];
  for (const year of plan.closedVatPayments) {
    const day = `${year.year}-12-31`;
    const period = periods.find((candidate) => candidate.validFrom <= day && (candidate.validTo === null || day < candidate.validTo));
    if (period === undefined || period.profitVatTreatment !== 'net') continue;
    if (year.expense > 0) found.push({ year: year.year, kind: 'expense', amount: year.expense });
    if (year.income > 0) found.push({ year: year.year, kind: 'income', amount: year.income });
  }
  return found;
}
