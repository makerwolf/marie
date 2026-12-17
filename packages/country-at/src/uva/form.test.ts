import { FormError, OutsideKnowledgeError } from '@marie/country-api';
import { describe, expect, it } from 'vitest';
import { austria } from '../index.js';

const July = { kind: 'month', year: 2026, month: 7 } as const;
const amounts = (record: Record<string, number>) => Object.entries(record).map(([lineKey, amount]) => ({ lineKey, amount }));
const finalize = (record: Record<string, number>, period: Parameters<typeof austria.forms.finalize>[0]['period'] = July) =>
  austria.forms.finalize({ formKey: 'AT:U30', formVersion: '2026', period, amounts: amounts(record) });
const lineOf = (result: ReturnType<typeof finalize>) => Object.fromEntries(result.lines.map((l) => [l.lineKey, l.amount]));
const errors = (result: ReturnType<typeof finalize>) => result.problems.filter((p) => p.severity === 'error');

describe('forms.finalize for the U 30', () => {
  it('is found by purpose and keeps 000 even without a booking', () => {
    expect(austria.forms.versions('2026-07-01').find((v) => v.purpose === 'periodic_vat_return')).toMatchObject({ formKey: 'AT:U30', version: '2026' });
    const empty = finalize({});
    expect(lineOf(empty)).toEqual({ '000': 0 });
    expect(errors(empty)).toEqual([]);
    expect(empty.summary.find((s) => s.key === 'payable')).toMatchObject({ amount: 0, estimate: true, lineKey: '095' });
  });

  it('passes the figures through, labels them and estimates the payable amount', () => {
    const result = finalize({ '000': 1000_00, '022': 1000_00, '060': 120_00, '057': 40_00, '066': 40_00 });
    expect(lineOf(result)).toEqual({ '000': 1000_00, '022': 1000_00, '057': 40_00, '060': 120_00, '066': 40_00 });
    expect(result.lines.find((l) => l.lineKey === '022')).toMatchObject({ origin: 'ledger', label: expect.stringContaining('20%') });
    expect(errors(result)).toEqual([]);
    // 20 % of 1000 plus 40 owed, minus 120 and 40 deducted
    expect(Object.fromEntries(result.summary.map((s) => [s.key, s.amount]))).toEqual({ output_tax: 240_00, input_tax: 160_00, payable: 80_00 });
  });

  it('words every line in German and in English, and gives the estimate note a key', () => {
    const result = finalize({ '000': 1000_00, '022': 1000_00 });
    expect(result.lines.find((l) => l.lineKey === '022')?.labels).toEqual({ 'de-AT': '20% Normalsteuersatz', en: 'Standard rate 20%' });
    const wording = austria.forms.lineLabels('AT:U30', '2026');
    expect(Object.keys(wording)).toHaveLength(45);
    expect(Object.values(wording).every((byLocale) => (byLocale['de-AT'] ?? '') !== '' && (byLocale['en'] ?? '') !== '')).toBe(true);
    expect(austria.forms.lineLabels('AT:U30', 'nope')).toEqual({});
    expect(result.summary.find((s) => s.key === 'payable')).toMatchObject({ noteKey: 'estimate_inferred' });
  });

  it('moves a negative base to line 090 and out of line 000, and says so', () => {
    const result = finalize({ '000': 600_00, '022': 700_00, '029': -100_00 });
    expect(lineOf(result)).toEqual({ '000': 700_00, '022': 700_00, '090': -10_00 });
    expect(result.lines.find((l) => l.lineKey === '090')?.origin).toBe('derived');
    expect(result.problems).toContainEqual(expect.objectContaining({ severity: 'warning', rule: 'negative_base', lineKeys: ['029', '090', '000'] }));
    // Diagnostic text formats euro amounts via exact integer formatAmount (-100.00 / -10.00 instead of previous float -100 / -10).
    expect(result.problems.find((p) => p.rule === 'negative_base')?.message).toContain('(-100.00)');
    expect(result.problems.find((p) => p.rule === 'negative_base')?.message).toContain('(-10.00)');
    expect(errors(result)).toEqual([]);
    // Line 090 counts with its sign: 140,00 of tax at 20 % less the 10,00 of the correction.
    expect(result.summary.find((item) => item.key === 'payable')?.amount).toBe(130_00);
    expect(result.problems.map((p) => p.rule)).not.toContain('estimate_unavailable');
  });

  it('reports a negative acquisition base analog to a domestic one and asks to confirm it', () => {
    // 072: -100 net (tax -20), 073: 500 net; the ledger sums 070 to 400 and 065 to 30.
    const result = finalize({ '000': 0, '070': 400_00, '072': -100_00, '073': 500_00, '065': 30_00 });
    expect(lineOf(result)).toEqual({ '000': 0, '070': 500_00, '073': 500_00, '065': 30_00, '090': -20_00 });
    expect(result.problems).toContainEqual(expect.objectContaining({ severity: 'warning', rule: 'negative_acquisition_base', lineKeys: ['072', '070', '090'] }));
    expect(result.problems.find((p) => p.rule === 'negative_acquisition_base')?.message).toContain('Q-09');
    expect(errors(result)).toEqual([]);
  });

  it('moves a negative input tax from acquisitions (065) to line 067', () => {
    const result = finalize({ '000': 0, '070': -100_00, '072': -100_00, '065': -20_00 });
    expect(lineOf(result)).toEqual({ '000': 0, '090': -20_00, '067': 20_00 });
    expect(result.summary.find((item) => item.key === 'payable')?.amount).toBe(0);
    expect(result.problems.map((p) => p.rule)).toEqual(expect.arrayContaining(['negative_acquisition_base', 'negative_acquisition_input_tax']));
  });

  it('reports a negative reverse-charge total as an error that names Q-19', () => {
    const result = finalize({ '000': 0, '057': -10_00, '066': -10_00 });
    const found = errors(result).filter((p) => p.rule === 'negative_reverse_charge');
    expect(found.map((p) => p.lineKeys)).toEqual([['057'], ['066']]);
    expect(found[0]?.message).toContain('Q-19');
  });

  it('moves a negative input tax to line 067', () => {
    const result = finalize({ '000': 0, '060': -5_00 });
    // 5,00 of input tax go back: a positive 067 and 5,00 payable
    expect(lineOf(result)).toEqual({ '000': 0, '067': 5_00 });
    expect(result.summary.find((item) => item.key === 'payable')?.amount).toBe(5_00);
    expect(errors(result)).toEqual([]);
  });

  it('reports the BMF checks as problems instead of throwing, and a line the form does not have', () => {
    const result = finalize({ '000': 1000_00, '022': 900_00, '066': 40_00, '999': 1_00 });
    expect(errors(result).map((p) => p.rule)).toEqual(
      expect.arrayContaining(['unknown_line', 'KZ006+007+022+029+037+052+124 = KZ(000+001-021)-(KZ011+012+015+016+017+018+019+020)', 'KZ066 nur zusammen mit KZ057 und KZ066 <= KZ057']),
    );
  });

  it('computes figures for June 2026 without the rule that bars lines 124 and 125 before 07/2026', () => {
    const june = finalize({ '000': 100_00, '022': 100_00 }, { kind: 'month', year: 2026, month: 6 });
    expect(errors(june)).toEqual([]);
    expect(errors(finalize({ '000': 100_00, '124': 100_00 }, { kind: 'month', year: 2026, month: 6 })).map((p) => p.rule)).toEqual(['KZ124/125 erst ab 07/2026']);
  });

  it('refuses another form and periods outside the knowledge range', () => {
    expect(() => austria.forms.finalize({ formKey: 'AT:E1a', formVersion: '2026', period: July, amounts: [] })).toThrow(FormError);
    expect(() => finalize({}, { kind: 'month', year: 2024, month: 12 })).toThrow(OutsideKnowledgeError);
    expect(() => finalize({}, { kind: 'month', year: 2025, month: 12 })).toThrow(/before 2026-01-01/);
  });
});

