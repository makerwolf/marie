/**
 * From what a model extractor predicted to the values of a receipt, and what the review page may say about each value
 * (ADR-0030, sections 4 and 6). Pure functions over plain shapes: the package knows no extractor, no HTTP and no file system;
 * the server passes a prediction in the shape below (`@marie/extraction` `Prediction` fits it).
 */
import type {
  ExtractionFieldName,
  NewReceiptLine,
  PaymentHints,
  ReceiptDetail,
  ReceiptDirection,
  ReceiptKind,
  ReceiptPatch,
  StoredExtractionField,
} from './repository.js';
import { documentLines, kindFitsDirection } from './repository.js';
import { proposeFromHistory, proposeTaxCode, type ProposalEnvironment, type SupplierHistoryReceipt, type TaxCodeSource } from './supplier-history.js';

/** A predicted value with an optional rule value in [0, 1] and the codes behind it. `value: null`: the document does not have it. */
export interface PredictedField<T> {
  readonly value: T | null;
  readonly confidence?: number | undefined;
  readonly reasons?: readonly string[] | undefined;
}

export interface PredictedTaxLine {
  readonly rateBp: number;
  readonly base: number;
  readonly tax: number;
  /** What was bought at this rate, as the document says it (ADR-0057 section 3). Document content. */
  readonly subject?: string | undefined;
}

/** The part of a prediction the receipts package needs. A field that is absent means "no statement". Amounts are minor units. */
export interface ModelPrediction {
  readonly fields: {
    readonly supplierName?: PredictedField<string> | undefined;
    readonly supplierVatId?: PredictedField<string> | undefined;
    readonly documentNumber?: PredictedField<string> | undefined;
    readonly issueDate?: PredictedField<string> | undefined;
    readonly serviceDate?: PredictedField<{ readonly from: string; readonly to: string }> | undefined;
    readonly dueDate?: PredictedField<string> | undefined;
    readonly currency?: PredictedField<string> | undefined;
    readonly net?: PredictedField<number> | undefined;
    readonly tax?: PredictedField<number> | undefined;
    readonly gross?: PredictedField<number> | undefined;
    readonly taxBreakdown?: PredictedField<readonly PredictedTaxLine[]> | undefined;
    readonly iban?: PredictedField<string> | undefined;
    readonly paymentReference?: PredictedField<string> | undefined;
    readonly documentKind?: PredictedField<ReceiptKind> | undefined;
    /** What was bought on the document as a whole; used for the line made from the totals. */
    readonly subject?: PredictedField<string> | undefined;
    /** A note of the text layer that says what kind of supply the document is (ADR-0057 "A tax note on the document"). */
    readonly taxNote?: PredictedField<DocumentNote> | undefined;
    /** The text names a credit note ("Gutschrift") somewhere: on an income receipt that is the kind `self_billing`, on an expense it says nothing. */
    readonly creditWord?: PredictedField<true> | undefined;
  };
}

/** What the text of the document says about its tax: an intra-Community supply, a parking ticket that shows no tax at all, or an invoice of a supplier outside the EU that shows none. */
export type DocumentNote = 'intra_community_supply' | 'parking_without_tax' | 'third_country_without_tax';

/** Where the tax code of a proposed line comes from: the history, the default of its category, a note printed on the document, the fact that a parking ticket shows no tax, or a supplier outside the EU that shows none. */
export type LineTaxCodeSource = TaxCodeSource | 'document_note' | 'no_tax_shown' | 'foreign_supplier';

/** The code a run proposes on the lines without tax for what the document says (resolved by the command from the country module). */
export interface DocumentNoteCode {
  readonly note: DocumentNote;
  readonly taxCodeKey: string;
  /** The earlier receipts of the supplier gave this code, not the note by itself. */
  readonly fromHistory?: boolean;
  /** The code for a line with this category, where it is another one than `taxCodeKey`: the sibling without input tax deduction (ADR-0070). */
  readonly codeFor?: (accountId: string | null) => string;
}

