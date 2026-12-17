import { describe, expect, it } from 'vitest';
import {
  assertSupportedPeriod,
  checkU30,
  deriveU30Lines,
  escapeXml,
  estimatePayable,
  formatAmount,
  isKz,
  lineOf,
  periodRange,
  taxOn,
  writeU30,
  U30_LINES,
  type U30Return,
} from '../index.js';

const created = { date: '2026-11-25', time: '12:00:00' } as const;
const month = (m: number) => ({ kind: 'month', year: 2026, month: m }) as const;

describe('period', () => {
  it('encodes a month as the same value twice', () => {
    expect(periodRange(month(9))).toEqual({ from: '2026-09', to: '2026-09' });
  });
  it('encodes a quarter as first and last month', () => {
    expect(periodRange({ kind: 'quarter', year: 2026, quarter: 3 })).toEqual({ from: '2026-07', to: '2026-09' });
    expect(periodRange({ kind: 'quarter', year: 2026, quarter: 4 })).toEqual({ from: '2026-10', to: '2026-12' });
  });
  it('refuses periods before 2026-07', () => {
    expect(() => assertSupportedPeriod(month(6))).toThrow(/2026-07/);
    expect(() => assertSupportedPeriod({ kind: 'quarter', year: 2026, quarter: 2 })).toThrow();
    expect(() => assertSupportedPeriod({ kind: 'quarter', year: 2026, quarter: 3 })).not.toThrow();
    expect(() => assertSupportedPeriod(month(7))).not.toThrow();
  });
  it('refuses periods after the last U 30 version of the module (2027-12)', () => {
    expect(() => assertSupportedPeriod({ kind: 'month', year: 2027, month: 12 })).not.toThrow();
    expect(() => assertSupportedPeriod({ kind: 'quarter', year: 2027, quarter: 4 })).not.toThrow();
    expect(() => assertSupportedPeriod({ kind: 'month', year: 2028, month: 1 })).toThrow(/after 2027-12.*no U 30 form version/);
    expect(() => assertSupportedPeriod({ kind: 'quarter', year: 2028, quarter: 1 })).toThrow(/after 2027-12/);
  });
  it('rejects invalid months and quarters', () => {
    expect(() => periodRange(month(13))).toThrow();
    expect(() => periodRange({ kind: 'quarter', year: 2026, quarter: 0 })).toThrow();
  });
});

describe('taxOn', () => {
  it('rounds half away from zero in integer arithmetic', () => {
    expect(taxOn(10_000, 2000)).toBe(2000);
    expect(taxOn(2_50, 490)).toBe(12); // 12.25 cents
    expect(taxOn(1_05, 1000)).toBe(11); // 10.5 cents
    expect(taxOn(-1_05, 1000)).toBe(-11);
  });
  it('stays exact beyond 2^53', () => {
    expect(taxOn(999_999_999_999_999, 2000)).toBe(200_000_000_000_000); // 199999999999999.8 rounded
  });
});

