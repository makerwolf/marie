/**
 * Bank accounts on PostgreSQL (migration 0017): the constraints and guards of the table, tenant isolation, the repository
 * through the commands, bookings and invoice payments that name a bank account.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { registerInvoicingCommands } from '@marie/invoicing';
import { registerBankAccountCommands, registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'bank:read', 'bank:write', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'files:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });

type Org = { id: string; user: string };
const IBAN = 'AT611904300234573201';
const IBAN_2 = 'DE89370400440532013000';

describe.skipIf(!databaseTestsEnabled)('bank accounts on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'main' | 'other', Org>;

  const ctx = (org: Org): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') });
  const run = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(org: Org, work: (client: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });
  const accountId = async (org: Org, key: string) => (await rows(`SELECT id FROM account WHERE organization_id = $1 AND key = $2`, [org.id, key]))[0]?.id as string;
  const templateAccount = async (org: Org, templateKey: string) => (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = $2`, [org.id, templateKey]))[0]?.id as string;

  beforeAll(async () => {
    t = await createTestDatabase();
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBankAccountCommands(registry);
    registerBookingCommands(registry, countries);
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) } });
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
      await run(orgs[key], 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
      await run(orgs[key], 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    }
  });
  afterAll(async () => {
    await t.drop();
  });

  describe('the repository through the commands', () => {
    it('the first bank account takes the account with the system role bank, the second gets bank.2 as an asset account', async () => {
      const org = orgs.main;
      const first = (await run(org, 'bank_account.create', { name: 'Girokonto', iban: ` ${IBAN.slice(0, 4)} ${IBAN.slice(4).toLowerCase()} `, startDate: '2026-01-01' }))['bankAccount'];
      const roleAccount = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND system_role = 'bank'`, [org.id]))[0]?.id;
      expect(first).toMatchObject({ name: 'Girokonto', iban: IBAN, currency: 'EUR', ledgerAccountId: roleAccount, active: true, csvMapping: null, startDate: '2026-01-01' });
      const second = (await run(org, 'bank_account.create', { name: 'PayPal', startDate: '2026-02-01' }))['bankAccount'];
      expect(second).toMatchObject({ iban: null, currency: 'EUR' });
      expect(await rows(`SELECT key, name, kind, active, system_role FROM account WHERE id = $1`, [second.ledgerAccountId])).toEqual([
        { key: 'bank.2', name: 'PayPal', kind: 'asset', active: true, system_role: null },
      ]);
      expect((await run(org, 'bank_account.list', {}))['bankAccounts'].map((b: { name: string }) => b.name)).toEqual(['Girokonto', 'PayPal']);
      const stamps = await rows(`SELECT created_by_actor_type, created_by_actor_id FROM bank_account WHERE organization_id = $1 ORDER BY id`, [org.id]);
      expect(stamps).toEqual([
        { created_by_actor_type: 'user', created_by_actor_id: org.user },
        { created_by_actor_type: 'user', created_by_actor_id: org.user },
      ]);
    });

    it('updates round trip, refuses a taken IBAN with the stable code, and deactivating keeps the ledger account', async () => {
      const org = orgs.main;
      const [first, second] = (await run(org, 'bank_account.list', {}))['bankAccounts'] as Array<{ id: string; ledgerAccountId: string }>;
      const changed = (await run(org, 'bank_account.update', { id: second?.id, name: 'PayPal Business', iban: IBAN_2, startDate: '2026-03-01' }))['bankAccount'];
      expect(changed).toMatchObject({ name: 'PayPal Business', iban: IBAN_2, startDate: '2026-03-01', active: true });
      expect(await refused(org, 'bank_account.update', { id: second?.id, iban: IBAN })).toMatchObject({ reason: 'domain_error', code: 'duplicate_iban' });
      // the database holds the line too, whoever asks
      await expect(asApp(org, (c) => c.query(`UPDATE bank_account SET iban = $2 WHERE id = $1`, [second?.id, IBAN]))).rejects.toThrow(/bank_account_organization_id_iban_key/);
      expect((await run(org, 'bank_account.update', { id: second?.id, active: false }))['bankAccount']).toMatchObject({ active: false });
      expect(await rows(`SELECT active FROM account WHERE id = $1`, [second?.ledgerAccountId])).toEqual([{ active: true }]);
      await run(org, 'bank_account.update', { id: second?.id, active: true });
      expect(first?.id).toBeTruthy();
    });

    it('does not leave a ledger account behind when the create is refused', async () => {
      const org = orgs.main;
      expect(await refused(org, 'bank_account.create', { name: 'Doppelt', iban: IBAN, startDate: '2026-01-01' })).toMatchObject({ code: 'duplicate_iban' });
      expect(await refused(org, 'bank_account.create', { name: 'Falsch', iban: 'AT00 1234', startDate: '2026-01-01' })).toMatchObject({ code: 'invalid_iban' });
      expect(await rows(`SELECT key FROM account WHERE organization_id = $1 AND key LIKE 'bank.%' ORDER BY key`, [org.id])).toEqual([{ key: 'bank.2' }]);
    });
  });

  describe('bookings that name a bank account', () => {
    it('an expense on the second bank account moves the money on its ledger account; without the id on the role account', async () => {
      const org = orgs.main;
      const [first, second] = (await run(org, 'bank_account.list', {}))['bankAccounts'] as Array<{ id: string; ledgerAccountId: string }>;
      const category = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND kind = 'expense' ORDER BY key LIMIT 1`, [org.id]))[0]?.id as string;
      const book = (extra: Record<string, unknown>) =>
        run(org, 'booking.record_expense', { paymentDate: '2026-07-01', paymentAccount: 'bank', description: 'Papier', lines: [{ accountId: category, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }], ...extra });
      const onSecond = await book({ bankAccountId: second?.id });
      expect(onSecond['entry'].lines.at(-1)).toMatchObject({ accountId: second?.ledgerAccountId, amount: -120_00 });
      const plain = await book({});
      const roleAccount = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND system_role = 'bank'`, [org.id]))[0]?.id;
      expect(plain['entry'].lines.at(-1)).toMatchObject({ accountId: roleAccount, amount: -120_00 });
      expect((await book({ bankAccountId: first?.id }))['entry'].lines.at(-1)).toMatchObject({ accountId: roleAccount });
      await run(org, 'journal.post', { id: onSecond['entry'].id });
      expect(await rows(`SELECT sum(l.amount)::int AS balance FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id WHERE l.account_id = $1 AND e.status = 'posted'`, [second?.ledgerAccountId])).toEqual([{ balance: -120_00 }]);
    });

    it('refuses cash with a bank account, an unknown bank account and a deactivated one', async () => {
      const org = orgs.main;
      const [, second] = (await run(org, 'bank_account.list', {}))['bankAccounts'] as Array<{ id: string }>;
      const category = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND kind = 'expense' ORDER BY key LIMIT 1`, [org.id]))[0]?.id as string;
      const input = { paymentDate: '2026-07-01', paymentAccount: 'bank', description: 'Papier', lines: [{ accountId: category, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }] };
      expect(await refused(org, 'booking.record_expense', { ...input, paymentAccount: 'cash', bankAccountId: second?.id })).toMatchObject({ code: 'bank_account_needs_bank_role' });
      expect(await refused(org, 'booking.record_expense', { ...input, bankAccountId: crypto.randomUUID() })).toMatchObject({ code: 'unknown_bank_account' });
      // another organization's bank account does not exist for this one
      const foreign = (await run(orgs.other, 'bank_account.create', { name: 'Fremd', startDate: '2026-01-01' }))['bankAccount'];
      expect(await refused(org, 'booking.record_expense', { ...input, bankAccountId: foreign.id })).toMatchObject({ code: 'unknown_bank_account' });
      await run(org, 'bank_account.update', { id: second?.id, active: false });
      expect(await refused(org, 'booking.record_expense', { ...input, bankAccountId: second?.id })).toMatchObject({ code: 'bank_account_inactive' });
      await run(org, 'bank_account.update', { id: second?.id, active: true });
    });
  });

  describe('invoice payments', () => {
    let invoiceId: string;

    it('a payment names its bank account, the output and the row carry it, and the entry moves the money there', async () => {
      const org = orgs.main;
      const [, second] = (await run(org, 'bank_account.list', {}))['bankAccounts'] as Array<{ id: string; ledgerAccountId: string }>;
      await run(org, 'organization_profile.set', {
        legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567',
        email: 'office@muster.example', iban: IBAN, bic: 'BKAUATWW', defaultPaymentDays: 14,
      });
      const contact = (await run(org, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
      const draft = await run(org, 'invoice.draft.create', { contactId: contact, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ description: 'Fotoshooting', unitPrice: 1000_00 }] });
      invoiceId = (await run(org, 'invoice.issue', { id: draft['id'] }))['id'];

      const paid = await run(org, 'invoice.record_payment', { id: invoiceId, paymentDate: '2026-06-03', amount: 400_00, account: 'bank', bankAccountId: second?.id });
      expect(paid['payment']).toMatchObject({ role: 'bank', amount: 400_00, bankAccountId: second?.id });
      expect(paid['entry'].lines.find((l: { accountId: string }) => l.accountId === second?.ledgerAccountId)).toMatchObject({ amount: 400_00 });
      expect(await rows(`SELECT role, bank_account_id FROM document_payment WHERE journal_entry_id = $1`, [paid['entry'].id])).toEqual([{ role: 'bank', bank_account_id: second?.id }]);
      expect((await run(org, 'invoice.get', { id: invoiceId }))['document']['payments']).toEqual([expect.objectContaining({ bankAccountId: second?.id })]);

      // without the id: the role account and no bank account on the payment, as before
      const plain = await run(org, 'invoice.record_payment', { id: invoiceId, paymentDate: '2026-06-04', amount: 100_00, account: 'bank' });
      expect(plain['payment']).toMatchObject({ bankAccountId: null });
      expect(await rows(`SELECT bank_account_id FROM document_payment WHERE journal_entry_id = $1`, [plain['entry'].id])).toEqual([{ bank_account_id: null }]);
    });

    it('cash with a bank account and a deactivated bank account are refused, and nothing is stored', async () => {
      const org = orgs.main;
      const [, second] = (await run(org, 'bank_account.list', {}))['bankAccounts'] as Array<{ id: string }>;
      const before = await rows(`SELECT count(*)::int AS n FROM document_payment WHERE organization_id = $1`, [org.id]);
      expect(await refused(org, 'invoice.record_payment', { id: invoiceId, paymentDate: '2026-06-05', amount: 100_00, account: 'cash', bankAccountId: second?.id })).toMatchObject({ code: 'bank_account_needs_bank_role' });
      await run(org, 'bank_account.update', { id: second?.id, active: false });
      expect(await refused(org, 'invoice.record_payment', { id: invoiceId, paymentDate: '2026-06-05', amount: 100_00, account: 'bank', bankAccountId: second?.id })).toMatchObject({ code: 'bank_account_inactive' });
      await run(org, 'bank_account.update', { id: second?.id, active: true });
      expect(await rows(`SELECT count(*)::int AS n FROM document_payment WHERE organization_id = $1`, [org.id])).toEqual(before);
    });

    it('the database allows a bank account on a payment only with the role bank, and only one of the same organization', async () => {
      const org = orgs.main;
      const [, second] = (await run(org, 'bank_account.list', {}))['bankAccounts'] as Array<{ id: string }>;
      const [payment] = await rows(`SELECT id FROM document_payment WHERE organization_id = $1 AND bank_account_id IS NULL LIMIT 1`, [org.id]);
      const foreign = (await rows(`SELECT id FROM bank_account WHERE organization_id = $1`, [orgs.other.id]))[0]?.id;
      // A payment is frozen by its own guard; with the guards off (inside a transaction that is rolled back) the constraints speak.
      const withoutGuards = async (work: (client: import('pg').PoolClient) => Promise<unknown>) => {
        const client = await t.admin.connect();
        try {
          await client.query('BEGIN');
          await client.query('ALTER TABLE document_payment DISABLE TRIGGER USER');
          await work(client);
        } finally {
          await client.query('ROLLBACK').catch(() => undefined);
          client.release();
        }
      };
      await expect(withoutGuards((c) => c.query(`UPDATE document_payment SET role = 'cash', bank_account_id = $2 WHERE id = $1`, [payment.id, second?.id]))).rejects.toThrow(/document_payment_bank_account_role/);
      await expect(withoutGuards((c) => c.query(`UPDATE document_payment SET bank_account_id = $2 WHERE id = $1`, [payment.id, foreign]))).rejects.toThrow(/document_payment_bank_account_fk/);
      await withoutGuards((c) => c.query(`UPDATE document_payment SET bank_account_id = $2 WHERE id = $1`, [payment.id, second?.id]));
    });
  });

  describe('constraints and guards', () => {
    /** Inserts as the application role of the organization (the guard stamps the actor); the organization is the one given. */
    const insert = (org: Org, extra: Partial<Record<string, unknown>> = {}) => {
      const values = { name: 'Konto', iban: null, currency: 'EUR', ledger_account_id: null as unknown, start_date: '2026-01-01', csv_mapping: null, ...extra };
      return asApp(org, (c) =>
        c.query(
          `INSERT INTO bank_account (organization_id, name, iban, currency, ledger_account_id, start_date, csv_mapping)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [org.id, values.name, values.iban, values.currency, values.ledger_account_id, values.start_date, values.csv_mapping === null ? null : JSON.stringify(values.csv_mapping)],
        ),
      );
    };
    const spareAsset = async (org: Org, key: string) =>
      (await rows(`INSERT INTO account (organization_id, key, name, kind) VALUES ($1, $2, $2, 'asset') RETURNING id`, [org.id, key]))[0]?.id as string;

    it('checks name, IBAN layout, currency and the csv mapping type', async () => {
      const org = orgs.other;
      const ledger = await spareAsset(org, 'check.1');
      await expect(insert(org, { ledger_account_id: ledger, name: '' })).rejects.toThrow(/bank_account_name_check/);
      await expect(insert(org, { ledger_account_id: ledger, name: 'x'.repeat(201) })).rejects.toThrow(/bank_account_name_check/);
      await expect(insert(org, { ledger_account_id: ledger, iban: 'at61 1904 3002 3457 3201' })).rejects.toThrow(/bank_account_iban_check/);
      await expect(insert(org, { ledger_account_id: ledger, currency: 'eur' })).rejects.toThrow(/bank_account_currency_check/);
      await expect(insert(org, { ledger_account_id: ledger, csv_mapping: [1] })).rejects.toThrow(/bank_account_csv_mapping_check/);
      await insert(org, { ledger_account_id: ledger, csv_mapping: { separator: ';' } });
    });

    it('one bank account per ledger account and per IBAN, a ledger account of the same organization and of kind asset', async () => {
      const org = orgs.other;
      const used = (await rows(`SELECT ledger_account_id FROM bank_account WHERE organization_id = $1 LIMIT 1`, [org.id]))[0]?.ledger_account_id;
      await expect(insert(org, { ledger_account_id: used })).rejects.toThrow(/bank_account_organization_id_ledger_account_id_key/);
      const a = await spareAsset(org, 'check.2');
      const b = await spareAsset(org, 'check.3');
      await insert(org, { ledger_account_id: a, iban: IBAN });
      await expect(insert(org, { ledger_account_id: b, iban: IBAN })).rejects.toThrow(/bank_account_organization_id_iban_key/);
      // the same IBAN in another organization is fine (the first account of the main organization has it); an account without an IBAN is fine
      await spareAsset(orgs.main, 'check.4');
      await insert(org, { ledger_account_id: b });
      // another organization's account
      const foreign = await accountId(orgs.main, 'check.4');
      await expect(insert(org, { ledger_account_id: foreign })).rejects.toThrow(/books to an asset account/);
      // not an asset
      const expense = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND kind = 'expense' LIMIT 1`, [org.id]))[0]?.id;
      await expect(insert(org, { ledger_account_id: expense })).rejects.toThrow(/books to an asset account/);
    });

    it('is never deleted or truncated, and what it books to and its currency never change', async () => {
      const org = orgs.main;
      const [row] = await rows(`SELECT id, ledger_account_id FROM bank_account WHERE organization_id = $1 ORDER BY id LIMIT 1`, [org.id]);
      await expect(asApp(org, (c) => c.query(`DELETE FROM bank_account WHERE id = $1`, [row.id]))).rejects.toThrow(/permission denied/);
      await expect(t.admin.query(`DELETE FROM bank_account WHERE id = $1`, [row.id])).rejects.toThrow(/never deleted/);
      await expect(t.admin.query(`TRUNCATE bank_account CASCADE`)).rejects.toThrow(/cannot be truncated/);
      const other = await spareAsset(org, 'check.5');
      await expect(asApp(org, (c) => c.query(`UPDATE bank_account SET ledger_account_id = $2 WHERE id = $1`, [row.id, other]))).rejects.toThrow(/cannot change/);
      await expect(asApp(org, (c) => c.query(`UPDATE bank_account SET currency = 'USD' WHERE id = $1`, [row.id]))).rejects.toThrow(/cannot change/);
    });

    it('stamps who changed it last and refuses a change without an actor', async () => {
      const org = orgs.main;
      const [row] = await rows(`SELECT id FROM bank_account WHERE organization_id = $1 ORDER BY id LIMIT 1`, [org.id]);
      await asApp(org, (c) => c.query(`UPDATE bank_account SET name = 'Hauptkonto' WHERE id = $1`, [row.id]));
      expect(await rows(`SELECT name, updated_by_actor_type, updated_by_actor_id FROM bank_account WHERE id = $1`, [row.id])).toEqual([
        { name: 'Hauptkonto', updated_by_actor_type: 'user', updated_by_actor_id: org.user },
      ]);
      await expect(inOrganization(t.app, org.id, (c) => c.query(`UPDATE bank_account SET name = 'Anders' WHERE id = $1`, [row.id]), null)).rejects.toThrow(/actor/);
    });
  });

  describe('tenant isolation', () => {
    it('shows an organization only its own bank accounts and accepts no forged organization id', async () => {
      const main = await asApp(orgs.main, (c) => c.query(`SELECT DISTINCT organization_id FROM bank_account`));
      expect(main.rows).toEqual([{ organization_id: orgs.main.id }]);
      const none = await inOrganization(t.app, null, (c) => c.query(`SELECT count(*)::int AS n FROM bank_account`));
      expect(none.rows).toEqual([{ n: 0 }]);
      const ledger = await accountId(orgs.main, 'check.4');
      await expect(
        asApp(orgs.other, (c) => c.query(`INSERT INTO bank_account (organization_id, name, currency, ledger_account_id, start_date) VALUES ($1, 'x', 'EUR', $2, '2026-01-01')`, [orgs.main.id, ledger])),
      ).rejects.toThrow(/row-level security|books to an asset account/);
      const updated = await asApp(orgs.other, (c) => c.query(`UPDATE bank_account SET name = 'gehackt' WHERE organization_id = $1`, [orgs.main.id]));
      expect(updated.rowCount).toBe(0);
      expect((await run(orgs.other, 'bank_account.list', {}))['bankAccounts'].every((b: { name: string }) => b.name !== 'gehackt')).toBe(true);
    });

    it('has row-level security enabled and forced, with the policy tenant', async () => {
      expect(await rows(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'bank_account'`)).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
      expect(await rows(`SELECT policyname FROM pg_policies WHERE tablename = 'bank_account'`)).toEqual([{ policyname: 'tenant' }]);
    });
  });
});
