/**
 * Release tags and their order (ADR-0064). The same rule as `marie_valid_tag` and `marie_version_cmp` of `deploy/proxmox/release-lib.sh`:
 * `vYEAR.MONTH.N` with an optional `-alpha.N` or `-beta.N`; alpha < beta < release, so 2026.12.0-alpha.4 < 2026.12.0.
 */

/** Same pattern as `marie_valid_tag`. */
export const RELEASE_TAG = /^v\d{4}\.\d{1,2}\.\d+(-(alpha|beta)\.\d+)?$/u;

export const isReleaseTag = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && RELEASE_TAG.test(value);

/** year, month, n, rank (0 alpha, 1 beta, 2 release), number. Only for a valid tag. */
const keyOf = (tag: string): number[] => {
  const [core = '', pre] = tag.slice(1).split('-', 2);
  const [year = '0', month = '0', n = '0'] = core.split('.');
  let rank = 2;
  let num = 0;
  if (pre !== undefined) {
    const [kind = '', number = '0'] = pre.split('.');
    rank = kind === 'alpha' ? 0 : 1;
    num = Number(number);
  }
  return [Number(year), Number(month), Number(n), rank, num];
};

/** -1, 0 or 1 (a older than, equal to, newer than b); undefined when one side is no release tag. */
export function compareVersions(a: string | undefined, b: string | undefined): -1 | 0 | 1 | undefined {
  if (!isReleaseTag(a) || !isReleaseTag(b)) return undefined;
  const ka = keyOf(a);
  const kb = keyOf(b);
  for (let i = 0; i < ka.length; i += 1) {
    const x = ka[i] as number;
    const y = kb[i] as number;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export type Comparison = 'newer' | 'same' | 'older' | 'uncomparable' | 'unknown';

/**
 * How `release` (the newest the server knows; undefined: none known yet) stands to what is installed. `newer`: the release is newer than the installation.
 * `uncomparable`: the installed version is no tag (a build from source, or none). `unknown`: no release is known.
 */
export function compareRelease(installed: string | undefined, release: string | undefined): Comparison {
  if (release === undefined) return 'unknown';
  const order = compareVersions(release, installed);
  if (order === undefined) return 'uncomparable';
  return order > 0 ? 'newer' : order === 0 ? 'same' : 'older';
}
