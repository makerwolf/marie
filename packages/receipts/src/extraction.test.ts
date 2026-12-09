import { describe, expect, it } from 'vitest';
import { fieldLevel, fieldUnchanged, proposeFromPrediction, type ModelPrediction } from './extraction.js';
import type { ReceiptDetail } from './repository.js';

const full: ModelPrediction = {
  fields: {
    documentKind: { value: 'invoice', confidence: 0.9, reasons: ['kind_keyword'] },
    supplierName: { value: ' Papier GmbH ', confidence: 0.95, reasons: ['grounded', 'role_confirmed'] },
    supplierVatId: { value: 'ATU12345678', confidence: 0.97, reasons: ['grounded'] },
    documentNumber: { value: 'RE-77', confidence: 0.4, reasons: ['not_grounded'] },
    issueDate: { value: '2026-07-10', confidence: 0.95 },
    serviceDate: { value: { from: '2026-07-01', to: '2026-07-15' }, confidence: 0.6 },
    dueDate: { value: null },
    currency: { value: 'EUR', confidence: 0.99 },
    net: { value: 100_00, confidence: 0.9, reasons: ['arithmetic_ok'] },
    tax: { value: 20_00, confidence: 0.9, reasons: ['arithmetic_ok'] },
    gross: { value: 120_00, confidence: 0.9, reasons: ['arithmetic_ok'] },
    taxBreakdown: { value: [{ rateBp: 2000, base: 100_00, tax: 20_00 }], confidence: 0.9, reasons: ['grounded', 'arithmetic_ok'] },
    iban: { value: 'AT611904300234573201', confidence: 0.9 },
    paymentReference: { value: 'RE-77', confidence: 0.5 },
  },
};

describe('proposeFromPrediction', () => {
  it('turns the fields into a patch, lines and one stored field per proposed value', () => {
    const proposal = proposeFromPrediction(full, 'invoice');
    expect(proposal.patch).toEqual({
      kind: 'invoice',
      supplierName: 'Papier GmbH',
      supplierVatId: 'ATU12345678',
      documentNumber: 'RE-77',
      issueDate: '2026-07-10',
      serviceDateFrom: '2026-07-01',
      serviceDateTo: '2026-07-15',
      currency: 'EUR',
      netTotal: 100_00,
      taxTotal: 20_00,
      grossTotal: 120_00,
      paymentHints: { iban: 'AT611904300234573201', reference: 'RE-77' },
    });
    expect(proposal.lines).toEqual([{ description: '20 %', accountId: null, taxCodeKey: null, net: 100_00, tax: 20_00, asset: null }]);
    expect(proposal.fields.map((field) => field.name)).toEqual([
      'kind', 'supplierName', 'supplierVatId', 'documentNumber', 'issueDate', 'servicePeriod', 'currency', 'netTotal', 'taxTotal', 'grossTotal', 'iban', 'paymentReference', 'lines',
    ]);
    expect(proposal.fields.find((field) => field.name === 'documentNumber')).toMatchObject({ value: 'RE-77', confidence: 0.4, reasons: ['not_grounded'] });
    expect(proposal.problems).toEqual([]);
  });

  it('leaves out a value the extractor did not give and keeps a low one', () => {
    const proposal = proposeFromPrediction({ fields: { supplierName: { value: 'X', confidence: 0.1, reasons: ['not_grounded'] }, issueDate: { value: null }, currency: { value: 'EURO' } } }, 'till_receipt');
    expect(proposal.patch).toEqual({ supplierName: 'X' });
    expect(proposal.kind).toBe('till_receipt');
    expect(proposal.fields).toHaveLength(1);
  });

  it('never gives an income receipt a kind its direction does not offer (ADR-0045)', () => {
    const asked = (documentKind: 'invoice' | 'credit_note' | 'till_receipt' | 'other', direction: 'income' | 'expense') =>
      proposeFromPrediction({ fields: { documentKind: { value: documentKind } } }, 'other', direction);
    expect(asked('credit_note', 'income')).toMatchObject({ kind: 'other', patch: { kind: 'other' } });
    expect(asked('invoice', 'income')).toMatchObject({ kind: 'other' });
    expect(asked('other', 'income')).toMatchObject({ kind: 'other' });
    expect(asked('credit_note', 'expense')).toMatchObject({ kind: 'credit_note', patch: { kind: 'credit_note' } });
    // no kind from the run: the receipt keeps its own (self_billing is never proposed, never removed)
    expect(proposeFromPrediction({ fields: {} }, 'self_billing', 'income').kind).toBe('self_billing');
  });

  it('takes no lines when the arithmetic of the breakdown did not pass, and says so', () => {
    for (const reasons of [['grounded'], ['arithmetic_failed'], ['arithmetic_ok', 'arithmetic_failed']]) {
      const proposal = proposeFromPrediction({ fields: { net: { value: 100_00 }, taxBreakdown: { value: [{ rateBp: 2000, base: 100_00, tax: 20_00 }], confidence: 0.3, reasons } } }, 'invoice');
      expect(proposal.lines).toEqual([]);
      expect(proposal.problems.map((problem) => problem.code)).toEqual(['lines_not_taken']);
      expect(proposal.fields.map((field) => field.name)).toEqual(['netTotal']);
    }
  });

  it('says when nothing was found', () => {
    const proposal = proposeFromPrediction({ fields: {} }, 'invoice');
    expect(proposal.patch).toEqual({});
    expect(proposal.problems.map((problem) => problem.code)).toEqual(['lines_not_taken', 'nothing_found']);
  });

  it('turns the negative amounts of a credit note into the positive amounts credited', () => {
    const proposal = proposeFromPrediction(
      {
        fields: {
          documentKind: { value: 'credit_note' },
          net: { value: -100_00 },
          tax: { value: -20_00 },
          gross: { value: -120_00 },
          taxBreakdown: { value: [{ rateBp: 2000, base: -100_00, tax: -20_00 }], reasons: ['arithmetic_ok'] },
        },
      },
      'invoice',
    );
    expect(proposal.kind).toBe('credit_note');
    expect(proposal.patch).toMatchObject({ kind: 'credit_note', netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00 });
    expect(proposal.lines[0]).toMatchObject({ net: 100_00, tax: 20_00 });
  });

  it('skips a zero row and names a reduced rate', () => {
    const proposal = proposeFromPrediction(
      { fields: { taxBreakdown: { value: [{ rateBp: 0, base: 0, tax: 0 }, { rateBp: 1050, base: 10_00, tax: 1_05 }], reasons: ['arithmetic_ok'] } } },
      'invoice',
    );
    expect(proposal.lines.map((line) => line.description)).toEqual(['10.5 %']);
  });

  it('cuts a text to what the receipt allows', () => {
    const proposal = proposeFromPrediction({ fields: { supplierName: { value: 'x'.repeat(500) }, paymentReference: { value: 'r'.repeat(300) } } }, 'invoice');
    expect(proposal.patch.supplierName).toHaveLength(300);
    expect(proposal.patch.paymentHints?.reference).toHaveLength(140);
  });
});

