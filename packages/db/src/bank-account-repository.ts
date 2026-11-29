import { LedgerError, type BankAccount, type BankAccountChanges, type BankAccountRepository, type NewBankAccount, type SeamConflicts } from '@marie/ledger';
import { type Kysely, type Selectable } from 'kysely';
import { translateDbError } from './errors.js';
import type { BankAccountTable, Database } from './schema.js';
import { seamConflictsOf } from './seam.js';

function toBankAccount(row: Selectable<BankAccountTable>): BankAccount {
  return {
    id: row.id,
    name: row.name,
    iban: row.iban,
    currency: row.currency.trim(),
    ledgerAccountId: row.ledger_account_id,
    startDate: row.start_date,
    seamDate: row.seam_date,
    csvMapping: row.csv_mapping === null || row.csv_mapping === undefined ? null : (row.csv_mapping as Record<string, unknown>),
    active: row.active,
    createdAt: row.created_at.toISOString(),
  };
}

/** Bank accounts inside one transaction. Row-level security scopes every query to the tenant. */
export class PgBankAccountRepository implements BankAccountRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async list(): Promise<readonly BankAccount[]> {
    return (await this.#db.selectFrom('bank_account').selectAll().orderBy('created_at').orderBy('id').execute()).map(toBankAccount);
  }

  async get(id: string): Promise<BankAccount | undefined> {
    const row = await this.#db.selectFrom('bank_account').selectAll().where('id', '=', id).executeTakeFirst();
    return row === undefined ? undefined : toBankAccount(row);
  }

  async insert(input: NewBankAccount): Promise<BankAccount> {
    try {
      const row = await this.#db
        .insertInto('bank_account')
        .values({
          organization_id: this.#organizationId,
          name: input.name,
          iban: input.iban,
          currency: input.currency,
          ledger_account_id: input.ledgerAccountId,
          start_date: input.startDate,
          seam_date: input.seamDate ?? null,
          csv_mapping: null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toBankAccount(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async update(id: string, changes: BankAccountChanges): Promise<BankAccount> {
    try {
      const row = await this.#db
        .updateTable('bank_account')
        .set({ name: changes.name, iban: changes.iban, start_date: changes.startDate, seam_date: changes.seamDate, active: changes.active })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst();
      if (row === undefined) throw new LedgerError('unknown_bank_account', `No bank account ${id}.`);
      return toBankAccount(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async seamConflicts(id: string, seam: string | null): Promise<SeamConflicts> {
    return seamConflictsOf(this.#db, id, seam);
  }

  async setCsvMapping(id: string, mapping: Readonly<Record<string, unknown>>): Promise<BankAccount> {
    try {
      const row = await this.#db.updateTable('bank_account').set({ csv_mapping: JSON.stringify(mapping) }).where('id', '=', id).returningAll().executeTakeFirst();
      if (row === undefined) throw new LedgerError('unknown_bank_account', `No bank account ${id}.`);
      return toBankAccount(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }
}