/** The longest description a line holds. */
const DESCRIPTION_MAX = 300;

/**
 * What the run assigned to the proposed lines (ADR-0057 section 3 and 5), and what is needed to check it again: the category of each proposed
 * line (null: none), the categories that may be used, the tax codes with their rates, and the earlier receipts of the supplier.
 */
export interface LineAssignment {
  /** One entry per proposed line, in order; shorter lists mean null for the rest. */
  readonly categories: readonly (string | null)[];
  readonly environment: ProposalEnvironment;
  readonly history: readonly SupplierHistoryReceipt[];
}

export interface ModelProblem {
  readonly code: string;
  readonly message: string;
}

export interface ModelProposal {
  readonly patch: ReceiptPatch;
  readonly lines: readonly NewReceiptLine[];
  /** The kind the receipt has after the proposal (the proposed one, else the one it had). */
  readonly kind: ReceiptKind;
  /** One entry per value that was proposed, as the receipt holds it afterwards; the values are document content. */
  readonly fields: readonly StoredExtractionField[];
  /** Problems this step adds to the run (`lines_no_breakdown`, `lines_breakdown_failed`, `nothing_found`). */
  readonly problems: readonly ModelProblem[];
  /** The subject of each proposed line, in order (null: the document did not say). Document content: for the assigning step, never stored by itself. */
  readonly subjects: readonly (string | null)[];
}

/** The texts of the problems a run can carry. Fixed text, never a quotation of the document or of an error of the provider. */
export const MODEL_PROBLEM_TEXTS = {
  /** Written by runs before 2026-12-13; a new run says which of the next two it was. */
  lines_not_taken: 'The tax breakdown is missing or its arithmetic did not pass; no lines were taken.',
  lines_no_breakdown: 'The model gave no tax breakdown, and the totals did not give a line either; no lines were taken.',
  lines_breakdown_failed: 'The model gave a tax breakdown, but its arithmetic did not pass; no lines were taken.',
  nothing_found: 'The model found no value on the document.',
  categories_not_assigned: 'The categories could not be proposed from what the document says was bought; the lines have none.',
  not_applied: 'The receipt was changed while the model was reading the document; its values were kept as a run and not applied.',
  provider_unreachable: 'The provider could not be reached.',
  timeout: 'The provider did not answer in time.',
  provider_refused: 'The configured model cannot be used: it is not installed locally, is a remote model, or has no vision capability.',
  provider_error: 'The provider answered with an error.',
  provider_auth: 'The provider did not accept the token. Store a valid token and check the provider again.',
  model_unavailable: 'The provider does not serve the configured model (any more). Choose another model and check the provider again.',
  provider_budget: 'The provider refused the request because the spending or token cap of the account is reached (or its rate limit, which the provider does not tell apart).',
  rate_limited: 'The provider refused the request because too many were sent; it asked to try again later.',
  request_too_large: 'The provider refused the request as too large.',
  invalid_output: 'The answer of the model could not be used.',
  file_unreadable: 'The stored file could not be read.',
  extraction_error: 'The extraction failed.',
} as const;
export type ModelProblemCode = keyof typeof MODEL_PROBLEM_TEXTS;
export const MODEL_FAILURE_CODES = ['provider_unreachable', 'timeout', 'provider_refused', 'provider_error', 'provider_auth', 'model_unavailable', 'provider_budget', 'rate_limited', 'request_too_large', 'invalid_output', 'file_unreadable', 'extraction_error'] as const satisfies readonly ModelProblemCode[];
export type ModelFailureCode = (typeof MODEL_FAILURE_CODES)[number];

export const problemOf = (code: ModelProblemCode): ModelProblem => ({ code, message: MODEL_PROBLEM_TEXTS[code] });

const cut = (value: string | null | undefined, max: number): string | undefined => {
  if (value === null || value === undefined) return undefined;
  const text = value.trim();
  return text === '' ? undefined : text.slice(0, max);
};

const rateText = (rateBp: number): string => `${Number((rateBp / 100).toFixed(2))} %`;

