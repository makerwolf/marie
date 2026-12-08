import { describe, expect, it } from 'vitest';
import type { ReceiptDetail } from './receiptModel';
import type { Derived } from './reviewForm';
import { emptyLine } from './reviewForm';
import {
  addMonths,
  buildCreate,
  buildVersion,
  emptySeries,
  firstPeriodForInterval,
  intervalChoiceOf,
  intervalMonthsOf,
  needsConfirmation,
  newVersionNeedsDocumentHint,
  nextPeriodAfter,
  runStateOf,
  seriesFromReceipt,
  templateFromReceipt,
} from './seriesForm';

const format = { amount: (minor: number) => (minor / 100).toFixed(2).replace('.', ','), percentBp: (bp: number) => `${bp / 100} %` };

const RECEIPT = {
  id: 'r-1',
  supplierName: 'Hausverwaltung Berger',
  supplierVatId: 'ATU12345678',
  issueDate: '2026-11-30',
  dueDate: '2026-12-14',
  currency: 'EUR',
  paymentHints: { iban: 'AT611904300234573201', reference: 'Miete', alreadyPaid: true },
  lines: [{ description: 'Büromiete', accountId: 'a-1', taxCodeKey: 'AT:vat.standard', net: 100_000, tax: 20_000, importedAsset: false, asset: null }],
} as unknown as ReceiptDetail;

function derivedFor(lines: { net: number; tax: number }[]): Derived {
  return {
    lines: lines.map((line) => ({ blank: false, complete: true, errors: {}, rateBp: null, net: line.net, tax: line.tax, gross: line.net + line.tax, snappedFromBp: null, derived: [], codeRateBp: null })),
    sums: null,
    totals: null,
    overrideDiff: { net: 0, tax: 0, gross: 0 },
    overrideErrors: {},
    warnings: [],
    ok: true,
  };
}

describe('the grid of a series', () => {
  it('adds months and clamps to the end of a short month, as the server does', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-11-30', 3)).toBe('2027-02-28');
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15');
    expect(addMonths('2026-02-28', 1, 31)).toBe('2026-03-31');
    expect(addMonths('2026-03-15', 24)).toBe('2028-03-15');
  });

  it('names the next period after a receipt: its issue date plus the interval', () => {
    expect(nextPeriodAfter('2026-11-15', 1)).toBe('2026-12-15');
    expect(nextPeriodAfter('2026-11-15', 12)).toBe('2027-11-15');
    expect(firstPeriodForInterval('2026-11-15', 3, '2026-12-08')).toBe('2027-02-15');
    expect(firstPeriodForInterval(null, 3, '2026-12-08')).toBe('2026-12-08');
  });

  it('reads the interval: the usual four, or a whole number of months from 1 to 1200', () => {
    const base = emptySeries('2026-12-08', 'EUR');
    expect(intervalMonthsOf(base)).toBe(1);
    expect(intervalMonthsOf({ ...base, interval: '12' })).toBe(12);
    expect(intervalMonthsOf({ ...base, interval: 'custom', customMonths: '4' })).toBe(4);
    expect(intervalMonthsOf({ ...base, interval: 'custom', customMonths: '0' })).toBeUndefined();
    expect(intervalMonthsOf({ ...base, interval: 'custom', customMonths: '1201' })).toBeUndefined();
    expect(intervalMonthsOf({ ...base, interval: 'custom', customMonths: '2,5' })).toBeUndefined();
    expect(intervalChoiceOf(6)).toEqual({ interval: '6', customMonths: '' });
    expect(intervalChoiceOf(4)).toEqual({ interval: 'custom', customMonths: '4' });
  });
});

