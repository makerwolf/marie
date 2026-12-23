/**
 * The commands of the import draft over an in-memory draft store, the real command registry, the Austrian module and synthetic
 * exports in a temporary folder (ADR-0024, step 2b): the steps from source to decisions, the refusals, the folder rules (a name is no
 * path, nothing leaves the folder), the plan cache and what the audit log may hold. The database walk is in import-draft.db.test.ts.
 */
import { copyFile, mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FIXTURE_SECRETS, openYearExport, writeExport } from '@marie/import-sevdesk/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXPORT_NAME, ImportDraftError } from './import-draft-service.js';
import { ORG, importDraftEnv, leaveOutAll, openYearSource, type ImportDraftEnv } from './import-draft-setup.js';

const OTHER_ORG = '00000000-0000-7000-8000-000000000002';

const reasonOf = async (result: ReturnType<ImportDraftEnv['attempt']>): Promise<string | undefined> => {
  const outcome = await result;
  return outcome.status === 'rejected' ? (outcome.code ?? outcome.reason) : undefined;
};

describe('the commands of the import draft', () => {
  let env: ImportDraftEnv;
  beforeAll(async () => {
    env = await importDraftEnv();
  });
  afterAll(() => env.dispose());

  it('declares the scopes, risks and inverses the brief asks for, and the registry is consistent', () => {
    expect(env.registry.problems()).toEqual([]);
    const table = Object.fromEntries(env.registry.list().filter((command) => command.name.startsWith('import_draft.')).map((command) => [command.name, [command.scope, command.risk, command.inverse ?? null]]));
    expect(table).toEqual({
      'import_draft.get': ['import:read', 'read', null],
      'import_draft.list_sources': ['import:read', 'read', null],
      'import_draft.set_source': ['import:write', 'draft', 'import_draft.set_source'],
      'import_draft.set_scope': ['import:write', 'draft', 'import_draft.set_scope'],
      'import_draft.set_foreign_currency': ['import:write', 'draft', 'import_draft.set_foreign_currency'],
      'import_draft.archive_invoices': ['import:write', 'irreversible', null],
      'import_draft.contact_persons': ['contacts:read', 'read', null],
      'import_draft.add_contact_persons': ['import:write', 'irreversible', null],
      'import_draft.bank_mapping': ['import:read', 'read', null],
      'import_draft.set_bank_mapping': ['import:write', 'draft', 'import_draft.set_bank_mapping'],
      'import_draft.account_mapping': ['import:read', 'read', null],
      'import_draft.set_account_mapping': ['import:write', 'draft', 'import_draft.set_account_mapping'],
      'import_draft.invoice_mapping': ['import:read', 'read', null],
      'import_draft.set_invoice_mapping': ['import:write', 'draft', 'import_draft.set_invoice_mapping'],
      'import_draft.account_mapping_context': ['import:read', 'read', null],
      'import_draft.account_mapping_positions': ['import:read', 'read', null],
      'import_draft.invoice_mapping_context': ['import:read', 'read', null],
      'import_draft.propose_account_mapping': ['import:write', 'draft', 'import_draft.set_account_mapping'],
      'import_draft.propose_invoice_mapping': ['import:write', 'draft', 'import_draft.set_invoice_mapping'],
      'import_draft.preview': ['import:read', 'read', null],
      'import_draft.list_exceptions': ['import:read', 'read', null],
      'import_draft.decide': ['import:write', 'draft', 'import_draft.undecide'],
      'import_draft.undecide': ['import:write', 'draft', 'import_draft.decide'],
      'import_draft.start_run': ['import:write', 'irreversible', null],
      'import_draft.run_status': ['import:read', 'read', null],
      'import_draft.fetch_export': ['import:write', 'draft', 'import_draft.cancel_fetch'],
      'import_draft.fetch_status': ['import:read', 'read', null],
      'import_draft.cancel_fetch': ['import:write', 'draft', 'import_draft.fetch_export'],
      'import_draft.company_proposal': ['import:read', 'read', null],
      'import_draft.fetch_company_proposal': ['import:write', 'draft', 'import_draft.fetch_company_proposal'],
    });
  });

  it('refuses a caller without the scope', async () => {
    const reader = { type: 'user' as const, id: 'r', scopes: new Set(['ledger:read']) };
    expect(await reasonOf(env.attempt('import_draft.get', {}, reader))).toBe('forbidden');
    const onlyRead = { type: 'user' as const, id: 'r', scopes: new Set(['import:read']) };
    expect(await reasonOf(env.attempt('import_draft.set_source', { exportName: 'plain' }, onlyRead))).toBe('forbidden');
  });

  describe('contact persons of an import of before (ADR-0071)', () => {
    it('says what is missing, adds it once, and lists the separate contact of the person', async () => {
      const own = await importDraftEnv();
      try {
        await own.run('import_draft.set_source', { exportName: 'plain' });
        await own.run('import_draft.set_scope', { cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: false });
        // an import of before made every record a contact, the person 902 too
        for (const [sourceId, name, kind] of [['901', 'Thud Handels GmbH', 'company'], ['902', 'Wibble Zork', 'person']]) {
          await own.run('contact.import', { kind, name, sourceSystem: 'sevdesk', sourceKind: 'contact', sourceId });
        }
        const before = await own.run('import_draft.contact_persons');
        expect(before).toMatchObject({ missing: { persons: 1, addresses: 0 }, standalone: [] });
        expect(await own.run('import_draft.add_contact_persons')).toEqual({ persons: 1, addresses: 0, eInvoiceAddresses: 0, buyerReferences: 0 });
        expect(await own.run('import_draft.add_contact_persons')).toEqual({ persons: 0, addresses: 0, eInvoiceAddresses: 0, buyerReferences: 0 });
        const after = await own.run('import_draft.contact_persons');
        expect(after['missing']).toMatchObject({ persons: 0 });
        expect(after['standalone']).toMatchObject([{ name: 'Wibble Zork', organisationName: 'Thud Handels GmbH', usedByDocument: false, usedByArchive: false }]);
        await own.run('contact.archive', { id: after['standalone'][0].contactId });
        expect((await own.run('import_draft.contact_persons'))['standalone']).toEqual([]);
      } finally {
        await own.dispose();
      }
    });
  });

  describe('before anything is chosen', () => {
    it('shows an empty draft and says which step is missing', async () => {
      const draft = await env.run('import_draft.get');
      expect(draft).toMatchObject({ configured: true, draft: null, plan: { state: 'source_missing' }, undecided: null, source: { exportName: null, seal: 'unchecked' }, scope: { closedThroughChosen: false } });
      expect(draft['mappings']).toEqual({ bank: { state: 'missing', problems: [], rows: null }, account: { state: 'missing', problems: [], rows: null }, invoice: { state: 'missing', problems: [], rows: null } });
      for (const name of ['import_draft.preview', 'import_draft.list_exceptions', 'import_draft.bank_mapping', 'import_draft.account_mapping', 'import_draft.invoice_mapping', 'import_draft.account_mapping_context', 'import_draft.invoice_mapping_context']) {
        expect(await reasonOf(env.attempt(name, {})), name).toBe('import_source_missing');
      }
      expect(await reasonOf(env.attempt('import_draft.account_mapping_positions', { accountId: '1', taxType: 'custom', taxSetId: null, ratePercent: 20 }))).toBe('import_source_missing');
      expect(await reasonOf(env.attempt('import_draft.decide', { decisions: [{ sourceKind: 'voucher', sourceId: '1', reason: 'x', choice: 'leave_out' }] }))).toBe('import_source_missing');
    });

    it('lists the exports of the folder, with whether each has a manifest', async () => {
      const sources = (await env.run('import_draft.list_sources'))['sources'];
      expect(sources).toEqual([
        { name: 'invoices', hasManifest: true },
        { name: 'open-year', hasManifest: true },
        { name: 'plain', hasManifest: true },
      ]);
    });
  });

  describe('the source and the years', () => {
    it('refuses a name that is not an export, a path and a missing directory', async () => {
      for (const name of ['../plain', 'plain/../plain', '/etc', '.hidden', 'a b', '', 'x'.repeat(101)]) {
        expect(await reasonOf(env.attempt('import_draft.set_source', { exportName: name })), name).toMatch(/import_source_invalid|invalid_input/);
      }
      expect(await reasonOf(env.attempt('import_draft.set_source', { exportName: 'nope' }))).toBe('import_source_unknown');
    });

    it('stores the name and the hash of the manifest; the same call again changes nothing but the version', async () => {
      const set = await env.run('import_draft.set_source', { exportName: 'open-year' });
      expect(set).toMatchObject({ exportName: 'open-year', seal: 'ok', version: 1 });
      expect(set['manifestSha256']).toMatch(/^[0-9a-f]{64}$/);
      const draft = await env.run('import_draft.get', { checkSeal: true });
      expect(draft).toMatchObject({ source: { exportName: 'open-year', seal: 'ok', sealProblems: [] }, plan: { state: 'scope_missing' } });
      expect(await reasonOf(env.attempt('import_draft.preview'))).toBe('import_scope_missing');
    });

    it('refuses a scope the plan would refuse, and stores a valid one with the choice "no closed year" as a choice', async () => {
      const bad = { cutoverDate: '2026-11-30', assumeBaseCurrency: false };
      expect(await reasonOf(env.attempt('import_draft.set_scope', { ...bad, closedThroughYear: 2026 }))).toBe('import_scope_invalid');
      expect(await reasonOf(env.attempt('import_draft.set_scope', { ...bad, closedThroughYear: 1999 }))).toBe('import_scope_invalid');
      expect(await reasonOf(env.attempt('import_draft.set_scope', { cutoverDate: '2026-02-30', closedThroughYear: null, assumeBaseCurrency: false }))).toMatch(/invalid_input|import_scope_invalid/);
      expect((await env.run('import_draft.get'))['scope']).toMatchObject({ closedThroughChosen: false });
      await env.run('import_draft.set_scope', { ...bad, closedThroughYear: null });
      expect((await env.run('import_draft.get'))['scope']).toMatchObject({ closedThroughYear: null, closedThroughChosen: true });
      await env.run('import_draft.set_scope', { ...bad, closedThroughYear: 2025 });
      expect(await env.run('import_draft.get', { checkSeal: true })).toMatchObject({ plan: { state: 'ready' }, scope: { closedThroughYear: 2025, closedThroughChosen: true } });
    });
  });

  describe('the foreign-currency question (ADR-0041)', () => {
    it('is stored, shown by get once answered, and can be taken back', async () => {
      await env.run('import_draft.set_scope', { cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: false });
      expect((await env.run('import_draft.get'))['scope']).toMatchObject({ foreignCurrencyOpenYears: null, foreignCurrencyNeeded: false });
      expect(await env.run('import_draft.set_foreign_currency', { foreignCurrencyOpenYears: 'marie' })).toMatchObject({ foreignCurrencyOpenYears: 'marie' });
      expect((await env.run('import_draft.get'))['scope']).toMatchObject({ foreignCurrencyOpenYears: 'marie', foreignCurrencyNeeded: true });
      await env.run('import_draft.set_scope', { cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: true });
      expect((await env.run('import_draft.get'))['scope']).toMatchObject({ foreignCurrencyOpenYears: 'marie' });
      await env.run('import_draft.set_foreign_currency', { foreignCurrencyOpenYears: null });
      expect((await env.run('import_draft.get'))['scope']).toMatchObject({ foreignCurrencyOpenYears: null, foreignCurrencyNeeded: false });
      expect(await reasonOf(env.attempt('import_draft.set_foreign_currency', { foreignCurrencyOpenYears: 'other' }))).toMatch(/invalid_input/);
    });
  });

  describe('the mappings', () => {
    it('bank: the template merged with what is saved; incomplete is stored with its codes, a complete one is ok', async () => {
      const form = await env.run('import_draft.bank_mapping');
      expect(form).toMatchObject({ state: 'missing', mapping: { version: 1, until: '2026-11-30' } });
      expect(form['mapping'].checkAccounts.map((row: any) => [row.id, row.target])).toEqual([['201', null], ['202', null]]);

      const half = structuredClone(form['mapping']);
      half.checkAccounts[0].target = 'bank_account';
      const incomplete = await env.run('import_draft.set_bank_mapping', { mapping: half });
      expect(incomplete).toMatchObject({ state: 'incomplete', problems: [{ code: 'bank_mapping_undecided', count: 1 }], rows: 2, plan: { state: 'ready' } });
      // the saved choice shows in the form again
      const again = await env.run('import_draft.bank_mapping');
      expect(again['mapping'].checkAccounts.map((row: any) => row.target)).toEqual(['bank_account', null]);
      expect(again['state']).toBe('incomplete');

      half.checkAccounts[1].target = 'cash';
      expect(await env.run('import_draft.set_bank_mapping', { mapping: half })).toMatchObject({ state: 'ok', problems: [] });
      expect((await env.run('import_draft.get'))['mappings']['bank']).toMatchObject({ state: 'ok' });
    });

    it('refuses a mapping saved against a stale draft version (all three), and accepts the current one', async () => {
      // Its own draft: the mappings saved here must not reach the other tests.
      const own = await importDraftEnv();
      try {
        const at = async () => ((await own.run('import_draft.get'))['draft'] as { version: number }).version;
        await own.run('import_draft.set_source', { exportName: 'open-year' });
        let seen = await at();
        // Someone else changes the draft after this person read it.
        await own.run('import_draft.set_scope', { cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: true });
        expect(await at()).toBe(seen + 1);
        for (const name of ['import_draft.set_bank_mapping', 'import_draft.set_account_mapping', 'import_draft.set_invoice_mapping']) {
          const mapping = { version: 1 };
          expect(await reasonOf(own.attempt(name, { mapping, expectedVersion: seen })), name).toBe('import_draft_changed');
          expect(await at()).toBe(seen + 1);
          expect(await own.run(name, { mapping, expectedVersion: seen + 1 }), name).toMatchObject({ version: seen + 2 });
          expect(await reasonOf(own.attempt(name, { mapping, expectedVersion: seen + 1 })), name).toBe('import_draft_changed');
          seen += 1;
        }
      } finally {
        await own.dispose();
      }
    });

    it('accounts: every row offers only targets that pass the check; an invalid row is shown as invalid; filled in, the mapping is ok', async () => {
      const form = await env.run('import_draft.account_mapping');
      expect(form).toMatchObject({ state: 'missing', until: '2026-11-30', closedThroughYear: 2025 });
      expect(form['rows'].length).toBeGreaterThan(0);
      for (const entry of form['rows']) {
        expect(entry).toMatchObject({ state: 'undecided' });
        expect(entry['vehicleZeroRate']).toBe(false);
        expect(entry['categories'].length).toBeGreaterThan(0);
        // the plain-language examples of a category travel with the option (null where the template has none)
        // (a revenue voucher's row offers income categories and the output codes: no vehicle, no office supplies)
        if (entry['row'].direction === 'income') {
          expect(entry['categories'].map((category: any) => category.key)).toContain('AT:ea.revenue_services');
          expect(entry['categories'].map((category: any) => category.key)).not.toContain('AT:ea.office_supplies');
          expect(entry['taxCodes'].length).toBeGreaterThan(0);
          continue;
        }
        expect(entry['categories'].find((category: any) => category.key === 'AT:ea.office_supplies')).toMatchObject({ examples: expect.stringContaining('Druckerpatronen') });
        // the chart's default tax code of a category travels with the option (null where the category has none)
        expect(entry['categories'].find((category: any) => category.key === 'AT:ea.vehicle_costs')).toMatchObject({ defaultTaxCodeKey: 'AT:vat.input.non_deductible' });
        for (const code of entry['taxCodes']) {
          // a code that does not fit the rate of the source is not offered
          // (a code that is not input-deductible is also offered for a source at 0 %: a reinterpretation)
          if (code.ratePercent !== null && !code.reverseCharge && !(entry['row'].ratePercent === 0 && code.key === 'AT:vat.input.non_deductible')) expect(code.ratePercent).toBe(entry['row'].ratePercent);
        }
      }
      const rows = form['rows'].map((entry: any) => ({ ...entry['row'] }));
      const file = (combinations: unknown[]) => ({ version: 2, until: form['until'], closedThrough: form['closedThroughYear'], combinations });

      // nothing decided: stored, incomplete
      const undecided = await env.run('import_draft.set_account_mapping', { mapping: file(rows) });
      expect(undecided).toMatchObject({ state: 'incomplete', problems: [{ code: 'account_mapping_undecided', count: rows.length }] });

      // one row with a category the country does not know: invalid
      const invalid = rows.map((row: any, index: number) => (index === 0 ? { ...row, category: 'AT:ea.nonsense', taxCodeKey: form['rows'][0]['taxCodes'][0]?.key ?? 'x' } : row));
      await env.run('import_draft.set_account_mapping', { mapping: file(invalid) });
      const shown = await env.run('import_draft.account_mapping');
      expect(shown['rows'][0]).toMatchObject({ state: 'invalid', problems: expect.arrayContaining(['account_mapping_category_unknown']) });
      expect(shown['state']).toBe('incomplete');

      // every row: the first category and the first code offered
      const decided = rows.map((row: any, index: number) => {
        const options = form['rows'][index];
        return options['taxCodes'].length > 0 ? { ...row, target: 'receipt', category: options['categories'][0].key, taxCodeKey: options['taxCodes'][0].key } : { ...row, target: 'not_an_expense', category: null, taxCodeKey: null };
      });
      expect(await env.run('import_draft.set_account_mapping', { mapping: file(decided) })).toMatchObject({ state: 'ok', problems: [] });
      expect((await env.run('import_draft.account_mapping'))['rows'].every((entry: any) => entry['state'] === 'decided')).toBe(true);

      // a row that is VAT paid to the tax office is decided without category and tax code, and is read back with its target
      const toTaxOffice = decided.map((row: any, index: number) => (index === 0 ? { ...row, target: 'tax_office_vat', category: null, taxCodeKey: null } : row));
      expect(await env.run('import_draft.set_account_mapping', { mapping: file(toTaxOffice) })).toMatchObject({ state: 'ok', problems: [] });
      expect((await env.run('import_draft.account_mapping'))['rows'][0]).toMatchObject({ state: 'decided', row: { target: 'tax_office_vat', category: null, taxCodeKey: null } });
      const conflicting = decided.map((row: any, index: number) => (index === 0 ? { ...row, target: 'tax_office_vat' } : row));
      expect(await env.run('import_draft.set_account_mapping', { mapping: file(conflicting) })).toMatchObject({ state: 'incomplete', problems: [{ code: 'account_mapping_target_conflict', count: 1 }] });
      // the later tests go on with the mapping that is fully decided
      expect(await env.run('import_draft.set_account_mapping', { mapping: file(decided) })).toMatchObject({ state: 'ok', problems: [] });
    });

    it('invoices: no row in this export, so nothing is needed; a saved mapping that does not fit is incomplete', async () => {
      const form = await env.run('import_draft.invoice_mapping');
      expect(form).toMatchObject({ state: 'missing', rows: [] });
      const saved = await env.run('import_draft.set_invoice_mapping', { mapping: { version: 1, until: '2026-11-30', closedThrough: 2024, combinations: [] } });
      expect(saved).toMatchObject({ state: 'incomplete', problems: [{ code: 'invoice_mapping_wrong_closed_through', count: 1 }] });
      expect(await env.run('import_draft.set_invoice_mapping', { mapping: { version: 1, until: '2026-11-30', closedThrough: 2025, combinations: [] } })).toMatchObject({ state: 'ok' });
    });
  });

  describe('the preview, the documents that fall out and the decisions', () => {
    it('shows the report of a dry run, with the problems the command line adds', async () => {
      const preview = await env.run('import_draft.preview');
      expect(preview).toMatchObject({ seal: 'ok', report: { mode: 'dry_run', cutover: '2026-11-30', closedThroughYear: 2025 }, mappings: { bank: { state: 'ok' }, account: { state: 'ok' }, invoice: { state: 'ok' } }, decisions: { stored: 0, stale: 0, unknown: 0 } });
      expect(preview['undecided']).toBeGreaterThan(0);
      expect(preview['report'].problems.some((problem: any) => problem.reason === 'bank_mapping_missing')).toBe(false);
      expect(preview['report'].problems.some((problem: any) => problem.reason === 'manifest_missing')).toBe(false);
    });

    it('lists by group, filters, and pages in the order of the plan', async () => {
      const first = await env.run('import_draft.list_exceptions', { limit: 4 });
      expect(first['items']).toHaveLength(4);
      expect(first['total']).toBeGreaterThan(4);
      expect(first['next']).toBe(`${first['items'][3].sourceKind}:${first['items'][3].sourceId}`);
      const all: any[] = [...first['items']];
      let next: string | null = first['next'];
      while (next !== null) {
        const page = await env.run('import_draft.list_exceptions', { limit: 4, after: next });
        all.push(...page['items']);
        next = page['next'];
      }
      expect(all).toHaveLength(first['total']);
      expect(new Set(all.map((item) => `${item.sourceKind}:${item.sourceId}`)).size).toBe(all.length);
      const groups = first['groups'] as Array<{ reason: string; total: number; undecided: number; choices: string[] }>;
      expect(groups.reduce((sum, group) => sum + group.total, 0)).toBe(first['total']);
      expect(groups.every((group) => group.choices.includes('leave_out'))).toBe(true);
      const reason = groups[0]?.reason as string;
      const filtered = await env.run('import_draft.list_exceptions', { reason, limit: 500 });
      expect(filtered['items'].every((item: any) => item.reason === reason)).toBe(true);
      expect(filtered['total']).toBe(groups[0]?.total);
      expect((await env.run('import_draft.list_exceptions', { decided: true }))['total']).toBe(0);
      expect(await reasonOf(env.attempt('import_draft.list_exceptions', { after: 'voucher:does-not-exist' }))).toBe('import_cursor_invalid');
    });

    it('refuses a decision that does not fit the list as a whole and stores nothing', async () => {
      const listed = (await env.run('import_draft.list_exceptions', { limit: 500 }))['items'] as any[];
      const target = listed.find((item) => item.choices.length === 1) ?? listed[0];
      const good = { sourceKind: target.sourceKind, sourceId: target.sourceId, reason: target.reason, choice: 'leave_out' };
      for (const bad of [
        { ...good, reason: 'some_other_reason' },
        { ...good, sourceId: 'not-a-document' },
        { ...good, choice: 'as_receipt_for_review' },
      ]) {
        expect(await reasonOf(env.attempt('import_draft.decide', { decisions: [good, bad] }))).toBe('import_decision_refused');
      }
      expect((await env.run('import_draft.get'))['decisions']).toMatchObject({ stored: 0 });
      expect(await reasonOf(env.attempt('import_draft.decide', {}))).toBe('import_decision_input');
      expect(await reasonOf(env.attempt('import_draft.decide', { decisions: [good], reason: target.reason, choice: 'leave_out' }))).toBe('import_decision_input');
      expect(await reasonOf(env.attempt('import_draft.decide', { reason: 'no_such_reason', choice: 'leave_out' }))).toBe('import_group_unknown');
    });

    it('decides single documents, a whole group, and takes a decision back', async () => {
      const before = await env.run('import_draft.preview');
      const listed = (await env.run('import_draft.list_exceptions', { limit: 500 }))['items'] as any[];
      const one = listed.find((item) => item.choices.length === 1) as any;
      const decided = await env.run('import_draft.decide', { decisions: [{ sourceKind: one.sourceKind, sourceId: one.sourceId, reason: one.reason, choice: 'leave_out' }] });
      expect(decided['decided']).toHaveLength(1);
      expect(decided['undecided']).toBe(before['undecided'] - 1);
      expect((await env.run('import_draft.list_exceptions', { decided: true }))['items'].map((item: any) => item.sourceId)).toEqual([one.sourceId]);

      // the group of another reason: only undecided documents are touched
      const groups = (await env.run('import_draft.list_exceptions', {}))['groups'] as Array<{ reason: string; undecided: number }>;
      const group = groups.find((entry) => entry.reason !== one.reason) as { reason: string; undecided: number; waiting: { undecided: number } };
      const whole = await env.run('import_draft.decide', { reason: group.reason, choice: 'leave_out' });
      // a group leaves out the documents that only wait for an input
      const open = group.undecided - group.waiting.undecided;
      expect(whole['decided']).toHaveLength(open);
      expect(whole['decided'].every((entry: any) => entry.reason === group.reason && entry.choice === 'leave_out')).toBe(true);
      const afterGroup = await env.run('import_draft.preview');
      expect(afterGroup['decisions'].stored).toBe(1 + open);
      expect(afterGroup['undecided']).toBe(before['undecided'] - 1 - open);

      const taken = await env.run('import_draft.undecide', { keys: [{ sourceKind: one.sourceKind, sourceId: one.sourceId }, { sourceKind: 'voucher', sourceId: 'never-decided' }] });
      expect(taken['removed']).toEqual([{ sourceKind: one.sourceKind, sourceId: one.sourceId }]);
      expect((await env.run('import_draft.preview'))['undecided']).toBe(before['undecided'] - open);
      expect((await env.run('import_draft.undecide', { keys: [{ sourceKind: one.sourceKind, sourceId: one.sourceId }] }))['removed']).toEqual([]);
      // leave nothing behind for the tests that follow (the group may be one that offers the choice for review)
      await env.run('import_draft.undecide', { keys: whole['decided'].map((entry: any) => ({ sourceKind: entry.sourceKind, sourceId: entry.sourceId })) });
    });

    it('takes back the group form of a decision for one reason and one choice, and leaves the others', async () => {
      const groups = (await env.run('import_draft.list_exceptions', {}))['groups'] as Array<{ reason: string; withAlternative: { total: number; undecided: number } }>;
      const group = groups.find((entry) => entry.withAlternative.undecided > 1) as { reason: string; withAlternative: { undecided: number } };
      expect(group, 'a group with two open documents that offer the choice').toBeDefined();
      const items = (await env.run('import_draft.list_exceptions', { reason: group.reason, alternative: true, decided: false, limit: 500 }))['items'] as any[];
      const kept = items[0];
      // one document for review by hand, the rest left out as a group
      await env.run('import_draft.decide', { decisions: [{ sourceKind: kept.sourceKind, sourceId: kept.sourceId, reason: kept.reason, choice: 'as_receipt_for_review' }] });
      const whole = await env.run('import_draft.decide', { reason: group.reason, alternative: true, choice: 'leave_out' });
      expect(whole['decided']).toHaveLength(group.withAlternative.undecided - 1);
      const counted = ((await env.run('import_draft.list_exceptions', {}))['groups'] as any[]).find((entry) => entry.reason === group.reason);
      expect(counted.withAlternative).toMatchObject({ undecided: 0, leftOut: group.withAlternative.undecided - 1, forReview: 1 });

      const back = await env.run('import_draft.undecide', { reason: group.reason, alternative: true, choice: 'leave_out' });
      expect(back['removed']).toHaveLength(group.withAlternative.undecided - 1);
      const after = ((await env.run('import_draft.list_exceptions', {}))['groups'] as any[]).find((entry) => entry.reason === group.reason);
      expect(after.withAlternative).toMatchObject({ undecided: group.withAlternative.undecided - 1, leftOut: 0, forReview: 1 });
      expect((await env.run('import_draft.undecide', { reason: group.reason, alternative: true, choice: 'leave_out' }))['removed']).toEqual([]);

      expect(await reasonOf(env.attempt('import_draft.undecide', { choice: 'leave_out' }))).toBe('import_decision_input');
      expect(await reasonOf(env.attempt('import_draft.undecide', { reason: group.reason, waiting: true }))).toBe('import_decision_input');
      await env.run('import_draft.undecide', { keys: [{ sourceKind: kept.sourceKind, sourceId: kept.sourceId }] });
    });

    it('offers "as a receipt for review" for every voucher and for every invoice but a draft, and the groups say so', async () => {
      const listed = await env.run('import_draft.list_exceptions', { limit: 500 });
      const items = listed['items'] as any[];
      expect(items.some((item) => item.sourceKind === 'invoice')).toBe(true);
      for (const item of items) {
        const review = item.sourceKind === 'voucher' || item.reason !== 'document_draft';
        expect(item.choices, `${item.sourceKind}:${item.sourceId} ${item.reason}`).toEqual(review ? ['leave_out', 'as_receipt_for_review'] : ['leave_out']);
      }
      const groups = listed['groups'] as Array<{ reason: string; total: number; withAlternative: { total: number; invoices: number }; choices: string[] }>;
      for (const group of groups) {
        const inGroup = items.filter((item) => item.reason === group.reason);
        const offering = inGroup.filter((item) => item.choices.includes('as_receipt_for_review'));
        expect(group.withAlternative.total, group.reason).toBe(offering.length);
        expect(group.withAlternative.invoices, group.reason).toBe(offering.filter((item) => item.sourceKind === 'invoice').length);
      }
      // an invoice without a number is an income receipt in review like any other; a draft invoice is not
      expect(groups.find((group) => group.reason === 'open_invoice_number_missing')?.withAlternative).toMatchObject({ total: 1, invoices: 1 });
      expect(groups.find((group) => group.reason === 'document_draft')?.withAlternative).toMatchObject({ total: 0, invoices: 0 });
      expect(groups.some((group) => group.withAlternative.total > 1)).toBe(true);
    });

    it('brings in an issued invoice as an income receipt for review by a decision, flags it and counts it', async () => {
      const items = (await env.run('import_draft.list_exceptions', { limit: 500 }))['items'] as any[];
      const invoice = items.find((item) => item.sourceKind === 'invoice' && item.choices.includes('as_receipt_for_review'));
      expect(invoice, 'an invoice that offers the choice').toBeDefined();
      await env.run('import_draft.decide', { decisions: [{ sourceKind: 'invoice', sourceId: invoice.sourceId, reason: invoice.reason, choice: 'as_receipt_for_review' }] });
      const after = await env.run('import_draft.preview');
      expect(after['report'].problems).toContainEqual({ reason: 'open_invoice_by_decision', kind: 'invoice', count: 1, disposition: 'flagged' });
      expect(after['decisions']).toMatchObject({ stale: 0, unknown: 0 });
      // a draft invoice is refused
      const draft = items.find((item) => item.reason === 'document_draft');
      expect(await reasonOf(env.attempt('import_draft.decide', { decisions: [{ sourceKind: 'invoice', sourceId: draft.sourceId, reason: draft.reason, choice: 'as_receipt_for_review' }] }))).toBe('import_decision_refused');
      await env.run('import_draft.undecide', { keys: [{ sourceKind: 'invoice', sourceId: invoice.sourceId }] });
    });

    it('offers "as a receipt for review" for a voucher held for its payment, and plans it as one', async () => {
      const items = (await env.run('import_draft.list_exceptions', { limit: 500 }))['items'] as any[];
      const held = items.find((item) => item.choices.includes('as_receipt_for_review'));
      expect(held, 'a voucher that offers the choice').toBeDefined();
      expect(held).toMatchObject({ sourceKind: 'voucher' });
      expect(['open_receipt_part_payments', 'open_receipt_payment_unresolved']).toContain(held.reason);
      const before = await env.run('import_draft.preview');
      await env.run('import_draft.decide', { decisions: [{ sourceKind: held.sourceKind, sourceId: held.sourceId, reason: held.reason, choice: 'as_receipt_for_review' }] });
      const after = await env.run('import_draft.preview');
      expect(after['report'].problems).toContainEqual({ reason: 'open_receipt_by_decision', kind: 'voucher', count: 1, disposition: 'flagged' });
      expect(before['report'].problems.some((problem: any) => problem.reason === 'open_receipt_by_decision')).toBe(false);
      expect(after['decisions']).toMatchObject({ stale: 0, unknown: 0 });
      // a document that is no invoice on the list is refused
      expect(await reasonOf(env.attempt('import_draft.decide', { decisions: [{ sourceKind: 'invoice', sourceId: 'not-an-invoice', reason: held.reason, choice: 'as_receipt_for_review' }] }))).toBe('import_decision_refused');
      await env.run('import_draft.undecide', { keys: [{ sourceKind: held.sourceKind, sourceId: held.sourceId }] });
    });

    it('decides and takes back by the alternative: the documents with a choice apart from the ones that can only stay out', async () => {
      const listed = await env.run('import_draft.list_exceptions', { limit: 500 });
      const groups = listed['groups'] as Array<{ reason: string; total: number; undecided: number; withAlternative: { total: number; undecided: number }; reviewBlocked: number }>;
      const items = listed['items'] as any[];
      const withChoice = items.filter((item) => item.choices.includes('as_receipt_for_review'));
      expect(withChoice.length).toBeGreaterThan(0);
      expect(groups.reduce((sum, group) => sum + group.withAlternative.total, 0)).toBe(withChoice.length);
      expect((await env.run('import_draft.list_exceptions', { alternative: true, limit: 500 }))['total']).toBe(withChoice.length);
      expect((await env.run('import_draft.list_exceptions', { alternative: false, limit: 500 }))['total']).toBe(items.length - withChoice.length);
      const reviewReason = withChoice[0].reason as string;
      const reviewGroup = groups.find((group) => group.reason === reviewReason) as (typeof groups)[number];
      expect(reviewGroup.withAlternative.total).toBe(withChoice.filter((item) => item.reason === reviewReason).length);
      expect(reviewGroup.withAlternative.undecided).toBe(withChoice.filter((item) => item.reason === reviewReason && item.decision === null).length);
      expect(reviewGroup.withAlternative.total).toBe(reviewGroup.total);

      // the choice for review reaches only the documents that offer it, in every reason
      const review = await env.run('import_draft.decide', { choice: 'as_receipt_for_review', alternative: true });
      expect(review['decided']).toHaveLength(withChoice.filter((item) => item.decision === null).length);
      expect(review['decided'].every((entry: any) => entry.choice === 'as_receipt_for_review')).toBe(true);
      expect((await env.run('import_draft.decide', { choice: 'as_receipt_for_review', reason: reviewReason }))['decided']).toEqual([]);
      expect((await env.run('import_draft.decide', { choice: 'as_receipt_for_review', alternative: false }))['decided']).toEqual([]);
      expect(await reasonOf(env.attempt('import_draft.decide', { choice: 'leave_out' }))).toBe('import_decision_input');
      expect(await reasonOf(env.attempt('import_draft.decide', { alternative: true }))).toBe('import_decision_input');
      expect(await reasonOf(env.attempt('import_draft.decide', { choice: 'leave_out', reason: 'no_such_reason', alternative: false }))).toBe('import_group_unknown');

      // leave out what has no other way, all reasons at once
      const stayOpen = items.filter((item) => item.decision === null && !item.choices.includes('as_receipt_for_review')).length;
      const stay = await env.run('import_draft.decide', { choice: 'leave_out', alternative: false });
      expect(stay['decided']).toHaveLength(stayOpen);
      expect(stay['undecided']).toBe(0);
      expect((await env.run('import_draft.decide', { choice: 'leave_out', alternative: false }))['decided']).toEqual([]);

      // taking back by the alternative leaves the decisions for review alone
      const taken = await env.run('import_draft.undecide', { alternative: false });
      expect(taken['removed']).toHaveLength(items.filter((item) => !item.choices.includes('as_receipt_for_review')).length);
      const after = await env.run('import_draft.list_exceptions', { decided: true, limit: 500 });
      expect(after['items'].every((item: any) => item.decision === 'as_receipt_for_review')).toBe(true);
      expect(after['total']).toBe(withChoice.length);
      expect(await reasonOf(env.attempt('import_draft.undecide', {}))).toBe('import_decision_input');
      expect(await reasonOf(env.attempt('import_draft.undecide', { keys: [{ sourceKind: 'voucher', sourceId: 'x' }], alternative: false }))).toBe('import_decision_input');
      await env.run('import_draft.undecide', { keys: withChoice.map((item) => ({ sourceKind: item.sourceKind, sourceId: item.sourceId })) });
    });

    it('counts a stored decision as stale when its reason has changed (here: the account mapping is taken away)', async () => {
      // a document held for its payment has that reason only while the account mapping is applied
      const held = ((await env.run('import_draft.list_exceptions', { limit: 500 }))['items'] as any[]).find((item) => item.decision === null && item.reason.startsWith('open_receipt_'));
      expect(held, 'a document with a reason of the account mapping').toBeDefined();
      await env.run('import_draft.decide', { decisions: [{ sourceKind: held.sourceKind, sourceId: held.sourceId, reason: held.reason, choice: 'leave_out' }] });
      const preview = await env.run('import_draft.preview');
      expect(preview['decisions']).toMatchObject({ stale: 0, unknown: 0 });
      const decided = preview['decisions'].stored as number;
      await env.run('import_draft.set_account_mapping', { mapping: { version: 1, until: '2026-11-30', closedThrough: 2025, combinations: [] } });
      const changed = await env.run('import_draft.preview');
      expect(changed['mappings']['account'].state).toBe('incomplete');
      expect(changed['decisions']).toMatchObject({ stored: decided });
      expect(changed['decisions'].stale).toBeGreaterThan(0);
      // and the document is undecided again
      const again = ((await env.run('import_draft.list_exceptions', { limit: 500 }))['items'] as any[]).find((item) => item.sourceId === held.sourceId);
      expect(again).toMatchObject({ decision: null, reason: 'document_in_open_year' });
    });
  });

  describe('what the audit log holds', () => {
    it('has no name, amount, IBAN or number of a document and no body of a mapping', () => {
      const events = env.audit.events('00000000-0000-7000-8000-000000000001');
      expect(events.length).toBeGreaterThan(5);
      const text = JSON.stringify(events);
      for (const secret of FIXTURE_SECRETS) expect(text, secret).not.toContain(secret);
      expect(text).not.toContain('RN-7');
      // a mapping is recorded as "set", with its length
      const bank = events.find((event) => event.command === 'import_draft.set_bank_mapping');
      expect(bank?.input).toEqual({ mapping: { rows: 2 } });
      const account = events.filter((event) => event.command === 'import_draft.set_account_mapping');
      expect(account.length).toBeGreaterThan(0);
      for (const event of account) expect(Object.keys((event.input as { mapping: object }).mapping)).toEqual(['rows']);
      // decisions: ids, reason codes and choices
      const decide = events.find((event) => event.command === 'import_draft.decide');
      expect(JSON.stringify(decide?.input)).toMatch(/sourceId/);
      // reads are not in the chain
      expect(events.some((event) => event.command.startsWith('import_draft.') && ['import_draft.get', 'import_draft.preview', 'import_draft.list_exceptions'].includes(event.command))).toBe(false);
    });
  });
});

