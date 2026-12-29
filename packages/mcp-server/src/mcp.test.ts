import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Actor, CommandDefinition } from '@marie/core';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { DEMO_ORG, DEMO_USER, createDemoNotes } from './test-notes.js';
import { createMarieMcpEndpoint, toToolResult, type CommandErrorReport, type McpAuthInfo, type McpHttpEndpoint } from './index.js';
import { createToolServer, inputSchemaFor, toolSchemasOf } from './tools.js';
import { guideSet } from './guides.js';
import { programNameOf } from './program.js';

// Tokens are random per run and obviously fake; nothing here is a secret.
const fakeToken = (label: string) => `fake-${label}-${randomUUID()}`;

interface Harness {
  readonly url: URL;
  readonly origin: string;
  readonly demo: ReturnType<typeof createDemoNotes>;
  readonly tokens: { read: string; write: string; auto: string; foreign: string; expired: string };
  readonly metadataUrl: string;
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

function agent(id: string, scopes: string[], autoApprove: string[] = []): Actor {
  return {
    type: 'agent',
    id,
    onBehalfOfUserId: DEMO_USER,
    grantId: `grant-${id}`,
    scopes: new Set(scopes),
    ...(autoApprove.length > 0 && { autoApprove: new Set(autoApprove) }),
  };
}

async function start(errorHooks: { onError?: (error: Error) => void; onCommandError?: (report: CommandErrorReport) => void; programOf?: (caller: McpAuthInfo, reported: string) => Promise<string | undefined> } = {}): Promise<Harness> {
  const demo = createDemoNotes();
  let endpoint: McpHttpEndpoint | undefined;
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => endpoint?.listener(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  const resourceUrl = `${origin}/mcp`;

  const tokens = {
    read: fakeToken('read'),
    write: fakeToken('write'),
    auto: fakeToken('auto'),
    foreign: fakeToken('foreign'),
    expired: fakeToken('expired'),
  };
  const future = Math.floor(Date.now() / 1000) + 3600;
  const base = { organizationId: DEMO_ORG, clientId: 'test-client', expiresAt: future, audience: resourceUrl };
  const store = new Map<string, McpAuthInfo>([
    [tokens.read, { ...base, actor: agent('reader', ['notes:read']) }],
    [tokens.write, { ...base, actor: agent('writer', ['notes:read', 'notes:write', 'notes:post']) }],
    [
      tokens.auto,
      { ...base, actor: agent('auto', ['notes:read', 'notes:write', 'notes:post'], ['demo.notes.post', 'demo.notes.seal']) },
    ],
    // A token issued for some other resource must not work here (RFC 8707).
    [tokens.foreign, { ...base, audience: 'https://other.example/mcp', actor: agent('foreign', ['notes:read']) }],
    [tokens.expired, { ...base, expiresAt: Math.floor(Date.now() / 1000) - 10, actor: agent('old', ['notes:read']) }],
  ]);

  endpoint = createMarieMcpEndpoint({
    registry: demo.registry,
    executor: demo.executor,
    resourceUrl,
    authorizationServers: ['https://auth.example.test'],
    allowedHosts: ['127.0.0.1', 'localhost'],
    authenticate: async (token) => store.get(token) ?? null,
    ...errorHooks,
  });
  cleanups.push(async () => {
    await endpoint?.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  return {
    url: new URL(resourceUrl),
    origin,
    demo,
    tokens,
    metadataUrl: `${origin}/.well-known/oauth-protected-resource/mcp`,
  };
}

async function connect(harness: Harness, token: string): Promise<Client> {
  const client = new Client({ name: 'marie-test', version: '0.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(
    new StreamableHTTPClientTransport(harness.url, { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
  );
  cleanups.push(() => client.close());
  return client;
}

/** A raw 2026-07-28 request, for the cases the SDK client would never produce. */
function rpc(method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const meta = {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientInfo': { name: 'raw', version: '0' },
    'io.modelcontextprotocol/clientCapabilities': {},
  };
  const name = typeof params['name'] === 'string' ? { 'mcp-name': params['name'] } : {};
  return {
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': method,
      ...name,
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: meta } }),
  };
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
// `guide.read` and `approval.status` belong to every caller and are no commands; the command lists below leave them out.
const OWN_TOOLS = new Set(['guide.read', 'approval.status']);
const toolNames = async (client: Client) => (await client.listTools()).tools.map((tool) => tool.name).filter((name) => !OWN_TOOLS.has(name));

describe('tool list', () => {
  it('shows a read-only token only the read tool', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.read);
    expect(await toolNames(client)).toEqual(['demo.notes.list']);
  });

  it('shows a write token every tool, with schemas and annotations from the registry', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.write);
    const tools = (await client.listTools()).tools.filter((tool) => !OWN_TOOLS.has(tool.name));
    expect(tools.map((tool) => tool.name)).toEqual([
      'demo.notes.add',
      'demo.notes.list',
      'demo.notes.post',
      'demo.notes.remove',
      'demo.notes.reverse',
      'demo.notes.seal',
    ]);
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    expect(byName['demo.notes.list']?.annotations).toMatchObject({ readOnlyHint: true });
    expect(byName['demo.notes.add']?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName['demo.notes.post']?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName['demo.notes.seal']?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(byName['demo.notes.add']?.description).toBe('Add a draft note.');
    expect(byName['demo.notes.add']?.inputSchema).toMatchObject({
      type: 'object',
      properties: { text: { type: 'string', minLength: 1, maxLength: 200 } },
      required: ['text'],
    });
    // The output schema allows the command's own result and the confirmation notice.
    const output = byName['demo.notes.post']?.outputSchema as { anyOf: Array<{ properties: Record<string, unknown> }> };
    expect(output.anyOf).toHaveLength(2);
    expect(output.anyOf[1]?.properties).toHaveProperty('pendingActionId');
    expect(output.anyOf[1]?.properties).toHaveProperty('preview');
  });
});

describe('schemas', () => {
  // The SDK's validator compiles every schema object it is given and keeps the compiled code for good. A tool server
  // is built per request, so the schema objects must be the same ones every time, or the server grows per request.
  it('makes the schemas of a command once, however many tool servers are built', () => {
    const demo = createDemoNotes();
    const scopes = new Set(demo.registry.list().map((command) => command.scope));
    const commands = demo.registry.listFor(scopes, { channel: 'mcp', actorType: 'agent' });
    expect(commands.length).toBeGreaterThan(0);
    const first = commands.map((command) => toolSchemasOf(command));
    const auth: McpAuthInfo = { clientId: 'test', audience: 'http://127.0.0.1/mcp', expiresAt: Math.floor(Date.now() / 1000) + 600, organizationId: DEMO_ORG, actor: { type: 'agent', id: 'writer', scopes } };
    for (let i = 0; i < 3; i += 1) createToolServer(auth, { registry: demo.registry, executor: demo.executor, serverName: 'marie', serverVersion: '0.0.0', clock: () => new Date() });
    const again = demo.registry.listFor(scopes, { channel: 'mcp', actorType: 'agent' }).map((command) => toolSchemasOf(command));
    again.forEach((schemas, index) => {
      expect(schemas.inputSchema).toBe(first[index]?.inputSchema);
      expect(schemas.outputSchema).toBe(first[index]?.outputSchema);
    });
  });
});

describe('tool calls', () => {
  it('runs a read command', async () => {
    const h = await start();
    h.demo.notes.push({ id: 1, text: 'seeded', state: 'draft' });
    const client = await connect(h, h.tokens.read);
    const result = await client.callTool({ name: 'demo.notes.list', arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ notes: [{ id: 1, text: 'seeded', state: 'draft' }] });
  });

  it('executes a draft command and audits it as agent / mcp', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.write);
    const result = await client.callTool({ name: 'demo.notes.add', arguments: { text: 'hello' } });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ id: 1 });
    expect(h.demo.notes).toEqual([{ id: 1, text: 'hello', state: 'draft' }]);

    const events = h.demo.audit.events(DEMO_ORG);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      command: 'demo.notes.add',
      actorType: 'agent',
      actorId: 'writer',
      onBehalfOfUserId: DEMO_USER,
      grantId: 'grant-writer',
      channel: 'mcp',
    });
  });

  it('holds a book command for confirmation, then runs it after approval', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.write);
    await client.callTool({ name: 'demo.notes.add', arguments: { text: 'to post' } });

    const result = await client.callTool({ name: 'demo.notes.post', arguments: { id: 1 } });
    // A normal result, not an error and not a protocol failure.
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      status: 'confirmation_required',
      preview: { wouldPost: { id: 1, text: 'to post' }, stateBefore: 'draft', stateAfter: 'posted' },
    });
    const { pendingActionId } = result.structuredContent as { pendingActionId: string };
    expect(pendingActionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(h.demo.pending.get(pendingActionId)?.preview).toMatchObject({ wouldPost: { id: 1 } });
    expect(h.demo.notes[0]?.state).toBe('draft');
    expect(h.demo.audit.events(DEMO_ORG).map((event) => event.command)).toEqual(['demo.notes.add']);

    const approved = await h.demo.executor.approve(pendingActionId, {
      actor: { type: 'user', id: DEMO_USER, scopes: new Set(h.demo.registry.list().map((command) => command.scope)) },
      channel: 'ui',
      organizationId: DEMO_ORG,
      now: new Date(),
    });
    expect(approved.status).toBe('executed');
    expect(h.demo.notes[0]?.state).toBe('posted');
    expect(h.demo.audit.events(DEMO_ORG).at(-1)).toMatchObject({
      command: 'demo.notes.post',
      actorType: 'agent',
      channel: 'mcp',
      confirmedByUserId: DEMO_USER,
      pendingActionId,
    });
  });

  it('does not queue a booking whose preview fails, and says why', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.write);
    const result = await client.callTool({ name: 'demo.notes.post', arguments: { id: 42 } });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('preview_failed (not_found): No note 42');
    expect(h.demo.pending.list(DEMO_ORG)).toEqual([]);
  });

  it('leaves the preview out when the command defines none', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.write);
    const result = await client.callTool({ name: 'demo.notes.seal', arguments: {} });
    expect(result.structuredContent).toMatchObject({ status: 'confirmation_required' });
    expect(result.structuredContent).not.toHaveProperty('preview');
  });

  it('runs a book command at once when the grant auto-approves it', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.auto);
    await client.callTool({ name: 'demo.notes.add', arguments: { text: 'quick' } });
    const result = await client.callTool({ name: 'demo.notes.post', arguments: { id: 1 } });
    expect(result.structuredContent).toEqual({ id: 1, state: 'posted' });
  });

  it('still asks for confirmation on an irreversible command listed in autoApprove', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.auto);
    const result = await client.callTool({ name: 'demo.notes.seal', arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ status: 'confirmation_required' });
    expect(h.demo.audit.events(DEMO_ORG)).toHaveLength(0);
  });

  it('answers invalid input with isError and does not run the command', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.write);
    for (const args of [{ text: '' }, { text: 5 }, {}]) {
      const result = await client.callTool({ name: 'demo.notes.add', arguments: args });
      expect(result.isError).toBe(true);
    }
    expect(h.demo.notes).toHaveLength(0);
    expect(h.demo.audit.events(DEMO_ORG)).toHaveLength(0);
  });

  it('reports a rule that refused the command as isError with its code and message', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.write);
    const result = await client.callTool({ name: 'demo.notes.remove', arguments: { id: 99 } });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: 'not_found: No note 99' }]);
  });

  it('never shows an agent the message of an unexpected error, only a fixed text with a short reference', async () => {
    const reports: CommandErrorReport[] = [];
    const h = await start({ onCommandError: (report) => reports.push(report) });
    const spy = vi.spyOn(h.demo.executor, 'execute').mockRejectedValue(new Error('select * from secret_table: connection refused by 10.0.0.7'));
    try {
      const client = await connect(h, h.tokens.write);
      const result = await client.callTool({ name: 'demo.notes.add', arguments: { text: 'x' } });
      expect(result.isError).toBe(true);
      const text = JSON.stringify(result.content);
      expect(text).toContain('internal_error');
      expect(text).not.toMatch(/secret_table|10\.0\.0\.7|connection refused|Error/);

      // The reference in the agent's text is the one the operator's hook received, with command and error.
      expect(reports).toHaveLength(1);
      const [report] = reports as [CommandErrorReport];
      expect(report.ref).toMatch(/^[0-9a-f]{8}$/);
      expect(report.command).toBe('demo.notes.add');
      expect(report.error.message).toContain('secret_table');
      expect(result.content).toEqual([
        { type: 'text', text: `internal_error (ref ${report.ref}): The command failed unexpectedly. Nothing was changed. Try again later or tell the user.` },
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it('gives every unexpected error its own reference and falls back to onError without an onCommandError hook', async () => {
    const errors: Error[] = [];
    const h = await start({ onError: (error) => errors.push(error) });
    const spy = vi.spyOn(h.demo.executor, 'execute').mockRejectedValue(new Error('boom'));
    try {
      const client = await connect(h, h.tokens.write);
      const refs = new Set<string>();
      for (let i = 0; i < 3; i += 1) {
        const result = await client.callTool({ name: 'demo.notes.add', arguments: { text: 'x' } });
        refs.add(/ref ([0-9a-f]{8})/.exec(JSON.stringify(result.content))?.[1] ?? 'missing');
      }
      expect(refs.size).toBe(3);
      expect(refs.has('missing')).toBe(false);
      expect(errors.map((error) => error.message)).toEqual(['boom', 'boom', 'boom']);
    } finally {
      spy.mockRestore();
    }
  });

  it('writes a domain error as "<code>: <message>"', () => {
    expect(toToolResult({ status: 'rejected', reason: 'domain_error', code: 'tax_code_not_valid', details: 'Line 1: tax code X is not valid on the date of this booking.' }, 'booking.record_expense')).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'tax_code_not_valid: Line 1: tax code X is not valid on the date of this booking.' }],
    });
  });
});

