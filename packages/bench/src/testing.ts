import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReceiptSchema, type Receipt } from './schema.js';

/** A small, invented receipt for unit tests. */
export function sampleReceipt(overrides: Partial<Receipt> = {}): Receipt {
  return ReceiptSchema.parse({
    supplierName: 'Probehandel GmbH',
    supplierVatId: 'ATU12345675',
    supplierAddress: 'Testgasse 1, 1000 Musterhausen',
    documentNumber: 'RE-2026-0001',
    issueDate: '2026-03-15',
    serviceDate: null,
    dueDate: '2026-04-14',
    currency: 'EUR',
    net: 10000,
    tax: 2000,
    gross: 12000,
    taxBreakdown: [{ rateBp: 2000, base: 10000, tax: 2000 }],
    iban: 'AT611904300234573201',
    paymentReference: '1234567890',
    documentKind: 'invoice',
    lines: [{ description: 'Beratung', amount: 10000, rateBp: 2000, basis: 'net' }],
    ...overrides,
  });
}

/** Writes a one-document data set into a temporary directory and returns its path. */
export async function makeDataset(
  privacy: 'synthetic' | 'private',
  options: { skipFile?: boolean; manifest?: Record<string, unknown>; truth?: unknown } = {},
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bench-test-'));
  await mkdir(join(dir, 'documents'));
  await mkdir(join(dir, 'truth'));
  if (options.skipFile !== true) await writeFile(join(dir, 'documents', 'a.pdf'), 'not really a pdf');
  await writeFile(join(dir, 'truth', 'a.json'), JSON.stringify(options.truth ?? sampleReceipt()));
  const manifest = {
    name: 'test-set',
    version: '1',
    privacy,
    documents: [
      { id: 'a', file: 'documents/a.pdf', truth: 'truth/a.json', tags: ['digital_pdf'], split: 'dev' },
    ],
    ...options.manifest,
  };
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
  return dir;
}
