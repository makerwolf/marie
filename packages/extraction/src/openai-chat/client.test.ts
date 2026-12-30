import { afterEach, describe, expect, it } from 'vitest';
import { assertAllowedBaseUrl, errorMessageOf, filteredLookup, isPublicAddress, OpenAiChatError, OpenAiClient, retryAfterMs } from './client.js';
import { startMockOpenAi, type MockOpenAi, type MockReply } from './mock-openai.js';

const TOKEN = 'sk-test-SECRET-token-123';
let mock: MockOpenAi | undefined;
afterEach(async () => {
  await mock?.close();
  mock = undefined;
});

const slept: number[] = [];
const sleep = async (ms: number): Promise<void> => void slept.push(ms);
const client = (m: MockOpenAi, token: string | null = TOKEN): OpenAiClient => new OpenAiClient({ baseUrl: m.url, network: 'loopback', ...(token === null ? {} : { token }), sleep });
const chatOf = (c: OpenAiClient) => c.chat({ model: 'vision-test', messages: [] }, 5_000);
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (error) {
    expect(error).toBeInstanceOf(OpenAiChatError);
    return (error as OpenAiChatError).code;
  }
  return 'no error';
};
const okReply = (content = '{"a":1}'): MockReply => ({ content, usage: { prompt_tokens: 100, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 40 }, completion_tokens_details: { reasoning_tokens: 7 } } });

