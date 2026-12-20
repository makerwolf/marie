/**
 * The link the server prints beside the setup token: the first-run setup page with the token in the fragment.
 * A fragment is never sent to the server or to a proxy's log; the page reads it and removes it from the address.
 * The token never goes into a query string.
 */
export function setupLink(origin: string, token: string): string {
  return `${origin.replace(/\/+$/u, '')}/setup#token=${encodeURIComponent(token)}`;
}