describe('scope enforcement', () => {
  it('answers a call to a tool outside the token scopes with a 403 step-up challenge', async () => {
    const h = await start();
    const request = rpc('tools/call', { name: 'demo.notes.add', arguments: { text: 'sneaky' } });
    const response = await fetch(h.url, { method: 'POST', ...request, headers: { ...request.headers, ...bearer(h.tokens.read) } });
    expect(response.status).toBe(403);
    const challenge = response.headers.get('www-authenticate') ?? '';
    expect(challenge).toContain('error="insufficient_scope"');
    expect(challenge).toContain('scope="notes:write"');
    expect(challenge).toContain(`resource_metadata="${h.metadataUrl}"`);
    expect(h.demo.notes).toHaveLength(0);
  });

  it('makes the SDK client fail on that call', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.read);
    await expect(client.callTool({ name: 'demo.notes.post', arguments: { id: 1 } })).rejects.toThrow();
    expect(h.demo.audit.events(DEMO_ORG)).toHaveLength(0);
  });

  it('refuses HUMAN_ONLY_SCOPES and non-MCP channel tools with 403 forbidden without a step-up challenge', async () => {
    const h = await start();
    const { defineCommand } = await import('@marie/core');
    const { z } = await import('zod');
    h.demo.registry.register(
      defineCommand({
        name: 'demo.agents.list',
        description: 'Human only',
        input: z.object({}),
        output: z.object({ ok: z.boolean() }),
        scope: 'agents:read',
        risk: 'read',
        handler: () => ({ ok: true }),
      }),
    );
    h.demo.registry.register(
      defineCommand({
        name: 'demo.job.only',
        description: 'Job only',
        input: z.object({}),
        output: z.object({ ok: z.boolean() }),
        scope: 'notes:read',
        risk: 'read',
        channels: ['job'],
        handler: () => ({ ok: true }),
      }),
    );

    const client = await connect(h, h.tokens.write);
    const listed = await toolNames(client);
    expect(listed).not.toContain('demo.agents.list');
    expect(listed).not.toContain('demo.job.only');

    for (const tool of ['demo.agents.list', 'demo.job.only']) {
      const request = rpc('tools/call', { name: tool, arguments: {} });
      const response = await fetch(h.url, { method: 'POST', ...request, headers: { ...request.headers, ...bearer(h.tokens.read) } });
      expect(response.status).toBe(403);
      expect(response.headers.get('www-authenticate')).toBeNull();
      expect(await response.json()).toMatchObject({ error: 'forbidden' });
    }
  });
});

