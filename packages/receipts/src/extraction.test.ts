import { describe, expect, it } from 'vitest';
import { fieldLevel, fieldUnchanged, heldLinePositions, lineSubjectsOf, proposeFromPrediction, type LineAssignment, type ModelPrediction } from './extraction.js';
import type { SupplierHistoryReceipt } from './supplier-history.js';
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
    expect(asked('credit_note', 'income')).toMatchObject({ kind: 'self_billing', patch: { kind: 'self_billing' } });
    expect(asked('invoice', 'income')).toMatchObject({ kind: 'other' });
    expect(asked('other', 'income')).toMatchObject({ kind: 'other' });
    expect(asked('credit_note', 'expense')).toMatchObject({ kind: 'credit_note', patch: { kind: 'credit_note' } });
    // no kind from the run: the receipt keeps its own 
    expect(proposeFromPrediction({ fields: {} }, 'self_billing', 'income').kind).toBe('self_billing');
  });

  it('takes the word "Gutschrift" anywhere in the text as self-billing on an income receipt only', () => {
    const creditWord = { value: true as const, confidence: 0.8, reasons: ['kind_keyword'] };
    const named = (documentKind: 'invoice' | 'other' | undefined, direction: 'income' | 'expense') =>
      proposeFromPrediction({ fields: { creditWord, ...(documentKind !== undefined && { documentKind: { value: documentKind, confidence: 0.3, reasons: ['kind_no_keyword'] } }) } }, direction === 'income' ? 'other' : 'invoice', direction);
    for (const documentKind of ['invoice', 'other', undefined] as const) {
      const proposal = named(documentKind, 'income');
      expect(proposal).toMatchObject({ kind: 'self_billing', patch: { kind: 'self_billing' } });
      // the mark is that of the word, not of the kind it replaced
      expect(proposal.fields.filter((field) => field.name === 'kind')).toEqual([{ name: 'kind', value: 'self_billing', confidence: 0.8, reasons: ['kind_keyword'] }]);
    }
    // the word of the text was another one ("Stornorechnung"): no self-billing
    expect(proposeFromPrediction({ fields: { documentKind: { value: 'credit_note', confidence: 0.8, reasons: ['kind_keyword'] } } }, 'other', 'income').kind).toBe('other');
    expect(named('invoice', 'expense')).toMatchObject({ kind: 'invoice', patch: { kind: 'invoice' } });
    expect(named(undefined, 'expense').patch).toEqual({});
  });

  it('takes no lines when the arithmetic of the breakdown did not pass, and says so', () => {
    for (const reasons of [['grounded'], ['arithmetic_failed'], ['arithmetic_ok', 'arithmetic_failed']]) {
      const proposal = proposeFromPrediction({ fields: { net: { value: 100_00 }, taxBreakdown: { value: [{ rateBp: 2000, base: 100_00, tax: 20_00 }], confidence: 0.3, reasons } } }, 'invoice');
      expect(proposal.lines).toEqual([]);
      expect(proposal.problems.map((problem) => problem.code)).toEqual(['lines_breakdown_failed']);
      expect(proposal.fields.map((field) => field.name)).toEqual(['netTotal']);
    }
  });

  it('says when nothing was found', () => {
    const proposal = proposeFromPrediction({ fields: {} }, 'invoice');
    expect(proposal.patch).toEqual({});
    expect(proposal.problems.map((problem) => problem.code)).toEqual(['lines_no_breakdown', 'nothing_found']);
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

describe('a line from the totals (ADR-0057 section 1)', () => {
  const read = (fields: ModelPrediction['fields'], kind: 'invoice' | 'credit_note' = 'invoice') => proposeFromPrediction({ fields: { documentKind: { value: kind }, ...fields } }, 'invoice');
  const linesField = (proposal: ReturnType<typeof read>) => proposal.fields.find((field) => field.name === 'lines');

  it('makes one line from net and gross, with the rate as its text when it is a whole percent', () => {
    const proposal = read({ net: { value: 100_00, confidence: 0.95, reasons: ['grounded'] }, gross: { value: 120_00, confidence: 0.7, reasons: ['no_text_layer'] } });
    expect(proposal.lines).toEqual([{ description: '20 %', accountId: null, taxCodeKey: null, net: 100_00, tax: 20_00, asset: null }]);
    expect(proposal.problems).toEqual([]);
    expect(linesField(proposal)).toMatchObject({ value: [{ rateBp: 2000, net: 100_00, tax: 20_00 }], confidence: 0.7 });
    expect(linesField(proposal)?.reasons).toEqual(['derived_from_totals', 'grounded', 'no_text_layer']);
  });

  it('takes a consistent tax total along, within one cent, and refuses an inconsistent one', () => {
    expect(read({ net: { value: 100_00 }, tax: { value: 20_01 }, gross: { value: 120_00 } }).lines).toHaveLength(1);
    const proposal = read({ net: { value: 100_00 }, tax: { value: 19_00 }, gross: { value: 120_00 } });
    expect(proposal.lines).toEqual([]);
    expect(proposal.problems.map((problem) => problem.code)).toEqual(['lines_no_breakdown']);
  });

  it('leaves the text empty when the tax is no whole percent of the net', () => {
    const proposal = read({ net: { value: 100_00 }, gross: { value: 119_87 } });
    expect(proposal.lines[0]).toMatchObject({ description: '–', net: 100_00, tax: 19_87 });
    expect(linesField(proposal)?.value).toEqual([{ rateBp: null, net: 100_00, tax: 19_87 }]);
  });

  it('proposes no line from gross alone, from net alone, or when the gross is smaller than the net', () => {
    for (const fields of [{ gross: { value: 120_00 } }, { net: { value: 100_00 } }, { net: { value: 100_00 }, gross: { value: 90_00 } }, { net: { value: 100_00 }, gross: { value: -120_00 } }]) {
      const proposal = read(fields);
      expect(proposal.lines).toEqual([]);
      expect(linesField(proposal)).toBeUndefined();
      expect(proposal.problems.map((problem) => problem.code)).toContain('lines_no_breakdown');
    }
  });

  it('turns a credit note and proposes positive amounts', () => {
    const proposal = read({ net: { value: -100_00 }, gross: { value: -120_00 } }, 'credit_note');
    expect(proposal.lines[0]).toMatchObject({ net: 100_00, tax: 20_00 });
  });

  it('takes net equal to gross as a line without tax, only because both were read', () => {
    const proposal = read({ net: { value: 50_00 }, gross: { value: 50_00 } });
    expect(proposal.lines[0]).toMatchObject({ description: '0 %', net: 50_00, tax: 0 });
  });

  it('prefers a breakdown that passed, and a failed one still allows the line of the totals', () => {
    const passed = read({ net: { value: 100_00 }, gross: { value: 120_00 }, taxBreakdown: { value: [{ rateBp: 2000, base: 100_00, tax: 20_00 }], reasons: ['arithmetic_ok'] } });
    expect(linesField(passed)?.reasons).not.toContain('derived_from_totals');
    const failed = read({ net: { value: 100_00 }, gross: { value: 120_00 }, taxBreakdown: { value: [{ rateBp: 1000, base: 100_00, tax: 20_00 }], reasons: ['arithmetic_failed'] } });
    expect(linesField(failed)?.reasons[0]).toBe('derived_from_totals');
    expect(failed.problems).toEqual([]);
  });

  it('says why there is no line: no breakdown, or a breakdown whose arithmetic did not pass', () => {
    expect(read({ net: { value: 100_00 } }).problems.map((problem) => problem.code)).toEqual(['lines_no_breakdown']);
    expect(read({ taxBreakdown: { value: [{ rateBp: 2000, base: 100_00, tax: 20_00 }], reasons: ['arithmetic_failed'] } }).problems.map((problem) => problem.code)).toEqual(['lines_breakdown_failed']);
  });

  it('is never supported, and doubt when the totals are', () => {
    expect(fieldLevel(0.97, ['derived_from_totals', 'grounded'])).toBe('check');
    expect(fieldLevel(null, ['derived_from_totals'])).toBe('check');
    expect(fieldLevel(0.3, ['derived_from_totals', 'not_grounded'])).toBe('doubt');
  });
});

describe('fieldLevel', () => {
  it('takes the kind with its word in the text as supported, although its rule value stays under the threshold', () => {
    expect(fieldLevel(0.8, ['kind_keyword'])).toBe('supported');
    expect(fieldLevel(0.6, ['kind_word_in_text'])).toBe('check');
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

  it('leaves a high value alone for role-only reasons, but never marks other negative reasons supported', () => {
    expect(fieldLevel(0.95, ['role_conflict'])).toBe('supported');
    for (const negative of ['arithmetic_failed', 'date_order_broken', 'kind_sign_mismatch', 'format_invalid']) {
      expect(fieldLevel(0.95, ['grounded', negative])).toBe('check');
    }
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

describe('the subject of a line and its category (ADR-0057 sections 3 and 5)', () => {
  const diesel: ModelPrediction = {
    fields: {
      ...full.fields,
      taxBreakdown: { value: [{ rateBp: 2000, base: 100_00, tax: 20_00, subject: ' Diesel ' }], confidence: 0.9, reasons: ['grounded', 'arithmetic_ok'] },
    },
  };
  const rates = new Map([['AT:vat.standard', 2000], ['AT:vat.reduced', 1000], ['AT:vat.none', 0]]);
  const accounts = new Map([
    ['kfz', { usable: true, code: 'AT:vat.standard' as string | null }],
    ['food', { usable: true, code: 'AT:vat.reduced' as string | null }],
    ['wages', { usable: true, code: 'AT:vat.none' as string | null }],
    ['bare', { usable: true, code: null as string | null }],
    ['archived', { usable: false, code: 'AT:vat.standard' as string | null }],
  ]);
  const assignment = (categories: (string | null)[], history: SupplierHistoryReceipt[] = []): LineAssignment => ({
    categories,
    history,
    environment: {
      categoryUsable: (id) => accounts.get(id)?.usable === true,
      defaultTaxCodeOf: (id) => accounts.get(id)?.code ?? null,
      taxCodeRate: (key) => rates.get(key),
    },
  });
  const earlier = (accountId: string, taxCodeKey: string, net = 50_00, tax = 10_00): SupplierHistoryReceipt => ({
    id: 'h1', issueDate: '2026-06-01', createdAt: '2026-06-01T10:00:00Z', supplierName: 'Papier GmbH', supplierVatId: null, lines: [{ position: 1, accountId, taxCodeKey, net, tax, description: null }],
  });

  it('uses the subject as the description, cut and trimmed, and the rate text where there is none', () => {
    expect(proposeFromPrediction(diesel, 'invoice').lines[0]?.description).toBe('Diesel');
    expect(proposeFromPrediction(full, 'invoice').lines[0]?.description).toBe('20 %');
    const long = { fields: { ...full.fields, taxBreakdown: { value: [{ rateBp: 2000, base: 100_00, tax: 20_00, subject: 'x'.repeat(400) }], confidence: 0.9, reasons: ['arithmetic_ok'] } } };
    expect(proposeFromPrediction(long, 'invoice').lines[0]?.description).toHaveLength(300);
  });

  it('uses the subject of the document for the line made from the totals', () => {
    const totals: ModelPrediction = { fields: { net: { value: 100_00, confidence: 0.9 }, gross: { value: 120_00, confidence: 0.9 }, subject: { value: 'Hosting Dezember' } } };
    const proposal = proposeFromPrediction(totals, 'invoice');
    expect(proposal.lines[0]?.description).toBe('Hosting Dezember');
    expect(proposal.subjects).toEqual(['Hosting Dezember']);
    expect(proposeFromPrediction({ fields: { net: totals.fields.net, gross: totals.fields.gross } }, 'invoice').lines[0]?.description).toBe('20 %');
    // the subject of the document is not used where the tax breakdown gave the lines
    expect(proposeFromPrediction({ fields: { ...diesel.fields, subject: { value: 'Something else' } } }, 'invoice').subjects).toEqual(['Diesel']);
  });

  it('lists the subjects per proposed line, null where the document does not say', () => {
    expect(lineSubjectsOf(diesel)).toEqual(['Diesel']);
    expect(lineSubjectsOf(full)).toEqual([null]);
    const two: ModelPrediction = { fields: { taxBreakdown: { value: [{ rateBp: 2000, base: 100_00, tax: 20_00, subject: 'Diesel' }, { rateBp: 1000, base: 0, tax: 0 }, { rateBp: 1000, base: 50_00, tax: 5_00 }], reasons: ['arithmetic_ok'] } } };
    expect(lineSubjectsOf(two)).toEqual(['Diesel', null]);
  });

  it('gives the line its category and the default tax code when its rate fits, and records both fields', () => {
    const proposal = proposeFromPrediction(diesel, 'invoice', 'expense', assignment(['kfz']));
    expect(proposal.lines[0]).toMatchObject({ description: 'Diesel', accountId: 'kfz', taxCodeKey: 'AT:vat.standard' });
    const categories = proposal.fields.find((field) => field.name === 'lineCategories');
    expect(categories).toMatchObject({ value: [{ position: 1, accountId: 'kfz' }], reasons: ['assigned_from_subject'] });
    expect(proposal.fields.find((field) => field.name === 'lineTaxCodes')).toMatchObject({ value: [{ position: 1, taxCodeKey: 'AT:vat.standard', source: 'category_default' }], reasons: ['category_default'] });
    // the subject is no stored field and appears in no field value but the description of the line
    expect(JSON.stringify(proposal.fields)).not.toContain('Diesel');
  });

  it('takes the code earlier receipts of the supplier had with this category and rate when they agree (rule a)', () => {
    const proposal = proposeFromPrediction(diesel, 'invoice', 'expense', assignment(['kfz'], [earlier('kfz', 'AT:vat.reduced', 50_00, 10_00)]));
    expect(proposal.lines[0]?.taxCodeKey).toBe('AT:vat.reduced');
    expect(proposal.fields.find((field) => field.name === 'lineTaxCodes')).toMatchObject({ reasons: ['from_history'] });
  });

  it('takes the category of the supplier history over the model\'s, and without any model assignment', () => {
    const history = [earlier('kfz', 'AT:vat.standard', 100_00, 20_00)];
    const over = proposeFromPrediction(diesel, 'invoice', 'expense', assignment(['food'], history));
    expect(over.lines[0]).toMatchObject({ accountId: 'kfz' });
    expect(over.fields.find((field) => field.name === 'lineCategories')).toMatchObject({ value: [{ position: 1, accountId: 'kfz', source: 'history' }], reasons: ['from_history'] });
    const none = proposeFromPrediction(diesel, 'invoice', 'expense', assignment([], history));
    expect(none.lines[0]).toMatchObject({ accountId: 'kfz' });
    // the stored field tells the page after a reload
    const field = none.fields.find((candidate) => candidate.name === 'lineCategories') as never;
    expect(heldLinePositions({ lines: [{ position: 1, accountId: 'kfz', taxCodeKey: null }] } as unknown as ReceiptDetail, field)).toEqual([{ position: 1, reason: 'from_history' }]);
    // no agreement: the model's category stands
    expect(proposeFromPrediction(diesel, 'invoice', 'expense', assignment(['food'])).lines[0]).toMatchObject({ accountId: 'food' });
  });

  it('proposes no code when the default does not fit the rate, or the category has none (rule c)', () => {
    const reduced = proposeFromPrediction(diesel, 'invoice', 'expense', assignment(['food']));
    expect(reduced.lines[0]).toMatchObject({ accountId: 'food', taxCodeKey: null });
    expect(reduced.fields.some((field) => field.name === 'lineTaxCodes')).toBe(false);
    expect(proposeFromPrediction(diesel, 'invoice', 'expense', assignment(['bare'])).lines[0]).toMatchObject({ accountId: 'bare', taxCodeKey: null });
  });

  it('never proposes a code at 0 %, not even a default that is a zero-rate code', () => {
    const zero: ModelPrediction = { fields: { taxBreakdown: { value: [{ rateBp: 0, base: 100_00, tax: 0, subject: 'Lohn' }], reasons: ['arithmetic_ok'] } } };
    const proposal = proposeFromPrediction(zero, 'invoice', 'expense', assignment(['wages']));
    expect(proposal.lines[0]).toMatchObject({ accountId: 'wages', taxCodeKey: null });
    expect(proposal.fields.some((field) => field.name === 'lineTaxCodes')).toBe(false);
    // and not through the history either
    expect(proposeFromPrediction(zero, 'invoice', 'expense', assignment(['kfz'], [earlier('kfz', 'AT:vat.standard')])).lines[0]?.taxCodeKey).toBeNull();
  });

  it('drops a category that is not usable (inactive, wrong direction, unknown) and keeps the others', () => {
    const two: ModelPrediction = { fields: { taxBreakdown: { value: [{ rateBp: 2000, base: 100_00, tax: 20_00, subject: 'Diesel' }, { rateBp: 1000, base: 50_00, tax: 5_00, subject: 'Brot' }], reasons: ['arithmetic_ok'] } } };
    const proposal = proposeFromPrediction(two, 'invoice', 'expense', assignment(['archived', 'food']));
    expect(proposal.lines.map((line) => line.accountId)).toEqual([null, 'food']);
    expect(proposal.fields.find((field) => field.name === 'lineCategories')?.value).toEqual([{ position: 2, accountId: 'food' }]);
    const nothing = proposeFromPrediction(diesel, 'invoice', 'expense', assignment(['unknown-id']));
    expect(nothing.lines[0]).toMatchObject({ accountId: null, taxCodeKey: null });
    expect(nothing.fields.some((field) => field.name === 'lineCategories' || field.name === 'lineTaxCodes')).toBe(false);
    expect(proposeFromPrediction(diesel, 'invoice', 'expense', assignment([null])).lines[0]?.accountId).toBeNull();
  });

  it('is check on the page, never quiet', () => {
    const proposal = proposeFromPrediction(diesel, 'invoice', 'expense', assignment(['kfz']));
    for (const name of ['lineCategories', 'lineTaxCodes']) {
      const field = proposal.fields.find((candidate) => candidate.name === name);
      expect(fieldLevel(field?.confidence ?? null, field?.reasons ?? [])).toBe('check');
    }
  });

  it('compares per line which proposal the receipt still holds', () => {
    const proposal = proposeFromPrediction(diesel, 'invoice', 'expense', assignment(['kfz']));
    const categories = proposal.fields.find((field) => field.name === 'lineCategories') as never;
    const codes = proposal.fields.find((field) => field.name === 'lineTaxCodes') as never;
    const receipt = (accountId: string | null, taxCodeKey: string | null) => ({ lines: [{ position: 1, accountId, taxCodeKey }] }) as unknown as ReceiptDetail;
    expect(fieldUnchanged(receipt('kfz', 'AT:vat.standard'), categories)).toBe(true);
    expect(heldLinePositions(receipt('kfz', 'AT:vat.standard'), codes)).toEqual([{ position: 1, reason: 'category_default' }]);
    expect(fieldUnchanged(receipt('food', 'AT:vat.standard'), categories)).toBe(false);
    expect(fieldUnchanged(receipt('food', 'AT:vat.standard'), codes)).toBe(true);
    expect(fieldUnchanged(receipt('kfz', null), codes)).toBe(false);
    expect(heldLinePositions({ lines: [] } as unknown as ReceiptDetail, categories)).toEqual([]);
  });
});

describe('a tax note on the document (ADR-0057 "A tax note on the document")', () => {
  const noted = (breakdown: { rateBp: number; base: number; tax: number }[], note: 'intra_community_supply' | null = 'intra_community_supply'): ModelPrediction => ({
    fields: { taxBreakdown: { value: breakdown, confidence: 0.9, reasons: ['grounded', 'arithmetic_ok'] }, ...(note !== null && { taxNote: { value: note } }) },
  });
  const code = { note: 'intra_community_supply' as const, taxCodeKey: 'XX:acquisition' };
  const assignment = (history: SupplierHistoryReceipt[] = []): LineAssignment => ({
    categories: ['cat', 'cat'],
    history,
    environment: { categoryUsable: () => true, defaultTaxCodeOf: () => 'XX:standard', taxCodeRate: (key) => (key === 'XX:standard' ? 2000 : key === 'XX:acquisition' ? 2000 : undefined) },
  });
  const codesOf = (proposal: ReturnType<typeof proposeFromPrediction>) => proposal.fields.find((field) => field.name === 'lineTaxCodes');

  it('puts the code on the lines without tax, with the source and reason of the note, and leaves the amounts', () => {
    const proposal = proposeFromPrediction(noted([{ rateBp: 0, base: 100_00, tax: 0 }]), 'invoice', 'expense', undefined, code);
    expect(proposal.lines).toMatchObject([{ taxCodeKey: 'XX:acquisition', accountId: null, net: 100_00, tax: 0 }]);
    expect(codesOf(proposal)).toMatchObject({ value: [{ position: 1, taxCodeKey: 'XX:acquisition', source: 'document_note' }], reasons: ['from_document_note'] });
    expect(proposal.fields.some((field) => field.name === 'lineCategories')).toBe(false);
  });

  it('leaves a line with tax to the usual rules and wins over history and category default at 0 %', () => {
    const two = noted([{ rateBp: 2000, base: 50_00, tax: 10_00 }, { rateBp: 0, base: 100_00, tax: 0 }]);
    const proposal = proposeFromPrediction(two, 'invoice', 'expense', assignment(), code);
    expect(proposal.lines.map((line) => line.taxCodeKey)).toEqual(['XX:standard', 'XX:acquisition']);
    expect(codesOf(proposal)?.value).toEqual([
      { position: 1, taxCodeKey: 'XX:standard', source: 'category_default' },
      { position: 2, taxCodeKey: 'XX:acquisition', source: 'document_note' },
    ]);
    expect(codesOf(proposal)?.reasons).toEqual(['category_default', 'from_document_note']);
  });

  it('is never on an income receipt, without the note, or without a code', () => {
    const zero = [{ rateBp: 0, base: 100_00, tax: 0 }];
    expect(proposeFromPrediction(noted(zero), 'other', 'income', undefined, code).lines[0]?.taxCodeKey).toBeNull();
    expect(proposeFromPrediction(noted(zero, null), 'invoice', 'expense', undefined, code).lines[0]?.taxCodeKey).toBeNull();
    expect(proposeFromPrediction(noted(zero), 'invoice', 'expense', undefined, null).lines[0]?.taxCodeKey).toBeNull();
  });

  it('is level check and reported as held with its reason until the code changes', () => {
    const proposal = proposeFromPrediction(noted([{ rateBp: 0, base: 100_00, tax: 0 }]), 'invoice', 'expense', undefined, code);
    const field = codesOf(proposal);
    expect(fieldLevel(field?.confidence ?? null, field?.reasons ?? [])).toBe('check');
    const receipt = (taxCodeKey: string | null) => ({ lines: [{ position: 1, accountId: null, taxCodeKey }] }) as unknown as ReceiptDetail;
    expect(heldLinePositions(receipt('XX:acquisition'), field as never)).toEqual([{ position: 1, reason: 'from_document_note' }]);
    expect(heldLinePositions(receipt('XX:standard'), field as never)).toEqual([]);
  });
});

describe('a rounding cent between the printed amounts (ADR-0057)', () => {
  const read = (fields: ModelPrediction['fields'], kind: 'invoice' | 'credit_note' = 'invoice') => proposeFromPrediction({ fields: { documentKind: { value: kind }, ...fields } }, 'invoice');
  const linesField = (proposal: ReturnType<typeof read>) => proposal.fields.find((field) => field.name === 'lines');
  const ok = ['arithmetic_ok'];

  it('keeps gross and tax and lets the net of the breakdown line give way', () => {
    const proposal = read({ gross: { value: 48_09 }, net: { value: 40_08 }, tax: { value: 8_02 }, taxBreakdown: { value: [{ rateBp: 2000, base: 40_08, tax: 8_02 }], reasons: ok } });
    expect(proposal.lines[0]).toMatchObject({ net: 40_07, tax: 8_02 });
    expect(linesField(proposal)?.value).toEqual([{ rateBp: 2000, net: 40_07, tax: 8_02 }]);
    expect(linesField(proposal)?.reasons).toContain('net_adjusted_to_gross');
    expect(proposal.patch.netTotal).toBe(40_08);
  });

  it('does the same through the totals', () => {
    const proposal = read({ gross: { value: 48_09 }, net: { value: 40_08 }, tax: { value: 8_02 } });
    expect(proposal.lines[0]).toMatchObject({ net: 40_07, tax: 8_02, description: '20 %' });
    expect(linesField(proposal)?.reasons).toContain('net_adjusted_to_gross');
  });

  it('changes nothing for a gap of two cents on one line or an exact breakdown', () => {
    const wide = read({ gross: { value: 48_08 }, taxBreakdown: { value: [{ rateBp: 2000, base: 40_08, tax: 8_02 }], reasons: ok } });
    expect(wide.lines[0]).toMatchObject({ net: 40_08, tax: 8_02 });
    expect(linesField(wide)?.reasons).not.toContain('net_adjusted_to_gross');
    const exact = read({ gross: { value: 48_10 }, taxBreakdown: { value: [{ rateBp: 2000, base: 40_08, tax: 8_02 }], reasons: ok } });
    expect(exact.lines[0]).toMatchObject({ net: 40_08, tax: 8_02 });
    expect(linesField(exact)?.reasons).not.toContain('net_adjusted_to_gross');
  });

  it('works on a credit note with negative amounts', () => {
    const proposal = read({ gross: { value: -48_09 }, taxBreakdown: { value: [{ rateBp: 2000, base: -40_08, tax: -8_02 }], reasons: ok } }, 'credit_note');
    expect(proposal.lines[0]).toMatchObject({ net: 40_07, tax: 8_02 });
  });
});
