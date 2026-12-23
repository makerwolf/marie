/**
 * What a run says about itself. Only reason codes, record kinds, field and resource names, counts and year labels:
 * never a name, an amount, an IBAN, a document number, a description, a file name or an id of the source (the exceptions: the pattern
 * and an invented example of the next number of a number series that is taken over, and the section `planned.taxOffice`, which lists
 * the year and amount of a closed year's VAT payments that the tax profile treats differently, and the date and amount of a bank transaction
 * that probably belongs to the tax account; no name, no IBAN, no reference). The shapes
 * below leave no room for them, and a test runs a fixture full of distinctive values and looks for any of them.
 */
import { sampleOf, type SeriesProposal } from './number-series.js';
import { dispositionOf, REASONS, type ProblemCount, type ReportProblem } from './reasons.js';
import type { EstimateCounts } from './estimates.js';
import type { ImportPlan, OpenInvoiceYearPlan, OpenYearPlan, YearSummary } from './plan.js';
import { seriesRecurringCounts } from './series-template.js';
import { closedYearVatDeviations, type ClosedYearVatDeviation, type TreatmentSpan } from './vat-payment.js';

export interface Created {
  readonly created: number;
  /** Already there from an earlier run; nothing was written. */
  readonly existing: number;
}

/** What the run did about the old bank transactions (only when a bank mapping was given). Counts only. */
export interface AppliedBank {
  readonly accounts: Created;
  /** Statements of the old system's transaction file: one per mapped check account. `existing`: imported by an earlier run. */
  readonly statements: Created;
  /** The sums of the results of the statement imports of this run. */
  readonly transactions: {
    readonly added: number;
    readonly duplicates: number;
    readonly skippedAfterSeam: number;
    readonly skippedZero: number;
    /** Rows that could not be read, by reason (`no_id`, `no_date`, `bad_date`, `bad_amount`, `wrong_currency`). */
    readonly unreadable: Readonly<Record<string, number>>;
  };
  /** Links between a stored transaction and an entry. */
  readonly matches: Created;
}

/** What the run did for the receipts of one open year (ADR-0022, section 3). Counts only. */
export interface AppliedOpenYear {
  readonly year: number;
  /** `receipt.import_open` made them (`created`) or an earlier run did (`existing`). */
  readonly receipts: Created;
  /** What the planned receipts of the year are now: ready (not booked), in review, booked (the entry is posted), or in another state (rejected or changed by a person). */
  readonly ready: number;
  readonly inReview: number;
  readonly booked: number;
  readonly other: number;
  /** Refusals of commands for receipts of this year, by `rejected:<code>`. */
  readonly refused: Readonly<Record<string, number>>;
}

/** What the run did for the draft vouchers of the old system (ADR-0042): receipts in review, `existing` are those an earlier run made. Counts only. */
export interface AppliedDrafts extends Created {
  /** Refusals of `receipt.import_open` for a draft, by `rejected:<code>`. */
  readonly refused: Readonly<Record<string, number>>;
}

export interface AppliedOpen {
  /** The check before the receipts failed (a category or tax code): nothing of the open part was applied; the closed part is as usual. */
  readonly stopped: boolean;
  readonly years: readonly AppliedOpenYear[];
}

/** What the run did for the issued invoices of one open year (ADR-0022, section 3). Counts only. */
export interface AppliedOpenInvoiceYear {
  readonly year: number;
  /** `invoice.import_issued` made them (`created`) or an earlier run did (`existing`). */
  readonly invoices: Created;
  /** The cancellation documents of the cancelled pairs: `invoice.import_cancellation` made them (`created`) or an earlier run did (`existing`). */
  readonly cancellations: Created;
  /** What the planned invoices are now: not paid (issued), partly paid, paid, cancelled (expected for the invoices of the pairs), or otherwise (changed by a person). */
  readonly unpaid: number;
  readonly partlyPaid: number;
  readonly paid: number;
  readonly cancelled: number;
  readonly other: number;
  /** Planned payments that are posted now. */
  readonly paymentsBooked: number;
  /** Invoices that have no original PDF in MARIE. */
  readonly withoutFile: number;
  /** Cancellation documents that have no original PDF in MARIE. */
  readonly cancellationsWithoutFile: number;
  /** Refusals of commands for invoices, cancellation documents and payments of this year, by `rejected:<code>`. */
  readonly refused: Readonly<Record<string, number>>;
}

/**
 * What became of the number series of MARIE: `moved` (forward, past the highest old number), `already_beyond` (its next number is beyond the old
 * ones, or the old ones lie in an earlier year), `taken_over` (the series had given out no number: it was set to the pattern and the next number of the old system),
 * `shared_with_invoices` (cancellation series only: the old system numbered its cancellation documents in the invoice series; MARIE's own series was left as it is), `format_differs` (the series has not the format of any old number: the person sets it),
 * `not_moved` (it has the format but could not be moved: the person sets it), `none` (the old numbers have no counter), `not_run` (the check
 * before the invoices failed).
 */
export type SequenceOutcome = 'moved' | 'taken_over' | 'already_beyond' | 'format_differs' | 'shared_with_invoices' | 'not_moved' | 'none' | 'not_run';

