import { describe, expect, it } from 'vitest';
import { addParts, changePart, derivedByKey, deriveInputOf, documentIdsOf, focusAfterRemove, invoicePart, movementPart, previewByKey, proposalParts, readAmountText, receiptPart, removePart, requestKey, requestOf, settleRequestParts, summaryOf, type Derived, type SettlePreview } from './settleModel';

const invoiceRow = (id: string, open = 30_000) => ({ id, number: `RE-${id}`, contactName: `Kunde ${id}`, openAmount: open, currency: 'EUR' });
const receiptRow = (id: string) => ({ id, documentNumber: `ER-${id}`, supplierName: 'Papier', grossTotal: 1_200, currency: 'EUR', direction: 'expense' as const });
const derivedLine = (gross: number, overrides: Record<string, unknown> = {}) => ({ blank: false, complete: true, errors: {}, rateBp: 2000, net: Math.round(gross / 1.2), tax: gross - Math.round(gross / 1.2), gross, snappedFromBp: null, derived: [], codeRateBp: 2000, ...overrides });
const derivedOf = (...lines: ReturnType<typeof derivedLine>[]): Derived => ({ lines, sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true }) as unknown as Derived;
const previewOf = (overrides: Partial<SettlePreview> = {}): SettlePreview => ({ parts: [], explained: 0, transactionOpen: 0, left: 0, problems: [], canSettle: false, lines: null, warnings: null, ...overrides });

describe('proposal', () => {
  it('becomes one part per document, each with what is open: invoices and receipts', () => {
    const proposal = {
      rule: 'numbers' as const,
      documents: [
        { kind: 'invoice' as const, id: 'a', number: 'RE-1', name: 'Anna', openAmount: 100_50, date: '2026-05-01' },
        { kind: 'invoice' as const, id: 'b', number: null, name: null, openAmount: 20_00, date: null },
        { kind: 'receipt' as const, id: 'r', number: 'ER-1', name: 'Papier', openAmount: 12_00, date: '2026-05-02', receiptDirection: 'expense' as const },
      ],
      sum: 132_50,
      difference: -2_00,
      ambiguous: false,
      strong: false,
      reasons: [],
    };
    const parts = proposalParts(proposal, 'EUR', 'de-AT');
    expect(parts).toMatchObject([
      { kind: 'invoice', invoiceId: 'a', number: 'RE-1', name: 'Anna', openAmount: 100_50, currency: 'EUR', amountText: '100,50' },
      { kind: 'invoice', invoiceId: 'b', number: null, name: '', amountText: '20,00' },
      { kind: 'receipt', receiptId: 'r', number: 'ER-1', name: 'Papier', gross: 12_00, currency: 'EUR', direction: 'expense', foreign: false },
    ]);
    expect(new Set(parts.map((part) => part.key)).size).toBe(3);
    expect(settleRequestParts(proposal)).toEqual([{ invoiceId: 'a' }, { invoiceId: 'b' }, { receiptId: 'r' }]);
  });
});

describe('parts', () => {
  it('an invoice starts with what is open, written the way people type it', () => {
    expect(invoicePart(invoiceRow('a', 123_456), 'de-AT').amountText).toBe('1234,56');
    expect(invoicePart(invoiceRow('a', 123_456), 'en').amountText).toBe('1234.56');
  });

  it('adds each document once and keeps the order', () => {
    const a = invoicePart(invoiceRow('a'), 'de-AT');
    const b = invoicePart(invoiceRow('b'), 'de-AT');
    const r = receiptPart(receiptRow('r'), 'EUR');
    const parts = addParts([a], [b, invoicePart(invoiceRow('a'), 'de-AT'), r, receiptPart(receiptRow('r'), 'EUR')]);
    expect(parts.map((part) => part.key)).toEqual([a.key, b.key, r.key]);
    expect([...documentIdsOf(parts)].sort()).toEqual(['a', 'b', 'r']);
  });

  it('a fee goes against the direction of the transaction', () => {
    expect(movementPart(100_00).direction).toBe('out');
    expect(movementPart(-100_00).direction).toBe('in');
  });

  it('changes and removes by key; the keyboard goes to the part that takes the place', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((id) => invoicePart(invoiceRow(id), 'en'));
    const parts = [a!, b!, c!];
    expect(changePart(parts, b!.key, { amountText: '5.00' }).map((part) => (part as { amountText: string }).amountText)).toEqual(['300.00', '5.00', '300.00']);
    expect(removePart(parts, b!.key).map((part) => part.key)).toEqual([a!.key, c!.key]);
    expect(focusAfterRemove(parts, b!.key)).toBe(c!.key);
    expect(focusAfterRemove(parts, c!.key)).toBe(b!.key);
    expect(focusAfterRemove([a!], a!.key)).toBeUndefined();
  });
});

