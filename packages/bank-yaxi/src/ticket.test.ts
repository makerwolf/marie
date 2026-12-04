import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { issueTicket, ResultVerificationError, verifyResult } from './ticket.js';

const secret = new Uint8Array(Buffer.from('test-secret-bytes-for-signing'));
const b64u = (value: string | Uint8Array): string => Buffer.from(value).toString('base64url');

function resultToken(payload: unknown, key: Uint8Array = secret, alg = 'HS256'): string {
  const head = b64u(JSON.stringify({ typ: 'JWT', alg }));
  const body = b64u(JSON.stringify(payload));
  return `${head}.${body}.${b64u(createHmac('sha256', key).update(`${head}.${body}`).digest())}`;
}

describe('issueTicket', () => {
  const ticket = issueTicket({ keyId: 'key-1', secret, service: 'Transactions', id: 'ticket-1', data: { range: { from: '2026-01-01' } }, nowSeconds: 1_000, lifetimeSeconds: 300 });

  it('has the shape YAXI documents and a valid HS256 signature', () => {
    const [head, body, sig] = ticket.jwt.split('.') as [string, string, string];
    expect(JSON.parse(Buffer.from(head, 'base64url').toString())).toEqual({ typ: 'JWT', alg: 'HS256', kid: 'key-1' });
    expect(JSON.parse(Buffer.from(body, 'base64url').toString())).toEqual({
      data: { service: 'Transactions', id: 'ticket-1', data: { range: { from: '2026-01-01' } } },
      exp: 1_300,
    });
    expect(sig).toBe(b64u(createHmac('sha256', secret).update(`${head}.${body}`).digest()));
    expect(ticket.id).toBe('ticket-1');
  });

  it('puts null where a service has no data', () => {
    const empty = issueTicket({ keyId: 'k', secret, service: 'Accounts', id: 'a', data: undefined, nowSeconds: 0, lifetimeSeconds: 60 });
    expect(JSON.parse(Buffer.from(empty.jwt.split('.')[1] as string, 'base64url').toString()).data.data).toBeNull();
  });
});

describe('verifyResult', () => {
  const good = { exp: 2_000, data: { ticketId: 'ticket-1', data: [{ a: 1 }] } };
  const check = (jwt: string, ticketId = 'ticket-1', nowSeconds = 1_000) => verifyResult({ jwt, secret, ticketId, nowSeconds });

  it('returns the data of a valid result', () => {
    expect(check(resultToken(good))).toEqual([{ a: 1 }]);
  });

  it('accepts a result without exp', () => {
    expect(check(resultToken({ data: good.data }))).toEqual([{ a: 1 }]);
  });

  it('rejects a wrong signature, a wrong key and a tampered body', () => {
    expect(() => check(resultToken(good, new Uint8Array(Buffer.from('another-secret'))))).toThrow(ResultVerificationError);
    const [head, , sig] = resultToken(good).split('.') as [string, string, string];
    expect(() => check(`${head}.${b64u(JSON.stringify({ ...good, data: { ticketId: 'ticket-1', data: [] } }))}.${sig}`)).toThrow(ResultVerificationError);
    expect(() => check('a.b')).toThrow(ResultVerificationError);
    expect(() => check(`${head}.x.`)).toThrow(ResultVerificationError);
  });

  it('rejects another ticket id', () => {
    expect(() => check(resultToken(good), 'ticket-2')).toThrow(ResultVerificationError);
  });

  it('rejects an expired result', () => {
    expect(() => check(resultToken(good), 'ticket-1', 2_000)).toThrow(ResultVerificationError);
    expect(() => check(resultToken({ ...good, exp: 'soon' }))).toThrow(ResultVerificationError);
  });

  it('rejects another algorithm', () => {
    expect(() => check(resultToken(good, secret, 'none'))).toThrow(ResultVerificationError);
  });

  it('does not put the token or the secret into its message', () => {
    const token = resultToken(good, new Uint8Array(Buffer.from('another-secret')));
    try {
      check(token);
    } catch (error) {
      expect(String((error as Error).message)).not.toContain(token);
      expect(String((error as Error).message)).not.toContain('test-secret');
    }
  });
});
