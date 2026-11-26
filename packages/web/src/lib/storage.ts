/** localStorage for per-viewer conveniences only (language, theme). It can be missing or throw (private window, blocked site data): never rely on it. */

export function readStored(key: string): string | undefined {
  try {
    return globalThis.localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

export function writeStored(key: string, value: string | undefined): void {
  try {
    if (value === undefined) globalThis.localStorage.removeItem(key);
    else globalThis.localStorage.setItem(key, value);
  } catch {
    // Not stored; the choice still applies until the page is closed.
  }
}