describe('addresses', () => {
  it('refuses a private or loopback address and plain http for a public host', () => {
    for (const url of ['https://127.0.0.1/v1', 'https://localhost/v1', 'https://10.0.0.5/v1', 'https://192.168.1.2/v1', 'https://[fd12::1]/v1', 'https://169.254.1.1/v1', 'https://[::1]/v1', 'http://inference.example.com/v1', 'https://user:pw@inference.example.com/v1', 'https://x.example.com/v1?a=1', 'nope']) {
      expect(() => assertAllowedBaseUrl(url, 'public'), url).toThrow(OpenAiChatError);
    }
    expect(() => new OpenAiClient({ baseUrl: 'https://10.0.0.5/v1', network: 'public' })).toThrow(/address_not_allowed/);
    expect(assertAllowedBaseUrl('https://inference.hetzner.com/v1', 'public').hostname).toBe('inference.hetzner.com');
  });
  it('allows http only in the own network', () => {
    expect(() => assertAllowedBaseUrl('http://127.0.0.1:8000/v1', 'loopback')).not.toThrow();
    expect(() => assertAllowedBaseUrl('http://192.168.1.2:8000/v1', 'loopback')).toThrow(OpenAiChatError);
    expect(() => assertAllowedBaseUrl('http://192.168.1.2:8000/v1', 'private')).not.toThrow();
    expect(() => assertAllowedBaseUrl('http://100.64.0.9:8000/v1', 'private')).not.toThrow();
    expect(() => assertAllowedBaseUrl('http://8.8.8.8:8000/v1', 'private')).toThrow(OpenAiChatError);
    expect(() => assertAllowedBaseUrl('ftp://127.0.0.1/v1', 'loopback')).toThrow(OpenAiChatError);
  });
  it('knows public addresses', () => {
    expect(isPublicAddress('95.216.1.1')).toBe(true);
    expect(isPublicAddress('2a01:4f8::1')).toBe(true);
    for (const a of ['127.0.0.1', '10.1.1.1', '172.16.0.1', '192.168.0.1', '100.64.0.1', '169.254.169.254', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:8.8.8.8']) expect(isPublicAddress(a), a).toBe(false);
  });
  it('knows the IPv6 ranges that are not the open internet', () => {
    for (const a of ['64:ff9b::a00:1', '64:ff9b::808:808', '64:ff9b:1::1', 'fec0::1', 'feff::1', '100::1', '2001:db8::1', '[2001:db8:ffff::1]']) expect(isPublicAddress(a), a).toBe(false);
    expect(isPublicAddress('2001:4860:4860::8888')).toBe(true);
    expect(isPublicAddress('100:1::1')).toBe(true);
  });
  it('drops private answers of a public name at the connection', async () => {
    const answer = (addresses: string[]) => (_h: string, _o: unknown, cb: (e: Error | null, a: { address: string; family: number }[]) => void) => cb(null, addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
    const run = (addresses: string[]) =>
      new Promise<unknown[]>((resolve, reject) =>
        filteredLookup(isPublicAddress, 'a public address', answer(addresses) as never)('inference.example.com', { all: true }, (e: Error | null, a: unknown[]) => (e === null ? resolve(a) : reject(e))),
      );
    await expect(run(['10.0.0.1', '95.216.1.1', '169.254.169.254'])).resolves.toEqual([{ address: '95.216.1.1', family: 4 }]);
    await expect(run(['127.0.0.1', '192.168.0.4'])).rejects.toThrow(/does not resolve to a public address/);
  });
});

describe('request', () => {
  it('sends the token in the Authorization header only, a JSON body without streaming, and reads usage', async () => {
    mock = await startMockOpenAi({ chat: okReply() });
    const result = await client(mock).chat({ model: 'vision-test', messages: [{ role: 'user', content: 'hi' }] });
    const request = mock.requests[0];
    expect(request?.path).toBe('/v1/chat/completions');
    expect(request?.headers['authorization']).toBe(`Bearer ${TOKEN}`);
    expect(JSON.stringify(request?.body)).not.toContain(TOKEN);
    expect(request?.body?.['stream']).toBe(false);
    expect(result).toMatchObject({ content: '{"a":1}', finishReason: 'stop', attempts: 1, usage: { promptTokens: 100, cachedTokens: 40, completionTokens: 50, reasoningTokens: 7 } });
  });
  it('sends no Authorization header without a token and reports missing usage details as null', async () => {
    mock = await startMockOpenAi({ chat: { content: '{}', usage: { prompt_tokens: 5, completion_tokens: 6 } } });
    const result = await chatOf(client(mock, null));
    expect(mock.requests[0]?.headers['authorization']).toBeUndefined();
    expect(result.usage).toEqual({ promptTokens: 5, cachedTokens: null, completionTokens: 6, reasoningTokens: null });
  });
  it('lists the models', async () => {
    mock = await startMockOpenAi({ models: ['a/b', 'c'] });
    await expect(client(mock).models()).resolves.toEqual(['a/b', 'c']);
    expect(mock.requests[0]?.headers['authorization']).toBe(`Bearer ${TOKEN}`);
  });
  it('does not follow a redirect', async () => {
    mock = await startMockOpenAi({ chat: { status: 302, headers: { Location: '/v1/models' }, text: '' } });
    expect(await code(chatOf(client(mock)))).toBe('provider_unavailable');
    expect(mock.requests.map((r) => r.path)).toEqual(['/v1/chat/completions']);
  });
});

describe('errors', () => {
  const cases: [number, string][] = [
    [400, 'bad_request'],
    [404, 'model_unavailable'],
    [413, 'request_too_large'],
    [504, 'provider_unavailable'],
    [500, 'provider_unavailable'],
  ];
  it.each(cases)('maps %i to %s', async (status, expected) => {
    mock = await startMockOpenAi({ chat: { status, json: { error: { message: 'nope' } } } });
    expect(await code(chatOf(client(mock)))).toBe(expected);
  });
  it('reads JSON and plain-text bodies, and cuts the message short', async () => {
    mock = await startMockOpenAi({ chat: { status: 400, json: { error: { message: 'image   input\nnot supported' } } } });
    await expect(chatOf(client(mock))).rejects.toThrow('bad_request: image input not supported');
    await mock.close();
    mock = await startMockOpenAi({ chat: { status: 413, text: 'x'.repeat(5000) } });
    await expect(chatOf(client(mock))).rejects.toThrow(/^request_too_large: x{200}$/);
    expect(errorMessageOf('{"error":"plain string"}')).toBe('plain string');
    expect(errorMessageOf('<html>gateway</html>')).toBe('<html>gateway</html>');
  });
  it('401 with a readable model list is a missing model, else a bad token', async () => {
    mock = await startMockOpenAi({ chat: { status: 401, text: 'unauthorized' }, models: ['other'] });
    expect(await code(chatOf(client(mock)))).toBe('model_unavailable');
    await mock.close();
    mock = await startMockOpenAi({ chat: { status: 401, text: 'unauthorized' }, models: { status: 401, text: 'unauthorized' } });
    expect(await code(chatOf(client(mock)))).toBe('provider_auth');
    expect(await code(client(mock).models())).toBe('provider_auth');
  });
  it('no token appears in any error, also when the provider echoes it', async () => {
    mock = await startMockOpenAi({ chat: { status: 401, json: { error: { message: `bad key ${TOKEN}` } } }, models: { status: 401, json: { error: { message: `bad key ${TOKEN}` } } } });
    const error = await chatOf(client(mock)).catch((e: unknown) => e as OpenAiChatError);
    expect(error).toBeInstanceOf(OpenAiChatError);
    expect(JSON.stringify(error)).not.toContain(TOKEN);
    expect(String((error as Error).stack)).not.toContain(TOKEN);
    expect((error as Error).message).toContain('[token]');
    expect(JSON.stringify(client(mock))).not.toContain(TOKEN);
  });
  it('an answer cut at the token limit, an empty answer and a non-JSON body', async () => {
    mock = await startMockOpenAi({ chat: { content: '{"a"', finishReason: 'length' } });
    expect(await code(chatOf(client(mock)))).toBe('answer_cut');
    await mock.close();
    mock = await startMockOpenAi({ chat: { content: '', finishReason: 'length' } });
    expect(await code(chatOf(client(mock)))).toBe('answer_cut');
    await mock.close();
    mock = await startMockOpenAi({ chat: { content: null } });
    expect(await code(chatOf(client(mock)))).toBe('not_json');
    await mock.close();
    mock = await startMockOpenAi({ chat: { text: 'hello' } });
    expect(await code(chatOf(client(mock)))).toBe('not_json');
  });
  it('times out a stuck server', async () => {
    mock = await startMockOpenAi({ chat: () => undefined });
    expect(await code(client(mock).chat({ model: 'm', messages: [] }, 200))).toBe('timeout');
  });
  it('fails on a connection that is refused', async () => {
    mock = await startMockOpenAi();
    const c = client(mock);
    await mock.close();
    expect(await code(chatOf(c))).toBe('provider_unavailable');
    mock = undefined;
  });
});

describe('rate limit, budget and retries', () => {
  it('retries a 429 after Retry-After, at most twice, then gives up', async () => {
    slept.length = 0;
    mock = await startMockOpenAi({ chat: { status: 429, headers: { 'Retry-After': '3' }, json: { error: { message: 'rate limit exceeded' } } } });
    expect(await code(chatOf(client(mock)))).toBe('rate_limited');
    expect(mock.requests.filter((r) => r.method === 'POST')).toHaveLength(3);
    expect(slept).toEqual([3000, 3000]);
  });
  it('waits a backoff without Retry-After, caps a long Retry-After, and an unknown 429 text is a rate limit', async () => {
    slept.length = 0;
    mock = await startMockOpenAi({ chat: [{ status: 429, text: 'slow down' }, { status: 429, headers: { 'Retry-After': '9999' }, text: 'slow down' }, okReply()] });
    const result = await client(mock).chat({ model: 'm', messages: [] }, 60_000);
    expect(result.attempts).toBe(3);
    expect(slept).toEqual([1000, 20_000]);
  });
  it('does not retry the budget case', async () => {
    slept.length = 0;
    mock = await startMockOpenAi({ chat: { status: 429, json: { error: { message: 'token limit exceeded' } } } });
    expect(await code(chatOf(client(mock)))).toBe('provider_budget');
    expect(mock.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
    expect(slept).toEqual([]);
  });
  it('retries a 5xx and counts the attempts; a 400 is not retried', async () => {
    slept.length = 0;
    mock = await startMockOpenAi({ chat: [{ status: 503, text: 'busy' }, okReply()] });
    expect((await chatOf(client(mock))).attempts).toBe(2);
    await mock.close();
    mock = await startMockOpenAi({ chat: { status: 400, text: 'bad' } });
    await code(chatOf(client(mock)));
    expect(mock.requests).toHaveLength(1);
  });
  it('reads Retry-After in seconds only', () => {
    expect(retryAfterMs('2')).toBe(2000);
    expect(retryAfterMs('0.5')).toBe(500);
    expect(retryAfterMs('Wed, 21 Oct 2026 07:28:00 GMT')).toBeNull();
    expect(retryAfterMs(undefined)).toBeNull();
  });
});

describe('answers that are no object, and a call that is given up', () => {
  it('says not_json for a body that is JSON null', async () => {
    mock = await startMockOpenAi({ models: { status: 200, text: 'null' }, chat: { status: 200, text: 'null' } });
    expect(await code(client(mock).models())).toBe('not_json');
    expect(await code(chatOf(client(mock)))).toBe('not_json');
  });

  it('closes the request when the signal is aborted, and makes no further one', async () => {
    let closed = false;
    mock = await startMockOpenAi({ chat: (_body, res) => void res.on('close', () => (closed = true)) });
    const controller = new AbortController();
    const given = new OpenAiClient({ baseUrl: mock.url, network: 'loopback', signal: controller.signal });
    const call = code(given.chat({ model: 'vision-test', messages: [] }, 60_000));
    setTimeout(() => controller.abort(), 50);
    expect(await call).toBe('timeout');
    await expect.poll(() => closed).toBe(true);
    const sent = mock.requests.length;
    expect(await code(given.models())).toBe('timeout');
    expect(mock.requests).toHaveLength(sent);
  });
});
