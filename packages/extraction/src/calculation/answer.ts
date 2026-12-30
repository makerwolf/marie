/**
 * What the model answers to a told project (ADR-0079 section 3). It names lines, items, numbers and the words they stand in; it calculates nothing.
 * Everything in here is a claim of the model until `checkAnswer` has looked at it.
 */
import { z } from 'zod';

/** The units of a line, as `UNITS` of @marie/invoicing (a test of the server compares the two). */
export const LINE_UNITS = ['piece', 'hour', 'day', 'month', 'flat', 'km', 'set', 'minute', 'week', 'year', 'm', 'lfm', 'm2', 'm3', 'g', 'kg', 't', 'l', 'own'] as const;
export type LineUnit = (typeof LINE_UNITS)[number];

/**
 * What a number was told in. `clock` is a time of day in hours; `face` counts the sides of a thing that is worked on all round ("both sides" is 2 of them): the code
 * counts them for an area and not for a length or a piece. Litres are written out: a model took "l" for "Laufmeter".
 */
export const TOLD_UNITS = ['none', 'minute', 'hour', 'clock', 'day', 'week', 'month', 'year', 'mm', 'cm', 'm', 'km', 'm2', 'm3', 'g', 'kg', 't', 'ml', 'litre', 'percent', 'face'] as const;
export type ToldUnit = (typeof TOLD_UNITS)[number];

/** What a rate can be said for. */
export const RATE_UNITS = ['minute', 'hour', 'day', 'week', 'month', 'year', 'm', 'km', 'm2', 'm3', 'kg', 't', 'litre'] as const;
export type RateUnit = (typeof RATE_UNITS)[number];

/** How a told distance is meant. The code doubles `one_way`; `not_said` is counted once and shown. */
export const WAYS = ['one_way', 'both_ways', 'not_said'] as const;
export type Way = (typeof WAYS)[number];

export const MAX_QUESTIONS = 5;
// Six decimals are what the arithmetic keeps: a smaller number would be zero there.
const amount = z.number().min(1e-6).max(10_000_000);
const words = z.string().max(120);

export const FactorSchema = z.strictObject({
  /** The words of the text (told) or of the rule (rule) the number stands in; the reason where it is assumed. First, so that a model quotes before it says a number. */
  words,
  origin: z.enum(['told', 'assumed', 'rule']),
  op: z.enum(['times', 'divide']),
  /** As it was told: "ein halbes Jahr" is 0.5 with the unit `year`, not 6. */
  value: amount,
  unit: z.enum(TOLD_UNITS),
  /** The unit after "per" of a rate: "zweimal im Monat" is 2 per `month`, "25 in der Stunde" 25 per `hour`. Null for a plain number. */
  per: z.enum(RATE_UNITS).nullable(),
});
export type Factor = z.infer<typeof FactorSchema>;

export const PartSchema = z.strictObject({ sign: z.enum(['plus', 'minus']), factors: z.array(FactorSchema).min(1).max(8) });

export const ToldPriceSchema = z.strictObject({
  words,
  /** What the customer pays, or what the person pays for it (the surcharge is applied by code). */
  kind: z.enum(['selling', 'purchase']),
  per: z.enum(['unit', 'line']),
  amount,
});

export const AnswerLineSchema = z.strictObject({
  name: z.string().min(1).max(300),
  /** The number of an item of the list, or null. */
  item: z.string().max(50).nullable(),
  /** For a line without an item. */
  unit: z.enum(LINE_UNITS).nullable(),
  unitName: z.string().max(20).nullable(),
  /** A sum of parts; null leaves the quantity open. */
  quantity: z.array(PartSchema).min(1).max(12).nullable(),
  /** What is added to the whole quantity in percent, such as waste: "acht Prozent Verschnitt" is 8. */
  waste: z.strictObject({ words, origin: z.enum(['told', 'rule']), percent: z.number().positive().max(100) }).nullable(),
  /** For the way to the customer only. `words`: those that say how the distance is meant, or the distance itself. */
  way: z.strictObject({ words, meaning: z.enum(WAYS) }).nullable(),
  /** Only a price that stands in the text. */
  price: ToldPriceSchema.nullable(),
});
export type AnswerLine = z.infer<typeof AnswerLineSchema>;

export const AnswerSchema = z.strictObject({
  lines: z.array(AnswerLineSchema).max(60),
  questions: z.array(z.strictObject({ question: z.string().min(1).max(300), assumed: z.string().max(300).nullable() })).max(MAX_QUESTIONS),
  /** A price for the whole project that stands in the text. It changes no line. */
  total: z.strictObject({ words, amount }).nullable(),
});
export type Answer = z.infer<typeof AnswerSchema>;
