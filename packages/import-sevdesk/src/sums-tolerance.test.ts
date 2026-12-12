/**
 * Totals that differ from the positions by a rounding cent (the header wins) and an issued invoice with a discount on the whole document
 * (ADR-0037, "As built (2026-12-12)"). Header and positions are written into the rows by hand, in cents.
 */
import { describe, expect, it } from 'vitest';
import { discountedPositions, discountedSums } from './estimates.js';
import { buildPlan, type ImportPlan, type PlanOptions } from './plan.js';
import { ExportBuilder, fileChecksOf, toExportData, type SyntheticExport } from './testing.js';
import { spreadDiscountAndTax } from '@marie/invoicing';

const OPTIONS: PlanOptions = { cutover: '2026-01-01', closedThroughYear: 2025, today: '2026-11-26' };
const planOf = (exported: SyntheticExport, options: Partial<PlanOptions> = {}): ImportPlan => buildPlan(toExportData(exported), fileChecksOf(exported), { ...OPTIONS, ...options });
const count = (plan: ImportPlan, reason: string, kind?: string): number =>
  plan.problems.filter((problem) => problem.reason === reason && (kind === undefined || problem.kind === kind)).reduce((sum, problem) => sum + problem.count, 0);
const money = (cents: number): string => (cents / 100).toFixed(2);

type Triple = readonly [net: number, tax: number, gross: number];
interface Pos {
  readonly rate: number;
  /** net, tax, gross in cents */
  readonly amounts: Triple;
  readonly foreign?: Triple;
}

function overwrite(row: Record<string, unknown>, [net, tax, gross]: Triple, suffix = ''): void {
  row[`sumNet${suffix}`] = money(net);
  row[`sumTax${suffix}`] = money(tax);
  row[`sumGross${suffix}`] = money(gross);
}

/** One voucher paid in a closed year, with the header and the positions as given (the builder's own sums are overwritten). */
function voucherExport(header: Triple, positions: readonly Pos[], options: { direction?: 'C' | 'D'; currency?: string; foreignHeader?: Triple; taxType?: string } = {}): SyntheticExport {
  const b = new ExportBuilder();
  b.accountingType(101, 'Zzyzx Papier', '6000').accountingType(102, 'Quux Beratung', '4000');
  b.checkAccount(201, 'Fixture Bank Alpha').transaction(301, 201, '2024-03-10');
  b.voucher({
    id: 1,
    date: '2024-03-05',
    direction: options.direction ?? 'C',
    positions: positions.map((position) => ({ account: options.direction === 'D' ? 102 : 101, rate: position.rate, net: position.amounts[0] })),
    ...(options.currency !== undefined && { currency: options.currency, foreignAmounts: { perEuro: 1 } }),
    payDate: '2024-03-10',
  });
  b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: header[2], date: '2024-03-10' });
  const exported = b.build();
  const row = exported.resources.vouchers[0] as Record<string, unknown>;
  overwrite(row, header);
  if (options.taxType !== undefined) row['taxType'] = options.taxType;
  if (options.foreignHeader !== undefined) overwrite(row, options.foreignHeader, 'ForeignCurrency');
  (exported.resources.voucherPositions as Array<Record<string, unknown>>).forEach((positionRow, index) => {
    const position = positions[index] as Pos;
    overwrite(positionRow, position.amounts);
    if (position.foreign !== undefined) overwrite(positionRow, position.foreign, 'ForeignCurrency');
  });
  return exported;
}

