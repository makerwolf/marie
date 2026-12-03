import { describe, expect, it } from 'vitest';
import { findLabels } from './labels.js';
import { buildLines, layoutFromStrings, type TextItem } from './layout.js';
import { checkRole } from './roles.js';
import { amountSpans, dateSpans, identifierSpans, textSpans } from './spans.js';

/** One text item: a word group at a column x on a baseline y (font height 10, 5 pt per character). */
const item = (str: string, x: number, y: number): TextItem => ({ str, x, y, width: 5 * str.length, height: 10 });

const dateRole = (lines: ReturnType<typeof buildLines>, iso: string, own: 'issueDate' | 'serviceDate' | 'dueDate') =>
  checkRole(lines, { own, find: (t) => dateSpans(t).filter((s) => s.iso === iso) });

describe('layout lines', () => {
  it('groups items with overlapping height into lines, top to bottom, left to right', () => {
    const lines = buildLines([item('120,00', 300, 700), item('Gesamt', 50, 700.5), item('Titel', 50, 780)]);
    expect(lines.map((l) => l.text)).toEqual(['Titel', 'Gesamt  120,00']);
  });

  it('joins items that touch (a label split in two) and keeps columns apart', () => {
    const lines = buildLines([item('Rechnungs', 50, 700), item('datum', 95, 700), item('15.03.2026', 300, 700)]);
    expect(lines[0]?.text).toBe('Rechnungsdatum  15.03.2026');
  });

  it('interpolates character positions inside a segment', () => {
    const line = buildLines([item('Datum', 100, 700)])[0];
    expect(line?.xs[0]).toBe(100);
    expect(line?.xs[5]).toBe(125);
  });
});

describe('label matching', () => {
  const ids = (text: string): string[] => findLabels(text).map((m) => m.id);
  it('prefers the longest label', () => {
    expect(ids('Leistungsdatum: 01.03.2026')).toEqual(['serviceDate']);
    expect(ids('Rechnungsdatum 01.03.2026')).toEqual(['issueDate']);
    expect(ids('Rechnungs-Nr.: 4711')).toEqual(['documentNumber']);
    expect(ids('Kundennummer 4711')).toEqual(['otherNumber']);
    expect(ids('Zahlungsreferenz RE-1')).toEqual(['paymentReference']);
  });
  it('is case-insensitive and tolerates punctuation, colons, umlauts and transliteration', () => {
    expect(ids('RECHNUNGSDATUM:')).toEqual(['issueDate']);
    expect(ids('FÄLLIG BIS')).toEqual(['dueDate']);
    expect(ids('Faellig am')).toEqual(['dueDate']);
    expect(ids('Invoice No.')).toEqual(['documentNumber']);
    expect(ids('Invoice date:')).toEqual(['issueDate']);
    expect(ids('Due date')).toEqual(['dueDate']);
    expect(ids('Delivery date')).toEqual(['serviceDate']);
    expect(ids('Billing period')).toEqual(['serviceDate']);
  });
  it('does not find a label inside a longer word', () => {
    expect(ids('Bestelldatum')).toEqual(['otherDate']);
    expect(ids('Nummerierung')).toEqual([]);
  });
});

describe('value spans', () => {
  it('finds dates in several notations, amounts that are not part of dates or percentages, and identifiers with groups', () => {
    expect(dateSpans('Datum 15.03.2026 und 2026-04-01').map((s) => s.iso)).toEqual(['2026-03-15', '2026-04-01']);
    expect(dateSpans('Service period 2026-02-01 - 2026-02-28').map((s) => s.iso)).toEqual(['2026-02-01', '2026-02-28']);
    expect(amountSpans('20 % 1.234,50 € am 15.03.2026 Nr. RE-2026-0001').map((s) => s.value)).toEqual([123450]);
    expect(identifierSpans('IBAN AT61 1904 3002 3457 3201 Ende', 'AT611904300234573201')).toHaveLength(1);
    expect(textSpans('Rechnung Nr. re-2026-0001.', 'RE-2026-0001')).toHaveLength(1);
    expect(textSpans('RE-2026-00012', 'RE-2026-0001')).toHaveLength(0);
  });
});

