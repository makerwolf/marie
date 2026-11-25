import { describe, expect, it } from 'vitest';
import { TruthFileSchema } from '../schema.js';
import { breakdownOf, EXCLUSION_REASONS, fileKindOf, opaqueId, parseCents, planImport, splitOf } from './plan.js';

// Made-up data in the shape of the sevdesk export. Nothing here comes from a real account.
function voucher(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    objectName: 'Voucher',
    voucherDate: '2025-03-14T00:00:00+01:00',
    supplierName: 'Beispiel Handels GmbH',
    description: 'RE-1001',
    document: { id: `d${id}`, objectName: 'Document' },
    status: '1000',
    currency: 'EUR',
    creditDebit: 'C',
    voucherType: 'VOU',
    iban: 'AT611904300234573201',
    vatNumber: 'ATU12345675',
    sumNet: '100',
    sumTax: '20',
    sumGross: '120',
    ...overrides,
  };
}

function position(voucherId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { voucher: { id: voucherId, objectName: 'Voucher' }, taxRate: '20', net: '0', isAsset: '0', sum: '100', sumNet: '100', sumTax: '20', sumGross: '120', ...overrides };
}

const TODAY = '2026-11-25';

function plan(vouchers: unknown[], positions: unknown[], files: [string, string][] | 'all' = 'all') {
  const fileMap = new Map<string, string>(files === 'all' ? vouchers.map((v) => [String((v as { id: unknown }).id), `voucher-${(v as { id: unknown }).id}.pdf`]) : files);
  return planImport({ vouchers, positions, files: fileMap, today: TODAY });
}

describe('parseCents', () => {
  it('reads decimal strings exactly', () => {
    expect(parseCents('120')).toBe(12000);
    expect(parseCents('19.99')).toBe(1999);
    expect(parseCents('0.1')).toBe(10);
    expect(parseCents('-5.5')).toBe(-550);
    expect(parseCents('1.2000')).toBe(120);
  });
  it('rejects things that are not amounts or have sub-cent digits', () => {
    expect(parseCents(null)).toBeNull();
    expect(parseCents('abc')).toBeNull();
    expect(parseCents('1.005')).toBeNull();
    expect(parseCents('')).toBeNull();
  });
});

describe('inclusion and exclusion', () => {
  it('includes a plain expense voucher and builds the truth', () => {
    const result = plan([voucher('1')], [position('1')]);
    expect(result.included).toHaveLength(1);
    const doc = result.included[0]!;
    expect(TruthFileSchema.safeParse(doc.truth).success).toBe(true);
    expect(doc.truth).toMatchObject({
      supplierName: 'Beispiel Handels GmbH',
      supplierVatId: 'ATU12345675',
      documentNumber: 'RE-1001',
      issueDate: '2025-03-14',
      currency: 'EUR',
      net: 10000,
      tax: 2000,
      gross: 12000,
      taxBreakdown: [{ rateBp: 2000, base: 10000, tax: 2000 }],
      iban: 'AT611904300234573201',
    });
    expect(doc.id).toBe(opaqueId('1'));
    expect(doc.id).not.toContain('1'.repeat(3));
    expect(doc.suspicious).toEqual([]);
  });

  it('counts every exclusion reason', () => {
    const cases: [string, Record<string, unknown>][] = [
      ['2', { document: null }],
      ['3', { status: '50' }],
      ['4', { creditDebit: 'D' }],
      ['5', { voucherType: 'RV' }],
      ['6', { currency: null }],
      ['7', { currency: 'USD' }],
      ['8', { supplierName: ' ' }],
      ['9', { voucherDate: '2025-02-30T00:00:00+01:00' }],
      ['10', { sumGross: '121' }],
    ];
    const vouchers = [voucher('1'), ...cases.map(([id, o]) => voucher(id, o))];
    const positions = vouchers.map((v) => position(String(v['id'])));
    const result = plan(vouchers, positions);
    expect(result.included.map((d) => d.voucherId)).toEqual(['1']);
    expect(result.excluded).toMatchObject({
      no_document_reference: 1,
      draft: 1,
      not_expense: 1,
      not_plain_voucher: 1,
      currency_missing: 1,
      currency_not_eur: 1,
      no_supplier_name: 1,
      bad_date: 1,
      sums_mismatch: 1,
    });
    const total = EXCLUSION_REASONS.reduce((s, r) => s + result.excluded[r], 0);
    expect(total + result.included.length).toBe(vouchers.length);
  });

  it('excludes vouchers without a file, an unsupported file or without positions', () => {
    const vouchers = [voucher('1'), voucher('2'), voucher('3')];
    const positions = [position('1'), position('2')];
    const result = plan(vouchers, positions, [['1', 'voucher-1.pdf'], ['3', 'voucher-3.pdf']]);
    expect(result.excluded.file_missing).toBe(1); // 2
    expect(result.excluded.no_positions).toBe(1); // 3
    expect(plan([voucher('1')], [position('1')], [['1', 'voucher-1.bin']]).excluded.file_type_unsupported).toBe(1);
  });

  it('excludes all vouchers that share one document, and counts the groups', () => {
    const vouchers = [voucher('1', { document: { id: 'same' } }), voucher('2', { document: { id: 'same' } }), voucher('3')];
    const result = plan(vouchers, vouchers.map((v) => position(String(v['id']))));
    expect(result.excluded.shared_document).toBe(2);
    expect(result.sharedDocumentGroups).toBe(1);
    expect(result.included.map((d) => d.voucherId)).toEqual(['3']);
  });

  it('merges identical duplicate rows but excludes conflicting ones', () => {
    const same = plan([voucher('1'), voucher('1')], [position('1')]);
    expect(same.included).toHaveLength(1);
    expect(same.mergedDuplicateRows).toBe(1);
    expect(same.vouchersSeen).toBe(1);
    const differing = plan([voucher('1'), voucher('1', { supplierName: 'Anders GmbH' })], [position('1')]);
    expect(differing.included).toHaveLength(0);
    expect(differing.excluded.conflicting_duplicate_rows).toBe(2);
  });
});

