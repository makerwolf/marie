/**
 * The reconciliation totals hold amounts of the real account. They may only be written where git cannot commit them:
 * a path that git ignores, or one outside any git work tree.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/** `true` when the file may be written: outside any work tree, or ignored by git. Any other failure of git counts as no. */
export function mayWriteSecrets(path: string): boolean {
  const absolute = resolve(path);
  let existing = dirname(absolute);
  while (!existsSync(existing) && dirname(existing) !== existing) existing = dirname(existing);
  const directory = realpathSync(existing);
  const real = join(directory, relative(existing, absolute));
  let top: string;
  try {
    top = execFileSync('git', ['-C', directory, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (error) {
    // git says "not a git repository" with status 128: not in a work tree, so nothing can commit it
    return (error as { status?: unknown }).status === 128;
  }
  try {
    execFileSync('git', ['-C', top, 'check-ignore', '-q', '--', real], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
