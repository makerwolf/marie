/** Updates from the web app (ADR-0064): plain routes of the installation owner, not commands. */
import { apiRequest, notifyUnauthenticated } from './client';
import { ApiError, NetworkError, parseErrorBody } from './errors';

export type Comparison = 'newer' | 'same' | 'older' | 'uncomparable' | 'unknown';
export type UpdateStep = 'downloading' | 'backup' | 'building' | 'starting' | 'done' | 'failed';

export interface UpdateState {
  readonly id: string;
  readonly tag: string;
  readonly from: string | null;
  readonly step: UpdateStep;
  /** `download_failed`, `unpack_failed`, `refused` or `update_failed`. */
  readonly error: string | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
}

export interface UpdateOwnerView {
  readonly isInstallationOwner: true;
  readonly installedVersion: string | null;
  readonly checkEnabled: boolean;
  readonly lastCheck: { readonly at: string; readonly error: string | null } | null;
  readonly release: { readonly tag: string; readonly name: string; readonly notes: string; readonly url: string | null } | null;
  readonly comparison: Comparison;
  readonly host: { readonly available: boolean; readonly installed: string | null };
  /** False: the update service may answer, but the server may not leave a request in its folder. */
  readonly folderWritable: boolean;
  readonly request: { readonly id: string; readonly tag: string; readonly requestedAt: string } | null;
  readonly state: UpdateState | null;
  readonly requestExpired: boolean;
}

export type UpdateView = UpdateOwnerView | { readonly isInstallationOwner: false };

export const UPDATE_KEY = ['installation', 'update'] as const;

/** A 202 is the success of the start; `apiRequest` would take it for "waits for a confirmation" (the agents' protocol). */
async function accepted(path: string, body: unknown): Promise<void> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { Accept: 'application/json', 'X-Marie-Request': '1', 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      body: JSON.stringify(body),
    });
  } catch (error) {
    throw new NetworkError({ cause: error });
  }
  if (response.ok) return;
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    parsed = undefined;
  }
  const error = new ApiError(response.status, parseErrorBody(parsed, response.status, response.headers.get('Retry-After')));
  if (response.status === 401 && error.reason === 'unauthenticated') notifyUnauthenticated();
  throw error;
}

export const updateApi = {
  view: (signal?: AbortSignal) => apiRequest<UpdateView>('GET', '/api/installation/update', undefined, signal !== undefined ? { signal } : {}),
  setCheckEnabled: (checkEnabled: boolean) => apiRequest<{ checkEnabled: boolean }>('PUT', '/api/installation/update-settings', { checkEnabled }),
  check: () => apiRequest<{ outcome: 'checked' | 'too_soon'; view: UpdateOwnerView }>('POST', '/api/installation/update/check', {}),
  start: (body: { tag: string; password: string; code: string; allowUncomparable: boolean }) => accepted('/api/installation/update', body),
};