/** What the run will do with a series of the old system: the pattern, the restart rule, the next value and an example number (dated in the year of the cut-over), or why nothing is taken over. */
export type PlannedSeries =
  | { readonly status: 'proposal'; readonly pattern: string; readonly reset: 'never'; readonly nextValue: number; readonly example: string }
  | { readonly status: 'none'; readonly reason: string };

export interface AppliedOpenInvoices {
  /** The check before the invoices failed (a category, a tax code or a number): nothing of this part was applied; the rest of the run is as usual. */
  readonly stopped: boolean;
  readonly years: readonly AppliedOpenInvoiceYear[];
  readonly sequence: SequenceOutcome;
  /** The same for the cancellation number series of MARIE, with the cancellation number formats of the old system. */
  readonly cancellationSequence: SequenceOutcome;
  /** The estimate number series: `taken_over`, `already_beyond` (the pattern is in place), `not_moved` (the command refused), `none` (no proposal, or the series has given out numbers), `not_run`. */
  readonly estimateSequence: SequenceOutcome;
}

/** What the run did for the estimates of the old system (docs/spikes/0017-import-sevdesk-notes.md, "Estimates"), whatever year they are dated in. Counts only. */
export interface AppliedEstimates {
  /** The check before the estimates failed (a category, a tax code or a number): nothing of this part was applied; the rest of the run is as usual. */
  readonly stopped: boolean;
  /** `estimate.import_issued` made them (`created`) or an earlier run did (`existing`). */
  readonly estimates: Created;
  /** What the planned estimates are now, by status (a person may have changed some): issued, accepted, declined, or otherwise. */
  readonly issued: number;
  readonly accepted: number;
  readonly declined: number;
  readonly other: number;
  /** Estimates that have no original PDF in MARIE. */
  readonly withoutFile: number;
  /** Refusals of `estimate.import_issued`, by `rejected:<code>`. */
  readonly refused: Readonly<Record<string, number>>;
  /** The links from the estimates to the invoices made from them (`estimate.import_link`); absent when the plan has none. */
  readonly links?: AppliedEstimateLinks;
}

/** The links from imported estimates to imported invoices (`estimate.import_link`). Counts only. */
export interface AppliedEstimateLinks {
  /** Links in the plan. */
  readonly planned: number;
  readonly created: number;
  /** Linked already (an earlier run). */
  readonly existing: number;
  /** Planned, but the estimate or the invoice is not a document of MARIE (its import was refused or left out): not linked. */
  readonly skipped: number;
  /** Invoices of the export made from a planned estimate that are not documents of MARIE (a closed year, held back or not planned): never linked. */
  readonly invoiceNotImported: number;
  /** Refusals of `estimate.import_link`, by `rejected:<code>`. */
  readonly refused: Readonly<Record<string, number>>;
}

/** What the run did for the receipt series of recurring vouchers (`receipt_series.import`, `receipt_series.import_link`). Counts only. */
export interface AppliedReceiptSeries {
  /** Series in the plan. */
  readonly planned: number;
  /** Made by this run (`created`) or by an earlier one (`existing`). */
  readonly series: Created;
  /** Planned, but no receipt of MARIE could join it: not made (`receipt_series_not_applied`). */
  readonly skipped: number;
  /** Series without a file of their own in MARIE. */
  readonly withoutFile: number;
  /** Of the running templates: series given kind, first period and template by this run (a new series or an earlier bare one), and series of running templates left without (`receipt_series_template_incomplete`). */
  readonly recurring: { readonly templateSet: number; readonly withoutTemplate: number };
  /** Refusals of `receipt_series.import`, by `rejected:<code>`. */
  readonly refused: Readonly<Record<string, number>>;
  readonly links: {
    /** Links in the plan. */
    readonly planned: number;
    readonly created: number;
    /** Linked already (an earlier run). */
    readonly existing: number;
    /** The receipt or the series is not in MARIE (the receipt was not imported, or the series was not made): not linked. */
    readonly skipped: number;
    /** Refusals of `receipt_series.import_link`, by `rejected:<code>`. */
    readonly refused: Readonly<Record<string, number>>;
  };
}

/** What the run did for the settlements of one open year (ADR-0025, section 5). Counts only. */
export interface AppliedSettlementYear {
  readonly year: number;
  /** Applied with one `bank_transaction.settle` and posted (or posted after an earlier run made the entry). */
  readonly applied: number;
  /** Posted by an earlier run already: nothing was written. */
  readonly existing: number;
  /** Not applied and not forced: a document was booked or paid some other way, a person changed one, a document or the stored transaction is missing, or the entry would move another amount. */
  readonly skipped: number;
  /** Refusals of commands for settlements of this year, by `rejected:<code>`. */
  readonly refused: Readonly<Record<string, number>>;
}

export interface AppliedSettlements {
  readonly years: readonly AppliedSettlementYear[];
}

/** What the run did for the payments to and from the tax office of one open year (vouchers on VAT payment accounts). Counts only. */
export interface AppliedTaxOfficeYear {
  readonly year: number;
  /** Booked with `bank_transaction.book` (kind `tax_office`, part `vat`) and posted, or posted after an earlier run made the entry. */
  readonly booked: number;
  /** Posted by an earlier run already: nothing was written. */
  readonly existing: number;
  /** Not booked and not forced: the stored transaction is missing or not open any more, or the entry would move another amount. */
  readonly skipped: number;
  /** Refusals of commands for these payments, by `rejected:<code>`. */
  readonly refused: Readonly<Record<string, number>>;
}

