/**
 * After an update of the server, a tab opened before it still asks for the old files of pages it loads later (their names carry a
 * hash). They are gone, and the page ended on the error page. Vite reports such a failed load as `vite:preloadError`, for a missing
 * script and a missing style sheet alike; the router reloads by itself only for a missing script. Here the page loads again once,
 * which brings the new version. A second failure within a minute is not caught again, so a file that is missing for another reason
 * reaches the error page instead of reloading in a loop.
 */
const storageKey = 'marie:reload-after-update';
const quietMs = 60_000;

interface ReloadEnvironment {
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  reload: () => void;
  now: () => number;
}

/** Reloads unless it already did within the last minute; returns whether it did. */
export function reloadOnceAfterUpdate(env: ReloadEnvironment): boolean {
  const now = env.now();
  try {
    const last = Number(env.storage.getItem(storageKey));
    if (Number.isFinite(last) && last > 0 && now - last < quietMs) return false;
    env.storage.setItem(storageKey, String(now));
  } catch {
    // Storage is blocked (privacy mode, policy). Without a record the loop guard cannot work, so do not reload at all:
    // the error page is better than a reload loop.
    return false;
  }
  env.reload();
  return true;
}

export function installReloadAfterUpdate(target: Window = window): void {
  target.addEventListener('vite:preloadError', (event) => {
    let storage: ReloadEnvironment['storage'];
    try {
      storage = target.sessionStorage;
    } catch {
      return; // Even reading the property throws when storage is blocked.
    }
    const reloaded = reloadOnceAfterUpdate({
      storage,
      reload: () => target.location.reload(),
      now: () => Date.now(),
    });
    // The page is going away: the failed load should not reach the error page meanwhile.
    if (reloaded) event.preventDefault();
  });
}
