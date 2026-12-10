import { describe, expect, it } from 'vitest';
import { buildPlan, refKey, type ImportPlan } from './plan.js';
import { buildTotals, formatMajor, totalsRowCount, totalsToCsv, totalsToJson } from './totals.js';
import { ExportBuilder, fileChecksOf, syntheticExport, toExportData, type SyntheticExport } from './testing.js';

const planOf = (exported: SyntheticExport): ImportPlan => buildPlan(toExportData(exported), fileChecksOf(exported), { cutover: '2026-01-01', closedThroughYear: 2025, today: '2026-11-26' });
const RUN = new Date('2026-11-26T10:00:00Z');

describe('reconciliation totals', () => {
  const plan = planOf(syntheticExport());
  const totals = buildTotals(plan, RUN);
  const year = (y: number) => totals.years.find((row) => row.year === y);

  it('formats minor units as major units with two decimals', () => {
    expect([0, 5, 100, 123456, -250, -5].map(formatMajor)).toEqual(['0.00', '0.05', '1.00', '1234.56', '-2.50', '-0.05']);
  });

  it('adds up the way the invented documents were made (hand-computed)', () => {
    expect(year(2023)).toEqual({ year: 2023, revenueNet: '0.00', expensesNet: '50.00', outputTax: '0.00', inputTax: '10.00', entries: 1 });
    // 5001: 100.00; 5002 (two payments): 41.67 + 40.00; 5003: 20.00 + 10.00; 5004: 99.00
    expect(year(2024)).toEqual({ year: 2024, revenueNet: '0.00', expensesNet: '310.67', outputTax: '0.00', inputTax: '57.43', entries: 5 });
    // 5007 revenue voucher 500.00 and invoice 1000.00; four vouchers of 10.00 paid in July; 5017 (10.00 net, overpaid, imported with its payment up to its gross); 5020 paid half in 2025 (5.00 net)
    expect(year(2025)).toEqual({ year: 2025, revenueNet: '1500.00', expensesNet: '55.00', outputTax: '300.00', inputTax: '11.00', entries: 8 });
    expect(totals.years.map((row) => row.year)).toEqual([2023, 2024, 2025]);
  });

  it('equals an independent summation over the lines of the plan, by the kind of account', () => {
    for (const row of totals.years) {
      const lines = plan.entries.filter((entry) => entry.entryDate.startsWith(String(row.year))).flatMap((entry) => entry.lines);
      const kindOf = (line: (typeof lines)[number]) => plan.accounts.find((account) => refKey(account.ref) === refKey(line.accountRef))?.accountKind;
      const sum = (pick: (line: (typeof lines)[number]) => boolean, sign: number) => lines.filter(pick).reduce((total, line) => total + sign * line.amount, 0);
      expect(row.revenueNet).toBe(formatMajor(sum((line) => line.tax !== undefined && kindOf(line) === 'income', -1)));
      expect(row.expensesNet).toBe(formatMajor(sum((line) => line.tax !== undefined && kindOf(line) === 'expense', 1)));
      expect(row.outputTax).toBe(formatMajor(sum((line) => kindOf(line) === 'liability', -1)));
      expect(row.inputTax).toBe(formatMajor(sum((line) => line.accountRef.id === 'vat_input', 1)));
      // the bank side is the gross of the revenue minus the gross of the expenses
      const bank = sum((line) => line.accountRef.kind === 'check_account' || line.accountRef.id === 'payment_unknown', 1);
      expect(bank).toBe(-Math.round((Number(row.expensesNet) + Number(row.inputTax)) * 100) + Math.round((Number(row.revenueNet) + Number(row.outputTax)) * 100));
    }
  });

  it('splits by rate and by account, with the number and name the source gave', () => {
    expect(totals.byRate.filter((row) => row.year === 2024 && row.direction === 'expense').map((row) => [row.ratePercent, row.net, row.tax, row.lines])).toEqual([
      ['10.00', '40.00', '4.00', 2],
      ['13.00', '10.00', '1.30', 1],
      ['20.00', '260.67', '52.13', 5],
    ]);
    const rateNetTotal = totals.byRate.filter((row) => row.year === 2024).reduce((sum, row) => sum + Math.round(Number(row.net) * 100), 0);
    expect(rateNetTotal).toBe(31067);
    const papier = totals.byAccount.find((row) => row.year === 2024 && row.accountName === 'Zzyzx Papier');
    expect(papier).toMatchObject({ accountNumber: '6000', direction: 'expense' });
    expect(totals.byAccount.find((row) => row.year === 2025 && row.direction === 'revenue' && row.accountNumber === '4000')).toMatchObject({ net: '500.00', tax: '100.00', lines: 1 });
    for (const y of [2023, 2024, 2025]) {
      const accountNet = totals.byAccount.filter((row) => row.year === y).reduce((sum, row) => sum + Math.round(Number(row.net) * 100), 0);
      const yearRow = year(y);
      expect(accountNet).toBe(Math.round(Number(yearRow?.revenueNet) * 100) + Math.round(Number(yearRow?.expensesNet) * 100));
    }
  });

  it('says what is not in the sums, with an amount only where it is known for every record', () => {
    const row = (y: number | null, reason: string) => totals.notInSums.find((item) => item.year === y && item.reason === reason);
    expect(row(2024, 'document_open_at_boundary')).toMatchObject({ kind: 'voucher', count: 1, amount: '12.00' }); // 5005, unpaid
    expect(totals.notInSums.filter((item) => item.year === 2025 && item.reason === 'document_open_at_boundary').map((item) => [item.kind, item.count, item.amount]).sort()).toEqual([
      ['invoice', 1, '12.00'], // 6002, unpaid
      ['voucher', 1, '12.00'], // 5013 paid after the cut-over
    ]);
    expect(row(2026, 'payment_after_cutover')).toMatchObject({ count: 1, amount: '6.00' }); // the second half of 5020
    expect(row(2025, 'payment_exceeds_document')).toBeUndefined(); // 5017: imported up to its gross, so it is no longer left out of the sums
    expect(row(2025, 'currency_foreign')).toMatchObject({ count: 1, amount: '' });
    expect(row(2026, 'document_after_cutover')).toMatchObject({ count: 1, amount: '12.00' });
    // flagged and informational codes are not "missing from the sums"
    expect(totals.notInSums.some((item) => item.reason === 'payment_without_link' || item.reason === 'file_content_shared')).toBe(false);
  });

  it('puts a partial payment in the year of each payment', () => {
    const b = new ExportBuilder();
    b.accountingType(101, 'Zzyzx Papier', '6000').checkAccount(201, 'Fixture Bank Alpha').transaction(301, 201, '2024-12-20').transaction(302, 201, '2025-01-05');
    b.voucher({ id: 1, date: '2024-12-01', positions: [{ account: 101, rate: 20, net: 1000 }] });
    b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 600, date: '2024-12-20' });
    b.link({ object: 'Voucher', documentId: 1, transaction: 302, amount: 600, date: '2025-01-05' });
    const split = buildTotals(planOf(b.build()), RUN);
    expect(split.years).toEqual([
      { year: 2024, revenueNet: '0.00', expensesNet: '5.00', outputTax: '0.00', inputTax: '1.00', entries: 1 },
      { year: 2025, revenueNet: '0.00', expensesNet: '5.00', outputTax: '0.00', inputTax: '1.00', entries: 1 },
    ]);
  });

  it('writes the header and a CSV for a German-locale spreadsheet, and the same content as JSON', () => {
    const csv = totalsToCsv(totals);
    expect(csv.startsWith('﻿# header\r\n')).toBe(true);
    expect(csv).toContain('source_system;sevdesk');
    expect(csv).toContain('cutover;2026-01-01');
    expect(csv).toContain('missing_currency_assumed_as_base_currency;no');
    expect(csv).toContain('run_at;2026-11-26T10:00:00.000Z');
    expect(csv).toContain('not figures of a filed return');
    expect(csv).toContain('2024;0,00;310,67;0,00;57,43;5');
    expect(csv).toContain('# by_rate');
    expect(csv).toContain('# by_account');
    expect(csv).toContain('2024;document_open_at_boundary;voucher;1;12,00');
    expect(csv).toContain('closed_through_year;2025');
    expect(csv).toContain('2025;currency_foreign;voucher;1;\r\n');
    expect(JSON.parse(totalsToJson(totals))).toEqual(JSON.parse(JSON.stringify(totals)));
    expect(totalsRowCount(totals)).toBe(totals.years.length + totals.byRate.length + totals.byAccount.length + totals.notInSums.length);
  });

  it('flags missing currencies taken as the base currency, and quotes cells that need it', () => {
    const b = new ExportBuilder();
    b.accountingType(101, '=SUM(A1); "x"', '6000');
    b.voucher({ id: 1, date: '2024-12-01', currency: null, payDate: '2024-12-02', positions: [{ account: 101, rate: 20, net: 1000 }] });
    const plan = buildPlan(toExportData(b.build()), fileChecksOf(b.build()), { cutover: '2026-01-01', closedThroughYear: 2025, today: '2026-11-26', assumeBaseCurrencyWhenMissing: true });
    const csv = totalsToCsv(buildTotals(plan, RUN));
    expect(csv).toContain('missing_currency_assumed_as_base_currency;yes');
    expect(csv).toContain('"\'=SUM(A1); ""x"""');
  });
});
