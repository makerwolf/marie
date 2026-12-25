import { describe, expect, it } from 'vitest';
import { fieldsToLookAt, readFromRecognisedText, historyAgreementOf, LOWERING_REASONS, lineMarksOf, marksOf, marksToLookAt, statedTotalsOf, tellingReason, type FieldName, type LineState, type ModelRun } from './extractionModel';

const run = (fields: ModelRun['fields'], outcome: ModelRun['outcome'] = 'applied'): ModelRun => ({ method: 'model', outcome, provider: 'ollama', model: 'm', modelDigest: null, providerHost: null, tokens: null, pipelineVersion: 'p', durationMs: 1, problems: [], fileIds: [], fields, createdAt: '' });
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
    expect(marksOf({ method: 'structured', syntax: 'cii', specification: null, container: 'xml', problems: [], fileIds: [], createdAt: '' }, () => true)).toEqual({});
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
  lineCategories: true,
  lineTaxCodes: true,
};

describe('the count of the note and the marks of the page', () => {
  it('count one mark per field name, walking every name', () => {
    for (const name of (Object.keys(ALL_FIELDS) as FieldName[]).filter((name) => name !== 'lineCategories' && name !== 'lineTaxCodes')) {
      const one = run([f(name, 'check', ['no_text_layer'])]);
      expect(Object.keys(marksOf(one, () => true))).toEqual([name.endsWith('Total') ? 'totals' : name]);
      expect(fieldsToLookAt(one)).toBe(1);
    }
  });

  it('count the same for all fields together, and leave out quiet and changed fields', () => {
    const names = (Object.keys(ALL_FIELDS) as FieldName[]).filter((name) => name !== 'lineCategories' && name !== 'lineTaxCodes');
    const all = run(names.map((name) => f(name, 'check')));
    // the three totals are one thing to look at
    expect(fieldsToLookAt(all)).toBe(names.length - 2);
    expect(fieldsToLookAt(all)).toBe(marksToLookAt(marksOf(all, () => true)));
    expect(fieldsToLookAt(run([f('supplierName', 'supported'), f('issueDate', 'doubt', [], false), f('dueDate', 'doubt')]))).toBe(1);
  });

  it('merges the totals into one mark: the worst level of those still held, with their reasons, each once', () => {
    const mixed = run([f('netTotal', 'supported'), f('taxTotal', 'check', ['arithmetic_failed']), f('grossTotal', 'doubt', ['arithmetic_failed'])]);
    expect(marksOf(mixed, () => true).totals).toEqual({ level: 'doubt', reason: 'arithmetic_failed', reasons: ['arithmetic_failed'] });
    expect(marksOf(run([f('taxTotal', 'doubt', [], false), f('grossTotal', 'supported')]), () => true).totals).toEqual({ level: 'supported', reason: undefined, reasons: [] });
  });

  it('says what is read for the first real run: seven things to look at, none of them quiet', () => {
    const names: FieldName[] = ['kind', 'supplierName', 'documentNumber', 'currency', 'issueDate', 'servicePeriod', 'netTotal', 'grossTotal'];
    expect(fieldsToLookAt(run(names.map((name) => f(name, 'check', ['no_text_layer']))))).toBe(7);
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
    expect(statedTotalsOf(receipt(structured, [line], [100, 20, 120]))).toEqual({ net: 100, tax: 20, gross: 120 });
    expect(statedTotalsOf(receipt(structured, [line], [100, 25, 125]))).toEqual({ net: 100, tax: 25, gross: 125 });
    expect(statedTotalsOf(receipt(structured, [], [100, 20, 120]))).toEqual({ net: 100, tax: 20, gross: 120 });
  });
});

