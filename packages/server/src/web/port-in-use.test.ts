import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { findListeningPid, portInUseError } from './port-in-use.js';

describe('a port that is taken at start-up', () => {
  it('says that another MARIE server is probably running and names the process that listens, when the system can tell', async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const pid = findListeningPid(port);
      // lsof is missing on some systems: then the process is simply not named
      if (pid !== undefined) expect(pid).toBe(process.pid);
      const error = portInUseError('127.0.0.1', port);
      expect(error.message).toContain(`Port ${port} on 127.0.0.1 is already in use`);
      expect(error.message).toContain('Another MARIE server is probably running');
      expect(error.message).toContain('MARIE_PORT');
      if (pid !== undefined) expect(error.message).toContain(`id ${process.pid}`);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('does not invent a process id', () => {
    expect(portInUseError('0.0.0.0', 3940, () => undefined).message).not.toContain('process listening');
    expect(portInUseError('0.0.0.0', 3940, () => 4242).message).toContain('has the id 4242');
    expect(findListeningPid(1)).toBeUndefined();
  });
});
