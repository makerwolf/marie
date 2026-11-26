/**
 * Development mode (`pnpm web:dev`): Vite serves the app and proxies /api to the real server, so the browser sees ONE
 * origin and the server's same-origin checks stay as strict as in production. Independent of the other spec: it works
 * whether or not the server has been set up.
 */
import { createServer as createNetServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import { expect, openApp, test } from './fixtures.ts';

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

test('the Vite dev server proxies the API as one origin; a request from another site is still refused', async ({ browser, harness }) => {
  const port = await freePort();
  const root = fileURLToPath(new URL('..', import.meta.url));
  process.env['MARIE_API_ORIGIN'] = harness.origin;
  const vite: ViteDevServer = await createServer({ root, configFile: `${root}/vite.config.ts`, logLevel: 'silent', server: { port, strictPort: true, host: 'localhost' } });
  await vite.listen();
  const dev = `http://localhost:${port}`;
  const { context, page } = await openApp(browser, harness);
  try {
    // The page itself comes from Vite; its API calls go through the proxy.
    await page.goto(`${dev}/journal`);
    await expect(page).toHaveURL(/\/(setup|sign-in)/u);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    // A state-changing request that the browser makes from the dev origin is accepted as same-origin: the answer is the
    // server's business answer (wrong token, or setup closed), not "cross_site_request".
    const answer = await page.evaluate(async () => {
      const response = await fetch('/api/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Marie-Request': '1' },
        body: JSON.stringify({ setupToken: 'x', email: 'a@example.test', displayName: 'A', password: 'x'.repeat(12), organizationName: 'O', country: 'AT' }),
      });
      return { status: response.status, reason: ((await response.json()) as { error: { reason: string } }).error.reason };
    });
    expect([403, 409]).toContain(answer.status);
    expect(['invalid_setup_token', 'setup_closed']).toContain(answer.reason);

    // The server's checks are untouched: a request that claims another origin is refused.
    const foreign = await context.request.post(`${dev}/api/setup`, {
      headers: { 'X-Marie-Request': '1', Origin: 'http://evil.example', 'Sec-Fetch-Site': 'cross-site' },
      data: { setupToken: 'x' },
    });
    expect(foreign.status()).toBe(403);
    expect(((await foreign.json()) as { error: { reason: string } }).error.reason).toBe('cross_site_request');
  } finally {
    await context.close();
    await vite.close();
    delete process.env['MARIE_API_ORIGIN'];
  }
});
