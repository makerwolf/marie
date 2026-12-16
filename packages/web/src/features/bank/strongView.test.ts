import { describe, expect, it } from 'vitest';
import type { EntrySuggestion, Suggestion } from './bankModel';
import type { SettleProposal } from './settleModel';
import { strongView } from './strongView';

const suggestion = (id: string, extra: Record<string, unknown> = {}): Suggestion =>
  ({ kind: 'invoice', id, number: id, name: 'X', openAmount: 100, currency: 'EUR', date: null, step: 1, reasons: [], strong: false, ...extra }) as unknown as Suggestion;
const doc = (kind: 'invoice' | 'receipt', id: string) => ({ kind, id, number: id, name: 'X', openAmount: 100, date: null });
const proposal = (ids: Array<['invoice' | 'receipt', string]>, strong: boolean): SettleProposal =>
  ({ rule: 'numbers', documents: ids.map(([kind, id]) => doc(kind, id)), sum: 200, difference: 0, ambiguous: false, strong, reasons: [] }) as unknown as SettleProposal;

describe('strongView', () => {
  it('without a strong proposal the single strong suggestion has the card and leaves the list', () => {
    const view = strongView([suggestion('a', { strong: true }), suggestion('b')], [proposal([['invoice', 'x'], ['invoice', 'y']], false)], true, true);
    expect(view.single?.id).toBe('a');
    expect(view.group).toBeUndefined();
    expect(view.suggestions.map((item) => item.id)).toEqual(['b']);
    expect(view.proposals).toHaveLength(1);
    expect(view.hasStrong).toBe(true);
  });

  it('the group card beats the single card; the single document goes back into the list, the documents of the group leave it', () => {
    const group = proposal([['invoice', 'x'], ['receipt', 'y']], true);
    const view = strongView([suggestion('a', { strong: true }), suggestion('x'), suggestion('y', { kind: 'receipt' }), suggestion('y')], [group, proposal([['invoice', 'p'], ['invoice', 'q']], false)], true, true);
    expect(view.group).toBe(group);
    expect(view.single).toBeUndefined();
    // the receipt y is in the group, the invoice y (same id, other kind) is not
    expect(view.suggestions.map((item) => `${item.kind}:${item.id}`)).toEqual(['invoice:a', 'invoice:y']);
    expect(view.proposals.map((item) => item.strong)).toEqual([false]);
    expect(view.hasStrong).toBe(true);
  });

  it('the list can be empty when the group takes everything', () => {
    const view = strongView([suggestion('x', { strong: true })], [proposal([['invoice', 'x'], ['invoice', 'y']], true)], true, true);
    expect(view.suggestions).toEqual([]);
    expect(view.proposals).toEqual([]);
  });

  it('is not ready while a question that was asked is unanswered, or the suggestions are missing', () => {
    expect(strongView([suggestion('a')], undefined, true, false).ready).toBe(false);
    expect(strongView(undefined, [], true, true).ready).toBe(false);
    expect(strongView([suggestion('a')], undefined, false, false).ready).toBe(true);
    expect(strongView([suggestion('a')], undefined, true, true).ready).toBe(true);
  });

  it('has no strong card without strong answers', () => {
    const view = strongView([suggestion('a')], [proposal([['invoice', 'x'], ['invoice', 'y']], false)], true, true);
    expect(view.hasStrong).toBe(false);
  });

  describe('an entry booked already', () => {
    const entry = (step: number, days: number) => ({ entryId: 'e', step, strong: true, reasons: [{ code: 'date_distance', days }] }) as unknown as EntrySuggestion;
    const asked = (item: EntrySuggestion) => ({ list: [item], asked: true, done: true });
    const single = (step: number, days: number) => suggestion('a', { strong: true, step, reasons: [{ code: 'date_distance', days }] });

    it('has the card when it fits at least as well as the document', () => {
      expect(strongView([single(1, 2)], [], true, true, asked(entry(1, 20))).entry?.entryId).toBe('e');
      expect(strongView([single(4, 10)], [], true, true, asked(entry(4, 3))).entry?.entryId).toBe('e');
      expect(strongView([single(3, 3)], [], true, true, asked(entry(4, 3))).entry?.entryId).toBe('e');
    });

    it('does not hide a better document: last month\'s entry of a monthly payment stays in the list', () => {
      for (const view of [strongView([single(1, 2)], [], true, true, asked(entry(4, 30))), strongView([single(4, 2)], [], true, true, asked(entry(4, 30)))]) {
        expect(view.entry).toBeUndefined();
        expect(view.single?.id).toBe('a');
        expect(view.entries.map((item) => item.entryId)).toEqual(['e']);
      }
      const group = proposal([['receipt', 'x'], ['receipt', 'y']], true);
      const view = strongView([], [group], true, true, asked(entry(4, 1)));
      expect(view.group).toBe(group);
      expect(view.entries).toHaveLength(1);
    });
  });
});