describe('the confirmation of a document for all periods', () => {
  it('is required for that kind whenever a line carries tax, and for no other case', () => {
    expect(needsConfirmation('standing', [{ tax: 20_000 }])).toBe(true);
    expect(needsConfirmation('standing', [{ tax: 0 }, { tax: 1 }])).toBe(true);
    expect(needsConfirmation('standing', [{ tax: 0 }])).toBe(false);
    expect(needsConfirmation('per_period', [{ tax: 20_000 }])).toBe(false);
    expect(needsConfirmation(null, [{ tax: 20_000 }])).toBe(false);
  });

  it('a new version of a document for all periods that changes amount or tax without a new document gets a hint', () => {
    const previous = { lines: [{ position: 1, description: 'Miete', accountId: null, taxCodeKey: null, net: 100_000, tax: 20_000 }] };
    expect(newVersionNeedsDocumentHint('standing', previous, [{ net: 105_000, tax: 21_000 }], false)).toBe(true);
    expect(newVersionNeedsDocumentHint('standing', previous, [{ net: 100_000, tax: 22_000 }], false)).toBe(true);
    expect(newVersionNeedsDocumentHint('standing', previous, [{ net: 105_000, tax: 21_000 }], true)).toBe(false);
    expect(newVersionNeedsDocumentHint('standing', previous, [{ net: 100_000, tax: 20_000 }], false)).toBe(false);
    expect(newVersionNeedsDocumentHint('per_period', previous, [{ net: 105_000, tax: 21_000 }], false)).toBe(false);
  });
});

describe('a series made from a receipt', () => {
  it('takes supplier, payment hint, currency, lines and due days from the receipt, and starts one interval after its issue date', () => {
    const form = seriesFromReceipt(RECEIPT, '2026-12-08', 'EUR', format);
    expect(form.name).toBe('Hausverwaltung Berger');
    expect(form.kind).toBe('per_period');
    expect(form.firstPeriod).toBe('30.12.2026');
    expect(form.template.supplierName).toBe('Hausverwaltung Berger');
    expect(form.template.supplierVatId).toBe('ATU12345678');
    expect(form.template.iban).toBe('AT611904300234573201');
    expect(form.template.paymentReference).toBe('Miete');
    expect(form.template.currency).toBe('EUR');
    expect(form.template.dueDays).toBe('14');
    expect(form.template.lines).toHaveLength(1);
    expect(form.template.lines[0]).toMatchObject({ description: 'Büromiete', accountId: 'a-1', taxCodeKey: 'AT:vat.standard', amount: '1200,00', mode: 'gross', tax: '200,00', taxTyped: true });
  });

  it('a receipt without lines or dates gives an empty line, no due days and today as the first period', () => {
    const bare = { ...RECEIPT, issueDate: null, dueDate: null, lines: [], currency: null } as unknown as ReceiptDetail;
    const template = templateFromReceipt(bare, 'EUR', format);
    expect(template.lines).toHaveLength(1);
    expect(template.dueDays).toBe('0');
    expect(template.currency).toBe('EUR');
    expect(seriesFromReceipt(bare, '2026-12-08', 'EUR', format).firstPeriod).toBe('08.12.2026');
  });
});

