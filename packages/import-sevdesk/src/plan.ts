/**
 * The mapping core: an export in memory in, a neutral import plan out. No file system, no clock (today is passed in),
 * no database; every decision is a rule listed in docs/spikes/0017-import-sevdesk-notes.md.
 *
 * What this is, and is not: sevdesk (bookkeeping system 1.0, cash basis) has no journal. A booking there is a voucher
 * or an invoice with positions per booking account, marked as paid by bank transactions. The entries of the plan are a
 * RECONSTRUCTION of what sevdesk reported, derived per payment, and not a copy of a journal.
 *
 * Tolerance: unknown fields are ignored, missing or odd values never throw. A record that cannot be mapped is counted
 * under a reason code and skipped, or imported and flagged; nothing is guessed. Counts and codes are all the plan
 * remembers about problems: never a value of a record.
 */
import { deriveRate } from '@marie/core';
import { assetRegisterOf, type PlannedAssetDetails } from './asset-details.js';
import { archivedInvoiceOf, type PlannedArchivedInvoice } from './archive-plan.js';
import { titleOf } from './titles.js';
import { reconcileSums } from './sums-rounding.js';
import { subtractAmounts, sumAmounts, takePayment, type Amounts } from './allocate.js';
import { calendarDate, cleanText, compareIds, flag, idOf, parseBasisPoints, parseMinorUnits, scalarText } from './decimal.js';
import { discountedPositions, scanEstimates, type EstimateCandidate, type EstimateCounts, type PlannedEstimate } from './estimates.js';
import type { ExportData, FileCheck, ResourceName } from './export-reader.js';
import { ESSENTIAL_RESOURCES, KEPT_ONLY_RESOURCES } from './export-reader.js';
import { invoiceCombinationKey } from './combination-key.js';
import { exceptionKey, choicesFor, sortExceptions, type PlanException, type VoucherTemplate } from './exceptions.js';
import { planContacts, settleContactPersons, type ContactChecks, type PlannedContact } from './contacts.js';
import { planItems, type PlannedItem } from './items.js';
import { parseIntervalMonths, planReceiptSeries, receiptSeriesName, templateOriginOf, type PlannedReceiptSeries, type ReceiptSeriesLink, type SeriesTemplateSource } from './receipt-series.js';
import { seriesRecurringCounts } from './series-template.js';
import {
  addressBlockOf,
  buildInvoiceLines,
  clipText,
  dueDateOf,
  multilineText,
  summarizeNumbers,
  unitResolver,
  type InvoiceNumberFormat,
  type OpenInvoiceCandidate,
  type OpenInvoiceHold,
  type OpenInvoiceLine,
} from './open-invoices.js';
import { proposeSeriesAll, type SeriesProposals } from './number-series.js';
import { settlementGroupsOf, type RawLink } from './settlements.js';
import { isPrivateOrIncomeTaxAccount, isVatPaymentAccount, privateAccountKind, looksLikeTaxOffice } from './vat-payment.js';
import { Problems, REASONS, type ProblemCount, type ReasonCode, type ReasonInfo, type RecordKind } from './reasons.js';

export const SOURCE_SYSTEM = 'sevdesk';
/** Booking accounts are created once per direction: an accounting type used for expenses and for revenue gives two. */
export type Direction = 'expense' | 'income';
/**
 * `bank_ledger` is never the kind of a planned account: it names the ledger account of the bank account that a mapped
 * check account was given (see `applyBankMapping`); the runner resolves it when it has made or found the bank account.
 * `cash_ledger` is the same for a check account that the bank mapping calls the cash box: it names the ledger account with the system
 * role `cash`, which the runner looks up (nothing is made).
 */
export type AccountSourceKind = 'booking_account' | 'check_account' | 'technical_account' | 'bank_ledger' | 'cash_ledger';

export interface AccountRef {
  readonly kind: AccountSourceKind;
  /** Booking accounts: `<accounting type id>:<direction>`. Check accounts and their bank ledger accounts: the id. Technical accounts: a fixed name. */
  readonly id: string;
}
export const refKey = (ref: AccountRef): string => `${ref.kind}:${ref.id}`;

export interface PlannedAccount {
  readonly ref: AccountRef;
  /** The MARIE account key. */
  readonly key: string;
  readonly name: string;
  readonly accountKind: 'asset' | 'liability' | 'income' | 'expense' | 'equity';
  readonly sourceNumber: string | null;
  /**
   * ADR-0040, section 3: the account is private (`private`) or income tax (`income_tax`). It is then created with the kind `equity` below the
   * system account `private`, and lines on an `income_tax` account carry the purpose `income_tax`. Absent: an ordinary account.
   */
  readonly privateKind?: 'private' | 'income_tax';
}

export interface PlannedReceiptLine {
  readonly description: string;
  readonly accountRef: AccountRef;
  readonly net: number;
  readonly tax: number;
  readonly rateBp: number;
  /** The old system marked the position as an asset (`isAsset`); kept on the receipt line for the proposals of ADR-0028 slice 4. */
  readonly asset: boolean;
  /** What the old system's asset register says about this position; absent when the export says nothing or nothing unambiguous. */
  readonly oldSystem?: PlannedAssetDetails;
}

export interface PlannedReceipt {
  /** The voucher id. */
  readonly sourceId: string;
  readonly kind: 'invoice' | 'other';
  /** `income`: a revenue voucher of the old system (ADR-0045); the receipt record is an income receipt (kind other). */
  readonly direction: 'expense' | 'income';
  readonly supplierName: string | null;
  readonly supplierVatId: string | null;
  readonly documentNumber: string | null;
  readonly issueDate: string;
  readonly dueDate: string | null;
  readonly currency: string;
  readonly netTotal: number;
  readonly taxTotal: number;
  readonly grossTotal: number;
  readonly iban: string | null;
  readonly lines: readonly PlannedReceiptLine[];
  /** Name of the file under `files/`, when the export has a usable one that no other receipt has. */
  readonly fileName: string | null;
  /** The date the record relates to for retention: the latest of its own date and its imported payments. */
  readonly relatesTo: string;
}

export interface PlannedEntryLine {
  readonly accountRef: AccountRef;
  /** Signed minor units, debit positive. */
  readonly amount: number;
  readonly tax?: { readonly rateBp: number; readonly baseAmount: number; readonly amount: number };
}

export interface PlannedEntry {
  /** Whether the document is an expense (voucher `C`) or revenue (voucher `D`, invoice). */
  readonly direction: 'expense' | 'revenue';
  readonly sourceKind: 'payment_link' | 'unlinked_payment';
  /** The id of the payment link (`CheckAccountTransactionLog`); for a payment without a link, `<voucher|invoice>:<id>`. */
  readonly sourceId: string;
  readonly documentKind: 'voucher' | 'invoice';
  readonly entryDate: string;
  readonly description: string;
  readonly lines: readonly PlannedEntryLine[];
  /** The voucher id of the receipt that carries the lines, if the entry belongs to a voucher. */
  readonly receiptSourceId: string | null;
  /** The bank transaction of the payment link and its check account, when both are in the export; null otherwise. */
  readonly payment: { readonly checkAccountId: string; readonly transactionId: string } | null;
}

/** A payment of an expense voucher that lies in an open year (from the boundary up to before the cut-over). */
export interface PlannedOpenPayment {
  readonly date: string;
  /** Minor units, positive. */
  readonly amount: number;
  /** The bank transaction of the payment link and its check account; both `null` for a payment without a usable link. */
  readonly transactionId: string | null;
  readonly checkAccountId: string | null;
  /** Minor units, positive: what the payment link was larger than what was open of the document. `amount` is the part that counts; the excess is not booked. Absent: none. */
  readonly excess?: number;
  /**
   * The id of the bank transaction when it is a settlement (`planSettlements`, ADR-0025, section 5): the payment is booked, together with the
   * others of that transaction, by one `bank_transaction.settle`, never alone. Absent otherwise.
   */
  readonly settlement?: string;
}

/**
 * A payment of a voucher in an open year as the bank moved it: signed like the bank transaction (money out is negative), with its
 * transaction and check account. For the vouchers that may be booked through the tax office instead of as a receipt.
 */
export interface PlannedBankPayment {
  readonly date: string;
  readonly amount: number;
  readonly transactionId: string | null;
  readonly checkAccountId: string | null;
  /**
   * The amount of the bank transaction itself, signed (money out is negative), when the export holds it; absent otherwise. A voucher that is split over
   * several bookings on one transaction (ADR-0049) is planned only when the transaction is exactly this payment.
   */
  readonly transactionAmount?: number;
}

/**
 * Why an expense voucher of an open year is not planned as a receipt, whatever the mapping says (ADR-0022, section 3). All
 * flagged: the document keeps its reason of today (`document_in_open_year`, `document_open_at_boundary`).
 */
export type OpenHold =
  | 'open_receipt_part_payments'
  | 'open_receipt_negative'
  | 'open_receipt_zero_total'
  | 'open_receipt_payment_opposite'
  | 'open_receipt_payment_unresolved';

export interface OpenCandidateLine {
  readonly description: string;
  /** The id of the booking account (accounting type) of the position. */
  readonly accountingTypeId: string;
  readonly accountNumber: string | null;
  readonly accountName: string | null;
  /** The account's `translationCode` in the export (built-in accounts carry one); the standard table checks it. */
  readonly accountTranslationCode: string | null;
  /** The account is one of the old system's built-in chart (the export row has no `sevClient`), not one of the customer. */
  readonly accountBuiltIn: boolean;
  readonly net: number;
  readonly tax: number;
  readonly rateBp: number;
  /** The old system marked the position as an asset (`isAsset`). */
  readonly asset: boolean;
}

/**
 * A voucher in a foreign currency, as an open year's candidate holds it (ADR-0041): the amounts of the document in its own currency (the fields of
 * the candidate itself are the Euro amounts of the old system). The currency is the one of the candidate's `currency`.
 */
export interface ForeignCandidate {
  readonly netTotal: number;
  readonly taxTotal: number;
  readonly grossTotal: number;
  /** Per candidate line, in order. */
  readonly lines: readonly { readonly net: number; readonly tax: number }[];
  /** The rate the old system used, implied by the totals (units of the foreign currency per base unit, 8 decimals); `null` when the Euro gross is not positive. */
  readonly impliedRate: string | null;
  /** The supply day of the voucher: its `deliveryDate` and the end of the period (`deliveryDateUntil`, else the same day); `null` when the voucher has no delivery date (the issue date counts then). */
  readonly serviceDateFrom: string | null;
  readonly serviceDateTo: string | null;
}

/** The header of a receipt as the closed receipts carry it. */
export type ReceiptHeader = Omit<PlannedReceipt, 'lines' | 'fileName' | 'relatesTo' | 'direction'>;

/**
 * An expense voucher that is in scope for an open year: dated in an open year, or dated before the boundary and not paid at
 * all before it. Built by `buildPlan` from the export alone (no mapping, no country module); `applyAccountMapping` decides
 * which of them become `openReceipts`. Holds names of the account: it is never printed.
 */
export interface OpenCandidate extends ReceiptHeader {
  /** The open year the receipt belongs to: the year of its date, or the first open year for a document dated before the boundary. */
  readonly planYear: number;
  readonly taxType: string;
  /** The tax set of a voucher of tax type `custom`. */
  readonly taxSetId: string | null;
  readonly candidateLines: readonly OpenCandidateLine[];
  /** The latest of its date and its payments (for the retention of its file). */
  readonly relatesTo: string;
  /** The voucher is in a foreign currency (ADR-0041) and the run was told how to convert it: the amounts of the document. `null` for a voucher in the base currency. */
  readonly foreign: ForeignCandidate | null;
  readonly fileName: string | null;
  /** The finding about its file, flagged if the receipt is planned. */
  readonly fileProblem: ReasonCode | null;
  readonly truncated: boolean;
  /** How many positions are marked as assets: flagged `position_asset_open_year` if the receipt is planned. */
  readonly assetPositions: number;
  /** The valid payments in open years, in date order. */
  readonly payments: readonly PlannedOpenPayment[];
  /** Why it cannot be planned whatever the mapping says; `null`: it can. */
  readonly hold: OpenHold | null;
  /** `C`: an expense voucher; `D`: a revenue voucher. A revenue voucher on a VAT payment, private or income tax account (`vatPaymentOnly`) is a tax office or private payment; any other is an income receipt (ADR-0045 slice 4). */
  readonly direction: 'C' | 'D';
  /** Every position is on a VAT payment account of the old system (name "bezahlte Umsatzsteuer" or DATEV number 3500) or on a private or income tax account (ADR-0040). */
  readonly vatPaymentOnly: boolean;
  /** The payments before the cut-over that lie in the open years, with the sign the bank moved them (also a refund: a payment of the opposite direction). */
  readonly bankPayments: readonly PlannedBankPayment[];
}

export interface PlannedOpenReceiptLine {
  readonly description: string;
  /** The key of the category in the country's chart template (for example `AT:ea.office_supplies`); part 2 resolves it to the organization's account by its template key. */
  readonly categoryKey: string | null;
  /** `null` with `categoryKey` `null`: an asset line of a receipt whose account has no target; the person capitalises the line (ADR-0027, section 4). */
  readonly taxCodeKey: string | null;
  readonly net: number;
  readonly tax: number;
  /** The rate of the source, in basis points. */
  readonly rateBp: number;
  /** The old system marked the position as an asset: the line comes in with that hint. Absent: not. */
  readonly asset?: boolean;
}

/**
 * An expense voucher of an open year as an ordinary MARIE receipt (the runner applies it after the closed part).
 * `unpaid`: no payment before the cut-over, it comes in ready (or in review, if it does not pass the checks of a receipt).
 * `paid`: exactly one payment that covers the whole document, it is booked on that date through the stored bank transaction.
 */
export interface PlannedOpenReceipt extends Omit<ReceiptHeader, 'kind'> {
  /**
   * `credit_note`: a revenue voucher that the mapping calls the refund of an expense (`expense_refund`): an expense receipt of kind `credit_note` (positive
   * amounts credited, an expense category, input tax codes; booking reverses the signs), its payment a credit on the bank account. `direction` is absent then.
   */
  readonly kind: ReceiptHeader['kind'] | 'credit_note';
  /** `income`: a revenue voucher that comes in as an income receipt (ADR-0045 slice 4; its lines name income categories and output tax codes). Absent: an expense receipt. */
  readonly direction?: 'income';
  readonly state: 'unpaid' | 'paid';
  readonly planYear: number;
  readonly lines: readonly PlannedOpenReceiptLine[];
  readonly fileName: string | null;
  readonly relatesTo: string;
  /** Empty for `unpaid`; the one payment for `paid`. */
  readonly payments: readonly PlannedOpenPayment[];
  /**
   * The document is dated before the range of the country module and was paid in an open year (ADR-0022, section 3): the rate is the one the
   * old system booked, the tax codes are those of the payment date, and the booking is asked for by payment date (`rateByPaymentDate`). Flagged
   * `open_document_before_knowledge`. Absent otherwise.
   */
  readonly rateFromSource?: boolean;
  /**
   * The voucher is in a foreign currency (ADR-0041): `currency` and the totals and lines of this record are the document's own, the `payments`
   * are the Euro amounts of the old system (`amountPaid`). `as_booked`: the rate of the old system (`rate`) is used for the VAT; `marie`: ADR-0026.
   */
  readonly foreignConversion?: { readonly choice: 'as_booked' | 'marie'; readonly rate: string | null; readonly serviceDateFrom: string | null; readonly serviceDateTo: string | null };
  /**
   * A person decided that this voucher comes in for review (`as_receipt_for_review`, ADR-0024): no payments are imported for it, it is made
   * as a receipt and left in review, not booked. Flagged `open_receipt_by_decision`. `false` for every receipt that a mapping planned.
   */
  readonly byDecision: boolean;
  /**
   * At least one position is marked as an asset in the old system (ADR-0027, section 4): the receipt is made and left in review, never booked
   * or matched by the run (the person capitalises the line or books it as a low-value asset), and it is never part of a settlement.
   * Flagged `position_asset_open_year`. Absent: no.
   */
  readonly hasAsset?: boolean;
  /**
   * A line was booked at 0 % in the old system and is taken over with a tax code whose input tax is not deducted (`reinterpretZeroRated`): the gross
   * amount is kept, net and tax are split off it. The receipt is made and left in review with a note, never booked or matched by the run. Flagged
   * `open_receipt_zero_rate_reinterpreted`. Absent: no.
   */
  readonly zeroRateReinterpreted?: boolean;
}

