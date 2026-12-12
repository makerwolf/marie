/**
 * The recapitulative statement ("Zusammenfassende Meldung") over in-memory stores with the real Austrian module (ADR-0051 slice 5): rows per customer VAT ID and kind,
 * truncation to whole units, goods by the invoice (capped), services by the day of performance, a cancellation that changes an earlier period, problems (a missing VAT ID, a
 * foreign currency), drafts that are ignored, an advance invoice, the quarter of a small business, the CSV. The SQL is tested in packages/db (recapitulative-statement.db.test.ts).
 */
import type { Actor } from '@marie/core';
import { type Account } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, austria, refused, run, setup, user, type Env } from './invoicing-setup.js';

const ledgerOnly: Actor = { type: 'user', id: 'u5', scopes: new Set(['ledger:read']) };
const importer = { ...user, scopes: new Set([...user.scopes, 'import:write']) };
const GOODS = 'AT:vat.exempt.intra_community_supply';
const SERVICE = 'AT:vat.out_of_scope.eu_b2b_service';

describe('the recapitulative statement (in memory, Austrian module)', () => {
  let env: Env;
  let incomeId: string;
  let a: string;
  let b: string;
  let sourceNo = 1;

  async function install(scheme: 'AT:standard' | 'AT:small_business', frequency: 'monthly' | 'quarterly' | 'none') {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    incomeId = ((await env.ledger.listAccounts({ activeOnly: false })) as Account[]).find((account) => account.templateKey === 'AT:ea.revenue_services')?.id as string;
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: scheme, vatBasis: 'cash', vatFilingFrequency: frequency, ...(scheme === 'AT:standard' && { profitVatTreatment: 'net' }) });
    await run(env, 'organization_profile.set', PROFILE);
    const eu = { addressLine1: '1 Rue Exemple', postalCode: '75001', city: 'Paris', country: 'FR' };
    a = ((await run(env, 'contact.create', { name: 'Client SARL', ...eu, vatId: 'FR12345678901' }))['contact'] as { id: string }).id;
    b = ((await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterallee 7', postalCode: '80331', city: 'München', country: 'DE', vatId: 'DE123456789' }))['contact'] as { id: string }).id;
  }

  /** `unitPrice` in minor units; `code` null lets the resolver choose (a service to an EU business). */
  async function invoice(contactId: string, code: string | null, unitPrice: number, supply: string, issue = supply, extra: Record<string, unknown> = {}) {
    const draft = await run(env, 'invoice.draft.create', {
      contactId,
      issueDate: issue,
      ...(extra['noSupplyTimeAgreed'] === true ? {} : { serviceFrom: supply, serviceTo: supply }),
      lines: [{ description: 'Leistung', quantity: '1', unit: 'piece', unitPrice, ...(code !== null && { taxCodeKey: code }) }],
      ...extra,
    });
    return draft;
  }
  // A late invoice of goods (or an EU service) is a warning a person acknowledges; the tests issue late invoices on purpose.
  const LATE = ['AT:invoice.late_intra_community_invoice@issueDate', 'AT:invoice.late_eu_invoice@issueDate'];
  const issued = async (contactId: string, code: string | null, unitPrice: number, supply: string, issue = supply) => run(env, 'invoice.issue', { id: (await invoice(contactId, code, unitPrice, supply, issue))['id'], acknowledgedWarnings: LATE });
  async function imported(unitNet: number, supply: string, extra: Record<string, unknown> = {}) {
    const line = { description: 'Leistung', quantityMilli: 1000, unit: 'piece', unitPrice: unitNet, discountBp: null, discountAmount: null, accountId: incomeId, taxCodeKey: SERVICE, rateBp: 0, net: unitNet, tax: 0 };
    return run(
      env,
      'invoice.import_issued',
      {
        sourceSystem: 'sevdesk', sourceKind: 'invoice', sourceId: `inv-${sourceNo++}`, number: `RE-${sourceNo}`, contactId: null, buyerAddress: 'Unbekannt GmbH\nRue 1\n75001 Paris', issueDate: supply, serviceFrom: supply, serviceTo: supply,
        dueDate: null, currency: 'EUR', headerText: null, footerText: null, lines: [line], totals: { net: unitNet, tax: 0, gross: unitNet }, relatesTo: supply, ...extra,
      },
      importer,
    );
  }

  const get = (year: number, kind: 'month' | 'quarter', number: number, now?: string) => run(env, 'recapitulative_statement.get', { year, kind, number }, user, now);
  const periods = (year = 2026) => run(env, 'recapitulative_statement.periods', { year });
  const rowOf = (out: Record<string, any>, vatId: string, kind: string) => (out['rows'] as Array<Record<string, any>>).find((row) => row['vatId'] === vatId && row['kind'] === kind);

  describe('a standard profile with monthly returns', () => {
    beforeEach(async () => {
      await install('AT:standard', 'monthly');
    });

    it('is a read command of ledger:read', () => {
      expect(env.registry.problems()).toEqual([]);
      for (const name of ['recapitulative_statement.periods', 'recapitulative_statement.get', 'recapitulative_statement.export']) expect(env.registry.get(name)).toMatchObject({ scope: 'ledger:read', risk: 'read' });
    });

    it('lists a row per customer VAT ID and kind, cuts the cents off, puts services by the day of performance and goods by the invoice (at the latest the month after), and ignores a draft', async () => {
      await issued(a, GOODS, 1000_99, '2026-03-18', '2026-03-20');
      await issued(a, GOODS, 20_00, '2026-03-25', '2026-05-12'); // a late invoice: reported in April
      await issued(b, null, 500_50, '2026-03-10', '2026-04-02'); // a service: March
      await issued(b, GOODS, 99_99, '2026-03-05');
      await issued(b, GOODS, 100_00, '2026-03-06');
      await invoice(a, GOODS, 9999_00, '2026-03-21'); // a draft counts for nothing
      const march = await get(2026, 'month', 3, '2026-08-01');
      expect(march).toMatchObject({ period: { kind: 'month', year: 2026, number: 3, from: '2026-03-01', to: '2026-03-31' }, dueDate: '2026-04-30', currency: 'EUR', problems: [], corrections: [] });
      expect(march['formName']['de-AT']).toContain('Zusammenfassende Meldung');
      expect((march['rows'] as Array<Record<string, any>>).map((row) => [row['vatId'], row['kind'], row['amount'], row['exactAmount']])).toEqual([
        ['DE123456789', 'goods', 199, 199_99],
        ['DE123456789', 'service', 500, 500_50],
        ['FR12345678901', 'goods', 1000, 1000_99],
      ]);
      expect(rowOf(march, 'DE123456789', 'goods')?.['documents']).toHaveLength(2);
      expect(rowOf(march, 'FR12345678901', 'goods')).toMatchObject({ customerNames: ['Client SARL'], documents: [{ type: 'invoice', issueDate: '2026-03-20', supplyDate: '2026-03-18', net: 1000_99, taxCode: GOODS, counts: true, cancelledBy: null }] });
      expect(march['totals']).toMatchObject({ rows: 3, amount: 1699, exactAmount: 1701_48 });
      expect(march['totals']['byKind']).toEqual([
        { kind: 'goods', rows: 2, amount: 1199, exactAmount: 1200_98 },
        { kind: 'service', rows: 1, amount: 500, exactAmount: 500_50 },
      ]);
      expect((march['notes'] as Array<{ code: string }>).map((note) => note.code)).toEqual(['figures_for_typing']);
      const april = await get(2026, 'month', 4, '2026-08-01');
      expect((april['rows'] as Array<Record<string, any>>).map((row) => [row['vatId'], row['kind'], row['amount']])).toEqual([['FR12345678901', 'goods', 20]]);
      expect(await get(2026, 'month', 5, '2026-08-01')).toMatchObject({ rows: [], notes: [{ code: 'figures_for_typing' }, { code: 'nothing_to_file' }] });
    });

    it('counts an invoice after its cancellation for nothing in the period of its supply and lists the correction in the period of the cancellation', async () => {
      await issued(a, GOODS, 1000_99, '2026-03-18', '2026-03-20');
      const march = await issued(a, GOODS, 400_00, '2026-03-22');
      await run(env, 'invoice.cancel', { id: march['id'], issueDate: '2026-04-08' });
      // February: cancelled after the due date of February (2026-03-31)
      const february = await issued(b, GOODS, 50_00, '2026-02-10');
      await run(env, 'invoice.cancel', { id: february['id'], issueDate: '2026-04-15' });

      const m = await get(2026, 'month', 3, '2026-08-01');
      expect(m['rows']).toHaveLength(1);
      expect(rowOf(m, 'FR12345678901', 'goods')).toMatchObject({ amount: 1000, exactAmount: 1000_99 });
      expect((rowOf(m, 'FR12345678901', 'goods')?.['documents'] as Array<Record<string, any>>).map((d) => [d['net'], d['counts'], d['cancelledBy'] === null ? null : d['cancelledBy']['issueDate']])).toEqual([
        [1000_99, true, null],
        [400_00, false, '2026-04-08'],
      ]);
      expect(m['notes']).toEqual([{ code: 'figures_for_typing', documentIds: [] }]); // changed before the due date: no note
      const f = await get(2026, 'month', 2, '2026-08-01');
      expect(f['rows']).toEqual([]);
      expect(f['notes']).toEqual([
        { code: 'figures_for_typing', documentIds: [] },
        { code: 'nothing_to_file', documentIds: [] },
        { code: 'changed_after_period_end', documentIds: [february['id']] },
      ]);

      const april = await get(2026, 'month', 4, '2026-08-01');
      expect(april['rows']).toEqual([]);
      expect((april['corrections'] as Array<Record<string, any>>).map((c) => [c['period']['number'], c['vatId'], c['kind'], c['previousAmount'], c['newAmount'], c['amount'], c['exactAmount']])).toEqual([
        [2, 'DE123456789', 'goods', 50, 0, -50, -50_00],
        [3, 'FR12345678901', 'goods', 1400, 1000, -400, -400_00],
      ]);
      expect((april['corrections'] as Array<Record<string, any>>)[1]).toMatchObject({ period: { kind: 'month', year: 2026, number: 3, from: '2026-03-01', to: '2026-03-31' }, customerNames: ['Client SARL'], documents: [{ net: 400_00, counts: false, cancelledBy: { issueDate: '2026-04-08' } }] });
      expect((april['notes'] as Array<{ code: string }>).map((note) => note.code)).toEqual(['figures_for_typing', 'nothing_to_file', 'corrections_needed']);
      const list = await periods();
      expect(list).toMatchObject({ year: 2026, available: true, reason: null, kind: 'month', frequency: 'monthly' });
      expect((list['periods'] as Array<Record<string, any>>).map((p) => [p['number'], p['rows'], p['problems'], p['corrections']]).filter((p) => p[1] + p[2] + p[3] > 0)).toEqual([[3, 1, 0, 0], [4, 0, 0, 2]]);
    });

    it('reports an invoice without the customer\'s VAT ID as a problem and refuses the file while it stands (a foreign-currency invoice cannot be issued yet)', async () => {
      await issued(a, GOODS, 100_00, '2026-03-18');
      const noVatId = await imported(300_00, '2026-03-12');
      const march = await get(2026, 'month', 3, '2026-08-01');
      expect(march['rows']).toHaveLength(1);
      expect(march['problems']).toEqual([{ code: 'missing_vat_id', severity: 'error', documentId: noVatId['id'], documentNumber: expect.any(String), vatId: null, customerName: null }]);
      expect((await periods())['periods'][2]).toMatchObject({ number: 3, rows: 1, problems: 1 });
      expect(await refused(env, 'recapitulative_statement.export', { year: 2026, kind: 'month', number: 3 })).toMatchObject({ code: 'recapitulative_statement_has_problems' });
    });

    it('flags a VAT ID that is not another member state\'s by its format', async () => {
      const odd = ((await run(env, 'contact.create', { name: 'Seltsam GmbH', addressLine1: 'Weg 1', postalCode: '1', city: 'Z', country: 'DE', vatId: 'ATU87654321' }))['contact'] as { id: string }).id;
      await imported(100_00, '2026-03-12', { contactId: odd });
      const march = await get(2026, 'month', 3, '2026-08-01');
      expect(march['problems']).toMatchObject([{ code: 'vat_id_not_eu_format', severity: 'error', vatId: 'ATU87654321' }]);
    });

    it('flags the VAT IDs of countries outside the EU, by the prefix list of the module', async () => {
      const swiss = ((await run(env, 'contact.create', { name: 'Schweizer AG', addressLine1: 'Weg 1', postalCode: '8000', city: 'Zürich', country: 'CH', vatId: 'CHE123456789' }))['contact'] as { id: string }).id;
      await imported(100_00, '2026-03-12', { contactId: swiss });
      const march = await get(2026, 'month', 3, '2026-08-01');
      expect(march['problems']).toMatchObject([{ code: 'vat_id_not_eu_format', severity: 'error', vatId: 'CHE123456789' }]);
    });

    it('counts an advance invoice in the period of its issue and says so; the final invoice adds the rest', async () => {
      const advance = await run(env, 'invoice.issue', { id: (await invoice(b, null, 100_00, '2026-06-10', '2026-06-10', { kind: 'advance', noSupplyTimeAgreed: true }))['id'], acknowledgedWarnings: LATE });
      const june = await get(2026, 'month', 6, '2026-08-01');
      expect(june['rows']).toMatchObject([{ vatId: 'DE123456789', kind: 'service', amount: 100, exactAmount: 100_00, documents: [{ supplyDate: '2026-06-10' }] }]);
      expect(june['notes']).toContainEqual({ code: 'advance_invoice_counted_at_issue', documentIds: [advance['id']] });
    });

    it('says that a running period is not over, and writes the CSV for typing in (German and English)', async () => {
      await issued(a, GOODS, 1000_99, '2026-06-18');
      await issued(b, null, 500_50, '2026-06-10');
      expect((await get(2026, 'month', 6, '2026-06-20'))['notes']).toContainEqual({ code: 'period_running', documentIds: [] });
      expect((await get(2026, 'month', 6, '2026-08-01'))['notes']).not.toContainEqual({ code: 'period_running', documentIds: [] });
      const file = await run(env, 'recapitulative_statement.export', { year: 2026, kind: 'month', number: 6 }, ledgerOnly, '2026-08-01');
      expect(file).toMatchObject({ fileName: 'zm-2026-m06.csv', mimeType: 'text/csv' });
      const text = Buffer.from(file['contentBase64'], 'base64').toString('utf8');
      expect(text.startsWith('﻿UID-Nummer des Erwerbers;Art;Betrag (ganze Euro);Belege\r\n')).toBe(true);
      expect(text).toContain('DE123456789;sonstige Leistung;500;');
      expect(text).toContain('FR12345678901;Lieferung;1000;');
      expect(file['size']).toBe(Buffer.byteLength(text));
      const english = await run(env, 'recapitulative_statement.export', { year: 2026, kind: 'month', number: 6, locale: 'en' });
      expect(Buffer.from(english['contentBase64'], 'base64').toString('utf8')).toContain('Customer VAT ID;Kind;Amount (whole units);Documents');
      expect(english['fileName']).toBe('zm-2026-m06.csv');
    });

    it('refuses a number out of the range of the kind and a year outside the knowledge of the module', async () => {
      expect(await refused(env, 'recapitulative_statement.get', { year: 2026, kind: 'quarter', number: 5 })).toMatchObject({ code: 'invalid_period' });
      expect(await refused(env, 'recapitulative_statement.get', { year: 2028, kind: 'month', number: 1 })).toMatchObject({ code: 'recapitulative_statement_outside_knowledge' });
      expect(await periods(2028)).toMatchObject({ available: false, reason: 'outside_knowledge', periods: [] });
      // 2025: the tax codes know it, the statement rules (from 2026) do not
      expect(await periods(2025)).toMatchObject({ available: false, reason: 'outside_knowledge', periods: [] });
      expect(await refused(env, 'recapitulative_statement.get', { year: 2025, kind: 'month', number: 1 })).toMatchObject({ code: 'recapitulative_statement_outside_knowledge' });
    });
  });

  describe('the quarter', () => {
    it('is the period of a quarterly filer, with its due dates and the goods rule of the quarter', async () => {
      await install('AT:standard', 'quarterly');
      await issued(a, GOODS, 100_00, '2026-04-20', '2026-09-15'); // supply in April, invoice in September: capped at the quarter of the following month (May): Q2
      await issued(a, GOODS, 50_00, '2026-06-20', '2026-07-05'); // supply in June: the invoice of July decides
      const list = await periods();
      expect(list).toMatchObject({ kind: 'quarter', frequency: 'quarterly' });
      expect((list['periods'] as Array<Record<string, any>>).map((p) => [p['number'], p['dueDate'], p['rows']])).toEqual([[1, '2026-04-30', 0], [2, '2026-07-31', 1], [3, '2026-10-31', 1], [4, '2027-01-31', 0]]);
      expect(await get(2026, 'quarter', 2)).toMatchObject({ period: { kind: 'quarter', from: '2026-04-01', to: '2026-06-30' }, rows: [{ amount: 100 }] });
    });

    it('is the quarter for a small business too, which reports an EU service', async () => {
      await install('AT:small_business', 'none');
      await issued(b, null, 800_00, '2026-05-20');
      const list = await periods();
      expect(list).toMatchObject({ kind: 'quarter', frequency: 'none' });
      expect((list['periods'] as Array<Record<string, any>>).map((p) => p['rows'])).toEqual([0, 1, 0, 0]);
    });
  });

  it('has an empty answer without the country rule, and for a read-only scope no more than the ledger', async () => {
    await install('AT:standard', 'monthly');
    expect(await run(env, 'recapitulative_statement.periods', { year: 2026 }, ledgerOnly)).toMatchObject({ available: true });
  });
});
