import { describe, expect, it } from 'vitest';
import { anls, automationAtPrecision, computeMetrics, expectedCalibrationError, FIELD_WEIGHTS, levenshtein, presenceOf, scoreDocument, scoreField, type MetricDocument } from './metrics.js';
import { FIELD_NAMES, predictionFromReceipt, type Prediction } from './schema.js';
import { sampleReceipt } from './testing.js';

describe('edit similarity', () => {
  it('computes the Levenshtein distance', () => {
    expect(levenshtein('kitten', 'sitting')).toBe(3);
    expect(levenshtein('', 'abc')).toBe(3);
    expect(levenshtein('abc', 'abc')).toBe(0);
  });
  it('ANLS: 1 - NL below the threshold, else 0', () => {
    expect(anls('abcd', 'abxd')).toBeCloseTo(0.75); // NL = 1/4
    expect(anls('abcd', 'abxx')).toBe(0); // NL = 1/2 is not below 0.5
    expect(anls('abcd', 'wxyz')).toBe(0);
    expect(anls('', '')).toBe(1);
  });
});

describe('scoreField: null and missing handling', () => {
  it('null truth, nothing predicted: correct', () => {
    expect(scoreField('dueDate', null, undefined).outcome).toBe('correct');
    expect(scoreField('dueDate', null, { value: null }).outcome).toBe('correct');
  });
  it('null truth, a value predicted: wrong', () => {
    expect(scoreField('dueDate', null, { value: '2026-01-01' }).outcome).toBe('wrong');
  });
  it('value truth, no or null prediction: missing', () => {
    expect(scoreField('gross', 100, undefined).outcome).toBe('missing');
    expect(scoreField('gross', 100, { value: null }).outcome).toBe('missing');
  });
  it('value truth, other value: wrong; same after normalisation: correct', () => {
    expect(scoreField('gross', 100, { value: 101 }).outcome).toBe('wrong');
    expect(scoreField('supplierName', 'Probe GmbH', { value: ' probe  gmbh' }).outcome).toBe('correct');
  });
  it('carries the confidence and the ANLS similarity of free-text fields', () => {
    const s = scoreField('supplierName', 'abcd', { value: 'abxd', confidence: 0.7 });
    expect(s.outcome).toBe('wrong');
    expect(s.similarity).toBeCloseTo(0.75);
    expect(s.confidence).toBe(0.7);
    expect(scoreField('gross', 1, { value: 1 }).similarity).toBeNull();
    expect(scoreField('supplierAddress', null, undefined).similarity).toBe(1);
    expect(scoreField('supplierAddress', null, { value: 'x' }).similarity).toBe(0);
    expect(scoreField('supplierAddress', 'x', undefined).similarity).toBe(0);
  });
});

describe('expected calibration error', () => {
  it('is |accuracy - confidence| weighted by bin size', () => {
    // bin [0.9,1.0): conf 0.9, acc 0.5 -> 0.4; bin [0.1,0.2): conf 0.1, acc 0 -> 0.1; each bin holds half the items
    const result = expectedCalibrationError([
      { confidence: 0.9, correct: true },
      { confidence: 0.9, correct: false },
      { confidence: 0.1, correct: false },
      { confidence: 0.1, correct: false },
    ]);
    expect(result.ece).toBeCloseTo(0.5 * 0.4 + 0.5 * 0.1);
    expect(result.bins).toHaveLength(10);
    expect(result.items).toBe(4);
  });
  it('puts confidence 1.0 into the last bin; perfect confidence on correct items is 0', () => {
    expect(expectedCalibrationError([{ confidence: 1, correct: true }]).ece).toBe(0);
    expect(expectedCalibrationError([{ confidence: 1, correct: false }]).ece).toBe(1);
  });
  it('ignores items without confidence', () => {
    expect(expectedCalibrationError([{ confidence: null, correct: false }]).ece).toBeNull();
  });
});

