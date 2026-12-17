/**
 * The U 30 as a generic form of the country interface (`forms.finalize` and
 * `forms.exportFile`): the booked amounts per line go in, the finished form
 * comes out, on top of `u30.ts`, `checks.ts` and `xml.ts`. See
 * docs/spikes/0014-uva-report-notes.md.
 *
 * The ledger sums what the tax codes' report lines say. This file adds what the
 * form itself decides: the rule for a negative base (U 30a 2026), the BMF
 * checks, and the estimate of line 095, which FinanzOnline computes and which
 * is not part of the XML.
 */
import {
  FormError,
  returnPeriodDates,
  type ExportFormInput,
  type FinalizeFormInput,
  type FinalizedForm,
  type FormExport,
  type FormLine,
  type FormLineAmount,
  type FormParameter,
  type FormProblem,
  type FormSummaryItem,
} from '@marie/country-api';
import { checkU30 } from './checks.js';
import { type Kz, U30_LINES, isKz, lineOf } from './lines.js';
import { U30_LABELS_EN } from './lines-en.js';
import { type Cents, UvaError, type U30Return, assertSupportedPeriod, estimatePayable, formatAmount, taxOn } from './u30.js';
import { UvaValidationError, writeU30 } from './xml.js';

export const U30_FORM_KEY = 'AT:U30';

/** Smallest tax number the XSD accepts; the checks need one although the figures do not depend on it. */
const PLACEHOLDER_TAX_NUMBER = '010000010';

/** Lines whose value is a base at a rate: a negative base is not reported but corrected (U 30a 2026). */
const RATE_BASE_LINES: readonly Kz[] = U30_LINES.filter((l) => l.kind === 'base' && l.rate !== undefined && l.group === 'VERSTEUERT').map((l) => l.kz);

/** Lines of the intra-community acquisitions at a rate (072, 125, 073, 008, 088). */
const ACQUISITION_BASE_LINES: readonly Kz[] = U30_LINES.filter((l) => l.kind === 'base' && l.rate !== undefined && l.group === 'VERSTEUERT_IGE').map((l) => l.kz);

function problem(severity: FormProblem['severity'], rule: string, message: string, lineKeys: readonly string[] = []): FormProblem {
  return { severity, rule, message, lineKeys };
}

