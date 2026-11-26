import { IntlMessageFormat } from 'intl-messageformat';
import { describe, expect, it } from 'vitest';
import { MESSAGES, createTranslator } from './translator';
import { de } from './messages-de';
import { en } from './messages-en';

/** Names of the arguments a message uses, from its parsed form (plural and select branches included). */
function placeholders(message: string): string[] {
  const names = new Set<string>();
  const walk = (nodes: readonly any[]): void => {
    for (const node of nodes) {
      if (node.value !== undefined && typeof node.value === 'string' && node.type !== 0 && node.type !== 7) names.add(node.value);
      if (node.options !== undefined) for (const option of Object.values<any>(node.options)) walk(option.value);
      if (Array.isArray(node.children)) walk(node.children);
    }
  };
  walk(new IntlMessageFormat(message, 'en').getAst() as any[]);
  return [...names].sort();
}

describe('messages', () => {
  it('de-AT and en have exactly the same keys', () => {
    const german = Object.keys(de).sort();
    const english = Object.keys(en).sort();
    expect(english.filter((key) => !german.includes(key)), 'only in en').toEqual([]);
    expect(german.filter((key) => !english.includes(key)), 'missing in en').toEqual([]);
  });

  it('no message is empty', () => {
    for (const locale of ['de-AT', 'en'] as const) {
      for (const [key, value] of Object.entries(MESSAGES[locale])) expect(value.trim(), `${locale} ${key}`).not.toBe('');
    }
  });

  it('every message is valid ICU and both languages use the same placeholders', () => {
    for (const key of Object.keys(de) as (keyof typeof de)[]) {
      expect(() => placeholders(de[key]), `de ${key}`).not.toThrow();
      expect(() => placeholders(en[key]), `en ${key}`).not.toThrow();
      expect(placeholders(en[key]), `placeholders of ${key}`).toEqual(placeholders(de[key]));
    }
  });

  it('plurals follow the language', () => {
    const german = createTranslator('de-AT');
    const english = createTranslator('en');
    expect(german.t('journal.shown', { count: 1 })).toBe('1 Buchung angezeigt');
    expect(german.t('journal.shown', { count: 2 })).toBe('2 Buchungen angezeigt');
    expect(english.t('journal.shown', { count: 1 })).toBe('1 booking shown');
    expect(english.t('journal.shown', { count: 25 })).toBe('25 bookings shown');
    expect(german.t('settings.sessions.endedOthers', { count: 0 })).toBe('Es gab keine anderen Sitzungen.');
  });

  it('the German texts use the formal "Sie", never "du"', () => {
    for (const [key, value] of Object.entries(de)) expect(value, key).not.toMatch(/\b(du|dein|deine|deinen|dir)\b/iu);
  });

  it('reasons and domain codes of the API all have a message (docs/spikes/0018: errors)', () => {
    const reasons = [
      'invalid_input', 'invalid_json', 'invalid_password', 'invalid_code', 'empty_file', 'unsupported_country',
      'unauthenticated', 'invalid_credentials', 'invalid_pending_token',
      'forbidden', 'not_allowed_to_decide', 'cross_site_request', 'reauthentication_failed', 'not_a_member', 'invalid_setup_token', 'no_organization',
      'unknown_command', 'unknown_pending_action', 'file_not_found', 'unknown_session', 'not_found', 'method_not_allowed',
      'not_pending', 'setup_closed', 'setup_not_started', 'payload_too_large', 'unsupported_media_type',
      'domain_error', 'preview_failed', 'too_many_attempts', 'internal_error',
    ];
    for (const reason of reasons) expect(de, reason).toHaveProperty(`error.reason.${reason}`);
    for (const code of ['too_short', 'too_long', 'is_email']) expect(de, code).toHaveProperty(`error.password.${code}`);
  });
});