describe('deriveU30Lines', () => {
  it('derives total, rate bases and input tax', () => {
    const lines = deriveU30Lines({ taxedSupplies: { standard20: 12_500_00, reduced10: 3_000_00 }, inputTax: 1_800_00 });
    expect(lines).toEqual({ '000': 15_500_00, '022': 12_500_00, '029': 3_000_00, '060': 1_800_00 });
  });
  it('keeps 000 = taxed + exempt + 021 - 001', () => {
    const lines = deriveU30Lines({
      taxedSupplies: { standard20: 1000_00 },
      exemptSupplies: { '017': 500_00 },
      recipientOwesTax: 200_00,
      selfConsumption: 50_00,
    });
    expect(lines['000']).toBe(1650_00);
    expect(checkU30({ period: month(9), taxNumber: '123456789', lines })).toEqual([]);
  });
  it('maps the 13 % and 4.9 % rates to their lines', () => {
    const lines = deriveU30Lines({ taxedSupplies: { reduced13: 100_00, reduced4_9: 200_00 }, acquisitions: { reduced13: 10_00, reduced4_9: 20_00 } });
    expect(lines).toMatchObject({ '006': 100_00, '124': 200_00, '008': 10_00, '125': 20_00, '070': 30_00 });
    expect(lines['065']).toBe(taxOn(10_00, 1300) + taxOn(20_00, 490));
  });
  it('computes 057 and 066 from reverse-charge services', () => {
    const lines = deriveU30Lines({ reverseChargeReceived: [{ net: 4000_00, rate: 2000 }, { net: 100_00, rate: 2000, deductible: false }] });
    expect(lines['057']).toBe(820_00);
    expect(lines['066']).toBe(800_00);
  });
  it('reports a negative acquisition base analog to a domestic one: rate line zero, tax in 090, deduction in 067', () => {
    const lines = deriveU30Lines({ acquisitions: { standard20: -100_00, reduced10: 500_00 } });
    // 070 stays the sum of the rate lines; the negative tax (-20) goes to 090, the deduction of 50 less 20 is 30 in 065.
    expect(lines).toEqual({ '000': 0, '070': 500_00, '073': 500_00, '090': -20_00, '065': 30_00 });
    const onlyNegative = deriveU30Lines({ acquisitions: { standard20: -100_00 } });
    // tax owed falls by 20 (090) and the deduction falls by 20 (a positive 067): the amount payable stays 0
    expect(onlyNegative).toEqual({ '000': 0, '090': -20_00, '067': 20_00 });
    expect(estimatePayable(onlyNegative).payable).toBe(0);
  });

  it('moves a negative rate base to line 090 and a negative input tax to line 067', () => {
    const lines = deriveU30Lines({ taxedSupplies: { standard20: -100_00, reduced10: 500_00 }, inputTax: -30_00 });
    expect(lines['022']).toBeUndefined();
    expect(lines['090']).toBe(-20_00);
    // less input tax raises the amount payable: 067 is positive (BMF note, example 2.2)
    expect(lines['067']).toBe(30_00);
    expect(estimatePayable(lines)).toMatchObject({ outputTax: 50_00 - 20_00, inputTax: -30_00, payable: 60_00 });
    expect(lines['060']).toBeUndefined();
    expect(lines['000']).toBe(500_00);
  });
  it('writes 000 even when zero and omits other zero lines', () => {
    expect(deriveU30Lines({})).toEqual({ '000': 0 });
  });
  it('refuses derived lines in directLines and unknown lines', () => {
    expect(() => deriveU30Lines({ directLines: { '022': 1 } })).toThrow(/derived/);
    expect(() => deriveU30Lines({ directLines: { '095': 1 } as never })).toThrow(/Unknown/);
  });
  it('requires VST with 020', () => {
    expect(() => deriveU30Lines({ exemptSection: '9' })).toThrow(/020/);
  });
  it('rejects non-integer amounts', () => {
    expect(() => deriveU30Lines({ inputTax: 1.5 })).toThrow(/integer/);
  });
});

describe('estimatePayable', () => {
  it('computes tax minus input tax', () => {
    const lines = deriveU30Lines({ taxedSupplies: { standard20: 12_500_00, reduced10: 3_000_00 }, inputTax: 1_800_00 });
    const e = estimatePayable(lines);
    expect(e.outputTax).toBe(2500_00 + 300_00);
    expect(e.payable).toBe(1000_00);
  });
  it('is negative for a surplus and includes reverse charge on both sides', () => {
    const lines = deriveU30Lines({ reverseChargeReceived: [{ net: 1000_00, rate: 2000 }], inputTax: 50_00 });
    expect(estimatePayable(lines).payable).toBe(-50_00);
  });
  it('counts 090 and 067 towards the amount payable as in the BMF example for construction services', () => {
    // BMF note "Entgeltsänderungen", example 2.2: 048 = 0, 082 = 0, 067 = +1 000, 090 = -1 000: nothing is payable
    expect(estimatePayable({ '000': 0, '067': 1000_00, '090': -1000_00 }).payable).toBe(0);
    // a supplier's credit note alone: 200 of input tax go back to the tax office
    expect(estimatePayable({ '000': 0, '067': 200_00 }).payable).toBe(200_00);
  });
  it('refuses line 063, whose sign effect is not verified', () => {
    expect(() => estimatePayable({ '000': 0, '063': -1_00 })).toThrow(/063/);
  });
});

