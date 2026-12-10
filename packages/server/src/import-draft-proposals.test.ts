/**
 * The proposals of the import mappings through the commands (ADR-0038, slice 1): what the read commands fill in, the origin, the reason and
 * the groupable flag; what a stored row keeps; that an open proposal stops the run; that the real standard table fits the country module.
 * The standard table of these tests is their own small fixture, never the real one.
 */
import { join } from 'node:path';
import { STANDARD_ACCOUNTS_AT, type StandardAccountEntry } from '@marie/import-sevdesk';
import { openYearExport, writeExport } from '@marie/import-sevdesk/testing';
import { austria } from '@marie/country-at';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importDraftEnv, type ImportDraftEnv } from './import-draft-setup.js';
import { openYearCountryOf } from './import-open-year-country.js';

const entry = (over: Partial<StandardAccountEntry> & Pick<StandardAccountEntry, 'id' | 'translationCode'>): StandardAccountEntry => ({
  name: null,
  skrAt: null,
  type: null,
  target: 'receipt',
  category: 'office_supplies',
  taxCodeKey: 'vat.standard',
  state: 'checked',
  note: null,
  ...over,
});
/** 101 is a built-in account with the entry's translation code; 103 has another code in the export than the table says. */
const TABLE: readonly StandardAccountEntry[] = [entry({ id: '101', translationCode: 'T_101' }), entry({ id: '103', translationCode: 'T_OTHER' })];

type Row = Record<string, any>;

