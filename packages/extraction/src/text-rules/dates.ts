/**
 * Dates: only beside their own label, and every such place agrees. The only date of a document without
 * any label counts as the issue date, marked as unconfirmed.
 */
import { dateSpans } from '../ollama-vision/spans.js';
import type { LabelId } from '../ollama-vision/labels.js';
import type { TextContext } from './context.js';
import { onlyOne, RULE_CONFIDENCE, scored, type Fields } from './util.js';

interface PlacedDate {
  readonly iso: string;
  readonly labels: readonly LabelId[];
  /** Dates joined by "-" or "bis" ("01.02.2026 - 28.02.2026") share one group: a period. */
  readonly group: string;
}

/** Between two dates of one period: a dash or a word, nothing else. */
const RANGE_JOINER = /^\s*(?:-|–|—|bis|to|until|till)\s*$/i;

function placedDates(ctx: TextContext): PlacedDate[] {
  const out: PlacedDate[] = [];
  ctx.lines.forEach((line, index) => {
    let previous: { end: number; labels: readonly LabelId[]; group: string } | undefined;
    for (const span of dateSpans(line.text)) {
      const joined = previous !== undefined && RANGE_JOINER.test(line.text.slice(previous.end, span.start));
      const labels = joined && previous !== undefined ? previous.labels : ctx.governing(index, span);
      const group = joined && previous !== undefined ? previous.group : `${index}:${span.start}`;
      out.push({ iso: span.iso, labels, group });
      previous = { end: span.end, labels, group };
    }
  });
  return out;
}

/** The ISO dates beside a label, or undefined when there are none or they differ. */
function labelled(dates: readonly PlacedDate[], label: LabelId): string | undefined {
  return onlyOne(dates.filter((d) => d.labels.includes(label)).map((d) => d.iso));
}

export function readDates(ctx: TextContext, fields: Fields): void {
  const dates = placedDates(ctx);

  const issue = labelled(dates, 'issueDate');
  if (issue !== undefined) fields.issueDate = scored(issue, RULE_CONFIDENCE.labelled);
  else if (!dates.some((d) => d.labels.includes('issueDate'))) {
    // no label for the issue date anywhere: the only date of the whole document, with no label of any kind
    const only = dates.every((d) => d.labels.length === 0) ? onlyOne(dates.map((d) => d.iso)) : undefined;
    if (only !== undefined) fields.issueDate = scored(only, RULE_CONFIDENCE.unlabelledDate);
  }

  const due = labelled(dates, 'dueDate');
  if (due !== undefined) fields.dueDate = scored(due, RULE_CONFIDENCE.labelled);

  // the service period: each group of dates beside the label is one period; all periods must be the same
  const periods = new Map<string, string[]>();
  for (const d of dates) if (d.labels.includes('serviceDate')) periods.set(d.group, [...(periods.get(d.group) ?? []), d.iso]);
  const distinct = new Set([...periods.values()].map((isos) => `${[...isos].sort()[0]}|${[...isos].sort().at(-1)}`));
  const period = onlyOne(distinct);
  if (period !== undefined) {
    const [from, to] = period.split('|') as [string, string];
    fields.serviceDate = scored({ from, to }, RULE_CONFIDENCE.labelled);
  }
}
