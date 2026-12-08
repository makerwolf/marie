/** The commands of the receipt series made in MARIE (ADR-0044, slice 1) over the in-memory stores. The database side is in packages/db/src/receipt-series-template.db.test.ts. */
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { describe, expect, it } from 'vitest';
import { SCOPES, context, run, setup, user, type Env } from './invoicing-setup.js';

const NOW = '2026-12-08T10:00:00Z';
const line = { description: 'Miete Büro', accountId: null, taxCodeKey: null, net: 50000, tax: 10000 };
const importer = { ...user, scopes: new Set([...SCOPES, 'import:write']) };

/** A refusal on the day of these tests (the shared helper uses another date). */
const refused = async (env: Env, name: string, input: unknown) => {
  const result = await env.executor.execute(name, input, context(user, 'api', NOW));
  if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
  return result;
};

const create = (env: Env, extra: Record<string, unknown> = {}, now = NOW) =>
  run(env, 'receipt_series.create', { name: 'Büromiete', kind: 'per_period', intervalMonths: 1, firstPeriod: '2026-10-15', template: { currency: 'EUR', dueDays: 7, supplierName: 'Hausverwaltung GmbH', supplierVatId: 'ATU12345678', paymentHints: { iban: 'AT611904300234573201', reference: 'Miete' }, lines: [line] }, ...extra }, user, now);

