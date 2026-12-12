/**
 * Closing a year on PostgreSQL (ADR-0051, slice 2): the checklist counts of `fiscal_year.close_check` with a draft entry, an open bank transaction and a
 * receipt in review (each scoped to its own organization), the close with accepted keys and what the audit log keeps, the list with the time and the
 * actor, and the trigger of migration 0081 (a closed year never opens again and is never removed). The same checklist on in-memory stores is in
 * year-close.test.ts. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise.
 */
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { austria } from '@marie/country-at';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';

type Org = { id: string; user: string };
type Item = { key: string; weight: string; count: number; open: boolean; detail?: string };

const ntry = (ref: string, amount: number, date: string): string =>
  `<Ntry><AcctSvcrRef>${ref}</AcctSvcrRef><Amt Ccy="EUR">${(Math.abs(amount) / 100).toFixed(2)}</Amt><CdtDbtInd>${amount > 0 ? 'CRDT' : 'DBIT'}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${date}</Dt></BookgDt><ValDt><Dt>${date}</Dt></ValDt>` +
  `<NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Gegenpartei</Nm></Cdtr></RltdPties><RmtInf><Ustrd>Zahlung</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`;
const camt = (rows: Array<[string, number, string]>): string => {
  const closing = rows.reduce((sum, row) => sum + row[1], 0);
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId><CreDtTm>2026-07-01T00:00:00</CreDtTm></GrpHdr>` +
    `<Stmt><Id>S1</Id><FrToDt><FrDtTm>2026-01-01T00:00:00</FrDtTm><ToDtTm>2026-12-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>AT611904300234573201</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
    `<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">0.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-01-01</Dt></Dt></Bal>` +
    `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${(Math.abs(closing) / 100).toFixed(2)}</Amt><CdtDbtInd>${closing >= 0 ? 'CRDT' : 'DBIT'}</CdtDbtInd><Dt><Dt>2026-12-31</Dt></Dt></Bal>${rows.map((row) => ntry(...row)).join('')}</Stmt></BkToCstmrStmt></Document>`
  );
};

