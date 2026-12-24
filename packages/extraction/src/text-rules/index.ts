/**
 * `text-rules`: the reader of PDFs that carry their text, by rules and without a model (ADR-0060).
 *
 * It states a value only when the document itself confirms it: a value beside the label of its field,
 * amounts that add up, an identifier that is valid in form. Anything else is absent from `fields`, never
 * null and never guessed. Pure functions over the text evidence of a PDF; no network, no model.
 */
import type { Extractor, ExtractorInput } from '../input.js';
import { inProcessPdf, type PdfProcessor, type PdfTextEvidence } from '../ollama-vision/pdf-port.js';
import { taxNoteOf } from '../ollama-vision/tax-note.js';
import { PredictionSchema, type Prediction } from '../schema.js';
import { readAmounts, readOnlyAmount, type AmountReading } from './amounts.js';
import { createContext } from './context.js';
import { readDates } from './dates.js';
import { NO_IDENTITY, readCurrency, readIdentifiers, type OwnIdentity } from './identifiers.js';
import { finalKind, readKind, setKind, setCreditWord } from './kind.js';
import { findSupplierName, readCompanyName } from './names.js';
import { readNumbers } from './numbers.js';
import { parkingWithoutTax } from './parking.js';
import { FOREIGN_VAT_ID, thirdCountryWithoutTax } from './third-country.js';
import { RULE_CONFIDENCE, scored, type ConfidenceSpec, type Fields } from './util.js';

export { vatIdsInText, type OwnIdentity } from './identifiers.js';
export { hasUsableText } from './context.js';
export { detectDocuments, type DocumentRange } from './documents.js';

/** Changes with every change of what the rules read or how sure they are; stored with a run. */
export const TEXT_RULES_VERSION = 'text-rules-11';

/** Where the text came from: the text layer of a PDF, or the text recognition of a scan or photo (ADR-0059, ADR-0060 slice 4). */
export type TextSource = 'text_layer' | 'ocr';

export interface TextRulesOptions {
  /** Default `text_layer`. For `ocr` no document number is stated, a lone amount is the gross, unprotected values are capped at 0.8 (`recognised_once`) and `grounded` becomes `ocr_grounded`. */
  readonly source?: TextSource;
  /** Read the supplier's name from a company legal form (default true). A guess by nature: switchable so that it can be measured apart. */
  readonly companyName?: boolean;
}

/** A value nothing protects against a misread character: at most 0.8, and it says so. */
function unprotected(spec: ConfidenceSpec): ConfidenceSpec {
  return { confidence: Math.min(spec.confidence, RULE_CONFIDENCE.recognisedCap), reasons: [...spec.reasons.filter((reason) => reason !== 'recognised_once'), 'recognised_once'] };
}

/** The fields no check protects on recognised text: a misread digit in them is still a date, an id or an amount. */
const UNPROTECTED_FIELDS = ['issueDate', 'dueDate', 'serviceDate', 'supplierVatId', 'paymentReference'] as const;

/** `grounded` is `ocr_grounded` for recognised text, as in the model path (ADR-0059). */
function recognisedReasons(fields: Fields): void {
  for (const field of Object.values(fields)) {
    if (field !== undefined) field.reasons = field.reasons?.map((reason) => (reason === 'grounded' ? 'ocr_grounded' : reason));
  }
}

const negate = (value: number): number => (value === 0 ? 0 : -value);

/** The amounts, with the sign of the document: printed, or by MARIE's convention for a credit note (negative). */
function setAmounts(reading: AmountReading, creditNote: boolean, fields: Fields, recognised: boolean, withoutTax: boolean): void {
  const inferred = creditNote && !reading.printedNegative;
  const negative = creditNote || reading.printedNegative;
  const sign = (value: number): number => (negative ? negate(value) : value);
  const base: ConfidenceSpec =
    reading.kind === 'adds_up' ? RULE_CONFIDENCE.amountsAdd : reading.kind === 'zero_rate' ? RULE_CONFIDENCE.zeroRate : reading.kind === 'only_amount' ? RULE_CONFIDENCE.onlyAmount : RULE_CONFIDENCE.loneTotal;
  // Amounts that add up protect against a misread digit; a total that stands alone does not (on recognised text).
  const spec: ConfidenceSpec = recognised && reading.kind !== 'adds_up' ? unprotected(base) : base;
  const { confidence, reasons } = inferred
    ? { confidence: Math.min(spec.confidence, RULE_CONFIDENCE.signInferredCap), reasons: [...spec.reasons, 'sign_inferred'] }
    : spec;
  const mark = <T>(value: T): { value: T; confidence: number; reasons: string[] } => scored(value, { confidence, reasons });

  fields.gross = mark(sign(reading.gross));
  if (reading.rows.length === 0) {
    if (!withoutTax) return;
    // No tax stands on the invoice of a supplier outside the EU: the total is the whole price. It says so (`no_tax_shown`) and is never quiet on the page.
    const derived = <T>(value: T): { value: T; confidence: number; reasons: string[] } => scored(value, { confidence, reasons: [...reasons, 'arithmetic_ok', 'no_tax_shown'] });
    const total = sign(reading.gross);
    fields.net = derived(total);
    fields.tax = derived(0);
    fields.taxBreakdown = derived([{ rateBp: 0, base: total, tax: 0 }]);
    return;
  }
  fields.net = mark(sign(reading.rows.reduce((sum, row) => sum + row.base, 0)));
  fields.tax = mark(sign(reading.rows.reduce((sum, row) => sum + row.tax, 0)));
  fields.taxBreakdown = mark(reading.rows.map((row) => ({ rateBp: row.rateBp, base: sign(row.base), tax: sign(row.tax) })));
}

