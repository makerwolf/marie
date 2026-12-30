/** `overview.money_flow` over the in-memory stores, and the calendar arithmetic behind it. The SQL is tested with the same bookings in money-flow.db.test.ts. */
import type { Actor } from '@marie/core';
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { austria, run, setup, type Env } from './invoicing-setup.js';
import { bookMoneyScenario } from './money-flow-scenario.js';
import { bucketsOf, intervalOf, yearBefore } from './money-flow.js';

describe('the steps of the chart', () => {
  it('chooses days, weeks, months or years by the length of the period', () => {
    expect(intervalOf('2026-03-01', '2026-03-31')).toBe('day');
    expect(intervalOf('2026-01-01', '2026-03-31')).toBe('week');
    expect(intervalOf('2026-07-01', '2026-09-30')).toBe('week');
    expect(intervalOf('2026-01-01', '2026-12-31')).toBe('month');
    expect(intervalOf('2024-01-01', '2026-12-31')).toBe('month');
    expect(intervalOf('2020-01-01', '2026-12-31')).toBe('year');
  });

  it('holds every step, also the empty ones, and cuts the first and the last to the period', () => {
    const buckets = bucketsOf([{ date: '2026-01-15', moneyIn: 5, moneyOut: 1 }, { date: '2026-01-31', moneyIn: 2, moneyOut: 0 }, { date: '2026-03-01', moneyIn: 0, moneyOut: 7 }], '2026-01-15', '2026-03-10', 'month');
    expect(buckets).toEqual([
      { from: '2026-01-15', to: '2026-01-31', moneyIn: 7, moneyOut: 1 },
      { from: '2026-02-01', to: '2026-02-28', moneyIn: 0, moneyOut: 0 },
      { from: '2026-03-01', to: '2026-03-10', moneyIn: 0, moneyOut: 7 },
    ]);
  });

  it('starts weeks on Monday, also across the change to summer time', () => {
    // 1 March 2026 is a Sunday; the clocks change on 29 March.
    expect(bucketsOf([], '2026-03-01', '2026-04-07', 'week').map((bucket) => [bucket.from, bucket.to])).toEqual([
      ['2026-03-01', '2026-03-01'], ['2026-03-02', '2026-03-08'], ['2026-03-09', '2026-03-15'], ['2026-03-16', '2026-03-22'], ['2026-03-23', '2026-03-29'], ['2026-03-30', '2026-04-05'], ['2026-04-06', '2026-04-07'],
    ]);
  });

  it('ends at the last day a date can name', () => {
    expect(bucketsOf([], '9999-01-01', '9999-12-31', 'month')).toHaveLength(12);
    expect(bucketsOf([], '9999-12-31', '9999-12-31', 'day')).toHaveLength(1);
  });

  it('finds the same day a year before; the end of a month stays the end of the month', () => {
    expect(yearBefore('2026-05-20')).toBe('2025-05-20');
    expect(yearBefore('2025-02-28')).toBe('2024-02-29');
    expect(yearBefore('2024-02-29')).toBe('2023-02-28');
    expect(yearBefore('2024-02-28')).toBe('2023-02-28');
  });
});

