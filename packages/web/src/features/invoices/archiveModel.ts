import type { Translator } from '../../i18n';
import { minorToInput } from '../../lib/moneyInput';

/** The word for the old system's type of an invoice: null for an ordinary one, the raw code for one MARIE does not know. */
export function archiveTypeWord(i18n: Translator, sourceType: string): string | null {
  switch (sourceType) {
    case 'RE':
      return null;
    case 'AR':
    case 'TR':
    case 'ER':
    case 'SR':
      return i18n.t(`archive.type.${sourceType}`);
    default:
      return sourceType;
  }
}

/** An amount of the archive: a value that did not read is a dash, one without a currency is a plain number. */
export function archiveAmount(i18n: Translator, amount: number | null, currency: string | null): string {
  if (amount === null) return '–';
  return currency === null ? minorToInput(amount, i18n.locale) : i18n.money(amount, currency);
}