/** A position of a draft voucher, as far as it could be read: the combination that a mapping target is looked up by, the amounts as the document shows them. */
export interface DraftVoucherLine {
  readonly description: string;
  /** The old booking account of the position; `null`: none (no target can be found). */
  readonly accountingTypeId: string | null;
  /** `null`: the rate could not be read (no target can be found). */
  readonly rateBp: number | null;
  readonly net: number;
  readonly tax: number;
  readonly asset: boolean;
  /** An invoice position (`PlannedDraftVoucher.fromInvoice`): the combination key of the invoice mapping (`invoiceCombinationKey`), `null` where the rate cannot be read; absent on a voucher. */
  readonly invoiceKey?: string | null;
}

/**
 * A voucher that is a draft in the old system (status 50), taken as it is (ADR-0042): whatever it holds, a field that is missing or does not read is
 * `null`. Comes in as a receipt in review, never booked or matched, whatever its date. The runner looks the targets of its lines up in
 * `ImportPlan.accountTargets` (a position without one comes in without a category); it asks nothing of the account mapping.
 */
export interface PlannedDraftVoucher {
  readonly sourceId: string;
  readonly kind: 'invoice' | 'other';
  readonly supplierName: string | null;
  readonly supplierVatId: string | null;
  readonly documentNumber: string | null;
  readonly issueDate: string | null;
  readonly dueDate: string | null;
  /** Only a code of three capital letters; in a foreign currency the amounts below are those of the document, nothing is converted. */
  readonly currency: string | null;
  readonly netTotal: number | null;
  readonly taxTotal: number | null;
  readonly grossTotal: number | null;
  readonly iban: string | null;
  readonly taxType: string;
  readonly taxSetId: string | null;
  /** Empty when the positions are missing or do not read as a whole. */
  readonly lines: readonly DraftVoucherLine[];
  readonly fileName: string | null;
  /** The date of the voucher, else the day it was created in the old system, else the day of the run. */
  readonly relatesTo: string;
  /** `income`: a revenue voucher (only on a review fallback, see `ImportPlan.reviewFallbacks`); absent: an expense receipt. */
  readonly direction?: 'income';
  /**
   * `true`: not a voucher but an ISSUED INVOICE of the old system that falls out, read as leniently (it is `direction: 'income'`, the customer is `supplierName`, the invoice
   * number is `documentNumber`). Only on a review fallback. It is no invoice of MARIE: the runner makes an income receipt in review of it, with its own source kind
   * (`invoice_receipt`), so that it never meets the reference an issued invoice uses. Its `sourceId` is the id of the invoice (a different id space than the vouchers').
   */
  readonly fromInvoice?: true;
}

/**
 * An issued invoice of an open year as MARIE's own issued document (part 2 applies it; MARIE does not render it again: the PDF
 * of the export is the document). `unpaid`: no payment before `--until`; `partly_paid`: payments that do not cover it;
 * `paid`: payments that cover it. Each payment is booked by its own entry.
 */
export interface PlannedOpenInvoiceLine extends OpenInvoiceLine {
  /** The key of the income category in the country's chart template; part 2 resolves it to the organization's account by its template key. */
  readonly categoryKey: string;
  readonly taxCodeKey: string;
}

/** The cancellation invoice (type `SR`) of the old system that cancels a planned invoice. Holds numbers: never printed. */
export interface PlannedCancellation {
  readonly sourceId: string;
  readonly number: string;
  readonly date: string;
  /** Name of its PDF under `files/` (`invoice-<id>.pdf`), when the export has a usable one. */
  readonly fileName: string | null;
}

/** An invoice of the export and the order it was made from (the `origin` of the invoice). */
export interface EstimateOrigin {
  readonly invoiceSourceId: string;
  readonly orderSourceId: string;
}

/** A planned link from an imported estimate to an imported invoice (source ids of the export). */
export interface EstimateLink {
  readonly invoiceSourceId: string;
  readonly estimateSourceId: string;
}

export interface PlannedOpenInvoice {
  readonly sourceId: string;
  readonly number: string;
  readonly invoiceDate: string;
  readonly deliveryDate: string | null;
  readonly deliveryDateUntil: string | null;
  readonly dueDate: string | null;
  /** The contact of `contacts` (its `sourceId`); `null`: the export has none, the address block is all there is. */
  readonly contactSourceId: string | null;
  readonly addressBlock: string | null;
  readonly headerText: string | null;
  readonly footerText: string | null;
  readonly title: string | null;
  readonly currency: string;
  /** `cancelled`: a cancellation invoice of the export cancels it (`cancellation`); it has no payments and is not open. */
  readonly state: 'unpaid' | 'partly_paid' | 'paid' | 'cancelled';
  /** `advance`: an advance invoice (type `AR`) of the old system; it comes in as an ordinary invoice and is flagged (`open_invoice_advance`). */
  readonly sourceType: 'regular' | 'advance';
  /** The cancellation invoice of the old system that cancels this invoice; `null` unless `state` is `cancelled`. */
  readonly cancellation: PlannedCancellation | null;
  readonly planYear: number;
  readonly lines: readonly PlannedOpenInvoiceLine[];
  readonly netTotal: number;
  readonly taxTotal: number;
  readonly grossTotal: number;
  /** The discount on the whole document, net (ADR-0037): the lines are before it, the totals after it; `null`: none. */
  readonly discount: number | null;
  /** Name of the PDF under `files/` (`invoice-<id>.pdf`), when the export has a usable one. */
  readonly fileName: string | null;
  readonly relatesTo: string;
  /** In date order; each one is booked by its own entry. */
  readonly payments: readonly PlannedOpenPayment[];
  /** The sum of the payments, minor units. */
  readonly paidTotal: number;
  /** As for `PlannedOpenReceipt`: dated before the range of the country module, paid in full in open years, the rate is the one of the old system. Absent otherwise. */
  readonly rateFromSource?: boolean;
}

/** What the plan for the issued invoices of an open year comes to (counts only). */
export interface OpenInvoiceYearPlan {
  readonly year: number;
  readonly insideKnowledge: boolean;
  readonly unpaid: number;
  readonly partlyPaid: number;
  readonly paid: number;
  /** Planned invoices that a cancellation invoice cancels (state `cancelled`). */
  readonly cancelled: number;
  /** Planned advance invoices (type `AR`), whatever their state. */
  readonly advance: number;
  /** Distinct contacts of the planned invoices of the year. */
  readonly contacts: number;
  /** Invoices of the year that are left for later, by flagged reason. */
  readonly notPlanned: Readonly<Record<string, number>>;
}

/** What the plan for an open year comes to (counts only). */
export interface OpenYearPlan {
  readonly year: number;
  /** The country module answers for every day of the year in scope. */
  readonly insideKnowledge: boolean;
  readonly unpaid: number;
  readonly paid: number;
  /** Documents of the year that are left for later, by flagged reason. */
  readonly notPlanned: Readonly<Record<string, number>>;
}

/** A payment link of a settlement, as the export says it: signed from the bank's point of view, minor units, never 0. */
export interface SettlementGroupLink {
  readonly documentKind: 'voucher' | 'invoice';
  readonly documentId: string;
  readonly amount: number;
}

/**
 * A bank transaction of an open year that carries several payment links, at least one against its direction, which add up to its amount
 * exactly (ADR-0025, section 5). Read from the export alone (`settlementGroupsOf`); whether it is applied depends on the mappings
 * (`planSettlements`).
 */
export interface SettlementGroup {
  readonly transactionId: string;
  readonly checkAccountId: string;
  readonly year: number;
  /** The amount of the transaction, signed, minor units. */
  readonly amount: number;
  readonly links: readonly SettlementGroupLink[];
}

export interface PlannedSettlementPart {
  readonly kind: 'receipt' | 'invoice';
  /** The id of the voucher or the invoice in the export. */
  readonly sourceId: string;
  /** What the link pays, minor units, positive. */
  readonly amount: number;
  /** The document is planned with exactly this payment. */
  readonly planned: boolean;
  /** The document is dated before the range of the country: the settlement asks for the booking by payment date. */
  readonly rateFromSource: boolean;
}

/**
 * A settlement of an open year (a transaction on a check account that is mapped to a bank account). `planned`: every document is planned with
 * its payment and all payments have one date: the run applies it with one `bank_transaction.settle`. `part_not_planned`: a document of it
 * is not planned with that payment (or appears twice), `dates_differ`: the payments are dated on several days. Of those two nothing is
 * applied, and the planned payments of its documents stay unbooked.
 */
export interface PlannedSettlement {
  readonly year: number;
  readonly transactionId: string;
  readonly checkAccountId: string;
  /** The amount of the transaction, signed, minor units. */
  readonly amount: number;
  /** The one day of the payments; `null` unless `status` is `planned`. */
  readonly paymentDate: string | null;
  readonly parts: readonly PlannedSettlementPart[];
  readonly status: 'planned' | 'part_not_planned' | 'dates_differ';
}

/** A check account the person mapped to a bank account of MARIE (see `bank-mapping.ts`). */
export interface PlannedBankAccount {
  /** The id of the check account in the export; also the source id of the external reference. */
  readonly checkAccountId: string;
  readonly name: string;
  readonly iban: string | null;
  /** The last day of the old system's transactions on this account. */
  readonly seamDate: string;
  /** For a bank account that has to be made: the first of January after the closed years, else the earliest transaction. */
  readonly startDate: string;
}

/**
 * Something that is not in the entries, with what can be said about its size without guessing: the calendar year of the
 * date it belongs to and the amount (always positive for payments), each `null` where the export does not give it.
 * Only the reconciliation totals read this; the report never does.
 */
export interface ExcludedItem {
  readonly reason: ReasonCode;
  readonly kind: RecordKind;
  readonly year: number | null;
  readonly amount: number | null;
}

export type YearMode = 'closed' | 'open';

export interface YearSummary {
  readonly year: number;
  /** `closed`: imported and closed for good. `open`: recognised and counted, not imported yet (ADR-0022, section 1). */
  readonly mode: YearMode;
  readonly receipts: number;
  readonly receiptsWithFile: number;
  readonly entries: number;
  /** Open years: documents dated in the year that were left for later (`document_in_open_year`). Zero for closed years. */
  readonly documentsLater: number;
  /** Open years: payments dated in the year that were left for later (`payment_in_open_year`). Zero for closed years. */
  readonly paymentsLater: number;
}

/**
 * A payment to the tax office (or a refund from it) that the run books through `bank_transaction.book` with the kind `tax_office` and the
 * part `vat`: the payment of a voucher whose lines the account mapping calls `tax_office_vat`. The same shape carries the two other targets
 * of ADR-0040: `income_tax` (kind `tax_office`, part `income_tax`) and `private` (kind `private`, a withdrawal or deposit by the sign).
 */
export interface PlannedTaxOfficePayment {
  /**
   * What the payment is: `vat` (the default of the target `tax_office_vat`), `income_tax` or `private`; `parts`: one transfer that pays both taxes (ADR-0049),
   * with `parts` (the lines of the voucher on `tax_office_vat` and on `income_tax`).
   */
  readonly kind: 'vat' | 'income_tax' | 'private' | 'parts';
  /** Only for `parts`: the amount per tax, minor units, positive; they add up to the absolute `amount`. */
  readonly parts?: readonly { readonly part: 'vat' | 'income_tax'; readonly amount: number }[];
  /**
   * Only for `private` (ADR-0049): the private lines of a voucher whose other lines are an ordinary receipt on the same bank transaction. `amount` is
   * the share of the transaction, not the whole of it; the run books it only when exactly this much of the transaction is left after the receipt.
   */
  readonly share?: true;
  /** The voucher of the old system. */
  readonly sourceId: string;
  readonly year: number;
  readonly date: string;
  /** Signed like the bank transaction: a payment is negative, a refund (a credit) positive. */
  readonly amount: number;
  readonly transactionId: string;
  readonly checkAccountId: string;
}

/**
 * What the old system booked as a payment to the tax office in a closed year, by direction: the entries are imported as booked (expense
 * accounts and income accounts), so the profit of MARIE counts them as the old system did. Minor units, positive.
 */
export interface ClosedVatPaymentYear {
  readonly year: number;
  /** Lines on a VAT payment account that the old system counted as an expense. */
  readonly expense: number;
  /** Lines on a VAT payment account that the old system counted as income (a refund). */
  readonly income: number;
}

/** A bank transaction that looks like a payment to or from the tax office and is not linked to a voucher on a VAT payment account. */
export interface TaxAccountCandidate {
  readonly year: number;
  readonly date: string;
  /** Signed like the bank transaction. */
  readonly amount: number;
}

export interface PlanStats {
  /** Rows read per resource. */
  readonly rows: Readonly<Record<string, number>>;
  readonly vouchersConsidered: number;
  readonly invoicesConsidered: number;
  readonly paymentLinksRead: number;
}

