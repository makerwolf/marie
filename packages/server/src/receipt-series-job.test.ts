import { describe, expect, it } from 'vitest';
import { ORG, SCOPES, run, setup, user, type Env } from './invoicing-setup.js';
import { PERIODS_PER_RUN, RECEIPT_SERIES_ACTOR_ID, ReceiptSeriesJob, type ScheduledSeries } from './receipt-series-job.js';

const importer = { ...user, scopes: new Set([...SCOPES, 'import:write']) };
const line = { description: 'Miete Büro', accountId: null, taxCodeKey: null, net: 50000, tax: 10000 };

async function makeSeries(env: Env, extra: Record<string, unknown> = {}, now = '2026-12-08T10:00:00Z') {
  const made = await run(env, 'receipt_series.create', { name: 'Büromiete', kind: 'per_period', intervalMonths: 1, firstPeriod: '2026-10-15', template: { currency: 'EUR', dueDays: 7, lines: [line] }, ...extra }, undefined, now);
  return made['id'] as string;
}

function jobFor(env: Env, clock: { now: Date }, entries: () => ScheduledSeries[], extra: { periodsPerRun?: number; log?: string[] } = {}) {
  return new ReceiptSeriesJob({
    executor: env.executor,
    list: async () => entries(),
    clock: () => clock.now,
    log: (text) => extra.log?.push(text),
    ...(extra.periodsPerRun !== undefined && { periodsPerRun: extra.periodsPerRun }),
  });
}

const receiptsOf = async (env: Env, seriesId: string) => ((await run(env, 'receipt_series.get', { id: seriesId }))['receipts'] as Array<{ id: string; seriesPeriod: string | null; status: string }>).filter((receipt) => receipt.seriesPeriod !== null);