/**
 * One line from the totals when the tax breakdown gave none (ADR-0057 section 1). Needs net and gross, both read, with the same sign (after
 * the turning of a credit note) and a gross that is not smaller than the net in amount; the tax is their difference, and a tax total that
 * was read must equal it within one cent. Net without gross, gross without net, and a tax total that disagrees give no line: a stored line
 * holds net and tax, and with gross alone the tax would have to be invented (a rate is not read from a total). The description is the rate
 * only when the tax is a whole percent of the net within one cent; otherwise it stays empty.
 * A tax total that was read and differs from gross minus net by one cent (a till that rounded net and tax each up) is kept: the gross is what
 * was paid, so the net gives way (net = gross minus tax) and the reason `net_adjusted_to_gross` is added.
 */
function lineFromTotals(
  net: PredictedField<number> | undefined,
  tax: PredictedField<number> | undefined,
  gross: PredictedField<number> | undefined,
  turn: (value: number) => number,
): { net: number; tax: number; rateBp: number | null; confidence: number | null; reasons: string[] } | undefined {
  if (net?.value == null || gross?.value == null) return undefined;
  const n = turn(net.value) + 0;
  const g = turn(gross.value) + 0;
  if (n === 0 || g === 0 || Math.sign(n) !== Math.sign(g) || Math.abs(g) < Math.abs(n)) return undefined;
  let difference = g - n;
  let net0 = n;
  const extra: string[] = [];
  if (tax?.value != null) {
    const t = turn(tax.value) + 0;
    if (Math.abs(t - difference) > 1) return undefined;
    if (t !== difference) {
      difference = t;
      net0 = g - t;
      extra.push('net_adjusted_to_gross');
    }
  }
  const percent = Math.round((difference * 100) / net0);
  const rateBp = percent >= 0 && Math.abs(difference - Math.round((net0 * percent) / 100)) <= 1 ? percent * 100 : null;
  const used = [net, gross, ...(tax?.value != null ? [tax] : [])];
  const confidences = used.map((field) => field.confidence ?? null);
  const reasons = [...new Set(used.flatMap((field) => field.reasons ?? []))];
  return { net: net0 + 0, tax: difference + 0, rateBp, confidence: confidences.some((c) => c === null) ? null : Math.min(...(confidences as number[])), reasons: [...extra, ...reasons] };
}

/**
 * The amount of a parking ticket, or of an invoice from outside the EU, that shows no tax (ADR-0057 "A parking ticket without tax"): the gross is the whole cost, so the line has it
 * as its net and no tax. Nothing when a tax was read all the same (a model may see on a photo what the text recognition missed).
 */
function grossWithoutTax(f: ModelPrediction['fields'], turn: (value: number) => number): number | undefined {
  if ((f.taxNote?.value !== 'parking_without_tax' && f.taxNote?.value !== 'third_country_without_tax') || f.gross?.value == null || f.gross.value === 0) return undefined;
  if ((f.tax?.value ?? 0) !== 0 || (f.taxBreakdown?.value ?? []).some((row) => row.tax !== 0)) return undefined;
  if (f.net?.value != null && f.net.value !== f.gross.value) return undefined;
  return turn(f.gross.value) + 0;
}

/**
 * Values of a prediction as a proposal for a receipt in the inbox (ADR-0030 section 4). A value the extractor did not give is left out; a
 * value with a low confidence is still proposed. One line per row of the tax breakdown (basis and tax, no category, no tax code), only when
 * the extractor's own arithmetic check of the breakdown passed (`arithmetic_ok` among its reasons, no `arithmetic_failed`).
 * A credit note carries positive amounts, as `receipt.update` wants them: the extractor's negative amounts are turned.
 * A rounding cent between the printed amounts: when the lines of the breakdown miss the gross total that was read by at most one cent per
 * line, the gross (what was paid) and the printed tax stay and the net of the largest line gives way (`net_adjusted_to_gross`). The header
 * totals stay as printed. A larger gap changes nothing.
 */
