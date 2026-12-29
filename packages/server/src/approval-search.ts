/**
 * The search over "Freigaben" (open and decided). It reads what a card shows: the title in the person's language, the agent, the words of
 * the agent and of who declined, the preview and the input, and for a booking its accounts, documents and bank movements. A pending action
 * stores ids only, so names of documents are looked up at each search; a discarded draft is found by its preview alone.
 */
import { AGENT_GRANT_STORE, searchAmountOf, type CommandContext, type PendingAction, type UnitScope } from '@marie/core';
import { LEDGER_STORE } from '@marie/ledger';

export interface ApprovalSearch {
  readonly text: string;
  /** The titles of the commands as the person reads them, by command; `draft` for a draft nobody asked to post. The server has none of its own. */
  readonly titles: Readonly<Record<string, string>>;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T|$)/u;
/** Codes the card shows in other words or not at all: a hit in them would look like none. */
const CODES = new Set(['status', 'kind', 'type', 'sourceType', 'currency', 'originalCurrency', 'baseCurrency', 'language', 'formKey', 'taxCode', 'taxCodeKey']);
/** Numbers that are read as they are; every other one is taken for an amount in minor units. */
const PLAIN_NUMBERS = new Set(['year', 'sequenceNo']);
const NO_AMOUNT = /(Bp|position|quantity|version|revision|month|existing|count)$/iu;

/** Case and accents do not count, as in the searches of the database (`unaccent`, `ILIKE`). */
const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/gu, 'ss');

interface Found {
  readonly texts: string[];
  readonly amounts: Set<number>;
}

function collect(value: unknown, key: string, found: Found): void {
  if (typeof value === 'string') {
    if (!CODES.has(key) && !UUID.test(value) && !ISO_DATE.test(value)) found.texts.push(value);
  } else if (typeof value === 'number') {
    if (PLAIN_NUMBERS.has(key)) found.texts.push(String(value));
    else if (!NO_AMOUNT.test(key)) found.amounts.add(Math.abs(value));
  } else if (Array.isArray(value)) {
    for (const item of value) collect(item, key, found);
  } else if (typeof value === 'object' && value !== null) {
    for (const [name, item] of Object.entries(value)) collect(item, name, found);
  }
}

const recordOf = (value: unknown): Readonly<Record<string, unknown>> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

/** The entry an action posts or reverses, with what its debit lines add up to. */
function entryOf(action: PendingAction): { readonly id: string; readonly total: number } | undefined {
  if (action.command !== 'journal.post' && action.command !== 'journal.reverse') return undefined;
  const id = recordOf(action.input)['id'];
  if (typeof id !== 'string' || !UUID.test(id)) return undefined;
  const preview = recordOf(action.preview);
  const lines = recordOf(preview['wouldPost'] ?? preview['wouldReverse'])['lines'];
  const debits = (Array.isArray(lines) ? lines : []).map((line) => recordOf(line)['amount']).filter((amount): amount is number => typeof amount === 'number' && amount > 0);
  return { id, total: debits.reduce((sum, amount) => sum + amount, 0) };
}

/** The actions in which every word of the search occurs; a word that reads as an amount also matches an amount, without its sign. The order stays. */
export async function searchApprovals<T extends PendingAction>(scope: UnitScope, context: CommandContext, actions: readonly T[], search: ApprovalSearch): Promise<readonly T[]> {
  const words = search.text.split(/\s+/u).filter((word) => word !== '').map((word) => ({ text: fold(word), amount: searchAmountOf(word) }));
  if (words.length === 0 || actions.length === 0) return actions;
  const scopes = context.actor.scopes;
  const grants = await scope.tx.get(AGENT_GRANT_STORE).list({ userId: context.actor.id, includeRevoked: true, now: context.now });
  const agents = new Map(grants.map((grant) => [grant.id, grant.clientName]));
  const entries = new Map(actions.flatMap((action) => {
    const entry = entryOf(action);
    return entry === undefined ? [] : [[action.id, entry] as const];
  }));
  const details = scopes.has('ledger:read')
    ? await scope.tx.get(LEDGER_STORE).searchTextOf([...new Set([...entries.values()].map((entry) => entry.id))], { receipts: scopes.has('receipts:read'), invoices: scopes.has('invoices:read'), bank: scopes.has('bank:read') })
    : undefined;
  return actions.filter((action) => {
    const found: Found = { texts: [search.titles[action.origin === 'draft' ? 'draft' : action.command] ?? action.command], amounts: new Set() };
    found.texts.push(action.requestedBy.program ?? agents.get(action.requestedBy.grantId ?? '') ?? '', action.requestedBy.model ?? '', action.reason ?? '', action.declineNote ?? '');
    collect(action.input, '', found);
    collect(action.preview, '', found);
    const entry = entries.get(action.id);
    if (entry !== undefined) {
      found.amounts.add(entry.total);
      const more = details?.get(entry.id);
      found.texts.push(more?.text ?? '');
      for (const amount of more?.amounts ?? []) found.amounts.add(amount);
    }
    const text = fold(found.texts.join('\n'));
    return words.every((word) => text.includes(word.text) || (word.amount !== undefined && found.amounts.has(word.amount)));
  });
}
