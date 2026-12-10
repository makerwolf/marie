/**
 * Decisions of a person about the documents that fall out (ADR-0024, section 5), as input of the plan, like a mapping: the same
 * export, the same mappings and the same decisions give the same plan. Called after the mappings. Pure.
 */
import { canBePlannedByDecision, directionOfCandidate, incomeTaxCodesOf, lineKeyOf, reinterpretZeroRated, type OpenYearCountry } from './account-mapping.js';
import { REVIEW_REASONS, exceptionKey, type DecisionChoice, type ImportDecision, type PlanException } from './exceptions.js';
import type { ImportPlan, OpenCandidate, OpenInvoiceYearPlan, PlannedDraftVoucher, PlannedOpenReceipt } from './plan.js';
import { planSettlements } from './settlements.js';
import { Problems } from './reasons.js';

export interface AppliedDecisions {
  readonly plan: ImportPlan;
  /** Decisions for a document that is on the list with another reason, or that does not offer the choice (or whose receipt cannot be planned): ignored. */
  readonly stale: number;
  /** Decisions for a document that is not on the list at all: ignored. */
  readonly unknown: number;
}

/**
 * The voucher as the receipt of an unpaid voucher would be planned, without any payment: the same checks as the account mapping
 * makes for it (its year and its date inside what the country knows, a target for every combination of its lines). `null`: it cannot be.
 */
function receiptByDecision(plan: ImportPlan, candidate: OpenCandidate, country: OpenYearCountry): PlannedOpenReceipt | null {
  if (!canBePlannedByDecision(plan, candidate, country)) return null;
  const lines = [];
  for (const line of candidate.candidateLines) {
    const target = plan.accountTargets[lineKeyOf(candidate, line)];
    if (target === undefined && !line.asset) return null;
    lines.push({ description: line.description, categoryKey: target?.category ?? null, taxCodeKey: target?.taxCodeKey ?? null, net: line.net, tax: line.tax, rateBp: line.rateBp, ...(line.asset && { asset: true }) });
  }
  const direction = directionOfCandidate(candidate) === 'income';
  // a revenue voucher whose lines are all the refund of an expense is a credit note of a supplier; a mix of refund and income lines cannot be planned
  const refundKeys = new Set(plan.accountRefunds ?? []);
  const refundLines = direction ? candidate.candidateLines.filter((line) => refundKeys.has(lineKeyOf(candidate, line))).length : 0;
  if (refundLines > 0 && refundLines !== candidate.candidateLines.length) return null;
  const refund = refundLines > 0;
  const income = direction && !refund;
  const codes = ((): ReturnType<OpenYearCountry['taxCodes']> => {
    try {
      return income ? incomeTaxCodesOf(country, candidate.issueDate) : country.taxCodes(candidate.issueDate);
    } catch {
      return [];
    }
  })();
  // a voucher in a foreign currency keeps the amounts of its document (ADR-0041)
  const foreign = candidate.foreign;
  const reinterpreted =
    foreign !== null
      ? { lines: lines.map((line, index) => ({ ...line, net: (foreign.lines[index] as { net: number }).net, tax: (foreign.lines[index] as { tax: number }).tax })), netTotal: foreign.netTotal, taxTotal: foreign.taxTotal, changed: false }
      : income
        ? { lines, netTotal: candidate.netTotal, taxTotal: candidate.taxTotal, changed: false }
        : reinterpretZeroRated(lines, { netTotal: candidate.netTotal, taxTotal: candidate.taxTotal }, (key) => codes.find((code) => code.key === key));
  return {
    ...(income && { direction: 'income' as const }),
    sourceId: candidate.sourceId,
    kind: refund ? 'credit_note' : candidate.kind,
    supplierName: candidate.supplierName,
    supplierVatId: candidate.supplierVatId,
    documentNumber: candidate.documentNumber,
    issueDate: candidate.issueDate,
    dueDate: candidate.dueDate,
    currency: candidate.currency,
    netTotal: reinterpreted.netTotal,
    taxTotal: reinterpreted.taxTotal,
    grossTotal: foreign === null ? candidate.grossTotal : foreign.grossTotal,
    iban: candidate.iban,
    state: 'unpaid',
    planYear: candidate.planYear,
    lines: reinterpreted.lines,
    fileName: candidate.fileName,
    // no payment is imported for it: the document's own date is what its file's retention relates to
    relatesTo: candidate.issueDate,
    payments: [],
    byDecision: true,
    ...(candidate.assetPositions > 0 && { hasAsset: true }),
    ...(reinterpreted.changed && { zeroRateReinterpreted: true }),
  };
}

/**
 * The plan with the decisions applied. A decision counts only when a document with the same key and the same reason is on the list
 * and offers the choice; any other is ignored and counted (`stale`: the document is there with another reason or without that choice,
 * `unknown`: no such document). `leave_out` only marks the document as decided. `as_receipt_for_review` plans the voucher as a receipt in review,
 * flagged `open_receipt_by_decision`, never booked, with no payments, by one of two ways:
 * - strict: a voucher held for its payment (`REVIEW_REASONS`) whose lines all have a target in an applied account mapping comes in as the receipt of an
 *   unpaid voucher, with those categories and tax codes (`receiptByDecision`);
 * - lenient: every other voucher that offers the choice, and every issued invoice that does (as an income receipt, flagged `open_invoice_by_decision`), comes in as the receipt the plan holds for it (`plan.reviewFallbacks`, read as a draft voucher is,
 *   ADR-0042), applied by the drafts runner: whatever the export holds, no booking, no target asked of the mapping.
 * A decision is stale only when neither exists. The document stays on the list with its decision.
 */
