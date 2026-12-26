import { describe, expect, it } from 'vitest';
import { BankParseError, checkBalance, dedupeKey, detectFormat, csvAccountIbans, parseCamt053, parseCsv, previewCsv, type CsvMapping, type ParsedEntry } from './index.js';

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

function wrap(version: '02' | '08', statements: string, message = 'camt.053.001'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:${message}.${version}">
  <BkToCstmrStmt>
    <GrpHdr><MsgId>M1</MsgId><CreDtTm>2025-02-01T00:00:00</CreDtTm></GrpHdr>
    ${statements}
  </BkToCstmrStmt>
</Document>`;
}

const bal = (code: string, amount: string, sign: 'CRDT' | 'DBIT', date: string): string =>
  `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>${sign}</CdtDbtInd><Dt><Dt>${date}</Dt></Dt></Bal>`;

function entry(version: '02' | '08', o: { amount: string; sign: 'CRDT' | 'DBIT'; status?: string; reversal?: boolean; ref?: string; date?: string; details?: string; bookingTag?: string }): string {
  const status = o.status ?? 'BOOK';
  const sts = version === '02' ? `<Sts>${status}</Sts>` : `<Sts><Cd>${status}</Cd></Sts>`;
  const date = o.date ?? '2025-01-15';
  const booking = o.bookingTag === 'DtTm' ? `<BookgDt><DtTm>${date}T09:30:00+01:00</DtTm></BookgDt>` : `<BookgDt><Dt>${date}</Dt></BookgDt>`;
  return `<Ntry>${o.ref === undefined ? '' : `<AcctSvcrRef>${o.ref}</AcctSvcrRef>`}<Amt Ccy="EUR">${o.amount}</Amt><CdtDbtInd>${o.sign}</CdtDbtInd>${
    o.reversal === undefined ? '' : `<RvslInd>${o.reversal}</RvslInd>`
  }${sts}${booking}<ValDt><Dt>${date}</Dt></ValDt>${o.details === undefined ? '' : `<NtryDtls>${o.details}</NtryDtls>`}</Ntry>`;
}

function tx(version: '02' | '08', o: { name: string; iban: string; credit: boolean; remittance?: string; e2e?: string; amount?: string }): string {
  const role = o.credit ? 'Dbtr' : 'Cdtr';
  const party = version === '02' ? `<Nm>${o.name}</Nm>` : `<Pty><Nm>${o.name}</Nm></Pty>`;
  return `<TxDtls>${o.e2e === undefined ? '' : `<Refs><EndToEndId>${o.e2e}</EndToEndId></Refs>`}${o.amount === undefined ? '' : `<Amt Ccy="EUR">${o.amount}</Amt>`}<RltdPties><${role}>${party}</${role}><${role}Acct><Id><IBAN>${o.iban}</IBAN></Id></${role}Acct></RltdPties>${
    o.remittance === undefined ? '' : `<RmtInf><Ustrd>${o.remittance}</Ustrd></RmtInf>`
  }</TxDtls>`;
}

function statement(version: '02' | '08', entries: string, balances = true, iban = 'XX00 FAKE 0000 0000 0001'): string {
  return `<Stmt><Id>S1</Id><FrToDt><FrDtTm>2025-01-01T00:00:00</FrDtTm><ToDtTm>2025-01-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>${iban}</IBAN></Id><Ccy>EUR</Ccy></Acct>${
    balances ? bal('OPBD', '1000.00', 'CRDT', '2025-01-01') + bal('CLBD', '1237.50', 'CRDT', '2025-01-31') : ''
  }${entries}</Stmt>`;
}

describe.each(['02', '08'] as const)('camt.053.001.%s', (version) => {
  const format = `camt.053.001.${version}` as const;
  const credit = entry(version, {
    amount: '1200.00',
    sign: 'CRDT',
    ref: 'REF-1',
    details: tx(version, { name: 'Muster  Kundin GmbH', iban: 'xx11 fake 1111 1111', credit: true, remittance: 'Rechnung   2025-0001', e2e: 'E2E-1' }),
  });
  const debit2 = entry(version, {
    amount: '62.50',
    sign: 'DBIT',
    date: '2025-01-20',
    bookingTag: 'DtTm',
    details: tx(version, { name: 'Beispiel Lieferant', iban: 'XX22FAKE22222222', credit: false, remittance: 'Bürobedarf', e2e: 'NOTPROVIDED' }),
  });
  const file = wrap(version, statement(version, credit + debit2));

  it('parses entries, signs, counterparties and balances', () => {
    const [stmt] = parseCamt053(enc(file));
    expect(stmt).toBeDefined();
    expect(stmt?.format).toBe(format);
    expect(stmt?.accountIban).toBe('XX00FAKE000000000001');
    expect(stmt?.currency).toBe('EUR');
    expect(stmt?.from).toBe('2025-01-01');
    expect(stmt?.to).toBe('2025-01-31');
    expect(stmt?.openingBalance).toBe(100000);
    expect(stmt?.closingBalance).toBe(123750);
    expect(stmt?.entries).toHaveLength(2);
    expect(stmt?.entries[0]).toMatchObject({
      bookingDate: '2025-01-15',
      valueDate: '2025-01-15',
      amount: 120000,
      currency: 'EUR',
      counterpartyName: 'Muster Kundin GmbH',
      counterpartyIban: 'XX11FAKE11111111',
      remittance: 'Rechnung 2025-0001',
      endToEndId: 'E2E-1',
      bankReference: 'REF-1',
      details: [],
    });
    expect(stmt?.entries[1]).toMatchObject({
      bookingDate: '2025-01-20',
      amount: -6250,
      counterpartyName: 'Beispiel Lieferant',
      counterpartyIban: 'XX22FAKE22222222',
      remittance: 'Bürobedarf',
      endToEndId: null,
      bankReference: null,
    });
  });

  it('detects the format', () => {
    expect(detectFormat(enc(file))).toBe(format);
  });

  it('keeps the details of a batch entry and takes no counterparty for the entry', () => {
    const batch = entry(version, {
      amount: '150.00',
      sign: 'DBIT',
      ref: 'BATCH-1',
      details:
        tx(version, { name: 'Lieferant Eins', iban: 'XX33FAKE1', credit: false, remittance: 'Re 1', amount: '100.00' }) +
        tx(version, { name: 'Lieferant Zwei', iban: 'XX33FAKE2', credit: false, remittance: 'Re 2', amount: '50.00' }),
    });
    const [stmt] = parseCamt053(enc(wrap(version, statement(version, batch, false))));
    const e = stmt?.entries[0] as ParsedEntry;
    expect(e.amount).toBe(-15000);
    expect(e.counterpartyName).toBeNull();
    expect(e.details.map((d) => [d.amount, d.counterpartyName, d.counterpartyIban, d.remittance])).toEqual([
      [-10000, 'Lieferant Eins', 'XX33FAKE1', 'Re 1'],
      [-5000, 'Lieferant Zwei', 'XX33FAKE2', 'Re 2'],
    ]);
  });

  it('books a reversal in the direction of its indicator and takes the party of the original payment', () => {
    // A returned outgoing payment: the money comes back (CRDT), the parties are still those of the original debit.
    const reversal = entry(version, { amount: '40.00', sign: 'CRDT', reversal: true, ref: 'R1', details: tx(version, { name: 'Lieferant Retour', iban: 'XX44FAKE4', credit: false }) });
    const [stmt] = parseCamt053(enc(wrap(version, statement(version, reversal, false))));
    expect(stmt?.entries[0]?.amount).toBe(4000);
    expect(stmt?.entries[0]?.counterpartyName).toBe('Lieferant Retour');
    expect(stmt?.entries[0]?.counterpartyIban).toBe('XX44FAKE4');
  });

  it('keeps a batch detail that has no amount', () => {
    const batch = entry(version, {
      amount: '30.00',
      sign: 'CRDT',
      details: tx(version, { name: 'Kundin A', iban: 'XX55FAKE1', credit: true }) + tx(version, { name: 'Kunde B', iban: 'XX55FAKE2', credit: true }),
    });
    const [stmt] = parseCamt053(enc(wrap(version, statement(version, batch, false))));
    expect(stmt?.entries[0]?.details.map((d) => [d.amount, d.counterpartyName])).toEqual([
      [null, 'Kundin A'],
      [null, 'Kunde B'],
    ]);
  });

  it('skips and counts pending and informational entries', () => {
    const entries = entry(version, { amount: '5.00', sign: 'CRDT', status: 'PDNG' }) + entry(version, { amount: '6.00', sign: 'CRDT', status: 'INFO' }) + entry(version, { amount: '7.00', sign: 'CRDT' });
    const [stmt] = parseCamt053(enc(wrap(version, statement(version, entries, false))));
    expect(stmt?.entries.map((e) => e.amount)).toEqual([700]);
    expect(stmt?.skippedPending).toBe(2);
  });

  it('reads several statements from one file', () => {
    const two = statement(version, entry(version, { amount: '1.00', sign: 'CRDT' }), false, 'XX01FAKE1') + statement(version, entry(version, { amount: '2.00', sign: 'CRDT' }), false, 'XX02FAKE2');
    const result = parseCamt053(enc(wrap(version, two)));
    expect(result.map((s) => [s.accountIban, s.entries[0]?.amount])).toEqual([
      ['XX01FAKE1', 100],
      ['XX02FAKE2', 200],
    ]);
  });

  it('checks balances', () => {
    const [ok] = parseCamt053(enc(wrap(version, statement(version, credit + debit2))));
    // 1000.00 + 1200.00 - 62.50 = 2137.50, but the file says 1237.50
    expect(checkBalance(ok as never)).toEqual({ ok: false, difference: -90000 });
    const good = statement(version, entry(version, { amount: '237.50', sign: 'CRDT' }));
    const [fine] = parseCamt053(enc(wrap(version, good)));
    expect(checkBalance(fine as never)).toEqual({ ok: true });
    const [none] = parseCamt053(enc(wrap(version, statement(version, '', false))));
    expect(checkBalance(none as never)).toEqual({ ok: null });
  });

  it('names a missing mandatory element', () => {
    const broken = wrap(version, statement(version, entry(version, { amount: '1.00', sign: 'CRDT' }).replace(/<BookgDt>.*?<\/BookgDt>/, '')));
    expect(() => parseCamt053(enc(broken))).toThrowError(expect.objectContaining({ code: 'missing_element', message: expect.stringContaining('BookgDt') }));
  });

  it('refuses a bad date and a bad amount', () => {
    const badDate = wrap(version, statement(version, entry(version, { amount: '1.00', sign: 'CRDT', date: '2025-02-30' })));
    expect(() => parseCamt053(enc(badDate))).toThrowError(expect.objectContaining({ code: 'bad_date' }));
    const badAmount = wrap(version, statement(version, entry(version, { amount: '1,00', sign: 'CRDT' })));
    expect(() => parseCamt053(enc(badAmount))).toThrowError(expect.objectContaining({ code: 'bad_amount' }));
    const tooPrecise = wrap(version, statement(version, entry(version, { amount: '1.005', sign: 'CRDT' })));
    expect(() => parseCamt053(enc(tooPrecise))).toThrowError(expect.objectContaining({ code: 'bad_amount' }));
  });
});

describe('camt details', () => {
  it('falls back to PRCD as opening balance and handles a debit balance', () => {
    const stmt = `<Stmt><Id>1</Id><Acct><Id><IBAN>XX00FAKE1</IBAN></Id></Acct>${bal('PRCD', '10.00', 'DBIT', '2025-01-01')}${bal('CLBD', '5.00', 'CRDT', '2025-01-31')}${entry('02', { amount: '15.00', sign: 'CRDT' })}</Stmt>`;
    const [parsed] = parseCamt053(enc(wrap('02', stmt)));
    expect(parsed?.openingBalance).toBe(-1000);
    expect(parsed?.currency).toBe('EUR');
    expect(checkBalance(parsed as never)).toEqual({ ok: true });
  });

  it('refuses currencies without two decimals', () => {
    const stmt = `<Stmt><Id>1</Id><Acct><Id><IBAN>XX00FAKE1</IBAN></Id><Ccy>JPY</Ccy></Acct></Stmt>`;
    expect(() => parseCamt053(enc(wrap('02', stmt)))).toThrowError(expect.objectContaining({ code: 'unsupported_currency' }));
  });

  it('refuses camt.052 and camt.054 and other versions with their name', () => {
    for (const message of ['camt.052.001.02', 'camt.054.001.08', 'camt.053.001.04']) {
      const [kind, , , version] = message.split('.') as [string, string, string, string];
      void kind;
      const xml = wrap(version as '02', '<Rpt/>', message.slice(0, message.lastIndexOf('.')));
      expect(detectFormat(enc(xml))).toEqual({ unsupported: message });
      expect(() => parseCamt053(enc(xml))).toThrowError(expect.objectContaining({ code: 'wrong_message_type', message: expect.stringContaining(message) }));
    }
  });

  it('refuses what is not XML', () => {
    expect(() => parseCamt053(enc('Datum;Betrag\n1;2'))).toThrowError(expect.objectContaining({ code: 'not_xml' }));
    expect(() => parseCamt053(enc('<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><a></Document>'))).toThrowError(BankParseError);
    expect(() => parseCamt053(enc('<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt></Document>'))).toThrowError(expect.objectContaining({ code: 'not_xml' }));
  });

  it('refuses entity expansion and external entities', () => {
    const laugh = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt><Id>&b;</Id></Stmt></BkToCstmrStmt></Document>`;
    expect(() => parseCamt053(enc(laugh))).toThrowError(expect.objectContaining({ code: 'dtd_not_allowed' }));
    const xxe = `<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"/>`;
    expect(() => parseCamt053(enc(xxe))).toThrowError(expect.objectContaining({ code: 'dtd_not_allowed' }));
  });

  it('refuses an empty file and one that is too large', () => {
    expect(() => parseCamt053(new Uint8Array(0))).toThrowError(expect.objectContaining({ code: 'file_empty' }));
    expect(() => parseCamt053(new Uint8Array(20 * 1024 * 1024 + 1))).toThrowError(expect.objectContaining({ code: 'file_too_large' }));
    expect(() => previewCsv(new Uint8Array(20 * 1024 * 1024 + 1))).toThrowError(expect.objectContaining({ code: 'file_too_large' }));
  });

  it('keeps references as strings (no number coercion)', () => {
    const e = entry('02', { amount: '1.00', sign: 'CRDT', ref: '000123' });
    const [stmt] = parseCamt053(enc(wrap('02', statement('02', e, false))));
    expect(stmt?.entries[0]?.bankReference).toBe('000123');
  });

  it('decodes the predefined XML entities', () => {
    const e = entry('02', { amount: '1.00', sign: 'CRDT', details: tx('02', { name: 'A &amp; B GmbH', iban: 'XX1', credit: true, remittance: 'x &lt; y' }) });
    const [stmt] = parseCamt053(enc(wrap('02', statement('02', e, false))));
    expect(stmt?.entries[0]?.counterpartyName).toBe('A & B GmbH');
    expect(stmt?.entries[0]?.remittance).toBe('x < y');
  });
});

