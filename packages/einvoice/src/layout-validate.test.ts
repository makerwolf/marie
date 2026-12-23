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

  it('refuses keys the layout does not define, at every level', () => {
    const layout = {
      ...MARIE_STANDARD_LAYOUT,
      extra: 1,
      page: { marginMm: 20, junk: 'x' },
      letterhead: { logo: { ...MARIE_STANDARD_LAYOUT.letterhead.logo, free: { anchor: 'left', xMm: 10, yMm: 10, widthMm: 5 } }, contact: MARIE_STANDARD_LAYOUT.letterhead.contact },
      footer: { ...MARIE_STANDARD_LAYOUT.footer, columns: [[{ field: 'name', note: 'x' }, { field: 'address' }]] },
      deviations: { invoice: { table: { columns: MARIE_STANDARD_LAYOUT.table.columns, more: 1 }, other: 1 } },
    };
    expect(codes(layout)).toEqual([
      'unknown_value:extra',
      'unknown_value:page.junk',
      'unknown_value:letterhead.logo.free.widthMm',
      'unknown_value:deviations.invoice.other',
      'unknown_value:deviations.invoice.table.more',
      'unknown_value:footer.columns.0.0.note',
    ]);
    // A layout already stored may still be copied or restored.
    expect(codes(layout, { ...context, allowUnknownKeys: true })).toEqual([]);
  });

  it('refuses a layout above the size limit', () => {
    const big = { ...MARIE_STANDARD_LAYOUT, table: { columns: [...MARIE_STANDARD_LAYOUT.table.columns, ...Array.from({ length: 10000 }, () => 'position')] } };
    expect(codes(big)).toEqual(['value_out_of_range:']);
    expect(JSON.stringify(MARIE_STANDARD_LAYOUT).length).toBeLessThan(2000);
  });

  it('refuses a table without a locked column and a column named twice', () => {
    expect(codes({ ...MARIE_STANDARD_LAYOUT, table: { columns: ['description', 'quantityUnit', 'quantityUnit', 'amount'] } })).toEqual([
      'column_twice:table.columns.2:quantityUnit',
      'column_missing:table.columns:unitPrice',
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

describe('the alignment of the footer columns', () => {
  const footer = (columnAlign: unknown): unknown => ({ ...MARIE_STANDARD_LAYOUT, footer: { ...MARIE_STANDARD_LAYOUT.footer, columnAlign } });

  it('takes left, center, right and null, also for fewer entries than columns', () => {
    expect(codes(footer(['left', 'center', 'right']))).toEqual([]);
    expect(codes(footer([null, 'center']))).toEqual([]);
  });

  it('refuses another value, more entries than columns and no list', () => {
    expect(codes(footer(['justify']))).toEqual(['value_out_of_range:footer.columnAlign.0']);
    expect(codes(footer(['left', 'left', 'left', 'left']))).toEqual(['value_out_of_range:footer.columnAlign']);
    expect(codes(footer('right'))).toEqual(['value_out_of_range:footer.columnAlign']);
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

  describe('extras (further elements)', () => {
    const text = { id: 'a', area: 'letterhead', anchor: 'left', xMm: 82, yMm: 14, widthMm: 40, maxHeightMm: 10, kind: 'text', text: 'Hallo', size: 'normal', bold: false, color: 'text', align: 'left' };
    const image = { id: 'b', area: 'footer', anchor: 'left', xMm: 20, yMm: 252, widthMm: 30, maxHeightMm: 18, kind: 'image' };
    const end = { id: 'c', area: 'bodyEnd', place: 'right', widthMm: 60, maxHeightMm: 30, spaceAboveMm: 6, kind: 'image' };
    const withExtras = (...extras: unknown[]) => ({ ...MARIE_STANDARD_LAYOUT, extras });
    const ctx: LayoutCheckContext = { ...context, extraImageIds: ['b', 'c'] };

    it('accepts text and image extras in every area', () => {
      expect(codes(withExtras(text, image, end), ctx)).toEqual([]);
      expect(codes({ ...MARIE_STANDARD_LAYOUT, extras: [] }, ctx)).toEqual([]);
    });

    it('refuses an image extra without a file', () => {
      expect(codes(withExtras(image, end), { ...context, extraImageIds: ['c'] })).toEqual(['extra_image_missing:extras.0:b']);
      expect(codes(withExtras(end), context)).toEqual(['extra_image_missing:extras.0:c']);
    });

    it('refuses an id used twice and a bad id', () => {
      expect(codes(withExtras(text, { ...image, id: 'a' }), { ...ctx, extraImageIds: ['a'] })).toEqual(['extra_id_twice:extras.1.id:a']);
      expect(codes(withExtras({ ...text, id: 'with space' }), ctx)).toEqual(['unknown_value:extras.0.id']);
      expect(codes(withExtras({ ...text, id: undefined }), ctx)).toEqual(['unknown_value:extras.0.id']);
    });

    it('refuses more than twelve extras and data that is no list', () => {
      const many = Array.from({ length: 13 }, (_, i) => ({ ...text, id: `t${i}`, yMm: 2 }));
      expect(codes(withExtras(...many), ctx)).toEqual(['value_out_of_range:extras']);
      expect(codes({ ...MARIE_STANDARD_LAYOUT, extras: 'many' }, ctx)).toEqual(['value_out_of_range:extras']);
      expect(codes(withExtras(3), ctx)).toEqual(['unknown_value:extras.0']);
    });

    it('refuses values out of range and unknown values', () => {
      expect(codes(withExtras({ ...text, text: '' }), ctx)).toEqual(['value_out_of_range:extras.0.text']);
      expect(codes(withExtras({ ...text, text: 'x'.repeat(501) }), ctx)).toEqual(['value_out_of_range:extras.0.text']);
      expect(codes(withExtras({ ...text, size: 'huge', bold: 'yes', color: 'red', align: 'justify' }), ctx)).toEqual(['unknown_value:extras.0.size', 'unknown_value:extras.0.bold', 'unknown_value:extras.0.color', 'unknown_value:extras.0.align']);
      expect(codes(withExtras({ ...text, area: 'sidebar' }), ctx)).toEqual(['unknown_value:extras.0.area']);
      expect(codes(withExtras({ ...text, kind: 'video' }), ctx)).toEqual(['unknown_value:extras.0.kind']);
      expect(codes(withExtras({ ...text, widthMm: 5 }), ctx)).toEqual(['value_out_of_range:extras.0.widthMm']);
      expect(codes(withExtras({ ...end, widthMm: 5, maxHeightMm: 500, spaceAboveMm: 40, place: 'middle' }), ctx)).toEqual([
        'unknown_value:extras.0.place',
        'value_out_of_range:extras.0.widthMm',
        'value_out_of_range:extras.0.maxHeightMm',
        'value_out_of_range:extras.0.spaceAboveMm',
      ]);
    });

    it('refuses a key that belongs to no element, to another kind or to another area', () => {
      expect(codes(withExtras({ ...text, note: 'x' }), ctx)).toEqual(['unknown_value:extras.0.note']);
      expect(codes(withExtras({ ...image, text: 'x' }), ctx)).toContain('unknown_value:extras.0.text');
      expect(codes(withExtras({ ...end, xMm: 10 }), ctx)).toEqual(['unknown_value:extras.0.xMm']);
      expect(codes({ ...withExtras(text), infoBlock: { arrangement: 'beside', colour: 'red' }, letterPaper: { followingPages: 'same', statesSeller: false, dpi: 300 } }, ctx)).toEqual(['unknown_value:infoBlock.colour', 'unknown_value:letterPaper.dpi']);
    });

    it('knows the third arrangement and the size of the small caption', () => {
      expect(codes({ ...withExtras(text), infoBlock: { arrangement: 'spread', captionSizePt: 9 } }, ctx)).toEqual([]);
      expect(codes({ ...withExtras(text), infoBlock: { captionSizePt: 20 } }, ctx)).toEqual(['value_out_of_range:infoBlock.captionSizePt']);
    });

    it('keeps an element at the end of the body inside the text width', () => {
      // the text width is 210 mm less the margins: 170 mm at the standard margin of 20 mm
      expect(codes(withExtras({ ...end, widthMm: 170 }), ctx)).toEqual([]);
      expect(codes(withExtras({ ...end, widthMm: 175 }), ctx)).toEqual(['value_out_of_range:extras.0.widthMm']);
      expect(codes({ ...withExtras({ ...end, widthMm: 170 }), page: { marginMm: 30 } }, ctx)).toEqual(['value_out_of_range:extras.0.widthMm']);
    });

    it('judges a letterhead or footer extra as a free element', () => {
      expect(codes(withExtras({ ...text, yMm: 50 }), ctx)).toEqual(['outside_area:extras.0:extra.a']);
      expect(codes(withExtras({ ...image, yMm: 200 }), ctx)).toEqual(['outside_area:extras.0:extra.b']);
      // over the logo box (a placed element): a warning
      expect(codes(withExtras({ ...text, anchor: 'left', xMm: 20, yMm: 14 }), ctx)).toEqual(['elements_overlap:extras.0:logo+extra.a']);
      expect(checkLayout(withExtras({ ...text, anchor: 'left', xMm: 20, yMm: 14 }), ctx)[0]?.severity).toBe('warning');
      // two extras over each other
      expect(codes(withExtras(text, { ...text, id: 'a2' }), ctx)).toEqual(['elements_overlap:extras.0:extra.a+extra.a2']);
    });

    it('refuses an extra over the only carrier of a required statement', () => {
      const noName = {
        ...MARIE_STANDARD_LAYOUT,
        addressField: { ...MARIE_STANDARD_LAYOUT.addressField, returnAddressLine: false },
        footer: { ...MARIE_STANDARD_LAYOUT.footer, columns: [[{ field: 'iban' }]] },
        extras: [{ ...text, anchor: 'left', xMm: 20, yMm: 14 }],
      };
      const result = checkLayout(noName, { requiredSellerStatements: ['name'], hasLogo: false, extraImageIds: [] });
      expect(result.map((problem) => `${problem.severity}:${problem.code}`)).toEqual(['error:covers_required']);
    });

    it('judges extras on a letter paper by their frames only', () => {
      const paper: LayoutCheckContext = { requiredSellerStatements: ['name'], hasLogo: true, extraImageIds: [], letterPaper: { hasFollowing: false } };
      const layout = { ...MARIE_STANDARD_LAYOUT, letterPaper: { followingPages: 'same', statesSeller: true }, extras: [{ ...text, anchor: 'left', xMm: 20, yMm: 14 }] };
      expect(codes(layout, paper)).toEqual([]);
      expect(codes({ ...layout, extras: [{ ...text, yMm: 50 }] }, paper)).toEqual(['outside_area:extras.0:extra.a']);
    });

    it('still runs free-element geometry and safety checks when non-fatal warnings are present (H-7)', () => {
      // Regular-only own font emits warning `font_style_missing`; infoBlock covering the DIN 5008 address window must still be rejected.
      const withFontWarning = {
        ...MARIE_STANDARD_LAYOUT,
        type: { ...MARIE_STANDARD_LAYOUT.type, baseFont: 'own:11111111-1111-7111-8111-111111111111' },
        infoBlock: { free: { anchor: 'left', xMm: 20, yMm: 45, widthMm: 60, maxHeightMm: 30 } },
      };
      const fontProblems = checkLayout(withFontWarning, {
        ...ctx,
        ownFonts: { 'own:11111111-1111-7111-8111-111111111111': { styles: ['regular'] } },
      });
      expect(fontProblems).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ severity: 'warning', code: 'font_style_missing' }),
          expect.objectContaining({ severity: 'error', code: 'covers_required', subject: 'infoBlock+addressField' }),
        ]),
      );

      // Off-ratio letter paper emits warning `letter_paper_ratio`; an extra outside its allowed area must still be rejected.
      const withRatioWarning = {
        ...MARIE_STANDARD_LAYOUT,
        letterPaper: { followingPages: 'same', statesSeller: true },
        extras: [{ ...text, yMm: 50 }],
      };
      const ratioProblems = checkLayout(withRatioWarning, {
        requiredSellerStatements: ['name'],
        hasLogo: true,
        extraImageIds: [],
        letterPaper: { hasFollowing: false, ratio: 1.0 },
      });
      expect(ratioProblems).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ severity: 'warning', code: 'letter_paper_ratio' }),
          expect.objectContaining({ severity: 'error', code: 'outside_area', path: 'extras.0' }),
        ]),
      );
    });
  });
});