describe('automation rate at fixed precision', () => {
  const items = [
    { confidence: 0.9, correct: true },
    { confidence: 0.8, correct: true },
    { confidence: 0.7, correct: false },
    { confidence: 0.6, correct: true },
  ];
  it('finds the lowest threshold that meets the target', () => {
    expect(automationAtPrecision(items, 0.75)).toMatchObject({ threshold: 0.6, accepted: 4, share: 1, precision: 0.75 });
    expect(automationAtPrecision(items, 1)).toMatchObject({ threshold: 0.8, accepted: 2, share: 0.5, precision: 1 });
    expect(automationAtPrecision(items, 0.8)).toMatchObject({ threshold: 0.8, accepted: 2 });
  });
  it('counts items without confidence in the denominator but never accepts them', () => {
    expect(automationAtPrecision([...items, { confidence: null, correct: true }], 1)).toMatchObject({ accepted: 2, total: 5, share: 0.4 });
  });
  it('treats equal confidences as one group', () => {
    const tied = [
      { confidence: 0.9, correct: true },
      { confidence: 0.9, correct: false },
      { confidence: 0.5, correct: true },
    ];
    expect(automationAtPrecision(tied, 0.6)).toMatchObject({ threshold: 0.5, accepted: 3 });
    expect(automationAtPrecision(tied, 0.9).threshold).toBeNull();
  });
  it('reports zero when no threshold qualifies and uses 99.5 % by default', () => {
    const none = automationAtPrecision([{ confidence: 0.9, correct: false }]);
    expect(none).toMatchObject({ threshold: null, share: 0, accepted: 0, targetPrecision: 0.995 });
  });
  it('accepts everything for 199 correct and one wrong item only at a lower target than 99.5 %', () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ confidence: 0.5, correct: i !== 0 }));
    expect(automationAtPrecision(many).threshold).not.toBeNull(); // 199/200 = 0.995 exactly
    expect(automationAtPrecision(many.slice(0, 100).map((x, i) => ({ ...x, correct: i > 0 }))).threshold).toBeNull(); // 0.99
  });
});

function metricDoc(id: string, tags: string[], prediction: Prediction, truth = sampleReceipt()): MetricDocument {
  return { id, tags, split: 'dev', fields: scoreDocument(truth, prediction), present: presenceOf(truth) };
}

describe('computeMetrics', () => {
  const truth = sampleReceipt();
  const perfect = predictionFromReceipt(truth, 1);
  const wrongGross: Prediction = { fields: { ...perfect.fields, gross: { value: 12001, confidence: 0.9 } } };

  it('weights: one wrong gross (weight 3 of 29)', () => {
    expect(FIELD_NAMES.reduce((sum, name) => sum + FIELD_WEIGHTS[name], 0)).toBe(29);
    const m = computeMetrics([metricDoc('a', [], wrongGross)]);
    expect(m.weightedFieldAccuracy).toBeCloseTo(26 / 29);
    expect(m.fields.gross).toMatchObject({ total: 1, correct: 0, accuracy: 0 });
    expect(m.documentAccuracy).toBe(0);
  });

  it('document accuracy needs supplier, date, gross and tax breakdown; other fields do not matter', () => {
    const noIban: Prediction = { fields: { ...perfect.fields, iban: { value: 'AT00', confidence: 1 } } };
    const wrongBreakdown: Prediction = { fields: { ...perfect.fields, taxBreakdown: { value: [{ rateBp: 2000, base: 10000, tax: 1999 }], confidence: 1 } } };
    const m = computeMetrics([metricDoc('a', [], perfect), metricDoc('b', [], noIban), metricDoc('c', [], wrongBreakdown)]);
    expect(m.documentAccuracy).toBeCloseTo(2 / 3);
    expect(m.taxBreakdownAccuracy).toBeCloseTo(2 / 3);
  });

  it('reports accuracy over present fields separately', () => {
    const noDue = sampleReceipt({ dueDate: null });
    const m = computeMetrics([metricDoc('a', [], predictionFromReceipt(truth, 1)), metricDoc('b', [], { fields: {} }, noDue)]);
    // dueDate: doc a correct; doc b truth null and nothing predicted: correct
    expect(m.fields.dueDate).toMatchObject({ total: 2, correct: 2, presentTotal: 1, presentCorrect: 1 });
    // gross: a correct, b missing
    expect(m.fields.gross).toMatchObject({ accuracy: 0.5, presentAccuracy: 0.5 });
  });

  it('averages ANLS and computes calibration and automation from confidences', () => {
    const slightlyOff: Prediction = { fields: { ...perfect.fields, supplierName: { value: 'Probehandel GmbX', confidence: 1 } } };
    const m = computeMetrics([metricDoc('a', [], perfect), metricDoc('b', [], slightlyOff)]);
    expect(m.anls.supplierName).toBeCloseTo((1 + (1 - 1 / 16)) / 2);
    // 32 fields with confidence 1, one wrong: ECE = |31/32 - 1|
    expect(m.calibration.ece).toBeCloseTo(1 / 32);
    // precision at threshold 1 is 31/32 < 99.5 %: nothing is accepted
    expect(m.automation.fields.threshold).toBeNull();
    expect(m.automation.documents.threshold).toBeNull();
  });

  it('handles an empty set', () => {
    const m = computeMetrics([]);
    expect(m).toMatchObject({ documents: 0, weightedFieldAccuracy: null, documentAccuracy: null });
  });
});

