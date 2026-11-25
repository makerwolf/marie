/**
 * Pure part of the sevdesk import: turns exported voucher rows, voucher
 * positions and a list of exported files into benchmark truth. No file system,
 * no clock (today is passed in), so it can be tested with hand-made fixtures.
 *
 * What the export looks like (structure only, see docs/spikes/0007-bench-private-notes.md):
 *  - `voucherDate` is a timestamp with a UTC offset, almost always local
 *    midnight. The calendar date is the first ten characters, in the voucher's
 *    own local time. Converting to UTC would shift most dates back by one day.
 *  - Amounts are decimal strings. On a position, `sumNet`, `sumTax` and
 *    `sumGross` are always consistent (net + tax = gross); the field `sum` and
 *    the flag `net` are not (the flag is nearly always 0 even where `sum` holds a
 *    net amount), so only the three `sum*` fields are used.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { FIELD_NAMES, TruthFileSchema, type FieldName, type TaxLine, type TruthFile } from '../schema.js';

export const EXCLUSION_REASONS = [
  'unreadable_row',
  'conflicting_duplicate_rows',
  'no_document_reference',
  'draft',
  'not_expense',
  'not_plain_voucher',
  'currency_missing',
  'currency_not_eur',
  'shared_document',
  'file_missing',
  'file_type_unsupported',
  'no_positions',
  'no_supplier_name',
  'bad_date',
  'bad_amount',
  'sums_mismatch',
] as const;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];

export const SUSPICIOUS_REASONS = ['date_out_of_range', 'unusual_tax_rate', 'tax_not_rate_times_base', 'zero_gross'] as const;
export type SuspiciousReason = (typeof SUSPICIOUS_REASONS)[number];

export const USUAL_RATES = [0, 10, 13, 20] as const;
export const FIRST_PLAUSIBLE_YEAR = 2015;
export const DEV_SHARE_PERCENT = 70;
export const DRAFT_STATUS = 50;

/** Fields that never have a label in a sevdesk import. */
export const ALWAYS_UNLABELLED = ['supplierAddress', 'serviceDate', 'dueDate', 'paymentReference', 'documentKind', 'lines'] as const satisfies readonly FieldName[];

const idLike = z.union([z.string(), z.number()]).transform(String);
const nullableText = z.union([z.string(), z.number()]).nullish().transform((v) => (v === null || v === undefined ? null : String(v)));

const VoucherRow = z.looseObject({
  id: idLike,
  voucherDate: nullableText,
  supplierName: nullableText,
  description: nullableText,
  document: z.looseObject({ id: idLike }).nullish(),
  status: nullableText,
  currency: nullableText,
  creditDebit: nullableText,
  voucherType: nullableText,
  iban: nullableText,
  vatNumber: nullableText,
  sumNet: nullableText,
  sumTax: nullableText,
  sumGross: nullableText,
});
type VoucherRowT = z.infer<typeof VoucherRow>;

const PositionRow = z.looseObject({
  voucher: z.looseObject({ id: idLike }).nullish(),
  taxRate: nullableText,
  sumNet: nullableText,
  sumTax: nullableText,
  sumGross: nullableText,
  isAsset: nullableText,
});
type PositionRowT = z.infer<typeof PositionRow>;

