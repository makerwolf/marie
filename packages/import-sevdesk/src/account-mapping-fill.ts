/**
 * The dialogue that fills in the account mapping row by row (spike notes 0017, "Account mapping"). Pure: the file content, the
 * combinations and the country come in, the questions go out through `ask`, the lines through `print`, and the file after every
 * decided row through `save`. The command line wires a terminal and the file writes; this package knows no terminal.
 *
 * The lines hold names of booking accounts: whoever wires `print` must make sure they go to a terminal and nowhere else. The
 * result holds counts and codes only.
 *
 * The defaults are the proposal the row holds (a row of the file that is not confirmed), the category (or "not an expense") another row of
 * the same booking account has (the person decided it a moment ago) and the usual mapping of `proposeAccountRow` (ADR-0038: the standard
 * table, the name search, the single tax code that fits). A proposal that is accepted as it is keeps its origin and is confirmed; any other
 * answer is the person's. The checks are those of `parseAccountMapping`. Nothing here is a legal or tax statement; none of it was reviewed by
 * a tax advisor.
 */
import {
  AccountMappingError,
  accountMappingRowProblems,
  accountMappingTemplateRow,
  keyOfCombination,
  incomeTaxCodeFits,
  incomeTaxCodesOf,
  formatAccountMappingProblems,
  inspectAccountMapping,
  parseAccountMapping,
  sortedProblems,
  taxCodeFits,
  type AccountCombination,
  type AccountMappingProblem,
  type AccountMappingProblemCode,
  type AccountMappingRowTarget,
  type OpenYearCategory,
  type OpenYearCountry,
  type OpenYearTaxCode,
  type ParseAccountMappingOptions,
} from './account-mapping.js';
import { proposeAccountRow, proposeExpenseRefund, type AccountRowProposal } from './account-proposals.js';
import { MAPPING_VERSION, PERSON_DECISION, hasValue, type MappingOrigin } from './provenance.js';
import type { StandardAccountEntry } from './standard-accounts.js';

export interface FillAccountMappingOptions extends ParseAccountMappingOptions {
  /** The standard table the proposals are made from; the real one when absent. */
  readonly standardTable?: readonly StandardAccountEntry[];
}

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

const COMMANDS = 'Commands: a number, a key or part of a key or label to choose; Enter takes the default [..] (a proposal: the usual mapping, not a statement that it is right); n not an expense: no receipt is made; r (only for a revenue voucher) the refund of an expense: it comes in as a credit note of a supplier, you choose an expense category and an input tax code; t VAT paid to or refunded by the tax office: no receipt, the payment is booked as a tax office payment; p private withdrawal or deposit: no receipt, the payment is booked as private; i income tax or its refund: no receipt, the payment is booked as a tax office payment (income tax); s skip this row; b back to the previous row; q save and quit; ? this help.';
const percentText = (rateBp: number | null): string => (rateBp === null ? 'no rate' : `${rateBp / 100} %`);

type Choice = { readonly kind: 'pick'; readonly key: string } | { readonly kind: 'not_an_expense' } | { readonly kind: 'tax_office_vat' } | { readonly kind: 'private' } | { readonly kind: 'income_tax' } | { readonly kind: 'refund' } | { readonly kind: 'skip' } | { readonly kind: 'back' } | { readonly kind: 'quit' };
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

/** The categories valid on both dates: expense categories, for a revenue voucher (direction `income`) income categories. */
export function categoriesFor(country: OpenYearCountry, combination: AccountCombination): OpenYearCategory[] {
  const of = (date: string): readonly OpenYearCategory[] => (combination.direction === 'income' ? country.incomeCategories(date) : country.expenseCategories(date));
  const last = new Set(safe(() => of(combination.lastDate)).map((category) => category.key));
  return safe(() => of(combination.firstDate)).filter((category) => last.has(category.key));
}

/**
 * The tax codes that would pass the check: valid for input tax on both dates, and fitting the rate and the tax of the source. For a revenue voucher
 * (direction `income`): output tax codes, not reverse charge, of the same rate (the exempt codes included).
 */
