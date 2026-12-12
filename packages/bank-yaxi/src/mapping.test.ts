import { describe, expect, it } from 'vitest';
import { mapAccounts, mapBookedBalance, mapTransactions, MappingError, parseMinorUnits } from './mapping.js';

const booked = (over: Record<string, unknown> = {}) => ({
  status: 'BOOKED',
  entryReference: 'ref-1',
  bookingDate: '2026-11-03',
  valueDate: '2026-11-04',
  amount: { amount: '-19.90', currency: 'EUR' },
  creditor: { name: 'Shop  GmbH', iban: 'DE89 3704 0044 0532 0130 00' },
  debtor: { name: 'Me', iban: 'AT611904300234573201' },
  remittanceInformation: ['Invoice   42', ' thanks '],
  endToEndId: 'E2E-1',
  ...over,
});

describe('parseMinorUnits', () => {
  it('reads decimals without floating point', () => {
    expect(parseMinorUnits('19.99')).toBe(1999);
    expect(parseMinorUnits('-0.05')).toBe(-5);
    expect(parseMinorUnits('7')).toBe(700);
    expect(parseMinorUnits('+3.5')).toBe(350);
    expect(parseMinorUnits('0.10')).toBe(10);
    expect(parseMinorUnits('-0.00')).toBe(0);
    expect(parseMinorUnits('12.500')).toBe(1250);
    expect(parseMinorUnits('90071992547409.91')).toBe(9007199254740991);
  });

  it('refuses more than 2 decimals, text and numbers', () => {
    for (const bad of ['1.234', '1,5', 'abc', '', '1.', '.5', 1.5, null, undefined, '90071992547409.92']) {
      expect(() => parseMinorUnits(bad)).toThrow(MappingError);
    }
  });
});

describe('mapTransactions, tolerant forms', () => {
  it('accepts the token spelling and the decoded spelling of the status', () => {
    for (const status of ['Booked', 'BOOKED', 'booked']) expect(mapTransactions([booked({ status })]).entries).toHaveLength(1);
    expect(mapTransactions([booked({ status: 'PENDING' })])).toMatchObject({ entries: [], pending: 1 });
  });

  it('accepts dates as strings, strings with a time part and Date objects', () => {
    const dates = ['2026-11-03', '2026-11-03T00:00:00Z', new Date('2026-11-03T00:00:00Z')];
    for (const bookingDate of dates) expect(mapTransactions([booked({ bookingDate })]).entries[0]?.entry.bookingDate).toBe('2026-11-03');
    expect(mapTransactions([booked({ valueDate: new Date('2026-11-04T00:00:00Z') })]).entries[0]?.entry.valueDate).toBe('2026-11-04');
    expect(() => mapTransactions([booked({ bookingDate: new Date('x') })])).toThrow(MappingError);
  });

  it('accepts the remittance text as a list or as one string', () => {
    expect(mapTransactions([booked({ remittanceInformation: 'one  text' })]).entries[0]?.entry.remittance).toBe('one text');
    expect(mapTransactions([booked({ remittanceInformation: ['a', 'b'] })]).entries[0]?.entry.remittance).toBe('a b');
  });
});

