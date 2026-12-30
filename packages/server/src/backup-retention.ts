/**
 * Which archives of the web app are old enough to go (ADR-0034, amendment of 2026-12-30). Every kind counts, uploads too; the newest archive made on
 * this installation always stays, whatever its age: when backups stop being made, the last one is not removed as well. An upload does not count as
 * that newest one, because no stored key need open it.
 */
import { archiveKindOf } from './backup-files.js';

export const KEEP_DAYS_MAX = 3650;
const DAY_MS = 86_400_000;

/** `keepDays` null (nobody chose) or 0 (never): none. */
export function expiredArchives(archives: ReadonlyArray<{ readonly name: string; readonly createdAtMs: number }>, keepDays: number | null, nowMs: number): string[] {
  if (keepDays === null || !Number.isInteger(keepDays) || keepDays < 1) return [];
  const known = archives.filter((a) => archiveKindOf(a.name) !== undefined);
  const newest = known.filter((a) => archiveKindOf(a.name) !== 'upload').sort((a, b) => b.createdAtMs - a.createdAtMs || b.name.localeCompare(a.name))[0];
  return known.filter((a) => a !== newest && nowMs - a.createdAtMs > keepDays * DAY_MS).map((a) => a.name);
}
