/**
 * The choice per year on the command line of the sevdesk import (ADR-0022, section 1), without a database: the option is
 * required and checked, and the dry run says what each year is imported as.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syntheticExport, writeExport } from '@marie/import-sevdesk/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseArguments, runImportCli, UsageError } from './import-sevdesk.js';

describe('--closed-through and --until', () => {
  let work: string;
  let exportDir: string;

  beforeAll(async () => {
    work = await mkdtemp(join(tmpdir(), 'marie-years-'));
    exportDir = join(work, 'export');
    await writeExport(exportDir, syntheticExport());
  });
  afterAll(async () => {
    await rm(work, { recursive: true, force: true });
  });

  const cli = async (args: string[]) => {
    let out = '';
    let err = '';
    const code = await runImportCli(['--export-dir', exportDir, '--dry-run', ...args], { env: {}, out: (text) => (out += text), err: (text) => (err += text), today: () => '2026-11-26' });
    return { code, out, err };
  };
  const parse = (...args: string[]) => parseArguments(['--export-dir', exportDir, ...args], {});

  it('stops without --closed-through, with usage exit code 2 and the reason', async () => {
    const result = await cli(['--until', '2026-01-01']);
    expect(result.code).toBe(2);
    expect(result.err).toContain('--closed-through is required');
    expect(result.err).toContain('can never be opened again');
    expect(result.out).not.toContain('Import from');
  });

  it('takes a year or none, and nothing else', () => {
    expect(parse('--until', '2026-01-01', '--closed-through', '2025')).toMatchObject({ until: '2026-01-01', closedThrough: 2025 });
    expect(parse('--until', '2026-01-01', '--closed-through', 'none')).toMatchObject({ closedThrough: null });
    for (const bad of ['25', '2025-12', 'None', '', 'all', '1999', '2025.0']) {
      expect(() => parse('--until', '2026-01-01', '--closed-through', bad), bad).toThrow(UsageError);
    }
  });

  it('refuses a closed year whose 31 December is not before --until', async () => {
    for (const [until, year] of [['2026-01-01', '2026'], ['2026-07-01', '2026'], ['2026-12-31', '2026'], ['2025-06-01', '2026']] as const) {
      expect(() => parse('--until', until, '--closed-through', year), `${until} ${year}`).toThrow(/31 December/);
      expect((await cli(['--until', until, '--closed-through', year])).code, `${until} ${year}`).toBe(2);
    }
    expect(() => parse('--until', '2027-01-01', '--closed-through', '2026')).not.toThrow();
    expect(() => parse('--until', '2026-12-31', '--closed-through', '2025')).not.toThrow();
  });

  it('takes any calendar date for --until, and refuses what is not one', () => {
    expect(parse('--until', '2026-07-01', '--closed-through', '2025').until).toBe('2026-07-01');
    for (const bad of ['2026-02-30', '2026-7-1', '26-01-01', 'today', '2026-13-01']) {
      expect(() => parse('--until', bad, '--closed-through', 'none'), bad).toThrow(/calendar date/);
    }
  });

  it('prints the mode next to each year, and that a closed year can never be opened again', async () => {
    const result = await cli(['--until', '2026-01-01', '--closed-through', '2024', '--report', join(work, 'report.json')]);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out).toContain('closed through: 2024');
    expect(result.out).toMatch(/^ {4}2023 closed: /m);
    expect(result.out).toMatch(/^ {4}2024 closed: /m);
    expect(result.out).toMatch(/^ {4}2025 open \(not imported yet\): 0 receipts \(0 with a file\), 0 entries; left for later: \d+ documents, \d+ payments$/m);
    expect(result.out).toContain('A year imported as closed can never be opened again.');
    expect(result.out).toContain('years to close: 2023, 2024');
    const report = JSON.parse(await readFile(join(work, 'report.json'), 'utf8'));
    expect(report.closedThroughYear).toBe(2024);
    expect(report.planned.years.map((year: { year: number; mode: string }) => [year.year, year.mode])).toEqual([[2023, 'closed'], [2024, 'closed'], [2025, 'open']]);
  });

  it('says none when no year is closed, and lists every year as open', async () => {
    const result = await cli(['--until', '2026-01-01', '--closed-through', 'none']);
    expect(result.code).toBe(0);
    expect(result.out).toContain('closed through: none');
    expect(result.out).toContain('years to close: none');
    expect(result.out).not.toMatch(/ closed: /);
    expect(result.out).toMatch(/^ {4}2023 open \(not imported yet\)/m);
  });

  it('is the former result for 2026-01-01 and 2025: every year closed, nothing open', async () => {
    const result = await cli(['--until', '2026-01-01', '--closed-through', '2025']);
    expect(result.out).toContain('years to close: 2023, 2024, 2025');
    expect(result.out).not.toContain('open (not imported yet)');
    expect(result.out).toContain('receipts: 12 (8 with a file)');
  });

  it('a mid-year --until makes the year it lies in an open year', async () => {
    const result = await cli(['--until', '2026-06-30', '--closed-through', '2025']);
    expect(result.code).toBe(0);
    expect(result.out).toMatch(/^ {4}2026 open \(not imported yet\)/m);
  });
});
