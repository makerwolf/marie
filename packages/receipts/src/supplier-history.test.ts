import { describe, expect, it } from 'vitest';
import {
  agreedCategory,
  describeFromHistory,
  isRealDescription,
  normalizeSupplierName,
  normalizeVatId,
  pickHistory,
  proposeFromHistory,
  rateFits,
  sameRate,
  sameSupplier,
  supplierKeyOf,
  type HistoryLine,
  type ProposalEnvironment,
  type SupplierHistoryReceipt,
} from './supplier-history.js';

describe('normalizeSupplierName', () => {
  it.each([
    ['Muster Handels GmbH', 'muster handels'],
    ['MUSTER HANDELS Ges.m.b.H.', 'muster handels'],
    ['Muster Handels GesmbH.', 'muster handels'],
    ['Muster Handels', 'muster handels'],
    ['Müller & Söhne e.U.', 'muller & sohne'],
    ['Muster GmbH & Co KG', 'muster'],
    ['Muster GmbH & Co. KG', 'muster'],
    ['Muster AG,', 'muster'],
    ['Acme Ltd.', 'acme'],
    ['Acme Limited', 'acme'],
    ['Acme, Inc.', 'acme'],
    ['Acme LLC', 'acme'],
    ['Rossi S.r.l.', 'rossi'],
    ['Dupont S.A.', 'dupont'],
    ['Jansen B.V.', 'jansen'],
    ['Martin SAS', 'martin'],
    ['Novak s.r.o.', 'novak'],
    ['Nowak Sp. z o.o.', 'nowak'],
    ['Straße Café ÖBB SE', 'strasse cafe obb'],
    ['Lukasz Spørrer', 'lukasz sporrer'],
    ['  Muster   Handels  ', 'muster handels'],
    ['A.B.C. Handel', 'abc handel'],
  ])('%s is %s', (name, expected) => expect(normalizeSupplierName(name)).toBe(expected));

  it('strips several forms in a row and keeps a name that is only a form', () => {
    expect(normalizeSupplierName('Muster Holding AG & Co KG')).toBe('muster holding');
    expect(normalizeSupplierName('GmbH')).toBe('gmbh');
  });
  it('does not strip a form from the middle', () => {
    expect(normalizeSupplierName('AG Muster')).toBe('ag muster');
    expect(normalizeSupplierName('Muster SE Handel')).toBe('muster se handel');
  });
  it('is null without a name', () => {
    expect(normalizeSupplierName(null)).toBeNull();
    expect(normalizeSupplierName('  . ')).toBeNull();
  });
  it('does not compare fuzzily', () => {
    expect(normalizeSupplierName('Muster Handel')).not.toBe(normalizeSupplierName('Muster Handels'));
  });
});

describe('VAT ids and the same supplier', () => {
  it('ignores spaces and case', () => {
    expect(normalizeVatId('atu 1234 5678')).toBe('ATU12345678');
    expect(normalizeVatId(' ')).toBeNull();
  });
  it('is null without VAT id and name', () => {
    expect(supplierKeyOf({ supplierName: null, supplierVatId: null })).toBeNull();
    expect(supplierKeyOf({ supplierName: 'GmbH', supplierVatId: null })).toEqual({ vatId: null, name: 'gmbh' });
  });
  it('with a VAT id: the same id, or no id and the same name; never another id', () => {
    const key = supplierKeyOf({ supplierName: 'Muster GmbH', supplierVatId: 'ATU 1111' }) ?? (() => { throw new Error('key'); })();
    expect(sameSupplier(key, { supplierName: 'Other', supplierVatId: 'atu1111' })).toBe(true);
    expect(sameSupplier(key, { supplierName: 'MUSTER', supplierVatId: null })).toBe(true);
    expect(sameSupplier(key, { supplierName: 'Muster GmbH', supplierVatId: 'ATU2222' })).toBe(false);
    expect(sameSupplier(key, { supplierName: 'Other', supplierVatId: null })).toBe(false);
  });
  it('without a VAT id: the name decides', () => {
    const key = supplierKeyOf({ supplierName: 'Muster GmbH', supplierVatId: null }) ?? (() => { throw new Error('key'); })();
    expect(sameSupplier(key, { supplierName: 'muster', supplierVatId: 'ATU2222' })).toBe(true);
    expect(sameSupplier(key, { supplierName: 'Mustermann', supplierVatId: null })).toBe(false);
  });
});

