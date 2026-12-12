import { describe, expect, it } from 'vitest';
import { austria } from './index.js';

const form = (year: number) => austria.annualReport?.form(year);

describe('annual profit form of Austria (E 1a)', () => {
  it('knows 2025 as published and 2026 and 2027 as assumed from 2025', () => {
    expect(form(2025)).toMatchObject({ formKey: 'AT:E1a', version: '2025', status: 'published' });
    expect(form(2026)).toMatchObject({ version: '2026', status: 'assumed', assumedFrom: '2025' });
    expect(form(2027)).toMatchObject({ version: '2027', status: 'assumed', assumedFrom: '2025' });
    expect(form(2024)).toBeUndefined();
    expect(form(2028)).toBeUndefined();
  });

  it('has unique line keys, labels in German and English and a source for each line', () => {
    for (const year of [2025, 2026, 2027]) {
      const lines = form(year)?.lines ?? [];
      expect(new Set(lines.map((line) => line.lineKey)).size).toBe(lines.length);
      for (const line of lines) {
        expect(line.labels['de-AT'], line.lineKey).toBeTruthy();
        expect(line.labels['en'], line.lineKey).toBeTruthy();
        expect(line.source.url, line.lineKey).toMatch(/^https:\/\//);
        expect(line.source.reviewedByTaxAdvisor).toBe(false);
      }
    }
  });

  it('leaves out the balance-sheet lines and the flat-rate line', () => {
    const keys = (form(2025)?.lines ?? []).map((line) => line.lineKey);
    for (const left of ['9070', '9080', '9140', '9142', '9259']) expect(keys).not.toContain(left);
  });

  it('keeps exactly the lines a category feeds plus 9280, 9093 and 9233', () => {
    const lines = form(2025)?.lines ?? [];
    const fed = new Set<string>();
    for (const scheme of ['AT:standard', 'AT:small_business']) {
      for (const account of austria.chart.template(scheme, '2025-06-01')) {
        for (const ref of account.reportLines ?? []) fed.add(ref.lineKey);
      }
    }
    const kept = new Set(lines.filter((line) => line.kept).map((line) => line.lineKey));
    expect(kept).toEqual(new Set([...fed, '9280', '9093', '9233']));
  });

  it('has the line of every template category in the form of every year, in the right section', () => {
    for (const year of [2025, 2026, 2027]) {
      const f = form(year);
      expect(f).toBeDefined();
      const sectionOf = new Map((f?.lines ?? []).map((line) => [line.lineKey, line.section]));
      for (const account of austria.chart.template('AT:standard', `${year}-12-31`)) {
        for (const ref of account.reportLines ?? []) {
          expect(ref.formKey).toBe(f?.formKey);
          expect(ref.formVersion, account.key).toBe(f?.version);
          expect(sectionOf.has(ref.lineKey), `${account.key} -> ${ref.lineKey}`).toBe(true);
          expect(sectionOf.get(ref.lineKey), account.key).toBe(account.kind);
        }
      }
    }
  });

  it('puts the derived lines where the guide says', () => {
    const f = form(2025);
    const lines = new Map((f?.lines ?? []).map((line) => [line.lineKey, line]));
    expect(f?.residualLines).toEqual({ income: '9090', expense: '9230' });
    expect(f?.nonDeductibleCorrections).toMatchObject([{ lineKey: '9200', correctionLineKey: '9280' }]);
    expect(lines.get('9280')?.section).toBe('correction');
    expect(f?.vatNetPresentation).toMatchObject({ received: '9093', paid: '9233', taxOfficePayment: '9230', taxOfficeCredit: '9090' });
    expect(lines.get('9093')?.section).toBe('income');
    expect(lines.get('9233')?.section).toBe('expense');
    expect(f?.allowance).toMatchObject({ lineKey: '9221', rateBp: 1500, capAmount: 495_000 });
    expect(lines.get('9221')?.section).toBe('allowance');
  });

  it('lists the lines in form order: income, expense, corrections, allowance', () => {
    const order = ['income', 'expense', 'correction', 'allowance'];
    const sections = (form(2025)?.lines ?? []).map((line) => order.indexOf(line.section));
    expect(sections).toEqual([...sections].sort((a, b) => a - b));
  });
});

describe('annual profit form of Austria: residual categories and mandatory lines', () => {
  it('names categories of the chart template that feed the residual lines', () => {
    const f = form(2025);
    const template = [...austria.chart.template('AT:standard', '2025-06-01')];
    const feeding = (key: string) => template.find((account) => account.key === key);
    const income = feeding(f?.residualCategories.income ?? '');
    const expense = feeding(f?.residualCategories.expense ?? '');
    expect(income?.kind).toBe('income');
    expect(expense?.kind).toBe('expense');
    expect(income?.reportLines?.map((ref) => ref.lineKey)).toContain(f?.residualLines.income);
    expect(expense?.reportLines?.map((ref) => ref.lineKey)).toContain(f?.residualLines.expense);
  });

  it('marks 9040 and 9050 as mandatory (E 2 notes 18 and 19)', () => {
    for (const year of [2025, 2026, 2027]) expect(form(year)?.mandatoryLines).toEqual(['9040', '9050']);
  });
});
