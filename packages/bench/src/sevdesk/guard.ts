import { execFileSync } from 'node:child_process';
import { relative, resolve, sep } from 'node:path';

export class OutputNotIgnoredError extends Error {
  override readonly name = 'OutputNotIgnoredError';
}

/** Asks git whether a path is ignored. A path outside the repository, or any git failure, counts as not ignored. */
export function gitIgnores(path: string, repositoryRoot: string): boolean {
  try {
    execFileSync('git', ['check-ignore', '-q', '--', path], { cwd: repositoryRoot, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Derived data from real receipts may only be written to a git-ignored place
 * (docs/AI.md 6.3). `isIgnored` is injectable for tests; it receives a probe
 * path inside the output directory, so a directory-only ignore rule matches
 * even if the directory does not exist yet.
 */
export function assertOutputIgnored(outDir: string, isIgnored: (probePath: string) => boolean): void {
  const probe = resolve(outDir, 'manifest.json');
  if (!isIgnored(probe)) {
    throw new OutputNotIgnoredError(`Refusing to write to ${outDir}: the path is not git-ignored. Real receipt data must never be written to a place git could commit.`);
  }
}

export function insideDirectory(directory: string, path: string): boolean {
  const rel = relative(resolve(directory), resolve(path));
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep));
}
