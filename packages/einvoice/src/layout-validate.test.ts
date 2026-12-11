import { describe, expect, it } from 'vitest';
import { MARIE_STANDARD_LAYOUT } from './layout.js';
import { checkLayout, contrastOnWhite, layoutErrors, type LayoutCheckContext } from './layout-validate.js';
import type { DocumentLayoutV1, FreeFrame } from './layout.js';

const context: LayoutCheckContext = { requiredSellerStatements: ['name', 'address', 'vatId'], hasLogo: true };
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

describe('free positions', () => {
  const sever = (layout: unknown, c = context): string[] => checkLayout(layout, c).map((problem) => `${problem.severity}:${problem.code}:${problem.path}${problem.subject === undefined ? '' : `:${problem.subject}`}`);
  const base: DocumentLayoutV1 = MARIE_STANDARD_LAYOUT;
  const withLetterhead = (letterhead: DocumentLayoutV1['letterhead'], more: Partial<DocumentLayoutV1> = {}): DocumentLayoutV1 => ({ ...base, letterhead, ...more });
  const frame = (change: Partial<FreeFrame> = {}): FreeFrame => ({ anchor: 'left', xMm: 20, yMm: 260, widthMm: 50, maxHeightMm: 20, ...change });
  // The contact block is the only place of the address: no return address line, no address in the footer.
  const onlyContact: Partial<DocumentLayoutV1> = {
    addressField: { ...base.addressField, returnAddressLine: false },
    footer: { ...base.footer, columns: [[{ field: 'name' }], [{ field: 'phone' }]] },
  };

  it('every problem has a severity, and the old ones are errors', () => {
    const problems = checkLayout({ ...base, page: { marginMm: 5 } }, context);
    expect(problems.map((problem) => problem.severity)).toEqual(['error']);
    expect(layoutErrors(problems)).toHaveLength(1);
  });

  it('accepts a free logo and contact inside the letterhead without a problem', () => {
    const layout = withLetterhead({ logo: { ...base.letterhead.logo, free: { anchor: 'right', xMm: 15, yMm: 8 } }, contact: { visible: true, place: 'right', free: { anchor: 'left', xMm: 20, yMm: 8, widthMm: 60, maxHeightMm: 30 } } });
    expect(sever(layout)).toEqual([]);
  });

  it('refuses a free element that is not completely inside its area', () => {
    const beyondPage = withLetterhead({ logo: { place: 'left', widthMm: 60, heightMm: 20, free: { anchor: 'left', xMm: 160, yMm: 8 } }, contact: { visible: false, place: 'right' } });
    expect(sever(beyondPage)).toEqual(['error:outside_area:letterhead.logo.free:logo']);
    // Form B: the return address line begins at 45 mm; a logo that reaches down to 48 mm covers the address field.
    const intoWindow = withLetterhead({ logo: { place: 'left', widthMm: 60, heightMm: 20, free: { anchor: 'left', xMm: 20, yMm: 28 } }, contact: { visible: false, place: 'right' } });
    expect(sever(intoWindow)).toEqual(['error:outside_area:letterhead.logo.free:logo']);
    // Form A ends the letterhead at 27 mm.
    const formA = withLetterhead({ logo: { place: 'left', widthMm: 60, heightMm: 12, free: { anchor: 'left', xMm: 20, yMm: 20 } }, contact: { visible: false, place: 'right' } }, { addressField: { ...base.addressField, form: 'A' } });
    expect(sever(formA)).toEqual(['error:outside_area:letterhead.logo.free:logo']);
    expect(sever({ ...formA, letterhead: { ...formA.letterhead, logo: { ...formA.letterhead.logo, free: { anchor: 'left', xMm: 20, yMm: 15 } } } })).toEqual([]);
    // A footer frame that leaves the band.
    expect(sever({ ...base, footer: { ...base.footer, columnFrames: [frame({ yMm: 200 })] } })).toEqual(['error:outside_area:footer.columnFrames.0:footerColumn.0']);
    expect(sever({ ...base, footer: { ...base.footer, columnFrames: [frame({ yMm: 280, maxHeightMm: 20 })] } })).toEqual(['error:outside_area:footer.columnFrames.0:footerColumn.0']);
  });

  it('refuses a free element that covers what prints a required statement', () => {
    const over = withLetterhead(
      { logo: { place: 'left', widthMm: 40, heightMm: 15, free: { anchor: 'right', xMm: 20, yMm: 10 } }, contact: { visible: true, place: 'right' } },
      onlyContact,
    );
    expect(sever(over)).toEqual(['error:covers_required:letterhead.logo.free:logo+contact']);
    // The same overlap is a warning when the address stands elsewhere too (the return address line).
    expect(sever({ ...over, addressField: { ...over.addressField, returnAddressLine: true } })).toEqual(['warning:elements_overlap:letterhead.logo.free:logo+contact']);
    // A free contact block over a business name that stands in place of the logo.
    const nameBox = withLetterhead({ logo: { place: 'left', widthMm: 60, heightMm: 20 }, contact: { visible: true, place: 'right', free: { anchor: 'left', xMm: 20, yMm: 8, widthMm: 60, maxHeightMm: 20 } } }, {
      addressField: { ...base.addressField, returnAddressLine: false },
      footer: { ...base.footer, columns: [[{ field: 'address' }]] },
    });
    expect(sever(nameBox, { ...context, hasLogo: false })).toEqual(['error:covers_required:letterhead.contact.free:logo+contact']);
  });

  it('refuses two footer frames that overlap when one holds a required statement, and warns otherwise', () => {
    const columns = [[{ field: 'companyRegister' as const }], [{ field: 'phone' as const }], [{ field: 'email' as const }]];
    const overlapping = { ...base, footer: { ...base.footer, columns, columnFrames: [frame(), frame({ xMm: 40 }), null] } };
    const required: LayoutCheckContext = { ...context, requiredSellerStatements: ['name', 'address', 'vatId', 'companyRegister'] };
    // name and address stand in the return address line; only the register number is footer-only
    expect(sever(overlapping, required)).toEqual(['error:covers_required:footer.columnFrames.0:footerColumn.0+footerColumn.1']);
    expect(sever(overlapping)).toEqual(['warning:elements_overlap:footer.columnFrames.0:footerColumn.0+footerColumn.1']);
    // A free frame over a placed column.
    const overPlaced = { ...base, footer: { ...base.footer, columns, columnFrames: [null, null, frame({ xMm: 20, yMm: 270, maxHeightMm: 10 })] } };
    expect(sever(overPlaced, required)).toEqual(['error:covers_required:footer.columnFrames.2:footerColumn.0+footerColumn.2']);
  });

  it('judges a free element by its frame, not by its place', () => {
    const sameSide = withLetterhead({ logo: { place: 'right', widthMm: 60, heightMm: 20, free: { anchor: 'left', xMm: 20, yMm: 8 } }, contact: { visible: true, place: 'right' } });
    expect(sever(sameSide)).toEqual([]);
    const formA = { ...sameSide, addressField: { ...sameSide.addressField, form: 'A' as const } };
    // 20 mm high on form A: the box reaches down to 28 mm, the area ends at 27 mm; the old height rule of a placed logo does not apply.
    expect(sever(formA)).toEqual(['error:outside_area:letterhead.logo.free:logo']);
    const contactOnWindowSide = withLetterhead({ logo: { place: 'right', widthMm: 50, heightMm: 12 }, contact: { visible: true, place: 'left', free: { anchor: 'left', xMm: 20, yMm: 5, widthMm: 60, maxHeightMm: 20 } } }, { addressField: { ...base.addressField, form: 'A' } });
    expect(sever(contactOnWindowSide)).toEqual([]);
  });

  it('keeps the numbers of a frame in range', () => {
    const layout = withLetterhead(
      { logo: { ...base.letterhead.logo, free: { anchor: 'middle' as never, xMm: -1, yMm: 8 } }, contact: { visible: true, place: 'right', free: { anchor: 'left', xMm: 20, yMm: 8, widthMm: 19, maxHeightMm: 4 } } },
      { footer: { ...base.footer, columnFrames: [null, null, null, frame()] } },
    );
    expect(codes(layout)).toEqual([
      'unknown_value:letterhead.logo.free.anchor',
      'value_out_of_range:letterhead.logo.free.xMm',
      'value_out_of_range:letterhead.contact.free.widthMm',
      'value_out_of_range:letterhead.contact.free.maxHeightMm',
      'value_out_of_range:footer.columnFrames',
    ]);
  });
});

