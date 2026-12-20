/**
 * The two endpoints that carry bytes (docs/spikes/0018, "Bytes"): the upload of a file (raw body, name in a header) and the
 * download of a stored file. Every download is written to the file access log by the server; the browser keeps the bytes
 * only for as long as the page that asked for them holds them (nothing is cached: `no-store`, no service worker).
 */
import { ApiError, NetworkError, parseErrorBody } from './errors';
import { notifyUnauthenticated, type CommandOutput } from './client';

export type ReceiptKind = 'invoice' | 'till_receipt' | 'credit_note' | 'other' | 'self_billing';
export type ReceiptDirection = 'expense' | 'income';
export type CaptureResult = CommandOutput<'receipt.capture'>;

/**
 * The bytes of a stored file. `download: true` is for the explicit download button: the server records it as a download (the
 * file has then left MARIE, which matters for reopening an issued invoice) and not as a view inside the application.
 */
export function fetchFileBytes(fileId: string, signal?: AbortSignal, options: { download?: boolean } = {}): Promise<{ bytes: ArrayBuffer; contentType: string }> {
  return fetchBytes(`/api/files/${encodeURIComponent(fileId)}${options.download === true ? '?download=1' : ''}`, signal);
}

/** Bytes from an endpoint of this origin (a stored file, or the preview PDF of an invoice draft). */
export async function fetchBytes(url: string, signal?: AbortSignal): Promise<{ bytes: ArrayBuffer; contentType: string }> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      ...(signal !== undefined && { signal }),
    });
  } catch (error) {
    if (signal?.aborted === true) throw error;
    throw new NetworkError({ cause: error });
  }
  if (!response.ok) {
    if (response.status === 401) notifyUnauthenticated();
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      parsed = undefined;
    }
    throw new ApiError(response.status, parseErrorBody(parsed, response.status, response.headers.get('Retry-After')));
  }
  return { bytes: await response.arrayBuffer(), contentType: response.headers.get('Content-Type') ?? 'application/octet-stream' };
}

export interface UploadOptions {
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

/**
 * Sends one file as the raw request body with `XMLHttpRequest` (the only way to see the progress of a request body). Resolves
 * with the parsed answer; rejects with an `ApiError` the way `callCommand` does, so the same messages apply.
 */
function postFile<T>(url: string, file: File, options: UploadOptions & { headers?: Record<string, string> }): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', url);
    request.withCredentials = true;
    request.setRequestHeader('X-Marie-Request', '1');
    request.setRequestHeader('X-Marie-File-Name', encodeURIComponent(file.name));
    request.setRequestHeader('Content-Type', 'application/octet-stream');
    request.setRequestHeader('Accept', 'application/json');
    for (const [name, value] of Object.entries(options.headers ?? {})) request.setRequestHeader(name, value);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) options.onProgress?.(event.loaded / event.total);
    };
    request.onerror = () => reject(new NetworkError());
    request.onabort = () => reject(new DOMException('Aborted', 'AbortError'));
    request.onload = () => {
      let body: unknown;
      try {
        body = request.responseText === '' ? undefined : JSON.parse(request.responseText);
      } catch {
        body = undefined;
      }
      if (request.status >= 200 && request.status < 300) {
        options.onProgress?.(1);
        resolve(body as T);
      } else {
        const error = new ApiError(request.status, parseErrorBody(body, request.status, request.getResponseHeader('Retry-After')));
        if (request.status === 401 && error.reason === 'unauthenticated') notifyUnauthenticated();
        reject(error);
      }
    };
    options.signal?.addEventListener('abort', () => request.abort(), { once: true });
    request.send(file);
  });
}

/**
 * Uploads one receipt file. Resolves with the capture result (`created: false` and `duplicateOf` when the bytes were there
 * already).
 */
export function uploadReceipt(file: File, options: UploadOptions & { kind?: ReceiptKind; direction?: ReceiptDirection; extractionHint?: string; readLater?: boolean; morePages?: boolean } = {}): Promise<CaptureResult> {
  const parts = [...(options.kind === undefined ? [] : [`kind=${options.kind}`]), ...(options.direction === undefined ? [] : [`direction=${options.direction}`]), ...(options.morePages === true ? ['read=pages'] : options.readLater === true ? ['read=later'] : [])];
  const query = parts.length === 0 ? '' : `?${parts.join('&')}`;
  // The hint travels in a header, not in the address (which is logged); the server reads it percent-decoded.
  const hint = options.extractionHint?.trim() ?? '';
  return postFile<CaptureResult>(`/api/files/receipts${query}`, file, hint === '' ? options : { ...options, headers: { 'X-Marie-Extraction-Hint': encodeURIComponent(hint) } });
}

export type StatementUploadResult = CommandOutput<'bank_statement.upload'>;

/** Uploads a bank statement (camt.053 or CSV) for a bank account. Nothing is imported yet: the answer carries the preview. */
export function uploadBankStatement(file: File, bankAccountId: string, options: UploadOptions = {}): Promise<StatementUploadResult> {
  return postFile<StatementUploadResult>(`/api/files/bank-statements?bankAccountId=${encodeURIComponent(bankAccountId)}`, file, options);
}

/**
 * Stores an image as the company logo, or with `purpose: 'letter_paper'` as the letter paper of a layout (a larger limit; the server checks type, size and
 * colour model either way), or with `purpose: 'font'` a TTF or OTF file for `font.create` (ADR-0050 slice 6). Resolves with the id of the stored file.
 */
export async function uploadLogo(file: File, purpose: 'logo' | 'letter_paper' | 'font' = 'logo'): Promise<string> {
  let response: Response;
  try {
    response = await fetch('/api/files/logo', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Marie-Request': '1', 'X-Marie-File-Name': encodeURIComponent(file.name), 'Content-Type': 'application/octet-stream', Accept: 'application/json', ...(purpose !== 'logo' && { 'X-Marie-File-Purpose': purpose }) },
      body: file,
    });
  } catch (error) {
    throw new NetworkError({ cause: error });
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    const error = new ApiError(response.status, parseErrorBody(body, response.status, response.headers.get('Retry-After')));
    if (response.status === 401 && error.reason === 'unauthenticated') notifyUnauthenticated();
    throw error;
  }
  return (body as { fileId: string }).fileId;
}

export type LayoutImportResult = CommandOutput<'layout.import'>;

/**
 * Makes a layout from a layout file (ADR-0050 slice 6): the file is the raw request body (up to 25 MB), the optional name goes in a header. A file MARIE
 * refuses as a whole rejects with an `ApiError`; a layout with problems resolves with `created: false` and the problems.
 */
export async function importLayoutFile(file: File, name?: string): Promise<LayoutImportResult> {
  let response: Response;
  try {
    response = await fetch('/api/layouts/import', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Marie-Request': '1', 'Content-Type': 'application/octet-stream', Accept: 'application/json', ...(name !== undefined && name.trim() !== '' && { 'X-Marie-Layout-Name': encodeURIComponent(name.trim()) }) },
      body: file,
    });
  } catch (error) {
    throw new NetworkError({ cause: error });
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    const error = new ApiError(response.status, parseErrorBody(body, response.status, response.headers.get('Retry-After')));
    if (response.status === 401 && error.reason === 'unauthenticated') notifyUnauthenticated();
    throw error;
  }
  return body as LayoutImportResult;
}
