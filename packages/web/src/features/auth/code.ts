/**
 * What goes to the server as a code: a TOTP code typed as `123 456` is sent as `123456`; a recovery code is sent as typed
 * (the server accepts any spelling of it). Whitespace around is dropped either way.
 */
export function normalizeCode(input: string): string {
  const trimmed = input.trim();
  return /^[\d\s]+$/u.test(trimmed) ? trimmed.replace(/\s+/gu, '') : trimmed;
}

/** Password rules of the API (12 to 256 characters, not the e-mail address), shown before the request is made. */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 256;

export type PasswordProblem = 'too_short' | 'too_long' | 'is_email' | undefined;

export function passwordProblem(password: string, email: string): PasswordProblem {
  if (password.length < PASSWORD_MIN) return 'too_short';
  if (password.length > PASSWORD_MAX) return 'too_long';
  if (email.trim() !== '' && password.trim().toLowerCase() === email.trim().toLowerCase()) return 'is_email';
  return undefined;
}

const COMMON = ['password', 'passwort', 'qwertz', 'qwerty', 'letmein', 'abc123', '123456', '111111', 'iloveyou', 'marie', 'admin', 'welcome', 'willkommen'];

/**
 * A rough hint, 0 (weak) to 4 (strong), without a dictionary and without sending anything anywhere. It is advice, not
 * the rule: the only rules are the ones of `passwordProblem`. Length counts most; few distinct characters, runs, simple
 * sequences and common words count against.
 */
export function passwordStrength(password: string): 0 | 1 | 2 | 3 | 4 {
  if (password === '') return 0;
  const lower = password.toLowerCase();
  const distinct = new Set(password).size;
  let score = 0;
  if (password.length >= 12) score += 1;
  if (password.length >= 16) score += 1;
  if (password.length >= 22) score += 1;
  const classes = [/[a-zäöüß]/u, /[A-ZÄÖÜ]/u, /\d/u, /[^\p{L}\d]/u].filter((pattern) => pattern.test(password)).length;
  if (classes >= 3 || (classes >= 2 && password.length >= 16)) score += 1;
  if (distinct < Math.min(8, password.length / 2)) score -= 2;
  if (/(.)\1{3,}/u.test(password)) score -= 1;
  if (/(0123|1234|2345|3456|4567|5678|6789|abcd|bcde|cdef|qwer|asdf|yxcv)/u.test(lower)) score -= 1;
  if (COMMON.some((word) => lower.includes(word))) score -= 1;
  return Math.max(0, Math.min(4, score)) as 0 | 1 | 2 | 3 | 4;
}
