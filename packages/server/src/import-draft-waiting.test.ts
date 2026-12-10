/**
 * Documents of the list that only WAIT for an input of the person (the foreign-currency choice, the account or the invoice mapping): `waitsFor`, the
 * `waiting` filter and counts, and what a group, a single decision and the way back do with them. The data is invented.
 */
import { join } from 'node:path';
import { openYearExport, writeExport } from '@marie/import-sevdesk/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importDraftEnv, leaveOutAll, type ImportDraftEnv } from './import-draft-setup.js';

const reasonOf = async (result: ReturnType<ImportDraftEnv['attempt']>): Promise<string | undefined> => {
  const outcome = await result;
  return outcome.status === 'rejected' ? (outcome.code ?? outcome.reason) : undefined;
};

describe('documents that wait for an input', () => {
  let env: ImportDraftEnv;
  const list = async (input: Record<string, unknown> = {}) => env.run('import_draft.list_exceptions', { limit: 500, ...input });
  const items = async (input: Record<string, unknown> = {}) => (await list(input))['items'] as any[];
  const key = (item: any) => ({ sourceKind: item.sourceKind, sourceId: item.sourceId });

  beforeAll(async () => {
    env = await importDraftEnv();
    await writeExport(
      join(env.orgRoot, 'waiting'),
      openYearExport((b) => {
        b.voucher({ id: 7090, date: '2026-09-01', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 101, rate: 0, net: 5000 }], file: null });
        b.invoice({ id: 8001, date: '2026-03-01', status: '200', positions: [{ rate: 20, net: 10000 }] });
      }),
    );
    await env.run('import_draft.set_source', { exportName: 'waiting' });
    await env.run('import_draft.set_scope', { cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: false });
  });
  afterAll(() => env.dispose());

  it('names what each document waits for, and counts the waiting part of a group', async () => {
    const all = await items();
    const foreign = all.find((item) => item.sourceId === '7090');
    expect(foreign).toMatchObject({ reason: 'currency_foreign_choice_missing', waitsFor: 'foreign_currency' });
    const later = all.filter((item) => item.reason === 'document_in_open_year');
    expect(later.some((item) => item.sourceKind === 'voucher')).toBe(true);
    expect(later.find((item) => item.sourceKind === 'invoice')).toBeDefined();
    for (const item of later) expect(item.waitsFor).toBe(item.sourceKind === 'voucher' ? 'account_mapping' : 'invoice_mapping');
    // everything else falls out for good
    for (const item of all.filter((entry) => entry.reason !== 'document_in_open_year' && entry.reason !== 'currency_foreign_choice_missing')) expect(item.waitsFor).toBeNull();

    const groups = (await list())['groups'] as Array<{ reason: string; total: number; undecided: number; waiting: { total: number; undecided: number; waitsFor: string[] } }>;
    const currency = groups.find((group) => group.reason === 'currency_foreign_choice_missing');
    // it cannot be decided, so it is not undecided
    expect(currency).toMatchObject({ total: 1, undecided: 0, waiting: { total: 1, undecided: 0, waitsFor: ['foreign_currency'] } });
    const open = groups.find((group) => group.reason === 'document_in_open_year');
    expect(open?.waiting.waitsFor).toEqual(['account_mapping', 'invoice_mapping']);
    expect(open?.waiting).toMatchObject({ total: later.length, undecided: later.length });
    expect(groups.filter((group) => group.waiting.total === 0).every((group) => group.waiting.waitsFor.length === 0)).toBe(true);

    expect((await list({ waiting: true }))['total']).toBe(1 + later.length);
    expect((await list({ waiting: false }))['total']).toBe(all.length - 1 - later.length);
    // the draft and the preview do not count the foreign-currency voucher as undecided
    const undecided = (await env.run('import_draft.get'))['undecided'] as number;
    expect(undecided).toBe(all.filter((item) => item.decision === null).length - 1);
    expect((await env.run('import_draft.preview'))['undecided']).toBe(undecided);
  });

  it('takes no decision for the foreign-currency choice, singly or in a group', async () => {
    const foreign = (await items()).find((item) => item.sourceId === '7090');
    const decision = { ...key(foreign), reason: foreign.reason, choice: 'leave_out' };
    expect(await reasonOf(env.attempt('import_draft.decide', { decisions: [decision] }))).toBe('import_decision_waiting_for_foreign_currency');
    expect((await env.run('import_draft.decide', { reason: foreign.reason, choice: 'leave_out' }))['decided']).toEqual([]);
    expect((await env.run('import_draft.decide', { reason: foreign.reason, choice: 'leave_out', waiting: true }))['decided']).toEqual([]);
    expect((await env.run('import_draft.get'))['decisions']).toMatchObject({ stored: 0 });
  });

  it('leaves the documents that wait for a mapping out of every group and the bulk way back, unless asked by their own call', async () => {
    const waiting = await items({ reason: 'document_in_open_year' });
    expect(waiting.length).toBeGreaterThan(1);
    // the bulk confirmation of "stays in the old system" does not reach them
    const stay = await env.run('import_draft.decide', { choice: 'leave_out', alternative: false });
    expect(stay['decided'].some((entry: any) => entry.reason === 'document_in_open_year' || entry.reason === 'currency_foreign_choice_missing')).toBe(false);
    expect((await items({ alternative: false })).some((item) => item.waitsFor !== null)).toBe(false);
    expect((await env.run('import_draft.decide', { reason: 'document_in_open_year', choice: 'leave_out' }))['decided']).toEqual([]);
    // the group of its reason with `waiting: true`
    const knowingly = await env.run('import_draft.decide', { reason: 'document_in_open_year', choice: 'leave_out', waiting: true });
    expect(knowingly['decided']).toHaveLength(waiting.length);
    expect((await items({ reason: 'document_in_open_year' })).every((item) => item.decision === 'leave_out')).toBe(true);
    expect(await reasonOf(env.attempt('import_draft.decide', { choice: 'leave_out', alternative: false, waiting: true }))).toBe('import_decision_input');
    // the way back of the stay part does not touch them, the one of the waiting part does
    const back = await env.run('import_draft.undecide', { alternative: false });
    expect(back['removed'].some((entry: any) => waiting.some((item) => item.sourceId === entry.sourceId && item.sourceKind === entry.sourceKind))).toBe(false);
    expect((await items({ reason: 'document_in_open_year' })).every((item) => item.decision === 'leave_out')).toBe(true);
    const taken = await env.run('import_draft.undecide', { waiting: true });
    expect(taken['removed']).toHaveLength(waiting.length);
    expect((await items({ reason: 'document_in_open_year' })).every((item) => item.decision === null)).toBe(true);
    expect(await reasonOf(env.attempt('import_draft.undecide', { waiting: true, alternative: false }))).toBe('import_decision_input');
    // a single document of that kind can be left out by its own call
    const one = waiting[0];
    await env.run('import_draft.decide', { decisions: [{ ...key(one), reason: one.reason, choice: 'leave_out' }] });
    expect((await items({ reason: 'document_in_open_year', decided: true })).map((item) => item.sourceId)).toEqual([one.sourceId]);
    await env.run('import_draft.undecide', { keys: [key(one)] });
  });

  it('lets a leave-out decision of a waiting document become stale once its reason changes (the foreign-currency choice)', async () => {
    const draft = await env.repository.find();
    const foreign = (await items()).find((item) => item.sourceId === '7090');
    // a decision of the foreign voucher as an older version of the program could have stored it
    await env.repository.putDecisions(draft?.id as string, [{ ...key(foreign), reason: foreign.reason, choice: 'leave_out' }]);
    expect((await env.run('import_draft.preview'))['decisions']).toMatchObject({ stored: 1, stale: 0 });
    await env.run('import_draft.set_foreign_currency', { foreignCurrencyOpenYears: 'marie' });
    const changed = (await items()).find((item) => item.sourceId === '7090');
    // the reason changed, so the stored decision no longer counts: the document is undecided under its new reason
    expect(changed.reason).not.toBe('currency_foreign_choice_missing');
    expect(changed).toMatchObject({ decision: null });
    expect((await env.run('import_draft.preview'))['decisions']).toMatchObject({ stored: 1, stale: 1 });
    await env.run('import_draft.undecide', { keys: [key(foreign)] });
  });

  it('does not wait for a mapping that is applied', async () => {
    const form = await env.run('import_draft.account_mapping');
    const decided = form['rows'].map((entry: any) => (entry['taxCodes'].length > 0 ? { ...entry['row'], target: 'receipt', category: entry['categories'][0].key, taxCodeKey: entry['taxCodes'][0].key } : { ...entry['row'], target: 'not_an_expense', category: null, taxCodeKey: null }));
    expect(await env.run('import_draft.set_account_mapping', { mapping: { version: 2, until: form['until'], closedThrough: form['closedThroughYear'], combinations: decided } })).toMatchObject({ state: 'ok' });
    const all = await items();
    expect(all.some((item) => item.waitsFor === 'account_mapping')).toBe(false);
    // every voucher of an open year gets an outcome of the mapping: its reason is replaced, none keeps `document_in_open_year`
    expect(all.some((item) => item.sourceKind === 'voucher' && item.reason === 'document_in_open_year')).toBe(false);
    expect(all.find((item) => item.sourceKind === 'invoice' && item.reason === 'document_in_open_year')?.waitsFor).toBe('invoice_mapping');
    // the whole list can be settled
    await leaveOutAll(env.run);
    expect((await env.run('import_draft.get'))['undecided']).toBe(0);
  });
});
