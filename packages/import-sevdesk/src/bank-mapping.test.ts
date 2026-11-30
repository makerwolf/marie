/**
 * The bank mapping: the template, every refusal of a filled-in file, and what applying a mapping does to a plan.
 */
import { describe, expect, it } from 'vitest';
import {
  BankMappingError,
  applyBankMapping,
  buildBankMappingTemplate,
  checkAccountsUsedBy,
  parseBankMapping,
  summarizeCheckAccounts,
  type BankMappingFile,
  type BankMappingProblemCode,
} from './bank-mapping.js';
import { buildPlan, refKey } from './plan.js';
import { buildReport, formatReport } from './report.js';
import { BANK_IBAN, FIXTURE_SECRETS, fileChecksOf, syntheticExport, toExportData } from './testing.js';

const UNTIL = '2026-01-01';
const exported = syntheticExport();
const data = toExportData(exported);
const plan = buildPlan(data, fileChecksOf(exported), { cutover: UNTIL, closedThroughYear: 2025, today: '2026-11-26' });
const summaries = summarizeCheckAccounts(data, UNTIL);
const options = { until: UNTIL, closedThroughYear: 2025 as number | null, usedByPayments: checkAccountsUsedBy(plan) };

type Mutable = { -readonly [K in keyof BankMappingFile]: BankMappingFile[K] } & { checkAccounts: Array<Record<string, any>> };
/** The template with both check accounts decided: 201 becomes a bank account, 202 is left out. */
function filled(change: (file: Mutable) => void = () => undefined): unknown {
  const file = structuredClone(buildBankMappingTemplate(data, UNTIL)) as unknown as Mutable;
  const alpha = file.checkAccounts.find((account) => account['id'] === '201') as Record<string, any>;
  alpha['target'] = 'bank_account';
  (file.checkAccounts.find((account) => account['id'] === '202') as Record<string, any>)['target'] = 'none';
  change(file);
  return file;
}
const alphaOf = (file: Mutable): Record<string, any> => file.checkAccounts.find((account) => account['id'] === '201') as Record<string, any>;

function refusal(raw: unknown, opts = options): Record<string, number> {
  try {
    parseBankMapping(raw, summaries, opts);
  } catch (error) {
    if (!(error instanceof BankMappingError)) throw error;
    return Object.fromEntries(error.problems.map((problem) => [problem.code, problem.count]));
  }
  throw new Error('The mapping was accepted.');
}

describe('the template', () => {
  it('lists every check account with what the export says, and leaves the decisions to the person', () => {
    const template = buildBankMappingTemplate(data, UNTIL);
    expect(template).toMatchObject({ version: 1, until: UNTIL });
    const alpha = template.checkAccounts.find((account) => account.id === '201');
    // 201 has the transactions 301, 302, 304, 305, 307, 308 and 309 before 2026-01-01; 306 (2026-01-15) is after
    expect(alpha).toEqual({
      id: '201',
      name: 'Fixture Bank Alpha',
      iban: BANK_IBAN,
      type: 'online',
      transactionsBeforeUntil: 7,
      firstTransaction: '2023-11-05',
      lastTransaction: '2025-09-10',
      target: null,
      bankAccount: { name: 'Fixture Bank Alpha', iban: BANK_IBAN },
      seamDate: '2025-09-10',
    });
    const cash = template.checkAccounts.find((account) => account.id === '202');
    expect(cash).toMatchObject({ iban: null, type: 'offline', transactionsBeforeUntil: 1, firstTransaction: '2025-02-01', lastTransaction: '2025-02-01', target: null, seamDate: '2025-02-01' });
    expect(template.checkAccounts.map((account) => account.target)).toEqual([null, null]);
  });

  it('counts only what lies before the cut-over date', () => {
    const early = buildBankMappingTemplate(data, '2025-01-01').checkAccounts.find((account) => account.id === '201');
    expect(early).toMatchObject({ transactionsBeforeUntil: 4, lastTransaction: '2024-06-12', seamDate: '2024-06-12' });
  });
});