describe('the proposals of the mappings', () => {
  let env: ImportDraftEnv;
  beforeAll(async () => {
    env = await importDraftEnv({ standardAccounts: TABLE });
    await writeExport(
      join(env.orgRoot, 'proposals'),
      openYearExport((b) => {
        for (const type of b.resources.accountingTypes as Row[]) {
          if (type['id'] === '101') type['translationCode'] = 'T_101';
          if (type['id'] === '103') type['translationCode'] = 'T_103';
        }
        b.invoice({ id: 8001, date: '2026-03-01', status: '200', number: 'RE-2026-0001', positions: [{ rate: 20, net: 10000 }] }).invoice({ id: 8002, date: '2026-04-01', status: '200', number: 'RE-2026-0002', positions: [{ rate: 10, net: 5000 }] });
      }),
    );
    await env.run('import_draft.set_source', { exportName: 'proposals' });
    await env.run('import_draft.set_scope', { cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: false });
  });
  afterAll(() => env.dispose());

  const accountFile = (form: Record<string, any>, rows: Row[]) => ({ version: 2, until: form['until'], closedThrough: form['closedThroughYear'], combinations: rows });
  const byAccount = (form: Record<string, any>, accountId: string, ratePercent: number): Row => form['rows'].find((item: Row) => item['row']['accountId'] === accountId && item['row']['ratePercent'] === ratePercent);

  it('account mapping: a built-in account of the table is proposed with origin standard; a translation code that differs gives no proposal', async () => {
    const form = await env.run('import_draft.account_mapping');
    const full = byAccount(form, '101', 20);
    expect(full).toMatchObject({
      state: 'proposal',
      computed: true,
      groupable: true,
      row: { origin: 'standard', reason: 'standard_checked', confirmed: false, target: 'receipt', category: 'AT:ea.office_supplies', taxCodeKey: 'AT:vat.standard' },
    });
    // 0 %: the standard code does not fit, so the proposal is partial
    expect(byAccount(form, '101', 0)).toMatchObject({ state: 'proposal', computed: true, row: { category: 'AT:ea.office_supplies', taxCodeKey: null, origin: 'standard' } });
    // the translation code of 103 in the export is not the table's: nothing is proposed
    expect(byAccount(form, '103', 10)).toMatchObject({ state: 'undecided', computed: false, groupable: false, row: { origin: 'person', confirmed: true, category: null, taxCodeKey: null } });
    // nothing is stored by reading
    expect(form['state']).toBe('missing');
    expect((await env.run('import_draft.get'))['mappings']['account']).toMatchObject({ state: 'missing' });
  });

  it('keeps a confirmed proposal as a decision of its origin, recomputes the others, and refuses the run while a stored proposal is open', async () => {
    const form = await env.run('import_draft.account_mapping');
    // the person confirms the complete proposal as it is and leaves everything else out
    const confirmed = { ...byAccount(form, '101', 20)['row'], confirmed: true };
    const saved = await env.run('import_draft.set_account_mapping', { mapping: accountFile(form, [confirmed]) });
    expect(saved).toMatchObject({ state: 'incomplete', problems: [{ code: 'account_mapping_undecided', count: 3 }] });
    let again = await env.run('import_draft.account_mapping');
    expect(byAccount(again, '101', 20)).toMatchObject({ state: 'decided', computed: false, groupable: false, row: { origin: 'standard', reason: 'standard_checked', confirmed: true, category: 'AT:ea.office_supplies' } });
    // the other combinations are still computed, not stored
    expect(byAccount(again, '101', 0)).toMatchObject({ state: 'proposal', computed: true });

    // a stored proposal (an agent's) is returned as it is and keeps the run from starting
    const agent = { ...byAccount(again, '103', 10)['row'], category: 'AT:ea.vehicle_costs', taxCodeKey: 'AT:vat.input.non_deductible', origin: 'agent', reason: 'looks like a trip', confirmed: false };
    const withAgent = await env.run('import_draft.set_account_mapping', { mapping: accountFile(form, [confirmed, agent]) });
    expect(withAgent['problems']).toEqual(expect.arrayContaining([{ code: 'account_mapping_proposal_open', count: 1 }]));
    again = await env.run('import_draft.account_mapping');
    expect(byAccount(again, '103', 10)).toMatchObject({ state: 'proposal', computed: false, groupable: false, row: { origin: 'agent', reason: 'looks like a trip', confirmed: false } });

    // confirmed, it is a decision of the agent's origin
    const agentConfirmed = { ...agent, confirmed: true };
    const done = await env.run('import_draft.set_account_mapping', { mapping: accountFile(form, [confirmed, agentConfirmed]) });
    expect(done['problems'].some((problem: Row) => problem['code'] === 'account_mapping_proposal_open')).toBe(false);
    expect(byAccount(await env.run('import_draft.account_mapping'), '103', 10)).toMatchObject({ row: { origin: 'agent', confirmed: true } });
  });

  it('reads a mapping of version 1 as decisions of the person', async () => {
    const form = await env.run('import_draft.account_mapping');
    const old = { version: 1, until: form['until'], closedThrough: form['closedThroughYear'], combinations: [{ ...(({ origin, reason, confirmed, ...rest }) => rest)(byAccount(form, '101', 20)['row']), category: 'AT:ea.office_supplies', taxCodeKey: 'AT:vat.standard' }] };
    await env.run('import_draft.set_account_mapping', { mapping: old });
    expect(byAccount(await env.run('import_draft.account_mapping'), '101', 20)).toMatchObject({ state: 'decided', row: { origin: 'person', reason: null, confirmed: true } });
  });

  it('invoice mapping: tax type default gets the category for services as a rule proposal', async () => {
    const form = await env.run('import_draft.invoice_mapping');
    expect(form['rows'].length).toBe(2);
    for (const item of form['rows']) {
      expect(item).toMatchObject({ state: 'proposal', computed: true, groupable: true, row: { origin: 'rule', reason: 'rule_default_services', confirmed: false, category: 'AT:ea.revenue_services' } });
    }
    const standardRate = form['rows'].find((item: Row) => item['row']['ratePercent'] === 20);
    expect(standardRate['row']['taxCodeKey']).toBe(standardRate['taxCodes'].length === 1 ? standardRate['taxCodes'][0]['key'] : null);

    // confirmed with a tax code of the person's choice: a decision of origin rule; the unconfirmed one is stored and keeps the run from starting
    const rows = form['rows'].map((item: Row) => ({ ...item['row'], taxCodeKey: item['taxCodes'][0]?.key ?? null }));
    const open = await env.run('import_draft.set_invoice_mapping', { mapping: { version: 2, until: form['until'], closedThrough: form['closedThroughYear'], combinations: rows } });
    expect(open['problems']).toEqual([{ code: 'invoice_mapping_proposal_open', count: 2 }]);
    const confirmed = await env.run('import_draft.set_invoice_mapping', { mapping: { version: 2, until: form['until'], closedThrough: form['closedThroughYear'], combinations: rows.map((row: Row) => ({ ...row, confirmed: true })) } });
    expect(confirmed['problems'].some((problem: Row) => problem['code'] === 'invoice_mapping_proposal_open')).toBe(false);
    expect((await env.run('import_draft.invoice_mapping'))['rows'][0]).toMatchObject({ computed: false, groupable: false, row: { origin: 'rule', reason: 'rule_default_services', confirmed: true } });
  });
});