export function applyDecisions(plan: ImportPlan, decisions: readonly ImportDecision[], country: OpenYearCountry): AppliedDecisions {
  const listed = new Map(plan.exceptions.map((exception) => [exceptionKey(exception.sourceKind, exception.sourceId), exception]));
  const candidates = new Map(plan.openCandidates.map((candidate) => [candidate.sourceId, candidate]));
  // by `<kind>:<id>`: a voucher and an invoice of the old system may share an id
  const fallbackKey = (fallback: PlannedDraftVoucher): string => exceptionKey(fallback.fromInvoice === true ? 'invoice' : 'voucher', fallback.sourceId);
  const fallbacks = new Map(plan.reviewFallbacks.map((fallback) => [fallbackKey(fallback), fallback]));
  const taken = new Map<string, DecisionChoice>();
  const made = new Map<string, PlannedOpenReceipt>();
  const lenient = new Map<string, PlannedDraftVoucher>();
  let stale = 0;
  let unknown = 0;
  for (const decision of decisions) {
    const key = exceptionKey(decision.sourceKind, decision.sourceId);
    const exception = listed.get(key);
    if (exception === undefined) {
      unknown += 1;
      continue;
    }
    if (exception.reason !== decision.reason || !exception.choices.includes(decision.choice)) {
      stale += 1;
      continue;
    }
    if (decision.choice === 'as_receipt_for_review') {
      const candidate = decision.sourceKind === 'voucher' ? candidates.get(decision.sourceId) : undefined;
      const receipt = candidate === undefined || !REVIEW_REASONS.has(exception.reason) ? null : receiptByDecision(plan, candidate, country);
      const fallback = fallbacks.get(key);
      if (receipt !== null) made.set(key, receipt);
      else if (fallback !== undefined) lenient.set(key, fallback);
      else {
        stale += 1;
        continue;
      }
    }
    taken.set(key, decision.choice);
  }

  const exceptions: PlanException[] = plan.exceptions.map((exception) => {
    const choice = taken.get(exceptionKey(exception.sourceKind, exception.sourceId));
    return choice === undefined ? exception : { ...exception, decision: choice };
  });
  if (made.size === 0 && lenient.size === 0) return { plan: { ...plan, exceptions }, stale, unknown };

  // the receipts of the decisions, in the order of the candidates, next to the planned ones
  const problems = new Problems();
  problems.merge(plan.problems);
  const years = new Map(plan.openYearPlans.map((year) => [year.year, { ...year, notPlanned: { ...year.notPlanned } as Record<string, number> }]));
  const byId = new Map(plan.openReceipts.map((receipt) => [receipt.sourceId, receipt]));
  for (const [key, receipt] of made) {
    if (byId.has(receipt.sourceId)) continue; // applied before: nothing is added twice
    byId.set(receipt.sourceId, receipt);
    const candidate = candidates.get(receipt.sourceId) as OpenCandidate;
    problems.add('open_receipt_by_decision', 'voucher');
    if (candidate.fileProblem !== null) problems.add(candidate.fileProblem, 'file');
    if (candidate.truncated) problems.add('field_truncated', 'voucher');
    problems.add('position_asset_open_year', 'position', candidate.assetPositions);
    const year = years.get(receipt.planYear);
    const reason = (listed.get(key) as PlanException).reason;
    if (year !== undefined) {
      year.unpaid += 1;
      const left = (year.notPlanned[reason] ?? 0) - 1;
      if (left > 0) year.notPlanned[reason] = left;
      else delete year.notPlanned[reason];
    }
  }
  const drafts = new Map(plan.draftVouchers.map((draft) => [fallbackKey(draft), draft]));
  const invoiceCandidates = new Map(plan.openInvoiceCandidates.map((candidate) => [candidate.sourceId, candidate]));
  const invoiceYears = new Map<number, OpenInvoiceYearPlan>(plan.openInvoiceYearPlans.map((year) => [year.year, { ...year, notPlanned: { ...year.notPlanned } as Record<string, number> }]));
  for (const [key, fallback] of lenient) {
    if (drafts.has(key)) continue; // applied before: nothing is added twice
    drafts.set(key, fallback);
    const reason = (listed.get(key) as PlanException).reason;
    // a candidate of an open year was counted as not planned for its reason: it is planned now (not as an unpaid receipt of the open years, the runner of drafts makes it)
    const notPlanned = (counts: Record<string, number> | undefined): void => {
      if (counts === undefined || (counts[reason] ?? 0) <= 0) return;
      const left = (counts[reason] as number) - 1;
      if (left > 0) counts[reason] = left;
      else delete counts[reason];
    };
    if (fallback.fromInvoice === true) {
      problems.add('open_invoice_by_decision', 'invoice');
      const candidate = invoiceCandidates.get(fallback.sourceId);
      notPlanned(candidate === undefined ? undefined : (invoiceYears.get(candidate.planYear)?.notPlanned as Record<string, number> | undefined));
    } else {
      problems.add('open_receipt_by_decision', 'voucher');
      const candidate = candidates.get(fallback.sourceId);
      notPlanned(candidate === undefined ? undefined : (years.get(candidate.planYear)?.notPlanned as Record<string, number> | undefined));
    }
  }
  const openReceipts = plan.openCandidates.map((candidate) => byId.get(candidate.sourceId)).filter((receipt): receipt is PlannedOpenReceipt => receipt !== undefined);
  return {
    plan: planSettlements({ ...plan, exceptions, openReceipts, draftVouchers: [...drafts.values()], openYearPlans: plan.openYearPlans.map((year) => years.get(year.year) ?? year), openInvoiceYearPlans: plan.openInvoiceYearPlans.map((year) => invoiceYears.get(year.year) ?? year), problems: problems.list() }),
    stale,
    unknown,
  };
}
