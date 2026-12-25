/**
 * The overview: one read command over the ledger, the invoices, the receipts and the bank, for the first page of the app
 * ("how is the year going, what belongs to the tax office, who owes me money, what waits for me"). It lives here, in the
 * composition root, because it reads across areas that do not know each other. Read-only; every number is a count or a sum
 * from one aggregate query of the area, never a page through a list.
 *
 * Scope: `ledger:read`. A section whose own scope the caller lacks is null (invoices need `invoices:read`; in `todo` the
 * receipt counts need `receipts:read`, the bank counts `bank:read`).
 *
 * Approvals are not here: the pending actions of agents are the business of the person who signed in, not of the books, and
 * a command cannot reach the store of pending actions. The web page asks the approvals endpoint for that count.
 */
import { BANK_STATEMENT_STORE } from '@marie/bank';
import { defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { DOCUMENT_STORE } from '@marie/invoicing';
import { BANK_ACCOUNT_STORE, LEDGER_STORE, type LedgerRepository, ORGANIZATION_STORE, TAX_PROFILE_STORE, carryOverDateOf, unpostedDepreciation, profitOfRange, periodStateOutput, vatPeriodState, vatReturnPeriodsAround } from '@marie/ledger';
import { RECEIPT_STORE, seriesHintsOf } from '@marie/receipts';
import { z } from 'zod';
import { monitorListOutput, monitorsOf } from './monitors.js';

const minor = z.int();
const isoDate = z.iso.date();

const overviewOutput = z.object({
  on: isoDate,
  year: z.int(),
  currency: z.string(),
  /** From 1 January of the year to `on`, posted entries only, before the corrections of the tax return; VAT per the tax profile's treatment (`profitVatTreatment`). */
  profit: z.object({
    income: minor,
    expenses: minor,
    /** `income - expenses`; under the gross treatment also less the signed VAT lines (VAT received is income, VAT paid an expense). */
    result: minor,
    /** The treatment of VAT in the profit that applies on `on` (tax profile). */
    profitVatTreatment: z.enum(['gross', 'net']),
    from: isoDate,
    to: isoDate,
    /** The depreciation planned for the year that `expenses` does not hold yet (ADR-0028): the plan less the posted entries dated up to the day (they are dated 31 December). Zero without assets or once it is in `expenses`. */
    plannedDepreciation: minor,
    /** `result` less `plannedDepreciation`: the profit as it will stand once the depreciation of the year is posted. */
    resultAfterPlanned: minor,
  }),
  vat: z.object({
    /** What the organization owes the tax office by the posted entries from the carry-over date on (all of them without one); negative: a credit. */
    position: minor,
    /** The running period and the three before it that are not submitted (nor filed in another system), oldest first; periods that end before the carry-over date are left out. Empty without a filing frequency. */
    periods: z.array(
      z.object({
        period: periodStateOutput.shape.period,
        from: isoDate,
        to: isoDate,
        dueDate: isoDate.nullable(),
        state: periodStateOutput.shape.state,
        payable: minor.nullable(),
        /** The due date is before `on` and the state is `figures` or `prepared` (not submitted). */
        overdue: z.boolean(),
      }),
    ),
  }),
  /** What the country module of the organization knows: the last day of its rules, and whether that day is near (from 1 November of its year). */
  knowledge: z.object({
    /** ISO code of the country module. */
    country: z.string(),
    until: isoDate,
    endingSoon: z.boolean(),
  }),
  /** Null without the scope `invoices:read`. */
  invoices: z
    .object({
      openCount: z.int(),
      openAmount: minor,
      overdueCount: z.int(),
      overdueAmount: minor,
      /** Open invoices in another currency than the organization's; they are not in the figures above. */
      otherCurrencies: z.int(),
    })
    .nullable(),
  /** Counts of what waits; a count the caller may not see is null. */
  todo: z.object({
    /** Receipts in the inbox or in review. */
    receiptsToReview: z.int().nullable(),
    /** Receipts that are ready and have no booking draft yet; the drafts are counted in journalDrafts. */
    receiptsToBook: z.int().nullable(),
    /** Bank transactions not covered by links to entries yet. */
    bankOpen: z.int().nullable(),
    /** Bank transactions covered by a draft entry that is not posted yet. */
    bankDrafted: z.int().nullable(),
    /** Journal entries still in draft. */
    journalDrafts: z.int(),
    /** Assets whose depreciation for the year is not posted yet; counted from 1 December of the year on, zero before. */
    depreciationToPost: z.int(),
    /** The previous calendar year while it is still open and has posted entries, from 1 January to 30 June (ADR-0051); else null. */
    yearToClose: z.int().nullable(),
  }),
  /**
   * The threshold monitors of the country on `on` (`monitor.list`, ADR-0051 slice 4); null without a tax profile, for a country without monitors and outside the knowledge range
   * of its module.
   */
  monitors: monitorListOutput.shape.monitors.nullable(),
  /**
   * Counts of the hints about the receipts of recurring bills (`receipt_series.hints`, ADR-0044); null without `receipts:read`.
   * The lists themselves are the business of that command.
   */
  seriesHints: z
    .object({
      /** Receipts of a series, neither booked nor rejected, whose due date lies more than `overdueAfterDays` days back. */
      overdue: z.int(),
      overdueAfterDays: z.int(),
      /** Receipts of a series of the kind per_period that wait for their document. */
      waitingForDocument: z.int(),
      /** Running series whose three newest receipts are all overdue. */
      stalled: z.int(),
    })
    .nullable(),
});

export type Overview = z.output<typeof overviewOutput>;

/**
 * Whether the rules of the country module end soon: from 1 November of the year of `knowledgeUntil` on (a module whose knowledge
 * ends on 31 December asks for an update before the turn of the year). Also true once the day lies after the end.
 */
export function knowledgeEndsSoon(knowledgeUntil: string, on: string): boolean {
  return on >= `${knowledgeUntil.slice(0, 4)}-11-01`;
}

/** The previous calendar year, from 1 January to 30 June of the next one, while it has posted entries and is not closed (ADR-0051). */
async function yearToCloseOf(ledger: LedgerRepository, on: string): Promise<number | null> {
  if (on.slice(5) > '06-30') return null;
  const previous = Number(on.slice(0, 4)) - 1;
  if (!(await ledger.postedEntryYears()).includes(previous)) return null;
  const stored = (await ledger.listFiscalYears()).find((entry) => entry.year === previous);
  return stored?.status === 'closed' ? null : previous;
}

const todayOf = (context: HandlerContext): string => context.now.toISOString().slice(0, 10);

export function registerOverviewCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'overview.get',
      description:
        'The overview of the books on a day (default: today): the profit of the year so far (income and expenses on the accounts of those kinds; VAT follows the tax profile: under the net treatment VAT payments and credits are no income or expense, under the gross treatment the VAT lines count, see profitVatTreatment; ' +
        'posted entries only, from 1 January to the day, before the corrections of the tax return: the deductible share of an expense is not applied; plannedDepreciation is the depreciation of the assets planned for the year that the expenses do not hold yet (not posted, or posted with a date after the day), and resultAfterPlanned is the result less that), ' +
        'what the organization owes the tax office (from the posted VAT accounts from the carry-over date of an import on, ADR-0027, so the VAT carried over counts and the imported years do not; negative: a credit) with the running period of the periodic VAT return and the three before it that are not submitted ' +
        '(due date, estimated amount payable, state, overdue), the open and overdue invoices (null without the scope invoices:read), and counts of what waits: receipts to review and to book (null without receipts:read), ' +
        'open and drafted bank transactions (null without bank:read), journal drafts, monitors (the threshold monitors of monitor.list; null without a tax profile or a country with none), seriesHints (the counts of receipt_series.hints: overdue receipts of recurring bills, those waiting for their document, stalled series; null without receipts:read), and from 1 December the number of assets whose depreciation of the year is not posted (depreciationToPost), and from 1 January to 30 June yearToClose, the previous year while it has posted entries and is not closed (null otherwise). Amounts are minor units of the currency of the organization. Read-only.',
      input: z.object({ on: isoDate.optional() }),
      output: overviewOutput,
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const scopes = context.actor.scopes;
        const on = input.on ?? todayOf(context);
        const year = Number(on.slice(0, 4));
        const organization = await context.tx.get(ORGANIZATION_STORE).get();
        if (organization === undefined) throw new Error('The organization does not exist.');
        const currency = organization.baseCurrency;
        const ledger = context.tx.get(LEDGER_STORE);

        // Profit: income and expenses on the accounts of those kinds, in the currency of the organization; under the gross treatment of
        // the tax profile the VAT lines count as well (profitOfRange).
        const from = `${year}-01-01`;
        const profit = await profitOfRange(ledger, context.tx.get(TAX_PROFILE_STORE), { from, to: on }, currency);
        const { income, expenses } = profit;

        // The position at the tax office: the credit balance of the VAT payable account less the debit balance of input VAT.
        const accounts = await ledger.listAccounts({ activeOnly: false });
        const payableId = accounts.find((account) => account.systemRole === 'vat_payable')?.id;
        const inputId = accounts.find((account) => account.systemRole === 'vat_input')?.id;
        // From the carry-over date on (ADR-0027): the imported years count no more, the opening lines of the periods filed elsewhere do.
        const carryOver = await carryOverDateOf(context);
        let position = 0;
        for (const movement of await ledger.accountMovements(carryOver === null ? {} : { from: carryOver })) {
          if (movement.currency !== currency) continue;
          if (movement.accountId === payableId || movement.accountId === inputId) position -= movement.balance;
        }

        const frequency = (await context.tx.get(TAX_PROFILE_STORE).at(on))?.vatFilingFrequency;
        const periods = [];
        if (frequency === 'monthly' || frequency === 'quarterly') {
          const module = countries.get(organization.country);
          for (const period of vatReturnPeriodsAround(frequency === 'monthly' ? 'month' : 'quarter', on)) {
            const state = await vatPeriodState(period, context, countries, module);
            if (carryOver !== null && state.to < carryOver) continue;
            if (state.state === 'submitted' || state.state === 'external' || state.state === 'unavailable') continue;
            periods.push({
              period: state.period,
              from: state.from,
              to: state.to,
              dueDate: state.dueDate,
              state: state.state,
              payable: state.payable,
              overdue: state.dueDate !== null && state.dueDate < on && (state.state === 'figures' || state.state === 'prepared'),
            });
          }
        }

        let invoices: Overview['invoices'] = null;
        if (scopes.has('invoices:read')) {
          const totals = await context.tx.get(DOCUMENT_STORE).openTotals(on);
          const own = totals.find((entry) => entry.currency === currency);
          invoices = {
            openCount: own?.openCount ?? 0,
            openAmount: own?.openAmount ?? 0,
            overdueCount: own?.overdueCount ?? 0,
            overdueAmount: own?.overdueAmount ?? 0,
            otherCurrencies: totals.filter((entry) => entry.currency !== currency).reduce((sum, entry) => sum + entry.openCount, 0),
          };
        }

        const receipts = scopes.has('receipts:read') ? await context.tx.get(RECEIPT_STORE).countByStatus() : undefined;
        const receiptDrafts = receipts === undefined ? 0 : await context.tx.get(RECEIPT_STORE).countBookingDrafts();
        let bankOpen: number | null = null;
        let bankDrafted: number | null = null;
        if (scopes.has('bank:read')) {
          const bankAccounts = await context.tx.get(BANK_ACCOUNT_STORE).list();
          const startDates = new Map(bankAccounts.map((account) => [account.id, account.startDate]));
          const coverage = await context.tx.get(BANK_STATEMENT_STORE).coverage(bankAccounts.map((account) => account.id), startDates);
          bankOpen = coverage.reduce((sum, entry) => sum + entry.openCredits.count + entry.openDebits.count, 0);
          bankDrafted = coverage.reduce((sum, entry) => sum + entry.draftedCredits.count + entry.draftedDebits.count, 0);
        }

        let seriesHints: Overview['seriesHints'] = null;
        if (scopes.has('receipts:read')) {
          const hints = await seriesHintsOf(context, on);
          seriesHints = { overdue: hints.overdue.count, overdueAfterDays: hints.overdueAfterDays, waitingForDocument: hints.waitingForDocument.count, stalled: hints.stalled.count };
        }

        const knowledgeMeta = countries.get(organization.country).meta;
        const knowledgeUntil = knowledgeMeta.knowledgeUntil;
        const unposted = await unpostedDepreciation(context, countries, year, on);

        return {
          on,
          year,
          currency,
          profit: { income, expenses, result: profit.result, profitVatTreatment: profit.profitVatTreatment, from, to: on, plannedDepreciation: unposted.notYetInProfit, resultAfterPlanned: profit.result - unposted.notYetInProfit },
          vat: { position, periods },
          knowledge: { country: knowledgeMeta.code, until: knowledgeUntil, endingSoon: knowledgeEndsSoon(knowledgeUntil, on) },
          invoices,
          todo: {
            receiptsToReview: receipts === undefined ? null : (receipts.inbox ?? 0) + (receipts.needs_review ?? 0),
            receiptsToBook: receipts === undefined ? null : (receipts.ready ?? 0) - receiptDrafts,
            bankOpen,
            bankDrafted,
            journalDrafts: await ledger.countEntries('draft'),
            depreciationToPost: on >= `${year}-12-01` ? unposted.assets : 0,
            yearToClose: await yearToCloseOf(ledger, on),
          },
          seriesHints,
          monitors: (await monitorsOf(context, countries, on))?.monitors ?? null,
        };
      },
    }),
  );
}
