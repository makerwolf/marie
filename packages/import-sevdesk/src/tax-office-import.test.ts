/**
 * Payments to the tax office in the import: closed years stay as booked and the report says where the old system counted them differently from
 * the tax profile; bank transactions that look like the tax account without a voucher on a VAT payment account are listed; the mapping target
 * `tax_office_vat` is proposed for the account "bezahlte Umsatzsteuer" and checked like `not_an_expense`. The booking of open years is in
 * `runner-open.test.ts` (it needs the command layer). Synthetic data only.
 */
import { describe, expect, it } from 'vitest';
import { accountCombinations, buildAccountMappingTemplate, parseAccountMapping, proposedTarget, AccountMappingError, type OpenYearCountry, type OpenYearTaxCode } from './account-mapping.js';
import { fillAccountMapping, type FillAccountMappingResult } from './account-mapping-fill.js';
import { buildPlan, type ImportPlan, type PlanOptions } from './plan.js';
import { buildReport, formatReport } from './report.js';
import { ExportBuilder, fileChecksOf, openYearExport, toExportData, type SyntheticExport } from './testing.js';
import { closedYearVatDeviations, type TreatmentSpan } from './vat-payment.js';

const OPTIONS: PlanOptions = { cutover: '2026-01-01', closedThroughYear: 2025, today: '2026-11-26' };
const pdf = new TextEncoder().encode('%PDF-1.7 small');

function planOf(exported: SyntheticExport, options: Partial<PlanOptions> = {}): ImportPlan {
  return buildPlan(toExportData(exported), fileChecksOf(exported), { ...OPTIONS, ...options });
}

/** Closed years 2024 (a payment of 500.00 to the tax office, an expense in the old system) and 2025 (a refund of 300.00, income in the old system). */
function closedYears(accountName = 'Bezahlte Umsatzsteuer', accountNumber = '3500'): SyntheticExport {
  const b = new ExportBuilder();
  b.accountingType(101, 'Zzyzx Papier', '6000').accountingType(104, accountName, accountNumber);
  b.checkAccount(201, 'Fixture Bank Alpha');
  b.transaction(301, 201, '2024-03-10', { amount: -50000, payee: 'Finanzamt Zzyzx' });
  b.voucher({ id: 1, date: '2024-03-01', positions: [{ account: 104, rate: 0, net: 50000 }], file: pdf });
  b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 50000, date: '2024-03-10' });
  b.transaction(302, 201, '2025-05-12', { amount: 30000, payee: 'Finanzamt Zzyzx' });
  b.voucher({ id: 2, date: '2025-05-10', direction: 'D', positions: [{ account: 104, rate: 0, net: 30000 }], file: pdf });
  b.link({ object: 'Voucher', documentId: 2, transaction: 302, amount: 30000, date: '2025-05-12' });
  // an ordinary voucher on another account: never counted
  b.transaction(303, 201, '2024-04-10', { amount: -1200 });
  b.voucher({ id: 3, date: '2024-04-01', positions: [{ account: 101, rate: 20, net: 1000 }], file: pdf });
  b.link({ object: 'Voucher', documentId: 3, transaction: 303, amount: 1200, date: '2024-04-10' });
  return b.build();
}

const net = (validFrom: string, validTo: string | null = null): TreatmentSpan => ({ validFrom, validTo, profitVatTreatment: 'net' });
const gross = (validFrom: string, validTo: string | null = null): TreatmentSpan => ({ validFrom, validTo, profitVatTreatment: 'gross' });
const count = (plan: { problems: ReadonlyArray<{ reason: string; kind: string; count: number }> }, reason: string): number => plan.problems.filter((problem) => problem.reason === reason).reduce((sum, problem) => sum + problem.count, 0);

