/**
 * One scenario for `invoice.list` and `estimate.list` of ADR-0053 (order by the chosen date then id, keyset paging, the three dates, the amount
 * range, the amount in the search), run against the in-memory stores (document-list-filters.test.ts) and against PostgreSQL
 * (document-list-filters.db.test.ts): both must give the same answers. It needs only `run`, which executes a command and returns its output.
 */
import { austria } from '@marie/country-at';
import { expect } from 'vitest';

type Out = Record<string, any>;
export type Run = (name: string, input: unknown) => Promise<Out>;

interface Row {
  id: string;
  issueDate: string;
  serviceTo: string;
  totals: { gross: number };
}

/** The order the contract fixes: date descending, then id descending; a missing date first. */
function expectedOrder(rows: readonly { id: string; date: string | null }[]): string[] {
  return [...rows]
    .sort((a, b) => (a.date === b.date ? (a.id < b.id ? 1 : -1) : a.date === null ? -1 : b.date === null ? 1 : a.date < b.date ? 1 : -1))
    .map((row) => row.id);
}

export async function documentListScenario(run: Run): Promise<void> {
  await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
  await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
  await run('organization_profile.set', {
    legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567',
    email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', bankAccountHolder: 'Muster Fotografie e.U.', defaultPaymentDays: 14,
  });
  await run('bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' });
  const contact = async (name: string) =>
    (await run('contact.create', { name, addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id as string;
  const mueller = await contact('Müller GmbH');
  const huber = await contact('Huber KG');
  const issue = async (contactId: string, issueDate: string, serviceTo: string, net: number, description = 'Fotoshooting') => {
    const draft = await run('invoice.draft.create', { contactId, issueDate, serviceFrom: serviceTo, serviceTo, lines: [{ description, unitPrice: net }] });
    return (await run('invoice.issue', { id: draft['id'] }))['id'] as string;
  };
  const pay = async (id: string, paymentDate: string, amount: number) => {
    const paid = await run('invoice.record_payment', { id, paymentDate, amount, account: 'bank' });
    await run('journal.post', { id: paid['entry'].id });
  };

  // A and C share the issue date with B; E is the newest, D the oldest. A has two payments in two months.
  const a = await issue(mueller, '2026-05-10', '2026-04-28', 41_58); // gross 49,90
  const b = await issue(huber, '2026-05-10', '2026-06-01', 100_00, 'Projekt 1.234'); // gross 120,00
  const c = await issue(mueller, '2026-05-10', '2026-05-05', 1000_00); // gross 1.200,00
  const d = await issue(huber, '2026-04-01', '2026-03-31', 50_00); // gross 60,00
  const e = await issue(huber, '2026-06-20', '2026-06-20', 100_00); // gross 120,00
  await pay(a, '2026-05-20', 20_00);
  await pay(a, '2026-06-15', 29_90);
  await pay(c, '2026-07-01', 1200_00);

  const listed = async (input: Record<string, unknown> = {}) => (await run('invoice.list', { limit: 200, ...input }))['documents'] as Row[];
  const idsOf = async (input: Record<string, unknown> = {}) => (await listed(input)).map((row) => row.id);
  const all = await listed();
  expect(all).toHaveLength(5);
  const byId = new Map(all.map((row) => [row.id, row]));
  expect([a, b, c, d, e].map((id) => (byId.get(id) as Row).totals.gross)).toEqual([49_90, 120_00, 1200_00, 60_00, 120_00]);

  /** Every page of a filter, page by page: the pages together are the whole result, in order, without a repeat. */
  const pages = async (input: Record<string, unknown>, limit: number): Promise<string[]> => {
    const seen: string[] = [];
    let afterId: string | null | undefined;
    for (let guard = 0; guard < 20; guard += 1) {
      const page = await run('invoice.list', { ...input, limit, ...(afterId === undefined || afterId === null ? {} : { afterId }) });
      seen.push(...(page['documents'] as Row[]).map((row) => row.id));
      afterId = page['nextAfterId'] as string | null;
      if (afterId === null) break;
    }
    return seen;
  };

  // order: issue date, equal dates by id descending
  const byIssue = expectedOrder(all.map((row) => ({ id: row.id, date: row.issueDate })));
  expect(await idsOf()).toEqual(byIssue);
  expect(byIssue[0]).toBe(e);
  expect(byIssue.at(-1)).toBe(d);
  for (const limit of [1, 2, 3]) expect(await pages({}, limit)).toEqual(byIssue);
  expect(await run('invoice.list', { limit: 200, afterId: crypto.randomUUID() })).toMatchObject({ documents: [], nextAfterId: null });

  // a period on the issue date
  expect(await idsOf({ from: '2026-05-01', to: '2026-05-31' })).toEqual(expectedOrder([a, b, c].map((id) => ({ id, date: '2026-05-10' }))));
  expect(await pages({ from: '2026-05-10', to: '2026-06-20' }, 2)).toEqual(expectedOrder([a, b, c].map((id) => ({ id, date: '2026-05-10' })).concat([{ id: e, date: '2026-06-20' }])));

  // supply date
  const supply: Record<string, string> = { [a]: '2026-04-28', [b]: '2026-06-01', [c]: '2026-05-05', [d]: '2026-03-31', [e]: '2026-06-20' };
  expect(await idsOf({ dateField: 'supply' })).toEqual(expectedOrder(Object.entries(supply).map(([id, date]) => ({ id, date }))));
  expect(await idsOf({ dateField: 'supply', from: '2026-05-01', to: '2026-06-01' })).toEqual([b, c]);
  expect(await pages({ dateField: 'supply' }, 2)).toEqual([e, b, c, a, d]);

  // payment date: the document with two payments shows in either month and sorts by the payment inside the period
  expect(await idsOf({ dateField: 'payment', from: '2026-05-01', to: '2026-05-31' })).toEqual([a]);
  expect(await idsOf({ dateField: 'payment', from: '2026-06-01', to: '2026-06-30' })).toEqual([a]);
  expect(await idsOf({ dateField: 'payment', from: '2026-05-01', to: '2026-07-31' })).toEqual([c, a]);
  expect(await idsOf({ dateField: 'payment', from: '2026-05-01', to: '2026-06-10' })).toEqual([a]);
  expect(await idsOf({ dateField: 'payment', from: '2026-08-01' })).toEqual([]);
  // no period: unpaid documents have no date and come first (by id descending), then the latest payment
  const unpaid = expectedOrder([b, d, e].map((id) => ({ id, date: null })));
  expect(await idsOf({ dateField: 'payment' })).toEqual([...unpaid, c, a]);
  for (const limit of [1, 2]) expect(await pages({ dateField: 'payment' }, limit)).toEqual([...unpaid, c, a]);
  // a period and the sort date inside it: June only, a paid in June (15th) comes after c? c paid 1 July is outside
  expect(await pages({ dateField: 'payment', from: '2026-05-15', to: '2026-12-31' }, 1)).toEqual([c, a]);

  // amount range, compared without sign
  expect(await idsOf({ amountFrom: 50_00, amountTo: 120_00 })).toEqual(expectedOrder([b, d, e].map((id) => ({ id, date: (byId.get(id) as Row).issueDate }))));
  expect(await idsOf({ amountTo: 49_90 })).toEqual([a]);
  expect(await idsOf({ amountFrom: 49_90, amountTo: 49_90 })).toEqual([a]);
  expect(await idsOf({ amountFrom: 1200_00 })).toEqual([c]);
  expect(await idsOf({ amountFrom: 1200_01 })).toEqual([]);
  expect(await pages({ amountFrom: 50_00, amountTo: 120_00 }, 1)).toEqual(await idsOf({ amountFrom: 50_00, amountTo: 120_00 }));
  expect(await idsOf({ amountFrom: 50_00, dateField: 'payment', from: '2026-05-01', to: '2026-07-31' })).toEqual([c]);

  // an amount word in the search: the gross total without sign, or the text as before
  expect(await idsOf({ search: 'Müller 49,90' })).toEqual([a]);
  expect(await idsOf({ search: 'muller 49.90' })).toEqual([a]);
  expect(await idsOf({ search: '49,90' })).toEqual([a]);
  expect(await idsOf({ search: 'Huber 120' })).toEqual(expectedOrder([b, e].map((id) => ({ id, date: (byId.get(id) as Row).issueDate }))));
  expect(await idsOf({ search: 'Müller 120' })).toEqual([]);
  expect(await idsOf({ search: '1.200,00' })).toEqual([c]);
  // "1.234" could mean 1234 or 1,234: no amount, text only (the line "Projekt 1.234")
  expect(await idsOf({ search: '1.234' })).toEqual([b]);
  expect(await idsOf({ search: '1.234 Huber' })).toEqual([b]);
  expect(await idsOf({ search: 'Fotoshooting 49,90' })).toEqual([a]);

  // a cancellation document carries negated totals; the amount filter compares without sign
  await run('invoice.cancel', { id: d });
  const cancellation = (await listed({ type: 'cancellation' }))[0] as Row;
  expect(Math.abs(cancellation.totals.gross)).toBe(60_00);
  expect(await idsOf({ type: 'cancellation', amountFrom: 60_00, amountTo: 60_00 })).toEqual([cancellation.id]);
  expect(await idsOf({ type: 'cancellation', amountFrom: 60_01 })).toEqual([]);
  expect(await idsOf({ type: 'cancellation', search: '60,00' })).toEqual([cancellation.id]);

  // estimates: the same order and paging, the amount range and the amount word
  const estimate = async (contactId: string, issueDate: string, net: number) =>
    (await run('estimate.draft.create', { contactId, issueDate, lines: [{ description: 'Angebot Fotoshooting', quantity: '1', unit: 'day', unitPrice: net }] }))['id'] as string;
  const e1 = await estimate(mueller, '2026-05-10', 41_58); // 49,90
  const e2 = await estimate(huber, '2026-05-10', 100_00);
  const e3 = await estimate(mueller, '2026-03-01', 100_00);
  const listedEstimates = async (input: Record<string, unknown> = {}) => ((await run('estimate.list', { limit: 200, ...input }))['documents'] as Row[]).map((row) => row.id);
  const estimateOrder = [...expectedOrder([e1, e2].map((id) => ({ id, date: '2026-05-10' }))), e3];
  expect(await listedEstimates()).toEqual(estimateOrder);
  const estimatePages: string[] = [];
  let after: string | null = null;
  for (let guard = 0; guard < 10; guard += 1) {
    const page: Out = await run('estimate.list', { limit: 1, ...(after === null ? {} : { afterId: after }) });
    estimatePages.push(...(page['documents'] as Row[]).map((row) => row.id));
    after = page['nextAfterId'] as string | null;
    if (after === null) break;
  }
  expect(estimatePages).toEqual(estimateOrder);
  expect(await listedEstimates({ amountTo: 49_90 })).toEqual([e1]);
  expect(await listedEstimates({ amountFrom: 100_00, amountTo: 120_00 })).toEqual(expectedOrder([e2, e3].map((id) => ({ id, date: id === e2 ? '2026-05-10' : '2026-03-01' }))));
  expect(await listedEstimates({ search: 'Müller 49,90' })).toEqual([e1]);
  expect(await listedEstimates({ search: 'Müller 120,00' })).toEqual([e3]);
  expect(await listedEstimates({ from: '2026-05-01', to: '2026-05-31', amountFrom: 100_00 })).toEqual([e2]);
}
