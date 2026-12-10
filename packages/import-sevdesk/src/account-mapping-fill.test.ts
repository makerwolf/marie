/**
 * The dialogue that fills in the account mapping (spike notes 0017, "Account mapping"): scripted answers against a toy country and
 * the synthetic export of `account-mapping.test.ts`. No terminal, no file: `ask`, `print` and `save` are injected.
 */
import { describe, expect, it } from 'vitest';
import { accountCombinations, buildAccountMappingTemplate, parseAccountMapping, type OpenYearCountry, type OpenYearTaxCode } from './account-mapping.js';
import { categoriesFor, fillAccountMapping, formatFillResult, type FillAccountMappingResult } from './account-mapping-fill.js';
import { buildPlan, type ImportPlan, type PlanOptions } from './plan.js';
import type { StandardAccountEntry } from './standard-accounts.js';
import { fileChecksOf, openYearExport, toExportData } from './testing.js';

const OPTIONS: PlanOptions = { cutover: '2026-11-30', closedThroughYear: 2025, today: '2026-11-29' };
const code = (key: string, over: Partial<OpenYearTaxCode> = {}): OpenYearTaxCode => ({ key, direction: 'both', rateBp: 2000, reverseCharge: false, inputDeductible: true, validFrom: '2025-01-01', validUntil: null, label: null, ...over });
const country: OpenYearCountry = {
  knowledgeFrom: '2025-01-01',
  knowledgeUntil: '2026-12-31',
  taxCodes: (on) =>
    [
      code('XX:std', { label: 'Standard' }),
      code('XX:red', { rateBp: 1000, label: 'Reduced' }),
      code('XX:zero', { rateBp: 0 }),
      code('XX:out', { direction: 'output' }),
      code('XX:norate', { rateBp: null }),
      code('XX:rc', { reverseCharge: true, label: 'Reverse charge' }),
      code('XX:late', { validFrom: '2026-06-01' }),
    ].filter((c) => c.validFrom <= on && (c.validUntil === null || on <= c.validUntil)),
  expenseCategories: () => [
    { key: 'XX:office', label: 'Office' },
    { key: 'XX:travel', label: 'Travel' },
    { key: 'XX:telephone', label: 'Telephone' },
    { key: 'XX:training', label: 'Training' },
  ],
  incomeCategories: () => [{ key: 'XX:sales', label: 'Sales' }],
  rateDate: (input) => input.supplyDate ?? input.paymentDate,
};
// the expense vouchers only: the tests below count the rows; the revenue voucher has its own tests at the end
const plan: ImportPlan = buildPlan(toExportData(openYearExport(undefined, { revenue: false })), fileChecksOf(openYearExport(undefined, { revenue: false })), OPTIONS);
const combinations = accountCombinations(plan, country);
const options = { until: plan.cutover, closedThroughYear: plan.closedThroughYear };
type Row = Record<string, unknown>;
type FileShape = { combinations: Row[] } & Record<string, unknown>;
const template = (): FileShape => JSON.parse(JSON.stringify(buildAccountMappingTemplate(plan, country))) as FileShape;

interface Run {
  readonly result: FillAccountMappingResult;
  readonly lines: string[];
  readonly prompts: string[];
  readonly saves: FileShape[];
}
/** Runs the dialogue with scripted answers; the input ends after the last answer (as if the person closed the terminal). */
async function run(file: unknown, answers: readonly string[], extra: { combinations?: typeof combinations; standardTable?: readonly StandardAccountEntry[] } = {}): Promise<Run> {
  const lines: string[] = [];
  const prompts: string[] = [];
  const saves: FileShape[] = [];
  let next = 0;
  const result = await fillAccountMapping(file, extra.combinations ?? combinations, country, { ...options, ...(extra.standardTable !== undefined && { standardTable: extra.standardTable }) }, {
    ask: async (prompt) => {
      prompts.push(prompt);
      return answers[next++] ?? null;
    },
    print: (line) => lines.push(line),
    save: async (saved) => void saves.push(JSON.parse(JSON.stringify(saved)) as FileShape),
  });
  return { result, lines, prompts, saves };
}
const last = (saves: FileShape[]): FileShape => saves[saves.length - 1] as FileShape;
const first = (saves: FileShape[]): FileShape => saves[0] as FileShape;
const decision = (file: FileShape, index: number): [unknown, unknown] => [file.combinations[index]?.['category'], file.combinations[index]?.['taxCodeKey']];
const decidedCount = (file: FileShape): number => file.combinations.filter((row) => row['category'] !== null).length;

