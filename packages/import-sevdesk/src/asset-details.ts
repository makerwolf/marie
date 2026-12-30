/**
 * The asset register of the old system (`/Asset`, `/AssetPos`; probed lists of the export): what it says about a voucher position marked as an asset. The
 * details only prefill the form that takes an asset over (ADR-0028 slice 4); nothing is booked from them.
 *
 * The remaining value on the cut-over date is the `residualValue` of the latest `AssetPos` row of a month before the month of the cut-over date (the cost when
 * there is none), never negative and never above the cost. The row of the cut-over month itself is left out: it holds the value at the end of that month.
 */
import { calendarDate, cleanText, idOf, parseMinorUnits, scalarText } from './decimal.js';

export interface PlannedAssetDetails {
  readonly designation: string | null;
  readonly assetNumber: string | null;
  readonly acquisitionDate: string | null;
  /** Minor units. */
  readonly cost: number | null;
  /** Whole years; 0: written off at once. */
  readonly usefulLifeYears: number | null;
  readonly saleDate: string | null;
  /** Minor units, on the cut-over date of the plan. */
  readonly remainingValue: number | null;
}

/** `missing`: no asset of the old system points at the position; `ambiguous`: more than one does. */
export type AssetLookup = PlannedAssetDetails | 'missing' | 'ambiguous';

type Row = Readonly<Record<string, unknown>>;
const asRow = (value: unknown): Row | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : null);
const clip = (text: string | null, max: number): string | null => {
  if (text === null) return null;
  const cut = [...text].slice(0, max).join('').trim();
  return cut === '' ? null : cut;
};

function lifeYears(value: unknown): number | null {
  const hundredths = parseMinorUnits(value);
  return hundredths !== null && hundredths >= 0 && hundredths % 100 === 0 && hundredths <= 10_000 ? hundredths / 100 : null;
}

/** By asset id: the residual value of its latest row before the month of the cut-over date; `null` when that row does not read. */
function residualsBefore(positions: readonly unknown[], cutover: string): Map<string, number | null> {
  const limit = Number(cutover.slice(0, 4)) * 12 + Number(cutover.slice(5, 7));
  const latest = new Map<string, { month: number; residual: number | null }>();
  for (const raw of positions) {
    const row = asRow(raw);
    const asset = row === null ? null : idOf(row['asset']);
    if (row === null || asset === null) continue;
    // a year that is not there would count as the year 0, before every cut-over
    const yearText = scalarText(row['year']);
    if (yearText === null || !/^\d{4}$/.test(yearText)) continue;
    const year = Number(yearText);
    const month = Number(scalarText(row['month']));
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) continue;
    const at = year * 12 + month;
    if (at >= limit) continue;
    const residual = parseMinorUnits(row['residualValue']);
    const found = latest.get(asset);
    // two rows of one month: the value never rises, so the lower one is the later
    if (found === undefined || at > found.month || (at === found.month && residual !== null && (found.residual === null || residual < found.residual))) latest.set(asset, { month: at, residual });
  }
  return new Map([...latest].map(([asset, row]) => [asset, row.residual]));
}

/** What the old system holds about the asset positions, by the id of the voucher position. */
export function assetRegisterOf(assets: readonly unknown[], positions: readonly unknown[], cutover: string): (voucherPositionId: string | null) => AssetLookup {
  const residuals = residualsBefore(positions, cutover);
  /** By voucher position id, the asset rows that point at it, identical repeats merged. */
  const byPosition = new Map<string, Map<string, Row>>();
  for (const raw of assets) {
    const row = asRow(raw);
    const position = row === null ? null : idOf(row['voucherPos']);
    if (row === null || position === null) continue;
    const found = byPosition.get(position) ?? new Map<string, Row>();
    found.set(JSON.stringify(row), row);
    byPosition.set(position, found);
  }
  return (voucherPositionId) => {
    const rows = voucherPositionId === null ? undefined : byPosition.get(voucherPositionId);
    if (rows === undefined) return 'missing';
    if (rows.size > 1) return 'ambiguous';
    const row = [...rows.values()][0] as Row;
    const id = idOf(row['id']);
    const price = parseMinorUnits(row['purchasePrice']);
    const cost = price !== null && price >= 0 ? price : null;
    const residual = id !== null && residuals.has(id) ? (residuals.get(id) ?? null) : cost;
    const remainingValue = residual === null ? null : Math.max(0, cost === null ? residual : Math.min(residual, cost));
    return {
      designation: clip(cleanText(row['name']), 200),
      assetNumber: clip(cleanText(row['assetNumber']), 100),
      acquisitionDate: calendarDate(row['acquisitionDate']),
      cost,
      usefulLifeYears: lifeYears(row['usefulLife']),
      saleDate: calendarDate(row['saleDate']),
      remainingValue,
    };
  };
}
