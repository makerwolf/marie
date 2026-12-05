import { describe, expect, it } from 'vitest';
import { austria } from './index.js';
import { KNOWLEDGE_UNTIL } from './knowledge.js';

describe('the end of the knowledge range', () => {
  it('is one value for the module metadata and the last day it answers for', () => {
    expect(austria.meta.knowledgeUntil).toBe(KNOWLEDGE_UNTIL);
    expect(() => austria.tax.codes(KNOWLEDGE_UNTIL)).not.toThrow();
  });

  // Early warning: this test fails on the real clock from 1 October of the year the knowledge range ends in, so that the
  // range (knowledge.ts, form versions, tests) is extended before the year turns and invoices and returns are refused.
  it('EARLY WARNING: the knowledge range must be extended before year end (fails from 1 October of its last year)', () => {
    const warnFrom = `${KNOWLEDGE_UNTIL.slice(0, 4)}-10-01`;
    const today = new Date().toISOString().slice(0, 10);
    expect(today < warnFrom, `Today is ${today}: extend the knowledge range of the Austrian module (now until ${KNOWLEDGE_UNTIL}) before the end of the year.`).toBe(true);
  });
});