describe('closed years with payments to the tax office', () => {
  const plan = planOf(closedYears());

  it('are imported as booked: the 3500 lines are on an archived expense or income account of the old system, and the plan sums them per year', () => {
    expect(plan.closedVatPayments).toEqual([
      { year: 2024, expense: 50000, income: 0 },
      { year: 2025, expense: 0, income: 30000 },
    ]);
    const lines = plan.entries.flatMap((entry) => entry.lines).filter((line) => line.accountRef.kind === 'booking_account' && line.accountRef.id.startsWith('104:'));
    expect(lines.map((line) => [line.accountRef.id, line.amount])).toEqual([['104:expense', 50000], ['104:income', -30000]]);
  });

  it('are listed as a deviation where the tax profile of the year is net, with year, kind and amount, and never corrected', () => {
    const before = JSON.stringify(plan.entries);
    const report = buildReport(plan, 'dry_run', undefined, [], [], [net('2024-01-01')]);
    expect(report.planned.taxOffice?.closedYearDeviations).toEqual([
      { year: 2024, kind: 'expense', amount: 50000 },
      { year: 2025, kind: 'income', amount: 30000 },
    ]);
    expect(count(report, 'closed_year_vat_payment_as_expense')).toBe(2);
    expect(JSON.stringify(plan.entries)).toBe(before);
    const text = formatReport(report);
    expect(text).toContain('closed year 2024: the old system counted 500.00 paid to the tax office as expense');
    expect(text).toContain('closed year 2025: the old system counted 300.00 paid from the tax office as income');
    expect(text).toContain('ask a tax advisor; not corrected by the import');
  });

  it('are no deviation under the gross treatment, and none where no treatment is known (no profile for that year)', () => {
    expect(buildReport(plan, 'dry_run', undefined, [], [], [gross('2024-01-01')]).planned.taxOffice?.closedYearDeviations ?? []).toEqual([]);
    expect(buildReport(plan, 'dry_run').planned.taxOffice?.closedYearDeviations ?? []).toEqual([]);
    // the profile starts in 2025: only 2025 is known
    expect(closedYearVatDeviations(plan, [net('2025-01-01')])).toEqual([{ year: 2025, kind: 'income', amount: 30000 }]);
    // a period that ended before the end of the year does not decide it
    expect(closedYearVatDeviations(plan, [net('2024-01-01', '2024-07-01'), gross('2024-07-01')])).toEqual([]);
    expect(count(buildReport(plan, 'dry_run', undefined, [], [], [gross('2024-01-01')]), 'closed_year_vat_payment_as_expense')).toBe(0);
  });

  it('are not counted for an account that is no VAT payment account', () => {
    expect(planOf(closedYears('Büromaterial', '6100')).closedVatPayments).toEqual([]);
  });

  it('are found by the number 3500 as well as by the name', () => {
    expect(planOf(closedYears('Irgendein Konto', '3500')).closedVatPayments).toHaveLength(2);
    expect(planOf(closedYears('Bezahlte Umsatzsteuer', '9999')).closedVatPayments).toHaveLength(2);
  });
});

