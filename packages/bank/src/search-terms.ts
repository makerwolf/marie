import { searchAmountOf } from '@marie/core';

/** One term of the free text of `bank_transaction.list`; `amount` (minor units, without sign) when the word reads as an amount. */
export interface BankSearchTerm {
  readonly text: string;
  readonly amount?: number | undefined;
}

/**
 * The text of the list split into terms (ADR-0053 section 11). Without a word that reads as an amount the whole trimmed text
 * is one phrase, as before. With one, the text is split into words; every term must match, a word that reads as an amount
 * matches by its amount (without sign) or by its text.
 */
export function bankSearchTerms(text: string | undefined): readonly BankSearchTerm[] {
  const trimmed = text?.trim() ?? '';
  if (trimmed === '') return [];
  const words = trimmed.split(/\s+/u);
  if (!words.some((word) => searchAmountOf(word) !== undefined)) return [{ text: trimmed }];
  return words.map((word) => ({ text: word, amount: searchAmountOf(word) }));
}
