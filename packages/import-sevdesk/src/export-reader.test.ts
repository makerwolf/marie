import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkFileBytes, inspectFiles, loadExport, readVoucherFile } from './export-reader.js';
import { planFromDirectory } from './index.js';
import { syntheticExport, writeExport } from './testing.js';

describe('reading an export directory', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'marie-export-reader-'));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('reads the files the export script writes, as {total, objects} or as a plain list', async () => {
    await writeExport(directory, syntheticExport());
    await writeFile(join(directory, 'checkAccounts.json'), JSON.stringify([{ id: '1' }]));
    const data = await loadExport(directory);
    expect(data.missing).toEqual([]);
    expect(data.unreadable).toEqual([]);
    expect(data.rows.checkAccounts).toEqual([{ id: '1' }]);
    expect(data.rows.vouchers.length).toBeGreaterThan(10);
    expect(data.voucherFiles.get('5001')).toBe('voucher-5001.pdf');
    expect(data.voucherFiles.get('5002')).toBe('voucher-5002.png');
  });

  it('reports missing and unreadable resources and a missing files folder, and never throws', async () => {
    await writeFile(join(directory, 'vouchers.json'), '{ not json');
    await writeFile(join(directory, 'invoices.json'), JSON.stringify({ objects: 'nope' }));
    await writeFile(join(directory, 'voucherPositions.json'), JSON.stringify({ total: 0, objects: [] }));
    const data = await loadExport(directory);
    expect(data.unreadable).toEqual(['vouchers', 'invoices']);
    expect(data.missing).toContain('transactionLog');
    expect(data.missing).not.toContain('voucherPositions');
    expect(data.voucherFiles.size).toBe(0);
    const plan = await planFromDirectory(directory, { cutover: '2026-01-01', closedThroughYear: 2025, today: '2026-11-26' });
    expect(plan.receipts).toEqual([]);
    expect(plan.blockingResources).toContain('vouchers');
    expect(plan.blockingResources).toContain('transactionLog');
  });

  it('decides the type of a file from its bytes, not from its name, and applies the size limit', async () => {
    await mkdir(join(directory, 'files'));
    await writeFile(join(directory, 'files', 'voucher-1.pdf'), '<html>not a pdf</html>');
    await writeFile(join(directory, 'files', 'voucher-2.png'), '%PDF-1.7 renamed');
    await writeFile(join(directory, 'files', 'voucher-3.pdf'), '');
    await writeFile(join(directory, 'files', 'voucher-4.pdf'), '%PDF-1.7 ' + 'x'.repeat(100));
    await writeFile(join(directory, 'files', 'notes.txt'), 'ignored');
    const data = await loadExport(directory);
    expect([...data.voucherFiles.keys()].sort()).toEqual(['1', '2', '3', '4']);
    const checks = await inspectFiles(directory, data.voucherFiles, 50);
    expect(checks.get('1')).toEqual({ ok: false, reason: 'file_type_unsupported' });
    expect(checks.get('2')).toMatchObject({ ok: true, mimeType: 'application/pdf' });
    expect(checks.get('3')).toEqual({ ok: false, reason: 'file_empty' });
    expect(checks.get('4')).toEqual({ ok: false, reason: 'file_too_large' });
    expect(checkFileBytes(new TextEncoder().encode('%PDF-1.7 ok'), 50)).toMatchObject({ ok: true, size: 11 });
    expect(Buffer.from(await readVoucherFile(directory, 'voucher-2.png')).toString()).toBe('%PDF-1.7 renamed');
  });

  it('does not follow a symlink out of the export directory', async () => {
    await writeExport(directory, syntheticExport());
    const outside = await mkdtemp(join(tmpdir(), 'marie-export-outside-'));
    try {
      await writeFile(join(outside, 'secret.json'), JSON.stringify([{ id: 'x' }]));
      await writeFile(join(outside, 'secret.pdf'), '%PDF-1.4 secret');
      await rm(join(directory, 'checkAccounts.json'), { force: true });
      await symlink(join(outside, 'secret.json'), join(directory, 'checkAccounts.json'));
      await symlink(join(outside, 'secret.pdf'), join(directory, 'files', 'voucher-9999.pdf'));
      const data = await loadExport(directory);
      expect(data.unreadable).toContain('checkAccounts');
      expect(data.rows.checkAccounts).toEqual([]);
      const checks = await inspectFiles(directory, new Map([['9999', 'voucher-9999.pdf']]), 1_000_000);
      expect(checks.get('9999')).toEqual({ ok: false, reason: 'file_unreadable' });
      await expect(readVoucherFile(directory, 'voucher-9999.pdf')).rejects.toThrow('export_file_is_symlink');
      // a symlinked files folder leads outside as well
      await rm(join(directory, 'files'), { recursive: true });
      await symlink(outside, join(directory, 'files'));
      await expect(readVoucherFile(directory, 'secret.pdf')).rejects.toThrow('export_file_outside_directory');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});