describe('HTTP layer', () => {
  it('answers 401 with a resource_metadata challenge when there is no token', async () => {
    const h = await start();
    const request = rpc('tools/list');
    const response = await fetch(h.url, { method: 'POST', ...request });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toMatch(/^Bearer /);
    expect(response.headers.get('www-authenticate')).toContain(`resource_metadata="${h.metadataUrl}"`);
  });

  it('answers 401 for an unknown, expired or foreign-audience token', async () => {
    const h = await start();
    for (const token of ['not-a-known-token', h.tokens.expired, h.tokens.foreign]) {
      const request = rpc('tools/list');
      const response = await fetch(h.url, { method: 'POST', ...request, headers: { ...request.headers, ...bearer(token) } });
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toContain('error="invalid_token"');
      expect(response.headers.get('www-authenticate')).toContain(`resource_metadata="${h.metadataUrl}"`);
    }
  });

  it('refuses a non-Bearer scheme', async () => {
    const h = await start();
    const request = rpc('tools/list');
    const response = await fetch(h.url, {
      method: 'POST',
      ...request,
      headers: { ...request.headers, authorization: `Basic ${Buffer.from('a:b').toString('base64')}` },
    });
    expect(response.status).toBe(401);
  });

  it('answers 403 for an Origin that is not allowed, even with a valid token', async () => {
    const h = await start();
    const request = rpc('tools/list');
    const response = await fetch(h.url, {
      method: 'POST',
      ...request,
      headers: { ...request.headers, ...bearer(h.tokens.read), origin: 'https://evil.example' },
    });
    expect(response.status).toBe(403);
  });

  it('lets an allowed Origin through', async () => {
    const h = await start();
    const request = rpc('tools/list');
    const response = await fetch(h.url, {
      method: 'POST',
      ...request,
      headers: { ...request.headers, ...bearer(h.tokens.read), origin: 'http://localhost:5173' },
    });
    expect(response.status).toBe(200);
  });

  it('answers GET and DELETE with 405', async () => {
    const h = await start();
    for (const method of ['GET', 'DELETE', 'PUT']) {
      const response = await fetch(h.url, { method, headers: bearer(h.tokens.read) });
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
    }
  });

  it('refuses a request whose Host header is not allowed (DNS rebinding)', async () => {
    const h = await start();
    // fetch() forbids overriding Host, so go through node:http.
    const { request } = await import('node:http');
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        h.url,
        { method: 'POST', headers: { host: 'rebind.example', ...rpc('tools/list').headers, ...bearer(h.tokens.read) } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end(rpc('tools/list').body);
    });
    expect(status).toBe(403);
  });

  it('serves Protected Resource Metadata at the plain and the path-suffixed URL', async () => {
    const h = await start();
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      const response = await fetch(`${h.origin}${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(await response.json()).toEqual({
        resource: h.url.href,
        authorization_servers: ['https://auth.example.test'],
        scopes_supported: ['notes:post', 'notes:read', 'notes:write'],
        bearer_methods_supported: ['header'],
        resource_name: 'marie',
      });
    }
  });

  it('answers 404 for other paths', async () => {
    const h = await start();
    expect((await fetch(`${h.origin}/elsewhere`, { method: 'POST' })).status).toBe(404);
  });

  it('leaves the 2026-07-28 header checks to the SDK: a mismatched Mcp-Method is a 400', async () => {
    const h = await start();
    const request = rpc('tools/list', {}, { 'mcp-method': 'tools/call' });
    const response = await fetch(h.url, { method: 'POST', ...request, headers: { ...request.headers, ...bearer(h.tokens.read) } });
    expect(response.status).toBe(400);
  });

  it('does not serve requests without the 2026-07-28 envelope (no 2025-era fallback)', async () => {
    const h = await start();
    const response = await fetch(h.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...bearer(h.tokens.read),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(400);
  });
});

describe('agent guides (ADR-0058)', () => {
  const guides = guideSet();

  it('sends instructions with the core rules and every guide name', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.read);
    const instructions = client.getInstructions() ?? '';
    expect(instructions).toContain('confirmation_required');
    expect(instructions).toContain('journal.post');
    expect(instructions).toContain('cents');
    expect(instructions.length).toBeLessThan(5000);
    for (const name of guides.names) expect(instructions).toContain(`\`${name}\``);
    expect(instructions).toContain('marie://guides/');
    expect(instructions).toContain('guide.read');
  });

  it('lists and reads a guide as a resource, for a token with one read scope', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.read);
    const { resources } = await client.listResources();
    expect(resources.map((resource) => resource.uri).sort()).toEqual(guides.names.map((name) => `marie://guides/${name}`).sort());
    expect(resources[0]?.mimeType).toBe('text/markdown');
    const read = await client.readResource({ uri: 'marie://guides/basics' });
    expect(read.contents[0]).toMatchObject({ mimeType: 'text/markdown' });
    expect((read.contents[0] as { text: string }).text).toBe(guides.byName.get('basics')?.text);
  });

  it('serves a guide as a prompt', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.read);
    const { prompts } = await client.listPrompts();
    expect(prompts.map((prompt) => prompt.name).sort()).toEqual([...guides.names].sort());
    const prompt = await client.getPrompt({ name: 'booking' });
    expect(prompt.messages).toHaveLength(1);
    expect(prompt.messages[0]?.role).toBe('user');
    expect(prompt.messages[0]?.content).toMatchObject({ type: 'text', text: guides.byName.get('booking')?.text });
  });

  it('reads a guide with the tool guide.read and refuses an unknown name', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.read);
    const tool = (await client.listTools()).tools.find((candidate) => candidate.name === 'guide.read');
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true });
    const ok = await client.callTool({ name: 'guide.read', arguments: { name: 'import' } });
    expect(ok.isError).toBeFalsy();
    expect(ok.content).toEqual([{ type: 'text', text: guides.byName.get('import')?.text }]);
    const refused = await client.callTool({ name: 'guide.read', arguments: { name: 'nope' } });
    expect(refused.isError).toBe(true);
    // Reading a guide writes no audit event.
    expect(h.demo.audit.events(DEMO_ORG)).toEqual([]);
  });

  it('offers no guides to a caller without a verified token', async () => {
    const h = await start();
    const response = await fetch(h.url, { method: 'POST', ...rpc('tools/list', {}), });
    expect(response.status).toBe(401);
  });

  it('refuses a registry that has a command named guide.read', () => {
    const demo = createDemoNotes();
    const auth: McpAuthInfo = { clientId: 'test', audience: 'http://127.0.0.1/mcp', expiresAt: Math.floor(Date.now() / 1000) + 600, organizationId: DEMO_ORG, actor: { type: 'agent', id: 'a', scopes: new Set(['notes:read']) } };
    const clashing = { list: () => [{ name: 'guide.read' }], listFor: () => [] } as unknown as typeof demo.registry;
    expect(() => createToolServer(auth, { registry: clashing, executor: demo.executor, serverName: 'marie', serverVersion: '0', clock: () => new Date() })).toThrow(/guide\.read/);
  });
});

