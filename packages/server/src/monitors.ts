/**
 * The threshold monitors (ADR-0051, slice 4): the core measures turnover and cash received, the country module evaluates (`thresholds` of the
 * module). The measures are composed here, in the composition root, because they read invoices, receipts and the ledger, which do not know
 * each other:
 *
 * - issued invoices and credit notes by the day of the supply (the last service day; an advance invoice counts when issued), per line tax code and income
 *   account; a final invoice, or a regular one that deducts, counts what it adds; a cancelled invoice counts for nothing (it nets out with its cancellation
 *   document, at the day of its own supply); only documents in the base currency;
 * - income receipts (ready, booked, imported) by their supply date, else the document date, per line, base currency only;
 * - income booked without a document (entries that no document or receipt stands behind: a booking at a bank transaction, a year imported as closed) by
 *   entry date, tax code of the line if it has a country code (the `imported` code counts as none); basis `payment`;
 * - cash: debits to the system account `cash` in entries that also book income, per month.
 *
 * A monitor never changes the tax profile. Scope of the command: `ledger:read` (every figure is a sum the ledger holds as well).
 */
import { defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { DOCUMENT_STORE } from '@marie/invoicing';
import { IMPORTED_TAX_CODE, LEDGER_STORE, ORGANIZATION_STORE, TAX_PROFILE_STORE } from '@marie/ledger';
import { RECEIPT_STORE } from '@marie/receipts';
import { z } from 'zod';

// The measures' types come from the country module's interface (the server does not depend on the country API package).
type MonitorInput = Parameters<ReturnType<CountryRegistry['get']>['thresholds']['evaluate']>[1];
type MonitorTurnoverRow = MonitorInput['turnover'][number];
type MonitorCashRow = MonitorInput['cash'][number];

const isoDate = z.iso.date();

const sourceOutput = z.object({ citation: z.string(), url: z.string(), checkedOn: isoDate, reviewedByTaxAdvisor: z.boolean() });

export const monitorOutput = z.object({
  /** Key of the monitor, e.g. `AT:small_business_turnover`. */
  key: z.string(),
  /** Short names by locale (`de-AT`, `en`). */
  labels: z.record(z.string(), z.string()),
  /** `ok`; `near` (from 80 % of a limit); `tolerance` (above the limit, inside a tolerance the law gives); `exceeded`; `info` (no limit is at stake). */
  state: z.enum(['ok', 'near', 'tolerance', 'exceeded', 'info']),
  /** The figure that is compared with the limit, minor units of `currency`. */
  amount: z.int(),
  limit: z.int(),
  /** `limit - amount`; negative above the limit. */
  distance: z.int(),
  currency: z.string(),
  /** Key of the sentence that explains the state. */
  messageKey: z.string(),
  /** Figures and findings behind the state: amounts in minor units, counts, ISO dates or months (`YYYY-MM`), flags, short codes. */
  facts: z.array(z.object({ key: z.string(), value: z.union([z.string(), z.number(), z.boolean()]) })),
  /** Codes of what the figure does not know. */
  unknowns: z.array(z.string()),
  /** What follows from the state; `from` is the day it starts, null where that is not known. */
  consequence: z.object({ key: z.string(), from: isoDate.nullable() }).nullable(),
  sources: z.array(sourceOutput),
});

export const monitorListOutput = z.object({
  on: isoDate,
  country: z.string(),
  currency: z.string(),
  monitors: z.array(monitorOutput),
});

export type MonitorList = z.output<typeof monitorListOutput>;
export type MonitorOutput = z.output<typeof monitorOutput>;

/** The monitors of the organization's country on a day, or null: the country declares none, no tax profile exists, or the day is outside the knowledge of the module. */
export async function monitorsOf(context: HandlerContext, countries: CountryRegistry, on: string): Promise<MonitorList | null> {
  const organization = await context.tx.get(ORGANIZATION_STORE).get();
  if (organization === undefined) throw new Error('The organization does not exist.');
  const module = countries.get(organization.country);
  const periods = await context.tx.get(TAX_PROFILE_STORE).list();
  const first = periods[0];
  if (first === undefined) return null;
  const profile = (await context.tx.get(TAX_PROFILE_STORE).at(on)) ?? (on < first.validFrom ? first : periods[periods.length - 1]);
  if (profile === undefined) return null;
  const declared = module.thresholds.monitors(profile.vatScheme);
  if (declared.length === 0) return null;

  const year = Number(on.slice(0, 4));
  const range = { from: `${year - 2}-01-01`, to: on };
  const currency = organization.baseCurrency;
  const ledger = context.tx.get(LEDGER_STORE);
  const accounts = new Map((await ledger.listAccounts({ activeOnly: false })).map((account) => [account.id, account.templateKey ?? account.reportsAs]));
  const categoryOf = (accountId: string | null): string | null => (accountId === null ? null : (accounts.get(accountId) ?? null));

  const turnover: MonitorTurnoverRow[] = [];
  let foreignCurrencyDocuments = 0;
  const documents = context.tx.tryGet?.(DOCUMENT_STORE);
  if (documents !== undefined) {
    const measured = await documents.turnoverByMonth(range, currency);
    foreignCurrencyDocuments += measured.foreignCurrencyDocuments;
    for (const row of measured.rows) turnover.push({ year: row.year, month: row.month, taxCode: row.taxCodeKey, categoryKey: categoryOf(row.accountId), net: row.net, gross: row.gross, basis: 'supply' });
  }
  const receipts = context.tx.tryGet?.(RECEIPT_STORE);
  if (receipts !== undefined) {
    const measured = await receipts.incomeTurnoverByMonth(range, currency);
    foreignCurrencyDocuments += measured.foreignCurrencyDocuments;
    for (const row of measured.rows) turnover.push({ year: row.year, month: row.month, taxCode: row.taxCodeKey, categoryKey: categoryOf(row.accountId), net: row.net, gross: row.gross, basis: 'supply' });
  }
  for (const row of await ledger.directIncomeByMonth(range, currency)) {
    turnover.push({ year: row.year, month: row.month, taxCode: row.taxCode === IMPORTED_TAX_CODE ? null : row.taxCode, categoryKey: categoryOf(row.accountId), net: row.net, gross: row.gross, basis: 'payment' });
  }
  const cash: MonitorCashRow[] = (await ledger.cashReceiptsByMonth(range, currency)).map((row) => ({ year: row.year, month: row.month, amount: row.amount }));

  const taxProfileYears = [year - 2, year - 1, year].filter((y) => periods.some((period) => period.validFrom <= `${y}-12-31` && (period.validTo === null || period.validTo > `${y}-01-01`)));
  const input: MonitorInput = { on, currency, schemeKey: profile.vatScheme, vatFilingFrequency: profile.vatFilingFrequency, taxProfileYears, turnover, cash, foreignCurrencyDocuments };

  const monitors: MonitorOutput[] = [];
  for (const monitor of declared) {
    const evaluation = module.thresholds.evaluate(monitor.key, input);
    if (evaluation === undefined) continue;
    monitors.push({
      key: monitor.key,
      labels: { ...monitor.labels },
      state: evaluation.state,
      amount: evaluation.amount,
      limit: evaluation.limit,
      distance: evaluation.distance,
      currency: evaluation.currency,
      messageKey: evaluation.messageKey,
      facts: evaluation.facts.map((fact) => ({ key: fact.key, value: fact.value })),
      unknowns: [...evaluation.unknowns],
      consequence: evaluation.consequence === undefined ? null : { key: evaluation.consequence.key, from: evaluation.consequence.from ?? null },
      sources: evaluation.sources.map((source) => ({ ...source })),
    });
  }
  return monitors.length === 0 ? null : { on, country: organization.country, currency, monitors };
}

export function registerMonitorCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'monitor.list',
      description:
        'The threshold monitors of the organization\'s country on a day (default: today): limits of the law that a person approaches without a notice from anyone (Austria: the small-business limit, ' +
        'the VAT return period, the cash register duty, the duty to keep books). Each monitor has its state (ok, near from 80 % of a limit, tolerance, exceeded, info), the amount compared with the limit, the limit and the distance ' +
        '(limit less amount; negative above it), the facts behind it, the codes of what the figure does not know (unknowns), what follows and from when (consequence), and the sources. ' +
        'Turnover is counted by the day of the supply (issued invoices, income receipts) and by the booking day for income booked without a document; only the base currency. ' +
        'A monitor never changes the tax profile; it names the change the person should make. Monitors is empty without a tax profile, for a country without monitors and outside the knowledge range of its module. Read-only.',
      input: z.object({ on: isoDate.optional() }),
      output: z.object({ on: isoDate, country: z.string(), currency: z.string(), monitors: z.array(monitorOutput) }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const on = input.on ?? context.now.toISOString().slice(0, 10);
        const found = await monitorsOf(context, countries, on);
        if (found !== null) return found;
        const organization = await context.tx.get(ORGANIZATION_STORE).get();
        if (organization === undefined) throw new Error('The organization does not exist.');
        return { on, country: organization.country, currency: organization.baseCurrency, monitors: [] };
      },
    }),
  );
}
