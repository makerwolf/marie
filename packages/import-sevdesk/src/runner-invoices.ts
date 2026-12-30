/**
 * The issued invoices of open years (ADR-0022, section 3, part 2): applies `plan.openInvoices` through the command layer, after the
 * contacts and the receipts of open years. An invoice that the old system issued is, afterwards, an issued invoice of MARIE with its
 * ORIGINAL PDF (MARIE did not render it and says so), and its payments are booked the ordinary way, so that the person goes on where
 * the old system stopped:
 *
 *  1. Before anything of this part is written: every category key is resolved against the chart of the organization (the account's
 *     template key; active, an income category), every tax code is checked on the dates a booking will use (through the country
 *     port), and every planned number is looked up: a number that belongs to an invoice that was not imported from this source record
 *     is a collision. Any failure stops this part, with codes and counts; nothing else of the run is affected.
 *  2. `invoice.import_issued` makes the invoice (number as it is, original PDF, external reference in the same transaction).
 *  3. Each planned payment received in cash (a check account mapped to the cash box) is recorded with `invoice.record_payment` (`account: 'cash'`) and
 *     posted. Each other planned payment is booked the ordinary way: `bank_transaction.match` with the invoice on the stored transaction
 *     `sevdesk:<id>` of the mapped bank account, with the amount and the date of the old system's link, then `journal.post`. If the
 *     entry would move another amount on the bank account than the payment, the draft is discarded. A refusal leaves the invoice as far
 *     as it got, is counted as `rejected:<code>`, and the run goes on.
 *  4. A pair (an invoice that the old system cancelled, with no payment) comes in as the invoice (step 2), then the cancellation document
 *     with `invoice.import_cancellation` and its original PDF. A refusal (a payment recorded meanwhile, a cancellation of MARIE, a number
 *     that is taken) leaves the invoice as it is and is counted. An advance invoice of the old system is marked as such in step 2.
 *  5. The number series of MARIE (invoices, then cancellation documents) move forward past the highest old number, if the series has
 *     the format of one of the old numbers; in every other case nothing changes and a flagged reason says so. Never backwards.
 *
 * Resumable in every state: an invoice that is there is not made again; the cancellation of a pair is recognised by its own external reference; a payment is recognised by its date and amount among the
 * payments of the invoice; a draft entry is posted; a payment that was reversed by a person is left alone. A second run changes
 * nothing. Counts, codes and year labels only: nothing of a record is ever put into a problem or a summary.
 */
import { encodeBase64 } from '@marie/files';
import { taxCodeFits } from './account-mapping.js';
import { parseInvoiceNumber, type InvoiceNumberFormat } from './open-invoices.js';
import { sampleOf, type SeriesProposal } from './number-series.js';
import type { ImportPlan, PlannedCancellation, PlannedOpenInvoice } from './plan.js';
import { Problems, rejectedReason } from './reasons.js';
import type { AppliedOpenInvoiceYear, AppliedOpenInvoices, SequenceOutcome } from './report.js';
import { Refused, type OpenPartPorts, type OpenStage } from './runner-open.js';

type Output = Record<string, any>;

export interface OpenInvoicesContext {
  readonly runId: string;
  readonly sourceSystem: string;
  readonly problems: Problems;
  /** The bank account of MARIE per check account of the old system, for the check accounts this run (or an earlier one) mapped. */
  readonly bankAccountOf: ReadonlyMap<string, string>;
  /** The check accounts mapped to the cash box, and the ledger account with the system role `cash` (`undefined`: the chart has none). A payment on one is recorded with `invoice.record_payment` and `account: 'cash'`. */
  readonly cash?: { readonly checkAccountIds: ReadonlySet<string>; readonly ledgerAccountId: string | undefined };
  /** The contacts of MARIE by the source id of the contact (made by this run or an earlier one). */
  readonly contactIds: ReadonlyMap<string, string>;
  /** The item of MARIE per part id of the export (the parts that were imported); a line whose part is not there comes in without an item. */
  readonly itemIds: ReadonlyMap<string, string>;
  /** The invoice references that exist already (invoices of the earlier runs), by source id. */
  readonly knownInvoices: ReadonlyMap<string, string>;
  /** The invoices of the old system that earlier runs brought in as income receipts for review (reference kind `invoice_receipt`): such an invoice is not made as an invoice of MARIE too. */
  readonly knownInvoiceReceipts?: ReadonlyMap<string, string>;
  readonly log: (line: string) => void;
}

