/**
 * Everything the import has to say about a record it cannot take as it is is said with a reason code and a record
 * kind. These are the only things a report may name besides counts, field names and year labels: never a name,
 * an amount, an IBAN, a document number, a description, a file name or an id of the source.
 */

/** What a record is, in the words of the export. */
export const RECORD_KINDS = ['resource', 'row', 'voucher', 'invoice', 'position', 'payment', 'account', 'file', 'receipt', 'entry', 'year', 'contact', 'item', 'estimate'] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];

/**
 * `skipped`: the record (or the part of it the code is about) is not imported. `flagged`: it is imported, and the
 * code says what to look at. `info`: a fact about the run, not a problem.
 */
export type Disposition = 'skipped' | 'flagged' | 'info';

export interface ReasonInfo {
  readonly disposition: Disposition;
  readonly text: string;
}

export const REASONS = {
  // the export itself
  manifest_missing: { disposition: 'flagged', text: 'The export has no manifest.json: nobody can tell whether it is unchanged since it was fetched.' },
  manifest_mismatch: { disposition: 'skipped', text: 'The files of the export do not match their manifest (changed, missing or extra files, or an unreadable manifest); the import stops before reading anything.' },
  resource_missing: { disposition: 'flagged', text: 'A resource file of the export is not there (the import needs it for the part it feeds).' },
  resource_unreadable: { disposition: 'flagged', text: 'A resource file of the export is not valid JSON of the expected shape.' },
  row_unreadable: { disposition: 'skipped', text: 'A row has no usable id.' },
  row_conflicting_duplicate: { disposition: 'skipped', text: 'Two different rows claim the same id; all of them are skipped.' },
  row_duplicate_merged: { disposition: 'info', text: 'Identical rows with the same id (the paginated export listed a record twice) were merged.' },
  // documents (vouchers and invoices)
  document_draft: { disposition: 'skipped', text: 'A draft is not a booking.' },
  document_after_cutover: { disposition: 'skipped', text: 'The document is dated on or after the cut-over date and no payment of it before the boundary of the closed years is known.' },
  document_in_open_year: { disposition: 'skipped', text: 'The document is dated in an open year (after the last closed year, before the cut-over date) and no payment of it before the open years is known: it is left for the open year, not imported yet.' },
  document_open_at_boundary: { disposition: 'skipped', text: 'The document is dated in a closed year but no payment of it lies in a closed year (it is unpaid, or paid in an open year or later): it is not imported, since it could never be booked afterwards.' },
  document_partly_paid_at_boundary: { disposition: 'flagged', text: 'The document is paid partly in a closed year and partly later: it is imported as a frozen receipt with the payments of the closed years; the rest is left for the open years. Look at it.' },
  date_missing: { disposition: 'skipped', text: 'The date is missing or is not a calendar date.' },
  date_implausible: { disposition: 'skipped', text: 'The date lies outside the plausible range (before the year 2000 or after next year).' },
  currency_missing: { disposition: 'skipped', text: 'The document has no currency; it is not assumed to be the base currency unless the run is told to.' },
  currency_assumed_base_currency: { disposition: 'flagged', text: 'The document has no currency and the run was told to take the base currency.' },
  currency_foreign: { disposition: 'skipped', text: 'The document is in a currency other than the base currency and cannot be imported: an issued invoice, a currency without an ISO 4217 code, or a voucher without its amounts in that currency.' },
  currency_foreign_closed: { disposition: 'info', text: 'A voucher (expense or revenue) of a closed year is in a foreign currency: its entries hold the Euro amounts of the old system, the receipt keeps the amounts of the document.' },
  currency_foreign_choice_missing: { disposition: 'skipped', text: 'A voucher of an open year (an expense voucher, or a revenue voucher that comes in as an income receipt) is in a foreign currency and the run was not told how to convert it (as in the old system, or by MARIE\'s rules).' },
  currency_foreign_as_booked: { disposition: 'info', text: 'A voucher of an open year is in a foreign currency and comes in with the rate and the Euro amount of the old system.' },
  currency_foreign_marie: { disposition: 'info', text: 'A voucher of an open year is in a foreign currency and comes in to be converted by MARIE\'s rules (rate of the day, amount of the bank).' },
  document_without_positions: { disposition: 'skipped', text: 'The document has no positions in the export, so its split over accounts is unknown.' },
  position_parent_missing: { disposition: 'skipped', text: 'A position refers to a voucher or invoice that is not in the export (or to none).' },
  position_empty: { disposition: 'info', text: 'A position with net, tax and gross all zero was left out.' },
  position_amount_unreadable: { disposition: 'skipped', text: 'A position amount is not a decimal number with at most two decimals; the document is skipped.' },
  position_amount_inconsistent: { disposition: 'skipped', text: 'On a position net plus tax is not gross; the document is skipped.' },
  position_rate_unreadable: { disposition: 'skipped', text: 'A position tax rate cannot be read; the document is skipped.' },
  position_account_missing: { disposition: 'skipped', text: 'A voucher position names no booking account; the voucher is skipped.' },
  sums_rounding_cent: { disposition: 'flagged', text: 'The totals of a document differ from the sum of its positions by a rounding cent (the old system rounds a half cent differently in the header and in the positions): the document is imported with the totals of its header, the cent moved onto the position with the largest amount. Count: documents.' },
  invoice_document_discount: { disposition: 'flagged', text: 'An issued invoice has a discount on the whole document: in a closed year it is booked with the amounts after the discount, in an open year it is imported as a discount of that amount (net), spread over its tax rates and lines by MARIE. Count: invoices.' },
  sums_mismatch: { disposition: 'skipped', text: 'The totals of the document differ from the sum of its positions; the document is skipped.' },
  document_direction_unknown: { disposition: 'skipped', text: 'A voucher is neither an expense (C) nor a revenue (D) voucher.' },
  voucher_recurring: { disposition: 'info', text: 'The voucher is of the recurring type (RV): a template of recurring vouchers, not a booking. It is never a receipt; it is imported as a receipt series when a voucher made from it comes in (the receipts made from it join the series). Count: templates.' },
  receipt_series_unreadable: { disposition: 'flagged', text: 'A template of recurring vouchers (RV) that vouchers of the plan were made from has an interval that is not a whole number of months (years and months only) or a start date that cannot be read: no receipt series is made, its vouchers stay ordinary receipts. Count: templates.' },
  receipt_series_origin_unknown: { disposition: 'info', text: 'A voucher of the plan names an origin that is not a template of recurring vouchers in the export (a voucher of another type, or one that is not in the export): its receipt joins no series. Count: vouchers.' },
  receipt_series_not_applied: { disposition: 'info', text: 'A receipt series of the plan has no receipt in MARIE that could join it (the receipts were not imported, were refused or are not planned): the series is not made. Count: templates.' },
  receipt_series_not_running: { disposition: 'info', text: 'A template of recurring vouchers that the old system no longer ran at the cut-over (it has ended, or its latest voucher is older than two intervals before the cut-over): its series comes in without kind and template and makes nothing. Count: templates.' },
  receipt_series_template_incomplete: { disposition: 'info', text: 'A template of recurring vouchers that was still running cannot be given a template in MARIE (a position has no confirmed target in the account mapping or is an asset, the template is in a foreign currency or has no readable position, or the category is not in the chart): its series comes in without kind and template and makes nothing until a person completes it. Count: templates.' },
  asset_details_missing: { disposition: 'info', text: 'A position of a closed year is marked as an asset, but the asset register of the old system has no entry for it: the proposal comes without its details. Count: positions.' },
  asset_details_ambiguous: { disposition: 'info', text: 'A position of a closed year is marked as an asset and more than one entry of the old asset register points to it: the proposal comes without their details. Count: positions.' },
  kept_only_vat_report: { disposition: 'info', text: 'Filed VAT returns are kept in the export and not taken over. Count: rows.' },
  kept_only_reminder: { disposition: 'info', text: 'Reminders (dunning letters) are kept in the export and not taken over. Count: rows.' },
  kept_only_letter: { disposition: 'info', text: 'Letters are kept in the export and not taken over. Count: rows.' },
  kept_only_discounts: { disposition: 'info', text: 'Discounts are kept in the export and not taken over. Count: rows.' },
  kept_only_email: { disposition: 'info', text: 'Emails are kept in the export and not taken over. Count: rows.' },
  kept_only_text_template: { disposition: 'info', text: 'Text templates are kept in the export and not taken over. Count: rows.' },
  kept_only_project: { disposition: 'info', text: 'Projects are kept in the export and not taken over. Count: rows.' },
  kept_only_part_unity: { disposition: 'info', text: 'Units of items are kept in the export and not taken over. Count: rows.' },
  kept_only_order_log: { disposition: 'info', text: 'History entries of estimates and orders are kept in the export and not taken over. Count: rows.' },
  position_asset: { disposition: 'flagged', text: 'A voucher position of a closed year is marked as an asset; it is imported as booked, without depreciation or an asset record (asset.take_over_candidates lists it as a proposal). Count: positions.' },
  open_receipt_zero_rate_reinterpreted: { disposition: 'flagged', text: 'An expense voucher of an open year was booked at 0 % in the old system and is taken over with a tax code whose input tax is not deducted (for example a vehicle account): the gross amount is kept, net and tax are split off it at the rate of the code. The receipt is kept in review, not booked or matched, so the person checks that the document shows that tax. Count: vouchers.' },
  position_asset_open_year: { disposition: 'flagged', text: 'A voucher position of an open year is marked as an asset: the receipt is kept in review and is not booked or matched, so the person capitalises the line or books it as a low-value asset (ADR-0027, section 4). Count: positions.' },
  document_total_zero: { disposition: 'flagged', text: 'The gross total is zero: no entry can be derived.' },
  invoice_document_not_stored: { disposition: 'flagged', text: 'The issued invoice of a closed year is imported as booked through its payment entries; the invoice and its PDF are kept in the invoice archive, not as a document of MARIE.' },
  invoice_archive_undatable: { disposition: 'flagged', text: 'An issued invoice without a readable date is not put into the invoice archive (the unchanged export keeps it).' },
  field_truncated: { disposition: 'flagged', text: 'A text of a voucher, a planned issued invoice, a contact or an item was longer than MARIE stores and was cut.' },
  // payments
  payment_link_document_missing: { disposition: 'skipped', text: 'A payment link points at a voucher or invoice that is not in the export (or has been skipped for another reason).' },
  payment_link_unsupported_object: { disposition: 'skipped', text: 'A payment link points at something other than a voucher or an invoice (a credit note, for example).' },
  payment_link_duplicate_merged: { disposition: 'info', text: 'Payment links with the same transaction, document, amount and date were merged.' },
  payment_amount_invalid: { disposition: 'skipped', text: 'The paid amount is missing, zero, or not a number with at most two decimals (or, for a payment without a link, has another sign than the document).' },
  payment_opposite_direction: { disposition: 'skipped', text: 'The amount of the payment link has the bank sign of a refund (money in for an expense, money out for a revenue document): not imported, not interpreted.' },
  payment_negative_total: { disposition: 'skipped', text: 'The document has a negative total (a credit); the bank sign of its payments is not in the documented structure, so its payment links are not imported.' },
  payment_link_status_200: { disposition: 'info', text: 'Payment links whose status after the link is 200 (the others are 400); imported like the rest, counted to show the difference. Meaning not known.' },
  payment_link_status_other: { disposition: 'info', text: 'Payment links whose status after the link is neither 400 nor 200; imported like the rest.' },
  payment_exceeds_document: { disposition: 'flagged', text: 'The payment is larger than what was still open of the document: it is imported up to the open amount; the excess is not booked by the import (the old system did not book it either). Count: payments.' },
  payment_document_already_paid: { disposition: 'flagged', text: 'The document was paid in full by earlier payments: this further payment is not imported, and the document is planned from its other payments. Count: payments.' },
  payment_mixed_sign_partial: { disposition: 'skipped', text: 'A partial payment of a document whose positions have different signs cannot be split.' },
  payment_after_cutover: { disposition: 'skipped', text: 'The payment is dated on or after the cut-over date: it belongs to the time after the old system (open items at the cut-over).' },
  payment_in_open_year: { disposition: 'skipped', text: 'The payment is dated in an open year (after the last closed year, before the cut-over date): it is left for the open year, not imported yet.' },
  payment_without_link: { disposition: 'flagged', text: 'The document is marked paid but no payment link exists: the entry uses the pay date and the "payment account unknown" account.' },
  payment_transaction_unresolved: { disposition: 'flagged', text: 'The bank transaction of a payment link, or its check account, is not in the export: the entry uses the "payment account unknown" account.' },
  paid_amount_not_linked: { disposition: 'flagged', text: 'The document says more was paid than its payment links add up to; only the links are imported.' },
  // accounts
  account_name_missing: { disposition: 'flagged', text: 'An account has no name in the export; it gets a neutral label.' },
  account_private: { disposition: 'info', text: 'A booking account of the old system is private (private withdrawals or deposits, by the code of the built-in account or by the account mapping): it is created as an equity account below the private account (ADR-0040). Count: accounts.' },
  account_income_tax: { disposition: 'info', text: 'A booking account of the old system holds income tax (by the code of the built-in account or by the account mapping): it is created as an equity account below the private account, its lines carry the purpose income tax (ADR-0040). Count: accounts.' },
  account_unresolved: { disposition: 'flagged', text: 'A booking account that positions use is not in the accounting types of the export; it gets a neutral label.' },
  // files
  file_no_document_reference: { disposition: 'flagged', text: 'The voucher has no file reference: it is imported without a file.' },
  file_not_in_export: { disposition: 'flagged', text: 'The voucher refers to a file that is not in the export (or an issued invoice has no PDF there): it is imported or planned without a file.' },
  file_empty: { disposition: 'flagged', text: 'The exported file is empty: the voucher is imported without a file.' },
  file_type_unsupported: { disposition: 'flagged', text: 'The exported file is not a PDF, JPEG, PNG or XML (for an issued invoice: not a PDF): the voucher is imported, or the invoice planned, without a file.' },
  file_too_large: { disposition: 'flagged', text: 'The exported file is larger than the limit: the voucher is imported without a file.' },
  file_unreadable: { disposition: 'flagged', text: 'The exported file cannot be read: the voucher is imported without a file.' },
  file_on_template: { disposition: 'info', text: 'The voucher has no file of its own, but the template of recurring vouchers it was made from has one: the receipt joins the series that carries the document. Count: files.' },
  file_content_shared: { disposition: 'flagged', text: 'Another voucher has exactly the same file; a file belongs to one receipt, so this voucher is imported without it.' },
  retention_capture_date_used: { disposition: 'flagged', text: 'The country module could not give a retention period for the date of the record; the file keeps the period of the day of the import. Needs the tax advisor.' },
  retention_already_expired: { disposition: 'flagged', text: 'The retention period given for the file had ended before the import.' },
  // bank accounts and transactions (ADR-0022, section 5)
  bank_mapping_missing: { disposition: 'flagged', text: 'The run has no bank mapping (--bank-mapping): the old bank transactions are not imported, and payments move the imported check accounts, as before.' },
  bank_transactions_not_stored: { disposition: 'flagged', text: 'A command refused something while the transactions of a mapped check account were being stored (the seam date or the statement): nothing of that check account is stored in this run. Its entries are booked on the bank account anyway; run again once the cause is removed.' },
  bank_match_transaction_missing: { disposition: 'flagged', text: 'The bank transaction of a payment is not stored (it lies after the seam date, could not be read, or its check account was not stored in this run): the entry is imported without a link to it.' },
  // the plan for open years (ADR-0022, section 3; only with an account mapping)
  open_year_outside_knowledge: { disposition: 'flagged', text: 'The country module has no verified rules for every day of an open year (or for the date of a document): nothing of that year is planned as a receipt; its documents keep their reasons.' },
  open_document_before_knowledge: { disposition: 'flagged', text: 'A receipt or an issued invoice is dated before the range of the country module and was paid in full in open years the module answers for: it is planned in the year of its payment. MARIE derives no rate from the date of its supply; the rate is the one the old system booked, checked against the tax code of the mapping on the payment date. Not reviewed by a tax advisor. Count: vouchers, invoices.' },
  open_document_before_knowledge_unpaid: { disposition: 'flagged', text: 'A receipt or an issued invoice is dated before the range of the country module and is not planned: the old system holds no payment at all for it. Count: vouchers, invoices.' },
  open_document_before_knowledge_payment_unusable: { disposition: 'flagged', text: 'A receipt or an issued invoice is dated before the range of the country module and is not planned: it has payments, but they do not qualify (not all in open years the module answers for, or not covering the whole amount). Count: vouchers, invoices.' },
  open_document_before_knowledge_code_unfit: { disposition: 'flagged', text: 'A receipt or an issued invoice is dated before the range of the country module and is not planned: its tax code of the mapping is missing, not valid on the payment date, or does not fit the rate of the source. Count: vouchers, invoices.' },
  open_document_before_knowledge_tax_at_supply: { disposition: 'flagged', text: 'A receipt or an issued invoice is dated before the range of the country module and its tax code is of the reverse-charge or intra-Community kind: the tax arose in the month of the supply, which MARIE has no rules for, so it is not planned. Count: vouchers, invoices.' },
  open_receipt_overpaid: { disposition: 'flagged', text: 'A payment of a voucher of an open year is larger than the voucher (or than what was still open): the receipt is booked whole and the payment counts up to the open amount. The excess stays on the bank transaction, open in MARIE (a payment from the cash box has no transaction: the excess is then booked nowhere). Book it on the bank page with "Ohne Beleg buchen". Count: vouchers.' },
  open_receipt_part_payments: { disposition: 'flagged', text: 'An expense voucher of an open year has several payments or a part payment: MARIE books a receipt whole by one entry, so it is not planned.' },
  open_receipt_negative: { disposition: 'flagged', text: 'An expense voucher of an open year has a negative total (a credit): it is not planned.' },
  open_receipt_zero_total: { disposition: 'flagged', text: 'An expense voucher of an open year has a total of zero: it is not planned.' },
  open_receipt_payment_opposite: { disposition: 'flagged', text: 'A payment of an expense voucher of an open year has the opposite sign (a refund): the voucher is not planned.' },
  open_receipt_payment_unresolved: { disposition: 'flagged', text: 'The payment of an expense voucher of an open year cannot be used: it has no link, its check account is not in the export or is not mapped to a bank account or to the cash box, or the payment itself was refused. The voucher is not planned.' },
  open_receipt_not_an_expense: { disposition: 'flagged', text: 'A voucher of an open year has a line whose combination the account mapping marks as not an expense (a revenue voucher: not income; target not_an_expense: VAT paid to the tax office, income tax, a private withdrawal): no receipt is made for the whole voucher. Nothing else happens to it: its bank transaction is stored through the bank mapping and stays open, and the person books it in MARIE through bank matching (kinds private and tax_office). Count: vouchers.' },
  open_receipt_tax_office_vat: { disposition: 'info', text: 'An expense or revenue voucher of an open year has only lines on booking accounts that the account mapping calls tax_office_vat (VAT paid to or refunded by the tax office): no receipt is made. Its payment on the bank transaction is booked through bank_transaction.book, kind tax_office, with the part vat (a payment for money out, a refund for money in). Count: vouchers.' },
  open_tax_office_mixed_lines: { disposition: 'flagged', text: 'A voucher of an open year has lines on a booking account that the account mapping calls tax_office_vat and lines on others: it is not planned, neither as a receipt nor as a payment to the tax office. Count: vouchers.' },
  open_tax_office_payment_unusable: { disposition: 'flagged', text: 'A voucher of an open year on a booking account that the account mapping calls tax_office_vat has no single payment that can be booked (no payment, several payments, a payment without a stored transaction, a check account that is not mapped to a bank account, or an amount that differs from the voucher): nothing is booked for it. Count: vouchers.' },
  open_receipt_private: { disposition: 'info', text: 'An expense or revenue voucher of an open year has only lines on booking accounts that the account mapping calls private (ADR-0040: private withdrawals and deposits): no receipt is made. Its payment on the bank transaction is booked through bank_transaction.book, kind private (a withdrawal for money out, a deposit for money in). Count: vouchers.' },
  open_receipt_income_tax: { disposition: 'info', text: 'An expense or revenue voucher of an open year has only lines on booking accounts that the account mapping calls income_tax (ADR-0040): no receipt is made. Its payment on the bank transaction is booked through bank_transaction.book, kind tax_office, with the part income_tax (a payment for money out, a refund for money in). Count: vouchers.' },
  open_receipt_refund_mixed_lines: { disposition: 'flagged', text: 'A revenue voucher of an open year has lines on income rows with the target expense_refund together with lines on other rows: it is not planned (it comes in as a credit note of a supplier or as an income receipt, not as both). Count: vouchers.' },
  open_private_mixed_lines: { disposition: 'flagged', text: 'No longer raised since ADR-0049 (older reports may still hold it): a voucher of an open year that has lines on booking accounts that the account mapping calls private or income_tax together with lines on others was not planned. The cases that fall out now have a reason of their own: open_split_not_an_expense, open_split_kinds_mixed, open_split_several_payments, open_split_unpaid, open_split_payment_not_bank, open_split_amount_differs, open_split_receipt_not_booked. Count: vouchers.' },
  open_receipt_split_private: { disposition: 'info', text: 'An expense voucher of an open year has lines on ordinary receipt targets and lines on booking accounts that the account mapping calls private, and one bank payment that pays both (ADR-0049): a receipt is made of the receipt lines only and booked on the bank transaction with their gross amount; the private lines are booked on the same transaction as a private withdrawal, kind private, for their gross amount. Nothing links the two but the transaction. Count: vouchers.' },
  open_receipt_tax_office_parts: { disposition: 'info', text: 'A voucher of an open year has lines on booking accounts that the account mapping calls tax_office_vat and lines on booking accounts that it calls income_tax, and one bank payment that pays both (ADR-0049): no receipt is made; the payment is booked through bank_transaction.book, kind tax_office, with the parts vat and income_tax (the gross sum of the lines of each). Count: vouchers.' },
  open_split_not_an_expense: { disposition: 'flagged', text: 'A voucher of an open year has lines on private or income_tax accounts together with lines on others, and a line on a combination that the account mapping marks as not an expense: it is not planned, neither as a receipt nor as a booking of its payment. Count: vouchers.' },
  open_split_kinds_mixed: { disposition: 'flagged', text: 'A voucher of an open year has lines on private or income_tax accounts together with lines on others, in a mix that the import does not split (only receipt lines with private lines, or tax_office_vat lines with income_tax lines, can be split): it is not planned, neither as a receipt nor as a booking of its payment. Count: vouchers.' },
  open_split_several_payments: { disposition: 'flagged', text: 'A voucher of an open year that would be split over several bookings (receipt lines with private lines, or tax_office_vat lines with income_tax lines) has more than one payment, or a part payment, or shares its bank transaction with a payment of another document: it is not planned. Count: vouchers.' },
  open_split_unpaid: { disposition: 'flagged', text: 'A voucher of an open year that would be split over several bookings (receipt lines with private lines, or tax_office_vat lines with income_tax lines) has no payment in the open years: it is not planned. Count: vouchers.' },
  open_split_payment_not_bank: { disposition: 'flagged', text: 'A voucher of an open year that would be split over several bookings (receipt lines with private lines, or tax_office_vat lines with income_tax lines) was paid from the cash box, from a check account that is not mapped to a bank account, or without a stored bank transaction: it is not planned. Count: vouchers.' },
  open_split_amount_differs: { disposition: 'flagged', text: 'A voucher of an open year that would be split over several bookings (receipt lines with private lines, or tax_office_vat lines with income_tax lines) does not add up: the gross amounts of its parts are not each above zero, or do not equal the payment to the cent, or the bank transaction is larger than the payment: it is not planned. Count: vouchers.' },
  open_split_receipt_not_booked: { disposition: 'flagged', text: 'A voucher of an open year with receipt lines and private lines would need a receipt that the run does not book itself (a foreign currency, a revenue voucher, an asset position, a 0 % line that would be reinterpreted, a date before the range the country module knows, or a receipt line without a target): the voucher is not planned. Count: vouchers.' },
  open_private_payment_unusable: { disposition: 'flagged', text: 'A voucher of an open year on a booking account that the account mapping calls private has no single payment that can be booked (no payment, several payments, a payment without a stored transaction, a payment from the cash box or a check account that is not mapped to a bank account, or an amount that differs from the voucher): nothing is booked for it and its transaction stays open. Count: vouchers.' },
  open_income_tax_payment_unusable: { disposition: 'flagged', text: 'A voucher of an open year on a booking account that the account mapping calls income_tax has no single payment that can be booked (no payment, several payments, a payment without a stored transaction, a payment from the cash box or a check account that is not mapped to a bank account, or an amount that differs from the voucher): nothing is booked for it and its transaction stays open. Count: vouchers.' },
  open_tax_office_not_booked: { disposition: 'flagged', text: 'The payment to or from the tax office of a voucher of an open year was not booked (the bank transaction is not stored, is not open any more, or a command refused the booking or the posting, counted next to it as rejected:<code>): book it in MARIE through bank matching, kind tax_office. Count: payments.' },
  open_tax_office_amount_differs: { disposition: 'flagged', text: 'The booking of a payment to or from the tax office would move another amount on the bank account than the bank transaction of the old system: the draft entry was discarded and nothing is booked. Count: payments.' },
  open_receipt_revenue_voucher: { disposition: 'flagged', text: 'A revenue voucher of an open year on a VAT payment, private or income tax account (a refund of VAT, a private deposit, a refund of income tax) is not planned as an income receipt: its booking account is mapped as an expense row. Map the account to tax_office_vat, private or income_tax to book it through its bank transaction. Count: vouchers.' },
  closed_year_vat_payment_as_expense: { disposition: 'flagged', text: 'A closed year was imported as the old system booked it, and the old system counted payments to the tax office (VAT payment accounts, for example "bezahlte Umsatzsteuer", 3500) as expenses, while the tax profile of that year uses the net treatment, under which they are neither income nor expense. The import does not correct the year: ask a tax advisor. The report lists the year and the amount. Count: years.' },
  probably_tax_account: { disposition: 'flagged', text: 'A bank transaction of the old system looks like a payment to or from the tax office (the payee is a Finanzamt, or its IBAN is that of a tax office) and is not linked to a voucher on a VAT payment account: it probably belongs to the tax account and may be booked wrongly or not at all. Check it (in MARIE: bank matching, kind tax_office). The report lists date and amount. Count: payments.' },
  // the plan for the issued invoices of open years (ADR-0022, section 3; only with an invoice mapping)
  open_invoice_cancellation: { disposition: 'flagged', text: 'An issued invoice of an open year is a cancellation invoice (type SR) that is not planned together with the invoice it cancels (see the reason that follows it for the cases; it is not planned of its own). Count: invoices.' },
  open_invoice_cancelled: { disposition: 'flagged', text: 'An issued invoice of an open year is cancelled (a cancellation invoice of the export points at it) and the pair is not planned: it is not planned.' },
  open_invoice_advance_or_final: { disposition: 'flagged', text: 'An issued invoice of an open year is a partial or final invoice (types TR, ER): the export this was built against has none, their structure is not known, nothing is guessed, so it is not planned.' },
  open_invoice_advance: { disposition: 'flagged', text: 'A planned issued invoice is an advance invoice (type AR): it comes in as an ordinary invoice marked as an advance invoice; a later final invoice has to deduct it by hand. Count: invoices.' },
  open_invoice_cancellation_in_closed_year: { disposition: 'flagged', text: 'A cancellation invoice (type SR) is dated in a closed year: it cancelled before the open years, there is nothing to carry over, so neither it nor the invoice it names is planned.' },
  open_invoice_cancellation_with_payments: { disposition: 'flagged', text: 'A cancellation invoice (type SR) or the invoice it names has a payment link or a paid amount: the pair is not planned.' },
  open_invoice_cancellation_differs: { disposition: 'flagged', text: 'A cancellation invoice (type SR) does not exactly negate the invoice it names (net, tax or gross differ), is dated before it, or another cancellation invoice names the same invoice: the pair is not planned.' },
  open_invoice_cancellation_origin_unusable: { disposition: 'flagged', text: 'A cancellation invoice (type SR) names no invoice, one that is not in the export or not among the invoices of the plan, one that is not a regular invoice (RE), or one that is held back or not planned for another reason: the pair is not planned.' },
  open_invoice_cancellation_number_duplicate: { disposition: 'flagged', text: 'Two or more cancellation invoices (type SR) that would be planned have the same number: none of those pairs is planned.' },
  open_invoice_type_unsupported: { disposition: 'flagged', text: 'An issued invoice of an open year has an invoice type other than a regular invoice (RE), or none: it is not planned.' },
  open_invoice_number_missing: { disposition: 'flagged', text: 'An issued invoice of an open year has no invoice number: it is not planned.' },
  open_invoice_number_duplicate: { disposition: 'flagged', text: 'Two or more issued invoices that would be planned have the same number: none of them is planned, since the number identifies one invoice.' },
  open_invoice_negative: { disposition: 'flagged', text: 'An issued invoice of an open year has a negative total, or a position with a negative amount (a credit): it is not planned.' },
  open_invoice_advance_discount: { disposition: 'flagged', text: 'An issued advance invoice of an open year has a discount on the whole document: MARIE allows none on an advance invoice (ADR-0037), so it is not planned.' },
  open_invoice_zero_total: { disposition: 'flagged', text: 'An issued invoice of an open year has a total of zero: it is not planned.' },
  open_invoice_partly_paid_before_boundary: { disposition: 'flagged', text: 'An issued invoice was paid partly in a closed year and is not paid in full: its payments of the closed years are imported as before, the invoice is not planned for the open years.' },
  open_invoice_payment_opposite: { disposition: 'flagged', text: 'A payment of an issued invoice of an open year has the opposite sign (a refund): the invoice is not planned.' },
  open_invoice_payment_unresolved: { disposition: 'flagged', text: 'A payment of an issued invoice of an open year cannot be used: it has no link, its transaction or check account is not in the export or is not mapped to a bank account or to the cash box, or the payment itself was refused. The invoice is not planned.' },
  open_invoice_overpaid: { disposition: 'flagged', text: 'A payment of an issued invoice of an open year is larger than the invoice (or than what was still open): the invoice is planned as paid and the payment counts up to the open amount. The excess stays on the bank transaction, open in MARIE (a payment on a check account mapped to the cash box has no transaction: the excess is then booked nowhere). Book it on the bank page with "Ohne Beleg buchen", for example as income. Count: invoices.' },
  open_invoice_contact_missing: { disposition: 'flagged', text: 'The contact of a planned issued invoice is not in the export (or has no name): the invoice is planned without a contact reference; the address block of the invoice is what counts for the document.' },
  open_invoice_line_details_differ: { disposition: 'flagged', text: 'Quantity, unit price or discount of a position of a planned issued invoice cannot be read, or do not give its net amount: the position is planned as quantity 1 at its net amount.' },
  open_invoice_unit_assumed: { disposition: 'flagged', text: 'The unit of a position of a planned issued invoice is not in the export or not one MARIE knows: the unit "piece" is planned. Count: invoices.' },
  open_invoice_number_unparsable: { disposition: 'flagged', text: 'The number of a planned issued invoice has no counter (no digits): the invoice is planned, but the number series of MARIE cannot continue after it.' },
  // applying the plan for open years (ADR-0022, section 3, part 2)
  open_invoice_cancellation_not_applied: { disposition: 'flagged', text: 'The cancellation document of a pair of the old system (an invoice and the cancellation invoice that cancels it) was refused by the command that brings it in (counted next to it as rejected:<code>, for example a payment recorded in MARIE meanwhile, a cancellation of MARIE, or a number that is taken): the invoice stays as it is, issued and not cancelled, and a person decides. The next run tries again. Count: invoices.' },
  open_invoice_cancellation_without_file: { disposition: 'flagged', text: 'A cancellation document of an open year was imported without its original PDF (the export has none, it is unusable, or its bytes belong to another file): it cannot be sent or downloaded. Count: invoices.' },
  open_category_missing: { disposition: 'flagged', text: 'A category key of the account mapping is not in the chart of the organization (no account carries it as its template key): the receipts of open years are not applied. Count: keys.' },
  open_category_archived: { disposition: 'flagged', text: 'The account of a category key of the account mapping is archived: the receipts of open years are not applied. Count: keys.' },
  open_category_not_expense: { disposition: 'flagged', text: 'The account of a category key of the account mapping is not of the right kind (an expense category for an expense receipt, an income category for an income receipt): the receipts of open years are not applied. Count: keys.' },
  open_tax_code_invalid: { disposition: 'flagged', text: 'A tax code of the account mapping is not valid for input tax on a date the booking of the receipt uses (the date of the document, the payment date, the date that selects the rate), or its rate does not fit the line: the receipts of open years are not applied. Count: receipts.' },
  open_part_not_applied: { disposition: 'flagged', text: 'The receipts of an open year were planned but not applied, because the check before them failed (see the codes above). The closed years are as usual; run again once the cause is removed. Count: years.' },
  open_receipt_needs_review: { disposition: 'flagged', text: 'A receipt of an open year does not pass the checks of an ordinary receipt (receipt.mark_ready): it is in review and a person completes it.' },
  open_receipt_not_booked: { disposition: 'flagged', text: 'A paid receipt of an open year is not booked (the bank transaction is not stored, or a command refused the match or the posting, counted next to it as rejected:<code>): it stays ready and is booked by hand, or by the next run.' },
  open_receipt_amount_differs: { disposition: 'flagged', text: 'The booking of a paid receipt of an open year would move another amount on the bank account than the payment of the old system: the draft was discarded and the receipt stays ready.' },
  open_receipt_draft: { disposition: 'info', text: 'A draft voucher of the old system (status 50) comes in as a receipt in review, whatever its date: with what the draft holds, with its original file, never booked or matched (ADR-0042). Count: vouchers.' },
  open_receipt_by_decision: { disposition: 'flagged', text: 'An expense voucher of an open year was brought in for review by a person\'s decision (ADR-0024): it is a receipt in review, not booked, and the payments of the old system are not imported for it. Count: vouchers.' },
  open_invoice_by_decision: { disposition: 'flagged', text: 'An issued invoice of the old system that falls out was brought in for review by a person\'s decision (ADR-0024): it is an income receipt in review, not an invoice of MARIE (not in the invoice list, not in the number series), not booked, and its payments are not imported. Count: invoices.' },
  open_invoice_receipt_conflict: { disposition: 'flagged', text: 'An issued invoice of the old system is planned as an invoice and was brought in as an income receipt for review (or the other way round) in another run: only the one that exists is kept, the second is not made. Count: invoices.' },
  // applying the plan for the issued invoices of open years (ADR-0022, section 3, part 2)
  open_invoice_category_missing: { disposition: 'flagged', text: 'A category key of the invoice mapping is not in the chart of the organization (no account carries it as its template key): the invoices of open years are not applied. Count: keys.' },
  open_invoice_category_archived: { disposition: 'flagged', text: 'The account of a category key of the invoice mapping is archived: the invoices of open years are not applied. Count: keys.' },
  open_invoice_category_not_income: { disposition: 'flagged', text: 'The account of a category key of the invoice mapping is not an income category: the invoices of open years are not applied. Count: keys.' },
  open_invoice_tax_code_invalid: { disposition: 'flagged', text: 'A tax code of the invoice mapping is not valid for output tax on a date the booking of the invoice uses (the invoice date, the end of the service period, the payment date, the date that selects the rate), or does not fit the rate: the invoices of open years are not applied. Count: invoices.' },
  open_invoice_number_collision: { disposition: 'flagged', text: 'The number of a planned invoice belongs to an invoice that exists in MARIE, or the number of a planned cancellation document belongs to a cancellation document that exists in MARIE, and it was not imported from this source record: the invoices of open years are not applied. Count: invoices.' },
  open_invoice_part_not_applied: { disposition: 'flagged', text: 'The invoices of an open year were planned but not applied, because the check before them failed (see the codes above). The receipts, the contacts and the closed years are applied as usual; the next run applies the invoices once the cause is removed.' },
  open_invoice_contact_not_imported: { disposition: 'flagged', text: 'The contact of an invoice could not be found among the imported contacts (its import was refused): the invoice is imported without a contact; the address as printed is kept.' },
  open_invoice_amount_differs: { disposition: 'flagged', text: 'The booking of a payment of an issued invoice would move another amount on the bank account than the payment of the old system: the draft entry was discarded and the payment is not booked.' },
  open_settlement_part_not_planned: { disposition: 'flagged', text: 'A bank transaction of an open year is explained by several payment links of opposite sign (a settlement, ADR-0025), and a document of it is not planned with that payment (a held or dropped document, a document that is in the list twice, or no mapping for it): the settlement is not applied at all and none of its payments is booked, not even one by one. The documents that are planned stay as far as they got (receipts ready, invoices unpaid). Count: payments.' },
  open_settlement_dates_differ: { disposition: 'flagged', text: 'The payment links of a settlement of an open year (ADR-0025) are dated on several days; the command books the parts of a settlement on one day. The settlement is not applied and its payments are not booked. Count: payments.' },
  open_settlement_amount_differs: { disposition: 'flagged', text: 'The entry of a settlement of an open year would move another amount on the bank account than the bank transaction of the old system: the draft entry was discarded and the settlement is not applied; its documents stay as they were. Count: settlements (kind payment).' },
  open_invoice_payment_not_booked: { disposition: 'flagged', text: 'A payment of an issued invoice of an open year is not booked (the bank transaction is not stored, or a command refused the match or the posting, counted as rejected:<code>): the invoice stays as far as it got. Count: payments.' },
  open_invoice_without_file: { disposition: 'flagged', text: 'An issued invoice of an open year was imported without its original PDF (the export has none, it is unusable, or its bytes belong to another file): it cannot be sent or downloaded. Count: invoices.' },
  open_invoice_sequence_format_differs: { disposition: 'flagged', text: 'The invoice or cancellation number series of MARIE has not the format of any number format of the old system: it was not changed. Set the pattern and the next value (number_sequence.set) so that MARIE continues after the highest old number.' },
  open_invoice_sequence_not_moved: { disposition: 'flagged', text: 'The invoice or cancellation number series of MARIE has the format of the old system but could not be moved beyond the highest old number (the counter restarts in a new year, or the command refused): set the next value yourself (number_sequence.set).' },
  open_invoice_sequence_not_taken_over: { disposition: 'flagged', text: 'A number series of the old system (invoices or estimates) cannot be taken over: its format has a token that MARIE does not know, its next number is unreadable or the counter is wider than 9 digits, or the export has two different records for it. MARIE\'s series was not changed: set the pattern and the next value yourself (number_sequence.set).' },
  open_invoice_sequence_taken_over: { disposition: 'info', text: 'The invoice or estimate number series of MARIE had given out no number yet and was set to the pattern and the next number of the old system.' },
  // the contacts (ADR-0022, section 3; always planned, applied in every real run)
  contact_name_missing: { disposition: 'skipped', text: 'A contact of the export has neither an organisation name nor a first or family name: it is not imported.' },
  contact_person_entry: { disposition: 'info', text: 'A person of the export belongs to an organisation (its parent) and no document of the import names it: it comes in as a contact person of that organisation, not as a contact of its own. Count: persons.' },
  contact_person_kept_named: { disposition: 'flagged', text: 'A person of an organisation is named by an invoice or an estimate that comes over: it stays a contact of its own, so that no document changes its recipient. Count: persons.' },
  contact_person_kept_no_organisation: { disposition: 'flagged', text: 'A person has a parent that does not come in as an organisation: it is imported as a contact of its own. Count: persons.' },
  contact_further_address: { disposition: 'info', text: 'A further e-mail address or telephone number of a contact becomes a contact person without a name, labelled with its kind. Count: entries.' },
  contact_e_invoice_address: { disposition: 'info', text: 'The e-mail address the old system marks for invoices becomes the address for e-invoices of the contact. Count: contacts.' },
  contact_way_left_out: { disposition: 'info', text: 'Fax numbers and web addresses are not addresses of a person, and a contact takes at most 100 further addresses: the rest is not taken over. Count: addresses.' },
  contact_email_too_long: { disposition: 'flagged', text: 'An e-mail address of a contact is longer than MARIE stores (200 characters): it is left out, not cut. Count: addresses.' },
  contact_person_address_left_out: { disposition: 'flagged', text: 'A person that becomes a contact person has more than one e-mail address or telephone number: only one of each is taken. Count: addresses left out.' },
  contact_country_unresolved: { disposition: 'flagged', text: 'The address of a contact has a country that is a reference to a table the export does not hold: it is not guessed, the contact comes in without a country. Check it before an invoice depends on it.' },
  contact_vat_id_refused: { disposition: 'flagged', text: 'The check of the country refuses the VAT number of a contact (or it is longer than MARIE stores): the contact is imported without it.' },
  contact_vat_id_shared: { disposition: 'flagged', text: 'Another contact of the export has the same VAT number: both are imported, nothing is merged. Count: contacts.' },
  contact_name_shared: { disposition: 'flagged', text: 'Another contact of the export has exactly the same name: both are imported, nothing is merged. Count: contacts.' },
  contact_matches_existing: { disposition: 'flagged', text: 'A contact that was in MARIE before has the same VAT number as the contact that was just imported: the imported one is made all the same, nothing is merged or changed.' },
  // the items (ADR-0036, decision 8; always planned, applied in every real run)
  item_name_missing: { disposition: 'skipped', text: 'A part of the export has no name: it is not imported as an item.' },
  item_price_invalid: { disposition: 'skipped', text: 'The price of a part is not a decimal number with at most two decimals, or is negative: it is not imported as an item.' },
  item_unit_assumed: { disposition: 'flagged', text: 'The unit of a part is not in the export or is not one of MARIE: the item gets the unit piece.' },
  item_number_duplicate: { disposition: 'flagged', text: 'Another part of the export has the same number: the first one keeps it, the others are imported without a number.' },
  item_number_taken: { disposition: 'flagged', text: 'An item that was in MARIE before has the number of an imported part: the imported item is made without a number.' },
  item_stock_not_taken_over: { disposition: 'info', text: 'Parts with stock keeping: the item is imported, the stock (and the purchase price, category and image) is not taken over. Count: parts.' },
  item_source_changed: { disposition: 'info', text: 'An item imported by an earlier run has another part row in this export: the item in MARIE is left as it is (it may have been edited there), nothing is overwritten.' },
  open_invoice_item_not_imported: { disposition: 'flagged', text: 'The part of an invoice position was not imported as an item (left out or refused): the line comes in without an item reference. Count: lines.' },
  contact_source_changed: { disposition: 'info', text: 'A contact imported by an earlier run has another row in this export: the contact in MARIE is left as it is (it may have been edited there), nothing is overwritten.' },
  // estimates of the old system (orders of type AN; spike notes 0017, "Estimates")
  estimate_draft: { disposition: 'info', text: 'A draft estimate (status 100) of the old system is not imported. Count: estimates.' },
  estimate_type_not_imported: { disposition: 'info', text: 'An order of another type than an estimate (AN) is not imported: an order confirmation (AB), a delivery note (LI) or an unknown type. Count: orders.' },
  estimate_after_cutover: { disposition: 'info', text: 'An estimate is dated on or after the cut-over date: it is not imported. Count: estimates.' },
  estimate_link_invoice_not_imported: { disposition: 'info', text: 'An invoice of the old system was made from an estimate that is imported, but the invoice is not a document of MARIE (a closed year, held back or not planned): the estimate is not linked to it. Count: invoices.' },
  position_text_formatting_dropped: { disposition: 'info', text: 'The text of a position of an invoice or an estimate, or of an item, held formatting that MARIE does not keep (a link, an image, a table, a font, a script or another HTML element): the text comes over with its bold, italic, underline, size, colour, paragraphs and lists, and the rest is left out or becomes its text. Count: positions and items.' },
  estimate_optional_left_out: { disposition: 'info', text: 'A position of an estimate is marked optional in the old system (it is not in the sums of the estimate): it is left out of the lines. Count: positions.' },
  estimate_status_unknown: { disposition: 'flagged', text: 'An estimate has a status that is not one of the old system (draft, delivered, rejected, accepted, partially calculated, calculated): it is not planned. Count: estimates.' },
  estimate_date_unusable: { disposition: 'flagged', text: 'An estimate has no date, or one outside the plausible range: it is not planned. Count: estimates.' },
  estimate_number_missing: { disposition: 'flagged', text: 'An estimate has no number: it is not planned (it would have no identity). Count: estimates.' },
  estimate_number_duplicate: { disposition: 'flagged', text: 'Two or more estimates that would be planned have the same number: none of them is planned. Count: estimates.' },
  estimate_without_positions: { disposition: 'flagged', text: 'An estimate has no positions in the export (or only optional ones, or conflicting rows): it is not planned. Count: estimates.' },
  estimate_positions_unusable: { disposition: 'flagged', text: 'An amount, a tax rate or a sum of a position of an estimate cannot be read, or net plus tax is not gross: the estimate is not planned. Count: estimates.' },
  estimate_sums_mismatch: { disposition: 'flagged', text: 'The sums of an estimate differ from the sum of its positions (without the optional ones): it is not planned. Count: estimates.' },
  estimate_not_positive: { disposition: 'flagged', text: 'An estimate has a negative or a zero total, or a position with a negative amount: it is not planned. Count: estimates.' },
  estimate_currency_unusable: { disposition: 'flagged', text: 'An estimate has no currency or one other than the base currency: it is not planned. Count: estimates.' },
  estimate_conflicting_rows: { disposition: 'flagged', text: 'Two different rows of the export claim the same id of an estimate or one of its positions: the estimate is not planned. Count: estimates.' },
  estimate_combination_unmapped: { disposition: 'flagged', text: 'The combination of tax type and tax rate of a position of an estimate has no category and tax code in the invoice mapping: the estimate is not planned. Count: estimates.' },
  estimate_outside_knowledge: { disposition: 'flagged', text: 'The cut-over date lies outside what the country module knows: its tax codes cannot be checked, so no estimate is planned. Count: estimates.' },
  estimate_contact_missing: { disposition: 'flagged', text: 'The contact of a planned estimate is not in the export (or has no name): the estimate is planned without a contact reference; the address block of the old system is kept. Count: estimates.' },
  estimate_line_details_differ: { disposition: 'flagged', text: 'Quantity, unit price or discount of a position of a planned estimate cannot be read, or do not give its net amount: the position is planned as quantity 1 at its net amount. Count: positions.' },
  estimate_sums_rounding_cent: { disposition: 'flagged', text: 'The sums of a planned estimate differ from the sum of its positions by a rounding cent: it is imported with the sums of its header, the cent moved onto the position with the largest amount. Count: estimates.' },
  estimate_document_discount: { disposition: 'flagged', text: 'A planned estimate has a discount on the whole order: it is imported as a discount of that amount (net), spread over its tax rates and lines by MARIE. Count: estimates.' },
  estimate_unit_assumed: { disposition: 'flagged', text: 'The unit of a position of a planned estimate is not in the export or not one MARIE knows: the unit "piece" is planned. Count: estimates.' },
  estimate_category_missing: { disposition: 'flagged', text: 'A category key of the invoice mapping that estimates use is not in the chart of the organization: the estimates are not applied. Count: keys.' },
  estimate_category_archived: { disposition: 'flagged', text: 'The account of a category key that estimates use is archived: the estimates are not applied. Count: keys.' },
  estimate_category_not_income: { disposition: 'flagged', text: 'The account of a category key that estimates use is not an income category: the estimates are not applied. Count: keys.' },
  estimate_tax_code_invalid: { disposition: 'flagged', text: 'A tax code of the invoice mapping that estimates use is not valid for output tax on the cut-over date: the estimates are not applied. Count: estimates.' },
  estimate_number_collision: { disposition: 'flagged', text: 'The number of a planned estimate belongs to an estimate that exists in MARIE and was not imported from this record: the estimates are not applied. Count: estimates.' },
  estimate_part_not_applied: { disposition: 'flagged', text: 'The estimates were planned but not applied, because the check before them failed (see the codes above). Count: runs.' },
  estimate_contact_not_imported: { disposition: 'flagged', text: 'The contact of an estimate could not be found among the imported contacts (its import was refused): the estimate is imported without a contact; the address block of the old system is kept. Count: estimates.' },
  estimate_item_not_imported: { disposition: 'flagged', text: 'The part of an estimate position was not imported as an item (left out or refused): the line comes in without an item reference. Count: lines.' },
  estimate_without_file: { disposition: 'flagged', text: 'An estimate was imported without its original PDF (the export has none, it is unusable, or its bytes belong to another file): it cannot be sent or downloaded. Count: estimates.' },
  estimate_sequence_format_differs: { disposition: 'flagged', text: 'The estimate number series of MARIE has not the format of any number format of the old estimates: it was not changed. Set the pattern and the next number by hand. Count: series.' },
  estimate_sequence_not_moved: { disposition: 'flagged', text: 'The estimate number series of MARIE has the format of the old estimates but could not be moved beyond the highest old number: the person sets it. Count: series.' },
  // applying the plan
  year_already_closed: { disposition: 'skipped', text: 'The year of the entry was closed already (an earlier import closed it): nothing can be posted into it.' },
  dependency_failed: { disposition: 'skipped', text: 'An account or receipt the record needs was not imported.' },
  year_left_open: { disposition: 'flagged', text: 'A year was not closed because something in it could not be imported.' },
} as const satisfies Record<string, ReasonInfo>;

