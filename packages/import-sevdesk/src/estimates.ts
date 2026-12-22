/**
 * The estimates of the old system (docs/spikes/0017-import-sevdesk-notes.md, "Estimates"): the orders of type `AN` become ISSUED estimates of MARIE
 * (`estimate.import_issued`), whatever year they are dated in: an estimate has no booking, so closed and open years do not matter. Three steps:
 *
 *  - `scanEstimates` reads the export alone (no mapping, no country): every order that is not a draft, of type `AN` and dated before the cut-over
 *    becomes a candidate, with the reason it cannot be planned whatever the mapping says (`hold`). Drafts, other types and orders dated on or after the
 *    cut-over are only counted (info reasons).
 *  - `plannableEstimates` says which candidates can be planned (no hold, a number of their own, the cut-over inside what the country knows). The invoice
 *    mapping lists their combinations of tax type and rate next to the ones of the invoices; the tax codes of an estimate are checked on the cut-over date,
 *    not on the date of the estimate (old estimates lie before the range of the country).
 *  - `planEstimates` turns the candidates into planned estimates with the targets of the mapping.
 *
 * Counts, codes and year labels only: nothing of a record is put into a problem. Nothing here is a legal or tax statement.
 */
import { apportion, divideRounded } from '@marie/core';
import { sumAmounts, type Amounts } from './allocate.js';
import { answers, type OpenYearCountry } from './account-mapping.js';
import { invoiceCombinationKey } from './combination-key.js';
import { calendarDate, cleanText, compareIds, flag, idOf, parseBasisPoints, parseMinorUnits, scalarText } from './decimal.js';
import { addressBlockOf, buildInvoiceLines, clipText, multilineText, withPlannedNumbers, type InvoiceNumberFormat, type OpenInvoiceLine, type OpenInvoiceUnit } from './open-invoices.js';
import { titleOf } from './titles.js';
import type { InvoiceMapping } from './invoice-mapping.js';
import type { Problems, ReasonCode } from './reasons.js';
import { reconcileSums } from './sums-rounding.js';

type Row = Record<string, unknown>;

/** What MARIE knows an estimate as after the import. */
export type EstimateStatus = 'issued' | 'accepted' | 'declined';

/**
 * The status of an order (sevdesk OpenAPI, tag Order, read 2026-12-06): 100 draft, 200 delivered (sent), 300 rejected, 500 accepted, 750 partially calculated and
 * 1000 calculated (an accepted estimate that was turned into invoices, wholly or in part).
 */
const STATUS: Readonly<Record<string, EstimateStatus | 'draft'>> = { '100': 'draft', '200': 'issued', '300': 'declined', '500': 'accepted', '750': 'accepted', '1000': 'accepted' };

const asRow = (value: unknown): Row | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : null);

/** Why an estimate is not planned, whatever the mapping says, from the export alone. */
export type EstimateHold = Extract<
  ReasonCode,
  | 'estimate_status_unknown'
  | 'estimate_date_unusable'
  | 'estimate_number_missing'
  | 'estimate_without_positions'
  | 'estimate_positions_unusable'
  | 'estimate_sums_mismatch'
  | 'estimate_not_positive'
  | 'estimate_currency_unusable'
  | 'estimate_conflicting_rows'
>;

export interface EstimateCandidate {
  readonly sourceId: string;
  readonly number: string | null;
  /** `null`: the order has no usable date. */
  readonly date: string | null;
  /** The contact in the export (planned: found, with a usable name); `null`: none. */
  readonly contactSourceId: string | null;
  /** The address as printed, lines separated by `\n`. */
  readonly addressBlock: string | null;
  readonly headerText: string | null;
  readonly footerText: string | null;
  readonly title: string | null;
  readonly currency: string | null;
  /** What the old status becomes; `null`: not a status of the old system (hold `estimate_status_unknown`). */
  readonly status: EstimateStatus | null;
  readonly taxType: string;
  readonly taxSetId: string | null;
  readonly smallSettlement: boolean;
  /** Without the optional positions. */
  readonly lines: readonly OpenInvoiceLine[];
  /** After the discount on the whole order, when there is one. */
  readonly netTotal: number;
  readonly taxTotal: number;
  readonly grossTotal: number;
  /** The discount on the whole order (`sumDiscounts`), net, when it is not zero and the positions less it give the sums of the order (ADR-0037, point 8); `null`: none. */
  readonly discount: number | null;
  /** The sums of the order differ from its positions by a rounding cent: the lines carry the cent as the header has it (`reconcileSums`). */
  readonly roundingCent: boolean;
  /** Name of the PDF under `files/` (`order-<id>.pdf`), when the export has a usable one. */
  readonly fileName: string | null;
  /** The finding about its PDF, flagged if the estimate is planned. */
  readonly fileProblem: ReasonCode | null;
  readonly truncated: boolean;
  /** Positions whose quantity, price or discount do not give their net: flagged if the estimate is planned. */
  readonly detailsDiffer: number;
  /** Positions whose text held HTML that MARIE's structure cannot keep (`position_text_formatting_dropped`). */
  readonly textDropped: number;
  readonly unitAssumed: boolean;
  /** Positions marked optional, left out of the lines. */
  readonly optionalLeftOut: number;
  readonly hold: EstimateHold | null;
}