export function proposeFromPrediction(
  prediction: ModelPrediction,
  currentKind: ReceiptKind,
  direction: ReceiptDirection = 'expense',
  assignment?: LineAssignment,
  noteCode?: DocumentNoteCode | null,
): ModelProposal {
  const f = prediction.fields;
  const fields: StoredExtractionField[] = [];
  const meta = (field: PredictedField<unknown> | undefined): { confidence: number | null; reasons: string[] } => ({
    confidence: field?.confidence ?? null,
    reasons: [...(field?.reasons ?? [])],
  });
  const add = (name: ExtractionFieldName, field: PredictedField<unknown> | undefined, value: unknown): void => {
    fields.push({ name, value, ...meta(field) });
  };

  // The direction of the receipt never changes by a run: a kind it does not offer becomes `other`.
  // A "Gutschrift" about money received is written by the customer or platform in place of an invoice: self-billing (ADR-0045 section 4), whether the reader took the
  // document for a credit note or its text only names one. A credit note by a word of the text (`kind_keyword`) without that word is a cancellation: no self-billing.
  const income = direction === 'income';
  const named = income && f.creditWord?.value === true;
  const creditNote = f.documentKind?.value === 'credit_note';
  const selfBilled = named || (income && creditNote && f.documentKind?.reasons?.includes('kind_keyword') !== true);
  const kindField: PredictedField<unknown> | undefined = named && !creditNote ? f.creditWord : f.documentKind;
  const proposed: ReceiptKind = selfBilled ? 'self_billing' : (f.documentKind?.value ?? currentKind);
  const kind: ReceiptKind = kindFitsDirection(direction, proposed) ? proposed : 'other';
  // The amounts of such a credit note are negative only by the convention for credit notes (`sign_inferred`), not as printed: they are turned back, as for a credit
  // note of an expense receipt (ADR-0060).
  const signInferred = [f.net, f.tax, f.gross, f.taxBreakdown].some((field) => field?.reasons?.includes('sign_inferred') === true);
  const turn = (value: number): number => ((kind === 'credit_note' || (income && creditNote && signInferred)) && value < 0 ? -value : value);
  const patch: { -readonly [K in keyof ReceiptPatch]: ReceiptPatch[K] } = {};

  if (kindField?.value != null) {
    patch.kind = kind;
    add('kind', kindField, kind);
  }
  const text = (name: ExtractionFieldName & ('supplierName' | 'supplierVatId' | 'documentNumber'), field: PredictedField<string> | undefined, max: number): void => {
    const value = cut(field?.value, max);
    if (value === undefined) return;
    patch[name] = value;
    add(name, field, value);
  };
  text('supplierName', f.supplierName, 300);
  text('supplierVatId', f.supplierVatId, 50);
  text('documentNumber', f.documentNumber, 100);

  if (f.issueDate?.value != null) {
    patch.issueDate = f.issueDate.value;
    add('issueDate', f.issueDate, f.issueDate.value);
  }
  if (f.serviceDate?.value != null) {
    patch.serviceDateFrom = f.serviceDate.value.from;
    patch.serviceDateTo = f.serviceDate.value.to;
    add('servicePeriod', f.serviceDate, { from: f.serviceDate.value.from, to: f.serviceDate.value.to });
  }
  if (f.dueDate?.value != null) {
    patch.dueDate = f.dueDate.value;
    add('dueDate', f.dueDate, f.dueDate.value);
  }
  if (f.currency?.value != null && /^[A-Z]{3}$/.test(f.currency.value)) {
    patch.currency = f.currency.value;
    add('currency', f.currency, f.currency.value);
  }
  const amount = (name: 'netTotal' | 'taxTotal' | 'grossTotal', field: PredictedField<number> | undefined): void => {
    if (field?.value == null) return;
    const value = turn(field.value) + 0; // + 0: never -0
    patch[name] = value;
    add(name, field, value);
  };
  amount('netTotal', f.net);
  amount('taxTotal', f.tax);
  amount('grossTotal', f.gross);

  const iban = cut(f.iban?.value, 34);
  const reference = cut(f.paymentReference?.value, 140);
  const hints: PaymentHints = { ...(iban !== undefined && { iban }), ...(reference !== undefined && { reference }) };
  if (Object.keys(hints).length > 0) patch.paymentHints = hints;
  if (iban !== undefined) add('iban', f.iban, iban);
  if (reference !== undefined) add('paymentReference', f.paymentReference, reference);

  const problems: ModelProblem[] = [];
  const lines: NewReceiptLine[] = [];
  const subjects: (string | null)[] = [];
  const breakdown = f.taxBreakdown;
  const rows = breakdown?.value ?? [];
  const reasons = breakdown?.reasons ?? [];
  const arithmeticPassed = reasons.includes('arithmetic_ok') && !reasons.includes('arithmetic_failed');
  if (breakdown !== undefined && rows.length > 0 && arithmeticPassed) {
    for (const row of rows) {
      if (row.base === 0) continue;
      const subject = cut(row.subject, DESCRIPTION_MAX) ?? null;
      subjects.push(subject);
      lines.push({ description: subject ?? rateText(row.rateBp), accountId: null, taxCodeKey: null, net: turn(row.base) + 0, tax: turn(row.tax) + 0, asset: null });
    }
  }
  if (lines.length > 0) {
    const lineRows = rows.filter((row) => row.base !== 0).map((row) => ({ rateBp: row.rateBp, net: turn(row.base) + 0, tax: turn(row.tax) + 0 }));
    const lineReasons = [...reasons];
    if (f.gross?.value != null) {
      const g = turn(f.gross.value) + 0;
      const gap = g - lines.reduce((sum, line) => sum + line.net + line.tax, 0);
      if (gap !== 0 && Math.abs(gap) <= lines.length && Math.sign(g) === Math.sign(lines.reduce((sum, line) => sum + line.net + line.tax, 0))) {
        let at = 0;
        lines.forEach((line, i) => {
          if (Math.abs(line.net) > Math.abs(lines[at]!.net)) at = i;
        });
        lines[at] = { ...lines[at]!, net: lines[at]!.net + gap };
        lineRows[at] = { ...lineRows[at]!, net: lineRows[at]!.net + gap };
        lineReasons.push('net_adjusted_to_gross');
      }
    }
    fields.push({ name: 'lines', value: lineRows, confidence: breakdown?.confidence ?? null, reasons: lineReasons });
  } else {
    const derived = lineFromTotals(f.net, f.tax, f.gross, turn);
    const untaxedGross = direction === 'expense' ? grossWithoutTax(f, turn) : undefined;
    if (derived !== undefined) {
      const subject = cut(f.subject?.value, DESCRIPTION_MAX) ?? null;
      subjects.push(subject);
      lines.push({ // A line needs a description (1 to 300 characters): a dash stands where no whole rate follows from the totals.
      description: subject ?? (derived.rateBp === null ? '–' : rateText(derived.rateBp)), accountId: null, taxCodeKey: null, net: derived.net, tax: derived.tax, asset: null });
      fields.push({
        name: 'lines',
        value: [{ rateBp: derived.rateBp, net: derived.net, tax: derived.tax }],
        confidence: derived.confidence,
        reasons: ['derived_from_totals', ...derived.reasons],
      });
    } else if (untaxedGross !== undefined) {
      const subject = cut(f.subject?.value, DESCRIPTION_MAX) ?? null;
      subjects.push(subject);
      lines.push({ description: subject ?? '–', accountId: null, taxCodeKey: null, net: untaxedGross, tax: 0, asset: null });
      fields.push({ name: 'lines', value: [{ rateBp: 0, net: untaxedGross, tax: 0 }], confidence: f.gross?.confidence ?? null, reasons: ['no_tax_shown', ...(f.gross?.reasons ?? [])].slice(0, 16) });
    } else {
      problems.push(problemOf(rows.length > 0 ? 'lines_breakdown_failed' : 'lines_no_breakdown'));
    }
  }
  if (assignment !== undefined) assignCategories(lines, assignment, fields);
  if (noteCode != null && direction === 'expense' && f.taxNote?.value === noteCode.note) applyDocumentNote(lines, noteCode, fields);
  if (fields.length === 0) problems.push(problemOf('nothing_found'));

  return { patch, lines, kind, fields, problems, subjects };
}

