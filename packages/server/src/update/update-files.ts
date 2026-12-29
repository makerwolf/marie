/**
 * The files through which the web server and the update service of the host talk (ADR-0064, point 4; a volume of its own, `MARIE_UPDATE_DIR`).
 * The host service writes `host.json` (every minute) and `state.json`; the server writes `request.json` (a temporary file, then a rename).
 * Everything read here is data of a neighbour that may be broken or hostile: the size is bounded, the shape checked, anything unknown is ignored.
 */
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, open, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isReleaseTag } from './versions.js';

export const HOST_MAX_AGE_MS = 3 * 60 * 1000;
export const REQUEST_MAX_AGE_MS = 15 * 60 * 1000;
export const MAX_FILE_BYTES = 8 * 1024;

export const UPDATE_STEPS = ['downloading', 'backup', 'building', 'starting', 'done', 'failed'] as const;
export type UpdateStep = (typeof UPDATE_STEPS)[number];
export const UPDATE_ERRORS = ['download_failed', 'unpack_failed', 'refused', 'update_failed'] as const;
export type UpdateError = (typeof UPDATE_ERRORS)[number];

export interface HostInfo {
  readonly at: string;
  readonly installed: string;
  readonly agent: number;
}

export interface UpdateRequest {
  readonly id: string;
  readonly tag: string;
  readonly requestedAt: string;
  readonly allowUncomparable: boolean;
}

export interface UpdateState {
  readonly id: string;
  readonly tag: string;
  readonly from: string | null;
  readonly step: UpdateStep;
  readonly error: UpdateError | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export const hostFile = (dir: string): string => join(dir, 'host.json');
export const requestFile = (dir: string): string => join(dir, 'request.json');
export const stateFile = (dir: string): string => join(dir, 'state.json');

/** JSON from a file of at most `MAX_FILE_BYTES`; undefined if it is missing, too large or no JSON. */
export async function readSmallJson(path: string): Promise<unknown> {
  let handle;
  try {
    handle = await open(path, 'r');
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MAX_FILE_BYTES) return undefined;
    return JSON.parse(buffer.subarray(0, bytesRead).toString('utf8')) as unknown;
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

const isoTime = (value: unknown): string | undefined => (typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value)) ? value : undefined);
const shortText = (value: unknown, max = 100): string | undefined => (typeof value === 'string' && value.length <= max ? value : undefined);
const asObject = (value: unknown): Record<string, unknown> | undefined => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);

export function asHostInfo(value: unknown): HostInfo | undefined {
  const v = asObject(value);
  if (v === undefined) return undefined;
  const at = isoTime(v['at']);
  const installed = shortText(v['installed']);
  if (at === undefined || installed === undefined || typeof v['agent'] !== 'number') return undefined;
  return { at, installed, agent: v['agent'] };
}

export function asUpdateRequest(value: unknown): UpdateRequest | undefined {
  const v = asObject(value);
  if (v === undefined) return undefined;
  const requestedAt = isoTime(v['requestedAt']);
  if (typeof v['id'] !== 'string' || !UUID.test(v['id']) || !isReleaseTag(v['tag']) || requestedAt === undefined || typeof v['allowUncomparable'] !== 'boolean') return undefined;
  return { id: v['id'], tag: v['tag'], requestedAt, allowUncomparable: v['allowUncomparable'] };
}

export function asUpdateState(value: unknown): UpdateState | undefined {
  const v = asObject(value);
  if (v === undefined) return undefined;
  const startedAt = isoTime(v['startedAt']);
  const step = (UPDATE_STEPS as readonly unknown[]).includes(v['step']) ? (v['step'] as UpdateStep) : undefined;
  if (typeof v['id'] !== 'string' || !UUID.test(v['id']) || !isReleaseTag(v['tag']) || step === undefined || startedAt === undefined) return undefined;
  const error = (UPDATE_ERRORS as readonly unknown[]).includes(v['error']) ? (v['error'] as UpdateError) : null;
  const endedAt = isoTime(v['endedAt']) ?? null;
  const from = shortText(v['from']) ?? null;
  return { id: v['id'], tag: v['tag'], from, step, error, startedAt, endedAt };
}

export async function readHost(dir: string, now: Date): Promise<{ available: boolean; installed: string | null }> {
  const host = asHostInfo(await readSmallJson(hostFile(dir)));
  if (host === undefined) return { available: false, installed: null };
  const age = now.getTime() - Date.parse(host.at);
  // A time in the future (a clock that is off) does not count as fresh.
  return { available: age >= -HOST_MAX_AGE_MS && age < HOST_MAX_AGE_MS && host.agent >= 1, installed: host.installed };
}

export async function readState(dir: string): Promise<UpdateState | undefined> {
  return asUpdateState(await readSmallJson(stateFile(dir)));
}

const NOT_PERMITTED = new Set(['EACCES', 'EPERM', 'EROFS']);

/** Whether a failed write says that the server may not write in the folder (and not, for example, that the disk is full). */
export const isNotPermitted = (error: unknown): boolean => NOT_PERMITTED.has((error as NodeJS.ErrnoException | null)?.code ?? '');

/** Whether the server may leave a request in the folder. False for a volume that belongs to root (ADR-0064, "The owner of the folder"). */
export async function canWriteRequest(dir: string): Promise<boolean> {
  try {
    await access(dir, constants.W_OK | constants.X_OK);
    return true;
  } catch (error) {
    return !isNotPermitted(error);
  }
}

/** A write through a temporary file and a rename, so a reader never sees half a file. */
export async function writeRequest(dir: string, request: UpdateRequest): Promise<void> {
  const temp = join(dir, `request.json.${randomUUID()}.tmp`);
  await writeFile(temp, `${JSON.stringify(request)}\n`, { mode: 0o640 });
  await rename(temp, requestFile(dir));
}

export const isFinal = (state: UpdateState): boolean => state.step === 'done' || state.step === 'failed';

export interface UpdateFilesView {
  /** A request that waits for the host service (not older than 15 minutes, no state answers it). */
  readonly pending: UpdateRequest | null;
  /** The latest state, if the host wrote one. */
  readonly state: UpdateState | null;
  /** A request was left older than 15 minutes with no answer; the server removed it. */
  readonly expiredRequest: UpdateRequest | null;
  /** An update is open: a request waits, or the state is not final. */
  readonly busy: boolean;
}

/** What is going on in the folder. A request nobody answered within 15 minutes counts as not taken: it is removed and reported once. */
export async function readUpdateFiles(dir: string, now: Date): Promise<UpdateFilesView> {
  const state = (await readState(dir)) ?? null;
  const request = asUpdateRequest(await readSmallJson(requestFile(dir)));
  let pending: UpdateRequest | null = null;
  let expiredRequest: UpdateRequest | null = null;
  if (request !== undefined && state?.id !== request.id) {
    if (now.getTime() - Date.parse(request.requestedAt) >= REQUEST_MAX_AGE_MS) {
      expiredRequest = request;
      await rm(requestFile(dir), { force: true }).catch(() => undefined);
    } else {
      pending = request;
    }
  }
  return { pending, state, expiredRequest, busy: pending !== null || (state !== null && !isFinal(state)) };
}