describe('the marks of the lines (ADR-0057 section 6)', () => {
  const held = (name: 'lineCategories' | 'lineTaxCodes', entries: { position: number; reason: string }[]): ModelRun['fields'][number] => ({ ...f(name, 'check'), confidence: null, unchanged: entries.length > 0, held: entries });
  const content = (positions: number[]) => held('lineCategories', positions.map((position) => ({ position, reason: 'assigned_from_subject' })));
  const state = (change: Partial<LineState> = {}): LineState => ({ untouched: () => true, historyAgrees: () => false, ...change });

  it('marks a category from the content on each line that holds it, and the note counts each', () => {
    const one = run([content([1, 2])]);
    expect([...lineMarksOf(one).entries()]).toEqual([[1, { account: 'content' }], [2, { account: 'content' }]]);
    expect(marksOf(one, () => true).lineCategories).toEqual({ level: 'check', reason: undefined, source: 'content', lines: 2 });
    expect(fieldsToLookAt(one)).toBe(2);
  });

  it('lets the quiet history mark stand where the history proposes the same category, and counts only the rest', () => {
    const one = run([content([1, 2])]);
    const agrees = state({ historyAgrees: (position) => position === 1 });
    expect(lineMarksOf(one, agrees).get(1)).toEqual({ account: 'history' });
    expect(lineMarksOf(one, agrees).get(2)).toEqual({ account: 'content' });
    expect(fieldsToLookAt(one, agrees)).toBe(1);
    // all lines agree: no content mark and nothing to count
    const all = state({ historyAgrees: () => true });
    expect(marksOf(one, () => true, all).lineCategories).toBeUndefined();
    expect(fieldsToLookAt(one, all)).toBe(0);
  });

  it('marks a category the run took from the supplier history quietly, also after a reload (no live proposal needed)', () => {
    const one = run([held('lineCategories', [{ position: 1, reason: 'from_history' }, { position: 2, reason: 'assigned_from_subject' }])]);
    expect(lineMarksOf(one).get(1)).toEqual({ account: 'history' });
    expect(lineMarksOf(one).get(2)).toEqual({ account: 'content' });
    expect(fieldsToLookAt(one)).toBe(1);
  });

  it('takes the mark away from a line the person changed, and keeps the others', () => {
    const one = run([content([1, 2])]);
    const changed = state({ untouched: (position) => position !== 1 });
    expect([...lineMarksOf(one, changed).keys()]).toEqual([2]);
    expect(fieldsToLookAt(one, changed)).toBe(1);
  });

  it('marks a tax code from the default of the category (counted) and one from the history (quiet, not counted)', () => {
    const one = run([content([1, 2]), held('lineTaxCodes', [{ position: 1, reason: 'category_default' }, { position: 2, reason: 'from_history' }])]);
    expect(lineMarksOf(one).get(1)).toEqual({ account: 'content', code: 'category' });
    expect(lineMarksOf(one).get(2)).toEqual({ account: 'content', code: 'history' });
    const marks = marksOf(one, () => true);
    expect(marks.lineTaxCodes).toEqual({ level: 'check', reason: undefined, source: 'category', lines: 1 });
    expect(marksToLookAt(marks)).toBe(3); // two categories, one code from the category
    expect(fieldsToLookAt(one)).toBe(3);
  });

  it('marks no tax code on a line whose category the person changed', () => {
    const one = run([content([1]), held('lineTaxCodes', [{ position: 1, reason: 'category_default' }])]);
    const changed = state({ untouched: (_position, field) => field !== 'lineCategories' });
    expect(lineMarksOf(one, changed).size).toBe(0);
    expect(fieldsToLookAt(one, changed)).toBe(0);
  });

  it('marks the code for a supplier outside the EU with a source of its own', () => {
    const noted = run([held('lineTaxCodes', [{ position: 1, reason: 'from_foreign_supplier' }])]);
    expect(lineMarksOf(noted).get(1)).toEqual({ code: 'foreign' });
    expect(marksOf(noted, () => true).lineTaxCodes).toEqual({ level: 'check', reason: undefined, source: 'foreign', lines: 1 });
  });

  it('marks the code of a document that shows no tax with a source of its own', () => {
    const noted = run([held('lineTaxCodes', [{ position: 1, reason: 'no_tax_shown' }])]);
    expect(lineMarksOf(noted).get(1)).toEqual({ code: 'noTax' });
    expect(marksOf(noted, () => true).lineTaxCodes).toEqual({ level: 'check', reason: undefined, source: 'noTax', lines: 1 });
  });

  it('marks a code from a note on the document by itself: without a category, after the person chose one, until the code changes', () => {
    const noted = run([held('lineTaxCodes', [{ position: 1, reason: 'from_document_note' }])]);
    expect(lineMarksOf(noted).get(1)).toEqual({ code: 'document' });
    const marks = marksOf(noted, () => true);
    expect(marks.lineTaxCodes).toEqual({ level: 'check', reason: undefined, source: 'document', lines: 1 });
    expect(marks.lineCategories).toBeUndefined();
    expect(fieldsToLookAt(noted)).toBe(1);
    // the person picks a category: the category is theirs, the code mark stays
    const picked = state({ untouched: (_position, field) => field !== 'lineCategories' });
    expect(lineMarksOf(noted, picked).get(1)).toEqual({ code: 'document' });
    // with a category from the content next to it, both stand
    const both = run([content([1]), held('lineTaxCodes', [{ position: 1, reason: 'from_document_note' }])]);
    expect(lineMarksOf(both).get(1)).toEqual({ account: 'content', code: 'document' });
    expect(lineMarksOf(both, picked).get(1)).toEqual({ code: 'document' });
    // the person changes the code: the mark is gone
    expect(lineMarksOf(noted, state({ untouched: (_position, field) => field !== 'lineTaxCodes' })).size).toBe(0);
  });

  it('has no marks for a run that was not applied or when nothing is held', () => {
    expect(lineMarksOf(run([content([1])], 'not_applied')).size).toBe(0);
    expect(lineMarksOf(run([content([])])).size).toBe(0);
    expect(lineMarksOf(null).size).toBe(0);
  });

  it('finds the lines whose stored category the history proposes too', () => {
    const lines = [{ position: 1, accountId: 'a' }, { position: 2, accountId: 'b' }, { position: 3, accountId: null }];
    const proposals = { lines: [{ position: 1, accountId: 'a' }, { position: 2, accountId: 'c' }, { position: 3, accountId: 'a' }] };
    expect([...historyAgreementOf(lines, proposals)]).toEqual([1]);
    expect(historyAgreementOf(lines, undefined).size).toBe(0);
  });
});