describe('an export that fails', () => {
  let env: ImportDraftEnv;
  beforeAll(async () => {
    env = await importDraftEnv();
  });
  afterAll(() => env.dispose());

  it('is refused when its files do not match the manifest, at the choice and later when it changed under the draft', async () => {
    // a copy that is tampered with
    const broken = join(env.orgRoot, 'broken');
    await mkdir(join(broken, 'files'), { recursive: true });
    for (const name of await readdir(join(env.orgRoot, 'plain'))) if (name !== 'files') await copyFile(join(env.orgRoot, 'plain', name), join(broken, name));
    await writeFile(join(broken, 'vouchers.json'), '{"total":0,"objects":[]}');
    expect(await reasonOf(env.attempt('import_draft.set_source', { exportName: 'broken' }))).toBe('import_seal_mismatch');
    expect((await env.run('import_draft.get'))['draft']).toBeNull();

    // chosen, then changed on disk
    await env.run('import_draft.set_source', { exportName: 'plain' });
    await env.run('import_draft.set_scope', { cutoverDate: '2026-01-01', closedThroughYear: 2025, assumeBaseCurrency: false });
    expect((await env.run('import_draft.get'))['plan']).toEqual({ state: 'ready', code: null });
    const first = await env.run('import_draft.preview');
    expect(first['report'].planned.receipts).toBeGreaterThan(0);

    await rm(join(env.orgRoot, 'plain', 'files'), { recursive: true });
    // the plan is cached for this version of the draft; a change of the draft builds it again and the seal is checked
    await env.run('import_draft.set_scope', { cutoverDate: '2026-01-01', closedThroughYear: 2024, assumeBaseCurrency: false });
    expect((await env.run('import_draft.get'))['plan']).toEqual({ state: 'failed', code: 'import_seal_mismatch' });
    expect(await reasonOf(env.attempt('import_draft.preview'))).toBe('import_seal_mismatch');
    expect((await env.run('import_draft.get', { checkSeal: true }))['source']).toMatchObject({ seal: 'mismatch', sealProblems: [{ code: 'file_missing' }] });
  });

  it('is refused when it is replaced by another sealed export under the same name', async () => {
    const other = await importDraftEnv();
    try {
      await other.run('import_draft.set_source', { exportName: 'open-year' });
      await other.run('import_draft.set_scope', { cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: false });
      expect((await other.run('import_draft.get'))['plan']).toEqual({ state: 'ready', code: null });
      await rm(join(other.orgRoot, 'open-year'), { recursive: true });
      await writeExport(join(other.orgRoot, 'open-year'), openYearExport((b) => b.voucher({ id: 7999, date: '2026-09-01', positions: [{ account: 101, rate: 20, net: 100 }], file: null })));
      await other.run('import_draft.set_scope', { cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: true });
      expect((await other.run('import_draft.get'))['plan']).toEqual({ state: 'failed', code: 'import_source_changed' });
      expect((await other.run('import_draft.get', { checkSeal: true }))['source']).toMatchObject({ seal: 'mismatch', sealProblems: [{ code: 'manifest_changed', count: 1 }] });
    } finally {
      await other.dispose();
    }
  });

  it('accepts an export without a manifest and says so; the report carries manifest_missing', async () => {
    const env2 = await importDraftEnv();
    try {
      await rm(join(env2.orgRoot, 'plain', 'manifest.json'));
      expect((await env2.run('import_draft.list_sources'))['sources']).toContainEqual({ name: 'plain', hasManifest: false });
      expect(await env2.run('import_draft.set_source', { exportName: 'plain' })).toMatchObject({ seal: 'missing', manifestSha256: null });
      await env2.run('import_draft.set_scope', { cutoverDate: '2026-01-01', closedThroughYear: 2025, assumeBaseCurrency: false });
      const preview = await env2.run('import_draft.preview');
      expect(preview['seal']).toBe('missing');
      expect(preview['report'].problems).toContainEqual({ reason: 'manifest_missing', kind: 'resource', count: 1, disposition: 'flagged' });
      expect(preview['report'].problems).toContainEqual({ reason: 'bank_mapping_missing', kind: 'resource', count: 1, disposition: 'flagged' });
      expect((await env2.run('import_draft.get', { checkSeal: true }))['source']).toMatchObject({ seal: 'missing' });
    } finally {
      await env2.dispose();
    }
  });
});

