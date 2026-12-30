import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ErsteConnectCredentials } from '@marie/bank';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createErsteChecker } from './checker.js';
import { createHttpsTransport, isCertificateRefusal } from './transport.js';

const openssl = spawnSync('openssl', ['version']).status === 0;

describe.skipIf(!openssl)('the HTTPS transport and the checker', () => {
  let dir = '';
  let server: Server;
  let port = 0;
  const pem = (name: string): string => readFileSync(join(dir, name), 'utf8');
  const run = (...args: string[]): void => void execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
  const key = (name: string): void => run('genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-256', '-out', `${name}.key`);
  const signed = (name: string, ca: string, extensions: string): void => {
    key(name);
    writeFileSync(join(dir, `${name}.ext`), extensions);
    run('req', '-new', '-key', `${name}.key`, '-subj', `/CN=${name}`, '-out', `${name}.csr`);
    run('x509', '-req', '-in', `${name}.csr`, '-CA', `${ca}.crt`, '-CAkey', `${ca}.key`, '-CAcreateserial', '-days', '2', '-extfile', `${name}.ext`, '-out', `${name}.crt`);
  };
  const authority = (name: string): void => {
    key(name);
    run('req', '-x509', '-new', '-key', `${name}.key`, '-subj', `/CN=${name}`, '-days', '2', '-out', `${name}.crt`);
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'marie-erste-'));
    authority('ca');
    authority('stranger-ca');
    signed('server', 'ca', 'subjectAltName=DNS:webapi.developers.erstegroup.com\nextendedKeyUsage=serverAuth\n');
    signed('client', 'ca', 'extendedKeyUsage=clientAuth\n');
    signed('stranger', 'stranger-ca', 'extendedKeyUsage=clientAuth\n');
    server = createServer({ key: pem('server.key'), cert: pem('server.crt'), ca: pem('ca.crt'), requestCert: true, rejectUnauthorized: true }, (request, response) => {
      if (request.url === '/slow') return;
      if (request.url === '/redirect') return void response.writeHead(302, { location: 'https://evil.example/' }).end();
      if (request.url === '/big') return void response.end('x'.repeat(10_000));
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => response.writeHead(201).end(JSON.stringify({ method: request.method, host: request.headers.host, body: Buffer.concat(chunks).toString() })));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
    if (dir !== '') rmSync(dir, { recursive: true, force: true });
  });

  const URL_BASE = 'https://webapi.developers.erstegroup.com';
  const identity = (name: string) => ({ certificate: pem(`${name}.crt`), privateKey: pem(`${name}.key`) });
  const target = () => ({ ca: pem('ca.crt'), host: '127.0.0.1', port });
  const transport = (name = 'client', limits = {}) => createHttpsTransport(identity(name), target(), limits);

  it('speaks mutual TLS', async () => {
    const answer = await transport()({ method: 'POST', url: `${URL_BASE}/echo`, headers: {}, body: '{"a":"ä"}' });
    expect(answer.status).toBe(201);
    expect(JSON.parse(answer.text)).toEqual({ method: 'POST', host: 'webapi.developers.erstegroup.com', body: '{"a":"ä"}' });
  });

  it('gets no answer with a client certificate of another authority', async () => {
    await expect(transport('stranger')({ method: 'GET', url: `${URL_BASE}/echo`, headers: {} })).rejects.toMatchObject({ code: 'network' });
  });

  it('knows the TLS alerts that refuse a client certificate', () => {
    for (const code of ['ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED', 'ERR_SSL_TLSV1_ALERT_UNKNOWN_CA', 'ERR_SSL_SSLV3_ALERT_BAD_CERTIFICATE', 'ERR_SSL_SSL/TLS_ALERT_CERTIFICATE_EXPIRED', 'ERR_OSSL_X509_KEY_VALUES_MISMATCH']) expect(isCertificateRefusal(code)).toBe(true);
    for (const code of ['ECONNRESET', 'ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR', 'CERT_HAS_EXPIRED', undefined]) expect(isCertificateRefusal(code)).toBe(false);
  });

  it('follows no redirect, caps the answer and keeps the deadline', async () => {
    expect((await transport()({ method: 'GET', url: `${URL_BASE}/redirect`, headers: {} })).status).toBe(302);
    await expect(transport('client', { maxBytes: 100 })({ method: 'GET', url: `${URL_BASE}/big`, headers: {} })).rejects.toMatchObject({ code: 'too_large' });
    await expect(transport('client', { timeoutMs: 200 })({ method: 'GET', url: `${URL_BASE}/slow`, headers: {} })).rejects.toMatchObject({ code: 'timeout' });
    await expect(transport()({ method: 'GET', url: `${URL_BASE}/slow`, headers: {}, signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'aborted' });
  });

  it('verifies the server and calls the hosts of the bank only', async () => {
    const untrusted = createHttpsTransport(identity('client'), { ...target(), ca: pem('stranger-ca.crt') });
    await expect(untrusted({ method: 'GET', url: `${URL_BASE}/echo`, headers: {} })).rejects.toMatchObject({ code: 'network' });
    await expect(createHttpsTransport(identity('client'))({ method: 'GET', url: 'https://evil.example/x', headers: {} })).rejects.toMatchObject({ code: 'host_not_allowed' });
    await expect(transport()({ method: 'GET', url: 'http://webapi.developers.erstegroup.com/x', headers: {} })).rejects.toMatchObject({ code: 'host_not_allowed' });
  });

  const credentials = (name = 'client'): ErsteConnectCredentials => ({ environment: 'sandbox', clientId: 'c', clientSecret: 's', apiKey: 'k', ...identity(name) });
  const bank = (status = 200) => async (request: { url: string }) => ({
    status,
    text: JSON.stringify(request.url.endsWith('/tokens') ? { accessToken: 't', expiresIn: 3600 } : { walletId: 'w', walletSecret: 'ws' }),
  });

  it('sends no API key with the calls for the wallet and the token: the sandbox refuses them with one', async () => {
    const headers: Array<Readonly<Record<string, string>>> = [];
    const answer = bank();
    const check = createErsteChecker({ transport: async (request) => (headers.push(request.headers), answer(request)) });
    expect(await check(credentials(), undefined)).toMatchObject({ kind: 'ok' });
    // the third call is the one that checks the key
    expect(headers.map((sent) => sent['web-api-key'])).toEqual([undefined, undefined, 'k']);
  });

  it('checks the API key with one call that carries it, and takes only a refusal of the credentials as one', async () => {
    const answering = (status: number, body: unknown) => {
      const others = bank();
      return createErsteChecker({ transport: async (request) => (request.url.endsWith('/aisp/v1/identities') ? { status, text: JSON.stringify(body) } : others(request)) })(credentials(), undefined);
    };
    const coded = (code: string) => ({ tppMessages: [{ category: 'ERROR', code, text: 'x' }] });
    expect(await answering(403, coded('KEY_UNAUTHORIZED'))).toEqual({ kind: 'refused', reason: 'refused' });
    expect(await answering(401, {})).toEqual({ kind: 'refused', reason: 'refused' });
    expect(await answering(403, 'Forbidden')).toEqual({ kind: 'refused', reason: 'refused' });
    // a new wallet without a bank may answer with an error of its own
    expect(await answering(403, coded('CONSENT_UNKNOWN'))).toMatchObject({ kind: 'ok' });
    expect(await answering(500, {})).toMatchObject({ kind: 'ok' });
  });

  it('checks the credentials', async () => {
    const check = createErsteChecker({ transport: bank() });
    expect(await check(credentials(), undefined)).toEqual({ kind: 'ok', wallet: { walletId: 'w', walletSecret: 'ws' }, certificateUntil: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(await check(credentials(), { walletId: 'kept', walletSecret: 'x' })).toMatchObject({ kind: 'ok', wallet: { walletId: 'kept' } });
    expect(await check({ ...credentials(), certificate: 'nonsense' }, undefined)).toEqual({ kind: 'refused', reason: 'certificate_unreadable' });
    expect(await check({ ...credentials(), privateKey: '-----BEGIN ENCRYPTED PRIVATE KEY-----' }, undefined)).toEqual({ kind: 'refused', reason: 'certificate_unreadable' });
    expect(await check({ ...credentials(), privateKey: pem('stranger.key') }, undefined)).toEqual({ kind: 'refused', reason: 'certificate_mismatch' });
    const later = createErsteChecker({ transport: bank(), now: () => Date.now() + 10 * 86_400_000 });
    expect(await later(credentials(), undefined)).toEqual({ kind: 'refused', reason: 'certificate_expired' });
    expect(await createErsteChecker({ transport: bank(403) })(credentials(), undefined)).toEqual({ kind: 'refused', reason: 'refused' });
    expect(await createErsteChecker({ transport: bank(500) })(credentials(), undefined)).toEqual({ kind: 'refused', reason: 'unreachable' });
  });
});
