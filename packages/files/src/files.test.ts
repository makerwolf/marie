import { describe, expect, it } from 'vitest';
import { base64Length, decodeBase64, encodeBase64 } from './base64.js';
import { FileError } from './errors.js';
import { MAX_FILE_NAME_LENGTH, sanitizeFileName } from './name.js';
import { DEFAULT_MAX_FILE_BYTES, checkUpload, sniffMimeType } from './sniff.js';
import { InMemoryFileStore, parseStorageKey, sha256Hex, storageKeyFor } from './store.js';
import { concatBytes, sampleJpeg, samplePdf, samplePng, sampleXml, textBytes } from './testing.js';

const ORG = '00000000-0000-7000-8000-000000000001';

describe('type sniffing', () => {
  it('recognises the four allowed types by their content', () => {
    expect(sniffMimeType(samplePdf())).toBe('application/pdf');
    expect(sniffMimeType(samplePng())).toBe('image/png');
    expect(sniffMimeType(sampleJpeg())).toBe('image/jpeg');
    expect(sniffMimeType(sampleXml())).toBe('application/xml');
    // BOM and leading whitespace before the XML declaration are fine
    expect(sniffMimeType(concatBytes(Uint8Array.from([0xef, 0xbb, 0xbf]), textBytes('\n  <invoice/>')))).toBe('application/xml');
    expect(sniffMimeType(textBytes('<Invoice xmlns="urn:x">\u00e4\u00f6</Invoice>'))).toBe('application/xml');
    expect(sniffMimeType(textBytes('<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"/>'))).toBe('application/xml');
    expect(sniffMimeType(textBytes('<ubl:Invoice xmlns:ubl="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"/>'))).toBe('application/xml');
  });

  it('recognises delimited text (bank statements), in UTF-8 and in a single-byte encoding, and nothing that only looks like it', () => {
    expect(sniffMimeType(textBytes('Datum;Betrag;Text\n01.02.2025;-12,30;Brot\n'))).toBe('text/csv');
    expect(sniffMimeType(textBytes('﻿date,amount\r\n2025-02-01,1.00\r\n'))).toBe('text/csv');
    expect(sniffMimeType(concatBytes(textBytes('Datum;Text\n01.02.2025;B'), Uint8Array.from([0xe4]), textBytes('ckerei\n')))).toBe('text/csv');
    expect(checkUpload(textBytes('a\tb\n1\t2\n'), { allowCsv: true })).toBe('text/csv');
    // only where the caller allows it: receipts and the other uploads refuse delimited text
    expect(() => checkUpload(textBytes('a\tb\n1\t2\n'))).toThrowError(expect.objectContaining({ code: 'unsupported_file_type' }));
    for (const [name, text] of [
      ['no separator in the first line', 'just words\nand more, words\n'],
      ['JSON', '{"a": 1, "b": 2}'],
      ['a list', '[1, 2, 3]'],
      ['markup with commas', 'a, b <script>x</script>'],
      ['a script with a comma', '#!/bin/sh\necho a,b\n'],
      ['a control character', 'a;b\u0007\n1;2\n'],
      ['a NUL byte', 'a;b\u0000\n'],
    ] as const) {
      expect(sniffMimeType(textBytes(text)), name).toBeUndefined();
    }
  });

  it('accepts XML and CSV in UTF-16 with a byte order mark only where the caller asks, and checks the decoded text', () => {
    const le = (text: string): Uint8Array => concatBytes(Uint8Array.from([0xff, 0xfe]), new Uint8Array(Buffer.from(text, 'utf16le')));
    const be = (text: string): Uint8Array => concatBytes(Uint8Array.from([0xfe, 0xff]), new Uint8Array(Buffer.from(text, 'utf16le').swap16()));
    const xml = '<?xml version="1.0" encoding="UTF-16"?><Document xmlns="urn:x">\u00e4</Document>';
    const csv = 'Datum;Betrag;Text\n01.02.2025;-12,30;B\u00e4ckerei\n';
    for (const encode of [le, be]) {
      expect(sniffMimeType(encode(xml), { utf16: true })).toBe('application/xml');
      expect(sniffMimeType(encode(csv), { utf16: true })).toBe('text/csv');
      expect(checkUpload(encode(xml), { allowUtf16: true })).toBe('application/xml');
      expect(checkUpload(encode(csv), { allowCsv: true, allowUtf16: true })).toBe('text/csv');
      // not asked for: no allowed type (receipts, logos, and a stored file on its way out)
      expect(sniffMimeType(encode(xml))).toBeUndefined();
      expect(sniffMimeType(encode(csv))).toBeUndefined();
      expect(() => checkUpload(encode(xml))).toThrowError(expect.objectContaining({ code: 'unsupported_file_type' }));
      expect(() => checkUpload(encode(csv), { allowCsv: true })).toThrowError(expect.objectContaining({ code: 'unsupported_file_type' }));
      // the same refusals as in UTF-8
      for (const [name, text] of [
        ['HTML', '<html><body>hi</body></html>'],
        ['SVG by namespace', '<x xmlns="http://www.w3.org/2000/svg"/>'],
        ['a document type', '<!DOCTYPE a [<!ENTITY b "c">]><a/>'],
        ['a stylesheet instruction', '<?xml-stylesheet href="a.xsl"?><a/>'],
        ['markup in delimited text', 'a;b <script>x</script>\n'],
        ['a control character', 'a;b\u0007\n1;2\n'],
        ['a NUL character', 'a;b\u0000\n'],
        ['no separator', 'just words\n'],
      ] as const) {
        expect(sniffMimeType(encode(text), { utf16: true }), name).toBeUndefined();
      }
    }
    // a long file whose head ends inside a surrogate pair, and half a pair at the end of a short one
    expect(sniffMimeType(le(`<a>${'x'.repeat(2043)}\u{1F600}${'y'.repeat(100)}</a>`), { utf16: true })).toBe('application/xml');
    expect(sniffMimeType(concatBytes(le('<a/>'), Uint8Array.from([0x3d, 0xd8])), { utf16: true })).toBeUndefined();
    // UTF-32 starts with the same two bytes
    expect(sniffMimeType(concatBytes(Uint8Array.from([0xff, 0xfe, 0x00, 0x00]), new Uint8Array(Buffer.from('<a/>', 'utf16le'))), { utf16: true })).toBeUndefined();
  });

  it('refuses executables, archives, scripts and web content, whatever they are called', () => {
    const refused: Array<[string, Uint8Array]> = [
      ['Windows executable', concatBytes(textBytes('MZ'), new Uint8Array(64))],
      ['ELF executable', concatBytes(Uint8Array.from([0x7f, 0x45, 0x4c, 0x46]), new Uint8Array(64))],
      ['Mach-O executable', Uint8Array.from([0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00])],
      ['ZIP (also Office files)', concatBytes(textBytes('PK\u0003\u0004'), new Uint8Array(30))],
      ['shell script', textBytes('#!/bin/sh\nrm -rf /\n')],
      ['HTML', textBytes('<!DOCTYPE html><html><script>alert(1)</script></html>')],
      ['HTML without doctype', textBytes('<html><body>hi</body></html>')],
      ['HTML with namespace prefix', textBytes('<h:html xmlns:h="http://www.w3.org/1999/xhtml"><h:script>alert(1)</h:script></h:html>')],
      ['XHTML with namespace prefix', textBytes('<x:xhtml xmlns:x="http://www.w3.org/1999/xhtml"/>')],
      ['SVG namespace on arbitrary root', textBytes('<doc xmlns="http://www.w3.org/2000/svg"/>')],
      ['XHTML namespace on arbitrary root', textBytes('<doc xmlns="http://www.w3.org/1999/xhtml"/>')],
      ['SVG (XML, but active content)', textBytes('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')],
      ['SVG with namespace prefix', textBytes('<?xml version="1.0"?><svg:svg xmlns:svg="http://www.w3.org/2000/svg" onload="alert(1)"/>')],
      ['SVG with uppercase namespace prefix', textBytes('<SVG:SVG xmlns:SVG="http://www.w3.org/2000/svg"/>')],
      ['Script with namespace prefix', textBytes('<s:script xmlns:s="urn:x">alert(1)</s:script>')],
      ['XSLT stylesheet', textBytes('<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"/>')],
      ['XSLT stylesheet with arbitrary prefix', textBytes('<t:stylesheet version="1.0" xmlns:t="http://www.w3.org/1999/XSL/Transform"/>')],
      ['XSLT transform with arbitrary prefix', textBytes('<t:transform version="1.0" xmlns:t="http://www.w3.org/1999/XSL/Transform"/>')],
      ['XSD schema with arbitrary prefix', textBytes('<xsd:schema xmlns:xsd="http://www.w3.org/2001/XMLSchema"/>')],
      ['XML with a style sheet instruction', textBytes('<?xml version="1.0"?><?xml-stylesheet href="x.xsl"?><a/>')],
      ['XML with a document type', textBytes('<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>')],
      ['plain text', textBytes('hello')],
      ['PDF signature not at the start', textBytes('GIF89a%PDF-1.4')],
      ['PDF signature after a script', textBytes('<script>x</script>%PDF-1.4')],
      ['text that is not UTF-8', Uint8Array.from([0x3c, 0x61, 0x3e, 0xff, 0xfe, 0x3c, 0x2f, 0x61, 0x3e])],
      ['XML with a NUL', concatBytes(textBytes('<a>'), Uint8Array.from([0]), textBytes('</a>'))],
    ];
    for (const [name, bytes] of refused) {
      expect(sniffMimeType(bytes), name).toBeUndefined();
      expect(() => checkUpload(bytes), name).toThrowError(expect.objectContaining({ code: 'unsupported_file_type' }));
    }
  });

  it('accepts a JSON object document only when the caller allows it, and never as a type of its own', () => {
    const json = textBytes('{ "total": 1, "objects": [] }');
    expect(sniffMimeType(json)).toBeUndefined();
    expect(() => checkUpload(json)).toThrowError(expect.objectContaining({ code: 'unsupported_file_type' }));
    expect(() => checkUpload(json, { allowCsv: true })).toThrowError(expect.objectContaining({ code: 'unsupported_file_type' }));
    expect(checkUpload(json, { allowJson: true })).toBe('application/json');
    expect(checkUpload(concatBytes(new Uint8Array([0xef, 0xbb, 0xbf]), textBytes('\n {"objects":[]}')), { allowJson: true })).toBe('application/json');
    for (const bad of ['[1,2]', '{', '{ not json', '<html></html>', '{"a" 1}', 'MZ{"a":1}']) {
      expect(() => checkUpload(textBytes(bad), { allowJson: true }), bad).toThrowError(expect.objectContaining({ code: 'unsupported_file_type' }));
    }
    expect(() => checkUpload(new Uint8Array([0x7b, 0x22, 0x61, 0x22, 0x3a, 0xff, 0xfe]), { allowJson: true })).toThrow(FileError);
  });

  it('ignores any claim of the client: only bytes count', () => {
    // There is no parameter for a name or a claimed type; a PDF is a PDF and an executable stays one, whatever it is called.
    expect(checkUpload(samplePdf())).toBe('application/pdf');
    expect(() => checkUpload(concatBytes(textBytes('MZ'), new Uint8Array(10)))).toThrow(FileError);
  });

  it('refuses empty and oversized files, with the limit configurable', () => {
    expect(() => checkUpload(new Uint8Array())).toThrowError(expect.objectContaining({ code: 'empty_file' }));
    const big = concatBytes(samplePdf(), new Uint8Array(1000));
    expect(() => checkUpload(big, { maxBytes: 999 })).toThrowError(expect.objectContaining({ code: 'file_too_large' }));
    expect(checkUpload(big, { maxBytes: big.length })).toBe('application/pdf');
    expect(DEFAULT_MAX_FILE_BYTES).toBe(20 * 1024 * 1024);
    expect(() => checkUpload(concatBytes(samplePdf(), new Uint8Array(DEFAULT_MAX_FILE_BYTES)))).toThrowError(expect.objectContaining({ code: 'file_too_large' }));
  });
});

