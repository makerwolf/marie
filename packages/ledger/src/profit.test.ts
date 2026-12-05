import { describe, expect, it } from 'vitest';
import { InMemoryLedgerRepository, InMemoryTaxProfileRepository } from './memory.js';
import { profitOfRange } from './profit.js';
import type { EntrySourceType, ProfitVatTreatment } from './repository.js';

async function setup(treatments: readonly { from: string; treatment: ProfitVatTreatment }[]) {
  const ledger = new InMemoryLedgerRepository();
  const profiles = new InMemoryTaxProfileRepository();
  for (const [index, entry] of treatments.entries()) {
    const previous = treatments[index - 1];
    void previous;
    const open = (await profiles.list()).at(-1);
    if (open !== undefined) await profiles.close(open.id, entry.from);
    await profiles.insert({
      validFrom: entry.from,
      vatScheme: 'XX:standard',
      vatBasis: 'cash',
      vatFilingFrequency: 'monthly',
      profitMethod: 'cash_basis',
      profitVatTreatment: entry.treatment,
      flatRateScheme: null,
    });
  }
  const account = async (key: string, kind: 'asset' | 'income' | 'expense' | 'liability' | 'equity', systemRole?: string) =>
    (await ledger.createAccount({ key, name: key, kind, ...(systemRole !== undefined && { systemRole }) })).id;
  const ids = {
    bank: await account('bank', 'asset'),
    sales: await account('sales', 'income'),
    cost: await account('cost', 'expense'),
    surcharge: await account('surcharge', 'expense'),
    vatPayable: await account('vat_payable', 'liability', 'vat_payable'),
    vatInput: await account('vat_input', 'asset', 'vat_input'),
    private: await account('private', 'equity', 'private'),
  };
  const post = async (entryDate: string, lines: readonly (readonly [string, number])[], sourceType: EntrySourceType = 'manual') => {
    const draft = await ledger.createDraft({
      entryDate,
      description: 'x',
      sourceType,
      lines: lines.map(([accountId, amount]) => ({ accountId, amount, currency: 'EUR' })),
    });
    await ledger.postEntry(draft.id);
  };
  const profit = (from: string, to: string) => profitOfRange(ledger, profiles, { from, to }, 'EUR');
  return { ids, post, profit };
}

describe('profit by the VAT treatment of the tax profile', () => {
  it('net: a VAT payment and a VAT credit leave the profit unchanged, a surcharge on an expense account lowers it', async () => {
    const s = await setup([{ from: '2026-01-01', treatment: 'net' }]);
    const { ids, post } = s;
    await post('2026-02-01', [[ids.bank, 120_00], [ids.sales, -100_00], [ids.vatPayable, -20_00]]);
    expect((await s.profit('2026-01-01', '2026-12-31')).result).toBe(100_00);
    await post('2026-03-15', [[ids.vatPayable, 20_00], [ids.bank, -20_00]]);
    expect((await s.profit('2026-01-01', '2026-12-31')).result).toBe(100_00);
    await post('2026-04-15', [[ids.bank, 5_00], [ids.vatPayable, -5_00]]);
    expect((await s.profit('2026-01-01', '2026-12-31')).result).toBe(100_00);
    await post('2026-05-15', [[ids.surcharge, 3_00], [ids.bank, -3_00]]);
    const profit = await s.profit('2026-01-01', '2026-12-31');
    expect(profit.result).toBe(97_00);
    expect(profit.profitVatTreatment).toBe('net');
  });

  it('gross: a paid invoice counts gross, a VAT payment lowers and a credit raises the profit', async () => {
    const s = await setup([{ from: '2026-01-01', treatment: 'gross' }]);
    const { ids, post } = s;
    await post('2026-02-01', [[ids.bank, 120_00], [ids.sales, -100_00], [ids.vatPayable, -20_00]]);
    const paid = await s.profit('2026-01-01', '2026-12-31');
    expect(paid.result).toBe(120_00);
    expect(paid.profitVatTreatment).toBe('gross');
    await post('2026-03-15', [[ids.vatPayable, 20_00], [ids.bank, -20_00]]);
    expect((await s.profit('2026-01-01', '2026-12-31')).result).toBe(100_00);
    await post('2026-04-15', [[ids.bank, 5_00], [ids.vatPayable, -5_00]]);
    expect((await s.profit('2026-01-01', '2026-12-31')).result).toBe(105_00);
    // Input tax paid with an expense counts as an expense.
    await post('2026-05-01', [[ids.cost, 50_00], [ids.vatInput, 10_00], [ids.bank, -60_00]]);
    expect((await s.profit('2026-01-01', '2026-12-31')).result).toBe(45_00);
  });

  it('gross: reverse charge nets to zero and carry-over opening entries do not count', async () => {
    const s = await setup([{ from: '2026-01-01', treatment: 'gross' }]);
    const { ids, post } = s;
    await post('2026-02-01', [[ids.cost, 100_00], [ids.vatInput, 20_00], [ids.vatPayable, -20_00], [ids.bank, -100_00]]);
    expect((await s.profit('2026-01-01', '2026-12-31')).result).toBe(-100_00);
    await post('2026-01-01', [[ids.vatPayable, -700_00], [ids.bank, 700_00]], 'opening');
    expect((await s.profit('2026-01-01', '2026-12-31')).result).toBe(-100_00);
  });

  it('a private line changes the profit under neither method', async () => {
    for (const treatment of ['net', 'gross'] as const) {
      const s = await setup([{ from: '2026-01-01', treatment }]);
      await s.post('2026-06-01', [[s.ids.private, 400_00], [s.ids.bank, -400_00]]);
      expect((await s.profit('2026-01-01', '2026-12-31')).result).toBe(0);
    }
  });

  it('applies the treatment of the period valid on each entry date', async () => {
    const s = await setup([
      { from: '2025-01-01', treatment: 'net' },
      { from: '2026-01-01', treatment: 'gross' },
    ]);
    const { ids, post } = s;
    await post('2025-06-01', [[ids.bank, 120_00], [ids.sales, -100_00], [ids.vatPayable, -20_00]]);
    await post('2026-06-01', [[ids.bank, 120_00], [ids.sales, -100_00], [ids.vatPayable, -20_00]]);
    expect((await s.profit('2025-01-01', '2025-12-31')).result).toBe(100_00);
    expect((await s.profit('2026-01-01', '2026-12-31')).result).toBe(120_00);
    // A range over both years: the earlier year stays net.
    const both = await s.profit('2025-01-01', '2026-12-31');
    expect(both.result).toBe(220_00);
    expect(both.profitVatTreatment).toBe('gross');
  });
});
