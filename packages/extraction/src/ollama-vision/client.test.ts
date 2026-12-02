import { afterEach, describe, expect, it } from 'vitest';
import { assertAllowedUrl, assertNotCloudModelName, filteredLookup, isPrivateAddress, OllamaClient, OllamaRefusal, OllamaTimeout, verifyLocalModel, withDefaultTag } from './client.js';
import { startMockOllama, type MockOllama } from './mock-ollama.js';

let mock: MockOllama | undefined;
afterEach(async () => {
  await mock?.close();
  mock = undefined;
});

describe('loopback guard', () => {
  it.each(['http://127.0.0.1:11434', 'http://localhost:11434', 'http://[::1]:11434', 'http://localhost'])('accepts %s', (url) => {
    expect(() => assertAllowedUrl(url)).not.toThrow();
  });
  it.each([
    'http://192.168.1.10:11434',
    'http://10.0.0.1:11434',
    'http://ollama.example.com',
    'http://127.0.0.2:11434',
    'http://0.0.0.0:11434',
    'http://127.0.0.1.evil.example:11434',
    'http://localhost.evil.example',
    'http://user:pw@127.0.0.1:11434',
    'https://127.0.0.1:11434',
    'http://[::ffff:8.8.8.8]:11434',
    'ftp://127.0.0.1',
    'not a url',
    '',
  ])('refuses %s', (url) => {
    expect(() => assertAllowedUrl(url)).toThrow(OllamaRefusal);
  });
  it('is enforced by the client constructor', () => {
    expect(() => new OllamaClient('http://ollama.com')).toThrow(OllamaRefusal);
  });
});

describe('private network mode', () => {
  it.each([
    'http://127.0.0.1:11434',
    'http://localhost:11434',
    'http://[::1]:11434',
    'http://10.1.2.3:11434',
    'http://172.16.0.1:11434',
    'http://172.31.255.254:11434',
    'http://192.168.1.20:11434',
    'http://[fd12:3456::1]:11434',
    'http://[fc00::1]:11434',
    'http://100.64.0.1:11434',
    'http://100.127.255.255:11434',
    'http://mac.local:11434',
    'http://ollama.lan',
    'http://host.docker.internal:11434',
  ])('accepts %s', (url) => {
    expect(() => assertAllowedUrl(url, 'private')).not.toThrow();
  });
  it.each([
    'http://0.0.0.0:11434',
    'http://127.0.0.2:11434',
    'http://169.254.1.1:11434',
    'http://100.63.255.255:11434',
    'http://100.128.0.1:11434',
    'http://172.15.0.1:11434',
    'http://172.32.0.1:11434',
    'http://192.169.0.1:11434',
    'http://11.0.0.1:11434',
    'http://8.8.8.8:11434',
    'http://[fe80::1]:11434',
    'http://[fe00::1]:11434',
    'http://[2001:db8::1]:11434',
    'http://[::ffff:192.168.1.20]:11434',
    'http://[::ffff:127.0.0.1]:11434',
    'http://[::]:11434',
    'https://192.168.1.20:11434',
    'http://user:pw@192.168.1.20:11434',
    'ftp://192.168.1.20',
    'not a url',
  ])('refuses %s', (url) => {
    expect(() => assertAllowedUrl(url, 'private')).toThrow(OllamaRefusal);
  });
  it('says what is allowed in each mode', () => {
    expect(() => assertAllowedUrl('http://8.8.8.8', 'private')).toThrow(/192\.168\.0\.0\/16/);
    expect(() => assertAllowedUrl('http://192.168.1.20')).toThrow(/allowed: 127\.0\.0\.1, \[::1\], localhost\)/);
  });
  it('is off unless asked for: the default refuses a private address', () => {
    expect(() => new OllamaClient('http://192.168.1.20:11434')).toThrow(OllamaRefusal);
    expect(new OllamaClient('http://192.168.1.20:11434', 'private').network).toBe('private');
    expect(new OllamaClient('http://127.0.0.1:11434').network).toBe('loopback');
  });
});