/** The content of the line subject of a prediction, for the assigning step: one entry per line the prediction proposes (null: no subject). */
export function lineSubjectsOf(prediction: ModelPrediction): (string | null)[] {
  return [...proposeFromPrediction(prediction, 'invoice').subjects];
}

/**
 * Category and tax code of the proposed lines from what the run assigned (ADR-0057 sections 3 and 5). Each category is checked again here
 * (`environment.categoryUsable`: active, of the receipt's direction): what does not hold is dropped, the line stays without. The tax code:
 * what earlier receipts of the supplier had with this category and rate when they agree, else the default code of the category when its rate
 * fits the line, else none; never at 0 %. Two fields record it: `lineCategories` and `lineTaxCodes`, a value per line position. Both are
 * `check` on the page, never quiet (a model chose the category, from words).
 */
function assignCategories(lines: NewReceiptLine[], assignment: LineAssignment, fields: StoredExtractionField[]): void {
  const categories: { position: number; accountId: string; source?: 'history' }[] = [];
  const codes: { position: number; taxCodeKey: string; source: LineTaxCodeSource }[] = [];
  // The history decides before the content, when it agrees (ADR-0057 "As built (2026-12-18, history before content)"): it needs no model.
  const fromHistory =
    assignment.history.length === 0
      ? []
      : proposeFromHistory(
          lines.map((line, index) => ({ position: index + 1, net: line.net, tax: line.tax })),
          assignment.history,
          assignment.environment,
        ).lines;
  lines.forEach((line, position) => {
    const historyId = fromHistory[position]?.accountId ?? null;
    const modelId = assignment.categories[position] ?? null;
    const byHistory = historyId !== null;
    const accountId = byHistory ? historyId : modelId;
    if (accountId === null || !assignment.environment.categoryUsable(accountId)) return;
    const code = proposeTaxCode({ position: position + 1, net: line.net, tax: line.tax }, accountId, assignment.history, assignment.environment);
    lines[position] = { ...line, accountId, taxCodeKey: code.taxCodeKey };
    // positions are the stored ones: from 1
    categories.push({ position: position + 1, accountId, ...(byHistory && { source: 'history' as const }) });
    if (code.taxCodeKey !== null && code.source !== null) codes.push({ position: position + 1, taxCodeKey: code.taxCodeKey, source: code.source });
  });
  if (categories.length === 0) return;
  const reasons = [...(categories.some((entry) => entry.source !== 'history') ? ['assigned_from_subject'] : []), ...(categories.some((entry) => entry.source === 'history') ? ['from_history'] : [])];
  fields.push({ name: 'lineCategories', value: categories, confidence: null, reasons });
  if (codes.length > 0) fields.push({ name: 'lineTaxCodes', value: codes, confidence: null, reasons: reasonsOfCodes(codes) });
}

