/**
 * The server that starts while a restore is at a step where the installation is being replaced (`readActiveRestore`): it answers `GET /api/health`
 * and the status of the restore, 503 `maintenance` to everything else, and uses no database. The state of the job decides when the process ends
 * (see `RestoreMaintenance`); Docker then starts the real server.
 */
import { createServer, type Server } from 'node:http';
import { readJobState, type JobState } from '../backup-files.js';
import { sendJson } from './http.js';
import type { RestoreMaintenance } from './maintenance.js';

export async function startMaintenanceServer(options: {
  readonly directory: string;
  readonly maintenance: RestoreMaintenance;
  readonly state: JobState;
  readonly host: string;
  readonly port: number;
  readonly log: (line: string) => void;
}): Promise<Server> {
  const { maintenance, directory } = options;
  const server = createServer((req, res) => {
    maintenance.track(res);
    if (maintenance.gate(req, res)) return;
    const path = new URL(req.url ?? '/', 'http://x').pathname.replace(/\/+$/u, '');
    const status = /^\/api\/installation\/restore\/([0-9a-f-]{36})$/u.exec(path);
    if (path === '/api/health') {
      sendJson(res, 200, { status: 'ok' });
    } else if (status !== null) {
      void readJobState(directory, status[1] as string).then((job) => {
        if (job !== undefined && job.kind === 'restore') sendJson(res, 200, { job }, { 'Cache-Control': 'no-store' });
        else sendJson(res, 404, { error: { reason: 'not_found', message: 'No such restore.' } });
      });
    } else {
      sendJson(res, 404, { error: { reason: 'not_found', message: 'No such endpoint.' } });
    }
  });
  await maintenance.resume(options.state);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, resolve);
  });
  options.log(`MARIE is in maintenance on ${options.host}:${options.port}: a restore is replacing the installation`);
  return server;
}
