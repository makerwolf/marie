/**
 * One scenario for the column sorts of `invoice.list`, `estimate.list`, `archived_invoice.list`, `journal.list` and `contact.list`, run against the
 * in-memory stores (list-sorts.test.ts) and against PostgreSQL (list-sorts.db.test.ts): both must give the same answers. In every sorted order a
 * missing value stands last in both directions and ties go by id in the direction of the sort.
 */
import { austria } from '@marie/country-at';
import { expect } from 'vitest';
import type { Run } from './document-list-filters.scenario.js';

type Out = Record<string, any>;
type Key = number | string | null;
interface Keyed {
  readonly id: string;
  readonly key: Key;
}

/** The order the contract fixes, from keys given by hand (ranks) or read from the rows. */
function expected(rows: readonly Keyed[], order: 'oldest' | 'newest'): string[] {
  const direction = order === 'oldest' ? 1 : -1;
  return [...rows]
    .sort((a, b) => {
      if (a.key !== b.key) {
        if (a.key === null) return 1;
        if (b.key === null) return -1;
        return (a.key < b.key ? -1 : 1) * direction;
      }
      return (a.id < b.id ? -1 : 1) * direction;
    })
    .map((row) => row.id);
}

export async function listSortScenario(run: Run): Promise<void> {
  await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
  await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
  await run('organization_profile.set', {
    legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567',
    email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', bankAccountHolder: 'Muster Fotografie e.U.', defaultPaymentDays: 14,
  });
  await run('bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' });

  /** Every sort both ways: whole, then page by page with small limits. */
  async function check(command: string, field: string, input: Record<string, unknown>, rows: readonly Keyed[], label: string): Promise<void> {
    for (const order of ['oldest', 'newest'] as const) {
      const want = expected(rows, order);
      const whole = ((await run(command, { ...input, order, limit: 200 }))[field] as Out[]).map((row) => row['id'] as string);
      expect(whole, `${label} ${order}`).toEqual(want);
      for (const limit of [1, 2, 3]) {
        const paged: string[] = [];
        let cursor: Record<string, unknown> = {};
        for (let guard = 0; guard < 30; guard += 1) {
          const page = await run(command, { ...input, order, limit, ...cursor });
          paged.push(...(page[field] as Out[]).map((row) => row['id'] as string));
          const next = command === 'contact.list' ? page['next'] : page['nextAfterId'];
          if (next === null) break;
          cursor = command === 'contact.list' ? { after: next } : { afterId: next };
        }
        expect(paged, `${label} ${order} by ${limit}`).toEqual(want);
      }
    }
  }

  // --- contacts ----------------------------------------------------------------------------------------------------
  const contact = async (name: string, extra: Record<string, unknown> = {}) => (await run('contact.create', { name, addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', ...extra }))['contact'].id as string;
  const emile = await contact('Émile Foto', { city: 'Ybbs', vatId: 'ATU22222222' });
  const emileSmall = await contact('emile foto', { city: 'Wien', vatId: null });
  const strasse = await contact('Straße GmbH', { city: 'Graz', vatId: 'ATU11111111' });
  const strasser = await contact('Strasser KG', { city: 'graz', vatId: null });
  const zeta = await contact('Zeta AG', { city: 'Äußerst', vatId: 'ATU33333333' });
  // no city, no VAT ID
  const bare = await contact('Ohne Ort', { city: null, isCustomer: false, isSupplier: true });
  const contacts = (keys: readonly Key[]): Keyed[] => [emile, emileSmall, strasse, strasser, zeta, bare].map((id, index) => ({ id, key: keys[index] as Key }));
  // Ascending by name is the order of before (lower(name) of the database, the name as written in memory): only its paging is checked. Descending is the new order.
  const ascendingNames = async (input: Record<string, unknown>) => (await run('contact.list', input))['contacts'] as Out[];
  const whole = (await ascendingNames({ limit: 200 })).map((row) => row['id']);
  expect((await ascendingNames({ sort: 'name', order: 'oldest', limit: 200 })).map((row) => row['id'])).toEqual(whole);
  const stepped: string[] = [];
  let cursor: Record<string, unknown> = {};
  for (let guard = 0; guard < 10; guard += 1) {
    const page = await run('contact.list', { limit: 2, ...cursor });
    stepped.push(...(page['contacts'] as Out[]).map((row) => row['id'] as string));
    if (page['next'] === null) break;
    cursor = { after: page['next'] };
  }
  expect(stepped).toEqual(whole);
  expect((await ascendingNames({ sort: 'name', order: 'newest' })).map((row) => row['id'])).toEqual(expected(contacts([1, 1, 3, 4, 5, 2]), 'newest'));
  await check('contact.list', 'contacts', { sort: 'place' }, contacts([4, 3, 2, 2, 1, null]), 'contact place');
  await check('contact.list', 'contacts', { sort: 'vatId' }, contacts([2, null, 1, null, 3, null]), 'contact vatId');
  expect(((await run('contact.list', {}))['contacts'] as Out[]).map((row) => row['id'])).toEqual(((await run('contact.list', { sort: 'name', order: 'oldest' }))['contacts'] as Out[]).map((row) => row['id']));

  // --- invoices ------------------------------------------------------------------------------------------------------
  const draft = async (contactId: string, issueDate: string, net: number, extra: Record<string, unknown> = {}) =>
    (await run('invoice.draft.create', { contactId, issueDate, serviceFrom: issueDate, serviceTo: issueDate, lines: [{ name: 'Fotoshooting', unitPrice: net }], ...extra }))['id'] as string;
  const issue = async (contactId: string, issueDate: string, net: number, extra: Record<string, unknown> = {}) => (await run('invoice.issue', { id: await draft(contactId, issueDate, net, extra) }))['id'] as string;
  const pay = async (id: string, paymentDate: string, amount: number) => {
    const paid = await run('invoice.record_payment', { id, paymentDate, amount, account: 'bank' });
    await run('journal.post', { id: paid['entry'].id });
  };
  const first = await issue(zeta, '2026-02-01', 10_00);
  await run('number_sequence.set', { scope: 'invoice', pattern: '{YYYY}-{seq:1}', reset: 'yearly', nextValue: 9 });
  const ninth = await issue(strasse, '2026-03-01', 500_00);
  await run('number_sequence.set', { scope: 'invoice', pattern: '{YYYY}-{seq:2}', reset: 'yearly', nextValue: 10 });
  const tenth = await issue(strasser, '2026-03-01', 100_00);
  const eleventh = await issue(emile, '2026-03-02', 100_00);
  const advance = await issue(emileSmall, '2026-03-03', 200_00, { kind: 'advance', serviceFrom: '2026-04-01', serviceTo: '2026-04-30' });
  await pay(advance, '2026-03-10', 240_00);
  const final = await issue(emileSmall, '2026-05-02', 1000_00, { kind: 'final', advanceInvoiceIds: [advance], serviceFrom: '2026-04-01', serviceTo: '2026-04-30' });
  await pay(tenth, '2026-03-20', 20_00); // partly: 100,00 open
  await pay(eleventh, '2026-03-21', 120_00); // paid
  await run('invoice.cancel', { id: first });
  const noNumber = await draft(zeta, '2026-04-04', 70_00);

  const invoices = async () => (await run('invoice.list', { limit: 200 }))['documents'] as Out[];
  const all = await invoices();
  expect(all).toHaveLength(8);
  const keyed = (rows: readonly Out[], key: (row: Out) => Key): Keyed[] => rows.map((row) => ({ id: row['id'] as string, key: key(row) }));
  const openOf = (row: Out): Key => (row['status'] === 'issued' || row['status'] === 'partly_paid' ? row['openAmount'] : null);
  expect(all.find((row) => row['id'] === tenth)).toMatchObject({ status: 'partly_paid', openAmount: 100_00 });
  expect(all.find((row) => row['id'] === final)).toMatchObject({ status: 'issued', openAmount: 960_00 });
  expect(all.find((row) => row['id'] === eleventh)).toMatchObject({ status: 'paid' });
  await check('invoice.list', 'documents', { sort: 'open' }, keyed(all, openOf), 'invoice open');
  await check('invoice.list', 'documents', { sort: 'amount' }, keyed(all, (row) => row['totals'].gross), 'invoice amount');
  await check('invoice.list', 'documents', { sort: 'due' }, keyed(all, (row) => row['dueDate']), 'invoice due');
  // ascending by date is the mirror of the order of before
  await check('invoice.list', 'documents', { sort: 'date' }, keyed(all, (row) => row['issueDate']), 'invoice date');
  const nameRank: Record<string, number> = { [emile]: 1, [emileSmall]: 1, [strasse]: 2, [strasser]: 3, [zeta]: 4 };
  await check('invoice.list', 'documents', { sort: 'name' }, keyed(all, (row) => nameRank[row['contactId'] as string] as number), 'invoice name');
  // naturally: 0001 < 9 < 10 < 11 (as text 10 would stand before 9); then 12 < 13 (the cancellation "ST-…" after them, the draft last)
  const numberRank: Record<string, number> = { [first]: 1, [ninth]: 2, [tenth]: 3, [eleventh]: 4, [advance]: 5, [final]: 6 };
  await check('invoice.list', 'documents', { sort: 'number' }, keyed(all, (row) => (row['type'] === 'cancellation' ? 7 : (numberRank[row['id'] as string] ?? null))), 'invoice number');
  expect(expected(keyed(all, (row) => numberRank[row['id'] as string] ?? null), 'oldest')).toContain(noNumber);
  // a payment date: unpaid documents have none and come first descending (as before), last ascending
  const paidOn: Record<string, string> = { [advance]: '2026-03-10', [tenth]: '2026-03-20', [eleventh]: '2026-03-21' };
  const ascending = ((await run('invoice.list', { dateField: 'payment', order: 'oldest', limit: 200 }))['documents'] as Out[]).map((row) => row['id']);
  expect(ascending).toEqual(expected(keyed(all, (row) => paidOn[row['id'] as string] ?? null), 'oldest'));
  expect(ascending).toEqual(((await run('invoice.list', { dateField: 'payment', limit: 200 }))['documents'] as Out[]).map((row) => row['id']).reverse());
  await check('invoice.list', 'documents', { sort: 'date', dateField: 'payment', from: '2026-03-01', to: '2026-03-31' }, keyed(all.filter((row) => (row['id'] as string) in paidOn), (row) => paidOn[row['id'] as string] as string), 'invoice paid in March');
  // the defaults are the order of before
  expect((await invoices()).map((row) => row['id'])).toEqual(((await run('invoice.list', { sort: 'date', order: 'newest', limit: 200 }))['documents'] as Out[]).map((row) => row['id']));
  // a filter beside a sort, and a cursor that left the filter
  const issuedOnly = all.filter((row) => row['status'] === 'issued');
  await check('invoice.list', 'documents', { sort: 'amount', status: 'issued' }, keyed(issuedOnly, (row) => row['totals'].gross), 'issued by amount');
  const page = await run('invoice.list', { sort: 'amount', order: 'oldest', status: 'issued', limit: 2 });
  const rest = expected(keyed(issuedOnly, (row) => row['totals'].gross), 'oldest').slice(2);
  await pay(page['nextAfterId'] as string, '2026-05-20', (await invoices()).find((row) => row['id'] === page['nextAfterId'])?.['openAmount'] as number);
  expect(((await run('invoice.list', { sort: 'amount', order: 'oldest', status: 'issued', afterId: page['nextAfterId'] }))['documents'] as Out[]).map((row) => row['id'])).toEqual(rest);
  expect(await run('invoice.list', { sort: 'number', afterId: crypto.randomUUID() })).toMatchObject({ documents: [], nextAfterId: null });

  // --- estimates -----------------------------------------------------------------------------------------------------
  const estimate = async (contactId: string, issueDate: string, net: number, validUntil: string | null) =>
    (await run('estimate.draft.create', { contactId, issueDate, ...(validUntil !== null && { validUntil }), lines: [{ name: 'Angebot', quantity: '1', unit: 'day', unitPrice: net }] }))['id'] as string;
  const e1 = await estimate(zeta, '2026-05-10', 300_00, '2026-06-30');
  const e2 = await estimate(strasse, '2026-05-10', 100_00, '2026-06-01');
  const e3 = await estimate(emile, '2026-03-01', 100_00, null);
  await run('estimate.issue', { id: e2 });
  await run('number_sequence.set', { scope: 'estimate', pattern: 'AN-{YYYY}-{seq:2}', reset: 'yearly', nextValue: 10 });
  await run('estimate.issue', { id: e1 });
  const estimates = (await run('estimate.list', { limit: 200 }))['documents'] as Out[];
  await check('estimate.list', 'documents', { sort: 'validUntil' }, keyed(estimates, (row) => row['validUntil']), 'estimate validUntil');
  await check('estimate.list', 'documents', { sort: 'amount' }, keyed(estimates, (row) => row['totals'].gross), 'estimate amount');
  await check('estimate.list', 'documents', { sort: 'date' }, keyed(estimates, (row) => row['issueDate']), 'estimate date');
  await check('estimate.list', 'documents', { sort: 'name' }, [{ id: e1, key: 4 }, { id: e2, key: 2 }, { id: e3, key: 1 }], 'estimate name');
  await check('estimate.list', 'documents', { sort: 'number' }, [{ id: e2, key: 1 }, { id: e1, key: 2 }, { id: e3, key: null }], 'estimate number');

  // --- invoice archive -----------------------------------------------------------------------------------------------
  const archived = async (source: string, number: string | null, contactId: string | null, customerName: string | null, issueDate: string, grossTotal: number | null) =>
    (await run('archived_invoice.import', {
      sourceSystem: 'sevdesk', sourceId: source, number, sourceType: 'RE', contactId, customerName, buyerAddress: null, issueDate, serviceFrom: null, serviceTo: null, dueDate: null,
      currency: 'EUR', netTotal: grossTotal, taxTotal: 0, grossTotal, headerText: null, footerText: null, lines: [], entryIds: [], relatesTo: issueDate,
    }))['id'] as string;
  const a1 = await archived('a1', 'RE-9', zeta, 'Aaron', '2024-03-01', 50_00);
  const a2 = await archived('a2', 'RE-10', null, 'Émile Foto', '2024-03-01', -20_00);
  const a3 = await archived('a3', null, null, null, '2023-01-05', null);
  const a4 = await archived('a4', 're-010b', emile, null, '2025-06-01', 50_00);
  const a5 = await archived('a5', 'RE-123456789012345678901234', null, 'Zeta', '2022-06-01', 1_00);
  const archive = (keys: readonly Key[]): Keyed[] => [a1, a2, a3, a4, a5].map((id, index) => ({ id, key: keys[index] as Key }));
  await check('archived_invoice.list', 'invoices', { sort: 'date' }, archive(['2024-03-01', '2024-03-01', '2023-01-05', '2025-06-01', '2022-06-01']), 'archive date');
  await check('archived_invoice.list', 'invoices', { sort: 'number' }, archive([1, 2, null, 3, 4]), 'archive number');
  await check('archived_invoice.list', 'invoices', { sort: 'name' }, archive([3, 1, null, 1, 2]), 'archive name');
  await check('archived_invoice.list', 'invoices', { sort: 'amount' }, archive([50_00, -20_00, null, 50_00, 1_00]), 'archive amount');

  // --- journal -------------------------------------------------------------------------------------------------------
  const accounts = (await run('account.list', {}))['accounts'] as Out[];
  const [one, two] = accounts.map((account) => account['id'] as string);
  const entry = async (entryDate: string, description: string, amount: number, post: boolean) => {
    const made = (await run('journal.draft.create', { entryDate, description, lines: [{ accountId: one, amount, currency: 'EUR' }, { accountId: two, amount: -amount, currency: 'EUR' }] }))['id'] as string;
    if (post) await run('journal.post', { id: made });
    return made;
  };
  const j1 = await entry('2025-01-02', 'Zeta', 500, true);
  const j2 = await entry('2025-01-01', 'Ärger', 500, true);
  const j3 = await entry('2025-01-02', 'arger', 900, false);
  const j4 = await entry('2025-01-03', 'Strom', 100, true);
  const own = [j1, j2, j3, j4];
  const journal = (keys: readonly Key[]): Keyed[] => own.map((id, index) => ({ id, key: keys[index] as Key }));
  const within = { ids: own };
  await check('journal.list', 'entries', { ...within, sort: 'date' }, journal(['2025-01-02', '2025-01-01', '2025-01-02', '2025-01-03']), 'journal date');
  await check('journal.list', 'entries', { ...within, sort: 'number' }, journal([1, 2, null, 3]), 'journal number');
  await check('journal.list', 'entries', { ...within, sort: 'description' }, journal([3, 1, 1, 2]), 'journal description');
  await check('journal.list', 'entries', { ...within, sort: 'amount' }, journal([500, 500, 900, 100]), 'journal amount');
  const ids = async (input: Record<string, unknown>) => ((await run('journal.list', { ...within, ...input }))['entries'] as Out[]).map((row) => row['id']);
  expect(await ids({ sort: 'amount', order: 'date' })).toEqual(await ids({ sort: 'amount', order: 'newest' }));
  // without a sort, `order` means what it meant
  expect(await ids({})).toEqual(own);
  expect(await ids({ order: 'newest' })).toEqual([...own].reverse());
  expect(await ids({ order: 'date' })).toEqual([j4, ...expected([{ id: j1, key: 0 }, { id: j3, key: 0 }], 'newest'), j2]);
}
