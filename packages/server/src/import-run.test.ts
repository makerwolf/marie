/**
 * The run from the import draft (ADR-0024, step 2c) over an in-memory draft store, a fake runner and synthetic exports in a temporary
 * folder: every refusal of `import_draft.start_run`, that the job starts only after the transaction of the command is over, the states
 * of `import_draft.run_status`, one run per organization, and a failing run that can be started again. The run on PostgreSQL is in
 * import-run.db.test.ts.
 */
import { appendFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { COMMIT_HOOKS, CommandExecutor, CommitHookList, InMemoryPendingActionStore, StoreRegistryHandle } from '@marie/core';
import { IMPORT_DRAFT_STORE, IMPORT_STORE, InMemoryImportRepository, InMemoryOrganizationRepository, InMemoryTaxProfileRepository, ORGANIZATION_STORE, TAX_PROFILE_STORE } from '@marie/ledger';
import type { AppliedSummary, ImportPlan, RunnerOptions, RunnerPorts } from '@marie/import-sevdesk';
import { FIXTURE_SECRETS, openYearExport, syntheticExport, writeExport, writeManifestFor } from '@marie/import-sevdesk/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ImportDraftError } from './import-draft-service.js';
import { importDraftEnv, ORG, type ImportDraftEnv } from './import-draft-setup.js';

const reasonOf = async (result: ReturnType<ImportDraftEnv['attempt']>): Promise<string | undefined> => {
  const outcome = await result;
  return outcome.status === 'rejected' ? (outcome.code ?? outcome.reason) : undefined;
};

const summary = (): AppliedSummary =>
  ({ status: 'completed', accounts: { created: 1, existing: 0 }, receipts: { created: 2, existing: 0 }, entries: { created: 3, existing: 0 }, contacts: { created: 0, existing: 0 }, receiptsWithFileStored: 0, accountsArchived: 0, yearsClosed: [2025], yearsLeftOpen: [], problems: [] }) as unknown as AppliedSummary;

/** A fake runner whose steps the test controls. */
class Gate {
  calls = 0;
  plans: ImportPlan[] = [];
  options: RunnerOptions[] = [];
  transactionWasOpen: boolean[] = [];
  #release: (() => void) | undefined;
  #fail: Error | undefined;
  hold = false;
  constructor(readonly transaction: { open: boolean }) {}
  readonly apply = async (plan: ImportPlan, _ports: RunnerPorts, options: RunnerOptions = {}): Promise<AppliedSummary> => {
    this.calls += 1;
    this.plans.push(plan);
    this.options.push(options);
    this.transactionWasOpen.push(this.transaction.open);
    options.log?.('receipts: 1 of 2');
    if (this.hold) await new Promise<void>((resolve) => (this.#release = resolve));
    if (this.#fail !== undefined) throw this.#fail;
    options.log?.('entries: 3 created, 0 already there');
    return summary();
  };
  release(): void {
    this.#release?.();
  }
  failWith(error: Error | undefined): void {
    this.#fail = error;
  }
}

const settle = async (env: ImportDraftEnv, state: string): Promise<Record<string, any>> => {
  for (let i = 0; i < 200; i += 1) {
    const status = await env.run('import_draft.run_status');
    if (status['state'] === state) return status;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`the run did not reach ${state}`);
};

/** The source `plain`, the years, and every group left out: ready to run. */
async function prepare(env: ImportDraftEnv, name = 'plain'): Promise<void> {
  await env.run('import_draft.set_source', { exportName: name });
  await env.run('import_draft.set_scope', { cutoverDate: '2026-01-01', closedThroughYear: 2025, assumeBaseCurrency: false });
  const groups = (await env.run('import_draft.list_exceptions', { limit: 1 }))['groups'] as Array<{ reason: string }>;
  for (const group of groups) await env.run('import_draft.decide', { reason: group.reason, choice: 'leave_out' });
}

describe('import_draft.start_run and run_status', () => {
  let env: ImportDraftEnv;
  let gate: Gate;
  const logged: string[] = [];
  beforeEach(async () => {
    logged.length = 0;
    const transaction = { open: false };
    gate = new Gate(transaction);
    env = await importDraftEnv({ apply: gate.apply, log: (line) => logged.push(line) });
    // the gate must see the flag of the unit of work of this env
    (gate as { transaction: { open: boolean } }).transaction = env.transaction;
  });
  afterEach(() => env.dispose());

  it('is irreversible, needs import:write, and the confirmation field is required', async () => {
    const command = env.registry.list().find((entry) => entry.name === 'import_draft.start_run');
    expect([command?.scope, command?.risk]).toEqual(['import:write', 'irreversible']);
    expect(env.registry.list().find((entry) => entry.name === 'import_draft.run_status')).toMatchObject({ scope: 'import:read', risk: 'read' });
    await prepare(env);
    expect(await reasonOf(env.attempt('import_draft.start_run', {}))).toBe('invalid_input');
    const reader = { type: 'user' as const, id: 'r', scopes: new Set(['import:read']) };
    expect(await reasonOf(env.attempt('import_draft.start_run', { confirmClosedThroughYear: 2025 }, reader))).toBe('forbidden');
    // an agent is held for a person's confirmation and nothing starts
    const agent = { type: 'agent' as const, id: 'a', onBehalfOfUserId: 'u', scopes: new Set(['import:write']) };
    expect((await env.attempt('import_draft.start_run', { confirmClosedThroughYear: 2025 }, agent)).status).toBe('confirmation_required');
    expect(gate.calls).toBe(0);
  });

  describe('refuses', () => {
    it('when the import is not configured', async () => {
      const bare = await importDraftEnv({ configured: false });
      try {
        expect(await reasonOf(bare.attempt('import_draft.start_run', { confirmClosedThroughYear: null }))).toBe('import_not_configured');
      } finally {
        await bare.dispose();
      }
    });

    it('when the draft has no plan', async () => {
      expect(await reasonOf(env.attempt('import_draft.start_run', { confirmClosedThroughYear: null }))).toBe('import_source_missing');
      await env.run('import_draft.set_source', { exportName: 'plain' });
      expect(await reasonOf(env.attempt('import_draft.start_run', { confirmClosedThroughYear: null }))).toBe('import_scope_missing');
    });

    it('when the seal does not hold now, although the plan is cached', async () => {
      await prepare(env);
      await env.run('import_draft.preview'); // the plan is in the cache
      const files = await readdir(join(env.orgRoot, 'plain'));
      const resource = files.find((name) => name.endsWith('.json') && name !== 'manifest.json') as string;
      await appendFile(join(env.orgRoot, 'plain', resource), ' ');
      expect(await reasonOf(env.attempt('import_draft.start_run', { confirmClosedThroughYear: 2025 }))).toBe('import_seal_mismatch');
      expect(gate.calls).toBe(0);
    });

    it('when the export has no manifest and allowUnsealed is not true; with it the run starts and says so in the report', async () => {
      await writeExport(join(env.orgRoot, 'unsealed'), syntheticExport());
      await rm(join(env.orgRoot, 'unsealed', 'manifest.json'));
      await prepare(env, 'unsealed');
      expect(await reasonOf(env.attempt('import_draft.start_run', { confirmClosedThroughYear: 2025 }))).toBe('import_run_unsealed');
      expect(await reasonOf(env.attempt('import_draft.start_run', { confirmClosedThroughYear: 2025, allowUnsealed: false }))).toBe('import_run_unsealed');
      expect(await env.run('import_draft.start_run', { confirmClosedThroughYear: 2025, allowUnsealed: true })).toEqual({ started: true });
      const done = await settle(env, 'finished');
      expect(done['report'].problems.map((problem: any) => problem.reason)).toEqual(expect.arrayContaining(['manifest_missing', 'bank_mapping_missing']));
      expect(gate.options[0]?.manifestSha256).toBeUndefined();
    });

    it('when a saved mapping is incomplete', async () => {
      await prepare(env);
      const form = await env.run('import_draft.bank_mapping');
      const half = structuredClone(form['mapping']);
      half.checkAccounts[0].target = 'bank_account';
      expect(await env.run('import_draft.set_bank_mapping', { mapping: half })).toMatchObject({ state: 'incomplete' });
      expect(await reasonOf(env.attempt('import_draft.start_run', { confirmClosedThroughYear: 2025 }))).toBe('import_run_mapping_not_ready');
    });

    it('when essential resources are missing', async () => {
      await writeExport(join(env.orgRoot, 'broken'), syntheticExport());
      await rm(join(env.orgRoot, 'broken', 'vouchers.json'));
      await writeManifestFor(join(env.orgRoot, 'broken')); // sealed again without it
      await prepare(env, 'broken').catch(() => undefined);
      await env.run('import_draft.set_source', { exportName: 'broken' });
      await env.run('import_draft.set_scope', { cutoverDate: '2026-01-01', closedThroughYear: 2025, assumeBaseCurrency: false });
      const groups = (await env.run('import_draft.list_exceptions', { limit: 1 }))['groups'] as Array<{ reason: string }>;
      for (const group of groups) await env.run('import_draft.decide', { reason: group.reason, choice: 'leave_out' });
      expect(await reasonOf(env.attempt('import_draft.start_run', { confirmClosedThroughYear: 2025 }))).toBe('import_run_blocking_resources');
      expect(gate.calls).toBe(0);
    });

    it('while the export holds a voucher in a foreign currency of an open year and no choice was made (ADR-0041); with the choice it starts', async () => {
      await writeExport(join(env.orgRoot, 'foreign'), openYearExport((b) => b.voucher({ id: 7090, date: '2026-09-01', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 101, rate: 0, net: 5000 }], file: null })));
      await env.run('import_draft.set_source', { exportName: 'foreign' });
      await env.run('import_draft.set_scope', { cutoverDate: '2027-01-01', closedThroughYear: 2025, assumeBaseCurrency: false });
      for (const group of (await env.run('import_draft.list_exceptions', { limit: 1 }))['groups'] as Array<{ reason: string }>) await env.run('import_draft.decide', { reason: group.reason, choice: 'leave_out' });
      expect(await reasonOf(env.attempt('import_draft.start_run', { confirmClosedThroughYear: 2025 }))).toBe('import_foreign_currency_choice_missing');
      expect(gate.calls).toBe(0);
      await env.run('import_draft.set_foreign_currency', { foreignCurrencyOpenYears: 'marie' });
      for (const group of (await env.run('import_draft.list_exceptions', { limit: 1 }))['groups'] as Array<{ reason: string }>) await env.run('import_draft.decide', { reason: group.reason, choice: 'leave_out' });
      expect(await env.run('import_draft.start_run', { confirmClosedThroughYear: 2025 })).toEqual({ started: true });
      await settle(env, 'finished');
      expect(gate.calls).toBe(1);
    });

    it('while a document of the list is undecided, and says how many', async () => {
      await env.run('import_draft.set_source', { exportName: 'plain' });
      await env.run('import_draft.set_scope', { cutoverDate: '2026-01-01', closedThroughYear: 2025, assumeBaseCurrency: false });
      const undecided = (await env.run('import_draft.get'))['undecided'] as number;
      expect(undecided).toBeGreaterThan(0);
      const result = await env.attempt('import_draft.start_run', { confirmClosedThroughYear: 2025 });
      expect(result).toMatchObject({ status: 'rejected', code: 'import_run_undecided' });
      expect(JSON.stringify(result)).toContain(`${undecided} document`);
      // one decision short is still short
      const listed = await env.run('import_draft.list_exceptions', { limit: 1 });
      const first = listed['items'][0];
      await env.run('import_draft.decide', { decisions: [{ sourceKind: first.sourceKind, sourceId: first.sourceId, reason: first.reason, choice: 'leave_out' }] });
      expect(await reasonOf(env.attempt('import_draft.start_run', { confirmClosedThroughYear: 2025 }))).toBe('import_run_undecided');
      expect(gate.calls).toBe(0);
    });

    it('when the confirmed year is not the draft\'s (also null against a year, and a year against null)', async () => {
      await prepare(env);
      expect(await reasonOf(env.attempt('import_draft.start_run', { confirmClosedThroughYear: 2024 }))).toBe('import_run_closed_year_differs');
      expect(await reasonOf(env.attempt('import_draft.start_run', { confirmClosedThroughYear: null }))).toBe('import_run_closed_year_differs');
      await env.run('import_draft.set_scope', { cutoverDate: '2026-01-01', closedThroughYear: null, assumeBaseCurrency: false });
      for (const group of ((await env.run('import_draft.list_exceptions', { limit: 1 }))['groups'] as Array<{ reason: string }>)) await env.run('import_draft.decide', { reason: group.reason, choice: 'leave_out' });
      expect(await reasonOf(env.attempt('import_draft.start_run', { confirmClosedThroughYear: 2025 }))).toBe('import_run_closed_year_differs');
      expect(gate.calls).toBe(0);
    });

    it('while a run of this organization is working, and takes nothing back by that', async () => {
      await prepare(env);
      gate.hold = true;
      expect(await env.run('import_draft.start_run', { confirmClosedThroughYear: 2025 })).toEqual({ started: true });
      expect(await reasonOf(env.attempt('import_draft.start_run', { confirmClosedThroughYear: 2025 }))).toBe('import_run_busy');
      expect((await env.run('import_draft.run_status'))['state']).toBe('running');
      gate.release();
      await settle(env, 'finished');
      expect(gate.calls).toBe(1);
    });
  });

  it('starts the job only after the transaction of the command is over, as the person who asked, with the decisions counted', async () => {
    await prepare(env);
    expect(await env.run('import_draft.start_run', { confirmClosedThroughYear: 2025 })).toEqual({ started: true });
    await settle(env, 'finished');
    expect(gate.calls).toBe(1);
    expect(gate.transactionWasOpen).toEqual([false]);
    const decisions = (gate.options[0]?.runCounts as { decisions: Record<string, number> }).decisions;
    expect(decisions['leave_out']).toBeGreaterThan(0);
    expect(gate.options[0]?.manifestSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(gate.plans[0]?.exceptions.every((exception) => exception.decision !== null)).toBe(true);
  });

  it('does not start when the command is refused after it asked for the place (a rolled-back command gives the place back)', async () => {
    await prepare(env);
    // a unit of work that rolls back: the work succeeds, then the commit fails
    const failing = new CommandExecutor({
      registry: env.registry,
      unitOfWork: {
        run: async (_context, work) => {
          const hooks = new CommitHookList();
          try {
            await work({ audit: env.audit, pending: new InMemoryPendingActionStore(), tx: new StoreRegistryHandle([[IMPORT_DRAFT_STORE, env.repository], [IMPORT_STORE, new InMemoryImportRepository()], [ORGANIZATION_STORE, new InMemoryOrganizationRepository({ id: ORG, country: 'AT', baseCurrency: 'EUR' })], [TAX_PROFILE_STORE, new InMemoryTaxProfileRepository()], [COMMIT_HOOKS, hooks]]), newId: () => 'x', actAs: () => undefined });
            throw new Error('commit failed');
          } catch (error) {
            hooks.rolledBack();
            throw error;
          }
        },
      },
    });
    const scopes = new Set(env.registry.list().map((command) => command.scope));
    await expect(failing.execute('import_draft.start_run', { confirmClosedThroughYear: 2025 }, { actor: { type: 'user', id: 'u', scopes }, channel: 'api', organizationId: ORG, now: new Date() })).rejects.toThrow('commit failed');
    expect(gate.calls).toBe(0);
    expect(env.job.status(ORG)).toBeUndefined();
    // and the place is free
    expect(await env.run('import_draft.start_run', { confirmClosedThroughYear: 2025 })).toEqual({ started: true });
    await settle(env, 'finished');
  });

  it('walks run_status from idle through running to finished, with progress lines and the report', async () => {
    await prepare(env);
    expect(await env.run('import_draft.run_status')).toMatchObject({ state: 'idle', origin: 'none', progress: [], report: null, failure: null, run: null });
    gate.hold = true;
    await env.run('import_draft.start_run', { confirmClosedThroughYear: 2025 });
    const running = await settle(env, 'running');
    expect(running).toMatchObject({ origin: 'memory', finishedAt: null, report: null, failure: null });
    expect(running['startedAt']).toEqual(expect.any(String));
    for (let i = 0; i < 100 && (await env.run('import_draft.run_status'))['progress'].length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await env.run('import_draft.run_status'))['progress']).toEqual(['receipts: 1 of 2']);
    gate.release();
    const done = await settle(env, 'finished');
    expect(done['progress']).toEqual(['receipts: 1 of 2', 'entries: 3 created, 0 already there']);
    expect(done['finishedAt']).toEqual(expect.any(String));
    expect(done['report']).toMatchObject({ mode: 'applied', cutover: '2026-01-01', closedThroughYear: 2025, applied: { status: 'completed', receipts: { created: 2 } } });
    expect(done['failure']).toBeNull();
  });

  it('keeps only the last 200 progress lines', async () => {
    await prepare(env);
    const many = async (_plan: ImportPlan, _ports: RunnerPorts, options: RunnerOptions = {}): Promise<AppliedSummary> => {
      for (let i = 0; i < 350; i += 1) options.log?.(`receipts: ${i} of 350`);
      return summary();
    };
    const other = await importDraftEnv({ apply: many });
    try {
      await prepare(other);
      await other.run('import_draft.start_run', { confirmClosedThroughYear: 2025 });
      const done = await settle(other, 'finished');
      expect(done['progress']).toHaveLength(200);
      expect(done['progress'][0]).toBe('receipts: 150 of 350');
      expect(done['progress'][199]).toBe('receipts: 349 of 350');
    } finally {
      await other.dispose();
    }
  });

  it('ends failed when the run fails, says only a code, and can be started again', async () => {
    await prepare(env);
    const secret = FIXTURE_SECRETS[0] as string;
    gate.failWith(new Error(`broke on ${secret}`));
    await env.run('import_draft.start_run', { confirmClosedThroughYear: 2025 });
    const failed = await settle(env, 'failed');
    expect(failed['failure']).toEqual({ code: 'unexpected_error', message: null });
    expect(failed['report']).toBeNull();
    expect(failed['finishedAt']).toEqual(expect.any(String));
    expect(JSON.stringify(failed)).not.toContain(secret);
    expect(logged.join('\n')).not.toContain(secret);
    expect(logged.some((line) => line.includes('run failed (unexpected_error)'))).toBe(true);

    // the message of a refusal of the command layer is not kept either; the one of the runner is
    gate.failWith(new ImportDraftError('import_run_busy', `has ${secret}`));
    await env.run('import_draft.start_run', { confirmClosedThroughYear: 2025 });
    expect((await settle(env, 'failed'))['failure']).toEqual({ code: 'import_run_busy', message: null });

    gate.failWith(undefined);
    await env.run('import_draft.start_run', { confirmClosedThroughYear: 2025 });
    const again = await settle(env, 'finished');
    expect(again['failure']).toBeNull();
    expect(again['report']).not.toBeNull();
    expect(gate.calls).toBe(3);
  });

  it('answers from the newest import run of the database when the process has no memory of a run', async () => {
    const run = await env.executor.execute('import.start_run', { sourceSystem: 'sevdesk', cutoverDate: '2026-01-01', closedThroughYear: 2025 }, { actor: { type: 'user', id: 'u', scopes: new Set(env.registry.list().map((command) => command.scope)) }, channel: 'job', organizationId: ORG, now: new Date() }).catch(() => undefined);
    // the in-memory unit of the setup has an import store: the run is "running", as an interrupted one would be
    expect(run?.status).toBe('executed');
    expect(await env.run('import_draft.run_status')).toMatchObject({ state: 'unknown_after_restart', origin: 'database', progress: [], report: null, run: { status: 'running', cutoverDate: '2026-01-01', closedThroughYear: 2025 } });
    const id = (run as { output: { id: string } }).output.id;
    const scopes = new Set(env.registry.list().map((command) => command.scope));
    await env.executor.execute('import.finish_run', { id, status: 'completed', counts: { receipts: { created: 4 } } }, { actor: { type: 'user', id: 'u', scopes }, channel: 'job', organizationId: ORG, now: new Date() });
    expect(await env.run('import_draft.run_status')).toMatchObject({ state: 'finished', origin: 'database', run: { status: 'completed', counts: { receipts: { created: 4 } } } });
  });

  it('writes no value of the export to the audit log or the job log', async () => {
    await prepare(env);
    await env.run('import_draft.start_run', { confirmClosedThroughYear: 2025 });
    await settle(env, 'finished');
    const text = JSON.stringify(env.audit.events(ORG)) + logged.join('\n');
    for (const secret of FIXTURE_SECRETS) expect(text, secret).not.toContain(secret);
    expect(text).toContain('import_draft.start_run');
  });

  it('stop() rejects new reservations and waits for an active import run to settle', async () => {
    await prepare(env);
    gate.hold = true;
    await env.run('import_draft.start_run', { confirmClosedThroughYear: 2025 });
    let drained = false;
    const stopPromise = env.job.stop(5000).then(() => {
      drained = true;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(drained).toBe(false);
    expect(env.job.reserve(ORG)).toBe(false);
    gate.release();
    await stopPromise;
    expect(drained).toBe(true);
    expect(env.job.status(ORG)?.state).toBe('finished');
  });

  it('narrows job scopes to IMPORT_RUN_SCOPES and refuses commands outside that set', async () => {
    const results: Record<string, unknown> = {};
    const scopedEnv = await importDraftEnv({
      apply: async (_plan, ports) => {
        // Commands outside IMPORT_RUN_SCOPES must be refused as forbidden even when the registry exposes them.
        for (const [command, input] of [
          ['mail_settings.get', {}],
          ['audit.verify', {}],
          ['agent.list_grants', {}],
          ['estimate.issue', { id: '00000000-0000-7000-8000-000000000001' }],
          ['document.send', { id: '00000000-0000-7000-8000-000000000001' }],
          ['vat_return.prepare', { period: { kind: 'month', year: 2026, month: 3 } }],
          ['import_draft.get', {}],
        ] as const) {
          results[command] = await ports.execute(command, input);
        }
        // A command inside IMPORT_RUN_SCOPES succeeds.
        results['tax_profile.list'] = await ports.execute('tax_profile.list', {});
        return summary();
      },
    });
    try {
      // Even if a caller passes every scope of the registry to attach(), ImportRunJob intersects with IMPORT_RUN_SCOPES.
      scopedEnv.job.attach(
        scopedEnv.executor,
        scopedEnv.registry.list().map((command) => command.scope),
      );
      await prepare(scopedEnv);
      await scopedEnv.run('import_draft.start_run', { confirmClosedThroughYear: 2025 });
      await settle(scopedEnv, 'finished');
      for (const command of ['mail_settings.get', 'audit.verify', 'agent.list_grants', 'estimate.issue', 'document.send', 'vat_return.prepare', 'import_draft.get']) {
        expect(results[command], command).toMatchObject({ status: 'rejected', reason: 'forbidden' });
      }
      expect(results['tax_profile.list']).toMatchObject({ status: 'executed' });
    } finally {
      await scopedEnv.dispose();
    }
  });
});
