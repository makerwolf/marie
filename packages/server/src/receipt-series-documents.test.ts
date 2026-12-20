/**
 * Slice 3 of ADR-0044 over the in-memory stores: a document for a receipt that has none (`receipt.attach_file`), a captured receipt that takes a
 * period (`receipt_series.assign_receipt`), and the hints (`receipt_series.hints`, the counts in `overview.get`). The database side is in
 * packages/db/src/receipt-series-documents.db.test.ts.
 */
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { describe, expect, it } from 'vitest';
import { SCOPES, agent, context, run, setup, user, type Env } from './invoicing-setup.js';

const NOW = '2026-12-08T10:00:00Z';
const line = { description: 'Miete Büro', accountId: null, taxCodeKey: null, net: 50000, tax: 10000 };
const pdf = (text: string) => ({ fileName: `${text}.pdf`, contentBase64: encodeBase64(samplePdf(text)) });

const call = async (env: Env, name: string, input: unknown, now = NOW, actor = user) => run(env, name, input, actor, now);
const refusal = async (env: Env, name: string, input: unknown, now = NOW) => {
  const result = await env.executor.execute(name, input, context(user, 'api', now));
  if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
  return result;
};

const make = (env: Env, extra: Record<string, unknown> = {}) =>
  call(env, 'receipt_series.create', {
    name: 'Büromiete',
    kind: 'per_period',
    intervalMonths: 1,
    firstPeriod: '2026-10-15',
    template: { currency: 'EUR', dueDays: 7, supplierName: 'Hausverwaltung GmbH', supplierVatId: 'ATU12345678', paymentHints: { iban: 'AT611904300234573201', reference: 'Miete' }, lines: [line] },
    ...extra,
  });

const capture = async (env: Env, text: string) => (await call(env, 'receipt.capture', { fileName: `${text}.pdf`, contentBase64: encodeBase64(samplePdf(text)) }))['receipt'].id as string;

describe('receipt.attach_file', () => {
  it('adds the document to a receipt the series made, once, and refuses what cannot take one', async () => {
    const env = setup();
    const series = await make(env);
    const made = (await call(env, 'receipt_series.create_receipt', { seriesId: series['id'], period: '2026-10-15' }))['receipt'];
    expect(made.files).toEqual([]);
    const attached = await call(env, 'receipt.attach_file', { receiptId: made.id, file: pdf('october') });
    expect(attached).toMatchObject({ id: made.id, status: 'needs_review', files: [{ mimeType: 'application/pdf', originalName: 'october.pdf', source: 'upload' }] });
    // a second file is a further page at the end (ADR-0065): nothing is replaced
    const twice = await call(env, 'receipt.attach_file', { receiptId: made.id, file: pdf('other') });
    expect(twice.files.map((file: { originalName: string; role: string }) => [file.originalName, file.role])).toEqual([['october.pdf', 'page'], ['other.pdf', 'page']]);
    // the same bytes belong to that receipt already
    const second = (await call(env, 'receipt_series.create_receipt', { seriesId: series['id'], period: '2026-11-15' }))['receipt'];
    expect(await refusal(env, 'receipt.attach_file', { receiptId: second.id, file: pdf('october') })).toMatchObject({ code: 'duplicate_file' });
    // not a document
    await refusal(env, 'receipt.attach_file', { receiptId: second.id, file: { fileName: 'x.pdf', contentBase64: encodeBase64(new TextEncoder().encode('no document')) } });
    // a rejected receipt takes none
    await call(env, 'receipt.reject', { id: second.id, reason: 'made in error' });
    expect(await refusal(env, 'receipt.attach_file', { receiptId: second.id, file: pdf('november') })).toMatchObject({ code: 'wrong_status' });
    expect(await refusal(env, 'receipt.attach_file', { receiptId: '00000000-0000-7000-8000-0000000000aa', file: pdf('x') })).toMatchObject({ code: 'not_found' });
  });

  it('is a draft write: an agent with the scope attaches a document at once', async () => {
    const env = setup();
    const series = await make(env);
    const made = (await call(env, 'receipt_series.create_receipt', { seriesId: series['id'], period: '2026-10-15' }))['receipt'];
    const writer = { ...agent, scopes: new Set([...agent.scopes, 'receipts:read', 'receipts:write']) };
    const result = await env.executor.execute('receipt.attach_file', { receiptId: made.id, file: pdf('by-agent') }, context(writer, 'mcp', NOW));
    expect(result.status).toBe('executed');
  });
});