/** What the plan says about the estimates in counts: from the export alone, and (after the mapping) what is planned. Nothing of a record. */
export interface EstimateCounts {
  /** Estimates of the export that are candidates (type AN, not a draft, dated before the cut-over), planned or not. */
  readonly found: number;
  readonly drafts: number;
  /** Orders of another type than `AN`. */
  readonly otherTypes: number;
  readonly afterCutover: number;
  /** Planned, by what the old status becomes in MARIE (zero until an invoice mapping is applied). */
  readonly planned: Readonly<Record<EstimateStatus, number>>;
  /** Candidates that are not planned, by reason (zero until an invoice mapping is applied). */
  readonly notPlanned: Readonly<Record<string, number>>;
}

export const emptyEstimateCounts = (): EstimateCounts => ({ found: 0, drafts: 0, otherTypes: 0, afterCutover: 0, planned: { issued: 0, accepted: 0, declined: 0 }, notPlanned: {} });

export interface PlannedEstimateLine extends OpenInvoiceLine {
  /** The key of the income category in the country's chart template. */
  readonly categoryKey: string;
  readonly taxCodeKey: string;
}

/** An estimate as MARIE's own issued document of origin `import`: the PDF of the export is the document. Holds names and amounts: never printed. */
export interface PlannedEstimate {
  readonly sourceId: string;
  readonly number: string;
  readonly date: string;
  readonly contactSourceId: string | null;
  readonly addressBlock: string | null;
  readonly headerText: string | null;
  readonly footerText: string | null;
  readonly title: string | null;
  readonly currency: string;
  readonly status: EstimateStatus;
  readonly lines: readonly PlannedEstimateLine[];
  readonly netTotal: number;
  readonly taxTotal: number;
  readonly grossTotal: number;
  /** The discount on the whole estimate, net (an amount); `null`: none. The `net` of the lines is before it, the totals are after it. */
  readonly discount: number | null;
  readonly fileName: string | null;
}

export interface EstimateScanInput {
  readonly orders: readonly unknown[];
  readonly positions: readonly unknown[];
  readonly cutover: string;
  readonly baseCurrency: string;
  readonly assumeBaseCurrencyWhenMissing: boolean;
  /** The date of a document is plausible (the same rule as for the vouchers and invoices). */
  readonly plausible: (date: string) => boolean;
  readonly unitOf: (row: Row) => OpenInvoiceUnit | null;
  readonly contactOf: (id: string) => { readonly sourceId: string } | null;
  readonly problems: Problems;
}

export interface EstimateScan {
  readonly candidates: readonly Omit<EstimateCandidate, 'fileName' | 'fileProblem'>[];
  /** The numbers of every estimate of the export that is not a draft (any date), for the number series. */
  readonly numbers: readonly string[];
  readonly counts: EstimateCounts;
}

/** Rows by id; identical repeats merge, different rows with one id are all dropped (counted). */
function rowsById(rows: readonly unknown[], problems: Problems): Map<string, Row> {
  const groups = new Map<string, Row[]>();
  for (const raw of rows) {
    const row = asRow(raw);
    const id = row === null ? null : idOf(row['id']);
    if (row === null || id === null) {
      problems.add('row_unreadable', 'estimate');
      continue;
    }
    groups.set(id, [...(groups.get(id) ?? []), row]);
  }
  const result = new Map<string, Row>();
  for (const [id, group] of groups) {
    const first = group[0] as Row;
    const json = JSON.stringify(first);
    if (group.every((row) => JSON.stringify(row) === json)) {
      if (group.length > 1) problems.add('row_duplicate_merged', 'estimate', group.length - 1);
      result.set(id, first);
    } else {
      problems.add('row_conflicting_duplicate', 'estimate', group.length);
    }
  }
  return result;
}

