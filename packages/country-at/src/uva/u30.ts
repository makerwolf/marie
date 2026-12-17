/**
 * The U 30 return model, period encoding and the computation of derived lines.
 *
 * All amounts are integer cents. Nothing here uses floating point arithmetic
 * for money; tax = base * rate is done with BigInt and rounded half away from
 * zero. The rounding rule is NOT stated in the BMF documents read (inferred).
 */
import type { BasisPoints, MinorUnits } from '@marie/country-api';
import { KNOWLEDGE_UNTIL } from '../knowledge.js';
import { type Kz, U30_LINES, isKz } from './lines.js';

export type Cents = MinorUnits;

export type UvaPeriod =
  | { readonly kind: 'month'; readonly year: number; readonly month: number }
  | { readonly kind: 'quarter'; readonly year: number; readonly quarter: number };

/** First period the XSD version "ab 07/2026" applies to: month 2026-07 or quarter 2026-Q3. */
export const FIRST_SUPPORTED_MONTH = '2026-07';
/** Last month of the module's last U 30 form version (2027, assumed); a later period is refused. */
export const LAST_SUPPORTED_MONTH = KNOWLEDGE_UNTIL.slice(0, 7);

export class UvaError extends Error {
  override readonly name: string = 'UvaError';
}

const pad = (n: number): string => String(n).padStart(2, '0');

/**
 * Month: ZRVON = ZRBIS = `YYYY-MM`. Quarter: ZRVON = first month, ZRBIS = last
 * month of the quarter. The quarter encoding is inferred (form item 2.2 "bis",
 * Prüfregel "Kalendermonat/Kalendervierteljahr"); no document states it.
 */
export function periodRange(period: UvaPeriod): { readonly from: string; readonly to: string } {
  if (!Number.isInteger(period.year) || period.year < 1000 || period.year > 9999) {
    throw new UvaError(`Invalid year: ${period.year}`);
  }
  if (period.kind === 'month') {
    if (!Number.isInteger(period.month) || period.month < 1 || period.month > 12) {
      throw new UvaError(`Invalid month: ${period.month}`);
    }
    const ym = `${period.year}-${pad(period.month)}`;
    return { from: ym, to: ym };
  }
  if (!Number.isInteger(period.quarter) || period.quarter < 1 || period.quarter > 4) {
    throw new UvaError(`Invalid quarter: ${period.quarter}`);
  }
  const first = (period.quarter - 1) * 3 + 1;
  return { from: `${period.year}-${pad(first)}`, to: `${period.year}-${pad(first + 2)}` };
}

/** Refuses periods the 07/2026 XSD does not cover (earlier periods use the 01/2022 version) and periods after the last U 30 version of the module. */
export function assertSupportedPeriod(period: UvaPeriod): void {
  const { from, to } = periodRange(period);
  if (to > LAST_SUPPORTED_MONTH) {
    throw new UvaError(
      `Period ${to} is after ${LAST_SUPPORTED_MONTH}: this module has no U 30 form version beyond that month (the last one is 2027); extend its knowledge range first.`,
    );
  }
  if (from < FIRST_SUPPORTED_MONTH) {
    throw new UvaError(
      `Period ${from} is before ${FIRST_SUPPORTED_MONTH}: this module implements the BMF XSD "ab 07/2026" only.`,
    );
  }
}

export interface U30Return {
  readonly period: UvaPeriod;
  /** FASTNR of the taxpayer: nine digits. */
  readonly taxNumber: string;
  /** Amounts per line in cents. Zero or absent lines are not written, except KZ000. */
  readonly lines: Readonly<Partial<Record<Kz, Cents>>>;
  /** Content of `VST`: the number of § 6 Abs 1 UStG that line 020 relates to, 1 to 4 characters. */
  readonly exemptSection?: string;
  /** `KUNDENINFO`: free text up to 50 characters, echoed in the BMF result protocol. */
  readonly customerInfo?: string;
  /** `ARE` = "J": apply the surplus to pay other taxes ("Antrag auf Verwendung des Überschusses"). */
  readonly applySurplusToDebts?: boolean;
  /** `REPO` = "J": copies of invoices are sent by post. */
  readonly invoiceCopiesByPost?: boolean;
}

