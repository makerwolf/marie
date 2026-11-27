import { describe, expect, it } from 'vitest';
import { activitySubject } from './agents.js';

describe('activitySubject', () => {
  it('finds the record a command worked on from its recorded output', () => {
    expect(activitySubject('journal.post', { id: 'e-1' })).toEqual({ kind: 'journal_entry', id: 'e-1' });
    expect(activitySubject('booking.record_expense', { entry: { id: 'e-2' } })).toEqual({ kind: 'journal_entry', id: 'e-2' });
    expect(activitySubject('receipt.update', { id: 'r-1' })).toEqual({ kind: 'receipt', id: 'r-1' });
    expect(activitySubject('invoice.draft.create', { id: 'i-1' })).toEqual({ kind: 'invoice', id: 'i-1' });
    expect(activitySubject('invoice.issue', { id: 'i-2' })).toEqual({ kind: 'invoice', id: 'i-2' });
    // A cancellation is about the invoice it cancels; a payment about the invoice it was paid on.
    expect(activitySubject('invoice.cancel', { cancellation: { id: 'c-1' }, original: { id: 'i-3' } })).toEqual({ kind: 'invoice', id: 'i-3' });
    expect(activitySubject('invoice.record_payment', { document: { id: 'i-4' }, entry: { id: 'e-9' } })).toEqual({ kind: 'invoice', id: 'i-4' });
    expect(activitySubject('invoice.reopen', { document: { id: 'i-5' }, episode: { id: 'ep-1' } })).toEqual({ kind: 'invoice', id: 'i-5' });
    expect(activitySubject('invoice.reopen.cancel', { document: { id: 'i-5' }, episode: { id: 'ep-1' } })).toEqual({ kind: 'invoice', id: 'i-5' });
    expect(activitySubject('contact.create', { contact: { id: 'k-1' } })).toEqual({ kind: 'contact', id: 'k-1' });
  });

  it('gives nothing for unknown commands and outputs', () => {
    expect(activitySubject('made.up', { id: 'x' })).toBeNull();
    expect(activitySubject('invoice.issue', null)).toBeNull();
    expect(activitySubject('invoice.cancel', { original: {} })).toBeNull();
  });
});
