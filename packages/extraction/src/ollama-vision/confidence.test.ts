import { describe, expect, it } from 'vitest';
import { buildEvidence, checkArithmetic, CONFIDENCE, looksLikeIdentifier, sharedOccurrences, withConfidence } from './confidence.js';
import { convert } from './convert.js';
import { layoutFromStrings } from './layout.js';
import type { Intermediate } from './spec.js';

const TEXT = [
  'Probehandel GmbH',
  'Testgasse 1',
  '1000 Musterhausen',
  'UID: ATU12345675',
  'Rechnung Nr. RE-2026-0001',
  'Datum 15.03.2026',
  'Fällig bis 14.04.2026',
  'Nettobetrag 100,00 €',
  'Umsatzsteuer 20 % 20,00 €',
  'Gesamtbetrag 120,00 €',
  'IBAN: AT61 1904 3002 3457 3201',
];

const GOOD: Intermediate = {
  documentKind: 'invoice',
  supplierName: 'Probehandel GmbH',
  supplierAddress: 'Testgasse 1, 1000 Musterhausen',
  supplierVatId: 'ATU12345675',
  documentNumber: 'RE-2026-0001',
  issueDate: '15.03.2026',
  dueDate: '14.04.2026',
  serviceDateFrom: '',
  serviceDateTo: '',
  currency: 'EUR',
  netTotal: '100,00',
  taxTotal: '20,00',
  grossTotal: '120,00',
  taxLines: [{ rate: '20 %', base: '100,00', tax: '20,00', subject: '' }],
  iban: 'AT61 1904 3002 3457 3201',
  paymentReference: '',
  subject: '',
};

const evidenceOf = (lines: readonly string[]) => buildEvidence(lines, layoutFromStrings(lines));

const predict = (raw: Intermediate, lines: readonly string[] | null = TEXT) => withConfidence(convert(raw), lines === null ? null : evidenceOf(lines));

const conf = (raw: Intermediate, lines: readonly string[] | null = TEXT): Record<string, number | undefined> => {
  const p = predict(raw, lines);
  return Object.fromEntries(Object.entries(p.fields).map(([k, f]) => [k, f?.confidence]));
};

const reasons = (raw: Intermediate, field: string, lines: readonly string[] | null = TEXT): readonly string[] | undefined => (predict(raw, lines).fields as Record<string, { reasons?: string[] } | undefined>)[field]?.reasons;

describe('arithmetic checks', () => {
  it('passes consistent amounts and tolerates one cent', () => {
    expect(checkArithmetic({ net: 10000, tax: 2000, gross: 12000, taxBreakdown: [{ rateBp: 2000, base: 10000, tax: 2000 }] })).toEqual({ net: 'pass', tax: 'pass', gross: 'pass', taxBreakdown: 'pass' });
    expect(checkArithmetic({ net: 10000, tax: 2000, gross: 12001 }).gross).toBe('pass');
  });
  it('fails sums that do not add up, for every implicated field', () => {
    expect(checkArithmetic({ net: 10000, tax: 2000, gross: 12500 })).toMatchObject({ net: 'fail', tax: 'fail', gross: 'fail' });
  });
  it('fails a tax line that is not rate times base', () => {
    expect(checkArithmetic({ taxBreakdown: [{ rateBp: 2000, base: 10000, tax: 1000 }] }).taxBreakdown).toBe('fail');
  });
  it('checks credit notes with negative amounts', () => {
    expect(checkArithmetic({ net: -45017, tax: -9003, gross: -54020, taxBreakdown: [{ rateBp: 2000, base: -45017, tax: -9003 }] })).toMatchObject({ gross: 'pass', taxBreakdown: 'pass' });
  });
  it('says none where nothing can be checked', () => {
    expect(checkArithmetic({ gross: 12000 }).gross).toBe('none');
  });
});

