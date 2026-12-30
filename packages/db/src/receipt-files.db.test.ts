/**
 * Several files of a receipt on PostgreSQL (ADR-0065, migration 0107): the guards of `receipt_file` (a booked or imported receipt only grows, a file is never removed
 * or moved out of a frozen receipt), merging, splitting off, arranging, files after the booking, tenant isolation and concurrent merges.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf, samplePng } from '@marie/files/testing';
import { registerBookingCommands, registerImportCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'import:write', 'files:read']);
type Org = { id: string; user: string };

const pdf = (text: string) => ({ fileName: `${text}.pdf`, contentBase64: encodeBase64(samplePdf(text)) });
const png = (n: number) => ({ fileName: `foto-${n}.png`, contentBase64: encodeBase64(samplePng(n)) });
const xml = (text: string) => ({ fileName: `${text}.xml`, contentBase64: encodeBase64(new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?><note>${text}</note>`)) });

describe.skipIf(!databaseTestsEnabled)('several files of a receipt on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'main' | 'other', Org>;

  const ctx = (org: Org): CommandContext => ({ actor: { type: 'user', id: org.user, scopes: SCOPES } as Actor, channel: 'api', organizationId: org.id, now: new Date('2026-07-25T09:00:00Z') });
  const run = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result as unknown as { code: string; message: string };
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const filesOf = async (receiptId: string) =>
    (await rows(`SELECT f.original_name AS name, rf.position, rf.role, rf.added_late FROM receipt_file rf JOIN file f ON f.id = rf.file_id WHERE rf.receipt_id = $1 ORDER BY rf.position`, [receiptId])) as { name: string; position: number; role: string; added_late: boolean }[];
  const names = async (receiptId: string) => (await filesOf(receiptId)).map((file) => `${file.name}:${file.role}`);
  const accountId = async (org: Org, templateKey: string) => (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = $2`, [org.id, templateKey]))[0]?.id as string;
  let counter = 0;
  const capture = async (org: Org, text = `doc-${(counter += 1)}`) => (await run(org, 'receipt.capture', { ...pdf(text), readLater: true }))['receipt'].id as string;

  /** A booked receipt (its entry posted) with one file. */
  async function bookedReceipt(org: Org, text: string): Promise<string> {
    const receiptId = await capture(org, text);
    await run(org, 'receipt.update', {
      id: receiptId,
      supplierName: 'Papier GmbH',
      documentNumber: `R-${text}`,
      issueDate: '2026-07-10',
      currency: 'EUR',
      netTotal: 100_00,
      taxTotal: 20_00,
      grossTotal: 120_00,
      lines: [{ description: 'Paper', accountId: await accountId(org, 'AT:ea.office_supplies'), taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
    });
    await run(org, 'receipt.mark_ready', { id: receiptId });
    const booked = await run(org, 'receipt.book', { id: receiptId, paymentDate: '2026-07-20', paymentAccount: 'bank' });
    await run(org, 'journal.post', { id: booked['entry'].id });
    return receiptId;
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `files-${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerImportCommands(registry, countries);
    registerReceiptCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    for (const org of Object.values(orgs)) {
      await run(org, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
      await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    }
  });
  afterAll(async () => {
    await t.drop();
  });

  describe('an open receipt', () => {
    it('takes further files at the end, and an XML file or a file next to a structured run only as an attachment', async () => {
      const id = await capture(orgs.main);
      const out = await run(orgs.main, 'receipt.attach_file', { receiptId: id, file: png(1) });
      expect(out['files'].map((file: { role: string; addedLate: boolean }) => [file.role, file.addedLate])).toEqual([['page', false], ['page', false]]);
      await run(orgs.main, 'receipt.attach_file', { receiptId: id, file: xml('delivery'), role: 'page' });
      await run(orgs.main, 'receipt.attach_file', { receiptId: id, file: png(2), role: 'attachment' });
      expect((await filesOf(id)).map((file) => [file.position, file.role])).toEqual([[1, 'page'], [2, 'page'], [3, 'attachment'], [4, 'attachment']]);
      expect(out['unreadPages']).toBe(0);
      expect((await refused(orgs.main, 'receipt.attach_file', { receiptId: id, file: png(1) })).code).toBe('duplicate_file');
    });

    it('allows at most 20 files', async () => {
      const id = await capture(orgs.main);
      for (let n = 0; n < 19; n += 1) await run(orgs.main, 'receipt.attach_file', { receiptId: id, file: png(100 + n) });
      expect((await refused(orgs.main, 'receipt.attach_file', { receiptId: id, file: png(999) })).code).toBe('too_many_files');
    });

    it('arranges the files: swaps two of them, refuses an attachment first and an XML page behind the first', async () => {
      const id = await capture(orgs.main);
      await run(orgs.main, 'receipt.attach_file', { receiptId: id, file: png(11) });
      await run(orgs.main, 'receipt.attach_file', { receiptId: id, file: png(12), role: 'attachment' });
      const held = (await run(orgs.main, 'receipt.get', { id }))['files'] as { id: string; originalName: string }[];
      const [a, b, c] = held as [(typeof held)[0], (typeof held)[0], (typeof held)[0]];
      const out = await run(orgs.main, 'receipt.arrange_files', { receiptId: id, files: [{ fileId: b.id, role: 'page' }, { fileId: a.id, role: 'attachment' }, { fileId: c.id, role: 'page' }] });
      expect(out['files'].map((file: { originalName: string; role: string }) => `${file.originalName}:${file.role}`)).toEqual([`${b.originalName}:page`, `${a.originalName}:attachment`, `${c.originalName}:page`]);
      expect(await names(id)).toHaveLength(3);
      expect((await refused(orgs.main, 'receipt.arrange_files', { receiptId: id, files: [{ fileId: b.id, role: 'attachment' }, { fileId: a.id, role: 'page' }, { fileId: c.id, role: 'page' }] })).code).toBe('invalid_input');
      expect((await refused(orgs.main, 'receipt.arrange_files', { receiptId: id, files: [{ fileId: b.id, role: 'page' }, { fileId: a.id, role: 'page' }] })).code).toBe('invalid_input');
      const withXml = await capture(orgs.main);
      await run(orgs.main, 'receipt.attach_file', { receiptId: withXml, file: xml('late') });
      const pair = (await run(orgs.main, 'receipt.get', { id: withXml }))['files'] as { id: string }[];
      expect((await refused(orgs.main, 'receipt.arrange_files', { receiptId: withXml, files: [{ fileId: pair[0]?.id, role: 'page' }, { fileId: pair[1]?.id, role: 'page' }] })).code).toBe('invalid_input');
    });

    it('merges another receipt: its files go to the end, it is rejected and names the receipt, and it cannot be reopened', async () => {
      const target = await capture(orgs.main);
      const source = await capture(orgs.main);
      await run(orgs.main, 'receipt.attach_file', { receiptId: source, file: png(21) });
      await run(orgs.main, 'receipt.attach_file', { receiptId: source, file: png(22), role: 'attachment' });
      const out = await run(orgs.main, 'receipt.merge', { receiptId: target, fromReceiptId: source });
      expect(out['files']).toHaveLength(4);
      expect(await filesOf(source)).toEqual([]);
      expect((await names(target)).map((entry) => entry.split(':')[1])).toEqual(['page', 'page', 'page', 'attachment']);
      const merged = await run(orgs.main, 'receipt.get', { id: source });
      expect(merged).toMatchObject({ status: 'rejected', mergedInto: target, rejectedReason: `Merged into receipt ${target}` });
      expect(merged['files']).toEqual([]);
      expect((await refused(orgs.main, 'receipt.reopen', { id: source })).code).toBe('merged_receipt');
      expect((await refused(orgs.main, 'receipt.merge', { receiptId: target, fromReceiptId: source })).code).toBe('merged_receipt');
      // the database refuses it too, whoever asks
      await expect(t.admin.query(`UPDATE receipt SET status = 'inbox' WHERE id = $1`, [source])).rejects.toThrow(/cannot be reopened/);
      await expect(t.admin.query(`UPDATE receipt SET merged_into_id = NULL WHERE id = $1`, [source])).rejects.toThrow(/stays merged/);
      await expect(t.admin.query(`UPDATE receipt SET merged_into_id = id, status = 'rejected' WHERE id = $1`, [target])).rejects.toThrow();
      expect((await run(orgs.main, 'receipt.get', { id: target }))['mergedInto']).toBeNull();
    });

    it('refuses a merge with a receipt of another direction, itself, one in a series, a booked one and one that was merged', async () => {
      const target = await capture(orgs.main);
      const income = (await run(orgs.main, 'receipt.capture', { ...pdf('income-doc'), direction: 'income' }))['receipt'].id as string;
      expect((await refused(orgs.main, 'receipt.merge', { receiptId: target, fromReceiptId: income })).code).toBe('invalid_input');
      expect((await refused(orgs.main, 'receipt.merge', { receiptId: target, fromReceiptId: target })).code).toBe('invalid_input');
      const booked = await bookedReceipt(orgs.main, 'merge-booked');
      expect((await refused(orgs.main, 'receipt.merge', { receiptId: target, fromReceiptId: booked })).code).toBe('frozen');
      expect((await refused(orgs.main, 'receipt.merge', { receiptId: booked, fromReceiptId: target })).code).toBe('frozen');
    });

    it('splits a file off into a receipt of its own, refuses the last file, and lets the next page move up when the first goes', async () => {
      const id = await capture(orgs.main);
      await run(orgs.main, 'receipt.attach_file', { receiptId: id, file: png(31) });
      await run(orgs.main, 'receipt.attach_file', { receiptId: id, file: png(32), role: 'attachment' });
      const held = (await run(orgs.main, 'receipt.get', { id }))['files'] as { id: string; originalName: string }[];
      const out = await run(orgs.main, 'receipt.detach_file', { receiptId: id, fileId: held[1]?.id });
      expect(out['receiptId']).toBe(id);
      expect(await names(id)).toEqual([`${held[0]?.originalName}:page`, `${held[2]?.originalName}:attachment`]);
      expect((await filesOf(id)).map((file) => file.position)).toEqual([1, 2]);
      expect(await run(orgs.main, 'receipt.get', { id: out['newReceiptId'] })).toMatchObject({ status: 'inbox', direction: 'expense', files: [{ originalName: held[1]?.originalName, role: 'page' }], mergedInto: null });
      // only an attachment would stay: refused; the last file stays
      expect((await refused(orgs.main, 'receipt.detach_file', { receiptId: id, fileId: held[0]?.id })).code).toBe('invalid_input');
      await run(orgs.main, 'receipt.detach_file', { receiptId: id, fileId: held[2]?.id });
      expect((await refused(orgs.main, 'receipt.detach_file', { receiptId: id, fileId: held[0]?.id })).code).toBe('last_file');
      // the first file goes, the next page becomes first
      const three = await capture(orgs.main);
      await run(orgs.main, 'receipt.attach_file', { receiptId: three, file: png(33), role: 'attachment' });
      await run(orgs.main, 'receipt.attach_file', { receiptId: three, file: png(34) });
      const trio = (await run(orgs.main, 'receipt.get', { id: three }))['files'] as { id: string; originalName: string }[];
      await run(orgs.main, 'receipt.detach_file', { receiptId: three, fileId: trio[0]?.id });
      expect(await names(three)).toEqual([`${trio[2]?.originalName}:page`, `${trio[1]?.originalName}:attachment`]);
    });
  });

  describe('a booked receipt', () => {
    let booked: string;
    let entryId: string;
    beforeAll(async () => {
      booked = await bookedReceipt(orgs.main, 'booked-one');
      entryId = (await rows(`SELECT journal_entry_id FROM receipt WHERE id = $1`, [booked]))[0]?.journal_entry_id as string;
    });

    it('takes a file at the end through receipt.add_late_file, marked late, and changes nothing else', async () => {
      const before = await rows(`SELECT * FROM receipt WHERE id = $1`, [booked]);
      const entryBefore = await rows(`SELECT * FROM journal_entry WHERE id = $1`, [entryId]);
      const out = await run(orgs.main, 'receipt.add_late_file', { receiptId: booked, file: png(41) });
      expect(out).toMatchObject({ status: 'booked' });
      expect(out['files'].map((file: { role: string; addedLate: boolean; addedAt: string | null }) => [file.role, file.addedLate, file.addedAt !== null])).toEqual([['page', false, true], ['page', true, true]]);
      expect(await rows(`SELECT * FROM receipt WHERE id = $1`, [booked])).toEqual(before);
      expect(await rows(`SELECT * FROM journal_entry WHERE id = $1`, [entryId])).toEqual(entryBefore);
      const attachment = await run(orgs.main, 'receipt.add_late_file', { receiptId: booked, file: xml('late-note'), role: 'page' });
      expect(attachment['files'].at(-1)).toMatchObject({ role: 'attachment', addedLate: true });
      const event = (await rows(`SELECT entry::text AS entry FROM audit_event WHERE organization_id = $1 AND command = 'receipt.add_late_file' ORDER BY seq LIMIT 1`, [orgs.main.id]))[0];
      expect(event?.entry).toContain('sha256');
      expect(event?.entry).not.toContain(png(41).contentBase64.slice(0, 60));
    });

    it('an agent is held for approval with the receipt it names, and is refused a file nobody has seen', async () => {
      const other = await capture(orgs.main, 'agent-page');
      const agent: CommandContext = { ...ctx(orgs.main), channel: 'mcp', actor: { type: 'agent', id: 'agent-1', onBehalfOfUserId: orgs.main.user, grantId: '00000000-0000-7000-8000-000000000001', scopes: SCOPES } };
      expect(await executor.execute('receipt.add_late_file', { receiptId: booked, file: png(45) }, agent)).toMatchObject({ status: 'rejected', reason: 'preview_failed' });
      expect(await executor.execute('receipt.add_late_file', { receiptId: booked, fromReceiptId: other }, agent)).toMatchObject({
        status: 'confirmation_required',
        preview: { receipt: { id: booked }, from: { id: other }, files: [{ originalName: 'agent-page.pdf' }] },
      });
      expect(await run(orgs.main, 'receipt.get', { id: other })).toMatchObject({ mergedInto: null, status: 'inbox' });
    });

    it('takes the files of another receipt, which is rejected and names the booked one', async () => {
      const other = await capture(orgs.main);
      await run(orgs.main, 'receipt.attach_file', { receiptId: other, file: png(51) });
      await run(orgs.main, 'receipt.set_note', { id: other, note: 'Seite 2 lag im Auto', expectedVersion: 0 });
      const out = await run(orgs.main, 'receipt.add_late_file', { receiptId: booked, fromReceiptId: other });
      expect(out['files'].filter((file: { addedLate: boolean }) => file.addedLate).length).toBeGreaterThanOrEqual(2);
      expect(await run(orgs.main, 'receipt.get', { id: other })).toMatchObject({ status: 'rejected', mergedInto: booked, files: [] });
      expect(await run(orgs.main, 'receipt.get', { id: booked })).toMatchObject({ note: { text: 'Seite 2 lag im Auto' }, noteVersion: 1 });
    });

    it('refuses everything that would reorder, move or remove a file, or change a line', async () => {
      const held = (await run(orgs.main, 'receipt.get', { id: booked }))['files'] as { id: string }[];
      expect((await refused(orgs.main, 'receipt.attach_file', { receiptId: booked, file: png(61) })).code).toBe('frozen');
      expect((await refused(orgs.main, 'receipt.arrange_files', { receiptId: booked, files: held.map((file) => ({ fileId: file.id, role: 'page' })) })).code).toBe('frozen');
      expect((await refused(orgs.main, 'receipt.detach_file', { receiptId: booked, fileId: held[1]?.id })).code).toBe('frozen');
      const other = await capture(orgs.main);
      expect((await refused(orgs.main, 'receipt.merge', { receiptId: other, fromReceiptId: booked })).code).toBe('frozen');
      // the database, whoever the caller is
      await expect(t.admin.query(`UPDATE receipt_file SET position = position + 10 WHERE receipt_id = $1`, [booked])).rejects.toThrow(/cannot be moved, reordered or changed/);
      await expect(t.admin.query(`UPDATE receipt_file SET role = 'attachment' WHERE receipt_id = $1 AND position = 2`, [booked])).rejects.toThrow(/cannot be moved/);
      await expect(t.admin.query(`UPDATE receipt_file SET receipt_id = $2 WHERE receipt_id = $1 AND position = 2`, [booked, other])).rejects.toThrow(/cannot be moved/);
      await expect(t.admin.query(`DELETE FROM receipt_file WHERE receipt_id = $1`, [booked])).rejects.toThrow(/cannot be removed/);
      await expect(t.admin.query(`UPDATE receipt_file SET file_id = file_id, id = uuidv7() WHERE receipt_id = $1`, [booked])).rejects.toThrow();
      await expect(
        t.admin.query(`INSERT INTO receipt_file (organization_id, receipt_id, file_id, position) SELECT organization_id, receipt_id, file_id, 1 FROM receipt_file WHERE receipt_id = $1 LIMIT 1`, [booked]),
      ).rejects.toThrow();
      await expect(t.admin.query(`UPDATE receipt_line SET net = net + 1 WHERE receipt_id = $1`, [booked])).rejects.toThrow(/cannot be changed/);
      await expect(t.admin.query(`DELETE FROM receipt_line WHERE receipt_id = $1`, [booked])).rejects.toThrow(/cannot be changed/);
    });

    it('marks a file inserted at the end as late whatever the caller says, and refuses one in the middle', async () => {
      const file = (await rows(`INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until, created_by_actor_type, created_by_actor_id) VALUES ($1, repeat('cd', 32), 1, 'application/pdf', 'raw.pdf', 'cd/' || repeat('cd', 32), 'upload', '2040-01-01', 'user', 'x') RETURNING id`, [orgs.main.id]))[0]?.id as string;
      const last = (await rows(`SELECT max(position)::int AS n FROM receipt_file WHERE receipt_id = $1`, [booked]))[0]?.n as number;
      await expect(t.admin.query(`INSERT INTO receipt_file (organization_id, receipt_id, file_id, position) VALUES ($1, $2, $3, $4)`, [orgs.main.id, booked, file, last])).rejects.toThrow(/only at the end/);
      await t.admin.query(`INSERT INTO receipt_file (organization_id, receipt_id, file_id, position, added_late) VALUES ($1, $2, $3, $4, false)`, [orgs.main.id, booked, file, last + 1]);
      expect((await rows(`SELECT added_late FROM receipt_file WHERE file_id = $1`, [file]))[0]).toEqual({ added_late: true });
    });

    it('works in a closed year too', async () => {
      const id = await bookedReceipt(orgs.main, 'closed-year');
      await run(orgs.main, 'fiscal_year.close', { year: 2026, imported: true });
      const out = await run(orgs.main, 'receipt.add_late_file', { receiptId: id, file: png(71) });
      expect(out['files'].at(-1)).toMatchObject({ addedLate: true });
    });

    it('is not for a receipt that is still open: the answer says which command to use', async () => {
      const open = await capture(orgs.main);
      const result = await refused(orgs.main, 'receipt.add_late_file', { receiptId: open, file: png(81) });
      expect(result.code).toBe('wrong_status');
      expect(JSON.stringify(result)).toMatch(/receipt\.attach_file/);
    });
  });

  describe('an imported receipt', () => {
    it('without a file takes one later, and its lines stay frozen', async () => {
      const imported = (
        await run(orgs.main, 'receipt.import', {
          sourceSystem: 'sevdesk', sourceKind: 'voucher', sourceId: 'files-1', kind: 'invoice', supplierName: 'Alt GmbH', supplierVatId: null, documentNumber: 'A-1', issueDate: '2025-02-01', dueDate: null,
          currency: 'EUR', netTotal: 100_00, taxTotal: 0, grossTotal: 100_00, paymentHints: {}, lines: [{ description: 'x', accountId: null, net: 100_00, tax: 0, rateBp: 0 }], relatesTo: '2025-02-01',
        })
      )['id'] as string;
      expect(await filesOf(imported)).toEqual([]);
      const out = await run(orgs.main, 'receipt.add_late_file', { receiptId: imported, file: pdf('imported-doc') });
      expect(out['files']).toMatchObject([{ role: 'page', addedLate: true }]);
      await expect(t.admin.query(`UPDATE receipt_line SET net = 1 WHERE receipt_id = $1`, [imported])).rejects.toThrow(/cannot be changed/);
      expect((await refused(orgs.main, 'receipt.attach_file', { receiptId: imported, file: png(91) })).code).toBe('frozen');
    });
  });

  describe('tenants and concurrency', () => {
    it('does not reach a receipt of another organization', async () => {
      const mine = await capture(orgs.main);
      const theirs = await capture(orgs.other);
      expect((await refused(orgs.main, 'receipt.merge', { receiptId: mine, fromReceiptId: theirs })).code).toBe('not_found');
      expect((await refused(orgs.other, 'receipt.merge', { receiptId: mine, fromReceiptId: theirs })).code).toBe('not_found');
      const file = (await rows(`SELECT file_id FROM receipt_file WHERE receipt_id = $1`, [theirs]))[0]?.file_id as string;
      expect((await refused(orgs.main, 'receipt.detach_file', { receiptId: mine, fileId: file })).code).toBe('file_not_found');
      await expect(t.admin.query(`UPDATE receipt_file SET receipt_id = $1 WHERE file_id = $2`, [mine, file])).rejects.toThrow();
      expect(await filesOf(theirs)).toHaveLength(1);
    });

    it('merges only into a receipt that is neither merged nor rejected itself', async () => {
      const [a, b, c] = [await capture(orgs.main), await capture(orgs.main), await capture(orgs.main)];
      await run(orgs.main, 'receipt.merge', { receiptId: a, fromReceiptId: b });
      const point = (from: string, to: string) => t.admin.query(`UPDATE receipt SET status = 'rejected', rejected_reason = 'x', merged_into_id = $2 WHERE id = $1`, [from, to]);
      await expect(point(a, b)).rejects.toThrow(/receipt_merged/);
      await run(orgs.main, 'receipt.reject', { id: c, reason: 'x' });
      await expect(point(a, c)).rejects.toThrow(/receipt_merged/);
    });

    it('lets one of two concurrent merges of the same source win, and does not deadlock on opposite merges', async () => {
      const source = await capture(orgs.main);
      const first = await capture(orgs.main);
      const second = await capture(orgs.main);
      const results = await Promise.all([
        executor.execute('receipt.merge', { receiptId: first, fromReceiptId: source }, ctx(orgs.main)),
        executor.execute('receipt.merge', { receiptId: second, fromReceiptId: source }, ctx(orgs.main)),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual(['executed', 'rejected']);
      const failed = results.find((result) => result.status === 'rejected') as unknown as { code: string };
      expect(failed.code).toBe('merged_receipt');
      expect((await filesOf(first)).length + (await filesOf(second)).length).toBe(3);
      const a = await capture(orgs.main);
      const b = await capture(orgs.main);
      const opposite = await Promise.all([
        executor.execute('receipt.merge', { receiptId: a, fromReceiptId: b }, ctx(orgs.main)),
        executor.execute('receipt.merge', { receiptId: b, fromReceiptId: a }, ctx(orgs.main)),
      ]);
      expect(opposite.map((result) => result.status).sort()).toEqual(['executed', 'rejected']);
      expect((await filesOf(a)).length + (await filesOf(b)).length).toBe(2);
    });
  });
});
