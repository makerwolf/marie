import type { HandoverEntry, HandoverInquiryPost, HandoverInvoice, HandoverReceipt } from '@marie/core';
import type { Account } from '@marie/ledger';
import { unzipSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  accountsCsv,
  assetsCsv,
  balancesCsv,
  contentsCsv,
  documentsCsv,
  inquiriesCsv,
  invoicesCsv,
  journalCsv,
  openItemsCsv,
  privateCsv,
  receiptsCsv,
  vatReturnsCsv,
  type PathIndex,
} from './build.js';
import { localeOf, PathNamer, renderCsv, safeName } from './csv.js';
import { readmeText } from './readme.js';
import { ZipStreamWriter } from './zip.js';

const account = (id: string, key: string, name: string, kind: Account['kind'] = 'expense', active = true): Account => ({
  id, key, name, kind, active, templateKey: null, systemRole: null, defaultTaxCode: null, deductibleBp: 10000, visibleInSimpleMode: true, parentId: null, imported: false, reportsAs: null, defaultPrivateShareBp: null, defaultPrivateShareNote: null,
});
const accounts = [account('a1', '4000', 'Büromaterial'), account('a2', '2800', 'Bank', 'asset', true), account('a3', '9999', '=Formel')];

const line = (position: number, accountId: string, amount: number, extra: Partial<HandoverEntry['lines'][number]> = {}): HandoverEntry['lines'][number] => ({
  position, accountId, amount, currency: 'EUR', taxCode: null, taxAmount: null, taxBase: null, taxPointDate: null, originalAmount: null, originalCurrency: null, receiptId: null, documentId: null, ...extra,
});
const entry = (extra: Partial<HandoverEntry> & Pick<HandoverEntry, 'id' | 'sequenceNo' | 'lines'>): HandoverEntry => ({
  entryDate: '2026-03-02', description: 'Papier', sourceType: 'receipt', sourceId: null, postedAt: '2026-03-02T10:00:00.000Z', postedBy: 'Olga Owner', reversesSequenceNo: null, reversedBySequenceNo: null, ...extra,
});

const receipt = (extra: Partial<HandoverReceipt> = {}): HandoverReceipt => ({
  id: 'r1-0000', number: 'R-1', issueDate: '2026-03-01', supplierName: 'Foto Handel GmbH', kind: 'invoice', direction: 'expense', status: 'booked', currency: 'EUR',
  net: 10000, tax: 2000, gross: 12000, paidBase: null, paidOn: '2026-03-02', entryNumbers: [1], files: [], ...extra,
});
const invoice = (extra: Partial<HandoverInvoice> = {}): HandoverInvoice => ({
  id: 'd1-0000', number: 'RE-1', type: 'invoice', status: 'issued', issueDate: '2026-05-10', contactName: 'Kunde AG', contactVatId: null, currency: 'EUR', net: 100000, tax: 20000, gross: 120000,
  paid: 0, paidOn: null, deducted: 0, entryNumbers: [], files: [], ...extra,
});
const paths: PathIndex = { receipt: new Map([['r1-0000', ['dokumente/belege/R-1_scan.pdf']]]), invoice: new Map([['d1-0000', ['dokumente/rechnungen/RE-1_RE-1.pdf']]]) };