/** Net bases per rate. The keys map to the lines of the same rate in the supplies and in the acquisitions block. */
export interface RateBases {
  readonly standard20?: Cents;
  readonly reduced4_9?: Cents;
  readonly reduced10?: Cents;
  readonly reduced13?: Cents;
  readonly special19?: Cents;
}

export interface U30Inputs {
  /** Net bases of taxable supplies per rate, including the base of self-consumption that is taxed. */
  readonly taxedSupplies?: RateBases;
  /** Line 001: self-consumption, added to line 000. It must already be inside the bases (taxed or exempt). */
  readonly selfConsumption?: Cents;
  /** Line 021: supplies in line 000 where the recipient owes the tax. */
  readonly recipientOwesTax?: Cents;
  /** Exempt supplies per line. */
  readonly exemptSupplies?: Readonly<Partial<Record<'011' | '012' | '015' | '017' | '018' | '019' | '016' | '020', Cents>>>;
  /** Content of `VST`, required together with line 020. */
  readonly exemptSection?: string;
  /** Services received where the recipient owes the tax (lines 057 and 066): net amount and rate each. */
  readonly reverseChargeReceived?: readonly { readonly net: Cents; readonly rate: BasisPoints; readonly deductible?: boolean }[];
  /** Net bases of taxed intra-community acquisitions per rate (lines 072, 125, 073, 008, 088). */
  readonly acquisitions?: RateBases;
  /** Line 071: acquisitions exempt under Art. 6 Abs. 2. */
  readonly acquisitionsExempt?: Cents;
  /** Whether the acquisition tax is deductible as input tax (line 065). Default true. */
  readonly acquisitionTaxDeductible?: boolean;
  /** Line 060: input tax from invoices. A negative amount is moved to line 067, where it stands as a positive amount. */
  readonly inputTax?: Cents;
  /** Line 061: import VAT paid. */
  readonly importVatPaid?: Cents;
  /** Line 083: import VAT booked on the tax account. */
  readonly importVatBooked?: Cents;
  /** Line 062: part of the input tax lines that is not deductible. */
  readonly inputTaxNotDeductible?: Cents;
  /** Further lines entered directly (e.g. 056, 048, 044, 032, 082, 087, 089, 064, 063). Derived lines may not be set here. */
  readonly directLines?: Readonly<Partial<Record<Kz, Cents>>>;
}

/** `base * rate / 10000`, rounded half away from zero. */
export function taxOn(base: Cents, rate: BasisPoints): Cents {
  const n = BigInt(base) * BigInt(rate);
  const d = 10000n;
  const half = d / 2n;
  const q = n >= 0n ? (n + half) / d : -((-n + half) / d);
  return Number(q);
}