describe('the command of a new series', () => {
  const accountName = (): string | undefined => 'Büromiete';
  const filled = () => {
    const form = seriesFromReceipt(RECEIPT, '2026-12-08', 'EUR', format);
    return { ...form, name: 'Büromiete' };
  };

  it('names what is missing by field: name, kind, interval, first period, lines', () => {
    const built = buildCreate(emptySeries('2026-12-08', 'EUR'), undefined, { accountName, pending: false });
    expect(built).toHaveProperty('problems');
    const problems = (built as { problems: Record<string, string> }).problems;
    expect(problems['name']).toBe('form.required');
    expect(problems['kind']).toBe('series.form.kind.required');
    expect(problems['line.0.amount']).toBe('form.required');
    const bad = buildCreate({ ...emptySeries('2026-12-08', 'EUR'), interval: 'custom', customMonths: 'x', firstPeriod: '31.2.2026' }, undefined, { accountName, pending: false });
    const badProblems = (bad as { problems: Record<string, string> }).problems;
    expect(badProblems['interval']).toBe('series.form.interval.error');
    expect(badProblems['firstPeriod']).toBe('date.error.impossible');
  });

  it('sends the lines as the server calculated them, with the receipt it is made from', () => {
    const built = buildCreate(filled(), derivedFor([{ net: 100_000, tax: 20_000 }]), { accountName, pending: false, fromReceiptId: 'r-1' });
    expect(built).toEqual({
      input: {
        name: 'Büromiete',
        description: null,
        kind: 'per_period',
        intervalMonths: 1,
        firstPeriod: '2026-12-30',
        endDate: null,
        template: {
          supplierName: 'Hausverwaltung Berger',
          supplierVatId: 'ATU12345678',
          currency: 'EUR',
          paymentHints: { iban: 'AT611904300234573201', reference: 'Miete' },
          dueDays: 14,
          lines: [{ description: 'Büromiete', accountId: 'a-1', taxCodeKey: 'AT:vat.standard', net: 100_000, tax: 20_000 }],
        },
        fromReceiptId: 'r-1',
      },
    });
  });

  it('a line needs a category and a tax code', () => {
    const form = filled();
    const lines = [emptyLine({ amount: '100,00', description: 'x' })];
    const built = buildCreate({ ...form, template: { ...form.template, lines } }, derivedFor([{ net: 10_000, tax: 0 }]), { accountName, pending: false });
    const problems = (built as { problems: Record<string, string> }).problems;
    expect(problems['line.0.account']).toBe('form.required');
    expect(problems['line.0.taxCode']).toBe('form.required');
  });

  it('a document for all periods needs its document, and the confirmation as soon as a line has tax', () => {
    const standing = { ...filled(), kind: 'standing' as const };
    const derived = derivedFor([{ net: 100_000, tax: 20_000 }]);
    const noFile = (buildCreate(standing, derived, { accountName, pending: false }) as { problems: Record<string, string> }).problems;
    expect(noFile['file']).toBe('series.form.file.required');
    expect(noFile['confirmed']).toBe('series.form.confirm.required');
    const withFile = { ...standing, template: { ...standing.template, file: { name: 'vertrag.pdf', contentBase64: 'AQID', size: 3 } } };
    const unconfirmed = (buildCreate(withFile, derived, { accountName, pending: false }) as { problems: Record<string, string> }).problems;
    expect(unconfirmed['file']).toBeUndefined();
    expect(unconfirmed['confirmed']).toBe('series.form.confirm.required');
    const confirmed = buildCreate({ ...withFile, confirmed: true }, derived, { accountName, pending: false });
    expect(confirmed).toHaveProperty('input.template.file', { fileName: 'vertrag.pdf', contentBase64: 'AQID' });
    // Without tax nothing has to be confirmed.
    const taxFree = buildCreate(withFile, derivedFor([{ net: 100_000, tax: 0 }]), { accountName, pending: false });
    expect(taxFree).toHaveProperty('input');
  });

  it('an end before the first period is refused', () => {
    const built = buildCreate({ ...filled(), endDate: '01.12.2026' }, derivedFor([{ net: 100_000, tax: 20_000 }]), { accountName, pending: false });
    expect((built as { problems: Record<string, string> }).problems['endDate']).toBe('series.form.endDate.beforeFirst');
  });
});

describe('the command of a new version', () => {
  const accountName = (): string | undefined => undefined;
  it('is valid from the date given and holds the template as typed', () => {
    const template = templateFromReceipt(RECEIPT, 'EUR', format);
    const built = buildVersion('s-1', 'per_period', '01.01.2027', template, derivedFor([{ net: 105_000, tax: 21_000 }]), { accountName, needsFile: false, pending: false, confirmed: false });
    expect(built).toMatchObject({ input: { seriesId: 's-1', validFrom: '2027-01-01', currency: 'EUR', dueDays: 14, lines: [{ net: 105_000, tax: 21_000 }] } });
    const missing = buildVersion('s-1', 'per_period', '', template, derivedFor([{ net: 105_000, tax: 21_000 }]), { accountName, needsFile: false, pending: false, confirmed: false });
    expect((missing as { problems: Record<string, string> }).problems['validFrom']).toBe('form.required');
  });
});

describe('the state of a series in a word', () => {
  it('is running, ended (also when its end is today), or without a template', () => {
    const today = '2026-12-08';
    expect(runStateOf({ running: true, kind: 'standing', versionCount: 1, endDate: null }, today)).toBe('running');
    expect(runStateOf({ running: true, kind: 'standing', versionCount: 1, endDate: '2027-01-31' }, today)).toBe('running');
    expect(runStateOf({ running: true, kind: 'standing', versionCount: 1, endDate: today }, today)).toBe('ended');
    expect(runStateOf({ running: false, kind: 'standing', versionCount: 1, endDate: '2026-06-30' }, today)).toBe('ended');
    expect(runStateOf({ running: false, kind: null, versionCount: 0, endDate: null }, today)).toBe('no_template');
    expect(runStateOf({ running: false, kind: 'per_period', versionCount: 0, endDate: null }, today)).toBe('no_template');
  });
});
