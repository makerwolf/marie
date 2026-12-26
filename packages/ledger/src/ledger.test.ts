import {
  CommandExecutor,
  CommandRegistry,
  InMemoryAuditLog,
  InMemoryPendingActionStore,
  StoreRegistryHandle,
  findBrokenLink,
  type Actor,
  type CommandContext,
  type UnitOfWork,
} from '@marie/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { balancedPerCurrency } from './balance.js';
import { registerLedgerCommands } from './commands.js';
import { InMemoryLedgerRepository } from './memory.js';
import { AUDIT_VERIFIER, LEDGER_STORE, LedgerError } from './repository.js';

const ORG = 'org-1';
const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'audit:read']);
const user: Actor = { type: 'user', id: 'u1', scopes: SCOPES };
const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: SCOPES };
const context = (actor: Actor): CommandContext => ({ actor, channel: 'api', organizationId: ORG, now: new Date('2026-11-26T10:00:00Z') });

function setup() {
  const repository = new InMemoryLedgerRepository();
  const audit = new InMemoryAuditLog();
  const pending = new InMemoryPendingActionStore();
  const unitOfWork: UnitOfWork = {
    run: (_context, work) =>
      work({
        audit,
        pending,
        tx: new StoreRegistryHandle([
          [LEDGER_STORE, repository],
          [AUDIT_VERIFIER, { verifyChain: async () => ({ eventCount: audit.events(ORG).length, firstBrokenSeq: findBrokenLink(audit.events(ORG)) }) }],
        ]),
        newId: () => crypto.randomUUID(),
        actAs: () => undefined,
      }),
  };
  const registry = new CommandRegistry();
  registerLedgerCommands(registry);
  return { repository, audit, pending, registry, executor: new CommandExecutor({ registry, unitOfWork }) };
}

describe('balancedPerCurrency', () => {
  it('requires every currency to sum to zero', () => {
    expect(balancedPerCurrency([{ amount: 5, currency: 'EUR' }, { amount: -5, currency: 'EUR' }])).toBe(true);
    expect(balancedPerCurrency([{ amount: 5, currency: 'EUR' }, { amount: -5, currency: 'USD' }])).toBe(false);
    expect(balancedPerCurrency([{ amount: 5, currency: 'EUR' }, { amount: -4, currency: 'EUR' }])).toBe(false);
    expect(balancedPerCurrency([])).toBe(false);
  });

  it('does not round: an overflowing sum throws', () => {
    const big = Number.MAX_SAFE_INTEGER;
    expect(() => balancedPerCurrency([{ amount: big, currency: 'EUR' }, { amount: big, currency: 'EUR' }])).toThrow(RangeError);
  });
});

