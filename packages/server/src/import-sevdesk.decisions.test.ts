/**
 * The command line of the sevdesk import and the documents that fall out of the import (ADR-0024, step 2c): `--decisions`,
 * `--leave-out-undecided`, the counts a dry run prints, and the refusal of a real run while documents are undecided. No database:
 * the refusal comes before anything of the database is touched. The data is invented.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planFromDirectory } from '@marie/import-sevdesk';
import { FIXTURE_SECRETS, syntheticExport, writeExport } from '@marie/import-sevdesk/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runImportCli } from './import-sevdesk.js';

describe('the documents that fall out of the import on the command line', () => {
  let work: string;
  let exportDir: string;
  let exceptions: Array<{ sourceKind: 'voucher' | 'invoice'; sourceId: string; reason: string }>;
  let byReason: Map<string, number>;

  const cli = async (extra: string[], options: { dryRun?: boolean } = {}) => {
    let out = '';
    let err = '';
    const code = await runImportCli(['--export-dir', exportDir, '--until', '2026-01-01', '--closed-through', '2025', ...(options.dryRun === false ? [] : ['--dry-run']), ...extra], {
      env: {},
      out: (text) => (out += text),
      err: (text) => (err += text),
      today: () => '2026-11-26',
    });
    return { code, out, err };
  };
  const decisionsFile = async (name: string, content: unknown): Promise<string> => {
    const path = join(work, name);
    await writeFile(path, typeof content === 'string' ? content : JSON.stringify(content));
    return path;
  };

  beforeAll(async () => {
    work = await mkdtemp(join(tmpdir(), 'marie-import-decisions-'));
    exportDir = join(work, 'export');
    await writeExport(exportDir, syntheticExport());
    const plan = await planFromDirectory(exportDir, { cutover: '2026-01-01', closedThroughYear: 2025, today: '2026-11-26' });
    exceptions = plan.exceptions.map((exception) => ({ sourceKind: exception.sourceKind, sourceId: exception.sourceId, reason: exception.reason }));
    byReason = new Map();
    for (const exception of exceptions) byReason.set(exception.reason, (byReason.get(exception.reason) ?? 0) + 1);
  });
  afterAll(async () => {
    await rm(work, { recursive: true, force: true });
  });

  const listed = (counts: ReadonlyMap<string, number>): string => [...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([reason, count]) => `${reason}: ${count}`).join(', ');

  it('has documents on the list to work with', () => {
    expect(exceptions.length).toBeGreaterThan(2);
  });

  it('a dry run prints, after the report, how many documents are undecided by reason code, and nothing else of them', async () => {
    const result = await cli([]);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out).toContain(`Undecided documents that fall out of the import: ${exceptions.length} (${listed(byReason)}).`);
    expect(result.out.indexOf('Undecided documents')).toBeGreaterThan(result.out.indexOf('Import from sevdesk'));
    for (const secret of FIXTURE_SECRETS) expect(result.out, secret).not.toContain(secret);
  });

  it('--decisions applies a file after the mappings and says only how many were applied, stale and unknown', async () => {
    const [first, second] = exceptions as [(typeof exceptions)[number], (typeof exceptions)[number]];
    const file = await decisionsFile('decisions.json', [
      { ...first, choice: 'leave_out' },
      { ...second, reason: 'document_open_at_boundary_not_this', choice: 'leave_out' },
      { sourceKind: 'voucher', sourceId: 'no-such-document', reason: first.reason, choice: 'leave_out' },
    ]);
    const result = await cli(['--decisions', file]);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out).toContain('Decisions: 1 applied, 1 stale, 1 unknown.');
    // the decided document is no longer undecided
    const rest = new Map(byReason);
    rest.set(first.reason, (rest.get(first.reason) ?? 0) - 1);
    if (rest.get(first.reason) === 0) rest.delete(first.reason);
    expect(result.out).toContain(`Undecided documents that fall out of the import: ${exceptions.length - 1} (${listed(rest)}).`);
    expect(result.out).not.toContain('no-such-document');
    expect(result.out).not.toContain(first.sourceId + '"');
  });

  it('--decisions refuses a file that cannot be read, is not JSON or is not a list of decisions', async () => {
    expect(await cli(['--decisions', join(work, 'missing.json')])).toMatchObject({ code: 1, err: expect.stringContaining('decisions_unreadable') });
    expect(await cli(['--decisions', await decisionsFile('bad.json', 'not json')])).toMatchObject({ code: 1, err: expect.stringContaining('decisions_unreadable') });
    for (const content of [{ sourceKind: 'voucher' }, [{ sourceKind: 'receipt', sourceId: '1', reason: 'x', choice: 'leave_out' }], [{ sourceKind: 'voucher', sourceId: '1', reason: 'x', choice: 'delete' }], [{ sourceKind: 'voucher', sourceId: '', reason: 'x', choice: 'leave_out' }], [null]]) {
      expect(await cli(['--decisions', await decisionsFile('shape.json', content)]), JSON.stringify(content)).toMatchObject({ code: 1, err: expect.stringContaining('decisions_invalid') });
    }
  });

  it('--leave-out-undecided leaves out every document without a decision and says how many, by reason code', async () => {
    const result = await cli(['--leave-out-undecided']);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out).toContain(`Left out without a decision: ${exceptions.length} (${listed(byReason)}).`);
    expect(result.out).toContain('Undecided documents that fall out of the import: 0.');
    // a decision made first is not counted again
    const first = exceptions[0] as (typeof exceptions)[number];
    const both = await cli(['--decisions', await decisionsFile('one.json', [{ ...first, choice: 'leave_out' }]), '--leave-out-undecided']);
    expect(both.out).toContain(`Left out without a decision: ${exceptions.length - 1}`);
  });

  describe('a real run', () => {
    const real = (extra: string[] = []) => cli(['--organization-id', '00000000-0000-7000-8000-000000000001', '--user-id', '00000000-0000-7000-8000-000000000002', '--database-url', 'postgres://nobody@127.0.0.1:1/none', ...extra], { dryRun: false });

    it('is refused while documents are undecided; the message says how many per reason code and names both flags', async () => {
      const result = await real();
      expect(result.code).toBe(1);
      expect(result.err).toContain(`Refusing to import: ${exceptions.length} document(s)`);
      expect(result.err).toContain(`(${listed(byReason)})`);
      expect(result.err).toContain('--decisions');
      expect(result.err).toContain('--leave-out-undecided');
      expect(result.out).not.toContain('Applied');
    });

    it('is refused when only some are decided', async () => {
      const first = exceptions[0] as (typeof exceptions)[number];
      const result = await real(['--decisions', await decisionsFile('some.json', [{ ...first, choice: 'leave_out' }])]);
      expect(result.code).toBe(1);
      expect(result.err).toContain(`Refusing to import: ${exceptions.length - 1} document(s)`);
    });

    it('is not refused for this reason with --leave-out-undecided (it goes on to the database, which is not there)', async () => {
      const result = await real(['--leave-out-undecided']);
      expect(result.err).not.toContain('Refusing to import');
      expect(result.err).toContain('The import stopped');
      expect(result.out).toContain(`Left out without a decision: ${exceptions.length}`);
    });
  });
});
