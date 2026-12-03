import type { SourceRef, TaxCode, TaxReportLine } from '@marie/country-api';
import { describe, expect, it } from 'vitest';
import { InMemoryLedgerRepository } from './memory.js';
import { aggregateReportLines, type AggregationInput } from './report-lines.js';
import type { TaxLineRecord } from './repository.js';

const source: SourceRef = { citation: 'x', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false };
const FORM = { formKey: 'TT:RET', formVersion: '1' };
const line = (lineKey: string, side: 'output' | 'input', amount: 'base' | 'tax', formKey = FORM.formKey): TaxReportLine => ({ formKey, formVersion: '1', lineKey, side, amount });

const code = (key: string, extra: Partial<TaxCode>): TaxCode => ({ key, direction: 'both', category: 'taxable', rate: 2000, validFrom: '2026-01-01', source, ...extra });
const CODES: readonly TaxCode[] = [
  code('TT:std', { reportLines: [line('S1', 'output', 'base'), line('S2', 'output', 'base'), line('I1', 'input', 'tax'), line('OTHER', 'output', 'base', 'TT:OTHER')] }),
  code('TT:rc', {
    category: 'reverse_charge',
    inputDeductible: true,
    reportLines: [line('R1', 'output', 'tax'), line('R2', 'output', 'base'), line('I2', 'input', 'tax')],
  }),
  code('TT:nondeductible', { direction: 'input', inputDeductible: false }),
  code('TT:new', { rate: 490, validFrom: '2026-07-01', reportLines: [line('S3', 'output', 'base'), line('I1', 'input', 'tax')] }),
  code('TT:no_lines', { category: 'outside_scope', rate: 0 }),
];

const taxCodesOn = (date: string): readonly TaxCode[] => {
  if (date < '2026-01-01' || date > '2026-12-31') throw new Error('outside knowledge');
  return CODES.filter((candidate) => candidate.validFrom <= date);
};

let counter = 0;
/** An expense line as the posting policy writes it: deductible = net on the category, otherwise net + tax. */
function record(kind: 'income' | 'expense', taxCode: string, base: number, tax: number, extra: Partial<TaxLineRecord> = {}): TaxLineRecord {
  counter += 1;
  const amount = kind === 'income' ? -base : base;
  return {
    entryId: `e${counter}`,
    sequenceNo: counter,
    entryDate: '2026-07-10',
    entryDescription: `entry ${counter}`,
    lineId: `l${counter}`,
    position: 1,
    accountId: `a-${kind}`,
    accountKey: `${kind}.main`,
    accountKind: kind,
    amount,
    taxCode,
    rateBp: 2000,
    baseAmount: base,
    taxAmount: tax,
    taxPointDate: '2026-07-10',
    ...extra,
  };
}
const reversal = (original: TaxLineRecord): TaxLineRecord => {
  counter += 1;
  return { ...original, entryId: `e${counter}`, sequenceNo: counter, lineId: `l${counter}`, amount: -original.amount, baseAmount: -original.baseAmount, taxAmount: -original.taxAmount };
};

function run(records: TaxLineRecord[], extra: Partial<AggregationInput> = {}) {
  return aggregateReportLines({
    form: FORM,
    period: { from: '2026-07-01', to: '2026-07-31' },
    records,
    taxCodesOn,
    mayDeductInputTax: () => true,
    ...extra,
  });
}
const amounts = (result: ReturnType<typeof run>) => Object.fromEntries(result.lines.map((l) => [l.lineKey, l.amount]));