const reasonOfSource = (source: unknown): string => (source === 'history' ? 'from_history' : source === 'document_note' ? 'from_document_note' : source === 'no_tax_shown' ? 'no_tax_shown' : source === 'foreign_supplier' ? 'from_foreign_supplier' : 'category_default');
const reasonsOfCodes = (codes: readonly { source: LineTaxCodeSource }[]): string[] => [...new Set(codes.map((code) => reasonOfSource(code.source)))];

/**
 * The tax code a note on the document gives (ADR-0057 "A tax note on the document"): on every proposed line without tax and with an amount, over what the
 * history or the category default proposed there. Lines with tax keep their rules. The amounts of the line stay as read. Recorded in `lineTaxCodes`
 * with the source `document_note` (`no_tax_shown` for a parking ticket, `foreign_supplier` or `history` for a supplier outside the EU); the field stands also when no category was assigned.
 */
function applyDocumentNote(lines: NewReceiptLine[], { note, taxCodeKey, fromHistory, codeFor }: DocumentNoteCode, fields: StoredExtractionField[]): void {
  const source: LineTaxCodeSource = fromHistory === true ? 'history' : note === 'parking_without_tax' ? 'no_tax_shown' : note === 'third_country_without_tax' ? 'foreign_supplier' : 'document_note';
  const noted: number[] = [];
  const keys = new Map<number, string>();
  lines.forEach((line, index) => {
    if (line.tax !== 0 || line.net === 0) return;
    const key = codeFor?.(line.accountId) ?? taxCodeKey;
    lines[index] = { ...line, taxCodeKey: key };
    noted.push(index + 1);
    keys.set(index + 1, key);
  });
  if (noted.length === 0) return;
  const at = fields.findIndex((field) => field.name === 'lineTaxCodes');
  const before = at >= 0 && Array.isArray(fields[at]?.value) ? (fields[at]?.value as { position: number; taxCodeKey: string; source: LineTaxCodeSource }[]) : [];
  const codes = [...before.filter((entry) => !noted.includes(entry.position)), ...noted.map((position) => ({ position, taxCodeKey: keys.get(position) as string, source }))].sort((a, b) => a.position - b.position);
  const field: StoredExtractionField = { name: 'lineTaxCodes', value: codes, confidence: null, reasons: reasonsOfCodes(codes) };
  if (at >= 0) fields[at] = field;
  else fields.push(field);
}

