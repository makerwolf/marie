import { describe, expect, it } from 'vitest';
import { compareSuppliers, duplicateReason, findDuplicates, normalizeDocumentNumber, type DuplicateCandidate, type DuplicateSubject } from './duplicates.js';

const base: DuplicateSubject = {
  id: 'a',
  direction: 'expense',
  supplierName: 'Muster Handels GmbH',
  supplierVatId: 'ATU12345678',
  documentNumber: 'RE-2026-001',
  issueDate: '2026-03-01',
  grossTotal: 12000,
  currency: 'EUR',
};
const other = (patch: Partial<DuplicateSubject> = {}): DuplicateSubject => ({ ...base, id: 'b', ...patch });

describe('compareSuppliers', () => {
  it('lets two VAT ids decide, ignoring case, spaces and punctuation', () => {
    expect(compareSuppliers({ supplierName: 'X', supplierVatId: 'ATU 1234.5678' }, { supplierName: 'Y', supplierVatId: 'atu12345678' })).toBe('same');
    expect(compareSuppliers({ supplierName: 'X', supplierVatId: 'ATU12345678' }, { supplierName: 'X', supplierVatId: 'ATU87654321' })).toBe('different');
  });
  it('compares names when a VAT id is missing on a side', () => {
    expect(compareSuppliers({ supplierName: 'Muster Handels GmbH', supplierVatId: null }, { supplierName: 'MUSTER HANDELS', supplierVatId: 'ATU1' })).toBe('same');
    expect(compareSuppliers({ supplierName: 'Muster Handels', supplierVatId: null }, { supplierName: 'Beispiel Bau', supplierVatId: null })).toBe('different');
  });
  it('is unknown when a side has neither', () => {
    expect(compareSuppliers({ supplierName: null, supplierVatId: null }, { supplierName: 'Muster', supplierVatId: null })).toBe('unknown');
    expect(compareSuppliers({ supplierName: 'Muster', supplierVatId: 'ATU1' }, { supplierName: null, supplierVatId: null })).toBe('unknown');
  });
});

describe('duplicateReason', () => {
  it('does not report the same number when both issue dates are set and differ (a monthly bill)', () => {
    expect(duplicateReason(base, other({ issueDate: '2026-04-01', grossTotal: null }))).toBeNull();
  });
  it('keeps the same number when a date is missing', () => {
    expect(duplicateReason(base, other({ issueDate: null }))).toBe('same_number');
    expect(duplicateReason({ ...base, issueDate: null }, other())).toBe('same_number');
  });
  it('never takes two receipts of one series for different periods as one document', () => {
    const a = { ...base, documentNumber: null, series: { id: 's1' }, seriesPeriod: '2026-01-01' };
    expect(duplicateReason(a, { ...a, id: 'b', seriesPeriod: '2026-02-01' })).toBeNull();
  });
  it('still reports the same values in the same period of a series', () => {
    const a = { ...base, documentNumber: null, series: { id: 's1' }, seriesPeriod: '2026-01-01' };
    expect(duplicateReason(a, { ...a, id: 'b' })).toBe('same_values');
  });
  it('finds the same number of the same supplier, whatever the spaces and case', () => {
    expect(duplicateReason(base, other({ documentNumber: 're- 2026-001', issueDate: null, grossTotal: null }))).toBe('same_number');
  });
  it('does not take the same number of another supplier', () => {
    expect(duplicateReason(base, other({ supplierVatId: 'ATU99999999', supplierName: 'Beispiel Bau', issueDate: null, grossTotal: null }))).toBeNull();
  });
  it('does not take the same number when the supplier is unknown (no values either)', () => {
    expect(duplicateReason(base, other({ supplierName: null, supplierVatId: null, issueDate: null, grossTotal: null }))).toBeNull();
  });
  it('finds equal date, gross and currency, with or without numbers', () => {
    expect(duplicateReason(base, other({ documentNumber: null }))).toBe('same_values');
    expect(duplicateReason({ ...base, documentNumber: null }, other({ documentNumber: null, supplierName: null, supplierVatId: null }))).toBe('same_values');
  });
  it('lets same_number win', () => {
    expect(duplicateReason(base, other())).toBe('same_number');
  });
  it('refuses equal values with different numbers or a different supplier', () => {
    expect(duplicateReason(base, other({ documentNumber: 'RE-2026-002' }))).toBeNull();
    expect(duplicateReason(base, other({ supplierVatId: 'ATU99999999', documentNumber: null }))).toBeNull();
  });
  it('needs date, gross and currency on both sides', () => {
    expect(duplicateReason(base, other({ documentNumber: null, grossTotal: null }))).toBeNull();
    expect(duplicateReason(base, other({ documentNumber: null, currency: 'USD' }))).toBeNull();
    expect(duplicateReason(base, other({ documentNumber: null, issueDate: '2026-03-02' }))).toBeNull();
  });
  it('never matches itself or another direction', () => {
    expect(duplicateReason(base, { ...base })).toBeNull();
    expect(duplicateReason(base, other({ direction: 'income' }))).toBeNull();
  });
});

describe('findDuplicates', () => {
  it('keeps the matches only, with their reason', () => {
    const candidates: DuplicateCandidate[] = [
      { ...other(), status: 'booked', kind: 'invoice' },
      { ...other({ id: 'c', documentNumber: 'X', issueDate: '2026-01-01' }), status: 'inbox', kind: 'invoice' },
    ];
    expect(findDuplicates(base, candidates)).toEqual([expect.objectContaining({ receiptId: 'b', reason: 'same_number', status: 'booked' })]);
  });
  it('normalises numbers', () => {
    expect(normalizeDocumentNumber(' a b\t1 ')).toBe('AB1');
    expect(normalizeDocumentNumber('  ')).toBeNull();
  });
});