describe('checkU30', () => {
  const base: U30Return = { period: month(9), taxNumber: '123456789', lines: { '000': 100_00, '022': 100_00 } };
  const rules = (ret: U30Return, now?: string) => checkU30(ret, now === undefined ? {} : { now }).map((p) => p.rule);

  it('accepts a consistent return', () => {
    expect(checkU30(base)).toEqual([]);
  });
  it('requires KZ000', () => {
    expect(rules({ ...base, lines: {} })).toContain('KZ000 muss vorhanden sein');
  });
  it('checks the sum of the bases', () => {
    expect(rules({ ...base, lines: { '000': 100_00, '022': 90_00 } }).join()).toMatch(/KZ006\+007/);
  });
  it('checks exempt against taxable', () => {
    expect(rules({ ...base, lines: { '000': 10_00, '017': 20_00 } })).toContain('KZ011+012+015+016+017+018+019+020 <= KZ000+001-021');
  });
  it('checks 066 against 057', () => {
    expect(rules({ ...base, lines: { ...base.lines, '066': 1_00 } })).toContain('KZ066 nur zusammen mit KZ057 und KZ066 <= KZ057');
    expect(rules({ ...base, lines: { ...base.lines, '057': 1_00, '066': 2_00 } })).toContain('KZ066 nur zusammen mit KZ057 und KZ066 <= KZ057');
    expect(rules({ ...base, lines: { ...base.lines, '057': 2_00, '066': 2_00 } })).toEqual([]);
  });
  it('checks acquisitions', () => {
    expect(rules({ ...base, lines: { ...base.lines, '065': 1_00 } })).toContain('KZ065 und KZ071 nur zusammen mit KZ070');
    expect(rules({ ...base, lines: { ...base.lines, '070': 10_00, '071': 20_00 } })).toContain('KZ070 >= KZ071');
    expect(rules({ ...base, lines: { ...base.lines, '070': 10_00, '072': 5_00 } })).toContain('KZ008+072+073+088+125 = KZ070-071');
  });
  it('couples 020 and VST', () => {
    const l = { '000': 10_00, '020': 10_00 } as const;
    expect(rules({ ...base, lines: l })).toContain('KZ020 nur zusammen mit VST');
    expect(rules({ ...base, lines: l, exemptSection: '9a' })).toEqual([]);
    expect(rules({ ...base, exemptSection: '9' })).toContain('VST nur zusammen mit KZ020');
  });
  it('checks the tax number and amount ranges', () => {
    expect(rules({ ...base, taxNumber: '12345' })).toContain('xsd:FASTNR');
    expect(rules({ ...base, taxNumber: '000000001' })).toContain('xsd:FASTNR');
    expect(rules({ ...base, lines: { ...base.lines, '060': -1 } })).toContain('xsd:range');
    expect(rules({ ...base, lines: { ...base.lines, '067': -1 } })).toEqual([]);
  });
  it('checks the period against today when given', () => {
    expect(rules(base, '2026-11')).toEqual([]);
    expect(rules(base, '2026-08')).toContain('ZRBIS > lfd. Monat');
    expect(rules({ ...base, period: { kind: 'month', year: 2020, month: 9 } }, '2026-11')).toContain('>= lfd. Jahr minus 5 und <= lfd. Jahr');
  });
  // Source: BMF_Pruefungen_UVA_ab_07_2026.pdf
  // (https://www.bmf.gv.at/dam/jcr:4180aed7-d33e-4949-b0ca-5999aaa185c6/BMF_Pruefungen_UVA_ab_07_2026.pdf,
  // version 2026-07-08, preliminary pending enactment; read 2026-12-03; treating explicit 0 before 07/2026 as absent is an assumption).
  it('only complains about KZ124/125 before 07/2026 when KZ 124 or KZ 125 is non-zero', () => {
    const june = { ...base, period: month(6) };
    expect(rules(june)).toEqual([]);
    expect(rules({ ...june, lines: { ...june.lines, '124': 0, '125': 0 } })).toEqual([]);
    expect(rules({ ...june, lines: { ...june.lines, '124': 50_00 } })).toContain('KZ124/125 erst ab 07/2026');
    expect(rules({ ...june, lines: { ...june.lines, '125': 50_00 } })).toContain('KZ124/125 erst ab 07/2026');
  });
});