describe('without the import folder', () => {
  it('reads the draft and refuses every other command with import_not_configured', async () => {
    const env = await importDraftEnv({ configured: false });
    try {
      expect(await env.run('import_draft.get')).toMatchObject({ configured: false, plan: { state: 'not_configured' } });
      for (const [name, input] of [
        ['import_draft.list_sources', {}],
        ['import_draft.set_source', { exportName: 'plain' }],
        ['import_draft.set_scope', { cutoverDate: '2026-01-01', closedThroughYear: null, assumeBaseCurrency: false }],
        ['import_draft.bank_mapping', {}],
        ['import_draft.set_bank_mapping', { mapping: {} }],
        ['import_draft.account_mapping', {}],
        ['import_draft.set_account_mapping', { mapping: {} }],
        ['import_draft.invoice_mapping', {}],
        ['import_draft.set_invoice_mapping', { mapping: {} }],
        ['import_draft.preview', {}],
        ['import_draft.list_exceptions', {}],
        ['import_draft.decide', { reason: 'x', choice: 'leave_out' }],
        ['import_draft.undecide', { keys: [{ sourceKind: 'voucher', sourceId: '1' }] }],
      ] as const) {
        expect(await reasonOf(env.attempt(name, input)), name).toBe('import_not_configured');
      }
    } finally {
      await env.dispose();
    }
  });
});