describe('the combinations of the synthetic export', () => {
  it('are the three the tests below rely on', () => {
    expect(combinations.map((c) => [c.accountId, c.taxSetId, c.rateBp])).toEqual([
      ['101', null, 0],
      ['101', null, 2000],
      ['103', '55', 1000],
    ]);
  });
});

describe('categories offered for a combination', () => {
  it('keep the examples text of the country (and none where it has none)', () => {
    const withExamples: OpenYearCountry = {
      ...country,
      expenseCategories: () => [
        { key: 'XX:office', label: 'Office', examples: 'e.g. paper, pens' },
        { key: 'XX:travel', label: 'Travel' },
      ],
    };
    const offered = categoriesFor(withExamples, combinations[0] as (typeof combinations)[number]);
    expect(offered).toEqual([
      { key: 'XX:office', label: 'Office', examples: 'e.g. paper, pens' },
      { key: 'XX:travel', label: 'Travel' },
    ]);
  });
});

describe('filling in the account mapping', () => {
  it('asks for every row, saves after every decided row, and ends with a file that parseAccountMapping accepts', async () => {
    // row 1: category 1 (office), tax code 1; row 2: Enter takes the category of the same account, the tax code by key; row 3: travel by text, the only code by Enter
    const { result, saves, lines } = await run(template(), ['1', '1', '', 'xx:std', 'trav', '']);
    expect(result).toMatchObject({ status: 'done', total: 3, decided: 3, undecided: 0, valid: true, problems: [] });
    // once at the start, then after each of the three rows
    expect(saves.map(decidedCount)).toEqual([0, 1, 2, 3]);
    const final = last(saves);
    expect(final['help']).toEqual(template()['help']);
    expect(final.combinations[0]).toMatchObject({ accountId: '101', accountName: 'Zzyzx Papier' });
    expect(decision(final, 0)).toEqual(['XX:office', 'XX:zero']);
    expect(decision(final, 1)).toEqual(['XX:office', 'XX:std']);
    expect(decision(final, 2)).toEqual(['XX:travel', 'XX:red']);
    expect(() => parseAccountMapping(final, combinations, country, options)).not.toThrow();
    expect(lines.join('\n')).toContain('3 of 3 rows to decide.');
    expect(formatFillResult(result as Extract<FillAccountMappingResult, { status: 'done' }>)).toBe('Account mapping: 3 of 3 decided, 0 undecided; the file passes the check.');
  });

  it('shows position, account, tax type, tax set, rate, number of positions and dates', async () => {
    const { lines } = await run(template(), ['1', '1', '1', '1', 'q']);
    const text = lines.join('\n');
    expect(text).toContain('Row 1 of 3 (undecided)');
    expect(text).toContain('Account 6000 Zzyzx Papier');
    expect(text).toContain('Tax type custom, rate 0 %');
    expect(text).toContain('Tax type custom, tax set 55, rate 10 %');
    expect(text).toMatch(/1 position, 2026-05-21 to 2026-05-21/);
    expect(text).toMatch(/\d+ positions, 2025-12-20 to 2026-07-20/);
  });

  it('keeps the rows decided earlier and asks only for the others (resume)', async () => {
    const first = await run(template(), ['1', '1', 'q']);
    expect(first.result).toMatchObject({ status: 'done', decided: 1, undecided: 2, valid: false });
    const second = await run(last(first.saves), ['1', '1', '1', '1', '1']);
    const text = second.lines.join('\n');
    expect(text).toContain('2 of 3 rows to decide');
    expect(text).not.toContain('Row 1 of 3');
    expect(decision(last(second.saves), 0)).toEqual(['XX:office', 'XX:zero']);
    expect(second.result).toMatchObject({ status: 'done', decided: 3, undecided: 0, valid: true });
  });

  it('skips a row (it stays undecided), goes back to change the previous one, and saves and quits', async () => {
    // row 1 decided; row 2: skip; row 3: "b" returns to row 2, which is decided with travel; row 3 is asked again and "q" ends it
    const { result, saves, lines } = await run(template(), ['1', '1', 's', 'b', '2', 'XX:std', 'q']);
    expect(result).toMatchObject({ status: 'done', decided: 2, undecided: 1, valid: false });
    expect(decision(last(saves), 1)).toEqual(['XX:travel', 'XX:std']);
    expect(decision(last(saves), 2)).toEqual([null, null]);
    expect(lines.filter((line) => line.startsWith('Row 2 of 3'))).toHaveLength(2);
  });

  it('changes a row decided a moment ago when going back to it', async () => {
    const { saves } = await run(template(), ['1', '1', '1', '1', 'b', '3', '', 'q']);
    // rows 1 and 2 decided, "b" at the category of row 3 returns to row 2: category 3 (telephone), its tax code by default (office is not asked again)
    expect(decision(last(saves), 1)).toEqual(['XX:telephone', 'XX:std']);
  });

  it('answers "b" on the first row with a note and asks again', async () => {
    const { lines, result } = await run(template(), ['b', 'q']);
    expect(lines.join('\n')).toContain('This is the first row to decide.');
    expect(result).toMatchObject({ status: 'done', decided: 0, undecided: 3, valid: false });
  });

  it('quits on the end of the input, with everything decided so far saved', async () => {
    const { result, saves } = await run(template(), ['1', '1']);
    expect(result).toMatchObject({ status: 'done', decided: 1, undecided: 2 });
    expect(decision(last(saves), 0)[0]).toBe('XX:office');
  });

  it('offers only the tax codes that would pass the check, and marks a reverse-charge code', async () => {
    // row 1: source 0 % without tax: the zero code, the code without a rate, the reverse-charge code; nothing of another rate, no output code
    const first = (await run(template(), ['1', 'q'])).lines.join('\n');
    expect(first).toMatch(/1\. XX:zero\s+0 %/);
    expect(first).toMatch(/2\. XX:norate\s+no rate/);
    expect(first).toMatch(/3\. XX:rc\s+20 %\s+Reverse charge\s+\[reverse charge\]/);
    expect(first).not.toMatch(/XX:std|XX:red|XX:out|XX:late/);
    // row 3: 10 % only the reduced code
    const third = (await run(template(), ['1', '1', '1', '1', '1', 'q'])).lines.join('\n').split('Row 3 of 3')[1] as string;
    expect(third).toMatch(/1\. XX:red\s+10 %\s+Reduced/);
    expect(third).not.toMatch(/XX:std|XX:zero|XX:rc|XX:out|XX:norate/);
    // row 2: a code that is valid only from June is not offered, the others of 20 % are
    const second = (await run(template(), ['1', '1', '1', 'q'])).lines.join('\n').split('Row 2 of 3')[1] as string;
    expect(second).toMatch(/XX:std/);
    expect(second).not.toContain('XX:late');
  });

  it('takes the single fitting code with Enter, and gives no default when several fit', async () => {
    const several = await run(template(), ['1', '', '1']);
    expect(several.lines.join('\n')).toContain('There is no default here');
    expect(several.prompts[1]).toBe('Tax code> ');
    const single = await run(template(), ['1', '1', '1', '1', '1', '']);
    expect(single.prompts.filter((prompt) => prompt === 'Tax code [XX:red]> ')).toHaveLength(1);
    expect(decision(last(single.saves), 2)).toEqual(['XX:office', 'XX:red']);
  });

  it('preselects nothing without another row of the same account, and takes the category of another row of the account otherwise', async () => {
    const { prompts, lines } = await run(template(), ['2', '1', '']);
    expect(prompts[0]).toBe('Category> ');
    expect(prompts[2]).toBe('Category [XX:travel]> ');
    expect(lines.join('\n')).toContain('Enter takes XX:travel: another row of this account has it.');
  });

  it('matches text against keys and labels, case-insensitively, and shows the matches when several fit', async () => {
    const { prompts, lines, saves } = await run(template(), ['tr', '2', '1']);
    expect(lines.join('\n')).toContain('2 entries match: choose one by number.');
    expect(lines.join('\n')).toContain('  2. XX:training Training');
    expect(decision(last(saves), 0)[0]).toBe('XX:training');
    expect(prompts.filter((prompt) => prompt.startsWith('Category'))).toHaveLength(3);
    const none = await run(template(), ['zzz', 'XX:OFFICE', '1']);
    expect(none.lines.join('\n')).toContain('Nothing matches');
    expect(decision(last(none.saves), 0)[0]).toBe('XX:office');
    const number = await run(template(), ['9', '1', '1']);
    expect(number.lines.join('\n')).toContain('There is no number 9: choose 1 to 4.');
  });

  it('shows the commands on "?"', async () => {
    const { lines } = await run(template(), ['?', 'q']);
    expect(lines.filter((line) => line.includes('Commands:'))).toHaveLength(2);
  });

  it('asks again for a decided row that is invalid, with its code, and leaves a valid one alone', async () => {
    const file = template();
    for (const row of file.combinations) {
      row['category'] = row['direction'] === 'income' ? 'XX:sales' : 'XX:office';
      row['taxCodeKey'] = row['ratePercent'] === 20 ? 'XX:std' : row['ratePercent'] === 10 ? 'XX:red' : 'XX:zero';
    }
    file.combinations[1]!['taxCodeKey'] = 'XX:red'; // the rate of the source is 20 %
    file.combinations[2]!['category'] = 'XX:gone';
    const { lines, result, saves } = await run(file, ['', 'XX:std', '1', '']);
    const text = lines.join('\n');
    expect(text).toContain('2 of 3 rows to decide');
    expect(text).toContain('Row 2 of 3 (decided, but invalid: account_mapping_tax_code_rate_mismatch)');
    expect(text).toContain('Row 3 of 3 (decided, but invalid: account_mapping_category_unknown)');
    expect(text).not.toContain('Row 1 of 3');
    expect(result).toMatchObject({ status: 'done', decided: 3, valid: true });
    expect(decision(last(saves), 1)).toEqual(['XX:office', 'XX:std']);
    expect(decision(last(saves), 2)).toEqual(['XX:office', 'XX:red']);
  });

  it('counts an invalid row that is skipped as undecided, and says why the file does not pass', async () => {
    const file = template();
    for (const row of file.combinations) {
      row['category'] = row['direction'] === 'income' ? 'XX:sales' : 'XX:office';
      row['taxCodeKey'] = 'XX:std';
    }
    const { result } = await run(file, ['s', 's']);
    expect(result).toMatchObject({ status: 'done', decided: 1, undecided: 2, valid: false });
    expect((result as unknown as { problems: unknown[] }).problems).toEqual([{ code: 'account_mapping_tax_code_rate_mismatch', count: 2 }]);
  });

  it('adds a combination the file lacks, undecided', async () => {
    const file = template();
    file.combinations.pop();
    const { result, saves } = await run(file, ['q']);
    expect(result).toMatchObject({ status: 'done', decided: 0, undecided: 3 });
    expect(last(saves).combinations).toHaveLength(3);
  });

  it('says so and leaves the row undecided when no tax code fits', async () => {
    const narrow: OpenYearCountry = { ...country, taxCodes: (on) => country.taxCodes(on).filter((c) => c.key === 'XX:std') };
    const lines: string[] = [];
    const result = await fillAccountMapping(template(), accountCombinations(plan, narrow), narrow, options, { ask: async () => null, print: (line) => lines.push(line), save: async () => undefined });
    expect(lines.join('\n')).toContain('No tax code of the country fits this rate on both dates: the row stays undecided.');
    expect(result).toMatchObject({ status: 'done', decided: 0 });
  });

  describe('the command n: not an expense', () => {
    const targetOf = (file: FileShape, index: number): unknown => file.combinations[index]?.['target'];

    it('decides the row without asking for a tax code, writes target not_an_expense with no category and no tax code, and the file passes the check', async () => {
      // row 1: n; row 2: Enter takes "not an expense" (same account); row 3: travel and its only code
      const { result, saves, prompts, lines } = await run(template(), ['n', '', '2', '']);
      expect(result).toMatchObject({ status: 'done', total: 3, decided: 3, undecided: 0, valid: true });
      const final = last(saves);
      expect([0, 1, 2].map((index) => targetOf(final, index))).toEqual(['not_an_expense', 'not_an_expense', 'receipt']);
      expect(decision(final, 0)).toEqual([null, null]);
      expect(decision(final, 1)).toEqual([null, null]);
      expect(decision(final, 2)).toEqual(['XX:travel', 'XX:red']);
      expect(prompts).toEqual(['Category> ', 'Category [not an expense]> ', 'Category> ', 'Tax code [XX:red]> ']);
      expect(lines.join('\n')).toContain('Saved: not an expense (no receipt is made).');
      expect(lines.join('\n')).toContain('n not an expense: no receipt is made');
      expect(() => parseAccountMapping(final, combinations, country, options)).not.toThrow();
    });

    it('changes a receipt row that was decided before to not an expense, and a not-an-expense row back to a receipt', async () => {
      const file = template();
      Object.assign(file.combinations[0]!, { category: 'XX:office', taxCodeKey: 'XX:zero' });
      const first = await run(file, ['b', 'q']);
      // nothing to go back to on the first row; now decide row 2 as an expense, then go back to it and make it a non-expense
      expect(first.result).toMatchObject({ decided: 1 });
      const { saves } = await run(template(), ['1', '1', '1', '1', 'b', 'n', 'q']);
      expect(targetOf(last(saves), 1)).toBe('not_an_expense');
      expect(decision(last(saves), 1)).toEqual([null, null]);
      const back = await run(last(saves), ['q']);
      expect(back.result).toMatchObject({ decided: 2 });
    });

    it('shows a row decided as not an expense correctly when going back to it with b, and keeps it as the default', async () => {
      const { lines, prompts, saves } = await run(template(), ['n', 'n', 'b', '', 'q']);
      const text = lines.join('\n');
      // row 2 is asked, decided as not an expense, then row 3 asks and "b" shows row 2 again: it is decided, not "invalid"
      expect(text).toContain('Row 2 of 3 (undecided)');
      expect(text).toContain('Row 2 of 3 (decided: not an expense)');
      expect(text).not.toContain('decided, but invalid: ');
      expect(prompts).toContain('Category [not an expense]> ');
      expect(targetOf(last(saves), 1)).toBe('not_an_expense');
    });

    it('shows a decided receipt row with its category and tax code when going back to it', async () => {
      const { lines } = await run(template(), ['1', '1', '1', '1', 'b', 'q']);
      expect(lines.join('\n')).toContain('Row 2 of 3 (decided: XX:office, XX:std)');
    });

    it('asks again for a not-an-expense row that also has a category (the conflict), and leaves a clean one alone', async () => {
      const file = template();
      Object.assign(file.combinations[0]!, { target: 'not_an_expense', category: 'XX:office' });
      Object.assign(file.combinations[1]!, { target: 'not_an_expense', category: null, taxCodeKey: null });
      const { lines } = await run(file, ['q']);
      const text = lines.join('\n');
      expect(text).toContain('Row 1 of 3 (decided, but invalid: account_mapping_target_conflict)');
      expect(text).not.toContain('Row 2 of 3');
    });

    it('can be answered when no tax code fits: the row is decided, and s still skips it', async () => {
      const narrow: OpenYearCountry = { ...country, taxCodes: () => [] };
      const saves: FileShape[] = [];
      const lines: string[] = [];
      const answers = ['n', 's', 'q'];
      let next = 0;
      const result = await fillAccountMapping(template(), accountCombinations(plan, narrow), narrow, options, {
        ask: async () => answers[next++] ?? null,
        print: (line) => lines.push(line),
        save: async (saved) => void saves.push(JSON.parse(JSON.stringify(saved)) as FileShape),
      });
      expect(lines.join('\n')).toContain('No tax code of the country fits this rate on both dates: the row stays undecided.');
      expect(targetOf(last(saves), 0)).toBe('not_an_expense');
      expect(result).toMatchObject({ status: 'done', decided: 1, undecided: 2 });
    });
  });

  describe('refuses a file that does not match the run, without asking anything and without saving', () => {
    const refuse = async (file: unknown): Promise<Record<string, number>> => {
      const done = await run(file, ['1']);
      expect(done.prompts).toEqual([]);
      expect(done.saves).toEqual([]);
      if (done.result.status !== 'refused') throw new Error('the file was not refused');
      return Object.fromEntries(done.result.problems.map((problem) => [problem.code, problem.count]));
    };
    it('another until, another closedThrough, another version, an unknown field', async () => {
      expect(await refuse({ ...template(), until: '2026-12-31' })).toEqual({ account_mapping_wrong_until: 1 });
      expect(await refuse({ ...template(), closedThrough: 2024 })).toEqual({ account_mapping_wrong_closed_through: 1 });
      expect(await refuse({ ...template(), version: 3 })).toEqual({ account_mapping_unreadable: 1 });
      expect(await refuse({ ...template(), extra: 1 })).toEqual({ account_mapping_unknown_field: 1 });
      const typo = template();
      typo.combinations[0]!['categroy'] = 'XX:office';
      expect(await refuse(typo)).toEqual({ account_mapping_unknown_field: 1 });
    });
    it('an unknown combination, a duplicate one, something that is no mapping', async () => {
      const unknown = template();
      unknown.combinations[0]!['accountId'] = '999';
      expect(await refuse(unknown)).toEqual({ account_mapping_unknown_combination: 1 });
      const duplicate = template();
      duplicate.combinations.push({ ...(duplicate.combinations[0] as Row) });
      expect(await refuse(duplicate)).toEqual({ account_mapping_duplicate_combination: 1 });
      expect(await refuse('nonsense')).toEqual({ account_mapping_unreadable: 1 });
    });
  });
});