/** The positions of every order: identical repeats merge, conflicting duplicates drop and mark their order. */
function positionsOf(rows: readonly unknown[], orders: ReadonlyMap<string, Row>, problems: Problems): { readonly byOrder: Map<string, Row[]>; readonly conflicted: Set<string> } {
  const byOrder = new Map<string, Row[]>();
  const conflicted = new Set<string>();
  const keyed = new Map<string, Array<{ readonly order: string; readonly row: Row; readonly json: string }>>();
  for (const raw of rows) {
    const row = asRow(raw);
    if (row === null) {
      problems.add('row_unreadable', 'position');
      continue;
    }
    const order = idOf(row['order']);
    if (order === null || !orders.has(order)) {
      problems.add('position_parent_missing', 'position');
      continue;
    }
    const id = idOf(row['id']);
    if (id === null) {
      byOrder.set(order, [...(byOrder.get(order) ?? []), row]);
      continue;
    }
    keyed.set(id, [...(keyed.get(id) ?? []), { order, row, json: JSON.stringify(row) }]);
  }
  for (const group of keyed.values()) {
    const first = group[0] as (typeof group)[number];
    if (group.every((item) => item.json === first.json)) {
      if (group.length > 1) problems.add('row_duplicate_merged', 'position', group.length - 1);
      byOrder.set(first.order, [...(byOrder.get(first.order) ?? []), first.row]);
    } else {
      problems.add('row_conflicting_duplicate', 'position', group.length);
      for (const item of group) conflicted.add(item.order);
    }
  }
  return { byOrder, conflicted };
}

