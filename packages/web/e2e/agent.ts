/**
 * An agent for the stories: the real OAuth flow with PKCE in a browser page (sign-in, second factor, consent), the token
 * exchange, and an MCP SDK client holding the token. The "redirect back to the agent" is a tiny server of the test.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Browser } from '@playwright/test';
import type { Owner } from './bootstrap.ts';
import { expect } from './fixtures.ts';
import type { Harness } from './harness.ts';

const CLIENT_ID = 'marie-local-agent';

export interface Agent {
  readonly client: Client;
  readonly token: string;
  readonly call: (name: string, args: Record<string, unknown>) => Promise<Record<string, any>>;
  close(): Promise<void>;
}

/** Connects an agent with the given scopes (all ticked on the consent page, as a person would tick them). */
export async function connectAgent(browser: Browser, harness: Harness, owner: Owner, scopes: readonly string[]): Promise<Agent> {
  const callback: Server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>callback</title>');
  });
  await new Promise<void>((resolve) => callback.listen(0, '127.0.0.1', resolve));
  const redirect = `http://127.0.0.1:${(callback.address() as AddressInfo).port}/callback`;
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const url = new URL(`${harness.origin}/oauth/auth`);
  for (const [key, value] of Object.entries({
    response_type: 'code', client_id: CLIENT_ID, redirect_uri: redirect, scope: scopes.join(' '), resource: `${harness.origin}/mcp`, state: 'agent', code_challenge: challenge, code_challenge_method: 'S256',
  })) url.searchParams.set(key, value);

  const context = await browser.newContext({ baseURL: harness.origin, locale: 'de-AT' });
  const page = await context.newPage();
  await page.goto(url.href);
  await page.getByLabel('E-Mail-Adresse').fill(owner.email);
  await page.getByLabel('Passwort').fill(owner.password);
  await page.getByRole('button', { name: 'Weiter' }).click();
  await page.getByLabel('Code').fill(harness.freshCode(owner.secret));
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Zugriff erlauben?' })).toBeVisible();
  for (const scope of scopes) await page.locator(`input[name="scope"][value="${scope}"]`).check();
  await page.getByRole('button', { name: 'Erlauben' }).click();
  await page.waitForURL((address) => address.href.startsWith(`${redirect}?`));
  const code = new URL(page.url()).searchParams.get('code') as string;
  await context.close();
  await new Promise((resolve) => callback.close(resolve));

  const response = await fetch(`${harness.origin}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: CLIENT_ID, code_verifier: verifier, resource: `${harness.origin}/mcp` }).toString(),
  });
  const body = (await response.json()) as { access_token?: string };
  expect(response.status, JSON.stringify(body)).toBe(200);
  const token = body.access_token as string;
  const client = new Client({ name: 'marie-e2e-agent', version: '0.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${harness.origin}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return {
    client,
    token,
    call: async (name, args) => (await client.callTool({ name, arguments: args })).structuredContent as Record<string, any>,
    close: async () => {
      await client.close().catch(() => undefined);
    },
  };
}