describe('bank transactions that probably belong to the tax account', () => {
  const exported = (): SyntheticExport => {
    const b = new ExportBuilder();
    b.accountingType(101, 'Zzyzx Papier', '6000').accountingType(104, 'Bezahlte Umsatzsteuer', '3500');
    b.checkAccount(201, 'Fixture Bank Alpha');
    // a payee that is a Finanzamt, without a voucher
    b.transaction(301, 201, '2024-03-10', { amount: -20000, payee: 'Finanzamt Zzyzx' });
    // the IBAN of the tax offices, another payee name
    b.transaction(302, 201, '2025-06-02', { amount: 15000, payee: 'Zzyzx Behoerde', iban: 'AT21 0100 0000 0550 4001' });
    // a Finanzamt payment that has a voucher on 3500: not listed
    b.transaction(303, 201, '2025-07-02', { amount: -5000, payee: 'Finanzamt Zzyzx' });
    b.voucher({ id: 1, date: '2025-07-01', positions: [{ account: 104, rate: 0, net: 5000 }], file: pdf });
    b.link({ object: 'Voucher', documentId: 1, transaction: 303, amount: 5000, date: '2025-07-02' });
    // a Finanzamt payment linked to an ordinary voucher: listed
    b.transaction(304, 201, '2025-08-02', { amount: -1200, payee: 'FINANZAMT Zzyzx' });
    b.voucher({ id: 2, date: '2025-08-01', positions: [{ account: 101, rate: 20, net: 1000 }], file: pdf });
    b.link({ object: 'Voucher', documentId: 2, transaction: 304, amount: 1200, date: '2025-08-02' });
    // somebody else, a transaction on or after the cut-over date: not listed
    b.transaction(305, 201, '2025-09-02', { amount: -700, payee: 'Quux Beratung' });
    b.transaction(306, 201, '2026-02-02', { amount: -700, payee: 'Finanzamt Zzyzx' });
    return b.build();
  };

  it('are listed with date and amount, flagged probably_tax_account, and only those without a voucher on a VAT payment account', () => {
    const plan = planOf(exported());
    expect(plan.probablyTaxAccount).toEqual([
      { year: 2024, date: '2024-03-10', amount: -20000 },
      { year: 2025, date: '2025-06-02', amount: 15000 },
      { year: 2025, date: '2025-08-02', amount: -1200 },
    ]);
    const report = buildReport(plan, 'dry_run');
    expect(count(report, 'probably_tax_account')).toBe(3);
    expect(report.planned.taxOffice?.probablyTaxAccount).toEqual([
      { date: '2024-03-10', amount: -20000 },
      { date: '2025-06-02', amount: 15000 },
      { date: '2025-08-02', amount: -1200 },
    ]);
    const text = formatReport(report);
    expect(text).toContain('probably the tax account, please check: 2024-03-10, -200.00');
    expect(text).toContain('probably the tax account, please check: 2025-06-02, 150.00');
    // no payee name, IBAN or account name reaches the report
    for (const secret of ['Finanzamt', 'FINANZAMT', 'Zzyzx', 'AT21 0100', 'AT210100', 'Fixture Bank']) expect(text, secret).not.toContain(secret);
    expect(JSON.stringify(report)).not.toMatch(/Finanzamt|Zzyzx|AT21/iu);
  });

  it('say nothing when there is nothing to say', () => {
    const plan = planOf(openYearExport());
    expect(plan.probablyTaxAccount).toEqual([]);
    expect(buildReport(plan, 'dry_run').planned.taxOffice).toBeUndefined();
    expect(formatReport(buildReport(plan, 'dry_run'))).not.toContain('tax office');
  });
});

