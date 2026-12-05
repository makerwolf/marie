/**
 * The account numbers (IBAN, BIC BUNDATWW for all) of the Austrian tax offices for tax payments, as the Federal Ministry of Finance
 * publishes them: one per office (Dienststelle). Source: https://www.bmf.gv.at/themen/steuern/fristen-verfahren/steuerzahlungen.html,
 * read 2026-12-05 (page dated 18 November 2026). Two tables: valid until 2026-12-31, and from 2027-01-01 (the offices are renamed and
 * merged; the numbers of the new table are a subset of the old one). The ministry says to use only the number named on the latest
 * letters of one's own office. The list is a recognition aid, not proof: a transaction of an account not listed may still be the tax office.
 */
import type { IsoDate } from '@marie/country-api';

/** Valid until 2026-12-31. */
export const BMF_IBANS_UNTIL_2026: ReadonlySet<string> = new Set([
  'AT030100000005524464',
  'AT040100000005524543',
  'AT070100000005534674',
  'AT080100000005504295',
  'AT090100000005504374',
  'AT120100000005534681',
  'AT140100000005504381',
  'AT260100000005504068',
  'AT280100000005504226',
  'AT290100000005554939',
  'AT310100000005504075',
  'AT310100000005544815',
  'AT320100000005504154',
  'AT330100000005504233',
  'AT360100000005504082',
  'AT370100000005504161',
  'AT380100000005534698',
  'AT520100000005564613',
  'AT540100000005524419',
  'AT560100000005804713',
  'AT620100000005504099',
  'AT620100000005544839',
  'AT630100000005574988',
  'AT640100000005534715',
  'AT650100000005524512',
  'AT670100000005544846',
  'AT690100000005534722',
  'AT830100000005504109',
  'AT870100000005504037',
  'AT880100000005504116',
  'AT900100000005554908',
  'AT910100000005524529',
  'AT920100000005564572',
  'AT930100000005504123',
  'AT950100000005554915',
  'AT960100000005524536',
]);

/** Valid from 2027-01-01. */
export const BMF_IBANS_FROM_2027: ReadonlySet<string> = new Set([
  'AT030100000005524464',
  'AT070100000005534674',
  'AT080100000005504295',
  'AT090100000005504374',
  'AT120100000005534681',
  'AT260100000005504068',
  'AT280100000005504226',
  'AT310100000005504075',
  'AT310100000005544815',
  'AT320100000005504154',
  'AT360100000005504082',
  'AT370100000005504161',
  'AT520100000005564613',
  'AT540100000005524419',
  'AT560100000005804713',
  'AT620100000005504099',
  'AT620100000005544839',
  'AT630100000005574988',
  'AT640100000005534715',
  'AT650100000005524512',
  'AT690100000005534722',
  'AT830100000005504109',
  'AT880100000005504116',
  'AT920100000005564572',
  'AT930100000005504123',
  'AT950100000005554915',
]);

/** The table for a date and the other one. */
export function bmfTables(on: IsoDate): { readonly current: ReadonlySet<string>; readonly other: ReadonlySet<string> } {
  return on >= '2027-01-01' ? { current: BMF_IBANS_FROM_2027, other: BMF_IBANS_UNTIL_2026 } : { current: BMF_IBANS_UNTIL_2026, other: BMF_IBANS_FROM_2027 };
}

/** The form of the numbers on the list: bank code 01000, account 05xx xxxx (0550 to 0557 and 0580 occur). Only a weak sign, not on the list. */
const FORM = /^AT\d{2}0100000005\d{2}\d{4}$/;
export function hasTaxOfficeIbanForm(iban: string): boolean {
  return FORM.test(iban);
}
