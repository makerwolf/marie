/** Themes of the signed-in person (ADR-0061): routes under `/api/me`, not commands. */
import type { ContrastProblem, Palette, ThemeFile } from '@marie/shared-ui/browser';
import { apiRequest } from './client';

export interface ThemeView {
  /** `builtin:<key>` or the uuid of an own theme; the choice holds the same string. */
  readonly id: string;
  readonly builtin: boolean;
  readonly name: string;
  readonly file: ThemeFile;
  readonly resolved: { readonly light?: Palette; readonly dark?: Palette };
  readonly contrastProblems: readonly ContrastProblem[];
  readonly createdAt: string | null;
}

export interface ThemeList {
  readonly themes: readonly ThemeView[];
  readonly choice: string | null;
}

export interface FileProblem {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

const ref = (id: string): string => encodeURIComponent(id);

export const themesApi = {
  list: () => apiRequest<ThemeList>('GET', '/api/me/themes'),
  create: (file: unknown) => apiRequest<{ theme: ThemeView; choice: string | null }>('POST', '/api/me/themes', file),
  rename: (id: string, name: string) => apiRequest<{ theme: ThemeView }>('PATCH', `/api/me/themes/${ref(id)}`, { name }),
  remove: (id: string) => apiRequest<{ choice: string | null }>('DELETE', `/api/me/themes/${ref(id)}`),
  choose: (choice: string | null) => apiRequest<{ choice: string | null }>('PUT', '/api/me/theme-choice', { choice }),
  exportUrl: (id: string) => `/api/me/themes/${ref(id)}/export`,
};

export const THEMES_QUERY_KEY = ['me', 'themes'] as const;