describe('rates', () => {
  it('reads a rate from rounded amounts with a cent of tolerance', () => {
    expect(sameRate({ net: 8333, tax: 1667 }, { net: 100_00, tax: 20_00 })).toBe(true);
    expect(sameRate({ net: 100_00, tax: 10_00 }, { net: 100_00, tax: 20_00 })).toBe(false);
    expect(sameRate({ net: 0, tax: 0 }, { net: 0, tax: 0 })).toBe(false);
    expect(rateFits(2000, { net: 8333, tax: 1667 })).toBe(true);
    expect(rateFits(1000, { net: 8333, tax: 1667 })).toBe(false);
  });
});

describe('agreedCategory', () => {
  const A = 'a';
  const B = 'b';
  it('one or two earlier receipts: all must agree', () => {
    expect(agreedCategory([A]).agreed).toBe(A);
    expect(agreedCategory([A, A]).agreed).toBe(A);
    expect(agreedCategory([A, B])).toEqual({ agreed: null, disagree: true });
  });
  it('three: all three, since three must agree', () => {
    expect(agreedCategory([A, A, A]).agreed).toBe(A);
    expect(agreedCategory([A, A, B])).toEqual({ agreed: null, disagree: true });
  });
  it('five: at least three, and the newest among them', () => {
    expect(agreedCategory([A, B, A, B, A]).agreed).toBe(A);
    expect(agreedCategory([A, A, B, B, B]).agreed).toBeNull();
    expect(agreedCategory([B, A, A, A, A])).toEqual({ agreed: null, disagree: true });
  });
  it('is silent without categories', () => {
    expect(agreedCategory([])).toEqual({ agreed: null, disagree: false });
    expect(agreedCategory([null, null])).toEqual({ agreed: null, disagree: false });
  });
});

