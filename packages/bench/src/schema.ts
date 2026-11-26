/**
 * The receipt schema: the ground truth of the benchmark and, field for field,
 * the shape a pipeline extractor must produce (docs/AI.md 6.4).
 *
 * All amounts are integers in minor units (cents). All keys are mandatory in a
 * truth file; `null` means "not on the document". Only the fields the booking
 * cannot do without (supplier name, issue date, currency, gross total, tax
 * breakdown, document kind) are never null.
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

export const TaxLineSchema = z.strictObject({
  rateBp: RateBpSchema,
  base: MinorUnitsSchema,
  tax: MinorUnitsSchema,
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

export const ReceiptSchema = z.strictObject({
  supplierName: z.string().min(1),
  supplierVatId: z.string().min(1).nullable(),
  supplierAddress: z.string().min(1).nullable(),
  documentNumber: z.string().min(1).nullable(),
  issueDate: IsoDateSchema,
  serviceDate: ServicePeriodSchema.nullable(),
  dueDate: IsoDateSchema.nullable(),
  currency: CurrencySchema,
  net: MinorUnitsSchema.nullable(),
  tax: MinorUnitsSchema.nullable(),
  gross: MinorUnitsSchema,
  taxBreakdown: z.array(TaxLineSchema),
  iban: z.string().min(1).nullable(),
  paymentReference: z.string().min(1).nullable(),
  documentKind: z.enum(DOCUMENT_KINDS),
  lines: z.array(LineSchema).nullable(),
});
export type Receipt = z.infer<typeof ReceiptSchema>;
export type FieldName = keyof Receipt;

export const FIELD_NAMES = [
  'supplierName',
  'supplierVatId',
  'supplierAddress',
  'documentNumber',
  'issueDate',
  'serviceDate',
  'dueDate',
  'currency',
  'net',
  'tax',
  'gross',
  'taxBreakdown',
  'iban',
  'paymentReference',
  'documentKind',
  'lines',
] as const satisfies readonly FieldName[];

/**
 * A truth file on disk: the receipt plus an optional list of fields for which
 * no label exists (for example a first, unverified ground truth that covers
 * only some fields). The value stored for such a field is a placeholder; the
 * metrics skip the (document, field) pair entirely.
 */
export const TruthFileSchema = ReceiptSchema.extend({
  unlabelled: z
    .array(z.enum(FIELD_NAMES))
    .refine((list) => new Set(list).size === list.length, 'unlabelled lists a field twice')
    .optional(),
});
export type TruthFile = z.infer<typeof TruthFileSchema>;

/** What must be right for a document to count as correct (docs/AI.md 6.5). */
export const BOOKING_CRITICAL_FIELDS = ['supplierName', 'issueDate', 'gross', 'taxBreakdown'] as const satisfies readonly FieldName[];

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
  }),
});
export type Prediction = z.infer<typeof PredictionSchema>;

/** The prediction that states exactly the truth, with one confidence for every field. */
export function predictionFromReceipt(receipt: Receipt, confidenceValue?: number): Prediction {
  const fields: Record<string, { value: unknown; confidence?: number }> = {};
  for (const name of FIELD_NAMES) {
    fields[name] = confidenceValue === undefined ? { value: receipt[name] } : { value: receipt[name], confidence: confidenceValue };
  }
  return PredictionSchema.parse({ fields });
}