describe('approval dialogue', () => {
  const owner = (h: Harness) => ({
    actor: { type: 'user' as const, id: DEMO_USER, scopes: new Set(h.demo.registry.list().map((command) => command.scope)) },
    channel: 'ui' as const,
    organizationId: DEMO_ORG,
    now: new Date(),
  });
  const inputOf = async (client: Client, name: string) =>
    (await client.listTools()).tools.find((tool) => tool.name === name)?.inputSchema as { properties?: Record<string, unknown>; required?: string[] };

  it('asks a reason on commands that can wait, and on no other', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.write);
    for (const name of ['demo.notes.post', 'demo.notes.seal']) {
      const schema = await inputOf(client, name);
      expect(schema.properties?.['approvalReason']).toMatchObject({ type: 'string', minLength: 1, maxLength: 500 });
      expect(schema.required ?? []).not.toContain('approvalReason');
    }
    for (const name of ['demo.notes.list', 'demo.notes.add']) expect((await inputOf(client, name)).properties?.['approvalReason']).toBeUndefined();
  });

  it('takes the model and the program beside the input: the model from the agent, the program from the request', async () => {
    const h = await start({ programOf: async (_caller, reported) => reported });
    const client = await connect(h, h.tokens.write);
    expect((await inputOf(client, 'demo.notes.post')).properties?.['agentModel']).toMatchObject({ type: 'string', maxLength: 100 });
    for (const name of ['demo.notes.list', 'demo.notes.add']) expect((await inputOf(client, name)).properties?.['agentModel']).toBeUndefined();
    await client.callTool({ name: 'demo.notes.add', arguments: { text: 'to post' } });
    const post = async (more: Record<string, unknown>) => {
      const held = await client.callTool({ name: 'demo.notes.post', arguments: { id: 1, ...more } });
      return h.demo.pending.get((held.structuredContent as { pendingActionId: string }).pendingActionId);
    };
    const named = await post({ agentModel: ' Claude\nOpus 5.6 ' });
    expect(named?.requestedBy).toMatchObject({ program: 'marie-test', model: 'Claude Opus 5.6' });
    expect(named?.input).toEqual({ id: 1 });
    expect((await post({}))?.requestedBy.model).toBeUndefined();
  });

  it('asks the model also where a draft entry is left behind, and beside a reason field of the command', () => {
    const properties = (more: Record<string, unknown>) =>
      Object.keys((inputSchemaFor({ name: 'demo.x', input: z.object({ id: z.string() }), output: z.object({}), ...more } as unknown as CommandDefinition) as { properties: object }).properties);
    expect(properties({ risk: 'draft', inverse: 'journal.draft.discard' })).toEqual(['id', 'agentModel']);
    expect(properties({ risk: 'draft', inverse: 'demo.undo' })).toEqual(['id']);
    expect(properties({ risk: 'irreversible', approvalReasonField: 'id' })).toEqual(['id', 'agentModel']);
  });

  it('knows a program by its title, by a technical name and behind the bridge', () => {
    expect(programNameOf({ name: 'claude-code', title: 'Claude Code' })).toBe('Claude Code');
    expect(programNameOf({ name: 'claude-code' })).toBe('Claude Code');
    expect(programNameOf({ name: 'claude-ai (via mcp-remote 0.18.1)' })).toBe('Claude');
    expect(programNameOf({ name: 'My tool' })).toBe('My tool');
    expect(programNameOf(undefined)).toBeUndefined();
  });

  it('leaves a command with a reason field of its own alone, and refuses one that uses the name otherwise', () => {
    const command = (name: string, more: Record<string, unknown>) =>
      ({ name, risk: 'book', input: z.object({ id: z.string(), description: z.string().optional() }), output: z.object({}), ...more }) as unknown as CommandDefinition;
    const properties = (definition: CommandDefinition) => Object.keys((inputSchemaFor(definition) as { properties: object }).properties);
    expect(properties(command('journal.reverse', { approvalReasonField: 'description' }))).toEqual(['id', 'description', 'agentModel']);
    expect(properties(command('journal.post', {}))).toContain('approvalReason');
    expect(() => inputSchemaFor(command('demo.clash', { input: z.object({ approvalReason: z.string() }) }))).toThrow(/approvalReason/);
  });

  it('stores the reason beside the input, not in it, and tells the agent what became of the action', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.write);
    await client.callTool({ name: 'demo.notes.add', arguments: { text: 'to post' } });
    const held = await client.callTool({ name: 'demo.notes.post', arguments: { id: 1, approvalReason: ' The receipt says so. ' } });
    const { pendingActionId, message } = held.structuredContent as { pendingActionId: string; message: string };
    expect(message).toContain('approval.status');
    const stored = h.demo.pending.get(pendingActionId);
    expect(stored?.reason).toBe('The receipt says so.');
    expect(stored?.input).toEqual({ id: 1 });

    await h.demo.executor.decline(pendingActionId, owner(h), { note: 'Wrong note.' });
    const status = await client.callTool({ name: 'approval.status', arguments: { pendingActionIds: [pendingActionId] } });
    expect(status.isError).toBeFalsy();
    expect(status.structuredContent).toEqual({
      actions: [
        {
          pendingActionId,
          command: 'demo.notes.post',
          targetId: null,
          status: 'rejected',
          requestedAt: expect.any(String),
          decidedAt: expect.any(String),
          reason: 'The receipt says so.',
          declineNote: 'Wrong note.',
          origin: 'request',
        },
      ],
    });
    expect((await client.callTool({ name: 'approval.status', arguments: { status: 'pending' } })).structuredContent).toEqual({ actions: [] });
    // Another grant sees nothing of it.
    const other = await connect(h, h.tokens.auto);
    expect((await other.callTool({ name: 'approval.status', arguments: {} })).structuredContent).toEqual({ actions: [] });
  });

  it('runs an auto-approved command that names a reason', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.auto);
    await client.callTool({ name: 'demo.notes.add', arguments: { text: 'quick' } });
    const result = await client.callTool({ name: 'demo.notes.post', arguments: { id: 1, approvalReason: 'Plain.' } });
    expect(result.structuredContent).toEqual({ id: 1, state: 'posted' });
    expect(h.demo.audit.events(DEMO_ORG).at(-1)?.input).toEqual({ id: 1 });
  });

  it('offers approval.status with the same schema object in every tool server', async () => {
    const h = await start();
    const client = await connect(h, h.tokens.read);
    const tool = (await client.listTools()).tools.find((candidate) => candidate.name === 'approval.status');
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true });
    const demo = createDemoNotes();
    const auth: McpAuthInfo = { clientId: 'test', audience: 'http://127.0.0.1/mcp', expiresAt: Math.floor(Date.now() / 1000) + 600, organizationId: DEMO_ORG, actor: agent('a', ['notes:read']) };
    const spy = vi.spyOn(McpServer.prototype, 'registerTool');
    for (let i = 0; i < 2; i += 1) createToolServer(auth, { registry: demo.registry, executor: demo.executor, serverName: 'marie', serverVersion: '0', clock: () => new Date() });
    const configs = spy.mock.calls.filter((call) => call[0] === 'approval.status').map((call) => (call[1] as { inputSchema: unknown }).inputSchema);
    spy.mockRestore();
    expect(configs).toHaveLength(2);
    expect(configs[0]).toBe(configs[1]);
  });
});
