import { describe, expect, it } from 'vitest';
import { PredictionSchema, type Prediction } from '../schema.js';
import { mergeReadings } from './merge.js';

type F = { value: unknown; confidence?: number; reasons?: string[] };
const f = (value: unknown, confidence: number, ...reasons: string[]): F => ({ value, confidence, reasons });
const p = (fields: Record<string, F>): Prediction => ({ fields }) as unknown as Prediction;
const merged = (rules: Record<string, F>, model: Record<string, F>): Record<string, F | undefined> => mergeReadings(p(rules), p(model)).fields as Record<string, F | undefined>;

describe('mergeReadings: one field at a time', () => {
  const grounded = ['grounded', 'role_confirmed'];

  it('both read the same value: the rules\' spelling, agree, at least 0.9', () => {
    const out = merged({ documentNumber: f('RE-2026/77', 0.8, ...grounded) }, { documentNumber: f('re 2026 77', 0.6, 'grounded') });
    expect(out['documentNumber']).toEqual({ value: 'RE-2026/77', confidence: 0.9, reasons: [...grounded, 'readers_agree'] });
  });
  it('agree keeps the higher of the two when it is above 0.9', () => {
    expect(merged({ issueDate: f('2026-03-10', 0.95, 'grounded') }, { issueDate: f('2026-03-10', 0.97, 'grounded') })['issueDate']?.confidence).toBe(0.97);
  });
  it('different values: the rules\' value, differ, the rules\' confidence', () => {
    const out = merged({ issueDate: f('2026-03-10', 0.95, ...grounded) }, { issueDate: f('2026-03-11', 0.97, 'grounded') });
    expect(out['issueDate']).toEqual({ value: '2026-03-10', confidence: 0.95, reasons: [...grounded, 'readers_differ'] });
  });
  it('only the rules: their value, read_by_rules (also when the model says null)', () => {
    expect(merged({ supplierVatId: f('ATU12345678', 0.95, ...grounded) }, {})['supplierVatId']).toEqual({ value: 'ATU12345678', confidence: 0.95, reasons: [...grounded, 'read_by_rules'] });
    expect(merged({ supplierVatId: f('ATU12345678', 0.95, ...grounded) }, { supplierVatId: { value: null, confidence: 0.1, reasons: ['value_absent'] } })['supplierVatId']?.reasons).toContain('read_by_rules');
  });
  it('only the model: its field unchanged', () => {
    const own = f('DE811234567', 0.9, 'grounded', 'format_ok');
    expect(merged({}, { supplierVatId: own })['supplierVatId']).toEqual(own);
  });
  it('normalises number, VAT id, IBAN and reference to letters and digits in upper case; dates, currency and kind are exact', () => {
    const out = merged(
      {
        supplierVatId: f('ATU 1234 5678', 0.95, 'grounded'),
        iban: f('AT61 1904 3002 3457 3201', 0.95, 'grounded'),
        paymentReference: f('RE 77', 0.95, 'grounded'),
        currency: f('EUR', 0.9, 'grounded'),
        documentKind: f('invoice', 0.8, 'kind_keyword'),
      },
      {
        supplierVatId: f('atu12345678', 0.9, 'grounded'),
        iban: f('AT611904300234573201', 0.9, 'grounded'),
        paymentReference: f('re-77', 0.9, 'grounded'),
        currency: f('eur', 0.9, 'grounded'),
        documentKind: f('till_receipt', 0.8, 'kind_keyword'),
      },
    );
    expect(out['supplierVatId']?.reasons).toContain('readers_agree');
    expect(out['iban']?.reasons).toContain('readers_agree');
    expect(out['paymentReference']?.reasons).toContain('readers_agree');
    expect(out['currency']?.reasons).toContain('readers_differ');
    expect(out['documentKind']?.reasons).toContain('readers_differ');
    expect(out['documentKind']?.value).toBe('invoice');
  });
  it('compares a service period by its two dates', () => {
    const out = merged({ serviceDate: f({ from: '2026-01-01', to: '2026-01-31' }, 0.95, 'grounded') }, { serviceDate: f({ to: '2026-01-31', from: '2026-01-01' }, 0.9, 'grounded') });
    expect(out['serviceDate']?.reasons).toContain('readers_agree');
  });
  it('never takes the rules\' guess of the supplier\'s name; the model\'s name stays', () => {
    const rules = { supplierName: f('Guess GmbH', 0.6, 'grounded', 'role_unknown') };
    expect(merged(rules, {})['supplierName']).toBeUndefined();
    const own = f('Muster Handels GmbH', 0.9, 'grounded');
    expect(merged(rules, { supplierName: own })['supplierName']).toEqual(own);
  });
  it('takes the tax note from either, the rules\' first, and what only the model knows', () => {
    expect(merged({}, { taxNote: f('intra_community_supply', 0.5, 'grounded') })['taxNote']?.value).toBe('intra_community_supply');
    expect(merged({ taxNote: f('intra_community_supply', 1, 'grounded') }, {})['taxNote']?.confidence).toBe(1);
    const out = merged({}, { subject: f('Diesel', 0.5), supplierAddress: f('Weg 1', 0.5) });
    expect(out['subject']?.value).toBe('Diesel');
    expect(out['supplierAddress']?.value).toBe('Weg 1');
  });
  it('gives a prediction the schema accepts', () => {
    const out = mergeReadings(
      p({ gross: f(11000, 0.95, 'grounded'), documentNumber: f('A1', 0.95, 'grounded') }),
      p({ gross: f(11000, 0.97, 'grounded'), net: f(10000, 0.97, 'grounded'), documentNumber: f('A2', 0.9, 'grounded') }),
    );
    expect(() => PredictionSchema.parse(out)).not.toThrow();
  });
});

