/**
 * The annual report of the cash-basis profit (ADR-0051, slice 1): `annual_report.get`, `annual_report.lines`, `annual_report.export` and
 * `account.set_report_category`. The model (which account counts under which line, the corrections, the VAT presentation) is in
 * `annual-report-model.ts`; the form comes from the country module (`CountryModule.annualReport`). The figures are for typing into the tax
 * authority's online form; nothing is transmitted.
 */
import { createHash } from 'node:crypto';
import { defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { z } from 'zod';
import { reportCsv, reportFileName, reportPdfDocument, type ReportData } from './annual-report-export.js';
import { REPORT_PARTS, buildYearModel, schemeKeyAt, shareOf, templateOn, type Piece, type ReportPart, type YearModel } from './annual-report-model.js';
import type { RegisterPdfRenderer } from './asset-register-export.js';
import { unpostedDepreciation } from './assets-plans.js';
import { ASSET_STORE } from './assets-repository.js';
import { LEDGER_STORE, LedgerError, TAX_PROFILE_STORE, type AccountLine, type LinePosition } from './repository.js';
import { organizationOf } from './tax-profile.js';

export interface AnnualReportCommandOptions {
  /** Draws the PDF; without it `annual_report.export` refuses `pdf` with `pdf_not_available`. */
  readonly pdf?: RegisterPdfRenderer;
}

const id = z.uuid();
const year = z.int().min(1900).max(2999);
const part = z.enum(REPORT_PARTS as readonly [ReportPart, ...ReportPart[]]);
const labels = z.record(z.string(), z.string());
const section = z.enum(['income', 'expense', 'correction', 'allowance']);
const amountPair = z.object({ amount: z.int(), previousAmount: z.int() });
const NOTE_CODES = [
  'figures_for_typing',
  'form_assumed',
  'no_form_for_year',
  'previous_year_without_form',
  'planned_depreciation',
  'non_deductible_input_tax_in_vat_paid',
  'non_deductible_without_correction_line',
  'unassigned_accounts',
] as const;

const reportOutput = z.object({
  year: z.int(),
  currency: z.string(),
  form: z.object({ key: z.string(), version: z.string(), status: z.enum(['published', 'assumed']), assumedFrom: z.string().nullable(), filingPortal: z.string().nullable(), vatPaid: z.object({ lineKey: z.string(), citation: z.string() }).nullable().describe('The line of the form for VAT paid under the gross method, and where the form says so; null: the form has none.'), usualCategories: z.object({ income: z.string(), expense: z.string() }).describe('Template keys of the categories that feed the residual lines: the usual choice for an account without a line.') }).nullable(),
  profitVatTreatment: z.enum(['gross', 'net']).describe('The VAT treatment of the profit calculation on 31 December of the year.'),
  lines: z.array(
    z.object({
      lineKey: z.string(),
      section,
      labels: labels.describe('The wording by locale (`de-AT`, `en`).'),
      mandatory: z.boolean().describe('true: a mandatory field of the form; shown even when both years are 0.'),
      vatPresentation: z.boolean().describe('true: a line of the VAT net presentation (VAT received or paid); only meaningful under the gross method.'),
      kept: z.boolean().describe('false: MARIE does not fill the line from the books; it is listed so that the person sees what is still to be thought of.'),
      source: z.object({ citation: z.string(), url: z.string() }),
      amount: z.int(),
      previousAmount: z.int(),
      accounts: z.array(z.object({ accountId: id, name: z.string(), part, amount: z.int(), previousAmount: z.int() })),
    }),
  ),
  unassigned: z.array(
    z.object({
      accountId: id,
      name: z.string(),
      kind: z.enum(['income', 'expense']),
      origin: z.enum(['native', 'import']),
      archived: z.boolean(),
      amount: z.int(),
      previousAmount: z.int(),
    }),
  ),
  vat: z.array(z.object({ part, amount: z.int(), previousAmount: z.int() })).describe('The four VAT parts of the gross treatment (also when the year has no form); empty under the net treatment when nothing moved.'),
  totals: z.object({ income: amountPair, expenses: amountPair, result: amountPair, corrections: amountPair, resultAfterCorrections: amountPair }),
  plannedDepreciation: z.object({ amount: z.int(), assets: z.int() }).describe('The depreciation of the year that is planned and not posted yet; it is not in the profit.'),
  allowanceProposal: z.object({ lineKey: z.string(), amount: z.int() }).nullable(),
  notes: z.array(z.enum(NOTE_CODES)),
});
type ReportOutput = z.output<typeof reportOutput>;

const lineOutput = z.object({
  entryId: id,
  entryDate: z.iso.date(),
  sequenceNo: z.int(),
  description: z.string(),
  accountId: id,
  accountName: z.string(),
  amount: z.int().describe('In the sign of the report: what the line adds to its figure.'),
  part: part.nullable(),
  sourceType: z.string(),
  sourceId: id.nullable(),
  receiptId: id.nullable(),
  documentId: id.nullable(),
});
type LineOutput = z.output<typeof lineOutput>;

async function reportOf(context: HandlerContext, countries: CountryRegistry, input: { year: number }): Promise<ReportOutput> {
  const organization = await organizationOf(context);
  const module = countries.get(organization.country);
  const current = await buildYearModel(context, module, input.year, organization.baseCurrency);
  const previous = await buildYearModel(context, module, input.year - 1, organization.baseCurrency);
  const form = current.form;

  const sumPieces = (model: YearModel, lineKey: string): number => model.pieces.filter((piece) => piece.lineKey === lineKey).reduce((sum, piece) => sum + piece.amount, 0);
  const nameOf = (accountId: string): string => current.accounts.get(accountId)?.name ?? previous.accounts.get(accountId)?.name ?? accountId;
  const pieceKey = (piece: Piece): string => `${piece.accountId}|${piece.part}`;

  const lines: ReportOutput['lines'] = (form?.lines ?? []).map((line) => {
    const mine = current.pieces.filter((piece) => piece.lineKey === line.lineKey);
    const before = previous.pieces.filter((piece) => piece.lineKey === line.lineKey);
    const byKey = new Map<string, { accountId: string; name: string; part: ReportPart; amount: number; previousAmount: number }>();
    // Several pieces can share an account and a part (one per entry under the gross VAT method): they add up.
    for (const piece of mine) {
      const known = byKey.get(pieceKey(piece));
      if (known !== undefined) known.amount += piece.amount;
      else byKey.set(pieceKey(piece), { accountId: piece.accountId, name: nameOf(piece.accountId), part: piece.part, amount: piece.amount, previousAmount: 0 });
    }
    for (const piece of before) {
      const known = byKey.get(pieceKey(piece));
      if (known !== undefined) known.previousAmount += piece.amount;
      else byKey.set(pieceKey(piece), { accountId: piece.accountId, name: nameOf(piece.accountId), part: piece.part, amount: 0, previousAmount: piece.amount });
    }
    return {
      lineKey: line.lineKey,
      section: line.section,
      labels: { ...line.labels },
      mandatory: form?.mandatoryLines.includes(line.lineKey) ?? false,
      vatPresentation: line.lineKey === form?.vatNetPresentation?.received || line.lineKey === form?.vatNetPresentation?.paid,
      kept: line.kept,
      source: { citation: line.source.citation, url: line.source.url },
      amount: sumPieces(current, line.lineKey),
      previousAmount: sumPieces(previous, line.lineKey),
      accounts: [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name) || a.part.localeCompare(b.part)),
    };
  });

  const unassigned: ReportOutput['unassigned'] = [];
  for (const account of current.accounts.values()) {
    if ((account.kind !== 'income' && account.kind !== 'expense') || current.lineOfAccount.has(account.id)) continue;
    const amount = current.unassigned.get(account.id) ?? 0;
    const previousAmount = previous.accountAmounts.get(account.id) ?? 0;
    if (amount === 0 && previousAmount === 0) continue;
    unassigned.push({ accountId: account.id, name: account.name, kind: account.kind, origin: account.imported ? 'import' : 'native', archived: !account.active, amount, previousAmount });
  }
  unassigned.sort((a, b) => a.name.localeCompare(b.name));

  const vatParts: Array<[ReportPart, keyof YearModel['vat']]> = [
    ['vat_received', 'received'],
    ['vat_paid', 'paid'],
    ['tax_office_payment', 'taxOfficePayment'],
    ['tax_office_credit', 'taxOfficeCredit'],
  ];
  const vat: ReportOutput['vat'] = vatParts
    .map(([partKey, field]) => ({ part: partKey, amount: current.vat[field], previousAmount: previous.vat[field] }))
    .filter((entry) => current.treatment === 'gross' || entry.amount !== 0 || entry.previousAmount !== 0);

  const pair = (key: keyof YearModel['totals']): { amount: number; previousAmount: number } => ({ amount: current.totals[key], previousAmount: previous.totals[key] });
  const totals = { income: pair('income'), expenses: pair('expenses'), result: pair('result'), corrections: pair('corrections'), resultAfterCorrections: pair('resultAfterCorrections') };

  // The depreciation of the year that is planned and not posted; the memory-only units of work of the tests have no asset store.
  const planned = context.tx.tryGet?.(ASSET_STORE) === undefined ? { amount: 0, assets: 0 } : await unpostedDepreciation(context, countries, input.year, `${input.year}-12-31`);

  let allowanceProposal: ReportOutput['allowanceProposal'] = null;
  if (form?.allowance !== undefined && totals.resultAfterCorrections.amount > 0) {
    allowanceProposal = { lineKey: form.allowance.lineKey, amount: Math.min(form.allowance.capAmount, shareOf(totals.resultAfterCorrections.amount, form.allowance.rateBp)) };
  }

  const notes: ReportOutput['notes'] = ['figures_for_typing'];
  if (form === undefined) notes.push('no_form_for_year');
  else if (form.status === 'assumed') notes.push('form_assumed');
  if (form !== undefined && previous.form === undefined) notes.push('previous_year_without_form');
  if (planned.amount > 0) notes.push('planned_depreciation');
  if (current.treatment === 'gross' && form?.vatNetPresentation !== undefined) notes.push('non_deductible_input_tax_in_vat_paid');
  if (current.uncorrectedShares.length > 0) notes.push('non_deductible_without_correction_line');
  if (unassigned.length > 0) notes.push('unassigned_accounts');

  return {
    year: input.year,
    currency: organization.baseCurrency,
    form: form === undefined ? null : { key: form.formKey, version: form.version, status: form.status, assumedFrom: form.assumedFrom ?? null, filingPortal: form.filingPortal ?? null, vatPaid: form.vatNetPresentation === undefined ? null : { lineKey: form.vatNetPresentation.paid, citation: form.vatNetPresentation.source.citation }, usualCategories: { ...form.residualCategories } },
    profitVatTreatment: current.treatment,
    lines,
    unassigned,
    vat,
    totals,
    plannedDepreciation: { amount: planned.amount, assets: planned.assets },
    allowanceProposal,
    notes,
  };
}

