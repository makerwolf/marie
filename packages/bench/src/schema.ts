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
import {
  DOCUMENT_KINDS,
  IsoDateSchema,
  MinorUnitsSchema,
  RateBpSchema,
  TaxLineSchema,
  ServicePeriodSchema,
  LineSchema,
  CurrencySchema,
  ReasonCodeSchema,
  PredictionSchema,
  type DocumentKind,
  type TaxLine,
  type ServicePeriod,
  type Line,
  type Prediction,
} from '@marie/extraction';

export {
  DOCUMENT_KINDS,
  IsoDateSchema,
  MinorUnitsSchema,
  RateBpSchema,
  TaxLineSchema,
  ServicePeriodSchema,
  LineSchema,
  CurrencySchema,
  ReasonCodeSchema,
  PredictionSchema,
  type DocumentKind,
  type TaxLine,
  type ServicePeriod,
  type Line,
  type Prediction,
} from '@marie/extraction';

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

/** The prediction that states exactly the truth, with one confidence for every field. */
export function predictionFromReceipt(receipt: Receipt, confidenceValue?: number): Prediction {
  const fields: Record<string, { value: unknown; confidence?: number }> = {};
  for (const name of FIELD_NAMES) {
    fields[name] = confidenceValue === undefined ? { value: receipt[name] } : { value: receipt[name], confidence: confidenceValue };
  }
  return PredictionSchema.parse({ fields });
}