export interface AppliedTaxOffice {
  readonly years: readonly AppliedTaxOfficeYear[];
}

export interface AppliedInvoiceArchive {
  /** Invoices the plan puts into the archive, those that turn out to be documents included. */
  readonly planned: number;
  readonly created: number;
  readonly existing: number;
  /** New rows that have their PDF. */
  readonly withFile: number;
  /** Left out because they are (or become) documents of MARIE. */
  readonly skipped: number;
  /** Refusals of `archived_invoice.import`, by `rejected:<code>`. */
  readonly refused: Readonly<Record<string, number>>;
}

/** The titles of records that were there before the run (ADR-0068): filled now, or left as they are (one is there or was removed). */
export interface AppliedTitles {
  readonly added: number;
  readonly existing: number;
}

/** The details of the old asset register stored for the proposals of taken-over assets (ADR-0028 slice 4): new, replaced, or as they were. */
export interface AppliedAssetDetails {
  readonly added: number;
  readonly updated: number;
  readonly unchanged: number;
}

/** Contact persons and further addresses added to contacts (ADR-0071): entries without a name count as addresses. */
export interface AppliedContactDetails {
  readonly persons: number;
  readonly addresses: number;
  readonly eInvoiceAddresses: number;
  readonly buyerReferences: number;
}

export interface AppliedSummary {
  readonly status: 'completed' | 'failed';
  readonly accounts: Created;
  readonly receipts: Created;
  readonly entries: Created;
  /** The contacts of the export (ADR-0022, section 3): `existing` are those an earlier run made. */
  readonly contacts: Created;
  /** The items of the parts of the export (ADR-0036, decision 8): `existing` are those an earlier run made. */
  readonly items: Created;
  readonly receiptsWithFileStored: number;
  readonly accountsArchived: number;
  readonly yearsClosed: readonly number[];
  readonly yearsLeftOpen: readonly number[];
  readonly bank?: AppliedBank;
  /** Only with an account mapping that planned receipts of open years. */
  readonly open?: AppliedOpen;
  /** Only when the plan has draft vouchers. */
  readonly drafts?: AppliedDrafts;
  /** Only with an invoice mapping that planned invoices of open years. */
  readonly openInvoices?: AppliedOpenInvoices;
  /** Only with an invoice mapping that planned estimates. */
  readonly estimates?: AppliedEstimates;
  /** Only when the plan has invoices for the invoice archive (ADR-0067). */
  readonly invoiceArchive?: AppliedInvoiceArchive;
  /** Only when contact persons or further addresses were added. */
  readonly contactDetails?: AppliedContactDetails;
  /** Only when a planned title belongs to a record of an earlier run. */
  readonly titles?: AppliedTitles;
  /** Only when the export has details of its asset register for receipts that exist. */
  readonly assetDetails?: AppliedAssetDetails;
  /** Only when the plan has receipt series. */
  readonly receiptSeries?: AppliedReceiptSeries;
  /** Only when the plan has settlements that can be applied. */
  readonly settlements?: AppliedSettlements;
  /** Only when the plan has payments to or from the tax office. */
  readonly taxOffice?: AppliedTaxOffice;
  /** The treatment of VAT in the profit per period of the tax profile, as the run read it (for the comparison with the closed years in the report). */
  readonly taxTreatments?: readonly TreatmentSpan[];
  readonly problems: readonly ProblemCount[];
}

export interface TaxOfficeFindings {
  /** Vouchers of open years whose payment is booked as a payment to or from the tax office (part vat), per year of the payment. */
  readonly plannedPayments: readonly { readonly year: number; readonly count: number }[];
  /** Closed years that stay as the old system booked them (nothing is corrected); ask a tax advisor. */
  readonly closedYearDeviations: readonly ClosedYearVatDeviation[];
  /** Check account transactions of the old system that look like a payment to or from the tax office and are not linked to a voucher on a VAT payment account. Signed amount. */
  readonly probablyTaxAccount: readonly { readonly date: string; readonly amount: number }[];
}