describe('a filled-in mapping', () => {
  it('is accepted, with the bank account, the seam and a start date after the closed years', () => {
    const mapping = parseBankMapping(filled(), summaries, options);
    expect(mapping.accounts).toEqual([{ checkAccountId: '201', name: 'Fixture Bank Alpha', iban: BANK_IBAN, seamDate: '2025-09-10', startDate: '2026-01-01' }]);
  });

  it('takes the earliest transaction as the start date when no year is closed', () => {
    const mapping = parseBankMapping(filled(), summaries, { ...options, closedThroughYear: null });
    expect(mapping.accounts[0]?.startDate).toBe('2023-11-05');
  });

  it('takes a name and an IBAN the person changed, with the IBAN normalised; an IBAN may be left out', () => {
    const changed = parseBankMapping(filled((file) => (alphaOf(file)['bankAccount'] = { name: '  Plover   Girokonto ', iban: 'at48 3200 0000 1234 5864' })), summaries, options);
    expect(changed.accounts[0]).toMatchObject({ name: 'Plover Girokonto', iban: BANK_IBAN });
    const without = parseBankMapping(filled((file) => (alphaOf(file)['bankAccount'] = { name: 'Plover Girokonto', iban: null })), summaries, options);
    expect(without.accounts[0]?.iban).toBeNull();
  });

  it('may decide that no check account becomes a bank account', () => {
    const none = filled((file) => file.checkAccounts.forEach((account) => Object.assign(account, { target: 'none' })));
    expect(parseBankMapping(none, summaries, options).accounts).toEqual([]);
  });

  describe('the target "cash"', () => {
    const cash = (id: string) => (file: Mutable): void => void Object.assign(file.checkAccounts.find((account) => account['id'] === id) as Record<string, any>, { target: 'cash' });

    it('is the cash box: no name, IBAN or seam date is needed or read, and nothing about the account is checked', () => {
      const mapping = parseBankMapping(filled(cash('202')), summaries, options);
      expect(mapping).toEqual({ accounts: [expect.objectContaining({ checkAccountId: '201' })], cashAccounts: ['202'] });
      // whatever the bank fields hold is ignored: garbage, a seam in the future, a duplicate IBAN
      const ignored = parseBankMapping(
        filled((file) => {
          cash('202')(file);
          Object.assign(file.checkAccounts.find((account) => account['id'] === '202') as Record<string, any>, { bankAccount: 'garbage', seamDate: 'yesterday' });
        }),
        summaries,
        options,
      );
      expect(ignored.cashAccounts).toEqual(['202']);
      const duplicateIban = parseBankMapping(filled((file) => Object.assign(file.checkAccounts.find((account) => account['id'] === '202') as Record<string, any>, { target: 'cash', bankAccount: { name: 'x', iban: BANK_IBAN } })), summaries, options);
      expect(duplicateIban.accounts).toHaveLength(1);
    });

    it('needs no transaction in the export, and several check accounts may be the cash box', () => {
      const lonely = summarizeCheckAccounts({ ...data, rows: { ...data.rows, checkAccountTransactions: [] } }, UNTIL);
      const both = filled((file) => {
        cash('201')(file);
        cash('202')(file);
      });
      expect(parseBankMapping(both, lonely, options)).toEqual({ accounts: [], cashAccounts: ['201', '202'] });
      expect(parseBankMapping(both, summaries, options)).toEqual({ accounts: [], cashAccounts: ['201', '202'] });
    });

    it('is refused as a whole only for the other reasons: an id twice, an id that is not in the export', () => {
      expect(refusal(filled((file) => { cash('202')(file); file.checkAccounts.push({ ...(file.checkAccounts[1] as Record<string, any>) }); }))).toEqual({ bank_mapping_duplicate_account: 1 });
      expect(refusal(filled((file) => file.checkAccounts.push({ id: '999', target: 'cash' })))).toEqual({ bank_mapping_unknown_account: 1 });
    });
  });

  const cases: Array<[string, BankMappingProblemCode, (file: Mutable) => void]> = [
    ['a target that is not decided, for an account with transactions', 'bank_mapping_undecided', (file) => (alphaOf(file)['target'] = null)],
    ['a check account that is missing from the file', 'bank_mapping_undecided', (file) => (file.checkAccounts = file.checkAccounts.filter((account) => account['id'] !== '202'))],
    ['an id that is not in the export', 'bank_mapping_unknown_account', (file) => file.checkAccounts.push({ ...alphaOf(file), id: '999' })],
    ['an id listed twice', 'bank_mapping_duplicate_account', (file) => file.checkAccounts.push({ ...alphaOf(file) })],
    ['a missing seam', 'bank_mapping_seam_missing', (file) => (alphaOf(file)['seamDate'] = null)],
    ['a seam that is not a date', 'bank_mapping_unreadable', (file) => (alphaOf(file)['seamDate'] = 'yesterday')],
    ['a seam on the cut-over date', 'bank_mapping_seam_not_before_until', (file) => (alphaOf(file)['seamDate'] = UNTIL)],
    ['a seam after the cut-over date', 'bank_mapping_seam_not_before_until', (file) => (alphaOf(file)['seamDate'] = '2026-06-01')],
    [
      'a seam later than the last transaction in the export (the cash desk ends in February 2025)',
      'bank_mapping_seam_after_last_transaction',
      (file) => Object.assign(file.checkAccounts.find((account) => account['id'] === '202') as Record<string, any>, { target: 'bank_account', bankAccount: { name: 'Cash', iban: null }, seamDate: '2025-06-01' }),
    ],
    ['a bank account without a name', 'bank_mapping_bank_account_invalid', (file) => (alphaOf(file)['bankAccount'] = { name: '  ', iban: BANK_IBAN })],
    ['an IBAN with wrong check digits', 'bank_mapping_bank_account_invalid', (file) => (alphaOf(file)['bankAccount'] = { name: 'Plover Girokonto', iban: 'AT483200000012345865' })],
    ['an IBAN that is not text', 'bank_mapping_bank_account_invalid', (file) => (alphaOf(file)['bankAccount'] = { name: 'Plover Girokonto', iban: 12 })],
    ['a bank account that is not an object', 'bank_mapping_bank_account_invalid', (file) => (alphaOf(file)['bankAccount'] = 'Plover Girokonto')],
    ['a target that is none of the three', 'bank_mapping_target_invalid', (file) => (alphaOf(file)['target'] = 'maybe')],
    ['a field the mapping does not have', 'bank_mapping_unknown_field', (file) => (alphaOf(file)['seamdate'] = '2025-09-10')],
    ['a field of the file that the mapping does not have', 'bank_mapping_unknown_field', (file) => ((file as unknown as Record<string, unknown>)['extra'] = 1)],
    ['a template made for another cut-over date', 'bank_mapping_wrong_until', (file) => (file.until = '2025-06-01')],
  ];
  it.each(cases)('is refused as a whole for %s', (_name, code, change) => {
    const problems = refusal(filled(change));
    expect(problems[code], JSON.stringify(problems)).toBeGreaterThanOrEqual(1);
  });

  it('is refused for the same IBAN on two mapped check accounts', () => {
    const problems = refusal(
      filled((file) => {
        const cash = file.checkAccounts.find((account) => account['id'] === '202') as Record<string, any>;
        cash['target'] = 'bank_account';
        cash['bankAccount'] = { name: 'Other', iban: BANK_IBAN };
      }),
    );
    expect(problems).toEqual({ bank_mapping_iban_duplicate: 2 });
  });

  it('is refused for a mapped check account that has no transaction in the export', () => {
    const lonely = summarizeCheckAccounts({ ...data, rows: { ...data.rows, checkAccountTransactions: [] } }, UNTIL);
    expect(() => parseBankMapping(filled(), lonely, options)).toThrow(BankMappingError);
    try {
      parseBankMapping(filled(), lonely, options);
    } catch (error) {
      expect((error as BankMappingError).problems.map((problem) => problem.code)).toContain('bank_mapping_no_transactions');
    }
  });

  it('is refused when it is not a mapping at all', () => {
    for (const raw of [null, 'text', [], {}, { version: 2, until: UNTIL, checkAccounts: [] }, { version: 1, until: UNTIL, checkAccounts: {} }]) expect(refusal(raw)).toEqual({ bank_mapping_unreadable: 1 });
  });

  it('lets a check account stay undecided when nothing uses it: no transaction before the cut-over and no payment in scope', () => {
    const none = summaries.map((summary) => (summary.id === '202' ? { ...summary, before: 0 } : summary));
    const file = filled((f) => Object.assign(f.checkAccounts.find((account) => account['id'] === '202') as Record<string, any>, { target: null }));
    // 202 pays the voucher 5007: it is used by a payment in scope, so it must be decided
    expect(() => parseBankMapping(file, none, options)).toThrow(BankMappingError);
    expect(parseBankMapping(file, none, { ...options, usedByPayments: new Set(['201']) }).accounts).toHaveLength(1);
  });

  it('says nothing of the file in a refusal: codes and counts only', () => {
    const raw = filled((file) => {
      alphaOf(file)['bankAccount'] = { name: 'Plover Girokonto', iban: 'AT00PLOVERSECRET' };
      alphaOf(file)['seamDate'] = null;
    });
    try {
      parseBankMapping(raw, summaries, options);
      throw new Error('accepted');
    } catch (error) {
      const text = `${(error as Error).message} ${JSON.stringify((error as BankMappingError).problems)}`;
      for (const secret of [...FIXTURE_SECRETS, 'AT00PLOVERSECRET']) expect(text, secret).not.toContain(secret);
    }
  });
});

