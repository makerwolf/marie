/**
 * The dialogue that fills in the account mapping row by row (spike notes 0017, "Account mapping"). Pure: the file content, the
 * combinations and the country come in, the questions go out through `ask`, the lines through `print`, and the file after every
 * decided row through `save`. The command line wires a terminal and the file writes; this package knows no terminal.
 *
 * The lines hold names of booking accounts: whoever wires `print` must make sure they go to a terminal and nowhere else. The
 * result holds counts and codes only.
 *
 * Nothing is guessed. The only defaults are the category another row of the same booking account has (the person decided it a
 * moment ago) and the single tax code that fits. The checks are those of `parseAccountMapping`. Nothing here is a legal or tax
 * statement; none of it was reviewed by a tax advisor.
 */
import {
  AccountMappingError,
  accountMappingRowProblems,
  accountMappingTemplateRow,
  combinationKey,
  formatAccountMappingProblems,
  inspectAccountMapping,
  parseAccountMapping,
  sortedProblems,
  taxCodeFits,
  type AccountCombination,
  type AccountMappingProblem,
  type AccountMappingProblemCode,
  type OpenYearCategory,
  type OpenYearCountry,
  type OpenYearTaxCode,
  type ParseAccountMappingOptions,
} from './account-mapping.js';

export interface FillAccountMappingIo {
  /** Asks one question; `null`: no more input (end of input or Ctrl-C), treated as `q`. */
  readonly ask: (prompt: string) => Promise<string | null>;
  readonly print: (line: string) => void;
  /** Saves the whole file; called once at the start and after every decided row. */
  readonly save: (file: unknown) => Promise<void>;
}

export type FillAccountMappingResult =
  | { readonly status: 'refused'; readonly problems: readonly AccountMappingProblem[] }
  | {
      readonly status: 'done';
      readonly total: number;
      readonly decided: number;
      readonly undecided: number;
      /** The file as it is now passes `parseAccountMapping`. */
      readonly valid: boolean;
      readonly problems: readonly AccountMappingProblem[];
    };

const COMMANDS = 'Commands: a number, a key or part of a key or label to choose; Enter takes the default [..]; s skip this row; b back to the previous row; q save and quit; ? this help.';
const percentText = (rateBp: number | null): string => (rateBp === null ? 'no rate' : `${rateBp / 100} %`);

type Choice = { readonly kind: 'pick'; readonly key: string } | { readonly kind: 'skip' } | { readonly kind: 'back' } | { readonly kind: 'quit' };
interface Option {
  readonly key: string;
  readonly text: string;
}

const safe = <T>(read: () => readonly T[]): readonly T[] => {
  try {
    return read();
  } catch {
    return [];
  }
};

/** The expense categories valid on both dates. */
function categoriesFor(country: OpenYearCountry, combination: AccountCombination): OpenYearCategory[] {
  const last = new Set(safe(() => country.expenseCategories(combination.lastDate)).map((category) => category.key));
  return safe(() => country.expenseCategories(combination.firstDate)).filter((category) => last.has(category.key));
}

/** The tax codes that would pass the check: valid for input tax on both dates, and fitting the rate and the tax of the source. */
function taxCodesFor(country: OpenYearCountry, combination: AccountCombination): OpenYearTaxCode[] {
  const last = new Map(safe(() => country.taxCodes(combination.lastDate)).map((code) => [code.key, code]));
  const source = { rateBp: combination.rateBp, taxZero: combination.taxAllZero };
  return safe(() => country.taxCodes(combination.firstDate)).filter((code) => {
    const other = last.get(code.key);
    return code.direction !== 'output' && other !== undefined && other.direction !== 'output' && taxCodeFits(code, source) && taxCodeFits(other, source);
  });
}

/**
 * Asks for every combination in use that is not decided yet (or decided invalidly) and writes the answers into the file. Refuses,
 * without asking anything, when the file does not match the run: another `until` or `closedThrough`, an unknown field, an unknown
 * or a duplicate combination. Rows already decided and valid are kept.
 */
