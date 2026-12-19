/**
 * Dates: only beside their own label, and every such place agrees. The only date of a document without
 * any label counts as the issue date, marked as unconfirmed.
 */
import { dateSpans } from '../ollama-vision/spans.js';
import type { LabelId } from '../ollama-vision/labels.js';
import type { Governing, TextContext } from './context.js';
import { onlyOne, RULE_CONFIDENCE, scored, type Fields } from './util.js';

interface PlacedDate {
  readonly iso: string;
  readonly labels: readonly Governing[];
  /** Dates joined by "-" or "bis" ("01.02.2026 - 28.02.2026") share one group: a period. */
  readonly group: string;
}

/** Between two dates of one period: a dash or a word, nothing else. */
const RANGE_JOINER = /^\s*(?:-|–|—|bis|to|until|till)\s*$/i;

function placedDates(ctx: TextContext): PlacedDate[] {
  const out: PlacedDate[] = [];
  ctx.lines.forEach((line, index) => {
    let previous: { end: number; labels: readonly Governing[]; group: string } | undefined;
    for (const span of dateSpans(line.text)) {
      const joined = previous !== undefined && RANGE_JOINER.test(line.text.slice(previous.end, span.start));
      const labels = joined && previous !== undefined ? previous.labels : ctx.governingDetail(index, span);
      const group = joined && previous !== undefined ? previous.group : `${index}:${span.start}`;
      out.push({ iso: span.iso, labels, group });
      previous = { end: span.end, labels, group };
    }
  });
  return out;
}

const has = (date: PlacedDate, label: LabelId): boolean => date.labels.some((l) => l.id === label);

/** Labels that name no document ("Datum", "Date"): a date beside one of them is less sure than one beside "Rechnungsdatum". */
const BARE_ISSUE_LABELS = new Set(['datum', 'date', 'issued']);
const isBare = (date: PlacedDate): boolean => date.labels.filter((l) => l.id === 'issueDate').every((l) => BARE_ISSUE_LABELS.has(l.text));

/** The ISO dates beside a label, or undefined when there are none or they differ. */
function labelled(dates: readonly PlacedDate[], label: LabelId): string | undefined {
  return onlyOne(dates.filter((d) => has(d, label)).map((d) => d.iso));
}

/** `parking`: a parking ticket prints its date under anything ("bezahlt: 2,00 EUR"), so the only date counts whatever label stands near it. */
export function readDates(ctx: TextContext, fields: Fields, parking = false): void {
  const dates = placedDates(ctx);

  // specific before generic: a label that names the document wins over a bare "Datum"; two different specific dates are none
  const issueDates = dates.filter((d) => has(d, 'issueDate'));
  const specific = issueDates.filter((d) => !isBare(d));
  if (specific.length > 0) {
    const issue = onlyOne(specific.map((d) => d.iso));
    if (issue !== undefined) fields.issueDate = scored(issue, RULE_CONFIDENCE.labelled);
  } else if (issueDates.length > 0) {
    const issue = onlyOne(issueDates.map((d) => d.iso));
    if (issue !== undefined) fields.issueDate = scored(issue, RULE_CONFIDENCE.bareLabel);
  } else {
    // no label for the issue date anywhere: the only date of the whole document, with no label of any kind
    const only = parking || dates.every((d) => d.labels.length === 0) ? onlyOne(dates.map((d) => d.iso)) : undefined;
    if (only !== undefined) fields.issueDate = scored(only, RULE_CONFIDENCE.unlabelledDate);
  }

  const due = labelled(dates, 'dueDate');
  if (due !== undefined) fields.dueDate = scored(due, RULE_CONFIDENCE.labelled);

  if (typeof fields.issueDate?.value === 'string' && typeof fields.dueDate?.value === 'string' && fields.dueDate.value < fields.issueDate.value) {
    for (const field of [fields.issueDate, fields.dueDate]) {
      field.confidence = Math.min(field.confidence ?? 1, RULE_CONFIDENCE.dateOrderBroken);
      field.reasons = [...(field.reasons ?? []), 'date_order_broken'];
    }
  }

  // the service period: each group of dates beside the label is one period; all periods must be the same
  const periods = new Map<string, string[]>();
  for (const d of dates) if (has(d, 'serviceDate')) periods.set(d.group, [...(periods.get(d.group) ?? []), d.iso]);
  const distinct = new Set([...periods.values()].map((isos) => `${[...isos].sort()[0]}|${[...isos].sort().at(-1)}`));
  const period = onlyOne(distinct);
  if (period !== undefined) {
    const [from, to] = period.split('|') as [string, string];
    fields.serviceDate = scored({ from, to }, RULE_CONFIDENCE.labelled);
  }
}