describe('nameBold (ADR-0054)', () => {
  it('is optional: a layout stored before has no key and stays valid', () => {
    expect(codes(MARIE_STANDARD_LAYOUT)).toEqual([]);
    expect(codes({ ...MARIE_STANDARD_LAYOUT, type: { ...MARIE_STANDARD_LAYOUT.type, nameBold: true } })).toEqual([]);
    expect(codes({ ...MARIE_STANDARD_LAYOUT, type: { ...MARIE_STANDARD_LAYOUT.type, nameBold: false } })).toEqual([]);
  });

  it('refuses a value that is no flag', () => {
    expect(codes({ ...MARIE_STANDARD_LAYOUT, type: { ...MARIE_STANDARD_LAYOUT.type, nameBold: 'yes' } })).toEqual(['unknown_value:type.nameBold']);
  });
});

describe('guides', () => {
  const withGuides = (guides: unknown): unknown => ({ ...MARIE_STANDARD_LAYOUT, guides });

  it('are optional: a layout without them stays valid', () => {
    expect(codes(MARIE_STANDARD_LAYOUT)).toEqual([]);
    expect(codes(withGuides([]))).toEqual([]);
  });

  it('accept both directions inside the page, in steps of 0.1 mm', () => {
    expect(codes(withGuides([{ axis: 'vertical', atMm: 0 }, { axis: 'vertical', atMm: 210 }, { axis: 'horizontal', atMm: 297 }, { axis: 'horizontal', atMm: 105.3 }]))).toEqual([]);
  });

  it('refuse a guide outside the page, in finer steps, of an unknown direction or with an unknown key', () => {
    expect(codes(withGuides([{ axis: 'vertical', atMm: 210.1 }, { axis: 'horizontal', atMm: 297.1 }, { axis: 'horizontal', atMm: -1 }, { axis: 'vertical', atMm: 10.25 }, { axis: 'diagonal', atMm: 5 }, { axis: 'vertical', atMm: 5, note: 'x' }, 'x']))).toEqual([
      'value_out_of_range:guides.0.atMm',
      'value_out_of_range:guides.1.atMm',
      'value_out_of_range:guides.2.atMm',
      'value_out_of_range:guides.3.atMm',
      'unknown_value:guides.4.axis',
      'unknown_value:guides.5.note',
      'unknown_value:guides.6',
    ]);
  });

  it('are limited in number', () => {
    expect(codes(withGuides(Array.from({ length: 50 }, (_, index) => ({ axis: 'vertical', atMm: index }))))).toEqual([]);
    expect(codes(withGuides(Array.from({ length: 51 }, (_, index) => ({ axis: 'vertical', atMm: index }))))).toEqual(['value_out_of_range:guides']);
    expect(codes(withGuides('x'))).toEqual(['value_out_of_range:guides']);
  });
});
