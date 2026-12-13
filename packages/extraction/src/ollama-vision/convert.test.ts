import { describe, expect, it } from 'vitest';
import { PredictionSchema } from '../schema.js';
import { withConfidence } from './confidence.js';
import { convert, subjectOf } from './convert.js';
import { IntermediateSchema, INTERMEDIATE_JSON_SCHEMA, type Intermediate } from './spec.js';

const BASE: Intermediate = {
  documentKind: 'till_receipt',
  supplierName: 'Tankstelle Muster',
  supplierAddress: '',
  supplierVatId: '',
  documentNumber: '',
  issueDate: '15.03.2026',
  dueDate: '',
  serviceDateFrom: '',
  serviceDateTo: '',
  currency: 'EUR',
  netTotal: '100,00',
  taxTotal: '20,00',
  grossTotal: '120,00',
  taxLines: [{ rate: '20 %', base: '100,00', tax: '20,00', subject: ' Diesel ' }],
  iban: '',
  paymentReference: '',
  subject: 'Tanken',
};

describe('the subject (ADR-0057 section 3)', () => {
  it('is read per row of the tax breakdown and for the document', () => {
    const converted = convert(BASE);
    expect(converted.values.taxBreakdown).toEqual([{ rateBp: 2000, base: 10_000, tax: 2000, subject: 'Diesel' }]);
    expect(converted.values.subject).toBe('Tanken');
  });

  it('is absent where the document does not say, and the prediction stays valid', () => {
    const converted = convert({ ...BASE, taxLines: [{ rate: '20 %', base: '100,00', tax: '20,00', subject: '' }], subject: '  ' });
    expect(converted.values.taxBreakdown).toEqual([{ rateBp: 2000, base: 10_000, tax: 2000 }]);
    expect(converted.values.subject).toBeNull();
    const prediction = PredictionSchema.parse(withConfidence(converted, null));
    expect(prediction.fields.subject).toBeUndefined();
    expect(prediction.fields.taxBreakdown?.value?.[0]).not.toHaveProperty('subject');
  });

  it('puts the subject into the prediction without a confidence, and keeps it on a credit note turned negative', () => {
    const prediction = PredictionSchema.parse(withConfidence(convert(BASE), null));
    expect(prediction.fields.subject).toEqual({ value: 'Tanken' });
    expect(prediction.fields.taxBreakdown?.value?.[0]?.subject).toBe('Diesel');
    const credit = convert({ ...BASE, documentKind: 'credit_note' });
    expect(credit.values.taxBreakdown?.[0]).toMatchObject({ base: -10_000, subject: 'Diesel' });
  });

  it('is cut to 80 characters, at a word where one is near, with whitespace folded', () => {
    expect(subjectOf('Hosting\n  Dezember')).toBe('Hosting Dezember');
    const long = `${'Druckerpapier '.repeat(10)}A4`;
    const cut = subjectOf(long);
    expect(cut?.length).toBeLessThanOrEqual(80);
    expect(cut?.endsWith('Druckerpapier')).toBe(true);
    expect(subjectOf('x'.repeat(200))).toHaveLength(80);
    expect(subjectOf(undefined)).toBeNull();
  });

  it('is optional in what the model answers (an answer without it is still read) and required in the grammar', () => {
    const { subject: _top, ...withoutTop } = BASE;
    const answer = { ...withoutTop, taxLines: [{ rate: '20 %', base: '100,00', tax: '20,00' }] };
    expect(IntermediateSchema.safeParse(answer).success).toBe(true);
    expect(INTERMEDIATE_JSON_SCHEMA.required).toContain('subject');
    expect(INTERMEDIATE_JSON_SCHEMA.properties.taxLines.items.required).toContain('subject');
    // the subject comes after the amounts in a row, so it cannot disturb them
    expect(Object.keys(INTERMEDIATE_JSON_SCHEMA.properties.taxLines.items.properties)).toEqual(['rate', 'base', 'tax', 'subject']);
  });
});