describe('file names', () => {
  it('cuts off directories, strips control and bidi characters, and limits the length', () => {
    expect(sanitizeFileName('invoice.pdf')).toBe('invoice.pdf');
    expect(sanitizeFileName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFileName('C:\\Users\\me\\Rechnung 1.pdf')).toBe('Rechnung 1.pdf');
    expect(sanitizeFileName('a\u0000b\u0007c\n.pdf')).toBe('abc.pdf');
    expect(sanitizeFileName('invoice\u202Efdp.exe')).toBe('invoicefdp.exe');
    expect(sanitizeFileName('  .hidden   file  ')).toBe('hidden file');
    expect(sanitizeFileName('\u200b\u0000')).toBe('unnamed');
    expect(sanitizeFileName('')).toBe('unnamed');
    expect(sanitizeFileName('x'.repeat(1000))).toHaveLength(MAX_FILE_NAME_LENGTH);
    expect([...sanitizeFileName('\u{1F600}'.repeat(500))]).toHaveLength(MAX_FILE_NAME_LENGTH);
  });
});

describe('base64', () => {
  it('round-trips and refuses anything but strict standard base64', () => {
    const bytes = samplePdf('x');
    expect(decodeBase64(encodeBase64(bytes), 1000)).toEqual(bytes);
    expect(base64Length(1)).toBe(4);
    expect(base64Length(3)).toBe(4);
    expect(base64Length(4)).toBe(8);
    for (const bad of ['not base64!', 'QQ', 'QQ=', 'Q Q==', 'QUJD\n', '____', 'QUJD=']) {
      expect(() => decodeBase64(bad, 1000), bad).toThrowError(expect.objectContaining({ code: 'invalid_encoding' }));
    }
    expect(() => decodeBase64(encodeBase64(new Uint8Array(100)), 10)).toThrowError(expect.objectContaining({ code: 'file_too_large' }));
  });

  it('decodes a file of many megabytes (a regular expression with a repeated group overflowed the stack here)', () => {
    const big = new Uint8Array(15 * 1024 * 1024).fill(0x41);
    expect(decodeBase64(encodeBase64(big), 20 * 1024 * 1024)).toHaveLength(big.length);
    expect(() => decodeBase64(`${encodeBase64(big)}=`, 20 * 1024 * 1024)).toThrowError(expect.objectContaining({ code: 'invalid_encoding' }));
  });
});

