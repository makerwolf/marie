/**
 * Decisions of a person about the documents that fall out (ADR-0024, section 5), as input of the plan, like a mapping: the same
 * export, the same mappings and the same decisions give the same plan. Called after the mappings. Pure.
 */
import { canBePlannedByDecision, directionOfCandidate, incomeTaxCodesOf, lineKeyOf, reinterpretZeroRated, type OpenYearCountry } from './account-mapping.js';
import { exceptionKey, type DecisionChoice, type ImportDecision, type PlanException } from './exceptions.js';
import type { ImportPlan, OpenCandidate, PlannedOpenReceipt } from './plan.js';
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
 * `unknown`: no such document). `leave_out` only marks the document as decided. `as_receipt_for_review` plans the voucher as a receipt
 * of its year, as an unpaid voucher would be, with no payments, and flagged `open_receipt_by_decision`: it needs an applied account
 * mapping, and a voucher that the mapping or the country would not plan for another reason makes the decision stale. The document stays
 * on the list with its decision.
 */
export function applyDecisions(plan: ImportPlan, decisions: readonly ImportDecision[], country: OpenYearCountry): AppliedDecisions {
  const listed = new Map(plan.exceptions.map((exception) => [exceptionKey(exception.sourceKind, exception.sourceId), exception]));
  const candidates = new Map(plan.openCandidates.map((candidate) => [candidate.sourceId, candidate]));
  const taken = new Map<string, DecisionChoice>();
  const made = new Map<string, PlannedOpenReceipt>();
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
      const candidate = candidates.get(decision.sourceId);
      const receipt = candidate === undefined ? null : receiptByDecision(plan, candidate, country);
      if (receipt === null) {
        stale += 1;
        continue;
      }
      made.set(key, receipt);
    }
    taken.set(key, decision.choice);
  }

  const exceptions: PlanException[] = plan.exceptions.map((exception) => {
    const choice = taken.get(exceptionKey(exception.sourceKind, exception.sourceId));
    return choice === undefined ? exception : { ...exception, decision: choice };
  });
  if (made.size === 0) return { plan: { ...plan, exceptions }, stale, unknown };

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
  const openReceipts = plan.openCandidates.map((candidate) => byId.get(candidate.sourceId)).filter((receipt): receipt is PlannedOpenReceipt => receipt !== undefined);
  return {
    plan: planSettlements({ ...plan, exceptions, openReceipts, openYearPlans: plan.openYearPlans.map((year) => years.get(year.year) ?? year), problems: problems.list() }),
    stale,
    unknown,
  };
}
