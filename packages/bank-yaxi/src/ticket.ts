/**
 * Service tickets and the check of result tokens (YAXI: https://docs.yaxi.tech/getting-started.html, /verify.html).
 * A ticket is a JWT (HS256) that the operator's secret signs; the result of a call comes back as a JWT signed with the same secret.
 * Nothing here is ever logged or put into an error message: not the secret, not a token.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

/** The only services MARIE asks for. The type cannot name a payment service. */
export type TicketService = 'Accounts' | 'Balances' | 'Transactions';

export interface IssuedTicket {
  /** The id inside the ticket; a result carries it back as `ticketId`. */
  id: string;
  /** The signed token. Secret for the lifetime of the ticket. */
  jwt: string;
}

export class ResultVerificationError extends Error {
  /** Which check failed; a fixed word, never a value of the token. */
  constructor(readonly code: 'format' | 'signature' | 'algorithm' | 'expired' | 'content' | 'ticket_id') {
    super('The result of the provider could not be verified.');
    this.name = 'ResultVerificationError';
  }
}

const base64url = (value: string | Uint8Array): string => Buffer.from(value).toString('base64url');

function signature(secret: Uint8Array, signingInput: string): Buffer {
  return createHmac('sha256', secret).update(signingInput).digest();
}

export function issueTicket(input: {
  keyId: string;
  secret: Uint8Array;
  service: TicketService;
  id: string;
  /** Service data (account, range, ...); null for none. */
  data: unknown;
  /** Unix seconds now. */
  nowSeconds: number;
  lifetimeSeconds: number;
}): IssuedTicket {
  const header = base64url(JSON.stringify({ typ: 'JWT', alg: 'HS256', kid: input.keyId }));
  const body = base64url(
    JSON.stringify({ data: { service: input.service, id: input.id, data: input.data ?? null }, exp: input.nowSeconds + input.lifetimeSeconds }),
  );
  const signingInput = `${header}.${body}`;
  return { id: input.id, jwt: `${signingInput}.${base64url(signature(input.secret, signingInput))}` };
}

/**
 * Checks a result token and returns its data: the HMAC (constant-time compare), the algorithm, `exp` when present and the ticket id.
 * Anything wrong throws a {@link ResultVerificationError} without saying what was wrong beyond the class of the problem.
 */
export function verifyResult(input: { jwt: string; secret: Uint8Array; ticketId: string; nowSeconds: number }): unknown {
  const parts = input.jwt.split('.');
  if (parts.length !== 3) throw new ResultVerificationError('format');
  const [header, body, given] = parts as [string, string, string];
  const wanted = signature(input.secret, `${header}.${body}`);
  const got = Buffer.from(given, 'base64url');
  if (got.length !== wanted.length || !timingSafeEqual(got, wanted)) throw new ResultVerificationError('signature');
  let head: unknown;
  let payload: unknown;
  try {
    head = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw new ResultVerificationError('format');
  }
  if (typeof head !== 'object' || head === null || (head as { alg?: unknown }).alg !== 'HS256') throw new ResultVerificationError('algorithm');
  if (typeof payload !== 'object' || payload === null) throw new ResultVerificationError('content');
  const { exp, data } = payload as { exp?: unknown; data?: unknown };
  // A result without `exp` is accepted: whether YAXI always sets it is not documented where this was written. When it is there it must hold.
  if (exp !== undefined && (typeof exp !== 'number' || exp <= input.nowSeconds)) throw new ResultVerificationError('expired');
  if (typeof data !== 'object' || data === null) throw new ResultVerificationError('content');
  const { ticketId, data: content } = data as { ticketId?: unknown; data?: unknown };
  if (ticketId !== input.ticketId) throw new ResultVerificationError('ticket_id');
  return content;
}
