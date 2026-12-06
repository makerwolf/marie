import { describe, expect, it } from 'vitest';
import { ScanToPayError, formatScanToPayAmount, scanToPayMatrix, scanToPayPayload } from './scan-to-pay.js';

const base = { name: 'Max Muster e.U.', iban: 'AT61 1904 3002 3457 3201', amountMinor: 184_60, currency: 'EUR', remittance: '2026-0042' };

describe('the ScanToPay payload (EPC/PSA BCD 002)', () => {
  it('writes one element per line, an empty BIC line, empty purpose and reference lines and no line ending at the end', () => {
    const payload = scanToPayPayload(base);
    expect(payload).toBe(['BCD', '002', '1', 'SCT', '', 'Max Muster e.U.', 'AT611904300234573201', 'EUR184.6', '', '', '2026-0042'].join('\n'));
    expect(payload.endsWith('\n')).toBe(false);
    expect(payload).not.toContain('\r');
  });

  it('writes the BIC when the profile has one', () => {
    expect(scanToPayPayload({ ...base, bic: 'BKAUATWW' }).split('\n')[4]).toBe('BKAUATWW');
  });

  it('formats the amount without leading or trailing zeros', () => {
    expect(formatScanToPayAmount(184_60)).toBe('EUR184.6');
    expect(formatScanToPayAmount(184_00)).toBe('EUR184');
    expect(formatScanToPayAmount(5)).toBe('EUR0.05');
    expect(formatScanToPayAmount(1)).toBe('EUR0.01');
    expect(formatScanToPayAmount(1_234_56)).toBe('EUR1234.56');
    expect(formatScanToPayAmount(99_999_999_999)).toBe('EUR999999999.99');
  });

  it('cuts the receiver name at 70 characters', () => {
    const payload = scanToPayPayload({ ...base, name: 'ä'.repeat(100) });
    expect(Array.from(payload.split('\n')[5] as string)).toHaveLength(70);
  });

  it('refuses another currency, an amount of 0 or less or above the limit, and a missing IBAN', () => {
    expect(() => scanToPayPayload({ ...base, currency: 'USD' })).toThrow(ScanToPayError);
    expect(() => scanToPayPayload({ ...base, amountMinor: 0 })).toThrow(ScanToPayError);
    expect(() => scanToPayPayload({ ...base, amountMinor: -5 })).toThrow(ScanToPayError);
    expect(() => scanToPayPayload({ ...base, amountMinor: 100_000_000_000 })).toThrow(ScanToPayError);
    expect(() => scanToPayPayload({ ...base, iban: ' ' })).toThrow(ScanToPayError);
  });

  it('stays within 331 bytes or refuses', () => {
    const longest = scanToPayPayload({ ...base, name: '€'.repeat(70), bic: 'BKAUATWWXXX', remittance: 'x'.repeat(20) });
    expect(Buffer.byteLength(longest, 'utf8')).toBeLessThanOrEqual(331);
    expect(() => scanToPayPayload({ ...base, name: '€'.repeat(70), remittance: '€'.repeat(100) })).toThrow(/331/);
  });
});

describe('the ScanToPay matrix', () => {
  it('is a square QR code of at most version 13', () => {
    const matrix = scanToPayMatrix(scanToPayPayload({ ...base, name: '€'.repeat(70), bic: 'BKAUATWWXXX', remittance: 'x'.repeat(60) }));
    expect(matrix.length).toBeGreaterThanOrEqual(21);
    expect(matrix.length).toBeLessThanOrEqual(69);
    expect(matrix.every((row) => row.length === matrix.length)).toBe(true);
    // the finder pattern at the top left: a dark row of 7 modules
    expect(matrix[0]!.slice(0, 7).every(Boolean)).toBe(true);
  });
});
