/**
 * The parts of the export as items (ADR-0036, decision 8): what is taken over, what leaves a part out and why, and what a report says.
 */
import { describe, expect, it } from 'vitest';
import { planItems } from './items.js';
import { buildPlan } from './plan.js';
import { buildReport, formatReport } from './report.js';
import { Problems } from './reasons.js';
import { FIXTURE_SECRETS, fileChecksOf, syntheticExport, toExportData, type ExportBuilder } from './testing.js';

const planOf = (extend: (builder: ExportBuilder) => void) => {
  const exported = syntheticExport((b) => {
    b.unit(1, 'C62').unit(2, 'HUR');
    extend(b);
  });
  return buildPlan(toExportData(exported), fileChecksOf(exported), { cutover: '2026-01-01', closedThroughYear: 2025, today: '2026-11-26' });
};
const count = (plan: ReturnType<typeof planOf>, reason: string): number => plan.problems.filter((problem) => problem.reason === reason && problem.kind === 'item').reduce((sum, problem) => sum + problem.count, 0);

describe('parts as items', () => {
  it('takes over number, name, text, unit, net price and status', () => {
    const plan = planOf((b) => {
      b.part({ id: 1, number: 'A-1', name: 'Zork Beratung', text: 'Eine Zeile\n\nZweite  Zeile', unit: 2, price: 12345 });
      b.part({ id: 2, number: null, status: '50', price: 100, unit: 1 });
    });
    expect(plan.items).toEqual([
      expect.objectContaining({ sourceId: '1', number: 'A-1', name: 'Zork Beratung', description: { blocks: [{ type: 'paragraph', runs: [{ text: 'Eine Zeile' }] }, { type: 'paragraph', runs: [{ text: 'Zweite Zeile' }] }] }, unit: 'hour', unitPriceNet: 12345, archived: false }),
      expect.objectContaining({ sourceId: '2', number: null, unit: 'piece', unitPriceNet: 100, archived: true }),
    ]);
    expect(plan.items.every((item) => /^[0-9a-f]{64}$/.test(item.fingerprint))).toBe(true);
    expect(count(plan, 'item_unit_assumed')).toBe(0);
  });

  it('translates the HTML of the text and counts the items that lost formatting', () => {
    const plan = planOf((b) => {
      b.part({ id: 1, text: '<p>Mit <i>Stil</i></p>', price: 100 });
      b.part({ id: 2, text: '<p>Mit <a href="https://example.org">Link</a></p>', price: 100 });
      b.part({ id: 3, text: '<script>alert(1)</script>Text', price: 100 });
    });
    expect(plan.items[0]?.description).toEqual({ blocks: [{ type: 'paragraph', runs: [{ text: 'Mit ' }, { text: 'Stil', italic: true }] }] });
    expect(JSON.stringify(plan.items)).not.toMatch(/href|alert|<p>/);
    expect(count(plan, 'position_text_formatting_dropped')).toBe(1);
  });

  it('takes the price when there is no net price, and zero when there is neither', () => {
    const plan = planOf((b) => {
      b.part({ id: 1, price: null, priceGross: 2400 });
      b.part({ id: 2, price: null });
    });
    expect(plan.items.map((item) => item.unitPriceNet)).toEqual([2400, 0]);
  });

  it('assumes the unit piece for an unknown or missing unit and says so', () => {
    const plan = planOf((b) => {
      b.part({ id: 1, unit: 99 });
      b.part({ id: 2 });
    });
    expect(plan.items.map((item) => item.unit)).toEqual(['piece', 'piece']);
    expect(count(plan, 'item_unit_assumed')).toBe(2);
  });

  it('knows areas and weights by their code, and keeps the name of a unit it does not know', () => {
    const plan = planOf((b) => {
      b.unit(3, 'MTK').unit(4, 'KGM').unit(5, 'PF', 'Palette').unit(6, null, 'Nacht').unit(7, 'XX', 'Ein viel zu langer Name');
      for (const id of [3, 4, 5, 6, 7]) b.part({ id, unit: id });
    });
    expect(plan.items.map((item) => [item.unit, item.unitName])).toEqual([['m2', undefined], ['kg', undefined], ['own', 'Palette'], ['own', 'Nacht'], ['piece', undefined]]);
    expect(count(plan, 'item_unit_assumed')).toBe(1);
  });

  it('keeps the first of equal numbers and drops the others, with a note', () => {
    const plan = planOf((b) => {
      b.part({ id: 3, number: 'DUP' });
      b.part({ id: 1, number: 'DUP' });
      b.part({ id: 2, number: 'DUP' });
    });
    expect(plan.items.map((item) => [item.sourceId, item.number])).toEqual([['1', 'DUP'], ['2', null], ['3', null]]);
    expect(count(plan, 'item_number_duplicate')).toBe(2);
  });

  it('leaves out a part without a name or with an invalid price, with a reason each', () => {
    const plan = planOf((b) => {
      b.part({ id: 1, name: null });
      b.part({ id: 2, price: '12.345' });
      b.part({ id: 3, price: '-5.00' });
      b.part({ id: 4, price: '1,5' });
      b.part({ id: 5 });
    });
    expect(plan.items.map((item) => item.sourceId)).toEqual(['5']);
    expect(count(plan, 'item_name_missing')).toBe(1);
    expect(count(plan, 'item_price_invalid')).toBe(3);
  });

  it('counts the parts with stock keeping, also those that are left out', () => {
    const plan = planOf((b) => {
      b.part({ id: 1, stock: true });
      b.part({ id: 2, stock: true, name: null });
      b.part({ id: 3 });
    });
    expect(plan.partsWithStock).toBe(2);
    expect(plan.items).toHaveLength(2);
    expect(count(plan, 'item_stock_not_taken_over')).toBe(2);
  });

  it('merges a part listed twice and drops two different rows with one id', () => {
    const problems = new Problems();
    const row = { id: '1', name: 'Zork', priceNet: '1.00' };
    const plan = planItems({ parts: [row, { ...row }, { id: '2', name: 'A' }, { id: '2', name: 'B' }, 'junk'], units: [] }, problems);
    expect(plan.items.map((item) => item.sourceId)).toEqual(['1']);
    expect(problems.count('row_duplicate_merged', 'item')).toBe(1);
    expect(problems.count('row_conflicting_duplicate', 'item')).toBe(2);
    expect(problems.count('row_unreadable', 'item')).toBe(1);
  });

  it('is in the report as counts, never as names', () => {
    const plan = planOf((b) => {
      b.part({ id: 1, name: 'Zork Geheim Artikel', number: 'ZORK-GEHEIM', stock: true });
      b.part({ id: 2 });
    });
    const report = buildReport(plan, 'dry_run');
    expect(report.planned.items).toBe(2);
    expect(report.planned.partsWithStock).toBe(1);
    const text = formatReport(report);
    expect(text).toContain('items: 2 (planned, nothing is written); parts with stock keeping: 1');
    const everything = JSON.stringify(report) + text;
    for (const secret of [...FIXTURE_SECRETS, 'Zork Geheim Artikel', 'ZORK-GEHEIM']) expect(everything).not.toContain(secret);
  });
});