describe('the account mapping target tax_office_vat', () => {
  const OPEN: PlanOptions = { cutover: '2026-11-30', closedThroughYear: 2025, today: '2026-11-29' };
  const code = (key: string, over: Partial<OpenYearTaxCode> = {}): OpenYearTaxCode => ({ key, direction: 'both', rateBp: 2000, reverseCharge: false, inputDeductible: true, validFrom: '2025-01-01', validUntil: null, label: null, ...over });
  const country: OpenYearCountry = {
    knowledgeFrom: '2025-01-01',
    knowledgeUntil: '2026-12-31',
    taxCodes: () => [code('XX:std'), code('XX:red', { rateBp: 1000 }), code('XX:zero', { rateBp: 0 })],
    expenseCategories: () => [{ key: 'XX:office', label: 'Office' }],
    incomeCategories: () => [{ key: 'XX:sales', label: 'Sales' }],
    rateDate: (input) => input.supplyDate ?? input.paymentDate,
  };
  const exported = openYearExport((b) => {
    b.accountingType(104, 'Bezahlte Umsatzsteuer', '3500');
    b.transaction(401, 201, '2026-02-15', { amount: -50000 });
    b.voucher({ id: 7401, date: '2026-02-15', positions: [{ account: 104, rate: 0, net: 50000 }], file: null });
    b.link({ object: 'Voucher', documentId: 7401, transaction: 401, amount: 50000, date: '2026-02-15' });
  });
  const plan = buildPlan(toExportData(exported), fileChecksOf(exported), OPEN);
  const combinations = accountCombinations(plan, country);
  const options = { until: plan.cutover, closedThroughYear: plan.closedThroughYear };
  type Row = Record<string, unknown>;
  const template = (): { combinations: Row[] } & Record<string, unknown> => JSON.parse(JSON.stringify(buildAccountMappingTemplate(plan, country)));
  const taxRow = (file: { combinations: Row[] }): Row => file.combinations.find((row) => row['accountId'] === '104') as Row;

  it('is proposed for the account "bezahlte Umsatzsteuer" or the number 3500, and for no other', () => {
    const proposals = combinations.map((combination) => [combination.accountId, proposedTarget(combination)]);
    expect(proposals).toEqual([['101', 'receipt'], ['101', 'receipt'], ['103', 'receipt'], ['104', 'tax_office_vat'], ['102', 'receipt']]);
    expect(proposedTarget({ accountName: null, accountNumber: '3500' })).toBe('tax_office_vat');
    // the template file does not decide for the person
    expect(taxRow(template())['target']).toBe('receipt');
  });

  it('is accepted with no category and no tax code, and refused with one', () => {
    const file = template();
    for (const row of file.combinations) {
      row['category'] = row['direction'] === 'income' ? 'XX:sales' : 'XX:office';
      row['taxCodeKey'] = row['ratePercent'] === 20 ? 'XX:std' : row['ratePercent'] === 10 ? 'XX:red' : 'XX:zero';
    }
    Object.assign(taxRow(file), { target: 'tax_office_vat', category: null, taxCodeKey: null });
    const mapping = parseAccountMapping(file, combinations, country, options);
    expect(mapping.taxOfficeVat?.size).toBe(1);
    expect(mapping.targets.size).toBe(4);

    taxRow(file)['category'] = 'XX:office';
    expect(() => parseAccountMapping(file, combinations, country, options)).toThrow(AccountMappingError);
    try {
      parseAccountMapping(file, combinations, country, options);
    } catch (error) {
      expect((error as AccountMappingError).problems).toEqual([{ code: 'account_mapping_target_conflict', count: 1 }]);
    }
    taxRow(file)['category'] = null;
    taxRow(file)['target'] = 'something_else';
    expect(() => parseAccountMapping(file, combinations, country, options)).toThrow(AccountMappingError);
  });

  it('is what Enter takes in the fill-in dialogue for that account, and nothing else is decided for the person', async () => {
    const lines: string[] = [];
    const saves: Array<{ combinations: Row[] }> = [];
    const answers = ['s', 's', 's', ''];
    let next = 0;
    const result: FillAccountMappingResult = await fillAccountMapping(template(), combinations, country, options, {
      ask: async () => answers[next++] ?? null,
      print: (line) => lines.push(line),
      save: async (saved) => void saves.push(JSON.parse(JSON.stringify(saved)) as { combinations: Row[] }),
    });
    expect(result).toMatchObject({ status: 'done', total: 5, decided: 1, undecided: 4 });
    const last = saves[saves.length - 1] as { combinations: Row[] };
    expect(taxRow(last)).toMatchObject({ target: 'tax_office_vat', category: null, taxCodeKey: null });
    expect(last.combinations.filter((row) => row['accountId'] !== '104').every((row) => row['target'] === 'receipt' && row['category'] === null)).toBe(true);
    expect(lines.join('\n')).toContain('looks like VAT paid to or refunded by the tax office');
  });

  it('private and income_tax can be chosen with p and i, with no category and no tax code', async () => {
    const saves: Array<{ combinations: Row[] }> = [];
    const answers = ['p', 'i', 'q'];
    let next = 0;
    await fillAccountMapping(template(), combinations, country, options, {
      ask: async () => answers[next++] ?? null,
      print: () => undefined,
      save: async (saved) => void saves.push(JSON.parse(JSON.stringify(saved)) as { combinations: Row[] }),
    });
    const last = saves[saves.length - 1] as { combinations: Row[] };
    expect(last.combinations[0]).toMatchObject({ target: 'private', category: null, taxCodeKey: null });
    expect(last.combinations[1]).toMatchObject({ target: 'income_tax', category: null, taxCodeKey: null });
    const file = template();
    Object.assign(file.combinations[0] as Row, { target: 'private' });
    expect(() => parseAccountMapping(file, combinations, country, options)).toThrow(AccountMappingError);
  });

  it('can be chosen with t on any row', async () => {
    const saves: Array<{ combinations: Row[] }> = [];
    const answers = ['t', 'q'];
    let next = 0;
    await fillAccountMapping(template(), combinations, country, options, {
      ask: async () => answers[next++] ?? null,
      print: () => undefined,
      save: async (saved) => void saves.push(JSON.parse(JSON.stringify(saved)) as { combinations: Row[] }),
    });
    expect((saves[saves.length - 1] as { combinations: Row[] }).combinations[0]).toMatchObject({ accountId: '101', target: 'tax_office_vat', category: null, taxCodeKey: null });
  });
});