describe('proposals as the default answer (ADR-0038)', () => {
  const entry = (over: Partial<StandardAccountEntry>): StandardAccountEntry => ({ id: '101', translationCode: 'T_101', name: null, skrAt: null, type: null, target: 'receipt', category: 'office', taxCodeKey: 'std', state: 'checked', note: null, ...over });
  const standard = combinations.map((combination) => ({ ...combination, translationCode: 'T_101' }));

  it('offers the standard entry as the default, and keeps its origin when Enter accepts it', async () => {
    const done = await run(template(), ['XX:office', 'XX:zero', '', '', 'q'], { combinations: standard, standardTable: [entry({})] });
    expect(done.prompts[2]).toBe('Category [XX:office]> ');
    expect(done.prompts[3]).toBe('Tax code [XX:std]> ');
    expect(done.lines.some((line) => line.includes('Usual mapping (standard, standard_checked)'))).toBe(true);
    const file = last(done.saves);
    expect(file.combinations[1]).toMatchObject({ category: 'XX:office', taxCodeKey: 'XX:std', origin: 'standard', reason: 'standard_checked', confirmed: true });
  });

  it('makes the answer the person\'s when it differs from the proposal', async () => {
    const done = await run(template(), ['XX:travel', 'XX:zero', 'q'], { combinations: standard, standardTable: [entry({})] });
    expect(done.saves.find((file) => file.combinations[0]?.['category'] === 'XX:travel')?.combinations[0]).toMatchObject({ origin: 'person', reason: null, confirmed: true });
  });

  it('offers "not an expense" from the table, and asks again for a proposal that is not confirmed', async () => {
    const done = await run(template(), ['', 'q'], { combinations: standard, standardTable: [entry({ target: 'not_an_expense', category: null, taxCodeKey: null, state: 'unchecked' })] });
    expect(done.prompts[0]).toBe('Category [not an expense]> ');
    expect(last(done.saves).combinations[0]).toMatchObject({ target: 'not_an_expense', origin: 'standard', reason: 'standard_unchecked', confirmed: true });

    const proposed = template();
    Object.assign(proposed.combinations[1] as Row, { category: 'XX:travel', taxCodeKey: 'XX:std', origin: 'agent', reason: 'looks like a trip', confirmed: false });
    const again = await run(proposed, ['q']);
    expect(again.lines.some((line) => line.includes('proposal, not confirmed'))).toBe(false);
    const second = await run(proposed, ['s', '', '', 'q']);
    expect(second.lines.some((line) => line.includes('proposal, not confirmed'))).toBe(true);
    expect(last(second.saves).combinations[1]).toMatchObject({ category: 'XX:travel', taxCodeKey: 'XX:std', origin: 'agent', reason: 'looks like a trip', confirmed: true });
  });

  it('writes a file of version 1 as version 2, every value in it a decision of the person', async () => {
    const old = template();
    old['version'] = 1;
    for (const row of old.combinations) for (const key of ['origin', 'reason', 'confirmed']) delete row[key];
    Object.assign(old.combinations[0] as Row, { category: 'XX:office', taxCodeKey: 'XX:zero' });
    const done = await run(old, ['q']);
    expect(first(done.saves)['version']).toBe(2);
    expect(first(done.saves).combinations[0]).toMatchObject({ category: 'XX:office', origin: 'person', confirmed: true });
  });
});
