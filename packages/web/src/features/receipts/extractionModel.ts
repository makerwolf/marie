/**
 * What the review page says about the values a local model proposed (ADR-0030, section 7). Pure functions over the output of
 * `receipt.get`: which mark a field carries, which reason is worth a sentence, how many fields ask for a look. The number
 * (the rule value) is never shown; the server decided the level.
 */
import type { ReceiptDetail } from './receiptModel';

type Extraction = NonNullable<ReceiptDetail['extraction']>;
/** A run that stores proposed values per field: of a local model, or of the rules that read the text layer of a PDF (ADR-0060). Both carry the same fields. */
export type ModelRun = Extract<Extraction, { method: 'model' | 'rules' }>;
export type ModelField = ModelRun['fields'][number];
export type FieldName = ModelField['name'];
export type FieldLevel = ModelField['level'];

/**
 * The reasons that can lower a value, the most telling first. Only the first one found is said on the page. The codes that only
 * confirm (`grounded`, `ocr_grounded`, `role_confirmed`, `only_on_document`, `largest_amount`, `arithmetic_ok`, `format_ok`, `kind_keyword`) and those of absent values (`value_absent`,
 * `absent_hinted`, `absent_no_hint`, `required_missing`: such a field has no value to mark) are not here.
 */
export const LOWERING_REASONS = [
  'readers_differ',
  'no_tax_shown',
  'derived_from_totals',
  'net_adjusted_to_gross',
  'kind_sign_mismatch',
  'arithmetic_failed',
  'format_invalid',
  'date_order_broken',
  'not_grounded',
  'role_conflict',
  'shared_occurrence',
  'role_ambiguous',
  'name_by_search',
  'tax_summary_expected',
  'no_tax_summary',
  'kind_no_keyword',
  'kind_word_in_text',
  'role_unknown',
  'label_generic',
  'ocr_not_found',
  'role_not_checked',
  'sign_inferred',
  'recognised_once',
  'no_text_layer',
  'matched_text_layer',
] as const;
export type LoweringReason = (typeof LOWERING_REASONS)[number];

/** The sentence of a field says why it is not quiet: its first lowering reason in the fixed order; none for a quiet field. */
export function tellingReason(field: Pick<ModelField, 'level' | 'reasons'>, options: { noTextLayerSaidOnce: boolean }): LoweringReason | 'name_by_vat_id' | 'unconfirmed' | undefined {
  // The rules that read the text and the model read different things (ADR-0060 slice 3): this is the most telling thing about the field, also for a name from the books.
  if (field.reasons.includes('readers_differ')) return 'readers_differ';
  // A name taken from the books is not "found in the document", also when it is quiet: the sentence says where it comes from (ADR-0060 section 5).
  if (field.reasons.includes('name_by_vat_id')) return 'name_by_vat_id';
  // An identifier the model misread by one similar character and MARIE took from the text of the PDF: said also when it is quiet.
  if (field.reasons.includes('matched_text_layer')) return 'matched_text_layer';
  if (field.level === 'supported') return undefined;
  for (const reason of LOWERING_REASONS) {
    if (reason === 'no_text_layer' && options.noTextLayerSaidOnce) continue;
    if (field.reasons.includes(reason)) return reason;
  }
  // `check` without any known reason (no rule value, or only reasons of this list's complement): say that nothing confirmed it.
  return options.noTextLayerSaidOnce && field.reasons.includes('no_text_layer') ? undefined : 'unconfirmed';
}

/** The rules that read the text layer took part in this run (ADR-0060 slice 3): one of their three reasons stands on some field. */
export function readTogetherWithRules(run: ModelRun): boolean {
  return run.fields.some((field) => field.reasons.includes('readers_agree') || field.reasons.includes('readers_differ') || field.reasons.includes('read_by_rules'));
}

/**
 * The values come from text that the server's recognition read from a scan or photo (ADR-0060 slice 4): one field says `ocr_grounded` or `recognised_once`
 * (`ocr_not_found` is a model value checked against such text and stays out: it does not say where a value was read).
 */
export function readFromRecognisedText(run: ModelRun): boolean {
  return run.fields.some((field) => isRecognised(field));
}

const isRecognised = (field: Pick<ModelField, 'reasons'>): boolean => field.reasons.includes('ocr_grounded') || field.reasons.includes('recognised_once');