describe('ledger commands (in memory)', () => {
  let s: ReturnType<typeof setup>;
  let bank: string;
  let sales: string;
  const exec = async (name: string, input: unknown, actor: Actor = user) => {
    const result = await s.executor.execute(name, input, context(actor));
    if (result.status !== 'executed') throw new Error(JSON.stringify(result));
    return result.output as Record<string, any>;
  };
  const draftInput = () => ({
    entryDate: '2026-11-20',
    description: 'sale',
    lines: [{ accountId: bank, amount: 1000, currency: 'EUR' }, { accountId: sales, amount: -1000, currency: 'EUR' }],
  });

  beforeEach(async () => {
    s = setup();
    bank = (await exec('account.create', { key: 'bank', name: 'Bank', kind: 'asset' }))['id'];
    sales = (await exec('account.create', { key: 'sales', name: 'Sales', kind: 'income' }))['id'];
  });

  it('registers a consistent command set', () => {
    expect(s.registry.problems()).toEqual([]);
    expect(s.registry.list().map((c) => c.name)).toEqual([
      'account.create', 'account.list', 'account.set_active', 'account.set_private_share_default', 'audit.verify', 'chart.install_template', 'journal.draft.create',
      'journal.draft.discard', 'journal.get', 'journal.list', 'journal.post', 'journal.reverse', 'journal.set_note', 'private.list',
    ]);
  });

  it('validates the draft input: balance, two lines, integers, currency codes, dates', async () => {
    const base = draftInput();
    const reject = async (input: unknown) =>
      expect(await s.executor.execute('journal.draft.create', input, context(user))).toMatchObject({ status: 'rejected', reason: 'invalid_input' });
    await reject({ ...base, lines: [{ ...base.lines[0], amount: 999 }, base.lines[1]] });
    await reject({ ...base, lines: [base.lines[0]] });
    await reject({ ...base, lines: [{ ...base.lines[0], amount: 10.5 }, { ...base.lines[1], amount: -10.5 }] });
    await reject({ ...base, lines: [{ ...base.lines[0], amount: 0 }, { ...base.lines[1], amount: 0 }] });
    await reject({ ...base, lines: [{ ...base.lines[0], currency: 'eur' }, { ...base.lines[1], currency: 'eur' }] });
    await reject({ ...base, lines: [{ ...base.lines[0], currency: 'USD' }, base.lines[1]] });
    await reject({ ...base, entryDate: '2026-02-30' });
    await reject({ ...base, lines: [{ ...base.lines[0], accountId: 'not-a-uuid' }, base.lines[1]] });
  });

  it('the original knows its reversal; a reversal is not reversed', async () => {
    const first = await exec('journal.post', { id: (await exec('journal.draft.create', draftInput()))['id'] });
    expect(first['reversedByEntryId']).toBeNull();
    const reversal = await exec('journal.reverse', { id: first['id'] });
    expect(reversal['reversedByEntryId']).toBeNull();
    expect((await exec('journal.get', { id: first['id'] }))['reversedByEntryId']).toBe(reversal['id']);
    const listed = (await exec('journal.list', {}))['entries'] as Array<{ id: string; reversedByEntryId: string | null }>;
    expect(listed.map((entry) => [entry.id, entry.reversedByEntryId])).toEqual([[first['id'], reversal['id']], [reversal['id'], null]]);
    expect(await s.executor.execute('journal.reverse', { id: reversal['id'] }, context(user))).toMatchObject({ reason: 'domain_error', code: 'reversal_not_reversible' });
    expect(await s.repository.listEntries({ limit: 10, order: 'oldest' })).toHaveLength(2);
  });

  it('refuses the reversal of an entry of a closed year even when it is dated in an open year', async () => {
    const posted = await exec('journal.post', { id: (await exec('journal.draft.create', draftInput()))['id'] });
    await s.repository.closeFiscalYear(2026, { imported: false });
    expect(await s.executor.execute('journal.reverse', { id: posted['id'], entryDate: '2027-02-01' }, context(user))).toMatchObject({ reason: 'domain_error', code: 'period_closed' });
    expect(await s.repository.listEntries({ limit: 10, order: 'oldest' })).toHaveLength(1);
  });

  it('a closed fiscal year leaves no draft behind and the entry stays reversible', async () => {
    const posted = await exec('journal.post', { id: (await exec('journal.draft.create', draftInput()))['id'] });
    await s.repository.closeFiscalYear(2026, { imported: false });
    expect(await s.executor.execute('journal.reverse', { id: posted['id'] }, context(user))).toMatchObject({ reason: 'domain_error', code: 'period_closed' });
    expect(await s.repository.listEntries({ limit: 10, order: 'oldest' })).toHaveLength(1);
    expect((await exec('journal.get', { id: posted['id'] }))['reversedByEntryId']).toBeNull();
  });

  it('drafts, posts with gapless numbers, reverses once and audits every write', async () => {
    const first = await exec('journal.draft.create', draftInput());
    expect(first).toMatchObject({ status: 'draft', sequenceNo: null });
    const posted = await exec('journal.post', { id: first['id'] });
    expect(posted).toMatchObject({ status: 'posted', sequenceNo: 1 });
    expect(await s.executor.execute('journal.post', { id: first['id'] }, context(user))).toMatchObject({ reason: 'domain_error', code: 'not_a_draft' });

    const reversal = await exec('journal.reverse', { id: first['id'], description: 'cancelled' });
    expect(reversal).toMatchObject({ sequenceNo: 2, reversesEntryId: first['id'], description: 'cancelled' });
    expect(reversal['lines'].map((l: { amount: number }) => l.amount)).toEqual([-1000, 1000]);
    expect(await s.executor.execute('journal.reverse', { id: first['id'] }, context(user))).toMatchObject({ reason: 'domain_error', code: 'already_reversed' });
    expect(await s.executor.execute('journal.reverse', { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }, context(user))).toMatchObject({ reason: 'domain_error', code: 'not_found' });

    expect((await exec('journal.list', { status: 'posted' }))['entries']).toHaveLength(2);
    expect((await exec('journal.list', { limit: 1 }))['nextAfterId']).toBe(first['id']);
    expect(await exec('audit.verify', {})).toEqual({ intact: true, eventCount: 5, firstBrokenSeq: null });
  });

  it('journal.list keeps entries by debit total, before paging', async () => {
    for (const amount of [500, 1000, 1000, 2500]) {
      const draft = await exec('journal.draft.create', { ...draftInput(), lines: [{ accountId: bank, amount, currency: 'EUR' }, { accountId: sales, amount: -amount, currency: 'EUR' }] });
      await exec('journal.post', { id: draft['id'] });
    }
    const totals = async (input: Record<string, unknown>) => ((await exec('journal.list', input))['entries'] as Array<{ debitTotals: Array<{ amount: number }> }>).map((entry) => entry.debitTotals[0]?.amount);
    expect(await totals({ amountFrom: 1000, amountTo: 1000 })).toEqual([1000, 1000]);
    expect(await totals({ amountFrom: 1000 })).toEqual([1000, 1000, 2500]);
    expect(await totals({ amountTo: 999 })).toEqual([500]);
    const first = await exec('journal.list', { amountFrom: 1000, limit: 2 });
    expect(first['entries']).toHaveLength(2);
    const second = await exec('journal.list', { amountFrom: 1000, limit: 2, afterId: first['nextAfterId'] });
    expect((second['entries'] as Array<{ debitTotals: Array<{ amount: number }> }>).map((entry) => entry.debitTotals[0]?.amount)).toEqual([2500]);
  });

  it('discards drafts but not posted entries, and archives accounts', async () => {
    const draft = await exec('journal.draft.create', draftInput());
    expect(await exec('journal.draft.discard', { id: draft['id'] })).toEqual({ id: draft['id'] });
    expect(await s.executor.execute('journal.get', { id: draft['id'] }, context(user))).toMatchObject({ reason: 'domain_error', code: 'not_found' });
    const kept = await exec('journal.draft.create', draftInput());
    await exec('journal.post', { id: kept['id'] });
    expect(await s.executor.execute('journal.draft.discard', { id: kept['id'] }, context(user))).toMatchObject({ reason: 'domain_error', code: 'not_a_draft' });

    await exec('account.set_active', { id: sales, active: false });
    expect((await exec('account.list', {}))['accounts']).toHaveLength(1);
    expect((await exec('account.list', { activeOnly: false }))['accounts']).toHaveLength(2);
    expect(await s.executor.execute('journal.draft.create', draftInput(), context(user))).toMatchObject({ reason: 'domain_error', code: 'inactive_account' });
    expect(await s.executor.execute('journal.reverse', { id: kept['id'] }, context(user))).toMatchObject({ status: 'executed', output: { reversesEntryId: kept['id'] } });
    expect(await s.executor.execute('account.create', { key: 'bank', name: 'again', kind: 'asset' }, context(user))).toMatchObject({ reason: 'domain_error', code: 'duplicate_account_key' });
  });

  it('holds an agent posting and reversal for a human, with a preview', async () => {
    const draft = await exec('journal.draft.create', draftInput(), agent);
    const held = await s.executor.execute('journal.post', { id: draft['id'] }, context(agent));
    expect(held).toMatchObject({ status: 'confirmation_required', preview: { wouldPost: { id: draft['id'], status: 'draft' } } });
    if (held.status !== 'confirmation_required') return;
    expect(await s.executor.approve(held.pendingActionId, context(user))).toMatchObject({ status: 'executed' });
    const heldReversal = await s.executor.execute('journal.reverse', { id: draft['id'] }, context(agent));
    expect(heldReversal).toMatchObject({ status: 'confirmation_required', preview: { mirroredLines: [{ amount: -1000 }, { amount: 1000 }] } });
    // a preview of an impossible posting is refused, not queued
    expect(await s.executor.execute('journal.post', { id: draft['id'] }, context(agent))).toMatchObject({ reason: 'preview_failed' });
  });
});