// --- what the page says about a value (section 6) ---

/** The reasons the merge of the two readings adds to a field (ADR-0060 slice 3, `@marie/extraction` `mergeReadings`): the rules took part in it. */
export const JOINT_RULES_REASONS: ReadonlySet<string> = new Set(['readers_agree', 'readers_differ', 'read_by_rules']);

export const FIELD_LEVELS = ['supported', 'check', 'doubt'] as const;
export type FieldLevel = (typeof FIELD_LEVELS)[number];

/** A rule value at or above this is `supported`. A constant of the decision, not calibrated; it drives wording only. */
export const SUPPORTED_AT = 0.9;
/** Under this a value is `doubt`, unless the role check alone is the reason. */
export const DOUBT_BELOW = 0.5;

const ROLE_REASONS: ReadonlySet<string> = new Set(['role_conflict', 'role_ambiguous', 'shared_occurrence']);
const OTHER_NEGATIVE_REASONS: ReadonlySet<string> = new Set(['not_grounded', 'arithmetic_failed', 'format_invalid', 'date_order_broken', 'kind_sign_mismatch', 'required_missing']);

/**
 * The level of a proposed value. `supported`: a rule value of 0.90 or more. `doubt`: under 0.50. Everything else, and a value without a
 * rule value, is `check`. One exception: a value that is low only because of the role check (`role_conflict`, `role_ambiguous`,
 * `shared_occurrence`) and has no other negative reason is `check`: the values that signal flagged agreed with the booking in 96 % of the
 * cases measured, and a mark that is wrong most of the time teaches people to ignore marks. A second one (2026-12-02): the kind of
 * document with its word found in the text (`kind_keyword`) and no negative reason is `supported`; the extractor gives that case 0.80, its
 * highest value for a kind, so the kind could never be quiet. A third (2026-12-17): a value on which the rules that read the text and the model differ
 * (`readers_differ`) is always `check`. The number is a rule value, not a probability.
 */