/** Cents to the XSD format: plain decimal, `.` separator, exactly two decimals, `-` for negatives, no grouping (exact BigInt integer arithmetic). */
export function formatAmount(cents: Cents): string {
  if (!Number.isSafeInteger(cents)) throw new UvaError(`Not an integer number of cents: ${cents}`);
  const big = BigInt(cents);
  const abs = big < 0n ? -big : big;
  const text = `${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
  return big < 0n ? `-${text}` : text;
}

const RATE_LINES: readonly (readonly [keyof RateBases, Kz, Kz])[] = [
  ['standard20', '022', '072'],
  ['reduced4_9', '124', '125'],
  ['reduced10', '029', '073'],
  ['reduced13', '006', '008'],
  ['special19', '037', '088'],
];
const RATE_OF: Record<keyof RateBases, BasisPoints> = {
  standard20: 2000,
  reduced4_9: 490,
  reduced10: 1000,
  reduced13: 1300,
  special19: 1900,
};
const DERIVED = new Set<string>([
  '000', '001', '021', '022', '124', '029', '006', '037', '057', '066', '065', '070', '071', '072', '125', '073', '008', '088',
  '060', '061', '083', '062', '067', '090', '011', '012', '015', '017', '018', '019', '016', '020',
]);

function requireCents(value: number, what: string): void {
  if (!Number.isSafeInteger(value)) throw new UvaError(`${what} must be an integer number of cents, got ${value}.`);
}

/**
 * Turns bases per tax code into U 30 lines.
 *
 * Rules applied (read in the official documents): 000 + 001 - 021 equals the
 * exempt supplies plus the taxed bases (BMF Prüfregel); a rate line whose base
 * is negative is written as zero and its tax goes into line 090, a negative
 * input tax goes into line 067 (U 30a 2026, "Kennzahlen 000, 067 und 090").
 * The signs of 067 and 090 point towards the amount payable (BMF note
 * "Entgeltsänderungen in der Umsatzsteuervoranmeldung", example 2.2: 082 has
 * the fixed sign "-", and the same reduction is 067 = +1 000 and
 * 090 = -1 000): a negative input tax is a positive 067.
 * Inferred: 065 is the acquisition tax of lines 072..125 (U 1a 2025, note 29);
 * the tax of a rate line is base * rate.
 */
export function deriveU30Lines(input: U30Inputs): Partial<Record<Kz, Cents>> {
  const lines: Partial<Record<Kz, Cents>> = {};
  const add = (kz: Kz, cents: Cents): void => {
    lines[kz] = (lines[kz] ?? 0) + cents;
  };

  let taxedTotal = 0;
  let correction090 = 0;
  for (const [key, kz] of RATE_LINES) {
    const base = input.taxedSupplies?.[key] ?? 0;
    requireCents(base, `taxedSupplies.${key}`);
    if (base < 0) {
      correction090 += taxOn(base, RATE_OF[key]);
    } else {
      add(kz, base);
      taxedTotal += base;
    }
  }

  let exemptTotal = 0;
  for (const [kz, amount] of Object.entries(input.exemptSupplies ?? {})) {
    if (amount === undefined) continue;
    requireCents(amount, `exemptSupplies.${kz}`);
    if (amount < 0) throw new UvaError(`Negative exempt base in line ${kz}: no rule for this was found; handle it with a tax advisor.`);
    add(kz as Kz, amount);
    exemptTotal += amount;
  }
  if (input.exemptSection !== undefined && (input.exemptSupplies?.['020'] ?? 0) === 0) {
    throw new UvaError('exemptSection (VST) is only allowed together with line 020.');
  }

  const selfConsumption = input.selfConsumption ?? 0;
  const recipientOwes = input.recipientOwesTax ?? 0;
  requireCents(selfConsumption, 'selfConsumption');
  requireCents(recipientOwes, 'recipientOwesTax');
  if (selfConsumption < 0 || recipientOwes < 0) throw new UvaError('Lines 001 and 021 must not be negative.');
  const total = taxedTotal + exemptTotal + recipientOwes - selfConsumption;
  if (total < 0) throw new UvaError(`Line 000 would be negative (${total} cents): self-consumption exceeds the other bases.`);
  lines['000'] = total;
  if (selfConsumption > 0) lines['001'] = selfConsumption;
  if (recipientOwes > 0) lines['021'] = recipientOwes;

  for (const item of input.reverseChargeReceived ?? []) {
    requireCents(item.net, 'reverseChargeReceived.net');
    if (item.net < 0) throw new UvaError('Negative reverse-charge amounts are not supported: no rule for reporting them was found (open question Q-19 for the tax advisor).');
    const tax = taxOn(item.net, item.rate);
    add('057', tax);
    if (item.deductible !== false) add('066', tax);
  }

  let acquisitionTax = 0;
  let acquisitionsTaxed = 0;
  for (const [key, , kz] of RATE_LINES) {
    const base = input.acquisitions?.[key] ?? 0;
    requireCents(base, `acquisitions.${key}`);
    // A negative base is reported "analog" to a domestic one (BMF note, Q-09): zero in the rate line and in line 070,
    // its tax in line 090, its deduction in line 065 (a negative total of it in line 067, as a positive amount).
    if (base < 0) correction090 += taxOn(base, RATE_OF[key]);
    else {
      add(kz, base);
      acquisitionsTaxed += base;
    }
    acquisitionTax += taxOn(base, RATE_OF[key]);
  }
  const exemptAcq = input.acquisitionsExempt ?? 0;
  requireCents(exemptAcq, 'acquisitionsExempt');
  if (exemptAcq < 0) throw new UvaError('acquisitionsExempt must not be negative.');
  if (acquisitionsTaxed + exemptAcq > 0) lines['070'] = acquisitionsTaxed + exemptAcq;
  if (exemptAcq > 0) lines['071'] = exemptAcq;
  if (input.acquisitionTaxDeductible !== false && acquisitionTax > 0) lines['065'] = acquisitionTax;
  let correction067 = 0;
  if (input.acquisitionTaxDeductible !== false && acquisitionTax < 0) correction067 -= acquisitionTax;

  for (const [kz, value] of [
    ['061', input.importVatPaid],
    ['083', input.importVatBooked],
    ['062', input.inputTaxNotDeductible],
  ] as const) {
    if (value === undefined) continue;
    requireCents(value, `line ${kz}`);
    if (value < 0) throw new UvaError(`Negative amount in line ${kz}: no rule for this was found.`);
    add(kz, value);
  }
  const inputTax = input.inputTax ?? 0;
  requireCents(inputTax, 'inputTax');
  if (inputTax < 0) correction067 -= inputTax;
  else add('060', inputTax);

  if (correction090 !== 0) add('090', correction090);
  if (correction067 !== 0) add('067', correction067);

  for (const [kz, value] of Object.entries(input.directLines ?? {})) {
    if (value === undefined) continue;
    if (!isKz(kz)) throw new UvaError(`Unknown or unverified U 30 line: ${kz}`);
    if (DERIVED.has(kz)) throw new UvaError(`Line ${kz} is derived from the other inputs and cannot be set in directLines.`);
    requireCents(value, `directLines.${kz}`);
    add(kz, value);
  }

  for (const kz of Object.keys(lines) as Kz[]) if (lines[kz] === 0 && kz !== '000') delete lines[kz];
  return lines;
}

export interface U30Estimate {
  /** Tax per line (rate lines and acquisition lines: base * rate; tax lines: as entered). */
  readonly taxByLine: Readonly<Partial<Record<Kz, Cents>>>;
  readonly outputTax: Cents;
  readonly inputTax: Cents;
  /** Positive: Vorauszahlung (Zahllast). Negative: Überschuss (Gutschrift). */
  readonly payable: Cents;
}

const INPUT_PLUS: readonly Kz[] = ['060', '061', '083', '065', '066', '082', '087', '089', '064'];

/**
 * Estimates line 095 (not part of the XML; FinanzOnline computes it). The
 * structure follows the form: tax of items 4.14 to 4.35 minus the deductible
 * input tax of items 5.1 to 5.9 less the non-deductible part (5.10).
 * INFERRED: no BMF document read states the formula or the sign of 062.
 * Lines 067 and 090 count with their sign towards the amount payable (BMF
 * note "Entgeltsänderungen", example 2.2): 090 changes the tax owed, 067
 * reduces the input tax. No example was found for line 063, so an estimate
 * with it throws.
 */
export function estimatePayable(lines: Readonly<Partial<Record<Kz, Cents>>>): U30Estimate {
  if ((lines['063'] ?? 0) !== 0) {
    throw new UvaError('Cannot estimate the payable amount with a correction in line 063: its effect on line 095 is not verified.');
  }
  const taxByLine: Partial<Record<Kz, Cents>> = {};
  let outputTax = lines['090'] ?? 0;
  for (const l of U30_LINES) {
    const value = lines[l.kz] ?? 0;
    if (value === 0) continue;
    if (l.kind === 'base' && l.rate !== undefined) {
      const tax = taxOn(value, l.rate);
      taxByLine[l.kz] = tax;
      outputTax += tax;
    } else if (l.kind === 'tax') {
      taxByLine[l.kz] = value;
      outputTax += value;
    }
  }
  let inputTax = -(lines['062'] ?? 0) - (lines['067'] ?? 0);
  for (const kz of INPUT_PLUS) inputTax += lines[kz] ?? 0;
  return { taxByLine, outputTax, inputTax, payable: outputTax - inputTax };
}
