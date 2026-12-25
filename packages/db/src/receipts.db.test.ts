/**
 * Receipts and files on PostgreSQL with the Austrian module: the triggers of
 * 0007_receipts.sql (write-once files, immutability of booked receipts, the
 * receipt following its entry), tenant isolation including the composite
 * foreign keys, and the whole flow from capture to the VAT return.
 * See docs/spikes/0016-receipts-files-notes.md.
 */
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64, sha256Hex } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { RECEIPT_STORE, registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { MIGRATIONS_DIRECTORY, migrate } from './migrate.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, seedOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'import:write', 'files:read', 'audit:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });

type Org = { id: string; user: string };
const STD = 'AT:vat.standard';
const RC = 'AT:vat.reverse_charge.foreign_service';
const MISSING = '00000000-0000-7000-8000-0000000000aa';

describe.skipIf(!databaseTestsEnabled)('receipts and files on PostgreSQL with the Austrian module', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let registry: CommandRegistry;
  let unitOfWork: PgUnitOfWork;
  let files: InMemoryFileStore;
  const orgs = {} as Record<'main' | 'other', Org>;

  const ctx = (org: Org): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-25T09:00:00Z') });
  const run = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const accountId = async (org: Org, templateKey: string) => (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = $2`, [org.id, templateKey]))[0]?.id as string;
  const capture = (org: Org, bytes: Uint8Array, extra: Record<string, unknown> = {}) =>
    run(org, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(bytes), ...extra });

  /** A ready receipt: one 20 % line and one reverse-charge line. */
  async function readyReceipt(org: Org, salt: string) {
    const receiptId = (await capture(org, samplePdf(salt)))['receipt'].id as string;
    await run(org, 'receipt.update', {
      id: receiptId,
      supplierName: 'Papier GmbH',
      documentNumber: `R-${salt}`,
      issueDate: '2026-07-10',
      serviceDateFrom: '2026-07-01',
      serviceDateTo: '2026-07-15',
      currency: 'EUR',
      netTotal: 150_00,
      taxTotal: 20_00,
      grossTotal: 170_00,
      lines: [
        { description: 'Printer paper', accountId: await accountId(org, 'AT:ea.office_supplies'), taxCodeKey: STD, net: 100_00, tax: 20_00 },
        { description: 'Cloud subscription (foreign supplier)', accountId: await accountId(org, 'AT:ea.software_subscriptions'), taxCodeKey: RC, net: 50_00, tax: 0 },
      ],
    });
    await run(org, 'receipt.mark_ready', { id: receiptId });
    return receiptId;
  }
  const book = (org: Org, receiptId: string) => run(org, 'receipt.book', { id: receiptId, paymentDate: '2026-07-20', paymentAccount: 'bank' });
  const status = async (receiptId: string) => (await rows(`SELECT status, journal_entry_id FROM receipt WHERE id = $1`, [receiptId]))[0] as { status: string; journal_entry_id: string | null };

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    const countries = new CountryRegistry();
    countries.register(austria);
    registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerVatReturnCommands(registry, countries);
    registerReceiptCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    files = new InMemoryFileStore();
    unitOfWork = new PgUnitOfWork(t.db, [[FILE_STORE, files]]);
    executor = new CommandExecutor({ registry, unitOfWork });
    for (const org of Object.values(orgs)) {
      await run(org, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
      await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    }
  });
  afterAll(async () => {
    await t.drop();
  });

  describe('the full flow', () => {
    let receiptId: string;
    let entryId: string;

    it('captures, enters a 20 % line and a reverse-charge line, books and posts', async () => {
      const bytes = samplePdf('flow');
      const captured = await capture(orgs.main, bytes, { fileName: 'Rechnung Papier.pdf' });
      expect(captured).toMatchObject({ created: true, duplicateOf: null });
      receiptId = captured['receipt'].id;
      expect(captured['receipt']).toMatchObject({ status: 'inbox' });
      expect(captured['receipt'].files[0]).toMatchObject({ mimeType: 'application/pdf', originalName: 'Rechnung Papier.pdf', sha256: sha256Hex(bytes), retainUntil: '2033-12-31', source: 'upload' });
      expect(await rows(`SELECT mime_type, source, retain_until::text, created_by_actor_type FROM file WHERE organization_id = $1`, [orgs.main.id])).toEqual([
        { mime_type: 'application/pdf', source: 'upload', retain_until: '2033-12-31', created_by_actor_type: 'user' },
      ]);

      await run(orgs.main, 'receipt.update', {
        id: receiptId,
        supplierName: 'Papier GmbH',
        documentNumber: 'R-1',
        issueDate: '2026-07-10',
        serviceDateFrom: '2026-07-01',
        serviceDateTo: '2026-07-15',
        currency: 'EUR',
        netTotal: 150_00,
        taxTotal: 20_00,
        grossTotal: 170_00,
        paymentHints: { alreadyPaid: true, reference: 'R-1' },
        lines: [
          { description: 'Printer paper', accountId: await accountId(orgs.main, 'AT:ea.office_supplies'), taxCodeKey: STD, net: 100_00, tax: 20_00 },
          { description: 'Cloud subscription (foreign supplier)', accountId: await accountId(orgs.main, 'AT:ea.software_subscriptions'), taxCodeKey: RC, net: 50_00, tax: 0 },
        ],
      });
      const ready = await run(orgs.main, 'receipt.mark_ready', { id: receiptId });
      expect(ready).toMatchObject({ status: 'ready', paymentHints: { alreadyPaid: true, reference: 'R-1' }, reviewedBy: { type: 'user', id: orgs.main.user } });
      expect(ready['checks'].filter((check: { severity: string }) => check.severity === 'error')).toEqual([]);

      const booked = await book(orgs.main, receiptId);
      entryId = booked['entry'].id;
      expect(booked['entry']).toMatchObject({ status: 'draft', sourceType: 'receipt', entryDate: '2026-07-20' });
      expect(booked['receipt']).toMatchObject({ status: 'ready', journalEntryId: entryId });
      expect(booked['receipt'].lines.map((line: { rateBpSnapshot: number }) => line.rateBpSnapshot)).toEqual([2000, 2000]);
      expect(await rows(`SELECT source_type, source_id FROM journal_entry WHERE id = $1`, [entryId])).toEqual([{ source_type: 'receipt', source_id: receiptId }]);
      expect((await rows(`SELECT receipt_id FROM journal_line WHERE entry_id = $1`, [entryId])).every((row) => row.receipt_id === receiptId)).toBe(true);
      // retention follows the later date: the payment date 2026-07-20 does not change the year here
      expect((await run(orgs.main, 'receipt.get', { id: receiptId }))['files'][0].retainUntil).toBe('2033-12-31');

      await run(orgs.main, 'journal.post', { id: entryId });
      expect(await status(receiptId)).toEqual({ status: 'booked', journal_entry_id: entryId });
    });

    it('shows its figures in the VAT return, and the drill-down entry carries the receipt', async () => {
      const result = await run(orgs.main, 'vat_return.compute', { period: { kind: 'month', year: 2026, month: 7 } });
      const amounts = Object.fromEntries((result['lines'] as Array<{ lineKey: string; amount: number }>).map((line) => [line.lineKey, line.amount]));
      // 20 % on 100: input tax 20; reverse charge on 50: tax owed 10 and the same deducted
      expect(amounts).toMatchObject({ '060': 20_00, '057': 10_00, '066': 10_00 });
      const contributions = (result['lines'] as Array<{ lineKey: string; contributions: Array<{ journalLineId: string; entryId?: string }> }>).find((line) => line.lineKey === '060')?.contributions ?? [];
      expect(contributions).toHaveLength(1);
      const line = (await rows(`SELECT l.receipt_id, e.source_type, e.source_id, e.id AS entry_id FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id WHERE l.id = $1`, [contributions[0]?.journalLineId]))[0];
      expect(line).toMatchObject({ receipt_id: receiptId, source_type: 'receipt', source_id: receiptId, entry_id: entryId });
      const detail = await run(orgs.main, 'receipt.get', { id: receiptId });
      expect(detail).toMatchObject({ status: 'booked', journalEntryId: entryId });
      expect(detail['entries']).toEqual([expect.objectContaining({ id: entryId, status: 'posted', sequenceNo: expect.any(Number) })]);
    });

    it('hands out the original through receipts only with its hash, and the audit log holds no document', async () => {
      const out = await run(orgs.main, 'receipt.get_file', { receiptId });
      expect(out).toMatchObject({ name: 'Rechnung Papier.pdf', mimeType: 'application/pdf', sha256: sha256Hex(samplePdf('flow')) });
      expect(new Uint8Array(Buffer.from(out['contentBase64'], 'base64'))).toEqual(samplePdf('flow'));
      const audited = await rows(`SELECT entry::text AS entry FROM audit_event WHERE organization_id = $1 AND command = 'receipt.capture'`, [orgs.main.id]);
      expect(audited).toHaveLength(1);
      expect(audited[0]?.entry).toContain(sha256Hex(samplePdf('flow')));
      expect(audited[0]?.entry).not.toContain(encodeBase64(samplePdf('flow')).slice(0, 40));
      expect((await run(orgs.main, 'audit.verify', {}))['intact']).toBe(true);
    });

    it('is frozen once booked: the database refuses changes to the receipt, its lines and its files', async () => {
      const refusal = (sql: string, params: unknown[] = []) => inOrganization(t.app, orgs.main.id, (client) => client.query(sql, params));
      await expect(refusal(`UPDATE receipt SET supplier_name = 'Other' WHERE id = $1`, [receiptId])).rejects.toThrow(/receipt_frozen/);
      await expect(refusal(`UPDATE receipt SET gross_total = 1 WHERE id = $1`, [receiptId])).rejects.toThrow(/receipt_frozen/);
      await expect(refusal(`UPDATE receipt SET reviewed_at = now() WHERE id = $1`, [receiptId])).rejects.toThrow(/receipt_frozen/);
      await expect(refusal(`UPDATE receipt_line SET net = 1 WHERE receipt_id = $1`, [receiptId])).rejects.toThrow(/receipt_frozen/);
      await expect(refusal(`UPDATE receipt_line SET rate_bp_snapshot = 1 WHERE receipt_id = $1`, [receiptId])).rejects.toThrow(/receipt_frozen/);
      await expect(refusal(`DELETE FROM receipt_line WHERE receipt_id = $1`, [receiptId])).rejects.toThrow(/receipt_frozen/);
      await expect(
        refusal(`INSERT INTO receipt_line (organization_id, receipt_id, position, description, net) VALUES ($1, $2, 9, 'late', 1)`, [orgs.main.id, receiptId]),
      ).rejects.toThrow(/receipt_frozen/);
      const file = (await rows(`SELECT file_id FROM receipt_file WHERE receipt_id = $1`, [receiptId]))[0]?.file_id;
      await expect(refusal(`DELETE FROM receipt_file WHERE receipt_id = $1`, [receiptId])).rejects.toThrow(/cannot be removed/);
      await expect(
        refusal(`INSERT INTO receipt_file (organization_id, receipt_id, file_id, position) VALUES ($1, $2, $3, 2)`, [orgs.main.id, receiptId, file]),
      ).rejects.toThrow(/receipt_frozen|duplicate key|file_pages_taken/);
      // not even the status or the link can be moved by hand
      await expect(refusal(`UPDATE receipt SET status = 'ready' WHERE id = $1`, [receiptId])).rejects.toThrow(/receipt_transition/);
      await expect(refusal(`UPDATE receipt SET status = 'needs_review', reviewed_at = NULL, reviewed_by_actor_type = NULL, reviewed_by_actor_id = NULL WHERE id = $1`, [receiptId])).rejects.toThrow(/receipt_frozen|receipt_transition/);
      await expect(refusal(`UPDATE receipt SET journal_entry_id = NULL WHERE id = $1`, [receiptId])).rejects.toThrow(/violates check constraint|receipt_transition/);
      await expect(refusal(`DELETE FROM receipt WHERE id = $1`, [receiptId])).rejects.toThrow(/permission denied/);
      expect(await status(receiptId)).toEqual({ status: 'booked', journal_entry_id: entryId });
    });

    it('is released, with the reversal visible, when the posted entry is reversed', async () => {
      const reversal = await run(orgs.main, 'journal.reverse', { id: entryId });
      expect(await status(receiptId)).toEqual({ status: 'ready', journal_entry_id: null });
      const detail = await run(orgs.main, 'receipt.get', { id: receiptId });
      expect(detail['entries']).toEqual([expect.objectContaining({ id: entryId, reversesEntryId: null }), expect.objectContaining({ id: reversal['id'], reversesEntryId: entryId, status: 'posted' })]);
      // the VAT return nets the pair to nothing, and the receipt can be booked again
      const result = await run(orgs.main, 'vat_return.compute', { period: { kind: 'month', year: 2026, month: 7 } });
      expect((result['lines'] as Array<{ lineKey: string; amount: number }>).find((line) => line.lineKey === '060')?.amount).toBe(0);
      const again = await book(orgs.main, receiptId);
      expect(again['receipt']).toMatchObject({ status: 'ready', journalEntryId: again['entry'].id });
      await run(orgs.main, 'journal.post', { id: again['entry'].id });
      expect((await status(receiptId)).status).toBe('booked');
      expect((await run(orgs.main, 'receipt.get', { id: receiptId }))['entries']).toHaveLength(3);
    });
  });

  describe('a receipt of an open year with a position marked as an asset in the old system', () => {
    it('keeps the hint on the line, stays in review without a category, and keeps the hint when the lines are saved again', async () => {
      const org = orgs.main;
      const office = await accountId(org, 'AT:ea.office_supplies');
      const made = await run(org, 'receipt.import_open', {
        sourceSystem: 'sevdesk', sourceKind: 'voucher', sourceId: 'asset-1', kind: 'invoice', supplierName: 'Kamera GmbH', supplierVatId: null, documentNumber: 'A-1', issueDate: '2026-03-02', dueDate: null,
        currency: 'EUR', netTotal: 150_00, taxTotal: 30_00, grossTotal: 180_00, paymentHints: {}, relatesTo: '2026-03-02', leaveInReview: true,
        lines: [
          { description: 'Camera', accountId: null, taxCodeKey: null, net: 100_00, tax: 20_00, importedAsset: true },
          { description: 'Paper', accountId: office, taxCodeKey: STD, net: 50_00, tax: 10_00 },
        ],
      });
      expect(made).toMatchObject({ created: true, status: 'needs_review' });
      const flags = async () => (await rows(`SELECT imported_asset FROM receipt_line WHERE receipt_id = $1 ORDER BY position`, [made['id']])).map((row) => row.imported_asset);
      expect(await flags()).toEqual([true, false]);
      const detail = await run(org, 'receipt.get', { id: made['id'] });
      expect(detail['lines'].map((line: any) => [line.accountId, line.importedAsset, line.asset])).toEqual([[null, true, null], [office, false, null]]);
      // not ready while the line has neither a category nor an asset choice
      await refused(org, 'receipt.mark_ready', { id: made['id'] });
      // the person saves the lines again (as the screen does): the hint stays with its position
      const lines = detail['lines'].map((line: any) => ({ description: line.description, accountId: line.accountId ?? office, taxCodeKey: line.taxCodeKey ?? STD, net: line.net, tax: line.tax }));
      await run(org, 'receipt.update', { id: made['id'], lines });
      expect(await flags()).toEqual([true, false]);
    });
  });

  describe('the receipt follows its entry', () => {
    it('stays ready with the link cleared when the draft is discarded (command and plain SQL)', async () => {
      const receiptId = await readyReceipt(orgs.main, 'discard');
      const first = await book(orgs.main, receiptId);
      expect((await status(receiptId)).status).toBe('ready');
      // frozen while the draft exists
      await expect(inOrganization(t.app, orgs.main.id, (client) => client.query(`UPDATE receipt SET supplier_name = 'x' WHERE id = $1`, [receiptId]))).rejects.toThrow(/receipt_frozen/);
      expect(await refused(orgs.main, 'receipt.update', { id: receiptId, supplierName: 'x' })).toMatchObject({ code: 'frozen' });
      await run(orgs.main, 'journal.draft.discard', { id: first['entry'].id });
      expect(await status(receiptId)).toEqual({ status: 'ready', journal_entry_id: null });

      const second = await book(orgs.main, receiptId);
      // a draft deleted behind the commands' back releases the receipt as well
      await inOrganization(t.app, orgs.main.id, (client) => client.query(`DELETE FROM journal_entry WHERE id = $1`, [second['entry'].id]));
      expect(await status(receiptId)).toEqual({ status: 'ready', journal_entry_id: null });
      expect((await run(orgs.main, 'receipt.get', { id: receiptId }))['entries']).toEqual([]);
    });

    it('cannot be linked to an entry that does not come from it, to a posted entry or to a second receipt', async () => {
      const a = await readyReceipt(orgs.main, 'link-a');
      const b = await readyReceipt(orgs.main, 'link-b');
      const entryOfA = (await book(orgs.main, a))['entry'].id as string;
      const unrelated = (await run(orgs.main, 'journal.draft.create', {
        entryDate: '2026-07-21',
        description: 'by hand',
        lines: [
          { accountId: await accountId(orgs.main, 'AT:ea.office_supplies'), amount: 10_00, currency: 'EUR' },
          { accountId: await accountId(orgs.main, 'AT:sys.bank'), amount: -10_00, currency: 'EUR' },
        ],
      }))['id'] as string;
      const link = (receipt: string, entry: string) => inOrganization(t.app, orgs.main.id, (client) => client.query(`UPDATE receipt SET journal_entry_id = $2 WHERE id = $1`, [receipt, entry]));
      await expect(link(b, entryOfA)).rejects.toThrow(/receipt_transition|duplicate key/);
      await expect(link(b, unrelated)).rejects.toThrow(/receipt_transition/);
      await run(orgs.main, 'journal.draft.discard', { id: unrelated });
      await run(orgs.main, 'journal.draft.discard', { id: entryOfA });
      expect(await status(b)).toEqual({ status: 'ready', journal_entry_id: null });
    });

    it('lists and counts the receipts with a booking draft apart from the others (bookingDraft)', async () => {
      const drafted = await readyReceipt(orgs.other, 'draft-filter-a');
      const open = await readyReceipt(orgs.other, 'draft-filter-b');
      const posted = await readyReceipt(orgs.other, 'draft-filter-c');
      const entry = (await book(orgs.other, drafted))['entry'].id as string;
      await run(orgs.other, 'journal.post', { id: (await book(orgs.other, posted))['entry'].id });
      const ids = async (input: Record<string, unknown>) => (await run(orgs.other, 'receipt.list', input))['receipts'].map((receipt: { id: string }) => receipt.id);
      expect(await ids({ bookingDraft: true })).toEqual([drafted]);
      expect(await ids({ status: 'ready', bookingDraft: false })).toEqual([open]);
      expect(await ids({ bookingDraft: false })).toEqual([open, posted]);
      expect(await run(orgs.other, 'receipt.list', { bookingDraft: true, dateField: 'payment', from: '2026-01-01' })).toMatchObject({ receipts: [], withoutDate: 1 });
      expect(await unitOfWork.run(ctx(orgs.other), ({ tx }) => tx.get(RECEIPT_STORE).countBookingDrafts())).toBe(1);
      await run(orgs.other, 'journal.draft.discard', { id: entry });
      expect(await ids({ bookingDraft: true })).toEqual([]);
    });

    it('cannot say booked while the entry is a draft, nor ready for an entry that was never reversed', async () => {
      const receiptId = await readyReceipt(orgs.main, 'sync');
      const entry = (await book(orgs.main, receiptId))['entry'].id as string;
      await expect(inOrganization(t.app, orgs.main.id, (client) => client.query(`UPDATE receipt SET status = 'booked' WHERE id = $1`, [receiptId]))).rejects.toThrow(/receipt_transition/);
      await run(orgs.main, 'journal.post', { id: entry });
      await expect(inOrganization(t.app, orgs.main.id, (client) => client.query(`UPDATE receipt SET status = 'ready', journal_entry_id = NULL WHERE id = $1`, [receiptId]))).rejects.toThrow(/receipt_transition/);
      expect((await status(receiptId)).status).toBe('booked');
    });
  });

  describe('files', () => {
    const fileId = async (receiptId: string) => (await rows(`SELECT file_id FROM receipt_file WHERE receipt_id = $1`, [receiptId]))[0]?.file_id as string;

    it('are write-once: nothing changes but the end of the retention period, and that only later', async () => {
      const receiptId = (await capture(orgs.main, samplePdf('write-once')))['receipt'].id as string;
      const id = await fileId(receiptId);
      const update = (set: string, params: unknown[] = []) => inOrganization(t.app, orgs.main.id, (client) => client.query(`UPDATE file SET ${set} WHERE id = $1`, [id, ...params]));
      for (const set of [`original_name = 'other.pdf'`, `mime_type = 'application/xml'`, `size_bytes = 1`, `sha256 = repeat('a', 64)`, `storage_key = 'aa/' || repeat('a', 64)`, `source = 'mail'`, `created_by_actor_id = 'someone-else'`]) {
        await expect(update(set), set).rejects.toThrow(/file_immutable|check constraint/);
      }
      await expect(update(`retain_until = '2030-01-01'`)).rejects.toThrow(/can only be extended/);
      await update(`retain_until = '2040-12-31'`);
      expect((await rows(`SELECT retain_until::text AS d FROM file WHERE id = $1`, [id]))[0]?.d).toBe('2040-12-31');
      await expect(update(`retain_until = '2039-12-31'`)).rejects.toThrow(/can only be extended/);
      await expect(inOrganization(t.app, orgs.main.id, (client) => client.query(`DELETE FROM file WHERE id = $1`, [id]))).rejects.toThrow(/permission denied/);
      // even the owner of the tables (row-level security applies to it, so inside its organization) cannot delete
      const owner = t.ownerPool();
      await expect(inOrganization(owner, orgs.main.id, (client) => client.query(`DELETE FROM file WHERE id = $1`, [id]))).rejects.toThrow(/file_kept/);
      await expect(inOrganization(owner, orgs.main.id, (client) => client.query(`DELETE FROM receipt WHERE id = $1`, [receiptId]))).rejects.toThrow(/receipt_kept/);
      await expect(inOrganization(owner, orgs.main.id, (client) => client.query(`DELETE FROM receipt_file WHERE receipt_id = $1`, [receiptId]))).rejects.toThrow(/receipt_kept/);
      await expect(t.ownerPool().query(`TRUNCATE file CASCADE`)).rejects.toThrow(/cannot be truncated/);
      await expect(t.ownerPool().query(`TRUNCATE receipt CASCADE`)).rejects.toThrow(/cannot be truncated/);
    });

    it('refuse malformed rows: a storage key that is not the content address, a hash that is not hex', async () => {
      const insert = (sha: string, key: string) =>
        inOrganization(t.app, orgs.main.id, (client) =>
          client.query(
            `INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until) VALUES ($1, $2, 5, 'application/pdf', 'a.pdf', $3, 'upload', '2033-12-31')`,
            [orgs.main.id, sha, key],
          ),
        );
      await expect(insert('b'.repeat(64), `../../${'b'.repeat(64)}`)).rejects.toThrow(/file_storage_key_is_content_address/);
      await expect(insert('b'.repeat(64), `bb/${'c'.repeat(64)}`)).rejects.toThrow(/file_storage_key_is_content_address/);
      await expect(insert('B'.repeat(64), `BB/${'B'.repeat(64)}`)).rejects.toThrow(/check constraint/);
    });

    it('keep one receipt per set of bytes, also under concurrent captures; another organization has its own', async () => {
      const bytes = samplePdf('concurrent');
      const results = await Promise.all(Array.from({ length: 6 }, () => capture(orgs.main, bytes)));
      expect(results.filter((result) => result['created'])).toHaveLength(1);
      const first = results.find((result) => result['created'])?.['receipt'].id;
      for (const result of results) expect(result['receipt'].id).toBe(first);
      expect(results.filter((result) => !result['created']).every((result) => result['duplicateOf'] === first)).toBe(true);
      expect(await rows(`SELECT count(*)::int AS n FROM file WHERE organization_id = $1 AND sha256 = $2`, [orgs.main.id, sha256Hex(bytes)])).toEqual([{ n: 1 }]);
      const elsewhere = await capture(orgs.other, bytes);
      expect(elsewhere).toMatchObject({ created: true, duplicateOf: null });
      expect(elsewhere['receipt'].id).not.toBe(first);
    });

    it('report a file the store has lost, and one that was damaged', async () => {
      const bytes = samplePdf('lost');
      const receiptId = (await capture(orgs.main, bytes))['receipt'].id as string;
      const key = `${sha256Hex(bytes).slice(0, 2)}/${sha256Hex(bytes)}`;
      files.tamper(orgs.main.id, key, samplePdf('damaged'));
      expect(await refused(orgs.main, 'receipt.get_file', { receiptId })).toMatchObject({ reason: 'domain_error', code: 'blob_corrupt' });
      files.tamper(orgs.main.id, key, bytes);
      expect(await run(orgs.main, 'receipt.get_file', { receiptId })).toMatchObject({ sha256: sha256Hex(bytes) });
    });

    it('leave an unreferenced blob behind when the transaction rolls back after the bytes were stored; a later capture reuses it', async () => {
      const bytes = samplePdf('orphan');
      const before = files.size;
      const handler = registry.get('receipt.capture')?.handler as (input: unknown, context: unknown) => Promise<unknown>;
      await expect(
        unitOfWork.run(ctx(orgs.main), async (scope) => {
          await handler({ fileName: 'a.pdf', contentBase64: encodeBase64(bytes), kind: 'invoice' }, { ...ctx(orgs.main), tx: scope.tx });
          throw new Error('the transaction fails after the handler');
        }),
      ).rejects.toThrow(/fails after the handler/);
      expect(await rows(`SELECT count(*)::int AS n FROM file WHERE sha256 = $1`, [sha256Hex(bytes)])).toEqual([{ n: 0 }]);
      expect(files.size).toBe(before + 1); // the orphan: harmless, identified by its hash
      expect(await capture(orgs.main, bytes)).toMatchObject({ created: true });
      expect(files.size).toBe(before + 1);
    });
  });

  describe('tenant isolation', () => {
    let receiptId: string;
    let fileIdOfMain: string;
    let accountOfMain: string;

    it('shows an organization only its own receipts, lines and files', async () => {
      receiptId = await readyReceipt(orgs.main, 'tenant');
      fileIdOfMain = (await rows(`SELECT file_id FROM receipt_file WHERE receipt_id = $1`, [receiptId]))[0]?.file_id as string;
      accountOfMain = await accountId(orgs.main, 'AT:ea.office_supplies');
      for (const table of ['receipt', 'receipt_line', 'receipt_file', 'file']) {
        const own = await inOrganization(t.app, orgs.other.id, (client) => client.query(`SELECT count(*)::int AS n FROM ${table}`));
        expect(own.rows[0], table).toEqual({ n: expect.any(Number) });
        const foreign = await inOrganization(t.app, orgs.other.id, (client) => client.query(`SELECT count(*)::int AS n FROM ${table} WHERE organization_id = $1`, [orgs.main.id]));
        expect(foreign.rows[0], table).toEqual({ n: 0 });
      }
      expect(await refused(orgs.other, 'receipt.get', { id: receiptId })).toMatchObject({ code: 'not_found' });
      expect(await refused(orgs.other, 'receipt.get_file', { receiptId })).toMatchObject({ code: 'file_not_found' });
      expect(await refused(orgs.other, 'receipt.book', { id: receiptId, paymentDate: '2026-07-20', paymentAccount: 'bank' })).toMatchObject({ code: 'not_found' });
      expect(await refused(orgs.other, 'receipt.update', { id: receiptId, supplierName: 'mine now' })).toMatchObject({ code: 'not_found' });
      expect((await run(orgs.other, 'receipt.list', {}))['receipts'].map((receipt: { id: string }) => receipt.id)).not.toContain(receiptId);
    });

    it('rejects a forged organization on insert, and foreign keys that cross organizations', async () => {
      const inOther = (sql: string, params: unknown[]) => inOrganization(t.app, orgs.other.id, (client) => client.query(sql, params));
      await expect(inOther(`INSERT INTO receipt (organization_id) VALUES ($1)`, [orgs.main.id])).rejects.toThrow(/row-level security/);
      const mine = (await inOther(`INSERT INTO receipt (organization_id) VALUES ($1) RETURNING id`, [orgs.other.id])).rows[0]?.id as string;
      // a file of the other organization cannot be attached; an account of the other cannot be used on a line
      await expect(inOther(`INSERT INTO receipt_file (organization_id, receipt_id, file_id, position) VALUES ($1, $2, $3, 1)`, [orgs.other.id, mine, fileIdOfMain])).rejects.toThrow(/foreign key/);
      await expect(
        inOther(`INSERT INTO receipt_line (organization_id, receipt_id, position, description, account_id, net) VALUES ($1, $2, 1, 'x', $3, 1)`, [orgs.other.id, mine, accountOfMain]),
      ).rejects.toThrow(/foreign key/);
      // a receipt of the other organization cannot be named on a journal line, by SQL or by command
      const entry = (await run(orgs.other, 'journal.draft.create', {
        entryDate: '2026-07-21',
        description: 'x',
        lines: [
          { accountId: await accountId(orgs.other, 'AT:ea.office_supplies'), amount: 10_00, currency: 'EUR' },
          { accountId: await accountId(orgs.other, 'AT:sys.bank'), amount: -10_00, currency: 'EUR' },
        ],
      }))['id'] as string;
      await expect(inOther(`UPDATE journal_line SET receipt_id = $2 WHERE entry_id = $1 AND position = 1`, [entry, receiptId])).rejects.toThrow(/journal_line_receipt_fk/);
      expect(
        await refused(orgs.other, 'journal.draft.create', {
          entryDate: '2026-07-21',
          description: 'x',
          lines: [
            { accountId: await accountId(orgs.other, 'AT:ea.office_supplies'), amount: 10_00, currency: 'EUR', receiptId },
            { accountId: await accountId(orgs.other, 'AT:sys.bank'), amount: -10_00, currency: 'EUR' },
          ],
        }),
      ).toMatchObject({ reason: 'domain_error', code: 'unknown_receipt' });
      expect(await refused(orgs.main, 'journal.draft.create', { entryDate: '2026-07-21', description: 'x', lines: [{ accountId: accountOfMain, amount: 1, currency: 'EUR', receiptId: MISSING }, { accountId: await accountId(orgs.main, 'AT:sys.bank'), amount: -1, currency: 'EUR' }] })).toMatchObject({ code: 'unknown_receipt' });
      // an entry of the other organization cannot be linked to a receipt of this one
      await expect(inOrganization(t.app, orgs.main.id, (client) => client.query(`UPDATE receipt SET journal_entry_id = $2 WHERE id = $1`, [receiptId, entry]))).rejects.toThrow(/foreign key|receipt_transition/);
      // and the commands refuse the other organization's account on a line
      expect(await refused(orgs.other, 'receipt.update', { id: mine, lines: [{ description: 'x', accountId: accountOfMain, taxCodeKey: STD, net: 100, tax: 20 }] })).toMatchObject({ code: 'unknown_account' });
    });
  });

  describe('migration 0007', () => {
    it('applies on top of 0006, also when journal lines already carry a receipt id', async () => {
      const blank = await createTestDatabase({ migrations: false });
      const directory = await mkdtemp(join(tmpdir(), 'marie-0007-'));
      try {
        for (const name of (await readdir(MIGRATIONS_DIRECTORY)).filter((file) => file < '0007')) {
          await writeFile(join(directory, name), await readFile(join(MIGRATIONS_DIRECTORY, name)));
        }
        const upToSix = await migrate({ connectionString: blank.ownerUrl, directory });
        expect(upToSix.applied.at(-1)).toBe('0006_filing.sql');
        expect(upToSix.applied).not.toContain('0007_receipts.sql');
        // a draft line that names a receipt that cannot exist yet (the column was a plain uuid until now)
        const org = await seedOrganization(blank.admin);
        const [debit, credit] = (
          await Promise.all(['a', 'b'].map((key) => blank.admin.query<{ id: string }>(`INSERT INTO account (organization_id, key, name, kind) VALUES ($1, $2, $2, 'asset') RETURNING id`, [org, key])))
        ).map((result) => result.rows[0]?.id as string);
        const entry = (await blank.admin.query<{ id: string }>(`INSERT INTO journal_entry (organization_id, entry_date, description) VALUES ($1, '2026-01-01', 'old') RETURNING id`, [org])).rows[0]?.id as string;
        await blank.admin.query(
          `INSERT INTO journal_line (organization_id, entry_id, position, account_id, amount, currency, receipt_id) VALUES ($1, $2, 1, $3, 100, 'EUR', $5), ($1, $2, 2, $4, -100, 'EUR', NULL)`,
          [org, entry, debit, credit, MISSING],
        );
        expect((await migrate({ connectionString: blank.ownerUrl })).applied.slice(0, 3)).toEqual(['0007_receipts.sql', '0008_import.sql', '0009_sign_in.sql']);
        // new rows are checked from now on
        await expect(blank.admin.query(`UPDATE journal_line SET receipt_id = $1 WHERE position = 2`, [MISSING])).rejects.toThrow(/journal_line_receipt_fk/);
        for (const table of ['file', 'receipt', 'receipt_file', 'receipt_line']) {
          const flags = (await blank.admin.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, [table])).rows[0];
          expect(flags, table).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
        }
      } finally {
        await rm(directory, { recursive: true, force: true });
        await blank.drop();
      }
    });
  });
});
