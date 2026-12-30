import { CALCULATION_KINDS } from '@marie/invoicing';
import { describe, expect, it } from 'vitest';
import { measuredResult } from './setting.js';

describe('what the benchmark says', () => {
  const of = (...send: Parameters<typeof measuredResult>[2][number][]) => measuredResult('ollama', 'jetelain/Qwen4-35B-A3B:q4', send);
  it('calls passed only what passed', () => {
    expect([of('item_names'), of('item_names', 'rules')]).toEqual(['passed', 'passed']);
    expect([of(), of('rules'), of('item_names', 'item_prices', 'rules', 'percentages')]).toEqual(['not_passed', 'not_passed', 'not_passed']);
    expect([of(...CALCULATION_KINDS), of('item_names', 'item_prices'), of('item_names', 'item_descriptions')]).toEqual(['not_measured', 'not_measured', 'not_measured']);
    expect([measuredResult('ollama', 'gemma4:12b', ['item_names']), measuredResult('openai_compatible', 'Qwen4-35B-A3B', ['item_names'])]).toEqual(['not_measured', 'not_measured']);
  });
});
