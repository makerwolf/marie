/**
 * A counter with more digits than `{seq:N}` of its pattern stays whole (migration 0118): the number the database gives out is the one the
 * preview names (`formatNumber` of @marie/invoicing), in all three series, and a series taken over from another system goes on past its width.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { formatNumber, registerInvoicingCommands } from '@marie/invoicing';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'estimates:read', 'estimates:write', 'estimates:issue', 'files:read']);

describe.skipIf(!databaseTestsEnabled)('a counter wider than its pattern', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let contactId: string;

  const run = async (name: string, input: unknown) => {
    const context: CommandContext = { actor: { type: 'user', id: org.user, scopes: SCOPES } satisfies Actor, channel: 'api', organizationId: org.id, now: new Date('2026-05-20T09:00:00Z') };
    const result = await executor.execute(name, input, context);
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const lines = [{ name: 'Fotoshooting', unitPrice: 1000_00 }];
  const invoiceDraft = async () => (await run('invoice.draft.create', { contactId, issueDate: '2026-05-10', lines }))['id'] as string;
  const estimateDraft = async () => (await run('estimate.draft.create', { contactId, issueDate: '2026-05-10', lines }))['id'] as string;
  const setSeries = (scope: string, pattern: string, nextValue: number) => run('number_sequence.set', { scope, pattern, reset: 'yearly', nextValue });

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'numbers', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'numbers@example.test', ownerName: 'numbers' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) } });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run('organization_profile.set', {
      legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678',
      taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14,
    });
    contactId = (await run('contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id as string;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('prints in SQL what formatNumber prints, below, at and above the width', async () => {
    for (const pattern of ['{seq:1}', 'RE-{YYYY}-{seq:4}', 'RE{YY}/{seq:3}', '{seq:9}-{YY}']) {
      for (const value of [1, 9, 10, 99, 100, 999, 1000, 9999, 10_000, 123_456, 999_999_999, 1_000_000_000]) {
        const [row] = (await t.admin.query(`SELECT number_format($1, $2, 2026) AS number`, [pattern, value])).rows;
        expect(row.number, `${pattern} ${value}`).toBe(formatNumber(pattern, value, 2026));
      }
    }
  });

  it('invoices go on from 9 to 10 and 11, under the number that was named before', async () => {
    await setSeries('invoice', 'RE-{YYYY}-{seq:1}', 1);
    await run('invoice.issue', { id: await invoiceDraft() });
    await setSeries('invoice', 'RE-{YYYY}-{seq:1}', 9);
    for (const number of ['RE-2026-9', 'RE-2026-10', 'RE-2026-11']) {
      const id = await invoiceDraft();
      expect((await run('invoice.validate', { id }))['numberToBe']).toBe(number);
      expect((await run('invoice.issue', { id }))['number']).toBe(number);
    }
  });

  it('a series that starts above its width gives out the number of its preview, not the cut one', async () => {
    const next = { scope: 'invoice', pattern: 'RE-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 9999 };
    expect((await run('number_sequence.preview', { ...next, nextValue: 10_000 }))['example']).toBe('RE-2026-10000');
    await run('number_sequence.set', next);
    const numbers: string[] = [];
    for (let i = 0; i < 3; i += 1) numbers.push((await run('invoice.issue', { id: await invoiceDraft() }))['number']);
    expect(numbers).toEqual(['RE-2026-9999', 'RE-2026-10000', 'RE-2026-10001']);
  });

  it('estimates go on from 9 to 10 and 11', async () => {
    await setSeries('estimate', 'AN-{YYYY}-{seq:1}', 9);
    for (const number of ['AN-2026-9', 'AN-2026-10', 'AN-2026-11']) {
      const id = await estimateDraft();
      expect((await run('estimate.get', { id }))['numberToBe']).toBe(number);
      expect((await run('estimate.issue', { id }))['number']).toBe(number);
    }
  });

  it('cancellations go on from 9 to 10 and 11', async () => {
    await setSeries('invoice', 'RE-{YYYY}-{seq:5}', 20_000);
    await setSeries('cancellation', 'ST-{YYYY}-{seq:1}', 9);
    for (const number of ['ST-2026-9', 'ST-2026-10', 'ST-2026-11']) {
      const { id } = await run('invoice.issue', { id: await invoiceDraft() });
      expect((await run('invoice.cancel', { id, reason: 'Doppelt erfasst' }))['cancellation']).toMatchObject({ number });
    }
  });

  it('a document that got a cut number before keeps it and can still be marked, cancelled and reopened; the series goes on whole', async () => {
    const [{ definition }] = (await t.admin.query(`SELECT pg_get_functiondef('number_format(text, bigint, integer)'::regprocedure) AS definition`)).rows;
    const cutting = `CREATE OR REPLACE FUNCTION number_format(p_pattern text, p_value bigint, p_year integer) RETURNS text LANGUAGE sql IMMUTABLE AS
      $$ SELECT replace(replace(p_pattern, '{YYYY}', p_year::text), '{seq:1}', left(p_value::text, 1)) $$`;
    await setSeries('invoice', 'ALT-{YYYY}-{seq:1}', 30_000);
    await setSeries('estimate', 'ALTAN-{YYYY}-{seq:1}', 30_000);
    await t.admin.query(cutting);
    const invoice = await run('invoice.issue', { id: await invoiceDraft() });
    const estimate = await run('estimate.issue', { id: await estimateDraft() });
    await t.admin.query(definition);
    expect([invoice['number'], estimate['number']]).toEqual(['ALT-2026-3', 'ALTAN-2026-3']);

    expect(await run('estimate.mark', { id: estimate['id'], status: 'accepted' })).toMatchObject({ number: 'ALTAN-2026-3', status: 'accepted' });
    await run('invoice.reopen', { id: invoice['id'], reason: 'Tippfehler' });
    await run('invoice.draft.update', { id: invoice['id'], contactId, issueDate: '2026-05-10', lines: [{ name: 'Fotoshooting im Studio', unitPrice: 1000_00 }] });
    expect(await run('invoice.issue', { id: invoice['id'] })).toMatchObject({ number: 'ALT-2026-3', revision: 2 });
    expect((await run('invoice.issue', { id: await invoiceDraft() }))['number']).toBe('ALT-2026-30001');
    expect((await run('invoice.cancel', { id: invoice['id'], reason: 'Doppelt erfasst' }))['original']).toMatchObject({ number: 'ALT-2026-3', status: 'cancelled' });
  });
});