describe('mergeReadings: the amounts are one block', () => {
  const adds = ['grounded', 'arithmetic_ok', 'role_confirmed'];
  const rulesBreakdown = {
    net: f(10000, 0.95, ...adds),
    tax: f(2000, 0.95, ...adds),
    gross: f(12000, 0.95, ...adds),
    taxBreakdown: f([{ rateBp: 2000, base: 10000, tax: 2000 }], 0.95, ...adds),
  };
  const modelSame = {
    net: f(10000, 0.97, 'grounded', 'arithmetic_ok'),
    tax: f(2000, 0.97, 'grounded', 'arithmetic_ok'),
    gross: f(12000, 0.97, 'grounded', 'arithmetic_ok'),
    taxBreakdown: f([{ rateBp: 2000, base: 10000, tax: 2000, subject: 'Beratung' }], 0.97, 'grounded', 'arithmetic_ok'),
  };

  it('rules with a breakdown and a model that agrees: the rules\' block, every amount agree, the subject carried', () => {
    const out = merged(rulesBreakdown, modelSame);
    for (const name of ['net', 'tax', 'gross', 'taxBreakdown']) expect(out[name]?.reasons).toContain('readers_agree');
    expect(out['gross']?.confidence).toBe(0.97);
    expect(out['taxBreakdown']?.value).toEqual([{ rateBp: 2000, base: 10000, tax: 2000, subject: 'Beratung' }]);
  });
  it('rules with a breakdown against a different model: the rules\' block, differ per amount, the breakdown too', () => {
    const out = merged(rulesBreakdown, {
      net: f(10000, 0.9, 'grounded'),
      tax: f(1000, 0.9, 'grounded'),
      gross: f(11000, 0.9, 'grounded'),
      taxBreakdown: f([{ rateBp: 1000, base: 10000, tax: 1000 }], 0.9, 'grounded'),
    });
    expect(out['net']?.reasons).toContain('readers_agree');
    expect(out['tax']).toMatchObject({ value: 2000, confidence: 0.95 });
    expect(out['tax']?.reasons).toContain('readers_differ');
    expect(out['gross']?.value).toBe(12000);
    expect(out['gross']?.reasons).toContain('readers_differ');
    expect(out['taxBreakdown']?.reasons).toContain('readers_differ');
    expect((out['taxBreakdown']?.value as { rateBp: number }[])[0]?.rateBp).toBe(2000);
  });
  it('rules with a breakdown, model without amounts: read_by_rules everywhere', () => {
    const out = merged(rulesBreakdown, {});
    for (const name of ['net', 'tax', 'gross', 'taxBreakdown']) expect(out[name]?.reasons).toContain('read_by_rules');
  });
  it('compares a breakdown as a set: another order and another subject agree', () => {
    const rules = {
      ...rulesBreakdown,
      taxBreakdown: f([{ rateBp: 2000, base: 10000, tax: 2000 }, { rateBp: 1000, base: 5000, tax: 500 }], 0.95, ...adds),
    };
    const model = {
      taxBreakdown: f([{ rateBp: 1000, base: 5000, tax: 500, subject: 'Buch' }, { rateBp: 2000, base: 10000, tax: 2000, subject: 'Beratung' }], 0.9, 'grounded'),
    };
    const out = merged(rules, model);
    expect(out['taxBreakdown']?.reasons).toContain('readers_agree');
    expect(out['taxBreakdown']?.value).toEqual([
      { rateBp: 2000, base: 10000, tax: 2000, subject: 'Beratung' },
      { rateBp: 1000, base: 5000, tax: 500, subject: 'Buch' },
    ]);
  });
  it('rules with a gross only and an equal model gross: the model\'s whole block, its gross agree', () => {
    const out = merged({ gross: f(12000, 0.7, 'grounded', 'role_confirmed') }, modelSame);
    expect(out['net']).toEqual(modelSame.net);
    expect(out['taxBreakdown']).toEqual(modelSame.taxBreakdown);
    expect(out['gross']).toEqual({ value: 12000, confidence: 0.97, reasons: ['grounded', 'arithmetic_ok', 'readers_agree'] });
  });
  it('rules with a gross only and a different model gross: the rules\' gross alone, differ, none of the model\'s amounts', () => {
    const out = merged({ gross: f(12000, 0.7, 'grounded', 'role_confirmed') }, { ...modelSame, gross: f(11000, 0.97, 'grounded') });
    expect(out['gross']).toEqual({ value: 12000, confidence: 0.7, reasons: ['grounded', 'role_confirmed', 'readers_differ'] });
    expect(out['net']).toBeUndefined();
    expect(out['tax']).toBeUndefined();
    expect(out['taxBreakdown']).toBeUndefined();
  });
  it('rules with a gross only and a model without gross: the rules\' gross alone, read_by_rules, no model amounts', () => {
    const out = merged({ gross: f(12000, 0.7, 'grounded', 'role_confirmed') }, { net: f(10000, 0.9, 'grounded'), taxBreakdown: f([{ rateBp: 2000, base: 10000, tax: 2000 }], 0.9, 'grounded') });
    expect(out['gross']?.reasons).toContain('read_by_rules');
    expect(out['net']).toBeUndefined();
    expect(out['taxBreakdown']).toBeUndefined();
  });
  it('rules without amounts: the model\'s block unchanged', () => {
    expect(merged({ documentNumber: f('A1', 0.95, 'grounded') }, modelSame)).toMatchObject(modelSame);
  });
  it('an empty breakdown of the model counts as none', () => {
    const out = merged(rulesBreakdown, { taxBreakdown: f([], 0.2, 'tax_summary_expected') });
    expect(out['taxBreakdown']?.reasons).toContain('read_by_rules');
  });

  describe('sign', () => {
    const negative = (value: number): number => -value;
    const inferredReasons = [...adds, 'sign_inferred'];
    const rulesCredit = {
      net: f(negative(10000), 0.5, ...inferredReasons),
      tax: f(negative(2000), 0.5, ...inferredReasons),
      gross: f(negative(12000), 0.5, ...inferredReasons),
      taxBreakdown: f([{ rateBp: 2000, base: negative(10000), tax: negative(2000) }], 0.5, ...inferredReasons),
    };
    it('compares absolute values when a side has sign_inferred, and keeps the rules\' confidence', () => {
      const out = merged(rulesCredit, modelSame);
      expect(out['gross']).toMatchObject({ value: -12000, confidence: 0.5 });
      expect(out['gross']?.reasons).toContain('readers_agree');
      expect(out['taxBreakdown']?.reasons).toContain('readers_agree');
      expect(out['net']?.confidence).toBe(0.5);
    });
    it('does the same when the model has the sign_inferred', () => {
      const out = merged({ ...rulesBreakdown, gross: f(-12000, 0.95, ...adds) }, { gross: f(12000, 0.5, 'grounded', 'sign_inferred') });
      expect(out['gross']?.reasons).toContain('readers_agree');
      expect(out['gross']?.confidence).toBe(0.95);
    });
    it('without sign_inferred, a different sign differs', () => {
      expect(merged({ ...rulesBreakdown, gross: f(-12000, 0.95, ...adds) }, { gross: f(12000, 0.9, 'grounded') })['gross']?.reasons).toContain('readers_differ');
    });
    it('takes the model\'s kind with differ when the amounts come from the model and exactly one kind is a credit note', () => {
      const out = merged({ documentKind: f('invoice', 0.8, 'kind_keyword') }, { ...modelSame, documentKind: f('credit_note', 0.8, 'kind_keyword') });
      expect(out['documentKind']).toEqual({ value: 'credit_note', confidence: 0.8, reasons: ['kind_keyword', 'readers_differ'] });
      const reverse = merged({ documentKind: f('credit_note', 0.8, 'kind_keyword') }, { ...modelSame, documentKind: f('invoice', 0.8, 'kind_keyword') });
      expect(reverse['documentKind']?.value).toBe('invoice');
      expect(reverse['documentKind']?.reasons).toContain('readers_differ');
    });
    it('keeps the rules\' kind when the amounts are the rules\'', () => {
      const out = merged({ ...rulesBreakdown, documentKind: f('invoice', 0.8, 'kind_keyword') }, { documentKind: f('credit_note', 0.8, 'kind_keyword') });
      expect(out['documentKind']).toMatchObject({ value: 'invoice' });
      expect(out['documentKind']?.reasons).toContain('readers_differ');
    });
    it('keeps the word of a credit note that the rules found, whatever the kinds are', () => {
      const creditWord = f(true, 0.8, 'kind_keyword');
      expect(merged({ creditWord, documentKind: f('invoice', 0.8, 'kind_keyword') }, { ...modelSame, documentKind: f('invoice', 0.8, 'kind_keyword') })['creditWord']).toEqual(creditWord);
      expect(merged({}, modelSame)).not.toHaveProperty('creditWord');
    });
    it('two kinds that are neither a credit note differ in the ordinary way, with the rules\' value', () => {
      const out = merged({ documentKind: f('invoice', 0.8, 'kind_keyword') }, { ...modelSame, documentKind: f('till_receipt', 0.8, 'kind_keyword') });
      expect(out['documentKind']?.value).toBe('invoice');
    });
  });

  describe('what was bought', () => {
    const rules = (rows: { rateBp: number; base: number; tax: number }[]) => ({ taxBreakdown: f(rows, 0.95, ...adds) });
    const model = (rows: { rateBp: number; base: number; tax: number; subject?: string }[], subject?: string) => ({
      taxBreakdown: f(rows, 0.9, 'grounded'),
      ...(subject === undefined ? {} : { subject: f(subject, 0.5) }),
    });
    const subjects = (out: Record<string, F | undefined>): (string | undefined)[] => (out['taxBreakdown']?.value as { subject?: string }[]).map((row) => row.subject);

    it('carries a subject to the row of the same rate when one row on each side has it', () => {
      const out = merged(
        rules([{ rateBp: 2000, base: 1000, tax: 200 }, { rateBp: 1000, base: 500, tax: 50 }]),
        model([{ rateBp: 1000, base: 400, tax: 40, subject: 'Buch' }, { rateBp: 2000, base: 900, tax: 180, subject: 'Beratung' }]),
      );
      expect(subjects(out)).toEqual(['Beratung', 'Buch']);
    });
    it('carries it whatever the rate when each side has exactly one row', () => {
      expect(subjects(merged(rules([{ rateBp: 2000, base: 1000, tax: 200 }]), model([{ rateBp: 1000, base: 1000, tax: 100, subject: 'Buch' }])))).toEqual(['Buch']);
    });
    it('uses the document subject of the model for a single row of the rules without another match', () => {
      expect(subjects(merged(rules([{ rateBp: 2000, base: 1000, tax: 200 }]), model([{ rateBp: 1000, base: 700, tax: 70 }, { rateBp: 700, base: 300, tax: 21 }], 'Diesel')))).toEqual(['Diesel']);
    });
    it('carries nothing where the rates are not unique on a side', () => {
      const out = merged(
        rules([{ rateBp: 2000, base: 600, tax: 120 }, { rateBp: 2000, base: 400, tax: 80 }]),
        model([{ rateBp: 2000, base: 1000, tax: 200, subject: 'Beratung' }], 'Diesel'),
      );
      expect(subjects(out)).toEqual([undefined, undefined]);
    });
    it('keeps the document subject of the model', () => {
      expect(merged(rules([{ rateBp: 2000, base: 1000, tax: 200 }]), model([], 'Diesel'))['subject']?.value).toBe('Diesel');
    });
  });

  describe('negative and uncertainty signals are never inflated to supported (H-3)', () => {
    it('does not boost a lone gross agreement when the model failed arithmetic', () => {
      const out = merged(
        { gross: f(12000, 0.7, 'grounded', 'role_confirmed') },
        {
          net: f(10000, 0.3, 'grounded', 'arithmetic_failed'),
          tax: f(1000, 0.3, 'grounded', 'arithmetic_failed'),
          gross: f(12000, 0.3, 'grounded', 'arithmetic_failed'),
        },
      );
      expect(out['gross']?.value).toBe(12000);
      expect(out['gross']?.confidence).toBe(0.3);
      expect(out['gross']?.reasons).toContain('arithmetic_failed');
      expect(out['gross']?.reasons).toContain('readers_agree');
    });

    it('keeps sign_inferred and caps confidence when lone gross agrees only by absolute value and signs differ', () => {
      const out = merged(
        { gross: f(-12000, 0.5, 'grounded', 'role_confirmed', 'sign_inferred') },
        modelSame,
      );
      expect(out['gross']?.value).toBe(12000);
      expect(out['gross']?.confidence).toBeLessThanOrEqual(0.5);
      expect(out['gross']?.reasons).toContain('sign_inferred');
    });

    it('carries date_order_broken, kind_sign_mismatch and format_invalid from the model and never boosts confidence', () => {
      const out = merged(
        {
          issueDate: f('2026-03-15', 0.95, 'grounded', 'role_confirmed'),
          dueDate: f('2026-03-10', 0.95, 'grounded', 'role_confirmed'),
          documentKind: f('invoice', 0.8, 'kind_keyword'),
          iban: f('AT611904300234573201', 0.95, 'grounded', 'role_confirmed'),
        },
        {
          issueDate: f('2026-03-15', 0.3, 'grounded', 'date_order_broken'),
          dueDate: f('2026-03-10', 0.3, 'grounded', 'date_order_broken'),
          documentKind: f('invoice', 0.3, 'kind_keyword', 'kind_sign_mismatch'),
          iban: f('AT611904300234573201', 0.1, 'grounded', 'format_invalid'),
        },
      );
      expect(out['issueDate']).toMatchObject({ value: '2026-03-15', confidence: 0.3 });
      expect(out['issueDate']?.reasons).toContain('date_order_broken');
      expect(out['dueDate']).toMatchObject({ value: '2026-03-10', confidence: 0.3 });
      expect(out['dueDate']?.reasons).toContain('date_order_broken');
      expect(out['documentKind']).toMatchObject({ value: 'invoice', confidence: 0.3 });
      expect(out['documentKind']?.reasons).toContain('kind_sign_mismatch');
      expect(out['iban']).toMatchObject({ value: 'AT611904300234573201', confidence: 0.1 });
      expect(out['iban']?.reasons).toContain('format_invalid');
    });

    it('does not boost an unlabelled single date when both readers have role_unknown', () => {
      const out = merged(
        { issueDate: f('2026-03-15', 0.6, 'grounded', 'role_unknown') },
        { issueDate: f('2026-03-15', 0.6, 'grounded', 'role_unknown') },
      );
      expect(out['issueDate']).toEqual({ value: '2026-03-15', confidence: 0.6, reasons: ['grounded', 'role_unknown', 'readers_agree'] });
    });
  });
});

describe('mergeReadings: the rules over recognised text (ADR-0060 slice 4)', () => {
  const recognised = ['ocr_grounded', 'role_confirmed', 'recognised_once'];

  it('a value capped at 0.8 that the model confirms reaches the level supported (0.9)', () => {
    const out = merged({ issueDate: f('2026-03-10', 0.8, ...recognised), gross: f(450, 0.7, 'ocr_grounded', 'only_on_document', 'recognised_once') }, { issueDate: f('2026-03-10', 0.6, 'ocr_grounded'), gross: f(450, 0.6, 'ocr_grounded') });
    expect(out['issueDate']).toEqual({ value: '2026-03-10', confidence: 0.9, reasons: [...recognised, 'readers_agree'] });
    expect(out['gross']?.confidence).toBe(0.9);
    expect(out['gross']?.reasons).toContain('readers_agree');
  });
  it('a value the model contradicts keeps the capped confidence', () => {
    expect(merged({ issueDate: f('2026-03-10', 0.8, ...recognised) }, { issueDate: f('2026-03-11', 0.9, 'ocr_grounded') })['issueDate']).toEqual({ value: '2026-03-10', confidence: 0.8, reasons: [...recognised, 'readers_differ'] });
  });
});
