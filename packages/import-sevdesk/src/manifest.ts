/**
 * The seal of an export (docs/adr/0022-open-years-from-another-system.md, section 6). `scripts/sevdesk-export.mjs`
 * writes `manifest.json` last: for every file under the export directory its path, size, SHA-256, the time it was
 * fetched and the API path it came from. Before the import reads anything it checks that the directory still holds
 * exactly those files with exactly those bytes.
 *
 * What a check says: unchanged since the manifest was written. It does not say what sevdesk sent.
 *
 * Privacy: a result holds a status, the SHA-256 of the manifest file itself and counts by kind of problem. Never a
 * path, a name, the hash of a single file or any content: the files of an export hold the account's data.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export const MANIFEST_FILE_NAME = 'manifest.json';
export const MANIFEST_VERSION = 1;

export interface ManifestFile {
  /** Relative to the export directory, forward slashes. */
  readonly path: string;
  readonly size: number;
  /** Lower-case hex SHA-256 of the bytes as written. */
  readonly sha256: string;
  readonly fetchedAt: string;
  /** The API path (no host, no query string); null for a file no request made (`summary.json`). */
  readonly requestPath: string | null;
}

export interface Manifest {
  readonly manifestVersion: typeof MANIFEST_VERSION;
  readonly sourceSystem: 'sevdesk';
  readonly scriptVersion: string;
  readonly createdAt: string;
  /** Sorted by path. */
  readonly files: readonly ManifestFile[];
}

export const MANIFEST_PROBLEM_KINDS = ['manifest_unreadable', 'file_missing', 'file_changed', 'file_unlisted'] as const;
export type ManifestProblemKind = (typeof MANIFEST_PROBLEM_KINDS)[number];
export type ManifestProblemCounts = Readonly<Partial<Record<ManifestProblemKind, number>>>;

export type ManifestCheck =
  | { readonly status: 'ok'; readonly manifestSha256: string; readonly fileCount: number }
  | { readonly status: 'missing' }
  | { readonly status: 'mismatch'; readonly problems: ManifestProblemCounts };

/** What the directory actually holds, per relative path. */
export type ActualFiles = ReadonlyMap<string, { readonly size: number; readonly sha256: string }>;

const SHA256 = /^[0-9a-f]{64}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const MANIFEST_KEYS = ['createdAt', 'files', 'manifestVersion', 'scriptVersion', 'sourceSystem'];
const FILE_KEYS = ['fetchedAt', 'path', 'requestPath', 'sha256', 'size'];

/** Same order the export script sorts by: UTF-16 code units. */
const byPath = (a: { readonly path: string }, b: { readonly path: string }): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value).sort();
  return own.length === keys.length && own.every((key, index) => key === keys[index]);
}

/** A relative path inside the directory: no `..`, no absolute path, no empty or `.` segment, no backslash. */
export function isSafeRelativePath(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.includes('\\') || path.includes('\0') || /^[A-Za-z]:/.test(path)) return false;
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

function isRequestPath(value: unknown): value is string | null {
  if (value === null) return true;
  return typeof value === 'string' && /^\/[A-Za-z0-9_./~-]*$/.test(value) && !value.includes('//');
}

/**
 * Reads the text of a manifest; `undefined` when it is not valid JSON of exactly the documented shape. Strict: unknown
 * keys, a wrong version or source system, unsorted or repeated paths, a path that leaves the directory and a request
 * path with a host or a query string all make it unreadable.
 */
export function parseManifest(text: string): Manifest | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || !hasExactKeys(value, MANIFEST_KEYS)) return undefined;
  if (value['manifestVersion'] !== MANIFEST_VERSION || value['sourceSystem'] !== 'sevdesk') return undefined;
  const { scriptVersion, createdAt, files } = value;
  if (typeof scriptVersion !== 'string' || scriptVersion === '' || scriptVersion.length > 100) return undefined;
  if (typeof createdAt !== 'string' || !TIMESTAMP.test(createdAt) || Number.isNaN(Date.parse(createdAt))) return undefined;
  if (!Array.isArray(files)) return undefined;
  const parsed: ManifestFile[] = [];
  for (const entry of files as unknown[]) {
    if (!isRecord(entry) || !hasExactKeys(entry, FILE_KEYS)) return undefined;
    const { path, size, sha256, fetchedAt, requestPath } = entry;
    if (typeof path !== 'string' || !isSafeRelativePath(path) || path === MANIFEST_FILE_NAME) return undefined;
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return undefined;
    if (typeof sha256 !== 'string' || !SHA256.test(sha256)) return undefined;
    if (typeof fetchedAt !== 'string' || !TIMESTAMP.test(fetchedAt) || Number.isNaN(Date.parse(fetchedAt))) return undefined;
    if (!isRequestPath(requestPath)) return undefined;
    parsed.push({ path, size, sha256, fetchedAt, requestPath });
  }
  for (let index = 1; index < parsed.length; index += 1) {
    if (byPath(parsed[index - 1] as ManifestFile, parsed[index] as ManifestFile) >= 0) return undefined;
  }
  return { manifestVersion: MANIFEST_VERSION, sourceSystem: 'sevdesk', scriptVersion, createdAt, files: parsed };
}