describe('a rounding cent between the header and the positions of a voucher', () => {
  it('takes the header (832 / 167 / 999 against 833 / 166 / 999) and moves the cent onto the position', () => {
    const plan = planOf(voucherExport([832, 167, 999], [{ rate: 20, amounts: [833, 166, 999] }]));
    expect(plan.receipts).toHaveLength(1);
    expect(plan.receipts[0]).toMatchObject({ netTotal: 832, taxTotal: 167, grossTotal: 999 });
    expect(plan.receipts[0]?.lines).toEqual([expect.objectContaining({ net: 832, tax: 167 })]);
    expect(plan.entries[0]?.lines[0]).toMatchObject({ amount: 832, tax: { amount: 167 } });
    expect(count(plan, 'sums_rounding_cent', 'voucher')).toBe(1);
    expect(count(plan, 'sums_mismatch')).toBe(0);
  });

  it.each([1689, 255, 99, 13599, 267, 4557, 999, 9303])('is taken for a gross of %i', (gross) => {
    const low = Math.floor((gross * 2000) / 12000);
    const plan = planOf(voucherExport([gross - low - 1, low + 1, gross], [{ rate: 20, amounts: [gross - low, low, gross] }]));
    expect(plan.receipts).toHaveLength(1);
    expect(plan.receipts[0]).toMatchObject({ netTotal: gross - low - 1, taxTotal: low + 1, grossTotal: gross });
    expect(count(plan, 'sums_rounding_cent')).toBe(1);
  });

  it('is taken for an income voucher and for tax type custom', () => {
    const income = planOf(voucherExport([9303 - 1551, 1551, 9303], [{ rate: 20, amounts: [9303 - 1550, 1550, 9303] }], { direction: 'D' }));
    expect(income.receipts[0]).toMatchObject({ direction: 'income', taxTotal: 1551 });
    const custom = planOf(voucherExport([2619 - 437, 437, 2619], [{ rate: 20, amounts: [2619 - 436, 436, 2619] }], { taxType: 'custom' }));
    expect(custom.receipts[0]).toMatchObject({ taxTotal: 437 });
  });

  it('puts the cent of two positions on the larger one (one entered net)', () => {
    // 2499 gross (exact tax 416.5) and 690 gross (tax 115): the header has 417, the positions 416
    const plan = planOf(voucherExport([690 - 115 + 2499 - 417, 115 + 417, 3189], [{ rate: 20, amounts: [575, 115, 690] }, { rate: 20, amounts: [2499 - 416, 416, 2499] }]));
    expect(plan.receipts[0]).toMatchObject({ netTotal: 2657, taxTotal: 532, grossTotal: 3189 });
    expect(plan.receipts[0]?.lines.map((line) => [line.net, line.tax])).toEqual([
      [575, 115],
      [2082, 417],
    ]);
  });

  it('leaves what is more than a rounding cent a mismatch', () => {
    for (const [header, positions] of [
      [[831, 168, 999], [{ rate: 20, amounts: [833, 166, 999] }]], // two cents on one position
      [[833, 167, 1000], [{ rate: 20, amounts: [833, 166, 999] }]], // another gross
      [[999, 0, 999], [{ rate: 20, amounts: [833, 166, 999] }]], // all of the tax gone
      [[1999, 201, 2200], [{ rate: 0, amounts: [1000, 0, 1000] }, { rate: 20, amounts: [1000, 200, 1200] }]], // a cent into a 0 % rate / across rates
      [[1001, 199, 1200], [{ rate: 0, amounts: [1000, 0, 1000] }, { rate: 20, amounts: [166, 34, 200] }]],
    ] as Array<[Triple, Pos[]]>) {
      const plan = planOf(voucherExport(header, positions));
      expect(plan.receipts).toHaveLength(0);
      expect(count(plan, 'sums_mismatch', 'voucher')).toBe(1);
    }
  });

  it('takes the cent in the amounts of a foreign currency, separately from the Euro amounts', () => {
    const plan = planOf(
      voucherExport([832, 167, 999], [{ rate: 20, amounts: [833, 166, 999], foreign: [1666, 334, 2000] }], { currency: 'USD', foreignHeader: [1667, 333, 2000] }),
    );
    expect(plan.receipts).toHaveLength(1);
    expect(plan.receipts[0]).toMatchObject({ currency: 'USD', netTotal: 1667, taxTotal: 333, grossTotal: 2000 });
    expect(count(plan, 'sums_rounding_cent', 'voucher')).toBe(1);
    const refused = planOf(voucherExport([832, 167, 999], [{ rate: 20, amounts: [833, 166, 999], foreign: [1666, 334, 2000] }], { currency: 'USD', foreignHeader: [1668, 332, 2000] }));
    expect(refused.receipts).toHaveLength(0);
    expect(count(refused, 'sums_mismatch', 'voucher')).toBe(1);
  });
});

