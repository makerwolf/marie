import { LedgerError, type LedgerErrorCode } from '@marie/ledger';

/** Postgres error as thrown by `pg`. */
interface PgError extends Error {
  code?: string;
  constraint?: string;
}

const KNOWN: ReadonlySet<string> = new Set<LedgerErrorCode>(['period_closed', 'period_filed', 'unbalanced', 'not_a_draft', 'import_conflict', 'bank_account_invalid']);

/**
 * Translates a rule that the database refused into a `LedgerError`; anything
 * else is returned unchanged. Triggers raise messages starting with
 * `marie:<code>`. The surrounding transaction is already aborted, so the
 * caller rethrows.
 */
export function translateDbError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const pgError = error as PgError;
  if (pgError.code === '23505') {
    if (pgError.constraint === 'journal_entry_reverses_once') {
      return new LedgerError('already_reversed', 'This entry was already reversed.');
    }
    if (pgError.constraint === 'account_organization_id_key_key') {
      return new LedgerError('duplicate_account_key', 'An account with this key already exists.');
    }
    if (pgError.constraint === 'account_organization_id_template_key_key') {
      return new LedgerError('duplicate_template_key', 'This template account is already installed.');
    }
    if (pgError.constraint === 'account_organization_id_system_role_key') {
      return new LedgerError('duplicate_system_role', 'Another account already has this system role.');
    }
    if (pgError.constraint === 'bank_account_organization_id_iban_key') {
      return new LedgerError('duplicate_iban', 'Another bank account has this IBAN.');
    }
  }
  // A line that points at a receipt the organization does not have (0007_receipts.sql).
  if (pgError.code === '23503' && pgError.constraint === 'journal_line_receipt_fk') {
    return new LedgerError('unknown_receipt', 'A line refers to a receipt that does not exist.');
  }
  // The exclusion constraint on tax profile periods.
  if (pgError.code === '23P01' && pgError.constraint === 'tax_profile_period_no_overlap') {
    return new LedgerError('tax_profile_overlap', 'The tax profile period overlaps an existing one.');
  }
  const match = /^marie:([a-z_]+)/.exec(error.message);
  if (match?.[1] !== undefined && KNOWN.has(match[1])) {
    return new LedgerError(match[1] as LedgerErrorCode, error.message.replace(/^marie:[a-z_]+:\s*/, ''));
  }
  return error;
}