export async function fillAccountMapping(raw: unknown, combinations: readonly AccountCombination[], country: OpenYearCountry, options: ParseAccountMappingOptions, io: FillAccountMappingIo): Promise<FillAccountMappingResult> {
  const inspection = inspectAccountMapping(raw, combinations, country, options);
  if (inspection.structural.size > 0) return { status: 'refused', problems: sortedProblems(inspection.structural) };
  const file = JSON.parse(JSON.stringify(raw)) as { combinations: Record<string, unknown>[] };
  // a combination in use that the file lacks is added, undecided
  for (const combination of inspection.missing) file.combinations.push({ ...accountMappingTemplateRow(combination) });
  const rows = inspectAccountMapping(file, combinations, country, options).rows;
  const total = combinations.length;
  const keys = combinations.map((combination) => combinationKey(combination.accountId, combination.taxType, combination.taxSetId, combination.rateBp));
  const entryOf = (index: number): Record<string, unknown> => (rows.get(keys[index] as string) as { entry: Record<string, unknown> }).entry;

  const stateOf = (index: number): { category: string | null; taxCodeKey: string | null } => {
    const entry = entryOf(index);
    return { category: typeof entry['category'] === 'string' ? entry['category'] : null, taxCodeKey: typeof entry['taxCodeKey'] === 'string' ? entry['taxCodeKey'] : null };
  };
  /** `undefined`: decided and valid; else the codes (undecided, or the problems of the decided row). */
  const problemsOf = (index: number): AccountMappingProblemCode[] => {
    const { category, taxCodeKey } = stateOf(index);
    if (category === null || taxCodeKey === null || category.trim() === '' || taxCodeKey.trim() === '') return ['account_mapping_undecided'];
    return accountMappingRowProblems(combinations[index] as AccountCombination, category, taxCodeKey, country);
  };

  /** Reads an answer to a list of options. */
  const choose = async (label: string, options: readonly Option[], defaultKey: string | null): Promise<Choice> => {
    let shown = options;
    for (;;) {
      const answer = await io.ask(`${label}${defaultKey === null ? '' : ` [${defaultKey}]`}> `);
      if (answer === null) return { kind: 'quit' };
      const text = answer.trim();
      const lower = text.toLowerCase();
      if (text === '') {
        if (defaultKey !== null) return { kind: 'pick', key: defaultKey };
        io.print('There is no default here: choose one, or use s, b, q, ?.');
        continue;
      }
      if (lower === 's') return { kind: 'skip' };
      if (lower === 'b') return { kind: 'back' };
      if (lower === 'q') return { kind: 'quit' };
      if (lower === '?') {
        io.print(COMMANDS);
        continue;
      }
      if (/^\d+$/.test(text)) {
        const picked = shown[Number(text) - 1];
        if (picked === undefined) {
          io.print(`There is no number ${text}: choose 1 to ${shown.length}.`);
          continue;
        }
        return { kind: 'pick', key: picked.key };
      }
      const exact = shown.filter((option) => option.key.toLowerCase() === lower);
      const matches = exact.length === 1 ? exact : shown.filter((option) => option.text.toLowerCase().includes(lower));
      if (matches.length === 1) return { kind: 'pick', key: (matches[0] as Option).key };
      if (matches.length === 0) {
        io.print('Nothing matches: choose a number, a key, or part of a key or label.');
        continue;
      }
      io.print(`${matches.length} entries match: choose one by number.`);
      matches.forEach((option, number) => io.print(`  ${number + 1}. ${option.text}`));
      shown = matches;
    }
  };

  const decide = async (index: number): Promise<Choice | { readonly kind: 'done' }> => {
    const combination = combinations[index] as AccountCombination;
    const state = stateOf(index);
    const problems = problemsOf(index);
    io.print('');
    io.print(`Row ${index + 1} of ${total} (${problems[0] === 'account_mapping_undecided' ? 'undecided' : `decided, but invalid: ${problems.join(', ')}`})`);
    io.print(`  Account ${combination.accountNumber ?? '(no number)'} ${combination.accountName ?? '(no name)'}`);
    io.print(`  Tax type ${combination.taxType}${combination.taxSetId === null ? '' : `, tax set ${combination.taxSetId}`}, rate ${percentText(combination.rateBp)}`);
    io.print(`  ${combination.positions} position${combination.positions === 1 ? '' : 's'}, ${combination.firstDate} to ${combination.lastDate}`);

    const codes = taxCodesFor(country, combination);
    if (codes.length === 0) {
      io.print('  No tax code of the country fits this rate on both dates: the row stays undecided.');
      return { kind: 'skip' };
    }
    const categories = categoriesFor(country, combination);
    if (categories.length === 0) {
      io.print('  No expense category is valid on both dates: the row stays undecided.');
      return { kind: 'skip' };
    }
    io.print('  Expense categories:');
    categories.forEach((category, number) => io.print(`    ${number + 1}. ${category.key}${category.label === null ? '' : `  ${category.label}`}`));
    const own = state.category !== null && categories.some((entry) => entry.key === state.category) ? state.category : null;
    const sameAccount = keys
      .map((_, other) => other)
      .filter((other) => other !== index && (combinations[other] as AccountCombination).accountId === combination.accountId && problemsOf(other).length === 0)
      .map((other) => stateOf(other).category)
      .find((category): category is string => category !== null && categories.some((entry) => entry.key === category));
    if (own === null && sameAccount !== undefined) io.print(`  (Enter takes ${sameAccount}: another row of this account has it.)`);
    const category = await choose('Category', categories.map((entry) => ({ key: entry.key, text: `${entry.key}${entry.label === null ? '' : ` ${entry.label}`}` })), own ?? sameAccount ?? null);
    if (category.kind !== 'pick') return category;

    io.print('  Tax codes that fit:');
    codes.forEach((code, number) => io.print(`    ${number + 1}. ${code.key}  ${percentText(code.rateBp)}${code.label === null ? '' : `  ${code.label}`}${code.reverseCharge ? '  [reverse charge]' : ''}`));
    const ownCode = state.taxCodeKey !== null && codes.some((code) => code.key === state.taxCodeKey) ? state.taxCodeKey : null;
    const code = await choose('Tax code', codes.map((entry) => ({ key: entry.key, text: `${entry.key}${entry.label === null ? '' : ` ${entry.label}`}` })), ownCode ?? (codes.length === 1 ? (codes[0] as OpenYearTaxCode).key : null));
    if (code.kind !== 'pick') return code;

    const entry = entryOf(index);
    entry['category'] = category.key;
    entry['taxCodeKey'] = code.key;
    await io.save(file);
    io.print(`  Saved: ${category.key}, ${code.key}.`);
    return { kind: 'done' };
  };

  const queue = keys.map((_, index) => index).filter((index) => problemsOf(index).length > 0);
  io.print(`${queue.length} of ${total} rows to decide. ${COMMANDS}`);
  await io.save(file);
  let position = 0;
  let quit = false;
  while (position < queue.length && !quit) {
    const result = await decide(queue[position] as number);
    if (result.kind === 'quit') quit = true;
    else if (result.kind === 'back') {
      if (position === 0) io.print('This is the first row to decide.');
      else position -= 1;
    } else position += 1;
  }

  const decided = keys.filter((_, index) => problemsOf(index).length === 0).length;
  try {
    parseAccountMapping(file, combinations, country, options);
    return { status: 'done', total, decided, undecided: total - decided, valid: true, problems: [] };
  } catch (error) {
    if (!(error instanceof AccountMappingError)) throw error;
    return { status: 'done', total, decided, undecided: total - decided, valid: false, problems: error.problems };
  }
}

/** The counts as one line, for the console (numbers and codes only). */
export function formatFillResult(result: Extract<FillAccountMappingResult, { status: 'done' }>): string {
  const tail = result.valid ? 'the file passes the check' : `the file does not pass the check yet (${formatAccountMappingProblems(result.problems)})`;
  return `Account mapping: ${result.decided} of ${result.total} decided, ${result.undecided} undecided; ${tail}.`;
}