describe('the discount on the whole document of an issued invoice (ADR-0037)', () => {
  /** An invoice paid in a closed year with the positions given (net, 20 %), the header and `sumDiscounts` as given (cents). */
  function invoiceExport(nets: readonly number[], discount: number, header: Triple): SyntheticExport {
    const b = new ExportBuilder();
    b.accountingType(101, 'Zzyzx Papier', '6000').checkAccount(201, 'Fixture Bank Alpha').transaction(301, 201, '2025-03-20').contact({ id: 33 });
    b.invoice({ id: 1, date: '2025-03-01', positions: nets.map((net) => ({ rate: 20, net })) });
    b.link({ object: 'Invoice', documentId: 1, transaction: 301, amount: header[2], date: '2025-03-20' });
    const exported = b.build();
    const row = exported.resources.invoices[0] as Record<string, unknown>;
    overwrite(row, header);
    row['sumDiscounts'] = money(-discount);
    return exported;
  }

  it.each([
    [[150000, 187500, 25000, 75000], 87500, [350000, 70000, 420000]],
    [[45000, 25000], 10000, [60000, 12000, 72000]],
  ] as Array<[number[], number, Triple]>)('books a closed year after the discount (%j less %i)', (nets, discount, header) => {
    const plan = planOf(invoiceExport(nets, discount, header));
    expect(count(plan, 'sums_mismatch')).toBe(0);
    expect(count(plan, 'invoice_document_discount', 'invoice')).toBe(1);
    const lines = plan.entries[0]?.lines ?? [];
    const revenue = lines.filter((line) => line.accountRef.kind === 'booking_account').reduce((sum, line) => sum + line.amount, 0);
    expect(revenue).toBe(-header[0]);
    expect(lines.filter((line) => line.accountRef.kind === 'technical_account').reduce((sum, line) => sum + line.amount, 0)).toBe(-header[1]);
  });

  it('is a mismatch when the discount does not give the header, or is a surcharge', () => {
    expect(count(planOf(invoiceExport([45000, 25000], 10000, [61000, 12200, 73200])), 'sums_mismatch', 'invoice')).toBe(1);
    expect(count(planOf(invoiceExport([45000, 25000], -10000, [80000, 16000, 96000])), 'sums_mismatch', 'invoice')).toBe(1);
  });

  it('keeps the lines before the discount for an open year and carries the discount with the totals after it', () => {
    const b = new ExportBuilder();
    b.accountingType(101, 'Zzyzx Papier', '6000').checkAccount(201, 'Fixture Bank Alpha').contact({ id: 33 });
    b.invoice({ id: 1, date: '2026-03-01', status: '200', positions: [{ rate: 20, net: 45000 }, { rate: 20, net: 25000 }] });
    const exported = b.build();
    const row = exported.resources.invoices[0] as Record<string, unknown>;
    overwrite(row, [60000, 12000, 72000]);
    row['sumDiscounts'] = '-100.00';
    const plan = planOf(exported, { cutover: '2026-11-30' });
    const candidate = plan.openInvoiceCandidates[0];
    expect(candidate).toMatchObject({ discount: 10000, netTotal: 60000, taxTotal: 12000, grossTotal: 72000 });
    expect(candidate?.lines.map((line) => line.net)).toEqual([45000, 25000]);
    expect(count(plan, 'invoice_document_discount', 'invoice')).toBe(1);
  });
});