/**
 * Reads what a PDF's text confirms. `own` is what the organization knows about itself, so that its own
 * VAT id, IBAN and name are never taken for the supplier's. A PDF without a usable text layer gives no fields.
 */
export function readByRules(evidence: PdfTextEvidence, own: OwnIdentity = NO_IDENTITY, options: TextRulesOptions = {}): Prediction {
  const ctx = createContext(evidence.layout);
  if (ctx === null) return { fields: {} };
  const fields: Fields = {};

  const recognised = options.source === 'ocr';
  const reading = readKind(ctx);
  // a title that is both an invoice and a credit note: neither the kind nor the amounts are stated
  const note = taxNoteOf(ctx.text);
  // a parking ticket that shows no tax (ADR-0057): its word is what was bought
  const parking = note === null ? parkingWithoutTax(ctx.lines.map((line) => line.text)) : null;
  let amounts = reading.conflict ? null : readAmounts(ctx, note !== null, parking !== null);
  if ((recognised || parking !== null) && amounts === null && !reading.conflict) amounts = readOnlyAmount(ctx);
  const kind = reading.conflict ? undefined : finalKind(reading, amounts === null ? 'none' : amounts.printedNegative ? 'negative' : 'positive');
  setKind(kind, fields);
  setCreditWord(ctx, fields);
  if (note !== null) fields.taxNote = scored(note, recognised ? unprotected({ confidence: 1, reasons: ['grounded'] }) : { confidence: 1, reasons: ['grounded'] });
  if (parking !== null) {
    const spec: ConfidenceSpec = { confidence: RULE_CONFIDENCE.recognisedCap, reasons: ['grounded'] };
    fields.taxNote = scored('parking_without_tax' as const, recognised ? unprotected(spec) : spec);
    fields.subject = { value: parking };
  }
  // an invoice of a supplier outside the EU that shows no tax (ADR-0057); amounts that add up with a tax say the opposite
  const thirdCountry = note === null && parking === null && !reading.conflict && !(amounts?.rows.some((row) => row.tax !== 0) ?? false) && thirdCountryWithoutTax(ctx, own);
  if (thirdCountry) {
    const spec: ConfidenceSpec = { confidence: RULE_CONFIDENCE.recognisedCap, reasons: ['grounded'] };
    fields.taxNote = scored('third_country_without_tax' as const, recognised ? unprotected(spec) : spec);
  }
  readDates(ctx, fields, parking !== null);
  readNumbers(ctx, fields, { documentNumber: !recognised });
  const name = findSupplierName(ctx, own);
  readIdentifiers(ctx, own, name, fields);
  // every VAT id of a member state on such an invoice stands in the recipient's address: it is the buyer's, also when the own one is not known
  if (thirdCountry && fields.supplierVatId?.value != null && !FOREIGN_VAT_ID.test(fields.supplierVatId.value)) delete fields.supplierVatId;
  readCurrency(ctx, amounts?.gross, fields);
  if (amounts !== null) setAmounts(amounts, kind === 'credit_note', fields, recognised, thirdCountry);
  if (options.companyName !== false) readCompanyName(name, fields);
  if (recognised) {
    for (const key of UNPROTECTED_FIELDS) {
      const field = fields[key];
      if (field !== undefined) Object.assign(field, scored(field.value, unprotected({ confidence: field.confidence ?? 0, reasons: field.reasons ?? [] })));
    }
    recognisedReasons(fields);
  }
  return PredictionSchema.parse({ fields });
}

export interface TextRulesConfig extends TextRulesOptions {
  /** What the organization knows about itself. */
  readonly own?: OwnIdentity;
  /** Where PDFs are opened; default: pdfjs in this process. The server passes a child-process variant. */
  readonly pdf?: PdfProcessor;
}

/** The rules as an extractor: PDFs only; every other file, and a PDF that cannot be read, gives no statement. */
export function createTextRules(config: TextRulesConfig = {}): Extractor {
  const pdf = config.pdf ?? inProcessPdf;
  const own = config.own ?? NO_IDENTITY;
  const companyName = config.companyName !== false;
  return {
    id: 'text-rules',
    version: TEXT_RULES_VERSION,
    location: 'local',
    describe: () => ({ rulesVersion: TEXT_RULES_VERSION, companyName }),
    async extract(file: ExtractorInput): Promise<Prediction> {
      if (file.mimeType !== 'application/pdf') return { fields: {} };
      let evidence: PdfTextEvidence;
      try {
        evidence = await pdf.text(file.bytes);
      } catch {
        return { fields: {} };
      }
      return readByRules(evidence, own, { companyName, source: config.source ?? 'text_layer' });
    },
  };
}
