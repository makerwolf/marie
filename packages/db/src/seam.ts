import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

/**
 * What a seam date would break on a bank account (ADR-0022, section 5), over the statements that are not discarded.
 * Row-level security scopes the query to the tenant. The database trigger of migration 0023 enforces the same rules;
 * this lets the command refuse with a message that says what is in the way.
 */
export async function seamConflictsOf(
  db: Kysely<Database>,
  bankAccountId: string,
  seam: string | null,
): Promise<{ oldSystemAfter: number; fileOnOrBefore: number; oldSystemStatements: number }> {
  const statements = await db
    .selectFrom('bank_statement')
    .select(sql<string>`count(*)`.as('n'))
    .where('bank_account_id', '=', bankAccountId)
    .where('format', '=', 'sevdesk')
    .where('status', '<>', 'discarded')
    .executeTakeFirstOrThrow();
  if (seam === null) return { oldSystemAfter: 0, fileOnOrBefore: 0, oldSystemStatements: Number(statements.n) };
  const wrong = await db
    .selectFrom('bank_transaction as t')
    .innerJoin('bank_statement as s', (join) => join.onRef('s.id', '=', 't.statement_id').onRef('s.organization_id', '=', 't.organization_id'))
    .select([
      sql<string>`count(*) FILTER (WHERE s.format = 'sevdesk' AND t.booking_date > ${seam})`.as('after'),
      sql<string>`count(*) FILTER (WHERE s.format <> 'sevdesk' AND t.booking_date <= ${seam})`.as('before'),
    ])
    .where('t.bank_account_id', '=', bankAccountId)
    .where('s.status', '<>', 'discarded')
    .executeTakeFirstOrThrow();
  return { oldSystemAfter: Number(wrong.after), fileOnOrBefore: Number(wrong.before), oldSystemStatements: Number(statements.n) };
}
