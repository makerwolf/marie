import { describe, expect, it } from 'vitest';
import { createCommandRegistry } from '../commands.js';
import { OWNER_ONLY_SCOPES, buildCatalog, roleScopes } from './catalog.js';
import { ConfigError, readServeConfig } from './config.js';

const { registry } = createCommandRegistry();

describe('roles to scopes', () => {
  const { scopes, mixed } = roleScopes(registry);
  const all = new Set(registry.list().map((command) => command.scope));

  it('gives owners every scope of the registry and members all but the owner-only ones', () => {
    expect(scopes.get('owner')).toEqual(all);
    expect([...(scopes.get('member') as Set<string>)].sort()).toEqual([...all].filter((scope) => !OWNER_ONLY_SCOPES.has(scope)).sort());
    expect(scopes.get('member')?.has('file_access:read')).toBe(false);
    expect(scopes.get('owner')?.has('file_access:read')).toBe(true);
  });

  it('gives the read-only accountant only scopes of which every command is a read', () => {
    const readOnly = scopes.get('accountant_readonly') as Set<string>;
    expect(readOnly.size).toBeGreaterThan(0);
    for (const command of registry.list()) {
      if (readOnly.has(command.scope) && command.scope !== 'agents:write') expect(command.risk, command.name).toBe('read');
    }
    // and the commands that change anything are all out of reach
    // (the one exception: disconnecting one's own agents is allowed to everybody)
    for (const command of registry.list().filter((c) => c.risk !== 'read' && c.scope !== 'agents:write')) expect(readOnly.has(command.scope), command.name).toBe(false);
    expect([...readOnly].sort()).toEqual(['agents:read', 'agents:write', 'audit:read', 'bank:read', 'contacts:read', 'estimates:read', 'files:read', 'import:read', 'invoices:read', 'items:read', 'ledger:read', 'receipts:read']);
  });

  it('finds no scope that mixes reads and writes in the registry (such a scope would be left out and listed here)', () => {
    expect(mixed).toEqual([]);
  });

  it('would leave out a mixed scope and report it', () => {
    const copy = createCommandRegistry().registry;
    copy.register({
      name: 'probe.read',
      description: 'x',
      input: registry.get('account.list')?.input as never,
      output: registry.get('account.list')?.output as never,
      scope: 'ledger:write',
      risk: 'read',
      handler: () => ({}),
    });
    const result = roleScopes(copy);
    expect(result.mixed).toEqual(['ledger:write']);
    expect(result.scopes.get('accountant_readonly')?.has('ledger:write')).toBe(false);
  });
});

describe('command catalog', () => {
  it('is deterministic, sorted, versioned by a hash and carries both schemas, risk and scope', () => {
    const owner = roleScopes(registry).scopes.get('owner') as Set<string>;
    const first = buildCatalog(registry, owner);
    const second = buildCatalog(createCommandRegistry().registry, owner);
    expect(second).toEqual(first);
    expect(first.version).toMatch(/^[0-9a-f]{16}$/u);
    const names = first.commands.map((command) => command.name);
    expect(names).toEqual([...names].sort());
    expect(names).not.toContain('receipt.store_extraction');
    const capture = first.commands.find((command) => command.name === 'receipt.capture');
    expect(capture).toMatchObject({ scope: 'receipts:write', risk: 'draft', inverse: 'receipt.reject' });
    expect(capture?.input).toMatchObject({ type: 'object', required: expect.arrayContaining(['fileName', 'contentBase64']) });
    const statementUpload = first.commands.find((command) => command.name === 'bank_statement.upload');
    expect(statementUpload?.input).toMatchObject({ type: 'object', required: expect.arrayContaining(['fileName', 'contentBase64', 'bankAccountId']) });
    expect(capture?.output).toMatchObject({ type: 'object' });
    expect(JSON.stringify(first)).not.toContain('$schema');
  });

  it('lists only what the caller may use, and the version differs with the list', () => {
    const roles = roleScopes(registry).scopes;
    const owner = buildCatalog(registry, roles.get('owner') as Set<string>);
    const accountant = buildCatalog(registry, roles.get('accountant_readonly') as Set<string>);
    expect(accountant.commands.length).toBeLessThan(owner.commands.length);
    expect(accountant.commands.filter((command) => command.risk !== 'read').map((command) => command.name)).toEqual(['agent.revoke_grant']);
    expect(accountant.version).not.toBe(owner.version);
  });
});

describe('configuration from the environment', () => {
  const env = { MARIE_DATABASE_URL: 'postgres://marie_app:x@localhost/marie' };

  it('has safe defaults: loopback, port 3940, 20 MB, four hours idle, seven days', () => {
    expect(readServeConfig(env, '/repo')).toMatchObject({
      host: '127.0.0.1',
      port: 3940,
      maxFileBytes: 20 * 1024 * 1024,
      trustedProxies: 0,
      idleSeconds: 4 * 3600,
      absoluteSeconds: 7 * 86_400,
      publicOrigin: undefined,
      webDirectory: undefined,
      fileDirectory: '/repo/.data/files',
      mailAllowPrivateAddresses: false,
    });
  });

  it('reads the settings and refuses unusable ones', () => {
    expect(readServeConfig({ ...env, MARIE_PUBLIC_ORIGIN: 'https://marie.example', MARIE_PORT: '8080', MARIE_BIND: '0.0.0.0', MARIE_TRUSTED_PROXIES: '1', MARIE_WEB_DIR: '/srv/web', MARIE_MAIL_ALLOW_PRIVATE_ADDRESSES: '1' }, '/repo')).toMatchObject({
      publicOrigin: 'https://marie.example',
      port: 8080,
      host: '0.0.0.0',
      trustedProxies: 1,
      webDirectory: '/srv/web',
      mailAllowPrivateAddresses: true,
    });
    expect(readServeConfig({ ...env, MARIE_MAIL_ALLOW_PRIVATE_ADDRESSES: '0' }, '/repo').mailAllowPrivateAddresses).toBe(false);
    expect(readServeConfig({ ...env, MARIE_MAIL_ALLOW_PRIVATE_ADDRESSES: 'off' }, '/repo').mailAllowPrivateAddresses).toBe(false);
    expect(readServeConfig({ ...env, MARIE_MAIL_ALLOW_PRIVATE_ADDRESSES: 'true' }, '/repo').mailAllowPrivateAddresses).toBe(true);
    expect(() => readServeConfig({ ...env, MARIE_MAIL_ALLOW_PRIVATE_ADDRESSES: 'yes' }, '/repo')).toThrow(ConfigError);
    expect(() => readServeConfig({}, '/repo')).toThrow(ConfigError);
    expect(() => readServeConfig({ ...env, MARIE_PUBLIC_ORIGIN: 'https://marie.example/app' }, '/repo')).toThrow(/public/i);
    expect(() => readServeConfig({ ...env, MARIE_PORT: '3930' }, '/repo')).toThrow(/reserved/);
    expect(() => readServeConfig({ ...env, MARIE_PORT: 'abc' }, '/repo')).toThrow(ConfigError);
    expect(() => readServeConfig({ ...env, MARIE_SESSION_IDLE_MINUTES: '1' }, '/repo')).toThrow(ConfigError);
  });
});
