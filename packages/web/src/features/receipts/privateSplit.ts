/**
 * "Privaten Teil abspalten": one receipt line holds a business and a private purchase at the same rate (fuel and a bottle of water). The
 * private part, typed as a gross amount, becomes a line of its own with a private share of 100 % (ADR-0051 section 3), and the source line
 * is reduced by exactly that amount, so that the two gross amounts add up to the gross of before. What a line holds comes from the server's
 * calculation; the only arithmetic here is the difference, and the rounding of the server's two rules for a rate.
 */
import { parseMoneyText } from '../../lib/moneyInput';
import { applyBasisPoints } from './privateShareModel';
import { emptyLine, type Derived, type Formatter, type LineForm } from './reviewForm';

export type SplitProblem = 'amount' | 'notPositive' | 'tooLarge' | 'incomplete';

export type SplitResult = { readonly ok: true; readonly lines: readonly LineForm[]; readonly newKey: string } | { readonly ok: false; readonly problem: SplitProblem };

/** The net a gross amount holds at a rate, rounded half away from zero (the server's rule for a gross amount). Both are not negative. */
function netOfGross(gross: number, rateBp: number): number {
  const divisor = BigInt(10_000 + rateBp);
  return Number((2n * BigInt(gross) * 10_000n + divisor) / (2n * divisor));
}

export function splitPrivatePart(
  lines: readonly LineForm[],
  index: number,
  /** The server's calculation of that line as it stands now. */
  result: Derived['lines'][number] | undefined,
  typed: { readonly amount: string; readonly description: string; readonly defaultDescription: string },
  format: Pick<Formatter, 'amount' | 'percentBp'>,
): SplitResult {
  const parsed = parseMoneyText(typed.amount);
  if (!parsed.ok) return { ok: false, problem: /^\s*-/u.test(typed.amount) ? 'notPositive' : 'amount' };
  if (parsed.minor <= 0) return { ok: false, problem: 'notPositive' };
  const source = lines[index];
  if (source === undefined || result === undefined || !result.complete || result.rateBp === null || result.net === null || result.gross === null || result.gross <= 0) {
    return { ok: false, problem: 'incomplete' };
  }
  const part = parsed.minor;
  if (part >= result.gross) return { ok: false, problem: 'tooLarge' };

  const rate = format.percentBp(result.rateBp).replace(/\s*%/u, '');
  // The rate becomes the typed side of the pair: a typed or stored tax does not fit the smaller amount.
  const pair = { rate, rateTyped: true, tax: '', taxTyped: false, taxStored: false } as const;
  const rest = result.gross - part;
  let reduced: LineForm = { ...source, ...pair, mode: 'gross', amount: format.amount(rest) };
  if (source.mode === 'net') {
    const net = result.net - netOfGross(part, result.rateBp);
    // A net line stays one only where its gross comes out to the cent.
    if (net > 0 && net + applyBasisPoints(net, result.rateBp) === rest) reduced = { ...reduced, mode: 'net', amount: format.amount(net) };
  }
  const added = emptyLine({
    ...pair,
    taxCodeKey: source.taxCodeKey,
    description: typed.description.trim() !== '' ? typed.description.trim() : typed.defaultDescription,
    amount: format.amount(part),
    mode: 'gross',
    privateShare: { percent: format.percentBp(10_000).replace(/\s*%/u, ''), note: '' },
  });
  return { ok: true, lines: [...lines.slice(0, index), reduced, added, ...lines.slice(index + 1)], newKey: added.key };
}