/** The lines of the form as the ledger sums them, with the rules of the form applied. */
function applyFormRules(amounts: readonly FormLineAmount[]): { lines: Partial<Record<Kz, Cents>>; derived: Set<Kz>; problems: FormProblem[] } {
  const problems: FormProblem[] = [];
  const lines: Partial<Record<Kz, Cents>> = {};
  const derived = new Set<Kz>();
  for (const { lineKey, amount } of amounts) {
    if (!isKz(lineKey)) {
      problems.push(problem('error', 'unknown_line', `Line ${lineKey} is not a line of the U 30 (07/2026); an amount of ${amount} cents booked to it cannot be reported.`, [lineKey]));
      continue;
    }
    lines[lineKey] = (lines[lineKey] ?? 0) + amount;
  }
  lines['000'] ??= 0;

  // A rate line whose base is negative is reported as zero; its tax goes to line 090 and the base leaves line 000,
  // exactly as deriveU30Lines does.
  for (const kz of RATE_BASE_LINES) {
    const base = lines[kz] ?? 0;
    if (base >= 0) continue;
    const rate = lineOf(kz).rate ?? 0;
    const tax = taxOn(base, rate);
    lines[kz] = 0;
    lines['000'] = (lines['000'] ?? 0) - base;
    lines['090'] = (lines['090'] ?? 0) + tax;
    derived.add('090');
    problems.push(
      problem('warning', 'negative_base', `The base of line ${kz} is negative (${formatAmount(base)}): it is reported as zero and its tax (${formatAmount(tax)}) is entered in line 090.`, [kz, '090', '000']),
    );
  }
  // A negative acquisition base is reported "analog" to a domestic one (BMF note "Entgeltsänderungen in der
  // Umsatzsteuervoranmeldung", spike 0030 Q-09): the rate line is zero, line 070 loses the negative share so that it
  // stays the sum of the rate lines, and the tax goes to line 090. The negative deduction in line 065 is handled below.
  for (const kz of ACQUISITION_BASE_LINES) {
    const base = lines[kz] ?? 0;
    if (base >= 0) continue;
    const rate = lineOf(kz).rate ?? 0;
    const tax = taxOn(base, rate);
    lines[kz] = 0;
    lines['070'] = (lines['070'] ?? 0) - base;
    lines['090'] = (lines['090'] ?? 0) + tax;
    derived.add('090');
    derived.add('070');
    problems.push(
      problem(
        'warning',
        'negative_acquisition_base',
        `The base of line ${kz} (intra-community acquisition) is negative (${formatAmount(base)}): it is reported as zero and its tax (${formatAmount(tax)}) is entered in line 090, following the BMF note on changes of the consideration ("analog" to domestic supplies). The BMF note gives no example for acquisitions: confirm this with the tax advisor (Q-09).`,
        [kz, '070', '090'],
      ),
    );
  }
  if ((lines['065'] ?? 0) < 0) {
    lines['067'] = (lines['067'] ?? 0) - (lines['065'] ?? 0);
    lines['065'] = 0;
    derived.add('067');
    problems.push(problem('warning', 'negative_acquisition_input_tax', 'The input tax of line 065 is negative: it is reported as a correction in line 067, as a positive amount that raises the amount payable (BMF note, "analog"; to be confirmed, Q-09).', ['065', '067']));
  }
  // Tax owed by the recipient (reverse charge) and its deduction: a negative total has no documented rule.
  for (const kz of ['057', '066'] as const) {
    if ((lines[kz] ?? 0) < 0) {
      problems.push(
        problem(
          'error',
          'negative_reverse_charge',
          `Line ${kz} is negative (${formatAmount(lines[kz] ?? 0)}): a credit note on a reverse-charge purchase exceeds the reverse-charge purchases of the period. No rule for reporting this was found; it is an open question for the tax advisor (Q-19). Book the credit note in a period with enough reverse-charge tax, or report it by hand.`,
          [kz],
        ),
      );
    }
  }
  // A negative input tax is a correction (line 067), as in deriveU30Lines. The signs of the correction lines point towards the amount payable
  // (BMF note "Entgeltsänderungen in der Umsatzsteuervoranmeldung", example 2.2: 067 = +1 000 beside 090 = -1 000): less input tax is a positive 067.
  if ((lines['060'] ?? 0) < 0) {
    lines['067'] = (lines['067'] ?? 0) - (lines['060'] ?? 0);
    lines['060'] = 0;
    derived.add('067');
    problems.push(problem('warning', 'negative_input_tax', 'The input tax of line 060 is negative: it is reported as a correction in line 067, as a positive amount that raises the amount payable.', ['060', '067']));
  }
  for (const kz of Object.keys(lines) as Kz[]) if (lines[kz] === 0 && kz !== '000') delete lines[kz];
  return { lines, derived, problems };
}

/** The extra parameter of the U 30: the number of the § 6 Abs 1 UStG provision that line 020 relates to (`VST`). */
export function u30Parameters(): readonly FormParameter[] {
  return [
    {
      key: 'exemptSection',
      labels: { 'de-AT': 'Ziffer des § 6 Abs. 1 UStG', en: 'Number of the provision in § 6 (1) UStG' },
      hints: {
        'de-AT': 'Die U 30 verlangt zur Zeile 020 die Ziffer der Befreiung, zum Beispiel 16 für die Vermietung von Geschäftsräumen.',
        en: 'For line 020 the U 30 asks for the number of the exemption, for example 16 for the letting of business premises.',
      },
      neededWhenLine: '020',
    },
  ];
}

/** German is the form's own wording; English is the module's unofficial translation. */
export function labelsOf(kz: Kz): Readonly<Record<string, string>> {
  return { 'de-AT': lineOf(kz).label, en: U30_LABELS_EN[kz] };
}

/** The wording of every line of the form, by line key and locale. */
export function u30LineLabels(): Readonly<Record<string, Readonly<Record<string, string>>>> {
  return Object.fromEntries(U30_LINES.map((line) => [line.kz, labelsOf(line.kz)]));
}

const summaryLabels = {
  output: 'Tax owed (sum of the tax of lines 022 to 088 and of the tax lines, with the correction of line 090)',
  input: 'Input tax deducted (lines 060 to 064 less lines 062 and 067)',
  payable: 'Estimated amount payable (line 095); a negative amount is a credit',
} as const;

/** Versions of the U 30 this module computes; 2027 has the line keys of 2026 (assumed, no 2027 PDF on 2026-12-05). */
const U30_FORM_VERSIONS: readonly string[] = ['2026', '2027'];

