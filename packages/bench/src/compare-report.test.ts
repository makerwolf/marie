import { describe, expect, it } from 'vitest';
import { formatMix, formatSummaries, mixOf, parsePriceList, summarise } from './compare-report.js';
import type { Outcome } from './metrics.js';
import { BOOKING_CRITICAL_FIELDS, FIELD_NAMES, type FieldName } from './schema.js';
import { performanceOf, type BenchResult, type DocumentResult, type FieldResult } from './run.js';

type Spec = Partial<Record<FieldName, [Outcome, number | null, string[]?]>>;

function doc(id: string, spec: Spec, extra: Partial<DocumentResult> = {}): DocumentResult {
  const fields = Object.fromEntries(
    FIELD_NAMES.map((name) => {
      const [outcome, confidence, reasons] = spec[name] ?? (['unlabelled', null] as [Outcome, null]);
      const f: FieldResult = { outcome, confidence, similarity: null, ...(reasons === undefined ? {} : { reasons }) };
      return [name, f];
    }),
  ) as Record<FieldName, FieldResult>;
  return { id, tags: [], split: 'dev', durationMs: 1000, failed: false, documentCorrect: null, fields, ...extra };
}

function result(documents: DocumentResult[], id = 'x'): BenchResult {
  const performance = performanceOf(documents);
  return {
    schemaVersion: 1,
    dataset: { name: 's', version: '1', privacy: 'private', labelStatus: 'verified', labels: 'original', verified: { count: 0, total: documents.length } },
    extractor: { id, version: '1', location: 'cloud' },
    date: 'd',
    split: 'all',
    metrics: {} as never,
    ...(performance === undefined ? {} : { performance }),
    documents,
  };
}

const critical = (confidence: number | null, outcome: Outcome = 'correct'): Spec => Object.fromEntries(BOOKING_CRITICAL_FIELDS.map((n) => [n, [outcome, confidence]])) as Spec;

describe('summarise', () => {
  it('counts right, wrong and missing per field, skips unlabelled, and reads reasons and failures', () => {
    const r = result([
      doc('a', { gross: ['correct', 0.95, ['readers_agree']], issueDate: ['wrong', 0.95, ['readers_differ']], supplierName: ['missing', null] }),
      doc('b', { gross: ['wrong', 0.5, ['read_by_rules']], issueDate: ['correct', 0.6, ['readers_agree', 'recognised_once']] }, { failed: true, durationMs: 3000 }),
      doc('c', { gross: ['correct', 0.99, []] }, { durationMs: 2000 }),
    ]);
    const s = summarise(r, { name: 'f.json' });
    expect(s.documents).toBe(3);
    expect(s.failed).toBe(1);
    expect(s.fields.gross).toEqual({ right: 2, wrong: 1, missing: 0, total: 3 });
    expect(s.fields.issueDate).toEqual({ right: 1, wrong: 1, missing: 0, total: 2 });
    expect(s.fields.supplierName).toEqual({ right: 0, wrong: 0, missing: 1, total: 1 });
    expect(s.fields.iban.total).toBe(0);
    expect(s.reasons).toEqual({ pairs: 4, counts: { readers_agree: 2, readers_differ: 1, read_by_rules: 1 } });
    // confidence >= 0.9: gross a (right), issueDate a (wrong), gross c (right)
    expect(s.highConfidence).toEqual({ threshold: 0.9, fields: 3, wrong: 1 });
    expect(s.seconds).toEqual({ median: 2, p90: 3 });
    expect(s.tokens).toBeNull();
    expect(s.cost).toBeNull();
  });

  it('adds up tokens per document and prices them with cached prompt tokens at their own price', () => {
    const usage = (p: number, c: number, o: number, r: number | null = null) => ({ usage: { promptTokens: p, cachedTokens: c, completionTokens: o, reasoningTokens: r } });
    const r = result([doc('a', {}, usage(1_000_000, 500_000, 100_000, 20_000)), doc('b', {}, usage(1_000_000, 0, 100_000)), doc('c', {})]);
    const s = summarise(r, { name: 'f', prices: { input: 0.1, cached: 0.025, output: 0.4 } });
    expect(s.tokens).toEqual({ documents: 2, prompt: 2_000_000, cached: 500_000, completion: 200_000, reasoning: 20_000 });
    // (1.5 M uncached * 0.1) + (0.5 M * 0.025) + (0.2 M * 0.4) = 0.15 + 0.0125 + 0.08
    expect(s.cost?.total).toBeCloseTo(0.2425, 10);
    expect(s.cost?.perDocument).toBeCloseTo(0.12125, 10);
    const text = formatSummaries([s]);
    expect(text).toContain('tokens per document (2 documents): prompt 1 000 000 (cached 250 000), completion 100 000 (reasoning 10 000)');
    expect(text).toContain('cost: 0.2425 EUR in all');
    expect(text).toContain('gross');
  });

  it('prints n/a for shares without documents', () => {
    expect(formatSummaries([summarise(result([]), { name: 'empty' })])).toContain('time: n/a');
  });
});