describe('breakdown from positions', () => {
  it('groups by rate and sums; the net flag and the field "sum" are irrelevant', () => {
    const positions = [
      position('1', { net: '1', sum: '100', sumNet: '100', sumTax: '20', sumGross: '120' }),
      position('1', { net: '0', sum: '120', sumNet: '50', sumTax: '10', sumGross: '60' }), // gross entered, same rate
      position('1', { taxRate: '10', sum: '11', sumNet: '10', sumTax: '1', sumGross: '11' }),
    ];
    const result = breakdownOf(positions as never);
    expect(result?.lines).toEqual([
      { rateBp: 1000, base: 1000, tax: 100 },
      { rateBp: 2000, base: 15000, tax: 3000 },
    ]);
    expect([result?.net, result?.tax, result?.gross]).toEqual([16000, 3100, 19100]);
  });

  it('drops an empty rate when another rate is present, and tags two rates, zero tax and assets', () => {
    const vouchers = [
      voucher('1', { sumNet: '110', sumTax: '21', sumGross: '131' }),
      voucher('2', { sumNet: '50', sumTax: '0', sumGross: '50' }),
      voucher('3'),
    ];
    const positions = [
      position('1'),
      position('1', { taxRate: '10', sumNet: '10', sumTax: '1', sumGross: '11' }),
      position('1', { taxRate: '0', sumNet: '0', sumTax: '0', sumGross: '0' }),
      position('2', { taxRate: '0', sumNet: '50', sumTax: '0', sumGross: '50' }),
      position('3', { isAsset: '1' }),
    ];
    const byVoucher = Object.fromEntries(plan(vouchers, positions).included.map((d) => [d.voucherId, d]));
    expect(byVoucher['1']?.truth.taxBreakdown).toHaveLength(2);
    expect(byVoucher['1']?.dataTags).toEqual(['two_rates']);
    expect(byVoucher['2']?.dataTags).toEqual(['zero_tax']);
    expect(byVoucher['3']?.dataTags).toEqual(['asset']);
  });

  it('rejects positions where net + tax is not gross', () => {
    expect(breakdownOf([position('1', { sumGross: '121' })] as never)).toBeNull();
    expect(plan([voucher('1', { sumGross: '121' })], [position('1', { sumGross: '121' })]).excluded.bad_amount).toBe(1);
  });
});

