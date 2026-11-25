/**
 * Writes three sample U 30 returns and validates them against the official BMF
 * XSD with xmllint. Needs `/usr/bin/xmllint` and the XSD in `.tools/finanzonline/`
 * at the repository root; see docs/spikes/0004-finanzonline-uva-notes.md.
 * Not part of `pnpm check`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deriveU30Lines, estimatePayable, writeU30, type U30Return } from '../src/index.js';

const root = join(import.meta.dirname, '..', '..', '..', '..');
const tools = join(root, '.tools', 'finanzonline');
const xsd = join(tools, 'BMF_ERKLAERUNGS_UEBERMITTLUNG_U30_07_2026.xsd');
if (!existsSync(xsd)) {
  console.error(
    `XSD not found: ${xsd}\nDownload it from https://www.bmf.gv.at/dam/jcr:2e90eb5d-ef76-48a8-922b-dbf62cc2f230/BMF_ERKLAERUNGS_UEBERMITTLUNG_U30_07_2026.xsd`,
  );
  process.exit(2);
}
const xmllint = '/usr/bin/xmllint';
if (!existsSync(xmllint)) {
  console.error(`${xmllint} not found.`);
  process.exit(2);
}

// Made-up tax number, obviously fake, but inside the XSD range 010000010..989999999.
const taxNumber = '123456789';

const samples: Record<string, U30Return> = {
  'monthly-20-10': {
    period: { kind: 'month', year: 2026, month: 9 },
    taxNumber,
    customerInfo: 'MARIE sample monthly',
    lines: deriveU30Lines({
      taxedSupplies: { standard20: 12_500_00, reduced10: 3_000_00 },
      inputTax: 1_800_00,
    }),
  },
  'quarterly-reverse-charge': {
    period: { kind: 'quarter', year: 2026, quarter: 3 },
    taxNumber,
    customerInfo: 'MARIE sample quarterly',
    lines: deriveU30Lines({
      taxedSupplies: { standard20: 8_000_00 },
      reverseChargeReceived: [{ net: 4_000_00, rate: 2000 }],
      inputTax: 600_00,
    }),
  },
  'credit-refund': {
    period: { kind: 'month', year: 2026, month: 10 },
    taxNumber,
    applySurplusToDebts: true,
    lines: deriveU30Lines({
      taxedSupplies: { standard20: 1_000_00 },
      exemptSupplies: { '017': 2_500_00 },
      inputTax: 5_000_00,
    }),
  },
};

const out = join(tools, 'out');
mkdirSync(out, { recursive: true });

let failed = false;
for (const [name, ret] of Object.entries(samples)) {
  const path = join(out, `U30-${name}.xml`);
  const xml = writeU30(ret, { createdAt: { date: '2026-11-25', time: '12:00:00' } });
  writeFileSync(path, xml, 'latin1');
  const estimate = estimatePayable(ret.lines);
  const run = spawnSync(xmllint, ['--schema', xsd, '--noout', path], { encoding: 'utf8' });
  const ok = run.status === 0;
  const output = `${run.stdout}${run.stderr}`;
  failed ||= !ok;
  console.log(`${ok ? 'valid  ' : 'INVALID'} ${name} (estimated 095: ${estimate.payable / 100} EUR)`);
  console.log(output.trim().split('\n').map((l) => `  ${l}`).join('\n'));
}
process.exit(failed ? 1 : 0);