describe('mapTransactions', () => {
  it('maps a debit: negative amount, the creditor is the counterparty', () => {
    const { entries, pending } = mapTransactions([booked()]);
    expect(pending).toBe(0);
    expect(entries).toEqual([
      {
        entryReference: 'ref-1',
        entry: {
          bookingDate: '2026-11-03',
          valueDate: '2026-11-04',
          amount: -1990,
          currency: 'EUR',
          counterpartyName: 'Shop GmbH',
          counterpartyIban: 'DE89370400440532013000',
          remittance: 'Invoice 42 thanks',
          endToEndId: 'E2E-1',
          bankReference: null,
          details: [],
        },
      },
    ]);
  });

  it('maps a credit: positive amount, the debtor is the counterparty', () => {
    const [mapped] = mapTransactions([booked({ amount: { amount: '100.00', currency: 'EUR' }, debtor: { name: 'Customer', iban: 'at611904300234573201' } })]).entries;
    expect(mapped?.entry).toMatchObject({ amount: 10000, counterpartyName: 'Customer', counterpartyIban: 'AT611904300234573201' });
  });

  it('uses null where the entry has no counterparty, remittance or reference', () => {
    const { entries } = mapTransactions([
      { status: 'BOOKED', bookingDate: '2026-11-03', amount: { amount: '1.00', currency: 'eur' }, endToEndId: 'NOTPROVIDED', remittanceInformation: [] },
    ]);
    expect(entries[0]).toEqual({
      entryReference: null,
      entry: {
        bookingDate: '2026-11-03',
        valueDate: null,
        amount: 100,
        currency: 'EUR',
        counterpartyName: null,
        counterpartyIban: null,
        remittance: null,
        endToEndId: null,
        bankReference: null,
        details: [],
      },
    });
  });

  it('counts every status but booked as pending and does not read those entries', () => {
    const { entries, pending } = mapTransactions([
      booked(),
      { status: 'PENDING', amount: { amount: 'garbage', currency: 'EUR' } },
      { status: 'INVOICED' },
      { status: 'PAID' },
      { status: 'CANCELED' },
    ]);
    expect(entries).toHaveLength(1);
    expect(pending).toBe(4);
  });

  it('maps the details of a batch of several transactions only', () => {
    const batch = { numberOfTransactions: 2, transactions: [{ creditor: { name: 'A', iban: 'DE02 1203 0000 0000 2020 51' }, remittanceInformation: ['one'], endToEndId: 'x' }, { creditor: { name: 'B' } }] };
    const [mapped] = mapTransactions([booked({ batch })]).entries;
    expect(mapped?.entry.details).toEqual([
      { amount: null, counterpartyName: 'A', counterpartyIban: 'DE02120300000000202051', remittance: 'one', endToEndId: 'x' },
      { amount: null, counterpartyName: 'B', counterpartyIban: null, remittance: null, endToEndId: null },
    ]);
    expect(mapTransactions([booked({ batch: { transactions: [{ creditor: { name: 'A' } }] } })]).entries[0]?.entry.details).toEqual([]);
  });

  it('refuses the whole payload for a bad amount, a missing booking date or a wrong shape', () => {
    expect(() => mapTransactions([booked(), booked({ amount: { amount: '1.005', currency: 'EUR' } })])).toThrow(MappingError);
    expect(() => mapTransactions([booked({ amount: undefined })])).toThrow(MappingError);
    expect(() => mapTransactions([booked({ bookingDate: undefined })])).toThrow(MappingError);
    expect(() => mapTransactions([booked({ bookingDate: '03.11.2026' })])).toThrow(MappingError);
    expect(() => mapTransactions([booked({ amount: { amount: '1.00' } })])).toThrow(MappingError);
    expect(() => mapTransactions({})).toThrow(MappingError);
    expect(() => mapTransactions([null])).toThrow(MappingError);
  });

  it('keeps values out of the error message', () => {
    try {
      mapTransactions([booked({ amount: { amount: '1.005', currency: 'EUR' } })]);
    } catch (error) {
      expect((error as Error).message).not.toMatch(/1\.005|Shop|DE89/);
    }
  });
});

describe('mapAccounts', () => {
  it('maps IBAN, currency and names, and skips an account without IBAN or currency', () => {
    expect(
      mapAccounts([
        { iban: 'AT61 1904 3002 3457 3201', currency: 'EUR', name: 'Konto', displayName: 'Business', ownerName: 'Max', bic: 'BKAUATWW', type: 'CURRENT' },
        { iban: 'AT00', currency: 'EUR' },
        { currency: 'EUR' },
        { iban: 'AT01' },
      ]),
    ).toEqual([
      { iban: 'AT61 1904 3002 3457 3201', currency: 'EUR', name: 'Business', ownerName: 'Max', bic: 'BKAUATWW' },
      { iban: 'AT00', currency: 'EUR', name: null, ownerName: null, bic: null },
    ]);
    expect(() => mapAccounts('x')).toThrow(MappingError);
  });
});