/** Splits the text of a CSV of this package into rows of fields (the quoting of `csvField`). */
function parse(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const body = text.replace(/^﻿/u, '');
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i] as string;
    if (quoted) {
      if (char === '"' && body[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ';') {
      row.push(field);
      field = '';
    } else if (char === '\r' && body[i + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else field += char;
  }
  return rows;
}

describe('handover tables', () => {
  it('writes the journal with debit and credit apart, a reversal marked on both entries, the posting person and the documents of the source', () => {
    const entries = [
      entry({ id: 'e1', sequenceNo: 1, sourceId: 'r1-0000', reversedBySequenceNo: 2, lines: [line(1, 'a1', 10000, { taxCode: 'AT:vat.standard', taxAmount: 2000, receiptId: 'r1-0000' }), line(2, 'a2', -10000)] }),
      entry({ id: 'e2', sequenceNo: 2, entryDate: '2026-03-05', description: 'Storno Papier', reversesSequenceNo: 1, postedBy: 'agent', lines: [line(1, 'a1', -10000), line(2, 'a2', 10000)] }),
    ];
    const rows = parse(journalCsv({ entries, accounts, receipts: [receipt()], invoices: [], paths, locale: 'de' }));
    expect(rows[0]).toEqual(['Buchungsnummer', 'Datum', 'Buchungstext', 'Konto', 'Kontoname', 'Soll', 'Haben', 'Währung', 'Steuercode', 'Steuerbetrag', 'Ursprungswährung', 'Ursprungsbetrag', 'Herkunft', 'Beleg oder Rechnung', 'Storno von', 'Storniert durch', 'Gebucht von', 'Dokumente']);
    expect(rows).toHaveLength(5);
    expect(rows[1]).toEqual(['1', '2026-03-02', 'Papier', '4000', 'Büromaterial', '100,00', '', 'EUR', 'AT:vat.standard', '20,00', '', '', 'Beleg', 'Beleg R-1', '', '2', 'Olga Owner', 'dokumente/belege/R-1_scan.pdf']);
    expect(rows[2]?.slice(5, 7)).toEqual(['', '100,00']);
    expect(rows[3]?.[0]).toBe('2');
    expect(rows[3]?.[14]).toBe('1');
    expect(rows[3]?.[16]).toBe('agent');
  });

  it('uses English words and a decimal point for an English organization, and guards a text that starts like a formula', () => {
    const entries = [entry({ id: 'e1', sequenceNo: 1, description: '=SUM(A1)', lines: [line(1, 'a3', 5, { originalAmount: 6, originalCurrency: 'USD' }), line(2, 'a2', -5)] })];
    const rows = parse(journalCsv({ entries, accounts, receipts: [], invoices: [], paths, locale: 'en' }));
    expect(rows[0]?.slice(0, 3)).toEqual(['Entry number', 'Date', 'Description']);
    expect(rows[1]?.[2]).toBe("'=SUM(A1)");
    expect(rows[1]?.[4]).toBe("'=Formel");
    expect(rows[1]?.slice(5, 12)).toEqual(['0.05', '', 'EUR', '', '', 'USD', '0.06']);
  });

  it('lists the chart sorted by key and the balances with the movement of the period, leaving out accounts without any', () => {
    const chart = parse(accountsCsv([accounts[1] as Account, accounts[0] as Account], 'de'));
    expect(chart).toEqual([['Konto', 'Name', 'Art', 'Aktiv'], ['2800', 'Bank', 'Aktiva', 'ja'], ['4000', 'Büromaterial', 'Aufwand', 'ja']]);
    const balances = parse(
      balancesCsv(
        accounts,
        [
          { accountId: 'a2', currency: 'EUR', before: 50000, debit: 0, credit: 12000 },
          { accountId: 'a1', currency: 'EUR', before: 0, debit: 10000, credit: 0 },
          { accountId: 'a3', currency: 'EUR', before: 0, debit: 0, credit: 0 },
        ],
        'de',
      ),
    );
    expect(balances).toEqual([
      ['Konto', 'Kontoname', 'Währung', 'Saldo zu Beginn', 'Soll', 'Haben', 'Saldo am Ende'],
      ['2800', 'Bank', 'EUR', '500,00', '0,00', '120,00', '380,00'],
      ['4000', 'Büromaterial', 'EUR', '0,00', '100,00', '0,00', '100,00'],
    ]);
  });

  it('shows a receipt in the base currency with its amounts and one in a foreign currency with the original amounts beside the base gross', () => {
    const rows = parse(
      receiptsCsv([receipt(), receipt({ id: 'r2', number: null, supplierName: 'Adobe Inc.', currency: 'USD', net: 5000, tax: 0, gross: 5000, paidBase: 4600, entryNumbers: [3, 4] }), receipt({ id: 'r3', number: 'R-3', status: 'ready', paidOn: null, entryNumbers: [] })], { baseCurrency: 'EUR', locale: 'de', paths }),
    );
    expect(rows[1]).toEqual(['R-1', '2026-03-01', 'Foto Handel GmbH', 'Ausgabe', 'Rechnung', 'gebucht', '2026-03-02', '100,00', '20,00', '120,00', 'EUR', '', '', '', '', '1', 'dokumente/belege/R-1_scan.pdf']);
    expect(rows[2]).toEqual(['', '2026-03-01', 'Adobe Inc.', 'Ausgabe', 'Rechnung', 'gebucht', '2026-03-02', '', '', '46,00', 'EUR', 'USD', '50,00', '0,00', '50,00', '3 | 4', '']);
    expect(rows[3]?.[5]).toBe('bereit');
    expect(rows[3]?.[6]).toBe('');
  });

  it('names the pages a receipt holds of a shared file (ADR-0066)', () => {
    const file = { fileId: 'f1', name: 'order.pdf', size: 1, sha256: 'x', mimeType: 'application/pdf', role: 'file' as const, revision: null };
    const shared: PathIndex = { receipt: new Map([['r1-0000', ['dokumente/belege/order.pdf']], ['r2-0000', ['dokumente/belege/order.pdf']]]), invoice: new Map() };
    const rows = parse(
      receiptsCsv([receipt({ files: [{ ...file, pages: { from: 1, to: 2 } }] }), receipt({ id: 'r2-0000', files: [{ ...file, pages: { from: 3, to: 3 } }] }), receipt({ id: 'r1-0000', files: [{ ...file, pages: null }] })], { baseCurrency: 'EUR', locale: 'en', paths: shared }),
    );
    expect(rows[1]?.[16]).toBe('dokumente/belege/order.pdf (pages 1-2)');
    expect(rows[3]?.[16]).toBe('dokumente/belege/order.pdf');
  });

  it('shows an unpaid invoice without a payment date and the open items with what is open', () => {
    const rows = parse(invoicesCsv([invoice(), invoice({ id: 'd2', number: 'RE-2', status: 'partly_paid', paid: 50000, paidOn: '2026-06-03', entryNumbers: [7] })], { baseCurrency: 'EUR', locale: 'en', paths }));
    expect(rows[1]).toEqual(['RE-1', 'Invoice', '2026-05-10', 'Kunde AG', 'issued', '', '1000.00', '200.00', '1200.00', '0.00', 'EUR', '', '', '', '', '', 'dokumente/rechnungen/RE-1_RE-1.pdf', '0.00']);
    expect(rows[2]?.slice(4, 10)).toEqual(['partly paid', '2026-06-03', '1000.00', '200.00', '1200.00', '500.00']);
    const open = parse(
      openItemsCsv(
        [{ id: 'r1', number: 'R-9', issueDate: '2026-12-20', dueDate: null, supplierName: 'Lieferant', direction: 'expense', status: 'ready', currency: 'EUR', gross: 2400 }],
        [{ id: 'd2', number: 'RE-2', type: 'invoice', status: 'partly_paid', issueDate: '2026-05-10', dueDate: '2026-05-24', contactName: 'Kunde AG', currency: 'EUR', gross: 120000, paid: 50000, deducted: 0 }],
        'de',
      ),
    );
    expect(open[1]).toEqual(['Rechnung', 'RE-2', '2026-05-10', '2026-05-24', 'Kunde AG', 'Einnahme', 'teilweise bezahlt', 'EUR', '1200,00', '500,00', '700,00', '0,00']);
    expect(open[2]).toEqual(['Beleg', 'R-9', '2026-12-20', '', 'Lieferant', 'Ausgabe', 'bereit', 'EUR', '24,00', '0,00', '24,00', '0,00']);
  });

  it('gives the header and every row of a table the same number of columns, and the deducted amount sits under its header in the invoices', () => {
    const base = { baseCurrency: 'EUR', locale: 'de' as const, paths };
    const receipts = parse(receiptsCsv([receipt(), receipt({ id: 'r2', currency: 'USD', paidBase: 4600 })], base));
    const invoices = parse(invoicesCsv([invoice({ deducted: 5000 }), invoice({ id: 'd3', currency: 'USD', deducted: 700 })], base));
    const open = parse(
      openItemsCsv(
        [{ id: 'r1', number: 'R-9', issueDate: '2026-12-20', dueDate: null, supplierName: 'L', direction: 'expense', status: 'ready', currency: 'EUR', gross: 2400 }],
        [{ id: 'd2', number: 'RE-2', type: 'invoice', status: 'partly_paid', issueDate: '2026-05-10', dueDate: null, contactName: 'K', currency: 'EUR', gross: 120000, paid: 50000, deducted: 0 }],
        'de',
      ),
    );
    const journal = parse(journalCsv({ entries: [entry({ id: 'e1', sequenceNo: 1, lines: [line(1, 'a1', 1000), line(2, 'a2', -1000)] })], accounts, receipts: [receipt()], invoices: [], paths, locale: 'de' }));
    for (const table of [receipts, invoices, open, journal, parse(accountsCsv(accounts, 'de'))]) {
      for (const row of table) expect(row).toHaveLength(table[0]?.length as number);
    }
    expect(receipts[0]?.at(-1)).toBe('Dateien');
    expect(invoices[0]?.at(-1)).toBe('Abgezogen');
    expect(invoices[1]?.at(-1)).toBe('50,00');
    expect(invoices[2]?.at(-1)).toBe('');
  });

  it('writes every table of an organization that has nothing with its header row', () => {
    const tables = [
      journalCsv({ entries: [], accounts: [], receipts: [], invoices: [], paths: { receipt: new Map(), invoice: new Map() }, locale: 'de' }),
      accountsCsv([], 'de'),
      balancesCsv([], [], 'de'),
      receiptsCsv([], { baseCurrency: 'EUR', locale: 'de', paths }),
      invoicesCsv([], { baseCurrency: 'EUR', locale: 'de', paths }),
      openItemsCsv([], [], 'de'),
      vatReturnsCsv([], 'de'),
      assetsCsv([], 'de'),
      privateCsv({ rows: [], entries: new Map(), receipts: new Map(), invoices: new Map(), locale: 'de' }),
      inquiriesCsv([], 'de'),
      documentsCsv([], 'de'),
      contentsCsv([], 'de'),
    ];
    for (const table of tables) {
      expect(table.startsWith('﻿')).toBe(true);
      expect(parse(table)).toHaveLength(1);
      expect(table.endsWith('\r\n')).toBe(true);
    }
  });

  it('lists a stored VAT return per line, and a return filed elsewhere without lines', () => {
    const rows = parse(
      vatReturnsCsv(
        [
          { formKey: 'AT:u30', formVersion: '2026', from: '2026-04-01', to: '2026-04-30', status: 'submitted', origin: 'marie', submittedOn: '2026-06-15', lines: [{ key: '060', label: 'Vorsteuer', amount: 2000 }] },
          { formKey: 'AT:u30', formVersion: '2026', from: '2026-05-01', to: '2026-05-31', status: 'submitted', origin: 'external', submittedOn: '2026-07-15', lines: [] },
        ],
        'de',
      ),
    );
    expect(rows[1]).toEqual(['AT:u30', '2026', '2026-04-01', '2026-04-30', 'eingereicht', '2026-06-15', 'MARIE', '060', 'Vorsteuer', '20,00']);
    expect(rows[2]).toEqual(['AT:u30', '2026', '2026-05-01', '2026-05-31', 'eingereicht', '2026-07-15', 'extern eingereicht', '', '', '']);
  });

  it('puts the years of the asset register into one table and private lines with their entry number', () => {
    const assets = parse(assetsCsv([{ year: 2025, header: ['Bezeichnung', 'Klasse'], rows: [['Kamera', 'Kamera']] }, { year: 2026, header: ['Bezeichnung', 'Klasse'], rows: [['Kamera', 'Kamera']] }], 'de'));
    expect(assets).toEqual([['Jahr', 'Bezeichnung', 'Klasse'], ['2025', 'Kamera', 'Kamera'], ['2026', 'Kamera', 'Kamera']]);
    const priv = parse(
      privateCsv({
        rows: [{ entryId: 'e1', entryDate: '2026-02-01', description: 'Entnahme', amount: 30000, currency: 'EUR', kind: 'withdrawal', purpose: null, receiptId: null, documentId: null }],
        entries: new Map([['e1', { sequenceNo: 9 }]]),
        receipts: new Map(),
        invoices: new Map(),
        locale: 'de',
      }),
    );
    expect(priv[1]).toEqual(['9', '2026-02-01', 'Entnahme', 'Entnahme', '', '300,00', 'EUR', '']);
  });

  it('writes one row per sent post of the inquiries, with the subject, the state and the author', () => {
    const posts: HandoverInquiryPost[] = [
      { inquiryId: 'i1', subjectKind: 'receipt', subjectLabel: 'Foto Handel R-1', state: 'answered', authorName: 'Berta Beraterin', side: 'advisor', sentAt: '2026-04-01T08:00:00.000Z', text: 'Fehlt ein Beleg?\nBitte prüfen; "danke"' },
      { inquiryId: 'i2', subjectKind: null, subjectLabel: null, state: 'open', authorName: 'Olga Owner', side: 'organization', sentAt: '2026-04-02T08:00:00.000Z', text: 'Allgemein' },
    ];
    const rows = parse(inquiriesCsv(posts, 'de'));
    expect(rows[1]).toEqual(['i1', 'Beleg Foto Handel R-1', 'beantwortet', 'Berta Beraterin', 'Steuerberatung', '2026-04-01T08:00:00.000Z', 'Fehlt ein Beleg?\nBitte prüfen; "danke"']);
    expect(rows[2]?.slice(1, 3)).toEqual(['allgemein', 'offen']);
  });

  it('says in the readme what the package is, what each file holds, the counts and the rules; German for a German organization', () => {
    const text = readmeText({
      locale: 'de', organization: 'Muster e.U.', baseCurrency: 'EUR', from: '2026-01-01', to: '2026-12-31', createdAt: new Date('2027-01-10T09:00:00Z'), createdBy: 'Olga Owner', version: '1.2.3',
      files: [{ path: 'journal.csv', description: 'Journal' }], contentsFile: 'inhalt.csv', documentFolders: ['dokumente/belege', 'dokumente/rechnungen', 'dokumente/bank'], documents: { count: 4 }, registerUnavailable: [2024],
      counts: { entries: 3, entryLines: 6, accounts: 10, receipts: 2, invoices: 1, openItems: 1, vatReturns: 0, assets: 0, privateRows: 0, inquiryPosts: 0, statements: 1 },
    });
    for (const expected of ['Muster e.U.', '2026-01-01 bis 2026-12-31', 'Olga Owner', 'MARIE Version: 1.2.3', 'journal.csv: Journal', 'Buchungen: 3 (6 Buchungszeilen)', 'Dokumente (Dateien): 4', 'Entwürfe sind nicht enthalten', 'inhalt.csv nennt jede Datei', 'Anlageverzeichnis erstellt werden, weil die Regeln des Landes sie nicht abdecken: 2024']) {
      expect(text).toContain(expected);
    }
    expect(text).not.toMatch(/gesetz|§|erfüllt/iu);
  });
});

describe('handover file names and the archive writer', () => {
  it('makes names safe and unique', () => {
    expect(safeName('../../etc/passwd')).toBe('_.._etc_passwd');
    expect(safeName('Rechnung 1/2026: "final".pdf')).toBe('Rechnung_1_2026_final_.pdf');
    expect(safeName('.hidden')).toBe('_hidden');
    expect(safeName('x'.repeat(300) + '.pdf', 40)).toHaveLength(40);
    expect(safeName('x'.repeat(300) + '.pdf', 40).endsWith('.pdf')).toBe(true);
    const namer = new PathNamer();
    expect(namer.unique('d', 'a.pdf')).toBe('d/a.pdf');
    expect(namer.unique('d', 'A.pdf')).toBe('d/A-2.pdf');
    expect(namer.unique('d', 'a.pdf')).toBe('d/a-3.pdf');
    expect(localeOf('de-AT')).toBe('de');
    expect(localeOf('en')).toBe('en');
    expect(renderCsv([['a;b', 'c']])).toBe('﻿"a;b";c\r\n');
  });

  it('streams stored and deflated entries in chunks and reads back with UTF-8 names', async () => {
    const chunks: Uint8Array[] = [];
    const writer = new ZipStreamWriter(async (chunk) => void chunks.push(chunk), new Date('2026-12-11T10:00:00Z'));
    await writer.addBytes('journal.csv', new TextEncoder().encode('a;b\r\n'.repeat(1000)), true);
    const big = Uint8Array.from({ length: 300_000 }, (_, index) => index % 251);
    async function* parts(): AsyncGenerator<Uint8Array> {
      for (let offset = 0; offset < big.length; offset += 65_536) yield big.subarray(offset, offset + 65_536);
    }
    await writer.addStream('dokumente/belege/Müller_Beleg.pdf', parts());
    await writer.addStream('leer.txt', (async function* () {})());
    await writer.finish();
    expect(chunks.length).toBeGreaterThan(4);
    const total = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let at = 0;
    for (const chunk of chunks) {
      total.set(chunk, at);
      at += chunk.length;
    }
    const files = unzipSync(total);
    expect(Object.keys(files).sort()).toEqual(['dokumente/belege/Müller_Beleg.pdf', 'journal.csv', 'leer.txt']);
    expect(files['dokumente/belege/Müller_Beleg.pdf']).toEqual(big);
    expect(strFromU8(files['journal.csv'] as Uint8Array).length).toBe('a;b\r\n'.length * 1000);
    expect(files['leer.txt']).toHaveLength(0);
  });
});
