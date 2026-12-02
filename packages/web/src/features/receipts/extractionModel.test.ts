import { describe, expect, it } from 'vitest';
import { LOWERING_REASONS, marksOf, tellingReason, type ModelRun } from './extractionModel';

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
