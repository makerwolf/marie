/** The note on a journal entry, a receipt and a bank transaction (ADR-0075), over in-memory stores. The database rules are in packages/db/src/record-note.db.test.ts. */
import { type Actor } from '@marie/core';
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { ORG, SCOPES, agent, refused, run, setup, user, type Env } from './invoicing-setup.js';

const scoped = (...drop: string[]): Actor => ({ ...user, scopes: new Set([...SCOPES].filter((scope) => !drop.includes(scope))) });

describe('notes on records (in memory)', () => {
  let env: Env;
  let accountIds: [string, string];

  beforeEach(async () => {
    env = setup();
    const { austria } = await import('@marie/country-at');
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    const accounts = (await run(env, 'account.list', {}))['accounts'] as Array<{ id: string }>;
    accountIds = [accounts[0]!.id, accounts[1]!.id];
  });

  const entry = (description: string, amount = 100_00, extra: Record<string, unknown> = {}, date = '2026-05-10') =>
    run(env, 'journal.draft.create', {
      entryDate: date,
      description,
      lines: [
        { accountId: accountIds[0], amount, currency: 'EUR', ...extra },
        { accountId: accountIds[1], amount: -amount, currency: 'EUR' },
      ],
    });
  const capture = async (name: string) => (await run(env, 'receipt.capture', { fileName: `${name}.pdf`, contentBase64: encodeBase64(samplePdf(name)), readLater: true }))['receipt'].id as string;
  const transaction = async (remittance: string) => {
    const file = await env.statements.insertFile({ sha256: crypto.randomUUID(), size: 1, mimeType: 'text/csv', originalName: 's.csv', storageKey: crypto.randomUUID(), source: 'upload', retainUntil: '2036-12-31' });
    const account = await env.banks.list();
    const bankAccountId = account[0]?.id ?? ((await run(env, 'bank_account.create', { name: 'Girokonto', iban: null, startDate: '2026-01-01' }))['bankAccount'].id as string);
    const statement = await env.statements.insertStatement({ bankAccountId, fileId: file.id, format: 'csv', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null });
    const [made] = await env.statements.insertTransactions([{ bankAccountId, statementId: statement.id, dedupeKey: crypto.randomUUID(), bookingDate: '2026-05-06', valueDate: null, amount: -50_00, currency: 'EUR', counterpartyName: null, counterpartyIban: null, remittance, endToEndId: null, bankReference: null, details: [] }]);
    return { id: made!.id, statementId: statement.id };
  };
  const setNote = (command: string, id: string, note: string | null, expectedVersion: number, actor: Actor = user) => run(env, command, { id, note, expectedVersion }, actor);
  const listed = async (input: Record<string, unknown>, actor: Actor = user) => ((await run(env, 'journal.list', input, actor))['entries'] as Array<Record<string, any>>);

  it('is written, changed and removed on all three kinds, each change counting the version up', async () => {
    const targets = [
      ['journal', (await entry('Miete'))['id'] as string],
      ['receipt', await capture('one')],
      ['bank_transaction', (await transaction('Papier')).id],
    ] as const;
    for (const [area, id] of targets) {
      const get = async () => {
        const out = await run(env, `${area}.get`, { id });
        return area === 'bank_transaction' ? out['transaction'] : out;
      };
      expect(await get()).toMatchObject({ note: null, noteVersion: 0 });
      expect(await setNote(`${area}.set_note`, id, null, 0)).toEqual({ id, note: null, noteVersion: 0 });
      const made = await setNote(`${area}.set_note`, id, '  erste\r\nZeile  ', 0);
      expect(made).toMatchObject({ id, note: { text: 'erste\nZeile' }, noteVersion: 1 });
      expect(await setNote(`${area}.set_note`, id, 'erste\nZeile', 1)).toEqual(made);
      expect(await refused(env, `${area}.set_note`, { id, note: 'zu spät', expectedVersion: 0 })).toMatchObject({ code: 'note_changed' });
      expect(await get()).toMatchObject({ note: made['note'], noteVersion: 1 });
      expect(await setNote(`${area}.set_note`, id, '   ', 1)).toEqual({ id, note: null, noteVersion: 2 });
      expect(await get()).toMatchObject({ note: null, noteVersion: 2 });
      expect(await setNote(`${area}.set_note`, id, 'wieder', 2, area === 'journal' ? agent : user)).toMatchObject({ noteVersion: 3 });
      expect(await refused(env, `${area}.set_note`, { id, note: 'x'.repeat(2001), expectedVersion: 3 })).toMatchObject({ status: 'rejected' });
      expect(await refused(env, `${area}.set_note`, { id, note: 'x' })).toMatchObject({ status: 'rejected' });
    }
    const unknown = '00000000-0000-7000-8000-0000000000ff';
    expect(await refused(env, 'journal.set_note', { id: unknown, note: 'x', expectedVersion: 0 })).toMatchObject({ code: 'not_found' });
    expect(await refused(env, 'receipt.set_note', { id: unknown, note: 'x', expectedVersion: 0 })).toMatchObject({ code: 'not_found' });
    expect(await refused(env, 'bank_transaction.set_note', { id: unknown, note: 'x', expectedVersion: 0 })).toMatchObject({ code: 'unknown_transaction' });
    expect((await run(env, 'receipt.list', {}))['receipts'][0]).toMatchObject({ note: { text: 'wieder' }, noteVersion: 3 });
    expect((await run(env, 'bank_transaction.list', {}))['transactions'][0]).toMatchObject({ note: { text: 'wieder' }, noteVersion: 3 });
  });

  it('never puts the text into the audit log', async () => {
    const id = await capture('audit');
    await setNote('receipt.set_note', id, 'streng geheim', 0);
    await setNote('receipt.set_note', id, null, 1);
    const events = (await env.audit.events(ORG)).filter((event) => event.command === 'receipt.set_note');
    expect(events.map((event) => [event.input, event.output])).toEqual([
      [{ id, expectedVersion: 0, note: { action: 'set', length: 13 } }, { id, noteVersion: 1, note: { action: 'set', length: 13 } }],
      [{ id, expectedVersion: 1, note: { action: 'removed' } }, { id, noteVersion: 2, note: { action: 'removed' } }],
    ]);
    expect(JSON.stringify(await env.audit.events(ORG))).not.toContain('geheim');
  });

  it('is found by the searches, and in the journal the note of a receipt only with receipts:read', async () => {
    const receiptId = await capture('search');
    await setNote('receipt.set_note', receiptId, 'Geschenk für Café Müller', 0);
    const carrying = (await entry('Bewirtung', 48_90, { receiptId }))['id'] as string;
    const noted = (await entry('Porto', 3_20, {}, '2026-05-11'))['id'] as string;
    await setNote('journal.set_note', noted, 'Straßenfest', 0);
    const ids = async (input: Record<string, unknown>, actor: Actor = user) => (await listed(input, actor)).map((row) => row['id']);

    expect(await ids({ text: 'strassenfest' })).toEqual([noted]);
    expect(await ids({ text: 'porto strass' })).toEqual([noted]);
    expect(await ids({ text: 'porto muller' })).toEqual([]);
    expect(await ids({ text: 'cafe muller' })).toEqual([carrying]);
    expect(await ids({ text: 'muller 48,90' })).toEqual([carrying]);
    expect(await ids({ text: '3,20' })).toEqual([noted]);
    expect(await ids({ text: '3,20', from: '2026-05-12' })).toEqual([]);
    expect(await ids({ text: 'muller' }, scoped('receipts:read'))).toEqual([]);
    expect(await ids({ text: 'bewirtung' }, scoped('receipts:read'))).toEqual([carrying]);
    expect((await listed({})).map((row) => [row['id'], row['hasReceiptNote'], row['noteVersion']])).toEqual([[carrying, true, 0], [noted, false, 1]]);
    expect((await listed({}, scoped('receipts:read'))).map((row) => row['hasReceiptNote'])).toEqual([false, false]);
    expect((await run(env, 'receipt.list', { search: 'cafe geschenk' }))['receipts']).toHaveLength(1);
    expect((await run(env, 'receipt.list', { search: 'nirgends' }))['receipts']).toHaveLength(0);
    const tx = await transaction('Überweisung');
    await setNote('bank_transaction.set_note', tx.id, 'Anzahlung Gerüst', 0);
    expect((await run(env, 'bank_transaction.list', { text: 'gerust' }))['transactions']).toHaveLength(1);
    expect((await run(env, 'bank_transaction.list', { text: 'gerust 50,00' }))['transactions']).toHaveLength(1);
  });

  it('goes with a discarded draft', async () => {
    const id = (await entry('weg'))['id'] as string;
    await setNote('journal.set_note', id, 'x', 0);
    await run(env, 'journal.draft.discard', { id });
    expect(await env.ledger.notes.of([id])).toEqual(new Map());
  });

  it('merge adds the note of the other receipt after an empty line, unless both are too long together', async () => {
    const merge = (receiptId: string, fromReceiptId: string) => run(env, 'receipt.merge', { receiptId, fromReceiptId });
    const read = async (id: string) => run(env, 'receipt.get', { id });
    const [a, b] = [await capture('a'), await capture('b')];
    await setNote('receipt.set_note', a, 'vorne', 0);
    await setNote('receipt.set_note', b, 'hinten', 0);
    await merge(a, b);
    expect(await read(a)).toMatchObject({ note: { text: 'vorne\n\nhinten' }, noteVersion: 2 });
    expect(await read(b)).toMatchObject({ note: { text: 'hinten' }, noteVersion: 1 });
    const [c, d] = [await capture('c'), await capture('d')];
    await setNote('receipt.set_note', d, 'nur dort', 0);
    await merge(c, d);
    expect(await read(c)).toMatchObject({ note: { text: 'nur dort' }, noteVersion: 1 });
    const [e, f] = [await capture('e'), await capture('f')];
    await setNote('receipt.set_note', e, 'e'.repeat(1999), 0);
    await setNote('receipt.set_note', f, 'f', 0);
    await merge(e, f);
    expect(await read(e)).toMatchObject({ note: { text: 'e'.repeat(1999) }, noteVersion: 1 });
  });
});
