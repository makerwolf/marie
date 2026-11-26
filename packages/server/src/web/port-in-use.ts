import { execFileSync } from 'node:child_process';

/**
 * The process id that listens on a TCP port, if the system can tell (`lsof` on macOS and Linux). Best effort: undefined
 * when `lsof` is missing, the port is not found, or the answer is ambiguous.
 */
export function findListeningPid(port: number): number | undefined {
  try {
    const output = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
    const pids = [...new Set(output.split('\n').map((line) => line.trim()).filter((line) => /^\d+$/.test(line)))];
    return pids.length === 1 ? Number(pids[0]) : undefined;
  } catch {
    return undefined;
  }
}

/** The start-up error for a port that is taken: says that another MARIE server is probably running, and names the process if it can. */
export function portInUseError(host: string, port: number, lookup: (port: number) => number | undefined = findListeningPid): Error {
  const pid = lookup(port);
  const who = pid === undefined ? '' : ` The process listening there has the id ${pid}.`;
  return new Error(
    `Port ${port} on ${host} is already in use. Another MARIE server is probably running (or another program uses the port).${who} ` +
      'Stop it, or choose another port with MARIE_PORT.',
  );
}
