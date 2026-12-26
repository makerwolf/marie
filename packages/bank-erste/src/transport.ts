/**
 * The HTTPS calls to the bank: mutual TLS with the organization's client certificate over `node:https`. Server verification is always on,
 * redirects are not followed (a 3xx is an answer like any other), the answer is capped and every call has a deadline.
 * Errors carry a code only: no address, header, body or PEM.
 */
import { Agent, request as httpsRequest } from 'node:https';

export interface TransportRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal | undefined;
}

export interface TransportResponse {
  status: number;
  text: string;
}

export type Transport = (request: TransportRequest) => Promise<TransportResponse>;

export type TransportErrorCode =
  /** The client certificate or its key was refused: by Node when it read them, or by the server in the TLS handshake. */
  | 'client_certificate'
  | 'timeout'
  | 'aborted'
  | 'too_large'
  | 'host_not_allowed'
  | 'network';

export class TransportError extends Error {
  constructor(readonly code: TransportErrorCode) {
    super(`The call to the bank did not work (${code}).`);
    this.name = 'TransportError';
  }
}

export const REQUEST_TIMEOUT_MS = 30_000;
export const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

/** The hosts of the notes (spike 0047, "Hosts and credentials"). Nothing else is ever called. */
export const BANK_HOSTS: ReadonlySet<string> = new Set(['webapi.developers.erstegroup.com', 'idp.developers.erstegroup.com']);

/**
 * TLS alerts of a server that does not accept the client certificate, and Node's own refusals of the PEM texts. A server that only closes the
 * connection (a Node server does) cannot be told from a network fault.
 */
export const isCertificateRefusal = (code: unknown): boolean => typeof code === 'string' && /ALERT_(?:CERTIFICATE|UNKNOWN_CA|BAD_CERTIFICATE|UNSUPPORTED_CERTIFICATE|ACCESS_DENIED)|^ERR_OSSL_/.test(code);

export interface TlsIdentity {
  certificate: string;
  privateKey: string;
}

/** For the test of this file only, never passed by the adapter: a local server with its own authority stands in for the bank. */
export interface TestTarget {
  ca: string;
  host: string;
  port: number;
}

export function createHttpsTransport(identity: TlsIdentity, test?: TestTarget, limits: { timeoutMs?: number; maxBytes?: number } = {}): Transport {
  const timeoutMs = limits.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const maxBytes = limits.maxBytes ?? MAX_RESPONSE_BYTES;
  // No pool: a connection opened with one organization's certificate is never reused by anything else.
  const agent = new Agent({ keepAlive: false, maxCachedSessions: 0 });

  return (input) =>
    new Promise((resolve, reject) => {
      const url = new URL(input.url);
      if (url.protocol !== 'https:' || (test === undefined && (!BANK_HOSTS.has(url.hostname) || url.port !== ''))) {
        reject(new TransportError('host_not_allowed'));
        return;
      }
      const deadline = AbortSignal.timeout(timeoutMs);
      const signal = input.signal === undefined ? deadline : AbortSignal.any([input.signal, deadline]);
      const fail = (error: unknown): void => {
        if (error instanceof TransportError) return reject(error);
        if (deadline.aborted) return reject(new TransportError('timeout'));
        if (input.signal?.aborted === true) return reject(new TransportError('aborted'));
        const code = (error as { code?: unknown } | null)?.code;
        reject(new TransportError(isCertificateRefusal(code) ? 'client_certificate' : 'network'));
      };
      try {
        const body = input.body === undefined ? undefined : Buffer.from(input.body, 'utf8');
        const request = httpsRequest(
          {
            method: input.method,
            host: test?.host ?? url.hostname,
            port: test?.port ?? 443,
            servername: url.hostname,
            path: `${url.pathname}${url.search}`,
            headers: { ...input.headers, host: url.host, ...(body !== undefined && { 'content-length': String(body.length) }) },
            cert: identity.certificate,
            key: identity.privateKey,
            ...(test !== undefined && { ca: test.ca }),
            // Stated, so that NODE_TLS_REJECT_UNAUTHORIZED=0 cannot switch it off.
            rejectUnauthorized: true,
            agent,
            signal,
          },
          (response) => {
            const chunks: Buffer[] = [];
            let size = 0;
            response.on('data', (chunk: Buffer) => {
              size += chunk.length;
              if (size > maxBytes) {
                reject(new TransportError('too_large'));
                request.destroy();
                return;
              }
              chunks.push(chunk);
            });
            response.on('error', fail);
            response.on('aborted', () => fail(undefined));
            response.on('end', () => resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
          },
        );
        request.on('error', fail);
        request.end(body);
      } catch (error) {
        fail(error);
      }
    });
}
