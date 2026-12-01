/**
 * One record from the old system for the company profile (ADR-0024, "Company data"): a single `GET /SevClient`, with exactly the network
 * rules of the export (`sevdeskGet`: fixed host, `GET` only, `redirect: 'error'`, the token only in the `Authorization` header, errors as
 * codes). Nothing is written to disk and nothing is kept; the answer goes to the caller, who hands it to `companyProposal`.
 */
import { FetchExportError, sevdeskGet } from './fetch-export.js';

export const COMPANY_FETCH_TIMEOUT_MS = 15_000;

export interface FetchCompanyRecordOptions {
  /** The token of the account. Sent only as the `Authorization` header. */
  readonly token: string;
  /** The network. The module never uses the global one by itself. */
  readonly fetch: typeof fetch;
  /** The request is aborted after this long (default 15 s); the failure is `import_fetch_network`. */
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/** The answer of `/SevClient` (`{ total, objects: [ … ] }`). Throws `FetchExportError`. */
export async function fetchCompanyRecord(options: FetchCompanyRecordOptions): Promise<unknown> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? COMPANY_FETCH_TIMEOUT_MS);
  const onAbort = (): void => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  if (options.signal?.aborted === true) controller.abort();
  try {
    const answer = await sevdeskGet(
      {
        token: options.token,
        fetch: options.fetch,
        signal: controller.signal,
        delayMs: 0,
        attempts: 1,
        wait: async () => {
          if (controller.signal.aborted) throw new FetchExportError(timedOut ? 'import_fetch_network' : 'import_fetch_cancelled');
        },
      },
      '/SevClient',
      { limit: 10 },
    );
    if (answer.status !== 200 || answer.json === undefined || answer.json === null || typeof answer.json !== 'object') throw new FetchExportError('import_fetch_unexpected_response');
    return answer.json;
  } catch (error) {
    // an abort that came from the timeout is a network failure, not a cancellation
    if (error instanceof FetchExportError && error.code === 'import_fetch_cancelled' && timedOut) throw new FetchExportError('import_fetch_network');
    throw error;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}