const CURSOR = /^(\d{4}-\d{2}-\d{2}):(\d+):(\d+)$/;
const cursorOf = (line: LinePosition): string => `${line.entryDate}:${line.sequenceNo}:${line.position}`;
const afterOf = (cursor: string | undefined): LinePosition | undefined => {
  if (cursor === undefined) return undefined;
  const match = CURSOR.exec(cursor);
  if (match === null) throw new LedgerError('not_found', 'The cursor is not one this command gave.');
  return { entryDate: match[1] as string, sequenceNo: Number(match[2]), position: Number(match[3]) };
};
const isAfter = (line: LinePosition, after: LinePosition): boolean =>
  line.entryDate > after.entryDate ||
  (line.entryDate === after.entryDate && (line.sequenceNo > after.sequenceNo || (line.sequenceNo === after.sequenceNo && line.position > after.position)));

/** Which ledger lines stand behind a form line or an account, and what the report makes of each. */
async function linesOf(
  context: HandlerContext,
  countries: CountryRegistry,
  input: { year: number; lineKey?: string | undefined; accountId?: string | undefined; part?: ReportPart | undefined; limit: number; cursor?: string | undefined },
): Promise<{ lines: LineOutput[]; nextCursor: string | null; total: { count: number; amount: number } }> {
  const organization = await organizationOf(context);
  const module = countries.get(organization.country);
  const model = await buildYearModel(context, module, input.year, organization.baseCurrency);
  const ledger = context.tx.get(LEDGER_STORE);
  const nameOf = (accountId: string): string => model.accounts.get(accountId)?.name ?? accountId;
  if ((input.lineKey === undefined) === (input.accountId === undefined)) {
    throw new LedgerError('not_found', 'Give exactly one of lineKey and accountId.');
  }
  if (input.lineKey !== undefined && !(model.form?.lines ?? []).some((line) => line.lineKey === input.lineKey)) {
    throw new LedgerError('not_found', `The form of ${input.year} has no line ${input.lineKey}.`);
  }
  if (input.accountId !== undefined && !model.accounts.has(input.accountId)) throw new LedgerError('unknown_account', `No account ${input.accountId}.`);

  // The pieces in scope decide which accounts are read and what the total is.
  const wanted = (piece: Piece): boolean =>
    (input.lineKey === undefined ? piece.accountId === input.accountId : piece.lineKey === input.lineKey) && (input.part === undefined || piece.part === input.part);
  const pieces = model.pieces.filter(wanted);
  // An unassigned account has no piece: its lines are shown as category lines.
  const unassignedScope = input.accountId !== undefined && model.unassigned.has(input.accountId) && (input.part === undefined || input.part === 'category');
  // Rows are listed once per ledger line: for an account with a category piece the share piece is the same lines again and does not count.
  const categoryAccounts = new Set(pieces.filter((piece) => piece.part === 'category').map((piece) => piece.accountId));
  const total = {
    count: 0,
    amount: pieces.filter((piece) => !(piece.part === 'non_deductible_share' && categoryAccounts.has(piece.accountId) && input.lineKey === undefined)).reduce((sum, piece) => sum + piece.amount, 0) + (unassignedScope ? (model.unassigned.get(input.accountId as string) ?? 0) : 0),
  };

  const categoryParts = new Set<ReportPart>(['category', 'non_deductible_share']);
  const accountParts = new Map<string, Set<ReportPart>>();
  for (const piece of pieces) {
    if (!categoryParts.has(piece.part)) continue;
    accountParts.set(piece.accountId, (accountParts.get(piece.accountId) ?? new Set()).add(piece.part));
  }
  if (unassignedScope) accountParts.set(input.accountId as string, new Set<ReportPart>(['category']));
  const accountIds = [...accountParts.keys()];
  const wantedVatParts = new Set(pieces.filter((piece) => !categoryParts.has(piece.part) && piece.part !== 'vat_paid_non_deductible').map((piece) => piece.part));
  // The tax of expense lines that moved to the line of VAT paid: those lines are listed again under that part, with the tax as amount.
  const movedAccounts = new Set(pieces.filter((piece) => piece.part === 'vat_paid_non_deductible').map((piece) => piece.accountId));
  const movedByLine = new Map([...model.nonDeductibleLines, ...model.owedLines].map((line) => [`${line.entryId}|${line.position}`, line.nonDeductibleTax]));
  const after = afterOf(input.cursor);
  const range = { from: `${input.year}-01-01`, to: `${input.year}-12-31` };

  const fromRows = await ledger.accountLinesPage(accountIds, range, { limit: input.limit + 1, ...(after !== undefined && { after }), currency: organization.baseCurrency });
  total.count += fromRows.total;
  const toOutput = (line: AccountLine, partOf: ReportPart | null, amount: number): LineOutput => ({
    entryId: line.entryId,
    entryDate: line.entryDate,
    sequenceNo: line.sequenceNo,
    description: line.description,
    accountId: line.accountId,
    accountName: nameOf(line.accountId),
    amount,
    part: partOf,
    sourceType: line.sourceType,
    sourceId: line.sourceId,
    receiptId: line.receiptId ?? (line.sourceType === 'receipt' ? line.sourceId : null),
    documentId: line.documentId ?? (line.sourceType === 'document' ? line.sourceId : null),
  });
  const items: Array<{ position: LinePosition; line: LineOutput }> = [];
  for (const line of fromRows.lines) {
    const account = model.accounts.get(line.accountId);
    const sign = account?.kind === 'income' ? -1 : 1;
    const parts = accountParts.get(line.accountId) ?? new Set<ReportPart>(['category']);
    // An account that has both a line and a correction share shows its lines once, as `category` unless only the share is asked for.
    const partOf: ReportPart = parts.has('category') ? 'category' : 'non_deductible_share';
    // A line whose input tax moved, or that holds owed tax, shows the rest under `category`; asked for the share only, the whole line (the share is taken from it).
    const moved = partOf === 'category' ? (movedByLine.get(`${line.entryId}|${line.position}`) ?? 0) : 0;
    items.push({ position: line, line: toOutput(line, partOf, sign * (line.amount - moved)) });
  }
  if (movedAccounts.size > 0) {
    for (const line of model.nonDeductibleLines) {
      if (!movedAccounts.has(line.accountId)) continue;
      if (input.accountId !== undefined && line.accountId !== input.accountId) continue;
      total.count += 1;
      if (after !== undefined && !isAfter(line, after)) continue;
      items.push({ position: line, line: toOutput(line, 'vat_paid_non_deductible', line.nonDeductibleTax) });
    }
  }
  if (wantedVatParts.size > 0) {
    // VAT lines are few (a year's sales and purchases); they are filtered here and merged into the page by their position.
    for (const classified of model.vatLines) {
      if (classified.part === null || !wantedVatParts.has(classified.part)) continue;
      if (input.accountId !== undefined && classified.line.accountId !== input.accountId) continue;
      if (input.lineKey !== undefined && !pieces.some((piece) => piece.part === classified.part)) continue;
      total.count += 1;
      if (after !== undefined && !isAfter(classified.line, after)) continue;
      items.push({ position: classified.line, line: toOutput(classified.line, classified.part, classified.amount) });
    }
  }
  items.sort((a, b) => a.position.entryDate.localeCompare(b.position.entryDate) || a.position.sequenceNo - b.position.sequenceNo || a.position.position - b.position.position);
  let cut = input.limit;
  // Two rows can stand for one ledger line (its net and its moved tax): a page does not end between them, the cursor would skip the second.
  while (cut < items.length && cut > 0 && cursorOf((items[cut] as (typeof items)[number]).position) === cursorOf((items[cut - 1] as (typeof items)[number]).position)) cut += 1;
  const page = items.slice(0, cut);
  const last = page.at(-1);
  return { lines: page.map((item) => item.line), nextCursor: items.length > cut && last !== undefined ? cursorOf(last.position) : null, total };
}

