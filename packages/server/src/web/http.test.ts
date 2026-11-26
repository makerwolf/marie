import { describe, expect, it } from 'vitest';
import type { RejectionReason } from '@marie/core';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { HttpError, REJECTION_STATUS, isJsonContentType, readBody, readJson, toHttpResult } from './http.js';

describe('result mapping', () => {
  it('maps an executed command to 200 with the output as the body, and exposes the audit sequence number', () => {
    expect(toHttpResult({ status: 'executed', output: { id: 1 }, auditSeq: 7 })).toEqual({
      status: 200,
      body: { id: 1 },
      headers: { 'X-Marie-Audit-Seq': '7' },
    });
    expect(toHttpResult({ status: 'executed', output: [], auditSeq: null })).toEqual({ status: 200, body: [] });
  });

  it('maps a held command to 202 with the pending action and its preview', () => {
    expect(toHttpResult({ status: 'confirmation_required', pendingActionId: 'p1', preview: { lines: 2 } })).toEqual({
      status: 202,
      body: { status: 'confirmation_required', pendingActionId: 'p1', preview: { lines: 2 } },
    });
    expect(toHttpResult({ status: 'confirmation_required', pendingActionId: 'p1' }).body).toEqual({ status: 'confirmation_required', pendingActionId: 'p1' });
  });

  it('maps a decline to 200', () => {
    expect(toHttpResult({ status: 'declined', pendingActionId: 'p1' })).toEqual({ status: 200, body: { status: 'declined', pendingActionId: 'p1' } });
  });

  it('decides every rejection once: 400, 403, 404, 409 and 422', () => {
    const expected: Record<RejectionReason, number> = {
      invalid_input: 400,
      forbidden: 403,
      not_allowed_to_decide: 403,
      unknown_command: 404,
      unknown_pending_action: 404,
      not_pending: 409,
      domain_error: 422,
      preview_failed: 422,
    };
    expect(REJECTION_STATUS).toEqual(expected);
    for (const [reason, status] of Object.entries(expected)) {
      const mapped = toHttpResult({ status: 'rejected', reason: reason as RejectionReason, details: 'why', code: 'some_code' });
      expect(mapped.status).toBe(status);
      expect(mapped.body).toMatchObject({ error: { reason, code: 'some_code' } });
    }
  });

  it('gives a rejection the stable shape { error: { reason, code?, message } } and keeps the missing scope to itself', () => {
    expect(toHttpResult({ status: 'rejected', reason: 'domain_error', code: 'period_closed', details: 'The period is closed.' }).body).toEqual({
      error: { reason: 'domain_error', code: 'period_closed', message: 'The period is closed.' },
    });
    const forbidden = toHttpResult({ status: 'rejected', reason: 'forbidden', details: 'missing scope ledger:post' });
    expect(forbidden.body).toEqual({ error: { reason: 'forbidden', message: 'You are not allowed to do this.' } });
  });

  it('turns an HttpError into the same body', () => {
    expect(new HttpError(429, 'too_many_attempts', 'Slow down.', { extra: { retryAfterSeconds: 5 } }).body()).toEqual({
      error: { reason: 'too_many_attempts', message: 'Slow down.', retryAfterSeconds: 5 },
    });
  });
});

const requestOf = (body: string | Buffer, headers: Record<string, string> = {}): IncomingMessage =>
  Object.assign(Readable.from([Buffer.from(body)]), { headers }) as unknown as IncomingMessage;

describe('request bodies', () => {
  it('accepts application/json only, with an optional UTF-8 charset', () => {
    expect(isJsonContentType('application/json')).toBe(true);
    expect(isJsonContentType('Application/JSON; charset=utf-8')).toBe(true);
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/json; charset=latin1', undefined]) {
      expect(isJsonContentType(type), String(type)).toBe(false);
    }
  });

  it('refuses a body that is not JSON of the right type, and anything but an object', async () => {
    await expect(readJson(requestOf('{"a":1}', { 'content-type': 'text/plain' }), 100)).rejects.toMatchObject({ status: 415, reason: 'unsupported_media_type' });
    await expect(readJson(requestOf('{', { 'content-type': 'application/json' }), 100)).rejects.toMatchObject({ status: 400, reason: 'invalid_json' });
    await expect(readJson(requestOf('[1]', { 'content-type': 'application/json' }), 100)).rejects.toMatchObject({ status: 400, reason: 'invalid_json' });
    await expect(readJson(requestOf('"x"', { 'content-type': 'application/json' }), 100)).rejects.toMatchObject({ status: 400 });
    expect(await readJson(requestOf('{"a":1}', { 'content-type': 'application/json' }), 100)).toEqual({ a: 1 });
    expect(await readJson(requestOf(''), 100)).toEqual({});
  });

  it('enforces the size limit while reading, and from Content-Length before reading', async () => {
    await expect(readBody(requestOf('x'.repeat(101)), 100)).rejects.toMatchObject({ status: 413, reason: 'payload_too_large' });
    await expect(readBody(requestOf('x', { 'content-length': '101' }), 100)).rejects.toMatchObject({ status: 413 });
    expect((await readBody(requestOf('x'.repeat(100)), 100)).length).toBe(100);
  });
});