describe('contrastOnWhite', () => {
  it('is 21 for black and 1 for white', () => {
    expect(contrastOnWhite('#000000')).toBeCloseTo(21, 5);
    expect(contrastOnWhite('#ffffff')).toBeCloseTo(1, 5);
    expect(contrastOnWhite('red')).toBeUndefined();
  });

  describe('a letter paper (slice 6)', () => {
    const paper = { hasFollowing: false, ratio: 297 / 210 };
    const withPaper = (extra: object = {}, statesSeller = false): DocumentLayoutV1 =>
      ({ ...MARIE_STANDARD_LAYOUT, addressField: { ...MARIE_STANDARD_LAYOUT.addressField, returnAddressLine: false }, letterPaper: { followingPages: 'same', statesSeller }, ...extra }) as DocumentLayoutV1;

    it('takes the statement of the person for the seller statements the footer and the letterhead would have carried', () => {
      const ctx: LayoutCheckContext = { requiredSellerStatements: ['name', 'address', 'vatId', 'companyRegister'], hasLogo: true, letterPaper: paper };
      expect(codes(withPaper({}, true), ctx)).toEqual([]);
      // without the statement and without a return address line nothing carries the name, the address and the register number
      expect(codes(withPaper({}, false), ctx)).toEqual([
        'seller_statement_missing:letterPaper.statesSeller:name',
        'seller_statement_missing:letterPaper.statesSeller:address',
        'seller_statement_missing:letterPaper.statesSeller:companyRegister',
      ]);
      // the return address line still prints name and address
      const line = { ...withPaper({}, false), addressField: { ...MARIE_STANDARD_LAYOUT.addressField, returnAddressLine: true } };
      expect(codes(line, ctx)).toEqual(['seller_statement_missing:letterPaper.statesSeller:companyRegister']);
      // without a paper the footer carries them as before
      expect(codes({ ...MARIE_STANDARD_LAYOUT, footer: { ...MARIE_STANDARD_LAYOUT.footer, columns: [[{ field: 'name' }, { field: 'address' }]] } }, { requiredSellerStatements: ['name', 'address', 'companyRegister'], hasLogo: true })).toEqual(['seller_statement_missing:footer.columns:companyRegister']);
    });

    it('skips the rules of logo, contact and footer while a paper is set', () => {
      const collide = { ...withPaper({}, true), letterhead: { logo: { place: 'right', widthMm: 60, heightMm: 20 }, contact: { visible: true, place: 'right' } } };
      const ctx: LayoutCheckContext = { requiredSellerStatements: ['name'], hasLogo: true, letterPaper: paper };
      expect(codes(collide, ctx)).toEqual([]);
      expect(codes(collide, { ...ctx, letterPaper: undefined })).toEqual(['places_collide:letterhead.contact.place']);
      const outside = { ...withPaper({}, true), letterhead: { logo: { place: 'left', widthMm: 60, heightMm: 20, free: { anchor: 'left', xMm: 170, yMm: 10 } }, contact: { visible: false, place: 'right' } } };
      expect(codes(outside, ctx)).toEqual([]);
      expect(codes(outside, { ...ctx, letterPaper: undefined })).toEqual(['outside_area:letterhead.logo.free:logo']);
    });

    it('warns when the ratio of an image is not A4 (more than 2 % off) and when the own following image is missing', () => {
      const ctx = (letterPaper: LayoutCheckContext['letterPaper']): LayoutCheckContext => ({ requiredSellerStatements: ['name'], hasLogo: false, letterPaper });
      expect(codes(withPaper({}, true), ctx({ hasFollowing: false, ratio: 1 }))).toEqual(['letter_paper_ratio:letterPaper:first']);
      expect(checkLayout(withPaper({}, true), ctx({ hasFollowing: false, ratio: 1 }))[0]?.severity).toBe('warning');
      expect(codes(withPaper({}, true), ctx({ hasFollowing: false, ratio: 1.43 }))).toEqual([]);
      expect(codes(withPaper({}, true), ctx({ hasFollowing: false }))).toEqual([]);
      const own = { ...withPaper({}, true), letterPaper: { followingPages: 'own', statesSeller: true } };
      expect(codes(own, ctx({ hasFollowing: false, ratio: 1.414 }))).toEqual(['letter_paper_following_missing:letterPaper.followingPages']);
      expect(codes(own, ctx({ hasFollowing: true, ratio: 1.414, followingRatio: 0.7 }))).toEqual(['letter_paper_ratio:letterPaper:following']);
      // the following image does not matter in mode `same`
      expect(codes(withPaper({}, true), ctx({ hasFollowing: true, ratio: 1.414, followingRatio: 0.7 }))).toEqual([]);
    });

    it('refuses settings that are no settings', () => {
      expect(codes({ ...MARIE_STANDARD_LAYOUT, letterPaper: { followingPages: 'both', statesSeller: 'yes' } })).toEqual(['unknown_value:letterPaper.followingPages', 'unknown_value:letterPaper.statesSeller']);
      expect(codes({ ...MARIE_STANDARD_LAYOUT, letterPaper: 3 })).toEqual(['unknown_value:letterPaper']);
    });
  });
});
