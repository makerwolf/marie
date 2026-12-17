import type { CommandOutput } from '../../api/client';
import type { LineForm } from './reviewForm';
import type { TaxCodeInfo } from './taxCodes';

export type AssetRules = CommandOutput<'asset.classes'>;

export type LimitHint = 'above' | 'within' | 'depends';

/** What the asset block of a line does: not there, behind a quiet fold ("capitalise it all the same?"), or open as usual. */
export type AssetVisibility = 'hidden' | 'folded' | 'shown';

/** The categories of a country module whose tax is owed by the recipient: the tax is part of the cost where it is not deducted. */
const OWED_BY_RECIPIENT = new Set(['reverse_charge', 'intra_community']);

export interface CostBasis {
  /** Whether the VAT scheme of the organization may deduct input tax (`asset.classes`): null while it is not known. */
  readonly mayDeductInputVat: boolean | null;
  /** The tax code chosen on the line, if any. */
  readonly code: Pick<TaxCodeInfo, 'category' | 'rateBp' | 'inputDeductible'> | undefined;
}

/**
 * Where a line stands against the low-value limit of the country (ADR-0028). The cost the server compares is the net amount plus
 * the input tax that is not deductible (EStR Rz 737, 740). When a tax code is chosen and the scheme is known, the cost is known
 * too and the answer is `above` or `within`. Without them the cost lies between net and gross: net above the limit is above it
 * either way, gross up to it is within it either way, and in between it `depends`.
 *
 * Tax the recipient owes (reverse charge, intra-community acquisition) stands on the line with zero tax; where it is not deducted it
 * belongs to the cost, so the net plus the owed tax is compared. That figure is for the comparison only and is never shown.
 */
export function limitHint(limit: number, net: number | null, gross: number | null, basis?: CostBasis): LimitHint | undefined {
  if (net === null || gross === null) return undefined;
  const absNet = Math.abs(net);
  const absGross = Math.abs(gross);
  if (Math.min(absNet, absGross) === 0) return undefined;
  const owed = basis?.code !== undefined && OWED_BY_RECIPIENT.has(basis.code.category) && absGross === absNet ? Math.round((absNet * basis.code.rateBp) / 10_000) : 0;
  const withOwed = absNet + owed;
  if (basis?.code !== undefined && basis.mayDeductInputVat !== null) {
    const deductible = basis.mayDeductInputVat && (basis.code.inputDeductible ?? true);
    const cost = deductible ? absNet : Math.max(absGross, withOwed);
    return cost > limit ? 'above' : 'within';
  }
  const low = Math.min(absNet, absGross);
  const high = Math.max(absNet, absGross, withOwed);
  if (low > limit) return 'above';
  if (high <= limit) return 'within';
  return 'depends';
}

export interface AssetChoiceInput {
  readonly rules: Pick<AssetRules, 'lowValueLimit' | 'lowValueCategoryKey' | 'neverAssetCategoryKeys' | 'mayDeductInputVat'>;
  readonly line: Pick<LineForm, 'asset' | 'importedAsset' | 'privateShare'>;
  /** Template key of the category of the line (null: none chosen, or an own category). */
  readonly categoryKey: string | null;
  readonly code: CostBasis['code'];
  readonly net: number | null;
  readonly gross: number | null;
  /** The document is in the base currency: the limit can be compared. */
  readonly sameCurrency: boolean;
  readonly creditNote: boolean;
  /** The receipt cannot be edited. */
  readonly disabled: boolean;
}

export interface AssetChoice {
  readonly visibility: AssetVisibility;
  /** The limit hint to say; absent in a foreign currency and where the amount is unknown. */
  readonly hint: LimitHint | undefined;
  /**
   * The line would be folded if its asset choice were off. The block keeps its folded shape (one tree, so the switch is not
   * mounted again and keeps the keyboard focus) while the switch is on.
   */
  readonly foldable: boolean;
}

/**
 * Whether the asset block of a receipt line is useful (ADR-0028, "Status of implementation", 2026-12-16). Up to the limit an asset
 * is in general deducted at once (§ 13 EStG), so the block is out of the way there; it stays reachable behind a fold. A choice that
 * is stored or came from the old system is never hidden.
 */
export function assetChoice(input: AssetChoiceInput): AssetChoice {
  const base = decide(input);
  const foldable = base.visibility === 'folded';
  const { line } = input;
  // a. what is stored or imported stays visible
  if (line.asset !== null || (line.importedAsset && !input.disabled && !input.creditNote)) return { visibility: 'shown', hint: base.hint, foldable };
  return { ...base, foldable };
}

function decide(input: AssetChoiceInput): { visibility: AssetVisibility; hint: LimitHint | undefined } {
  const { rules, line, categoryKey, net, gross } = input;
  const hidden = { visibility: 'hidden' as const, hint: undefined };
  // b.
  if (input.disabled || input.creditNote) return hidden;
  // c.
  if (categoryKey !== null && rules.neverAssetCategoryKeys.includes(categoryKey)) return hidden;
  // d.
  if (net === null || gross === null || net === 0 || gross === 0) return hidden;
  // e. the limit cannot be compared in another currency
  if (!input.sameCurrency) return { visibility: 'shown', hint: undefined };
  const hint = limitHint(rules.lowValueLimit, net, gross, { mayDeductInputVat: rules.mayDeductInputVat, code: input.code });
  if (hint === undefined) return hidden;
  // f.
  if (hint === 'above') return { visibility: 'shown', hint };
  // g.
  if (hint === 'within') return { visibility: categoryKey === rules.lowValueCategoryKey || line.privateShare !== null ? 'hidden' : 'folded', hint };
  // h.
  return { visibility: 'shown', hint };
}