describe('mapBookedBalance', () => {
  const account = { iban: 'AT611904300234573201', currency: 'EUR' };
  const payload = (balances: unknown[]) => ({ balances: [{ account: { iban: 'AT61 1904 3002 3457 3201', currency: 'EUR' }, balances }] });

  it('reads the booked balance', () => {
    expect(
      mapBookedBalance(
        payload([
          { amount: '10.00', currency: 'EUR', balanceType: 'AVAILABLE' },
          { amount: '-1234.56', currency: 'EUR', balanceType: 'BOOKED' },
        ]),
        account,
      ),
    ).toEqual({ booked: -123456, currency: 'EUR' });
  });

  it('gives null when there is no booked balance', () => {
    expect(mapBookedBalance(payload([{ amount: '10.00', currency: 'EUR', balanceType: 'AVAILABLE' }]), account)).toEqual({ booked: null, currency: 'EUR' });
    expect(mapBookedBalance({ balances: [] }, account)).toEqual({ booked: null, currency: 'EUR' });
  });

  it('does not take the balance of another account when no entry names the IBAN', () => {
    const booked = [{ amount: '99.00', currency: 'EUR', balanceType: 'BOOKED' }];
    const other = { account: { iban: 'AT483200000012345864' }, balances: booked };
    // one entry for another IBAN, and several entries none of which is ours
    expect(mapBookedBalance({ balances: [other] }, account)).toEqual({ booked: null, currency: 'EUR' });
    expect(mapBookedBalance({ balances: [other, { account: { iban: 'AT026000000001349870' }, balances: booked }] }, account)).toEqual({ booked: null, currency: 'EUR' });
    // several entries, one without an IBAN: unclear which account it is
    expect(mapBookedBalance({ balances: [{ balances: booked }, other] }, account)).toEqual({ booked: null, currency: 'EUR' });
    // the matching entry wins, and a single entry without any IBAN is still read
    expect(mapBookedBalance({ balances: [other, { account: { iban: account.iban }, balances: [{ amount: '5.00', currency: 'EUR', balanceType: 'BOOKED' }] }] }, account)).toEqual({ booked: 500, currency: 'EUR' });
    expect(mapBookedBalance({ balances: [{ balances: booked }] }, account)).toEqual({ booked: 9900, currency: 'EUR' });
  });

  it('refuses a bad amount or shape', () => {
    expect(() => mapBookedBalance(payload([{ amount: '1.001', currency: 'EUR', balanceType: 'BOOKED' }]), account)).toThrow(MappingError);
    expect(() => mapBookedBalance(null, account)).toThrow(MappingError);
  });
});

describe('the status as the result token writes it', () => {
  it('takes "Booked" for a transaction and for a balance', () => {
    const { entries, pending } = mapTransactions([
      { status: 'Booked', bookingDate: '2026-11-03', amount: { amount: '-1.00', currency: 'EUR' } },
      { status: 'Pending', bookingDate: '2026-11-03', amount: { amount: '-2.00', currency: 'EUR' } },
    ]);
    expect(entries).toHaveLength(1);
    expect(pending).toBe(1);
    expect(
      mapBookedBalance({ balances: [{ account: { iban: 'AT611904300234573201' }, balances: [{ amount: '7.00', currency: 'EUR', balanceType: 'Booked' }] }] }, {
        iban: 'AT611904300234573201',
        currency: 'EUR',
      }),
    ).toEqual({ booked: 700, currency: 'EUR' });
  });
});