describe('receipt_series.create', () => {
  it('makes a series with its first template version and lists the periods up to today and the next one', async () => {
    const env = setup();
    const made = await create(env);
    expect(made).toMatchObject({ origin: 'manual', kind: 'per_period', firstPeriod: '2026-10-15', startDate: '2026-10-15', intervalMonths: 1, endDate: null, receiptCount: 0, versionCount: 1, running: true, fileStored: false });
    expect(made['versions']).toMatchObject([{ validFrom: '2026-10-15', supplierName: 'Hausverwaltung GmbH', supplierVatId: 'ATU12345678', currency: 'EUR', dueDays: 7, hasFile: false, file: null, receiptCount: 0, lines: [{ position: 1, description: 'Miete Büro', net: 50000, tax: 10000 }] }]);
    const detail = await run(env, 'receipt_series.get', { id: made['id'] }, user, NOW);
    expect(detail['periods']).toEqual([
      { period: '2026-10-15', state: 'open' },
      { period: '2026-11-15', state: 'open' },
      { period: '2026-12-15', state: 'upcoming' },
    ]);
    const listed = (await run(env, 'receipt_series.list', { limit: 10 }, user, NOW))['series'] as Array<Record<string, unknown>>;
    expect(listed).toMatchObject([{ id: made['id'], kind: 'per_period', running: true, versionCount: 1 }]);
  });

  it('refuses what cannot work: an end before the first period, no lines, no currency, a missing account', async () => {
    const env = setup();
    await refused(env, 'receipt_series.create', { name: 'x', kind: 'per_period', intervalMonths: 1, firstPeriod: '2026-10-15', endDate: '2026-10-01', template: { currency: 'EUR', lines: [line] } });
    await refused(env, 'receipt_series.create', { name: 'x', kind: 'per_period', intervalMonths: 1, firstPeriod: '2026-10-15', template: { currency: 'EUR', lines: [] } });
    await refused(env, 'receipt_series.create', { name: 'x', kind: 'per_period', intervalMonths: 1, firstPeriod: '2026-10-15', template: { lines: [line] } });
    expect(await refused(env, 'receipt_series.create', { name: 'x', kind: 'per_period', intervalMonths: 1, firstPeriod: '2026-10-15', template: { currency: 'EUR', lines: [{ ...line, accountId: '00000000-0000-7000-8000-0000000000aa' }] } })).toMatchObject({ code: 'unknown_account' });
    expect((await run(env, 'receipt_series.list', { limit: 10 }))['series']).toEqual([]);
  });

  it('stores the document of a series with one document for all periods like the file of a receipt, and reads it by version', async () => {
    const env = setup();
    const pdf = samplePdf('contract');
    const made = await create(env, { kind: 'standing', template: { currency: 'EUR', lines: [line], file: { fileName: 'mietvertrag.pdf', contentBase64: encodeBase64(pdf) } } });
    expect(made).toMatchObject({ fileStored: true, fileShared: false });
    const version = (made['versions'] as Array<{ id: string; hasFile: boolean; file: { mimeType: string; originalName: string; retainUntil: string } }>)[0];
    expect(version).toMatchObject({ hasFile: true, file: { mimeType: 'application/pdf', originalName: 'mietvertrag.pdf' } });
    const read = await run(env, 'receipt_series.get_file', { seriesId: made['id'], versionId: version?.id });
    expect(Buffer.from(read['contentBase64'], 'base64').equals(Buffer.from(pdf))).toBe(true);
    // without a version id: the newest version that has a document
    expect((await run(env, 'receipt_series.get_file', { seriesId: made['id'] }))['fileId']).toBe(read['fileId']);
    expect(env.accessLog.entries.filter((entry) => entry.receiptSeriesId === made['id'])).toHaveLength(2);
    // the same bytes a second time are not stored twice
    const again = await create(env, { name: 'Zweite', kind: 'standing', template: { currency: 'EUR', lines: [line], file: { fileName: 'kopie.pdf', contentBase64: encodeBase64(pdf) } } });
    expect(again).toMatchObject({ fileStored: false, fileShared: true });
    await refused(env, 'receipt_series.create', { name: 'x', kind: 'standing', intervalMonths: 1, firstPeriod: '2026-10-15', template: { currency: 'EUR', lines: [line], file: { fileName: 'x.pdf', contentBase64: encodeBase64(new TextEncoder().encode('not a document')) } } });
  });

  it('takes what the template leaves out from the receipt it is made from, and the receipt joins the series', async () => {
    const env = setup();
    const captured = (await run(env, 'receipt.capture', { fileName: 'rechnung.pdf', contentBase64: encodeBase64(samplePdf('rent-bill')) }))['receipt'].id as string;
    await run(env, 'receipt.update', {
      id: captured,
      supplierName: 'Hausverwaltung GmbH',
      supplierVatId: 'ATU12345678',
      issueDate: '2026-09-01',
      dueDate: '2026-09-15',
      currency: 'EUR',
      netTotal: 50000,
      taxTotal: 10000,
      grossTotal: 60000,
      paymentHints: { iban: 'AT611904300234573201', alreadyPaid: true },
      lines: [line],
    });
    const made = await run(env, 'receipt_series.create', { name: 'Miete', kind: 'per_period', intervalMonths: 1, firstPeriod: '2026-10-01', fromReceiptId: captured }, user, NOW);
    expect(made).toMatchObject({ startDate: '2026-09-01', receiptCount: 1, supplierName: 'Hausverwaltung GmbH' });
    expect(made['versions']).toMatchObject([{ validFrom: '2026-10-01', supplierName: 'Hausverwaltung GmbH', currency: 'EUR', dueDays: 14, paymentHints: { iban: 'AT611904300234573201' }, lines: [{ net: 50000, tax: 10000 }] }]);
    expect((made['versions'] as Array<{ paymentHints: Record<string, unknown> }>)[0]?.paymentHints).not.toHaveProperty('alreadyPaid');
    expect((made['receipts'] as Array<{ id: string; seriesPeriod: string | null }>)).toMatchObject([{ id: captured, seriesPeriod: null }]);
    expect((await run(env, 'receipt.get', { id: captured }))['series']).toMatchObject({ id: made['id'] });
    // a receipt that belongs to a series does not start a second one
    await refused(env, 'receipt_series.create', { name: 'Noch eine', kind: 'per_period', intervalMonths: 1, firstPeriod: '2026-10-01', fromReceiptId: captured });
  });

  it('waits for a person when an agent asks (create, update, set_template, remove_template_version); an agent makes a receipt of a period itself', async () => {
    const env = setup();
    const agent = { type: 'agent' as const, id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: new Set(['receipts:read', 'receipts:write']) };
    const agentRun = (name: string, input: unknown) => env.executor.execute(name, input, context(agent, 'mcp', NOW));
    const held = await agentRun('receipt_series.create', { name: 'x', kind: 'per_period', intervalMonths: 1, firstPeriod: '2026-10-15', template: { currency: 'EUR', lines: [line] } });
    expect(held.status).toBe('confirmation_required');
    expect((await run(env, 'receipt_series.list', { limit: 10 }))['series']).toEqual([]);
    const made = await create(env);
    for (const [name, input] of [
      ['receipt_series.update', { id: made['id'], name: 'neu' }],
      ['receipt_series.set_template', { seriesId: made['id'], validFrom: '2027-01-01', currency: 'EUR', lines: [line] }],
      ['receipt_series.remove_template_version', { seriesId: made['id'], versionId: (made['versions'] as Array<{ id: string }>)[0]?.id }],
    ] as const) {
      expect((await agentRun(name, input)).status, name).toBe('confirmation_required');
    }
    expect((await agentRun('receipt_series.create_receipt', { seriesId: made['id'], period: '2026-10-15' })).status).toBe('executed');
  });
});

