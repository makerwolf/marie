import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const MARIE_SCRIPT = join(REPO_ROOT, 'deploy/marie');

function extractSwapScript(): string {
  const source = readFileSync(MARIE_SCRIPT, 'utf8');
  // The script is a shell string run once per tree (the stored files, and the import folder when the archive holds exports).
  const match = /\n  swap_script='\n([\s\S]*?)\n  '\n/.exec(source);
  if (match === null || match[1] === undefined) {
    throw new Error('Could not locate file-swap sh snippet in deploy/marie');
  }
  return match[1];
}

function makeFakeMvBin(failOnSourcePattern: string): { binDir: string; countFile: string } {
  const binDir = mkdtempSync(join(tmpdir(), 'marie-fake-mv-'));
  const countFile = join(binDir, 'calls');
  const realMv = '/bin/mv';
  const script = `#!/usr/bin/env sh
src="$1"
echo "$src" >> "${countFile}"
case "$src" in
  ${failOnSourcePattern}) exit 1 ;;
esac
exec "${realMv}" "$@"
`;
  const target = join(binDir, 'mv');
  writeFileSync(target, script, 'utf8');
  chmodSync(target, 0o755);
  return { binDir, countFile };
}

describe('deploy/marie file swap script', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop() as string;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupFilesRoot(): { root: string; newDir: string; oldDir: string } {
    const root = mkdtempSync(join(tmpdir(), 'marie-swap-test-'));
    tempDirs.push(root);
    const newDir = '.restore-new-123';
    const oldDir = '.restore-old-123';
    writeFileSync(join(root, 'live-a.txt'), 'old-a', 'utf8');
    writeFileSync(join(root, 'live-b.txt'), 'old-b', 'utf8');
    writeFileSync(join(root, '.live-hidden'), 'old-hidden', 'utf8');
    mkdirSync(join(root, newDir), { recursive: true });
    writeFileSync(join(root, newDir, 'live-a.txt'), 'new-a', 'utf8');
    writeFileSync(join(root, newDir, 'new-c.txt'), 'new-c', 'utf8');
    writeFileSync(join(root, newDir, '.new-hidden'), 'new-hidden', 'utf8');
    return { root, newDir, oldDir };
  }

  it('passes bash -n syntax validation', () => {
    expect(() => execFileSync('bash', ['-n', MARIE_SCRIPT], { encoding: 'utf8' })).not.toThrow();
  });

  it('swaps live files into RESTORE_OLD and staged files into FILES_ROOT on success', () => {
    const { root, newDir, oldDir } = setupFilesRoot();
    execFileSync('sh', ['-c', extractSwapScript()], {
      env: { ...process.env, FILES_ROOT: root, RESTORE_NEW: newDir, RESTORE_OLD: oldDir },
      encoding: 'utf8',
    });
    expect(existsSync(join(root, newDir))).toBe(false);
    expect(readFileSync(join(root, 'live-a.txt'), 'utf8')).toBe('new-a');
    expect(readFileSync(join(root, 'new-c.txt'), 'utf8')).toBe('new-c');
    expect(readFileSync(join(root, '.new-hidden'), 'utf8')).toBe('new-hidden');
    expect(existsSync(join(root, 'live-b.txt'))).toBe(false);
    expect(readFileSync(join(root, oldDir, 'live-a.txt'), 'utf8')).toBe('old-a');
    expect(readFileSync(join(root, oldDir, 'live-b.txt'), 'utf8')).toBe('old-b');
    expect(readFileSync(join(root, oldDir, '.live-hidden'), 'utf8')).toBe('old-hidden');
  });

  it('rolls back already-moved live files and cleans up staging dirs if loop 1 mv fails', () => {
    const { root, newDir, oldDir } = setupFilesRoot();
    const { binDir } = makeFakeMvBin('*/live-b.txt');
    tempDirs.push(binDir);

    let failed = false;
    try {
      execFileSync('sh', ['-c', extractSwapScript()], {
        env: { ...process.env, PATH: `${binDir}:${process.env['PATH'] ?? ''}`, FILES_ROOT: root, RESTORE_NEW: newDir, RESTORE_OLD: oldDir },
        encoding: 'utf8',
      });
    } catch {
      failed = true;
    }

    expect(failed).toBe(true);
    expect(readFileSync(join(root, 'live-a.txt'), 'utf8')).toBe('old-a');
    expect(readFileSync(join(root, 'live-b.txt'), 'utf8')).toBe('old-b');
    expect(readFileSync(join(root, '.live-hidden'), 'utf8')).toBe('old-hidden');
    expect(existsSync(join(root, oldDir))).toBe(false);
    expect(existsSync(join(root, newDir))).toBe(false);
  });

  it('exits non-zero, discards partial new files, and rolls back all old files if loop 2 mv fails before another succeeds', () => {
    const { root, newDir, oldDir } = setupFilesRoot();
    // Fail on the middle entry of RESTORE_NEW while other moves succeed (catches `if ! ( ... )` ignoring loop-2 errors).
    const { binDir } = makeFakeMvBin(`*/${newDir}/live-a.txt`);
    tempDirs.push(binDir);

    let failed = false;
    try {
      execFileSync('sh', ['-c', extractSwapScript()], {
        env: { ...process.env, PATH: `${binDir}:${process.env['PATH'] ?? ''}`, FILES_ROOT: root, RESTORE_NEW: newDir, RESTORE_OLD: oldDir },
        encoding: 'utf8',
      });
    } catch {
      failed = true;
    }

    expect(failed).toBe(true);
    expect(readFileSync(join(root, 'live-a.txt'), 'utf8')).toBe('old-a');
    expect(readFileSync(join(root, 'live-b.txt'), 'utf8')).toBe('old-b');
    expect(readFileSync(join(root, '.live-hidden'), 'utf8')).toBe('old-hidden');
    expect(existsSync(join(root, 'new-c.txt'))).toBe(false);
    expect(existsSync(join(root, '.new-hidden'))).toBe(false);
    expect(existsSync(join(root, oldDir))).toBe(false);
    expect(existsSync(join(root, newDir))).toBe(false);
  });

  it('keeps RESTORE_OLD and reports remaining files when rollback_old fails to move a file back', () => {
    const { root, newDir, oldDir } = setupFilesRoot();
    // Fail loop-1 move of live-b.txt, then fail moving live-a.txt back during rollback_old.
    const { binDir } = makeFakeMvBin(`*/live-b.txt|*/${oldDir}/live-a.txt`);
    tempDirs.push(binDir);

    let exitStatus: number | undefined;
    let stderr = '';
    try {
      execFileSync('sh', ['-c', extractSwapScript()], {
        env: { ...process.env, PATH: `${binDir}:${process.env['PATH'] ?? ''}`, FILES_ROOT: root, RESTORE_NEW: newDir, RESTORE_OLD: oldDir },
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (error) {
      const err = error as { status?: number; stderr?: string };
      exitStatus = err.status;
      stderr = err.stderr ?? '';
    }

    expect(exitStatus).toBe(2);
    expect(stderr).toContain('Rollback incomplete (1 entry/entries could not be moved back)');
    expect(stderr).toContain(join(root, oldDir));
    expect(existsSync(join(root, oldDir))).toBe(true);
    expect(readFileSync(join(root, oldDir, 'live-a.txt'), 'utf8')).toBe('old-a');
    expect(readFileSync(join(root, '.live-hidden'), 'utf8')).toBe('old-hidden');
    expect(existsSync(join(root, newDir))).toBe(false);
  });

  it('ship.sh rejects unsafe MARIE_TARGET_DIR injection payloads and ships valid targets safely', () => {
    const shipScript = join(REPO_ROOT, 'deploy/proxmox/ship.sh');
    const fakeDir = mkdtempSync(join(tmpdir(), 'marie-fake-ssh-'));
    const remoteRoot = mkdtempSync(join(tmpdir(), 'marie-ship-target-'));
    const logFile = join(fakeDir, 'ssh-calls');
    tempDirs.push(fakeDir, remoteRoot);

    const fakeSsh = join(fakeDir, 'ssh');
    writeFileSync(
      fakeSsh,
      `#!/usr/bin/env bash
set -euo pipefail
host="$1"
script="$2"
printf '%s\\n' "$host" >> "${logFile}"
exec sh -c "$script"
`,
    );
    chmodSync(fakeSsh, 0o755);

    const targetDir = join(remoteRoot, 'opt-marie');
    // Injection attempt must fail before invoking ssh at all
    let rejected = false;
    try {
      execFileSync('bash', [shipScript, 'root@vm', 'HEAD'], {
        env: { ...process.env, MARIE_TARGET_DIR: "/tmp/evil';id;'", MARIE_SSH: fakeSsh },
        stdio: 'pipe',
      });
    } catch {
      rejected = true;
    }
    expect(rejected).toBe(true);
    expect(existsSync(logFile)).toBe(false);

    // Valid absolute path ships git archive cleanly
    const out = execFileSync('bash', [shipScript, 'root@vm', 'HEAD'], {
      env: { ...process.env, MARIE_TARGET_DIR: targetDir, MARIE_SSH: fakeSsh },
      encoding: 'utf8',
    });
    expect(out).toContain('Source is in place.');
    expect(existsSync(join(targetDir, 'current', 'deploy', 'compose.yaml'))).toBe(true);
  });

  it('verifies files.tar without early SIGPIPE and handles archives with 4000 file names', () => {
    const source = readFileSync(MARIE_SCRIPT, 'utf8');
    expect(source).not.toContain('tar -tf "$work/files.tar" | grep -q');
    const checkMatch = /\n  (\[ -s "\$work\/files\.tar" \][\s\S]*?\[ "\$\{file_count:-0\}" -gt 0 \] \|\| die "The file archive is empty\.")\n/.exec(source);
    expect(checkMatch).not.toBeNull();
    const checkSnippet = checkMatch![1]!.replace(/^  /gm, '');

    const workDir = mkdtempSync(join(tmpdir(), 'marie-tar-check-'));
    const dataDir = join(workDir, 'data');
    tempDirs.push(workDir);
    mkdirSync(dataDir, { recursive: true });
    for (let i = 1; i <= 4000; i++) {
      writeFileSync(join(dataDir, `file-${String(i).padStart(4, '0')}.txt`), '');
    }

    const tarBin = execFileSync('sh', ['-c', 'command -v gtar || command -v tar'], { encoding: 'utf8' }).trim();
    const harness = `
set -euo pipefail
die() { echo "$*" >&2; exit 1; }
work="$1"
tar() { "${tarBin}" "$@"; }
${checkSnippet}
`;

    // 1. 0-byte file fails
    writeFileSync(join(workDir, 'files.tar'), '');
    expect(() => execFileSync('bash', ['-c', harness, '_', workDir], { stdio: 'pipe' })).toThrow();

    // 2. Empty tar archive (0 entries) fails
    const emptyDir = join(workDir, 'empty-dir');
    mkdirSync(emptyDir, { recursive: true });
    execFileSync(tarBin, ['-C', emptyDir, '-cf', join(workDir, 'files.tar'), '-T', '/dev/null']);
    expect(() => execFileSync('bash', ['-c', harness, '_', workDir], { stdio: 'pipe' })).toThrow();

    // 3. Tar archive with 4000 file names passes under pipefail without SIGPIPE
    execFileSync(tarBin, ['-C', dataDir, '-cf', join(workDir, 'files.tar'), '.']);
    expect(() => execFileSync('bash', ['-c', harness, '_', workDir], { stdio: 'pipe' })).not.toThrow();
  });

  it('nightly-backup.sh passes the refusal of marie backup on with a pointer to the page "Sicherung"', () => {
    const dir = mkdtempSync(join(tmpdir(), 'marie-nightly-nokey-'));
    tempDirs.push(dir);
    mkdirSync(join(dir, 'proxmox'));
    const envFile = join(dir, 'marie.env');
    writeFileSync(envFile, 'MARIE_PUBLIC_ORIGIN=https://marie.lan\n', 'utf8');
    // A stand-in for deploy/marie that refuses like the real one when no key is stored.
    writeFileSync(join(dir, 'marie'), '#!/usr/bin/env bash\necho "No backup key is set." >&2\nexit 1\n', 'utf8');
    chmodSync(join(dir, 'marie'), 0o755);
    const script = join(dir, 'proxmox', 'nightly-backup.sh');
    writeFileSync(script, readFileSync(join(REPO_ROOT, 'deploy/proxmox/nightly-backup.sh'), 'utf8'), 'utf8');

    let exitStatus: number | undefined;
    let stderr = '';
    try {
      execFileSync('bash', [script], { env: { ...process.env, MARIE_ENV_FILE: envFile }, encoding: 'utf8', stdio: 'pipe' });
    } catch (error) {
      const err = error as { status?: number; stderr?: string };
      exitStatus = err.status;
      stderr = err.stderr ?? '';
    }

    expect(exitStatus).toBe(1);
    expect(stderr).toContain('No backup key is set.');
    expect(stderr).toContain('Sicherung');
    expect(stderr).not.toContain('MARIE_BACKUP_KEY');
  });

  it('nightly-backup.sh makes its backup with --scheduled, so that the setting of the web app decides about the exports', () => {
    const dir = mkdtempSync(join(tmpdir(), 'marie-nightly-scheduled-'));
    tempDirs.push(dir);
    mkdirSync(join(dir, 'proxmox'));
    const envFile = join(dir, 'marie.env');
    writeFileSync(envFile, 'MARIE_PUBLIC_ORIGIN=https://marie.lan\n', 'utf8');
    const calls = join(dir, 'calls');
    // A stand-in for deploy/marie: records its arguments and names an archive.
    writeFileSync(join(dir, 'marie'), `#!/usr/bin/env bash\necho "$*" >> "${calls}"\necho "${dir}/marie-backup-x.tar.enc"\n`, 'utf8');
    chmodSync(join(dir, 'marie'), 0o755);
    const script = join(dir, 'proxmox', 'nightly-backup.sh');
    writeFileSync(script, readFileSync(join(REPO_ROOT, 'deploy/proxmox/nightly-backup.sh'), 'utf8'), 'utf8');
    const out = execFileSync('bash', [script], { env: { ...process.env, MARIE_ENV_FILE: envFile }, encoding: 'utf8', stdio: 'pipe' });
    // then the clean-up; stdout holds the path of the archive and nothing else
    expect(readFileSync(calls, 'utf8').trim().split('\n')).toEqual(['backup --scheduled', 'backup-cleanup']);
    expect(out.trim()).toBe(`${dir}/marie-backup-x.tar.enc`);
  });

  it('marie backup-cleanup removes what is older than the days, keeps the newest archive and reports the folder; without an answer it removes nothing', () => {
    const functions = /\n(# The folder the archives go to[\s\S]*?\n)backup\(\) \{/.exec(readFileSync(MARIE_SCRIPT, 'utf8'));
    expect(functions).not.toBeNull();
    const day = 86_400;
    const run = (answer: string, ages: Record<string, number>): { left: string[]; report: string; err: string } => {
      const dir = mkdtempSync(join(tmpdir(), 'marie cleanup-')); // a space in the path
      tempDirs.push(dir);
      const now = Math.floor(Date.now() / 1000);
      for (const [name, days] of Object.entries(ages)) {
        writeFileSync(join(dir, name), '12345', 'utf8');
        utimesSync(join(dir, name), now - days * day, now - days * day);
      }
      const reportFile = `${dir}-report`;
      tempDirs.push(reportFile);
      const result = spawnSync(
        'bash',
        [
          '-c',
          `set -euo pipefail
here=/nowhere project=p reportFile="$2" folderPath="$1"
die() { echo "$*" >&2; exit 1; }
setting() { [ "$1" != MARIE_BACKUP_DIR ] || echo "$folderPath"; }
start_postgres() { :; }
docker() { return 1; }
admin() { if [ "$1" = backup-keep-days ]; then ${answer}; else echo "$*" > "$reportFile"; fi; }
${functions![1]}
backup_cleanup`,
          '_',
          dir,
          reportFile,
        ],
        { encoding: 'utf8' },
      );
      expect(result.status, result.stderr).toBe(0);
      return { left: readdirSync(dir).sort(), report: readFileSync(reportFile, 'utf8').trim(), err: result.stderr };
    };
    const ages = { 'marie-backup-new.tar.enc': 0, 'marie-backup-six.tar': 6, 'marie-backup-eight.tar.enc': 8, 'marie-backup-old.tar': 400, 'something-else.tar.enc': 400 };
    const seven = run('echo 7', ages);
    expect(seven.left).toEqual(['marie-backup-new.tar.enc', 'marie-backup-six.tar', 'something-else.tar.enc']);
    // archives, bytes, newest, oldest, disk, free, same disk, what applies without a setting
    expect(seven.report).toMatch(/^backup-folder-report 2 10 \d{10} \d{10} [1-9]\d* \d+ unknown 30$/u);
    expect(run('echo 0', ages).left).toHaveLength(5);
    // the newest stays, however old it is
    expect(run('echo 7', { 'marie-backup-a.tar.enc': 50, 'marie-backup-b.tar.enc': 40 }).left).toEqual(['marie-backup-b.tar.enc']);
    expect(run('echo 7', {}).report).toMatch(/^backup-folder-report 0 0 0 0 /u);
    const unknown = run('return 1', ages);
    expect(unknown.left).toHaveLength(5);
    expect(unknown.err).toContain('nothing was removed');
  });

  it('marie backup --scheduled takes the exports along only when the setting says so, and an explicit --no-import wins', () => {
    const source = readFileSync(MARIE_SCRIPT, 'utf8');
    const argumentLoop = /\n(  target= unencrypted=[\s\S]*?\n  done)\n/.exec(source);
    const decision = /\n(  if \[ -n "\$scheduled" \][\s\S]*?\n  fi)\n  umask 077/.exec(source);
    expect(argumentLoop).not.toBeNull();
    expect(decision).not.toBeNull();
    const harness = (status: number): string => `
set -uo pipefail
die() { echo "$*" >&2; exit 1; }
admin() { return ${status}; }
${argumentLoop![1]}
${decision![1]}
echo "with_import=$with_import"
`;
    const run = (status: number, args: string[]): { out: string; err: string } => {
      const result = spawnSync('bash', ['-c', harness(status), '_', ...args], { encoding: 'utf8' });
      return { out: result.stdout.trim(), err: result.stderr };
    };
    expect(run(0, ['--scheduled']).out).toBe('with_import=1');
    expect(run(3, ['--scheduled']).out).toBe('with_import=');
    expect(run(3, ['--scheduled']).err).toBe('');
    const unknown = run(1, ['--scheduled']);
    expect(unknown.out).toBe('with_import=');
    expect(unknown.err).toContain('left out');
    expect(run(0, ['--scheduled', '--no-import']).out).toBe('with_import=');
    // a backup by hand does not ask at all
    expect(run(3, []).out).toBe('with_import=1');
  });

  it('cleanup leaves service stopped and staging directories intact when interrupted during swap', () => {
    const source = readFileSync(MARIE_SCRIPT, 'utf8');
    const match = /\n(work=[\s\S]*?\ncleanup\(\) \{[\s\S]*?\n\})\n/.exec(source);
    expect(match).not.toBeNull();
    const cleanupDef = match![1]!;

    const dir = mkdtempSync(join(tmpdir(), 'marie-cleanup-swap-'));
    tempDirs.push(dir);
    const composeCalls = join(dir, 'compose-calls');

    const harness = `
set -euo pipefail
${cleanupDef}
compose() { echo "$*" >> "${composeCalls}"; }
as_admin() { :; }
restore_new=".restore-new-99"
restore_staging=1
restore_stopped=1
restore_swapping=".restore-old-99"
cleanup
`;
    const stderr = execFileSync('bash', ['-c', harness], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    void stderr;
    const calls = existsSync(composeCalls) ? readFileSync(composeCalls, 'utf8') : '';
    expect(calls).not.toContain('rm -rf "/data/files/$RESTORE_NEW"');
    expect(calls).not.toContain('up -d marie');
  });
});
