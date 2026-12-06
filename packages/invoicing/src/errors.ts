import { DomainError } from '@marie/core';

export type InvoicingErrorCode =
  | 'not_found'
  | 'contact_not_found'
  | 'contact_archived'
  | 'item_not_found'
  | 'item_archived'
  | 'item_in_use'
  | 'item_number_taken'
  | 'item_version_conflict'
  | 'account_not_found'
  | 'wrong_status'
  | 'frozen'
  | 'invalid_input'
  | 'unsupported_logo'
  | 'invalid_line'
  | 'tax_code_not_allowed'
  | 'profile_missing'
  | 'validation_failed'
  | 'warnings_not_acknowledged'
  | 'render_failed'
  | 'number_sequence_invalid'
  | 'number_conflict'
  | 'has_payments'
  | 'already_cancelled'
  | 'nothing_to_cancel'
  | 'overpayment'
  | 'overrefund'
  | 'invalid_payment'
  | 'period_filed'
  | 'foreign_currency_unsupported'
  | 'outside_knowledge'
  | 'preview_not_found'
  | 'file_not_found'
  | 'policy_strict'
  | 'left_marie'
  | 'reason_required'
  | 'already_reopened'
  | 'not_reopened'
  | 'nothing_changed'
  | 'number_consumed'
  | 'policy_unchanged'
  | 'mail_not_configured'
  | 'mail_failed'
  | 'imported_document'
  | 'imported_without_contact'
  | 'not_imported'
  | 'advance_invoice_invalid'
  | 'advance_taken'
  | 'settled_by_final_invoice'
  | 'deduction_rate_not_in_lines'
  | 'deduction_exceeds_lines'
  | 'advance_has_draft_payment'
  | 'final_needs_advance_invoice'
  | 'document_discount_not_allowed';

/** A business rule refused the command. The unit of work rolls back and the executor reports a `domain_error`. */
export class InvoicingError extends DomainError<InvoicingErrorCode> {
  constructor(code: InvoicingErrorCode, message: string) {
    super(code, message);
    this.name = 'InvoicingError';
  }
}