export function registerAnnualReportCommands(registry: CommandRegistry, countries: CountryRegistry, options: AnnualReportCommandOptions = {}): void {
  registry.register(
    defineCommand({
      name: 'account.set_report_category',
      description:
        'Choose the category an income or expense account counts under in the annual report (annual_report.get), for an account that has no category of its own: one a person made, or an imported account of a closed year. ' +
        '`reportsAs` is the template key of a category of the country (see the chart template of the country); null takes the choice back. ' +
        'Refused with account_is_system (a system account), account_has_template_category (the account has a template key of its own), unknown_report_category (no such category, or one that feeds no form line) ' +
        'and report_category_kind_mismatch (an income category for an expense account or the other way round). Allowed on archived and imported accounts.',
      input: z.object({ accountId: id, reportsAs: z.string().min(1).max(96).nullable() }),
      output: z.object({ accountId: id, reportsAs: z.string().nullable() }),
      scope: 'ledger:post',
      risk: 'draft',
      inverse: 'account.set_report_category',
      handler: async ({ accountId, reportsAs }, context) => {
        const ledger = context.tx.get(LEDGER_STORE);
        const account = (await ledger.listAccounts({ activeOnly: false })).find((candidate) => candidate.id === accountId);
        if (account === undefined) throw new LedgerError('unknown_account', `No account ${accountId}.`);
        if (account.systemRole !== null) throw new LedgerError('account_is_system', `The account "${account.name}" is a system account; it has no place in the annual report.`);
        if (account.templateKey !== null) {
          throw new LedgerError('account_has_template_category', `The account "${account.name}" comes from the chart template and counts under its own category.`);
        }
        if (account.kind !== 'income' && account.kind !== 'expense') {
          throw new LedgerError('report_category_kind_mismatch', `The account "${account.name}" is a ${account.kind} account; only income and expense accounts are in the annual report.`);
        }
        if (reportsAs !== null) {
          const organization = await organizationOf(context);
          const module = countries.get(organization.country);
          const asked = context.now.toISOString().slice(0, 10);
          // The categories are looked up within the knowledge range of the module (after its end the last known template holds).
          const today = asked < module.meta.knowledgeFrom ? module.meta.knowledgeFrom : asked > module.meta.knowledgeUntil ? module.meta.knowledgeUntil : asked;
          const periods = await context.tx.get(TAX_PROFILE_STORE).list();
          const category = templateOn(module, schemeKeyAt(periods, module, today), today).find((candidate) => candidate.key === reportsAs);
          if (category === undefined || category.systemRole !== undefined || (category.reportLines ?? []).length === 0) {
            throw new LedgerError('unknown_report_category', `"${reportsAs}" is not a category of the chart of ${organization.country} that feeds a line of the annual report.`);
          }
          if (category.kind !== account.kind) {
            throw new LedgerError('report_category_kind_mismatch', `"${reportsAs}" is an ${category.kind} category and the account "${account.name}" an ${account.kind} account.`);
          }
        }
        const updated = await ledger.setReportCategory(accountId, reportsAs);
        return { accountId: updated.id, reportsAs: updated.reportsAs };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'annual_report.get',
      description:
        'The annual profit report of a calendar year for typing into the tax authority\'s online form; nothing is transmitted (ADR-0051). Base currency, posted entries by entry date (under cash-basis accounting the payment date). ' +
        'Returns the form of the year (`form`; null for a year the country module does not know, with note no_form_for_year and no lines: every account is then in `unassigned`), the VAT treatment, ' +
        'the lines in form order with their amount, the amount of the year before and the accounts behind them (`part`: category, non_deductible_share for the part of a partly deductible expense that is added to the correction line, ' +
        'vat_received, vat_paid, tax_office_payment, tax_office_credit for the net presentation of the VAT under the gross treatment, ' +
        'and vat_paid_non_deductible: under the gross treatment the input tax that was not deducted and sits in an expense line is counted in the line of VAT paid, not in the line of the expense; its account is the expense account), `unassigned` (income and expense accounts with an amount and no line; they count in the profit; ' +
        'give one a category with account.set_report_category), the totals, the planned depreciation that is not posted yet, a proposal for the basic allowance and notes (codes). ' +
        'Amounts are positive as typed into the form: income, expense and a correction that raises the profit are positive. `totals.result` equals the profit of overview.get for the year; `totals.resultAfterCorrections` adds the corrections. ' +
        'A line with `kept` false is not filled from the books.',
      input: z.object({ year }),
      output: reportOutput,
      scope: 'ledger:read',
      risk: 'read',
      handler: (input, context) => reportOf(context, countries, input),
    }),
  );

  registry.register(
    defineCommand({
      name: 'annual_report.lines',
      description:
        'The ledger lines behind a line of the annual report (`lineKey`) or one account (`accountId`), exactly one of the two, for a calendar year, by entry date, sequence number and position, paged (`cursor` from `nextCursor`, `limit` at most 200). ' +
        '`part` narrows to one part of the figure (category, non_deductible_share, vat_received, vat_paid, vat_paid_non_deductible, tax_office_payment, tax_office_credit). A line of an expense account whose input tax moved shows its net under category and its tax once more under vat_paid_non_deductible. `amount` is in the sign of the report. ' +
        'For non_deductible_share the lines are the whole lines of the partly deductible account; their sum is more than the share that the figure holds. `total` has the number of lines and the figure of the scope as annual_report.get shows it. ' +
        'The VAT lines of an entry that nets to zero (a reverse charge with deduction) are not part of any figure and are not listed.',
      input: z.object({
        year,
        lineKey: z.string().min(1).max(20).optional(),
        accountId: id.optional(),
        part: part.optional(),
        limit: z.int().min(1).max(200).default(50),
        cursor: z.string().max(40).optional(),
      }),
      output: z.object({ lines: z.array(lineOutput), nextCursor: z.string().nullable(), total: z.object({ count: z.int(), amount: z.int() }) }),
      scope: 'ledger:read',
      risk: 'read',
      handler: (input, context) => linesOf(context, countries, input),
    }),
  );

  registry.register(
    defineCommand({
      name: 'annual_report.export',
      description:
        'The annual report of a calendar year as a file: `pdf` (title, organization and date of creation, the lines with amount and previous year, the accounts without a line, the totals, the notes as footnotes) or `csv` ' +
        '(UTF-8 with a byte order mark, semicolon, decimal comma in German and dot in English). The rows are those of annual_report.get; lines MARIE does not keep are listed as such at the end. ' +
        'Returns the bytes (base64); nothing is stored. The figures are for typing into the online form; nothing is transmitted. Refused with pdf_not_available where this server cannot draw PDF.',
      input: z.object({ year, format: z.enum(['pdf', 'csv']), locale: z.enum(['de', 'en']).default('de') }),
      output: z.object({ fileName: z.string(), mimeType: z.enum(['application/pdf', 'text/csv']), sha256: z.string(), size: z.int(), contentBase64: z.string() }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        if (input.format === 'pdf' && options.pdf === undefined) throw new LedgerError('pdf_not_available', 'This server cannot draw the report as a PDF.');
        const report = await reportOf(context, countries, input);
        const data: ReportData = { ...report, unassigned: report.unassigned, totals: report.totals };
        let bytes: Uint8Array;
        if (input.format === 'csv') {
          bytes = new TextEncoder().encode(reportCsv(data, input.locale));
        } else {
          const organization = await organizationOf(context);
          const document = reportPdfDocument(data, { locale: input.locale, organizationName: organization.name ?? '', createdAt: context.now });
          try {
            bytes = await (options.pdf as RegisterPdfRenderer).render(document);
          } catch (error) {
            throw new LedgerError('render_failed', `The report could not be drawn (${error instanceof Error ? error.message : String(error)}).`);
          }
        }
        return {
          fileName: reportFileName(report.form?.key ?? null, input.year, input.format),
          mimeType: input.format === 'pdf' ? ('application/pdf' as const) : ('text/csv' as const),
          sha256: createHash('sha256').update(bytes).digest('hex'),
          size: bytes.length,
          contentBase64: Buffer.from(bytes).toString('base64'),
        };
      },
    }),
  );
}
