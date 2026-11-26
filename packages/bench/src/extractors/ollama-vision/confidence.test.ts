import { describe, expect, it } from 'vitest';
import { buildEvidence, checkArithmetic, CONFIDENCE, withConfidence } from './confidence.js';
import { convert } from './convert.js';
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
  taxLines: [{ rate: '20 %', base: '100,00', tax: '20,00' }],
  iban: 'AT61 1904 3002 3457 3201',
  paymentReference: '',
};

const conf = (raw: Intermediate, lines: readonly string[] | null = TEXT): Record<string, number | undefined> => {
  const p = withConfidence(convert(raw), lines === null ? null : buildEvidence(lines));
  return Object.fromEntries(Object.entries(p.fields).map(([k, f]) => [k, f?.confidence]));
};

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
    expect(c['issueDate']).toBe(0.9);
    expect(c['dueDate']).toBe(0.9);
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
    expect(conf({ ...GOOD, grossTotal: '100,00' })['gross']).toBe(0.3);
  });

  it('a consistent but ungrounded set of amounts is medium at best', () => {
    const c = conf({ ...GOOD, netTotal: '200,00', taxTotal: '40,00', grossTotal: '240,00', taxLines: [{ rate: '20 %', base: '200,00', tax: '40,00' }] });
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
    const p = withConfidence(convert({ ...GOOD, iban: 'AT61 1904 3002 3457 3202' }), buildEvidence([...TEXT, 'AT61 1904 3002 3457 3202']));
    expect(p.fields.iban).toEqual({ value: 'AT611904300234573202', confidence: CONFIDENCE.ibanChecksumInvalid });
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
    const p = withConfidence(converted, buildEvidence([...TEXT, 'Gutschrift']));
    expect(p.fields.gross?.confidence).toBe(CONFIDENCE.signInferredCap);
    expect(p.fields.documentKind?.confidence).toBe(CONFIDENCE.kind.keyword);
  });

  it('a credit note printed with minus signs is read as printed', () => {
    const lines = ['Gutschrift', 'Zwirbelservice GmbH', 'Nettobetrag -450,17 €', 'Umsatzsteuer -90,03 €', 'Gesamtbetrag -540,20 €', '20 % -450,17 € -90,03 €'];
    const raw: Intermediate = { ...GOOD, documentKind: 'credit_note', netTotal: '-450,17 €', taxTotal: '-90,03 €', grossTotal: '-540,20 €', taxLines: [{ rate: '20 %', base: '-450,17 €', tax: '-90,03 €' }] };
    const converted = convert(raw);
    expect(converted.signInferred).toBe(false);
    expect(converted.values.gross).toBe(-54020);
    expect(withConfidence(converted, buildEvidence(lines)).fields.gross?.confidence).toBe(0.97);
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