describe('forms.exportFile for the U 30', () => {
  const createdAt = new Date('2026-11-26T09:30:00Z');
  const base = { formKey: 'AT:U30', formVersion: '2026', period: July, lines: amounts({ '000': 100_00, '022': 100_00, '060': 5_00 }), parameters: { taxNumber: '123456789' }, createdAt };
  const code = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      if (error instanceof FormError) return error.code;
      throw error;
    }
    return 'none';
  };

  it('writes the file with a name per period', () => {
    const month = austria.forms.exportFile(base);
    expect(month).toMatchObject({ fileName: 'U30-2026-07.xml', mediaType: 'application/xml' });
    expect(month.content).toContain('<KZ022 type="kz">100.00</KZ022>');
    expect(month.content).toContain('<DATUM_ERSTELLUNG type="datum">2026-11-26</DATUM_ERSTELLUNG>');
    const quarter = austria.forms.exportFile({ ...base, period: { kind: 'quarter', year: 2026, quarter: 3 } });
    expect(quarter.fileName).toBe('U30-2026-Q3.xml');

    // Uses Europe/Vienna time (23:30 UTC in November CET is 00:30 next day in Vienna) and ensures KZ000 is emitted on nil returns.
    const viennaMidnight = austria.forms.exportFile({
      ...base,
      lines: [],
      createdAt: new Date('2026-11-26T23:30:00Z'),
    });
    expect(viennaMidnight.content).toContain('<DATUM_ERSTELLUNG type="datum">2026-11-27</DATUM_ERSTELLUNG>');
    expect(viennaMidnight.content).toContain('<KZ000 type="kz">0.00</KZ000>');
  });

  it('gives typed reasons for a refusal', () => {
    expect(code(() => austria.forms.exportFile({ ...base, period: { kind: 'month', year: 2026, month: 6 } }))).toBe('period_not_supported');
    expect(code(() => austria.forms.exportFile({ ...base, parameters: {} }))).toBe('invalid_parameters');
    expect(code(() => austria.forms.exportFile({ ...base, parameters: { taxNumber: '000000001' } }))).toBe('invalid_parameters');
    expect(code(() => austria.forms.exportFile({ ...base, lines: amounts({ '000': 100_00, '022': 50_00 }) }))).toBe('checks_failed');
    expect(code(() => austria.forms.exportFile({ ...base, period: { kind: 'month', year: 2026, month: 12 } }))).toBe('checks_failed');
    expect(code(() => austria.forms.exportFile({ ...base, formKey: 'AT:E1a' }))).toBe('unknown_form');
    expect(() => austria.forms.exportFile({ ...base, period: { kind: 'month', year: 2024, month: 12 } })).toThrow(OutsideKnowledgeError);
    // 2025 is known (E 1a) but no U 30 is computed for it.
    expect(code(() => austria.forms.exportFile({ ...base, period: { kind: 'month', year: 2025, month: 12 } }))).toBe('period_not_supported');
  });
});

