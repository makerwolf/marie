/**
 * Leaving the application for another address (a full page load, same tab), for example to the page of a bank. It sits behind
 * an object so that a test can replace `go` and see where the browser would have gone.
 */
/**
 * Whether an address from a bank's answer may be opened: `https:` only, and `http:` on a loopback host (tests and development).
 * Anything else (`javascript:`, `data:`, a plain-HTTP host) is not followed.
 */
export function isSafeRedirect(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]' || url.hostname.endsWith('.localhost'));
}

export const hardNavigation = {
  go(url: string): void {
    window.location.assign(url);
  },
};
