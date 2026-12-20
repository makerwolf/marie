import { describe, expect, it, vi } from 'vitest';
import { ExternalCallGate } from '../external-calls.js';
import { MAX_NOTES_CHARS, MAX_RESPONSE_BYTES, ReleaseChecker, validateReleasesUrl } from './release-checker.js';

const release = (over: Record<string, unknown> = {}) => ({
  tag_name: 'v2026.12.0-alpha.5',
  name: 'Alpha 5',
  body: 'Notes <b>here</b>',
  draft: false,
  prerelease: true,
  html_url: 'https://github.com/makerwolf/marie/releases/tag/v2026.12.0-alpha.5',
  ...over,
});
const json = (value: unknown, init: ResponseInit = {}): Response => new Response(JSON.stringify(value), { status: 200, ...init });

function make(fetchImpl: typeof fetch, extra: { enabled?: () => Promise<boolean>; clock?: () => Date } = {}) {
  const logs: string[] = [];
  const checker = new ReleaseChecker({
    url: 'https://example.test/releases',
    fetch: fetchImpl,
    gate: new ExternalCallGate(),
    enabled: extra.enabled ?? (async () => true),
    log: (line) => logs.push(line),
    ...(extra.clock !== undefined && { clock: extra.clock }),
  });
  return { checker, logs };
}

describe('the release checker', () => {
  it('takes the first release that is no draft, sends nothing of the installation and keeps notes as text', async () => {
    const fetchMock = vi.fn(async () => json([release({ tag_name: 'v2026.12.0-alpha.6', draft: true }), release(), release({ tag_name: 'v2026.11.0' })]));
    const { checker } = make(fetchMock as unknown as typeof fetch);
    expect(await checker.checkNow()).toBe('checked');
    expect(checker.state.error).toBeNull();
    expect(checker.state.release).toEqual({
      tag: 'v2026.12.0-alpha.5',
      name: 'Alpha 5',
      notes: 'Notes <b>here</b>',
      url: 'https://github.com/makerwolf/marie/releases/tag/v2026.12.0-alpha.5',
    });
    const [, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(init.headers).toEqual({ 'User-Agent': 'marie', Accept: 'application/vnd.github+json' });
    expect(init.redirect).toBe('error');
  });

  it('refuses a tag that is not a release tag, and keeps the release it knew', async () => {
    let answer: unknown = [release()];
    const { checker } = make((async () => json(answer)) as unknown as typeof fetch, { clock: steppingClock() });
    await checker.checkNow();
    answer = [release({ tag_name: 'v1; rm -rf /' })];
    await checker.checkNow();
    expect(checker.state.error).toBe('invalid_tag');
    expect(checker.state.release?.tag).toBe('v2026.12.0-alpha.5');
  });

  it('refuses an oversized answer, declared or streamed', async () => {
    const big = new Response('[' + ' '.repeat(MAX_RESPONSE_BYTES + 10) + ']', { status: 200 });
    const { checker } = make((async () => big) as unknown as typeof fetch);
    await checker.checkNow();
    expect(checker.state.error).toBe('too_large');
    const declared = new Response('[]', { status: 200, headers: { 'content-length': String(MAX_RESPONSE_BYTES + 1) } });
    const second = make((async () => declared) as unknown as typeof fetch);
    await second.checker.checkNow();
    expect(second.checker.state.error).toBe('too_large');
  });

  it('drops a link that does not lead to the repository, and cuts the notes', async () => {
    const { checker } = make((async () => json([release({ html_url: 'https://evil.example/makerwolf/marie/', body: 'x'.repeat(MAX_NOTES_CHARS + 500) })])) as unknown as typeof fetch);
    await checker.checkNow();
    expect(checker.state.release?.url).toBeNull();
    expect(checker.state.release?.notes).toHaveLength(MAX_NOTES_CHARS);
  });

  it('names a failure by a code only', async () => {
    const http = make((async () => new Response('nope', { status: 403 })) as unknown as typeof fetch);
    await http.checker.checkNow();
    expect(http.checker.state.error).toBe('http_error');
    const net = make((async () => {
      throw new Error('ECONNREFUSED secret');
    }) as unknown as typeof fetch);
    await net.checker.checkNow();
    expect(net.checker.state.error).toBe('network');
    expect(net.logs.join()).not.toContain('secret');
    const none = make((async () => json([release({ draft: true })])) as unknown as typeof fetch);
    await none.checker.checkNow();
    expect(none.checker.state.error).toBe('no_release');
    const shape = make((async () => json({ message: 'x' })) as unknown as typeof fetch);
    await shape.checker.checkNow();
    expect(shape.checker.state.error).toBe('invalid_response');
  });

  it('runs at most once a minute on demand and never while the setting is off', async () => {
    let now = 1_000_000;
    const fetchMock = vi.fn(async () => json([release()]));
    const { checker } = make(fetchMock as unknown as typeof fetch, { clock: () => new Date(now) });
    expect(await checker.checkNow()).toBe('checked');
    now += 30_000;
    expect(await checker.checkNow()).toBe('too_soon');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    now += 31_000;
    expect(await checker.checkNow()).toBe('checked');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const off = vi.fn(async () => json([release()]));
    const disabled = make(off as unknown as typeof fetch, { enabled: async () => false });
    expect(await disabled.checker.checkNow()).toBe('disabled');
    expect(off).not.toHaveBeenCalled();
  });

  it('accepts http only for a loopback address', () => {
    expect(() => validateReleasesUrl('http://example.com/x')).toThrow();
    expect(() => validateReleasesUrl('http://127.0.0.1:1234/x')).not.toThrow();
    expect(() => validateReleasesUrl('https://api.github.com/x')).not.toThrow();
  });
});

function steppingClock(): () => Date {
  let t = 0;
  return () => new Date((t += 120_000));
}