describe('partially labelled truth', () => {
  const truth = sampleReceipt();
  const wrongPrediction = (): Prediction => {
    const p = predictionFromReceipt(truth, 0.9);
    return { fields: { ...p.fields, iban: { value: 'AT000000000000000000', confidence: 0.9 }, dueDate: { value: '2030-01-01', confidence: 0.9 } } };
  };

  it('skips unlabelled pairs: neither correct nor wrong', () => {
    const fields = scoreDocument(truth, wrongPrediction(), ['iban', 'dueDate']);
    expect(fields.iban).toEqual({ outcome: 'unlabelled', confidence: null, similarity: null });
    expect(fields.dueDate.outcome).toBe('unlabelled');
    expect(fields.gross.outcome).toBe('correct');
    expect(scoreDocument(truth, wrongPrediction()).iban.outcome).toBe('wrong'); // labelled: counts as wrong
  });

  it('leaves unlabelled fields out of accuracy, calibration and automation', () => {
    const scored = scoreDocument(truth, wrongPrediction(), ['iban', 'dueDate']);
    const m = computeMetrics([{ id: 'a', tags: [], split: 'dev', fields: scored, present: presenceOf(truth) }]);
    expect(m.fields.iban).toMatchObject({ total: 0, unlabelled: 1, correct: 0, accuracy: null, presentTotal: 0 });
    expect(m.fields.gross).toMatchObject({ total: 1, unlabelled: 0, accuracy: 1 });
    expect(m.weightedFieldAccuracy).toBe(1);
    // 14 labelled fields, all with confidence 0.9 and all correct
    expect(m.calibration.items).toBe(14);
    expect(m.automation.fields.total).toBe(14);
    const unskipped = computeMetrics([{ id: 'a', tags: [], split: 'dev', fields: scoreDocument(truth, wrongPrediction()), present: presenceOf(truth) }]);
    expect(unskipped.fields.iban.accuracy).toBe(0);
    expect(unskipped.calibration.items).toBe(16);
  });

  it('computes document accuracy over labelled booking-critical fields and flags it as partial', () => {
    const wrongGross: Prediction = { fields: { ...predictionFromReceipt(truth, 1).fields, gross: { value: 1, confidence: 1 } } };
    const docs: MetricDocument[] = [
      { id: 'a', tags: [], split: 'dev', fields: scoreDocument(truth, wrongGross, ['gross']), present: presenceOf(truth) }, // wrong field unlabelled: correct
      { id: 'b', tags: [], split: 'dev', fields: scoreDocument(truth, wrongGross), present: presenceOf(truth) }, // wrong
      { id: 'c', tags: [], split: 'dev', fields: scoreDocument(truth, { fields: {} }, ['supplierName', 'issueDate', 'gross', 'taxBreakdown']), present: presenceOf(truth) }, // cannot be judged
    ];
    const m = computeMetrics(docs);
    expect(m.documentAccuracy).toBe(0.5);
    expect(m.documentAccuracyDocuments).toBe(2);
    expect(m.documentAccuracyPartial).toBe(true);
    expect(computeMetrics([docs[1] as MetricDocument]).documentAccuracyPartial).toBe(false);
  });

  it('averages ANLS over labelled documents only', () => {
    const named = sampleReceipt({ supplierName: 'abcd' });
    const docs: MetricDocument[] = [
      { id: 'a', tags: [], split: 'dev', fields: scoreDocument(named, { fields: { supplierName: { value: 'abcd' } } }), present: presenceOf(named) },
      { id: 'b', tags: [], split: 'dev', fields: scoreDocument(named, { fields: { supplierName: { value: 'zzzz' } } }, ['supplierName']), present: presenceOf(named) },
    ];
    expect(computeMetrics(docs).anls.supplierName).toBe(1);
  });
});