describe('the U 30 parameter exemptSection (VST, line 020)', () => {
  const withLine = { '000': 100_00, '020': 100_00 };
  const rules = (result: ReturnType<typeof finalize>) => errors(result).map((p) => p.rule);

  it('declares it for both form versions, needed when line 020 is not zero', () => {
    for (const version of ['2026', '2027']) {
      expect(austria.forms.parameters?.('AT:U30', version)).toMatchObject([{ key: 'exemptSection', neededWhenLine: '020', labels: { 'de-AT': 'Ziffer des § 6 Abs. 1 UStG' } }]);
    }
    expect(austria.forms.parameters?.('AT:E1a', '2026')).toEqual([]);
  });

  it('finalize names the missing number, and accepts it when given', () => {
    expect(rules(finalize(withLine))).toEqual(['KZ020 nur zusammen mit VST']);
    const given = austria.forms.finalize({ formKey: 'AT:U30', formVersion: '2026', period: July, amounts: amounts(withLine), parameters: { exemptSection: '16' } });
    expect(given.problems.filter((p) => p.severity === 'error')).toEqual([]);
    const bad = austria.forms.finalize({ formKey: 'AT:U30', formVersion: '2026', period: July, amounts: amounts(withLine), parameters: { exemptSection: 'x1' } });
    expect(bad.problems.map((p) => p.rule)).toContain('xsd:VST');
    const without020 = austria.forms.finalize({ formKey: 'AT:U30', formVersion: '2026', period: July, amounts: amounts({ '000': 100_00, '022': 100_00 }), parameters: { exemptSection: '16' } });
    expect(without020.problems.map((p) => p.rule)).toContain('VST nur zusammen mit KZ020');
  });

  it('exportFile writes VST with line 020 and refuses a malformed number as invalid_parameters', () => {
    const base = { formKey: 'AT:U30', formVersion: '2026', period: July, lines: amounts(withLine), createdAt: new Date('2026-11-26T09:30:00Z') };
    const file = austria.forms.exportFile({ ...base, parameters: { taxNumber: '123456789', exemptSection: '16' } });
    expect(file.content).toContain('<VST>16</VST>');
    expect(() => austria.forms.exportFile({ ...base, parameters: { taxNumber: '123456789' } })).toThrow(/KZ020 nur zusammen mit VST/);
    try {
      austria.forms.exportFile({ ...base, parameters: { taxNumber: '123456789', exemptSection: 'abcde' } });
      throw new Error('not refused');
    } catch (error) {
      expect(error).toBeInstanceOf(FormError);
      expect((error as FormError).code).toBe('invalid_parameters');
    }
  });
});

