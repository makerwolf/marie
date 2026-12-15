import { LedgerError } from '@marie/ledger';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgLedgerRepository } from './ledger-repository.js';
import { bindTransaction } from './unit-of-work.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, seedOrganization, type TestDatabase } from './testing.js';

const actor = { type: 'user' as const, id: 'u1', scopes: new Set<string>() };

describe.skipIf(!databaseTestsEnabled)('journal integrity in PostgreSQL', () => {
  let t: TestDatabase;
  let org: string;
  let bank: string;
  let sales: string;

  beforeAll(async () => {
    t = await createTestDatabase();
    org = await seedOrganization(t.admin);
    const insert = async (key: string, kind: string) =>
      (
        await t.admin.query<{ id: string }>(
          `INSERT INTO account (organization_id, key, name, kind) VALUES ($1, $2, $2, $3) RETURNING id`,
          [org, key, kind],
        )
      ).rows[0]?.id as string;
    bank = await insert('bank', 'asset');
    sales = await insert('sales', 'income');
  });
  afterAll(async () => {
    await t.drop();
  });

  /** A draft with the given lines, optionally posted, written with plain SQL in one transaction. */
  async function writeEntry(
    client: pg.PoolClient,
    lines: Array<[account: string, amount: number, currency?: string]>,
    options: { date?: string; post?: boolean; reverses?: string } = {},
  ): Promise<string> {
    const entry = await client.query<{ id: string }>(
      `INSERT INTO journal_entry (organization_id, entry_date, description, reverses_entry_id) VALUES ($1, $2, 'test', $3) RETURNING id`,
      [org, options.date ?? '2026-03-01', options.reverses ?? null],
    );
    const id = entry.rows[0]?.id as string;
    for (const [index, [account, amount, currency]] of lines.entries()) {
      await client.query(
        `INSERT INTO journal_line (organization_id, entry_id, position, account_id, amount, currency) VALUES ($1, $2, $3, $4, $5, $6)`,
        [org, id, index + 1, account, amount, currency ?? 'EUR'],
      );
    }
    if (options.post === true) await client.query(`UPDATE journal_entry SET status = 'posted' WHERE id = $1`, [id]);
    return id;
  }
  const inTx = <T>(work: (client: pg.PoolClient) => Promise<T>) => inOrganization(t.app, org, work);
  const postedEntry = (lines: Array<[string, number, string?]> = [[bank, 100], [sales, -100]], date?: string) =>
    inTx((client) => writeEntry(client, lines, { post: true, ...(date !== undefined && { date }) }));

  it('lets drafts be edited and deleted, then posts with a gapless sequence number', async () => {
    const id = await inTx(async (client) => {
      const draft = await writeEntry(client, [[bank, 500], [sales, -500]]);
      await client.query(`UPDATE journal_entry SET description = 'edited' WHERE id = $1`, [draft]);
      await client.query(`UPDATE journal_line SET amount = 700 WHERE entry_id = $1 AND position = 1`, [draft]);
      await client.query(`UPDATE journal_line SET amount = -700 WHERE entry_id = $1 AND position = 2`, [draft]);
      return draft;
    });
    const deleted = await inTx(async (client) => {
      const throwaway = await writeEntry(client, [[bank, 1], [sales, -1]]);
      await client.query(`DELETE FROM journal_entry WHERE id = $1`, [throwaway]);
      return (await client.query(`SELECT count(*)::int AS n FROM journal_line WHERE entry_id = $1`, [throwaway])).rows[0];
    });
    expect(deleted).toEqual({ n: 0 });
    await inTx((client) => client.query(`UPDATE journal_entry SET status = 'posted' WHERE id = $1`, [id]));
    const row = (
      await inTx((client) =>
        client.query(`SELECT sequence_no, status, posted_by_actor_type, posted_by_actor_id, posted_at IS NOT NULL AS has_time FROM journal_entry WHERE id = $1`, [id]),
      )
    ).rows[0];
    expect(row).toMatchObject({ status: 'posted', posted_by_actor_type: 'user', posted_by_actor_id: 'test-user', has_time: true });
    expect(row.sequence_no).toBeGreaterThanOrEqual(1);
  });

  it('refuses to create an entry that is already posted and to post without an actor', async () => {
    await expect(
      inTx((client) =>
        client.query(`INSERT INTO journal_entry (organization_id, entry_date, description, status) VALUES ($1, '2026-03-01', 'x', 'posted')`, [org]),
      ),
    ).rejects.toThrow(/marie:not_a_draft/);
    await expect(
      inOrganization(t.app, org, (client) => writeEntry(client, [[bank, 5], [sales, -5]], { post: true }), null),
    ).rejects.toThrow(/marie:actor_missing/);
  });

  it('rejects an unbalanced posting at commit and leaves nothing behind', async () => {
    const before = (await t.admin.query(`SELECT count(*)::int AS n FROM journal_entry`)).rows[0];
    await expect(inTx((client) => writeEntry(client, [[bank, 100], [sales, -90]], { post: true }))).rejects.toThrow(/marie:unbalanced/);
    // A single line cannot balance either, and two currencies must each sum to zero.
    await expect(inTx((client) => writeEntry(client, [[bank, 100]], { post: true }))).rejects.toThrow(/marie:too_few_lines/);
    await expect(
      inTx((client) => writeEntry(client, [[bank, 100, 'EUR'], [sales, -100, 'USD']], { post: true })),
    ).rejects.toThrow(/marie:unbalanced/);
    expect((await t.admin.query(`SELECT count(*)::int AS n FROM journal_entry`)).rows[0]).toEqual(before);
    // The same rule at the other end: balanced in two currencies is fine.
    await postedEntry([[bank, 100, 'EUR'], [sales, -100, 'EUR'], [bank, 70, 'USD'], [sales, -70, 'USD']]);
  });

  it('makes a posted entry and its lines immutable, also for the owner and a superuser', async () => {
    const id = await postedEntry();
    const owner = t.ownerPool();
    const attempts = [
      `UPDATE journal_entry SET description = 'changed' WHERE id = '${id}'`,
      `UPDATE journal_entry SET status = 'draft' WHERE id = '${id}'`,
      `DELETE FROM journal_entry WHERE id = '${id}'`,
      `UPDATE journal_line SET amount = 1 WHERE entry_id = '${id}'`,
      `DELETE FROM journal_line WHERE entry_id = '${id}'`,
      `INSERT INTO journal_line (organization_id, entry_id, position, account_id, amount, currency) VALUES ('${org}', '${id}', 9, '${bank}', 1, 'EUR')`,
    ];
    for (const sql of attempts) {
      await expect(inTx((client) => client.query(sql)), sql).rejects.toThrow(/marie:journal_immutable/);
      await expect(inOrganization(owner, org, (client) => client.query(sql)), sql).rejects.toThrow(/marie:journal_immutable/);
    }
    await expect(inOrganization(owner, org, (client) => client.query('TRUNCATE journal_entry CASCADE'))).rejects.toThrow(/marie:journal_immutable/);
    // Since 0006 filing_line_source references journal_line, so PostgreSQL itself refuses to truncate it without CASCADE.
    await expect(t.admin.query('TRUNCATE journal_line')).rejects.toThrow(/marie:journal_immutable|cannot truncate a table referenced/);
    await expect(t.admin.query('TRUNCATE journal_line CASCADE')).rejects.toThrow(/marie:(journal_immutable|filing_kept)/);
    const lines = await inTx((client) => client.query(`SELECT amount FROM journal_line WHERE entry_id = $1 ORDER BY position`, [id]));
    expect(lines.rows).toEqual([{ amount: 100 }, { amount: -100 }]);
  });

  it('assigns a gapless sequence_no under 20 concurrent postings, failed ones included', async () => {
    const base = (await t.admin.query<{ n: number }>(`SELECT last_sequence_no AS n FROM journal_head WHERE organization_id = $1`, [org])).rows[0]?.n as number;
    const jobs = Array.from({ length: 25 }, (_, i) =>
      // every fifth posting is unbalanced and fails at commit
      i % 5 === 4 ? () => postedEntry([[bank, 100], [sales, -1]]) : () => postedEntry([[bank, i + 1], [sales, -(i + 1)]]),
    );
    const results = await Promise.allSettled(jobs.map((job) => job()));
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(5);
    const numbers = (
      await t.admin.query<{ sequence_no: number }>(
        `SELECT sequence_no FROM journal_entry WHERE organization_id = $1 AND sequence_no > $2 ORDER BY sequence_no`,
        [org, base],
      )
    ).rows.map((row) => row.sequence_no);
    expect(numbers).toEqual(Array.from({ length: 20 }, (_, i) => base + i + 1));
    const all = (await t.admin.query<{ sequence_no: number }>(`SELECT sequence_no FROM journal_entry WHERE sequence_no IS NOT NULL ORDER BY sequence_no`)).rows.map(
      (row) => row.sequence_no,
    );
    expect(all).toEqual(Array.from({ length: all.length }, (_, i) => i + 1));
  });

  it('blocks a line insert that races with the posting of the same entry', async () => {
    const draft = await inTx((client) => writeEntry(client, [[bank, 10], [sales, -10]]));
    const poster = await t.app.connect();
    const writer = await t.app.connect();
    try {
      for (const client of [poster, writer]) {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.organization_id', $1, true), set_config('app.actor_type', 'user', true), set_config('app.actor_id', 'u1', true)`, [org]);
      }
      await poster.query(`UPDATE journal_entry SET status = 'posted' WHERE id = $1`, [draft]);
      // The writer waits for the poster's row lock instead of slipping an unbalanced line in.
      let settled = false;
      const insert = writer
        .query(`INSERT INTO journal_line (organization_id, entry_id, position, account_id, amount, currency) VALUES ($1, $2, 3, $3, 5, 'EUR')`, [org, draft, bank])
        .finally(() => (settled = true));
      const outcome = insert.then(() => 'inserted', (error: Error) => error.message);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(settled).toBe(false);
      await poster.query('COMMIT');
      expect(await outcome).toMatch(/marie:journal_immutable/);
    } finally {
      await writer.query('ROLLBACK').catch(() => undefined);
      await poster.query('ROLLBACK').catch(() => undefined);
      poster.release();
      writer.release();
    }
    const lines = await inTx((client) => client.query(`SELECT count(*)::int AS n FROM journal_line WHERE entry_id = $1`, [draft]));
    expect(lines.rows[0]).toEqual({ n: 2 });
  });

  it('does not skip a number after a failed posting', async () => {
    const last = (await t.admin.query<{ n: number }>(`SELECT last_sequence_no AS n FROM journal_head WHERE organization_id = $1`, [org])).rows[0]?.n as number;
    await expect(postedEntry([[bank, 3], [sales, -2]])).rejects.toThrow(/marie:unbalanced/);
    const id = await postedEntry();
    const row = (await t.admin.query(`SELECT sequence_no FROM journal_entry WHERE id = $1`, [id])).rows[0];
    expect(row).toEqual({ sequence_no: last + 1 });
  });

  it('rejects posting into a closed fiscal period and accepts an open one', async () => {
    await t.admin.query(`INSERT INTO fiscal_period (organization_id, year, status) VALUES ($1, 2024, 'closed'), ($1, 2026, 'open'), ($1, 2035, 'open')`, [org]);
    await expect(postedEntry([[bank, 10], [sales, -10]], '2024-12-31')).rejects.toThrow(/marie:period_closed/);
    const id = await postedEntry([[bank, 10], [sales, -10]], '2026-01-15');
    const row = (await t.admin.query(`SELECT fp.year FROM journal_entry e JOIN fiscal_period fp ON fp.id = e.fiscal_period_id WHERE e.id = $1`, [id])).rows[0];
    expect(row).toEqual({ year: 2026 });
    await postedEntry([[bank, 10], [sales, -10]], '2030-01-15'); // a year without a row counts as open
    // Closing is enforced on the next posting, even for an already prepared draft.
    const draft = await inTx((client) => writeEntry(client, [[bank, 1], [sales, -1]], { date: '2035-02-01' }));
    await t.admin.query(`UPDATE fiscal_period SET status = 'closed' WHERE organization_id = $1 AND year = 2035`, [org]);
    await expect(inTx((client) => client.query(`UPDATE journal_entry SET status = 'posted' WHERE id = $1`, [draft]))).rejects.toThrow(/marie:period_closed/);
    // (a closed year stays closed since migration 0081: no reopening here; the year 2035 is closed for the rest of this file)
  });

  it('reverses an entry once, with a mirrored posted entry', async () => {
    const original = await postedEntry([[bank, 250], [sales, -250]]);
    const reversal = await inTx((client) => writeEntry(client, [[bank, -250], [sales, 250]], { post: true, reverses: original }));
    expect(reversal).not.toBe(original);
    // second reversal: unique constraint (a draft would already occupy the slot)
    await expect(
      inTx((client) => writeEntry(client, [[bank, -250], [sales, 250]], { post: true, reverses: original })),
    ).rejects.toMatchObject({ code: '23505', constraint: 'journal_entry_reverses_once' });
    // a reversal that does not mirror, and one that points at a draft, are refused
    const other = await postedEntry([[bank, 40], [sales, -40]]);
    await expect(inTx((client) => writeEntry(client, [[bank, -30], [sales, 30]], { post: true, reverses: other }))).rejects.toThrow(
      /marie:reversal_mismatch/,
    );
    const draft = await inTx((client) => writeEntry(client, [[bank, 5], [sales, -5]]));
    await expect(inTx((client) => writeEntry(client, [[bank, -5], [sales, 5]], { post: true, reverses: draft }))).rejects.toThrow(
      /marie:reversal_target_not_posted/,
    );
  });

  it('refuses the reversal of an entry of a closed year even when the reversal is dated in an open year (migration 0086)', async () => {
    const original = await postedEntry([[bank, 90], [sales, -90]], '2040-05-01');
    const openYear = await postedEntry([[bank, 80], [sales, -80]], '2041-05-01');
    await t.admin.query(`INSERT INTO fiscal_period (organization_id, year, status) VALUES ($1, 2040, 'closed')`, [org]);
    await expect(inTx((client) => writeEntry(client, [[bank, -90], [sales, 90]], { post: true, reverses: original, date: '2041-02-01' }))).rejects.toThrow(/marie:period_closed/);
    expect((await t.admin.query(`SELECT count(*)::int AS n FROM journal_entry WHERE reverses_entry_id = $1`, [original])).rows[0]).toEqual({ n: 0 });
    // an entry of an open year is still reversible
    await inTx((client) => writeEntry(client, [[bank, -80], [sales, 80]], { post: true, reverses: openYear, date: '2041-06-01' }));
  });

  describe('repository', () => {
    const run = <T>(work: (repo: PgLedgerRepository) => Promise<T>) =>
      t.db.transaction().execute(async (trx) => {
        await bindTransaction(trx, org, actor);
        return work(new PgLedgerRepository(trx, org));
      });
    const lines = (a: number) => [
      { accountId: bank, amount: a, currency: 'EUR', tax: { code: 'X:std', rateBp: 2000, baseAmount: a, amount: 0 } },
      { accountId: sales, amount: -a, currency: 'EUR' },
    ];

    it('vatMovements sums the VAT system accounts of posted entries and leaves out opening entries', async () => {
      const vat = (
        await t.admin.query<{ id: string }>(
          `INSERT INTO account (organization_id, key, name, kind, system_role) VALUES ($1, 'vat_payable_t', 'VAT', 'liability', 'vat_payable') RETURNING id`,
          [org],
        )
      ).rows[0]?.id as string;
      await postedEntry([[bank, 120], [sales, -100], [vat, -20]], '2029-02-01');
      await postedEntry([[vat, 5], [bank, -5]], '2029-03-01');
      await postedEntry([[vat, 7], [bank, -7]], '2030-01-01');
      await inTx(async (client) => {
        const entry = await client.query<{ id: string }>(
          `INSERT INTO journal_entry (organization_id, entry_date, description, source_type) VALUES ($1, '2029-01-01', 'carry-over', 'opening') RETURNING id`,
          [org],
        );
        const id = entry.rows[0]?.id as string;
        await client.query(`INSERT INTO journal_line (organization_id, entry_id, position, account_id, amount, currency) VALUES ($1, $2, 1, $3, -700, 'EUR'), ($1, $2, 2, $4, 700, 'EUR')`, [org, id, vat, bank]);
        await client.query(`UPDATE journal_entry SET status = 'posted' WHERE id = $1`, [id]);
      });
      await inTx((client) => writeEntry(client, [[vat, 1000], [bank, -1000]], { date: '2029-04-01' })); // a draft
      const movements = await run((repo) => repo.vatMovements({ from: '2029-01-01', to: '2029-12-31' }));
      expect(movements).toEqual([{ accountId: vat, currency: 'EUR', balance: -15 }]);
    });

    it('posts, then reverses exactly once even when two reversals race', async () => {
      const posted = await run(async (repo) => repo.postEntry((await repo.createDraft({ entryDate: '2027-02-01', description: 'sale', sourceType: 'manual', lines: lines(1200) })).id));
      expect(posted.status).toBe('posted');
      expect(posted.sequenceNo).toBeGreaterThan(0);
      const outcomes = await Promise.allSettled([run((repo) => repo.reverseEntry(posted.id, {})), run((repo) => repo.reverseEntry(posted.id, {}))]);
      expect(outcomes.map((o) => o.status).sort()).toEqual(['fulfilled', 'rejected']);
      const rejected = outcomes.find((o): o is PromiseRejectedResult => o.status === 'rejected');
      expect(rejected?.reason).toMatchObject({ code: 'already_reversed' });
      const reversal = (outcomes.find((o) => o.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<PgLedgerRepository['reverseEntry']>>>).value;
      expect(reversal).toMatchObject({ status: 'posted', reversesEntryId: posted.id, entryDate: '2027-02-01' });
      expect(reversal.lines.map((line) => line.amount)).toEqual([-1200, 1200]);
      expect(reversal.lines[0]?.tax).toMatchObject({ baseAmount: -1200, amount: 0, rateBp: 2000 });
      const reloaded = await run((repo) => repo.getEntry(reversal.id));
      expect(reloaded?.lines).toEqual(reversal.lines);
    });

    it('reverses a posted entry even after one of its accounts has been archived', async () => {
      const posted = await run(async (repo) => repo.postEntry((await repo.createDraft({ entryDate: '2027-02-05', description: 'before archive', sourceType: 'manual', lines: lines(750) })).id));
      await run((repo) => repo.setAccountActive(sales, false));
      const reversal = await run((repo) => repo.reverseEntry(posted.id, {}));
      expect(reversal.status).toBe('posted');
      expect(reversal.reversesEntryId).toBe(posted.id);
      await run((repo) => repo.setAccountActive(sales, true));
    });

    it('translates database refusals to ledger errors', async () => {
      await expect(run((repo) => repo.createAccount({ key: 'bank', name: 'again', kind: 'asset' }))).rejects.toMatchObject({ code: 'duplicate_account_key' });
      await expect(
        run((repo) => repo.createDraft({ entryDate: '2027-02-01', description: 'x', sourceType: 'manual', lines: [{ accountId: '00000000-0000-7000-8000-000000000001', amount: 1, currency: 'EUR' }, { accountId: bank, amount: -1, currency: 'EUR' }] })),
      ).rejects.toMatchObject({ code: 'unknown_account' });
      await expect(run((repo) => repo.postEntry('00000000-0000-7000-8000-000000000001'))).rejects.toBeInstanceOf(LedgerError);
      await t.admin.query(`INSERT INTO fiscal_period (organization_id, year, status) VALUES ($1, 2031, 'closed')`, [org]);
      await expect(
        run(async (repo) => repo.postEntry((await repo.createDraft({ entryDate: '2031-05-05', description: 'late', sourceType: 'manual', lines: lines(5) })).id)),
      ).rejects.toMatchObject({ code: 'period_closed' });
    });

    it('filters and pages the list', async () => {
      const page = await run((repo) => repo.listEntries({ limit: 2, status: 'posted' }));
      expect(page).toHaveLength(2);
      const next = await run((repo) => repo.listEntries({ limit: 2, status: 'posted', ...(page[1] !== undefined && { afterId: page[1].id }) }));
      expect(next[0]?.id).not.toBe(page[0]?.id);
      expect(next.every((entry) => entry.status === 'posted')).toBe(true);
      const dated = await run((repo) => repo.listEntries({ limit: 50, from: '2027-01-01', to: '2027-12-31' }));
      expect(dated.every((entry) => entry.entryDate.startsWith('2027'))).toBe(true);
    });

    it('lists only the given ids (the filter "with an open inquiry"), none for an empty list', async () => {
      const all = await run((repo) => repo.listEntries({ limit: 200 }));
      const two = [all[0]?.id as string, all[2]?.id as string];
      expect((await run((repo) => repo.listEntries({ limit: 200, ids: two }))).map((entry) => entry.id)).toEqual(two);
      expect(await run((repo) => repo.listEntries({ limit: 200, ids: [] }))).toEqual([]);
    });

    it('filters by the debit total of the entry before paging (amountFrom, amountTo)', async () => {
      const all = await run((repo) => repo.listEntries({ limit: 500, order: 'date' }));
      const totals = await run((repo) => repo.debitTotals(all.map((entry) => entry.id)));
      const sums = all.map((entry) => (totals.get(entry.id) ?? []).map((total) => total.amount));
      const amounts = [...new Set(sums.flat())].sort((a, b) => a - b);
      expect(amounts.length).toBeGreaterThan(1);
      const low = amounts[0] as number;
      const high = amounts.at(-1) as number;
      const wanted = (from: number, to: number) => all.filter((_entry, index) => (sums[index] ?? []).some((sum) => sum >= from && sum <= to)).map((entry) => entry.id);
      // both bounds inclusive; an exact amount is from = to
      expect((await run((repo) => repo.listEntries({ limit: 500, order: 'date', amountFrom: low, amountTo: low }))).map((entry) => entry.id)).toEqual(wanted(low, low));
      expect((await run((repo) => repo.listEntries({ limit: 500, order: 'date', amountFrom: high }))).map((entry) => entry.id)).toEqual(wanted(high, Number.MAX_SAFE_INTEGER));
      expect((await run((repo) => repo.listEntries({ limit: 500, order: 'date', amountTo: high - 1 }))).map((entry) => entry.id)).toEqual(wanted(0, high - 1));
      // the filter runs before the limit and the cursor: pages of the filtered list
      const expected = wanted(low, high - 1);
      const paged: string[] = [];
      let cursor: string | undefined;
      for (;;) {
        const page = await run((repo) => repo.listEntries({ limit: 2, order: 'date', amountFrom: low, amountTo: high - 1, ...(cursor !== undefined && { afterId: cursor }) }));
        paged.push(...page.map((entry) => entry.id));
        if (page.length < 2) break;
        cursor = page.at(-1)?.id;
      }
      expect(paged).toEqual(expected);
    });

    it('pages newest first with the same cursor, and gives the debit totals of many entries in one query', async () => {
      const oldest = await run((repo) => repo.listEntries({ limit: 200 }));
      const newest = await run((repo) => repo.listEntries({ limit: 200, order: 'newest' }));
      expect(newest.map((entry) => entry.id)).toEqual([...oldest].reverse().map((entry) => entry.id));
      const first = await run((repo) => repo.listEntries({ limit: 2, order: 'newest' }));
      const second = await run((repo) => repo.listEntries({ limit: 2, order: 'newest', ...(first[1] !== undefined && { afterId: first[1].id }) }));
      expect(second.map((entry) => entry.id)).toEqual(newest.slice(2, 4).map((entry) => entry.id));

      // By entry date, newest first; equal dates by creation, newest first; the cursor is stable across pages.
      const byDate = await run((repo) => repo.listEntries({ limit: 200, order: 'date' }));
      const expectedByDate = [...oldest].sort((a, b) => (a.entryDate === b.entryDate ? (a.id < b.id ? 1 : -1) : a.entryDate < b.entryDate ? 1 : -1));
      expect(byDate.map((entry) => entry.id)).toEqual(expectedByDate.map((entry) => entry.id));
      const paged: string[] = [];
      let cursor: string | undefined;
      for (;;) {
        const page = await run((repo) => repo.listEntries({ limit: 3, order: 'date', ...(cursor !== undefined && { afterId: cursor }) }));
        paged.push(...page.map((entry) => entry.id));
        if (page.length < 3) break;
        cursor = page[page.length - 1]?.id;
      }
      expect(paged).toEqual(expectedByDate.map((entry) => entry.id));

      const totals = await run((repo) => repo.debitTotals(oldest.map((entry) => entry.id)));
      expect(await run((repo) => repo.debitTotals([]))).toEqual(new Map());
      for (const entry of oldest) {
        const full = await run((repo) => repo.getEntry(entry.id));
        const expected = new Map<string, number>();
        for (const line of full?.lines ?? []) if (line.amount > 0) expected.set(line.currency, (expected.get(line.currency) ?? 0) + line.amount);
        expect(new Map((totals.get(entry.id) ?? []).map((total) => [total.currency, total.amount]))).toEqual(expected);
      }
    });
  });

  it('keeps tax fields all-or-none and account keys unique per organization', async () => {
    await expect(
      inTx(async (client) => {
        const id = await writeEntry(client, [[bank, 1], [sales, -1]]);
        await client.query(`UPDATE journal_line SET tax_code = 'X:std' WHERE entry_id = $1 AND position = 1`, [id]);
      }),
    ).rejects.toMatchObject({ constraint: 'journal_line_tax_all_or_none' });
    const other = await seedOrganization(t.admin, 'Other');
    await inOrganization(t.app, other, (client) =>
      client.query(`INSERT INTO account (organization_id, key, name, kind) VALUES ($1, 'bank', 'Bank', 'asset')`, [other]),
    );
  });
});
