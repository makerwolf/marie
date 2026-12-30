/**
 * Guards of rows that had none until the review of 2026-12-30 (migration 0135), and two writers at once: titles, notes, contact persons of stored revisions, the exception for
 * the key rotation, the consent of the extraction setting and the chart of the booking file. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise.
 */
import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgBookingFileRepository } from './booking-file-repository.js';
import { createOrganization } from './bootstrap.js';
import { PgExtractionSettingRepository } from './extraction-setting-repository.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';

const sealed = (): Buffer => Buffer.concat([Buffer.of(1), randomBytes(48)]);

describe.skipIf(!databaseTestsEnabled)('guards of titles, notes, persons and sealed values', () => {
  let t: TestDatabase;
  let org: { id: string; user: string };
  let documents: string[];

  const rows = async (statement: string, params: unknown[] = []) => (await t.admin.query(statement, params)).rows;
  const asApp = <T>(work: (client: PoolClient) => Promise<T>, actor = 'person-1') => inOrganization(t.app, org.id, work, { type: 'user', id: actor });
  /** Two transactions of the application at once: the second starts while the first is still open. */
  const overlapping = async (first: (db: any) => Promise<unknown>, second: (db: any) => Promise<unknown>) => {
    const inOrg = (work: (db: any) => Promise<unknown>) =>
      t.db.transaction().execute(async (trx) => {
        await sql`SELECT set_config('app.organization_id', ${org.id}, true), set_config('app.actor_type', 'user', true), set_config('app.actor_id', ${org.user}, true)`.execute(trx);
        await work(trx);
      });
    let started: () => void = () => undefined;
    const firstWrote = new Promise<void>((resolve) => (started = resolve));
    const one = inOrg(async (db) => {
      await first(db);
      started();
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    await firstWrote;
    await Promise.all([one, inOrg(second)]);
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'guards', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'guards@example.test', ownerName: 'guards' });
    org = { id: created.organizationId, user: created.ownerUserId };
    documents = await asApp(async (client) => {
      const made: string[] = [];
      const contact = (await client.query(`INSERT INTO contact (organization_id, kind, is_business, name) VALUES ($1, 'company', true, 'Muster GmbH') RETURNING id`, [org.id])).rows[0].id;
      for (let index = 0; index < 2; index += 1) made.push((
          await client.query(
            `INSERT INTO document (organization_id, type, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode, net_total, tax_total, gross_total, totals)
             VALUES ($1, 'invoice', $2, '2026-07-01', '2026-07-01', '2026-07-01', 'EUR', 'de-AT', 'net', 0, 0, 0, '{}') RETURNING id`,
            [org.id, contact],
          )
        ).rows[0].id);
      return made;
    });
  });
  afterAll(async () => {
    await t?.drop();
  });

  it('a title stays with its document and says who changed it, whatever the statement claims (M-7)', async () => {
    await asApp((client) => client.query(`INSERT INTO document_title (organization_id, document_id, title) VALUES ($1, $2, 'Hochzeit')`, [org.id, documents[0]]));
    await expect(asApp((client) => client.query(`UPDATE document_title SET document_id = $1`, [documents[1]]))).rejects.toThrow(/title_kept/);
    await asApp((client) => client.query(`UPDATE document_title SET title = 'Taufe', updated_by_actor_id = 'someone-else', updated_at = '2020-01-01'`), 'person-2');
    expect(await rows(`SELECT title, updated_by_actor_id, updated_at > now() - interval '1 hour' AS fresh FROM document_title`)).toEqual([{ title: 'Taufe', updated_by_actor_id: 'person-2', fresh: true }]);
  });

  it('a note stays with its record, counts its versions one by one and says who changed it (M-7)', async () => {
    await asApp((client) => client.query(`INSERT INTO record_note (organization_id, document_id, body, version) VALUES ($1, $2, 'eins', 1)`, [org.id, documents[0]]));
    await expect(asApp((client) => client.query(`UPDATE record_note SET document_id = $1, version = 2`, [documents[1]]))).rejects.toThrow(/note_kept/);
    for (const version of [1, 3]) await expect(asApp((client) => client.query(`UPDATE record_note SET body = 'zwei', version = $1`, [version]))).rejects.toThrow(/note_version/);
    await asApp((client) => client.query(`UPDATE record_note SET body = 'zwei', version = 2, updated_by_actor_id = 'someone-else'`), 'person-2');
    expect(await rows(`SELECT body, version, updated_by_actor_id FROM record_note`)).toEqual([{ body: 'zwei', version: 2, updated_by_actor_id: 'person-2' }]);
  });

  it('only the owner role re-seals without a stamp, and it keeps the old one (M-10)', async () => {
    const tables = [
      { table: 'extraction_token', column: 'token_sealed', insert: `INSERT INTO extraction_token (organization_id, token_sealed) VALUES ($1, $2)` },
      { table: 'bank_erste_connect', column: 'secret_sealed', insert: `INSERT INTO bank_erste_connect (organization_id, environment, client_id, certificate_until, secret_sealed) VALUES ($1, 'sandbox', 'client', '2030-01-01', $2)` },
      { table: 'bank_fetch_key', column: 'secret_sealed', insert: `INSERT INTO bank_fetch_key (organization_id, provider, key_id, secret_sealed) VALUES ($1, 'yaxi', 'key', $2)` },
    ];
    for (const { table, column, insert } of tables) {
      await asApp((client) => client.query(insert, [org.id, sealed()]));
      const stamp = async () => (await rows(`SELECT set_by_actor_type, set_by_actor_id, set_at FROM ${table}`))[0];
      const before = await stamp();
      expect(before, table).toMatchObject({ set_by_actor_id: 'person-1' });
      // the owner role, with a statement that would forge the stamp
      await inOrganization(t.ownerPool(), org.id, (client) => client.query(`UPDATE ${table} SET ${column} = $1, set_by_actor_id = 'forged', set_at = '2020-01-01'`, [sealed()]), { type: 'system', id: 'key-rotation' });
      expect(await stamp(), table).toEqual(before);
      // the application naming itself key-rotation: a change like any other, stamped
      await inOrganization(t.app, org.id, (client) => client.query(`UPDATE ${table} SET ${column} = $1, set_by_actor_id = 'forged'`, [sealed()]), { type: 'system', id: 'key-rotation' });
      expect(await stamp(), table).toMatchObject({ set_by_actor_type: 'system', set_by_actor_id: 'key-rotation' });
    }
  });

  it('a consent withdrawn while the setting is saved leaves nothing that points at the provider (M-6)', async () => {
    const external = { state: 'openai_compatible', url: 'https://provider.example/v1', model: 'm', trustedNetwork: false } as const;
    const consent = { providerName: 'Provider', host: 'provider.example', country: 'DE', storageStatement: 'none', agreementConcluded: true } as never;
    await overlapping(async (db) => void (await new PgExtractionSettingRepository(db, org.id).giveConsent(consent)), async () => undefined);
    await overlapping(
      (db) => new PgExtractionSettingRepository(db, org.id).save(external),
      (db) => new PgExtractionSettingRepository(db, org.id).withdrawConsent(),
    );
    expect(await rows(`SELECT state, url, external_consent FROM extraction_setting`)).toEqual([{ state: 'off', url: null, external_consent: null }]);
  });

  it('two uploads of the chart and two assignments at once: the later one stands, none fails (M-8)', async () => {
    const chart = (name: string) => ({ program: 'rzl', fileName: `${name}.csv`, accounts: [{ number: 4000, name }] });
    await overlapping((db) => new PgBookingFileRepository(db, org.id).replaceChart(chart('eins')), (db) => new PgBookingFileRepository(db, org.id).replaceChart(chart('zwei')));
    expect(await rows(`SELECT number, name FROM advisor_chart_account`)).toEqual([{ number: 4000, name: 'zwei' }]);
    const account = (await rows(`INSERT INTO account (organization_id, key, name, kind) VALUES ($1, 'g', 'g', 'expense') RETURNING id`, [org.id]))[0].id as string;
    await overlapping((db) => new PgBookingFileRepository(db, org.id).assign(account, null, 4000), (db) => new PgBookingFileRepository(db, org.id).assign(account, null, 5000));
    expect(await rows(`SELECT number FROM advisor_account_assignment`)).toEqual([{ number: 5000 }]);
  });
});
