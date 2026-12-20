/**
 * The setting of the installation for looking at new releases (migration 0106, ADR-0064). Like `backup_setting` the table is out of reach of the application
 * role; every call is a SECURITY DEFINER function, and the write is refused for anybody but the installation owner.
 */
import { sql, type Kysely } from 'kysely';
import { NotInstallationOwnerError } from './backup-key-store.js';
import type { Database } from './schema.js';

export class PgUpdateSettingStore {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** Whether the server looks for new releases; true while none was set. */
  async checkEnabled(): Promise<boolean> {
    const row = (await sql<{ value: boolean }>`SELECT update_setting_get() AS value`.execute(this.#db)).rows[0];
    return row?.value !== false;
  }

  /** Throws `NotInstallationOwnerError` unless `userId` owns the installation. */
  async setCheckEnabled(userId: string, value: boolean, now: Date): Promise<void> {
    try {
      await sql`SELECT update_setting_set(${userId}, ${value}, ${now})`.execute(this.#db);
    } catch (error) {
      if (error instanceof Error && error.message.includes('marie:not_installation_owner')) throw new NotInstallationOwnerError();
      throw error;
    }
  }
}