export interface ImportPlan {
  readonly sourceSystem: typeof SOURCE_SYSTEM;
  /** The day up to which the old system was used: records dated on or after it are out of scope. */
  readonly cutover: string;
  /** The last year imported as closed; `null`: no year is closed. */
  readonly closedThroughYear: number | null;
  /** Years after the last closed year, up to the year of the last day before the cut-over: recognised and counted, not imported yet. */
  readonly openYears: readonly number[];
  readonly accounts: readonly PlannedAccount[];
  /** Whether a bank mapping was applied (see `applyBankMapping`); without one the old bank transactions are not imported. */
  readonly bankMapping: boolean;
  /** The bank accounts of the mapping (empty without one): their check accounts have no planned account, their payments move the bank's ledger account. */
  readonly bankAccounts: readonly PlannedBankAccount[];
  /** The ids of the check accounts that the bank mapping calls the cash box (empty without one): no bank account, no stored transactions, their entries move the cash account of the organization. */
  readonly cashAccounts: readonly string[];
  readonly receipts: readonly PlannedReceipt[];
  /** Expense vouchers in scope for an open year, before any mapping. Input of `applyAccountMapping`; the runner does not read it. */
  readonly openCandidates: readonly OpenCandidate[];
  /** Whether an account mapping was applied (see `applyAccountMapping`); without one open years are counted only. */
  readonly accountMapping: boolean;
  /** The planned receipts of open years (empty without an account mapping). The runner applies them after the closed part. */
  readonly openReceipts: readonly PlannedOpenReceipt[];
  /** The receipt targets of the applied account mapping by combination key (empty without one): what a decision `as_receipt_for_review` plans a voucher with. */
  readonly accountTargets: Readonly<Record<string, { readonly category: string; readonly taxCodeKey: string }>>;
  /** The keys (of `accountTargets`) of the income rows that the mapping calls the refund of an expense (`expense_refund`): their category and code are an expense category and an input code. Absent: none. */
  readonly accountRefunds?: readonly string[];
  /** The confirmed targets of the applied invoice mapping by combination key (`invoiceCombinationKey`); absent without one. What the lines of an invoice that comes in as an income receipt for review are given, where the key fits. */
  readonly invoiceTargets?: Readonly<Record<string, { readonly category: string; readonly taxCodeKey: string }>>;
  readonly openYearPlans: readonly OpenYearPlan[];
  /** The vouchers that are drafts in the old system, whatever their date (ADR-0042). The runner makes receipts in review of them, after the receipts of the open years. */
  readonly draftVouchers: readonly PlannedDraftVoucher[];
  /**
   * For every voucher on the list of documents that fall out: what it would be as a receipt in review, read as leniently as a draft (ADR-0042; a revenue voucher
   * carries `direction: 'income'`). Not applied by itself: `applyDecisions` moves the ones a person chose into `draftVouchers`. Holds names and amounts: never
   * part of the report.
   */
  readonly reviewFallbacks: readonly PlannedDraftVoucher[];
  /** The templates of recurring vouchers (type `RV`) that at least one voucher of the plan was made from: each becomes a receipt series. The runner applies them after the receipts exist (`runner-series.ts`). */
  readonly receiptSeries: readonly PlannedReceiptSeries[];
  /** The vouchers of the plan that the old system made from a template that is in `receiptSeries`: their receipts join the series. */
  readonly receiptSeriesLinks: readonly ReceiptSeriesLink[];
  /** Every voucher of the export that was made from a template of recurring vouchers (`origin`), by voucher id: the template it points at. Whatever the plan does with the voucher. */
  readonly voucherTemplateIds: Readonly<Record<string, string>>;
  /** The templates that at least one voucher of the export was made from, by template id, with whether the export has a usable original file for it (the file route serves exactly these, besides the vouchers of the lists). */
  readonly voucherTemplates: Readonly<Record<string, VoucherTemplate>>;
  /** Issued invoices in scope for an open year, before any mapping. Input of `applyInvoiceMapping`; the runner does not read it. */
  /** The invoices of closed years for the invoice archive (ADR-0067); the runner leaves out those that are documents of MARIE. */
  readonly archivedInvoices: readonly PlannedArchivedInvoice[];
  readonly openInvoiceCandidates: readonly OpenInvoiceCandidate[];
  /** Every contact of the export that MARIE can represent, whatever years are open (ADR-0022, section 3). The runner applies them; invoices refer to them by `sourceId`. */
  readonly contacts: readonly PlannedContact[];
  /** Every part of the export that MARIE can represent as an item, whatever years are open (ADR-0036, decision 8). The runner applies them before the invoices, whose lines refer to them by `partSourceId`. */
  readonly items: readonly PlannedItem[];
  /** How many parts of the export have stock keeping (the stock is not taken over). */
  readonly partsWithStock: number;
  /** The number formats of all invoices of the export; with an invoice mapping the planned ones are counted in, too. */
  readonly invoiceNumberFormats: readonly InvoiceNumberFormat[];
  /** The same for the cancellation invoices (type `SR`) of the export; with an invoice mapping the planned ones are counted in, too. */
  readonly cancellationNumberFormats: readonly InvoiceNumberFormat[];
  /** Every number format of the cancellation invoices (type `SR`) is also a format of the other invoices: the old system numbered its cancellation documents in the invoice series. */
  readonly cancellationsShareInvoiceSeries: boolean;
  /** The number formats of the estimates (orders of type AN that are not drafts) of the export; with an invoice mapping the planned ones are counted in, too. */
  readonly estimateNumberFormats: readonly InvoiceNumberFormat[];
  /** What the number series of the old system propose for the series of MARIE (invoices, estimates), from the export alone. The run applies them in step 5 of the invoices. */
  readonly numberSeries: SeriesProposals;
  /** The estimates of the export (orders of type AN, not drafts, dated before the cut-over), before any mapping; whatever year they are dated in. Input of `applyInvoiceMapping`; the runner does not read it. */
  readonly estimateCandidates: readonly EstimateCandidate[];
  /** What the plan comes to for the estimates, in counts only (the planned and the not planned ones are zero until an invoice mapping is applied). */
  readonly estimateCounts: EstimateCounts;
  /** The planned estimates (empty without an invoice mapping). The runner applies them after the invoices (`runner-estimates.ts`). */
  readonly estimates: readonly PlannedEstimate[];
  /** Every invoice of the export (not a draft, not a cancellation invoice, any year) whose `origin` is an order, with that order: input of `applyInvoiceMapping`; the runner does not read it. */
  readonly estimateOrigins: readonly EstimateOrigin[];
  /** The planned links from an estimate to the planned invoice made from it (empty without an invoice mapping): both are planned documents. The runner links them after the invoices (`runner-estimate-links.ts`). */
  readonly estimateLinks: readonly EstimateLink[];
  /** Invoices whose origin order is a planned estimate but that are not documents of MARIE (a closed year, held back or not planned): counted only, never linked. */
  readonly estimateLinksInvoiceNotImported: number;
  /** Whether an invoice mapping was applied (see `applyInvoiceMapping`); without one issued invoices of open years are counted only. */
  readonly invoiceMapping: boolean;
  /** The planned issued invoices of open years (empty without an invoice mapping). The runner applies them after the receipts of open years (`runner-invoices.ts`). */
  readonly openInvoices: readonly PlannedOpenInvoice[];
  readonly openInvoiceYearPlans: readonly OpenInvoiceYearPlan[];
  /** The transactions of open years that look like a settlement (ADR-0025, section 5), read from the export alone. Input of `planSettlements`. */
  readonly settlementGroups: readonly SettlementGroup[];
  /** The settlements of open years on check accounts mapped to a bank account, with the planned receipts and invoices set against them (empty until the mappings are applied). The runner applies those with status `planned` after the invoices. */
  readonly settlements: readonly PlannedSettlement[];
  /** Payments of vouchers on VAT payment accounts of open years that the account mapping calls `tax_office_vat` (empty until it is applied). The runner books them. */
  readonly taxOfficePayments: readonly PlannedTaxOfficePayment[];
  /** What the closed years hold on VAT payment accounts, by year (nothing is changed; the report compares it with the tax profile). */
  readonly closedVatPayments: readonly ClosedVatPaymentYear[];
  /** Bank transactions that look like a payment to the tax office without a voucher on a VAT payment account (`probably_tax_account`). */
  readonly probablyTaxAccount: readonly TaxAccountCandidate[];
  readonly entries: readonly PlannedEntry[];
  /** From the earliest year with an imported record up to the last closed year: closed after the import. Never an open year. */
  readonly closeYears: readonly number[];
  readonly years: readonly YearSummary[];
  readonly problems: readonly ProblemCount[];
  /** Skipped or unpaid records with year and amount where known (for the reconciliation totals). */
  readonly excluded: readonly ExcludedItem[];
  /**
   * Every voucher and issued invoice that is not imported, one entry each, with its most specific reason (ADR-0024, section 4); not those out of
   * scope by the cut-over date (`document_after_cutover`), and not those that are imported and only flagged. The mappings refine it,
   * `applyDecisions` sets the decisions. Holds names and amounts: never printed, never in the report.
   */
  readonly exceptions: readonly PlanException[];
  /** Documents without a currency were taken as the base currency. */
  readonly assumedBaseCurrency: boolean;
  /** The answer of the run to how a foreign-currency voucher of an open year is converted (ADR-0041); `null`: none given. */
  readonly foreignCurrencyOpenYears: 'as_booked' | 'marie' | null;
  /** The base currency the plan was built for (ISO 4217). */
  readonly baseCurrency: string;
  /** Resources that were not in the export; essential ones make a run that applies the plan refuse to start. */
  readonly missingResources: readonly ResourceName[];
  readonly blockingResources: readonly ResourceName[];
  readonly stats: PlanStats;
}

export interface PlanOptions {
  /** `YYYY-MM-DD`, any calendar date: the day up to which the old system was used. Records dated on or after it are out of scope. */
  readonly cutover: string;
  /**
   * The last year imported as closed, or `null` for none. Its 31 December must lie before `cutover`. Every year after it
   * up to the year of the last day before `cutover` is open. There is no default: the caller has to choose.
   */
  readonly closedThroughYear: number | null;
  /** `YYYY-MM-DD`; the upper end of the plausible date range is the end of the next year. */
  readonly today: string;
  readonly baseCurrency?: string;
  /** Take the base currency for documents that have none. Off by default: a missing currency is not guessed. */
  readonly assumeBaseCurrencyWhenMissing?: boolean;
  /**
   * What the plan asks of the country for the contacts: whether a VAT number passes MARIE's check (a port: this package knows no country).
   * Without it a VAT number is taken as it is, trimmed, and not checked.
   */
  readonly contactChecks?: ContactChecks;
  /**
   * ADR-0041: how an expense voucher in a foreign currency of an open year is converted. `as_booked`: with the rate the old system used (implied by
   * the voucher's totals) and its paid Euro amount; `marie`: by MARIE's rules (ADR-0026). Without it such a voucher is not planned
   * (`currency_foreign_choice_missing`). Vouchers of closed years come in as booked either way.
   */
  readonly foreignCurrencyOpenYears?: 'as_booked' | 'marie';
}

export class PlanOptionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlanOptionsError';
  }
}

export const FIRST_PLAUSIBLE_YEAR = 2000;
const DRAFT_VOUCHER = '50';
const DRAFT_INVOICE = '100';
const PAID = '1000';
const PARTLY_PAID = '750';

type Row = Record<string, unknown>;

