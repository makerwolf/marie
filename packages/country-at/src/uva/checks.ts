/**
 * Checks from the BMF validation rules "Prüfungen Umsatzsteuervoranmeldung ab
 * 7/2026 bzw 3. Quartal 2026" (BMF_Pruefungen_UVA_ab_07_2026.pdf, Stand
 * 24.04.2026) that can be evaluated on the return alone, plus the value ranges
 * of the XSD. Checks that need FinanzOnline state (already filed, already
 * assessed, active VAT signal) are not implemented.
 */
import { type Kz, lineOf } from './lines.js';
import { type U30Return, formatAmount, periodRange } from './u30.js';

export interface UvaProblem {
  /** Which rule: the BMF condition in short form, or `xsd:...` for a schema range. */
  readonly rule: string;
  /** The BMF error message (German, literal) or an English description for XSD ranges. */
  readonly message: string;
  readonly lines: readonly string[];
}

const MAX_CENTS = 999_999_999_999_999; // 9999999999999.99

export interface CheckOptions {
  /** Current month `YYYY-MM`; enables the checks that compare the period with today. */
  readonly now?: string;
}

export function checkU30(ret: U30Return, options: CheckOptions = {}): UvaProblem[] {
  const problems: UvaProblem[] = [];
  const add = (rule: string, message: string, lines: readonly string[] = []): void => {
    problems.push({ rule, message, lines });
  };
  const v = (kz: Kz): number => ret.lines[kz] ?? 0;
  const has = (kz: Kz): boolean => v(kz) !== 0;

  if (!/^\d{9}$/.test(ret.taxNumber) || Number(ret.taxNumber) < 10000010 || Number(ret.taxNumber) > 989999999) {
    add('xsd:FASTNR', 'Tax number must be nine digits between 010000010 and 989999999.', ['FASTNR']);
  }

  for (const [kz, value] of Object.entries(ret.lines) as [Kz, number][]) {
    const def = lineOf(kz);
    if (!Number.isSafeInteger(value)) {
      add('xsd:number', `Line ${kz} is not an integer number of cents.`, [kz]);
      continue;
    }
    const min = def.xsdType === 'kzvorz' ? -MAX_CENTS : def.xsdType === 'kznull' ? 0 : 1;
    if (value !== 0 && (value < min || value > MAX_CENTS)) {
      add('xsd:range', `Line ${kz} must be between ${formatAmount(min)} and 9999999999999.99 (${def.xsdType}).`, [kz]);
    }
  }

  if (ret.lines['000'] === undefined) {
    add('KZ000 muss vorhanden sein', 'Es muss ein steuerbarer Umsatz (KZ 000) eingegeben werden. Der Wert Null ist zulässig.', ['000']);
  }

  const exemptKz: Kz[] = ['011', '012', '015', '016', '017', '018', '019', '020'];
  const exempt = exemptKz.reduce((sum, kz) => sum + v(kz), 0);
  const taxable = v('000') + v('001') - v('021');
  if (exempt > taxable) {
    add('KZ011+012+015+016+017+018+019+020 <= KZ000+001-021', 'Die Summe der steuerfreien Umsätze ist größer als die Summe der steuerbaren Umsätze.', exemptKz);
  }
  const baseKz: Kz[] = ['006', '007', '022', '029', '037', '052', '124'];
  const bases = baseKz.reduce((sum, kz) => sum + v(kz), 0);
  if (bases !== taxable - exempt) {
    add(
      'KZ006+007+022+029+037+052+124 = KZ(000+001-021)-(KZ011+012+015+016+017+018+019+020)',
      'Die Summe der steuerbaren Umsätze abzüglich der Summe der steuerfreien Umsätze ist ungleich der Summe der zu versteuernden Umsätze.',
      [...baseKz, '000', '001', '021', ...exemptKz],
    );
  }

  if ((has('065') || has('071')) && !has('070')) {
    add('KZ065 und KZ071 nur zusammen mit KZ070', 'Vorsteuern aus innergemeinschaftlichen Erwerben und/oder steuerfreie innergemeinschaftliche Erwerbe gem. Art 6 Abs. 2 können nur geltend gemacht werden, wenn steuerbare innergemeinschaftliche Erwerbe vorhanden sind.', ['065', '071', '070']);
  }
  if (v('070') < v('071')) {
    add('KZ070 >= KZ071', 'Die steuerfreien innergemeinschaftlichen Erwerbe gem. Art 6 Abs. 2 sind größer als die steuerbaren innergemeinschaftlichen Erwerbe.', ['070', '071']);
  }
  const igeKz: Kz[] = ['008', '072', '073', '088', '125'];
  if (igeKz.reduce((sum, kz) => sum + v(kz), 0) !== v('070') - v('071')) {
    add('KZ008+072+073+088+125 = KZ070-071', 'Die steuerbaren innergemeinschaftlichen Erwerbe abzüglich der steuerfreien innergemeinschaftlichen Erwerbe gem. Art 6 Abs. 2 sind ungleich der Summe der steuerpflichtigen innergemeinschaftlichen Erwerbe.', [...igeKz, '070', '071']);
  }

  const pairs: readonly [Kz, Kz, string][] = [
    ['066', '057', 'Vorsteuern betreffend die Steuerschuld gem. § 19 Abs. 1 , § 19 Abs. 1c und Art. 25 Abs. 5 können nur bei Vorliegen einer oben zitierten Steuerschuld geltend gemacht werden und dürfen nicht höher sein als diese Steuerschuld.'],
    ['082', '048', 'Vorsteuern betreffend die Steuerschuld gem. § 19 Abs. 1a (Bauleistungen) können nur bei Vorliegen einer Steuerschuld gem. § 19 Abs. 1a (Bauleistungen) geltend gemacht werden und dürfen betragsmäßig nicht höher sein als diese Steuerschuld'],
    ['087', '044', 'Vorsteuern betreffend die Steuerschuld gem. § 19 Abs. 1b können nur bei Vorliegen einer Steuerschuld gem. § 19 Abs. 1b geltend gemacht werden und dürfen betragsmäßig nicht höher sein als diese Steuerschuld'],
    ['089', '032', 'Vorsteuern betreffend Steuerschuld gem. § 19 Abs. 1d (Schrott und Abfallstoffe) können nur bei Vorliegen einer Steuerschuld gem. § 19 1d geltend gemacht werden und dürfen betragsmäßig nicht höher sein als diese Steuerschuld.'],
  ];
  for (const [input, tax, message] of pairs) {
    if (has(input) && (!has(tax) || v(input) > v(tax))) {
      add(`KZ${input} nur zusammen mit KZ${tax} und KZ${input} <= KZ${tax}`, message, [input, tax]);
    }
  }

  const hasSection = ret.exemptSection !== undefined;
  if (has('020') && !hasSection) {
    add('KZ020 nur zusammen mit VST', 'Für die Geltendmachung von übrigen steuerfreien Umsätzen ohne Vorsteuerabzug ist die entsprechende Ziffer des § 6 Abs. 1 anzugeben.', ['020', 'VST']);
  }
  if (hasSection && !has('020')) {
    add('VST nur zusammen mit KZ020', 'Bei Angabe einer Ziffer des § 6 Abs. 1 ist auch der entsprechende Betrag des steuerfreien Umsatzes ohne Vorsteuerabzug anzugeben.', ['VST', '020']);
  }
  if (hasSection && !/^[0-9][0-9,a-zA-Z]{0,3}$/.test(ret.exemptSection ?? '')) {
    add('xsd:VST', 'VST must be 1 to 4 characters, the first a digit, the others digits, letters or comma.', ['VST']);
  }
  if ((ret.customerInfo ?? '').length > 50) add('xsd:KUNDENINFO', 'KUNDENINFO must not be longer than 50 characters.', ['KUNDENINFO']);

  const { from, to } = periodRange(ret.period);
  // Read at source on 2026-12-03: BMF_Pruefungen_UVA_ab_07_2026.pdf
  // (https://www.bmf.gv.at/dam/jcr:4180aed7-d33e-4949-b0ca-5999aaa185c6/BMF_Pruefungen_UVA_ab_07_2026.pdf,
  // version 2026-07-08, marked by BMF as preliminary pending enactment): "erst für Zeiträume ab 07/2026 bzw.
  // 07-09/2026 zulässig". Treating an explicit 0 before 07/2026 as absent is an assumption; not reviewed by a tax advisor.
  if (from < '2026-07' && (has('124') || has('125'))) {
    add('KZ124/125 erst ab 07/2026', 'Die Kennzahlen 124 und 125 sind erst für Zeiträume ab 07/2026 bzw. 07-09/2026 zulässig.', ['124', '125']);
  }
  if (options.now !== undefined) {
    // Literal condition of the BMF rule: error when ZRBIS is after the current month.
    if (to > options.now) {
      add('ZRBIS > lfd. Monat', 'Kalendermonat/Kalendervierteljahr muss vor dem laufenden Zeitraum sein.', ['ZRBIS']);
    }
    const year = Number(options.now.slice(0, 4));
    if (ret.period.year < year - 5 || ret.period.year > year) {
      add('>= lfd. Jahr minus 5 und <= lfd. Jahr', 'Unzulässiger Zeitraum', ['ZRVON']);
    }
  }
  return problems;
}
