/**
 * The contacts of the sevdesk import on PostgreSQL (ADR-0022, section 3, "Contacts"; migration 0027): through the command line with the
 * Austrian module, the contacts are there, ordinary and editable, with an external reference that holds the customer number; a second run
 * changes nothing; a newer export adds contacts and overwrites none; tenants are apart; the audit chain is intact; the migration applies
 * on a database that has data in place.
 */
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { MIGRATIONS_DIRECTORY, PgUnitOfWork, createOrganization, migrate } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, inOrganization, seedOrganization, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE } from '@marie/files';
import { FIXTURE_SECRETS, syntheticExport, writeExport, type ExportBuilder } from '@marie/import-sevdesk/testing';
import { DiskFileStore } from '@marie/storage-disk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';
import { runImportCli } from './import-sevdesk.js';

interface Org {
  readonly id: string;
  readonly user: string;
}

describe.skipIf(!databaseTestsEnabled)('the contacts of the sevdesk import on PostgreSQL', () => {
  let t: TestDatabase;
  let work: string;
  let exportDir: string;
  const { registry } = createCommandRegistry();
  const scopes = new Set(registry.list().map((command) => command.scope));
  const user = (org: Org): Actor => ({ type: 'user', id: org.user, scopes });
  const ctx = (org: Org): CommandContext => ({ actor: user(org), channel: 'job', organizationId: org.id, now: new Date() });
  const executor = () => new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new DiskFileStore({ root: join(work, 'files') })]]) });
  const newOrg = async (name: string): Promise<Org> => {
    const created = await createOrganization(t.db, { name, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${name.toLowerCase().replace(/\W/g, '')}@example.test`, ownerName: name });
    return { id: created.organizationId, user: created.ownerUserId };
  };
  const run = async (org: Org, name: string, input: unknown = {}): Promise<Record<string, any>> => {
    const result = await executor().execute(name, input, ctx(org));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const count = async (sql: string, params: unknown[] = []): Promise<number> => Number((await rows(sql, params))[0]?.n);
  const cli = async (org: Org | null, extra: string[] = [], dir: string = exportDir) => {
    let out = '';
    let err = '';
    const args = ['--export-dir', dir, '--until', '2026-01-01', '--closed-through', '2025', ...extra];
    if (org !== null) args.push('--leave-out-undecided', '--database-url', t.appUrl, '--file-dir', join(work, 'files'), '--organization-id', org.id, '--user-id', org.user);
    const code = await runImportCli(args, { env: {}, out: (text) => (out += text), err: (text) => (err += text), today: () => '2026-11-26' });
    return { code, out, err };
  };
  const contactsOf = async (org: Org) => (await run(org, 'contact.list', { includeArchived: true, limit: 200 }))['contacts'] as Array<Record<string, any>>;

  beforeAll(async () => {
    t = await createTestDatabase();
    work = await mkdtemp(join(tmpdir(), 'marie-contacts-db-'));
    exportDir = join(work, 'export');
    await writeExport(exportDir, syntheticExport());
  });
  afterAll(async () => {
    await t.drop();
    await rm(work, { recursive: true, force: true });
  });

  describe('a complete import', () => {
    let org: Org;
    let first: Awaited<ReturnType<typeof cli>>;

    beforeAll(async () => {
      org = await newOrg('Contacts Org');
      first = await cli(org, ['--report', join(work, 'report-contacts.json')]);
    });

    it('finishes and says, in codes and counts only, what it did with the contacts', async () => {
      expect(first).toMatchObject({ code: 0, err: '' });
      expect(first.out).toContain('contacts: 4 created, 0 already there');
      for (const line of ['contact_name_missing [skipped] contact: 1', 'contact_vat_id_refused [flagged] contact: 1', 'contact_person_entry [info] contact: 1']) expect(first.out, line).toContain(line);
      for (const secret of FIXTURE_SECRETS) expect(first.out, secret).not.toContain(secret);
      const [runRow] = await rows(`SELECT counts FROM import_run WHERE organization_id = $1`, [org.id]);
      expect(runRow.counts.contacts).toEqual({ created: 4, existing: 0 });
      expect(runRow.counts.contactDetails).toEqual({ persons: 1, addresses: 0, eInvoiceAddresses: 0, buyerReferences: 0 });
      for (const secret of FIXTURE_SECRETS) expect(JSON.stringify(runRow.counts), secret).not.toContain(secret);
    });

    it('makes ordinary contacts: the fields of the export, no country, the VAT number only where the check of the country accepted it', async () => {
      const all = await rows(`SELECT name, kind, is_business, is_customer, is_supplier, address_line1, postal_code, city, country, email, phone, vat_id, default_payment_days, archived_at FROM contact WHERE organization_id = $1 ORDER BY name, vat_id NULLS FIRST`, [org.id]);
      expect(all.map((row) => row.name)).toEqual(['Quark Einzel e.U.', 'Quark Zwilling OG', 'Quark Zwilling OG', 'Thud Handels GmbH']);
      expect(all.find((row) => row.name === 'Thud Handels GmbH')).toMatchObject({
        kind: 'company',
        is_business: true,
        is_customer: true,
        is_supplier: false,
        address_line1: 'Blorp Gasse 3',
        postal_code: '4020',
        city: 'Linz',
        country: null,
        email: 'office@thud-handels.example',
        phone: '+43 732 55 55 55',
        vat_id: 'ATU55667788',
        default_payment_days: 14,
        archived_at: null,
      });
      expect(await rows(`SELECT p.name, c.name AS organisation FROM contact_person p JOIN contact c ON c.id = p.contact_id WHERE p.organization_id = $1`, [org.id])).toEqual([{ name: 'Wibble Zork', organisation: 'Thud Handels GmbH' }]);
      expect(await rows(`SELECT source_kind, source_id, target_type FROM external_reference WHERE organization_id = $1 AND source_kind = 'contact_person'`, [org.id])).toEqual([{ source_kind: 'contact_person', source_id: '902', target_type: 'contact_person' }]);
      // the Austrian check refuses ATU1234
      expect(all.find((row) => row.name === 'Quark Einzel e.U.')?.vat_id).toBeNull();
      // the twins are both there
      expect(all.filter((row) => row.name === 'Quark Zwilling OG').map((row) => row.vat_id)).toEqual(['ATU66778899', 'ATU66778899']);
    });

    it('remembers each contact by an external reference of kind contact, with the customer number and a fingerprint', async () => {
      const references = await rows(`SELECT source_system, source_kind, source_id, source_number, source_fingerprint, target_type, c.name FROM external_reference r JOIN contact c ON c.id = r.target_id WHERE r.organization_id = $1 AND r.source_kind = 'contact' ORDER BY r.source_id`, [org.id]);
      expect(references.map((row) => [row.source_id, row.source_number, row.name])).toEqual([
        ['901', 'KD-9001', 'Thud Handels GmbH'],
        ['904', 'KD-9004', 'Quark Einzel e.U.'],
        ['905', 'KD-9005', 'Quark Zwilling OG'],
        ['906', 'KD-9006', 'Quark Zwilling OG'],
      ]);
      for (const row of references) {
        expect(row).toMatchObject({ source_system: 'sevdesk', target_type: 'contact' });
        expect(row.source_fingerprint).toMatch(/^[0-9a-f]{64}$/);
      }
    });

    it('can be edited, archived and used like any contact', async () => {
      const [organisation] = (await contactsOf(org)).filter((contact) => contact['name'] === 'Thud Handels GmbH');
      const { id, createdAt: _c, updatedAt: _u, archivedAt: _a, ...fields } = organisation as Record<string, any>;
      expect((await run(org, 'contact.update', { id, ...fields, country: 'AT', vatId: 'ATU55667788', phone: null }))['contact']).toMatchObject({ country: 'AT', phone: null });
      // used on a document (the organization has a tax profile first, as any invoice needs)
      await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      const draft = await run(org, 'invoice.draft.create', { contactId: id, issueDate: '2026-11-20', serviceFrom: '2026-11-20', serviceTo: '2026-11-20' });
      expect(draft['contactId']).toBe(id);
      expect((await run(org, 'contact.get', { id }))['inUse']).toBe(true);
      expect((await run(org, 'contact.archive', { id }))['archivedAt']).not.toBeNull();
      expect((await run(org, 'contact.archive', { id, archived: false }))['archivedAt']).toBeNull();
      // restore the phone so the later checks see what the import made
      await run(org, 'contact.update', { id, ...fields });
    });

    it('keeps the audit chain intact, with every contact made by a command of the importing user', async () => {
      expect(await run(org, 'audit.verify')).toMatchObject({ intact: true, firstBrokenSeq: null });
      const commands = await rows(`SELECT command, count(*)::int AS n FROM audit_event WHERE organization_id = $1 AND actor_id = $2 AND command = 'contact.import' GROUP BY command`, [org.id, org.user]);
      expect(commands).toEqual([{ command: 'contact.import', n: 4 }]);
    });

    it('imports nothing twice on a second run, and writes nothing but its own run record', async () => {
      const before = { contacts: await rows(`SELECT id, updated_at FROM contact WHERE organization_id = $1 ORDER BY id`, [org.id]), refs: await count(`SELECT count(*) AS n FROM external_reference WHERE organization_id = $1`, [org.id]), events: await count(`SELECT count(*) AS n FROM audit_event WHERE organization_id = $1`, [org.id]) };
      const second = await cli(org);
      expect(second).toMatchObject({ code: 0, err: '' });
      expect(second.out).toContain('contacts: 0 created, 4 already there');
      expect(await rows(`SELECT id, updated_at FROM contact WHERE organization_id = $1 ORDER BY id`, [org.id])).toEqual(before.contacts);
      expect(await count(`SELECT count(*) AS n FROM external_reference WHERE organization_id = $1`, [org.id])).toBe(before.refs);
      expect(await count(`SELECT count(*) AS n FROM audit_event WHERE organization_id = $1`, [org.id])).toBe(before.events + 2);
    });

    it('enforces in SQL what the commands rely on: a reference to a contact is kept, its fingerprint is a SHA-256, one reference per contact', async () => {
      await expect(t.admin.query(`UPDATE external_reference SET source_fingerprint = $2 WHERE organization_id = $1 AND source_kind = 'contact'`, [org.id, 'a'.repeat(64)])).rejects.toThrow(/import_kept/);
      await expect(t.admin.query(`DELETE FROM external_reference WHERE organization_id = $1 AND source_kind = 'contact'`, [org.id])).rejects.toThrow(/import_kept/);
      await expect(t.admin.query(`INSERT INTO external_reference (organization_id, source_system, source_kind, source_id, target_type, target_id, source_fingerprint) VALUES ($1, 'sevdesk', 'contact', 'x1', 'contact', uuidv7(), 'not a hash')`, [org.id])).rejects.toThrow(/source_fingerprint/);
      // a second reference for one contact
      await expect(
        t.admin.query(`INSERT INTO external_reference (organization_id, source_system, source_kind, source_id, target_type, target_id) SELECT organization_id, source_system, source_kind, 'other', target_type, target_id FROM external_reference WHERE organization_id = $1 AND source_kind = 'contact' LIMIT 1`, [org.id]),
      ).rejects.toThrow(/external_reference_target_key/);
    });
  });

  describe('tenants', () => {
    it('have their own contacts and references: the same source ids in two organizations do not collide, and one cannot see or write the other', async () => {
      const a = await newOrg('Contacts Tenant A');
      const b = await newOrg('Contacts Tenant B');
      expect((await cli(a)).code).toBe(0);
      expect((await cli(b)).code).toBe(0);
      const mine = (org: Org, sql: string) => inOrganization(t.app, org.id, async (client) => Number((await client.query(sql)).rows[0].n));
      for (const org of [a, b]) {
        expect(await mine(org, `SELECT count(*) AS n FROM contact`)).toBe(4);
        expect(await mine(org, `SELECT count(*) AS n FROM external_reference WHERE source_kind = 'contact'`)).toBe(4);
      }
      const [theirs] = await contactsOf(b);
      // the other organization's contact does not exist for this one
      const result = await executor().execute('contact.get', { id: (theirs as Record<string, any>)['id'] }, ctx(a));
      expect(result.status).toBe('rejected');
      await expect(
        inOrganization(t.app, a.id, (client) =>
          client.query(`INSERT INTO external_reference (organization_id, source_system, source_kind, source_id, target_type, target_id) VALUES ($1, 'sevdesk', 'contact', 'other', 'contact', uuidv7())`, [b.id]),
        ),
      ).rejects.toThrow(/row-level security/);
      expect(await run(a, 'audit.verify')).toMatchObject({ intact: true });
      expect(await run(b, 'audit.verify')).toMatchObject({ intact: true });
    });
  });

  describe('a newer export, a contact that was there before, and a dry run', () => {
    it('adds the new contacts, never overwrites one that a person edited, and counts the source rows that changed', async () => {
      const org = await newOrg('Contacts Newer Org');
      expect((await cli(org)).code).toBe(0);
      const [organisation] = (await contactsOf(org)).filter((contact) => contact['name'] === 'Thud Handels GmbH');
      const { id, createdAt: _c, updatedAt: _u, archivedAt: _a, ...fields } = organisation as Record<string, any>;
      await run(org, 'contact.update', { id, ...fields, name: 'Thud Handels AG', email: 'edited@example.test' });
      const newer = join(work, 'export-newer');
      await writeExport(
        newer,
        syntheticExport((b: ExportBuilder) => {
          b.contact({ id: 907, name: 'Fizz Neukunde GmbH', customerNumber: 'KD-9007', vatNumber: 'ATU77889900' });
          for (const row of b.resources.contacts as Array<Record<string, unknown>>) if (row['id'] === '901') row['name'] = 'Thud Handels Gruppe GmbH';
        }),
      );
      const second = await cli(org, [], newer);
      expect(second).toMatchObject({ code: 0, err: '' });
      expect(second.out).toContain('contacts: 1 created, 4 already there');
      expect(second.out).toContain('contact_source_changed [info] contact: 1');
      const all = await contactsOf(org);
      expect(all).toHaveLength(5);
      expect(all.find((contact) => contact['id'] === id)).toMatchObject({ name: 'Thud Handels AG', email: 'edited@example.test' });
      expect(all.map((contact) => contact['name'])).not.toContain('Thud Handels Gruppe GmbH');
      expect(all.map((contact) => contact['name'])).toContain('Fizz Neukunde GmbH');
      expect(await run(org, 'audit.verify')).toMatchObject({ intact: true });
    });

    it('never touches a contact that was in MARIE before; one with the same VAT number is flagged, and the imported contact is made all the same', async () => {
      const org = await newOrg('Contacts Native Org');
      const mine = (await run(org, 'contact.create', { kind: 'company', name: 'Thud Handels GmbH', vatId: 'ATU55667788', email: 'mine@example.test', notes: 'my own' }))['contact'];
      const run1 = await cli(org);
      expect(run1).toMatchObject({ code: 0, err: '' });
      expect(run1.out).toContain('contacts: 4 created, 0 already there');
      expect(run1.out).toContain('contact_matches_existing [flagged] contact: 1');
      const all = await contactsOf(org);
      expect(all).toHaveLength(5);
      expect(all.find((contact) => contact['id'] === mine['id'])).toEqual(mine);
      expect(await count(`SELECT count(*) AS n FROM external_reference WHERE organization_id = $1 AND target_id = $2`, [org.id, mine['id']])).toBe(0);
      // twins that the run itself made are not "contacts that were there before"
      expect(run1.out).not.toContain('contact_matches_existing [flagged] contact: 2');
    });

    it('a dry run writes no contact and no reference', async () => {
      const org = await newOrg('Contacts Dry Org');
      const dry = await cli(org, ['--dry-run']);
      expect(dry).toMatchObject({ code: 0, err: '' });
      expect(dry.out).toContain('contacts: 4 (planned, nothing is written)');
      expect(await count(`SELECT count(*) AS n FROM contact WHERE organization_id = $1`, [org.id])).toBe(0);
      expect(await count(`SELECT count(*) AS n FROM external_reference WHERE organization_id = $1`, [org.id])).toBe(0);
    });
  });

  describe('migration 0027', () => {
    it('applies on a database with data in place: references and contacts stay, a reference may point at a contact, the fingerprint is new', async () => {
      const blank = await createTestDatabase({ migrations: false });
      const directory = await mkdtemp(join(tmpdir(), 'marie-0027-'));
      try {
        for (const name of (await readdir(MIGRATIONS_DIRECTORY)).filter((file) => file < '0027')) await cp(join(MIGRATIONS_DIRECTORY, name), join(directory, name));
        const before = await migrate({ connectionString: blank.ownerUrl, directory });
        expect(before.applied.at(-1)).toMatch(/^0026_/);
        const org = await seedOrganization(blank.admin);
        await blank.admin.query(`INSERT INTO contact (organization_id, kind, name, is_business) VALUES ($1, 'company', 'Thud Handels GmbH', true)`, [org]);
        await blank.admin.query(`INSERT INTO external_reference (organization_id, source_system, source_kind, source_id, source_number, target_type, target_id) VALUES ($1, 'sevdesk', 'booking_account', '1', '6000', 'account', uuidv7())`, [org]);
        // before: a reference cannot point at a contact
        const contactId = (await blank.admin.query(`SELECT id FROM contact`)).rows[0].id as string;
        await expect(blank.admin.query(`INSERT INTO external_reference (organization_id, source_system, source_kind, source_id, target_type, target_id) VALUES ($1, 'sevdesk', 'contact', '9', 'contact', $2)`, [org, contactId])).rejects.toThrow(/target_type/);
        await cp(join(MIGRATIONS_DIRECTORY, '0027_import_contact_reference.sql'), join(directory, '0027_import_contact_reference.sql'));
        expect((await migrate({ connectionString: blank.ownerUrl, directory })).applied).toEqual(['0027_import_contact_reference.sql']);
        // what was there is as it was; the new column is empty for it
        expect((await blank.admin.query(`SELECT source_kind, source_number, source_fingerprint, target_type FROM external_reference`)).rows).toEqual([{ source_kind: 'booking_account', source_number: '6000', source_fingerprint: null, target_type: 'account' }]);
        expect((await blank.admin.query(`SELECT name FROM contact`)).rows).toEqual([{ name: 'Thud Handels GmbH' }]);
        // now it can
        await blank.admin.query(`INSERT INTO external_reference (organization_id, source_system, source_kind, source_id, source_number, source_fingerprint, target_type, target_id) VALUES ($1, 'sevdesk', 'contact', '9', 'KD-1', $3, 'contact', $2)`, [org, contactId, 'f'.repeat(64)]);
        expect((await blank.admin.query(`SELECT count(*)::int AS n FROM external_reference`)).rows[0].n).toBe(2);
      } finally {
        await rm(directory, { recursive: true, force: true });
        await blank.drop();
      }
    });
  });
});
