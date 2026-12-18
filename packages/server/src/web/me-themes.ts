/**
 * Themes of the signed-in person (ADR-0061, slice 1): not commands, so no organization, no audit log of an organization and no agent tool.
 * The routes are in `api.ts`; this file holds what they share: the views and the rules.
 */
import type { PgAuthStore } from '@marie/db';
import {
  BUILTIN_THEMES,
  BUILTIN_THEME_KEYS,
  THEMES_PER_PERSON,
  THEME_NAME_MAX,
  contrastProblems,
  isBuiltinThemeKey,
  parseThemeFile,
  resolveTheme,
  type ContrastProblem,
  type Palette,
  type ThemeFile,
} from '@marie/shared-ui/browser';
import { HttpError } from './http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export interface ThemeView {
  /** `builtin:<key>` for a built-in theme, else the uuid of an own theme. This is also what the choice holds. */
  readonly id: string;
  readonly builtin: boolean;
  readonly name: string;
  readonly file: ThemeFile;
  readonly resolved: { readonly light?: Palette; readonly dark?: Palette };
  /** Computed now, not when the theme was stored. */
  readonly contrastProblems: readonly ContrastProblem[];
  readonly createdAt: string | null;
}

function viewOf(id: string, builtin: boolean, file: ThemeFile, createdAt: string | null): ThemeView {
  const resolved = resolveTheme(file);
  const { name: _name, ...palettes } = resolved;
  return { id, builtin, name: file.name, file, resolved: palettes, contrastProblems: contrastProblems(resolved), createdAt };
}

/** A stored file was parsed once; it is read again so that a changed format never reaches a client unchecked. */
function storedFile(name: string, stored: unknown): ThemeFile {
  const parsed = parseThemeFile(stored);
  if (parsed.ok) return parsed.theme;
  // Cannot happen for a row made by `create`; a file that a later version reads differently still shows its name.
  return { format: 'marie-theme', version: 1, name, light: {} };
}

export async function themeList(store: PgAuthStore, userId: string): Promise<{ themes: ThemeView[]; choice: string | null }> {
  const own = await store.listThemes(userId);
  return {
    themes: [
      ...BUILTIN_THEME_KEYS.map((key) => viewOf(`builtin:${key}`, true, BUILTIN_THEMES[key], null)),
      ...own.map((row) => viewOf(row.id, false, storedFile(row.name, row.theme), row.createdAt.toISOString())),
    ],
    choice: await store.themeChoice(userId),
  };
}

export async function themeView(store: PgAuthStore, userId: string, ref: string): Promise<ThemeView> {
  const found = (await themeList(store, userId)).themes.find((view) => view.id === ref);
  if (found === undefined) throw new HttpError(404, 'not_found', 'No such theme.');
  return found;
}

export async function themeCreate(store: PgAuthStore, userId: string, input: Record<string, unknown>): Promise<{ theme: ThemeView; choice: string | null }> {
  const parsed = parseThemeFile(input);
  if (!parsed.ok) {
    throw new HttpError(400, 'invalid_input', 'This is not a valid theme file.', { code: 'theme_invalid', extra: { problems: parsed.problems } });
  }
  const problems = contrastProblems(resolveTheme(parsed.theme));
  if (problems.length > 0) {
    throw new HttpError(400, 'invalid_input', 'The colours of this theme are too hard to read.', { code: 'theme_contrast', extra: { problems } });
  }
  const id = await store.createTheme(userId, parsed.theme.name, parsed.theme, THEMES_PER_PERSON);
  if (id === null) {
    throw new HttpError(400, 'invalid_input', `At most ${THEMES_PER_PERSON} themes per person. Delete one first.`, { code: 'theme_limit', extra: { limit: THEMES_PER_PERSON } });
  }
  return { theme: await themeView(store, userId, id), choice: await store.themeChoice(userId) };
}

function ownId(ref: string): string {
  if (ref.startsWith('builtin:')) throw new HttpError(400, 'invalid_input', 'A built-in theme cannot be renamed or deleted.', { code: 'theme_builtin' });
  if (!UUID.test(ref)) throw new HttpError(404, 'not_found', 'No such theme.');
  return ref;
}

export async function themeRename(store: PgAuthStore, userId: string, ref: string, body: Record<string, unknown>): Promise<{ theme: ThemeView }> {
  const id = ownId(ref);
  const name = typeof body['name'] === 'string' ? body['name'].trim() : '';
  if (name === '' || [...name].length > THEME_NAME_MAX) {
    throw new HttpError(400, 'invalid_input', `"name" must be 1 to ${THEME_NAME_MAX} characters.`);
  }
  if (!(await store.renameTheme(userId, id, name))) throw new HttpError(404, 'not_found', 'No such theme.');
  return { theme: await themeView(store, userId, id) };
}

export async function themeDelete(store: PgAuthStore, userId: string, ref: string): Promise<{ choice: string | null }> {
  const id = ownId(ref);
  if (!(await store.deleteTheme(userId, id))) throw new HttpError(404, 'not_found', 'No such theme.');
  return { choice: await store.themeChoice(userId) };
}

/** `null`, `builtin:<key>` or the id of an own theme. Another person's id is 404, as an unknown one. */
export async function themeChoiceSet(store: PgAuthStore, userId: string, body: Record<string, unknown>): Promise<{ choice: string | null }> {
  const choice = body['choice'];
  if (choice !== null && typeof choice !== 'string') {
    throw new HttpError(400, 'invalid_input', '"choice" must be null, "builtin:<key>" or the id of an own theme.');
  }
  if (typeof choice === 'string' && choice.startsWith('builtin:')) {
    if (!isBuiltinThemeKey(choice.slice('builtin:'.length))) throw new HttpError(404, 'not_found', 'No such theme.');
  } else if (typeof choice === 'string' && !UUID.test(choice)) {
    throw new HttpError(404, 'not_found', 'No such theme.');
  }
  if (!(await store.setThemeChoice(userId, choice))) throw new HttpError(404, 'not_found', 'No such theme.');
  return { choice };
}

/** The file name of a download: the theme's name as ASCII words, `.marie-theme.json` after it. */
export function themeFileName(name: string): string {
  const slug = name
    .replace(/ß/gu, 'ss')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 40)
    .replace(/-+$/u, '');
  return `${slug === '' ? 'theme' : slug}.marie-theme.json`;
}

/** The reference in a path: `builtin:forest` may come percent-encoded. */
export function themeRefOf(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(404, 'not_found', 'No such theme.');
  }
}
