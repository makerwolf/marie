import { describe, expect, it } from 'vitest';
import { infoBlockShowsSellerId, LEGACY_PAGE_LAYOUT, MARIE_STANDARD_LAYOUT, withCurrentColumns, checkLayout, type DocumentLayoutV1 } from './index.js';

const context = { requiredSellerStatements: ['name', 'address', 'vatId'] as const, hasLogo: true };
const withFooter = (columns: DocumentLayoutV1['footer']['columns'], sellerIdsOnce: boolean | null = true): DocumentLayoutV1 => ({
  ...MARIE_STANDARD_LAYOUT,
  footer: { ...MARIE_STANDARD_LAYOUT.footer, columns },
  infoBlock: sellerIdsOnce === null ? undefined : { sellerIdsOnce },
});

describe('seller ids in the information block', () => {
  it('leaves out what the footer shows', () => {
    expect(infoBlockShowsSellerId(MARIE_STANDARD_LAYOUT, 'vatId', true)).toBe(false);
    expect(infoBlockShowsSellerId(MARIE_STANDARD_LAYOUT, 'taxNumber', true)).toBe(false);
  });
  it('keeps what the footer lacks', () => {
    const layout = withFooter([[{ field: 'name' }, { field: 'vatId' }]]);
    expect(infoBlockShowsSellerId(layout, 'vatId', true)).toBe(false);
    expect(infoBlockShowsSellerId(layout, 'taxNumber', true)).toBe(true);
    expect(infoBlockShowsSellerId(withFooter([[{ field: 'name' }]]), 'vatId', true)).toBe(true);
  });
  it('keeps both when no footer is printed (letter paper)', () => {
    expect(infoBlockShowsSellerId(MARIE_STANDARD_LAYOUT, 'vatId', false)).toBe(true);
  });
  it('keeps both in a frozen layout without the field, and on the legacy page', () => {
    expect(infoBlockShowsSellerId(withFooter(MARIE_STANDARD_LAYOUT.footer.columns, null), 'vatId', true)).toBe(true);
    expect(infoBlockShowsSellerId(withFooter(MARIE_STANDARD_LAYOUT.footer.columns, false), 'vatId', true)).toBe(true);
    expect(infoBlockShowsSellerId(LEGACY_PAGE_LAYOUT, 'vatId', true)).toBe(true);
    expect(infoBlockShowsSellerId(undefined, 'vatId', true)).toBe(true);
  });
  it('gives a stored layout without the field the new behaviour, and keeps an explicit value', () => {
    const { infoBlock: _drop, ...old } = MARIE_STANDARD_LAYOUT;
    const read = (value: object): DocumentLayoutV1 => withCurrentColumns(value) as DocumentLayoutV1;
    expect(read(old).infoBlock).toEqual({ sellerIdsOnce: true });
    expect(read({ ...old, infoBlock: { arrangement: 'beside' } }).infoBlock).toEqual({ arrangement: 'beside', sellerIdsOnce: true });
    expect(read({ ...old, infoBlock: { sellerIdsOnce: false } }).infoBlock).toEqual({ sellerIdsOnce: false });
  });
  it('is accepted by the validator, and a non-boolean is refused', () => {
    expect(checkLayout(MARIE_STANDARD_LAYOUT, context)).toEqual([]);
    expect(checkLayout({ ...MARIE_STANDARD_LAYOUT, infoBlock: { sellerIdsOnce: 'yes' } }, context).map((problem) => problem.path)).toEqual(['infoBlock.sellerIdsOnce']);
  });
});
