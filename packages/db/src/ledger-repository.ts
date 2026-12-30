import {
  LedgerError,
  balancedPerCurrency,
  type Account,
  type AccountLine,
  type AccountMovement,
  type CashReceiptRow,
  type DebitTotal,
  type DirectIncomeRow,
  type EntryFilter,
  type EntrySourceType,
  type EntryStatus,
  type FiscalYear,
  type AgentDraft,
  type EntryMaker,
  type EntrySearchText,
  type JournalEntry,
  type JournalEntrySummary,
  type JournalLine,
  type LinePosition,
  type LinePurpose,
  type LedgerRepository,
  type MoneyFlowDay,
  type MoneyFlowQuery,
  type NewAccount,
  type NewDraft,
  type TaxLineRecord,
  type NonDeductibleTaxLine,
  type VatLine,
} from '@marie/ledger';
import { sql, type Kysely, type Selectable, type RawBuilder } from 'kysely';
import { parseSafeInteger } from './connection.js';
import { sortedAfter, sortedOrder, textSortSql, type SortKeyType } from './list-sort.js';
import { noteMatches, PgRecordNotes } from './record-note.js';
import { translateDbError } from './errors.js';
import type { AccountTable, Database, JournalEntryTable, JournalLineTable } from './schema.js';

type EntryRow = Selectable<JournalEntryTable>;
type AccountRow = Selectable<AccountTable>;
type LineRow = Selectable<JournalLineTable>;

function toAccount(row: AccountRow): Account {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    kind: row.kind,
    active: row.active,
    templateKey: row.template_key,
    systemRole: row.system_role,
    defaultTaxCode: row.default_tax_code,
    deductibleBp: row.deductible_bp,
    visibleInSimpleMode: row.visible_in_simple_mode,
    parentId: row.parent_id,
    imported: row.origin === 'import',
    reportsAs: row.reports_as,
    defaultPrivateShareBp: row.default_private_share_bp,
    defaultPrivateShareNote: row.default_private_share_note,
  };
}

interface AccountLineRow {
  readonly entry_id: string;
  readonly entry_date: string;
  readonly description: string;
  readonly source_type: string;
  readonly source_id: string | null;
  readonly sequence_no: number | null;
  readonly position: number;
  readonly account_id: string;
  readonly amount: number;
  readonly currency: string;
  readonly purpose: string | null;
  readonly receipt_id: string | null;
  readonly document_id: string | null;
}

function toAccountLine(row: AccountLineRow): AccountLine {
  return {
    entryId: row.entry_id,
    entryDate: row.entry_date,
    description: row.description,
    sourceType: row.source_type as EntrySourceType,
    sourceId: row.source_id,
    sequenceNo: row.sequence_no ?? 0,
    position: row.position,
    accountId: row.account_id,
    amount: row.amount,
    currency: row.currency.trim(),
    purpose: row.purpose as LinePurpose | null,
    receiptId: row.receipt_id,
    documentId: row.document_id,
  };
}

function toSummary(row: EntryRow, reversedByEntryId: string | null = null): JournalEntrySummary {
  return {
    id: row.id,
    entryDate: row.entry_date,
    description: row.description,
    sourceType: row.source_type as JournalEntry['sourceType'],
    status: row.status,
    sequenceNo: row.sequence_no,
    postedAt: row.posted_at === null ? null : row.posted_at.toISOString(),
    reversesEntryId: row.reverses_entry_id,
    reversedByEntryId,
    ...(row.source_id !== null && { sourceId: row.source_id }),
  };
}

function toLine(row: LineRow): JournalLine {
  return {
    accountId: row.account_id,
    amount: row.amount,
    currency: row.currency.trim(),
    ...(row.tax_code !== null &&
      row.tax_rate_bp !== null &&
      row.tax_base_amount !== null &&
      row.tax_amount !== null && {
        tax: {
          code: row.tax_code,
          rateBp: row.tax_rate_bp,
          baseAmount: row.tax_base_amount,
          amount: row.tax_amount,
          ...(row.tax_point_date !== null && { pointDate: row.tax_point_date }),
        },
      }),
    ...(row.original_amount !== null && row.original_currency !== null && { original: { amount: row.original_amount, currency: row.original_currency.trim() } }),
    ...(row.contact_id !== null && { contactId: row.contact_id }),
    ...(row.receipt_id !== null && { receiptId: row.receipt_id }),
    ...(row.document_id !== null && { documentId: row.document_id }),
    ...(row.purpose !== null && { purpose: row.purpose as LinePurpose }),
  };
}

function mirror(line: JournalLine): JournalLine {
  const { tax, original, ...rest } = line;
  return {
    ...rest,
    amount: -line.amount,
    ...(tax !== undefined && { tax: { ...tax, baseAmount: -tax.baseAmount, amount: -tax.amount } }),
    ...(original !== undefined && { original: { ...original, amount: -original.amount } }),
  };
}

/** The value a journal entry is sorted by (`EntryFilter.sort`), as SQL over `journal_entry`. */
function journalSortKey(sort: NonNullable<EntryFilter['sort']>): { key: RawBuilder<unknown>; type: SortKeyType } {
  if (sort === 'date') return { key: sql`journal_entry.entry_date`, type: 'date' };
  if (sort === 'number') return { key: sql`journal_entry.sequence_no::bigint`, type: 'bigint' };
  if (sort === 'description') return { key: textSortSql(sql`journal_entry.description`), type: 'text' };
  return {
    key: sql`(SELECT max(t.total) FROM (SELECT sum(l.amount) AS total FROM journal_line l WHERE l.entry_id = journal_entry.id AND l.amount > 0 GROUP BY l.currency) t)::bigint`,
    type: 'bigint',
  };
}