export function finalizeU30(input: FinalizeFormInput): FinalizedForm {
  if (input.formKey !== U30_FORM_KEY || !U30_FORM_VERSIONS.includes(input.formVersion)) {
    throw new FormError('unknown_form', `This module has no form ${input.formKey} version ${input.formVersion}.`);
  }
  const { lines, derived, problems } = applyFormRules(input.amounts);
  const exemptSection = input.parameters?.['exemptSection'];
  const ret: U30Return = { period: input.period, taxNumber: PLACEHOLDER_TAX_NUMBER, lines, ...(exemptSection !== undefined && exemptSection !== '' && { exemptSection }) };
  for (const check of checkU30(ret)) {
    if (check.rule === 'xsd:FASTNR') continue;
    problems.push(problem('error', check.rule, check.message, check.lines));
  }

  const summary: FormSummaryItem[] = [];
  try {
    const estimate = estimatePayable(lines);
    summary.push(
      { key: 'output_tax', label: summaryLabels.output, amount: estimate.outputTax, estimate: true },
      { key: 'input_tax', label: summaryLabels.input, amount: estimate.inputTax, estimate: true },
      {
        key: 'payable',
        label: summaryLabels.payable,
        amount: estimate.payable,
        estimate: true,
        lineKey: '095',
        noteKey: 'estimate_inferred',
        note: 'FinanzOnline computes line 095 and the file does not carry it; the formula and the rounding are inferred, not documented by the BMF.',
      },
    );
  } catch (error) {
    if (!(error instanceof UvaError)) throw error;
    problems.push(problem('warning', 'estimate_unavailable', error.message));
  }

  const result: FormLine[] = (Object.keys(lines) as Kz[]).sort().map((kz) => ({
    lineKey: kz,
    amount: lines[kz] ?? 0,
    label: lineOf(kz).label,
    labels: labelsOf(kz),
    origin: derived.has(kz) ? 'derived' : 'ledger',
  }));
  return { lines: result, problems, summary };
}

function viennaTimestamp(createdAt: Date): { readonly month: string; readonly date: string; readonly time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Vienna',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(createdAt)
      .map((part) => [part.type, part.value]),
  );
  const date = `${parts['year']}-${parts['month']}-${parts['day']}`;
  return { month: date.slice(0, 7), date, time: `${parts['hour']}:${parts['minute']}:${parts['second']}` };
}

export function exportU30(input: ExportFormInput): FormExport {
  if (input.formKey !== U30_FORM_KEY || !U30_FORM_VERSIONS.includes(input.formVersion)) {
    throw new FormError('unknown_form', `This module has no form ${input.formKey} version ${input.formVersion}.`);
  }
  try {
    assertSupportedPeriod(input.period);
  } catch (error) {
    if (error instanceof UvaError) throw new FormError('period_not_supported', error.message);
    throw error;
  }
  const taxNumber = input.parameters['taxNumber'] ?? '';
  const unknown = input.lines.filter((l) => !isKz(l.lineKey)).map((l) => l.lineKey);
  if (unknown.length > 0) throw new FormError('checks_failed', `Lines that are not part of the U 30 (07/2026): ${unknown.join(', ')}.`);
  const lines: Partial<Record<Kz, Cents>> = {};
  for (const { lineKey, amount } of input.lines) {
    if (isKz(lineKey)) lines[lineKey] = (lines[lineKey] ?? 0) + amount;
  }
  if (lines['000'] === undefined) lines['000'] = 0;
  const exemptSection = input.parameters['exemptSection'];
  const ret: U30Return = {
    period: input.period,
    taxNumber,
    lines,
    ...(exemptSection !== undefined && exemptSection !== '' && { exemptSection }),
  };
  const vienna = viennaTimestamp(input.createdAt);
  const problems = checkU30(ret, { now: vienna.month });
  if (problems.some((p) => p.rule === 'xsd:FASTNR')) {
    throw new FormError('invalid_parameters', 'taxNumber must be nine digits between 010000010 and 989999999.');
  }
  if (problems.some((p) => p.rule === 'xsd:VST')) {
    throw new FormError('invalid_parameters', 'exemptSection must be 1 to 4 characters, the first a digit, the others digits, letters or comma.');
  }
  if (problems.length > 0) {
    throw new FormError('checks_failed', `The return fails ${problems.length} check(s):\n${problems.map((p) => `- ${p.rule}: ${p.message}`).join('\n')}`);
  }
  let content: string;
  try {
    content = writeU30(ret, { createdAt: { date: vienna.date, time: vienna.time } });
  } catch (error) {
    if (error instanceof UvaValidationError) throw new FormError('checks_failed', error.message);
    throw error;
  }
  const { from } = returnPeriodDates(input.period);
  const name = input.period.kind === 'month' ? from.slice(0, 7) : `${input.period.year}-Q${input.period.quarter}`;
  return { fileName: `U30-${name}.xml`, mediaType: 'application/xml', content };
}
