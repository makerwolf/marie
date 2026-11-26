import { afterEach, describe, expect, it, vi } from 'vitest';
import { callCommand, apiRequest, setUnauthenticatedHandler } from './client';
import { ApiError, NetworkError } from './errors';
import { fail, mockApi, ok } from '../test/mockApi';

afterEach(() => {
  setUnauthenticatedHandler(undefined);
  vi.unstubAllGlobals();
});

async function thrown(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('did not throw');
}

describe('the API client sends what the API requires', () => {
  it('every state-changing request carries X-Marie-Request and a JSON body', async () => {
    const api = mockApi({ 'POST /api/commands/account.list': () => ok({ accounts: [] }) });
    await expect(callCommand('account.list', { activeOnly: false })).resolves.toEqual({ accounts: [] });
    const [call] = api.calls;
    expect(call?.headers.get('X-Marie-Request')).toBe('1');
    expect(call?.headers.get('Content-Type')).toBe('application/json');
    expect(call?.body).toEqual({ activeOnly: false });
  });

  it('a GET has no body and no content type', async () => {
    const api = mockApi({ 'GET /api/auth/sessions': () => ok({ sessions: [] }) });
    await apiRequest('GET', '/api/auth/sessions');
    expect(api.calls[0]?.headers.has('Content-Type')).toBe(false);
    expect(api.calls[0]?.body).toBeUndefined();
  });

  it('sends the cookie (same origin) and never caches', async () => {
    mockApi({ 'GET /api/health': () => ok({ status: 'ok' }) });
    await apiRequest('GET', '/api/health');
    const init = vi.mocked(fetch).mock.calls[0]?.[1];
    expect(init?.credentials).toBe('same-origin');
    expect(init?.cache).toBe('no-store');
  });

  it('a 204 answer is undefined', async () => {
    mockApi({ 'POST /api/auth/sign-out': () => ({ status: 204 }) });
    await expect(apiRequest('POST', '/api/auth/sign-out', {})).resolves.toBeUndefined();
  });
});

describe('errors', () => {
  it('a business rule (422) keeps its code', async () => {
    mockApi({ 'POST /api/commands/tax_profile.set': () => fail(422, 'domain_error', 'A period starting 2026-01-01 exists.', { code: 'tax_profile_overlap' }) });
    const error = (await thrown(callCommand('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly' }))) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 422, reason: 'domain_error', code: 'tax_profile_overlap', isDomainError: true });
  });

  it('a rejected input (400) is an ApiError with the server message', async () => {
    mockApi({ 'POST /api/commands/journal.get': () => fail(400, 'invalid_input', 'id: Invalid UUID') });
    const error = (await thrown(callCommand('journal.get', { id: 'x' }))) as ApiError;
    expect(error).toMatchObject({ status: 400, reason: 'invalid_input', message: 'id: Invalid UUID' });
  });

  it('429 carries the wait, from the body or from Retry-After', async () => {
    mockApi({ 'POST /api/auth/sign-in': () => fail(429, 'too_many_attempts', 'Wait.', {}, { 'Retry-After': '42' }) });
    const fromHeader = (await thrown(apiRequest('POST', '/api/auth/sign-in', {}))) as ApiError;
    expect(fromHeader.retryAfterSeconds).toBe(42);
    mockApi({ 'POST /api/auth/sign-in': () => fail(429, 'too_many_attempts', 'Wait.', { retryAfterSeconds: 90 }) });
    const fromBody = (await thrown(apiRequest('POST', '/api/auth/sign-in', {}))) as ApiError;
    expect(fromBody.retryAfterSeconds).toBe(90);
  });

  it('500 carries the reference of the operator’s log line', async () => {
    mockApi({ 'POST /api/commands/account.list': () => fail(500, 'internal_error', 'Unexpected error.', { ref: 'a1b2c3d4' }) });
    const error = (await thrown(callCommand('account.list', {}))) as ApiError;
    expect(error).toMatchObject({ status: 500, reason: 'internal_error', ref: 'a1b2c3d4' });
  });

  it('an answer that is not the API’s format (a proxy’s HTML page) is still an ApiError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Bad gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } })));
    const error = (await thrown(apiRequest('GET', '/api/health'))) as ApiError;
    expect(error).toMatchObject({ status: 502, reason: 'unexpected_response' });
  });

  it('no answer at all is a NetworkError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    expect(await thrown(apiRequest('GET', '/api/health'))).toBeInstanceOf(NetworkError);
  });

  it('a change that waits for confirmation is not success', async () => {
    mockApi({ 'POST /api/commands/journal.post': () => ({ status: 202, body: { status: 'confirmation_required', pendingActionId: 'p' } }) });
    const error = (await thrown(callCommand('journal.post', { id: 'e' }))) as ApiError;
    expect(error).toMatchObject({ status: 202, reason: 'confirmation_required' });
  });
});

describe('401: the session ended', () => {
  it('calls the handler once per request that expected a session', async () => {
    mockApi({ 'POST /api/commands/account.list': () => fail(401, 'unauthenticated', 'Sign in first.') });
    const handler = vi.fn();
    setUnauthenticatedHandler(handler);
    await thrown(callCommand('account.list', {}));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('does not, for the calls that expect it (the session probe, the sign-in)', async () => {
    mockApi({ 'GET /api/auth/session': () => fail(401, 'unauthenticated', 'Sign in first.') });
    const handler = vi.fn();
    setUnauthenticatedHandler(handler);
    await thrown(apiRequest('GET', '/api/auth/session', undefined, { redirectOnUnauthenticated: false }));
    expect(handler).not.toHaveBeenCalled();
  });

  it('wrong credentials (401 invalid_credentials) are not a lost session', async () => {
    mockApi({ 'POST /api/commands/account.list': () => fail(401, 'invalid_credentials', 'No.') });
    const handler = vi.fn();
    setUnauthenticatedHandler(handler);
    await thrown(callCommand('account.list', {}));
    expect(handler).not.toHaveBeenCalled();
  });
});
