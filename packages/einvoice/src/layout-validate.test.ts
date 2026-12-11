import { describe, expect, it } from 'vitest';
import { MARIE_STANDARD_LAYOUT } from './layout.js';
import { checkLayout, contrastOnWhite } from './layout-validate.js';

const context = { requiredSellerStatements: ['name', 'address', 'vatId'] as const, hasLogo: true };
const codes = (layout: unknown, c = context): string[] => checkLayout(layout, c).map((problem) => `${problem.code}:${problem.path}${problem.subject === undefined ? '' : `:${problem.subject}`}`);

describe('checkLayout', () => {
  it('accepts the built-in layout', () => {
    expect(codes(MARIE_STANDARD_LAYOUT)).toEqual([]);
  });

  it('refuses data that is no layout of a known version', () => {
    expect(codes(null)).toEqual(['schema_version_unknown:schemaVersion']);
    expect(codes({ ...MARIE_STANDARD_LAYOUT, schemaVersion: 2 })).toEqual(['schema_version_unknown:schemaVersion']);
  });

  it('refuses a table without a locked column and a column named twice', () => {
    expect(codes({ ...MARIE_STANDARD_LAYOUT, table: { columns: ['description', 'quantity', 'quantity', 'unitPrice', 'amount'] } })).toEqual([
      'column_twice:table.columns.2:quantity',
      'column_missing:table.columns:vatRate',
    ]);
  });

  it('refuses sizes out of range, an unknown font and a pale accent colour', () => {
    const layout = { ...MARIE_STANDARD_LAYOUT, page: { marginMm: 5 }, type: { baseFont: 'comic', baseSizePt: 14, accentColor: '#ffee00' } };
    expect(codes(layout)).toEqual(['value_out_of_range:page.marginMm', 'unknown_value:type.baseFont', 'value_out_of_range:type.baseSizePt', 'contrast_too_low:type.accentColor']);
  });

  it('refuses logo and contact block on the same place', () => {
    const layout = { ...MARIE_STANDARD_LAYOUT, letterhead: { logo: { place: 'right', widthMm: 60, heightMm: 20 }, contact: { visible: true, place: 'right' } } };
    expect(codes(layout)).toEqual(['places_collide:letterhead.contact.place']);
  });

  it('refuses a layout that prints the name of the business nowhere', () => {
    const layout = {
      ...MARIE_STANDARD_LAYOUT,
      addressField: { ...MARIE_STANDARD_LAYOUT.addressField, returnAddressLine: false },
      footer: { ...MARIE_STANDARD_LAYOUT.footer, columns: [[{ field: 'iban' }, { text: 'Danke' }]] },
    };
    expect(codes(layout)).toEqual(['seller_statement_missing:footer.columns:name']);
    // Without a logo the letterhead prints the name.
    expect(codes(layout, { ...context, hasLogo: false })).toEqual([]);
    const noContact = { ...layout, letterhead: { ...layout.letterhead, contact: { visible: false, place: 'right' } } };
    expect(codes(noContact)).toEqual(['seller_statement_missing:footer.columns:name', 'seller_statement_missing:footer.columns:address']);
  });

  it('keeps the letterhead of form A out of the window', () => {
    const formA = { ...MARIE_STANDARD_LAYOUT, addressField: { ...MARIE_STANDARD_LAYOUT.addressField, form: 'A' } };
    expect(codes(formA)).toEqual(['value_out_of_range:letterhead.logo.heightMm']);
    const low = { ...formA, letterhead: { logo: { place: 'right', widthMm: 50, heightMm: 12 }, contact: { visible: true, place: 'left' } } };
    expect(codes(low)).toEqual(['places_collide:letterhead.contact.place']);
    expect(codes({ ...low, letterhead: { logo: { place: 'left', widthMm: 50, heightMm: 12 }, contact: { visible: true, place: 'right' } } })).toEqual([]);
  });

  it('refuses footer items that are neither a field nor a text', () => {
    const layout = { ...MARIE_STANDARD_LAYOUT, footer: { ...MARIE_STANDARD_LAYOUT.footer, columns: [[{ field: 'name' }, { field: 'salary' }, { text: '' }]] } };
    expect(codes(layout)).toEqual(['unknown_value:footer.columns.0.1', 'value_out_of_range:footer.columns.0.2']);
  });
});

describe('contrastOnWhite', () => {
  it('is 21 for black and 1 for white', () => {
    expect(contrastOnWhite('#000000')).toBeCloseTo(21, 5);
    expect(contrastOnWhite('#ffffff')).toBeCloseTo(1, 5);
    expect(contrastOnWhite('red')).toBeUndefined();
  });
});