describe('the folder of exports', () => {
  let env: ImportDraftEnv;
  let outside: string;
  beforeAll(async () => {
    env = await importDraftEnv();
    outside = join(env.work, 'outside');
    await writeExport(outside, openYearExport());
    await symlink(outside, join(env.orgRoot, 'linked'));
    await symlink(join(env.orgRoot, 'plain'), join(env.orgRoot, 'alias'));
    await writeFile(join(env.orgRoot, 'a-file'), 'not a directory');
    await mkdir(join(env.orgRoot, 'empty-dir'));
    await mkdir(join(env.root, OTHER_ORG), { recursive: true });
    await symlink(join(env.orgRoot, 'open-year'), join(env.root, OTHER_ORG, 'escape-to-org-a'));
  });
  afterAll(() => env.dispose());

  it('knows what a name looks like', () => {
    for (const ok of ['plain', 'sevdesk-2026-11-29', 'a.b_c-1', '9x']) expect(EXPORT_NAME.test(ok), ok).toBe(true);
    for (const bad of ['', '.x', '-x', '_x', 'a/b', '..', 'a\\b', 'a b', 'ä', 'x'.repeat(101)]) expect(EXPORT_NAME.test(bad), bad).toBe(false);
  });

  it('refuses a path, a link that leaves the folder and what is no directory', async () => {
    for (const name of ['../outside', 'plain/../../outside', join(env.work, 'outside'), '..']) {
      await expect(env.service.exportDirectory(ORG, name), name).rejects.toMatchObject({ code: 'import_source_invalid' });
    }
    await expect(env.service.exportDirectory(ORG, 'linked')).rejects.toMatchObject({ code: 'import_source_invalid' });
    await expect(env.service.exportDirectory(ORG, 'a-file')).rejects.toBeInstanceOf(ImportDraftError);
    await expect(env.service.exportDirectory(ORG, 'missing')).rejects.toMatchObject({ code: 'import_source_unknown' });
    expect(await reasonOf(env.attempt('import_draft.set_source', { exportName: 'linked' }))).toBe('import_source_invalid');
    // a link to another export inside the same organization's folder stays inside
    await expect(env.service.exportDirectory(ORG, 'alias')).resolves.toMatch(/plain$/);
  });

  it('isolates exports per organization and blocks cross-organization symlinks', async () => {
    const thirdOrg = '00000000-0000-7000-8000-000000000003';
    expect(await env.service.listSources(thirdOrg)).toEqual([]);
    await expect(env.service.exportDirectory(thirdOrg, 'open-year')).rejects.toMatchObject({ code: 'import_source_unknown' });
    expect(await env.service.listSources(OTHER_ORG)).toEqual([]);
    await expect(env.service.exportDirectory(OTHER_ORG, 'open-year')).rejects.toMatchObject({ code: 'import_source_unknown' });
    await expect(env.service.exportDirectory(OTHER_ORG, 'escape-to-org-a')).rejects.toMatchObject({ code: 'import_source_invalid' });
  });

  it('lists neither a link that leaves the folder, nor a file, nor a directory that is no export', async () => {
    const names = (await env.service.listSources(ORG)).map((source) => source.name);
    expect(names).toContain('plain');
    expect(names).not.toContain('linked');
    expect(names).not.toContain('a-file');
    expect(names).not.toContain('empty-dir');
  });

  it('serves the file of a document only for a PDF, a JPEG, a PNG or an XML file, found by the id, from inside the export', async () => {
    const pdf = await env.service.readSourceFile(ORG, 'open-year', 'voucher', '7001');
    expect(pdf?.mimeType).toBe('application/pdf');
    expect(await env.service.readSourceFile(ORG, 'open-year', 'voucher', '7015')).toBeUndefined(); // no file in the export
    expect(await env.service.readSourceFile(ORG, 'open-year', 'invoice', '7001')).toBeUndefined(); // the other kind
    expect(await env.service.readSourceFile(ORG, 'open-year', 'voucher', '../manifest')).toBeUndefined();
    expect(await env.service.readSourceFile(ORG, 'open-year', 'voucher', '7*')).toBeUndefined();
    // a link inside files/ that leaves the export is not followed
    await symlink(join(outside, 'vouchers.json'), join(env.orgRoot, 'open-year', 'files', 'voucher-9001.pdf'));
    expect(await env.service.readSourceFile(ORG, 'open-year', 'voucher', '9001')).toBeUndefined();
    // a file of another type under a voucher name
    await writeFile(join(env.orgRoot, 'open-year', 'files', 'voucher-9002.txt'), 'just text, no document');
    expect(await env.service.readSourceFile(ORG, 'open-year', 'voucher', '9002')).toBeUndefined();
    await writeFile(join(env.orgRoot, 'open-year', 'files', 'voucher-9003.xml'), '<?xml version="1.0"?><Invoice><ID>1</ID></Invoice>');
    expect((await env.service.readSourceFile(ORG, 'open-year', 'voucher', '9003'))?.mimeType).toBe('application/xml');
  });
});