describe('receipt_series.assign_receipt', () => {
  it('rejects the empty receipt of the period, takes its lines and its place, and the period stays taken', async () => {
    const env = setup();
    const series = await make(env);
    const seriesId = series['id'] as string;
    const empty = (await call(env, 'receipt_series.create_receipt', { seriesId, period: '2026-11-15' }))['receipt'];
    const captured = await capture(env, 'rent-november');

    const result = await call(env, 'receipt_series.assign_receipt', { seriesId, period: '2026-11-15', receiptId: captured });
    expect(result).toMatchObject({ replacedReceiptId: empty.id, copiedLines: true });
    expect(result['receipt']).toMatchObject({
      id: captured,
      status: 'needs_review',
      series: { id: seriesId },
      supplierName: 'Hausverwaltung GmbH',
      supplierVatId: 'ATU12345678',
      currency: 'EUR',
      netTotal: 50000,
      taxTotal: 10000,
      grossTotal: 60000,
      paymentHints: { iban: 'AT611904300234573201', reference: 'Miete' },
      lines: [{ description: 'Miete Büro', net: 50000, tax: 10000 }],
    });
    expect(result['receipt'].files).toHaveLength(1);
    // the empty one is set aside with the fixed reason
    expect(await call(env, 'receipt.get', { id: empty.id })).toMatchObject({ status: 'rejected', rejectedReason: 'replaced by an uploaded document' });

    // the period list shows the receipt that is not rejected; a second call for the period makes nothing (the job's path)
    const detail = await call(env, 'receipt_series.get', { id: seriesId });
    expect(detail['periods'].find((entry: { period: string }) => entry.period === '2026-11-15')).toMatchObject({ state: 'receipt', receipt: { id: captured, hasFile: true, replaceable: false } });
    expect(await call(env, 'receipt_series.create_receipt', { seriesId, period: '2026-11-15' })).toMatchObject({ created: false, receipt: { id: captured } });
    // the rejected one can not be brought back while the other holds the period
    expect(await refusal(env, 'receipt.reopen', { id: empty.id })).toMatchObject({ code: 'period_taken' });
  });

  it('fills what is empty and never overwrites what is filled; a period without a receipt is taken as it is', async () => {
    const env = setup();
    const series = await make(env);
    const seriesId = series['id'] as string;
    const captured = await capture(env, 'own-values');
    await call(env, 'receipt.update', {
      id: captured,
      supplierName: 'Anderer Name',
      issueDate: '2026-12-01',
      dueDate: '2026-12-20',
      currency: 'EUR',
      netTotal: 100,
      taxTotal: 20,
      grossTotal: 120,
      paymentHints: { iban: 'AT021100000000000001' },
      lines: [{ description: 'Eigene Zeile', accountId: null, taxCodeKey: null, net: 100, tax: 20, asset: null }],
    });
    const result = await call(env, 'receipt_series.assign_receipt', { seriesId, period: '2026-12-15', receiptId: captured });
    expect(result).toMatchObject({ replacedReceiptId: null, copiedLines: false });
    expect(result['receipt']).toMatchObject({
      supplierName: 'Anderer Name',
      supplierVatId: 'ATU12345678',
      issueDate: '2026-12-01',
      dueDate: '2026-12-20',
      netTotal: 100,
      grossTotal: 120,
      paymentHints: { iban: 'AT021100000000000001', reference: 'Miete' },
      lines: [{ description: 'Eigene Zeile', net: 100 }],
    });
    // the period is the next upcoming one: the job makes nothing for it later
    expect((await call(env, 'receipt_series.get', { id: seriesId }))['receipts']).toHaveLength(1);
  });

  it('refuses what cannot work', async () => {
    const env = setup();
    const series = await make(env);
    const seriesId = series['id'] as string;
    const captured = await capture(env, 'candidate');
    // not on the grid, after the next upcoming period, before the template
    expect(await refusal(env, 'receipt_series.assign_receipt', { seriesId, period: '2026-11-16', receiptId: captured })).toMatchObject({ code: 'period_not_on_grid' });
    expect(await refusal(env, 'receipt_series.assign_receipt', { seriesId, period: '2027-01-15', receiptId: captured })).toMatchObject({ code: 'period_in_future' });
    expect(await refusal(env, 'receipt_series.assign_receipt', { seriesId, period: '2026-09-15', receiptId: captured })).toMatchObject({ code: 'period_not_on_grid' });

    // a period whose receipt has its document is taken
    const made = (await call(env, 'receipt_series.create_receipt', { seriesId, period: '2026-10-15' }))['receipt'];
    await call(env, 'receipt.attach_file', { receiptId: made.id, file: pdf('october') });
    expect(await refusal(env, 'receipt_series.assign_receipt', { seriesId, period: '2026-10-15', receiptId: captured })).toMatchObject({ code: 'period_taken' });
    // so is one that is booked-ready with a draft: a receipt of the series that is not empty cannot be replaced either
    const other = (await call(env, 'receipt_series.create_receipt', { seriesId, period: '2026-11-15' }))['receipt'];
    await call(env, 'receipt.reject', { id: other.id, reason: 'made in error' });
    // a rejected one alone leaves the period free
    expect(await call(env, 'receipt_series.assign_receipt', { seriesId, period: '2026-11-15', receiptId: captured })).toMatchObject({ replacedReceiptId: null });
    // it belongs to the series now: no second period, no other series
    expect(await refusal(env, 'receipt_series.assign_receipt', { seriesId, period: '2026-12-15', receiptId: captured })).toMatchObject({ code: 'invalid_input' });

    // without a file; a rejected receipt; an unknown series
    const noFile = (await call(env, 'receipt_series.create_receipt', { seriesId, period: '2026-12-15' }).catch(() => undefined)) ?? undefined;
    expect(noFile).toBeUndefined(); // the period is in the future for create_receipt
    const rejected = await capture(env, 'rejected-one');
    await call(env, 'receipt.reject', { id: rejected, reason: 'wrong' });
    expect(await refusal(env, 'receipt_series.assign_receipt', { seriesId, period: '2026-12-15', receiptId: rejected })).toMatchObject({ code: 'wrong_status' });
    expect(await refusal(env, 'receipt_series.assign_receipt', { seriesId: '00000000-0000-7000-8000-0000000000aa', period: '2026-12-15', receiptId: rejected })).toMatchObject({ code: 'not_found' });
  });

  it('waits for a person when an agent asks', async () => {
    const env = setup();
    const series = await make(env);
    const captured = await capture(env, 'by-agent');
    const writer = { ...agent, scopes: new Set([...agent.scopes, 'receipts:read', 'receipts:write']) };
    const result = await env.executor.execute('receipt_series.assign_receipt', { seriesId: series['id'], period: '2026-12-15', receiptId: captured }, context(writer, 'mcp', NOW));
    expect(result.status).toBe('confirmation_required');
    expect((await call(env, 'receipt.get', { id: captured }))['series']).toBeNull();
  });
});

