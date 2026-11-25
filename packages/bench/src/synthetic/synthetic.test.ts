import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadDataset } from '../dataset.js';
import { extractTextLines } from '../extractors/pdf-text-baseline.js';
import { ibanIsValid, makeIban, vatIdIsValidU } from './identity.js';
import { manifestOf, planSyntheticSet, truthJson } from './generate.js';
import { arithmeticProblems, mulDivRound } from './money.js';
import { Rng } from './prng.js';
import { renderSpec } from './render.js';

const FIXTURES = join(import.meta.dirname, '..', '..', 'fixtures', 'synthetic');

describe('PRNG', () => {
  it('is deterministic and seed dependent', () => {
    const a = new Rng('x');
    const b = new Rng('x');
    expect(Array.from({ length: 5 }, () => a.int(0, 1000))).toEqual(Array.from({ length: 5 }, () => b.int(0, 1000)));
    expect(new Rng('x').next()).not.toBe(new Rng('y').next());
    const values = Array.from({ length: 1000 }, () => a.next());
    expect(values.every((v) => v >= 0 && v < 1)).toBe(true);
  });
});

describe('identities and arithmetic', () => {
  it('computes IBAN check digits (known example: DE89 3704 0044 0532 0130 00)', () => {
    expect(makeIban('DE', '370400440532013000')).toBe('DE89370400440532013000');
    expect(ibanIsValid('DE89 3704 0044 0532 0130 00')).toBe(true);
    expect(ibanIsValid('DE88370400440532013000')).toBe(false);
  });
  it('computes the VAT ID check digit (known example: ATU13585627)', () => {
    expect(vatIdIsValidU('ATU13585627')).toBe(true);
    expect(vatIdIsValidU('ATU13585628')).toBe(false);
  });
  it('rounds halves away from zero', () => {
    expect(mulDivRound(25, 1, 10)).toBe(3);
    expect(mulDivRound(-25, 1, 10)).toBe(-3);
    expect(mulDivRound(24, 1, 10)).toBe(2);
    expect(mulDivRound(10_001, 2000, 10_000)).toBe(2000); // 2000.2
  });
});

describe('the planned set', () => {
  const plan = planSyntheticSet();

  it('has about 20 documents, ids are unique, roughly 30 % are held out', () => {
    expect(plan).toHaveLength(20);
    expect(new Set(plan.map((d) => d.id)).size).toBe(20);
    expect(plan.filter((d) => d.split === 'heldout')).toHaveLength(6);
  });

  it('covers every family and tag', () => {
    const tags = new Set(plan.flatMap((d) => d.tags));
    for (const tag of ['digital_pdf', 'two_rates', 'foreign_currency', 'reverse_charge', 'multi_page', 'credit_note', 'till_receipt']) expect(tags).toContain(tag);
    expect(new Set(plan.map((d) => d.family))).toEqual(new Set(['plain', 'two_rates', 'subscription', 'till', 'long', 'credit_note', 'de_invoice']));
    expect(plan.find((d) => d.truth.currency === 'USD')).toBeDefined();
  });

  it('is arithmetically consistent, with valid identifiers and 2026 dates', () => {
    for (const doc of plan) {
      const t = doc.truth;
      expect(arithmeticProblems(t), doc.id).toEqual([]);
      if (t.iban !== null) expect(ibanIsValid(t.iban), doc.id).toBe(true);
      if (t.supplierVatId?.startsWith('AT')) expect(vatIdIsValidU(t.supplierVatId), doc.id).toBe(true);
      const dates = [t.issueDate, t.dueDate, t.serviceDate?.from, t.serviceDate?.to].filter((d): d is string => d !== null && d !== undefined);
      for (const d of dates) expect(d.startsWith('2026-'), `${doc.id} ${d}`).toBe(true);
    }
  });

  it('has negative totals on credit notes, 0 % on reverse charge and 19 % on German invoices', () => {
    for (const doc of plan.filter((d) => d.tags.includes('credit_note'))) {
      expect(doc.truth.gross).toBeLessThan(0);
      expect(doc.truth.documentKind).toBe('credit_note');
    }
    for (const doc of plan.filter((d) => d.tags.includes('reverse_charge'))) expect(doc.truth.taxBreakdown.map((t) => t.rateBp)).toEqual([0]);
    expect(plan.find((d) => d.id === 'de-invoice-1')?.truth.taxBreakdown[0]?.rateBp).toBe(1900);
  });

  it('is deterministic: same seed, same plan; other seed, other plan', () => {
    expect(planSyntheticSet().map((d) => d.truth)).toEqual(plan.map((d) => d.truth));
    expect(planSyntheticSet('another-seed').map((d) => d.truth)).not.toEqual(plan.map((d) => d.truth));
  });

  it('matches the committed truth files and manifest', async () => {
    for (const doc of plan) {
      expect(await readFile(join(FIXTURES, 'truth', `${doc.id}.json`), 'utf8'), doc.id).toBe(truthJson(doc.truth));
    }
    expect(JSON.parse(await readFile(join(FIXTURES, 'manifest.json'), 'utf8'))).toEqual(manifestOf(plan));
  });

  it('renders PDFs with a text layer, two pages for the long invoices', async () => {
    for (const doc of plan) {
      const lines = await extractTextLines(await renderSpec(doc.spec));
      const text = lines.join('\n');
      expect(text, doc.id).toContain(doc.truth.supplierName);
      expect(text, doc.id).toContain('Synthetic test document');
      if (doc.tags.includes('multi_page')) expect(text, doc.id).toContain('Seite 2/2');
      else expect(text, doc.id).not.toContain('Seite 2/');
    }
  });
});

describe('the committed fixtures', () => {
  it('load as a valid synthetic data set', async () => {
    const dataset = await loadDataset(FIXTURES);
    expect(dataset.manifest.privacy).toBe('synthetic');
    expect(dataset.documents).toHaveLength(20);
  });
  it('are small and contain only PDFs and JSON', async () => {
    let total = 0;
    for (const sub of ['documents', 'truth', '.']) {
      for (const entry of await readdir(join(FIXTURES, sub), { withFileTypes: true })) {
        if (entry.isDirectory()) continue;
        expect(entry.name).toMatch(/\.(pdf|json)$/);
        total += (await stat(join(FIXTURES, sub, entry.name))).size;
      }
    }
    expect(total).toBeLessThan(2 * 1024 * 1024);
  });
});
