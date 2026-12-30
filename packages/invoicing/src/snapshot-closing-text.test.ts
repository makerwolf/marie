/** The closing text a person types into a document (`footerText`) reaches the page and the e-invoice, apart from the footer text of the profile. */
import { describe, expect, it } from 'vitest';
import { en16931Of, printableOf, type DocumentView, type PrintInput } from './snapshot.js';

const input = (view: Partial<DocumentView>, profile: Record<string, unknown> = {}): PrintInput =>
  ({
    view: {
      type: 'invoice', number: '2026-0001', issueDate: '2026-03-01', serviceFrom: '2026-03-01', serviceTo: '2026-03-01', dueDate: null, currency: 'EUR', language: 'de-AT', priceMode: 'net',
      headerText: null, footerText: null, paymentTerms: null, totals: { net: 0, tax: 0, gross: 0, byRate: [] }, lines: [], cancels: null, ...view,
    },
    organization: { legalName: 'Seller', addressLine1: 'Street 1', postalCode: '1010', city: 'Wien', country: 'XX', vatId: 'XX12345678', ...profile },
    contact: { name: 'Buyer', country: 'XX' },
    notes: [],
    labels: {},
    isDraft: false,
  }) as unknown as PrintInput;

describe('the closing text of a document', () => {
  it.each(['invoice', 'estimate'] as const)('is printed on an %s, apart from the footer text of the profile', (type) => {
    expect(printableOf(input({ type, footerText: 'Danke für den Auftrag.' }, { invoiceFooterText: 'Gerichtsstand Wien' }))).toMatchObject({ closingText: 'Danke für den Auftrag.', footerText: 'Gerichtsstand Wien' });
  });

  it('leaves the printable as it was when it is empty', () => {
    for (const footerText of [null, '', '  \n ']) {
      expect(printableOf(input({ footerText }))).not.toHaveProperty('closingText');
      expect(en16931Of(input({ footerText }), []).invoice).not.toHaveProperty('notes');
    }
  });

  it('is a note of the e-invoice (BT-22), after the legal notes; the footer text of the profile is none', () => {
    const base = input({ footerText: 'Danke für den Auftrag.' }, { invoiceFooterText: 'Gerichtsstand Wien' });
    const notes = [{ key: 'x', texts: { 'de-AT': 'Rechtlicher Hinweis' }, wordingNeedsReview: false }];
    expect(en16931Of({ ...base, notes }, []).invoice?.notes).toEqual(['Rechtlicher Hinweis', 'Danke für den Auftrag.']);
  });
});