describe('receipt_series.create_receipt', () => {
  it('makes the receipt of a period from the version that is valid then, without a file, in needs_review, for both kinds', async () => {
    for (const kind of ['per_period', 'standing'] as const) {
      const env = setup();
      const made = await create(env, { kind });
      const seriesId = made['id'] as string;
      await run(env, 'receipt_series.set_template', { seriesId, validFrom: '2026-11-01', supplierName: 'Hausverwaltung GmbH', currency: 'EUR', dueDays: 0, lines: [{ ...line, net: 52000, tax: 10400 }, { description: 'Betriebskosten', accountId: null, taxCodeKey: null, net: 8000, tax: 0 }] }, user, NOW);
      const october = await run(env, 'receipt_series.create_receipt', { seriesId, period: '2026-10-15' }, user, NOW);
      expect(october).toMatchObject({
        created: true,
        receipt: { status: 'needs_review', origin: 'series', kind: 'invoice', supplierName: 'Hausverwaltung GmbH', supplierVatId: 'ATU12345678', currency: 'EUR', issueDate: '2026-10-15', dueDate: '2026-10-22', netTotal: 50000, taxTotal: 10000, grossTotal: 60000, paymentHints: { iban: 'AT611904300234573201', reference: 'Miete' }, files: [], series: { id: seriesId } },
      });
      expect(october['receipt'].lines).toMatchObject([{ position: 1, description: 'Miete Büro', net: 50000, tax: 10000 }]);
      const november = await run(env, 'receipt_series.create_receipt', { seriesId, period: '2026-11-15' }, user, NOW);
      expect(november['receipt']).toMatchObject({ issueDate: '2026-11-15', dueDate: '2026-11-15', netTotal: 60000, taxTotal: 10400, grossTotal: 70400 });
      expect(november['receipt'].lines).toHaveLength(2);
      const detail = await run(env, 'receipt_series.get', { id: seriesId }, user, NOW);
      expect(detail['periods'].map((entry: { period: string; state: string }) => [entry.period, entry.state])).toEqual([['2026-10-15', 'receipt'], ['2026-11-15', 'receipt'], ['2026-12-15', 'upcoming']]);
      expect(detail['periods'][0]).toMatchObject({ receipt: { id: october['receipt'].id, status: 'needs_review' } });
      expect(detail['versions'].map((version: { receiptCount: number }) => version.receiptCount)).toEqual([1, 1]);
    }
  });

  it('answers the receipt that the period has already, a rejected one too, and never makes a second', async () => {
    const env = setup();
    const seriesId = (await create(env))['id'] as string;
    const first = await run(env, 'receipt_series.create_receipt', { seriesId, period: '2026-10-15' }, user, NOW);
    const again = await run(env, 'receipt_series.create_receipt', { seriesId, period: '2026-10-15' }, user, NOW);
    expect(again).toMatchObject({ created: false, receipt: { id: first['receipt'].id } });
    await run(env, 'receipt.reject', { id: first['receipt'].id, reason: 'ended' });
    expect(await run(env, 'receipt_series.create_receipt', { seriesId, period: '2026-10-15' }, user, NOW)).toMatchObject({ created: false, receipt: { id: first['receipt'].id, status: 'rejected' } });
    const detail = await run(env, 'receipt_series.get', { id: seriesId }, user, NOW);
    expect(detail['periods'][0]).toMatchObject({ period: '2026-10-15', state: 'receipt', receipt: { status: 'rejected' } });
    expect(detail['receiptCount']).toBe(1);
  });

  it('refuses a date off the grid, a period that has not come, and a period no version covers', async () => {
    const env = setup();
    const seriesId = (await create(env, { template: { validFrom: '2026-11-01', currency: 'EUR', lines: [line] } }))['id'] as string;
    expect(await refused(env, 'receipt_series.create_receipt', { seriesId, period: '2026-11-16' })).toMatchObject({ code: 'period_not_on_grid' });
    expect(await refused(env, 'receipt_series.create_receipt', { seriesId, period: '2026-09-15' })).toMatchObject({ code: 'period_not_on_grid' });
    expect(await refused(env, 'receipt_series.create_receipt', { seriesId, period: '2026-12-15' })).toMatchObject({ code: 'period_in_future' });
    expect(await refused(env, 'receipt_series.create_receipt', { seriesId, period: '2026-10-15' })).toMatchObject({ code: 'no_template' });
    expect(await refused(env, 'receipt_series.create_receipt', { seriesId: '00000000-0000-7000-8000-0000000000aa', period: '2026-10-15' })).toMatchObject({ code: 'not_found' });
    const detail = await run(env, 'receipt_series.get', { id: seriesId }, user, NOW);
    expect(detail['periods'].map((entry: { state: string }) => entry.state)).toEqual(['no_template', 'open', 'upcoming']);
  });

  it('keeps the day of the month of the first period, clamped to the end of a short month', async () => {
    const env = setup();
    const seriesId = (await create(env, { firstPeriod: '2026-01-31' }))['id'] as string;
    const periods = (await run(env, 'receipt_series.get', { id: seriesId }, user, '2026-05-01T08:00:00Z'))['periods'] as Array<{ period: string }>;
    expect(periods.map((entry) => entry.period)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31']);
  });
});

describe('receipt_series.update, set_template and remove_template_version', () => {
  it('changes name and end, and ends a series; no period after the end exists', async () => {
    const env = setup();
    const seriesId = (await create(env))['id'] as string;
    const updated = await run(env, 'receipt_series.update', { id: seriesId, name: 'Büromiete Salzburg', description: 'Vertrag 4711', endDate: '2026-11-30' }, user, NOW);
    expect(updated).toMatchObject({ name: 'Büromiete Salzburg', description: 'Vertrag 4711', endDate: '2026-11-30', running: false });
    expect(updated['periods'].map((entry: { period: string }) => entry.period)).toEqual(['2026-10-15', '2026-11-15']);
    expect(await run(env, 'receipt_series.update', { id: seriesId, endDate: null }, user, NOW)).toMatchObject({ endDate: null });
    expect(await run(env, 'receipt_series.update', { id: seriesId, endDate: '2026-12-01' }, user, '2026-12-08T10:00:00Z')).toMatchObject({ running: false });
    await refused(env, 'receipt_series.update', { id: seriesId });
    await refused(env, 'receipt_series.update', { id: seriesId, endDate: '2026-10-01' });
  });

  it('refuses an end before a period that has a receipt, and a new kind or first period once a receipt of a period exists', async () => {
    const env = setup();
    const seriesId = (await create(env))['id'] as string;
    expect(await run(env, 'receipt_series.update', { id: seriesId, kind: 'standing', firstPeriod: '2026-10-20' }, user, NOW)).toMatchObject({ kind: 'standing', firstPeriod: '2026-10-20' });
    await run(env, 'receipt_series.update', { id: seriesId, kind: 'per_period', firstPeriod: '2026-10-15' }, user, NOW);
    await run(env, 'receipt_series.create_receipt', { seriesId, period: '2026-11-15' }, user, NOW);
    expect(await refused(env, 'receipt_series.update', { id: seriesId, kind: 'standing' })).toMatchObject({ code: 'series_started' });
    expect(await refused(env, 'receipt_series.update', { id: seriesId, firstPeriod: '2026-09-15' })).toMatchObject({ code: 'series_started' });
    expect(await refused(env, 'receipt_series.update', { id: seriesId, endDate: '2026-10-31' })).toMatchObject({ code: 'invalid_input' });
    // the same values change nothing and are no refusal
    expect(await run(env, 'receipt_series.update', { id: seriesId, kind: 'per_period', firstPeriod: '2026-10-15' }, user, NOW)).toMatchObject({ kind: 'per_period' });
  });

  it('gives an imported series its kind, first period and template, and it then lists its periods', async () => {
    const env = setup();
    const seriesId = (await run(env, 'receipt_series.import', { sourceSystem: 'sevdesk', sourceKind: 'receipt_series', sourceId: 'rv-1', name: 'Alt', supplierName: null, description: null, intervalMonths: 3, startDate: '2024-01-15', endDate: null, relatesTo: '2025-03-01' }, importer))['id'] as string;
    const before = await run(env, 'receipt_series.get', { id: seriesId }, user, NOW);
    expect(before).toMatchObject({ origin: 'import', kind: null, firstPeriod: null, versionCount: 0, running: false, periods: [] });
    await run(env, 'receipt_series.set_template', { seriesId, validFrom: '2026-01-15', currency: 'EUR', lines: [line] }, user, NOW);
    expect((await run(env, 'receipt_series.list', { limit: 10 }, user, NOW))['series']).toMatchObject([{ id: seriesId, running: false }]);
    const after = await run(env, 'receipt_series.update', { id: seriesId, kind: 'per_period', firstPeriod: '2026-07-15' }, user, NOW);
    expect(after).toMatchObject({ kind: 'per_period', running: true });
    expect(after['periods'].map((entry: { period: string; state: string }) => [entry.period, entry.state])).toEqual([['2026-07-15', 'open'], ['2026-10-15', 'open'], ['2027-01-15', 'upcoming']]);
  });

  it('adds versions, one per date, keeps them in date order and removes only one no receipt names', async () => {
    const env = setup();
    const made = await create(env);
    const seriesId = made['id'] as string;
    const first = (made['versions'] as Array<{ id: string }>)[0]?.id as string;
    const added = await run(env, 'receipt_series.set_template', { seriesId, validFrom: '2026-09-01', currency: 'EUR', lines: [line], file: { fileName: 'neu.pdf', contentBase64: encodeBase64(samplePdf('prescription')) } }, user, NOW);
    expect(added).toMatchObject({ fileStored: true, versionCount: 2 });
    expect((added['versions'] as Array<{ validFrom: string }>).map((version) => version.validFrom)).toEqual(['2026-09-01', '2026-10-15']);
    await refused(env, 'receipt_series.set_template', { seriesId, validFrom: '2026-09-01', currency: 'EUR', lines: [line] });
    await refused(env, 'receipt_series.set_template', { seriesId, validFrom: '2026-08-01', currency: 'EUR', lines: [] });
    await run(env, 'receipt_series.create_receipt', { seriesId, period: '2026-10-15' }, user, NOW);
    expect(await refused(env, 'receipt_series.remove_template_version', { seriesId, versionId: first })).toMatchObject({ code: 'template_in_use' });
    const second = (added['versions'] as Array<{ id: string; validFrom: string }>).find((version) => version.validFrom === '2026-09-01')?.id;
    // the receipt was made from the version valid from 2026-10-15; the older one is unused and can go
    const removed = await run(env, 'receipt_series.remove_template_version', { seriesId, versionId: second }, user, NOW);
    expect(removed['versions']).toHaveLength(1);
    await refused(env, 'receipt_series.remove_template_version', { seriesId, versionId: second });
  });
});