describe('the plan cache', () => {
  it('builds the plan once per version of the draft and once more after a change', async () => {
    const env = await importDraftEnv();
    try {
      await writeExport(join(env.root, OTHER_ORG, 'open-year'), openYearSource());
      await env.run('import_draft.set_source', { exportName: 'open-year' });
      await env.run('import_draft.set_scope', { cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: false });
      const draft = (await env.repository.find()) as NonNullable<Awaited<ReturnType<typeof env.repository.find>>>;
      const first = await env.service.planFor(ORG, draft, []);
      expect(await env.service.planFor(ORG, draft, [])).toBe(first);
      // another organization has its own entry
      expect(await env.service.planFor(OTHER_ORG, draft, [])).not.toBe(first);
      expect(await env.service.planFor(ORG, { ...draft, version: draft.version + 1 }, [])).not.toBe(first);
    } finally {
      await env.dispose();
    }
  });
});

describe('the tax profile check before the run', () => {
  /** The open-year export with a bank and an account mapping, so that the plan has paid receipts of 2026. */
  async function prepared(env: ImportDraftEnv): Promise<void> {
    await env.run('import_draft.set_source', { exportName: 'open-year' });
    await env.run('import_draft.set_scope', { cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: false });
    const bank = structuredClone((await env.run('import_draft.bank_mapping'))['mapping']);
    bank.checkAccounts[0].target = 'bank_account';
    bank.checkAccounts[1].target = 'cash';
    await env.run('import_draft.set_bank_mapping', { mapping: bank });
    const form = await env.run('import_draft.account_mapping');
    const decided = form['rows'].map((entry: any) =>
      entry['taxCodes'].length > 0 ? { ...entry['row'], target: 'receipt', category: entry['categories'][0].key, taxCodeKey: entry['taxCodes'][0].key } : { ...entry['row'], target: 'not_an_expense', category: null, taxCodeKey: null },
    );
    await env.run('import_draft.set_account_mapping', { mapping: { version: 2, until: form['until'], closedThrough: form['closedThroughYear'], combinations: decided } });
    await leaveOutAll(env.run);
  }

  it('reports the uncovered year in the preview and refuses the run with one code; with a profile there is nothing to report', async () => {
    const without = await importDraftEnv({ taxProfile: false });
    const covered = await importDraftEnv();
    try {
      await prepared(without);
      const preview = await without.run('import_draft.preview');
      expect(preview['report']['blockingTaxYears']).toEqual([2026]);
      expect(await reasonOf(without.attempt('import_draft.start_run', { confirmClosedThroughYear: 2025 }))).toBe('import_tax_profile_missing');
      expect((await without.run('import_draft.run_status'))['state']).toBe('idle');

      await prepared(covered);
      expect((await covered.run('import_draft.preview'))['report']['blockingTaxYears']).toEqual([]);
    } finally {
      await without.dispose();
      await covered.dispose();
    }
  });
});