describe('readAmountText', () => {
  it('reads the amount or says why not', () => {
    expect(readAmountText('1.234,50')).toEqual({ minor: 123_450 });
    expect(readAmountText('')).toEqual({ problem: 'empty' });
    expect(readAmountText('abc')).toEqual({ problem: 'invalid' });
    expect(readAmountText('1.234')).toEqual({ problem: 'ambiguous' });
    expect(readAmountText('0')).toEqual({ problem: 'positive' });
  });
});

describe('requestOf', () => {
  it('sends the typed amount of an invoice, a receipt whole, and a fee with the lines the server calculated', () => {
    const invoice = changePart(
      [invoicePart(invoiceRow('a'), 'de-AT')],
      'x',
      {},
    )[0]!;
    const changed = { ...invoice, amountText: '250,00' };
    const receipt = receiptPart(receiptRow('r'), 'EUR');
    const fee = { ...movementPart(100_00), accountId: 'acc-fee', taxCodeKey: 'AT:vat.standard', amountText: '6,00', description: ' Provision ' };
    const parts = [changed, receipt, fee];
    const { keys, input } = deriveInputOf(parts, '2026-05-20', 'EUR', () => '20');
    expect(keys).toEqual([fee.key]);
    expect(input.lines).toEqual([{ amount: '6,00', mode: 'gross', rate: '20', rateTyped: true, tax: '', taxTyped: false, taxCodeKey: 'AT:vat.standard' }]);
    const request = requestOf(parts, derivedByKey(keys, derivedOf(derivedLine(600, { net: 500, tax: 100 }))), true);
    expect(request.incomplete.size).toBe(0);
    expect(request.parts).toEqual([
      { invoiceId: 'a', amount: 250_00 },
      { receiptId: 'r' },
      { booking: { kind: 'category', lines: [{ accountId: 'acc-fee', taxCodeKey: 'AT:vat.standard', net: 500, tax: 100 }], description: 'Provision' }, amount: -600 },
    ]);
    expect(request.keys).toEqual(parts.map((part) => part.key));
  });

  it('money that comes back keeps the direction of the bank account and has negative lines, without a negative zero', () => {
    const back = { ...movementPart(-100_00), refund: true, accountId: 'acc', taxCodeKey: 'code', amountText: '6,00' };
    expect(requestOf([back], derivedByKey([back.key], derivedOf(derivedLine(600, { net: 500, tax: 100 }))), true).parts).toEqual([
      { booking: { kind: 'category', lines: [{ accountId: 'acc', taxCodeKey: 'code', net: -500, tax: -100 }] }, amount: 600 },
    ]);
    const untaxed = requestOf([{ ...back, direction: 'out' }], derivedByKey([back.key], derivedOf(derivedLine(600, { net: 600, tax: 0 }))), true);
    expect(untaxed.parts).toEqual([{ booking: { kind: 'category', lines: [{ accountId: 'acc', taxCodeKey: 'code', net: -600, tax: 0 }] }, amount: -600 }]);
  });

  it('a fee in the other direction is positive', () => {
    const fee = { ...movementPart(-100_00), accountId: 'acc', taxCodeKey: 'AT:vat.standard', amountText: '6,00' };
    const request = requestOf([fee], derivedByKey([fee.key], derivedOf(derivedLine(600))), true);
    expect((request.parts[0] as { amount: number }).amount).toBe(600);
  });

  it('leaves out what is not finished and names what is missing', () => {
    const bad = { ...invoicePart(invoiceRow('a'), 'en'), amountText: '' };
    const fee = movementPart(100_00);
    const feeWithCategory = { ...movementPart(100_00), accountId: 'acc' };
    const feeNoAmount = { ...movementPart(100_00), accountId: 'acc', taxCodeKey: 'code' };
    const feeWaiting = { ...movementPart(100_00), accountId: 'acc', taxCodeKey: 'code', amountText: '5,00' };
    const ok = receiptPart(receiptRow('r'), 'EUR');
    const request = requestOf([bad, fee, feeWithCategory, feeNoAmount, feeWaiting, ok], new Map(), true);
    expect(request.parts).toEqual([{ receiptId: 'r' }]);
    expect(request.keys).toEqual([ok.key]);
    expect([...request.incomplete.entries()]).toEqual([[bad.key, 'empty'], [fee.key, 'category'], [feeWithCategory.key, 'tax_code'], [feeNoAmount.key, 'empty'], [feeWaiting.key, 'calculating']]);
  });

  it('a calculation that is out of date counts as not yet calculated', () => {
    const fee = { ...movementPart(100_00), accountId: 'acc', taxCodeKey: 'code', amountText: '5' };
    const known = derivedByKey([fee.key], derivedOf(derivedLine(500)));
    expect(requestOf([fee], known, false).incomplete.get(fee.key)).toBe('calculating');
    expect(requestOf([fee], derivedByKey([fee.key], derivedOf(derivedLine(0, { complete: false, net: null, tax: null, gross: null, errors: { amount: 'x' } }))), true).incomplete.get(fee.key)).toBe('invalid');
  });

  it('the key changes with the parts and the date only', () => {
    const a = invoicePart(invoiceRow('a'), 'en');
    const request = requestOf([a], new Map(), true);
    expect(requestKey(request, undefined)).toBe(requestKey(requestOf([{ ...a }], new Map(), true), undefined));
    expect(requestKey(request, '2026-05-01')).not.toBe(requestKey(request, undefined));
    expect(requestKey(requestOf([{ ...a, amountText: '1.00' }], new Map(), true), undefined)).not.toBe(requestKey(request, undefined));
  });
});

