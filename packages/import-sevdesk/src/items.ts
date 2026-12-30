/**
 * The parts of the export as items of MARIE's catalogue (ADR-0036, decision 8): every part that MARIE can represent, whatever years are
 * open. Read from `parts.json` and the units of `undocumented_Unity.json` alone. Taken over: number, name, text as description, unit,
 * net price and the status (100 is active, anything else is archived). Not taken over: stock, category, purchase price, partner and customer
 * prices, image, tax rate and account (the item carries neither). The number of parts with stock keeping is counted, so the report can say
 * what is left behind. Nothing here is printed: a planned item holds names and prices of the account.
 */
import { createHash } from 'node:crypto';
import type { RichText } from '@marie/richtext';
import { cleanText, compareIds, flag, idOf, parseMinorUnits, scalarText } from './decimal.js';
import { clipText, lineTextsOf, multilineText, unitResolver, type OpenInvoiceUnit } from './open-invoices.js';
import type { Problems } from './reasons.js';

type Row = Record<string, unknown>;

/** A part of the export as MARIE's item takes it. */
export interface PlannedItem {
  /** The part id in the export. */
  readonly sourceId: string;
  /** The article number; `null` where the part has none or an earlier part of the export has the same one. */
  readonly number: string | null;
  readonly name: string;
  /** The formatted description (ADR-0054): the HTML of the part's text translated into MARIE's structure. */
  readonly description: RichText | null;
  readonly unit: OpenInvoiceUnit;
  /** The name of the unit `own`; absent with every other unit. */
  readonly unitName?: string;
  /** Net, minor units per unit. */
  readonly unitPriceNet: number;
  /** Status other than 100: the item is imported archived. */
  readonly archived: boolean;
  /** The part keeps a stock in the old system; the stock is not taken over. */
  readonly stockEnabled: boolean;
  /** A SHA-256 of the fields read from the source record. */
  readonly fingerprint: string;
}

export interface ItemPlan {
  readonly items: readonly PlannedItem[];
  /** How many parts of the export have stock keeping, planned or not. */
  readonly stockEnabled: number;
}

const asRow = (value: unknown): Row | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : null);

export function planItems(rows: { readonly parts: readonly unknown[]; readonly units: readonly unknown[] }, problems: Problems): ItemPlan {
  const groups = new Map<string, Row[]>();
  for (const raw of rows.parts) {
    const row = asRow(raw);
    const id = row === null ? null : idOf(row['id']);
    if (row === null || id === null) {
      problems.add('row_unreadable', 'item');
      continue;
    }
    groups.set(id, [...(groups.get(id) ?? []), row]);
  }
  const parts = new Map<string, Row>();
  for (const [id, group] of groups) {
    const first = group[0] as Row;
    const json = JSON.stringify(first);
    if (group.every((row) => JSON.stringify(row) === json)) {
      if (group.length > 1) problems.add('row_duplicate_merged', 'item', group.length - 1);
      parts.set(id, first);
    } else {
      problems.add('row_conflicting_duplicate', 'item', group.length);
    }
  }

  const unitOf = unitResolver(rows.units);
  const planned: PlannedItem[] = [];
  const numbers = new Set<string>();
  let stockEnabled = 0;
  for (const id of [...parts.keys()].sort(compareIds)) {
    const row = parts.get(id) as Row;
    const stock = flag(row['stockEnabled']);
    if (stock) stockEnabled += 1;
    const name = cleanText(row['name']);
    if (name === null) {
      problems.add('item_name_missing', 'item');
      continue;
    }
    // the net price, else the price; a value that is there and unreadable (or negative) leaves the part out, none at all is 0
    const priceText = scalarText(row['priceNet']) ?? scalarText(row['price']);
    const price = priceText === null ? 0 : parseMinorUnits(priceText);
    if (price === null || price < 0) {
      problems.add('item_price_invalid', 'item');
      continue;
    }
    const unit = unitOf(row);
    if (unit === null) problems.add('item_unit_assumed', 'item');
    const rawNumber = cleanText(row['partNumber']);
    let number = clipText(rawNumber, 50);
    if (number !== null) {
      if (numbers.has(number)) {
        problems.add('item_number_duplicate', 'item');
        number = null;
      } else numbers.add(number);
    }
    // the name is one line of at most 300 characters; what does not fit starts the description (ADR-0054)
    const texts = lineTextsOf(name, multilineText(row['text']), name);
    if (texts.truncated || [...(rawNumber ?? '')].length > 50) problems.add('field_truncated', 'item');
    if (texts.dropped.length > 0) problems.add('position_text_formatting_dropped', 'item');
    const fields = {
      number,
      name: texts.name,
      description: texts.description,
      ...(unit ?? { unit: 'piece' as const }),
      unitPriceNet: price,
      archived: scalarText(row['status']) !== '100',
    } as const;
    planned.push({
      sourceId: id,
      ...fields,
      stockEnabled: stock,
      fingerprint: createHash('sha256').update(JSON.stringify([id, fields, stock])).digest('hex'),
    });
  }
  if (stockEnabled > 0) problems.add('item_stock_not_taken_over', 'item', stockEnabled);
  return { items: planned, stockEnabled };
}
