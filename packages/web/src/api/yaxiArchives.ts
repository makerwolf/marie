/** The diagnostic archives of failed YAXI calls (ADR-0032, section 5): plain routes, not commands, for the owner only. */
import { apiRequest } from './client';

export interface YaxiArchive {
  readonly name: string;
  readonly keptAt: string;
  readonly sizeBytes: number;
}

export interface YaxiArchiveList {
  /** False: this server keeps no archives. */
  readonly available: boolean;
  readonly archives: readonly YaxiArchive[];
}

export const YAXI_ARCHIVES_KEY = ['bank-fetch', 'yaxi-archives'] as const;

export const yaxiArchivesApi = {
  list: (signal?: AbortSignal) => apiRequest<YaxiArchiveList>('GET', '/api/bank-fetch/yaxi-archives', undefined, signal !== undefined ? { signal } : {}),
  downloadUrl: (name: string) => `/api/bank-fetch/yaxi-archives/${encodeURIComponent(name)}`,
};