describe('chart.install_template (in memory)', () => {
  const template = () => ({
    locale: 'en',
    accounts: [
      { key: 'XX:ea.bank', kind: 'asset', labels: { en: 'Bank', de: 'Bank' }, systemRole: 'bank', visibleInSimpleMode: false },
      { key: 'XX:ea.travel_trains', kind: 'expense', labels: { en: 'Train tickets' }, parentKey: 'XX:ea.travel', visibleInSimpleMode: true },
      { key: 'XX:ea.travel', kind: 'expense', labels: { en: 'Travel' }, defaultTaxCode: 'XX:vat.std', visibleInSimpleMode: true },
      {
        key: 'XX:ea.meals',
        kind: 'expense',
        labels: { en: 'Business meals' },
        deductibleBasisPoints: 5000,
        visibleInSimpleMode: true,
        // fields the ledger does not store are accepted and dropped
        reportLines: [{ formKey: 'XX:F1', formVersion: '1', lineKey: '7' }],
      },
    ],
    systemAccounts: { bank: 'XX:ea.bank' },
  });
  let s: ReturnType<typeof setup>;
  const install = async (input: unknown) => {
    const result = await s.executor.execute('chart.install_template', input, context(user));
    if (result.status !== 'executed') throw new Error(JSON.stringify(result));
    return result.output as { created: Array<Record<string, any>>; existing: number };
  };
  beforeEach(() => {
    s = setup();
  });


  it('gives an installed account without a default tax code the one the template names now, and never replaces one that is set', async () => {
    await install(template());
    const next: { locale: string; accounts: Array<Record<string, unknown>>; systemAccounts: Record<string, string> } = template();
    next.accounts = next.accounts.map((spec) => (spec.key === 'XX:ea.meals' ? { ...spec, defaultTaxCode: 'XX:vat.none' } : spec.key === 'XX:ea.travel' ? { ...spec, defaultTaxCode: 'XX:vat.changed' } : spec));
    const held = await s.executor.execute('chart.install_template', next, context(agent));
    expect(held).toMatchObject({ status: 'confirmation_required', preview: { wouldCreate: [], wouldUpdate: [{ key: 'xx:ea.meals', defaultTaxCode: 'XX:vat.none' }] } });
    const again = (await install(next)) as unknown as { created: unknown[]; existing: number; updated: Array<Record<string, any>> };
    expect(again.created).toHaveLength(0);
    expect(again.updated.map((a) => a['key'])).toEqual(['xx:ea.meals']);
    const byKey = new Map((await s.repository.listAccounts({ activeOnly: false })).map((account) => [account.templateKey, account]));
    expect(byKey.get('XX:ea.meals')?.defaultTaxCode).toBe('XX:vat.none');
    expect(byKey.get('XX:ea.travel')?.defaultTaxCode).toBe('XX:vat.std');
    // a second run changes nothing more
    expect(((await install(next)) as unknown as { updated: unknown[] }).updated).toHaveLength(0);
  });

  it('holds an agent install for a human and shows what would be created', async () => {
    const held = await s.executor.execute('chart.install_template', template(), context(agent));
    expect(held).toMatchObject({ status: 'confirmation_required', preview: { existing: 0 } });
    if (held.status !== 'confirmation_required') return;
    expect((held.preview as { wouldCreate: Array<{ key: string }> }).wouldCreate.map((a) => a.key)).toEqual([
      'xx:ea.bank', 'xx:ea.travel', 'xx:ea.travel_trains', 'xx:ea.meals',
    ]);
    expect(await s.repository.listAccounts({ activeOnly: false })).toHaveLength(0);
    expect(await s.executor.approve(held.pendingActionId, context(user))).toMatchObject({ status: 'executed' });
    expect(await s.repository.listAccounts({ activeOnly: false })).toHaveLength(4);
  });
  it('creates the accounts parents first, with their template fields, and audits the command', async () => {
    const result = await install(template());
    expect(result.existing).toBe(0);
    expect(result.created.map((a) => a['templateKey'])).toEqual(['XX:ea.bank', 'XX:ea.travel', 'XX:ea.travel_trains', 'XX:ea.meals']);
    const accounts = new Map(result.created.map((a) => [a['templateKey'], a]));
    expect(accounts.get('XX:ea.bank')).toMatchObject({ key: 'xx:ea.bank', name: 'Bank', systemRole: 'bank', visibleInSimpleMode: false, deductibleBp: 10_000, parentId: null });
    expect(accounts.get('XX:ea.travel')).toMatchObject({ defaultTaxCode: 'XX:vat.std', visibleInSimpleMode: true });
    expect(accounts.get('XX:ea.travel_trains')?.['parentId']).toBe(accounts.get('XX:ea.travel')?.['id']);
    expect(accounts.get('XX:ea.meals')).toMatchObject({ deductibleBp: 5000 });
    expect(s.audit.events(ORG).map((e) => e.command)).toEqual(['chart.install_template']);
  });

  it('is idempotent: a second run creates nothing and never renames or reactivates', async () => {
    const first = await install(template());
    const bank = first.created.find((a) => a['templateKey'] === 'XX:ea.bank') as Record<string, any>;
    await s.executor.execute('account.set_active', { id: bank['id'], active: false }, context(user));
    const renamed = template();
    renamed.accounts[0] = { ...renamed.accounts[0], labels: { en: 'Renamed' } } as (typeof renamed.accounts)[number];
    const second = await install(renamed);
    expect(second).toEqual({ created: [], existing: 4, updated: [] });
    const all = (await s.repository.listAccounts({ activeOnly: false })).filter((a) => a.templateKey === 'XX:ea.bank');
    expect(all).toMatchObject([{ name: 'Bank', active: false }]);
  });

  it('adds only what is missing when the template grows', async () => {
    await install(template());
    const bigger = template();
    bigger.accounts.push({ key: 'XX:ea.post', kind: 'expense', labels: { en: 'Postage' }, visibleInSimpleMode: true } as (typeof bigger.accounts)[number]);
    const result = await install(bigger);
    expect(result.created.map((a) => a['templateKey'])).toEqual(['XX:ea.post']);
    expect(result.existing).toBe(4);
  });

  it('refuses inconsistent templates', async () => {
    const reject = async (input: unknown) =>
      expect(await s.executor.execute('chart.install_template', input, context(user))).toMatchObject({ status: 'rejected', reason: 'invalid_input' });
    const base = template();
    await reject({ ...base, locale: 'fr' });
    await reject({ ...base, accounts: [...base.accounts, base.accounts[0]] });
    await reject({ ...base, accounts: [{ ...base.accounts[1], parentKey: 'XX:ea.missing' }] });
    await reject({ ...base, accounts: [{ ...base.accounts[2], kind: 'income' }, { ...base.accounts[1] }] });
    await reject({ ...base, systemAccounts: {} });
    await reject({ ...base, systemAccounts: { bank: 'XX:ea.meals' } });
    await reject({ ...base, accounts: [{ ...base.accounts[2], parentKey: 'XX:ea.travel_trains' }, base.accounts[1]] });
    await reject({ ...base, accounts: [{ ...base.accounts[3], deductibleBasisPoints: 10_001 }], systemAccounts: {} });
    await reject({ ...base, accounts: [{ ...base.accounts[3], key: 'bad key' }], systemAccounts: {} });
    expect(await s.repository.listAccounts({ activeOnly: false })).toEqual([]);
  });

  it('refuses a system role that another account already holds', async () => {
    await s.repository.createAccount({ key: 'my-bank', name: 'Mine', kind: 'asset', systemRole: 'bank' });
    expect(await s.executor.execute('chart.install_template', template(), context(user))).toMatchObject({ reason: 'domain_error', code: 'duplicate_system_role' });
  });
});
