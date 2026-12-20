/**
 * The setup link (`/setup#token=…`) carries the one-time setup token in the fragment, which no server or proxy ever sees.
 * The page reads it once, keeps it for this tab (a reload during setup must not lose it) and removes it from the address.
 */
const KEY = 'marie.setupToken';

/** The token of the link, or of an earlier look at it in this tab; undefined if there is none. Removes the fragment from the address. */
export function takeSetupLinkToken(): string | undefined {
  const match = /^#token=(.+)$/u.exec(window.location.hash);
  if (match?.[1] !== undefined) {
    let token = match[1];
    try {
      token = decodeURIComponent(token);
    } catch {
      // Not valid escapes: use it as it stands; the server will say if it is wrong.
    }
    try {
      window.sessionStorage.setItem(KEY, token);
    } catch {
      // Storage may be unavailable; the token still serves this page view.
    }
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
    return token;
  }
  try {
    return window.sessionStorage.getItem(KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Forget the token: the server refused it, or the setup is confirmed. */
export function forgetSetupLinkToken(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // Nothing to forget.
  }
}