describe('confidence rules', () => {
  it('grounded and consistent: high', () => {
    const c = conf(GOOD);
    expect(c['gross']).toBe(CONFIDENCE.amount.grounded.pass);
    expect(c['net']).toBe(0.97);
    expect(c['taxBreakdown']).toBe(0.97);
    expect(c['supplierName']).toBe(0.9);
    expect(c['supplierAddress']).toBe(0.9);
    expect(c['issueDate']).toBe(0.95);
    expect(c['dueDate']).toBe(0.95);
    expect(c['documentNumber']).toBe(0.95);
    expect(c['iban']).toBe(0.95);
    expect(c['supplierVatId']).toBe(0.95);
    expect(c['currency']).toBe(0.9);
  });

  it('an invented supplier name on a text PDF is low', () => {
    expect(conf({ ...GOOD, supplierName: 'Erfunden AG' })['supplierName']).toBe(0.25);
  });

  it('a wrong gross is ungrounded and breaks the arithmetic', () => {
    const c = conf({ ...GOOD, grossTotal: '130,00' });
    expect(c['gross']).toBe(0.3);
    expect(c['net']).toBe(0.3); // implicated in the same sum
  });

  it('a gross that is in the text but inconsistent stays low', () => {
    expect(conf({ ...GOOD, grossTotal: '100,00' })['gross']).toBeLessThanOrEqual(0.3); // also stands under the label of the net amount
  });

  it('a consistent but ungrounded set of amounts is medium at best', () => {
    const c = conf({ ...GOOD, netTotal: '200,00', taxTotal: '40,00', grossTotal: '240,00', taxLines: [{ rate: '20 %', base: '200,00', tax: '40,00', subject: '' }] });
    expect(c['gross']).toBe(0.5);
  });

  it('no text layer: medium at best, even when consistent', () => {
    const c = conf(GOOD, null);
    expect(c['gross']).toBe(0.7);
    expect(c['supplierName']).toBe(0.5);
    expect(c['issueDate']).toBe(0.5);
    expect(Math.max(...Object.values(c).map((x) => x ?? 0))).toBeLessThanOrEqual(0.7);
  });

  it('an IBAN with a bad checksum is kept with low confidence', () => {
    const p = withConfidence(convert({ ...GOOD, iban: 'AT61 1904 3002 3457 3202' }), evidenceOf([...TEXT, 'AT61 1904 3002 3457 3202']));
    expect(p.fields.iban).toMatchObject({ value: 'AT611904300234573202', confidence: CONFIDENCE.ibanChecksumInvalid });
    expect(p.fields.iban?.reasons).toContain('format_invalid');
  });

  it('a VAT ID with a wrong shape is low', () => {
    expect(conf({ ...GOOD, supplierVatId: 'ATU1234' })['supplierVatId']).toBeLessThanOrEqual(0.25);
  });

  it('a due date before the issue date lowers both dates', () => {
    const c = conf({ ...GOOD, dueDate: '01.03.2026' }, [...TEXT, '01.03.2026']);
    expect(c['issueDate']).toBe(0.3);
    expect(c['dueDate']).toBe(0.3);
  });

  it('"not on the document" is doubted when the text hints at it', () => {
    expect(conf({ ...GOOD, iban: '' })['iban']).toBe(CONFIDENCE.absent.hinted); // a valid IBAN is in the text
    expect(conf({ ...GOOD, paymentReference: '' })['paymentReference']).toBe(CONFIDENCE.absent.noHint);
    expect(conf({ ...GOOD, dueDate: '' })['dueDate']).toBe(CONFIDENCE.absent.hinted); // "Fällig" is in the text
  });

  it('a credit note printed without minus signs is negated and capped', () => {
    const credit: Intermediate = { ...GOOD, documentKind: 'credit_note' };
    const converted = convert(credit);
    expect(converted.values.gross).toBe(-12000);
    expect(converted.signInferred).toBe(true);
    const p = withConfidence(converted, evidenceOf([...TEXT, 'Gutschrift']));
    expect(p.fields.gross?.confidence).toBe(CONFIDENCE.signInferredCap);
    expect(p.fields.documentKind?.confidence).toBe(CONFIDENCE.kind.keyword);
  });

  it('a credit note printed with minus signs is read as printed', () => {
    const lines = ['Gutschrift', 'Zwirbelservice GmbH', 'Nettobetrag -450,17 €', 'Umsatzsteuer -90,03 €', 'Gesamtbetrag -540,20 €', '20 % -450,17 € -90,03 €'];
    const raw: Intermediate = { ...GOOD, documentKind: 'credit_note', netTotal: '-450,17 €', taxTotal: '-90,03 €', grossTotal: '-540,20 €', taxLines: [{ rate: '20 %', base: '-450,17 €', tax: '-90,03 €', subject: '' }] };
    const converted = convert(raw);
    expect(converted.signInferred).toBe(false);
    expect(converted.values.gross).toBe(-54020);
    expect(withConfidence(converted, evidenceOf(lines)).fields.gross?.confidence).toBe(0.97);
  });

  it('negative amounts on a document of another kind lower the kind', () => {
    const raw: Intermediate = { ...GOOD, netTotal: '-100,00', taxTotal: '-20,00', grossTotal: '-120,00', taxLines: [] };
    expect(conf(raw)['documentKind']).toBe(CONFIDENCE.kind.signMismatch);
  });

  it('leaves unparseable fields out instead of guessing', () => {
    const converted = convert({ ...GOOD, issueDate: 'yesterday', grossTotal: 'lots' });
    expect(converted.values.issueDate).toBeUndefined();
    expect(converted.values.gross).toBeUndefined();
    expect(converted.issues).toEqual(['issueDate: not a date', 'gross: not an amount']);
  });
});

