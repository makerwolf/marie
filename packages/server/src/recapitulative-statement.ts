/**
 * The recapitulative statement ("Zusammenfassende Meldung", ZM) as a list for typing in (ADR-0051 slice 5). The country module owns the rules
 * (`recapitulativeStatement`: period, amount, due date) and marks the tax codes whose supplies belong in it (`recapitulativeKind`); this file is in the
 * composition root because it reads issued invoices, which the ledger does not know.
 *
 * Basis, as for the threshold monitors (`turnoverByMonth`): issued invoices and credit notes (not drafts), the net of the lines with a marked tax code
 * after the discount on the whole document and less what deductions of advance invoices hold; in the base currency only. The supply date is the last
 * service day; an advance invoice counts when it is issued (consistent with `turnoverByMonth`, which counts it so for the small-business limit, and
 * so the final invoice adds only the rest). A cancelled invoice counts for nothing in the period of its own supply: the earlier statement is the one that
 * changes (Q-81 b), and the period in which the cancellation was issued lists the correction. A credit note counts in the period of its own supply date,
 * with its own sign (it is not linked to an invoice in MARIE yet). Payments play no part: the statement does not follow cash-basis accounting.
 *
 * Scope `ledger:read`, risk `read`. Nothing is transmitted or stored.
 */