function toMaker(row: {
  created_by_actor_type: string | null;
  created_by_actor_id: string | null;
  created_by_grant_id: string | null;
  created_by_agent_program: string | null;
  created_by_agent_model: string | null;
  created_at: Date;
}): EntryMaker {
  return {
    actorType: row.created_by_actor_type,
    actorId: row.created_by_actor_id,
    grantId: row.created_by_grant_id,
    program: row.created_by_agent_program,
    model: row.created_by_agent_model,
    createdAt: row.created_at.toISOString(),
  };
}

/**
 * A note matching `body` on an invoice or archived invoice that the `journal_entry` row carries: on its lines, as its source, by a payment or in the
 * invoice archive.
 */
const invoiceNoteOfEntry = (body: RawBuilder<boolean>) => sql<boolean>`EXISTS (SELECT 1 FROM record_note n WHERE n.organization_id = journal_entry.organization_id AND ${body} AND (
  (journal_entry.source_type = 'document' AND n.document_id = journal_entry.source_id)
  OR n.document_id IN (SELECT l.document_id FROM journal_line l WHERE l.organization_id = journal_entry.organization_id AND l.entry_id = journal_entry.id)
  OR n.document_id IN (SELECT p.document_id FROM document_payment p WHERE p.organization_id = journal_entry.organization_id AND p.journal_entry_id = journal_entry.id)
  OR n.archived_invoice_id IN (SELECT a.archived_invoice_id FROM archived_invoice_entry a WHERE a.organization_id = journal_entry.organization_id AND a.journal_entry_id = journal_entry.id)))`;

/**
 * Accounts and journal entries inside one transaction. The tenant comes from
 * the transaction's `app.organization_id`; `organizationId` is only what the
 * rows are stamped with (row-level security rejects any other value).
 */