describe('isPrivateAddress', () => {
  it.each(['127.0.0.1', '127.1.2.3', '::1', '[::1]', '10.0.0.1', '10.255.255.255', '172.16.0.0', '172.31.255.255', '192.168.0.1', 'fc00::1', 'fd00::1', 'fdff::1', '100.64.0.0', '100.64.0.1', '100.100.100.100', '100.127.255.255'])('is true for %s', (a) => {
    expect(isPrivateAddress(a)).toBe(true);
  });
  it.each(['0.0.0.0', '169.254.1.1', '100.63.255.255', '100.128.0.0', '172.15.255.255', '172.32.0.0', '192.167.1.1', '11.0.0.1', '8.8.8.8', '::', 'fe80::1', 'fbff::1', 'fe00::1', '2001:db8::1', '::ffff:192.168.1.1', '::ffff:c0a8:101', 'example.com', ''])('is false for %s', (a) => {
    expect(isPrivateAddress(a)).toBe(false);
  });
});

describe('filtered DNS lookup', () => {
  type Answer = { address: string; family: number }[];
  const resolver = (answers: Answer) => (_h: string, _o: unknown, cb: (e: Error | null, a: Answer) => void) => cb(null, answers);
  const run = (network: 'loopback' | 'private', answers: Answer, all = true): Promise<unknown[]> =>
    new Promise((resolve) => filteredLookup(network, resolver(answers) as never)('mac.local', { all }, (...args: unknown[]) => resolve(args)));

  it('keeps private answers and drops the others, IPv4-mapped ones included', async () => {
    const [error, list] = await run('private', [{ address: '8.8.8.8', family: 4 }, { address: '192.168.1.20', family: 4 }, { address: '::ffff:192.168.1.21', family: 6 }]);
    expect(error).toBeNull();
    expect(list).toEqual([{ address: '192.168.1.20', family: 4 }]);
  });
  it('returns one address and its family without all', async () => {
    expect(await run('private', [{ address: 'fd00::5', family: 6 }], false)).toEqual([null, 'fd00::5', 6]);
  });
  it('refuses a name whose answers are all outside', async () => {
    const [error] = await run('private', [{ address: '8.8.8.8', family: 4 }, { address: '169.254.1.1', family: 4 }]);
    expect(error).toBeInstanceOf(OllamaRefusal);
    expect((error as Error).message).toMatch(/private-network/);
  });
  it('lets the loopback mode keep loopback answers only', async () => {
    const [error] = await run('loopback', [{ address: '192.168.1.20', family: 4 }]);
    expect(error).toBeInstanceOf(OllamaRefusal);
    expect((await run('loopback', [{ address: '127.0.0.1', family: 4 }]))[1]).toEqual([{ address: '127.0.0.1', family: 4 }]);
  });
});

describe('cloud model names', () => {
  it.each(['gemma4:cloud', 'gpt-oss:120b-cloud', 'qwen3-vl:235b-Cloud', 'cloud-thing:latest'])('refuses %s', (name) => {
    expect(() => assertNotCloudModelName(name)).toThrow(OllamaRefusal);
  });
  it('accepts local names', () => {
    expect(() => assertNotCloudModelName('qwen3-vl:8b-instruct')).not.toThrow();
  });
  it('adds :latest only where there is no tag', () => {
    expect(withDefaultTag('gemma4')).toBe('gemma4:latest');
    expect(withDefaultTag('gemma4:12b')).toBe('gemma4:12b');
    expect(withDefaultTag('registry.local:5000/team/model')).toBe('registry.local:5000/team/model:latest');
  });
});