describe('proposeFromHistory', () => {
  const fuel = 'acct-fuel';
  const office = 'acct-office';
  const environment = (over: Partial<ProposalEnvironment> = {}): ProposalEnvironment => ({
    categoryUsable: () => true,
    defaultTaxCodeOf: (id) => (id === fuel ? 'XX:fuel' : null),
    taxCodeRate: (key) => ({ 'XX:std': 2000, 'XX:red': 1000, 'XX:fuel': 2000, 'XX:zero': 0 })[key],
    ...over,
  });
  let counter = 0;
  const earlier = (date: string, lines: Array<Partial<HistoryLine>>): SupplierHistoryReceipt => {
    counter += 1;
    return {
      id: `r${counter}`,
      issueDate: date,
      createdAt: `${date}T10:00:00Z`,
      supplierName: 'Muster',
      supplierVatId: null,
      lines: lines.map((line, index) => ({ position: index + 1, accountId: fuel, taxCodeKey: 'XX:std', net: 100_00, tax: 20_00, description: null, ...line })),
    };
  };
  const line = { position: 1, net: 100_00, tax: 20_00 };

  it('proposes the category and the code of one earlier receipt', () => {
    const result = proposeFromHistory([line], [earlier('2026-03-01', [{ net: 50_00, tax: 10_00 }])], environment());
    expect(result).toEqual({ supplierReceipts: 1, mixed: false, lines: [{ position: 1, accountId: fuel, taxCodeKey: 'XX:std' }] });
  });
  it('takes the line of the same rate, else the largest line', () => {
    const mixed = earlier('2026-03-01', [
      { accountId: office, net: 500_00, tax: 50_00, taxCodeKey: 'XX:red' },
      { accountId: fuel, net: 10_00, tax: 2_00 },
    ]);
    expect(proposeFromHistory([line], [mixed], environment()).lines[0]).toMatchObject({ accountId: fuel });
    // no line of 0 %: the largest line (office) stands in
    expect(proposeFromHistory([{ position: 1, net: 100_00, tax: 0 }], [mixed], environment()).lines[0]).toMatchObject({ accountId: office });
  });
  it('proposes nothing and says mixed when two earlier receipts differ', () => {
    const result = proposeFromHistory([line], [earlier('2026-03-02', [{ accountId: office }]), earlier('2026-03-01', [{}])], environment());
    expect(result).toMatchObject({ supplierReceipts: 2, mixed: true, lines: [{ accountId: null, taxCodeKey: null }] });
  });
  it('an earlier receipt whose category cannot be proposed any more does not vote', () => {
    const archived = 'acct-archived';
    const usable = environment({ categoryUsable: (id) => id !== archived });
    const five = [earlier('2026-03-05', [{}]), earlier('2026-03-04', [{}]), ...['03', '02', '01'].map((day) => earlier(`2026-03-${day}`, [{ accountId: archived }]))];
    const result = proposeFromHistory([line], five, usable);
    expect(result).toMatchObject({ supplierReceipts: 5, mixed: false, lines: [{ accountId: fuel }] });
    // a receipt without a category still counts as before
    const withNull = [earlier('2026-03-02', [{}]), earlier('2026-03-01', [{ accountId: null }])];
    expect(proposeFromHistory([line], withNull, usable)).toMatchObject({ mixed: true, lines: [{ accountId: null }] });
  });
  it('three earlier receipts need three of one category, and the newest among them', () => {
    const agree = [earlier('2026-03-03', [{}]), earlier('2026-03-02', [{}]), earlier('2026-03-01', [{}])];
    expect(proposeFromHistory([line], agree, environment()).lines[0]?.accountId).toBe(fuel);
    const newestDiffers = [earlier('2026-03-03', [{ accountId: office }]), ...agree.slice(1)];
    expect(proposeFromHistory([line], newestDiffers, environment())).toMatchObject({ mixed: true, lines: [{ accountId: null }] });
  });
  it('five receipts: three of five agree', () => {
    const five = [fuel, office, fuel, office, fuel].map((accountId, index) => earlier(`2026-03-0${5 - index}`, [{ accountId }]));
    expect(proposeFromHistory([line], five, environment()).lines[0]?.accountId).toBe(fuel);
  });
  it('proposes no archived category, and it is not "mixed"', () => {
    const result = proposeFromHistory([line], [earlier('2026-03-01', [{}])], environment({ categoryUsable: () => false }));
    expect(result).toMatchObject({ mixed: false, lines: [{ accountId: null, taxCodeKey: null }] });
  });
  it('never proposes a code at 0 %', () => {
    const result = proposeFromHistory([{ position: 1, net: 100_00, tax: 0 }], [earlier('2026-03-01', [{ net: 100_00, tax: 0, taxCodeKey: 'XX:zero' }])], environment());
    expect(result.lines[0]).toEqual({ position: 1, accountId: fuel, taxCodeKey: null });
  });
  it('uses the code of earlier lines of that category and rate only when they agree', () => {
    const history = [earlier('2026-03-02', [{ taxCodeKey: 'XX:std' }]), earlier('2026-03-01', [{ taxCodeKey: 'XX:red', net: 100_00, tax: 20_00 }])];
    // the codes disagree: the default code of the category (XX:fuel, 20 %) fits the line
    expect(proposeFromHistory([line], history, environment()).lines[0]?.taxCodeKey).toBe('XX:fuel');
  });
  it('uses the default code of the category when earlier lines had none, if its rate fits', () => {
    const history = [earlier('2026-03-01', [{ taxCodeKey: null }])];
    expect(proposeFromHistory([line], history, environment()).lines[0]?.taxCodeKey).toBe('XX:fuel');
    // a line at 10 %: the default code (20 %) does not fit, and a code is never derived from the rate alone
    expect(proposeFromHistory([{ position: 1, net: 100_00, tax: 10_00 }], [earlier('2026-03-01', [{ taxCodeKey: null, net: 100_00, tax: 10_00 }])], environment()).lines[0]?.taxCodeKey).toBeNull();
  });
  it('drops a code that is not valid for the receipt', () => {
    const history = [earlier('2026-03-01', [{ taxCodeKey: 'XX:gone' }])];
    expect(proposeFromHistory([line], history, environment()).lines[0]?.taxCodeKey).toBe('XX:fuel');
    expect(proposeFromHistory([line], history, environment({ taxCodeRate: () => undefined })).lines[0]?.taxCodeKey).toBeNull();
  });
  it('never proposes a code whose tax the recipient owes for a line with tax, from the history or the category, and it is no vote', () => {
    const owed = environment({ taxCodeRate: (key) => ({ 'XX:std': 2000, 'XX:owed': 2000 })[key], taxCodeOwed: (key) => key === 'XX:owed', defaultTaxCodeOf: () => 'XX:owed' });
    const onlyOwed = [earlier('2026-03-01', [{ taxCodeKey: 'XX:owed' }])];
    expect(proposeFromHistory([line], onlyOwed, owed).lines[0]).toEqual({ position: 1, accountId: fuel, taxCodeKey: null });
    const both = [earlier('2026-03-02', [{ taxCodeKey: 'XX:owed' }]), earlier('2026-03-01', [{ taxCodeKey: 'XX:std' }])];
    expect(proposeFromHistory([line], both, owed).lines[0]?.taxCodeKey).toBe('XX:std');
  });
  it('proposes per line by position', () => {
    const history = [earlier('2026-03-01', [{ accountId: fuel, net: 100_00, tax: 20_00 }, { accountId: office, net: 100_00, tax: 10_00, taxCodeKey: 'XX:red' }])];
    const result = proposeFromHistory([{ position: 1, net: 50_00, tax: 10_00 }, { position: 2, net: 50_00, tax: 5_00 }], history, environment());
    expect(result.lines).toEqual([
      { position: 1, accountId: fuel, taxCodeKey: 'XX:std' },
      { position: 2, accountId: office, taxCodeKey: 'XX:red' },
    ]);
  });
});

