import { describe, expect, it } from 'vitest';
import { parseSafeInteger } from './connection.js';

describe('parseSafeInteger', () => {
  it('accepts zero, positive, and negative integers up to the safe integer limits', () => {
    expect(parseSafeInteger('0')).toBe(0);
    expect(parseSafeInteger('-0')).toBe(0);
    expect(Object.is(parseSafeInteger('-0'), 0)).toBe(true);
    expect(parseSafeInteger('42')).toBe(42);
    expect(parseSafeInteger('-12345')).toBe(-12345);
    expect(parseSafeInteger(String(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
    expect(parseSafeInteger(String(Number.MIN_SAFE_INTEGER))).toBe(Number.MIN_SAFE_INTEGER);
    expect(parseSafeInteger(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
    expect(parseSafeInteger(Number.MIN_SAFE_INTEGER)).toBe(Number.MIN_SAFE_INTEGER);
    expect(parseSafeInteger(-99)).toBe(-99);
  });

  it('throws RangeError above MAX_SAFE_INTEGER and below MIN_SAFE_INTEGER', () => {
    const overMax = (BigInt(Number.MAX_SAFE_INTEGER) + 1n).toString();
    const underMin = (BigInt(Number.MIN_SAFE_INTEGER) - 1n).toString();
    expect(() => parseSafeInteger(overMax)).toThrow(RangeError);
    expect(() => parseSafeInteger(underMin)).toThrow(RangeError);
    expect(() => parseSafeInteger('9999999999999999999999999999')).toThrow(RangeError);
    expect(() => parseSafeInteger(Number.MAX_SAFE_INTEGER + 1)).toThrow(RangeError);
    expect(() => parseSafeInteger(Number.MIN_SAFE_INTEGER - 1)).toThrow(RangeError);
  });

  it('returns 0 for null and undefined (empty SQL SUM)', () => {
    expect(parseSafeInteger(null)).toBe(0);
    expect(parseSafeInteger(undefined)).toBe(0);
  });

  it('rejects empty strings, non-integers, and non-numeric text', () => {
    expect(() => parseSafeInteger('')).toThrow(RangeError);
    expect(() => parseSafeInteger('   ')).toThrow(RangeError);
    expect(() => parseSafeInteger('12.5')).toThrow(RangeError);
    expect(() => parseSafeInteger('12.0')).toThrow(RangeError);
    expect(() => parseSafeInteger('abc')).toThrow(RangeError);
    expect(() => parseSafeInteger(1.5)).toThrow(RangeError);
    expect(() => parseSafeInteger(Number.NaN)).toThrow(RangeError);
    expect(() => parseSafeInteger(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