describe('fieldLevel', () => {
  it('takes the kind with its word in the text as supported, although its rule value stays under the threshold', () => {
    expect(fieldLevel(0.8, ['kind_keyword'])).toBe('supported');
    expect(fieldLevel(0.5, ['kind_no_keyword'])).toBe('check');
    expect(fieldLevel(0.5, ['no_text_layer'])).toBe('check');
    expect(fieldLevel(0.3, ['kind_keyword', 'kind_sign_mismatch'])).toBe('doubt');
  });

  it('is supported from 0.90, check below, doubt under 0.50', () => {
    expect(fieldLevel(0.9, [])).toBe('supported');
    expect(fieldLevel(1, ['grounded'])).toBe('supported');
    expect(fieldLevel(0.89, [])).toBe('check');
    expect(fieldLevel(0.5, ['not_grounded'])).toBe('check');
    expect(fieldLevel(0.49, [])).toBe('doubt');
    expect(fieldLevel(0, ['not_grounded'])).toBe('doubt');
  });

  it('is check without a number', () => {
    expect(fieldLevel(null, [])).toBe('check');
  });

  it('is check, not doubt, when only the role check is low', () => {
    for (const reason of ['role_conflict', 'role_ambiguous', 'shared_occurrence']) expect(fieldLevel(0.3, ['grounded', reason])).toBe('check');
  });

  it('stays doubt when another negative reason comes with the role check', () => {
    for (const other of ['not_grounded', 'arithmetic_failed', 'format_invalid', 'date_order_broken', 'kind_sign_mismatch', 'required_missing']) {
      expect(fieldLevel(0.3, ['role_conflict', other])).toBe('doubt');
    }
  });

  it('leaves a high value alone whatever the reasons say', () => {
    expect(fieldLevel(0.95, ['role_conflict'])).toBe('supported');
  });
});

describe('fieldUnchanged', () => {
  const receipt = {
    kind: 'invoice',
    supplierName: 'Papier GmbH',
    supplierVatId: null,
    documentNumber: 'RE-1',
    issueDate: '2026-07-10',
    serviceDateFrom: '2026-07-01',
    serviceDateTo: '2026-07-15',
    dueDate: null,
    currency: 'EUR',
    netTotal: 100_00,
    taxTotal: 20_00,
    grossTotal: 120_00,
    paymentHints: { iban: 'AT611904300234573201' },
    lines: [{ position: 1, description: 'x', accountId: 'a', taxCodeKey: 'k', net: 100_00, tax: 20_00 }],
  } as unknown as ReceiptDetail;

  it('compares the receipt with the proposed value, field by field', () => {
    const field = (name: string, value: unknown) => ({ name, value, confidence: null, reasons: [] }) as never;
    expect(fieldUnchanged(receipt, field('supplierName', 'Papier GmbH'))).toBe(true);
    expect(fieldUnchanged(receipt, field('supplierName', 'Other'))).toBe(false);
    expect(fieldUnchanged(receipt, field('documentNumber', 'RE-77'))).toBe(false);
    expect(fieldUnchanged(receipt, field('servicePeriod', { to: '2026-07-15', from: '2026-07-01' }))).toBe(true);
    expect(fieldUnchanged(receipt, field('iban', 'AT611904300234573201'))).toBe(true);
    expect(fieldUnchanged(receipt, field('paymentReference', 'x'))).toBe(false);
    expect(fieldUnchanged(receipt, field('dueDate', '2026-08-01'))).toBe(false);
  });

  it('compares the amounts of the lines only, not their description, category or tax code', () => {
    const field = (value: unknown) => ({ name: 'lines', value, confidence: null, reasons: [] }) as never;
    expect(fieldUnchanged(receipt, field([{ rateBp: 2000, net: 100_00, tax: 20_00 }]))).toBe(true);
    expect(fieldUnchanged(receipt, field([{ rateBp: 2000, net: 90_00, tax: 18_00 }]))).toBe(false);
    expect(fieldUnchanged(receipt, field([]))).toBe(false);
  });
});
