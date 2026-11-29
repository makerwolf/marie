import { describe, expect, it } from 'vitest';
import { BankParseError } from './errors.js';
import { parseSevdeskTransactions, unreadableCounts } from './sevdesk.js';

const enc = (value: unknown): Uint8Array => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
const row = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: '9001',
  checkAccount: { id: '77', objectName: 'CheckAccount' },
  valueDate: '2025-03-14T00:00:00+01:00',
  entryDate: '2025-03-15T00:00:00+01:00',
  amount: '-12.50',
  paymtPurpose: 'Re 2025-001',
  payeePayerName: 'Muster GmbH',
  payeePayerAcctNo: 'AT61 1904 3002 3457 3201',
  status: '100',
  ...over,
});
const parse = (rows: unknown[], checkAccountId = '77', currency = 'EUR') => parseSevdeskTransactions(enc({ total: rows.length, objects: rows }), { checkAccountId, currency });

describe('sevdesk transaction file', () => {
  it('reads one row: dates as printed, signed minor units, counterparty, reference sevdesk:<id>', () => {
    const statement = parse([row()]);
    expect(statement.format).toBe('sevdesk');
    expect(statement.openingBalance).toBeNull();
    expect(statement.closingBalance).toBeNull();
    expect(statement.accountIban).toBeNull();
    expect(statement.entries).toEqual([
      {
        bookingDate: '2025-03-14',
        valueDate: '2025-03-14',
        amount: -1250,
        currency: 'EUR',
        counterpartyName: 'Muster GmbH',
        counterpartyIban: 'AT611904300234573201',
        remittance: 'Re 2025-001',
        endToEndId: null,
        bankReference: 'sevdesk:9001',
        details: [],
      },
    ]);
    expect(statement.from).toBe('2025-03-14');
    expect(statement.to).toBe('2025-03-14');
  });

  it('takes the calendar date as printed, never converted to UTC', () => {
    const statement = parse([
      row({ id: '1', valueDate: '2025-01-01T00:30:00+02:00' }),
      row({ id: '2', valueDate: '2025-12-31T23:30:00-05:00' }),
      row({ id: '3', valueDate: '2025-06-30T00:00:00Z' }),
    ]);
    expect(statement.entries.map((entry) => entry.bookingDate)).toEqual(['2025-01-01', '2025-12-31', '2025-06-30']);
  });

  it('books on the value date, else on the entry date; the value date stays null then', () => {
    const [onlyEntry, both] = parse([row({ id: '1', valueDate: null }), row({ id: '2', valueDate: '2025-03-10T00:00:00+01:00', entryDate: '2025-03-11T00:00:00+01:00' })]).entries;
    expect(onlyEntry).toMatchObject({ bookingDate: '2025-03-15', valueDate: null });
    expect(both).toMatchObject({ bookingDate: '2025-03-10', valueDate: '2025-03-10' });
  });

  it('turns numbers and numeric strings into minor units without floating-point error', () => {
    const amounts = [19.99, '19.99', '-0.07', 0.07, 1234567.89, '1000', '+5.5', -1e3, '12.500', 4.35, 1.005 * 1000];
    const statement = parse(amounts.map((amount, index) => row({ id: String(index + 1), amount })));
    // 1.005 * 1000 is 1004.9999999999999 as a double: more than two decimals, refused
    expect(statement.entries.map((entry) => entry.amount)).toEqual([1999, 1999, -7, 7, 123456789, 100000, 550, -100000, 1250, 435]);
    expect(unreadableCounts(statement)).toEqual({ bad_amount: 1 });
  });

  it('refuses amounts with more than two decimals, in any notation', () => {
    const statement = parse(['1.005', 0.1 + 0.2, '1e2', 1e-7, '1,50', '', 'abc', true, null, {}, '12.3.4', '--1'].map((amount, index) => row({ id: String(index + 1), amount })));
    expect(statement.entries).toHaveLength(0);
    expect(unreadableCounts(statement)).toEqual({ bad_amount: 12 });
  });

  it('uses the counterparty IBAN only when it looks like one', () => {
    const statement = parse([
      row({ id: '1', payeePayerAcctNo: ' de89 3704 0044 0532 0130 00 ' }),
      row({ id: '2', payeePayerAcctNo: '12345678' }),
      row({ id: '3', payeePayerAcctNo: 'Kontonummer 1' }),
      row({ id: '4', payeePayerAcctNo: null }),
      row({ id: '5', payeePayerAcctNo: 123 }),
    ]);
    expect(statement.entries.map((entry) => entry.counterpartyIban)).toEqual(['DE89370400440532013000', null, null, null, null]);
  });

  it('leaves rows of other check accounts out without counting them, even when they are broken', () => {
    const statement = parse([
      row({ id: '1' }),
      row({ id: '2', checkAccount: { id: '78' } }),
      row({ id: undefined, checkAccount: { id: 78 }, amount: 'x' }),
      row({ id: '4', checkAccount: { id: 77 } }),
      row({ id: '5', checkAccount: null }),
      'junk',
      null,
      [1],
    ]);
    expect(statement.entries.map((entry) => entry.bankReference)).toEqual(['sevdesk:1', 'sevdesk:4']);
    expect(unreadableCounts(statement)).toEqual({});
  });

  it('skips a row that cannot be read and counts it by reason', () => {
    const statement = parse([
      row({ id: '1' }),
      row({ id: undefined }),
      row({ id: '' }),
      row({ id: '3', valueDate: null, entryDate: null }),
      row({ id: '4', valueDate: 'yesterday' }),
      row({ id: '5', valueDate: null, entryDate: '2025-02-30T00:00:00+01:00' }),
      row({ id: '6', amount: 'lots' }),
      row({ id: '7', amount: 0 }),
      row({ id: '8', amount: '0.00' }),
      row({ id: '9', currency: 'USD' }),
      row({ id: '10', currency: 'eur' }),
    ]);
    expect(statement.entries.map((entry) => entry.bankReference)).toEqual(['sevdesk:1', 'sevdesk:10']);
    expect(unreadableCounts(statement)).toEqual({ no_id: 2, no_date: 1, bad_date: 2, bad_amount: 1, zero_amount: 2, wrong_currency: 1 });
  });

  it('keeps every status and drops nothing for a status', () => {
    const statement = parse(['100', '200', '300', '350', '400', 400, null].map((status, index) => row({ id: String(index + 1), status })));
    expect(statement.entries).toHaveLength(7);
  });

  it('refuses a file that is not a transaction file of the export', () => {
    const code = (bytes: Uint8Array) => {
      try {
        parseSevdeskTransactions(bytes, { checkAccountId: '77', currency: 'EUR' });
      } catch (error) {
        return error instanceof BankParseError ? error.code : 'other';
      }
      return 'no error';
    };
    expect(code(enc('{ broken'))).toBe('not_json');
    expect(code(enc('[]'))).toBe('wrong_file_shape');
    expect(code(enc({ total: 0 }))).toBe('wrong_file_shape');
    expect(code(enc({ objects: 'x' }))).toBe('wrong_file_shape');
    expect(code(new Uint8Array([0x7b, 0xff, 0xfe]))).toBe('bad_encoding');
    expect(() => parseSevdeskTransactions(enc({ objects: [] }), { checkAccountId: '', currency: 'EUR' })).toThrow(BankParseError);
    expect(parseSevdeskTransactions(enc({ objects: [] }), { checkAccountId: '77', currency: 'EUR' })).toMatchObject({ entries: [], from: null, to: null });
  });

  it('reads a byte order mark, and a large generated file in reasonable time', () => {
    const rows = Array.from({ length: 60_000 }, (_, index) =>
      row({
        id: String(100_000 + index),
        checkAccount: { id: index % 3 === 0 ? '78' : '77' },
        valueDate: `2024-${String((index % 12) + 1).padStart(2, '0')}-${String((index % 28) + 1).padStart(2, '0')}T00:00:00+01:00`,
        amount: ((index % 2 === 0 ? 1 : -1) * (index + 1)) / 100,
        paymtPurpose: `Zahlung ${index} ${'x'.repeat(60)}`,
      }),
    );
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...enc({ total: rows.length, objects: rows })]);
    expect(bytes.length).toBeGreaterThan(10_000_000);
    const started = Date.now();
    const statement = parseSevdeskTransactions(bytes, { checkAccountId: '77', currency: 'EUR' });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(statement.entries).toHaveLength(40_000);
    expect(new Set(statement.entries.map((entry) => entry.bankReference)).size).toBe(40_000);
    // 100 000 + 1 is index 1: odd, so a debit of 0.02
    expect(statement.entries[0]).toMatchObject({ bankReference: 'sevdesk:100001', amount: -2 });
    expect(unreadableCounts(statement)).toEqual({});
  });
});