/** Decimal string to integer cents without floating-point drift; null if it is not an amount with at most two significant decimals. */
export function parseCents(text: string | null): number | null {
  if (text === null) return null;
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (match === null) return null;
  const [, sign, whole, fraction = ''] = match as unknown as [string, string, string, string | undefined];
  if (/[^0]/.test(fraction.slice(2))) return null;
  const cents = Number(whole) * 100 + Number(fraction.slice(0, 2).padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? (sign === '-' ? -cents : cents) : null;
}

function digest(voucherId: string): string {
  return createHash('sha256').update(`marie-bench-sevdesk-voucher:${voucherId}`).digest('hex');
}

/** Opaque, deterministic id of a document in the private set. */
export function opaqueId(voucherId: string): string {
  return `s${digest(voucherId).slice(0, 16)}`;
}

/** Deterministic 70/30 split by a hash of the voucher id. */
export function splitOf(voucherId: string): 'dev' | 'heldout' {
  return Number.parseInt(digest(voucherId).slice(32, 40), 16) % 100 < DEV_SHARE_PERCENT ? 'dev' : 'heldout';
}

export type FileKind = 'pdf' | 'image';
export function fileKindOf(fileName: string): FileKind | null {
  const ext = fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase();
  if (ext === 'pdf') return 'pdf';
  if (ext === 'jpg' || ext === 'jpeg' || ext === 'png') return 'image';
  return null;
}

export interface PlannedDocument {
  readonly voucherId: string;
  readonly id: string;
  readonly split: 'dev' | 'heldout';
  readonly fileName: string;
  readonly fileKind: FileKind;
  readonly truth: TruthFile;
  /** Tags derived from the data (`two_rates`, `zero_tax`, `asset`); the file tags are added later. */
  readonly dataTags: readonly string[];
  readonly suspicious: readonly SuspiciousReason[];
}

export interface ImportPlan {
  readonly included: readonly PlannedDocument[];
  readonly excluded: Readonly<Record<ExclusionReason, number>>;
  /** Voucher rows that appear twice with identical content; counted once. */
  readonly mergedDuplicateRows: number;
  /** Number of document ids referenced by more than one voucher. */
  readonly sharedDocumentGroups: number;
  /** Distinct vouchers read from the export (identical duplicate rows count once). */
  readonly vouchersSeen: number;
}

export interface PlanInput {
  readonly vouchers: readonly unknown[];
  readonly positions: readonly unknown[];
  /** Voucher id -> exported file name (in the export's `files/` folder). */
  readonly files: ReadonlyMap<string, string>;
  /** ISO date `YYYY-MM-DD` of today, the upper end of the plausible date range. */
  readonly today: string;
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function nonEmpty(text: string | null): string | null {
  const trimmed = text === null ? '' : text.trim().replace(/\s+/g, ' ');
  return trimmed === '' ? null : trimmed;
}

interface Breakdown {
  readonly lines: TaxLine[];
  readonly net: number;
  readonly tax: number;
  readonly gross: number;
  readonly rates: number[];
}

/**
 * Breakdown per tax rate from the positions. Positions with the same rate are
 * added up. A rate whose base and tax are both zero is dropped when another
 * rate is present (an empty position must not make a document "two rates").
 * Returns null if an amount or rate cannot be read, or net + tax != gross on a position.
 */
export function breakdownOf(positions: readonly PositionRowT[]): (Breakdown & { perPosition: { rateBp: number; net: number; tax: number }[] }) | null {
  const byRate = new Map<number, { base: number; tax: number }>();
  const perPosition: { rateBp: number; net: number; tax: number }[] = [];
  let gross = 0;
  for (const p of positions) {
    const net = parseCents(p.sumNet);
    const tax = parseCents(p.sumTax);
    const g = parseCents(p.sumGross);
    const rate = p.taxRate === null ? Number.NaN : Number(p.taxRate);
    if (net === null || tax === null || g === null || !Number.isFinite(rate) || net + tax !== g) return null;
    const rateBp = Math.round(rate * 100);
    perPosition.push({ rateBp, net, tax });
    const entry = byRate.get(rateBp) ?? { base: 0, tax: 0 };
    entry.base += net;
    entry.tax += tax;
    byRate.set(rateBp, entry);
    gross += g;
  }
  let lines = [...byRate].map(([rateBp, v]): TaxLine => ({ rateBp, base: v.base, tax: v.tax })).sort((a, b) => a.rateBp - b.rateBp);
  const nonEmptyLines = lines.filter((l) => l.base !== 0 || l.tax !== 0);
  if (nonEmptyLines.length > 0) lines = nonEmptyLines;
  const net = lines.reduce((s, l) => s + l.base, 0);
  const tax = lines.reduce((s, l) => s + l.tax, 0);
  return { lines, net, tax, gross, rates: lines.map((l) => l.rateBp), perPosition };
}

export function planImport(input: PlanInput): ImportPlan {
  const excluded = Object.fromEntries(EXCLUSION_REASONS.map((r) => [r, 0])) as Record<ExclusionReason, number>;
  const exclude = (reason: ExclusionReason, count = 1): void => {
    excluded[reason] += count;
  };

  // 1. rows, merging exact duplicates (a voucher listed twice by the paginated export)
  const rowsById = new Map<string, { row: VoucherRowT; json: string }[]>();
  let vouchersSeen = 0;
  for (const raw of input.vouchers) {
    const parsed = VoucherRow.safeParse(raw);
    if (!parsed.success) {
      exclude('unreadable_row');
      continue;
    }
    const list = rowsById.get(parsed.data.id) ?? [];
    list.push({ row: parsed.data, json: JSON.stringify(raw) });
    rowsById.set(parsed.data.id, list);
  }
  let mergedDuplicateRows = 0;
  const vouchers: VoucherRowT[] = [];
  for (const [, list] of rowsById) {
    const first = list[0] as { row: VoucherRowT; json: string };
    if (list.every((r) => r.json === first.json)) {
      mergedDuplicateRows += list.length - 1;
      vouchers.push(first.row);
      vouchersSeen += 1;
    } else {
      // two different rows claim one voucher id (and so one file): the truth is ambiguous, exclude all of them
      exclude('conflicting_duplicate_rows', list.length);
      vouchersSeen += list.length;
    }
  }

  // 2. positions per voucher
  const positionsByVoucher = new Map<string, PositionRowT[]>();
  for (const raw of input.positions) {
    const parsed = PositionRow.safeParse(raw);
    const voucherId = parsed.success ? parsed.data.voucher?.id : undefined;
    if (!parsed.success || voucherId === undefined) continue;
    const list = positionsByVoucher.get(voucherId) ?? [];
    list.push(parsed.data);
    positionsByVoucher.set(voucherId, list);
  }

  // 3. document ids used by more than one voucher
  const vouchersByDocument = new Map<string, number>();
  for (const v of vouchers) if (v.document) vouchersByDocument.set(v.document.id, (vouchersByDocument.get(v.document.id) ?? 0) + 1);
  const sharedDocumentGroups = [...vouchersByDocument.values()].filter((n) => n > 1).length;

  const included: PlannedDocument[] = [];
  const seenOpaque = new Set<string>();
  const sorted = vouchers.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const v of sorted) {
    if (!v.document) { exclude('no_document_reference'); continue; }
    if (v.status !== null && Number(v.status) === DRAFT_STATUS) { exclude('draft'); continue; }
    if (v.creditDebit !== 'C') { exclude('not_expense'); continue; }
    if (v.voucherType !== 'VOU') { exclude('not_plain_voucher'); continue; }
    if (nonEmpty(v.currency) === null) { exclude('currency_missing'); continue; }
    if (v.currency !== 'EUR') { exclude('currency_not_eur'); continue; }
    if ((vouchersByDocument.get(v.document.id) ?? 0) > 1) { exclude('shared_document'); continue; }
    const fileName = input.files.get(v.id);
    if (fileName === undefined) { exclude('file_missing'); continue; }
    const fileKind = fileKindOf(fileName);
    if (fileKind === null) { exclude('file_type_unsupported'); continue; }
    const positions = positionsByVoucher.get(v.id) ?? [];
    if (positions.length === 0) { exclude('no_positions'); continue; }
    const supplierName = nonEmpty(v.supplierName);
    if (supplierName === null) { exclude('no_supplier_name'); continue; }
    const issueDate = v.voucherDate === null ? '' : v.voucherDate.slice(0, 10);
    if (!isCalendarDate(issueDate)) { exclude('bad_date'); continue; }
    const breakdown = breakdownOf(positions);
    if (breakdown === null) { exclude('bad_amount'); continue; }
    const vNet = parseCents(v.sumNet);
    const vTax = parseCents(v.sumTax);
    const vGross = parseCents(v.sumGross);
    if (vNet === null || vTax === null || vGross === null) { exclude('bad_amount'); continue; }
    if (vNet !== breakdown.net || vTax !== breakdown.tax || vGross !== breakdown.gross) { exclude('sums_mismatch'); continue; }

    const id = opaqueId(v.id);
    if (seenOpaque.has(id)) throw new Error('opaque id collision: change the id derivation');
    seenOpaque.add(id);

    const vat = nonEmpty(v.vatNumber);
    const iban = nonEmpty(v.iban);
    const documentNumber = nonEmpty(v.description);
    const unlabelled: FieldName[] = [...ALWAYS_UNLABELLED];
    if (vat === null) unlabelled.push('supplierVatId');
    if (documentNumber === null) unlabelled.push('documentNumber');
    if (iban === null) unlabelled.push('iban');
    const truth = TruthFileSchema.parse({
      supplierName,
      supplierVatId: vat,
      supplierAddress: null,
      documentNumber,
      issueDate,
      serviceDate: null,
      dueDate: null,
      currency: 'EUR',
      net: breakdown.net,
      tax: breakdown.tax,
      gross: breakdown.gross,
      taxBreakdown: breakdown.lines,
      iban,
      paymentReference: null,
      documentKind: 'invoice',
      lines: null,
      unlabelled: FIELD_NAMES.filter((n) => unlabelled.includes(n)),
    });

    const dataTags: string[] = [];
    if (breakdown.lines.length > 1) dataTags.push('two_rates');
    if (breakdown.lines.every((l) => l.tax === 0)) dataTags.push('zero_tax');
    if (positions.some((p) => p.isAsset !== null && p.isAsset !== '' && Number(p.isAsset) === 1)) dataTags.push('asset');

    const suspicious: SuspiciousReason[] = [];
    if (issueDate < `${FIRST_PLAUSIBLE_YEAR}-01-01` || issueDate > input.today) suspicious.push('date_out_of_range');
    if (breakdown.perPosition.some((p) => !(USUAL_RATES as readonly number[]).includes(p.rateBp / 100))) suspicious.push('unusual_tax_rate');
    if (breakdown.perPosition.some((p) => Math.abs(p.tax - Math.round((p.net * p.rateBp) / 10_000)) > 1)) suspicious.push('tax_not_rate_times_base');
    if (breakdown.gross === 0) suspicious.push('zero_gross');

    included.push({ voucherId: v.id, id, split: splitOf(v.id), fileName, fileKind, truth, dataTags, suspicious });
  }
  included.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { included, excluded, mergedDuplicateRows, sharedDocumentGroups, vouchersSeen };
}