describe('verifyLocalModel', () => {
  it('accepts an installed vision model and reports digest and version', async () => {
    mock = await startMockOllama({ version: '0.40.18' });
    const v = await verifyLocalModel(new OllamaClient(mock.url), 'vision-test:8b');
    expect(v).toMatchObject({ tag: 'vision-test:8b', digest: 'sha256:abc123', ollamaVersion: '0.40.18', sendThinkFalse: false });
  });

  it('refuses a model that is not installed, and never pulls', async () => {
    mock = await startMockOllama();
    await expect(verifyLocalModel(new OllamaClient(mock.url), 'other:1b')).rejects.toThrow(/not installed locally/);
    expect(mock.requests.map((r) => r.path).filter((p) => /pull|create|copy|delete/.test(p))).toEqual([]);
  });

  it('refuses a cloud name before any request', async () => {
    mock = await startMockOllama();
    await expect(verifyLocalModel(new OllamaClient(mock.url), 'gemma4:cloud')).rejects.toThrow(OllamaRefusal);
    expect(mock.requests).toEqual([]);
  });

  it('refuses a model that /api/tags marks as remote', async () => {
    mock = await startMockOllama({ tags: [{ name: 'harmless:8b', model: 'harmless:8b', digest: 'x', remote_host: 'https://ollama.com:443', remote_model: 'harmless:8b' }] });
    await expect(verifyLocalModel(new OllamaClient(mock.url), 'harmless:8b')).rejects.toThrow(/remote \(cloud\)/);
    expect(mock.requests.some((r) => r.path === '/api/show')).toBe(false);
  });

  it('refuses a model that /api/show marks as remote', async () => {
    mock = await startMockOllama({ show: { capabilities: ['vision'], remote_host: 'https://ollama.com:443', remote_model: 'x' } });
    await expect(verifyLocalModel(new OllamaClient(mock.url), 'vision-test:8b')).rejects.toThrow(/remote \(cloud\)/);
  });

  it('refuses a model without vision', async () => {
    mock = await startMockOllama({ show: { capabilities: ['completion'] } });
    await expect(verifyLocalModel(new OllamaClient(mock.url), 'vision-test:8b')).rejects.toThrow(/no vision/);
  });

  it('refuses when /api/show does not know the model', async () => {
    mock = await startMockOllama({ show: 404 });
    await expect(verifyLocalModel(new OllamaClient(mock.url), 'vision-test:8b')).rejects.toThrow(OllamaRefusal);
  });

  it('sends think:false only for models with a thinking switch', async () => {
    mock = await startMockOllama({ show: { capabilities: ['vision', 'thinking'], thinking: { values: [false, true] } } });
    expect((await verifyLocalModel(new OllamaClient(mock.url), 'vision-test:8b')).sendThinkFalse).toBe(true);
    await mock.close();
    mock = await startMockOllama({ show: { capabilities: ['vision', 'thinking'], thinking: { values: ['low', 'high'] } } });
    expect((await verifyLocalModel(new OllamaClient(mock.url), 'vision-test:8b')).sendThinkFalse).toBe(false);
  });
});

describe('transport', () => {
  it('times out a stalled chat call', async () => {
    mock = await startMockOllama({ chat: () => undefined });
    await expect(new OllamaClient(mock.url).chat({ model: 'm' }, 150)).rejects.toThrow(OllamaTimeout);
  });

  it('does not follow redirects away from the loopback host', async () => {
    mock = await startMockOllama({ chat: (_body, res) => { res.writeHead(307, { Location: 'http://example.invalid/api/chat' }); res.end(); } });
    await expect(new OllamaClient(mock.url).chat({ model: 'm' }, 2000)).rejects.toThrow(/307/);
  });

  it('reports an error line in the stream', async () => {
    mock = await startMockOllama({ chat: (_b, res) => { res.writeHead(200); res.end(JSON.stringify({ error: 'model failed to load' }) + '\n'); } });
    await expect(new OllamaClient(mock.url).chat({ model: 'm' }, 2000)).rejects.toThrow(/model failed to load/);
  });
});