describe('the job that makes the receipts of recurring bills', () => {
  it('makes the due periods, makes nothing twice, and makes the next one on its day', async () => {
    const env = setup();
    const seriesId = await makeSeries(env);
    const clock = { now: new Date('2026-12-08T10:00:00Z') };
    const job = jobFor(env, clock, () => [{ organizationId: ORG, seriesId }]);

    expect(await job.tick()).toEqual({ series: 1, made: 2, failed: 0, capped: 0 });
    expect((await receiptsOf(env, seriesId)).map((receipt) => receipt.seriesPeriod)).toEqual(['2026-10-15', '2026-11-15']);
    // a second run, and a run on another clock reading of the same day, make nothing
    expect(await job.tick()).toMatchObject({ made: 0, failed: 0 });
    clock.now = new Date('2026-12-14T23:59:59Z');
    expect(await job.tick()).toMatchObject({ made: 0 });
    // on the day of the period it is made, with the values of the template
    clock.now = new Date('2026-12-15T00:00:01Z');
    expect(await job.tick()).toMatchObject({ made: 1 });
    expect((await receiptsOf(env, seriesId)).map((receipt) => receipt.seriesPeriod)).toEqual(['2026-10-15', '2026-11-15', '2026-12-15']);
    const december = (await receiptsOf(env, seriesId)).at(-1);
    expect(await run(env, 'receipt.get', { id: december?.id })).toMatchObject({
      status: 'needs_review',
      origin: 'series',
      issueDate: '2026-12-15',
      dueDate: '2026-12-22',
      netTotal: 50000,
      taxTotal: 10000,
      grossTotal: 60000,
      currency: 'EUR',
      files: [],
    });
  });

  it('acts as the system on the channel job, and the audit log says so', async () => {
    const env = setup();
    const seriesId = await makeSeries(env);
    const job = jobFor(env, { now: new Date('2026-12-08T10:00:00Z') }, () => [{ organizationId: ORG, seriesId }]);
    await job.tick();
    const made = env.audit.events(ORG).filter((event) => event.command === 'receipt_series.create_receipt');
    expect(made).toHaveLength(2);
    expect(made.every((event) => event.actorType === 'system' && event.actorId === RECEIPT_SERIES_ACTOR_ID && event.channel === 'job')).toBe(true);
  });

  it('catches up the days the server was off', async () => {
    const env = setup();
    const seriesId = await makeSeries(env);
    const clock = { now: new Date('2026-12-08T10:00:00Z') };
    const job = jobFor(env, clock, () => [{ organizationId: ORG, seriesId }]);
    await job.tick();
    clock.now = new Date('2027-03-20T08:00:00Z');
    expect(await job.tick()).toMatchObject({ made: 4 });
    expect((await receiptsOf(env, seriesId)).map((receipt) => receipt.seriesPeriod)).toEqual(['2026-10-15', '2026-11-15', '2026-12-15', '2027-01-15', '2027-02-15', '2027-03-15']);
  });

  it('does not make a period that was rejected again, and makes nothing after the end date', async () => {
    const env = setup();
    const seriesId = await makeSeries(env);
    const clock = { now: new Date('2026-12-08T10:00:00Z') };
    const job = jobFor(env, clock, () => [{ organizationId: ORG, seriesId }]);
    await job.tick();
    const [first] = await receiptsOf(env, seriesId);
    await run(env, 'receipt.reject', { id: first?.id, reason: 'the contract ended' });
    await run(env, 'receipt_series.update', { id: seriesId, endDate: '2026-12-31' });
    clock.now = new Date('2027-06-01T08:00:00Z');
    expect(await job.tick()).toMatchObject({ made: 1 });
    expect((await receiptsOf(env, seriesId)).map((receipt) => [receipt.seriesPeriod, receipt.status])).toEqual([
      ['2026-10-15', 'rejected'],
      ['2026-11-15', 'needs_review'],
      ['2026-12-15', 'needs_review'],
    ]);
  });

  it('makes at most 24 periods per series per run, oldest first, and says so in the log', async () => {
    const env = setup();
    const seriesId = await makeSeries(env, { firstPeriod: '2020-01-01' });
    const lines: string[] = [];
    const job = jobFor(env, { now: new Date('2026-12-08T10:00:00Z') }, () => [{ organizationId: ORG, seriesId }], { log: lines });
    expect(PERIODS_PER_RUN).toBe(24);
    // 2020-01 to 2026-12 are 84 periods
    expect(await job.tick()).toEqual({ series: 1, made: 24, failed: 0, capped: 1 });
    expect((await receiptsOf(env, seriesId)).at(-1)?.seriesPeriod).toBe('2021-12-01');
    expect(lines.some((text) => /cap of 24 periods per run reached, 60 more/.test(text))).toBe(true);
    expect(await job.tick()).toMatchObject({ made: 24, capped: 1 });
    expect(await job.tick()).toMatchObject({ made: 24, capped: 1 });
    expect(await job.tick()).toMatchObject({ made: 12, capped: 0 });
    expect(await receiptsOf(env, seriesId)).toHaveLength(84);
    expect(await job.tick()).toMatchObject({ made: 0, capped: 0 });
  });

  it('logs a failing series without values and goes on with the others', async () => {
    const env = setup();
    const good = await makeSeries(env);
    const lines: string[] = [];
    const broken = '00000000-0000-7000-8000-0000000000aa';
    const job = jobFor(env, { now: new Date('2026-12-08T10:00:00Z') }, () => [{ organizationId: ORG, seriesId: broken }, { organizationId: ORG, seriesId: good }], { log: lines });
    expect(await job.tick()).toEqual({ series: 2, made: 2, failed: 1, capped: 0 });
    expect(lines.filter((text) => text.includes(broken))).toHaveLength(1);
    expect(lines.join('\n')).not.toMatch(/Büromiete|Miete/);

    // an executor that throws for one series does not stop the next one either
    const throwing = new ReceiptSeriesJob({
      executor: {
        execute: async (name, input, context) => {
          if ((input as { id?: string }).id === broken) throw new Error('boom: Büromiete');
          return env.executor.execute(name, input, context);
        },
      },
      list: async () => [{ organizationId: ORG, seriesId: broken }, { organizationId: ORG, seriesId: good }],
      clock: () => new Date('2027-01-20T10:00:00Z'),
      log: (text) => lines.push(text),
    });
    expect(await throwing.tick()).toMatchObject({ made: 2, failed: 1 });
    expect(lines.join('\n')).not.toMatch(/boom|Büromiete/);
  });

  it('makes nothing for a series without a kind or a template, and nothing before the first period', async () => {
    const env = setup();
    const imported = (await run(env, 'receipt_series.import', { sourceSystem: 'sevdesk', sourceKind: 'receipt_series', sourceId: 'rv-1', name: 'Alt', supplierName: null, description: null, intervalMonths: 1, startDate: '2024-01-15', endDate: null, relatesTo: '2025-03-01' }, importer))['id'] as string;
    const later = await makeSeries(env, { firstPeriod: '2027-01-01' });
    const job = jobFor(env, { now: new Date('2026-12-08T10:00:00Z') }, () => [{ organizationId: ORG, seriesId: imported }, { organizationId: ORG, seriesId: later }]);
    expect(await job.tick()).toEqual({ series: 2, made: 0, failed: 0, capped: 0 });
    // a template and a kind turn the imported series on, from the first period it is given
    await run(env, 'receipt_series.set_template', { seriesId: imported, validFrom: '2026-11-01', currency: 'EUR', lines: [line] });
    expect(await job.tick()).toMatchObject({ made: 0 });
    await run(env, 'receipt_series.update', { id: imported, kind: 'per_period', firstPeriod: '2026-11-15' });
    expect(await job.tick()).toMatchObject({ made: 1 });
    expect((await receiptsOf(env, imported)).map((receipt) => receipt.seriesPeriod)).toEqual(['2026-11-15']);
  });

  it('makes the first due receipt of a series that an import brought in running, and none before its first period', async () => {
    const env = setup();
    const template = { supplierName: 'Hausverwaltung', supplierVatId: null, currency: 'EUR', paymentHints: { iban: 'AT611904300234573201' }, dueDays: 0, lines: [line] };
    const imported = (
      await run(env, 'receipt_series.import', { sourceSystem: 'sevdesk', sourceKind: 'receipt_series', sourceId: 'rv-running', name: 'Miete', supplierName: 'Hausverwaltung', description: null, intervalMonths: 1, startDate: '2024-01-15', endDate: null, relatesTo: '2026-11-15', kind: 'per_period', firstPeriod: '2026-12-15', template }, importer)
    )['id'] as string;
    const clock = { now: new Date('2026-12-08T10:00:00Z') };
    const job = jobFor(env, clock, () => [{ organizationId: ORG, seriesId: imported }]);
    expect(await job.tick()).toMatchObject({ made: 0, failed: 0 });
    clock.now = new Date('2026-12-15T06:00:00Z');
    expect(await job.tick()).toMatchObject({ made: 1, failed: 0 });
    const [made] = await receiptsOf(env, imported);
    expect(made?.seriesPeriod).toBe('2026-12-15');
    expect(await run(env, 'receipt.get', { id: made?.id })).toMatchObject({ status: 'needs_review', origin: 'series', supplierName: 'Hausverwaltung', issueDate: '2026-12-15', netTotal: 50000, taxTotal: 10000, paymentHints: { iban: 'AT611904300234573201' } });
    // the next one on its day, and nothing twice
    expect(await job.tick()).toMatchObject({ made: 0 });
    clock.now = new Date('2027-01-15T06:00:00Z');
    expect(await job.tick()).toMatchObject({ made: 1 });
  });

  it('starts at once, repeats on its timer and stops', async () => {
    const env = setup();
    const seriesId = await makeSeries(env);
    const job = new ReceiptSeriesJob({ executor: env.executor, list: async () => [{ organizationId: ORG, seriesId }], clock: () => new Date('2026-12-08T10:00:00Z'), intervalMs: 3_600_000 });
    job.start();
    job.start();
    // the run that start began is the one tick joins
    expect(await job.tick()).toMatchObject({ made: 2 });
    await job.stop();
    expect(await job.tick()).toMatchObject({ made: 0 });
    expect((await receiptsOf(env, seriesId)).map((receipt) => receipt.seriesPeriod)).toEqual(['2026-10-15', '2026-11-15']);
  });
});