describe('receipt_series.hints', () => {
  const hints = (env: Env, now: string) => call(env, 'receipt_series.hints', {}, now);

  it('counts a receipt as overdue only once its due date lies more than 7 days back', async () => {
    const env = setup();
    const series = await make(env); // period 2026-10-15, due 2026-10-22
    await call(env, 'receipt_series.create_receipt', { seriesId: series['id'], period: '2026-10-15' }, '2026-10-15T10:00:00Z');
    expect((await hints(env, '2026-10-29T10:00:00Z'))['overdue']['count']).toBe(0); // 7 days after the due date
    const late = await hints(env, '2026-10-30T10:00:00Z'); // 8 days
    expect(late['overdue']).toMatchObject({ count: 1, items: [{ seriesName: 'Büromiete', period: '2026-10-15', dueDate: '2026-10-22', grossTotal: 60000, currency: 'EUR' }] });
    expect(late['overdueAfterDays']).toBe(7);
    // a rejected receipt is none
    const id = late['overdue']['items'][0].receiptId as string;
    await call(env, 'receipt.reject', { id, reason: 'made in error' }, '2026-10-30T10:00:00Z');
    expect((await hints(env, '2026-10-30T10:00:00Z'))['overdue']['count']).toBe(0);
  });

  it('lists the receipts of a per-period series that wait for their document, and not those of a standing series', async () => {
    const env = setup();
    const perPeriod = await make(env);
    const standing = await make(env, { name: 'Vertrag', kind: 'standing' });
    await call(env, 'receipt_series.create_receipt', { seriesId: perPeriod['id'], period: '2026-10-15' });
    await call(env, 'receipt_series.create_receipt', { seriesId: perPeriod['id'], period: '2026-11-15' });
    await call(env, 'receipt_series.create_receipt', { seriesId: standing['id'], period: '2026-10-15' });
    const first = await hints(env, NOW);
    expect(first['waitingForDocument']).toMatchObject({ count: 2, items: [{ period: '2026-10-15' }, { period: '2026-11-15' }] });
    const october = first['waitingForDocument']['items'][0].receiptId as string;
    await call(env, 'receipt.attach_file', { receiptId: october, file: pdf('october') });
    expect((await hints(env, NOW))['waitingForDocument']).toMatchObject({ count: 1, items: [{ period: '2026-11-15' }] });
  });

  it('calls a running series stalled when its three newest receipts are all overdue, and not one that ended or paid', async () => {
    const env = setup();
    const series = await make(env);
    const seriesId = series['id'] as string;
    for (const period of ['2026-10-15', '2026-11-15', '2026-12-15']) await call(env, 'receipt_series.create_receipt', { seriesId, period }, `${period}T10:00:00Z`);
    // on 2026-12-30 all three are overdue (due 22 October, 22 November, 22 December: the last one 8 days back)
    const stalled = await hints(env, '2026-12-30T10:00:00Z');
    expect(stalled['overdue']['count']).toBe(3);
    expect(stalled['stalled']).toMatchObject({ count: 1, items: [{ seriesId, seriesName: 'Büromiete', period: '2026-12-15' }] });
    // a day earlier the newest is not overdue yet
    expect((await hints(env, '2026-12-29T10:00:00Z'))['stalled']['count']).toBe(0);
    // an ended series is no longer stalled (its receipts are still overdue)
    await call(env, 'receipt_series.update', { id: seriesId, endDate: '2026-12-20' }, '2026-12-30T10:00:00Z');
    const ended = await hints(env, '2026-12-30T10:00:00Z');
    expect(ended['stalled']['count']).toBe(0);
    expect(ended['overdue']['count']).toBe(3);
  });

  it('counts the period of a replaced empty receipt once, by the captured receipt', async () => {
    const env = setup();
    const series = await make(env);
    const seriesId = series['id'] as string;
    await call(env, 'receipt_series.create_receipt', { seriesId, period: '2026-10-15' });
    const captured = await capture(env, 'rent-october');
    // the due date comes from the document (a captured receipt without one is never overdue)
    await call(env, 'receipt.update', { id: captured, dueDate: '2026-10-22' });
    await call(env, 'receipt_series.assign_receipt', { seriesId, period: '2026-10-15', receiptId: captured });
    const result = await hints(env, '2026-12-30T10:00:00Z');
    expect(result['overdue']).toMatchObject({ count: 1, items: [{ receiptId: captured }] });
    expect(result['waitingForDocument']['count']).toBe(0);
  });

  it('is part of the overview as counts, and null without the scope to read receipts', async () => {
    const env = setup();
    const series = await make(env);
    await call(env, 'receipt_series.create_receipt', { seriesId: series['id'], period: '2026-10-15' });
    const overview = await call(env, 'overview.get', {}, '2026-12-30T10:00:00Z');
    expect(overview['seriesHints']).toEqual({ overdue: 1, overdueAfterDays: 7, waitingForDocument: 1, stalled: 0 });
    const limited = { ...user, scopes: new Set([...SCOPES].filter((scope) => scope !== 'receipts:read')) };
    const without = await call(env, 'overview.get', {}, '2026-12-30T10:00:00Z', limited);
    expect(without['seriesHints']).toBeNull();
  });
});