describe('prices', () => {
  it('want one number per file', () => {
    expect(parsePriceList('0.1, 0.055', 2, '--price-in')).toEqual([0.1, 0.055]);
    expect(parsePriceList(undefined, 2, '--price-in')).toBeUndefined();
    expect(() => parsePriceList('0.1', 2, '--price-in')).toThrow(/one non-negative number per result file/);
    expect(() => parsePriceList('a,b', 2, '--price-in')).toThrow();
  });
});

describe('local first, external when unsure', () => {
  const local = result([
    doc('sure-right', { ...critical(0.95), iban: ['correct', 0.9] }),
    doc('sure-wrong', { ...critical(0.95, 'wrong') }),
    doc('unsure', { ...critical(0.95), gross: ['wrong', 0.4] }),
    doc('no-confidence', { ...critical(0.95), issueDate: ['missing', null] }),
    doc('failed', {}, { failed: true }),
    doc('only-local', { ...critical(0.5) }),
  ]);
  const external = result([
    doc('sure-right', { ...critical(0.9), iban: ['wrong', 0.9] }),
    doc('sure-wrong', { ...critical(0.9) }),
    doc('unsure', { ...critical(0.9) }),
    doc('no-confidence', { ...critical(0.9) }),
    doc('failed', { ...critical(0.9) }),
  ]);

  it('sends a document out when a labelled booking-critical field is below the target, has no confidence, or the reading failed', () => {
    const mix = mixOf(local, external, 0.9);
    expect(mix.documents).toBe(5); // paired by id
    expect(mix.leaving).toBe(3); // unsure, no-confidence, failed
    expect(mix.fields.gross.local).toEqual({ right: 2, wrong: 2, missing: 0, total: 4 });
    expect(mix.fields.gross.external).toEqual({ right: 5, wrong: 0, missing: 0, total: 5 });
    // sure-right and sure-wrong stay local (right, wrong), the other three take the external reading (right)
    expect(mix.fields.gross.mix).toEqual({ right: 4, wrong: 1, missing: 0, total: 5 });
    // the iban of the document that stays is the local one
    expect(mix.fields.iban.mix).toEqual({ right: 1, wrong: 0, missing: 0, total: 1 });
    const text = formatMix(mix);
    expect(text).toContain('would leave the network: 3 (60.0 %)');
    expect(text).toContain('booking-critical fields right: local');
  });

  it('sends fewer documents out with a lower target, and sends everything with a target of 1', () => {
    expect(mixOf(local, external, 0.5).leaving).toBe(3); // the gross at 0.4, the missing confidence and the failure
    expect(mixOf(local, external, 1).leaving).toBe(5);
  });

  it('does not let an unlabelled booking-critical field make a document unsure', () => {
    const a = result([doc('d', { gross: ['correct', 0.95] })]);
    expect(mixOf(a, a, 0.9).leaving).toBe(0);
  });
});