describe('in-memory file store', () => {
  it('is content-addressed per organization, write-once, and checks bytes on reading', async () => {
    const store = new InMemoryFileStore();
    const bytes = samplePdf('a');
    const first = await store.put(ORG, bytes);
    expect(first).toEqual({ sha256: sha256Hex(bytes), size: bytes.length, storageKey: storageKeyFor(sha256Hex(bytes)) });
    expect(await store.put(ORG, bytes)).toEqual(first);
    expect(store.size).toBe(1);
    expect(await store.read(ORG, first.storageKey)).toEqual(bytes);
    expect(await store.exists(ORG, first.storageKey)).toBe(true);
    // another organization does not see it
    const other = '00000000-0000-7000-8000-000000000002';
    expect(await store.exists(other, first.storageKey)).toBe(false);
    await expect(store.read(other, first.storageKey)).rejects.toMatchObject({ code: 'blob_missing' });
    store.tamper(ORG, first.storageKey, samplePdf('damaged'));
    await expect(store.read(ORG, first.storageKey)).rejects.toMatchObject({ code: 'blob_corrupt' });
  });

  it('accepts only well-formed keys and organization ids', async () => {
    const store = new InMemoryFileStore();
    for (const key of ['../x', 'ab/../../etc', 'zz/' + 'a'.repeat(64), 'ab/' + 'a'.repeat(63), '', 'ab/' + 'A'.repeat(64), 'cd/' + 'a'.repeat(64)]) {
      expect(() => parseStorageKey(key), key).toThrow(FileError);
    }
    await expect(store.read('../..', storageKeyFor('a'.repeat(64)))).rejects.toMatchObject({ code: 'invalid_storage_key' });
    await expect(store.put('not-a-uuid', samplePdf())).rejects.toMatchObject({ code: 'invalid_storage_key' });
  });
});