describe('role check', () => {
  it('label to the left on the same line, German', () => {
    const lines = buildLines([item('Rechnungsdatum:', 50, 700), item('15.03.2026', 200, 700)]);
    expect(dateRole(lines, '2026-03-15', 'issueDate').role).toBe('role_confirmed');
    expect(dateRole(lines, '2026-03-15', 'serviceDate').role).toBe('role_conflict');
  });

  it('label to the left on the same line, English, label and value in one text item', () => {
    const lines = buildLines([item('Invoice date: 03/15/2026'.replace('03/15', '15/03'), 50, 700)]);
    expect(dateRole(lines, '2026-03-15', 'issueDate').role).toBe('role_confirmed');
  });

  it('label directly above the value, in the same column (stacked layout)', () => {
    const lines = buildLines([item('Rechnungsdatum', 400, 700), item('Leistungsdatum', 250, 700), item('15.03.2026', 410, 686), item('01.03.2026', 255, 686)]);
    expect(dateRole(lines, '2026-03-15', 'issueDate').role).toBe('role_confirmed');
    expect(dateRole(lines, '2026-03-01', 'serviceDate').role).toBe('role_confirmed');
    expect(dateRole(lines, '2026-03-01', 'issueDate').role).toBe('role_conflict');
  });

  it('table header above an amount column', () => {
    const lines = buildLines([item('Netto', 300, 700), item('MwSt', 360, 700), item('Brutto', 420, 700), item('100,00', 295, 686), item('20,00', 360, 686), item('120,00', 420, 686)]);
    const amount = (value: number, own: 'net' | 'tax' | 'gross') => checkRole(lines, { own, find: (t) => amountSpans(t).filter((s) => s.value === value) }).role;
    expect(amount(10000, 'net')).toBe('role_confirmed');
    expect(amount(2000, 'tax')).toBe('role_confirmed');
    expect(amount(12000, 'gross')).toBe('role_confirmed');
    expect(amount(12000, 'net')).toBe('role_conflict');
  });

  it('two dates with different labels on one line: each belongs to its nearest label to the left', () => {
    const lines = buildLines([item('Datum', 50, 700), item('15.03.2026', 100, 700), item('Fällig bis', 250, 700), item('14.04.2026', 320, 700)]);
    expect(dateRole(lines, '2026-03-15', 'issueDate').role).toBe('role_confirmed');
    expect(dateRole(lines, '2026-04-14', 'dueDate').role).toBe('role_confirmed');
    expect(dateRole(lines, '2026-04-14', 'issueDate').role).toBe('role_conflict');
  });

  it('a label does not govern a value behind another number on the line', () => {
    const lines = layoutFromStrings(['Umsatzsteuer 20 %  20,00 €  120,00 €']);
    const result = checkRole(lines, { own: 'tax', find: (t) => amountSpans(t).filter((s) => s.value === 12000) });
    expect(result.role).toBe('role_unknown');
    const tax = checkRole(lines, { own: 'tax', find: (t) => amountSpans(t).filter((s) => s.value === 2000) });
    expect(tax.role).toBe('role_confirmed');
  });

  it('a value without a label is role_unknown (supplier name in a letterhead)', () => {
    const lines = layoutFromStrings(['Probehandel GmbH', 'Testgasse 1']);
    const result = checkRole(lines, { own: null, conflictsWith: new Set(['recipient']), find: (t) => textSpans(t, 'Probehandel GmbH') });
    expect(result.role).toBe('role_unknown');
    expect(result.occurrences).toHaveLength(1);
  });

  it('a label too far away, or with other text in the column between, does not count', () => {
    const far = buildLines([item('Datum', 50, 700), item('15.03.2026', 50 + 5 * 5 + 30 * 10 + 20, 700)]);
    expect(dateRole(far, '2026-03-15', 'issueDate').role).toBe('role_unknown');
    const farAbove = buildLines([item('Datum', 300, 700), item('15.03.2026', 300, 650)]);
    expect(dateRole(farAbove, '2026-03-15', 'issueDate').role).toBe('role_unknown');
    const blocked = buildLines([item('Datum', 300, 700), item('Hinweis', 300, 688), item('15.03.2026', 300, 676)]);
    expect(dateRole(blocked, '2026-03-15', 'issueDate').role).toBe('role_unknown');
  });

  it('the same value twice with different labels: the occurrences are listed, own label wins, a conflict-only value stays a conflict', () => {
    const lines = layoutFromStrings(['Rechnungsdatum 15.03.2026', 'Leistungsdatum 15.03.2026']);
    const issue = dateRole(lines, '2026-03-15', 'issueDate');
    expect(issue.role).toBe('role_confirmed');
    expect(issue.occurrences.map((o) => o.label)).toEqual(['issueDate', 'serviceDate']);
    expect(issue.chosen?.key).toBe('1:0:15');
    const only = layoutFromStrings(['Leistungsdatum 15.03.2026', 'Bestelldatum 15.03.2026']);
    expect(dateRole(only, '2026-03-15', 'issueDate').role).toBe('role_conflict');
  });

  it('a value that is not in the layout has no occurrence and stays unknown', () => {
    const result = dateRole(layoutFromStrings(['Datum 15.03.2026']), '2020-01-01', 'issueDate');
    expect(result.role).toBe('role_unknown');
    expect(result.chosen).toBeNull();
  });

  it('groups items with overlapping heights across many lines without O(N^2) degradation', () => {
    const items: TextItem[] = [];
    for (let i = 0; i < 2000; i++) {
      const y = 25000 - i * 12;
      items.push(item('Label', 50, y), item(String(i), 200, y));
    }
    const lines = buildLines(items);
    expect(lines).toHaveLength(2000);
    expect(lines[0]?.text).toBe('Label  0');
    expect(lines[1999]?.text).toBe('Label  1999');
  });
});