export type ReasonCode = keyof typeof REASONS;

/** A command of MARIE refused a record: the reason is `rejected:` plus the code of the refusal (never its text). */
export type RejectedReason = `rejected:${string}`;

export interface ProblemCount {
  readonly reason: ReasonCode | RejectedReason;
  readonly kind: RecordKind;
  readonly count: number;
}

/** What the report says about a reason: the count and what the import does with the record. */
export interface ReportProblem extends ProblemCount {
  readonly disposition: Disposition;
}

/**
 * What the import does with a record of this reason. A refusal of a command (`rejected:<code>`) is counted next to the reason of
 * the record that was not booked, which is `flagged` in every case: the record stays and a person looks at it.
 */
export function dispositionOf(reason: ReasonCode | RejectedReason): Disposition {
  return reason in REASONS ? (REASONS as Record<string, ReasonInfo>)[reason]!.disposition : 'flagged';
}

/** Counts by reason and kind. Nothing else is kept: no value of any record ever gets in. */
export class Problems {
  readonly #counts = new Map<string, number>();

  add(reason: ReasonCode | RejectedReason, kind: RecordKind, count = 1): void {
    if (count <= 0) return;
    const key = `${reason}\u0000${kind}`;
    this.#counts.set(key, (this.#counts.get(key) ?? 0) + count);
  }

  count(reason: ReasonCode | RejectedReason, kind?: RecordKind): number {
    let total = 0;
    for (const [key, count] of this.#counts) {
      const [r, k] = key.split('\u0000');
      if (r === reason && (kind === undefined || k === kind)) total += count;
    }
    return total;
  }

  merge(other: readonly ProblemCount[]): void {
    for (const problem of other) this.add(problem.reason, problem.kind, problem.count);
  }

  list(): ProblemCount[] {
    return [...this.#counts]
      .map(([key, count]) => {
        const [reason, kind] = key.split('\u0000') as [ReasonCode | RejectedReason, RecordKind];
        return { reason, kind, count };
      })
      .sort((a, b) => (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  }
}

/** The code of a refusal as it may appear in a report: only lower-case letters and underscores, else `unknown`. */
export function rejectedReason(code: string | undefined): RejectedReason {
  return `rejected:${code !== undefined && /^[a-z_]{1,60}$/.test(code) ? code : 'unknown'}`;
}