describe('the real standard table', () => {
  /** Every key of the country's lists on some dates of its range. */
  const country = openYearCountryOf(austria);
  const dates = ['2025-06-01', '2026-06-01', '2027-06-01'];
  const categories = dates.flatMap((date) => country.expenseCategories(date).map((category) => category.key));
  const taxCodes = dates.flatMap((date) => country.taxCodes(date).map((code) => code.key));
  const endsWith = (key: string, suffix: string): boolean => key.endsWith(`.${suffix}`) || key.endsWith(`:${suffix}`);

  it('names only categories and tax codes the Austrian chart template and tax codes have', () => {
    for (const entry of STANDARD_ACCOUNTS_AT) {
      if (entry.category !== null) expect(categories.some((key) => endsWith(key, entry.category as string)), `${entry.id} ${entry.category}`).toBe(true);
      if (entry.taxCodeKey !== null) expect(taxCodes.some((key) => endsWith(key, entry.taxCodeKey as string)), `${entry.id} ${entry.taxCodeKey}`).toBe(true);
      // a target that is no receipt has neither
      if (entry.target !== null && entry.target !== 'receipt') expect([entry.category, entry.taxCodeKey]).toEqual([null, null]);
    }
  });
});

describe('the vehicles in the account mapping (ADR-0038, section 8)', () => {
  let env: ImportDraftEnv;
  const TABLE_WITH_VEHICLE: readonly StandardAccountEntry[] = [entry({ id: '101', translationCode: 'T_101', category: 'vehicle_costs', taxCodeKey: 'vat.input.non_deductible' })];
  beforeAll(async () => {
    env = await importDraftEnv({ standardAccounts: TABLE_WITH_VEHICLE });
    await writeExport(
      join(env.orgRoot, 'vehicles'),
      openYearExport((b) => {
        for (const type of b.resources.accountingTypes as Row[]) if (type['id'] === '101') type['translationCode'] = 'T_101';
      }),
    );
    await env.run('import_draft.set_source', { exportName: 'vehicles' });
    await env.run('import_draft.set_scope', { cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: false });
  });
  afterAll(() => env.dispose());

  const row101 = (form: Record<string, any>): Row => form['rows'].find((item: Row) => item['row']['accountId'] === '101' && item['row']['ratePercent'] === 20);

  it('asks for the vehicles, leaves the tax code open while none covers the dates, then follows the one vehicle that does', async () => {
    let form = await env.run('import_draft.account_mapping');
    expect(form).toMatchObject({ vehicleQuestion: true, vehicles: [] });
    expect(row101(form)).toMatchObject({ vehicle: 'none', state: 'proposal', row: { category: 'AT:ea.vehicle_costs', taxCodeKey: null } });

    const start = row101(form)['row']['firstDate'] as string;
    const car = (await env.run('vehicle.create', { name: 'Pkw', kind: 'passenger_car', from: start }))['vehicle'];
    form = await env.run('import_draft.account_mapping');
    expect(form['vehicles']).toHaveLength(1);
    expect(row101(form)).toMatchObject({ vehicle: 'covered', groupable: true, row: { origin: 'rule', reason: 'rule_vehicle_passenger_car', category: 'AT:ea.vehicle_costs', taxCodeKey: 'AT:vat.input.non_deductible', confirmed: false } });

    await env.run('vehicle.update', { id: car.id, kind: 'zero_emission' });
    expect(row101(await env.run('import_draft.account_mapping'))).toMatchObject({ vehicle: 'covered', row: { reason: 'rule_vehicle_zero_emission', category: 'AT:ea.vehicle_costs_zero_emission', taxCodeKey: 'AT:vat.standard' } });

    await env.run('vehicle.create', { name: 'Zweitwagen', kind: 'passenger_car', from: start });
    expect(row101(await env.run('import_draft.account_mapping'))).toMatchObject({ vehicle: 'several', row: { category: 'AT:ea.vehicle_costs', taxCodeKey: null } });
  });

  it('never touches a decision', async () => {
    const form = await env.run('import_draft.account_mapping');
    const decided = { ...row101(form)['row'], category: 'AT:ea.vehicle_costs', taxCodeKey: 'AT:vat.input.non_deductible', origin: 'person', reason: null, confirmed: true };
    await env.run('import_draft.set_account_mapping', { mapping: { version: 2, until: form['until'], closedThrough: form['closedThroughYear'], combinations: [decided] } });
    expect(row101(await env.run('import_draft.account_mapping'))).toMatchObject({ state: 'decided', computed: false, vehicle: null, row: { origin: 'person', taxCodeKey: 'AT:vat.input.non_deductible' } });
  });
});