describe('rule table v2: role', () => {
  const doc = (extra: readonly string[]): readonly string[] => [...TEXT, ...extra];
  const R = CONFIDENCE.role;

  it('date: own label 0.95, no label 0.60, other label 0.15', () => {
    const lines = doc(['Zahlungsziel 12.05.2026', 'Lieferung abgeholt 20.05.2026', 'Bestelldatum 22.05.2026']);
    expect(conf({ ...GOOD, dueDate: '12.05.2026' }, lines)['dueDate']).toBe(R.date.confirmed);
    expect(conf({ ...GOOD, dueDate: '20.05.2026' }, lines)['dueDate']).toBe(R.date.unknown);
    expect(conf({ ...GOOD, dueDate: '22.05.2026' }, lines)['dueDate']).toBe(R.conflict);
    expect(reasons({ ...GOOD, dueDate: '22.05.2026' }, 'dueDate', lines)).toEqual(['grounded', 'role_conflict']);
  });

  it('the issue date copied into the service date is a conflict (the label on the page is "Datum")', () => {
    const c = conf({ ...GOOD, serviceDateFrom: '15.03.2026', serviceDateTo: '15.03.2026' });
    expect(c['serviceDate']).toBe(R.conflict);
    expect(c['issueDate']).toBe(R.date.confirmed);
  });

  it('a service date with its own label is confirmed, and the same day as the issue date is not ambiguous', () => {
    const lines = doc(['Leistungsdatum 15.03.2026']);
    const p = predict({ ...GOOD, serviceDateFrom: '15.03.2026', serviceDateTo: '15.03.2026' }, lines);
    expect(p.fields.serviceDate?.confidence).toBe(R.date.confirmed);
    expect(p.fields.issueDate?.confidence).toBe(R.date.confirmed);
    expect(p.fields.issueDate?.reasons).not.toContain('role_ambiguous');
  });

  it('a value that also stands under a label nobody claims is ambiguous: confirmed but capped', () => {
    const lines = doc(['Bestelldatum 15.03.2026']);
    expect(conf(GOOD, lines)['issueDate']).toBe(R.ambiguousCap);
    expect(reasons(GOOD, 'issueDate', lines)).toEqual(['grounded', 'role_confirmed', 'role_ambiguous']);
  });

  it('document number: identifier with own label 0.95, without label 0.60, a word or sentence 0.30, other label 0.15', () => {
    const lines = doc(['Kundennummer K-4711', 'Ihr Zeichen 4711-B']);
    expect(conf(GOOD, lines)['documentNumber']).toBe(R.identifier.confirmed);
    expect(conf({ ...GOOD, documentNumber: '4711-B' }, lines)['documentNumber']).toBe(R.identifier.unknown);
    expect(conf({ ...GOOD, documentNumber: 'K-4711' }, lines)['documentNumber']).toBe(R.conflict);
    expect(conf({ ...GOOD, documentNumber: 'Probehandel GmbH' }, lines)['documentNumber']).toBe(R.identifier.notIdentifier);
  });

  it('document number: the number after a card, terminal or customer label is "other label", also with a hyphen or a space', () => {
    for (const label of ['Karten-Nummer', 'Karten Nr.', 'Card No.', 'Terminal-Nr.', 'Trans.-Nr.']) {
      const lines = doc([`${label} 4711908`]);
      expect(conf({ ...GOOD, documentNumber: '4711908' }, lines)['documentNumber'], label).toBe(R.conflict);
    }
    expect(conf({ ...GOOD, documentNumber: '4711908' }, doc(['Beleg-Nr. 4711908']))['documentNumber']).toBe(R.identifier.confirmed);
  });

  it('payment reference: a payment method or a sentence is never high; an identifier with its label is', () => {
    const lines = doc(['Zahlungsart Kartenzahlung', 'Zahlungsreferenz 0315241578', 'Der Betrag wird mit Ihrer nächsten Rechnung verrechnet.']);
    expect(conf({ ...GOOD, paymentReference: '0315241578' }, lines)['paymentReference']).toBe(R.identifier.confirmed);
    expect(conf({ ...GOOD, paymentReference: 'Kartenzahlung' }, lines)['paymentReference']).toBe(R.conflict);
    expect(conf({ ...GOOD, paymentReference: 'Der Betrag wird mit Ihrer nächsten Rechnung verrechnet.' }, lines)['paymentReference']).toBeLessThanOrEqual(R.identifier.notIdentifier);
    expect(reasons({ ...GOOD, paymentReference: 'Kartenzahlung' }, 'paymentReference', lines)).toEqual(['grounded', 'role_conflict', 'format_invalid']);
  });

  it('amounts: own label x arithmetic', () => {
    // confirmed
    expect(conf(GOOD)['gross']).toBe(R.amount.confirmed.pass);
    expect(conf({ ...GOOD, netTotal: '', taxLines: [] , taxTotal: ''})['gross']).toBe(R.amount.confirmed.none);
    // no label near the amount: unknown
    const lines = ['Probehandel GmbH', 'Rechnung Nr. RE-2026-0001', 'Positionen 100,00 20,00 120,00', 'Datum 15.03.2026'];
    expect(conf(GOOD, lines)['gross']).toBe(R.amount.unknown.pass);
    expect(conf({ ...GOOD, netTotal: '', taxTotal: '', taxLines: [] }, lines)['gross']).toBe(R.amount.unknown.none);
    // arithmetic failure stays 0.30
    expect(conf({ ...GOOD, taxTotal: '25,00' }, [...TEXT, 'Hinweis 25,00'])['tax']).toBeLessThanOrEqual(CONFIDENCE.amount.fail);
  });

  it('an amount under the label of another amount is a conflict, whatever the arithmetic says', () => {
    const lines = ['Probehandel GmbH', 'Rechnung Nr. RE-2026-0001', 'Nettobetrag 100,00 €', 'Umsatzsteuer 20,00 €', 'Gesamtbetrag 120,00 €'];
    // the model puts the net amount into gross, tax and net are consistent with that
    const c = conf({ ...GOOD, grossTotal: '100,00', netTotal: '100,00', taxTotal: '0,00', taxLines: [] }, lines);
    expect(c['gross']).toBe(R.conflict);
    const d = predict({ ...GOOD, grossTotal: '20,00', netTotal: '', taxTotal: '', taxLines: [] }, lines);
    expect(d.fields.gross?.confidence).toBe(R.conflict);
    expect(d.fields.gross?.reasons).toContain('role_conflict');
  });

  it('identifiers: grounded and valid 0.95 with the label, 0.80 without, the recipient\'s VAT ID 0.15', () => {
    const lines = ['Probehandel GmbH', 'Rechnung Nr. RE-2026-0001', 'ATU12345675', 'Ihre UID: ATU87654321', 'Bankverbindung', 'AT61 1904 3002 3457 3201'];
    expect(conf({ ...GOOD, supplierVatId: 'ATU12345675' }, lines)['supplierVatId']).toBe(R.id.unknown);
    expect(conf({ ...GOOD, supplierVatId: 'ATU12345675' }, TEXT)['supplierVatId']).toBe(R.id.confirmed);
    expect(conf({ ...GOOD, supplierVatId: 'ATU87654321' }, lines)['supplierVatId']).toBe(R.conflict);
    expect(conf(GOOD, lines)['iban']).toBe(R.id.confirmed); // label "Bankverbindung" is on the line above
  });

  it('supplier name next to a recipient label is a conflict; in a letterhead (no label) it is as before', () => {
    const lines = ['Rechnungsempfänger', 'Probehandel GmbH', 'Musterfirma KG', 'Rechnung Nr. RE-2026-0001'];
    expect(conf(GOOD, lines)['supplierName']).toBe(R.conflict);
    expect(conf({ ...GOOD, supplierName: 'Musterfirma KG' }, lines)['supplierName']).toBe(CONFIDENCE.text.grounded);
    expect(conf(GOOD)['supplierName']).toBe(CONFIDENCE.text.grounded);
  });

  it('values that are not in the text keep the grounding rule; the role is not looked at', () => {
    const c = conf({ ...GOOD, documentNumber: 'XY-99', issueDate: '01.01.2020' });
    expect(c['documentNumber']).toBe(CONFIDENCE.text.ungrounded);
    expect(c['issueDate']).toBe(CONFIDENCE.text.ungrounded);
  });

  it('without a layout the roles are not checked: unknown, and the reasons say so', () => {
    const p = withConfidence(convert(GOOD), buildEvidence(TEXT));
    expect(p.fields.issueDate?.confidence).toBe(R.date.unknown);
    expect(p.fields.issueDate?.reasons).toEqual(['grounded', 'role_not_checked']);
  });

  it('two fields on the same literal position: neither confirmed is contested, one confirmed claims it', () => {
    const role = (key: string, role: 'role_confirmed' | 'role_unknown') => ({ role, occurrences: [], chosen: { key, role, label: null } }) as const;
    expect(sharedOccurrences([{ name: 'issueDate', key: 'd:x', result: role('1:2:3', 'role_unknown') }, { name: 'serviceDate', key: 'd:x', result: role('1:2:3', 'role_unknown') }])).toEqual(
      new Map([['issueDate', 'contested'], ['serviceDate', 'contested']]),
    );
    expect(sharedOccurrences([{ name: 'issueDate', key: 'd:x', result: role('1:2:3', 'role_confirmed') }, { name: 'serviceDate', key: 'd:x', result: role('1:2:3', 'role_unknown') }])).toEqual(new Map([['serviceDate', 'claimed']]));
    // different literal positions or different values: nothing shared
    expect(sharedOccurrences([{ name: 'issueDate', key: 'd:x', result: role('1:2:3', 'role_unknown') }, { name: 'serviceDate', key: 'd:x', result: role('1:5:3', 'role_unknown') }]).size).toBe(0);
    expect(sharedOccurrences([{ name: 'net', key: 'a:1', result: role('1:2:3', 'role_unknown') }, { name: 'gross', key: 'a:2', result: role('1:2:3', 'role_unknown') }]).size).toBe(0);
  });

  it('end to end: issue date and service date on one unlabelled position are both capped', () => {
    const lines = ['Probehandel GmbH', 'Rechnung Nr. RE-2026-0001', '15.03.2026', 'Gesamtbetrag 120,00 €', 'Nettobetrag 100,00 €', 'Umsatzsteuer 20,00 €'];
    const c = conf({ ...GOOD, dueDate: '', serviceDateFrom: '15.03.2026', serviceDateTo: '15.03.2026' }, lines);
    expect(c['issueDate']).toBe(R.contestedCap);
    expect(c['serviceDate']).toBe(R.contestedCap);
  });

  it('identifier shape: digits, at most three words, no sentence punctuation', () => {
    expect(['RE-2026-0001', '0315241578', 'RE 2026 0001', 'INV/2026/17'].every(looksLikeIdentifier)).toBe(true);
    expect(['Kartenzahlung', 'Paid by card on the issue date.', 'Danke, bis bald 12', '', 'x'.repeat(41) + '1'].some(looksLikeIdentifier)).toBe(false);
  });
});

