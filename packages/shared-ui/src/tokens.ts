import { readFileSync } from 'node:fs';

/** The design tokens stylesheet (colours, type, space, dark theme), read once: the server serves it to the sign-in and consent pages. */
export function readTokensCss(): string {
  return readFileSync(new URL('../tokens.css', import.meta.url), 'utf8');
}
