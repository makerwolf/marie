import { DomainError } from '@marie/core';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { readChart } from './chart-file.js';
import { proposeNumber } from './propose.js';

const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const codeOf = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    return error instanceof DomainError ? error.code : String(error);
  }
  return undefined;
};

describe('reading a chart of accounts', () => {
  it('finds the columns of a CSV by its content and headings', () => {
    const read = readChart(text('Kontenplan Kanzlei Muster\r\nKonto;Kz;Bezeichnung;USt\r\n7600;1;"Büromaterial; Druck";20\r\n4000;2;Erlöse 20 %;20\r\n7600;1;Doppelt;20\r\nSumme;;;\r\n'));
    expect(read.columns).toEqual({ number: 0, name: 2 });
    expect(read.accounts).toEqual([{ number: 4000, name: 'Erlöse 20 %' }, { number: 7600, name: 'Büromaterial; Druck' }]);
    expect(read.duplicates).toBe(1);
  });

  it('reads the layout of RZL without headings, in Windows-1252', () => {
    // Chapter 7.5 of the manual: number, external number, kind, currency, two lines of text
    const rows = '2800;;1;EUR;Bank;;\r\n7330;;3;EUR;B\u00fcro;;\r\n';
    const read = readChart(Uint8Array.from(rows, (char) => char.charCodeAt(0)));
    expect(read.accounts).toEqual([{ number: 2800, name: 'Bank' }, { number: 7330, name: 'Büro' }]);
  });

  it('reads a list copied from a PDF, and other columns when a person names them', () => {
    const list = readChart(text('Klasse 4\n4000 Erlöse 20 %\n4010  Erlöse 10 %\n'));
    expect(list.columns).toBeNull();
    expect(list.accounts).toEqual([{ number: 4000, name: 'Erlöse 20 %' }, { number: 4010, name: 'Erlöse 10 %' }]);
    const chosen = readChart(text('1;4000;alt;Erlöse\n2;4010;alt;Mieten\n'), { number: 1, name: 3 });
    expect(chosen.accounts).toEqual([{ number: 4000, name: 'Erlöse' }, { number: 4010, name: 'Mieten' }]);
  });

  it('reads the sheet of an Excel file that has the accounts', () => {
    const sheet = (rows: string): Uint8Array => strToU8(`<?xml version="1.0"?><worksheet xmlns="x"><sheetData>${rows}</sheetData></worksheet>`);
    const bytes = zipSync({
      '[Content_Types].xml': strToU8('<Types/>'),
      'xl/sharedStrings.xml': strToU8('<sst><si><t>Konto</t></si><si><t>Bezeichnung</t></si><si><r><t>Er</t></r><r><t>löse &amp; mehr</t></r></si></sst>'),
      'xl/worksheets/sheet1.xml': sheet('<row r="1"><c r="A1" t="inlineStr"><is><t>Deckblatt 2026</t></is></c></row>'),
      'xl/worksheets/sheet2.xml': sheet('<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2"><v>4000</v></c><c r="C2" t="s"><v>2</v></c></row>'),
    });
    expect(readChart(bytes).accounts).toEqual([{ number: 4000, name: 'Erlöse & mehr' }]);
  });

  it('refuses what is not a chart, with a reason', () => {
    expect(codeOf(() => readChart(text('%PDF-1.7')))).toBe('chart_file_pdf');
    expect(codeOf(() => readChart(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 1])))).toBe('chart_file_old_excel');
    expect(codeOf(() => readChart(text('Hallo Welt')))).toBe('chart_file_no_accounts');
    expect(codeOf(() => readChart(text('')))).toBe('chart_file_no_accounts');
    expect(codeOf(() => readChart(text('PK kein Archiv')))).toBe('chart_file_unreadable');
    expect(codeOf(() => readChart(zipSync({ 'xl/worksheets/sheet1.xml': new Uint8Array(41 * 1024 * 1024) })))).toBe('chart_file_too_large');
  });
});

describe('a chart file that lies about its size', () => {
  /** A workbook whose directory and local headers say 100 bytes for a sheet of 200 MB. */
  function lying(level: 0 | 9): Uint8Array {
    const bytes = Buffer.from(zipSync({ 'xl/worksheets/sheet1.xml': new Uint8Array(level === 0 ? 41 * 1024 * 1024 : 200 * 1024 * 1024) }, { level }));
    bytes.writeUInt32LE(100, 22);
    bytes.writeUInt32LE(100, bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 24);
    return bytes;
  }

  it('is stopped by what really comes out', () => {
    expect(lying(9).length).toBeLessThan(5 * 1024 * 1024);
    expect(codeOf(() => readChart(lying(9)))).toBe('chart_file_too_large');
  });

  it('is stopped when its entries share their input', () => {
    const one = Buffer.from(zipSync({ 'xl/worksheets/sheet1.xml': strToU8('<worksheet/>'.repeat(10)) }, { level: 0 }));
    const at = one.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    const end = one.indexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const entry = one.subarray(at, end);
    const directory = Buffer.concat(Array.from({ length: 50 }, () => entry));
    const tail = Buffer.from(one.subarray(end));
    tail.writeUInt16LE(50, 8);
    tail.writeUInt16LE(50, 10);
    tail.writeUInt32LE(directory.length, 12);
    expect(codeOf(() => readChart(Buffer.concat([one.subarray(0, at), directory, tail])))).toBe('chart_file_too_large');
  });
});

describe('proposing a number', () => {
  const chart = [
    { number: 4000, name: 'Erlöse 20 %' },
    { number: 4010, name: 'Erlöse 10 %' },
    { number: 7600, name: 'Büromaterial und Drucksorten' },
    { number: 7380, name: 'Telefon, Internet' },
    { number: 7790, name: 'Spesen des Geldverkehrs' },
  ];
  it('proposes only what is clearly alike', () => {
    expect(proposeNumber('Büromaterial', chart)).toBe(7600);
    expect(proposeNumber('Telefon und Internet', chart)).toBe(7380);
    // two equally good ones, and none
    expect(proposeNumber('Erlöse', chart)).toBeNull();
    expect(proposeNumber('Reisekosten', chart)).toBeNull();
  });
});
