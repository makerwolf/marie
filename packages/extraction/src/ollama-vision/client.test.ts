import { afterEach, describe, expect, it } from 'vitest';
import { assertLoopbackUrl, assertNotCloudModelName, OllamaClient, OllamaRefusal, OllamaTimeout, verifyLocalModel, withDefaultTag } from './client.js';
import { startMockOllama, type MockOllama } from './mock-ollama.js';

let mock: MockOllama | undefined;
afterEach(async () => {
  await mock?.close();
  mock = undefined;
});

describe('loopback guard', () => {
  it.each(['http://127.0.0.1:11434', 'http://localhost:11434', 'http://[::1]:11434', 'http://localhost'])('accepts %s', (url) => {
    expect(() => assertLoopbackUrl(url)).not.toThrow();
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
    expect(() => assertLoopbackUrl(url)).toThrow(OllamaRefusal);
  });
  it('is enforced by the client constructor', () => {
    expect(() => new OllamaClient('http://ollama.com')).toThrow(OllamaRefusal);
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