describe('writer', () => {
  const ret: U30Return = {
    period: { kind: 'quarter', year: 2026, quarter: 3 },
    taxNumber: '123456789',
    customerInfo: 'Müller & Söhne <test>',
    lines: { '000': 100_00, '022': 100_00, '060': 5, '067': -1_50 },
  };
  const xml = writeU30(ret, { createdAt: created });

  it('writes header, period and ordered blocks', () => {
    expect(xml).toContain('<?xml version="1.0" encoding="iso-8859-1"?>');
    expect(xml).toContain('<ZRVON type="jahrmonat">2026-07</ZRVON>');
    expect(xml).toContain('<ZRBIS type="jahrmonat">2026-09</ZRBIS>');
    expect(xml).toContain('<ERKLAERUNG art="U30">');
    expect(xml.indexOf('<KZ000')).toBeLessThan(xml.indexOf('<VERSTEUERT>'));
    expect(xml.indexOf('<KZ060')).toBeLessThan(xml.indexOf('<KZ067'));
  });
  it('uses two decimals, a dot and a minus sign', () => {
    expect(xml).toContain('<KZ000 type="kz">100.00</KZ000>');
    expect(xml).toContain('<KZ060 type="kz">0.05</KZ060>');
    expect(xml).toContain('<KZ067 type="kz">-1.50</KZ067>');
  });
  it('omits zero lines and empty blocks, but keeps KZ000', () => {
    const zero = writeU30({ ...ret, lines: { '000': 0, '022': 0 } }, { createdAt: created });
    expect(zero).toContain('<KZ000 type="kz">0.00</KZ000>');
    expect(zero).not.toContain('KZ022');
    expect(zero).not.toContain('VERSTEUERT');
    expect(zero).not.toContain('VORSTEUER');
    expect(zero).not.toContain('INNERGEMEINSCHAFTLICHE_ERWERBE');
  });
  it('escapes markup and writes pure ASCII', () => {
    expect(xml).toContain('<KUNDENINFO>M&#xFC;ller &amp; S&#xF6;hne &lt;test&gt;</KUNDENINFO>');
    expect(/^[\t\n\x20-\x7e]*$/.test(xml)).toBe(true);
  });
  it('refuses unsupported periods and failing checks', () => {
    expect(() => writeU30({ ...ret, period: month(6) }, { createdAt: created })).toThrow(/2026-07/);
    expect(() => writeU30({ ...ret, lines: { '000': 1_00 } }, { createdAt: created })).toThrow(/fails 1 check/);
  });
  it('writes flags', () => {
    const flags = writeU30({ ...ret, applySurplusToDebts: true, invoiceCopiesByPost: true }, { createdAt: created });
    expect(flags).toContain('<ARE>J</ARE>');
    expect(flags).toContain('<REPO>J</REPO>');
  });
});

describe('formatAmount and escapeXml', () => {
  it('formats cents', () => {
    expect(formatAmount(0)).toBe('0.00');
    expect(formatAmount(5)).toBe('0.05');
    expect(formatAmount(123_456)).toBe('1234.56');
    expect(formatAmount(-1_00)).toBe('-1.00');
    expect(formatAmount(999_999_999_999_999)).toBe('9999999999999.99');
  });
  it('escapes quotes and rejects control characters', () => {
    expect(escapeXml(`a"b'c`)).toBe('a&quot;b&apos;c');
    expect(() => escapeXml('\u0001')).toThrow();
  });
});

describe('line table', () => {
  it('has unique lines, each with a source that is not advisor-reviewed', () => {
    const kzs = U30_LINES.map((l) => l.kz);
    expect(new Set(kzs).size).toBe(kzs.length);
    expect(U30_LINES.every((l) => !l.source.reviewedByTaxAdvisor)).toBe(true);
  });
  it('knows the 13 % rate as 006 and refuses line 095', () => {
    expect(lineOf('006').rate).toBe(1300);
    expect(isKz('095')).toBe(false);
    expect(() => lineOf('095')).toThrow(/not part of the XSD/);
  });
});