describe('pickHistory', () => {
  const make = (id: string, date: string | null, createdAt: string, name = 'Muster'): SupplierHistoryReceipt => ({ id, issueDate: date, createdAt, supplierName: name, supplierVatId: null, lines: [] });
  it('keeps the same supplier only, newest first, at most five', () => {
    const key = supplierKeyOf({ supplierName: 'Muster GmbH', supplierVatId: null }) ?? (() => { throw new Error('key'); })();
    const candidates = [
      make('a', '2026-01-01', '2026-01-01T00:00:00Z'),
      make('b', '2026-02-01', '2026-02-01T00:00:00Z'),
      make('c', '2026-03-01', '2026-03-01T00:00:00Z'),
      make('d', '2026-03-01', '2026-03-02T00:00:00Z'),
      make('e', '2026-04-01', '2026-04-01T00:00:00Z'),
      make('f', '2025-12-01', '2025-12-01T00:00:00Z'),
      make('g', null, '2026-05-01T00:00:00Z'),
      make('x', '2026-06-01', '2026-06-01T00:00:00Z', 'Other'),
    ];
    expect(pickHistory(key, candidates).map((r) => r.id)).toEqual(['e', 'd', 'c', 'b', 'a']);
  });
});

describe('describeFromHistory', () => {
  const receipt = (id: string, lines: Array<{ net: number; tax: number; description: string | null }>): SupplierHistoryReceipt => ({
    id,
    issueDate: '2026-01-01',
    createdAt: '2026-01-01T10:00:00Z',
    supplierName: 'Muster',
    supplierVatId: null,
    lines: lines.map((line, index) => ({ position: index + 1, accountId: null, taxCodeKey: null, ...line })),
  });
  const now = [{ net: 100_00, tax: 20_00 }, { net: 50_00, tax: 0 }];

  it('takes the descriptions of the newest receipt with the same amounts at every position', () => {
    const history = [
      receipt('new', [{ net: 100_00, tax: 20_00, description: 'Miete' }, { net: 50_00, tax: 0, description: 'Versicherung' }]),
      receipt('old', [{ net: 100_00, tax: 20_00, description: 'Alt' }, { net: 50_00, tax: 0, description: 'Alt 2' }]),
    ];
    expect(describeFromHistory(now, history)).toEqual(['Miete', 'Versicherung']);
  });
  it('skips a newer receipt that does not fit and gives null when none fits', () => {
    const other = receipt('x', [{ net: 100_00, tax: 20_00, description: 'Nur eine' }]);
    const changed = receipt('y', [{ net: 100_00, tax: 20_01, description: 'Anderer Betrag' }, { net: 50_00, tax: 0, description: 'B' }]);
    const fits = receipt('z', [{ net: 100_00, tax: 20_00, description: 'A' }, { net: 50_00, tax: 0, description: 'B' }]);
    expect(describeFromHistory(now, [other, changed, fits])).toEqual(['A', 'B']);
    expect(describeFromHistory(now, [other, changed])).toBeNull();
    expect(describeFromHistory([], [fits])).toBeNull();
  });
  it('gives null for an earlier description that is no real text', () => {
    const history = [receipt('a', [{ net: 100_00, tax: 20_00, description: '20 %' }, { net: 50_00, tax: 0, description: 'Versicherung' }])];
    expect(describeFromHistory(now, history)).toEqual([null, 'Versicherung']);
  });
});

describe('isRealDescription', () => {
  it.each([[null, false], ['', false], ['  ', false], ['–', false], ['-', false], ['20 %', false], ['13,5 %', false], ['13.5%', false], ['Leasingrate', true], ['20 % Rabatt', true]])('%j is %s', (text, expected) => {
    expect(isRealDescription(text)).toBe(expected);
  });
});