const asRow = (value: unknown): Row | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : null);
/** The first of the fields that has a value. */
const pick = (row: Row, ...names: string[]): unknown => {
  for (const name of names) {
    const value = row[name];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
};

/** Rows by id; identical repeats merge, different rows with one id are all dropped. */
function byId(rows: readonly unknown[], kind: 'voucher' | 'invoice', problems: Problems): Map<string, Row> {
  const groups = new Map<string, Row[]>();
  for (const raw of rows) {
    const row = asRow(raw);
    const id = row === null ? null : idOf(row['id']);
    if (row === null || id === null) {
      problems.add('row_unreadable', kind);
      continue;
    }
    groups.set(id, [...(groups.get(id) ?? []), row]);
  }
  const result = new Map<string, Row>();
  for (const [id, group] of groups) {
    const first = group[0] as Row;
    const json = JSON.stringify(first);
    if (group.every((row) => JSON.stringify(row) === json)) {
      if (group.length > 1) problems.add('row_duplicate_merged', kind, group.length - 1);
      result.set(id, first);
    } else {
      problems.add('row_conflicting_duplicate', kind, group.length);
    }
  }
  return result;
}

/** Positions grouped by the id of their parent; identical repeats merge, conflicting duplicates drop and mark their parent(s). */
function positionsByParent(
  rows: readonly unknown[],
  parentField: 'voucher' | 'invoice',
  parents: ReadonlyMap<string, Row>,
  problems: Problems,
): { readonly byParent: Map<string, Row[]>; readonly conflictedParents: Set<string> } {
  const keyed = new Map<string, Array<{ readonly parent: string; readonly row: Row; readonly json: string }>>();
  const unkeyed: Array<{ readonly parent: string; readonly row: Row }> = [];
  for (const raw of rows) {
    const row = asRow(raw);
    const parent = row === null ? null : idOf(row[parentField]);
    if (row === null) {
      problems.add('row_unreadable', 'position');
      continue;
    }
    if (parent === null || !parents.has(parent)) {
      problems.add('position_parent_missing', 'position');
      continue;
    }
    const id = idOf(row['id']);
    if (id === null) {
      unkeyed.push({ parent, row });
    } else {
      const entry = { parent, row, json: JSON.stringify(row) };
      const group = keyed.get(id);
      if (group === undefined) keyed.set(id, [entry]);
      else group.push(entry);
    }
  }
  const byParent = new Map<string, Row[]>();
  const conflictedParents = new Set<string>();
  const push = (parent: string, row: Row): void => {
    const list = byParent.get(parent);
    if (list === undefined) byParent.set(parent, [row]);
    else list.push(row);
  };
  for (const group of keyed.values()) {
    const first = group[0]!;
    if (group.every((item) => item.json === first.json)) {
      if (group.length > 1) problems.add('row_duplicate_merged', 'position', group.length - 1);
      push(first.parent, first.row);
    } else {
      problems.add('row_conflicting_duplicate', 'position', group.length);
      for (const item of group) conflictedParents.add(item.parent);
    }
  }
  for (const item of unkeyed) push(item.parent, item.row);
  return { byParent, conflictedParents };
}

interface ParsedPosition {
  readonly amounts: Amounts;
  readonly rateBp: number;
  /** The accounting type (vouchers) or the tax type bucket (invoices) the position belongs to. */
  readonly bucket: string | null;
  readonly comment: string | null;
  readonly asset: boolean;
  /** The amounts in the document's currency (a voucher in a foreign currency, ADR-0041); `null` otherwise. */
  readonly foreign: Amounts | null;
  readonly row: Row;
}

type ParseResult = { readonly positions: readonly ParsedPosition[] } | { readonly skip: ReasonCode };

function parsePositions(rows: readonly Row[], kind: 'voucher' | 'invoice', bucketOf: (row: Row, rateBp: number) => string | null, problems: Problems, foreignCurrency = false): ParseResult {
  const positions: ParsedPosition[] = [];
  for (const row of rows) {
    let net = parseMinorUnits(pick(row, 'sumNet', 'sumNetAccounting'));
    let tax = parseMinorUnits(pick(row, 'sumTax', 'sumTaxAccounting'));
    let gross = parseMinorUnits(pick(row, 'sumGross', 'sumGrossAccounting'));
    // Invoice positions are not documented to carry all three sums: one missing sum follows from the identity.
    if (kind === 'invoice') {
      if (tax === null && net !== null && gross !== null) tax = gross - net;
      if (gross === null && net !== null && tax !== null) gross = net + tax;
      if (net === null && tax !== null && gross !== null) net = gross - tax;
    }
    if (net === null || tax === null || gross === null) return { skip: 'position_amount_unreadable' };
    if (net + tax !== gross) return { skip: 'position_amount_inconsistent' };
    let foreign: Amounts | null = null;
    if (foreignCurrency) {
      const parts = [parseMinorUnits(row['sumNetForeignCurrency']), parseMinorUnits(row['sumTaxForeignCurrency']), parseMinorUnits(row['sumGrossForeignCurrency'])];
      // no amounts in the document's currency at all: nothing to import it with
      if (row['sumNetForeignCurrency'] === undefined && row['sumTaxForeignCurrency'] === undefined && row['sumGrossForeignCurrency'] === undefined) return { skip: 'currency_foreign' };
      const [fNet, fTax, fGross] = parts;
      if (fNet === null || fTax === null || fGross === null || fNet === undefined || fTax === undefined || fGross === undefined) return { skip: 'position_amount_unreadable' };
      if (fNet + fTax !== fGross) return { skip: 'position_amount_inconsistent' };
      foreign = { net: fNet, tax: fTax, gross: fGross };
    }
    if (net === 0 && tax === 0 && gross === 0) {
      problems.add('position_empty', 'position');
      continue;
    }
    const rateBp = parseBasisPoints(pick(row, 'taxRate'));
    if (rateBp === null) return { skip: 'position_rate_unreadable' };
    const bucket = bucketOf(row, rateBp);
    if (bucket === null) return { skip: 'position_account_missing' };
    positions.push({ amounts: { net, tax, gross }, rateBp, bucket, comment: cleanText(row['comment'] ?? row['name'] ?? row['text']), asset: flag(row['isAsset']), foreign, row });
  }
  return { positions };
}

interface Link {
  readonly id: string;
  readonly transactionId: string | null;
  readonly documentKind: 'voucher' | 'invoice' | 'other';
  readonly documentId: string | null;
  readonly amount: unknown;
  readonly bookingDate: unknown;
  readonly toStatus: string | null;
}

const NOT_THE_OBJECT = new Set(['checkAccountTransaction', 'checkAccount', 'sevClient', 'createUser', 'updateUser']);

function parseLink(raw: unknown): Link | null {
  const row = asRow(raw);
  const id = row === null ? null : idOf(row['id']);
  if (row === null || id === null) return null;
  let documentKind: Link['documentKind'] = 'other';
  let documentId: string | null = null;
  for (const [field, value] of Object.entries(row)) {
    const reference = asRow(value);
    if (NOT_THE_OBJECT.has(field) || reference === null || typeof reference['objectName'] !== 'string') continue;
    documentKind = reference['objectName'] === 'Voucher' ? 'voucher' : reference['objectName'] === 'Invoice' ? 'invoice' : 'other';
    documentId = idOf(reference);
    break;
  }
  return { id, transactionId: idOf(row['checkAccountTransaction']), documentKind, documentId, amount: row['amountPaid'], bookingDate: row['bookingDate'], toStatus: scalarText(row['toStatus']) };
}

const technical = {
  paymentUnknown: { kind: 'technical_account', id: 'payment_unknown' },
  vatInput: { kind: 'technical_account', id: 'vat_input' },
  vatOutput: { kind: 'technical_account', id: 'vat_output' },
} as const satisfies Record<string, AccountRef>;

const TECHNICAL_ACCOUNTS: Readonly<Record<string, Omit<PlannedAccount, 'ref'>>> = {
  payment_unknown: { key: 'sevdesk:tech:payment_unknown', name: 'Payment account unknown (imported)', accountKind: 'asset', sourceNumber: null },
  vat_input: { key: 'sevdesk:tech:vat_input', name: 'Input tax (imported)', accountKind: 'asset', sourceNumber: null },
  vat_output: { key: 'sevdesk:tech:vat_output', name: 'Output tax (imported)', accountKind: 'liability', sourceNumber: null },
};

const safe = (text: string): string => text.toLowerCase().replace(/[^a-z0-9_.-]/g, '_').slice(0, 24);
const clip = (text: string | null, max: number): string | null => (text === null ? null : [...text].slice(0, max).join(''));

interface PaymentsOfDocument {
  readonly entries: PlannedEntry[];
  readonly local: Local;
  /** Valid payments that were not imported because they lie on or after the boundary (open year, or on or after the cut-over). */
  readonly laterPayments: number;
  /** The document's total is zero: there is nothing to pay. */
  readonly zeroTotal: boolean;
  /** What became of every payment, for the plan of an open year. */
  readonly infos: readonly PaymentInfo[];
  /** The gross amount of the document still open after the valid payments (all of it when there is none). */
  readonly openGross: number;
}

/** What became of one payment of a document. */
interface PaymentInfo {
  readonly outcome: 'imported' | 'open_year' | 'after_cutover' | 'opposite' | 'refused' | 'already_paid';
  /** `null` when the date is missing or implausible. */
  readonly date: string | null;
  /** Minor units, positive; `null` when unreadable. For a payment larger than what was open: the part that counts (what was open). */
  readonly amount: number | null;
  /** Minor units, positive: what the payment is larger than what was open of the document (not imported, not booked); `0` when it fits. */
  readonly excess: number;
  readonly transactionId: string | null;
  readonly checkAccountId: string | null;
  /** The payment has a link whose bank transaction and check account are in the export. */
  readonly resolved: boolean;
  /** The amount of a payment link as the bank moved it (signed: money out is negative); `null` for a payment without a link or an unreadable amount. */
  readonly bankAmount: number | null;
  /** The amount of the whole bank transaction (signed); `null` when the transaction is not known or its amount unreadable. */
  readonly transactionAmount: number | null;
}

/** Problems of one document, kept apart until the document is known to be kept; with year and amount for the totals. */
class Local {
  readonly problems = new Problems();
  readonly excluded: ExcludedItem[] = [];

  add(reason: ReasonCode, kind: RecordKind, info?: { readonly date: string | null; readonly amount: number | null }): void {
    this.problems.add(reason, kind);
    if (info !== undefined) this.excluded.push({ reason, kind, year: info.date === null ? null : Number(info.date.slice(0, 4)), amount: info.amount === null ? null : Math.abs(info.amount) });
  }
}

const KEPT_ONLY_REASONS = {
  VatReport: 'kept_only_vat_report',
  Reminder: 'kept_only_reminder',
  Letter: 'kept_only_letter',
  Discounts: 'kept_only_discounts',
  Email: 'kept_only_email',
  TextTemplate: 'kept_only_text_template',
  Project: 'kept_only_project',
  PartUnity: 'kept_only_part_unity',
  OrderLog: 'kept_only_order_log',
} as const satisfies Record<(typeof KEPT_ONLY_RESOURCES)[number], ReasonCode>;

export function buildPlan(data: ExportData, fileChecks: ReadonlyMap<string, FileCheck>, options: PlanOptions): ImportPlan {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(options.cutover) || calendarDate(options.cutover) === null) {
    throw new PlanOptionsError('The cut-over date must be a calendar date (YYYY-MM-DD).');
  }
  const baseCurrency = options.baseCurrency ?? 'EUR';
  const cutover = options.cutover;
  const closedThrough = options.closedThroughYear;
  if (closedThrough !== null) {
    if (!Number.isInteger(closedThrough) || closedThrough < FIRST_PLAUSIBLE_YEAR) {
      throw new PlanOptionsError(`The last closed year must be a year from ${FIRST_PLAUSIBLE_YEAR} on, or none.`);
    }
    if (`${closedThrough}-12-31` >= cutover) {
      throw new PlanOptionsError('The last closed year must end before the cut-over date: a year that is not over cannot be imported as closed.');
    }
  }
  /** The first day that is not imported as closed: the first of January after the last closed year; null when nothing is closed. */
  const boundary = closedThrough === null ? null : `${closedThrough + 1}-01-01`;
  const beforeBoundary = (date: string): boolean => boundary !== null && date < boundary;
  const lastOpenYear = Number(cutover.slice(0, 4)) - (cutover.slice(5) === '01-01' ? 1 : 0);
  const lastPlausibleYear = Number(options.today.slice(0, 4)) + 1;
  const problems = new Problems();
  const excluded: ExcludedItem[] = [];
  const exclude = (reason: ReasonCode, kind: RecordKind, date: string | null, amount: number | null): void => {
    problems.add(reason, kind);
    excluded.push({ reason, kind, year: date === null ? null : Number(date.slice(0, 4)), amount: amount === null ? null : Math.abs(amount) });
  };

  /** The documents that are not imported, by `<kind>:<id>` (ADR-0024); the mappings refine the reasons of the candidates among them. */
  const documentExceptions = new Map<string, PlanException>();
  /** The documents among them as a lenient receipt in review, by `<kind>:<id>` (collected here, their files are looked at last); an invoice with a negative gross total has none. */
  const rawFallbacks = new Map<string, Omit<PlannedDraftVoucher, 'fileName'>>();
  const except = (kind: 'voucher' | 'invoice', id: string, row: Row, reason: ReasonCode, contactName: string | null, positions?: readonly ParsedPosition[]): void => {
    if (reason === 'document_after_cutover') return;
    const date = calendarDate(row[kind === 'voucher' ? 'voucherDate' : 'invoiceDate']);
    const exported = kind === 'voucher' ? data.voucherFiles.has(id) : data.invoiceFiles.has(id);
    const check = fileChecks.get(kind === 'voucher' ? id : `invoice:${id}`);
    const header = parseMinorUnits(row['sumGross']);
    const direction = kind === 'invoice' ? 'income' : scalarText(row['creditDebit']) === 'C' ? 'expense' : scalarText(row['creditDebit']) === 'D' ? 'income' : null;
    const invoiceFallback = kind === 'invoice' ? invoiceReceiptOf(id, row, invoicePositions.byParent.get(id), contactName) : null;
    documentExceptions.set(exceptionKey(kind, id), {
      sourceKind: kind,
      sourceId: id,
      reason,
      year: date === null ? null : Number(date.slice(0, 4)),
      date,
      number: clip(cleanText(row[kind === 'voucher' ? 'description' : 'invoiceNumber']), 100),
      contactName: clip(contactName, 300),
      gross: header ?? (positions === undefined ? null : sumAmounts(positions.map((position) => position.amounts)).gross),
      currency: clip(cleanText(row['currency']), 10),
      direction,
      hasFile: exported && check !== undefined && check.ok && (kind === 'voucher' || check.mimeType === 'application/pdf'),
      template: kind === 'voucher' ? templateOf(row) : null,
      choices: choicesFor(kind, reason, kind === 'voucher' || invoiceFallback !== null),
      decision: null,
    });
    if (kind === 'voucher') {
      const fallback = draftOf(id, row, voucherPositions.byParent.get(id));
      rawFallbacks.set(exceptionKey('voucher', id), scalarText(row['creditDebit']) === 'D' ? { ...fallback, direction: 'income' } : fallback);
    } else if (invoiceFallback !== null) rawFallbacks.set(exceptionKey('invoice', id), invoiceFallback);
  };

  for (const resource of data.missing) problems.add('resource_missing', 'resource');
  for (const resource of data.unreadable) problems.add('resource_unreadable', 'resource');

  // --- the export, indexed -----------------------------------------------------------------------------------
  const vouchers = byId(data.rows.vouchers, 'voucher', problems);
  const invoices = byId(data.rows.invoices, 'invoice', problems);
  const voucherPositions = positionsByParent(data.rows.voucherPositions, 'voucher', vouchers, problems);
  const invoicePositions = positionsByParent(data.rows.invoicePositions, 'invoice', invoices, problems);

  const accountingTypes = new Map<string, { name: string | null; number: string | null; translationCode: string | null; builtIn: boolean }>();
  for (const raw of data.rows.accountingTypes) {
    const row = asRow(raw);
    const id = row === null ? null : idOf(row['id']);
    if (row !== null && id !== null) accountingTypes.set(id, { name: cleanText(row['name']), number: scalarText(row['skrAt']), translationCode: cleanText(row['translationCode']), builtIn: row['sevClient'] === null || row['sevClient'] === undefined });
  }
  const checkAccounts = new Map<string, { name: string | null }>();
  for (const raw of data.rows.checkAccounts) {
    const row = asRow(raw);
    const id = row === null ? null : idOf(row['id']);
    if (row !== null && id !== null) checkAccounts.set(id, { name: cleanText(row['name']) });
  }
  const transactions = new Map<string, { checkAccountId: string | null; valueDate: unknown; amount: number | null; date: string | null; payee: string | null; iban: string | null }>();
  for (const raw of data.rows.checkAccountTransactions) {
    const row = asRow(raw);
    const id = row === null ? null : idOf(row['id']);
    if (row !== null && id !== null) {
      const value = row['valueDate'];
      transactions.set(id, {
        checkAccountId: idOf(row['checkAccount']),
        valueDate: row['valueDate'] ?? row['entryDate'],
        amount: parseMinorUnits(row['amount']),
        date: calendarDate(value !== undefined && value !== null && value !== '' ? value : row['entryDate']),
        payee: cleanText(row['payeePayerName']),
        iban: cleanText(row['payeePayerAcctNo']),
      });
    }
  }

  const linksByDocument = new Map<string, Link[]>();
  /** Every link that points at a voucher or an invoice and at a transaction, for the settlements. */
  const rawLinks: RawLink[] = [];
  const linkKeys = new Set<string>();
  let linksRead = 0;
  for (const raw of data.rows.transactionLog) {
    const link = parseLink(raw);
    if (link === null) {
      problems.add('row_unreadable', 'payment');
      continue;
    }
    linksRead += 1;
    if (link.documentKind === 'other' || link.documentId === null) {
      problems.add('payment_link_unsupported_object', 'payment');
      continue;
    }
    const dedupe = `${link.transactionId}|${link.documentKind}|${link.documentId}|${scalarText(link.amount)}|${scalarText(link.bookingDate)}`;
    if (linkKeys.has(dedupe)) {
      problems.add('payment_link_duplicate_merged', 'payment');
      continue;
    }
    linkKeys.add(dedupe);
    // What the status after the link means is not known (the notes list it as a question): both are imported, the difference is shown.
    if (link.toStatus === '200') problems.add('payment_link_status_200', 'payment');
    else if (link.toStatus !== '400') problems.add('payment_link_status_other', 'payment');
    if (link.transactionId !== null) rawLinks.push({ transactionId: link.transactionId, documentKind: link.documentKind, documentId: link.documentId, amount: parseMinorUnits(link.amount) });
    const key = `${link.documentKind}:${link.documentId}`;
    linksByDocument.set(key, [...(linksByDocument.get(key) ?? []), link]);
  }

  // --- accounts, created when something refers to them -------------------------------------------------------
  const accounts = new Map<string, PlannedAccount>();
  const use = (ref: AccountRef): AccountRef => {
    const key = refKey(ref);
    if (accounts.has(key)) return ref;
    let account: PlannedAccount;
    if (ref.kind === 'technical_account') {
      account = { ref, ...(TECHNICAL_ACCOUNTS[ref.id] as Omit<PlannedAccount, 'ref'>) };
    } else if (ref.kind === 'check_account') {
      const name = checkAccounts.get(ref.id)?.name ?? null;
      if (name === null) problems.add('account_name_missing', 'account');
      account = { ref, key: `sevdesk:chk:${safe(ref.id)}`, name: clip(name, 200) ?? `Check account ${ref.id}`, accountKind: 'asset', sourceNumber: null };
    } else if (ref.id.startsWith('invoice:')) {
      // revenue of issued invoices: one account per tax type and rate, named by us (the export has no account for it)
      const [, taxType = 'unspecified', rate = '0'] = ref.id.split(':') as [string, string?, string?];
      account = {
        ref,
        key: `sevdesk:inv:${safe(taxType)}:${rate}`,
        name: `Invoice revenue (${taxType}, ${Number(rate) / 100} %), imported`,
        accountKind: 'income',
        sourceNumber: null,
      };
    } else {
      const [typeId = '', direction = 'expense'] = ref.id.split(':');
      const type = accountingTypes.get(typeId);
      if (type === undefined) problems.add('account_unresolved', 'account');
      else if (type.name === null) problems.add('account_name_missing', 'account');
      const privateKindOfType = type === undefined ? null : privateAccountKind(type);
      account = {
        ref,
        key: `sevdesk:ba:${safe(typeId)}:${direction === 'income' ? 'i' : 'e'}`,
        name: clip(type?.name ?? null, 200) ?? `Booking account ${typeId}`,
        accountKind: privateKindOfType === null ? (direction === 'income' ? 'income' : 'expense') : 'equity',
        sourceNumber: clip(type?.number ?? null, 100),
        ...(privateKindOfType !== null && { privateKind: privateKindOfType }),
      };
      if (privateKindOfType !== null) problems.add(privateKindOfType === 'income_tax' ? 'account_income_tax' : 'account_private', 'account');
    }
    accounts.set(key, account);
    return ref;
  };

  // --- shared by vouchers and invoices -----------------------------------------------------------------------
  const plausible = (date: string): boolean => Number(date.slice(0, 4)) >= FIRST_PLAUSIBLE_YEAR && Number(date.slice(0, 4)) <= lastPlausibleYear;
  const dateProblem = (value: unknown): { date: string } | { reason: 'date_missing' | 'date_implausible' } => {
    const date = calendarDate(value);
    if (date === null) return { reason: 'date_missing' };
    return plausible(date) ? { date } : { reason: 'date_implausible' };
  };

  const entries: PlannedEntry[] = [];
  const receipts: PlannedReceipt[] = [];
  const oldAssets = data.extras?.assets === undefined ? undefined : assetRegisterOf(data.extras.assets.assets, data.extras.assets.positions, cutover);
  /** The details of the old asset register for a position of a closed year that is marked as an asset; a position without exactly one is counted. */
  const assetDetailsOf = (position: ParsedPosition): { readonly oldSystem?: PlannedAssetDetails } => {
    if (!position.asset || oldAssets === undefined) return {};
    const found = oldAssets(idOf(position.row['id']));
    if (found === 'missing' || found === 'ambiguous') {
      problems.add(found === 'missing' ? 'asset_details_missing' : 'asset_details_ambiguous', 'position');
      return {};
    }
    return { oldSystem: found };
  };
  /** Documents whose payment links were looked at; links of any other document point at nothing that is imported. */
  const consumedLinks = new Set<string>();
  const seenFiles = new Set<string>();

  interface DocumentContext {
    readonly kind: 'voucher' | 'invoice';
    readonly id: string;
    readonly row: Row;
    /** The date of the document. */
    readonly date: string;
    readonly positions: readonly ParsedPosition[];
    /** `+1` for expenses (debit the category), `-1` for revenue. */
    readonly sign: 1 | -1;
    readonly description: string;
    readonly receiptSourceId: string | null;
    readonly accountOf: (position: ParsedPosition) => AccountRef;
    /**
     * A cancellation invoice, or an invoice that one names as its origin. The old system sets both to its paid status without
     * a payment (seen as structure in a real export: no link, paid amount 0, no pay date): that is not a payment.
     */
    readonly cancellationPair?: boolean;
  }

  /** The payments of a document as entries, in the order sevdesk's cash basis saw them. */
  function paymentsOf(doc: DocumentContext): PaymentsOfDocument {
    const local = new Local();
    consumedLinks.add(`${doc.kind}:${doc.id}`);
    const result: PlannedEntry[] = [];
    let later = 0;
    let open: Amounts[] = doc.positions.map((position) => position.amounts);
    const total = sumAmounts(open).gross;
    if (total === 0) {
      local.add('document_total_zero', doc.kind);
      return { entries: result, local, laterPayments: 0, zeroTotal: true, infos: [], openGross: 0 };
    }

    interface Payment {
      readonly sourceKind: PlannedEntry['sourceKind'];
      readonly sourceId: string;
      /** Minor units, signed as given; null when unreadable. */
      readonly amount: number | null;
      /** The amount of a payment link is signed from the bank's point of view; a payment without a link is signed like the document. */
      readonly bank: boolean;
      readonly date: unknown;
      readonly counter: AccountRef | null;
      /** The check account could not be resolved from the link. */
      readonly unresolved: boolean;
      /** The transaction of the link, when its check account is known. */
      readonly bankTransaction: { readonly checkAccountId: string; readonly transactionId: string } | null;
    }
    const payments: Payment[] = [];
    const links = linksByDocument.get(`${doc.kind}:${doc.id}`) ?? [];
    const status = scalarText(doc.row['status']);
    if (links.length > 0) {
      for (const link of links) {
        const transaction = link.transactionId === null ? undefined : transactions.get(link.transactionId);
        const checkAccountId = transaction?.checkAccountId ?? null;
        const resolved = checkAccountId !== null && checkAccounts.has(checkAccountId);
        payments.push({
          sourceKind: 'payment_link',
          sourceId: link.id,
          amount: parseMinorUnits(link.amount),
          bank: true,
          date: link.bookingDate ?? transaction?.valueDate,
          counter: resolved ? { kind: 'check_account', id: checkAccountId } : null,
          unresolved: !resolved,
          bankTransaction: resolved && link.transactionId !== null ? { checkAccountId, transactionId: link.transactionId } : null,
        });
      }
      const linked = links.reduce((sum, link) => sum + Math.abs(parseMinorUnits(link.amount) ?? 0), 0);
      const paidAmount = parseMinorUnits(doc.row['paidAmount']);
      if (paidAmount !== null && Math.abs(paidAmount) > linked) local.add('paid_amount_not_linked', doc.kind);
    } else {
      const paidAmount = parseMinorUnits(doc.row['paidAmount']);
      const paid = status === PAID || status === PARTLY_PAID || (paidAmount !== null && paidAmount !== 0);
      // An unpaid document has no entry; the caller says why it is not imported (it depends on its date).
      const settledByCancellation = doc.cancellationPair === true && (paidAmount === null || paidAmount === 0) && scalarText(doc.row['payDate']) === null;
      if (!paid || settledByCancellation) return { entries: result, local, laterPayments: 0, zeroTotal: false, infos: [], openGross: total };
      payments.push({
        sourceKind: 'unlinked_payment',
        sourceId: `${doc.kind}:${doc.id}`,
        amount: paidAmount !== null && paidAmount !== 0 ? paidAmount : total,
        bank: false,
        date: doc.row['payDate'],
        counter: null,
        unresolved: false,
        bankTransaction: null,
      });
      local.add('payment_without_link', 'payment');
    }

    const dated = payments.map((payment) => ({ payment, checked: dateProblem(payment.date) }));
    dated.sort((a, b) => {
      const [x, y] = ['date' in a.checked ? a.checked.date : '', 'date' in b.checked ? b.checked.date : ''];
      return x < y ? -1 : x > y ? 1 : compareIds(a.payment.sourceId, b.payment.sourceId);
    });

    const infos: PaymentInfo[] = [];
    for (const { payment, checked } of dated) {
      let amount = payment.amount;
      let excess = 0;
      const info = { date: 'date' in checked ? checked.date : null, amount };
      const noted = (outcome: PaymentInfo['outcome']): void => {
        infos.push({
          outcome,
          date: info.date,
          amount: amount === null ? null : Math.abs(amount),
          excess,
          transactionId: payment.bankTransaction?.transactionId ?? null,
          checkAccountId: payment.bankTransaction?.checkAccountId ?? null,
          resolved: payment.bankTransaction !== null,
          bankAmount: payment.bank && payment.amount !== null ? payment.amount : null,
          transactionAmount: payment.bankTransaction === null ? null : (transactions.get(payment.bankTransaction.transactionId)?.amount ?? null),
        });
      };
      if (amount === null || amount === 0) {
        noted('refused');
        local.add('payment_amount_invalid', 'payment', info);
        continue;
      }
      if (payment.bank) {
        // Money leaving the bank pays an expense document, money entering pays a revenue document. The opposite is a refund.
        // What the bank sign is for a document with a negative total is not in the documented structure: not guessed.
        if (total < 0) {
          noted('refused');
          local.add('payment_negative_total', 'payment', info);
          continue;
        }
        if (Math.sign(amount) !== (doc.sign === 1 ? -1 : 1)) {
          noted('opposite');
          local.add('payment_opposite_direction', 'payment', info);
          continue;
        }
        amount = Math.abs(amount);
      } else if (Math.sign(amount) !== Math.sign(total)) {
        noted('refused');
        local.add('payment_amount_invalid', 'payment', info);
        continue;
      }
      if ('reason' in checked) {
        noted('refused');
        local.add(checked.reason, 'payment', info);
        continue;
      }
      const date = checked.date;
      let parts = takePayment(open, amount);
      if (parts === null) {
        const openGross = sumAmounts(open).gross;
        if (openGross === 0) {
          // a document that is paid in full has nothing left for this payment: it is not imported and does not hold the document
          noted('already_paid');
          local.add('payment_document_already_paid', 'payment', info);
          continue;
        }
        if (Math.sign(amount) === Math.sign(openGross) && Math.abs(amount) > Math.abs(openGross)) {
          // the customer paid more than was open: the payment counts up to what is open, the excess is reported and not booked
          parts = takePayment(open, openGross);
          if (parts !== null) {
            excess = Math.abs(amount) - Math.abs(openGross);
            amount = openGross;
            local.add('payment_exceeds_document', 'payment', { date: info.date, amount: excess });
          }
        }
        if (parts === null) {
          noted('refused');
          local.add(Math.abs(amount) > Math.abs(openGross) ? 'payment_exceeds_document' : 'payment_mixed_sign_partial', 'payment', info);
          continue;
        }
      }
      const taken: Amounts[] = parts;
      open = subtractAmounts(open, taken);
      if (date >= cutover) {
        noted('after_cutover');
        local.add('payment_after_cutover', 'payment', info);
        later += 1;
        continue;
      }
      if (!beforeBoundary(date)) {
        noted('open_year');
        local.add('payment_in_open_year', 'payment', info);
        later += 1;
        continue;
      }
      noted('imported');
      if (payment.unresolved) local.add('payment_transaction_unresolved', 'payment');
      const counter = use(payment.counter ?? technical.paymentUnknown);

      const lines: PlannedEntryLine[] = [];
      let taxTotal = 0;
      let grossTotal = 0;
      doc.positions.forEach((position, index) => {
        const part = taken[index] as Amounts;
        taxTotal += part.tax;
        grossTotal += part.gross;
        if (part.net === 0) return;
        lines.push({
          accountRef: use(doc.accountOf(position)),
          amount: doc.sign * part.net,
          tax: { rateBp: position.rateBp, baseAmount: part.net, amount: part.tax },
        });
      });
      if (taxTotal !== 0) lines.push({ accountRef: use(doc.sign === 1 ? technical.vatInput : technical.vatOutput), amount: doc.sign * taxTotal });
      lines.push({ accountRef: counter, amount: -doc.sign * grossTotal });
      if (lines.length < 2) continue;
      result.push({
        direction: doc.sign === 1 ? 'expense' : 'revenue',
        sourceKind: payment.sourceKind,
        sourceId: payment.sourceId,
        documentKind: doc.kind,
        entryDate: date,
        description: clip(doc.description, 500) ?? 'Imported payment',
        lines,
        receiptSourceId: doc.receiptSourceId,
        payment: payment.bankTransaction,
      });
    }
    return { entries: result, local, laterPayments: later, zeroTotal: false, infos, openGross: sumAmounts(open).gross };
  }

  /**
   * The document is not imported. What its payments say is still kept, so that nothing is hidden behind the document's
   * own reason: a payment that lies in an open year is counted (the open year needs it later) and so is every payment
   * that was refused for a reason of its own (amount, direction, date). For a document on or after the cut-over only the
   * payments in an open year are kept, as before. Findings that only qualify an imported record are dropped.
   */
  function keepPaymentFindings(local: Local, afterCutover: boolean): void {
    for (const item of local.excluded) {
      const keep = afterCutover
        ? item.reason === 'payment_in_open_year'
        : ((REASONS[item.reason] as ReasonInfo).disposition === 'skipped' || item.reason === 'payment_exceeds_document' || item.reason === 'payment_document_already_paid') && item.reason !== 'payment_after_cutover';
      if (!keep) continue;
      problems.add(item.reason, item.kind);
      excluded.push(item);
    }
  }

  /** Why a document without an imported payment is not imported, by its date. */
  const notImportedReason = (date: string): 'document_after_cutover' | 'document_open_at_boundary' | 'document_in_open_year' =>
    date >= cutover ? 'document_after_cutover' : beforeBoundary(date) ? 'document_open_at_boundary' : 'document_in_open_year';

  /** Checks shared by both kinds. Returns what is needed to go on, or the reason to skip. */
  function prepare(
    kind: 'voucher' | 'invoice',
    row: Row,
    positionRows: readonly Row[] | undefined,
    hasConflictingPosition: boolean,
    bucketOf: (row: Row, rateBp: number) => string | null,
  ): { readonly skip: ReasonCode } | { readonly date: string; readonly positions: readonly ParsedPosition[]; readonly currency: string; readonly foreignTotals: Amounts | null; readonly discount: number | null; readonly originalPositions: readonly ParsedPosition[] } {
    const status = scalarText(row['status']);
    // a draft voucher never gets here (ADR-0042); a draft invoice is not a booking
    if (kind === 'invoice' && status === DRAFT_INVOICE) return { skip: 'document_draft' };
    const checked = dateProblem(row[kind === 'voucher' ? 'voucherDate' : 'invoiceDate']);
    if ('reason' in checked) return { skip: checked.reason };
    let currency = cleanText(row['currency']);
    if (currency === null) {
      if (options.assumeBaseCurrencyWhenMissing !== true) return { skip: 'currency_missing' };
      problems.add('currency_assumed_base_currency', kind);
      currency = baseCurrency;
    }
    // ADR-0041: an expense voucher in a currency with an ISO 4217 code is imported; an invoice in one is not
    const foreignVoucher = currency !== baseCurrency && kind === 'voucher' && /^[A-Z]{3}$/.test(currency);
    if (currency !== baseCurrency && !foreignVoucher) return { skip: 'currency_foreign' };
    if (hasConflictingPosition) return { skip: 'row_conflicting_duplicate' };
    if (positionRows === undefined || positionRows.length === 0) return { skip: 'document_without_positions' };
    const parsed = parsePositions(positionRows, kind, bucketOf, problems, foreignVoucher);
    if ('skip' in parsed) return { skip: parsed.skip };
    let positions: readonly ParsedPosition[] = parsed.positions;
    const originalPositions = positions;
    const totals = sumAmounts(positions.map((position) => position.amounts));
    const [headNet, headTax, headGross] = [parseMinorUnits(row['sumNet']), parseMinorUnits(row['sumTax']), parseMinorUnits(row['sumGross'])];
    let discount: number | null = null;
    let rounded = false;
    if (headNet !== null && headTax !== null && headGross !== null) {
      // ADR-0037: an issued invoice with a discount on the whole document: the positions less the discount give the header exactly (no rounding cent on top)
      const sumDiscounts = kind === 'invoice' ? parseMinorUnits(row['sumDiscounts']) : null;
      const exact = totals.net === headNet && totals.tax === headTax && totals.gross === headGross;
      const discounted = !exact && sumDiscounts !== null && sumDiscounts < 0 ? discountedPositions(positions.map((position) => ({ net: position.amounts.net, rateBp: position.rateBp })), -sumDiscounts) : null;
      const discountedTotals = discounted === null ? null : sumAmounts(discounted);
      if (discounted !== null && discountedTotals !== null && discountedTotals.net === headNet && discountedTotals.tax === headTax && discountedTotals.gross === headGross) {
        discount = -(sumDiscounts as number);
        positions = positions.map((position, index) => ({ ...position, amounts: discounted[index] as Amounts }));
      } else {
        // the header wins over a rounding cent in the positions (`reconcileSums`)
        const reconciled = reconcileSums(positions, { net: headNet, tax: headTax, gross: headGross });
        if (reconciled === null) return { skip: 'sums_mismatch' };
        if (reconciled.adjusted) {
          rounded = true;
          positions = positions.map((position, index) => ({ ...position, amounts: reconciled.amounts[index] as Amounts }));
        }
      }
    }
    let foreignTotals: Amounts | null = null;
    if (foreignVoucher) {
      const [fNet, fTax, fGross] = [parseMinorUnits(row['sumNetForeignCurrency']), parseMinorUnits(row['sumTaxForeignCurrency']), parseMinorUnits(row['sumGrossForeignCurrency'])];
      if (fNet !== null && fTax !== null && fGross !== null) {
        const reconciled = reconcileSums(positions.map((position) => ({ amounts: position.foreign as Amounts, rateBp: position.rateBp })), { net: fNet, tax: fTax, gross: fGross });
        if (reconciled === null) return { skip: 'sums_mismatch' };
        if (reconciled.adjusted) {
          rounded = true;
          positions = positions.map((position, index) => ({ ...position, foreign: reconciled.amounts[index] as Amounts }));
        }
      }
      foreignTotals = sumAmounts(positions.map((position) => position.foreign as Amounts));
    }
    if (rounded) problems.add('sums_rounding_cent', kind);
    if (discount !== null) problems.add('invoice_document_discount', kind);
    return { date: checked.date, positions, currency, foreignTotals, discount, originalPositions };
  }

  /** The header of a receipt from a voucher: texts cut to what MARIE stores (`truncated` says whether anything was cut). */
  function headerOf(
    row: Row,
    issueDate: string,
    currency: string,
    direction: 'C' | 'D',
    positions: readonly ParsedPosition[],
    supplierName: string | null,
    documentNumber: string | null,
    vatId: string | null,
  ): { readonly header: ReceiptHeader; readonly truncated: boolean } {
    const totals = sumAmounts(positions.map((position) => position.amounts));
    const iban = clip(cleanText(row['iban'])?.replace(/\s+/g, '') ?? null, 34);
    let truncated = false;
    const fit = (text: string | null, max: number): string | null => {
      if (text !== null && [...text].length > max) truncated = true;
      return clip(text, max);
    };
    const header: ReceiptHeader = {
      sourceId: idOf(row['id']) as string,
      kind: direction === 'C' ? 'invoice' : 'other',
      supplierName: fit(supplierName, 300),
      supplierVatId: fit(vatId, 50),
      documentNumber: fit(documentNumber, 100),
      issueDate,
      dueDate: calendarDate(row['paymentDeadline']),
      currency,
      netTotal: totals.net,
      taxTotal: totals.tax,
      grossTotal: totals.gross,
      iban,
    };
    return { header, truncated };
  }

  /** The template a voucher was made from (resolved as the series do), with what a person needs to find its document; `null` when it was made from nothing or from something that is no template of the export. */
  function templateOf(row: Row): VoucherTemplate | null {
    const id = templateOriginOf(row, templateRows);
    if (id === null || id === 'unknown') return null;
    const template = templateRows.get(id) as Row;
    return { voucherId: id, name: receiptSeriesName(template), intervalMonths: parseIntervalMonths(template['recurringInterval']), hasFile: templateFileUsable(id) };
  }

  /**
   * What a running template says about the receipts it makes (supplier, VAT id, IBAN and one line per position), for the template version of its
   * series. `null` when the template is not an expense, is in a foreign currency (or has none and the run does not assume the base currency), has
   * a conflicting duplicate position or none, or a position cannot be read: the series then comes in without a template (`receipt_series_template_incomplete`).
   */
  function templateSourceOf(id: string, row: Row): SeriesTemplateSource | null {
    if (scalarText(row['creditDebit']) === 'D') return null;
    let currency = cleanText(row['currency']);
    if (currency === null && options.assumeBaseCurrencyWhenMissing === true) currency = baseCurrency;
    if (currency !== baseCurrency) return null;
    const positionRows = voucherPositions.byParent.get(id);
    if (voucherPositions.conflictedParents.has(id) || positionRows === undefined || positionRows.length === 0) return null;
    const parsed = parsePositions(positionRows, 'voucher', (position) => idOf(position['accountingType']), new Problems(), false);
    if ('skip' in parsed || parsed.positions.length === 0) return null;
    const taxType = scalarText(row['taxType']) ?? 'unspecified';
    const taxSetId = idOf(row['taxSet']);
    return {
      supplierName: clip(cleanText(row['supplierName']), 300),
      supplierVatId: clip(cleanText(row['vatNumber']), 50),
      iban: clip(cleanText(row['iban'])?.replace(/\s+/g, '') ?? null, 34),
      currency,
      lines: parsed.positions.map((position, index) => ({
        description: clip(position.comment, 300) ?? `Position ${index + 1}`,
        accountingTypeId: String(position.bucket),
        taxType,
        taxSetId,
        rateBp: position.rateBp,
        net: position.amounts.net,
        tax: position.amounts.tax,
        asset: position.asset,
      })),
    };
  }

  /** The template has a file that can be read (the checks of every file, not the one of bytes shared with another record). */
  function templateFileUsable(templateId: string): boolean {
    return data.voucherFiles.has(templateId) && fileChecks.get(templateId)?.ok === true;
  }

  /** The file of a voucher: its name when it is usable and no other receipt has the same bytes, else why not. */
  function fileOf(id: string, row: Row): { readonly fileName: string | null; readonly problem: ReasonCode | null } {
    const exported = data.voucherFiles.get(id);
    if (exported === undefined) {
      if (idOf(row['document']) !== null) return { fileName: null, problem: 'file_not_in_export' };
      // a voucher made from a template has no file of its own: the template carries it (the series of the receipt)
      const template = templateOriginOf(row, templateRows);
      if (template !== null && template !== 'unknown' && templateFileUsable(template)) return { fileName: null, problem: 'file_on_template' };
      return { fileName: null, problem: 'file_no_document_reference' };
    }
    const check = fileChecks.get(id);
    if (check === undefined || !check.ok) return { fileName: null, problem: check === undefined ? 'file_unreadable' : check.reason };
    if (seenFiles.has(check.sha256)) return { fileName: null, problem: 'file_content_shared' };
    seenFiles.add(check.sha256);
    return { fileName: exported, problem: null };
  }

  /**
   * Why an expense voucher of an open year cannot be planned as a receipt whatever the mapping says, from what became of
   * its payments. Only payments before the cut-over count (one dated on or after it belongs to MARIE's time): the receipt
   * is `unpaid` without any, `paid` with exactly one that covers the whole document.
   */
  function holdOf(total: number, infos: readonly PaymentInfo[], validCount: number): OpenHold | null {
    if (total < 0) return 'open_receipt_negative';
    if (total === 0) return 'open_receipt_zero_total';
    const relevant = infos.filter((info) => info.date === null || info.date < cutover);
    if (relevant.some((info) => info.outcome === 'opposite')) return 'open_receipt_payment_opposite';
    if (relevant.some((info) => info.outcome === 'refused')) return 'open_receipt_payment_unresolved';
    const valid = relevant.filter((info) => info.outcome === 'open_year');
    if (valid.length !== validCount) return 'open_receipt_payment_unresolved';
    if (valid.length === 0) return null;
    if (valid.length > 1) return 'open_receipt_part_payments';
    const only = valid[0] as PaymentInfo;
    if (!only.resolved) return 'open_receipt_payment_unresolved';
    return only.amount !== total ? 'open_receipt_part_payments' : null;
  }

  /**
   * Why an issued invoice of an open year cannot be planned whatever the mapping says, from its type and what became of its
   * payments (the same reading as for receipts). Every payment before the cut-over has to be usable; whether its check account is
   * mapped to a bank account is asked when the mapping is applied.
   */
  function invoiceHoldOf(
    invoiceType: string | null,
    cancelled: boolean,
    number: string | null,
    total: number,
    negativeLine: boolean,
    partlyBefore: boolean,
    infos: readonly PaymentInfo[],
    validCount: number,
    discounted: boolean,
  ): OpenInvoiceHold | null {
    if (invoiceType === 'SR') return 'open_invoice_cancellation';
    if (cancelled) return 'open_invoice_cancelled';
    if (invoiceType === 'TR' || invoiceType === 'ER') return 'open_invoice_advance_or_final';
    if (invoiceType !== 'RE' && invoiceType !== 'AR') return 'open_invoice_type_unsupported';
    if (number === null) return 'open_invoice_number_missing';
    if (total < 0 || negativeLine) return 'open_invoice_negative';
    if (total === 0) return 'open_invoice_zero_total';
    // ADR-0037: no discount on the whole document of an advance invoice; the command would refuse it at the run
    if (invoiceType === 'AR' && discounted) return 'open_invoice_advance_discount';
    if (partlyBefore) return 'open_invoice_partly_paid_before_boundary';
    const relevant = infos.filter((info) => info.date === null || info.date < cutover);
    if (relevant.some((info) => info.outcome === 'opposite')) return 'open_invoice_payment_opposite';
    if (relevant.some((info) => info.outcome === 'refused')) return 'open_invoice_payment_unresolved';
    const valid = relevant.filter((info) => info.outcome === 'open_year');
    if (valid.length !== validCount || valid.some((info) => !info.resolved)) return 'open_invoice_payment_unresolved';
    return null;
  }

  /** The PDF of an issued invoice: its name when it is a usable PDF that no other file has the same bytes of, else why not. */
  function invoiceFileOf(id: string): { readonly fileName: string | null; readonly problem: ReasonCode | null } {
    const exported = data.invoiceFiles.get(id);
    if (exported === undefined) return { fileName: null, problem: 'file_not_in_export' };
    const check = fileChecks.get(`invoice:${id}`);
    if (check === undefined || !check.ok) return { fileName: null, problem: check === undefined ? 'file_unreadable' : check.reason };
    if (check.mimeType !== 'application/pdf') return { fileName: null, problem: 'file_type_unsupported' };
    if (seenFiles.has(check.sha256)) return { fileName: null, problem: 'file_content_shared' };
    seenFiles.add(check.sha256);
    return { fileName: exported, problem: null };
  }

  /** The PDF of an estimate (`order-<id>.pdf`): as for an issued invoice. */
  function orderFileOf(id: string): { readonly fileName: string | null; readonly problem: ReasonCode | null } {
    const exported = data.orderFiles.get(id);
    if (exported === undefined) return { fileName: null, problem: 'file_not_in_export' };
    const check = fileChecks.get(`order:${id}`);
    if (check === undefined || !check.ok) return { fileName: null, problem: check === undefined ? 'file_unreadable' : check.reason };
    if (check.mimeType !== 'application/pdf') return { fileName: null, problem: 'file_type_unsupported' };
    if (seenFiles.has(check.sha256)) return { fileName: null, problem: 'file_content_shared' };
    seenFiles.add(check.sha256);
    return { fileName: exported, problem: null };
  }

  /** The expense vouchers in scope for an open year, collected while the vouchers are read; their files are looked at afterwards. */
  const rawCandidates: Array<Omit<OpenCandidate, 'fileName' | 'fileProblem'>> = [];
  /** The draft vouchers, collected while the vouchers are read; their files are looked at afterwards. */
  const rawDrafts: Array<Omit<PlannedDraftVoucher, 'fileName'>> = [];
  /** A draft voucher as it is: every field that is missing or does not read is `null`, positions that do not read as a whole are left out (ADR-0042). */
  function draftOf(id: string, row: Row, positionRows: readonly Row[] | undefined, invoice?: { readonly contactName: string | null }): Omit<PlannedDraftVoucher, 'fileName'> {
    const rawCurrency = cleanText(row['currency']);
    const currency = rawCurrency !== null && /^[A-Z]{3}$/.test(rawCurrency) ? rawCurrency : null;
    const foreign = currency !== null && currency !== baseCurrency;
    const sumNames = foreign ? (['sumNetForeignCurrency', 'sumTaxForeignCurrency', 'sumGrossForeignCurrency'] as const) : (['sumNet', 'sumTax', 'sumGross'] as const);
    const taxType = scalarText(row['taxType']) ?? 'unspecified';
    const taxSetId = idOf(row['taxSet']);
    const smallSettlement = flag(row['smallSettlement']);
    // the positions: all of them read, or none is used
    let lines: DraftVoucherLine[] = [];
    let linesRead = positionRows !== undefined && positionRows.length > 0 && (currency !== null || rawCurrency === null);
    if (linesRead) {
      for (const [index, position] of (positionRows as readonly Row[]).entries()) {
        const net = parseMinorUnits(foreign ? position['sumNetForeignCurrency'] : pick(position, 'sumNet', 'sumNetAccounting'));
        const tax = parseMinorUnits(foreign ? position['sumTaxForeignCurrency'] : pick(position, 'sumTax', 'sumTaxAccounting'));
        const gross = parseMinorUnits(foreign ? position['sumGrossForeignCurrency'] : pick(position, 'sumGross', 'sumGrossAccounting'));
        if (net === null || tax === null || gross === null || net + tax !== gross) {
          linesRead = false;
          break;
        }
        if (net === 0 && tax === 0) continue;
        const rateBp = parseBasisPoints(pick(position, 'taxRate'));
        lines.push({
          description: clip(cleanText(position['comment'] ?? position['name'] ?? position['text']), 300) ?? `Position ${index + 1}`,
          // an invoice position has no booking account of the old system: the key of the invoice mapping is what a target is looked up by
          accountingTypeId: invoice === undefined ? idOf(position['accountingType']) : null,
          rateBp,
          net,
          tax,
          asset: invoice === undefined && flag(position['isAsset']),
          ...(invoice !== undefined && { invoiceKey: rateBp === null ? null : invoiceCombinationKey(taxType, taxType === 'custom' ? taxSetId : null, smallSettlement, rateBp) }),
        });
      }
    }
    if (!linesRead || lines.length > 100) lines = [];
    const header = sumNames.map((name) => parseMinorUnits(row[name]));
    const total = (index: number, key: 'net' | 'tax'): number | null => header[index] ?? (lines.length > 0 ? lines.reduce((sum, line) => sum + line[key], 0) : null);
    const netTotal = total(0, 'net');
    const taxTotal = total(1, 'tax');
    const grossTotal = header[2] ?? (netTotal !== null && taxTotal !== null && lines.length > 0 ? netTotal + taxTotal : null);
    // a date outside the plausible years is left empty, as it is refused for any other voucher
    const plausibleDate = (value: unknown): string | null => {
      const date = calendarDate(value);
      return date !== null && plausible(date) ? date : null;
    };
    const issueDate = plausibleDate(row[invoice === undefined ? 'voucherDate' : 'invoiceDate']);
    return {
      sourceId: id,
      kind: invoice === undefined && scalarText(row['creditDebit']) === 'C' ? 'invoice' : 'other',
      supplierName: clip(invoice === undefined ? cleanText(row['supplierName']) : invoice.contactName, 300),
      supplierVatId: invoice === undefined ? clip(cleanText(row['vatNumber']), 50) : null,
      documentNumber: clip(cleanText(row[invoice === undefined ? 'description' : 'invoiceNumber']), 100),
      issueDate,
      dueDate: invoice === undefined ? plausibleDate(row['paymentDeadline']) : issueDate === null ? plausibleDate(row['paymentDeadline']) : plausibleDate(dueDateOf(row, issueDate)),
      currency,
      netTotal,
      taxTotal,
      grossTotal,
      iban: invoice === undefined ? clip(cleanText(row['iban'])?.replace(/\s+/g, '') ?? null, 34) : null,
      taxType,
      taxSetId,
      lines,
      relatesTo: issueDate ?? plausibleDate(row['create']) ?? options.today,
    };
  }
  /**
   * An issued invoice that falls out, as an income receipt in review (the owner's decision of 2026-12-10): read as leniently as a draft voucher, from the invoice row and its
   * positions (the customer's name from its contact). `null` for a negative gross total: a credit is no income receipt, the invoice offers no choice.
   */
  function invoiceReceiptOf(id: string, row: Row, positionRows: readonly Row[] | undefined, contactName: string | null): Omit<PlannedDraftVoucher, 'fileName'> | null {
    const receipt = draftOf(id, row, positionRows, { contactName });
    if (receipt.grossTotal !== null && receipt.grossTotal < 0) return null;
    return { ...receipt, direction: 'income', fromInvoice: true };
  }
  // --- vouchers ----------------------------------------------------------------------------------------------
  const voucherIds = [...vouchers.keys()].sort(compareIds);
  /** The vouchers of type `RV` (templates of recurring vouchers), by id. */
  const templateRows = new Map<string, Row>();
  // known before the first voucher is looked at: the file of a voucher made from a template is judged by the template's
  for (const id of voucherIds) if (scalarText((vouchers.get(id) as Row)['voucherType']) === 'RV') templateRows.set(id, vouchers.get(id) as Row);
  let vouchersConsidered = 0;
  for (const id of voucherIds) {
    const row = vouchers.get(id) as Row;
    vouchersConsidered += 1;
    // A voucher of the recurring type is a template, not a booking: it is never a receipt, a candidate or a draft (it becomes a receipt series, see below).
    if (scalarText(row['voucherType']) === 'RV') {
      templateRows.set(id, row);
      problems.add('voucher_recurring', 'voucher');
      continue;
    }
    const direction = scalarText(row['creditDebit']);
    if (scalarText(row['status']) === DRAFT_VOUCHER) {
      // a draft of the revenue direction comes in as an income receipt (ADR-0045); a draft without a readable direction stays an expense one
      const draft = draftOf(id, row, voucherPositions.byParent.get(id));
      rawDrafts.push(direction === 'D' ? { ...draft, direction: 'income' } : draft);
      problems.add('open_receipt_draft', 'voucher');
      continue;
    }
    const typeIdOf = (position: Row): string | null => idOf(position['accountingType']);
    const dirName: Direction = direction === 'D' ? 'income' : 'expense';
    const prepared = prepare('voucher', row, voucherPositions.byParent.get(id), voucherPositions.conflictedParents.has(id), (position) => {
      const typeId = typeIdOf(position);
      return typeId === null ? null : `${typeId}:${dirName}`;
    });
    if ('skip' in prepared) {
      exclude(prepared.skip, 'voucher', calendarDate(row['voucherDate']), null);
      except('voucher', id, row, prepared.skip, cleanText(row['supplierName']));
      continue;
    }
    if (direction !== 'C' && direction !== 'D') {
      exclude('document_direction_unknown', 'voucher', prepared.date, null);
      except('voucher', id, row, 'document_direction_unknown', cleanText(row['supplierName']), prepared.positions);
      continue;
    }
    // ADR-0041: a voucher in a foreign currency comes in as booked in a closed year, expense or revenue; an open year converts expense vouchers only (a revenue voucher there falls out like a Euro one)
    const foreignVoucher = prepared.currency !== baseCurrency;
    const supplierName = cleanText(row['supplierName']);
    const documentNumber = cleanText(row['description']);
    const vatId = cleanText(row['vatNumber']);
    const description = ['Imported payment:', supplierName, documentNumber].filter((part) => part !== null).join(' ');
    const doc: DocumentContext = {
      kind: 'voucher',
      id,
      row,
      date: prepared.date,
      positions: prepared.positions,
      sign: direction === 'C' ? 1 : -1,
      description,
      receiptSourceId: id,
      accountOf: (position) => ({ kind: 'booking_account', id: position.bucket as string }),
    };
    const payments = paymentsOf(doc);
    const issueDate = prepared.date;
    // Imported: a document with a payment before the boundary, and a document with nothing to pay that lies before it.
    if (payments.entries.length === 0 && !(payments.zeroTotal && beforeBoundary(issueDate))) {
      let reason: ReasonCode = notImportedReason(issueDate);
      const total = sumAmounts(prepared.positions.map((position) => position.amounts)).gross;
      // ADR-0041: a voucher in a foreign currency that an open year would take is not planned until the person has chosen how it is converted
      const foreignChoice = options.foreignCurrencyOpenYears;
      const planYearOfVoucher = boundary !== null && issueDate < boundary ? Number(boundary.slice(0, 4)) : Number(issueDate.slice(0, 4));
      const inOpenYear = closedThrough === null || planYearOfVoucher > closedThrough;
      const typeOfPosition = (position: ParsedPosition): { name: string | null; number: string | null; translationCode: string | null } | undefined => accountingTypes.get(String(position.bucket).split(':')[0] as string);
      const vatPaymentOnly = prepared.positions.length > 0 && prepared.positions.every((position) => {
        const type = typeOfPosition(position);
        return type !== undefined && (isVatPaymentAccount(type) || isPrivateOrIncomeTaxAccount(type));
      });
      // ADR-0041 section 3 and ADR-0045 slice 4: the choice is asked for an expense voucher and for a revenue voucher that comes in as an income receipt; a revenue voucher
      // on a tax-office, private or income-tax account is a payment booked in Euro through its bank transaction and needs none.
      if (foreignVoucher && !(direction === 'D' && vatPaymentOnly) && foreignChoice === undefined && reason !== 'document_after_cutover' && inOpenYear) reason = 'currency_foreign_choice_missing';
      exclude(reason, 'voucher', prepared.date, total);
      except('voucher', id, row, reason, supplierName, prepared.positions);
      keepPaymentFindings(payments.local, issueDate >= cutover);
      if (reason === 'currency_foreign_choice_missing') continue;
      // A voucher in scope for an open year is a candidate for the plan of open years (see `applyAccountMapping`): an expense voucher, a revenue voucher that is a refund of VAT or of income tax or a private
      // deposit (every position on such an account: it may be booked through the tax office or as private), and any other revenue voucher, which comes in as an income receipt (ADR-0045 slice 4).
      if (reason !== 'document_after_cutover') {
        const built = headerOf(row, issueDate, prepared.currency, direction, prepared.positions, supplierName, documentNumber, vatId);
        const valid = payments.infos.filter((info) => info.outcome === 'open_year' && info.date !== null && info.amount !== null);
        const openPayments = valid.map((info): PlannedOpenPayment => ({ date: info.date as string, amount: info.amount as number, transactionId: info.transactionId, checkAccountId: info.checkAccountId, ...(info.excess > 0 && { excess: info.excess }) }));
        const relatesTo = [issueDate, ...openPayments.map((payment) => payment.date)].reduce((a, b) => (a > b ? a : b));
        // a revenue voucher on a tax office, private or income tax account is booked in Euro through its bank transaction; every other voucher of an open year is converted by the person's choice
        const taxOfficeLike = direction === 'D' && vatPaymentOnly;
        const foreignTotals = taxOfficeLike ? null : prepared.foreignTotals;
        const deliveryFrom = calendarDate(row['deliveryDate']);
        const deliveryUntil = calendarDate(row['deliveryDateUntil']);
        const serviceTo = deliveryFrom === null ? null : deliveryUntil !== null && deliveryUntil >= deliveryFrom ? deliveryUntil : deliveryFrom;
        const foreignOfCandidate: ForeignCandidate | null =
          foreignTotals === null
            ? null
            : {
                netTotal: foreignTotals.net,
                taxTotal: foreignTotals.tax,
                grossTotal: foreignTotals.gross,
                lines: prepared.positions.map((position) => ({ net: (position.foreign as Amounts).net, tax: (position.foreign as Amounts).tax })),
                impliedRate: foreignTotals.gross > 0 && built.header.grossTotal > 0 ? deriveRate(foreignTotals.gross, prepared.currency, built.header.grossTotal, baseCurrency) : null,
                serviceDateFrom: deliveryFrom,
                serviceDateTo: serviceTo,
              };
        rawCandidates.push({
          ...built.header,
          // the amounts of a foreign tax office or private revenue voucher are the Euro amounts of the old system (see above)
          ...(taxOfficeLike && { currency: baseCurrency }),
          foreign: foreignOfCandidate,
          planYear: boundary !== null && issueDate < boundary ? Number(boundary.slice(0, 4)) : Number(issueDate.slice(0, 4)),
          taxType: scalarText(row['taxType']) ?? 'unspecified',
          taxSetId: idOf(row['taxSet']),
          candidateLines: prepared.positions.map((position, index) => {
            const typeId = String(position.bucket).split(':')[0] as string;
            const type = accountingTypes.get(typeId);
            return {
              description: clip(position.comment, 300) ?? `Position ${index + 1}`,
              accountingTypeId: typeId,
              accountNumber: clip(type?.number ?? null, 100),
              accountName: clip(type?.name ?? null, 200),
              accountTranslationCode: clip(type?.translationCode ?? null, 100),
              accountBuiltIn: type?.builtIn ?? false,
              net: position.amounts.net,
              tax: position.amounts.tax,
              rateBp: position.rateBp,
              // an income receipt has no asset (ADR-0045 section 2): the flag of a revenue position is not carried
              asset: direction === 'C' && position.asset,
            };
          }),
          truncated: built.truncated,
          assetPositions: direction === 'C' ? prepared.positions.filter((position) => position.asset).length : 0,
          payments: openPayments,
          relatesTo,
          hold: holdOf(total, payments.infos, valid.length),
          direction,
          vatPaymentOnly,
          bankPayments: payments.infos
            .filter((info) => (info.outcome === 'open_year' || info.outcome === 'opposite') && info.date !== null && info.date < cutover && !beforeBoundary(info.date) && info.bankAmount !== null)
            .map((info): PlannedBankPayment => ({ date: info.date as string, amount: info.bankAmount as number, transactionId: info.transactionId, checkAccountId: info.checkAccountId, ...(info.transactionAmount !== null && { transactionAmount: info.transactionAmount }) })),
        });
      }
      continue;
    }
    problems.merge(payments.local.problems.list());
    excluded.push(...payments.local.excluded);
    if (payments.entries.length > 0 && payments.laterPayments > 0) problems.add('document_partly_paid_at_boundary', 'voucher');
    problems.add('position_asset', 'position', prepared.positions.filter((position) => position.asset).length);

    // the receipt: the voucher as booked, with every position
    // a voucher in a foreign currency: the record keeps the document's own amounts; the entries (above) hold the Euro amounts of the old system (ADR-0041)
    const lines: PlannedReceiptLine[] = prepared.positions.map((position, index) => ({
      description: clip(position.comment, 300) ?? `Position ${index + 1}`,
      accountRef: use(doc.accountOf(position)),
      net: (position.foreign ?? position.amounts).net,
      tax: (position.foreign ?? position.amounts).tax,
      rateBp: position.rateBp,
      asset: position.asset,
      ...assetDetailsOf(position),
    }));
    const built = headerOf(row, issueDate, prepared.currency, direction, prepared.foreignTotals === null ? prepared.positions : prepared.positions.map((position) => ({ ...position, amounts: position.foreign as Amounts })), supplierName, documentNumber, vatId);
    if (foreignVoucher) problems.add('currency_foreign_closed', 'voucher');
    if (built.truncated) problems.add('field_truncated', 'voucher');

    // the file
    const file = fileOf(id, row);
    if (file.problem !== null) problems.add(file.problem, 'file');

    const latest = [issueDate, ...payments.entries.map((entry) => entry.entryDate)].reduce((a, b) => (a > b ? a : b));
    receipts.push({ ...built.header, direction: direction === 'C' ? 'expense' : 'income', lines, fileName: file.fileName, relatesTo: latest });
    entries.push(...payments.entries);
  }

  // --- invoices ----------------------------------------------------------------------------------------------
  const invoiceIds = [...invoices.keys()].sort(compareIds);
  let invoicesConsidered = 0;
  /** The invoice that a cancellation invoice (type SR) points at (its `origin`), if it names an invoice at all. */
  const originOf = (invoice: Row): string | null => {
    const origin = asRow(invoice['origin']);
    return origin === null || origin['objectName'] !== 'Invoice' ? null : idOf(origin);
  };
  /** The invoices that a cancellation invoice (type SR, not a draft) of the export points at, with how many cancellations name each. */
  const cancelledInvoices = new Map<string, number>();
  for (const invoice of invoices.values()) {
    if (scalarText(invoice['invoiceType']) !== 'SR' || scalarText(invoice['status']) === DRAFT_INVOICE) continue;
    const target = originOf(invoice);
    if (target !== null) cancelledInvoices.set(target, (cancelledInvoices.get(target) ?? 0) + 1);
  }
  const unitOf = unitResolver(data.rows.units);
  const contactPlan = planContacts({ contacts: data.rows.contacts, contactAddresses: data.rows.contactAddresses, communicationWays: data.rows.communicationWays, communicationWayKeys: data.extras?.communicationWayKeys }, problems, options.contactChecks);
  const itemPlan = planItems({ parts: data.rows.parts, units: data.rows.units }, problems);
  const contactOf = contactPlan.find;
  const contactNameOf = (invoice: Row): string | null => {
    const contactId = idOf(invoice['contact']);
    return contactId === null ? null : (contactOf(contactId)?.name ?? null);
  };
  const rawInvoiceCandidates: Array<Omit<OpenInvoiceCandidate, 'fileName' | 'fileProblem'>> = [];
  /** The payment entries of each invoice in the closed years, for the invoice archive. */
  const closedEntries = new Map<string, readonly PlannedEntry[]>();
  for (const id of invoiceIds) {
    const row = invoices.get(id) as Row;
    invoicesConsidered += 1;
    const taxType = safe(scalarText(row['taxType']) ?? 'unspecified');
    const prepared = prepare('invoice', row, invoicePositions.byParent.get(id), invoicePositions.conflictedParents.has(id), (_position, rateBp) => `invoice:${taxType}:${rateBp}`);
    if ('skip' in prepared) {
      exclude(prepared.skip, 'invoice', calendarDate(row['invoiceDate']), null);
      except('invoice', id, row, prepared.skip, contactNameOf(row));
      continue;
    }
    const number = cleanText(row['invoiceNumber']);
    const doc: DocumentContext = {
      kind: 'invoice',
      id,
      row,
      date: prepared.date,
      positions: prepared.positions,
      sign: -1,
      description: number === null ? 'Imported payment: invoice' : `Imported payment: invoice ${number}`,
      receiptSourceId: null,
      accountOf: (position) => ({ kind: 'booking_account', id: position.bucket as string }),
      cancellationPair: (scalarText(row['invoiceType']) === 'SR' && scalarText(row['status']) !== DRAFT_INVOICE) || cancelledInvoices.has(id),
    };
    const payments = paymentsOf(doc);
    const invoiceTotal = sumAmounts(prepared.positions.map((position) => position.amounts));
    /** An issued invoice in scope for an open year (see `OpenInvoiceCandidate`), kept for the plan of open invoices. */
    const keepAsCandidate = (partlyBefore: boolean): void => {
      // an invoice with a discount on the whole document keeps the lines as they were before it (ADR-0037); the totals are after it
      const lines = buildInvoiceLines(prepared.discount !== null ? prepared.originalPositions : prepared.positions, unitOf);
      const valid = payments.infos.filter((info) => info.outcome === 'open_year' && info.date !== null && info.amount !== null);
      const openPayments = valid.map((info): PlannedOpenPayment => ({ date: info.date as string, amount: info.amount as number, transactionId: info.transactionId, checkAccountId: info.checkAccountId, ...(info.excess > 0 && { excess: info.excess }) }));
      const issueDate = prepared.date;
      const relatesTo = [issueDate, ...openPayments.map((payment) => payment.date)].reduce((a, b) => (a > b ? a : b));
      const contactId = idOf(row['contact']);
      const contact = contactId === null ? null : contactOf(contactId);
      const invoiceType = scalarText(row['invoiceType']);
      const numberText = clipText(number, 100);
      const paidAmount = parseMinorUnits(row['paidAmount']);
      const paymentMarked = (linksByDocument.get(`invoice:${id}`)?.length ?? 0) > 0 || (paidAmount !== null && paidAmount !== 0);
      const originId = invoiceType === 'SR' ? originOf(row) : null;
      const originRow = originId === null ? undefined : invoices.get(originId);
      const [headerText, footerText, addressBlock] = [multilineText(row['headText']), multilineText(row['footText']), addressBlockOf(row)];
      const tooLong = (text: string | null, max: number): boolean => text !== null && [...text].length > max;
      rawInvoiceCandidates.push({
        sourceId: id,
        number: numberText,
        invoiceDate: issueDate,
        deliveryDate: calendarDate(row['deliveryDate']),
        deliveryDateUntil: calendarDate(row['deliveryDateUntil']),
        dueDate: dueDateOf(row, issueDate),
        contactSourceId: contact === null ? null : contact.sourceId,
        addressBlock: clipText(addressBlock, 1000),
        headerText: clipText(headerText, 2000),
        footerText: clipText(footerText, 2000),
        title: titleOf(row['header'], number),
        currency: prepared.currency,
        invoiceType,
        taxType: scalarText(row['taxType']) ?? 'unspecified',
        taxSetId: idOf(row['taxSet']),
        smallSettlement: flag(row['smallSettlement']),
        lines: lines.lines,
        netTotal: invoiceTotal.net,
        taxTotal: invoiceTotal.tax,
        grossTotal: invoiceTotal.gross,
        discount: prepared.discount,
        planYear: boundary !== null && issueDate < boundary ? Number(boundary.slice(0, 4)) : Number(issueDate.slice(0, 4)),
        relatesTo,
        truncated: tooLong(headerText, 2000) || tooLong(footerText, 2000) || tooLong(addressBlock, 1000) || tooLong(number, 100) || lines.truncated,
        detailsDiffer: lines.differ,
        textDropped: lines.textDropped,
        unitAssumed: lines.unitAssumed,
        payments: openPayments,
        hold: invoiceHoldOf(invoiceType, cancelledInvoices.has(id), numberText, invoiceTotal.gross, lines.negative, partlyBefore, payments.infos, valid.length, prepared.discount !== null),
        holdIfNotCancelled: invoiceHoldOf(invoiceType, false, numberText, invoiceTotal.gross, lines.negative, partlyBefore, payments.infos, valid.length, prepared.discount !== null),
        cancelledByCount: cancelledInvoices.get(id) ?? 0,
        paymentMarked,
        origin: originId === null ? null : { sourceId: originId, inExport: originRow !== undefined, type: originRow === undefined ? null : scalarText(originRow['invoiceType']) },
      });
    };
    if (payments.entries.length === 0 && !(payments.zeroTotal && beforeBoundary(prepared.date))) {
      const reason = notImportedReason(prepared.date);
      exclude(reason, 'invoice', prepared.date, invoiceTotal.gross);
      except('invoice', id, row, reason, contactNameOf(row), prepared.positions);
      keepPaymentFindings(payments.local, prepared.date >= cutover);
      if (reason !== 'document_after_cutover') keepAsCandidate(false);
      continue;
    }
    problems.merge(payments.local.problems.list());
    excluded.push(...payments.local.excluded);
    if (payments.entries.length > 0 && payments.laterPayments > 0) problems.add('document_partly_paid_at_boundary', 'invoice');
    // paid partly in a closed year and not in full: not planned for the open years, but said so (a candidate that is held back)
    if (payments.entries.length > 0 && (payments.laterPayments > 0 || payments.openGross > 0)) keepAsCandidate(true);
    problems.add('invoice_document_not_stored', 'invoice');
    closedEntries.set(id, payments.entries);
    entries.push(...payments.entries);
  }

  for (const [key, links] of linksByDocument) {
    if (consumedLinks.has(key)) continue;
    for (const link of links) exclude('payment_link_document_missing', 'payment', calendarDate(link.bookingDate), parseMinorUnits(link.amount));
  }

  // --- what the plan comes to --------------------------------------------------------------------------------
  const years = new Map<number, { receipts: number; receiptsWithFile: number; entries: number }>();
  const yearOf = (date: string): { receipts: number; receiptsWithFile: number; entries: number } => {
    const year = Number(date.slice(0, 4));
    const found = years.get(year) ?? { receipts: 0, receiptsWithFile: 0, entries: 0 };
    years.set(year, found);
    return found;
  };
  for (const receipt of receipts) {
    const year = yearOf(receipt.issueDate);
    year.receipts += 1;
    if (receipt.fileName !== null) year.receiptsWithFile += 1;
  }
  for (const entry of entries) yearOf(entry.entryDate).entries += 1;

  const later = (reason: ReasonCode, year: number): number => excluded.filter((item) => item.reason === reason && item.year === year).length;
  // Closed years run from the earliest year with an imported record to the last closed year; nothing else is closed.
  const first = years.size === 0 ? null : Math.min(...years.keys());
  const closeYears = first === null || closedThrough === null ? [] : Array.from({ length: Math.max(0, closedThrough - first + 1) }, (_, index) => first + index);
  // Open years: after the last closed year up to the year of the last day before the cut-over. With no closed year they
  // start at the earliest year the export has anything in scope for.
  const inScope = [...years.keys(), ...excluded.map((item) => item.year).filter((year): year is number => year !== null)].filter((year) => year <= lastOpenYear);
  const firstOpen = closedThrough !== null ? closedThrough + 1 : inScope.length === 0 ? null : Math.min(...inScope);
  const openYears = firstOpen === null ? [] : Array.from({ length: Math.max(0, lastOpenYear - firstOpen + 1) }, (_, index) => firstOpen + index);
  for (const year of openYears) if (!years.has(year)) years.set(year, { receipts: 0, receiptsWithFile: 0, entries: 0 });

  // The candidates that belong to an open year, with their files (looked at last, so that no candidate takes a file from a receipt that is imported).
  const openCandidates: OpenCandidate[] = rawCandidates
    .filter((candidate) => openYears.includes(candidate.planYear))
    .map((candidate) => {
      const file = fileOf(candidate.sourceId, vouchers.get(candidate.sourceId) as Row);
      return { ...candidate, fileName: file.fileName, fileProblem: file.problem };
    });

  // The draft vouchers, with their files (after the receipts of open years, so that a draft takes no file from them)
  const draftVouchers: PlannedDraftVoucher[] = rawDrafts.map((draft) => {
    const file = fileOf(draft.sourceId, vouchers.get(draft.sourceId) as Row);
    if (file.problem !== null) problems.add(file.problem, 'file');
    return { ...draft, fileName: file.fileName };
  });

  // The templates of recurring vouchers that a voucher of the plan was made from become receipt series (the file after the vouchers', so that no voucher loses its file to a template)
  const keptVouchers = new Map<string, string>();
  for (const receipt of receipts) keptVouchers.set(receipt.sourceId, receipt.relatesTo);
  for (const candidate of openCandidates) keptVouchers.set(candidate.sourceId, candidate.relatesTo);
  for (const draft of draftVouchers) keptVouchers.set(draft.sourceId, draft.relatesTo);
  const seriesPlan = planReceiptSeries({ templates: templateRows, vouchers, kept: keptVouchers, fileOf, plausible, problems, cutover, sourceOf: templateSourceOf });
  // no account mapping yet: every running template is without a template (`applyAccountMapping` counts again with the targets it has)
  problems.add('receipt_series_template_incomplete', 'voucher', seriesRecurringCounts({ receiptSeries: seriesPlan.series, accountTargets: {} }).incomplete);

  // Every voucher that was made from a template, kept or not (the dialogs show the template's document where the voucher has none)
  const voucherTemplateIds: Record<string, string> = {};
  const voucherTemplates: Record<string, VoucherTemplate> = {};
  for (const id of voucherIds) {
    if (templateRows.has(id)) continue;
    const template = templateOf(vouchers.get(id) as Row);
    if (template === null) continue;
    voucherTemplateIds[id] = template.voucherId;
    voucherTemplates[template.voucherId] = template;
  }

  // The same for the issued invoices: those of an open year, with the PDF each one has (looked at after the vouchers), and their contacts.
  const openInvoiceCandidates: OpenInvoiceCandidate[] = rawInvoiceCandidates
    .filter((candidate) => openYears.includes(candidate.planYear))
    .map((candidate) => {
      const file = invoiceFileOf(candidate.sourceId);
      return { ...candidate, fileName: file.fileName, fileProblem: file.problem };
    });
  // The estimates: every order of type AN that is not a draft and is dated before the cut-over, whatever year it is in (no booking depends on it). Looked at after the invoices for their files.
  const scannedEstimates = scanEstimates({
    orders: data.rows.orders,
    positions: data.rows.orderPositions,
    cutover,
    baseCurrency,
    assumeBaseCurrencyWhenMissing: options.assumeBaseCurrencyWhenMissing === true,
    plausible,
    unitOf,
    contactOf: (id) => contactOf(id),
    problems,
  });
  const estimateCandidates: EstimateCandidate[] = scannedEstimates.candidates.map((candidate) => {
    if (candidate.hold !== null) return { ...candidate, fileName: null, fileProblem: null };
    const file = orderFileOf(candidate.sourceId);
    return { ...candidate, fileName: file.fileName, fileProblem: file.problem };
  });
  const estimateNumberFormats = summarizeNumbers(scannedEstimates.numbers);
  // The invoices that name an order as their origin (the estimate they were made from); the links are planned with the invoice mapping.
  const estimateOrigins: EstimateOrigin[] = [];
  for (const invoiceSourceId of invoiceIds) {
    const row = invoices.get(invoiceSourceId) as Row;
    if (scalarText(row['invoiceType']) === 'SR' || scalarText(row['status']) === DRAFT_INVOICE) continue;
    const origin = asRow(row['origin']);
    const orderSourceId = origin === null || origin['objectName'] !== 'Order' ? null : idOf(origin);
    if (orderSourceId !== null) estimateOrigins.push({ invoiceSourceId, orderSourceId });
  }
  const allNumbers = [...invoices.values()].map((invoice) => cleanText(invoice['invoiceNumber'])).filter((number): number is string => number !== null);
  const cancellationNumbers = [...invoices.values()].filter((invoice) => scalarText(invoice['invoiceType']) === 'SR').map((invoice) => cleanText(invoice['invoiceNumber'])).filter((number): number is string => number !== null);
  const otherNumbers = [...invoices.values()].filter((invoice) => scalarText(invoice['invoiceType']) !== 'SR').map((invoice) => cleanText(invoice['invoiceNumber'])).filter((number): number is string => number !== null);
  const otherFormats = summarizeNumbers(otherNumbers);
  const cancellationFormats = summarizeNumbers(cancellationNumbers);
  const cancellationsShareInvoiceSeries = cancellationFormats.length > 0 && cancellationFormats.every((format) => otherFormats.some((other) => other.prefix === format.prefix && other.suffix === format.suffix));
  const numberSeries = proposeSeriesAll(data.rows.sequences, summarizeNumbers(allNumbers), estimateNumberFormats, Number(cutover.slice(0, 4)));
  // A record of the old system that cannot be taken over is said before anything is written (a missing record is no finding: the export may lack the file).
  for (const proposal of [numberSeries.invoice, numberSeries.estimate]) if (proposal.status === 'none' && proposal.reason !== 'sequence_missing') problems.add('open_invoice_sequence_not_taken_over', 'invoice');

  // the transactions that several links of opposite sign explain (ADR-0025, section 5): an open year, a check account of the export
  const settlementGroups = settlementGroupsOf(
    rawLinks,
    new Map([...transactions].map(([id, transaction]) => [id, { checkAccountId: transaction.checkAccountId, date: transaction.date, amount: transaction.amount }])),
    (date) => date < cutover && !beforeBoundary(date),
    (id) => checkAccounts.has(id),
  );

  // what the closed years hold on VAT payment accounts (imported as booked; the report compares it with the tax profile)
  const vatTypeIds = new Set([...accountingTypes].filter(([, type]) => isVatPaymentAccount(type)).map(([id]) => id));
  const closedVat = new Map<number, { expense: number; income: number }>();
  for (const entry of entries) {
    for (const line of entry.lines) {
      if (line.accountRef.kind !== 'booking_account') continue;
      const [typeId = '', direction = 'expense'] = line.accountRef.id.split(':');
      if (!vatTypeIds.has(typeId)) continue;
      const year = Number(entry.entryDate.slice(0, 4));
      const sums = closedVat.get(year) ?? { expense: 0, income: 0 };
      if (direction === 'income') sums.income -= line.amount;
      else sums.expense += line.amount;
      closedVat.set(year, sums);
    }
  }
  const closedVatPayments: ClosedVatPaymentYear[] = [...closedVat]
    .sort(([a], [b]) => a - b)
    .map(([year, sums]) => ({ year, expense: sums.expense, income: sums.income }))
    .filter((year) => year.expense !== 0 || year.income !== 0);

  // bank transactions that look like the tax account and are not linked to a voucher on a VAT payment account
  const vatVouchers = new Set<string>();
  for (const [parentId, positionRows] of voucherPositions.byParent) {
    if (positionRows.some((position) => vatTypeIds.has(idOf(position['accountingType']) ?? ''))) vatVouchers.add(parentId);
  }
  const linkedToVatVoucher = new Set(rawLinks.filter((link) => link.documentKind === 'voucher' && vatVouchers.has(link.documentId)).map((link) => link.transactionId));
  const probablyTaxAccount: TaxAccountCandidate[] = [...transactions]
    .filter(([id, transaction]) => transaction.date !== null && transaction.date < cutover && transaction.amount !== null && transaction.amount !== 0 && transaction.checkAccountId !== null && checkAccounts.has(transaction.checkAccountId) && !linkedToVatVoucher.has(id) && looksLikeTaxOffice({ name: transaction.payee, iban: transaction.iban }))
    .map(([, transaction]) => ({ year: Number((transaction.date as string).slice(0, 4)), date: transaction.date as string, amount: transaction.amount as number }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.amount - b.amount));
  problems.add('probably_tax_account', 'payment', probablyTaxAccount.length);

  // The lenient receipts of the vouchers that fall out, with their files, looked at after every other file so that no planned document loses its file to one of
  // them. A voucher that is an open-year candidate keeps the file the candidate got; a voucher made from a template has none of its own.
  const candidateFiles = new Map(openCandidates.map((candidate) => [candidate.sourceId, candidate.fileName]));
  const invoiceCandidateFiles = new Map(openInvoiceCandidates.map((candidate) => [candidate.sourceId, candidate.fileName]));
  const fallbackIds = (kind: 'voucher' | 'invoice'): string[] => [...rawFallbacks.entries()].filter(([, fallback]) => (fallback.fromInvoice === true) === (kind === 'invoice')).map(([, fallback]) => fallback.sourceId).sort(compareIds);
  const reviewFallbacks: PlannedDraftVoucher[] = [
    ...fallbackIds('voucher').map((id) => ({ ...(rawFallbacks.get(exceptionKey('voucher', id)) as Omit<PlannedDraftVoucher, 'fileName'>), fileName: candidateFiles.has(id) ? (candidateFiles.get(id) as string | null) : fileOf(id, vouchers.get(id) as Row).fileName })),
    // an invoice keeps the file the candidate got; any other falls back to its PDF of the export, if that is usable and no other file has the same bytes
    ...fallbackIds('invoice').map((id) => ({ ...(rawFallbacks.get(exceptionKey('invoice', id)) as Omit<PlannedDraftVoucher, 'fileName'>), fileName: invoiceCandidateFiles.has(id) ? (invoiceCandidateFiles.get(id) as string | null) : invoiceFileOf(id).fileName })),
  ];

  // The invoice archive (ADR-0067, section 2): every issued invoice that is not a draft, dated before the cut-over and either before the first open year or with a payment
  // in a closed year. Its files are looked at after all others, so that no other planned record loses its file; an invoice that got a file above keeps it.
  const invoiceFallbacks = reviewFallbacks.slice(fallbackIds('voucher').length);
  const assignedFiles = new Map([...invoiceCandidateFiles, ...invoiceFallbacks.map((fallback) => [fallback.sourceId, fallback.fileName] as const)]);
  const archivedInvoices: PlannedArchivedInvoice[] = [];
  let undatable = 0;
  for (const id of closedThrough === null ? [] : invoiceIds) {
    const row = invoices.get(id) as Row;
    if (scalarText(row['status']) === DRAFT_INVOICE) continue;
    const issueDate = calendarDate(row['invoiceDate']);
    if (issueDate === null || !plausible(issueDate)) {
      undatable += 1;
      continue;
    }
    const paid = closedEntries.get(id) ?? [];
    if (issueDate >= cutover || (!beforeBoundary(issueDate) && paid.length === 0)) continue;
    const contactId = idOf(row['contact']);
    const contactName = contactNameOf(row);
    const positions = invoicePositions.byParent.get(id) ?? [];
    archivedInvoices.push({
      ...archivedInvoiceOf({
        sourceId: id,
        row,
        positions,
        header: draftOf(id, row, positions, { contactName }),
        issueDate,
        contactSourceId: contactId === null ? null : (contactOf(contactId)?.sourceId ?? null),
        contactName,
        entries: paid,
        baseCurrency,
        assumeBaseCurrency: options.assumeBaseCurrencyWhenMissing === true,
        plausible,
      }),
      fileName: assignedFiles.has(id) ? (assignedFiles.get(id) as string | null) : invoiceFileOf(id).fileName,
    });
  }
  problems.add('invoice_archive_undatable', 'invoice', undatable);

  // the contacts that a document of the plan names stay contacts; the other persons of an organisation become its contact persons (ADR-0071)
  const namedContacts = new Set([...openInvoiceCandidates, ...estimateCandidates, ...archivedInvoices].flatMap((document) => (document.contactSourceId === null ? [] : [document.contactSourceId])));
  const contacts = settleContactPersons(contactPlan.contacts, namedContacts, problems);

  for (const resource of KEPT_ONLY_RESOURCES) problems.add(KEPT_ONLY_REASONS[resource], 'resource', data.extras?.keptOnly[resource] ?? 0);

  const blockingResources = ESSENTIAL_RESOURCES.filter((name) => data.missing.includes(name) || data.unreadable.includes(name));
  return {
    sourceSystem: SOURCE_SYSTEM,
    cutover,
    closedThroughYear: closedThrough,
    openYears,
    accounts: [...accounts.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    bankMapping: false,
    bankAccounts: [],
    cashAccounts: [],
    receipts,
    openCandidates,
    accountMapping: false,
    openReceipts: [],
    accountTargets: {},
    openYearPlans: [],
    draftVouchers,
    reviewFallbacks,
    receiptSeries: seriesPlan.series,
    receiptSeriesLinks: seriesPlan.links,
    voucherTemplateIds,
    voucherTemplates,
    archivedInvoices,
    openInvoiceCandidates,
    contacts,
    items: itemPlan.items,
    partsWithStock: itemPlan.stockEnabled,
    invoiceNumberFormats: summarizeNumbers(allNumbers),
    cancellationNumberFormats: summarizeNumbers(cancellationNumbers),
    cancellationsShareInvoiceSeries,
    estimateNumberFormats,
    numberSeries,
    estimateCandidates,
    estimateCounts: scannedEstimates.counts,
    estimates: [],
    estimateOrigins,
    estimateLinks: [],
    estimateLinksInvoiceNotImported: 0,
    invoiceMapping: false,
    openInvoices: [],
    openInvoiceYearPlans: [],
    settlementGroups,
    settlements: [],
    taxOfficePayments: [],
    closedVatPayments,
    probablyTaxAccount,
    entries,
    closeYears,
    years: [...years.entries()]
      .sort(([a], [b]) => a - b)
      .map(([year, counts]): YearSummary => {
        const open = closedThrough === null || year > closedThrough;
        return {
          year,
          mode: open ? 'open' : 'closed',
          ...counts,
          documentsLater: open ? later('document_in_open_year', year) : 0,
          paymentsLater: open ? later('payment_in_open_year', year) : 0,
        };
      }),
    problems: problems.list(),
    excluded,
    exceptions: sortExceptions([...documentExceptions.values()]),
    assumedBaseCurrency: options.assumeBaseCurrencyWhenMissing === true,
    foreignCurrencyOpenYears: options.foreignCurrencyOpenYears ?? null,
    baseCurrency,
    missingResources: [...data.missing, ...data.unreadable],
    blockingResources,
    stats: {
      rows: Object.fromEntries(Object.entries(data.rows).map(([name, rows]) => [name, rows.length])),
      vouchersConsidered,
      invoicesConsidered,
      paymentLinksRead: linksRead,
    },
  };
}