/** The code of the model's failure when this is a run of the rules that was stored instead of it (ADR-0060 slice 3); undefined for a run of the rules alone. */
export function modelFailureOf(run: Extract<Extraction, { method: 'rules' }>): string | undefined {
  return run.problems.find((problem) => MODEL_FAILURE_CODES.has(problem.code))?.code;
}

const MODEL_FAILURE_CODES: ReadonlySet<string> = new Set(['provider_unreachable', 'timeout', 'provider_refused', 'provider_error', 'invalid_output', 'file_unreadable', 'extraction_error']);

/** Every proposed value comes from a document without a text layer: the note says so once and the fields do not repeat it. */
export function allWithoutTextLayer(run: ModelRun): boolean {
  return run.fields.length > 0 && run.fields.every((field) => field.reasons.includes('no_text_layer'));
}

/** The document is a scan or photo whose text the server's own text recognition read (ADR-0059): the note says where the cross-check came from. */
export function checkedByTextRecognition(run: ModelRun): boolean {
  return run.fields.some((field) => field.reasons.includes('ocr_grounded') || field.reasons.includes('ocr_not_found'));
}

/** Two readers differ: for the name and the kind the value entered need not be the one from the text, so they have sentences of their own. */
function differingReason(field: Pick<ModelField, 'name' | 'reasons'>): 'readers_differ' | 'readers_differ_scan' | 'readers_differ_name' | 'readers_differ_kind' {
  if (field.name === 'supplierName') return 'readers_differ_name';
  if (field.name === 'kind') return 'readers_differ_kind';
  // "the value from the text of the PDF" is not true for a photo
  return isRecognised(field) ? 'readers_differ_scan' : 'readers_differ';
}

export interface FieldMarkInfo {
  readonly level: FieldLevel;
  readonly reason: LoweringReason | 'readers_differ_scan' | 'readers_differ_name' | 'readers_differ_kind' | 'name_by_vat_id' | 'unconfirmed' | undefined;
  /**
   * Where a proposal for a line comes from (ADR-0057 section 6): `content` (the category from what the document says was bought) and
   * `category` (the tax code from the default of the category). `books`: the supplier's name was taken from the contacts or earlier receipts of the
   * organization, not found in the document (ADR-0060 section 5). Absent for a value read from the document.
   */
  readonly source?: 'content' | 'category' | 'document' | 'noTax' | 'foreign' | 'books' | undefined;
  /** How many lines carry this mark (the two line fields have one mark per line, and each counts). Absent: one. */
  readonly lines?: number | undefined;
}

/** The three totals of a document are one thing to look at, drawn once: at the totals area. */
const TOTAL_FIELDS = ['netTotal', 'taxTotal', 'grossTotal'] as const;
type TotalField = (typeof TOTAL_FIELDS)[number];
const isTotalField = (name: FieldName): name is TotalField => (TOTAL_FIELDS as readonly FieldName[]).includes(name);

export interface TotalsMarkInfo extends FieldMarkInfo {
  /** The reasons of all totals that ask for a look, the worst first, each once. */
  readonly reasons: readonly NonNullable<FieldMarkInfo['reason']>[];
}

export type MarkName = Exclude<FieldName, TotalField> | 'totals';

export type Marks = Partial<Record<Exclude<FieldName, TotalField>, FieldMarkInfo>> & { totals?: TotalsMarkInfo };

/** The two fields of a run that are proposed per line. */
const LINE_FIELDS = ['lineCategories', 'lineTaxCodes'] as const;
const isLineField = (name: FieldName): name is (typeof LINE_FIELDS)[number] => name === 'lineCategories' || name === 'lineTaxCodes';

/** What the page knows about its lines that the run cannot: whether the person changed a line's category or code, and what the supplier history proposes. */
export interface LineState {
  /** The form still holds, for the line at this stored position (from 1), what the receipt holds. */
  readonly untouched: (position: number, field: 'lineCategories' | 'lineTaxCodes') => boolean;
  /** The supplier history proposes this very category for the line (`receipt.line_proposals`): its quiet mark stands instead of the content mark. */
  readonly historyAgrees: (position: number) => boolean;
}

const UNTOUCHED: LineState = { untouched: () => true, historyAgrees: () => false };

