/**
 * The one place that talks to the server. Every request carries what the API requires (`X-Marie-Request: 1` on every
 * state-changing request, JSON content type, the session cookie that the browser adds by itself) and every failure
 * becomes an `ApiError` or a `NetworkError`. No business logic lives here or anywhere else in the browser: the screens
 * call commands, and the server decides.
 */
import { ApiError, NetworkError, parseErrorBody } from './errors';
import type { CommandName, CommandTypes } from './generated';

export type CommandInput<N extends CommandName> = CommandTypes[N]['input'];
export type CommandOutput<N extends CommandName> = CommandTypes[N]['output'];

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RequestOptions {
  readonly signal?: AbortSignal;
  /**
   * A 401 normally means the session ended: the handler set with `setUnauthenticatedHandler` sends the user to the
   * sign-in page and remembers where he was. Calls that expect a 401 (the session probe, the sign-in itself) pass false.
   */
  readonly redirectOnUnauthenticated?: boolean;
}

let unauthenticatedHandler: (() => void) | undefined;

/** Called when a request that expected a session got a 401. Set once by the app. */
export function setUnauthenticatedHandler(handler: (() => void) | undefined): void {
  unauthenticatedHandler = handler;
}

/** For requests made outside `apiRequest` (the upload): the session ended. */
export function notifyUnauthenticated(): void {
  unauthenticatedHandler?.();
}

export async function apiRequest<T>(method: Method, path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (method !== 'GET') headers['X-Marie-Request'] = '1';
  let payload: string | undefined;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      ...(payload !== undefined && { body: payload }),
      ...(options.signal !== undefined && { signal: options.signal }),
    });
  } catch (error) {
    if (options.signal?.aborted === true) throw error;
    throw new NetworkError({ cause: error });
  }

  if (response.status === 202) {
    // A human actor normally never gets this; if one does, the change did not happen yet and must not look like success.
    throw new ApiError(202, { reason: 'confirmation_required', message: 'The change waits for a confirmation.' });
  }
  if (response.ok) {
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    return (text === '' ? undefined : JSON.parse(text)) as T;
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    parsed = undefined;
  }
  const error = new ApiError(response.status, parseErrorBody(parsed, response.status, response.headers.get('Retry-After')));
  if (response.status === 401 && error.reason === 'unauthenticated' && options.redirectOnUnauthenticated !== false) unauthenticatedHandler?.();
  throw error;
}

/** Calls a command by name: `POST /api/commands/{name}`. Input and output are typed from the generated catalog. */
export function callCommand<N extends CommandName>(name: N, input: CommandInput<N>, options?: RequestOptions): Promise<CommandOutput<N>> {
  return apiRequest<CommandOutput<N>>('POST', `/api/commands/${encodeURIComponent(name)}`, input, options);
}