describe.skipIf(!databaseTestsEnabled)('closing a year on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'main' | 'other', Org>;
  const { registry } = createCommandRegistry();
  const scopes = new Set(registry.list().map((command) => command.scope));
  let draftId: string;

  const ctx = (org: Org, now: string): CommandContext => ({ actor: { type: 'user', id: org.user, scopes } as Actor, channel: 'api', organizationId: org.id, now: new Date(now) });
  const AFTER = '2027-01-15T10:00:00Z';
  const call = async (org: Org, name: string, input: unknown, now = AFTER) => executor.execute(name, input, ctx(org, now));
  const run = async (org: Org, name: string, input: unknown, now = '2026-05-20T10:00:00Z') => {
    const result = await call(org, name, input, now);
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const items = async (org: Org, year = 2026) => ((await run(org, 'fiscal_year.close_check', { year }, AFTER))['items'] as Item[]);
  const item = async (org: Org, key: string, year = 2026) => (await items(org, year)).find((entry) => entry.key === key);

  const setupOrg = async (key: 'main' | 'other') => {
    const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
    const org = { id: created.organizationId, user: created.ownerUserId };
    orgs[key] = org;
    await run(org, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'none', profitVatTreatment: 'net' });
    const accounts = (await run(org, 'account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; templateKey: string | null }>;
    const fees = accounts.find((account) => account.templateKey === 'AT:ea.bank_fees')?.id as string;
    const bank = (await run(org, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'] as { id: string };
    return { org, fees, bank };
  };
  const bankRow = async (org: Org, bankId: string, rows: Array<[string, number, string]>) => {
    const uploaded = await run(org, 'bank_statement.upload', { fileName: 'statement.xml', contentBase64: encodeBase64(new TextEncoder().encode(camt(rows))), bankAccountId: bankId });
    await run(org, 'bank_statement.import', { id: uploaded['statement'].id });
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const main = await setupOrg('main');
    const other = await setupOrg('other');
    // main: a draft entry, a receipt in review dated 2026 (and one of 2025), an open bank transaction of 2026
    const draft = await run(main.org, 'booking.record_expense', { paymentDate: '2026-03-10', paymentAccount: 'bank', description: 'Papier', lines: [{ accountId: main.fees, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }] });
    draftId = draft['entry'].id as string;
    for (const [name, issueDate] of [['a', '2026-05-03'], ['b', '2025-05-03']] as const) {
      const captured = await run(main.org, 'receipt.capture', { fileName: `${name}.pdf`, contentBase64: encodeBase64(samplePdf(`r-${name}`)) });
      await run(main.org, 'receipt.update', { id: captured['receipt'].id, supplierName: 'X', documentNumber: name, issueDate, currency: 'EUR' });
    }
    await bankRow(main.org, main.bank.id, [['R1', -50_00, '2026-05-02'], ['R0', -5_00, '2025-12-30']]);
    // other: the same things, which must not show up in main
    for (const name of ['c', 'd']) await run(other.org, 'receipt.capture', { fileName: `${name}.pdf`, contentBase64: encodeBase64(samplePdf(`r-${name}`)) });
    await run(other.org, 'booking.record_expense', { paymentDate: '2026-04-10', paymentAccount: 'bank', description: 'Toner', lines: [{ accountId: other.fees, taxCodeKey: 'AT:vat.standard', net: 10_00, tax: 2_00 }] });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('counts the draft entry, the receipt in review and the open bank transaction of the year, for its own organization', async () => {
    const list = await items(orgs.main);
    expect(list).toHaveLength(10);
    expect(list.find((entry) => entry.key === 'draft_entries')).toMatchObject({ weight: 'blocks', count: 1, open: true });
    expect(list.find((entry) => entry.key === 'receipts_unbooked')).toMatchObject({ weight: 'should', count: 1, open: true });
    expect(list.find((entry) => entry.key === 'bank_transactions_open')).toMatchObject({ weight: 'should', count: 1, open: true });
    expect(list.find((entry) => entry.key === 'year_not_over')).toMatchObject({ count: 0 });
    // the other organization has a draft of its own and two receipts without a document date
    expect(await item(orgs.other, 'draft_entries')).toMatchObject({ count: 1 });
    expect(await item(orgs.other, 'receipts_unbooked')).toMatchObject({ count: 0 });
    expect(await item(orgs.other, 'bank_transactions_open')).toMatchObject({ count: 0 });
    expect(await item(orgs.main, 'draft_entries', 2025)).toMatchObject({ count: 0 });
    expect(await item(orgs.main, 'receipts_unbooked', 2025)).toMatchObject({ count: 1 });
    // a transaction before the start date of its bank account is not "open"
    expect(await item(orgs.main, 'bank_transactions_open', 2025)).toMatchObject({ count: 0 });
  });

  it('refuses while the draft stands, then asks for the open items by name, then closes and keeps what was accepted', async () => {
    const blocked = await call(orgs.main, 'fiscal_year.close', { year: 2026 });
    expect(blocked).toMatchObject({ status: 'rejected', code: 'close_blocked' });
    expect(String((blocked as { details?: string }).details)).toContain('draft_entries');
    await run(orgs.main, 'journal.post', { id: draftId });
    expect(await call(orgs.main, 'fiscal_year.close', { year: 2026 })).toMatchObject({ status: 'rejected', code: 'close_check_open' });
    const open = (await items(orgs.main)).filter((entry) => entry.weight === 'should' && entry.open).map((entry) => entry.key).sort();
    expect(open).toEqual(['accounts_without_line', 'bank_transactions_open', 'receipts_unbooked'].filter((key) => open.includes(key)).sort());
    expect(open).toEqual(expect.arrayContaining(['bank_transactions_open', 'receipts_unbooked']));
    const closed = await run(orgs.main, 'fiscal_year.close', { year: 2026, accepted: open }, AFTER);
    expect(closed).toMatchObject({ year: 2026, status: 'closed', imported: false });
    expect((closed['accepted'] as Array<{ key: string }>).map((entry) => entry.key).sort()).toEqual(open);
    expect(closed['accepted']).toEqual(expect.arrayContaining([{ key: 'receipts_unbooked', count: 1 }, { key: 'bank_transactions_open', count: 1 }]));
    // the audit log holds the accepted keys with their counts
    const events = (await t.admin.query(`SELECT entry -> 'output' AS output FROM audit_event WHERE organization_id = $1 AND command = 'fiscal_year.close'`, [orgs.main.id])).rows;
    expect(events).toHaveLength(1);
    expect(events[0].output.accepted).toEqual(expect.arrayContaining([{ key: 'receipts_unbooked', count: 1 }]));
    // the list says when and by whom; the other organization is untouched
    const listed = (await run(orgs.main, 'fiscal_year.list', {}))['years'] as Array<Record<string, any>>;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ year: 2026, status: 'closed', imported: false, closedBy: { type: 'user', id: orgs.main.user } });
    expect(typeof listed[0]?.['closedAt']).toBe('string');
    expect(((await run(orgs.other, 'fiscal_year.list', {}))['years'] as unknown[]).length).toBe(0);
    // closing again changes nothing
    expect(await run(orgs.main, 'fiscal_year.close', { year: 2026 }, AFTER)).toMatchObject({ status: 'closed', accepted: [] });
  });

  it('keeps a closed year closed in the database: no update to open, no delete (migration 0081)', async () => {
    await expect(t.admin.query(`UPDATE fiscal_period SET status = 'open' WHERE organization_id = $1 AND year = 2026`, [orgs.main.id])).rejects.toThrow(/marie:period_closed/);
    await expect(t.admin.query(`DELETE FROM fiscal_period WHERE organization_id = $1 AND year = 2026`, [orgs.main.id])).rejects.toThrow(/marie:period_closed/);
    // an open year can still be changed and removed; a closed one can still be read
    await t.admin.query(`INSERT INTO fiscal_period (organization_id, year, status) VALUES ($1, 2031, 'open')`, [orgs.main.id]);
    await t.admin.query(`UPDATE fiscal_period SET status = 'closed' WHERE organization_id = $1 AND year = 2031`, [orgs.main.id]);
    await expect(t.admin.query(`UPDATE fiscal_period SET status = 'open' WHERE organization_id = $1 AND year = 2031`, [orgs.main.id])).rejects.toThrow(/marie:period_closed/);
    // no other column of a closed row changes either (migration 0086): the year, the time of closing, who closed it
    for (const set of [`year = 2099`, `closed_at = now() + interval '1 day'`, `closed_by_actor_id = 'someone'`, `imported = true`]) {
      await expect(t.admin.query(`UPDATE fiscal_period SET ${set} WHERE organization_id = $1 AND year = 2026`, [orgs.main.id])).rejects.toThrow(/marie:period_closed/);
    }
    // an update that changes nothing passes
    await t.admin.query(`UPDATE fiscal_period SET status = 'closed' WHERE organization_id = $1 AND year = 2026`, [orgs.main.id]);
    expect((await t.admin.query(`SELECT year, status FROM fiscal_period WHERE organization_id = $1 AND year IN (2026, 2099)`, [orgs.main.id])).rows).toEqual([{ year: 2026, status: 'closed' }]);
    // closing a closed year again through the command still works
    expect(await run(orgs.main, 'fiscal_year.close', { year: 2026 }, AFTER)).toMatchObject({ status: 'closed' });
    expect((await t.admin.query(`SELECT status FROM fiscal_period WHERE organization_id = $1 AND year = 2026`, [orgs.main.id])).rows).toEqual([{ status: 'closed' }]);
  });
});
