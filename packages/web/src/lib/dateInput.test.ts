import { describe, expect, it } from 'vitest';
import { isoToInput, parseDateText } from './dateInput';

const TODAY = new Date(2026, 10, 26);

describe('dates as typed in Austria', () => {
  it.each([
    ['15.3.2026', '2026-03-15'],
    ['15.03.2026', '2026-03-15'],
    ['15.03.26', '2026-03-15'],
    ['1.2.26', '2026-02-01'],
    ['15.3.', '2026-03-15'],
    ['15.3', '2026-03-15'],
    ['1503', '2026-03-15'],
    ['150326', '2026-03-15'],
    ['15032026', '2026-03-15'],
    ['15/3/2026', '2026-03-15'],
    ['15-3-2026', '2026-03-15'],
    ['15 3 2026', '2026-03-15'],
    ['2026-03-15', '2026-03-15'],
    ['  29.2.2028 ', '2028-02-29'],
  ])('%s is %s', (text, iso) => {
    expect(parseDateText(text, TODAY)).toEqual({ ok: true, iso });
  });

  it('a date without a year means the current year', () => {
    expect(parseDateText('1503', new Date(2031, 0, 1))).toEqual({ ok: true, iso: '2031-03-15' });
  });

  it.each(['31.4.2026', '29.2.2026', '32.1.2026', '15.13.2026', '0.1.2026', '1513'])('%s is not a day', (text) => {
    expect(parseDateText(text, TODAY)).toEqual({ ok: false, code: 'impossible' });
  });

  it.each(['abc', '15', '15.3.202', '12345', '15.3.2026.1', '1.2.3.4'])('%s cannot be read', (text) => {
    expect(parseDateText(text, TODAY)).toEqual({ ok: false, code: 'invalid' });
  });

  it('nothing typed', () => {
    expect(parseDateText('  ', TODAY)).toEqual({ ok: false, code: 'empty' });
  });

  it('shows a stored date the Austrian way', () => {
    expect(isoToInput('2026-03-05')).toBe('05.03.2026');
    expect(isoToInput(null)).toBe('');
  });
});
