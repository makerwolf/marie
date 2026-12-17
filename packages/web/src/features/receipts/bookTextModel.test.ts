import { describe, expect, it } from 'vitest';
import { bookingTextToSend, defaultBookingText } from './bookTextModel';

const base = { id: 'r-1', supplierName: 'Papier Müller GmbH', documentNumber: 'ER-1', files: [{ originalName: 'scan.pdf' }] } as never;

describe('defaultBookingText', () => {
  it('is the supplier and the number, as the server makes it', () => {
    expect(defaultBookingText(base)).toBe('Papier Müller GmbH ER-1');
    expect(defaultBookingText({ ...(base as object), documentNumber: null } as never)).toBe('Papier Müller GmbH');
    expect(defaultBookingText({ ...(base as object), supplierName: '', documentNumber: 'ER-1' } as never)).toBe('ER-1');
  });
  it('is the file name without both, and the id without a file', () => {
    expect(defaultBookingText({ ...(base as object), supplierName: null, documentNumber: null } as never)).toBe('scan.pdf');
    expect(defaultBookingText({ ...(base as object), supplierName: null, documentNumber: null, files: [] } as never)).toBe('r-1');
  });
  it('stops at 500 characters', () => {
    expect(defaultBookingText({ ...(base as object), supplierName: 'x'.repeat(600) } as never)).toHaveLength(500);
  });
});

describe('bookingTextToSend', () => {
  it('sends nothing for an untouched, blank or equal text', () => {
    expect(bookingTextToSend(undefined, 'A')).toBeUndefined();
    expect(bookingTextToSend('   ', 'A')).toBeUndefined();
    expect(bookingTextToSend('A', 'A')).toBeUndefined();
    expect(bookingTextToSend(' A ', 'A')).toBeUndefined();
  });
  it('sends a changed text, trimmed', () => {
    expect(bookingTextToSend('  Büropapier ', 'A')).toBe('Büropapier');
  });
});