/** The marks of one line: of its category and of its tax code. `history` is the quiet mark of the supplier history. */
export interface LineMark {
  readonly account?: 'content' | 'history' | undefined;
  readonly code?: 'category' | 'history' | 'document' | 'noTax' | 'foreign' | undefined;
}

/**
 * The marks of the lines by stored position. A category from the content is marked "content" while the line holds it, and "history" instead
 * when the history proposes the same category. The tax code with it says where it came from: the history (quiet) or the category's default;
 * it is marked only while the line still holds the category that was proposed with it. A code from a note on the document ("document") stands by
 * itself: also without any category and after the person chose one, until the code changes. The one source of what the page draws and the note counts.
 */
export function lineMarksOf(extraction: Extraction | null, state: LineState = UNTOUCHED): ReadonlyMap<number, LineMark> {
  const result = new Map<number, LineMark>();
  if (extraction === null || extraction.method === 'structured' || extraction.outcome !== 'applied') return result;
  const categories = extraction.fields.find((field) => field.name === 'lineCategories');
  const codes = extraction.fields.find((field) => field.name === 'lineTaxCodes');
  const held = new Set<number>();
  for (const entry of categories?.held ?? []) {
    if (!state.untouched(entry.position, 'lineCategories')) continue;
    held.add(entry.position);
    result.set(entry.position, { account: entry.reason === 'from_history' || state.historyAgrees(entry.position) ? 'history' : 'content' });
  }
  for (const entry of codes?.held ?? []) {
    if (!state.untouched(entry.position, 'lineTaxCodes')) continue;
    const own = entry.reason === 'from_document_note' ? 'document' : entry.reason === 'no_tax_shown' ? 'noTax' : entry.reason === 'from_foreign_supplier' ? 'foreign' : undefined;
    if (own !== undefined) {
      result.set(entry.position, { ...result.get(entry.position), code: own });
      continue;
    }
    if (!held.has(entry.position)) continue;
    result.set(entry.position, { ...result.get(entry.position), code: entry.reason === 'from_history' ? 'history' : 'category' });
  }
  return result;
}

/** The positions of lines whose category the history proposes too: the stored category equals the proposed one. */
export function historyAgreementOf(
  lines: readonly { readonly position: number; readonly accountId: string | null }[],
  proposals: { readonly lines: readonly { readonly position: number; readonly accountId: string | null }[] } | undefined,
): ReadonlySet<number> {
  const agreed = new Set<number>();
  for (const proposal of proposals?.lines ?? []) {
    if (proposal.accountId !== null && lines.some((line) => line.position === proposal.position && line.accountId === proposal.accountId)) agreed.add(proposal.position);
  }
  return agreed;
}

/** One mark for the totals the run proposed and the receipt still holds: the worst level of them, with the reasons of those to look at. */
function totalsMarkOf(run: ModelRun, noTextLayerSaidOnce: boolean): TotalsMarkInfo {
  const rank: Record<FieldLevel, number> = { doubt: 0, check: 1, supported: 2 };
  const totals = run.fields.filter((field) => isTotalField(field.name) && field.unchanged).sort((a, b) => rank[a.level] - rank[b.level]);
  const reasons = totals.flatMap((field) => {
    if (field.level === 'supported') return [];
    const telling = tellingReason(field, { noTextLayerSaidOnce });
    return telling === undefined ? [] : [telling === 'readers_differ' ? differingReason(field) : telling];
  });
  return { level: totals[0]?.level ?? 'supported', reason: reasons[0], reasons: [...new Set(reasons)] };
}

/**
 * The marks of a receipt: one per proposed field that the server still reports as `unchanged` and that `untouched` says the person
 * has not changed in the form (the mark comes back when they restore the text). A run that was not applied has no marks.
 */