describe('previewByKey and summaryOf', () => {
  const a = invoicePart(invoiceRow('a'), 'en');
  const r = receiptPart(receiptRow('r'), 'EUR');
  const incompleteFee = movementPart(100_00);
  const request = requestOf([a, incompleteFee, r], new Map(), true);

  it('matches the answers to the parts that were sent, not to the rows', () => {
    const part = (index: number, bankAmount: number) => ({ index, kind: 'invoice', bankAmount, problem: null }) as SettlePreview['parts'][number];
    const map = previewByKey(request.keys, previewOf({ parts: [part(0, 300_00), part(1, -12_00)] }));
    expect(map.get(a.key)?.bankAmount).toBe(300_00);
    expect(map.get(r.key)?.bankAmount).toBe(-12_00);
    expect(map.has(incompleteFee.key)).toBe(false);
  });

  const complete = requestOf([a, r], new Map(), true);
  const ok = (bankAmount: number) => ({ index: 0, kind: 'invoice', bankAmount, problem: null }) as SettlePreview['parts'][number];

  it('is balanced, has a rest that stays open, or has too much (credit)', () => {
    expect(summaryOf(previewOf({ transactionOpen: 288_00, explained: 288_00, left: 0, canSettle: true, parts: [ok(1)] }), complete, 2)).toEqual({ status: 'balanced', rest: 0 });
    expect(summaryOf(previewOf({ transactionOpen: 300_00, explained: 288_00, left: 12_00, canSettle: true, parts: [ok(1)] }), complete, 2)).toEqual({ status: 'rest', rest: 12_00 });
    expect(summaryOf(previewOf({ transactionOpen: 200_00, explained: 288_00, left: -88_00, canSettle: false, parts: [ok(1)], problems: [{ code: 'amount_exceeds_remaining', message: '' }] }), complete, 2)).toEqual({ status: 'over', rest: -88_00 });
  });

  it('a debit has the same words with the signs turned', () => {
    expect(summaryOf(previewOf({ transactionOpen: -100_00, explained: -60_00, left: -40_00, canSettle: true, parts: [ok(-60_00)] }), complete, 2)).toEqual({ status: 'rest', rest: 40_00 });
    expect(summaryOf(previewOf({ transactionOpen: -100_00, explained: -130_00, left: 30_00, canSettle: false, parts: [ok(-130_00)] }), complete, 2)).toEqual({ status: 'over', rest: -30_00 });
  });

  it('is blocked by an unfinished part, a problem of a part or of the whole, and starts with fewer than two parts', () => {
    expect(summaryOf(previewOf({ transactionOpen: 100, canSettle: true }), request, 3).status).toBe('blocked');
    const broken = { ...ok(0), bankAmount: null, problem: { code: 'wrong_status', message: 'x' } };
    expect(summaryOf(previewOf({ transactionOpen: 100_00, left: 100_00, parts: [broken] }), complete, 2).status).toBe('blocked');
    expect(summaryOf(previewOf({ transactionOpen: 100_00, left: 0, explained: 100_00, problems: [{ code: 'period_filed', message: '' }] }), complete, 2).status).toBe('blocked');
    expect(summaryOf(undefined, complete, 1).status).toBe('start');
    expect(summaryOf(undefined, complete, 2).status).toBe('blocked');
    expect(summaryOf(previewOf({ transactionOpen: 100_00, left: 0, explained: 100_00, parts: [ok(100_00)], problems: [{ code: 'too_few_parts', message: '' }] }), requestOf([a], new Map(), true), 1).status).toBe('start');
  });
});