describe('aggregateReportLines', () => {
  it('leaves out, without failing, a line whose code carries no line of the form on the date it resolves on', () => {
    // A code of a year without the form (e.g. a year before the form): offered on 2025-12-20, but with no lines of this form.
    const codesOn = (date: string): readonly TaxCode[] =>
      date < '2026-01-01' ? [code('TT:std', { validFrom: '2025-01-01' })] : taxCodesOn(date);
    const result = run([record('income', 'TT:std', 100_00, 20_00, { taxPointDate: '2025-12-20', entryDate: '2025-12-20' })], {
      taxCodesOn: codesOn,
      period: { from: '2026-01-01', to: '2026-01-31' },
    });
    expect(result.lines).toEqual([]);
    expect(result.issues).toEqual([]);
  });

  it('feeds income into the output lines only, base as stored', () => {
    const result = run([record('income', 'TT:std', 100_00, 20_00)]);
    expect(amounts(result)).toEqual({ S1: 100_00, S2: 100_00 });
    expect(result.issues).toEqual([]);
  });

  it('feeds a deductible expense into the input lines only, and leaves out lines of other forms', () => {
    const result = run([record('expense', 'TT:std', 100_00, 20_00)]);
    expect(amounts(result)).toEqual({ I1: 20_00 });
    expect(result.lines[0]?.contributions[0]).toMatchObject({ lineId: expect.any(String), side: 'input', amountType: 'tax', amount: 20_00, accountKey: 'expense.main' });
  });

  it('feeds nothing from an expense whose input tax was not deducted (net plus tax on the category)', () => {
    expect(run([record('expense', 'TT:std', 100_00, 20_00, { amount: 120_00 })]).lines).toEqual([]);
    expect(run([record('expense', 'TT:nondeductible', 100_00, 20_00, { amount: 120_00 })]).lines).toEqual([]);
  });

  it('reverse charge: the tax owed and the base always, the deduction only when it was deducted', () => {
    expect(amounts(run([record('expense', 'TT:rc', 100_00, 20_00)]))).toEqual({ I2: 20_00, R1: 20_00, R2: 100_00 });
    expect(amounts(run([record('expense', 'TT:rc', 100_00, 20_00, { amount: 120_00 })]))).toEqual({ R1: 20_00, R2: 100_00 });
  });

  it('uses the stored amount as evidence and reports a booking that contradicts the scheme', () => {
    const result = run([record('expense', 'TT:std', 100_00, 20_00)], { mayDeductInputTax: () => false });
    expect(amounts(result)).toEqual({ I1: 20_00 });
    expect(result.issues).toEqual([expect.objectContaining({ severity: 'error', code: 'deductibility_mismatch' })]);
  });

  it('falls back to the rule when there is no tax to tell by, and reports an amount that fits neither posting', () => {
    expect(amounts(run([record('expense', 'TT:std', 100_00, 0)]))).toEqual({});
    const odd = run([record('expense', 'TT:std', 100_00, 20_00, { amount: 111_11 })]);
    expect(amounts(odd)).toEqual({ I1: 20_00 });
    expect(odd.issues).toEqual([expect.objectContaining({ code: 'deductibility_unclear' })]);
    const noProfile = run([record('expense', 'TT:std', 100_00, 20_00, { amount: 111_11 })], { mayDeductInputTax: () => undefined });
    expect(amounts(noProfile)).toEqual({});
    expect(noProfile.issues[0]?.code).toBe('deductibility_unclear');
  });

  it('accepts foreign-currency reverse-charge lines where payment share differs from VAT base (ADR-0026)', () => {
    const fxDeductible = record('expense', 'TT:rc', 90_91, 18_18, { amount: 92_00, originalCurrency: 'USD', entryHasInputVat: true });
    const resDeductible = run([fxDeductible]);
    expect(resDeductible.issues).toEqual([]);
    expect(amounts(resDeductible)).toEqual({ I2: 18_18, R1: 18_18, R2: 90_91 });

    // Even if paidBase coincidentally equals vatBase + taxAmount, entryHasInputVat is the evidence.
    const fxCoincidental = record('expense', 'TT:rc', 100_00, 20_00, { amount: 120_00, originalCurrency: 'USD', entryHasInputVat: true });
    const resCoincidental = run([fxCoincidental]);
    expect(resCoincidental.issues).toEqual([]);
    expect(amounts(resCoincidental)).toEqual({ I2: 20_00, R1: 20_00, R2: 100_00 });

    const fxNonDeductible = record('expense', 'TT:rc', 90_91, 18_18, { amount: 92_00, originalCurrency: 'USD', entryHasInputVat: false });
    const resNonDeductible = run([fxNonDeductible], { mayDeductInputTax: () => false });
    expect(resNonDeductible.issues).toEqual([]);
    expect(amounts(resNonDeductible)).toEqual({ R1: 18_18, R2: 90_91 });

    // Mismatches between booked vat_input and scheme are still caught.
    expect(run([fxNonDeductible], { mayDeductInputTax: () => true }).issues).toEqual([expect.objectContaining({ severity: 'error', code: 'deductibility_mismatch' })]);
    expect(run([fxDeductible], { mayDeductInputTax: () => false }).issues).toEqual([expect.objectContaining({ severity: 'error', code: 'deductibility_mismatch' })]);

    // Reversal cancels cleanly.
    const reversed = reversal(fxDeductible);
    const resReversed = run([fxDeductible, reversed]);
    expect(resReversed.issues).toEqual([]);
    expect(amounts(resReversed)).toEqual({ I2: 0, R1: 0, R2: 0 });
  });

  it('nets a reversal against its original and still lists both journal lines', () => {
    const original = record('income', 'TT:std', 100_00, 20_00);
    const result = run([original, reversal(original), record('expense', 'TT:std', 50_00, 10_00)]);
    expect(amounts(result)).toEqual({ I1: 10_00, S1: 0, S2: 0 });
    expect(result.lines.find((l) => l.lineKey === 'S1')?.contributions.map((c) => c.amount)).toEqual([100_00, -100_00]);
  });

  it('reports a code the module does not know instead of dropping the line', () => {
    const result = run([record('income', 'TT:mystery', 100_00, 20_00), record('income', 'TT:std', 10_00, 2_00)]);
    expect(amounts(result)).toEqual({ S1: 10_00, S2: 10_00 });
    expect(result.issues).toEqual([expect.objectContaining({ severity: 'error', code: 'unknown_tax_code', lineId: 'l' + (counter - 1) })]);
  });

  it('lists a known code without report lines as nothing, not as a problem', () => {
    const result = run([record('income', 'TT:no_lines', 100_00, 0)]);
    expect(result.lines).toEqual([]);
    expect(result.issues).toEqual([]);
  });

  it('resolves a code that became valid during the period by the line\'s own date', () => {
    const quarter = { period: { from: '2026-07-01', to: '2026-09-30' } };
    const result = run([record('income', 'TT:new', 100_00, 4_90, { taxPointDate: '2026-07-01' }), record('income', 'TT:new', 50_00, 2_45, { taxPointDate: '2026-08-15' })], quarter);
    expect(amounts(result)).toEqual({ S3: 150_00 });
    expect(result.issues).toEqual([]);
  });

  it('resolves a code that is not yet valid on the tax point with a warning, via the fallback dates', () => {
    // Paid in June for a July supply: the tax point is the payment, the code only exists from July.
    const june = { period: { from: '2026-06-01', to: '2026-06-30' } };
    const early = record('income', 'TT:new', 100_00, 4_90, { taxPointDate: '2026-06-20', entryDate: '2026-06-20' });
    expect(run([early], june).issues).toEqual([expect.objectContaining({ severity: 'error', code: 'unknown_tax_code' })]);
    const result = run([early], { ...june, fallbackDates: ['2026-12-31'] });
    expect(amounts(result)).toEqual({ S3: 100_00 });
    expect(result.issues).toEqual([expect.objectContaining({ severity: 'warning', code: 'tax_code_resolved_off_date' })]);
  });

  it('treats a date outside the module\'s knowledge as "not offered"', () => {
    const result = run([record('income', 'TT:std', 100_00, 20_00, { taxPointDate: '2027-01-05', entryDate: '2027-01-05' })], { period: { from: '2027-01-01', to: '2027-01-31' } });
    expect(result.issues[0]?.code).toBe('unknown_tax_code');
  });

  it('reports lines without a tax point and lines on accounts that are neither income nor expense', () => {
    const result = run([record('income', 'TT:std', 100_00, 20_00, { taxPointDate: null }), record('income', 'TT:std', 100_00, 20_00, { accountKind: 'equity', accountKey: 'equity.x' })]);
    expect(result.lines).toEqual([]);
    expect(result.issues.map((i) => i.code)).toEqual(['tax_point_missing', 'unsupported_account_kind']);
  });
});