describe('reasons', () => {
  it('lists the checks that fired, as codes without values', () => {
    const p = predict(GOOD);
    expect(p.fields.gross?.reasons).toEqual(['grounded', 'role_confirmed', 'arithmetic_ok']);
    expect(p.fields.iban?.reasons).toEqual(['grounded', 'role_confirmed', 'format_ok']);
    expect(p.fields.supplierName?.reasons).toEqual(['grounded', 'role_unknown']);
    expect(p.fields.taxBreakdown?.reasons).toEqual(['grounded', 'arithmetic_ok']);
    expect(p.fields.paymentReference?.reasons).toEqual(['value_absent', 'absent_no_hint']);
    expect(p.fields.documentKind?.reasons).toEqual(['kind_keyword']);
    for (const f of Object.values(p.fields)) for (const r of f?.reasons ?? []) expect(r).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  it('records arithmetic failures, ungrounded values, missing text layers and inferred signs', () => {
    expect(reasons({ ...GOOD, grossTotal: '130,00' }, 'gross')).toEqual(['not_grounded', 'arithmetic_failed']);
    expect(reasons(GOOD, 'gross', null)).toEqual(['no_text_layer', 'arithmetic_ok']);
    expect(reasons({ ...GOOD, documentKind: 'credit_note' }, 'gross', [...TEXT, 'Gutschrift'])).toContain('sign_inferred');
    expect(reasons({ ...GOOD, issueDate: '' }, 'issueDate')).toEqual(['value_absent', 'required_missing']);
    expect(reasons({ ...GOOD, dueDate: '01.03.2026' }, 'dueDate', [...TEXT, '01.03.2026'])).toContain('date_order_broken');
  });
});

describe('text read by the text recognition (ADR-0059)', () => {
  const read = (raw: Intermediate, lines: readonly string[]) => withConfidence(convert(raw), buildEvidence(lines, layoutFromStrings(lines), 'ocr')).fields;

  it('confirms a value as a text layer does, under a code of its own', () => {
    const fields = read(GOOD, TEXT);
    expect(fields.gross).toMatchObject({ confidence: 0.97, reasons: ['ocr_grounded', 'role_confirmed', 'arithmetic_ok'] });
    expect(fields.supplierName).toMatchObject({ confidence: CONFIDENCE.text.grounded });
  });

  it('a value it did not read is unconfirmed, not contradicted', () => {
    const without = TEXT.filter((line) => !/Gesamtbetrag|RE-2026/.test(line));
    const ocr = read(GOOD, without);
    expect(ocr.gross).toMatchObject({ confidence: CONFIDENCE.amount.noTextLayer.pass, reasons: ['ocr_not_found', 'arithmetic_ok'] });
    expect(ocr.documentNumber).toMatchObject({ confidence: CONFIDENCE.text.noTextLayer, reasons: ['ocr_not_found', 'format_ok'] });
    // the same gap in a text layer speaks against the value
    expect(withConfidence(convert(GOOD), evidenceOf(without)).fields.documentNumber).toMatchObject({ confidence: CONFIDENCE.text.ungrounded, reasons: ['not_grounded', 'format_ok'] });
  });

  it('still says when the sums do not add up', () => {
    expect(read({ ...GOOD, grossTotal: '130,00' }, TEXT).gross).toMatchObject({ confidence: CONFIDENCE.amount.fail });
  });
});

describe('a value that needs no label (ADR-0059 "Without a label")', () => {
  const read = (raw: Intermediate, lines: readonly string[], source: 'ocr' | 'text_layer' = 'ocr') => withConfidence(convert(raw), buildEvidence(lines, layoutFromStrings(lines), source)).fields;
  const TILL: Intermediate = {
    ...GOOD, documentKind: 'till_receipt', supplierAddress: '', supplierVatId: '', documentNumber: '', dueDate: '', serviceDateFrom: '', serviceDateTo: '',
    netTotal: '', taxTotal: '', grossTotal: '12,40', taxLines: [], iban: '',
  };
  const BON = ['Probehandel GmbH', 'Danke für Ihren Einkauf', '15.03.2026  14:22', 'Parkschein  12,40'];

  it('the only date on a scan is the date of the receipt; the service date read from it stays to be checked', () => {
    const fields = read({ ...TILL, serviceDateFrom: '15.03.2026', serviceDateTo: '15.03.2026' }, BON);
    expect(fields.issueDate).toMatchObject({ confidence: CONFIDENCE.role.only, reasons: ['ocr_grounded', 'role_unknown', 'only_on_document'] });
    expect(fields.serviceDate).toMatchObject({ confidence: CONFIDENCE.role.contestedCap, reasons: ['ocr_grounded', 'role_unknown', 'shared_occurrence'] });
  });

  it('not with a second date, not in a text layer, not under the label of another date', () => {
    expect(read(TILL, [...BON, '01.04.2026']).issueDate).toMatchObject({ confidence: CONFIDENCE.role.date.unknown });
    expect(read(TILL, BON, 'text_layer').issueDate).toMatchObject({ confidence: CONFIDENCE.role.date.unknown });
    expect(read(TILL, ['Probehandel GmbH', 'Danke für Ihren Einkauf', 'Bestelldatum 15.03.2026']).issueDate).toMatchObject({ confidence: CONFIDENCE.role.conflict });
  });

  it('the only amount of money is the total, on a scan and in a text layer', () => {
    for (const source of ['ocr', 'text_layer'] as const) expect(read(TILL, BON, source).gross).toMatchObject({ confidence: CONFIDENCE.role.only, reasons: expect.arrayContaining(['only_on_document']) });
    expect(read(TILL, [...BON, 'Kaffee  3,20']).gross).toMatchObject({ confidence: CONFIDENCE.role.amount.unknown.none });
    expect(read({ ...TILL, grossTotal: '12,90' }, BON).gross).toMatchObject({ reasons: ['ocr_not_found'] });
  });

  const PAID = ['Probehandel GmbH', 'Datum 15.03.2026', 'Netto 100,00', 'MwSt 20,00', 'Summe 120,00', 'Bezahlt 120,00'];
  const SUMS: Intermediate = { ...TILL, netTotal: '100,00', taxTotal: '20,00', grossTotal: '120,00' };

  it('a total that also stands beside a way of paying is no doubt when it is the largest amount and the sums add up', () => {
    expect(read(SUMS, PAID).gross).toMatchObject({ confidence: CONFIDENCE.role.amount.confirmed.pass, reasons: ['ocr_grounded', 'role_confirmed', 'largest_amount', 'arithmetic_ok'] });
  });

  it('it stays a doubt with a larger amount, without a sum, and beside the label of the net amount', () => {
    const doubt = { confidence: CONFIDENCE.role.ambiguousCap, reasons: expect.arrayContaining(['role_ambiguous']) };
    expect(read(SUMS, [...PAID, 'Gegeben 150,00']).gross).toMatchObject(doubt);
    expect(read({ ...SUMS, netTotal: '', taxTotal: '' }, PAID).gross).toMatchObject(doubt);
    expect(read(SUMS, [...PAID, 'Zwischensumme 120,00']).gross).toMatchObject(doubt);
  });
});

describe('an identifier snapped to the text layer', () => {
  const PAGE = [...TEXT, 'Zahlungsreferenznummer 3BTSBQ74P2SV03I8'];
  const field = (raw: Intermediate, lines: readonly string[] | null, source: 'text_layer' | 'ocr' = 'text_layer') => {
    const p = withConfidence(convert(raw), lines === null ? null : buildEvidence(lines, layoutFromStrings(lines), source));
    return (p.fields as Record<string, { value: unknown; confidence: number; reasons: string[] } | undefined>)['paymentReference'];
  };
  it('takes the token of the text layer when the model read I as 1', () => {
    const f = field({ ...GOOD, paymentReference: '3BTSBQ74P2SV0318' }, PAGE);
    expect(f?.value).toBe('3BTSBQ74P2SV03I8');
    expect(f?.reasons).toContain('matched_text_layer');
    expect(f?.reasons).toContain('grounded');
    expect(f?.confidence).toBeGreaterThanOrEqual(CONFIDENCE.text.grounded - 0.01);
  });
  it('does the same for the document number', () => {
    const p = withConfidence(convert({ ...GOOD, documentNumber: 'RE-2O26-0001' }), evidenceOf(TEXT));
    expect((p.fields as Record<string, { value: unknown } | undefined>)['documentNumber']?.value).toBe('RE-2026-0001');
  });
  it('does nothing when two different tokens fit', () => {
    const f = field({ ...GOOD, paymentReference: '3BTSBQ74P2SV0318' }, [...PAGE, 'Alt 3BTSBQ74P2SV0318X', 'Vorher 3BTSBQ74P2SVO3I8']);
    expect(f?.value).toBe('3BTSBQ74P2SV0318');
    expect(f?.reasons).not.toContain('matched_text_layer');
  });
  it('does nothing for recognised text, a value that is grounded, or no text', () => {
    expect(field({ ...GOOD, paymentReference: '3BTSBQ74P2SV0318' }, PAGE, 'ocr')?.reasons).not.toContain('matched_text_layer');
    const same = field({ ...GOOD, paymentReference: '3BTSBQ74P2SV03I8' }, PAGE);
    expect(same?.value).toBe('3BTSBQ74P2SV03I8');
    expect(same?.reasons).not.toContain('matched_text_layer');
    expect(field({ ...GOOD, paymentReference: '3BTSBQ74P2SV0318' }, null)?.value).toBe('3BTSBQ74P2SV0318');
  });
  it('does not fold characters outside the small set', () => {
    expect(field({ ...GOOD, paymentReference: '3BTSBQ74P2SV03X8' }, PAGE)?.value).toBe('3BTSBQ74P2SV03X8');
  });
});

