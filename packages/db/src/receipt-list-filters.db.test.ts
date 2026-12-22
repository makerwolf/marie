/**
 * `receipt.list` by date and amount on PostgreSQL (ADR-0053): the order by the chosen date then id, paging across equal and missing dates in
 * both orders, the three date fields (payment = the date of the posted entry the receipt is booked with), the amount without its sign,
 * `missing` and the two counts.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerBookingCommands, registerImportCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'files:read', 'import:write']);
const STD = 'AT:vat.standard';

describe.skipIf(!databaseTestsEnabled)('receipt.list by date and amount on PostgreSQL (ADR-0053)', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let categoryId = '';

  const ctx = (): CommandContext => ({ actor: { type: 'user', id: org.user, scopes: SCOPES } as Actor, channel: 'api', organizationId: org.id, now: new Date('2026-07-25T09:00:00Z') });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const listed = (input: Record<string, unknown>) => run('receipt.list', input);
  const ids = async (input: Record<string, unknown>) => ((await listed(input))['receipts'] as Array<{ id: string }>).map((receipt) => receipt.id);
  let salt = 0;
  async function make(extra: Record<string, unknown> = {}, ready?: number) {
    salt += 1;
    const id = (await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`list-${salt}`)) }))['receipt'].id as string;
    const lines = ready === undefined ? {} : { netTotal: ready, taxTotal: 0, grossTotal: ready, lines: [{ description: 'x', accountId: categoryId, taxCodeKey: STD, net: Math.round(ready / 1.2), tax: ready - Math.round(ready / 1.2) }] };
    await run('receipt.update', { id, supplierName: `S${salt}`, currency: 'EUR', ...lines, ...extra });
    if (ready !== undefined) await run('receipt.mark_ready', { id });
    return id;
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'main', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'main@example.test', ownerName: 'main' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerImportCommands(registry, countries);
    registerReceiptCommands(registry, countries);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    categoryId = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.office_supplies'`, [org.id]))[0]?.id as string;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('sorts by the document date then id, receipts without a date last (oldest) or first (newest), and pages without loss or repeat', async () => {
    const all = [
      await make({ issueDate: '2026-03-10' }),
      await make(),
      await make({ issueDate: '2026-03-10' }),
      await make({ issueDate: '2026-03-11' }),
      await make(),
      await make({ issueDate: '2026-03-10' }),
      await make({ issueDate: '2026-03-12' }),
    ];
    const [a, b, c, d, e, f, g] = all as [string, string, string, string, string, string, string];
    const oldest = await ids({});
    expect(oldest).toEqual([a, c, f, d, g, b, e]);
    expect(await ids({ order: 'newest' })).toEqual([e, b, g, d, f, c, a]);
    for (const order of ['oldest', 'newest'] as const) {
      const whole = await ids({ order });
      for (const limit of [1, 2, 3]) {
        const paged: string[] = [];
        let afterId: string | null = null;
        for (let guard = 0; guard < 20; guard += 1) {
          const page: Record<string, any> = await listed({ order, limit, ...(afterId !== null && { afterId }) });
          paged.push(...page['receipts'].map((receipt: { id: string }) => receipt.id));
          afterId = page['nextAfterId'];
          if (afterId === null) break;
        }
        expect(paged).toEqual(whole);
      }
    }
    expect(await ids({ afterId: '00000000-0000-7000-8000-00000000dead' })).toEqual([]);
    // a cursor the filter does not show is no cursor
    expect(await ids({ afterId: b, from: '2026-03-01' })).toEqual([]);
    // the period applies to the page: both ends inclusive
    const march10 = await listed({ from: '2026-03-10', to: '2026-03-11' });
    expect(march10['receipts'].map((receipt: { id: string }) => receipt.id)).toEqual([a, c, f, d]);
    expect(march10).toMatchObject({ withoutDate: 2, withoutAmount: 0 });
    expect(await ids({ from: '2026-03-10', to: '2026-03-12', missing: 'date' })).toEqual([b, e]);
  });

  it('filters by the supply date: the end of the supply period, else the document date', async () => {
    const period = await make({ issueDate: '2026-05-02', serviceDateFrom: '2026-05-01', serviceDateTo: '2026-05-31' });
    const plain = await make({ issueDate: '2026-05-15' });
    await make({ issueDate: '2026-06-10' });
    const page = await listed({ dateField: 'supply', from: '2026-05-01', to: '2026-05-31' });
    expect(page['receipts'].map((receipt: { id: string }) => receipt.id)).toEqual([plain, period]);
    expect(page['withoutDate']).toBe(2); // the two receipts of the first test without a date of their own
  });

  it('filters by the payment date, the date of the posted entry; the ones not booked yet are missing, a rejected one is not', async () => {
    const early = await make({ issueDate: '2026-02-01' }, 120_00);
    const later = await make({ issueDate: '2026-02-01' }, 240_00);
    const drafted = await make({ issueDate: '2026-02-01' }, 360_00);
    const review = await make({ issueDate: '2026-02-01' });
    const inbox = (await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('inbox-x')) }))['receipt'].id as string;
    const rejected = await make({ issueDate: '2026-02-01' });
    await run('receipt.reject', { id: rejected, reason: 'no' });
    await run('journal.post', { id: (await run('receipt.book', { id: early, paymentDate: '2026-07-03', paymentAccount: 'bank' }))['entry'].id });
    await run('journal.post', { id: (await run('receipt.book', { id: later, paymentDate: '2026-07-04', paymentAccount: 'bank' }))['entry'].id });
    await run('receipt.book', { id: drafted, paymentDate: '2026-07-03', paymentAccount: 'bank' });

    const page = await listed({ dateField: 'payment', from: '2026-07-03', to: '2026-07-03' });
    expect(page['receipts'].map((receipt: { id: string }) => receipt.id)).toEqual([early]);
    const notBooked = new Set([review, inbox, drafted]);
    // everything of the earlier tests is not booked either (status needs_review, ready never booked): count by the database
    const expected = Number((await rows(`SELECT count(*) AS n FROM receipt WHERE organization_id = $1 AND status IN ('inbox', 'needs_review', 'ready')`, [org.id]))[0]?.n);
    expect(page['withoutDate']).toBe(expected);
    const missing = new Set(await ids({ dateField: 'payment', from: '2026-07-03', missing: 'date', limit: 200 }));
    for (const id of notBooked) expect(missing.has(id)).toBe(true);
    expect(missing.has(rejected)).toBe(false);
    expect(missing.has(early)).toBe(false);
    expect(missing.size).toBe(expected);
    expect((await ids({ dateField: 'payment', status: 'booked' }))).toEqual([early, later]);
    expect((await ids({ dateField: 'payment', status: 'booked', order: 'newest' }))).toEqual([later, early]);
    expect(await ids({ dateField: 'payment', status: 'booked', from: '2026-07-04' })).toEqual([later]);
  });

  it('dates an imported receipt by the posted entries that carry it: not reversed, no reversal; the latest inside the period; none: no date and not counted as missing', async () => {
    let n = 0;
    const bank = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND system_role = 'bank'`, [org.id]))[0]?.id as string;
    const imported = async () => {
      n += 1;
      return (await run('receipt.import', { sourceSystem: 'sevdesk', sourceKind: 'voucher', sourceId: `imp-${salt}-${n}`, kind: 'invoice', supplierName: `Imp${n}`, supplierVatId: null, documentNumber: `I-${n}`, issueDate: '2025-01-10', dueDate: null, currency: 'EUR', netTotal: 100_00, taxTotal: 0, grossTotal: 100_00, paymentHints: {}, lines: [{ description: 'x', accountId: null, net: 100_00, tax: 0, rateBp: 0 }], relatesTo: '2025-01-10' }))['id'] as string;
    };
    const pay = async (receiptId: string | null, date: string, tag: string) => {
      n += 1;
      const entry = await run('import.entry', { sourceSystem: 'sevdesk', sourceKind: 'payment', sourceId: `pay-${salt}-${n}-${tag}`, entryDate: date, description: 'Import', lines: [{ accountId: categoryId, amount: 100_00, currency: 'EUR', ...(receiptId !== null && { receiptId }) }, { accountId: bank, amount: -100_00, currency: 'EUR' }] });
      return entry['id'] as string;
    };
    const two = await imported();
    await pay(two, '2025-03-05', 'a');
    await pay(two, '2025-04-20', 'b');
    const none = await imported();
    const reversedOnly = await imported();
    const mistaken = await pay(reversedOnly, '2025-03-07', 'c');
    await run('journal.reverse', { id: mistaken });
    const inRange = { dateField: 'payment', status: 'imported', limit: 200 };
    // two entries in different months: it shows in either month, a period without one drops it
    expect(await ids({ ...inRange, from: '2025-03-01', to: '2025-03-31' })).toEqual([two]);
    expect(await ids({ ...inRange, from: '2025-04-01', to: '2025-04-30' })).toEqual([two]);
    expect(await ids({ ...inRange, from: '2025-05-01' })).toEqual([]);
    // the reversed entry and its reversal are no payment dates; the receipt without an entry has none
    expect(await ids({ ...inRange, from: '2025-01-01', to: '2025-12-31' })).toEqual([two]);
    // no period: the latest date decides
    const other = await imported();
    await pay(other, '2025-04-01', 'd');
    // the ones without a date come first when newest (by id), then the latest date: two (04-20), other (04-01)
    expect(await ids({ ...inRange, order: 'newest' })).toEqual([...[none, reversedOnly].sort().reverse(), two, other]);
    // inside April the latest inside the period decides: two = 04-20, other = 04-01
    expect(await ids({ ...inRange, from: '2025-04-01', to: '2025-04-30', order: 'newest' })).toEqual([two, other]);
    // paging by one keeps the order
    expect(await ids({ ...inRange, from: '2025-03-01', to: '2025-04-30', order: 'oldest', limit: 1 })).toEqual([other]);
    expect(await ids({ ...inRange, from: '2025-03-01', to: '2025-04-30', order: 'oldest', limit: 1, afterId: other })).toEqual([two]);
    expect(await ids({ ...inRange, from: '2025-03-01', to: '2025-04-30', order: 'oldest', limit: 1, afterId: two })).toEqual([]);
    // not "not booked yet": never in the missing list or the count
    const page = await listed({ dateField: 'payment', from: '2025-03-01', to: '2025-03-31' });
    const missing = await ids({ dateField: 'payment', from: '2025-03-01', missing: 'date', limit: 200 });
    for (const id of [two, none, reversedOnly, other]) expect(missing).not.toContain(id);
    const expected = Number((await rows(`SELECT count(*) AS n FROM receipt WHERE organization_id = $1 AND status IN ('inbox', 'needs_review', 'ready')`, [org.id]))[0]?.n);
    expect(page['withoutDate']).toBe(expected);
  });

  it('filters by the amount without its sign (a credit note with a negative gross too), lists and counts the receipts without an amount', async () => {
    const stamp = await make({ issueDate: '2026-09-10' }, 49_90);
    const credit = await make({ issueDate: '2026-09-11', kind: 'credit_note', grossTotal: -60_00 });
    await make({ issueDate: '2026-09-12' }, 1000_00);
    const blank = await make({ issueDate: '2026-09-13' });
    const base = { from: '2026-09-01', to: '2026-09-30' };
    const page = await listed({ ...base, amountFrom: 40_00, amountTo: 100_00 });
    expect(page['receipts'].map((receipt: { id: string }) => receipt.id)).toEqual([stamp, credit]);
    expect(page).toMatchObject({ withoutAmount: 1, withoutDate: 0 });
    expect(await ids({ ...base, amountFrom: 49_90, amountTo: 49_90 })).toEqual([stamp]);
    expect(await ids({ ...base, amountFrom: 60_00, amountTo: 60_00 })).toEqual([credit]);
    expect(await ids({ ...base, amountFrom: 40_00, missing: 'amount' })).toEqual([blank]);
    // without a period the receipts without an amount of every date count
    expect((await listed({ amountFrom: 40_00 }))['withoutAmount']).toBeGreaterThanOrEqual(1);
    // `missing` zeroes both counts
    expect(await listed({ ...base, amountFrom: 40_00, missing: 'amount' })).toMatchObject({ withoutDate: 0, withoutAmount: 0 });
    expect(await listed({})).toMatchObject({ withoutDate: 0, withoutAmount: 0 });
  });

  it('sorts by name, number and amount, receipts without the value last in both orders, and pages without loss or repeat', async () => {
    // Six receipts made for this test only; the filter `ids` keeps the others of the file out.
    const r1 = await make({ supplierName: 'Émile', documentNumber: 'b-2' , issueDate: '2026-03-01'}, 500_00);
    const r2 = await make({ supplierName: 'emile', documentNumber: 'B-2' , issueDate: '2026-03-01'}, 300_00);
    const r3 = await make({ supplierName: 'Zeta', documentNumber: null , issueDate: '2026-03-01'}, 500_00);
    const r4 = await make({ supplierName: null, documentNumber: 'c-3', issueDate: '2026-03-01' }, 100_00);
    const r5 = await make({ supplierName: 'alpha', documentNumber: 'A-1' });
    const r6 = await make({ supplierName: null, documentNumber: null });
    const only = [r1, r2, r3, r4, r5, r6];
    // Ties go by id in the direction of the order (receipts without the value last, among themselves by id too).
    const tie = (order: 'oldest' | 'newest', ...group: string[]) => (order === 'oldest' ? [...group].sort() : [...group].sort().reverse());
    const expected = (sort: 'name' | 'number' | 'amount', order: 'oldest' | 'newest') => {
      const t = (...group: string[]) => tie(order, ...group);
      if (sort === 'name') return order === 'oldest' ? [r5, ...t(r1, r2), r3, ...t(r4, r6)] : [r3, ...t(r1, r2), r5, ...t(r4, r6)];
      if (sort === 'number') return order === 'oldest' ? [r5, ...t(r1, r2), r4, ...t(r3, r6)] : [r4, ...t(r1, r2), r5, ...t(r3, r6)];
      return order === 'oldest' ? [r4, r2, ...t(r1, r3), ...t(r5, r6)] : [...t(r1, r3), r2, r4, ...t(r5, r6)];
    };
    for (const sort of ['name', 'number', 'amount'] as const) {
      for (const order of ['oldest', 'newest'] as const) {
        const whole = await ids({ ids: only, sort, order });
        expect(whole, `${sort} ${order}`).toEqual(expected(sort, order));
        for (const limit of [1, 2, 3]) {
          const paged: string[] = [];
          let afterId: string | null = null;
          for (let guard = 0; guard < 20; guard += 1) {
            const page: Record<string, any> = await listed({ ids: only, sort, order, limit, ...(afterId !== null && { afterId }) });
            paged.push(...page['receipts'].map((receipt: { id: string }) => receipt.id));
            afterId = page['nextAfterId'];
            if (afterId === null) break;
          }
          expect(paged, `${sort} ${order} by ${limit}`).toEqual(whole);
        }
      }
    }
    // a filter beside a sort: only receipts with a gross total of at least 300,00, sorted by name
    expect(await ids({ ids: only, sort: 'name', amountFrom: 300_00 })).toEqual([...tie('oldest', r1, r2), r3]);
    // a cursor the filter does not show is no cursor
    expect(await ids({ ids: only, sort: 'name', amountFrom: 300_00, afterId: r5 })).toEqual([]);
  });

  it('searches supplier, number and line descriptions on every word, without case and accents, with sort and paging (ADR-0067)', async () => {
    const described = async (header: Record<string, unknown>, description: string, gross: number) => {
      const id = await make(header);
      await run('receipt.update', { id, netTotal: gross, taxTotal: 0, grossTotal: gross, lines: [{ description, accountId: categoryId, taxCodeKey: STD, net: gross, tax: 0 }] });
      return id;
    };
    const a = await described({ supplierName: 'Zqx Émile', documentNumber: 'RE-100%', issueDate: '2026-04-01' }, 'Büromaterial Straße', 49_90);
    const b = await described({ supplierName: 'Zqx Alpha', documentNumber: 'RE-1005', issueDate: '2026-04-02' }, 'Toner\\Kit', 120_00);
    const c = await make({ supplierName: null, documentNumber: 'zqx_7' });
    const found = async (search: string, extra: Record<string, unknown> = {}) => ids({ search, ...extra });
    expect([...(await found('ZQX'))].sort()).toEqual([a, b, c].sort());
    expect(await found('zqx emile buromaterial')).toEqual([a]);
    expect(await found('zqx strasse')).toEqual([a]);
    expect(await found('emile toner')).toEqual([]);
    expect(await found('zqx 100%')).toEqual([a]);
    expect(await found('zqx_7')).toEqual([c]);
    expect(await found('toner\\kit')).toEqual([b]);
    expect(await found('zqx 49,90')).toEqual([a]);
    expect(await found('zqx 120')).toEqual([b]);
    expect(await found('zqx', { sort: 'name', limit: 1 })).toEqual([b]);
    expect(await found('zqx', { sort: 'name', limit: 5, afterId: b })).toEqual([a, c]);
    expect(await found('zqx', { dateField: 'issue', order: 'newest', limit: 5, afterId: c })).toEqual([b, a]);
    expect(await found('zqx', { sort: 'amount', order: 'newest', status: 'needs_review' })).toEqual([b, a, c]);
    expect(await listed({ search: 'zqx', from: '2026-04-01' })).toMatchObject({ withoutDate: 1 });
    expect(await listed({ search: 'zqx', amountFrom: 1 })).toMatchObject({ withoutAmount: 1 });
  });
});