export interface ImportReport {
  readonly sourceSystem: string;
  readonly mode: 'dry_run' | 'applied';
  readonly cutover: string;
  /** The last year imported as closed; null: none. */
  readonly closedThroughYear: number | null;
  readonly rowsRead: Readonly<Record<string, number>>;
  readonly missingResources: readonly string[];
  readonly blockingResources: readonly string[];
  /** Open years the run books into that no tax profile covers (applying the plan is refused); needs the periods of the organization, else empty. */
  readonly blockingTaxYears: readonly number[];
  readonly planned: {
    readonly accounts: { readonly booking: number; readonly check: number; readonly technical: number };
    readonly receipts: number;
    readonly receiptsWithFile: number;
    /** The contacts of the export that MARIE can represent; a real run applies them whatever the years. */
    readonly contacts: number;
    /** Persons of an organisation that become its contact persons (ADR-0071), and the further addresses that become entries without a name. */
    readonly contactPersons: number;
    readonly contactAddresses: number;
    /** The parts of the export that become items (ADR-0036), and how many parts keep a stock there (the stock is not taken over). */
    readonly items: number;
    readonly partsWithStock: number;
    /** The vouchers that are drafts in the old system and come in as receipts in review (ADR-0042). */
    readonly draftVouchers: number;
    /** The issued invoices for the invoice archive (ADR-0067), and how many of them have a PDF. */
    readonly archivedInvoices: number;
    readonly archivedInvoicesWithFile: number;
    readonly entries: number;
    readonly entryLines: number;
    readonly years: readonly YearSummary[];
    readonly yearsToClose: readonly number[];
    /** Only with a bank mapping: the check accounts that become bank accounts, and the entries that move the bank's ledger account. */
    readonly bank?: { readonly accounts: number; readonly entries: number; /** Only when a check account is mapped to the cash box: how many, and the entries that move the cash account. */ readonly cash?: { readonly accounts: number; readonly entries: number } };
    /**
     * Only with an account mapping: per open year, how many receipts are planned (`unpaid`, `paid`) and how many documents are
     * left for later, by flagged reason. In a dry run these are planned, nothing is written; the applied report says what was done (`applied.open`).
     */
    readonly openYearPlans?: readonly OpenYearPlan[];
    /**
     * Only with an invoice mapping: per open year, how many issued invoices are planned (by state), how many contacts they use and how many invoices
     * are left for later, by flagged reason. Planned only: the run does not apply them yet (nothing is written, in a dry run or a real run).
     */
    readonly openInvoiceYearPlans?: readonly OpenInvoiceYearPlan[];
    /**
     * Only when the plan has settlements (ADR-0025): per open year, how many are planned for one `bank_transaction.settle`, and how many are not
     * applied because a part is not planned or the payments are dated on several days. Planned only in a dry run.
     */
    readonly settlements?: readonly { readonly year: number; readonly planned: number; readonly partNotPlanned: number; readonly datesDiffer: number }[];
    /** Only with an invoice mapping: the contacts of the planned invoices, and the number formats of the issued invoices that were recognised (counts only). */
    readonly openInvoiceTotals?: { readonly contacts: number; readonly numberFormats: number; readonly cancellationNumberFormats: number };
    /**
     * Only when the export has estimates (orders of type AN): how many there are, how many drafts, orders of other types and estimates dated on or after the cut-over
     * are not imported, and, with an invoice mapping, how many are planned by the status they get in MARIE and how many are left for later, by flagged reason.
     */
    readonly estimates?: EstimateCounts;
    /** Only with an invoice mapping that plans links from estimates to invoices (or leaves invoices unlinked): counts only. */
    readonly estimateLinks?: { readonly planned: number; readonly invoiceNotImported: number };
    /** Only when the export has templates of recurring vouchers that a voucher of the plan was made from: counts only. */
    readonly receiptSeries?: { readonly planned: number; readonly links: number; readonly running: number; readonly withTemplate: number; readonly incomplete: number; readonly notRunning: number };
    /** Only with an invoice mapping: what the run will do with the number series of the old system (before anything is written). */
    readonly numberSeries?: { readonly invoice: PlannedSeries; readonly estimate: PlannedSeries };
    /**
     * Only when there is something to say about the tax office: the payments of open years that are booked as payments to or from the tax office
     * (per year), the closed years whose VAT payments the old system counted differently from the tax profile (`closed_year_vat_payment_as_expense`),
     * and the bank transactions that probably belong to the tax account (`probably_tax_account`). Amounts in minor units; for the person only.
     */
    readonly taxOffice?: TaxOfficeFindings;
  };
  readonly problems: readonly ReportProblem[];
  readonly applied?: AppliedSummary;
}

function taxOfficeFindings(plan: ImportPlan, deviations: readonly ClosedYearVatDeviation[]): TaxOfficeFindings | undefined {
  const vatPayments = plan.taxOfficePayments.filter((payment) => payment.kind === 'vat' || (payment.kind === 'parts' && payment.parts?.some((part) => part.part === 'vat') === true));
  const years = [...new Set(vatPayments.map((payment) => payment.year))].sort((a, b) => a - b);
  const plannedPayments = years.map((year) => ({ year, count: vatPayments.filter((payment) => payment.year === year).length }));
  const probablyTaxAccount = plan.probablyTaxAccount.map((item) => ({ date: item.date, amount: item.amount }));
  if (plannedPayments.length === 0 && deviations.length === 0 && probablyTaxAccount.length === 0) return undefined;
  return { plannedPayments, closedYearDeviations: deviations, probablyTaxAccount };
}

function settlementYears(plan: ImportPlan): NonNullable<ImportReport['planned']['settlements']> {
  const years = [...new Set(plan.settlements.map((settlement) => settlement.year))].sort((a, b) => a - b);
  return years.map((year) => {
    const own = plan.settlements.filter((settlement) => settlement.year === year);
    return {
      year,
      planned: own.filter((settlement) => settlement.status === 'planned').length,
      partNotPlanned: own.filter((settlement) => settlement.status === 'part_not_planned').length,
      datesDiffer: own.filter((settlement) => settlement.status === 'dates_differ').length,
    };
  });
}