describe('an issued invoice of an open year', () => {
  function openInvoiceExport(type: string | undefined, discount: boolean): SyntheticExport {
    const b = new ExportBuilder();
    b.accountingType(101, 'Zzyzx Papier', '6000').checkAccount(201, 'Fixture Bank Alpha').contact({ id: 33 });
    b.invoice({ id: 1, date: '2026-03-01', status: '200', ...(type !== undefined && { type }), positions: [{ rate: 20, net: 45000 }, { rate: 20, net: 25000 }] });
    const exported = b.build();
    const row = exported.resources.invoices[0] as Record<string, unknown>;
    if (discount) {
      overwrite(row, [60000, 12000, 72000]);
      row['sumDiscounts'] = '-100.00';
    }
    return exported;
  }

  it('takes the lines from the positions after a rounding cent moved, so they add up to the totals', () => {
    const b = new ExportBuilder();
    b.accountingType(101, 'Zzyzx Papier', '6000').checkAccount(201, 'Fixture Bank Alpha').contact({ id: 33 });
    b.invoice({ id: 1, date: '2026-03-01', status: '200', positions: [{ rate: 20, net: 833 }] });
    const exported = b.build();
    overwrite(exported.resources.invoices[0] as Record<string, unknown>, [832, 167, 999]);
    overwrite(exported.resources.invoicePositions[0] as Record<string, unknown>, [833, 166, 999]);
    const plan = planOf(exported, { cutover: '2026-11-30' });
    const candidate = plan.openInvoiceCandidates[0];
    expect(candidate).toMatchObject({ discount: null, netTotal: 832, taxTotal: 167, grossTotal: 999 });
    expect(candidate?.lines.reduce((sum, line) => sum + line.net, 0)).toBe(832);
    expect(candidate?.lines.reduce((sum, line) => sum + line.tax, 0)).toBe(167);
  });

  it('holds an advance invoice with a discount on the whole document, as the command refuses it', () => {
    const plan = planOf(openInvoiceExport('AR', true), { cutover: '2026-11-30' });
    expect(plan.openInvoiceCandidates[0]?.hold).toBe('open_invoice_advance_discount');
    expect(planOf(openInvoiceExport('AR', false), { cutover: '2026-11-30' }).openInvoiceCandidates[0]?.hold).toBeNull();
    expect(planOf(openInvoiceExport(undefined, true), { cutover: '2026-11-30' }).openInvoiceCandidates[0]?.hold).toBeNull();
  });
});

describe('discountedPositions', () => {
  const cases: Array<[Array<{ net: number; rateBp: number }>, number]> = [
    [[{ net: 10000, rateBp: 2000 }], 1000],
    [[{ net: 100000, rateBp: 2000 }, { net: 50000, rateBp: 1000 }], 7777],
    [[{ net: 3333, rateBp: 2000 }, { net: 3333, rateBp: 1000 }, { net: 3334, rateBp: 0 }], 101],
    [[{ net: 3333, rateBp: 2000 }, { net: 3334, rateBp: 2000 }, { net: 1, rateBp: 2000 }], 3333 + 3334],
    [[{ net: 150000, rateBp: 2000 }, { net: 187500, rateBp: 2000 }, { net: 25000, rateBp: 2000 }, { net: 75000, rateBp: 2000 }], 87500],
    [[{ net: 999, rateBp: 2000 }, { net: 1001, rateBp: 1000 }, { net: 777, rateBp: 2000 }, { net: 333, rateBp: 1000 }], 555],
  ];

  it('gives the per-line values of MARIE\'s own discount', () => {
    for (const [positions, discount] of cases) {
      const spread = spreadDiscountAndTax(positions.map((position) => ({ net: position.net, taxCodeKey: `r${position.rateBp}`, rateBp: position.rateBp })), 'net', { amount: discount });
      const each = discountedPositions(positions, discount);
      expect(each).toEqual(positions.map((position, index) => ({ net: position.net - (spread.shares[index] as number), tax: spread.tax[index] as number, gross: position.net - (spread.shares[index] as number) + (spread.tax[index] as number) })));
      const sums = discountedSums(positions, discount);
      expect(sums).toEqual({ net: each?.reduce((s, a) => s + a.net, 0), tax: each?.reduce((s, a) => s + a.tax, 0), gross: each?.reduce((s, a) => s + a.gross, 0) });
    }
    expect(discountedPositions([{ net: 100, rateBp: 2000 }], 101)).toBeNull();
  });
});
