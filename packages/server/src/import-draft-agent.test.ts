/**
 * What an agent may do for the import mappings (ADR-0038, slice 2): read the context of the combinations (names and texts, no amounts, recorded in
 * the file access log) and write proposals, never decisions. Over an in-memory draft store and a synthetic export.
 */
import { join } from 'node:path';
import type { Actor } from '@marie/core';
import { openYearExport, writeExport } from '@marie/import-sevdesk/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ORG, importDraftEnv, type ImportDraftEnv } from './import-draft-setup.js';

type Row = Record<string, any>;

const agent = (scopes: readonly string[]): Actor => ({ type: 'agent', id: 'client-1', onBehalfOfUserId: 'u1', grantId: 'grant-1', scopes: new Set(scopes) });
const proposer = agent(['import:read', 'import:write']);

const reasonOf = async (result: ReturnType<ImportDraftEnv['attempt']>): Promise<{ code: string | undefined; message: string }> => {
  const outcome = await result;
  if (outcome.status !== 'rejected') throw new Error(`not rejected: ${JSON.stringify(outcome)}`);
  return { code: outcome.code ?? outcome.reason, message: JSON.stringify(outcome) };
};

describe('the agent commands of the import mappings', () => {
  let env: ImportDraftEnv;
  beforeAll(async () => {
    env = await importDraftEnv({ standardAccounts: [] });
    await writeExport(
      join(env.orgRoot, 'agent'),
      openYearExport((b) => {
        b.contact({ id: 33, name: 'Thud Handels GmbH' }).contact({ id: 34, name: 'Blorp KG' });
        // account 103 (rate 10, tax set 55) is used by 7006 already; more vouchers on account 101 at 20 % with seven suppliers
        const suppliers: Array<[string, number]> = [['Alpha Papier', 3], ['Beta Toner', 2], ['Gamma', 1], ['Delta', 1], ['Epsilon', 1], ['Zeta', 1], ['Eta', 1]];
        let id = 7100;
        for (const [name, times] of suppliers) {
          for (let n = 0; n < times; n += 1) {
            id += 1;
            b.voucher({ id, date: '2026-08-02', status: '100', supplier: name, positions: [{ account: 101, rate: 20, net: 1234, comment: n === 0 ? `Text ${name}` : 'Bürobedarf Marke Foo' }] });
          }
        }
        b.invoice({ id: 8001, date: '2026-03-01', status: '200', number: 'RE-2026-0001', contact: 33, positions: [{ rate: 20, net: 10000 }, { rate: 20, net: 5000, text: 'Beratung' }] });
        b.invoice({ id: 8002, date: '2026-04-01', status: '200', number: 'RE-2026-0002', contact: 34, positions: [{ rate: 10, net: 5000 }] });
        b.invoice({ id: 8003, date: '2026-05-01', status: '200', number: 'RE-2026-0003', contact: 33, positions: [{ rate: 20, net: 100 }] });
      }),
    );
    await env.run('import_draft.set_source', { exportName: 'agent' });
    await env.run('import_draft.set_scope', { cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: false });
  });
  afterAll(() => env.dispose());

  const version = async (): Promise<number> => (await env.run('import_draft.get'))['draft'].version;
  const accountForm = () => env.run('import_draft.account_mapping');
  const accountRow = (form: Row, accountId: string, ratePercent: number): Row => form['rows'].find((item: Row) => item['row']['accountId'] === accountId && item['row']['ratePercent'] === ratePercent);
  const identity = (row: Row) => ({ accountId: row['row']['accountId'], taxType: row['row']['taxType'], taxSetId: row['row']['taxSetId'], ratePercent: row['row']['ratePercent'] });
  const propose = (row: Row, over: Row = {}) => ({ ...identity(row), target: 'receipt', category: 'AT:ea.office_supplies', taxCodeKey: 'AT:vat.standard', reason: 'Papier und Toner', ...over });

  describe('the context', () => {
    it('gives per combination the five most frequent names and texts, with counts and without any amount', async () => {
      const context = await env.run('import_draft.account_mapping_context', {}, proposer);
      const form = await accountForm();
      expect(context['rows']).toHaveLength(form['rows'].length);
      const row = context['rows'].find((item: Row) => item['accountId'] === '101' && item['ratePercent'] === 20);
      expect(row['names']).toHaveLength(5);
      // the voucher of the standard export come first (the supplier of all of them), then ours by count
      expect(row['names'].slice(0, 3)).toEqual([{ text: 'Zzyzx Papier', count: expect.any(Number) }, { text: 'Alpha Papier', count: 3 }, { text: 'Beta Toner', count: 2 }]);
      // the ties come in alphabetical order, the rest is cut off
      expect(row['names'].slice(3).map((name: Row) => name['text'])).toEqual(['Delta', 'Epsilon']);
      expect(row['positionTexts'].length).toBeLessThanOrEqual(5);
      expect(row['positionTexts'][0]).toEqual({ text: 'Bürobedarf Marke Foo', count: expect.any(Number) });
      // only the key fields, names and texts: no amount, no number, no date
      for (const item of context['rows']) expect(Object.keys(item).filter((key) => key !== 'direction').sort()).toEqual(['accountId', 'names', 'positionTexts', 'ratePercent', 'taxSetId', 'taxType']);
      const text = JSON.stringify(context);
      expect(text).not.toMatch(/1234|12\.34|RE-2026|2026-0/);
    });

    it('the invoice mapping context names the customers', async () => {
      const context = await env.run('import_draft.invoice_mapping_context', {}, proposer);
      const standard = context['rows'].find((item: Row) => item['ratePercent'] === 20);
      expect(standard['names']).toEqual([{ text: 'Thud Handels GmbH', count: 3 }]);
      for (const item of context['rows']) expect(Object.keys(item).sort()).toEqual(['names', 'positionTexts', 'ratePercent', 'smallSettlement', 'taxSetId', 'taxType']);
      expect(context['rows'].find((item: Row) => item['ratePercent'] === 10)['names']).toEqual([{ text: 'Blorp KG', count: 1 }]);
    });

    it('is recorded in the file access log without the content, and needs the read scope', async () => {
      const before = env.accessLog.entries.length;
      await env.run('import_draft.account_mapping_context', {}, proposer);
      await env.run('import_draft.invoice_mapping_context', {}, proposer);
      const added = env.accessLog.entries.slice(before);
      expect(added).toHaveLength(2);
      for (const entry of added) {
        expect(entry).toMatchObject({ kind: 'import_context', actorType: 'agent', actorId: 'client-1', grantId: 'grant-1', onBehalfOfUserId: 'u1', channel: 'api', organizationId: ORG });
        expect(entry.fileId).toBeUndefined();
        expect(entry.receiptId ?? entry.documentId ?? entry.bankStatementId).toBeUndefined();
        expect(JSON.stringify(entry)).not.toContain('Alpha');
      }
      const writer = agent(['import:write']);
      expect((await reasonOf(env.attempt('import_draft.account_mapping_context', {}, writer))).code).toBe('forbidden');
      expect(env.accessLog.entries.length).toBe(before + 2);
    });
  });

  describe('the positions of a combination', () => {
    it('lists the single positions as many as the row counts, newest first, and logs the read', async () => {
      const form = await accountForm();
      const row = accountRow(form, '101', 20);
      const before = env.accessLog.entries.length;
      const found = await env.run('import_draft.account_mapping_positions', identity(row), proposer);
      expect(found['total']).toBe(row['row']['positions']);
      expect(found['truncated']).toBe(false);
      expect(found['positions']).toHaveLength(row['row']['positions']);
      const dates = found['positions'].map((position: Row) => position['date']);
      expect(dates).toEqual([...dates].sort().reverse());
      expect(found['positions'].find((position: Row) => position['supplierName'] === 'Alpha Papier')).toMatchObject({ net: 1234, tax: 247, gross: 1481, currency: 'EUR', date: '2026-08-02', payment: 'none' });
      expect(env.accessLog.entries.slice(before)).toMatchObject([{ kind: 'import_context', actorType: 'agent', channel: 'api' }]);
      expect(JSON.stringify(env.accessLog.entries.slice(before))).not.toContain('Alpha');
    });

    it('gives an empty list for a combination it does not know, and needs the read scope', async () => {
      expect(await env.run('import_draft.account_mapping_positions', { accountId: 'nope', taxType: 'custom', taxSetId: null, ratePercent: 20 }, proposer)).toEqual({ total: 0, truncated: false, positions: [] });
      expect(await env.run('import_draft.account_mapping_positions', { accountId: '101', taxType: 'custom', taxSetId: null, ratePercent: 20.123 }, proposer)).toMatchObject({ total: 0 });
      expect((await reasonOf(env.attempt('import_draft.account_mapping_positions', { accountId: '101', taxType: 'custom', taxSetId: null, ratePercent: 20 }, agent(['import:write'])))).code).toBe('forbidden');
    });
  });

  describe('proposing the account mapping', () => {
    it('stores a proposal of origin agent for an open combination, and nothing else changes', async () => {
      const form = await accountForm();
      const target = accountRow(form, '101', 20);
      const expectedVersion = await version();
      const out = await env.run('import_draft.propose_account_mapping', { rows: [propose(target)], expectedVersion }, proposer);
      expect(out).toMatchObject({ written: 1, skippedDecided: { count: 0, rows: [] }, skippedUnknown: { count: 0, rows: [] }, version: expectedVersion + 1 });
      expect(out['problems']).toEqual(expect.arrayContaining([{ code: 'account_mapping_proposal_open', count: 1 }]));
      const again = accountRow(await accountForm(), '101', 20);
      expect(again).toMatchObject({ state: 'proposal', computed: false, groupable: false, row: { origin: 'agent', reason: 'Papier und Toner', confirmed: false, category: 'AT:ea.office_supplies', taxCodeKey: 'AT:vat.standard' } });
    });

    it('overwrites its own earlier proposal, but never a decision, and reports what it skipped', async () => {
      let form = await accountForm();
      const decidedRow = accountRow(form, '103', 10);
      // the person decides 103 (10 %)
      const decision = { ...decidedRow['row'], category: 'AT:ea.office_supplies', taxCodeKey: decidedRow['taxCodes'][0]?.key ?? 'AT:vat.reduced', origin: 'person', reason: null, confirmed: true };
      const stored = accountRow(form, '101', 20)['row'];
      await env.run('import_draft.set_account_mapping', { mapping: { version: 2, until: form['until'], closedThrough: form['closedThroughYear'], combinations: [stored, decision] } });
      const expectedVersion = await version();
      const unknown = { accountId: 'nope', taxType: 'custom', taxSetId: null, ratePercent: 20, target: 'receipt', category: 'AT:ea.office_supplies', taxCodeKey: 'AT:vat.standard', reason: 'x' };
      const out = await env.run(
        'import_draft.propose_account_mapping',
        { rows: [propose(accountRow(form, '101', 20), { reason: 'noch einmal' }), propose(decidedRow, { category: 'AT:ea.vehicle_costs' }), unknown], expectedVersion },
        proposer,
      );
      expect(out).toMatchObject({ written: 1, skippedDecided: { count: 1, rows: [identity(decidedRow)] }, skippedUnknown: { count: 1, rows: [{ accountId: 'nope' }] } });
      form = await accountForm();
      expect(accountRow(form, '101', 20)['row']).toMatchObject({ origin: 'agent', reason: 'noch einmal', confirmed: false });
      expect(accountRow(form, '103', 10)).toMatchObject({ state: 'decided', row: { origin: 'person', confirmed: true, category: 'AT:ea.office_supplies' } });
    });

    it('refuses the whole call when one row is invalid, and stores nothing', async () => {
      const form = await accountForm();
      const expectedVersion = await version();
      const free = accountRow(form, '101', 0);
      const rows = [propose(accountRow(form, '101', 20), { reason: 'darf nicht ankommen' }), propose(free, { category: 'AT:ea.does_not_exist', reason: 'ungültig' })];
      const refused = await reasonOf(env.attempt('import_draft.propose_account_mapping', { rows, expectedVersion }, proposer));
      expect(refused.code).toBe('import_proposal_invalid');
      expect(refused.message).toContain('row 2: account_mapping_category_unknown');
      expect(await version()).toBe(expectedVersion);
      expect(accountRow(await accountForm(), '101', 0)).toMatchObject({ state: 'undecided', computed: false });
      expect(accountRow(await accountForm(), '101', 20)['row']).toMatchObject({ reason: 'noch einmal' });
      // a receipt row with only a category is incomplete, a target without a receipt must not carry a category
      expect((await reasonOf(env.attempt('import_draft.propose_account_mapping', { rows: [propose(free, { taxCodeKey: null })], expectedVersion }, proposer))).message).toContain('proposal_incomplete');
      expect((await reasonOf(env.attempt('import_draft.propose_account_mapping', { rows: [propose(free, { target: 'not_an_expense' })], expectedVersion }, proposer))).message).toContain('account_mapping_target_conflict');
      // the same combination twice
      expect((await reasonOf(env.attempt('import_draft.propose_account_mapping', { rows: [propose(accountRow(form, '101', 20)), propose(accountRow(form, '101', 20))], expectedVersion }, proposer))).message).toContain('row 2: duplicate_row');
      expect(await version()).toBe(expectedVersion);
    });

    it('takes a target without a receipt, keeps the rows stored before, and a reason is required', async () => {
      const form = await accountForm();
      const expectedVersion = await version();
      const free = accountRow(form, '101', 0);
      expect((await reasonOf(env.attempt('import_draft.propose_account_mapping', { rows: [{ ...propose(free), reason: '' }], expectedVersion }, proposer))).code).toBe('invalid_input');
      expect((await reasonOf(env.attempt('import_draft.propose_account_mapping', { rows: [propose(free, { reason: 'x'.repeat(201) })], expectedVersion }, proposer))).code).toBe('invalid_input');
      const out = await env.run('import_draft.propose_account_mapping', { rows: [propose(free, { target: 'not_an_expense', category: null, taxCodeKey: null, reason: 'Privatentnahme' })], expectedVersion }, proposer);
      expect(out['written']).toBe(1);
      const after = await accountForm();
      expect(accountRow(after, '101', 0)).toMatchObject({ state: 'proposal', row: { target: 'not_an_expense', origin: 'agent', confirmed: false } });
      // the decision of the person and the earlier proposal are still there
      expect(accountRow(after, '103', 10)['row']).toMatchObject({ origin: 'person', confirmed: true });
      expect(accountRow(after, '101', 20)['row']).toMatchObject({ origin: 'agent', reason: 'noch einmal', confirmed: false });
    });

    it('needs expectedVersion and refuses a stale one', async () => {
      const form = await accountForm();
      const row = propose(accountRow(form, '101', 20));
      expect((await reasonOf(env.attempt('import_draft.propose_account_mapping', { rows: [row] }, proposer))).code).toBe('invalid_input');
      const expectedVersion = await version();
      const stale = await reasonOf(env.attempt('import_draft.propose_account_mapping', { rows: [row], expectedVersion: expectedVersion - 1 }, proposer));
      expect(stale.code).toBe('import_draft_changed');
      expect(await version()).toBe(expectedVersion);
      expect((await reasonOf(env.attempt('import_draft.propose_account_mapping', { rows: [row], expectedVersion }, agent(['import:read'])))).code).toBe('forbidden');
    });

    it('writes counts only into the audit log', async () => {
      const events = env.audit.events(ORG).filter((event) => event.command === 'import_draft.propose_account_mapping');
      expect(events.length).toBeGreaterThan(0);
      const text = JSON.stringify(events);
      expect(text).not.toContain('Papier');
      expect(text).not.toContain('Alpha');
      expect(events[0]?.input).toMatchObject({ rows: expect.any(Number), expectedVersion: expect.any(Number) });
    });
  });

  describe('proposing the invoice mapping', () => {
    const invoiceForm = () => env.run('import_draft.invoice_mapping');
    const invoiceRow = (form: Row, ratePercent: number): Row => form['rows'].find((item: Row) => item['row']['ratePercent'] === ratePercent);
    const identityOf = (row: Row) => ({ taxType: row['row']['taxType'], taxSetId: row['row']['taxSetId'], smallSettlement: row['row']['smallSettlement'], ratePercent: row['row']['ratePercent'] });
    const invoicePropose = (row: Row, over: Row = {}) => ({ ...identityOf(row), category: 'AT:ea.revenue_services', taxCodeKey: row['taxCodes'][0]?.key, reason: 'Beratung', ...over });

    it('stores proposals, skips a decision, keeps the other rows and refuses an invalid row as a whole', async () => {
      let form = await invoiceForm();
      const standard = invoiceRow(form, 20);
      const reduced = invoiceRow(form, 10);
      // the person decides the 10 % row first
      const decision = { ...reduced['row'], category: 'AT:ea.revenue_services', taxCodeKey: reduced['taxCodes'][0].key, origin: 'person', reason: null, confirmed: true };
      await env.run('import_draft.set_invoice_mapping', { mapping: { version: 2, until: form['until'], closedThrough: form['closedThroughYear'], combinations: [decision] } });
      const expectedVersion = await version();

      const bad = await reasonOf(env.attempt('import_draft.propose_invoice_mapping', { rows: [invoicePropose(standard), invoicePropose(standard, { category: 'AT:ea.office_supplies' })], expectedVersion }, proposer));
      expect(bad.code).toBe('import_proposal_invalid');
      expect(await version()).toBe(expectedVersion);

      const out = await env.run('import_draft.propose_invoice_mapping', { rows: [invoicePropose(standard), invoicePropose(reduced, { reason: 'anders' })], expectedVersion }, proposer);
      expect(out).toMatchObject({ written: 1, skippedDecided: { count: 1, rows: [identityOf(reduced)] }, skippedUnknown: { count: 0 }, version: expectedVersion + 1 });
      expect(out['problems']).toEqual(expect.arrayContaining([{ code: 'invoice_mapping_proposal_open', count: 1 }]));
      form = await invoiceForm();
      expect(invoiceRow(form, 20)).toMatchObject({ state: 'proposal', computed: false, groupable: false, row: { origin: 'agent', reason: 'Beratung', confirmed: false } });
      expect(invoiceRow(form, 10)).toMatchObject({ state: 'decided', row: { origin: 'person', confirmed: true } });
    });

    it('needs expectedVersion, and an unknown combination is reported, not stored', async () => {
      const form = await invoiceForm();
      const standard = invoiceRow(form, 20);
      expect((await reasonOf(env.attempt('import_draft.propose_invoice_mapping', { rows: [invoicePropose(standard)] }, proposer))).code).toBe('invalid_input');
      const expectedVersion = await version();
      expect((await reasonOf(env.attempt('import_draft.propose_invoice_mapping', { rows: [invoicePropose(standard)], expectedVersion: expectedVersion + 5 }, proposer))).code).toBe('import_draft_changed');
      const out = await env.run('import_draft.propose_invoice_mapping', { rows: [invoicePropose(standard, { ratePercent: 13 })], expectedVersion }, proposer);
      expect(out).toMatchObject({ written: 0, skippedUnknown: { count: 1 }, version: expectedVersion });
    });
  });
});
