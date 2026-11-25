/**
 * DEMO ONLY. Starts the MCP endpoint and the authorization server in one process.
 *
 *   MARIE_DEMO_PASSWORD=<12+ characters> pnpm --filter @marie/demo demo
 *
 * Optional: MARIE_DEMO_PORT (default 3918), MARIE_DEMO_DCR=1 (dynamic client
 * registration), nothing else. Listens on 127.0.0.1 only.
 */
import { startDemoApp } from './app.js';

const password = process.env['MARIE_DEMO_PASSWORD'];
if (password === undefined || password.length < 12) {
  console.error('MARIE_DEMO_PASSWORD must be set to a password of at least 12 characters (it is the demo user\'s login).');
  process.exit(1);
}

const port = Number(process.env['MARIE_DEMO_PORT'] ?? 3918);
const app = await startDemoApp({
  port,
  userPassword: password,
  log: (line) => console.log(line),
  ...(process.env['MARIE_DEMO_DCR'] === '1' && { dynamicClientRegistration: {} }),
});

console.log(`MCP endpoint:           ${app.resourceUrl}`);
console.log(`Authorization server:   ${app.issuer}`);
console.log(`Resource metadata:      ${app.origin}/.well-known/oauth-protected-resource/mcp`);
console.log(`Server metadata (8414): ${app.origin}/.well-known/oauth-authorization-server/oauth`);
console.log(`Pre-registered client:  marie-demo-client (public, PKCE S256, redirect http://127.0.0.1/callback with any port)`);
console.log(`Login:                  demo-user / the password from MARIE_DEMO_PASSWORD`);

function shutdown(): void {
  void app.stop().finally(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
