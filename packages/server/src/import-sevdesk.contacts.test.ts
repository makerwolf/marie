/**
 * The contacts of the sevdesk import on the command line without a database (ADR-0022, section 3, "Contacts"): the check of a VAT
 * number is filled from the country module (the Austrian one here, a toy one in the second part), and nothing of a contact reaches
 * the console or the report.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { austria } from '@marie/country-at';
import { FIXTURE_SECRETS, syntheticExport, writeExport } from '@marie/import-sevdesk/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contactChecksOf } from './import-contact-checks.js';
import { runImportCli, type CliDeps } from './import-sevdesk.js';

describe('the check of a VAT number, filled from the country module', () => {
  const checks = contactChecksOf(austria);

  it('checks a number as the country of its prefix does, and returns the form MARIE stores', () => {
    expect(checks.vatId('atu 5566 7788')).toEqual({ valid: true, normalized: 'ATU55667788' });
    expect(checks.vatId('ATU1234').valid).toBe(false);
    expect(checks.vatId('ATU1234').normalized).toBeUndefined();
    // another country's number is checked against its own prefix, not against the organization's
    expect(checks.vatId('DE123456789')).toEqual({ valid: true, normalized: 'DE123456789' });
    // Greek numbers begin with EL, the country code is GR
    expect(checks.vatId('EL123456789').valid).toBe(true);
    expect(checks.vatId('DE1').valid).toBe(false);
    // without a letter prefix it is checked as the module's own country does
    expect(checks.vatId('12345678').valid).toBe(false);
    expect(checks.vatId('U12345678').valid).toBe(false);
  });
});

describe('the contacts through the command line', () => {
  let work: string;
  let exportDir: string;

  const cli = async (extra: string[], deps: Pick<CliDeps, 'contactChecks'> = {}) => {
    let out = '';
    let err = '';
    const code = await runImportCli(['--export-dir', exportDir, '--until', '2026-01-01', '--closed-through', '2025', '--dry-run', ...extra], {
      env: {},
      out: (text) => (out += text),
      err: (text) => (err += text),
      today: () => '2026-11-26',
      ...deps,
    });
    return { code, out, err };
  };

  beforeAll(async () => {
    work = await mkdtemp(join(tmpdir(), 'marie-contacts-'));
    exportDir = join(work, 'export');
    await writeExport(exportDir, syntheticExport());
  });
  afterAll(async () => {
    await rm(work, { recursive: true, force: true });
  });

  it('a dry run plans the contacts, with the reason codes as counts, and writes nothing', async () => {
    const reportFile = join(work, 'report.json');
    const result = await cli(['--report', reportFile]);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out).toContain('contacts: 5 (planned, nothing is written)');
    for (const line of [
      'contact_name_missing [skipped] contact: 1',
      'contact_person_of_organisation [flagged] contact: 1',
      'contact_country_unresolved [flagged] contact: 5',
      // the Austrian check refuses the short number
      'contact_vat_id_refused [flagged] contact: 1',
      'contact_vat_id_shared [flagged] contact: 2',
      'contact_name_shared [flagged] contact: 2',
    ]) {
      expect(result.out, line).toContain(line);
    }
    const report = JSON.parse(await readFile(reportFile, 'utf8'));
    expect(report.planned.contacts).toBe(5);
    expect(report.mode).toBe('dry_run');
    // nothing of a contact: no name, address, e-mail, phone number, VAT number or customer number
    const visible = result.out + JSON.stringify(report);
    for (const secret of FIXTURE_SECRETS) expect(visible, secret).not.toContain(secret);
  });

  it('the check the command line uses can be replaced: a toy check that refuses every number', async () => {
    const result = await cli([], { contactChecks: { vatId: () => ({ valid: false }) } });
    expect(result.code).toBe(0);
    // 901, 904, 905 and 906 have a number; 902 and 903 have none; no number is left to be shared
    expect(result.out).toContain('contact_vat_id_refused [flagged] contact: 4');
    expect(result.out).not.toContain('contact_vat_id_shared');
  });
});
