/** The note on a journal entry, a receipt, a bank transaction, an invoice, an estimate and an archived invoice (ADR-0075), over in-memory stores. The database rules are in packages/db/src/record-note.db.test.ts. */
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

  describe('on invoices and archived invoices', () => {
    const importer: Actor = { ...user, scopes: new Set([...SCOPES, 'import:write']) };
    let contactId: string;

    beforeEach(async () => {
      await run(env, 'organization_profile.set', { legalName: 'Muster e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', iban: 'AT611904300234573201', defaultPaymentDays: 14 });
      contactId = (await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
    });

    const draft = async () => (await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', unitPrice: 1000_00 }] }))['id'] as string;
    const document = async (id: string) => (await run(env, 'invoice.get', { id }))['document'] as Record<string, any>;
    const archived = async (entryIds: string[] = []) =>
      (
        await run(
          env,
          'archived_invoice.import',
          {
            sourceSystem: 'sevdesk', sourceId: crypto.randomUUID(), number: 'ALT-7', sourceType: 'RE', contactId: null, customerName: 'Altkunde', buyerAddress: null, issueDate: '2024-03-01',
            serviceFrom: null, serviceTo: null, dueDate: null, currency: 'EUR', netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00, headerText: null, footerText: null, lines: [], entryIds, relatesTo: '2024-03-01',
          },
          importer,
        )
      )['id'] as string;

    it('stays through issuing, is found by the searches and is not in the audit log', async () => {
      const id = await draft();
      expect(await document(id)).toMatchObject({ note: null, noteVersion: 0 });
      expect(await setNote('invoice.set_note', id, 'Gerüst für Café', 0, agent)).toMatchObject({ noteVersion: 1 });
      await run(env, 'invoice.issue', { id });
      expect(await document(id)).toMatchObject({ note: { text: 'Gerüst für Café' }, noteVersion: 1 });
      expect((await run(env, 'invoice.list', { search: 'gerust cafe' }))['documents']).toMatchObject([{ id, note: { text: 'Gerüst für Café' }, noteVersion: 1 }]);
      expect(await refused(env, 'invoice.set_note', { id, note: 'zu spät', expectedVersion: 0 })).toMatchObject({ code: 'note_changed' });
      expect(await setNote('invoice.set_note', id, '', 1)).toEqual({ id, note: null, noteVersion: 2 });
      expect((await run(env, 'invoice.list', { search: 'gerust' }))['documents']).toEqual([]);
      expect(JSON.stringify(await env.audit.events(ORG))).not.toContain('Gerüst');
    });

    it('goes with a discarded draft, and invoice.set_note takes no estimate', async () => {
      const id = await draft();
      await setNote('invoice.set_note', id, 'x', 0);
      await run(env, 'invoice.draft.discard', { id });
      expect(await env.stores.documents.notes.of([id])).toEqual(new Map());
      const estimate = (await run(env, 'estimate.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ name: 'Stand', unitPrice: 100_00 }] }))['id'] as string;
      expect(await refused(env, 'invoice.set_note', { id: estimate, note: 'x', expectedVersion: 0 })).toMatchObject({ code: 'not_found' });
    });

    it('is on an estimate in every state, is found by its search and is not copied or converted', async () => {
      const estimateDraft = async () => (await run(env, 'estimate.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ name: 'Stand', unitPrice: 100_00 }] }))['id'] as string;
      const estimate = async (id: string) => (await run(env, 'estimate.get', { id }))['document'] as Record<string, any>;
      const found = async (search: string) => (await run(env, 'estimate.list', { search }))['documents'] as Array<Record<string, any>>;

      const gone = await estimateDraft();
      await setNote('estimate.set_note', gone, 'x', 0);
      await run(env, 'estimate.draft.discard', { id: gone });
      expect(await env.stores.documents.notes.of([gone])).toEqual(new Map());

      const id = await estimateDraft();
      expect(await estimate(id)).toMatchObject({ note: null, noteVersion: 0 });
      expect(await setNote('estimate.set_note', id, 'Gerüst für Café', 0, agent)).toMatchObject({ noteVersion: 1 });
      await run(env, 'estimate.issue', { id });
      expect(await estimate(id)).toMatchObject({ status: 'issued', note: { text: 'Gerüst für Café' }, noteVersion: 1 });
      await run(env, 'estimate.mark', { id, status: 'declined' });
      expect(await found('gerust cafe')).toMatchObject([{ id, status: 'declined', note: { text: 'Gerüst für Café' }, noteVersion: 1 }]);
      expect(await setNote('estimate.set_note', id, 'Gerüst bleibt', 1)).toMatchObject({ noteVersion: 2 });
      expect(await refused(env, 'estimate.set_note', { id, note: 'zu spät', expectedVersion: 1 })).toMatchObject({ code: 'note_changed' });

      const copy = (await run(env, 'estimate.duplicate', { id }))['id'] as string;
      expect(await estimate(copy)).toMatchObject({ note: null, noteVersion: 0 });
      await run(env, 'estimate.mark', { id, status: 'accepted' });
      const converted = (await run(env, 'estimate.convert', { id }))['invoice']['id'] as string;
      expect(await document(converted)).toMatchObject({ note: null, noteVersion: 0 });

      const invoice = await draft();
      expect(await refused(env, 'estimate.set_note', { id: invoice, note: 'x', expectedVersion: 0 })).toMatchObject({ code: 'not_found' });
      expect(JSON.stringify(await env.audit.events(ORG))).not.toContain('Gerüst');
    });

    it('is on an archived invoice too, and marks and finds the journal entries that carry an invoice, only with invoices:read', async () => {
      const id = await draft();
      await run(env, 'invoice.issue', { id });
      const paid = (await run(env, 'invoice.record_payment', { id, paymentDate: '2026-05-12', amount: 1200_00, account: 'bank' }))['entry'].id as string;
      const old = (await entry('Altzahlung', 120_00))['id'] as string;
      await run(env, 'journal.post', { id: old });
      const archivedId = await archived([old]);
      await setNote('invoice.set_note', id, 'Straßenfest', 0);
      await setNote('archived_invoice.set_note', archivedId, 'Kellerkiste', 0);
      expect(await run(env, 'archived_invoice.get', { id: archivedId })).toMatchObject({ invoice: { note: { text: 'Kellerkiste' }, noteVersion: 1 } });
      expect((await run(env, 'archived_invoice.list', { search: 'kellerkiste' }))['invoices']).toMatchObject([{ id: archivedId, noteVersion: 1 }]);
      expect(await refused(env, 'archived_invoice.set_note', { id: crypto.randomUUID(), note: 'x', expectedVersion: 0 })).toMatchObject({ code: 'not_found' });

      const found = async (text: string, actor: Actor = user) => (await listed({ text }, actor)).map((row) => row['id']);
      expect(await found('strassenfest')).toEqual([paid]);
      expect(await found('kellerkiste')).toEqual([old]);
      expect(await found('strassenfest', scoped('invoices:read'))).toEqual([]);
      expect((await listed({})).map((row) => [row['id'], row['hasInvoiceNote']])).toEqual(expect.arrayContaining([[paid, true], [old, true]]));
      expect((await listed({}, scoped('invoices:read'))).map((row) => row['hasInvoiceNote'])).toEqual([false, false]);
    });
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
