/** A number of the advisor's chart whose name is like that of an account of MARIE (ADR-0080). Only a proposal: nothing is stored until a person takes it. */
import type { AdvisorChartAccount } from '@marie/core';

const LEAVE_OUT = new Set(['und', 'fur', 'fuer', 'von', 'aus', 'der', 'die', 'das', 'des', 'den', 'mit', 'ohne', 'sonstige', 'sonstiger', 'kosten', 'aufwand', 'and', 'the', 'other', 'costs']);

function wordsOf(name: string): Set<string> {
  const folded = name.replace(/ß/gu, 'ss').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return new Set(folded.split(/[^a-z0-9]+/u).filter((word) => word.length >= 3 && !/^\d+$/u.test(word) && !LEAVE_OUT.has(word)));
}

/** Two words are alike when they are the same, or one starts with the other (from five letters on). */
const alike = (a: string, b: string): boolean => a === b || (Math.min(a.length, b.length) >= 5 && (a.startsWith(b) || b.startsWith(a)));

export function proposeNumber(name: string, chart: readonly AdvisorChartAccount[]): number | null {
  const own = wordsOf(name);
  if (own.size === 0) return null;
  let best: { score: number; number: number } | undefined;
  let tied = false;
  for (const account of chart) {
    const other = wordsOf(account.name);
    if (other.size === 0) continue;
    const shared = [...own].filter((word) => [...other].some((candidate) => alike(word, candidate))).length;
    const score = shared / Math.max(own.size, other.size);
    if (score < 0.5) continue;
    if (best === undefined || score > best.score) [best, tied] = [{ score, number: account.number }, false];
    else if (score === best.score) tied = true;
  }
  // Two equally good ones: the person has to say which.
  return best === undefined || tied ? null : best.number;
}
