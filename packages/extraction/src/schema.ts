/**
 * The prediction schema: the shape an extractor produces, field for field
 * (docs/AI.md 6.4). Amounts are integers in minor units (cents); `value: null`
 * means "not on the document".
 */
import { z } from 'zod';

export const DOCUMENT_KINDS = ['invoice', 'till_receipt', 'credit_note', 'other'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

function isCalendarDate(value: string): boolean {
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD')
  .refine(isCalendarDate, 'not a calendar date');

/** Integer minor units (cents). Negative on credit notes. */
export const MinorUnitsSchema = z.number().int().refine(Number.isSafeInteger, 'not a safe integer');

/** Tax rate in basis points: 2000 = 20 %, 700 = 7 %, 0 = 0 %. */
export const RateBpSchema = z.number().int().min(0).max(10_000);

/** What was bought at one rate, in a few words as the document says them (ADR-0057 section 3). Document content; carries no confidence. */
export const SUBJECT_MAX = 80;
export const SubjectSchema = z.string().min(1).max(SUBJECT_MAX);

/** What the text of a document says about its tax: a note of an intra-Community supply, a parking ticket that shows no tax at all, or an invoice of a supplier outside the EU that shows none. */
export const TAX_NOTES = ['intra_community_supply', 'parking_without_tax', 'third_country_without_tax'] as const;

export const TaxLineSchema = z.strictObject({
  rateBp: RateBpSchema,
  base: MinorUnitsSchema,
  tax: MinorUnitsSchema,
  /** Absent when the document does not say. */
  subject: SubjectSchema.optional(),
});
export type TaxLine = z.infer<typeof TaxLineSchema>;

/** A single day has `from === to`. */
export const ServicePeriodSchema = z
  .strictObject({ from: IsoDateSchema, to: IsoDateSchema })
  .refine((p) => p.from <= p.to, 'period ends before it starts');
export type ServicePeriod = z.infer<typeof ServicePeriodSchema>;

/**
 * Booking-relevant line split: the amounts that end up in different bookings,
 * grouped by tax rate or category. `basis` says whether `amount` is net or
 * gross as printed (till receipts print gross prices).
 */
export const LineSchema = z.strictObject({
  description: z.string(),
  amount: MinorUnitsSchema,
  rateBp: RateBpSchema,
  basis: z.enum(['net', 'gross']),
});
export type Line = z.infer<typeof LineSchema>;

export const CurrencySchema = z.string().regex(/^[A-Z]{3}$/, 'expected ISO 4217 code');

const confidence = z.number().min(0).max(1);

/**
 * The checks that produced a confidence, as codes (`grounded`, `role_confirmed`, `arithmetic_failed`, ...).
 * Codes only: lower case words with underscores, so a reason can never carry document content.
 */
export const ReasonCodeSchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'a reason is a code, not text');

/**
 * A predicted value with an optional confidence in [0, 1] and the reasons behind it.
 * `value: null` says "not on the document".
 */
function scored<T extends z.ZodType>(value: T) {
  return z.strictObject({ value: value.nullable(), confidence: confidence.optional(), reasons: z.array(ReasonCodeSchema).max(16).optional() });
}

/**
 * What an extractor returns. A field that is absent from `fields` means the
 * extractor made no statement; `{ value: null }` means it says the field is
 * not on the document.
 */
export const PredictionSchema = z.strictObject({
  fields: z.strictObject({
    supplierName: scored(z.string()).optional(),
    supplierVatId: scored(z.string()).optional(),
    supplierAddress: scored(z.string()).optional(),
    documentNumber: scored(z.string()).optional(),
    issueDate: scored(IsoDateSchema).optional(),
    serviceDate: scored(ServicePeriodSchema).optional(),
    dueDate: scored(IsoDateSchema).optional(),
    currency: scored(CurrencySchema).optional(),
    net: scored(MinorUnitsSchema).optional(),
    tax: scored(MinorUnitsSchema).optional(),
    gross: scored(MinorUnitsSchema).optional(),
    taxBreakdown: scored(z.array(TaxLineSchema)).optional(),
    iban: scored(z.string()).optional(),
    paymentReference: scored(z.string()).optional(),
    documentKind: scored(z.enum(DOCUMENT_KINDS)).optional(),
    lines: scored(z.array(LineSchema)).optional(),
    /** What was bought, for the document as a whole: used when there is no tax breakdown (ADR-0057 section 3). No confidence is given for it. */
    subject: scored(SubjectSchema).optional(),
    /** A note on the document that says what kind of supply it is, found in the text layer (never asked of the model; ADR-0057 "A tax note on the document"). Absent when none. */
    taxNote: scored(z.enum(TAX_NOTES)).optional(),
    /**
     * The text names a credit note ("Gutschrift", "credit note") somewhere, whatever its title says. It is no kind: on an expense an invoice may mention one. On a
     * document about money received it means self-billing (ADR-0045 section 4), which the reader cannot decide, as it does not know the direction. Absent when not.
     */
    creditWord: scored(z.literal(true)).optional(),
  }),
});
export type Prediction = z.infer<typeof PredictionSchema>;
