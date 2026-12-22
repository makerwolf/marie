/**
 * The company data of the old system as a proposal for the company profile: the two commands over the real registry with invented data and a
 * fake of the old system (no network). What it proves: the proposal from the chosen export (with the seal rules of the plan) and from a
 * fetch with a token; neither changes anything; the token is in no place the server keeps (audit log, pending actions, console, server
 * log, errors); an agent is refused; the fetch works without an import folder and writes nothing to disk.
 */
import { readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SYNTHETIC_SEV_CLIENT, fakeSevdeskFetch, syntheticExport, writeExport, writeManifestFor } from '@marie/import-sevdesk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExternalCallGate } from './external-calls.js';
import { ORG, importDraftEnv, type ImportDraftEnv } from './import-draft-setup.js';

const TOKEN = 'tok-Zzyzx-company-9f8e7d-DISTINCT-VALUE';

const codeOf = async (result: ReturnType<ImportDraftEnv['attempt']>): Promise<string | undefined> => {
  const outcome = await result;
  return outcome.status === 'rejected' ? (outcome.code ?? outcome.reason) : undefined;
};

describe('the company proposal from the old system', () => {
  const consoleLines: string[] = [];
  const serverLog: string[] = [];
  let env: ImportDraftEnv;
  let fake: ReturnType<typeof fakeSevdeskFetch>;

  beforeEach(async () => {
    consoleLines.length = 0;
    serverLog.length = 0;
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void consoleLines.push(args.map(String).join(' ')));
    fake = fakeSevdeskFetch({ token: TOKEN });
    env = await importDraftEnv({ log: (line) => serverLog.push(line), fetching: { fetch: fake.fetch } });
    const withCompany = syntheticExport();
    withCompany.sevClient = { ...SYNTHETIC_SEV_CLIENT };
    await writeExport(join(env.orgRoot, 'with-company'), withCompany);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await env.dispose();
  });

  describe('from the chosen export', () => {
    it('says why there is none: no export chosen, no company record in it', async () => {
      expect(await env.run('import_draft.company_proposal')).toEqual({ available: false, code: 'import_source_missing', exportName: null, proposal: {}, notTaken: [] });
      await env.run('import_draft.set_source', { exportName: 'plain' });
      expect(await env.run('import_draft.company_proposal')).toEqual({ available: false, code: 'company_record_missing', exportName: 'plain', proposal: {}, notTaken: [] });
    });

    it('answers the proposal and the codes of what was not taken, and changes nothing', async () => {
      await env.run('import_draft.set_source', { exportName: 'with-company' });
      const before = await env.repository.find();
      const answer = await env.run('import_draft.company_proposal');
      expect(answer).toMatchObject({ available: true, code: null, exportName: 'with-company' });
      expect(answer['proposal']).toMatchObject({ legalName: 'Zzyzx Beispiel Werkstatt', iban: 'AT611904300234573201', defaultPaymentDays: 14 });
      expect(answer['notTaken']).toContainEqual({ field: 'country', code: 'country_reference_unresolved' });
      expect(await env.repository.find()).toEqual(before);
      expect(env.audit.events(ORG).filter((event) => event.command.includes('company'))).toEqual([]); // a read is not in the bookkeeping audit chain
      expect(fake.requests).toEqual([]); // no network
    });

    it('refuses an export whose seal does not hold, and one that is not the chosen one any more', async () => {
      await env.run('import_draft.set_source', { exportName: 'with-company' });
      const file = join(env.orgRoot, 'with-company', 'undocumented_SevClient.json');
      await writeFile(file, JSON.stringify({ total: 1, objects: [{ name: 'Garply changed after the seal' }] }));
      expect(await codeOf(env.attempt('import_draft.company_proposal'))).toBe('import_seal_mismatch');
    });

    it('refuses a manifest that is not the chosen one', async () => {
      await env.run('import_draft.set_source', { exportName: 'with-company' });
      // sealed again with other content: the seal holds, but it is not the export that was chosen
      const other = syntheticExport();
      other.sevClient = { name: 'Garply' };
      await rm(join(env.orgRoot, 'with-company'), { recursive: true });
      await writeExport(join(env.orgRoot, 'with-company'), other);
      expect(await codeOf(env.attempt('import_draft.company_proposal'))).toBe('import_source_changed');
    }, 20_000);

    it('refuses a company file that is not JSON, even when it is sealed', async () => {
      const broken = syntheticExport();
      broken.sevClient = {};
      await writeExport(join(env.orgRoot, 'broken'), broken);
      await writeFile(join(env.orgRoot, 'broken', 'undocumented_SevClient.json'), 'not json Zzyzx');
      await writeManifestFor(join(env.orgRoot, 'broken'));
      await env.run('import_draft.set_source', { exportName: 'broken' });
      expect(await codeOf(env.attempt('import_draft.company_proposal'))).toBe('import_company_record_unreadable');
    });

    it('is not available without an import folder', async () => {
      const off = await importDraftEnv({ configured: false });
      try {
        expect(await off.run('import_draft.company_proposal')).toMatchObject({ available: false, code: 'import_not_configured' });
      } finally {
        await off.dispose();
      }
    });

    it('does not read a company file that is a link out of the export', async () => {
      const outside = join(env.work, 'outside.json');
      await writeFile(outside, JSON.stringify({ total: 1, objects: [{ name: 'Garply outside' }] }));
      const linked = syntheticExport();
      await writeExport(join(env.orgRoot, 'linked'), linked);
      await symlink(outside, join(env.orgRoot, 'linked', 'undocumented_SevClient.json'));
      // an unlisted link breaks the seal: the export is refused before the file is looked at
      await expect(env.run('import_draft.set_source', { exportName: 'linked' })).rejects.toThrow(/import_seal_mismatch/);
    });
  });

  describe('with a token', () => {
    it('fetches the one record, answers the proposal, writes nothing and changes nothing', async () => {
      const filesBefore = (await readdir(env.orgRoot)).sort();
      const answer = await env.run('import_draft.fetch_company_proposal', { token: TOKEN });
      expect(answer['proposal']).toMatchObject({ legalName: 'Zzyzx Beispiel Werkstatt', vatId: 'ATU00000000', invoiceFooterText: 'Zzyzx Fusszeile: Danke für Ihren Auftrag.' });
      expect(answer['notTaken']).toContainEqual({ field: 'smallSettlement', code: 'tax_treatment_not_taken' });
      expect(env.transaction.open).toBe(false);
      expect((await readdir(env.orgRoot)).sort()).toEqual(filesBefore);
      expect(await env.repository.find()).toBeUndefined();
      expect(fake.requests).toHaveLength(1);
      expect(fake.requests[0]).toMatchObject({ method: 'GET', redirect: 'error', authorized: true, hasBody: false });
      expect(new URL(fake.requests[0]?.url ?? '').pathname).toBe('/api/v1/SevClient');
    });

    it('ends at the gate deadline when the network never answers and ignores the request timeout, and frees its slot', async () => {
      const gate = new ExternalCallGate(3);
      const hanging = await importDraftEnv({ fetching: { fetch: (() => new Promise<Response>(() => undefined)) as typeof fetch }, companyTimeoutMs: 50, companyDeadlineMarginMs: 100, companyGate: gate });
      try {
        const started = Date.now();
        expect(await codeOf(hanging.attempt('import_draft.fetch_company_proposal', { token: TOKEN }))).toBe('import_fetch_network');
        expect(Date.now() - started).toBeLessThan(2000);
        expect(gate.active).toBe(0);
      } finally {
        await hanging.dispose();
      }
    });

    it('refuses at once with import_fetch_busy when the gate is full', async () => {
      const gate = new ExternalCallGate(1);
      const release: { run?: () => void } = {};
      const holding = gate.run(10_000, () => new Promise<void>((resolve) => (release.run = resolve)));
      const busy = await importDraftEnv({ fetching: { fetch: fake.fetch }, companyGate: gate });
      try {
        const started = Date.now();
        expect(await codeOf(busy.attempt('import_draft.fetch_company_proposal', { token: TOKEN }))).toBe('import_fetch_busy');
        expect(Date.now() - started).toBeLessThan(500);
        expect(fake.requests).toEqual([]); // nothing was sent
        release.run?.();
        await holding;
        expect(await busy.run('import_draft.fetch_company_proposal', { token: TOKEN })).toMatchObject({ proposal: { legalName: 'Zzyzx Beispiel Werkstatt' } });
      } finally {
        await busy.dispose();
      }
    });

    it('works without the import folder', async () => {
      const off = await importDraftEnv({ configured: false, fetching: { fetch: fake.fetch } });
      try {
        expect(await off.run('import_draft.fetch_company_proposal', { token: TOKEN })).toMatchObject({ proposal: { legalName: 'Zzyzx Beispiel Werkstatt' } });
      } finally {
        await off.dispose();
      }
    });

    it('is audited as "a token was given", and the token is in no place the server keeps', async () => {
      await env.run('import_draft.fetch_company_proposal', { token: TOKEN });
      const failures = [
        await env.attempt('import_draft.fetch_company_proposal', { token: `${TOKEN} with a space` }),
        await env.attempt('import_draft.fetch_company_proposal', { token: 'short' }),
        await env.attempt('import_draft.fetch_company_proposal', { token: 'tok-Zzyzx-wrong-token-DISTINCT' }),
        await env.attempt('import_draft.fetch_company_proposal', { token: TOKEN }, { type: 'agent', id: 'agent-1', onBehalfOfUserId: 'tester', scopes: new Set(env.registry.list().map((command) => command.scope)) }),
      ];
      const events = env.audit.events(ORG).filter((event) => event.command === 'import_draft.fetch_company_proposal');
      expect(events).toHaveLength(1);
      expect(events[0]?.input).toEqual({ tokenGiven: true });
      // the answer holds the company's name, IBAN and more: none of those values is in the log, only which fields came
      expect(JSON.stringify(events[0]?.output)).not.toMatch(/Zzyzx|AT0000|@/u);
      expect(events[0]?.output).toMatchObject({ proposedFields: expect.arrayContaining(['legalName', 'iban']) });
      expect(JSON.stringify(env.audit.events(ORG))).not.toContain('DISTINCT');
      expect(JSON.stringify(env.pending.list(ORG))).not.toContain('DISTINCT');
      expect(env.pending.list(ORG)).toEqual([]);
      expect(JSON.stringify(failures)).not.toContain('DISTINCT');
      expect(consoleLines.join('\n')).not.toContain('DISTINCT');
      expect(serverLog.join('\n')).not.toContain('DISTINCT');
      for (const requested of fake.requests) expect(requested.url).not.toContain('DISTINCT');
      expect(failures[0]).toMatchObject({ status: 'rejected', reason: 'invalid_input' });
      expect(failures[1]).toMatchObject({ status: 'rejected', reason: 'invalid_input' });
      expect(failures[2]).toMatchObject({ status: 'rejected', reason: 'domain_error', code: 'import_fetch_unauthorized' });
    });

    it('refuses an agent and a system caller, holds nothing for confirmation, and does not call the old system', async () => {
      const scopes = new Set(env.registry.list().map((command) => command.scope));
      const agent = { type: 'agent' as const, id: 'agent-1', onBehalfOfUserId: 'tester', grantId: 'grant-1', scopes };
      expect(await env.attempt('import_draft.fetch_company_proposal', { token: TOKEN }, agent)).toMatchObject({ status: 'rejected', reason: 'domain_error', code: 'import_fetch_needs_person' });
      expect(await codeOf(env.attempt('import_draft.fetch_company_proposal', { token: TOKEN }, { type: 'system', id: 's', scopes }))).toBe('import_fetch_needs_person');
      expect(env.pending.list(ORG)).toEqual([]);
      expect(env.audit.events(ORG)).toEqual([]);
      expect(fake.requests).toEqual([]);
      const command = env.registry.get('import_draft.fetch_company_proposal');
      expect(() => command?.preview?.({ token: TOKEN }, {} as never)).toThrow(/person/);
    });

    it('turns every failure of the old system into a code', async () => {
      const codes = async (override: Parameters<typeof fakeSevdeskFetch>[0]['override'], extra: { sevClient?: null } = {}): Promise<string | undefined> => {
        const failing = fakeSevdeskFetch({ token: TOKEN, ...(override !== undefined && { override }), ...extra });
        const other = await importDraftEnv({ configured: false, fetching: { fetch: failing.fetch } });
        try {
          return await codeOf(other.attempt('import_draft.fetch_company_proposal', { token: TOKEN }));
        } finally {
          await other.dispose();
        }
      };
      expect(await codes(() => new Response('{}', { status: 429 }))).toBe('import_fetch_rate_limited');
      expect(await codes(undefined, { sevClient: null })).toBe('import_fetch_unexpected_response');
      expect(await codes(() => { throw new Error(`socket closed ${TOKEN}`); })).toBe('import_fetch_network');
      expect(consoleLines.join('\n')).not.toContain('DISTINCT');
    });

    it('gives an empty proposal and a code for an answer that is not one record', async () => {
      const empty = fakeSevdeskFetch({ token: TOKEN, override: () => new Response(JSON.stringify({ total: '0', objects: [] }), { status: 200 }) });
      const other = await importDraftEnv({ configured: false, fetching: { fetch: empty.fetch } });
      try {
        expect(await other.run('import_draft.fetch_company_proposal', { token: TOKEN })).toEqual({ proposal: {}, notTaken: [{ field: 'record', code: 'record_missing' }] });
      } finally {
        await other.dispose();
      }
    });
  });
});