describe('text recognised from a photo or scan (ADR-0060 slice 4)', () => {
  it('says that a value was read once from the picture, after the more telling reasons', () => {
    expect(tellingReason({ level: 'check', reasons: ['ocr_grounded', 'role_confirmed', 'recognised_once'] }, { noTextLayerSaidOnce: false })).toBe('recognised_once');
    expect(tellingReason({ level: 'check', reasons: ['ocr_grounded', 'only_on_document', 'recognised_once'] }, { noTextLayerSaidOnce: false })).toBe('recognised_once');
    expect(tellingReason({ level: 'check', reasons: ['recognised_once', 'role_unknown'] }, { noTextLayerSaidOnce: false })).toBe('role_unknown');
    expect(tellingReason({ level: 'check', reasons: ['kind_word_in_text'] }, { noTextLayerSaidOnce: false })).toBe('kind_word_in_text');
    expect(tellingReason({ level: 'supported', reasons: ['grounded', 'matched_text_layer'] }, { noTextLayerSaidOnce: false })).toBe('matched_text_layer');
    expect(tellingReason({ level: 'check', reasons: ['recognised_once', 'sign_inferred'] }, { noTextLayerSaidOnce: false })).toBe('sign_inferred');
    // quiet once the model confirmed it
    expect(tellingReason({ level: 'supported', reasons: ['recognised_once', 'readers_agree'] }, { noTextLayerSaidOnce: false })).toBeUndefined();
  });

  it('puts a sentence on readers_differ that is true for a photo', () => {
    const marks = marksOf(run([f('issueDate', 'check', ['ocr_grounded', 'recognised_once', 'readers_differ']), f('currency', 'check', ['grounded', 'readers_differ'])]), () => true);
    expect(marks.issueDate?.reason).toBe('readers_differ_scan');
    expect(marks.currency?.reason).toBe('readers_differ');
  });

  it('tells a run over recognised text by the reasons of its fields', () => {
    expect(readFromRecognisedText(run([f('grossTotal', 'check', ['ocr_grounded', 'recognised_once'])]))).toBe(true);
    expect(readFromRecognisedText(run([f('grossTotal', 'check', ['grounded', 'role_confirmed'])]))).toBe(false);
    expect(readFromRecognisedText(run([f('grossTotal', 'check', ['ocr_not_found'])]))).toBe(false);
  });
});