describe('overview.money_flow (in memory)', () => {
  let env: Env;
  let ids: Awaited<ReturnType<typeof bookMoneyScenario>>;
  const flow = (input: Record<string, unknown> = {}, actor?: Actor) => run(env, 'overview.money_flow', input, actor);

  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    ids = await bookMoneyScenario((name, input) => run(env, name, input as Record<string, unknown>));
  });

  it('is a read command of ledger:read', () => {
    expect(env.registry.problems()).toEqual([]);
    expect(env.registry.get('overview.money_flow')).toMatchObject({ scope: 'ledger:read', risk: 'read' });
  });

  it('counts what moved on bank and cash: no transfer, no opening balance, no draft; a reversal leaves nothing on either side', async () => {
    const out = await flow({ from: '2026-01-01', to: '2026-12-31' });
    expect(out).toMatchObject({ currency: 'EUR', interval: 'month', from: '2026-01-01', to: '2026-12-31', moneyIn: 1050_00, moneyOut: 900_00 });
    expect(out['buckets']).toHaveLength(12);
    expect(out['buckets'][0]).toEqual({ from: '2026-01-01', to: '2026-01-31', moneyIn: 1000_00, moneyOut: 300_00 });
    expect(out['buckets'][2]).toEqual({ from: '2026-03-01', to: '2026-03-31', moneyIn: 50_00, moneyOut: 600_00 });
    expect(out['buckets'][3]).toMatchObject({ moneyIn: 0, moneyOut: 0 });
  });

  it('leaves the private part out on request, and a bill paid privately never counts', async () => {
    expect(await flow({ from: '2026-01-01', to: '2026-12-31', withoutPrivate: true })).toMatchObject({ moneyIn: 1050_00, moneyOut: 380_00 });
  });

  it('narrows to one account, where a transfer counts, and refuses an account without money', async () => {
    expect(await flow({ from: '2026-01-01', to: '2026-12-31', accountId: ids.cash })).toMatchObject({ moneyIn: 50_00, moneyOut: 0 });
    expect(await flow({ from: '2026-01-01', to: '2026-12-31', accountId: ids.second })).toMatchObject({ moneyIn: 200_00, moneyOut: 0 });
    expect((await flow())['accounts'].map((account: { name: string }) => account.name)).toEqual(expect.arrayContaining(['Girokonto', 'Sparkonto', 'Kassa']));
    await expect(flow({ accountId: crypto.randomUUID() })).rejects.toThrow(/unknown_account/);
  });

  it('compares a finished period with the same days a year before; without a start or without bookings there is nothing to compare', async () => {
    expect((await flow({ from: '2026-02-01', to: '2026-02-28' }))['previous']).toEqual({ from: '2025-02-01', to: '2025-02-28', moneyIn: 400_00, moneyOut: 0 });
    expect((await flow({ from: '2026-03-01', to: '2026-03-31' }))['previous']).toBeNull();
    const all = await flow();
    expect(all['previous']).toBeNull();
    expect(all).toMatchObject({ from: '2025-02-28', moneyIn: 400_00 + 999_00 + 1050_00 });
  });

  it('shows only the years with bookings for a span of many years', async () => {
    const out = await flow({ from: '1990-01-01', to: '2099-12-31' });
    expect(out['interval']).toBe('year');
    expect(out['buckets'][0]).toMatchObject({ from: '2025-02-28', to: '2025-12-31', moneyIn: 1399_00 });
    expect(out['buckets'].length).toBeLessThan(5);
  });

  it('refuses a period outside 1900 to 2100 instead of failing or running on', async () => {
    for (const input of [{ from: '9999-01-01', to: '9999-12-31' }, { from: '9999-12-31', to: '9999-12-31' }, { from: '0000-01-01' }, { to: '2101-01-01' }, { from: '1899-12-31' }]) {
      await expect(flow(input), JSON.stringify(input)).rejects.toThrow(/1900-01-01/);
    }
    expect((await flow({ from: '1900-01-01', to: '2100-12-31' }))['interval']).toBe('year');
    expect((await flow({ from: '2100-12-31', to: '2100-12-31' }))['buckets']).toHaveLength(1);
  });

  it('counts the receipts by the day they were added; null without receipts:read', async () => {
    await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('one')) });
    expect((await flow())['receipts']).toEqual({ added: 1, fromOldSystem: 0 });
    expect((await flow({ from: '2020-01-01', to: '2020-12-31' }))['receipts']).toEqual({ added: 0, fromOldSystem: 0 });
    expect((await flow({}, { type: 'user', id: 'u5', scopes: new Set(['ledger:read']) }))['receipts']).toBeNull();
  });

  it('an empty period of an empty book has its columns, and "everything" has none', async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    expect(await flow()).toMatchObject({ from: null, to: null, buckets: [], moneyIn: 0, moneyOut: 0, previous: null });
    expect((await flow({ from: '2026-03-01', to: '2026-03-31' }))['buckets']).toHaveLength(31);
  });
});