export function marksOf(extraction: Extraction | null, untouched: (name: FieldName) => boolean, lineState: LineState = UNTOUCHED): Marks {
  if (extraction === null || extraction.method === 'structured' || extraction.outcome !== 'applied') return {};
  const noTextLayerSaidOnce = allWithoutTextLayer(extraction);
  const marks: Marks = {};
  for (const field of extraction.fields) {
    if (isLineField(field.name)) continue; // per line, below
    if (!field.unchanged || !untouched(field.name)) continue;
    if (isTotalField(field.name)) {
      marks.totals ??= totalsMarkOf(extraction, noTextLayerSaidOnce);
      continue;
    }
    const fromBooks = field.reasons.includes('name_by_vat_id') || field.reasons.includes('name_by_search');
    const telling = tellingReason(field, { noTextLayerSaidOnce });
    marks[field.name] = { level: field.level, reason: telling === 'readers_differ' ? differingReason(field) : telling, ...(fromBooks && { source: 'books' as const }) };
  }
  // The two line fields: a mark per line that still holds the proposal and for which no quiet history mark stands. Each such mark is one field to look at.
  const lineMarks = [...lineMarksOf(extraction, lineState).values()];
  const content = lineMarks.filter((mark) => mark.account === 'content').length;
  const category = lineMarks.filter((mark) => mark.code === 'category').length;
  if (content > 0) marks.lineCategories = { level: 'check', reason: undefined, source: 'content', lines: content };
  const document = lineMarks.filter((mark) => mark.code === 'document').length;
  const noTax = lineMarks.filter((mark) => mark.code === 'noTax').length;
  const foreign = lineMarks.filter((mark) => mark.code === 'foreign').length;
  if (category + document + noTax + foreign > 0) {
    marks.lineTaxCodes = { level: 'check', reason: undefined, source: category > 0 ? 'category' : document > 0 ? 'document' : noTax > 0 ? 'noTax' : 'foreign', lines: category + document + noTax + foreign };
  }
  return marks;
}

/** How many of the marks ask for a look (`check`, `doubt`); `supported` is quiet. A field with a mark on two inputs (`servicePeriod`) counts once. */
export function marksToLookAt(marks: Marks): number {
  return Object.values(marks)
    .filter((mark) => mark.level !== 'supported')
    .reduce((sum, mark) => sum + (mark.lines ?? 1), 0);
}

/**
 * The fields of a run that still hold the proposed value and ask for a look. The note stands outside the form and cannot know what the
 * person typed since, so it counts the marks the page draws for a receipt nobody has edited: the same `marksOf`, never a count of its own.
 */
export function fieldsToLookAt(run: ModelRun, lineState?: LineState): number {
  return marksToLookAt(marksOf(run, () => true, lineState));
}

/** The same marks as `fieldsToLookAt`, by name: what the note lists under "Mehr dazu" (a line field with its number of lines). */
export function fieldsToLookAtByName(run: ModelRun, lineState?: LineState): { name: MarkName; lines: number }[] {
  return Object.entries(marksOf(run, () => true, lineState))
    .filter(([, mark]) => mark !== undefined && mark.level !== 'supported')
    .map(([name, mark]) => ({ name: name as MarkName, lines: mark?.lines ?? 1 }));
}

export type StatedTotals = { readonly net?: number; readonly tax?: number; readonly gross?: number };

type Totalled = Pick<ReceiptDetail, 'extraction' | 'netTotal' | 'taxTotal' | 'grossTotal'>;

/**
 * The totals the document states (ADR-0057 section 1), as far as a run read them and the receipt still holds them. For a model or rules run:
 * each total that is among its proposed fields and still unchanged. For a structured e-invoice: every total the receipt holds, also one that
 * equals the lines (the file states it). Null: nothing is known.
 */
export function statedTotalsOf(receipt: Totalled): StatedTotals | null {
  const run = receipt.extraction;
  if (run === null || run === undefined || (run.method !== 'structured' && run.outcome !== 'applied')) return null;
  const held = { net: receipt.netTotal, tax: receipt.taxTotal, gross: receipt.grossTotal };
  const stated: { net?: number; tax?: number; gross?: number } = {};
  for (const key of ['net', 'tax', 'gross'] as const) {
    const value = held[key];
    if (value === null) continue;
    if (run.method === 'structured' || run.fields.some((field) => field.name === `${key}Total` && field.unchanged)) stated[key] = value;
  }
  return Object.keys(stated).length === 0 ? null : stated;
}

/** The model can read these files (the server's own list: PDF, JPEG, PNG). */
export const modelReadable = (mimeType: string | null | undefined): boolean => mimeType === 'application/pdf' || mimeType === 'image/jpeg' || mimeType === 'image/png';