import { createHash } from 'node:crypto';
import { DomainError, defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { DOCUMENT_STORE, type RecapitulativeDocumentRow } from '@marie/invoicing';
import { ORGANIZATION_STORE, TAX_PROFILE_STORE, csvText } from '@marie/ledger';
import { z } from 'zod';
import { renderCsv } from './handover/csv.js';

type Country = ReturnType<CountryRegistry['get']>;
type Rules = NonNullable<Country['recapitulativeStatement']>;
type Period = ReturnType<Rules['periodOf']>;
type Kind = 'goods' | 'service' | 'triangular';

const isoDate = z.iso.date();
const calendarYear = z.int().min(2000).max(2100);
const periodKind = z.enum(['month', 'quarter']);
const localized = z.record(z.string(), z.string());

const periodOutput = z.object({ kind: periodKind, year: z.int(), number: z.int(), from: isoDate, to: isoDate });

const documentOutput = z.object({
  documentId: z.string(),
  number: z.string().nullable(),
  /** `invoice` or `credit_note`. */
  type: z.string(),
  issueDate: isoDate,
  /** The day the supply counts for: the last service day, the issue date of an advance invoice. */
  supplyDate: isoDate,
  /** Net in the base currency, minor units, as the document states it (negative on a credit note). */
  net: z.int(),
  taxCode: z.string(),
  /** False for a cancelled invoice: its net is in the list for information and is not in the amount. */
  counts: z.boolean(),
  /** The cancellation document that cancelled the invoice; null otherwise. */
  cancelledBy: z.object({ documentId: z.string(), number: z.string().nullable(), issueDate: isoDate }).nullable(),
});

const rowOutput = z.object({
  /** The customer's VAT ID without spaces, upper case. */
  vatId: z.string(),
  kind: z.enum(['goods', 'service', 'triangular']),
  /** Whole currency units as typed into the statement: the minor units cut off, not rounded. */
  amount: z.int(),
  /** The sum in minor units. */
  exactAmount: z.int(),
  customerNames: z.array(z.string()),
  documents: z.array(documentOutput),
});

const problemOutput = z.object({
  /**
   * `missing_vat_id` (an invoice with such a tax code and no VAT ID of the customer: it is not in the list), `vat_id_not_eu_format` (the VAT ID is not one of another member state
   * by its format), `foreign_currency` (the document has no base amounts: it is left out of the sums), `negative_sum` (the sum of a row is below zero), `amount_zero_whole_units` (the sum
   * of a row is below one whole unit).
   */
  code: z.enum(['missing_vat_id', 'vat_id_not_eu_format', 'foreign_currency', 'negative_sum', 'amount_zero_whole_units']),
  severity: z.enum(['error', 'warning']),
  documentId: z.string().nullable(),
  documentNumber: z.string().nullable(),
  vatId: z.string().nullable(),
  customerName: z.string().nullable(),
});

const correctionOutput = z.object({
  /** The earlier period whose statement must be corrected. */
  period: periodOutput,
  vatId: z.string(),
  kind: z.enum(['goods', 'service', 'triangular']),
  /** The statement's whole-unit amount for this VAT ID and kind before the cancellation(s), and as `recapitulative_statement.get` of that period shows it now. */
  previousAmount: z.int(),
  newAmount: z.int(),
  /** `newAmount - previousAmount` (negative). */
  amount: z.int(),
  /** The change in minor units (negative). */
  exactAmount: z.int(),
  customerNames: z.array(z.string()),
  /** The cancelled invoices (of the earlier period) with their cancellation documents. */
  documents: z.array(documentOutput),
});

const noteOutput = z.object({
  /**
   * `figures_for_typing` (always: these figures are typed into FinanzOnline, MARIE transmits nothing), `nothing_to_file` (no rows: nothing is filed for an empty period),
   * `corrections_needed` (an earlier statement must be corrected), `changed_after_period_end` (a document issued after the due date changed this period; `documentIds` names the
   * cancelled invoices), `advance_invoice_counted_at_issue` (`documentIds`: advance invoices counted in the period of their issue, Q-81 a), `period_running` (the period is not over yet).
   */
  code: z.enum(['figures_for_typing', 'nothing_to_file', 'corrections_needed', 'changed_after_period_end', 'advance_invoice_counted_at_issue', 'period_running']),
  documentIds: z.array(z.string()),
});

const periodSummaryOutput = periodOutput.extend({
  dueDate: isoDate,
  /** Rows of the statement (customer VAT ID and kind). */
  rows: z.int(),
  problems: z.int(),
  /** Corrections that the documents issued in this period make necessary in earlier statements. */
  corrections: z.int(),
});

const getOutput = z.object({
  period: periodOutput,
  dueDate: isoDate,
  /** Name of the form and where it is filed, by locale. */
  formName: localized,
  portal: localized,
  currency: z.string(),
  rows: z.array(rowOutput),
  problems: z.array(problemOutput),
  corrections: z.array(correctionOutput),
  totals: z.object({
    rows: z.int(),
    /** Sum of the rows' whole-unit amounts. */
    amount: z.int(),
    exactAmount: z.int(),
    byKind: z.array(z.object({ kind: z.enum(['goods', 'service', 'triangular']), rows: z.int(), amount: z.int(), exactAmount: z.int() })),
  }),
  notes: z.array(noteOutput),
  sources: z.array(z.object({ citation: z.string(), url: z.string(), checkedOn: isoDate, reviewedByTaxAdvisor: z.boolean() })),
});

type Problem = z.output<typeof problemOutput>;
type StatementDocument = z.output<typeof documentOutput>;

interface Entry {
  readonly row: RecapitulativeDocumentRow;
  readonly kind: Kind;
  readonly supplyDate: string;
  readonly period: Period;
  readonly vatId: string | null;
  readonly foreign: boolean;
  readonly counts: boolean;
}

const normalizeVatId = (value: string | null): string | null => {
  const normalized = (value ?? '').toUpperCase().replace(/[\s.-]/gu, '');
  return normalized === '' ? null : normalized;
};

const periodKey = (period: Period): string => `${period.year}-${period.kind}-${period.number}`;
const compare = (a: Period, b: Period): number => a.year - b.year || a.number - b.number;

/** What the statement is built from for one calendar year and one period kind. */
interface YearData {
  readonly module: Country;
  readonly rules: Rules;
  readonly currency: string;
  readonly kind: 'month' | 'quarter';
  readonly entries: readonly Entry[];
}

export type Availability = { readonly available: false; readonly reason: 'no_statement' | 'outside_knowledge' } | { readonly available: true; readonly data: YearData };

async function loadYear(context: HandlerContext, countries: CountryRegistry, year: number, kind: 'month' | 'quarter'): Promise<Availability> {
  const organization = await context.tx.get(ORGANIZATION_STORE).get();
  if (organization === undefined) throw new Error('The organization does not exist.');
  const module = countries.get(organization.country);
  const rules = module.recapitulativeStatement;
  if (rules === undefined) return { available: false, reason: 'no_statement' };
  const codeKinds = new Map<string, Kind>();
  try {
    // The rules and the tax codes know different years (the rules from 2026, the codes from 2025): a year either does not know is outside knowledge.
    rules.periodOf({ kind: 'service', periodKind: kind, issueDate: `${year}-12-31`, supplyDate: `${year}-12-31` });
    for (const code of module.tax.codes(`${year}-12-31`)) if (code.recapitulativeKind !== undefined) codeKinds.set(code.key, code.recapitulativeKind);
  } catch {
    return { available: false, reason: 'outside_knowledge' };
  }
  const documents = context.tx.tryGet?.(DOCUMENT_STORE);
  const currency = organization.baseCurrency;
  if (documents === undefined || codeKinds.size === 0) return { available: true, data: { module, rules, currency, kind, entries: [] } };
  const taxCodes = [...codeKinds.keys()];

  // The window is the year: a document of a period of this year has its issue date or its last service day in it. A correction names earlier periods whose other
  // documents must be known too (their sums): the window then reaches back to the start of the earliest such period.
  let from = `${year}-01-01`;
  for (;;) {
    const rows = await documents.recapitulativeRows({ taxCodes, from, to: `${year}-12-31` });
    const entries: Entry[] = [];
    let earliest = from;
    for (const row of rows) {
      const kindOfCode = codeKinds.get(row.taxCodeKey) as Kind;
      const supplyDate = row.kind === 'advance' ? row.issueDate : row.serviceTo;
      let period: Period;
      try {
        period = rules.periodOf({ kind: kindOfCode, periodKind: kind, issueDate: row.issueDate, supplyDate });
      } catch {
        continue; // a document of a time the module does not know has no statement here
      }
      entries.push({ row, kind: kindOfCode, supplyDate, period, vatId: normalizeVatId(row.vatId), foreign: row.currency !== currency, counts: row.status !== 'cancelled' });
    }
    for (const entry of entries) {
      const cancelled = entry.row.cancelledBy;
      if (cancelled === null || entry.row.status !== 'cancelled') continue;
      let cancelPeriod: Period;
      try {
        cancelPeriod = rules.periodOf({ kind: 'service', periodKind: kind, issueDate: cancelled.issueDate, supplyDate: cancelled.issueDate });
      } catch {
        continue;
      }
      if (compare(entry.period, cancelPeriod) < 0) {
        const start = rules.periodDates(entry.period).from;
        if (start < earliest) earliest = start;
      }
    }
    if (earliest < from) {
      from = earliest;
      continue;
    }
    return { available: true, data: { module, rules, currency, kind, entries } };
  }
}

const toDocument = (entry: Entry): StatementDocument => ({
  documentId: entry.row.documentId,
  number: entry.row.number,
  type: entry.row.type,
  issueDate: entry.row.issueDate,
  supplyDate: entry.supplyDate,
  net: entry.row.net,
  taxCode: entry.row.taxCodeKey,
  counts: entry.counts,
  cancelledBy: entry.row.cancelledBy === null ? null : { documentId: entry.row.cancelledBy.documentId, number: entry.row.cancelledBy.number, issueDate: entry.row.cancelledBy.issueDate },
});

const sortDocuments = (documents: StatementDocument[]): StatementDocument[] =>
  documents.sort((a, b) => (a.supplyDate < b.supplyDate ? -1 : a.supplyDate > b.supplyDate ? 1 : (a.number ?? '') < (b.number ?? '') ? -1 : (a.number ?? '') > (b.number ?? '') ? 1 : a.documentId < b.documentId ? -1 : 1));

interface Computed {
  readonly rows: z.output<typeof rowOutput>[];
  readonly problems: Problem[];
  readonly corrections: z.output<typeof correctionOutput>[];
  /** The notes that depend on the entries of the period. */
  readonly changedAfterEnd: string[];
  readonly advanceIds: string[];
}

/** The rows, problems and corrections of every period of the year, keyed by period (corrections: by the period in which the cancellation was issued). */
function compute(data: YearData, year: number): Map<string, Computed> {
  const { rules, module, kind, entries } = data;
  const own = entries.filter((entry) => entry.period.year === year);
  const byPeriod = new Map<string, Entry[]>();
  for (const entry of own) byPeriod.set(periodKey(entry.period), [...(byPeriod.get(periodKey(entry.period)) ?? []), entry]);
  const organizationCountry = module.meta.code;

  // The sums of every period that is known (also earlier years), by period, VAT ID and kind: what `get` of that period shows now.
  const sumKey = (entry: Entry): string => `${periodKey(entry.period)}|${entry.vatId}|${entry.kind}`;
  const sums = new Map<string, number>();
  for (const entry of entries) if (entry.counts && !entry.foreign && entry.vatId !== null) sums.set(sumKey(entry), (sums.get(sumKey(entry)) ?? 0) + entry.row.net);

  const result = new Map<string, Computed>();
  const computedOf = (key: string): Computed => {
    let found = result.get(key);
    if (found === undefined) {
      found = { rows: [], problems: [], corrections: [], changedAfterEnd: [], advanceIds: [] };
      result.set(key, found);
    }
    return found;
  };

  for (const [key, list] of byPeriod) {
    const computed = computedOf(key);
    const period = list[0]?.period as Period;
    const dueDate = rules.dueDate(period);
    const groups = new Map<string, Entry[]>();
    for (const entry of list) {
      const problem = (code: Problem['code'], severity: Problem['severity']): Problem => ({ code, severity, documentId: entry.row.documentId, documentNumber: entry.row.number, vatId: entry.vatId, customerName: entry.row.customerName });
      if (entry.row.status === 'cancelled' && entry.row.cancelledBy !== null && entry.row.cancelledBy.issueDate > dueDate) computed.changedAfterEnd.push(entry.row.documentId);
      if (!entry.counts) {
        if (entry.vatId !== null && !entry.foreign) groups.set(`${entry.vatId}|${entry.kind}`, [...(groups.get(`${entry.vatId}|${entry.kind}`) ?? []), entry]);
        continue;
      }
      if (entry.row.kind === 'advance') computed.advanceIds.push(entry.row.documentId);
      if (entry.foreign) {
        computed.problems.push(problem('foreign_currency', 'error'));
        continue;
      }
      if (entry.vatId === null) {
        computed.problems.push(problem('missing_vat_id', 'error'));
        continue;
      }
      groups.set(`${entry.vatId}|${entry.kind}`, [...(groups.get(`${entry.vatId}|${entry.kind}`) ?? []), entry]);
    }
    for (const [groupKey, group] of groups) {
      const [vatId, groupKind] = groupKey.split('|') as [string, Kind];
      const exact = group.filter((entry) => entry.counts).reduce((total, entry) => total + entry.row.net, 0);
      if (exact === 0) continue;
      const amount = rules.wholeUnits(exact);
      const names = [...new Set(group.map((entry) => entry.row.customerName).filter((name): name is string => name !== null))].sort();
      computed.rows.push({ vatId, kind: groupKind, amount, exactAmount: exact, customerNames: names, documents: sortDocuments(group.map(toDocument)) });
      const flagged = { documentId: null, documentNumber: null, vatId, customerName: names[0] ?? null };
      if (exact < 0) computed.problems.push({ code: 'negative_sum', severity: 'warning', ...flagged });
      else if (amount === 0) computed.problems.push({ code: 'amount_zero_whole_units', severity: 'warning', ...flagged });
      // The format of the VAT ID: another member state's, by the module's identifier check (format only).
      const prefix = vatId.slice(0, 2) === 'EL' ? 'GR' : vatId.slice(0, 2);
      if (prefix === organizationCountry || !rules.isReportableVatIdPrefix(vatId.slice(0, 2), groupKind) || !module.identifiers.validate('vat_id', vatId, prefix).valid) computed.problems.push({ code: 'vat_id_not_eu_format', severity: 'error', ...flagged });
    }
    computed.rows.sort((a, b) => (a.vatId < b.vatId ? -1 : a.vatId > b.vatId ? 1 : a.kind < b.kind ? -1 : 1));
  }

  // Corrections: a cancelled invoice of an earlier period, cancelled in a period of this year, changes the statement of the earlier period.
  const grouped = new Map<string, { cancelPeriod: Period; original: Period; vatId: string; kind: Kind; entries: Entry[] }>();
  for (const entry of entries) {
    const cancelled = entry.row.cancelledBy;
    if (entry.row.status !== 'cancelled' || cancelled === null || entry.foreign || entry.vatId === null) continue;
    let cancelPeriod: Period;
    try {
      cancelPeriod = rules.periodOf({ kind: 'service', periodKind: kind, issueDate: cancelled.issueDate, supplyDate: cancelled.issueDate });
    } catch {
      continue;
    }
    if (cancelPeriod.year !== year || compare(entry.period, cancelPeriod) >= 0) continue;
    const key = `${periodKey(cancelPeriod)}|${periodKey(entry.period)}|${entry.vatId}|${entry.kind}`;
    const known = grouped.get(key);
    if (known === undefined) grouped.set(key, { cancelPeriod, original: entry.period, vatId: entry.vatId, kind: entry.kind, entries: [entry] });
    else known.entries.push(entry);
  }
  for (const group of grouped.values()) {
    const removed = group.entries.reduce((total, entry) => total + entry.row.net, 0);
    const now = sums.get(`${periodKey(group.original)}|${group.vatId}|${group.kind}`) ?? 0;
    const previousAmount = rules.wholeUnits(now + removed);
    const newAmount = rules.wholeUnits(now);
    const dates = rules.periodDates(group.original);
    const names = [...new Set(group.entries.map((entry) => entry.row.customerName).filter((name): name is string => name !== null))].sort();
    const computed = computedOf(periodKey(group.cancelPeriod));
    computed.corrections.push({
      period: { kind: group.original.kind, year: group.original.year, number: group.original.number, ...dates },
      vatId: group.vatId,
      kind: group.kind,
      previousAmount,
      newAmount,
      amount: newAmount - previousAmount,
      exactAmount: -removed,
      customerNames: names,
      documents: sortDocuments(group.entries.map(toDocument)),
    });
  }
  for (const computed of result.values()) {
    computed.corrections.sort((a, b) => a.period.year - b.period.year || a.period.number - b.period.number || (a.vatId < b.vatId ? -1 : a.vatId > b.vatId ? 1 : a.kind < b.kind ? -1 : 1));
  }
  return result;
}

function summaryOf(data: YearData, period: Period, computed: Computed | undefined): z.output<typeof getOutput> {
  const { rules, currency } = data;
  const dates = rules.periodDates(period);
  const dueDate = rules.dueDate(period);
  const rows = computed?.rows ?? [];
  const problems = computed?.problems ?? [];
  const corrections = computed?.corrections ?? [];
  const byKind = (['goods', 'service', 'triangular'] as const)
    .map((kind) => {
      const of = rows.filter((row) => row.kind === kind);
      return { kind, rows: of.length, amount: of.reduce((total, row) => total + row.amount, 0), exactAmount: of.reduce((total, row) => total + row.exactAmount, 0) };
    })
    .filter((entry) => entry.rows > 0);
  const notes: z.output<typeof noteOutput>[] = [{ code: 'figures_for_typing', documentIds: [] }];
  if (rows.length === 0 && !rules.emptyPeriodFiled) notes.push({ code: 'nothing_to_file', documentIds: [] });
  if (corrections.length > 0) notes.push({ code: 'corrections_needed', documentIds: [...new Set(corrections.flatMap((correction) => correction.documents.map((document) => document.documentId)))] });
  if ((computed?.changedAfterEnd.length ?? 0) > 0) notes.push({ code: 'changed_after_period_end', documentIds: [...new Set(computed?.changedAfterEnd)] });
  if ((computed?.advanceIds.length ?? 0) > 0) notes.push({ code: 'advance_invoice_counted_at_issue', documentIds: [...new Set(computed?.advanceIds)] });
  return {
    period: { kind: period.kind, year: period.year, number: period.number, ...dates },
    dueDate,
    formName: { ...rules.formName },
    portal: { ...rules.portal },
    currency,
    rows,
    problems,
    corrections,
    totals: { rows: rows.length, amount: rows.reduce((total, row) => total + row.amount, 0), exactAmount: rows.reduce((total, row) => total + row.exactAmount, 0), byKind },
    notes,
    sources: rules.sources.map((source) => ({ ...source })),
  };
}

const unavailable = (reason: 'no_statement' | 'outside_knowledge'): DomainError =>
  new DomainError(
    reason === 'no_statement' ? 'recapitulative_statement_not_supported' : 'recapitulative_statement_outside_knowledge',
    reason === 'no_statement' ? 'The country module of this organization has no recapitulative statement.' : 'The country module has no verified rules for this year.',
  );

const periodsOf = (year: number, kind: 'month' | 'quarter'): Period[] =>
  Array.from({ length: kind === 'month' ? 12 : 4 }, (_, index) => ({ kind, year, number: index + 1 }));

const periodLabel = (period: Period): string => (period.kind === 'month' ? `m${String(period.number).padStart(2, '0')}` : `q${period.number}`);

const KIND_LABELS = {
  de: { goods: 'Lieferung', service: 'sonstige Leistung', triangular: 'Dreiecksgeschäft' },
  en: { goods: 'goods', service: 'service', triangular: 'triangular transaction' },
} as const;
const HEADER = {
  de: ['UID-Nummer des Erwerbers', 'Art', 'Betrag (ganze Euro)', 'Belege'],
  en: ['Customer VAT ID', 'Kind', 'Amount (whole units)', 'Documents'],
} as const;

export function registerRecapitulativeStatementCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'recapitulative_statement.periods',
      description:
        'The periods of the recapitulative statement ("Zusammenfassende Meldung", ZM; ADR-0051 slice 5) of a calendar year: months, or quarters for whoever files the VAT return by quarter and for a small business ' +
        '(by the tax profile at the end of the year), each with its due date (end of the following month), the number of rows (customer VAT ID and kind), the number of problems and the corrections that documents issued in the ' +
        'period make necessary in earlier statements. `available` is false when the country module has no statement or no rules for the year (then `periods` is empty). The list is built from issued invoices by the day of the supply ' +
        'for typing into FinanzOnline; MARIE transmits nothing and records no filing. Read-only.',
      input: z.object({ year: calendarYear }),
      output: z.object({
        year: z.int(),
        available: z.boolean(),
        /** Why there is no statement: `no_statement` (the country module has none) or `outside_knowledge` (the year is outside the module's rules). */
        reason: z.enum(['no_statement', 'outside_knowledge']).nullable(),
        kind: periodKind.nullable(),
        frequency: z.enum(['monthly', 'quarterly', 'none']).nullable(),
        periods: z.array(periodSummaryOutput),
      }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const organization = await context.tx.get(ORGANIZATION_STORE).get();
        if (organization === undefined) throw new Error('The organization does not exist.');
        const rules = countries.get(organization.country).recapitulativeStatement;
        if (rules === undefined) return { year: input.year, available: false, reason: 'no_statement' as const, kind: null, frequency: null, periods: [] };
        const profiles = await context.tx.get(TAX_PROFILE_STORE).list();
        const endOfYear = `${input.year}-12-31`;
        const profile = profiles.find((candidate) => candidate.validFrom <= endOfYear && (candidate.validTo === null || endOfYear < candidate.validTo));
        const kind = rules.periodKind({ schemeKey: profile?.vatScheme ?? '', vatFilingFrequency: profile?.vatFilingFrequency ?? 'monthly' });
        const loaded = await loadYear(context, countries, input.year, kind);
        if (!loaded.available) return { year: input.year, available: false, reason: loaded.reason, kind, frequency: profile?.vatFilingFrequency ?? null, periods: [] };
        const computed = compute(loaded.data, input.year);
        const periods = periodsOf(input.year, kind).map((period) => {
          const found = computed.get(periodKey(period));
          const dates = rules.periodDates(period);
          return {
            kind,
            year: period.year,
            number: period.number,
            ...dates,
            dueDate: rules.dueDate(period),
            rows: found?.rows.length ?? 0,
            problems: found?.problems.length ?? 0,
            corrections: found?.corrections.length ?? 0,
          };
        });
        return { year: input.year, available: true, reason: null, kind, frequency: profile?.vatFilingFrequency ?? null, periods };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'recapitulative_statement.get',
      description:
        'The recapitulative statement ("Zusammenfassende Meldung", ZM) of one month or quarter as a list for typing into FinanzOnline (ADR-0051 slice 5). Rows: per customer VAT ID and kind (goods, service, triangular) the sum of the net amounts ' +
        'of issued invoices with an intra-Community supply of goods or an EU business service, as `amount` in whole currency units (the minor units are cut off, not rounded) and `exactAmount` in minor units, with the customer names and the documents ' +
        'behind it. Goods are reported in the period of the invoice, at the latest in the period in which the month after the supply ends; services in the period in which they were performed. A cancelled invoice counts for nothing in the ' +
        'period of its supply: the cancellation is listed in `corrections` of the period in which it was issued (the earlier statement must be corrected: previous and new amount), and `get` of the earlier period shows the reduced sum ' +
        '(note changed_after_period_end when a document issued after the due date changed it). Problems: missing_vat_id (error: the invoice is not in the list), vat_id_not_eu_format, foreign_currency (left out of the sums), negative_sum, ' +
        'amount_zero_whole_units. Notes: figures_for_typing, nothing_to_file (nothing is filed for an empty period), corrections_needed, changed_after_period_end, advance_invoice_counted_at_issue, period_running. ' +
        'Refused with recapitulative_statement_not_supported where the country module has no statement. MARIE transmits nothing and records no filing. Read-only.',
      input: z.object({ year: calendarYear, kind: periodKind, number: z.int().min(1).max(12) }),
      output: getOutput,
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const loaded = await loadYear(context, countries, input.year, input.kind);
        if (!loaded.available) throw unavailable(loaded.reason);
        if (input.number > (input.kind === 'month' ? 12 : 4)) throw new DomainError('invalid_period', 'A quarter is 1 to 4.');
        const period: Period = { kind: input.kind, year: input.year, number: input.number };
        const result = summaryOf(loaded.data, period, compute(loaded.data, input.year).get(periodKey(period)));
        const today = context.now.toISOString().slice(0, 10);
        if (today <= result.period.to) result.notes.push({ code: 'period_running', documentIds: [] });
        return result;
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'recapitulative_statement.export',
      description:
        'The recapitulative statement of one month or quarter as a CSV for typing into FinanzOnline (UTF-8 with a byte order mark, semicolon, CRLF): per row the customer VAT ID, the kind, the amount in whole currency units and the ' +
        'numbers of the documents behind it. File name zm-<year>-<m01 to m12 or q1 to q4>.csv. Returns the bytes (base64); nothing is stored. Refused with recapitulative_statement_has_problems while the period has problems of severity error ' +
        '(an invoice without the customer\'s VAT ID would be missing from the file) and with recapitulative_statement_not_supported where the country module has no statement. MARIE transmits nothing and records no filing. Read-only.',
      input: z.object({ year: calendarYear, kind: periodKind, number: z.int().min(1).max(12), locale: z.enum(['de', 'en']).default('de') }),
      output: z.object({ fileName: z.string(), mimeType: z.literal('text/csv'), sha256: z.string(), size: z.int(), contentBase64: z.string() }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const loaded = await loadYear(context, countries, input.year, input.kind);
        if (!loaded.available) throw unavailable(loaded.reason);
        if (input.number > (input.kind === 'month' ? 12 : 4)) throw new DomainError('invalid_period', 'A quarter is 1 to 4.');
        const period: Period = { kind: input.kind, year: input.year, number: input.number };
        const result = summaryOf(loaded.data, period, compute(loaded.data, input.year).get(periodKey(period)));
        const errors = result.problems.filter((problem) => problem.severity === 'error');
        if (errors.length > 0) {
          throw new DomainError('recapitulative_statement_has_problems', `The period has ${errors.length} problem(s) of severity error (${[...new Set(errors.map((problem) => problem.code))].join(', ')}); run recapitulative_statement.get and fix them first.`);
        }
        const header = HEADER[input.locale];
        const table = [
          [...header],
          ...result.rows.map((row) => [row.vatId, KIND_LABELS[input.locale][row.kind], String(row.amount), row.documents.filter((document) => document.counts).map((document) => csvText(document.number ?? document.documentId)).join(' | ')]),
        ];
        const bytes = new TextEncoder().encode(renderCsv(table));
        return {
          fileName: `zm-${input.year}-${periodLabel(period)}.csv`,
          mimeType: 'text/csv' as const,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          size: bytes.length,
          contentBase64: Buffer.from(bytes).toString('base64'),
        };
      },
    }),
  );
}