function mergeProblems(...lists: ReadonlyArray<readonly ProblemCount[]>): ReportProblem[] {
  const merged = new Map<string, ReportProblem>();
  for (const problem of lists.flat()) {
    const key = `${problem.reason}\u0000${problem.kind}`;
    const earlier = merged.get(key);
    merged.set(key, earlier === undefined ? { ...problem, disposition: dispositionOf(problem.reason) } : { ...earlier, count: earlier.count + problem.count });
  }
  return [...merged.values()].sort((a, b) => (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
}

function plannedSeries(plan: ImportPlan, proposal: SeriesProposal): PlannedSeries {
  if (proposal.status === 'none') return { status: 'none', reason: proposal.reason };
  // the example is dated in the year of the cut-over, the year MARIE's next document is dated in
  return { status: 'proposal', pattern: proposal.pattern, reset: proposal.reset, nextValue: proposal.nextValue, example: sampleOf(proposal.pattern, proposal.nextValue, Number(plan.cutover.slice(0, 4))) };
}

/** `extraProblems`: findings that do not come from the plan (the manifest check), merged into the report's problems. */
export function buildReport(
  plan: ImportPlan,
  mode: ImportReport['mode'],
  applied?: AppliedSummary,
  extraProblems: readonly ProblemCount[] = [],
  blockingTaxYears: readonly number[] = [],
  /** The periods of the tax profile (with the treatment of VAT in the profit), to compare the closed years with; without them no deviation is listed. */
  taxTreatments: readonly TreatmentSpan[] = [],
): ImportReport {
  const deviations = closedYearVatDeviations(plan, taxTreatments.length > 0 ? taxTreatments : (applied?.taxTreatments ?? []));
  const deviationProblems: ProblemCount[] = [{ reason: 'closed_year_vat_payment_as_expense', kind: 'year', count: new Set(deviations.map((deviation) => deviation.year)).size }].filter((problem) => problem.count > 0) as ProblemCount[];
  const taxOffice = taxOfficeFindings(plan, deviations);
  const count = (kind: string): number => plan.accounts.filter((account) => account.ref.kind === kind).length;
  return {
    sourceSystem: plan.sourceSystem,
    mode,
    cutover: plan.cutover,
    closedThroughYear: plan.closedThroughYear,
    rowsRead: plan.stats.rows,
    missingResources: plan.missingResources,
    blockingResources: plan.blockingResources,
    blockingTaxYears,
    planned: {
      accounts: { booking: count('booking_account'), check: count('check_account'), technical: count('technical_account') },
      receipts: plan.receipts.length,
      receiptsWithFile: plan.receipts.filter((receipt) => receipt.fileName !== null).length,
      contacts: plan.contacts.filter((contact) => !contact.becomesPerson).length,
      contactPersons: plan.contacts.filter((contact) => contact.becomesPerson).length,
      contactAddresses: plan.contacts.reduce((sum, contact) => sum + (contact.becomesPerson ? 0 : contact.entries.length), 0),
      items: plan.items.length,
      partsWithStock: plan.partsWithStock,
      draftVouchers: plan.draftVouchers.length,
      archivedInvoices: plan.archivedInvoices.length,
      archivedInvoicesWithFile: plan.archivedInvoices.filter((invoice) => invoice.fileName !== null).length,
      entries: plan.entries.length,
      entryLines: plan.entries.reduce((sum, entry) => sum + entry.lines.length, 0),
      years: plan.years,
      yearsToClose: plan.closeYears,
      ...(plan.accountMapping && { openYearPlans: plan.openYearPlans }),
      ...(plan.invoiceMapping && { numberSeries: { invoice: plannedSeries(plan, plan.numberSeries.invoice), estimate: plannedSeries(plan, plan.numberSeries.estimate) } }),
      ...(plan.invoiceMapping && { openInvoiceYearPlans: plan.openInvoiceYearPlans, openInvoiceTotals: { contacts: new Set(plan.openInvoices.map((invoice) => invoice.contactSourceId).filter((contact) => contact !== null)).size, numberFormats: plan.invoiceNumberFormats.length, cancellationNumberFormats: plan.cancellationNumberFormats.length } }),
      ...(plan.estimateCounts.found + plan.estimateCounts.drafts + plan.estimateCounts.otherTypes + plan.estimateCounts.afterCutover > 0 && { estimates: plan.estimateCounts }),
      ...(plan.estimateLinks.length + plan.estimateLinksInvoiceNotImported > 0 && { estimateLinks: { planned: plan.estimateLinks.length, invoiceNotImported: plan.estimateLinksInvoiceNotImported } }),
      ...(plan.receiptSeries.length > 0 && { receiptSeries: { links: plan.receiptSeriesLinks.length, ...seriesRecurringCounts(plan) } }),
      ...(plan.settlements.length > 0 && { settlements: settlementYears(plan) }),
      ...(taxOffice !== undefined && { taxOffice }),
      ...(plan.bankMapping && {
        bank: {
          accounts: plan.bankAccounts.length,
          entries: plan.entries.filter((entry) => entry.lines.some((line) => line.accountRef.kind === 'bank_ledger')).length,
          ...(plan.cashAccounts.length > 0 && { cash: { accounts: plan.cashAccounts.length, entries: plan.entries.filter((entry) => entry.lines.some((line) => line.accountRef.kind === 'cash_ledger')).length } }),
        },
      }),
    },
    problems: mergeProblems(plan.problems, extraProblems, applied?.problems ?? [], deviationProblems),
    ...(applied !== undefined && { applied }),
  };
}

/** The console text. Everything in it comes from the report, which holds counts and codes only. */
export function formatReport(report: ImportReport): string {
  const lines: string[] = [];
  lines.push(`Import from ${report.sourceSystem} (${report.mode === 'dry_run' ? 'dry run: nothing was written' : 'applied'}), records dated before ${report.cutover}`);
  lines.push('');
  lines.push('Rows read:');
  for (const [resource, rows] of Object.entries(report.rowsRead)) lines.push(`  ${resource}: ${rows}`);
  if (report.missingResources.length > 0) lines.push(`Missing or unreadable resources: ${report.missingResources.join(', ')}`);
  if (report.blockingResources.length > 0) lines.push(`Essential resources missing (applying the plan is refused): ${report.blockingResources.join(', ')}`);
  if (report.blockingTaxYears.length > 0) lines.push(`No tax profile covers the open year(s) ${report.blockingTaxYears.join(', ')} (applying the plan is refused).`);
  lines.push('');
  const planned = report.planned;
  lines.push('Plan:');
  lines.push(`  accounts: ${planned.accounts.booking} booking, ${planned.accounts.check} check, ${planned.accounts.technical} technical`);
  lines.push(`  receipts: ${planned.receipts} (${planned.receiptsWithFile} with a file)`);
  lines.push(`  contacts: ${planned.contacts}${report.mode === 'dry_run' ? ' (planned, nothing is written)' : ''}`);
  lines.push(`  contact persons: ${planned.contactPersons} persons of organisations, ${planned.contactAddresses} further addresses`);
  lines.push(`  items: ${planned.items}${report.mode === 'dry_run' ? ' (planned, nothing is written)' : ''}; parts with stock keeping: ${planned.partsWithStock} (the stock is not taken over)`);
  lines.push(`  invoice archive: ${planned.archivedInvoices} invoices of closed years (${planned.archivedInvoicesWithFile} with a PDF)`);
  lines.push(`  entries: ${planned.entries} (${planned.entryLines} lines)`);
  lines.push(`  closed through: ${report.closedThroughYear ?? 'none'}`);
  lines.push(`  years to close: ${planned.yearsToClose.length === 0 ? 'none' : planned.yearsToClose.join(', ')}`);
  lines.push('  per year:');
  for (const year of planned.years) {
    const later = year.mode === 'open' ? `; left for later: ${year.documentsLater} documents, ${year.paymentsLater} payments` : '';
    const withPlan = report.planned.openYearPlans !== undefined;
    const openLabel = !withPlan ? 'open (not imported yet)' : report.mode === 'applied' ? 'open (receipts: see the open years below)' : 'open (not imported yet; the receipts are only planned)';
    lines.push(
      `    ${year.year} ${year.mode === 'closed' ? 'closed' : openLabel}: ${year.receipts} receipts (${year.receiptsWithFile} with a file), ${year.entries} entries${later}`,
    );
  }
  if (planned.openYearPlans !== undefined) {
    lines.push(report.mode === 'applied' ? '  plan for open years:' : '  plan for open years (planned, nothing is written):');
    for (const year of planned.openYearPlans) {
      const left = Object.entries(year.notPlanned).map(([reason, count]) => `${reason} ${count}`);
      lines.push(`    ${year.year}: ${year.unpaid + year.paid} receipts planned (${year.unpaid} unpaid, ${year.paid} paid); not planned: ${left.length === 0 ? 'none' : left.join(', ')}`);
    }
  }
  if (planned.openInvoiceYearPlans !== undefined) {
    lines.push(report.mode === 'applied' ? '  plan for open invoices:' : '  plan for open invoices (planned, nothing is written):');
    for (const year of planned.openInvoiceYearPlans) {
      const left = Object.entries(year.notPlanned).map(([reason, count]) => `${reason} ${count}`);
      lines.push(
        `    ${year.year}: ${year.unpaid + year.partlyPaid + year.paid + year.cancelled} invoices planned (${year.unpaid} unpaid, ${year.partlyPaid} partly paid, ${year.paid} paid, ${year.cancelled} cancelled; ${year.advance} advance invoices among them), ${year.contacts} contacts; not planned: ${left.length === 0 ? 'none' : left.join(', ')}`,
      );
    }
    if (planned.numberSeries !== undefined) {
      const describe = (series: PlannedSeries): string => (series.status === 'proposal' ? `set to ${series.pattern} (restart: ${series.reset}), next number ${series.example}` : `not taken over (${series.reason})`);
      lines.push(`    number series of the old system, if the series of MARIE has given out no number yet${report.mode === 'applied' ? '' : ' (planned, nothing is written)'}: invoices ${describe(planned.numberSeries.invoice)}; estimates ${describe(planned.numberSeries.estimate)}`);
    }
    if (planned.openInvoiceTotals !== undefined) lines.push(`    contacts of the planned invoices: ${planned.openInvoiceTotals.contacts}; number formats recognised: ${planned.openInvoiceTotals.numberFormats}; cancellation number formats: ${planned.openInvoiceTotals.cancellationNumberFormats}`);
  }
  if (planned.estimateLinks !== undefined) {
    lines.push(`  estimate links: ${planned.estimateLinks.planned} planned (an estimate to the invoice made from it)${planned.estimateLinks.invoiceNotImported > 0 ? `; ${planned.estimateLinks.invoiceNotImported} invoices made from an estimate are not documents of MARIE and stay unlinked` : ''}${report.mode === 'applied' ? '' : ' (planned, nothing is written)'}`);
  }
  if (planned.receiptSeries !== undefined) {
    lines.push(`  receipt series: ${planned.receiptSeries.planned} planned (a template of recurring vouchers), ${planned.receiptSeries.links} receipts join them; ${planned.receiptSeries.running} still running at the cut-over (${planned.receiptSeries.withTemplate} with a template, ${planned.receiptSeries.incomplete} without), ${planned.receiptSeries.notRunning} not running${report.mode === 'applied' ? '' : ' (planned, nothing is written)'}`);
  }
  if (planned.settlements !== undefined) {
    lines.push(report.mode === 'applied' ? '  settlements (several payment links of opposite sign on one bank transaction):' : '  settlements (several payment links of opposite sign on one bank transaction; planned, nothing is written):');
    for (const year of planned.settlements) lines.push(`    ${year.year}: ${year.planned} planned, ${year.partNotPlanned} not applied because a document is not planned, ${year.datesDiffer} not applied because the payments are dated on several days`);
  }
  if (planned.taxOffice !== undefined) {
    const office = planned.taxOffice;
    lines.push(report.mode === 'applied' ? '  tax office:' : '  tax office (planned, nothing is written):');
    for (const year of office.plannedPayments) lines.push(`    ${year.year}: ${year.count} payments to or from the tax office, booked on their bank transactions (part vat, no receipt)`);
    const money = (minor: number): string => `${minor < 0 ? '-' : ''}${Math.floor(Math.abs(minor) / 100)}.${String(Math.abs(minor) % 100).padStart(2, '0')}`;
    for (const deviation of office.closedYearDeviations) {
      lines.push(`    closed year ${deviation.year}: the old system counted ${money(deviation.amount)} paid ${deviation.kind === 'expense' ? 'to' : 'from'} the tax office as ${deviation.kind}, the tax profile treats VAT net (closed_year_vat_payment_as_expense; ask a tax advisor; not corrected by the import)`);
    }
    for (const item of office.probablyTaxAccount) lines.push(`    probably the tax account, please check: ${item.date}, ${money(item.amount)} (probably_tax_account)`);
  }
  if (planned.bank !== undefined) lines.push(`  bank accounts: ${planned.bank.accounts} (${planned.bank.entries} entries move their ledger accounts)`);
  if (planned.bank?.cash !== undefined) lines.push(`  cash box: ${planned.bank.cash.accounts} check accounts (${planned.bank.cash.entries} entries move the cash account)`);
  lines.push('  A year imported as closed can never be opened again.');
  if (report.applied !== undefined) {
    const applied = report.applied;
    lines.push('');
    lines.push(`Applied (${applied.status}):`);
    lines.push(`  accounts: ${applied.accounts.created} created, ${applied.accounts.existing} already there, ${applied.accountsArchived} archived`);
    lines.push(`  receipts: ${applied.receipts.created} created, ${applied.receipts.existing} already there, ${applied.receiptsWithFileStored} files stored`);
    lines.push(`  entries: ${applied.entries.created} created, ${applied.entries.existing} already there`);
    lines.push(`  contacts: ${applied.contacts.created} created, ${applied.contacts.existing} already there`);
    if (applied.contactDetails !== undefined) {
      const details = applied.contactDetails;
      lines.push(`  contact persons added: ${details.persons} persons, ${details.addresses} further addresses`);
    }
    lines.push(`  items: ${applied.items.created} created, ${applied.items.existing} already there`);
    if (applied.bank !== undefined) {
      const bank = applied.bank;
      const unreadable = Object.entries(bank.transactions.unreadable).map(([reason, count]) => `${reason} ${count}`);
      lines.push(`  bank accounts: ${bank.accounts.created} created, ${bank.accounts.existing} already there`);
      lines.push(`  bank statements: ${bank.statements.created} imported, ${bank.statements.existing} already there`);
      lines.push(
        `  bank transactions: ${bank.transactions.added} added, ${bank.transactions.duplicates} duplicates, ${bank.transactions.skippedAfterSeam} after the seam, ${bank.transactions.skippedZero} of amount 0` +
          `${unreadable.length === 0 ? '' : `, unreadable: ${unreadable.join(', ')}`}`,
      );
      lines.push(`  bank matches: ${bank.matches.created} created, ${bank.matches.existing} already there`);
    }
    if (applied.open !== undefined) {
      lines.push(`  open years${applied.open.stopped ? ' (NOT applied: a check before the receipts failed, see the reason codes)' : ''}:`);
      for (const year of applied.open.years) {
        const refused = Object.entries(year.refused).map(([reason, count]) => `${reason} ${count}`);
        lines.push(
          `    ${year.year}: ${year.receipts.created} receipts created, ${year.receipts.existing} already there; now ${year.ready} ready, ${year.inReview} in review, ${year.booked} booked${year.other > 0 ? `, ${year.other} otherwise` : ''}` +
            `; refused: ${refused.length === 0 ? 'none' : refused.join(', ')}`,
        );
      }
    }
    if (applied.drafts !== undefined) {
      lines.push(`  draft vouchers: ${applied.drafts.created} receipts in review created, ${applied.drafts.existing} already there${Object.keys(applied.drafts.refused).length > 0 ? `, refused: ${Object.entries(applied.drafts.refused).map(([reason, count]) => `${reason} ${count}`).join(', ')}` : ''}`);
    }
    if (applied.openInvoices !== undefined) {
      const invoices = applied.openInvoices;
      lines.push(`  open invoices${invoices.stopped ? ' (NOT applied: a check before the invoices failed, see the reason codes)' : ''}:`);
      for (const year of invoices.years) {
        const refused = Object.entries(year.refused).map(([reason, count]) => `${reason} ${count}`);
        lines.push(
          `    ${year.year}: ${year.invoices.created} invoices created, ${year.invoices.existing} already there; now ${year.unpaid} unpaid, ${year.partlyPaid} partly paid, ${year.paid} paid${year.cancelled > 0 ? `, ${year.cancelled} cancelled` : ''}${year.other > 0 ? `, ${year.other} otherwise` : ''}` +
            `; cancelled pairs: ${year.cancellations.created} created, ${year.cancellations.existing} already there, ${year.cancellationsWithoutFile} cancellations without a file; ${year.paymentsBooked} payments booked, ${year.withoutFile} without a file; refused: ${refused.length === 0 ? 'none' : refused.join(', ')}`,
        );
      }
      lines.push(`    number series: ${invoices.sequence}; cancellation number series: ${invoices.cancellationSequence}; estimate number series: ${invoices.estimateSequence}`);
    }
    if (applied.estimates !== undefined) {
      const estimates = applied.estimates;
      const refused = Object.entries(estimates.refused).map(([reason, count]) => `${reason} ${count}`);
      lines.push(
        `  estimates${estimates.stopped ? ' (NOT applied: a check before the estimates failed, see the reason codes)' : ''}: ${estimates.estimates.created} created, ${estimates.estimates.existing} already there; now ${estimates.issued} issued, ${estimates.accepted} accepted, ${estimates.declined} declined${estimates.other > 0 ? `, ${estimates.other} otherwise` : ''}` +
          `; ${estimates.withoutFile} without a file; refused: ${refused.length === 0 ? 'none' : refused.join(', ')}`,
      );
      if (estimates.links !== undefined) {
        const links = estimates.links;
        const linkRefused = Object.entries(links.refused).map(([reason, count]) => `${reason} ${count}`);
        lines.push(`    estimate links: ${links.planned} planned, ${links.created} created, ${links.existing} already there, ${links.skipped} skipped; refused: ${linkRefused.length === 0 ? 'none' : linkRefused.join(', ')}`);
      }
    }
    if (applied.receiptSeries !== undefined) {
      const series = applied.receiptSeries;
      const refused = Object.entries(series.refused).map(([reason, count]) => `${reason} ${count}`);
      const linkRefused = Object.entries(series.links.refused).map(([reason, count]) => `${reason} ${count}`);
      lines.push(
        `  receipt series: ${series.series.created} created, ${series.series.existing} already there, ${series.skipped} not made (no receipt), ${series.withoutFile} without a file; running: ${series.recurring.templateSet} given kind and template, ${series.recurring.withoutTemplate} without a template; refused: ${refused.length === 0 ? 'none' : refused.join(', ')}` +
          `; links: ${series.links.planned} planned, ${series.links.created} created, ${series.links.existing} already there, ${series.links.skipped} skipped; refused: ${linkRefused.length === 0 ? 'none' : linkRefused.join(', ')}`,
      );
    }
    if (applied.taxOffice !== undefined) {
      lines.push('  tax office payments:');
      for (const year of applied.taxOffice.years) {
        const refused = Object.entries(year.refused).map(([reason, count]) => `${reason} ${count}`);
        lines.push(`    ${year.year}: ${year.booked} booked, ${year.existing} already there, ${year.skipped} skipped; refused: ${refused.length === 0 ? 'none' : refused.join(', ')}`);
      }
    }
    if (applied.settlements !== undefined) {
      lines.push('  settlements:');
      for (const year of applied.settlements.years) {
        const refused = Object.entries(year.refused).map(([reason, count]) => `${reason} ${count}`);
        lines.push(`    ${year.year}: ${year.applied} applied, ${year.existing} already there, ${year.skipped} skipped; refused: ${refused.length === 0 ? 'none' : refused.join(', ')}`);
      }
    }
    if (applied.assetDetails !== undefined) {
      const details = applied.assetDetails;
      lines.push(`  details of the old asset register: ${details.added} added, ${details.updated} replaced, ${details.unchanged} unchanged`);
    }
    if (applied.invoiceArchive !== undefined) {
      const archive = applied.invoiceArchive;
      const refused = Object.entries(archive.refused).map(([reason, count]) => `${reason} ${count}`);
      lines.push(`  invoice archive: ${archive.created} added (${archive.withFile} with a PDF), ${archive.existing} already there, ${archive.skipped} are documents; refused: ${refused.length === 0 ? 'none' : refused.join(', ')}`);
    }
    lines.push(`  years closed: ${applied.yearsClosed.length === 0 ? 'none' : applied.yearsClosed.join(', ')}${applied.yearsLeftOpen.length > 0 ? `; left open: ${applied.yearsLeftOpen.join(', ')}` : ''}`);
  }
  lines.push('');
  lines.push(report.problems.length === 0 ? 'Reason codes: none' : 'Reason codes (record kind, count):');
  for (const problem of report.problems) {
    const info = (REASONS as Record<string, { disposition: string; text: string }>)[problem.reason];
    lines.push(`  ${problem.reason} [${info?.disposition ?? 'skipped'}] ${problem.kind}: ${problem.count}`);
  }
  return `${lines.join('\n')}\n`;
}
