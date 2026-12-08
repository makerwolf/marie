import { ApiError, NetworkError } from '../api/errors';
import { MESSAGES, type MessageKey, type Translator } from './translator';

export interface ErrorDescription {
  /** What the person reads: a sentence in the current language. */
  readonly message: string;
  /** The server's own text and the code of an error this app has no message for. English, for support and for the log. */
  readonly detail?: string;
  /** 500: the reference under which the operator finds the log line. */
  readonly ref?: string;
  /** 429: seconds until a new attempt makes sense. */
  readonly retryAfterSeconds?: number;
  readonly reason?: string;
}

const hasKey = (translator: Translator, key: string): key is MessageKey => key in MESSAGES[translator.locale];

/** A refusal that came back as data (one item of a bulk command): the sentence for its domain code, else the server's text with the code. */
export function describeDomainCode(code: string, message: string, i18n: Translator): string {
  const key = `error.domain.${code}`;
  return hasKey(i18n, key) ? i18n.t(key) : i18n.t('error.domain.unknown', { message, code });
}

/**
 * Maps whatever a request threw to a message. Known `reason`s and domain `code`s have their own sentences; for anything
 * else the server's message and the code are shown, so a new rule is readable before its translation exists.
 */
export function describeError(error: unknown, i18n: Translator): ErrorDescription {
  const { t } = i18n;
  if (error instanceof NetworkError) return { message: t('error.network'), reason: 'network' };
  if (!(error instanceof ApiError)) return { message: t('error.unknown'), reason: 'unknown' };

  const base = { reason: error.reason };
  if (error.reason === 'too_many_attempts') {
    const seconds = error.retryAfterSeconds ?? 30;
    return { ...base, message: t('error.reason.too_many_attempts', { seconds }), retryAfterSeconds: seconds };
  }
  if (error.reason === 'internal_error') {
    return { ...base, message: t('error.reason.internal_error'), ...(error.ref !== undefined && { ref: error.ref }) };
  }
  if (error.reason === 'invalid_code' && error.attemptsLeft !== undefined) {
    return { ...base, message: t('error.reason.invalid_code_left', { attempts: error.attemptsLeft }) };
  }
  if (error.reason === 'domain_error' && error.code !== undefined) {
    const key = `error.domain.${error.code}`;
    return hasKey(i18n, key)
      ? { ...base, message: t(key), detail: `${error.message} (${error.code})` }
      : { ...base, message: t('error.domain.unknown', { message: error.message, code: error.code }), detail: `${error.message} (${error.code})` };
  }
  if (error.reason === 'invalid_password' && error.code !== undefined) {
    const key = `error.password.${error.code}`;
    if (hasKey(i18n, key)) return { ...base, message: t(key) };
  }
  const key = `error.reason.${error.reason}`;
  if (hasKey(i18n, key)) {
    // A rejected input keeps the server's sentence as detail: it names the field that did not fit.
    return { ...base, message: t(key), ...(error.reason === 'invalid_input' && { detail: error.message }) };
  }
  return { ...base, message: t('error.unmapped', { message: error.message, code: error.code ?? error.reason }), detail: `${error.message} (${error.code ?? error.reason})` };
}
