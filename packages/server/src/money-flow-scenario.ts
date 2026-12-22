/** One year of money for the tests of `overview.money_flow`: the same bookings run on the in-memory stores and on PostgreSQL. Test support, not used by the server. */
type Run = (name: string, input: unknown) => Promise<Record<string, any>>;

export async function bookMoneyScenario(run: Run): Promise<{ bank: string; cash: string; second: string }> {
  const main = (await run('bank_account.create', { name: 'Girokonto', startDate: '2025-01-01' }))['bankAccount'] as { ledgerAccountId: string };
  const second = (await run('bank_account.create', { name: 'Sparkonto', startDate: '2025-01-01' }))['bankAccount'] as { id: string; ledgerAccountId: string };
  const accounts = (await run('account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; kind: string; systemRole: string | null }>;
  const role = (name: string): string => (accounts.find((account) => account.systemRole === name) as { id: string }).id;
  const kind = (name: string): string => (accounts.find((account) => account.kind === name && account.systemRole === null) as { id: string }).id;
  const [bank, cash, income, expense, owner] = [main.ledgerAccountId, role('cash'), kind('income'), kind('expense'), role('private')];
  const draft = async (entryDate: string, lines: ReadonlyArray<readonly [string, number]>): Promise<string> =>
    (await run('journal.draft.create', { entryDate, description: 'Buchung', lines: lines.map(([accountId, amount]) => ({ accountId, amount, currency: 'EUR' })) }))['id'] as string;
  const post = async (entryDate: string, lines: ReadonlyArray<readonly [string, number]>): Promise<string> => {
    const id = await draft(entryDate, lines);
    await run('journal.post', { id });
    return id;
  };

  // The year before: only February, and one booking after the day the comparison ends.
  await post('2025-02-28', [[bank, 400_00], [income, -400_00]]);
  await post('2025-11-01', [[bank, 999_00], [income, -999_00]]);
  // What the account held at the start is no income.
  const opening = await run('journal.draft.create', { entryDate: '2026-01-01', description: 'Eröffnung', sourceType: 'opening', sourceId: second.id, lines: [{ accountId: second.ledgerAccountId, amount: 5000_00, currency: 'EUR' }, { accountId: role('opening_balance'), amount: -5000_00, currency: 'EUR' }] });
  await run('journal.post', { id: opening['id'] });
  // Income, an expense, a cash sale.
  await post('2026-01-10', [[bank, 1000_00], [income, -1000_00]]);
  await post('2026-01-10', [[bank, -300_00], [expense, 300_00]]);
  await post('2026-03-02', [[cash, 50_00], [income, -50_00]]);
  // A transfer between two own accounts.
  await post('2026-03-03', [[second.ledgerAccountId, 200_00], [bank, -200_00]]);
  // A withdrawal, a bill with a private part, a bill the owner paid privately (no money of the business moved).
  await post('2026-03-04', [[bank, -500_00], [owner, 500_00]]);
  await post('2026-03-05', [[bank, -100_00], [expense, 80_00], [owner, 20_00]]);
  await post('2026-03-06', [[owner, -70_00], [expense, 70_00]]);
  // Posted by mistake and taken back: nothing is left on either side. A draft counts for nothing.
  await run('journal.reverse', { id: await post('2026-04-01', [[bank, -60_00], [expense, 60_00]]) });
  await draft('2026-04-02', [[bank, -11_00], [expense, 11_00]]);
  return { bank, cash, second: second.ledgerAccountId };
}