describe('applying a mapping to a plan', () => {
  const mapping = parseBankMapping(filled(), summaries, options);
  const mapped = applyBankMapping(plan, mapping);

  it('lets the payments of the mapped check account move the ledger account of its bank account, and makes no imported account for it', () => {
    expect(plan.accounts.some((account) => account.ref.kind === 'check_account' && account.ref.id === '201')).toBe(true);
    expect(mapped.accounts.some((account) => account.ref.kind === 'check_account' && account.ref.id === '201')).toBe(false);
    expect(mapped.accounts.some((account) => account.ref.kind === 'check_account' && account.ref.id === '202')).toBe(true);
    expect(mapped.accounts).toHaveLength(plan.accounts.length - 1);
    expect(mapped.bankMapping).toBe(true);
    expect(mapped.bankAccounts).toEqual(mapping.accounts);
    const onBank = mapped.entries.filter((entry) => entry.lines.some((line) => line.accountRef.kind === 'bank_ledger'));
    // 13 entries: all but the payment without a link and the payment on the cash desk
    expect(onBank).toHaveLength(11);
    for (const entry of onBank) {
      expect(entry.payment?.checkAccountId).toBe('201');
      expect(entry.lines.filter((line) => line.accountRef.kind === 'bank_ledger')).toHaveLength(1);
      expect(entry.lines.some((line) => line.accountRef.kind === 'check_account' && line.accountRef.id === '201')).toBe(false);
    }
    const cash = mapped.entries.find((entry) => entry.lines.some((line) => line.accountRef.kind === 'check_account' && line.accountRef.id === '202'));
    expect(cash?.payment).toEqual({ checkAccountId: '202', transactionId: '303' });
    expect(mapped.entries).toHaveLength(plan.entries.length);
    // every account a line names is planned, or is the ledger account of a bank account
    const planned = new Set(mapped.accounts.map((account) => refKey(account.ref)));
    for (const entry of mapped.entries) for (const line of entry.lines) expect(line.accountRef.kind === 'bank_ledger' || planned.has(refKey(line.accountRef))).toBe(true);
  });

  describe('with a check account mapped to the cash box', () => {
    const cashMapping = parseBankMapping(filled((file) => Object.assign(file.checkAccounts.find((account) => account['id'] === '202') as Record<string, any>, { target: 'cash' })), summaries, options);
    const withCash = applyBankMapping(plan, cashMapping);

    it('lets its payments move the cash account instead (cash_ledger), makes no imported account and no bank account for it', () => {
      expect(withCash.accounts.some((account) => account.ref.kind === 'check_account' && account.ref.id === '202')).toBe(false);
      expect(withCash.accounts).toHaveLength(plan.accounts.length - 2);
      expect(withCash.bankAccounts.map((account) => account.checkAccountId)).toEqual(['201']);
      expect(withCash.cashAccounts).toEqual(['202']);
      const onCash = withCash.entries.filter((entry) => entry.lines.some((line) => line.accountRef.kind === 'cash_ledger'));
      expect(onCash.map((entry) => entry.payment)).toEqual([{ checkAccountId: '202', transactionId: '303' }]);
      expect(onCash[0]?.lines.filter((line) => line.accountRef.kind === 'cash_ledger')).toEqual([expect.objectContaining({ accountRef: { kind: 'cash_ledger', id: '202' } })]);
      // the amounts are the same as without the mapping
      expect(withCash.entries.map((entry) => entry.lines.map((line) => line.amount))).toEqual(plan.entries.map((entry) => entry.lines.map((line) => line.amount)));
      const planned = new Set(withCash.accounts.map((account) => refKey(account.ref)));
      for (const entry of withCash.entries) for (const line of entry.lines) expect(['bank_ledger', 'cash_ledger'].includes(line.accountRef.kind) || planned.has(refKey(line.accountRef))).toBe(true);
    });

    it('the report counts the cash box next to the bank accounts', () => {
      const report = buildReport(withCash, 'dry_run');
      expect(report.planned.bank).toEqual({ accounts: 1, entries: 11, cash: { accounts: 1, entries: 1 } });
      expect(formatReport(report)).toContain('cash box: 1 check accounts (1 entries move the cash account)');
      expect(buildReport(mapped, 'dry_run').planned.bank).toEqual({ accounts: 1, entries: 11 });
    });
  });

  it('changes nothing else: the same amounts, the same receipts, the same years', () => {
    expect(mapped.receipts).toEqual(plan.receipts);
    expect(mapped.years).toEqual(plan.years);
    expect(mapped.entries.map((entry) => entry.lines.map((line) => line.amount))).toEqual(plan.entries.map((entry) => entry.lines.map((line) => line.amount)));
  });

  it('is the plan as it was without a mapping, with none of the accounts decided to become bank accounts', () => {
    const none = applyBankMapping(plan, { accounts: [], cashAccounts: [] });
    expect(none.bankMapping).toBe(true);
    expect(none.accounts).toEqual(plan.accounts);
    expect(none.entries).toEqual(plan.entries);
  });

  it('the plan without a mapping says so', () => {
    expect(plan.bankMapping).toBe(false);
    expect(plan.bankAccounts).toEqual([]);
  });
});
