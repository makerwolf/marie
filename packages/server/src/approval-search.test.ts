import { AGENT_GRANT_STORE, StoreRegistryHandle, type Actor, type AgentGrantStore, type CommandContext, type PendingAction, type UnitScope } from '@marie/core';
import { LEDGER_STORE, type EntrySearchText, type LedgerRepository } from '@marie/ledger';
import { describe, expect, it } from 'vitest';
import { searchApprovals } from './approval-search.js';

const ENTRY = '0194f2a0-0000-7000-8000-000000000009';
const OTHER = '0194f2a0-0000-7000-8000-00000000000a';
const ALL = ['ledger:read', 'receipts:read', 'invoices:read', 'bank:read'];
const TITLES = { draft: 'Vorbereitete Buchung festschreiben', 'journal.post': 'Buchung festschreiben', 'journal.reverse': 'Buchung stornieren', 'invoice.cancel': 'Rechnung stornieren' };

const action = (id: string, command: string, input: unknown, preview: unknown, extra: Partial<PendingAction> = {}): PendingAction => ({
  id, organizationId: 'org-1', command, input, preview, requestedBy: { type: 'agent', id: 'client', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: new Set() },
  requestedAt: '2026-12-20T10:00:00.000Z', channel: 'mcp', status: 'pending', ...extra,
});
const lines = [
  { accountId: 'a', amount: 100_00, currency: 'EUR', position: 1, tax: { taxCode: 'AT:vat.standard', rateBp: 2000 } },
  { accountId: 'b', amount: 20_00, currency: 'EUR', position: 2 },
  { accountId: 'c', amount: -120_00, currency: 'EUR', position: 3 },
];
const ACTIONS = [
  action('post', 'journal.post', { id: ENTRY }, { wouldPost: { id: ENTRY, entryDate: '2026-12-19', status: 'draft', sourceType: 'manual', description: 'Büromaterial Dezember', lines } }, { reason: 'Passt zur Lieferung' }),
  action('draft', 'journal.post', { id: OTHER }, { wouldPost: { id: OTHER, entryDate: '2026-12-19', status: 'draft', sourceType: 'manual', description: 'Straßenmaut', lines: [] } }, { origin: 'draft', requestedBy: { type: 'agent', id: 'client', onBehalfOfUserId: 'u1', grantId: 'g2', scopes: new Set() } }),
  action('cancel', 'invoice.cancel', { id: OTHER, reason: 'Falscher Kunde' }, { wouldCancel: { originalNumber: '2026-0042' } }, { status: 'rejected', declineNote: 'Bitte zuerst nachfragen' }),
];

async function find(text: string, scopes = ALL): Promise<readonly string[]> {
  const ledger: Pick<LedgerRepository, 'searchTextOf'> = {
    searchTextOf: async (ids, include) => new Map<string, EntrySearchText>(ids.includes(ENTRY) ? [[ENTRY, { text: include.receipts ? 'Papier Huber\nER-17' : '', amounts: include.bank ? [119_50] : [] }]] : []),
  };
  const grants: Pick<AgentGrantStore, 'list'> = { list: async () => [{ id: 'g1', clientName: 'Claude Code' }, { id: 'g2', clientName: 'Nachtlauf' }] as never };
  const tx = new StoreRegistryHandle([[LEDGER_STORE, ledger], [AGENT_GRANT_STORE, grants]] as never);
  const user: Actor = { type: 'user', id: 'u1', scopes: new Set(scopes) };
  const context: CommandContext = { actor: user, channel: 'api', organizationId: 'org-1', now: new Date('2026-12-29T10:00:00Z') };
  return (await searchApprovals({ tx } as unknown as UnitScope, context, ACTIONS, { text, titles: TITLES })).map((found) => found.id);
}

describe('the search over approvals', () => {
  it.each([
    ['the title as the person reads it', 'stornieren', ['cancel']],
    ['the title of a draft nobody asked to post', 'vorbereitete', ['draft']],
    ['the agent', 'nachtlauf', ['draft']],
    ['the text of the entry without accents and case', 'BUROMATERIAL', ['post']],
    ['ß as ss', 'strassenmaut', ['draft']],
    ['the reason beside the request', 'lieferung', ['post']],
    ['the reason in the field of the command', 'falscher', ['cancel']],
    ['the word of the person who declined', 'nachfragen', ['cancel']],
    ['a number in the preview', '2026-0042', ['cancel']],
    ['the supplier and the number of the receipt', 'huber er-17', ['post']],
    ['the total of the entry', '120,00', ['post']],
    ['the amount of one line', '20', ['cancel', 'post']],
    ['the amount of the bank movement', '119,50', ['post']],
    ['every word, wherever it stands', 'claude huber dezember', ['post']],
    ['nothing when one word is missing', 'huber nachtlauf', []],
  ])('finds by %s', async (_what, text, expected) => {
    expect([...(await find(text))].sort()).toEqual([...expected].sort());
  });

  it('does not find by ids, codes and tax rates, which no card shows in these words', async () => {
    expect(await find('0194f2a0')).toEqual([]);
    expect(await find('manual')).toEqual([]);
    expect(await find('vat.standard')).toEqual([]);
  });

  it('keeps the order, and everything for a search of blanks', async () => {
    expect(await find('buchung')).toEqual(['post', 'draft']);
    expect(await find('  ')).toEqual(['post', 'draft', 'cancel']);
  });

  it('reads documents and movements only with the right to them', async () => {
    expect(await find('huber', ['ledger:read'])).toEqual([]);
    expect(await find('119,50', ['ledger:read', 'receipts:read'])).toEqual([]);
    expect(await find('huber', ['receipts:read'])).toEqual([]);
  });
});