export function taxCodesFor(country: OpenYearCountry, combination: AccountCombination): OpenYearTaxCode[] {
  if (combination.direction === 'income') {
    const lastIncome = new Map(safe(() => incomeTaxCodesOf(country, combination.lastDate)).map((code) => [code.key, code]));
    const sourceIncome = { rateBp: combination.rateBp, taxZero: combination.taxAllZero };
    return safe(() => incomeTaxCodesOf(country, combination.firstDate)).filter((code) => {
      const other = lastIncome.get(code.key);
      return other !== undefined && incomeTaxCodeFits(code, sourceIncome) && incomeTaxCodeFits(other, sourceIncome);
    });
  }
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
export async function fillAccountMapping(raw: unknown, combinations: readonly AccountCombination[], country: OpenYearCountry, options: FillAccountMappingOptions, io: FillAccountMappingIo): Promise<FillAccountMappingResult> {
  const inspection = inspectAccountMapping(raw, combinations, country, options);
  if (inspection.structural.size > 0) return { status: 'refused', problems: sortedProblems(inspection.structural) };
  const file = JSON.parse(JSON.stringify(raw)) as { version: number; combinations: Record<string, unknown>[] };
  // a file of version 1 is written as version 2: what it holds is a decision of the person
  if (file.version < MAPPING_VERSION) {
    file.version = MAPPING_VERSION;
    for (const row of file.combinations) if (typeof row === 'object' && row !== null) Object.assign(row, PERSON_DECISION);
  }
  // a combination in use that the file lacks is added, undecided
  for (const combination of inspection.missing) file.combinations.push({ ...accountMappingTemplateRow(combination) });
  const rows = inspectAccountMapping(file, combinations, country, options).rows;
  const total = combinations.length;
  const keys = combinations.map((combination) => keyOfCombination(combination));
  const entryOf = (index: number): Record<string, unknown> => (rows.get(keys[index] as string) as { entry: Record<string, unknown> }).entry;

  const stateOf = (index: number): { target: AccountMappingRowTarget; category: string | null; taxCodeKey: string | null; confirmed: boolean; origin: MappingOrigin; reason: string | null } => {
    const entry = entryOf(index);
    return {
      target: entry['target'] === 'not_an_expense' || entry['target'] === 'tax_office_vat' || entry['target'] === 'private' || entry['target'] === 'income_tax' || entry['target'] === 'expense_refund' ? entry['target'] : 'receipt',
      category: typeof entry['category'] === 'string' ? entry['category'] : null,
      taxCodeKey: typeof entry['taxCodeKey'] === 'string' ? entry['taxCodeKey'] : null,
      confirmed: entry['confirmed'] !== false,
      origin: entry['origin'] === 'standard' || entry['origin'] === 'rule' || entry['origin'] === 'agent' ? entry['origin'] : 'person',
      reason: typeof entry['reason'] === 'string' ? entry['reason'] : null,
    };
  };
  /** `[]`: decided and valid; else the codes (undecided, a proposal that is not confirmed, or the problems of the decided row). */
  const problemsOf = (index: number): AccountMappingProblemCode[] => {
    const { target, category, taxCodeKey, confirmed } = stateOf(index);
    if (!confirmed && (target !== 'receipt' || hasValue(category) || hasValue(taxCodeKey))) return ['account_mapping_proposal_open'];
    if (target !== 'receipt' && target !== 'expense_refund') return (category ?? '').trim() === '' && (taxCodeKey ?? '').trim() === '' ? [] : ['account_mapping_target_conflict'];
    if (category === null || taxCodeKey === null || category.trim() === '' || taxCodeKey.trim() === '') return ['account_mapping_undecided'];
    return accountMappingRowProblems(combinations[index] as AccountCombination, category, taxCodeKey, country, target);
  };

  /** Whether the row asked for is a revenue voucher: the answer `r` (the refund of an expense) is taken then. */
  let refundAllowed = false;
  /** Reads an answer to a list of options. */
  const choose = async (label: string, options: readonly Option[], defaultKey: string | null, allowNot = false, defaultNot = false, defaultTax = false, defaultOther: 'private' | 'income_tax' | null = null): Promise<Choice> => {
    let shown = options;
    for (;;) {
      const answer = await io.ask(`${label}${defaultNot ? ' [not an expense]' : defaultTax ? ' [tax office payment]' : defaultOther === 'private' ? ' [private]' : defaultOther === 'income_tax' ? ' [income tax]' : defaultKey === null ? '' : ` [${defaultKey}]`}> `);
      if (answer === null) return { kind: 'quit' };
      const text = answer.trim();
      const lower = text.toLowerCase();
      if (text === '') {
        if (defaultNot) return { kind: 'not_an_expense' };
        if (defaultTax) return { kind: 'tax_office_vat' };
        if (defaultOther !== null) return { kind: defaultOther };
        if (defaultKey !== null) return { kind: 'pick', key: defaultKey };
        io.print('There is no default here: choose one, or use s, b, q, ?.');
        continue;
      }
      if (allowNot && lower === 'n') return { kind: 'not_an_expense' };
      if (lower === 't') return { kind: 'tax_office_vat' };
      if (lower === 'p') return { kind: 'private' };
      if (lower === 'i') return { kind: 'income_tax' };
      if (refundAllowed && lower === 'r') return { kind: 'refund' };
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
    const status =
      problems.length === 0
        ? state.target === 'not_an_expense'
          ? 'decided: not an expense'
          : state.target === 'tax_office_vat'
            ? 'decided: tax office payment'
            : state.target === 'private'
              ? 'decided: private withdrawal or deposit'
              : state.target === 'income_tax'
                ? 'decided: income tax'
                : state.target === 'expense_refund'
                  ? `decided: refund of an expense, ${state.category}, ${state.taxCodeKey}`
                  : `decided: ${state.category}, ${state.taxCodeKey}`
        : problems[0] === 'account_mapping_undecided'
          ? 'undecided'
          : problems[0] === 'account_mapping_proposal_open'
            ? 'proposal, not confirmed'
            : `decided, but invalid: ${problems.join(', ')}`;
    const income = combination.direction === 'income';
    refundAllowed = income;
    io.print(`Row ${index + 1} of ${total} (${status})${income ? ' - a revenue voucher: it comes in as an income receipt (income category, output tax code); r = the refund of an expense' : ''}`);
    io.print(`  Account ${combination.accountNumber ?? '(no number)'} ${combination.accountName ?? '(no name)'}`);
    io.print(`  Tax type ${combination.taxType}${combination.taxSetId === null ? '' : `, tax set ${combination.taxSetId}`}, rate ${percentText(combination.rateBp)}`);
    io.print(`  ${combination.positions} position${combination.positions === 1 ? '' : 's'}, ${combination.firstDate} to ${combination.lastDate}`);

    // what the row is proposed with: the proposal the file holds (not confirmed), else the usual mapping of MARIE
    const codes = taxCodesFor(country, combination);
    const categories = categoriesFor(country, combination);
    const held = !state.confirmed && state.origin !== 'person' ? { origin: state.origin, reason: state.reason } : null;
    // no proposal for a revenue voucher: the standard table has no target for an income account (ADR-0045 slice 4)
    const proposal: AccountRowProposal | null = income ? null : proposeAccountRow(combination, categories, codes, options.standardTable);
    // the refund of an expense (ADR-0045): the expense side's lists for the same account, and what that side proposes as a receipt
    const expenseView = { ...combination, direction: 'expense' as const };
    const refundCategories = income ? categoriesFor(country, expenseView) : [];
    const refundCodes = income ? taxCodesFor(country, expenseView) : [];
    const refundProposal: AccountRowProposal | null = income ? proposeExpenseRefund(expenseView, refundCategories, refundCodes, options.standardTable) : null;
    /** Asks as `choose` does; a revenue voucher takes no tax office, private or income tax target. */
    const ask = async (...args: Parameters<typeof choose>): Promise<Choice> => {
      for (;;) {
        const answer = await choose(...args);
        if (income && (answer.kind === 'tax_office_vat' || answer.kind === 'private' || answer.kind === 'income_tax')) {
          io.print('This answer is not for a revenue voucher: choose an income category, n (no income at all), s, b or q.');
          continue;
        }
        return answer;
      }
    };
    /** The origin the answer carries: a proposal accepted as it is keeps its origin; anything else is the person's. */
    const provenanceOf = (answer: { readonly target: string; readonly category: string | null; readonly taxCodeKey: string | null }): { origin: MappingOrigin; reason: string | null } => {
      const same = (other: { readonly target: string; readonly category: string | null; readonly taxCodeKey: string | null }): boolean => other.target === answer.target && other.category === answer.category && other.taxCodeKey === answer.taxCodeKey;
      if (held !== null && same(state)) return held;
      if (held === null && proposal !== null && same(proposal)) return { origin: proposal.origin, reason: proposal.reason };
      if (held === null && refundProposal !== null && same(refundProposal)) return { origin: refundProposal.origin, reason: refundProposal.reason };
      return { origin: 'person', reason: null };
    };
    const write = (answer: { readonly target: AccountMappingRowTarget; readonly category: string | null; readonly taxCodeKey: string | null }): void => {
      const entry = entryOf(index);
      const { origin, reason } = provenanceOf(answer);
      entry['target'] = answer.target;
      entry['category'] = answer.category;
      entry['taxCodeKey'] = answer.taxCodeKey;
      entry['origin'] = origin;
      entry['reason'] = reason;
      entry['confirmed'] = true;
    };

    const decideNot = async (): Promise<{ readonly kind: 'done' }> => {
      write({ target: 'not_an_expense', category: null, taxCodeKey: null });
      await io.save(file);
      io.print('  Saved: not an expense (no receipt is made).');
      return { kind: 'done' };
    };

    const decideTax = async (): Promise<{ readonly kind: 'done' }> => {
      write({ target: 'tax_office_vat', category: null, taxCodeKey: null });
      await io.save(file);
      io.print('  Saved: tax office payment (no receipt is made; the payment is booked as VAT paid to or refunded by the tax office).');
      return { kind: 'done' };
    };

    const decideOther = async (target: 'private' | 'income_tax'): Promise<{ readonly kind: 'done' }> => {
      write({ target, category: null, taxCodeKey: null });
      await io.save(file);
      io.print(target === 'private' ? '  Saved: private (no receipt is made; the payment is booked as a private withdrawal or deposit).' : '  Saved: income tax (no receipt is made; the payment is booked as income tax paid to or refunded by the tax office).');
      return { kind: 'done' };
    };
    /** The refund of an expense: an expense category and an input tax code (the defaults: this row's own values, else what the expense side proposes). */
    const decideRefund = async (): Promise<Choice | { readonly kind: 'done' }> => {
      if (refundCategories.length === 0 || refundCodes.length === 0) {
        io.print(refundCodes.length === 0 ? '  No input tax code of the country fits this rate on both dates: the row stays undecided.' : '  No expense category is valid on both dates: the row stays undecided.');
        return { kind: 'skip' };
      }
      io.print('  The refund of an expense: it comes in as a credit note of a supplier. Expense categories:');
      refundCategories.forEach((entry, number) => io.print(`    ${number + 1}. ${entry.key}${entry.label === null ? '' : `  ${entry.label}`}`));
      const ownCategory = state.target === 'expense_refund' && state.category !== null && refundCategories.some((entry) => entry.key === state.category) ? state.category : null;
      const usual = refundProposal !== null && refundCategories.some((entry) => entry.key === refundProposal.category) ? refundProposal.category : null;
      const chosen = await choose('Category', refundCategories.map((entry) => ({ key: entry.key, text: `${entry.key}${entry.label === null ? '' : ` ${entry.label}`}` })), ownCategory ?? usual);
      if (chosen.kind !== 'pick') return chosen.kind === 'refund' ? { kind: 'skip' } : chosen;
      io.print('  Input tax codes that fit:');
      refundCodes.forEach((entry, number) => io.print(`    ${number + 1}. ${entry.key}  ${percentText(entry.rateBp)}${entry.label === null ? '' : `  ${entry.label}`}${entry.reverseCharge ? '  [reverse charge]' : ''}`));
      const ownCode = state.target === 'expense_refund' && state.taxCodeKey !== null && refundCodes.some((entry) => entry.key === state.taxCodeKey) ? state.taxCodeKey : null;
      const usualCode = refundProposal !== null && refundProposal.category === chosen.key && refundProposal.taxCodeKey !== null && refundCodes.some((entry) => entry.key === refundProposal.taxCodeKey) ? refundProposal.taxCodeKey : null;
      const code = await choose('Tax code', refundCodes.map((entry) => ({ key: entry.key, text: `${entry.key}${entry.label === null ? '' : ` ${entry.label}`}` })), ownCode ?? usualCode ?? (refundCodes.length === 1 ? (refundCodes[0] as OpenYearTaxCode).key : null));
      if (code.kind !== 'pick') return code.kind === 'refund' ? { kind: 'skip' } : code;
      write({ target: 'expense_refund', category: chosen.key, taxCodeKey: code.key });
      await io.save(file);
      io.print(`  Saved: refund of an expense, ${chosen.key}, ${code.key} (a credit note of a supplier).`);
      return { kind: 'done' };
    };
    const decideChoice = (choice: Choice): Promise<Choice | { readonly kind: 'done' }> | null =>
      choice.kind === 'refund' ? decideRefund() : choice.kind === 'not_an_expense' ? decideNot() : choice.kind === 'tax_office_vat' ? decideTax() : choice.kind === 'private' || choice.kind === 'income_tax' ? decideOther(choice.kind) : null;

    // what another row of the same booking account that is decided and valid has: a category, or "not an expense"
    const sameAccount = keys
      .map((_, other) => other)
      .filter((other) => other !== index && (combinations[other] as AccountCombination).accountId === combination.accountId && (combinations[other] as AccountCombination).direction === combination.direction && problemsOf(other).length === 0)
      .map((other): { readonly not: true } | { readonly tax: true } | { readonly other: 'private' | 'income_tax' } | { readonly category: string } | undefined => {
        const earlier = stateOf(other);
        if (earlier.target === 'not_an_expense') return { not: true };
        if (earlier.target === 'tax_office_vat') return { tax: true };
        if (earlier.target === 'private' || earlier.target === 'income_tax') return { other: earlier.target };
        return earlier.category !== null && categories.some((entry) => entry.key === earlier.category) ? { category: earlier.category } : undefined;
      })
      .find((found) => found !== undefined);
    const ownNot = state.target === 'not_an_expense' && (problems.length === 0 || problems[0] === 'account_mapping_proposal_open');
    // the booking account of payments to the tax office (standard table, or name or number 3500): proposed, never decided without the person
    const proposedTax = state.target === 'receipt' && proposal !== null && proposal.target === 'tax_office_vat';
    const defaultTax = state.target === 'tax_office_vat' || (state.target === 'receipt' && (sameAccount === undefined ? proposedTax : 'tax' in sameAccount));
    // private or income tax (ADR-0040): this row's own decision or proposal, else another row of the account, else the standard table
    const proposedOther = state.target === 'receipt' && proposal !== null && (proposal.target === 'private' || proposal.target === 'income_tax') ? proposal.target : null;
    const defaultOther: 'private' | 'income_tax' | null =
      state.target === 'private' || state.target === 'income_tax' ? state.target : state.target === 'receipt' ? (sameAccount === undefined ? proposedOther : 'other' in sameAccount ? sameAccount.other : null) : null;
    if (defaultOther !== null) io.print(`  This looks like ${defaultOther === 'private' ? 'a private withdrawal or deposit' : 'income tax or its refund'} (${defaultOther === 'private' ? 'p = private' : 'i = income tax'}: no receipt; Enter takes it).`);
    if (defaultTax) io.print('  This looks like VAT paid to or refunded by the tax office (t = tax office payment: no receipt; Enter takes it).');
    const proposedNot = state.target === 'receipt' && proposal !== null && proposal.target === 'not_an_expense' && sameAccount === undefined;
    if (proposal !== null && problems.length > 0 && !defaultTax && defaultOther === null) io.print(`  Usual mapping (${proposal.origin}, ${proposal.reason}): ${proposal.target === 'receipt' ? `${proposal.category ?? '(no category)'}, ${proposal.taxCodeKey ?? '(no tax code)'}` : proposal.target}. A proposal, not a statement that it is right.`);
    // a row that is the refund of an expense already (decided but invalid, or a proposal): asked again as such
    if (income && state.target === 'expense_refund') return decideRefund();
    if (income && refundProposal !== null && problems.length > 0) io.print(`  This booking account is an expense account: r = the refund of an expense (a credit note of a supplier), usual mapping ${refundProposal.category ?? '(no category)'}, ${refundProposal.taxCodeKey ?? '(no tax code)'}.`);
    if (codes.length === 0 || categories.length === 0) {
      io.print(codes.length === 0 ? '  No tax code of the country fits this rate on both dates: the row stays undecided.' : `  No ${income ? 'income' : 'expense'} category is valid on both dates: the row stays undecided.`);
      io.print('  n = not an expense: no receipt is made for a voucher with this combination (s skips the row).');
      const only = await ask('Category', [], null, true, ownNot || proposedNot || (sameAccount !== undefined && 'not' in sameAccount), defaultTax, defaultOther);
      return decideChoice(only) ?? (only.kind === 'pick' ? { kind: 'skip' } : (only as Exclude<Choice, { kind: 'pick' }>));
    }
    io.print(income ? '  Income categories:' : '  Expense categories:');
    categories.forEach((category, number) => io.print(`    ${number + 1}. ${category.key}${category.label === null ? '' : `  ${category.label}`}`));
    const own = state.target === 'receipt' && state.category !== null && categories.some((entry) => entry.key === state.category) ? state.category : null;
    const sameCategory = sameAccount !== undefined && 'category' in sameAccount ? sameAccount.category : null;
    const sameNot = (sameAccount !== undefined && 'not' in sameAccount) || proposedNot;
    if (own === null && !ownNot && sameCategory !== null) io.print(`  (Enter takes ${sameCategory}: another row of this account has it.)`);
    if (own === null && !ownNot && sameNot) io.print('  (Enter takes "not an expense": another row of this account is.)');
    io.print('  n = not an expense: no receipt is made for a voucher with this combination.');
    const category = await ask('Category', categories.map((entry) => ({ key: entry.key, text: `${entry.key}${entry.label === null ? '' : ` ${entry.label}`}` })), own ?? sameCategory ?? (proposal !== null && proposal.target === 'receipt' && state.target === 'receipt' ? proposal.category : null), true, ownNot || (own === null && sameNot), defaultTax && own === null, own === null ? defaultOther : null);
    const decidedHere = decideChoice(category);
    if (decidedHere !== null) return decidedHere;
    if (category.kind !== 'pick') return category;

    io.print('  Tax codes that fit:');
    codes.forEach((code, number) => io.print(`    ${number + 1}. ${code.key}  ${percentText(code.rateBp)}${code.label === null ? '' : `  ${code.label}`}${code.reverseCharge ? '  [reverse charge]' : ''}`));
    const ownCode = state.target === 'receipt' && state.taxCodeKey !== null && codes.some((code) => code.key === state.taxCodeKey) ? state.taxCodeKey : null;
    const proposedCode = proposal !== null && proposal.target === 'receipt' && proposal.category === category.key && proposal.taxCodeKey !== null && codes.some((entry) => entry.key === proposal.taxCodeKey) ? proposal.taxCodeKey : null;
    const code = await choose('Tax code', codes.map((entry) => ({ key: entry.key, text: `${entry.key}${entry.label === null ? '' : ` ${entry.label}`}` })), ownCode ?? proposedCode ?? (codes.length === 1 ? (codes[0] as OpenYearTaxCode).key : null));
    if (code.kind !== 'pick') return code;

    write({ target: 'receipt', category: category.key, taxCodeKey: code.key });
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