const freshCounts = (): { created: number; existing: number } => ({ created: 0, existing: 0 });

/** The first day of the service period and its last day (the date of supply): the end is never before the start. */
export function servicePeriodOf(invoice: PlannedOpenInvoice): { from: string; to: string } {
  const from = invoice.deliveryDate ?? invoice.invoiceDate;
  const until = invoice.deliveryDateUntil ?? from;
  return { from, to: until < from ? from : until };
}

/** The dates a booking of this invoice takes its tax codes from: its own date, the end of the service, each payment and the date that selects the rate. */
function datesOf(invoice: PlannedOpenInvoice, ports: OpenPartPorts): string[] | null {
  // dated before the range of the country (`rateFromSource`, ADR-0022, section 3): only the payments count, the dates of the document are never asked about
  if (invoice.rateFromSource === true) {
    if (invoice.payments.length === 0) return null;
    try {
      return [...new Set(invoice.payments.flatMap((payment) => [payment.date, ports.country.rateDate({ paymentDate: payment.date })]))];
    } catch {
      return null;
    }
  }
  const supply = servicePeriodOf(invoice).to;
  const dates = new Set<string>([invoice.invoiceDate, supply]);
  try {
    for (const payment of invoice.payments) {
      dates.add(payment.date);
      dates.add(ports.country.rateDate({ paymentDate: payment.date, supplyDate: supply }));
    }
    if (invoice.payments.length === 0) dates.add(ports.country.rateDate({ paymentDate: supply, supplyDate: supply }));
  } catch {
    return null;
  }
  return [...dates];
}

/** Whether every line of the invoice has a tax code that is valid for output tax on every date a booking looks at, with a rate that fits the line. */
function taxCodesFit(invoice: PlannedOpenInvoice, ports: OpenPartPorts): boolean {
  const dates = datesOf(invoice, ports);
  if (dates === null) return false;
  for (const date of dates) {
    let codes;
    try {
      codes = ports.country.taxCodes(date);
    } catch {
      return false;
    }
    for (const line of invoice.lines) {
      const code = codes.find((candidate) => candidate.key === line.taxCodeKey);
      if (code === undefined || code.direction === 'input') return false;
      if (!taxCodeFits(code, { rateBp: line.rateBp, taxZero: line.tax === 0 })) return false;
    }
  }
  return true;
}