describe('a capitalised purchase (ADR-0028)', () => {
  it('counts for the return like an expense when its cost sits on an asset account', () => {
    const asExpense = run([record('expense', 'TT:std', 100_00, 20_00)]);
    const capitalised = run([record('expense', 'TT:std', 100_00, 20_00, { accountKind: 'asset', accountKey: 'at:sys.fixed_assets' })]);
    expect(capitalised.issues).toEqual([]);
    expect(capitalised.lines.map((line) => [line.lineKey, line.amount])).toEqual(asExpense.lines.map((line) => [line.lineKey, line.amount]));
    expect(capitalised.lines.length).toBeGreaterThan(0);
  });
});

describe('InMemoryLedgerRepository.listTaxLines', () => {
  it('selects posted lines by tax point date, not by entry date', async () => {
    const ledger = new InMemoryLedgerRepository();
    const income = await ledger.createAccount({ key: 'income', name: 'Income', kind: 'income' });
    const bank = await ledger.createAccount({ key: 'bank', name: 'Bank', kind: 'asset' });
    const book = async (entryDate: string, pointDate: string | undefined, post = true) => {
      const draft = await ledger.createDraft({
        entryDate,
        description: `${entryDate}/${pointDate}`,
        sourceType: 'manual',
        lines: [
          { accountId: income.id, amount: -100_00, currency: 'EUR', tax: { code: 'TT:std', rateBp: 2000, baseAmount: 100_00, amount: 20_00, ...(pointDate !== undefined && { pointDate }) } },
          { accountId: bank.id, amount: 100_00, currency: 'EUR' },
        ],
      });
      if (post) await ledger.postEntry(draft.id);
    };
    await book('2026-07-05', '2026-06-30'); // paid in July, tax point in June
    await book('2026-06-28', '2026-07-01'); // entry date in June, tax point in July
    await book('2026-07-31', '2026-07-31'); // last day counts
    await book('2026-08-01', '2026-08-01');
    await book('2026-07-10', '2026-07-10', false); // draft
    await book('2026-07-12', undefined); // no tax point: placed by entry date

    const july = await ledger.listTaxLines({ from: '2026-07-01', to: '2026-07-31' });
    expect(july.map((r) => [r.entryDescription, r.accountKind, r.sequenceNo])).toEqual([
      ['2026-06-28/2026-07-01', 'income', 2],
      ['2026-07-31/2026-07-31', 'income', 3],
      ['2026-07-12/undefined', 'income', 5],
    ]);
    expect(july.at(-1)?.taxPointDate).toBeNull();
    expect((await ledger.listTaxLines({ from: '2026-06-01', to: '2026-06-30' })).map((r) => r.entryDescription)).toEqual(['2026-07-05/2026-06-30']);
  });
});