export function fieldLevel(confidence: number | null, reasons: readonly string[]): FieldLevel {
  if (confidence === null) return 'check';
  // The rules and the model read different things here (ADR-0060 slice 3): never quiet, and not a doubt either, one of the two is right and the person looks.
  if (reasons.includes('readers_differ')) return 'check';
  // A line that rests on a tax nobody found is never quiet: the text recognition may have missed it.
  if (reasons.includes('no_tax_shown') && confidence >= DOUBT_BELOW) return 'check';
  // A line made from the totals is a calculation, not a reading: never quiet, whatever the totals it rests on were worth.
  if (reasons.includes('derived_from_totals') && confidence >= SUPPORTED_AT) return 'check';
  const negative = reasons.some((reason) => OTHER_NEGATIVE_REASONS.has(reason));
  if (confidence >= SUPPORTED_AT) return negative ? 'check' : 'supported';
  if (confidence >= DOUBT_BELOW) return reasons.includes('kind_keyword') && !negative ? 'supported' : 'check';
  const roleOnly = reasons.some((reason) => ROLE_REASONS.has(reason)) && !negative;
  return roleOnly ? 'check' : 'doubt';
}

// --- does the receipt still hold the proposed value ---

const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  return keysA.length === keysB.length && keysA.every((key) => same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
};

/** What the receipt holds now for a field, in the shape the proposal stored it (lines: the amounts only). */
function currentValue(receipt: ReceiptDetail, name: ExtractionFieldName): unknown {
  switch (name) {
    case 'kind':
      return receipt.kind;
    case 'servicePeriod':
      return receipt.serviceDateFrom !== null && receipt.serviceDateTo !== null ? { from: receipt.serviceDateFrom, to: receipt.serviceDateTo } : null;
    case 'iban':
      return receipt.paymentHints.iban ?? null;
    case 'paymentReference':
      return receipt.paymentHints.reference ?? null;
    case 'lineCategories':
    case 'lineTaxCodes':
      return null; // compared per line, by `heldLinePositions`
    case 'lines':
      return documentLines(receipt.lines).map((line) => ({ net: line.net, tax: line.tax }));
    default:
      return receipt[name];
  }
}

/** The positions of the lines that still hold what a run proposed for `lineCategories` / `lineTaxCodes`, each with its reason code. */
export function heldLinePositions(receipt: ReceiptDetail, field: StoredExtractionField): { readonly position: number; readonly reason: string }[] {
  if ((field.name !== 'lineCategories' && field.name !== 'lineTaxCodes') || !Array.isArray(field.value)) return [];
  const held: { position: number; reason: string }[] = [];
  for (const entry of field.value as readonly { position?: unknown; accountId?: unknown; taxCodeKey?: unknown; source?: unknown }[]) {
    if (typeof entry.position !== 'number') continue;
    const line = receipt.lines.find((candidate) => candidate.position === entry.position);
    if (line === undefined) continue;
    if (field.name === 'lineCategories' && line.accountId === entry.accountId) held.push({ position: entry.position, reason: entry.source === 'history' ? 'from_history' : 'assigned_from_subject' });
    if (field.name === 'lineTaxCodes' && line.taxCodeKey === entry.taxCodeKey) held.push({ position: entry.position, reason: reasonOfSource(entry.source) });
  }
  return held;
}

/**
 * Whether the receipt still holds the value the run proposed for this field. For the two fields per line it is whether any line does
 * (`heldLinePositions` says which).
 */
export function fieldUnchanged(receipt: ReceiptDetail, field: StoredExtractionField): boolean {
  if (field.name === 'lineCategories' || field.name === 'lineTaxCodes') return heldLinePositions(receipt, field).length > 0;
  const proposed =
    field.name === 'lines' && Array.isArray(field.value)
      ? (field.value as readonly { net: number; tax: number }[]).map((row) => ({ net: row.net, tax: row.tax }))
      : field.value;
  return same(currentValue(receipt, field.name), proposed);
}

/** After one of these the model lane of an organization pauses (ADR-0063 point 5): nothing hammers a dead token, a gone model or a spent cap. */
export const PAUSING_FAILURE_CODES = ['provider_auth', 'model_unavailable', 'provider_budget'] as const satisfies readonly ModelFailureCode[];
export type PausingFailureCode = (typeof PAUSING_FAILURE_CODES)[number];