/** Step 1a: every category key against the chart. Counts the keys, not the lines. */
async function resolveCategories(invoices: readonly PlannedOpenInvoice[], ports: OpenPartPorts, problems: Problems): Promise<{ accountOf: ReadonlyMap<string, string>; stop: boolean }> {
  const accounts = (await ports.call('account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; active: boolean; kind: string; templateKey: string | null }>;
  const byTemplateKey = new Map(accounts.filter((account) => account.templateKey !== null).map((account) => [account.templateKey as string, account]));
  const keys = new Set(invoices.flatMap((invoice) => invoice.lines.map((line) => line.categoryKey)));
  const accountOf = new Map<string, string>();
  let missing = 0;
  let archived = 0;
  let notIncome = 0;
  for (const key of keys) {
    const account = byTemplateKey.get(key);
    if (account === undefined) missing += 1;
    else if (account.kind !== 'income') notIncome += 1;
    else if (!account.active) archived += 1;
    else accountOf.set(key, account.id);
  }
  problems.add('open_invoice_category_missing', 'account', missing);
  problems.add('open_invoice_category_archived', 'account', archived);
  problems.add('open_invoice_category_not_income', 'account', notIncome);
  return { accountOf, stop: missing + archived + notIncome > 0 };
}

/** The numbers a lookup command knows, with the references they were imported from. */
type NumberHits = Map<string, Array<{ sourceSystem: string; sourceKind: string; sourceId: string } | null>>;

async function lookUp(command: 'invoice.find_by_number' | 'invoice.find_cancellation_by_number', numbers: readonly string[], ports: OpenPartPorts): Promise<NumberHits> {
  const taken: NumberHits = new Map();
  for (let offset = 0; offset < numbers.length; offset += 500) {
    const found = (await ports.call(command, { numbers: numbers.slice(offset, offset + 500) }))['found'] as Array<{ number: string; reference: { sourceSystem: string; sourceKind: string; sourceId: string } | null }>;
    for (const hit of found) taken.set(hit.number, [...(taken.get(hit.number) ?? []), hit.reference]);
  }
  return taken;
}

/** Records (the number and the source id of each) whose number is taken by a document that this very source record did not make. */
function countTaken(records: ReadonlyArray<{ sourceId: string; number: string }>, taken: NumberHits, context: OpenInvoicesContext): number {
  let collisions = 0;
  for (const record of records) {
    const references = taken.get(record.number);
    if (references === undefined) continue;
    // a document with this number that came from this very record cannot be told from a hit of a record that has no known reference: it is a collision unless it is the one
    const ours = references.some((reference) => reference !== null && reference.sourceSystem === context.sourceSystem && reference.sourceKind === 'invoice' && reference.sourceId === record.sourceId);
    if (!ours) collisions += 1;
  }
  return collisions;
}

/** Step 1c: the planned numbers (invoices and cancellation documents) against the documents that exist. A number of a document that this very source record made is no collision. */
async function countCollisions(invoices: readonly PlannedOpenInvoice[], context: OpenInvoicesContext, ports: OpenPartPorts): Promise<number> {
  const fresh = invoices.filter((invoice) => !context.knownInvoices.has(invoice.sourceId));
  const taken = await lookUp('invoice.find_by_number', [...new Set(fresh.map((invoice) => invoice.number))], ports);
  let collisions = countTaken(fresh, taken, context);
  const cancellations = invoices.flatMap((invoice) => (invoice.cancellation === null || context.knownInvoices.has(invoice.cancellation.sourceId) ? [] : [invoice.cancellation]));
  if (cancellations.length > 0) {
    const takenCancellations = await lookUp('invoice.find_cancellation_by_number', [...new Set(cancellations.map((cancellation) => cancellation.number))], ports);
    collisions += countTaken(cancellations, takenCancellations, context);
  }
  return collisions;
}

interface YearState {
  readonly invoices: { created: number; existing: number };
  readonly cancellations: { created: number; existing: number };
  readonly refused: Record<string, number>;
  withoutFile: number;
  readonly planned: Array<{ id: string; invoice: PlannedOpenInvoice; cancellationId: string | null }>;
}

export async function applyOpenInvoices(plan: ImportPlan, ports: OpenPartPorts, context: OpenInvoicesContext): Promise<AppliedOpenInvoices | undefined> {
  return (await beginOpenInvoices(plan, ports, context)).finish();
}

/**
 * The invoices are made and their payments booked one by one; the payments that belong to a settlement (ADR-0025) are left for
 * `applySettlements`. `finish` says what the invoices are now and continues the number series.
 */
export async function beginOpenInvoices(plan: ImportPlan, ports: OpenPartPorts, context: OpenInvoicesContext): Promise<OpenStage<AppliedOpenInvoices | undefined>> {
  const { problems } = context;
  // an invoice that an earlier run brought in as an income receipt for review is not made as an invoice as well: the receipt stays, the run counts it
  const receipts = context.knownInvoiceReceipts;
  const invoices = receipts === undefined ? plan.openInvoices : plan.openInvoices.filter((invoice) => !receipts.has(invoice.sourceId) || context.knownInvoices.has(invoice.sourceId));
  problems.add('open_invoice_receipt_conflict', 'invoice', plan.openInvoices.length - invoices.length);
  if (invoices.length === 0) return { finish: async () => undefined };
  const yearsOf = [...new Set(invoices.map((invoice) => invoice.planYear))].sort((a, b) => a - b);

  // 1. nothing is written before the categories, the tax codes and the numbers are known to be usable
  const resolved = await resolveCategories(invoices, ports, problems);
  const badCodes = invoices.filter((invoice) => !taxCodesFit(invoice, ports)).length;
  problems.add('open_invoice_tax_code_invalid', 'invoice', badCodes);
  const collisions = await countCollisions(invoices, context, ports);
  problems.add('open_invoice_number_collision', 'invoice', collisions);
  if (resolved.stop || badCodes > 0 || collisions > 0) {
    problems.add('open_invoice_part_not_applied', 'year', yearsOf.length);
    context.log('open invoices: not applied (a category, a tax code or a number cannot be used)');
    return { finish: async () => ({ stopped: true, years: yearsOf.map((year) => emptyYear(year)), sequence: 'not_run', cancellationSequence: 'not_run', estimateSequence: 'not_run' }) };
  }

  const perYear = new Map<number, YearState>();
  for (const year of yearsOf) perYear.set(year, { invoices: freshCounts(), cancellations: freshCounts(), refused: {}, withoutFile: 0, planned: [] });
  const refuse = (year: number, code: string | undefined): void => {
    const reason = rejectedReason(code);
    problems.add(reason, 'payment');
    const refused = (perYear.get(year) as YearState).refused;
    refused[reason] = (refused[reason] ?? 0) + 1;
  };
  const bankLedgerOf = new Map<string, string>(
    ((await ports.call('bank_account.list', {}))['bankAccounts'] as Array<{ id: string; ledgerAccountId: string }>).map((account) => [account.id, account.ledgerAccountId]),
  );

  // 2. the invoices, then 3. the booking of their payments
  let done = 0;
  for (const invoice of invoices) {
    done += 1;
    if (done % 200 === 0) context.log(`open invoices: ${done} of ${invoices.length}`);
    const year = perYear.get(invoice.planYear) as YearState;
    let id = context.knownInvoices.get(invoice.sourceId);
    if (id !== undefined) {
      year.invoices.existing += 1;
    } else {
      const contactId = invoice.contactSourceId === null ? null : (context.contactIds.get(invoice.contactSourceId) ?? null);
      /** The item of a line: the one of its part; a part that was not imported leaves the line without one. */
      const itemOf = (partSourceId: string | null): string | null => (partSourceId === null ? null : (context.itemIds.get(partSourceId) ?? null));
      const itemLess = invoice.lines.filter((line) => line.partSourceId !== null && itemOf(line.partSourceId) === null).length;
      if (invoice.contactSourceId !== null && contactId === null) problems.add('open_invoice_contact_not_imported', 'invoice');
      const service = servicePeriodOf(invoice);
      const pdf = invoice.fileName === null ? undefined : encodeBase64(await ports.readFile(invoice.fileName));
      let made: Output;
      try {
        made = await ports.call('invoice.import_issued', {
          runId: context.runId,
          sourceSystem: context.sourceSystem,
          sourceKind: 'invoice',
          sourceId: invoice.sourceId,
          number: invoice.number,
          contactId,
          buyerAddress: invoice.addressBlock,
          issueDate: invoice.invoiceDate,
          serviceFrom: service.from,
          serviceTo: service.to,
          dueDate: invoice.dueDate,
          currency: invoice.currency,
          headerText: invoice.headerText,
          footerText: invoice.footerText,
          title: invoice.title,
          lines: invoice.lines.map((line) => ({
            name: line.name,
            description: line.description,
            quantityMilli: line.quantityMilli,
            unit: line.unit,
            ...(line.unitName !== undefined && { unitName: line.unitName }),
            unitPrice: line.unitPrice,
            discountBp: line.discountBp,
            discountAmount: line.discountAmount,
            accountId: resolved.accountOf.get(line.categoryKey) as string,
            taxCodeKey: line.taxCodeKey,
            rateBp: line.rateBp,
            net: line.net,
            tax: line.tax,
            ...(itemOf(line.partSourceId) !== null && { itemId: itemOf(line.partSourceId) }),
          })),
          totals: { net: invoice.netTotal, tax: invoice.taxTotal, gross: invoice.grossTotal },
          ...(invoice.discount !== null && { discount: { amount: invoice.discount } }),
          relatesTo: invoice.relatesTo,
          ...(invoice.sourceType === 'advance' && { importedAs: 'advance_invoice' }),
          // the tax codes of the payment date, not of the supply (which lies before what the country module knows)
          ...(invoice.rateFromSource === true && { rateDate: (invoice.payments[0] as { date: string }).date }),
          ...(pdf !== undefined && { pdfBase64: pdf }),
        });
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        const reason = rejectedReason(error.code);
        problems.add(reason, 'invoice');
        year.refused[reason] = (year.refused[reason] ?? 0) + 1;
        continue;
      }
      id = made['id'] as string;
      year.invoices[made['created'] === true ? 'created' : 'existing'] += 1;
      if (made['created'] === true) {
        if (made['fileShared'] === true) problems.add('file_content_shared', 'file');
        if (made['retentionBasis'] === 'capture_date') problems.add('retention_capture_date_used', 'file');
        if (made['retentionExpired'] === true) problems.add('retention_already_expired', 'file');
        problems.add('open_invoice_item_not_imported', 'invoice', itemLess);
      }
    }
    const cancellationId = invoice.cancellation === null ? null : await importCancellation(invoice.cancellation, id, year, context, ports);
    year.planned.push({ id, invoice, cancellationId });
    await bookPayments(invoice, id, context, ports, bankLedgerOf, (code) => refuse(invoice.planYear, code));
  }

  return {
    finish: async () => {
    // what the invoices are now (a person may have changed some since an earlier run)
    const years: AppliedOpenInvoiceYear[] = [];
    for (const [yearNumber, year] of perYear) {
      const tally = { unpaid: 0, partlyPaid: 0, paid: 0, cancelled: 0, other: 0, paymentsBooked: 0 };
      let cancellationsWithoutFile = 0;
      for (const { id, invoice, cancellationId } of year.planned) {
        const detail = (await ports.call('invoice.get', { id }))['document'] as { status: string; pdfFileId: string | null; payments: Array<{ paymentDate: string; amount: number; state: string }> };
        if (detail.status === 'issued') tally.unpaid += 1;
        else if (detail.status === 'partly_paid') tally.partlyPaid += 1;
        else if (detail.status === 'paid') tally.paid += 1;
        else if (detail.status === 'cancelled' && invoice.cancellation !== null) tally.cancelled += 1;
        else tally.other += 1;
        if (detail.pdfFileId === null) {
          year.withoutFile += 1;
          problems.add('open_invoice_without_file', 'invoice');
        }
        if (cancellationId !== null) {
          const cancellation = (await ports.call('invoice.get', { id: cancellationId }))['document'] as { pdfFileId: string | null };
          if (cancellation.pdfFileId === null) {
            cancellationsWithoutFile += 1;
            problems.add('open_invoice_cancellation_without_file', 'invoice');
          }
        }
        const pool = detail.payments.filter((payment) => payment.amount > 0);
        for (const payment of invoice.payments) {
          const index = pool.findIndex((candidate) => candidate.paymentDate === payment.date && candidate.amount === payment.amount);
          const found = index < 0 ? undefined : pool.splice(index, 1)[0];
          if (found?.state === 'posted') tally.paymentsBooked += 1;
          else problems.add('open_invoice_payment_not_booked', 'payment');
        }
      }
      years.push({ year: yearNumber, invoices: year.invoices, cancellations: year.cancellations, ...tally, withoutFile: year.withoutFile, cancellationsWithoutFile, refused: year.refused });
    }

    // 5. the number series of MARIE
    const sequence = await continueNumberSeries('invoice', plan.invoiceNumberFormats, plan, ports, context);
    const cancellationSequence = await continueNumberSeries('cancellation', plan.cancellationNumberFormats, plan, ports, context);
    const estimateSequence = await continueNumberSeries('estimate', plan.estimateNumberFormats, plan, ports, context);
    context.log(`open invoices: ${years.map((year) => `${year.year}: ${year.invoices.created} created, ${year.cancellations.created} cancellations created, ${year.paymentsBooked} payments booked`).join('; ')}; number series: ${sequence}; cancellation series: ${cancellationSequence}; estimate series: ${estimateSequence}`);
    return { stopped: false, years, sequence, cancellationSequence, estimateSequence };
    },
  };
}

/**
 * Step 3a: the cancellation document of a pair. Recognised by its own external reference (kind `invoice`, the cancellation's source id);
 * otherwise `invoice.import_cancellation`. A refusal leaves the invoice as it is: counted `rejected:<code>` and flagged
 * `open_invoice_cancellation_not_applied`, and the run goes on. Returns the id of the cancellation document, or `null` when there is none.
 */
async function importCancellation(
  cancellation: PlannedCancellation,
  invoiceId: string,
  year: YearState,
  context: OpenInvoicesContext,
  ports: OpenPartPorts,
): Promise<string | null> {
  const { problems } = context;
  const known = context.knownInvoices.get(cancellation.sourceId);
  if (known !== undefined) {
    year.cancellations.existing += 1;
    return known;
  }
  const pdf = cancellation.fileName === null ? undefined : encodeBase64(await ports.readFile(cancellation.fileName));
  let made: Output;
  try {
    made = await ports.call('invoice.import_cancellation', {
      runId: context.runId,
      sourceSystem: context.sourceSystem,
      sourceKind: 'invoice',
      sourceId: cancellation.sourceId,
      invoiceId,
      number: cancellation.number,
      issueDate: cancellation.date,
      ...(pdf !== undefined && { pdfBase64: pdf }),
    });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    const reason = rejectedReason(error.code);
    problems.add(reason, 'invoice');
    problems.add('open_invoice_cancellation_not_applied', 'invoice');
    year.refused[reason] = (year.refused[reason] ?? 0) + 1;
    return null;
  }
  const document = made['cancellation'] as { id: string };
  year.cancellations[made['created'] === true ? 'created' : 'existing'] += 1;
  return document.id;
}

function emptyYear(year: number): AppliedOpenInvoiceYear {
  return { year, invoices: freshCounts(), cancellations: freshCounts(), unpaid: 0, partlyPaid: 0, paid: 0, cancelled: 0, other: 0, paymentsBooked: 0, withoutFile: 0, cancellationsWithoutFile: 0, refused: {} };
}

/**
 * Books the payments of one invoice the ordinary way, from whatever state an earlier run left it in. A planned payment is recognised
 * by its date and amount among the payments the invoice has (whatever their state: a payment that a person reversed is left alone).
 * Refusals are reported through `refuse`; nothing here throws for a refusal.
 */
async function bookPayments(
  invoice: PlannedOpenInvoice,
  id: string,
  context: OpenInvoicesContext,
  ports: OpenPartPorts,
  bankLedgerOf: ReadonlyMap<string, string>,
  refuse: (code: string | undefined) => void,
): Promise<void> {
  const { problems } = context;
  if (invoice.payments.length === 0) return;
  const detail = (await ports.call('invoice.get', { id }))['document'] as { status: string; payments: Array<{ journalEntryId: string; paymentDate: string; amount: number; state: string }> };
  if (detail.status === 'cancelled') return;
  const pool = detail.payments.filter((payment) => payment.amount > 0);

  const post = async (entryId: string): Promise<void> => {
    try {
      await ports.call('journal.post', { id: entryId });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      refuse(error.code);
    }
  };

  for (const payment of invoice.payments) {
    // a payment of a settlement is booked together with the others of its transaction, never alone (ADR-0025)
    if (payment.settlement !== undefined) continue;
    const index = pool.findIndex((candidate) => candidate.paymentDate === payment.date && candidate.amount === payment.amount);
    if (index >= 0) {
      const found = pool.splice(index, 1)[0] as { journalEntryId: string; state: string };
      // a draft entry from an earlier run (the match was made, the posting not): post it; a posted or reversed one is left as it is
      if (found.state === 'draft') await post(found.journalEntryId);
      continue;
    }
    if (payment.checkAccountId !== null && context.cash?.checkAccountIds.has(payment.checkAccountId) === true) {
      // received in cash: recorded on the cash account on the payment date, no bank transaction; the amount is checked as for a bank payment
      let recorded: Output;
      try {
        recorded = await ports.call('invoice.record_payment', { id, paymentDate: payment.date, amount: payment.amount, account: 'cash', ...(invoice.rateFromSource === true && { rateByPaymentDate: true }) });
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        refuse(error.code);
        continue;
      }
      const entry = recorded['entry'] as { id: string; lines: Array<{ accountId: string; amount: number }> };
      const cashLedgerId = context.cash.ledgerAccountId;
      const moved = entry.lines.filter((line) => line.accountId === cashLedgerId).reduce((sum, line) => sum + line.amount, 0);
      if (cashLedgerId === undefined || Math.abs(moved) !== payment.amount) {
        problems.add('open_invoice_amount_differs', 'payment');
        try {
          await ports.call('journal.draft.discard', { id: entry.id });
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          refuse(error.code);
        }
        continue;
      }
      await post(entry.id);
      continue;
    }
    const bankAccountId = payment.checkAccountId === null ? undefined : context.bankAccountOf.get(payment.checkAccountId);
    if (bankAccountId === undefined || payment.transactionId === null) {
      problems.add('dependency_failed', 'payment');
      continue;
    }
    const found = await ports.call('import.find_bank_transaction', { bankAccountId, transactionKey: `sevdesk:${payment.transactionId}` });
    const transactionId = found['transactionId'] as string | null;
    if (transactionId === null) {
      problems.add('bank_match_transaction_missing', 'payment');
      continue;
    }
    let matched: Output;
    try {
      matched = await ports.call('bank_transaction.match', { id: transactionId, target: { invoiceId: id, amount: payment.amount, ...(invoice.rateFromSource === true && { rateByPaymentDate: true }) }, paymentDate: payment.date });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      refuse(error.code);
      continue;
    }
    const entry = matched['entry'] as { id: string; lines: Array<{ accountId: string; amount: number }> };
    const ledgerAccountId = bankLedgerOf.get(bankAccountId);
    const moved = entry.lines.filter((line) => line.accountId === ledgerAccountId).reduce((sum, line) => sum + line.amount, 0);
    const link = (matched['transaction'] as { links: Array<{ entryId: string; amount: number }> }).links.find((candidate) => candidate.entryId === entry.id);
    if (ledgerAccountId === undefined || Math.abs(moved) !== payment.amount || link === undefined || Math.abs(link.amount) !== payment.amount) {
      // The booking moves another amount on the bank account than the old system was paid: not posted, the draft is discarded (the
      // transaction is free again) and a person looks at it.
      problems.add('open_invoice_amount_differs', 'payment');
      try {
        await ports.call('journal.draft.discard', { id: entry.id });
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        refuse(error.code);
      }
      continue;
    }
    await post(entry.id);
  }
}

interface StoredSequence {
  readonly scope: string;
  readonly pattern: string;
  readonly reset: 'never' | 'yearly';
  readonly nextValue: number;
  readonly lastYear: number | null;
}

const storedSequence = (listed: Record<string, unknown>, scope: string): StoredSequence | undefined => (listed['sequences'] as StoredSequence[]).find((sequence) => sequence.scope === scope);

/**
 * Step 5a: a series of MARIE that has given out no number yet (not listed, or no year of a last number) is set to the pattern and the next
 * value of the old system's series. `undefined`: nothing to do here (no proposal, or the series has given out numbers: the caller goes on as
 * before). `in_place`: the series has that pattern and a next value at or beyond the proposal already (a second run).
 */
async function takeOverSeries(
  scope: 'invoice' | 'estimate',
  proposal: SeriesProposal,
  stored: StoredSequence | undefined,
  ports: OpenPartPorts,
  context: OpenInvoicesContext,
): Promise<'taken_over' | 'not_moved' | 'in_place' | undefined> {
  if (proposal.status !== 'proposal') return undefined;
  if (stored !== undefined && stored.lastYear !== null) return undefined;
  if (stored !== undefined && stored.pattern === proposal.pattern && stored.reset === proposal.reset && stored.nextValue >= proposal.nextValue) return 'in_place';
  try {
    await ports.call('number_sequence.set', { scope, pattern: proposal.pattern, reset: proposal.reset, nextValue: proposal.nextValue });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    context.problems.add(rejectedReason(error.code), 'invoice');
    context.problems.add('open_invoice_sequence_not_moved', 'invoice');
    return 'not_moved';
  }
  context.problems.add('open_invoice_sequence_taken_over', 'invoice');
  return 'taken_over';
}

/**
 * Step 5: MARIE's next invoice (cancellation, estimate) number must not collide with the old ones. A series that has given out no number yet is set to the
 * old system's pattern and next number when the export has them (`takeOverSeries`). Otherwise, if the series has the format of one old number format
 * and its next number is not beyond the highest old number, it is moved forward with `number_sequence.set` (same pattern and restart rule); in
 * every other case nothing is changed and a flagged reason says so. Never backwards. The cancellation series is left alone when the old system
 * numbered its cancellation documents in the invoice series.
 */
async function continueNumberSeries(
  scope: 'invoice' | 'cancellation' | 'estimate',
  formats: readonly InvoiceNumberFormat[],
  plan: ImportPlan,
  ports: OpenPartPorts,
  context: OpenInvoicesContext,
): Promise<SequenceOutcome> {
  const { problems } = context;
  if (scope === 'cancellation' && plan.cancellationsShareInvoiceSeries) return 'shared_with_invoices';
  const proposal = scope === 'invoice' ? plan.numberSeries.invoice : scope === 'estimate' ? plan.numberSeries.estimate : undefined;
  // the reasons and the kind of record of what is said about this series
  const said = scope === 'estimate' ? ({ differs: 'estimate_sequence_format_differs', notMoved: 'estimate_sequence_not_moved', kind: 'estimate' } as const) : ({ differs: 'open_invoice_sequence_format_differs', notMoved: 'open_invoice_sequence_not_moved', kind: 'invoice' } as const);
  if (formats.length === 0 && proposal?.status !== 'proposal') return 'none';
  const listed = await ports.call('number_sequence.list', {});
  const found = storedSequence(listed, scope);
  if (proposal !== undefined) {
    const taken = await takeOverSeries(scope === 'estimate' ? 'estimate' : 'invoice', proposal, found, ports, context);
    if (taken === 'taken_over' || taken === 'not_moved') return taken;
    // the pattern is in place and the old system has no estimate number to compare with: nothing is left to move
    if (scope === 'estimate' && taken === 'in_place' && formats.length === 0) return 'already_beyond';
  }
  if (formats.length === 0) return 'none';
  const defaults = (listed['defaults'] as Record<string, { pattern: string; reset: 'never' | 'yearly' }>)[scope] as { pattern: string; reset: 'never' | 'yearly' };
  // a series that does not exist yet starts with the default of MARIE at 1
  const sequence = found ?? { pattern: defaults.pattern, reset: defaults.reset, nextValue: 1, lastYear: null };
  // The year MARIE's next invoice is dated in: the year of the day up to which the old system was used.
  const year = Number(plan.cutover.slice(0, 4));
  const sample = parseInvoiceNumber(sampleOf(sequence.pattern, 1, year));
  const format = sample === null ? undefined : formats.find((candidate) => candidate.prefix === sample.prefix && candidate.suffix === sample.suffix && candidate.width === sample.width);
  if (format === undefined) {
    problems.add(said.differs, said.kind);
    return 'format_differs';
  }
  const highest = format.highestAllCounter;
  // a yearly series that has given out numbers of an earlier year starts again at 1 in a later year
  const restarts = sequence.reset === 'yearly' && sequence.lastYear !== null && year > sequence.lastYear;
  const behind = sequence.reset === 'yearly' && sequence.lastYear !== null && year < sequence.lastYear;
  const effectiveNext = restarts ? 1 : sequence.nextValue;
  if (behind || effectiveNext > highest) return 'already_beyond';
  if (restarts) {
    problems.add(said.notMoved, said.kind);
    return 'not_moved';
  }
  try {
    await ports.call('number_sequence.set', { scope, pattern: sequence.pattern, reset: sequence.reset, nextValue: highest + 1 });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    problems.add(rejectedReason(error.code), said.kind);
    problems.add(said.notMoved, said.kind);
    return 'not_moved';
  }
  return 'moved';
}
