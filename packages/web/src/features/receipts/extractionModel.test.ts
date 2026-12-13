import { describe, expect, it } from 'vitest';
import { fieldsToLookAt, LOWERING_REASONS, marksOf, marksToLookAt, statedTotalsOf, tellingReason, type FieldName, type ModelRun } from './extractionModel';

const run = (fields: ModelRun['fields'], outcome: ModelRun['outcome'] = 'applied'): ModelRun => ({ method: 'model', outcome, provider: 'ollama', model: 'm', modelDigest: null, pipelineVersion: 'p', durationMs: 1, problems: [], fields, createdAt: '' });
const f = (name: ModelRun['fields'][number]['name'], level: ModelRun['fields'][number]['level'], reasons: string[] = [], unchanged = true): ModelRun['fields'][number] => ({ name, confidence: 0.4, level, reasons, unchanged });

describe('tellingReason', () => {
  it('is quiet for a supported value', () => {
    expect(tellingReason({ level: 'supported', reasons: ['not_grounded'] }, { noTextLayerSaidOnce: false })).toBeUndefined();
  });

  it('takes the first reason of the fixed order, whatever the order of the codes', () => {
    expect(tellingReason({ level: 'doubt', reasons: ['role_conflict', 'not_grounded', 'arithmetic_failed'] }, { noTextLayerSaidOnce: false })).toBe('arithmetic_failed');
    expect(tellingReason({ level: 'check', reasons: ['grounded', 'role_unknown', 'role_conflict'] }, { noTextLayerSaidOnce: false })).toBe('role_conflict');
  });

  it('says that nothing confirmed a value without a known reason, and nothing for the one reason the note says once', () => {
    expect(tellingReason({ level: 'check', reasons: ['grounded'] }, { noTextLayerSaidOnce: false })).toBe('unconfirmed');
    expect(tellingReason({ level: 'check', reasons: [] }, { noTextLayerSaidOnce: false })).toBe('unconfirmed');
    expect(tellingReason({ level: 'check', reasons: ['no_text_layer'] }, { noTextLayerSaidOnce: false })).toBe('no_text_layer');
    expect(tellingReason({ level: 'check', reasons: ['no_text_layer'] }, { noTextLayerSaidOnce: true })).toBeUndefined();
  });

  it('knows every reason in the list once', () => {
    expect(new Set(LOWERING_REASONS).size).toBe(LOWERING_REASONS.length);
  });
});

describe('marksOf', () => {
  it('marks the fields that are unchanged on the server and untouched in the form', () => {
    const marks = marksOf(run([f('supplierName', 'supported'), f('issueDate', 'check', ['role_unknown']), f('dueDate', 'doubt', [], false), f('grossTotal', 'doubt')]), (name) => name !== 'grossTotal');
    expect(Object.keys(marks).sort()).toEqual(['issueDate', 'supplierName']);
    expect(marks.issueDate).toEqual({ level: 'check', reason: 'role_unknown' });
    expect(marks.supplierName).toEqual({ level: 'supported', reason: undefined });
  });

  it('gives nothing for no run, a structured run, or a run that was not applied or failed', () => {
    expect(marksOf(null, () => true)).toEqual({});
    expect(marksOf({ method: 'structured', syntax: 'cii', specification: null, container: 'xml', problems: [], createdAt: '' }, () => true)).toEqual({});
    expect(marksOf(run([f('supplierName', 'check')], 'not_applied'), () => true)).toEqual({});
    expect(marksOf(run([], 'failed'), () => true)).toEqual({});
  });
});

const ALL_FIELDS: Record<FieldName, true> = {
  kind: true,
  supplierName: true,
  supplierVatId: true,
  documentNumber: true,
  issueDate: true,
  servicePeriod: true,
  dueDate: true,
  currency: true,
  netTotal: true,
  taxTotal: true,
  grossTotal: true,
  iban: true,
  paymentReference: true,
  lines: true,
};

describe('the count of the note and the marks of the page', () => {
  it('count one mark per field name, walking every name', () => {
    for (const name of Object.keys(ALL_FIELDS) as FieldName[]) {
      const one = run([f(name, 'check', ['no_text_layer'])]);
      expect(Object.keys(marksOf(one, () => true))).toEqual([name]);
      expect(fieldsToLookAt(one)).toBe(1);
    }
  });

  it('count the same for all fields together, and leave out quiet and changed fields', () => {
    const all = run((Object.keys(ALL_FIELDS) as FieldName[]).map((name) => f(name, 'check')));
    expect(fieldsToLookAt(all)).toBe(Object.keys(ALL_FIELDS).length);
    expect(fieldsToLookAt(all)).toBe(marksToLookAt(marksOf(all, () => true)));
    expect(fieldsToLookAt(run([f('supplierName', 'supported'), f('issueDate', 'doubt', [], false), f('dueDate', 'doubt')]))).toBe(1);
  });

  it('says what is read for the first real run: eight fields, none of them quiet', () => {
    const names: FieldName[] = ['kind', 'supplierName', 'documentNumber', 'currency', 'issueDate', 'servicePeriod', 'netTotal', 'grossTotal'];
    expect(fieldsToLookAt(run(names.map((name) => f(name, 'check', ['no_text_layer']))))).toBe(8);
  });
});

describe('statedTotalsOf', () => {
  const line = { net: 100, tax: 20 };
  const receipt = (extraction: unknown, lines: { net: number; tax: number }[], totals: [number | null, number | null, number | null]) =>
    ({ extraction, lines, netTotal: totals[0], taxTotal: totals[1], grossTotal: totals[2] }) as unknown as Parameters<typeof statedTotalsOf>[0];

  it('takes the totals of a model run that are among its unchanged fields', () => {
    const extraction = run([f('netTotal', 'check'), f('grossTotal', 'check'), f('taxTotal', 'check', [], false)]);
    expect(statedTotalsOf(receipt(extraction, [], [100, 20, 120]))).toEqual({ net: 100, gross: 120 });
    expect(statedTotalsOf(receipt(run([f('supplierName', 'check')]), [], [100, 20, 120]))).toBeNull();
    expect(statedTotalsOf(receipt(run([f('netTotal', 'check')], 'not_applied'), [], [100, null, null]))).toBeNull();
    expect(statedTotalsOf(receipt(null, [], [100, 20, 120]))).toBeNull();
  });

  it('takes the totals of a structured run only when they stand without lines or differ from them', () => {
    const structured = { method: 'structured', syntax: 'cii', specification: null, container: 'xml', problems: [], createdAt: '' };
    expect(statedTotalsOf(receipt(structured, [line], [100, 20, 120]))).toBeNull();
    expect(statedTotalsOf(receipt(structured, [line], [100, 25, 125]))).toEqual({ tax: 25, gross: 125 });
    expect(statedTotalsOf(receipt(structured, [], [100, 20, 120]))).toEqual({ net: 100, tax: 20, gross: 120 });
  });
});