export class PgLedgerRepository implements LedgerRepository {
  readonly notes: PgRecordNotes;
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
    this.notes = new PgRecordNotes(db, organizationId, 'journal_entry_id');
  }

  async createAccount(input: NewAccount): Promise<Account> {
    try {
      const row = await this.#db
        .insertInto('account')
        .values({
          organization_id: this.#organizationId,
          key: input.key,
          name: input.name,
          kind: input.kind,
          template_key: input.templateKey ?? null,
          system_role: input.systemRole ?? null,
          default_tax_code: input.defaultTaxCode ?? null,
          ...(input.deductibleBp !== undefined && { deductible_bp: input.deductibleBp }),
          ...(input.visibleInSimpleMode !== undefined && { visible_in_simple_mode: input.visibleInSimpleMode }),
          parent_id: input.parentId ?? null,
          ...(input.imported === true && { origin: 'import' as const }),
          reports_as: input.reportsAs ?? null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toAccount(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async listAccounts(filter: { activeOnly: boolean }): Promise<readonly Account[]> {
    let query = this.#db.selectFrom('account').selectAll().orderBy('key');
    if (filter.activeOnly) query = query.where('active', '=', true);
    return (await query.execute()).map(toAccount);
  }

  async listFiscalYears(): Promise<readonly FiscalYear[]> {
    const rows = await this.#db.selectFrom('fiscal_period').select(['year', 'status', 'imported', 'closed_at', 'closed_by_actor_type', 'closed_by_actor_id']).orderBy('year').execute();
    return rows.map((row) => ({ year: row.year, status: row.status, imported: row.imported, closedAt: row.closed_at === null ? null : new Date(row.closed_at).toISOString(), closedBy: row.closed_by_actor_type === null || row.closed_by_actor_id === null ? null : { type: row.closed_by_actor_type, id: row.closed_by_actor_id } }));
  }

  async postedEntryYears(): Promise<readonly number[]> {
    const rows = await sql<{ year: number }>`SELECT DISTINCT extract(year FROM entry_date)::int AS year FROM journal_entry WHERE status = 'posted' ORDER BY 1`.execute(this.#db);
    return rows.rows.map((row) => row.year);
  }

  async lockLedger(): Promise<void> {
    await sql`SELECT ledger_lock()`.execute(this.#db);
  }

  async closeFiscalYear(year: number, options: { readonly imported: boolean; readonly closedAt?: string; readonly closedBy?: { readonly type: string; readonly id: string } }): Promise<FiscalYear> {
    // Takes the same lock as posting before reading fiscal_period, so no entry or concurrent close slips in.
    await this.lockLedger();
    const existing = await this.#db.selectFrom('fiscal_period').select(['id', 'year', 'status', 'imported']).where('year', '=', year).forUpdate().executeTakeFirst();
    if (existing?.status === 'closed') {
      if (existing.imported === options.imported) return await this.#fiscalYear(year);
      throw new LedgerError('year_already_closed', `Fiscal year ${year} is closed already.`);
    }
    const values = {
      status: 'closed' as const,
      imported: options.imported,
      closed_at: sql<Date>`now()`,
      closed_by_actor_type: sql<string>`app_actor_type()`,
      closed_by_actor_id: sql<string>`app_actor_id()`,
    };
    try {
      if (existing === undefined) {
        await this.#db.insertInto('fiscal_period').values({ organization_id: this.#organizationId, year, ...values }).execute();
      } else {
        await this.#db.updateTable('fiscal_period').set(values).where('id', '=', existing.id).execute();
      }
    } catch (error) {
      throw translateDbError(error);
    }
    return await this.#fiscalYear(year);
  }

  async #fiscalYear(year: number): Promise<FiscalYear> {
    const found = (await this.listFiscalYears()).find((entry) => entry.year === year);
    if (found === undefined) throw new LedgerError('not_found', `No fiscal year ${year}.`);
    return found;
  }

  async setAccountActive(id: string, active: boolean): Promise<Account> {
    const row = await this.#db.updateTable('account').set({ active }).where('id', '=', id).returningAll().executeTakeFirst();
    if (row === undefined) throw new LedgerError('unknown_account', `No account ${id}.`);
    return toAccount(row);
  }

  async setDefaultTaxCode(id: string, taxCode: string | null): Promise<Account> {
    const row = await this.#db.updateTable('account').set({ default_tax_code: taxCode }).where('id', '=', id).returningAll().executeTakeFirst();
    if (row === undefined) throw new LedgerError('unknown_account', `No account ${id}.`);
    return toAccount(row);
  }

  async setReportCategory(id: string, reportsAs: string | null): Promise<Account> {
    const row = await this.#db.updateTable('account').set({ reports_as: reportsAs }).where('id', '=', id).returningAll().executeTakeFirst();
    if (row === undefined) throw new LedgerError('unknown_account', `No account ${id}.`);
    return toAccount(row);
  }

  async setDefaultPrivateShare(id: string, share: { readonly bp: number; readonly note: string | null } | null): Promise<Account> {
    const row = await this.#db
      .updateTable('account')
      .set({ default_private_share_bp: share?.bp ?? null, default_private_share_note: share?.note ?? null })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    if (row === undefined) throw new LedgerError('unknown_account', `No account ${id}.`);
    return toAccount(row);
  }

  async createDraft(input: NewDraft): Promise<JournalEntry> {
    return this.#insertDraft(input, null);
  }

  async #insertDraft(input: NewDraft, reversesEntryId: string | null): Promise<JournalEntry> {
    if (!balancedPerCurrency(input.lines)) throw new LedgerError('unbalanced', 'Lines must sum to zero per currency.');
    const accountIds = [...new Set(input.lines.map((line) => line.accountId))];
    const accounts = await this.#db.selectFrom('account').select(['id', 'key', 'active']).where('id', 'in', accountIds).execute();
    for (const accountId of accountIds) {
      const account = accounts.find((candidate) => candidate.id === accountId);
      if (account === undefined) throw new LedgerError('unknown_account', `No account ${accountId}.`);
      // Reversals must mirror the original entry account-for-account even if an account was archived since posting.
      if (reversesEntryId === null && !account.active) throw new LedgerError('inactive_account', `Account ${account.key} is archived.`);
    }
    try {
      const entry = await this.#db
        .insertInto('journal_entry')
        .values({
          organization_id: this.#organizationId,
          entry_date: input.entryDate,
          description: input.description,
          source_type: input.sourceType,
          source_id: input.sourceId ?? null,
          reverses_entry_id: reversesEntryId,
          fiscal_period_id: null,
          sequence_no: null,
          posted_at: null,
          posted_by_actor_type: null,
          posted_by_actor_id: null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await this.#db
        .insertInto('journal_line')
        .values(
          input.lines.map((line, index) => ({
            organization_id: this.#organizationId,
            entry_id: entry.id,
            position: index + 1,
            account_id: line.accountId,
            amount: line.amount,
            currency: line.currency,
            tax_code: line.tax?.code ?? null,
            tax_rate_bp: line.tax?.rateBp ?? null,
            tax_base_amount: line.tax?.baseAmount ?? null,
            tax_amount: line.tax?.amount ?? null,
            tax_point_date: line.tax?.pointDate ?? null,
            original_amount: line.original?.amount ?? null,
            original_currency: line.original?.currency ?? null,
            contact_id: line.contactId ?? null,
            receipt_id: line.receiptId ?? null,
            document_id: line.documentId ?? null,
            purpose: line.purpose ?? null,
          })),
        )
        .execute();
      return { ...toSummary(entry), lines: input.lines };
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async entriesWithReceiptNote(entryIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (entryIds.length === 0) return new Set();
    const rows = await this.#db
      .selectFrom('journal_line as l')
      .innerJoin('record_note as n', (join) => join.onRef('n.organization_id', '=', 'l.organization_id').onRef('n.receipt_id', '=', 'l.receipt_id'))
      .select('l.entry_id')
      .distinct()
      .where('l.entry_id', 'in', [...entryIds])
      .where('n.body', 'is not', null)
      .execute();
    return new Set(rows.map((row) => row.entry_id));
  }

  async entriesWithInvoiceNote(entryIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (entryIds.length === 0) return new Set();
    const rows = await this.#db.selectFrom('journal_entry').select('id').where('id', 'in', [...entryIds]).where(invoiceNoteOfEntry(sql<boolean>`n.body IS NOT NULL`)).execute();
    return new Set(rows.map((row) => row.id));
  }

  async searchTextOf(entryIds: readonly string[], include: { readonly receipts: boolean; readonly invoices: boolean; readonly bank: boolean }): Promise<ReadonlyMap<string, EntrySearchText>> {
    const result = new Map<string, EntrySearchText>();
    if (entryIds.length === 0) return result;
    // The documents are those the lines carry or the entry was made from, as `journal.documents` finds them; also of a reversed booking.
    const rows = (
      await sql<{ id: string; text: string; amounts: (string | number)[] }>`
        SELECT e.id, concat_ws(E'\n', e.sequence_no::text, string_agg(x.text, E'\n')) AS text, COALESCE(array_agg(abs(x.amount)) FILTER (WHERE x.amount IS NOT NULL), '{}') AS amounts
        FROM journal_entry e
        LEFT JOIN LATERAL (
          SELECT a.name AS text, NULL::bigint AS amount
          FROM journal_line l JOIN account a ON a.organization_id = l.organization_id AND a.id = l.account_id
          WHERE l.organization_id = e.organization_id AND l.entry_id = e.id
          UNION
          SELECT concat_ws(E'\n', r.supplier_name, r.document_number), r.gross_total::bigint
          FROM receipt r
          WHERE ${include.receipts}::boolean AND r.organization_id = e.organization_id AND r.id IN (
            SELECT l.receipt_id FROM journal_line l WHERE l.organization_id = e.organization_id AND l.entry_id = e.id
            UNION SELECT e.source_id WHERE e.source_type = 'receipt')
          UNION
          SELECT concat_ws(E'\n', d.number, COALESCE(d.contact_snapshot->>'name', c.name, d.buyer_address)), d.gross_total::bigint
          FROM document d LEFT JOIN contact c ON c.organization_id = d.organization_id AND c.id = d.contact_id
          WHERE ${include.invoices}::boolean AND d.organization_id = e.organization_id AND d.id IN (
            SELECT l.document_id FROM journal_line l WHERE l.organization_id = e.organization_id AND l.entry_id = e.id
            UNION SELECT e.source_id WHERE e.source_type = 'document')
          UNION
          SELECT concat_ws(E'\n', i.number, i.customer_name, c.name), i.gross_total::bigint
          FROM archived_invoice_entry ie
          JOIN archived_invoice i ON i.organization_id = ie.organization_id AND i.id = ie.archived_invoice_id
          LEFT JOIN contact c ON c.organization_id = i.organization_id AND c.id = i.contact_id
          WHERE ${include.invoices}::boolean AND ie.organization_id = e.organization_id AND ie.journal_entry_id = e.id
          UNION
          SELECT concat_ws(E'\n', t.counterparty_name, t.counterparty_iban, t.remittance), t.amount::bigint
          FROM bank_match m JOIN bank_transaction t ON t.organization_id = m.organization_id AND t.id = m.transaction_id
          WHERE ${include.bank}::boolean AND m.organization_id = e.organization_id AND m.journal_entry_id = e.id
        ) x ON true
        WHERE e.id = ANY(${[...entryIds]}::uuid[])
        GROUP BY e.id`.execute(this.#db)
    ).rows;
    for (const row of rows) result.set(row.id, { text: row.text, amounts: row.amounts.map(parseSafeInteger) });
    return result;
  }

  async discardDraft(id: string): Promise<{ id: string }> {
    const entry = await this.#db.selectFrom('journal_entry').select('status').where('id', '=', id).forUpdate().executeTakeFirst();
    if (entry === undefined) throw new LedgerError('not_found', `No journal entry ${id}.`);
    if (entry.status !== 'draft') throw new LedgerError('not_a_draft', 'Only drafts can be discarded.');
    await this.#db.deleteFrom('journal_entry').where('id', '=', id).execute();
    return { id };
  }

  async getEntryMaker(id: string, options: { readonly forUpdate?: boolean } = {}): Promise<EntryMaker | undefined> {
    let query = this.#db.selectFrom('journal_entry').select(['created_by_actor_type', 'created_by_actor_id', 'created_by_grant_id', 'created_by_agent_program', 'created_by_agent_model', 'created_at']).where('id', '=', id);
    if (options.forUpdate === true) query = query.forUpdate();
    const row = await query.executeTakeFirst();
    return row === undefined ? undefined : toMaker(row);
  }

  async listAgentDrafts(grantIds: readonly string[]): Promise<readonly AgentDraft[]> {
    if (grantIds.length === 0) return [];
    const rows = await this.#db
      .selectFrom('journal_entry')
      .selectAll()
      .where('status', '=', 'draft')
      .where('created_by_actor_type', '=', 'agent')
      .where('created_by_grant_id', 'in', [...grantIds])
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    if (rows.length === 0) return [];
    const lines = await this.#db
      .selectFrom('journal_line')
      .selectAll()
      .where('entry_id', 'in', rows.map((row) => row.id))
      .orderBy('position')
      .execute();
    return rows.map((row) => ({ entry: { ...toSummary(row, null), lines: lines.filter((line) => line.entry_id === row.id).map(toLine) }, maker: toMaker(row) }));
  }

  async getEntry(id: string): Promise<JournalEntry | undefined> {
    const entry = await this.#db.selectFrom('journal_entry').selectAll().where('id', '=', id).executeTakeFirst();
    if (entry === undefined) return undefined;
    const lines = await this.#db.selectFrom('journal_line').selectAll().where('entry_id', '=', id).orderBy('position').execute();
    return { ...toSummary(entry, (await this.#reversedBy([id])).get(id) ?? null), lines: lines.map(toLine) };
  }

  /** For each of the entries the id of the posted entry that reverses it (one query, whatever the number). */
  async #reversedBy(ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const result = new Map<string, string>();
    if (ids.length === 0) return result;
    const rows = await this.#db
      .selectFrom('journal_entry')
      .select(['id', 'reverses_entry_id'])
      .where('reverses_entry_id', 'in', [...ids])
      .where('status', '=', 'posted')
      .execute();
    for (const row of rows) if (row.reverses_entry_id !== null) result.set(row.reverses_entry_id, row.id);
    return result;
  }

  async accountMovements(range: { readonly from?: string | undefined; readonly to?: string | undefined }): Promise<readonly AccountMovement[]> {
    let query = this.#db
      .selectFrom('journal_line as l')
      .innerJoin('journal_entry as e', 'e.id', 'l.entry_id')
      .select(['l.account_id', 'l.currency'])
      .select(sql<string | null>`sum(l.amount)`.as('balance'))
      .where('e.status', '=', 'posted')
      .groupBy(['l.account_id', 'l.currency'])
      .orderBy('l.account_id')
      .orderBy('l.currency');
    if (range.from !== undefined) query = query.where('e.entry_date', '>=', range.from);
    if (range.to !== undefined) query = query.where('e.entry_date', '<=', range.to);
    return (await query.execute()).map((row) => ({ accountId: row.account_id, currency: row.currency.trim(), balance: parseSafeInteger(row.balance) }));
  }

  async moneyFlowByDay(query: MoneyFlowQuery): Promise<readonly MoneyFlowDay[]> {
    if (query.moneyAccountIds.length === 0) return [];
    const money = sql`l.account_id = ANY(${[...query.moneyAccountIds]}::uuid[])`;
    const without = sql`l.account_id = ANY(${[...(query.withoutAccountIds ?? [])]}::uuid[])`;
    // One row per entry with its net change, then one per day; a reversal goes to the side of the entry it takes back.
    const rows = (
      await sql<{ date: string; money_in: string; money_out: string }>`
        SELECT to_char(m.entry_date, 'YYYY-MM-DD') AS date,
          coalesce(sum(m.net) FILTER (WHERE (m.net > 0) <> m.reversal), 0) AS money_in,
          coalesce(-sum(m.net) FILTER (WHERE (m.net > 0) = m.reversal), 0) AS money_out
        FROM (
          SELECT e.id, e.entry_date, e.reverses_entry_id IS NOT NULL AS reversal, sum(l.amount) FILTER (WHERE ${money} OR ${without}) AS net
          FROM journal_entry e
          JOIN journal_line l ON l.organization_id = e.organization_id AND l.entry_id = e.id
          WHERE e.status = 'posted' AND e.source_type <> 'opening' AND l.currency = ${query.currency}
            ${query.from === undefined ? sql`` : sql`AND e.entry_date >= ${query.from}`} ${query.to === undefined ? sql`` : sql`AND e.entry_date <= ${query.to}`}
          GROUP BY e.id, e.entry_date, e.reverses_entry_id
          HAVING bool_or(${money})
        ) m
        WHERE m.net <> 0
        GROUP BY m.entry_date
        ORDER BY m.entry_date`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({ date: row.date, moneyIn: parseSafeInteger(row.money_in), moneyOut: parseSafeInteger(row.money_out) }));
  }

  async accountLines(accountIds: readonly string[], range: { readonly from: string; readonly to: string }): Promise<readonly AccountLine[]> {
    if (accountIds.length === 0) return [];
    const rows = await this.#db
      .selectFrom('journal_line as l')
      .innerJoin('journal_entry as e', 'e.id', 'l.entry_id')
      .select([
        'e.id as entry_id',
        'e.entry_date',
        'e.description',
        'e.source_type',
        'e.source_id',
        'e.sequence_no',
        'l.position',
        'l.account_id',
        'l.amount',
        'l.currency',
        'l.purpose',
        'l.receipt_id',
        'l.document_id',
      ])
      .where('e.status', '=', 'posted')
      .where('l.account_id', 'in', [...accountIds])
      .where('e.entry_date', '>=', range.from)
      .where('e.entry_date', '<=', range.to)
      .orderBy('e.entry_date')
      .orderBy('e.sequence_no')
      .orderBy('l.position')
      .execute();
    return rows.map((row) => ({
      entryId: row.entry_id,
      entryDate: row.entry_date,
      description: row.description,
      sourceType: row.source_type as EntrySourceType,
      sourceId: row.source_id,
      sequenceNo: row.sequence_no ?? 0,
      position: row.position,
      accountId: row.account_id,
      amount: row.amount,
      currency: row.currency.trim(),
      purpose: row.purpose as LinePurpose | null,
      receiptId: row.receipt_id,
      documentId: row.document_id,
    }));
  }

  async accountLinesPage(
    accountIds: readonly string[],
    range: { readonly from: string; readonly to: string },
    page: { readonly limit: number; readonly after?: LinePosition | undefined; readonly currency?: string | undefined },
  ): Promise<{ readonly lines: readonly AccountLine[]; readonly total: number }> {
    if (accountIds.length === 0) return { lines: [], total: 0 };
    const ids = [...accountIds];
    const { currency } = page;
    let counting = this.#db
      .selectFrom('journal_line as l')
      .innerJoin('journal_entry as e', 'e.id', 'l.entry_id')
      .select(sql<string>`count(*)`.as('n'))
      .where('e.status', '=', 'posted')
      .where('l.account_id', 'in', ids)
      .where('e.entry_date', '>=', range.from)
      .where('e.entry_date', '<=', range.to);
    if (currency !== undefined) counting = counting.where('l.currency', '=', currency);
    const counted = await counting.executeTakeFirstOrThrow();
    let query = this.#lineSelect()
      .where('l.account_id', 'in', ids)
      .where('e.entry_date', '>=', range.from)
      .where('e.entry_date', '<=', range.to);
    if (currency !== undefined) query = query.where('l.currency', '=', currency);
    if (page.after !== undefined) {
      const { entryDate, sequenceNo, position } = page.after;
      query = query.where(sql<boolean>`(e.entry_date, e.sequence_no, l.position) > (${entryDate}::date, ${sequenceNo}, ${position})`);
    }
    const rows = await query.orderBy('e.entry_date').orderBy('e.sequence_no').orderBy('l.position').limit(page.limit).execute();
    return { lines: rows.map(toAccountLine), total: Number(counted.n) };
  }

  async vatLines(range: { readonly from: string; readonly to: string }): Promise<readonly VatLine[]> {
    const rows = await this.#lineSelect()
      .innerJoin('account as a', 'a.id', 'l.account_id')
      .select(sql<boolean>`exists (select 1 from journal_line t where t.entry_id = e.id and t.tax_code is not null)`.as('entry_has_tax'))
      .select('a.system_role')
      .where('e.source_type', '<>', 'opening')
      .where('a.system_role', 'in', ['vat_payable', 'vat_input', 'owed_tax'])
      .where('e.entry_date', '>=', range.from)
      .where('e.entry_date', '<=', range.to)
      .orderBy('e.entry_date')
      .orderBy('e.sequence_no')
      .orderBy('l.position')
      .execute();
    return rows.map((row) => ({ ...toAccountLine(row), entryHasTax: row.entry_has_tax, role: row.system_role as VatLine['role'] }));
  }

  async nonDeductibleTaxLines(range: { readonly from: string; readonly to: string }): Promise<readonly NonDeductibleTaxLine[]> {
    const rows = await this.#lineSelect()
      .innerJoin('account as a', 'a.id', 'l.account_id')
      .select([
        'l.tax_amount',
        'l.tax_code',
        sql<boolean>`coalesce(l.amount = l.tax_base_amount + l.tax_amount, false)`.as('is_gross'),
        sql<boolean>`exists (select 1 from journal_line v join account va on va.id = v.account_id where v.entry_id = e.id and va.system_role = 'vat_input' and v.amount <> 0)`.as('has_input_vat'),
      ])
      .where('e.source_type', '<>', 'opening')
      .where('a.kind', '=', 'expense')
      .where(
        sql<boolean>`((l.tax_amount <> 0 and (l.amount = l.tax_base_amount + l.tax_amount or l.original_amount is not null))
          or (l.tax_code is null and exists (select 1 from journal_line n join account na on na.id = n.account_id
                where n.entry_id = e.id and n.position = l.position + 1 and n.amount = -l.amount and na.system_role = 'owed_tax')))`,
      )
      .where('e.entry_date', '>=', range.from)
      .where('e.entry_date', '<=', range.to)
      .orderBy('e.entry_date')
      .orderBy('e.sequence_no')
      .orderBy('l.position')
      .execute();
    return rows.map((row) => ({
      ...toAccountLine(row),
      nonDeductibleTax: row.tax_code === null ? Number(row.amount) : Number(row.tax_amount),
      source: row.tax_code === null ? ('waited' as const) : row.is_gross ? ('gross' as const) : ('foreign' as const),
      taxCode: row.tax_code,
      entryHasInputVat: row.has_input_vat,
    }));
  }

  #lineSelect() {
    return this.#db
      .selectFrom('journal_line as l')
      .innerJoin('journal_entry as e', 'e.id', 'l.entry_id')
      .select([
        'e.id as entry_id',
        'e.entry_date',
        'e.description',
        'e.source_type',
        'e.source_id',
        'e.sequence_no',
        'l.position',
        'l.account_id',
        'l.amount',
        'l.currency',
        'l.purpose',
        'l.receipt_id',
        'l.document_id',
      ])
      .where('e.status', '=', 'posted');
  }

  async vatMovements(range: { readonly from?: string | undefined; readonly to?: string | undefined }): Promise<readonly AccountMovement[]> {
    let query = this.#db
      .selectFrom('journal_line as l')
      .innerJoin('journal_entry as e', 'e.id', 'l.entry_id')
      .innerJoin('account as a', 'a.id', 'l.account_id')
      .select(['l.account_id', 'l.currency'])
      .select(sql<string | null>`sum(l.amount)`.as('balance'))
      .where('e.status', '=', 'posted')
      .where('e.source_type', '<>', 'opening')
      .where('a.system_role', 'in', ['vat_payable', 'vat_input', 'owed_tax'])
      .groupBy(['l.account_id', 'l.currency'])
      .orderBy('l.account_id')
      .orderBy('l.currency');
    if (range.from !== undefined) query = query.where('e.entry_date', '>=', range.from);
    if (range.to !== undefined) query = query.where('e.entry_date', '<=', range.to);
    return (await query.execute()).map((row) => ({ accountId: row.account_id, currency: row.currency.trim(), balance: parseSafeInteger(row.balance) }));
  }

  async directIncomeByMonth(range: { readonly from: string; readonly to: string }, currency: string): Promise<readonly DirectIncomeRow[]> {
    const rows = (
      await sql<{ year: number; month: number; account_id: string; tax_code: string | null; net: string; gross: string }>`
        SELECT extract(year FROM e.entry_date)::int AS year, extract(month FROM e.entry_date)::int AS month, l.account_id, l.tax_code,
          -sum(l.amount) AS net,
          -sum(l.amount) + sum(coalesce(l.tax_amount, 0)) AS gross
        FROM journal_line l
        JOIN journal_entry e ON e.organization_id = l.organization_id AND e.id = l.entry_id
        JOIN account a ON a.organization_id = l.organization_id AND a.id = l.account_id
        WHERE e.status = 'posted' AND e.source_type NOT IN ('document', 'receipt', 'fixed_asset', 'opening') AND a.kind = 'income'
          AND l.currency = ${currency} AND e.entry_date >= ${range.from} AND e.entry_date <= ${range.to}
          -- an imported entry that names a receipt or a document is counted through that receipt or document
          AND NOT EXISTS (SELECT 1 FROM journal_line x WHERE x.organization_id = e.organization_id AND x.entry_id = e.id AND (x.receipt_id IS NOT NULL OR x.document_id IS NOT NULL))
        GROUP BY 1, 2, l.account_id, l.tax_code
        ORDER BY 1, 2, l.account_id, l.tax_code`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({ year: row.year, month: row.month, accountId: row.account_id, taxCode: row.tax_code, net: parseSafeInteger(row.net), gross: parseSafeInteger(row.gross) }));
  }

  async cashReceiptsByMonth(range: { readonly from: string; readonly to: string }, currency: string): Promise<readonly CashReceiptRow[]> {
    const rows = (
      await sql<{ year: number; month: number; amount: string }>`
        SELECT extract(year FROM e.entry_date)::int AS year, extract(month FROM e.entry_date)::int AS month, sum(l.amount) AS amount
        FROM journal_line l
        JOIN journal_entry e ON e.organization_id = l.organization_id AND e.id = l.entry_id
        JOIN account a ON a.organization_id = l.organization_id AND a.id = l.account_id
        WHERE e.status = 'posted' AND a.system_role = 'cash' AND l.currency = ${currency}
          AND e.entry_date >= ${range.from} AND e.entry_date <= ${range.to}
          AND EXISTS (SELECT 1 FROM journal_line il JOIN account ia ON ia.organization_id = il.organization_id AND ia.id = il.account_id
                      WHERE il.organization_id = e.organization_id AND il.entry_id = e.id AND ia.kind = 'income')
        GROUP BY 1, 2
        ORDER BY 1, 2`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({ year: row.year, month: row.month, amount: parseSafeInteger(row.amount) }));
  }

  async earliestPostedEntryDate(sourceType: EntrySourceType): Promise<string | null> {
    const row = await this.#db
      .selectFrom('journal_entry')
      .select((eb) => eb.fn.min('entry_date').as('earliest'))
      .where('status', '=', 'posted')
      .where('source_type', '=', sourceType)
      .executeTakeFirst();
    return row?.earliest ?? null;
  }

  async countEntries(status: EntryStatus): Promise<number> {
    const row = await this.#db.selectFrom('journal_entry').select(sql<string>`count(*)`.as('n')).where('status', '=', status).executeTakeFirstOrThrow();
    return Number(row.n);
  }

  async latestTaxedPostedEntryDate(): Promise<string | null> {
    const row = await this.#db
      .selectFrom('journal_entry as e')
      .select((eb) => eb.fn.max('e.entry_date').as('latest'))
      .where('e.status', '=', 'posted')
      // Imported entries keep their original tax information but never take part in a filing.
      .where('e.source_type', '<>', 'import')
      .where((eb) =>
        eb.exists(eb.selectFrom('journal_line as l').select('l.id').whereRef('l.entry_id', '=', 'e.id').where('l.tax_code', 'is not', null)),
      )
      .executeTakeFirst();
    return row?.latest ?? null;
  }

  async listTaxLines(range: { from: string; to: string }): Promise<readonly TaxLineRecord[]> {
    const rows = await this.#db
      .selectFrom('journal_line as l')
      .innerJoin('journal_entry as e', 'e.id', 'l.entry_id')
      .innerJoin('account as a', 'a.id', 'l.account_id')
      .select([
        'e.id as entry_id',
        'e.sequence_no',
        'e.entry_date',
        'e.description as entry_description',
        'l.id as line_id',
        'l.position',
        'l.account_id',
        'a.key as account_key',
        'a.kind as account_kind',
        'l.amount',
        'l.tax_code',
        'l.tax_rate_bp',
        'l.tax_base_amount',
        'l.tax_amount',
        'l.tax_point_date',
        'l.original_currency',
      ])
      .select(
        sql<boolean>`exists(select 1 from journal_line vl join account va on va.id = vl.account_id where vl.entry_id = e.id and va.system_role = 'vat_input' and vl.amount <> 0)`.as(
          'entry_has_input_vat',
        ),
      )
      .where('e.status', '=', 'posted')
      // Imported entries keep their original tax information but never take part in a filing.
      .where('e.source_type', '<>', 'import')
      .where('l.tax_code', 'is not', null)
      .where((eb) =>
        eb.or([
          eb.and([eb('l.tax_point_date', '>=', range.from), eb('l.tax_point_date', '<=', range.to)]),
          eb.and([eb('l.tax_point_date', 'is', null), eb('e.entry_date', '>=', range.from), eb('e.entry_date', '<=', range.to)]),
        ]),
      )
      .orderBy('e.sequence_no')
      .orderBy('l.position')
      .execute();
    return rows.map((row) => ({
      entryId: row.entry_id,
      sequenceNo: row.sequence_no ?? 0,
      entryDate: row.entry_date,
      entryDescription: row.entry_description,
      lineId: row.line_id,
      position: row.position,
      accountId: row.account_id,
      accountKey: row.account_key,
      accountKind: row.account_kind,
      amount: row.amount,
      taxCode: row.tax_code ?? '',
      rateBp: row.tax_rate_bp ?? 0,
      baseAmount: row.tax_base_amount ?? 0,
      taxAmount: row.tax_amount ?? 0,
      taxPointDate: row.tax_point_date,
      originalCurrency: row.original_currency === null ? null : row.original_currency.trim(),
      entryHasInputVat: row.entry_has_input_vat,
    }));
  }

  async listEntries(filter: EntryFilter): Promise<readonly JournalEntrySummary[]> {
    const byDate = filter.sort === undefined && filter.order === 'date';
    const newest = filter.order === 'newest';
    const descending = filter.order === 'newest' || filter.order === 'date';
    const sorted = filter.sort === undefined ? undefined : journalSortKey(filter.sort);
    let query = this.#db.selectFrom('journal_entry').selectAll().limit(filter.limit);
    if (sorted !== undefined) query = query.orderBy(sortedOrder(sorted.key, sql`journal_entry.id`, descending));
    else query = byDate ? query.orderBy('entry_date', 'desc').orderBy('id', 'desc') : query.orderBy('id', newest ? 'desc' : 'asc');
    if (filter.status !== undefined) query = query.where('status', '=', filter.status);
    if (filter.from !== undefined) query = query.where('entry_date', '>=', filter.from);
    if (filter.to !== undefined) query = query.where('entry_date', '<=', filter.to);
    if (filter.sourceType !== undefined) query = query.where('source_type', '=', filter.sourceType);
    if (filter.sourceId !== undefined) query = query.where('source_id', '=', filter.sourceId);
    if (filter.ids !== undefined) query = filter.ids.length === 0 ? query.where(sql<boolean>`false`) : query.where('id', 'in', [...filter.ids]);
    for (const word of filter.text?.words ?? []) {
      const pattern = `%${word.text.replace(/[\\%_]/g, '\\$&')}%`;
      const hits = [
        sql<boolean>`unaccent(journal_entry.description) ILIKE unaccent(${pattern})`,
        sql<boolean>`journal_entry.sequence_no::text ILIKE ${pattern}`,
        noteMatches('journal_entry_id', 'journal_entry.organization_id', 'journal_entry.id', pattern),
      ];
      if (filter.text?.receiptNotes === true) {
        hits.push(sql<boolean>`EXISTS (SELECT 1 FROM journal_line l JOIN record_note n ON n.organization_id = l.organization_id AND n.receipt_id = l.receipt_id
          WHERE l.organization_id = journal_entry.organization_id AND l.entry_id = journal_entry.id AND unaccent(n.body) ILIKE unaccent(${pattern}))`);
      }
      if (filter.text?.invoiceNotes === true) hits.push(invoiceNoteOfEntry(sql<boolean>`unaccent(n.body) ILIKE unaccent(${pattern})`));
      if (word.amount !== undefined) {
        hits.push(sql<boolean>`EXISTS (SELECT 1 FROM journal_line l WHERE l.organization_id = journal_entry.organization_id AND l.entry_id = journal_entry.id AND l.amount > 0 GROUP BY l.currency HAVING sum(l.amount) = ${word.amount})`);
      }
      query = query.where(sql<boolean>`(${sql.join(hits, sql` OR `)})`);
    }
    if (filter.amountFrom !== undefined || filter.amountTo !== undefined) {
      const from = filter.amountFrom ?? 0;
      const to = filter.amountTo;
      query = query.where(
        sql<boolean>`exists (select 1 from journal_line l where l.entry_id = journal_entry.id and l.amount > 0 group by l.currency having sum(l.amount) >= ${from}${to === undefined ? sql`` : sql` and sum(l.amount) <= ${to}`})`,
      );
    }
    if (filter.afterId !== undefined && sorted !== undefined) {
      const found = await this.#db.selectFrom('journal_entry').select(sql<string | null>`${sorted.key}::text`.as('key')).where('id', '=', filter.afterId).executeTakeFirst();
      if (found === undefined) return [];
      query = query.where(sortedAfter(sorted.key, sorted.type, sql`journal_entry.id`, { key: found.key, id: filter.afterId }, descending));
    } else if (filter.afterId !== undefined) {
      query = byDate
        ? query.where(sql<boolean>`(entry_date, id) < (select entry_date, id from journal_entry where id = ${filter.afterId})`)
        : query.where('id', newest ? '<' : '>', filter.afterId);
    }
    const rows = await query.execute();
    const reversedBy = await this.#reversedBy(rows.map((row) => row.id));
    return rows.map((row) => toSummary(row, reversedBy.get(row.id) ?? null));
  }

  async debitTotals(entryIds: readonly string[]): Promise<ReadonlyMap<string, readonly DebitTotal[]>> {
    const result = new Map<string, DebitTotal[]>();
    if (entryIds.length === 0) return result;
    const rows = await this.#db
      .selectFrom('journal_line')
      .select(['entry_id', 'currency'])
      .select(sql<string | null>`sum(amount)`.as('total'))
      .where('entry_id', 'in', [...entryIds])
      .where('amount', '>', 0)
      .groupBy(['entry_id', 'currency'])
      .orderBy('entry_id')
      .orderBy('currency')
      .execute();
    for (const row of rows) {
      const list = result.get(row.entry_id) ?? [];
      list.push({ currency: row.currency.trim(), amount: parseSafeInteger(row.total) });
      result.set(row.entry_id, list);
    }
    return result;
  }

  async postEntry(id: string): Promise<JournalEntry> {
    const entry = await this.getEntryForUpdate(id);
    if (entry.status !== 'draft') throw new LedgerError('not_a_draft', 'Only drafts can be posted.');
    const lines = await this.#db.selectFrom('journal_line').selectAll().where('entry_id', '=', id).orderBy('position').execute();
    if (!balancedPerCurrency(lines)) throw new LedgerError('unbalanced', 'The draft does not balance.');
    try {
      const posted = await this.#db
        .updateTable('journal_entry')
        .set({ status: 'posted' })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return { ...toSummary(posted), lines: lines.map(toLine) };
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async reverseEntry(id: string, options: { entryDate?: string; description?: string }): Promise<JournalEntry> {
    const original = await this.getEntryForUpdate(id);
    if (original.status !== 'posted') throw new LedgerError('not_posted', 'Only posted entries can be reversed.');
    if (original.reverses_entry_id !== null) {
      throw new LedgerError('reversal_not_reversible', 'A reversal cannot be reversed; book the original again instead.');
    }
    const draft = await this.#insertDraft(
      {
        entryDate: options.entryDate ?? original.entry_date,
        description: options.description ?? `Reversal: ${original.description}`.slice(0, 500),
        sourceType: original.source_type as JournalEntry['sourceType'],
        ...(original.source_id !== null && { sourceId: original.source_id }),
        lines: (
          await this.#db.selectFrom('journal_line').selectAll().where('entry_id', '=', id).orderBy('position').execute()
        )
          .map(toLine)
          .map(mirror),
      },
      id,
    );
    return this.postEntry(draft.id);
  }

  /** Locks the entry row so concurrent posts or reversals of the same entry queue up. */
  private async getEntryForUpdate(id: string): Promise<EntryRow> {
    const entry = await this.#db.selectFrom('journal_entry').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (entry === undefined) throw new LedgerError('not_found', `No journal entry ${id}.`);
    return entry;
  }
}