const pickText = (row: Row, ...names: string[]): unknown => {
  for (const name of names) {
    const value = row[name];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
};

interface Parsed {
  readonly amounts: Amounts;
  readonly rateBp: number;
  readonly row: Row;
}

/** The positions that count (not optional), with their amounts; `null` when one cannot be read. */
function parsePositions(rows: readonly Row[], problems: Problems): { readonly parsed: Parsed[]; readonly optional: number } | null {
  const parsed: Parsed[] = [];
  let optional = 0;
  let unreadable = false;
  for (const row of rows) {
    if (flag(row['optional'])) {
      optional += 1;
      continue;
    }
    let net = parseMinorUnits(pickText(row, 'sumNet', 'sumNetAccounting'));
    let tax = parseMinorUnits(pickText(row, 'sumTax', 'sumTaxAccounting'));
    let gross = parseMinorUnits(pickText(row, 'sumGross', 'sumGrossAccounting'));
    // Positions are not documented to carry all three sums: one missing sum follows from the identity.
    if (tax === null && net !== null && gross !== null) tax = gross - net;
    if (gross === null && net !== null && tax !== null) gross = net + tax;
    if (net === null && tax !== null && gross !== null) net = gross - tax;
    const rateBp = parseBasisPoints(pickText(row, 'taxRate'));
    if (net === null || tax === null || gross === null || net + tax !== gross || rateBp === null) {
      unreadable = true;
      continue;
    }
    if (net === 0 && tax === 0 && gross === 0) {
      problems.add('position_empty', 'position');
      continue;
    }
    parsed.push({ amounts: { net, tax, gross }, rateBp, row });
  }
  return unreadable ? null : { parsed, optional };
}

/**
 * The positions of an order that carries `discount` as a discount on the whole order, each after its part of the discount: the discount is spread over the
 * tax rates in proportion to their nets (largest remainder, ties to the earlier rate) and within a rate over its positions in proportion to their nets; the tax of a rate
 * is worked out on its net after the discount and spread over its positions in proportion to their nets after the discount. This is how MARIE works out its own discount
 * (`spreadDiscountAndTax` of `@marie/invoicing`, ADR-0037; tested against it, per position). `null` when the discount is more than the positions are worth or a net is negative.
 */
export function discountedPositions(positions: readonly { readonly net: number; readonly rateBp: number }[], discount: number): Amounts[] | null {
  const groups = new Map<number, { net: number; members: number[] }>();
  positions.forEach((position, index) => {
    const group = groups.get(position.rateBp) ?? { net: 0, members: [] };
    group.net += position.net;
    group.members.push(index);
    groups.set(position.rateBp, group);
  });
  const rates = [...groups.keys()];
  const nets = rates.map((rate) => (groups.get(rate) as { net: number }).net);
  if (!Number.isSafeInteger(discount) || discount < 1 || positions.some((position) => position.net < 0) || discount > nets.reduce((sum, net) => sum + net, 0)) return null;
  const parts = apportion(discount, nets);
  const result = new Array<Amounts>(positions.length);
  rates.forEach((rate, index) => {
    const group = groups.get(rate) as { net: number; members: number[] };
    const shares = apportion(parts[index] as number, group.members.map((member) => (positions[member] as { net: number }).net));
    const after = group.members.map((member, at) => (positions[member] as { net: number }).net - (shares[at] as number));
    const groupTax = Number(divideRounded(BigInt(nets[index] as number - (parts[index] as number)) * BigInt(rate), 10_000n));
    const taxes = apportion(Math.abs(groupTax), after);
    group.members.forEach((member, at) => {
      const tax = Math.sign(groupTax) * (taxes[at] as number);
      result[member] = { net: after[at] as number, tax, gross: (after[at] as number) + tax };
    });
  });
  return result;
}

/** The sums of an order whose positions carry `discount` as a discount on the whole order (the sum of `discountedPositions`); `null` when that is not possible. */
export function discountedSums(positions: readonly { readonly net: number; readonly rateBp: number }[], discount: number): Amounts | null {
  const each = discountedPositions(positions, discount);
  return each === null ? null : sumAmounts(each);
}

/** The candidates of the export, and what is only counted. Pure; the files are looked at by the caller. */
export function scanEstimates(input: EstimateScanInput): EstimateScan {
  const { problems, cutover } = input;
  const orders = rowsById(input.orders, problems);
  const { byOrder, conflicted } = positionsOf(input.positions, orders, problems);
  const candidates: Array<Omit<EstimateCandidate, 'fileName' | 'fileProblem'>> = [];
  const numbers: string[] = [];
  let drafts = 0;
  let otherTypes = 0;
  let afterCutover = 0;
  for (const id of [...orders.keys()].sort(compareIds)) {
    const row = orders.get(id) as Row;
    if (scalarText(row['orderType']) !== 'AN') {
      otherTypes += 1;
      continue;
    }
    const statusText = scalarText(row['status']);
    const mapped = statusText === null ? undefined : STATUS[statusText];
    if (mapped === 'draft') {
      drafts += 1;
      continue;
    }
    const number = cleanText(row['orderNumber']);
    if (number !== null) numbers.push(number);
    const raw = calendarDate(row['orderDate']);
    const date = raw !== null && input.plausible(raw) ? raw : null;
    if (date !== null && date >= cutover) {
      afterCutover += 1;
      continue;
    }

    let currency = cleanText(row['currency']);
    if (currency === null && input.assumeBaseCurrencyWhenMissing) currency = input.baseCurrency;
    let unitAssumed = false;
    let lines: readonly OpenInvoiceLine[] = [];
    let totals: Amounts = { net: 0, tax: 0, gross: 0 };
    let optionalLeftOut = 0;
    let detailsDiffer = 0;
    let textDropped = 0;
    let truncated = false;
    let hold: EstimateHold | null = null;

    const positionRows = byOrder.get(id) ?? [];
    const parsed = conflicted.has(id) ? null : parsePositions(positionRows, problems);
    const header = [parseMinorUnits(row['sumNet']), parseMinorUnits(row['sumTax']), parseMinorUnits(row['sumGross'])];
    let positions: readonly Parsed[] = [];
    let roundingCent = false;
    let discount: number | null = null;
    if (parsed !== null) {
      optionalLeftOut = parsed.optional;
      positions = parsed.parsed;
      if (positions.length > 0) {
        totals = sumAmounts(positions.map((position) => position.amounts));
        // A discount on the whole order (ADR-0037, point 8): it comes in as an amount discount when the positions less it give the sums of the order; else the sums do not match, as before.
        // The old system stores the discount with a negative sign (seen in the owner's export: `sumNet` = positions + `sumDiscounts`); a positive value would be a
        // surcharge, which MARIE does not have: the sums then do not match.
        const sumDiscounts = parseMinorUnits(row['sumDiscounts']);
        const discounted = sumDiscounts !== null && sumDiscounts < 0 ? discountedSums(positions.map((position) => ({ net: position.amounts.net, rateBp: position.rateBp })), -sumDiscounts) : null;
        if (discounted !== null && header.every((value) => value !== null) && header[0] === discounted.net && header[1] === discounted.tax && header[2] === discounted.gross) {
          discount = -(sumDiscounts as number);
          totals = discounted;
        } else if (sumDiscounts === null || sumDiscounts === 0) {
          // no discount: the header may differ from the positions by a rounding cent; the header wins and the cent goes onto the positions
          const [headNet, headTax, headGross] = header;
          const reconciled = headNet === null || headTax === null || headGross === null || headNet === undefined || headTax === undefined || headGross === undefined ? null : reconcileSums(positions, { net: headNet, tax: headTax, gross: headGross });
          if (reconciled !== null && reconciled.adjusted) {
            roundingCent = true;
            positions = positions.map((position, index) => ({ ...position, amounts: reconciled.amounts[index] as Amounts }));
            totals = sumAmounts(reconciled.amounts);
          }
        }
        const built = buildInvoiceLines(positions, input.unitOf);
        lines = built.lines;
        detailsDiffer = built.differ;
        textDropped = built.textDropped;
        unitAssumed = built.unitAssumed;
        truncated = built.truncated;
      }
    }
    const negativeLine = lines.some((line) => line.net < 0);
    if (statusText === null || mapped === undefined) hold = 'estimate_status_unknown';
    else if (date === null) hold = 'estimate_date_unusable';
    else if (conflicted.has(id)) hold = 'estimate_conflicting_rows';
    else if (currency === null || currency !== input.baseCurrency) hold = 'estimate_currency_unusable';
    else if (number === null) hold = 'estimate_number_missing';
    else if (parsed === null) hold = 'estimate_positions_unusable';
    else if (lines.length === 0) hold = 'estimate_without_positions';
    else if (header.every((value) => value !== null) && (header[0] !== totals.net || header[1] !== totals.tax || header[2] !== totals.gross)) hold = 'estimate_sums_mismatch';
    else if (totals.gross <= 0 || negativeLine) hold = 'estimate_not_positive';

    const contactId = idOf(row['contact']);
    const contact = contactId === null ? null : input.contactOf(contactId);
    const [headerText, footerText, addressBlock] = [multilineText(row['headText']), multilineText(row['footText']), addressBlockOf(row)];
    const tooLong = (text: string | null, max: number): boolean => text !== null && [...text].length > max;
    candidates.push({
      sourceId: id,
      number: clipText(number, 100),
      date,
      contactSourceId: contact === null ? null : contact.sourceId,
      addressBlock: clipText(addressBlock, 1000),
      headerText: clipText(headerText, 2000),
      footerText: clipText(footerText, 2000),
      title: titleOf(row['header'], number),
      currency,
      status: mapped ?? null,
      taxType: scalarText(row['taxType']) ?? 'unspecified',
      taxSetId: idOf(row['taxSet']),
      smallSettlement: flag(row['smallSettlement']),
      lines,
      netTotal: totals.net,
      taxTotal: totals.tax,
      grossTotal: totals.gross,
      discount,
      roundingCent,
      truncated: truncated || tooLong(headerText, 2000) || tooLong(footerText, 2000) || tooLong(addressBlock, 1000) || tooLong(number, 100),
      detailsDiffer,
      textDropped,
      unitAssumed,
      optionalLeftOut,
      hold,
    });
  }
  problems.add('estimate_draft', 'estimate', drafts);
  problems.add('estimate_type_not_imported', 'estimate', otherTypes);
  problems.add('estimate_after_cutover', 'estimate', afterCutover);
  return { candidates, numbers, counts: { ...emptyEstimateCounts(), found: candidates.length, drafts, otherTypes, afterCutover } };
}

/** The candidates that can be planned: no hold, and no other candidate that would be planned has the same number. */
export function plannableEstimates(candidates: readonly EstimateCandidate[], cutover: string, country: OpenYearCountry): { readonly plannable: readonly EstimateCandidate[]; readonly duplicates: ReadonlySet<string>; readonly outsideKnowledge: boolean } {
  const outsideKnowledge = !answers(country, cutover, cutover);
  const clean = candidates.filter((candidate) => candidate.hold === null);
  const perNumber = new Map<string, number>();
  for (const candidate of clean) perNumber.set(candidate.number as string, (perNumber.get(candidate.number as string) ?? 0) + 1);
  const duplicates = new Set(clean.filter((candidate) => (perNumber.get(candidate.number as string) ?? 0) > 1).map((candidate) => candidate.sourceId));
  return { plannable: outsideKnowledge ? [] : clean.filter((candidate) => !duplicates.has(candidate.sourceId)), duplicates, outsideKnowledge };
}

/** The combination of an estimate line in the invoice mapping. */
export const estimateCombinationKey = (candidate: EstimateCandidate, rateBp: number): string => invoiceCombinationKey(candidate.taxType, candidate.taxType === 'custom' ? candidate.taxSetId : null, candidate.smallSettlement, rateBp);

export interface EstimatePlan {
  readonly estimates: readonly PlannedEstimate[];
  readonly counts: EstimateCounts;
  /** The same formats as before with the planned numbers counted in. */
  readonly numberFormats: readonly InvoiceNumberFormat[];
}

/**
 * The estimates that are planned with the targets of the invoice mapping, and the counts of the ones that are not (each with the reason it is not planned).
 * Findings that qualify a planned estimate (a contact missing, a file problem, a text cut) are flagged here, once per estimate.
 */
export function planEstimates(
  candidates: readonly EstimateCandidate[],
  scanned: EstimateCounts,
  numberFormats: readonly InvoiceNumberFormat[],
  mapping: InvoiceMapping,
  cutover: string,
  country: OpenYearCountry,
  problems: Problems,
): EstimatePlan {
  const { plannable, duplicates, outsideKnowledge } = plannableEstimates(candidates, cutover, country);
  const planned = new Set(plannable.map((candidate) => candidate.sourceId));
  const notPlanned = new Map<string, number>();
  const planned_ = { issued: 0, accepted: 0, declined: 0 };
  const estimates: PlannedEstimate[] = [];
  const fail = (reason: ReasonCode): void => {
    notPlanned.set(reason, (notPlanned.get(reason) ?? 0) + 1);
    problems.add(reason, 'estimate');
  };
  for (const candidate of candidates) {
    if (!planned.has(candidate.sourceId)) {
      fail(candidate.hold ?? (duplicates.has(candidate.sourceId) ? 'estimate_number_duplicate' : outsideKnowledge ? 'estimate_outside_knowledge' : 'estimate_combination_unmapped'));
      continue;
    }
    const targets = candidate.lines.map((line) => mapping.targets.get(estimateCombinationKey(candidate, line.rateBp)));
    if (targets.some((target) => target === undefined)) {
      fail('estimate_combination_unmapped');
      continue;
    }
    const lines = candidate.lines.map((line, index): PlannedEstimateLine => ({ ...line, categoryKey: (targets[index] as { category: string }).category, taxCodeKey: (targets[index] as { taxCodeKey: string }).taxCodeKey }));
    const status = candidate.status as EstimateStatus;
    planned_[status] += 1;
    estimates.push({
      sourceId: candidate.sourceId,
      number: candidate.number as string,
      date: candidate.date as string,
      contactSourceId: candidate.contactSourceId,
      addressBlock: candidate.addressBlock,
      headerText: candidate.headerText,
      footerText: candidate.footerText,
      title: candidate.title,
      currency: candidate.currency as string,
      status,
      lines,
      netTotal: candidate.netTotal,
      taxTotal: candidate.taxTotal,
      grossTotal: candidate.grossTotal,
      discount: candidate.discount,
      fileName: candidate.fileName,
    });
    if (candidate.discount !== null) problems.add('estimate_document_discount', 'estimate');
    if (candidate.roundingCent) problems.add('estimate_sums_rounding_cent', 'estimate');
    if (candidate.contactSourceId === null) problems.add('estimate_contact_missing', 'estimate');
    if (candidate.fileProblem !== null) problems.add(candidate.fileProblem, 'file');
    if (candidate.truncated) problems.add('field_truncated', 'estimate');
    problems.add('estimate_line_details_differ', 'position', candidate.detailsDiffer);
    problems.add('position_text_formatting_dropped', 'position', candidate.textDropped);
    problems.add('estimate_optional_left_out', 'position', candidate.optionalLeftOut);
    if (candidate.unitAssumed) problems.add('estimate_unit_assumed', 'estimate');
  }
  const formats = withPlannedNumbers(
    numberFormats,
    estimates.map((estimate) => estimate.number),
  );
  return { estimates, counts: { ...scanned, planned: planned_, notPlanned: Object.fromEntries([...notPlanned].sort(([a], [b]) => (a < b ? -1 : 1))) }, numberFormats: formats };
}
