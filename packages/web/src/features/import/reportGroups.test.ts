import { describe, expect, it } from 'vitest';
import { groupProblems, type ReportProblem } from './reportGroups';

const problem = (reason: string, kind: string, count: number, disposition: ReportProblem['disposition']): ReportProblem => ({ reason, kind, count, disposition });

describe('groupProblems', () => {
  const problems = [
    problem('currency_foreign', 'voucher', 2, 'skipped'),
    problem('date_missing', 'row', 9, 'skipped'),
    problem('document_in_open_year', 'voucher', 4, 'skipped'),
    problem('bank_mapping_missing', 'resource', 1, 'flagged'),
    problem('field_truncated', 'contact', 3, 'flagged'),
    problem('position_empty', 'position', 1, 'info'),
    problem('estimate_combination_unmapped', 'estimate', 2, 'flagged'),
    problem('payment_in_open_year', 'payment', 5, 'skipped'),
  ];

  it('puts what a person can still change into the group "todo", the rest by disposition, rows by count', () => {
    const groups = groupProblems(problems, true);
    expect(groups.map((group) => group.key)).toEqual(['todo', 'skipped', 'flagged', 'info']);
    expect(groups[0]?.rows.map((row) => [row.reason, row.step])).toEqual([
      ['document_in_open_year', 'accounts'],
      ['estimate_combination_unmapped', 'invoices'],
      ['bank_mapping_missing', 'bank'],
    ]);
    expect(groups[1]?.rows.map((row) => row.reason)).toEqual(['date_missing', 'payment_in_open_year', 'currency_foreign']);
    expect(groups[2]?.rows.map((row) => row.reason)).toEqual(['field_truncated']);
  });

  it('offers the single documents only where a voucher or an invoice stays behind', () => {
    expect(groupProblems(problems, true).find((group) => group.key === 'skipped')?.hasDocuments).toBe(true);
    expect(groupProblems([problem('date_missing', 'row', 9, 'skipped')], true).find((group) => group.key === 'skipped')?.hasDocuments).toBe(false);
  });

  it('has no group "todo" in a finished run and leaves out empty groups', () => {
    const groups = groupProblems(problems, false);
    expect(groups.map((group) => group.key)).toEqual(['skipped', 'flagged', 'info']);
    expect(groups[0]?.rows.map((row) => row.reason)).toContain('document_in_open_year');
    expect(groupProblems([], true)).toEqual([]);
  });
});