describe('dates', () => {
  it('uses the calendar date of the voucher in its own offset, not the UTC date', () => {
    const result = plan(
      [voucher('1', { voucherDate: '2025-07-01T00:00:00+02:00' }), voucher('2', { voucherDate: '2025-01-01T00:00:00+01:00' }), voucher('3', { voucherDate: '2025-05-05T23:30:00+02:00' })],
      [position('1'), position('2'), position('3')],
    );
    const dates = Object.fromEntries(result.included.map((d) => [d.voucherId, d.truth.issueDate]));
    expect(dates).toEqual({ '1': '2025-07-01', '2': '2025-01-01', '3': '2025-05-05' });
  });
});

describe('unlabelled fields', () => {
  it('always leaves address, dates, reference, kind and lines unlabelled', () => {
    const doc = plan([voucher('1')], [position('1')]).included[0]!;
    expect(doc.truth.unlabelled).toEqual(['supplierAddress', 'serviceDate', 'dueDate', 'paymentReference', 'documentKind', 'lines']);
  });
  it('marks VAT id, document number and IBAN unlabelled when empty', () => {
    const doc = plan([voucher('1', { vatNumber: '', description: null, iban: '  ' })], [position('1')]).included[0]!;
    expect(doc.truth.unlabelled).toEqual(expect.arrayContaining(['supplierVatId', 'documentNumber', 'iban']));
    expect(doc.truth).toMatchObject({ supplierVatId: null, documentNumber: null, iban: null });
  });
  it('accepts a numeric VAT number as text', () => {
    const doc = plan([voucher('1', { vatNumber: 12345 })], [position('1')]).included[0]!;
    expect(doc.truth.supplierVatId).toBe('12345');
  });
});

describe('suspicious labels', () => {
  it('flags dates out of range, unusual rates, tax that does not match the rate, and zero gross', () => {
    const vouchers = [
      voucher('1', { voucherDate: '1984-03-15T00:00:00+01:00' }),
      voucher('2', { voucherDate: '2027-01-01T00:00:00+01:00' }),
      voucher('3', { sumNet: '100', sumTax: '19', sumGross: '119' }),
      voucher('4', { sumNet: '100', sumTax: '25', sumGross: '125' }),
      voucher('5', { sumNet: '0', sumTax: '0', sumGross: '0' }),
      voucher('6'),
    ];
    const positions = [
      position('1'),
      position('2'),
      position('3', { taxRate: '19', sumTax: '19', sumGross: '119' }),
      position('4', { taxRate: '20', sumTax: '25', sumGross: '125' }),
      position('5', { taxRate: '0', sumNet: '0', sumTax: '0', sumGross: '0' }),
      position('6'),
    ];
    const by = Object.fromEntries(plan(vouchers, positions).included.map((d) => [d.voucherId, d.suspicious]));
    expect(by['1']).toEqual(['date_out_of_range']);
    expect(by['2']).toEqual(['date_out_of_range']);
    expect(by['3']).toEqual(['unusual_tax_rate']);
    expect(by['4']).toEqual(['tax_not_rate_times_base']);
    expect(by['5']).toEqual(['zero_gross']);
    expect(by['6']).toEqual([]);
  });
  it('accepts one cent of rounding per position', () => {
    const v = voucher('1', { sumNet: '10.05', sumTax: '2.02', sumGross: '12.07' });
    const result = plan([v], [position('1', { sumNet: '10.05', sumTax: '2.02', sumGross: '12.07' })]);
    expect(result.included[0]?.suspicious).toEqual([]);
  });
});

describe('split and ids', () => {
  it('is deterministic, independent of order, and roughly 70/30', () => {
    expect(splitOf('4711')).toBe(splitOf('4711'));
    expect(opaqueId('4711')).toBe(opaqueId('4711'));
    expect(opaqueId('4711')).not.toBe(opaqueId('4712'));
    const dev = Array.from({ length: 2000 }, (_, i) => splitOf(String(100000 + i))).filter((s) => s === 'dev').length;
    expect(dev / 2000).toBeGreaterThan(0.65);
    expect(dev / 2000).toBeLessThan(0.75);
  });
  it('classifies file types by extension', () => {
    expect(fileKindOf('voucher-1.pdf')).toBe('pdf');
    expect(fileKindOf('voucher-1.JPG')).toBe('image');
    expect(fileKindOf('voucher-1.png')).toBe('image');
    expect(fileKindOf('voucher-1.zip')).toBeNull();
  });
});