/** Pure comparison of a manifest with what the directory holds. Counts by kind; kinds without a problem are left out. */
export function compareManifest(manifest: Manifest, actual: ActualFiles): ManifestProblemCounts {
  const counts: Partial<Record<ManifestProblemKind, number>> = {};
  const add = (kind: ManifestProblemKind): void => {
    counts[kind] = (counts[kind] ?? 0) + 1;
  };
  const listed = new Set<string>();
  for (const file of manifest.files) {
    listed.add(file.path);
    const found = actual.get(file.path);
    if (found === undefined) add('file_missing');
    else if (found.size !== file.size || found.sha256 !== file.sha256) add('file_changed');
  }
  for (const path of actual.keys()) if (!listed.has(path)) add('file_unlisted');
  return counts;
}

/** Every entry below the directory, as relative paths with forward slashes; `regular` is false for anything but a plain file. */
async function walk(directory: string, prefix = ''): Promise<Array<{ path: string; regular: boolean }>> {
  const found: Array<{ path: string; regular: boolean }> = [];
  for (const entry of await readdir(join(directory, prefix))) {
    // The file manager of macOS drops this into any folder it shows; the import never reads it.
    if (entry === '.DS_Store') continue;
    const relative = prefix === '' ? entry : `${prefix}/${entry}`;
    const info = await lstat(join(directory, relative));
    if (info.isDirectory()) found.push(...(await walk(directory, relative)));
    else found.push({ path: relative, regular: info.isFile() });
  }
  return found;
}

function hashFile(path: string): Promise<{ size: number; sha256: string }> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    let size = 0;
    const stream = createReadStream(path);
    stream.on('data', (chunk) => {
      hash.update(chunk);
      size += chunk.length;
    });
    stream.on('error', reject);
    stream.on('end', () => resolve({ size, sha256: hash.digest('hex') }));
  });
}

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ENOENT';
}

/**
 * Checks an export directory against its `manifest.json`: every listed file there with the listed size and SHA-256,
 * and no other file (a directory entry that is not a plain file counts as an unlisted file). No manifest: `missing`.
 */
export async function verifyManifest(exportDir: string): Promise<ManifestCheck> {
  const manifestPath = join(exportDir, MANIFEST_FILE_NAME);
  let bytes: Buffer;
  try {
    const info = await lstat(manifestPath);
    if (!info.isFile()) return { status: 'mismatch', problems: { manifest_unreadable: 1 } };
    bytes = await readFile(manifestPath);
  } catch (error) {
    if (isMissing(error)) return { status: 'missing' };
    return { status: 'mismatch', problems: { manifest_unreadable: 1 } };
  }
  const manifest = parseManifest(bytes.toString('utf8'));
  if (manifest === undefined) return { status: 'mismatch', problems: { manifest_unreadable: 1 } };

  // A marker that matches no listed size and hash stands for what cannot be hashed (not a plain file, not readable)
  // and for an unlisted file (never hashed, whatever its bytes).
  const unhashable = { size: -1, sha256: '' };
  const actual = new Map<string, { size: number; sha256: string }>();
  let entries: Array<{ path: string; regular: boolean }>;
  try {
    entries = await walk(exportDir);
  } catch {
    return { status: 'mismatch', problems: { manifest_unreadable: 1 } };
  }
  const listed = new Set(manifest.files.map((file) => file.path));
  for (const entry of entries) {
    if (entry.path === MANIFEST_FILE_NAME) continue;
    if (!entry.regular || !listed.has(entry.path)) {
      actual.set(entry.path, unhashable);
      continue;
    }
    try {
      actual.set(entry.path, await hashFile(join(exportDir, entry.path)));
    } catch {
      actual.set(entry.path, unhashable);
    }
  }
  const problems = compareManifest(manifest, actual);
  if (Object.keys(problems).length > 0) return { status: 'mismatch', problems };
  return { status: 'ok', manifestSha256: createHash('sha256').update(bytes).digest('hex'), fileCount: manifest.files.length };
}

/** The counts as one line of codes and numbers, in the order of `MANIFEST_PROBLEM_KINDS`. */
export function formatManifestProblems(problems: ManifestProblemCounts): string {
  return MANIFEST_PROBLEM_KINDS.filter((kind) => (problems[kind] ?? 0) > 0)
    .map((kind) => `${kind}=${problems[kind]}`)
    .join(', ');
}
