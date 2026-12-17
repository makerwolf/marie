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
import { readAmounts, type AmountReading } from './amounts.js';
import { createContext } from './context.js';
import { readDates } from './dates.js';
import { NO_IDENTITY, readCurrency, readIdentifiers, type OwnIdentity } from './identifiers.js';
import { finalKind, readKind, setKind } from './kind.js';
import { findSupplierName, readCompanyName } from './names.js';
import { readNumbers } from './numbers.js';
import { RULE_CONFIDENCE, scored, type ConfidenceSpec, type Fields } from './util.js';

export { vatIdsInText, type OwnIdentity } from './identifiers.js';

/** Changes with every change of what the rules read or how sure they are; stored with a run. */
export const TEXT_RULES_VERSION = 'text-rules-3';

export interface TextRulesOptions {
  /** Read the supplier's name from a company legal form (default true). A guess by nature: switchable so that it can be measured apart. */
  readonly companyName?: boolean;
}

const negate = (value: number): number => (value === 0 ? 0 : -value);

/** The amounts, with the sign of the document: printed, or by MARIE's convention for a credit note (negative). */
function setAmounts(reading: AmountReading, creditNote: boolean, fields: Fields): void {
  const inferred = creditNote && !reading.printedNegative;
  const negative = creditNote || reading.printedNegative;
  const sign = (value: number): number => (negative ? negate(value) : value);
  const spec: ConfidenceSpec = reading.kind === 'adds_up' ? RULE_CONFIDENCE.amountsAdd : reading.kind === 'zero_rate' ? RULE_CONFIDENCE.zeroRate : RULE_CONFIDENCE.loneTotal;
  const { confidence, reasons } = inferred
    ? { confidence: Math.min(spec.confidence, RULE_CONFIDENCE.signInferredCap), reasons: [...spec.reasons, 'sign_inferred'] }
    : spec;
  const mark = <T>(value: T): { value: T; confidence: number; reasons: string[] } => scored(value, { confidence, reasons });

  fields.gross = mark(sign(reading.gross));
  if (reading.rows.length === 0) return;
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

  const reading = readKind(ctx);
  // a title that is both an invoice and a credit note: neither the kind nor the amounts are stated
  const note = taxNoteOf(ctx.text);
  const amounts = reading.conflict ? null : readAmounts(ctx, note !== null);
  const kind = reading.conflict ? undefined : finalKind(reading, amounts === null ? 'none' : amounts.printedNegative ? 'negative' : 'positive');
  setKind(kind, fields);
  if (note !== null) fields.taxNote = { value: note, confidence: 1, reasons: ['grounded'] };
  readDates(ctx, fields);
  readNumbers(ctx, fields);
  const name = findSupplierName(ctx, own);
  readIdentifiers(ctx, own, name, fields);
  readCurrency(ctx, amounts?.gross, fields);
  if (amounts !== null) setAmounts(amounts, kind === 'credit_note', fields);
  if (options.companyName !== false) readCompanyName(name, fields);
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
      return readByRules(evidence, own, { companyName });
    },
  };
}
