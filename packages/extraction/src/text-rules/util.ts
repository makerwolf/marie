import type { Prediction } from '../schema.js';

/** The fields object of a prediction, to be filled one rule at a time. */
export type Fields = Prediction['fields'];

/** The only member of a collection: undefined for none and for more than one. "More than one solution is none." */
export function onlyOne<T>(values: Iterable<T>): T | undefined {
  const distinct = new Set(values);
  if (distinct.size !== 1) return undefined;
  return [...distinct][0];
}

/** Confidence and reasons of the rules, in one place (ADR-0060 section 2; codes only). */
export const RULE_CONFIDENCE = {
  /** Amounts that add up and stand beside the label of a total. */
  amountsAdd: { confidence: 0.95, reasons: ['grounded', 'arithmetic_ok', 'role_confirmed'] },
  /** A breakdown that has no arithmetic to check but a stated zero rate. */
  zeroRate: { confidence: 0.9, reasons: ['grounded', 'arithmetic_ok', 'role_confirmed', 'zero_tax_stated'] },
  /** One total beside its label and nothing that adds up to it. */
  loneTotal: { confidence: 0.7, reasons: ['grounded', 'role_confirmed'] },
  /** A date or number beside its own label. */
  labelled: { confidence: 0.95, reasons: ['grounded', 'role_confirmed'] },
  /** A date beside a label that names no document ("Datum", "Date"). */
  bareLabel: { confidence: 0.8, reasons: ['grounded', 'role_confirmed', 'label_generic'] },
  /** The only date of the document, without a label. */
  unlabelledDate: { confidence: 0.6, reasons: ['grounded', 'role_unknown'] },
  /** VAT id and IBAN beside their label / without. */
  identifierLabelled: { confidence: 0.95, reasons: ['grounded', 'role_confirmed'] },
  identifierBare: { confidence: 0.8, reasons: ['grounded', 'role_unknown'] },
  companyName: { confidence: 0.6, reasons: ['grounded', 'role_unknown'] },
  currency: { confidence: 0.9, reasons: ['grounded'] },
  kind: { confidence: 0.8, reasons: ['kind_keyword'] },
  /** The word of a credit note in the running text, not as a title: it may speak of something else ("Gutschrift auf Ihr Konto"). */
  creditWordInText: { confidence: 0.6, reasons: ['kind_word_in_text'] },
  /** The only amount of money on a recognised document, no label (ADR-0060 slice 4). */
  onlyAmount: { confidence: 0.7, reasons: ['grounded', 'only_on_document'] },
  /** What no check protects against a misread character, on recognised text: at most this sure (ADR-0060 slice 4). */
  recognisedCap: 0.8,
  /** Credit note amounts negated by the convention, not read (as ollama-vision: at most 0.5). */
  signInferredCap: 0.5,
  /** Due date before issue date (as ollama-vision: 0.3). */
  dateOrderBroken: 0.3,
} as const;

export interface ConfidenceSpec {
  readonly confidence: number;
  readonly reasons: readonly string[];
}

/** A predicted value with the confidence and the reasons of one entry of `RULE_CONFIDENCE`. */
export function scored<T>(value: T, spec: ConfidenceSpec): { value: T; confidence: number; reasons: string[] } {
  return { value, confidence: spec.confidence, reasons: [...spec.reasons] };
}
