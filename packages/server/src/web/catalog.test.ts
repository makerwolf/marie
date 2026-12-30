import { HUMAN_ONLY_SCOPES } from '@marie/core';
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

  it('gives the advisor who reads only scopes of which every command is a read', () => {
    const readOnly = scopes.get('advisor_reads') as Set<string>;
    expect(readOnly.size).toBeGreaterThan(0);
    for (const command of registry.list()) {
      if (readOnly.has(command.scope) && command.scope !== 'agents:write' && command.scope !== 'inquiries:write' && command.scope !== 'booking_file:write' && command.scope !== 'handover:export') expect(command.risk, command.name).toBe('read');
    }
    // and the commands that change anything are all out of reach
    // (the exceptions: disconnecting one's own agents, taking part in inquiries, the chart of the office for the booking file and the handover package are allowed to everybody; none changes the books, the last one only writes the audit event of a download)
    for (const command of registry.list().filter((c) => c.risk !== 'read' && c.scope !== 'agents:write' && c.scope !== 'inquiries:write' && c.scope !== 'booking_file:write' && c.scope !== 'handover:export')) expect(readOnly.has(command.scope), command.name).toBe(false);
    expect([...readOnly].sort()).toEqual(['agents:read', 'agents:write', 'audit:read', 'bank:read', 'booking_file:write', 'contacts:read', 'estimates:read', 'files:read', 'handover:export', 'import:read', 'inquiries:read', 'inquiries:write', 'invoices:read', 'items:read', 'ledger:read', 'receipts:read']);
    expect((scopes.get('member') as Set<string>).has('inquiries:write')).toBe(true);
    expect((scopes.get('owner') as Set<string>).has('inquiries:read')).toBe(true);
  });

  it('gives the handover package to the owner, the member and both advisors, as a fixed addition, and to no agent', () => {
    for (const role of ['owner', 'member', 'advisor_reads', 'advisor_books'] as const) expect((scopes.get(role) as Set<string>).has('handover:export'), role).toBe(true);
    expect(registry.get('handover.preview')?.scope).toBe('handover:export');
    expect(registry.get('handover.preview')?.actors).toEqual(['user']);
    expect(registry.get('handover.preview')?.risk).toBe('read');
    // the audit event of a download is written by the route; no command lets a caller write it
    expect(registry.get('handover.record_export')).toBeUndefined();
    expect(HUMAN_ONLY_SCOPES.has('handover:export')).toBe(true);
    expect(buildCatalog(registry, new Set(['handover:export'])).commands.map((command) => command.name)).toEqual(['booking_file.get', 'booking_file.preview', 'booking_file.read_chart', 'handover.preview']);
    // an agent's list of tools never shows them
    expect(registry.listFor(new Set(['handover:export', 'booking_file:write']), { actorType: 'agent' })).toEqual([]);
    expect(HUMAN_ONLY_SCOPES.has('booking_file:write')).toBe(true);
    expect(registry.get('booking_file.record_export')).toBeUndefined();
  });

  it('gives the advisor who books exactly the reading scopes plus the fixed bookkeeping list', () => {
    const reads = scopes.get('advisor_reads') as Set<string>;
    const books = scopes.get('advisor_books') as Set<string>;
    expect([...books].filter((scope) => !reads.has(scope)).sort()).toEqual(['bank:write', 'contacts:write', 'filings:write', 'ledger:post', 'ledger:write', 'receipts:write']);
    expect([...reads].every((scope) => books.has(scope))).toBe(true);
    // the scopes that were split off, and everything else the advisor must not hold, are out
    for (const scope of ['bank_connections:write', 'setup:write', 'invoices:write', 'invoices:issue', 'estimates:write', 'estimates:issue', 'documents:send', 'items:write', 'import:write', 'members:read', 'members:write', 'mail_settings:write', 'bank_fetch_key:write', 'file_access:read', 'extraction_settings:write', 'calculation_settings:write']) {
      expect(books.has(scope), scope).toBe(false);
    }
  });

  it('keeps every writing command of the advisor who books out of the namespaces of invoicing, estimates, documents, the organization, the bank connection, the import and members', () => {
    const books = scopes.get('advisor_books') as Set<string>;
    const forbidden = ['invoice.draft', 'invoice.issue', 'estimate', 'document', 'organization_profile', 'organization_logo', 'mail_settings', 'bank_connection', 'bank_fetch_key', 'bank_erste_connect', 'extraction_settings', 'import', 'import_draft', 'member', 'invoice_policy', 'number_sequence'];
    const writing = registry.list().filter((command) => books.has(command.scope) && command.risk !== 'read');
    expect(writing.length).toBeGreaterThan(20);
    for (const command of writing) {
      const hit = forbidden.find((namespace) => command.name === namespace || command.name.startsWith(`${namespace}.`));
      expect(hit, `${command.name} (${command.scope})`).toBeUndefined();
    }
  });

  it('puts the split scopes where the design wants them: the bank connection commands and the guided start', () => {
    // The search calls the operator's provider account: advisors must not reach it.
    for (const name of ['bank_connection.search_banks', 'bank_connection.start', 'bank_connection.continue', 'bank_connection.end', 'bank_connection.renew', 'bank_connection.fetch']) {
      expect(registry.get(name)?.scope, name).toBe('bank_connections:write');
    }
    for (const name of ['setup.set_origin', 'setup.set_list_dismissed']) expect(registry.get(name)?.scope, name).toBe('setup:write');
    const member = scopes.get('member') as Set<string>;
    expect(member.has('bank_connections:write')).toBe(true);
    expect(member.has('setup:write')).toBe(true);
    expect(member.has('members:write')).toBe(false);
    // the extraction setting decides where documents are sent: the owner only (ADR-0056), and an agent may hold the scope (it is not human-only)
    expect(member.has('extraction_settings:write')).toBe(false);
    expect((scopes.get('owner') as Set<string>).has('extraction_settings:write')).toBe(true);
    expect(HUMAN_ONLY_SCOPES.has('extraction_settings:write')).toBe(false);
    expect(registry.get('extraction_settings.set')?.risk).toBe('irreversible');
    for (const role of ['advisor_reads', 'advisor_books'] as const) expect((scopes.get(role) as Set<string>).has('bank_connections:write'), role).toBe(false);
  });

  it('finds no scope that mixes reads and writes in the registry, except the bank connection (its search is a read that advisors must not reach) and the extraction settings (the check of an address is a read, owner only)', () => {
    expect(mixed).toEqual(['bank_connections:write', 'calculation_settings:write', 'extraction_settings:write']);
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
    expect(result.mixed).toEqual(['bank_connections:write', 'calculation_settings:write', 'extraction_settings:write', 'ledger:write']);
    expect(result.scopes.get('advisor_reads')?.has('ledger:write')).toBe(false);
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
    const accountant = buildCatalog(registry, roles.get('advisor_reads') as Set<string>);
    expect(accountant.commands.length).toBeLessThan(owner.commands.length);
    // besides disconnecting one's own agents, only what takes part in inquiries and the chart of the office for the booking file (the daily mail is for the system and not in the catalog)
    expect(accountant.commands.filter((command) => command.risk !== 'read').map((command) => command.name)).toEqual([
      'agent.revoke_grant',
      'booking_file.assign',
      'booking_file.set_chart',
      'inquiry.ask',
      'inquiry.discard_draft',
      'inquiry.mark_read',
      'inquiry.notify_now',
      'inquiry.post',
      'inquiry.send_draft',
      'inquiry.set_done',
    ]);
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