describe('csv', () => {
  const mapping: CsvMapping = {
    separator: ';',
    encoding: 'windows-1252',
    headerRows: 1,
    dateFormat: 'DD.MM.YYYY',
    decimal: ',',
    columns: { bookingDate: 0, valueDate: 1, amount: 2, counterpartyName: 3, counterpartyIban: 4, remittance: [5, 6] },
  };
  const header = 'Buchungstag;Valuta;Betrag;Empfänger;IBAN;Verwendungszweck;Zusatztext';

  function latin1(text: string): Uint8Array {
    return Uint8Array.from(Array.from(text, (ch) => (ch.charCodeAt(0) > 255 ? 63 : ch.charCodeAt(0))));
  }

  it('parses the German format in windows-1252 with umlauts, thousands and quotes', () => {
    const csv = [
      header,
      '15.01.2025;16.01.2025;"1.234,50";Müller & Söhne;xx11 fake 1;"Rechnung ""A""; Jänner";Nr. 7',
      '20.01.2025;20.01.2025;-62,5;Größe GmbH;;Bürobedarf;',
      '21.01.2025;;12,00-;X;;Gebühr;',
      '',
    ].join('\r\n');
    const stmt = parseCsv(latin1(csv), mapping, 'EUR');
    expect(stmt.format).toBe('csv');
    expect(stmt.entries.map((e) => e.amount)).toEqual([123450, -6250, -1200]);
    expect(stmt.entries[0]).toMatchObject({
      bookingDate: '2025-01-15',
      valueDate: '2025-01-16',
      counterpartyName: 'Müller & Söhne',
      counterpartyIban: 'XX11FAKE1',
      remittance: 'Rechnung "A"; Jänner Nr. 7',
      currency: 'EUR',
      endToEndId: null,
    });
    expect(stmt.entries[1]).toMatchObject({ counterpartyName: 'Größe GmbH', valueDate: '2025-01-20', counterpartyIban: null });
    expect(stmt.entries[2]?.valueDate).toBeNull();
    expect(stmt.from).toBe('2025-01-15');
    expect(stmt.to).toBe('2025-01-21');
    expect(checkBalance(stmt)).toEqual({ ok: null });
  });

  it('handles a UTF-8 BOM, ISO dates and a decimal point', () => {
    const csv = '﻿date,amount,text\n2025-03-01,"1,000.25",Test\n2025-03-02,-3.5,Other\n';
    const m: CsvMapping = { separator: ',', encoding: 'utf-8', headerRows: 1, dateFormat: 'YYYY-MM-DD', decimal: '.', columns: { bookingDate: 0, amount: 1, remittance: [2] } };
    const stmt = parseCsv(enc(csv), m, 'EUR');
    expect(stmt.entries.map((e) => [e.bookingDate, e.amount, e.remittance])).toEqual([
      ['2025-03-01', 100025, 'Test'],
      ['2025-03-02', -350, 'Other'],
    ]);
  });

  it('reads a debit and credit column pair', () => {
    const csv = 'Datum;Soll;Haben\n01.02.2025;10,00;\n02.02.2025;;5,25\n03.02.2025;-3,00;\n';
    const m: CsvMapping = { separator: ';', encoding: 'utf-8', headerRows: 1, dateFormat: 'DD.MM.YYYY', decimal: ',', columns: { bookingDate: 0, debit: 1, credit: 2 } };
    expect(parseCsv(enc(csv), m, 'EUR').entries.map((e) => e.amount)).toEqual([-1000, 525, -300]);
    const both = 'Datum;Soll;Haben\n01.02.2025;1,00;2,00\n';
    expect(() => parseCsv(enc(both), m, 'EUR')).toThrowError(expect.objectContaining({ code: 'bad_amount' }));
  });

  it('names the row with the wrong column count', () => {
    const csv = 'a;b;c\n01.02.2025;1,00;x\n02.02.2025;2,00\n';
    const m: CsvMapping = { separator: ';', encoding: 'utf-8', headerRows: 1, dateFormat: 'DD.MM.YYYY', decimal: ',', columns: { bookingDate: 0, amount: 1 } };
    expect(() => parseCsv(enc(csv), m, 'EUR')).toThrowError(expect.objectContaining({ code: 'csv_column_count', message: expect.stringContaining('Row 3') }));
  });

  it('names a bad date and a bad amount with the row, and rejects malformed thousands grouping', () => {
    const m: CsvMapping = { separator: ';', encoding: 'utf-8', headerRows: 1, dateFormat: 'DD.MM.YYYY', decimal: ',', columns: { bookingDate: 0, amount: 1 } };
    expect(() => parseCsv(enc('d;a\n31.02.2025;1,00\n'), m, 'EUR')).toThrowError(expect.objectContaining({ code: 'bad_date', message: expect.stringContaining('Row 2') }));
    expect(() => parseCsv(enc('d;a\n01.02.2025;abc\n'), m, 'EUR')).toThrowError(expect.objectContaining({ code: 'bad_amount', message: expect.stringContaining('Row 2') }));
    expect(() => parseCsv(enc('d;a\n01.02.2025;12.34\n'), m, 'EUR')).toThrowError(expect.objectContaining({ code: 'bad_amount', message: expect.stringContaining('Row 2') }));
    expect(() => parseCsv(enc('d;a\n01.02.2025;1,23.45\n'), m, 'EUR')).toThrowError(expect.objectContaining({ code: 'bad_amount', message: expect.stringContaining('Row 2') }));
    expect(parseCsv(enc('d;a\n01.02.2025;"12.345.678,90"\n'), m, 'EUR').entries[0]?.amount).toBe(1234567890);
    expect(() => parseCsv(enc('d;a\n'), m, 'EUR')).toThrowError(expect.objectContaining({ code: 'csv_no_rows' }));
  });

  it('previews and suggests a mapping', () => {
    const csv = [header, '15.01.2025;16.01.2025;"1.234,50";Müller;XX1;Text;', '20.01.2025;20.01.2025;-62,50;Größe;;Text;'].join('\r\n');
    const preview = previewCsv(latin1(csv));
    expect(preview.separator).toBe(';');
    expect(preview.encoding).toBe('windows-1252');
    expect(preview.rows).toHaveLength(3);
    expect(preview.rows[1]?.[3]).toBe('Müller');
    expect(preview.suggestion).toMatchObject({
      headerRows: 1,
      dateFormat: 'DD.MM.YYYY',
      decimal: ',',
      columns: { bookingDate: 0, valueDate: 1, amount: 2, counterpartyName: 3, counterpartyIban: 4, remittance: [5, 6] },
    });
    expect(detectFormat(latin1(csv))).toBe('csv');
    expect(preview.rows.length).toBeLessThanOrEqual(20);
    expect(previewCsv(enc('Datum,Betrag\n2025-01-01,1.50\n'), { separator: ',' }).suggestion).toMatchObject({ dateFormat: 'YYYY-MM-DD', decimal: '.' });
  });

  const george = (rows: string[][]): Uint8Array => {
    const head = ['Eigener Kontoname', 'Eigene IBAN', 'Buchungsdatum', 'Partnername', 'Partner IBAN', 'BIC/SWIFT', 'Partner Kontonummer', 'Bankleitzahl', 'Betrag', 'Währung', 'Buchungs-Details', 'Buchungsreferenz', 'Notiz', 'Valutadatum', 'Virtuelle Kartennummer', 'Bezahlt mit', 'App', 'Zahlungsreferenz', 'Mandats ID', 'Creditor ID', 'Empfänger-Überprüfung', 'Diese IBAN ist registriert auf'];
    const text = [head, ...rows].map((row) => row.map((field) => `"${field}"`).join(',')).join('\r\n');
    return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  };

  it('reads the export of George with its own suggestion, and leaves the own account out', () => {
    const bytes = george([
      ['Beispielkonto', 'XX11 FAKE 0000 0000 0001', '03.02.2025', 'Kiosk Muster', 'XX22FAKE0000000002', '', '', '', '-1.012,30', 'EUR', 'Zeitung', 'REF-1', '', '04.02.2025', '', '', '', 'ZR 7', '', 'XX98ZZZ000', '', ''],
    ]);
    const preview = previewCsv(bytes);
    expect(preview.suggestion).toMatchObject({ separator: ',', headerRows: 1, dateFormat: 'DD.MM.YYYY', decimal: ',' });
    expect(preview.suggestion.columns).toEqual({ bookingDate: 2, valueDate: 13, amount: 8, currency: 9, counterpartyName: 3, counterpartyIban: 4, bankReference: 11, remittance: [10, 17] });
    expect(parseCsv(bytes, preview.suggestion as CsvMapping, 'EUR').entries[0]).toMatchObject({ bookingDate: '2025-02-03', valueDate: '2025-02-04', amount: -101230, counterpartyIban: 'XX22FAKE0000000002', bankReference: 'REF-1', remittance: 'Zeitung ZR 7' });
    expect(csvAccountIbans(bytes, preview.suggestion as CsvMapping)).toEqual(['XX11FAKE000000000001']);
  });

  it('suggests nothing for the Auftragskonto or a Creditor ID, and no debit or credit beside an amount', () => {
    const german = enc('IBAN Auftragskonto;Bezeichnung Auftragskonto;Buchungstag;Betrag;IBAN;Creditor ID;Debitorennummer\nXX11FAKE000000000001;Giro;03.02.2025;1,00;XX22FAKE0000000002;XX98;5\n');
    expect(previewCsv(german).suggestion.columns).toEqual({ bookingDate: 2, amount: 3, counterpartyIban: 4 });
    expect(csvAccountIbans(german, { separator: ';', encoding: 'utf-8', headerRows: 1 })).toEqual(['XX11FAKE000000000001']);
    expect(previewCsv(enc('Datum;Betrag;Soll;Haben\n03.02.2025;1,00;;1,00\n')).suggestion.columns).toEqual({ bookingDate: 0, amount: 1 });
  });

  it('takes only values shaped like an IBAN from an own-account column', () => {
    const csv = enc('Auftragskonto;Datum\nXX11****0001;03.02.2025\n123456;04.02.2025\n');
    expect(csvAccountIbans(csv, { separator: ';', encoding: 'utf-8', headerRows: 1 })).toEqual([]);
    expect(csvAccountIbans(csv, { separator: ';', encoding: 'utf-8', headerRows: 0 })).toEqual([]);
  });

  it('knows binary from text', () => {
    expect(detectFormat(Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x00, 0x01]))).toBe('unknown');
    expect(detectFormat(Uint8Array.from([0xff, 0xd8, 0xff, 0x00, 0x3b, 0x00]))).toBe('unknown');
    expect(detectFormat(Uint8Array.from([0xff, 0xfe, 0x00, 0x00, 0x3b, 0x00, 0x00, 0x00]))).toBe('unknown');
    expect(detectFormat(enc('just a sentence'))).toBe('unknown');
    expect(detectFormat(new Uint8Array(0))).toBe('unknown');
  });

  it('detects and decodes UTF-16 LE and BE BOM files for camt.053 and CSV', () => {
    const utf16le = (text: string): Uint8Array => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    const utf16be = (text: string): Uint8Array => {
      const le = Buffer.from(text, 'utf16le');
      le.swap16();
      return Buffer.concat([Buffer.from([0xfe, 0xff]), le]);
    };

    for (const version of ['02', '08'] as const) {
      const xml = wrap(version, statement(version, entry(version, { amount: '237.50', sign: 'CRDT', ref: 'U16' })));
      for (const encoded of [utf16le(xml), utf16be(xml)]) {
        expect(detectFormat(encoded)).toBe(`camt.053.001.${version}`);
        const [parsed] = parseCamt053(encoded);
        expect(parsed?.entries[0]?.amount).toBe(23750);
      }
    }

    const unsupported = wrap('02', '', 'camt.052.001');
    expect(detectFormat(utf16le(unsupported))).toEqual({ unsupported: 'camt.052.001.02' });
    expect(detectFormat(utf16be(unsupported))).toEqual({ unsupported: 'camt.052.001.02' });

    const csv = 'Buchungsdatum;Betrag;Partner\n15.01.2025;12,30;Bäckerei\n';
    const mapping: CsvMapping = {
      separator: ';',
      encoding: 'utf-8',
      headerRows: 1,
      dateFormat: 'DD.MM.YYYY',
      decimal: ',',
      columns: { bookingDate: 0, amount: 1, counterpartyName: 2 },
    };
    for (const encoded of [utf16le(csv), utf16be(csv)]) {
      expect(detectFormat(encoded)).toBe('csv');
      expect(previewCsv(encoded).rows[1]).toEqual(['15.01.2025', '12,30', 'Bäckerei']);
      expect(parseCsv(encoded, mapping, 'EUR').entries[0]).toMatchObject({ amount: 1230, counterpartyName: 'Bäckerei' });
    }
  });
});

describe('dedupeKey', () => {
  const base: ParsedEntry = {
    bookingDate: '2025-01-15',
    valueDate: null,
    amount: -500,
    currency: 'EUR',
    counterpartyName: 'A',
    counterpartyIban: 'XX1',
    remittance: 'Kaffee',
    endToEndId: null,
    bankReference: null,
    details: [],
  };

  it('uses the bank reference when there is one', () => {
    const withRef = dedupeKey('acc', { ...base, bankReference: 'REF-9' }, 0);
    expect(withRef).toMatch(/^[0-9a-f]{64}$/);
    // a reused reference on another day is another transaction
    expect(dedupeKey('acc', { ...base, bankReference: 'REF-9', bookingDate: '2025-03-01' }, 0)).not.toBe(withRef);
  });

  it('separates identical rows by position and stays stable', () => {
    const first = dedupeKey('acc', base, 0);
    const second = dedupeKey('acc', base, 1);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).not.toBe(second);
    expect(dedupeKey('acc', { ...base }, 0)).toBe(first);
    expect(dedupeKey('other', base, 0)).not.toBe(first);
    expect(dedupeKey('acc', { ...base, amount: -501 }, 0)).not.toBe(first);
  });
});
